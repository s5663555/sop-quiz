import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (t) => new Date(t).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
const resTag = (r) => r === 'correct' ? '<span class="tag ok">正確</span>' : r === 'pending' ? '<span class="tag warn">待複核</span>' : '<span class="tag bad">錯誤</span>';
const givenText = (g) => Array.isArray(g) ? g.filter((x) => x !== '').join('、') : (g ?? '');
let XLSX = null;
// 手機版：把表頭文字帶到每格的 data-label，CSS 以卡片方式顯示
const labelTable = (t) => {
  const heads = [...t.querySelectorAll('tr:first-child th')].map((th) => th.textContent.trim());
  t.querySelectorAll('tr').forEach((tr) => [...tr.children].forEach((td, i) => { if (td.tagName === 'TD' && heads[i]) td.dataset.label = heads[i]; }));
};
document.querySelectorAll('table').forEach((t) => new MutationObserver(() => labelTable(t)).observe(t, { childList: true, subtree: true }));
let attempts = [];
let isAdmin = false;

async function rpc(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

// ---------- 登入 ----------
$('btn-login').onclick = async () => {
  $('login-err').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('pw').value });
  if (error) $('login-err').textContent = error.message.includes('Invalid') ? 'Email 或密碼錯誤' : error.message; else boot();
};
$('btn-signup').onclick = async () => {
  $('login-err').textContent = '';
  if ($('pw').value.length < 8) { $('login-err').textContent = '密碼至少 8 碼'; return; }
  const { data, error } = await sb.auth.signUp({ email: $('email').value.trim(), password: $('pw').value, options: { emailRedirectTo: location.origin + location.pathname } });
  if (error) { $('login-err').textContent = /Database error|未受邀/.test(error.message) ? '此 Email 未受邀，或邀請已超過 3 天，請洽主管重新邀請。' : error.message; return; }
  if (data.session) { history.replaceState(null, '', location.pathname); boot(); }
  else $('login-err').textContent = '帳號已建立，請到信箱點確認連結，再回來登入。';
};
$('btn-forgot').onclick = async () => {
  const email = $('email').value.trim();
  if (!email) { $('login-err').textContent = '請先輸入 Email'; return; }
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  $('login-err').textContent = error ? error.message : '已寄出重設密碼信，請到信箱點連結後設定新密碼。';
};
// 修改密碼（登入中）或從重設信連結回來
function openChpw(title) {
  $('chpw-title').textContent = title; $('chpw-err').textContent = ''; $('pw1').value = $('pw2').value = '';
  $('chpw').classList.remove('hidden'); $('login').classList.add('hidden');
}
$('chpw-open').onclick = () => { $('acct').classList.remove('open'); openChpw('修改密碼'); };
$('acct-btn').onclick = (e) => { e.stopPropagation(); $('acct').classList.toggle('open'); };
document.addEventListener('click', (e) => { if (!$('acct').contains(e.target)) $('acct').classList.remove('open'); });
$('chpw-cancel').onclick = () => $('chpw').classList.add('hidden');
$('chpw-save').onclick = async () => {
  if ($('pw1').value.length < 8) { $('chpw-err').textContent = '密碼至少 8 碼'; return; }
  if ($('pw1').value !== $('pw2').value) { $('chpw-err').textContent = '兩次輸入的密碼不同'; return; }
  const { error } = await sb.auth.updateUser({ password: $('pw1').value });
  if (error) { $('chpw-err').textContent = error.message; return; }
  $('chpw').classList.add('hidden');
  history.replaceState(null, '', location.pathname);
  boot();
};
sb.auth.onAuthStateChange((event) => { if (event === 'PASSWORD_RECOVERY') openChpw('設定新密碼'); });
$('logout').onclick = async () => { await sb.auth.signOut(); location.reload(); };

async function boot() {
  const { data } = await sb.auth.getSession();
  if (!data.session) return;
  if (!(await rpc('is_manager'))) { $('login-err').textContent = '這個帳號不在主管名單內。'; await sb.auth.signOut(); return; }
  $('who').textContent = data.session.user.email;
  isAdmin = (await rpc('my_role')) === 'admin';
  document.querySelectorAll('.admin-only').forEach((el) => el.classList.toggle('hidden', !isAdmin));
  $('logout').classList.remove('hidden'); $('chpw-open').classList.remove('hidden'); $('acct-btn').classList.remove('hidden');
  $('login').classList.add('hidden'); $('app').classList.remove('hidden');
  await loadAttempts();
  refreshPendingCount();
}

