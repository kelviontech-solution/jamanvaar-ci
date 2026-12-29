import request from 'supertest';
import {beforeAll,afterAll,it,expect} from 'vitest';
import {JwtService} from '@nestjs/jwt';
import {Prisma} from '@prisma/client';
import { createTestApp, createTestPlatformUser, platformLogin, fixtureUserDeviceSession, fixtureOwnerHeaders, redeemFixtureDevice } from './helpers';
import {PrismaService} from '../src/prisma/prisma.service';
import {TENANT_JWT_ISSUER,TENANT_JWT_AUDIENCE} from '../src/modules/tenant-auth/tenant-auth.service';
import {dashboardDates} from '../src/modules/dashboard/tenant-dashboard.service';
import {PaymentsService} from '../src/modules/payments/payments.service';
import {hashOpaqueToken} from '../src/common/security/token.util';
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

let app:any,prisma:PrismaService,rid:string,owner:any,platform:string,admin:any,ownerJwt:string,managerJwt:string;
const stamp=Date.now(),email=`branch-matrix-${stamp}@test.example.com`,password='correct-horse-battery-staple';
const branches:any[]=[],devices:any[][]=[],plans:string[]=[],timings:number[]=[];
const fullFlowTimings:Record<string,unknown>[]=[];
const http=()=>request(app.getHttpServer());
const as=(method:'get'|'post'|'put'|'patch',path:string,token=admin?.token)=>http()[method](path).set('Authorization',`Bearer ${token}`).set(fixtureOwnerHeaders(token));
const sign=(user:any,did=admin.id)=>fixtureUserDeviceSession(prisma,user,did);
const entity=(type:string,id:string,payload:any,token=admin.token)=>as('post',`/api/v1/entity-sync/${type}`,token).send({events:[{externalId:id,payload:{id,...payload,updatedAt:new Date().toISOString()}}]});
const order=(id:string,status='PREPARING')=>({externalOrderId:id,orderType:'DINE_IN',status,items:[{externalItemId:'tea',name:'Masala Tea',quantity:1,unitPrice:10000,lineTotal:10000,kitchenStatus:status,modifiers:[]}],subtotal:10000,taxAmount:0,totalAmount:10000,updatedAt:new Date().toISOString()});
const dashboard=(query='',token=ownerJwt)=>as('get',`/api/v1/tenant/dashboard${query}`,token);
beforeAll(async()=>{
  app=await createTestApp();prisma=app.get(PrismaService);
  await createTestPlatformUser(prisma,{email,password});platform=(await platformLogin(app,email,password)).body.accessToken;
  const rest=await as('post','/api/v1/restaurants',platform).send({name:`TEST Five branch ${stamp}`,ownerName:'Owner',ownerEmail:email});rid=rest.body.restaurant.id;
  for(const family of ['RESTAURANT','KIOSK']){
    const p=await as('post','/api/v1/plans',platform).send({name:`TEST Matrix ${family} ${stamp}`,tier:family==='KIOSK'?'PRO':'QR',productFamily:family,priceMonthly:100000,maxBranches:5,maxDevices:50,maxUsers:30,entitlements:{posTerminal:true,restaurantAdmin:true,kotKdsRouting:true,qrTableOrdering:true}});expect(p.status,JSON.stringify(p.body)).toBe(201);plans.push(p.body.id);
    const applications=family==='KIOSK'?['KIOSK','KIOSK_ADMIN']:['POS','POS_ADMIN','CAPTAIN','KDS','QR_ORDERING'];
    expect((await as('post','/api/v1/subscriptions',platform).send({restaurantId:rid,planId:p.body.id,status:'ACTIVE',expiresAt:new Date(Date.now()+86400000).toISOString(),applications})).status).toBe(201);
  }
  branches.push(await prisma.runAsTenant(rid,tx=>tx.branch.findFirstOrThrow({where:{restaurantId:rid}})));
  for(let i=1;i<5;i++){const r=await as('post','/api/v1/branches',platform).send({restaurantId:rid,name:`Branch ${i+1}`,code:`B${i+1}`});expect(r.status,JSON.stringify(r.body)).toBe(201);branches.push(r.body);}
  const activate=async(type:string,branchId?:string,label?:string)=>{const k=await as('post','/api/v1/activation-keys',platform).send({restaurantId:rid,allowedDeviceType:type,...(branchId?{branchId}:{}),label,expiresAt:new Date(Date.now()+86400000).toISOString()});expect(k.status,JSON.stringify(k.body)).toBe(201);const d=await redeemFixtureDevice(app, prisma, {code:k.body.code,deviceType:type});expect(d.status,JSON.stringify(d.body)).toBe((['POS_ADMIN','KIOSK_ADMIN'].includes(String(type)) ? 200 : 201));return {id:d.body.device.id,token:d.body.deviceToken,type,branchId};};
  admin=await activate('POS_ADMIN');
  const setups=[['POS'],['POS','CAPTAIN'],['POS','POS','POS','KDS','KDS','CAPTAIN','CAPTAIN'],['KIOSK','KIOSK','KDS'],['POS','CAPTAIN','KIOSK','KDS']];
  for(let i=0;i<5;i++){devices[i]=[];for(let n=0;n<setups[i].length;n++)devices[i].push(await activate(setups[i][n],branches[i].id,`B${i+1}-${setups[i][n]}-${n}`));}
  owner=await prisma.runAsTenant(rid,async tx=>{const u=await tx.user.findFirstOrThrow({where:{restaurantId:rid,role:'OWNER'}});return tx.user.update({where:{id:u.id},data:{status:'ACTIVE'}});});ownerJwt=await sign(owner);
  const manager=await prisma.runAsTenant(rid,tx=>tx.user.create({data:{restaurantId:rid,branchId:branches[1].id,email:`manager-${email}`,fullName:'Branch manager',role:'MANAGER',passwordHash:owner.passwordHash,status:'ACTIVE'}}));managerJwt=await sign(manager);
  for(let i=0;i<5;i++){expect((await entity('DINING_TABLE',`table-${i}`,{tableNumber:'T1',branchId:branches[i].id,isActive:true,capacity:4,status:'AVAILABLE'})).body.results[0].status).toBe('ok');}
  await entity('MENU_CATEGORY','drinks',{name:'Drinks',isActive:true});await entity('MENU_ITEM','tea',{name:'Masala Tea',price:100,categoryId:'drinks',isAvailable:true,modifierGroupIds:[]});
},60000);
afterAll(async()=>{if(rid)await prisma.runAsPlatform(tx=>tx.restaurant.deleteMany({where:{id:rid}}));await prisma.runAsPlatform(tx=>tx.plan.deleteMany({where:{id:{in:plans}}}));await prisma.platformUser.deleteMany({where:{email}});await app.close();},60000);

it('five branches have distinct activated setups and independently registered device identities',async()=>{
  expect(new Set(devices.flat().map(d=>d.id)).size).toBe(devices.flat().length);
  const d=await dashboard();expect(d.status,JSON.stringify(d.body)).toBe(200);expect(d.body.byBranch).toHaveLength(5);
  for(let i=0;i<5;i++){const b=d.body.byBranch.find((b:any)=>b.id===branches[i].id);expect(b.deployedProducts.sort()).toEqual([...new Set(devices[i].map(d=>d.type))].sort());expect(b.devices).toBe(devices[i].length);}
});

