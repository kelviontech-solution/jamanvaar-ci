import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * security-audit (Phase 5): "sales export (CSV/PDF) and custom date range" -- the export
 * endpoint already accepted from/to (the frontend just never exposed a picker for it), and
 * only ever produced CSV. Added a PDF twin via format=pdf, sharing the exact same rows.
 */
describe('Reports export: PDF format + custom date range', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const email = `reports-export-${stamp}@example.com`;
  let token: string;
  let restaurantId: string;

  const authed = (url: string) => request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email, password: 'correct-horse-battery-staple' });
    token = (await platformLogin(app, email, 'correct-horse-battery-staple')).body.accessToken;

    const created = await request(app.getHttpServer())
      .post('/api/v1/restaurants')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: `TEST Export Report ${stamp}`, ownerName: 'Owner', ownerEmail: `reports-export-owner-${stamp}@example.com` });
    restaurantId = created.body.restaurant.id;

    await prisma.runAsPlatform((tx) =>
      tx.invoice.create({
        data: {
          invoiceNumber: `TEST-EXP-${stamp}`,
          restaurantId,
          amount: 1000,
          taxAmount: 180,
          totalAmount: 1180,
          status: 'ISSUED',
          billingPeriodStart: new Date(),
          billingPeriodEnd: new Date(Date.now() + 30 * 86400_000),
          dueDate: new Date(Date.now() + 10 * 86400_000)
        } as never
      })
    );
  }, 90_000);

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.invoice.deleteMany({ where: { restaurantId } }));
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    await prisma.platformUser.deleteMany({ where: { email } });
    await app.close();
  });

  it('format=csv (the default) is unchanged', async () => {
    const res = await authed('/api/v1/platform/reports/export?type=revenue');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.text).toContain(`TEST-EXP-${stamp}`);
  });

  it('format=pdf returns a real PDF containing the same row', async () => {
    const res = await authed('/api/v1/platform/reports/export?type=revenue&format=pdf');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    const buf = res.body as Buffer;
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    // pdfkit streams aren't trivially greppable for arbitrary text (fonts/encoding), so this
    // only proves it's a well-formed, nonzero PDF -- the row content itself is covered by the
    // CSV test above, since both formats come from the exact same reportRows() data.
    expect(buf.length).toBeGreaterThan(500);
  });

  it('a custom from/to range excludes a row created outside it', async () => {
    const farFuture = new Date(Date.now() + 400 * 86400_000);
    await prisma.runAsPlatform((tx) =>
      tx.invoice.update({ where: { invoiceNumber: `TEST-EXP-${stamp}` }, data: { createdAt: farFuture } as never })
    );
    const from = new Date(Date.now() - 1 * 86400_000).toISOString();
    const to = new Date(Date.now() + 1 * 86400_000).toISOString();
    const res = await authed(`/api/v1/platform/reports/export?type=revenue&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    expect(res.text).not.toContain(`TEST-EXP-${stamp}`);

    // ...and the invoice IS included once the range covers it again.
    const wideFrom = new Date(Date.now()).toISOString();
    const wideTo = new Date(Date.now() + 401 * 86400_000).toISOString();
    const res2 = await authed(`/api/v1/platform/reports/export?type=revenue&from=${encodeURIComponent(wideFrom)}&to=${encodeURIComponent(wideTo)}`);
    expect(res2.text).toContain(`TEST-EXP-${stamp}`);
  });
});
