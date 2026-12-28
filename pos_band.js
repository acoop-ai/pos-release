// POS総合分析 1217a — 8080 の元の画面に足す物（上の帯・ログインの幕・待ちのミツバチ・新しい版の知らせ・店の並び・探す欄・単品ABC の絞る）
//   元の画面の台本には手を入れない。元の画面から呼ばれるのは PosOrder（店の並び）・PosFind（探す欄）・PosAbcFilter（絞る）だけ（写しの道具が呼ぶ所を書き足す）
//   守り: 字は textContent で入れる（HTML として働かせない）・戻り先は決まった形のページだけ・札は PosAuth だけが持つ
(function () {
  'use strict';
  var CONFIG = window.POS_CONFIG || {};
  var BUILD = String(CONFIG.build || '');
  var PAGE = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
  var HOME = PAGE === 'index.html';
  var PAGES = /^(?:index|store_picker|item_abc_ui|timeband_ui_v9_35|manual)\.html(?:\?store=[A-Za-z0-9_-]{1,8})?$/;
  function E(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function $(id) { return document.getElementById(id); }

  // ── 店の並び（正: _共通\店の並び\store_order.csv → store_order.js の STORE_ORDER）──
  var RANK = {};
  (window.STORE_ORDER || []).forEach(function (c, i) { RANK[String(c)] = i; });
  function rank(code) { var r = RANK[String(code == null ? '' : code).trim()]; return r == null ? 1e6 : r; }
  function storeCmp(a, b) {
    var ra = rank(a && a.code), rb = rank(b && b.code);
    if (ra !== rb) return ra - rb;
    return String(a && a.code).localeCompare(String(b && b.code), 'ja', { numeric: true });
  }
  function areaCmp(byArea) {
    function first(area) {
      if (area === '未分類') return 2e6;
      var list = byArea && byArea.get ? (byArea.get(area) || []) : [], m = 1e6;
      list.forEach(function (s) { m = Math.min(m, rank(s && s.code)); });
      return m;
    }
    return function (a, b) { var fa = first(a), fb = first(b); return fa !== fb ? fa - fb : String(a).localeCompare(String(b), 'ja'); };
  }
  window.PosOrder = { rank: rank, storeCmp: storeCmp, areaCmp: areaCmp };

  // ── 探す欄（正: _共通\探す欄\search_norm.js の写し search-norm.js・読みの表 search-words.js）──
  var PART = '\u0001';   // 行の字を、項目（商品コード・商品名・店名…）ごとに区切る印。項目ごとに鍵を作る＝店×商品の数だけ鍵を作らない
  var keyCache = new Map(), lastQ = null, lastT = null, lastAll = 0, partMemo = new Map(), textMemo = new Map();
  function hit(text, q) {
    if (q !== lastQ) {
      var qs = String(q == null ? '' : q).trim();
      var SN0 = window.SearchNorm;
      lastQ = q; lastT = qs && SN0 ? SN0.terms(qs) : null; lastAll = lastT && lastT.length < 31 ? (1 << lastT.length) - 1 : -1;
      partMemo = new Map(); textMemo = new Map();
      if (qs && !SN0) lastT = qs.toLowerCase();
    }
    if (!lastT || !lastT.length) return true;
    // 同じ字の行（同じ店×商品の、日・時間ちがい）は、1回だけ確かめる（打った字が変わるまで控える）
    var r = textMemo.get(text);
    if (r !== undefined) return r;
    r = hit1(String(text));
    if (textMemo.size < 800000) textMemo.set(text, r);
    return r;
  }
  function hit1(text) {
    var SN = window.SearchNorm;
    if (typeof lastT === 'string') return text.split(PART).join(' ').toLowerCase().indexOf(lastT) >= 0;
    if (text.indexOf(PART) < 0 || lastAll < 0) return SN.hit(keyOf(SN, text.split(PART).join(' ')), lastT);
    // どの語も、どれかの項目に当たれば当たり（項目ごとの当たりも、打った字が変わるまで控える）
    var ps = text.split(PART), m = 0;
    for (var i = 0; i < ps.length; i++) {
      var p = ps[i]; if (!p) continue;
      var b = partMemo.get(p);
      if (b === undefined) { var k = keyOf(SN, p); b = 0; for (var j = 0; j < lastT.length; j++) if (SN.hit(k, [lastT[j]])) b |= 1 << j; partMemo.set(p, b); }
      m |= b; if (m === lastAll) return true;
    }
    return false;
  }
  // 探される字の鍵は1回だけ作って控える（商品コードと名前 約 20 万で 約 50MB まで）
  function keyOf(SN, text) {
    var k = keyCache.get(text);
    if (!k) { k = SN.key(String(text)); if (keyCache.size > 300000) keyCache.clear(); keyCache.set(text, k); }
    return k;
  }
  // 画面が空いている間に、探される字の鍵を前もって作る（打ったときに待たせない・読み込みの邪魔をしない）
  var warmQ = [], warmOn = false;
  function warm(texts) {
    if (!texts || !texts.length) return;
    warmQ = warmQ.concat(texts);
    if (warmOn) return;
    warmOn = true;
    var idle = window.requestIdleCallback || function (f) { return setTimeout(function () { f({ timeRemaining: function () { return 8; } }); }, 50); };
    var step = function (dl) {
      var SN = window.SearchNorm;
      if (!SN) { warmOn = false; warmQ = []; return; }
      var t0 = Date.now();
      while (warmQ.length && dl.timeRemaining() > 1 && Date.now() - t0 < 12) {
        var t = warmQ.pop();
        if (t && !keyCache.has(t)) keyOf(SN, t);
      }
      if (warmQ.length) idle(step); else warmOn = false;
    };
    idle(step);
  }
  window.PosFind = { hit: hit, warm: warm };

  // ── 単品ABC の「飛ぶ／絞る」（元の検索欄の隣。順位・ABC・構成比は元のまま＝行を隠すだけ）──
  var SMODE_KEY = 'pos_search_mode_v1';
  function smode() { try { return localStorage.getItem(SMODE_KEY) === 'filter' ? 'filter' : 'jump'; } catch (e) { return 'jump'; } }
  function applyFilter(hits, qRaw) {
    var rows = document.querySelectorAll('#tbl tbody tr');
    var on = smode() === 'filter' && !!String(qRaw || '').trim();
    if (!on) { rows.forEach(function (tr) { tr.classList.remove('pb-out'); }); return; }
    var hitSet = new Set(hits || []), head = null, headHit = false, headAny = false;
    function closeHead() { if (head) head.classList.toggle('pb-out', !(headHit || headAny)); }
    rows.forEach(function (tr) {
      if (tr.classList.contains('cls-head')) { closeHead(); head = tr; headHit = hitSet.has(tr); headAny = false; return; }
      if (!tr.querySelector('.nm-txt')) { tr.classList.remove('pb-out'); return; }   // 合計など名前の無い行は残す
      var show = hitSet.has(tr) || (head && headHit);
      tr.classList.toggle('pb-out', !show);
      if (show) headAny = true;
    });
    closeHead();
  }
  function bindSearchMode() {
    var inp = $('tblSearch');
    if (!inp || $('pbSmode')) return;
    var box = E('span', 'pb-smode'); box.id = 'pbSmode'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', '探し方');
    var bj = E('button', '', '飛ぶ'), bf = E('button', '', '絞る');
    bj.type = bf.type = 'button';
    bj.title = '当たった行へ順に飛ぶ（ほかの行も見える）';
    bf.title = '当たった行だけを残す（順位・ABC・構成比は変えない）';
    function paint() { var f = smode() === 'filter'; bj.setAttribute('aria-pressed', String(!f)); bf.setAttribute('aria-pressed', String(f)); }
    function set(m) {
      try { localStorage.setItem(SMODE_KEY, m); } catch (e) { /* 覚えられない端末でも、いまは切り替わる */ }
      paint();
      if (typeof window.applySearch === 'function') window.applySearch(); else applyFilter([], inp.value);
      inp.focus();
    }
    bj.addEventListener('click', function () { set('jump'); });
    bf.addEventListener('click', function () { set('filter'); });
    box.appendChild(bj); box.appendChild(bf);
    inp.insertAdjacentElement('afterend', box);
    paint();
  }
  window.PosAbcFilter = { apply: applyFilter, mode: smode };

  // ── 単品分析の「曜日のカード」: 指標の切り替え（点数〈8080 のまま〉・売上高・来客数・客単価）と、この図だけの印刷 ──
  //   元の画面から呼ばれるのは2か所だけ（写しの道具の EDITS）: 商品の行を数える所で add()、カードを描いた後で decorate()。
  //   点数のときは元の図と表に手を入れない（切り替えの帯と印刷の釦を足すだけ）。ほかの指標は、元と同じ置き方で図と表を描き替える
  var WK = { metric: 'qty', period: null };
  // 印刷に書く期間は「実行」を押したときの物（押した後に期間を替えても、表の数と合う）
  document.addEventListener('click', function (e) {
    if (!e.target || !e.target.closest || !e.target.closest('#runBtn')) return;
    var a = document.getElementById('dateFrom'), b = document.getElementById('dateTo');
    WK.period = { f: a ? a.value : '', t: b ? b.value : '' };
  }, true);
  var WK_NAMES = { qty: '点数', sales: '売上高', cust: '来客数', unit: '客単価' };
  var WK_BLUE = { top: '#1d4ed8', bar1: '#3b82f6', bar2: '#93c5fd', text: '#1e3a8a' };   // 増えると嬉しい物＝青の仲間
  var WK_LOSS = { disc: '#D1609B', waste: '#A3201B', total: '#2F3640' };                   // 正: _共通\ロスの色\loss_colors.json
  function wkAdd(x, wi, r) {
    var p = x.pbw || (x.pbw = { cust: [0, 0, 0, 0, 0, 0, 0], dcust: [0, 0, 0, 0, 0, 0, 0], ok: true });
    var c = r.cust_cnt;
    if (c === undefined || c === null || c === '') { p.ok = false; return; }   // 来客数の列が無い月（古い形）がまじる
    p.cust[wi] += +c || 0;
    p.dcust[wi] += Math.abs(+r.discount_cust || 0);
  }
  function wkNum(v, d) { return isFinite(v) ? v.toLocaleString('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—'; }
  function wkPct(v) { return isFinite(v) ? (v * 100).toFixed(1) + '%' : '—'; }
  // 曜日ごとの値（表示の順＝月〜日）と、右端の平均
  function wkSeries(g, c, m) {
    var st = c.state, r = st.result, wc = (r.ctx && r.ctx.wdCount) || [1, 1, 1, 1, 1, 1, 1], avg = st.agg === 'avg', days = r.days || 1;
    var O = c.WD_ORDER, S = g.wdSales || [], D = g.wdDisc || [], p = g.pbw;
    var sum = function (a) { var s = 0; for (var i = 0; i < 7; i++) s += a[i] || 0; return s; };
    var per = function (a, wi) { var v = a[wi] || 0; return avg ? (wc[wi] > 0 ? v / wc[wi] : 0) : v; };
    var idxOf = function (a) { var d0 = sum(a) / days; return O.map(function (wi) { var w = wc[wi] > 0 ? (a[wi] || 0) / wc[wi] : 0; return d0 > 0 ? w / d0 * 100 : 100; }); };
    var out = { avg: avg };
    if (m !== 'sales') {   // 来客数・客単価は、補った日を外した売上と日数で（1226a）
      var n = window.AbcFill.net(g, r); wc = n.wc; days = n.days; S = n.S; D = n.D;
      var per0 = per; per = function (a, wi) { return n.gone[wi] ? NaN : per0(a, wi); };
    }
    if (m === 'sales') {
      out.v = O.map(function (wi) { return per(S, wi) / 1000; });
      out.mean = (avg ? sum(S) / days : sum(S)) / 1000;
      out.idx = idxOf(S); out.dec = 1; out.unit = '千円'; out.label = '売上高';
    } else if (m === 'cust') {
      out.v = O.map(function (wi) { return per(p.cust, wi); });
      out.mean = avg ? sum(p.cust) / days : sum(p.cust);
      out.idx = idxOf(p.cust); out.dec = avg ? 1 : 0; out.unit = '人'; out.label = '来客数';
      out.disc = O.map(function (wi) { return p.cust[wi] > 0 ? p.dcust[wi] / p.cust[wi] : NaN; });
      out.discMean = sum(p.cust) > 0 ? sum(p.dcust) / sum(p.cust) : NaN;
    } else {   // 客単価＝売上 ÷ 来客数。定価での客単価＝（売上＋値引き額）÷ 来客数。値下がり＝値引き額 ÷（売上＋値引き額）
      out.v = O.map(function (wi) { return p.cust[wi] > 0 ? (S[wi] || 0) / p.cust[wi] : NaN; });
      out.list = O.map(function (wi) { return p.cust[wi] > 0 ? ((S[wi] || 0) + (D[wi] || 0)) / p.cust[wi] : NaN; });
      out.drop = O.map(function (wi) { var t = (S[wi] || 0) + (D[wi] || 0); return t > 0 ? (D[wi] || 0) / t : NaN; });
      var tc = sum(p.cust), ts = sum(S), td = sum(D);
      out.mean = tc > 0 ? ts / tc : NaN; out.listMean = tc > 0 ? (ts + td) / tc : NaN; out.dropMean = ts + td > 0 ? td / (ts + td) : NaN;
      out.dec = 0; out.unit = '円'; out.label = '客単価';
    }
    return out;
  }
  // 図（元のカードと同じ大きさ・同じ列の位置。棒＝左の目盛り・0 から／線＝指数・右の目盛り・平均=100）
  function wkSvg(s, c, m) {
    var W = 870, H = 393, padT = 58, padB = 66, ch = H - padT - padB, TL = 124, TA = 94, WC = (W - TL - TA) / 7;
    var X = function (i) { return TL + WC * (i + 0.5); };
    var top = Math.max.apply(null, (s.list || s.v).map(function (v) { return isFinite(v) ? v : 0; }).concat([m === 'unit' ? 1 : 0.1])) * 1.15;
    var Yq = function (v) { return padT + ch * (1 - v / top); };
    var baseY = padT + ch, bw = WC * 0.56, out = [];
    out.push('<defs><linearGradient id="pbwkbar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + WK_BLUE.bar1 + '" stop-opacity="0.9"/><stop offset="1" stop-color="' + WK_BLUE.bar2 + '" stop-opacity="0.55"/></linearGradient></defs>');
    var HALO = ' stroke="#fff" stroke-width="3.5" stroke-linejoin="round" paint-order="stroke"';   // 線と重なっても読める
    var labs = [], barY = [];   // 数の字は、棒と線を描いた後に上へ重ねる
    s.v.forEach(function (v, i) {
      if (!isFinite(v)) { barY[i] = null; labs.push('<text x="' + X(i).toFixed(1) + '" y="' + (baseY - 8) + '" text-anchor="middle" font-size="13" fill="#94a3b8">—</text>'); return; }
      var y = Yq(v);
      if (m === 'unit' && isFinite(s.list[i]) && s.list[i] > v) {   // 定価まで（値下がりの分）を桃で上に重ねる
        var yl = Yq(s.list[i]);
        out.push('<rect x="' + (X(i) - bw / 2).toFixed(1) + '" y="' + yl.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(0, y - yl).toFixed(1) + '" fill="' + WK_LOSS.disc + '" fill-opacity="0.85"/>');
        // 値下がりの % は桃の上・客単価の数は青の棒の上（桃が低いときは % をさらに上へ）
        labs.push('<text x="' + X(i).toFixed(1) + '" y="' + Math.min(yl - 6, y - 24).toFixed(1) + '" text-anchor="middle" font-size="12" font-weight="700" fill="' + WK_LOSS.disc + '"' + HALO + '>−' + wkPct(s.drop[i]) + '</text>');
      }
      out.push('<rect x="' + (X(i) - bw / 2).toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(0, baseY - y).toFixed(1) + '" rx="3" fill="url(#pbwkbar)" stroke="' + WK_BLUE.top + '" stroke-width="0.6"/>');
      var ly = y - 6;
      barY[i] = ly;
      labs.push('<text x="' + X(i).toFixed(1) + '" y="' + ly.toFixed(1) + '" text-anchor="middle" font-size="15" font-weight="800" fill="' + WK_BLUE.text + '"' + HALO + '>' + wkNum(v, s.dec) + '</text>');
    });
    if (s.idx) {   // 指数（線・右の目盛り）
      var on = s.idx.map(function (v, i) { return isFinite(s.v[i]); }), fin = s.idx.filter(function (v, i) { return on[i]; });   // 数の無い曜日には点を打たない（1226a）
      var lo = Math.min.apply(null, [70].concat(fin)), hi = Math.max.apply(null, [130].concat(fin)); if (hi - lo < 40) { hi += 10; lo -= 10; }
      var Yi = function (v) { return padT + ch * (1 - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)); };
      var pts = s.idx.map(function (v, i) { return [X(i), Yi(v)]; });
      out.push('<line x1="' + TL + '" y1="' + Yi(100).toFixed(1) + '" x2="' + (W - TA) + '" y2="' + Yi(100).toFixed(1) + '" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="4 4"/>');
      out.push('<text x="' + (W - TA + 7) + '" y="' + (Yi(100) - 3).toFixed(1) + '" font-size="10" fill="#94a3b8">平均</text>');
      pts.map(function (p, i) { return on[i] ? p[0].toFixed(1) + ',' + p[1].toFixed(1) : '|'; }).join(' ').split('|').forEach(function (q) { if (q.trim()) out.push('<polyline points="' + q.trim() + '" fill="none" stroke="#64748b" stroke-width="2.5" stroke-linejoin="round"/>'); });
      s.idx.forEach(function (v, i) {
        if (!on[i]) return;
        var vy = Yi(v), ty = v >= 100 ? vy - 10 : vy + 20;
        if (barY[i] != null && Math.abs(ty - barY[i]) < 17) ty = ty < vy ? vy + 20 : vy - 10;   // 棒の数と重なるときは、点の反対側へ
        out.push('<circle cx="' + X(i).toFixed(1) + '" cy="' + vy.toFixed(1) + '" r="4.5" fill="#fff" stroke="#64748b" stroke-width="2.5"/>');
        labs.push('<text x="' + X(i).toFixed(1) + '" y="' + ty.toFixed(1) + '" text-anchor="middle" font-size="13" font-weight="700" fill="#475569"' + HALO + '>' + Math.round(v) + '</text>');
      });
      out.push('<text x="' + (W - 10) + '" y="' + (padT - 16) + '" text-anchor="end" font-size="15" font-weight="700" fill="#64748b">指数</text>');
      out.push('<text x="' + (W - TA + 7) + '" y="' + (Yi(hi) + 10).toFixed(1) + '" font-size="11" fill="#64748b">' + Math.round(hi) + '</text>');
      out.push('<text x="' + (W - TA + 7) + '" y="' + Yi(lo).toFixed(1) + '" font-size="11" fill="#64748b">' + Math.round(lo) + '</text>');
    }
    c.WD_ORDER.forEach(function (wi, i) {
      var col = wi === 0 ? '#dc2626' : wi === 6 ? '#2563eb' : '#64748b';
      out.push('<text x="' + X(i).toFixed(1) + '" y="' + (H - 18) + '" text-anchor="middle" font-size="20" font-weight="700" fill="' + col + '">' + c.WD_LABEL[wi] + '</text>');
    });
    out.push('<text x="10" y="' + (padT - 16) + '" font-size="16" font-weight="800" fill="' + WK_BLUE.text + '">' + s.label + '（' + s.unit + '）</text>');
    out.push('<text x="' + (TL - 8) + '" y="' + (baseY - 1) + '" text-anchor="end" font-size="12" fill="' + WK_BLUE.text + '">0</text>');
    out.push('<text x="' + (TL - 8) + '" y="' + (padT + 10) + '" text-anchor="end" font-size="12" fill="' + WK_BLUE.text + '">' + wkNum(top, s.dec) + '</text>');
    if (m === 'unit') out.push('<rect x="' + (W - TA + 6) + '" y="' + (padT - 30) + '" width="12" height="12" fill="' + WK_LOSS.disc + '"/><text x="' + (W - TA + 22) + '" y="' + (padT - 20) + '" font-size="12" fill="' + WK_LOSS.disc + '">値下がり</text>');
    return '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' + out.join('') + labs.join('') + '</svg>';
  }
  // 表（行の見出し＋月〜日＋平均。元のカードと同じ列の幅）
  function wkTable(s, g, c, m) {
    var O = c.WD_ORDER, L = c.WD_LABEL, TL = 124, TA = 94, WC = (870 - TL - TA) / 7;
    var cls = function (wi) { return wi === 0 ? 'sun' : wi === 6 ? 'sat' : ''; };
    var cols = '<colgroup><col style="width:' + TL + 'px">' + O.map(function () { return '<col style="width:' + WC.toFixed(2) + 'px">'; }).join('') + '<col style="width:' + TA + 'px"></colgroup>';
    var head = O.map(function (wi) { return '<th class="' + cls(wi) + '">' + L[wi] + '</th>'; }).join('') + '<th class="avg-col">' + (s.avg || m === 'unit' ? '平均' : '合計') + '</th>';
    var row = function (name, arr, mean, f, style) {
      return '<tr><th>' + name + '</th>' + arr.map(function (v, i) { return '<td class="' + cls(O[i]) + '"' + (style ? ' style="' + style + '"' : '') + '>' + f(v) + '</td>'; }).join('') + '<td class="avg-col"' + (style ? ' style="' + style + '"' : '') + '>' + f(mean) + '</td></tr>';
    };
    var body = row(s.label + '（' + s.unit + '）', s.v, s.mean, function (v) { return wkNum(v, s.dec); });
    if (m === 'sales') {   // ロス率・値引率・廃棄率（元のカードと同じ数・同じ色の付け方）
      var thr = c.thrValues(g, c.state.result.level), rates = c.weekdayRatesOf(g);
      var rc = function (key, metric, avgRate) {
        return rates.map(function (rt) { return rt.has ? '<td style="' + c.hlStyle(c.rateClass(rt[key], metric, thr)) + '">' + c.fmtPct(rt[key]) + '</td>' : '<td style="color:#cbd5e0">—</td>'; }).join('') + '<td class="avg-col" style="' + c.hlStyle(c.rateClass(avgRate, metric, thr)) + '">' + c.fmtPct(avgRate) + '</td>';
      };
      body += '<tr><th>ロス率</th>' + rc('loss', 'loss', g.lossRate) + '</tr><tr><th>値引率</th>' + rc('disc', 'loss', g.discRate) + '</tr><tr><th>廃棄率</th>' + rc('waste', 'waste', g.wasteRate) + '</tr>';
    } else if (m === 'cust') {
      body += row('値引き品を<br>買った客', s.disc, s.discMean, wkPct, 'color:' + WK_LOSS.disc + ';font-weight:700');
    } else {
      body += row('定価なら（円）', s.list, s.listMean, function (v) { return wkNum(v, 0); });
      body += row('値下がり', s.drop, s.dropMean, function (v) { return isFinite(v) ? (v > 0 ? '−' : '') + wkPct(v) : '—'; }, 'color:' + WK_LOSS.disc + ';font-weight:700');
    }
    return '<table class="wdr">' + cols + '<thead><tr><th></th>' + head + '</tr></thead><tbody>' + body + '</tbody></table>';
  }
  function wkLegend(c, m) {
    var a = c.state.agg === 'avg' ? '1日平均' : '期間合計';
    if (m === 'sales') return '棒＝売上高・線＝指数（平均 100）・' + a;
    if (m === 'cust') return '棒＝買った客の数・線＝指数（平均 100）・' + a;
    return '青＝客単価（売上高 ÷ 来客数）・桃＝値引きで下がった分';
  }
  function wkDecorate(el, g, c) {
    var hasCust = !!(g.pbw && g.pbw.ok), m = WK.metric;
    // まとめた行・合計の行の来客数は、表の部品（abc_view.js）が元の数を読む。まだなら読み始めて、届いたら描き直す
    WK.g = g;
    var why = hasCust ? '' : window.AbcView.need(g, function () { if (WK.g === g && el.style.display !== 'none') c.redraw(); });
    hasCust = !!(g.pbw && g.pbw.ok);
    if ((m === 'cust' || m === 'unit') && !hasCust) m = 'qty';   // この行で出せない指標を選んでいたら、点数（元のカード）を出す。選んだ物は覚えたまま
    WK.shown = m;
    var bar = E('div', 'pb-wk-bar'); bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', '図の指標');
    var seg = E('div', 'pb-wk-seg');
    ['qty', 'sales', 'cust', 'unit'].forEach(function (k) {
      var b = E('button', '', WK_NAMES[k]); b.type = 'button'; b.dataset.metric = k;
      b.setAttribute('aria-pressed', k === m ? 'true' : 'false');
      if ((k === 'cust' || k === 'unit') && !hasCust) { b.disabled = true; b.title = why; }
      b.addEventListener('click', function (e) { e.stopPropagation(); if (WK.shown === k) return; WK.metric = k; c.redraw(); });   // 描き直すと釦が外れるので、外を押した扱い（カードを閉じる）にしない
      seg.appendChild(b);
    });
    var pr = E('button', 'pb-wk-print', '🖨 この図を印刷'); pr.type = 'button';
    pr.addEventListener('click', function (e) { e.stopPropagation(); wkPrint(el, g, c); });
    bar.appendChild(seg);
    if (!hasCust) bar.appendChild(E('span', 'pb-wk-hint', why));
    bar.appendChild(pr);
    bar.addEventListener('mousedown', function (e) { e.stopPropagation(); });   // 押すときにカードを動かさない
    var sub = el.querySelector('.wsub');
    if (sub) sub.parentNode.insertBefore(bar, sub.nextSibling); else el.insertBefore(bar, el.firstChild);
    if (m === 'qty') return;
    var svg = el.querySelector('svg'), tbl = el.querySelector('table.wdr');
    var s = wkSeries(g, c, m);
    if (sub) sub.textContent = wkLegend(c, m);
    if (svg) svg.outerHTML = wkSvg(s, c, m);
    if (tbl) tbl.outerHTML = wkTable(s, g, c, m);
  }
  // この図だけを1枚に印刷（題・範囲・期間・集計・指標・凡例・図・表。画面の残りは隠す）
  function wkPrint(el, g, c) {
    var st = c.state, r = st.result || {}, ctx = r.ctx || {};
    var scope = ''; try { scope = c.scopeLabel(ctx.scope); } catch (e) { scope = ''; }
    var flt = ''; try { flt = c.filterLabel(ctx.flt) || ''; } catch (e) { flt = ''; }
    var pd = WK.period || {}, f = pd.f || (document.getElementById('dateFrom') || {}).value || '', t = pd.t || (document.getElementById('dateTo') || {}).value || '';
    var old = document.getElementById('pbWkPrint'); if (old) old.remove();
    var box = E('div', 'pb-wk-printbox'); box.id = 'pbWkPrint';
    box.appendChild(E('h1', '', '単品分析　曜日の動き（' + WK_NAMES[WK.shown || WK.metric] + '）'));
    box.appendChild(E('p', 'pb-wk-pname', g.name || ''));
    box.appendChild(E('p', 'pb-wk-meta', '範囲：' + scope + (flt ? '　' + flt : '') + '　期間：' + f + ' 〜 ' + t + '（' + (r.days || 0) + '日）　集計：' + (st.agg === 'avg' ? '1日平均' : '期間合計') + window.AbcFill.paper(r)));
    var sub = el.querySelector('.wsub');
    box.appendChild(E('p', 'pb-wk-meta', '凡例：' + (sub ? sub.textContent.replace(/（カードはドラッグで移動）/, '').trim() : '')));
    var fig = el.querySelector('svg'), tbl = el.querySelector('table.wdr');
    if (fig) {   // 写した図の中の名前（グラデーションの id）を付け替える（画面のカードと同じ名前だと、隠れたカードの方を指して色が出ない）
      var fc = fig.cloneNode(true);
      fc.querySelectorAll('[id]').forEach(function (n) {
        var o = 'url(#' + n.id + ')', nu = 'url(#' + n.id + '_pbp)';
        n.id = n.id + '_pbp';
        fc.querySelectorAll('[fill],[stroke]').forEach(function (u) {
          if (u.getAttribute('fill') === o) u.setAttribute('fill', nu);
          if (u.getAttribute('stroke') === o) u.setAttribute('stroke', nu);
        });
      });
      box.appendChild(fc);
    }
    if (tbl) box.appendChild(tbl.cloneNode(true));
    var now = new Date(), p2 = function (n) { return (n < 10 ? '0' : '') + n; };
    box.appendChild(E('p', 'pb-wk-foot', 'POS総合分析　印刷 ' + now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate()) + ' ' + p2(now.getHours()) + ':' + p2(now.getMinutes()) + '　生成物の作成にAIを利用しています。'));
    document.body.appendChild(box);
    var css = E('style', ''); css.id = 'pbWkPrintCss';
    css.textContent = '@page{size:A4 landscape;margin:10mm}@media print{body>*:not(#pbWkPrint){display:none!important}#pbWkPrint{display:block!important}}';
    document.head.appendChild(css);
    document.documentElement.classList.add('pb-wk-printing');
    var done = function () { window.removeEventListener('afterprint', done); document.documentElement.classList.remove('pb-wk-printing'); css.remove(); box.remove(); };
    window.addEventListener('afterprint', done);
    window.print();
  }
  window.PosWeek = { add: wkAdd, decorate: wkDecorate, metric: function () { return WK.metric; }, set: function (m) { if (WK_NAMES[m]) WK.metric = m; } };   // set＝表で選んだ指標に、カードもそろえる

  // ── 上の帯 ──
  var TITLES = { 'index.html': 'POS分析システム', 'store_picker.html': '時間帯動向（店舗別）', 'item_abc_ui.html': '単品分析', 'manual.html': '利用ガイド' };
  var ui = {};
  function buildBand() {
    var b = E('div', 'pb-band'); b.id = 'pbBand'; b.setAttribute('role', 'navigation'); b.setAttribute('aria-label', 'いつも出ている道');
    var top = E('a', 'pb-btn', '↑ TOP'); top.href = 'index.html'; top.id = 'pbTop';
    var back = E('button', 'pb-btn'); back.type = 'button'; back.id = 'pbBack'; back.append('← ', E('span', 'pb-long', 'ひとつ前に'), '戻る');   // 375 では「← 戻る」
    back.addEventListener('click', function () {
      var same = false;
      try { same = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch (e) { same = false; }
      if (same && history.length > 1) history.back(); else location.href = 'index.html';
    });
    if (HOME) { top.hidden = true; back.hidden = true; }
    var title = E('span', 'pb-title', PAGE === 'timeband_ui_v9_35.html' ? (window.PosShim && window.PosShim.store ? '時間帯動向（店舗別）' : '時間帯動向（全体）') : (TITLES[PAGE] || ''));
    ui.ver = E('span', 'pb-ver'); ui.ver.hidden = true; ui.verText = E('span', '', '');
    var vb = E('button', 'pb-btn', '読み直す'); vb.type = 'button'; vb.addEventListener('click', function () { location.reload(); });
    ui.ver.appendChild(ui.verText); ui.ver.appendChild(vb);
    ui.who = E('span', 'pb-who', '');
    ui.out = E('button', 'pb-btn', 'ログアウト'); ui.out.type = 'button'; ui.out.id = 'pbOut'; ui.out.hidden = true;
    ui.out.addEventListener('click', function () { if (window.PosAuth) window.PosAuth.logout(); });
    var ver = E('span', 'pb-ai', '版 ' + BUILD); ver.id = 'pbVerNow';   // 画面の版はここで確かめる（上の帯の右端）
    [top, back, title, E('span', 'pb-sp'), ui.ver, ui.who, ui.out, ver].forEach(function (x) { b.appendChild(x); });
    document.body.insertBefore(b, document.body.firstChild);
    // 生成AIの表示は、画面のいちばん下に小さく1行（決まり）。利用ガイドは本文の最後に同じ字があるので出さない
    if (PAGE !== 'manual.html') { var foot = E('p', 'pb-foot', '生成物の作成にAIを利用しています。'); foot.id = 'pbFoot'; document.body.appendChild(foot); }

    ui.gate = E('div', 'pb-gate'); ui.gate.hidden = true; ui.gate.id = 'pbGate';
    var card = E('div', 'pb-card');
    ui.gateH1 = E('h1', '', 'POS分析システム'); card.appendChild(ui.gateH1);
    ui.gateMsg = E('p', '', '');
    ui.gateBtn = E('button', 'pb-go', '会社の Google でログイン'); ui.gateBtn.type = 'button'; ui.gateBtn.id = 'pbGateGo';
    ui.gateBtn.addEventListener('click', function () { if (ui.gateFn) { ui.gateBtn.disabled = true; ui.gateFn(); } });
    ui.gateBee = E('div', 'pb-gate-bee');   // ログインを確かめる間のミツバチ（カードの中・字の行と入れ替える）
    card.appendChild(ui.gateMsg); card.appendChild(ui.gateBee); card.appendChild(ui.gateBtn);
    ui.gateNote = E('p', 'pb-note', '会社のアカウントでログインします。パスワードは Google の画面（accounts.google.com）でだけ入れてください。'); card.appendChild(ui.gateNote);
    ui.gate.appendChild(card);
    document.body.appendChild(ui.gate);

    ui.layer = E('div', 'pb-layer'); ui.layer.hidden = true; ui.layer.id = 'pbLayer';
    document.body.appendChild(ui.layer);
    // 画面の待ちの幕（帯の下・真ん中にカード1枚）。誤り・空の札が出ている間は出さない（CSS）
    ui.wait = E('div', 'pb-wait'); ui.wait.hidden = true; ui.wait.id = 'pbWait';
    document.body.appendChild(ui.wait);
  }

  // ── 待ち（0.3 秒を越えた待ちだけ、画面の真ん中にミツバチのカードを1枚。1217c）──
  //   置く所: 画面の待ち＝帯の下の幕（#pbWait・帯は覆わない）の真ん中／利用ガイド＝本文の場所の真ん中（目次は覆わない・loadGuide）
  //          ／ログインを確かめる＝ログインの幕のカードの中（authUI.busy）
  //   時間帯動向は、元の画面の待ちの印（画面の「読み込み中…」・表の上の「検索データを取得中…」「集計中…」）が出ている間も、同じ幕に出す
  //   待ちの表示は1つだけ: カードを出す間は、元の画面の待ちの印（回る丸・字の行・右下の「取得中」）を隠す（html.pb-waiting・CSS）
  //   裏の読み込み（時間帯動向で、元の画面が右下に「取得中」を出して使えるままにしている物）は、幕を出さない（画面を止めない）
  var TB = PAGE === 'timeband_ui_v9_35.html';
  var W = { n: 0, prog: null, mark: '', h: null, text: '' };
  function tbState() { try { return typeof state !== 'undefined' && state ? state : null; } catch (e) { return null; } }   // 元の画面の state（裏の読み込み中か）
  function waitText() {
    var net = W.n > 0 || !!W.prog;
    var t = net ? (W.prog ? W.prog.label + '（' + W.prog.done + '/' + W.prog.total + '）' : '数を取り寄せています') : '';
    if (W.mark) return t || W.mark;
    if (!net) return '';
    if (TB) { var s = tbState(); if (s && (s.bgFetching || s.itemBgFetching)) return ''; }   // 裏の読み込み（元の画面の右下の「取得中」だけ）
    return t;
  }
  function waitSync() {
    if (!ui.wait || !window.Mitsubachi) return;
    var t = waitText();
    if (!t) { if (W.h) { W.h.end(); W.h = null; } ui.wait.hidden = true; document.documentElement.classList.remove('pb-waiting'); return; }
    if (!W.h) {
      W.text = t;
      W.h = window.Mitsubachi.wait(ui.wait, { text: t, place: 'center', delay: 300,
        onShown: function () { ui.wait.hidden = false; document.documentElement.classList.add('pb-waiting'); } });   // 元の画面の印は、カードを出した時に隠す（すぐ終わる待ちでちらつかせない）
    } else if (t !== W.text) { W.text = t; W.h.stage(t); }
    if (W.prog && W.h.progress) W.h.progress(W.prog.total ? W.prog.done / W.prog.total : 1);
  }
  // 時間帯動向: 元の画面の待ちの印を見る（元の画面のコードは替えない）
  function watchMarks() {
    if (!TB || typeof MutationObserver !== 'function') return;
    var L = $('loading'), H = $('heatLoadOverlay'), T = $('heatLoadText');
    if (!L && !H) return;
    var read = function () {
      var m = '';
      if (L && L.style.display === 'flex') m = '読み込み中…';
      else if (H && H.style.display === 'flex') m = (T && T.textContent || '').trim() || '集計中…';
      document.documentElement.classList.toggle('pb-heat-on', !!(H && H.style.display === 'flex'));   // 表の覆いが出ている間は、右下の同じ字（検索データ取得中）を出さない
      if (m !== W.mark) { W.mark = m; waitSync(); }
    };
    var mo = new MutationObserver(read);
    [L, H].forEach(function (e) { if (e) mo.observe(e, { attributes: true, attributeFilter: ['style'] }); });
    if (T) mo.observe(T, { childList: true, characterData: true, subtree: true });
    read();
  }
  function busy() {
    W.n++; waitSync();
    var ended = false;
    return { end: function () { if (ended) return; ended = true; W.n = Math.max(0, W.n - 1); waitSync(); } };
  }
  function progress(label, total) {
    var me = { label: label, done: 0, total: total };
    W.prog = me; waitSync();
    return {
      set: function (d) { me.done = d; if (W.prog === me) waitSync(); },
      end: function () { if (W.prog === me) { W.prog = null; waitSync(); } }
    };
  }
  function netText(e) {
    if (e && e.code === 'TIMEOUT') return '待っても返事がありませんでした（窓口が混んでいるかもしれません）。通信を確かめてから、もう一度押してください。';
    if (e && e.code === 'VERSION') return String(e.message || '');
    if (e && e.pos && e.message) return String(e.message);
    return '窓口につながりませんでした（通信の切れ目かもしれません）。もう一度押してください。';
  }
  // 誤り・空の札の幕: 出ている間は、待ちの幕と元の画面の待ちの印を出さない（待ちの表示は1つだけ）
  function layerShow(on) {
    if (!on) ui.layer.replaceChildren();
    ui.layer.hidden = !on;
    document.documentElement.classList.toggle('pb-layer-on', !!on);
  }
  // 誤り: 1枚の札にまとめる（同時に落ちた読み込みを、もう一度で全部やり直す）
  var failQ = [], failBox = null;
  function fail(e, retry, giveUp) {
    failQ.push({ retry: retry, giveUp: giveUp });
    if (failBox || !window.Mitsubachi) { if (!window.Mitsubachi) { var q0 = failQ; failQ = []; q0.forEach(function (x) { x.giveUp(); }); } return; }
    layerShow(true);
    failBox = window.Mitsubachi.error(ui.layer, {
      title: '数を取り寄せられませんでした', text: netText(e),
      onRetry: function () { var q = failQ; failQ = []; layerShow(false); failBox = null; q.forEach(function (x) { x.retry(); }); },
      closeLabel: '閉じる',
      onClose: function () { var q = failQ; failQ = []; layerShow(false); failBox = null; q.forEach(function (x) { x.giveUp(); }); }
    });
  }
  var nodataShown = false;
  function nodata() {
    if (nodataShown || !window.Mitsubachi) return;
    nodataShown = true;
    layerShow(true);
    window.Mitsubachi.empty(ui.layer, { title: '数がまだ届いていません', text: '毎朝の取り込みのあとに届きます。少し待ってから、もう一度開いてください。', actionLabel: 'もう一度開く', onAction: function () { location.reload(); } });
  }

  // ── ログイン（PosAuth の幕の形）──
  // ログインを確かめる間: 0.3 秒を越えたら、カードの字の行をミツバチ（字つき）に替える
  var gateW = null;
  function gateWaitEnd() { if (gateW) { gateW.end(); gateW = null; } if (ui.gateMsg) ui.gateMsg.hidden = false; }
  function gate(text, isErr, fn) {
    gateWaitEnd();
    ui.gate.hidden = false; ui.gateH1.hidden = false; ui.gateNote.hidden = false;
    ui.gateMsg.textContent = text || '会社の Google アカウントでログインしてください。';
    ui.gateMsg.className = isErr ? 'pb-err' : '';
    ui.gateFn = fn || (window.PosAuth ? window.PosAuth.login : null);
    ui.gateBtn.textContent = '会社の Google でログイン';
    ui.gateBtn.hidden = !ui.gateFn; ui.gateBtn.disabled = false;
  }
  // 開発中（窓口が PO のほかに答えない）: 幕に1行だけ。押す所も説明も出さない
  function devClosed() {
    ui.gate.hidden = false;
    ui.gateH1.hidden = true; ui.gateNote.hidden = true;
    ui.gateMsg.textContent = '開発中です。いまは開けません。'; ui.gateMsg.className = '';
    ui.gateFn = null; ui.gateBtn.hidden = true;
    gateWaitEnd();
    if (ui.layer) layerShow(false);
    if (window.PosReader) window.PosReader.clear();   // この端末に前に控えた数も目次も消す（窓口が答えない人の手元に残さない）
    guideForget();                                    // 利用ガイドの控えも
  }
  var authUI = {
    gate: gate,
    dev: devClosed,
    busy: function (text) {
      gateWaitEnd();
      ui.gate.hidden = false; ui.gateMsg.textContent = text; ui.gateMsg.className = ''; ui.gateBtn.hidden = true;
      if (window.Mitsubachi) gateW = window.Mitsubachi.wait(ui.gateBee, { text: text, place: 'inline', delay: 300, onShown: function () { ui.gateMsg.hidden = true; } });
    },
    retry: function (o) {
      gateWaitEnd();
      ui.gate.hidden = false; ui.gateMsg.textContent = o.text; ui.gateMsg.className = 'pb-err';
      ui.gateFn = o.retry; ui.gateBtn.textContent = 'もう一度ためす'; ui.gateBtn.hidden = false; ui.gateBtn.disabled = false;
    },
    netText: netText
  };
  function onReady(email) {
    gateWaitEnd();
    ui.gate.hidden = true;
    ui.who.textContent = email || '';
    ui.out.hidden = false;
    var back = window.__posReturn; window.__posReturn = null;
    if (back && PAGES.test(back) && back !== PAGE + location.search) { location.replace(back); return; }
    if (window.PosShim) window.PosShim.ready();
    if (PAGE === 'manual.html') loadGuide();
    // 目次を先に手元へ（ログインの返事に入っていた物はここで控える＝次の画面で窓口を待たない）。ホームは数を読まないので、裏で
    else if (HOME && window.PosReader) {
      var gc = guideCache(); if (gc) guideCard(gc.card);   // 利用ガイドのカードの一行（控えがあればすぐ・無ければ下の取り寄せのあと）
      setTimeout(function () {
        prefetchGuide();   // 利用ガイドも先に手元へ（目次の取り寄せと並べて・ガイドを開くときに窓口を待たない・カードの一行もここから）
        window.PosReader.index(false).then(function () {
          // 店えらびが最初に読む小さな2つ（店の表・月の一覧）も手元の控えへ（次の画面で窓口を待たない）
          var names = [];
          ['store_master_latest.csv', 'manifest.json'].forEach(function (p) { var m = window.PosReader.mirror(p); if (m) names = names.concat(m.names); });
          if (names.length) return window.PosReader.fetchBytes(names, { keep: false, back: true });
        }).catch(function (e) { if (e && e.dev) devClosed(); /* ほかは数を読む画面で取り直す */ });
      }, 0);
    }
  }

  // ── 利用ガイドの本文（窓口の Guide.html・ログインした人だけ）。決まった札と属性だけを残して入れる ──
  var G_TAGS = /^(?:SECTION|DIV|H2|H3|H4|P|UL|OL|LI|TABLE|THEAD|TBODY|TR|TH|TD|STRONG|EM|B|I|BR|SPAN|SMALL|CODE|A|HR|DL|DT|DD|BLOCKQUOTE|KBD|FOOTER|SUP|SUB|MARK|CAPTION)$/;
  var G_ATTR = /^(?:class|id|colspan|rowspan|title|style|href|data-toc-group)$/;   // data-toc-group: 目次の組の名前（字だけ・textContent で入れる）
  var G_HREF = /^(?:#[A-Za-z0-9_-]{1,60}|(?:index|store_picker|item_abc_ui|timeband_ui_v9_35|manual)\.html(?:#[A-Za-z0-9_-]{1,60})?)$/;
  function cleanGuide(htmlStr) {
    var doc = new DOMParser().parseFromString('<div id="r">' + String(htmlStr || '') + '</div>', 'text/html');
    var root = doc.getElementById('r');
    (function walk(el) {
      Array.prototype.slice.call(el.childNodes).forEach(function (n) {
        if (n.nodeType === 8) { n.remove(); return; }
        if (n.nodeType !== 1) return;
        if (!G_TAGS.test(n.tagName)) {
          if (/^(?:SCRIPT|STYLE|IFRAME|OBJECT|EMBED|LINK|META|FORM|INPUT|BUTTON|TEXTAREA|SELECT|SVG|MATH|TEMPLATE|IMG|VIDEO|AUDIO)$/.test(n.tagName)) { n.remove(); return; }
          walk(n); while (n.firstChild) n.parentNode.insertBefore(n.firstChild, n); n.remove(); return;
        }
        Array.prototype.slice.call(n.attributes).forEach(function (a) {
          var k = a.name.toLowerCase();
          if (!G_ATTR.test(k) || (k === 'href' && !G_HREF.test(a.value)) || (k === 'style' && /url\s*\(|expression|@import/i.test(a.value))) n.removeAttribute(a.name);
        });
        walk(n);
      });
    })(root);
    var frag = document.createDocumentFragment();
    while (root.firstChild) frag.appendChild(document.importNode(root.firstChild, true)), root.removeChild(root.firstChild);
    return frag;
  }
  // 利用ガイドの控え（このタブの間・同じログインの間だけ。ログアウト・開発中で消す）。ホームで先に取り寄せ、開くときは窓口を待たない
  var GUIDE_KEY = 'pos_guide_v1', guideP = null;
  function guideCache() {
    var s = window.PosAuth && window.PosAuth.session();
    if (!s) return null;
    try {
      var o = JSON.parse(sessionStorage.getItem(GUIDE_KEY) || 'null');
      if (o && o.email === s.email && o.exp === s.exp && o.front === BUILD && typeof o.html === 'string') return o;
    } catch (e) { /* 読めなければ窓口へ */ }
    return null;
  }
  function guideKeep(r) {
    var s = window.PosAuth && window.PosAuth.session();
    if (!s) return;
    try { sessionStorage.setItem(GUIDE_KEY, JSON.stringify({ email: s.email, exp: s.exp, front: BUILD, html: r.html, card: typeof r.card === 'string' ? r.card : '' })); } catch (e) { /* 控えられなくても、開くたびに取り寄せる */ }
  }
  function guideForget() { try { sessionStorage.removeItem(GUIDE_KEY); } catch (e) { /* 無ければよい */ } }
  /** 利用ガイドを取り寄せる（控えがあればそれ・同時に頼まれても窓口へは1回） */
  function guideGet(fresh) {
    var c = fresh ? null : guideCache();
    if (c) return Promise.resolve(c);
    if (guideP) return guideP;
    guideP = window.PosAuth.call('guide', null, { giveUp: window.PosAuth.GIVEUP_MS }).then(function (r) {
      guideP = null;
      if (r && r.ok && typeof r.html === 'string') guideKeep(r);
      return r;
    }, function (e) { guideP = null; throw e; });
    return guideP;
  }
  function guideCard(text) { var el = $('pbGuideCard'); if (el && typeof text === 'string') el.textContent = text; }
  /** ホームで、ログインのあと裏で利用ガイドを手元へ（失敗しても何も出さない＝開くときに取り直す） */
  function prefetchGuide() {
    if (!window.PosAuth || !window.PosAuth.session()) return;
    guideGet().then(function (r) {
      if (r && r.dev) { devClosed(); return; }
      if (r && r.ok) guideCard(r.card);
    }, function () { /* 開くときに取り直す */ });
  }
  function loadGuide() {
    var host = $('pbGuideBody');
    if (!host || !window.PosAuth) return;
    var c = guideCache();
    if (c) {
      showGuide(host, c);   // ホームで先に取り寄せた控え（待ちなし）
      guideGet(true).then(function (r) {   // 裏で窓口に聞き直す（ログインが切れた・開発中に戻した人には、控えの本文も消して幕）
        if (r && (r.auth || r.dev)) { guideForget(); host.replaceChildren(); buildToc(host); if (r.auth) gate(r.error, true, null); else devClosed(); }
      }, function () { /* つながらないときは、開いた控えのまま */ });
      return;
    }
    var w = window.Mitsubachi ? window.Mitsubachi.wait(host, { text: '利用ガイドを取り寄せています', place: 'center', delay: 300 }) : { end: function () {} };   // 本文の場所の真ん中（目次は覆わない）
    guideGet().then(function (r) {
      w.end();
      if (r && r.auth) { gate(r.error, true, null); return; }
      if (r && r.dev) { devClosed(); return; }
      if (!r || !r.ok || typeof r.html !== 'string') { fail({ pos: true, message: (r && r.error) || '利用ガイドを読めませんでした。' }, loadGuide, function () {}); return; }
      showGuide(host, r);
    }, function (e) { w.end(); fail(e, loadGuide, function () {}); });
  }
  function showGuide(host, r) {
    host.replaceChildren(cleanGuide(r.html));
    buildToc(host);
    if (typeof window.__pbGuideSpy === 'function') window.__pbGuideSpy();
    var id = (location.hash || '').slice(1), el = /^[A-Za-z0-9_-]{1,60}$/.test(id) ? document.getElementById(id) : null;
    if (el) el.scrollIntoView({ behavior: 'instant' });
  }
  /** 左の目次は、届いた本文の節（section[id] の h2）から作る。組の名前は節の data-toc-group（目次の字も公開の画面に置かない・2026-12-17 PO） */
  function buildToc(host) {
    var nav = document.querySelector('aside.toc nav');
    if (!nav) return;
    var kids = [];
    Array.prototype.forEach.call(host.querySelectorAll('section[id]'), function (sec) {
      var h = sec.querySelector('h2');
      if (!h || !/^[A-Za-z0-9_-]{1,60}$/.test(sec.id)) return;
      var g = sec.getAttribute('data-toc-group');
      if (g) kids.push(E('div', 'group-title', g));
      var c = h.cloneNode(true);
      Array.prototype.forEach.call(c.querySelectorAll('.badge'), function (b) { b.remove(); });   // 「利用可能」などの札は目次に出さない
      var t = c.textContent.replace(/\s+/g, ' ').trim(), m = /^(\d+)\.\s*(.*)$/.exec(t);
      var a = E('a'); a.href = '#' + sec.id;
      if (m) { a.appendChild(E('span', 'num', m[1])); a.appendChild(document.createTextNode(m[2])); } else a.textContent = t;
      kids.push(a);
    });
    nav.replaceChildren.apply(nav, kids);
  }

  // ── 新しい版の確かめ（ver.js を毎回ちがうアドレスで読む・開いた直後で何も触っていなければ1回だけ読み直す）──
  var VER = { touched: false };
  var VER_SKEY = 'pos_abc_ver_reloaded_v1';
  window.__posVer = function (b) {
    b = String(b || ''); if (!b || !BUILD || b === BUILD) return;
    var done = ''; try { done = sessionStorage.getItem(VER_SKEY) || ''; } catch (e) { done = ''; }
    if (!VER.touched && !window.__posFromOAuth && done !== b) {
      try { sessionStorage.setItem(VER_SKEY, b); } catch (e) { /* 覚えられなくても1回は読み直す */ }
      location.reload(); return;
    }
    if (!ui.ver) return;
    ui.verText.textContent = '新しい版があります（いま ' + BUILD + ' → 新 ' + b + '）';
    ui.ver.hidden = false;
  };
  function verCheck() {
    try {
      var s = document.createElement('script');
      s.src = 'ver.js?t=' + Date.now();
      s.onload = s.onerror = function () { try { s.remove(); } catch (e) { /* 残っても害は無い */ } };
      document.head.appendChild(s);
    } catch (e) { /* 確かめられなくても画面は動く */ }
  }
  ['pointerdown', 'keydown'].forEach(function (ev) { document.addEventListener(ev, function () { VER.touched = true; }, { capture: true, once: true }); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') verCheck(); });
  setInterval(verCheck, 30 * 60 * 1000);

  window.PosBand = { busy: busy, progress: progress, fail: fail, nodata: nodata, dev: devClosed, gate: function (t) { gate(t, true, null); } };

  // ── 上に留まる物を積む（1218a）: 帯の下から積んで留まる。測るのは幅・高さだけ（読み込みの途中には測らない＝ResizeObserver の合図で）──
  //   時間帯動向（店舗別）: 元の画面が足す店の帯（fixed）の高さを、本文の上の空きと見出し（header）の留まる位置にする（--pb-sb・CSS）
  function stackStore() {
    var sb = $('storeBanner');
    if (!sb || typeof ResizeObserver !== 'function') return;
    var h0 = -1;
    new ResizeObserver(function () {
      var h = Math.ceil(sb.getBoundingClientRect().height);
      if (h !== h0) { h0 = h; document.documentElement.style.setProperty('--pb-sb', h + 'px'); }
    }).observe(sb);
  }
  //   単品分析の一覧（#tbl）: 表が枠より広いときだけ、左の列を枠の中で留める（順位・区分・名前が枠の 6 割までなら3列・広ければ名前の列だけ・それも広ければ付けない）
  function stickCols() {
    var t = $('tbl'), w = t && t.parentElement;
    if (!w || typeof ResizeObserver !== 'function') return;
    var last = '';
    var run = function () {
      var row = t.tHead && t.tHead.rows[0], mode = '', c1 = 0, c2 = 0;
      if (row && row.cells.length > 3 && w.clientWidth > 0 && t.getBoundingClientRect().width > w.clientWidth + 1) {
        var wd = function (i) { return row.cells[i].getBoundingClientRect().width; };   // 幅は留まっていても変わらない（位置は留まると変わるので測らない）
        var lim = w.clientWidth * 0.6;
        c1 = wd(0); c2 = c1 + wd(1);
        if (c2 + wd(2) <= lim) mode = 'pb-lc3'; else if (wd(2) <= lim) mode = 'pb-lc1';
      }
      var key = mode + '|' + c1.toFixed(2) + '|' + c2.toFixed(2);
      if (key === last) return;
      last = key;
      t.classList.toggle('pb-lc3', mode === 'pb-lc3'); t.classList.toggle('pb-lc1', mode === 'pb-lc1');
      t.style.setProperty('--pb-c1', c1.toFixed(2) + 'px'); t.style.setProperty('--pb-c2', c2.toFixed(2) + 'px');
    };
    var ro = new ResizeObserver(run); ro.observe(t); ro.observe(w);
    if (t.tHead && typeof MutationObserver === 'function') new MutationObserver(run).observe(t.tHead, { childList: true });   // 描き直して列の幅だけ変わったとき
  }

  function start() {
    buildBand();
    bindSearchMode();
    if (PAGE === 'item_abc_ui.html') stickCols();
    if (TB) setTimeout(stackStore, 0);   // 店の帯は、元の画面が DOMContentLoaded で足す（この start の後）
    watchMarks();
    waitSync();   // 帯を作る前に始まった読み込み（店えらびは開いてすぐ読む）の待ちも出す
    if (window.PosAuth) window.PosAuth.start(onReady, authUI); else gate('ログインの部品がありません。', true, null);
    setTimeout(verCheck, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
