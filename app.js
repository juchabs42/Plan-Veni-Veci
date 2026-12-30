const { createClient } = window.SupabaseLite;

const PLAN_URL = './plan.enc.json';
const KEY_STORE = 'andorre-plan-key-v1';
const PLAN_CACHE = 'andorre-plan-v1';
const ROUTINE_KEY = 'andorre-routine-v1';
const LOCAL_KEY = 'veni-vici-local-sessions-v1';
const CACHE_KEY = 'veni-vici-cache-sessions-v1';
const INSTALL_DISMISS_KEY = 'veni-vici-install-dismissed-v1';
const STATUS_LABELS = { planned: 'Prévue', done: 'Faite', skipped: 'Sautée' };
const DAY_NAMES = ['Dimanche','Lundi','Mardi','Mercredi','Jeudi','Vendredi','Samedi'];

const state = {
  plan: null,
  sessions: [],
  currentDate: localISO(new Date()),
  selectedWeek: 1,
  supabase: null,
  user: null,
  demoMode: false,
  offline: !navigator.onLine,
  installPrompt: null,
  currentView: 'todayView',
  accessMode: 'unknown',
  ownerId: null,
  locked: false,
  checkedAt: 0,
  updating: false
};

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
function formatInstructions(text){
  const lines=String(text||'').split('\n').map(l=>l.trim()).filter(Boolean);
  let html='', list=null, inSection=false;
  const closeList=()=>{ if(list){ html+=`</${list}>`; list=null; } };
  const closeSection=()=>{ closeList(); if(inSection){ html+='</div>'; inSection=false; } };
  for(const line of lines){
    const head=line.match(/^([A-ZÀÂÄÇÉÈÊËÎÏÔÖÙÛÜ0-9][A-ZÀÂÄÇÉÈÊËÎÏÔÖÙÛÜ0-9 '’()×\-–\/,.]{2,}?)\s*:\s*(.*)$/);
    const bullet=line.match(/^[•\-]\s*(.*)$/);
    const step=line.match(/^(\d+)[.)]\s+(.*)$/);
    if(head && head[1].replace(/[^A-ZÀ-Ü]/g,'').length>=3){
      closeSection();
      html+=`<div class="instr-section"><div class="instr-head">${esc(head[1])}</div>`; inSection=true;
      if(head[2]) html+=`<div class="instr-line">${esc(head[2])}</div>`;
    } else if(bullet){
      if(list!=='ul'){ closeList(); html+='<ul class="instr-list">'; list='ul'; }
      html+=`<li>${esc(bullet[1])}</li>`;
    } else if(step){
      if(list!=='ol'){ closeList(); html+='<ol class="instr-list">'; list='ol'; }
      html+=`<li>${esc(step[2])}</li>`;
    } else {
      closeList(); html+=`<div class="instr-line">${esc(line)}</div>`;
    }
  }
  closeSection();
  return html;
}

function localISO(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth()+1).padStart(2,'0');
  const d = String(date.getDate()).padStart(2,'0');
  return `${y}-${m}-${d}`;
}
function parseISO(s){ const [y,m,d]=s.split('-').map(Number); return new Date(y,m-1,d); }
function isStandalone(){ return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone===true; }
function isiOS(){ return /iphone|ipad|ipod/i.test(navigator.userAgent); }
function isMobile(){ return window.matchMedia('(max-width: 820px)').matches; }
function installCardDismissed(){ return localStorage.getItem(INSTALL_DISMISS_KEY)==='1'; }
function dismissInstallCard(){ localStorage.setItem(INSTALL_DISMISS_KEY,'1'); updateInstallUI(); }
function addDays(s,n){ const d=parseISO(s); d.setDate(d.getDate()+n); return localISO(d); }
function formatDate(s, opts={weekday:'long',day:'numeric',month:'long'}){ return new Intl.DateTimeFormat('fr-FR',opts).format(parseISO(s)); }
function slotLabel(slot){ return slot === 'am' ? 'Matin' : 'Soir'; }
function num(v){ const n=Number(v); return Number.isFinite(n) ? n : 0; }
function sortSessions(a,b){ const order={am:0,pm:1}; return a.scheduled_date.localeCompare(b.scheduled_date) || (order[a.slot]??9)-(order[b.slot]??9) || (a.time_label||'').localeCompare(b.time_label||''); }
function planDay(date){ return state.plan?.days?.find(d => d.date === date) || null; }
function weekForDate(date){ const d=planDay(date); if(d) return d.week; const start=parseISO(state.plan.meta.startDate); const target=parseISO(date); return Math.max(minWeek(), Math.min(maxWeek(), Math.floor((target-start)/604800000)+1)); }
function dateForWeekDay(week, dayIndex){ return addDays(state.plan.meta.startDate,(week-1)*7+dayIndex); }
function referenceWeek(session){ return Number(session?.original_data?.week ?? session?.week ?? 0); }
function minWeek(){ const w=((state.plan?.days)||[]).map(d=>Number(d.week)||0).filter(Boolean); return w.length?Math.min(...w):1; }
function firstDate(){ return state.plan?.days?.[0]?.date||'0000'; }
function maxWeek(){ return Math.max(1,...((state.plan?.days)||[]).map(d=>Number(d.week)||0)); }
function configReady(){ const c=window.APP_CONFIG||{}; return c.supabaseUrl?.startsWith('https://') && !c.supabaseUrl.includes('YOUR-PROJECT') && c.supabasePublishableKey && !c.supabasePublishableKey.includes('REPLACE_ME'); }
function toast(msg){ const el=$('toast'); el.textContent=msg; el.classList.remove('hidden'); clearTimeout(toast.timer); toast.timer=setTimeout(()=>el.classList.add('hidden'),2400); }
function updateConnectionBadge(){
  const el=$('connectionBadge');
  if(state.offline){ el.textContent='Hors ligne'; return; }
  if(state.demoMode){ el.textContent='Mode local'; return; }
  if(!state.user){ el.textContent='Connexion'; return; }
  if(state.accessMode==='unauthorized'){ el.textContent='Aucun accès'; return; }
  el.textContent='Synchronisé';
}

/* Plan chiffré (AES-GCM). La clé vient du code tapé une fois ; elle est gardée sur le téléphone
   et dans le compte, pour que le deuxième téléphone n'ait qu'à se connecter. */
const toBytes=b=>Uint8Array.from(atob(b),c=>c.charCodeAt(0));
const toB64=u=>btoa(String.fromCharCode(...new Uint8Array(u)));
async function fetchPlanFile(){
  const r=await fetch(PLAN_URL,{cache:'no-store'});
  if(!r.ok) throw new Error('Plan introuvable');
  return r.json();
}
async function keyFromCode(code,file){
  const clean=String(code).toUpperCase().replace(/[^A-Z0-9]/g,'');
  const base=await crypto.subtle.importKey('raw',new TextEncoder().encode(clean),'PBKDF2',false,['deriveBits']);
  return toB64(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:toBytes(file.salt),iterations:file.iter},base,256));
}
async function decryptPlan(file,keyB64){
  const key=await crypto.subtle.importKey('raw',toBytes(keyB64),'AES-GCM',false,['decrypt']);
  const text=await crypto.subtle.decrypt({name:'AES-GCM',iv:toBytes(file.iv)},key,toBytes(file.data));
  return JSON.parse(new TextDecoder().decode(text));
}
async function openPlan(){
  const file=await fetchPlanFile();
  const tries=[localStorage.getItem(KEY_STORE)];
  for(let i=0;i<2;i++){
    if(i===1){ if(!state.user) break; tries.push(await state.supabase.auth.getPlanKey()); }
    const key=tries[i]; if(!key) continue;
    try{
      state.plan=await decryptPlan(file,key);
      localStorage.setItem(KEY_STORE,key);
      state.locked=false;
      return true;
    }catch{}
  }
  state.plan=null; state.locked=true;
  return false;
}
async function submitCode(code){
  const msg=$('codeMessage'); msg.textContent='Vérification…';
  try{
    const file=await fetchPlanFile();
    const key=await keyFromCode(code,file);
    state.plan=await decryptPlan(file,key);
    localStorage.setItem(KEY_STORE,key);
    state.locked=false;
    hideCode();
    if(state.supabase) state.supabase.auth.setPlanKey(key).catch(console.warn);
    await afterPlan();
  }catch(e){ console.warn(e); msg.textContent=state.offline?'Connexion nécessaire la première fois.':'Code incorrect. Vérifie les 16 caractères.'; }
}
function showCode(){ $('codeModal').classList.remove('hidden'); }
function hideCode(){ $('codeModal').classList.add('hidden'); $('codeMessage').textContent=''; $('codeInput').value=''; }

