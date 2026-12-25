// Exercise the actual service worker in a disposable local scope. The page uses
// the fictional provider while the browser loads the real first-party shell.
'use strict';
const assert = require('node:assert/strict');
const {once} = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const playwright = require('playwright');
const {addItem} = require('./preview-browser');
const root = path.resolve(__dirname,'..');
const app = '/test-club/';
const headers = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.json':'application/json','.css':'text/css; charset=utf-8','.woff2':'font/woff2',
  '.svg':'image/svg+xml','.png':'image/png'};
const paths = new Set([...fs.readFileSync(path.join(root,'sw.js'),'utf8')
  .split('const APP_SHELL = [')[1].split('];')[0].matchAll(/'\.\/([^']*)'/g)].map(m=>m[1]));
assert.ok(paths.has('index.html') && paths.has('id-tracker.html'));
const missing = [];
const server = http.createServer((req,res) => {
  const pathname = new URL(req.url,'http://localhost').pathname;
  const name = pathname.slice(app.length);
  if (!pathname.startsWith(app) || req.method !== 'GET' || (!paths.has(name) && name!=='sw.js') || name.includes('..')) {
    missing.push(pathname);
    res.writeHead(404); return res.end();
  }
  const file = path.join(root,name || 'index.html');
  if (!fs.existsSync(file)) { missing.push(name); res.writeHead(404); return res.end(); }
  res.writeHead(200,{'Content-Type':headers[path.extname(file)],'Cache-Control':'no-store',
    'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'self'"});
  fs.createReadStream(file).pipe(res);
});
async function checkCache(page,base) {
  const entries = await page.evaluate(async () => {
    const cachesForThisApp = (await caches.keys()).filter(k=>k.startsWith('mea-app:'));
    const urls = [];
    for (const key of cachesForThisApp) {
      for (const request of await (await caches.open(key)).keys()) urls.push(request.url);
    }
    return urls.sort();
  });
  assert.deepEqual(entries,[...paths].map(p=>base+p).sort(),'only bare app shell URLs belong in the cache');
}
async function test(browser,engine,base) {
  const context = await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'allow'});
  const errors = [];
  await context.addInitScript({path:path.join(__dirname,'role-fixture.js')});
  // Firefox routes navigations at the protocol layer before the service worker.
  // The server's policy restricts all resources and connections to the loopback host.
  if (engine==='firefox') context.on('request',request=>{
    if (!request.url().startsWith(base) && !/^(about|blob|data):/.test(request.url())) errors.push('Outside request '+new URL(request.url()).origin);
  });
  else await context.route('**/*',route=>{
    const url=route.request().url();
    if (url.startsWith(base) || /^(about|blob|data):/.test(url)) return route.continue();
    errors.push('Outside request '+new URL(url).origin);
    return route.abort();
  });
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(7000);
  const home = () => page.locator('#view-home.active .recent-item').first().waitFor({state:'attached'});
  const records = () => page.evaluate(()=>rolePreview.requests.filter(r=>r.action==='checkout').map(r=>r.p));
  const tab = view => page.locator('#bottom-nav [data-view="'+view+'"]').click();
  const offline = async value => {
    await context.setOffline(value);
    await page.waitForFunction(value=>navigator.onLine!==value,value);
  };
  try {
    await page.goto(base+'index.html?as=id&clean=1');
    await home();
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    await checkCache(page,base);
    await addItem(page,'markers','BORROWING',2);
    await tab('history');
    await page.locator('[data-return-id="BR-147"]').waitFor();
    await offline(true);
    await page.reload({waitUntil:'domcontentloaded'});
    await home();
    await tab('catalog');
    await page.locator('#catalog-container [data-supply-id="markers"]').waitFor();
    assert.match(await page.locator('#view-catalog').innerText(),/saved copy/i);
    await tab('history');
    await page.locator('[data-return-id="BR-147"]').waitFor();
    assert.match(await page.locator('#history-sync').innerText(),/offline|saved/i);
    await tab('cart');
    assert.equal(await page.locator('[data-cart-index]').count(),1);
    await page.locator('#cart-checkout-btn').click();
    assert.match(await page.locator('#checkout-hint').innerText(),/offline/i);
    await page.locator('#submit-order-btn').click();
    await page.locator('#checkout-result-panel [data-outcome=queued]').waitFor();
    assert.deepEqual(await records(),[]);
    await page.reload({waitUntil:'domcontentloaded'});
    await home();
    await tab('cart');
    await page.locator('#checkout-result-panel [data-outcome=queued]').waitFor();
    // Browser reconnect events may be lost across an offline reload. Both queues
    // also perform their own 20-second replay check.
    await offline(false);
    await page.locator('#checkout-result-panel [data-outcome=committed]').waitFor({timeout:25000});
    const synced = await records();
    assert.equal(synced.length,1);
    assert.equal(synced[0].groups[0].items[0].qty,2);
    assert.equal(await page.locator('[data-cart-index]').count(),0);
    await checkCache(page,base);
    console.log(engine,paths.size,'cached shell assets, saved ID cart, history and one queued replay passed');

    // A verified cart remains a draft while offline. It never falls back to ID-only delivery.
    await page.goto(base+'?as=member&clean=1');
    await home();
    await addItem(page,'tape','CONSUMING',3);
    await offline(true);
    await tab('cart');
    await page.locator('#cart-checkout-btn').click();
    assert.match(await page.locator('#checkout-hint').innerText(),/reconnect/i);
    await page.locator('#submit-order-btn').click();
    await page.locator('#view-cart.active').waitFor();
    assert.deepEqual(await records(),[]);
    assert.equal(await page.locator('[data-cart-index]').count(),1);
    assert.match(await page.locator('#cart-feedback').innerText(),/reconnect/i);
    await offline(false);
    await page.goto(base+'?as=tracker&clean=1');
    await home();
    await page.locator('#home-nav-idtracker').click();
    await page.locator('#destinationChooser').waitFor();
    await offline(true);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('#destinationChooser').waitFor();
    await page.locator('.choice.project').click();
    const input = page.locator('#manualInput');
    await input.fill('260101');
    await input.press('Enter');
    await page.locator('#syncPill').waitFor();
    assert.equal(await page.locator('.log-row.ok').count(),0);
    await offline(false);
    await page.locator('.log-row.ok').waitFor({timeout:25000});
    const sent = await page.evaluate(()=>rolePreview.requests.filter(r=>r.action==='moveTracker').map(r=>r.p));
    assert.equal(sent.length,1);
    assert.equal(sent[0].actorId,'260103');
    assert.equal(sent[0].data,'260101');
    assert.equal(sent[0].sheet,'W/Proj');
    await checkCache(page,base);
    assert.deepEqual(errors,[]);
    console.log(engine,'school draft, ID Tracker offline reload and confirmed move passed');
  } finally {await context.close();}
}
(async () => {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = 'http://127.0.0.1:'+server.address().port+app;
  try {
    for(const engine of (process.env.ENGINES || 'chromium').split(',')) {
      const browser = await playwright[engine].launch({headless:true});
      try { await test(browser,engine,base); } finally {await browser.close();}
    }
    assert.deepEqual(missing,[],'Shell omits an asset referenced by the app');
  } finally {server.close();server.closeAllConnections();}
})().catch(e=>{console.error(e);process.exitCode=1;});
