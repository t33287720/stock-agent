/* 台股選股 App
   資料：stocks-latest.json（每天由 GitHub Actions 產生，見 pipeline/build.py）
   規則：{ name, conditions: [{field, op, value}], sort: {field, dir}, limit }
   自訂規則存在這支手機的瀏覽器裡（localStorage），不會上傳。 */

// ── 可篩選 / 排序的欄位 ────────────────────────────────────────────────────────
const FIELDS = {
  close:        { label: '收盤價',          unit: '元' },
  change_pct:   { label: '今日漲跌',        unit: '%' },
  ret_5d:       { label: '5 日漲跌',        unit: '%' },
  ret_20d:      { label: '20 日漲跌',       unit: '%' },
  lots:         { label: '今日成交量',      unit: '張' },
  avg_lots_20:  { label: '20 日平均量',     unit: '張' },
  vol_ratio:    { label: '量比',            unit: '倍' },   // 今日成交量 ÷ 前 5 日平均量
  pe:           { label: '本益比',          unit: '倍' },
  pb:           { label: '股價淨值比',      unit: '倍' },
  yield:        { label: '殖利率',          unit: '%' },
  rev_yoy:      { label: '月營收年增率',    unit: '%' },   // 每月更新一次，資料月份見 rev_month
  rev_mom:      { label: '月營收月增率',    unit: '%' },
  margin:       { label: '融資餘額',        unit: '張' },
  margin_chg:   { label: '融資增減（今日）', unit: '張' },
  short:        { label: '融券餘額',        unit: '張' },
  short_ratio:  { label: '券資比',          unit: '%' },
  rsi:          { label: 'RSI(14)',         unit: '' },
  k:            { label: 'K 值',            unit: '' },
  d:            { label: 'D 值',            unit: '' },
  macd_hist:    { label: 'MACD 柱狀體',     unit: '' },
  from_high_60: { label: '距 60 日高點',    unit: '%' },
  ma5:          { label: '5 日均線',        unit: '元' },
  ma20:         { label: '20 日均線（月線）', unit: '元' },
  ma60:         { label: '60 日均線（季線）', unit: '元' },
  up_streak:    { label: '連續收紅天數',    unit: '天' },   // 上限 20
  new_high_20:  { label: '收盤創 20 日新高', bool: true },
  above_ma20:   { label: '站上月線',        bool: true },
  above_ma60:   { label: '站上季線',        bool: true },
  kd_cross:     { label: '今日 KD 黃金交叉', bool: true },
  macd_cross:   { label: '今日 MACD 黃金交叉', bool: true },
};

// ── 今日推薦：內建規則 ─────────────────────────────────────────────────────────
const PRESETS = [
  {
    name: '存股：高殖利率、低本益比',
    desc: '殖利率 5~15%（再高通常是一次性配息）、本益比 ≤ 15，排除冷門股',
    conditions: [
      { field: 'yield', op: '>=', value: 5 },
      { field: 'yield', op: '<=', value: 15 },
      { field: 'pe', op: '<=', value: 15 },
      { field: 'avg_lots_20', op: '>=', value: 200 },
    ],
    sort: { field: 'yield', dir: 'desc' }, limit: 10,
  },
  {
    name: 'KD 低檔黃金交叉',
    desc: 'K ≤ 30 且今天 K 往上穿過 D',
    conditions: [
      { field: 'k', op: '<=', value: 30 },
      { field: 'kd_cross', op: 'is', value: true },
      { field: 'avg_lots_20', op: '>=', value: 500 },
    ],
    sort: { field: 'vol_ratio', dir: 'desc' }, limit: 10,
  },
  {
    name: '爆量上漲',
    desc: '量比 ≥ 2（成交量是前 5 日均量 2 倍以上）、漲 3% 以上、站上月線',
    conditions: [
      { field: 'vol_ratio', op: '>=', value: 2 },
      { field: 'change_pct', op: '>=', value: 3 },
      { field: 'above_ma20', op: 'is', value: true },
      { field: 'lots', op: '>=', value: 1000 },
    ],
    sort: { field: 'vol_ratio', dir: 'desc' }, limit: 10,
  },
  {
    name: '多頭強勢',
    desc: '站上月線與季線、離 60 日高點 3% 以內',
    conditions: [
      { field: 'above_ma20', op: 'is', value: true },
      { field: 'above_ma60', op: 'is', value: true },
      { field: 'from_high_60', op: '>=', value: -3 },
      { field: 'avg_lots_20', op: '>=', value: 1000 },
    ],
    sort: { field: 'ret_20d', dir: 'desc' }, limit: 10,
  },
  {
    name: '突破創高',
    desc: '收盤創 20 日新高、量比 ≥ 1.5，依連續收紅天數排序（屬追高型策略，未還原除權息，請留意回檔風險）',
    conditions: [
      { field: 'new_high_20', op: 'is', value: true },
      { field: 'vol_ratio', op: '>=', value: 1.5 },
      { field: 'avg_lots_20', op: '>=', value: 1000 },
    ],
    sort: { field: 'up_streak', dir: 'desc' }, limit: 10,
  },
  {
    name: '營收強勢',
    desc: '最新月營收年增 > 20%、月增 > 0，且成交量不弱（月營收每月 10 日前後更新）',
    conditions: [
      { field: 'rev_yoy', op: '>=', value: 20 },
      { field: 'rev_mom', op: '>=', value: 0 },
      { field: 'vol_ratio', op: '>=', value: 0.8 },
      { field: 'avg_lots_20', op: '>=', value: 500 },
    ],
    sort: { field: 'rev_yoy', dir: 'desc' }, limit: 10,
  },
  {
    name: '超跌反彈觀察',
    desc: 'RSI ≤ 30 的超賣股',
    conditions: [
      { field: 'rsi', op: '<=', value: 30 },
      { field: 'avg_lots_20', op: '>=', value: 500 },
    ],
    sort: { field: 'rsi', dir: 'asc' }, limit: 10,
  },
];

// ── 狀態 ──────────────────────────────────────────────────────────────────────
let stocks = [];          // [{code, name, market, close, ...}]
let stockByCode = new Map();  // 代號 → stock，載入資料時建立
let market = null;   // 大盤概況（舊版 JSON 可能沒有）
let industries = []; // 產業強弱 [{name, count, avg}]，由強到弱（舊版 JSON 可能沒有）
let industryFilter = ''; // 目前選的產業（空字串 = 全部）
let alerts = {}; // 注意股／處置股 {代號: {flag, until}}（舊版 JSON 可能沒有）
let excludeAlerts = false; // 是否排除注意／處置股（預設只標示，不排除）
let exdiv = {}; // 即將除權息 {代號: {date, kind, amount}}（舊版 JSON 可能沒有）
let inst = {}, instDates = []; // 三大法人近 5 日買賣超（張）{代號: [[外資,投信,自營商]|null, ...]}（舊版 JSON 可能沒有）
let dataDate = '';        // 資料日期（YYYY-MM-DD）
let rules = loadRules();
let watchlist = loadWatch();   // 自選股代號陣列
let holdings = loadHoldings(); // 買進成本 { 代號: {cost, shares} }，欄位皆可留空
let targets = loadTargets();   // 目標價／停損價 { 代號: {target, stop} }，欄位皆可留空
let groups = loadGroups();     // 自選分組 { names: [分組名], map: { 代號: 分組名 } }，未指定視為「未分組」
let activeGroup = '';          // 目前篩選的分組：'' 全部、UNGROUPED 未分組、其餘為分組名
let notes = loadNotes();       // 個人備註 { 代號: 文字 }，每檔最多 NOTE_MAX 字

function loadRules() {
  try { return JSON.parse(localStorage.getItem('stock-rules')) || []; } catch { return []; }
}
function saveRules() {
  try { localStorage.setItem('stock-rules', JSON.stringify(rules)); } catch { /* 無痕模式等情況存不了 */ }
}

const GROUP_MAX = 8, GROUP_NAME_MAX = 8, UNGROUPED = '\u0000';
function cleanGroups(raw, validCodes) {
  const names = [...new Set(Array.isArray(raw?.names) ? raw.names : [])]
    .filter(n => typeof n === 'string' && n.trim() && n.length <= GROUP_NAME_MAX).slice(0, GROUP_MAX);
  const map = {};
  for (const [c, n] of Object.entries(raw?.map && typeof raw.map === 'object' ? raw.map : {})) {
    if ((!validCodes || validCodes.has(c)) && names.includes(n)) map[c] = n;
  }
  return { names, map };
}
function loadGroups() {
  try { return cleanGroups(JSON.parse(localStorage.getItem('stock-watch-groups'))); } catch { return { names: [], map: {} }; }
}
function saveGroups() {
  try { localStorage.setItem('stock-watch-groups', JSON.stringify(groups)); } catch { /* 無痕模式等情況存不了 */ }
}
// 目前分組篩選後的自選代號
function groupedWatch() {
  if (!activeGroup) return watchlist;
  return watchlist.filter(c => activeGroup === UNGROUPED ? !groups.map[c] : groups.map[c] === activeGroup);
}

function loadWatch() {
  try {
    const list = JSON.parse(localStorage.getItem('stock-watchlist'));
    return Array.isArray(list) ? list.filter(c => typeof c === 'string') : [];
  } catch { return []; }
}
function saveWatch() {
  try { localStorage.setItem('stock-watchlist', JSON.stringify(watchlist)); } catch { /* 無痕模式等情況存不了 */ }
}

