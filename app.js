{
const { P, fmt, num, normNo, payTimeOf, build, z } = M;
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KIND = { order: '訂購', pay: '支付', recv: '收貨', other: '其他' };
const MODELS = ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
const st = { shots: new Map(), filter: 'all', queue: [], view: null, urls: new Map() };

/* ---------- settings ---------- */
const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} }
};
const cfg = {
  get key() { return store.get('pdd.geminiKey', ''); },
  get model() { return store.get('pdd.geminiModel', MODELS[0]); }
};

/* ---------- small helpers ---------- */
const m2 = n => n == null ? '—' : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let tt;
const toast = t => { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => e.classList.remove('on'), 3000); };
const today = () => { const d = new Date(); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}`; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const urlOf = s => {
  if (!s?.blob) return '';
  if (!st.urls.has(s.id)) st.urls.set(s.id, URL.createObjectURL(s.blob));
  return st.urls.get(s.id);
};
const errMsg = e => e?.message || String(e || '未知錯誤');

/* ---------- IndexedDB ---------- */
const idb = (() => {
  let p;
  const open = () => p || (p = new Promise((ok, no) => {
    const r = indexedDB.open('pdd-orders', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('shots', { keyPath: 'id' });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  }));
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((ok, no) => {
      const t = db.transaction('shots', mode);
      const req = fn(t.objectStore('shots'));
      t.oncomplete = () => ok(req?.result);
      t.onerror = () => no(t.error);
      t.onabort = () => no(t.error);
    });
  };
  return {
    all: () => tx('readonly', s => s.getAll()),
    put: v => tx('readwrite', s => s.put(v)),
    del: id => tx('readwrite', s => s.delete(id)),
    clear: () => tx('readwrite', s => s.clear())
  };
})();
async function save(shot) { st.shots.set(shot.id, shot); render(); await idb.put(shot); }
async function patch(id, ch) { const s = st.shots.get(id); if (!s) return; await save({ ...s, ...ch }); }
async function remove(id) {
  st.shots.delete(id);
  if (st.urls.has(id)) { URL.revokeObjectURL(st.urls.get(id)); st.urls.delete(id); }
  render(); await idb.del(id);
}

/* ---------- highlight boxes ---------- */
// Gemini box_2d = [ymin, xmin, ymax, xmax]，0–1000
const BOXSTYLE = {
  orderNo: { fill: 'rgba(255,212,0,.40)', stroke: '#e0a800', label: '訂單號' },
  cny: { fill: 'rgba(255,45,85,.16)', stroke: '#ff2d55', label: '金額' },
  hkd: { fill: 'rgba(255,45,85,.16)', stroke: '#ff2d55', label: '金額' },
  date: { fill: 'rgba(22,119,255,.18)', stroke: '#1677ff', label: '日期' }
};
const hasDate = s => s.kind === 'order' || s.kind === 'pay'; // 只有訂購圖同支付圖要標日期
const boxLabel = (s, k) => k !== 'date' ? BOXSTYLE[k].label : s.kind === 'order' ? '下單時間' : s.f?.payTime ? '交易時間' : '時鐘';
function okBox(b) {
  if (!Array.isArray(b) || b.length !== 4) return null;
  const v = b.map(Number);
  if (v.some(n => !Number.isFinite(n))) return null;
  let [y0, x0, y1, x1] = v.map(n => Math.max(0, Math.min(1000, n)));
  if (y1 < y0) [y0, y1] = [y1, y0];
  if (x1 < x0) [x0, x1] = [x1, x0];
  return y1 - y0 < 2 || x1 - x0 < 2 ? null : [y0, x0, y1, x1];
}
function boxesOf(s) {
  const out = [];
  for (const k of Object.keys(BOXSTYLE)) { if (k === 'date' && !hasDate(s)) continue; const b = okBox(s?.boxes?.[k]); if (b) out.push([k, b]); }
  return out;
}
function overlay(s) {
  const pad = 6;
  return `<svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">${boxesOf(s).map(([k, [y0, x0, y1, x1]]) => {
    const c = BOXSTYLE[k];
    return `<rect x="${x0 - pad}" y="${y0 - pad}" width="${x1 - x0 + pad * 2}" height="${y1 - y0 + pad * 2}" rx="6" fill="${c.fill}" stroke="${c.stroke}" stroke-width="2.5" vector-effect="non-scaling-stroke"/>`;
  }).join('')}</svg>`;
}
const fig = s => s?.blob ? `<div class="fig"><img src="${esc(urlOf(s))}" alt="" loading="lazy">${overlay(s)}</div>` : '';
async function annotated(s) {
  const bmp = await createImageBitmap(s.blob);
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d');
  g.drawImage(bmp, 0, 0);
  const lw = Math.max(3, Math.round(c.width / 220)), fs = Math.max(16, Math.round(c.width / 32));
  for (const [k, [y0, x0, y1, x1]] of boxesOf(s)) {
    const st2 = BOXSTYLE[k], pad = lw * 2;
    const x = x0 / 1000 * c.width - pad, y = y0 / 1000 * c.height - pad;
    const w = (x1 - x0) / 1000 * c.width + pad * 2, h = (y1 - y0) / 1000 * c.height + pad * 2;
    g.fillStyle = st2.fill; g.fillRect(x, y, w, h);
    g.strokeStyle = st2.stroke; g.lineWidth = lw; g.strokeRect(x, y, w, h);
    g.font = `600 ${fs}px sans-serif`;
    const label = boxLabel(s, k), tw = g.measureText(label).width + fs * 0.6;
    let tx = x, ty = Math.max(0, y - fs * 1.35);
    if (k === 'date') { // 日期標籤放喺框旁邊，唔好遮住上一行字
      tx = x + w + tw <= c.width ? x + w : Math.max(0, x - tw);
      ty = Math.max(0, y + (h - fs * 1.3) / 2);
    }
    g.fillStyle = st2.stroke; g.fillRect(tx, ty, tw, fs * 1.3);
    g.fillStyle = '#fff'; g.fillText(label, tx + fs * 0.3, ty + fs * 1.0);
  }
  bmp.close?.();
  return new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('轉換失敗')), 'image/jpeg', 0.9));
}

/* ---------- Gemini ---------- */
const PROMPT = `你會收到一張手機截圖，來自拼多多 (PDD) app 或 AlipayHK。判斷類型、抽取資料，並標出重要數值喺圖上嘅位置。只回覆一個 JSON 物件。

