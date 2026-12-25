/* ==================================================================
     MEA ID Tracker — client logic
     ================================================================== */

  // GitHub Pages does not provide Apps Script's google.script.run object. This
  // small local adapter keeps the app usable there while preserving the same
  // call shape for Apps Script deployments. Inventory snapshots and refresh
  // state are managed by loadInventory, after stale-response checks.
  if (!window.google || !window.google.script || !window.google.script.run) {

    function getMeaInventoryScriptUrl() {
      try {
        return (localStorage.getItem('mea_inventory_url') || '').trim();
      } catch(e) { return ''; }
    }

    async function fetchLiveInventory() {
      const url = getMeaInventoryScriptUrl();
      if (!url) throw new Error('Set up the Inventory Script URL in Settings first.');
      if (!navigator.onLine) throw new TypeError("You're offline.");

      let res, text;
      try {
        res = await fetch(url + '?action=inventory', {signal: meaRequestSignal()});
        text = await res.text();
      } catch(networkErr) {
        throw new TypeError('Network error — could not reach the Inventory script.');
      }

      let json;
      try {
        json = JSON.parse(text);
      } catch(parseErr) {
        throw new Error('The inventory script returned an invalid response. Try refreshing.');
      }

      if (json && json.ok && Array.isArray(json.items)) {
        const mapped = json.items.map((item, i) => {
          const rawQty = String(item.qty ?? '').trim();
          const numericQty = MeaCart.availability(rawQty).value;
          return {
            id: item.id || 'legacy:' + JSON.stringify([item.title, item.location, item.category]),
            stableId: !!item.id, itemCode: item.itemCode || '',
            inventorySection: item.inventorySection || '',
            requiresManualVerification: MeaCart.requiresManualVerification(item),
            title: item.title || 'Untitled',
            category: item.category || 'Miscellaneous',
            location: item.location || '',
            notes: item.notes || '',
            qtyDisplay: rawQty || '—',
            qtyAvailable: numericQty // null = uncapped (e.g. "*", "2 packs")
          };
        });
        return mapped;
      }

      // Script responded with valid JSON but ok:false or unexpected shape
      const errMsg = (json && json.error) ? json.error : 'Unexpected response shape (missing ok/items).';
      throw new Error(errMsg);
    }

    const PENDING_ORDERS_KEY = 'mea_pending_orders';
    const FAILED_ORDERS_KEY = 'mea_failed_orders';
    const MAX_ORDER_ATTEMPTS = 5;

    function getPendingOrders() {
      try { const rows=JSON.parse(localStorage.getItem(PENDING_ORDERS_KEY) || '[]'); return Array.isArray(rows)?rows.filter(r=>r && r.payload && typeof r.clientId==='string'):[]; }
      catch(e) { return []; }
    }

    function savePendingOrders(list) {
      localStorage.setItem(PENDING_ORDERS_KEY, JSON.stringify(list));
      updateOrderSyncPill();
      document.dispatchEvent(new Event('mea:queuechange'));
    }

    function getFailedOrders() {
      try { const rows=JSON.parse(localStorage.getItem(FAILED_ORDERS_KEY) || '[]'); return Array.isArray(rows)?rows.filter(r=>r && r.payload && typeof r.clientId==='string'):[]; }
      catch(e) { return []; }
    }

    function saveFailedOrders(list) {
      localStorage.setItem(FAILED_ORDERS_KEY, JSON.stringify(list));
    }

    function enqueuePendingOrder(payload, clientId) {
      const list = getPendingOrders();
      // Reuse the caller's clientId when given (e.g. a failed immediate
      // attempt that may have actually landed server-side) so a later
      // retry carries the same idempotency key instead of a fresh one.
      clientId = clientId || (crypto.randomUUID ? crypto.randomUUID() : (Date.now() + '-' + Math.random().toString(36).slice(2)));
      if (list.some(entry => entry.clientId === clientId)) return;
      list.push({ payload, queuedAt: Date.now(), attempts: 0, clientId });
      savePendingOrders(list);
    }

    function updateOrderSyncPill() {
      const pill = document.getElementById('orderSyncPill');
      if (!pill) return;
      const owner = getSavedLogin()?.idNumber;
      const count = getPendingOrders().filter(x => x.payload.idNumber === owner).length;
      const failedCount = getFailedOrders().filter(x => x.payload.idNumber === owner).length;
      if (count === 0 && failedCount === 0) {
        pill.classList.remove('show');
        return;
      }
      pill.classList.add('show');
      pill.className = 'order-sync-pill show ' + (navigator.onLine ? 'syncing' : 'offline');
      const parts = [];
      if (count) parts.push(count + (count === 1 ? ' order' : ' orders') + ' pending');
      if (failedCount) parts.push(failedCount + ' failed — tap to retry');
      pill.querySelector('.order-sync-text').textContent =
        parts.join(', ') + (count && navigator.onLine ? ' — tap to sync' : (count ? ' — waiting for connection' : ''));
    }

    // The actual network call — throws on any failure, used by both the
    // immediate submit path and the retry queue. clientId is an idempotency
    // key: if a retry follows a request that actually succeeded server-side
    // but the response never reached us, a hardened backend can recognize
    // it and skip inserting the order twice.
    async function trySubmitOrderToSheet(payload, clientId) {
      const url = getMeaInventoryScriptUrl();
      if (!url) throw new Error('No Inventory Script URL configured yet — go to Home > Settings.');

      const token = getInventoryToken();
      const body = Object.assign({ clientId: clientId || null }, payload, token ? { token } : {});

      let res, text;
      try {
        // text/plain avoids a CORS preflight against Apps Script, which
        // doesn't support OPTIONS requests.
        res = await fetch(url + '?action=' + (Array.isArray(payload.groups) ? 'checkout' : payload.requestOnly ? 'submitSpecialRequest' : 'submitOrder'), {
          method: 'POST',
          signal: meaRequestSignal(),
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(body)
        });
        text = await res.text();
      } catch (networkErr) {
        throw new Error('Network error — could not reach the Inventory script.');
      }

      let json;
      try { json = JSON.parse(text); }
      catch (parseErr) { throw new Error('Script returned an unexpected response.'); }

      if (!json || !json.ok) {
        const error = new Error((json && json.error) ? json.error : 'Script reported an error.');
        error.permanent = !!(json && json.retryable === false);
        throw error;
      }
      if(Array.isArray(payload.groups))MeaCart.checkoutResults(payload.groups,json.results);
      return json;
    }

    let isFlushingOrders = false;
    async function flushPendingOrders() {
      if (isFlushingOrders || window.meaCheckoutBusy?.() || !navigator.onLine) return;
      const pending = getPendingOrders();
      if (!pending.length) return;

      const owner = state.lastId?.idNumber;
      if (!owner) return;
      isFlushingOrders = true;
      let changed = false;
      try {
        while (!window.meaCheckoutBusy?.() && navigator.onLine && state.lastId?.idNumber === owner) {
          const item = getPendingOrders().find(entry => entry.payload.idNumber === owner &&
            (!entry.payload.checkoutSource || entry.payload.checkoutSource === getInventoryScriptUrl()));
          if (!item) break;
          try {
            const source = getInventoryScriptUrl();
            const identity = await window.meaPendingOrderIdentity(owner);
            if (state.lastId?.idNumber !== owner || source !== getInventoryScriptUrl()) break;
            const response=await trySubmitOrderToSheet({...item.payload, ...identity}, item.clientId);
            if(Array.isArray(item.payload.groups)) {
              const results=MeaCart.checkoutResults(item.payload.groups,response.results), retry=[];
              const exhaustsRetries = (item.attempts || 0) + 1 >= MAX_ORDER_ATTEMPTS;
              window.meaQueueCheckoutResults?.(item.payload, results.map(result =>
                !result.ok && result.retryable !== false && exhaustsRetries ? {...result, manualRetry:true} : result));
              item.payload.groups.forEach((group,index)=>{
                const result=results[index];
                if(result.ok)return;
                if(result.retryable!==false)retry.push(group);
                else {
                  saveFailedOrders([...getFailedOrders().filter(row=>row.clientId!==group.clientId),{clientId:group.clientId,payload:{...item.payload,clientId:group.clientId,groups:[group]},attempts:0,error:result.error}]);
                }
              });
              if(retry.length) {
                const attempts=(item.attempts || 0)+1, remaining=getPendingOrders().filter(row=>row.clientId!==item.clientId);
                const next={...item,attempts,payload:{...item.payload,groups:retry}};
                if(attempts>=MAX_ORDER_ATTEMPTS)saveFailedOrders([...getFailedOrders(),next]);
                else remaining.push(next);
                savePendingOrders(remaining);invalidateReadData();changed=true;break;
              }
            }
            savePendingOrders(getPendingOrders().filter(entry => entry.clientId !== item.clientId));
            invalidateReadData(); changed = true;
          } catch(err) {
            const remaining = getPendingOrders(), entry = remaining.find(row => row.clientId === item.clientId);
            if (entry) {
              entry.attempts = (entry.attempts || 0) + 1;
              if (err.permanent || entry.attempts >= MAX_ORDER_ATTEMPTS) {
                entry.error = err.message;
                saveFailedOrders([...getFailedOrders().filter(row => row.clientId !== item.clientId), entry]);
                savePendingOrders(remaining.filter(row => row.clientId !== item.clientId));
                continue;
              }
              savePendingOrders(remaining);
            }
            break;
          }
        }
      } finally {
        isFlushingOrders = false;
        updateOrderSyncPill();
        if (changed) refreshActiveReadData();
      }
    }

    function retryFailedOrders() {
      const owner = state.lastId?.idNumber;
      const failed = getFailedOrders(), mine = failed.filter(row => row.payload.idNumber === owner);
      if (!owner || !mine.length) return;
      const q = getPendingOrders();
      mine.forEach(item => { if (!q.some(row => row.clientId === item.clientId)) q.push({...item, attempts: 0}); });
      savePendingOrders(q);
      saveFailedOrders(failed.filter(row => row.payload.idNumber !== owner));
      flushPendingOrders();
    }

    function orderSyncPillClick() {
      if (getFailedOrders().some(row => row.payload.idNumber === state.lastId?.idNumber)) { retryFailedOrders(); return; }
      flushPendingOrders();
    }

    window.flushPendingOrders = orderSyncPillClick; // exposed for the sync pill's tap handler
    window.updateOrderSyncPill = updateOrderSyncPill; // exposed so boot can show any queue left over from last session
    window.addEventListener('online', () => { flushPendingOrders(); });
    setInterval(() => { if (navigator.onLine) flushPendingOrders(); }, 20000);

    const PROJECT_OPTIONS = [
      'Personal','STEPS', 'RWGA', 'ACTS', 'MEAMORE', 'FIESTA', 'PRIME', 'ACSC', 'LEADS',
      'ABM', 'MEA CARES', 'TEDx', 'CB', 'IMD', 'MCD', 'HR:TD', 'HR:MEM',
      'YDC', 'EXT', 'FIN', 'SUS', 'COMEALEC'
    ];

    const localMethods = {
      checkout: payload => localMethods.submitOrder(payload),
      getInventory: () => fetchLiveInventory(),
      getProjectOptions: () => PROJECT_OPTIONS.slice(),
      lookupIdNumber: (idNumber) => ({
        found: /^\d{6}$/.test(String(idNumber).trim()),
        idNumber: String(idNumber).trim(), name: '', level: 'NONE',
        status: /^\d{6}$/.test(String(idNumber).trim()) ? 'ACTIVE' : 'UNKNOWN'
      }),
      submitOrder: async (payload) => {
        // This device log is optional; a full disk must not block an online submission.
        try {
          const saved = JSON.parse(localStorage.getItem('mea_inventory_orders') || '[]');
          const orders = Array.isArray(saved) ? saved : [];
          orders.unshift({...payload, createdAt:new Date().toISOString()});
          localStorage.setItem('mea_inventory_orders', JSON.stringify(orders.slice(0,100)));
        } catch (_) {}

        const clientId = payload.clientId || crypto.randomUUID();

        // No URL configured yet — nothing to sync to, but don't lose the order.
        if (!getMeaInventoryScriptUrl()) {
          enqueuePendingOrder(payload, clientId);
          return { success: true, queued: true, reason: 'not-configured' };
        }

        // Offline — skip straight to the queue, no point trying the network.
        if (!navigator.onLine) {
          enqueuePendingOrder(payload, clientId);
          return { success: true, queued: true, reason: 'offline' };
        }

        // Online — try immediately. If it fails for any reason (network
        // blip, server error), queue it instead of losing it; the queue
        // will retry automatically.
        try {
          const json = await trySubmitOrderToSheet(payload, clientId);
          return {...json, success:true,queued:false};
        } catch(err) {
          if (err.permanent) throw err;
          enqueuePendingOrder(payload, clientId);
          return { success: true, queued: true, reason: 'error', message: err.message };
        }
      }
    };
    const runner = (success, failure) => new Proxy({}, { get: (_, name) => {
      if (name === 'withSuccessHandler') return fn => runner(fn, failure);
      if (name === 'withFailureHandler') return fn => runner(success, fn);
      return (...args) => Promise.resolve().then(() => localMethods[name](...args)).then(success).catch(failure);
    }});
    window.google = { script: { run: runner() } };
  }

  function meaRequestSignal() { return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(45000) : undefined; }
  const state = {
    view: 'login',           // login | home | settings | help | history | catalog | cart | checkout
    catalogFormat: 'grid',   // grid | list
    catalogSearch: '',
    catalogSort: 'default',  // default | name | category | location
    catalogCategory: 'all',  // 'all' or one of the sheet's own Category values
    inventory: [],
    cart: {},                // { itemId: { item, qty } }
    scanLog: [],             // { idNumber, status, time }
    lastId: null,            // logged-in ID lookup result: { idNumber, name, role, committee, status }
    projectOptions: [],
    historyFilter: 'all',
    historyTab: 'personal',  // personal | project
    checkoutCase: 'BORROWING' // BORROWING | CONSUMING | RETURNING
  };

  /* =========================================================
     LOGIN PERSISTENCE
     The logged-in ID stays on the device across reloads/relaunches
     until the person taps "Log out" in Settings.
     ========================================================= */
  const LOGIN_KEY = 'mea_login_v1';

  function getSavedLogin() {
    try {
      const raw = localStorage.getItem(LOGIN_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch(e) { return null; }
  }
  function saveLogin(result) {
    try { localStorage.setItem(LOGIN_KEY, JSON.stringify(result)); } catch(e) {}
  }
  function clearLogin() {
    try { localStorage.removeItem(LOGIN_KEY); } catch(e) {}
  }

  /* =========================================================
     PERMISSION MODEL
     Matches the real ACCESS sheet: column C ("Level") holds one of
     Admin / Tracker / Dashboard for people who get elevated access.
     Anyone not listed in ACCESS can still log in (as long as they're
     in MAIN) but gets neither ID Tracker nor SUS Dashboard.
       Admin      → ID Tracker + SUS Dashboard
       Tracker    → ID Tracker only
       Dashboard  → SUS Dashboard only
       (anything else / not listed) → neither
     ========================================================= */
  function canOpenTracker(loginResult) {
    if (!loginResult || loginResult.accountKind === 'GUEST') return false;
    if (loginResult.verified && window.meaSchoolAccessReady?.() === false) return false;
    const level = String(loginResult.level || '').trim().toUpperCase();
    return level === 'ADMIN' || level === 'TRACKER';
  }
  function canOpenDashboard(loginResult) {
    if (!loginResult || loginResult.accountKind === 'GUEST') return false;
    if (loginResult.verified && window.meaSchoolAccessReady?.() === false) return false;
    const level = String(loginResult.level || '').trim().toUpperCase();
    return level === 'ADMIN' || level === 'DASHBOARD';
  }

  /**
   * Logs an ID number in against the combined Apps Script.
   *   GET <trackerUrl>?action=login&id=<6-digit id>
   * Response: { ok:true, found:true/false, idNumber, name, level }
   * found:false means the ID isn't a valid 6-digit number in MAIN.
   * level is "NONE" (or missing) when the ID isn't in ACCESS at all.
   */
  async function fetchIdLookup(idNumber) {
    const url = getTrackerScriptUrl();
    if (!url) {
      return { found: false, idNumber: String(idNumber).trim(), name: '', level: 'NONE', status: 'NOT_CONFIGURED' };
    }
    let res, text;
    try {
      const loginParams = new URLSearchParams({ action: 'login', id: idNumber });
      const token = getTrackerToken();
      if (token) loginParams.set('token', token);
      res = await fetch(url + '?' + loginParams.toString());
      text = await res.text();
    } catch (networkErr) {
      console.error('[MEA Login] Network error during lookup:', networkErr);
      return { found: false, idNumber: String(idNumber).trim(), name: '', level: 'NONE', status: 'NETWORK_ERROR' };
    }

    let json;
    try { json = JSON.parse(text); }
    catch (parseErr) {
      console.error('[MEA Login] Lookup response was not valid JSON:', text);
      return { found: false, idNumber: String(idNumber).trim(), name: '', level: 'NONE', status: 'ERROR' };
    }

    if (!json || json.ok === false) {
      console.error('[MEA Login] Script reported an error:', json && json.error, json);
      return { found: false, idNumber: String(idNumber).trim(), name: '', level: 'NONE', status: 'ERROR' };
    }

    if (json.found) {
      return {
        found: true,
        idNumber: json.idNumber || String(idNumber).trim(),
        name: json.name || '',
        level: (json.level || 'NONE').toUpperCase(),
        status: 'ACTIVE'
      };
    }
    return { found: false, idNumber: String(idNumber).trim(), name: '', level: 'NONE', status: 'NOT_FOUND' };
  }

  function uiIcon(name) {
    return '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
  }

  function renderIdentity() {
    const r = state.lastId;
    const name = String(r?.name || '').trim() || (r?.accountKind === 'GUEST' ? 'Guest' : 'Member');
    const words = name.split(/\s+/);
    // MAIN may store a display name or a family-name-first roster entry.
    const familyFirst = /^([^,]+),\s*(\S+)/.exec(name);
    const given = String(r?.nickname || familyFirst?.[2] || words[0]).trim() || words[0];
    const family = familyFirst?.[1] || (words.length > 1 ? words[words.length-1] : '');
    const initials = (Array.from(given)[0] + (Array.from(family)[0] || '')).toUpperCase();
    const idText = r?.accountKind === 'GUEST' ? 'Guest · ' + r.guestCode :
      (r?.idNumber || '') + (r?.verified ? ' · Verified member' : ' · ID-only');
    document.getElementById('home-identity-name').textContent = given;
    document.getElementById('settings-identity-name').textContent = name;
    document.getElementById('header-name').textContent = given;
    document.getElementById('account-btn').setAttribute('aria-label',initials+' '+given+' · Account and settings');
    for (const key of ['home','settings']) document.getElementById(key+'-identity-id').textContent = idText;
    for (const key of ['account','settings']) document.getElementById(key+'-initials').textContent = initials;
  }

  // Derive Home from the same owner-scoped read that populates personal history.
  function renderHomeSummary(snapshot = getCachedHistory(historyContext('personal', ''))) {
    const summary = document.getElementById('home-request-summary');
    const previous = document.getElementById('recent-supplies');
    const items = document.getElementById('recent-items');
    previous.hidden = true;
    items.replaceChildren();
    if (!snapshot?.syncedAt || !state.lastId || window.meaHistoryReady?.() === false) {
      summary.innerHTML = '<p>Track approvals, record returns and check previous requests.</p>';
      return;
    }
    const records = snapshot.records.filter(r => !r.deleted && String(r.idNum).trim() === String(state.lastId.idNumber));
    const groups = historyGroups(records);
    const links = [
      ['pending', 'return', 'Open loans', groups.pending.length],
      ['special', 'clock', 'Awaiting approval', groups.special.length],
      ['resolved', 'done', 'Resolved', groups.resolved.length]
    ];
    summary.innerHTML = links.map(([key,icon,label,n]) =>
      '<button type="button" data-summary-filter="' + key + '">' + uiIcon(icon) + label +
      '<strong>' + n + '</strong>' + uiIcon('chevron') + '</button>').join('') +
      (snapshot.offline || !navigator.onLine || Date.now()-snapshot.syncedAt>60000 ?
        '<small>Saved copy · ' + new Date(snapshot.syncedAt).toLocaleString() + '</small>' : '');
    const recent = new Map();
    for (const r of records.slice().sort((a,b)=>Date.parse(b.time)-Date.parse(a.time))) {
      const item = state.inventory.find(i => i.id === r.itemId);
      if (item && !recent.has(item.id) && r.requestStatus !== 'DECLINED') recent.set(item.id,item);
      if (recent.size === 3) break;
    }
    if (recent.size) {
      previous.hidden = false;
      items.innerHTML = Array.from(recent.values()).map(item =>
        '<button type="button" class="recent-item" data-supply-id="' + escapeHtml(item.id) + '">' +
        supplySymbol(item) + '<span><strong>' + escapeHtml(item.title) + '</strong><small>' +
        escapeHtml(MeaCart.requiresManualVerification(item) ? approvalDepartment(item)+' approval required' : item.location || 'Location unassigned') +
        '</small></span>' + uiIcon('chevron') + '</button>').join('');
    }
  }

  function updateHomeCardStates() {
    const staffSection = document.getElementById('home-staff-tools');
    const trackerCard = document.getElementById('home-nav-idtracker');
    const trackerSub = document.getElementById('idtracker-sub');
    const dashCard = document.getElementById('home-nav-dashboard');
    const dashSub = document.getElementById('dashboard-sub');
    if (!trackerCard || !dashCard) return;

    const trackerOk = canOpenTracker(state.lastId);
    const dashOk = canOpenDashboard(state.lastId);
    const canReview = state.lastId?.verified && window.meaCanReview?.() === true;
    document.getElementById('home-nav-review').hidden = !canReview;
    const hasStaffAccess = trackerOk || dashOk || canReview;
    if (staffSection) {
      staffSection.hidden = !hasStaffAccess;
      staffSection.setAttribute('aria-hidden', hasStaffAccess ? 'false' : 'true');
    }
    trackerCard.hidden = !trackerOk;
    trackerCard.classList.toggle('disabled', !trackerOk);
    trackerCard.setAttribute('aria-disabled', trackerOk ? 'false' : 'true');
    dashCard.hidden = !dashOk;
    dashCard.classList.toggle('disabled', !dashOk);
    dashCard.setAttribute('aria-disabled', dashOk ? 'false' : 'true');
    document.querySelectorAll('.restricted-dashboard-nav').forEach(btn => {
      btn.classList.toggle('disabled', !dashOk);
      btn.setAttribute('aria-hidden', dashOk ? 'false' : 'true');
    });

    if (!getTrackerScriptUrl()) {
      trackerSub.textContent = 'Setup required — contact an admin';
      dashSub.textContent = 'Setup required — contact an admin';
      return;
    }
    trackerSub.textContent = trackerOk ? 'Scan or enter IDs' : 'Restricted — Tracker access required';
    dashSub.textContent = dashOk ? 'Check readiness and activity' : 'Restricted — Dashboard access required';
  }

  /* ---------------- Init ---------------- */

  document.addEventListener('DOMContentLoaded', () => {
    seedDefaultScriptUrls();

    bindNav();
    bindLogin();
    bindHome();
    bindSettings();
    bindCatalogToggle();
    document.getElementById('catalog-refresh')?.addEventListener('click', () => loadInventory({force: true}));
    bindCheckoutForm();
    bindInstallBanner();
    renderContacts();

    loadInventory();
    loadProjectOptions();
    updateCartBadge();

    const saved = getSavedLogin();
    if (saved && saved.idNumber) {
      state.lastId = saved;
      renderIdentity();
      updateHomeCardStates();
      showView(window.location.hash === '#inventory' ? 'catalog' : 'home');
    } else {
      showView('login');
    }

    if (window.updateOrderSyncPill) window.updateOrderSyncPill();
    if (navigator.onLine && window.flushPendingOrders) window.flushPendingOrders();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
    }
  });

  /* ---------------- Navigation ---------------- */

  const VIEW_TITLES = {
    login: 'Sign in', home: 'Home', catalog: 'Supplies', cart: 'Cart', checkout: 'Checkout',
    history: 'Requests & returns', settings: 'Settings', help: 'Help', dashboard: 'SUS Dashboard',
    'activity-log': 'Activity log'
  };

  function bindNav() {
    document.addEventListener('click', event => {
      const link = event.target.closest('[data-view]');
      if (link) showView(link.dataset.view);
    });
    document.querySelectorAll('[data-history-tab]').forEach(button => {
      button.addEventListener('click', () => setHistoryTab(button.dataset.historyTab));
    });
    document.querySelectorAll('[data-history-filter]').forEach(button => {
      button.addEventListener('click', () => {
        state.historyFilter = button.dataset.historyFilter;
        filterHistory();
      });
    });
    document.getElementById('history-search').addEventListener('input', filterHistory);
    document.getElementById('history-clear').onclick = () => {
      state.historyFilter = 'all';
      document.getElementById('history-search').value = '';
      filterHistory();
      document.getElementById('history-search').focus();
    };
    document.getElementById('history-active').onclick = () => document.getElementById('history-deleted-toggle').click();
    document.getElementById('orderSyncPill').onclick = () => window.flushPendingOrders?.();
    document.getElementById('cart-checkout-btn').onclick = () => showView('checkout');
    document.getElementById('cart-summary-jump').onclick = () => {
      document.getElementById('cart-summary-heading').focus({preventScroll:true});
      document.getElementById('cart-totals').scrollIntoView({block:'start'});
    };
    document.getElementById('home-request-summary').addEventListener('click', event => {
      const action = event.target.closest('[data-summary-filter]');
      if (action) showView('history', {filter:action.dataset.summaryFilter});
    });
    document.addEventListener('click', event => {
      const button = event.target.closest('[data-supply-id]');
      if (button) openItemSheet(button.dataset.supplyId);
    });
    window.addEventListener('popstate', event => {
      if (!event.state?.meaView || handleItemHistory(event.state)) return;
      if (document.getElementById('workflow-dialog').open) closeWorkflow();
      const target = !state.lastId ? 'login' : event.state.meaView === 'login' ? 'home' : event.state.meaView;
      const allowed = !['dashboard','activity-log'].includes(target) || canOpenDashboard(state.lastId);
      showView(allowed ? target : 'home', {back:true, scroll:event.state.scroll});
    });
  }

  // Store only the view and scroll position. Keep Google callbacks and tracker links intact.
  function rememberView(view, previous, options) {
    if (!window.history?.replaceState || !window.location) return;
    const current = window.history.state;
    const replace = !current?.meaView || options.back || options.replace || view === previous ||
      previous === 'login' || view === 'login';
    if (!replace) window.history.replaceState({meaView:previous, scroll:window.scrollY}, '');
    const hash = view === 'catalog' ? '#inventory' : '';
    const target = window.location.pathname + window.location.search + hash;
    const callback = window.MeaSchoolAuth?.callbackPresent?.();
    window.history[replace ? 'replaceState' : 'pushState']({meaView:view,scroll:options.scroll || 0}, '',
      callback || (view === 'login' && window.location.hash === '#inventory') ? window.location.href : target);
  }

  function showView(view, options = {}) {
    if (!Object.hasOwn(VIEW_TITLES,view)) return;
    if (!state.lastId) view = 'login';
    if ((view === 'dashboard' || view === 'activity-log') && !canOpenDashboard(state.lastId)) {
      showToast('This account does not have dashboard access.', true);
      return;
    }
    if (view === 'checkout' && (!Object.keys(state.cart).length || !cartReady())) view = 'cart';
    const previous = state.view;
    const isLogin = view === 'login';
    if (view !== previous) {
      const toast = document.getElementById('toast');
      if (!toast.classList.contains?.('error')) toast.classList.remove('show');
    }
    rememberView(view, previous, options);
    state.view = view;
    const active = document.getElementById('view-' + view);
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v === active));
    document.title = VIEW_TITLES[view] + ' · SUScart';
    document.body.classList.toggle('signed-in', !isLogin);
    document.getElementById('app-header').hidden = isLogin;
    document.querySelectorAll('#app-header [data-view]').forEach(button => {
      const selected = button.dataset.view === (view === 'checkout' ? 'cart' : view);
      button.classList.toggle('active', selected);
      if (selected) button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    });
    if (view !== 'settings') hideInstallBanner();
    if (view === 'settings') {
      document.getElementById('settings-script-url').value = getTrackerScriptUrl();
      document.getElementById('settings-tracker-token').value = getTrackerToken();
      document.getElementById('settings-inventory-url').value = getInventoryScriptUrl();
      document.getElementById('settings-inventory-token').value = getInventoryToken();
    }
    if (view === 'home') { updateHomeCardStates(); renderHomeSummary(); scheduleHistoryPrefetch(); }
    if (view === 'history') {
      if (previous !== 'history' && !options.back) {
        state.historyShowDeleted = false;
        document.getElementById('history-search').value = '';
        state.historyFilter = options.filter || 'all';
      }
      if (options.review && window.meaCanReview?.()) {
        applyHistoryProjects({projects:[],admin:true});
        document.getElementById('history-project-select').value = '__ALL__';
        setHistoryTab('project', true);
      } else {
        setHistoryTab(options.back ? state.historyTab : 'personal', true);
      }
      window.meaRenderCheckoutResult?.();
    }
    if (view === 'cart') renderCart();
    if (view === 'checkout') renderCheckout();
    if (view === 'catalog') { loadInventory(); sizeCategories(); }
    document.dispatchEvent(new CustomEvent('mea:viewchange', { detail: { view } }));
    if (previous !== view || options.back) {
      document.getElementById('workspace')?.focus({preventScroll:true});
      window.scrollTo?.({top:options.scroll || 0,behavior:'instant'});
    }
  }

  function setHistoryTab(tab, keepFilters = false) {
    state.historyTab = state.lastId?.accountKind === 'GUEST' ? 'personal' : tab;
    if (!keepFilters) {
      state.historyFilter = 'all';
      state.historyShowDeleted = false;
      document.getElementById('history-search').value = '';
    }
    document.getElementById('history-scope').hidden = state.lastId?.accountKind === 'GUEST';
    document.getElementById('history-deleted-toggle').hidden = state.lastId?.accountKind === 'GUEST';
    document.querySelectorAll('[data-history-tab]').forEach(button =>
      button.setAttribute('aria-pressed',String(button.dataset.historyTab === state.historyTab)));
    document.getElementById('history-project-select').hidden = state.historyTab !== 'project';
    renderHistory();
  }

  // ── History data: fetched from the Inventory Apps Script (action=history),
  // cached locally so History still shows the last-known data offline,
  // exactly like the Catalog's inventory cache.
  function historyProjectKey(v) { return String(v || '').trim().replace(/\s+/g, ' ').toLowerCase(); }
  // The fingerprint partitions local snapshots; server authorization is still required.
  // Raw access codes and Google tokens never appear in cache keys or snapshots.
  function readSource() { return JSON.stringify([getInventoryScriptUrl(), getInventoryToken()]); }
  function readSourceScope() {
    let a = 2166136261, b = 5381;
    for (const char of readSource()) { a = Math.imul(a ^ char.charCodeAt(0), 16777619); b = Math.imul(b, 33) ^ char.charCodeAt(0); }
    return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
  }
  let readRevisionFallback = '';
  function readDataRevision() { try { return readRevisionFallback || localStorage.getItem('mea_read_revision') || ''; } catch (_) { return readRevisionFallback; } }
  let readGeneration = 0;
  function readSnapshot(key, field) {
    try {
      const data = JSON.parse(localStorage.getItem(key));
      return data && data.revision === readDataRevision() && Number.isFinite(data.syncedAt) &&
        Array.isArray(data[field]) && data[field].every(row => row && typeof row === 'object' &&
          (field !== 'items' || typeof row.id === 'string' && typeof row.title === 'string')) ? data : null;
    } catch (_) { return null; }
  }
  function writeSnapshot(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {} }
  function invalidateReadData() {
    readGeneration++;
    readRevisionFallback = crypto.randomUUID();
    try { localStorage.setItem('mea_read_revision', readRevisionFallback); readRevisionFallback = ''; } catch (_) {}
    if (inventoryRead) inventoryRead = {...inventoryRead, revision: readDataRevision(), syncedAt: 0, promise: null};
    historyFresh.clear();
    historyFlights.clear();
    historyLoadToken++;
  }
  let historyAccountGeneration = 0;
  const historyFlights = new Map(), historyFresh = new Map();
  function resetHistorySession() {
    historyAccountGeneration++;
    historyLoadToken++;
    historyFlights.clear(); historyFresh.clear();
  }
  function historyContext(tab = state.historyTab, project = document.getElementById('history-project-select')?.value || '') {
    const owner = (state.lastId?.googleUid ? 'google:' + state.lastId.googleUid : 'id:' + (state.lastId?.idNumber || 'anonymous')) + (state.lastId?.verified ? ':verified' : ':id-only');
    return {tab, project: tab === 'project' ? project : '', owner, source: readSource(), revision: readDataRevision(),
      generation: readGeneration, epoch: historyAccountGeneration,
      key: 'mea_history_cache_v4:' + owner + ':' + tab + ':' + (tab === 'project' ? historyProjectKey(project) : '') + ':' + readSourceScope()};
  }
  function historyCacheKey() { return historyContext().key; }
  function historyContextValid(context) {
    return context.epoch === historyAccountGeneration && context.generation === readGeneration &&
      context.source === readSource() && context.revision === readDataRevision();
  }

  function getCachedHistory(context = historyContext()) {
    if (!state.lastId || window.meaHistoryReady?.() === false) return null;
    const memory = historyFresh.get(context.key);
    return memory?.revision === context.revision ? memory : readSnapshot(context.key, 'records');
  }

  function setCachedHistory(records, context, response) {
    const snapshot = {records, projects: response.projects, admin: response.admin, syncedAt: Date.now(), revision: context.revision};
    writeSnapshot(context.key, snapshot);
    historyFresh.set(context.key, snapshot);
    return snapshot;
  }

  function fetchHistoryRecords(options = {}, context = historyContext()) {
    const url = getInventoryScriptUrl();
    if (!url || !state.lastId || window.meaHistoryReady?.() === false) return Promise.resolve({records: [], error: !url ? 'No Inventory Script URL configured yet.' : (window.meaSchoolConnectionMessage?.() || 'Reconnect your school account to refresh your history.')});
    const memory = historyFresh.get(context.key);
    const cache = memory?.revision === context.revision ? memory : getCachedHistory(context);
    if (!navigator.onLine) return Promise.resolve({...cache, records: cache?.records || [], offline: true});
    const flightKey = JSON.stringify([context.key, context.epoch, context.revision, context.generation]);
    if (historyFlights.has(flightKey)) return historyFlights.get(flightKey);
    if (!options.force && cache && historyFresh.has(context.key) && Date.now() - cache.syncedAt < 15000) return Promise.resolve({...cache, offline: false});
    const promise = Promise.resolve().then(async () => {
      try {
        if (!historyContextValid(context)) return {records: [], discarded: true};
        const json = await window.meaHistoryRequest(context.tab, context.project);
        if (!historyContextValid(context)) return {records: [], discarded: true};
        if (!json?.ok || !Array.isArray(json.records) || !json.records.every(row => row && typeof row === 'object')) throw new Error(json?.error || 'Unexpected response');
        return {...setCachedHistory(json.records, context, json), offline: false};
      } catch (err) {
        if (!historyContextValid(context)) return {records: [], discarded: true};
        historyFresh.delete(context.key);
        const offline = !err.code && (err instanceof TypeError || ['TypeError','TimeoutError','AbortError'].includes(err.name) || !navigator.onLine);
        if (!offline) { try { localStorage.removeItem(context.key); } catch (_) {} }
        return {...(offline ? cache : {}), records: offline ? cache?.records || [] : [], offline, error: err.message};
      } finally { if (historyFlights.get(flightKey) === promise) historyFlights.delete(flightKey); }
    });
    historyFlights.set(flightKey, promise);
    return promise;
  }

  async function prefetchHistory(options = {}) {
    if (!state.lastId || !navigator.onLine || window.meaHistoryReady?.() === false) return Promise.resolve();
    const context = historyContext('personal', '');
    const result = await fetchHistoryRecords(options, context);
    if (state.view === 'home' && historyContextValid(context)) renderHomeSummary(result);
    const selected = document.getElementById('history-project-select')?.value;
    if (historyContextValid(context) && selected && Array.isArray(result.projects) &&
        result.projects.some(project => historyProjectKey(project) === historyProjectKey(selected))) {
      await fetchHistoryRecords({}, historyContext('project', selected));
    }
    return result;
  }
  function scheduleHistoryPrefetch() {
    const epoch = historyAccountGeneration;
    setTimeout(() => { if (epoch === historyAccountGeneration && state.view === 'home') prefetchHistory(); }, 150);
  }
  function applyHistoryProjects(data) {
    if (!Array.isArray(data.projects)) return;
    const select = document.getElementById('history-project-select'), chosen = select.value, seen = new Set();
    const labels = data.projects.filter(label => { const key = historyProjectKey(label); if (!key || seen.has(key)) return false; seen.add(key); return true; });
    if (data.admin) labels.unshift('__ALL__');
    select.innerHTML = '<option value="">Choose project or department</option>' + labels.map(label => `<option value="${escapeHtml(label)}">${label === '__ALL__' ? 'All records (Admin)' : escapeHtml(label)}</option>`).join('');
    select.value = labels.find(label => historyProjectKey(label) === historyProjectKey(chosen)) || '';
  }

  // The catalog uses Special Inventory column E for the verifying department.
  // Never present the generic catalog category as the name of a reviewer.
  function approvalDepartment(item) {
    const category = String(item?.category || '').trim();
    return category && category !== 'Miscellaneous' ? category : 'SUS';
  }
  function specialVerificationLabel(itemId, status) {
    const item = state.inventory.find(item => item.id === itemId && item.requiresManualVerification);
    const department = item ? approvalDepartment(item) : '';
    return status === 'VERIFIED' ? (department ? `Verified by ${department}` : 'Verified')
      : status === 'DECLINED' ? (department ? `Declined by ${department}` : 'Declined')
      : (department ? `Awaiting ${department} verification` : 'Awaiting verification');
  }
  function historyGroups(records) {
    return {
      pending:records.filter(r => r.caseType === 'BORROWING' && !r.resolved),
      resolved:records.filter(r => r.requestOnly ? r.resolved : r.caseType !== 'BORROWING' || r.resolved),
      special:records.filter(r => r.requestOnly && r.requestStatus === 'PENDING')
    };
  }

  function historyRowHtml(rec) {
    const date = rec.time ? new Date(rec.time) : null;
    const when = date && Number.isFinite(date.valueOf()) ? date.toLocaleDateString(undefined,
      { month:'short', day:'numeric', ...(date.getFullYear()!==new Date().getFullYear()?{year:'numeric'}:{}) }) : '';
    const borrowed = rec.caseType === 'BORROWING';
    const caseLabel = rec.requestOnly ? (borrowed && rec.resolved ? 'Returned' : specialVerificationLabel(rec.itemId, rec.requestStatus)) :
      rec.deleted ? 'Deleted' : rec.caseType === 'CONSUMING' ? 'Consumed' :
      rec.resolved ? 'Returned' : Number(rec.returnedQty) > 0 ? 'Partially returned' : 'Borrowed';
    const canReturn = !rec.deleted && borrowed && !rec.resolved && rec.recordId && rec.returnable !== false &&
      (rec.canReturn === true || rec.canReturn === undefined && String(rec.idNum) === String(state.lastId?.idNumber));
    const meta = [rec.reference, state.historyTab === 'project' && (rec.name || rec.idNum),
      rec.accountKind === 'GUEST' && 'Guest', rec.project, rec.committee].filter(Boolean).map(escapeHtml).join(' · ');
    const borrowedQty = Number(rec.borrowedQty ?? rec.qty) || 0;
    const returned = Number(rec.returnedQty) || 0;
    const attrs = rec.requestOnly ? 'data-verification-item="' + escapeHtml(rec.itemId || '') +
      '" data-verification-status="' + escapeHtml(rec.requestStatus || 'PENDING') +
      '" data-verification-returned="' + String(!!(borrowed && rec.resolved)) + '"' : '';
    const id = escapeHtml(rec.recordId);
    const target = escapeHtml([rec.item,rec.reference].filter(Boolean).join(' · '));
    const tone = rec.deleted || rec.requestStatus === 'DECLINED' ? 'declined' : rec.resolved ? 'resolved' :
      rec.requestStatus === 'PENDING' ? 'waiting' : 'pending';
    const actions = [
      rec.canEdit && !rec.requestOnly && !rec.deleted && '<button type="button" class="btn-secondary" aria-label="Edit '+target+'" data-record-action="edit" data-record-id="'+id+'">Edit</button>',
      rec.canDelete && !rec.requestOnly && '<button type="button" class="btn-secondary" aria-label="'+(rec.deleted?'Restore ':'Delete ')+target+'" data-record-action="'+(rec.deleted?'restore':'delete')+'" data-record-id="'+id+'">'+(rec.deleted?'Restore':'Delete')+'</button>',
      canReturn && '<button type="button" class="btn-secondary history-return" aria-label="Return items · '+target+'" data-return-id="'+id+'">Return items</button>',
      rec.canReview && rec.requestOnly && '<button type="button" class="btn-secondary review-request" aria-label="Review request · '+target+'" data-special-review="'+id+'">Review request</button>'
    ].filter(Boolean).join('');
    return `<article class="history-item" data-record="${id}">
      <div class="history-item-main">
        <h3>${escapeHtml(rec.item)}${rec.qty ? ' <span>× ' + escapeHtml(rec.qty) + '</span>' : ''}</h3>
        <div class="history-item-meta">${meta}</div>
      </div>
      <div class="history-state">
        <span ${attrs} class="history-item-case ${tone}">${escapeHtml(caseLabel)}</span>
        <span class="history-item-date">${when}</span>
      </div>
      ${borrowed && !rec.resolved ? `<div class="loan-balance">
        <progress value="${returned}" max="${borrowedQty || 1}" aria-label="Units returned"></progress>
        <span>Returned ${returned} of ${borrowedQty} · <strong>${MeaCart.outstanding(rec)} still out</strong></span>
      </div>` : ''}
      ${rec.requestOnly && (rec.reason || rec.reviewNote) ? `<div class="history-request-notes">
        ${rec.reason ? '<p><strong>Reason</strong> '+escapeHtml(rec.reason)+'</p>' : ''}
        ${rec.reviewNote ? '<p><strong>Review notes</strong> '+escapeHtml(rec.reviewNote)+'</p>' : ''}
      </div>` : ''}
      ${actions ? '<div class="history-record-actions" role="group" aria-label="'+escapeHtml(rec.item)+' actions">'+actions+'</div>' : ''}
    </article>`;
  }

  // Filter already-authorized rows locally. Keystrokes never trigger a Sheets read.
  function filterHistory() {
    if (document.getElementById('history-filters').hidden) return;
    const q = document.getElementById('history-search').value.trim().toLowerCase();
    const filter = state.historyFilter || 'all';
    let count = 0;
    document.querySelectorAll('[data-history-filter]').forEach(button => {
      button.setAttribute('aria-pressed',String(button.dataset.historyFilter===filter));
    });
    for (const group of ['special','pending','resolved']) {
      const section = document.getElementById('history-'+group);
      const rows = [...section.querySelectorAll('[data-record]')];
      const included = filter === 'all' || filter === group;
      let matches = 0;
      for (const row of rows) {
        row.hidden = !!q && !row.textContent.toLowerCase().includes(q);
        if (!row.hidden) matches++;
      }
      section.hidden = !included || !matches;
      if (included) count += matches;
    }
    const noMatch = document.getElementById('history-no-match');
    const searching = q || filter !== 'all';
    noMatch.hidden = count > 0 || !searching;
    if (!noMatch.hidden) {
      const empty = {pending:'Nothing left to return',special:'No requests awaiting approval',resolved:'No resolved requests yet'};
      document.getElementById('history-no-match-title').textContent = q ? 'No matching requests' : empty[filter] || 'No matching requests';
      document.getElementById('history-clear').textContent = q ? 'Clear search and filters' : 'Show all requests';
    }
    const status = document.getElementById('history-search-status');
    status.textContent = count + (count===1 ? ' request' : ' requests');
    if (!count && !searching) {
      const section = document.getElementById('history-pending');
      section.hidden = false;
      const pending = document.getElementById('history-pending-list');
      if (!pending.querySelector('[data-record]') && !pending.querySelector('.history-empty')) {
        pending.innerHTML += '<div class="history-empty">No requests here yet.</div>';
      }
    }
  }

  function historyMessage(message, alert = false) {
    window.meaHistoryRecords = [];
    document.getElementById('history-search-status').textContent = '';
    document.getElementById('history-filters').hidden = true;
    document.getElementById('history-special').hidden = true;
    document.getElementById('history-resolved').hidden = true;
    document.getElementById('history-pending').hidden = false;
    document.getElementById('pending-heading').hidden = true;
    document.getElementById('history-special-list').replaceChildren();
    document.getElementById('history-total-list').replaceChildren();
    document.getElementById('history-pending-list').innerHTML = '<div class="history-empty" role="'+(alert?'alert':'status')+'">'+escapeHtml(message)+'</div>';
    document.getElementById('history-no-match').hidden = true;
  }

  let historyLoadToken = 0;
  async function renderHistory(options = {}) {
    const pendingList = document.getElementById('history-pending-list');
    const totalList = document.getElementById('history-total-list');
    if (!pendingList || !totalList) return;

    document.getElementById('history-deleted-toggle')?.setAttribute('aria-pressed',String(!!state.historyShowDeleted));
    document.getElementById('history-deleted-note').hidden = !state.historyShowDeleted;
    const myToken = ++historyLoadToken; // avoids a slow older fetch overwriting a newer render
    const context = historyContext(), cache = getCachedHistory(context);
    if (cache) paintHistory({...cache, saved: true, offline: !navigator.onLine});
    else {
      document.getElementById('history-special-list').replaceChildren();
      document.getElementById('history-filters').hidden = true;
      document.getElementById('history-sync').hidden = true;
      document.getElementById('history-pending').hidden = false;
      document.getElementById('pending-heading').hidden = true;
      document.getElementById('history-no-match').hidden = true;
      document.getElementById('history-special').hidden = true;
      document.getElementById('history-resolved').hidden = true;
      const skeletonRow = '<div class="history-item skeleton-row skeleton" style="height:52px;"></div>';
      pendingList.innerHTML = skeletonRow.repeat(2);
      totalList.innerHTML = skeletonRow.repeat(3);
      window.meaHistoryRecords = [];
    }
    const data = await fetchHistoryRecords(options, context);
    if (myToken !== historyLoadToken || !historyContextValid(context) || context.key !== historyCacheKey() || data.discarded) return;
    paintHistory(data);
  }

  function paintHistory({records, projects, admin, offline, error, syncedAt, saved}) {
    applyHistoryProjects({projects, admin});
    const sync = document.getElementById('history-sync');
    sync.hidden = true;
    if (error && !offline) return historyMessage(error, true);
    if (offline && !syncedAt && !records.length) return historyMessage('You’re offline. Reconnect to load your requests.');
    let scoped;
    if (state.historyTab === 'personal') {
      scoped = records.filter(r => String(r.idNum).trim() === String(state.lastId?.idNumber || '').trim());
    } else {
      const chosen = document.getElementById('history-project-select').value;
      if (!chosen) return historyMessage(!admin && Array.isArray(projects) && !projects.length ?
        'This account has no assigned projects.' : 'Choose a project or department to see its requests.');
      scoped = chosen==='__ALL__' ? records : records.filter(r => historyProjectKey(r.project) === historyProjectKey(chosen));
    }
    window.meaHistoryRecords = records;
    scoped = scoped.filter(r=>!!r.deleted===!!state.historyShowDeleted);
    const updated = syncedAt ? new Date(syncedAt).toLocaleString() : '';
    const note = offline ? (error ? 'Could not refresh' : 'You’re offline')+' · Saved copy '+updated :
      saved ? 'Saved copy · '+updated+' · Updating…' : '';
    sync.textContent = note;
    sync.hidden = !note;
    if (!scoped.length) return historyMessage(state.historyShowDeleted ? 'No deleted requests.' : 'No requests here yet.');
    const groups = historyGroups(scoped);
    const pendingList = document.getElementById('history-pending-list');
    document.getElementById('history-filters').hidden = false;
    document.getElementById('pending-heading').hidden = false;
    document.getElementById('history-special-list').innerHTML = groups.special.map(historyRowHtml).join('');
    pendingList.innerHTML = (offline ? '<p class="history-offline-note">Returns made offline will wait for a connection.</p>' : '') + groups.pending.map(historyRowHtml).join('');
    document.getElementById('history-total-list').innerHTML = groups.resolved.map(historyRowHtml).join('');
    filterHistory();
  }

  /* ---------------- Home (page 1 layout) ---------------- */

  const TRACKER_CFG_KEY = 'mea_cfg2';           // same localStorage key the ID Tracker reads
  const INVENTORY_URL_KEY = 'mea_inventory_url'; // separate key — different spreadsheet, different script

  // Default Apps Script URLs — pre-fill the Setup panel and unlock the app
  // automatically on first load. Still fully editable at any time.
  const DEFAULT_TRACKER_URL = 'https://script.google.com/macros/s/AKfycbzWJgA5ZJBER5Tmcc-F-lE4XnuFvqXigvUly-TffEpqS7djIxdo5kHuvCvS9sJm3R8o/exec';
  const DEFAULT_INVENTORY_URL = 'https://script.google.com/macros/s/AKfycbw7gPEvtVG_kciag2BSrGEymUL7wTWtGZS8yemKKRTAVv922PyxaArmLOxsUGWyBD-9Ng/exec';

  function getTrackerScriptUrl() {
    try {
      const raw = localStorage.getItem(TRACKER_CFG_KEY);
      if (!raw) return '';
      const parsed = JSON.parse(raw);
      return (parsed && parsed.url) ? parsed.url.trim() : '';
    } catch(e) { return ''; }
  }

  function saveTrackerScriptUrl(url) {
    let cfg = {};
    try {
      const raw = localStorage.getItem(TRACKER_CFG_KEY);
      if (raw) cfg = JSON.parse(raw) || {};
    } catch(e) {}
    cfg.url = url;
    if (!cfg.cols) cfg.cols = { INVENTORY: 'A', 'W/Proj': 'A', DEPLOYED: 'A' };
    if (!cfg.cooldown) cfg.cooldown = 3;
    localStorage.setItem(TRACKER_CFG_KEY, JSON.stringify(cfg));
  }

  function getInventoryScriptUrl() {
    try {
      return (localStorage.getItem(INVENTORY_URL_KEY) || '').trim();
    } catch(e) { return ''; }
  }

  function saveInventoryScriptUrl(url) {
    localStorage.setItem(INVENTORY_URL_KEY, url);
  }

  const INVENTORY_TOKEN_KEY = 'mea_inventory_token';

  function getInventoryToken() {
    try { return (localStorage.getItem(INVENTORY_TOKEN_KEY) || '').trim(); } catch(e) { return ''; }
  }

  function saveInventoryToken(token) {
    try { localStorage.setItem(INVENTORY_TOKEN_KEY, token || ''); } catch(e) {}
  }

  // Seeds both URLs with their defaults the very first time the app runs on
  // a device, without ever overwriting a URL the person has already saved
  // (their own edits — including clearing it back to blank — always win).
  function seedDefaultScriptUrls() {
    if (localStorage.getItem(TRACKER_CFG_KEY) === null) {
      saveTrackerScriptUrl(DEFAULT_TRACKER_URL);
    }
    if (localStorage.getItem(INVENTORY_URL_KEY) === null) {
      saveInventoryScriptUrl(DEFAULT_INVENTORY_URL);
    }
  }

  /* ---------------- Login ---------------- */

  function bindLogin() {
    const input = document.getElementById('login-id-input');
    const btn = document.getElementById('login-enter-btn');
    const err = document.getElementById('login-error');

    async function attemptLogin() {
      if (btn.disabled) return;
      const idValue = input.value.trim();
      err.textContent = '';

      if (!/^\d{6}$/.test(idValue)) { input.setAttribute('aria-invalid','true'); input.focus(); }
      if (!idValue) {
        err.textContent = 'Enter your ID number.';
        return;
      }
      if (!/^\d{6}$/.test(idValue)) {
        err.textContent = 'Enter a valid 6-digit ID number.';
        return;
      }

      document.getElementById('google-login').disabled = true;
      btn.disabled = true;
      btn.textContent = 'Checking member ID…';

      const result = await fetchIdLookup(idValue);

      btn.disabled = false;
      document.getElementById('google-login').disabled = false;
      btn.textContent = 'Continue with member ID';

      if (result.status === 'NOT_CONFIGURED') {
        err.textContent = 'ID Tracker isn\'t set up yet — contact an admin.';
        return;
      }
      if (result.status === 'NETWORK_ERROR') {
        err.textContent = 'Could not reach the server. Check your connection.';
        return;
      }
      if (result.status === 'ERROR') {
        err.textContent = 'Something went wrong. Please try again.';
        return;
      }
      if (!result.found) {
        err.textContent = 'ID number not recognized. Check all six digits and try again.';
        input.setAttribute('aria-invalid','true');
        input.focus();
        input.select?.();
        return;
      }

      state.lastId = result;
      saveLogin(result);
      window.meaSwitchAccount?.();
      renderIdentity();
      input.value = '';
      showView(window.location.hash === '#inventory' ? 'catalog' : 'home');
    }

    input.addEventListener('input', () => { err.textContent=''; input.removeAttribute('aria-invalid'); });
    btn.addEventListener('click', attemptLogin);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') attemptLogin();
    });
  }

  /* ---------------- Home (page 1 layout) ---------------- */

  function bindHome() {
    document.getElementById('home-nav-review').onclick = () => {
      if (!window.meaCanReview?.()) return;
      showView('history', {filter:'special', review:true});
    };
    document.getElementById('home-nav-inventory').addEventListener('click', () => {
      showView('catalog');
    });

    document.getElementById('home-nav-history').addEventListener('click', () => {
      showView('history');
    });

    const historyProjectSelect = document.getElementById('history-project-select');
    if (historyProjectSelect) {
      historyProjectSelect.addEventListener('change', () => renderHistory());
    }

    document.getElementById('home-nav-idtracker').addEventListener('click', () => {
      if (!getTrackerScriptUrl()) {
        showToast('ID Tracker isn\'t set up yet — contact an admin', true);
        return;
      }
      if (!canOpenTracker(state.lastId)) {
        showToast('You don\'t have permission to open ID Tracker', true);
        return;
      }
      // The tracker stays in its original, self-contained document so its
      // NFC, settings, saved IDs, and Google Sheets behavior are untouched.
      window.location.href = 'id-tracker.html?id=' + encodeURIComponent(state.lastId.idNumber);
    });

    document.getElementById('home-nav-dashboard').addEventListener('click', () => {
      if (!canOpenDashboard(state.lastId)) {
        showToast('You don\'t have permission to open SUS Dashboard', true);
        return;
      }
      showView('dashboard');
    });

    const logoBtn = document.getElementById('logo-home-btn');
    if (logoBtn) logoBtn.addEventListener('click', () => showView('home'));
  }

  /* ---------------- Settings ---------------- */

  function bindSettings() {
    document.getElementById('settings-install-btn').addEventListener('click', () => triggerInstall());

    document.getElementById('settings-save-btn').addEventListener('click', () => {
      const trackerUrl = document.getElementById('settings-script-url').value.trim();
      const trackerToken = document.getElementById('settings-tracker-token').value.trim();
      const inventoryUrl = document.getElementById('settings-inventory-url').value.trim();
      const inventoryToken = document.getElementById('settings-inventory-token').value.trim();
      const status = document.getElementById('settingsStatus');

      if (!trackerUrl && !inventoryUrl) {
        status.textContent = 'Enter at least one Apps Script URL.';
        status.className = 'setup-status error';
        return;
      }
      if (trackerUrl) saveTrackerScriptUrl(trackerUrl);
      saveTrackerToken(trackerToken);
      if (inventoryUrl) saveInventoryScriptUrl(inventoryUrl);
      saveInventoryToken(inventoryToken);

      status.textContent = 'Connections saved on this device.';
      status.className = 'setup-status ok';
      updateHomeCardStates();
      resetHistorySession();
      loadInventory({force: true});
    });

    document.getElementById('logout-link').addEventListener('click', () => changeAccount('logout'));
  }

  // Keep account-specific drafts available when this person returns.
  function performLogout() {
    window.meaBeforeLogout?.();
    historyLoadToken++;
    clearLogin();
    state.lastId = null;
    state.cart = {};
    window.meaSwitchAccount?.();
    hideInstallBanner();
    const loginInput = document.getElementById('login-id-input');
    const loginErr = document.getElementById('login-error');
    if (loginInput) { loginInput.value = ''; loginInput.removeAttribute?.('aria-invalid'); }
    if (loginErr) loginErr.textContent = '';
    showView('login');
  }

  /* ---------------- Inventory / catalog ---------------- */

  function renderCatalogSkeleton() {
    const container = document.getElementById('catalog-container');
    if (!container || state.inventory.length) return; // only show on a genuinely empty first load
    const grid = state.catalogFormat === 'grid';
    container.className = grid ? 'item-grid' : 'item-list';
    const card = grid
      ? '<div class="item-card skeleton-card skeleton"><div class="skeleton-thumb"></div><div class="skeleton-line"></div><div class="skeleton-line w60"></div></div>'
      : '<div class="item-row skeleton-row skeleton"><div class="skeleton-thumb"></div><div class="skeleton-lines"><div class="skeleton-line"></div><div class="skeleton-line w40"></div></div></div>';
    container.innerHTML = card.repeat(grid ? 9 : 5);
  }

  let inventoryRead = null;
  function setInventorySync(text, busy = false) {
    const note = document.getElementById('catalog-sync');
    if (note) note.textContent = text;
    const button = document.getElementById('catalog-refresh');
    if (button) { button.disabled = busy; button.setAttribute('aria-busy', String(busy)); }
  }
  function paintInventory(items) {
    state.inventory = items;
    document.querySelectorAll('[data-verification-item]').forEach(label => { label.textContent = label.dataset.verificationReturned === 'true' ? 'Returned' : specialVerificationLabel(label.dataset.verificationItem, label.dataset.verificationStatus); });
    renderCategoryChips(); renderCatalog();
    if (state.view === 'home') renderHomeSummary();
  }
  function loadInventory(options = {}) {
    const source = readSource(), revision = readDataRevision(), generation = readGeneration;
    if (!inventoryRead || inventoryRead.source !== source || inventoryRead.revision !== revision) {
      const key = 'mea_inventory_cache_v3:' + readSourceScope();
      const cache = readSnapshot(key, 'items');
      inventoryRead = {source, revision, key, cache, syncedAt: 0, promise: null};
      window.__meaInventoryDebugError = null;
      if (cache) paintInventory(cache.items);
      else { state.inventory = []; renderCategoryChips(); renderCatalogSkeleton(); }
    }
    const entry = inventoryRead;
    if (entry.cache) paintInventory(entry.cache.items);
    if (entry.promise) return entry.promise;
    if (!options.force && entry.syncedAt && Date.now() - entry.syncedAt < 30000) return Promise.resolve(entry.cache?.items);
    setInventorySync(entry.cache ? 'Saved copy · Updating…' : 'Loading inventory…', true);
    const current = () => inventoryRead === entry && source === readSource() && revision === readDataRevision() && generation === readGeneration;
    entry.promise = new Promise((resolve, reject) => {
      google.script.run.withSuccessHandler(resolve).withFailureHandler(reject).getInventory();
    }).then(items => {
      if (!current()) return;
      if (!Array.isArray(items) || !items.every(item => item && typeof item.id === 'string' && typeof item.title === 'string')) throw new Error('The inventory response was invalid.');
      entry.syncedAt = Date.now();
      entry.cache = {items, syncedAt: entry.syncedAt, revision};
      writeSnapshot(entry.key, entry.cache);
      window.__meaInventoryDebugError = null;
      paintInventory(items); window.meaReconcileCart?.();
      setInventorySync('Updated ' + new Date(entry.syncedAt).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}));
      return items;
    }).catch(error => {
      if (!current()) return;
      entry.syncedAt = 0;
      window.__meaInventoryDebugError = error.message || 'Could not refresh inventory.';
      if (entry.cache) paintInventory(entry.cache.items);
      else { state.inventory = []; renderCatalog(); }
      setInventorySync(entry.cache ? 'Showing saved copy · ' + new Date(entry.cache.syncedAt).toLocaleString() : 'Could not load inventory · Try Refresh');
    }).finally(() => { if (current()) { entry.promise = null; const button = document.getElementById('catalog-refresh'); if (button) { button.disabled = false; button.setAttribute('aria-busy', 'false'); } } });
    return entry.promise;
  }

  function refreshActiveReadData() {
    if (document.hidden || !navigator.onLine) return;
    if (state.view === 'home') scheduleHistoryPrefetch();
    if (state.view === 'catalog' || state.view === 'cart') loadInventory();
    if (state.view === 'history') renderHistory();
  }
  function refreshAfterMutation() {
    invalidateReadData();
    refreshActiveReadData();
  }
  window.addEventListener('online', refreshActiveReadData);
  document.addEventListener('visibilitychange', refreshActiveReadData);

  // Category chips let people jump straight to a section of the catalog
  // instead of scrolling or guessing a search term — built from whatever
  // categories actually exist in the sheet right now, so it never goes
  // stale relative to the data.
  function sizeCategories() {
    const row = document.getElementById('category-chip-row');
    const button = document.getElementById('all-categories');
    if (!row?.clientWidth || row.classList.contains('expanded')) return;
    button.hidden = row.scrollWidth <= (row.parentElement?.clientWidth || row.clientWidth) + 1;
    markCategoryEnd(row);
  }
  function markCategoryEnd(row) {
    row.classList.toggle('more-ahead',row.scrollLeft + row.clientWidth + 1 < row.scrollWidth);
  }
  function setCategoriesExpanded(expanded) {
    const row = document.getElementById('category-chip-row');
    const button = document.getElementById('all-categories');
    row.classList.toggle('expanded',expanded);
    button.setAttribute('aria-expanded',String(expanded));
    button.setAttribute('aria-label',expanded ? 'Show fewer categories' : 'Show all categories');
    if (!expanded) {
      sizeCategories();
      row.querySelector('.active')?.scrollIntoView?.({block:'nearest',inline:'nearest'});
    }
  }
  function renderCategoryChips() {
    const row = document.getElementById('category-chip-row');
    if (!row) return;
    const categories = Array.from(new Set(
      state.inventory.map(i => (i.category || '').trim()).filter(Boolean)
    )).sort((a, b) => a.localeCompare(b));

    if (!categories.length) { row.innerHTML = ''; document.getElementById('all-categories').hidden = true; return; }
    if (!categories.includes(state.catalogCategory)) state.catalogCategory = 'all';

    const chip = (value, label) => {
      const active = state.catalogCategory === value;
      return `<button type="button" class="category-chip${active ? ' active' : ''}" aria-pressed="${active}" data-category="${escapeHtml(value)}">${escapeHtml(label)}</button>`;
    };
    row.innerHTML = chip('all','All supplies') + categories.map(c => chip(c,c)).join('');
    sizeCategories();
    row.querySelectorAll('.category-chip').forEach(btn => {
      btn.onclick = () => {
        state.catalogCategory = btn.dataset.category;
        row.querySelectorAll('.category-chip').forEach(b => {
          b.classList.toggle('active',b===btn);
          b.setAttribute('aria-pressed', String(b===btn));
        });
        setCategoriesExpanded(false);
        renderCatalog();
      };
    });
  }

  function loadProjectOptions() {
    google.script.run
      .withSuccessHandler(options => {
        // Keep required client-side options available even when an older
        // Apps Script deployment returns its own, incomplete list.
        const liveOptions = Array.isArray(options) ? options : [];
        state.projectOptions = Array.from(new Set([...liveOptions, 'COMEALEC']));
        const select = document.getElementById('project-select');
        select.innerHTML = state.projectOptions
          .map(opt => `<option value="${escapeHtml(opt)}">${escapeHtml(opt)}</option>`)
          .join('');
        window.meaRestoreFields?.();

        // History gets its own authorized list from the history response.
      })
      .withFailureHandler(() => {})
      .getProjectOptions();
  }

  function bindCatalogToggle() {
    document.getElementById('all-categories').onclick = event => setCategoriesExpanded(event.currentTarget.getAttribute('aria-expanded')!=='true');
    const categories = document.getElementById('category-chip-row');
    categories.addEventListener('scroll',() => markCategoryEnd(categories),{passive:true});
    categories.addEventListener('focusin',event => {
      if (!categories.classList.contains('expanded') && event.target.matches(':focus-visible')) {
        event.target.scrollIntoView({block:'nearest',inline:'center'});
      }
    });
    window.addEventListener('resize',sizeCategories);
    document.fonts?.ready.then(sizeCategories);
    document.getElementById('format-grid-btn').addEventListener('click', () => setCatalogFormat('grid'));
    document.getElementById('format-list-btn').addEventListener('click', () => setCatalogFormat('list'));

    const searchInput = document.getElementById('catalog-search');
    const clearBtn = document.getElementById('catalog-search-clear');
    try { if (localStorage.getItem('mea_catalog_display')==='list') setCatalogFormat('list'); } catch (_) {}
    searchInput.addEventListener('input', (e) => {
      state.catalogSearch = e.target.value;
      clearBtn.style.display = e.target.value ? 'flex' : 'none';
      renderCatalog();
    });
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      state.catalogSearch = '';
      clearBtn.style.display = 'none';
      renderCatalog();
      searchInput.focus();
    });

    document.getElementById('catalog-sort').addEventListener('change', (e) => {
      state.catalogSort = e.target.value;
      renderCatalog();
    });
  }

  function setCatalogFormat(format) {
    state.catalogFormat = format;
    try { localStorage.setItem('mea_catalog_display',format); } catch (_) {}
    for(const name of ['grid','list']) document.getElementById('format-'+name+'-btn').setAttribute('aria-pressed',String(name===format));
    document.getElementById('format-grid-btn').classList.toggle('active', format === 'grid');
    document.getElementById('format-list-btn').classList.toggle('active', format === 'list');
    if (inventoryRead || state.inventory.length) renderCatalog();
  }

  // Returns state.inventory filtered by the search box (matches title,
  // category, location, or notes) and sorted per the sort dropdown —
  // Category uses the sheet's own Category column, per request.
  function getVisibleInventory() {
    const q = state.catalogSearch.trim().toLowerCase();
    let items = state.inventory;

    if (state.catalogCategory && state.catalogCategory !== 'all') {
      items = items.filter(item => (item.category || '').trim() === state.catalogCategory);
    }

    if (q) {
      items = items.filter(item => {
        const haystack = [item.title, item.itemCode, item.category, item.location, item.notes]
          .filter(Boolean).join(' ').toLowerCase();
        return haystack.includes(q);
      });
    }

    const sorted = items.slice();
    if (state.catalogSort === 'name') {
      sorted.sort((a, b) => a.title.localeCompare(b.title));
    } else if (state.catalogSort === 'category') {
      sorted.sort((a, b) => (a.category || '').localeCompare(b.category || '') || a.title.localeCompare(b.title));
    } else if (state.catalogSort === 'location') {
      sorted.sort((a, b) => (a.location || '').localeCompare(b.location || '') || a.title.localeCompare(b.title));
    }
    return sorted;
  }

  // Icons are wayfinding aids only. Fulfilment rules always come from the catalog.
  const SUPPLY_MARKS = [
    [/marker|pen\b|pencil|highlighter/i,'pen','mint'],
    [/tape|glue|adhesive/i,'tape','honey'],
    [/walkie|radio/i,'radio','iris'],
    [/scissors|cutter/i,'scissors','coral'],
    [/cord|usb|adapter|cable|charger|plug/i,'plug','blue'],
    [/speaker|microphone/i,'speaker','iris'],
    [/clip|stapler|pins\b/i,'clip','blue'],
    [/\bids?\b|lanyard|badge/i,'id','mint'],
    [/paper|notes?|sheet/i,'paper','honey'],
    [/folder|envelope/i,'folder','honey'],
    [/tag|sign|ticket/i,'tag','coral']
  ];
  function supplySymbol(item) {
    const [,icon,tint] = SUPPLY_MARKS.find(([expression]) => expression.test(item.title)) || [null,'box','mint'];
    return '<span class="supply-symbol '+tint+'">'+uiIcon(icon)+'</span>';
  }

  function recordedQuantity(item) {
    const raw = item.qtyDisplay ?? item.qtyAvailable;
    const special = MeaCart.requiresManualVerification(item);
    if (special && /^\d+$/.test(raw)) return raw+' recorded';
    return MeaCart.availability(raw, special).text;
  }
  function catalogItem(item) {
    const special = MeaCart.requiresManualVerification(item);
    const inCart = cartQty(item.id);
    const grid = state.catalogFormat === 'grid';
    const count = recordedQuantity(item);
    return `<button type="button" class="${grid?'item-card':'item-row'}${inCart?' selected':''}" data-supply-id="${escapeHtml(item.id)}" aria-haspopup="dialog">
      ${supplySymbol(item)}
      <span class="item-info">
        <strong class="item-title">${escapeHtml(item.title)}</strong>
        <span class="item-location">${uiIcon('pin')}${escapeHtml(item.location || 'Location unassigned')}</span>
      </span>
      <span class="item-qty${item.qtyAvailable===0?' quantity-check':''}">${escapeHtml(count)}</span>
      <span class="item-meta-row">${special ? '<span class="item-badge-approval">'+escapeHtml(approvalDepartment(item))+' approval required</span><span>Borrow only</span>' : 'Borrow or consume'}</span>
      <span class="item-affordance">${inCart ? '<span class="in-cart-badge">'+inCart+' in cart</span>' : uiIcon('plus')}</span>
    </button>`;
  }

  function renderCatalog() {
    const container = document.getElementById('catalog-container');
    const searchInput = document.getElementById('catalog-search');
    const clearBtn = document.getElementById('catalog-search-clear');
    if (searchInput && document.activeElement !== searchInput && searchInput.value !== (state.catalogSearch || '')) {
      searchInput.value = state.catalogSearch || '';
    }
    if (clearBtn) {
      clearBtn.style.display = state.catalogSearch ? 'flex' : 'none';
    }
    const debugMsg = window.__meaInventoryDebugError;
    const statusHtml = debugMsg
      ? `<div class="inventory-status-banner inventory-refresh-error" role="status">Could not refresh supplies. ${escapeHtml(debugMsg)}</div>`
      : '';
    const countEl = document.getElementById('catalog-result-count');
    if (!state.inventory.length) {
      if (!debugMsg && window.meaRenderEmptyCatalogGame) {
        container.className = 'item-grid';
        container.innerHTML = statusHtml;
        window.meaRenderEmptyCatalogGame(container);
        if (countEl) countEl.textContent = 'No supplies loaded';
        return;
      }
      container.className = 'item-list';
      container.innerHTML = statusHtml + '<div class="empty-state" role="status"><img class="svg-icon" src="icons/ui/archive-box.svg" alt="">' + (debugMsg ? 'No saved supplies available offline. Reconnect and refresh.' : 'No supplies are listed in the catalog right now.') + '</div>';
      if (countEl) countEl.textContent = debugMsg ? 'Refresh failed — no saved supplies' : 'No supplies available';
      return;
    }

    const visible = getVisibleInventory();
    const filtered = !!state.catalogSearch.trim() || state.catalogCategory !== 'all';

    if (countEl) {
      countEl.textContent = filtered
        ? visible.length + (visible.length === 1 ? ' item found' : ' items found')
        : visible.length + (visible.length === 1 ? ' item' : ' items');
    }

    if (!visible.length) {
      container.className = state.catalogFormat === 'grid' ? 'item-grid' : 'item-list';
      container.innerHTML = statusHtml + `
        <div class="empty-state" role="status" style="grid-column:1/-1;">
          <img class="svg-icon" src="icons/ui/search.svg" alt="">
          <div>No supplies match${state.catalogCategory !== 'all' ? ' "' + escapeHtml(state.catalogCategory) + '"' : ''}${state.catalogSearch.trim() ? ' "' + escapeHtml(state.catalogSearch.trim()) + '"' : ''}.</div>
          <button type="button" class="btn-secondary catalog-inline-btn" style="margin-top:14px;max-width:220px;" onclick="clearCatalogFilters()">Clear filters</button>
        </div>`;
      return;
    }

    const focused = document.activeElement?.dataset?.supplyId;
    container.className = state.catalogFormat === 'grid' ? 'item-grid' : 'item-list';
    container.innerHTML = statusHtml + visible.map(catalogItem).join('');
    if (focused && state.view === 'catalog') {
      [...container.querySelectorAll('[data-supply-id]')].find(button => button.dataset.supplyId===focused)?.focus({preventScroll:true});
    }
  }

  function clearCatalogFilters() {
    state.catalogSearch = '';
    state.catalogCategory = 'all';
    const searchInput = document.getElementById('catalog-search');
    const clearBtn = document.getElementById('catalog-search-clear');
    if (searchInput) searchInput.value = '';
    if (clearBtn) clearBtn.style.display = 'none';
    renderCategoryChips();
    renderCatalog();
    searchInput?.focus();
  }

  /* ---------------- Contacts (shared by the Help view and the Contact modal) ----------------
     Single source of truth so editing the team roster only ever means
     touching one array instead of two identical hand-written HTML blocks. */
  const CONTACTS = [
    { name: 'David Yu',      role: 'SUS Senior Associate', messenger: 'https://fb.com/davidcurtisyu',        telegram: 'https://t.me/davidcurtisyu' },
    { name: 'Kendrick Jin',  role: 'SUS Senior Associate', messenger: 'https://www.fb.com/ken.jin/',          telegram: 'https://t.me/dkrypto' },
    { name: 'Riesha Chan',   role: 'SUS AVP',               messenger: 'https://www.facebook.com/rieeschann', telegram: 'https://t.me/rchchan' },
    { name: 'Hazel Burce',   role: 'VP SUS',                messenger: 'https://www.facebook.com/hazelburce25', telegram: 'https://t.me/hazelburce25' }
  ];

  function contactRowHtml(c) {
    return `
      <div class="contact-row">
        <div class="contact-info">
          <div class="contact-name">${escapeHtml(c.name)}</div>
          <div class="contact-role">${escapeHtml(c.role)}</div>
        </div>
        <div class="contact-btn-group">
          <button class="contact-icon-btn" title="Message ${escapeAttr(c.name)} on Messenger" aria-label="Message ${escapeAttr(c.name)} on Messenger" onclick="window.open('${c.messenger}', '_blank', 'noopener')"><img class="svg-icon" src="icons/ui/messenger.svg" alt=""></button>
          <button class="contact-icon-btn" title="Message ${escapeAttr(c.name)} on Telegram" aria-label="Message ${escapeAttr(c.name)} on Telegram" onclick="window.open('${c.telegram}', '_blank', 'noopener')"><img class="svg-icon" src="icons/ui/telegram.svg" alt=""></button>
        </div>
      </div>`;
  }

  function renderContacts() {
    const html = CONTACTS.map(contactRowHtml).join('');
    const help = document.getElementById('help-contact-list');
    if (help) help.innerHTML = html;
  }

  /* ---------------- PWA installation ---------------- */

  let deferredInstallPrompt = null;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    maybeShowInstallBanner();
  });

  window.addEventListener('appinstalled', () => {
    showToast('MEA App installed!');
    hideInstallBanner();
  });

  async function triggerInstall() {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      if (choice.outcome === 'accepted') hideInstallBanner();
      return;
    }
    window.meaInstallHelp();
  }

  /* ---------------- Install banner ----------------
     Mobile-only prompt encouraging people to add the app to their home
     screen. Android/Chrome gets a real "Install" button wired to the
     captured beforeinstallprompt event; iOS Safari never fires that event
     at all, so it gets instructions instead (Add to Home Screen is a
     manual step there with no programmatic trigger). Dismissing snoozes
     the banner for 14 days rather than hiding it forever, since people
     often dismiss the first time they see anything new. */
  const INSTALL_DISMISS_KEY = 'mea_install_banner_dismissed_at';
  const INSTALL_SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;

  function isStandalonePwa() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }
  function isIOS() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function isMobileViewport() {
    return window.matchMedia('(max-width: 767px)').matches;
  }
  function wasInstallBannerRecentlyDismissed() {
    try {
      const at = parseInt(localStorage.getItem(INSTALL_DISMISS_KEY) || '0', 10);
      return at && (Date.now() - at) < INSTALL_SNOOZE_MS;
    } catch(e) { return false; }
  }

  function maybeShowInstallBanner() {
    if (state.view !== 'settings' || !state.lastId || !isMobileViewport() || isStandalonePwa() || wasInstallBannerRecentlyDismissed()) return;
    const ios = isIOS();
    // Unsupported browsers still get manual installation help. // Android/Chrome with nothing to prompt yet
    const banner = document.getElementById('install-banner');
    if (!banner) return;

    document.getElementById('install-banner-btn').style.display = '';
    document.getElementById('install-banner-btn').textContent = ios || !deferredInstallPrompt ? 'Show steps' : 'Install';
    document.getElementById('install-banner-steps').style.display = ios ? 'flex' : 'none';
    document.getElementById('install-banner-sub').textContent = ios
      ? 'Add it to your home screen for quick, full-screen access.'
      : 'Add it to your home screen for a faster, full-screen experience.';
    banner.classList.add('show');
  }

  function hideInstallBanner() {
    const banner = document.getElementById('install-banner');
    if (banner) banner.classList.remove('show');
  }

  function dismissInstallBanner() {
    try { localStorage.setItem(INSTALL_DISMISS_KEY, String(Date.now())); } catch(e) {}
    hideInstallBanner();
  }

  function bindInstallBanner() {
    const btn = document.getElementById('install-banner-btn');
    const dismiss = document.getElementById('install-banner-dismiss');
    if (btn) btn.addEventListener('click', () => triggerInstall());
    if (dismiss) dismiss.addEventListener('click', dismissInstallBanner);

    // iOS never fires beforeinstallprompt, so it's the only case checked
    // eagerly on load; Android waits for that event (handled above).
    document.addEventListener('mea:viewchange', () => setTimeout(maybeShowInstallBanner, 1200));
  }

  /* ---------------- Toast ---------------- */

  let toastTimer = null;
  function showToast(message, isError) {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.classList.toggle('error', !!isError);
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
  }

  /* ---------------- Utils ---------------- */

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, m => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }
  function escapeAttr(str) {
    return escapeHtml(str);
  }

  function getTrackerToken() {
    try {
      const raw = localStorage.getItem(TRACKER_CFG_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return (parsed && parsed.token) ? String(parsed.token).trim() : '';
    } catch(e) { return ''; }
  }

  function saveTrackerToken(token) {
    let cfg = {};
    try {
      const raw = localStorage.getItem(TRACKER_CFG_KEY);
      if (raw) cfg = JSON.parse(raw) || {};
    } catch(e) {}
    cfg.token = token || '';
    localStorage.setItem(TRACKER_CFG_KEY, JSON.stringify(cfg));
  }
