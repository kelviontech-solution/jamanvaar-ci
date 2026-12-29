// Authorized real delivery tests, using disposable local accounts and production
// SMTP transport. Secret values stay in memory; production accounts are untouched.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const dir = fs.readFileSync(path.join(root, '.jamanvaar/security-readiness-current.txt'), 'utf8').trim();
const state = JSON.parse(fs.readFileSync(path.join(dir, 'private-state.json')));
const recipient = process.env.READINESS_TEST_EMAIL;
if (recipient !== 'bhattnirav123456@gmail.com') throw Error('This run is restricted to the explicitly authorized test recipient');
if (!/^\/jamanvaar_browser_test_\d+$/.test(new URL(state.databaseUrl).pathname) || new URL(state.databaseUrl).hostname !== '127.0.0.1') throw Error('Expected local test database');
const marker = path.join(dir, 'real-email-started.json');
if (fs.existsSync(marker)) throw Error('A real-email run already started. Inspect private state before retrying to avoid duplicates.');
fs.writeFileSync(marker, JSON.stringify({ startedAt: new Date().toISOString() }), { mode: 0o600 });
const command = "docker exec kiosk_backend node -e 'process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k])=>/^SMTP_/.test(k)))))'";
const smtp = JSON.parse(execFileSync('ssh', ['-o', 'BatchMode=yes', 'om', command], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }));
require('@prisma/client'); // eager dotenv loading must precede explicit isolation
for (const key of Object.keys(process.env)) if (/RAZORPAY|SMTP_|AWS_|WHATSAPP|JAMANVAAR_SERVICE_SECRET|BACKUP_S3/.test(key)) delete process.env[key];
const backupDir = path.join(dir, 'email-test-backups');
Object.assign(process.env, smtp, { NODE_ENV: 'production', DATABASE_URL: state.databaseUrl, JWT_ACCESS_SECRET: state.jwtSecret, QR_SESSION_SECRET: crypto.randomBytes(36).toString('base64url'), BACKUP_ENCRYPTION_KEY_B64: state.encryptionKey, BACKUP_REQUIRE_ENCRYPTION: 'true', BACKUP_LOCAL_DIR: backupDir, BACKUP_SCHEDULE: 'daily', JOBS_DISABLED: 'true', CORS_ALLOWED_ORIGINS: 'https://system.kelviontech.in', PLATFORM_FRONTEND_URL: 'https://system.kelviontech.in', PUBLIC_AUTH_RPM: '100000' });
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const request = require('supertest');
const load = p => require(path.join(root, 'cloud/api/dist/src', p));
const { AppModule } = load('app.module');
const { EmailService } = load('modules/notifications/email.service');
const { PrismaService } = load('prisma/prisma.service');
const { BackupsService } = load('modules/backups/backups.service');
const { BackupAlertService } = load('modules/digest/backup-alert.service');
const { PlatformNotificationsService } = load('modules/platform-notifications/platform-notifications.service');
const { ConfigService } = require('@nestjs/config');
const checks = [], sent = [], pending = new Set();
let latestOtp;
const check = (name, pass) => { checks.push({ name, status: pass ? 'PASS' : 'FAIL' }); if (!pass) throw Error(name); };
const waitSends = async () => { while (pending.size) await Promise.all([...pending]); };
async function main() {
  const app = await NestFactory.create(AppModule, { bodyParser: false, logger: false, abortOnError: false });
  load('common/body-limits').installBodyParsers(app);
  app.use(require('cookie-parser')());
  await app.init();
  const prisma = app.get(PrismaService), email = app.get(EmailService), config = app.get(ConfigService);
  const original = email.send.bind(email);
  email.send = (to, subject, html, attachments) => {
    if (to !== recipient) return Promise.resolve(false); // no mail to unrelated fixtures
    const code = /(\d{6})<\/span>/.exec(html);
    if (code) latestOtp = code[1];
    // Label every actual test message so it cannot be mistaken for a live incident.
    const job = original(to, '[TEST readiness] ' + subject, '<p><strong>Controlled test using disposable local data. Production is unchanged.</strong></p>' + html, attachments).then(ok => {
      if (!ok) throw Error('Real email transport did not accept the message');
      sent.push({ subject, smtpAccepted: true, inboxReceived: false });
      return ok;
    });
    pending.add(job); job.finally(() => pending.delete(job)).catch(() => {});
    return job;
  };
  try {
    const password = crypto.randomBytes(32).toString('base64url');
    await prisma.platformUser.create({ data: { email: recipient, fullName: 'Readiness Test Operator', passwordHash: await require('bcryptjs').hash(password, 10), role: 'PLATFORM_OWNER', status: 'ACTIVE' } });
    const http = () => request(app.getHttpServer());
    const login = await http().post('/api/v1/platform-auth/login').send({ email: recipient, password });
    await waitSends();
    check('Actual login OTP submitted through production SMTP', login.status === 200 && !!latestOtp && sent.length >= 1);
    const verify = await http().post('/api/v1/platform-auth/verify-otp').send({ otpToken: login.body.otpToken, otp: latestOtp });
    check('Sent OTP value completes the disposable account login', verify.status === 200 && !!verify.body.accessToken);
    check('Production refresh cookie has Secure and HttpOnly', (verify.headers['set-cookie'] || []).some(v => /HttpOnly/i.test(v) && /Secure/i.test(v)));
    const token = verify.body.accessToken;
    const ownerPassword = crypto.randomBytes(32).toString('base64url');
    const created = await http().post('/api/v1/restaurants').set('Authorization', 'Bearer ' + token).send({ name: 'Readiness Email Test Restaurant', mobile: '9' + String(Date.now()).slice(-9), ownerName: 'Readiness Test Owner', ownerEmail: recipient, ownerPassword, skipInviteEmail: true });
    check('Disposable owner created in isolated database', created.status === 201);
    const rid = created.body.restaurant.id;
    latestOtp = undefined;
    const forgot = await http().post('/api/v1/tenant-auth/forgot-password').send({ restaurantId: rid, email: recipient });
    // Password recovery deliberately returns before its asynchronous mail send.
    for (let n = 0; n < 100 && !latestOtp; n++) await new Promise(r => setTimeout(r, 100));
    await waitSends();
    check('Actual password recovery code submitted through production SMTP', forgot.status === 200 && !!latestOtp);
    const reset = await http().post('/api/v1/tenant-auth/reset-password').send({ restaurantId: rid, email: recipient, otp: latestOtp, newPassword: crypto.randomBytes(32).toString('base64url') });
    check('Password recovery completes for disposable owner', reset.status === 200);
    const backups = app.get(BackupsService), alerts = app.get(BackupAlertService);
    const obstruction = path.join(dir, 'backup-write-obstruction');
    fs.writeFileSync(obstruction, 'intentional isolated storage failure');
    config.set('BACKUP_LOCAL_DIR', obstruction);
    let failed = false;
    try { await backups.triggerForRestaurant(rid); } catch { failed = true; }
    check('An actual isolated backup storage failure is detected', failed);
    await app.get(PlatformNotificationsService).scan(await backups.health());
    const failureMail = await alerts.sendDue();
    await waitSends();
    check('Actual backup failure alert submitted through production SMTP', failureMail.sent === true);
    config.set('BACKUP_LOCAL_DIR', backupDir);
    // Scheduler was disabled at application bootstrap. Enable only health policy
    // evaluation now; no production scheduler or production DB is involved.
    config.set('JOBS_DISABLED', 'false');
    const payload = await backups.buildRestaurantSnapshot(rid, 'READINESS_EMAIL_TEST');
    for (const cadence of ['DAILY', 'WEEKLY', 'MONTHLY']) await backups.createBackup(rid, payload, { method: 'AUTOMATIC', cadence });
    await backups.verifyDueBackups();
    const row = (await backups.health(rid)).find(r => r.id === rid);
    check('Isolated backups recover and verify after storage is repaired', !!row?.protected && row.alerts.length === 0);
    const date = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    await prisma.runAsPlatform(tx => tx.platformSetting.upsert({ where: { key: 'backup-alerts.daily-state' }, create: { key: 'backup-alerts.daily-state', category: 'BACKUP', value: { date, issues: [rid] } }, update: { value: { date, issues: [rid] } } }));
    const recovered = await alerts.summary([row]);
    await waitSends();
    check('Actual recovery confirmation submitted through production SMTP', recovered.sent === true && recovered.recovered === 1);
    const before = sent.length;
    await alerts.summary([row]); await alerts.sendDue(); await waitSends();
    check('Repeated alert checks suppress duplicate messages', sent.length === before);
  } finally {
    await waitSends().catch(() => {});
    await app.close();
    fs.writeFileSync(path.join(root, 'docs/reports/production-readiness-2026-12-28/email-checks.json'), JSON.stringify({ checks, messages: sent, inboxVerification: 'BLOCKED pending recipient confirmation', note: 'Real SMTP; disposable local database; no production account changes. Codes were consumed from the sending test process, not retrieved from the inbox.' }, null, 2));
  }
  console.log(`PASS: ${checks.length} real-transport checks; ${sent.length} messages accepted by SMTP. Inbox receipt still needs confirmation.`);
}
main().catch(() => { console.error('FAIL: controlled real-email check; inspect sanitized evidence and private run log. No production data was changed.'); process.exitCode = 1; });
