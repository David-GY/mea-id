/**
 * MEA Room Inventory v2. Deploy as a SEPARATE Apps Script project from the tracker.
 * Run setupInventoryV2() once against a COPY first. Existing inventory A:F and transaction A:I layouts are preserved.
 * Script properties: INVENTORY_SPREADSHEET_ID, TRACKER_SPREADSHEET_ID,
 * SUPABASE_PUBLISHABLE_KEY (optional), ACCESS_TOKEN (optional).
 * The append-only journal is authoritative for new writes; visible tabs are repairable projections.
 */
var MEA_INV = {
  supabasePublishableKey: 'sb_publishable_ao8arLQRQskKxvOqhZiIMw_-5h8jGnC',
  spreadsheet: '1oAMU9MEVxJqWuHCiwMsKsMePYlREYgq_sBi4_2-Ra3Y',
  tracker: '1426S83-4R3b7Ys81thvRETPbmIiNjJtYw853gFhuj-I',
  catalogs: ['Inventory', 'Special Inventory'],
  journal: '_MEA_EVENTS', drafts: '_MEA_DRAFTS', references: '_MEA_REFERENCES', accounts: 'Accounts'
};
var invRuntime_ = null;
function invOpenBook_(id) {
  if (!invRuntime_) return SpreadsheetApp.openById(id);
  if (!invRuntime_.books[id]) invRuntime_.books[id] = SpreadsheetApp.openById(id);
  return invRuntime_.books[id];
}
function invTrackerTable_(name,sheet) {
  if(!invRuntime_)return sheet.getDataRange().getDisplayValues();
  if(!invRuntime_.trackerTables[name])invRuntime_.trackerTables[name]=sheet.getDataRange().getDisplayValues();
  return invRuntime_.trackerTables[name];
}
function invBook_() { return invOpenBook_(PropertiesService.getScriptProperties().getProperty('INVENTORY_SPREADSHEET_ID') || MEA_INV.spreadsheet); }
function invDrainReceipts_() {
  if (!invRuntime_) return;
  var started=Date.now();
  invRuntime_.receipts.splice(0).forEach(function(event) {
    var approval = event.type === 'SPECIAL_REVIEW' && event.status === 'VERIFIED';
    var dispatchStarted = false;
    try { invReceipt_(event, function() { dispatchStarted = true; }); }
    catch (_) {
      if (approval) event.result.emailStatus = dispatchStarted ? 'UNCERTAIN' : 'FAILED';
      invRuntime_.timings.receiptFailures = (invRuntime_.timings.receiptFailures || 0) + 1;
    }
    if (approval) invRecordApprovalReceipt_(event);
  });
  invRuntime_.timings.receiptMs=(invRuntime_.timings.receiptMs || 0)+Date.now()-started;
}
function invAppendRows_(sheet, rows) {
  if (!rows.length) return;
  var start=sheet.getLastRow()+1, needed=start+rows.length-1;
  if (needed>sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(),needed-sheet.getMaxRows());
  sheet.getRange(start,1,rows.length,rows[0].length).setValues(rows);
}
function invJson_(data) { return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON); }
function invError_(message, code) { var e = new Error(message); e.code = code || 'INVALID'; return e; }
function invText_(v) { return String(v == null ? '' : v).trim(); }
var invReferenceCache_ = null;
function invLookupReference_(type, id) {
  if (!invReferenceCache_) {
    var sheet = invBook_().getSheetByName(MEA_INV.references); if (!sheet || sheet.getLastRow() < 2) return '';
    invReferenceCache_ = {};
    sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getValues().forEach(function(r) {
      var key = r[0] + ':' + r[1];
      if (invReferenceCache_[key]) throw invError_('Duplicate display reference mapping.', 'METADATA_INVALID');
      invReferenceCache_[key] = r[2];
    });
  }
  return invReferenceCache_[type + ':' + id] || '';
}
/** Call only inside the script lock. Canonical IDs never change. */
function invReferences_(type, ids) {
  if(!invRuntime_)invReferenceCache_=null;
  invLookupReference_(type, ids[0] || '');
  var max=0, pending=[], codes=[];
  Object.keys(invReferenceCache_ || {}).forEach(function(key) {if(key.indexOf(type+':')===0)max=Math.max(max,Number(String(invReferenceCache_[key]).slice(type.length+1)) || 0);});
  ids.forEach(function(id) {
    var code=invLookupReference_(type,id);
    if(!code) {code=type+'-'+String(++max).padStart(3,'0');pending.push([type,id,code]);}
    codes.push(code);
  });
  invAppendRows_(invSheet_(MEA_INV.references),pending);
  pending.forEach(function(row) {if(invReferenceCache_)invReferenceCache_[type+':'+row[1]]=row[2];});
  return codes;
}
function invReference_(type, id) { return invReferences_(type,[id])[0]; }
function invDisplayColumns_(s, headerRow, start, labels) {
  var needed = start + labels.length - 1;
  if (s.getMaxColumns() < needed) s.insertColumnsAfter(s.getMaxColumns(), needed - s.getMaxColumns());
  var headers = s.getRange(headerRow, start, 1, labels.length).getValues()[0];
  labels.forEach(function(label, i) { if (headers[i] && headers[i] !== label) throw invError_('Display columns already occupied.', 'METADATA_INVALID'); });
  s.getRange(headerRow, start, 1, labels.length).setValues([labels]);
}
function invSetupReferences_() {
  MEA_INV.catalogs.forEach(function(name) {
    var s = invBook_().getSheetByName(name); if (!s) return;
    invDisplayColumns_(s, 4, 8, ['Item code']);
    if (s.getLastRow() > 4) s.getRange(5, 1, s.getLastRow() - 4, 7).getValues().forEach(function(r, i) {
      if (r[1] && r[6]) s.getRange(i + 5, 8).setValue(invReference_('IT', r[6]));
    });
    s.hideColumns(7); s.showColumns(8);
  });
  ['Borrow', 'Consume', 'Return'].forEach(function(name) {
    var s = invSheet_(name), type = name === 'Borrow' ? 'BR' : name === 'Consume' ? 'CO' : 'RT';
    invDisplayColumns_(s, 1, 13, ['Reference', 'Original borrow']);
    s.hideColumns(10, 3); s.showColumns(13);
    if (name === 'Return') s.showColumns(14); else s.hideColumns(14);
  });
}
function invTrackerRoles_(id) {
  var book = invOpenBook_(PropertiesService.getScriptProperties().getProperty('TRACKER_SPREADSHEET_ID') || MEA_INV.tracker);
  var main = book.getSheetByName('MAIN'); if (!main) throw invError_('Tracker roster unavailable.', 'ROSTER_UNAVAILABLE');
  var rows = invTrackerTable_('MAIN',main), header = rows[1] || [], matches = rows.slice(3).filter(function(r) { return invText_(r[1]) === id; });
  if (matches.length !== 1) throw invError_('Member roster link needs review.', 'ROSTER_MISMATCH');
  var projects = header.slice(8).filter(function(label, i) { var v = invText_(matches[0][i + 8]).toLowerCase(); return label && v && ['0','false','no','n'].indexOf(v) < 0; });
  var cbab = book.getSheetByName('CBAB');
  if (cbab) {
    var extra = invTrackerTable_('CBAB',cbab), index = (extra[0] || []).findIndex(function(h) { return /^id (num|number)$/i.test(invText_(h)); });
    if (index < 0) throw invError_('CBAB roster headers changed.', 'ROSTER_MISMATCH');
    if (extra.slice(1).some(function(r) { return invText_(r[index]) === id; })) projects.push('CBAB');
  }
  var access = book.getSheetByName('ACCESS'), admin = false;
  if (access) {
    var a = invTrackerTable_('ACCESS',access);
    if (!a[0] || a[0][0] !== 'ID Number' || a[0][2] !== 'Level') throw invError_('Access sheet headers changed.', 'ROSTER_MISMATCH');
    var entries = a.slice(1).filter(function(r) { return invText_(r[0]) === id; });
    if (entries.length > 1) throw invError_('Duplicate access records need review.', 'ROSTER_MISMATCH');
    admin = !!entries.length && invText_(entries[0][2]).toUpperCase() === 'ADMIN';
  }
  return {admin: admin, projects: Array.from(new Set(projects.map(function(v) { return invText_(v).replace(/\s+/g, ' '); })))};
}
function invManagesProject_(actor, project) {
  return actor.verified && actor.accountKind === 'MEMBER' && (actor.admin === true || invProjectKey_(project) !== 'personal' && (actor.projects || []).some(function(p) { return invProjectKey_(p) === invProjectKey_(project); }));
}
function invViewsProject_(actor, project) {
  return actor.accountKind === 'MEMBER' && (actor.admin === true || invProjectKey_(project) !== 'personal' && (actor.projects || []).some(function(p) { return invProjectKey_(p) === invProjectKey_(project); }));
}
function invUnverified_(id) {
  id = invId_(id); var member = invMemberById_(id);
  if (!member.name && !member.email) throw invError_('Member ID is not in the roster.', 'UNAUTHORIZED');
  var roles = invTrackerRoles_(id);
  return {admin: false, projects: roles.projects, uid: null, ownerKey: 'member:' + id, ownerKeys: ['member:' + id], verified: false, accountKind: 'MEMBER', member: {idNumber: id, name: member.name, email: member.email, level: 'NONE'}};
}
function invOwns_(actor, record) {
  if (record.verified && !actor.verified) return false;
  var key = record.ownerKey || 'member:' + (record.idNumber || record.idNum);
  return (actor.ownerKeys || [actor.ownerKey]).indexOf(key) >= 0;
}
function invClassify_(user) {
  var email = invText_(user.email).toLowerCase();
  if (!/^[^\s@]+@student\.ateneo\.edu$/.test(email)) throw invError_('Use your student.ateneo.edu Google account.', 'DOMAIN_NOT_ALLOWED');
  var book = invOpenBook_(PropertiesService.getScriptProperties().getProperty('TRACKER_SPREADSHEET_ID') || MEA_INV.tracker);
  var sheet = book.getSheetByName('MAIN'); if (!sheet) throw invError_('Member roster unavailable.', 'ROSTER_UNAVAILABLE');
  var rows = invTrackerTable_('MAIN',sheet);
  if (!rows[1] || rows[1][0] !== 'Email' || rows[1][1] !== 'ID' || rows[1][2] !== 'Full Name') throw invError_('Member roster headers changed. Contact SUS.', 'ROSTER_MISMATCH');
  var matches = rows.slice(3).filter(function(r) { return invText_(r[0]).toLowerCase() === email; });
  if (matches.length > 1 || matches.length === 1 && !/^\d{6}$/.test(invText_(matches[0][1]))) throw invError_('School email has an ambiguous member record. Contact SUS.', 'ROSTER_MISMATCH');
  return {email: email, memberId: matches.length ? invId_(matches[0][1]) : null, name: matches.length ? invText_(matches[0][2]) : invText_(user.displayName).slice(0, 200), kind: matches.length ? 'MEMBER' : 'GUEST'};
}
function invResolveAccount_(idToken) {
  var user = invGoogleUser_(idToken), classification = invClassify_(user);
  if (!user.localId || !/^[A-Za-z0-9_-]{1,128}$/.test(user.localId)) throw invError_('Invalid Google identity.', 'UNAUTHORIZED');
  return invWithLock_(function() { return invUpsertAccount_(user, classification); });
}
function invUpsertAccount_(user, c) {
  var rows = invRows_(MEA_INV.accounts), matches = rows.map(function(r, i) { return {row: r, index: i}; }).filter(function(r) { return r.row[0] === user.localId; });
  if (matches.length > 1 || rows.some(function(r) { return r[0] !== user.localId && invText_(r[1]).toLowerCase() === c.email; })) throw invError_('Account link needs SUS review.', 'ROSTER_MISMATCH');
  var old = matches.length ? matches[0].row : null;
  // Email/member reassignment is never silently accepted. Guest promotion is supported.
  if (old && (invText_(old[1]).toLowerCase() !== c.email || invText_(old[4]) && invText_(old[4]) !== invText_(c.memberId))) throw invError_('Account roster link changed. Contact SUS.', 'ROSTER_MISMATCH');
  var key = c.memberId ? 'member:' + c.memberId : 'guest:' + user.localId;
  var linked = old && old[8] ? JSON.parse(old[8]) : [];
  if (old && old[3] === 'GUEST' && c.kind === 'MEMBER') linked.push('guest:' + user.localId);
  linked = Array.from(new Set(linked));
  var guestCode = old && old[5] || (c.kind === 'GUEST' ? invReference_('G', user.localId) : '');
  var now = new Date(), row = [user.localId, c.email, invSafeCell_(c.name), c.kind, c.memberId || '', guestCode, old ? old[6] : now, now, JSON.stringify(linked)];
  var sheet = invSheet_(MEA_INV.accounts);
  if (old) sheet.getRange(matches[0].index + 2, 1, 1, row.length).setValues([row]); else sheet.appendRow(row);
  var roles = c.kind === 'MEMBER' ? invTrackerRoles_(c.memberId) : {admin:false,projects:[]};
  return {uid: user.localId, ownerKey: key, ownerKeys: [key].concat(linked), verified: true, admin: roles.admin, officer: roles.admin, projects: roles.projects, accountKind: c.kind, memberId: c.memberId, email: c.email, guestCode: guestCode,
    member: {idNumber: c.memberId || key, ownerKey: key, accountKind: c.kind, guestCode: guestCode, name: c.name, email: c.email, level: roles.admin ? 'ADMIN' : 'NONE', verified: true}};
}
function invProjectKey_(v) { return invText_(v).replace(/\s+/g, ' ').toLowerCase(); }
function invHistoryActor_(p) { return p.idToken ? invResolveAccount_(p.idToken) : invUnverified_(p.idNumber); }
function invCanReturn_(actor, r) { return r.caseType === 'BORROWING' && !r.deleted && r.returnable !== false && r.outstandingQty > 0 && (invOwns_(actor, r) || invManagesProject_(actor, r.project)); }
function invScopedHistory_(p, actor, records) {
  actor = actor || invHistoryActor_(p);
  records = records || invHistory_();
  if (p.scope === 'officer' && !(actor.verified && actor.admin)) throw invError_('Verified officer access required.', 'FORBIDDEN');
  var project = invProjectKey_(p.project);
  if (p.scope === 'project' && project && !invViewsProject_(actor, p.project)) throw invError_('This project or department is not assigned to your tracker account.', 'FORBIDDEN');
  return records.filter(function(r) {
    if (p.scope === 'officer') return true;
    if (p.scope === 'project') return !!project && invProjectKey_(r.project) === project;
    return invOwns_(actor, r);
  }).map(function(r) {
    var copy = Object.assign({}, r); copy.canReturn = invCanReturn_(actor, r); copy.canDelete = invManagesProject_(actor, r.project); copy.canEdit = !r.requestOnly && actor.verified && actor.admin === true; copy.canReview = !!r.requestOnly && actor.verified && actor.admin === true && r.requestStatus === 'PENDING'; if(r.requestOnly)copy.canDelete=false;
    if (p.scope !== 'project' && p.scope !== 'officer') copy.idNum = actor.member.idNumber;
    else if (String(copy.idNum).indexOf('guest:') === 0) copy.idNum = copy.guestCode || 'Guest';
    delete copy.email; delete copy.ownerKey; delete copy.originalOwnerKey;
    return copy;
  });
}
function invHistoryResponse_(p) {
  var actor = invHistoryActor_(p), projects = {}, labels = [];
  // Scope the same snapshot that supplied the project labels. Never reuse it across writes.
  var records = invHistory_();
  (actor.projects || []).concat(records.map(function(r) { return r.project; })).forEach(function(label) {
    label = invText_(label).replace(/\s+/g, ' '); var key = invProjectKey_(label);
    if (key && invViewsProject_(actor, label) && !projects[key]) { projects[key] = true; labels.push(label); }
  });
  return {ok:true, records:invScopedHistory_(p, actor, records), projects:labels.sort(), admin:actor.verified && actor.admin === true};
}
function invQty_(v) { var n = Number(v); if (['string','number'].indexOf(typeof v) < 0 || !Number.isSafeInteger(n) || n < 1 || n > 9999) throw invError_('Quantity must be a whole number from 1 to 9999.'); return n; }
function invId_(v) { var id = invText_(v); if (!/^\d{6}$/.test(id)) throw invError_('A six-digit member ID is required.'); return id; }
function invWithLock_(fn) {
  var lock=LockService.getScriptLock(), started=Date.now(); lock.waitLock(30000);
  var acquired=Date.now();
  if(invRuntime_)invRuntime_.timings.lockWaitMs=(invRuntime_.timings.lockWaitMs || 0)+acquired-started;
  try {return fn();} finally {lock.releaseLock();if(invRuntime_)invRuntime_.timings.lockHeldMs=(invRuntime_.timings.lockHeldMs || 0)+Date.now()-acquired;}
}
function invToken_(p) { var configured = PropertiesService.getScriptProperties().getProperty('ACCESS_TOKEN'); if (configured && p.token !== configured) throw invError_('Invalid access code.', 'UNAUTHORIZED'); }
function doGet(e) { return invRoute_(e, false); }
function doPost(e) { return invRoute_(e, true); }
function invRoute_(e, post) {
  var started=Date.now(); invRuntime_={books:{},trackerTables:{},catalog:null,events:null,receipts:[],images:null,timings:{}};invReferenceCache_=null;
  try {
    var p = Object.assign({}, e && e.parameter || {});
    if (post && e.postData && e.postData.contents) Object.assign(p, JSON.parse(e.postData.contents));
    var action = invText_(e && e.parameter && e.parameter.action || p.action);
    if (action === 'inventory') return invJson_({ok: true, version: 2, checkoutVersion:1, items: invCatalog_()});
    if (action === 'history' && !post) { invToken_(p); return invJson_(invHistoryResponse_(p)); }
    if (!post) throw invError_('This operation requires POST.');
    invToken_(p);
    var result;
    if (action === 'maintenanceStatus') {
      if (!p.idToken || !invResolveAccount_(p.idToken).admin) throw invError_('Administrator access required.', 'UNAUTHORIZED');
      return invJson_(Object.assign({ok:true}, inventoryMaintenanceStatus()));
    }
    if(action === 'checkout')invValidateCheckout_(p);
    if (action === 'history') return invJson_(invHistoryResponse_(p));
    var authStarted=Date.now();
    if (action === 'checkout' || action === 'submitOrder' || action === 'submitSpecialRequest' || action === 'specialRequestReview' || action === 'returnItems' || ['recordDelete','recordRestore','recordEdit'].indexOf(action) >= 0) p.actor = p.idToken ? invResolveAccount_(p.idToken) : invUnverified_(p.idNumber);
    invRuntime_.actor=p.actor;
    invRuntime_.timings.authMs=Date.now()-authStarted;
    if(action === 'checkout')result=invWithLock_(function(){return invCheckout_(p);});
    else if (action === 'submitOrder' || action === 'submitSpecialRequest') result = invWithLock_(function() { return invSubmit_(p, action === 'submitSpecialRequest'); });
    else if (action === 'specialRequestReview') result = invWithLock_(function() { return invReviewSpecial_(p); });
    else if (action === 'returnItems') result = invWithLock_(function() { return invReturn_(p); });
    else if (['recordDelete','recordRestore','recordEdit'].indexOf(action) >= 0) result = invWithLock_(function() { return invRecordChange_(action, p); });
    else if (action === 'googleMember') { var identity = invResolveAccount_(p.idToken); result = {member: identity.member, account: identity}; }
    else if (action === 'cartRead' || action === 'cartWrite') {
      var identity = invResolveAccount_(p.idToken);
      result = invWithLock_(function() { return invDraft_(action, identity, p); });
    } else throw invError_('Unknown action.');
    invDrainReceipts_(); invRuntime_.timings.totalMs=Date.now()-started;
    return invJson_(Object.assign({ok: true, timings:invRuntime_.timings}, result));
  } catch (e) { return invJson_({ok: false, error: e.message, code: e.code || 'SERVER_ERROR', retryable: !e.code}); }
  finally {invDrainReceipts_();invRuntime_.timings.totalMs=Date.now()-started;console.log(JSON.stringify({checkoutPerformance:true,action:action || '',groups:Array.isArray(p && p.groups)?p.groups.length:undefined,timings:invRuntime_.timings}));invRuntime_=null;}
}
function invSheet_(name) { var sheet = invBook_().getSheetByName(name); if (!sheet) throw invError_('Run setupInventoryV2 first. Missing ' + name, 'SETUP_REQUIRED'); return sheet; }
function invRows_(name) { var sheet = invSheet_(name); if (sheet.getLastRow() < 2) return []; return sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues(); }
function invEnsure_(book, name, header) { var s = book.getSheetByName(name); if (!s) { s = book.insertSheet(name); s.getRange(1, 1, 1, header.length).setValues([header]); s.hideSheet(); } return s; }
function setupInventoryV2() {
  return invWithLock_(function() {
    var book = invBook_();
    invEnsure_(book, MEA_INV.journal, ['Client ID', 'Owner ID', 'Event JSON', 'Server time']);
    invEnsure_(book, MEA_INV.drafts, ['Google UID', 'Member ID', 'Revision', 'Draft JSON', 'Updated at']);
    invEnsure_(book, MEA_INV.references, ['Type', 'Canonical ID', 'Display code']);
    invEnsure_(book, MEA_INV.accounts, ['Google UID', 'Verified email', 'Display name', 'Kind', 'Member ID', 'Guest code', 'First seen', 'Last seen', 'Prior owner keys']);
    MEA_INV.catalogs.forEach(function(name) {
      var s = book.getSheetByName(name); if (!s) return;
      if (s.getMaxColumns() < 7) s.insertColumnsAfter(s.getMaxColumns(), 7 - s.getMaxColumns());
      var label = invText_(s.getRange(4, 7).getValue());
      if (label && label !== 'MEA Item ID') throw invError_(name + ' column G is already occupied.');
      s.getRange(4, 7).setValue('MEA Item ID');
      if (s.getLastRow() < 5) return;
      var rows = s.getRange(5, 1, s.getLastRow() - 4, 7).getValues();
      rows.forEach(function(row, i) { if (invText_(row[1]) && !invText_(row[6])) s.getRange(i + 5, 7).setValue('ITEM-' + Utilities.getUuid()); });
    });
    ['Borrow', 'Consume', 'Return'].forEach(function(name) {
      var s = book.getSheetByName(name); if (!s) throw invError_('Missing existing tab ' + name);
      if (s.getMaxColumns() < 12) s.insertColumnsAfter(s.getMaxColumns(), 12 - s.getMaxColumns());
      var headers = s.getRange(1, 10, 1, 3).getValues()[0];
      ['MEA Record ID', 'MEA Borrow ID', 'MEA Client ID'].forEach(function(label, i) { if (headers[i] && headers[i] !== label) throw invError_(name + ' metadata columns are occupied.'); });
      s.getRange(1, 10, 1, 3).setValues([['MEA Record ID', 'MEA Borrow ID', 'MEA Client ID']]);
    });
    invSetupReferences_();
    return {ok: true};
  });
}
function invCatalog_() {
  if(invRuntime_ && invRuntime_.catalog)return invRuntime_.catalog;
  var book = invBook_(), items = [], seen = {};
  MEA_INV.catalogs.forEach(function(name) {
    var s = book.getSheetByName(name); if (!s || s.getLastRow() < 5) return;
    if (s.getLastColumn() < 7) throw invError_('Run setupInventoryV2 to assign permanent item IDs.', 'SETUP_REQUIRED');
    s.getRange(5, 1, s.getLastRow() - 4, 7).getDisplayValues().forEach(function(row) {
      if (!invText_(row[1])) return;
      var id = invText_(row[6]);
      if (!id || seen[id]) throw invError_('Missing or duplicate permanent item ID. Run setup or contact SUS.', 'SETUP_REQUIRED');
      seen[id] = true;
      items.push({id: id, itemCode: invLookupReference_('IT', id), inventorySection: name, requiresManualVerification: name === 'Special Inventory', title: row[1], qty: row[2], location: row[3], category: row[4], notes: row[5]});
    });
  });
  if(invRuntime_)invRuntime_.catalog=items;
  return items;
}
function invEvents_() {
  if (invRuntime_ && invRuntime_.events) return invRuntime_.events;
  // The JSON in column C is authoritative, including its retry ID and owner.
  var sheet = invSheet_(MEA_INV.journal), count = sheet.getLastRow() - 1;
  var events = [];
  if (count > 0) {
    if (sheet.getLastColumn() < 3) {
      // Retain the original parse failure on a truncated journal.
      events = invRows_(MEA_INV.journal).map(function(row) { return JSON.parse(row[2]); });
    } else {
      events = sheet.getRange(2, 3, count, 1).getValues().map(function(row) { return JSON.parse(row[0]); });
    }
  }
  if (invRuntime_) invRuntime_.events = events;
  return events;
}

