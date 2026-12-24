// Browser end-to-end test for the CRM & inventory work of 2026-12-24 (docs/reports/CRM_INVENTORY_IMPLEMENTATION_STATUS.md).
// Drives the real Restaurant Admin UI in Chromium against the ISOLATED QA harness only (tooling/qa/browser-audit-runtime.cjs,
// API :4010 on a disposable database), then checks the cloud database to prove each record actually synced.
// Usage: JAMANVAAR_QA_REPORT_DIR=docs/reports/crm-inventory-browser-qa-2026-12-24 node tooling/testing/crm-inventory-browser-e2e.cjs
process.env.JAMANVAAR_QA_REPORT_DIR ||= 'docs/reports/crm-inventory-browser-qa-2026-12-24';
const { Client } = require('pg');
const { q, ensureAdminSession } = require('./crm-inventory-lib.cjs');
const ADMIN = 'http://localhost:5176/restaurant-admin';
const stamp = Date.now().toString(36).slice(-5).toUpperCase();
const RICE = `QA Rice ${stamp}`, MIX = `QA Rice Mix ${stamp}`, SUP = `QA Grains ${stamp}`;
const results = [];
async function step(name, fn) {
  const started = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - started }); console.log(`PASS ${name}`); }
  catch (e) { results.push({ name, ok: false, error: String(e.message).slice(0, 400) }); console.log(`FAIL ${name}: ${String(e.message).slice(0, 300)}`); }
}
const toastText = async (a) => (await a.locator('body').innerText()).replace(/\s+/g, ' ');
/** Waits for a toast/message matching `pattern` (toasts are brief, so a one-off read after a fixed delay is flaky). */
const seeText = async (a, pattern) => { await a.getByText(pattern).first().waitFor({ state: 'visible', timeout: 8000 }); return (await a.getByText(pattern).first().innerText()).replace(/,/g, ''); };
async function go(a, path) { await a.goto(`${ADMIN}/${path}`, { waitUntil: 'domcontentloaded' }); await a.waitForTimeout(2500); await ensureAdminSession(a); }
async function tab(a, label) { await a.getByRole('tab', { name: label }).click(); await a.waitForTimeout(800); }
async function createItem(a, name, extra = {}) {
  await go(a, 'inventory');
  await a.getByRole('button', { name: /Add Stock Item/ }).first().click();
  const dlg = a.getByRole('dialog');
  await dlg.getByPlaceholder('e.g. Fresh Malai Paneer').fill(name);
  await dlg.locator('input[type=number]').first().fill('0');
  if (extra.pack) { await dlg.getByLabel('Pack unit name').fill(extra.pack[0]); await dlg.getByLabel('Stock units per pack').fill(String(extra.pack[1])); }
  if (extra.par) await dlg.getByLabel('Par level').fill(String(extra.par));
  await dlg.getByRole('button', { name: 'Create Inventory Item' }).click();
  await a.waitForTimeout(1200);
  q.expect(await a.getByText(name).first().isVisible()).toBe(true);
}

