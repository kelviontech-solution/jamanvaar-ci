const q=require('../qa/browser-audit-lib.cjs');
const {platformToken}=require('./backup-recovery-lib.cjs');
if(q.state.pgPort!==5550)throw Error('Expected disposable onboarding cluster');
async function main(){
 q.state.platformToken=await platformToken();q.saveState();const stamp=Date.now();
 try{for(const [index,[type,app]]of [['POS_ADMIN','admin'],['POS','pos'],['KDS','kds'],['CAPTAIN','captain'],['KIOSK','kiosk']].entries()){
  const phone='9'+String((stamp+index)%1000000000).padStart(9,'0');
  const email=`first-${type.toLowerCase()}-${stamp}@example.invalid`;
  const issued=await q.mustApi('POST','/api/v1/restaurants',{name:`QA First ${type} ${stamp}`,mobile:phone,ownerName:'QA First Owner',ownerEmail:email,ownerPhone:phone,usePhoneAsInitialPassword:true,skipInviteEmail:true});
  const restaurant=issued.restaurant;
  await q.mustApi('POST','/api/v1/subscriptions',{restaurantId:restaurant.id,planId:type==='KIOSK'?'seed-plan-kiosk-pro':'seed-plan-pro',status:'TRIAL',expiresAt:new Date(Date.now()+30*86400000).toISOString()});
  const key=await q.mustApi('POST','/api/v1/activation-keys',{restaurantId:restaurant.id,allowedDeviceType:type,expiresAt:new Date(Date.now()+86400000).toISOString()});
  const page=await q.open(app,`final-first-${type}-${stamp}`);
  try{if(!await q.test(page,`Final protocol: first entry through ${type} verifies the key, changes the account password and finishes activation`,async()=>{
   if(app==='admin'){
    await page.getByPlaceholder('owner@example.com or JM9876543210').fill(email);
    await page.getByPlaceholder('Enter owner password').fill(phone);
    await page.getByRole('button',{name:'Sign In',exact:true}).click();
   }else{
    const form=page.getByTestId('terminal-owner-signin');await form.getByLabel('Email or Jaman ID').fill(index%2?restaurant.restaurantCode:email);await form.getByLabel('Owner or manager password').fill(phone);await form.getByRole('button',{name:'Continue'}).click();
   }
   await page.getByPlaceholder('JMV-XXXX-XXXX-XXXX').fill(key.code);
   const path=app==='admin'?'/tenant-auth/activate-device':'/activation/redeem';
   const checked=page.waitForResponse(async r=>r.url().endsWith(path)&&(await r.json().catch(()=>({}))).status==='PASSWORD_CHANGE_REQUIRED');
   await page.locator('button[type=submit]').click();const challenge=await(await checked).json();q.expect(challenge.deviceToken).toBeUndefined();q.expect(challenge.accessToken).toBeUndefined();
   const dialog=page.getByRole('dialog',{name:'Choose your restaurant password'});await dialog.getByLabel('New password',{exact:true}).fill(q.state.ownerPassword);await dialog.getByLabel('Confirm new password',{exact:true}).fill(q.state.ownerPassword);
   const completed=page.waitForResponse(async r=>r.url().endsWith(path)&&Boolean((await r.json().catch(()=>({}))).deviceToken));
   await dialog.getByRole('button',{name:'Save password and continue',exact:true}).click();const activated=await(await completed).json();q.expect(activated.deviceToken).toBeTruthy();await page.waitForTimeout(app==='kiosk'?3500:1500);await q.expect(dialog).not.toBeVisible();
   q.state.finalFirstEntries||={};q.state.finalFirstEntries[type]={restaurant,activation:activated};q.saveState();await q.snap(page,`final-first-${type}`);return{firstModule:type,passwordOnlyAfterKey:true,noCredentialsBeforePassword:true,activationCompleted:true};
  }))throw Error('First-entry journey failed');}finally{await page._audit.ctx.close();}
 }}finally{await q.close();}
}
main().catch(()=>{console.error('FAIL: final first-entry browser journey; inspect sanitized evidence');process.exitCode=1;});
