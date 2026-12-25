// Browser test for composition-scheme bills and serial bill numbers (LEGAL_COMPLIANCE_FIX_LIST B3, B4).
// ISOLATED QA harness only (node tooling/qa/browser-audit-runtime.cjs). Saves composition in Restaurant Admin, places a
// QR order as a guest, accepts and settles it on the POS, checks both bills, then puts the restaurant back on 5% GST.
process.env.JAMANVAAR_QA_REPORT_DIR ||= 'docs/reports/gst-browser-qa-2026-12-24';
const { Client } = require('pg');
const { q, ensureAdminSession } = require('./crm-inventory-lib.cjs');
const { login } = require('../qa/browser-audit-terminal-login.cjs');
const ADMIN = 'http://localhost:5176/restaurant-admin';
const DISH = process.env.GP_DISH || 'QA Pizza 01';
const WORDING = /Composition taxable person, not eligible to collect tax on supplies/;
async function step(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); return true; }
  catch (e) { process.exitCode = 1; console.log(`FAIL ${name}: ${String(e.message).slice(0, 500)}`); return false; }
}
async function cloudGroups() {
  const c = new Client({ connectionString: q.state.databaseUrl.replace(/\?.*$/, '') });
  await c.connect();
  try {
    await c.query("select set_config('app.is_platform_context','true',false)");
    const r = await c.query(`select payload from "SyncedEntity" where "restaurantId"=$1 and "entityType"='TAX_GROUP'`, [q.state.restaurantA.id]);
    return r.rows.map((x) => x.payload).filter((p) => p.deleted !== true);
  } finally { await c.end(); }
}
async function setGst(a, label) {
  await a.goto(`${ADMIN}/gst`, { waitUntil: 'domcontentloaded' }); await a.waitForTimeout(2000); await ensureAdminSession(a);
  await a.getByRole('heading', { name: 'GST & Tax' }).waitFor({ timeout: 20000 });
  await a.getByRole('radio', { name: new RegExp(label) }).check();
  const b = a.getByRole('button', { name: 'Save GST', exact: true });
  if (await b.isVisible()) await b.click();
  await a.getByRole('button', { name: 'Saved', exact: true }).waitFor();
}
(async () => {
  const a = await q.open('admin');
  let order; let tokenShown;
  try {
    await ensureAdminSession(a);
    const composed = await step('Composition scheme is saved and reaches the cloud', async () => {
      await setGst(a, '^Composition scheme');
      await q.expect.poll(async () => (await cloudGroups()).map((g) => [g.igstPercent, !!g.isComposition]), { timeout: 20000 }).toEqual([[0, true]]);
    });
    if (!composed) return;

    // Guest places a pay-at-counter QR order.
    const g = await q.open('qr', 'gst-bill-guest-' + Date.now(), { width: 390, height: 844 });
    await step('Guest places a QR order', async () => {
      await g.goto(q.state.gpQr.url);
      await g.getByRole('button', { name: `Add ${DISH}`, exact: true }).click({ timeout: 20000 });
      await g.getByRole('button', { name: /View Cart/ }).click();
      await g.getByRole('button', { name: 'Checkout', exact: true }).click({ timeout: 15000 });
      const counter = g.getByRole('button', { name: 'Pay at counter', exact: true });
      if (await counter.isVisible({ timeout: 5000 }).catch(() => false)) await counter.click();
      const placed = g.waitForResponse((r) => /\/public\/qr\/[^/]+\/orders$/.test(r.url()) && r.request().method() === 'POST', { timeout: 30000 });
      await g.getByRole('button', { name: /^Place order/ }).click({ timeout: 15000 });
      const r = await placed; q.expect([200, 201]).toContain(r.status());
      order = await r.json();
      console.log('placed:', JSON.stringify({ orderNumber: order.orderNumber, billNumber: order.billNumber, compositionScheme: order.compositionScheme, total: order.total }));
    });
    if (!order) return;
    await step('Guest and staff see the short QR-n; the Bill No is separate, serial-style and at most 16 characters', async () => {
      q.expect(order.orderNumber).toMatch(/^QR-\d+$/);
      q.expect(order.billNumber).toMatch(/^[A-Z0-9]{1,6}-[0-9][0-9A-Z]{2}-Q\d+$/);
      q.expect(order.billNumber.length).toBeLessThanOrEqual(16);
      tokenShown = order.orderNumber;
      await g.getByText(tokenShown).first().waitFor({ timeout: 15000 });
    });
    await step('Guest bill says "Bill of Supply" with the wording, shows the Bill No, and has no CGST/SGST rows', async () => {
      const bill = g.locator('section.guest-bill');
      await bill.waitFor({ timeout: 20000 });
      const sum = bill.getByText('View itemised bill');
      await sum.click();
      const text = (await bill.innerText()).replace(/\s+/g, ' ');
      console.log('guest bill:', text.slice(0, 600));
      q.expect(text).toMatch(/BILL OF SUPPLY/); q.expect(text).toMatch(WORDING);
      q.expect(text).toContain(order.billNumber);
      q.expect(text).not.toMatch(/CGST|SGST/);
    });
    await q.snap(g, 'gst-bill-guest-composition');
    await step('Guest bill PDF downloads', async () => {
      const [dl] = await Promise.all([g.waitForEvent('download', { timeout: 30000 }), g.getByRole('button', { name: 'Download bill PDF' }).click()]);
      q.expect((await dl.path()) ? true : false).toBe(true);
    });

    // Cashier accepts and settles it on the POS; the on-screen receipt must be a Bill of Supply too.
    const p = await q.open('pos'); await login(p, 'pos', 'Cashier');
    // Cash settlement needs an open cashier shift: start one with a Rs 0 float when the POS asks.
    const startShift = p.getByRole('button', { name: /START SHIFT/i });
    if (await startShift.waitFor({ timeout: 10000 }).then(() => true, () => false)) { await startShift.click(); await p.waitForTimeout(1500); }
    await p.getByRole('button', { name: 'Sync now' }).first().click().catch(() => {});
    await p.waitForTimeout(5000);
    await step('POS QR inbox shows the order as the short QR-n and accepts it', async () => {
      const nav = p.getByRole('button', { name: /^(Orders|Live Orders)/i }).first();
      if (await nav.isVisible().catch(() => false)) await nav.click();
      const inbox = p.getByTestId('qr-inbox');
      await inbox.waitFor({ timeout: 20000 });
      const row = inbox.locator('div').filter({ hasText: tokenShown }).filter({ has: p.getByRole('button', { name: 'Accept', exact: true }) }).last();
      await row.waitFor({ timeout: 20000 });
      await row.getByRole('button', { name: 'Accept', exact: true }).click();
      // On screen only: the cloud copy stays NEW because of the known, separate bug TF-21 (QR order updates are refused).
      const card = p.getByText(`Token #${tokenShown}`, { exact: true }).first().locator('xpath=ancestor::div[.//button[contains(.,"Settle")]][1]');
      await q.expect(card).toContainText('PREPARING', { timeout: 20000 });
      await q.expect(card).toContainText(`#${order.billNumber}`);
    });
    await q.snap(p, 'gst-bill-pos-accepted');
    await step('POS receipt after settling is a Bill of Supply with the wording and no CGST/SGST rows', async () => {
      const live = p.getByRole('button', { name: /Live Orders/ }).first();
      if (await live.isVisible().catch(() => false)) await live.click();
      await p.waitForTimeout(1500);
      const card = p.getByText(`Token #${tokenShown}`, { exact: true }).first().locator('xpath=ancestor::div[.//button[contains(.,"Settle")]][1]');
      await card.getByRole('button', { name: 'Settle', exact: true }).click({ timeout: 20000 });
      const pay = p.getByRole('dialog', { name: 'Payment and settlement' });
      await pay.waitFor({ timeout: 15000 }); await p.waitForTimeout(1500); await q.snap(p, 'gst-bill-pos-payment');
      // Cash needs an open cashier shift (the POS says so); UPI does not, and the receipt is the same.
      await pay.getByText('UPI / QR', { exact: true }).first().click();
      await pay.getByRole('button', { name: /Confirm UPI received/ }).first().click({ timeout: 10000 });
      await pay.getByLabel('Bank or terminal payment reference').fill('QA-UPI-' + Date.now());
      await pay.getByRole('button', { name: 'Confirm and settle payment' }).click({ timeout: 15000 });
      const modal = p.locator('#thermal-receipt, [data-testid="thermal-receipt"]').first();
      const area = (await modal.count()) ? modal : p.locator('body');
      await p.getByText('BILL OF SUPPLY').first().waitFor({ timeout: 5000 });
      const text = (await area.innerText()).replace(/\s+/g, ' ');
      const receipt = text.slice(Math.max(0, text.indexOf('BILL OF SUPPLY') - 300));
      console.log('pos receipt:', receipt.slice(0, 700));
      q.expect(receipt).toMatch(WORDING);
      q.expect(receipt).not.toMatch(/CGST|SGST/);
      await q.snap(p, 'gst-bill-pos-receipt');
    });
  } finally {
    await step('The restaurant is back on 5% GST', async () => {
      await setGst(a, '^5% GST');
      await q.expect.poll(async () => (await cloudGroups()).map((g) => [g.cgstPercent, g.sgstPercent, g.igstPercent, !!g.isComposition, !!g.isDefault]), { timeout: 20000 }).toEqual([[2.5, 2.5, 5, false, true]]);
    });
    await q.close();
  }
})().catch(async (e) => { console.error(e.message); process.exitCode = 1; await q.close().catch(() => {}); });