kind 類型：
- "order"：拼多多訂單詳情頁（有「訂單號」「實付」「下單時間」）
- "pay"：AlipayHK / 支付寶付款結果或交易詳情（有 HKD 金額、CNY 金額、付款方式）
- "recv"：拼多多物流或取件頁（有「訂單編號」、取件碼、已簽收／待取件、物流單號）
- "other"：其他

欄位（截圖上睇唔到就填 null，絕對唔好估）：
{
 "kind": "order" | "pay" | "recv" | "other",
 "orderNo": "訂單號或訂單編號，原樣保留連字號，例如 261201-012345678900634。拼多多訂單號格式係 6 位數字、連字號、15 位數字；請逐個數字核對，特別留意連續相同嘅數字（例如 66、88）唔好漏",
 "orderTime": "下單時間 YYYY-MM-DD HH:mm:ss",
 "status": "頁面頂部狀態文字，例如 拼团中、待发货",
 "shop": "店舖名",
 "product": "商品名稱（完整）",
 "spec": "規格",
 "qty": 數量（整數）,
 "unitPrice": 單價（數字）,
 "cny": 人民幣金額（數字）。order 用「實付」；pay 用 CNY 金額,
 "hkd": 港幣金額（數字，只限 pay）,
 "rate": 匯率，1 CNY 等於幾多 HKD（數字）,
 "payMethod": "付款方式，例如 某銀行信用卡 ****1234",
 "payTime": "交易成功時間 YYYY-MM-DD HH:mm:ss。注意 AlipayHK 日期係 日/月/年，01/12/26 即 2026-12-01",
 "txnNo": "交易號碼",
 "merchantNo": "商戶單號",
 "clock": "截圖最頂狀態列顯示嘅時鐘，例如 9:27",
 "recvStatus": "物流頁頂部狀態，例如 已簽收、待取件",
 "received": true 或 false（已簽收、已取出、已收貨為 true；待取件、運輸中為 false；非物流頁填 null）,
 "pickupCode": "取件碼",
 "courier": "快遞公司",
 "trackingNo": "物流單號",
 "eventTime": "物流最新一條記錄嘅時間 YYYY-MM-DD HH:mm:ss",
 "boxes": {
   "orderNo": [ymin, xmin, ymax, xmax] 訂單號數字本身嘅位置（唔包「訂單號」標籤）,
   "cny": [ymin, xmin, ymax, xmax] 人民幣金額數字嘅位置（order 係「實付」金額；pay 係 CNY 金額）,
   "hkd": [ymin, xmin, ymax, xmax] 港幣金額數字嘅位置（只限 pay）,
   "date": [ymin, xmin, ymax, xmax] 相關日期時間嘅位置：order 係「下單時間」嘅日期時間值；pay 係「交易成功時間」嘅日期時間值，如果 pay 頁面冇交易時間，就框截圖最頂狀態列嘅時鐘；recv 同 other 填 null
 }
}
boxes 座標用 box_2d 格式 [ymin, xmin, ymax, xmax]，按整張圖片正規化到 0–1000，框要貼住數值文字；如果同一數值喺圖上出現多次，揀最大最顯眼嗰個；睇唔到就填 null。
所有號碼（orderNo、txnNo、trackingNo、merchantNo）都用字串。`;

const toB64 = blob => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1]);
  r.onerror = () => no(r.error);
  r.readAsDataURL(blob);
});
function parseJSON(t) {
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  throw new Error('Gemini 回覆唔係 JSON，可以重試');
}
async function gemini(blob, onWait) {
  const key = cfg.key;
  if (!key) throw Object.assign(new Error('未設定 Gemini API key'), { code: 'nokey' });
  const body = JSON.stringify({
    contents: [{ role: 'user', parts: [{ inline_data: { mime_type: 'image/jpeg', data: await toB64(blob) } }, { text: PROMPT }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0 }
  });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`;
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body });
    } catch { throw new Error('連唔到 Gemini（檢查網絡）'); }
    const j = await r.json().catch(() => ({}));
    if ((r.status === 429 || r.status === 503) && attempt < 3) {
      const wait = 15000 * (attempt + 1);
      onWait?.(Math.round(wait / 1000));
      await sleep(wait);
      continue;
    }
    if (!r.ok) {
      const m = j.error?.message || 'HTTP ' + r.status;
      if (r.status === 400 && /api key/i.test(m)) throw Object.assign(new Error('API key 無效，請到「設定」更改'), { code: 'nokey' });
      if (r.status === 404) throw new Error(`搵唔到模型 ${cfg.model}，請到「設定」揀第二個`);
      if (r.status === 429) throw new Error('Gemini 用量已滿，請稍後再試');
      throw new Error(m);
    }
    const parts = j.candidates?.[0]?.content?.parts || [];
    const text = parts.filter(p => p.text && !p.thought).map(p => p.text).join('');
    if (!text) throw new Error(j.promptFeedback?.blockReason ? 'Gemini 拒絕咗：' + j.promptFeedback.blockReason : 'Gemini 冇回覆內容');
    return parseJSON(text);
  }
}
function clean(f) {
  const o = {};
  for (const k of ['orderNo', 'orderTime', 'status', 'shop', 'product', 'spec', 'payMethod', 'payTime', 'txnNo', 'merchantNo', 'clock', 'recvStatus', 'pickupCode', 'courier', 'trackingNo', 'eventTime'])
    if (f?.[k] != null && f[k] !== '') o[k] = String(f[k]).slice(0, 300);
  for (const k of ['qty', 'unitPrice', 'cny', 'hkd', 'rate']) { const n = num(f?.[k]); if (n != null) o[k] = n; }
  if (typeof f?.received === 'boolean') o.received = f.received;
  if (o.orderNo) o.orderNo = normNo(o.orderNo);
  return o;
}
function cleanBoxes(b) {
  const o = {};
  for (const k of Object.keys(BOXSTYLE)) { const v = okBox(b?.[k]); if (v) o[k] = v; }
  return o;
}
const kindOf = k => ['order', 'pay', 'recv'].includes(k) ? k : 'other';

