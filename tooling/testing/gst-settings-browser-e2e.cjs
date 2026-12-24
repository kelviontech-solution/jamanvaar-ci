// Browser test for the GST & Tax page. ISOLATED QA harness only: needs the API (:4010, tooling/qa/browser-audit-server.cjs)
// and the admin Vite app (:5176, VITE_CLOUD_API_BASE_URL=http://localhost:4010) already running.
process.env.JAMANVAAR_QA_REPORT_DIR ||= 'docs/reports/gst-browser-qa-2026-12-24';
const { Client } = require('pg');
const { q, ensureAdminSession } = require('./crm-inventory-lib.cjs');
const ADMIN = 'http://localhost:5176/restaurant-admin';
async function step(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (e) { process.exitCode = 1; console.log(`FAIL ${name}: ${String(e.message).slice(0, 400)}`); }
}
async function cloudGroups() {
  const c = new Client({ connectionString: q.state.databaseUrl.replace(/\?.*$/, '') });
  await c.connect();
  try {
    await c.query("select set_config('app.is_platform_context','true',false)");
    const r = await c.query(`select payload from "SyncedEntity" where "restaurantId"=$1 and "entityType"='TAX_GROUP'`, [q.state.restaurantA.id]);
    return r.rows.map((x) => x.payload).filter((p) => p.deleted !== true); // a deleted group stays as a marker
  } finally { await c.end(); }
}
(async () => {
  const a = await q.open('admin');
  try {
    await ensureAdminSession(a);
    const go = async (path) => { await a.goto(`${ADMIN}/${path}`, { waitUntil: 'domcontentloaded' }); await a.waitForTimeout(2000); await ensureAdminSession(a); };
    await go('gst');
    await step('GST & Tax opens on its own page and in the sidebar', async () => {
      await a.getByRole('heading', { name: 'GST & Tax' }).waitFor();
      q.expect(await a.getByRole('button', { name: 'GST & Tax' }).count()).toBeGreaterThan(0);
    });
    await q.snap(a, 'gst-page-before');
    // The page only enables Save when something differs, so go through 18% first.
    const save = async (label) => {
      await a.getByRole('radio', { name: new RegExp(label) }).check();
      const b = a.getByRole('button', { name: 'Save GST', exact: true });
      if (await b.isVisible()) await b.click();
      await a.getByRole('button', { name: 'Saved', exact: true }).waitFor();
    };
    await step('Choosing 18% then 5% on top saves, and Rs 100 becomes Rs 105', async () => {
      await save('^18% GST'); await a.getByRole('radio', { name: /add GST on top/ }).check(); await save('^5% GST');
      q.expect(await a.getByTestId('gst-example').innerText()).toMatch(/2\.50[\s\S]*2\.50[\s\S]*105\.00/);
    });
    await q.snap(a, 'gst-page-saved');
    await step('One dish can take 18% and go back to normal', async () => {
      const d = a.locator('details').filter({ hasText: 'Dishes with a different GST rate' });
      if (!(await d.evaluate((e) => e.open))) await d.locator('summary').click();
      await d.getByLabel('Dish or category').selectOption({ index: (await d.getByLabel('Dish or category').locator('option').count()) - 1 });
      await d.getByLabel('GST rate for the dish').selectOption('18');
      await d.getByRole('button', { name: 'Add', exact: true }).click();
      await d.getByText(/different GST rate \(1\)/).waitFor();
      await q.snap(a, 'gst-page-exception');
      await d.getByRole('button', { name: /Use the normal rate/ }).first().click();
      await d.getByText(/different GST rate \(0\)/).waitFor();
    });
    await step('The cloud holds one default group: 2.5% + 2.5%, on top', async () => {
      await q.expect.poll(async () => (await cloudGroups()).map((g) => [g.cgstPercent, g.sgstPercent, g.isInclusive, !!g.isDefault]), { timeout: 20000 }).toEqual([[2.5, 2.5, false, true]]);
    });
    await step('The choice survives a reload', async () => { await go('gst'); await a.getByText(/Now: 5% GST, added on top/).waitFor(); });
    await step('Composition scheme: no tax, the legal wording is shown, it reaches the cloud, and 5% switches it off', async () => {
      await save('^Composition scheme');
      const example = await a.getByTestId('gst-example').innerText();
      q.expect(example).toMatch(/BILL OF SUPPLY[\s\S]*not eligible to collect tax on supplies/);
      q.expect(example).not.toMatch(/CGST/);
      await q.snap(a, 'gst-page-composition');
      await q.expect.poll(async () => (await cloudGroups()).map((g) => [g.igstPercent, !!g.isComposition]), { timeout: 20000 }).toEqual([[0, true]]);
      await go('gst'); await a.getByText(/Now: composition scheme/).waitFor();
      await save('^5% GST');
      await q.expect.poll(async () => (await cloudGroups()).map((g) => [g.igstPercent, !!g.isComposition]), { timeout: 20000 }).toEqual([[5, false]]);
      await go('gst');
    });
    await step('The dish form offers GST in plain words', async () => {
      await go('menu');
      await a.getByRole('button', { name: /Add (New )?(Item|Dish|Menu Item)/i }).first().click();
      const s = a.locator('#item-gst'); await s.waitFor();
      q.expect((await s.locator('option').allInnerTexts())).toEqual(['Same as restaurant (5%)', 'No GST (0%)', '18% GST', '40% GST']);
      await q.snap(a, 'gst-dish-form');
    });
    await step('Customisations no longer shows tax groups', async () => { await go('options'); await a.getByRole('heading', { name: 'Customisations', exact: true }).waitFor(); q.expect(await a.getByText('Tax groups').count()).toBe(0); });
    await step('The page fits a phone', async () => { await a.setViewportSize({ width: 390, height: 844 }); await go('gst'); await a.getByTestId('gst-example').waitFor({ timeout: 20000 }); await a.waitForTimeout(4000); const i = await q.snap(a, 'gst-page-phone'); q.expect(i.overflow).toBe(false); });
  } finally { await a._audit.ctx.close(); }
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
