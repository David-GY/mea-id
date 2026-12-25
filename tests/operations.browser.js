// Run with Playwright in NODE_PATH and ENGINES=chromium,firefox,webkit.
// All requests, identities and mutations stay in the local role preview.
const assert = require('node:assert/strict');
const {runPreview} = require('./preview-browser');

async function checkLayout(page, screen) {
  const metrics = await page.evaluate(async () => {
    await document.fonts.ready;
    const root = document.documentElement;
    const overflow = [...document.querySelectorAll('button, input, select, dialog, .roster-row, .activity-row, .log-row, .saved-row')]
      .filter(el => {
        const rect = el.getBoundingClientRect();
        return rect.width && (rect.left < -1 || rect.right > root.clientWidth + 1);
      }).map(el => el.id || el.className);
    return {width:innerWidth, scroll:root.scrollWidth, overflow};
  });
  const {width} = page.viewportSize();
  assert.equal(metrics.width, width, screen+' viewport');
  assert.ok(metrics.scroll <= width + 1, screen+' page overflow');
  assert.deepEqual(metrics.overflow, [], screen+' controls or rows outside viewport');
}

async function focused(page, selector) {
  await page.locator(selector+':focus').waitFor();
}

async function moves(page) {
  return page.evaluate(() => rolePreview.requests.filter(req => req.action === 'moveTracker').map(req => req.p));
}

async function staffTools(page, role) {
  const tracker = ['admin','idAdmin','tracker'].includes(role);
  const dashboard = ['admin','idAdmin','dashboard'].includes(role);
  for (const [tool, allowed] of [['idtracker',tracker],['dashboard',dashboard],['review',role === 'admin']]) {
    const button = page.locator('#home-nav-'+tool);
    if (allowed) await button.waitFor();
    assert.equal(await button.isVisible(), allowed, role+' access to '+tool);
  }
  assert.equal(await page.locator('#home-staff-tools').isVisible(), tracker || dashboard, role+' staff section');
  if (!dashboard) {
    // A previously authorized history entry must not reopen restricted data.
    await page.evaluate(() => {
      for (const meaView of ['dashboard','activity-log']) {
        window.dispatchEvent(new PopStateEvent('popstate',{state:{meaView}}));
      }
    });
    assert.ok(await page.locator('#view-home.active').isVisible());
    assert.equal(await page.evaluate(() => rolePreview.requests.some(r => ['dashboardData','activity'].includes(r.action))), false);
  }
}

async function deniedTracker(page, url) {
  await page.goto(url+'/id-tracker.html', {waitUntil:'commit'});
  await page.waitForURL('**/index.html');
  await page.locator('#view-home.active').waitFor();
  assert.equal(await page.locator('#home-nav-idtracker').isVisible(), false);
  assert.equal(await page.evaluate(() => localStorage.getItem('mea_means_cache')), null);
}

