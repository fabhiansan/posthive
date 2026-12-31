import { isOwnerRole } from "./permissions";
import type { AuthUser } from "./auth";

export const MONTHLY_PRICE_UNIT = "per workspace / month";
export type BillingPeriod = "monthly" | "yearly";
export const YEARLY_DISCOUNT_PERCENT = 20;
export const YEARLY_PREVIEW_NOTICE = "Yearly billing is coming soon. Monthly billing is available.";
export const YEARLY_BILLING_ENABLED = process.env.NEXT_PUBLIC_ENABLE_BILLING === "true"
  && process.env.NEXT_PUBLIC_ENABLE_YEARLY_BILLING === "true";

const usdFormatter = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function formatUsd(cents: number) {
  const amount = usdFormatter.format(cents / 100);
  return cents % 100 === 0 ? amount.slice(0, -3) : amount;
}

// Display data for the hosted plans. Checkout sends a plan ID and takes the actual amount from Dodo.
// Usage limits mirror apps/api/src/lib/plans.ts; billing status remains authoritative for a workspace.
export const TRIAL_PLAN = { days: 14, maxAccounts: 3, maxSeats: 1, maxPostsPerMonth: 30 };

export const PAID_PLANS = [
  {
    id: "creator",
    name: "Creator",
    description: "For creators planning and scheduling their own content.",
    monthlyCents: 900,
    maxAccounts: 5,
    maxSeats: 2,
    maxPostsPerMonth: 400,
    popular: false,
  },
  {
    id: "pro",
    name: "Pro",
    description: "For busy teams publishing across more accounts.",
    monthlyCents: 2900,
    maxAccounts: 15,
    maxSeats: 3,
    maxPostsPerMonth: null,
    popular: true,
  },
  {
    id: "team",
    name: "Team",
    description: "For agencies and teams managing multiple brands.",
    monthlyCents: 4900,
    maxAccounts: 50,
    maxSeats: 4,
    maxPostsPerMonth: null,
    popular: false,
  },
] as const;

type PaidPlan = (typeof PAID_PLANS)[number];

export function pricingAmounts(plan: PaidPlan, period: BillingPeriod) {
  if (period === "monthly") {
    return { monthlyCents: plan.monthlyCents, billedCents: plan.monthlyCents };
  }

  const billedCents = Math.round(plan.monthlyCents * 12 * (100 - YEARLY_DISCOUNT_PERCENT) / 100);
  return { monthlyCents: Math.round(billedCents / 12), billedCents };
}

export function pricingBenefits(plan: PaidPlan) {
  return [
    `${plan.maxAccounts} social accounts`,
    plan.maxPostsPerMonth === null ? "Unlimited posts" : `${plan.maxPostsPerMonth} posts per month`,
    `${plan.maxSeats} workspace members`,
    plan.id === "team" ? "Team roles & permissions" : "Content calendar",
    ...(plan.id === "creator" ? ["Bulk CSV scheduling", "Post templates"] : ["API & MCP access", "Outbound webhooks"]),
  ];
}

export function pricingPlanLink(user: Pick<AuthUser, "role"> | null, period: BillingPeriod = "monthly") {
  if (!user) return { href: "/register", label: "Get started" };
  if (isOwnerRole(user.role)) {
    if (period === "yearly") {
      return YEARLY_BILLING_ENABLED
        ? { href: "/billing?period=yearly", label: "Manage yearly plan" }
        : { href: "/billing", label: "Manage monthly plan" };
    }
    return { href: YEARLY_BILLING_ENABLED ? "/billing?period=monthly" : "/billing", label: "Manage plan" };
  }
  return { href: "/dashboard", label: "Go to scheduler" };
}
