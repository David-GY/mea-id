// Check page-width reflow AND whether important controls can actually be reached.
'use strict';
const assert = require('node:assert/strict');
const {runPreview} = require('./preview-browser');
const actions = '[data-sheet-action]';
const supplies = id=>'#catalog-container [data-supply-id="'+id+'"]';
async function fits(page,label) {
  const overflow = await page.evaluate(()=>{
    const els = [document.documentElement,...document.querySelectorAll(
      '#workflow-dialog[open], #workflow-dialog[open] .sheet-actions, .view.active .cart-entry, #bottom-nav, .view.active .page-heading')];
    return els.filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.id||el.className,el.scrollWidth,el.clientWidth]);
  });
  assert.deepEqual(overflow,[],label);
}
async function reachable(button) {
  // Keyboard focus can settle one frame before WebKit scrolls the dialog.
  // Observe actual visibility without scrolling on behalf of the user.
  await button.page().waitForFunction(b=>{
    const rect=b.getBoundingClientRect();
    const middle=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
    return rect.x>=-1 && rect.y>=-1 && rect.right<=innerWidth+1 && rect.bottom<=innerHeight+1 && !!middle && b.contains(middle);
  },await button.elementHandle(),{timeout:2500});
}
async function shortScreen(page,width,height) {
  await page.locator('#home-nav-inventory').click();
  for (const id of ['markers','radio']) {
    await page.locator(supplies(id)).click();
    await fits(page,width+'×'+height+' '+id);
    const list=page.locator(actions);
    assert.equal(await list.count(),id==='radio'?1:2);
    for (const button of await list.all()) await reachable(button);
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!history.state.itemSheet);
  }
}
async function largeType(page) {
  await page.addStyleTag({content:'html{font-size:200%!important}'});
  await fits(page,'large Home');
  await page.locator('#home-nav-inventory').click();
  await fits(page,'large supplies');
  await page.locator(supplies('markers')).press('Enter');
  await fits(page,'large sheet');
  await page.locator('#sheet-quantity').fill('100');
  await page.locator('#sheet-plus').focus();
  for (const action of ['BORROWING','CONSUMING']) {
    await page.keyboard.press('Tab');
    const focused = page.locator('[data-sheet-action="'+action+'"]:focus');
    await focused.waitFor();
    await reachable(focused);
  }
  await page.keyboard.press('Enter');
  await page.locator('#workflow-dialog').waitFor({state:'hidden'});
  await page.locator('#cart-icon-btn').click();
  assert.equal(await page.locator('#cart-badge').innerText(),'99+');
  await fits(page,'large cart');
  const links=page.locator('#bottom-nav .nav-btn');
  for (const nav of await links.all()) await reachable(nav);
  await page.locator('#cart-checkout-btn').click();
  await page.locator('#submit-order-btn').scrollIntoViewIfNeeded();
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  await fits(page,'large checkout');
  await reachable(page.locator('#submit-order-btn'));
}
async function catalog(page) {
  await page.locator('#home-nav-inventory').click();
  const query = page.locator('#catalog-search');
  await query.fill('not a supply');
  await page.locator('.catalog-inline-btn').click();
  assert.equal(await query.inputValue(),'');
  await page.locator('#format-list-btn').click();
  assert.equal(await page.locator('#format-list-btn').getAttribute('aria-pressed'),'true');
  await page.locator('#catalog-sort').selectOption('name');
  assert.match(await page.locator('#catalog-container .item-title').first().innerText(),/^A4/);
  await page.locator('#all-categories').click();
  assert.equal(await page.locator('#all-categories').getAttribute('aria-expanded'),'true');
  await page.locator('#category-chip-row button').filter({hasText:'Adhesives'}).click();
  await page.locator(supplies('tape')).waitFor();
  assert.equal(await page.locator(supplies('markers')).count(),0);
  await page.locator('#category-chip-row button').first().click();
  await page.evaluate(()=>{rolePreview.offline=true;});
  await page.locator('#catalog-refresh').click();
  await page.locator('#catalog-sync').filter({hasText:/saved copy/i}).waitFor();
  await page.locator(supplies('markers')).waitFor();
  await page.evaluate(()=>{rolePreview.offline=false; rolePreview.empty=true;});
  await page.locator('#catalog-refresh').click();
  await page.locator('.catalog-dino').waitFor();
  await page.evaluate(()=>{
    rolePreview.empty=false;
    Object.assign(rolePreview.inventory[0],{title:'A very long supply name · '+'X'.repeat(80),location:'Upper cupboard '+'B'.repeat(70),notes:'Check the handover form. '.repeat(40)});
  });
  await page.locator('#catalog-refresh').click();
  await page.locator(supplies('markers')).waitFor();
  await fits(page,'long title list');
  await page.locator(supplies('markers')).click();
  await fits(page,'long description');
  const first=page.locator(actions).first();
  await first.scrollIntoViewIfNeeded();
  await reachable(first);
}
runPreview(async({engine,open})=>{
  for(const [width,height,theme,test] of [
    [320,568,'dark',shortScreen],[568,320,'garden',shortScreen],[844,390,'coffee',shortScreen],
    [320,640,'plum',largeType],[390,844,'garden',largeType],[360,720,'coffee',catalog]
  ]) {
    const page=await open('member',{width,height,theme});
    await test(page,width,height);
    console.log(engine,width,height,test.name,'passed');
    await page.close();
  }
}).catch(error=>{console.error(error);process.exitCode=1;});
