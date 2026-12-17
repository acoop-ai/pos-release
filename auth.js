// ログインとアプリの7日の札（POS総合分析 段1）。店舗運営/MDの辞書（tenpo-release の auth.js）と同じ守り。
// 信頼境界:
//   - この画面の枠（GitHub Pages・公開）には数を一切置かない。数は窓口（GAS）が札を確かめてから返す
//   - Google から戻ったアドレスの # 以降は誰でも作れる値。この端末で出した合言葉（state）と一致したときだけ使う
//   - Google の札は、ログインの最初の1回だけ窓口へ渡す（startSession）。そのあとはアプリの札（7日）だけを送る
//   - 見られる人（ドメイン）は画面では決めない。窓口が呼び出しのたびに札とドメインを確かめる（画面の判断は書き換えられるため）
//   - 札の置き場は同じ公開元の全アプリで共有されるので、この画面だけの名前の鍵に置く
(function () {
  'use strict';
  var CONFIG = window.POS_CONFIG || {};
  var SESSION_KEY = 'pos_abc_session_v1';      // { s: アプリの札, exp: 期限（ミリ秒）, email }
  var STATE_KEY = 'pos_abc_oauth_state_v1';
  var STATE_MAX_AGE = 10 * 60 * 1000;
  var GIVEUP_MS = 30000;   // 開く・ログインの幕は 30 秒で待つのをやめ、理由と「もう一度」
  var store = {
    get: function (k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 保存できなくても今回は使える */ } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) { /* 同上 */ } }
  };
  var mem = null;   // 置き場に書けない端末でも、ページを開いている間は使える
  var RETURN_KEY = 'pos_abc_return_v1';        // ログインの前に見ていた画面（boot.js が戻ったときに使う・このタブの間だけ）
  var RETURN_RE = /^(?:index|store_picker|item_abc_ui|timeband_ui_v9_35|manual)\.html(?:\?store=[A-Za-z0-9_-]{1,8})?$/;   // 戻れるのは写した画面だけ（同じ置き場・決まった形）
  var CLIENT_RE = /^[A-Za-z0-9._-]{1,200}\.apps\.googleusercontent\.com$/;
  var UI = null;
  function ready() { return !!(CONFIG.gasUrl && !/^__/.test(CONFIG.gasUrl) && CONFIG.redirectUri && !/^__/.test(CONFIG.redirectUri)); }

  // ログインの設定の番号（Client ID）は、窓口の ping から受け取る（公開の画面とコードに書かない）。幕を出したときに先に聞いておき、押したら待たずに Google へ
  var clientId = '', clientP = null;
  function client() {
    if (clientId) return Promise.resolve(clientId);
    if (clientP) return clientP;
    clientP = post({ action: 'ping' }, GIVEUP_MS).then(function (r) {
      clientP = null;
      var c = r && r.ok ? String(r.clientId || '') : '';
      if (!CLIENT_RE.test(c)) { var e = new Error('noclient'); e.code = 'NOCLIENT'; throw e; }
      clientId = c; return c;
    }, function (e) { clientP = null; throw e; });
    return clientP;
  }

  function randomState() { var a = new Uint8Array(16); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function login() {
    try {
      var here = (location.pathname.split('/').pop() || 'index.html') + location.search;
      if (RETURN_RE.test(here)) sessionStorage.setItem(RETURN_KEY, here); else sessionStorage.removeItem(RETURN_KEY);
    } catch (e) { /* 戻れなくてもホームから入り直せる */ }
    return client().then(function (cid) {
      var now = Date.now(), s = randomState();
      var pending = (store.get(STATE_KEY) || []).filter(function (x) { return now - x.t < STATE_MAX_AGE; }).slice(-4);
      pending.push({ s: s, t: now });
      store.set(STATE_KEY, pending);
      var q = new URLSearchParams({ client_id: cid, redirect_uri: CONFIG.redirectUri, response_type: 'token', scope: 'openid email', include_granted_scopes: 'true', prompt: 'select_account', state: s });
      location.assign((CONFIG.authUrl || 'https://accounts.google.com/o/oauth2/v2/auth') + '?' + q.toString());
    }, function (e) {
      if (!UI) return;
      if (e && e.code === 'NOCLIENT') { UI.gate('ログインの設定がまだ済んでいません。担当者にお知らせください。', true, null); return; }
      UI.retry({ text: UI.netText(e), retry: login });
    });
  }
  /** Google から戻ったときの札（boot.js がアドレスから取り出しておいたもの）。合言葉が合うときだけ */
  function consumeRedirect() {
    var h = window.__oauthHash; window.__oauthHash = null;
    if (!h) return null;
    var p = new URLSearchParams(h.replace(/^#/, '')), now = Date.now();
    var pending = store.get(STATE_KEY) || [];
    var hit = pending.filter(function (x) { return x.s === p.get('state') && now - x.t < STATE_MAX_AGE; })[0];
    var rest = pending.filter(function (x) { return x !== hit && now - x.t < STATE_MAX_AGE; });
    if (rest.length) store.set(STATE_KEY, rest); else store.del(STATE_KEY);
    if (!hit) return { error: 'ログインを確かめられませんでした（時間がたちすぎたか、別の画面から始めたログインです）。もう一度ログインしてください。' };
    if (p.get('error')) return { error: p.get('error') === 'access_denied' ? 'ログインが取り消されました。' : 'ログインに失敗しました。もう一度お試しください。' };
    if (!p.get('access_token')) return { error: 'ログインに失敗しました。もう一度お試しください。' };
    return { google: p.get('access_token') };
  }
  /** 窓口へ送る。giveUp（ミリ秒）を渡すと、その時間で待つのをやめる。
   *  通信の失敗は code＝'NETWORK'、待つのをやめたときは code＝'TIMEOUT' の誤りで返す */
  function post(body, giveUp) {
    var ctl = giveUp > 0 && typeof AbortController === 'function' ? new AbortController() : null, gave = false;
    var timer = ctl ? setTimeout(function () { gave = true; ctl.abort(); }, giveUp) : 0;
    var opt = { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' };
    if (ctl) opt.signal = ctl.signal;
    return fetch(CONFIG.gasUrl, opt).then(function (r) { return r.json(); }).then(function (j) { clearTimeout(timer); return j; }, function () {
      clearTimeout(timer); var e = new Error(gave ? 'timeout' : 'network'); e.code = gave ? 'TIMEOUT' : 'NETWORK'; throw e;
    });
  }
  function session() {
    var s = mem || store.get(SESSION_KEY);
    return s && s.s && s.exp > Date.now() + 60000 ? s : null;
  }
  /** Google の札を、アプリの札に替える（ログインの最初の1回） */
  //   札と一緒に目次も受け取る（withIndex＝往復を1つ減らす）。目次は数の読み手（pos_reader.js）が最初の1回だけ使う
  var primedIndex = null;
  function exchange(googleToken) {
    return post({ action: 'startSession', accessToken: googleToken, withIndex: true }, GIVEUP_MS).then(function (r) {
      if (r && r.ok && r.session) {
        mem = { s: r.session, exp: r.expiresAt, email: r.email }; store.set(SESSION_KEY, mem);
        primedIndex = (r.index && typeof r.index === 'object') ? r.index : null;
        return { ok: true };
      }
      return r || { ok: false, error: 'ログインできませんでした。' };
    });
  }
  /** ログインの返事に入っていた目次を1回だけ渡す（無ければ null＝読み手が窓口に頼む） */
  function takeIndex() { var x = primedIndex; primedIndex = null; return x; }
  function forgetGuide() { try { sessionStorage.removeItem('pos_guide_v1'); } catch (e) { /* 無ければよい */ } }   // 利用ガイドの控え（pos_band.js）
  /** 窓口を呼ぶ（札を添える）。札が通らないときは札を捨てる（呼んだ側がログインの幕を出す） */
  function call(action, extra, opt) {
    var s = session();
    if (!s) return Promise.resolve({ ok: false, auth: true, error: 'ログインの期限が切れました。もう一度ログインしてください。' });
    return post(Object.assign({ action: action, session: s.s }, extra || {}), opt && opt.giveUp).then(function (r) {
      if (r && r.auth) { mem = null; store.del(SESSION_KEY); forgetGuide(); }
      return r;
    });
  }
  /** この端末の札と、この端末に控えた数を捨てる（Google の許可は取り消さない＝ほかのアプリ・端末を落とさない） */
  function logout() {
    mem = null; store.del(SESSION_KEY); forgetGuide();
    var done = function () { location.replace('index.html'); };   // ホームへ（全店の画面を開き直して数を取り寄せ直さない）
    if (window.PosReader) window.PosReader.clear().then(done, done); else done();
  }

  /** はじめ: 戻り → いまの札 → ログインの画面 の順に見て、通れば onReady(email) */
  function start(onReady, ui) {
    UI = ui;
    if (!ready()) { ui.gate('いま準備中です。公開の準備ができたら、ここからログインできるようになります。', true, null); return; }
    var back = consumeRedirect();
    if (back && back.error) { client().catch(function () {}); ui.gate(back.error, true, login); return; }
    var go = function () { onReady(session().email); };
    var again = function (tok) {
      ui.busy('ログインを確かめています…');
      exchange(tok).then(function (r) {
        if (r.ok) { go(); return; }
        if (r.dev && ui.dev) { ui.dev(); return; }   // 開発中（窓口が PO のほかに答えない）
        if (r.retry) { ui.retry({ text: r.error || 'ログインできませんでした。', retry: function () { again(tok); }, close: login }); return; }
        ui.gate(r.error || 'ログインできませんでした。', true, login);
      }, function (e) {
        ui.retry({ text: ui.netText(e), retry: function () { again(tok); }, close: login });
      });
    };
    if (back && back.google) { again(back.google); return; }
    if (session()) { go(); return; }
    client().catch(function () {});   // 押す前に、ログインの設定の番号を聞いておく（押したら待たない）
    ui.gate('会社の Google アカウントでログインしてください。', false, login);
  }
  window.PosAuth = { start: start, call: call, login: login, logout: logout, session: session, takeIndex: takeIndex, prepare: function () { client().catch(function () {}); }, GIVEUP_MS: GIVEUP_MS };
})();