// ---------- 分頁 ----------
$('tabs').querySelectorAll('button').forEach((b) => b.onclick = () => {
  $('tabs').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  b.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== b.dataset.t));
  ({ 't-bank': loadBankItems, 't-stats': loadStatsItems, 't-pending': loadPending, 't-hr': loadHr, 't-mgr': loadMgr, 't-import': loadSync }[b.dataset.t] || (() => {}))();
});

// ---------- 成績紀錄 ----------
async function loadAttempts() {
  attempts = await rpc('admin_attempts', { p_from: $('f-from').value || null, p_to: $('f-to').value || null });
  const opts = (sel, vals) => { const cur = $(sel).value; $(sel).innerHTML = '<option value="">全部</option>' + [...new Set(vals)].sort().map((v) => `<option ${v === cur ? 'selected' : ''}>${esc(v)}</option>`).join(''); };
  opts('f-item', attempts.map((a) => a.work_item)); opts('f-unit', attempts.map((a) => a.unit));
  renderAttempts();
}
function filtered() {
  return attempts.filter((a) => (!$('f-item').value || a.work_item === $('f-item').value) && (!$('f-unit').value || a.unit === $('f-unit').value));
}
function renderAttempts() {
  const rows = filtered();
  const avg = rows.length ? (rows.reduce((s, a) => s + Number(a.score), 0) / rows.length).toFixed(1) : '-';
  $('a-summary').textContent = `共 ${rows.length} 筆，平均 ${avg} 分，${new Set(rows.map((a) => a.staff_name + a.unit)).size} 人。點一列看作答明細。`;
  $('a-table').innerHTML = '<tr><th>交卷時間</th><th>工地／部門</th><th>姓名</th><th>工項</th><th>分數</th><th>答對</th><th>待複核</th><th>題數</th></tr>' +
    rows.map((a) => `<tr class="click" data-id="${a.id}"><td>${fmt(a.submitted_at)}</td><td>${esc(a.unit)}</td><td>${esc(a.staff_name)}</td><td>${esc(a.work_item)}</td><td><b>${a.score}</b></td><td>${a.correct}</td><td>${a.pending ? `<span class="warn">${a.pending}</span>` : 0}</td><td>${a.total}</td></tr>`).join('');
  $('a-table').querySelectorAll('tr.click').forEach((tr) => tr.onclick = () => showDetail(tr.dataset.id));
  $('a-detail').innerHTML = '';
}
async function showDetail(id) {
  const a = attempts.find((x) => x.id === id);
  const d = await rpc('admin_attempt_detail', { p_attempt: id });
  $('a-detail').innerHTML = `<h2 style="margin-top:16px">${esc(a.staff_name)}｜${esc(a.work_item)}｜${a.score} 分</h2>` +
    d.map((x) => `<div class="q"><span class="qno">${x.qno}.</span>${esc(x.stem)}${resTag(x.result)}${x.reviewed_by ? '<span class="tag">已複核</span>' : ''}
      <div class="ans">作答：${esc(givenText(x.given)) || '<span class="mute">（未作答）</span>'}<br>答案：<b>${esc(String(x.answer).split('｜').join('、'))}</b></div></div>`).join('');
  $('a-detail').scrollIntoView({ behavior: 'smooth' });
}
$('f-go').onclick = () => loadAttempts();
$('f-item').onchange = renderAttempts; $('f-unit').onchange = renderAttempts;
$('f-csv').onclick = () => {
  const rows = [['交卷時間', '工地／部門', '姓名', '工項', '分數', '答對', '待複核', '題數'], ...filtered().map((a) => [fmt(a.submitted_at), a.unit, a.staff_name, a.work_item, a.score, a.correct, a.pending, a.total])];
  const csv = '﻿' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  link.download = `SOP測驗成績_${new Date().toISOString().slice(0, 10)}.csv`; link.click();
};