/* ---------- upload queue ---------- */
async function hash(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}
function fileTime(buf) {
  const head = new TextDecoder('latin1').decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 131072)));
  const m = /(20\d\d)[:\-](\d\d)[:\-](\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(head);
  if (m) { const t = new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime(); if (Number.isFinite(t)) return t; }
  return null; // 檔案修改時間唔可靠（複製或轉存後會變），唔用
}
async function shrink(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('開唔到呢張圖（請用 JPG 或 PNG）'); }
  const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('壓縮失敗')), 'image/jpeg', 0.88));
}
// 呢張截圖而家喺邊：屬於邊張訂單，定係未配對／要處理
function whereIs(id) {
  const v = st.view || build(st.shots.values());
  for (const o of v.list)
    if (o.order?.id === id || o.pays.some(p => p.id === id) || o.recvs.some(r => r.id === id)) return '訂單 ' + o.no;
  if (v.loosePay.some(p => p.id === id)) return '未配對嘅支付';
  return '要處理嘅截圖';
}
function locate(id) {
  let el = document.querySelector(`[data-open="${CSS.escape(id)}"]`);
  if (!el && st.filter !== 'all') { st.filter = 'all'; render(); el = document.querySelector(`[data-open="${CSS.escape(id)}"]`); }
  const box = el?.closest('.card,.lrow');
  if (box) {
    box.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash');
  }
  openShot(id);
}
function renderQ() {
  const all = st.queue;
  $('#queue').innerHTML = all.map(q => `<div class="q ${q.err ? 'err' : q.done ? 'done' : ''}"><span class="n">${esc(q.name)}</span><span class="s">${esc(q.state)}</span>${q.err ? `<button data-retry="${q.id}">重試</button>` : ''}${q.dupId && st.shots.has(q.dupId) ? `<button data-locate="${esc(q.dupId)}">睇吓</button>` : ''}</div>`).join('') +
    (all.length && all.every(q => q.done || q.err) ? `<div class="q"><span class="n">處理完成</span><button data-clearq>收起</button></div>` : '');
}
let running = 0;
function pump() {
  while (running < 2) {
    const q = st.queue.find(x => x.state === '等候中');
    if (!q) break;
    running++;
    proc(q).finally(() => { running--; renderQ(); pump(); });
  }
}
async function proc(q) {
  try {
    q.state = '讀取中'; renderQ();
    const buf = await q.file.arrayBuffer();
    const id = 's' + await hash(buf);
    if (st.shots.has(id)) { const s = st.shots.get(id); q.dupId = id; q.state = `已經有呢張：${whereIs(id)} 嘅${KIND[s.kind] || '其他'}截圖`; q.done = 1; return; }
    const ft = fileTime(buf);
    const blob = await shrink(q.file);
    q.state = 'Gemini 辨認中…'; renderQ();
    const r = await gemini(blob, s => { q.state = `Gemini 繁忙，${s} 秒後重試…`; renderQ(); });
    const kind = kindOf(r.kind);
    await save({ id, kind, f: clean(r), boxes: cleanBoxes(r.boxes), blob, name: q.file.name.slice(0, 120), fileTime: ft, added: Date.now(), link: null });
    q.state = '已加入：' + KIND[kind]; q.done = 1;
  } catch (e) {
    q.state = '失敗：' + errMsg(e); q.err = 1;
    if (e?.code === 'nokey') openSettings();
  }
}
function addFiles(files) {
  const list = [...files].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|heic)$/i.test(f.name));
  if (!list.length) return;
  if (!cfg.key) { st.pending = list; openSettings(); return; }
  if (st.queue.length && st.queue.every(q => q.done || q.err)) st.queue = st.queue.filter(q => q.err);
  for (const f of list) st.queue.push({ id: 'q' + Math.random().toString(36).slice(2), name: f.name || '貼上嘅圖片', file: f, state: '等候中' });
  renderQ(); pump();
}

/* ---------- 舊截圖補標日期 ---------- */
// 只補日期座標，唔會改已經讀到或者手動改過嘅資料
const needDate = () => [...st.shots.values()].filter(s => hasDate(s) && s.blob && !s.boxes?.date && !s.dateTried);
let filling = null;
function renderFill() {
  const n = needDate().length;
  $('#backfill').innerHTML = filling
    ? `<span>補標日期中 ${filling.done}/${filling.total}…</span>`
    : n ? `<span>有 ${n} 張舊截圖未標示日期（會用 Gemini 讀 ${n} 次，唔會改動已有資料）</span><button data-fill>補標日期</button>` : '';
}
async function fillDates() {
  if (filling) return;
  if (!cfg.key) { openSettings(); return; }
  const list = needDate();
  filling = { done: 0, total: list.length };
  renderFill();
  let ok = 0, err = null;
  const work = async () => {
    while (list.length && !err) {
      const { id, blob } = list.shift();
      try {
        const date = okBox((await gemini(blob)).boxes?.date);
        const cur = st.shots.get(id);
        if (cur) await patch(id, date ? { boxes: { ...cur.boxes, date } } : { dateTried: true });
        if (date) ok++;
      } catch (e) { err = e; }
      filling.done++; renderFill();
    }
  };
  await Promise.all([work(), work()]);
  filling = null; renderFill();
  toast(err ? `補標咗 ${ok} 張，之後停咗：${errMsg(err)}` : `已補標 ${ok} 張截圖嘅日期`);
  if (err?.code === 'nokey') openSettings();
}

/* ---------- render ---------- */
const FILTERS = [['all', '全部'], ['nopay', '未配對支付'], ['wait', '未收貨'], ['done', '已付已收'], ['check', '請核對']];
function pass(o, f) {
  if (f === 'nopay') return !o.pays.length;
  if (f === 'wait') return !o.received;
  if (f === 'done') return o.pays.length && o.received;
  if (f === 'check') return o.conf === 'check' || !o.order || !!o.recvFuzzy;
  return true;
}
const thumb = (s, label) => s
  ? `<button class="th" data-open="${esc(s.id)}" aria-label="睇${esc(label)}截圖">${fig(s)}<span>${esc(label)}</span></button>`
  : `<div class="th ph">${esc(label)}<br>未有</div>`;
