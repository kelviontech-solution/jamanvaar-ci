// Run only against the disposable owner-onboarding cluster, never production.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),dir=fs.readFileSync(path.join(root,'.jamanvaar/owner-onboarding-current.txt'),'utf8').trim();
const state=JSON.parse(fs.readFileSync(path.join(dir,'private-state.json')));
const u=new URL(state.databaseUrl);if(u.hostname!=='127.0.0.1'||u.port!=='5550'||!/^\/jamanvaar_browser_test_\d+$/.test(u.pathname))throw Error('Expected isolated owner-onboarding database');
const files=process.argv.slice(2),all=files.length===1&&files[0]==='--all';
if(all)files.splice(0,1,'test','src');else if(!files.length)files.push('test/owner-first-login.e2e.spec.ts');
if(!all&&files.some(f=>! /^(?:test\/[a-z0-9-]+\.(?:(?:e2e|integration|unit)\.)?spec\.ts|src\/[a-z0-9/-]+\.spec\.ts)$/.test(f)))throw Error('Expected explicit API test files');
const id=Date.now(),result=path.join(dir,`api-tests-${id}.json`),fd=fs.openSync(path.join(dir,`api-tests-${id}.log`),'w');
const env={...process.env,NODE_ENV:'test',DATABASE_URL:state.databaseUrl,TEST_DATABASE_URL:state.databaseUrl,JWT_ACCESS_SECRET:state.jwtSecret,BACKUP_ENCRYPTION_KEY_B64:state.encryptionKey,SMTP_HOST:'',JOBS_DISABLED:'true',PUBLIC_AUTH_RPM:'100000'};
for(const k of Object.keys(env))if(/RAZORPAY|SMTP_|AWS_|WHATSAPP|JAMANVAAR_SERVICE_SECRET|BACKUP_S3/.test(k))delete env[k];
const r=spawnSync(process.execPath,[path.join(root,'node_modules/vitest/vitest.mjs'),'run','--config','cloud/api/vitest.config.ts',...files,'--reporter=json','--outputFile',result],{cwd:root,env,stdio:['ignore',fd,fd],windowsHide:true});fs.closeSync(fd);
const raw=fs.existsSync(result)?JSON.parse(fs.readFileSync(result)):null;
const summary={status:r.status===0?'PASS':'FAIL',passed:raw?.numPassedTests??0,failed:raw?.numFailedTests??0,total:raw?.numTotalTests??0,scope:'Disposable loopback-only owner-onboarding cluster; DML-only application role',files:(raw?.testResults||[]).map(x=>({file:path.basename(x.name),status:x.status,checks:x.assertionResults.map(a=>({name:a.title,status:a.status}))}))};
const out=path.join(root,'docs/reports/owner-onboarding-2026-12-28');fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,`api-${id}.json`),JSON.stringify(summary,null,2));console.log(JSON.stringify({status:summary.status,passed:summary.passed,failed:summary.failed,total:summary.total}));if(r.status!==0)process.exitCode=1;
