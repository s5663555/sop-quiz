import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } });
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const BLANK = /[（(][\s　]*[)）]/;
const show = (id) => ['s-who', 's-item', 's-exam', 's-result'].forEach((s) => $(s).classList.toggle('hidden', s !== id));

let units = [], area = '外業', me = null, current = null, questions = [];

async function rpc(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

// ---------- 1. 單位與姓名 ----------
function renderAreaTabs() {
  const areas = [...new Set(units.map((u) => u.area))];
  $('area-tabs').innerHTML = areas.map((a) => `<button data-a="${esc(a)}" class="${a === area ? 'on' : ''}">${esc(a === '外業' ? '外業（工地）' : a === '內業' ? '內業（部門）' : a || '其他')}</button>`).join('');
  $('area-tabs').querySelectorAll('button').forEach((b) => b.onclick = () => { area = b.dataset.a; renderAreaTabs(); renderUnits(); });
}
function renderUnits(selected = '') {
  $('unit').value = selected; $('unit-q').value = selected;
  $('unit-q').placeholder = area === '內業' ? '請選擇或輸入部門，例如「工管」' : '請選擇或輸入工地，例如「元」';
  $('person').innerHTML = '<option value="">請先選工地／部門</option>';
  $('person').disabled = true; $('who-next').disabled = true;
}
// 可輸入搜尋的下拉清單
function combo(input, list, getItems, onPick) {
  let items = [], idx = -1;
  const draw = async () => {
    items = await getItems(input.value.trim()); idx = -1;
    list.innerHTML = items.length ? items.map((it, i) => `<div data-i="${i}">${esc(it.label)}</div>`).join('') : '<div class="mute">找不到符合的項目</div>';
    list.classList.remove('hidden');
    list.querySelectorAll('div[data-i]').forEach((d) => d.onmousedown = (e) => { e.preventDefault(); pick(Number(d.dataset.i)); });
  };
  const pick = (i) => { const it = items[i]; if (!it) return; list.classList.add('hidden'); input.blur(); onPick(it); };
  input.onfocus = draw; input.oninput = draw;
  input.onblur = () => setTimeout(() => list.classList.add('hidden'), 150);
  input.onkeydown = (e) => {
    const divs = list.querySelectorAll('div[data-i]');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); idx = Math.max(0, Math.min(divs.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)));
      divs.forEach((d, i) => d.classList.toggle('on', i === idx)); divs[idx]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { e.preventDefault(); pick(idx >= 0 ? idx : 0); }
  };
}
combo($('unit-q'), $('unit-list'),
  async (q) => units.filter((u) => u.area === area && (!q || u.unit.includes(q))).map((u) => ({ label: u.unit, unit: u.unit })),
  (it) => { $('unit').value = it.unit; $('unit-q').value = it.unit; $('name-q').value = ''; loadPeople(it.unit).catch((e) => $('who-err').textContent = e.message); });
let searchSeq = 0;
combo($('name-q'), $('name-list'),
  async (q) => {
    if (!q) return [];
    const seq = ++searchSeq;
    const rows = await rpc('quiz_search_people', { p_q: q });
    return seq === searchSeq ? rows.map((r) => ({ label: `${r.name}（${r.unit}）`, ...r })) : [];
  },
  async (it) => {
    area = it.area; renderAreaTabs(); renderUnits(it.unit);
    await loadPeople(it.unit, it.id);
    $('name-q').value = `${it.name}（${it.unit}）`;
  });

