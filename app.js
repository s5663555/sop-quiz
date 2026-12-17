import { rpc } from './api.js?v=10';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const BLANK = /[（(][\s　]*[)）]/;
const SEG = 10; // 每段題數
const wide = window.matchMedia('(min-width:900px)');

let me = null;       // { id, name, unit, area }
let items = null;    // 工項清單
let exam = null;     // { name, questions, segs, ans, seg, cur, sent }
let result = null;   // { res, ans, exam, tab }
let token = 0;       // 使用者中途離開時，讓較慢的舊回應失效

// ---------- 這台裝置上的保存 ----------
let canSave = true;
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { canSave = false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* 無法保存時也沒有東西可刪 */ } },
};
const draftKey = (item) => `sopquiz.draft.${me.id}.${item}`;
const doneKey = () => `sopquiz.done.${me.id}`;
// 題目內容若在同步後改過，舊答案就不再帶入
const sign = (q) => { let h = 0; for (const c of q.stem + JSON.stringify(q.options || [])) h = (h * 31 + c.codePointAt(0)) | 0; return h; };
const filled = (q, ans) => ans[q.id].every((v) => v);

function saveDraft() {
  const a = {}; let n = 0;
  for (const q of exam.questions) {
    if (exam.ans[q.id].some((v) => v)) a[q.id] = [sign(q), exam.ans[q.id]];
    if (filled(q, exam.ans)) n++;
  }
  if (Object.keys(a).length) store.set(draftKey(exam.name), { at: Date.now(), n, total: exam.questions.length, cur: exam.cur, a });
  else store.del(draftKey(exam.name));
}

// ---------- 畫面切換（手機的返回鍵會回到上一個畫面） ----------
function show(view, { title = 'SOP 線上測驗', act = null, history: mode = 'push', focus = true } = {}) {
  document.body.dataset.view = view;
  $('hd-title').textContent = title;
  $('hd-act').hidden = !act;
  if (act) { $('hd-act').textContent = act[0]; $('hd-act').onclick = act[1]; }
  const st = { view, item: exam?.name, seg: exam?.seg };
  if (mode === 'push') history.pushState(st, ''); else if (mode === 'replace') history.replaceState(st, '');
  if (focus) {
    window.scrollTo({ top: 0, behavior: 'instant' });
    const h = [...document.querySelectorAll(`[data-for~=${view}] :is(h1,h2)[tabindex]`)].find((el) => el.offsetParent);
    h?.focus({ preventScroll: true });
  }
}
window.onpopstate = (e) => {
  const s = e.state || {};
  token++;
  const live = exam && !exam.sent && exam.name === s.item;
  if (s.view === 'who' || !me) return openWho('none');
  if (s.view === 'seg' && live) return openSeg(s.seg, { history: 'none' });
  if (s.view === 'map' && live) return openMap('none');
  if (s.view === 'confirm' && live) return openConfirm('none');
  if (s.view === 'result' && result) return openResult('none');
  openItems(['items', undefined].includes(s.view) ? 'none' : 'replace');
};
function openError(e, retry) {
  $('er-msg').textContent = e.plain ? e.message : `無法連線到測驗系統，請檢查網路後再試。（${e.message}）`;
  $('er-retry').onclick = retry;
  show('error', { history: 'replace' });
}

// ---------- 1. 找到名字 ----------
let units = null, area = '外業';
function openWho(mode = 'push') {
  $('name-q').value = ''; $('name-list').innerHTML = '';
  pickBy('name');
  show('who', { history: mode, act: me ? ['返回', () => openItems()] : null });
}
function pickBy(way) {
  $('by-name').hidden = way !== 'name'; $('by-unit').hidden = way !== 'unit';
  if (way === 'unit') loadUnits();
}
$('use-unit').onclick = () => pickBy('unit');
$('use-name').onclick = () => pickBy('name');

