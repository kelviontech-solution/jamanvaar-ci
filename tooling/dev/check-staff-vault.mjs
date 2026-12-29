// Isolated, synthetic browser fixture. Never connects to the deployed app.
import { chromium } from 'playwright';
import { build } from 'esbuild';
import assert from 'node:assert/strict';

const bundle = await build({ stdin: { contents: "export * from './packages/sync/src/staff_session.ts'; export * from './packages/sync/src/kiosk_vault.ts';", resolveDir: process.cwd() }, bundle: true,
  format: 'iife', globalName: 'fixture', write: false });
const browser = await chromium.launch(process.env.JV_BROWSER ? { channel: process.env.JV_BROWSER } : {});
try {
  const page = await browser.newPage();
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<html><title>Staff storage test</title><script>' + bundle.outputFiles[0].text + '</script></html>' }));
  page.on('pageerror', error => console.error(error.message));
  await page.goto('http://localhost/fixture');
  await page.evaluate(async () => {
    const staff = fixture.StaffSession;
    localStorage.setItem('jamanvaar_pos_restaurant_id', 'fixture');
    localStorage.setItem('jamanvaar:session:pos:v1', JSON.stringify({
      userId: 'employee', restaurantId: 'fixture', appType: 'pos', lastActiveAt: Date.now()
    }));
    await staff.initialize('pos', 'fixture');
    await staff.signIn('fixture', async () => Response.json({ staffId: 'employee', roleId: 'role-manager',
      staffName: 'Test', sessionToken: 'synthetic-example', expiresAt: new Date(Date.now() + 600000).toISOString() }));
  });
  assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes('synthetic-example')), false);
  async function restored(app) {
    await page.reload();
    return page.evaluate(async app => {
      await fixture.StaffSession.initialize(app, 'fixture');
      return fixture.StaffSession.staffId() ?? null;
    }, app);
  }
  assert.equal(await restored('captain'), null);
  assert.equal(await restored('pos'), 'employee');
  await page.evaluate(() => fixture.StaffSession.clear());
  assert.equal(await restored('pos'), null);
  console.log('PASS: Web Storage privacy, app separation, encrypted restart and logout');
  await page.evaluate(async () => {
    await fixture.checkKioskStorage();
    localStorage.setItem('legacy', 'synthetic-device');
    const record = new fixture.KioskVault('legacy');
    await record.open('restaurant', 'kiosk');
    if (record.get() !== 'synthetic-device') throw Error('Migration failed');
    await record.set('synthetic-replacement');
  });
  await page.reload();
  assert.equal(await page.evaluate(async () => {
    const record = new fixture.KioskVault('legacy');
    await record.open('restaurant', 'other');
    if (record.get()) return false;
    await record.open('restaurant', 'kiosk');
    if (record.get() !== 'synthetic-replacement') return false;
    if (JSON.stringify(localStorage).includes('synthetic-')) return false;
    record.clear();
    await record.open('restaurant', 'kiosk');
    return record.get() === null;
  }), true);
  console.log('PASS: kiosk migration, replacement, device separation, restart and reset');
} finally { await browser.close(); }