async function main() {
  const a = await q.open('admin');
  await ensureAdminSession(a);

  await step('Create a stock item with a supplier pack (25 kg bag) and a par level', () => createItem(a, RICE, { pack: ['bag', 25], par: 100 }));
  await step('Create a second item to be made in-house', () => createItem(a, MIX));

  await step('Add a supplier with a delivery lead time', async () => {
    await go(a, 'purchasing'); await tab(a, 'Suppliers');
    await a.getByLabel('Supplier name').fill(SUP);
    await a.getByLabel('Delivery lead time').fill('2');
    await a.getByRole('button', { name: 'Add supplier' }).click();
    await a.waitForTimeout(800);
    q.expect(await a.getByText(SUP).first().isVisible()).toBe(true);
  });

  await step('Receive 2 bags at ₹1250/bag + 5% GST + ₹100 charges: total ₹2,725', async () => {
    await tab(a, 'Receive goods');
    const supplierSelect = a.locator('select').filter({ has: a.locator('option', { hasText: SUP }) }).first();
    await supplierSelect.selectOption({ label: SUP });
    const itemSelect = a.locator('select').filter({ has: a.locator('option', { hasText: RICE }) }).first();
    const riceOption = await itemSelect.locator('option', { hasText: RICE }).first().getAttribute('value');
    await itemSelect.selectOption(riceOption);
    await a.getByLabel('Enter in bag').check();
    const line = a.locator('div.grid').filter({ has: a.getByLabel('GST percent') }).first();
    await line.locator('input[type=number]').nth(0).fill('2');
    await line.locator('input[type=number]').nth(1).fill('1250');
    await a.getByLabel('GST percent').first().fill('5');
    await a.getByLabel('Delivery charges').fill('100');
    const totalText = await a.getByTestId('grn-total').innerText();
    q.expect(totalText.replace(/,/g, '')).toContain('GST ₹125');
    q.expect(totalText.replace(/,/g, '')).toContain('Total ₹2725');
    await a.getByRole('button', { name: 'Book delivery' }).click();
    await seeText(a, /GRN-\d+ booked/);
  });

  await step('Return 5 kg (damaged) against that delivery: valued at landed cost ₹54.50/kg = ₹272.50', async () => {
    const row = a.locator('tr').filter({ hasText: SUP }).first();
    await row.getByRole('button', { name: 'Return items' }).click();
    const form = a.getByTestId('return-form');
    await form.getByLabel(`Return quantity for ${RICE}`).fill('5');
    await form.getByLabel('Return reason').fill('damaged bags');
    await form.getByRole('button', { name: 'Record return' }).click();
    const t = await seeText(a, /RTN-\d+:/);
    q.expect(t).toMatch(/27[23]/);
  });

  await step('Supplier account shows ₹2,452.50 owed; a ₹452.50 UPI payment leaves ₹2,000', async () => {
    await tab(a, 'Suppliers');
    await a.locator('li').filter({ hasText: SUP }).getByRole('button', { name: /Owe/ }).click();
    const ledger = a.getByTestId('supplier-ledger');
    q.expect((await ledger.getByTestId('supplier-outstanding').innerText()).replace(/,/g, '')).toMatch(/245[23]/);
    await ledger.getByLabel('Payment amount').fill('452.50');
    await ledger.getByLabel('Payment reference').fill('UTR-QA-1');
    await ledger.getByRole('button', { name: 'Record payment' }).click();
    await a.waitForTimeout(800);
    q.expect((await a.getByTestId('supplier-outstanding').innerText()).replace(/,/g, '')).toMatch(/2000/);
  });

  await step('Production: set up the mix (one batch of 10 kg uses 5 kg rice) and book a batch', async () => {
    await tab(a, 'Production');
    const setup = a.getByLabel('Item to set up');
    const mixValue = await setup.locator('option', { hasText: MIX }).first().getAttribute('value');
    await setup.selectOption(mixValue);
    await a.getByLabel('Batch yield').fill('10');
    await a.getByRole('button', { name: 'Add ingredient' }).click();
    const ing = a.getByLabel('Ingredient 1', { exact: true });
    await ing.selectOption(await ing.locator('option', { hasText: RICE }).first().getAttribute('value'));
    await a.getByLabel('Ingredient 1 quantity').fill('5');
    await a.getByRole('button', { name: 'Save', exact: true }).click();
    await a.waitForTimeout(800);
    const run = a.getByLabel('Prepared item');
    await run.selectOption(await run.locator('option', { hasText: MIX }).first().getAttribute('value'));
    await a.getByLabel('Quantity made').fill('10');
    await a.getByRole('button', { name: 'Book production' }).click();
    await seeText(a, /Booked: ingredients worth/);
  });

  await step('Costing & reports shows the actual-vs-theoretical table', async () => {
    await tab(a, 'Costing & reports');
    q.expect(await a.getByTestId('avt-report').isVisible()).toBe(true);
    q.expect(await a.getByTestId('avt-report').innerText()).toContain(RICE);
  });

  await step('Reports: food cost, purchase-vs-consumption and loyalty tiles each open their own report', async () => {
    await go(a, 'reports');
    for (const [category, tile, heading] of [['Inventory', 'Menu Food Cost %', 'Food cost and gross margin of what was sold'], ['Inventory', 'Purchase vs Consumption', 'Purchases against what was used'], ['Customers', 'Loyalty Points', 'Loyalty points given, spent and still owed'], ['Customers', 'Customer Lifetime Value (LTV)', 'Customer lifetime value']]) {
      await a.getByRole('button', { name: category, exact: true }).first().click();
      await a.waitForTimeout(600);
      await a.getByText(tile, { exact: true }).first().click();
      await a.waitForTimeout(900);
      q.expect(await a.getByText(heading, { exact: true }).first().isVisible()).toBe(true);
    }
  });

  await step('Loyalty rules: set points to expire after 12 months and a manager limit of 500 points', async () => {
    await go(a, 'customers');
    await a.getByRole('button', { name: /Loyalty Program/ }).first().click();
    const rules = a.getByTestId('loyalty-rules');
    await rules.getByLabel('Points expire after months').fill('12');
    await rules.getByLabel('Approval above points').fill('500');
    await rules.getByRole('button', { name: 'Save rules' }).click();
    await a.waitForTimeout(800);
    q.expect(await toastText(a)).toContain('Saved loyalty rules');
    await a.keyboard.press('Escape');
  });

  let customerPhone = null;
  await step('Customer profile shows House Account and Privacy; a credit limit saves', async () => {
    await go(a, 'customers');
    const phone = `98${String(Date.now()).slice(-8)}`;
    await a.getByRole('button', { name: /Register New Customer/ }).first().click();
    await a.getByPlaceholder('e.g. Ramesh Patel').fill(`QA Guest ${stamp}`);
    await a.getByPlaceholder('e.g. 9876543210').fill(phone);
    await a.getByRole('dialog').locator('button[type=submit]').click();
    await a.waitForTimeout(1200);
    await a.getByText(`QA Guest ${stamp}`).first().click();
    await a.waitForTimeout(1000);
    q.expect(await a.getByTestId('house-account').isVisible()).toBe(true);
    q.expect(await a.getByTestId('customer-privacy').isVisible()).toBe(true);
    await a.getByTestId('house-account').getByLabel('Credit limit').fill('5000');
    await a.getByTestId('house-account').getByRole('button', { name: 'Save limit' }).click();
    await a.waitForTimeout(400);
    await q.snap(a, 'crm-after-save-limit');
    q.expect(await toastText(a)).toContain('Credit limit saved');
    customerPhone = (await a.locator('[role=dialog], .fixed').getByText(/\+?\d[\d ]{8,}/).first().innerText().catch(() => '')).replace(/\D/g, '').slice(-10) || null;
  });
  await q.snap(a, 'crm-customer-profile');

  // Let the console push its changes, then prove they reached the cloud database (the point of FX-09/I-04/I-05).
  await a.waitForTimeout(20000);
  await step('Cloud received the delivery, return, payment, stock count history and loyalty rules', async () => {
    const db = new Client({ connectionString: q.state.databaseUrl });
    await db.connect();
    await db.query("select set_config('app.is_platform_context','true',false)");
    try {
      const rid = q.state.restaurantA.id;
      const types = (await db.query(`select "entityType", count(*)::int n from "SyncedEntity" where "restaurantId"=$1 and "entityType" = any($2) group by 1`, [rid, ['GOODS_RECEIPT', 'PURCHASE_RETURN', 'SUPPLIER_PAYMENT', 'INVENTORY_ITEM']])).rows;
      const byType = Object.fromEntries(types.map((r) => [r.entityType, r.n]));
      for (const t of ['GOODS_RECEIPT', 'PURCHASE_RETURN', 'SUPPLIER_PAYMENT', 'INVENTORY_ITEM']) if (!byType[t]) throw Error(`no ${t} rows in the cloud: ${JSON.stringify(byType)}`);
      const moves = (await db.query(`select type, count(*)::int n from "InventoryMovement" where "restaurantId"=$1 and "itemName" like $2 group by 1`, [rid, `%${stamp}%`])).rows;
      const m = Object.fromEntries(moves.map((r) => [r.type, r.n]));
      for (const t of ['PURCHASE', 'PURCHASE_RETURN', 'PRODUCTION_OUT', 'PRODUCTION_IN']) if (!m[t]) throw Error(`ledger missing ${t}: ${JSON.stringify(m)}`);
      const rules = (await db.query(`select payload from "SyncedEntity" where "restaurantId"=$1 and "entityType"='LOYALTY_PROGRAM_SETTINGS'`, [rid])).rows[0]?.payload;
      if (rules?.pointsExpiryMonths !== 12 || rules?.redemptionApprovalAbovePoints !== 500) throw Error(`loyalty rules not synced: ${JSON.stringify(rules)}`);
    } finally { await db.end(); }
  });

  await q.close();
  q.append('crm-inventory-results.jsonl', { at: new Date().toISOString(), stamp, results });
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
}
main().catch(async (e) => { console.error('FATAL', e.message); await q.close().catch(() => {}); process.exit(1); });