function peopleRows(box, people, unitOf) {
  box.innerHTML = people.map((p, i) => `<button type="button" class="row" data-i="${i}"><b>${esc(p.name)}</b><span>${esc(unitOf(p).unit)}</span></button>`).join('');
  box.querySelectorAll('button').forEach((b) => b.onclick = () => {
    const p = people[Number(b.dataset.i)];
    me = { id: Number(p.id), name: p.name, ...unitOf(p) };
    store.set('sopquiz.me', me);
    openItems();
  });
}
let seq = 0, timer = 0;
$('name-q').oninput = (e) => { if (!e.isComposing) searchName(); };
$('name-q').addEventListener('compositionend', () => searchName());
function searchName() {
  clearTimeout(timer);
  const q = $('name-q').value.trim(), n = ++seq, box = $('name-list');
  if (!q) { box.innerHTML = ''; return; }
  timer = setTimeout(async () => {
    try {
      const rows = await rpc('quiz_search_people', { p_q: q });
      if (n !== seq) return;
      if (rows.length) peopleRows(box, rows, (p) => ({ unit: p.unit, area: p.area }));
      else box.innerHTML = '<p class="mute">找不到這個姓名，請改用工地或部門找。</p>';
    } catch (err) { if (n === seq) box.innerHTML = `<p class="err">查詢失敗，請再輸入一次。（${esc(err.message)}）</p>`; }
  }, 200);
}

async function loadUnits() {
  const n = ++seq;
  $('unit-q').value = ''; $('unit-pick').hidden = false;
  $('unit-list').innerHTML = '<p class="mute">載入中…</p>';
  try {
    units ||= await rpc('quiz_units');
    if (n === seq) drawUnits();
  } catch (err) {
    if (n !== seq) return;
    $('unit-list').innerHTML = `<p class="err">名單載入失敗。（${esc(err.message)}）</p><button type="button" class="btn">重新載入</button>`;
    $('unit-list').querySelector('button').onclick = loadUnits;
  }
}
function drawUnits() {
  const areas = [...new Set(units.map((u) => u.area))];
  if (!areas.includes(area)) area = areas[0];
  $('area-tabs').innerHTML = areas.map((a) => `<button type="button" data-a="${esc(a)}" aria-pressed="${a === area}">${esc(a === '外業' ? '外業（工地）' : a === '內業' ? '內業（部門）' : a || '其他')}</button>`).join('');
  $('area-tabs').querySelectorAll('button').forEach((b) => b.onclick = () => { seq++; area = b.dataset.a; $('unit-q').value = ''; $('unit-pick').hidden = false; drawUnits(); });
  $('unit-label').textContent = area === '內業' ? '部門' : '工地';
  const k = $('unit-q').value.trim(), list = units.filter((u) => u.area === area && (!k || u.unit.includes(k)));
  $('unit-list').innerHTML = list.map((u, i) => `<button type="button" class="row" data-i="${i}"><b>${esc(u.unit)}</b><span>${u.people} 人</span></button>`).join('') || '<p class="mute">找不到符合的名稱。</p>';
  $('unit-list').querySelectorAll('button').forEach((b) => b.onclick = () => loadPeople(list[Number(b.dataset.i)].unit));
}
$('unit-q').oninput = () => { if (units) drawUnits(); };
async function loadPeople(unit) {
  const n = ++seq, where = { unit, area };
  $('unit-pick').hidden = true;
  $('unit-list').innerHTML = '<p class="mute">載入中…</p>';
  try {
    const people = await rpc('quiz_people', { p_unit: unit });
    if (n === seq) peopleRows($('unit-list'), people, () => where);
  } catch (err) {
    if (n !== seq) return;
    $('unit-list').innerHTML = `<p class="err">名單載入失敗。（${esc(err.message)}）</p><button type="button" class="btn">重新載入</button>`;
    $('unit-list').querySelector('button').onclick = () => loadPeople(unit);
  }
}

