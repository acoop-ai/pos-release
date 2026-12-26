// POS総合分析 — 単品分析に「補った日」を出す（写しで足した部品・1226a）
//   売上のデータが届いていない 店×日 を、トレジャーマートの品ごとの1日の計で補う（2026-12-24 PO「ABCは出せるってことで」）。設計＝設計\トレジャーマートの補い_設計_V1.md
//   元: tm_fill_days.csv（補う日の一覧）・tm_fill_s<店>_<年>_<月>.csv（品ごとの数）。作るのは tools\tm_fill_make.py だけ
//   決まり:
//   - POS に売上のある 店×日 には足さない。見るのは、カレンダーの元の一覧と、読んだ売上の行の2つ（どちらかにあれば補わない）＝データが届いたら、ひとりでに元の数へ戻る
//   - 品ごとの計に来客数は無い。来客数・客単価は、補った分の売上と日数を外して計算する（net）
//   - 一覧が無い・読めないときは、補いなしで今までどおり
(function () {
  'use strict';
  /* global state, EXPORT_BASE, fetchCsv, _bust, normCode, hierCodesOf, hierNameRawBase, weekdayOf, wasteShiftKey */
  var REST = 'tm', ROWS_MAX = 200000, ZERO = [0, 0, 0, 0, 0, 0, 0], WD = '日月火水木金土';
  var list = [], cand = new Map(), loading = null, FILES = new Map();   // cand: 補う 店×日（POS に無い分だけ）「YYYYMMDD|店」→ { dk, st, disc, waste }

  function isoOf(dk) { return dk.slice(0, 4) + '-' + dk.slice(4, 6) + '-' + dk.slice(6, 8); }
  function load() {
    if (!loading) loading = fetchCsv(EXPORT_BASE + '/tm_fill_days.csv').then(function (a) {
      list = a.map(function (r) { return { dk: normCode(r.date_key), st: normCode(r.store_code), disc: normCode(r.disc) === '1', waste: normCode(r.waste) === '1' }; });
    }, function () { list = []; });
    return loading;
  }
  /** カレンダーの元の一覧（日 → 店）に、補う日を足した物を返す。元は変えない。その月の一覧が読めていないときは、POS に無いと言い切れないので補わない */
  function join(idx) {
    var out = {}, months = new Set();
    for (var iso in idx) { out[iso] = idx[iso]; months.add(iso.slice(0, 7)); }
    cand = new Map();
    list.forEach(function (d) {
      var i = isoOf(d.dk);
      if (!months.has(i.slice(0, 7)) || (idx[i] && idx[i].has(d.st))) return;
      cand.set(d.dk + '|' + d.st, d);
      if (out[i] === idx[i]) out[i] = new Set(idx[i] || []);
      out[i].add(d.st);
    });
    return out;
  }
  function pick(stores, kFrom, kTo) {
    var c = new Map();
    cand.forEach(function (d, k) { if (d.dk >= kFrom && d.dk <= kTo && stores.has(d.st)) c.set(k, d); });
    return c;
  }
  function fileOf(d) { return 'tm_fill_s' + d.st + '_' + d.dk.slice(0, 4) + '_' + d.dk.slice(4, 6) + '.csv'; }
  function filesOf(c) { return Array.from(new Set(Array.from(c.values(), fileOf))).sort(); }

  // 1つのファイル → 売上の行と廃棄の行（元の画面が読む行と同じ名前の欄。tm＝補った行の印）
  function parse(text, st) {
    var L = text.split('\n'), h = L[0].replace(/^\ufeff/, '').replace(/\r$/, '').split(','), out = { s: [], w: [] };
    for (var i = 1; i < L.length; i++) {
      var v = L[i].replace(/\r$/, '').split(',');
      if (v.length !== h.length) continue;
      var o = { tm: 1, store_code: st };
      for (var k = 1; k < h.length; k++) o[h[k]] = v[k];
      (v[0] === 'w' ? out.w : out.s).push(o);
    }
    return out;
  }
  async function rowsOf(name) {
    var a = FILES.get(name), sum = 0;
    if (!a) {
      var r = await fetch(_bust(EXPORT_BASE + '/' + name), { cache: 'no-cache' });
      if (!r.ok) { console.warn('補いのファイルがありません', name); return null; }
      a = parse(await r.text(), /_s(\d+)_/.exec(name)[1]);
    }
    FILES.delete(name); FILES.set(name, a);   // 使った順に並べ、古い物から捨てる
    FILES.forEach(function (b) { sum += b.s.length; });
    while (sum > ROWS_MAX && FILES.size > 1) { var k = FILES.keys().next().value; sum -= FILES.get(k).s.length; FILES.delete(k); }
    return a;
  }

  /** 1回の「実行」の間だけ使う物。その範囲・期間に補う日が無ければ null */
  function open(stores, kFrom, kTo) {
    var c = pick(stores, kFrom, kTo), w = [], real = new Set();   // real: 一覧には無かったが、売上の行に本物があった日
    if (!c.size) return null;
    function saw(dk, st) { if (c.delete(dk + '|' + st)) real.add(dk); }
    return {
      /** POS の売上の行を見た（本物がある 店×日 は補わない） */
      saw: saw,
      /** 補う売上の行。rows＝読んだ POS の行（渡せば、本物のある日をここで外す）・dept＝1つの部門だけ・each＝1行ずつ渡す先（長い期間で行をためない） */
      sales: async function (rows, dept, each) {
        if (rows) rows.forEach(function (r) { if (+r.sales_amt) saw(normCode(r.date_key), normCode(r.store_code)); });
        var names = filesOf(c), S = window.PosShim, out = [];
        try {   // まとめて窓口に頼む（1本ずつ待たない）。ここでの誤りは、下で1本ずつ読むときに「もう一度」が出る
          await S.quietFetch(names.map(function (n) { return { names: S.quietNames(n) || [] }; }));
        } catch (e) { /* 同上 */ }
        for (var i = 0; i < names.length; i++) {
          var a = await rowsOf(names[i]);
          if (!a) { c.forEach(function (d, k) { if (fileOf(d) === names[i]) c.delete(k); }); continue; }   // ファイルが無い店と月は、補わない（「補った日」にも出さない）
          a.s.forEach(function (r) { if (c.has(r.date_key + '|' + r.store_code) && (!dept || hierCodesOf(r)[0] === dept)) { if (each) each(r); else out.push(r); } });
          a.w.forEach(function (r) { var d = c.get(wasteShiftKey(r.date_key) + '|' + r.store_code); if (d && d.waste) w.push(r); });
        }
        return out;
      },
      /** 補う廃棄の行（POS の廃棄。日は計上日のまま）。画面の廃棄にもう入っている 店×計上日 は足さない */
      waste: function () {
        var days = new Set(), have = new Set();
        w.forEach(function (r) { days.add(r.date_key); });
        (state.wasteAll || []).forEach(function (r) { if (days.has(r.date_key)) have.add(r.date_key + '|' + normCode(r.store_code)); });
        return w.filter(function (r) { return !have.has(r.date_key + '|' + r.store_code); });
      },
      /** 結果に付けるメモ。days＝数えた日。only＝本物の店が1つも無い日の数（来客数の1日平均から外す） */
      info: function (days) {
        if (!c.size) return null;
        var by = new Map(), only = 0, onlyW = ZERO.slice();
        c.forEach(function (d) { if (!by.has(d.dk)) by.set(d.dk, []); by.get(d.dk).push(d); });
        by.forEach(function (a, dk) {
          var ss = (state.dateStores || {})[isoOf(dk)], has = real.has(dk);
          if (ss) stores.forEach(function (st) { if (ss.has(st)) has = true; });
          if (days.has(dk) && !has) { only++; onlyW[weekdayOf(dk)]++; }
        });
        return { by: by, c: c, only: only, onlyW: onlyW };
      }
    };
  }

  // ── 補った分の売上と値引き（曜日ごと）を、行・合計に別に持つ ──
  function mark(x, wi, sa, da) {
    if (!x.tmS) { x.tmS = ZERO.slice(); x.tmD = ZERO.slice(); }
    x.tmS[wi] += sa; x.tmD[wi] += da;
  }
  function sum(T, g) { if (g.tmS) for (var i = 0; i < 7; i++) mark(T, i, g.tmS[i], g.tmD[i]); }
  function sum7(a) { return a.reduce(function (p, q) { return p + q; }, 0); }
  /** 補った日しか売れていない行 */
  function all(g) { return !!g.tmS && g.sales > 0 && g.sales - sum7(g.tmS) < 0.5; }
  /** 来客数・客単価に使う 売上 S・値引き D・曜日ごとの日数 wc・日数 days（補った分を外す）。gone＝補った日しか無い曜日 */
  function net(g, r) {
    var t = r.ctx && r.ctx.tm, wc = (r.ctx && r.ctx.wdCount) || [1, 1, 1, 1, 1, 1, 1], S = g.wdSales || ZERO, D = g.wdDisc || ZERO;
    if (!t) return { S: S, D: D, wc: wc, days: r.days || 1, gone: ZERO };
    var off = function (a, b) { return b ? a.map(function (v, i) { return v - b[i]; }) : a; }, wn = off(wc, t.onlyW);
    return { S: off(S, g.tmS), D: off(D, g.tmD), wc: wn, days: Math.max(1, r.days - t.only), gone: wc.map(function (n, i) { return n > 0 && wn[i] <= 0 ? 1 : 0; }) };
  }
  /** 分類の表に無い行の名前（産直をまとめた行・部門打ち） */
  function name(codes, depth) {
    if (codes[depth - 1] !== REST) return '';
    return codes[0] === '10' && codes[1] === '10' ? '産直（補った分）' : (hierNameRawBase(codes, 2) || '') + '（部門打ち）';
  }

  // ── 印と小窓 ──
  function lack(t) {
    var a = Array.from(t.c.values()), n = a.filter(function (d) { return !d.disc; }).length;
    return !n ? '' : n === a.length ? '・値引きの数なし' : '・一部は値引きの数なし';
  }
  /** 値引きの数が1つも無い結果（0% と書くと、値引きが無かったと読めてしまう） */
  function noDisc(r) { var t = r.ctx && r.ctx.tm; return !!t && all(r.total) && Array.from(t.c.values()).every(function (d) { return !d.disc; }); }
  function label(r) { var t = r.ctx && r.ctx.tm; return t ? '補った日 ' + t.by.size + '日' + lack(t) : ''; }
  /** 紙と Excel に書く字 */
  function paper(r) { return r.ctx && r.ctx.tm ? '・' + label(r) + '（来客数・客単価には入れていません）' : ''; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function html(r) {
    var t = r.ctx.tm, a = Array.from(t.c.values()), row = function (x, y) { return '<tr><th>' + x + '</th><td>' + y + '</td></tr>'; };
    var nm = function (d) { var s = state.stores[d.st]; return esc((s && s.name) || '店舗' + d.st); };
    var md = function (dk) { return +dk.slice(4, 6) + '/' + +dk.slice(6); };
    var no = ['来客数・客単価'];
    if (a.some(function (d) { return !d.disc; })) no.push('首都圏の店の値引き');
    a.filter(function (d) { return !d.waste; }).forEach(function (d) { no.push(md(d.dk) + ' ' + nm(d) + 'の廃棄'); });
    var ys = new Set(a.map(function (d) { return d.dk.slice(0, 4); })).size > 1;
    return '<p class="av-tm-p">売上のデータが届いていない日を、トレジャーマートの1日の計で補っています。</p><table class="av-help">' +
      row('入っていない数', no.join('・')) + row('産直', '1行にまとめています') + row('データが届くと', '自動で元の数に替わります') + '</table>' +
      '<table class="av-help av-tm-days">' + Array.from(t.by.keys()).sort().map(function (dk) {
        var s = t.by.get(dk).slice().sort(function (p, q) { return window.PosOrder.storeCmp({ code: p.st }, { code: q.st }); });
        return row((ys ? dk.slice(0, 4) + '/' : '') + md(dk) + '（' + WD[weekdayOf(dk)] + '）', s.map(nm).join('・'));
      }).join('') + '</table>';
  }
  /** カレンダーの1日に印を付ける */
  function cal(e, iso, stores) {
    var k = iso.replace(/-/g, '');
    if (!pick(stores, k, k).size) return;
    e.classList.add('av-tmday'); e.title = '補った日（売上のデータが届いていない店を、トレジャーマートの数で補っています）';
  }

  window.AbcFill = {
    load: load, join: join, open: open, mark: mark, sum: sum, all: all, net: net, name: name, cal: cal, html: html, label: label, paper: paper, noDisc: noDisc,
    any: function (stores, kFrom, kTo) { return pick(stores, kFrom, kTo).size > 0; },
    paths: function (stores, kFrom, kTo) { return filesOf(pick(stores, kFrom, kTo)); },
    /** 「廃棄を外した日」のお知らせの元から、廃棄を補った 店×日 を外す */
    wasteEx: function (ctx) {
      var a = state.wasteEx || [], t = ctx && ctx.tm;
      return t ? a.filter(function (r) { var d = t.c.get(normCode(r.sale_date) + '|' + normCode(r.store_code)); return !(d && d.waste); }) : a;
    }
  };
})();