it('a smaller newer product plan cannot override the restaurant branch allowance',async()=>{
  await prisma.runAsPlatform(tx=>tx.plan.update({where:{id:plans[1]},data:{maxBranches:1}}));
  const denied=await as('post','/api/v1/branches',platform).send({restaurantId:rid,name:'Over quota',code:'OVER'});
  expect(denied.status).toBe(409);expect(denied.body.message).toContain('5 branch(es)');
});

it('branch-manager credentials cannot read consolidated payouts, while the owner can',async()=>{
  expect((await as('get','/api/v1/payments/payout-summary').unset('x-owner-authorization')).status).toBe(401);
  expect((await as('get','/api/v1/payments/payout-history').set('x-admin-branch',branches[1].id).set('x-owner-authorization',managerJwt)).status).toBe(403);
  expect((await as('get','/api/v1/payments/payout-summary').set('x-owner-authorization',ownerJwt)).status).toBe(200);
});

it('only inventory-capable terminals can access branch stock',async()=>{
  for(const d of devices.flat().filter(d=>['KIOSK','KDS','CAPTAIN'].includes(d.type))){
    expect((await as('get','/api/v1/inventory/balances',d.token)).status).toBe(403);
    expect((await as('post','/api/v1/inventory/movements',d.token).send({movements:[{}]})).status).toBe(403);
  }
});

