import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createTestApp, createTestPlatformUser, platformLogin, refundManagerSession, fixtureOwnerHeaders, redeemFixtureDevice } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/** Stock belongs to a branch and the menu to the restaurant, so what happens to a dish in one branch must stay there. */
describe('a dish in one branch does not change the others', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const adminEmail = `test-bso-${stamp}@example.com`;
  let platformToken: string;
  const F: Record<string, any> = {};
  const http = () => request(app.getHttpServer());
  const platform = (m: 'post' | 'get', u: string) => http()[m](u).set('Authorization', `Bearer ${platformToken}`).set(fixtureOwnerHeaders(platformToken));
  const as = (m: 'get' | 'post' | 'put', u: string, t: string) => http()[m](u).set('Authorization', `Bearer ${t}`).set(fixtureOwnerHeaders(t)).set(fixtureOwnerHeaders(t));
  const inDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString();
  async function redeem(restaurantId: string, type: string, extra: Record<string, unknown> = {}) {
    const k = await platform('post', '/api/v1/activation-keys').send({ restaurantId, allowedDeviceType: type, expiresAt: inDays(1), ...extra });
    const r = await redeemFixtureDevice(app, prisma, { code: k.body.code, deviceType: type });
    if (r.status !== (['POS_ADMIN','KIOSK_ADMIN'].includes(String(type)) ? 200 : 201)) throw new Error(`redeem ${type}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.deviceToken as string;
  }
  async function restaurant(code: string, branches: number) {
    const r = await platform('post', '/api/v1/restaurants').send({ name: `TEST BSO ${code} ${stamp}`, ownerName: 'Owner', ownerEmail: `bso-${code}-${stamp}@test.example.com` });
    const id = r.body.restaurant.id as string;
    await platform('post', '/api/v1/subscriptions').send({ restaurantId: id, planId: F.plan, status: 'ACTIVE', expiresAt: inDays(30) });
    const ids = [r.body.branch.id as string];
    for (let i = 1; i < branches; i++) ids.push((await platform('post', '/api/v1/branches').send({ restaurantId: id, name: `B${i}`, code: `B${i}` })).body.id);
    return { id, branches: ids };
  }
  const sessions: Record<string, string> = {};
  let clock = Date.now() - 60_000;
  const push = async (token: string, payload: Record<string, unknown>, baseSyncVersion?: number) => {
    // The POS may only change the menu while a manager is signed in.
    if (!sessions[token] && token !== F.console) sessions[token] = await refundManagerSession(app, prisma, token);
    const r = await as('post', '/api/v1/entity-sync/MENU_ITEM', token).set(sessions[token] ? { 'x-staff-session': sessions[token] } : {}).send({ events: [{ externalId: payload.id, ...(baseSyncVersion !== undefined ? { baseSyncVersion } : {}), payload: { ...payload, updatedAt: new Date((clock += 1000)).toISOString() } }] });
    expect(r.body.results?.[0] ?? r.body).toMatchObject({ status: 'ok' });
  };
  const see = async (token: string, id = 'paneer') => {
    const r = await as('get', '/api/v1/entity-sync/MENU_ITEM?since=1970-01-01T00:00:00.000Z', token);
    return (r.body.entities as any[]).find((e) => e.externalId === id)?.payload;
  };
  const shared = async (rid: string, id = 'paneer') =>
    (await prisma.runAsTenant(rid, (tx) => tx.syncedEntity.findFirstOrThrow({ where: { restaurantId: rid, entityType: 'MENU_ITEM', externalId: id } }))) as any;
  const dish = { id: 'paneer', name: 'Paneer Tikka', price: 200, categoryId: 'c', isAvailable: true };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: 'correct-horse-battery-staple' });
    platformToken = (await platformLogin(app, adminEmail, 'correct-horse-battery-staple')).body.accessToken;
    F.plan = (await platform('post', '/api/v1/plans').send({ tier: 'PRO', name: `TEST BSO Plan ${stamp}`, priceMonthly: 700000, maxBranches: 5, maxDevices: 30, maxUsers: 20, entitlements: { posTerminal: true, restaurantAdmin: true, kotKdsRouting: true } })).body.id;
    F.two = await restaurant('two', 2);
    F.one = await restaurant('one', 1);
    F.console = await redeem(F.two.id, 'POS_ADMIN');
    F.posA = await redeem(F.two.id, 'POS', { branchId: F.two.branches[0] });
    F.posB = await redeem(F.two.id, 'POS', { branchId: F.two.branches[1] });
    F.posOne = await redeem(F.one.id, 'POS', { branchId: F.one.branches[0] });
    await push(F.console, dish);
    await push(F.posOne, dish);
  }, 120_000);
  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: { in: [F.two?.id, F.one?.id].filter(Boolean) } } }));
    if (F.plan) await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: F.plan } }));
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  it('an ingredient running out in branch A takes the dish off sale in A only, and restocking brings it back', async () => {
    await push(F.posA, { ...(await see(F.posA)), isAvailable: false, soldOutReason: 'Out of stock: Paneer' });
    expect(await see(F.posA)).toMatchObject({ isAvailable: false, soldOutReason: 'Out of stock: Paneer' });
    expect((await see(F.posB)).isAvailable).toBe(true);
    expect((await shared(F.two.id)).payload).toMatchObject({ isAvailable: true });

    // Something unrelated is edited from branch A while the dish is off there.
    await push(F.posA, { ...(await see(F.posA)), description: 'Smoky' });
    expect(await see(F.posB)).toMatchObject({ isAvailable: true, description: 'Smoky' });
    expect((await see(F.posA)).isAvailable).toBe(false);

    const { soldOutReason: _gone, ...back } = await see(F.posA);
    await push(F.posA, { ...back, isAvailable: true });
    expect((await see(F.posA)).isAvailable).toBe(true);
    expect((await see(F.posB)).isAvailable).toBe(true);
  });

  it('the owner switching a dish off by hand in the console still applies to every branch', async () => {
    await push(F.console, { ...(await see(F.console)), isAvailable: false, soldOutReason: 'Out of stock' });
    expect([(await see(F.posA)).isAvailable, (await see(F.posB)).isAvailable]).toEqual([false, false]);
    await push(F.console, { ...(await see(F.console)), isAvailable: true, soldOutReason: undefined });
    expect([(await see(F.posA)).isAvailable, (await see(F.posB)).isAvailable]).toEqual([true, true]);
  });

  it('changing the price where a branch has its own price changes that branch only', async () => {
    await as('put', '/api/v1/menu/branch-overrides', F.console).send({ branchId: F.two.branches[0], itemId: 'paneer', price: 250 }).expect(200);
    await push(F.posA, { ...(await see(F.posA)), price: 275 });
    expect([(await see(F.posA)).price, (await see(F.posB)).price]).toEqual([275, 200]);
    // Back to the shared price, from a console that has seen the current version.
    await push(F.posA, { ...(await see(F.posA)), price: 200 }, (await shared(F.two.id)).syncVersion);
    expect((await see(F.posA)).price).toBe(200);
    await push(F.console, { ...(await see(F.console)), price: 210 });
    expect([(await see(F.posA)).price, (await see(F.posB)).price]).toEqual([210, 210]);
  });

  it('a restaurant with one branch works as before: sold out is stored on the dish itself', async () => {
    await push(F.posOne, { ...dish, isAvailable: false, soldOutReason: 'Out of stock: Paneer' });
    expect((await shared(F.one.id)).payload).toMatchObject({ isAvailable: false, soldOutReason: 'Out of stock: Paneer' });
  });

  it('with only a cashier signed in, running out of stock still reaches the cloud, and real menu edits still need a manager', async () => {
    const send = async (change: Record<string, unknown>) =>
      as('post', '/api/v1/entity-sync/MENU_ITEM', F.posB).send({ events: [{ externalId: 'paneer', payload: { ...(await see(F.posB)), ...change, updatedAt: new Date((clock += 1000)).toISOString() } }] });
    expect((await send({ isAvailable: false, soldOutReason: 'Out of stock: Paneer' })).body.results[0].status).toBe('ok');
    expect([(await see(F.posB)).isAvailable, (await see(F.posA)).isAvailable]).toEqual([false, true]);
    expect((await send({ isAvailable: true, soldOutReason: undefined })).body.results[0].status).toBe('ok');
    expect((await see(F.posB)).isAvailable).toBe(true);

    for (const change of [{ price: 1 }, { isAvailable: false, soldOutReason: 'Chef is tired' }, { isAvailable: false, soldOutReason: 'Out of stock: Paneer', price: 1 }]) {
      expect((await send(change)).status).toBe(403);
    }
    await push(F.console, { ...(await see(F.console)), isAvailable: false, soldOutReason: 'Off the menu this month' });
    expect((await send({ isAvailable: true, soldOutReason: undefined })).status).toBe(403); // a cashier cannot undo the owner
    await push(F.console, { ...(await see(F.console)), isAvailable: true, soldOutReason: undefined });
  });

  it('an update to a QR order is accepted with the event id a terminal really sends (TF-21)', async () => {
    const orderId = `qr_${createHash('sha1').update(String(stamp)).digest('hex')}`;
    const at = new Date().toISOString();
    const eventId = `${orderId}@${at}#v2:${createHash('sha256').update(at).digest('hex')}`;
    expect(eventId.length).toBeGreaterThan(128);
    const r = await as('post', '/api/v1/orders/sync', F.posA).send({ events: [{ eventId, externalOrderId: orderId, orderType: 'TAKEAWAY', status: 'CONFIRMED', items: [{ externalItemId: 'paneer', name: 'Paneer Tikka', quantity: 1, unitPrice: 20000, lineTotal: 20000 }], subtotal: 20000, taxAmount: 1000, totalAmount: 21000, createdAt: at, updatedAt: at }] });
    expect(r.body.results?.[0]?.error ?? '').not.toContain('eventId');
    expect(r.body.results?.[0] ?? r.body).toMatchObject({ status: 'ok' });
  });
});