// ---------- 2. 選工項 ----------
async function openItems(mode = 'push') {
  const t = ++token;
  exam = null;
  $('item-q').value = '';
  if (!items) {
    show('loading', { history: mode });
    try { items = await rpc('quiz_work_items'); } catch (e) { if (t === token) openError(e, () => openItems('replace')); return; }
    if (t !== token) return;
    mode = 'replace';
  }
  drawItems();
  show('items', { history: mode, act: [`${me.name}，換人`, () => openWho()] });
}
function drawItems() {
  const k = $('item-q').value.trim(), done = store.get(doneKey()) || {};
  const all = items.map((w) => ({ ...w, draft: store.get(draftKey(w.name)), done: done[w.name] }));
  const half = all.filter((w) => w.draft).sort((a, b) => b.draft.at - a.draft.at);
  const last = half[0];
  $('resume').innerHTML = last ? `<div class="resume"><div><p>上次做到一半</p><h2>${esc(last.name)}</h2><p>已答 ${last.draft.n}，共 ${last.questions} 題</p></div><button type="button" class="btn">繼續作答</button></div>` : '';
  if (last) $('resume').querySelector('button').onclick = () => startExam(last.name, true);
  const row = (w) => {
    const st = w.draft ? ['go', `已答 ${w.draft.n} / ${w.questions}`] : w.done ? ['done', w.done.pending ? '已交卷，待複核' : `已交卷 ${w.done.score} 分`] : ['', `${w.questions} 題`];
    return `<button type="button" class="row" data-n="${esc(w.name)}"><b>${esc(w.name)}</b><span class="${st[0]}">${st[1]}</span>${w.draft ? `<i><u style="width:${Math.round(w.draft.n * 100 / w.questions)}%"></u></i>` : ''}</button>`;
  };
  const list = all.filter((w) => !k || w.name.includes(k));
  $('items').innerHTML = `<p class="sub">共 ${items.length} 個工項</p>` + (list.map(row).join('') || '<p class="mute none">找不到符合的工項。</p>');
  $('items').querySelectorAll('.row').forEach((b) => b.onclick = () => startExam(b.dataset.n));
}
$('item-q').oninput = drawItems;

// ---------- 3. 作答 ----------
function split(questions) {
  const segs = [];
  for (let i = 0; i < questions.length; i += SEG) segs.push(questions.slice(i, i + SEG));
  // 最後一段不到 4 題時併入前一段，避免只剩一兩題還要多按一頁
  if (segs.length > 1 && segs.at(-1).length < 4) { const tail = segs.pop(); segs.at(-1).push(...tail); }
  return segs;
}
async function startExam(name, resume = false) {
  const t = ++token;
  show('loading', { title: name });
  let questions;
  try { questions = await rpc('quiz_questions', { p_work_item: name }); if (!questions.length) throw Object.assign(new Error('這個工項目前沒有題目，請回上一頁選其他工項。'), { plain: true }); }
  catch (e) { if (t === token) openError(e, () => { history.replaceState({ view: 'items' }, ''); startExam(name, resume); }); return; }
  if (t !== token) return;
  questions = questions.map((q, i) => ({ ...q, no: i + 1 }));
  const draft = store.get(draftKey(name)), ans = {};
  for (const q of questions) {
    const old = draft?.a?.[q.id];
    ans[q.id] = old && old[0] === sign(q) && old[1].length === q.blanks ? old[1] : Array(q.blanks).fill('');
  }
  exam = { name, questions, segs: split(questions), ans, seg: 0, cur: draft?.cur ?? null, sent: false };
  const next = nextBlank();
  exam.seg = next ? segOf(next) : 0;
  // 題目多才需要先看分段；接續作答時直接回到上次的位置
  if (resume || exam.segs.length === 1) openSeg(exam.seg, { history: 'replace', to: resume ? next : null });
  else openMap('replace');
}
const segOf = (q) => exam.segs.findIndex((s) => s.includes(q));
const missing = () => exam.questions.filter((q) => !filled(q, exam.ans));
function nextBlank() {
  const miss = missing(), at = exam.questions.findIndex((q) => q.id === exam.cur);
  return miss.find((q) => q.no > at) || miss[0];
}
const leave = () => ['離開，進度會保留', () => openItems()];
const num = (q, cls, label) => `<button type="button" class="num ${cls}" data-q="${q.id}" aria-label="第 ${q.no} 題，${label}">${q.no}</button>`;

