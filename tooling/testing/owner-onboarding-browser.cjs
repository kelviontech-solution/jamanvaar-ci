// Real browser journeys on disposable restaurants created by browser-audit-super.
const q=require('../qa/browser-audit-lib.cjs');
if(q.state.pgPort!==5550)throw Error('Expected the separate owner-onboarding cluster');
async function clickLogin(p,identifier,password){await p.getByPlaceholder('owner@example.com or JM9876543210').fill(identifier);await p.getByPlaceholder('Enter owner password').fill(password);const login=p.waitForResponse(r=>r.url().endsWith('/tenant-auth/login-owner'));await p.getByRole('button',{name:'Sign In',exact:true}).click();return(await login).json();}
async function passwordScreen(p){const gate=p.getByRole('dialog',{name:'Choose your restaurant password'});await gate.waitFor();await gate.getByLabel('New password',{exact:true}).fill(q.state.ownerPassword);await gate.getByLabel('Confirm new password',{exact:true}).fill(q.state.ownerPassword);await gate.getByRole('button',{name:'Save password and continue',exact:true}).click();}
async function run(p,name,fn){if(!await q.test(p,name,fn))throw Error('Browser journey stopped after failed check');}
async function setupDetails(suffix){const r=q.state['restaurant'+suffix];const detail=await q.mustApi('GET','/api/v1/restaurants/'+r.id);q.state['branch'+suffix]=detail.branches[0];q.state['initialAdminKey'+suffix]||=detail.activationKeys.find(k=>k.status==='ACTIVE'&&k.allowedDeviceType==='POS_ADMIN')?.code;q.saveState();}
async function adminFirst(){
 const p=await q.open('admin');
 try{
  if(!q.state.adminActivation)await run(p,'New owner uses email + phone, verifies Admin key, then changes password once',async()=>{
   const initial=await clickLogin(p,'qa-owner-a@example.invalid',q.state.ownerTempPasswordA);q.expect(initial.status).toBe('ACTIVATION_REQUIRED');
   await p.getByPlaceholder('JMV-XXXX-XXXX-XXXX').fill(q.state.initialAdminKeyA);await p.locator('button[type=submit]').click();
   const success=p.waitForResponse(async r=>r.url().endsWith('/tenant-auth/activate-device')&&r.status()===200&&(await r.json()).status==='LOGIN_SUCCESS');
   await passwordScreen(p);q.state.adminActivation=await(await success).json();q.saveState();await p.waitForTimeout(2500);
   q.expect(await p.getByRole('heading',{name:'Choose your restaurant password'}).count()).toBe(0);
   await q.snap(p,'new-owner-admin-first');return{activationVerified:true,passwordChanged:true,sharedAccountPassword:true};
  });
  await run(p,'Same Admin browser reloads without asking for password or activation key',async()=>{await p.reload({waitUntil:'domcontentloaded'});await p.waitForTimeout(2500);await q.expect(p.getByPlaceholder('Enter owner password')).not.toBeVisible();await q.snap(p,'admin-restored-session');return{restored:true,newActivationKey:false};});
 }finally{await p._audit.ctx.close();}
 const mobile=await q.open('admin','owner-mobile',{width:390,height:844});
 try{await run(mobile,'New personal phone signs into activated Admin with Jaman ID + changed password, without a key',async()=>{
  const result=await clickLogin(mobile,q.state.restaurantA.restaurantCode,q.state.ownerPassword);q.expect(result.status).toBe('LOGIN_SUCCESS');q.expect(result.deviceId).not.toBe(q.state.adminActivation.deviceId);q.state.adminMobileActivation=result;q.saveState();await mobile.waitForTimeout(2500);await q.expect(mobile.getByRole('heading',{name:'Choose your restaurant password'})).not.toBeVisible();await q.snap(mobile,'admin-new-personal-phone');return{newBrowser:true,activationPrompt:false,passwordSetupPrompt:false};
 });}finally{await mobile._audit.ctx.close();}
}
async function posFirst(){
 if(q.state.posFirstBActivation)return;
 const p=await q.open('pos','pos-first-owner-b');
 try{await run(p,'Owner first enters POS using Jaman ID + phone and sets the same shared account password after key verification',async()=>{
  const k=await q.mustApi('POST','/api/v1/activation-keys',{restaurantId:q.state.restaurantB.id,allowedDeviceType:'POS',branchId:q.state.branchB.id,expiresAt:new Date(Date.now()+86400000).toISOString()});
  const form=p.getByTestId('terminal-owner-signin');await form.getByLabel('Email or Jaman ID').fill(q.state.restaurantB.restaurantCode);await form.getByLabel('Owner or manager password').fill(q.state.ownerTempPasswordB);await form.getByRole('button',{name:'Continue'}).click();await p.getByPlaceholder('JMV-XXXX-XXXX-XXXX').fill(k.code);await p.getByRole('button',{name:'Activate',exact:true}).click();
  const success=p.waitForResponse(async r=>r.url().endsWith('/activation/redeem')&&r.status()===201&&(await r.json()).deviceToken);
  await passwordScreen(p);q.state.posFirstBActivation=await(await success).json();q.saveState();await p.waitForTimeout(2200);await q.snap(p,'owner-first-pos');return{firstModule:'POS',passwordChangedAfterKeyVerification:true};
 });}finally{await p._audit.ctx.close();}
 const admin=await q.open('admin','owner-b');
 try{await run(admin,'Owner who already changed password in POS activates Admin without another password-change screen',async()=>{
  const login=await clickLogin(admin,'qa-owner-b@example.invalid',q.state.ownerPassword);q.expect(login.status).toBe('ACTIVATION_REQUIRED');await admin.getByPlaceholder('JMV-XXXX-XXXX-XXXX').fill(q.state.initialAdminKeyB);
  const done=admin.waitForResponse(r=>r.url().endsWith('/tenant-auth/activate-device')&&r.status()===200);await admin.locator('button[type=submit]').click();const result=await(await done).json();q.expect(result.status).toBe('LOGIN_SUCCESS');q.state.adminBActivation=result;q.saveState();await q.expect(admin.getByRole('heading',{name:'Choose your restaurant password'})).not.toBeVisible();await q.snap(admin,'admin-after-pos-first-password');return{changedPasswordAccepted:true,secondPasswordChange:false};
 });}finally{await admin._audit.ctx.close();}
}
async function main(){try{await setupDetails('A');await setupDetails('B');await adminFirst();await posFirst();}finally{await q.close();}}
main().catch(()=>{console.error('FAIL: browser onboarding journey; inspect sanitized evidence.');process.exitCode=1;});
