import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/** A loyalty reward on a bill: any cashier may give it, every counter sees it, and it never becomes a way around manager approval. */
describe('loyalty rewards across counters', () => {
  let app: INestApplication, prisma: PrismaService, platformToken: string, restaurantId: string, planId: string, counterA: string, counterB: string, kds: string;
  const adminEmail = `test-loyalty-counters-${Date.now()}@example.com`, password = 'correct-horse-battery-staple', phone = '9811122233';
  const authed = (method: 'get' | 'post', url: string, token: string) => request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);
  const entity = (entityType: string, externalId: string, payload: object) =>
    prisma.runAsTenant(restaurantId, (tx) => tx.syncedEntity.upsert({ where: { restaurantId_entityType_externalId: { restaurantId, entityType, externalId } }, create: { restaurantId, entityType, externalId, payload }, update: { payload } }));
  const guest = (loyaltyPoints: number, loyaltyLedger: object = {}) => entity('CUSTOMER', phone, { phone, name: 'Asha', loyaltyPoints, loyaltyLedger });
  const redemption = { rewardId: 'r-100', name: '₹100 off', pointsCost: 150, discountAmount: 100, customerPhone: phone };
  // One ₹200 dish + 5% GST, ₹100 off: a 50% discount.
  const bill = (id: string, meta: object = { loyaltyRedemption: redemption }, extra: object = {}) => ({
    externalOrderId: id, orderType: 'TAKEAWAY', status: 'NEW', paymentStatus: 'PENDING', updatedAt: new Date().toISOString(),
    items: [{ externalItemId: 'l1', menuItemId: 'dish', name: 'Paneer Tikka', quantity: 1, unitPrice: 20000, lineTotal: 20000 }],
    subtotal: 20000, taxAmount: 500, discountAmount: 10000, totalAmount: 10500, meta: { customerName: 'Asha', customerPhone: phone, ...meta }, ...extra
  });
  const push = async (token: string, event: object) => (await authed('post', '/api/v1/orders/sync', token).send({ events: [event] })).body.results[0];
  const stored = (id: string) => prisma.runAsTenant(restaurantId, (tx) => tx.syncedOrder.findUnique({ where: { restaurantId_externalOrderId: { restaurantId, externalOrderId: id } } }));

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password });
    platformToken = (await platformLogin(app, adminEmail, password)).body.accessToken;
    restaurantId = (await authed('post', '/api/v1/restaurants', platformToken).send({ name: `TEST Loyalty ${Date.now()}`, ownerName: 'Owner', ownerEmail: `loyalty-owner-${Date.now()}@test.example.com` })).body.restaurant.id;
    planId = (await authed('post', '/api/v1/plans', platformToken).send({ tier: 'PRO', name: `TEST Loyalty Plan ${Date.now()}`, priceMonthly: 700000, maxBranches: 1, maxDevices: 20, maxUsers: 20, entitlements: { posTerminal: true, kotKdsRouting: true } })).body.id;
    await authed('post', '/api/v1/subscriptions', platformToken).send({ restaurantId, planId, status: 'ACTIVE', expiresAt: new Date(Date.now() + 30 * 86400000).toISOString() });
    const device = async (type: string) => {
      const key = await authed('post', '/api/v1/activation-keys', platformToken).send({ restaurantId, allowedDeviceType: type, expiresAt: new Date(Date.now() + 86400000).toISOString() });
      return (await request(app.getHttpServer()).post('/api/v1/activation/redeem').send({ code: key.body.code, deviceType: type })).body.deviceToken as string;
    };
    counterA = await device('POS'); counterB = await device('POS'); kds = await device('KDS');
    await entity('LOYALTY_REWARD', 'r-100', { id: 'r-100', name: '₹100 off', pointsCost: 150, discountAmount: 100, discountKind: 'FIXED', isActive: true });
    await guest(200);
  });
  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    if (planId) await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: planId } }));
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  it('accepts a reward from the catalogue without a manager, and the other counter receives it with its points', async () => {
    expect((await push(counterA, bill('loy-1', { loyaltyRedemption: redemption, loyaltyPointsEarned: 10, loyaltyPointsRedeemed: 150 }))).status).toBe('ok');
    const pulled = await authed('get', '/api/v1/orders/sync?since=0', counterB);
    const order = (pulled.body.orders ?? pulled.body.events ?? []).find((o: any) => o.externalOrderId === 'loy-1');
    expect(order.meta).toMatchObject({ loyaltyRedemption: { rewardId: 'r-100', pointsCost: 150, discountAmount: 100 }, loyaltyPointsEarned: 10, loyaltyPointsRedeemed: 150 });
  });

  it('still refuses the same discount when it is not a genuine reward', async () => {
    const refused = async (id: string, meta: object, extra: object = {}) => expect(await push(counterA, bill(id, meta, extra))).toMatchObject({ status: 'error', error: expect.stringMatching(/^STAFF_/) });
    await refused('loy-none', {});
    await refused('loy-unknown', { loyaltyRedemption: { ...redemption, rewardId: 'made-up' } });
    await refused('loy-cheap', { loyaltyRedemption: { ...redemption, pointsCost: 1 } });
    await refused('loy-bigger', { loyaltyRedemption: { ...redemption, discountAmount: 150 } }, { discountAmount: 15000, totalAmount: 5500 });
    await refused('loy-mixed', { loyaltyRedemption: redemption }, { discountAmount: 12000, totalAmount: 8500 });
    await refused('loy-nobody', { loyaltyRedemption: redemption, customerPhone: '9800000000' });
    await guest(149);
    await refused('loy-poor', { loyaltyRedemption: redemption });
    await guest(200);
    await entity('LOYALTY_PROGRAM_SETTINGS', 'default', { id: 'default', enabled: true, redemptionApprovalAbovePoints: 100 });
    await refused('loy-owner-wants-manager', { loyaltyRedemption: redemption });
    await entity('LOYALTY_PROGRAM_SETTINGS', 'default', { id: 'default', enabled: true });
  });

  it('accepts a reward whose points were already taken for this bill, even if it has since been paused', async () => {
    await guest(50, { 'redeem:loy-spent': { points: -150, spend: 0, visits: 0, at: new Date().toISOString() } });
    await entity('LOYALTY_REWARD', 'r-100', { id: 'r-100', name: '₹100 off', pointsCost: 150, discountAmount: 100, isActive: false });
    expect((await push(counterA, bill('loy-spent'))).status).toBe('ok');
    expect((await push(counterA, bill('loy-paused'))).status).toBe('error');
    await entity('LOYALTY_REWARD', 'r-100', { id: 'r-100', name: '₹100 off', pointsCost: 150, discountAmount: 100, isActive: true });
    await guest(200);
  });

  it('a kitchen update keeps the reward; taking it off at the counter removes it', async () => {
    expect((await push(counterA, bill('loy-off'))).status).toBe('ok');
    expect((await push(kds, bill('loy-off', {}, { status: 'PREPARING', updatedAt: new Date(Date.now() + 1000).toISOString() }))).status).toBe('ok');
    expect((await stored('loy-off'))!.meta).toHaveProperty('loyaltyRedemption');
    const now = (await stored('loy-off'))!.syncVersion;
    // Keeping the money off while dropping the reward is a manual discount: that needs a manager.
    expect(await push(counterA, bill('loy-off', {}, { status: 'PREPARING', baseSyncVersion: now, updatedAt: new Date(Date.now() + 1500).toISOString() }))).toMatchObject({ status: 'error', error: expect.stringMatching(/^STAFF_/) });
    expect((await push(counterA, bill('loy-off', {}, { status: 'PREPARING', discountAmount: 0, totalAmount: 21000, taxAmount: 1000, baseSyncVersion: now, updatedAt: new Date(Date.now() + 2000).toISOString() }))).status).toBe('ok');
    expect((await stored('loy-off'))!.meta).not.toHaveProperty('loyaltyRedemption');
  });

  it('a counter that has not heard about a privacy erase cannot bring the guest back', async () => {
    expect((await push(counterA, bill('loy-erased'))).status).toBe('ok');
    const row = (await stored('loy-erased'))!;
    await prisma.runAsTenant(restaurantId, (tx) => tx.syncedOrder.update({ where: { id: row.id }, data: { meta: { customerErased: true } } }));
    expect((await push(counterA, bill('loy-erased', { loyaltyRedemption: redemption }, { status: 'PREPARING', updatedAt: new Date(Date.now() + 1000).toISOString() }))).status).toBe('ok');
    expect(JSON.stringify((await stored('loy-erased'))!.meta)).not.toContain(phone);
  });

  it('measures 25% on the dishes\' own prices when they include GST', async () => {
    const inclusive = (id: string, discount: number) => { // one ₹105 dish with 5% GST inside
      const tax = Math.round(((10500 - discount) * 5) / 105);
      return bill(id, {}, { items: [{ externalItemId: 'l1', menuItemId: 'dish', name: 'Dish', quantity: 1, unitPrice: 10500, lineTotal: 10500 }], subtotal: 10500 - tax, taxAmount: tax, discountAmount: discount, totalAmount: 10500 - discount });
    };
    expect((await push(counterA, inclusive('gst-25', 2625))).status).toBe('ok');
    expect((await push(counterA, inclusive('gst-27', 2835))).status).toBe('error');
  });
});