function drawMap() {
  const total = exam.questions.length, miss = missing().length;
  $('map-title').textContent = `已答 ${total - miss}，共 ${total} 題`;
  $('map-note').textContent = wide.matches ? '藍底已答，白底未答。點題號直接跳過去。' : '點任一段展開題號，點題號直接跳過去。';
  const opened = new Set([...$('map').querySelectorAll('.sg.open')].map((d) => Number(d.dataset.s)));
  if (!opened.size) opened.add(exam.seg);
  $('map').innerHTML = exam.segs.map((s, i) => {
    const left = s.filter((q) => !filled(q, exam.ans)), n = s.length - left.length;
    const st = !left.length ? ['ok', '已完成'] : !n ? ['', `${s.length} 題`] : left.length <= 2 ? ['miss', `缺第 ${left.map((q) => q.no).join('、')} 題`] : ['part', `已答 ${n} / ${s.length}`];
    return `<div class="sg ${opened.has(i) ? 'open' : ''} ${i === exam.seg ? 'cur' : ''}" data-s="${i}"><button type="button" class="sg-h" aria-expanded="${opened.has(i)}"><span><b>第 ${i + 1} 段</b><small>${s[0].no} 至 ${s.at(-1).no}</small></span><em class="${st[0]}">${st[1]}</em></button>
      <div class="nums">${s.map((q) => num(q, filled(q, exam.ans) ? 'ok' : '', filled(q, exam.ans) ? '已答' : '未答')).join('')}</div></div>`;
  }).join('');
  $('map').querySelectorAll('.sg-h').forEach((b) => b.onclick = () => b.setAttribute('aria-expanded', b.parentElement.classList.toggle('open')));
  const next = nextBlank();
  $('map-bar').innerHTML = `<button type="button" class="btn ${next ? '' : 'primary'}" id="map-send">交卷</button>${next ? `<button type="button" class="btn primary" id="map-go">${miss === total ? '開始作答' : `從第 ${next.no} 題繼續`}</button>` : ''}`;
  $('map-send').onclick = () => openConfirm();
  if (next) $('map-go').onclick = () => openSeg(segOf(next), { to: next });
  mark();
}
function drawStrip() {
  const s = exam.segs[exam.seg], n = s.filter((q) => filled(q, exam.ans)).length;
  $('strip').innerHTML = s.map((q) => num(q, filled(q, exam.ans) ? 'ok' : '', filled(q, exam.ans) ? '已答' : '未答')).join('');
  $('seg-note').textContent = `${exam.segs.length > 1 ? '本段' : ''}已答 ${n} / ${s.length}，${canSave ? '答案自動保存在這台裝置' : '這台裝置無法保存，請一次完成'}`;
  mark();
}
// 標出目前作答的題號
function mark() {
  document.querySelectorAll('#map .num,#strip .num').forEach((b) => b.classList.toggle('on', document.body.dataset.view === 'seg' && b.dataset.q === String(exam.cur)));
}
$('map').addEventListener('click', jump); $('strip').addEventListener('click', jump);
function jump(e) {
  const b = e.target.closest('.num'); if (!b) return;
  const q = exam.questions.find((x) => String(x.id) === b.dataset.q), s = segOf(q);
  if (s === exam.seg && document.body.dataset.view === 'seg') focusQ(q); else openSeg(s, { to: q });
}
function focusQ(q) {
  const el = $('q-' + q.id); if (!el) return;
  exam.cur = q.id; mark();
  el.scrollIntoView({ block: 'start' });
  (el.querySelector('input:checked') || el.querySelector('input'))?.focus({ preventScroll: true });
}
function openMap(mode = 'push') {
  if (wide.matches) return openSeg(exam.seg, { history: mode }); // 電腦版題號與題目並排，不需要單獨的題號畫面
  show('map', { title: exam.name, act: leave(), history: mode });
  drawMap();
}
function drawQuestions() {
  $('questions').innerHTML = exam.segs[exam.seg].map((q) => {
    const a = exam.ans[q.id];
    if (q.qtype === '填充') {
      const box = (k) => `<input type="text" data-q="${q.id}" data-k="${k}" value="${esc(a[k])}" autocomplete="off" autocapitalize="off" enterkeyhint="next" aria-label="第 ${q.no} 題第 ${k + 1} 格">`;
      const parts = q.stem.split(new RegExp(BLANK, 'g'));
      const body = parts.length > 1 ? parts.map((p, k) => esc(p) + (k < parts.length - 1 ? box(k) : '')).join('') : `${esc(q.stem)}<br>${box(0)}`;
      return `<div class="q" id="q-${q.id}"><b>${q.no}</b><div class="stem">${body}</div></div>`;
    }
    return `<div class="q" id="q-${q.id}" role="radiogroup" aria-label="第 ${q.no} 題"><b>${q.no}</b><div class="stem choice">${esc(q.stem)}${(q.options || []).map((o, k) => `<label class="opt"><input type="radio" name="q${q.id}" value="${k + 1}" data-q="${q.id}" data-k="0" ${a[0] === String(k + 1) ? 'checked' : ''}><span>(${k + 1}) ${esc(o)}</span></label>`).join('')}</div></div>`;
  }).join('');
}
function openSeg(i, { history: mode = 'push', to = null } = {}) {
  exam.seg = i;
  if (to) exam.cur = to.id; else if (!exam.segs[i].some((q) => q.id === exam.cur)) exam.cur = exam.segs[i][0].id;
  const many = exam.segs.length > 1, s = exam.segs[i], end = i === exam.segs.length - 1;
  $('seg-title').textContent = many ? `第 ${i + 1} 段，第 ${s[0].no} 至 ${s.at(-1).no} 題` : `共 ${s.length} 題`;
  drawQuestions();
  $('seg-bar').innerHTML = `${many && (i || !wide.matches) ? `<button type="button" class="btn" id="seg-prev">${i ? '上一段' : '看全部題號'}</button>` : ''}<button type="button" class="btn primary" id="seg-next">${end ? '檢查並交卷' : `做第 ${i + 2} 段`}</button>`;
  if ($('seg-prev')) $('seg-prev').onclick = () => (i ? openSeg(i - 1) : openMap());
  $('seg-next').onclick = () => (end ? openConfirm() : openSeg(i + 1));
  show('seg', { title: exam.name, act: many && !wide.matches ? ['看全部題號', () => openMap()] : leave(), history: mode });
  // 換段時，題號清單只展開目前這一段
  $('map').innerHTML = '';
  drawMap(); drawStrip();
  if (to) focusQ(to);
}
function onAnswer(e) {
  const el = e.target;
  if (!el.dataset.q) return;
  exam.ans[el.dataset.q][Number(el.dataset.k)] = el.value.trim();
  exam.cur = Number(el.dataset.q);
  saveDraft(); drawMap(); drawStrip();
}
$('questions').addEventListener('input', onAnswer);
$('questions').addEventListener('focusin', (e) => { if (e.target.dataset.q) { exam.cur = Number(e.target.dataset.q); mark(); } });
$('questions').onsubmit = (e) => e.preventDefault();
// 按 Enter 跳到下一格，該段最後一格則移到「下一段」
$('questions').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing || e.target.type !== 'text') return;
  e.preventDefault();
  const boxes = [...$('questions').querySelectorAll('input')], next = boxes[boxes.indexOf(e.target) + 1];
  if (!next) return $('seg-next').focus();
  next.focus({ preventScroll: true });
  // 只捲動需要的距離，讓下一格落在題號列下方、鍵盤上方
  const r = next.getBoundingClientRect(), v = window.visualViewport, strip = $('strip').offsetParent ? document.querySelector('.seg-top').getBoundingClientRect().bottom : 0;
  const top = strip + 12, low = (v ? v.offsetTop + v.height : innerHeight) - 60;
  if (r.top < top || r.bottom > low) window.scrollBy({ top: r.top - top - 40, behavior: 'instant' });
});

