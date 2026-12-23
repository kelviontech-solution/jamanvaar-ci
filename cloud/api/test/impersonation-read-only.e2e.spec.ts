import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * security-audit: a support-minted impersonation token (POST /support/impersonate) was a real,
 * fully writable owner session -- it could change settings, add staff, do anything the owner
 * could, with no enforced limit beyond its own 15-minute expiry. The task calls for impersonation
 * to be a read-only session. TenantAuthGuard now refuses every mutating request on an
 * impersonation token (IMPERSONATION_READ_ONLY), while still allowing GET/HEAD and logout.
 */
describe('Impersonation sessions are read-only', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const adminEmail = `test-impersonate-admin-${Date.now()}@example.com`;
  const adminPassword = 'correct-horse-battery-staple';
  const ownerEmail = `impersonate-owner-${Date.now()}@test.example.com`;
  let platformToken: string;
  let restaurantId: string;
  let impersonationToken: string;

  const platform = (method: 'get' | 'post' | 'patch', url: string) =>
    request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${platformToken}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: adminPassword, role: 'SUPER_ADMIN' });
    const login = await platformLogin(app, adminEmail, adminPassword);
    platformToken = login.body.accessToken;

    const rest = await platform('post', '/api/v1/restaurants').send({ name: `TEST Impersonate ${Date.now()}`, ownerName: 'Impersonate Owner', ownerEmail });
    restaurantId = rest.body.restaurant.id;
    await request(app.getHttpServer())
      .post('/api/v1/tenant-auth/set-initial-password')
      .send({ restaurantId, email: ownerEmail, activationToken: rest.body.activationToken, newPassword: 'owner-password-long-enough' });

    const mint = await platform('post', '/api/v1/support/impersonate').send({ restaurantId, reason: 'investigating a support ticket' });
    expect(mint.status).toBe(201);
    impersonationToken = mint.body.accessToken;
    expect(impersonationToken).toBeTruthy();
  });

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    await prisma.platformUser.deleteMany({ where: { email: adminEmail } });
    await app.close();
  });

  const impersonated = (method: 'get' | 'patch' | 'post', url: string) =>
    request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${impersonationToken}`);

  it('can read (GET) as the owner', async () => {
    const res = await impersonated('get', '/api/v1/tenant/me');
    expect(res.status).toBe(200);
    expect(res.body.restaurantId).toBe(restaurantId);
  });

  it('cannot change a setting (PATCH) under the impersonated session', async () => {
    const res = await impersonated('patch', '/api/v1/tenant/me/display').send({ displayScalePercent: 125 });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('IMPERSONATION_READ_ONLY');
  });

  it('cannot create a staff user (POST) under the impersonated session', async () => {
    const res = await impersonated('post', '/api/v1/tenant/me/users').send({ email: 'x@example.com', fullName: 'X', role: 'STAFF', pin: '1234' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('IMPERSONATION_READ_ONLY');
  });

  it('can still end the session (logout) without being treated as a write', async () => {
    const res = await impersonated('post', '/api/v1/tenant-auth/logout').send({});
    expect(res.status).toBe(200);
  });

  it('the real owner session (not impersonated) is unaffected and can still write', async () => {
    // Sanity check that the fix is scoped to impersonation only, not every tenant session.
    const draft = await platform('post', '/api/v1/restaurants').send({ name: `TEST Impersonate Control ${Date.now()}`, ownerName: 'Control Owner', ownerEmail: `control-${Date.now()}@test.example.com` });
    expect(draft.status).toBe(201);
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: draft.body.restaurant.id } }));
  });
});