async function trackerShift(page) {
  await page.locator('#home-nav-idtracker').tap();
  await page.locator('#destinationChooser').waitFor();
  await checkLayout(page,'Tracker destinations');
  assert.match(await page.locator('#operatorName').innerText(),/Bea Santos.*260103/);
  await page.locator('.choice.project').press('Enter');
  await focused(page,'#destinationTitle');
  await page.keyboard.press('Tab');
  await focused(page,'.change-destination');
  await page.keyboard.press('Tab');
  await focused(page,'#manualInput');
  const input = page.locator('#manualInput');
  const enter = async id => { await input.fill(id); await input.press('Enter'); };
  await enter('AB123');
  assert.equal(await input.getAttribute('aria-invalid'),'true');
  assert.deepEqual(await moves(page),[]);
  await page.evaluate(() => { rolePreview.dropOnce = 'moveTracker'; });
  await enter('260101');
  await page.locator('#syncPill:enabled').waitFor();
  assert.equal(await page.locator('.log-row.ok').count(),0);
  await page.locator('#syncPill').tap();
  await page.locator('.log-row.ok').waitFor();
  const attempts = await moves(page);
  assert.equal(attempts.length,2);
  assert.ok(attempts[0].moveId);
  assert.deepEqual(attempts[1],attempts[0], 'A lost response must retry the same move');
  const {actorId, data, sheet, moveId, clientId} = attempts[0];
  assert.deepEqual([actorId,data,sheet,moveId],['260103','260101','W/Proj',clientId]);
  assert.equal(await page.evaluate(() => rolePreview.ops.events.filter(e => e.targetId==='260101' && e.newState==='WITH_PROJECT').length),1);
  assert.equal(await page.locator('.log-row').count(),1);

  await input.fill('260102');
  await page.locator('.change-destination').tap();
  await focused(page,'#destinationHeading');
  await page.locator('.choice.inventory').tap();
  assert.equal(await input.inputValue(),'');
  await page.context().setOffline(true);
  await page.locator('#offlineBanner').waitFor();
  await input.fill('260102');
  await page.getByRole('button',{name:'Send ID'}).tap();
  await page.locator('.log-row.skip').waitFor();
  assert.equal((await moves(page)).length,2);
  await page.context().setOffline(false);
  await page.locator('.log-row.ok').filter({hasText:'260102'}).waitFor();
  assert.equal((await moves(page)).at(-1).sheet,'INVENTORY');
  await enter('260104');
  await enter('260104');
  await page.locator('.log-row.ok').filter({hasText:'260104'}).waitFor();
  assert.equal((await moves(page)).filter(move => move.data==='260104').length,1,'Double entry during cooldown');
  await enter('999999');
  await page.locator('.log-row.fail').waitFor();
  assert.match(await page.locator('#scanQueueDetails').innerText(),/999999/);
  await checkLayout(page,'Tracker session');

  await page.locator('#savedButton').press('Enter');
  await page.getByRole('dialog',{name:'Saved IDs'}).waitFor();
  assert.equal(await page.locator('.saved-row').count(),2,'Only confirmed inventory moves are receipts');
  await checkLayout(page,'Saved IDs');
  await page.locator('#savedSearch').fill('Nico');
  assert.equal(await page.locator('.saved-row').count(),1);
  assert.match(await page.locator('.saved-row').innerText(),/260104/);
  page.once('dialog',dialog => dialog.accept());
  await page.locator('#clearSaved').click();
  await page.locator('#savedSearch').fill('');
  assert.match(await page.locator('.saved-row').innerText(),/260102/);
  await page.locator('.modal-tab').filter({hasText:'W/Proj'}).click();
  assert.match(await page.locator('.saved-row').innerText(),/260101/);
  await page.keyboard.press('Escape');
  await page.locator('#savedOverlay').waitFor({state:'hidden'});
  await page.waitForFunction(() => !history.state?.saved);
  await focused(page,'#savedButton');
  assert.equal(await page.evaluate(() => rolePreview.ops.members.find(m => m.idNumber==='260104').state),'INVENTORY');

  await input.fill('260108');
  await page.locator('#savedButton').tap();
  await page.goBack();
  await page.locator('#savedOverlay').waitFor({state:'hidden'});
  await page.locator('#trackerOperations').waitFor();
  assert.equal(await input.inputValue(),'260108','Back from Saved IDs preserves the unsent ID');
  await page.locator('#trackerSettings').click();
  await page.locator('#trackerConnection summary').click();
  await page.locator('#testBtn').click();
  await page.locator('#testResult.ok').waitFor();
  await checkLayout(page,'Tracker settings');
  await page.locator('#trackerHelp').click();
  await page.locator('#page-help summary').first().click();
  await page.locator('#page-help .back-link').click();
  await page.waitForFunction(() => history.state?.trackerPage === 'page-main');
  assert.equal(await page.locator('#destinationTitle').innerText(),'Inventory');
  assert.equal((await moves(page)).length,5,'Receipt, settings and help actions must not move IDs');
}

