// "Close the app and open it again" test for the installed terminals (Windows exe / Android APK), on the ISOLATED QA
// harness only (tooling/qa/browser-audit-runtime.cjs, API :4010, disposable database).
//
// The installed app runs its screens at http://tauri.localhost, a different site from the cloud API, so cookies set by
// the API are not stored or sent there. This test opens each terminal at http://tauri.localhost:<port> (Chromium resolves
// *.localhost to this PC) with the API on http://localhost:4010 -- the same cross-site situation -- in a browser profile
// kept on disk, and closes and relaunches the whole browser like closing and reopening the app. Expected, per the owner:
//   - owner ID + password and the activation key: only the first time;
//   - reopened within 2 hours: straight back in, no PIN;
//   - reopened after more than 2 hours: the staff PIN only (never the owner sign-in or a key).
// A control run on http://[::1]:5175 (cross-site too, but not the installed app) shows the old behaviour, which
// proves the cause: there the terminal still loses its sign-in when closed.
process.env.JAMANVAAR_QA_REPORT_DIR ||= 'docs/reports/terminal-reopen-qa-2026-12-25';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright');
const q = require('../qa/browser-audit-lib.cjs');
const { login } = require('../qa/browser-audit-terminal-login.cjs');
const API = 'http://localhost:4010';
const TERMINALS = [
  { type: 'POS', app: 'pos', port: 5175, role: 'Cashier' },
  { type: 'KDS', app: 'kds', port: 5179, role: 'Kitchen' },
  { type: 'CAPTAIN', app: 'captain', port: 5177, role: 'Captain' },
  { type: 'KIOSK', app: 'kiosk-user', port: 5174 }
];
const results = [];
async function step(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log(`PASS ${name}`); return true; }
  catch (e) { results.push({ name, ok: false, error: String(e.message).slice(0, 400) }); console.log(`FAIL ${name}: ${String(e.message).slice(0, 300)}`); return false; }
}
async function platformToken() {
  const login = await (await fetch(`${API}/api/v1/platform-auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: q.state.platformEmail, password: q.state.platformPassword }) })).json();
  if (!login.otpToken) throw Error('platform login gave no otpToken: ' + JSON.stringify(login).slice(0, 200));
  const mail = JSON.parse(fs.readFileSync(path.join(q.privateDir, 'private-mail.json')));
  const verified = await (await fetch(`${API}/api/v1/platform-auth/verify-otp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ otpToken: login.otpToken, otp: mail[q.state.platformEmail].otp }) })).json();
  if (!verified.accessToken) throw Error('OTP verification failed');
  return verified.accessToken;
}
async function newKey(token, deviceType) {
  const A = q.state.restaurantA;
  const branchId = q.state.branchA.id ?? q.state.branchA;
  const res = await fetch(`${API}/api/v1/activation-keys`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ restaurantId: A.id, branchId, allowedDeviceType: deviceType, expiresAt: new Date(Date.now() + 86400000).toISOString() }) });
  const body = await res.json();
  if (!body.code) throw Error(`key not issued (${res.status}): ${JSON.stringify(body).slice(0, 200)}`);
  return body.code;
}
const sessionKey = (app) => `jamanvaar:session:${app}:v1`;
const pinPadShown = async (p, t) => {
  if (t.app === 'pos') return p.getByRole('button', { name: 'UNLOCK TERMINAL', exact: true }).isVisible().catch(() => false);
  return p.getByPlaceholder('• • • •').isVisible().catch(() => false);
};

/** One "app": a browser profile on disk; open() is launching the app, close() is closing it. */
function appInstance(t, origin) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `jv-reopen-${t.app}-`));
  let ctx; let page; let seen;
  return {
    dir,
    async open() {
      ctx = await chromium.launchPersistentContext(dir, { headless: true, viewport: t.type === 'KIOSK' ? { width: 1080, height: 1600 } : { width: 1440, height: 900 } });
      page = ctx.pages()[0] ?? (await ctx.newPage());
      seen = { ok: 0, invalid: 0, errors: [] };
      page.on('pageerror', (e) => seen.errors.push(e.message));
      page.on('response', async (r) => {
        if (!r.url().startsWith(API) || !r.url().includes('/api/v1/')) return;
        if (/\/(devices\/me\/heartbeat|orders\/sync|entity-sync\/)/.test(r.url()) && r.ok()) seen.ok++;
        if (r.status() === 401 || r.status() === 403) {
          const body = await r.text().catch(() => '');
          if (/INVALID_DEVICE_CREDENTIAL|DEVICE_REVOKED|Device not activated/i.test(body)) seen.invalid++;
        }
      });
      await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(5000);
      return page;
    },
    get page() { return page; },
    get seen() { return seen; },
    async close() { await ctx.close(); },
    remove() { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a locked file stays in temp */ } }
  };
}

