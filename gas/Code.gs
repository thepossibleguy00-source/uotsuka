/**
 * nexus 参加人数・祝日API（Google Apps Script）
 *
 * Googleフォームの回答スプレッドシートを集計し、LPに
 *   { ok, updatedAt, full: ["YYYY-MM-DD|HH:MM〜HH:MM", ...], holidays: ["YYYY-MM-DD", ...] }
 * だけを返します。参加人数・残席数・個人情報は返しません（満席の枠の一覧のみ）。
 *
 * 設定は下の CONFIG だけを編集してください。
 */

/* =========================================================
   設定
   ========================================================= */
const CONFIG = {
  // 回答スプレッドシートのID。スプレッドシートから「拡張機能 → Apps Script」で
  // 作成した場合（推奨）は空欄のままで構いません。
  SPREADSHEET_ID: "",

  // 回答が入るシート名（Googleフォーム連携時の既定は「フォームの回答 1」）
  SHEET_NAME: "フォームの回答 1",

  // 各回の定員。参加人数がこの数以上の枠を「満席」としてLPに返します
  CAPACITY: 12,

  // --- 回答シートの列（1行目の見出し文字列と完全一致させてください） ---
  TIMESTAMP_HEADER: "タイムスタンプ",

  // 開催日と開催時間が別々の質問の場合
  DATE_HEADER: "参加希望日",
  TIME_HEADER: "参加希望時間",

  // 開催日時を1つの質問で選ぶ場合はその見出しを設定（設定すると DATE/TIME より優先）
  // 例：選択肢が「12月28日(月) 11:00〜12:00」の質問
  SLOT_HEADER: "",

  // 重複判定に使う列。同じ値（大文字小文字・前後空白は無視）で同じ開催枠への申込は1名として数えます。
  // 例：["メールアドレス"] / ["お名前", "電話番号"]
  DEDUP_HEADERS: ["メールアドレス"],

  // 運営用のステータス列（フォームの質問ではなく、シートの右端に運営が追加する列）
  // ここに下記の値が入った行は集計から除外されます。列がなければ自動では作りません
  // （AUTO_MARK_OVER_CAPACITY が true の場合のみ、必要時に右端へ自動追加します）。
  STATUS_HEADER: "ステータス",
  EXCLUDE_STATUSES: ["キャンセル", "取消", "無効", "定員超過"],

  // フォーム送信時、定員を超えた申込に自動で「定員超過」と記入するか
  // （onFormSubmit トリガーの設定が必要。手順は README.md 参照）
  AUTO_MARK_OVER_CAPACITY: true,
  OVER_CAPACITY_STATUS: "定員超過",

  // --- 開催ルール（LP側と同じ） ---
  WEEKDAY_SLOTS: ["18:30〜19:30", "19:30〜20:30"],
  HOLIDAY_SLOTS: ["11:00〜12:00", "12:00〜13:00"],

  // LPに返す集計の期間（今日から何日先まで）
  COUNT_DAYS: 120,

  // --- 祝日 ---
  HOLIDAY_CALENDAR_ID: "ja.japanese#holiday@group.v.calendar.google.com",
  HOLIDAY_DAYS: 400,   // 今日から何日先までの祝日を返すか
  // 「日本の祝日」カレンダーには祝日ではない行事が含まれる場合があるため除外します。
  // 判定結果は checkHolidays() を実行してログで確認できます。
  HOLIDAY_USE_DESCRIPTION: true,   // 説明文に「祝日」を含む予定だけを祝日とみなす（説明文が空の予定はタイトルで判定）
  HOLIDAY_EXCLUDE_TITLES: [
    "節分", "ひな祭り", "雛祭り", "バレンタインデー", "ホワイトデー", "母の日", "父の日",
    "七夕", "七五三", "ハロウィン", "クリスマスイブ", "クリスマス", "大晦日", "銀行休業日",
  ],

  // --- キャッシュ（秒） ---
  COUNTS_CACHE_SECONDS: 30,
  HOLIDAYS_CACHE_SECONDS: 21600,   // 6時間（CacheServiceの上限）

  TIME_ZONE: "Asia/Tokyo",
};

