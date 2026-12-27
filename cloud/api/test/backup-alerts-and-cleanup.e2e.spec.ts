import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaService } from '../src/prisma/prisma.service';
import { BackupAlertService } from '../src/modules/digest/backup-alert.service';
import { BackupsService } from '../src/modules/backups/backups.service';
import type { EmailService } from '../src/modules/notifications/email.service';

const KEY = 'backup-alerts.lastEmail';

describe('backup alert email', () => {
  const prisma = new PrismaService();
  const tag = randomUUID();
  const owner = `owner-${tag}@example.invalid`;
  const reader = `reader-${tag}@example.invalid`;
  // A window far in the future, so rows other suites leave behind can never be part of it.
  const t = (minutes: number) => new Date(Date.UTC(2099, 0, 1, 0, minutes));
  let saved: unknown;
  let mail: Array<{ to: string; subject: string; html: string }> = [];
  let failing = false;
  const email = {
    configured: true,
    send: async (to: string, subject: string, html: string) => {
      if (failing) throw new Error('smtp down');
      mail.push({ to, subject, html });
      return true;
    }
  } as unknown as EmailService;
  const alerts = new BackupAlertService(prisma, email);
  const mine = () => mail.filter((m) => m.to === owner);
  const add = (type: string, severity: string, title: string, at: Date, resolved = false) =>
    prisma.runAsPlatform((tx) =>
      tx.platformNotification.create({
        data: { type, severity, title, link: '/backups', dedupeKey: `${tag}:${title}`, createdAt: at, resolvedAt: resolved ? at : null }
      })
    );

  beforeAll(async () => {
    await prisma.$connect();
    await prisma.runAsPlatform(async (tx) => {
      saved = (await tx.platformSetting.findUnique({ where: { key: KEY } }))?.value;
      for (const [mailbox, role] of [
        [owner, 'PLATFORM_OWNER'],
        [reader, 'READ_ONLY']
      ] as const)
        await tx.platformUser.create({ data: { email: mailbox, passwordHash: 'x', fullName: 'Alert test', role, status: 'ACTIVE' } });
    });
  });
  beforeEach(async () => {
    mail = [];
    failing = false;
    await prisma.runAsPlatform(async (tx) => {
      await tx.platformNotification.deleteMany({ where: { dedupeKey: { startsWith: tag } } });
      await tx.platformSetting.deleteMany({ where: { key: KEY } });
    });
  });
  afterAll(async () => {
    await prisma.runAsPlatform(async (tx) => {
      await tx.platformNotification.deleteMany({ where: { dedupeKey: { startsWith: tag } } });
      await tx.platformUser.deleteMany({ where: { email: { in: [owner, reader] } } });
      await tx.platformSetting.deleteMany({ where: { key: KEY } });
      if (saved) await tx.platformSetting.create({ data: { key: KEY, value: saved as object, category: 'BACKUP' } });
    });
    await prisma.$disconnect();
  });

  it('sends one message about new unresolved backup problems, to owners only, with the text escaped', async () => {
    await add('BACKUP_HEALTH', 'CRITICAL', 'Cafe <b>A</b> needs backup attention', t(1));
    await add('BACKUP_FAILED', 'CRITICAL', 'Already fixed', t(1), true);
    await add('INVOICE_OVERDUE', 'WARNING', 'Not about backups', t(1));
    expect(await alerts.sendDue(t(5))).toMatchObject({ sent: true, alerts: 1, critical: 1 });
    expect(mine()).toHaveLength(1);
    expect(mail.some((m) => m.to === reader)).toBe(false);
    expect(mine()[0].html).toContain('Cafe &lt;b&gt;A&lt;/b&gt;');
    expect(mine()[0].html).not.toMatch(/Already fixed|Not about backups/);
  });

  it('never repeats an alert, and holds a new one until an hour has passed', async () => {
    await add('BACKUP_HEALTH', 'WARNING', 'first', t(1));
    await alerts.sendDue(t(5));
    expect(await alerts.sendDue(t(10))).toMatchObject({ sent: false, reason: 'nothing new' });
    await add('BACKUP_HEALTH', 'WARNING', 'second', t(20));
    expect(await alerts.sendDue(t(30))).toMatchObject({ sent: false, waiting: 1 });
    expect(await alerts.sendDue(t(70))).toMatchObject({ sent: true, alerts: 1 });
    expect(mine()).toHaveLength(2);
    expect(mine()[1].html).toContain('second');
    expect(mine()[1].html).not.toContain('first');
  });

  it('sends a critical failure on detection even during the warning cooldown',async()=>{
    await add('BACKUP_HEALTH','WARNING','delayed sync',t(1));
    await alerts.sendDue(t(5));
    await add('BACKUP_FAILED','CRITICAL','failed copy',t(15));
    expect(await alerts.sendDue(t(20))).toMatchObject({sent:true,critical:1});
    expect(mine()).toHaveLength(2);
  });

  it('tries again when the mail server was down', async () => {
    await add('BACKUP_FAILED', 'CRITICAL', 'retry me', t(1));
    failing = true;
    expect(await alerts.sendDue(t(5))).toMatchObject({ sent: false, delivered: 0 });
    failing = false;
    expect(await alerts.sendDue(t(20))).toMatchObject({ sent: true, alerts: 1 });
  });
});

describe('ZIP exports left behind by a crash', () => {
  it('removes only old export files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orphan-exports-'));
    try {
      const old = join(dir, `jamanvaar-${randomUUID()}.zip`),
        fresh = join(dir, `jamanvaar-${randomUUID()}.zip`),
        other = join(dir, 'jamanvaar-notes.zip');
      for (const f of [old, fresh, other]) writeFileSync(f, 'x');
      const past = new Date(Date.now() - 2 * 3600000);
      for (const f of [old, other]) utimesSync(f, past, past);
      expect(await BackupsService.prototype.removeOrphanExports.call({}, dir)).toBe(1);
      expect([old, fresh, other].map((f) => existsSync(f))).toEqual([false, true, true]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
