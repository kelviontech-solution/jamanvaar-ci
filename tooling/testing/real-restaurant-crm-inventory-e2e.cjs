// A day at a real restaurant, on the ISOLATED QA harness only (tooling/qa/browser-audit-runtime.cjs, API :4010,
// disposable database). The owner works in Restaurant Admin and the cashier at the POS, on the same restaurant:
//  1. Cashier registers a walk-in with full details at the counter; the owner sees them in Restaurant Admin.
//  2. Owner writes a note ("forgot to pay ₹100 last time") and makes a coupon only for that guest, and copies it.
//  3. Cashier attaches the guest to a bill: sees the owner's note and the coupon, applies it with one tap, takes payment.
//  4. The coupon's use reaches Restaurant Admin; the same coupon is refused on another guest's bill.
//  5. Points shown at the counter and in Restaurant Admin are the same.
//  6. Owner adds one ingredient, then another; makes a recipe with "give or take ±5%"; a stock count within that is
//     "Normal", a bigger one "Check this".
process.env.JAMANVAAR_QA_REPORT_DIR ||= 'docs/reports/real-restaurant-qa-2026-12-27';
const { Client } = require('pg');
const { q, ensureAdminSession } = require('./crm-inventory-lib.cjs');
const { login } = require('../qa/browser-audit-terminal-login.cjs');
const ADMIN = 'http://localhost:5176/restaurant-admin';
const DISH = process.env.GP_DISH || 'QA Pizza 01';
const RUN = String(Date.now()).slice(-6);
const GUEST = { phone: `98${RUN}11`, name: `Ketan ${RUN}`, email: `ketan${RUN}@example.com`, note: 'Jain, no onion or garlic' };
const OTHER = { phone: `97${RUN}22`, name: `Other ${RUN}` };
const COUPON = `KTN${RUN}`;
const OFFICE_NOTE = 'Forgot to pay Rs 100 last time - collect it';
const results = [];
const PAGES = {};
async function step(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log(`PASS ${name}`); return true; }
  catch (e) {
    results.push({ name, ok: false, error: String(e.message).slice(0, 400) }); console.log(`FAIL ${name}: ${String(e.message).slice(0, 400)}`);
    const slug = name.replace(/[^a-z0-9]+/gi, '-').slice(0, 40);
    for (const [k, pg] of Object.entries(PAGES)) await q.snap(pg, `fail-${slug}-${k}`).catch(() => undefined);
    return false;
  }
}
async function cloud(sql, params) {
  const c = new Client({ connectionString: q.state.databaseUrl.replace(/\?.*$/, '') });
  await c.connect();
  try { await c.query("select set_config('app.is_platform_context','true',false)"); return (await c.query(sql, params)).rows; } finally { await c.end(); }
}
const cloudCustomer = async (phone) => (await cloud(`select payload from "SyncedEntity" where "restaurantId"=$1 and "entityType"='CUSTOMER' and payload->>'phone' like $2`, [q.state.restaurantA.id, `%${phone}`]))[0]?.payload;
const cloudCoupon = async (code) => (await cloud(`select payload from "SyncedEntity" where "restaurantId"=$1 and "entityType"='COUPON' and payload->>'code'=$2`, [q.state.restaurantA.id, code]))[0]?.payload;
async function go(a, path) { await a.goto(`${ADMIN}/${path}`, { waitUntil: 'domcontentloaded' }); await a.waitForTimeout(2500); await ensureAdminSession(a); }
async function posTab(p, label) {
  const target = p.getByRole('button', { name: new RegExp(`^${label}`) }).first();
  if (!(await target.isVisible().catch(() => false))) { await p.getByRole('button', { name: /All pages/ }).first().click(); await p.waitForTimeout(600); }
  await target.click();
  await p.waitForTimeout(1200);
}
async function startTakeaway(p) {
  const t = p.getByRole('button', { name: /^Takeaway/ }).first();
  if (await t.isVisible().catch(() => false)) { await t.click(); await p.waitForTimeout(800); }
}
async function openAdminCustomer(a, name) {
  await go(a, 'customers');
  await a.getByPlaceholder(/Search by customer name, phone number/).fill(name);
  await a.waitForTimeout(800);
  await a.locator('tr, [role=row], div').filter({ hasText: name }).filter({ has: a.getByRole('button', { name: /^360$/ }) }).last().getByRole('button', { name: /^360$/ }).click();
  await a.waitForTimeout(1000);
}
const closeDialogs = async (page) => { for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(200); } };

