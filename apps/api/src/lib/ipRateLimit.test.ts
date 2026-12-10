// The real @fastify/rate-limit, set up the way src/index.ts sets it up (a global key that prefers the Authorization header or the
// access cookie), with a route that uses guessLimit. A client that sends a different made-up Authorization header on every
// request must still run into the limit: that header is the client's own claim, and it picked its own key before.
import Fastify, { type FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import { TRUSTED_PROXIES, guessLimit, parseTrustedProxies } from "./ipRateLimit.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  // the same global limiter as src/index.ts
  await app.register(rateLimit, {
    global: true,
    max: 100,
    timeWindow: "1 minute",
    keyGenerator: (req) => {
      const auth = req.headers["authorization"] ?? "";
      if (auth.startsWith("Bearer ")) return auth.slice(7);
      const match = (req.headers["cookie"] ?? "").match(/access_token=([^;]+)/);
      if (match) return match[1];
      return req.ip;
    },
  });
  app.post("/guess", { config: guessLimit(3) }, async () => ({ ok: true }));
  app.post("/old-style", { config: { rateLimit: { max: 3, timeWindow: "15 minutes" } } }, async () => ({ ok: true }));
  await app.ready();
});
afterAll(() => app.close());

const hit = (url: string, headers: Record<string, string> = {}) => app.inject({ method: "POST", url, headers }).then((r) => r.statusCode);

describe("guessLimit", () => {
  it("the same client is stopped after its tries", async () => {
    expect(await Promise.all([1, 2, 3].map(() => hit("/guess")))).toEqual([200, 200, 200]);
    expect(await hit("/guess")).toBe(429);
  });

  it("a different made-up Authorization header on every request does NOT give a fresh allowance", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push(await hit("/guess", { authorization: `Bearer made-up-${i}` }));
    expect(codes.every((c) => c === 429)).toBe(true); // this address already used its tries above
  });

  it("nor does a made-up access cookie", async () => {
    expect(await hit("/guess", { cookie: "access_token=anything-new" })).toBe(429);
  });

  // The proof that the test above is not passing by accident: the old way of declaring the same limit lets the rotation through.
  it("the old declaration (no keyGenerator) is bypassed by rotating the header, which is what this fixes", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push(await hit("/old-style", { authorization: `Bearer made-up-${i}` }));
    expect(codes.every((c) => c === 200)).toBe(true);
  });
});

// Behind Caddy every request arrives from Caddy's static address on the Docker `edge` network. With only that /32 trusted, `req.ip`
// is the visitor; a request from any other peer (the internet, another container on the Docker network, the bridge gateway behind a
// published port) writes the header itself, so the header is the client's own claim and must be ignored.
const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const baseCompose = read("../../../../docker-compose.yml");
const prodOverride = read("../../../../deploy/prod/server/docker-compose.override.yml");
const CADDY = baseCompose.match(/TRUSTED_PROXIES: \$\{CADDY_EDGE_IP:-([\d.]+)\}/)![1];