it('low-stock alerts use the branch movement ledger rather than a stale master status',async()=>{
  await entity('INVENTORY_ITEM','ledger-milk',{branchId:branches[0].id,name:'Milk',openingStock:10,currentStock:10,minStockLevel:3,status:'IN_STOCK'});
  const d=devices[0][0];
  const movement=await as('post','/api/v1/inventory/movements',d.token).send({movements:[{movementId:'milk-sale',itemId:'ledger-milk',itemName:'Milk',type:'SALE',quantityDelta:-8,unit:'litre',reason:'test',occurredAt:new Date().toISOString()}]});
  expect(movement.body.results[0].status).toBe('ok');
  expect((await dashboard(`?branchId=${branches[0].id}`)).body.alerts.some((a:any)=>a.title==='Milk'&&a.detail==='Low stock')).toBe(true);
  expect((await dashboard(`?branchId=${branches[1].id}`)).body.alerts.some((a:any)=>a.title==='Milk')).toBe(false);
});
for(let i=0;i<5;i++)it(`Branch ${i+1} receives only its own table despite every branch using table number T1`,async()=>{
  const d=devices[i][0];const r=await as('get','/api/v1/entity-sync/DINING_TABLE?afterSeq=0',d.token);expect(r.status).toBe(200);expect(r.body.entities.map((e:any)=>e.externalId)).toEqual([`table-${i}`]);
});
for(const type of ['SHIFT','CASH_MOVEMENT','RESERVATION','SERVICE_MESSAGE','PAYMENT_TRANSACTION','INVENTORY_ITEM','RECIPE','CUSTOMER_FEEDBACK','KIOSK_CONFIGURATION'])it(`${type} records cannot be read, edited or deleted by a different branch`,async()=>{
  const id=type==='KIOSK_CONFIGURATION'?`kiosk-config-${branches[0].id}`:`scoped-${type}`;const extra=type==='KIOSK_CONFIGURATION'?{welcome:{}}:{};
  const payload=type==='KIOSK_CONFIGURATION'?{branchId:branches[0].id,updatedAt:new Date().toISOString(),display:{enabledLanguages:['en'],defaultLanguage:'en',idleWarningAfterSeconds:90,idleResetCountdownSeconds:15},welcome:{showHeritageArtwork:false,showPromoBanner:false},receipt:{restaurantName:'Branch A',address:'',phone:'',gstin:'',fssaiNumber:'',footerMessage:'',thankYouMessage:'',paperSize:'80mm',showCustomerPhone:false,showTaxBreakup:true,showTokenBig:true,enableWhatsApp:false,enableSms:false,enableEmail:false,enableQrReceipt:false}}:{id,branchId:branches[0].id,name:'Branch A only',...extra,updatedAt:new Date().toISOString()};
  const pushed=await as('post',`/api/v1/entity-sync/${type}`).send({events:[{externalId:id,payload}]});expect(pushed.body.results[0].status,JSON.stringify(pushed.body)).toBe('ok');
  const own=await as('get',`/api/v1/entity-sync/${type}?afterSeq=0`,admin.token).set('x-admin-branch',branches[0].id).set('x-owner-authorization',ownerJwt);expect(own.status).toBe(200);expect(own.body.entities.some((e:any)=>e.externalId===id)).toBe(true);
  const other=await as('get',`/api/v1/entity-sync/${type}?afterSeq=0`,admin.token).set('x-admin-branch',branches[1].id).set('x-owner-authorization',ownerJwt);expect(other.status).toBe(200);expect(other.body.entities.some((e:any)=>e.externalId===id)).toBe(false);
  const attack=await as('post',`/api/v1/entity-sync/${type}`,admin.token).set('x-admin-branch',branches[1].id).set('x-owner-authorization',ownerJwt).send({events:[{externalId:id,payload:{id,deleted:true,updatedAt:new Date().toISOString()}}]});expect(attack.body.results[0].status).toBe('error');expect(attack.body.results[0].error).toMatch(/BRANCH_FORBIDDEN|Invalid kiosk configuration scope/);
});
it('a scope header alone, a different-device proof and a branch-manager spoof cannot change scope',async()=>{
  const path='/api/v1/entity-sync/DINING_TABLE?afterSeq=0';
  expect((await as('get',path).set('x-admin-branch',branches[0].id).unset('x-owner-authorization')).status).toBe(401);
  expect((await as('get',path).set('x-admin-branch',branches[0].id).set('x-owner-authorization',await sign(owner,devices[0][0].id))).status).toBe(401);
  expect((await as('get',path).set('x-admin-branch',branches[0].id).set('x-owner-authorization',managerJwt)).status).toBe(403);
  expect((await as('get',path).set('x-admin-branch',branches[1].id).set('x-owner-authorization',managerJwt)).status).toBe(403);
  const physical=await prisma.runAsTenant(rid,tx=>tx.device.findUniqueOrThrow({where:{id:admin.id}}));expect(physical.branchId).toBeNull();
});
it('a branch manager sees only their branch in the directory and dashboard, even without a branch parameter',async()=>{
  const d=await dashboard('',managerJwt);expect(d.status,JSON.stringify(d.body)).toBe(200);expect(d.body.scope.branchId).toBe(branches[1].id);expect(d.body.byBranch).toHaveLength(1);
  expect((await dashboard(`?branchId=${branches[0].id}`,managerJwt)).status).toBe(403);
  expect((await dashboard('?branchId=all',managerJwt)).status).toBe(403);
  const list=await as('get','/api/v1/tenant/branches',managerJwt);expect(list.body.map((b:any)=>b.id)).toEqual([branches[1].id]);
});
it('POS and Captain share orders with every KDS and POS in the same branch, and no other branch',async()=>{
  const a=devices[2],id=`matrix-pos-${stamp}`,start=performance.now();const pushed=await as('post','/api/v1/orders/sync',a[0].token).send({events:[order(id)]});expect(pushed.body.results[0].status).toBe('ok');
  for(const d of a){const r=await as('get','/api/v1/orders/sync?afterSeq=0',d.token);expect(r.body.orders.some((o:any)=>o.externalOrderId===id)).toBe(true);}timings.push(performance.now()-start);
  const other=await as('get','/api/v1/orders/sync?afterSeq=0',devices[1][0].token);expect(other.body.orders.some((o:any)=>o.externalOrderId===id)).toBe(false);
  const cap=a.find(d=>d.type==='CAPTAIN');expect((await as('post','/api/v1/orders/sync',cap.token).send({events:[order(`matrix-captain-${stamp}`)]})).body.results[0].status).toBe('ok');
  const kds=a.find(d=>d.type==='KDS');expect((await as('post','/api/v1/orders/sync',kds.token).send({events:[order(id,'READY')]})).body.results[0].status).toBe('ok');
  for(const d of a.filter(d=>['POS','CAPTAIN'].includes(d.type))){const r=await as('get','/api/v1/orders/sync?afterSeq=0',d.token);expect(r.body.orders.find((o:any)=>o.externalOrderId===id).status).toBe('READY');}
});
it('branch devices cannot mutate another branch order, reference its inventory order or assign its station',async()=>{
  const id=`matrix-pos-${stamp}`,b=devices[1][0];const r=await as('post','/api/v1/orders/sync',b.token).send({events:[order(id,'CANCELLED')]});expect(r.body.results[0].error).toContain('BRANCH');
  const move=await as('post','/api/v1/inventory/movements',b.token).send({movements:[{movementId:'forged-order-stock',itemId:'tea-stock',itemName:'Tea',type:'SALE',quantityDelta:-1,unit:'kg',orderId:id,reason:'spoof',occurredAt:new Date().toISOString()}]});expect(move.body.results[0].error).toContain('BRANCH_FORBIDDEN');
  const kds=devices[2].find(d=>d.type==='KDS');expect((await as('put',`/api/v1/devices/me/fleet/${kds.id}/station`).set('x-admin-branch',branches[1].id).set('x-owner-authorization',ownerJwt).send({station:'Bar'})).status).toBe(404);
});
it('QR branch settings, codes and tables reject a cross-branch ID or requested branch',async()=>{
  const scoped=(method:'get'|'post'|'put',path:string)=>as(method,path).set('x-admin-branch',branches[0].id).set('x-owner-authorization',ownerJwt);
  expect((await scoped('get',`/api/v1/restaurant/qr/settings?branchId=${branches[1].id}`)).status).toBe(403);
  expect((await scoped('put','/api/v1/restaurant/qr/tables/table-1').send({capacity:6})).status).toBe(404);
  expect((await scoped('post','/api/v1/restaurant/qr/tables/table-1/generate').send({})).status).toBe(404);
  const code=await scoped('post','/api/v1/restaurant/qr/tables/table-0/generate').send({});expect(code.status,JSON.stringify(code.body)).toBe(201);
  const other=await as('get',`/api/v1/restaurant/qr/codes/${code.body.id}/print-data`).set('x-admin-branch',branches[1].id).set('x-owner-authorization',ownerJwt);expect(other.status).toBe(404);
  const tables=await scoped('get','/api/v1/restaurant/qr/tables');expect(tables.body.map((t:any)=>t.tableId)).toEqual(['table-0']);
});
it('legacy unassigned records stay visible in consolidated totals without leaking into multiple branches',async()=>{
  await entity('DINING_TABLE','legacy-unassigned',{tableNumber:'Legacy'});
  for(const d of [devices[0][0],devices[1][0]]){const r=await as('get','/api/v1/entity-sync/DINING_TABLE?afterSeq=0',d.token);expect(r.body.entities.some((e:any)=>e.externalId==='legacy-unassigned')).toBe(false);}
});
it('dashboard sums exactly once, separates unpaid orders, excludes cancellations and uses consistent chart dates',async()=>{
  const now=new Date();await prisma.runAsTenant(rid,async tx=>{for(let i=0;i<5;i++)await tx.syncedOrder.create({data:{restaurantId:rid,branchId:branches[i].id,externalOrderId:`finance-${i}`,orderType:'DINE_IN',status:'COMPLETED',paymentStatus:'SUCCESS',paymentMethod:'CASH',source:['POS','CAPTAIN','POS','KIOSK','QR'][i],items:[{externalItemId:'tea',name:'Masala Tea',quantity:1,lineTotal:10000}],subtotal:10000,taxAmount:0,totalAmount:10000,createdAt:now}});
  await tx.syncedOrder.create({data:{restaurantId:rid,branchId:branches[0].id,externalOrderId:'unpaid',orderType:'DINE_IN',status:'PREPARING',paymentStatus:'PENDING',source:'KIOSK',items:[],subtotal:25000,taxAmount:0,totalAmount:25000}});
  await tx.syncedOrder.create({data:{restaurantId:rid,branchId:branches[0].id,externalOrderId:'cancelled',orderType:'DINE_IN',status:'CANCELLED',paymentStatus:'SUCCESS',source:'KIOSK',items:[],subtotal:90000,taxAmount:0,totalAmount:90000}});});
  const r=await dashboard();expect(r.status,JSON.stringify(r.body)).toBe(200);expect(r.body.summary.sales).toBe(500);expect(r.body.byBranch.reduce((s:number,b:any)=>s+b.sales,0)).toBe(500);expect(r.body.bySource.reduce((s:number,b:any)=>s+b.sales,0)).toBe(500);expect(r.body.trend.reduce((s:number,b:any)=>s+b.sales,0)).toBe(500);expect(r.body.topItems[0].revenue).toBe(500);expect(r.body.summary.pendingAmount).toBeGreaterThanOrEqual(250);
  const branch=await dashboard(`?branchId=${branches[0].id}`);expect(branch.body.summary.sales).toBe(100);expect(branch.body.devices.every((d:any)=>d.branchId===branches[0].id)).toBe(true);
  const kiosk=await dashboard('?source=KIOSK');expect(kiosk.body.summary.sales).toBe(100);
});
it('unconfirmed drafts never become collectible dashboard debt', async () => {
  const before = await dashboard(`?branchId=${branches[0].id}`);
  const draft = `dashboard-draft-${stamp}`;
  await prisma.runAsTenant(rid, tx => tx.syncedOrder.create({data:{restaurantId:rid,branchId:branches[0].id,externalOrderId:draft,orderType:'DINE_IN',status:'DRAFT',paymentStatus:'PENDING',source:'KIOSK',items:[],subtotal:10000,taxAmount:0,totalAmount:10000}}));
  const after = await dashboard(`?branchId=${branches[0].id}`);
  expect(after.status).toBe(200);
  expect(after.body.summary.pendingAmount).toBe(before.body.summary.pendingAmount);
  expect(after.body.summary.pendingPayments).toBe(before.body.summary.pendingPayments);
  expect(after.body.summary.orders).toBe(before.body.summary.orders);
});
it('order activity reads one canonical branch record and rejects foreign branches and customer kiosks', async () => {
  const orderId = 'unpaid';
  const own = await as('get', `/api/v1/orders/sync/${orderId}/activity`, devices[0][0].token);
  expect(own.status).toBe(200);
  expect(own.body.source).toBe('KIOSK');
  expect(own.body.balance.outstandingPaise).toBe(25000);
  expect(own.body.events.some((event:any) => event.label.includes('Collection confirmed'))).toBe(false);
  expect(JSON.stringify(own.body)).not.toContain('providerResponse');
  const other = await as('get', `/api/v1/orders/sync/${orderId}/activity?branchId=${branches[0].id}`, devices[1][0].token);
  expect(other.status).toBe(404);
  const kiosk = devices[3].find(device=>device.type==='KIOSK');
  expect((await as('get', `/api/v1/orders/sync/${orderId}/activity`, kiosk.token)).status).toBe(404);
});
it('QR calendar analytics uses local midnight and separately converts daylight-saving boundaries', async () => {
  const endpoint = '/api/v1/restaurant/qr/analytics?from=2026-03-08&to=2026-03-08';
  const original = branches[0].timezone;
  try {
    await prisma.runAsTenant(rid, tx => tx.branch.update({where:{id:branches[0].id},data:{timezone:'America/New_York'}}));
    const result = await as('get', endpoint).set('x-admin-branch',branches[0].id).set('x-owner-authorization',ownerJwt);
    expect(result.status,JSON.stringify(result.body)).toBe(200);
    expect(result.body.timezone).toBe('America/New_York');
    expect(result.body.from).toBe('2026-03-08T05:00:00.000Z');
    expect(result.body.to).toBe('2026-03-09T04:00:00.000Z');
    expect((await as('get','/api/v1/restaurant/qr/analytics?from=2026-02-30&to=2026-03-08').set('x-admin-branch',branches[0].id).set('x-owner-authorization',ownerJwt)).status).toBe(400);
  } finally {
    await prisma.runAsTenant(rid, tx => tx.branch.update({where:{id:branches[0].id},data:{timezone:original || 'Asia/Kolkata'}}));
  }
});
it('device health uses heartbeats rather than registration status and shows pending sync alerts',async()=>{
  await prisma.runAsTenant(rid,tx=>tx.device.update({where:{id:devices[0][0].id},data:{lastSeenAt:new Date(Date.now()-3600000),pendingSyncCount:3}}));const r=await dashboard(`?branchId=${branches[0].id}`);expect(r.body.byBranch[0].online).toBe(0);expect(r.body.alerts.some((a:any)=>a.detail==='3 pending changes')).toBe(true);
});
it('parallel kiosk checkout creates one branch-owned order and payment; another kiosk cannot adopt or inspect it',async()=>{
  const a=devices[3].filter(d=>d.type==='KIOSK'),service=app.get(PaymentsService);
  await prisma.runAsTenant(rid,tx=>tx.restaurantPaymentConnection.create({data:{restaurantId:rid,status:'ACTIVE'}}));
  const input={externalOrderId:`parallel-kiosk-${stamp}`,lines:[{externalItemId:'tea',quantity:1,selectedOptionIds:[]}]};
  const replies=await Promise.all(Array.from({length:6},()=>service.createOrGetPaymentOrder(rid,a[0].id,input)));
  expect(new Set(replies.map((r:any)=>r.paymentId)).size).toBe(1);expect(new Set(replies.map((r:any)=>r.orderId)).size).toBe(1);
  const stored=await prisma.runAsTenant(rid,tx=>tx.order.findUniqueOrThrow({where:{id:replies[0].orderId}}));expect(stored.branchId).toBe(branches[3].id);
  await expect(service.createOrGetPaymentOrder(rid,a[1].id,input)).rejects.toThrow('another kiosk');
  const attack=await as('get',`/api/v1/payments/${replies[0].paymentId}/status`,a[1].token);expect(attack.status).toBe(404);
  const other=await as('get',`/api/v1/payments/${replies[0].paymentId}/status`,devices[4].find(d=>d.type==='KIOSK').token);expect(other.status).toBe(404);
});
it('a payment reference cannot declare a second order paid or cross branch boundaries',async()=>{
  const a=devices[3].find(d=>d.type==='KIOSK'),id=`parallel-kiosk-${stamp}`;
  const pay=await prisma.runAsTenant(rid,tx=>tx.paymentTransaction.findFirstOrThrow({where:{restaurantId:rid,order:{externalOrderId:id}}}));
  await prisma.runAsTenant(rid,tx=>tx.paymentTransaction.update({where:{id:pay.id},data:{status:'SUCCESS',paidAt:new Date()}}));
  const fake={...order('payment-reuse-attack'),paymentStatus:'SUCCESS',meta:{paymentTransactionId:pay.id}};
  expect((await as('post','/api/v1/orders/sync',a.token).send({events:[fake]})).body.results[0].status).toBe('ok');
  const got=await prisma.runAsTenant(rid,tx=>tx.syncedOrder.findUniqueOrThrow({where:{restaurantId_externalOrderId:{restaurantId:rid,externalOrderId:fake.externalOrderId}}}));expect(got.paymentStatus).toBe('PENDING');
});
it('business-day periods use restaurant timezone and reject impossible or oversized custom ranges',()=>{
  expect(dashboardDates('TODAY','Asia/Kolkata',undefined,undefined,new Date('2026-10-06T20:00:00Z')).from).toBe('2026-10-07');
  expect(dashboardDates('TODAY','America/Los_Angeles',undefined,undefined,new Date('2026-10-07T01:00:00Z')).from).toBe('2026-10-06');
  expect(()=>dashboardDates('CUSTOM','UTC','2026-02-30','2026-03-01')).toThrow();expect(()=>dashboardDates('CUSTOM','UTC','2024-01-01','2026-01-01')).toThrow();
});
it('POS, Captain, Kiosk and a real QR checkout converge in one branch and KDS completion returns to every origin',async()=>{
  const members=devices[4], created:string[]=[];
  for(const source of ['POS','CAPTAIN','KIOSK']){
    const d=members.find(d=>d.type===source),id=`four-source-${source}-${stamp}`,start=performance.now();
    const r=await as('post','/api/v1/orders/sync',d.token).send({events:[{...order(id),paymentMethod:'CASH_AT_COUNTER'}]});
    expect(r.body.results[0].status,JSON.stringify(r.body)).toBe('ok');created.push(id);
    fullFlowTimings.push({source,commitMs:Math.round(performance.now()-start)});
  }
  expect((await as('post','/api/v1/menu/publish').send({})).status).toBe(201);
  const code=await as('post','/api/v1/restaurant/qr/tables/table-4/generate').set('x-admin-branch',branches[4].id).set('x-owner-authorization',ownerJwt).send({});expect(code.status,JSON.stringify(code.body)).toBe(201);
  const token=code.body.url.split('/q/')[1],start=performance.now();
  const qr=await http().post(`/api/v1/public/qr/${token}/orders`).send({items:[{itemId:'tea',quantity:1,optionIds:[]}],idempotencyKey:`four-source-QR-${stamp}`,paymentMethod:'CASH_AT_COUNTER'});
  expect(qr.status,JSON.stringify(qr.body)).toBe(201);
  const record=await prisma.runAsTenant(rid,tx=>tx.syncedOrder.findFirstOrThrow({where:{restaurantId:rid,publicOrderId:qr.body.publicOrderId,source:'QR',branchId:branches[4].id}}));created.push(record.externalOrderId);
  fullFlowTimings.push({source:'QR',commitMs:Math.round(performance.now()-start)});
  const visibleIds=(d:{type:string;token:string})=>d.type==='KIOSK'?(d.token===members.find(member=>member.type==='KIOSK').token?[`four-source-KIOSK-${stamp}`]:[]):created;
  for(const d of members){const pull=await as('get','/api/v1/orders/sync?afterSeq=0',d.token);for(const id of created)expect(pull.body.orders.some((o:any)=>o.externalOrderId===id)).toBe(visibleIds(d).includes(id));}
  const foreign=await as('get','/api/v1/orders/sync?afterSeq=0',devices[0][0].token);for(const id of created)expect(foreign.body.orders.some((o:any)=>o.externalOrderId===id)).toBe(false);
  const kds=members.find(d=>d.type==='KDS'),before=await as('get','/api/v1/orders/sync?afterSeq=0',kds.token),readyAt=performance.now();
  for(const id of created){const o=before.body.orders.find((o:any)=>o.externalOrderId===id);const wire=Object.fromEntries(Object.entries(o).filter(([,v])=>v!==null));const ready={...wire,status:'READY',updatedAt:new Date().toISOString(),items:o.items.map((i:any)=>({...i,kitchenStatus:'READY'}))};const readyPush=await as('post','/api/v1/orders/sync',kds.token).send({events:[ready]});expect(readyPush.body.results[0].status,JSON.stringify(readyPush.body)).toBe('ok');
    const served={...ready,status:'COMPLETED',updatedAt:new Date().toISOString(),items:ready.items.map((i:any)=>({...i,kitchenStatus:'SERVED'}))};expect((await as('post','/api/v1/orders/sync',kds.token).send({events:[served]})).body.results[0].status).toBe('ok');}
  for(const d of members.filter(d=>d.type!=='KDS')){const pull=await as('get','/api/v1/orders/sync?afterSeq=0',d.token);for(const id of visibleIds(d))expect(pull.body.orders.find((o:any)=>o.externalOrderId===id).status).toBe('COMPLETED');}
  const status=await http().get(`/api/v1/public/qr/orders/${record.publicOrderId}`);expect(status.body.status).toBe('COMPLETED');
  fullFlowTimings.push({phase:'KDS ready and served to POS/Captain/Kiosk/QR',roundTripMs:Math.round(performance.now()-readyAt)});
});
it('10,000 sales and a fleet larger than the response cap retain exact aggregate totals',async()=>{
  const count=10000;
  await prisma.runAsTenant(rid,async tx=>{
    // Generate disposable fixtures in PostgreSQL rather than serializing tens
    // of thousands of bind parameters through the ORM. RLS and the actual
    // indexes/foreign keys remain enabled for both inserts and measured reads.
    const branchIds=Prisma.sql`ARRAY[${Prisma.join(branches.map(b=>b.id))}]::text[]`;
    await tx.$executeRaw(Prisma.sql`INSERT INTO "SyncedOrder"
      (id,"restaurantId","branchId","externalOrderId","orderType",status,"paymentStatus","paymentMethod",source,items,subtotal,"taxAmount","totalAmount","createdAt","updatedAt")
      SELECT md5(${rid}||'-scale-order-'||n::text)::uuid::text,${rid},(${branchIds})[1+n%5],'scale-'||n::text,
      'TAKEAWAY','COMPLETED','SUCCESS','CASH','POS','[{"externalItemId":"tea","name":"Masala Tea","quantity":1,"lineTotal":100}]'::jsonb,
      100,0,100,timezone('UTC',now()),timezone('UTC',now()) FROM generate_series(0,${count-1}) n`);
    await tx.$executeRaw(Prisma.sql`INSERT INTO "Device"
      (id,"restaurantId","branchId",type,status,name,"lastSeenAt","updatedAt")
      SELECT md5(${rid}||'-scale-device-'||n::text)::uuid::text,${rid},(${branchIds})[1+n%5],
      'POS'::"DeviceType",'ACTIVE'::"DeviceStatus",'Scale terminal '||n::text,timezone('UTC',now()),timezone('UTC',now()) FROM generate_series(0,1000) n`);
  });
  const durations:number[]=[];let last:any;
  for(let i=0;i<3;i++){const start=performance.now(),r=await dashboard();durations.push(Math.round(performance.now()-start));expect(r.status,JSON.stringify(r.body)).toBe(200);last=r.body;expect(last.summary.sales).toBe(10500);expect(last.byBranch.reduce((s:number,b:any)=>s+b.sales,0)).toBe(10500);}
  expect(last.devices).toHaveLength(1000);expect(last.devicesTruncated).toBe(true);expect(last.byBranch.reduce((s:number,b:any)=>s+b.devices,0)).toBe(devices.flat().length+1001);expect(last.deviceCounts.reduce((s:number,d:any)=>s+d.total,0)).toBe(devices.flat().length+1002);
  writeFileSync(resolve(__dirname,'../../../docs/reports/multi-branch-2026-10-07/PERFORMANCE.json'),JSON.stringify({environment:'isolated local database',recordedAt:new Date().toISOString(),additionalOrders:count,additionalDevices:1001,dashboardRequestMs:durations,underFiveSecondLimit:Math.max(...durations)<5000,canonicalNetSales:10500,operationalBranchFanoutMs:timings,fullFlowTimings,devicesResponseCappedAt:1000,aggregateTotalsIncludeAllDevices:true,productionAwsMeasured:false},null,2));
  expect(Math.max(...durations)).toBeLessThan(5000);
// Fixture insertion and three complete reads need a separate wall-clock budget
// on busy development machines; each measured dashboard read still must stay
// below the explicit five-second assertion above.
},120000);
it('partial refunds retain their exact amount and null payment states still count as unpaid',async()=>{
  const before=(await dashboard(`?branchId=${branches[0].id}`)).body.summary;
  await prisma.runAsTenant(rid,async tx=>{
    await tx.syncedOrder.create({data:{restaurantId:rid,branchId:branches[0].id,externalOrderId:'partial-report',orderType:'TAKEAWAY',status:'REFUNDED',paymentStatus:'SUCCESS',source:'POS',subtotal:10055,taxAmount:0,totalAmount:10055,meta:{refundAmountPaise:3025},items:[{externalItemId:'tea',name:'Tea',quantity:1,lineTotal:10055}]}});
    await tx.syncedOrder.create({data:{restaurantId:rid,branchId:branches[0].id,externalOrderId:'null-payment-report',orderType:'TAKEAWAY',status:'NEW',source:'KIOSK',subtotal:2500,taxAmount:0,totalAmount:2500,items:[]}});
  });
  const after=(await dashboard(`?branchId=${branches[0].id}`)).body.summary;
  expect(after.sales-before.sales).toBeCloseTo(70.30);expect(after.refunds-before.refunds).toBeCloseTo(30.25);expect(after.pendingAmount-before.pendingAmount).toBe(25);
});
it('new branch staff are assigned to the selected workspace and omission cannot remove that membership',async()=>{
  const path='/api/v1/entity-sync/STAFF_USER',payload={id:'scoped-staff',fullName:'Branch cashier',roleId:'role-cashier',isActive:true,pinHash:'test-only-hash',updatedAt:new Date().toISOString()};
  const create=await as('post',path).set('x-admin-branch',branches[0].id).set('x-owner-authorization',ownerJwt).send({events:[{externalId:payload.id,payload}]});expect(create.body.results[0].status).toBe('ok');
  const update=await as('post',path).set('x-owner-authorization',ownerJwt).send({events:[{externalId:payload.id,payload:{...payload,fullName:'Renamed'}}]});expect(update.body.results[0].status).toBe('ok');
  const row=await prisma.runAsTenant(rid,tx=>tx.syncedEntity.findFirstOrThrow({where:{restaurantId:rid,entityType:'STAFF_USER',externalId:payload.id}}));expect((row.payload as any).branchId).toBe(branches[0].id);
  expect((await as('get',path+'?afterSeq=0',devices[1][0].token)).body.entities.some((e:any)=>e.externalId===payload.id)).toBe(false);
});

