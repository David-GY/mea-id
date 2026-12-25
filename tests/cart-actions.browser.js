// Direct item actions, mixed uses, accessible editing and checkout recovery.
// Run with ENGINES=chromium,firefox,webkit and Node Playwright available.
const assert = require('node:assert/strict');
const {runPreview, addItem} = require('./preview-browser');

const sheet = '#workflow-dialog';
const input = '#sheet-quantity';
const borrow = '[data-sheet-action="BORROWING"]';
const consume = '[data-sheet-action="CONSUMING"]';
const receipt = '#checkout-result-panel ';
const cart = page => page.locator('#cart-icon-btn').click();
const edit = (page,index=0) => page.locator('[data-cart-index="'+index+'"] [data-edit]').click();
const selectItem = (page,id='markers') => page.locator('#catalog-container [data-supply-id="'+id+'"]').click();
const amounts = page => page.evaluate(() => Object.values(state.cart).map(line=>[line.item.id,line.action,line.qty]));
const deliveries = page => page.evaluate(() => window.rolePreview.requests.filter(row=>row.action==='checkout').map(row=>row.p.groups));
async function save(page,button,value) {
  if (value !== undefined) await page.locator(input).fill(String(value));
  await page.locator(button).click();
  await page.locator(sheet).waitFor({state:'hidden'});
}
async function checkButtons(page,approval=false) {
  const result = await page.locator('#workflow-body').evaluate(body => {
    const actions = body.querySelector('.sheet-actions');
    const rects = [...actions.children].map(b => b.getBoundingClientRect());
    return {
      labels:[...actions.children].map(b => b.querySelector('span').textContent),
      last:body.lastElementChild===actions,
      after:actions.getBoundingClientRect().top>=body.querySelector('.qty-stepper').getBoundingClientRect().bottom-1,
      equal:rects.every(r=>Math.abs(r.width-rects[0].width)<1 && r.height>=44),
      fits:body.scrollWidth<=body.clientWidth+1 && document.documentElement.scrollWidth<=innerWidth+1
    };
  });
  assert.deepEqual(result,{labels:approval?['Borrow']:['Borrow','Consume'],last:true,after:true,equal:true,fits:true});
  assert.equal(await page.locator('#sheet-save').count(),0);
}

async function direct(page) {
  await page.locator('#bottom-nav [data-view="catalog"]').click();
  await selectItem(page);
  await checkButtons(page);
  for (const n of ['','0','-1','2.5','10000']) {
    await page.locator(input).fill(n);
    await page.locator(borrow).click();
    assert.equal(await page.locator(input).getAttribute('aria-invalid'),'true');
    assert.ok((await page.locator('#sheet-error').innerText()).length);
    assert.deepEqual(await amounts(page),[]);
  }
  await save(page,borrow,2);
  assert.deepEqual(await amounts(page),[['markers','BORROWING',2]]);
  await selectItem(page);
  assert.equal(await page.locator(input).inputValue(),'2');
  await save(page,borrow,12);
  await selectItem(page);
  await save(page,consume,12);
  assert.deepEqual(await amounts(page),[['markers','BORROWING',12],['markers','CONSUMING',12]]);
  await cart(page);
  assert.equal(await page.locator('#toast.show').count(),0);
  assert.match(await page.locator('#cart-summary').innerText(),/24 in cart, 18 recorded/);
  assert.equal(await page.getByRole('button',{name:/Edit Whiteboard Markers · Consume/}).count(),1);
  await page.locator('#cart-checkout-btn').click();
  assert.match(await page.locator('#checkout-hint').innerText(),/24 in cart, 18 recorded/);
  assert.deepEqual(await deliveries(page),[],'no submission on add or review');

  await page.locator('#bottom-nav [data-view="catalog"]').click();
  await selectItem(page);
  assert.equal(await page.locator(input).inputValue(),'','mixed quantities require an explicit choice');
  await save(page,consume,3);
  await cart(page);
  assert.equal(await page.locator('.stock-advisory').count(),0);
  await edit(page);
  await page.locator(input).fill('2');
  await page.locator(consume).click();
  await page.locator('#cancel-combine').click();
  assert.deepEqual(await amounts(page),[['markers','BORROWING',12],['markers','CONSUMING',3]]);
  await edit(page);
  await page.locator(input).fill('2');
  await page.locator(consume).click();
  await page.locator('#combine-cart').click();
  assert.deepEqual(await amounts(page),[['markers','CONSUMING',5]]);
  await edit(page);
  await save(page,borrow,4);
  assert.deepEqual(await amounts(page),[['markers','BORROWING',4]]);
  await page.locator('[data-remove]').click();
  assert.deepEqual(await amounts(page),[]);
  await page.locator('#undo-remove').click();
  assert.deepEqual(await amounts(page),[['markers','BORROWING',4]]);
  await page.locator('#bottom-nav [data-view="catalog"]').click();
  await selectItem(page,'ids');
  await checkButtons(page,true);
  assert.match(await page.locator('#special-masterfile-help').innerText(),/masterfile/i);
  await page.locator('#special-reason').fill('Registration desk. Sample project masterfile.');
  await save(page,borrow,1);
  await cart(page);
  await edit(page,1);
  assert.match(await page.locator('#special-reason').inputValue(),/Registration desk/);
  await save(page,borrow,2);
  assert.deepEqual(await amounts(page),[['markers','BORROWING',4],['ids','BORROWING',2]]);
  assert.deepEqual(await deliveries(page),[]);
}

