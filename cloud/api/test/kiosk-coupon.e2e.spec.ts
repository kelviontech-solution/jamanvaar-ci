import { INestApplication } from '@nestjs/common';
import path from 'path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

// The kiosk's own cart maths. Loaded by path because the API's type check does not cover the browser packages.
const PRICING = path.resolve(__dirname, '../../../packages/business/src/pricing.ts');

/** A guest at the self-order kiosk uses a big coupon and pays at the counter: nobody there can approve it, and the owner already did. */
describe('kiosk coupons over the manager limit', () => {
  let calculateCart: (options: any) => any, app: INestApplication, prisma: PrismaService, platformToken: string, restaurantId: string, planId: string, kiosk: string, pos: string;
  const adminEmail = `test-kiosk-coupon-${Date.now()}@example.com`, password = 'correct-horse-battery-staple', phone = '9811122244';
  const authed = (method: 'get' | 'post', url: string, token: string) => request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);
  const entity = (entityType: string, externalId: string, payload: object) =>
    prisma.runAsTenant(restaurantId, (tx) => tx.syncedEntity.upsert({ where: { restaurantId_entityType_externalId: { restaurantId, entityType, externalId } }, create: { restaurantId, entityType, externalId, payload }, update: { payload } }));
  const base = { description: '', minOrderValue: 0, usageCount: 0, validFrom: '2026-01-01T00:00:00Z', validUntil: '2099-12-31T23:59:59Z', isActive: true };
  const coupon = (id: string, over: object) => ({ ...base, id, code: id.toUpperCase(), discountType: 'PERCENTAGE' as const, discountValue: 40, ...over }) as any;
  const save = async (c: any) => { await entity('COUPON', c.id, c); return c; };
  const p = (rupees: number) => Math.round(rupees * 100);
  /** The order exactly as the kiosk builds it: its own cart maths, then rupees to paise. */
  const order = (id: string, price: number, used: any, over: { extra?: number; discount?: number; meta?: object; gst?: 'inside' | 'added' } = {}) => {
    const cart = calculateCart({
      items: [{ menuItemId: 'dish', item: { id: 'dish', name: 'Thali', price }, quantity: 1, selectedModifiers: [] }] as any, coupon: used, roundToRupee: false,
      taxGroups: [{ id: 'gst', name: 'GST', cgstPercent: 2.5, sgstPercent: 2.5, isActive: true, isDefault: true, isInclusive: over.gst === 'inside' }] as any
    });
    const discount = over.discount ?? cart.discountAmount + (over.extra ?? 0);
    return {
      externalOrderId: id, orderType: 'TAKEAWAY', status: 'NEW', paymentStatus: 'PENDING', paymentMethod: 'CASH', updatedAt: new Date().toISOString(),
      items: [{ externalItemId: 'l1', menuItemId: 'dish', name: 'Thali', quantity: 1, unitPrice: p(price), lineTotal: p(cart.items[0].itemTotal) }],
      subtotal: p(cart.subtotal), taxAmount: p(cart.taxAmount), discountAmount: p(discount), totalAmount: p(Math.max(0, cart.totalPayable - (discount - cart.discountAmount))),
      meta: { sourceType: 'KIOSK', createdAt: new Date().toISOString(), ...over.meta }
    };
  };
  const push = async (event: object, token = kiosk) => (await authed('post', '/api/v1/orders/sync', token).send({ events: [event] })).body.results[0];
  const refused = async (event: object, token = kiosk) => expect(await push(event, token)).toMatchObject({ status: 'error', error: expect.stringMatching(/^STAFF_/) });

  beforeAll(async () => {
    ({ calculateCart } = await import(PRICING));
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password });
    platformToken = (await platformLogin(app, adminEmail, password)).body.accessToken;
    restaurantId = (await authed('post', '/api/v1/restaurants', platformToken).send({ name: `TEST Kiosk Coupon ${Date.now()}`, ownerName: 'Owner', ownerEmail: `kiosk-coupon-owner-${Date.now()}@test.example.com` })).body.restaurant.id;
    planId = (await authed('post', '/api/v1/plans', platformToken).send({ tier: 'PRO', name: `TEST Kiosk Coupon Plan ${Date.now()}`, priceMonthly: 700000, maxBranches: 1, maxDevices: 20, maxUsers: 20, entitlements: { posTerminal: true, kotKdsRouting: true, selfOrderKiosk: true } })).body.id;
    await authed('post', '/api/v1/subscriptions', platformToken).send({ restaurantId, planId, status: 'ACTIVE', applications: ['POS', 'KIOSK'], expiresAt: new Date(Date.now() + 30 * 86400000).toISOString() });
    const { id: branchId } = await prisma.runAsPlatform((tx) => tx.branch.findFirstOrThrow({ where: { restaurantId } }));
    const device = async (type: string) => {
      const key = await authed('post', '/api/v1/activation-keys', platformToken).send({ restaurantId, branchId, allowedDeviceType: type, expiresAt: new Date(Date.now() + 86400000).toISOString() });
      expect(key.body, type).toHaveProperty('code');
      const res = await request(app.getHttpServer()).post('/api/v1/activation/redeem').send({ code: key.body.code, deviceType: type });
      expect(res.body, type).toHaveProperty('deviceToken');
      return res.body.deviceToken as string;
    };
    kiosk = await device('KIOSK'); pos = await device('POS');
  }, 60000);
  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    if (planId) await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: planId } }));
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  it('accepts percentage, capped and flat coupons, with GST added or inside the price', async () => {
    const forty = await save(coupon('forty', {}));
    const capped = await save(coupon('capped', { discountValue: 90, maxDiscountAmount: 600 }));
    const flat = await save(coupon('flat', { discountType: 'FLAT', discountValue: 701, minOrderValue: 1000 }));
    for (const gst of ['added', 'inside'] as const) {
      expect((await push(order(`k-forty-${gst}`, 333.33, forty, { gst }))).status).toBe('ok');
      expect((await push(order(`k-capped-${gst}`, 1999, capped, { gst }))).status).toBe('ok');
      expect((await push(order(`k-flat-${gst}`, 1500, flat, { gst }))).status).toBe('ok');
    }
  });

  it('the counter can then take the money without a manager', async () => {
    const paid = { ...order('k-forty-added', 333.33, coupon('forty', {})), status: 'COMPLETED', paymentStatus: 'SUCCESS', updatedAt: new Date(Date.now() + 1000).toISOString() };
    expect((await push(paid, pos)).status).toBe('ok');
  });

  it('accepts a coupon together with a catalogue reward and the 10% staff discount', async () => {
    const forty = coupon('forty', {});
    await entity('LOYALTY_REWARD', 'r-50', { id: 'r-50', name: '₹50 off', pointsCost: 100, discountAmount: 50, isActive: true });
    await entity('CUSTOMER', phone, { phone, name: 'Asha', loyaltyPoints: 500 });
    const meta = { customerPhone: phone, loyaltyRedemption: { rewardId: 'r-50', name: '₹50 off', pointsCost: 100, discountAmount: 50, customerPhone: phone } };
    expect((await push(order('k-reward', 1000, forty, { extra: 50, meta }))).status).toBe('ok');
    expect((await push(order('k-staff', 1000, forty, { extra: 100 }))).status).toBe('ok');
    expect((await push(order('k-all', 1000, forty, { extra: 150, meta }))).status).toBe('ok');
    await refused(order('k-fake-reward', 1000, forty, { extra: 50, meta: { ...meta, loyaltyRedemption: { ...meta.loyaltyRedemption, rewardId: 'made-up' } } }));
  });

  it('a coupon made for one customer explains only that customer\'s kiosk order', async () => {
    const theirs = await save(coupon('only-asha', { discountValue: 37, customerPhone: phone }));
    expect((await push(order('k-only-asha', 1000, theirs, { meta: { customerPhone: phone } }))).status).toBe('ok');
    await refused(order('k-only-asha-other', 1000, theirs, { meta: { customerPhone: '9000000001' } }));
    await refused(order('k-only-asha-nobody', 1000, theirs));
  });

  it('still refuses a big discount no live coupon explains', async () => {
    await refused(order('k-none', 1000, null, { discount: 330 }));
    await refused(order('k-near', 1000, null, { discount: 401 }));
    await refused(order('k-under-minimum', 900, null, { discount: 701 }));
    const gone = [
      coupon('off', { discountValue: 51, isActive: false }), coupon('expired', { discountValue: 52, validUntil: '2026-02-01T00:00:00Z' }),
      coupon('future', { discountValue: 53, validFrom: '2099-01-01T00:00:00Z' }), coupon('overused', { discountValue: 54, usageLimit: 5, usageCount: 6 }), coupon('deleted', { discountValue: 55, deleted: true })
    ];
    for (const c of gone) { await save(c); await refused(order(`k-${c.id}`, 1000, null, { discount: c.discountValue * 10 })); }
  });

  it('accepts the use that reached the limit, and an order taken offline before the coupon ended', async () => {
    const last = await save(coupon('last', { discountValue: 61, usageLimit: 5, usageCount: 5 }));
    expect((await push(order('k-last', 1000, last))).status).toBe('ok');
    const ended = await save(coupon('ended', { discountValue: 62, validUntil: new Date(Date.now() - 2 * 86400000).toISOString() }));
    const daysAgo = (n: number) => ({ meta: { createdAt: new Date(Date.now() - n * 86400000).toISOString() } });
    expect((await push(order('k-offline', 1000, ended, daysAgo(3)))).status).toBe('ok');
    await refused(order('k-late', 1000, ended));
    const longGone = await save(coupon('longgone', { discountValue: 63, validUntil: new Date(Date.now() - 20 * 86400000).toISOString() }));
    await refused(order('k-backdated', 1000, longGone, daysAgo(30)));
  });

  it('does not let a cashier use the kiosk rule to skip the manager', async () => {
    await refused(order('p-forty', 1000, coupon('forty', {})), pos);
  });
});
