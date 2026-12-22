import {pattern, MODES, BATCH, isName, gcd, isCursor} from './patterns.js';

const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString('ja-JP');
const key = 'fiveScan:2:';
const labels = {available:'空きあり', taken:'使用中', invalid:'使用不可'};
const MAX_SAVED = 500;
let storageError = false;
function read(k, fallback) {
  try { return JSON.parse(localStorage.getItem(key+k)) ?? fallback; }
  catch { return fallback; }
}
function save(k, value) {
  try { localStorage.setItem(key+k,JSON.stringify(value)); }
  catch { storageError = true; }
}
let toastTimer;
function toast(text) {
  clearTimeout(toastTimer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  toastTimer = setTimeout(()=>$('toast').hidden = true,3300);
}
function icon(id) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  const use = document.createElementNS(svg.namespaceURI,'use');
  use.setAttribute('href','#'+id);
  svg.append(use);
  return svg;
}
function random(n) {
  return Math.floor(crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296 * n);
}
function fresh(total) {
  let step;
  do { step = 1+random(total-1); } while (gcd(step,total) !== 1);
  return {step, index:random(total), remaining:total, taken:0, invalid:0, available:0, last:''};
}

const pref = read('settings',{});
let mode = MODES.includes(pref.mode) ? pref.mode : '5l';
let adjacent = pattern(mode,pref.adjacent) ? pref.adjacent : 0;
let automatic=pref.automatic!==false;
let samples=[];
let speed = 10, space, progress, run = null, timer, failures = 0;
let hits = read('hits',[]);
hits = Array.isArray(hits) ? hits.filter(r=>isName(r?.name) && Number.isFinite(r.at)).slice(0,MAX_SAVED) : [];
function config() { save('settings',{mode, adjacent, speed, automatic}); }
function showSpeed() {
  $('automatic').setAttribute('aria-checked',String(automatic));
  $('adaptive').hidden=!automatic;
  $('manualSpeed').hidden=automatic;
  config();
}
$('automatic').onclick=()=>{
  automatic=!automatic;
  showSpeed();
};
showSpeed();

function measure(checked) {
  const now=performance.now();
  samples.push({at:now,total:samples.at(-1).total+checked});
  while (samples.length>2 && now-samples[1].at>=5000) samples.shift();
  const rate=(samples.at(-1).total-samples[0].total)*1000/Math.max(1,now-samples[0].at);
  $('measured').textContent=rate.toLocaleString('ja-JP',{maximumFractionDigits:1})+' 件/秒';
  $('measured').hidden=false;
}

function setRate(n) {
  speed = Math.min(BATCH,Math.max(1,Math.round(Number(n)) || 1));
  $('rate').value = $('number').value = speed;
  $('rate').setAttribute('aria-valuetext', '毎秒'+speed+'件');
  config();
}
$('rate').oninput = e => setRate(e.target.value);
$('number').oninput = e => { if (e.target.valueAsNumber >= 1 && e.target.valueAsNumber <= BATCH) setRate(e.target.value); };
$('number').onchange = e => setRate(e.target.value);
$('number').onfocus = e => e.target.select();
setRate(pref.speed ?? 10);
for (const wave of document.querySelectorAll('.wave')) {
  for(let i=0; i<38; i++) wave.append(document.createElement('i'));
}

