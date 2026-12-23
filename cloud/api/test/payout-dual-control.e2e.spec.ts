import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

const APPS = ['POS', 'POS_ADMIN', 'CAPTAIN', 'KDS', 'KIOSK', 'KIOSK_ADMIN'];

/**
 * security-audit (Phase 5): "dual-control approval for large payouts" -- deferred earlier in
 * this audit as needing its own schema/design pass rather than a rushed addition. The schema
 * already had an unused APPROVED status in RestaurantPayoutStatus (nothing ever set it); this
 * adds the missing approve() step and the threshold check in markPaid() that actually enforces
 * it, without changing the existing single-admin flow for an ordinary-sized payout.
 */
describe('Payouts: dual-control approval above the threshold', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const adminAEmail = `test-dualctl-a-${stamp}@example.com`;
  const adminBEmail = `test-dualctl-b-${stamp}@example.com`;
  const password = 'correct-horse-battery-staple';
  let tokenA: string;
  let tokenB: string;
  let planId: string;
  const ids: string[] = [];

  const authed = (method: 'get' | 'post' | 'patch', url: string, token: string) => request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);

  const makeRestaurant = async (label: string) => {
    const res = await authed('post', '/api/v1/restaurants', tokenA).send({
      name: `TEST DualCtl ${label} ${stamp}`,
      ownerName: 'Owner',
      ownerEmail: `dualctl-${label}-${stamp}@test.example.com`
    });
    const rid = res.body.restaurant.id as string;
    ids.push(rid);
    await authed('post', '/api/v1/subscriptions', tokenA).send({ restaurantId: rid, planId, status: 'ACTIVE', expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(), applications: APPS });
    await prisma.runAsTenant(rid, (tx) => tx.restaurantPaymentConnection.create({ data: { restaurantId: rid, status: 'ACTIVE' } }));
    await prisma.runAsPlatform((tx) => tx.restaurantPaymentConnection.update({ where: { restaurantId: rid }, data: { settlementAccountNumberEncrypted: null, settlementUpiVpa: 'owner@upi' } }));
    expect((await authed('patch', `/api/v1/payments/payouts/bank-verification/${rid}`, tokenA).send({ status: 'VERIFIED', password })).status).toBe(200);
    return rid;
  };

  const seedPayment = async (rid: string, amount: number) => {
    const bps = 300;
    const platformAmount = Math.round((amount * bps) / 10000);
    const order = await prisma.runAsTenant(rid, (tx) => tx.order.create({ data: { restaurantId: rid, externalOrderId: `dualctl-${stamp}-${Math.random()}`, items: [], subtotal: amount, taxAmount: 0, totalAmount: amount, status: 'PAID' } }));
    return prisma.runAsTenant(rid, (tx) =>
      tx.paymentTransaction.create({
        data: {
          orderId: order.id, restaurantId: rid,
          providerOrderId: `pay_dualctl_${stamp}_${Math.random()}`, providerPaymentId: `pay_rzp_dualctl_${stamp}_${Math.random()}`,
          amount, status: 'SUCCESS', paidAt: new Date(), commissionBps: bps, platformAmount, restaurantAmount: amount - platformAmount
        }
      })
    );
  };

  const makePayout = async (rid: string, amount: number) => {
    await seedPayment(rid, amount);
    const eod = await authed('post', '/api/v1/payments/payouts/run-eod', tokenA).send({});
    expect(eod.status).toBe(201);
    const list = await authed('get', `/api/v1/payments/payouts?restaurantId=${rid}`, tokenA);
    return list.body.rows[0].id as string;
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminAEmail, password });
    await createTestPlatformUser(prisma, { email: adminBEmail, password });
    tokenA = (await platformLogin(app, adminAEmail, password)).body.accessToken;
    tokenB = (await platformLogin(app, adminBEmail, password)).body.accessToken;
    const plan = await authed('post', '/api/v1/plans', tokenA).send({ tier: 'PRO', name: `TEST DualCtl Plan ${stamp}`, priceMonthly: 700000, maxBranches: 3, maxDevices: 20, maxUsers: 20, entitlements: { selfOrderKiosk: true } });
    planId = plan.body.id;
  }, 120_000);

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: { in: ids } } }));
    if (planId) await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: planId } }));
    await prisma.platformUser.deleteMany({ where: { email: { in: [adminAEmail, adminBEmail] } } });
    await app.close();
  });

  it('an ordinary-sized payout is unaffected: mark-paid still works straight from PENDING, by one admin', async () => {
    const rid = await makeRestaurant('small');
    const payoutId = await makePayout(rid, 50000); // ₹500 net -- far below the ₹1,00,000 default threshold
    const res = await authed('patch', `/api/v1/payments/payouts/${payoutId}/mark-paid`, tokenA).send({ utr: `UTR-SMALL-${stamp}`, password });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('PAID');
  });

  it('a large payout refuses mark-paid from PENDING, and says why', async () => {
    const rid = await makeRestaurant('large1');
    const payoutId = await makePayout(rid, 12_000_000); // net ~₹1,16,400 -- above the ₹1,00,000 default threshold
    const res = await authed('patch', `/api/v1/payments/payouts/${payoutId}/mark-paid`, tokenA).send({ utr: `UTR-LARGE1-${stamp}`, password });
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/dual-control threshold/);
  });

  it('approving a large payout, then marking it paid by the SAME admin, is refused', async () => {
    const rid = await makeRestaurant('large2');
    const payoutId = await makePayout(rid, 12_000_000);
    const approve = await authed('patch', `/api/v1/payments/payouts/${payoutId}/approve`, tokenA).send({ password });
    expect(approve.status).toBe(200);
    expect(approve.body.status).toBe('APPROVED');

    const sameAdmin = await authed('patch', `/api/v1/payments/payouts/${payoutId}/mark-paid`, tokenA).send({ utr: `UTR-LARGE2-${stamp}`, password });
    expect(sameAdmin.status).toBe(403);
    expect(sameAdmin.body.message).toMatch(/different admin/);
  });

  it('approving a large payout, then marking it paid by a DIFFERENT admin, succeeds', async () => {
    const rid = await makeRestaurant('large3');
    const payoutId = await makePayout(rid, 12_000_000);
    expect((await authed('patch', `/api/v1/payments/payouts/${payoutId}/approve`, tokenA).send({ password })).status).toBe(200);

    const otherAdmin = await authed('patch', `/api/v1/payments/payouts/${payoutId}/mark-paid`, tokenB).send({ utr: `UTR-LARGE3-${stamp}`, password });
    expect(otherAdmin.status).toBe(200);
    expect(otherAdmin.body.status).toBe('PAID');

    const logged = await prisma.runAsPlatform((tx) => tx.auditLog.findFirst({ where: { action: 'PAYOUT_APPROVED_FOR_PAYMENT', restaurantId: rid }, orderBy: { createdAt: 'desc' } }));
    expect(logged).toBeTruthy();
  });

  it('approve requires the step-up password, and only works from PENDING', async () => {
    const rid = await makeRestaurant('large4');
    const payoutId = await makePayout(rid, 12_000_000);
    expect((await authed('patch', `/api/v1/payments/payouts/${payoutId}/approve`, tokenA).send({ password: 'wrong' })).status).toBe(403);

    expect((await authed('patch', `/api/v1/payments/payouts/${payoutId}/approve`, tokenA).send({ password })).status).toBe(200);
    // Already APPROVED -- approving again is refused, not silently repeated.
    expect((await authed('patch', `/api/v1/payments/payouts/${payoutId}/approve`, tokenA).send({ password })).status).toBe(403);
  });
});
