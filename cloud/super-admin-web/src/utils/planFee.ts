/**
 * What a plan really charges. A plan sold yearly also carries a rounded monthly figure (₹420 for ₹5,000 a year) that is
 * never billed, so anything shown to a person has to come from the yearly price.
 */
export interface PricedPlan {
  priceMonthly: number;
  priceYearly?: number | null;
}

export const rupees = (paise: number): string => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** The monthly figure: the true average for a yearly plan. */
export const planMonthly = (plan: PricedPlan): string => rupees(plan.priceYearly ? Math.round(plan.priceYearly / 12) : plan.priceMonthly);

/** The amount and period actually billed. */
export const planBilled = (plan: PricedPlan): string => (plan.priceYearly ? `${rupees(plan.priceYearly)}/yr` : `${rupees(plan.priceMonthly)}/mo`);

/** The billed fee, with the average month for yearly plans. */
export const planFee = (plan: PricedPlan): string => (plan.priceYearly ? `${planBilled(plan)} (avg ${planMonthly(plan)}/mo)` : planBilled(plan));