// 手機鍵盤：點題目文字或空白處就收起，也可以按「收起鍵盤」
const isText = (el) => el?.matches?.('input[type=text]');
const hideKeyboard = () => { if (isText(document.activeElement)) document.activeElement.blur(); };
let down = null;
document.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
document.addEventListener('pointerup', (e) => {
  if (e.pointerType === 'mouse' || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 10) return;
  if (!e.target.closest('input,button,a,label')) hideKeyboard();
});
$('kb-hide').onclick = hideKeyboard;
document.addEventListener('focusin', (e) => document.body.classList.toggle('typing', isText(e.target)));
document.addEventListener('focusout', () => document.body.classList.remove('typing'));
// 按題號換題時不要先失焦，鍵盤和「收起鍵盤」才不會閃一下
$('strip').addEventListener('mousedown', (e) => { if (isText(document.activeElement)) e.preventDefault(); });
// iPhone 打開鍵盤會把整頁往上推，題號列要跟著可見範圍走，不然「收起鍵盤」會被推出畫面
const vv = window.visualViewport;
function followView() {
  const y = vv.scale < 1.05 ? Math.max(0, Math.round(vv.offsetTop)) : 0; // 使用者自己放大時不處理
  document.documentElement.style.setProperty('--vv', `${y}px`);
}
if (vv) { vv.addEventListener('resize', followView); vv.addEventListener('scroll', followView); }

