import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * Audit Logs page filters (design: a "team actions" default view, excluding routine
 * SYSTEM noise, plus a date range) — the comma-separated actorType list and since/until
 * query params AuditQueryController now accepts.
 */
describe('Audit logs query: actorType list + date range', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const adminEmail = `test-audit-query-admin-${stamp}@example.com`;
  let platformToken: string;
  let restaurantId: string;

  const authed = (url: string) => request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${platformToken}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: 'correct-horse-battery-staple' });
    platformToken = (await platformLogin(app, adminEmail, 'correct-horse-battery-staple')).body.accessToken;

    const createdRestaurant = await request(app.getHttpServer())
      .post('/api/v1/restaurants')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ name: `TEST Audit Query Restaurant ${stamp}`, ownerName: 'Owner', ownerEmail: `audit-query-owner-${stamp}@example.com` });
    restaurantId = createdRestaurant.body.restaurant.id;

    await prisma.platformDb.auditLog.createMany({
      data: [
        { action: 'OLD_SYSTEM_EVENT', category: 'BACKUP', actorType: 'SYSTEM', restaurantId, createdAt: new Date('2020-01-01T00:00:00Z') },
        { action: 'RECENT_SYSTEM_EVENT', category: 'BACKUP', actorType: 'SYSTEM', restaurantId, createdAt: new Date() },
        { action: 'RECENT_PLATFORM_EVENT', category: 'DEVICE', actorType: 'PLATFORM', restaurantId, createdAt: new Date() },
        { action: 'RECENT_TENANT_EVENT', category: 'AUTH', actorType: 'TENANT', restaurantId, createdAt: new Date() }
      ]
    });
  }, 120_000);

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  it('actorType as a comma-separated list returns an OR of those types (team actions, excluding SYSTEM)', async () => {
    const res = await authed(`/api/v1/audit-logs?restaurantId=${restaurantId}&actorType=PLATFORM,TENANT&limit=100`);
    expect(res.status).toBe(200);
    const actions = res.body.rows.map((r: { action: string }) => r.action);
    expect(actions).toContain('RECENT_PLATFORM_EVENT');
    expect(actions).toContain('RECENT_TENANT_EVENT');
    expect(actions).not.toContain('RECENT_SYSTEM_EVENT');
    expect(actions).not.toContain('OLD_SYSTEM_EVENT');
  });

  it('since filters out events before the given instant', async () => {
    const since = new Date(Date.now() - 60_000).toISOString();
    const res = await authed(`/api/v1/audit-logs?restaurantId=${restaurantId}&since=${encodeURIComponent(since)}&limit=100`);
    expect(res.status).toBe(200);
    const actions = res.body.rows.map((r: { action: string }) => r.action);
    expect(actions).not.toContain('OLD_SYSTEM_EVENT');
    expect(actions).toContain('RECENT_SYSTEM_EVENT');
  });

  it('an invalid since is ignored rather than erroring', async () => {
    const res = await authed(`/api/v1/audit-logs?restaurantId=${restaurantId}&since=not-a-date&limit=100`);
    expect(res.status).toBe(200);
  });
});