// Run once in the inventory editor after testing a copied workbook. Older
// journal entries may already have received mail, so start at the current end.
function setupInventoryReceiptWorker() {
  return invWithLock_(function() {
    var props = PropertiesService.getScriptProperties();
    invEnsure_(invBook_(), '_MEA_RECEIPTS', ['Journal row', 'Event ID', 'Status', 'Updated at', 'Attempts']);
    var exists = ScriptApp.getProjectTriggers().some(function(trigger) {return trigger.getHandlerFunction() === 'runInventoryReceiptWorker';});
    if (!exists) ScriptApp.newTrigger('runInventoryReceiptWorker').timeBased().everyMinutes(5).create();
    // Enable queuing only after a trigger exists. Setup failures retain synchronous delivery.
    if (props.getProperty('MEA_RECEIPT_CURSOR') === null) {
      props.setProperty('MEA_RECEIPT_CURSOR', String(invSheet_(MEA_INV.journal).getLastRow() + 1));
    }
    return {ok:true};
  });
}

function invNeedsReceipt_(event) {
  return event.type === 'ORDER' || event.type === 'RETURN' || (event.type === 'SPECIAL_REVIEW' && event.status === 'VERIFIED');
}

function runInventoryReceiptWorker() {
  var props = PropertiesService.getScriptProperties();
  var leaseMs = 10 * 60 * 1000;
  var processed = 0;
  for (; processed < 20; processed++) {
    var task = invWithLock_(function() {
      var cursor = Number(props.getProperty('MEA_RECEIPT_CURSOR')), journal = invSheet_(MEA_INV.journal);
      if (!Number.isInteger(cursor) || cursor < 2 || cursor > journal.getLastRow()) return null;
      var event = JSON.parse(journal.getRange(cursor, 3).getValue());
      var ledger = invSheet_('_MEA_RECEIPTS'), last = ledger.getLastRow();
      var prior = last > 1 ? ledger.getRange(last, 1, 1, 5).getValues()[0] : [];
      if (!invNeedsReceipt_(event)) {
        props.setProperty('MEA_RECEIPT_CURSOR', String(cursor + 1));
        return {};
      }
      if (Number(prior[0]) === cursor && prior[1] === event.clientId) {
        if (prior[2] === 'RETRY') {
          var attempts = Number(prior[4]) || 1;
          if (Date.now() - new Date(prior[3]).getTime() < 60000 * Math.pow(2, attempts)) return null;
          if (MailApp.getRemainingDailyQuota() < 1) return null;
          ledger.getRange(last, 3, 1, 3).setValues([['SENDING', new Date(), attempts + 1]]);
          SpreadsheetApp.flush();
          return {event:event, cursor:cursor, row:last, attempts:attempts + 1};
        }
        if (prior[2] === 'SENDING' && Date.now() - new Date(prior[3]).getTime() < leaseMs) return null;
        if (prior[2] === 'SENDING') ledger.getRange(last, 3, 1, 2).setValues([['UNCERTAIN', new Date()]]);
        SpreadsheetApp.flush();
        props.setProperty('MEA_RECEIPT_CURSOR', String(cursor + 1));
        return {};
      }
      // Quota exhaustion is known before dispatch. Retry on the next trigger.
      if (MailApp.getRemainingDailyQuota() < 1) return null;
      invAppendRows_(ledger, [[cursor, event.clientId, 'SENDING', new Date(), 1]]);
      SpreadsheetApp.flush();
      return {event:event, cursor:cursor, row:last + 1, attempts:1};
    });
    if (!task) break;
    if (!task.event) continue;
    var dispatchStarted = false, status;
    try {
      invReceipt_(task.event, function() {dispatchStarted = true;});
      status = dispatchStarted ? 'SENT' : 'SKIPPED';
    } catch (_) {
      status = dispatchStarted ? 'UNCERTAIN' : task.attempts >= 3 ? 'FAILED' : 'RETRY';
    }
    invWithLock_(function() {
      if (Number(props.getProperty('MEA_RECEIPT_CURSOR')) !== task.cursor) return;
      invSheet_('_MEA_RECEIPTS').getRange(task.row, 3, 1, 2).setValues([[status, new Date()]]);
      SpreadsheetApp.flush();
      if (status !== 'RETRY') props.setProperty('MEA_RECEIPT_CURSOR', String(task.cursor + 1));
    });
    if (status === 'RETRY') break;
  }
  return {processed:processed, nextRow:Number(props.getProperty('MEA_RECEIPT_CURSOR')) || null};
}