function loadHoldings() {
  try { return cleanHoldings(JSON.parse(localStorage.getItem('stock-holdings'))); } catch { return {}; }
}
function saveHoldings() {
  try { localStorage.setItem('stock-holdings', JSON.stringify(holdings)); } catch { /* 無痕模式等情況存不了 */ }
}
// 只保留格式正確的成本資料（均價 > 0、股數 > 0，至少一項有值）
function cleanHoldings(h, validCodes) {
  const out = {};
  if (!h || typeof h !== 'object' || Array.isArray(h)) return out;
  for (const [code, v] of Object.entries(h)) {
    if (validCodes && !validCodes.has(code)) continue;
    const cost = Number(v?.cost) > 0 ? Number(v.cost) : null;
    const shares = Number(v?.shares) > 0 ? Number(v.shares) : null;
    if (cost || shares) out[code] = { cost, shares };
  }
  return out;
}
function loadTargets() {
  try { return cleanTargets(JSON.parse(localStorage.getItem('stock-targets'))); } catch { return {}; }
}
function saveTargets() {
  try { localStorage.setItem('stock-targets', JSON.stringify(targets)); } catch { /* 無痕模式等情況存不了 */ }
}
// 只保留格式正確的目標價／停損價（> 0，至少一項有值）
function cleanTargets(t, validCodes) {
  const out = {};
  if (!t || typeof t !== 'object' || Array.isArray(t)) return out;
  for (const [code, v] of Object.entries(t)) {
    if (validCodes && !validCodes.has(code)) continue;
    const target = Number(v?.target) > 0 ? Number(v.target) : null;
    const stop = Number(v?.stop) > 0 ? Number(v.stop) : null;
    if (target || stop) out[code] = { target, stop };
  }
  return out;
}
const NOTE_MAX = 100;
function loadNotes() {
  try { return cleanNotes(JSON.parse(localStorage.getItem('stock-notes'))); } catch { return {}; }
}
function saveNotes() {
  try { localStorage.setItem('stock-notes', JSON.stringify(notes)); } catch { /* 無痕模式等情況存不了 */ }
}
// 只保留非空字串備註，截到 NOTE_MAX 字
function cleanNotes(n, validCodes) {
  const out = {};
  if (!n || typeof n !== 'object' || Array.isArray(n)) return out;
  for (const [code, v] of Object.entries(n)) {
    if (validCodes && !validCodes.has(code)) continue;
    const text = typeof v === 'string' ? v.trim().slice(0, NOTE_MAX) : '';
    if (text) out[code] = text;
  }
  return out;
}
// 最新收盤價是否觸及目標價（'target'）或停損價（'stop'）；都沒觸及回傳 null
function targetStatus(s) {
  const t = targets[s.code];
  if (!t || s.close == null) return null;
  if (t.target && s.close >= t.target) return 'target';
  if (t.stop && s.close <= t.stop) return 'stop';
  return null;
}
function targetTag(s) {
  const st = targetStatus(s);
  if (!st) return '';
  return st === 'target'
    ? ' <span class="target-tag hit">已達目標價</span>'
    : ' <span class="target-tag stop">已跌破停損</span>';
}

// 未實現損益：需要均價才算；有股數才有金額。未含手續費與證交稅
function holdingPnl(s, h) {
  if (!h?.cost || s.close == null) return null;
  const pct = (s.close / h.cost - 1) * 100;
  const amount = h.shares ? (s.close - h.cost) * h.shares : null;
  return { pct, amount, cost: h.shares ? h.cost * h.shares : null };
}
function pnlText(p) {
  const sign = v => (v > 0 ? '+' : '');
  const amt = p.amount == null ? '' : `${sign(p.amount)}${Math.round(p.amount).toLocaleString()} 元 `;
  return `${amt}(${sign(p.pct)}${p.pct.toFixed(2)}%)`;
}

// 「新進榜」比較基準：每個規則記住最近一個資料日期的名單，以及更早一次的名單。
// 同一個資料日期重複開啟不會覆寫比較基準；沒有基準（第一次、清除資料）就不標示。
function newEntryCodes(rule, hits) {
  const key = `stock-seen:${rule.name}`;
  const codes = hits.map(s => s.code);
  let prev = null;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved && saved.date && Array.isArray(saved.codes)) {
      if (dataDate && saved.date < dataDate) {
        prev = saved.codes;
        localStorage.setItem(key, JSON.stringify({ date: dataDate, codes, prev }));
      } else {
        prev = Array.isArray(saved.prev) ? saved.prev : null;
      }
    } else if (dataDate) {
      localStorage.setItem(key, JSON.stringify({ date: dataDate, codes, prev: null }));
    }
  } catch { /* 無痕模式等情況存不了，就不標示 */ }
  return new Set(prev ? codes.filter(c => !prev.includes(c)) : []);
}

// 匯出 / 匯入格式：{ rules, watchlist, holdings, targets, notes }；相容舊版純規則陣列。回傳 null 代表格式不正確
function parseBackup(text, validCodes) {
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  const rawRules = Array.isArray(data) ? data : data?.rules ?? [];
  const rawWatch = Array.isArray(data) ? [] : data?.watchlist ?? [];
  if (!Array.isArray(rawRules) || !Array.isArray(rawWatch)) return null;
  if (!rawRules.every(r => r && r.name && Array.isArray(r.conditions) && r.sort)) return null;
  return {
    rules: rawRules.filter(r => r.conditions.every(c => FIELDS[c.field]) && FIELDS[r.sort.field])
      // 名次數量缺漏或異常時補預設值，避免畫面出現「前 undefined 名」
      .map(r => ({ ...r, limit: Math.max(1, Math.min(100, parseInt(r.limit) || 10)) })),
    watchlist: [...new Set(rawWatch)].filter(c => validCodes.has(c)),
    holdings: cleanHoldings(data.holdings, validCodes),
    targets: cleanTargets(data.targets, validCodes),
    notes: cleanNotes(data.notes, validCodes),
    groups: cleanGroups(data.groups, validCodes),
  };
}

// ── 規則邏輯 ──────────────────────────────────────────────────────────────────
function passes(stock, c) {
  const v = stock[c.field];
  if (v === null || v === undefined) return false;
  if (c.op === 'is') return v === c.value;
  if (c.op === '>=') return v >= c.value;
  if (c.op === '<=') return v <= c.value;
  return false;
}

function applyRule(rule) {
  const { field, dir } = rule.sort;
  return stocks
    .filter(s => (!industryFilter || s.industry === industryFilter) && !(excludeAlerts && alerts[s.code]) && rule.conditions.every(c => passes(s, c)) && s[field] != null)
    .sort((a, b) => dir === 'asc' ? a[field] - b[field] : b[field] - a[field])
    .slice(0, rule.limit);
}

// ── 規則回測 ──────────────────────────────────────────────────────────────────
// 只用 JSON 裡每支股票近 60 日的收盤（spark）與成交量（vols）重算各天指標，
// 對過去每一天套用同一條規則，看選出的股票隔 1／5／10 日的平均漲跌與勝率。
// 需要最高／最低價、估值或超過 60 日資料的條件算不出來，回測時略過（畫面會標示）。
const BT_SKIP = new Set(['k', 'd', 'kd_cross', 'pe', 'pb', 'yield', 'rev_yoy', 'rev_mom', 'margin', 'margin_chg', 'short', 'short_ratio', 'ma60', 'above_ma60', 'from_high_60', 'up_streak', 'new_high_20']);
const BT_HORIZONS = [1, 5, 10];

// 逐日指標序列（與 pipeline/indicators.py 同公式；只有 60 日起算，RSI／MACD 與正式值略有差異）
function btSeries(s) {
  const c = s.spark, v = s.vols;
  if (!Array.isArray(c) || !Array.isArray(v) || c.length !== v.length || c.length < 2) return null;
  const n = c.length;
  const mean = (arr, end, len) => end + 1 >= len ? arr.slice(end + 1 - len, end + 1).reduce((a, b) => a + b, 0) / len : null;
  const ewm = (vals, span, from = 0) => {
    const a = 2 / (span + 1), out = Array(n).fill(null);
    for (let i = from; i < n; i++) out[i] = i === from ? vals[i] : out[i - 1] * (1 - a) + vals[i] * a;
    return out;
  };
  const e12 = ewm(c, 12), e26 = ewm(c, 26);
  const dif = c.map((_, i) => e12[i] - e26[i]), dea = ewm(dif, 9);
  let gain = 0, loss = 0;
  const rsi = c.map((x, i) => {
    if (i === 0) return null;
    const d = x - c[i - 1], a = 1 / 14;
    gain = i === 1 ? Math.max(d, 0) : gain * (1 - a) + Math.max(d, 0) * a;
    loss = i === 1 ? Math.max(-d, 0) : loss * (1 - a) + Math.max(-d, 0) * a;
    return i >= 14 && loss > 0 ? 100 - 100 / (1 + gain / loss) : null;
  });
  const ret = (i, days) => i >= days ? (c[i] / c[i - days] - 1) * 100 : null;
  const at = i => {
    const prev5 = i >= 5 ? mean(v, i - 1, 5) : null, ma20 = mean(c, i, 20);
    return {
      close: c[i], change_pct: ret(i, 1), ret_5d: ret(i, 5), ret_20d: ret(i, 20),
      lots: v[i], avg_lots_20: mean(v, i, 20), vol_ratio: prev5 ? v[i] / prev5 : null,
      rsi: rsi[i], ma5: mean(c, i, 5), ma20, above_ma20: ma20 === null ? null : c[i] > ma20,
      macd_hist: i >= 34 ? dif[i] - dea[i] : null,
      macd_cross: i >= 34 ? dif[i] > dea[i] && dif[i - 1] <= dea[i - 1] : null,
    };
  };
  return { n, close: c, at };
}

