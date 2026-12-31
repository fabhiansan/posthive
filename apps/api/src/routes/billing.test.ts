import Fastify, { type FastifyInstance } from "fastify";
import rawBody from "fastify-raw-body";
import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: vi.fn(), read: vi.fn(), find: vi.fn(), update: vi.fn(),
  checkout: vi.fn(), product: vi.fn(), quote: vi.fn(), change: vi.fn(), subscriptionUpdate: vi.fn(),
}));
vi.mock("dodopayments", () => ({
  default: class {
    checkoutSessions = { create: h.checkout };
    products = { retrieve: h.product };
    subscriptions = { previewChangePlan: h.quote, changePlan: h.change, update: h.subscriptionUpdate };
  },
}));
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async () => {}, getUser: () => ({ id: "person" }),
  getWorkspaceId: () => "workspace", requireOwnerRole: h.role,
}));
vi.mock("../lib/prisma.js", () => ({
  prisma: {
    user: { findUnique: async () => ({ email: "owner@example.test", name: "Owner" }) },
    workspace: { findUnique: h.read, findFirst: h.find, update: h.update },
    account: { count: async () => 0 }, postJob: { count: async () => 0 }, postJobTarget: { count: async () => 0 },
    cancellationFeedback: { create: async () => {} },
  },
}));

let app: FastifyInstance;
const workspace = {
  id: "workspace", name: "Workspace", plan: "pro", planStatus: "active", billingPeriod: null, dodoSubId: "sub-1",
};
const plans = [
  ["creator", 8640], ["pro", 27840], ["team", 47040],
] as const;
const post = (route: string, payload: object) => app.inject({ method: "POST", url: `/billing/${route}`, payload });