// ---------- 題庫 ----------
let bank = [];
async function loadBankItems() {
  if (!$('b-item').options.length) {
    const items = await rpc('quiz_work_items');
    $('b-item').innerHTML = items.map((w) => `<option>${esc(w.name)}</option>`).join('');
    $('b-item').onchange = loadBank; $('b-q').oninput = renderBank;
  }
  loadBank();
}
async function loadBank() { bank = await rpc('admin_questions', { p_work_item: $('b-item').value }); renderBank(); }
function renderBank() {
  const k = $('b-q').value.trim();
  const rows = bank.filter((q) => !k || [q.stem, q.answer, q.accepted, q.feedback].some((v) => String(v ?? '').includes(k)));
  const active = bank.filter((q) => q.active).length;
  $('b-summary').textContent = `${$('b-item').value}：使用中 ${active} 題${bank.length > active ? `，已停用 ${bank.length - active} 題` : ''}，SOP ${[...new Set(bank.map((q) => q.sop_version).filter(Boolean))].join('、')}。要修改請直接改「SOP題庫_填充題版」，30 分鐘內自動同步。`;
  $('b-table').innerHTML = '<tr><th>編號</th><th>題目</th><th>答案</th><th>可接受答案</th><th>重要度</th><th>必考</th><th>SOP 項次</th><th>答錯回饋</th></tr>' +
    rows.map((q) => {
      const ans = q.qtype === '填充' ? String(q.answer).split('｜').join('、') : `(${q.answer}) ${(q.options || [])[Number(q.answer) - 1] ?? ''}`;
      const stem = esc(q.stem) + (q.qtype !== '填充' ? '<br><span class="mute">' + (q.options || []).map((o, i) => `(${i + 1}) ${esc(o)}`).join('　') + '</span>' : '');
      const tags = `<span class="tag ${q.importance === '高' ? 'bad' : q.importance === '中' ? 'warn' : ''}">${esc(q.importance || '')}</span>${q.must ? '<span class="tag ok">必考</span>' : ''}`;
      return `<tr${q.active ? '' : ' style="opacity:.5"'}><td><b class="m-only">第 ${q.qno} 題 </b><span class="d-only">${q.qno}</span><span class="m-only">${tags}</span>${q.active ? '' : '<span class="tag">停用</span>'}</td>
        <td>${stem}</td>
        <td><span class="m-only mute">答案：</span><b>${esc(ans)}</b>${q.accepted ? `<div class="m-only mute" style="font-size:13px">可接受：${esc(q.accepted)}</div>` : ''}
          <details class="m-only"><summary>顯示 SOP 條文</summary><div class="mute" style="font-size:14px">項次 ${esc(q.sop_clause || '')}　${esc(q.feedback || '')}</div></details></td>
        <td class="hide-m">${esc(q.accepted || '')}</td><td class="hide-m">${esc(q.importance || '')}</td><td class="hide-m">${q.must ? '✓' : ''}</td><td class="hide-m">${esc(q.sop_clause || '')}</td><td class="mute hide-m">${esc(q.feedback || '')}</td></tr>`;
    }).join('');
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
  const names = [...$('b-item').options].map((o) => o.value);
  $('dl-items').innerHTML = names.map((n) => `<label style="margin:0;color:var(--ink);font-size:15px"><input type="checkbox" value="${esc(n)}" ${n === $('b-item').value ? 'checked' : ''}> ${esc(n)}</label>`).join('');
  $('dl-all').checked = false; $('dl-msg').textContent = '';
  $('dl-items').onchange = () => { const cb = [...$('dl-items').querySelectorAll('input')]; $('dl-all').checked = cb.every((c) => c.checked); };
  $('dl-panel').classList.remove('hidden');
};
$('dl-all').onchange = () => $('dl-items').querySelectorAll('input').forEach((c) => c.checked = $('dl-all').checked);
$('dl-cancel').onclick = () => $('dl-panel').classList.add('hidden');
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

// ---------- 題目答對率 ----------
async function loadStatsItems() {
  if (!$('s-item').options.length) {
    const items = await rpc('quiz_work_items');
    $('s-item').innerHTML = items.map((w) => `<option>${esc(w.name)}</option>`).join('');
    $('s-item').onchange = loadStats;
  }
  loadStats();
}
async function loadStats() {
  const rows = await rpc('admin_question_stats', { p_work_item: $('s-item').value });
  $('s-table').innerHTML = rows.length ? '<tr><th>題號</th><th>題目</th><th>答案</th><th>作答數</th><th>答對率</th><th>錯</th><th>待複核</th></tr>' +
    rows.map((r) => `<tr><td>${r.qno}</td><td>${esc(r.stem)}</td><td>${esc(String(r.answer).split('｜').join('、'))}</td><td>${r.attempts}</td><td><b class="${r.rate < 50 ? 'bad' : r.rate < 80 ? 'warn' : 'ok'}">${r.rate}%</b></td><td>${r.wrong}</td><td>${r.pending}</td></tr>`).join('')
    : '<tr><td class="mute">這個工項還沒有人作答。</td></tr>';
}

