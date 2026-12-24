import { describe, it, expect } from 'vitest';
import { reconcileKioskLoyalty } from '../src/modules/payments/kiosk-loyalty-ledger';

/** Minimal in-memory stand-in for the parts of a Prisma transaction the kiosk ledger touches. */
function fakeTx(seed: Array<{ entityType: string; externalId: string; payload: unknown }> = []) {
  let seq = 0;
  const rows = seed.map((r, i) => ({ id: `row-${i}`, restaurantId: 'r1', deviceId: null as string | null, syncVersion: 1, seq: 0, ...r }));
  const match = (w: any) => (r: any) => r.restaurantId === w.restaurantId && r.entityType === w.entityType && r.externalId === w.externalId;
  return {
    rows,
    $executeRaw: async () => 0,
    $queryRaw: async () => [{ value: ++seq }],
    syncedEntity: {
      findUnique: async ({ where }: any) => rows.find(match(where.restaurantId_entityType_externalId)) ?? null,
      findMany: async ({ where }: any) => rows.filter((r) => r.restaurantId === where.restaurantId && r.entityType === where.entityType),
      update: async ({ where, data }: any) => {
        const r = rows.find((x) => x.id === where.id)!;
        r.payload = data.payload;
        r.seq = data.seq;
        r.syncVersion += 1;
        return r;
      },
      create: async ({ data }: any) => {
        const r = { id: `row-${rows.length}`, syncVersion: 1, ...data };
        rows.push(r);
        return r;
      }
    }
  };
}

const order = (over: Record<string, unknown> = {}) =>
  ({ restaurantId: 'r1', deviceId: 'kiosk-1', externalOrderId: 'ord-1', source: 'KIOSK', status: 'CONFIRMED', totalAmount: 50000, meta: { customerPhone: '+91 98765 43210', customerName: 'Asha' }, ...over }) as any;
const customer = (tx: ReturnType<typeof fakeTx>) => tx.rows.find((r) => r.entityType === 'CUSTOMER')?.payload as any;

describe('reconcileKioskLoyalty', () => {
  it('books points once for a paid kiosk order, using the restaurant earn rate, and creates the profile keyed by the normalised phone', async () => {
    const tx = fakeTx([{ entityType: 'LOYALTY_PROGRAM_SETTINGS', externalId: 'default', payload: { id: 'default', earnPoints: 2, perRupeesSpent: 100 } }]);
    await reconcileKioskLoyalty(tx as any, order(), { collectedPaise: 50000, refundedPaise: 0 });
    await reconcileKioskLoyalty(tx as any, order(), { collectedPaise: 50000, refundedPaise: 0 }); // a retry
    const c = customer(tx);
    expect(tx.rows.find((r) => r.entityType === 'CUSTOMER')?.externalId).toBe('9876543210');
    expect(c.loyaltyLedger['earn:ord-1']).toMatchObject({ points: 10, spend: 500, visits: 1 });
    expect(c.loyaltyPoints).toBe(60); // 50 welcome + 10 earned, never 70
    expect(c.totalVisits).toBe(1);
    expect(c.name).toBe('Asha');
  });

  it('applies the tier the order lifts the guest into, like POS does', async () => {
    const tx = fakeTx([
      { entityType: 'LOYALTY_TIER', externalId: 'gold', payload: { id: 'gold', minLifetimeSpend: 400, pointsMultiplier: 2 } },
      { entityType: 'CUSTOMER', externalId: '9876543210', payload: { phone: '9876543210', loyaltyPoints: 0, totalSpend: 0, totalVisits: 0, favoriteItemIds: [], recentOrderIds: [] } }
    ]);
    await reconcileKioskLoyalty(tx as any, order(), { collectedPaise: 50000, refundedPaise: 0 });
    expect(customer(tx).loyaltyLedger['earn:ord-1'].points).toBe(100); // 1 pt per ₹10 default x2
  });

  it('does nothing for an unpaid, cancelled, non-kiosk or phone-less order', async () => {
    for (const [o, b] of [
      [order(), { collectedPaise: 0, refundedPaise: 0 }],
      [order({ status: 'CANCELLED' }), { collectedPaise: 50000, refundedPaise: 0 }],
      [order({ source: 'POS' }), { collectedPaise: 50000, refundedPaise: 0 }],
      [order({ meta: {} }), { collectedPaise: 50000, refundedPaise: 0 }],
      [order({ meta: { customerPhone: '12' } }), { collectedPaise: 50000, refundedPaise: 0 }]
    ] as const) {
      const tx = fakeTx();
      await reconcileKioskLoyalty(tx as any, o, b);
      expect(tx.rows).toHaveLength(0);
    }
  });

  it('a refund takes back the matching share of points, once, leaving spend to the device that books the refund', async () => {
    const tx = fakeTx();
    await reconcileKioskLoyalty(tx as any, order(), { collectedPaise: 50000, refundedPaise: 0 });
    await reconcileKioskLoyalty(tx as any, order(), { collectedPaise: 50000, refundedPaise: 25000 });
    await reconcileKioskLoyalty(tx as any, order(), { collectedPaise: 50000, refundedPaise: 25000 });
    await reconcileKioskLoyalty(tx as any, order({ status: 'REFUNDED' }), { collectedPaise: 50000, refundedPaise: 50000 });
    const c = customer(tx);
    expect(c.loyaltyPoints).toBe(50); // the 50 earned points fully reversed, welcome balance kept
    expect(c.totalSpend).toBe(500);
  });

  it('keeps every existing ledger entry on an existing profile', async () => {
    const tx = fakeTx([{ entityType: 'CUSTOMER', externalId: '9876543210', payload: { phone: '9876543210', name: 'Asha K', loyaltyPoints: 120, favoriteItemIds: [], recentOrderIds: ['old'], loyaltyBaseline: { points: 20, spend: 0, visits: 0 }, loyaltyLedger: { 'earn:pos-1': { points: 100, spend: 1000, visits: 1, at: '2026-01-01T00:00:00.000Z' } } } }]);
    await reconcileKioskLoyalty(tx as any, order(), { collectedPaise: 50000, refundedPaise: 0 });
    const c = customer(tx);
    expect(c.loyaltyPoints).toBe(170);
    expect(c.name).toBe('Asha K');
    expect(c.recentOrderIds).toEqual(['ord-1', 'old']);
  });

  it('honours the minimum bill to earn, still counting the visit', async () => {
    const tx = fakeTx([{ entityType: 'LOYALTY_PROGRAM_SETTINGS', externalId: 'default', payload: { id: 'default', earnPoints: 1, perRupeesSpent: 10, minBillToEarn: 600 } }]);
    await reconcileKioskLoyalty(tx as any, order(), { collectedPaise: 50000, refundedPaise: 0 });
    expect(customer(tx).loyaltyLedger['earn:ord-1']).toMatchObject({ points: 0, spend: 500, visits: 1 });
  });
});
