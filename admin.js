import { auth, rpc } from './admin-api.js?v=15';

const $ = (id) => document.getElementById(id);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (t) => new Date(t).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const day = (d) => (d ? String(d).slice(0, 10).replaceAll('-', '/') : '');
const slots = (s) => String(s ?? '').split('｜').join('、');
const givenText = (g) => (Array.isArray(g) ? g.filter((x) => x !== '').join('、') : (g ?? ''));
const wide = window.matchMedia('(min-width:900px)');
let XLSX = null;
let isAdmin = false;

// 表格：cols 為 [表頭, 樣式]；手機版由 data-l 顯示欄名，樣式含 nl 時不顯示
function table(cols, rows, cls = '') {
  return `<table class="${cls}"><thead><tr>${cols.map(([h, c = '']) => `<th scope="col" class="${c}">${h}</th>`).join('')}</tr></thead><tbody>` +
    rows.map((r) => `<tr class="${r.cls || ''}" ${r.attr || ''}>${r.cells.map((v, i) => { const [h, c = ''] = cols[i]; return `<td class="${c}${v === '' ? ' none' : ''}"${h && !/\bnl\b/.test(c) ? ` data-l="${h}"` : ''}>${v}</td>`; }).join('')}</tr>`).join('') + '</tbody></table>';
}
const empty = (t) => `<p class="mute">${t}</p>`;
function msg(id, text, ok = false) { const el = $(id); el.textContent = text; el.classList.toggle('ok', ok); }
// 載入一塊資料：失敗時顯示原因與重試按鈕；連續切換時只採用最後一次
const turn = {};
async function load(box, get, draw) {
  const el = $(box), n = (turn[box] = (turn[box] || 0) + 1);
  el.innerHTML = empty('載入中…');
  try {
    const data = await get();
    if (n === turn[box]) draw(data);
  } catch (e) {
    if (n !== turn[box]) return;
    el.innerHTML = `<p class="err">載入失敗。（${esc(e.message)}）</p><button type="button" class="btn">重新載入</button>`;
    el.querySelector('button').onclick = () => load(box, get, draw);
  }
}
// 確認視窗：影響別人權限或作答資格的動作，先確認再執行
function ask(title, text, okText) {
  $('ask-t').textContent = title; $('ask-m').textContent = text; $('ask-ok').textContent = okText;
  return new Promise((done) => {
    const d = $('ask');
    d.returnValue = '';
    $('ask-ok').onclick = () => d.close('ok'); $('ask-no').onclick = () => d.close('');
    d.onclose = () => done(d.returnValue === 'ok');
    d.showModal();
  });
}

// 可搜尋的選單：保留原本的 select 當資料來源，外觀換成按鈕加面板，電腦版一次看到全部選項
const norm = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s/g, '').replace(/臺/g, '台');
function picker(id, hint) {
  const sel = $(id), label = document.querySelector(`label[for="${id}"]`), box = document.createElement('div');
  box.className = 'pick';
  box.innerHTML = `<button type="button" class="pick-btn" id="${id}-btn" aria-expanded="false"></button><div class="pick-panel" hidden><div class="pick-find"><input type="text" placeholder="${hint}" aria-label="${hint}" autocomplete="off"></div><div class="pick-list"></div></div>`;
  sel.after(box); sel.hidden = true;
  const [btn, panel] = box.children, q = panel.querySelector('input'), list = panel.lastElementChild;
  label.htmlFor = btn.id; label.id = `${id}-label`; btn.setAttribute('aria-labelledby', `${label.id} ${btn.id}`);
  const sync = () => { btn.textContent = sel.selectedOptions[0]?.textContent || ''; };
  const draw = () => {
    const k = norm(q.value), all = [...sel.options], byName = all.filter((o) => norm(o.textContent).includes(k));
    const rows = k ? [...byName, ...all.filter((o) => !byName.includes(o) && aliases[o.value]?.some((a) => norm(a).includes(k)))] : all;
    list.innerHTML = rows.map((o) => `<button type="button" data-v="${esc(o.value)}" ${o.selected ? 'aria-current="true"' : ''}>${esc(o.textContent)}</button>`).join('') || empty('找不到符合的項目。');
  };
  const open = (on) => {
    panel.hidden = !on; btn.setAttribute('aria-expanded', on);
    if (!on) return;
    q.value = ''; draw();
    panel.classList.remove('end'); panel.style.maxHeight = '';
    panel.classList.toggle('many', sel.options.length > 30); // 選項多時排四欄
    // 高度不超出畫面；下方空間太小時仍保留可用的高度
    const room = innerHeight - panel.getBoundingClientRect().top - 16 - (wide.matches ? 0 : $('nav').offsetHeight);
    panel.style.maxHeight = `${Math.max(room, 280)}px`;
    if (panel.getBoundingClientRect().right > document.documentElement.clientWidth - 16) panel.classList.add('end');
    // 手機不自動叫出鍵盤，先看到選項
    if (wide.matches) q.focus(); else list.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  };
  btn.onclick = () => open(panel.hidden);
  q.oninput = draw;
  list.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const changed = sel.value !== b.dataset.v;
    sel.value = b.dataset.v; open(false); btn.focus();
    if (changed) sel.dispatchEvent(new Event('change'));
  };
  box.onkeydown = (e) => {
    if (e.isComposing) return;
    const all = [...list.querySelectorAll('button')], at = all.indexOf(document.activeElement);
    if (e.key === 'Escape' && !panel.hidden) { open(false); btn.focus(); }
    else if (e.key === 'Enter' && e.target === q) { e.preventDefault(); if (q.value.trim()) all[0]?.click(); }
    else if (!panel.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); const to = at + (e.key === 'ArrowDown' ? 1 : -1); (to < 0 ? q : all[Math.min(to, all.length - 1)])?.focus(); }
  };
  document.addEventListener('pointerdown', (e) => { if (!box.contains(e.target) && !panel.hidden) open(false); });
  box.addEventListener('focusout', (e) => { if (e.relatedTarget && !box.contains(e.relatedTarget) && !panel.hidden) open(false); });
  sel.addEventListener('change', sync);
  new MutationObserver(sync).observe(sel, { childList: true });
  sync();
}
for (const id of ['b-item', 's-item', 'f-item']) picker(id, '輸入名稱或俗稱');
picker('f-unit', '輸入工地或部門');

