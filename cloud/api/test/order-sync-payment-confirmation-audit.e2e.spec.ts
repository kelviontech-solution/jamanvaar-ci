import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * POS audit follow-up #6: a manual "payment received" confirmation (the cashier marking a UPI
 * or card payment received at the counter, not a settled gateway callback) changed the order's
 * own record but never reached the audit trail itself -- unlike the equivalent QR-ordering
 * actions (QR_PARTIAL_CASH_COLLECTED, QR_COUNTER_COLLECTED), which already did.
 */
describe('manual "payment received" confirmation reaches the audit trail (POS audit follow-up #6)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const adminEmail = `test-paidconfirm-admin-${Date.now()}@example.com`;
  const adminPassword = 'correct-horse-battery-staple';
  let platformToken: string;
  let restaurantId: string;
  let planId: string;
  let posToken: string;

  const authed = (method: 'get' | 'post' | 'patch', url: string, token: string) =>
    request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: adminPassword });
    platformToken = (await platformLogin(app, adminEmail, adminPassword)).body.accessToken;

    const r = await authed('post', '/api/v1/restaurants', platformToken).send({ name: `TEST PaidConfirm ${Date.now()}`, ownerName: 'Owner', ownerEmail: `paidconfirm-${Date.now()}@test.example.com` });
    restaurantId = r.body.restaurant.id;
    const plan = await authed('post', '/api/v1/plans', platformToken).send({ tier: 'PRO', name: `TEST PaidConfirm Plan ${Date.now()}`, priceMonthly: 700000, maxBranches: 3, maxDevices: 20, maxUsers: 20, entitlements: { posTerminal: true } });
    planId = plan.body.id;
    await authed('post', '/api/v1/subscriptions', platformToken).send({ restaurantId, planId, status: 'ACTIVE', expiresAt: new Date(Date.now() + 30 * 86400000).toISOString() });

    const key = await authed('post', '/api/v1/activation-keys', platformToken).send({ restaurantId, allowedDeviceType: 'POS', expiresAt: new Date(Date.now() + 86400000).toISOString() });
    const redeemed = await request(app.getHttpServer()).post('/api/v1/activation/redeem').send({ code: key.body.code, deviceType: 'POS' });
    posToken = redeemed.body.deviceToken;
  });

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    if (planId) await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: planId } }));
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  const orderEvent = (externalOrderId: string, confirmation: { actor: string; at: string; reference?: string }) => ({
    externalOrderId,
    orderType: 'DINE_IN',
    status: 'SERVED',
    paymentStatus: 'SUCCESS',
    paymentMethod: 'UPI',
    items: [{ externalItemId: 'item-1', name: 'Thali', quantity: 1, unitPrice: 250, modifiers: [], kitchenStatus: 'SERVED', lineTotal: 250 }],
    subtotal: 250,
    taxAmount: 0,
    discountAmount: 0,
    totalAmount: 250,
    updatedAt: new Date().toISOString(),
    meta: { paymentConfirmation: { kind: 'CASHIER_CONFIRMED', ...confirmation } }
  });

  it('writes a MANUAL_PAYMENT_CONFIRMED audit entry with who/when/why, not just the order field', async () => {
    const at = new Date().toISOString();
    const push = await authed('post', '/api/v1/orders/sync', posToken).send({
      events: [orderEvent('paidconfirm-ord-1', { actor: 'Cashier Priya', at, reference: 'UPI-REF-12345' })]
    });
    expect(push.status).toBe(201);
    expect(push.body.results[0].status).toBe('ok');

    const entry = await prisma.runAsPlatform((tx) => tx.auditLog.findFirst({
      where: { restaurantId, action: 'MANUAL_PAYMENT_CONFIRMED' },
      orderBy: { createdAt: 'desc' }
    }));
    expect(entry).toBeTruthy();
    const details = entry!.details as any;
    expect(details).toMatchObject({ externalOrderId: 'paidconfirm-ord-1', deviceType: 'POS', actor: 'Cashier Priya', reference: 'UPI-REF-12345', totalAmount: 250 });

    // Still on the order record too -- this is additive, not a replacement.
    const order = await prisma.runAsPlatform((tx) => tx.syncedOrder.findFirstOrThrow({ where: { restaurantId, externalOrderId: 'paidconfirm-ord-1' } }));
    expect((order.meta as any).paymentConfirmation).toMatchObject({ actor: 'Cashier Priya', reference: 'UPI-REF-12345' });
  });

  it('does not write a second audit entry when the same confirmation is pushed again (retry-safe)', async () => {
    const at = new Date().toISOString();
    const confirmation = { actor: 'Cashier Priya', at, reference: 'UPI-REF-99999' };
    await authed('post', '/api/v1/orders/sync', posToken).send({ events: [orderEvent('paidconfirm-ord-2', confirmation)] });
    const countAfterFirst = await prisma.runAsPlatform((tx) => tx.auditLog.count({ where: { restaurantId, action: 'MANUAL_PAYMENT_CONFIRMED', details: { path: ['externalOrderId'], equals: 'paidconfirm-ord-2' } } }));
    expect(countAfterFirst).toBe(1);

    // A resync of the identical confirmation (e.g. the terminal retrying after a dropped response).
    await authed('post', '/api/v1/orders/sync', posToken).send({ events: [orderEvent('paidconfirm-ord-2', confirmation)] });
    const countAfterRetry = await prisma.runAsPlatform((tx) => tx.auditLog.count({ where: { restaurantId, action: 'MANUAL_PAYMENT_CONFIRMED', details: { path: ['externalOrderId'], equals: 'paidconfirm-ord-2' } } }));
    expect(countAfterRetry).toBe(1);
  });

  it('a genuinely new confirmation (different reference) on the same order is audited again', async () => {
    const first = { actor: 'Cashier Priya', at: new Date().toISOString(), reference: 'UPI-REF-A' };
    await authed('post', '/api/v1/orders/sync', posToken).send({ events: [orderEvent('paidconfirm-ord-3', first)] });
    const second = { actor: 'Cashier Priya', at: new Date().toISOString(), reference: 'UPI-REF-B' };
    await authed('post', '/api/v1/orders/sync', posToken).send({ events: [orderEvent('paidconfirm-ord-3', second)] });

    const count = await prisma.runAsPlatform((tx) => tx.auditLog.count({ where: { restaurantId, action: 'MANUAL_PAYMENT_CONFIRMED', details: { path: ['externalOrderId'], equals: 'paidconfirm-ord-3' } } }));
    expect(count).toBe(2);
  });

  it('a non-authoritative device type (e.g. KDS) cannot create a manual payment confirmation or its audit entry', async () => {
    const kdsKey = await authed('post', '/api/v1/activation-keys', platformToken).send({ restaurantId, allowedDeviceType: 'KDS', expiresAt: new Date(Date.now() + 86400000).toISOString() });
    const kdsRedeemed = await request(app.getHttpServer()).post('/api/v1/activation/redeem').send({ code: kdsKey.body.code, deviceType: 'KDS' });
    const kdsToken = kdsRedeemed.body.deviceToken as string;

    await authed('post', '/api/v1/orders/sync', kdsToken).send({
      events: [orderEvent('paidconfirm-ord-4', { actor: 'Kitchen Screen', at: new Date().toISOString() })]
    });

    const entry = await prisma.runAsPlatform((tx) => tx.auditLog.findFirst({ where: { restaurantId, action: 'MANUAL_PAYMENT_CONFIRMED', details: { path: ['externalOrderId'], equals: 'paidconfirm-ord-4' } } }));
    expect(entry).toBeNull();
  });
});
