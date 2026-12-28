import { expect, it } from "vitest";
import { formatUsd, PAID_PLANS, pricingAmounts } from "./pricing-plans";

it.each([
  [0, 900, 720, 8640, "$9", "$7.20", "$86.40"],
  [1, 2900, 2320, 27840, "$29", "$23.20", "$278.40"],
  [2, 4900, 3920, 47040, "$49", "$39.20", "$470.40"],
] as const)("calculates and formats USD for plan %i", (index, monthly, equivalent, yearly, monthlyLabel, equivalentLabel, yearlyLabel) => {
  const plan = PAID_PLANS[index];
  expect(pricingAmounts(plan, "monthly")).toEqual({ monthlyCents: monthly, billedCents: monthly });
  expect(pricingAmounts(plan, "yearly")).toEqual({ monthlyCents: equivalent, billedCents: yearly });
  expect([monthly, equivalent, yearly].map(formatUsd)).toEqual([monthlyLabel, equivalentLabel, yearlyLabel]);
});
