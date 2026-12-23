import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * security-audit: the Deactivate Plan confirm dialog said nothing about how many restaurants are
 * subscribed to the plan. `_count.subscriptions` (already in the GET /plans response) counts
 * every subscription this plan ever had, including long-expired ones, so it would overstate the
 * figure if shown directly. GET /plans now also returns activeSubscriptionCount -- restaurants
 * with a TRIAL/ACTIVE/PAST_DUE subscription on the plan right now.
 */
describe('Plan list: activeSubscriptionCount excludes expired/suspended subscriptions', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const adminEmail = `test-plan-asc-admin-${stamp}@example.com`;
  const adminPassword = 'correct-horse-battery-staple';
  let token: string;
  let planId: string;
  const restaurantIds: string[] = [];

  const api = (method: 'get' | 'post' | 'patch', url: string) =>
    request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);
  const inDays = (d: number) => new Date(Date.now() + d * 86400_000).toISOString();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: adminPassword });
    token = (await platformLogin(app, adminEmail, adminPassword)).body.accessToken;

    const plan = await api('post', '/api/v1/plans').send({
      tier: 'CORE', name: `TEST ASC Plan ${stamp}`, priceMonthly: 100000, maxBranches: 1, maxDevices: 5, maxUsers: 5, entitlements: {}
    });
    planId = plan.body.id;

    const mk = async (label: string) =>
      (await api('post', '/api/v1/restaurants').send({ name: `TEST ASC ${label} ${stamp}`, ownerName: `Owner ${label}`, ownerEmail: `asc-${label}-${stamp}@example.com` })).body.restaurant.id as string;

    const activeRid = await mk('active');
    const expiredRid = await mk('expired');
    restaurantIds.push(activeRid, expiredRid);

    const activeRes = await api('post', '/api/v1/subscriptions').send({ restaurantId: activeRid, planId, status: 'ACTIVE', expiresAt: inDays(30) });
    expect(activeRes.status).toBe(201);
    // assignSubscriptionSchema only accepts TRIAL/ACTIVE on creation (by design -- a subscription
    // only becomes EXPIRED/SUSPENDED/PAST_DUE through its own lifecycle, never minted that way), so
    // this one is assigned ACTIVE and then moved to EXPIRED directly, the way time or a renewal
    // miss would actually get it there.
    const expiredRes = await api('post', '/api/v1/subscriptions').send({ restaurantId: expiredRid, planId, status: 'ACTIVE', expiresAt: inDays(30) });
    expect(expiredRes.status).toBe(201);
    await prisma.runAsPlatform((tx) => tx.subscription.update({ where: { id: expiredRes.body.id }, data: { status: 'EXPIRED' } }));
  });

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: { in: restaurantIds } } }));
    await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: planId } }));
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  it('counts only the ACTIVE subscription, not the EXPIRED one, while _count.subscriptions counts both', async () => {
    const res = await api('get', '/api/v1/plans');
    expect(res.status).toBe(200);
    const plan = (res.body as any[]).find((p) => p.id === planId);
    expect(plan).toBeTruthy();
    expect(plan.activeSubscriptionCount).toBe(1);
    expect(plan._count.subscriptions).toBe(2);
  });
});
