// Run interactively by the account owner. Credentials stay in process memory.
// Uses ordinary production login + emailed OTP; signs out only this test session.
const fs=require('node:fs'),path=require('node:path'),readline=require('node:readline');
const origin='https://system.kelviontech.in',checks=[],cookies=new Map();let access;
function prompt(label,hidden=false){return new Promise((resolve,reject)=>{
 if(!process.stdin.isTTY)return reject(Error('Run in your own interactive terminal'));
 process.stdout.write(label);readline.emitKeypressEvents(process.stdin);process.stdin.setRawMode(true);process.stdin.resume();let value='';
 const stop=()=>{process.stdin.removeListener('keypress',handler);process.stdin.setRawMode(false);process.stdin.pause();process.stdout.write('\n');};
 function handler(str,key={}){if(key.ctrl&&key.name==='c'){stop();reject(Error('Cancelled'));return;}if(key.name==='return'||key.name==='enter'){stop();resolve(value);return;}if(key.name==='backspace'){if(value.length){value=value.slice(0,-1);process.stdout.write('\b \b');}return;}if(str&&!key.ctrl&&!key.meta&&!/[\r\n\x00-\x1f]/.test(str)){value+=str;process.stdout.write(hidden?'*'.repeat(str.length):str);}}
 process.stdin.on('keypress',handler);
});}
function check(name,pass){checks.push({name,status:pass?'PASS':'FAIL'});if(!pass)throw Error(name);}
async function request(route,method='GET',body){
 const r=await fetch(origin+'/api/v1/'+route,{method,redirect:'error',signal:AbortSignal.timeout(20000),headers:{Origin:origin,'User-Agent':'Jamanvaar-approved-release-auth-smoke',...(access?{Authorization:'Bearer '+access}:{}),...(cookies.size?{Cookie:[...cookies].map(([k,v])=>k+'='+v).join('; ')}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
 const setCookies=r.headers.getSetCookie();for(const line of setCookies){const pair=line.split(';')[0],i=pair.indexOf('=');if(i>0){const key=pair.slice(0,i),value=pair.slice(i+1);if(value)cookies.set(key,value);else cookies.delete(key);}}
 let data;try{data=await r.json();}catch{data={};}return{status:r.status,data,setCookies};
}
async function main(){
 console.log('Production sign-in/session verification. Password and OTP are hidden; do not paste them into chat.');
 const email=(await prompt('Super Admin email: ')).trim();const password=await prompt('Password (hidden): ',true);
 const login=await request('platform-auth/login','POST',{email,password});
 check('Password login requires emailed OTP without issuing an access token',login.status===200&&login.data.status==='OTP_REQUIRED'&&!!login.data.otpToken&&!login.data.accessToken);
 console.log('Check that account’s inbox for the new sign-in code.');
 const otp=(await prompt('Email OTP (hidden): ',true)).trim();
 const verified=await request('platform-auth/verify-otp','POST',{otpToken:login.data.otpToken,otp,rememberMe:false});
 check('Actual emailed OTP completes production sign-in',verified.status===200&&!!verified.data.accessToken);access=verified.data.accessToken;
 check('Production refresh cookie is Secure, HttpOnly and SameSite=Lax',verified.setCookies.some(x=>x.startsWith('jamanvaar_platform_refresh=')&&/;\s*Secure/i.test(x)&&/;\s*HttpOnly/i.test(x)&&/;\s*SameSite=Lax/i.test(x)));
 check('Protected identity endpoint accepts signed-in session',(await request('platform/me')).status===200);
 const prior=cookies.get('jamanvaar_platform_refresh');const renewed=await request('platform-auth/refresh','POST',{});
 check('Session refresh rotates refresh cookie and returns access token',renewed.status===200&&!!renewed.data.accessToken&&!!cookies.get('jamanvaar_platform_refresh')&&prior!==cookies.get('jamanvaar_platform_refresh'));access=renewed.data.accessToken;
 check('Refreshed session accesses protected identity endpoint',(await request('platform/me')).status===200);
 check('This test session logs out successfully',(await request('platform-auth/logout','POST',{})).status===200);
 check('Logged-out access token is rejected immediately',(await request('platform/me')).status===401);
 check('Logged-out refresh cookie cannot renew the session',(await request('platform-auth/refresh','POST',{})).status===401);
}
main().catch(()=>{process.exitCode=1;console.error('Auth smoke did not complete. No credentials or tokens were written. Inspect the safe check report.');}).finally(async()=>{
 if(access&&cookies.get('jamanvaar_platform_refresh')){try{await request('platform-auth/logout','POST',{});}catch{}}
 const file=process.env.JAMANVAAR_LIVE_AUTH_REPORT || path.resolve(__dirname,'../../docs/reports/production-readiness-2026-12-28/post-deployment-auth.json');fs.writeFileSync(file,JSON.stringify({status:process.exitCode?'FAIL':'PASS',checkedAt:new Date().toISOString(),scope:'Real account login, emailed OTP, cookie settings, refresh and revocation; only this test session is logged out',checks},null,2));console.log('Safe evidence saved: '+file);
});
