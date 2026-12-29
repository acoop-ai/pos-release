// POS総合分析 — 単品分析の「見方」（写しで足した部品）: 指標の切り替え（点数・売上高・来客数・客単価）・見出し・お知らせの1行・「?」の小窓
//   元の画面（item_abc_ui.html の写し）から呼ばれる所は、tools\copy_8080_ui.py の EDITS だけ。順位と A/B/C の決め方（売上高の累積）には触らない
//   来客数の決まり: 商品の行＝商品のファイルの来客数／合計・まとめた行＝その分類そのものを数えたファイル（店・部門・中分類・小分類・クラス）。
//     🔴 商品や分類の来客数を足し算しない（同じお客さまを重ねて数える）。元の数が無い所は「—」とわけを出す
//   守り: 外から来た字（店・分類の名前）は textContent で入れる。innerHTML に入れるのは、ここで作った字と数だけ
(function () {
  'use strict';
  /* global EXPORT_BASE, _bust, state, HIER, fmtQ, fmtJPY, fmtPct, valByAgg, rateClass, defThr, rangeLabel, levelLabel, scopeStores, weekdayOf, hierDepthOfLevel, renderResult, normCode, WD_ORDER, syncMainHeight, hierReadFilters, runAnalysis, parseCsv, _bust, showWdOverlay, hideWdOverlay, _wdCurKey:writable */
  var KEY = 'pos_abc_metric_v1', ORDER = ['qty', 'sales', 'cust', 'unit'];
  var NAMES = { qty: '点数', sales: '売上高', cust: '来客数', unit: '客単価' };
  var WHY = {
    multi: '2つ以上の分類を合わせた来客数は出せません（同じお客さまを重ねて数えるため）',
    part: '絞り込んだ分だけの来客数は出せません（同じお客さまを重ねて数えるため）',
    none: '小分類ごとの来客数は、まだ届いていません',
    gap: '来客数の元の数が無い日・分類があります',
    big: '範囲か期間が広く、クラスごとの来客数は出せません（店か期間を絞ると出ます）',
    tm: '補った日の来客数は、元の数がありません',
    load: '来客数を読んでいます',
    err: '来客数を読めませんでした。もう一度押すと読み直します'
  };
  var ZERO = [0, 0, 0, 0, 0, 0, 0];
  var M = 'qty', lastRun = null, SRC = new Map(), curR = null, waits = [], drawn = { r: null, agg: '', note: '' };
  try { var m0 = localStorage.getItem(KEY); if (NAMES[m0]) M = m0; } catch (e) { M = 'qty'; }

  function $(id) { return document.getElementById(id); }
  function E(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function sum7(a) { var s = 0; for (var i = 0; i < 7; i++) s += a[i] || 0; return s; }
  function isGrp(g) { return typeof g.key === 'string' && g.key.indexOf('__grp__') === 0; }
  // 「実行」を押したときの期間（押した後に期間を替えても、出ている表の期間のまま）
  function qOf(r) { if (!r.avq) r.avq = lastRun || { from: '', to: '', kFrom: '', kTo: '' }; return r.avq; }

  // ── 来客数: 行ごとに、どのファイルの・どの分類の数を使うか ──
  // 絞り込み: いちばん深い段と、それが1つに決まっていればその分類の道筋（部門からのコード）
  function filterInfo(flt) {
    var p = (flt && flt.path) || [], max = 0, node = [];
    for (var i = 0; i < p.length; i++) if (p[i]) { max = i + 1; node = p.slice(0, max); }
    ((flt && flt.selIn) || []).forEach(function (s) {
      var d = s[0] + 1; if (d < max) return;
      max = d; node = s[1].length === 1 ? [p[0]].concat(s[1][0].split('|')) : null;
    });
    return { max: max, node: node };
  }
  function kindOf(depth) {
    if (depth === HIER.levels.length) return 'class';
    return depth === 0 ? 'store' : depth === 1 ? 'dept' : depth === 2 ? 'cat' : depth === 3 ? 'sub' : '';
  }
  function nodeOf(g, r) {
    var f = filterInfo(r.ctx && r.ctx.flt), path, depth;
    if (g === r.total) {
      if (!f.node) return { why: 'multi' };
      path = f.node; depth = f.max;
    } else {
      path = g.path || []; depth = isGrp(g) ? path.length : hierDepthOfLevel(r.level);
      if (f.max > depth) return { why: 'part' };
    }
    var k = kindOf(depth);
    return k ? { kind: k, key: path.slice(0, depth).join('|') } : { why: 'none' };
  }
  function srcKey(r, kind) { var q = qOf(r); return [kind, r.ctx.scope, q.kFrom, q.kTo].join('|'); }
  function zero(g) { g.pbw = { cust: ZERO.slice(), dcust: ZERO.slice(), ok: true }; return { c: g.pbw.cust }; }
  /** その行の来客数（日曜〜土曜の7つ）。出せないときは why */
  function custOf(g) {
    var r = state.result;
    if (g.pbw) return g.pbw.ok ? { c: g.pbw.cust } : { why: 'gap' };
    if (window.AbcFill.all(g)) return { why: 'tm' };   // 補った日しか売れていない（1226a）
    if (r.level === 'item' && g !== r.total && !isGrp(g)) return zero(g);   // 期間に1つも売れていない商品（廃棄だけ）
    var n = nodeOf(g, r);
    if (n.why) return n;
    var s = SRC.get(srcKey(r, n.kind));
    if (!s || s.st === 'load') return { why: 'load' };
    if (s.st !== 'ok') return { why: s.st };
    var x = s.by.get(n.key);
    if (!x) return g.sales > 0 ? { why: 'gap' } : zero(g);
    g.pbw = { cust: x.cust, dcust: x.dcust, ok: true };   // 曜日のカード（PosWeek）も同じ数を使う
    return { c: x.cust };
  }

  // ── 来客数のファイルを読む（待ちの幕を出さない・表は使えるまま）──
  function unq(v) { return v && v.charCodeAt(0) === 34 ? v.replace(/^"+|"+$/g, '') : (v || ''); }
  var wdMemo = new Map();
  function wdOf(dk) { var w = wdMemo.get(dk); if (w === undefined) { w = weekdayOf(dk); wdMemo.set(dk, w); } return w; }
  function breath() { return new Promise(function (z) { setTimeout(z, 0); }); }
  // 1つのファイルを、分類ごと・曜日ごとに足す（足すのは時間と日と店だけ＝同じ分類の中）。要る列が無ければ false
  //   画面を止めないよう、20 ミリ秒ごとに手を離す。結果が替わっていたらやめる（job.alive）
  //   fix＝店と年月が中に無い物（店×月のクラスの束: day,hour,cls2〜5_code,cust_cnt,discount_cust）の、店と年月
  async function fold(text, job, fix) {
    var q = job.q, nl = text.indexOf('\n'); if (nl < 0) return true;
    var head = text.slice(0, nl).replace(/^\ufeff/, '').replace(/\r$/, '').split(',').map(unq);
    var iD = head.indexOf(fix ? 'day' : 'date_key'), iS = head.indexOf('store_code'), iC = head.indexOf('cust_cnt'), iX = head.indexOf('discount_cust');
    var ic = job.cols.map(function (c) { return head.indexOf(c); });
    if (iD < 0 || (iS < 0 && !fix) || iC < 0 || ic.some(function (i) { return i < 0; })) return false;
    var i = nl + 1, n = text.length, c = 0, t0 = performance.now(), raw = iD === 0 && !fix;
    while (i < n) {
      if ((++c & 511) === 0 && performance.now() - t0 > 20) { await breath(); if (!job.alive()) return true; t0 = performance.now(); }
      var j = text.indexOf('\n', i); if (j < 0) j = n;
      var a = i; i = j + 1;
      if (raw && text.charCodeAt(a) !== 34) { var d0 = text.slice(a, a + 8); if (d0 < q.kFrom || d0 > q.kTo) continue; }
      if (j > a && text.charCodeAt(j - 1) === 13) j--;
      if (j <= a) continue;
      var v = text.slice(a, j).split(',');
      var dk = (fix ? fix.ym : '') + normCode(unq(v[iD])), st = fix ? fix.st : normCode(unq(v[iS]));
      if (dk < q.kFrom || dk > q.kTo || !job.stores.has(st)) continue;
      job.days.add(dk + '|' + st);
      var key = '';
      for (var k = 0; k < ic.length; k++) key += (k ? '|' : '') + normCode(unq(v[ic[k]]));
      var x = job.by.get(key);
      if (!x) { x = { cust: ZERO.slice(), dcust: ZERO.slice() }; job.by.set(key, x); }
      var w = wdOf(dk);
      x.cust[w] += +unq(v[iC]) || 0;
      if (iX >= 0) x.dcust[w] += Math.abs(+unq(v[iX]) || 0);
    }
    return true;
  }
  // 店×日が欠けていないか（カレンダーと同じ、全店の来店の一覧と比べる）
  function covered(stores, q, days) {
    var idx = state.dateStores;
    if (!idx) return true;
    for (var iso in idx) {
      var dk = iso.slice(0, 4) + iso.slice(5, 7) + iso.slice(8, 10);
      if (dk < q.kFrom || dk > q.kTo) continue;
      var it = idx[iso].values(), s;
      while (!(s = it.next()).done) if (stores.has(s.value) && !days.has(dk + '|' + s.value)) return false;
    }
    return true;
  }
  // 読むのは、縮めた大きさで 30MB まで（広すぎる範囲・期間では、待たせずにわけを出す）
  var READ_MAX = 30e6;
  /** クラスは、2店からは全店を月に1本にまとめた物（束づくりが数え終えた月だけある）を先に見る。無い・日が足りないときは、店ごとの束（1228b） */
  async function collect(r, kind) {
    if (kind === 'class' && scopeStores(r.ctx.scope).size > 1) {
      var a = await gather(r, kind, 'cust_cls_all_');
      if (a !== 'none' && a !== 'gap') return a;
    }
    return gather(r, kind, kind === 'sub' ? 'cust_sub_all_' : '');
  }
  async function gather(r, kind, all) {
    var q = qOf(r), S = window.PosShim, list = [], lack = 0, stores = scopeStores(r.ctx.scope);
    var one = stores.size === 1 ? Array.from(stores)[0] : '';
    var depth = kind === 'store' ? 0 : kind === 'dept' ? 1 : kind === 'cat' ? 2 : kind === 'sub' ? 3 : HIER.levels.length;
    var job = { q: q, stores: stores, by: new Map(), days: new Set(), cols: HIER.levels.slice(0, depth).map(function (l) { return l.code; }), alive: function () { return state.result === r; } };
    ((state.manifest && state.manifest.months) || []).forEach(function (m) {
      if (m.ym < q.kFrom.slice(0, 6) || m.ym > q.kTo.slice(0, 6)) return;
      var f = m.files && m.files['cust_' + kind], x;
      if (all) { x = S.quietNames(all + m.ym.slice(0, 4) + '_' + m.ym.slice(4, 6) + '.csv'); if (x) list.push({ names: x, fix: null }); else lack++; }
      else if (kind === 'class') stores.forEach(function (st) { x = S.quietNames('tbk_s' + st + '_' + m.ym); if (x) list.push({ names: x, fix: { st: st, ym: m.ym } }); });
      else if (typeof f === 'string') { x = S.quietNames(f, one); if (x) list.push({ names: x, fix: null }); }   // 目次に無い物は飛ばす（足りない日は covered で分かる）
    });
    if (all && (!list.length || (lack && kind === 'class'))) return 'none';   // まとめた物が無い
    if (S.quietSize(list) > READ_MAX) return 'big';
    await S.quietFetch(list);
    for (var i = 0; i < list.length && job.alive(); i++) {
      var t = await S.quietText(list[i].names);
      if (t !== null && !(await fold(t, job, list[i].fix))) return 'gap';   // 分類の列が無い古い形
      await breath();
    }
    if (!job.alive()) return 'stale';
    return covered(stores, q, job.days) ? job.by : 'gap';
  }
  function ensure(r, kind) {
    var k = srcKey(r, kind);
    if (SRC.has(k)) return;
    var s = { st: 'load', by: null };
    SRC.set(k, s);
    while (SRC.size > 12) SRC.delete(SRC.keys().next().value);
    collect(r, kind).then(function (by) {
      if (by === 'stale') { if (SRC.get(k) === s) SRC.delete(k); return; }   // 途中で結果が替わった＝読みかけの数は使わない
      if (typeof by === 'string') s.st = by; else { s.by = by; s.st = 'ok'; }
      refresh(r);
    },
      function (e) { console.warn('来客数', kind, e && e.message); s.st = 'err'; refresh(r); });
  }
  function refresh(r) {
    var w = waits; waits = [];
    if (state.result !== r) return;
    if (M === 'cust' || M === 'unit') repaint(r);   // 開いているグラフも、ここで描き直される（after）
    else { paintBanner(r); w.forEach(function (fn) { fn(); }); }
  }
  // ── 開いているグラフ（曜日のカード）: 数・集計・ABC の付け方・条件を替えても閉じない。同じ行のまま描き直す（1225a）──
  /** 押した所が、替えるための場所（4つの数・見方の行・左の欄）なら、「外を押した」にしない。押した釦は描き直しで外れるので、押した時の道筋で見る */
  function keep(e) {
    return (e.composedPath ? e.composedPath() : []).some(function (n) { return n.id === 'totalBanner' || n.id === 'avView' || !!(n.classList && n.classList.contains('side')); });
  }
  function redrawCard(r) {
    var el = $('wdOverlay'), k = _wdCurKey, g = null, i;
    if (k === null || !el || el.style.display !== 'block') return;
    var nm = (el.querySelector('.wt') || {}).textContent;
    if (k === r.total.key) g = r.total;
    else if (String(k).indexOf('__grp__') === 0) (r.grouped || []).forEach(function (x) { if (x.agg.key === k) g = x.agg; });
    else for (i = 0; i < r.rows.length && !g; i++) if (r.rows[i].key === k && String(r.rows[i].name || '') === nm) g = r.rows[i];
    if (!g) { hideWdOverlay(); return; }   // 新しい一覧に、その行が無い
    var L = el.style.left, T = el.style.top;
    _wdCurKey = null; showWdOverlay(g, 0, 0); el.style.left = L; el.style.top = T;
  }
  /** 曜日のカードから: 来客数を出せないわけ（出せれば空）。まだ読んでいなければ読み始めて、届いたら cb を呼ぶ */
  function need(g, cb) {
    var r = state.result, x = custOf(g);
    if (!x.why) return '';
    if (x.why === 'load') { waits.push(cb); ensure(r, nodeOf(g, r).kind); }
    return WHY[x.why];
  }

  // ── 商品のファイル（時間ごとの行）を、1日1行にまとめて読む・同じ部門の間は読み直さない（1225a）──
  //   元の数え方（runItemLevel）は時間を使わない。同じ日・店・商品・名前・分類の行を先に足しておくと、行が 1/4 ほどになり、数は同じ
  //   足し方は元の数え方に合わせる: 点数・売上・来客数＝そのまま（返品はマイナス・1229a）／値引き・値引き点数・値引き客＝絶対値。形が違う行・ファイルは、元の読み方のまま渡す
  var ROWS = new Map(), ROWS_MAX = 300000, NUMS = 'sales_qty,sales_amt,discount_amount,cust_cnt,discount_qty,discount_cust';
  function byDay(text) {
    var nl = text.indexOf('\n'); if (nl < 0) return null;
    var hs = text.slice(0, nl).replace(/\r$/, ''), head = hs.split(','), n = head.length - 8;   // 日・時・（店〜分類の n 列）・数の6列
    if (n < 1 || head[0] !== 'date_key' || head[1] !== 'hour' || head.slice(-6).join(',') !== NUMS || hs.indexOf('"') >= 0) return null;
    var ids = head.slice(2, 2 + n), out = [], day = '', map = null, i = nl + 1, len = text.length, p = [0, 0, 0, 0, 0, 0];
    while (i < len) {
      var e = text.indexOf('\n', i); if (e < 0) e = len;
      var a = i, z = e; i = e + 1;
      if (z > a && text.charCodeAt(z - 1) === 13) z--;
      if (z <= a) continue;
      var c0 = text.indexOf(',', a), c1 = text.indexOf(',', c0 + 1), q = z, k;
      for (k = 5; k >= 0 && q > c1; k--) { q = text.lastIndexOf(',', q - 1); p[k] = q; }
      if (c0 < 0 || c1 < 0 || k >= 0 || q <= c1) return null;   // 欄の数が足りない行がある
      if (day === '' || !text.startsWith(day, a) || c0 - a !== day.length) { day = (' ' + text.slice(a, c0)).slice(1); map = new Map(); }
      var id = text.slice(c1 + 1, q), x = map.get(id);
      if (!x) {
        id = (' ' + id).slice(1);   // 大きな元の字を抱えたままにしない
        var v = id.split(',');
        if (v.length !== n || id.indexOf('"') >= 0) return null;   // 名前に , や " のある行がある
        x = { date_key: day };
        for (k = 0; k < n; k++) x[ids[k]] = v[k];
        x.sales_qty = 0; x.sales_amt = 0; x.discount_amount = 0; x.cust_cnt = 0; x.discount_qty = 0; x.discount_cust = 0;
        map.set(id, x); out.push(x);
      }
      x.sales_qty += parseFloat(text.slice(p[0] + 1, p[1])) || 0;
      x.sales_amt += parseFloat(text.slice(p[1] + 1, p[2])) || 0;
      x.discount_amount += Math.abs(parseFloat(text.slice(p[2] + 1, p[3])) || 0);
      if (p[4] === p[3] + 1) x.cust_cnt = ''; else if (x.cust_cnt !== '') x.cust_cnt += +text.slice(p[3] + 1, p[4]) || 0;   // 来客数の無い行が1つでもあれば「無い」のまま
      x.discount_qty += Math.abs(parseFloat(text.slice(p[4] + 1, p[5])) || 0);
      x.discount_cust += Math.abs(+text.slice(p[5] + 1, z) || 0);
    }
    return out;
  }
  async function itemRows(url) {
    var a = ROWS.get(url), sum = 0;
    if (!a) {
      var r = await fetch(_bust(url), { cache: 'no-cache' });
      if (!r.ok) throw new Error('fetch ' + url + ': ' + r.status);
      var t = await r.text();
      a = byDay(t) || parseCsv(t);
    }
    ROWS.delete(url); ROWS.set(url, a);   // 使った順に並べ、古い物から捨てる（行の数の合計で決める）
    ROWS.forEach(function (b) { sum += b.length; });
    while (sum > ROWS_MAX && ROWS.size) { var k = ROWS.keys().next().value; sum -= ROWS.get(k).length; ROWS.delete(k); }
    return a;
  }

  // ── 部門〜クラスの売上の行（1229a）: 期間の月のファイルだけを読んで、1行ずつ渡す。読めたら true・その月の物が無ければ false（元の読み方へ）──
  //   合わせて 60 万行（全店の1か月と、店いくつか）までは控える＝見る単位・分類を替えたり、範囲を行き来したりしたときに読み直さない
  var LOSS = new Map(), LOSS_KEEP = 600000, LCOL = ['date_key', 'store_code', 'cls2_code', 'cls3_code', 'cls4_code', 'cls5_code', 'sales_qty', 'sales_amt', 'discount_amount'];
  async function lossRows(stores, kFrom, kTo, each) {
    var S = window.PosShim, list = Array.from(stores), paths = HIER.isNew ? S.lossPaths(list, kFrom, kTo) : null;
    if (!paths) return false;
    var key = kFrom + '|' + kTo + '|' + list.slice().sort().join() + '|' + paths.join(), keep = [], sum = 0, i;
    if (LOSS.has(key)) { keep = LOSS.get(key); LOSS.delete(key); LOSS.set(key, keep); keep.forEach(each); return true; }
    await S.ahead(paths);   // まとめて窓口に頼む（1本ずつ待たない）
    for (i = 0; i < paths.length; i++) {
      var r = await fetch(_bust(EXPORT_BASE + '/' + paths[i]), { cache: 'no-cache' });
      if (!r.ok) throw new Error('売上のファイルを読めませんでした（' + paths[i] + '）');
      var t = await r.text(), n = t.length, p = t.indexOf('\n');
      if (t.slice(0, p < 0 ? n : p).replace(/\r$/, '') !== LCOL.join()) throw new Error('売上のファイルの形が違います（' + paths[i] + '）');
      while (p >= 0 && p + 1 < n) {
        var a = p + 1, e = t.indexOf('\n', a); p = e;
        var dk = t.slice(a, a + 8); if (dk < kFrom || dk > kTo) continue;
        var v = t.slice(a, e < 0 ? n : e).split(','); if (!stores.has(v[1])) continue;
        var x = { date_key: dk, store_code: v[1], cls2_code: v[2], cls3_code: v[3], cls4_code: v[4], cls5_code: v[5], sales_qty: +v[6] || 0, sales_amt: +v[7] || 0, discount_amount: +v[8] || 0 };
        each(x);
        if (keep && keep.push(x) > LOSS_KEEP) keep = null;
      }
    }
    if (keep) LOSS.set(key, keep);
    LOSS.forEach(function (b) { sum += b.length; });
    while (sum > LOSS_KEEP) { var k = LOSS.keys().next().value; sum -= LOSS.get(k).length; LOSS.delete(k); }   // 使った順に、古い物から捨てる
    return true;
  }

  // ── 表の字 ──
  function per(v, idx, days) {
    var wc = days || (state.result.ctx && state.result.ctx.wdCount) || [1, 1, 1, 1, 1, 1, 1];
    return state.agg === 'avg' ? (wc[idx] > 0 ? v / wc[idx] : 0) : v;
  }
  function mark(why) { return why === 'load' ? '…' : '—'; }
  /** 曜日の列の1マス（idx＝日曜0〜土曜6） */
  function cell(g, idx) {
    if (M === 'qty') return fmtQ(per((g.wd && g.wd[idx]) || 0, idx));
    if (M === 'sales') return fmtJPY(per((g.wdSales && g.wdSales[idx]) || 0, idx));
    var x = custOf(g);
    if (x.why) return mark(x.why);
    var n = window.AbcFill.net(g, state.result);   // 補った日を外した売上と日数
    if (M === 'cust') return n.gone[idx] ? '—' : fmtQ(per(x.c[idx], idx, n.wc));
    return x.c[idx] > 0 ? fmtJPY((n.S[idx] || 0) / x.c[idx]) : '—';
  }
  function total(g, m) {
    if (m === 'qty') return fmtQ(valByAgg(g.qty));
    if (m === 'sales') return fmtJPY(valByAgg(g.sales));
    var x = custOf(g);
    if (x.why) return mark(x.why);
    var c = sum7(x.c), n = window.AbcFill.net(g, state.result);
    if (m === 'cust') return fmtQ(state.agg === 'avg' ? c / n.days : c);
    return c > 0 ? fmtJPY((g.tmS ? sum7(n.S) : g.sales) / c) : '—';
  }
  /** 曜日の列の右の1列。来客数・客単価のときはその数、ほかは点数（売上高はすぐ右の列に出ている） */
  function sumKey() { return M === 'cust' || M === 'unit' ? M : 'qty'; }

  // ── 見出し・4つの数（押すと曜日の列が替わる）・ロス ──
  // 見出しの期間は短く（今年の中なら年を書かない。年まで入った期間は左の欄と紙にある）
  function md(a, b) {
    var f = function (s, y) { var p = String(s || '').split('-'); return (y ? p[0] + '/' : '') + (+p[1]) + '/' + (+p[2]); };
    var ya = String(a).slice(0, 4), yb = String(b).slice(0, 4), y = ya !== yb || ya !== String(new Date().getFullYear());
    return a === b ? f(a, y) : f(a, y) + '〜' + f(b, ya !== yb);
  }
  function title(r, modeNote) {
    drawn.note = modeNote || '';
    var h = $('rankTitle'), q = qOf(r);
    var agg = state.agg === 'avg' ? '1日平均' : '期間合計';
    h.textContent = rangeLabel(r.ctx);
    h.appendChild(E('span', 'av-sub', levelLabel(r.level) + ' ' + r.rows.length + '件'));
    h.appendChild(E('span', 'av-sub av-scr', '・' + md(q.from, q.to) + '（' + r.days + '日）'));   // 画面だけ（紙は年まで入った期間）
    h.appendChild(E('span', 'av-sub av-paper', '・' + q.from + '〜' + q.to + '（' + r.days + '日）・' + agg + '・曜日の列＝' + NAMES[M] + (modeNote || '') + window.AbcFill.paper(r)));   // 紙だけ（画面では、すぐ下の切り替えで分かる）
    var tm = window.AbcFill.label(r), b;
    if (tm) { b = E('button', 'av-chip av-tm av-scr', tm); b.type = 'button'; b.id = 'avTm'; h.appendChild(b); }   // 押すと、どの日・どの店かの小窓（1226a）
  }
  function banner(r) {
    var T = r.total, U = { qty: '', sales: '円', cust: '人', unit: '円' };
    var tile = function (l, v, c) { return '<div class="tb-tile ' + (c || '') + '"><div class="tb-lbl">' + l + '</div><div class="tb-val">' + v + '</div></div>'; };
    var btns = ORDER.map(function (k) {
      var v = total(T, k), x = k === 'cust' || k === 'unit' ? custOf(T) : {};
      return '<button type="button" data-m="' + k + '" aria-pressed="' + (k === M) + '"' + (x.why ? ' title="' + WHY[x.why] + '"' : '') + '><span class="tb-lbl">' + NAMES[k] +
        '</span><span class="tb-val">' + v + (/\d/.test(v) && U[k] ? '<small>' + U[k] + '</small>' : '') + '</span></button>';
    }).join('');
    return '<div class="av-metrics" role="group" aria-label="曜日の列に出す数">' + btns + '</div><div class="tb-grid">' +
      tile('ロス率', fmtPct(T.lossRate), 'tb-big ' + (rateClass(T.lossRate, 'loss', defThr()) || '')) +
      tile('ロス額', fmtJPY(valByAgg(T.loss)) + '<small>円</small>', '') +
      tile('値引率', window.AbcFill.noDisc(r) ? '—' : fmtPct(T.discRate), 'av-disc') + tile('廃棄率', fmtPct(T.wasteRate), 'av-waste') + '</div>';
  }
  function paintBanner(r) { var tb = $('totalBanner'); if (tb && tb.style.display !== 'none') tb.innerHTML = banner(r); }

  // 来客数・客単価を選んだとき、出せない行があれば、わけを1行で
  function paintWhy(r) {
    var el = $('avWhy'); if (!el) return;
    var set = [];
    if (M === 'cust' || M === 'unit') {
      var add = function (g) { if (!g) return; var w = custOf(g).why; if (w && set.indexOf(w) < 0) set.push(w); };
      add(r.total); (r.grouped || []).forEach(function (x) { add(x.agg); }); r.rows.slice(0, 1000).forEach(add);
      if (set.length > 1) set = set.filter(function (w) { return w !== 'load'; });
    }
    var t = set.map(function (w) { return WHY[w]; });
    if ((M === 'cust' || M === 'unit') && r.ctx && r.ctx.tm && !window.AbcFill.all(r.total)) t = [NAMES[M] + 'は、補った日を除いた数です'].concat(t.filter(function (x) { return x !== WHY.tm; }));
    el.textContent = t.join('／');
    el.hidden = !t.length;
  }
  function paintCls(r) {
    var b = $('avCls'), h = r.ctx && r.ctx.clsHidden, n = r.ctx && r.ctx.clsNoRank, t = [];
    if (!b) return;
    if (h) t.push('一覧に出さない分類 ' + h.n + '件');
    if (n) t.push('順位の対象外 ' + n.n + '件');
    b.textContent = t.join('・'); b.hidden = !t.length;
  }
  /** 表を描いた後（元の renderResult の最後）: 要る来客数を裏で読み始める */
  // 1列に並ぶ幅（スマホ）では、結果が欄の下に出て見えないので、結果の頭まで送る
  function toResult() {
    setTimeout(function () {
      var s = document.querySelector('.side'), c = $('rankCard'); if (!s || !c) return;
      var a = s.getBoundingClientRect(), b = c.getBoundingClientRect();
      if (b.top >= a.bottom - 1 && b.top > innerHeight * 0.4) window.scrollTo(0, scrollY + b.top - 44);
    }, 0);
  }
  function after(r) {
    if (r !== curR) {   // お知らせを開く・結果の頭まで送るのは、「実行」を押したときだけ（部門を替えるたびに動かさない）
      curR = r; var ln = $('legacyNote');
      if (!auto.on) { if (ln && $('avNotes') && ln.style.display !== 'none' && ln.textContent) $('avNotes').open = true; toResult(); }
    }
    drawn.r = r; drawn.agg = state.agg;
    paintCls(r); paintWhy(r);
    var kinds = {}, want = function (g) { if (!g || g.pbw || window.AbcFill.all(g)) return; var n = nodeOf(g, r); if (n.kind) kinds[n.kind] = 1; };
    want(r.total);                       // 合計の来客数・客単価は、いつも出す
    if (M === 'cust' || M === 'unit') {   // まとめた行・分類の行は、選んだときだけ読む
      (r.grouped || []).forEach(function (x) { want(x.agg); });
      if (r.level !== 'item') r.rows.slice(0, 1).forEach(want);
    }
    Object.keys(kinds).forEach(function (k) { ensure(r, k); });
    redrawCard(r);
  }
  /** 数だけを替える: 行はそのままで、曜日の7列と右の1列の字だけを書き替える（1000行の表を作り直すと 1 秒を超える）。表がまだ無ければ元の作り方で */
  function repaint(r) {
    var t = $('tbl'), b = t && t.tBodies[0], h = t && t.tHead && t.tHead.rows[0], tr, d, g, i, c;
    if (drawn.r !== r || drawn.agg !== state.agg || !b || !b.rows.length || !h || h.cells.length !== 15) { renderResult(); return; }
    var w = $('avWhy'), was = w && w.hidden;
    title(r, drawn.note); paintBanner(r);
    h.cells[10].textContent = NAMES[sumKey()];
    for (tr = b.rows[0]; tr; tr = tr.nextElementSibling) {
      d = tr.dataset;
      g = d.total === '1' ? r.total : d.grp ? (r.grouped[+d.grp] || {}).agg : d.ri ? r.rows[+d.ri] : null;
      if (!g) continue;
      for (i = 0, c = tr.cells[3]; i < 7; i++, c = c.nextElementSibling) c.textContent = cell(g, WD_ORDER[i]);
      c.textContent = total(g, sumKey());
    }
    after(r);
    if (w && w.hidden !== was) syncMainHeight();   // 表の枠の高さが変わるのは、わけの1行が出た・消えたときだけ
  }
  function set(m, focus) {
    if (!NAMES[m]) return;
    var r = state.result;
    SRC.forEach(function (s, k) { if (s.st === 'err') SRC.delete(k); });   // 読めなかった物は、押し直しで読み直す
    M = m;
    try { localStorage.setItem(KEY, m); } catch (e) { /* 覚えられない端末でも、いまは切り替わる */ }
    if (window.PosWeek && window.PosWeek.set) window.PosWeek.set(m);
    if (r) repaint(r);
    if (focus) { var b = document.querySelector('#totalBanner [data-m="' + m + '"]'); if (b) b.focus({ preventScroll: true }); }
  }

  // ── 一度「実行」した後は、部門・分類・見るレベルを替えるだけで一覧も替わる（1225a）──
  //   範囲と期間は読む量が増えるので、替えても走らせない（「実行」を目立たせて待つ）。元の画面の saveFilters（どの欄を替えても通る所）から changed が呼ばれる
  var auto = { t: 0, at: 0, key: 0, on: false, was: null };
  var FAR = '範囲・期間を替えました。「分析を実行」を押すと更新します';
  function val(id) { return ($(id) || {}).value || ''; }
  function cond() {
    var f = hierReadFilters(), lv = val('level');
    return { scope: val('scope'), from: val('dateFrom'), to: val('dateTo'), level: lv, flt: f, pick: JSON.stringify([lv, f]) };
  }
  function later(ms) { clearTimeout(auto.t); auto.t = setTimeout(tick, ms); }
  // 矢印キーで部門を送っている間は、止まるまで待つ（通り過ぎる部門まで読まない）
  function changed() { if (!lastRun) return; auto.at = performance.now(); later(auto.at - auto.key < 200 ? 400 : 50); }
  function needRun(on) {
    var b = $('runBtn'), s = $('status'); if (!b || !s) return;
    b.classList.toggle('av-need', on);
    if (on && s.textContent !== FAR) { auto.was = s.textContent; s.textContent = FAR; }
    else if (!on && s.textContent === FAR) s.textContent = auto.was || '';
  }
  function listOpen() { return Array.prototype.some.call(document.querySelectorAll('.msel-pop'), function (p) { return p.offsetParent !== null; }); }
  function tick() {
    var c = cond(), far = c.scope !== lastRun.scope || c.from !== lastRun.from || c.to !== lastRun.to;
    if (state._running) return;   // 走っている間の変更は、終わったとき（ran）にもう一度見る
    needRun(far);
    if (far || c.pick === lastRun.pick) return;
    if (listOpen() && performance.now() - auto.at < 600) { later(100); return; }   // 一覧を開いて Ctrl＋クリックで選んでいる間は、手が止まってから
    if (c.level === 'item' && !c.flt.dept) { $('status').textContent = '「商品」は、部門を選ぶと出ます'; return; }
    auto.on = true;
    runAnalysis();
  }
  /** 実行が終わった（自動でも「実行」でも） */
  function ran() {
    auto.on = false;
    var es = $('emptyState');
    if (es && es.style.display !== 'none' && _wdCurKey !== null) hideWdOverlay();   // 出す一覧が無い
    changed();
  }

  // ── お知らせ（元の6つの箱）を1行にまとめる。件数と種類はいつも見える・押すと中身 ──
  var KINDS = { legacyNote: '古い形のデータ', dataGapNote: 'データの欠け', wasteExclNote: '廃棄を外した日', wasteOverrideNote: '廃棄の補正', nameSplitNote: '商品名の違い', blankNameNote: '商品名なし' };
  function paintNotes() {
    var box = $('avNotes'); if (!box) return;
    var on = Object.keys(KINDS).filter(function (id) { var e = $(id); return e && e.style.display !== 'none' && e.textContent.trim(); });
    box.hidden = !on.length;
    $('avNotesN').textContent = '⚠ お知らせ ' + on.length + '件';
    $('avNotesK').textContent = on.map(function (id) { return KINDS[id]; }).join('・');
  }

  // ── 「?」の小窓（ふだんは出さない使い方）──
  function row(a, b) { return '<tr><th>' + a + '</th><td>' + b + '</td></tr>'; }
  function helpHtml(k) {
    if (k === 'cond') return '<table class="av-help">' +
      row('期間', 'カレンダーをドラッグ、または始まりの日を押して Shift＋クリック') +
      row('中分類から下', 'Ctrl＋クリックで足す・外す') +
      row('見るレベル', '一覧に並べる単位。「商品」は部門を選ぶと出せます') +
      row('更新', '一度実行した後は、部門・分類・見るレベルを替えると、一覧もすぐ替わります。範囲・期間を替えたときは「実行」') +
      row('覚える物', '範囲と分類は、この PC に残ります') + '</table>';
    var n = function (id, d) { var v = parseFloat(($(id) || {}).value); return isFinite(v) ? v : d; };
    var sw = function (c, t) { return '<span class="av-lg"><i class="sw ' + c + '"></i>' + t + '</span>'; };
    return '<table class="av-help">' +
      row('4つの数', '押すと、曜日の列がその数に替わります') +
      row('順位・区分', '売上高で決めます。上から足して ' + n('abcA', 80) + '% までが A、' + n('abcB', 95) + '% までが B、残りが C、売上 0 が D') +
      row('来客数', 'その行の品を買ったお客さまの数') +
      row('客単価', '売上高 ÷ 来客数') +
      row('曜日の数を押す', '曜日の動きの図') +
      row('「合計」を押す', 'A・B・C ごとの売上') +
      row('色（ロス率）', sw('b', '低め＝チャンスロスかも') + sw('w', '正常') + sw('y', '上がり気味') + sw('r', '高め＝売り方・入れ替えを見直す') + sw('e', '30% を超えた＝急ぐ')) + '</table>';
  }

  function bind() {
    // 上の帯: データの更新日時・利用ガイド（本文の題と戻るは、帯と重なるので画面に出さない）
    var sp = document.querySelector('#pbBand .pb-sp'), slot = $('avBand');
    if (sp && slot) while (slot.lastElementChild) sp.after(slot.lastElementChild);
    document.addEventListener('keydown', function () { auto.key = performance.now(); }, true);
    var tb = $('totalBanner');
    if (tb) tb.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('[data-m]'); if (b) set(b.dataset.m, true); });
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-help],#avCls,#avTm'); if (!b || !window.PopWin) return;
      if (b.id === 'avTm') { window.PopWin.open(b, { html: window.AbcFill.html(state.result), label: '補った日', cls: 'av-low', find: function () { return $('avTm'); } }); return; }
      // 一覧に出さない分類・対象外: 中身は元の画面が作った字（名前は元の escapeHtml を通っている）
      if (b.id === 'avCls') window.PopWin.open(b, { html: $('clsRuleNote').innerHTML, label: '一覧の外の分類' });
      else window.PopWin.open(b, { html: helpHtml(b.dataset.help), label: '使い方', cls: b.dataset.help === 'table' ? 'av-top' : '' });
    });
    if (typeof MutationObserver === 'function') {
      var mo = new MutationObserver(paintNotes);
      Object.keys(KINDS).forEach(function (id) { var e = $(id); if (e) mo.observe(e, { attributes: true, attributeFilter: ['style'], childList: true }); });
    }
    paintNotes();
    if (window.PosWeek && window.PosWeek.set) window.PosWeek.set(M);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind); else bind();

  /** 表のカードの下にある物（いちばん下の1行と本文の余白）の高さ */
  function below() {
    var f = $('pbFoot'), b = parseFloat(getComputedStyle(document.body).paddingBottom) || 0;
    if (f) { var s = getComputedStyle(f); b += f.getBoundingClientRect().height + (parseFloat(s.marginTop) || 0) + (parseFloat(s.marginBottom) || 0); }
    return Math.ceil(b);
  }

  window.AbcView = {
    run: function (from, to, kFrom, kTo) { lastRun = cond(); lastRun.kFrom = kFrom; lastRun.kTo = kTo; needRun(false); },
    cond: function () { return lastRun || cond(); },   // 実行したときの条件（読んでいる間に替えても、結果の見出しに混ざらない）
    changed: changed, ran: ran, keep: keep, itemRows: itemRows, byDay: byDay, lossRows: lossRows,
    title: title, banner: banner, cell: cell, after: after, set: set,
    sum: function (g) { return total(g, sumKey()); },
    sumLabel: function () { return NAMES[sumKey()]; },
    metric: function () { return M; }, label: function () { return NAMES[M]; },
    need: need, below: below,
    excel: function () { var T = state.result.total, c = total(T, 'cust'), u = total(T, 'unit'); return /\d/.test(c) ? '／来客数 ' + c + '人／客単価 ' + u + '円' : ''; }
  };
})();
