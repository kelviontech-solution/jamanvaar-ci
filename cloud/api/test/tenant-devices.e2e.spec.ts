import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * Terminal release (design: docs/superpowers/specs/2026-12-22-terminal-login-and-rebinding-design.md):
 * a restaurant's own owner/manager can release one of their own devices without Super Admin,
 * freeing it for any restaurant's activation key to claim next — but never another
 * restaurant's device, and never a STAFF/ACCOUNTANT login.
 */
describe('Tenant device list + release', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const adminEmail = `test-tenant-devices-admin-${stamp}@example.com`;
  const adminPassword = 'correct-horse-battery-staple';
  let platformToken: string;

  const restaurantIds: string[] = [];
  const planIds: string[] = [];
  const http = () => request(app.getHttpServer());
  const platform = (m: 'get' | 'post' | 'patch', u: string) => http()[m](u).set('Authorization', `Bearer ${platformToken}`);
  const as = (m: 'get' | 'post' | 'patch', u: string, t: string) => http()[m](u).set('Authorization', `Bearer ${t}`);
  const inDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString();

  async function createOwner(label: string) {
    const ownerEmail = `test-tenant-devices-owner-${label}-${stamp}@example.com`;
    const ownerPassword = `owner-${label}-correct-horse`;
    const r = await platform('post', '/api/v1/restaurants').send({
      name: `TEST Tenant Devices ${label} ${stamp}`,
      ownerName: `Owner ${label}`,
      ownerEmail
    });
    const restaurantId: string = r.body.restaurant.id;
    restaurantIds.push(restaurantId);

    const plan = await platform('post', '/api/v1/plans').send({
      tier: 'PRO',
      name: `TEST Tenant Devices Plan ${label} ${stamp}`,
      priceMonthly: 700000,
      maxBranches: 5,
      maxDevices: 30,
      maxUsers: 20,
      entitlements: { posTerminal: true, restaurantAdmin: true }
    });
    planIds.push(plan.body.id);
    await platform('post', '/api/v1/subscriptions').send({ restaurantId, planId: plan.body.id, status: 'ACTIVE', expiresAt: inDays(30) });

    await http().post('/api/v1/tenant-auth/set-initial-password').send({
      restaurantId,
      email: ownerEmail,
      activationToken: r.body.activationToken,
      newPassword: ownerPassword
    });
    const loginRes = await http().post('/api/v1/tenant-auth/login').send({ restaurantId, email: ownerEmail, password: ownerPassword });
    return { restaurantId, ownerEmail, ownerPassword, ownerToken: loginRes.body.accessToken as string };
  }

  async function redeemPosDevice(restaurantId: string): Promise<string> {
    const key = await platform('post', '/api/v1/activation-keys').send({
      restaurantId,
      allowedDeviceType: 'POS',
      expiresAt: inDays(1)
    });
    const redeemed = await http().post('/api/v1/activation/redeem').send({ code: key.body.code, deviceType: 'POS' });
    if (redeemed.status !== 201) throw new Error(`redeem POS failed: ${redeemed.status} ${JSON.stringify(redeemed.body)}`);
    return redeemed.body.device.id as string;
  }

  let own: Awaited<ReturnType<typeof createOwner>>;
  let other: Awaited<ReturnType<typeof createOwner>>;
  let posDeviceId: string;
  let otherRestaurantDeviceId: string;
  let staffToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: adminPassword });
    platformToken = (await platformLogin(app, adminEmail, adminPassword)).body.accessToken;

    own = await createOwner('own');
    other = await createOwner('other');
    posDeviceId = await redeemPosDevice(own.restaurantId);
    otherRestaurantDeviceId = await redeemPosDevice(other.restaurantId);

    const staffEmail = `test-tenant-devices-staff-${stamp}@example.com`;
    const staffPassword = 'staff-correct-horse-battery';
    await as('post', '/api/v1/tenant/me/users', own.ownerToken).send({
      email: staffEmail,
      fullName: 'Counter Staff',
      role: 'STAFF',
      password: staffPassword
    });
    const staffLogin = await http().post('/api/v1/tenant-auth/login').send({ restaurantId: own.restaurantId, email: staffEmail, password: staffPassword });
    staffToken = staffLogin.body.accessToken;
  }, 120_000);

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: { in: restaurantIds } } }));
    await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: { in: planIds } } }));
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  it("lists only this restaurant's own devices, never another restaurant's", async () => {
    const res = await as('get', '/api/v1/tenant/me/devices', own.ownerToken);
    expect(res.status).toBe(200);
    const ids = res.body.devices.map((d: { id: string }) => d.id);
    expect(ids).toContain(posDeviceId);
    expect(ids).not.toContain(otherRestaurantDeviceId);
  });

  it('rejects a release request from a STAFF token', async () => {
    const res = await as('patch', `/api/v1/tenant/me/devices/${posDeviceId}/release`, staffToken);
    expect(res.status).toBe(403);
  });

  it('404s releasing a device id that belongs to a different restaurant', async () => {
    const res = await as('patch', `/api/v1/tenant/me/devices/${otherRestaurantDeviceId}/release`, own.ownerToken);
    expect(res.status).toBe(404);
  });

  it("releases this restaurant's own device, then rejects releasing it again", async () => {
    const first = await as('patch', `/api/v1/tenant/me/devices/${posDeviceId}/release`, own.ownerToken);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('REVOKED');

    const second = await as('patch', `/api/v1/tenant/me/devices/${posDeviceId}/release`, own.ownerToken);
    expect(second.status).toBe(409);
  });
});
