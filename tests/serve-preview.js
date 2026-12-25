// node tests/serve-preview.js   or   node tests/serve-preview.js --export <new-folder>
// Local role preview, strictly separate from the production app and its service worker.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const root = path.resolve(__dirname,'..');
const assets = new Map();
const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.png':'image/png','.svg':'image/svg+xml','.woff2':'font/woff2','.txt':'text/plain'};
const exporting = process.argv.includes('--export');
const policy = "default-src 'none'; script-src 'self' 'unsafe-inline' file:; style-src 'self' 'unsafe-inline' file:; img-src 'self' data: file:; font-src 'self' file: data:; connect-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; worker-src 'none'";
for(const name of fs.readdirSync(root)) {
  if (['index.html','id-tracker.html'].includes(name) || (/\.(css|js)$/.test(name) && name!=='sw.js')) assets.set('/'+name,path.join(root,name));
}
for(const dir of ['brand','icons','fonts']) {
  if (!fs.existsSync(path.join(root,dir))) continue;
  for (const name of fs.readdirSync(path.join(root,dir),{recursive:true})) {
    const file=path.join(root,dir,name);
    if (fs.statSync(file).isFile()) assets.set('/'+dir+'/'+name.replaceAll('\\','/'),file);
  }
}
assets.set('/role-fixture.js',path.join(__dirname,'role-fixture.js'));
function preview(name) {
  const file=assets.get(name);
  if (!file) return null;
  const buffer=fs.readFileSync(file);
  if (exporting && name==='/appearance.css') {
    // Local file origins cannot reliably fetch cross-file fonts in all browsers.
    const font = fs.readFileSync(assets.get('/fonts/plus-jakarta-sans.woff2')).toString('base64');
    return buffer.toString('utf8').replace('fonts/plus-jakarta-sans.woff2','data:font/woff2;base64,'+font);
  }
  if (name.endsWith('.html')) return buffer.toString('utf8')
    .replace(/<link[^>]+as="font"[^>]*>/g, tag=>exporting ? '' : tag)
    .replace(/<link[^>]+(?:manifest|https:\/\/fonts)[^>]*>/g,'')
    .replace(/<meta charset="UTF-8">/i,'$&\n<meta http-equiv="Content-Security-Policy" content="'+policy+'">\n<script src="role-fixture.js"></script>')
    .replace(/'serviceWorker' in navigator/g,'false')
    .replace(/https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec/g,'https://sample.invalid/exec')
    .replace(/<title>/,'<title>Sample • ');
  if (name.endsWith('.js')) return buffer.toString('utf8')
    .replace(/https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec/g,'https://sample.invalid/exec')
    .replace(/https:\/\/[\w-]+\.supabase\.co/g,'https://school.invalid')
    .replace(/const CONTACTS = \[[\s\S]*?\n  \];/,()=> 'const CONTACTS = '+JSON.stringify([
      {name:'Alex Santos',role:'SUS coordinator',messenger:'#',telegram:'#'},
      {name:'Casey Cruz',role:'Borrowing and returns',messenger:'#',telegram:'#'},
      {name:'Sam Garcia',role:'MEA IDs',messenger:'#',telegram:'#'}
    ])+';')
    .replace(/sb_publishable_[\w-]+/g,'fixture')
    .replace(/'serviceWorker' in navigator/g,'false')
    .replace(/window\.open\('\$\{c\.(?:messenger|telegram)\}'[^)]*\)/g,"showToast('Contact links are disabled in this preview.')");
  return buffer;
}
const exportIndex = process.argv.indexOf('--export');
if (exportIndex>=0) {
  const dest=path.resolve(process.argv[exportIndex+1]);
  if (fs.existsSync(dest)) throw Error('Choose a new output folder.');
  for (const name of assets.keys()) {
    const file=path.join(dest,name.slice(1));
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,preview(name));
  }
  console.log('Local sample written to '+dest);
} else {
  http.createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const pathname=url.pathname==='/'?'/index.html':url.pathname;
    const body=preview(pathname);
    if (!body || req.method!=='GET') {res.writeHead(404);return res.end();}
    res.writeHead(200,{'Content-Type':types[path.extname(pathname)]||'text/plain','Cache-Control':'no-store',
      'Content-Security-Policy':policy,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
    res.end(body);
  }).listen(Number(process.env.PORT||8787),'127.0.0.1',function(){
    console.log('Isolated preview at http://127.0.0.1:'+this.address().port+'/');
  });
}
