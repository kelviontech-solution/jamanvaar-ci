// Browser end-to-end test for the terminal sign-in redesign (2026-12-24), on the ISOLATED QA harness only
// (tooling/qa/browser-audit-runtime.cjs, API :4010, disposable database). Uses a brand-new browser profile per terminal,
// so each starts as a never-activated device, exactly like a new counter PC or tablet.
// Covers: owner sign-in first -> restaurant name shown -> Log out goes back -> a key from another restaurant is refused
// -> the right key activates -> the PIN screen names the restaurant -> Log out needs that restaurant's owner -> released.
process.env.JAMANVAAR_QA_REPORT_DIR ||= 'docs/reports/crm-inventory-browser-qa-2026-12-24';
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const q = require('../qa/browser-audit-lib.cjs');
const API = 'http://localhost:4010';
const APPS = { POS: 5175, KDS: 5179, CAPTAIN: 5177 };
const results = [];
async function step(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log(`PASS ${name}`); }
  catch (e) { results.push({ name, ok: false, error: String(e.message).slice(0, 400) }); console.log(`FAIL ${name}: ${String(e.message).slice(0, 300)}`); }
}
async function platformToken() {
  const login = await (await fetch(`${API}/api/v1/platform-auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: q.state.platformEmail, password: q.state.platformPassword }) })).json();
  if (!login.otpToken) throw Error('platform login gave no otpToken: ' + JSON.stringify(login).slice(0, 200));
  const mail = JSON.parse(fs.readFileSync(path.join(q.privateDir, 'private-mail.json')));
  const verified = await (await fetch(`${API}/api/v1/platform-auth/verify-otp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ otpToken: login.otpToken, otp: mail[q.state.platformEmail].otp }) })).json();
  if (!verified.accessToken) throw Error('OTP verification failed');
  return verified.accessToken;
}
async function newKey(token, restaurantId, deviceType, branchId) {
  const res = await fetch(`${API}/api/v1/activation-keys`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ restaurantId, ...(branchId ? { branchId } : {}), allowedDeviceType: deviceType, expiresAt: new Date(Date.now() + 86400000).toISOString() }) });
  const body = await res.json();
  if (!body.code) throw Error(`key not issued (${res.status}): ${JSON.stringify(body).slice(0, 200)}`);
  return body.code;
}
const A = () => q.state.restaurantA;
const code = () => A().restaurantCode;

async function signIn(p, password = q.state.ownerPassword) {
  const form = p.getByTestId('terminal-owner-signin');
  await form.getByLabel('Restaurant ID').fill(code());
  await form.getByLabel('Owner or manager password').fill(password);
  await form.getByRole('button', { name: 'Continue' }).click();
}