function display(name) {
  $('tiles').replaceChildren(...[...name].map(c => {
    const b = document.createElement('b');
    b.textContent=c;
    return b;
  }));
}
function counters() {
  const checked = progress.taken+progress.invalid+progress.available;
  for (const [k,n] of Object.entries({checked,taken:progress.taken,invalid:progress.invalid,available:progress.available})) {
    $(k).textContent=fmt(n);
    $(k).classList.toggle('large',fmt(n).length>5);
  }
  $('space').textContent='対象 '+fmt(space.total)+' 通り'+(checked>=space.total ? ' · '+fmt(Math.ceil(checked/space.total))+'周目' : '');
  $('reset').hidden=checked===0 || !!run;
  display(progress.last || (space.width===5 ? 'ready' : 'wait'));
}
function status(kind,text,note='') {
  $('screen').dataset.mode=kind;
  if ($('state').textContent!==text) $('state').textContent=text;
  if (storageError && !note) note='このブラウザに保存できません。ページを閉じると結果が消えます。';
  $('notice').textContent=note;
  $('notice').hidden=!note;
}
function controls() {
  $('start').querySelector('use').setAttribute('href',run ? '#stop' : '#play');
  $('start').querySelector('span').textContent=run ? '検索を停止' : progress.last ? '検索を再開' : '検索を開始';
  $('reset').hidden=!!run || !progress.last;
}
function finish() {
  run?.abort();
  run=null;
  $('measured').hidden=true;
  clearTimeout(timer);
  controls();
  status('idle',progress.last ? '停止中' : '待機中');
}
function select(nextMode, nextAdjacent, reset=false) {
  const running = !!run;
  if (run) finish();
  mode=nextMode;
  adjacent=pattern(mode,nextAdjacent) ? nextAdjacent : 0;
  space=pattern(mode,adjacent);
  const saved = reset ? null : read(space.key,null);
  progress = saved && isCursor({...saved,mode,adjacent,remaining:saved.remaining===0?1:saved.remaining,size:1}) &&
    [saved.taken,saved.invalid,saved.available].every(n=>Number.isInteger(n)&&n>=0) &&
    (saved.taken+saved.invalid+saved.available+saved.remaining)%space.total===0 ? saved : fresh(space.total);
  save(space.key,progress);
  config();
  for (const b of $('modes').children) b.setAttribute('aria-pressed',String(b.dataset.mode===mode));
  $('typeHint').textContent=(mode[1]==='c' ? '英数字' : '英字')+mode[0]+'文字';
  $('adjacent').querySelector('[value="5"]').disabled=space.width===4;
  $('adjacent').value=adjacent;
  $('tiles').classList.toggle('four',space.width===4);
  counters();
  finish();
  if (running) begin();
}
for (const btn of $('modes').children) btn.onclick=()=>{
  if (btn.dataset.mode!==mode) select(btn.dataset.mode,adjacent);
};
$('adjacent').onchange=e=>select(mode,Number(e.target.value));
select(mode,adjacent);