function payTag(o) {
  const p = o.pays[0];
  if (!p) return `<div class="tag no"><b>未配對支付</b>${o.order ? '等候支付截圖' : ''}</div>`;
  const f = p.f || {}, t = payTimeOf(p), cls = o.conf === 'check' ? 'mid' : 'ok';
  const when = Number.isFinite(t) ? fmt(t) : (f.clock ? '狀態列 ' + f.clock : '');
  return `<div class="tag ${cls}"><b>已支付 HKD ${esc(m2(num(f.hkd)))}${o.conf === 'check' ? ' · 請核對' : ''}${o.conf === 'manual' ? ' · 手動' : ''}</b>${esc([when, f.payMethod].filter(Boolean).join(' · '))}</div>`;
}
function recvTag(o) {
  const r = o.recv;
  if (!r) return `<div class="tag no"><b>未有收貨記錄</b></div>`;
  const f = r.f || {};
  const fuzzy = o.recvFuzzy ? o.recvs.filter(s => normNo(s.f?.orderNo) !== o.no) : [];
  return `<div class="tag ${o.received && !fuzzy.length ? 'ok' : 'mid'}"><b>${esc(o.received ? '已收貨' : (f.recvStatus || '運送中'))}${fuzzy.length ? ' · 請核對' : ''}</b>${esc([fmt(P(f.eventTime)), f.pickupCode ? '取件碼 ' + f.pickupCode : ''].filter(Boolean).join(' · '))}${fuzzy.map(s => `<br>收貨圖讀到 ${esc(normNo(s.f?.orderNo))}，同呢張單差一兩個數字 <button class="mini" data-fixno="${esc(s.id)}" data-no="${esc(o.no)}">確認係呢張單</button>`).join('')}</div>`;
}
function card(o) {
  const f = o.order?.f || {}, rf = o.recv?.f || {}, pf = o.pays[0]?.f || {};
  const name = f.product || (o.order ? '（讀唔到商品名）' : '未有訂購截圖');
  const meta = [f.shop, [f.spec, f.qty ? '×' + f.qty : ''].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  return `<article class="card">
    <div class="thumbs">${thumb(o.order, '訂購')}${thumb(o.pays[0], '支付')}${thumb(o.recv, '收貨')}</div>
    <div><h3>${esc(name)}</h3>
      <div class="meta">${esc(meta)}</div>
      <div class="meta">訂單號 <mark>${esc(o.no)}</mark>${o.time ? ' · 下單 ' + esc(fmt(o.time)) : ''}${rf.trackingNo ? ' · ' + esc((rf.courier ? rf.courier + ' ' : '') + rf.trackingNo) : ''}</div>
      <div class="tags">${payTag(o)}${recvTag(o)}</div></div>
    <div class="amt"><div class="big">¥${esc(m2(num(f.cny)))}</div><span>${pf.hkd != null ? 'HKD ' + esc(m2(num(pf.hkd))) : '&nbsp;'}</span><button class="mini pdf1" data-pdf="${esc(o.no)}" aria-label="輸出 ${esc(o.no)} 嘅 PDF 報告">PDF</button></div>
  </article>`;
}
function orderOptions(sel, cny) {
  const { list } = st.view;
  const same = list.filter(o => o.order && num(o.order.f?.cny) != null && cny != null && Math.abs(num(o.order.f.cny) - cny) < 0.015);
  const rest = list.filter(o => !same.includes(o));
  const opt = o => `<option value="${esc(o.no)}"${sel === o.no ? ' selected' : ''}>${esc((o.time ? fmt(o.time).slice(5) + ' ' : '') + '¥' + m2(num(o.order?.f?.cny)) + ' ' + (o.order?.f?.product || o.no).slice(0, 18))}${o.pays.length && sel !== o.no ? '（已有支付）' : ''}</option>`;
  return `<option value=""${!sel ? ' selected' : ''}>自動配對</option><option value="none"${sel === 'none' ? ' selected' : ''}>唔配對</option>` +
    (same.length ? `<optgroup label="金額相同">${same.map(opt).join('')}</optgroup>` : '') +
    (rest.length ? `<optgroup label="其他訂單">${rest.map(opt).join('')}</optgroup>` : '');
}
function render() {
  const v = st.view = build(st.shots.values());
  const L = v.list;
  const paid = L.filter(o => o.pays.length), recv = L.filter(o => o.received);
  const hkd = paid.reduce((a, o) => a + (num(o.pays[0].f?.hkd) || 0), 0);
  const cny = L.reduce((a, o) => a + (num(o.order?.f?.cny) || 0), 0);
  const unpaid = L.filter(o => !o.pays.length).length;
  $('#stats').innerHTML = `
    <div><div class="big">${L.length}</div><span>張訂單 · 合共 ¥${esc(m2(cny))}</span></div>
    <div><div class="big">${paid.length}</div><span>已配對支付 · HKD ${esc(m2(hkd))}</span></div>
    <div><div class="big">${recv.length}</div><span>已收貨</span></div>
    <div><div class="big">${L.filter(o => o.recv && !o.received).length}</div><span>待取件／運送中</span></div>
    <div class="${unpaid + v.loosePay.length ? 'hot' : ''}"><div class="big">${unpaid}</div><span>未付訂單 · ${v.loosePay.length} 張支付未配對</span></div>`;
  $('#chips').innerHTML = FILTERS.map(([k, t]) => `<button data-f="${k}" aria-pressed="${st.filter === k}">${t} ${L.filter(o => pass(o, k)).length}</button>`).join('');
  const shown = L.filter(o => pass(o, st.filter));
  $('#list').innerHTML = shown.length ? shown.map(card).join('')
    : `<div class="empty">${L.length ? '呢個篩選冇訂單。' : '未有記錄。上載拼多多訂單、AlipayHK 支付或者物流截圖就會自動出現。'}</div>`;
  $('#loosePay').innerHTML = v.loosePay.length ? `<h2>未配對嘅支付</h2><p>搵唔到金額同時間吻合嘅訂單。可能訂購截圖未上載，或者一次付款包咗幾張單。可以手動揀訂單。</p><div class="loose">${v.loosePay.map(p => {
    const f = p.f || {}, t = payTimeOf(p);
    return `<div class="lrow">${thumb(p, '支付')}<div><b>HKD ${esc(m2(num(f.hkd)))}</b> · ¥${esc(m2(num(f.cny)))}<div class="meta">${esc([Number.isFinite(t) ? fmt(t) : (f.clock ? '狀態列 ' + f.clock : ''), f.payMethod].filter(Boolean).join(' · '))}</div></div><select data-link="${esc(p.id)}" aria-label="配對到訂單">${orderOptions(p.link, num(f.cny))}</select></div>`;
  }).join('')}</div>` : '';
  const odd = [...v.other.map(s => [s, s.kind === 'other' ? '認唔到類型' : '讀唔到訂單號']), ...v.dups.map(s => [s, '重複截圖', v.dupOf[s.id]])];
  $('#looseOther').innerHTML = odd.length ? `<h2>要處理嘅截圖</h2><p>撳截圖可以修改讀到嘅資料、重新辨認或者刪除。</p><div class="loose">${odd.map(([s, why, orig]) => `<div class="lrow">${thumb(s, KIND[s.kind] || '其他')}<div><b>${esc(why)}</b>${orig ? `<div class="meta">內容同 <b>${esc(whereIs(orig))}</b> 嘅${esc(KIND[st.shots.get(orig)?.kind] || '')}截圖一樣，可以刪除呢張</div>` : ''}<div class="meta">${esc(s.name || '')}</div></div><div class="act">${orig ? `<button data-locate="${esc(orig)}">睇原本嗰張</button> ` : ''}<button data-open="${esc(s.id)}">處理</button></div></div>`).join('')}</div>` : '';
  renderFill();
  const has = L.length > 0;
  for (const b of ['#copy', '#csv', '#zip']) $(b).disabled = !has;
  const pb = $('#pdf');
  if (!pb.textContent.startsWith('製作中')) { pb.disabled = !shown.length; pb.textContent = st.filter === 'all' ? `PDF 報告（${shown.length} 張）` : `PDF 報告：${FILTERS.find(([k]) => k === st.filter)[1]}（${shown.length} 張）`; }
}

/* ---------- export ---------- */
const COLS = ['訂單號', '下單時間', '店舖', '商品', '規格', '數量', '實付(CNY)', '支付狀態', '支付(HKD)', '匯率', '支付時間', '付款方式', '交易號碼', '收貨狀態', '物流時間', '取件碼', '物流單號'];
function rows() {
  return (st.view?.list || []).map(o => {
    const f = o.order?.f || {}, p = o.pays[0], pf = p?.f || {}, r = o.recv?.f || {};
    const pt = p ? payTimeOf(p) : NaN;
    return [o.no, o.time ? fmt(o.time) : '', f.shop, f.product, f.spec, f.qty, num(f.cny) ?? '',
      p ? (o.conf === 'check' ? '已支付(請核對)' : '已支付') : '未配對', num(pf.hkd) ?? '', pf.rate ?? '',
      p ? (Number.isFinite(pt) ? fmt(pt) : pf.clock || '') : '', pf.payMethod, pf.txnNo,
      o.received ? '已收貨' : (o.recv ? (r.recvStatus || '運送中') : '未有記錄'), fmt(P(r.eventTime)), r.pickupCode, r.trackingNo
    ].map(x => x == null ? '' : String(x));
  });
}
const csvText = () => {
  const q = c => /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c;
  return '\ufeff' + [COLS, ...rows()].map(r => r.map(q).join(',')).join('\r\n');
};
$('#copy').addEventListener('click', async () => {
  const t = [COLS, ...rows()].map(r => r.map(c => c.replace(/[\t\n]/g, ' ')).join('\t')).join('\n');
  try { await navigator.clipboard.writeText(t); toast('已複製，可以直接貼上 Excel 或 Google 試算表'); } catch { toast('複製唔到'); }
});
$('#csv').addEventListener('click', () => download(new Blob([csvText()], { type: 'text/csv' }), `拼多多訂單記錄-${today()}.csv`));

function loadScript(src) {
  return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('載入失敗：' + src)); document.head.append(s); });
}
$('#zip').addEventListener('click', async e => {
  const btn = e.currentTarget, label = btn.textContent;
  btn.disabled = true;
  try {
    if (!window.JSZip) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js');
    const zip = new JSZip(), v = st.view;
    zip.file('訂單記錄.csv', csvText());
    let n = 0;
    const total = v.list.reduce((a, o) => a + [o.order, o.pays[0], o.recv].filter(s => s?.blob).length, 0) + v.loosePay.length;
    const add = async (path, s) => { if (!s?.blob) return; zip.file(path, await annotated(s)); btn.textContent = `整理中 ${++n}/${total}`; };
    for (const o of v.list) {
      await add(`${o.no}/訂購.jpg`, o.order);
      await add(`${o.no}/支付.jpg`, o.pays[0]);
      await add(`${o.no}/收貨.jpg`, o.recv);
    }
    let i = 0;
    for (const p of v.loosePay) await add(`未配對支付/支付-${++i}.jpg`, p);
    btn.textContent = '壓縮中…';
    download(await zip.generateAsync({ type: 'blob' }), `拼多多標示圖-${today()}.zip`);
  } catch (x) { toast('匯出失敗：' + errMsg(x)); }
  btn.textContent = label; btn.disabled = false;
});

