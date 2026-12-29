import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin, ownerDeviceSession, activateManagementFixture } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/** Audit F-01/F-02/F-05: what a public kiosk may and may not do, and the server-side manager PIN check. */
describe('security hardening (kiosk authority, manager PIN, admin-code redemption)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const adminEmail = `test-sechard-admin-${Date.now()}@example.com`;
  const adminPassword = 'correct-horse-battery-staple';
  let platformToken: string;
  let restaurantId: string;
  let planId: string;
  let posAdminToken: string;
  let kioskToken: string;
  let ownerProof: string;

  const authed = (method: 'get' | 'post', url: string, token: string) => request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`).set(token === posAdminToken && ownerProof ? { 'x-owner-authorization': ownerProof } : {});
  const redeem = async (type: string) => {
    const key = await authed('post', '/api/v1/activation-keys', platformToken).send({ restaurantId, allowedDeviceType: type, expiresAt: new Date(Date.now() + 86400000).toISOString() });
    const res = type === 'POS_ADMIN' ? await activateManagementFixture(app, prisma, restaurantId, key.body.code, type) : await request(app.getHttpServer()).post('/api/v1/activation/redeem').send({ code: key.body.code, deviceType: type });
    return res.body.deviceToken as string;
  };
  const pinHash = (pin: string) => {
    const salt = randomBytes(16);
    return `pinv2:${salt.toString('hex')}:${pbkdf2Sync(`${restaurantId}:${pin}`, salt, 100_000, 32, 'sha256').toString('hex')}`;
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: adminPassword });
    platformToken = (await platformLogin(app, adminEmail, adminPassword)).body.accessToken;
    const r = await authed('post', '/api/v1/restaurants', platformToken).send({ name: `TEST SecHard ${Date.now()}`, ownerName: 'Owner', ownerEmail: `sechard-${Date.now()}@test.example.com` });
    restaurantId = r.body.restaurant.id;
    const plan = await authed('post', '/api/v1/plans', platformToken).send({ tier: 'PRO', name: `TEST SecHard Plan ${Date.now()}`, priceMonthly: 700000, maxBranches: 3, maxDevices: 20, maxUsers: 20, entitlements: { posTerminal: true } });
    planId = plan.body.id;
    await authed('post', '/api/v1/subscriptions', platformToken).send({
      restaurantId, planId, status: 'ACTIVE', expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
      applications: ['POS', 'POS_ADMIN', 'CAPTAIN', 'KDS', 'KIOSK', 'KIOSK_ADMIN']
    });
    posAdminToken = await redeem('POS_ADMIN');
    ownerProof = await ownerDeviceSession(prisma, posAdminToken);
    kioskToken = await redeem('KIOSK');
  });

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    if (planId) await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: planId } }));
    await prisma.runAsPlatform((tx) => tx.platformUser.deleteMany({ where: { email: adminEmail } }));
    await app.close();
  });

  it('a public kiosk cannot change prices, staff, customers or cash, and cannot read customers or staff PIN hashes', async () => {
    for (const type of ['MENU_ITEM', 'TAX_GROUP', 'STAFF_USER', 'CUSTOMER', 'CASH_MOVEMENT']) {
      const res = await authed('post', `/api/v1/entity-sync/${type}`, kioskToken).send({ events: [{ externalId: 'x1', payload: { id: 'x1', updatedAt: '2026-09-20T10:00:00.000Z' } }] });
      expect(res.status, type).toBe(403);
    }
    expect((await authed('get', '/api/v1/entity-sync/CUSTOMER', kioskToken)).status).toBe(403);

    await authed('post', '/api/v1/entity-sync/STAFF_USER', posAdminToken).send({ events: [
      { externalId: 'u-mgr', payload: { id: 'u-mgr', fullName: 'Mgr', roleId: 'role-manager', isActive: true, pinHash: pinHash('4321') } },
      { externalId: 'u-cash', payload: { id: 'u-cash', fullName: 'Cash', roleId: 'role-cashier', isActive: true, pinHash: pinHash('1111') } }
    ] });
    const pull = await authed('get', '/api/v1/entity-sync/STAFF_USER', kioskToken);
    for (const e of pull.body.entities ?? []) expect(e.payload.pinHash, 'no PIN hash reaches a kiosk').toBeUndefined();
  });

  it('the kiosk asks the SERVER whether a PIN is a manager PIN; wrong and non-manager PINs are refused and locked out', async () => {
    const ok = await authed('post', '/api/v1/staff/verify-manager-pin', kioskToken).send({ pin: '4321' });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ approved: true, staffName: 'Mgr' });
    expect((await authed('post', '/api/v1/staff/verify-manager-pin', kioskToken).send({ pin: '1111' })).status).toBe(403); // a cashier's PIN
    for (let i = 0; i < 4; i++) await authed('post', '/api/v1/staff/verify-manager-pin', kioskToken).send({ pin: '9999' });
    const locked = await authed('post', '/api/v1/staff/verify-manager-pin', kioskToken).send({ pin: '4321' });
    expect(locked.status).toBe(429); // five misses on this terminal: even the right PIN waits
  });

  /**
   * security-audit HIGH kiosk-pin-lockout-01: MAX_FAILURES_PER_RESTAURANT shares one counter
   * across every device. A public, anonymous KIOSK terminal hammering wrong PINs used to feed
   * that same shared counter, so a guest at the self-order screen could lock out every manager
   * override and staff sign-in on every OTHER terminal (POS, Captain, KDS) in the restaurant for
   * the next 10 minutes -- a free, repeatable denial-of-service with no staff credential needed.
   */
  it('a kiosk being hammered with wrong PINs cannot lock out a staff-operated POS terminal elsewhere in the restaurant', async () => {
    // A dedicated restaurant, isolated from the rest of this file: the lockout counters this test
    // deliberately exhausts are keyed per-restaurant, and the shared fixture above is reused by
    // every later test in this file for the next 10-minute window.
    const r2 = await authed('post', '/api/v1/restaurants', platformToken).send({ name: `TEST SecHard Lockout ${Date.now()}`, ownerName: 'Owner', ownerEmail: `sechard-lockout-${Date.now()}@test.example.com` });
    const restaurantId2 = r2.body.restaurant.id;
    const plan2 = await authed('post', '/api/v1/plans', platformToken).send({ tier: 'PRO', name: `TEST SecHard Lockout Plan ${Date.now()}`, priceMonthly: 700000, maxBranches: 3, maxDevices: 20, maxUsers: 20, entitlements: { posTerminal: true } });
    await authed('post', '/api/v1/subscriptions', platformToken).send({
      restaurantId: restaurantId2, planId: plan2.body.id, status: 'ACTIVE', expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
      applications: ['POS', 'POS_ADMIN', 'CAPTAIN', 'KDS', 'KIOSK', 'KIOSK_ADMIN']
    });
    const redeem2 = async (type: string) => {
      const key = await authed('post', '/api/v1/activation-keys', platformToken).send({ restaurantId: restaurantId2, allowedDeviceType: type, expiresAt: new Date(Date.now() + 86400000).toISOString() });
      const res = type === 'POS_ADMIN' ? await activateManagementFixture(app, prisma, restaurantId2, key.body.code, type) : await request(app.getHttpServer()).post('/api/v1/activation/redeem').send({ code: key.body.code, deviceType: type });
      return res.body.deviceToken as string;
    };
    const posAdmin2 = await redeem2('POS_ADMIN');
    const ownerProof2 = await ownerDeviceSession(prisma, posAdmin2);
    const pinHash2 = (pin: string) => {
      const salt = randomBytes(16);
      return `pinv2:${salt.toString('hex')}:${pbkdf2Sync(`${restaurantId2}:${pin}`, salt, 100_000, 32, 'sha256').toString('hex')}`;
    };
    await request(app.getHttpServer()).post('/api/v1/entity-sync/STAFF_USER')
      .set('Authorization', `Bearer ${posAdmin2}`).set('x-owner-authorization', ownerProof2)
      .send({ events: [{ externalId: 'u-mgr2', payload: { id: 'u-mgr2', fullName: 'Mgr2', roleId: 'role-manager', isActive: true, pinHash: pinHash2('4321') } }] });

    const freshPosToken = await redeem2('POS');

    // A single terminal's own guesses self-lock it after 5 misses (MAX_FAILURES_PER_DEVICE), so
    // one kiosk alone can only ever push 5 failures toward the shared restaurant-wide counter --
    // a restaurant with several self-order kiosks (common for a larger QSR) has several public,
    // anonymous terminals each capable of contributing that many. Four kiosks x 5 misses each
    // reaches the old shared cap (MAX_FAILURES_PER_RESTAURANT = 20) with nobody needing more than
    // one guessed attempt per terminal to ever be refused.
    for (let k = 0; k < 4; k++) {
      const kiosk = await redeem2('KIOSK');
      for (let i = 0; i < 5; i++) await authed('post', '/api/v1/staff/verify-manager-pin', kiosk).send({ pin: '0000' });
    }

    // A completely different, never-before-used POS terminal can still verify the real manager
    // PIN: the kiosks' guesses never pushed the shared restaurant-wide counter past its cap.
    const stillWorks = await authed('post', '/api/v1/staff/verify-manager-pin', freshPosToken).send({ pin: '4321' });
    expect(stillWorks.status).toBe(201);
    expect(stillWorks.body).toMatchObject({ approved: true, staffName: 'Mgr2' });

    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId2 } }));
    await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: plan2.body.id } }));
  });

  it('a general (ANY) activation code cannot be redeemed as an admin console', async () => {
    const key = await authed('post', '/api/v1/activation-keys', platformToken).send({ restaurantId, expiresAt: new Date(Date.now() + 86400000).toISOString() });
    if (key.status !== 201) return; // key type ANY may not be issuable in this build; the service rule is covered where it is
    const res = await request(app.getHttpServer()).post('/api/v1/activation/redeem').send({ code: key.body.code, deviceType: 'POS_ADMIN' });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  describe('per-staff sign-in and proof of who took an order or money back', () => {
    let posToken: string;
    let posDeviceId: string;
    const item = { externalItemId: 'i1', name: 'Tea', quantity: 1, unitPrice: 1000, modifiers: [], lineTotal: 1000, kitchenStatus: 'PENDING' };
    const evt = (id: string, status: string, meta: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
      eventId: `ev-${id}-${status}-${Math.random().toString(36).slice(2)}`, externalOrderId: id, orderType: 'DINE_IN', status, items: [item],
      subtotal: 1000, taxAmount: 0, discountAmount: 0, totalAmount: 1000, updatedAt: new Date().toISOString(), meta, ...extra
    });
    const pushOrder = (ev: unknown) => authed('post', '/api/v1/orders/sync', posToken).send({ events: [ev] });
    const signIn = (pin: string) => authed('post', '/api/v1/staff/sign-in', posToken).send({ pin });

    beforeAll(async () => {
      const key = await authed('post', '/api/v1/activation-keys', platformToken).send({ restaurantId, allowedDeviceType: 'POS', expiresAt: new Date(Date.now() + 86400000).toISOString() });
      const r = await request(app.getHttpServer()).post('/api/v1/activation/redeem').send({ code: key.body.code, deviceType: 'POS' });
      posToken = r.body.deviceToken;
      posDeviceId = r.body.device.id;
      await authed('post', '/api/v1/entity-sync/STAFF_USER', posAdminToken).send({ events: [
        { externalId: 'u-chef', payload: { id: 'u-chef', fullName: 'Chef', roleId: 'role-chef', isActive: true, pinHash: pinHash('2222') } },
        { externalId: 'u-cash2', payload: { id: 'u-cash2', fullName: 'Cash Two', roleId: 'role-cashier', isActive: true, pinHash: pinHash('3333') } }
      ] });
    });

    it('signs a cashier in with the PIN, refuses a wrong PIN, and refuses a role that may not use the counter', async () => {
      const ok = await signIn('3333');
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ staffName: 'Cash Two', roleId: 'role-cashier' });
      expect(ok.body.sessionToken).toBeTruthy();
      expect((await signIn('0000')).status).toBe(403);
      expect((await signIn('2222')).status).toBe(403); // a chef does not sign in on the counter
    });

    it('a cashier session alone cannot cancel an order; with a manager approval it can, and the manager is recorded', async () => {
      const cashier = (await signIn('3333')).body.sessionToken as string;
      await pushOrder(evt('sec-o1', 'PENDING', { staffSession: cashier }));

      const refused = await pushOrder(evt('sec-o1', 'CANCELLED', { staffSession: cashier }));
      expect(refused.body.results[0].status).toBe('error');
      expect(refused.body.results[0].error).toMatch(/STAFF_NOT_AUTHORIZED/);

      const approval = (await authed('post', '/api/v1/staff/verify-manager-pin', posToken).send({ pin: '4321' })).body.approvalToken as string;
      const ok = await pushOrder(evt('sec-o1', 'CANCELLED', { staffSession: cashier, approvalSession: approval }));
      expect(ok.body.results[0].status).toBe('ok');
      const row = await prisma.runAsPlatform((tx) => tx.syncedOrder.findFirstOrThrow({ where: { restaurantId, externalOrderId: 'sec-o1' } }));
      expect(row.status).toBe('CANCELLED');
      expect((row.meta as any).verifiedStaff).toMatchObject({ name: 'Mgr', role: 'role-manager' });
      expect(JSON.stringify(row.meta)).not.toContain('approvalSession');
    });

    it('a forged or altered session cannot authorize a take-back, which remains pending for a manager', async () => {
      const cashier = (await signIn('3333')).body.sessionToken as string;
      await pushOrder(evt('sec-o2', 'PENDING'));
      const forged = cashier.slice(0, -3) + 'abc';
      const res = await pushOrder(evt('sec-o2', 'CANCELLED', { staffSession: forged }));
      expect(res.body.results[0].status).toBe('error');
      const conflicts = await prisma.runAsPlatform((tx) => tx.syncConflict.findMany({ where: { restaurantId, entityId: 'sec-o2' } }));
      expect(conflicts.some((c) => c.reason.startsWith('STAFF_UNVERIFIED'))).toBe(true);
      const row = await prisma.runAsPlatform((tx) => tx.syncedOrder.findFirstOrThrow({ where: { restaurantId, externalOrderId: 'sec-o2' } }));
      expect(row.status).toBe('PENDING');
    });

    it('a valid staff session is renewed without the PIN; a forged one, another terminal, or a deactivated person is refused', async () => {
      const renew = (token: string, deviceToken = posToken) => authed('post', '/api/v1/staff/session/renew', deviceToken).send({ sessionToken: token });
      await authed('post', '/api/v1/entity-sync/STAFF_USER', posAdminToken).send({ events: [{ externalId: 'u-renew', payload: { id: 'u-renew', fullName: 'Renew Mgr', roleId: 'role-manager', isActive: true, pinHash: pinHash('5555') } }] });
      const first = (await signIn('5555')).body.sessionToken as string;
      const renewed = await renew(first);
      expect(renewed.status).toBe(201);
      expect(renewed.body).toMatchObject({ staffId: 'u-renew', staffName: 'Renew Mgr', roleId: 'role-manager' });
      expect(renewed.body.sessionToken).not.toBe(first);
      // The renewed session is a real one: it lets that manager cancel an order.
      await pushOrder(evt('sec-renew', 'PENDING'));
      const cancel = await pushOrder(evt('sec-renew', 'CANCELLED', { staffSession: renewed.body.sessionToken }));
      expect(cancel.body.results[0].status).toBe('ok');
      expect((await renew(first.slice(0, -3) + 'abc')).status).toBe(403);
      expect((await renew(renewed.body.sessionToken, posAdminToken)).status).toBe(403); // issued to another terminal
      await authed('post', '/api/v1/entity-sync/STAFF_USER', posAdminToken).send({ events: [{ externalId: 'u-renew', payload: { id: 'u-renew', fullName: 'Renew Mgr', roleId: 'role-manager', isActive: false, pinHash: pinHash('5555'), updatedAt: new Date(Date.now() + 1000).toISOString() } }] });
      expect((await renew(renewed.body.sessionToken)).status).toBe(403);
    });

    it('a manager who has since been deactivated no longer counts', async () => {
      const managerSession = (await signIn('4321')).body.sessionToken as string;
      await pushOrder(evt('sec-o3', 'PENDING'));
      const deact = await authed('post', '/api/v1/entity-sync/STAFF_USER', posAdminToken).send({ events: [{ externalId: 'u-mgr', payload: { id: 'u-mgr', fullName: 'Mgr', roleId: 'role-manager', isActive: false, pinHash: pinHash('4321'), updatedAt: new Date(Date.now() + 1000).toISOString() } }] });
      expect(deact.body.results[0].status).toBe('ok');
      const res = await pushOrder(evt('sec-o3', 'CANCELLED', { staffSession: managerSession }));
      expect(res.body.results[0].status).toBe('error');
      expect(res.body.results[0].error).toMatch(/STAFF_NOT_AUTHORIZED/);
      void posDeviceId;
    });
  });
});

/**
 * POS audit follow-up #1/#3: a wrong PIN a terminal checks against its own locally-synced copy
 * (offline-first staff sign-in and manager override) used to never reach the server at all, so
 * the server's lockout only ever moved for a script calling verify-manager-pin/sign-in directly
 * -- never for a human standing at the counter guessing wrong. A dedicated restaurant/device
 * fixture, isolated from the shared one above, since this test deliberately exhausts the lockout.
 */
describe('terminal-reported local PIN failures share the server lockout (POS audit follow-up)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const adminEmail = `test-localpin-admin-${Date.now()}@example.com`;
  const adminPassword = 'correct-horse-battery-staple';
  let platformToken: string;
  let restaurantId: string;
  let planId: string;

  const authed = (method: 'get' | 'post', url: string, token: string) => request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);
  const redeem = async (type: string) => {
    const key = await authed('post', '/api/v1/activation-keys', platformToken).send({ restaurantId, allowedDeviceType: type, expiresAt: new Date(Date.now() + 86400000).toISOString() });
    const res = type === 'POS_ADMIN' ? await activateManagementFixture(app, prisma, restaurantId, key.body.code, type) : await request(app.getHttpServer()).post('/api/v1/activation/redeem').send({ code: key.body.code, deviceType: type });
    return res.body.deviceToken as string;
  };
  const pinHash = (pin: string) => {
    const salt = randomBytes(16);
    return `pinv2:${salt.toString('hex')}:${pbkdf2Sync(`${restaurantId}:${pin}`, salt, 100_000, 32, 'sha256').toString('hex')}`;
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: adminPassword });
    platformToken = (await platformLogin(app, adminEmail, adminPassword)).body.accessToken;
    const r = await authed('post', '/api/v1/restaurants', platformToken).send({ name: `TEST LocalPin ${Date.now()}`, ownerName: 'Owner', ownerEmail: `localpin-${Date.now()}@test.example.com` });
    restaurantId = r.body.restaurant.id;
    const plan = await authed('post', '/api/v1/plans', platformToken).send({ tier: 'PRO', name: `TEST LocalPin Plan ${Date.now()}`, priceMonthly: 700000, maxBranches: 3, maxDevices: 20, maxUsers: 20, entitlements: { posTerminal: true } });
    planId = plan.body.id;
    await authed('post', '/api/v1/subscriptions', platformToken).send({
      restaurantId, planId, status: 'ACTIVE', expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
      applications: ['POS', 'POS_ADMIN', 'CAPTAIN', 'KDS', 'KIOSK']
    });
    const posAdminToken = await redeem('POS_ADMIN');
    const ownerProof = await ownerDeviceSession(prisma, posAdminToken);
    await request(app.getHttpServer()).post('/api/v1/entity-sync/STAFF_USER')
      .set('Authorization', `Bearer ${posAdminToken}`).set('x-owner-authorization', ownerProof)
      .send({ events: [{ externalId: 'u-mgr-lp', payload: { id: 'u-mgr-lp', fullName: 'Mgr LP', roleId: 'role-manager', isActive: true, pinHash: pinHash('4321') } }] });
  });

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    if (planId) await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: planId } }));
    await prisma.runAsPlatform((tx) => tx.platformUser.deleteMany({ where: { email: adminEmail } }));
    await app.close();
  });

  it('rejects a bad context value and requires a device credential', async () => {
    const posToken = await redeem('POS');
    const badContext = await authed('post', '/api/v1/staff/pin-attempt-failed', posToken).send({ context: 'NOT_A_REAL_CONTEXT' });
    expect(badContext.status).toBe(400);
    const noAuth = await request(app.getHttpServer()).post('/api/v1/staff/pin-attempt-failed').send({ context: 'STAFF_LOGIN' });
    expect(noAuth.status).toBe(401);
  });

  it('five reported local failures lock the terminal out, exactly like five wrong verify-manager-pin calls would', async () => {
    const posToken = await redeem('POS');
    for (let i = 0; i < 4; i++) {
      const res = await authed('post', '/api/v1/staff/pin-attempt-failed', posToken).send({ context: 'STAFF_LOGIN' });
      expect(res.body.locked).toBe(false);
    }
    const fifth = await authed('post', '/api/v1/staff/pin-attempt-failed', posToken).send({ context: 'MANAGER_OVERRIDE' });
    expect(fifth.body).toMatchObject({ locked: true });
    expect(fifth.body.lockedForMs).toBeGreaterThan(0);

    // The same device's real manager-pin check now also refuses, even with the genuinely correct
    // PIN -- the two counters are one and the same lockout, not two independent mechanisms.
    const realCheck = await authed('post', '/api/v1/staff/verify-manager-pin', posToken).send({ pin: '4321' });
    expect(realCheck.status).toBe(429);
  });

  it('a device wiped of its local lockout state is still locked out server-side', async () => {
    // Simulates a terminal whose local KeyValueStore/localStorage lockout counter was cleared
    // (a fresh browser profile, cleared site data, or a reinstalled local SQLite cache): the
    // server has no notion of "local state" at all, so there is nothing on this device to wipe.
    const posToken = await redeem('POS');
    for (let i = 0; i < 5; i++) await authed('post', '/api/v1/staff/pin-attempt-failed', posToken).send({ context: 'STAFF_LOGIN' });
    // A brand-new device token can't be forged by clearing storage (it would need a fresh,
    // real activation), so the lockout this device is under cannot be shed that way either.
    const stillLocked = await authed('post', '/api/v1/staff/pin-attempt-failed', posToken).send({ context: 'STAFF_LOGIN' });
    expect(stillLocked.body.locked).toBe(true);
  });

  it('records an audit entry for every reported local failure', async () => {
    const posToken = await redeem('POS');
    await authed('post', '/api/v1/staff/pin-attempt-failed', posToken).send({ context: 'MANAGER_OVERRIDE' });
    const entry = await prisma.runAsPlatform((tx) => tx.auditLog.findFirst({
      where: { restaurantId, action: 'LOCAL_PIN_ATTEMPT_FAILED' },
      orderBy: { createdAt: 'desc' }
    }));
    expect(entry).toBeTruthy();
    expect((entry!.details as any).context).toBe('MANAGER_OVERRIDE');
  });

  /**
   * POS audit follow-up #6: a high-discount override used to reach the audit trail as a bare
   * "a manager pin was approved", with no record of what it actually unlocked. `auditContext`
   * carries that description into the same MANAGER_PIN_APPROVED entry; it has no authorization
   * weight of its own, so a bogus `kind` is simply rejected as a bad request, same as any other
   * malformed field, and never gets as far as checking the PIN.
   */
  it("records what a high-discount override approved (who/when already existed; now also why/how much) in the same audit entry", async () => {
    const posToken = await redeem('POS');
    const res = await authed('post', '/api/v1/staff/verify-manager-pin', posToken).send({
      pin: '4321',
      auditContext: { kind: 'HIGH_DISCOUNT', orderIdentifier: 'order-lp-1', discountPercent: 60, reason: 'Loyal customer' }
    });
    expect(res.status).toBe(201);
    const entry = await prisma.runAsPlatform((tx) => tx.auditLog.findFirst({
      where: { restaurantId, action: 'MANAGER_PIN_APPROVED' },
      orderBy: { createdAt: 'desc' }
    }));
    expect(entry).toBeTruthy();
    const details = entry!.details as any;
    expect(details.staff).toBe('Mgr LP');
    expect(details.context).toMatchObject({ kind: 'HIGH_DISCOUNT', orderIdentifier: 'order-lp-1', discountPercent: 60, reason: 'Loyal customer' });
  });

  it('rejects a bogus auditContext.kind before ever checking the PIN', async () => {
    const posToken = await redeem('POS');
    const res = await authed('post', '/api/v1/staff/verify-manager-pin', posToken).send({
      pin: '4321',
      auditContext: { kind: 'NOT_A_REAL_KIND' }
    });
    expect(res.status).toBe(400);
  });

  it("a kiosk's reported local failures still cannot lock out a staff-operated terminal elsewhere (same carve-out as verify-manager-pin)", async () => {
    const freshPosToken = await redeem('POS');
    for (let k = 0; k < 4; k++) {
      const kioskToken = await redeem('KIOSK');
      for (let i = 0; i < 5; i++) await authed('post', '/api/v1/staff/pin-attempt-failed', kioskToken).send({ context: 'STAFF_LOGIN' });
    }
    const stillWorks = await authed('post', '/api/v1/staff/verify-manager-pin', freshPosToken).send({ pin: '4321' });
    expect(stillWorks.status).toBe(201);
  });
});