async function api(path,data,signal) {
  const timeout = AbortSignal.timeout(45000);
  const res = await fetch('/api/'+path,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(data),signal:signal ? AbortSignal.any([timeout,signal]) : timeout});
  const payload=await res.json();
  if (!res.ok) throw payload;
  return payload;
}
function waitFor(attempt, issue) {
  if (attempt!==run) return;
  const limited = issue.error==='limited' || issue.error==='busy';
  const seconds=limited ? (issue.retry || 5) : Math.min(60, 5*2**Math.min(4,failures++));
  const info = issue.error==='limited' ? 'Robloxの利用制限' : issue.error==='busy' ? 'サーバーが混雑中です' : '判定を取得できませんでした';
  const resumeAt=Date.now()+seconds*1000;
  const measurement=$('measured');
  if (!measurement.hidden && !measurement.textContent.startsWith('直前 ')) {
    measurement.textContent='直前 '+measurement.textContent;
  }
  function countdown() {
    if (attempt!==run) return;
    const left=resumeAt-Date.now();
    if (left<=0) {
      measurement.hidden=true;
      scan(attempt);
      return;
    }
    status('waiting','待機中',info+'。'+Math.ceil(left/1000)+'秒後に再試行します。');
    timer=setTimeout(countdown,Math.min(1000,left+50));
  }
  countdown();
}
async function scan(attempt) {
  if (attempt!==run) return;
  if (!progress.remaining) {
    const {index,step}=fresh(space.total);
    Object.assign(progress,{index,step,remaining:space.total});
  }
  const start=performance.now();
  status('running',progress.last ? '検索中 · 直近の確認' : '検索中');
  const {index,step,remaining}=progress;
  const adaptive=automatic;
  let result;
  try {
    result=await api('scan',{mode,adjacent,index,step,remaining,size:adaptive ? BATCH : speed,automatic:adaptive},attempt.signal);
  } catch (e) { return waitFor(attempt,e); }
  if (attempt!==run) return;
  measure(result.checked);
  progress.index=(index+step*result.checked)%space.total;
  progress.remaining-=result.checked;
  progress.taken+=result.taken;
  progress.invalid+=result.invalid;
  progress.available+=result.hits.length;
  progress.last=result.last;
  save(space.key,progress);
  counters();
  if (result.hits.length) {
    saveHits(result.hits,result.at);
    toast(result.hits.length>2 ? '空きを'+result.hits.length+'件発見' : '空きを発見 · '+result.hits.join(' / '));
  }
  if (result.warning) return waitFor(attempt,{error:result.warning,retry:result.retry});
  failures=0;
  status('running','検索中 · 直近の確認');
  timer=setTimeout(()=>scan(attempt),automatic ? 0 : Math.max(0,1050-(performance.now()-start)));
}
function begin() {
  if (run) return;
  run=new AbortController();
  samples=[{at:performance.now(),total:0}];
  failures=0;
  controls();
  try { sessionStorage.setItem(key+'run','1'); } catch {}
  scan(run);
}
$('start').onclick=()=>{
  if (!run) return begin();
  try { sessionStorage.removeItem(key+'run'); } catch {}
  finish();
};
window.addEventListener('pagehide',()=>{ if (run) finish(); });
window.addEventListener('pageshow',()=>{
  try { if (sessionStorage.getItem(key+'run')==='1') begin(); } catch {}
});

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('コピーしました'); }
  catch { window.prompt('長押ししてコピーしてください',text); }
}
function saveHits(names,at) {
  hits=names.map(name=>({name,at})).concat(hits.filter(h=>!names.includes(h.name))).slice(0,MAX_SAVED);
  save('hits',hits);
  renderHits();
}
function button(label,svg,fn) {
  const b=document.createElement('button');
  b.className='sub';
  b.append(icon(svg),label);
  b.onclick=fn;
  return b;
}
function renderHits() {
  $('count').textContent=hits.length;
  $('actions').hidden=$('hint').hidden=!hits.length;
  $('empty').hidden=!!hits.length;
  $('list').replaceChildren(...hits.map(({name,at})=>{
    const li=document.createElement('li'), left=document.createElement('div'), right=document.createElement('div');
    const title=document.createElement('strong'), when=document.createElement('time');
    title.textContent=name;
    when.textContent=new Date(at).toLocaleString('ja-JP',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
    left.append(title,when);
    li.className=right.className='row';
    right.append(button('再確認','refresh',()=>manual(name)),button('コピー','copy',()=>copy(name)));
    li.append(left,right);
    return li;
  }));
}
renderHits();
$('copyAll').onclick=()=>copy(hits.map(x=>x.name).join('\n'));
function confirmAction(title,detail,action,fn) {
  $('confirmTitle').textContent=title;
  $('detail').textContent=detail;
  $('ok').textContent=action;
  $('ok').onclick=()=>{ $('confirm').close(); fn(); };
  $('confirm').showModal();
}
$('clear').onclick=()=>confirmAction('空きリストを消去しますか？','すべての検索タイプで保存した名前を消去します。検索の進捗は残ります。','消去する',()=>{
  hits=[]; save('hits',hits); renderHits();
});
$('reset').onclick=()=>confirmAction('検索をリセットしますか？','選択中の条件の進捗を消去します。空きリストは残ります。','リセット',()=>select(mode,adjacent,true));
$('how').onclick=()=>$('guide').showModal();
for (const b of document.querySelectorAll('.dismiss')) b.onclick=()=>b.closest('dialog').close();
for (const dialog of document.querySelectorAll('dialog')) dialog.onclick=e=>{
  const rect=dialog.getBoundingClientRect();
  if (e.target===dialog && (e.clientX<rect.left || e.clientX>rect.right || e.clientY<rect.top || e.clientY>rect.bottom)) dialog.close();
};
let manualRequest;
function manual(value='') {
  $('name').value=value;
  $('response').textContent='';
  $('manual').showModal();
  if (value) $('form').requestSubmit();
}
$('single').onclick=()=>manual();
$('manual').onclose=()=>manualRequest?.abort();
$('name').oninput=()=>{ $('response').textContent=''; };
$('form').onsubmit=async event=>{
  event.preventDefault();
  const name=$('name').value.toLowerCase();
  if (!isName(name)) return;
  const out=$('response');
  out.textContent='確認中…';
  out.dataset.status='';
  $('submit').disabled=$('name').readOnly=true;
  manualRequest=new AbortController();
  try {
    const res=await api('check',{name},manualRequest.signal);
    out.dataset.status=res.status;
    out.textContent=name+' · '+labels[res.status];
    if (res.status==='available') {
      saveHits([name],res.at);
      out.textContent+='。空きリストに保存しました。';
    } else if (hits.some(h=>h.name===name)) {
      hits=hits.filter(h=>h.name!==name);
      save('hits',hits);
      renderHits();
      out.textContent+='。空きリストから削除しました。';
    }
  } catch (e) {
    out.textContent=e.retry ? e.retry+'秒後にもう一度お試しください。' : '判定できませんでした。時間をおいて再度お試しください。';
  } finally {
    $('submit').disabled=$('name').readOnly=false;
    manualRequest=null;
  }
};
