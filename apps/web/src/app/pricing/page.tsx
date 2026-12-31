"use client";

import Link from "next/link";
import { useState, useEffect } from "react";
import { NavBar } from "../../components/LandingNav";
import { PricingPeriodToggle } from "../../components/PricingPeriodToggle";
import { useAuth } from "../../context/AuthContext";
import { apiFetch } from "../../lib/api";
import { cn } from "../../lib/cn";
import { MAX_FILES } from "../../lib/post-editor";
import { MONTHLY_PRICE_UNIT, PAID_PLANS, TRIAL_PLAN, YEARLY_BILLING_ENABLED, YEARLY_PREVIEW_NOTICE, formatUsd, pricingAmounts, pricingBenefits, pricingPlanLink, type BillingPeriod } from "../../lib/pricing-plans";

interface BillingStatus {
  plan: string;
  planStatus: string;
  planName: string;
  billingPeriod?: BillingPeriod | null;
}

const COMPARED_PLANS = [TRIAL_PLAN, ...PAID_PLANS];

const COMPARISON = [
  { feature: "Connected accounts", values: COMPARED_PLANS.map((plan) => String(plan.maxAccounts)) },
  { feature: "Posts per month", values: COMPARED_PLANS.map((plan) => String(plan.maxPostsPerMonth ?? "Unlimited")) },
  { feature: "Workspace members (including owner)", values: COMPARED_PLANS.map((plan) => String(plan.maxSeats)) },
  { feature: "Bulk CSV scheduling", values: ["✓", "✓", "✓", "✓"] },
  { feature: "Post templates", values: ["✓", "✓", "✓", "✓"] },
  { feature: "Content calendar", values: ["✓", "✓", "✓", "✓"] },
  { feature: "Files per post", values: COMPARED_PLANS.map(() => String(MAX_FILES)) },
  { feature: "API access & MCP", values: ["—", "—", "✓", "✓"] },
  { feature: "Outbound webhooks", values: ["—", "—", "✓", "✓"] },
];

const FAQ = [
  {
    q: "Is there a free trial?",
    a: `Start with a ${TRIAL_PLAN.days}-day free trial. Connect up to ${TRIAL_PLAN.maxAccounts} social accounts and schedule up to ${TRIAL_PLAN.maxPostsPerMonth} posts per month. No credit card is required to start.`,
  },
  {
    q: "Can I switch plans at any time?",
    a: "The workspace owner can change plans in Billing. Changes to an active subscription take effect immediately. Cancelling keeps access until the current billing period ends.",
  },
  {
    q: "What platforms are supported?",
    a: "You can connect and schedule posts for Instagram and LinkedIn in the web editor. Threads, TikTok and YouTube are planned for the web editor.",
  },
  {
    q: "Can I self-host Lilt?",
    a: "Yes. Lilt is open-source (AGPL-3.0). Billing is off by default on self-hosted instances.",
  },
  {
    q: "What is the API & MCP used for?",
    a: "The Lilt REST API and MCP server let you schedule posts programmatically from AI agents (Claude, Cursor), automation scripts, or custom integrations. Connect Claude.ai directly as a custom connector — no install needed. Available on Pro and Team plans.",
  },
  {
    q: "What payment methods are accepted?",
    a: "We use Dodo Payments. Cards, UPI (India), and other local payment methods are supported depending on your region.",
  },
];

const faqSchema = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ.map((item) => ({
    "@type": "Question",
    name: item.q,
    acceptedAnswer: { "@type": "Answer", text: item.a },
  })),
};

