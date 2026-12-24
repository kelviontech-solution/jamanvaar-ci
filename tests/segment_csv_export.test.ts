import { describe, it, expect } from 'vitest';
import type { CustomerAccount } from '@jamanvaar/types';
import { buildCustomerExportCsv } from '../apps/restaurant-system/pos-admin/src/components/customers/customerCsvExport';

/**
 * Per-segment CSV export (SegmentBuilderModal): reuses the same shared builder the CRM directory
 * export does, just scoped to one segment's matching customers instead of the whole directory.
 * This covers the builder itself -- the download trigger is a thin DOM wrapper around it.
 */
describe('buildCustomerExportCsv', () => {
  const customer = (overrides: Partial<CustomerAccount> & { phone: string }): CustomerAccount => ({
    name: 'Guest', loyaltyPoints: 0, favoriteItemIds: [], recentOrderIds: [], ...overrides
  });

  it('produces a header row plus one row per customer, in order', () => {
    const csv = buildCustomerExportCsv([
      customer({ phone: '9000000001', name: 'Ramesh Patel', totalVisits: 5, totalSpend: 2500, loyaltyPoints: 120 }),
      customer({ phone: '9000000002', name: 'Priya Shah' })
    ]);
    const lines = csv.split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Customer Name');
    expect(lines[1]).toContain('Ramesh Patel');
    expect(lines[1]).toContain('2500');
    expect(lines[2]).toContain('Priya Shah');
  });

  it('neutralises a formula-injection attempt in a customer name (B2-061-style)', () => {
    const csv = buildCustomerExportCsv([customer({ phone: '9000000003', name: '=HYPERLINK("http://evil.test","Click")' })]);
    const dataLine = csv.split('\r\n')[1];
    expect(dataLine.startsWith('"\'=')).toBe(true);
  });

  it('reflects marketing consent plainly', () => {
    const csv = buildCustomerExportCsv([
      customer({ phone: '9000000004', name: 'Opted In', marketingConsent: { email: true, whatsapp: true, source: 'POS_STAFF_ENTRY', at: '2026-12-01T00:00:00Z' } }),
      customer({ phone: '9000000005', name: 'Declined', marketingConsent: { email: false, whatsapp: false, source: 'POS_STAFF_ENTRY', at: '2026-12-01T00:00:00Z' } }),
      customer({ phone: '9000000006', name: 'Never Asked' })
    ]);
    const lines = csv.split('\r\n');
    expect(lines[1]).toContain('Opted in');
    expect(lines[2]).toContain('Declined');
    expect(lines[3]).toContain('Not asked');
  });

  it('returns just the header for an empty customer list', () => {
    const csv = buildCustomerExportCsv([]);
    expect(csv.split('\r\n')).toHaveLength(1);
  });
});
