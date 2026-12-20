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

  function build(all) {
    const shots = [...all].sort((a, b) => (a.added || 0) - (b.added || 0));
    const orders = new Map(), loosePay = [], other = [], dups = [], seenPay = new Set(), pend = [];
    const get = no => {
      if (!orders.has(no)) orders.set(no, { no, order: null, pays: [], recvs: [], conf: '' });
      return orders.get(no);
    };
    for (const s of shots) {
      const no = normNo(s.f?.orderNo);
      if (s.kind === 'order' && no) { const o = get(no); if (o.order) dups.push(s); else o.order = s; }
      else if (s.kind === 'recv' && no) get(no).recvs.push(s);
      else if (s.kind === 'pay') {
        const f = s.f || {};
        const key = f.txnNo ? 't' + f.txnNo : (f.hkd != null && f.payTime ? 'h' + f.hkd + f.payTime : '');
        if (key && seenPay.has(key)) { dups.push(s); continue; }
        if (key) seenPay.add(key);
        if (s.link === 'none') loosePay.push(s);
        else if (s.link) { const o = get(s.link); o.pays.push(s); o.conf = 'manual'; }
        else pend.push(s);
      } else other.push(s);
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
    return { list, loosePay, other, dups };
  }

  return { P, fmt, num, normNo, payTimeOf, score, build, z };
})();
if (typeof module !== 'undefined') module.exports = M;
