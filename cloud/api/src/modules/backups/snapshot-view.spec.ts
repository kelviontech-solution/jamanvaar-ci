import { describe, expect, it } from 'vitest';
import { snapshotView } from './snapshot-view';
import { reportRows } from './backup-reports';
import { defaults } from './backup-schedule';
describe('snapshot browser', () => {
  const syncedEntities = Array.from({ length: 34 }, (_, i) => ({
    entityType: 'CUSTOMER',
    payload: { name: 'Guest ' + i, phone: '555', totalVisits: 5, totalSpend: 61, loyaltyPoints: 8, internal: 'private' }
  }));
  it('paginates allowlisted CRM fields and searches across pages', () => {
    const first = snapshotView({ syncedEntities });
    expect(first.rows.length).toBe(30);
    expect(first.total).toBe(34);
    expect(JSON.stringify(first)).not.toContain('private');
    expect(snapshotView({ syncedEntities }, 'CUSTOMER', '', 30).rows).toHaveLength(4);
    expect(snapshotView({ syncedEntities }, 'CUSTOMER', 'guest 32').rows).toEqual([['Guest 32', '555', '5', '61', '8', '']]);
    expect(reportRows({ syncedEntities })).toContain('Guest 32');
  });
  it('keeps missing data empty and converts order paise once', () => {
    expect(snapshotView({}).total).toBe(0);
    expect(snapshotView({ syncedOrders: [{ totalAmount: 12345 }] }, 'syncedOrders').rows[0][2]).toBe('123.45');
    expect(defaults.hourly).toBe(false);
  });
});