function inventoryMaintenanceStatus() {
  var props = PropertiesService.getScriptProperties(), ledger = invBook_().getSheetByName('_MEA_RECEIPTS');
  var cursor = Number(props.getProperty('MEA_RECEIPT_CURSOR')), journal = invSheet_(MEA_INV.journal);
  var states = ledger && ledger.getLastRow() > 1 ? ledger.getRange(2, 3, ledger.getLastRow() - 1, 1).getValues() : [];
  var receiptStatus = {enabled:cursor >= 2, journalRowsPending:cursor >= 2 ? Math.max(0, journal.getLastRow() - cursor + 1) : 0,
    uncertain:states.filter(function(row) {return row[0] === 'UNCERTAIN';}).length,
    failed:states.filter(function(row) {return row[0] === 'FAILED';}).length};
  return {receipts:receiptStatus, lastReconciliation:JSON.parse(props.getProperty('MEA_LAST_RECONCILIATION') || 'null')};
}

// Editor-only. Reports 50 journal entries at a time. Repair recreates missing
// rows by stable ID and leaves existing discrepancies for the maintainer.
function reconcileInventoryRows(startRow, repair) {
  return invWithLock_(function() {
    var journal = invSheet_(MEA_INV.journal), start = Math.max(2, Math.floor(Number(startRow) || 2));
    var limit = Math.min(50, journal.getLastRow() - start + 1);
    var result = {startRow:start, nextRow:limit > 0 && start + limit <= journal.getLastRow() ? start + limit : null,
      scanned:Math.max(0, limit), missing:[], conflicts:[], repaired:0};
    var canonical = {};
    invHistory_().forEach(function(record) {canonical[record.recordId] = record;});
    var tables = {};
    if (limit > 0) journal.getRange(start, 3, limit, 1).getValues().forEach(function(row) {
      var event = JSON.parse(row[0]), special = event.type === 'SPECIAL_REQUEST';
      var lines = event.type === 'RETURN' ? [{recordId:'RETURN-' + event.clientId, qty:event.qty}] : event.lines;
      if (!lines || !['SPECIAL_REQUEST','RETURN','ORDER'].includes(event.type)) return;
      var name = special ? 'Special Requests' : event.type === 'RETURN' ? 'Return' : event.caseType === 'BORROWING' ? 'Borrow' : 'Consume';
      if (!tables[name]) {
        var sheet = invBook_().getSheetByName(name), records = Object.create(null);
        if (sheet && sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, 10).getValues().forEach(function(value) {records[value[9]] = value;});
        tables[name] = records;
      }
      var missing = lines.filter(function(line) {
        var actual = tables[name][line.recordId], expected = canonical[line.recordId];
        if (!actual) {result.missing.push({sheet:name, recordId:line.recordId});return true;}
        var status = expected && (special ? expected.requestStatus : expected.caseType === 'BORROWING' ? expected.resolved : null);
        if (Number(actual[2]) !== Number(expected ? expected.qty : line.qty) || status != null && String(actual[8]).toUpperCase() !== String(status).toUpperCase()) {
          result.conflicts.push({sheet:name, recordId:line.recordId});
        }
        return false;
      });
      if (!repair || !missing.length) return;
      invProjectEvent_(event);
      missing.forEach(function(line) {
        var record = canonical[line.recordId];
        if (special) {
          var latest = invEvents_().filter(function(e) {return e.type === 'SPECIAL_REVIEW' && e.recordId === line.recordId;}).pop();
          if (latest) invProjectEvent_(latest);
        } else if (record) {
          invProjectRecordChange_({recordId:line.recordId,type:'RECORD_EDIT'});
        }
      });
      result.repaired += missing.length;
    });
    SpreadsheetApp.flush();
    PropertiesService.getScriptProperties().setProperty('MEA_LAST_RECONCILIATION', JSON.stringify({
      at:new Date().toISOString(), startRow:start, nextRow:result.nextRow, missing:result.missing.length,
      conflicts:result.conflicts.length, repaired:result.repaired
    }));
    return result;
  });
}
// Synchronous sends happen outside the business lock. Record the outcome in
// the existing receipt ledger without rewriting a committed journal entry.
function invRecordApprovalReceipt_(event) {
  try {
    var position = invRuntime_.events.indexOf(event) + 2;
    if (position < 2 || !event.result.emailStatus) return;
    invWithLock_(function() {
      // A newly enabled worker owns the ledger tail for its dispatch lease.
      if (Number(PropertiesService.getScriptProperties().getProperty('MEA_RECEIPT_CURSOR')) >= 2) return;
      var ledger = invEnsure_(invBook_(), '_MEA_RECEIPTS', ['Journal row', 'Event ID', 'Status', 'Updated at', 'Attempts']);
      invAppendRows_(ledger, [[position, event.clientId, event.result.emailStatus, new Date(), 1]]);
      SpreadsheetApp.flush();
    });
  } catch (_) {
    // The approval is durable. A retry must never send another email.
    invRuntime_.timings.receiptLogFailures = (invRuntime_.timings.receiptLogFailures || 0) + 1;
  }
}

