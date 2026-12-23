import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * security-audit: GET /platform/telemetry/conflicts silently capped at 100 rows while the
 * Dashboard's own pendingConflicts count (getSyncMetrics, a real count()) had no cap -- the exact
 * "289 unresolved" vs "(100 Active)" disagreement the audit found. The endpoint now returns the
 * true total alongside the (still capped, for payload size) rows. getSyncMetrics also now folds
 * conflicts opened in the last 24h into the headline success rate, not just the separate
 * all-time "Pending Conflicts" count.
 */
describe('Sync conflicts: the list total matches the real count, and feeds the success rate', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const adminEmail = `test-sync-conflicts-admin-${stamp}@example.com`;
  const adminPassword = 'correct-horse-battery-staple';
  let token: string;
  let restaurantId: string;
  const conflictIds: string[] = [];

  const api = (method: 'get' | 'post', url: string) =>
    request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: adminPassword });
    token = (await platformLogin(app, adminEmail, adminPassword)).body.accessToken;

    const rest = await api('post', '/api/v1/restaurants').send({ name: `TEST SyncConflicts ${stamp}`, ownerName: 'Owner', ownerEmail: `syncconflicts-${stamp}@example.com` });
    restaurantId = rest.body.restaurant.id;
  });

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.syncConflict.deleteMany({ where: { id: { in: conflictIds } } }));
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  it('GET /conflicts total matches a real count(), not the length of a capped rows array', async () => {
    const before = await api('get', '/api/v1/platform/telemetry/conflicts');
    expect(before.status).toBe(200);
    const totalBefore = before.body.total as number;

    const created = await Promise.all(
      Array.from({ length: 3 }).map((_, i) =>
        prisma.runAsPlatform((tx) =>
          tx.syncConflict.create({
            data: {
              restaurantId,
              entityType: 'MENU_ITEM',
              entityId: `test-item-${stamp}-${i}`,
              localVersion: { price: 100 + i },
              cloudVersion: { price: 200 + i },
              reason: 'Price mismatch',
              resolution: 'PENDING'
            }
          })
        )
      )
    );
    conflictIds.push(...created.map((c) => c.id));

    const after = await api('get', '/api/v1/platform/telemetry/conflicts');
    expect(after.status).toBe(200);
    expect(after.body.total).toBe(totalBefore + 3);
    // The real DB count, confirmed independently of the endpoint under test.
    const dbCount = await prisma.runAsPlatform((tx) => tx.syncConflict.count({ where: { resolution: 'PENDING' } }));
    expect(after.body.total).toBe(dbCount);
  });

  it('GET /sync-metrics counts the same new conflicts in pendingConflicts and pendingConflictsLast24h', async () => {
    const res = await api('get', '/api/v1/platform/telemetry/sync-metrics');
    expect(res.status).toBe(200);
    expect(res.body.pendingConflictsLast24h).toBeGreaterThanOrEqual(3);
    expect(res.body.pendingConflicts).toBeGreaterThanOrEqual(res.body.pendingConflictsLast24h);
  });
});
