// Browser check: a restaurant's subscription invoice shows only real seller details. ISOLATED QA harness only (see gst-settings-browser-e2e.cjs).
process.env.JAMANVAAR_QA_REPORT_DIR ||= 'docs/reports/gst-browser-qa-2026-12-24';
const { q, ensureAdminSession } = require('./crm-inventory-lib.cjs');
const INVENTED = /KELVIONTECH PRIVATE|24AAACK7890F1ZT|50200084920194|50200088991122|hdfcbank|Plot 42/i;
(async () => {
  const a = await q.open('admin');
  try {
    await ensureAdminSession(a);
    await a.goto('http://localhost:5176/restaurant-admin/subscription', { waitUntil: 'domcontentloaded' });
    await a.waitForTimeout(2000); await ensureAdminSession(a);
    await a.getByRole('button', { name: 'Billing & Invoices' }).click();
    await a.getByRole('button', { name: 'Invoice', exact: true }).first().click();
    const doc = a.locator('[data-print-doc="tenant-invoice"]'); await doc.waitFor();
    q.expect(await doc.innerText()).toContain('Kelviontech');
    q.expect(await a.locator('body').innerText()).not.toMatch(INVENTED);
    await q.snap(a, 'subscription-invoice');
    console.log('PASS invoice shows no invented company, GSTIN or bank details');
    await a.goto('http://localhost:5176/restaurant-admin/subscription'); await a.waitForTimeout(2000);
    await a.getByRole('button', { name: 'Billing & Invoices' }).click();
    const pay = a.getByRole('button', { name: 'Pay Now' }).first(); await pay.waitFor(); await pay.click();
    await a.getByText(/payment details are not set up yet/).waitFor();
    q.expect(await a.locator('body').innerText()).not.toMatch(INVENTED);
    await q.snap(a, 'subscription-pay');
    console.log('PASS pay window warns instead of showing a made-up account');
  } finally { await a._audit.ctx.close(); }
})().catch((e) => { console.error('FAIL', e.message.slice(0, 500)); process.exitCode = 1; });
