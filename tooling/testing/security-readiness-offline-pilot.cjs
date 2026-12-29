// Actual browser cash checkout during a network outage, then one-time cloud sync.
const q = require('../qa/browser-audit-lib.cjs');
const { sql } = require('./backup-recovery-lib.cjs');
const { login } = require('../qa/browser-audit-terminal-login.cjs');
if (!/^jamanvaar_browser_test_\d+$/.test(q.state.databaseName)) throw Error('Expected disposable test database');
async function localOrders(p) {
  return p.evaluate(async () => {
    const store = window.__jamanvaarStorage;
    await store.flush();
    const snapshot = await store.exportRecovery('readiness-offline');
    return Object.entries(snapshot.values).filter(([k]) => /_orders$/.test(k)).flatMap(([,v]) => {
      try { const rows=JSON.parse(v);return Array.isArray(rows)?rows.map(r=>({id:r.id,paymentStatus:r.paymentStatus,orderStatus:r.orderStatus,totalAmount:r.totalAmount})):[]; } catch { return []; }
    });
  });
}
async function cloudOrders() { return (await q.mustApi('GET','/api/v1/orders/sync?afterSeq=0',undefined,q.state.posActivation.deviceToken)).orders; }
async function main() {
  const p = await q.open('pos');
  p.setDefaultTimeout(30000); // Cold Vite/lazy-module setup is not an application SLA assertion.
  let paidId;
  try {
    if (!await q.test(p, 'Issued cashier PIN unlocks the existing test terminal after inactivity', async () => {
      await login(p, 'pos', 'Cashier');
      await q.expect(p.getByRole('button', { name: 'Billing', exact: true })).toBeVisible();
      return { existingRegistrationPreserved: true, staffUnlockVerified: true };
    })) throw Error('Cashier fixture did not unlock');
    await p.getByRole('button', { name: 'Billing', exact: true }).click();
    const restore = p.getByRole('button', { name: 'Restore Order', exact: true });
    if (await restore.isVisible().catch(()=>false)) await restore.click();
    const pay = p.getByRole('button', { name: /^PAY/ });
    if (!(await pay.isVisible().catch(()=>false))) {
      await p.getByRole('button', { name: 'Takeaway', exact: true }).click();
      await p.getByText('QA Pizza 01', { exact: true }).first().click();
    }
    await pay.click();
    const openCash = p.getByRole('button', { name: 'Open Shift & Cash', exact: true });
    if (await openCash.isVisible().catch(()=>false)) {
      await openCash.click();
      await p.getByRole('button', { name: 'Open Cashier Shift Now', exact: true }).click();
      await p.getByRole('button', { name: 'Start Shift', exact: true }).click();
      await p.waitForTimeout(1000);
      await p.getByRole('button', { name: 'Billing', exact: true }).click();
    } else {
      // Close only the checkout modal; retain the cart for the offline test.
      await p.keyboard.press('Escape');
    }
    const beforeLocal = new Set((await localOrders(p)).map(o=>o.id));
    const beforeCloud = new Set((await cloudOrders()).map(o=>o.externalOrderId));
    await q.test(p, 'POS completes a cash bill while the browser is offline and keeps it out of the cloud until reconnection', async () => {
      await p._audit.ctx.setOffline(true);
      if (await pay.isVisible().catch(()=>false)) await pay.click();
      await p.getByRole('button', { name: 'Confirm and settle payment', exact: true }).click();
      let paid;
      await q.expect.poll(async()=>{
        paid=(await localOrders(p)).find(o=>!beforeLocal.has(o.id)&&['PAID','SUCCESS'].includes(o.paymentStatus));return !!paid;
      },{timeout:20000}).toBe(true);
      paidId=paid.id;
      q.expect((await cloudOrders()).filter(o=>!beforeCloud.has(o.externalOrderId))).toHaveLength(0);
      await q.snap(p,'pilot-offline-cash-bill');
      return { localPaidOrder:true,cloudWritesDuringOutage:0,amount:paid.totalAmount };
    });
    if (!paidId) throw Error('Offline billing did not complete; dependent sync checks are blocked');
    await q.test(p, 'Reconnection synchronizes exactly one order and one collection entry', async () => {
      await p._audit.ctx.setOffline(false);
      let order;
      await q.expect.poll(async()=>{
        const orders=await cloudOrders();order=orders.find(o=>o.externalOrderId===paidId);return orders.filter(o=>o.externalOrderId===paidId).length;
      },{timeout:45000}).toBe(1);
      q.expect(['PAID','SUCCESS']).toContain(order.paymentStatus);
      const [rows]=await sql('SELECT count(*)::int AS n FROM "OrderPaymentEntry" WHERE "orderId"=$1 AND kind=\'COLLECTION\'', [order.id]);
      q.expect(rows.n).toBe(1);
      return {canonicalOrders:1,collectionEntries:rows.n};
    });
    await q.test(p, 'Restart after synchronization preserves the sale without duplicating orders or collection entries', async () => {
      await p.reload({waitUntil:'domcontentloaded'});
      await p.waitForTimeout(3500);
      q.expect((await localOrders(p)).some(o=>o.id===paidId)).toBe(true);
      const matched=(await cloudOrders()).filter(o=>o.externalOrderId===paidId);
      q.expect(matched).toHaveLength(1);
      const [rows]=await sql('SELECT count(*)::int AS n FROM "OrderPaymentEntry" WHERE "orderId"=$1 AND kind=\'COLLECTION\'', [matched[0].id]);
      q.expect(rows.n).toBe(1);
      await q.snap(p,'pilot-offline-sale-after-restart');
      return {saleRetained:true,canonicalOrders:1,collectionEntries:1};
    });
  } finally { await p._audit.ctx.setOffline(false).catch(()=>{}); await q.close(); }
}
main().catch(async error=>{await q.close();console.error('FAIL: isolated offline billing pilot: '+q.scrub(error.message));process.exitCode=1;});
