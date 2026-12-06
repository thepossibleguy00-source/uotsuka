/* =========================================================
   nexus 開催日程・残席表示
   設定は js/config.js を編集してください（このファイルは通常変更不要）。
   ========================================================= */
(function () {
  "use strict";

  const DEFAULTS = {
    FORM_URL: "",
    FORM_PREFILL: [],
    GAS_API_URL: "",
    GAS_TIMEOUT_MS: 8000,
    CAPACITY: 12,
    EVENTS_TO_SHOW: 28,
    MESSAGES: {},
  };
  const DEFAULT_MESSAGES = {
    loading: "参加状況を確認中…",
    unknown: "参加状況はフォームでご確認ください",
    full: "満席",
    count: "現在 {count}名参加 ／ 残り{remaining}席",
    buttonOpen: "参加受付中",
    buttonClosed: "受付終了",
    formNotSet: "GoogleフォームURLがまだ設定されていません。管理者にお問い合わせください。",
  };
  const CONFIG = Object.assign({}, DEFAULTS, window.NEXUS_CONFIG || {});
  const MSG = Object.assign({}, DEFAULT_MESSAGES, CONFIG.MESSAGES || {});

  /* ---------------------------------------------------------
     開催ルール
     平日：18:30〜19:30 / 19:30〜20:30
     土日祝・12月28〜30日：11:00〜12:00 / 12:00〜13:00
     12月31日：開催なし
     --------------------------------------------------------- */
  const WEEKDAY_SLOTS = ["18:30〜19:30", "19:30〜20:30"];
  const HOLIDAY_SLOTS = ["11:00〜12:00", "12:00〜13:00"];
  const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"];
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const DAY_MS = 24 * 60 * 60 * 1000;

  const state = {
    status: "off",          // off: GAS未設定 / loading: 取得中 / ok: 取得成功 / error: 取得失敗
    counts: {},             // { "2026-12-28|11:00〜12:00": 5 }
    holidays: new Set(),    // "YYYY-MM-DD"
  };

  const eventsEl = document.getElementById("events");
  const yearEl = document.getElementById("year");
  if (yearEl) yearEl.textContent = new Date().getFullYear();
  if (!eventsEl) return;

  /*
    日付はすべて「日本時間の暦日」として扱います。
    閲覧者の端末のタイムゾーンに依存しないよう、Date の UTC 系メソッドを
    「日本時間の年月日」を入れる器として使っています。
  */
  function jstToday() {
    const jst = new Date(Date.now() + JST_OFFSET_MS);
    return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()));
  }
  function dateKey(d) {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  }
  function dateJa(d) {
    return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日(${WEEKDAY_LABELS[d.getUTCDay()]})`;
  }
  // 開催枠の開始時刻（日本時間）を実時刻のミリ秒に変換
  function slotStartMs(d, time) {
    const [h, m] = time.split("〜")[0].split(":").map(Number);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m) - JST_OFFSET_MS;
  }

  function isClosedDay(d) {
    return d.getUTCMonth() === 11 && d.getUTCDate() === 31;
  }
  function isWeekendOrHoliday(d) {
    const month = d.getUTCMonth();
    const date = d.getUTCDate();
    if (month === 11 && date >= 28 && date <= 30) return true;   // 12月28〜30日は土日祝扱い
    const day = d.getUTCDay();
    return day === 0 || day === 6 || state.holidays.has(dateKey(d));
  }

  function buildEvents() {
    const now = Date.now();
    const start = jstToday();
    const rows = [];
    for (let offset = 0; rows.length < CONFIG.EVENTS_TO_SHOW && offset < 120; offset++) {
      const d = new Date(start.getTime() + offset * DAY_MS);
      if (isClosedDay(d)) continue;
      const slots = isWeekendOrHoliday(d) ? HOLIDAY_SLOTS : WEEKDAY_SLOTS;
      slots.forEach(time => {
        if (slotStartMs(d, time) <= now) return;   // 開始済みの枠は表示しない
        rows.push({ date: d, key: dateKey(d), time });
      });
    }
    return rows.slice(0, CONFIG.EVENTS_TO_SHOW);
  }

  function fill(template, vars) {
    return String(template).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  }

  function formLink(event) {
    if (!CONFIG.FORM_URL) return null;
    let url;
    try { url = new URL(CONFIG.FORM_URL); } catch (e) { return null; }
    const vars = {
      date: event.key,
      dateJa: dateJa(event.date),
      time: event.time,
      slot: `${dateJa(event.date)} ${event.time}`,
    };
    const fields = (Array.isArray(CONFIG.FORM_PREFILL) ? CONFIG.FORM_PREFILL : []).filter(f => f && f.entry);
    if (fields.length) {
      url.searchParams.set("usp", "pp_url");
      fields.forEach(f => url.searchParams.set(f.entry, fill(f.value || "", vars)));
    }
    return url.toString();
  }

  // 参加人数（GAS取得成功時は未申込の枠を0名として扱う）
  function countFor(event) {
    if (state.status !== "ok") return null;
    const v = state.counts[event.key + "|" + event.time];
    return typeof v === "number" ? v : 0;
  }

  function renderEvents() {
    const rows = buildEvents();
    eventsEl.innerHTML = rows.map((event, i) => {
      const count = countFor(event);
      const remaining = count === null ? null : Math.max(0, CONFIG.CAPACITY - count);
      const full = remaining === 0;
      const date = event.date;
      const weekday = WEEKDAY_LABELS[date.getUTCDay()];
      let countText;
      if (count !== null) countText = full ? MSG.full : fill(MSG.count, { count, remaining });
      else countText = state.status === "loading" ? MSG.loading : MSG.unknown;
      return `<article class="event">
          <div class="event-date"><b>${date.getUTCDate()}</b><span>${date.getUTCMonth() + 1}月・${weekday}</span></div>
          <div class="event-info"><strong>${event.time}</strong><small>定員 ${CONFIG.CAPACITY}名</small><span class="event-count">${countText}</span></div>
          <button ${full ? "disabled" : ""} data-event="${i}">${full ? MSG.buttonClosed : MSG.buttonOpen}</button>
        </article>`;
    }).join("");

    eventsEl.querySelectorAll("button[data-event]").forEach(button => {
      button.addEventListener("click", () => {
        const href = formLink(rows[Number(button.dataset.event)]);
        if (!href) {
          alert(MSG.formNotSet);
          return;
        }
        window.open(href, "_blank", "noopener,noreferrer");
      });
    });
  }

  // GASの応答を検証し、想定外の値は捨てる
  function applyData(data) {
    const counts = {};
    const src = data && typeof data.counts === "object" && data.counts ? data.counts : {};
    Object.keys(src).forEach(k => {
      const n = Number(src[k]);
      if (/^\d{4}-\d{2}-\d{2}\|/.test(k) && Number.isFinite(n) && n >= 0) counts[k] = Math.floor(n);
    });
    const holidays = Array.isArray(data && data.holidays)
      ? data.holidays.filter(h => typeof h === "string" && /^\d{4}-\d{2}-\d{2}$/.test(h))
      : [];
    state.counts = counts;
    state.holidays = new Set(holidays);
  }

  async function loadData() {
    if (!CONFIG.GAS_API_URL) {
      state.status = "off";
      renderEvents();
      return;
    }
    state.status = "loading";
    renderEvents();   // 取得を待たずに日程を表示しておく

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), CONFIG.GAS_TIMEOUT_MS) : null;
    try {
      const response = await fetch(CONFIG.GAS_API_URL, {
        cache: "no-store",
        signal: controller ? controller.signal : undefined,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!data || data.ok === false) throw new Error((data && data.error) || "invalid response");
      applyData(data);
      state.status = "ok";
    } catch (error) {
      console.warn("参加状況を取得できませんでした:", error);
      state.status = "error";
    } finally {
      if (timer) clearTimeout(timer);
    }
    renderEvents();
  }

  try {
    loadData();
  } catch (error) {
    console.warn(error);
  }
  // ページを開いたままでも、開始時刻を過ぎた枠が消えるよう1分ごとに再描画
  setInterval(() => { try { renderEvents(); } catch (e) { console.warn(e); } }, 60 * 1000);
})();
