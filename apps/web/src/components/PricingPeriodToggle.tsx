"use client";

import { useId } from "react";
import { YEARLY_DISCOUNT_PERCENT, type BillingPeriod } from "../lib/pricing-plans";

export function PricingPeriodToggle({
  value,
  onChange,
}: {
  value: BillingPeriod;
  onChange: (period: BillingPeriod) => void;
}) {
  const name = useId();

  return (
    <fieldset className="relative inline-flex max-w-full min-w-0 rounded-full bg-brand-100 p-1">
      <legend className="sr-only">Billing period</legend>
      {(["monthly", "yearly"] as const).map((period) => (
        <label key={period} className="relative cursor-pointer touch-manipulation">
          <input
            className="peer sr-only"
            type="radio"
            name={name}
            value={period}
            checked={period === value}
            onChange={() => onChange(period)}
          />
          <span className="flex min-h-10 items-center justify-center gap-1.5 rounded-full px-3 type-body-sb-s text-neutral-900 peer-checked:bg-white peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-inset peer-focus-visible:ring-neutral-700 motion-safe:transition-colors sm:px-5">
            {period === "monthly" ? "Monthly" : "Yearly"}
            {period === "yearly" && (
              <span className="rounded-full bg-neutral-900 px-2 py-0.5 whitespace-nowrap type-body-sb-xs text-brand-500">
                Save {YEARLY_DISCOUNT_PERCENT}%
              </span>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
