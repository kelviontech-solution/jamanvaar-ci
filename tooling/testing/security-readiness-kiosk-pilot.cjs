// Actual kiosk cash-at-counter checkout and kitchen handoff on isolated devices.
const q=require('../qa/browser-audit-lib.cjs');
const {sql}=require('./backup-recovery-lib.cjs');
const {login}=require('../qa/browser-audit-terminal-login.cjs');
if(!/^jamanvaar_browser_test_\d+$/.test(q.state.databaseName))throw Error('Expected isolated test database');
const orders=async()=> (await q.mustApi('GET','/api/v1/orders/sync?afterSeq=0',undefined,q.state.kioskActivation.deviceToken)).orders;
async function main(){
 const k=await q.open('kiosk'),d=await q.open('kds');
 try{
  await login(d,'kds','Kitchen');
  const prior=new Set((await orders()).map(o=>o.externalOrderId));let order;
  await q.test(k,'Encrypted kiosk creates one cash-at-counter order and token without claiming an online payment',async()=>{
   await k.getByRole('button',{name:'Start Order',exact:true}).click();
   await k.getByRole('button',{name:/English/}).click();await k.getByRole('button',{name:/Takeaway/i}).click();
   await k.getByRole('button',{name:'Add QA Pizza 01 to cart',exact:true}).click();
   await k.getByRole('button',{name:/^Cart\s/}).click();
   await k.getByRole('dialog',{name:'Order Summary',exact:true}).waitFor();
   await k.getByRole('button',{name:'Proceed to Payment',exact:true}).click();
   await k.getByRole('button',{name:/Cash at Counter/i}).click();
   await k.getByRole('button',{name:'Confirm & Get Token',exact:true}).click();
   await q.expect.poll(async()=>{const created=(await orders()).filter(o=>!prior.has(o.externalOrderId));order=created[0];return created.length;},{timeout:30000}).toBe(1);
   q.expect(order.paymentStatus).toBe('PENDING');
   const [money]=await sql('SELECT count(*)::int AS n FROM "OrderPaymentEntry" WHERE "orderId"=$1',[order.id]);q.expect(money.n).toBe(0);
   const count=await k.evaluate(async id=>{const s=await window.__jamanvaarStorage.exportRecovery('readiness-kiosk');return Object.entries(s.values).filter(([key])=>/_kots$/.test(key)).flatMap(([,v])=>{try{return JSON.parse(v);}catch{return[];}}).filter(row=>row.orderId===id).length;},order.externalOrderId);
   q.expect(count).toBe(1);await q.snap(k,'encrypted-kiosk-cash-token');
   return{canonicalOrders:1,localKitchenTickets:1,paymentStatus:'PENDING',collectionEntries:0,externalGatewayUsed:false};
  });
  if(!order)throw Error('Kiosk checkout did not complete');
  await q.test(d,'KDS receives the explicitly confirmed counter-payment kiosk ticket exactly once',async()=>{
   const token=order.meta?.tokenNumber; q.expect(token).toBeTruthy();
   q.expect(String(token)).toMatch(/^[a-z0-9-]+$/i);
   const ticket=d.locator('[data-testid="kds-ticket"][aria-label^="Token '+token+',"]');
   await q.expect(ticket).toHaveCount(1,{timeout:20000});await q.expect(ticket.getByText('QA Pizza 01',{exact:true})).toBeVisible();
   await q.snap(d,'encrypted-kiosk-kds-handoff');return{displayedKitchenTickets:1,canonicalOrders:1};
  });
  await q.test(k,'Kiosk restart retains the confirmed order without duplicating it',async()=>{
   await k.reload({waitUntil:'domcontentloaded'});await k.waitForFunction(()=>!!window.__jamanvaarStorage);await k.waitForTimeout(2000);
   q.expect((await orders()).filter(o=>o.externalOrderId===order.externalOrderId)).toHaveLength(1);return{canonicalOrders:1,restartSucceeded:true};
  });
 }finally{await q.close();}
}
main().catch(async()=>{await q.close();console.error('FAIL: kiosk cash handoff pilot; inspect sanitized evidence');process.exitCode=1;});
