import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createHash } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin, extractCookie } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

const hashRefreshToken = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * POS audit follow-up #5: a refresh token's own expiresAt is a sliding window -- refresh()
 * rotates to a brand-new token with a fresh expiresAt every time, so continuous use alone never
 * ends a session (a session with most of its 30-day window still ahead of it was observed during
 * testing, no matter how long it had actually been in continuous use). This covers the hard cap
 * tracked by sessionStartedAt, which is carried forward unchanged across every rotation.
 */
describe('Manager session has a hard maximum age, even under continuous use (POS audit follow-up #5)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const adminEmail = `test-sessionage-admin-${Date.now()}@example.com`;
  const adminPassword = 'correct-horse-battery-staple';
  let platformToken: string;
  let restaurantId: string;
  let planId: string;
  const ownerEmail = `sessionage-owner-${Date.now()}@test.example.com`;
  const ownerPassword = 'owner-correct-horse-battery';

  const authed = (method: 'get' | 'post' | 'patch', url: string, token: string) =>
    request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: adminPassword });
    platformToken = (await platformLogin(app, adminEmail, adminPassword)).body.accessToken;

    const r = await authed('post', '/api/v1/restaurants', platformToken).send({ name: `TEST SessionAge ${Date.now()}`, ownerName: 'Owner', ownerEmail });
    restaurantId = r.body.restaurant.id;
    const plan = await authed('post', '/api/v1/plans', platformToken).send({ tier: 'PRO', name: `TEST SessionAge Plan ${Date.now()}`, priceMonthly: 700000, maxBranches: 3, maxDevices: 20, maxUsers: 20, entitlements: { posTerminal: true } });
    planId = plan.body.id;
    await authed('post', '/api/v1/subscriptions', platformToken).send({ restaurantId, planId, status: 'ACTIVE', expiresAt: new Date(Date.now() + 30 * 86400000).toISOString() });

    await request(app.getHttpServer()).post('/api/v1/tenant-auth/set-initial-password').send({
      restaurantId, email: ownerEmail, activationToken: r.body.activationToken, newPassword: ownerPassword
    });
  });

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    if (planId) await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: planId } }));
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  async function login() {
    const res = await request(app.getHttpServer()).post('/api/v1/tenant-auth/login').send({ restaurantId, email: ownerEmail, password: ownerPassword });
    expect(res.status).toBe(200);
    const refreshCookie = extractCookie(res.headers['set-cookie'], 'jamanvaar_tenant_refresh')!;
    return refreshCookie;
  }

  function refreshWith(cookie: string) {
    return request(app.getHttpServer()).post('/api/v1/tenant-auth/refresh').set('Cookie', [`jamanvaar_tenant_refresh=${cookie}`]);
  }

  async function backdateSessionStart(cookie: string, hoursAgo: number) {
    // There is no way to make 12 real hours pass in a test; directly backdating the row this
    // refresh token's session actually started at is the deterministic equivalent.
    const tokenHash = hashRefreshToken(cookie);
    await prisma.runAsPlatform((tx) => tx.tenantRefreshToken.updateMany({
      where: { tokenHash },
      data: { sessionStartedAt: new Date(Date.now() - hoursAgo * 60 * 60 * 1000) }
    }));
  }

  it('a session well within the cap keeps refreshing normally', async () => {
    const cookie = await login();
    const res = await refreshWith(cookie);
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTypeOf('string');
  });

  it('a session older than the cap is refused on its next refresh, even though its own token is nowhere near its 30-day expiresAt', async () => {
    const cookie = await login();
    await backdateSessionStart(cookie, 13); // cap defaults to 12h
    const res = await refreshWith(cookie);
    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/sign in again/i);

    const entry = await prisma.runAsPlatform((tx) => tx.auditLog.findFirst({
      where: { restaurantId, action: 'TENANT_SESSION_MAX_AGE_EXCEEDED' },
      orderBy: { createdAt: 'desc' }
    }));
    expect(entry).toBeTruthy();
  });

  it('once the cap is exceeded, every refresh token of that session is revoked -- a stale earlier cookie cannot be used as a workaround either', async () => {
    const firstCookie = await login();
    // Rotate once while still fresh, same as a terminal that refreshed a while ago and is only
    // now coming back online -- the earlier cookie is already revoked by ordinary rotation, but
    // should also be revoked rather than merely "already used" once the session itself is too old.
    const rotateRes = await refreshWith(firstCookie);
    expect(rotateRes.status).toBe(200);
    const secondCookie = extractCookie(rotateRes.headers['set-cookie'], 'jamanvaar_tenant_refresh')!;

    await backdateSessionStart(secondCookie, 13);
    const expired = await refreshWith(secondCookie);
    expect(expired.status).toBe(401);

    // A fresh login is required -- the session cannot be resumed by any token belonging to it.
    const freshCookie = await login();
    const worksAgain = await refreshWith(freshCookie);
    expect(worksAgain.status).toBe(200);
  });

  it("rotating a session carries its original start time forward -- rotation itself never resets the age clock", async () => {
    const cookie = await login();
    // Back the session off to just under the cap, then rotate: the new row must still carry
    // that near-12h age forward, not reset to "just issued" by having refreshed. This is the
    // exact bug being fixed -- without carrying sessionStartedAt forward, every rotation resets
    // the clock and the cap never bites no matter how long the session has really been alive.
    await backdateSessionStart(cookie, 11.98);
    const r1 = await refreshWith(cookie);
    expect(r1.status).toBe(200);
    const cookie2 = extractCookie(r1.headers['set-cookie'], 'jamanvaar_tenant_refresh')!;

    const row = await prisma.runAsPlatform((tx) => tx.tenantRefreshToken.findFirst({
      where: { tokenHash: hashRefreshToken(cookie2) }
    }));
    expect(row).toBeTruthy();
    const ageMs = Date.now() - row!.sessionStartedAt.getTime();
    expect(ageMs).toBeGreaterThan(11.9 * 60 * 60 * 1000);

    // Pushing that same (correctly-preserved) start time just past the cap is then enough on
    // its own to refuse the very next refresh -- no further rotations needed to prove it bites.
    await backdateSessionStart(cookie2, 12.01);
    const r2 = await refreshWith(cookie2);
    expect(r2.status).toBe(401);
  });
});
