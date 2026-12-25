/* SUS Dashboard client: sheet-backed data loading, read-only roster views, and activity sync. */
(function () {
  'use strict';

  const Model = window.MEADashboardModel;
  if (!Model) return;

  const DASHBOARD_CACHE_KEY = 'mea_dashboard_cache_v1';
  const ACTIVITY_CACHE_KEY = 'mea_activity_cache_v1';
  const ACTIVITY_POLL_MS = 4000;
  const DASHBOARD_PREVIEW_POLL_MS = 20000;
  const MAX_BACKOFF_MS = 60000;

  const PAGE_SIZE = 25;
  const PROJECT_PAGE_SIZE = 6;
  const $ = id => document.getElementById(id);
  function initialState() {
    return {
      data: null, project: '', filter: 'all',
      activity: [], activityCursor: null, activityTimer: null, lastActivityRefresh: null,
      activityBackoff: ACTIVITY_POLL_MS, activityInFlight: false, dashboardRequestInFlight: false,
      rosterLimit: PAGE_SIZE, activityLimit: PAGE_SIZE, projectLimit: PROJECT_PAGE_SIZE
    };
  }
  const dashboardState = initialState();

  const filters = {
    all: ['All statuses', () => true],
    available: ['Needs deployment', member => window.MEADashboardRules.needsDeployment(member)],
    inventory: ['In inventory', member => member.state === 'INVENTORY'],
    'with-project': ['With project', member => member.state === 'WITH_PROJECT'],
    deployed: ['Deployed', member => member.state === 'DEPLOYED'],
    missing: ['Missing', member => member.state === 'MISSING'],
    printing: ['Needs printing', member => member.state === 'NEEDS_PRINTING'],
    'not-required': ['Not required', member => member.state === 'NOT_REQUIRED'],
    unknown: ['Unknown', member => member.state === 'UNKNOWN'],
    flagged: ['Data issues', member => member.dataIssues.length || member.warnings.length]
  };

  function icon(name) {
    return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function escapeAttr(value) { return escapeHtml(value); }

  function getLogin() {
    try {
      const raw = localStorage.getItem('mea_login_v1');
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function getTrackerConfig() {
    try {
      const raw = localStorage.getItem('mea_cfg2');
      const cfg = raw ? JSON.parse(raw) : {};
      return cfg || {};
    } catch (e) { return {}; }
  }

  function getTrackerUrl() {
    const cfg = getTrackerConfig();
    return String(cfg.url || '').trim();
  }

  function getTrackerToken() {
    const cfg = getTrackerConfig();
    return String(cfg.token || '').trim();
  }

  function actor() {
    const login = getLogin() || {};
    return {
      id: String(login.idNumber || '').trim(),
      name: String(login.name || '').trim(),
      level: String(login.level || '').trim().toUpperCase()
    };
  }

  function canReadDashboard() {
    const login = getLogin();
    if (typeof window.canOpenDashboard === 'function') return window.canOpenDashboard(login);
    return login?.accountKind !== 'GUEST' && ['ADMIN','DASHBOARD'].includes(actor().level);
  }

  let activeContext = '', contextRevision = 0;
  function contextKey() {
    let hash = 2166136261;
    for (const char of JSON.stringify([actor(), getTrackerConfig()])) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    return (hash >>> 0).toString(36);
  }
  function resetContext() {
    activeContext = contextKey();
    contextRevision++;
    clearTimeout(dashboardState.activityTimer);
    Object.assign(dashboardState, initialState());
    for (const id of ['dashboard-summary-cards','dashboard-additional','dashboard-readiness-list','dashboard-roster-list',
      'dashboard-activity-preview','activity-list','dashboard-project-select']) $(id)?.replaceChildren();
    for (const id of ['roster-search','activity-search']) if ($(id)) $(id).value = '';
    for (const id of ['roster-results','activity-results','dashboard-connection-state','activity-connection-state',
      'activity-last-refresh','dashboard-project-count']) if ($(id)) $(id).textContent = '';
    for (const id of ['dashboard-error','activity-error','activity-cached-note','dashboard-preview-note']) showAlert(id, '');
    for (const id of ['dashboard-roster-more','dashboard-projects-more','activity-more']) if ($(id)) $(id).hidden = true;
    setBusy('dashboard',false);
    setBusy('activity',false);
    setLoading(false);
  }
  function syncContext() { if (activeContext !== contextKey()) resetContext(); return activeContext + ':' + contextRevision; }
  function contextValid(context) { return context === activeContext + ':' + contextRevision && activeContext === contextKey(); }
  function cacheRead(key) {
    if (!canReadDashboard()) return null;
    try { return JSON.parse(localStorage.getItem(key + ':v2:' + contextKey())); } catch (_) { return null; }
  }
  function cacheWrite(key, value) {
    try { localStorage.setItem(key + ':v2:' + contextKey(), JSON.stringify(value)); } catch (_) {}
  }
  function clearDenied(message) {
    try { for (const key of [DASHBOARD_CACHE_KEY, ACTIVITY_CACHE_KEY]) localStorage.removeItem(key + ':v2:' + contextKey()); } catch (_) {}
    resetContext();
    for (const view of ['dashboard','activity']) {
      setConnection(view+'-connection-state','Access denied','error');
      showAlert(view+'-error',message);
    }
  }

  function setBusy(prefix, busy) {
    const button = $(prefix+'-refresh-btn');
    if (!button) return;
    button.setAttribute?.('aria-busy', String(busy));
    button.setAttribute?.('aria-disabled', String(busy));
  }

  function setConnection(target, text, tone) {
    const el = document.getElementById(target);
    if (!el) return;
    el.textContent = text;
    el.className = 'dashboard-connection ' + (tone || '');
  }

  function showAlert(id, message) {
    const el = $(id);
    if (!el || el.textContent === message && el.hidden === !message) return;
    el.hidden = !message;
    el.textContent = message || '';
  }

  function setLoading(loading) {
    const shell = document.getElementById('dashboard-loading');
    const content = document.getElementById('dashboard-content');
    if (shell) shell.hidden = !loading;
    if (content) content.hidden = loading || !dashboardState.data;
  }

  function buildQuery(action, extra) {
    const currentActor = actor();
    const params = Object.assign({ action, actorId: currentActor.id }, extra || {});
    const token = getTrackerToken();
    if (token) params.token = token;
    return new URLSearchParams(params).toString();
  }

  async function request(action, options) {
    const url = getTrackerUrl();
    if (!url) throw new Error('ID Tracker Apps Script URL is not configured.');
    const opts = options || {};
    const query = buildQuery(action, opts.query);
    const init = { method: opts.method || 'GET', signal: globalThis.AbortSignal?.timeout?.(30000) };
    if (opts.body) {
      init.headers = { 'Content-Type': 'text/plain;charset=utf-8' };
      init.body = JSON.stringify(Object.assign({}, opts.body, { token: getTrackerToken() || undefined }));
    }
    const response = await fetch(url + '?' + query, init);
    const text = await response.text();
    let json;
    try { json = JSON.parse(text); } catch (e) { throw new Error('Apps Script returned an unexpected response.'); }
    if (!response.ok || !json || json.ok === false) { const error = new Error((json && json.error) || ('Request failed (' + response.status + ').')); error.authorization = response.status === 401 || response.status === 403 || /^(FORBIDDEN|UNAUTHORIZED|PERMISSION_DENIED|ACCESS_DENIED|INVALID_ACTOR)$/i.test(json?.code || '') || /unauthoriz|permission|forbidden|actor ID/i.test(error.message); throw error; }
    return json;
  }

  function normalizePayload(json) {
    return Model.normalizeResponse(json && (json.data || json.dashboard || json));
  }

  const shortTime = time => new Date(time).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});
  const dateTime = time => new Date(time).toLocaleString([], {month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit'});

  async function loadDashboard() {
    const context = syncContext();
    if (!canReadDashboard()) {
      clearDenied('Only Dashboard and Admin accounts can view ID records.');
      return;
    }
    if (dashboardState.dashboardRequestInFlight) return;
    dashboardState.dashboardRequestInFlight = true;
    setBusy('dashboard',true);
    if (!dashboardState.data) setLoading(true);
    setConnection('dashboard-connection-state', navigator.onLine ? 'Refreshing…' : 'Offline', navigator.onLine ? 'pending' : 'offline');
    showAlert('dashboard-error', '');
    try {
      if (!navigator.onLine) throw new Error('offline');
      const json = await request('dashboardData');
      if (!contextValid(context) || !canReadDashboard()) return;
      dashboardState.data = normalizePayload(json);
      cacheWrite(DASHBOARD_CACHE_KEY, { data: dashboardState.data, cachedAt: Date.now() });
      setConnection('dashboard-connection-state', 'Updated ' + shortTime(Date.now()), 'online');
      renderDashboard();
    } catch (error) {
      if (!contextValid(context) || !canReadDashboard()) return;
      if (error.authorization) return clearDenied(error.message);
      const cached = cacheRead(DASHBOARD_CACHE_KEY);
      const reason = error.message === 'offline' ? 'You’re offline.' : 'Couldn’t refresh ID records. ' + error.message;
      if (cached?.data || dashboardState.data) {
        if (!dashboardState.data) dashboardState.data = Model.normalizeResponse(cached.data);
        setConnection('dashboard-connection-state', 'Saved copy', 'offline');
        showAlert('dashboard-error', reason + ' Showing the last update' + (cached?.cachedAt ? ' from ' + dateTime(cached.cachedAt) : '') + '.');
        renderDashboard();
      } else {
        setConnection('dashboard-connection-state', 'Unavailable', 'error');
        showAlert('dashboard-error', reason + ' No saved copy is available. Try refreshing again.');
      }
    } finally {
      if (contextValid(context)) {
        dashboardState.dashboardRequestInFlight = false;
        setLoading(false);
        setBusy('dashboard',false);
      }
    }
  }

  function renderDashboard() {
    const data = dashboardState.data;
    if (!data) return;
    setLoading(false);
    renderSummaryCards(data);
    renderReadiness(data);
    renderProjectOptions(data);
    renderRoster();
    renderActivityPreview();
  }

  function renderSummaryCards(data) {
    const totals = Model.totals(data.members);
    const cards = [
      ['totalRegistered', 'Members', 'group', 'all'],
      ['inventory', 'In inventory', 'box', 'inventory'],
      ['withProject', 'With project', 'folder', 'with-project'],
      ['deployed', 'Deployed', 'done', 'deployed']
    ];
    const additional = $('dashboard-additional');
    if (additional) {
      const statuses = ['missing','printing','not-required','unknown'].map(filter => {
        const [label,matches] = filters[filter];
        const count = data.members.filter(matches).length;
        return count ? `<button type="button" class="text-button" data-roster="${filter}" aria-controls="dashboard-roster-panel">${label} <b>${count}</b></button>` : '';
      }).join('');
      additional.hidden = !statuses;
      additional.innerHTML = statuses;
    }
    $('dashboard-summary-cards').innerHTML = cards.map(([key, label, symbol, filter]) => `
      <button type="button" class="dashboard-metric" data-roster="${filter}" aria-controls="dashboard-roster-panel">
        <span class="metric-icon">${icon(symbol)}</span>
        <span class="metric-value">${totals[key]}</span><span class="metric-label">${label}</span>
        ${icon('chevron')}
      </button>`).join('');
  }

  function renderReadiness(data) {
    const matrix = Model.readinessMatrix(data.members, data.projects);
    const list = $('dashboard-readiness-list');
    const count = $('dashboard-project-count');
    if (count) count.textContent = matrix.length + (matrix.length === 1 ? ' project' : ' projects');
    if ($('dashboard-projects-more')) $('dashboard-projects-more').hidden = matrix.length <= dashboardState.projectLimit;
    if (!matrix.length) {
      list.innerHTML = '<p class="dashboard-empty">No projects have members assigned yet.</p>';
      return;
    }
    list.innerHTML = matrix.slice(0,dashboardState.projectLimit).map(project => {
      const issues = [
        project.idsMissing && project.idsMissing + ' unavailable',
        project.blockers && project.blockers + (project.blockers === 1 ? ' record flagged' : ' records flagged')
      ].filter(Boolean);
      const status = issues.length ? issues.join(' · ') : !project.membersRequiringIds ? 'No IDs required' :
        project.status === 'green' ? 'Ready' : 'In progress';
      return `<button type="button" class="readiness-row readiness-${project.status}" data-project="${escapeAttr(project.project)}" aria-controls="dashboard-roster-panel">
        <span class="readiness-name">${escapeHtml(project.project)}</span>
        <span class="readiness-value">${project.readiness}%</span>
        <progress max="100" value="${project.readiness}" aria-hidden="true"></progress>
        <span class="readiness-tally">${project.membersRequiringIds ? project.idsDeployed + ' of ' + project.membersRequiringIds + ' deployed' : project.totalAssigned + ' assigned'}</span>
        <span class="readiness-status">${status}</span>${icon('chevron')}
      </button>`;
    }).join('');
  }

  function renderProjectOptions(data) {
    const project = $('dashboard-project-select');
    project.innerHTML = '<option value="">All projects</option>' + data.projects.map(name =>
      `<option value="${escapeAttr(name)}">${escapeHtml(name)}</option>`).join('');
    if (!data.projects.includes(dashboardState.project)) dashboardState.project = '';
    project.value = dashboardState.project;
    const state = $('dashboard-state-select');
    if (!state) return;
    state.innerHTML = Object.entries(filters).map(([key,[label]]) =>
      `<option value="${key}">${label}</option>`).join('');
    state.value = dashboardState.filter;
  }

  function stateLabel(state) {
    return ({
      INVENTORY:'In inventory', WITH_PROJECT:'With project', DEPLOYED:'Deployed',
      MISSING:'Missing', NEEDS_PRINTING:'Needs printing', NOT_REQUIRED:'Not required', UNKNOWN:'Unknown'
    })[state] || state;
  }

  function matchesTerms(text, query) {
    const candidate = text.toLowerCase();
    return query.toLowerCase().split(/\s+/).every(term => candidate.includes(term));
  }

  function renderRoster() {
    if (!dashboardState.data) return;
    const {project,filter,rosterLimit,data} = dashboardState;
    const search = $('roster-search')?.value.trim() || '';
    const members = data.members.filter(member =>
      (!project || member.projects.includes(project)) && filters[filter][1](member) &&
      (!search || matchesTerms([member.fullName,member.nickname,member.idNumber,member.department].join(' '), search))
    );
    if ($('roster-clear')) $('roster-clear').hidden = !project && filter === 'all' && !search;
    if ($('roster-results')) $('roster-results').textContent = showing(members.length,rosterLimit,'member') +
      (filter === 'available' ? ' · Required IDs in inventory or with a project' : '');
    if ($('dashboard-roster-more')) $('dashboard-roster-more').hidden = members.length <= rosterLimit;
    const list = $('dashboard-roster-list');
    if (!members.length) {
      list.innerHTML = `<p class="dashboard-empty">${data.members.length ? 'No members match these filters.' : 'No member records to display.'}</p>`;
      return;
    }
    list.innerHTML = members.slice(0,rosterLimit).map(member => {
      const identity = [member.idNumber || 'No ID number', member.department].filter(Boolean).join(' · ');
      const issues = Array.from(new Set([...member.warnings,...member.dataIssues]));
      return `<div class="roster-row" tabindex="-1">
        <div class="roster-member"><strong>${escapeHtml(member.fullName || 'Name missing')}</strong>
          ${member.nickname ? ` <span>“${escapeHtml(member.nickname)}”</span>` : ''}<small>${escapeHtml(identity)}</small>
        </div>
        <span class="roster-projects">${escapeHtml(member.projects.join(', ') || 'No project')}</span>
        <span class="state-pill state-${member.state.toLowerCase()}">${escapeHtml(stateLabel(member.state))}</span>
        ${issues.length ? `<small class="roster-warning">${icon('warn')}${escapeHtml(issues.join(' · '))}</small>` : ''}
      </div>`;
    }).join('');
  }

  function showing(total,limit,noun) {
    return (total > limit ? 'Showing ' + limit + ' of ' : '') + total + ' ' + noun + (total === 1 ? '' : 's');
  }

  function focusRoster(filter = 'all',project = '',search = false) {
    if (!dashboardState.data) return;
    dashboardState.filter = filter;
    dashboardState.project = project;
    dashboardState.rosterLimit = PAGE_SIZE;
    $('dashboard-project-select').value = project;
    if ($('dashboard-state-select')) $('dashboard-state-select').value = filter;
    if ($('roster-search')) $('roster-search').value = '';
    renderRoster();
    $(search ? 'roster-search' : 'roster-heading')?.focus({preventScroll:true});
    $('dashboard-roster-panel').scrollIntoView({block:'start'});
  }

  function moveLabel(value) {
    return String(value || '').split(',').filter(Boolean).map(key => {
      const state = Model.canonicalState(key);
      return state === 'UNKNOWN' && key !== 'UNKNOWN' ? key : stateLabel(state);
    }).join(', ');
  }

  function activityLabel(event) {
    const action = event.actionType || event.action;
    return ({TRACKER_MOVE:'ID move',BATCH_MOVE:'Batch move'})[action] || action || 'ID activity';
  }

  function activityTarget(event) {
    return [event.targetName, event.targetId, event.project].filter(Boolean).join(' · ');
  }

  function formatEvent(event, compact = false) {
    const when = event.serverTimestamp || event.timestamp;
    const valid = Number.isFinite(Date.parse(when));
    const today = valid && new Date(when).toDateString() === new Date().toDateString();
    const timestamp = !valid ? when || 'Time unknown' : (compact && today ? shortTime(when) : dateTime(when));
    const action = activityLabel(event);
    const target = compact ? event.targetName || event.targetId : activityTarget(event);
    const previous = moveLabel(event.previousState), next = moveLabel(event.newState);
    const movement = [previous,next].filter(Boolean).join(' → ');
    const successful = String(event.result).toUpperCase() === 'SUCCESS';
    const detail = /^(Legacy tracker move|Tracker move|Atomic batch move)$/i.test(event.details) ? '' : event.details;
    const actor = event.actorName || event.actorId || 'System';
    return `<div class="activity-row" tabindex="-1">
      <div class="activity-symbol">${icon('id')}</div>
      <div class="activity-main">
        <strong>${escapeHtml(target || action)}</strong>
        <span>${escapeHtml(movement || action)}</span>
        ${event.result && !successful ? `<span class="activity-issue">${escapeHtml(event.result)}</span>` : ''}
        ${!compact && detail ? `<small>${escapeHtml(detail)}</small>` : ''}
      </div>
      <div class="activity-side">
        <time${valid ? ' datetime="' + new Date(when).toISOString() + '"' : ''}>${escapeHtml(timestamp)}</time>
        ${compact ? '' : `<span>${escapeHtml(action)} by ${escapeHtml(actor)}</span>`}
      </div>
    </div>`;
  }

  function emptyActivity() {
    return dashboardState.lastActivityRefresh ? 'No activity recorded yet.' : dashboardState.activityInFlight ? 'Loading activity…' : 'No activity available.';
  }

  function renderActivityPreview() {
    const events = dashboardState.activity.slice(0,5);
    $('dashboard-activity-preview').innerHTML = events.length ? events.map(event => formatEvent(event,true)).join('') :
      `<p class="dashboard-empty">${emptyActivity()}</p>`;
  }

  function renderActivityLog() {
    const {activity,activityLimit} = dashboardState;
    const terms = $('activity-search')?.value.trim() || '';
    const events = terms ? activity.filter(e => matchesTerms([activityTarget(e),activityLabel(e),e.actorName,e.actorId,
      moveLabel(e.previousState),moveLabel(e.newState),e.result,e.details].join(' '),terms)) : activity;
    if ($('activity-results')) $('activity-results').textContent = showing(events.length,activityLimit,'event');
    if ($('activity-more')) $('activity-more').hidden = events.length <= activityLimit;
    $('activity-list').innerHTML = events.length ? events.slice(0,activityLimit).map(event => formatEvent(event)).join('') :
      `<p class="dashboard-empty">${activity.length ? 'No events match your search.' : emptyActivity()}</p>`;
  }

  function activityViewVisible() {
    return $('view-activity-log')?.classList.contains('active');
  }

  function dashboardVisible() {
    return activityViewVisible() || $('view-dashboard')?.classList.contains('active');
  }

  function restoreActivity() {
    if (dashboardState.lastActivityRefresh || dashboardState.activity.length) return;
    const cached = cacheRead(ACTIVITY_CACHE_KEY);
    if (!Array.isArray(cached?.events)) return;
    dashboardState.activity = Model.mergeActivity([],cached.events);
    dashboardState.activityCursor = cached.cursor || null;
    dashboardState.lastActivityRefresh = cached.cachedAt || null;
    const note = 'Showing saved activity' + (cached.cachedAt ? ' from ' + dateTime(cached.cachedAt) : '') + '.';
    showAlert('activity-cached-note',note);
    showAlert('dashboard-preview-note',note);
  }

  function indicateOffline() {
    clearTimeout(dashboardState.activityTimer);
    setConnection('dashboard-connection-state','Offline','offline');
    setConnection('activity-connection-state','Offline','offline');
    const time = dashboardState.lastActivityRefresh;
    const note = time ? 'Last updated ' + dateTime(time) : 'No saved activity on this device.';
    showAlert('activity-cached-note',note);
    showAlert('dashboard-preview-note','Offline. ' + note);
  }

  async function pollActivity(manual = false) {
    const context = syncContext();
    if (!canReadDashboard() || dashboardState.activityInFlight) return;
    restoreActivity();
    if (!navigator.onLine) {
      indicateOffline();
      renderActivityPreview();
      renderActivityLog();
      return;
    }
    dashboardState.activityInFlight = true;
    let more = false;
    if (manual || !dashboardState.lastActivityRefresh) {
      setBusy('activity',true);
      setConnection('activity-connection-state','Refreshing…','pending');
    }
    if (!dashboardState.activity.length && !dashboardState.lastActivityRefresh) {
      renderActivityPreview();
      renderActivityLog();
    }
    try {
      const cursor = dashboardState.activityCursor || '';
      const json = await request('activity', {query:{cursor}});
      if (!contextValid(context) || !canReadDashboard()) return;
      const events = Array.isArray(json.events) ? json.events : [];
      const changed = events.length || !dashboardState.lastActivityRefresh;
      if (changed) {
        dashboardState.activity = Model.mergeActivity(dashboardState.activity, events);
        dashboardState.activityCursor = json.nextCursor || json.cursor || dashboardState.activity[0]?.eventId || cursor;
        cacheWrite(ACTIVITY_CACHE_KEY,{events:dashboardState.activity,cursor:dashboardState.activityCursor,cachedAt:Date.now()});
      }
      // The tracker serves successive batches of up to 250 events in sheet order.
      more = events.length === 250 && json.nextCursor && json.nextCursor !== cursor;
      dashboardState.lastActivityRefresh = Date.now();
      setConnection('activity-connection-state', more ? 'Catching up…' : 'Updated ' + shortTime(Date.now()),'online');
      if ($('activity-last-refresh')) $('activity-last-refresh').textContent = more ? 'Loading newer activity…' : 'Newest first';
      showAlert('activity-error','');
      showAlert('activity-cached-note','');
      showAlert('dashboard-preview-note',more ? 'Loading newer activity…' : '');
      if (changed) {
        renderActivityPreview();
        if (activityViewVisible()) renderActivityLog();
      }
      dashboardState.activityBackoff = ACTIVITY_POLL_MS;
    } catch (error) {
      if (!contextValid(context) || !canReadDashboard()) return;
      if (error.authorization) return clearDenied(error.message);
      setConnection('activity-connection-state','Retrying…','error');
      showAlert('activity-error','Couldn’t refresh activity. Retrying automatically. ' + error.message);
      showAlert('dashboard-preview-note','Couldn’t refresh activity. Retrying automatically.');
      dashboardState.activityBackoff = Math.min(MAX_BACKOFF_MS,dashboardState.activityBackoff * 2);
    } finally {
      if (contextValid(context)) {
        dashboardState.activityInFlight = false;
        setBusy('activity',false);
        if (!dashboardState.lastActivityRefresh) {
          renderActivityPreview();
          renderActivityLog();
        }
        if (!navigator.onLine) indicateOffline();
        else scheduleActivityPoll(more);
      }
    }
  }

  // The preview and full log share one cursor, one in-flight read and one timer.
  function scheduleActivityPoll(more) {
    clearTimeout(dashboardState.activityTimer);
    if (document.hidden || !dashboardVisible() || !canReadDashboard() || !navigator.onLine) return;
    const interval = activityViewVisible() ? ACTIVITY_POLL_MS : DASHBOARD_PREVIEW_POLL_MS;
    dashboardState.activityTimer = setTimeout(() => {
      if (!document.hidden && dashboardVisible()) pollActivity();
    }, more ? 750 : Math.max(interval,dashboardState.activityBackoff));
  }

  function refreshVisible() {
    clearTimeout(dashboardState.activityTimer);
    syncContext();
    if (document.hidden || !dashboardVisible()) return;
    if (!canReadDashboard()) {
      resetContext();
      window.showToast?.('This account cannot view ID records.',true);
      window.showView?.('home');
      return;
    }
    restoreActivity();
    if (activityViewVisible()) renderActivityLog();
    else loadDashboard();
    pollActivity(true);
  }

  function showMore(key,step,listId,render) {
    const start = dashboardState[key];
    dashboardState[key] += step;
    render();
    const first = $(listId).children[start];
    first?.focus({preventScroll:true});
    first?.scrollIntoView({block:'nearest'});
  }

  function bind() {
    $('dashboard-content')?.addEventListener('click',event => {
      const item = event.target.closest('[data-roster]');
      if (item) focusRoster(item.dataset.roster);
    });
    $('dashboard-readiness-list')?.addEventListener('click',event => {
      const item = event.target.closest('[data-project]');
      if (item) focusRoster('all',item.dataset.project);
    });
    $('dashboard-find-btn')?.addEventListener('click',() => focusRoster('all','',true));
    $('roster-clear')?.addEventListener('click',() => focusRoster('all','',true));
    for (const id of ['dashboard-project-select','dashboard-state-select','roster-search']) {
      $(id)?.addEventListener(id === 'roster-search' ? 'input' : 'change',() => {
        dashboardState.project = $('dashboard-project-select').value;
        dashboardState.filter = $('dashboard-state-select')?.value || 'all';
        dashboardState.rosterLimit = PAGE_SIZE;
        renderRoster();
      });
    }
    $('activity-search')?.addEventListener('input',() => {
      dashboardState.activityLimit = PAGE_SIZE;
      renderActivityLog();
    });
    $('dashboard-roster-more')?.addEventListener('click',() => showMore('rosterLimit',PAGE_SIZE,'dashboard-roster-list',renderRoster));
    $('dashboard-projects-more')?.addEventListener('click',() => showMore('projectLimit',PROJECT_PAGE_SIZE,'dashboard-readiness-list',() => renderReadiness(dashboardState.data)));
    $('activity-more')?.addEventListener('click',() => showMore('activityLimit',PAGE_SIZE,'activity-list',renderActivityLog));
    $('dashboard-refresh-btn')?.addEventListener('click',refreshVisible);
    $('activity-refresh-btn')?.addEventListener('click',() => pollActivity(true));
    document.addEventListener('mea:viewchange',refreshVisible);
    document.addEventListener('visibilitychange',refreshVisible);
    window.addEventListener('online',refreshVisible);
    window.addEventListener('offline',indicateOffline);
    window.addEventListener('storage',event => {
      if (!event.key || event.key === 'mea_login_v1' || event.key === 'mea_cfg2') {
        syncContext();
        if (dashboardVisible()) window.showView?.('home');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bind();
    if (dashboardVisible()) refreshVisible();
  });

  window.meaDashboard = {
    reset: resetContext,
    load: loadDashboard,
    refreshActivity: () => pollActivity(true),
    getState: () => dashboardState
  };
})();