function backtestRule(rule) {
  if (BT_SKIP.has(rule.sort.field)) return { error: `排名依據「${FIELDS[rule.sort.field].label}」無法用近 60 日資料回測。` };
  const conds = rule.conditions.filter(c => !BT_SKIP.has(c.field));
  const skipped = rule.conditions.filter(c => BT_SKIP.has(c.field));
  const series = stocks.map(s => s._bt ??= btSeries(s) ?? false).filter(Boolean);
  const maxN = Math.max(0, ...series.map(x => x.n));
  const stat = Object.fromEntries(BT_HORIZONS.map(h => [h, { sum: 0, win: 0, n: 0, mSum: 0, mN: 0 }]));
  const { field, dir } = rule.sort;
  let days = 0, picks = 0;
  for (let back = 1; back < maxN; back++) {     // back：往前推幾個交易日（以最新一天為 0）
    const rows = [];
    for (const ser of series) {
      const i = ser.n - 1 - back;
      if (i < 0) continue;
      const row = ser.at(i);
      if (row[field] != null && conds.every(c => passes(row, c))) rows.push({ ser, i, v: row[field] });
    }
    rows.sort((a, b) => dir === 'asc' ? a.v - b.v : b.v - a.v);
    const hits = rows.slice(0, rule.limit);
    if (!hits.length) continue;
    days++; picks += hits.length;
    for (const h of BT_HORIZONS) {
      if (back < h) continue;
      const st = stat[h];
      for (const { ser, i } of hits) {
        const r = (ser.close[i + h] / ser.close[i] - 1) * 100;
        st.sum += r; st.n++; if (r > 0) st.win++;
      }
      for (const ser of series) {
        const i = ser.n - 1 - back;
        if (i >= 0) { st.mSum += (ser.close[i + h] / ser.close[i] - 1) * 100; st.mN++; }
      }
    }
  }
  return { days, picks, skipped, stat, span: maxN };
}

function backtestHtml(res) {
  if (res.error) return `<p class="muted small">${esc(res.error)}</p>`;
  const pct = v => v === null ? '—' : `<span class="${trendClass(v)}">${v > 0 ? '+' : ''}${v.toFixed(2)}%</span>`;
  const cell = (h, f) => { const st = res.stat[h]; return st.n ? f(st) : null; };
  const row = (label, f) => `<tr><th scope="row">${label}</th>${BT_HORIZONS.map(h => `<td>${f(h)}</td>`).join('')}</tr>`;
  const skipNote = res.skipped.length
    ? `<p class="muted small">以下條件需要近 60 日以外的資料，回測時已略過：${esc(res.skipped.map(describeCondition).join('、'))}</p>` : '';
  if (!res.days) return `<p class="muted small">近 ${res.span} 個交易日內，這條規則沒有選出任何股票（或資料天數不足以計算條件）。</p>${skipNote}`;
  return `
    <p class="small">過去 ${res.days} 天有選出股票，共 ${res.picks} 檔次；持有後的表現：</p>
    <table class="bt-table">
      <thead><tr><th></th>${BT_HORIZONS.map(h => `<th scope="col">隔 ${h} 日</th>`).join('')}</tr></thead>
      <tbody>
        ${row('命中股平均', h => pct(cell(h, st => st.sum / st.n)))}
        ${row('勝率', h => cell(h, st => `${(st.win / st.n * 100).toFixed(0)}%`) ?? '—')}
        ${row('全市場平均', h => pct(cell(h, st => st.mSum / st.mN)))}
        ${row('樣本數', h => res.stat[h].n)}
      </tbody>
    </table>
    ${skipNote}
    <p class="muted small">⚠️ 只有近 ${res.span} 個交易日、樣本少，參考價值有限；過去績效不代表未來。</p>`;
}

// src：'p' 為內建推薦規則（PRESETS），其餘為自訂規則（rules）
function toggleBacktest(src, i, btn) {
  const card = btn.closest('.card');
  const open = card.querySelector('.bt');
  if (open) { open.remove(); btn.setAttribute('aria-expanded', 'false'); return; }
  card.insertAdjacentHTML('beforeend', `<div class="bt">${backtestHtml(backtestRule((src === 'p' ? PRESETS : rules)[i]))}</div>`);
  btn.setAttribute('aria-expanded', 'true');
}

// ── 規則戰績榜 ────────────────────────────────────────────────────────────────
// 對所有內建推薦規則各回測一次並排成表；展開時才計算（分批讓出主執行緒），同一份資料只算一次。
let lbRows = null, lbStocks = null, lbSort = 5, lbOpen = false, lbBusy = false;

async function computeLeaderboard() {
  if (lbRows && lbStocks === stocks) return;
  lbBusy = true; renderPicks();
  const rows = [];
  for (const p of PRESETS) {
    await new Promise(r => setTimeout(r, 0));
    const res = backtestRule(p);
    const stat = h => res.error || !res.stat[h].n ? null
      : { avg: res.stat[h].sum / res.stat[h].n, win: res.stat[h].win / res.stat[h].n * 100 };
    rows.push({ name: p.name, error: !!res.error, n: res.error ? 0 : res.stat[5].n, s: { 1: stat(1), 5: stat(5), 10: stat(10) } });
  }
  lbRows = rows; lbStocks = stocks; lbBusy = false;
  renderPicks();
}

function toggleLeaderboard(open) {
  lbOpen = open;
  if (open) computeLeaderboard();
}

function setLbSort(h) { lbSort = h; renderPicks(); }

function leaderboardCard() {
  let body;
  if (lbBusy || !lbRows) body = '<p class="muted small">計算中…</p>';
  else {
    const key = r => r.s[lbSort] ? r.s[lbSort].avg : -Infinity;
    const rows = [...lbRows].sort((a, b) => key(b) - key(a));
    const pct = v => `<span class="${trendClass(v)}">${v > 0 ? '+' : ''}${v.toFixed(2)}%</span>`;
    const th = h => `<th scope="col"><button class="ghost" onclick="setLbSort(${h})" aria-pressed="${lbSort === h}">隔 ${h} 日${lbSort === h ? ' ▼' : ''}</button></th>`;
    body = `<table class="bt-table"><thead><tr><th scope="col">規則</th><th scope="col">樣本</th>${[1, 5, 10].map(th).join('')}</tr></thead><tbody>${rows.map(r => r.error
      ? `<tr><th scope="row">${esc(r.name)}</th><td colspan="4" class="muted">無法回測</td></tr>`
      : `<tr><th scope="row">${esc(r.name)}</th><td>${r.n}</td>${[1, 5, 10].map(h => `<td>${r.s[h] ? `${pct(r.s[h].avg)}<br><span class="muted small">勝率 ${r.s[h].win.toFixed(0)}%</span>` : '—'}</td>`).join('')}</tr>`).join('')}</tbody></table>
      <p class="muted small">⚠️ 僅用近 60 日資料回測、樣本少，排名易受短期行情影響；過去績效不代表未來。</p>`;
  }
  return `<details class="card" ${lbOpen ? 'open' : ''} ontoggle="if (this.open !== lbOpen) toggleLeaderboard(this.open)"><summary><h2>規則戰績榜</h2></summary>${body}</details>`;
}

function describeCondition(c) {
  const f = FIELDS[c.field];
  if (f.bool) return c.value ? f.label : `未${f.label}`;
  return `${f.label} ${c.op === '>=' ? '≥' : '≤'} ${c.value}${f.unit}`;
}

// ── 畫面：共用 ────────────────────────────────────────────────────────────────
const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function fmt(field, v) {
  if (v === null || v === undefined) return '—';
  const f = FIELDS[field];
  if (f?.bool) return v ? '是' : '否';
  const digits = ['lots', 'avg_lots_20'].includes(field) ? 0 : 2;
  return `${v.toLocaleString('zh-TW', { maximumFractionDigits: digits })}${f?.unit ?? ''}`;
}

const trendClass = v => v > 0 ? 'up' : v < 0 ? 'down' : '';

function starButton(s) {
  const on = watchlist.includes(s.code);
  return `<button type="button" class="star" data-code="${esc(s.code)}" aria-pressed="${on}"
    aria-label="${on ? '從自選移除' : '加入自選'} ${esc(s.name)}">${on ? '★' : '☆'}</button>`;
}

// 自選股今日訊號徽章：只用管線已算好的欄位；無法判斷的就不顯示
function signalList(s) {
  const out = [];
  if (s.kd_cross) out.push(['KD 金叉', 'up']);
  if (s.macd_cross) out.push(['MACD 金叉', 'up']);
  if (typeof s.vol_ratio === 'number' && s.vol_ratio >= 2) out.push(['爆量', 'up']);
  const sp = s.spark;
  if (Array.isArray(sp) && sp.length >= 2 && typeof s.ma20 === 'number'
    && sp[sp.length - 2] >= s.ma20 && sp[sp.length - 1] < s.ma20) out.push(['跌破月線', 'down']);
  return out;
}
function signalBadges(s) {
  const l = signalList(s);
  return l.length ? `<div class="sig-row">${l.map(([t, c]) => `<span class="sig ${c}">${t}</span>`).join('')}</div>` : '';
}

