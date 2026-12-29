// One explicitly authorized completion message. Runtime credentials come only
// from the existing container environment; never print or persist them here.
const fs=require('fs'),path=require('path');
const recipient='kelviontech@gmail.com',dir='/release-notification';
async function main(){
 if(!process.argv.includes('--send-approved')||process.env.DEPLOYMENT_EMAIL_AUTHORIZED!==recipient)throw Object.assign(Error('Explicit authorization required'),{code:'AUTHORIZATION_REQUIRED'});
 const receipt=path.join(dir,'receipt.json'),pending=path.join(dir,'pending.json');
 if(fs.existsSync(receipt)){console.log(fs.readFileSync(receipt,'utf8'));return;}
 if(fs.existsSync(pending))throw Object.assign(Error('Prior delivery outcome needs review; duplicate suppressed'),{code:'DELIVERY_OUTCOME_UNCERTAIN'});
 const p=JSON.parse(fs.readFileSync(path.join(dir,'payload.json'),'utf8'));
 if(p.status!=='PASS'||p.publicSmoke!=='PASS'||p.ownerBrowser!=='PASS'||p.databasePreserved!==true||p.gitPushed!==true||! /^[a-f0-9]{40}$/.test(p.sourceGitCommit))throw Object.assign(Error('Verified deployment evidence required'),{code:'VERIFICATION_REQUIRED'});
 if(!process.env.SMTP_HOST||!process.env.SMTP_USER||!process.env.SMTP_PASSWORD)throw Object.assign(Error('Existing SMTP configuration missing'),{code:'SMTP_CONFIGURATION_REQUIRED'});
 const transport=require('nodemailer').createTransport({host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT||587),secure:process.env.SMTP_SECURE==='true',requireTLS:true,connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000,tls:{minVersion:'TLSv1.2'},auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD}});
 const messageId='<jamanvaar-owner-login-complete-'+p.sourceGitCommit.slice(0,12)+'@kelviontech.in>';
 try{
  await transport.verify();
  fs.writeFileSync(pending,JSON.stringify({messageId,startedAt:new Date().toISOString()}),{flag:'wx',mode:0o600});
  const text=[
   'Hi team,','',
   'The JAMANVAAR production deployment and login-flow work are complete and verified.',
   'Live site: https://system.kelviontech.in',
   'Deployed Git revision: '+p.sourceGitCommit,'',
   'The latest team changes were pulled and integrated, committed, pushed, and deployed. Restaurant owners can use their registered email or Jaman ID, complete one shared first-time password change after activation, and use Restaurant Admin without repeated activation keys. Admin sessions expire after seven days without use.',
   'Verification: '+p.apiTests+' final focused API/security checks, six installed-origin session checks, '+p.publicChecks+' public production smoke checks, and '+p.ownerChecks+' authenticated production browser checks passed. The preceding integrated baseline also passed '+p.rootTests+' root tests. The broader final regression suite was deferred at Mihir\'s request.',
   'Existing production data, passwords, device registrations, encryption keys and backups were preserved. Encrypted off-site recovery was verified before deployment.','',
   'The source is ready for your team to start making the EXE and APK packages. Pull GitHub main and build the exact deployed revision above. Use https://system.kelviontech.in as the production cloud/API origin; do not package localhost QA settings.',
   'Native login compatibility was reviewed in code and configuration, and six installed-origin login/session checks passed. No EXE or APK was built in this task, as requested. Please perform installer/device acceptance after packaging.',
   'Report: https://github.com/om7867/kiosk/blob/main/docs/reports/PRODUCTION_OWNER_LOGIN_DEPLOYMENT_2026-12-29.md',
   'Physical/native hardware and live-payment acceptance remain separate checks. Remaining moderate dependency maintenance items are documented in the report.','',
   'This is the single completion notification requested by Mihir.'
  ].join('\n');
  const info=await transport.sendMail({from:{name:process.env.SMTP_FROM_NAME||'JAMANVAAR',address:process.env.SMTP_FROM_EMAIL||process.env.SMTP_USER},to:recipient,subject:'JAMANVAAR login deployment complete - source ready for EXE/APK builds',messageId,text});
  if(!info.accepted?.some(x=>String(x).toLowerCase()===recipient)||info.rejected?.length)throw Object.assign(Error('Recipient not accepted'),{code:'RECIPIENT_NOT_ACCEPTED'});
  const result={status:'PASS',recipient,sentAt:new Date().toISOString(),messageId:info.messageId,smtpAccepted:true,inboxReceiptConfirmed:false,sourceGitCommit:p.sourceGitCommit};
  fs.writeFileSync(receipt,JSON.stringify(result,null,2),{mode:0o600});fs.unlinkSync(pending);console.log(JSON.stringify(result));
 }finally{transport.close();}
}
main().catch(e=>{console.log(JSON.stringify({status:'BLOCKED',errorCode:e.code||'SMTP_SEND_FAILED',credentialsDisclosed:false}));process.exitCode=1;});