async function dashboardShift(page) {
  await page.locator('#home-nav-dashboard').tap();
  const rows = page.locator('.roster-row');
  await rows.first().waitFor();
  await page.locator('#dashboard-activity-preview .activity-row').first().waitFor();
  await checkLayout(page,'Dashboard');
  assert.deepEqual(await page.locator('.metric-value').allTextContents(),['18','3','2','10']);
  assert.equal(await rows.count(),18);
  await page.locator('[data-roster="printing"]').press('Enter');
  await focused(page,'#roster-heading');
  assert.match(await rows.innerText(),/Luis Torres/);
  const project = page.locator('.readiness-row[data-project="STEPS"]');
  assert.match(await project.innerText(),/50%[\s\S]*5 of 10 deployed/);
  await project.tap();
  assert.equal(await rows.count(),10);
  await page.locator('#dashboard-state-select').selectOption('deployed');
  assert.equal(await rows.count(),5);
  await page.locator('#roster-search').fill('santos 260103');
  assert.match(await rows.innerText(),/Bea Santos/);
  await page.locator('#roster-search').fill('nonexistent');
  await page.locator('#dashboard-roster-list .dashboard-empty').waitFor();
  await page.locator('#roster-clear').tap();
  await focused(page,'#roster-search');
  assert.equal(await rows.count(),18);
  await page.locator('#view-all-activity-btn').tap();
  const events = page.locator('#activity-list .activity-row');
  await events.first().waitFor();
  await checkLayout(page,'Activity');
  assert.equal(await events.count(),5);
  await page.locator('#activity-search').fill('260101 Andrea');
  assert.match(await events.innerText(),/Mika Reyes/);
  await page.locator('#activity-refresh-btn').click();
  await page.locator('#activity-refresh-btn[aria-busy="false"]').waitFor();
  assert.equal(await events.count(),1);
  await page.goBack();
  await page.locator('#view-dashboard.active').waitFor();
  await page.locator('#dashboard-refresh-btn[aria-busy="false"]').waitFor();
  await page.context().setOffline(true);
  await page.locator('#dashboard-connection-state.offline').waitFor();
  await page.locator('#dashboard-refresh-btn').click();
  await page.locator('#dashboard-error').waitFor();
  assert.match(await page.locator('#dashboard-error').innerText(),/last update/i);
  assert.equal(await rows.count(),18);
  await page.context().setOffline(false);
  await page.locator('#dashboard-connection-state.online').waitFor();
  assert.deepEqual(await moves(page),[]);

  // Revoke access after a successful read. A denial is not an offline fallback.
  await page.evaluate(() => {
    const fixture = window.fetch;
    window.fetch = async (url,options) => {
      const action = new URL(url,location.href).searchParams.get('action');
      if (!['dashboardData','activity'].includes(action)) return fixture(url,options);
      return new Response(JSON.stringify({ok:false,code:'FORBIDDEN',retryable:false,error:'This account cannot open these records.'}));
    };
  });
  await page.locator('#dashboard-refresh-btn').click();
  await page.locator('#dashboard-error').waitFor();
  assert.equal(await rows.count(),0,'Denied access must clear the previous roster');
  assert.equal(await page.locator('.activity-row').count(),0);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(k => /^mea_(activity|dashboard)_cache/.test(k))),false);
}

async function adminHandover(page) {
  await page.locator('#home-nav-idtracker').click();
  await page.locator('.choice.deploy').click();
  await checkLayout(page,'Admin deployment');
  await page.locator('#scanCircle').click();
  await page.locator('#scanCircle[aria-pressed="true"]').waitFor();
  // Simulate a text record twice in quick succession without reading physical tags.
  await page.evaluate(() => {
    const tag = {message:{records:[{data:new TextEncoder().encode('260101')}]}};
    window.previewReader.onreading(tag);
    window.previewReader.onreading(tag);
  });
  await page.locator('.log-row.ok').waitFor();
  assert.equal((await moves(page)).length,1);
  await page.locator('#savedButton').click();
  assert.equal(await page.locator('#scanCircle').getAttribute('aria-pressed'),'false');
  assert.match(await page.locator('.saved-row').innerText(),/260101/);
  await page.keyboard.press('Escape');
  await page.locator('.operator-bar a').click();
  await page.locator('#home-nav-dashboard').click();
  await page.locator('.roster-row').first().waitFor();
  await checkLayout(page,'Admin dashboard');
  await page.locator('#dashboard-find-btn').press('Enter');
  await focused(page,'#roster-search');
  await page.locator('#roster-search').fill('260101');
  assert.equal(await page.locator('.roster-row .state-pill').innerText(),'Deployed');
  await page.locator('#view-all-activity-btn').click();
  await page.locator('#activity-search').fill('260101 deployed');
  const event = page.locator('#activity-list .activity-row');
  await event.first().waitFor();
  assert.equal(await event.count(),1);
  assert.match(await event.innerText(),/Mika Reyes[\s\S]*In inventory[\s\S]*Deployed[\s\S]*Andrea Lim/);
}

runPreview(async ({engine,open,url}) => {
  for (const role of ['member','guest','id','project','idAdmin','tracker','dashboard','admin']) {
    const size = role === 'admin' ? {width:1280,height:800,theme:'garden'} :
      role === 'idAdmin' ? {width:844,height:390} : {width:320,height:568};
    if (role === 'admin') size.init = () => { window.NDEFReader = class { async scan() { window.previewReader = this; } }; };
    const page = await open(role,size);
    try {
      await staffTools(page,role);
      if (role === 'tracker') await trackerShift(page);
      else if (role === 'admin') await adminHandover(page);
      else if (role === 'idAdmin') {
        await page.locator('#home-nav-dashboard').click();
        await page.locator('.roster-row').first().waitFor();
        await checkLayout(page,'ID admin landscape');
      } else {
        await deniedTracker(page,url);
        if (role === 'dashboard') await dashboardShift(page);
      }
    } finally { await page.close(); }
    console.log(engine,role,'operations passed');
  }
}).catch(error => { console.error(error); process.exitCode = 1; });
