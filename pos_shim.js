// POS総合分析 1217a — 8080 の元の画面（写し）の fetch を受けて、窓口（GAS）の束から元のファイルの字を返す
//   元の画面は ../../data/out/export/<ファイル> を読む。ここで受けて、目次の m（元の場所 → 束の名前）から組み直す（元と1バイトも同じ）。
//   返す形は 8080 と同じ（200・404・HEAD）。ほかのアドレスは、元の fetch にそのまま渡す（CSP で窓口のほかには出られない）。
//   守り:
//   - 読むのは目次にある元の場所だけ（場所の形を決めて確かめる・「..」を通さない）。札は PosAuth・束は PosReader だけが持つ
//   - 時間帯動向の店舗別は、全店の月のファイルの代わりに、その店の行だけの物（元の場所#s<店>）を読む（その店の画面で使うのは、その店の行だけ）
//   - 通信の誤りは、元の画面へ返さずに「もう一度」を出して待つ（やり直せば直るもの）。札が切れたらログインの幕・数がまだ無いときは空の札
(function () {
  'use strict';
  var EXP = '/data/out/export/';
  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  var PAGE = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
  var TB = PAGE === 'timeband_ui_v9_35.html', ABC = PAGE === 'item_abc_ui.html';
  var STORE = '';
  if (TB) { try { var s0 = new URLSearchParams(location.search).get('store'); if (s0 && /^[A-Za-z0-9_-]{1,8}$/.test(s0)) STORE = s0; } catch (e) { STORE = ''; } }
  var MONTHLY = /^v_daily_timeband_(?:pos|cust_store|cust_dept|cust_cat)_\d{4}_\d{2}\.csv$/;
  var ITEM = /^items\/v_daily_timeband_pos_item_([A-Za-z0-9]{1,8})_([A-Za-z0-9]{1,8})_\d{4}_\d{2}\.csv$/;
  var PATH = /^(?:items\/)?[A-Za-z0-9_.-]{1,120}\.(?:csv|json)$/;
  var TABLES = ['manifest.json', 'store_master_latest.csv', 'item_master_latest.csv', 'class_display_rules_latest.csv', 'class_active_latest.csv',
    'waste_overrides_latest.csv', 'item_name_split_latest.csv', 'data_gap_notice_latest.csv', 'waste_excluded_latest.csv'];

  // 単品ABC は、カレンダーと商品名のゆれを Worker（画面の外）で読む作り。Worker の中ではこの受け口が効かないので、
  // 元の作りにある「Worker が無いときは画面の中で読む」道を使う
  if (ABC) { try { window.Worker = undefined; } catch (e) { /* 消せなくても、CSP が blob の Worker を止めるので同じ道に落ちる */ } }

  var readyRes, ready = new Promise(function (r) { readyRes = r; });
  var stats = { req: 0, served: 0, notFound: 0, bytes: 0, prefetchNames: 0, prefetchMs: 0, searchCut: 0, log: [] };

  function band() { return window.PosBand || null; }
  function exportPath(u) {
    var x;
    try { x = new URL(u, location.href); } catch (e) { return null; }
    if (x.origin !== location.origin) return null;
    if (x.pathname === '/query' || /\/query$/.test(x.pathname)) return { query: true };
    var i = x.pathname.indexOf(EXP);
    if (i < 0) return null;
    var p;
    try { p = decodeURIComponent(x.pathname.slice(i + EXP.length)); } catch (e) { return { bad: true }; }
    if (!PATH.test(p) || p.indexOf('..') >= 0) return { bad: true };
    var sm = /^#pbs(\d{1,9})$/.exec(x.hash || '');
    return { path: p, sid: sm ? +sm[1] : 0 };
  }
  function resp(body, status, path) {
    var type = /\.json$/.test(path || '') ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8';
    return new Response(body, { status: status, statusText: status === 200 ? 'OK' : 'Not Found', headers: { 'Content-Type': type } });
  }
  function keyFor(path) {
    if (STORE && MONTHLY.test(path)) { var k = path + '#s' + STORE; if (window.PosReader.mirror(k)) return k; }
    return path;
  }

  // 束の名前がそのまま元の場所になる物（部門〜クラスの売上・1229a）と、写しの元の場所
  var BUNDLE = /^(loss_(?:all|s\d{1,4})_\d{6})\.csv$/;
  function lookup(path) {
    var b = BUNDLE.exec(path);
    if (b) return window.PosReader.size(b[1]) > 0 ? { names: [b[1]] } : null;
    return window.PosReader.mirror(keyFor(path));
  }
  // 部門〜クラスの売上は、期間の月だけを読む（1229a）。元の画面は、店ごとの 13 か月のファイル（全店で 53 本・59MB）を読む
  //   店×月（12 本まで）か、月に1本の全店。行は店ごとのファイルと同じ（束づくりが同じ元から切り、合計が合わなければ止まる）。分類の無い集計の行だけが無い（画面も数えない）
  //   期間の月の全店の物が1つでも無ければ null（元の画面のファイルを読む）
  function lossPaths(stores, from, to) {
    var size = window.PosReader.size, y = +from.slice(0, 4), m = +from.slice(4, 6), end = to.slice(0, 6), all = [], each = [], a = 0, e = 0;
    for (;;) {
      var ym = y + pad2(m); if (ym > end) break;
      var s = size('loss_all_' + ym); if (!s) return null;
      all.push('loss_all_' + ym + '.csv'); a += s;
      stores.forEach(function (st) { var n = size('loss_s' + st + '_' + ym); if (n) { each.push('loss_s' + st + '_' + ym + '.csv'); e += n; } });
      if (++m > 12) { m = 1; y++; }
    }
    return each.length <= 12 && e < a ? each : all;
  }

  // ── 先に取る（元の画面が続けて読む物を、まとめて窓口に頼む＝1本ずつ頼んで待たない）──
  var planned = {};
  function once(key, fn) {
    if (!planned[key]) planned[key] = fn().catch(function (e) { delete planned[key]; throw e; });
    return planned[key];
  }
  function namesOf(paths) {
    var out = [], seen = {};
    paths.forEach(function (p) {
      var m = lookup(p);
      if (m) m.names.forEach(function (n) { if (!seen[n]) { seen[n] = 1; out.push(n); } });
    });
    return out;
  }
  function prefetch(paths, silent) {
    var names = namesOf(paths);
    if (!names.length) return Promise.resolve();
    var t0 = performance.now(), b = silent ? null : band(), h = b ? b.progress('数を取り寄せています', names.length) : null;
    stats.prefetchNames += names.length;
    return window.PosReader.fetchBytes(names, { keep: false, back: !!silent, onProgress: function (d) { if (h) h.set(d); } }).then(function () {
      stats.prefetchMs += Math.round(performance.now() - t0);
      if (h) h.end();
    }, function (e) { if (h) h.end(); throw e; });
  }
  function readJson(path) {
    var m = window.PosReader.mirror(path);
    if (!m) return Promise.resolve(null);
    return window.PosReader.fetchBytes(m.names).then(function (r) {
      if (r.missing.length) return null;
      var parts = m.names.map(function (n) { return r.bytes.get(n); });
      return new Blob(parts).text().then(function (t) { try { return JSON.parse(t); } catch (e) { return null; } });
    });
  }
  function plan(path) {
    if (TB) {
      var base = once('tb', function () {
        return readJson('manifest.json').then(function (mf) {
          var months = mf && Array.isArray(mf.months) ? mf.months.slice(-13) : [];
          var paths = TABLES.slice();
          months.forEach(function (e) { var f = (e && e.files) || {}; ['pos', 'cust_store', 'cust_dept', 'cust_cat'].forEach(function (k) { if (typeof f[k] === 'string') paths.push(f[k]); }); });
          var S = STORE ? '_store_' + STORE : '';
          paths.push('v_daily_timeband_pos' + S + '_latest.csv', 'v_daily_waste_item' + S + '_latest.csv', 'v_daily_loss_ui' + S + '_latest.csv');
          if (STORE) paths.push('v_daily_timeband_cust_class_store_' + STORE + '_latest.csv');
          prefetch(paths).catch(function () { /* 先に取れなくても、元の画面が読むときに1本ずつ取る */ });
        });
      });
      var mi = ITEM.exec(path);
      if (!mi) return base;
      return base.then(function () {
        return once('it:' + mi[1] + '|' + mi[2], function () {
          return readJson('manifest.json').then(function (mf) {
            var key = mi[1] + '|' + mi[2], paths = [];
            (mf && Array.isArray(mf.months) ? mf.months.slice(STORE ? -13 : -3) : []).forEach(function (e) {   // 全体は直近 3 か月だけを読む（元の ITEM_LRU_KEEP_MONTHS）
              var it = e && e.files && e.files.items;
              if (it && typeof it[key] === 'string') paths.push(it[key]);
            });
            prefetch(paths).catch(function () { /* 同上 */ });
          });
        });
      });
    }
    if (ABC) return once('abc', function () {
      // 表と一緒に、カレンダーと「その期間に数があるか」の確かめに使う月のファイル（全店の来店・約 0.6MB）も先に取る
      //   （元の画面は、開いた直後に裏で読み、「実行」はこれを待ってから商品の数を読む）
      var cal = window.PosReader.mirrorPaths(/^v_daily_timeband_cust_store_\d{4}_\d{2}\.csv$/).sort().slice(-14);
      prefetch(TABLES.concat('tm_fill_days.csv', cal)).then(function () {
        // 廃棄（全店）は、どのレベルの「実行」でも最初に読む。開いた画面の表が出たあとに、黙って取っておく
        return prefetch([WASTE_ALL], true);
      }).catch(function () { /* 同上 */ });
      return Promise.resolve();
    });
    return Promise.resolve();
  }

  // ── 単品ABC: 選んでいる物の数を、「実行」を押す前に裏で取る（押したときに窓口を待たない）──
  //   元の画面が「実行」で読むファイルを、元と同じ決め方で選ぶ（元の関数 scopeStores と manifest.json だけを読む）
  //   商品レベル＝店×部門×月の items/…・ほかのレベル＝期間の月の売上（lossPaths）。無ければ、直近 28 日は全店の loss_ui、前を含むなら店ごとの loss_ui
  //   黙って取る（人は待っていないのでミツバチを出さない）。1回 30MB（縮めた大きさ）まで
  var WASTE_ALL = 'v_daily_waste_item_latest.csv', WARM_MAX = 30e6, warmT = 0, warmKey = '';
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function abcTargets(mf) {
    var v = function (id) { var e = document.getElementById(id); return e ? String(e.value || '') : ''; };
    var scope = v('scope'), level = v('level'), dept = v('fDept'), from = v('dateFrom').replace(/-/g, ''), to = v('dateTo').replace(/-/g, '');
    if (!scope || !level || !/^\d{8}$/.test(from) || !/^\d{8}$/.test(to) || from > to) return [];
    var stores = null;
    try { if (typeof window.scopeStores === 'function') stores = Array.from(window.scopeStores(scope) || []); } catch (e) { stores = null; }
    if (!stores) { var sm = /^STORE:([A-Za-z0-9]{1,8})$/.exec(scope); stores = sm ? [sm[1]] : []; }
    var paths = [];
    if (level === 'item') {
      if (!dept) return [];
      var yf = from.slice(0, 6), yt = to.slice(0, 6);
      (mf && Array.isArray(mf.months) ? mf.months : []).forEach(function (m) {
        if (!m || !(m.ym >= yf && m.ym <= yt) || !m.files || !m.files.items) return;
        stores.forEach(function (st) { var f = m.files.items[st + '|' + dept]; if (typeof f === 'string') paths.push(f); });
      });
    } else if ((paths = lossPaths(stores, from, to)) === null) {
      paths = [];
      var t = new Date(); t.setDate(t.getDate() - 28);
      if (from >= '' + t.getFullYear() + pad2(t.getMonth() + 1) + pad2(t.getDate())) paths.push('v_daily_loss_ui_latest.csv');
      else stores.forEach(function (st) { paths.push('v_daily_loss_ui_store_' + st + '_latest.csv'); });
    }
    if (window.AbcFill) paths = paths.concat(window.AbcFill.paths(new Set(stores), from, to));   // 補う日の数（1226a）
    return paths;
  }
  function abcWarm() {
    clearTimeout(warmT);
    warmT = setTimeout(function () {
      if (!window.PosReader || !window.PosReader.hasMirror()) return;
      readJson('manifest.json').then(function (mf) {
        var paths = [], bytes = 0;
        abcTargets(mf).forEach(function (p) {
          var m = lookup(p); if (!m) return;
          var s = m.names.reduce(function (a, n) { return a + window.PosReader.size(n); }, 0);
          if (bytes + s <= WARM_MAX) { paths.push(p); bytes += s; }
        });
        var key = paths.join('|');
        if (!paths.length || key === warmKey) return;
        warmKey = key;
        prefetch(paths, true).catch(function () { warmKey = ''; });
      }).catch(function () { /* 先に取れなくても、押したときに取る */ });
    }, 100);
  }
  if (ABC) {
    // 期間はカレンダーの押下で隠れた欄に入る（change が出ない）ので、絞り込みの欄の change と、押下のあとに見直す
    document.addEventListener('change', abcWarm, true);
    document.addEventListener('click', abcWarm, true);
    document.addEventListener('DOMContentLoaded', function () {
      var st = document.getElementById('status');
      if (!st || typeof MutationObserver !== 'function') return;
      var mo = new MutationObserver(function () { if (/読込済/.test(st.textContent || '')) { mo.disconnect(); abcWarm(); } });
      mo.observe(st, { childList: true, characterData: true, subtree: true });
    });
  }

  // ── 1本を返す ──
  var idxRenewed = false;
  function load(path, method, sid) {
    return ready.then(function () { return window.PosReader.index(false); }).then(function () {
      if (!window.PosReader.hasMirror()) { var e = new Error('数がまだ届いていません。'); e.pos = true; e.nodata = true; throw e; }
      return plan(path);
    }).then(function () {
      var m = lookup(path);
      if (!m) { stats.notFound++; return resp('not found', 404, path); }
      if (method === 'HEAD') return resp(null, 200, path);
      return window.PosReader.fetchBytes(m.names).then(function (r) {
        // 控えた目次（30 分まで）が、朝の入れ替えの前の物だった → 目次を取り直して、もう一度（この画面で1回だけ）
        if (r.missing.length && !idxRenewed) { idxRenewed = true; return window.PosReader.index(true).then(function () { return load(path, method, sid); }); }
        if (r.missing.length) { stats.notFound++; return resp('not found', 404, path); }
        var parts = m.names.map(function (n) { return r.bytes.get(n); }), size = 0;
        parts.forEach(function (p) { size += p.byteLength; });
        stats.served++; stats.bytes += size;
        if (sid && sid === SEARCH.id && SEARCH.codes) {
          return new Blob(parts).text().then(function (t) { var k = keepRows(t, SEARCH.codes); if (k !== null) stats.searchCut++; return resp(k !== null ? k : t, 200, path); });
        }
        return resp(new Blob(parts), 200, path);
      });
    });
  }
  function handle(path, method, sid) {
    stats.req++;
    return new Promise(function (resolve, reject) {
      var t0 = performance.now();
      function attempt() {
        var b = band(), w = b ? b.busy() : null;
        load(path, method, sid).then(function (res) {
          if (w) w.end();
          if (stats.log.length < 400) stats.log.push([path, method, res.status, Math.round(performance.now() - t0)]);
          resolve(res);
        }, function (e) {
          if (w) w.end();
          var bb = band();
          if (!bb) { reject(new TypeError('Failed to fetch')); return; }
          if (e && e.auth) { bb.gate(e.message || 'ログインの期限が切れました。もう一度ログインしてください。'); return; }   // 入り直すと画面を開き直す
          if (e && e.nodata) { bb.nodata(); return; }
          if (e && e.dev) { bb.dev(); return; }
          bb.fail(e, attempt, function () { reject(new TypeError('Failed to fetch')); });
        });
      }
      attempt();
    });
  }

  if (nativeFetch) {
    window.fetch = function (input, init) {
      var url = (input && typeof input === 'object' && 'url' in input) ? input.url : String(input);
      var method = String((init && init.method) || (input && typeof input === 'object' && input.method) || 'GET').toUpperCase();
      var x = exportPath(url);
      if (!x) return nativeFetch(input, init);
      if (x.query) return Promise.resolve(new Response('{"ok":false,"error":"この画面では使えません"}', { status: 404, statusText: 'Not Found', headers: { 'Content-Type': 'application/json; charset=utf-8' } }));
      if (x.bad) return Promise.resolve(resp('not found', 404, ''));
      return handle(x.path, method === 'HEAD' ? 'HEAD' : 'GET', x.sid);
    };
  }
  // ── 時間帯動向の探す欄: 当たった商品の行だけを返す（全店で探すと、数百本のファイルを全部読み分けていたのを軽くする）──
  //   元は、当たった商品の部門のファイルを全部読み、行に分けてから「当たった商品の行」だけを残す。
  //   その「残す」を、行に分ける前に、ここで同じ決め方（商品コードの欄を前後の空白を外して比べる）で先にする。残る行は元と同じ。
  //   効くのは、元の探す処理が付けた印（#pbs<番号>）のある読み込みだけ（ほかの所が同じファイルを読むときは、元のまま全部返す）。
  //   引用符のあるファイル・商品コードの欄が無いファイル・欄の数が足りない行・空の欄・指数の形の欄は、そのまま残す（元の決め方に任せる）
  var SEARCH = { id: 0, codes: null };
  function keepRows(text, codes) {
    if (text.indexOf('"') >= 0) return null;
    var nl = text.indexOf('\n'); if (nl < 0) return null;
    var head = text.slice(0, nl).replace(/^\ufeff/, '').replace(/\r$/, '').split(',');
    var ci = head.indexOf('item_code'); if (ci < 0) return null;
    var out = [text.slice(0, nl)], i = nl + 1, n = text.length;
    while (i < n) {
      var j = text.indexOf('\n', i); if (j < 0) j = n;
      var st = i, k = 0;
      while (k < ci) { var c = text.indexOf(',', st); if (c < 0 || c > j) { st = -1; break; } st = c + 1; k++; }
      if (st < 0) out.push(text.slice(i, j));
      else {
        var e = text.indexOf(',', st); if (e < 0 || e > j) e = j;
        var f = text.slice(st, e).trim();
        if (f === '' || codes.has(f) || /[eE]/.test(f)) out.push(text.slice(i, j));
      }
      i = j + 1;
    }
    return out.join('\n') + (text.charAt(n - 1) === '\n' ? '\n' : '');
  }
  // 元の探す処理から、これから読むファイルと当たった商品コードを受ける。窓口へまとめて頼み（小さく分けて同時に）、読み込みに付ける印を返す
  function searchFiles(urls, codes) {
    var paths = [];
    (urls || []).forEach(function (u) { var x = exportPath(u); if (x && x.path) paths.push(x.path); });
    SEARCH = { id: SEARCH.id + 1, codes: new Set(Array.from(codes || [], function (c) { return String(c); })) };
    var tag = '#pbs' + SEARCH.id;
    return (paths.length ? prefetch(paths) : Promise.resolve()).then(function () { return tag; }, function () { return tag; });
  }
  // ── 黙って読む口（単品分析の来客数）: 待ちの幕も「もう一度」も出さない。目次に無い物は null・札切れはログインの幕・通信の誤りは呼び手へ返す ──
  //   quietNames(元の場所, 店) → 束の名前（店を渡すと、月のファイルは「その店の行だけ」の物・無ければ全店の物）。店×月のクラスの来客数は、束の名前 tbk_s<店>_<年月> で
  function quietNames(p, st) {
    if (/^tbk_s\d{1,4}_\d{6}$/.test(p)) return window.PosReader.size(p) > 0 ? [p] : null;
    if (!PATH.test(p) || p.indexOf('..') >= 0) return null;
    var m = (st && MONTHLY.test(p) && window.PosReader.mirror(p + '#s' + st)) || window.PosReader.mirror(p);
    return m ? m.names : null;
  }
  function quietAll(list) { var s = new Set(); list.forEach(function (x) { x.names.forEach(function (n) { s.add(n); }); }); return Array.from(s); }
  function quietSize(list) { return quietAll(list).reduce(function (a, n) { return a + window.PosReader.size(n); }, 0); }
  function quiet(names, opt) {
    return ready.then(function () { return window.PosReader.fetchBytes(names, opt); }).catch(function (e) {
      if (e && e.auth && band()) band().gate(e.message || 'ログインの期限が切れました。もう一度ログインしてください。');
      throw e;
    });
  }
  function quietFetch(list) { var n = quietAll(list); return n.length ? quiet(n, { keep: false }) : Promise.resolve(); }   // まとめて窓口に頼んで控える（字に直すのは quietText で1本ずつ）
  function quietText(names) {
    return quiet(names).then(function (r) {
      if (r.missing.length) return null;
      return new Blob(names.map(function (n) { return r.bytes.get(n); })).text();
    });
  }
  window.PosShim = { ready: function () { readyRes(); }, stats: stats, store: STORE, page: PAGE, searchFiles: searchFiles, keepRows: keepRows, quietNames: quietNames, quietSize: quietSize, quietFetch: quietFetch, quietText: quietText, lossPaths: lossPaths, ahead: function (paths) { return prefetch(paths).catch(function () { /* 読むときに1本ずつ取る */ }); } };
})();
