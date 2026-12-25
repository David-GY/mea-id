// Run with ENGINES=chromium,firefox,webkit node tests/requests.browser.js.
// All transactions use the isolated role preview, including simulated failures.
'use strict';
const assert = require('node:assert/strict');
const {runPreview} = require('./preview-browser');

const phone = {width:360, height:740};
const desktop = {width:1366, height:850, theme:'garden'};
const row = (page, id) => page.locator('[data-record="'+id+'"]');
const filter = (page, name) => page.locator('[data-history-filter="'+name+'"]').click();
const requests = (page, action) => page.evaluate(action =>
  window.rolePreview.requests.filter(r => r.action === action).map(r => r.p), action);
const visibleRecords = page => page.locator('[data-record]:visible').evaluateAll(rows =>
  rows.map(r => r.dataset.record).sort());
const expectText = (locator, hasText) => locator.filter({hasText}).waitFor();

async function personal(page) {
  await page.locator('#bottom-nav [data-view="history"]').click();
  await row(page,'BR-147').waitFor();
  assert.equal(await page.locator('[data-record="BR-122"],[data-record="SR-059"]').count(),0);
}

async function projectPicker(page, projects) {
  await page.locator('[data-history-tab="project"]').click();
  const select = page.locator('#history-project-select');
  await select.waitFor();
  await page.locator('#history-pending .history-empty').waitFor();
  const labels = await select.locator('option').evaluateAll(rows => rows.map(r => r.value));
  assert.deepEqual(labels.sort(),['',...projects].sort());
  assert.deepEqual(await visibleRecords(page),[]);
  return select;
}

async function borrower(page) {
  assert.equal(await page.locator('#home-nav-review').isVisible(),false);
  const loans = page.locator('[data-summary-filter="pending"]');
  await expectText(loans,'2');
  await loans.click();
  const markers = row(page,'BR-147');
  await expectText(markers,/Returned 1 of 4.*3 still out/);
  assert.deepEqual(await visibleRecords(page),['BR-139','BR-147']);
  const reads = (await requests(page,'history')).length;
  const search = page.locator('#history-search');
  await search.fill('br-147');
  assert.deepEqual(await visibleRecords(page),['BR-147']);
  await filter(page,'resolved');
  await page.locator('#history-clear').click();
  assert.equal(await search.inputValue(),'');
  assert.deepEqual(await visibleRecords(page),['BR-118','BR-139','BR-147','CO-131','SR-062']);
  assert.equal((await requests(page,'history')).length,reads);
  assert.equal(await page.locator('#history-special button,#history-resolved [data-return-id]').count(),0);

  await markers.locator('[data-return-id]').click();
  const quantity = page.locator('#sheet-quantity');
  assert.equal(await quantity.inputValue(),'3');
  await page.locator('#sheet-plus').click();
  assert.equal(await quantity.inputValue(),'3');
  for (const bad of ['0','1.5','4']) {
    await quantity.fill(bad);
    await page.locator('#return-confirm').click();
    await expectText(page.locator('#return-error'),/whole|exceeds/i);
  }
  assert.equal((await requests(page,'returnItems')).length,0);
  await quantity.fill('1');
  await expectText(page.locator('#return-balance'),'2 will remain');
  await page.locator('#return-confirm').click();
  await expectText(markers,/Returned 2 of 4.*2 still out/);
  await markers.locator('[data-return-id]').click();
  assert.equal(await quantity.inputValue(),'2');
  await expectText(page.locator('#return-balance'),'complete the return');
  await page.locator('#return-confirm').click();
  await expectText(markers.locator('.history-item-case'),/^Returned$/);
  assert.equal(await markers.locator('button').count(),0);
  const returns = await requests(page,'returnItems');
  assert.deepEqual(returns.map(p => [p.borrowId,p.qty]),[['BR-147',1],['BR-147',2]]);
  assert.notEqual(returns[0].clientId,returns[1].clientId);
  await page.locator('#bottom-nav [data-view="home"]').click();
  await expectText(loans,'1');
  await page.locator('[data-summary-filter="resolved"]').click();
  await markers.waitFor();
  assert.deepEqual(await visibleRecords(page),['BR-118','BR-147','CO-131']);
  await projectPicker(page,[]);
  await expectText(page.locator('.history-empty'),/no assigned projects/i);
}

