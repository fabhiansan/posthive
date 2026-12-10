// The routes a stranger can call with nothing but guesses (log in, the code of the second step, reset, register) are limited by
// the address the request came from, and by nothing the request itself says. The app-wide limiter keys on the Authorization
// header or the access cookie when there is one, so a client that sends a different made-up one each time would never reach the
// limit: `Authorization: Bearer <random>` gave it a fresh allowance on every request.
import type { FastifyRequest } from "fastify";

/**
 * Whose X-Forwarded-For the API believes: only the addresses in the TRUSTED_PROXIES variable (comma-separated IPs or CIDRs, as Fastify's
 * `trustProxy` reads them), by default only loopback. In Docker the compose files put Caddy alone on a dedicated `edge` network with a static
 * address (CADDY_EDGE_IP, 10.254.254.10 unless changed), and TRUSTED_PROXIES is exactly that /32. Never a range such as `uniquelocal`
 * or 172.16.0.0/12: every other container on the Docker network, and the host behind a published port (it arrives from the bridge gateway),
 * would then be able to write its own address into the header and get a fresh allowance on each request. Behind a platform proxy
 * (Railway) set TRUSTED_PROXIES=100.64.0.0/10. Without a trusted proxy `req.ip` is the proxy's address for every visitor.
 */
export const parseTrustedProxies = (raw: string | undefined): string[] => {
  const list = (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : ["loopback"];
};
export const TRUSTED_PROXIES = parseTrustedProxies(process.env.TRUSTED_PROXIES);

export const byIp = (req: FastifyRequest): string => req.ip;

/** `config.rateLimit` for an anonymous guessing route: `max` tries per 15 minutes from one address. */
export const guessLimit = (max: number) => ({ rateLimit: { max, timeWindow: "15 minutes", keyGenerator: byIp } });
