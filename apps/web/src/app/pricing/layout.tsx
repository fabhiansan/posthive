import type { Metadata } from "next";
import { PAID_PLANS, TRIAL_PLAN, formatUsd } from "../../lib/pricing-plans";

const monthlyPrices = PAID_PLANS.map((plan) => `${plan.name} ${formatUsd(plan.monthlyCents)}`).join(", ");
const description = `Start with a ${TRIAL_PLAN.days}-day free trial. Monthly prices in USD per workspace are ${monthlyPrices}.`;

export const metadata: Metadata = {
  title: "Pricing",
  description,
  openGraph: {
    title: "Lilt Pricing — Simple & Transparent",
    description,
    url: "https://posthive.co/pricing",
    images: [
      {
        url: "/api/og?layout=pricing&title=Lilt%20Pricing&desc=Simple%20plans%20for%20every%20team.",
        width: 1200,
        height: 630,
        alt: "Lilt Pricing — Simple & Transparent",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Lilt Pricing — Simple & Transparent",
    description,
    images: ["/api/og?layout=pricing&title=Lilt%20Pricing&desc=Simple%20plans%20for%20every%20team."],
  },
};

export default function PricingLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
