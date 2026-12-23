import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit: "clear empty states with Clear search" -- five EmptyState blocks told the
 * operator to "try a different search" or "try a different filter" with no button to actually do
 * that, so clearing meant manually reaching for the search box or filter chips themselves.
 */
describe('Empty states with a search/filter-dependent message offer a Clear action', () => {
  it('BillingPage receivables table', () => {
    const src = readFileSync(join(__dirname, '../pages/Billing/BillingPage.tsx'), 'utf8');
    const start = src.indexOf("title={receivables.loading");
    const block = src.slice(start, start + 450);
    expect(block).toMatch(/Clear search/);
  });

  it('DevicesListPage', () => {
    const src = readFileSync(join(__dirname, '../pages/Devices/DevicesListPage.tsx'), 'utf8');
    const start = src.indexOf('No devices match your current filters');
    const block = src.slice(start, start + 300);
    expect(block).toMatch(/Clear filters/);
  });

  it('RestaurantHealthPage', () => {
    const src = readFileSync(join(__dirname, '../pages/RestaurantHealth/RestaurantHealthPage.tsx'), 'utf8');
    const start = src.indexOf('No restaurants match');
    const block = src.slice(start, start + 450);
    expect(block).toMatch(/Clear search/);
  });

  it('WhatsAppOrderingPage', () => {
    const src = readFileSync(join(__dirname, '../pages/WhatsAppOrdering/WhatsAppOrderingPage.tsx'), 'utf8');
    const start = src.indexOf('No restaurants match');
    const block = src.slice(start, start + 600);
    expect(block).toMatch(/Clear search/);
  });

  it('DeletedRestaurantsPage', () => {
    const src = readFileSync(join(__dirname, '../pages/Restaurants/DeletedRestaurantsPage.tsx'), 'utf8');
    const start = src.indexOf('No deleted restaurants');
    const block = src.slice(start, start + 450);
    expect(block).toMatch(/Clear search/);
  });
});