async function afterPlan(){
  state.selectedWeek=weekForDate(state.currentDate);
  if(state.demoMode) loadLocalSessions();
  else { await resolveAccess(); await loadSessions(); await autoUpdate(); }
  updateConnectionBadge(); renderAll();
}
async function start(){
  if(await openPlan()) await afterPlan();
  else { updateConnectionBadge(); showCode(); }
}

async function init(){
  state.currentDate=localISO(new Date());
  bindUI();
  registerPWA();
  if(!configReady()){
    state.demoMode=true;
    await start();
    return;
  }
  const cfg=window.APP_CONFIG;
  state.supabase=createClient(cfg.supabaseUrl,cfg.supabasePublishableKey,{auth:{persistSession:true,autoRefreshToken:true}});
  const {data:{session}}=await state.supabase.auth.getSession();
  state.user=session?.user||null;
  state.supabase.auth.onAuthStateChange(async(event,sessionNow)=>{
    state.user=sessionNow?.user||null;
    if(event==='TOKEN_REFRESHED') return;
    if(state.user){ hideAuth(); await start(); }
    else {
      state.accessMode='unknown'; state.ownerId=null; state.sessions=[]; state.plan=null;
      localStorage.removeItem(KEY_STORE); localStorage.removeItem(CACHE_KEY);
      hideCode(); showAuth(); updateConnectionBadge(); renderAll();
    }
  });
  if(state.user) await start();
  else { showAuth(); updateConnectionBadge(); }
}

