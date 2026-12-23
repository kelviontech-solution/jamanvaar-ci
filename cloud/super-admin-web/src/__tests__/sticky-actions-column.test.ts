import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit: on a wide table that scrolls horizontally, the Actions column scrolled away
 * with everything else -- reaching it meant scrolling all the way right first. Pinned it to the
 * table's right edge (position: sticky) on the highest-traffic tables.
 */
describe('Phase 4: sticky Actions column on wide tables', () => {
  it('shared.css defines the sticky col-actions rule', () => {
    const src = readFileSync(join(__dirname, '../components/shared.css'), 'utf8');
    expect(src).toMatch(/\.data-table th\.col-actions,\s*\n\.data-table td\.col-actions \{/);
    expect(src).toMatch(/position: sticky;/);
    expect(src).toMatch(/right: 0;/);
  });

  it('is applied to both the header and body cell on every high-traffic list page', () => {
    const pages = [
      '../pages/Restaurants/RestaurantsListPage.tsx',
      '../pages/Subscriptions/SubscriptionsListPage.tsx',
      '../pages/Devices/DevicesListPage.tsx',
      '../pages/ActivationKeys/ActivationKeysListPage.tsx',
      '../pages/Payouts/PayoutsListPage.tsx',
      '../pages/PaymentConnections/PaymentConnectionsListPage.tsx',
      '../pages/Billing/BillingPage.tsx',
      '../pages/Plans/PlansListPage.tsx'
    ];
    for (const p of pages) {
      const src = readFileSync(join(__dirname, p), 'utf8');
      const thCount = (src.match(/className="col-actions"/g) ?? []).length;
      expect(thCount, `${p} should have the class on both <th> and <td>`).toBeGreaterThanOrEqual(2);
    }
  });
});
