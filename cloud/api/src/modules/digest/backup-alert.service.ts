import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../notifications/email.service';

const SETTING_KEY = 'backup-alerts.lastEmail';
const MIN_GAP_MS = 60 * 60 * 1000;
const FIRST_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * Backup problems were only visible to someone who opened Super Admin. This emails the platform's own
 * owners and Super Admins (never a restaurant) about each new, still-unresolved backup notification: one
 * message covering everything new, at most once an hour. If no message could be delivered the marker is
 * not moved, so the next run tries again.
 */
@Injectable()
export class BackupAlertService {
  private readonly logger = new Logger(BackupAlertService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService
  ) {}

  async summary(
    rows: Array<{
      id: string;
      name: string;
      status: string;
      deletedAt?: Date | null;
      protected: boolean;
      tested: boolean;
      alerts: string[];
      offsite: boolean;
      last?: Date;
    }>,
    now = new Date()
  ) {
    if (!this.email.configured) return { sent: false };
    const active = rows.filter((r) => !r.deletedAt && r.status === 'ACTIVE');
    const key = 'backup-alerts.daily-state';
    const { previous, recipients } = await this.prisma.runAsPlatform(async (tx) => ({
      previous: (await tx.platformSetting.findUnique({ where: { key } }))?.value as { date?: string; issues?: string[] } | null,
      recipients: await tx.platformUser.findMany({ where: { status: 'ACTIVE', role: { in: ['PLATFORM_OWNER', 'SUPER_ADMIN'] } }, select: { email: true } })
    }));
    const local = new Date(now.getTime() + 330 * 60000);
    const date = local.toISOString().slice(0, 10);
    const daily = local.getUTCHours() >= 8 && date !== previous?.date;
    const issues = active
      .filter((r) => r.alerts.length)
      .map((r) => r.id)
      .sort();
    const recovered = active.filter((r) => previous?.issues?.includes(r.id) && !r.alerts.length && r.protected);
    const table = (list: typeof active) =>
      '<table cellpadding="8" style="border-collapse:collapse;text-align:left"><tr><th>Restaurant</th><th>Daily copy (IST)</th><th>Status</th><th>Restore test</th></tr>' +
      list
        .map(
          (r) =>
            '<tr><td>' +
            escape(r.name) +
            '</td><td>' +
            (r.last ? r.last.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'Missing') +
            '</td><td>' +
            escape(r.alerts.join(', ') || (r.protected ? 'Verified' : 'Review copies')) +
            '</td><td>' +
            (r.tested ? 'Passed' : 'Pending or failed') +
            '</td></tr>'
        )
        .join('') +
      '</table>';
    let sent = 0;
    if ((daily && active.length) || recovered.length) {
      const subject = 'JAMANVAAR / ' + (daily ? 'Daily backup report ' + date : 'Backup recovery confirmed');
      const html =
        '<h2>' +
        subject +
        '</h2>' +
        (daily
          ? '<p>' +
            active.length +
            ' active restaurants / ' +
            issues.length +
            ' with alerts. ' +
            (active.some((r) => !r.offsite) ? 'Off-site storage is not configured.' : 'Off-site storage configured.') +
            '</p>' +
            table(active)
          : '') +
        (recovered.length ? '<h3>Alerts cleared and cloud protection verified</h3>' + table(recovered) : '') +
        '<p>Open Super Admin &gt; Backups &amp; Recovery to review device status and saved records.</p>';
      for (const u of recipients) {
        try {
          if (await this.email.send(u.email, subject, html)) sent++;
        } catch {
          this.logger.warn('Backup summary delivery failed');
        }
      }
      if (!sent) return { sent: false };
    }
    const value = { date: daily && sent ? date : previous?.date || '', issues };
    if (JSON.stringify(previous?.issues) !== JSON.stringify(issues) || sent) {
      await this.prisma.runAsPlatform((tx) =>
        tx.platformSetting.upsert({
          where: { key },
          update: { value },
          create: { key, value, category: 'BACKUP', description: 'Last daily backup report and restaurant alert state' }
        })
      );
    }
    return { sent: sent > 0, recipients: sent, recovered: recovered.length };
  }