async function guest(page) {
  await personal(page);
  for (const id of ['history-scope','history-project-select','history-deleted-toggle']) {
    assert.equal(await page.locator('#'+id).isVisible(),false);
  }
  assert.equal(await page.locator('[data-record-action],[data-special-review]').count(),0);
  const markers = row(page,'BR-147');
  await markers.locator('[data-return-id]').click();
  await expectText(page.locator('#workflow-body'),/Guest.*Alex Cruz/s);
  await page.locator('#sheet-quantity').fill('1');
  // The server commits but the response is lost. The UI must not create a second return.
  await page.evaluate(() => { window.rolePreview.dropOnce = 'returnItems'; });
  await page.locator('#return-confirm').click();
  await expectText(page.locator('#return-queue'),/waiting to sync/i);
  await markers.locator('[data-return-id]').click();
  await expectText(page.locator('#toast'),/waiting to sync/i);
  assert.equal(await page.locator('#workflow-dialog').isVisible(),false);
  await filter(page,'special');
  await page.locator('#return-queue').waitFor();
  await page.locator('#bottom-nav [data-view="home"]').click();
  await personal(page);
  await expectText(markers,/Returned 2 of 4.*2 still out/);
  const returns = await requests(page,'returnItems');
  assert.equal(returns.length,2);
  assert.ok(returns[0].clientId);
  assert.deepEqual(returns[0],returns[1]);
  assert.equal(await page.locator('#return-queue').textContent(),'');
  assert.ok((await requests(page,'history')).every(r => r.scope==='personal'));
}

async function assignedProject(page, verified) {
  assert.equal(await page.locator('#home-nav-review').isVisible(),false);
  await personal(page);
  const select = await projectPicker(page,verified ? ['STEPS','MEA CARES'] : ['STEPS']);
  await select.selectOption('STEPS');
  const board = row(page,'BR-122');
  await expectText(board,'Chris Flores');
  assert.deepEqual(await visibleRecords(page),['BR-118','BR-122','BR-147','CO-131','SR-062']);
  assert.equal(await page.locator('[data-record-action="edit"],[data-special-review]').count(),0);
  if (!verified) {
    // ID alone allows viewing this team and returning one's own items.
    assert.equal(await board.locator('button').count(),0);
    assert.equal(await page.locator('[data-record-action]').count(),0);
    await row(page,'BR-147').locator('[data-return-id]').waitFor();
    return;
  }
  await board.locator('[data-record-action="delete"]').waitFor();
  await board.locator('[data-return-id]').click();
  await expectText(page.locator('#workflow-body'),/Borrower: Chris Flores/);
  await page.locator('#return-confirm').click();
  await expectText(board.locator('.history-item-case'),/^Returned$/);
  const [returned] = await requests(page,'returnItems');
  assert.equal(returned.borrowId,'BR-122');
  assert.equal(returned.idNumber,'260102');
  await select.selectOption('MEA CARES');
  await expectText(page.locator('#history-pending .history-empty'),/no requests/i);
  assert.deepEqual(await visibleRecords(page),[]);
  assert.ok((await requests(page,'history')).every(r => r.scope!=='officer'));
}

async function unverifiedAdmin(page) {
  assert.equal(await page.locator('#home-nav-review').isVisible(),false);
  await personal(page);
  assert.equal(await page.locator('[data-record-action],[data-special-review]').count(),0);
  await projectPicker(page,['MEA CARES']);
  assert.ok((await requests(page,'history')).every(r => r.scope!=='officer' && !r.idToken));
}

