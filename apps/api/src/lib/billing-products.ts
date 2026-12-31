import { PLANS } from "./plans.js";

export type BillingPeriod = "monthly" | "yearly";

const paidPlanIds = ["creator", "pro", "team"] as const;
export const yearlyUsdCents = { creator: 8640, pro: 27840, team: 47040 } as const;

function products() {
  return paidPlanIds.flatMap((planId) => [
    { planId, period: "monthly" as const, id: PLANS[planId].dodoProductId },
    { planId, period: "yearly" as const, id: process.env[`DODO_PRODUCT_${planId.toUpperCase()}_YEARLY`] ?? "" },
  ]);
}

export function yearlyBillingAvailable() {
  const ids = products().map(({ id }) => id);
  return process.env.ENABLE_YEARLY_BILLING === "true" && ids.every(Boolean) && new Set(ids).size === ids.length;
}

export function selectBillingProduct(planId: unknown, period: BillingPeriod) {
  return products().find((product) => product.id && product.planId === planId && product.period === period);
}

export function identifyBillingProduct(id: string | undefined) {
  if (!id) return undefined;
  const matches = products().filter((product) => product.id === id);
  return matches.length === 1 ? matches[0] : undefined;
}

export function isBillingPeriod(period: unknown): period is BillingPeriod {
  return period === "monthly" || period === "yearly";
}
