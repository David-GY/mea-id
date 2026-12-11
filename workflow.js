/* SUSCart interactions. Shared state/navigation live in inventory.js. */
let draftOwner = null;
let draftRevision = 0;
let draftDirty = false;
let draftEditRevision = 0;
let draftTimer;
let cloudBusy = false;
let cloudConflict = false;
let accountEpoch = 0;
let schoolAuth = null;
let schoolSignOut = Promise.resolve();
let verifiedMember = null;
let submitBusy = false;
let returnBusy = false;
let cloudLoaded = false;
let schoolRestoreJob = null;
let schoolRetryTimer = null;
let schoolRetryAttempt = 0;
let schoolNeedsReconnect = false;
let schoolSessionStart = null;
let dialogTrigger;
let activeItemId = null;
let undoRemoval = null;
const ACTION_LABEL = {BORROWING: 'Borrow', CONSUMING: 'Consume'};
const uuid = () => crypto.randomUUID();
const esc = escapeHtml;
window.meaPendingOrderIdentity = async function(owner) {
  const epoch = accountEpoch;
  if (state.lastId?.idNumber !== owner) throw new Error('Account changed. Pending order remains saved.');
  if (!state.lastId?.verified) return {};
  if (!verifiedMember || !schoolAuth?.currentUser) throw new Error('Reconnect your school account to sync pending orders.');
  const idToken = await schoolAuth.currentUser.getIdToken();
  if (epoch !== accountEpoch) throw new Error('Account changed. Pending order remains saved.');
  return {idToken};
};
function readLocal(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (_) { return fallback; } }
function writeLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch (_) { showToast('Device storage is full or unavailable. Keep this page open to avoid losing changes.', true); return false; }
}
function draftKey() { return 'mea_cart_v3:' + draftOwner; }
function draftSnapshot() {
  return {cart: state.cart, project: document.getElementById('project-select').value, committee: document.getElementById('committee-input').value};
}
function saveStatus(text) { document.getElementById('cart-save-status').textContent = text; }
function invalidateAction(action) {
  const locked = new Set(pendingCheckoutRows().map(row => row.request.clientId));
  Object.values(state.cart).filter(line => (!action || line.action === action) && !locked.has(line.clientId)).forEach(line => delete line.clientId);
}
function saveCart() {
  if (!draftOwner) return;
  draftDirty = true; draftEditRevision++;
  const saved = writeLocal(draftKey(), {...draftSnapshot(), dirty: true});
  saveStatus(saved ? (verifiedMember ? 'Saved on this device · waiting to sync' : 'Saved on this device · connect your school account to sync across devices') : 'Not saved · device storage unavailable');
  clearTimeout(draftTimer);
  if (verifiedMember && !cloudConflict && !submitBusy) draftTimer = setTimeout(syncCloudDraft, 700);
  return saved;
}
window.meaRestoreFields = function() {
  if (!draftOwner) return;
  const saved = readLocal(draftKey(), {});
  const select = document.getElementById('project-select');
  if (saved.project && [...select.options].some(o => o.value === saved.project)) select.value = saved.project;
  document.getElementById('committee-input').value = saved.committee || '';
};
window.meaSwitchAccount = function() {
  clearTimeout(draftTimer);
  clearTimeout(schoolRetryTimer);
  schoolRetryTimer = null;
  schoolRestoreJob = null;
  schoolRetryAttempt = 0;
  schoolNeedsReconnect = false;
  window.meaSignInLoading?.status('');
  accountEpoch++;
  window.meaDashboard?.reset();
  resetHistorySession();
  draftOwner = state.lastId?.idNumber || null;
  verifiedMember = null;
  cloudLoaded = false;
  document.getElementById('google-account-status').textContent = '';
  document.getElementById('return-queue')?.replaceChildren();
  historyLoadToken++;
  cloudConflict = false;
  draftRevision = 0;
  undoRemoval = null;
  const saved = draftOwner ? readLocal(draftKey(), {}) : {};
  state.cart = MeaCart.normalize(saved.cart);
  removeRecordedCartLines(checkoutReceipt());
  if (inventoryRead?.cache && inventoryRead.source === readSource()) state.cart = MeaCart.reconcile(state.cart, state.inventory);
  draftDirty = !!saved.dirty;
  document.getElementById('project-select').selectedIndex = 0;
  document.getElementById('committee-input').value = '';
  document.getElementById('history-pending-list').replaceChildren();
  document.getElementById('history-special-list').replaceChildren();
  document.getElementById('history-total-list').replaceChildren();
  const historyProject = document.getElementById('history-project-select');
  historyProject.innerHTML = '<option value="">Project/Dept</option>';
  historyProject.value = '';
  document.getElementById('cart-feedback').replaceChildren();
  window.meaHistoryRecords = [];
  state.historyShowDeleted=false;
  window.meaRestoreFields();
  saveStatus('Saved on this device · connect your school account to sync across devices');
  updateCartBadge();
  renderAccountControls();
  updateHomeCardStates();
  if (document.getElementById('workflow-dialog').open) closeWorkflow();
  renderCheckoutResult();
  scheduleHistoryPrefetch();
};
function renderAccountControls() {
  const account = state.lastId;
  const verified = !!account?.verified;
  const maintenance = document.getElementById('maintenance-controls');
  if (maintenance) {
    maintenance.hidden = !verified || String(account.level).toUpperCase() !== 'ADMIN';
    if (maintenance.hidden) document.getElementById('maintenance-status').textContent = '';
  }
  document.querySelectorAll('#logout-link, .sidebar-logout-link').forEach(link => { link.hidden = verified; });
  document.querySelectorAll('.account-menu').forEach(menu => {
    menu.hidden = !verified;
    menu.open = false;
    menu.querySelector('.account-email').textContent = account?.email || account?.name || 'Google account';
  });
}
async function changeAccount(method) {
  if (submitBusy || returnBusy) return showToast('Wait for the current submission to finish.', true);
  performLogout();
  if (method === 'google') {
    try { await schoolSignOut; }
    catch (_) { showToast('Could not sign out of your school account. Check your connection and try again.', true); return; }
    await connectGoogle();
  }
  else document.getElementById('login-id-input').focus();
}
window.meaBeforeLogout = function() {
  if (draftOwner) writeLocal(draftKey(), {...draftSnapshot(), dirty: draftDirty});
  writeLocal('mea_google_signed_out', true);
  if (schoolAuth) {
    schoolSignOut = schoolAuth.signOut();
    schoolSignOut.catch(() => {});
  }
};
window.meaReconcileCart = function() {
  if (!draftOwner) return;
  state.cart = MeaCart.reconcile(state.cart, state.inventory);
  if (state.view === 'cart') renderCart();
};
function cartQty(itemId) { return Object.values(state.cart).filter(l => l.item.id === itemId).reduce((n, l) => n + l.qty, 0); }
function updateCartBadge() {
  const count = Object.values(state.cart).reduce((n, l) => n + l.qty, 0);
  const badge = document.getElementById('cart-badge');
  badge.textContent = count;
  badge.style.display = count ? 'flex' : 'none';
  const shortcut = document.getElementById('cart-shortcut');
  shortcut.hidden = !draftOwner || !count || !['catalog', 'home'].includes(state.view);
  shortcut.textContent = `View cart · ${count} ${count === 1 ? 'unit' : 'units'}`;
}
function openWorkflow(html) {
  const dialog = document.getElementById('workflow-dialog');
  if (!dialog.open) dialogTrigger = document.activeElement;
  document.getElementById('workflow-body').innerHTML = html;
  if (!dialog.open) dialog.showModal();
  document.body.classList.add('workflow-open');
  const focus = dialog.querySelector('[autofocus], input, button:not(.sheet-close)');
  (focus || dialog.querySelector('.sheet-close')).focus();
}
function closeWorkflow() {
  document.getElementById('workflow-dialog').close();
  document.body.classList.remove('workflow-open');
  if (dialogTrigger?.isConnected) dialogTrigger.focus();
  else document.querySelector('#catalog-container [role=button]')?.focus();
}
function quantityControls(qty) {
  return `<div class="qty-stepper"><button type="button" id="sheet-minus" class="qty-btn" aria-label="Decrease quantity">−</button><input id="sheet-quantity" type="number" min="1" max="9999" step="1" inputmode="numeric" value="${qty}" aria-label="Quantity"><button type="button" id="sheet-plus" class="qty-btn" aria-label="Increase quantity">+</button></div>`;
}
function bindQuantity() {
  const input = document.getElementById('sheet-quantity');
  for (const [id, delta] of [['sheet-minus', -1], ['sheet-plus', 1]]) document.getElementById(id).onclick = () => { input.value = Math.min(Number(input.max), Math.max(1, (Number(input.value) || 1) + delta)); input.dispatchEvent(new Event('input')); };
}
function openItemSheet(itemId, selectedAction) {
  if (!draftOwner) { showView('login'); return; }
  const item = state.inventory.find(i => i.id === itemId);
  if (!item) return showToast('This item is no longer in the catalog.', true);
  if (submitBusy) return showToast('Wait for this submission to finish.', true);
  if (pendingCheckoutRows().some(row => row.request.items.some(entry => entry.id === itemId))) {
    showView('cart'); return showToast('Check the previous submission before changing this item.', true);
  }
  activeItemId = itemId;
  const actions = MeaCart.actionsFor(item);
  const needsApproval = MeaCart.requiresManualVerification(item);
  const lines = Object.values(state.cart).filter(l => l.item.id === itemId);
  let action = selectedAction || (lines.length === 1 ? lines[0].action : '');
  if (needsApproval) action = 'BORROWING';
  const line = action ? state.cart[MeaCart.key(itemId, action)] : null;
  const needsMasterfile = MeaCart.requiresManualVerification(item) && /^mea\s+ids?$/i.test(item.title.trim());
  openWorkflow(`<h2 id="workflow-title">${esc(item.title)}</h2>
    <p class="sheet-availability">Quantity: ${esc(MeaCart.availability(item.qtyDisplay ?? item.qtyAvailable, MeaCart.requiresManualVerification(item)).text)}</p>
    <dl class="sheet-facts">${item.itemCode ? `<div><dt>Item code</dt><dd>${esc(item.itemCode)}</dd></div>` : ''}<div><dt>Location</dt><dd>${esc(item.location || 'Location unassigned')}</dd></div></dl>
    ${needsApproval ? '<p class="manual-verification">SUS approval required</p>' : ''}
    ${item.notes ? `<div class="sheet-notes">${esc(item.notes)}</div>` : ''}
    ${MeaCart.requiresManualVerification(item) ? `<label for="special-reason">Reason for borrowing</label>${needsMasterfile ? '<p id="special-masterfile-help" class="sheet-notes">Include a link to your project/initiative masterfile and grant the SUS team access to open it.</p>' : ''}<textarea id="special-reason" maxlength="500" rows="3" ${needsMasterfile ? 'aria-describedby="special-masterfile-help"' : ''} placeholder="${needsMasterfile ? 'What will you use the MEA IDs for? Paste your masterfile link here.' : 'What will you use this item for?'}"></textarea>` : ''}
    ${needsApproval ? '<p>Borrow · return after use</p>' : `<fieldset><legend>What are you doing?</legend><div class="workflow-actions">${actions.map(a => `<label><input type="radio" name="item-action" value="${a}" ${a === action ? 'checked' : ''}> ${ACTION_LABEL[a]}</label>`).join('')}</div></fieldset>`}
    <div class="sheet-quantity-row"><label for="sheet-quantity">Quantity</label>${quantityControls(line?.qty || 1)}</div>
    <p id="sheet-warning" role="status"></p><p id="sheet-error" role="alert"></p>
    <button type="button" class="btn-primary" id="sheet-save">${line ? 'Update cart' : MeaCart.requiresManualVerification(item) ? 'Add special request' : 'Add to cart'}</button>`);
  const reasonInput = document.getElementById('special-reason');
  if (reasonInput) reasonInput.value = line?.reason || '';
  bindQuantity();
  const input = document.getElementById('sheet-quantity');
  const warning = () => { document.getElementById('sheet-warning').textContent = item.qtyAvailable != null && Number(input.value) > item.qtyAvailable ? 'This exceeds the last reported quantity. Confirm availability with SUS.' : ''; };
  input.oninput = warning;
  document.querySelectorAll('[name="item-action"]').forEach(radio => radio.onchange = () => {
    action = radio.value;
    const existing = state.cart[MeaCart.key(itemId, action)];
    input.value = existing?.qty || 1;
    if (reasonInput) reasonInput.value = existing?.reason || '';
    document.getElementById('sheet-save').textContent = existing ? 'Update cart' : MeaCart.requiresManualVerification(item) ? 'Add special request' : 'Add to cart';
    warning();
  });
  document.getElementById('sheet-save').onclick = () => {
    try {
      const qty = MeaCart.quantity(input.value);
      const key = MeaCart.key(itemId, action);
      invalidateAction(action);
      state.cart[key] = {item, qty, action, ...(reasonInput ? {reason: reasonInput.value.trim()} : {})};
      saveCart(); closeWorkflow(); updateCartBadge(); renderCatalog();
      showToast(`${item.title} × ${qty} · ${ACTION_LABEL[action]}`);
    } catch (e) { document.getElementById('sheet-error').textContent = e.message; }
  };
}
function changeCartAction(key, action, combine = false) {
  const line = state.cart[key];
  if (submitBusy || !line || line.unavailable || !MeaCart.actionsFor(line.item).includes(action) || action === line.action ||
      pendingCheckoutRows().some(row => row.request.items.some(item => item.id === line.item.id))) return;
  const targetKey = MeaCart.key(line.item.id, action);
  const target = state.cart[targetKey];
  if (target && !combine) {
    const epoch = accountEpoch;
    openWorkflow(`<h2 id="workflow-title">Combine cart entries?</h2><p>${esc(line.item.title)} already has ${target.qty} under ${ACTION_LABEL[action]}. Move these ${line.qty} too, for a total of ${target.qty + line.qty}?</p><button type="button" class="btn-primary" id="combine-cart">Combine as ${ACTION_LABEL[action]}</button><button type="button" class="btn-secondary" id="cancel-combine">Keep separate</button>`);
    document.getElementById('combine-cart').onclick = () => { closeWorkflow(); if (epoch === accountEpoch) changeCartAction(key, action, true); };
    document.getElementById('cancel-combine').onclick = closeWorkflow;
    return;
  }
  let qty;
  try { qty = MeaCart.quantity(line.qty + (target?.qty || 0)); }
  catch (error) { showToast(error.message, true); return; }
  invalidateAction(line.action); invalidateAction(action);
  const updated = {...line, qty, action, changed: line.changed || target?.changed};
  // Replace the key in place; a confirmed merge keeps the destination row's position.
  state.cart = Object.fromEntries(Object.entries(state.cart).flatMap(([entryKey, entry]) => {
    if (entryKey === key) return target ? [] : [[targetKey, updated]];
    return [[entryKey, entryKey === targetKey ? updated : entry]];
  }));
  delete state.cart[targetKey].clientId;
  saveCart(); updateCartBadge(); renderCart();
  document.querySelector(`[data-cart-index="${Object.keys(state.cart).indexOf(targetKey)}"] [data-cart-action="${action}"]`)?.focus();
  showToast(`${line.item.title}: ${ACTION_LABEL[action]} · ${qty}`);
}
function renderCart() {
  renderCheckoutResult();
  const locked = new Set(pendingCheckoutRows().map(row => row.request.clientId));
  const entries = Object.entries(state.cart);
  const container = document.getElementById('cart-list');
  document.getElementById('cart-checkout-btn').disabled = !entries.length || entries.some(([,l]) => l.unavailable || !MeaCart.actionsFor(l.item).includes(l.action));
  container.innerHTML = entries.length ? entries.map(([key, l], index) => `<article class="cart-entry" data-cart-index="${index}">
    <div class="cart-entry-main"><h3>${esc(l.item.title)}</h3><p>${l.qty} ${l.qty === 1 ? 'unit' : 'units'} · ${esc(l.item.location || 'Location unassigned')}</p>
    <div class="cart-action-toggle" role="group" aria-label="Action for ${esc(l.item.title)}">${MeaCart.actionsFor(l.item).map(action => `<button type="button" data-cart-action="${action}" aria-pressed="${action === l.action}" ${l.unavailable || submitBusy || locked.has(l.clientId) ? 'disabled' : ''}>${ACTION_LABEL[action]}</button>`).join('')}</div>
    ${!MeaCart.actionsFor(l.item).includes(l.action) ? '<p class="workflow-error">Choose Borrow or remove this item before submitting.</p>' : ''}
    ${MeaCart.requiresManualVerification(l.item) ? '<p class="workflow-warning">Special request · Awaiting SUS verification after submission. An email with verifier notes will be sent once accepted.</p>' : ''}
    ${l.unavailable ? '<p class="workflow-error">No longer in the catalog. Remove this entry to continue.</p>' : ''}
    ${l.changed ? '<p class="workflow-warning">Quantity changed since you selected this item. Review before submitting.</p>' : ''}</div>
    <div class="cart-entry-actions"><button type="button" class="btn-secondary" data-edit ${l.unavailable || locked.has(l.clientId) || !MeaCart.actionsFor(l.item).includes(l.action) ? 'disabled' : ''}>Edit</button><button type="button" class="btn-secondary" data-remove ${locked.has(l.clientId) ? 'disabled' : ''}>Remove</button></div></article>`).join('') : '<div class="empty-state"><img class="svg-icon" src="icons/ui/shopping-basket.svg" alt=""><strong>Your cart is empty</strong><p>Choose items to borrow or consume.</p></div>';
  container.querySelectorAll('[data-cart-index]').forEach(row => {
    const [key, line] = entries[Number(row.dataset.cartIndex)];
    row.querySelectorAll('[data-cart-action]').forEach(button => { button.onclick = () => changeCartAction(key, button.dataset.cartAction); });
    row.querySelector('[data-edit]').onclick = () => openItemSheet(line.item.id, line.action);
    row.querySelector('[data-remove]').onclick = () => {
      if (submitBusy || locked.has(line.clientId)) return;
      invalidateAction(line.action);
      undoRemoval = {owner: draftOwner, key, line};
      delete state.cart[key]; saveCart(); updateCartBadge(); renderCart();
      const feedback = document.getElementById('cart-feedback');
      feedback.innerHTML = 'Item removed. <button type="button" class="btn-secondary" id="undo-remove">Undo</button>';
      document.getElementById('undo-remove').onclick = () => {
        if (undoRemoval?.owner !== draftOwner) return;
        invalidateAction(undoRemoval.line.action);
        state.cart[undoRemoval.key] = undoRemoval.line; undoRemoval = null;
        saveCart(); updateCartBadge(); renderCart(); feedback.replaceChildren();
      };
    };
  });
}
function renderCheckout() {
  window.meaRestoreFields();
  document.getElementById('checkout-id-display').textContent = (state.lastId?.accountKind === 'GUEST' ? 'Guest · ' + state.lastId.guestCode : state.lastId?.idNumber) || 'Enter your ID first';
  document.getElementById('checkout-summary-body').innerHTML = MeaCart.groups(state.cart).map(g => `<tr class="checkout-group"><th colspan="2">${g.requestOnly ? 'Special request · ' : ''}${ACTION_LABEL[g.action]}${g.requestOnly ? ' · email after acceptance' : ''}</th></tr>${g.lines.map(l => `<tr><td>${esc(l.item.title)}${l.unavailable ? ' · unavailable' : ''}</td><td>${l.qty}</td></tr>`).join('')}`).join('') || '<tr><td colspan="2">No items selected</td></tr>';
}
function bindCheckoutForm() {
  document.getElementById('submit-order-btn').onclick = submitOrder;
  ['project-select', 'committee-input'].forEach(id => document.getElementById(id).addEventListener('change', () => { invalidateAction(); saveCart(); }));
  document.getElementById('committee-input').addEventListener('input', () => { invalidateAction(); saveCart(); });
  const maintenance = document.getElementById('maintenance-status-btn');
  if (maintenance) maintenance.onclick = async () => {
    const epoch = accountEpoch;
    const output = document.getElementById('maintenance-status');
    maintenance.disabled = true;
    output.textContent = 'Checking inventory maintenance…';
    try {
      const result = await inventoryRequest('maintenanceStatus', {}, true);
      if (epoch !== accountEpoch) return;
      const receipts = result.receipts;
      const repair = result.lastReconciliation;
      output.textContent = (receipts.enabled
        ? receipts.journalRowsPending + ' journal entries awaiting a receipt check. ' + (receipts.uncertain + receipts.failed) + ' deliveries need review. '
        : 'Receipt worker setup is pending. ') +
        (repair ? 'Last reconciliation ' + new Date(repair.at).toLocaleString() + '. ' + (repair.missing - repair.repaired + repair.conflicts) + ' differences in that batch.' : 'No reconciliation recorded yet.');
    } catch (_) {
      if (epoch === accountEpoch) output.textContent = 'Inventory maintenance status is unavailable.';
    } finally { maintenance.disabled = false; }
  };
}
async function submitCheckout(payload) {
  if (state.lastId?.verified || state.lastId?.accountKind === 'GUEST') await requireSchoolConnection();
  if (submitBusy) document.getElementById('submit-order-btn').textContent = 'Submitting…';
  if (verifiedMember) return inventoryRequest('checkout', payload, true);
  if (state.lastId?.verified || state.lastId?.accountKind === 'GUEST') return Promise.reject(new Error('Reconnect your school account before submitting. Your cart stays saved.'));
  return new Promise((resolve,reject)=>google.script.run.withSuccessHandler(resolve).withFailureHandler(reject).checkout(payload));
}
// Keep the exact submitted fields until the server acknowledges each group. Replay uses
// the captured request even if inventory or a cloud draft changed since the first send.
function checkoutKey(source = getMeaInventoryScriptUrl(), owner = draftOwner, identity = state.lastId?.googleUid || (state.lastId?.verified ? 'verified' : 'id')) {
  return 'mea_checkout_v1:' + JSON.stringify([source, owner, identity]);
}
function checkoutReceipt() { return draftOwner ? readLocal(checkoutKey(), null) : null; }
function pendingCheckoutRows(receipt = checkoutReceipt()) {
  return (receipt?.rows || []).filter(row => ['unknown', 'transient'].includes(row.outcome));
}
function checkoutOutcome(request, result) {
  if (result.queued) return 'queued';
  if (result.ok) return request.requestOnly ? 'pending_review' : 'committed';
  if (result.outcome === 'unknown') return 'unknown';
  return result.retryable === false || result.outcome === 'rejected' ? 'rejected' : 'transient';
}
function applyCheckoutResults(receipt, results) {
  for (const row of receipt.rows) {
    const result = results.find(item => item.clientId === row.request.clientId);
    if (!result) continue;
    row.outcome = checkoutOutcome(row.request, result);
    row.detail = result.ok ? '' : result.error || '';
    row.reference = result.reference || '';
  }
}
function removeRecordedCartLines(receipt) {
  const recorded = new Set((receipt?.rows || []).filter(row => ['queued','committed','pending_review'].includes(row.outcome)).map(row => row.request.clientId));
  for (const [key, line] of Object.entries(state.cart)) {
    if (recorded.has(line.clientId)) delete state.cart[key];
  }
}
function renderCheckoutResult() {
  const receipt = checkoutReceipt();
  for (const panelId of ['checkout-result-panel', 'history-checkout-result']) {
    const panel = document.getElementById(panelId);
    if (!panel) continue;
    panel.hidden = !receipt?.rows?.length;
    if (panel.hidden) { panel.replaceChildren(); continue; }
    const rows = receipt.rows.map(row => {
      const group = row.request;
      const label = ({
        committed: group.caseType === 'BORROWING' ? 'Borrow recorded' : 'Consumption recorded',
        pending_review: 'Waiting for SUS review', queued: 'Saved on this device · waiting to sync',
        unknown: 'Confirmation needed', transient: 'Try again', rejected: 'Request rejected'
      })[row.outcome];
      return `<article class="checkout-result-group"><strong>${esc(label)}</strong>
        <p>${group.items.map(item => esc(item.title || 'Item') + ' × ' + esc(item.qty)).join(', ')}</p>
        ${row.reference ? '<p>Reference ' + esc(row.reference) + '</p>' : ''}
        ${row.detail ? '<p>' + esc(row.detail) + '</p>' : ''}</article>`;
    }).join('');
    const unknown = pendingCheckoutRows(receipt).length > 0;
    const rejected = receipt.rows.some(row => row.outcome === 'rejected');
    const confirmed = receipt.rows.some(row => ['committed','pending_review'].includes(row.outcome));
    panel.innerHTML = `<h3 class="checkout-result-title">Latest checkout</h3>${rows}<div class="checkout-result-actions">
      ${unknown ? '<button type="button" class="btn-secondary" data-check-result>Check submission</button>' : ''}
      ${rejected ? '<button type="button" class="btn-secondary" data-edit-result>Edit items</button>' : ''}
      ${confirmed && panelId === 'checkout-result-panel' ? '<button type="button" class="btn-secondary" data-view-result>My requests &amp; returns</button>' : ''}</div>`;
    panel.querySelectorAll('[data-check-result]').forEach(btn => btn.onclick = () => submitOrder());
    panel.querySelectorAll('[data-edit-result]').forEach(btn => btn.onclick = () => {showView('cart'); document.querySelector('[data-edit]:not([disabled])')?.focus();});
    panel.querySelectorAll('[data-view-result]').forEach(btn => btn.onclick = () => showView('history'));
  }
}
window.meaRenderCheckoutResult = renderCheckoutResult;
window.meaQueueCheckoutResults = function(payload, results) {
  const key = checkoutKey(payload.checkoutSource || getMeaInventoryScriptUrl(), payload.idNumber, 'id');
  const receipt = readLocal(key, null);
  if (!receipt?.rows?.some(row => results.some(result => result.clientId === row.request.clientId))) return;
  // The offline worker owns retries. Its transient errors stay queued in this view.
  applyCheckoutResults(receipt, results.map(result =>
    !result.ok && result.retryable !== false && !result.manualRetry ? {...result, queued:true} : result));
  writeLocal(key, receipt);
  if (draftOwner && key === checkoutKey()) renderCheckoutResult();
};
window.meaCheckoutBusy = () => submitBusy;
async function submitOrder() {
  if (submitBusy) return;
  if (!draftOwner) return showView('login');
  const epoch = accountEpoch, source = getMeaInventoryScriptUrl(), key = checkoutKey();
  let receipt = checkoutReceipt(), rows = pendingCheckoutRows(receipt);
  if (!rows.length) {
    if (!Object.keys(state.cart).length) return showToast('Your cart is empty.', true);
    if (Object.values(state.cart).some(line => line.unavailable)) return showToast('Remove unavailable items before submitting.', true);
    if (Object.values(state.cart).some(line => !MeaCart.actionsFor(line.item).includes(line.action))) return showToast('Choose Borrow for items that require SUS approval.', true);
    const fields = draftSnapshot();
    rows = MeaCart.groups(state.cart).map(group => {
      const clientId = group.lines[0].clientId || uuid();
      group.lines.forEach(line => line.clientId = clientId);
      const request = {clientId, caseType:group.action, requestOnly:group.requestOnly, project:fields.project, committee:fields.committee,
        items:group.lines.map(line => ({id:line.item.id, title:line.item.title, location:line.item.location || '', qty:line.qty, reason:line.reason || ''}))};
      return {request, outcome:'unknown'};
    });
    receipt = {clientId:uuid(), rows};
  }
  const requests = rows.map(row => row.request);
  const btn = document.getElementById('submit-order-btn');
  const feedback = document.getElementById('cart-feedback');
  const fields = ['project-select','committee-input'].map(id => document.getElementById(id));
  let message = '';
  submitBusy = true; clearTimeout(draftTimer); btn.disabled = true; btn.textContent = 'Submitting…';
  fields.forEach(field => field.disabled = true);
  try {
    if ((state.lastId?.verified || state.lastId?.accountKind === 'GUEST') && !navigator.onLine) throw new Error('Reconnect to submit. Your cart stays saved.');
    if (state.lastId?.verified || state.lastId?.accountKind === 'GUEST') await requireSchoolConnection();
    if (epoch !== accountEpoch || key !== checkoutKey()) return;
    if (!saveCart() || !writeLocal(key, receipt)) throw new Error('Couldn’t save this submission on this device. Check available storage.');
    const response = await submitCheckout({clientId:receipt.clientId, idNumber:draftOwner, checkoutSource:source, groups:requests});
    if (epoch !== accountEpoch || key !== checkoutKey()) return;
    const results = response?.queued ? requests.map(group => ({clientId:group.clientId, ok:true, queued:true})) : MeaCart.checkoutResults(requests, response?.results);
    applyCheckoutResults(receipt, results);
    if (!writeLocal(key, receipt)) throw new Error('Couldn’t save the confirmation. Check submission again with the same items.');
    removeRecordedCartLines(receipt);
    if (results.some(result => result.ok && !result.queued)) invalidateReadData();
    message = 'Checkout results updated.';
  } catch (error) {
    message = pendingCheckoutRows().length ? 'Confirmation needed. Check submission before trying again. ' + error.message : error.message;
  } finally {
    submitBusy = false; btn.disabled = false; btn.textContent = 'Submit request';
    fields.forEach(field => field.disabled = false);
    if (epoch === accountEpoch && key === checkoutKey()) {
      saveCart(); updateCartBadge(); showView('cart'); renderCheckoutResult();
      feedback.classList.toggle('checkout-announcement', message === 'Checkout results updated.');
      feedback.textContent = message;
      refreshActiveReadData();
    }
  }
}
async function inventoryRequest(action, payload = {}, token = false) {
  const url = getInventoryScriptUrl();
  if (!url) throw new Error('Set up the Inventory Script URL in Settings first.');
  const epoch = accountEpoch;
  const idToken = token ? await schoolAuth?.currentUser?.getIdToken() : undefined;
  if (epoch !== accountEpoch) throw new Error('Account changed. Try again.');
  if (token && !idToken) throw new Error('Connect your school account first.');
  const res = await fetch(url + '?action=' + encodeURIComponent(action), {method: 'POST', signal: meaRequestSignal(), headers: {'Content-Type': 'text/plain;charset=utf-8'}, body: JSON.stringify({...payload, token: getInventoryToken(), idToken})});
  const json = await res.json();
  if (!json.ok) { const e = new Error(json.error || 'Request failed.'); e.code = json.code; e.permanent = json.retryable === false; throw e; }
  return json;
}
function openSpecialReview(recordId) {
  const rec = window.meaHistoryRecords?.find(r => r.recordId === recordId && r.requestOnly);
  if (!rec?.canReview || !verifiedMember || submitBusy || returnBusy) return;
  const epoch = accountEpoch, clientId = uuid();
  openWorkflow(`<h2 id="workflow-title">Review special request</h2><p>${esc(rec.reference || '')} · ${esc(rec.item)} × ${rec.qty}</p>${rec.reason ? `<p><strong>Reason for borrowing</strong><br>${esc(rec.reason)}</p>` : ''}<label for="special-status">Decision</label><select id="special-status"><option value="VERIFIED">Accept</option><option value="DECLINED">Declined</option></select><label for="special-note">Notes to requester</label><textarea id="special-note" maxlength="500" rows="4"></textarea><p class="sheet-notes">Accepting sends the requester an email with these notes. They also appear in History.</p><p id="special-error" role="alert"></p><button type="button" class="btn-primary" id="special-confirm">Save decision</button>`);
  let attempt;
  document.getElementById('special-confirm').onclick = async () => {
    if (epoch !== accountEpoch || submitBusy) return;
    // Keep an ambiguous retry immutable; reopening after refresh starts a new review.
    attempt ||= {recordId, expectedRevision:rec.recordRevision || 0, clientId, status:document.getElementById('special-status').value, note:document.getElementById('special-note').value};
    const button = document.getElementById('special-confirm');
    submitBusy = true; button.disabled = true;
    try {
      const result = await inventoryRequest('specialRequestReview', attempt, true);
      if (epoch !== accountEpoch) return;
      closeWorkflow(); refreshAfterMutation(); await renderHistory({force:true}); showToast(attempt.status === 'DECLINED' ? 'Special request declined.' : result.emailStatus === 'FAILED' ? 'Request accepted, but the email could not be sent. Contact the requester.' : result.emailStatus === 'SENT' ? 'Request accepted · email with your notes sent.' : 'Special request accepted.', result.emailStatus === 'FAILED');
    } catch(e) { if(epoch === accountEpoch) document.getElementById('special-error').textContent=e.message; }
    finally {submitBusy=false;button.disabled=false;}
  };
}
function returnKey() { return 'mea_returns_v1:' + draftOwner; }
function pendingReturns() { return draftOwner ? readLocal(returnKey(), []) : []; }
function openReturnSheet(recordId) {
  const rec = window.meaHistoryRecords?.find(r => r.recordId === recordId);
  try { MeaCart.validateReturn(rec || {}, 1, draftOwner, rec?.canReturn === true); } catch (e) { return showToast(e.message, true); }
  const pending = pendingReturns().find(r => r.borrowId === recordId);
  if (pending) return showToast(pending.failed ? 'Return failed. Use Retry in History.' : 'This return is waiting to sync.', true);
  const remaining = MeaCart.outstanding(rec);
  openWorkflow(`<h2 id="workflow-title">Return ${esc(rec.item)}</h2><p>${esc(rec.reference || '')} · ${esc(rec.project || 'Personal')}${rec.accountKind === 'GUEST' ? ' · Guest' : ''}</p><p>Borrower: ${esc(rec.name || rec.idNum || 'Member')}</p><p>Borrowed: ${rec.borrowedQty ?? rec.qty} · Returned: ${rec.returnedQty || 0} · Remaining: ${remaining}</p><label class="field-label" for="sheet-quantity">Quantity to return</label>${quantityControls(remaining)}<p id="return-error" role="alert"></p><button type="button" class="btn-primary" id="return-confirm">Confirm return</button>`);
  bindQuantity(); document.getElementById('sheet-quantity').max = remaining;
  document.getElementById('return-confirm').onclick = async () => {
    try {
      const qty = MeaCart.validateReturn(rec, document.getElementById('sheet-quantity').value, draftOwner, rec.canReturn === true);
      const queue = pendingReturns(); queue.push({clientId: uuid(), borrowId: rec.recordId, qty, idNumber: draftOwner, requiresGoogle: !!verifiedMember || !!state.lastId?.verified});
      if (!writeLocal(returnKey(), queue)) throw new Error('Could not save return. Free device storage and try again.');
      closeWorkflow(); showToast('Return saved · waiting to sync'); renderReturnQueue(); flushReturns();
    } catch (e) { document.getElementById('return-error').textContent = e.message; }
  };
}
function openRecordChange(action,recordId) {
  const epoch=accountEpoch;
  const rec=window.meaHistoryRecords?.find(r=>r.recordId===recordId);if(!rec)return;
  const edit=action==='edit'; if(edit ? !rec.canEdit : !rec.canDelete)return showToast('You do not have permission to change this record.',true);
  openWorkflow(`<h2 id="workflow-title">${edit?'Edit':action==='restore'?'Restore':'Delete'} ${esc(rec.reference || rec.item)}</h2><p>${esc(rec.item)} · ${esc(rec.project)}</p>${edit?`<label class="field-label">Quantity</label>${quantityControls(rec.qty)}<label class="field-label" for="record-project">Project / Department</label><input class="text-field" id="record-project" value="${esc(rec.project || '')}"><label class="field-label" for="record-committee">Committee</label><input class="text-field" id="record-committee" value="${esc(rec.committee || '')}">`:'<p>Deletion hides this record from normal History. Its audit trail and outstanding balance are retained. Restore it from Deleted records.</p>'}<p id="record-error" role="alert"></p><button type="button" class="btn-primary" id="record-confirm">${edit?'Save changes':action==='restore'?'Restore record':'Delete record'}</button>`);
  if(edit)bindQuantity();let payload;
  document.getElementById('record-confirm').onclick=async()=>{
    const button=document.getElementById('record-confirm');button.disabled=true;
    try {
      if(epoch!==accountEpoch)return;
      if(!navigator.onLine)throw new Error('Connect to the internet to change records.');
      if(!payload){payload={recordId,expectedRevision:rec.recordRevision || 0,clientId:uuid()};if(edit)payload.changes={qty:MeaCart.quantity(document.getElementById('sheet-quantity').value),project:document.getElementById('record-project').value,committee:document.getElementById('record-committee').value};}
      await inventoryRequest(edit?'recordEdit':action==='restore'?'recordRestore':'recordDelete',payload,true);
      if(epoch!==accountEpoch)return;
      closeWorkflow();showToast(edit?'Record updated':action==='restore'?'Record restored':'Record deleted · restore it from Deleted records');refreshAfterMutation();
    }catch(e){document.getElementById('record-error').textContent=e.message;button.disabled=false;}
  };
}
function renderReturnQueue() {
  let el = document.getElementById('return-queue');
  if (!el) { el = document.createElement('div'); el.id = 'return-queue'; el.setAttribute('role', 'status'); document.getElementById('history-pending-list').before(el); }
  el.replaceChildren();
  pendingReturns().forEach(entry => {
    const row = document.createElement('p'); row.textContent = entry.failed ? `Return failed: ${entry.error} ` : `Return of ${entry.qty} units waiting to sync. `;
    if (entry.failed) {
      const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn-secondary'; retry.textContent = 'Retry';
      retry.onclick = () => { const q = pendingReturns(); const r = q.find(x => x.clientId === entry.clientId); r.failed = false; writeLocal(returnKey(), q); flushReturns(); }; row.append(retry);
      const discard = document.createElement('button'); discard.type = 'button'; discard.className = 'btn-secondary'; discard.textContent = 'Discard pending return'; discard.onclick = () => { writeLocal(returnKey(), pendingReturns().filter(x => x.clientId !== entry.clientId)); renderReturnQueue(); }; row.append(discard);
    }
    el.append(row);
  });
}
async function flushReturns() {
  if (submitBusy || returnBusy || !draftOwner || !navigator.onLine) return;
  returnBusy = true;
  let changed = false;
  const epoch = accountEpoch, key = returnKey();
  try {
    for (const entry of pendingReturns().filter(r => !r.failed)) {
      if (submitBusy || epoch !== accountEpoch) break;
      try {
        if ((entry.requiresGoogle || state.lastId?.verified) && !verifiedMember) throw new Error('Reconnect your school account to sync this return.');
        await inventoryRequest('returnItems', entry, !!verifiedMember);
        writeLocal(key, readLocal(key, []).filter(r => r.clientId !== entry.clientId));
        invalidateReadData(); changed = true;
      } catch (e) {
        const queue = readLocal(key, []), row = queue.find(r => r.clientId === entry.clientId);
        if (row && e.permanent) { row.failed = true; row.error = e.message; writeLocal(key, queue); }
        break;
      }
    }
  } finally {
    returnBusy = false;
    if (epoch === accountEpoch) renderReturnQueue();
    if (changed) refreshActiveReadData();
  }
}
async function loadSchoolAuth() {
  if (schoolAuth) return schoolAuth;
  schoolAuth = await MeaSchoolAuth.load(window.MEA_CONFIG?.supabase);
  return schoolAuth;
}
async function finishSchoolConnection() {
  const epoch=accountEpoch, auth=await loadSchoolAuth();
  let data;
  window.meaSignInLoading?.show();
  try {data=await inventoryRequest('googleMember',{},true);}
  finally {window.meaSignInLoading?.hide();}
  if(epoch!==accountEpoch)return;
  await acceptGoogleAccount(data,auth.currentUser);await loadCloudDraft();
}
async function connectGoogle() {
  try {
    const auth=await loadSchoolAuth();
    openWorkflow(`<h2 id="workflow-title">Connect school account</h2><p>Use your student.ateneo.edu Google account. Your email determines member or guest access.</p><button type="button" class="btn-primary" id="school-google">Continue with Google</button><p id="school-auth-message" role="status"></p>`);
    document.getElementById('school-google').onclick=startGoogleOAuth;
    const status=await auth.providerStatus().catch(()=>({google:null}));
    if(status.google===false){document.getElementById('school-google').disabled=true;document.getElementById('school-auth-message').textContent='Google sign-in is awaiting administrator setup. Continue using your MEA ID.';}
  }catch(e){showToast(e.message,true);document.getElementById('google-login-status').textContent=e.message;}
}
async function startGoogleOAuth() {
  const epoch = accountEpoch;
  try {
    const auth = await loadSchoolAuth();
    writeLocal('mea_google_signed_out', false);
    const result = await auth.startSignIn();
    if (result?.redirecting) return;
    if(epoch!==accountEpoch)return; await finishSchoolConnection();
  } catch (e) { showToast(e.message, true); document.getElementById('google-login-status').textContent = e.message; if(document.getElementById('school-auth-message'))document.getElementById('school-auth-message').textContent=e.message; if (verifiedMember) saveStatus('Saved on this device · cloud sync unavailable'); }
}
function applyCloudDraft(data) {
  const draft = data.draft || {};
  state.cart = MeaCart.normalize(draft.cart); draftRevision = data.revision; draftDirty = false; cloudConflict = false;
  if (inventoryRead?.cache && inventoryRead.source === readSource()) state.cart = MeaCart.reconcile(state.cart, state.inventory);
  writeLocal(draftKey(), {...draft, cart: state.cart, dirty: false}); window.meaRestoreFields(); updateCartBadge();
  if (state.view === 'cart') renderCart(); saveStatus('Synced across devices');
}
function resolveDraftConflict(data, open = false) {
  cloudConflict = true;
  const epoch = accountEpoch;
  if (!open) {
    window.meaSignInLoading?.status('Your saved carts differ. This device’s cart stays unchanged.', 'Choose cart', () => {
      if (epoch === accountEpoch && cloudConflict) resolveDraftConflict(data, true);
    });
    return;
  }
  openWorkflow(`<h2 id="workflow-title">Choose your cart</h2><p>Your device has ${Object.keys(state.cart).length} entries. The saved cloud cart has ${Object.keys(data.draft?.cart || {}).length} entries.</p><p>Choose which version to keep. Nothing is overwritten until you choose.</p><button type="button" class="btn-primary" id="use-cloud">Use saved cloud cart</button><button type="button" class="btn-secondary" id="use-local">Keep this device’s cart</button>`);
  document.getElementById('use-cloud').onclick = () => { if(epoch!==accountEpoch)return;applyCloudDraft(data);window.meaSignInLoading?.status('');closeWorkflow(); };
  document.getElementById('use-local').onclick = () => { if(epoch!==accountEpoch)return;draftRevision = data.revision; cloudConflict = false; draftDirty = true;window.meaSignInLoading?.status('');closeWorkflow();syncCloudDraft(); };
}
async function loadCloudDraft() {
  // Background restoration must not replace an item editor or another open sheet.
  if (document.getElementById('workflow-dialog').open) return;
  const epoch = accountEpoch;
  if(submitBusy || pendingCheckoutRows().length)return;
  const edits=draftEditRevision;
  const wasLoaded = cloudLoaded;
  const data = await inventoryRequest('cartRead', {}, true);
  if (epoch !== accountEpoch || !verifiedMember || submitBusy || edits!==draftEditRevision) return;
  cloudLoaded = true;
  if (cloudBusy || cloudConflict) return;
  const local = draftSnapshot();
  if (wasLoaded && data.revision === draftRevision) { if (draftDirty) await syncCloudDraft(); return; }
  if ((draftDirty || (!wasLoaded && Object.keys(local.cart).length)) && !MeaCart.sameDraft(local, data.draft)) {
    if (data.revision > 0) resolveDraftConflict(data);
    else { draftRevision = 0; draftDirty = true; await syncCloudDraft(); }
  } else applyCloudDraft(data);
}
async function syncCloudDraft() {
  if (submitBusy || pendingCheckoutRows().length || !verifiedMember || !cloudLoaded || !draftDirty || cloudBusy || cloudConflict || !navigator.onLine) return;
  cloudBusy = true; const epoch = accountEpoch, snapshot = JSON.stringify(draftSnapshot());
  try {
    const data = await inventoryRequest('cartWrite', {expectedRevision: draftRevision, draft: JSON.parse(snapshot)}, true);
    if (epoch !== accountEpoch) return;
    draftRevision = data.revision;
    if (snapshot === JSON.stringify(draftSnapshot())) { draftDirty = false; writeLocal(draftKey(), {...JSON.parse(snapshot), dirty: false}); saveStatus('Synced across devices'); }
  } catch (e) {
    if (epoch !== accountEpoch) return;
    saveStatus('Saved on this device · waiting to sync');
    if (e.code === 'CONFLICT') { try { const latest = await inventoryRequest('cartRead', {}, true); if (epoch === accountEpoch && verifiedMember) resolveDraftConflict(latest); } catch (_) {} }
  } finally { cloudBusy = false; if (epoch === accountEpoch && !submitBusy && draftDirty && !cloudConflict && navigator.onLine) { clearTimeout(draftTimer); draftTimer = setTimeout(syncCloudDraft, 10000); } }
}
window.meaInstallHelp = function() {
  const embedded = /FBAN|FBAV|Instagram|Line\/|Messenger/i.test(navigator.userAgent);
  openWorkflow(`<h2 id="workflow-title">Install MEA App</h2><p>Keep MEA on your home screen for quick access.</p>${embedded ? '<p class="workflow-warning">Open this page in Safari on Apple devices or Chrome on Android using this browser’s menu.</p>' : ''}${isIOS() ? '<ol class="install-guide"><li><img src="icons/ui/share.svg" alt="" width="24" height="24"> Open the Share menu in Safari.</li><li><img src="icons/ui/plus.svg" alt="" width="24" height="24"> Choose Add to Home Screen.</li><li>Enable Open as Web App if shown, then tap Add.</li></ol>' : '<ol class="install-guide"><li>Open your browser’s menu.</li><li>Choose Install app or Add to Home screen.</li><li>Confirm installation.</li></ol>'}<button type="button" class="btn-secondary" id="install-help-done">Done</button>`);
  document.getElementById('install-help-done').onclick = closeWorkflow;
};
function showSchoolAuthFailure(error) {
  const message=error.message || 'Could not connect your school account. Try again.';
  document.getElementById('google-login-status').textContent=message;
  document.getElementById('google-account-status').textContent=message;
  saveStatus('Saved on this device · school account not connected');
  openWorkflow('<h2 id="workflow-title">School sign-in needs attention</h2><p id="school-auth-error" role="alert"></p><button type="button" class="btn-primary" id="school-auth-retry">Try Google sign-in again</button>');
  document.getElementById('school-auth-error').textContent=message;
  document.getElementById('school-auth-retry').onclick=connectGoogle;
}
function schoolConnectionStatus(message, label = '', action) {
  document.getElementById('google-account-status').textContent = message;
  window.meaSignInLoading?.status(message, label, action);
}
function schoolConnectionFailure(error, returning) {
  const expired = ['UNAUTHORIZED', 'session_expired', 'session_not_found', 'refresh_token_not_found', 'refresh_token_already_used'].includes(error.code) || error.status === 401;
  const needsReview = ['ROSTER_MISMATCH', 'SETUP_REQUIRED', 'FORBIDDEN'].includes(error.code);
  schoolNeedsReconnect = expired;
  if (!returning) {
    showSchoolAuthFailure(error);
    if (!expired && !needsReview) {
      document.getElementById('school-auth-retry').textContent = 'Retry connection';
      document.getElementById('school-auth-retry').onclick = () => {closeWorkflow();retrySchoolConnection();};
    }
  }
  else schoolConnectionStatus(expired ? 'Your school session ended. Your cart is saved.' : needsReview ? error.message : 'Connection paused. You can keep browsing; your cart is saved.', expired ? 'Reconnect' : 'Retry', expired ? connectGoogle : retrySchoolConnection);
  if (returning && !expired && !needsReview) scheduleSchoolRetry();
}
function scheduleSchoolRetry() {
  if (schoolRetryTimer !== null || schoolRetryAttempt >= 3 || !navigator.onLine || document.hidden) return;
  const epoch = accountEpoch;
  schoolRetryTimer = setTimeout(() => {
    schoolRetryTimer = null;
    if (epoch === accountEpoch) return retrySchoolConnection();
  }, [5000, 15000, 30000][schoolRetryAttempt++]);
}
function startSchoolSession() {
  if (schoolSessionStart) return schoolSessionStart;
  const epoch = accountEpoch;
  schoolSessionStart = loadSchoolAuth().then(auth => {
    // Signing out while the SDK loads must not restore the old identity.
    auth.onAuthStateChanged(restoreSchoolAccount);
    if (epoch === accountEpoch) return restoreSchoolAccount(auth.currentUser);
  }).catch(error => {
    schoolSessionStart = null;
    if (epoch === accountEpoch) schoolConnectionFailure(error, !!state.lastId?.verified);
  });
  return schoolSessionStart;
}
function retrySchoolConnection() {
  clearTimeout(schoolRetryTimer);schoolRetryTimer = null;
  if (schoolNeedsReconnect || readLocal('mea_google_signed_out', false)) return Promise.resolve(false);
  if (!schoolAuth) return startSchoolSession();
  return restoreSchoolAccount(schoolAuth.currentUser);
}
async function requireSchoolConnection() {
  const epoch = accountEpoch;
  if (!verifiedMember) {
    let timer;
    try {
      await Promise.race([schoolRestoreJob?.promise || schoolSessionStart, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Your account is still being checked. Try submitting again shortly; your cart stays saved.')), 10000);
      })]);
    } finally {clearTimeout(timer);}
  }
  if (epoch !== accountEpoch) throw new Error('Account changed. Your cart stays saved.');
  if (!verifiedMember) throw new Error(schoolNeedsReconnect || !schoolAuth ? 'Reconnect your school account before submitting. Your cart stays saved.' : 'Account verification is still pending. Retry the connection above; your cart stays saved.');
}
window.meaSchoolAccessReady = () => !state.lastId?.verified || !!verifiedMember;
window.meaSchoolConnectionMessage = () => schoolNeedsReconnect ? 'Reconnect your school account to refresh your history.' : 'Checking your school account. History will appear when connected.';
function restoreSchoolAccount(user) {
  if (readLocal('mea_google_signed_out',false)) return;
  if (!user) {
    if (verifiedMember || schoolRestoreJob) window.meaSwitchAccount();
    if (state.lastId?.verified) {
      schoolNeedsReconnect = true;
      schoolConnectionStatus('Your school session ended. Your cart is saved.', 'Reconnect', connectGoogle);
    }
    return;
  }
  if (verifiedMember?.uid===user.uid) return Promise.resolve(true);
  if (schoolRestoreJob?.uid===user.uid && schoolRestoreJob.epoch===accountEpoch) return schoolRestoreJob.promise;
  if (state.lastId?.verified && state.lastId.googleUid && state.lastId.googleUid !== user.uid) {
    if (verifiedMember || schoolRestoreJob) window.meaSwitchAccount();
    schoolNeedsReconnect = true;
    schoolConnectionStatus('The school account changed. Use the account menu to switch; your cart is saved.', 'Switch account', () => changeAccount('google'));
    return Promise.resolve(false);
  }
  if (verifiedMember || schoolRestoreJob) window.meaSwitchAccount();
  clearTimeout(schoolRetryTimer);schoolRetryTimer = null;
  schoolNeedsReconnect = false;
  const epoch=accountEpoch;
  const returning = !!state.lastId?.verified && state.lastId.googleUid === user.uid;
  schoolConnectionStatus('Checking school access. You can keep browsing.');
  if (!returning) window.meaSignInLoading?.show();
  const job = {uid:user.uid,epoch};
  schoolRestoreJob = job;
  job.promise = (async () => {
    try {
      const data = await inventoryRequest('googleMember',{},true);
      if (epoch !== accountEpoch) return false;
      await acceptGoogleAccount(data,user);
      if (verifiedMember?.uid !== user.uid) return false;
      schoolRetryAttempt = 0;
      window.meaSignInLoading?.status('');
      if (state.view === 'history') renderHistory();
      return true;
    } catch(error) {
      if (epoch === accountEpoch) schoolConnectionFailure(error, returning);
      return false;
    } finally {
      if (!returning) window.meaSignInLoading?.hide();
      if (schoolRestoreJob === job) schoolRestoreJob = null;
    }
  })();
  // Draft sync has its own request and must not extend the verification gate.
  job.promise.then(ready => {
    if (ready && verifiedMember?.uid === user.uid) loadCloudDraft().catch(() => {if(verifiedMember?.uid===user.uid)saveStatus('School account connected · cart waiting to sync');});
  });
  return job.promise;
}
document.addEventListener('DOMContentLoaded', () => {
  window.meaSwitchAccount();
  if (window.MEA_CONFIG?.supabase?.publishableKey && (!readLocal('mea_google_signed_out', false) || MeaSchoolAuth.callbackPresent?.())) {
    startSchoolSession();
  }
  document.getElementById('workflow-dialog').querySelector('.sheet-close').onclick = closeWorkflow;
  document.getElementById('workflow-dialog').addEventListener('cancel', e => { e.preventDefault(); closeWorkflow(); });
  document.getElementById('workflow-dialog').addEventListener('click', e => { if (e.target === e.currentTarget) closeWorkflow(); });
  document.getElementById('cart-shortcut').onclick = () => showView('cart');
  document.getElementById('google-login').onclick = connectGoogle;
  document.getElementById('google-connect').onclick = connectGoogle;
  document.querySelectorAll('.account-menu').forEach(menu => {
    menu.addEventListener('toggle', () => { if (menu.open) hideInstallBanner(); });
  });
  document.querySelectorAll('[data-account-action]').forEach(button => {
    button.onclick = () => changeAccount(button.dataset.accountAction);
  });
  document.addEventListener('click', event => {
    document.querySelectorAll('.account-menu[open]').forEach(menu => { if (!menu.contains(event.target)) menu.open = false; });
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') document.querySelectorAll('.account-menu[open]').forEach(menu => { menu.open = false; menu.querySelector('summary').focus(); });
  });
  document.getElementById('view-history').addEventListener('click', e => { const b = e.target.closest('[data-return-id]'); if (b) openReturnSheet(b.dataset.returnId); const a=e.target.closest('[data-record-action]');if(a)openRecordChange(a.dataset.recordAction,a.dataset.recordId); const s=e.target.closest('[data-special-review]');if(s)openSpecialReview(s.dataset.specialReview); });
  document.getElementById('history-deleted-toggle').onclick=()=>{state.historyShowDeleted=!state.historyShowDeleted;document.getElementById('history-deleted-toggle').setAttribute('aria-pressed',String(state.historyShowDeleted));renderHistory();};
  document.getElementById('history-refresh')?.addEventListener('click', () => renderHistory({force: true}));
  document.addEventListener('mea:viewchange', () => { updateCartBadge(); if (state.view === 'history') { renderReturnQueue(); flushReturns(); } });
  window.addEventListener('online', () => { schoolRetryAttempt=0;if (!verifiedMember) retrySchoolConnection();flushReturns(); if (verifiedMember) loadCloudDraft().catch(() => {}); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) return;if (!verifiedMember && !schoolRetryTimer) retrySchoolConnection();else if (verifiedMember) loadCloudDraft().catch(() => {}); });
  setInterval(() => { flushReturns(); if (verifiedMember && (draftDirty || !cloudLoaded)) { if (cloudLoaded) syncCloudDraft(); else loadCloudDraft().catch(() => {}); } }, 20000);
  window.addEventListener('storage', e => {
    if (!submitBusy && e.key === draftKey()) { const saved = readLocal(draftKey(), {}); state.cart = MeaCart.normalize(saved.cart); draftDirty = !!saved.dirty; window.meaRestoreFields(); updateCartBadge(); if (state.view === 'cart') renderCart(); }
  });
});