describe("trusting the proxy in front of the API", () => {
  let proxied: FastifyInstance;
  beforeAll(async () => {
    proxied = Fastify({ trustProxy: parseTrustedProxies(CADDY) });
    await proxied.register(rateLimit, { global: false });
    proxied.get("/ip", async (req) => ({ ip: req.ip }));
    proxied.post("/guess", { config: guessLimit(2) }, async () => ({ ok: true }));
    await proxied.ready();
  });
  afterAll(() => proxied.close());

  const ipOf = (remoteAddress: string, xff?: string) =>
    proxied.inject({ method: "GET", url: "/ip", remoteAddress, headers: xff ? { "x-forwarded-for": xff } : {} }).then((r) => r.json().ip as string);
  const guess = (remoteAddress: string, xff?: string) =>
    proxied.inject({ method: "POST", url: "/guess", remoteAddress, headers: xff ? { "x-forwarded-for": xff } : {} }).then((r) => r.statusCode);

  it("the visitor behind the trusted Caddy address is the one the limit sees, not Caddy", async () => {
    expect(await ipOf(CADDY, "203.0.113.7")).toBe("203.0.113.7");
    expect(await ipOf(`::ffff:${CADDY}`, "203.0.113.7")).toBe("203.0.113.7");
  });

  it("a trusted peer that sends no header is itself the address", async () => {
    expect(await ipOf(CADDY)).toBe(CADDY);
  });

  it("a header from an untrusted public peer is the client's own claim: the address it connected from is used", async () => {
    expect(await ipOf("198.51.100.1", "1.2.3.4")).toBe("198.51.100.1");
  });

  it("a header from an untrusted PRIVATE peer is ignored too (another container, the bridge gateway, a platform range, loopback)", async () => {
    for (const peer of ["172.18.0.5", "172.18.0.1", "::ffff:172.18.0.5", "10.254.254.11", "10.254.254.1", "192.168.1.9", "100.64.3.9", "127.0.0.1", "169.254.1.1"]) {
      expect(await ipOf(peer, "1.2.3.4"), peer).toBe(peer);
    }
  });

  it("through Caddy, a visitor gets their own allowance: one visitor using theirs up does not stop another", async () => {
    expect(await guess(CADDY, "203.0.113.50")).toBe(200);
    expect(await guess(CADDY, "203.0.113.50")).toBe(200);
    expect(await guess(CADDY, "203.0.113.50")).toBe(429);
    expect(await guess(CADDY, "203.0.113.51")).toBe(200); // somebody else, same proxy
  });

  it("behind Caddy a visitor cannot write a fresh address into the header to get a fresh allowance", async () => {
    // Caddy replaces what the visitor sent with the address it saw; even if one were appended, the last hop is the one believed
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push(await guess(CADDY, `10.9.9.${i}, 203.0.113.60`));
    expect(codes).toEqual([200, 200, 429, 429]);
  });

  it("from an untrusted peer, a fixed forged header is one bucket and a rotating one does not evade it", async () => {
    const peer = "172.18.0.5"; // another container on the Docker network
    const fixed: number[] = [];
    for (let i = 0; i < 4; i++) fixed.push(await guess(peer, "6.6.6.6"));
    expect(fixed).toEqual([200, 200, 429, 429]);
    const rotating: number[] = [];
    for (let i = 0; i < 4; i++) rotating.push(await guess("172.18.0.6", `198.51.100.${i + 1}`));
    expect(rotating).toEqual([200, 200, 429, 429]); // keyed by the peer, whatever it writes
  });

  it("index.ts really uses the list (a test of the list alone would pass if it were left out)", () => {
    expect(read("../index.ts")).toMatch(/Fastify\(\{[\s\S]*trustProxy:\s*TRUSTED_PROXIES/);
  });
});

describe("TRUSTED_PROXIES configuration", () => {
  it("is loopback only when the variable is not set, and reads a comma-separated list", () => {
    expect(parseTrustedProxies(undefined)).toEqual(["loopback"]);
    expect(parseTrustedProxies("  ")).toEqual(["loopback"]);
    expect(parseTrustedProxies("10.254.254.10, 100.64.0.0/10")).toEqual(["10.254.254.10", "100.64.0.0/10"]);
  });

  it("the compose files trust exactly one address: Caddy's static one, and it is the only network key Caddy has", () => {
    // 1. the API's TRUSTED_PROXIES is exactly `${CADDY_EDGE_IP:-<ip>}`: no second entry, no range, no other text
    const trusted = baseCompose.split(/\r?\n/).filter((l) => /^\s*TRUSTED_PROXIES:/.test(l));
    expect(trusted).toHaveLength(1);
    const value = trusted[0].replace(/^\s*TRUSTED_PROXIES:\s*/, "").trim();
    const m = value.match(/^\$\{CADDY_EDGE_IP:-(\d{1,3}(?:\.\d{1,3}){3})\}$/);
    expect(m, `TRUSTED_PROXIES value: ${value}`).not.toBeNull();
    expect(parseTrustedProxies(m![1])).toEqual([m![1]]);
    expect(m![1]).toBe(CADDY);

    // 2. the Caddy service of the prod override: `networks:` is a mapping with exactly one key, `edge`, holding the same address
    const lines = prodOverride.split(/\r?\n/);
    const from = lines.findIndex((l) => /^ {2}caddy:\s*$/.test(l));
    expect(from).toBeGreaterThanOrEqual(0);
    let to = lines.findIndex((l, i) => i > from && /^( {0,2})\S/.test(l) && !l.trim().startsWith("#"));
    if (to < 0) to = lines.length;
    const caddy = lines.slice(from + 1, to);
    const nets = caddy.findIndex((l) => /^ {4}networks:\s*$/.test(l)); // a mapping, not `networks: [default, edge]`
    expect(nets).toBeGreaterThanOrEqual(0);
    const body: string[] = [];
    for (const l of caddy.slice(nets + 1)) {
      if (l.trim() === "" || l.trim().startsWith("#")) continue;
      if (!/^ {5,}/.test(l)) break;
      body.push(l);
    }
    expect(body.filter((l) => /^ {6}\S/.test(l)).map((l) => l.trim())).toEqual(["edge:"]);
    const ips = body.map((l) => l.match(/^ {8}ipv4_address:\s*\$\{CADDY_EDGE_IP:-([\d.]+)\}\s*$/)?.[1]).filter(Boolean);
    expect(ips).toEqual([CADDY]); // the address the API trusts is the address Caddy is given

    // 3. the address lies inside the edge subnet
    const edgeSubnet = baseCompose.match(/subnet: \$\{EDGE_SUBNET:-([\d.]+)\/(\d+)\}/)!;
    const n = (ip: string) => ip.split(".").reduce((a, b) => (a << 8) + Number(b), 0) >>> 0;
    const mask = (~0 << (32 - Number(edgeSubnet[2]))) >>> 0;
    expect((n(CADDY) & mask) >>> 0).toBe((n(edgeSubnet[1]) & mask) >>> 0);
  });

  it("fails closed when the variable is unset: a private peer's forwarded header is ignored", async () => {
    const app = Fastify({ trustProxy: parseTrustedProxies(undefined) });
    app.get("/ip", async (req) => ({ ip: req.ip }));
    for (const peer of [CADDY, "172.18.0.5", "10.254.254.1", "198.51.100.1"]) {
      const res = await app.inject({ method: "GET", url: "/ip", remoteAddress: peer, headers: { "x-forwarded-for": "1.2.3.4" } });
      expect(res.json().ip, peer).toBe(peer);
    }
    await app.close();
  });

  it("the default list never contains a private range", () => {
    for (const entry of parseTrustedProxies(undefined)) expect(entry).toBe("loopback");
    expect(TRUSTED_PROXIES.some((e) => /uniquelocal|linklocal|\/(8|12|16)$/.test(e))).toBe(false);
  });
});