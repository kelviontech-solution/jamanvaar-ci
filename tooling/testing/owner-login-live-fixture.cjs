// Explicitly authorized release acceptance fixture; never resets an existing tenant.
require('reflect-metadata');const fs=require('fs'),crypto=require('crypto');
const file='/tmp/owner-login-live-fixture.json',mode=process.argv[2];
if(process.env.OWNER_LOGIN_LIVE_FIXTURE!=='approved'||!['create','cleanup'].includes(mode))throw Error('Explicit fixture mode required');
process.env.JOBS_DISABLED='true';process.env.BACKUP_SCHEDULE='off';
for(const k of Object.keys(process.env))if(k.startsWith('SMTP_'))delete process.env[k];
const {NestFactory}=require('@nestjs/core'),{AppModule}=require('./dist/src/app.module'),{PrismaService}=require('./dist/src/prisma/prisma.service');
async function main(){const app=await NestFactory.createApplicationContext(AppModule,{logger:false});try{
 const p=app.get(PrismaService);
 if(mode==='cleanup'){
  const s=JSON.parse(fs.readFileSync(file));
  await p.runAsPlatform(async tx=>{const r=await tx.restaurant.findUniqueOrThrow({where:{id:s.restaurantId}});if(r.name!==s.name||!r.name.startsWith('TEST RELEASE ACCEPTANCE '))throw Error('Fixture identity mismatch');await tx.restaurant.delete({where:{id:r.id}});await tx.plan.delete({where:{id:s.planId}});});
  fs.unlinkSync(file);console.log(JSON.stringify({status:'PASS',fixtureRemoved:true,existingTenantsReset:false}));return;
 }
 if(fs.existsSync(file))throw Error('Fixture already exists');
 const {RestaurantsService}=require('./dist/src/modules/restaurants/restaurants.service'),{ActivationKeysService}=require('./dist/src/modules/activation-keys/activation-keys.service');
 const actor=await p.platformUser.findFirstOrThrow({where:{role:'PLATFORM_OWNER',status:'ACTIVE'}}),id=crypto.randomUUID(),name='TEST RELEASE ACCEPTANCE '+id;
 const phone='99'+String(crypto.randomInt(10000000,99999999)),email='release-'+id+'@example.invalid';
 const created=await app.get(RestaurantsService).createRestaurant({name,ownerName:'Synthetic Release Owner',ownerEmail:email,ownerPhone:phone,usePhoneAsInitialPassword:true,skipInviteEmail:true},actor);
 const state={name,restaurantId:created.restaurant.id,restaurantCode:created.restaurant.restaurantCode,email,phone,password:crypto.randomBytes(36).toString('base64url')+'!aA8',planId:crypto.randomUUID(),keys:{}};
 fs.writeFileSync(file,JSON.stringify(state),{mode:0o600});
 await p.runAsPlatform(async tx=>{
  await tx.plan.create({data:{id:state.planId,name:'TEST RELEASE ACCEPTANCE '+id,tier:'PRO',productFamily:'RESTAURANT',priceMonthly:100,maxBranches:2,maxDevices:20,maxUsers:5,entitlements:{posTerminal:true,captainApp:true}}});
  const sub=await tx.subscription.create({data:{restaurantId:state.restaurantId,planId:state.planId,status:'ACTIVE',expiresAt:new Date(Date.now()+86400000)}});
  for(const appCode of ['POS','POS_ADMIN','KDS','CAPTAIN','KIOSK','KIOSK_ADMIN'])await tx.applicationEntitlement.create({data:{restaurantId:state.restaurantId,subscriptionId:sub.id,appCode,enabled:true}});
 });
 for(const type of ['POS_ADMIN','POS','KDS','CAPTAIN','KIOSK'])state.keys[type]=(await app.get(ActivationKeysService).generate({restaurantId:state.restaurantId,allowedDeviceType:type,expiresAt:new Date(Date.now()+86400000).toISOString()},actor)).code;
 fs.writeFileSync(file,JSON.stringify(state),{mode:0o600});console.log(JSON.stringify({status:'PASS',syntheticFixtureCreated:true,existingTenantsReset:false}));
 }finally{await app.close();}}
main().catch(e=>{console.log(JSON.stringify({status:'FAIL',errorType:e.constructor.name,errorCode:e.code||null}));process.exitCode=1;});