async function setUp(inst, t, token) {
  const p = inst.page;
  const form = p.getByTestId('terminal-owner-signin');
  await form.waitFor({ timeout: 30000 });
  await form.getByLabel('Restaurant ID').fill(q.state.restaurantA.restaurantCode);
  await form.getByLabel('Owner or manager password').fill(q.state.ownerPassword);
  await form.getByRole('button', { name: 'Continue' }).click();
  await p.getByTestId('terminal-connecting-to').waitFor({ timeout: 15000 });
  await p.getByPlaceholder('JMV-XXXX-XXXX-XXXX').fill(await newKey(token, t.type));
  await p.getByRole('button', { name: /Activate/ }).click();
  await p.waitForTimeout(5000);
  const cont = p.getByRole('button', { name: /Continue|Start|Get started|Go to/i }).first();
  if (await cont.isVisible().catch(() => false)) await cont.click();
  await p.waitForTimeout(2000);
  q.expect(await p.getByTestId('terminal-owner-signin').count()).toBe(0);
  q.expect(await p.getByPlaceholder('JMV-XXXX-XXXX-XXXX').count()).toBe(0);
}

/** Waits until the cloud has answered this terminal's own authenticated calls, and never refused it. */
async function cloudAccepts(inst) {
  await q.expect.poll(() => inst.seen.ok, { timeout: 45000, intervals: [1000] }).toBeGreaterThan(0);
  q.expect(inst.seen.invalid).toBe(0);
}

async function stillSetUp(inst) {
  const p = inst.page;
  q.expect(await p.getByTestId('terminal-owner-signin').count()).toBe(0);
  q.expect(await p.getByPlaceholder('JMV-XXXX-XXXX-XXXX').count()).toBe(0);
  q.expect(await p.getByText(/no longer valid, so it cannot sync/).count()).toBe(0);
}

async function terminalReopen(t, token) {
  const origin = `http://tauri.localhost:${t.port}`;
  const inst = appInstance(t, origin);
  const T = `${t.type} (installed app address)`;
  try {
    await inst.open();
    if (!(await step(`${T}: first start asks for the owner sign-in and a key, once`, () => setUp(inst, t, token)))) return;
    if (t.role) {
      await step(`${T}: staff unlock with their PIN`, async () => {
        await login(inst.page, t.app, t.role);
        await inst.page.waitForTimeout(1500);
        q.expect(await pinPadShown(inst.page, t)).toBe(false);
      });
    }
    await step(`${T}: the cloud accepts the new terminal`, () => cloudAccepts(inst));
    await q.snap(inst.page, `${t.app}-1-set-up`);
    await inst.close();

    for (const round of [1, 2]) {
      await inst.open();
      await step(`${T}: closed and reopened (${round}): no owner sign-in, no key${t.role ? ', no PIN (under 2 hours)' : ''}`, async () => {
        await stillSetUp(inst);
        if (t.role) q.expect(await pinPadShown(inst.page, t)).toBe(false);
      });
      await step(`${T}: closed and reopened (${round}): the cloud still accepts this terminal`, () => cloudAccepts(inst));
      await q.snap(inst.page, `${t.app}-2-reopened-${round}`);
      await inst.close();
    }

    if (t.role) {
      // Pretend the app was last used 2 hours and 1 minute ago, then close it.
      await inst.open();
      await inst.page.evaluate((key) => {
        const s = JSON.parse(localStorage.getItem(key));
        s.lastActiveAt = Date.now() - (2 * 60 + 1) * 60 * 1000;
        localStorage.setItem(key, JSON.stringify(s));
      }, sessionKey(t.app));
      await inst.close();
      await inst.open();
      await step(`${T}: reopened after more than 2 hours: only the staff PIN, no owner sign-in or key`, async () => {
        await stillSetUp(inst);
        q.expect(await pinPadShown(inst.page, t)).toBe(true);
      });
      await q.snap(inst.page, `${t.app}-3-after-2-hours`);
      await step(`${T}: the PIN unlocks it again`, async () => {
        await login(inst.page, t.app, t.role);
        await inst.page.waitForTimeout(1500);
        q.expect(await pinPadShown(inst.page, t)).toBe(false);
      });
      await inst.close();
    }
    await inst.open();
    await step(`${T}: no page errors after reopening`, async () => { q.expect(inst.seen.errors).toEqual([]); });
    await inst.close();
  } finally {
    inst.remove();
  }
}

/** Control: same cross-site situation, but not the installed app's address, so the browser rule (cookie) applies. */
async function controlRun(token) {
  const t = TERMINALS[0];
  const inst = appInstance(t, `http://[::1]:${t.port}`);
  try {
    await inst.open();
    if (!(await step('CONTROL POS at [::1] (another site, ordinary browser): sets up', () => setUp(inst, t, token)))) return;
    await inst.close();
    await inst.open();
    await step('CONTROL POS at [::1]: after closing, the cookie-only sign-in is lost (the bug the exe had)', async () => {
      await inst.page.getByTestId('terminal-owner-signin').waitFor({ timeout: 45000 });
    });
    await q.snap(inst.page, 'control-ipv6-reopened');
    await inst.close();
  } finally {
    inst.remove();
  }
}

(async () => {
  const token = await platformToken();
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  for (const t of TERMINALS) {
    if (only && !only.includes(t.type)) continue;
    await terminalReopen(t, token);
  }
  if (!only || only.includes('CONTROL')) await controlRun(token);
  await q.close();
  const failed = results.filter((r) => !r.ok);
  q.append('terminal-reopen-results.jsonl', { at: new Date().toISOString(), results });
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length ? 1 : 0;
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
