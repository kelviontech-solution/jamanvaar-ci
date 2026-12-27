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
    if (last && now.getTime() - last.getTime() < MIN_GAP_MS) return { sent: false, reason: 'waiting for the hourly limit', waiting: alerts.length };

    const critical = alerts.filter((a) => a.severity === 'CRITICAL').length;
    const html =
      `<h2>Backups need attention</h2><ul>` +
      alerts
        .slice(0, 50)
        .map((a) => `<li><strong>${escape(a.title)}</strong>${a.body ? `: ${escape(a.body)}` : ''}</li>`)
        .join('') +
      `</ul>${alerts.length > 50 ? `<p>and ${alerts.length - 50} more.</p>` : ''}<p>Open Super Admin, then Backups, for details.</p>`;
    let delivered = 0;
    for (const r of recipients) {
      try {
        if (await this.email.send(r.email, `JAMANVAAR backups: ${alerts.length} need attention${critical ? ` (${critical} critical)` : ''}`, html)) delivered++;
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
