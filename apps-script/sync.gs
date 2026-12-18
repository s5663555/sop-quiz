/**
 * 晨禎 SOP 線上測驗：Google 試算表 → Supabase 自動同步
 *
 * 一次性設定：
 *   1. 到 https://script.google.com 建立新專案，把這整份貼上（取代預設內容）並儲存。
 *   2. 左側「專案設定」（齒輪）→「指令碼屬性」→ 新增屬性：名稱 SYNC_SECRET，值填同步金鑰 → 儲存。
 *   3. 回到編輯器，上方函式選單選「setup」，按「執行」，依畫面授權（讀取試算表、連線外部網址）。
 * 之後每 30 分鐘自動檢查兩份試算表，有變動才同步；手動想立即同步可執行「syncAll」。
 */
const CONFIG = {
  SUPABASE_URL: 'https://raiygmdhijtruwecpwqk.supabase.co',
  SUPABASE_KEY: 'sb_publishable_mycrMHaeCHEF1pq0mPWdTw_dob5Rqzd',
  QUESTION_SHEET_ID: '1T4V4Wix9hhfqBrKzbEHWtJzimucLwFFHtAOYX6phRBg', // SOP題庫_填充題版
  ROSTER_SHEET_ID: '182F5PqqWTg_KLc8CaP31EZjIDKSLxDb6NSs_YOLLNDE',   // 新人報到追蹤系統
  EVERY_MINUTES: 30,
};

function setup() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncAll').timeBased().everyMinutes(CONFIG.EVERY_MINUTES).create();
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SYNC_SECRET')) throw new Error('請先在「專案設定 → 指令碼屬性」新增 SYNC_SECRET');
  props.deleteProperty('hash_questions'); props.deleteProperty('hash_roster'); props.deleteProperty('hash_aliases'); // 強制第一次完整同步
  syncAll();
}

function syncAll() {
  syncQuestions();
  syncAliases();
  syncRoster();
  keepAlive_();
}

// Supabase 免費版閒置 7 天會暫停；試算表沒變動時也每天呼叫一次資料庫保持活躍
function keepAlive_() {
  const props = PropertiesService.getScriptProperties();
  const last = Number(props.getProperty('last_ping') || 0);
  if (Date.now() - last < 20 * 60 * 60 * 1000) return;
  const res = UrlFetchApp.fetch(CONFIG.SUPABASE_URL + '/rest/v1/rpc/quiz_work_items', {
    method: 'post', contentType: 'application/json', headers: { apikey: CONFIG.SUPABASE_KEY },
    payload: '{}', muteHttpExceptions: true,
  });
  if (res.getResponseCode() >= 300) throw new Error('keepAlive 失敗：' + res.getContentText());
  props.setProperty('last_ping', String(Date.now()));
}

function syncQuestions() {
  const ss = SpreadsheetApp.openById(CONFIG.QUESTION_SHEET_ID);
  const sheets = ss.getSheets().map((sh) => {
    const values = sh.getDataRange().getDisplayValues();
    if (!values.length || values[0].indexOf('題目') < 0) return null;
    const rows = values.slice(1).filter((r) => String(r[0]).trim() && String(r[5]).trim()).map((r) => r.slice(0, 18));
    return { name: sh.getName().trim(), rows };
  }).filter(Boolean);
  pushIfChanged_('questions', 'sync_questions', { p_sheets: sheets });
}

// 「工項別名」工作表：A 欄工項、B 欄別名（頓號分隔），供作答頁搜尋
function syncAliases() {
  const sh = SpreadsheetApp.openById(CONFIG.QUESTION_SHEET_ID).getSheetByName('工項別名');
  if (!sh) return;
  const rows = sh.getDataRange().getDisplayValues().slice(1).filter((r) => String(r[0]).trim()).map((r) => [r[0], r[1]]);
  pushIfChanged_('aliases', 'sync_aliases', { p_rows: rows });
}

function syncRoster() {
  const ss = SpreadsheetApp.openById(CONFIG.ROSTER_SHEET_ID);
  const staff = ss.getSheetByName('通訊錄快取').getDataRange().getDisplayValues().slice(1)
    .filter((r) => String(r[0]).trim())
    .map((r) => [r[0], r[1], r[2], '', r[4] || '']); // 只送姓名、部門、區別、職稱
  const hr = ss.getSheetByName('HR異動記錄').getDataRange().getDisplayValues().slice(1)
    .filter((r) => String(r[6]).trim())
    .map((r) => r.slice(0, 7));
  pushIfChanged_('roster', 'sync_roster', { p_staff: staff, p_hr: hr });
}

function pushIfChanged_(key, fn, body) {
  const json = JSON.stringify(body);
  const hash = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, json, Utilities.Charset.UTF_8));
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('hash_' + key) === hash) return; // 沒有變動
  body.p_secret = props.getProperty('SYNC_SECRET');
  if (!body.p_secret) throw new Error('找不到指令碼屬性 SYNC_SECRET');
  const res = UrlFetchApp.fetch(CONFIG.SUPABASE_URL + '/rest/v1/rpc/' + fn, {
    method: 'post',
    contentType: 'application/json',
    headers: { apikey: CONFIG.SUPABASE_KEY },
    payload: JSON.stringify(body),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() >= 300) throw new Error(fn + ' 同步失敗：' + res.getContentText());
  props.setProperty('hash_' + key, hash);
  props.setProperty('last_ping', String(Date.now()));
  console.log(fn + ' 完成：' + res.getContentText());
}