async function acceptGoogleAccount(data, user) {
  const member = data.member, account = data.account || {uid:user.uid};
  const nextOwner = String(member.idNumber);
  if (draftOwner && draftOwner !== nextOwner && state.lastId?.googleUid !== user.uid) {
    verifiedMember = null; cloudLoaded = false;
    await schoolAuth.signOut();
    throw new Error('This school account belongs to another account. Log out first to switch.');
  }
  let chosen;
  const epoch = accountEpoch;
  const priorReturns = draftOwner && draftOwner !== nextOwner ? pendingReturns() : [];
  if (draftOwner && draftOwner !== nextOwner) {
    const guestDraft = draftSnapshot(), memberDraft = readLocal('mea_cart_v3:' + nextOwner, {cart:{},project:'',committee:''});
    if (!MeaCart.sameDraft(guestDraft, memberDraft) && (Object.keys(guestDraft.cart).length || Object.keys(memberDraft.cart || {}).length)) {
      chosen = await new Promise((resolve, reject) => {
        openWorkflow('<h2 id="workflow-title">Keep which local cart?</h2><p>Your guest account now matches the member roster. Choose a cart before connecting.</p><button class="btn-primary" id="keep-guest-draft">Keep guest cart</button><button class="btn-secondary" id="keep-member-draft">Use saved member cart</button>');
        document.getElementById('workflow-dialog').addEventListener('close',()=>reject(new Error('Account connection cancelled. Both local carts are preserved.')),{once:true});
        document.getElementById('keep-guest-draft').onclick=()=>{resolve(guestDraft);closeWorkflow();};
        document.getElementById('keep-member-draft').onclick=()=>{resolve(memberDraft);closeWorkflow();};
      });
      if (epoch !== accountEpoch) return;
    }
  }
  state.lastId = {...member, googleUid:user.uid, verified:true, found:true};
  resetHistorySession();
  saveLogin(state.lastId);
  if (draftOwner !== nextOwner) window.meaSwitchAccount();
  verifiedMember = {...account, uid:user.uid, idNumber:nextOwner};
  if (priorReturns.length) {
    const byId = new Map(pendingReturns().concat(priorReturns).map(r=>[r.clientId,{...r,requiresGoogle:true}]));
    writeLocal(returnKey(),[...byId.values()]);
  }
  if (chosen) {state.cart=MeaCart.normalize(chosen.cart); writeLocal(draftKey(),{...chosen,cart:state.cart,dirty:true}); window.meaRestoreFields(); draftDirty=true;}
  renderIdentity(); updateHomeCardStates(); renderAccountControls();
  document.getElementById('google-account-status').textContent=(member.accountKind==='GUEST' ? 'Guest · ' + member.guestCode : 'Verified member') + ' · school account connected';
  if (state.view==='login') showView(window.location?.hash === '#inventory' ? 'catalog' : 'home');
  scheduleHistoryPrefetch();
}
window.meaHistoryReady = () => !(state.lastId?.verified || state.lastId?.accountKind === 'GUEST') || !!verifiedMember;
window.meaHistoryRequest = function(scope, project) {
  if ((state.lastId?.verified || state.lastId?.accountKind==='GUEST') && !verifiedMember) return Promise.reject(new Error('Reconnect your school account to refresh your history.'));
  return inventoryRequest('history', {idNumber:draftOwner,scope:project==='__ALL__'?'officer':scope,project},!!verifiedMember);
};
