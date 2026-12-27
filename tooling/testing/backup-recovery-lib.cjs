// Shared steps for the backup & recovery browser tests (isolated QA harness only; see backup-recovery-e2e.cjs).
process.env.JAMANVAAR_QA_REPORT_DIR ||= 'docs/reports/backup-recovery-qa-2026-12-27';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { Client } = require('pg');
const q = require('../qa/browser-audit-lib.cjs');
const { login } = require('../qa/browser-audit-terminal-login.cjs');
const API = 'http://localhost:4010/api/v1';
const A = q.state.restaurantA;
const results = [];

async function step(name, fn) {
  const t = Date.now();
  try {
    const note = await fn();
    results.push({ name, ok: true, note, ms: Date.now() - t });
    console.log(`PASS ${name}${note ? ` | ${note}` : ''}`);
    return true;
  } catch (e) {
    results.push({ name, ok: false, error: q.scrub(e.message).slice(0, 500), ms: Date.now() - t });
    console.log(`FAIL ${name} | ${q.scrub(e.message).slice(0, 400)}`);
    process.exitCode = 1;
    return false;
  }
}
async function call(method, route, token, body) {
  const r = await fetch(API + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function platformToken() {
  const l = await call('POST', '/platform-auth/login', null, { email: q.state.platformEmail, password: q.state.platformPassword });
  const mail = JSON.parse(fs.readFileSync(path.join(q.privateDir, 'private-mail.json')));
  const v = await call('POST', '/platform-auth/verify-otp', null, { otpToken: l.body?.otpToken, otp: mail[q.state.platformEmail]?.otp });
  if (!v.body?.accessToken) throw Error(`platform sign-in failed (${l.status}/${v.status})`);
  return v.body.accessToken;
}
// The disposable harness database, read with platform context because row-level security hides everything otherwise.
async function sql(text, args = []) {
  const c = new Client({ connectionString: q.state.databaseUrl.replace(/\?.*$/, '') });
  await c.connect();
  try {
    await c.query("select set_config('app.is_platform_context','true',false)");
    return (await c.query(text, args)).rows;
  } finally { await c.end(); }
}
/** One "computer": its own browser profile folder, so closing it and opening another is a different machine. */
async function computer(name, port, route = '/') {
  const dir = path.join(q.privateDir, `profile-bk-${name}-${Date.now()}`);
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, viewport: { width: 1440, height: 960 } });
  ctx.setDefaultTimeout(12000);
  const page = ctx.pages()[0] || (await ctx.newPage());
  const errors = [];
  page.on('pageerror', (e) => errors.push(q.scrub(e.message).slice(0, 200)));
  page._audit = { app: name, role: name };
  await page.goto(`http://localhost:${port}${route}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  return { ctx, page, dir, errors };
}
/** Power cut: kills the browser processes of this one profile. A normal close lets the app send its last changes first. */
function powerCut(pc) {
  const name = path.basename(pc.dir);
  if (!/^profile-bk-[a-z0-9]+-\d+$/.test(name)) throw Error('unexpected profile name');
  if (process.platform === 'win32') execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.Name -match 'chrom|headless' -and $_.CommandLine -like '*${name}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`]);
  else execFileSync('pkill', ['-9', '-f', name]);
}
async function activatePos(page, token) {
  const form = page.getByTestId('terminal-owner-signin');
  await form.waitFor({ timeout: 30000 });
  await form.getByLabel('Restaurant ID').fill(A.restaurantCode);
  await form.getByLabel('Owner or manager password').fill(q.state.ownerPassword);
  await form.getByRole('button', { name: 'Continue' }).click();
  await page.getByTestId('terminal-connecting-to').waitFor();
  const key = await call('POST', '/activation-keys', token, { restaurantId: A.id, branchId: q.state.branchA.id, allowedDeviceType: 'POS', expiresAt: new Date(Date.now() + 86400000).toISOString() });
  if (!key.body?.code) throw Error(`no activation key: ${key.status} ${JSON.stringify(key.body).slice(0, 200)}`);
  const redeemed = page.waitForResponse((r) => r.url().endsWith('/activation/redeem') && r.request().method() === 'POST');
  await page.getByPlaceholder('JMV-XXXX-XXXX-XXXX').fill(key.body.code);
  await page.getByRole('button', { name: /Activate/ }).click();
  const device = (await (await redeemed).json()).device;
  await page.waitForTimeout(3500);
  const go = page.getByRole('button', { name: /Continue|Start|Get started|Go to/i }).first();
  if (await go.isVisible().catch(() => false)) await go.click();
  await page.getByTestId('terminal-logout').waitFor({ timeout: 30000 });
  return device.id;
}
// The pad can unlock by itself on the last digit, so what counts is that it is gone, not that the button was clicked.
async function unlock(page, role = 'Cashier') {
  const pad = page.getByRole('button', { name: 'UNLOCK TERMINAL', exact: true });
  for (let i = 0; i < 3; i++) {
    await login(page, 'pos', role).catch(() => {});
    if (await pad.waitFor({ state: 'hidden', timeout: 8000 }).then(() => true, () => false)) return;
  }
  throw Error('the staff PIN did not unlock the POS');
}
module.exports = { powerCut, unlock, q, A, step, call, platformToken, sql, computer, activatePos, login, results, fs, path };