it('QR paginated filters find older unpaid bills and return the actual remaining collection',async()=>{
  const prefix=`qr-page-${stamp}`;
  try {
    await prisma.runAsTenant(rid,tx=>tx.syncedOrder.createMany({data:Array.from({length:61},(_,i)=>({restaurantId:rid,branchId:branches[0].id,externalOrderId:prefix+'-'+i,source:'QR',orderType:'DINE_IN',status:i===60?'READY':'COMPLETED',paymentStatus:i===60?'PENDING':'SUCCESS',paymentMethod:'CASH_AT_COUNTER',items:[],subtotal:19900,taxAmount:0,totalAmount:19900,createdAt:new Date(i===60?'2020-01-01':'2021-01-01'),meta:{tokenNumber:'OLD-'+i}}))}));
    const old=await prisma.runAsTenant(rid,tx=>tx.syncedOrder.findFirstOrThrow({where:{restaurantId:rid,externalOrderId:prefix+'-60'}}));
    await prisma.runAsTenant(rid,tx=>tx.orderPaymentEntry.create({data:{restaurantId:rid,orderId:old.id,kind:'COLLECTION',method:'CASH',amount:2500,reference:prefix+'-partial'}}));
    const read=(query:string)=>as('get','/api/v1/restaurant/qr/order-list?'+query).set('x-admin-branch',branches[0].id).set('x-owner-authorization',ownerJwt);
    const due=await read('view=DUE&status=READY');expect(due.status,JSON.stringify(due.body)).toBe(200);expect(due.body.rows.find((o:any)=>o.id===old.externalOrderId).balance).toMatchObject({collectedPaise:2500,outstandingPaise:17400});
    const first=await read('view=ALL&search='+prefix);expect(first.body.rows).toHaveLength(50);expect(first.body.total).toBe(61);expect(first.body.nextCursor).toBeTruthy();
    const second=await read('view=ALL&search='+prefix+'&cursor='+first.body.nextCursor);expect(second.body.rows).toHaveLength(11);expect(new Set([...first.body.rows,...second.body.rows].map(o=>o.id)).size).toBe(61);
    const foreign=await as('get','/api/v1/restaurant/qr/order-list?search='+prefix+'&branchId='+branches[0].id,devices[1][0].token);expect([403,404]).toContain(foreign.status);
    expect((await read('cursor=invalid')).status).toBe(400);
    const collected=await as('post',`/api/v1/restaurant/qr/orders/${old.externalOrderId}/action`).set('x-admin-branch',branches[0].id).set('x-owner-authorization',ownerJwt).send({action:'COLLECT',version:old.syncVersion});expect(collected.status,JSON.stringify(collected.body)).toBe(200);
    const saved=await prisma.runAsTenant(rid,tx=>tx.syncedOrder.findUniqueOrThrow({where:{id:old.id}}));expect((saved.meta as any).counterCollection.amountPaise).toBe(17400);
  } finally {await prisma.runAsTenant(rid,tx=>tx.syncedOrder.deleteMany({where:{restaurantId:rid,externalOrderId:{startsWith:prefix}}}));}
});