function stockRow(s, highlightField, isNew = false) {
  const extra = highlightField && !['change_pct', 'close', 'signals'].includes(highlightField)
    ? `<span class="highlight">${esc(FIELDS[highlightField].label)} ${fmt(highlightField, s[highlightField])}</span>` : '';
  return `
    <li class="stock" data-code="${esc(s.code)}" tabindex="0" aria-expanded="false">
      <div class="stock-main">
        ${starButton(s)}
        <div class="stock-name"><b>${esc(s.name)}</b> <span class="muted">${esc(s.code)} · ${esc(s.market)}${s.industry ? ` · ${esc(s.industry)}` : ''}</span>${exdivTag(s.code)}${alertTag(s.code)}${isNew ? ' <span class="badge-new" aria-label="新進榜">新進榜</span>' : ''}</div>
        <div class="price">
          <span>${s.close}</span>
          <span class="${trendClass(s.change_pct)}">${s.change_pct > 0 ? '+' : ''}${fmt('change_pct', s.change_pct)}</span>
        </div>
      </div>
      ${extra}
      ${highlightField === 'signals' ? signalBadges(s) : ''}
    </li>`;
}

// 近 N 日收盤價迷你走勢圖（inline SVG）；漲紅跌綠沿用 .up / .down，虛線為目前的月線／季線
function sparkline(values, ma20, ma60) {
  if (!Array.isArray(values) || values.length < 2) return '';
  const W = 280, H = 64, P = 4;
  const refs = [[ma20, 'ma20'], [ma60, 'ma60']].filter(([v]) => typeof v === 'number');
  const all = values.concat(refs.map(([v]) => v));
  const min = Math.min(...all), max = Math.max(...all), span = max - min || 1;
  const y = v => (H - P - (v - min) / span * (H - 2 * P)).toFixed(1);
  const x = i => (P + i / (values.length - 1) * (W - 2 * P)).toFixed(1);
  const line = values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
  const lines = refs.map(([v, cls]) =>
    `<line class="${cls}" x1="${P}" x2="${W - P}" y1="${y(v)}" y2="${y(v)}"/>`).join('');
  const cls = trendClass(values[values.length - 1] - values[0]);
  const label = `近 ${values.length} 日收盤價走勢，由 ${values[0]} 到 ${values[values.length - 1]} 元`;
  return `<svg class="spark ${cls}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}">${lines}
    <polyline points="${line}"/></svg>`;
}

// 近 20 日成交量柱狀圖（inline SVG）；最後一根（今日）用強調色，量比 > 1.5 以醒目顏色標示
function volumeBars(vols) {
  if (!Array.isArray(vols) || vols.length < 2) return '';
  const v = vols.slice(-20);
  const W = 280, H = 40, G = 2;
  const max = Math.max(...v) || 1;
  const bw = (W - G * (v.length - 1)) / v.length;
  const bars = v.map((n, i) => {
    const h = Math.max(1, n / max * H);
    return `<rect class="${i === v.length - 1 ? 'today' : ''}" x="${(i * (bw + G)).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}"/>`;
  }).join('');
  return `<svg class="volbars" viewBox="0 0 ${W} ${H}" role="img" aria-label="近 ${v.length} 日成交量，今日 ${v[v.length - 1]} 張">${bars}</svg>`;
}

// 注意股／處置股徽章：處置顯示結束日；排除勾選預設關閉
function alertTag(code) {
  const a = alerts[code];
  if (!a) return '';
  const until = a.until ? `（至 ${Number(a.until.slice(5, 7))}/${Number(a.until.slice(8))}）` : '';
  return ` <span class="alert-tag ${a.flag === '處置' ? 'punish' : 'notice'}" title="${a.flag === '處置' ? '處置期間分盤撮合、可能預收款券' : '被列為注意股'}">${esc(a.flag)}股${until}</span>`;
}
function alertToggle() {
  if (!Object.keys(alerts).length) return '';
  return `<label class="small muted alert-toggle"><input type="checkbox" ${excludeAlerts ? 'checked' : ''} onchange="setExcludeAlerts(this.checked)"> 排除注意／處置股</label>`;
}
function setExcludeAlerts(on) {
  excludeAlerts = on;
  renderPicks();
  renderRules();
}

// 即將除權息標籤：「6/18 除息 2.5 元」；7 天內加醒目樣式
function exdivInfo(code) {
  const e = exdiv[code];
  if (!e || !e.date) return null;
  const days = Math.round((new Date(e.date) - new Date(dataDate)) / 86400000);
  const label = `${Number(e.date.slice(5, 7))}/${Number(e.date.slice(8))} 除${e.kind}`
    + (e.kind === '息' && typeof e.amount === 'number' ? ` ${e.amount} 元` : '');
  return { label, soon: days >= 0 && days <= 7 };
}
function exdivTag(code) {
  const x = exdivInfo(code);
  return x ? ` <span class="exdiv${x.soon ? ' soon' : ''}">${esc(x.label)}</span>` : '';
}

