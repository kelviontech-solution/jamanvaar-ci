import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit critical #2: the first invoice (InvoicesService.billingCycleFor, cloud/api)
 * charges a plan's full annual price whenever that plan has priceYearly set, over whatever
 * period "Initial License Validity (Days)" was left at here -- and that field's form state
 * defaulted to a flat 30 days for every plan, with no connection to which price the plan
 * actually has. Picking a yearly-priced plan and leaving the default untouched invoiced a
 * year's price for a 30-day period (evidence: a live JAMANVAAR PRO invoice reading "30 Days" /
 * Rs.7,000 + GST, while the same plan's monthly price is Rs.580). Fixed by having
 * handleSelectPlan set the duration to match whichever cycle the selected plan will actually be
 * charged on. This file's render environment has no DOM (vitest runs with environment: 'node'),
 * so the fix is pinned at the source level, matching the convention in
 * onboarding-draft-no-secrets.test.ts elsewhere in this package.
 */
describe('OnboardRestaurantPage: Initial License Validity always matches the selected plan\'s billing cycle', () => {
  const src = readFileSync(join(__dirname, '../pages/Onboarding/OnboardRestaurantPage.tsx'), 'utf8');

  it('handleSelectPlan sets durationDays to 365 for a plan with priceYearly, 30 otherwise, unless status is TRIAL', () => {
    const start = src.indexOf('function handleSelectPlan(plan: Plan)');
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, start + 1100);
    expect(block).toMatch(/durationDays:\s*f\.status === 'TRIAL'\s*\?\s*f\.durationDays\s*:\s*plan\.priceYearly != null \? '365' : '30'/);
  });

  it('handleSelectPlan also sets billingCycle to match, so the (disabled) selector reflects reality', () => {
    const start = src.indexOf('function handleSelectPlan(plan: Plan)');
    const block = src.slice(start, start + 1100);
    expect(block).toMatch(/billingCycle:\s*plan\.priceYearly != null \? 'yearly' : 'monthly'/);
  });

  it('the stale "always charges the plan\'s monthly price" hint is gone from the Billing Cycle field', () => {
    expect(src).not.toMatch(/Not yet supported.*always charges the plan.s monthly price/s);
  });

  it('warns visibly when the validity is left short on a plan that actually has an annual price', () => {
    expect(src).toMatch(/selectedPlan\?\.priceYearly != null && Number\(planForm\.durationDays\) < 300 && planForm\.status !== 'TRIAL'/);
  });
});