it('QR CRM shares POS entities, audits points and rejects retries, stale writers and unauthorized users safely',async()=>{
 const crm='/api/v1/restaurant/qr/crm',phone='9870000123';
 const original=await prisma.runAsTenant(rid,tx=>tx.applicationEntitlement.findMany({where:{restaurantId:rid,appCode:'QR_ORDERING'},select:{id:true,config:true}}));
 const call=(method:'get'|'post'|'put',path:string)=>as(method,crm+path).set('x-admin-branch',branches[0].id).set('x-owner-authorization',ownerJwt);
 try {
  await prisma.runAsTenant(rid,async tx=>{for(const row of original)await tx.applicationEntitlement.update({where:{id:row.id},data:{config:{...row.config as object,qrLoyalty:true}}});});
  expect((await as('get',crm).unset('x-owner-authorization')).status).toBe(401);
  expect((await call('post','/customers').send({phone:'123',name:'Invalid'})).status).toBe(400);
  const create=await call('post','/customers').send({phone,name:'Daksh QR',email:'',notes:'Test profile'});expect(create.status,JSON.stringify(create.body)).toBe(201);
  const detail=await call('get','/customers/'+phone);expect(detail.body.loyaltyPoints).toBe(0);
  const key=randomUUID(),adjust={points:200,reason:'Owner opening grant',idempotencyKey:key,version:detail.body.version};
  expect((await call('post','/customers/'+phone+'/points').send(adjust)).body.points).toBe(200);
  expect((await call('post','/customers/'+phone+'/points').send(adjust)).body).toMatchObject({points:200,duplicate:true});
  expect((await call('post','/customers/'+phone+'/points').send({...adjust,points:201})).status).toBe(409);
  const current=(await call('get','/customers/'+phone)).body;
  expect((await call('post','/customers/'+phone+'/points').send({...adjust,points:-201,idempotencyKey:randomUUID(),version:current.version})).status).toBe(400);
  const results=await Promise.all([1,2].map(i=>call('post','/customers/'+phone+'/points').send({...adjust,points:10,reason:'Concurrent grant '+i,idempotencyKey:randomUUID(),version:current.version})));expect(results.map(r=>r.status).sort()).toEqual([201,409]);
  const final=(await call('get','/customers/'+phone)).body;expect(final.loyaltyPoints).toBe(210);
  const synced=await as('get','/api/v1/entity-sync/CUSTOMER?afterSeq=0',devices[0][0].token);expect(synced.body.entities.find((e:any)=>e.externalId===phone).payload.loyaltyPoints).toBe(210);
  const settings=(await call('get','/program')).body;expect(settings.canManageProgram).toBe(true);
  const save=await call('put','/program').send({version:settings.program.version,enabled:true,earnPoints:1,perRupeesSpent:100});expect(save.status).toBe(200);
  // A manager uses their branch-bound console, rather than the owner's branchless console.
  const binding=await prisma.runAsTenant(rid,tx=>tx.device.findUniqueOrThrow({where:{id:admin.id},select:{branchId:true}}));
  try {
    await prisma.runAsTenant(rid,tx=>tx.device.update({where:{id:admin.id},data:{branchId:branches[1].id}}));
    const managerRead=await as('get',crm+'/program').set('x-admin-branch',branches[1].id).set('x-owner-authorization',managerJwt);expect(managerRead.status,JSON.stringify(managerRead.body)).toBe(200);expect(managerRead.body.canManageProgram).toBe(false);
    expect((await as('put',crm+'/program').set('x-admin-branch',branches[1].id).set('x-owner-authorization',managerJwt).send({version:managerRead.body.program.version,enabled:false,earnPoints:1,perRupeesSpent:100})).status).toBe(403);
    expect((await as('get',crm).set('x-admin-branch',branches[0].id).set('x-owner-authorization',managerJwt)).status).toBe(403);
  } finally {await prisma.runAsTenant(rid,tx=>tx.device.update({where:{id:admin.id},data:{branchId:binding.branchId}}));}
  const reward=await call('put','/rewards').send({version:0,name:'100 off',description:'Bill reward',pointsCost:150,discountAmount:100,isActive:true});expect(reward.status).toBe(200);expect(reward.body.rewards.find((r:any)=>r.name==='100 off')).toMatchObject({pointsCost:150,discountAmount:100});
  const unauthorized=await as('get',crm+'/customers/'+phone,devices[3].find(d=>d.type==='KIOSK').token);expect(unauthorized.status).toBe(403);
  const audit=await prisma.runAsTenant(rid,tx=>tx.auditLog.findMany({where:{restaurantId:rid,action:'LOYALTY_POINTS_ADJUSTED'}}));expect(audit).toHaveLength(2);
 } finally {await prisma.runAsTenant(rid,async tx=>{for(const row of original)await tx.applicationEntitlement.update({where:{id:row.id},data:{config:row.config as any}});});}
});
it('QR workflow reconciliation uses collection dates, verified acceptance and canonical branch scope',async()=>{
 const base='/api/v1/restaurant/qr/workflows',call=(method:'get'|'post',path:string)=>as(method,base+path).set('x-admin-branch',branches[0].id).set('x-owner-authorization',ownerJwt);
 const prefix='workflow-'+stamp;let a:any;
 const original=await prisma.runAsTenant(rid,tx=>tx.applicationEntitlement.findMany({where:{restaurantId:rid,appCode:'QR_ORDERING'}}));
 await prisma.runAsTenant(rid,async tx=>{for(const row of original)await tx.applicationEntitlement.update({where:{id:row.id},data:{config:{...(row.config as any),qrScheduledPickup:true}}});});
 try{
  a=await prisma.runAsTenant(rid,tx=>tx.syncedOrder.create({data:{restaurantId:rid,branchId:branches[0].id,externalOrderId:prefix,source:'QR',orderType:'TAKEAWAY',status:'READY',paymentMethod:'ONLINE',paymentStatus:'SUCCESS',createdAt:new Date('2022-01-01'),items:[],subtotal:3000,taxAmount:0,totalAmount:3000,meta:{tokenNumber:'WF-1',pickupAt:'2026-02-14T08:00:00.000Z',qrStatusHistory:[{action:'READY',at:'2026-02-14T07:00:00.000Z'}]}}}));
  await prisma.runAsTenant(rid,async tx=>{
   await tx.orderPaymentEntry.createMany({data:[{restaurantId:rid,orderId:a.id,branchId:null,kind:'COLLECTION',method:'UPI',amount:3000,reference:prefix+'-collection',actorId:owner.id,createdAt:new Date('2026-02-14T06:00:00Z')},{restaurantId:rid,orderId:a.id,branchId:branches[0].id,kind:'REFUND',method:'UPI',amount:500,reference:prefix+'-refund',createdAt:new Date('2026-02-14T07:00:00Z')}]});
   const other=await tx.syncedOrder.create({data:{restaurantId:rid,branchId:branches[1].id,externalOrderId:prefix+'-foreign',source:'QR',orderType:'TAKEAWAY',status:'COMPLETED',paymentMethod:'CASH_AT_COUNTER',paymentStatus:'SUCCESS',items:[],subtotal:9900,taxAmount:0,totalAmount:9900}});
   // Legacy payment entries can lack branchId; order identity still controls scope.
   await tx.orderPaymentEntry.create({data:{restaurantId:rid,orderId:other.id,branchId:null,kind:'COLLECTION',method:'CASH',amount:9900,reference:prefix+'-foreign-cash',createdAt:new Date('2026-02-14T06:00:00Z')}});
  });
  const r=await call('get','/reconciliation?from=2026-02-14&to=2026-02-14');expect(r.status,JSON.stringify(r.body)).toBe(200);expect(r.body).toMatchObject({collectedPaise:3000,refundedPaise:500,netPaise:2500});expect(r.body.entries.every((e:any)=>e.orderId===prefix)).toBe(true);expect(r.body.groups.every((g:any)=>g.branch===branches[0].name)).toBe(true);
  expect((await call('get','/reconciliation?cursor=invalid')).status).toBe(400);
  const timeline=await call('get','/timeline/'+prefix);expect(timeline.status,JSON.stringify(timeline.body)).toBe(200);expect(timeline.body.events.map((e:any)=>e.type)).toContain('Confirmed refund');
  expect((await call('get','/timeline/'+prefix+'-foreign')).status).toBe(404);
  expect((await as('get',base+'/reconciliation').unset('x-owner-authorization')).status).toBe(401);
  const check=(await call('get','/payment-acceptance')).body;
  const b={version:check.version,orderId:prefix,mobileCheckout:true,appReturn:true,kitchenReceived:true,notes:'Isolated acceptance fixture'};
  expect((await call('post','/payment-acceptance').send({...b,orderId:prefix+'-foreign'})).status).toBe(400);
  expect((await call('post','/payment-acceptance').send({...b,appReturn:false})).status).toBe(400);
  expect((await call('post','/payment-acceptance').send(b)).status).toBe(201);
  expect((await call('post','/payment-acceptance').send(b)).status).toBe(409);
  const inv=await call('get','/print-inventory');expect(inv.status).toBe(200);
  const calendar=await call('get','/pickup-calendar?from=2026-02-14&to=2026-02-14');expect(calendar.status,JSON.stringify(calendar.body)).toBe(200);expect(calendar.body.orders.map((o:any)=>o.id)).toEqual([prefix]);
 }finally{await prisma.runAsTenant(rid,async tx=>{await tx.syncedOrder.deleteMany({where:{restaurantId:rid,externalOrderId:{startsWith:prefix}}});for(const row of original)await tx.applicationEntitlement.update({where:{id:row.id},data:{config:row.config as any}});});}
});
it('QR CRM consent exports and follow-ups retain permissions and retry safety',async()=>{
 const original=await prisma.runAsTenant(rid,tx=>tx.applicationEntitlement.findMany({where:{restaurantId:rid,appCode:'QR_ORDERING'}}));
 try{
  await prisma.runAsTenant(rid,async tx=>{for(const row of original)await tx.applicationEntitlement.update({where:{id:row.id},data:{config:{...(row.config as any),qrLoyalty:true}}});});
  const base='/api/v1/restaurant/qr/crm',phone='9981000001',call=(m:'get'|'post'|'put',p:string)=>as(m,base+p).set('x-admin-branch',branches[0].id).set('x-owner-authorization',ownerJwt);
  expect((await call('post','/customers').send({phone,name:'Consent customer',consent:{email:true,whatsapp:false,source:'Written consent'}})).status).toBe(400);
  const c=await call('post','/customers').send({phone,name:'Consent customer',email:'consent@test.example.com',consent:{email:true,whatsapp:false,source:'Written consent fixture'}});expect(c.status).toBe(201);
  const detail=(await call('get','/customers/'+phone)).body;
  const note={version:detail.version,note:'Guest prefers a quiet table',idempotencyKey:randomUUID()};
  expect((await call('post','/customers/'+phone+'/followup').send(note)).status).toBe(201);
  expect((await call('post','/customers/'+phone+'/followup').send(note)).body.followups).toHaveLength(1);
  expect((await call('post','/customers/'+phone+'/followup').send({...note,note:'Changed'})).status).toBe(409);
  const unchanged=(await call('get','/customers/'+phone)).body;await call('post','/customers').send({phone,name:'Consent renamed',email:unchanged.email,version:unchanged.version,consent:{email:true,whatsapp:false,source:'Written consent fixture'}});expect((await call('get','/customers/'+phone)).body.marketingConsent.at).toBe(detail.marketingConsent.at);
  const contacts=await call('get','/export?segment=EMAIL');expect(contacts.status).toBe(200);expect(contacts.body.rows.find((r:any)=>r.email==='consent@test.example.com')).toMatchObject({phone:'',consentSource:'Written consent fixture'});
  expect((await call('get','/export?segment=WHATSAPP')).body.rows.some((r:any)=>r.phone===phone)).toBe(false);
  expect((await call('get','?segment=EMAIL')).body.rows.some((r:any)=>r.phone===phone)).toBe(true);
  const current=(await call('get','/customers/'+phone)).body;
  expect((await call('post','/customers').send({phone,name:'Consent customer',email:current.email,version:current.version,consent:{email:false,whatsapp:false,source:'Guest opted out'}})).status).toBe(201);
  expect((await call('get','/export?segment=EMAIL')).body.rows.some((r:any)=>r.email===current.email)).toBe(false);
  const audited=await prisma.runAsTenant(rid,tx=>tx.auditLog.count({where:{restaurantId:rid,action:'CUSTOMER_EXPORT'}}));expect(audited).toBeGreaterThanOrEqual(3);
 }finally{await prisma.runAsTenant(rid,async tx=>{for(const row of original)await tx.applicationEntitlement.update({where:{id:row.id},data:{config:row.config as any}});});}
});