function invApprovalStatus_(event) {
  try {
    var position = invEvents_().indexOf(event) + 2;
    var ledger = invBook_().getSheetByName('_MEA_RECEIPTS');
    var count = ledger ? ledger.getLastRow() - 1 : 0;
    var rows = count > 0 ? ledger.getRange(2, 1, count, 3).getValues() : [];
    for (var i = rows.length - 1; i >= 0; i--) {
      if (Number(rows[i][0]) !== position || invText_(rows[i][1]) !== invText_(event.clientId)) continue;
      var status = rows[i][2];
      if (status === 'SENT' || status === 'FAILED') return status;
      return status === 'RETRY' ? 'PENDING' : 'UNCERTAIN';
    }
    var cursor = Number(PropertiesService.getScriptProperties().getProperty('MEA_RECEIPT_CURSOR'));
    if (cursor >= 2 && cursor <= position) return 'PENDING';
  } catch (_) { /* A missing confirmation cannot undo or repeat an approval. */ }
  return 'UNCERTAIN';
}

function invFindEvent_(clientId) {
  var events = invEvents_(), found = null;
  for (var i = 0; i < events.length; i++) {
    if (invText_(events[i].clientId) !== clientId) continue;
    if (found) throw invError_('Retry identifier matches multiple operations. Refresh and contact SUS.', 'CONFLICT');
    found = events[i];
  }
  return found;
}
function invClient_(p) { var id = invText_(p.clientId); if (!/^[A-Za-z0-9-]{8,120}$/.test(id)) throw invError_('A valid retry identifier is required.'); return id; }
function invReplay_(p, type) {
  p.clientId = invClient_(p);
  var prior = invFindEvent_(p.clientId);
  if (!prior) return null;
  if (!invOwns_(p.actor || invUnverified_(p.idNumber), prior) || prior.type !== type) throw invError_('Retry identifier belongs to another operation.');
  // A retried operation is immutable. Do not reuse a key for edited items or quantities.
  if (prior.request !== invRequestFingerprint_(p, type)) throw invError_('This request changed after submission. Refresh and try again.', 'CHANGED_REQUEST');
  try { invProjectEvent_(prior); } catch (_) { /* projection repaired separately; journal already committed */ }
  if (type === 'SPECIAL_REVIEW' && prior.status === 'VERIFIED') {
    return Object.assign({}, prior.result, {emailStatus:invApprovalStatus_(prior)});
  }
  return prior.result;
}
function invRequestFingerprint_(p, type) {
  if(type === 'SPECIAL_REVIEW')return JSON.stringify([p.recordId,p.expectedRevision,p.status,invText_(p.note).slice(0,500)]);
  if (type.indexOf('RECORD_') === 0) return JSON.stringify([p.recordId,p.expectedRevision,p.changes || null]);
  return JSON.stringify(type === 'RETURN' ? [p.borrowId, Number(p.qty)] : [p.caseType, invText_(p.project), invText_(p.committee), (p.items || []).map(function(l) { var parts=[l.id, Number(l.qty), invText_(l.title), invText_(l.location)]; if(type==='SPECIAL_REQUEST' && invText_(l.reason))parts.push(invText_(l.reason).slice(0,500)); return parts; })]);
}
function invAppendEvent_(event) {
  var json = JSON.stringify(event);
  if (json.length > 45000) throw invError_('Order is too large. Split it into smaller checkouts.');
  var journalStarted=Date.now();
  invSheet_(MEA_INV.journal).appendRow([event.clientId, event.idNumber, json, new Date(event.time)]);
  SpreadsheetApp.flush();
  if(invRuntime_)invRuntime_.timings.journalMs=(invRuntime_.timings.journalMs || 0)+Date.now()-journalStarted;
  if(invRuntime_ && invRuntime_.events)invRuntime_.events.push(event);
  var projectionStarted=Date.now();
  try { invProjectEvent_(event); } catch (_) {if(invRuntime_)invRuntime_.timings.projectionFailures=(invRuntime_.timings.projectionFailures || 0)+1;}
  if(invRuntime_)invRuntime_.timings.projectionMs=(invRuntime_.timings.projectionMs || 0)+Date.now()-projectionStarted;
  if (Number(PropertiesService.getScriptProperties().getProperty('MEA_RECEIPT_CURSOR')) >= 2) {
    if (event.type === 'SPECIAL_REVIEW' && event.status === 'VERIFIED') event.result.emailStatus = 'PENDING';
  } else if(invRuntime_)invRuntime_.receipts.push(event);else try {invReceipt_(event);}catch(_){}
  return event.result;
}
function invValidateCheckout_(p) {
  if(!Array.isArray(p.groups) || !p.groups.length || p.groups.length>4)throw invError_('Choose between one and four checkout groups.');
  var ids={}, kinds={}, total=0;
  p.groups.forEach(function(group) {
    if(!group || typeof group!=='object' || typeof group.requestOnly!=='boolean' || ['BORROWING','CONSUMING'].indexOf(group.caseType)<0)throw invError_('Invalid checkout group.');
    var id=invClient_(group),kind=group.caseType+':'+group.requestOnly;
    if(ids[id] || kinds[kind])throw invError_('Duplicate checkout group.');
    ids[id]=true;kinds[kind]=true;
    if(!Array.isArray(group.items))throw invError_('Invalid checkout items.');
    total+=group.items.length;
  });
  if(total>200)throw invError_('Choose at most 200 cart entries.');
}
function invCheckout_(p) {
  return {results:p.groups.map(function(group) {
    try {
      var request=Object.assign({},group,{actor:p.actor,idNumber:p.actor.member.idNumber});
      var result = invSubmit_(request,group.requestOnly);
      return Object.assign({
        clientId:group.clientId, ok:true, outcome:group.requestOnly ? 'pending_review' : 'committed', nextAction:'none'
      }, result);
    } catch(error) {
      return {clientId:group.clientId,ok:false,error:error.message,code:error.code || 'SERVER_ERROR',
        retryable:!error.code, outcome:error.code ? 'rejected' : 'unknown', nextAction:error.code ? 'edit_items' : 'check_status'};
    }
  })};
}
// invCatalog_ has already checked that permanent IDs are unique. Map keeps strict ID types.
function invCheckoutItems_() {
  if (invRuntime_ && invRuntime_.itemsById) return invRuntime_.itemsById;
  var items = new Map();
  invCatalog_().forEach(function(item) { items.set(item.id, item); });
  if (invRuntime_) invRuntime_.itemsById = items;
  return items;
}
function invSubmit_(p, special) {
  if (p.caseType !== 'BORROWING' && p.caseType !== 'CONSUMING') throw invError_('Choose Borrow or Consume. Returns start from History.');
  var eventType = special ? 'SPECIAL_REQUEST' : 'ORDER';
  var replay = invReplay_(p, eventType); if (replay) return replay;
  if (special && p.caseType !== 'BORROWING') throw invError_('Items that require SUS approval can only be borrowed.', 'SPECIAL_BORROW_ONLY');
  var actor = p.actor || invUnverified_(p.idNumber), owner = actor.member.idNumber, items = invCheckoutItems_();
  if (!Array.isArray(p.items) || !p.items.length || p.items.length > 100) throw invError_('Choose between 1 and 100 item entries.');
  var seen = {};
  var lines = p.items.map(function(line) {
    if (!line || typeof line !== 'object' || Array.isArray(line)) throw invError_('Invalid item entry. Refresh your cart.');
    var item = items.get(line.id);
    if (!item) throw invError_('An item changed or was removed. Refresh your cart.');
    var qty = invQty_(line.qty);
    if (item.requiresManualVerification && !special) throw invError_(item.title + ' requires manual verification. Contact SUS; submit these separately as a special request.', 'MANUAL_VERIFICATION_REQUIRED');
    if (special && !item.requiresManualVerification) throw invError_('Only Special Inventory items belong in a special request. Refresh your cart.');
    if (seen[item.id]) throw invError_('Duplicate item entry.'); seen[item.id] = true;
    return {item: item, qty: qty, reason: special ? invText_(line.reason).slice(0,500) : ''};
  }).map(function(entry) {
    var item = entry.item, qty = entry.qty;
    var recordId = 'REC-' + Utilities.getUuid();
    return {recordId: recordId, itemId: item.id, item: item.title, location: item.location, qty: qty, reason: entry.reason};
  });
  var references=invReferences_(special?'SR':p.caseType==='BORROWING'?'BR':'CO',lines.map(function(line){return line.recordId;}));
  lines.forEach(function(line,i){line.reference=references[i];});
  var member = actor.member;
  var event = {ownerKey: actor.ownerKey, verified: actor.verified, accountKind: actor.accountKind, guestCode: actor.guestCode || '', name: member.name, email: member.email, type: eventType, clientId: p.clientId, idNumber: owner, time: new Date().toISOString(), caseType: p.caseType,
    project: invText_(p.project).slice(0, 200), committee: invText_(p.committee).slice(0, 200), lines: lines,
    request: invRequestFingerprint_(p, eventType), result: {requestOnly: !!special, status: special ? 'PENDING' : 'SUBMITTED', logged: lines.length,
      reference:lines.length === 1 ? lines[0].reference : undefined, references:lines.map(function(l) { return l.reference; }),
      recordIds: lines.map(function(l) { return l.recordId; })}};
  return invAppendEvent_(event);
}
function invHistory_() {
  var events = invEvents_(), records = [];
  var returns = {};
  events.forEach(function(e) {
    if (e.type === 'RETURN') { returns[e.borrowId] = (returns[e.borrowId] || 0) + e.qty; return; }
    if (e.type === 'SPECIAL_REQUEST') e.lines.forEach(function(line) {
      records.push({requestOnly:true,reason:line.reason || '',requestStatus:'PENDING',requestedAction:e.caseType,recordId:line.recordId,reference:line.reference,itemId:line.itemId,item:line.item,qty:line.qty,caseType:'SPECIAL_REQUEST',idNum:e.idNumber,ownerKey:e.ownerKey,verified:!!e.verified,accountKind:e.accountKind,guestCode:e.guestCode,name:e.name || '',project:e.project,committee:e.committee,time:e.time,returnable:false});
    });
    if (e.type === 'ORDER') e.lines.forEach(function(line) {
      records.push({ownerKey: e.ownerKey || 'member:' + e.idNumber, verified: !!e.verified, accountKind: e.accountKind || 'MEMBER', guestCode: e.guestCode || '', reference: line.reference || invLookupReference_(e.caseType === 'BORROWING' ? 'BR' : 'CO', line.recordId), recordId: line.recordId, itemId: line.itemId, item: line.item, qty: line.qty, borrowedQty: e.caseType === 'BORROWING' ? line.qty : 0,
        returnedQty: 0, caseType: e.caseType, idNum: e.idNumber, project: e.project, committee: e.committee, time: e.time, returnable: e.caseType === 'BORROWING', name: e.name || '', email: e.email || ''});
    });
  });
  // Preserve the first matching record, including when old rows share an ID.
  // Reviews match only special requests. Corrections match the first record of either kind.
  var first = new Map(), special = new Map();
  records.forEach(function(record) {
    if (!first.has(record.recordId)) first.set(record.recordId, record);
    if (record.requestOnly && !special.has(record.recordId)) special.set(record.recordId, record);
  });
  events.filter(function(e) { return e.type === 'SPECIAL_REVIEW'; }).forEach(function(e) {
    var record = special.get(e.recordId);
    if (record) { record.requestStatus=e.status; record.reviewNote=e.note; record.reviewedBy=e.name; record.reviewedAt=e.time; record.recordRevision=(record.recordRevision || 0)+1; }
  });
  events.filter(function(e) { return e.type.indexOf('RECORD_') === 0; }).forEach(function(e) {
    var record = first.get(e.recordId); if(!record)return;
    if(e.type === 'RECORD_EDIT') { record.qty=e.changes.qty; if(record.caseType==='BORROWING')record.borrowedQty=e.changes.qty; record.project=e.changes.project; record.committee=e.changes.committee; }
    else record.deleted=e.type==='RECORD_DELETE';
    record.recordRevision=(record.recordRevision || 0)+1;
  });
  records.forEach(function(r) {
    r.ownerKey = r.ownerKey || 'member:' + r.idNum;
    r.reference = r.reference || invLookupReference_(r.caseType === 'BORROWING' ? 'BR' : 'CO', r.recordId);
    if (r.requestOnly) {
      r.caseType = r.requestStatus === 'VERIFIED' ? r.requestedAction : 'SPECIAL_REQUEST';
      r.returnable = r.caseType === 'BORROWING';
      r.borrowedQty = r.returnable ? r.qty : 0;
    }
    if (r.caseType === 'BORROWING') {
      r.returnedQty = Number(r.returnedQty || 0) + Number(returns[r.recordId] || 0);
      r.outstandingQty = Math.max(0, Number(r.borrowedQty) - r.returnedQty);
      r.resolved = r.outstandingQty === 0;
    } else r.resolved = !r.requestOnly || r.requestStatus !== 'PENDING';
  });
  return records.sort(function(a, b) { return String(b.time).localeCompare(String(a.time)); });
}
function invReturn_(p) {
  var replay = invReplay_(p, 'RETURN'); if (replay) return replay;
  var actor = p.actor || invUnverified_(p.idNumber), owner = actor.member.idNumber, qty = invQty_(p.qty);
  var records = invHistory_().filter(function(r) { return r.recordId === p.borrowId; });
  if (records.length !== 1) throw invError_('Borrowing record not found. Contact SUS.');
  var rec = records[0];
  if (rec.caseType !== 'BORROWING' || rec.deleted || !rec.returnable || !(invOwns_(actor, rec) || invManagesProject_(actor, rec.project))) throw invError_('Only the borrower, a verified project member or an admin can return this active record.');
  if (qty > rec.outstandingQty) throw invError_('Return exceeds the outstanding quantity. Refresh History.');
  return invAppendEvent_({ownerKey: actor.ownerKey, verified: actor.verified, accountKind: actor.accountKind, guestCode: actor.guestCode || '', name: actor.member.name, email: actor.member.email, reference: invReference_('RT', 'RETURN-' + p.clientId), borrowReference: rec.reference, onBehalfOf: rec.idNum, borrowerName: rec.name || '', type: 'RETURN', clientId: p.clientId, idNumber: owner, borrowId: rec.recordId, qty: qty,
    time: new Date().toISOString(), item: rec.item, project: rec.project, committee: rec.committee,
    request: invRequestFingerprint_(p, 'RETURN'), result: {remaining: rec.outstandingQty - qty}});
}
function invRecordChange_(action, p) {
  var type = action === 'recordEdit' ? 'RECORD_EDIT' : action === 'recordDelete' ? 'RECORD_DELETE' : 'RECORD_RESTORE';
  var replay = invReplay_(p, type); if (replay) return replay;
  var actor = p.actor, rec = invHistory_().find(function(r) { return r.recordId === p.recordId; });
  if (!rec || rec.requestOnly || !invManagesProject_(actor, rec.project)) throw invError_('Verified project membership or admin access is required.', 'FORBIDDEN');
  if ((rec.recordRevision || 0) !== p.expectedRevision) throw invError_('This record changed. Refresh History before continuing.', 'CONFLICT');
  var changes = null;
  if (type === 'RECORD_EDIT') {
    if (!actor.admin || rec.deleted) throw invError_('Only an admin can edit an active record.', 'FORBIDDEN');
    changes = {qty:invQty_(p.changes && p.changes.qty), project:invText_(p.changes && p.changes.project).slice(0,200), committee:invText_(p.changes && p.changes.committee).slice(0,200)};
    if (!changes.project || changes.qty < Number(rec.returnedQty || 0)) throw invError_('Quantity cannot be below confirmed returns and project cannot be blank.');
  } else if (!!rec.deleted === (type === 'RECORD_DELETE')) throw invError_('This record already has that state. Refresh History.', 'CONFLICT');
  return invAppendEvent_({type:type,clientId:p.clientId,idNumber:actor.member.idNumber,ownerKey:actor.ownerKey,verified:true,accountKind:actor.accountKind,name:actor.member.name,email:actor.email,time:new Date().toISOString(),recordId:rec.recordId,project:rec.project,changes:changes,before:{qty:rec.qty,project:rec.project,committee:rec.committee,deleted:!!rec.deleted},request:invRequestFingerprint_(p,type),result:{recordId:rec.recordId,recordRevision:(rec.recordRevision || 0)+1}});
}
function invProjectRecordChange_(e) {
  var record = invHistory_().find(function(r) { return r.recordId === e.recordId; }); if(!record)return;
  var sheet=invSheet_(record.caseType==='BORROWING'?'Borrow':'Consume');
  if(sheet.getMaxColumns()<15)sheet.insertColumnsAfter(sheet.getMaxColumns(),15-sheet.getMaxColumns());
  var header=sheet.getRange(1,15).getValue(); if(header && header!=='History status')throw invError_('History status column is occupied.');
  sheet.getRange(1,15).setValue('History status');
  if(sheet.getLastRow()<2)return;
  sheet.getRange(2,10,sheet.getLastRow()-1,1).getValues().forEach(function(r,i) { if(r[0]!==record.recordId)return;
    if(e.type==='RECORD_EDIT') { sheet.getRange(i+2,3,1,3).setValues([[record.qty,invSafeCell_(record.project),invSafeCell_(record.committee)]]); if(record.caseType==='BORROWING')sheet.getRange(i+2,9).setValue(record.resolved); }
    sheet.getRange(i+2,15).setValue(record.deleted?'Deleted (restorable)':'Active');
  });
}
function invSafeCell_(v) { var s = String(v == null ? '' : v); return /^[=+@-]/.test(s) ? "'" + s : s; }
function invReviewSpecial_(p) {
  var actor = p.actor;
  if (!actor.verified || !actor.admin) throw invError_('Verified SUS admin access required.', 'FORBIDDEN');
  var replay = invReplay_(p, 'SPECIAL_REVIEW'); if (replay) return replay;
  var rec = invHistory_().find(function(r) { return r.recordId === p.recordId && r.requestOnly; });
  if (!rec || rec.requestStatus !== 'PENDING' || (rec.recordRevision || 0) !== p.expectedRevision) throw invError_('Request changed. Refresh History.', 'CONFLICT');
  if (['VERIFIED','DECLINED'].indexOf(p.status) < 0) throw invError_('Choose Verified or Declined.');
  return invAppendEvent_({type:'SPECIAL_REVIEW',clientId:p.clientId,idNumber:actor.member.idNumber,ownerKey:actor.ownerKey,verified:true,name:actor.member.name,time:new Date().toISOString(),recordId:rec.recordId,status:p.status,note:invText_(p.note).slice(0,500),project:rec.project,request:invRequestFingerprint_(p,'SPECIAL_REVIEW'),result:{recordId:rec.recordId,status:p.status}});
}
function invSpecialSheet_() {
  var book=invBook_(), sheet=book.getSheetByName('Special Requests');
  var headers=['Time','Item','Quantity','Requested action','Project','Committee','Account','Name','Status','Request ID','Client ID','Reference','Reviewed by','Reviewed at','Review note'];
  if(!sheet) { sheet=book.insertSheet('Special Requests'); sheet.getRange(1,1,1,headers.length).setValues([headers]); }
  else if(JSON.stringify(sheet.getRange(1,1,1,headers.length).getValues()[0])!==JSON.stringify(headers)) throw invError_('Special Requests headers changed. Contact SUS.', 'SETUP_REQUIRED');
  return sheet;
}
function invProjectSpecial_(e) {
  var sheet=invSpecialSheet_(), rows=sheet.getLastRow()>1?sheet.getRange(2,10,sheet.getLastRow()-1,1).getValues():[];
  if(e.type==='SPECIAL_REQUEST') {var additions=[];e.lines.forEach(function(line) {
    if(rows.some(function(r){return r[0]===line.recordId;}))return;
    additions.push([new Date(e.time),invSafeCell_(line.item),line.qty,e.caseType,invSafeCell_(e.project),invSafeCell_(e.committee),invSafeCell_(e.guestCode || e.idNumber),invSafeCell_(e.name),'PENDING',line.recordId,e.clientId,line.reference,'','','']);
  });invAppendRows_(sheet,additions);}
  else rows.forEach(function(r,i) {if(r[0]===e.recordId) {sheet.getRange(i+2,9).setValue(e.status);sheet.getRange(i+2,13,1,3).setValues([[invSafeCell_(e.name),new Date(e.time),invSafeCell_(e.note)]]);}});
}
function invProjectEvent_(e) {
  if (e.type === 'SPECIAL_REQUEST' || e.type === 'SPECIAL_REVIEW') return invProjectSpecial_(e);
  if (e.type.indexOf('RECORD_') === 0) return invProjectRecordChange_(e);
  var name = e.type === 'RETURN' ? 'Return' : (e.caseType === 'BORROWING' ? 'Borrow' : 'Consume');
  var sheet = invSheet_(name), existing = {};
  if (sheet.getLastRow() > 1) sheet.getRange(2, 10, sheet.getLastRow() - 1, 1).getValues().forEach(function(row) { existing[row[0]] = true; });
  var lines = e.type === 'RETURN' ? [{recordId: 'RETURN-' + e.clientId, item: e.item, qty: e.qty}] : e.lines;
  var additions=[];
  lines.forEach(function(line) {
    if (existing[line.recordId]) return;
    var member = {name: e.name || '', email: e.email || ''};
    additions.push([new Date(e.time), invSafeCell_(line.item), line.qty, invSafeCell_(e.project), invSafeCell_(e.committee), e.idNumber, invSafeCell_(member.name), invSafeCell_(member.email), false, line.recordId, e.borrowId || '', e.clientId, line.reference || e.reference || invReference_(name === 'Return' ? 'RT' : name === 'Borrow' ? 'BR' : 'CO', line.recordId), e.borrowReference || '']);
  });
  invAppendRows_(sheet,additions);
  if (e.type === 'RETURN') {
    var borrow = invSheet_('Borrow');
    var history = invHistory_().find(function(r) { return r.recordId === e.borrowId; });
    if (!history) return;
    if (borrow.getLastRow() > 1) borrow.getRange(2, 10, borrow.getLastRow() - 1, 1).getValues().forEach(function(row, i) { if (row[0] === e.borrowId) borrow.getRange(i + 2, 9).setValue(history.resolved); });
  }
}
function repairInventoryProjections() { return invWithLock_(function() { invEvents_().forEach(invProjectEvent_); }); }
function invGoogleUser_(idToken) {
  if (!idToken) throw invError_('School Google sign-in is required.', 'UNAUTHORIZED');
  var key = PropertiesService.getScriptProperties().getProperty('SUPABASE_PUBLISHABLE_KEY') || MEA_INV.supabasePublishableKey;
  if (!key) throw invError_('Supabase school sign-in has not been configured.', 'SETUP_REQUIRED');
  var response = UrlFetchApp.fetch('https://gxffeavbefmmycmvccsm.supabase.co/auth/v1/user', {
    method: 'get', headers: {apikey: key, Authorization: 'Bearer ' + idToken}, muteHttpExceptions: true});
  var user;
  try { user = JSON.parse(response.getContentText()) || {}; } catch (_) { throw invError_('School identity service unavailable. Try again.', 'AUTH_UNAVAILABLE'); }
  var email = invText_(user.email).toLowerCase();
  var google = (user.identities || []).find(function(i) {
    return (i.provider === 'email' || i.provider === 'google' && i.identity_data && i.identity_data.email_verified === true) && i.identity_data && invText_(i.identity_data.email).toLowerCase() === email;
  });
  if (response.getResponseCode() !== 200 || !user.id || !user.email_confirmed_at || !google || user.banned_until && new Date(user.banned_until).getTime() > Date.now()) throw invError_('Verify your school Google account again.', 'UNAUTHORIZED');
  return {localId: user.id, email: email, displayName: invText_(google.identity_data.full_name || google.identity_data.name || user.user_metadata && user.user_metadata.full_name || email.split('@')[0]).slice(0,200), emailVerified: true};
}
function invIdentity_(idToken) { return invResolveAccount_(idToken); }
function invValidateDraft_(draft) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw invError_('Invalid cart draft.');
  if (!draft.cart || typeof draft.cart !== 'object' || Array.isArray(draft.cart) || Object.keys(draft.cart).length > 200) throw invError_('Invalid cart entries.');
  var cart = {}, catalog = invCatalog_(), itemMap = {};
  catalog.forEach(function(i) { itemMap[i.id] = i; });
  Object.keys(draft.cart).forEach(function(k) {
    var l = draft.cart[k];
    if (!l || !l.item || !itemMap[l.item.id] || ['BORROWING', 'CONSUMING'].indexOf(l.action) < 0 || k !== JSON.stringify([l.item.id, l.action])) throw invError_('Refresh your cart before syncing.');
    var item = itemMap[l.item.id];
    cart[k] = {item: {id: item.id, stableId: true, inventorySection:item.inventorySection, requiresManualVerification:item.requiresManualVerification, title: item.title, location: item.location, category: item.category, notes: item.notes, qtyDisplay: item.qty, qtyAvailable: /^\d+$/.test(item.qty) ? Number(item.qty) : null}, qty: invQty_(l.qty), action: l.action, reason: invText_(l.reason).slice(0,500)};
    if (l.clientId) cart[k].clientId = invText_(l.clientId);
  });
  return {cart: cart, project: invText_(draft.project).slice(0, 200), committee: invText_(draft.committee).slice(0, 200)};
}
function invDraft_(action, identity, p) {
  var s = invSheet_(MEA_INV.drafts), rows = invRows_(MEA_INV.drafts), index = rows.findIndex(function(row) { return row[0] === identity.uid; });
  // UID is the verified draft owner; member linkage may legitimately change.
  var revision = index < 0 ? 0 : Number(rows[index][2]);
  if (action === 'cartRead') return {revision: revision, draft: index < 0 ? {cart: {}, project: '', committee: ''} : JSON.parse(rows[index][3])};
  if (p.expectedRevision !== revision) throw invError_('Cart changed on another device.', 'CONFLICT');
  var draft = invValidateDraft_(p.draft), json = JSON.stringify(draft);
  if (json.length > 45000) throw invError_('Cart is too large to sync.');
  var row = [identity.uid, identity.member.idNumber, revision + 1, json, new Date()];
  if (index < 0) s.appendRow(row); else s.getRange(index + 2, 1, 1, 5).setValues([row]);
  return {revision: revision + 1};
}