/* ---------- PDF 報告：每張訂單一版（A4） ---------- */
// 用 canvas 畫每一版（系統中文字型），再放入 jsPDF，唔使嵌入中文字型
const RFONT = '"PingFang HK","PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif';
const RC = { red: '#ff4a1c', ink: '#111', mute: '#6b6460', line: '#e6e1dd', soft: '#f6f3f1', ok: '#0b7a43', okbg: '#e4f5ec', mid: '#9a5b00', midbg: '#fff2dc', no: '#d1330c', nobg: '#fde8e2', hl: '#ffd400' };
function wrapText(g, text, maxW) {
  const lines = []; let line = '';
  for (const ch of String(text ?? '')) {
    if (ch === '\n') { lines.push(line); line = ''; continue; }
    const t = line + ch;
    if (g.measureText(t).width > maxW && line) { lines.push(line); line = ch; } else line = t;
  }
  if (line || !lines.length) lines.push(line);
  return lines;
}
function chip(g, x, y, text, bg, fg) {
  g.font = `600 24px ${RFONT}`;
  const w = g.measureText(text).width + 32;
  g.fillStyle = bg; roundRect(g, x, y, w, 46, 10); g.fill();
  g.fillStyle = fg; g.fillText(text, x + 16, y + 32);
  return w;
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
function reportCols(o) {
  const f = o.order?.f || {}, p = o.pays[0], pf = p?.f || {}, r = o.recv?.f || {};
  const pt = p ? payTimeOf(p) : NaN;
  const fuzzy = o.recvFuzzy ? o.recvs.filter(s => normNo(s.f?.orderNo) !== o.no).map(s => normNo(s.f?.orderNo)) : [];
  return [
    { title: '訂購', shot: o.order, state: o.order ? ['已有截圖', 'ok'] : ['未有截圖', 'no'], rows: [
      ['下單時間', o.time ? fmt(o.time) : ''], ['實付 (CNY)', num(f.cny) != null ? '¥' + m2(num(f.cny)) : ''],
      ['單價 × 數量', [f.unitPrice != null ? '¥' + f.unitPrice : '', f.qty ? '× ' + f.qty : ''].filter(Boolean).join(' ')],
      ['訂單狀態', f.status], ['規格', f.spec]] },
    { title: '支付', shot: p, state: p ? [o.conf === 'check' ? '已支付 · 請核對' : '已支付', o.conf === 'check' ? 'mid' : 'ok'] : ['未配對支付', 'no'], rows: [
      ['支付金額 (HKD)', num(pf.hkd) != null ? 'HKD ' + m2(num(pf.hkd)) : ''], ['人民幣 (CNY)', num(pf.cny) != null ? '¥' + m2(num(pf.cny)) : ''],
      ['匯率', pf.rate != null ? '1 CNY = ' + pf.rate + ' HKD' : ''],
      ['支付時間', p ? (Number.isFinite(pt) ? fmt(pt) : (pf.clock ? '狀態列 ' + pf.clock + '（截圖冇日期）' : '')) : ''],
      ['付款方式', pf.payMethod], ['交易號碼', pf.txnNo],
      ['配對方式', p ? ({ auto: '自動（金額＋時間）', check: '只靠金額，請核對', manual: '手動' }[o.conf] || '') : '']] },
    { title: '收貨', shot: o.recv, state: o.recv ? [(o.received ? '已收貨' : (r.recvStatus || '運送中')) + (fuzzy.length ? ' · 請核對' : ''), o.received && !fuzzy.length ? 'ok' : 'mid'] : ['未有收貨記錄', 'no'], rows: [
      ['物流狀態', r.recvStatus], ['物流時間', fmt(P(r.eventTime))], ['取件碼', r.pickupCode], ['快遞', r.courier], ['物流單號', r.trackingNo],
      ['收貨圖讀到嘅訂單號', fuzzy.join('、')]] }
  ];
}
async function reportPage(o, idx, total) {
  const W = 1240, H = 1754, M = 64, GAP = 28;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.textBaseline = 'alphabetic';
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  const f = o.order?.f || {}, pf = o.pays[0]?.f || {};
  // 頁頭
  g.fillStyle = RC.red; g.fillRect(0, 0, W, 132);
  g.fillStyle = '#fff'; g.font = `800 42px ${RFONT}`; g.fillText('拼多多訂單報告', M, 74);
  g.font = `400 22px ${RFONT}`; g.fillText('製作日期 ' + fmt(Date.now()), M, 110);
  g.textAlign = 'right'; g.fillText(`第 ${idx} / ${total} 張`, W - M, 110); g.textAlign = 'left';
  // 訂單號（黃色標示）同金額
  let y = 186;
  g.fillStyle = RC.mute; g.font = `600 22px ${RFONT}`; g.fillText('訂單號', M, y);
  g.font = `700 38px ${RFONT}`;
  const nw = g.measureText(o.no).width;
  g.fillStyle = RC.hl; roundRect(g, M - 8, y + 14, nw + 16, 54, 8); g.fill();
  g.fillStyle = RC.ink; g.fillText(o.no, M, y + 54);
  g.textAlign = 'right'; g.fillStyle = RC.ink; g.font = `800 56px ${RFONT}`;
  g.fillText('¥' + m2(num(f.cny)), W - M, y + 50);
  g.fillStyle = RC.mute; g.font = `400 24px ${RFONT}`;
  if (pf.hkd != null) g.fillText('已付 HKD ' + m2(num(pf.hkd)), W - M, y + 88);
  g.textAlign = 'left';
  // 商品
  y += 120;
  g.fillStyle = RC.ink; g.font = `700 30px ${RFONT}`;
  for (const ln of wrapText(g, f.product || (o.order ? '（讀唔到商品名）' : '未有訂購截圖'), W - 2 * M).slice(0, 2)) { g.fillText(ln, M, y); y += 40; }
  g.fillStyle = RC.mute; g.font = `400 24px ${RFONT}`;
  const sub = [f.shop, f.spec, f.qty ? '× ' + f.qty : ''].filter(Boolean).join(' · ');
  if (sub) { g.fillText(sub, M, y); y += 20; }
  // 三欄：訂購／支付／收貨
  y += 28;
  const cols = reportCols(o), cw = (W - 2 * M - 2 * GAP) / 3;
  const tone = { ok: [RC.okbg, RC.ok], mid: [RC.midbg, RC.mid], no: [RC.nobg, RC.no] };
  let maxY = y;
  cols.forEach((col, i) => {
    const x = M + i * (cw + GAP);
    let cy = y;
    const [bg, fg] = tone[col.state[1]];
    g.fillStyle = bg; roundRect(g, x, cy, cw, 74, 12); g.fill();
    g.fillStyle = fg; g.font = `800 30px ${RFONT}`; g.fillText(col.title, x + 18, cy + 34);
    g.font = `600 21px ${RFONT}`; g.fillText(col.state[0], x + 18, cy + 62);
    cy += 98;
    for (const [label, val] of col.rows) {
      if (val == null || val === '') continue;
      g.fillStyle = RC.mute; g.font = `400 18px ${RFONT}`; g.fillText(label, x, cy); cy += 28;
      g.fillStyle = RC.ink; g.font = `600 21px ${RFONT}`;
      for (const ln of wrapText(g, val, cw).slice(0, 3)) { g.fillText(ln, x, cy); cy += 28; }
      cy += 12;
    }
    maxY = Math.max(maxY, cy);
  });
  // 三張標示圖，頂部對齊
  const iy = maxY + 8, availH = H - 96 - iy;
  for (let i = 0; i < 3; i++) {
    const x = M + i * (cw + GAP), s = cols[i].shot;
    g.strokeStyle = RC.line; g.lineWidth = 2;
    if (!s?.blob) {
      g.fillStyle = RC.soft; roundRect(g, x, iy, cw, Math.min(availH, cw * 2), 12); g.fill();
      g.fillStyle = RC.mute; g.font = `600 24px ${RFONT}`; g.textAlign = 'center';
      g.fillText('未有' + cols[i].title + '截圖', x + cw / 2, iy + Math.min(availH, cw * 2) / 2); g.textAlign = 'left';
      continue;
    }
    const bmp = await createImageBitmap(await annotated(s));
    const k = cw / bmp.width, dh = Math.min(bmp.height * k, availH);
    g.save(); roundRect(g, x, iy, cw, dh, 12); g.clip();
    g.drawImage(bmp, 0, 0, bmp.width, dh / k, x, iy, cw, dh);
    g.restore();
    roundRect(g, x, iy, cw, dh, 12); g.stroke();
    bmp.close?.();
  }
  // 頁尾
  g.fillStyle = RC.mute; g.font = `400 18px ${RFONT}`;
  g.fillText('截圖標示：黃框 = 訂單號，紅框 = 金額，藍框 = 日期時間。資料由 Gemini 從截圖讀出，請以原圖為準。', M, H - 48);
  return c;
}
async function exportPDF(orders, filename, onProgress) {
  if (!orders.length) { toast('冇訂單可以輸出'); return; }
  if (!window.jspdf) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
  const pdf = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true });
  for (let i = 0; i < orders.length; i++) {
    onProgress?.(i + 1, orders.length);
    const c = await reportPage(orders[i], i + 1, orders.length);
    if (i) pdf.addPage();
    pdf.addImage(c.toDataURL('image/jpeg', 0.88), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
  }
  download(pdf.output('blob'), filename);
}
$('#pdf').addEventListener('click', async e => {
  const btn = e.currentTarget, label = btn.textContent;
  const list = (st.view?.list || []).filter(o => pass(o, st.filter));
  btn.disabled = true;
  try {
    const tag = st.filter === 'all' ? '' : '-' + (FILTERS.find(([k]) => k === st.filter)?.[1] || '');
    await exportPDF(list, `拼多多訂單報告${tag}-${today()}.pdf`, (i, n) => { btn.textContent = `製作中 ${i}/${n}`; });
  } catch (x) { toast('PDF 輸出失敗：' + errMsg(x)); }
  btn.textContent = label; btn.disabled = false;
});
async function exportOnePDF(no, btn) {
  const o = st.view?.list.find(x => x.no === no);
  if (!o) return;
  const label = btn.textContent; btn.disabled = true; btn.textContent = '製作中…';
  try { await exportPDF([o], `訂單報告-${no}.pdf`); } catch (x) { toast('PDF 輸出失敗：' + errMsg(x)); }
  btn.textContent = label; btn.disabled = false;
}