// ---------- 待複核 ----------
async function refreshPendingCount() {
  const rows = await rpc('admin_pending');
  $('pending-n').textContent = rows.length ? `(${rows.length})` : '';
  return rows;
}
async function loadPending() {
  const rows = await refreshPendingCount();
  $('p-table').innerHTML = rows.length ? '<tr><th>交卷時間</th><th>姓名</th><th>工項</th><th>題目</th><th>標準答案</th><th>作答</th><th>判定</th></tr>' +
    rows.map((r) => `<tr><td>${fmt(r.submitted_at)}</td><td>${esc(r.unit)}<br>${esc(r.staff_name)}</td><td>${esc(r.work_item)}</td><td>${esc(r.stem)}</td><td><b>${esc(String(r.answer).split('｜').join('、'))}</b></td><td class="warn"><b>${esc(givenText(r.given))}</b></td>
      <td style="white-space:nowrap"><button class="small" data-id="${r.answer_id}" data-ok="1">判對</button> <button class="small ghost" data-id="${r.answer_id}" data-ok="0">判錯</button></td></tr>`).join('')
    : '<tr><td class="mute">目前沒有待複核的作答。</td></tr>';
  $('p-table').querySelectorAll('button').forEach((b) => b.onclick = async () => {
    b.disabled = true;
    await rpc('admin_review', { p_answer_id: Number(b.dataset.id), p_correct: b.dataset.ok === '1' });
    b.closest('tr').remove();
    refreshPendingCount(); loadAttempts();
  });
}

// ---------- 主管帳號 ----------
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
  $('m-err').innerHTML = `<span class="ok">已開啟 Gmail 邀請信草稿，請確認後按寄出。</span> 沒有跳出來？<a href="${esc(m.gmail)}" target="_blank">開啟 Gmail</a>｜<a href="${esc(m.mailto)}">用其他郵件程式</a>｜<a href="#" id="m-copy">複製信件內容</a>`;
  $('m-copy').onclick = (e) => { e.preventDefault(); navigator.clipboard.writeText(m.body); e.target.textContent = '已複製'; };
}
async function loadMgr() {
  const rows = await rpc('admin_managers');
  $('m-table').innerHTML = '<tr><th>Email</th><th>身分</th><th>狀態</th><th>邀請期限</th><th>邀請人</th><th></th></tr>' +
    rows.map((r) => {
      const btns = [];
      if (r.role !== 'admin') {
        if (r.status === '等待對方設定密碼') btns.push(`<button class="small" data-send="${esc(r.email)}">寄邀請信</button>`);
        if (r.status === '邀請已過期') btns.push(`<button class="small" data-re="${esc(r.email)}">重新邀請</button>`);
        if (r.status === '已啟用') btns.push(`<button class="small ghost" data-reset="${esc(r.email)}">重設密碼</button>`);
        btns.push(`<button class="small ghost" data-rm="${esc(r.email)}">移除</button>`);
      }
      return `<tr><td>${esc(r.email)}</td><td>${r.role === 'admin' ? '管理員' : '主管'}</td><td class="${r.status === '已啟用' ? 'ok' : r.status === '邀請已過期' ? 'bad' : 'warn'}">${esc(r.status)}</td><td>${r.invite_until && r.status !== '已啟用' ? fmt(r.invite_until) : ''}</td><td>${esc(r.added_by || '')}</td><td style="white-space:nowrap">${btns.join(' ')}</td></tr>`;
    }).join('');
  const act = (sel, fn) => $('m-table').querySelectorAll(sel).forEach((b) => b.onclick = async () => {
    b.disabled = true;
    let r;
    try { r = await fn(b); } catch (e) { $('m-err').textContent = e.message; }
    if (r !== 'skip') loadMgr();
  });
  act('button[data-send]', async (b) => sendInvite(b.dataset.send));
  act('button[data-re]', async (b) => { await rpc('admin_manager_invite', { p_email: b.dataset.re }); sendInvite(b.dataset.re); });
  act('button[data-rm]', async (b) => { await rpc('admin_manager_remove', { p_email: b.dataset.rm }); });
  act('button[data-reset]', async (b) => {
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.disabled = false; b.textContent = '確定重設？'; return 'skip'; }
    await rpc('admin_manager_reset', { p_email: b.dataset.reset }); sendInvite(b.dataset.reset);
  });
}
$('m-add').onclick = async () => {
  $('m-err').textContent = '';
  const email = $('m-email').value.trim().toLowerCase();
  try { await rpc('admin_manager_invite', { p_email: email }); $('m-email').value = ''; await loadMgr(); sendInvite(email); }
  catch (e) { $('m-err').textContent = e.message; }
};

