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
    ui.bee = E('span', 'pb-bee'); ui.bee.id = 'pbBee'; ui.bee.setAttribute('aria-live', 'polite');
    ui.ver = E('span', 'pb-ver'); ui.ver.hidden = true; ui.verText = E('span', '', '');
    var vb = E('button', 'pb-btn', '読み直す'); vb.type = 'button'; vb.addEventListener('click', function () { location.reload(); });
    ui.ver.appendChild(ui.verText); ui.ver.appendChild(vb);
    ui.who = E('span', 'pb-who', '');
    ui.out = E('button', 'pb-btn', 'ログアウト'); ui.out.type = 'button'; ui.out.id = 'pbOut'; ui.out.hidden = true;
    ui.out.addEventListener('click', function () { if (window.PosAuth) window.PosAuth.logout(); });
    var ver = E('span', 'pb-ai', '版 ' + BUILD); ver.id = 'pbVerNow';   // 画面の版はここで確かめる（上の帯の右端）
    [top, back, title, ui.bee, E('span', 'pb-sp'), ui.ver, ui.who, ui.out, ver].forEach(function (x) { b.appendChild(x); });
    document.body.insertBefore(b, document.body.firstChild);
    // 生成AIの表示は、画面のいちばん下に小さく1行（決まり）。利用ガイドは本文の最後に同じ字があるので出さない
    if (PAGE !== 'manual.html') { var foot = E('p', 'pb-foot', '生成物の作成にAIを利用しています。'); foot.id = 'pbFoot'; document.body.appendChild(foot); }

    ui.gate = E('div', 'pb-gate'); ui.gate.hidden = true; ui.gate.id = 'pbGate';
    var card = E('div', 'pb-card');
    ui.gateH1 = E('h1', '', 'POS分析システム'); card.appendChild(ui.gateH1);
    ui.gateMsg = E('p', '', '');
    ui.gateBtn = E('button', 'pb-go', '会社の Google でログイン'); ui.gateBtn.type = 'button'; ui.gateBtn.id = 'pbGateGo';
    ui.gateBtn.addEventListener('click', function () { if (ui.gateFn) { ui.gateBtn.disabled = true; ui.gateFn(); } });
    card.appendChild(ui.gateMsg); card.appendChild(ui.gateBtn);
    ui.gateNote = E('p', 'pb-note', '本部のアカウントでログインします。パスワードは Google の画面（accounts.google.com）でだけ入れてください。'); card.appendChild(ui.gateNote);
    ui.gate.appendChild(card);
    document.body.appendChild(ui.gate);

    ui.layer = E('div', 'pb-layer'); ui.layer.hidden = true; ui.layer.id = 'pbLayer';
    document.body.appendChild(ui.layer);
  }

  // ── 待ち（帯の中にミツバチ。0.3 秒までに終われば何も出さない）──
  var busyN = 0, busyH = null, prog = null;
  function beeWait(text) {
    if (!window.Mitsubachi || !ui.bee) return null;
    return window.Mitsubachi.wait(ui.bee, { text: text, place: 'inline', delay: 300 });
  }
  function busy() {
    busyN++;
    if (busyN === 1 && !prog && !busyH) busyH = beeWait('数を取り寄せています');
    var ended = false;
    return { end: function () { if (ended) return; ended = true; busyN--; if (busyN <= 0) { busyN = 0; if (busyH) { busyH.end(); busyH = null; } } } };
  }
  function progress(label, total) {
    if (busyH) { busyH.end(); busyH = null; }
    var h = beeWait(label + '（0/' + total + '）'), me = { done: 0 };
    prog = me;
    return {
      set: function (d) { me.done = d; if (h && h.stage) h.stage(label + '（' + d + '/' + total + '）'); if (h && h.progress) h.progress(total ? d / total : 1); },
      end: function () { if (h) h.end(); h = null; if (prog === me) prog = null; if (busyN > 0 && !busyH) busyH = beeWait('数を取り寄せています'); }
    };
  }
  function netText(e) {
    if (e && e.code === 'TIMEOUT') return '待っても返事がありませんでした（窓口が混んでいるかもしれません）。通信を確かめてから、もう一度押してください。';
    if (e && e.code === 'VERSION') return String(e.message || '');
    if (e && e.pos && e.message) return String(e.message);
    return '窓口につながりませんでした（通信の切れ目かもしれません）。もう一度押してください。';
  }
  // 誤り: 1枚の札にまとめる（同時に落ちた読み込みを、もう一度で全部やり直す）
  var failQ = [], failBox = null;
  function fail(e, retry, giveUp) {
    failQ.push({ retry: retry, giveUp: giveUp });
    if (failBox || !window.Mitsubachi) { if (!window.Mitsubachi) { var q0 = failQ; failQ = []; q0.forEach(function (x) { x.giveUp(); }); } return; }
    ui.layer.hidden = false;
    failBox = window.Mitsubachi.error(ui.layer, {
      title: '数を取り寄せられませんでした', text: netText(e),
      onRetry: function () { var q = failQ; failQ = []; ui.layer.replaceChildren(); ui.layer.hidden = true; failBox = null; q.forEach(function (x) { x.retry(); }); },
      closeLabel: '閉じる',
      onClose: function () { var q = failQ; failQ = []; ui.layer.replaceChildren(); ui.layer.hidden = true; failBox = null; q.forEach(function (x) { x.giveUp(); }); }
    });
  }
  var nodataShown = false;
  function nodata() {
    if (nodataShown || !window.Mitsubachi) return;
    nodataShown = true;
    ui.layer.hidden = false;
    window.Mitsubachi.empty(ui.layer, { title: '数がまだ届いていません', text: '毎朝の取り込みのあとに届きます。少し待ってから、もう一度開いてください。', actionLabel: 'もう一度開く', onAction: function () { location.reload(); } });
  }

  // ── ログイン（PosAuth の幕の形）──
  function gate(text, isErr, fn) {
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
    if (ui.layer) { ui.layer.hidden = true; ui.layer.replaceChildren(); }
    if (window.PosReader) window.PosReader.clear();   // この端末に前に控えた数も目次も消す（窓口が答えない人の手元に残さない）
  }
  var authUI = {
    gate: gate,
    dev: devClosed,
    busy: function (text) { ui.gate.hidden = false; ui.gateMsg.textContent = text; ui.gateMsg.className = ''; ui.gateBtn.hidden = true; },
    retry: function (o) {
      ui.gate.hidden = false; ui.gateMsg.textContent = o.text; ui.gateMsg.className = 'pb-err';
      ui.gateFn = o.retry; ui.gateBtn.textContent = 'もう一度ためす'; ui.gateBtn.hidden = false; ui.gateBtn.disabled = false;
    },
    netText: netText
  };
  function onReady(email) {
    ui.gate.hidden = true;
    ui.who.textContent = email || '';
    ui.out.hidden = false;
    var back = window.__posReturn; window.__posReturn = null;
    if (back && PAGES.test(back) && back !== PAGE + location.search) { location.replace(back); return; }
    if (window.PosShim) window.PosShim.ready();
    if (PAGE === 'manual.html') loadGuide();
    // 目次を先に手元へ（ログインの返事に入っていた物はここで控える＝次の画面で窓口を待たない）。ホームは数を読まないので、裏で
    else if (HOME && window.PosReader) setTimeout(function () {
      window.PosReader.index(false).then(function () {
        // 店えらびが最初に読む小さな2つ（店の表・月の一覧）も手元の控えへ（次の画面で窓口を待たない）
        var names = [];
        ['store_master_latest.csv', 'manifest.json'].forEach(function (p) { var m = window.PosReader.mirror(p); if (m) names = names.concat(m.names); });
        if (names.length) return window.PosReader.fetchBytes(names, { keep: false });
      }).catch(function (e) { if (e && e.dev) devClosed(); /* ほかは数を読む画面で取り直す */ });
    }, 0);
  }

  // ── 利用ガイドの本文（窓口の Guide.html・ログインした人だけ）。決まった札と属性だけを残して入れる ──
  var G_TAGS = /^(?:SECTION|DIV|H2|H3|H4|P|UL|OL|LI|TABLE|THEAD|TBODY|TR|TH|TD|STRONG|EM|B|I|BR|SPAN|SMALL|CODE|A|HR|DL|DT|DD|BLOCKQUOTE|KBD|FOOTER|SUP|SUB|MARK|CAPTION)$/;
  var G_ATTR = /^(?:class|id|colspan|rowspan|title|style|href)$/;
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
  function loadGuide() {
    var host = $('pbGuideBody');
    if (!host || !window.PosAuth) return;
    var w = busy();
    window.PosAuth.call('guide', null, { giveUp: window.PosAuth.GIVEUP_MS }).then(function (r) {
      w.end();
      if (r && r.auth) { gate(r.error, true, null); return; }
      if (r && r.dev) { devClosed(); return; }
      if (!r || !r.ok || typeof r.html !== 'string') { fail({ pos: true, message: (r && r.error) || '利用ガイドを読めませんでした。' }, loadGuide, function () {}); return; }
      host.replaceChildren(cleanGuide(r.html));
      if (typeof window.__pbGuideSpy === 'function') window.__pbGuideSpy();
      var id = (location.hash || '').slice(1), el = /^[A-Za-z0-9_-]{1,60}$/.test(id) ? document.getElementById(id) : null;
      if (el) el.scrollIntoView({ behavior: 'instant' });
    }, function (e) { w.end(); fail(e, loadGuide, function () {}); });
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

  function start() {
    buildBand();
    bindSearchMode();
    if (window.PosAuth) window.PosAuth.start(onReady, authUI); else gate('ログインの部品がありません。', true, null);
    setTimeout(verCheck, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