// 三大法人近 N 日買賣超小表（張）：買超紅、賣超綠（台股配色，沿用 trendClass）；缺資料的日子顯示「—」
function instTable(code) {
  const days = inst[code];
  if (!Array.isArray(days) || !days.some(Boolean)) return '';
  const cell = n => typeof n === 'number'
    ? `<td class="${trendClass(n)}">${n > 0 ? '+' : ''}${n.toLocaleString()}</td>` : '<td class="muted">—</td>';
  const rows = days.map((d, i) =>
    `<tr><th scope="row">${esc((instDates[i] ?? '').slice(5))}</th>${[0, 1, 2].map(k => cell(d?.[k])).join('')}</tr>`).join('');
  return `<table class="inst"><caption class="muted spark-legend">法人買賣超（張）· 近 ${days.length} 日</caption>
    <thead><tr><th></th><th scope="col">外資</th><th scope="col">投信</th><th scope="col">自營商</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

// 近 N 日高低區間位置條：標出現價落在區間的哪裡與距高點跌幅；舊版 JSON 沒有 range 時不顯示
function rangeBar(r) {
  if (!r || typeof r.pos !== 'number') return '';
  const short = r.days < 100 ? `（僅 ${r.days} 日資料）` : '';
  const text = `位於區間 ${Math.round(r.pos)}%，距高點 ${r.from_high.toFixed(1)}%${short}`;
  return `<div class="range" role="img" aria-label="近 ${r.days} 日高低區間，${text}">
    <span class="range-track"><i class="range-dot" style="left:${Math.min(100, Math.max(0, r.pos))}%"></i></span>
    <span class="range-ends muted"><span>低 ${r.low}</span><span>高 ${r.high}</span></span>
    <span class="muted spark-legend">近 ${r.days} 日高低區間 · ${text}</span></div>`;
}

// ── 同業比較（純前端計算；同產業不足 PEER_MIN 檔或「其他」類不顯示）──────────────
const PEER_MIN = 5;
const PEER_FIELDS = [
  { f: 'pe', better: 'low', positiveOnly: true },
  { f: 'yield', better: 'high', positiveOnly: false },
  { f: 'ret_20d', better: 'high', positiveOnly: false },
];
function medianOf(sorted) {
  const n = sorted.length, m = n >> 1;
  return n % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}
// 回傳 Map<產業, { 欄位: 由小到大的有效數值陣列 }>
function buildPeerStats(list) {
  const out = new Map();
  for (const s of list) {
    if (!s.industry || s.industry === '其他') continue;
    let o = out.get(s.industry);
    if (!o) out.set(s.industry, o = Object.fromEntries(PEER_FIELDS.map(p => [p.f, []])));
    for (const p of PEER_FIELDS) {
      const v = s[p.f];
      if (typeof v === 'number' && Number.isFinite(v) && (!p.positiveOnly || v > 0)) o[p.f].push(v);
    }
  }
  for (const o of out.values()) for (const k in o) o[k].sort((a, b) => a - b);
  return out;
}
// 回傳 { median, n, pct }：pct 為「較好」的前 N%（1～100，越小越好）；資料不足回傳 null
function peerRank(sortedVals, v, better, positiveOnly) {
  if (!sortedVals || sortedVals.length < PEER_MIN || typeof v !== 'number' || !Number.isFinite(v) || (positiveOnly && v <= 0)) return null;
  const n = sortedVals.length;
  const ahead = sortedVals.filter(x => better === 'low' ? x < v : x > v).length;
  return { median: medianOf(sortedVals), n, pct: Math.max(1, Math.ceil((ahead + 1) / n * 100)) };
}
let peerStats = null;
function peerSection(s) {
  peerStats ??= buildPeerStats(stocks);
  const o = peerStats.get(s.industry);
  if (!o) return '';
  const rows = PEER_FIELDS.map(p => {
    const r = peerRank(o[p.f], s[p.f], p.better, p.positiveOnly);
    if (!r) return '';
    const cls = r.pct <= 25 ? 'peer-good' : r.pct > 75 ? 'peer-bad' : '';
    return `<div><span class="muted">${esc(FIELDS[p.f].label)} ${fmt(p.f, s[p.f])}</span><span>同業中位 ${fmt(p.f, +r.median.toFixed(2))} · <b class="${cls}">前 ${r.pct}%</b></span></div>`;
  }).join('');
  return rows ? `<div class="peer"><span class="muted spark-legend">同產業「${esc(s.industry)}」比較（${o.pe.length >= PEER_MIN ? o.pe.length : o.yield.length} 檔參考 · 前 N% 為較好）</span>${rows}</div>` : '';
}

function stockDetail(s) {
  const cells = Object.keys(FIELDS).map(f => {
    const month = (f === 'rev_yoy' || f === 'rev_mom') && s.rev_month && s[f] != null ? `（${esc(s.rev_month)}）` : '';
    return `<div><span class="muted">${esc(FIELDS[f].label)}${month}</span><span>${fmt(f, s[f])}</span></div>`;
  }).join('');
  const chart = sparkline(s.spark, s.ma20, s.ma60);
  const legend = chart ? '<span class="muted spark-legend">近 60 日收盤 · 虛線：月線／季線</span>' : '';
  const vchart = volumeBars(s.vols);
  const ratio = typeof s.vol_ratio === 'number'
    ? `量比 <b class="${s.vol_ratio > 1.5 ? 'vol-hot' : ''}">${s.vol_ratio.toFixed(2)}</b> 倍` : '量比 —';
  const vlegend = vchart ? `<span class="muted spark-legend">近 20 日成交量（張）· 最右為今日 · ${ratio}</span>` : '';
  return `<div class="detail">${chart}${legend}${vchart}${vlegend}${rangeBar(s.range)}${peerSection(s)}${cells}${instTable(s.code)}${notes[s.code] ? `<div class="small note-line">📝 ${esc(notes[s.code])}</div>` : ''}
    <button type="button" class="ghost cmp-btn" data-code="${esc(s.code)}" aria-pressed="${compareList.includes(s.code)}">${compareList.includes(s.code) ? '移出比較' : '加入比較'}</button>
    <a href="https://tw.stock.yahoo.com/quote/${encodeURIComponent(s.code)}" target="_blank" rel="noopener">在 Yahoo 股市看走勢圖 ↗</a></div>`;
}

// ── 並排比較（最多 3 檔，只存在記憶體）────────────────────────────────────────
const COMPARE_MAX = 3;
let compareList = [];
// 各指標「較佳」的方向：high 越高越好、low 越低越好（本益比／淨值比僅比較正值）；只依數值大小，不構成建議
const COMPARE_BEST = { change_pct: 'high', ret_5d: 'high', ret_20d: 'high', yield: 'high', pe: 'low', pb: 'low' };
const COMPARE_FIELDS = ['close', 'change_pct', 'ret_5d', 'ret_20d', 'pe', 'pb', 'yield', 'vol_ratio', 'rsi', 'k', 'd', 'from_high_60', 'above_ma20', 'above_ma60'];

// 回傳 [{field, cells:[{text, best}]}]；純函式，方便測試
function buildCompareRows(list) {
  return COMPARE_FIELDS.map(field => {
    const vals = list.map(s => s[field]);
    const dir = COMPARE_BEST[field];
    const nums = vals.filter(v => typeof v === 'number' && (field !== 'pe' && field !== 'pb' || v > 0));
    const target = !dir || list.length < 2 || nums.length === 0 ? null
      : dir === 'high' ? Math.max(...nums) : Math.min(...nums);
    const cells = vals.map(v => ({
      text: fmt(field, v),
      best: target !== null && typeof v === 'number' && v === target && nums.length > 1 && new Set(nums).size > 1,
      cls: FIELDS[field].bool ? '' : trendClass(field.includes('pct') || field.startsWith('ret') || field.startsWith('from') ? v : 0),
    }));
    return { field, cells };
  });
}

function renderCompareBar() {
  let bar = document.getElementById('compare-bar');
  if (!compareList.length) { bar?.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'compare-bar';
    bar.className = 'compare-bar';
    document.body.appendChild(bar);
  }
  bar.innerHTML = `<span>已選 ${compareList.length}/${COMPARE_MAX} 檔</span>
    <button type="button" class="ghost" data-act="clear">清空</button>
    <button type="button" data-act="open"${compareList.length < 2 ? ' disabled' : ''}>開始比較</button>`;
}

function openCompare() {
  const list = compareList.map(c => stockByCode.get(c)).filter(Boolean);
  if (list.length < 2) return;
  let dlg = document.getElementById('compare');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'compare';
    dlg.setAttribute('aria-label', '個股並排比較');
    document.body.appendChild(dlg);
  }
  const rows = buildCompareRows(list).map(r =>
    `<tr><th scope="row">${esc(FIELDS[r.field].label)}</th>${r.cells.map(c =>
      `<td class="${c.cls}${c.best ? ' cmp-best' : ''}">${esc(c.text)}${c.best ? ' ★' : ''}</td>`).join('')}</tr>`).join('');
  dlg.innerHTML = `<h2>個股比較</h2><div class="cmp-scroll"><table class="cmp">
    <thead><tr><th></th>${list.map(s => `<th scope="col">${esc(s.name)}<br><span class="muted">${esc(s.code)}</span></th>`).join('')}</tr></thead>
    <tbody>${rows}</tbody></table></div>
    <p class="muted small">★ 僅依數值大小標示（如殖利率較高、本益比較低），不構成買賣建議。</p>
    <button type="button" class="ghost" data-act="close">關閉</button>`;
  dlg.showModal();
}

function toggleCompare(code) {
  const i = compareList.indexOf(code);
  if (i >= 0) compareList.splice(i, 1);
  else if (compareList.length >= COMPARE_MAX) { alert(`最多同時比較 ${COMPARE_MAX} 檔`); return; }
  else compareList.push(code);
  const on = i < 0;
  document.querySelectorAll('button.cmp-btn').forEach(b => {
    if (b.dataset.code !== code) return;
    b.setAttribute('aria-pressed', on);
    b.textContent = on ? '移出比較' : '加入比較';
  });
  renderCompareBar();
}

// 點股票展開 / 收合詳細數字
function toggleDetail(li) {
  const open = li.querySelector('.detail');
  if (open) {
    open.remove();
    li.setAttribute('aria-expanded', 'false');
    return;
  }
  const s = stockByCode.get(li.dataset.code);
  li.insertAdjacentHTML('beforeend', stockDetail(s));
  li.setAttribute('aria-expanded', 'true');
}
document.addEventListener('click', e => {
  const star = e.target.closest('button.star');
  if (star) { toggleWatch(star.dataset.code); return; }
  const cmp = e.target.closest('button.cmp-btn');
  if (cmp) { toggleCompare(cmp.dataset.code); return; }
  const act = e.target.closest('#compare-bar button, #compare button');
  if (act) {
    if (act.dataset.act === 'open') openCompare();
    else if (act.dataset.act === 'clear') {
      compareList = [];
      document.querySelectorAll('button.cmp-btn').forEach(b => { b.setAttribute('aria-pressed', false); b.textContent = '加入比較'; });
      renderCompareBar();
    } else if (act.dataset.act === 'close') document.getElementById('compare').close();
    return;
  }
  const li = e.target.closest('li.stock');
  if (li && li.dataset.code && !e.target.closest('a, button')) toggleDetail(li);
});
// 鍵盤操作：焦點在股票列上時，Enter / 空白鍵可展開、收合
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('li.stock')) {
    e.preventDefault();
    toggleDetail(e.target);
  }
});

// 加入 / 移除自選：只局部更新星號，不整頁重繪（避免搜尋框內容消失）
function toggleWatch(code) {
  const i = watchlist.indexOf(code);
  if (i >= 0) watchlist.splice(i, 1); else watchlist.push(code);
  saveWatch();
  if (i >= 0 && holdings[code]) { delete holdings[code]; saveHoldings(); }
  if (i >= 0 && targets[code]) { delete targets[code]; saveTargets(); }
  if (i >= 0 && notes[code]) { delete notes[code]; saveNotes(); }
  if (i >= 0 && groups.map[code]) { delete groups.map[code]; saveGroups(); }
  const on = i < 0;
  const name = stockByCode.get(code)?.name ?? code;
  document.querySelectorAll('button.star').forEach(b => {
    if (b.dataset.code !== code) return;
    b.setAttribute('aria-pressed', on);
    b.setAttribute('aria-label', `${on ? '從自選移除' : '加入自選'} ${name}`);
    b.textContent = on ? '★' : '☆';
  });
  renderWatch();
  renderPicks();
}

function ruleCard(rule, { actions = '' } = {}) {
  const hits = applyRule(rule);
  const fresh = newEntryCodes(rule, hits);
  const hitAttrs = `data-rule="${esc(rule.name)}" data-codes="${hits.map(s => s.code).join(',')}"`;
  return `
    <article class="card">
      <div class="card-head">
        <div>
          <h2>${esc(rule.name)}</h2>
          <div class="muted small">${esc(rule.desc || rule.conditions.map(describeCondition).join('、'))}</div>
          <div class="muted small">依「${esc(FIELDS[rule.sort.field].label)}」${rule.sort.dir === 'asc' ? '由低到高' : '由高到低'} · 前 ${rule.limit} 名</div>
        </div>
        ${actions}
      </div>
      ${hits.length ? `<div class="hit-actions"><button class="ghost" ${hitAttrs} onclick="copyHits(this)">複製代號</button><button class="ghost" ${hitAttrs} onclick="exportHitsCsv(this)">匯出 CSV</button></div><ol class="list">${hits.map(s => stockRow(s, rule.sort.field, fresh.has(s.code))).join('')}</ol>`
                    : '<p class="muted empty">今天沒有符合條件的股票</p>'}
    </article>`;
}

// 命中名單：複製代號、匯出 CSV（只含目前畫面上篩出的名單）
function copyHits(btn) {
  const text = btn.dataset.codes.split(',').join('\n');
  const fallback = () => prompt('複製下面的代號：', text);
  if (!navigator.clipboard) { fallback(); return; }
  navigator.clipboard.writeText(text).then(() => {
    const old = btn.textContent;
    btn.textContent = '已複製';
    setTimeout(() => { btn.textContent = old; }, 1500);
  }, fallback);
}
function exportHitsCsv(btn) {
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['代號', '名稱', '收盤價', '漲跌幅(%)', '本益比', '殖利率(%)', '規則']];
  for (const code of btn.dataset.codes.split(',')) {
    const s = stockByCode.get(code);
    if (s) rows.push([s.code, s.name, s.close, s.change_pct, s.pe, s.yield, btn.dataset.rule]);
  }
  const csv = '\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n');
  const name = `stocks-${dataDate || 'export'}.csv`;
  const file = new File([csv], name, { type: 'text/csv' });
  if (navigator.canShare?.({ files: [file] })) {
    navigator.share({ files: [file] }).catch(() => {});
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ── 分頁：今日推薦 ────────────────────────────────────────────────────────────
// 產業下拉：今日推薦與我的規則共用，選了就只在該產業內套用規則；舊版 JSON 沒有產業資料就不顯示
function industryPicker() {
  if (!stocks.some(s => s.industry)) return '';
  const names = [...new Set(stocks.map(s => s.industry).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-TW'));
  return `<label class="industry-pick small muted">產業篩選
    <select onchange="setIndustry(this.value)" aria-label="依產業篩選推薦結果">
      <option value="">全部產業</option>${names.map(n => `<option value="${esc(n)}" ${n === industryFilter ? 'selected' : ''}>${esc(n)}</option>`).join('')}
    </select></label>`;
}
function setIndustry(name) {
  industryFilter = name;
  renderPicks();
  renderRules();
}

// 產業強弱：今日平均漲跌幅前 5／後 5 名；點產業名稱即套用該產業篩選
function industryCard() {
  if (industries.length < 2) return '';
  const row = i => `<li><button type="button" class="link-btn" onclick="setIndustry('${esc(i.name)}')">${esc(i.name)}</button>
    <span class="muted small">${i.count} 檔</span><span class="${trendClass(i.avg)}">${i.avg > 0 ? '+' : ''}${i.avg.toFixed(2)}%</span></li>`;
  const top = industries.slice(0, 5), rest = industries.slice(5);
  const bottom = rest.slice(-5).reverse();
  return `
    <article class="card" aria-label="產業強弱">
      <h2>產業強弱</h2>
      <div class="small muted">今日平均漲跌幅（家數 ≥ 3 的產業）</div>
      <div class="ind-cols">
        <ol class="ind-list" aria-label="最強產業">${top.map(row).join('')}</ol>
        ${bottom.length ? `<ol class="ind-list" aria-label="最弱產業">${bottom.map(row).join('')}</ol>` : ''}
      </div>
    </article>`;
}

function marketCard(m) {
  if (!m) return '';   // 舊版 JSON 沒有 market 欄位就不顯示
  const total = m.up + m.down + m.flat || 1;
  const pct = n => (n / total * 100).toFixed(1);
  const amount = m.amount >= 1e8 ? `${(m.amount / 1e8).toLocaleString('zh-TW', { maximumFractionDigits: 0 })} 億` : '—';
  const ratio = m.amount_ratio ? `（前 5 日均額的 ${m.amount_ratio} 倍）` : '';
  return `
    <article class="card market" aria-label="大盤漲跌家數概況">
      <h2>今日盤勢</h2>
      <div class="breadth" role="img" aria-label="上漲 ${m.up} 家、下跌 ${m.down} 家、平盤 ${m.flat} 家">
        <span class="b-up" style="width:${pct(m.up)}%"></span><span class="b-flat" style="width:${pct(m.flat)}%"></span><span class="b-down" style="width:${pct(m.down)}%"></span>
      </div>
      <div class="small market-nums">
        <span class="up">上漲 ${m.up}</span><span class="muted">平盤 ${m.flat}</span><span class="down">下跌 ${m.down}</span>
      </div>
      <div class="small muted">漲停約 ${m.limit_up} · 跌停約 ${m.limit_down}（以 ±9.5% 近似）</div>
      <div class="small muted">成交金額 ${amount}${ratio}</div>
    </article>`;
}

// 自選股今日摘要：依漲跌幅排序，標出命中的推薦／自訂規則；預設顯示前 10 檔
const WATCH_SUMMARY_LIMIT = 10;
let watchSummaryOpen = true, watchSummaryAll = false;

function watchSummary() {
  const items = groupedWatch().map(code => stockByCode.get(code)).filter(Boolean)
    .sort((a, b) => (!!targetStatus(b) - !!targetStatus(a)) || (b.change_pct ?? -Infinity) - (a.change_pct ?? -Infinity));
  if (!items.length) return '';   // 沒有自選股（或都已無資料）就不顯示
  const watched = new Set(groupedWatch());
  const tags = new Map();
  for (const r of [...PRESETS, ...rules]) {
    for (const s of applyRule(r)) {
      if (watched.has(s.code)) tags.set(s.code, [...(tags.get(s.code) ?? []), r.name]);
    }
  }
  const shown = watchSummaryAll ? items : items.slice(0, WATCH_SUMMARY_LIMIT);
  const li = s => {
    const hit = tags.get(s.code);
    const chg = s.change_pct == null ? '—' : `${s.change_pct > 0 ? '+' : ''}${fmt('change_pct', s.change_pct)}`;
    const pnl = holdingPnl(s, holdings[s.code]);
    return `<li class="watch-sum-row">
      <span><b>${esc(s.name)}</b> <span class="muted small">${esc(s.code)}</span></span>
      <span class="${trendClass(s.change_pct)}">${chg}</span>
      ${exdivInfo(s.code)?.soon ? exdivTag(s.code) : ''}${alertTag(s.code)}${targetTag(s)}
      ${pnl ? `<span class="small ${trendClass(pnl.pct)} watch-hit">損益 ${pnlText(pnl)}</span>` : ''}
      ${hit ? `<span class="small muted watch-hit">命中：${hit.map(esc).join('、')}</span>` : ''}</li>`;
  };
  const more = items.length > WATCH_SUMMARY_LIMIT
    ? `<button type="button" class="ghost" onclick="toggleWatchSummaryAll()">${watchSummaryAll ? '收合' : `顯示全部 ${items.length} 檔`}</button>` : '';
  return `
    <details class="card watch-sum" ${watchSummaryOpen ? 'open' : ''} ontoggle="watchSummaryOpen = this.open">
      <summary><h2>我的自選 · 今日</h2></summary>
      <ol class="list">${shown.map(li).join('')}</ol>${more}
    </details>`;
}

function toggleWatchSummaryAll() {
  watchSummaryAll = !watchSummaryAll;
  renderPicks();
}

function renderPicks() {
  document.getElementById('tab-picks').innerHTML = watchSummary() + marketCard(market) + industryCard() + industryPicker() + alertToggle() + leaderboardCard() + PRESETS.map((p, i) =>
    ruleCard(p, { actions: `<div class="actions"><button class="ghost" onclick="toggleBacktest('p', ${i}, this)" aria-expanded="false" aria-label="回測規則 ${esc(p.name)}">回測</button><button class="ghost" onclick="copyPreset(${i})">複製成我的規則</button></div>` })).join('');
}

function copyPreset(i) {
  const { desc, ...rule } = structuredClone(PRESETS[i]);
  rule.name += '（我的）';
  rules.push(rule);
  saveRules();
  renderRules();
  switchTab('rules');
}

// ── 分頁：自選 ────────────────────────────────────────────────────────────────
function renderWatch() {
  const el = document.getElementById('tab-watch');
  if (!watchlist.length) {
    el.innerHTML = '<p class="muted empty">還沒有自選股。到任何股票列按「☆」就能收藏。</p>';
    return;
  }
  if (activeGroup && activeGroup !== UNGROUPED && !groups.names.includes(activeGroup)) activeGroup = '';
  const sigCount = groupedWatch().filter(c => { const x = stockByCode.get(c); return x && signalList(x).length; }).length;
  if (!sigCount) watchSignalOnly = false;
  const sigBar = sigCount ? `<button type="button" class="ghost${watchSignalOnly ? ' active' : ''}" aria-pressed="${watchSignalOnly}" onclick="toggleSignalOnly()">今日 ${sigCount} 檔有訊號${watchSignalOnly ? '（只看有訊號・點此看全部）' : '（點此只看有訊號）'}</button>` : '';
  const rows = groupedWatch().filter(code => {
    if (!watchSignalOnly) return true;
    const x = stockByCode.get(code);
    return x && signalList(x).length;
  }).map(code => {
    const s = stockByCode.get(code);
    return s ? stockRow(s, 'signals') + groupPicker(code) + holdingForm(s) : `
      <li class="stock gone">
        <div class="stock-main">
          <div class="stock-name"><b>${esc(code)}</b> <span class="muted">已無資料</span></div>
          <button type="button" class="ghost danger" onclick="toggleWatch('${esc(code)}')" aria-label="從自選移除 ${esc(code)}">移除</button>
        </div>
      </li>`;
  }).join('');
  el.innerHTML = groupTabs() + sigBar + portfolioTotal() + (rows ? `<ol class="list">${rows}</ol>` : '<p class="muted empty">這個分組還沒有股票。</p>');
}

let watchSignalOnly = false;
function toggleSignalOnly() { watchSignalOnly = !watchSignalOnly; renderWatch(); }

// ── 自選分組 ──────────────────────────────────────────────────────────────────
function groupTabs() {
  const tab = (key, label) => `<button type="button" class="ghost${activeGroup === key ? ' active' : ''}" aria-pressed="${activeGroup === key}" onclick="setGroup(this.dataset.g)" data-g="${esc(key)}">${esc(label)}</button>`;
  const names = groups.names.map(n => tab(n, n)).join('');
  const manage = `<button type="button" class="ghost" onclick="addGroup()"${groups.names.length >= GROUP_MAX ? ' disabled' : ''}>＋分組</button>`
    + (groups.names.includes(activeGroup) ? `<button type="button" class="ghost" onclick="renameGroup()">改名</button><button type="button" class="ghost danger" onclick="deleteGroup()">刪除</button>` : '');
  return `<div class="group-tabs">${tab('', '全部')}${groups.names.length ? tab(UNGROUPED, '未分組') : ''}${names}${manage}</div>`;
}
function groupPicker(code) {
  if (!groups.names.length) return '';
  const cur = groups.map[code] ?? '';
  const opts = ['', ...groups.names].map(n => `<option value="${esc(n)}"${n === cur ? ' selected' : ''}>${n ? esc(n) : '未分組'}</option>`).join('');
  return `<label class="small muted group-pick">分組 <select data-code="${esc(code)}" onchange="setStockGroup(this.dataset.code, this.value)">${opts}</select></label>`;
}
function setGroup(g) { activeGroup = g; renderWatch(); renderPicks(); }
function askGroupName(msg, init = '') {
  const n = (prompt(msg, init) ?? '').trim().slice(0, GROUP_NAME_MAX);
  if (!n) return null;
  if (groups.names.includes(n)) { alert('已有同名的分組。'); return null; }
  return n;
}
function addGroup() {
  if (groups.names.length >= GROUP_MAX) { alert(`最多 ${GROUP_MAX} 個分組。`); return; }
  const n = askGroupName(`新分組名稱（最多 ${GROUP_NAME_MAX} 字）：`);
  if (!n) return;
  groups.names.push(n);
  saveGroups();
  setGroup(n);
}
function renameGroup() {
  const old = activeGroup, n = askGroupName('分組新名稱：', old);
  if (!n) return;
  groups.names[groups.names.indexOf(old)] = n;
  for (const c of Object.keys(groups.map)) if (groups.map[c] === old) groups.map[c] = n;
  saveGroups();
  setGroup(n);
}
function deleteGroup() {
  const old = activeGroup;
  if (!confirm(`刪除分組「${old}」？裡面的股票會回到「未分組」，不會從自選移除。`)) return;
  groups.names = groups.names.filter(n => n !== old);
  for (const c of Object.keys(groups.map)) if (groups.map[c] === old) delete groups.map[c];
  saveGroups();
  setGroup('');
}
function setStockGroup(code, name) {
  if (name) groups.map[code] = name; else delete groups.map[code];
  saveGroups();
  renderWatch();
  renderPicks();
}

// 自選頁頂端：有填成本（均價與股數）的持股總損益
function portfolioTotal() {
  let cost = 0, amount = 0;
  for (const code of watchlist) {
    const s = stockByCode.get(code);
    const p = s && holdingPnl(s, holdings[code]);
    if (p && p.amount != null) { cost += p.cost; amount += p.amount; }
  }
  if (!cost) return '';
  return `<div class="card portfolio"><b>持股總損益</b>
    <span class="${trendClass(amount)}">${pnlText({ amount, pct: amount / cost * 100 })}</span>
    <div class="small muted">成本 ${Math.round(cost).toLocaleString()} 元・概估，未含手續費與證交稅</div></div>`;
}

// 每檔自選下方的成本表單（可收合）；有填時顯示未實現損益
function holdingForm(s) {
  const h = holdings[s.code] ?? {};
  const tg = targets[s.code] ?? {};
  const pnl = holdingPnl(s, h);
  return `<li class="holding-row"><details ${h.cost || h.shares || targets[s.code] || notes[s.code] ? 'open' : ''}>
    <summary class="small">${pnl ? `<span class="${trendClass(pnl.pct)}">損益 ${pnlText(pnl)}</span>` : '填入成本與目標價'}${targetTag(s)}${notes[s.code] ? `<div class="note-line">📝 ${esc(notes[s.code])}</div>` : ''}</summary>
    <form class="holding-form" onsubmit="saveHolding(event, '${esc(s.code)}')">
      <label class="small">均價 <input name="cost" type="number" inputmode="decimal" min="0" step="any" value="${h.cost ?? ''}"></label>
      <label class="small">股數 <input name="shares" type="number" inputmode="numeric" min="0" step="1" value="${h.shares ?? ''}"></label>
      <label class="small">目標價 <input name="target" type="number" inputmode="decimal" min="0" step="any" value="${tg.target ?? ''}"></label>
      <label class="small">停損價 <input name="stop" type="number" inputmode="decimal" min="0" step="any" value="${tg.stop ?? ''}"></label>
      <label class="small note-field">備註 <input name="note" type="text" maxlength="${NOTE_MAX}" placeholder="例如：買進理由、觀察重點" value="${esc(notes[s.code] ?? '')}"></label>
      <button type="submit" class="ghost">儲存</button>
    </form>
    <div class="small muted">損益為概估，未含手續費與證交稅；目標價／停損價只在開啟 App 時以最新收盤價比對，不會主動通知；資料只存在這支手機的瀏覽器。</div>
  </details></li>`;
}

function saveHolding(e, code) {
  e.preventDefault();
  const f = e.target;
  const next = cleanHoldings({ [code]: { cost: f.cost.value, shares: f.shares.value } });
  if (next[code]) holdings[code] = next[code]; else delete holdings[code];
  saveHoldings();
  const nt = cleanTargets({ [code]: { target: f.target.value, stop: f.stop.value } });
  if (nt[code]) targets[code] = nt[code]; else delete targets[code];
  saveTargets();
  const nn = cleanNotes({ [code]: f.note.value });
  if (nn[code]) notes[code] = nn[code]; else delete notes[code];
  saveNotes();
  renderWatch();
  renderPicks();
}

// ── 分頁：我的規則 ────────────────────────────────────────────────────────────
function renderRules() {
  const el = document.getElementById('tab-rules');
  const toolbar = `
    <div class="toolbar">
      <button class="primary" onclick="openEditor()">＋ 新增規則</button>
      <button class="ghost" onclick="exportRules()">匯出</button>
      <button class="ghost" onclick="importRules()">匯入</button>
    </div>`;
  el.innerHTML = toolbar + industryPicker() + alertToggle() + (rules.length
    ? rules.map((r, i) => ruleCard(r, { actions: `
        <div class="actions">
          <button class="ghost" onclick="toggleBacktest('r', ${i}, this)" aria-expanded="false" aria-label="回測規則 ${esc(r.name)}">回測</button>
          <button class="ghost" onclick="shareRule(${i})" aria-label="分享規則 ${esc(r.name)}">分享連結</button>
          <button class="ghost" onclick="openEditor(${i})" aria-label="編輯規則 ${esc(r.name)}">編輯</button>
          <button class="ghost danger" onclick="deleteRule(${i})" aria-label="刪除規則 ${esc(r.name)}">刪除</button>
        </div>` })).join('')
    : '<p class="muted empty">還沒有自訂規則。按「新增規則」，或到「今日推薦」把現成的規則複製過來再修改。</p>');
}

function deleteRule(i) {
  if (!confirm(`刪除「${rules[i].name}」？`)) return;
  rules.splice(i, 1);
  saveRules();
  renderRules();
}

function exportRules() {
  if (!rules.length && !watchlist.length) {
    alert('目前沒有規則或自選股可以匯出。');
    return;
  }
  const text = JSON.stringify({ rules, watchlist, holdings, targets, notes, groups });
  navigator.clipboard?.writeText(text).then(
    () => alert('規則與自選股已複製，可以貼到記事本保存，或在另一支手機「匯入」。'),
    () => prompt('複製下面這段文字保存：', text));
}

function importRules() {
  const text = prompt('貼上之前匯出的內容：');
  if (!text) return;
  const incoming = parseBackup(text, new Set(stocks.map(x => x.code)));
  if (!incoming) {
    alert('格式不正確，請貼上從「匯出」複製的文字。');
    return;
  }
  const newWatch = incoming.watchlist.filter(c => !watchlist.includes(c));
  rules.push(...incoming.rules);
  watchlist.push(...newWatch);
  for (const [c, h] of Object.entries(incoming.holdings)) if (!holdings[c]) holdings[c] = h;
  saveRules();
  saveWatch();
  for (const [c, v] of Object.entries(incoming.targets)) if (!targets[c]) targets[c] = v;
  for (const [c, v] of Object.entries(incoming.notes)) if (!notes[c]) notes[c] = v;
  for (const n of incoming.groups.names) if (!groups.names.includes(n) && groups.names.length < GROUP_MAX) groups.names.push(n);
  for (const [c, n] of Object.entries(incoming.groups.map)) if (!groups.map[c] && groups.names.includes(n)) groups.map[c] = n;
  saveGroups();
  saveHoldings();
  saveTargets();
  saveNotes();
  renderRules();
  renderWatch();
  renderPicks();
  renderAll();
  alert(`匯入完成：${incoming.rules.length} 條規則、${newWatch.length} 檔新自選股。`);
}

// ── 規則分享連結 ──────────────────────────────────────────────────────────────
// 單一規則 → JSON → UTF-8 → base64url，放在網址 #rule= 後面；匯入時一律經 parseBackup 白名單驗證
const SHARE_MAX_LEN = 1800;
function encodeRule(rule) {
  const { name, conditions, sort, limit } = rule;
  const bytes = new TextEncoder().encode(JSON.stringify({ name, conditions, sort, limit }));
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function decodeRule(token) {
  try {
    const b64 = token.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - b64.length % 4) % 4));
    const text = new TextDecoder().decode(Uint8Array.from(bin, ch => ch.charCodeAt(0)));
    const parsed = parseBackup(JSON.stringify({ rules: [JSON.parse(text)] }), new Set());
    const rule = parsed?.rules.length === 1 ? parsed.rules[0] : null;
    // FIELDS 是一般物件，需排除 __proto__ 之類繼承來的鍵
    const own = f => Object.hasOwn(FIELDS, f);
    return rule && own(rule.sort.field) && rule.conditions.every(c => own(c.field)) ? rule : null;
  } catch { return null; }
}

function shareRule(i) {
  const token = encodeRule(rules[i]);
  if (token.length > SHARE_MAX_LEN) {
    alert('這條規則條件太多，連結會過長，請改用上方「匯出」。');
    return;
  }
  const url = `${location.origin}${location.pathname}#rule=${token}`;
  if (navigator.share) {
    navigator.share({ title: `選股規則：${rules[i].name}`, url }).catch(() => {});
  } else if (navigator.clipboard) {
    navigator.clipboard.writeText(url).then(() => alert('分享連結已複製。'), () => prompt('複製下面的連結：', url));
  } else {
    prompt('複製下面的連結：', url);
  }
}