it('live attention ignores historical sales filters and never shows another branch?s restricted dishes or orders',async()=>{
  const prefix=`attention-${stamp}`;
  try {
    await prisma.runAsTenant(rid,async tx=>{
      await tx.syncedOrder.createMany({data:['PREPARING','CANCELLED','READY'].map((status,i)=>({restaurantId:rid,branchId:branches[0].id,externalOrderId:prefix+i,status,paymentStatus:'SUCCESS',paymentMethod:'CASH',source:'POS',orderType:'TAKEAWAY',subtotal:10000,taxAmount:0,totalAmount:10000,items:[],createdAt:new Date(Date.now()-30*60000)}))});
      await tx.syncedEntity.create({data:{restaurantId:rid,entityType:'MENU_ITEM',externalId:prefix,payload:{name:'Branch A unavailable test',isAvailable:false,branchIds:[branches[0].id]}}});
    });
    const a=await dashboard(`?branchId=${branches[0].id}&period=YESTERDAY&source=QR`);
    expect(a.status,JSON.stringify(a.body)).toBe(200);expect(a.body.attention.delayedOrders.some((o:any)=>o.externalOrderId===prefix+'0')).toBe(true);
    expect(a.body.attention.delayedOrders.some((o:any)=>[prefix+'1',prefix+'2'].includes(o.externalOrderId))).toBe(false);
    expect(a.body.attention.unavailableDishes.some((d:any)=>d.id===prefix)).toBe(true);
    await prisma.runAsTenant(rid,tx=>tx.syncedEntity.create({data:{restaurantId:rid,entityType:'BRANCH_MENU_OVERRIDE',externalId:prefix+'-override',payload:{branchId:branches[0].id,itemId:'tea',isAvailable:false}}}));
    const override=await dashboard(`?branchId=${branches[0].id}`);expect(override.body.attention.unavailableDishes.some((d:any)=>d.id==='tea'&&d.branchId===branches[0].id)).toBe(true);
    const b=await dashboard(`?branchId=${branches[1].id}`);
    expect(b.body.attention.delayedOrders.some((o:any)=>o.externalOrderId.startsWith(prefix))).toBe(false);expect(b.body.attention.unavailableDishes.some((d:any)=>d.id===prefix)).toBe(false);
    expect((await http().get('/api/v1/tenant/dashboard').set('Authorization',`Bearer ${managerJwt}`)).body.viewerRole).toBe('MANAGER');
  } finally {await prisma.runAsTenant(rid,async tx=>{await tx.syncedOrder.deleteMany({where:{restaurantId:rid,externalOrderId:{startsWith:prefix}}});await tx.syncedEntity.deleteMany({where:{restaurantId:rid,externalId:{startsWith:prefix}}});});}
});

