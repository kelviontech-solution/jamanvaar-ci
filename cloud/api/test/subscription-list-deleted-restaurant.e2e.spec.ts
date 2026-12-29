import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin, fixtureOwnerHeaders } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * security-audit: GET /subscriptions (and /subscriptions/:id) never selected the restaurant's
 * deletedAt -- a deleted restaurant's subscription still listed with no way for the UI to tell,
 * so Renew and Change Tier looked fully usable on it. Both now select deletedAt.
 */
describe('Subscriptions list exposes restaurant.deletedAt', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const adminEmail = `test-sub-deleted-admin-${stamp}@example.com`;
  const adminPassword = 'correct-horse-battery-staple';
  let token: string;
  let restaurantId: string;
  let subscriptionId: string;

  const api = (method: 'get' | 'post' | 'patch', url: string) =>
    request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`).set(fixtureOwnerHeaders(token)).set(fixtureOwnerHeaders(token));

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: adminPassword });
    token = (await platformLogin(app, adminEmail, adminPassword)).body.accessToken;

    const rest = await api('post', '/api/v1/restaurants').send({ name: `TEST SubDeleted ${stamp}`, ownerName: 'Owner', ownerEmail: `subdeleted-${stamp}@example.com` });
    restaurantId = rest.body.restaurant.id;

    const plan = await api('post', '/api/v1/plans').send({
      tier: 'CORE', name: `TEST SubDeleted Plan ${stamp}`, priceMonthly: 100000, maxBranches: 1, maxDevices: 5, maxUsers: 5, entitlements: {}
    });
    const sub = await api('post', '/api/v1/subscriptions').send({ restaurantId, planId: plan.body.id, status: 'ACTIVE', expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString() });
    subscriptionId = sub.body.id;
  });

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.subscription.deleteMany({ where: { id: subscriptionId } }));
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  it('restaurant.deletedAt is null before the restaurant is deleted', async () => {
    const res = await api('get', `/api/v1/subscriptions/${subscriptionId}`);
    expect(res.status).toBe(200);
    expect(res.body.restaurant.deletedAt).toBeNull();
  });

  it('restaurant.deletedAt is set after a soft delete, in both the list and the detail route', async () => {
    const del = await api('patch', `/api/v1/restaurants/${restaurantId}/delete`).send({ reason: 'test cleanup' }) as any;
    expect(del.status).toBe(200);

    const detail = await api('get', `/api/v1/subscriptions/${subscriptionId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.restaurant.deletedAt).toBeTruthy();

    const list = await api('get', '/api/v1/subscriptions');
    const row = (list.body as any[]).find((s) => s.id === subscriptionId);
    expect(row).toBeTruthy();
    expect(row.restaurant.deletedAt).toBeTruthy();
  });
});