function importSharedRule() {
  const m = location.hash.match(/^#rule=([A-Za-z0-9_-]+)$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  const rule = decodeRule(m[1]);
  if (!rule) { alert('分享連結格式不正確，無法匯入。'); return; }
  const cond = rule.conditions.map(c => FIELDS[c.field].bool
    ? `${FIELDS[c.field].label}：${c.value ? '是' : '否'}`
    : `${FIELDS[c.field].label} ${c.op === '<=' ? '≤' : '≥'} ${c.value}`).join('\n');
  const sortTxt = `${FIELDS[rule.sort.field].label} ${rule.sort.dir === 'asc' ? '由小到大' : '由大到小'}，前 ${rule.limit} 名`;
  if (!confirm(`加入朋友分享的規則「${rule.name}」？\n\n${cond}\n排序：${sortTxt}`)) return;
  rules.push(rule);
  saveRules();
  renderRules();
  renderAll();
  switchTab('rules');
}

// ── 規則編輯器 ────────────────────────────────────────────────────────────────
const fieldOptions = (selected, filter = () => true) => Object.entries(FIELDS).filter(([k, f]) => filter(f))
  .map(([k, f]) => `<option value="${k}" ${k === selected ? 'selected' : ''}>${esc(f.label)}</option>`).join('');

function conditionRow(c = { field: 'yield', op: '>=', value: 5 }) {
  const isBool = FIELDS[c.field].bool;
  return `
    <div class="cond">
      <select class="c-field" aria-label="條件欄位">${fieldOptions(c.field)}</select>
      ${isBool
        ? `<select class="c-bool" aria-label="是否符合"><option value="true" ${c.value ? 'selected' : ''}>是</option><option value="false" ${!c.value ? 'selected' : ''}>否</option></select>`
        : `<select class="c-op" aria-label="比較方式"><option value=">=" ${c.op === '>=' ? 'selected' : ''}>≥</option><option value="<=" ${c.op === '<=' ? 'selected' : ''}>≤</option></select>
           <input class="c-value" aria-label="條件數值" type="number" step="any" inputmode="decimal" value="${c.value}">`}
      <button type="button" class="ghost danger" aria-label="刪除此條件" title="刪除此條件" onclick="this.parentElement.remove()">✕</button>
    </div>`;
}

function openEditor(index) {
  const rule = index === undefined
    ? { name: '', conditions: [{ field: 'yield', op: '>=', value: 5 }], sort: { field: 'yield', dir: 'desc' }, limit: 10 }
    : rules[index];
  const dlg = document.getElementById('editor');
  dlg.innerHTML = `
    <form method="dialog">
      <h2>${index === undefined ? '新增規則' : '編輯規則'}</h2>
      <label>名稱<input id="e-name" required value="${esc(rule.name)}" placeholder="例如：便宜的高殖利率股"></label>
      <div class="label">條件（全部都要符合）</div>
      <div id="e-conds">${rule.conditions.map(conditionRow).join('')}</div>
      <button type="button" class="ghost" onclick="document.getElementById('e-conds').insertAdjacentHTML('beforeend', conditionRow())">＋ 加一個條件</button>
      <div class="label">排名方式</div>
      <div class="cond">
        <select id="e-sort" aria-label="排名依據">${fieldOptions(rule.sort.field, f => !f.bool)}</select>
        <select id="e-dir" aria-label="排序方向">
          <option value="desc" ${rule.sort.dir === 'desc' ? 'selected' : ''}>由高到低</option>
          <option value="asc" ${rule.sort.dir === 'asc' ? 'selected' : ''}>由低到高</option>
        </select>
        <label class="inline">前<input id="e-limit" aria-label="顯示名次數量" type="number" min="1" max="100" value="${rule.limit}">名</label>
      </div>
      <div class="toolbar end">
        <button value="cancel" formnovalidate class="ghost">取消</button>
        <button value="save" class="primary">儲存</button>
      </div>
    </form>`;

  // 換欄位時，數值欄位 ↔ 是/否欄位 的輸入框要跟著換
  dlg.querySelector('#e-conds').addEventListener('change', e => {
    if (!e.target.classList.contains('c-field')) return;
    const row = e.target.closest('.cond');
    const field = e.target.value;
    row.outerHTML = conditionRow(FIELDS[field].bool ? { field, op: 'is', value: true } : { field, op: '>=', value: 0 });
  });

  dlg.onclose = () => {
    if (dlg.returnValue !== 'save') return;
    const conditions = [...dlg.querySelectorAll('#e-conds .cond')].map(row => {
      const field = row.querySelector('.c-field').value;
      return FIELDS[field].bool
        ? { field, op: 'is', value: row.querySelector('.c-bool').value === 'true' }
        : { field, op: row.querySelector('.c-op').value, value: parseFloat(row.querySelector('.c-value').value) || 0 };
    });
    const saved = {
      name: dlg.querySelector('#e-name').value.trim() || '未命名規則',
      conditions,
      sort: { field: dlg.querySelector('#e-sort').value, dir: dlg.querySelector('#e-dir').value },
      limit: Math.max(1, Math.min(100, parseInt(dlg.querySelector('#e-limit').value) || 10)),
    };
    if (index === undefined) rules.push(saved); else rules[index] = saved;
    saveRules();
    renderRules();
  };
  dlg.showModal();
}

// ── 分頁：全部股票 ────────────────────────────────────────────────────────────
function renderAll() {
  const el = document.getElementById('tab-all');
  el.innerHTML = `
    <input id="search" type="search" aria-label="搜尋股票代號或名稱" placeholder="輸入代號或名稱，例如 2330 或 台積電">
    <ol id="search-results" class="list"></ol>`;
  const input = el.querySelector('#search');
  const show = () => {
    const q = input.value.trim();
    const all = q ? stocks.filter(s => s.code.includes(q) || s.name.includes(q)) : [];
    const hits = all.slice(0, 50);
    const more = all.length > hits.length ? `<p class="muted empty">共 ${all.length} 筆，僅顯示前 ${hits.length} 筆，請輸入更完整的關鍵字</p>` : '';
    el.querySelector('#search-results').innerHTML = hits.map(s => stockRow(s)).join('') + more
      || (q ? `<p class="muted empty">找不到「${esc(q)}」</p>` : `<p class="muted empty">共 ${stocks.length} 支上市櫃股票</p>`);
  };
  input.addEventListener('input', show);
  show();
}

// ── 分頁切換 ──────────────────────────────────────────────────────────────────
function switchTab(tab) {
  document.querySelectorAll('main > section').forEach(s => s.hidden = s.id !== `tab-${tab}`);
  document.querySelectorAll('.tabbar button').forEach(b => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
}
document.querySelectorAll('.tabbar button').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));

