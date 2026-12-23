import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * security-audit (Phase 5): "stuck payments" for the home screen's attention queue. Distinct
 * from the existing /payments/attention (a payment that DID succeed but the kiosk never
 * confirmed) -- this is one that never resolved at all: still CREATED/PENDING/AUTHORIZED a full
 * day later, a customer possibly charged with nothing to show for it.
 */
describe('Payments: stale pending (never resolved) queue', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const email = `stale-pending-${stamp}@example.com`;
  const password = 'correct-horse-battery-staple';
  let token: string;
  let restaurantId: string;

  const authed = (method: 'get' | 'post', url: string) => request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);

  const seedPayment = async (status: 'CREATED' | 'PENDING' | 'AUTHORIZED' | 'SUCCESS' | 'FAILED', createdAt: Date) => {
    const order = await prisma.runAsTenant(restaurantId, (tx) =>
      tx.order.create({ data: { restaurantId, externalOrderId: `stale-${stamp}-${Math.random()}`, items: [], subtotal: 10000, taxAmount: 0, totalAmount: 10000, status: 'PENDING_PAYMENT' } })
    );
    return prisma.runAsTenant(restaurantId, (tx) =>
      tx.paymentTransaction.create({
        data: {
          orderId: order.id, restaurantId,
          providerOrderId: `pay_stale_${stamp}_${Math.random()}`,
          amount: 10000, status, createdAt
        }
      })
    );
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email, password });
    token = (await platformLogin(app, email, password)).body.accessToken;
    const res = await authed('post', '/api/v1/restaurants').send({ name: `TEST Stale Pending ${stamp}`, ownerName: 'Owner', ownerEmail: `stale-owner-${stamp}@example.com` });
    restaurantId = res.body.restaurant.id;
  }, 90_000);

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    await prisma.platformUser.deleteMany({ where: { email } });
    await app.close();
  });

  it('includes a payment stuck CREATED/PENDING/AUTHORIZED for over a day, with how long it has been waiting', async () => {
    const old = new Date(Date.now() - 30 * 60 * 60 * 1000); // 30h ago
    const stuck = await seedPayment('PENDING', old);

    const res = await authed('get', '/api/v1/payments/stale-pending');
    expect(res.status).toBe(200);
    const row = res.body.rows.find((r: { id: string }) => r.id === stuck.id);
    expect(row).toBeTruthy();
    expect(row.restaurant.id).toBe(restaurantId);
    expect(row.hoursWaiting).toBeGreaterThanOrEqual(29);
  });

  it('does not include a payment less than a day old', async () => {
    const recent = await seedPayment('CREATED', new Date(Date.now() - 2 * 60 * 60 * 1000));
    const res = await authed('get', '/api/v1/payments/stale-pending');
    expect(res.body.rows.some((r: { id: string }) => r.id === recent.id)).toBe(false);
  });

  it('does not include a resolved payment (SUCCESS or FAILED), however old', async () => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const succeeded = await seedPayment('SUCCESS', old);
    const failed = await seedPayment('FAILED', old);
    const res = await authed('get', '/api/v1/payments/stale-pending');
    const ids = res.body.rows.map((r: { id: string }) => r.id);
    expect(ids).not.toContain(succeeded.id);
    expect(ids).not.toContain(failed.id);
  });

  it('requires a signed-in platform user', async () => {
    expect((await request(app.getHttpServer()).get('/api/v1/payments/stale-pending')).status).toBe(401);
  });
});
