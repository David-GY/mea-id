// Shared test harness. Host a new preview on loopback and fail any external request.
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const assert = require('node:assert/strict');
const playwright = require('playwright');

async function runPreview(run) {
  const server = spawn(process.execPath,[require.resolve('./serve-preview')],{
    env:{...process.env, PORT:'0'},stdio:['ignore','pipe','inherit'],windowsHide:true
  });
  try {
    const [output] = await once(server.stdout,'data');
    const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    for (const engine of (process.env.ENGINES || 'chromium').split(',')) {
      const browser = await playwright[engine].launch({headless:true});
      const errors = [];
      try {
        const open = async (role,options={}) => {
          const {width=390,height=844,theme='dark',clean=true,init,axe} = options;
          const page = await browser.newPage({
            viewport:{width,height},screen:{width,height},isMobile:width<720 && engine!=='firefox',hasTouch:width<720,
            reducedMotion:'reduce',serviceWorkers:'block'
          });
          page.setDefaultTimeout(5000);
          page.on('pageerror',error => errors.push(role+' — '+error.message));
          page.on('response',res => {
            if (res.status() >= 400) errors.push(res.status()+' '+res.url());
          });
          await page.route('**/*',route => {
            const target = new URL(route.request().url());
            if (target.origin === url || ['blob:','data:'].includes(target.protocol)) return route.continue();
            errors.push('External request blocked '+target.origin);
            return route.abort();
          });
          await page.addInitScript(value => localStorage.setItem('mea_appearance',value),theme);
          if (init) await page.addInitScript(init);
          if (axe) await page.addInitScript({content:axe});
          await page.goto(url+'/?as='+role+(clean?'&clean=1':''),{waitUntil:'domcontentloaded'});
          await page.locator('#view-'+(role==='login'?'login':'home')+'.active').waitFor();
          if (role!=='login') await page.locator('#view-home .recent-item').first().waitFor({state:'attached'});
          await page.evaluate(() => document.fonts.ready);
          return page;
        };
        await run({open,engine,url});
        assert.deepEqual(errors,[],engine+' console and network failures: '+errors.join(', '));
      } finally { await browser.close(); }
    }
  } finally { server.kill(); }
}

async function addItem(page,item,action,quantity=1,reason='') {
  await page.locator('#bottom-nav [data-view="catalog"]').click();
  await page.locator('#catalog-container [data-supply-id="'+item+'"]').click();
  if (reason) await page.locator('#special-reason').fill(reason);
  await page.locator('#sheet-quantity').fill(String(quantity));
  await page.locator('[data-sheet-action="'+(action||'BORROWING')+'"]').click();
  await page.locator('#workflow-dialog').waitFor({state:'hidden'});
}

module.exports = {runPreview,addItem};
