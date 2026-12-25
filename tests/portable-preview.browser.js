// Test a generated copy directly from the filesystem, with network access blocked.
// Usage: node tests/portable-preview.browser.js "path to the exported folder"
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL}=require('node:url');
const pw = require('playwright');
const {addItem}=require('./preview-browser');

const dir = path.resolve(process.argv[2] || path.join(__dirname,'..','..','SUScart Preview'));
const url = pathToFileURL(path.join(dir,'index.html')).href;
for (const name of fs.readdirSync(dir,{recursive:true})) {
  assert.doesNotMatch(name,/^(?:sw\.js|vendor|apps-script|\.git|tests)/);
  if (!/\.(html|css|js)$/i.test(name)) continue;
  const contents = fs.readFileSync(path.join(dir,name),'utf8');
  assert.doesNotMatch(contents,/https:\/\/\w+\.supabase\.co|sb_publishable_|https:\/\/(?:m\.me|t\.me|script\.google\.com\/macros\/s\/[-\w]{20,})\//,name);
  if (name.endsWith('.html')) {
    assert.match(contents,/connect-src 'none'/);
    assert.match(contents,/<script src="role-fixture\.js"><\/script>/);
  }
}

async function check(engine) {
  const browser = await pw[engine].launch({headless:true});
  const errors = [];
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,reducedMotion:'reduce'});
    page.setDefaultTimeout(6500);
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',msg=>{ if(msg.type()==='error') errors.push(msg.text().slice(0,160)); });
    await page.route('**/*',route=>{
      const address = route.request().url();
      if (/^(file|blob|data):/.test(address)) return route.continue();
      errors.push('Non-local request '+new URL(address).origin);
      return route.abort();
    });
    const bar = page.locator('#sample-bar select');
    const ready = async role=>{
      await page.waitForURL(new RegExp('as='+role+'(?:&|$)'));
      await page.waitForLoadState('load');
      await page.locator(role==='login'?'#view-login.active':'#view-home.active .recent-item').first().waitFor();
      assert.equal(await bar.inputValue(),role);
    };
    const change = async role=>{await bar.selectOption(role);await ready(role);};
    await page.goto(url);
    await page.locator('#view-home.active .recent-item').first().waitFor();
    assert.equal(await bar.inputValue(),'member');
    assert.equal(await page.evaluate(async()=>{
      await document.fonts.ready;
      return [...document.fonts].some(font=>font.status==='loaded' && /Plus Jakarta Sans/.test(font.family));
    }),true);
    await addItem(page,'markers','BORROWING',2);
    await page.locator('#cart-icon-btn').click();
    assert.match(await page.locator('#cart-list').innerText(),/Whiteboard Markers/);
    await page.locator('#cart-checkout-btn').click();
    await page.locator('#submit-order-btn').click();
    await page.locator('#checkout-result-panel [data-outcome="committed"]').waitFor();
    await change('login');
    await page.locator('#login-id-input').fill('260106');
    await page.locator('#login-id-input').press('Enter');
    await ready('id');
    await change('login');
    await page.locator('#google-login').click();
    await ready('member');
    await change('guest');
    assert.ok(await page.locator('#home-nav-idtracker').isHidden());
    await change('admin');
    await page.locator('#home-nav-idtracker').click();
    await page.locator('#destinationChooser .choice.inventory').click();
    await page.locator('#manualInput').fill('260101');
    await page.locator('#manualInput').press('Enter');
    await page.locator('.log-row.ok').waitFor();
    assert.equal(await bar.inputValue(),'admin');
    await change('dashboard');
    await page.locator('#home-nav-dashboard').click();
    await page.locator('.roster-row').first().waitFor();
    await page.locator('#sample-bar button').click();
    await page.locator('#view-home.active .recent-item').first().waitFor();
    assert.equal(await page.evaluate(()=>Object.keys(rolePreview.source.receipts).length),0);
    assert.deepEqual(errors,[]);
    console.log(engine,'file preview, embedded type, sample checkout, both logins, roles, tracker, dashboard and reset passed');
  } finally {await browser.close();}
}
(async()=>{
  for (const engine of (process.env.ENGINES || 'chromium').split(',')) await check(engine);
})().catch(e=>{console.error(e);process.exitCode=1;});
