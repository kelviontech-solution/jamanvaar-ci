import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * security-audit high: soft-deleting a restaurant (blocks every terminal's login, cloud backup
 * and order sync at once) used to accept an optional reason with no other safeguard. Now required.
 */
describe('Restaurant soft-delete requires a reason', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const email = `restaurant-delete-reason-${stamp}@example.com`;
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
      name: `TEST Delete Reason ${stamp}`, ownerName: 'Owner', ownerEmail: `delete-reason-r-${stamp}@example.com`
    });
    restaurantId = restaurant.body.restaurant.id;
  }, 60_000);

  afterAll(async () => {
    if (restaurantId) await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    await prisma.platformUser.deleteMany({ where: { email } });
    await app.close();
  });

  it('refuses the delete with no reason', async () => {
    const res = await auth(request(app.getHttpServer()).patch(`/api/v1/restaurants/${restaurantId}/delete`)).send({});
    expect(res.status).toBe(400);
  });

  it('succeeds once a reason is given', async () => {
    const res = await auth(request(app.getHttpServer()).patch(`/api/v1/restaurants/${restaurantId}/delete`)).send({ reason: 'Owner requested closure' });
    expect(res.status).toBe(200);
  });
});