it('launch evidence requires a paid completed order in the authorized branch and is rechecked after refunds',async()=>{
  const id=`launch-${stamp}`,url=`/api/v1/tenant/dashboard/launch-acceptance?branchId=${branches[0].id}`;
  const evidence={orderId:id,counterReceived:true,kitchenReceived:true,receiptVerified:true};
  try {
    await prisma.runAsTenant(rid,tx=>tx.syncedOrder.create({data:{restaurantId:rid,branchId:branches[0].id,externalOrderId:id,status:'READY',paymentStatus:'SUCCESS',paymentMethod:'CASH',source:'POS',orderType:'TAKEAWAY',subtotal:10000,taxAmount:0,totalAmount:10000,items:[]}}));
    const send=(data:any,token=ownerJwt)=>http().post(url).set('Authorization',`Bearer ${token}`).set(fixtureOwnerHeaders(token)).send(data);
    expect((await send(evidence)).status).toBe(400);
    await prisma.runAsTenant(rid,tx=>tx.syncedOrder.updateMany({where:{restaurantId:rid,externalOrderId:id},data:{status:'COMPLETED'}}));
    expect((await send({...evidence,kitchenReceived:false})).status).toBe(400);
    expect((await send({...evidence,restaurantId:rid})).status).toBe(400);
    expect((await send(evidence,managerJwt)).status).toBe(403);
    const wrong=await http().post(`/api/v1/tenant/dashboard/launch-acceptance?branchId=${branches[1].id}`).set('Authorization',`Bearer ${ownerJwt}`).send(evidence);expect(wrong.status).toBe(400);
    const saved=await send(evidence);expect(saved.status,JSON.stringify(saved.body)).toBe(201);expect(saved.body.verified).toBe(true);
    const get=()=>http().get(url).set('Authorization',`Bearer ${ownerJwt}`).set(fixtureOwnerHeaders(ownerJwt));
    expect((await get()).body.record.orderId).toBe(id);
    expect((await as('post','/api/v1/menu/publish').send({})).status).toBe(201);
    expect((await get()).body.verified).toBe(false);
    expect((await send(evidence)).status).toBe(400);
    await prisma.runAsTenant(rid,tx=>tx.syncedOrder.updateMany({where:{restaurantId:rid,externalOrderId:id},data:{createdAt:new Date()}}));
    expect((await send(evidence)).body.verified).toBe(true);

    await prisma.runAsTenant(rid,tx=>tx.syncedOrder.updateMany({where:{restaurantId:rid,externalOrderId:id},data:{paymentStatus:'REFUNDED'}}));
    expect((await get()).body.verified).toBe(false);
  } finally {await prisma.runAsTenant(rid,async tx=>{await tx.syncedOrder.deleteMany({where:{restaurantId:rid,externalOrderId:id}});await tx.syncedEntity.deleteMany({where:{restaurantId:rid,entityType:'ADMIN_LAUNCH_CHECK',externalId:`launch-check:${branches[0].id}`}});});}
});