// ---------- 4. 交卷 ----------
function openConfirm(mode = 'push') {
  const miss = missing(), total = exam.questions.length;
  $('cf-title').textContent = miss.length ? `還有 ${miss.length} 題沒填` : `${total} 題都填好了`;
  $('cf-note').textContent = `${miss.length ? '點題號回去補答。直接交卷，沒填的題目算答錯。' : ''}將以「${me.name}（${me.unit}）」交卷，交卷後不能修改。`;
  $('cf-list').innerHTML = miss.map((q) => `<button type="button" class="row" data-q="${q.id}"><b>第 ${q.no} 題</b><span class="go">${exam.segs.length > 1 ? `第 ${segOf(q) + 1} 段，` : ''}去補答</span></button>`).join('');
  $('cf-list').querySelectorAll('button').forEach((b) => b.onclick = () => goFill(miss.find((q) => String(q.id) === b.dataset.q)));
  $('cf-err').textContent = '';
  $('cf-bar').innerHTML = miss.length
    ? `<button type="button" class="btn" id="cf-send">仍要交卷</button><button type="button" class="btn primary" id="cf-fix">補答第 ${miss[0].no} 題</button>`
    : '<button type="button" class="btn primary" id="cf-send">交卷</button>';
  if (miss.length) $('cf-fix').onclick = () => goFill(miss[0]);
  $('cf-send').onclick = send;
  show('confirm', { title: exam.name, act: ['回去作答', () => openSeg(exam.seg)], history: mode });
}
const goFill = (q) => openSeg(segOf(q), { to: q });
async function send() {
  const x = exam, btn = $('cf-send'), text = btn.textContent;
  document.querySelectorAll('[data-for=confirm] button,#hd-act').forEach((b) => b.disabled = true);
  btn.textContent = '判分中…'; $('cf-err').textContent = '';
  try {
    const res = await rpc('quiz_submit', { p_staff_id: me.id, p_unit: me.unit, p_work_item: x.name, p_answers: x.ans });
    x.sent = true;
    store.del(draftKey(x.name));
    store.set(doneKey(), { ...(store.get(doneKey()) || {}), [x.name]: { score: res.score, pending: res.pending, at: Date.now() } });
    result = { res, exam: x, tab: null };
    openResult('replace');
  } catch (e) {
    btn.textContent = text;
    $('cf-err').textContent = `交卷沒有成功，答案還在，請檢查網路後再按一次。（${e.message}）`;
  } finally {
    document.querySelectorAll('[data-for=confirm] button,#hd-act').forEach((b) => b.disabled = false);
  }
}