beforeAll(async () => {
  for (const [plan] of plans) vi.stubEnv(`DODO_PRODUCT_${plan.toUpperCase()}`, `${plan}-monthly`);
  const { billingRoutes } = await import("./billing.js");
  app = Fastify();
  await app.register(rawBody, { global: false, encoding: "utf8" });
  await app.register(billingRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("ENABLE_YEARLY_BILLING", "true");
  vi.stubEnv("ENABLE_ANALYTICS", "false");
  for (const [plan] of plans) vi.stubEnv(`DODO_PRODUCT_${plan.toUpperCase()}_YEARLY`, `${plan}-yearly`);
  h.read.mockResolvedValue(workspace);
  h.checkout.mockResolvedValue({ checkout_url: "https://example.test/checkout" });
  h.quote.mockResolvedValue({
    immediate_charge: { summary: { currency: "USD", total_amount: 24940 } },
    new_plan: { currency: "USD", payment_frequency_count: 1, payment_frequency_interval: "Year", recurring_pre_tax_amount: 27840 },
  });
});
afterEach(() => vi.restoreAllMocks());

it.each(plans)("sends %s monthly and yearly to the corresponding checkout products", async (planId, annualCents) => {
  h.read.mockResolvedValue({ ...workspace, dodoSubId: null, planStatus: "trialing" });
  h.product.mockResolvedValue({ price: {
    type: "recurring_price", currency: "USD", price: annualCents, discount: 0,
    payment_frequency_count: 1, payment_frequency_interval: "Year",
  } });
  for (const period of ["monthly", "yearly"]) {
    const response = await post("checkout", { planId, ...(period === "yearly" && { period }) });
    expect(response.json()).toEqual({ url: "https://example.test/checkout" });
    expect(h.checkout).toHaveBeenLastCalledWith(expect.objectContaining({
      product_cart: [{ product_id: `${planId}-${period}`, quantity: 1 }],
      billing_currency: "USD", subscription_data: { trial_period_days: 0 },
      metadata: { workspaceId: "workspace", planId, period },
    }));
  }
});

it("refuses yearly checkout if a product is missing or the configured price differs", async () => {
  h.read.mockResolvedValue({ ...workspace, dodoSubId: null });
  vi.stubEnv("DODO_PRODUCT_TEAM_YEARLY", "");
  const missing = await post("checkout", { planId: "pro", period: "yearly" });
  expect(missing.statusCode).toBe(409);
  expect(missing.json().code).toBe("YEARLY_BILLING_UNAVAILABLE");

  vi.stubEnv("DODO_PRODUCT_TEAM_YEARLY", "team-yearly");
  h.product.mockResolvedValue({ price: { type: "recurring_price", currency: "USD", price: 2784 } });
  expect((await post("checkout", { planId: "pro", period: "yearly" })).statusCode).toBe(409);
  expect(h.checkout).not.toHaveBeenCalled();
});

it("quotes and switches the same plan to yearly only with the confirmed amount", async () => {
  const input = { planId: "pro", period: "yearly" };
  expect((await post("change-plan", { ...input, preview: true })).json())
    .toEqual({ dueNow: 24940, renewalAmount: 27840 });
  expect((await post("change-plan", { ...input, confirmedAmount: 24939 })).statusCode).toBe(409);
  expect(h.change).not.toHaveBeenCalled();

  expect((await post("change-plan", { ...input, confirmedAmount: 24940 })).json()).toEqual({ ok: true, pending: true });
  expect(h.change).toHaveBeenCalledWith("sub-1", expect.objectContaining({
    product_id: "pro-yearly", on_payment_failure: "prevent_change",
  }));
  expect(h.update).not.toHaveBeenCalled();
});

it("keeps owner-only access and rejects an invalid billing period", async () => {
  h.role.mockResolvedValueOnce({ error: "Forbidden" });
  expect((await post("change-plan", { planId: "pro", period: "yearly" })).statusCode).toBe(403);
  expect((await post("checkout", { planId: "pro", period: "weekly" })).statusCode).toBe(400);
  expect(h.quote).not.toHaveBeenCalled();
  expect(h.checkout).not.toHaveBeenCalled();
});

async function webhook(type: string, data: object) {
  const key = Buffer.from("billing-test-fixture");
  vi.stubEnv("DODO_WEBHOOK_SECRET", `whsec_${key.toString("base64")}`);
  const payload = JSON.stringify({ type, data });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", key).update(`hook.${timestamp}.${payload}`).digest("base64");
  return app.inject({
    method: "POST", url: "/billing/webhook", payload,
    headers: { "content-type": "application/json", "webhook-id": "hook", "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` },
  });
}

it("records the period from the provider product and preserves it when scheduling cancellation", async () => {
  h.find.mockResolvedValue(workspace);
  const result = await webhook("subscription.plan_changed", {
    subscription_id: "sub-1", product_id: "pro-yearly", status: "active", metadata: { planId: "team", period: "monthly" },
  });
  expect(result.statusCode).toBe(200);
  expect(h.update).toHaveBeenCalledWith({ where: { id: "workspace" }, data: { plan: "pro", billingPeriod: "yearly", planStatus: "active" } });
  h.read.mockResolvedValue({ ...workspace, billingPeriod: "yearly" });
  expect((await app.inject("/billing/status")).json()).toMatchObject({ billingPeriod: "yearly", yearlyBillingAvailable: true });

  expect((await post("cancel", {})).statusCode).toBe(200);
  expect(h.subscriptionUpdate).toHaveBeenCalledWith("sub-1", { cancel_at_next_billing_date: true });
  expect(h.update).toHaveBeenLastCalledWith({ where: { id: "workspace" }, data: { planStatus: "cancelling" } });
});

it("activates a yearly subscription from Dodo and ignores cancellation for a different subscription", async () => {
  h.read.mockResolvedValue({ ...workspace, dodoSubId: null, planStatus: "trialing" });
  const activation = await webhook("subscription.active", {
    subscription_id: "new-sub", customer_id: "customer", product_id: "team-yearly",
    metadata: { workspaceId: "workspace" },
  });
  expect(activation.statusCode).toBe(200);
  expect(h.update).toHaveBeenCalledWith(expect.objectContaining({
    data: expect.objectContaining({ dodoSubId: "new-sub", plan: "team", billingPeriod: "yearly", planStatus: "active" }),
  }));

  h.find.mockResolvedValue(null).mockResolvedValueOnce(null).mockResolvedValueOnce({
    ...workspace, dodoSubId: "new-sub", plan: "team", billingPeriod: "yearly",
  });
  expect((await webhook("subscription.cancelled", {
    subscription_id: "old-sub", customer_id: "customer",
  })).statusCode).toBe(200);
  expect(h.update).toHaveBeenCalledTimes(1);
});