  async sendDue(now = new Date()): Promise<Record<string, unknown>> {
    if (!this.email.configured) return { sent: false, reason: 'SMTP is not configured' };
    const { last, alerts, recipients } = await this.prisma.runAsPlatform(async (tx) => {
      const setting = await tx.platformSetting.findUnique({ where: { key: SETTING_KEY } });
      const last = setting ? new Date((setting.value as { at: string }).at) : null;
      return {
        last,
        alerts: await tx.platformNotification.findMany({
          where: {
            type: { in: ['BACKUP_FAILED', 'BACKUP_HEALTH'] },
            resolvedAt: null,
            createdAt: { gt: last ?? new Date(now.getTime() - FIRST_LOOKBACK_MS), lte: now }
          },
          orderBy: [{ severity: 'asc' }, { createdAt: 'asc' }],
          select: { severity: true, title: true, body: true }
        }),
        recipients: await tx.platformUser.findMany({
          where: { status: 'ACTIVE', role: { in: ['PLATFORM_OWNER', 'SUPER_ADMIN'] } },
          select: { email: true }
        })
      };
    });
    if (!alerts.length) return { sent: false, reason: 'nothing new' };
    if (!alerts.some((a) => a.severity === 'CRITICAL') && last && now.getTime() - last.getTime() < MIN_GAP_MS)
      return { sent: false, reason: 'waiting for the hourly limit', waiting: alerts.length };

    const critical = alerts.filter((a) => a.severity === 'CRITICAL').length;
    const url = process.env.PLATFORM_FRONTEND_URL?.replace(/\/+$/, '');
    const stamp = now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    const html =
      '<div style="font-family:Arial,sans-serif;max-width:620px;color:#102b42">' +
      '<div style="background:#102b42;padding:16px;color:white"><strong>JAMANVAAR</strong> / Backup monitoring</div>' +
      '<h2>Backups need attention</h2>' +
      `<p>${stamp} IST &middot; ${alerts.length} open alert(s) &middot; ${critical} critical</p>` +
      alerts
        .slice(0, 50)
        .map((a) => {
          const tip = /sync pending|device request/i.test(a.body || '')
            ? 'Check that the affected terminal is online and signed in. Keep local data intact until sync completes.'
            : 'Check the last verified copy and the restore test result. Escalate failed checks to operations.';
          return `<div style="border-left:4px solid #d97706;padding:10px 14px;margin:12px 0;background:#fff8ef"><strong>${escape(a.title)}</strong><p>${escape(a.body || '')}</p>${tip}</div>`;
        })
        .join('') +
      (alerts.length > 50 ? `<p>Plus ${alerts.length - 50} more alerts.</p>` : '') +
      (url && /^https:\/\//i.test(url)
        ? `<p><a href="${escape(url)}/backups" style="background:#0f766e;color:white;padding:10px 14px;display:inline-block">Review backups</a></p>`
        : '') +
      '<p>In Super Admin, open Backups &amp; Recovery, then Needs attention.</p></div>';
    let delivered = 0;
    for (const r of recipients) {
      try {
        if (
          await this.email.send(
            r.email,
            `JAMANVAAR backups: ${alerts.length} alert${alerts.length === 1 ? '' : 's'}${critical ? ` (${critical} critical)` : ''}`,
            html
          )
        )
          delivered++;
      } catch (err) {
        this.logger.warn(`Backup alert email failed: ${err instanceof Error ? err.message : err}`);
      }
    }
    if (delivered) {
      const value = { at: now.toISOString() };
      await this.prisma.runAsPlatform((tx) =>
        tx.platformSetting.upsert({
          where: { key: SETTING_KEY },
          update: { value },
          create: { key: SETTING_KEY, value, category: 'BACKUP', description: 'Last time backup problems were emailed to the platform team' }
        })
      );
    }
    return { sent: delivered > 0, alerts: alerts.length, critical, delivered };
  }
}
