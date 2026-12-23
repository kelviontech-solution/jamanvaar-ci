import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmailService } from '../src/modules/notifications/email.service';

/**
 * security-audit (Phase 5): "payment reminders". markOverdueInvoices already emails the owner
 * once, automatically, the moment an invoice flips ISSUED -> PAST_DUE -- but nothing let an
 * operator send a follow-up if the owner ignored it. This is that manual follow-up.
 */
describe('Invoices: manual payment reminder', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const email = `invoice-reminder-${stamp}@example.com`;
  let token: string;
  let restaurantId: string;
  let invoiceId: string;
  let paidInvoiceId: string;

  const as = (method: 'get' | 'post', url: string) => request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email, password: 'correct-horse-battery-staple' });
    token = (await platformLogin(app, email, 'correct-horse-battery-staple')).body.accessToken;

    restaurantId = (
      await as('post', '/api/v1/restaurants').send({ name: `TEST Reminder ${stamp}`, ownerName: 'Reminder Owner', ownerEmail: `reminder-owner-${stamp}@example.com` })
    ).body.restaurant.id;

    const invoice = await prisma.runAsPlatform((tx) =>
      tx.invoice.create({
        data: {
          invoiceNumber: `TEST-REM-${stamp}`,
          restaurantId,
          amount: 1000,
          taxAmount: 180,
          totalAmount: 1180,
          status: 'PAST_DUE',
          billingPeriodStart: new Date(),
          billingPeriodEnd: new Date(Date.now() + 30 * 86400_000),
          dueDate: new Date(Date.now() - 5 * 86400_000)
        } as never
      })
    );
    invoiceId = invoice.id;

    const paid = await prisma.runAsPlatform((tx) =>
      tx.invoice.create({
        data: {
          invoiceNumber: `TEST-REM-PAID-${stamp}`,
          restaurantId,
          amount: 1000,
          taxAmount: 180,
          totalAmount: 1180,
          status: 'PAID',
          billingPeriodStart: new Date(),
          billingPeriodEnd: new Date(Date.now() + 30 * 86400_000),
          dueDate: new Date(Date.now() - 5 * 86400_000)
        } as never
      })
    );
    paidInvoiceId = paid.id;
  }, 90_000);

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.invoice.deleteMany({ where: { restaurantId } }));
    await prisma.runAsPlatform((tx) => tx.auditLog.deleteMany({ where: { restaurantId } }));
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    await prisma.platformUser.deleteMany({ where: { email } });
    await app.close();
  });

  it('sends a reminder email to the owner and records it in the audit log', async () => {
    const emailService = app.get(EmailService);
    const sendSpy = vi.spyOn(emailService, 'send').mockResolvedValue(undefined as never);
    try {
      const res = await as('post', `/api/v1/invoices/${invoiceId}/send-reminder`).send({});
      expect(res.status).toBe(201);
      expect(res.body.sentTo).toBe(`reminder-owner-${stamp}@example.com`);
      // A background job (markOverdueInvoices et al.) runs on its own schedule in this test
      // app, and restaurant creation itself sends a welcome email to the same owner address
      // -- find the specific reminder call by its invoice number, not just the "to" address.
      const ourCall = sendSpy.mock.calls.find((c) => c[0] === `reminder-owner-${stamp}@example.com` && c[1].includes(`TEST-REM-${stamp}`));
      expect(ourCall).toBeTruthy();
      expect(ourCall?.[1]).toContain('overdue');

      const logged = await prisma.runAsPlatform((tx) =>
        tx.auditLog.findFirst({ where: { action: 'INVOICE_PAYMENT_REMINDER_SENT', restaurantId }, orderBy: { createdAt: 'desc' } })
      );
      expect(logged).toBeTruthy();
      expect((logged?.details as Record<string, unknown>)?.invoiceId).toBe(invoiceId);
    } finally {
      sendSpy.mockRestore();
    }
  });

  it('refuses to send a second reminder within the cooldown', async () => {
    const emailService = app.get(EmailService);
    const sendSpy = vi.spyOn(emailService, 'send').mockResolvedValue(undefined as never);
    try {
      const res = await as('post', `/api/v1/invoices/${invoiceId}/send-reminder`).send({});
      expect(res.status).toBe(400);
      expect(sendSpy).not.toHaveBeenCalled();
    } finally {
      sendSpy.mockRestore();
    }
  });

  it('refuses to remind about an already-paid invoice', async () => {
    const res = await as('post', `/api/v1/invoices/${paidInvoiceId}/send-reminder`).send({});
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('paid');
  });

  it('404s for a nonexistent invoice', async () => {
    const res = await as('post', '/api/v1/invoices/00000000-0000-0000-0000-000000000000/send-reminder').send({});
    expect(res.status).toBe(404);
  });
});
