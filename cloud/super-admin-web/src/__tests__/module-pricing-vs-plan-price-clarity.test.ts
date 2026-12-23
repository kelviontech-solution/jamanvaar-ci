import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit: the "two plan price systems" finding -- a restaurant's Applications tab showed
 * a Product Modules box labeled plainly "Total: ₹X/mo" right next to the real subscription plan
 * price, with nothing saying which one is actually billed. Confirmed against
 * InvoicesService.billingCycleFor: only Plan.priceMonthly/priceYearly ever feeds an invoice; the
 * module-sum is never charged. Fixed to label it as a reference à-la-carte sum and state the real
 * billed amount next to it.
 */
describe('RestaurantDetailPage: module-sum pricing is labeled as reference, not a bill total', () => {
  const src = readFileSync(join(__dirname, '../pages/Restaurants/RestaurantDetailPage.tsx'), 'utf8');

  it('no longer labels the module sum as a plain, unqualified "Total"', () => {
    const start = src.indexOf('Product Module Catalog');
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, start + 1600);
    expect(block).not.toMatch(/>\s*Total: ₹/);
    expect(block).toMatch(/À la carte sum/);
  });

  it('states the real billed plan price next to the reference sum', () => {
    const start = src.indexOf('Product Module Catalog');
    const block = src.slice(start, start + 2200);
    expect(block).toMatch(/actually billed/);
    expect(block).toMatch(/activeSub\.plan\.priceMonthly/);
    expect(block).toMatch(/is never charged/);
  });
});
