// 配對邏輯：訂購 ↔ 收貨 用訂單號；訂購 ↔ 支付 用人民幣金額 + 時間。
// 瀏覽器入面會成為全域 M；Node 測試可以 require()。
const M = (() => {
  const P = s => {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d\d)(?::(\d\d))?/.exec(String(s || '').trim());
    return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime() : NaN;
  };
  const z = n => String(n).padStart(2, '0');
  const fmt = ms => {
    if (!Number.isFinite(ms)) return '';
    const d = new Date(ms);
    return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
  };
  const num = v => {
    if (v == null || v === '') return null;
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^\d.\-]/g, ''));
    return Number.isFinite(n) ? n : null;
  };
  const normNo = v => {
    const s = String(v || '').replace(/\s/g, '');
    return (s.match(/\d{6}-\d{8,}/) || [s])[0];
  };
  const payTimeOf = p => P(p.f?.payTime);

  // 「支付成功」頁冇日期：用狀態列時鐘（12 小時制）對下單時間
  function clockScore(p, ot) {
    const c = /(\d{1,2}):(\d\d)/.exec(p.f?.clock || '');
    if (!c || !Number.isFinite(ot)) return null;
    const o = new Date(ot);
    let d = ((+c[1] % 12) * 60 + +c[2]) - ((o.getHours() % 12) * 60 + o.getMinutes());
    d = ((d % 720) + 720) % 720;
    if (d > 360) d -= 720;
    if (Number.isFinite(p.fileTime) && Math.abs(p.fileTime - ot) > 36 * 36e5) return 4000;
    return d >= -3 && d <= 30 ? Math.abs(d) + 1 : 1000 + Math.abs(d);
  }

  // 分數愈細愈吻合；null = 唔可能
  function score(p, os) {
    const ot = P(os.f?.orderTime), pt = payTimeOf(p);
    if (Number.isFinite(ot) && Number.isFinite(pt)) {
      const d = (pt - ot) / 6e4;
      return d < -10 || d > 2880 ? null : Math.abs(d);
    }
    if (Number.isFinite(ot) && Number.isFinite(p.fileTime)) {
      const d = (p.fileTime - ot) / 6e4;
      if (d >= -10 && d <= 2880) return Math.abs(d);
    }
    const c = clockScore(p, ot);
    return c == null ? 5000 : c;
  }

  // 編輯距離（Levenshtein）
  function dist(a, b) {
    a = String(a); b = String(b);
    if (Math.abs(a.length - b.length) > 2) return 99;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++)
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[b.length];
  }

  function build(all) {
    const shots = [...all].sort((a, b) => (a.added || 0) - (b.added || 0));
    const orders = new Map(), loosePay = [], other = [], dups = [], seenPay = new Map(), pend = [], dupOf = {};
    const get = no => {
      if (!orders.has(no)) orders.set(no, { no, order: null, pays: [], recvs: [], conf: '' });
      return orders.get(no);
    };
    for (const s of shots) {
      const no = normNo(s.f?.orderNo);
      if (s.kind === 'order' && no) { const o = get(no); if (o.order) { dups.push(s); dupOf[s.id] = o.order.id; } else o.order = s; }
      else if (s.kind === 'recv' && no) get(no).recvs.push(s);
      else if (s.kind === 'pay') {
        const f = s.f || {};
        const key = f.txnNo ? 't' + f.txnNo : (f.hkd != null && f.payTime ? 'h' + f.hkd + f.payTime : '');
        if (key && seenPay.has(key)) { dups.push(s); dupOf[s.id] = seenPay.get(key); continue; }
        if (key) seenPay.set(key, s.id);
        if (s.link === 'none') loosePay.push(s);
        else if (s.link) { const o = get(s.link); o.pays.push(s); o.conf = 'manual'; }
        else pend.push(s);
      } else other.push(s);
    }
    // 收貨截圖嘅訂單號可能讀錯一兩個數字（例如漏咗一個 6）：
    // 搵唔到訂購截圖嘅，就搵相差最多 2 個字元、而且唯一最接近嘅訂單
    const real = [...orders.values()].filter(o => o.order);
    for (const stub of [...orders.values()]) {
      if (stub.order || stub.pays.length || !stub.recvs.length) continue;
      let best = null, bestD = 3, tie = false;
      for (const o of real) {
        const d = dist(stub.no, o.no);
        if (d < bestD) { best = o; bestD = d; tie = false; }
        else if (d === bestD) tie = true;
      }
      if (!best || tie) continue;
      best.recvs.push(...stub.recvs);
      best.recvFuzzy = [...(best.recvFuzzy || []), stub.no];
      orders.delete(stub.no);
    }
    const pairs = [];
    for (const p of pend) {
      const pc = num(p.f?.cny);
      if (pc == null) continue;
      for (const o of orders.values()) {
        if (!o.order || o.pays.length) continue;
        const oc = num(o.order.f?.cny);
        if (oc == null || Math.abs(oc - pc) > 0.015) continue;
        const sc = score(p, o.order);
        if (sc != null) pairs.push([sc, p, o]);
      }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    const used = new Set();
    for (const [sc, p, o] of pairs) {
      if (used.has(p.id) || o.pays.length) continue;
      used.add(p.id);
      o.pays.push(p);
      o.conf = sc <= 30 ? 'auto' : 'check';
    }
    for (const p of pend) if (!used.has(p.id)) loosePay.push(p);
    const list = [...orders.values()].map(o => {
      const rs = [...o.recvs].sort((a, b) => (P(b.f?.eventTime) || 0) - (P(a.f?.eventTime) || 0));
      o.recv = rs.find(r => r.f?.received) || rs[0] || null;
      o.received = !!rs.find(r => r.f?.received);
      o.time = P(o.order?.f?.orderTime);
      return o;
    }).sort((a, b) => (b.time || 0) - (a.time || 0) || String(b.no).localeCompare(a.no));
    return { list, loosePay, other, dups, dupOf };
  }

  return { P, fmt, num, normNo, payTimeOf, score, build, dist, z };
})();
if (typeof module !== 'undefined') module.exports = M;