function loadLocalSessions(){
  const saved=localStorage.getItem(LOCAL_KEY);
  if(saved){ try{ state.sessions=JSON.parse(saved); return; }catch{} }
  state.sessions=state.plan.sessions.map((s,i)=>({...s,id:`local-${i+1}`,user_id:'local'}));
  saveLocalSessions();
}
function saveLocalSessions(){ if(state.demoMode) localStorage.setItem(LOCAL_KEY,JSON.stringify(state.sessions)); localStorage.setItem(CACHE_KEY,JSON.stringify(state.sessions)); }
function readCache(){ try{return JSON.parse(localStorage.getItem(CACHE_KEY)||'[]')}catch{return[]} }

async function resolveAccess(){
  if(state.demoMode){ state.accessMode='owner'; state.ownerId='local'; return; }
  if(!state.user||!state.supabase){ state.accessMode='unknown'; state.ownerId=null; return; }
  if(state.offline){ state.accessMode='owner'; state.ownerId=state.user.id; return; }
  // Un seul compte : il ne voit que ses propres séances. Un compte vide n'a accès à rien.
  const {data,error}=await state.supabase.from('training_sessions').select('id').eq('user_id',state.user.id);
  if(error){ console.error(error); state.accessMode='owner'; state.ownerId=state.user.id; return; }
  if(data?.length){ state.accessMode='owner'; state.ownerId=state.user.id; }
  else { state.accessMode='unauthorized'; state.ownerId=null; }
}

async function loadSessions(){
  if(!state.user||!state.supabase) return;
  if(state.accessMode==='unauthorized'||!state.ownerId){
    state.sessions=[];
    saveLocalSessions();
    renderAll();
    return;
  }
  const {data,error}=await state.supabase
    .from('training_sessions')
    .select('*')
    .eq('user_id',state.ownerId)
    .order('scheduled_date')
    .order('slot');
  if(error){
    console.error(error);
    const cached=readCache();
    if(cached.length){ state.sessions=cached; toast('Données en cache : synchronisation indisponible'); }
    else toast(`Erreur Supabase : ${error.message}`);
    return;
  }
  state.sessions=(data||[]).filter(s=>s.scheduled_date>=firstDate()).sort(sortSessions);
  saveLocalSessions();
  renderAll();
}

/* Mise à jour automatique à l'ouverture. Seules les séances à venir dont le plan a changé sont
   réécrites : ce qui est fait ou sauté, tes notes et tes déplacements restent. */
const PLAN_FIELDS=['title','duration_min','rpe','elevation_m','run_min','bike_min','strength_min','intensity_min','long_run_min','instructions','phase','original_date','original_slot'];
function planChanged(source,existing){
  const old=existing.original_data||{};
  return PLAN_FIELDS.some(k=>{ const a=source[k]??'', b=old[k]??''; return typeof a==='number'||typeof b==='number'?num(a)!==num(b):String(a)!==String(b); });
}
async function autoUpdate(){
  if(state.updating||state.offline||!state.plan||state.demoMode||state.accessMode!=='owner'||!state.user) return 0;
  state.updating=true;
  try{
    const monday=dateForWeekDay(weekForDate(localISO(new Date())),0);
    const byKey=new Map(state.sessions.map(s=>[s.source_key,s]));
    const rows=[];
    for(const source of state.plan.sessions){
      if(source.scheduled_date<monday) continue;
      const existing=byKey.get(source.source_key);
      if(existing&&(existing.status==='done'||existing.status==='skipped'||!planChanged(source,existing))) continue;
      rows.push({...source,user_id:state.user.id,notes:existing?.notes||'',status:'planned'});
    }
    for(let i=0;i<rows.length;i+=50){
      const {error}=await state.supabase.from('training_sessions').upsert(rows.slice(i,i+50),{onConflict:'user_id,source_key',ignoreDuplicates:false});
      if(error){ console.error(error); toast(`Mise à jour impossible : ${error.message}`); return -1; }
    }
    state.checkedAt=Date.now();
    if(rows.length){ await loadSessions(); toast(rows.length>1?`Plan mis à jour : ${rows.length} séances`:'Plan mis à jour : 1 séance'); }
    return rows.length;
  } finally { state.updating=false; }
}
async function checkPlan(manual=false){
  if(state.offline){ if(manual) toast('Hors ligne'); return; }
  if(!state.user||state.locked||(!manual&&Date.now()-state.checkedAt<10*60000)) return;
  try{ if(!await openPlan()){ showCode(); return; } }catch(e){ console.warn(e); if(manual) toast('Plan inaccessible pour le moment'); return; }
  const n=await autoUpdate();
  if(manual&&n===0) toast('Tout est à jour');
  renderAll();
}

async function persistSession(id,updates){
  if(!state.demoMode && state.accessMode!=='owner'){ toast('Modification impossible'); return false; }
  if(state.demoMode){
    const idx=state.sessions.findIndex(s=>s.id===id);
    if(idx>=0) state.sessions[idx]={...state.sessions[idx],...updates};
    saveLocalSessions(); renderAll(); return true;
  }
  if(state.offline){ toast('Modification impossible hors ligne'); return false; }
  const {data,error}=await state.supabase.from('training_sessions').update(updates).eq('id',id).select().single();
  if(error){ toast(`Erreur : ${error.message}`); return false; }
  const idx=state.sessions.findIndex(s=>s.id===id);
  if(idx>=0) state.sessions[idx]=data;
  state.sessions.sort(sortSessions); saveLocalSessions(); renderAll(); return true;
}

