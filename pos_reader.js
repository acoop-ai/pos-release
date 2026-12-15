// POS総合分析 単品分析（段1）— 数の読み口（1つだけ）
//   前の画面は 8 か所で別々に配信のファイルを読んでいた。ここ1つに寄せる:
//   ① 窓口から目次（index）をもらう → ② 要る束の名前を決める（画面）→ ③ この端末の控え（IndexedDB・名前＋版）を先に見る
//   → ④ 足りない物だけを窓口の get でまとめて頼む（1回 40 本・約 4MB まで。more が返れば続けて頼む）
//   → ⑤ 縮めた物をほどき、中身の印（sha1 の先頭 12 桁）が目次の版と同じときだけ使う・控える
//      （違えば控えずに、目次を取り直してもう一度。rclone が束と目次を別々の時に送るため、少しの間ずれることがある）
// 守り:
//   - 札（アプリの7日の札）は PosAuth が持つ。ここは PosAuth.call を通すだけ（札を自分で持たない・ほかへ渡さない）
//   - 束の名前は窓口と同じ決まった形だけを頼む（目次にある名前だけ）
//   - 控えはこの公開元（acoop-ai.github.io）の IndexedDB。ログアウトで消す。目次に無い・版の違う控えは、目次を読んだあとに消す
(function(){
  "use strict";
  const DB_NAME = "pos_abc_cache_v1", DB_STORE = "b";
  const NAME_RE = /^(?:t_[a-z_]{1,40}|days|item_s\d{1,4}_d(?:\d{1,6}|x)_\d{6}|item_all_d(?:\d{1,6}|x)_\d{6}|loss_s\d{1,4}_\d{6}|loss_all_\d{6}|waste_\d{6})$/;
  const MAX_NAMES = 40, MAX_BYTES = 4 * 1024 * 1024, PARALLEL = 3;
  const INDEX_TTL = 30 * 60 * 1000;   // 開いたままの画面は、30 分たったら次の実行の前に目次を取り直す
  const GIVEUP_INDEX = 30000, GIVEUP_GET = 60000;   // 目次は 30 秒・束（1回 約 4MB まで）は 60 秒で待つのをやめる（固まったままにしない）
  const MEM_MAX = 40e6;               // 字の控え（メモリ）の上限（字数・約 80MB）。超えたら古い物から捨てる（読み分けた行は app.js が別に覚える）

  let idx = null, idxAt = 0, idxPromise = null, info = { email:"", build:"", lan:"" };
  const LAN_RE = /^https?:[/][/][A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:[/][A-Za-z0-9._~/-]*)?$/;
  const cached = new Set();           // IndexedDB にある「名前@版」
  let cachedReady = null;
  const mem = new Map();              // 「名前@版」→ 字（このタブの間だけ）
  let memSize = 0;
  const stats = { index:0, indexPrimed:0, get:0, getNames:0, netBytes:0, idbHits:0, memHits:0, verRetry:0 };

  function err(msg, extra){ const e = new Error(msg); e.pos = true; if(extra) Object.assign(e, extra); return e; }   // pos＝この画面が作った字（画面に出してよい）
  function call(action, extra, giveUp){
    if(!window.PosAuth) return Promise.reject(err("ログインの部品がありません。", { auth:true }));
    return window.PosAuth.call(action, extra, { giveUp:giveUp });   // 待つのをやめる時間（ミリ秒）。過ぎたら code＝TIMEOUT の誤り（画面は「もう一度」を出す）
  }
  function fail(r, what){
    if(r && r.auth) return err(r.error || "ログインの期限が切れました。もう一度ログインしてください。", { auth:true });
    if(r && r.nodata) return err(r.error || "数がまだ届いていません。", { nodata:true });
    return err((r && r.error) || (what + "を読めませんでした。"));
  }

  // ── 縮めた物・印 ──
  function b64(s){
    const bin = atob(String(s || ""));
    const u = new Uint8Array(bin.length);
    for(let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  async function gunzip(u8){
    const st = new Blob([u8]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(st).arrayBuffer());
  }
  async function sha12(u8){
    const h = new Uint8Array(await crypto.subtle.digest("SHA-1", u8));
    let s = "";
    for(let i = 0; i < 6; i++) s += (h[i] < 16 ? "0" : "") + h[i].toString(16);
    return s;
  }
  const dec = new TextDecoder("utf-8");

  // ── 控え（IndexedDB）。開けない端末（プライベートの窓など）は控えなしで動く ──
  let dbp = null;
  function db(){
    if(dbp) return dbp;
    dbp = new Promise(function(res){
      try{
        if(!window.indexedDB){ res(null); return; }
        const rq = indexedDB.open(DB_NAME, 1);
        rq.onupgradeneeded = function(){ rq.result.createObjectStore(DB_STORE, { keyPath:"k" }); };
        rq.onsuccess = function(){ res(rq.result); };
        rq.onerror = function(){ res(null); };
        rq.onblocked = function(){ res(null); };
      }catch(e){ res(null); }
    });
    return dbp;
  }
  function tx(mode, fn){
    return db().then(function(d){
      if(!d) return null;
      return new Promise(function(res){
        let out = null;
        try{
          const t = d.transaction(DB_STORE, mode);
          out = fn(t.objectStore(DB_STORE));
          t.oncomplete = function(){ res(out && typeof out === "object" && "result" in out ? out.result : out); };
          t.onerror = t.onabort = function(){ res(null); };
        }catch(e){ res(null); }
      });
    });
  }
  function loadCachedKeys(){
    if(cachedReady) return cachedReady;
    cachedReady = tx("readonly", function(s){ return s.getAllKeys(); }).then(function(keys){
      for(const k of (keys || [])) cached.add(k);
    });
    return cachedReady;
  }
  function idbGet(key){
    return tx("readonly", function(s){ return s.get(key); }).then(function(r){ return (r && r.gz) ? new Uint8Array(r.gz) : null; });
  }
  function idbPut(recs){
    if(!recs.length) return Promise.resolve();
    return tx("readwrite", function(s){ for(const r of recs) s.put(r); }).then(function(){ for(const r of recs) cached.add(r.k); });
  }
  // 目次に無い・版の違う控えを消す（目次を読んだあと、手の空いたときに）
  function prune(){
    if(!idx) return;
    const del = [];
    for(const k of cached){
      const at = k.lastIndexOf("@"), n = k.slice(0, at), v = k.slice(at + 1);
      if(!idx.b[n] || idx.b[n][0] !== v) del.push(k);
    }
    if(!del.length) return;
    tx("readwrite", function(s){ for(const k of del) s.delete(k); }).then(function(){ for(const k of del) cached.delete(k); });
  }
  function memPut(key, text){
    if(mem.has(key)) return;
    mem.set(key, text); memSize += text.length;
    for(const k of mem.keys()){ if(memSize <= MEM_MAX) break; memSize -= mem.get(k).length; mem.delete(k); }
  }

  // ── 目次 ──
  async function index(force){
    if(idx && !force && Date.now() - idxAt < INDEX_TTL) return idx;
    if(idxPromise && !force) return idxPromise;
    idxPromise = (async function(){
      const keysP = loadCachedKeys();
      // ログインの返事に入っていた目次（最初の1回だけ・頼み直し〈force〉では使わない）。無ければ窓口に頼む
      let r = (!force && window.PosAuth && window.PosAuth.takeIndex) ? window.PosAuth.takeIndex() : null;
      if(r) stats.indexPrimed++;
      else { stats.index++; r = await call("index", null, GIVEUP_INDEX); }
      if(!r || !r.ok) throw fail(r, "目次");
      const j = JSON.parse(dec.decode(await gunzip(b64(r.gz))));
      if(!j || j.schema !== 1 || !j.b || typeof j.b !== "object") throw err("目次の形が違います。担当者にお知らせください。");
      idx = j; idxAt = Date.now();
      info = { email:String(r.email || ""), build:String(r.build || ""), lan:(LAN_RE.test(String(r.lan || "")) ? String(r.lan) : "") };   // 社内 LAN の画面へのリンク（段2 まで・窓口が形を確かめた物を、ここでももう一度）
      await keysP;
      setTimeout(prune, 1500);
      return { idx:j, email:r.email || "", build:r.build || "" };
    })();
    try{ const o = await idxPromise; return o.idx; }
    finally{ idxPromise = null; }
  }
  function has(name){ return !!(idx && idx.b[name]); }
  function size(name){ return (idx && idx.b[name]) ? (Number(idx.b[name][1]) || 0) : 0; }
  // 控えにある（もう一度窓口に頼まなくてよい）か
  function isCached(name){
    if(!has(name)) return false;
    const key = name + "@" + idx.b[name][0];
    return mem.has(key) || cached.has(key);
  }

  // ── 束を窓口から頼む（1回 40 本・約 4MB まで。並べて最大 3 本） ──
  function plan(names){
    const out = []; let cur = [], bytes = 0;
    const sorted = names.slice().sort(function(a, b){ return size(b) - size(a); });
    for(const n of sorted){
      const s = size(n);
      if(cur.length && (cur.length >= MAX_NAMES || bytes + s > MAX_BYTES)){ out.push(cur); cur = []; bytes = 0; }
      cur.push(n); bytes += s;
    }
    if(cur.length) out.push(cur);
    return out;
  }
  async function getNet(names, onBatch){
    const got = new Map(), missing = [];
    let queue = plan(names);
    while(queue.length){
      const more = [];
      let qi = 0;
      async function worker(){
        while(qi < queue.length){
          const batch = queue[qi++];
          stats.get++; stats.getNames += batch.length;
          const r = await call("get", { names:batch }, GIVEUP_GET);
          if(!r || !r.ok) throw fail(r, "数");
          for(const n of batch){
            const v = r.files && r.files[n];
            if(typeof v === "string"){ const u = b64(v); stats.netBytes += u.length; got.set(n, u); }
          }
          for(const n of (r.missing || [])) if(batch.indexOf(n) >= 0) missing.push(n);
          for(const n of (r.more || [])) if(batch.indexOf(n) >= 0) more.push(n);
          // 返事に無く、missing にも more にも無い名前は、もう一度頼む（窓口の上限の外に落ちた物）
          for(const n of batch) if(!got.has(n) && (r.missing || []).indexOf(n) < 0 && (r.more || []).indexOf(n) < 0) more.push(n);
          if(onBatch) onBatch();
        }
      }
      const ws = []; for(let i = 0; i < Math.min(PARALLEL, queue.length); i++) ws.push(worker());
      await Promise.all(ws);
      queue = more.length ? plan(more) : [];
    }
    return { got, missing };
  }

  /** 束の字をまとめて返す。names は目次にある名前（無い名前は missing に入れて返す）。
   *  返す物: { text: Map(名前 → CSV の字), missing: [名前] } */
  async function fetchMany(names, opt){
    opt = opt || {};
    await index(false);
    const want = [], missing = [], text = new Map();
    for(const n of new Set(names)){
      if(!NAME_RE.test(n) || !has(n)){ missing.push(n); continue; }
      want.push(n);
    }
    const total = want.length; let done = 0;
    const tick = function(){ done++; if(opt.onProgress) opt.onProgress(done, total); };
    // ① メモリ ② IndexedDB
    const need = [];
    await Promise.all(want.map(async function(n){
      const key = n + "@" + idx.b[n][0];
      if(mem.has(key)){ stats.memHits++; text.set(n, mem.get(key)); tick(); return; }
      if(cached.has(key)){
        const gz = await idbGet(key);
        if(gz){
          try{ const t = dec.decode(await gunzip(gz)); stats.idbHits++; memPut(key, t); text.set(n, t); tick(); return; }
          catch(e){ /* 控えが壊れていた → 窓口から取り直す */ }
        }
        cached.delete(key);
      }
      need.push(n);
    }));
    if(!need.length) return { text, missing };
    // ③ 窓口
    let pending = need.slice(), retried = false;
    while(pending.length){
      const r = await getNet(pending, opt.onProgress ? function(){ opt.onProgress(done, total, true); } : null);
      for(const n of r.missing) if(missing.indexOf(n) < 0) missing.push(n);
      const bad = [], recs = [], gotRaw = new Map();
      for(const [n, gz] of r.got){
        const raw = await gunzip(gz);
        const h = await sha12(raw);
        gotRaw.set(n, { gz, raw, h });
        if(h === idx.b[n][0]){ recs.push({ k:n + "@" + h, gz:gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength), t:Date.now() }); text.set(n, dec.decode(raw)); memPut(n + "@" + h, text.get(n)); tick(); }
        else bad.push(n);
      }
      idbPut(recs);   // 控えるのは待たない（書けなくても画面は進む）
      if(!bad.length) break;
      if(retried) throw err("数の入れ替えの途中です（" + bad.length + " 本の版が目次と合いません）。少し待ってから、もう一度押してください。", { code:"VERSION", names:bad });
      // 目次を取り直す。取り直した目次と中身が合えば使う。合わなければ、その束だけもう一度頼む（1回だけ）
      retried = true; stats.verRetry++;
      await index(true);
      pending = [];
      const recs2 = [];
      for(const n of bad){
        const g = gotRaw.get(n);
        if(has(n) && idx.b[n][0] === g.h){ recs2.push({ k:n + "@" + g.h, gz:g.gz.buffer.slice(g.gz.byteOffset, g.gz.byteOffset + g.gz.byteLength), t:Date.now() }); text.set(n, dec.decode(g.raw)); memPut(n + "@" + g.h, text.get(n)); tick(); }
        else if(has(n)) pending.push(n);
        else missing.push(n);
      }
      idbPut(recs2);
    }
    return { text, missing };
  }

  /** この端末の控えを全部消す（ログアウトのとき） */
  function clear(){
    mem.clear(); memSize = 0; cached.clear(); idx = null; idxAt = 0;
    return db().then(function(d){
      if(d) try{ d.close(); }catch(e){ /* 閉じられなくても消しに行く */ }
      dbp = null; cachedReady = null;
      return new Promise(function(res){
        try{ const rq = indexedDB.deleteDatabase(DB_NAME); rq.onsuccess = rq.onerror = rq.onblocked = function(){ res(); }; }
        catch(e){ res(); }
      });
    });
  }

  window.PosReader = {
    index, has, size, isCached, fetchMany, clear, stats,
    info: function(){ return Object.assign({}, info); },
    ver: function(n){ return (idx && idx.b[n]) ? idx.b[n][0] : ""; },
    meta: function(){ return idx ? { generated_at:idx.generated_at, source_generated_at:idx.source_generated_at } : null; },
    names: function(re){ return idx ? Object.keys(idx.b).filter(function(n){ return re.test(n); }) : []; }
  };
})();
