"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRightIcon, CheckIcon } from "lucide-react";
import type { AuthUser } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { MONTHLY_PRICE_UNIT, PAID_PLANS, TRIAL_PLAN, YEARLY_BILLING_ENABLED, YEARLY_PREVIEW_NOTICE, formatUsd, pricingAmounts, pricingBenefits, pricingPlanLink, type BillingPeriod } from "@/lib/pricing-plans";
import { PricingPeriodToggle } from "../PricingPeriodToggle";

type Props = {
  user: Pick<AuthUser, "role"> | null;
  loading: boolean;
};

export function PricingSection({ user, loading }: Props) {
  const [period, setPeriod] = useState<BillingPeriod>("monthly");
  const yearly = period === "yearly";
  const link = pricingPlanLink(user, period);

  return (
    <section id="pricing" aria-labelledby="pricing-title" className="scroll-mt-24 px-5 py-20 sm:px-6 lg:scroll-mt-32 xl:py-32.5">
      <div className="mx-auto max-w-280">
        <div className="scroll-hidden d1 flex flex-col items-center text-center">
          <p className="flex min-h-8 items-center rounded-full border border-neutral-900 px-4 type-body-sb-xs tracking-wide text-neutral-800">
            PRICING
          </p>
          <h2 id="pricing-title" className="mt-6 max-w-165 text-balance type-display-m-6 tracking-tight text-neutral-900 sm:[font:500_3.5rem/3.75rem_var(--ff-barlow)] lg:text-wrap">
            Simple pricing that grows with you.
          </h2>
          <div className="mt-7">
            <PricingPeriodToggle value={period} onChange={setPeriod} />
          </div>
          <p role="status" className="mt-2 min-h-11 type-body-r-s text-neutral-600 sm:min-h-5.5">
            {yearly && !YEARLY_BILLING_ENABLED ? YEARLY_PREVIEW_NOTICE : ""}
          </p>
          <p className="mt-3 type-body-r-s text-neutral-600">{TRIAL_PLAN.days}-day free trial. No credit card required.</p>
        </div>

        <div className="mx-auto mt-9 grid max-w-112 gap-5 lg:max-w-none lg:grid-cols-3 xl:mt-12">
          {PAID_PLANS.map((plan, index) => {
            const featured = plan.popular;
            const action = !user && featured ? "Start free trial" : link.label;
            const { monthlyCents, billedCents } = pricingAmounts(plan, period);

            return (
              <div key={plan.id} className={cn("scroll-hidden", ["d2", "d3", "d4"][index], !featured && "lg:mt-11")}>
                <article className={cn(
                  "flex h-full min-w-0 flex-col rounded-[28px] border p-2 hover:shadow-md motion-safe:transition-[transform,box-shadow] motion-safe:hover:-translate-y-0.5",
                  featured ? "border-transparent bg-linear-to-b from-neutral-700 to-brand-800" : "border-neutral-50 bg-neutral-50/45",
                )}>
                  {featured && <p className="px-4 pt-1.5 pb-3 type-body-sb-xs tracking-wider text-brand-500">MOST POPULAR</p>}
                  <div className="flex flex-col rounded-[22px] border border-neutral-50 bg-white p-5 shadow-sm xl:p-7">
                    <h3 className="type-display-m-6 text-neutral-900">{plan.name}</h3>
                    <p className="mt-0.5 type-body-r-s text-neutral-600 lg:min-h-11">{plan.description}</p>
                    <div className="mt-6 flex h-14 items-end gap-2 xl:mt-9 xl:h-18">
                      <span key={period} className="shrink-0 type-display-m-5 text-neutral-900 tabular-nums motion-safe:transition-opacity motion-safe:starting:opacity-60 xl:type-display-m-3">{formatUsd(monthlyCents)}</span>
                      <span className="min-w-0 pb-2 wrap-break-word type-body-r-xs text-neutral-600 xl:pb-2.5">{MONTHLY_PRICE_UNIT}</span>
                    </div>
                    <p className="min-h-5 type-body-r-xs text-neutral-600">
                      {yearly ? `${formatUsd(billedCents)} / year` : ""}
                    </p>
                    <div className="mt-5 min-h-12">
                      {!loading && (
                        <Link
                          href={link.href}
                          className={cn(
                            "group flex min-h-12 w-full touch-manipulation items-center justify-between gap-3 rounded-xl px-4 type-body-sb-s text-neutral-900 focus-visible:ring-2 focus-visible:ring-neutral-800 focus-visible:ring-offset-2 motion-safe:transition-colors",
                            featured ? "bg-brand-500 hover:bg-brand-400" : "border border-neutral-900 hover:bg-brand-50",
                          )}
                        >
                          {action}
                          <ArrowRightIcon aria-hidden="true" className="size-4 shrink-0 motion-safe:transition-transform motion-safe:group-hover:translate-x-[3px]" />
                        </Link>
                      )}
                    </div>
                  </div>

                  <ul role="list" className={cn("grid gap-3 px-4 py-6 type-body-r-s xl:px-5", featured ? "text-white" : "text-neutral-900")}>
                    {pricingBenefits(plan).map((benefit) => (
                      <li key={benefit} className="flex items-start gap-2.5">
                        <CheckIcon aria-hidden="true" className={cn("mt-0.75 size-4 shrink-0", featured ? "text-brand-500" : "text-green-800")} strokeWidth={2.5} />
                        <span>{benefit}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              </div>
            );
          })}
        </div>
        <p className="mt-5 text-center type-body-r-xs text-neutral-600">Workspace member limits include the owner.</p>
      </div>
    </section>
  );
}
