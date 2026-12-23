import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * security-audit: "gross volume differs between Payments and Payouts" -- Platform Payments'
 * grossVolume (platformSummary) summed SUCCESS/PARTIALLY_REFUNDED/REFUNDED only; Payouts'
 * grossCollection (collectionSummary) summed those same three plus REFUND_PENDING, since a
 * pending refund request hasn't reversed the collection yet. Same money, two different "gross"
 * totals depending on which admin screen showed it. User confirmed: include REFUND_PENDING in
 * both, so they agree.
 */
describe('Platform Payments grossVolume includes REFUND_PENDING, matching Payouts', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const adminEmail = `test-grossvol-admin-${stamp}@example.com`;
  const adminPassword = 'correct-horse-battery-staple';
  let token: string;
  let restaurantId: string;
  let orderId: string;

  const api = (method: 'get' | 'post', url: string) =>
    request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: adminPassword });
    token = (await platformLogin(app, adminEmail, adminPassword)).body.accessToken;

    const rest = await api('post', '/api/v1/restaurants').send({ name: `TEST GrossVol ${stamp}`, ownerName: 'Owner', ownerEmail: `grossvol-${stamp}@example.com` });
    restaurantId = rest.body.restaurant.id;

    const order = await prisma.runAsTenant(restaurantId, (tx) =>
      tx.order.create({ data: { restaurantId, externalOrderId: `grossvol-test-${stamp}`, items: [], subtotal: 50000, taxAmount: 0, totalAmount: 50000, status: 'PAID' } })
    );
    orderId = order.id;
  });

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  it('counts a REFUND_PENDING payment in grossVolume, the same way PARTIALLY_REFUNDED/REFUNDED already were', async () => {
    const before = await api('get', `/api/v1/payments/platform-summary?restaurantId=${restaurantId}`);
    expect(before.body.grossVolume).toBe(0);

    await prisma.runAsTenant(restaurantId, (tx) =>
      tx.paymentTransaction.create({
        data: { provider: 'RAZORPAY', orderId, restaurantId, providerOrderId: `grossvol-po-${stamp}`, amount: 50000, currency: 'INR', status: 'REFUND_PENDING' }
      })
    );

    const after = await api('get', `/api/v1/payments/platform-summary?restaurantId=${restaurantId}`);
    expect(after.status).toBe(200);
    expect(after.body.grossVolume).toBe(50000);
  });
});
