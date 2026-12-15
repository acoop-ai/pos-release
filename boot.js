// Google から戻ったアドレスの # 以降（ログインの札）を、ほかの台本より先に取り出してアドレスから消す。
// 消さないと、履歴・画面のアドレス欄に札が残る。取り出した値は auth.js が合言葉（state）と照らしてから使う。
// あわせて、ログインの前に見ていた画面（?v=…&s=…）へアドレスを戻す（auth.js login が、決まった形のときだけ覚えておいた物）
(function () {
  try {
    var h = location.hash || '';
    if (/(^#|&)(access_token|error)=/.test(h)) {
      window.__oauthHash = h; window.__posFromOAuth = true;   // 戻った直後は、新しい版が見つかっても自動で読み直さない（ログインの途中のため）
      var back = '';
      try { back = sessionStorage.getItem('pos_abc_return_v1') || ''; sessionStorage.removeItem('pos_abc_return_v1'); } catch (e) { back = ''; }
      if (!/^\?v=(?:item|guide)(?:&s=[A-Za-z][A-Za-z0-9_-]{0,39})?$/.test(back)) back = '';
      history.replaceState(null, '', location.pathname + (back || location.search));
    }
  } catch (e) { /* 取り出せなくてもログイン画面から入り直せる */ }
})();