async function terminalFlow(browser, deviceType, token) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  let p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`http://localhost:${APPS[deviceType]}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForTimeout(3000);

  await step(`${deviceType}: a new terminal asks for the owner's Restaurant ID and password first`, async () => {
    await p.getByTestId('terminal-owner-signin').waitFor({ timeout: 20000 });
    await q.snap(p, `${deviceType.toLowerCase()}-setup-step1`);
    q.expect(await p.getByPlaceholder('JMV-XXXX-XXXX-XXXX').count()).toBe(0);
  });
  await step(`${deviceType}: a wrong password is refused with a clear message`, async () => {
    await signIn(p, 'not-the-password');
    await p.getByRole('alert').first().waitFor({ timeout: 10000 });
    q.expect(await p.getByTestId('terminal-connecting-to').count()).toBe(0);
  });
  await step(`${deviceType}: the right owner sees which restaurant the terminal is joining`, async () => {
    await signIn(p);
    await p.getByTestId('terminal-connecting-to').waitFor({ timeout: 10000 });
    q.expect(await p.getByTestId('terminal-restaurant-name').innerText()).toContain(A().name);
  await q.snap(p, `${deviceType.toLowerCase()}-setup-step2`);
  });
  await step(`${deviceType}: Log out goes back to the sign-in step`, async () => {
    await p.getByRole('button', { name: 'Log out' }).click();
    await p.getByTestId('terminal-owner-signin').waitFor({ timeout: 5000 });
  });
  await step(`${deviceType}: a key from another restaurant is refused`, async () => {
    await signIn(p);
    await p.getByTestId('terminal-connecting-to').waitFor({ timeout: 10000 });
    const otherKey = await newKey(token, q.state.restaurantB.id, deviceType, q.state.branchB.id ?? q.state.branchB);
    await p.getByPlaceholder('JMV-XXXX-XXXX-XXXX').fill(otherKey);
    await p.getByRole('button', { name: /Activate/ }).click();
    await p.getByText(/belongs to a different restaurant/).first().waitFor({ timeout: 10000 });
  });
  await step(`${deviceType}: this restaurant's key activates it and the PIN screen names the restaurant`, async () => {
    await p.getByPlaceholder('JMV-XXXX-XXXX-XXXX').fill(await newKey(token, A().id, deviceType, q.state.branchA.id ?? q.state.branchA));
    await p.getByRole('button', { name: /Activate/ }).click();
    const cont = p.getByRole('button', { name: /Continue|Start|Get started|Go to/i }).first();
    await p.waitForTimeout(4000);
    if (await cont.isVisible().catch(() => false)) await cont.click();
    await p.getByTestId('terminal-logout').waitFor({ timeout: 30000 });
    q.expect(await p.locator('body').innerText()).toContain(A().name);
  });
  await q.snap(p, `${deviceType.toLowerCase()}-pin-screen-with-logout`);
  await step(`${deviceType}: after a reload (and a closed browser tab) it is still connected: PIN pad, no setup screen`, async () => {
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(4000);
    await p.getByTestId('terminal-logout').waitFor({ timeout: 30000 });
    q.expect(await p.getByTestId('terminal-owner-signin').count()).toBe(0);
    const p2 = await ctx.newPage();
    await p.close();
    await p2.goto(`http://localhost:${APPS[deviceType]}/`, { waitUntil: 'domcontentloaded' });
    await p2.waitForTimeout(4000);
    await p2.getByTestId('terminal-logout').waitFor({ timeout: 30000 });
    p = p2;
    p.on('pageerror', (e) => errors.push(e.message));
  });
  await step(`${deviceType}: Log out on the PIN screen refuses a wrong password, then releases with the owner's`, async () => {
    await p.getByTestId('terminal-logout').click();
    const dlg = p.getByRole('dialog', { name: 'Log out of this restaurant' });
    await dlg.getByLabel('Restaurant ID').fill(code());
    await dlg.getByLabel('Owner or manager password').fill('wrong-password');
    await dlg.getByRole('button', { name: 'Log out', exact: true }).click();
    await dlg.getByRole('alert').waitFor({ timeout: 10000 });
    await dlg.getByLabel('Owner or manager password').fill(q.state.ownerPassword);
    await dlg.getByRole('button', { name: 'Log out', exact: true }).click();
    await p.getByTestId('terminal-owner-signin').waitFor({ timeout: 30000 });
  });
  await step(`${deviceType}: no page errors during the whole flow`, async () => { q.expect(errors).toEqual([]); });
  await ctx.close();
}

(async () => {
  const token = await platformToken();
  const browser = await chromium.launch();
  // The API allows 20 public sign-in/activation calls per minute per IP; this test makes ~8 per terminal on purpose
  // (wrong passwords, wrong keys), so it pauses between terminals. Real setup is 2 calls per terminal.
  for (const t of ['POS', 'KDS', 'CAPTAIN']) { await terminalFlow(browser, t, token); await new Promise((r) => setTimeout(r, 61_000)); }
  // Kiosk: same first step (owner sign-in, restaurant named, Log out back), its key form follows.
  const kctx = await browser.newContext({ viewport: { width: 1080, height: 1920 } });
  const k = await kctx.newPage();
  await k.goto('http://localhost:5174/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await k.waitForTimeout(4000);
  await step('KIOSK: setup asks for the owner sign-in first, then names the restaurant with a Log out', async () => {
    await k.getByTestId('terminal-owner-signin').waitFor({ timeout: 20000 });
    await q.snap(k, 'kiosk-setup-step1');
    await signIn(k);
    await k.getByTestId('terminal-connecting-to').waitFor({ timeout: 10000 });
    q.expect(await k.getByTestId('terminal-restaurant-name').innerText()).toContain(A().name);
    q.expect(await k.getByPlaceholder('JMV-XXXX-XXXX-XXXX').isVisible()).toBe(true);
    await q.snap(k, 'kiosk-setup-step2');
    await k.getByRole('button', { name: 'Log out' }).click();
    await k.getByTestId('terminal-owner-signin').waitFor({ timeout: 5000 });
  });
  await kctx.close();
  await browser.close();
  await q.close();
  const failed = results.filter((r) => !r.ok);
  q.append('terminal-signin-results.jsonl', { at: new Date().toISOString(), results });
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length ? 1 : 0;
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