async function checkout(page) {
  await cart(page);
  await page.locator('#cart-checkout-btn').click();
  await page.locator('#committee-input').fill('Sample event');
  await page.locator('#submit-order-btn').click();
}
async function recovery(page) {
  await addItem(page,'markers','BORROWING',2);
  await addItem(page,'tape','CONSUMING',1);
  await selectItem(page,'radio');
  await checkButtons(page,true);
  assert.match(await page.locator('.manual-verification').innerText(),/FIN approval required/);
  assert.doesNotMatch(await page.locator('.sheet-availability').innerText(),/SUS/);
  await page.locator('#special-reason').fill('Event safety');
  await save(page,borrow,3);
  await cart(page);
  assert.match(await page.locator('#cart-list').innerText(),/FIN approval required/);
  await page.locator('#cart-checkout-btn').click();
  assert.match(await page.locator('#checkout-summary-body').innerText(),/FIN approval/);
  await page.evaluate(()=>{ window.rolePreview.rejectConsume=true; });
  await checkout(page);
  for (const status of ['committed','pending_review','rejected']) {
    await page.locator(receipt+'[data-outcome="'+status+'"]').waitFor();
  }
  assert.deepEqual(await amounts(page),[['tape','CONSUMING',1]],'keep only the declined group editable');
  const groups = await deliveries(page);
  assert.equal(groups.length,1);
  assert.equal(groups[0].length,3);
  assert.equal(groups[0].find(g=>g.requestOnly).items[0].reason,'Event safety');
  await page.evaluate(()=>{window.rolePreview.rejectConsume=false; window.rolePreview.dropOnce='checkout';});
  await checkout(page);
  if (await page.evaluate(()=>window.rolePreview.role==='id')) {
    // A lost reply for an ID-only checkout goes to the existing device queue.
    await page.locator(receipt+'[data-outcome="queued"]').waitFor();
    assert.deepEqual(await amounts(page),[]);
    await page.locator('#orderSyncPill').click();
  } else {
    await page.locator(receipt+'[data-check-result]').waitFor();
    assert.ok(await page.locator('#cart-checkout-btn').isDisabled());
    assert.ok(await page.locator('[data-edit]').isDisabled());
    await page.locator(receipt+'[data-check-result]').click();
  }
  await page.locator(receipt+'[data-outcome="committed"]').waitFor();
  const attempts = await deliveries(page);
  assert.equal(attempts.length,3);
  assert.deepEqual(attempts[1],attempts[2],'same client ID and payload after lost response');
  assert.equal(attempts[1].length,1);
  assert.equal(await page.evaluate(()=>Object.keys(window.rolePreview.source.receipts).length),3);
  assert.deepEqual(await amounts(page),[]);
}
async function navigation(page) {
  await page.locator('#home-nav-inventory').click();
  const search = page.locator('#catalog-search');
  await search.fill('marker');
  await page.locator('#catalog-container [data-supply-id="markers"]').press('Enter');
  await page.locator(input).fill('15');
  await page.goBack();
  await page.locator(sheet).waitFor({state:'hidden'});
  assert.equal(await search.inputValue(),'marker');
  assert.equal(await page.locator('#view-catalog.active').count(),1);
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.supplyId),'markers');
  assert.deepEqual(await amounts(page),[]);
  await page.goForward();
  await page.locator(borrow).waitFor();
  assert.equal(await page.locator(input).inputValue(),'1','forward cannot restore an unsaved amount');
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!history.state?.itemSheet);
  await page.locator('#catalog-search-clear').click();
  const last = page.locator('#catalog-container [data-supply-id]').last();
  await last.scrollIntoViewIfNeeded();
  const previous = await page.evaluate(()=>scrollY);
  assert.ok(previous>100);
  await last.click();
  await page.goBack();
  await page.locator(sheet).waitFor({state:'hidden'});
  assert.ok(Math.abs(await page.evaluate(()=>scrollY)-previous)<4,'keep catalog position');
  await page.goBack();
  await page.locator('#view-home.active').waitFor();
  for(const id of ['markers','tape','radio','cord','clips','scissors']) {
    await addItem(page,id,'BORROWING',2,id==='radio'?'Training':'');
  }
  await cart(page);
  const before = await amounts(page);
  await page.locator('#cart-summary-jump').click();
  assert.ok(await page.locator('#cart-summary-heading:focus').count());
  await page.keyboard.press('Tab');
  assert.ok(await page.locator('#cart-checkout-btn:focus').count());
  await page.locator('[data-cart-index="1"] [data-remove]').click();
  await page.locator('#undo-remove:focus').waitFor();
  assert.ok(await page.locator('#undo-remove').evaluate(button=>{
    const box=button.getBoundingClientRect();
    return document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===button;
  }),'Undo is in the visible portion of the cart');
  await page.locator('#undo-remove').click();
  assert.deepEqual(await amounts(page),before);
  assert.equal(await page.locator('[data-cart-index="1"] [data-edit]:focus').count(),1);
  await edit(page,1);
  await page.goBack();
  await page.locator(sheet).waitFor({state:'hidden'});
  assert.equal(await page.locator('#view-cart.active').count(),1);
  assert.deepEqual(await amounts(page),before);
  assert.deepEqual(await deliveries(page),[]);
}
runPreview(async({open,engine})=>{
  for (const [role,width,height,theme,run] of [
    ['member',390,720,'dark',navigation],
    ['member',320,568,'garden',direct],['guest',1366,800,'dark',direct],
    ['member',844,390,'coffee',recovery],['id',390,844,'plum',recovery]
  ]) {
    const page=await open(role,{width,height,theme});
    await run(page);
    console.log(engine,role,width,run.name,'passed');
    await page.close();
  }
}).catch(e=>{console.error(e);process.exitCode=1;});