function isModified(s){
  const o=s.original_data||{};
  const fields=['scheduled_date','slot','time_label','title','duration_min','rpe','elevation_m','instructions'];
  return fields.some(k=>String(s[k]??'')!==String(o[k]??''));
}
function isMoved(s){ const o=s.original_data||{}; return s.scheduled_date!==o.scheduled_date || s.slot!==o.slot; }

function renderAll(){ updateConnectionBadge(); updateInstallUI(); renderToday(); renderWeek(); renderResources(); renderSettings(); }
function switchView(id){
  state.currentView=id;
  document.querySelectorAll('.view').forEach(v=>v.classList.toggle('active',v.id===id));
  document.querySelectorAll('.nav-item').forEach(b=>b.classList.toggle('active',b.dataset.view===id));
  if(id==='weekView') renderWeek();
}

function renderToday(){
  if(!state.plan){ ['todaySessions','eveningRoutine','dayMeta'].forEach(id=>$(id).innerHTML=''); return; }
  renderHeader();
  const today=localISO(new Date());
  $('dayTitle').textContent=state.currentDate===today?"Aujourd'hui":DAY_NAMES[parseISO(state.currentDate).getDay()];
  $('dayDate').textContent=formatDate(state.currentDate,{day:'numeric',month:'long',year:'numeric'});
  const pd=planDay(state.currentDate);
  const week=weekForDate(state.currentDate);
  const items=state.sessions.filter(s=>s.scheduled_date===state.currentDate).sort(sortSessions);
  $('dayMeta').innerHTML=`<span class="pill red">S${week}</span>${pd?`<span class="pill">${esc(pd.phase)}</span>`:''}${pd&&pd.totalMin?`<span class="pill">${Math.floor(pd.totalMin/60)}h${String(pd.totalMin%60).padStart(2,'0')}</span>`:''}${pd&&pd.elevationM?`<span class="pill">D+ ${pd.elevationM} m</span>`:''}`;

  let html='';
  if(state.demoMode) html+='<div class="setup-note"><strong>Mode local.</strong></div>';
  if(state.accessMode==='unauthorized') html+='<div class="setup-note"><strong>Aucune séance sur ce compte.</strong> Connecte-toi avec le compte commun.</div>';
  if(state.offline) html+='<div class="offline-note">Hors ligne : affichage du dernier planning en cache. Les modifications Supabase sont désactivées.</div>';
  if(!items.length){
    const next=state.sessions.filter(s=>s.scheduled_date>state.currentDate && s.status!=='skipped').sort(sortSessions)[0];
    html+=`<div class="empty-card"><strong>Aucune séance prévue ce jour.</strong>${next?`<p>Prochaine : ${esc(formatDate(next.scheduled_date,{weekday:'long',day:'numeric',month:'long'}))} — ${esc(next.title)}</p>`:''}</div>`;
  } else html+=items.map(sessionCard).join('');
  $('todaySessions').innerHTML=html;

  renderRoutine();
  bindDynamicSessionButtons();
}

function fmtDur(min){ min=Math.round(num(min)); if(min<60) return `${min} min`; const h=Math.floor(min/60), m=min%60; return m?`${h} h ${String(m).padStart(2,'0')}`:`${h} h`; }
function planSessionFor(s){ return (state.plan?.sessions||[]).find(p=>p.source_key===s.source_key)||null; }
function splitSession(s){
  const dur=num(s.duration_min), t=(s.title||'').toLowerCase();
  const parts={run:num(s.run_min),bike:num(s.bike_min),str:num(s.strength_min)};
  if(dur>0&&parts.run+parts.bike+parts.str===dur) return parts;
  const bikeIdx=t.search(/(^ht\b|\bht\b|home.?trainer|vélo|velo|vélotaf|velotaf|cycl)/);
  const runIdx=t.search(/(footing|endurance|sortie|côte|cote|seuil|vo₂|vo2|course à pied|accélération|répétition|allure|fartlek|trail running)/);
  if(bikeIdx>=0&&(runIdx<0||bikeIdx<runIdx)) return {run:0,bike:dur,str:0};
  const isRun=runIdx>=0;
  if(!isRun&&/(force|renfo|muscu|mobilit|automassage|gainage|step-up|mollets)/.test(t)) return {run:0,bike:0,str:dur};
  if(isRun||/trail/.test(t)){
    const p=planSessionFor(s); let run=dur;
    if(p&&num(p.run_min)>0&&num(p.run_min)<dur&&/(mobilit|circuit|step|renfo|mollet|gainage)/.test(t)) run=num(p.run_min);
    return {run,bike:0,str:dur-run};
  }
  return {run:0,bike:0,str:dur};
}

