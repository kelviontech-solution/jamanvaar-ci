// POS half of the CRM browser test: the guest card (C-08) appears when a synced customer is attached at the counter.
// Isolated QA harness only. Run after crm-inventory-browser-e2e.cjs (which registers "QA Guest ..." in Restaurant Admin).
process.env.JAMANVAAR_QA_REPORT_DIR ||= 'docs/reports/crm-inventory-browser-qa-2026-12-24';
const q = require('../qa/browser-audit-lib.cjs');
const { login } = require('../qa/browser-audit-terminal-login.cjs');
(async () => {
  const p = await q.open('pos');
  let ok = true;
  try {
    await login(p, 'pos', 'Cashier');
    await p.waitForTimeout(2500);
    // The POS may ask to start a shift right after sign-in (new in the 2026-12-24 POS audit fixes); dismiss it if so.
    const skip = p.getByRole('button', { name: 'Skip for now' });
    if (await skip.isVisible().catch(() => false)) await skip.click();
    const discard = p.getByRole('button', { name: 'Discard' });
    if (await discard.isEnabled().catch(() => false) && await discard.isVisible().catch(() => false)) await discard.click().catch(() => {});
    await p.waitForTimeout(800);
    await p.getByRole('button', { name: 'Takeaway' }).first().click();
    await p.waitForTimeout(1000);
    // Every entity type the shared sync loop pulls must be readable by POS: a 403 here once showed as SYNC ERROR.
    // (A SYNC ERROR badge from TF-21 -- a dead-lettered QR order push from an earlier session -- is a separate, known bug.)
    const forbidden = [];
    p.on('response', (r) => { if (r.url().includes('/api/v1/entity-sync/') && r.status() === 403) forbidden.push(new URL(r.url()).pathname); });
    await p.getByRole('button', { name: 'Sync now' }).first().click().catch(() => {});
    await p.waitForTimeout(8000);
    q.expect(forbidden).toEqual([]);
    console.log('PASS POS pulls every synced type without a 403');
    await p.getByRole('button', { name: /Attach Customer/ }).first().click();
    await p.getByPlaceholder('Search by 10-digit mobile number or customer name...').fill('QA Guest');
    await p.waitForTimeout(1200);
    await p.getByText(/QA Guest/).first().click();
    await p.waitForTimeout(1500);
    await p.getByTestId('pos-guest-card').waitFor({ state: 'visible', timeout: 8000 });
    const card = (await p.getByTestId('pos-guest-card').innerText()).replace(/\s+/g, ' ');
    console.log('guest card:', card);
    q.expect(card).toMatch(/QA Guest/);
    q.expect(card).toMatch(/pts/);
    console.log('PASS POS guest card shows the attached customer');
  } catch (e) {
    ok = false;
    console.log('FAIL POS guest card:', String(e.message).slice(0, 300));
  }
  await q.snap(p, 'pos-guest-card');
  await q.close();
  process.exitCode = ok ? 0 : 1;
})();