function invMemberById_(id) {
  var book = invOpenBook_(PropertiesService.getScriptProperties().getProperty('TRACKER_SPREADSHEET_ID') || MEA_INV.tracker);
  var sheet = book.getSheetByName('MAIN'); if (!sheet) return {name: '', email: ''};
  var matches = invTrackerTable_('MAIN',sheet).filter(function(row) { return invText_(row[1]) === id; });
  return matches.length === 1 ? {name: invText_(matches[0][2]), email: invText_(matches[0][0])} : {name: '', email: ''};
}
// Email branding: the transparent app logo and Drive footer are embedded inline.
var MEA_INV_EMAIL = {
  headerLogoUrl: 'https://david-gy.github.io/mea-id/brand/mea-logo-lightgray.png',
  footerDriveFileId: '1KbalbvA4piUn6cjzF-AMVTE1ZzAW05uR',
  accent: '#004445'
};

function invEmailEscape_(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function(ch) {
    return {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[ch];
  });
}

function invEmailImages_() {
  if(invRuntime_ && invRuntime_.images)return invRuntime_.images;
  var images = {
    meaHeader: UrlFetchApp.fetch(MEA_INV_EMAIL.headerLogoUrl).getBlob(),
    meaFooter: DriveApp.getFileById(MEA_INV_EMAIL.footerDriveFileId).getBlob()
  };
  if(invRuntime_)invRuntime_.images=images;return images;
}