// ---------- 名單待確認 ----------
async function loadHr() {
  const rows = await rpc('admin_hr_unmatched');
  $('h-table').innerHTML = rows.length ? '<tr><th>類別</th><th>生效日</th><th>結束日</th><th>HR 記錄部門</th><th>姓名</th><th>通訊錄部門</th><th></th></tr>' +
    rows.map((r, i) => `<tr><td>${esc(r.kind)}</td><td>${r.effective_date ?? ''}</td><td>${r.end_date ?? ''}</td><td>${esc(r.hr_dept)}</td><td>${esc(r.name)}</td><td>${esc(r.roster_dept)}</td><td>${isAdmin ? `<button class="small" data-i="${i}">是同一人</button>` : ''}</td></tr>`).join('')
    : '<tr><td class="mute">沒有需要確認的人員。</td></tr>';
  $('h-table').querySelectorAll('button').forEach((b) => b.onclick = async () => {
    const r = rows[Number(b.dataset.i)];
    b.disabled = true;
    await rpc('admin_hr_confirm', { p_name: r.name, p_hr_dept: r.hr_dept, p_roster_dept: r.roster_dept });
    loadHr();
  });
}

// ---------- 同步狀態 ----------
async function loadSync() {
  const rows = await rpc('admin_sync_status');
  $('sync-status').innerHTML = rows.length ? rows.map((r) => {
    const x = r.result || {};
    const detail = r.kind === '題庫' ? `${x.work_items} 個工項、${x.questions} 題` : `通訊錄 ${x.staff} 人、HR 異動 ${x.hr_events} 筆、可作答 ${x.active_people} 人`;
    return `<div><b>${esc(r.kind)}</b>：最後同步 ${fmt(r.at)}（${detail}）</div>`;
  }).join('') + '<div style="margin-top:6px">試算表沒有變動時不會重新同步，所以時間不一定是最近 30 分鐘內。</div>'
    : '<span class="warn">尚未收到任何同步，請確認 Apps Script 已執行 setup。</span>';
}

// ---------- 匯入 ----------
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
const impMsg = (html) => $('imp-msg').innerHTML = html;

$('file-q').onchange = async (e) => {
  try {
    impMsg('讀取中…');
    const wb = await readBook(e.target);
    const sheets = wb.SheetNames
      .filter((n) => (XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1 })[0] || []).includes('題目'))
      .map((n) => ({ name: n.trim(), rows: rowsOf(wb.Sheets[n]).filter((r) => r[0] && r[5]) }));
    if (!sheets.length) throw new Error('這個檔案看起來不是題庫（找不到「題目」欄）。');
    const r = await rpc('admin_upload_questions', { p_sheets: sheets });
    impMsg(`<span class="ok">題庫已匯入：${r.work_items} 個工項、${r.questions} 題。</span>`);
  } catch (err) { impMsg(`<span class="bad">匯入失敗：${esc(err.message)}</span>`); }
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
    impMsg(`<span class="ok">名單已匯入：通訊錄 ${r.staff} 人、HR 異動 ${r.hr_events} 筆；目前可作答 ${r.active_people} 人。</span>`);
  } catch (err) { impMsg(`<span class="bad">匯入失敗：${esc(err.message)}</span>`); }
  e.target.value = '';
};

const inv = new URLSearchParams(location.search).get('invite');
if (inv) {
  $('email').value = inv;
  $('login-err').innerHTML = '<span class="ok">歡迎！請輸入您自訂的密碼（至少 8 碼），再按「受邀第一次使用」。</span>';
  $('btn-signup').classList.remove('ghost');
  $('pw').setAttribute('autocomplete', 'new-password');
}
boot();