// ---------- 登入 ----------
const here = () => location.origin + location.pathname;
$('login').onsubmit = async (e) => {
  e.preventDefault(); msg('login-msg', '');
  const { error } = await auth.signInWithPassword({ email: $('email').value.trim(), password: $('pw').value });
  if (error) msg('login-msg', error.message.includes('Invalid') ? 'Email 或密碼錯誤' : error.message); else boot();
};
$('btn-signup').onclick = async () => {
  msg('login-msg', '');
  if ($('pw').value.length < 8) return msg('login-msg', '密碼至少 8 碼');
  const { data, error } = await auth.signUp({ email: $('email').value.trim(), password: $('pw').value, options: { emailRedirectTo: here() } });
  if (error) return msg('login-msg', /Database error|未受邀/.test(error.message) ? '此 Email 未受邀，或邀請已超過 3 天，請洽管理員重新邀請。' : error.message);
  if (data.session) { history.replaceState(null, '', location.pathname); boot(); }
  else msg('login-msg', '帳號已建立，請到信箱點確認連結，再回來登入。', true);
};
$('btn-forgot').onclick = async () => {
  const email = $('email').value.trim();
  if (!email) return msg('login-msg', '請先輸入 Email');
  const { error } = await auth.resetPasswordForEmail(email, { redirectTo: here() });
  if (error) msg('login-msg', error.message); else msg('login-msg', '已寄出重設密碼信，請到信箱點連結後設定新密碼。', true);
};
// 修改密碼（登入中）或從重設信連結回來
let recovering = false;
function openChpw(title) {
  $('chpw-title').textContent = title; msg('chpw-msg', ''); $('pw1').value = $('pw2').value = '';
  $('chpw').hidden = false; $('login').hidden = true; $('app').hidden = true; $('nav').hidden = true;
  $('chpw-cancel').hidden = recovering;
}
const closeChpw = () => { $('chpw').hidden = true; $('app').hidden = false; $('nav').hidden = false; };
$('chpw-open').onclick = () => { menu(false); openChpw('修改密碼'); };
$('chpw-cancel').onclick = closeChpw;
$('chpw').onsubmit = async (e) => {
  e.preventDefault();
  if ($('pw1').value.length < 8) return msg('chpw-msg', '密碼至少 8 碼');
  if ($('pw1').value !== $('pw2').value) return msg('chpw-msg', '兩次輸入的密碼不同');
  const { error } = await auth.updateUser({ password: $('pw1').value });
  if (error) return msg('chpw-msg', error.message);
  recovering = false; $('chpw').hidden = true;
  history.replaceState(null, '', location.pathname);
  boot();
};
auth.onAuthStateChange((event) => { if (event === 'PASSWORD_RECOVERY') { recovering = true; openChpw('設定新密碼'); } });
$('logout').onclick = async () => { await auth.signOut(); location.reload(); };
function menu(open) { $('acct-menu').hidden = !open; $('acct-btn').setAttribute('aria-expanded', open); }
$('acct-btn').onclick = () => menu($('acct-menu').hidden);
document.addEventListener('click', (e) => { if (!$('acct').contains(e.target)) menu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') menu(false); });

async function boot() {
  const { data } = await auth.getSession();
  if (!data.session || recovering) return;
  try {
    if (!(await rpc('is_manager'))) { await auth.signOut(); return msg('login-msg', '這個帳號不在主管名單內。'); }
    isAdmin = (await rpc('my_role')) === 'admin';
    if (recovering) return;
    $('who').innerHTML = `<b title="${esc(data.session.user.email)}">${esc(data.session.user.email)}</b>${isAdmin ? '管理員' : '主管'}`;
    $$('.admin-only').forEach((el) => { el.hidden = !isAdmin; });
    $('login').hidden = true; $('home').hidden = true;
    $('acct').hidden = false; $('app').hidden = false; $('nav').hidden = false;
    // 有事要處理就先看待處理，沒有就直接看成績
    const n = await refreshTodo();
    openPage(n ? 'todo' : 'score');
  } catch (e) { msg('login-msg', `無法載入後台，請重新登入。（${e.message}）`); $('login').hidden = false; }
}

// ---------- 主選單與分頁 ----------
const tabs = { score: 'rec', set: 'bank' };
const open = {
  todo: () => { loadPending(); loadHr(); },
  rec: () => { closeDetail(); loadAttempts(); }, rate: () => loadItems('s-item', loadStats),
  bank: () => loadItems('b-item', loadBank), sync: loadSync, mgr: loadMgr,
};
function openPage(p) {
  $$('#nav button').forEach((b) => (b.dataset.p === p ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  $$('.page').forEach((s) => { s.hidden = s.dataset.p !== p; });
  window.scrollTo(0, 0);
  if (p === 'todo') open.todo(); else openTab(p, tabs[p]);
}
function openTab(p, t) {
  tabs[p] = t;
  $$(`[data-tabs=${p}] button`).forEach((b) => b.setAttribute('aria-pressed', b.dataset.t === t));
  $$(`.page[data-p=${p}] [data-tab]`).forEach((d) => { d.hidden = d.dataset.tab !== t; });
  open[t]();
}
$$('#nav button').forEach((b) => { b.onclick = () => openPage(b.dataset.p); });
$$('[data-tabs] button').forEach((b) => { b.onclick = () => openTab(b.closest('[data-tabs]').dataset.tabs, b.dataset.t); });

// ---------- 1. 待處理 ----------
let pendingN = 0, hrN = 0;
// 名單只有管理員能確認，所以一般主管的數字只算待複核
function showTodo() {
  const n = pendingN + (isAdmin ? hrN : 0);
  $('todo-n').textContent = n; $('todo-n').hidden = !n;
  $('p-title').textContent = pendingN ? `作答待複核，還有 ${pendingN} 題` : '作答待複核';
  $('h-title').textContent = hrN ? `名單待確認，${hrN} 人` : '名單待確認';
  return n;
}
async function refreshTodo() {
  const [p, h] = await Promise.all([rpc('admin_pending'), rpc('admin_hr_unmatched')]);
  pendingN = p.length; hrN = h.length;
  return showTodo();
}
function loadPending() {
  return load('p-list', () => rpc('admin_pending'), (rows) => {
    pendingN = rows.length; showTodo();
    if (!rows.length) { $('p-list').innerHTML = empty('目前沒有待複核的作答。'); return; }
    $('p-list').innerHTML = table([['同仁', 'nl'], ['題目', 'nl'], ['標準答案', 'half'], ['同仁作答', 'half'], ['判定', 'n nl']], rows.map((r) => ({ attr: `data-id="${r.answer_id}"`, cells: [
      `<b>${esc(r.work_item)}</b><br>${esc(r.unit)}，${esc(r.staff_name)}<br><span class="mute">${fmt(r.submitted_at)}</span>`,
      `${esc(r.stem)}<span class="mute">（第 ${r.qno} 題）</span>`, `<b>${esc(slots(r.answer))}</b>`, `<span class="warn">${esc(givenText(r.given))}</span>`, '<div class="judge"></div>'] })));
    $$('tr[data-id]', $('p-list')).forEach((tr) => judge(tr, null));
  });
}
// 判定後留在原處，按錯可以立刻改判；重新整理後才從清單移除
function judge(tr, done) {
  const box = tr.querySelector('.judge');
  box.innerHTML = done === null
    ? '<button type="button" class="btn sm" data-ok="0">判錯</button><button type="button" class="btn sm" data-ok="1">判對</button>'
    : `<span class="${done ? 'ok' : 'bad'}">已判${done ? '對' : '錯'}</span><button type="button" class="btn sm" data-ok="${done ? 0 : 1}">改判${done ? '錯' : '對'}</button>`;
  $$('button', box).forEach((b) => { b.onclick = async () => {
    const ok = b.dataset.ok === '1';
    $$('button', box).forEach((x) => { x.disabled = true; });
    try {
      await rpc('admin_review', { p_answer_id: Number(tr.dataset.id), p_correct: ok });
      if (done === null) { pendingN--; showTodo(); }
      judge(tr, ok);
    } catch (e) { judge(tr, done); box.insertAdjacentHTML('beforeend', `<span class="bad">沒有存成功，請再按一次。（${esc(e.message)}）</span>`); }
  }; });
}
function loadHr() {
  $('h-note').textContent = `人資異動和通訊錄的部門對不上，系統不會自動停用。${isAdmin ? '確認是同一人後，系統會依人資記錄停用，成績保留。' : '由管理員確認，這裡僅供查看。'}`;
  return load('h-list', () => rpc('admin_hr_unmatched'), (rows) => {
    hrN = rows.length; showTodo();
    if (!rows.length) { $('h-list').innerHTML = empty('沒有需要確認的人員。'); return; }
    const cols = [['姓名', 'nl'], ['異動', 'nl'], ['人資記錄部門', 'half'], ['通訊錄部門', 'half']];
    if (isAdmin) cols.push(['處理', 'n nl']);
    $('h-list').innerHTML = table(cols, rows.map((r, i) => ({ cells: [`<b>${esc(r.name)}</b>`,
      `${esc(r.kind)}${r.effective_date ? `，${day(r.effective_date)}${r.end_date ? ` 至 ${day(r.end_date)}` : ' 生效'}` : ''}`, esc(r.hr_dept), esc(r.roster_dept),
      ...(isAdmin ? [`<div class="judge"><button type="button" class="btn sm" data-i="${i}">是同一人</button></div>`] : [])] })));
    $$('button[data-i]', $('h-list')).forEach((b) => { b.onclick = async () => {
      const r = rows[Number(b.dataset.i)];
      if (!(await ask(`確認 ${r.name} 是同一人？`, `確認後，系統會依人資記錄（${r.kind}${r.effective_date ? `，${day(r.effective_date)} 生效` : ''}）停用作答資格，之後同步也會保留這個確認。歷史成績保留。`, '是同一人'))) return;
      b.disabled = true;
      try { await rpc('admin_hr_confirm', { p_name: r.name, p_hr_dept: r.hr_dept, p_roster_dept: r.roster_dept }); loadHr(); }
      catch (e) { b.disabled = false; b.insertAdjacentHTML('afterend', `<span class="bad">沒有存成功。（${esc(e.message)}）</span>`); }
    }; });
  });
}

// ---------- 2. 成績紀錄 ----------
const PAGE = 100;
let attempts = [], shown = PAGE;
function loadAttempts() {
  shown = PAGE;
  return load('a-list', () => rpc('admin_attempts', { p_from: $('f-from').value || null, p_to: $('f-to').value || null }), (rows) => {
    attempts = rows;
    const opts = (id, vals) => { const cur = $(id).value; $(id).innerHTML = '<option value="">全部</option>' + [...new Set(vals)].sort().map((v) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(v)}</option>`).join(''); };
    getItems().catch(() => {}); // 別名只影響搜尋，取不到時仍可用正式名稱
    opts('f-item', attempts.map((a) => a.work_item)); opts('f-unit', attempts.map((a) => a.unit));
    renderAttempts();
  });
}
const filtered = () => attempts.filter((a) => (!$('f-item').value || a.work_item === $('f-item').value) && (!$('f-unit').value || a.unit === $('f-unit').value));
function renderAttempts() {
  const rows = filtered();
  const avg = rows.length ? (rows.reduce((s, a) => s + Number(a.score), 0) / rows.length).toFixed(1) : '—';
  $('a-sum').innerHTML = [['平均分數', `${avg} 分`], ['作答人數', `${new Set(rows.map((a) => a.staff_name + a.unit)).size} 人`], ['交卷筆數', `${rows.length} 筆`]].map(([k, v]) => `<div><p>${k}</p><b>${v}</b></div>`).join('');
  const on = [$('f-from').value || $('f-to').value ? `${day($('f-from').value) || '最早'} 至 ${day($('f-to').value) || '今天'}` : '', $('f-item').value, $('f-unit').value].filter(Boolean);
  $('filter-sum').textContent = on.length ? `篩選：${on.join('，')}` : '篩選與下載';
  if (!rows.length) { $('a-list').innerHTML = empty('這個條件下沒有成績。請調整日期、工項或工地。'); return; }
  $('a-list').innerHTML = table([['姓名', 'nl'], ['工地／部門', 'nl sub'], ['交卷時間', 'nl sub'], ['分數（分）', 'n nl sc'], ['答對 / 題數', 'n nl sub'], ['待複核', 'n nl pd']], rows.slice(0, shown).map((a) => ({ cells: [
    `<button type="button" class="link" data-id="${esc(a.id)}"><b>${esc(a.staff_name)}，${esc(a.work_item)}</b></button>`, esc(a.unit), fmt(a.submitted_at), `<b>${esc(a.score)}</b>`, `${wide.matches ? '' : '答對 '}${a.correct} / ${a.total}`, a.pending ? `<span class="warn">${a.pending} 題${wide.matches ? '' : '待複核'}</span>` : ''] })), 'scores') +
    (rows.length > shown ? `<button type="button" class="btn" id="a-more">再顯示 ${Math.min(PAGE, rows.length - shown)} 筆（共 ${rows.length} 筆）</button>` : '');
  $$('button[data-id]', $('a-list')).forEach((b) => { b.onclick = () => showDetail(attempts.find((a) => String(a.id) === b.dataset.id)); });
  if ($('a-more')) $('a-more').onclick = () => { shown += PAGE; renderAttempts(); };
}
$('f-from').onchange = loadAttempts; $('f-to').onchange = loadAttempts;
$('f-item').onchange = () => { shown = PAGE; renderAttempts(); }; $('f-unit').onchange = $('f-item').onchange;
const syncFilter = () => { if (wide.matches) $('filter').open = true; };
wide.addEventListener('change', () => { syncFilter(); if (attempts.length) renderAttempts(); }); syncFilter();
$('f-csv').onclick = () => {
  const rows = [['交卷時間', '工地／部門', '姓名', '工項', '分數', '答對', '待複核', '題數'], ...filtered().map((a) => [fmt(a.submitted_at), a.unit, a.staff_name, a.work_item, a.score, a.correct, a.pending, a.total])];
  const csv = '\uFEFF' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  link.download = `SOP測驗成績_${new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' })}.csv`; link.click();
};

// 作答明細：手機的返回鍵會回到成績紀錄
const KIND = { wrong: '答錯', pending: '待複核', correct: '答對' };
const kind = (r) => (r === 'correct' || r === 'pending' ? r : 'wrong');
let backTo = 0;
function closeDetail() { $('detail').hidden = true; $('rec').hidden = false; }
window.onpopstate = () => { if (!$('detail').hidden) { closeDetail(); window.scrollTo(0, backTo); } };
function showDetail(a) {
  backTo = window.scrollY;
  history.pushState({ detail: 1 }, '');
  $('rec').hidden = true; $('detail').hidden = false;
  window.scrollTo(0, 0);
  load('detail', () => rpc('admin_attempt_detail', { p_attempt: a.id }), (d) => {
    const n = (k) => d.filter((x) => kind(x.result) === k).length;
    let tab = n('wrong') ? 'wrong' : n('pending') ? 'pending' : 'all';
    const draw = () => {
      const rows = d.filter((x) => tab === 'all' || kind(x.result) === tab);
      $('detail').innerHTML = `<button type="button" class="link" id="d-back">回成績紀錄</button><div><h2>${esc(a.staff_name)}，${esc(a.work_item)}，${esc(a.score)} 分</h2><p class="mute">${esc(a.unit)}，${fmt(a.submitted_at)} 交卷</p></div>
        <div class="tabs">${[['wrong', `答錯 ${n('wrong')}`], ['pending', `待複核 ${n('pending')}`], ['all', `全部 ${d.length}`]].map(([k, t]) => `<button type="button" data-k="${k}" aria-pressed="${k === tab}">${t}</button>`).join('')}</div>
        <div>${rows.map((x) => `<article class="a"><div class="a-h"><b>第 ${x.qno} 題</b><span><span class="tag ${kind(x.result)}">${KIND[kind(x.result)]}</span>${x.reviewed_by ? ' <span class="tag">已複核</span>' : ''}</span></div><p>${esc(x.stem)}</p><p>同仁作答：${esc(givenText(x.given)) || '未作答'}<br><b>標準答案：${esc(slots(x.answer))}</b></p></article>`).join('') || empty('這一類沒有題目。')}</div>`;
      $('d-back').onclick = () => history.back();
      $$('.tabs button', $('detail')).forEach((b) => { b.onclick = () => { tab = b.dataset.k; draw(); }; });
    };
    draw();
  });
}

// ---------- 題目答對率 ----------
let itemNames = null;
const aliases = {}; // 工項別名，選工項時也能用俗稱找
async function getItems() {
  if (!itemNames) { const rows = await rpc('quiz_work_items'); for (const w of rows) aliases[w.name] = w.aliases || []; itemNames = rows.map((w) => w.name); }
}
async function loadItems(sel, then) {
  const box = sel === 's-item' ? 's-list' : 'b-list';
  if ($(sel).options.length) return then();
  return load(box, getItems, () => {
    $(sel).innerHTML = itemNames.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    $(sel).onchange = then;
    then();
  });
}
function loadStats() {
  return load('s-list', () => rpc('admin_question_stats', { p_work_item: $('s-item').value }), (rows) => {
    $('s-list').innerHTML = rows.length ? table([['題目', 'nl'], ['標準答案', ''], ['答對率', 'nl'], ['作答數', 'n half'], ['答錯', 'n half'], ['待複核', 'n half']], rows.map((r) => ({ cells: [
      `<b>第 ${r.qno} 題</b><br>${esc(r.stem)}`, `<b>${esc(slots(r.answer))}</b>`,
      `<div class="meter ${r.rate < 50 ? 'low' : ''}"><i><u style="width:${Number(r.rate)}%"></u></i><b>${esc(r.rate)}%</b></div>`, r.attempts, r.wrong, r.pending || ''] })))
      : empty('這個工項還沒有人作答。');
  });
}

// ---------- 3. 題庫 ----------
let bank = [];
function loadBank() { $('b-sum').textContent = ''; return load('b-list', () => rpc('admin_questions', { p_work_item: $('b-item').value }), (rows) => { bank = rows; renderBank(); }); }
$('b-q').oninput = () => { if (bank.length) renderBank(); };
function renderBank() {
  const k = $('b-q').value.trim();
  const rows = bank.filter((q) => !k || [q.stem, q.answer, q.accepted, q.feedback].some((v) => String(v ?? '').includes(k)));
  const on = bank.filter((q) => q.active).length;
  $('b-sum').textContent = `使用中 ${on} 題${bank.length > on ? `，已停用 ${bank.length - on} 題` : ''}，SOP ${[...new Set(bank.map((q) => q.sop_version).filter(Boolean))].join('、')}。修改題目請改試算表「SOP題庫_填充題版」，30 分鐘內自動同步。`;
  if (!rows.length) { $('b-list').innerHTML = empty(k ? '找不到符合的題目。' : '這個工項沒有題目。'); return; }
  $('b-list').innerHTML = table([['題目', 'nl'], ['答案', ''], ['重要度', 'half'], ['SOP 條文', 'nl']], rows.map((q) => {
    const opt = (q.options || []).map((o, i) => `(${i + 1}) ${esc(o)}`).join('　');
    const ans = q.qtype === '填充' ? slots(q.answer) : `(${q.answer}) ${(q.options || [])[Number(q.answer) - 1] ?? ''}`;
    return { cls: q.active ? '' : 'off', cells: [
      `<b>第 ${q.qno} 題</b>${q.active ? '' : ' <span class="tag">停用</span>'}<br>${esc(q.stem)}${q.qtype !== '填充' && opt ? `<br><span class="mute">${opt}</span>` : ''}`,
      `<b>${esc(ans)}</b>${q.accepted ? `<br><span class="mute">可接受：${esc(q.accepted)}</span>` : ''}`,
      `${esc(q.importance || '')}${q.must ? `${q.importance ? '，' : ''}必考` : ''}`,
      q.sop_clause || q.feedback ? `<details><summary>看條文</summary><p>${q.sop_clause ? `項次 ${esc(q.sop_clause)}<br>` : ''}${esc(q.feedback || '')}</p></details>` : ''] };
  }));
}

// ---------- 下載 Excel ----------
function loadExcelJS() {
  if (window.ExcelJS) return Promise.resolve();
  return new Promise((ok, fail) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
    sc.onload = ok; sc.onerror = () => fail(new Error('Excel 元件載入失敗，請檢查網路後再試'));
    document.head.appendChild(sc);
  });
}
$('dl-open').onclick = () => {
  if (!itemNames) return;
  $('dl-items').innerHTML = itemNames.map((n) => `<label class="check"><input type="checkbox" value="${esc(n)}" ${n === $('b-item').value ? 'checked' : ''}> ${esc(n)}</label>`).join('');
  $('dl-all').checked = false; $('dl-msg').textContent = '';
  $('dl-items').onchange = () => { $('dl-all').checked = $$('input', $('dl-items')).every((c) => c.checked); };
  $('dl-panel').hidden = false;
};
$('dl-all').onchange = () => $$('input', $('dl-items')).forEach((c) => { c.checked = $('dl-all').checked; });
$('dl-cancel').onclick = () => { $('dl-panel').hidden = true; };
$('dl-go').onclick = async () => {
  const picked = [...$('dl-items').querySelectorAll('input:checked')].map((c) => c.value);
  if (!picked.length) { $('dl-msg').textContent = '請至少勾選一個工項'; return; }
  $('dl-go').disabled = true; $('dl-msg').textContent = '產生中…';
  try {
    await loadExcelJS();
    const all = await Promise.all(picked.map((n) => rpc('admin_questions', { p_work_item: n })));
    const wb = new ExcelJS.Workbook();
    const cols = [['編號', 6], ['題目', 60], ['答案', 18], ['可接受答案', 18], ['題型', 7], ['選項', 22], ['重要度', 8], ['必考', 6], ['SOP版號', 9], ['SOP項次', 12], ['答錯意見回饋', 48]];
    picked.forEach((n, i) => {
      const ws = wb.addWorksheet(n.slice(0, 31), { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = cols.map(([header, width]) => ({ header, width }));
      all[i].filter((q) => q.active).forEach((q) => ws.addRow([q.qno, q.stem,
        q.qtype === '填充' ? String(q.answer).split('｜').join('、') : `(${q.answer}) ${(q.options || [])[Number(q.answer) - 1] ?? ''}`,
        q.accepted || '', q.qtype, (q.options || []).map((o, k) => `(${k + 1}) ${o}`).join('\n'), q.importance || '', q.must ? '是' : '',
        q.sop_version || '', q.sop_clause || '', q.feedback || '']));
      ws.eachRow((row, r) => row.eachCell({ includeEmpty: true }, (c, col) => {
        c.alignment = { wrapText: true, vertical: 'top', horizontal: [1, 5, 7, 8, 9].includes(col) ? 'center' : 'left' };
        c.font = { name: '微軟正黑體', size: 11, bold: r === 1 };
        c.border = { top: { style: 'thin', color: { argb: 'FFD9D9D9' } }, bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } }, left: { style: 'thin', color: { argb: 'FFD9D9D9' } }, right: { style: 'thin', color: { argb: 'FFD9D9D9' } } };
        if (r === 1) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCE6F1' } };
      }));
      ws.autoFilter = { from: 'A1', to: `K${ws.rowCount}` };
    });
    const d = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' }).replaceAll('-', '');
    const buf = await wb.xlsx.writeBuffer();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    link.download = picked.length === 1 ? `SOP題庫_${picked[0]}_${d}.xlsx` : `SOP題庫_${picked.length}個工項_${d}.xlsx`;
    document.body.appendChild(link); link.click(); link.remove();
    $('dl-msg').textContent = `已下載 ${picked.length} 個工項`;
  } catch (e) { $('dl-msg').textContent = '下載失敗：' + e.message; }
  finally { $('dl-go').disabled = false; }
};

// ---------- 資料同步 ----------
function loadSync() {
  return load('sync', () => rpc('admin_sync_status'), (rows) => {
    $('sync').innerHTML = rows.length ? table([['資料', 'nl'], ['最後同步', ''], ['內容', '']], rows.map((r) => {
      const x = r.result || {};
      return { cells: [`<b>${esc(r.kind)}</b>`, fmt(r.at), r.kind === '工項別名' ? `${x.work_items} 個工項、${x.aliases} 個別名${x.unknown?.length ? `<br><span class="warn">找不到工項：${esc(x.unknown.join('、'))}，請檢查名稱</span>` : ''}` : esc(r.kind === '題庫' ? `${x.work_items} 個工項、${x.questions} 題` : `通訊錄 ${x.staff} 人、人資異動 ${x.hr_events} 筆、可作答 ${x.active_people} 人`)] };
    })) : '<p class="warn">尚未收到任何同步，請確認 Apps Script 已執行 setup。</p>';
  });
}

// ---------- 手動匯入（限管理員） ----------
async function readBook(input) {
  if (!XLSX) XLSX = await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
  const buf = await input.files[0].arrayBuffer();
  return XLSX.read(buf);
}
const rowsOf = (ws) => XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' })
  .slice(1).map((r) => r.map((v) => (typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v))));
const serialToDate = (v) => {
  if (v === '' || isNaN(Number(v))) return v;
  const d = XLSX.SSF.parse_date_code(Number(v));
  return `${d.y}/${String(d.m).padStart(2, '0')}/${String(d.d).padStart(2, '0')}`;
};
const impMsg = (text, ok = false) => msg('imp-msg', text, ok);

$('file-q').onchange = async (e) => {
  try {
    impMsg('讀取中…');
    const wb = await readBook(e.target);
    const sheets = wb.SheetNames
      .filter((n) => (XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1 })[0] || []).includes('題目'))
      .map((n) => ({ name: n.trim(), rows: rowsOf(wb.Sheets[n]).filter((r) => r[0] && r[5]) }));
    if (!sheets.length) throw new Error('這個檔案看起來不是題庫（找不到「題目」欄）。');
    const r = await rpc('admin_upload_questions', { p_sheets: sheets });
    impMsg(`題庫已匯入：${r.work_items} 個工項、${r.questions} 題。`, true);
  } catch (err) { impMsg(`匯入失敗：${err.message}`); }
  e.target.value = '';
};
$('file-s').onchange = async (e) => {
  try {
    impMsg('讀取中…');
    const wb = await readBook(e.target);
    if (!wb.Sheets['通訊錄快取'] || !wb.Sheets['HR異動記錄']) throw new Error('找不到「通訊錄快取」或「HR異動記錄」分頁。');
    // 只送姓名、部門、區別、職稱，其他欄位（電話、Email）不上傳
    const staff = rowsOf(wb.Sheets['通訊錄快取']).filter((r) => r[0]).map((r) => [r[0], r[1], r[2], '', r[4] || '']);
    const hr = XLSX.utils.sheet_to_json(wb.Sheets['HR異動記錄'], { header: 1, raw: true, defval: '' }).slice(1).filter((r) => r[6])
      .map((r) => r.map((v, i) => ([0, 3, 4].includes(i) && typeof v === 'number' ? serialToDate(v) : String(v))));
    const r = await rpc('admin_upload_roster', { p_staff: staff, p_hr: hr });
    impMsg(`名單已匯入：通訊錄 ${r.staff} 人、HR 異動 ${r.hr_events} 筆；目前可作答 ${r.active_people} 人。`, true);
  } catch (err) { impMsg(`匯入失敗：${err.message}`); }
  e.target.value = '';
};

// ---------- 主管帳號（限管理員） ----------
function inviteMail(email) {
  const link = `${location.origin}${location.pathname}?invite=${encodeURIComponent(email)}`;
  const su = '晨禎 SOP 線上測驗：主管後台帳號邀請';
  const body = `您好，\n\n邀請您使用「晨禎 SOP 線上測驗」主管後台，可查看同仁測驗成績、題庫與答對率。\n\n請在 3 天內完成帳號設定：\n1. 開啟以下連結（Email 已自動帶入）：\n${link}\n2. 輸入您自訂的密碼（至少 8 碼）\n3. 按「受邀第一次使用」，完成後即可登入\n\n之後登入請使用：${location.origin}${location.pathname}\n邀請逾期或忘記密碼，請回覆此信重新開通。`;
  return { gmail: `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(email)}&su=${encodeURIComponent(su)}&body=${encodeURIComponent(body)}`,
           mailto: `mailto:${email}?subject=${encodeURIComponent(su)}&body=${encodeURIComponent(body)}`, body };
}
function sendInvite(email) {
  const m = inviteMail(email);
  window.open(m.gmail, '_blank');
  $('m-msg').classList.add('ok');
  $('m-msg').innerHTML = `已開啟 Gmail 邀請信草稿，請確認後按寄出。沒有跳出來？<a class="link" href="${esc(m.gmail)}" target="_blank" rel="noopener">開啟 Gmail</a>、<a class="link" href="${esc(m.mailto)}">用其他郵件程式</a>、<button type="button" class="link" id="m-copy">複製信件內容</button>`;
  $('m-copy').onclick = async () => { try { await navigator.clipboard.writeText(m.body); $('m-copy').textContent = '已複製'; } catch { $('m-copy').textContent = '無法複製，請改用上面的連結'; } };
}
function loadMgr() {
  if (!isAdmin) return undefined;
  return load('m-list', () => rpc('admin_managers'), (rows) => {
    $('m-list').innerHTML = table([['Email', 'nl'], ['身分', 'half'], ['狀態', 'half'], ['邀請人', ''], ['處理', 'n nl']], rows.map((r) => {
      const st = r.status, b = [], btn = (act, t, c = '') => b.push(`<button type="button" class="btn sm ${c}" data-act="${act}" data-e="${esc(r.email)}">${t}</button>`);
      if (r.role !== 'admin') {
        if (st === '等待對方設定密碼') btn('send', '寄邀請信');
        if (st === '邀請已過期') btn('again', '重新邀請');
        if (st === '已啟用') btn('reset', '重設密碼');
        btn('remove', '移除', 'danger');
      }
      return { cells: [`<b>${esc(r.email)}</b>`, r.role === 'admin' ? '管理員' : '主管', `<span class="${st === '已啟用' ? 'ok' : st === '邀請已過期' ? 'bad' : 'warn'}">${esc(st)}</span>${r.invite_until && st !== '已啟用' ? `<br><span class="mute">期限 ${fmt(r.invite_until)}</span>` : ''}`, esc(r.added_by || ''), b.length ? `<div class="judge">${b.join('')}</div>` : ''] };
    }));
    $$('button[data-act]', $('m-list')).forEach((b) => { b.onclick = () => manage(b.dataset.act, b.dataset.e, b); });
  });
}
async function manage(act, email, b) {
  if (act === 'send') return sendInvite(email);
  if (act === 'remove' && !(await ask(`移除 ${email}？`, '移除後對方立即無法看到成績與題庫，要恢復需重新邀請。', '移除帳號'))) return;
  if (act === 'reset' && !(await ask(`重設 ${email} 的密碼？`, '會刪除對方目前的帳號並重新寄邀請，對方須在 3 天內重新設定密碼。', '重設密碼'))) return;
  b.disabled = true; msg('m-msg', '');
  try {
    await rpc({ again: 'admin_manager_invite', reset: 'admin_manager_reset', remove: 'admin_manager_remove' }[act], { p_email: email });
    if (act === 'remove') msg('m-msg', `已移除 ${email}。`, true); else sendInvite(email);
  } catch (e) { msg('m-msg', e.message); }
  loadMgr();
}
$('m-form').onsubmit = async (e) => {
  e.preventDefault(); msg('m-msg', '');
  const email = $('m-email').value.trim().toLowerCase();
  if (!email) return msg('m-msg', '請輸入新主管的 Email');
  try { await rpc('admin_manager_invite', { p_email: email }); $('m-email').value = ''; loadMgr(); sendInvite(email); }
  catch (err) { msg('m-msg', err.message); }
};

// ---------- 啟動 ----------
const inv = new URLSearchParams(location.search).get('invite');
if (inv) {
  $('email').value = inv;
  msg('login-msg', '歡迎。請輸入自訂密碼（至少 8 碼），再按「受邀第一次使用」。', true);
  $('btn-signup').classList.add('primary'); $('btn-login').classList.remove('primary');
  $('pw').setAttribute('autocomplete', 'new-password');
}
boot();
