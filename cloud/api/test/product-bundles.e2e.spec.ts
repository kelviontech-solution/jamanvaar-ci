import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * Combo Plans (ProductBundle): a curated set of ProductModule codes sold together at one
 * fixed price. The list/detail responses must compute separateTotal (sum of the member
 * modules' own current prices) and savings (separateTotal - the bundle's own price) live,
 * from today's module prices -- never a stored/stale number.
 */
describe('Product bundles: combo pricing', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const adminEmail = `test-bundles-admin-${stamp}@example.com`;
  let platformToken: string;

  const authed = (url: string) => request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${platformToken}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email: adminEmail, password: 'correct-horse-battery-staple' });
    platformToken = (await platformLogin(app, adminEmail, 'correct-horse-battery-staple')).body.accessToken;
  });

  afterAll(async () => {
    await app.close();
  });

  it('computes separateTotal and savings from the member modules\u2019 live prices', async () => {
    const codeA = `TEST_MOD_A_${stamp}`;
    const codeB = `TEST_MOD_B_${stamp}`;
    const createA = await request(app.getHttpServer())
      .post('/api/v1/product-modules')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ code: codeA, name: 'Test Module A', category: 'CORE', priceMonthly: 400000, appCodes: ['POS'], isRequired: true, sortOrder: 0 });
    expect(createA.status).toBe(201);

    const createB = await request(app.getHttpServer())
      .post('/api/v1/product-modules')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ code: codeB, name: 'Test Module B', category: 'ADDON', priceMonthly: 150000, appCodes: ['CAPTAIN'], isRequired: false, sortOrder: 10 });
    expect(createB.status).toBe(201);

    const createBundle = await request(app.getHttpServer())
      .post('/api/v1/product-bundles')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ name: `Test Combo ${stamp}`, moduleCodes: [codeA, codeB], priceMonthly: 450000 });
    expect(createBundle.status).toBe(201);
    expect(createBundle.body.separateTotal).toBe(550000);
    expect(createBundle.body.savings).toBe(100000);
    expect(createBundle.body.modules).toHaveLength(2);

    const list = await authed('/api/v1/product-bundles');
    const found = list.body.find((b: { name: string }) => b.name === `Test Combo ${stamp}`);
    expect(found.separateTotal).toBe(550000);
    expect(found.savings).toBe(100000);
  });

  it('rejects a combo referencing an unknown module code', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/product-bundles')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ name: `Bad Combo ${stamp}`, moduleCodes: [`NO_SUCH_MODULE_${stamp}`, `ALSO_MISSING_${stamp}`], priceMonthly: 100000 });
    expect(res.status).toBe(400);
  });
});
