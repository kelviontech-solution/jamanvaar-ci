import { describe, it, expect } from 'vitest';
import { planBilled, planFee, planMonthly } from '../utils/planFee';

/** SA-10 / SA-11: a yearly plan's stored ₹420 "monthly price" is never billed and must not be shown as a price. */
describe('plan price wording', () => {
  const core = { priceMonthly: 42000, priceYearly: 500000 };

  it('shows a yearly plan at its yearly price and true monthly average', () => {
    expect(planBilled(core)).toBe('₹5,000/yr');
    expect(planMonthly(core)).toBe('₹416.67');
    expect(planFee(core)).toBe('₹5,000/yr (avg ₹416.67/mo)');
    expect(planFee(core)).not.toContain('420');
  });

  it('shows a monthly-only plan at its monthly price', () => {
    expect(planFee({ priceMonthly: 58000, priceYearly: null })).toBe('₹580/mo');
  });
});
