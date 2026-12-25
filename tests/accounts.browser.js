// Fictional identities only. No OAuth redirect, email or request leaves loopback.
'use strict';
const assert = require('node:assert/strict');
const {runPreview,addItem} = require('./preview-browser');
async function identity(page) {
  return page.evaluate(()=>({owner:state.lastId?.idNumber || null,cart:Object.keys(state.cart).length,
    reviewer:window.meaCanReview(),outstanding:window.meaHistoryRecords?.length || 0}));
}
async function clickSettings(page) {
  await page.locator('#account-btn').click();
  await page.locator('#view-settings.active').waitFor();
}
async function waitForAccount(page,role) {
  await page.waitForURL(new RegExp('as='+role+'(?:&|$)'));
  await page.locator('#view-home.active .recent-item').first().waitFor();
}
async function logout(page) {
  await clickSettings(page);
  await page.locator('#logout-link').click();
  await page.locator('#view-login.active').waitFor();
  assert.deepEqual(await identity(page),{owner:null,reviewer:false,cart:0,outstanding:0});
  assert.ok(await page.locator('#app-header').isHidden());
  assert.equal(await page.locator('#cart-list [data-edit],#history-special-list [data-record],.roster-row').count(),0);
}
async function signIn(page) {
  const number = page.locator('#login-id-input');
  await number.fill('42');
  await number.press('Enter');
  assert.equal(await number.getAttribute('aria-invalid'),'true');
  assert.match(await page.locator('#login-error').innerText(),/6-digit/);
  assert.equal(await page.evaluate(()=>rolePreview.requests.filter(r=>r.action==='login').length),0);
  await number.fill('999999');
  await page.locator('#login-enter-btn').click();
  await page.locator('#login-error').filter({hasText:/not recognized/i}).waitFor();
  await number.fill('260106');
  await number.press('Enter');
  await waitForAccount(page,'id');
  assert.equal((await identity(page)).owner,'260106');
  await addItem(page,'markers','BORROWING',2);
  await logout(page);
  await page.goBack();
  await page.locator('#view-login.active').waitFor();
  assert.ok(await page.locator('#view-catalog').isHidden());
  assert.equal((await identity(page)).owner,null);
  await page.evaluate(()=>{rolePreview.googleEnabled=false;});
  await page.locator('#google-login').click();
  await page.locator('#google-login-status').filter({hasText:/awaiting setup/}).waitFor();
  assert.ok(await page.locator('#login-enter-btn').isEnabled());
  await page.evaluate(()=>{rolePreview.googleEnabled=true;});
  await page.locator('#google-login').click();
  await waitForAccount(page,'member');
  assert.equal((await identity(page)).owner,'260101');
  assert.equal((await identity(page)).cart,0,'another account cannot see the ID-only cart');
  await clickSettings(page);
  assert.ok(await page.locator('#google-connect').isHidden());
  assert.ok(await page.locator('#maintenance-controls').isHidden());
  for (const theme of ['plum','garden','coffee','dark']) {
    await page.locator('#appearance-select').selectOption(theme);
    assert.deepEqual(await page.evaluate(()=>[document.documentElement.dataset.appearance,localStorage.getItem('mea_appearance')]),[theme,theme]);
  }
  await page.locator('#app-header [data-view="help"]').click();
  const question = page.locator('.help-topics summary').first();
  await question.press('Enter');
  assert.match(await page.locator('.help-topics details[open]').innerText(),/combine both/i);
  const windows = page.context().pages().length;
  await page.locator('#help-contact-list button').first().click();
  await page.locator('#toast.show').filter({hasText:/disabled in this preview/i}).waitFor();
  assert.equal(page.context().pages().length,windows);
  await logout(page);
  await number.fill('260106');
  await page.locator('#login-enter-btn').click();
  await waitForAccount(page,'id');
  assert.equal((await identity(page)).cart,1,'returning member recovers their own cart');
}
async function checkAdmin(page) {
  await clickSettings(page);
  const button=page.locator('#maintenance-status-btn');
  await button.click();
  await page.locator('#maintenance-status').filter({hasText:/last reconciliation/i}).waitFor();
  assert.equal(await page.evaluate(()=>rolePreview.requests.filter(r=>r.action==='maintenanceStatus').length),1);
  await page.locator('#bottom-nav [data-view="home"]').click();
  await page.locator('#home-nav-dashboard').click();
  await page.locator('.roster-row').first().waitFor();
  await logout(page);
  await page.goBack();
  await page.locator('#view-login.active').waitFor();
  assert.equal(await page.locator('.roster-row,.activity-row').count(),0);
}
runPreview(async({open,engine})=>{
  for(const [role,width,fn] of [['login',360,signIn],['admin',1280,checkAdmin]]) {
    const page = await open(role,{width});
    await fn(page);
    await page.close();
    console.log(engine,width,fn.name,'passed');
  }
}).catch(e=>{console.error(e);process.exitCode=1;});
