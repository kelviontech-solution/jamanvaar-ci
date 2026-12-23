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

  it('is applied via the shared class to the remaining tables that use the shared data-table component', () => {
    const pages = [
      '../pages/AiAssistant/AiAssistantPage.tsx',
      '../pages/Backups/BackupsPage.tsx',
      '../pages/PlatformPayments/PlatformPaymentsDashboardPage.tsx',
      '../pages/ProductModules/ProductModulesPage.tsx',
      '../pages/QrOrdering/QrOrderingPage.tsx',
      '../pages/Restaurants/DeletedRestaurantsPage.tsx',
      '../pages/Team/TeamPage.tsx'
    ];
    for (const p of pages) {
      const src = readFileSync(join(__dirname, p), 'utf8');
      const thCount = (src.match(/className="col-actions"/g) ?? []).length;
      expect(thCount, `${p} should have the class on both <th> and <td>`).toBeGreaterThanOrEqual(2);
    }
  });

  it('is applied inline on the remaining bespoke (non data-table) tables', () => {
    const pages = [
      '../pages/Catalog/MasterCatalogPage.tsx',
      '../pages/Sandboxes/SandboxesPage.tsx',
      '../pages/OfflinePolicy/OfflinePolicyPage.tsx',
      '../pages/SyncMonitor/SyncMonitorPage.tsx'
    ];
    for (const p of pages) {
      const src = readFileSync(join(__dirname, p), 'utf8');
      const stickyCount = (src.match(/position: 'sticky', right: 0/g) ?? []).length;
      expect(stickyCount, `${p} should pin its Actions column inline on both <th> and <td>`).toBeGreaterThanOrEqual(2);
    }
  });
});
