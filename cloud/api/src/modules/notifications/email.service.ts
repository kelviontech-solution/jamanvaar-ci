import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { BrandingService } from '../platform-settings/branding.service';

/**
 * Transactional email — previously nonexistent anywhere in the platform:
 * "Resend Invite" and the initial owner invite only ever stamped a
 * timestamp and wrote an audit log row, no message ever left the server.
 *
 * Same graceful-degradation shape as BackupStorageService for the S3
 * config: `configured` is checked up front, and callers that create a
 * restaurant/resend an invite must keep working (an operator can always
 * relay the activation token manually) when SMTP isn't set up yet — this
 * only throws if SMTP *is* configured but sending actually fails, since
 * that's a real misconfiguration worth surfacing loudly rather than a
 * normal, expected fallback path.
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private transporter: nodemailer.Transporter | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly branding: BrandingService
  ) {}

  get configured(): boolean {
    return Boolean(
      this.config.get<string>('SMTP_HOST') &&
        this.config.get<string>('SMTP_USER') &&
        this.config.get<string>('SMTP_PASSWORD')
    );
  }

  private getTransporter(): nodemailer.Transporter {
    if (!this.transporter) {
      this.transporter = nodemailer.createTransport({
        host: this.config.get<string>('SMTP_HOST'),
        port: Number(this.config.get<string>('SMTP_PORT') ?? 587),
        secure: this.config.get<string>('SMTP_SECURE') === 'true',
        requireTLS: this.config.get<string>('NODE_ENV') === 'production',
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
        auth: {
          user: this.config.get<string>('SMTP_USER'),
          pass: this.config.get<string>('SMTP_PASSWORD')
        }
      });
    }
    return this.transporter;
  }

  async notifySignIn(to: string, app: 'Super Admin' | 'Restaurant Admin') {
    try {
      await this.send(to, 'JAMANVAAR - New sign-in to ' + app,
        '<div style="font-family:Arial,sans-serif;color:#0b253a;max-width:520px">' +
        '<h2>New sign-in to ' + app + '</h2><p>Time: ' + new Date().toUTCString() +
        '</p><p>If this was you, no action is needed.</p>' +
        '<p>If you do not recognize this sign-in, open JAMANVAAR directly, change your password and contact your administrator. Never share a PIN or login code.</p></div>');
    } catch {
      this.logger.warn('Sign-in notification could not be delivered.');
    }
  }

  async notifyPlatformChange(to: string, event: 'role' | 'password' | 'disabled' | 'enabled'): Promise<void> {
    const [title, detail] = {
      role: ['Your platform role changed', 'All previous sessions have ended. Sign in again to use your updated permissions.'],
      password: ['Your platform password changed', 'Other active sessions have been signed out.'],
      disabled: ['Your platform account was disabled', 'Your platform sessions have ended.'],
      enabled: ['Your platform account was enabled', 'You can sign in again.']
    }[event];
    try {
      await this.send(to, 'JAMANVAAR security update - ' + title,
        '<div style="font-family:Arial,sans-serif;color:#0b253a;max-width:520px">' +
        '<h2>' + title + '</h2><p>' + detail + '</p><p>Recorded at ' + new Date().toUTCString() +
        '.</p><p>If you did not expect this change, contact your platform owner immediately through a trusted channel. Never share your password or sign-in code.</p></div>');
    } catch {
      this.logger.warn('Platform security notification could not be delivered.');
    }
  }

  /** Returns whether a message actually left the server — never a silent guess. */
  async send(
    to: string,
    subject: string,
    html: string,
    attachments?: Array<{ filename: string; content: Buffer; contentType: string }>
  ): Promise<boolean> {
    // Reserved fixture addresses cannot receive Internet mail. Never submit them
    // to a real provider during a scoped deployment acceptance check.
    if (this.config.get<string>('NODE_ENV') === 'production' && /@[^@]+\.invalid$/i.test(to.trim())) return false;
    if (!this.configured) {
      this.logger.warn('Email not sent. SMTP is not configured.');
      return false;
    }
    const fromName = this.config.get<string>('SMTP_FROM_NAME') ?? 'JAMANVAAR';
    const fromEmail = this.config.get<string>('SMTP_FROM_EMAIL') ?? this.config.get<string>('SMTP_USER');
    const footer = await this.branding.emailFooter();
    await this.getTransporter().sendMail({ from: `"${fromName}" <${fromEmail}>`, to, subject, html: html + footer, attachments });
    return true;
  }
}
