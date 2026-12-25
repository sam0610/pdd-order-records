// Google Drive 同步。瀏覽器入面會成為全域 S；Node 測試可以 require()。
//
// 雲端有兩類檔案（用 appProperties.pdd 分辨，搬去邊個資料夾都搵得返）：
//   doc：訂單記錄.json，全部截圖嘅資料（冇圖片），包括已刪除嘅記號
//   img：每張截圖一個 JPG，appProperties.sid = 截圖 id（內容 hash，所以唔會變）
// 每部機都有齊全部資料，逐張截圖比較 mod（最後修改時間），新嗰個贏。
const S = (() => {
  const API = 'https://www.googleapis.com/drive/v3';
  const UP = 'https://www.googleapis.com/upload/drive/v3';
  const DIR_NAME = '拼多多訂單記錄', DOC_NAME = '訂單記錄.json';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const fail = (msg, code) => Object.assign(new Error(msg), { code });

  /* ---------- 合併 ---------- */
  const modOf = r => r?.mod ?? r?.added ?? 0;
  const bare = s => { const { blob, ...r } = s; return r; };
  // key 次序固定嘅 JSON，兩部機先可以直接比較
  function stable(v) {
    if (Array.isArray(v)) return '[' + v.map(x => stable(x ?? null)).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
    return JSON.stringify(v ?? null);
  }
  // a 應唔應該取代 b；時間一樣就比較內容，確保每部機揀到同一個結果
  function wins(a, b) {
    if (!b) return true;
    const d = modOf(a) - modOf(b);
    return d ? d > 0 : stable(bare(a)) > stable(bare(b));
  }
  const pack = recs => stable([...recs].map(bare).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));

  /* ---------- Drive REST ---------- */
  function drive(getToken) {
    async function req(url, opt = {}) {
      for (let n = 0; ; n++) {
        let r;
        try {
          r = await fetch(url, { ...opt, headers: { ...opt.headers, Authorization: 'Bearer ' + getToken() } });
        } catch (e) {
          if (e?.code) throw e;
          throw fail('連唔到 Google Drive（檢查網絡）', 'net');
        }
        if (r.ok) return r;
        const j = await r.json().catch(() => ({}));
        const why = j.error?.errors?.[0]?.reason || '';
        if (r.status === 401) throw fail('Google 登入已過期', 'auth');
        if ((r.status === 429 || r.status >= 500 || /rateLimit/i.test(why)) && n < 4) { await sleep(1000 * 2 ** n); continue; }
        if (/storageQuota/i.test(why)) throw fail('Google Drive 空間不足');
        if (/accessNotConfigured/i.test(why)) throw fail('Google Cloud 專案未啟用 Google Drive API');
        throw fail(j.error?.message || 'Google Drive 錯誤 HTTP ' + r.status, r.status === 404 ? 'gone' : '');
      }
    }
    const F = 'id,name,createdTime,md5Checksum,appProperties';
    return {
      async list() {
        const out = [];
        const q = `trashed = false and (${['dir', 'doc', 'img'].map(v => `appProperties has { key='pdd' and value='${v}' }`).join(' or ')})`;
        let page = '';
        do {
          const p = new URLSearchParams({ q, spaces: 'drive', pageSize: '1000', fields: `nextPageToken,files(${F})` });
          if (page) p.set('pageToken', page);
          const j = await (await req(`${API}/files?${p}`)).json();
          out.push(...(j.files || []));
          page = j.nextPageToken || '';
        } while (page);
        return out;
      },
      async mkdir() {
        const body = JSON.stringify({ name: DIR_NAME, mimeType: 'application/vnd.google-apps.folder', appProperties: { pdd: 'dir' } });
        return (await req(`${API}/files?fields=${F}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).json();
      },
      async create(meta, blob) {
        const b = 'pdd' + Math.random().toString(36).slice(2) + Date.now();
        const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: ${blob.type || 'application/octet-stream'}\r\n\r\n`, blob, `\r\n--${b}--`]);
        return (await req(`${UP}/files?uploadType=multipart&fields=${F}`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body })).json();
      },
      async write(id, blob) {
        return (await req(`${UP}/files/${encodeURIComponent(id)}?uploadType=media&fields=${F}`, { method: 'PATCH', headers: { 'Content-Type': blob.type }, body: blob })).json();
      },
      read: id => req(`${API}/files/${encodeURIComponent(id)}?alt=media`),
      trash: id => req(`${API}/files/${encodeURIComponent(id)}?fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"trashed":true}' }),
      about: async () => (await (await req(`${API}/about?fields=user(emailAddress,permissionId)`)).json()).user || {}
    };
  }

  async function pool(items, n, fn) {
    const q = [...items]; let err = null;
    await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => {
      while (q.length && !err) { try { await fn(q.shift()); } catch (e) { err = err || e; } }
    }));
    if (err) throw err;
  }

  /* ---------- 同步 ----------
     local.shots / local.tombs：id → 記錄（tombs 係已刪除記號 {id, del, mod}）
     local.apply(recs)：即時更新記憶體，再寫入 IndexedDB
     local.setBlob(id, blob)：放返下載咗嘅圖片                                    */
  function engine({ api, local, onStep = () => {}, imgName = s => s.id + '.jpg' }) {
    const fresh = new Map();   // 啱啱上載嘅圖：Drive 列表可能要等一陣先見到
    const seen = new Map();    // 檔案 id + md5 → 已讀過嘅記錄
    let made = {};             // 今次開咗嘅資料夾同記錄檔
    const FRESH = 120000;

    async function readDoc(f) {
      const key = f.id + ':' + f.md5Checksum;
      if (f.md5Checksum && seen.has(key)) return seen.get(key);
      let j;
      try { j = await (await api.read(f.id)).json(); } catch (e) { if (e?.code) throw e; j = null; }
      if (j?.app !== 'pdd-orders' || !Array.isArray(j.records)) throw fail(`雲端嘅「${f.name}」讀唔到，未有改動任何資料`);
      if (j.version > 1) throw fail('雲端資料係新版本，請重新載入網頁');
      const recs = j.records.filter(r => r && typeof r.id === 'string');
      if (f.md5Checksum) { seen.clear(); seen.set(key, recs); }
      return recs;
    }
    async function pull() {
      const files = (await api.list()).sort((a, b) => String(a.createdTime).localeCompare(String(b.createdTime)) || (a.id < b.id ? -1 : 1));
      const role = v => files.filter(f => f.appProperties?.pdd === v);
      const now = Date.now(), imgs = new Map();
      for (const f of role('img')) { const k = f.appProperties.sid; if (k) imgs.set(k, [...(imgs.get(k) || []), f.id]); }
      for (const [sid, x] of fresh) { if (now - x.at > FRESH) fresh.delete(sid); else if (!imgs.has(sid)) imgs.set(sid, [x.id]); }
      if (made.at && now - made.at > FRESH) made = {};
      const docs = role('doc');
      if (!docs.length && made.doc) docs.push(made.doc);
      const dir = role('dir')[0]?.id || made.dir || null;
      let main = null;
      const changed = new Map();
      for (const [i, d] of docs.entries()) {
        const recs = await readDoc(d);
        if (!i) main = pack(recs);
        for (const r of recs) if (wins(r, changed.get(r.id))) changed.set(r.id, r);
      }
      // 由呢度到 apply 之間冇 await，本機新改動唔會被蓋過
      const take = [...changed.values()].filter(r => wins(r, local.shots.get(r.id) || local.tombs.get(r.id)));
      if (take.length) await local.apply(take);
      return { dir, doc: docs[0] || null, main, imgs };
    }
    async function dirId(c) {
      if (!c.dir) { c.dir = (await api.mkdir()).id; made = { ...made, dir: c.dir, at: Date.now() }; }
      return c.dir;
    }

    return async function sync() {
      let c = await pull();
      const missing = [...local.shots.values()].filter(s => s.blob && !c.imgs.has(s.id));
      if (missing.length) {
        const parent = await dirId(c);
        let n = 0;
        onStep('上載圖片', n, missing.length);
        await pool(missing, 3, async s => {
          const f = await api.create({ name: imgName(s), parents: [parent], appProperties: { pdd: 'img', sid: s.id } }, s.blob);
          fresh.set(s.id, { id: f.id, at: Date.now() });
          onStep('上載圖片', ++n, missing.length);
        });
        c = await pull(); // 上載可能用咗幾分鐘，寫入之前再攞一次最新
      }
      // 記錄
      const recs = [...local.shots.values(), ...local.tombs.values()];
      const body = pack(recs);
      if (body !== c.main && (recs.length || c.doc)) {
        const blob = new Blob([`{"app":"pdd-orders","version":1,"records":${body}}`], { type: 'application/json' });
        if (c.doc) await api.write(c.doc.id, blob);
        else made = { ...made, doc: await api.create({ name: DOC_NAME, parents: [await dirId(c)], appProperties: { pdd: 'doc' } }, blob), at: Date.now() };
      }
      // 下載呢部機未有嘅圖
      const need = [...local.shots.values()].filter(s => !s.blob && c.imgs.has(s.id));
      if (need.length) {
        let n = 0;
        onStep('下載圖片', n, need.length);
        await pool(need, 4, async s => {
          try {
            const b = await (await api.read(c.imgs.get(s.id)[0])).blob();
            if (b.size) await local.setBlob(s.id, new Blob([b], { type: 'image/jpeg' }));
          } catch (e) { if (e?.code !== 'gone') throw e; }
          onStep('下載圖片', ++n, need.length);
        });
      }
      // 已刪除嘅截圖：Drive 上面嘅圖放入垃圾桶（30 日內可以喺 Drive 還原）
      const dead = [...c.imgs].filter(([sid]) => local.tombs.has(sid) && !local.shots.has(sid));
      await pool(dead.flatMap(([sid, ids]) => ids.map(id => [sid, id])), 3, async ([sid, id]) => {
        try { await api.trash(id); } catch (e) { if (e?.code !== 'gone') throw e; }
        fresh.delete(sid);
      });
      return { dir: c.dir };
    };
  }

  return { modOf, stable, wins, pack, drive, engine, fail };
})();
if (typeof module !== 'undefined') module.exports = S;
