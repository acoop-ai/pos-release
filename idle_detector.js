/*
 * idle_detector.js — Phase 2-A-3
 * 共通アイドル検知スニペット（POS 分析システム / 同接負荷削減）
 *
 * 仕様（ユーザー指示 2026-06-04）:
 *   - マウス move だけでは「利用していない」と判定（excluded）
 *   - 検知対象操作: click / keydown / touchstart / wheel / contextmenu
 *   - 10 分 (600s) 無操作 → 警告ダイアログ
 *       「10分間システム利用が検知されません。一度システムを閉じてもよろしいですか？」
 *   - 警告から +5 分 (300s) も無操作 → 自動 logout（/logout へ遷移しセッション破棄）
 *   - 「継続する」ボタンでカウンタリセット
 *   - 電源断は OS / ブラウザがセッションを切る前提 (タイマー側は何もしない)
 *
 * 注入方法: 各 HTML の </body> 直前に
 *   <script src="idle_detector.js" defer></script>
 * を 1 行追加するだけ。
 */
(function () {
  "use strict";
  if (window.__POS_IDLE_DETECTOR_INSTALLED__) return;
  window.__POS_IDLE_DETECTOR_INSTALLED__ = true;

  // ---- 設定値（必要なら sessionStorage で上書き可能）----
  var IDLE_WARN_MS  = 10 * 60 * 1000;  // 10 分で警告
  var IDLE_KILL_MS  =  5 * 60 * 1000;  // 警告後 +5 分で自動 close
  var TICK_MS       = 1000;             // チェック周期
  var LOGOUT_URL    = "/logout";        // POS サーバ準拠（dev も同じ）

  var lastActivity = Date.now();
  var warned = false;
  var killTimer = null;
  var overlay = null;
  var countdownEl = null;
  var countdownTimer = null;

  function recordActivity() {
    lastActivity = Date.now();
    if (warned) hideWarning();
  }

  // マウス move / scroll は除外（指示通り）
  ["click", "keydown", "touchstart", "wheel", "contextmenu"].forEach(function (ev) {
    window.addEventListener(ev, recordActivity, { passive: true, capture: true });
  });

  function buildOverlay() {
    var ov = document.createElement("div");
    ov.id = "__pos_idle_overlay__";
    ov.style.cssText = [
      "position:fixed", "inset:0", "z-index:2147483647",
      "background:rgba(0,0,0,0.55)",
      "display:flex", "align-items:center", "justify-content:center",
      "font-family:'Noto Sans JP',sans-serif"
    ].join(";");
    ov.innerHTML = (
      '<div role="dialog" aria-modal="true" style="background:#fff;border-radius:16px;'
      + 'padding:32px 36px;max-width:520px;width:88%;box-shadow:0 20px 60px rgba(0,0,0,.45);'
      + 'border-top:6px solid #f59e0b;text-align:center">'
      + '  <div style="font-size:42px;line-height:1">⏰</div>'
      + '  <h2 style="font-size:1.25rem;margin:.6rem 0 .4rem;color:#1a1a2e;font-weight:700">'
      + '    操作が10分間検知されません'
      + '  </h2>'
      + '  <p style="font-size:.95rem;color:#4a5568;line-height:1.6;margin-bottom:.8rem">'
      + '    画面を閉じ忘れていませんか？<br>'
      + '    サーバの同接負荷削減のため、このまま <span id="__pos_idle_cd__" style="font-weight:700;color:#dc2626">5:00</span> 経過すると自動でログアウトします。'
      + '  </p>'
      + '  <div style="display:flex;gap:.6rem;justify-content:center;margin-top:.8rem">'
      + '    <button id="__pos_idle_keep__" type="button" style="padding:.6rem 1.3rem;background:linear-gradient(135deg,#667eea,#764ba2);color:#fff;border:none;border-radius:8px;font-weight:700;font-size:.95rem;cursor:pointer">継続して使用する</button>'
      + '    <button id="__pos_idle_close__" type="button" style="padding:.6rem 1.3rem;background:#edf2f7;color:#1a1a2e;border:none;border-radius:8px;font-weight:700;font-size:.95rem;cursor:pointer">いま閉じる</button>'
      + '  </div>'
      + '  <p style="font-size:.75rem;color:#9ca3af;margin-top:1rem">'
      + '    ※ 同時接続による画面遅延を防ぐための機能です。閉じてもデータは保持されます。'
      + '  </p>'
      + '</div>'
    );
    document.body.appendChild(ov);
    document.getElementById("__pos_idle_keep__").addEventListener("click", function () {
      recordActivity();
      hideWarning();
    });
    document.getElementById("__pos_idle_close__").addEventListener("click", function () {
      doLogout();
    });
    return ov;
  }

  function showWarning() {
    if (warned) return;
    warned = true;
    if (!overlay) overlay = buildOverlay();
    overlay.style.display = "flex";
    countdownEl = document.getElementById("__pos_idle_cd__");
    var warnedAt = Date.now();
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(function () {
      var left = Math.max(0, IDLE_KILL_MS - (Date.now() - warnedAt));
      var m = Math.floor(left / 60000);
      var s = Math.floor((left % 60000) / 1000);
      if (countdownEl) countdownEl.textContent = m + ":" + (s < 10 ? "0" : "") + s;
      if (left <= 0) {
        clearInterval(countdownTimer);
        doLogout();
      }
    }, 1000);
  }

  function hideWarning() {
    warned = false;
    if (overlay) overlay.style.display = "none";
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
  }

  function doLogout() {
    if (countdownTimer) clearInterval(countdownTimer);
    try { window.stop(); } catch (e) {}
    // 多段フォールバック: 1) /logout 2) about:blank 3) window.close 4) modal を「タブを閉じてください」に置換
    var navigated = false;
    try { if (window.PosAuth) { window.PosAuth.logout(); } else { window.location.replace("index.html"); } navigated = true; } catch (e) {}   // 1217a
    if (!navigated) {
      try { window.location.href = LOGOUT_URL; navigated = true; } catch (e) {}
    }
    if (!navigated) {
      try { window.location.replace("about:blank"); navigated = true; } catch (e) {}
    }
    if (!navigated) {
      try { window.close(); } catch (e) {}
    }
    // フェールセーフ: 1.5秒経っても遷移できていなければ modal を「閉じてください」表示に置換
    setTimeout(function () {
      try {
        if (overlay && document.body.contains(overlay)) {
          overlay.innerHTML = (
            '<div style="background:#fff;border-radius:16px;padding:32px 36px;max-width:520px;width:88%;'
            + 'box-shadow:0 20px 60px rgba(0,0,0,.45);border-top:6px solid #dc2626;text-align:center">'
            + '  <div style="font-size:42px;line-height:1">🚪</div>'
            + '  <h2 style="font-size:1.25rem;margin:.6rem 0 .4rem;color:#1a1a2e;font-weight:700">セッションが終了しました</h2>'
            + '  <p style="font-size:.95rem;color:#4a5568;line-height:1.6">'
            + '    自動でこのページを閉じることができませんでした。<br>'
            + '    お手数ですが、<strong>ブラウザのタブの「×」</strong>でこのタブを閉じてください。'
            + '  </p>'
            + '</div>'
          );
          overlay.style.display = "flex";
        }
      } catch (e) {}
    }, 1500);
  }

  setInterval(function () {
    var idle = Date.now() - lastActivity;
    if (!warned && idle >= IDLE_WARN_MS) showWarning();
  }, TICK_MS);

  // 開発者向けデバッグ: コンソールで window.__posIdle.fastForward(540) と打つと 10 分間早送り
  window.__posIdle = {
    fastForward: function (sec) { lastActivity -= sec * 1000; },
    status: function () {
      return {
        idleSec: Math.round((Date.now() - lastActivity) / 1000),
        warned: warned,
        warnAt: IDLE_WARN_MS / 1000,
        killAt: (IDLE_WARN_MS + IDLE_KILL_MS) / 1000
      };
    },
    triggerWarn: function () { lastActivity = Date.now() - IDLE_WARN_MS; }
  };
})();