function invEmailDate_(value) {
  var date = value instanceof Date ? value : new Date(value);
  if (isNaN(date.getTime())) return invEmailEscape_(value);
  return Utilities.formatDate(date, Session.getScriptTimeZone(), 'MMMM d, yyyy, h:mm a');
}

function invEmailItemsHtml_(lines) {
  return (lines || []).map(function(line) {
    var reference = line.reference || '';
    return '<tr><td style="padding:5px 0;color:#333;">' +
      (reference ? '<span style="color:#647575;">' + invEmailEscape_(reference) + ' &nbsp;·&nbsp; </span>' : '') +
      invEmailEscape_(line.item) + '</td><td align="right" style="padding:5px 0 5px 12px;white-space:nowrap;color:#333;">&times; ' +
      invEmailEscape_(line.qty) + '</td></tr>';
  }).join('');
}

function invEmailReceiptBox_(event, action, lines) {
  var account = event.accountKind === 'GUEST' ? 'Guest ' + (event.guestCode || '') : 'Member';
  var rows = '<p style="margin:0 0 10px;color:' + MEA_INV_EMAIL.accent + ';font-size:13px;letter-spacing:.5px;">MEA INVENTORY ' + invEmailEscape_(action.toUpperCase()) + ' RECEIPT</p>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">' + invEmailItemsHtml_(lines) + '</table>' +
    '<div style="height:1px;background:#dce9e7;margin:14px 0;"></div>' +
    '<p style="margin:0 0 6px;">Project/Dept: ' + invEmailEscape_(event.project) + '</p>' +
    '<p style="margin:0 0 6px;">Account: ' + invEmailEscape_(account) + '</p>';
  if (event.type === 'RETURN') {
    rows += '<p style="margin:0 0 6px;">Original borrow: ' + invEmailEscape_(event.borrowReference || '') + '</p>' +
      '<p style="margin:0 0 6px;">Remaining quantity: ' + invEmailEscape_(event.result && event.result.remaining != null ? event.result.remaining : '') + '</p>';
  }
  rows += '<p style="margin:0 0 6px;">Committee: ' + invEmailEscape_(event.committee) + '</p>' +
    '<p style="margin:0;">Date: ' + invEmailDate_(event.time) + '</p>';
  if (event.acceptance) rows += '<div style="height:1px;background:#dce9e7;margin:14px 0;"></div><p style="margin:0 0 6px;"><strong>Verified by: ' + invEmailEscape_(event.verifier) + '</strong></p><p style="margin:0 0 6px;"><strong>Verifier notes</strong></p><p style="margin:0;">' + invEmailEscape_(event.note || 'No notes added.').replace(/\r?\n/g, '<br>') + '</p>';
  return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0 20px;border-collapse:separate;border-spacing:0;">' +
    '<tr><td style="background:#f0f7f6;border-left:4px solid ' + MEA_INV_EMAIL.accent + ';border-radius:0 9px 9px 0;padding:16px 20px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.65;color:#333;">' + rows + '</td></tr></table>';
}