// ── 資料過舊警示 ──────────────────────────────────────────────────────────────
// 回傳「資料日期到今天（台灣時間）之間，扣除週末的天數」；今天不晚於資料日期則為 0。
function staleDays(dataDateStr, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataDateStr || '');
  if (!m) return 0;
  const tw = new Date(now.getTime() + 8 * 3600000);   // 台灣時間（UTC+8）
  const today = Date.UTC(tw.getUTCFullYear(), tw.getUTCMonth(), tw.getUTCDate());
  let d = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  let n = 0;
  while (d < today) {
    d += 86400000;
    const wd = new Date(d).getUTCDay();
    if (wd !== 0 && wd !== 6) n++;
  }
  return n;
}
function showStaleBanner(dateStr) {
  const n = staleDays(dateStr);
  const el = document.getElementById('stale-banner');
  if (n <= 3) { el.hidden = true; return; }
  el.textContent = `資料停在 ${dateStr.slice(5).replace('-', '/')}，已 ${n} 個交易日未更新，推薦結果可能不是最新`;
  el.hidden = false;
}

// ── 啟動 ──────────────────────────────────────────────────────────────────────
async function init() {
  try {
    const resp = await fetch('stocks-latest.json', { cache: 'no-cache' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    const offline = resp.headers.get('x-sw-cache') === '1';
    market = data.market ?? null;
    dataDate = data.date;
    exdiv = data.exdiv ?? {};
    alerts = data.alerts ?? {};
    industries = data.industries ?? [];
    inst = data.inst ?? {};
    instDates = data.inst_dates ?? [];
    stocks = data.rows.map(r => Object.fromEntries(data.columns.map((c, i) => [c, r[i]])));
    stockByCode = new Map(stocks.map(s => [s.code, s]));
    peerStats = null;
    document.getElementById('data-date').textContent =
      `${offline ? `離線資料（${data.date}）` : `${data.date} 收盤資料`} · ${stocks.length} 支${data.has_valuation ? '' : ' · 本益比等估值尚未公布'}`;
  } catch {
    document.getElementById('data-date').textContent = '資料載入失敗，請稍後再試';
    document.getElementById('tab-picks').innerHTML =
      '<p class="muted empty">目前無法取得資料，請檢查網路後<button class="ghost" onclick="location.reload()">重試</button></p>';
    return;
  }
  showStaleBanner(dataDate);
  renderPicks();
  renderWatch();
  renderRules();
  renderAll();
  importSharedRule();
}
init();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