// ---------- 5. 成績 ----------
const KIND = { wrong: '答錯', pending: '待複核', correct: '答對' };
const kind = (it) => (it.result === 'correct' || it.result === 'pending' ? it.result : 'wrong');
function openResult(mode = 'push') {
  const { res, exam: x } = result, by = Object.fromEntries(res.items.map((it) => [it.id, it]));
  const wrong = res.total - res.correct - res.pending;
  result.segs = x.segs.map((s, i) => ({ i, qs: s.filter((q) => by[q.id]).map((q) => ({ q, it: by[q.id], k: kind(by[q.id]) })) }));
  for (const s of result.segs) s.bad = s.qs.filter((r) => r.k === 'wrong').length;
  result.tab ||= wrong ? 'wrong' : res.pending ? 'pending' : 'all';
  $('res-score').innerHTML = `${esc(res.score)}<small> 分</small>`;
  $('res-tags').innerHTML = `<span class="tag wrong">答錯 ${wrong}</span><span class="tag pending">待複核 ${res.pending}</span><span class="tag">答對 ${res.correct}</span>`;
  $('res-note').textContent = `${res.name}，共 ${res.total} 題。${res.pending ? '待複核的答案與標準答案相近，主管判對後會加分。' : ''}`;
  const worst = [...result.segs].sort((a, b) => (wide.matches ? a.i - b.i : b.bad - a.bad || a.i - b.i));
  $('res-map').innerHTML = worst.map((s) => `<div class="rs ${s.qs.every((r) => r.k === 'correct') ? 'clean' : ''}"><b>第 ${s.i + 1} 段<small>${s.bad ? `錯 ${s.bad} 題` : '待複核'}</small></b><div class="nums">${s.qs.map((r) => num(r.q, r.k === 'correct' ? 'right' : r.k, KIND[r.k])).join('')}</div></div>`).join('');
  drawResult();
  show('result', { title: x.name, act: ['回我的測驗', () => openItems()], history: mode });
}
function drawResult() {
  const { res, tab, segs, exam: x } = result;
  const tabs = [['wrong', `答錯 ${res.total - res.correct - res.pending}`], ['pending', `待複核 ${res.pending}`], ['all', `全部 ${res.total}`]];
  $('res-tabs').innerHTML = tabs.map(([k, t]) => `<button type="button" data-t="${k}" aria-pressed="${k === tab}">${t}</button>`).join('');
  $('res-tabs').querySelectorAll('button').forEach((b) => b.onclick = () => { result.tab = b.dataset.t; drawResult(); });
  // 錯題依「錯最多的段」排前面；看全部時照題號
  const order = tab === 'wrong' ? [...segs].sort((a, b) => b.bad - a.bad || a.i - b.i) : segs;
  $('res-list').innerHTML = order.map((s) => {
    const rows = s.qs.filter((r) => tab === 'all' || r.k === tab);
    if (!rows.length) return '';
    return (segs.length > 1 ? `<h2>第 ${s.i + 1} 段${tab === 'wrong' ? `，錯 ${s.bad} 題` : ''}</h2>` : '') + rows.map((r) => answer(r, x)).join('');
  }).join('') || `<p class="mute">${tab === 'wrong' ? '沒有答錯的題目。' : '沒有待複核的題目。'}</p>`;
}
function answer({ q, it, k }, x) {
  const raw = x.ans[q.id], opt = (n) => `(${n}) ${(it.options || [])[Number(n) - 1] ?? ''}`, fill = it.qtype === '填充';
  const given = !raw.some((v) => v) ? '未作答' : fill ? raw.map((v) => v || '＿').join('、') : opt(raw[0]);
  const right = fill ? String(it.answer).split('｜').join('、') : opt(it.answer);
  return `<article class="a" id="a-${q.id}"><div class="a-h"><b>第 ${q.no} 題</b><span class="tag ${k}">${KIND[k]}</span></div><p>${esc(q.stem)}</p>
    <p>你的答案：${esc(given)}<br><b>正確答案：${esc(right)}</b>${k !== 'correct' && it.feedback ? `<br>${esc(it.feedback)}` : ''}</p></article>`;
}
$('res-map').addEventListener('click', (e) => {
  const b = e.target.closest('.num'); if (!b) return;
  if (!$('a-' + b.dataset.q)) { result.tab = 'all'; drawResult(); }
  document.querySelectorAll('.a.hit').forEach((a) => a.classList.remove('hit'));
  const el = $('a-' + b.dataset.q);
  el.classList.add('hit'); el.scrollIntoView({ block: 'start' });
});
$('again').onclick = () => openItems();

wide.addEventListener('change', () => {
  const v = document.body.dataset.view;
  if (v === 'seg') openSeg(exam.seg, { history: 'none' }); else if (v === 'map') openMap('none'); else if (v === 'result') openResult('none');
});

// ---------- 啟動 ----------
async function boot() {
  const saved = store.get('sopquiz.me');
  if (!saved) return openWho('replace');
  try {
    // 名單可能已異動（離職、留停、換工地），先確認還在名單上
    const people = await rpc('quiz_people', { p_unit: saved.unit });
    if (people.some((p) => String(p.id) === String(saved.id) && p.name === saved.name)) { me = saved; return openItems('replace'); }
    store.del('sopquiz.me');
    openWho('replace');
  } catch (e) { openError(e, boot); }
}
boot();
