const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..');
function renderAdminHeaders(){
 const html=fs.readFileSync(path.join(root,'apps/restaurant-system/pos-admin/dist/index.html'),'utf8');
 const scripts=[...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(m=>!(/\bsrc\s*=/i.test(m[1]))&&m[2].trim());
 if(scripts.length!==1||!scripts[0][2].includes('const adminBase ='))throw Error('Review the Admin bootstrap before allowing new inline scripts');
 const digest=crypto.createHash('sha256').update(scripts[0][2].replace(/\r\n?/g,'\n')).digest('base64');
 return fs.readFileSync(path.join(root,'nginx/terminal-security-headers.conf'),'utf8').replace("script-src 'self' 'wasm-unsafe-eval';",`script-src 'self' 'wasm-unsafe-eval' 'sha256-${digest}';`);
}
module.exports={renderAdminHeaders};
if(require.main===module){if(!process.argv[2])throw Error('Specify the generated nginx snippet path');fs.writeFileSync(process.argv[2],renderAdminHeaders());}
