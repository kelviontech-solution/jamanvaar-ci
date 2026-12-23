import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * security-audit high: the restaurant detail page showed "{activeDevices} / {devicesCount}
 * Online" directly above "{offlineDevices} offline / standby" -- but activeDevices only ever
 * meant registration status (not REVOKED/PENDING), not real connectivity, so the same six
 * terminals could read "6 / 6 Online" and "5 offline / standby" at once. onlineDevices now uses
 * the same deviceHealth() check offlineDevices already used, so the two figures can't disagree.
 */
describe('Restaurant report: onlineDevices and offlineDevices agree (cannot overlap)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const email = `report-online-${stamp}@example.com`;
  const password = 'correct-horse-battery-staple';
  let token: string;
  let restaurantId: string;

  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email, password });
    token = (await platformLogin(app, email, password)).body.accessToken;

    const restaurant = await auth(request(app.getHttpServer()).post('/api/v1/restaurants')).send({
      name: `TEST Report Online ${stamp}`, ownerName: 'Owner', ownerEmail: `report-online-r-${stamp}@example.com`
    });
    restaurantId = restaurant.body.restaurant.id;

    // One real-looking ONLINE device (seen seconds ago), one stale/OFFLINE device (seen days
    // ago), one REVOKED device (gone, not "offline/standby" -- must not count as either).
    await prisma.runAsPlatform((tx) => tx.device.createMany({
      data: [
        { id: `test-dev-online-${stamp}`, restaurantId, type: 'POS', status: 'ACTIVE', lastSeenAt: new Date() },
        { id: `test-dev-offline-${stamp}`, restaurantId, type: 'POS', status: 'ACTIVE', lastSeenAt: new Date(Date.now() - 10 * 86400000) },
        { id: `test-dev-revoked-${stamp}`, restaurantId, type: 'POS', status: 'REVOKED', lastSeenAt: new Date(Date.now() - 100 * 86400000) }
      ]
    }));
  }, 60_000);

  afterAll(async () => {
    if (restaurantId) await prisma.runAsPlatform((tx) => tx.restaurant.delete({ where: { id: restaurantId } }));
    await prisma.platformUser.deleteMany({ where: { email } });
    await app.close();
  });

  it('onlineDevices + offlineDevices never exceeds devicesCount, and a revoked device counts as neither', async () => {
    const res = await auth(request(app.getHttpServer()).get(`/api/v1/platform/reports/restaurants/${restaurantId}`));
    expect(res.status).toBe(200);
    const { devicesCount, onlineDevices, offlineDevices } = res.body.metrics;
    expect(devicesCount).toBe(3);
    expect(onlineDevices).toBe(1);
    expect(offlineDevices).toBe(1);
    expect(onlineDevices + offlineDevices).toBeLessThanOrEqual(devicesCount);
  });
});