const CACHE_KEY_COUNTS = "nexus_counts_v1";
const CACHE_KEY_HOLIDAYS = "nexus_holidays_v1";

/* =========================================================
   Webアプリ（LPから呼ばれる）
   ========================================================= */
function doGet() {
  const result = { ok: true, updatedAt: new Date().toISOString(), full: [], holidays: [] };
  try {
    const counts = getCountsCached_();
    result.full = Object.keys(counts).filter(k => counts[k] >= CONFIG.CAPACITY).sort();
  } catch (err) {
    console.error("集計エラー: " + (err && err.stack || err));
    return json_({ ok: false, error: "集計に失敗しました" });
  }
  try {
    result.holidays = getHolidaysCached_();
  } catch (err) {
    // 祝日だけ取得できない場合も人数は返す
    console.error("祝日取得エラー: " + (err && err.stack || err));
    result.warning = "holidays_unavailable";
  }
  return json_(result);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* =========================================================
   参加人数の集計
   ========================================================= */
function getCountsCached_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get(CACHE_KEY_COUNTS);
  if (hit) return JSON.parse(hit);
  const counts = computeCounts_();
  cache.put(CACHE_KEY_COUNTS, JSON.stringify(counts), CONFIG.COUNTS_CACHE_SECONDS);
  return counts;
}

function computeCounts_() {
  const entries = readEntries_(getSheet_());
  const today = todayKey_();
  const last = addDaysKey_(today, CONFIG.COUNT_DAYS);
  const seen = {};
  const counts = {};
  entries.forEach(e => {
    if (e.excluded) return;
    const date = e.slotKey.split("|")[0];
    if (date < today || date > last) return;
    if (e.personKey) {
      const k = e.personKey + "#" + e.slotKey;
      if (seen[k]) return;   // 同一人物・同一枠は1名
      seen[k] = true;
    }
    counts[e.slotKey] = (counts[e.slotKey] || 0) + 1;
  });
  return counts;
}

function getSheet_() {
  const ss = CONFIG.SPREADSHEET_ID
    ? SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID)
    : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error("スプレッドシートが見つかりません（SPREADSHEET_ID を確認してください）");
  const sheet = ss.getSheetByName(CONFIG.SHEET_NAME);
  if (!sheet) throw new Error("シート「" + CONFIG.SHEET_NAME + "」が見つかりません");
  return sheet;
}

/**
 * 回答シートを読み、1行ごとに { row, slotKey, personKey, excluded } を返す。
 * 開催枠を判定できない行は含めない。
 */
function readEntries_(sheet) {
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0].map(h => String(h).trim());
  const col = name => (name ? headers.indexOf(String(name).trim()) : -1);

  const tsCol = col(CONFIG.TIMESTAMP_HEADER);
  const slotCol = col(CONFIG.SLOT_HEADER);
  const dateCol = col(CONFIG.DATE_HEADER);
  const timeCol = col(CONFIG.TIME_HEADER);
  const statusCol = col(CONFIG.STATUS_HEADER);
  const dedupCols = (CONFIG.DEDUP_HEADERS || []).map(col).filter(i => i >= 0);

  if (CONFIG.SLOT_HEADER && slotCol < 0) throw new Error("列「" + CONFIG.SLOT_HEADER + "」が見つかりません");
  if (!CONFIG.SLOT_HEADER && (dateCol < 0 || timeCol < 0)) {
    throw new Error("列「" + CONFIG.DATE_HEADER + "」または「" + CONFIG.TIME_HEADER + "」が見つかりません");
  }

  const excludeSet = {};
  (CONFIG.EXCLUDE_STATUSES || []).forEach(s => { excludeSet[normalizeText_(s)] = true; });

  const entries = [];
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    const ts = tsCol >= 0 && row[tsCol] instanceof Date ? row[tsCol] : null;
    let date, time;
    if (CONFIG.SLOT_HEADER) {
      date = parseDate_(row[slotCol], ts);
      time = parseSlotTime_(row[slotCol], true);
    } else {
      date = parseDate_(row[dateCol], ts);
      time = parseSlotTime_(row[timeCol], false);
    }
    if (!date || !time || !isValidSlot_(date)) continue;

    const personParts = dedupCols.map(i => normalizeText_(row[i]).toLowerCase());
    const personKey = personParts.some(p => p) ? personParts.join("\u0001") : "";
    const status = statusCol >= 0 ? normalizeText_(row[statusCol]) : "";

    entries.push({
      row: r + 1,   // シート上の行番号
      slotKey: date + "|" + time,
      personKey: personKey,
      excluded: !!(status && excludeSet[status]),
    });
  }
  return entries;
}