export default function PricingPage() {
  const { user, loading } = useAuth();
  const ctaHref = user ? "/dashboard" : "/register";
  const navCtaLabel = user ? "Go to scheduler" : "Get started free";
  const [period, setPeriod] = useState<BillingPeriod>("monthly");
  const yearly = period === "yearly";
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  const [billingStatus, setBillingStatus] = useState<BillingStatus | null>(null);
  const planLink = pricingPlanLink(user, period);

  useEffect(() => {
    let ignore = false;
    setBillingStatus(null);
    if (user) {
      apiFetch<BillingStatus>("/billing/status").then((status) => {
        if (!ignore) setBillingStatus(status);
      }).catch(() => {});
    }
    return () => { ignore = true; };
  }, [user]);

  return (
    <div className="min-h-screen bg-bg text-fg">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }} />
      <NavBar user={!!user} loading={loading} ctaHref={ctaHref} navCtaLabel={navCtaLabel} />

      <div className="mx-auto max-w-6xl px-5 pt-30 pb-24 md:px-12">

        {/* Hero */}
        <div className="mb-16 text-center">
          <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-brand-300 bg-brand-100 px-4 py-1.5 type-body-sb-xs uppercase tracking-wider text-brand-800">
            Pricing
          </div>
          <h1 className="mb-4 type-display-m-6 tracking-tight md:type-display-m-4">
            Simple, transparent pricing
          </h1>
          <p className="mx-auto mb-8 max-w-130 type-body-r-l text-muted">
            Start with a {TRIAL_PLAN.days}-day free trial. Compare prices in USD per workspace.
          </p>

          <PricingPeriodToggle value={period} onChange={setPeriod} />
          <p role="status" className="mt-2 min-h-11 type-body-r-s text-muted sm:min-h-5.5">
            {yearly && !YEARLY_BILLING_ENABLED ? YEARLY_PREVIEW_NOTICE : ""}
          </p>
        </div>

        {/* Plan cards */}
        <div className="mb-20 grid grid-cols-1 gap-5 md:grid-cols-3">
          {PAID_PLANS.map((plan) => {
            const isCurrent = (billingStatus?.billingPeriod ?? "monthly") === period
              && billingStatus?.planStatus === "active" && billingStatus?.plan === plan.id;
            const { monthlyCents, billedCents } = pricingAmounts(plan, period);
            return (
            <div
              key={plan.id}
              className={cn(
                "card relative flex flex-col px-7 py-8",
                isCurrent ? "border-brand-300 bg-brand-100" : plan.popular && "border-brand-300",
              )}
            >
              {isCurrent ? (
                <div className="absolute -top-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border border-border bg-bg px-3.5 py-1 type-body-sb-xs uppercase tracking-wider text-muted">
                  Current plan
                </div>
              ) : plan.popular && (
                <div className="absolute -top-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-accent px-3.5 py-1 type-body-sb-xs uppercase tracking-wider text-accent-fg">
                  Most popular
                </div>
              )}

              <div className="mb-6">
                <h2 className="mb-1.5 type-body-sb-l text-fg">{plan.name}</h2>
                <div className="type-body-r-s text-muted">{plan.description}</div>
              </div>

              <div className="mb-7">
                <div className="flex h-14.5 items-end gap-1.5">
                  <span key={period} className="shrink-0 type-head-sb-1 tracking-tight text-fg tabular-nums motion-safe:transition-opacity motion-safe:starting:opacity-60">
                    {formatUsd(monthlyCents)}
                  </span>
                  <span className="min-w-0 pb-2 wrap-break-word type-body-r-xs text-muted">
                    {MONTHLY_PRICE_UNIT}
                  </span>
                </div>
                <p className="min-h-5 type-body-r-xs text-muted">
                  {yearly ? `${formatUsd(billedCents)} / year` : ""}
                </p>
              </div>

              {!loading && (
                <Link
                  href={planLink.href}
                  className={cn(
                    "mb-7 w-full py-2.5 focus-visible:ring-2 focus-visible:ring-neutral-700 focus-visible:ring-offset-2",
                    isCurrent ? "btn-secondary bg-bg text-muted" : "btn-primary",
                  )}
                >
                  {planLink.label}
                </Link>
              )}

              <ul role="list" className="flex flex-1 flex-col gap-2.5">
                {pricingBenefits(plan).map((benefit) => (
                  <li key={benefit} className="flex items-center gap-2.5 type-body-r-s text-fg">
                    <span aria-hidden="true" className="shrink-0 text-green-700">✓</span>
                    {benefit}
                  </li>
                ))}
              </ul>
            </div>
            );
          })}
        </div>

        {/* Trial callout */}
        {!user && !loading && <div className="mb-20 flex flex-wrap items-center justify-center gap-5 rounded-2xl border border-brand-300 bg-brand-100 px-6 py-6 text-center md:px-8">
          <div>
            <div className="mb-1 type-body-sb-m text-fg">Not sure yet?</div>
            <div className="type-body-r-s text-muted">Try Lilt free for {TRIAL_PLAN.days} days with {TRIAL_PLAN.maxAccounts} social accounts and {TRIAL_PLAN.maxPostsPerMonth} posts per month.</div>
          </div>
          <Link href="/register" className="btn-primary whitespace-nowrap px-6 py-2.5">
            Start free trial
          </Link>
        </div>}

        {/* Comparison table */}
        <div className="mb-20">
          <h2 id="compare-plans-title" className="mb-8 text-center type-head-sb-5 tracking-tight text-fg md:type-head-sb-4">
            Compare plans
          </h2>
          <div role="region" aria-labelledby="compare-plans-title" tabIndex={0} className="relative overflow-x-auto focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-neutral-700">
            <table className="w-full min-w-150 border-collapse type-body-r-s">
              <thead>
                <tr className="border-b border-border">
                  <th scope="col" className="px-4 py-3 text-left type-body-sb-s text-muted">Feature</th>
                  {["Trial", ...PAID_PLANS.map((plan) => plan.name)].map(h => (
                    <th key={h} scope="col" className={cn(
                      "px-4 py-3 text-center type-body-sb-s",
                      h === "Pro" ? "text-brand-800" : "text-muted",
                    )}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {COMPARISON.map((row, i) => (
                  <tr key={row.feature} className={cn("border-b border-border", i % 2 !== 0 && "bg-surface/50")}>
                    <th scope="row" className="px-4 py-2.5 text-left font-normal text-muted">{row.feature}</th>
                    {row.values.map((val, j) => (
                      <td key={j} className={cn(
                        "px-4 py-2.5 text-center",
                        val === "✓" || val === "—" ? "type-body-sb-s" : "type-body-r-s",
                        val === "✓" ? "text-green-700" : val === "—" ? "text-neutral-400" : j === 2 ? "text-brand-800" : "text-muted",
                      )}>
                        {val === "✓" || val === "—" ? (
                          <><span aria-hidden="true">{val}</span><span className="sr-only">{val === "✓" ? "Included" : "Unavailable"}</span></>
                        ) : val}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* FAQ */}
        <div id="faq" className="mx-auto mb-20 max-w-170 scroll-mt-24">
          <h2 className="mb-8 text-center type-head-sb-5 tracking-tight text-fg md:type-head-sb-4">
            Frequently asked questions
          </h2>
          <div className="flex flex-col gap-0.5">
            {FAQ.map((item, i) => (
              <div key={i} className="overflow-hidden rounded-xl border border-border">
                <button
                  type="button"
                  aria-expanded={openFaq === i}
                  aria-controls={`pricing-faq-${i}`}
                  onClick={() => setOpenFaq(openFaq === i ? null : i)}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 px-5 py-4 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-neutral-700"
                >
                  <span className="type-body-sb-s text-fg">{item.q}</span>
                  <span aria-hidden="true" className={cn(
                    "shrink-0 type-body-r-m text-muted motion-safe:transition-transform motion-safe:duration-150",
                    openFaq === i && "rotate-45",
                  )}>+</span>
                </button>
                <div id={`pricing-faq-${i}`} hidden={openFaq !== i} className="px-5 pb-4 type-body-r-s text-muted">
                  {item.a}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Bottom CTA */}
        <div className="text-center">
          <p className="mb-4 type-body-r-s text-muted">
            Open-source · Self-hostable · AGPL-3.0
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            {!loading && (
              <Link href={ctaHref} className="btn-primary px-7 py-3 type-body-sb-m">
                {user ? "Go to scheduler" : "Start free trial"}
              </Link>
            )}
            <Link href="/docs" className="btn-secondary px-7 py-3 type-body-sb-m">
              Read the docs
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
