import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * security-audit (Phase 5): a notification whose underlying condition had long since cleared
 * (invoice paid, backup later succeeded...) used to sit forever as an always-unread ghost
 * alert until a human happened to open and read it. scan() now re-derives each type's active
 * set every run and resolves whatever dropped out of it. Also: "Snooze" temporarily hides one
 * notification from one person's unread view, reverting on its own once the snooze expires.
 */
describe('Notifications: auto-resolve and snooze', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const password = 'correct-horse-battery-staple';
  const email = `notif-resolve-${stamp}@example.com`;
  let token: string;
  let restaurantId: string;
  let invoiceId: string;
  const day = 86400_000;

  const as = (method: 'get' | 'post', url: string) => request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);
  const runScan = () => as('post', '/api/v1/platform/jobs/run');
  const list = (q: Record<string, string | number> = {}) => as('get', '/api/v1/platform/notifications').query({ page: 1, pageSize: 100, restaurantId, ...q });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email, password });
    token = (await platformLogin(app, email, password)).body.accessToken;

    restaurantId = (await as('post', '/api/v1/restaurants').send({ name: `TEST Notif Resolve ${stamp}`, ownerName: 'Owner', ownerEmail: `notif-resolve-owner-${stamp}@example.com` })).body.restaurant.id;

    const invoice = await prisma.runAsPlatform((tx) =>
      tx.invoice.create({
        data: {
          invoiceNumber: `TEST-NR-${stamp}`,
          restaurantId,
          amount: 1000,
          taxAmount: 180,
          totalAmount: 1180,
          status: 'ISSUED',
          billingPeriodStart: new Date(),
          billingPeriodEnd: new Date(Date.now() + 30 * day),
          dueDate: new Date(Date.now() - 5 * day)
        } as never
      })
    );
    invoiceId = invoice.id;
  }, 90_000);

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.platformNotification.deleteMany({ where: { restaurantId } }));
    await prisma.runAsPlatform((tx) => tx.invoice.deleteMany({ where: { id: invoiceId } }));
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: restaurantId } }));
    await prisma.platformUser.deleteMany({ where: { email } });
    await app.close();
  });

  it('creates the INVOICE_OVERDUE notification, with the restaurant name resolved', async () => {
    expect((await runScan()).body.results.find((r: { name: string }) => r.name === 'notifications').ok).toBe(true);
    const res = await list();
    const n = res.body.items.find((x: { type: string }) => x.type === 'INVOICE_OVERDUE');
    expect(n).toBeTruthy();
    expect(n.restaurantName).toContain('TEST Notif Resolve');
    expect(n.resolvedAt).toBeFalsy();
  });

  it('once the invoice is paid, the next scan resolves the notification and it drops out of the default view', async () => {
    await prisma.runAsPlatform((tx) => tx.invoice.update({ where: { id: invoiceId }, data: { status: 'PAID', paidAt: new Date() } as never }));
    const scanRes = await runScan();
    // scan() resolves every type's GLOBAL active set in the whole shared test DB, not just this
    // restaurant's -- a concurrently-running spec file's own job-run call can legitimately win
    // the race and resolve this invoice's notification microseconds earlier, leaving nothing left
    // for *this* call to count. What actually matters (checked next, non-racily, by identity) is
    // that the notification itself ends up resolved -- not which scan() call gets the credit.
    expect(scanRes.body.results.find((r: { name: string }) => r.name === 'notifications').ok).toBe(true);

    const defaultView = await list();
    expect(defaultView.body.items.some((n: { type: string }) => n.type === 'INVOICE_OVERDUE')).toBe(false);

    const withHistory = await list({ includeResolved: 'true' });
    const resolved = withHistory.body.items.find((n: { type: string }) => n.type === 'INVOICE_OVERDUE');
    expect(resolved).toBeTruthy();
    expect(resolved.resolvedAt).toBeTruthy();
  });

  it('snoozing a notification hides it from the unread view and count', async () => {
    const device = await prisma.runAsPlatform((tx) =>
      tx.device.create({ data: { restaurantId, type: 'POS', status: 'ACTIVE', name: 'Snooze Test Terminal', lastSeenAt: new Date(Date.now() - 3 * 3600_000) } as never })
    );
    await runScan();
    const before = await list({ unread: 'true' });
    const target = before.body.items.find((n: { type: string }) => n.type === 'DEVICES_OFFLINE');
    expect(target).toBeTruthy();

    const snoozeRes = await as('post', `/api/v1/platform/notifications/${target.id}/snooze`).send({ days: 3 });
    expect(snoozeRes.status).toBe(201);

    const afterSnooze = await list({ unread: 'true' });
    expect(afterSnooze.body.items.some((n: { id: string }) => n.id === target.id)).toBe(false);

    const allView = await list();
    expect(allView.body.items.find((n: { id: string }) => n.id === target.id).read).toBe(true);

    await prisma.runAsPlatform((tx) => tx.device.deleteMany({ where: { id: device.id } }));
  });

  it('a snooze reverts to unread on its own once it expires, if still unresolved', async () => {
    await runScan();
    const list1 = await list({ unread: 'true' });
    const target = list1.body.items.find((n: { type: string }) => n.type === 'INVOICE_OVERDUE' || n.type === 'SUBSCRIPTION_EXPIRING');
    // Reuse any still-open notification for this restaurant; create one deterministically if none is open.
    const anyOpen = target ?? (await prisma.runAsPlatform((tx) =>
      tx.platformNotification.create({ data: { type: 'TEST_SNOOZE_EXPIRY', severity: 'INFO', title: 'Snooze expiry test', link: '/x', dedupeKey: `test-snooze-expiry-${stamp}`, restaurantId } })
    ));
    const id = anyOpen.id;

    await as('post', `/api/v1/platform/notifications/${id}/snooze`).send({ days: 1 });
    expect((await list({ unread: 'true' })).body.items.some((n: { id: string }) => n.id === id)).toBe(false);

    // Simulate the snooze having already expired, same as real time passing.
    await prisma.runAsPlatform((tx) => tx.platformNotificationRead.updateMany({ where: { notificationId: id }, data: { snoozedUntil: new Date(Date.now() - 1000) } }));

    expect((await list({ unread: 'true' })).body.items.some((n: { id: string }) => n.id === id)).toBe(true);
  });

  it('days outside 1-30 is rejected', async () => {
    const res = await list();
    const any = res.body.items[0] ?? (await list({ includeResolved: 'true' })).body.items[0];
    expect((await as('post', `/api/v1/platform/notifications/${any.id}/snooze`).send({ days: 0 })).status).toBe(400);
    expect((await as('post', `/api/v1/platform/notifications/${any.id}/snooze`).send({ days: 31 })).status).toBe(400);
  });
});