/* =========================================================
   値の正規化
   ========================================================= */
function normalizeText_(v) {
  return String(v == null ? "" : v)
    .replace(/[０-９Ａ-Ｚａ-ｚ：／]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/　/g, " ")
    .trim();
}

function pad2_(n) { return ("0" + n).slice(-2); }

/** 日付を "YYYY-MM-DD" に。年がない表記（12月28日など）は回答日時から年を補う */
function parseDate_(v, timestamp) {
  if (v instanceof Date) return Utilities.formatDate(v, CONFIG.TIME_ZONE, "yyyy-MM-dd");
  const s = normalizeText_(v);
  if (!s) return null;
  let m = s.match(/(\d{4})\s*[-\/年.]\s*(\d{1,2})\s*[-\/月.]\s*(\d{1,2})/);
  if (m) return m[1] + "-" + pad2_(m[2]) + "-" + pad2_(m[3]);
  m = s.match(/(\d{1,2})\s*[\/月]\s*(\d{1,2})/);
  if (!m) return null;
  const month = Number(m[1]), day = Number(m[2]);
  const base = timestamp || new Date();
  let year = Number(Utilities.formatDate(base, CONFIG.TIME_ZONE, "yyyy"));
  const baseKey = Utilities.formatDate(base, CONFIG.TIME_ZONE, "yyyy-MM-dd");
  let key = year + "-" + pad2_(month) + "-" + pad2_(day);
  // 回答日より2か月以上前になる場合は翌年の開催とみなす（例：12月に1月分を申込）
  if (key < addDaysKey_(baseKey, -60)) key = (year + 1) + "-" + pad2_(month) + "-" + pad2_(day);
  return key;
}

/** 時間を開催枠の表記（"11:00〜12:00" など）に。開始時刻で判定する */
function parseSlotTime_(v, fromSlotText) {
  let start;
  if (v instanceof Date) {
    start = Utilities.formatDate(v, CONFIG.TIME_ZONE, "HH:mm");
  } else {
    let s = normalizeText_(v);
    // 日付と一緒の文字列から日付部分を除く（"12月28日(月) 11:00〜12:00" → "11:00〜12:00"）
    if (fromSlotText) s = s.replace(/^.*?(日|\))\s*/, "");
    const m = s.match(/(\d{1,2})\s*[:時]\s*(\d{2})?/);
    if (!m) return null;
    start = pad2_(m[1]) + ":" + (m[2] || "00");
  }
  const all = CONFIG.WEEKDAY_SLOTS.concat(CONFIG.HOLIDAY_SLOTS);
  for (let i = 0; i < all.length; i++) {
    if (all[i].split("〜")[0] === start) return all[i];
  }
  return null;
}

/** 開催ルール上ありえない日（12/31）は数えない */
function isValidSlot_(dateKey) {
  return dateKey.slice(5) !== "12-31";
}

function todayKey_() {
  return Utilities.formatDate(new Date(), CONFIG.TIME_ZONE, "yyyy-MM-dd");
}

function addDaysKey_(key, days) {
  const p = key.split("-").map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2]) + days * 86400000);
  return d.getUTCFullYear() + "-" + pad2_(d.getUTCMonth() + 1) + "-" + pad2_(d.getUTCDate());
}

/* =========================================================
   祝日（Googleカレンダー「日本の祝日」）
   ========================================================= */
function getHolidaysCached_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get(CACHE_KEY_HOLIDAYS);
  if (hit) return JSON.parse(hit);
  const holidays = fetchHolidays_().filter(h => h.included).map(h => h.date);
  cache.put(CACHE_KEY_HOLIDAYS, JSON.stringify(holidays), CONFIG.HOLIDAYS_CACHE_SECONDS);
  return holidays;
}