function invEmailBaseHtml_(event, action, lines, intro) {
  var name = event.name || 'there';
  var id = event.idNumber || '';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0;padding:0;background:#f4f7f7;color:#333;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.65;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f7f7;padding:24px 10px;"><tr><td align="center">' +
    '<table role="presentation" width="660" cellpadding="0" cellspacing="0" style="width:100%;max-width:660px;background:#fff;border-radius:12px;overflow:hidden;border-collapse:separate;border-spacing:0;">' +
    '<tr><td style="padding:24px 40px;background:#004445;"><img src="cid:meaHeader" alt="MEA" width="160" style="display:block;width:160px;max-width:100%;height:auto;border:0;"></td></tr>' +
    '<tr><td style="padding:30px 40px 28px;">' +
    '<p style="margin:0;color:' + MEA_INV_EMAIL.accent + ';font-size:15px;line-height:1.5;">' + invEmailEscape_(name) + '</p>' +
    '<p style="margin:2px 0 22px;color:#999;font-size:13px;line-height:1.5;">' + invEmailEscape_(id) + '</p>' +
    '<p style="margin:0 0 16px;">Hi ' + invEmailEscape_(name) + ',</p>' +
    '<p style="margin:0 0 16px;">' + intro + '</p>' +
    invEmailReceiptBox_(event, action, lines) +
    '<p style="margin:0 0 16px;">If anything looks wrong, contact the <strong style="color:' + MEA_INV_EMAIL.accent + ';">SUS team</strong>.</p>' +
    '<p style="margin:0;">— MEA Inventory</p>' +
    '</td></tr>' +
    '<tr><td><img src="cid:meaFooter" alt="MEA" width="660" style="display:block;width:100%;max-width:660px;height:auto;border:0;"></td></tr>' +
    '</table></td></tr></table></body></html>';
}

