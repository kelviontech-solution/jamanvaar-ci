// Rehearse the exact additive migration against synthetic pre-change data.
// Only creates a new database in the disposable port-5550 cluster.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {Client}=require('pg');
const root=path.resolve(__dirname,'../..'),dir=fs.readFileSync(path.join(root,'.jamanvaar/owner-onboarding-current.txt'),'utf8').trim(),state=JSON.parse(fs.readFileSync(path.join(dir,'private-state.json')));
const adminUrl=new URL(state.adminUrl);if(adminUrl.hostname!=='127.0.0.1'||adminUrl.port!=='5550')throw Error('Expected disposable local cluster');
const target='20261228140000_owner_first_login_and_admin_sessions',name='jamanvaar_browser_test_'+Date.now(),work=path.join(dir,'legacy-migration-'+Date.now());fs.mkdirSync(work);
const schemaDir=path.join(root,'cloud/api/prisma');fs.copyFileSync(path.join(schemaDir,'schema.prisma'),path.join(work,'schema.prisma'));fs.mkdirSync(path.join(work,'migrations'));
for(const file of fs.readdirSync(path.join(schemaDir,'migrations'))){if(file===target)continue;fs.cpSync(path.join(schemaDir,'migrations',file),path.join(work,'migrations',file),{recursive:true});}
function run(label,args,env){const fd=fs.openSync(path.join(work,label+'.log'),'w',0o600);const r=spawnSync(args[0],args.slice(1),{cwd:work,env,stdio:['ignore',fd,fd],windowsHide:true});fs.closeSync(fd);if(r.status!==0)throw Error(label+' failed; private log retained');}
const withDb=url=>{const u=new URL(url);u.pathname='/'+name;return u.href;};
const checks=[];function check(name,pass){checks.push({name,status:pass?'PASS':'FAIL'});if(!pass)throw Error(name);}
async function main(){
 const admin=new Client({connectionString:state.adminUrl});await admin.connect();await admin.query(`CREATE DATABASE "${name}" OWNER jamanvaar_app`);await admin.end();
 const env={...process.env,NODE_ENV:'test',DATABASE_URL:withDb(state.databaseUrl)};
 run('legacy-schema',[process.execPath,path.join(root,'node_modules/prisma/build/index.js'),'migrate','deploy','--schema',path.join(work,'schema.prisma')],env);
 run('separate-roles',[path.join(state.pgBin,'psql.exe'),'-X','-h','127.0.0.1','-p','5550','-U','postgres','-d',name,'-f',path.join(root,'tooling/deployment/split-database-roles.sql')],{...env,PGPASSWORD:decodeURIComponent(adminUrl.password),MIGRATION_DB_PASSWORD:decodeURIComponent(new URL(state.migrationUrl).password)});
 const db=new Client({connectionString:withDb(state.adminUrl)});await db.connect();
 const restaurant=crypto.randomUUID(),branch=crypto.randomUUID(),owner=crypto.randomUUID(),adminDevice=crypto.randomUUID(),pos=crypto.randomUUID(),key=crypto.randomUUID();
 const rawDeviceToken=crypto.randomBytes(32).toString('base64url'),ownerPassword=crypto.randomBytes(40).toString('base64url'),bcrypt=require('bcryptjs');
 const passwordHash=await bcrypt.hash(ownerPassword,10),deviceHash=crypto.createHash('sha256').update(rawDeviceToken).digest('hex');
 await db.query('INSERT INTO "Restaurant" (id,name,status,"updatedAt") VALUES ($1,$2,\'ACTIVE\',CURRENT_TIMESTAMP)',[restaurant,'QA preserved legacy restaurant']);
 await db.query('INSERT INTO "Branch" (id,"restaurantId",name,code,status,"updatedAt") VALUES ($1,$2,$3,$4,\'ACTIVE\',CURRENT_TIMESTAMP)',[branch,restaurant,'Legacy main branch','LEGACY']);
 await db.query('INSERT INTO "User" (id,"restaurantId","branchId",email,"passwordHash","fullName",role,status,"updatedAt") VALUES ($1,$2,$3,$4,$5,$6,\'OWNER\',\'ACTIVE\',CURRENT_TIMESTAMP)',[owner,restaurant,branch,'legacy-owner@example.invalid',passwordHash,'QA Legacy Owner']);
 for(const [id,type]of[[adminDevice,'POS_ADMIN'],[pos,'POS']])await db.query('INSERT INTO "Device" (id,"restaurantId","branchId",type,status,"deviceTokenHash","activatedAt","updatedAt") VALUES ($1,$2,$3,$4,\'ACTIVE\',$5,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)',[id,restaurant,branch,type,type==='POS_ADMIN'?deviceHash:crypto.randomBytes(32).toString('hex')]);
 await db.query('INSERT INTO "ActivationKey" (id,code,"restaurantId","branchId","allowedDeviceType",status,"expiresAt","redeemedAt","redeemedByDeviceId","updatedAt") VALUES ($1,$2,$3,$4,\'POS_ADMIN\',\'REDEEMED\',CURRENT_TIMESTAMP+interval \'30 days\',CURRENT_TIMESTAMP,$5,CURRENT_TIMESTAMP)',[key,'JMV-'+crypto.randomBytes(12).toString('hex'),restaurant,branch,adminDevice]);
 const snapshot=async()=>({users:(await db.query('SELECT id,"restaurantId","branchId",email,"passwordHash",role,status FROM "User" ORDER BY id')).rows,devices:(await db.query('SELECT id,"restaurantId","branchId",type,status,"deviceTokenHash","publicKey" FROM "Device" ORDER BY id')).rows,keys:(await db.query('SELECT id,code,"restaurantId",status,"redeemedByDeviceId" FROM "ActivationKey" ORDER BY id')).rows});
 const before=await snapshot();const beforeTables=(await db.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'")).rows[0].n;
 fs.cpSync(path.join(schemaDir,'migrations',target),path.join(work,'migrations',target),{recursive:true});
 run('apply-reviewed-migration',[process.execPath,path.join(root,'node_modules/prisma/build/index.js'),'migrate','deploy','--schema',path.join(work,'schema.prisma')],{...env,DATABASE_URL:withDb(state.migrationUrl)});
 check('Existing password hashes, activation keys and device registrations are byte-for-byte unchanged',JSON.stringify(before)===JSON.stringify(await snapshot()));
 check('Migration does not add/drop public tables',(await db.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'")).rows[0].n===beforeTables);
 check('Existing owners are not forced into phone-password setup',(await db.query('SELECT "mustChangePassword" FROM "User" WHERE id=$1',[owner])).rows[0].mustChangePassword===false);
 const flags=(await db.query('SELECT id,"adminSessionRequired" FROM "Device" ORDER BY id')).rows;
 check('Existing Admin credentials now require a user session while POS remains unchanged',flags.find(x=>x.id===adminDevice).adminSessionRequired===true&&flags.find(x=>x.id===pos).adminSessionRequired===false);
 const grant=(await db.query('SELECT "adminActivatedAt","adminActivationKeyId" FROM "Restaurant" WHERE id=$1',[restaurant])).rows[0];check('Existing activated restaurant retains its one-time Admin grant',!!grant.adminActivatedAt&&grant.adminActivationKeyId===key);
 await db.end();
 // Verify the real compiled authentication service against the migrated legacy row.
 require('@prisma/client');for(const k of Object.keys(process.env))if(/SMTP_|AWS_|BACKUP_S3|RAZORPAY|WHATSAPP|LICENSE_SIGNING_PRIVATE_KEY/.test(k))delete process.env[k];
 Object.assign(process.env,{NODE_ENV:'test',DATABASE_URL:withDb(state.databaseUrl),JWT_ACCESS_SECRET:state.jwtSecret,BACKUP_ENCRYPTION_KEY_B64:state.encryptionKey,JOBS_DISABLED:'true',BACKUP_SCHEDULE:'off'});
 require('reflect-metadata');const {NestFactory}=require('@nestjs/core');const {AppModule}=require(path.join(root,'cloud/api/dist/src/app.module'));const {TenantAuthService}=require(path.join(root,'cloud/api/dist/src/modules/tenant-auth/tenant-auth.service'));const {PrismaService}=require(path.join(root,'cloud/api/dist/src/prisma/prisma.service'));
 const app=await NestFactory.createApplicationContext(AppModule,{logger:false});
 try{
  // No subscription: establish only this synthetic account's existing paid grant.
  const p=app.get(PrismaService);await p.runAsPlatform(async tx=>{
   const plan=await tx.plan.create({data:{name:'QA legacy migration plan',tier:'PRO',productFamily:'RESTAURANT',priceMonthly:100,maxBranches:2,maxDevices:5,maxUsers:5,entitlements:{}}});
   const sub=await tx.subscription.create({data:{restaurantId:restaurant,planId:plan.id,status:'ACTIVE',expiresAt:new Date(Date.now()+86400000)}});
   await tx.applicationEntitlement.create({data:{subscriptionId:sub.id,restaurantId:restaurant,appCode:'POS_ADMIN',enabled:true}});
  });
  const result=await app.get(TenantAuthService).loginOwner({restaurantId:restaurant,password:ownerPassword,deviceId:adminDevice,deviceToken:rawDeviceToken,deviceType:'POS_ADMIN'});
  check('Existing owner signs in with unchanged password/device and no activation prompt',result.status==='LOGIN_SUCCESS'&&result.deviceId===adminDevice);
 }finally{await app.close();}
}
main().catch(()=>{process.exitCode=1;}).finally(()=>{const result={status:process.exitCode?'FAIL':'PASS',scope:'Synthetic legacy database in disposable PostgreSQL 18 cluster; migration uses the dedicated restricted migrator',checks};fs.writeFileSync(path.join(root,'docs/reports/owner-onboarding-2026-12-28/migration-preservation.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));});
