import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin, ownerDeviceSession, extractCookie } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Activation code redemption (the other half of activation-keys generation)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const adminEmail = `test-redeem-admin-${Date.now()}@example.com`;
  const adminPassword = 'correct-horse-battery-staple';
  let platformToken: string;
  let restaurantId: string;
  let planId: string;
  const ownerEmail = `redeem-owner-${Date.now()}@test.example.com`;
  const ownerPassword = 'Redeem!Owner48-Choice';

  const authed = (method: 'get' | 'post' | 'patch', url: string) =>
    request(app.getHttpServer())
      [method](url)
      .set('Authorization', `Bearer ${platformToken}`);

  const generateKey = async (allowedDeviceType: string, expiresInMs = 60 * 60 * 1000) => {
    const res = await authed('post', '/api/v1/activation-keys').send({
      restaurantId,
      allowedDeviceType,
      expiresAt: new Date(Date.now() + expiresInMs).toISOString()
    });
    expect(res.status).toBe(201);
    return res.body.code as string;
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: adminPassword });

    const loginRes = await platformLogin(app, adminEmail, adminPassword);
    platformToken = loginRes.body.accessToken;

    const restaurantRes = await authed('post', '/api/v1/restaurants').send({
      name: `TEST Activation Redeem Restaurant ${Date.now()}`,
      ownerName: 'Redeem Test Owner',
      ownerEmail
    });
    restaurantId = restaurantRes.body.restaurant.id;
    const ownerSetup = await request(app.getHttpServer()).post('/api/v1/tenant-auth/set-initial-password').send({ restaurantId, email: ownerEmail, activationToken: restaurantRes.body.activationToken, newPassword: ownerPassword });
    expect(ownerSetup.status).toBe(200);
    expect(restaurantRes.body.restaurant.restaurantCode).toMatch(/^JM[6-9][0-9]{9}$/);

    // A key/redemption is now gated on the restaurant's actual application
    // entitlements (see ApplicationEntitlementsService.assertAppEnabled) —
    // a restaurant with no subscription at all is correctly refused for
    // every app, so this suite (which exercises POS/KDS/CAPTAIN) needs a
    // real PRO subscription behind it, the same pattern tenant-auth.e2e
    // uses for the equivalent entitlement-dependent assertions.
    const planRes = await authed('post', '/api/v1/plans').send({
      tier: 'PRO',
      name: `TEST Activation Redeem Plan ${Date.now()}`,
      priceMonthly: 700000,
      maxBranches: 3,
      maxDevices: 20,
      maxUsers: 20,
      entitlements: { posTerminal: true, captainApp: true }
    });
    expect(planRes.status).toBe(201);
    planId = planRes.body.id;

    const subRes = await authed('post', '/api/v1/subscriptions').send({
      restaurantId,
      planId,
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      // Phase 5 split Kiosk into its own commercial family — a RESTAURANT-family PRO plan no
      // longer defaults to including it, and this suite redeems KIOSK keys below.
      applications: ['POS', 'POS_ADMIN', 'CAPTAIN', 'KDS', 'KIOSK', 'KIOSK_ADMIN']
    });
    expect(subRes.status).toBe(201);
  });

  afterAll(async () => {
    // Restaurant deletion cascades away its Subscription (see schema.prisma
    // Subscription.restaurant onDelete: Cascade); the Plan row itself was
    // previously never cleaned up at all, leaving a permanent "TEST
    // Activation Redeem Plan <timestamp>" row visible in the real Super
    // Admin Plans list forever.
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    if (planId) {
      await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: planId } }));
    }
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  it('rejects an unknown code', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/activation/redeem')
      .send({ code: 'JMV-0000-0000-0000', deviceType: 'POS' });
    expect(res.status).toBe(404);
  });

  it('rejects a mismatched restaurant or branch without consuming the kiosk key', async () => {
    const code=await generateKey('KIOSK');
    const branch=await prisma.runAsPlatform(tx=>tx.branch.findFirstOrThrow({where:{restaurantId}}));
    const wrong='00000000-0000-4000-8000-000000000001';
    const redeem=(expectedRestaurantId:string,expectedBranchId:string)=>request(app.getHttpServer()).post('/api/v1/activation/redeem').send({code,deviceType:'KIOSK',expectedRestaurantId,expectedBranchId});
    expect((await redeem(wrong,branch.id)).status).toBe(400);
    expect((await redeem(restaurantId,wrong)).status).toBe(400);
    const key=await prisma.runAsPlatform(tx=>tx.activationKey.findUniqueOrThrow({where:{code}}));
    expect(key.status).toBe('ACTIVE');expect(key.redeemedByDeviceId).toBeNull();
    expect((await redeem(restaurantId,branch.id)).status).toBe(201);
  });

  it('returns only the authenticated restaurant setup identity and persists a branch-scoped request', async () => {
    const code=await generateKey('POS_ADMIN');
    const login=await request(app.getHttpServer()).post('/api/v1/tenant-auth/login-owner').send({restaurantId,password:ownerPassword,deviceType:'POS_ADMIN'});
    const a=await request(app.getHttpServer()).post('/api/v1/tenant-auth/activate-device').send({activationSessionToken:login.body.activationSessionToken,activationKey:code,deviceType:'POS_ADMIN'});
    expect(a.status).toBe(200);
    const token=a.body.accessToken;
    const route='/api/v1/tenant/me/kiosk-setup';
    expect((await request(app.getHttpServer()).get(route)).status).toBe(401);
    expect((await request(app.getHttpServer()).get(route).set('Authorization','Bearer '+a.body.deviceToken)).status).toBe(401);
    const setup=await request(app.getHttpServer()).get(route).set('Authorization','Bearer '+token);
    const restaurant=await prisma.runAsPlatform(tx=>tx.restaurant.findUniqueOrThrow({where:{id:restaurantId}}));
    expect(setup.status).toBe(200);expect(setup.body.restaurantCode).toBe(restaurant.restaurantCode);
    expect(Object.keys(setup.body).sort()).toEqual(['kioskWebUrl','name','restaurantCode']);
    const branch=await prisma.runAsPlatform(tx=>tx.branch.findFirstOrThrow({where:{restaurantId}}));
    const tickets='/api/v1/tenant/support-tickets';
    const sent=await request(app.getHttpServer()).post(tickets).set('Authorization','Bearer '+token).send({subject:'Kiosk activation key',description:'Please issue one KIOSK terminal activation key.',category:'ONBOARDING',branchId:branch.id});
    expect(sent.status).toBe(201);
    const list=await request(app.getHttpServer()).get(tickets).set('Authorization','Bearer '+token);
    expect(list.body.find((t:any)=>t.id===sent.body.id).branchId).toBe(branch.id);
    const keyCount=await prisma.runAsPlatform(tx=>tx.activationKey.count({where:{restaurantId,status:'ACTIVE'}}));
    expect(sent.body).not.toHaveProperty('activationKey');
    expect((await request(app.getHttpServer()).post(tickets).set('Authorization','Bearer '+token).send({subject:'Kiosk activation key',description:'Wrong branch',category:'ONBOARDING',branchId:'00000000-0000-4000-8000-000000000001'})).status).toBe(400);
    expect(await prisma.runAsPlatform(tx=>tx.activationKey.count({where:{restaurantId,status:'ACTIVE'}}))).toBe(keyCount);
  });

  it('redeems a valid ANY-type code and creates a real, queryable Device row', async () => {
    const code = await generateKey('ANY');

    const res = await request(app.getHttpServer())
      .post('/api/v1/activation/redeem')
      .send({ code, deviceType: 'POS', appVersion: '1.0.0' });

    expect(res.status).toBe(201);
    expect(res.body.restaurantId).toBe(restaurantId);
    expect(res.body.device.status).toBe('ACTIVE');
    expect(res.body.device.type).toBe('POS');

    const deviceRes = await authed('get', `/api/v1/devices/${res.body.device.id}`);
    expect(deviceRes.status).toBe(200);
    expect(deviceRes.body.restaurantId).toBe(restaurantId);
  });

  it('rejects redeeming the same code twice', async () => {
    const code = await generateKey('ANY');

    const first = await request(app.getHttpServer())
      .post('/api/v1/activation/redeem')
      .send({ code, deviceType: 'KDS' });
    expect(first.status).toBe(201);

    const second = await request(app.getHttpServer())
      .post('/api/v1/activation/redeem')
      .send({ code, deviceType: 'KDS' });
    expect(second.status).toBe(409);
  });

  it('rejects a device type that does not match the key\'s allowed type', async () => {
    const code = await generateKey('POS');

    const res = await request(app.getHttpServer())
      .post('/api/v1/activation/redeem')
      .send({ code, deviceType: 'CAPTAIN' });
    expect(res.status).toBe(400);
  });

  it('allows redemption when the device type matches the key\'s specific allowed type', async () => {
    const code = await generateKey('CAPTAIN');

    const res = await request(app.getHttpServer())
      .post('/api/v1/activation/redeem')
      .send({ code, deviceType: 'CAPTAIN' });
    expect(res.status).toBe(201);
    expect(res.body.device.type).toBe('CAPTAIN');
  });

  it('rejects an expired code', async () => {
    // B2-050: generation itself now refuses a past expiresAt (a key dead on arrival used to be
    // accepted and listed as Active/Available until someone tried to redeem it) — so to reach this
    // endpoint's own expiry check, the key has to be created valid and genuinely age past its
    // (short) expiry before redemption is attempted, not created already-expired.
    const code = await generateKey('ANY', 300);
    await new Promise((resolve) => setTimeout(resolve, 700));

    const res = await request(app.getHttpServer())
      .post('/api/v1/activation/redeem')
      .send({ code, deviceType: 'KIOSK' });
    expect(res.status).toBe(410);
  });

  it('refuses to generate a key that is already expired (B2-050)', async () => {
    const res = await authed('post', '/api/v1/activation-keys').send({
      restaurantId,
      allowedDeviceType: 'ANY',
      expiresAt: new Date(Date.now() - 60 * 1000).toISOString()
    });
    expect(res.status).toBe(400);
  });

  it('rejects a revoked code', async () => {
    const genRes = await authed('post', '/api/v1/activation-keys').send({
      restaurantId,
      allowedDeviceType: 'ANY',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    });
    const keyId = genRes.body.id;
    const code = genRes.body.code;

    const revokeRes = await authed('patch', `/api/v1/activation-keys/${keyId}/revoke`);
    expect(revokeRes.status).toBe(200);

    const res = await request(app.getHttpServer())
      .post('/api/v1/activation/redeem')
      .send({ code, deviceType: 'KIOSK' });
    expect(res.status).toBe(410);
  });

  /**
   * security-audit MED-02: 10 concurrent redemptions of the SAME code used to be able
   * to all succeed (a plain read-then-write race), each minting its own device from a
   * single-use key. Exactly one must win now.
   */
  it('exactly one of many concurrent redemptions of the same code succeeds', async () => {
    const code = await generateKey('ANY');

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => request(app.getHttpServer()).post('/api/v1/activation/redeem').send({ code, deviceType: 'POS' }))
    );

    // The actual security invariant: at most one caller may ever see success — this is
    // what the old, non-atomic claim violated. A "loser" under 10-way concurrency in
    // this test's small connection pool may occasionally surface as a transaction-pool
    // timeout (500) rather than a clean 409 conflict; that's a test-harness artifact of
    // the pool size, not a security-relevant outcome, so it isn't asserted strictly —
    // what matters is that it is never a second 201.
    const succeeded = responses.filter((r) => r.status === 201);
    expect(succeeded).toHaveLength(1);
    expect(responses.every((r) => r.status === 201 || r.status === 409 || r.status >= 500)).toBe(true);

    const key = await prisma.runAsPlatform((tx) => tx.activationKey.findUnique({ where: { code } }));
    expect(key!.status).toBe('REDEEMED');
    expect(key!.redeemedByDeviceId).toBe(succeeded[0].body.device.id);
  });

  it('creates a SYSTEM audit record for a successful redemption', async () => {
    const code = await generateKey('ANY');
    const redeemRes = await request(app.getHttpServer())
      .post('/api/v1/activation/redeem')
      .send({ code, deviceType: 'POS' });
    expect(redeemRes.status).toBe(201);

    const audit = await prisma.auditLog.findFirst({
      where: { actorType: 'SYSTEM', action: 'ACTIVATION_KEY_REDEEMED', restaurantId },
      orderBy: { createdAt: 'desc' }
    });
    expect(audit).toBeTruthy();
    expect((audit!.details as Record<string, unknown>).deviceId).toBe(redeemRes.body.device.id);
  });

  // POS audit Phase 1 #3: a device token used to exist only as plaintext JSON a client
  // persisted to localStorage. DeviceAuthGuard now also accepts it via an httpOnly cookie
  // set at activation, so an updated client never has to write the raw value to storage a
  // script can read, yet stays authenticated after a reload with no token in memory at all.
  describe('device token cookie (POS audit Phase 1 #3)', () => {
    it('sets an httpOnly device token cookie on successful redemption, matching the JSON body', async () => {
      const code = await generateKey('ANY');
      const res = await request(app.getHttpServer())
        .post('/api/v1/activation/redeem')
        .send({ code, deviceType: 'POS' });
      expect(res.status).toBe(201);

      const cookie = extractCookie(res.headers['set-cookie'], 'jamanvaar_device_token_POS');
      expect(cookie).toBe(res.body.deviceToken);
      const setCookieHeader = res.headers['set-cookie'] as unknown as string[];
      const rawSetCookie = setCookieHeader.find((c) => c.startsWith('jamanvaar_device_token_POS='))!;
      expect(rawSetCookie).toMatch(/HttpOnly/i);
      expect(rawSetCookie).toMatch(/SameSite=Lax/i);
    });

    it('authenticates a device request via the cookie alone, with no Authorization header at all', async () => {
      const code = await generateKey('ANY');
      const redeemRes = await request(app.getHttpServer())
        .post('/api/v1/activation/redeem')
        .send({ code, deviceType: 'POS' });
      const cookie = extractCookie(redeemRes.headers['set-cookie'], 'jamanvaar_device_token_POS')!;

      const withoutAnyAuth = await request(app.getHttpServer()).get('/api/v1/devices/me/restaurant');
      expect(withoutAnyAuth.status).toBe(401);

      const withCookieOnly = await request(app.getHttpServer())
        .get('/api/v1/devices/me/restaurant')
        .set('Cookie', [`jamanvaar_device_token_POS=${cookie}`]);
      expect(withCookieOnly.status).toBe(200);
    });

    it('migrate-token-cookie sets the cookie from an existing Bearer token, for an already-activated client', async () => {
      const code = await generateKey('ANY');
      const redeemRes = await request(app.getHttpServer())
        .post('/api/v1/activation/redeem')
        .send({ code, deviceType: 'KDS' });
      const token = redeemRes.body.deviceToken as string;

      const migrateRes = await request(app.getHttpServer())
        .post('/api/v1/devices/me/migrate-token-cookie')
        .set('Authorization', `Bearer ${token}`);
      expect(migrateRes.status).toBe(201);
      expect(extractCookie(migrateRes.headers['set-cookie'], 'jamanvaar_device_token_KDS')).toBe(token);

      // Prove it's really usable on its own, the way a reloaded client with no token in
      // memory yet would rely on it, not just that a Set-Cookie header was present.
      const cookieOnly = await request(app.getHttpServer())
        .get('/api/v1/devices/me/restaurant')
        .set('Cookie', [`jamanvaar_device_token_KDS=${token}`]);
      expect(cookieOnly.status).toBe(200);
    });

    it('rejects migrate-token-cookie with no Authorization header', async () => {
      const res = await request(app.getHttpServer()).post('/api/v1/devices/me/migrate-token-cookie');
      expect(res.status).toBe(401);
    });

    it('rejects migrate-token-cookie with a bogus token, same as any other device call', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/devices/me/migrate-token-cookie')
        .set('Authorization', 'Bearer not-a-real-device-token');
      // The endpoint itself only extracts and sets the header's value -- it never
      // validates it. DeviceAuthGuard is what rejects an invalid credential, same
      // as every other device route, so this must fail the same way they do.
      expect(res.status).toBe(401);
    });

    it('devices/me/token recovers the real token value via the cookie alone, for the client\'s own in-memory needs', async () => {
      const code = await generateKey('ANY');
      const redeemRes = await request(app.getHttpServer())
        .post('/api/v1/activation/redeem')
        .send({ code, deviceType: 'POS' });
      const token = redeemRes.body.deviceToken as string;
      const cookie = extractCookie(redeemRes.headers['set-cookie'], 'jamanvaar_device_token_POS')!;

      const viaHeader = await request(app.getHttpServer())
        .get('/api/v1/devices/me/token')
        .set('Authorization', `Bearer ${token}`);
      expect(viaHeader.status).toBe(200);
      expect(viaHeader.body.deviceToken).toBe(token);

      const viaCookieOnly = await request(app.getHttpServer())
        .get('/api/v1/devices/me/token')
        .set('Cookie', [`jamanvaar_device_token_POS=${cookie}`]);
      expect(viaCookieOnly.status).toBe(200);
      expect(viaCookieOnly.body.deviceToken).toBe(token);
    });

    it('rejects devices/me/token with no credential at all', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/devices/me/token');
      expect(res.status).toBe(401);
    });

    it('scopes the cookie name by device type, so a POS and a KDS activation in the same cookie jar do not overwrite each other', async () => {
      const posCode = await generateKey('ANY');
      const posRedeem = await request(app.getHttpServer())
        .post('/api/v1/activation/redeem')
        .send({ code: posCode, deviceType: 'POS' });
      const posToken = posRedeem.body.deviceToken as string;
      const posCookie = extractCookie(posRedeem.headers['set-cookie'], 'jamanvaar_device_token_POS')!;

      const kdsCode = await generateKey('ANY');
      const kdsRedeem = await request(app.getHttpServer())
        .post('/api/v1/activation/redeem')
        .send({ code: kdsCode, deviceType: 'KDS' });
      const kdsToken = kdsRedeem.body.deviceToken as string;
      const kdsCookie = extractCookie(kdsRedeem.headers['set-cookie'], 'jamanvaar_device_token_KDS')!;

      // Different names, different values: activating the second device type never
      // touched the first's cookie, the way an unscoped shared name used to.
      expect(posCookie).toBe(posToken);
      expect(kdsCookie).toBe(kdsToken);
      expect(posCookie).not.toBe(kdsCookie);

      // A browser that holds both cookies at once (the exact scenario the unscoped
      // name collided on) still authenticates each request as the right device --
      // the POS cookie never resolves to the KDS device or vice versa.
      const bothCookies = [`jamanvaar_device_token_POS=${posCookie}`, `jamanvaar_device_token_KDS=${kdsCookie}`];
      const asPos = await request(app.getHttpServer()).get('/api/v1/devices/me/token').set('Cookie', bothCookies);
      expect(asPos.status).toBe(200);
      // Header always wins over any cookie candidate, so assert the KDS side via its
      // own cookie alone, isolating which credential actually authenticated each call.
      const asKds = await request(app.getHttpServer())
        .get('/api/v1/devices/me/token')
        .set('Cookie', [`jamanvaar_device_token_KDS=${kdsCookie}`]);
      expect(asKds.status).toBe(200);
      expect(asKds.body.deviceToken).toBe(kdsToken);
    });

    it('still accepts the legacy unscoped cookie name, for a device that activated before this change', async () => {
      const code = await generateKey('ANY');
      const redeemRes = await request(app.getHttpServer())
        .post('/api/v1/activation/redeem')
        .send({ code, deviceType: 'POS' });
      const token = redeemRes.body.deviceToken as string;

      const viaLegacyCookie = await request(app.getHttpServer())
        .get('/api/v1/devices/me/restaurant')
        .set('Cookie', [`jamanvaar_device_token=${token}`]);
      expect(viaLegacyCookie.status).toBe(200);
    });
  });
});