function invEmailPlainText_(event, action, lines, intro) {
  var account = event.accountKind === 'GUEST' ? 'Guest ' + (event.guestCode || '') : 'Member';
  var text = 'Hi ' + (event.name || 'there') + ',\n\n' + intro + '\n\n' +
    lines.map(function(line) { return (line.reference || event.reference || '') + ' ' + line.item + ' × ' + line.qty; }).join('\n') +
    '\n\nProject/Dept: ' + event.project + '\nAccount: ' + account;
  if (event.type === 'RETURN') text += '\nOriginal borrow: ' + (event.borrowReference || '') + '\nRemaining quantity: ' + (event.result && event.result.remaining != null ? event.result.remaining : '');
  if (event.acceptance) text += '\n\nVerified by: ' + event.verifier + '\nVerifier notes:\n' + (event.note || 'No notes added.');
  return text + '\nCommittee: ' + event.committee + '\nDate: ' + invEmailDate_(event.time) + '\n\nIf anything looks wrong, contact the SUS team.\n— MEA Inventory';
}

function invSpecialAcceptanceReceipt_(review, beforeSend) {
  var request = invEvents_().find(function(e) { return e.type === 'SPECIAL_REQUEST' && e.lines.some(function(l) { return l.recordId === review.recordId; }); });
  if (!request || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(request.email || '')) throw invError_('Requester email is unavailable.');
  var line = request.lines.find(function(l) { return l.recordId === review.recordId; });
  var receipt = Object.assign({}, request, {time:review.time, acceptance:true, verifier:review.name, note:review.note});
  var intro = 'Your special request has been accepted. Please follow the verifier’s notes below.';
  var text = invEmailPlainText_(receipt, 'Special request accepted', [line], intro);
  var options = {name:'MEA Inventory', htmlBody:invEmailBaseHtml_(receipt, 'Special request accepted', [line], intro), inlineImages:invEmailImages_()};
  if (beforeSend) beforeSend();
  GmailApp.sendEmail(request.email, 'MEA Inventory — Special request accepted · ' + line.reference, text, options);
  review.result.emailStatus = 'SENT';
}
function invReceipt_(event, beforeSend) {
  if (event.type === 'SPECIAL_REQUEST') return;
  if (event.type === 'SPECIAL_REVIEW') { if(event.status === 'VERIFIED')invSpecialAcceptanceReceipt_(event, beforeSend); return; }
  if (event.type.indexOf('RECORD_') === 0) return;
  var member = event.verified ? {name:event.name,email:event.email} : invRuntime_ && invRuntime_.actor && invRuntime_.actor.member.idNumber===event.idNumber ? invRuntime_.actor.member : invMemberById_(event.idNumber);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(member.email)) return;
  event.name = member.name || event.name || 'there';
  event.idNumber = event.idNumber || '';
  var action = event.type === 'RETURN' ? 'Return' : event.caseType === 'BORROWING' ? 'Borrow' : 'Consume';
  var lines = event.type === 'RETURN' ? [{reference: event.reference || '', item: event.item, qty: event.qty}] : (event.lines || []);

  // ==================== BORROW EMAIL TEMPLATE: START ====================
  var htmlBody;
  if (action === 'Borrow') {
    htmlBody = invEmailBaseHtml_(event, action, lines, 'This email confirms your MEA Inventory borrow request.');
  // ===================== BORROW EMAIL TEMPLATE: END =====================

  // =================== CONSUME EMAIL TEMPLATE: START ==================
  } else if (action === 'Consume') {
    htmlBody = invEmailBaseHtml_(event, action, lines, 'This email confirms your MEA Inventory consumption request.');
  // ==================== CONSUME EMAIL TEMPLATE: END ===================

  // ==================== RETURN EMAIL TEMPLATE: START ==================
  } else {
    htmlBody = invEmailBaseHtml_(event, action, lines, 'This email confirms your MEA Inventory return.');
  }
  // ===================== RETURN EMAIL TEMPLATE: END ====================

  var inlineImages = invEmailImages_();
  var plainText = invEmailPlainText_(event, action, lines,
    action === 'Borrow' ? 'This email confirms your MEA Inventory borrow request.' :
    action === 'Return' ? 'This email confirms your MEA Inventory return.' : 'This email confirms your MEA Inventory consumption request.');
  if (beforeSend) beforeSend();
  GmailApp.sendEmail(member.email, 'MEA Inventory Receipt — ' + action, plainText, {
    name: 'MEA Inventory', htmlBody: htmlBody, inlineImages: inlineImages
  });
}
