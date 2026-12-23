import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** security-audit (Phase 5): "health score breakdown and per-row actions" for the Restaurant Health board. */
describe('Phase 5: Restaurant Health — score breakdown and per-row actions', () => {
  const src = readFileSync(join(__dirname, '../pages/RestaurantHealth/RestaurantHealthPage.tsx'), 'utf8');

  it('the score is expandable into a full breakdown', () => {
    expect(src).toMatch(/toggleExpanded/);
    expect(src).toMatch(/Score breakdown \(starts at 100\)/);
  });

  it('offers a per-row action link for every category a restaurant-detail tab exists for', () => {
    expect(src).toMatch(/subscription: \{ tab: 'subscription', label: 'Subscription' \}/);
    expect(src).toMatch(/billing: \{ tab: 'billing', label: 'Billing' \}/);
    expect(src).toMatch(/devices: \{ tab: 'devices', label: 'Devices' \}/);
    expect(src).toMatch(/support: \{ tab: 'support', label: 'Support' \}/);
  });

  it('has an Actions column', () => {
    expect(src).toMatch(/<th style=\{\{ padding: '12px 14px', width: '22%', textAlign: 'right' \}\}>Actions<\/th>/);
  });
});