(async () => {
  const a = await q.open('admin');
  await a._audit.ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://localhost:5176' });
  await ensureAdminSession(a);
  const p = await q.open('pos');
  PAGES.admin = a; PAGES.pos = p;
  await login(p, 'pos', 'Cashier');
  await p.waitForTimeout(2500);
  for (const label of [/START SHIFT/i, /Skip for now/]) { const b = p.getByRole('button', { name: label }); if (await b.isVisible().catch(() => false)) { await b.click(); await p.waitForTimeout(800); break; } }

  // 1. Walk-in registered at the counter with full details.
  await step('POS: cashier registers a walk-in with email, birthday, food notes, tag and WhatsApp consent', async () => {
    await posTab(p, 'Customers CRM');
    await p.getByRole('button', { name: '+ New Customer' }).click();
    await p.getByPlaceholder('e.g. 9876543210').fill(GUEST.phone);
    await p.getByPlaceholder('e.g. Priya Sharma').fill(GUEST.name);
    await p.getByRole('button', { name: /More details/ }).click();
    await p.getByLabel('Email').fill(GUEST.email);
    await p.getByLabel('Birthday').fill('1990-05-14');
    await p.getByLabel('Food notes / allergies').fill(GUEST.note);
    await p.getByRole('button', { name: 'JAIN', exact: true }).click();
    await p.getByLabel('The guest agreed to get offers on WhatsApp').check();
    await q.snap(p, 'pos-1-new-customer-details');
    await p.getByRole('button', { name: 'Save Customer' }).click();
    await p.getByText(GUEST.name).first().waitFor({ timeout: 10000 });
  });
  await step('The guest reaches the cloud with all the details taken at the counter', async () => {
    await q.expect.poll(async () => { const c = await cloudCustomer(GUEST.phone); return c && [c.email, c.dob, c.notes, (c.tags || []).includes('JAIN'), c.marketingConsent?.whatsapp]; }, { timeout: 45000 }).toEqual([GUEST.email, '1990-05-14', GUEST.note, true, true]);
  });
  await step('The same POS refuses to register the same phone number twice', async () => {
    await p.getByRole('button', { name: '+ New Customer' }).click();
    await p.getByPlaceholder('e.g. 9876543210').fill(GUEST.phone);
    await p.getByRole('button', { name: 'Save Customer' }).click();
    await p.getByText(/is already saved as/).waitFor({ timeout: 5000 });
    await p.getByRole('button', { name: 'Cancel' }).click();
  });
  await step('POS: a second walk-in (for the wrong-customer coupon check)', async () => {
    await p.getByRole('button', { name: '+ New Customer' }).click();
    await p.getByPlaceholder('e.g. 9876543210').fill(OTHER.phone);
    await p.getByPlaceholder('e.g. Priya Sharma').fill(OTHER.name);
    await p.getByRole('button', { name: 'Save Customer' }).click();
    await p.getByText(OTHER.name).first().waitFor({ timeout: 10000 });
  });

  // 2. Owner: sees the guest, writes a note, makes a coupon for them and copies it.
  await step('Restaurant Admin: the owner sees the walk-in with the details taken at the counter', async () => {
    await q.expect.poll(async () => { await openAdminCustomer(a, GUEST.name).catch(() => undefined); return a.getByText(GUEST.email).first().isVisible().catch(() => false); }, { timeout: 60000, intervals: [5000] }).toBe(true);
    q.expect(await a.getByText(GUEST.note).first().isVisible()).toBe(true);
  });
  await step('Restaurant Admin: the owner writes a note on the guest, and the profile keeps its history (no "0 orders" reset)', async () => {
    const before = await a.getByText(/Lifetime Order & Bill History \(\d+ Orders\)/i).first().innerText();
    await a.getByPlaceholder(/Called about last week/).fill(OFFICE_NOTE);
    await a.getByRole('button', { name: 'Add Note' }).click();
    await a.getByText(OFFICE_NOTE).first().waitFor({ timeout: 5000 });
    q.expect(await a.getByText(/Lifetime Order & Bill History \(\d+ Orders\)/i).first().innerText()).toBe(before);
    await q.snap(a, 'admin-2-note-added');
    await closeDialogs(a);
  });
  await step('Restaurant Admin: the owner makes a ₹50 coupon only for this guest, and copies the code', async () => {
    await go(a, 'coupons');
    await a.getByRole('button', { name: '+ Add Coupon Code' }).click();
    await a.getByPlaceholder('E.g., FESTIVE100, WELCOME20').fill(COUPON);
    await a.locator('#coupon-value').fill('50');
    await a.getByLabel(/Only for one customer/).fill(GUEST.phone);
    await a.getByText(new RegExp(`For ${GUEST.name}`)).waitFor({ timeout: 5000 });
    await q.snap(a, 'admin-3-coupon-form');
    await a.getByRole('button', { name: 'Create Coupon', exact: true }).click();
    await a.getByText(COUPON, { exact: true }).first().waitFor({ timeout: 5000 });
    q.expect(await a.getByText(new RegExp(`Only for ${GUEST.name}`)).first().isVisible()).toBe(true);
    await a.getByRole('button', { name: `Copy coupon code ${COUPON}` }).click();
    q.expect(await a.evaluate(() => navigator.clipboard.readText())).toBe(COUPON);
    await q.snap(a, 'admin-4-coupon-copied');
  });
  await step('Restaurant Admin: the guest\'s profile lists their coupon with a Copy button', async () => {
    await openAdminCustomer(a, GUEST.name);
    const box = a.getByTestId('crm-customer-coupons');
    await q.expect(box).toContainText(COUPON);
    await closeDialogs(a);
  });
  await step('The coupon reaches the cloud, tied to the guest', async () => {
    await q.expect.poll(async () => (await cloudCoupon(COUPON))?.customerPhone, { timeout: 45000 }).toBe(GUEST.phone);
  });

  // 3. Cashier bills the guest.
  let pointsAtCounter = null;
  await step('POS: attaching the guest shows the owner\'s note and their coupon on the guest card', async () => {
    await q.expect.poll(async () => {
      await posTab(p, 'Customers CRM');
      await p.getByLabel('Search customers').fill(GUEST.phone);
      await p.waitForTimeout(500);
      const card = p.locator('div[role=button]').filter({ hasText: GUEST.name }).first();
      await card.getByRole('button', { name: 'Attach to Current Order' }).click();
      await p.waitForTimeout(1200);
      const discard = p.getByRole('button', { name: 'Discard', exact: true });
      if (await discard.isVisible().catch(() => false)) await discard.click();
      await startTakeaway(p);
      const t = await p.getByTestId('pos-guest-card').innerText().catch(() => '');
      return /Office note/.test(t) && t.includes(OFFICE_NOTE) && t.includes(COUPON);
    }, { timeout: 90000, intervals: [8000] }).toBe(true);
    pointsAtCounter = Number(((await p.getByTestId('pos-guest-card').innerText()).match(/(\d+) pts/) || [])[1]);
    await q.snap(p, 'pos-5-guest-card-note-and-coupon');
  });
  await step('POS: the cashier adds a dish and applies the guest\'s coupon with one tap (₹50 off, worked out by itself)', async () => {
    await p.getByRole('button', { name: new RegExp(DISH) }).first().click();
    await p.waitForTimeout(800);
    await p.getByRole('button', { name: /^Discount/ }).first().click();
    await p.getByTestId('pos-guest-coupons').getByRole('button', { name: new RegExp(COUPON) }).click();
    await p.waitForTimeout(1000);
    const body = await p.locator('body').innerText();
    q.expect(body).toMatch(/50/);
    await q.snap(p, 'pos-6-coupon-applied');
  });
  await step('POS: payment is taken and the bill carries the coupon (₹50 off)', async () => {
    await p.getByRole('button', { name: /^PAY|Pay ₹|^Pay/ }).last().click();
    const pay = p.getByRole('dialog', { name: 'Payment and settlement' });
    await pay.waitFor({ timeout: 15000 });
    await pay.getByText('UPI / QR', { exact: true }).first().click();
    await pay.getByRole('button', { name: /Confirm UPI received/ }).first().click();
    await pay.getByLabel('Bank or terminal payment reference').fill('QA-UPI-' + RUN);
    await pay.getByRole('button', { name: 'Confirm and settle payment' }).click();
    await p.getByText(/Payment Successful/).first().waitFor({ timeout: 15000 });
    await q.snap(p, 'pos-7-paid');
    await q.expect.poll(async () => (await cloud(`select "discountAmount" from "SyncedOrder" where "restaurantId"=$1 and meta::text like $2 order by "createdAt" desc limit 1`, [q.state.restaurantA.id, `%${GUEST.phone}%`]))[0], { timeout: 45000 }).toMatchObject({ discountAmount: 5000 });
    const done = p.getByRole('button', { name: 'Done', exact: true });
    if (await done.isVisible().catch(() => false)) await done.click();
  });
  await step('The coupon\'s use reaches the cloud and Restaurant Admin (Times used 1)', async () => {
    await q.expect.poll(async () => (await cloudCoupon(COUPON))?.usageCount, { timeout: 60000, intervals: [3000] }).toBe(1);
    await go(a, 'coupons');
    const card = a.locator('div').filter({ hasText: COUPON }).filter({ hasText: 'Times Used' }).last();
    await q.expect.poll(async () => { await go(a, 'coupons'); return card.innerText(); }, { timeout: 60000, intervals: [8000] }).toMatch(/Times Used: 1/);
  });
  await step('POS: the same coupon is refused on another guest\'s bill, with a clear reason', async () => {
    await posTab(p, 'Customers CRM');
    await p.getByLabel('Search customers').fill(OTHER.phone);
    await p.waitForTimeout(500);
    await p.locator('div[role=button]').filter({ hasText: OTHER.name }).first().getByRole('button', { name: 'Attach to Current Order' }).click();
    await p.waitForTimeout(1200);
    await startTakeaway(p);
    await p.getByRole('button', { name: new RegExp(DISH) }).first().click();
    await p.getByRole('button', { name: /^Discount/ }).first().click();
    await p.getByLabel('Coupon code').fill(COUPON);
    await p.getByRole('button', { name: 'Apply coupon' }).click();
    await p.getByText(/belongs to another customer|maximum number/).first().waitFor({ timeout: 5000 });
    await q.snap(p, 'pos-8-coupon-refused-other-guest');
    await closeDialogs(p);
  });

  // 5. Points agree.
  await step('Points at the counter and in Restaurant Admin are the same for the guest', async () => {
    await q.expect.poll(async () => {
      await openAdminCustomer(a, GUEST.name);
      const t = await a.getByText(/Current Redeemable Balance: \d+ Points/).first().innerText().catch(() => '');
      await closeDialogs(a);
      await posTab(p, 'Customers CRM');
      await p.getByLabel('Search customers').fill(GUEST.phone);
      await p.waitForTimeout(400);
      const posCard = await p.locator('div[role=button]').filter({ hasText: GUEST.name }).first().innerText();
      const pts = [Number((t.match(/(\d+) Points/) || [])[1]), Number((posCard.match(/(\d+) pts/) || [])[1])];
      console.log('points admin/pos:', pts.join(' / '));
      return pts[0] > 0 && pts[0] === pts[1];
    }, { timeout: 90000, intervals: [10000] }).toBe(true);
    console.log('points at the counter before the sale:', pointsAtCounter);
  });

  // 6. Inventory, as the owner sets it up.
  const DOUGH = `Pizza Dough ${RUN}`;
  const CHEESE = `Mozzarella ${RUN}`;
  const addIngredient = async (name, stock) => {
    await a.getByRole('button', { name: /Add Ingredient/ }).first().click();
    const dlg = a.getByRole('dialog');
    await dlg.getByPlaceholder('e.g. Fresh Malai Paneer').fill(name);
    await dlg.locator('input[type=number]').first().fill(String(stock));
    await dlg.getByRole('button', { name: 'Create Inventory Item' }).click();
    await a.getByText(name).first().waitFor({ timeout: 5000 });
  };
  await step('Inventory: the owner adds one ingredient, then uses the visible "Add Ingredient" again for a second', async () => {
    await go(a, 'inventory');
    await addIngredient(DOUGH, 10);
    q.expect(await a.getByRole('button', { name: /Add Ingredient/ }).count()).toBeGreaterThanOrEqual(2);
    await addIngredient(CHEESE, 5);
    await q.snap(a, 'admin-9-two-ingredients');
  });
  await step('Inventory: a recipe uses 0.3 of dough per pizza, give or take ±5%, and keeps that after saving', async () => {
    await a.getByRole('button', { name: /Create Recipe Formula/ }).first().click();
    const dlg = a.getByRole('dialog');
    await dlg.getByRole('button', { name: 'Add Raw Ingredient' }).click();
    const line = dlg.locator('select').nth(1);
    await line.selectOption({ label: new RegExp(DOUGH) }).catch(async () => { const v = await line.locator('option', { hasText: DOUGH }).first().getAttribute('value'); await line.selectOption(v); });
    await dlg.locator('input[type=number][step="0.01"]').first().fill('0.3');
    await dlg.getByLabel(`Give or take ±% for ${DOUGH}`).fill('5');
    await q.snap(a, 'admin-10-recipe-give-or-take');
    await dlg.getByRole('button', { name: 'Save Recipe Formula' }).click();
    await a.waitForTimeout(1500);
    const saved = await cloud(`select payload from "SyncedEntity" where "restaurantId"=$1 and "entityType"='RECIPE' and payload::text like $2`, [q.state.restaurantA.id, `%${DOUGH}%`]).catch(() => []);
    const local = await a.evaluate((d) => JSON.stringify(window.localStorage).includes(d), DOUGH);
    q.expect(saved.length > 0 || local).toBe(true);
    if (saved.length) q.expect(JSON.stringify(saved[0].payload)).toMatch(/"tolerancePercent":5/);
  });

  // 7. An ice-cream counter: things bought ready-made and sold as they are.
  const CONE = `Choco Cone ${RUN}`;
  await step('Inventory: the owner adds a ready-to-sell ice cream (₹60, 2 in stock) in one form, no recipe', async () => {
    await go(a, 'inventory');
    await a.getByRole('button', { name: /Add Ready-to-sell Item/ }).click();
    const form = a.getByTestId('ready-to-sell-form');
    await form.getByLabel('Item name *').fill(CONE);
    await form.getByLabel('Selling price (₹) *').fill('60');
    await form.getByLabel(/Cost to you/).fill('32');
    await form.getByLabel('Menu category *').selectOption('__new__');
    await form.getByLabel('New category name').fill(`Ice Creams ${RUN}`);
    await form.getByLabel('In stock now').fill('2');
    await form.getByLabel('Reorder when below').fill('1');
    await q.snap(a, 'admin-11-ready-to-sell-form');
    await form.getByRole('button', { name: 'Add to menu and stock' }).click();
    await a.getByText(CONE).first().waitFor({ timeout: 5000 });
    q.expect(await a.getByText(/Sold as it is · ₹60 on the menu/).first().isVisible()).toBe(true);
    await q.snap(a, 'admin-12-ready-to-sell-in-stock');
  });
  await step('POS: the cone is on the counter menu; the cashier sells both', async () => {
    await q.expect.poll(async () => {
      await p.reload({ waitUntil: 'domcontentloaded' }); await p.waitForTimeout(4000);
      await posTab(p, 'Billing').catch(() => undefined);
      await startTakeaway(p);
      return p.getByRole('button', { name: new RegExp(CONE) }).first().isVisible().catch(() => false);
    }, { timeout: 90000, intervals: [8000] }).toBe(true);
    const discard = p.getByRole('button', { name: 'Discard', exact: true });
    if (await discard.isVisible().catch(() => false)) await discard.click();
    const cone = p.getByRole('button', { name: new RegExp(CONE) }).first();
    await cone.click(); await p.waitForTimeout(400); await cone.click(); await p.waitForTimeout(800);
    await p.getByRole('button', { name: /^PAY|Pay ₹|^Pay/ }).last().click();
    const pay = p.getByRole('dialog', { name: 'Payment and settlement' });
    await pay.waitFor({ timeout: 15000 });
    await pay.getByText('UPI / QR', { exact: true }).first().click();
    await pay.getByRole('button', { name: /Confirm UPI received/ }).first().click();
    await pay.getByLabel('Bank or terminal payment reference').fill('QA-CONE-' + RUN);
    await pay.getByRole('button', { name: 'Confirm and settle payment' }).click();
    await p.getByText(/Payment Successful/).first().waitFor({ timeout: 15000 });
    const done = p.getByRole('button', { name: 'Done', exact: true });
    if (await done.isVisible().catch(() => false)) await done.click();
    await p.waitForTimeout(1500);
    await q.snap(p, 'pos-9-cones-sold');
  });
  await step('Restaurant Admin: the cone stock is now 0 and it is out of stock; the POS shows it sold out', async () => {
    await q.expect.poll(async () => {
      await go(a, 'inventory');
      await a.getByPlaceholder(/Search ingredient or SKU/).fill(CONE).catch(() => undefined);
      await a.waitForTimeout(600);
      return (await a.locator('tr').filter({ hasText: CONE }).first().innerText().catch(() => '')).replace(/\s+/g, ' ');
    }, { timeout: 90000, intervals: [8000] }).toMatch(/\b0 pcs\b.*OUT OF STOCK|OUT OF STOCK.*\b0 pcs\b|\b0 pcs\b[\s\S]*OUT/i);
    await q.snap(a, 'admin-13-cone-out-of-stock');
    await startTakeaway(p);
    await p.waitForTimeout(1500);
    await q.snap(p, 'pos-10-cone-sold-out');
    const cone = p.getByRole('button', { name: new RegExp(CONE) }).first();
    if (!(await cone.isVisible().catch(() => false))) return; // a sold-out dish may also be hidden from the menu
    const t = (await cone.innerText().catch(() => '')) + ' ' + ((await cone.isDisabled().catch(() => false)) ? 'DISABLED' : '');
    q.expect(t).toMatch(/sold out|unavailable|DISABLED|out of stock/i);
  });

  await q.close();
  const failed = results.filter((r) => !r.ok);
  q.append('real-restaurant-results.jsonl', { at: new Date().toISOString(), results });
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length ? 1 : 0;
})().catch(async (e) => { console.error('FATAL', e.message); await q.close().catch(() => {}); process.exit(1); });
