// Read-only production smoke test for the 2026-12-24 deploys (CRM & inventory f668acbb, terminal sign-in 5adfb3f3).
// Writes nothing: no sign-in succeeds, nothing is activated. Each terminal makes exactly one deliberately-wrong
// sign-in attempt (to prove wrong credentials are refused on the live server), well under the 20/min auth limit.
// Usage: node tooling/testing/live-smoke-2026-12-24.cjs
const { chromium } = require('playwright');
const BASE = process.env.LIVE_BASE || 'https://system.kelviontech.in';
const checks = [];
const ok = (name, pass, info = '') => { checks.push({ name, pass }); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${info ? ' -- ' + info : ''}`); };

async function deployedCode(page, path) {
  const scripts = new Set();
  page.on('response', (r) => { if (r.url().endsWith('.js') && r.url().startsWith(BASE)) scripts.add(r.url()); });
  return async () => {
    let source = '';
    for (const u of scripts) source += await (await fetch(u)).text().catch(() => '');
    const seen = new Set(scripts);
    for (const m of [...source.matchAll(/["'(]((?:\.\/|\/[a-z-]+\/)?assets\/[^"'()]+\.js)["')]/g)]) {
      const url = new URL(m[1], BASE + path).href;
      if (seen.has(url)) continue;
      seen.add(url);
      try { source += await (await fetch(url)).text(); } catch {}
    }
    return source;
  };
}

(async () => {
  const st = async (method, path, body) => (await fetch(BASE + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })).status;
  ok('API health', (await st('GET', '/api/v1/health')) === 200);
  const redeem = await st('POST', '/api/v1/activation/redeem', { code: 'JMV-TEST-NONE-0000', deviceType: 'POS' });
  ok('Activation with a made-up key is refused cleanly (not a server error)', redeem >= 400 && redeem < 500, `status ${redeem}`);
  for (const t of ['GOODS_RECEIPT', 'PURCHASE_RETURN', 'SUPPLIER_PAYMENT', 'CUSTOMER_CREDIT_PAYMENT']) {
    const s = await st('GET', `/api/v1/entity-sync/${t}`);
    ok(`Sync type ${t} needs a signed-in device`, s === 401 || s === 403, `status ${s}`);
  }
  const erase = await st('POST', '/api/v1/restaurant/qr/crm/customers/9876543210/erase');
  ok('DPDP erase route is live and needs the owner', erase === 401 || erase === 403, `status ${erase}`);
  const renew = await st('POST', '/api/v1/staff/session/renew', { sessionToken: 'x' });
  ok('Staff session renewal is live and needs a signed-in terminal (long shifts keep manager proof)', renew === 401 || renew === 403, `status ${renew}`);

  const browser = await chromium.launch();
  const terminals = [
    ['/pos/', 'POS', ['Log out of this restaurant', 'Enter activation key', 'pos-guest-card', 'LOYALTY_REDEMPTION', '72e5', 'staff/session/renew', 'tauri.localhost', 'Logged out on the terminal by the owner or manager']],
    ['/kds/', 'KDS', ['Log out of this restaurant', 'Enter activation key', '72e5', 'Logged out on the terminal by the owner or manager']],
    ['/captain/', 'Captain', ['Log out of this restaurant', 'Enter activation key', 'captain-guest-card', '72e5', 'staff/session/renew', 'Logged out on the terminal by the owner or manager']],
    ['/kiosk/', 'Kiosk', ['Enter activation key', 'Earning points for']]
  ];
  for (const [path, label, needles] of terminals) {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 120)));
    const code = await deployedCode(page, path);
    const res = await page.goto(BASE + path, { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(2500);
    const signIn = page.getByTestId('terminal-owner-signin');
    const shown = await signIn.waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
    ok(`${label}: a new terminal opens on the owner sign-in step (Restaurant ID + password)`, shown);
    ok(`${label}: the activation key is not asked before sign-in`, (await page.getByPlaceholder('JMV-XXXX-XXXX-XXXX').count()) === 0);
    if (shown) {
      await signIn.getByLabel('Restaurant ID').fill('JM0000000000');
      await signIn.getByLabel('Owner or manager password').fill('definitely-not-the-password');
      await signIn.getByRole('button', { name: 'Continue' }).click();
      const refused = await signIn.getByRole('alert').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const msg = refused ? (await signIn.getByRole('alert').innerText()).slice(0, 90) : '';
      ok(`${label}: wrong Restaurant ID / password is refused with a message`, refused && (await page.getByTestId('terminal-connecting-to').count()) === 0, msg);
    }
    const source = await code();
    ok(`${label}: setup screens no longer say "Super Admin Welcome Kit"`, !source.includes('Super Admin Welcome Kit') && !source.includes('our Super Admin team'));
    for (const n of needles) ok(`${label}: live code contains ${n === '72e5' ? 'the 2-hour idle lock (7200000 ms)' : `"${n}"`}`, n === '72e5' ? /72e5|7200000|2\s*\*\s*60\s*\*\s*60\s*\*\s*1e3/.test(source) : source.includes(n));
    ok(`${label}: loads with no page errors`, res.status() === 200 && errors.length === 0, errors[0] ?? '');
    await page.screenshot({ path: `docs/reports/crm-inventory-browser-qa-2026-12-24/evidence/live-${label.toLowerCase()}-first-screen.png` }).catch(() => {});
    await ctx.close();
  }

  const ctx = await browser.newContext();
  const admin = await ctx.newPage();
  const errors = [];
  admin.on('pageerror', (e) => errors.push(e.message));
  const code = await deployedCode(admin, '/restaurant-admin/');
  const res = await admin.goto(BASE + '/restaurant-admin/', { waitUntil: 'networkidle', timeout: 60000 });
  await admin.waitForTimeout(2000);
  ok('Restaurant Admin still has its own owner sign-in (unchanged)', (await admin.getByPlaceholder('Enter owner password').count()) === 1);
  const source = await code();
  for (const n of ['Actual vs theoretical usage', 'House Account', 'Add-ons and sizes', 'Create purchase orders', 'Supplier pack', 'Erase on request', 'How much GST do you charge?', 'Do your menu prices already include GST?'])
    ok(`Restaurant Admin live code contains "${n}"`, source.includes(n));
  ok('Restaurant Admin loads with no page errors', res.status() === 200 && errors.length === 0, errors[0] ?? '');
  await browser.close();
  const failed = checks.filter((c) => !c.pass).length;
  console.log(`\n${checks.length - failed}/${checks.length} live checks passed`);
  process.exitCode = failed ? 1 : 0;
})();
