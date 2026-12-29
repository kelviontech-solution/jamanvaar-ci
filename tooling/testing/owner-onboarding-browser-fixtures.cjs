const q=require('../qa/browser-audit-lib.cjs');
if(q.state.pgPort!==5550)throw Error('Expected disposable owner-onboarding state');
async function main(){
 if(!q.state.kioskSubscriptionA){q.state.kioskSubscriptionA=await q.mustApi('POST','/api/v1/subscriptions',{restaurantId:q.state.restaurantA.id,planId:'seed-plan-kiosk-pro',status:'TRIAL',expiresAt:new Date(Date.now()+30*86400000).toISOString()});q.saveState();}
 q.state.keysA||={};
 for(const type of ['POS','CAPTAIN','KDS','KIOSK']){
  if(q.state.keysA[type])continue;
  q.state.keysA[type]=await q.mustApi('POST','/api/v1/activation-keys',{restaurantId:q.state.restaurantA.id,branchId:q.state.branchA.id,allowedDeviceType:type,expiresAt:new Date(Date.now()+86400000).toISOString()});q.saveState();
 }
 console.log('PASS: local-only product subscriptions and distinct terminal keys prepared; no existing activation changed.');
}
main().catch(()=>{console.error('FAIL: disposable browser fixture provisioning');process.exitCode=1;});