async function decisions(page) {
  await page.locator('#home-nav-review').click();
  await page.locator('[data-special-review="SR-059"]').waitFor();
  assert.deepEqual(await visibleRecords(page),['SR-059','SR-062']);
  assert.equal((await requests(page,'history')).at(-1).scope,'officer');
  await page.locator('[data-special-review="SR-059"]').click();
  const confirm = page.locator('#special-confirm');
  const decision = page.locator('#special-status');
  const note = page.locator('#special-note');
  await confirm.click();
  await expectText(page.locator('#special-error'),/choose/i);
  assert.equal((await requests(page,'specialRequestReview')).length,0);
  await decision.selectOption('VERIFIED');
  await note.fill('Collect from SUS at 4pm.');
  await page.evaluate(() => {
    window.rolePreview.failEmail = true;
    window.rolePreview.dropOnce = 'specialRequestReview';
  });
  await confirm.click();
  await expectText(confirm,/retry/i);
  assert.ok(await decision.isDisabled() && await note.isDisabled());
  await confirm.click();
  await page.getByText(/email could not be sent|email failed/i).first().waitFor();
  const warning = page.locator('#review-alerts .review-alert');
  await expectText(warning,/SR-059.*email could not be sent.*Contact .+ directly/i);
  const reviews = await requests(page,'specialRequestReview');
  assert.equal(reviews.length,2);
  assert.deepEqual(reviews[0],reviews[1]);
  assert.equal(reviews[0].status,'VERIFIED');
  await page.locator('[data-special-review="SR-062"]').click();
  await decision.selectOption('DECLINED');
  await expectText(page.locator('#special-notice'),/does not send email/i);
  await note.fill('Reserved for fieldwork.');
  await confirm.click();
  await page.locator('#history-no-match').waitFor();
  await filter(page,'resolved');
  const declined = row(page,'SR-062');
  await expectText(declined,/Declined.*Reserved for fieldwork/s);
  assert.equal(await declined.locator('button').count(),0);
  await filter(page,'pending');
  const accepted = row(page,'SR-059');
  await expectText(accepted,/Verified.*Collect from SUS/s);
  assert.equal(await accepted.locator('button').count(),1);
  await accepted.locator('[data-return-id]').click();
  await page.locator('#return-confirm').click();
  await filter(page,'resolved');
  await expectText(accepted.locator('.history-item-case'),/^Returned$/);
  assert.equal(await page.locator('[data-special-review]').count(),0);
}

async function corrections(page) {
  await personal(page);
  const markers = row(page,'BR-147');
  const confirm = page.locator('#record-confirm');
  await markers.locator('[data-record-action="edit"]').click();
  await page.locator('#sheet-quantity').fill('0');
  await confirm.click();
  await expectText(page.locator('#record-error'),/whole/i);
  assert.equal((await requests(page,'recordEdit')).length,0);
  await page.locator('#sheet-quantity').fill('6');
  await page.locator('#record-project').fill('MEA CARES');
  await page.locator('#record-committee').fill('Registration');
  await confirm.click();
  await expectText(markers,/MEA CARES.*Registration.*5 still out/s);
  await markers.locator('[data-record-action="delete"]').click();
  await confirm.click();
  await markers.waitFor({state:'detached'});
  await page.locator('#history-deleted-toggle').click();
  await markers.locator('[data-record-action="restore"]').waitFor();
  assert.equal(await markers.locator('button').count(),1);
  await markers.locator('[data-record-action="restore"]').click();
  await expectText(page.locator('#workflow-body'),/will reappear in active requests/i);
  await confirm.click();
  await markers.waitFor({state:'detached'});
  await page.locator('#history-active').click();
  await expectText(markers,/Returned 1 of 6.*5 still out/);
  for (const [revision,action] of ['recordEdit','recordDelete','recordRestore'].entries()) {
    const calls = await requests(page,action);
    assert.equal(calls.length,1);
    assert.equal(calls[0].expectedRevision,revision);
    assert.equal(calls[0].recordId,'BR-147');
  }
}

runPreview(async ({engine,open}) => {
  for (const [role,viewport,test] of [
    ['guest',phone,guest],
    ['id',desktop,page => assignedProject(page,false)],
    ['idAdmin',phone,unverifiedAdmin],
    ['project',desktop,page => assignedProject(page,true)],
    ['member',phone,borrower],
    ['admin',desktop,decisions],
    ['admin',phone,corrections]
  ]) {
    const page = await open(role,viewport);
    try {
      await test(page);
      console.log(engine,role,viewport.width,test.name || 'assigned project','passed');
    } catch (error) {
      console.error(engine,role,viewport.width,error);
      process.exitCode = 1;
    } finally { await page.close(); }
  }
}).catch(error => { console.error(error); process.exitCode = 1; });
