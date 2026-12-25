/* Injected by tests/serve-preview.js only. Never load this script in a release.
 * Fictional records exercise the same screens and client requests as the PWA.
 * No requests reach the network, including sign-in and ID moves. */
(() => {
  'use strict';
  if (!['localhost','127.0.0.1'].includes(location.hostname) && location.protocol !== 'file:') throw Error('Local preview only');
  if (location.protocol === 'file:') {
    // Browsers can share storage across local files. Reset only this demo's data.
    const backing = window.localStorage, prefix='suscart-preview:';
    const keys = () => Object.keys(backing).filter(k => k.startsWith(prefix)).map(k=>k.slice(prefix.length));
    Object.defineProperty(window,'localStorage',{value:{
      get length() {return keys().length;},
      key: index=>keys()[index] ?? null,
      getItem: k=>backing.getItem(prefix+k),
      setItem: (k,v)=>backing.setItem(prefix+k,v),
      removeItem: k=>backing.removeItem(prefix+k)
    }});
  }
  const params = new URLSearchParams(location.search);
  const roles = {
    member: ['Member', '260101', 'Mika Reyes', 'NONE', []],
    guest: ['Guest', 'guest:sample', 'Alex Cruz', 'NONE', []],
    project: ['Project lead', '260102', 'Sam Rivera', 'NONE', ['STEPS','MEA CARES']],
    tracker: ['ID tracker', '260103', 'Bea Santos', 'TRACKER', ['SUS']],
    dashboard: ['Dashboard viewer', '260104', 'Nico Ramos', 'DASHBOARD', ['SUS']],
    admin: ['SUS admin', '260105', 'Andrea Lim', 'ADMIN', ['SUS','STEPS','TEDx','MEA CARES','FIESTA']],
    idAdmin: ['Admin · ID only', '260107', 'Alma Gomez', 'ADMIN', ['MEA CARES']],
    id: ['ID only', '260106', 'Luis Torres', 'NONE', ['STEPS']],
    login: ['Sign in', '', '', 'NONE', []]
  };
  const requested = params.get('as');
  if (requested) sessionStorage.setItem('preview-clean',params.has('clean') ? '1' : '0');
  const clean = params.has('clean') || sessionStorage.getItem('preview-clean') === '1';
  const isTracker = location.pathname.endsWith('id-tracker.html');
  const actorRole = Object.keys(roles).find(k => roles[k][1] === params.get('id'));
  const role = Object.hasOwn(roles, requested) ? requested : isTracker && actorRole || sessionStorage.getItem('preview-role') || 'member';
  const [label, idNumber, name, level, projects] = roles[role];
  // Tracker-only and Dashboard-only are levels on the ID lookup route.
  // The school account response returns ADMIN or NONE.
  const verified = !['id','idAdmin','login','dashboard','tracker'].includes(role);
  const admin = role === 'admin';
  const guest = role === 'guest';
  const who = {idNumber, name, level, accountKind: guest ? 'GUEST' : 'MEMBER', verified, found: true,
    ...(guest ? {guestCode:'G-2192'} : {}),
    ...(verified ? {googleUid:'fixture-'+role,email:name.split(' ')[0].toLowerCase()+'@student.ateneo.edu'} : {})};
  const now = n => new Date(Date.now()-n*60*1000).toISOString();
  const parse = (key, fallback) => { try { return JSON.parse(localStorage.getItem('preview:'+key)) || fallback; } catch (_) { return fallback; } };
  const save = (key, value) => localStorage.setItem('preview:'+key, JSON.stringify(value));
  const previous = sessionStorage.getItem('preview-role');
  sessionStorage.setItem('preview-role',role);
  localStorage.setItem('mea_cfg2',JSON.stringify({url:'https://tracker.invalid/exec'}));
  localStorage.setItem('mea_inventory_url','https://inventory.invalid/exec');
  if (previous !== role || isTracker || !localStorage.getItem('mea_login_v1')) {
    if (idNumber) localStorage.setItem('mea_login_v1', JSON.stringify(who));
    else localStorage.removeItem('mea_login_v1');
    localStorage.setItem('mea_google_signed_out',JSON.stringify(!verified));
  }
  const inventory = [
    ['markers','Whiteboard Markers',18,'Steel Cabinet A','Stationery','Return the markers with their caps on.'],
    ['tape','Masking Tape',9,'Supply Shelf 2','Adhesives','One roll per unit.'],
    ['radio','Walkie Talkie',6,'Brown Cabinet','FIN','Check the battery and return the charging dock.',true],
    ['scissors','Scissors',12,'Steel Cabinet B','Tools','Store in the top drawer.'],
    ['cord','Extension Cord',7,'Equipment Rack','Electronics','Three sockets, 5 m.'],
    ['clips','Binder Clips','2 packs','Steel Cabinet A','Stationery','Medium clips. Ask SUS for individual pieces.'],
    ['ids','MEA IDs','*','SUS Desk','SUS','Coordinate the handover with SUS.',true],
    ['paper','A4 Copy Paper',250,'Supply Shelf 1','Paper','Count individual sheets.'],
    ['speaker','Portable Speaker',2,'Equipment Rack','SUS','Includes a charging cable.',true],
    ['tags','Name Tags',48,'Supply Shelf 2','Events',''],
    ['folder','Document Folders',24,'Steel Cabinet B','Stationery',''],
    ['cable','USB-C to HDMI Adapter',3,'Equipment Rack','Electronics',''],
    ['glue','Glue Sticks',0,'Steel Cabinet A','Adhesives','Confirm a restock with SUS.'],
    ['signs','Directional Signs','*','Storage Bin 4','Events','Blue and white signs.'],
    ['pads','Sticky Notes',22,'Steel Cabinet A','Stationery','Assorted colors.'],
    ['pins','Safety Pins',32,'Steel Cabinet B','Tools',''],
    ['pens','Ballpoint Pens',17,'Steel Cabinet A','Stationery','Black ink.'],
    ['lanyards','Event Lanyards',60,'Storage Bin 4','Events',''],
    ['board','Portable Whiteboard',1,'Supply Shelf 1','Events','Includes a collapsible stand.'],
    ['stapler','Stapler',4,'Steel Cabinet B','Tools','']
  ].map(([id,title,qty,location,category,notes,special],i) => ({
    id,title,qty:String(qty),location,category,notes,itemCode:'IT-'+(107+i),
    ...(special ? {inventorySection:'Special Inventory',requiresManualVerification:true} : {})
  }));
  const stocked = id => inventory.find(item => item.id===id);
  function entry(recordId, itemId, qty, project, extras={}) {
    return {recordId,itemId,item:stocked(itemId).title,qty,reference:recordId,idNum:idNumber,name,
      accountKind:who.accountKind,caseType:'BORROWING',committee:'Logistics',project,returnedQty:0,
      time:now(24*60),recordRevision:0,...extras};
  }
  const ownProject = guest ? 'Personal' : 'STEPS';
  const initial = [
    entry('SR-062','radio',2,ownProject,{time:now(43),requestOnly:true,requestStatus:'PENDING',requestedAction:'BORROWING',reason:'For the registration team during check-in.'}),
    entry('BR-147','markers',4,ownProject,{time:now(6*60),returnedQty:1}),
    entry('BR-139','cord',1,'Personal',{time:now(2800),committee:'Study group'}),
    entry('CO-131','tape',2,ownProject,{time:now(5200),caseType:'CONSUMING'}),
    entry('BR-118','scissors',3,ownProject,{time:now(13000),returnedQty:3}),
    entry('BR-091','folder',3,ownProject,{time:now(19000),deleted:true}),
    entry('BR-122','board',1,'STEPS',{time:now(900),idNum:'260117',name:'Chris Flores',accountKind:'MEMBER'}),
    entry('SR-059','speaker',1,'SUS',{time:now(1690),idNum:'260118',name:'Elle Tan',accountKind:'MEMBER',requestOnly:true,requestStatus:'PENDING',requestedAction:'BORROWING',reason:'For the project orientation.'})
  ];
  const source = parse(role,{records:initial,number:150,receipts:{},revision:0,draft:{cart:{},project:'Personal',committee:''}});
  const members = [
    ['Mika Reyes','INVENTORY','STEPS,MEA CARES'],['Sam Rivera','WITH_PROJECT','STEPS'],['Bea Santos','DEPLOYED','SUS,STEPS'],
    ['Nico Ramos','DEPLOYED','SUS,MEA CARES'],['Andrea Lim','DEPLOYED','SUS'],['Luis Torres','NEEDS_PRINTING','STEPS'],
    ['Alma Gomez','INVENTORY','MEA CARES'],['Isa Velasco','DEPLOYED','FIESTA,STEPS'],['Jo Ramos','DEPLOYED','FIESTA'],
    ['Pat Castillo','MISSING','TEDx'],['Mari Diaz','DEPLOYED','TEDx'],['Kai Garcia','WITH_PROJECT','MEA CARES,STEPS'],
    ['Angela Santos','DEPLOYED','STEPS,MEA CARES'],['Chloe Lim','INVENTORY','STEPS'],['Dani Cruz','DEPLOYED','MEA CARES'],
    ['Gabe Lao','DEPLOYED','FIESTA,STEPS'],['Chris Flores','DEPLOYED','STEPS'],['Elle Tan','NOT_REQUIRED','SUS']
  ].map(([fullName,state,teams],i) => ({fullName,idNumber:String(260101+i),department:['FIN','SUS','MCD','EXT'][i%4],state,requiresId:state!=='NOT_REQUIRED',projects:teams.split(',')}));
  const events = [members[2],members[0],members[1],members[6],members[7]].map((m,i)=>({
    eventId:'evt-'+(5-i),serverTimestamp:now([6,18,34,160,291][i]),actorName:i%2?'Andrea Lim':'Bea Santos',
    actionType:'ID move',targetName:m.fullName,targetId:m.idNumber,project:m.projects[0],
    result:'Success',previousState:m.state==='INVENTORY'?'WITH_PROJECT':'INVENTORY',newState:m.state,details:''
  }));
  const ops = parse('operations',{members,events,acks:{}});
  function hydrate(record) {
    const r={...record};
    const manage=verified && (admin || projects.includes(r.project));
    if (r.requestOnly) r.caseType=r.requestStatus==='VERIFIED' ? r.requestedAction : 'SPECIAL_REQUEST';
    if (r.caseType==='BORROWING') {
      r.borrowedQty=r.qty;
      r.outstandingQty=r.qty-r.returnedQty;
      r.resolved=r.outstandingQty===0;
    } else r.resolved=!r.requestOnly || r.requestStatus!=='PENDING';
    r.returnable=r.caseType==='BORROWING' && !r.resolved && !r.deleted;
    return {...r,canReturn:r.returnable && (r.idNum===idNumber || manage),canEdit:admin && !r.requestOnly,
      canDelete:manage && !r.requestOnly,canReview:admin && r.requestStatus==='PENDING'};
  }
  const forbidden = {ok:false,code:'FORBIDDEN',retryable:false,error:'This account cannot open these records.'};
  const reject = error => ({ok:false,code:'INVALID',retryable:false,error});
  function execute(action, p) {
    if (action==='inventory') return {ok:true,items:preview.empty?[]:inventory};
    if (action==='login') {
      const found = p.id === roles.id[1];
      if (found && role!=='id') {
        const enter = event => {
          if (event.detail.view==='login') return;
          document.removeEventListener('mea:viewchange',enter);
          navigate('id');
        };
        document.addEventListener('mea:viewchange',enter);
      }
      return {ok:true,found,name:roles.id[2],idNumber:p.id,level:'NONE'};
    }
    if (action==='googleMember') return {ok:true,member:who,account:{uid:who.googleUid,admin,projects}};
    if (action==='cartRead') return {ok:true,revision:source.revision,draft:source.draft};
    if (action==='cartWrite') {
      if (p.expectedRevision!==source.revision) return {ok:false,code:'CONFLICT',error:'A newer cart is available.'};
      source.draft=p.draft;
      return {ok:true,revision:++source.revision};
    }
    if (action==='history') {
      const scope = p.scope;
      if (scope==='officer' && !admin || scope==='project' && p.project && !admin && !projects.includes(p.project)) return forbidden;
      const rows=source.records.filter(r=>scope==='officer' || (scope==='project'? r.project===p.project : r.idNum===p.idNumber));
      return {ok:true,records:rows.map(hydrate),projects,admin};
    }
    if (action==='checkout') return {ok:true,results:p.groups.map(group=>{
      const {clientId,caseType,requestOnly,project,committee}=group;
      if (source.receipts[clientId]) return source.receipts[clientId];
      if (preview.rejectConsume && caseType==='CONSUMING') return {clientId,...reject('This line needs a different method.')};
      if (group.items.some(line=>!stocked(line.id) || (stocked(line.id).requiresManualVerification && caseType!=='BORROWING'))) return {clientId,...reject('Check the current catalog.')};
      let reference;
      for (const line of group.items) {
        reference=(requestOnly?'SR':caseType==='BORROWING'?'BR':'CO')+'-'+(++source.number);
        source.records.unshift(entry(reference,line.id,line.qty,project,{idNum:p.idNumber,committee,caseType,time:now(0),
          ...(requestOnly?{requestOnly,reason:line.reason,requestStatus:'PENDING',requestedAction:caseType}:{})}));
      }
      return source.receipts[clientId]={ok:true,clientId,reference,logged:group.items.length,requestOnly};
    })};
    if (['returnItems','recordDelete','recordRestore','recordEdit','specialRequestReview'].includes(action)) {
      if (source.receipts[p.clientId]) return source.receipts[p.clientId];
      const row=source.records.find(r=>r.recordId===(p.borrowId || p.recordId));
      if (!row) return forbidden;
      const allowed=hydrate(row);
      if(action==='returnItems') {
        if (!allowed.canReturn || p.qty>allowed.outstandingQty) return forbidden;
        row.returnedQty+=p.qty;
      } else if (row.recordRevision!==p.expectedRevision) return reject('This record changed. Refresh history.');
      else if (action==='specialRequestReview' && allowed.canReview) Object.assign(row,{requestStatus:p.status,reviewNote:p.note});
      else if (action==='recordEdit' && allowed.canEdit && p.changes.qty>=row.returnedQty) Object.assign(row,p.changes);
      else if (['recordDelete','recordRestore'].includes(action) && allowed.canDelete) row.deleted=action==='recordDelete';
      else return forbidden;
      row.recordRevision++;
      return source.receipts[p.clientId]={ok:true,emailStatus:p.status==='VERIFIED'?(preview.failEmail?'FAILED':'SENT'):'SKIPPED'};
    }
    if (action==='maintenanceStatus' && admin) return {ok:true,receipts:{enabled:true,journalRowsPending:2,uncertain:0,failed:1},lastReconciliation:{at:now(78),missing:2,repaired:2,conflicts:0}};
    if (action==='access') return {ok:true,name,level,idNumber,allowed:p.id===idNumber && level!=='NONE'};
    if (action==='meansList') return {ok:true,members:ops.members.map(m=>({id:m.idNumber,name:m.fullName}))};
    if (action==='moveTracker') {
      if (ops.acks[p.moveId]) return {...ops.acks[p.moveId],status:'replayed'};
      const m=ops.members.find(m=>m.idNumber===String(p.data));
      if (!m || !(level==='ADMIN'||level==='TRACKER')) return {ok:false,moveId:p.moveId,status:'rejected',error:'Unknown sample ID. Use 260101 through 260118.'};
      const previousState=m.state;
      m.state=p.sheet==='W/Proj'?'WITH_PROJECT':p.sheet;
      ops.events.unshift({eventId:p.moveId,serverTimestamp:now(0),actionType:'ID move',targetId:m.idNumber,targetName:m.fullName,
        actorName:name,previousState,newState:m.state,result:'Success'});
      return ops.acks[p.moveId]={ok:true,moveId:p.moveId,destination:m.state,status:'accepted'};
    }
    if (action==='dashboardData' || action==='activity') {
      if (level!=='ADMIN' && level!=='DASHBOARD') return forbidden;
      if (action==='dashboardData') return {ok:true,members:ops.members,generatedAt:now(0),revision:ops.events.length};
      const cursor=ops.events.findIndex(e=>e.eventId===p.cursor);
      return {ok:true,events:cursor<0?ops.events:ops.events.slice(0,cursor),nextCursor:ops.events[0]?.eventId || ''};
    }
    throw Error('Request blocked by the local preview.');
  }
  const preview=window.rolePreview={role,requests:[],delay:0,rejectConsume:false,failEmail:false,empty:false,offline:false,inventory,source,ops};
  window.fetch = async (url, options={}) => {
    if (preview.offline || !navigator.onLine) throw new TypeError('Sample connection is offline.');
    const dest=new URL(url,location.href);
    const p={...Object.fromEntries(dest.searchParams),...JSON.parse(options.body||'{}')};
    const action=p.action;
    preview.requests.push({action,p});
    if (preview.delay) await new Promise(resolve=>setTimeout(resolve,preview.delay));
    const result=dest.pathname.endsWith('/auth/v1/settings') ? {external:{google:preview.googleEnabled!==false}} : execute(action,p);
    save(role,source); save('operations',ops);
    if (action && preview.dropOnce===action) {preview.dropOnce=''; throw new TypeError('Sample confirmation lost.');}
    return new Response(JSON.stringify(result),{headers:{'content-type':'application/json'}});
  };
  const navigate = as => { location.href='index.html?as='+encodeURIComponent(as)+(clean?'&clean=1':''); };
  let signedIn=verified;
  window.supabase={createClient:()=>({auth:{
    getSession:async()=>({data:{session:signedIn?{user:{id:who.googleUid},access_token:'sample'}:null}}),
    signInWithOAuth:async()=>{navigate('member');return {};},
    signOut:async()=>{signedIn=false;return {};},
    onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})
  }})};
  document.addEventListener('DOMContentLoaded',()=>{
    if (clean) return;
    const bar=document.createElement('aside');
    bar.id='sample-bar';
    bar.setAttribute('aria-label','Preview settings');
    bar.innerHTML='<span>Sample data</span><select aria-label="Preview role">'+Object.entries(roles).map(([value,[text]])=>
      '<option value="'+value+'">'+text+'</option>').join('')+'</select><button type="button">Reset</button>';
    const select=bar.querySelector('select');
    select.value=role;
    select.onchange=()=>navigate(select.value);
    bar.querySelector('button').onclick=()=>{
      for(let i=localStorage.length-1;i>=0;i--) {
        const key=localStorage.key(i);
        if (/^(preview:|mea_)/.test(key)) localStorage.removeItem(key);
      }
      sessionStorage.removeItem('preview-role');
      navigate(role);
    };
    const css=document.createElement('style');
    css.textContent='#sample-bar{display:flex;justify-content:center;align-items:center;gap:10px;padding:5px 8px;background:#fce8aa;color:#3d3624;font:600 12px/1.4 system-ui;position:relative;z-index:2}#sample-bar button,#sample-bar select{border:1px solid #958153;padding:3px 7px;color:#3d3624;background:#fff8e7;font:inherit;min-height:28px;width:auto;border-radius:6px;cursor:pointer;color-scheme:light}#sample-bar select{max-width:47vw}';
    document.head.append(css);
    document.body.prepend(bar);
    if (role==='login') document.getElementById('login-id-input').placeholder='Try 260106';
    if (isTracker) document.getElementById('manualInput').placeholder='Try 260101';
    document.addEventListener('mea:viewchange',event=>{
      if (event.detail.view==='login') {
        document.getElementById('login-id-input').placeholder='Try 260106';
        select.value='login';
      } else select.value=role;
    });
  });
})();
