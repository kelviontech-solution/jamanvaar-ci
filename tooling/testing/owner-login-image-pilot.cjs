// Runs only inside the isolated rehearsal network, against a restored disposable database.
require('reflect-metadata');
const {NestFactory}=require('@nestjs/core'),crypto=require('crypto');
const {AppModule}=require('./dist/src/app.module');
const service=(folder,name)=>require('./dist/src/modules/'+folder+'/'+folder+'.service')[name];
const {PrismaService}=require('./dist/src/prisma/prisma.service');
const checks=[];const check=(name,pass)=>{checks.push({name,status:pass?'PASS':'FAIL'});if(!pass)throw Error('Pilot check failed');};
async function main(){
 if(new URL(process.env.DATABASE_URL).hostname!=='owner-login-db')throw Error('Expected isolated rehearsal database');
 const app=await NestFactory.create(AppModule,{logger:false});await app.listen(4000,'127.0.0.1');
 try{
  const prisma=app.get(PrismaService),restaurants=app.get(service('restaurants','RestaurantsService')),plans=app.get(service('plans','PlansService')),subscriptions=app.get(service('subscriptions','SubscriptionsService')),keys=app.get(service('activation-keys','ActivationKeysService')),auth=app.get(service('tenant-auth','TenantAuthService')),first=app.get(service('first-login','FirstLoginService'));
  const actor=await prisma.platformUser.findFirstOrThrow({where:{role:'PLATFORM_OWNER',status:'ACTIVE'}});
  const stamp=Date.now(),phone='9891999901',password=crypto.randomBytes(36).toString('base64url')+'!aA8';
  const plan=await plans.create({tier:'PRO',name:'TEST isolated image pilot '+stamp,priceMonthly:700000,maxBranches:5,maxDevices:30,maxUsers:20,entitlements:{posTerminal:true,captainApp:true}},actor);
  for(const type of ['POS_ADMIN','POS','KDS','CAPTAIN','KIOSK']){
   const email='image-pilot-'+type.toLowerCase()+'-'+stamp+'@example.invalid';
   const created=await restaurants.createRestaurant({name:'TEST isolated image pilot '+type,ownerName:'Synthetic Owner',ownerEmail:email,ownerPhone:phone,usePhoneAsInitialPassword:true,skipInviteEmail:true},actor);
   const r=created.restaurant;
   await subscriptions.assign({restaurantId:r.id,planId:plan.id,status:'ACTIVE',expiresAt:new Date(Date.now()+86400000).toISOString(),applications:['POS','POS_ADMIN','CAPTAIN','KDS','KIOSK','KIOSK_ADMIN']},actor);
   const key=await keys.generate({restaurantId:r.id,allowedDeviceType:type,expiresAt:new Date(Date.now()+86400000).toISOString()},actor);
   const login=await auth.loginOwner({restaurantCode:email,password:phone,deviceType:type});
   const activate=proof=>type==='POS_ADMIN'?auth.activateDevice({activationSessionToken:proof,activationKey:key.code,deviceType:type}):keys.redeem({activationSessionToken:proof,code:key.code,deviceType:type});
   const pending=await activate(login.activationSessionToken);check(type+': key verified before one-time password setup',pending.status==='PASSWORD_CHANGE_REQUIRED'&&!pending.deviceToken&&!pending.accessToken);
   const completed=await first.complete(pending.setupToken,password);const activated=await activate(completed.activationSessionToken);check(type+': replacement proof completes activation',Boolean(activated.deviceToken));
   let rejected=false;try{await auth.loginOwner({restaurantCode:r.restaurantCode,password:phone,deviceType:type});}catch{rejected=true;}check(type+': temporary phone password rejected afterward',rejected);
   if(type==='POS_ADMIN'){
    const personal=await auth.loginOwner({restaurantCode:r.restaurantCode,password,deviceType:'POS_ADMIN'});check('New personal Admin browser needs no second activation key',personal.status==='LOGIN_SUCCESS'&&personal.deviceId!==activated.deviceId);
    const headers={Authorization:'Bearer '+personal.accessToken};let res=await fetch('http://127.0.0.1:4000/api/v1/tenant/me',{headers});check('Authenticated Admin identity works in built production API',res.status===200);
    res=await fetch('http://127.0.0.1:4000/api/v1/entity-sync/MENU_ITEM',{headers:{Authorization:'Bearer '+personal.deviceToken}});check('Admin device credential alone is rejected',res.status===401);
    const rotated=await auth.refresh(personal.refreshToken,false,true);check('Background refresh retains seven-day deadline',new Date(rotated.refreshTokenExpiresAt).getTime()===new Date(personal.refreshTokenExpiresAt).getTime());
    await auth.logout(rotated.refreshToken,r.id,personal.user.id);
    res=await fetch('http://127.0.0.1:4000/api/v1/tenant/me',{headers});check('Admin logout immediately rejects cached access token',res.status===401);
    check('New management activation key never expires',key.neverExpires===true);
   }
  }
 }finally{await app.close();}
}
main().catch(e=>{process.exitCode=1;console.log(JSON.stringify({errorType:e.constructor.name,errorCode:e.code||null}));}).finally(()=>console.log(JSON.stringify({status:process.exitCode?'FAIL':'PASS',checks})));