async function loadPeople(unit, selectedId) {
  $('person').disabled = true; $('who-next').disabled = true;
  if (!unit) return;
  const people = await rpc('quiz_people', { p_unit: unit });
  $('person').innerHTML = '<option value="">請選擇</option>' + people.map((p) => `<option value="${p.id}" ${String(p.id) === String(selectedId) ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  $('person').disabled = false;
  $('who-next').disabled = !$('person').value;
}
$('person').onchange = () => $('who-next').disabled = !$('person').value;
$('who-next').onclick = () => {
  me = { id: Number($('person').value), name: $('person').selectedOptions[0].text, unit: $('unit').value, area };
  localStorage.setItem('sopquiz.me', JSON.stringify(me));
  startItems();
};
$('back-who').onclick = () => { $('who').textContent = ''; show('s-who'); };

// ---------- 2. 工項 ----------
async function startItems() {
  $('who').textContent = `${me.unit}｜${me.name}`;
  show('s-item');
  $('items').innerHTML = '<span class="mute">載入中…</span>';
  const items = await rpc('quiz_work_items');
  $('items').innerHTML = items.map((w) => `<button class="item" data-n="${esc(w.name)}"><b>${esc(w.name)}</b><span>${w.questions} 題｜SOP ${esc(w.sop_version || '')}</span></button>`).join('');
  $('items').querySelectorAll('.item').forEach((b) => b.onclick = () => startExam(b.dataset.n).catch((e) => alertErr(e)));
}
const alertErr = (e) => { $('exam-err').textContent = e.message; };

// ---------- 3. 作答 ----------
async function startExam(name) {
  current = name;
  questions = await rpc('quiz_questions', { p_work_item: name });
  $('exam-title').textContent = `${name}（共 ${questions.length} 題）`;
  $('questions').innerHTML = questions.map((q, i) => {
    let body;
    if (q.qtype === '填充') {
      const parts = q.stem.split(new RegExp(BLANK, 'g'));
      body = parts.length > 1
        ? parts.map((p, k) => esc(p) + (k < parts.length - 1 ? `<input type="text" data-q="${q.id}" data-k="${k}" autocomplete="off" aria-label="第 ${i + 1} 題第 ${k + 1} 格">` : '')).join('')
        : esc(q.stem) + `<br><input type="text" data-q="${q.id}" data-k="0" autocomplete="off">`;
    } else {
      body = esc(q.stem) + (q.options || []).map((o, k) => `<label class="opt"><input type="radio" name="q${q.id}" value="${k + 1}" data-q="${q.id}" data-k="0"> (${k + 1}) ${esc(o)}</label>`).join('');
    }
    return `<div class="q" id="q-${q.id}"><span class="qno">${i + 1}.</span><span class="stem">${body}</span></div>`;
  }).join('');
  $('questions').oninput = updateProgress; $('questions').onchange = updateProgress;
  $('submit').dataset.confirm = '';
  $('exam-err').textContent = '';
  $('missing').classList.add('hidden');
  updateProgress();
  show('s-exam'); window.scrollTo(0, 0);
}
function collect() {
  const ans = {};
  for (const q of questions) ans[q.id] = Array(q.blanks).fill('');
  document.querySelectorAll('#questions input[type=text]').forEach((el) => { ans[el.dataset.q][el.dataset.k] = el.value.trim(); });
  document.querySelectorAll('#questions input[type=radio]:checked').forEach((el) => { ans[el.dataset.q][0] = el.value; });
  return ans;
}
function unanswered(ans) { return questions.filter((q) => ans[q.id].some((v) => !v)).length; }
function showMissingQuiet(ans) {
  questions.forEach((q) => $('q-' + q.id).classList.toggle('miss', ans[q.id].some((v) => !v)));
}
function showMissing(ans) {
  const miss = questions.map((q, i) => ({ q, i })).filter(({ q }) => ans[q.id].some((v) => !v));
  document.querySelectorAll('#questions .q').forEach((d) => d.classList.remove('miss'));
  miss.forEach(({ q }) => $('q-' + q.id).classList.add('miss'));
  $('missing').innerHTML = `<b class="warn">還有 ${miss.length} 題沒有填完</b>（點題號跳過去）：<br>` +
    miss.map(({ q, i }) => `<a data-q="${q.id}">第 ${i + 1} 題</a>`).join('') +
    '<p class="mute" style="margin:8px 0 0">確定要交卷請再按一次「仍要交卷」，沒填的題目以答錯計算。</p>';
  $('missing').classList.remove('hidden');
  $('missing').querySelectorAll('a').forEach((a) => a.onclick = () => {
    const el = $('q-' + a.dataset.q);
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.querySelector('input')?.focus({ preventScroll: true });
  });
  $('missing').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function updateProgress() {
  const n = unanswered(collect());
  $('progress').textContent = `已作答 ${questions.length - n} / ${questions.length}`;
  if (!$('missing').classList.contains('hidden')) showMissingQuiet(collect());
  $('submit').dataset.confirm = '';
  $('submit').textContent = '交卷';
}
$('exam-cancel').onclick = () => startItems();
$('submit').onclick = async () => {
  const ans = collect();
  const n = unanswered(ans);
  if (n && !$('submit').dataset.confirm) {
    showMissing(ans);
    $('submit').dataset.confirm = '1';
    $('submit').textContent = `仍要交卷（${n} 題未完成）`;
    return;
  }
  $('missing').classList.add('hidden');
  $('submit').disabled = true; $('submit').textContent = '判分中…';
  try {
    const res = await rpc('quiz_submit', { p_staff_id: me.id, p_unit: me.unit, p_work_item: current, p_answers: ans });
    renderResult(res, ans);
  } catch (e) { alertErr(e); }
  finally { $('submit').disabled = false; $('submit').textContent = '交卷'; }
};

// ---------- 4. 成績 ----------
function renderResult(res, ans) {
  $('res-title').textContent = `${current}｜${res.name}`;
  $('res-score').innerHTML = `${res.score}<span style="font-size:18px"> 分</span>`;
  $('res-summary').innerHTML = `答對 <b class="ok">${res.correct}</b> 題，答錯 <b class="bad">${res.total - res.correct - res.pending}</b> 題` +
    (res.pending ? `，<b class="warn">${res.pending}</b> 題與標準答案相近，待主管複核（複核判對後會加分）` : '') + `，共 ${res.total} 題。`;
  const byId = Object.fromEntries(questions.map((q, i) => [q.id, { ...q, i }]));
  $('res-list').innerHTML = res.items.map((it) => {
    const q = byId[it.id];
    const raw = ans[it.id] || [];
    const given = raw.some((v) => v !== '') ? raw.map((v) => v === '' ? '＿' : v) : [];
    const tag = it.result === 'correct' ? '<span class="tag ok">正確</span>' : it.result === 'pending' ? '<span class="tag warn">待複核</span>' : '<span class="tag bad">錯誤</span>';
    let correctText = it.answer;
    if (it.qtype !== '填充' && given.length) given[0] = `(${given[0]}) ${(it.options || [])[Number(given[0]) - 1] ?? ''}`;
    if (it.qtype !== '填充') correctText = `(${it.answer}) ${(it.options || [])[Number(it.answer) - 1] ?? ''}`;
    else correctText = String(it.answer).split('｜').join('、');
    return `<div class="q" data-r="${it.result}"><span class="qno">${q.i + 1}.</span>${esc(q.stem)}${tag}
      <div class="ans">你的答案：${given.length ? esc(given.join('、')) : '<span class="mute">（未作答）</span>'}<br>
      正確答案：<b>${esc(correctText)}</b>${it.result !== 'correct' && it.feedback ? `<br><span class="mute">${esc(it.feedback)}</span>` : ''}</div></div>`;
  }).join('');
  $('only-wrong').checked = false;
  show('s-result'); window.scrollTo(0, 0);
}
$('only-wrong').onchange = () => document.querySelectorAll('#res-list .q').forEach((d) => d.classList.toggle('hidden', $('only-wrong').checked && d.dataset.r === 'correct'));
$('again').onclick = () => startItems();

// ---------- 啟動 ----------
(async () => {
  try {
    units = await rpc('quiz_units');
    const saved = JSON.parse(localStorage.getItem('sopquiz.me') || 'null');
    if (saved && units.some((u) => u.unit === saved.unit && u.area === saved.area)) {
      area = saved.area; renderAreaTabs(); renderUnits(saved.unit); await loadPeople(saved.unit, saved.id);
    } else { renderAreaTabs(); renderUnits(); }
  } catch (e) { $('who-err').textContent = '無法連線到測驗系統：' + e.message; }
})();