function fetchHolidays_() {
  const cal = CalendarApp.getCalendarById(CONFIG.HOLIDAY_CALENDAR_ID);
  if (!cal) throw new Error("祝日カレンダーを取得できません。Googleカレンダーで「日本の祝日」を追加してください。");
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + CONFIG.HOLIDAY_DAYS * 86400000);
  const exclude = CONFIG.HOLIDAY_EXCLUDE_TITLES || [];
  const seen = {};
  const list = [];
  cal.getEvents(start, end).forEach(ev => {
    const title = ev.getTitle();
    const desc = String(ev.getDescription() || "");
    let included = exclude.indexOf(title) < 0;
    if (included && CONFIG.HOLIDAY_USE_DESCRIPTION && desc && desc.indexOf("祝日") < 0) included = false;
    // 終日予定（複数日の場合も1日ずつ）
    let d = ev.isAllDayEvent() ? ev.getAllDayStartDate() : ev.getStartTime();
    const last = ev.isAllDayEvent() ? ev.getAllDayEndDate() : null;   // 終了日は含まない
    do {
      const key = Utilities.formatDate(d, CONFIG.TIME_ZONE, "yyyy-MM-dd");
      if (!seen[key + included]) {
        seen[key + included] = true;
        list.push({ date: key, title: title, description: desc, included: included });
      }
      d = new Date(d.getTime() + 86400000);
    } while (last && d < last);
  });
  list.sort((a, b) => (a.date < b.date ? -1 : 1));
  return list;
}

/* =========================================================
   トリガー
   ========================================================= */

/**
 * フォーム送信時（インストール型トリガー「スプレッドシートから / フォーム送信時」で設定）
 * 定員を超えた申込にステータス「定員超過」を記入し、キャッシュを消してLPへすぐ反映する。
 */
function onFormSubmit(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    if (CONFIG.AUTO_MARK_OVER_CAPACITY && e && e.range) {
      markIfOverCapacity_(e.range.getSheet(), e.range.getRow());
    }
  } finally {
    clearCache();
    lock.releaseLock();
  }
}

function markIfOverCapacity_(sheet, rowNumber) {
  if (sheet.getName() !== CONFIG.SHEET_NAME) return;
  const entries = readEntries_(sheet);
  const me = entries.filter(x => x.row === rowNumber)[0];
  if (!me || me.excluded) return;

  const seen = {};
  let count = 0;
  let duplicate = false;
  entries.forEach(x => {
    if (x.row === rowNumber || x.excluded || x.slotKey !== me.slotKey) return;
    if (x.personKey) {
      if (me.personKey && x.personKey === me.personKey) duplicate = true;
      const k = x.personKey;
      if (seen[k]) return;
      seen[k] = true;
    }
    count++;
  });
  if (duplicate || count < CONFIG.CAPACITY) return;

  // ステータス列（なければ右端に追加）へ記入
  const lastCol = sheet.getLastColumn();
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
  let statusCol = headers.indexOf(CONFIG.STATUS_HEADER) + 1;
  if (statusCol === 0) {
    statusCol = lastCol + 1;
    sheet.getRange(1, statusCol).setValue(CONFIG.STATUS_HEADER);
  }
  sheet.getRange(rowNumber, statusCol).setValue(CONFIG.OVER_CAPACITY_STATUS);
}

/** シート編集時（シンプルトリガー）：キャンセル記入などをすぐLPに反映 */
function onEdit() {
  clearCache();
}

/** キャッシュを消去（手動実行も可） */
function clearCache() {
  CacheService.getScriptCache().removeAll([CACHE_KEY_COUNTS, CACHE_KEY_HOLIDAYS]);
}

/* =========================================================
   確認用（エディタから手動実行してログを見る）
   ========================================================= */

/** 集計結果を確認 */
function checkCounts() {
  console.log(JSON.stringify(computeCounts_(), null, 2));
}

/** 祝日カレンダーの取得結果と、祝日とみなすかどうかを確認 */
function checkHolidays() {
  fetchHolidays_().forEach(h => {
    console.log((h.included ? "○ " : "× ") + h.date + " " + h.title + (h.description ? "（" + h.description + "）" : ""));
  });
}