/* ---------- dialogs ---------- */
const dlg = $('#dlg');
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
const FIELDS = {
  order: [['orderNo', '訂單號', 'no'], ['orderTime', '下單時間 (YYYY-MM-DD HH:mm:ss)', 'date'], ['shop', '店舖'], ['product', '商品'], ['spec', '規格'], ['qty', '數量'], ['cny', '實付 (CNY)', 'amt']],
  pay: [['cny', '金額 (CNY)', 'amt'], ['hkd', '金額 (HKD)', 'amt'], ['rate', '匯率'], ['payTime', '交易時間 (YYYY-MM-DD HH:mm:ss)', 'date'], ['clock', '狀態列時鐘'], ['payMethod', '付款方式'], ['txnNo', '交易號碼']],
  recv: [['orderNo', '訂單編號', 'no'], ['recvStatus', '狀態'], ['eventTime', '物流時間 (YYYY-MM-DD HH:mm:ss)'], ['pickupCode', '取件碼'], ['courier', '快遞'], ['trackingNo', '物流單號']],
  other: [['orderNo', '訂單號', 'no']]
};
function openShot(id) {
  const s = st.shots.get(id);
  if (!s) return;
  const f = s.f || {}, fields = FIELDS[s.kind] || FIELDS.other;
  dlg.className = '';
  dlg.innerHTML = `<div class="dlg"><div class="pic">${fig(s) || '<div class="empty">冇保存圖片</div>'}</div>
   <div><h2>${esc(KIND[s.kind] || '其他')}截圖</h2>
    <p class="note where">屬於：<b>${esc(whereIs(id))}</b>${s.added ? ' · 上載於 ' + esc(fmt(s.added)) : ''}</p>
    <div class="fl">
      <label>類型<select id="e_kind">${Object.entries(KIND).map(([k, t]) => `<option value="${k}"${s.kind === k ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
      ${fields.map(([k, l, h]) => `<label class="${h ? 'hl-' + h : ''}">${esc(l)}<input id="e_${k}" value="${esc(f[k] ?? '')}"></label>`).join('')}
      ${s.kind === 'recv' ? `<label class="ck"><input type="checkbox" id="e_received"${f.received ? ' checked' : ''}> 已收貨</label>` : ''}
      ${s.kind === 'pay' ? `<label>配對訂單<select id="e_link">${orderOptions(s.link, num(f.cny))}</select></label>` : ''}
    </div>
    ${boxesOf(s).length ? '' : '<p class="note">今次冇讀到標示位置，可以撳「重新辨認」。</p>'}
    <div class="row"><button class="pri" id="d_save">儲存</button><button id="d_re">重新辨認</button><button id="d_dl">下載標示圖</button><button id="d_close">關閉</button><button class="danger" id="d_del">刪除</button></div>
    <p class="note">${esc(s.name || '')}</p>
   </div></div>`;
  if (!dlg.open) dlg.showModal();
  $('#d_close').onclick = () => dlg.close();
  $('#d_dl').onclick = async () => { try { download(await annotated(s), `${KIND[s.kind]}-${f.orderNo || s.id}.jpg`); } catch (x) { toast(errMsg(x)); } };
  $('#d_del').onclick = async e => {
    if (e.target.dataset.sure) { dlg.close(); await remove(id).catch(x => toast('刪除失敗：' + errMsg(x))); toast('已刪除'); }
    else { e.target.dataset.sure = 1; e.target.textContent = '確定刪除？'; }
  };
  $('#d_save').onclick = async () => {
    const nf = { ...f };
    for (const [k] of fields) {
      const v = $('#e_' + k).value.trim();
      if (['qty', 'cny', 'hkd', 'rate'].includes(k)) { const n = num(v); if (n == null) delete nf[k]; else nf[k] = n; }
      else if (v) nf[k] = k === 'orderNo' ? normNo(v) : v;
      else delete nf[k];
    }
    const rc = $('#e_received'); if (rc) nf.received = rc.checked;
    const ch = { kind: $('#e_kind').value, f: nf };
    const lk = $('#e_link'); if (lk) ch.link = lk.value || null;
    dlg.close();
    await patch(id, ch).catch(x => toast('儲存失敗：' + errMsg(x)));
    toast('已儲存');
  };
  $('#d_re').onclick = async e => {
    const b = e.target; b.disabled = true; b.textContent = '辨認中…';
    try {
      const r = await gemini(s.blob, w => { b.textContent = `繁忙，${w} 秒後重試…`; });
      await patch(id, { kind: kindOf(r.kind), f: clean(r), boxes: cleanBoxes(r.boxes) });
      openShot(id); toast('已重新辨認');
    } catch (x) { toast('失敗：' + errMsg(x)); b.disabled = false; b.textContent = '重新辨認'; if (x?.code === 'nokey') openSettings(); }
  };
}
function openSettings() {
  dlg.className = 'narrow';
  dlg.innerHTML = `<form class="dlg one" id="setForm"><div><h2>設定 Gemini API</h2>
    <div class="fl">
      <label>Gemini API key<input id="s_key" type="password" autocomplete="off" value="${esc(cfg.key)}" placeholder="AIza…"></label>
      <label>模型<input id="s_model" list="s_models" value="${esc(cfg.model)}"></label>
      <datalist id="s_models">${MODELS.map(m => `<option value="${m}">`).join('')}</datalist>
    </div>
    <p class="note">喺 <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Google AI Studio</a> 免費攞 API key。Key 只會存喺呢部機嘅瀏覽器，唔會上傳去其他地方。建議喺 Google Cloud 將 key 限制為只可以由你嘅網站使用。</p>
    <div class="row"><button class="pri" type="submit">儲存</button><button type="button" id="s_close">取消</button>${cfg.key ? '<button type="button" class="danger" id="s_clear">清除 key</button>' : ''}</div>
  </div></form>`;
  if (!dlg.open) dlg.showModal();
  $('#s_key').focus();
  $('#s_close').onclick = () => { st.pending = null; dlg.close(); };
  const clr = $('#s_clear'); if (clr) clr.onclick = () => { store.set('pdd.geminiKey', ''); dlg.close(); toast('已清除 API key'); checkKey(); };
  $('#setForm').onsubmit = e => {
    e.preventDefault();
    store.set('pdd.geminiKey', $('#s_key').value.trim());
    store.set('pdd.geminiModel', $('#s_model').value.trim() || MODELS[0]);
    dlg.close(); toast('已儲存設定'); checkKey();
    for (const q of st.queue) if (q.err) { q.err = 0; q.state = '等候中'; }
    const p = st.pending; st.pending = null;
    if (p) addFiles(p); else { renderQ(); pump(); }
  };
}
const toDataURL = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
function openMore() {
  dlg.className = 'narrow';
  dlg.innerHTML = `<div class="dlg one"><div><h2>備份／還原</h2>
    <p class="note">資料只存喺呢個瀏覽器。換機或者清除瀏覽器資料之前，記得先備份。</p>
    <div class="row"><button id="b_out" class="pri">下載備份檔</button><button type="button" id="b_inBtn">從備份還原</button><input type="file" id="b_in" accept=".json,application/json" hidden></div>
    <div class="row"><button class="danger" id="b_clear">清除全部記錄</button><button id="b_close">關閉</button></div>
  </div></div>`;
  if (!dlg.open) dlg.showModal();
  $('#b_close').onclick = () => dlg.close();
  $('#b_inBtn').onclick = () => $('#b_in').click();
  $('#b_out').onclick = async () => {
    const shots = [];
    for (const s of st.shots.values()) { const { blob, ...rest } = s; shots.push({ ...rest, img: blob ? await toDataURL(blob) : null }); }
    download(new Blob([JSON.stringify({ app: 'pdd-orders', version: 1, shots })], { type: 'application/json' }), `拼多多訂單備份-${today()}.json`);
  };
  $('#b_in').onchange = async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const j = JSON.parse(await file.text());
      if (j.app !== 'pdd-orders' || !Array.isArray(j.shots)) throw new Error('唔係呢個程式嘅備份檔');
      let n = 0;
      for (const s of j.shots) {
        if (!s?.id) continue;
        const { img, ...rest } = s;
        const blob = img ? await (await fetch(img)).blob() : null;
        const shot = { ...rest, blob };
        st.shots.set(shot.id, shot); await idb.put(shot); n++;
      }
      render(); dlg.close(); toast(`已還原 ${n} 張截圖`);
    } catch (x) { toast('還原失敗：' + errMsg(x)); }
  };
  $('#b_clear').onclick = async e => {
    if (!e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = '確定清除全部？（無法復原）'; return; }
    await idb.clear();
    for (const u of st.urls.values()) URL.revokeObjectURL(u);
    st.urls.clear(); st.shots.clear(); render(); dlg.close(); toast('已清除全部記錄');
  };
}
function checkKey() {
  const b = $('#banner');
  if (cfg.key) { b.textContent = ''; return; }
  b.innerHTML = '未設定 Gemini API key，未能辨認截圖。<button type="button" data-settings>設定</button>';
}

/* ---------- events ---------- */
$('#file').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
$('#setBtn').addEventListener('click', openSettings);
$('#more').addEventListener('click', openMore);
const dz = $('#drop');
for (const t of ['dragenter', 'dragover']) addEventListener(t, e => { e.preventDefault(); dz.classList.add('on'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) dz.classList.remove('on'); });
addEventListener('drop', e => { e.preventDefault(); dz.classList.remove('on'); addFiles(e.dataTransfer?.files || []); });
addEventListener('paste', e => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) addFiles(fs); });
document.addEventListener('click', e => {
  const t = e.target.closest('[data-f],[data-open],[data-retry],[data-clearq],[data-settings],[data-fixno],[data-pdf],[data-locate],[data-fill]');
  if (!t) return;
  if ('fill' in t.dataset) { fillDates(); return; }
  if (t.dataset.locate) { locate(t.dataset.locate); return; }
  if (t.dataset.pdf) { exportOnePDF(t.dataset.pdf, t); return; }
  if (t.dataset.fixno) {
    const s = st.shots.get(t.dataset.fixno);
    if (s) patch(s.id, { f: { ...s.f, orderNo: t.dataset.no } }).then(() => toast('已更正收貨圖訂單號')).catch(x => toast('儲存失敗：' + errMsg(x)));
  }
  else if (t.dataset.f) { st.filter = t.dataset.f; render(); }
  else if (t.dataset.open) openShot(t.dataset.open);
  else if (t.dataset.retry) { const q = st.queue.find(x => x.id === t.dataset.retry); if (q) { q.err = 0; q.state = '等候中'; renderQ(); pump(); } }
  else if ('clearq' in t.dataset) { st.queue = []; renderQ(); }
  else if ('settings' in t.dataset) openSettings();
});
document.addEventListener('change', e => {
  const id = e.target.dataset?.link;
  if (id) patch(id, { link: e.target.value || null }).catch(x => toast('儲存失敗：' + errMsg(x)));
});

/* ---------- boot ---------- */
render(); checkKey();
idb.all().then(list => { for (const s of list) st.shots.set(s.id, s); render(); })
  .catch(() => { $('#banner').textContent = '呢個瀏覽器唔可以儲存資料（可能係私密瀏覽模式），關閉頁面後記錄會消失。'; });
}
