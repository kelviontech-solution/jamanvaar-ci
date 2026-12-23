import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * security-audit: the Super Admin UI now masks a live activation code until the operator
 * deliberately reveals, copies or exports it (ActivationKeysListPage, RestaurantDetailPage,
 * OwnerDetailPage, BranchDetailPage). POST /activation-keys/code-access-log is what records that
 * deliberate act -- it does not change who is allowed to see a live code (still devices:write,
 * the existing rbac.e2e.spec.ts contract), only whether the act of looking at it is audited.
 */
describe('Activation key code-access logging', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const ownerEmail = `codelog-owner-${stamp}@example.com`;
  const ownerPassword = 'correct-horse-battery-staple';
  const readOnlyEmail = `codelog-ro-${stamp}@example.com`;
  const readOnlyPassword = 'correct-horse-battery-staple';
  let ownerToken: string;
  let readOnlyToken: string;
  let restaurantId: string;
  let keyId: string;

  const api = (method: 'get' | 'post', url: string, token: string) =>
    request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: ownerEmail, password: ownerPassword, role: 'PLATFORM_OWNER' });
    await createTestPlatformUser(prisma, { email: readOnlyEmail, password: readOnlyPassword, role: 'READ_ONLY' });
    ownerToken = (await platformLogin(app, ownerEmail, ownerPassword)).body.accessToken;
    readOnlyToken = (await platformLogin(app, readOnlyEmail, readOnlyPassword)).body.accessToken;

    const rest = await api('post', '/api/v1/restaurants', ownerToken).send({ name: `TEST Codelog ${stamp}`, ownerName: 'Codelog Owner', ownerEmail: `codelog-tenant-${stamp}@example.com` });
    restaurantId = rest.body.restaurant.id;
    const key = await api('post', '/api/v1/activation-keys', ownerToken).send({ restaurantId, allowedDeviceType: 'ANY', expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString() });
    expect(key.status).toBe(201);
    keyId = key.body.id;
  });

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    await prisma.platformUser.deleteMany({ where: { email: { in: [ownerEmail, readOnlyEmail] } } });
    await app.close();
  });

  it('records a REVEALED entry in the audit log for the key', async () => {
    const res = await api('post', '/api/v1/activation-keys/code-access-log', ownerToken).send({ ids: [keyId], action: 'REVEALED' });
    expect(res.status).toBe(201);
    expect(res.body.logged).toBe(1);

    const entries = await prisma.runAsPlatform((tx) =>
      tx.auditLog.findMany({ where: { restaurantId, action: 'ACTIVATION_KEY_CODE_REVEALED' } })
    );
    expect(entries.length).toBeGreaterThan(0);
    expect((entries[0].details as any).activationKeyId).toBe(keyId);
  });

  it('records a COPIED and an EXPORTED entry too', async () => {
    await api('post', '/api/v1/activation-keys/code-access-log', ownerToken).send({ ids: [keyId], action: 'COPIED' });
    await api('post', '/api/v1/activation-keys/code-access-log', ownerToken).send({ ids: [keyId], action: 'EXPORTED' });

    const copied = await prisma.runAsPlatform((tx) => tx.auditLog.count({ where: { restaurantId, action: 'ACTIVATION_KEY_CODE_COPIED' } }));
    const exported = await prisma.runAsPlatform((tx) => tx.auditLog.count({ where: { restaurantId, action: 'ACTIVATION_KEY_CODE_EXPORTED' } }));
    expect(copied).toBeGreaterThan(0);
    expect(exported).toBeGreaterThan(0);
  });

  it('refuses a caller without devices:write (READ_ONLY)', async () => {
    const res = await api('post', '/api/v1/activation-keys/code-access-log', readOnlyToken).send({ ids: [keyId], action: 'REVEALED' });
    expect(res.status).toBe(403);
  });

  it('rejects an empty ids list or an invalid action', async () => {
    const noIds = await api('post', '/api/v1/activation-keys/code-access-log', ownerToken).send({ ids: [], action: 'REVEALED' });
    expect(noIds.status).toBe(400);
    const badAction = await api('post', '/api/v1/activation-keys/code-access-log', ownerToken).send({ ids: [keyId], action: 'DELETED' });
    expect(badAction.status).toBe(400);
  });
});