function sessionCard(s){
  const badges=[];
  if(s.duration_min) badges.push(`<span class="pill">${fmtDur(s.duration_min)}</span>`);
  if(num(s.rpe)>0) badges.push(`<span class="pill">RPE ${String(s.rpe).replace('.',',')}</span>`);
  if(num(s.elevation_m)>0) badges.push(`<span class="pill">D+ ${s.elevation_m} m</span>`);
  if(isMoved(s)) badges.push('<span class="pill amber">Déplacée</span>'); else if(isModified(s)) badges.push('<span class="pill amber">Modifiée</span>');
  if(s.status==='done') badges.push('<span class="pill green">✓ Faite</span>');
  if(s.status==='skipped') badges.push('<span class="pill red">Sautée</span>');
  return `<article class="session-card ${esc(s.status)}" data-session-id="${esc(s.id)}">
    <div class="session-main">
      <div class="session-top"><div><div class="session-slot">${slotLabel(s.slot)}</div><div class="session-time">${esc(s.time_label||'Horaire libre')}</div></div><span class="pill ${s.status==='done'?'green':''}">${STATUS_LABELS[s.status]||'Prévue'}</span></div>
      <div class="session-title">${esc(s.title)}</div>
      <div class="badges">${badges.join('')}</div>
      ${s.instructions?`<div class="detail-block"><div class="detail-label">Consignes clés</div><div class="detail-text instr">${formatInstructions(s.instructions)}</div></div>`:''}
      ${s.notes?`<div class="detail-block"><div class="detail-label">Mes notes</div><div class="detail-text">${esc(s.notes)}</div></div>`:''}
    </div>
  </article>`;
}

function bindDynamicSessionButtons(){
  if(state.accessMode!=='owner'&&!state.demoMode) return;
  document.querySelectorAll('[data-action][data-id]').forEach(btn=>btn.onclick=async()=>{
    const s=state.sessions.find(x=>String(x.id)===btn.dataset.id); if(!s) return;
    const action=btn.dataset.action;
    if(action==='edit') openEdit(s,false);
    if(action==='move') openEdit(s,true);
    if(action==='done') await persistSession(s.id,{status:s.status==='done'?'planned':'done'});
    if(action==='skip') await persistSession(s.id,{status:s.status==='skipped'?'planned':'skipped'});
  });
}

function renderWeek(){
  if(!state.plan) return;
  state.selectedWeek=Math.max(minWeek(),Math.min(maxWeek(),state.selectedWeek));
  const first=dateForWeekDay(state.selectedWeek,0), last=dateForWeekDay(state.selectedWeek,6);
  $('weekTitle').textContent=`Semaine ${state.selectedWeek} · ${formatDate(first,{day:'numeric',month:'short'})} → ${formatDate(last,{day:'numeric',month:'short'})}`;
  const phase=state.plan.days.find(d=>d.week===state.selectedWeek)?.phase||'';
  const wk=state.sessions.filter(s=>s.scheduled_date>=first&&s.scheduled_date<=last&&s.status!=='skipped');
  const tot=wk.reduce((a,s)=>{const x=splitSession(s);a.run+=x.run;a.bike+=x.bike;a.str+=x.str;return a;},{run:0,bike:0,str:0});
  const all=tot.run+tot.bike+tot.str;
  $('weekPhase').innerHTML=`<span class="pill red">S${state.selectedWeek}</span><span class="pill">${esc(phase)}</span>
    <div class="week-summary"><div class="ws-item"><span>Course à pied</span><strong>${fmtDur(tot.run)}</strong></div><div class="ws-item"><span>Vélo</span><strong>${fmtDur(tot.bike)}</strong></div><div class="ws-item"><span>Muscu / mobilité</span><strong>${fmtDur(tot.str)}</strong></div><div class="ws-item ws-total"><span>Total semaine</span><strong>${fmtDur(all)}</strong></div></div>`;
  const today=localISO(new Date());
  let html='';
  for(let i=0;i<7;i++){
    const date=dateForWeekDay(state.selectedWeek,i);
    const items=state.sessions.filter(s=>s.scheduled_date===date).sort(sortSessions);
    html+=`<article class="day-card ${date===today?'today':''}" data-date="${date}"><div class="day-card-head"><strong>${esc(DAY_NAMES[parseISO(date).getDay()])}</strong><span>${esc(formatDate(date,{day:'numeric',month:'short'}))}</span></div>${items.length?items.map(s=>`<div class="week-session" data-open-id="${esc(s.id)}"><div class="week-time">${esc(s.time_label||slotLabel(s.slot))}</div><div><div class="week-session-title">${esc(s.title)}</div><div class="week-session-meta">${s.duration_min?`${fmtDur(s.duration_min)} · `:''}${s.rpe?`RPE ${String(s.rpe).replace('.',',')} · `:''}${isMoved(s)?'Déplacée · ':isModified(s)?'Modifiée · ':''}${STATUS_LABELS[s.status]}</div></div></div>`).join(''):'<div class="muted">Repos / aucune séance</div>'}</article>`;
  }
  $('weekDays').innerHTML=html;
  document.querySelectorAll('[data-open-id]').forEach(el=>el.onclick=()=>{
    const s=state.sessions.find(x=>String(x.id)===el.dataset.openId); if(!s) return;
    if(state.accessMode==='owner'||state.demoMode) openEdit(s,false);
    else { state.currentDate=s.scheduled_date; switchView('todayView'); renderToday(); window.scrollTo({top:0,behavior:'smooth'}); }
  });
}

function tableHtml(t){ return `<table class="resource-table"><thead><tr>${t.head.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${t.rows.map(r=>`<tr>${r.map(c=>`<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`; }
function renderResources(){
  if(!state.plan){ $('resourcesContent').innerHTML=''; return; }
  $('resourcesContent').innerHTML=(state.plan.resources.protocols||[]).map(p=>{
    let body='';
    if(p.table) body+=tableHtml(p.table);
    if(p.text) body+=`<div class="detail-text instr">${formatInstructions(p.text)}</div>`;
    if(p.items) body+=p.items.map(x=>`<div class="resource-item"><h4>${esc(x.name)}</h4><div class="detail-text instr">${formatInstructions(x.text)}</div></div>`).join('');
    if(p.note) body+=`<p class="muted resource-note">${esc(p.note)}</p>`;
    return `<details class="resource-card"><summary>${esc(p.title)}</summary><div class="resource-body">${body}</div></details>`;
  }).join('');
}
function renderHeader(){
  const m=state.plan.meta, left=Math.round((parseISO(m.raceDate)-parseISO(localISO(new Date())))/86400000);
  $('brandSubtitle').textContent=`${m.distanceKm} km · ${Number(m.elevationM).toLocaleString('fr-FR')} m D+${left>0?` · J-${left}`:''}`;
}

/* Routine du soir : version du jour, minuteur, et une coche gardée sur ce téléphone. */
const routine={timer:null,steps:[],i:0,left:0,prep:true,running:false,end:0,date:null,kind:null,lock:null,audio:null};
function routineLog(){ try{ return JSON.parse(localStorage.getItem(ROUTINE_KEY)||'{}'); }catch{ return {}; } }
function routineKind(date){
  const r=state.plan.resources.eveningRoutine, saved=routineLog()[date]?.kind;
  if(saved&&r[saved]) return saved;
  if(r.calendar?.[date]) return r.calendar[date];
  return Math.round(parseISO(date).getTime()/86400000)%2?'long':'court';
}
function saveRoutine(date,values){ const log=routineLog(); log[date]={...log[date],...values}; localStorage.setItem(ROUTINE_KEY,JSON.stringify(Object.fromEntries(Object.entries(log).sort().slice(-60)))); }
function renderRoutine(){
  const r=state.plan.resources.eveningRoutine, box=$('eveningRoutine'), date=state.currentDate;
  if(!r){ box.innerHTML=''; return; }
  const kind=routineKind(date), x=r[kind], done=routineLog()[date]?.done;
  const merged=[]; x.steps.forEach(([name,sec])=>{ const base=name.replace(/\s*\(\d\/\d\)/,'').replace(/,? ?(gauche|droite?)$/,''); const last=merged[merged.length-1], hit=merged.find(m=>m.base===base); if(hit){ hit.n++; } else merged.push({base,sec,n:1}); });
  box.innerHTML=`<article class="routine-card ${done?'done':''}">
    <div class="routine-top"><div><span class="eyebrow">Routine du soir · pieds</span><h3>${esc(x.label)} · ${esc(x.duration)}</h3></div>${done?'<span class="pill green">✓ Faite</span>':''}</div>
    <div class="routine-switch" role="group" aria-label="Version">${['court','long'].map(k=>`<button type="button" data-routine="${k}" class="${k===kind?'on':''}" aria-pressed="${k===kind}">${esc(r[k].label)} ${esc(r[k].duration)}</button>`).join('')}</div>
    <ul class="routine-steps">${merged.map(m=>`<li><span>${esc(m.base)}</span><strong>${m.n>1?m.n+' × ':''}${m.sec}''</strong></li>`).join('')}</ul>
    <button type="button" id="routineStart" class="primary-btn full-btn">${done?'Refaire':'Lancer le minuteur'}</button></article>`;
  box.querySelectorAll('[data-routine]').forEach(b=>b.onclick=()=>{ saveRoutine(date,{kind:b.dataset.routine}); renderRoutine(); });
  $('routineStart').onclick=()=>openTimer(date,kind);
}
function beep(high){
  try{ const a=routine.audio; if(a){ const o=a.createOscillator(),g=a.createGain(); o.frequency.value=high?880:590; g.gain.setValueAtTime(.25,a.currentTime); g.gain.exponentialRampToValueAtTime(.001,a.currentTime+.3); o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime+.3); } }catch{}
  navigator.vibrate?.(high?[180]:[80]);
}
async function keepAwake(){ try{ routine.lock=await navigator.wakeLock?.request('screen'); }catch{} }
function openTimer(date,kind){
  const r=state.plan.resources.eveningRoutine;
  try{ routine.audio=routine.audio||new (window.AudioContext||window.webkitAudioContext)(); routine.audio.resume(); }catch{}
  Object.assign(routine,{steps:r[kind].steps,prepTime:r[kind].prep||6,date,kind,i:0});
  $('timerModal').classList.remove('hidden'); $('timerDone').classList.add('hidden'); $('timerBody').classList.remove('hidden');
  keepAwake(); startStep(0,true); resumeTimer();
}
function startStep(i,prep){ routine.i=i; routine.prep=prep; routine.left=(prep?routine.prepTime:routine.steps[i][1])*1000; routine.end=Date.now()+routine.left; }
function resumeTimer(){ routine.running=true; routine.end=Date.now()+routine.left; clearInterval(routine.timer); routine.timer=setInterval(tick,200); tick(); }
function pauseTimer(){ routine.running=false; routine.left=Math.max(0,routine.end-Date.now()); clearInterval(routine.timer); drawTimer(); }
function tick(){
  routine.left=routine.end-Date.now();
  while(routine.left<=0){
    const over=routine.left;
    if(routine.prep){ startStep(routine.i,false); beep(true); }
    else if(routine.i+1<routine.steps.length){ startStep(routine.i+1,true); beep(false); }
    else { finishTimer(); return; }
    routine.end+=over; routine.left=routine.end-Date.now();
  }
  drawTimer();
}
function drawTimer(){
  const [name,sec,help]=routine.steps[routine.i], total=(routine.prep?routine.prepTime:sec)*1000;
  $('timerCount').textContent=`${routine.i+1} / ${routine.steps.length}`;
  $('timerPhase').textContent=routine.prep?'Prépare-toi':'En cours';
  $('timerName').textContent=name; $('timerHelp').textContent=help||'';
  $('timerClock').textContent=Math.max(0,Math.ceil(routine.left/1000));
  $('timerBar').style.width=`${Math.max(0,Math.min(100,100-routine.left/total*100))}%`;
  $('timerModal').classList.toggle('prep',routine.prep);
  $('timerPause').textContent=routine.running?'Pause':'Reprendre';
}
function skipStep(n){
  const next=routine.i+n;
  if(next>=routine.steps.length){ finishTimer(); return; }
  startStep(Math.max(0,next),true); if(routine.running) resumeTimer(); else drawTimer();
}
function finishTimer(){
  clearInterval(routine.timer); routine.running=false; beep(true);
  saveRoutine(routine.date,{kind:routine.kind,done:true});
  $('timerBody').classList.add('hidden'); $('timerDone').classList.remove('hidden'); renderRoutine();
}
function closeTimer(){ clearInterval(routine.timer); routine.running=false; try{ routine.lock?.release(); }catch{} $('timerModal').classList.add('hidden'); }

function renderSettings(){
  if(!state.plan){ $('settingsContent').innerHTML=''; return; }
  const m=state.plan.meta, account=state.user?.email?esc(state.user.email):'Mode local';
  $('settingsContent').innerHTML=`
    <div class="settings-card update-plan-card"><h3>Mise à jour du plan</h3><p><strong>${esc(m.revision||'')}</strong></p><p>Le plan se met à jour tout seul à l’ouverture. Tes séances faites et tes notes ne changent pas.</p><button id="updatePlanBtn" class="primary-btn full-btn">Vérifier maintenant</button></div>
    <div class="settings-card"><h3>Compte</h3><p>${account}</p>${state.user?'<button id="logoutBtn" class="secondary-btn full-btn">Se déconnecter</button>':''}</div>`;
  $('updatePlanBtn').onclick=()=>checkPlan(true);
  if($('logoutBtn')) $('logoutBtn').onclick=()=>{ if(confirm('Se déconnecter de ce téléphone ?')) state.supabase.auth.signOut(); };
}

function openEdit(s,moveOnly=false){
  if(state.accessMode!=='owner'&&!state.demoMode){ return; }
  $('editTitle').textContent=moveOnly?'Déplacer la séance':'Modifier la séance';
  $('editId').value=s.id; $('editDate').value=s.scheduled_date; $('editSlot').value=s.slot; $('editTime').value=s.time_label||'';
  $('editSessionTitle').value=s.title||''; $('editDuration').value=s.duration_min??0; $('editRpe').value=s.rpe??0; $('editElevation').value=s.elevation_m??0;
  $('editInstructions').value=s.instructions||''; $('editNotes').value=s.notes||''; $('editStatus').value=s.status||'planned';
  if(moveOnly){ $('editDate').focus(); }
  $('editModal').classList.remove('hidden');
}
function closeEdit(){ $('editModal').classList.add('hidden'); }

async function resetSingleSession(){
  if(state.accessMode!=='owner'&&!state.demoMode) return;
  const id=$('editId').value, s=state.sessions.find(x=>String(x.id)===id); if(!s) return;
  const o=s.original_data||{};
  if(!confirm('Revenir aux valeurs prévues dans le plan de référence pour cette séance ?')) return;
  const updates={scheduled_date:o.original_date||o.scheduled_date,slot:o.original_slot||o.slot,time_label:o.time_label||'',title:o.title||s.title,duration_min:num(o.duration_min),rpe:num(o.rpe),elevation_m:num(o.elevation_m),instructions:o.instructions||'',status:'planned',notes:''};
  if(await persistSession(s.id,updates)){ closeEdit(); toast('Séance restaurée'); }
}

function showAuth(){ if(!state.demoMode) $('authModal').classList.remove('hidden'); }
function hideAuth(){ $('authModal').classList.add('hidden'); $('authMessage').textContent=''; }

async function triggerInstall(){
  if(state.installPrompt){
    state.installPrompt.prompt();
    await state.installPrompt.userChoice;
    state.installPrompt=null;
    localStorage.removeItem(INSTALL_DISMISS_KEY);
    updateInstallUI();
    return;
  }
  if(isiOS()) dismissInstallCard();
}

function updateInstallUI(){
  const card=$('installCard');
  const topBtn=$('installBtn');
  const cta=$('installCardBtn');
  const txt=$('installCardText');
  if(!card||!topBtn||!cta||!txt) return;
  if(isStandalone()){
    card.classList.add('hidden');
    topBtn.classList.add('hidden');
    return;
  }
  const canInstall=Boolean(state.installPrompt);
  const showCard=isMobile() && !installCardDismissed() && (canInstall || isiOS());
  card.classList.toggle('hidden',!showCard);
  topBtn.classList.toggle('hidden',!(canInstall && isMobile()));
  if(showCard && isiOS() && !canInstall){
    txt.textContent='Sur iPhone, ouvre le menu Partager puis choisis « Sur l’écran d’accueil » pour installer l’application.';
    cta.textContent="J'ai compris";
  } else {
    txt.textContent='Ajoute cette application sur ton téléphone pour ouvrir directement la séance du jour, même plus rapidement depuis l’écran d’accueil.';
    cta.textContent='Installer';
  }
}

function bindUI(){
  document.querySelectorAll('.nav-item').forEach(btn=>btn.onclick=()=>switchView(btn.dataset.view));
  $('prevDayBtn').onclick=()=>{const d=addDays(state.currentDate,-1);if(d<firstDate())return;state.currentDate=d;renderToday();};
  $('nextDayBtn').onclick=()=>{state.currentDate=addDays(state.currentDate,1);renderToday();};
  $('todayBtn').onclick=()=>{state.currentDate=localISO(new Date());state.selectedWeek=weekForDate(state.currentDate);renderToday();};
  if($('dismissInstallCardBtn')) $('dismissInstallCardBtn').onclick=dismissInstallCard;
  if($('installCardBtn')) $('installCardBtn').onclick=triggerInstall;
  if($('installBtn')) $('installBtn').onclick=triggerInstall;
  $('prevWeekBtn').onclick=()=>{state.selectedWeek=Math.max(minWeek(),state.selectedWeek-1);renderWeek();};
  $('nextWeekBtn').onclick=()=>{state.selectedWeek=Math.min(maxWeek(),state.selectedWeek+1);renderWeek();};
  $('closeEditBtn').onclick=closeEdit;
  $('editModal').onclick=e=>{if(e.target===$('editModal'))closeEdit();};
  $('resetSessionBtn').onclick=resetSingleSession;
  $('editForm').onsubmit=async e=>{
    e.preventDefault();
    const id=$('editId').value, s=state.sessions.find(x=>String(x.id)===id); if(!s) return;
    const date=$('editDate').value;
    const updates={scheduled_date:date,slot:$('editSlot').value,time_label:$('editTime').value.trim(),title:$('editSessionTitle').value.trim(),duration_min:num($('editDuration').value),rpe:num($('editRpe').value),elevation_m:num($('editElevation').value),instructions:$('editInstructions').value.trim(),notes:$('editNotes').value.trim(),status:$('editStatus').value,week:weekForDate(date),day_name:DAY_NAMES[parseISO(date).getDay()]};
    if(await persistSession(s.id,updates)){closeEdit();toast('Séance enregistrée');}
  };
  $('loginForm').onsubmit=async e=>{
    e.preventDefault(); $('authMessage').textContent='Connexion…';
    const {error}=await state.supabase.auth.signInWithPassword({email:$('emailInput').value.trim(),password:$('passwordInput').value});
    $('authMessage').textContent=error?error.message:'';
  };
  $('codeForm').onsubmit=e=>{ e.preventDefault(); submitCode($('codeInput').value); };
  $('timerPause').onclick=()=>routine.running?pauseTimer():resumeTimer();
  $('timerPrev').onclick=()=>skipStep(-1);
  $('timerNext').onclick=()=>skipStep(1);
  $('timerClose').onclick=closeTimer;
  $('timerEnd').onclick=closeTimer;
  document.addEventListener('visibilitychange',()=>{ if(document.visibilityState!=='visible') return; if(!$('timerModal').classList.contains('hidden')&&routine.running) keepAwake(); checkPlan(); });
  window.addEventListener('online',()=>{state.offline=false;updateConnectionBadge();if(state.user&&state.plan)checkPlan();else if(state.user)start().catch(console.warn);});
  window.addEventListener('offline',()=>{state.offline=true;updateConnectionBadge();renderToday();});
}

function registerPWA(){
  if('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(console.warn);
  updateInstallUI();
  window.addEventListener('beforeinstallprompt',e=>{
    e.preventDefault();
    state.installPrompt=e;
    localStorage.removeItem(INSTALL_DISMISS_KEY);
    updateInstallUI();
  });
  window.addEventListener('appinstalled',()=>{
    state.installPrompt=null;
    localStorage.removeItem(INSTALL_DISMISS_KEY);
    updateInstallUI();
  });
  window.addEventListener('resize',updateInstallUI);
}

init().catch(err=>{console.error(err);document.body.innerHTML=`<main class="app-shell"><div class="empty-card"><strong>Erreur de démarrage</strong><p>${esc(err.message)}</p></div></main>`;});
