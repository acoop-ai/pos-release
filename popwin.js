/* 小窓（共通の部品・版 1.0）: 押した所のすぐ横に、細かい中身を出す。決まり＝20_memory\feedback_details_on_click_popover.md
 * 直すのは _共通\小窓 の正だけ（写しは make_copies.py が書く）。外の部品なし。
 *   PopWin.open(押した所, { html, label, find, cls })  同じ所をもう一度押すと閉じる。開くのは1つだけ
 *     html … 中身。呼ぶ側で & < > " を直してから渡す（外から来た字をそのまま入れない）
 *     label … 読み上げの名前／find … 表を描き直したあとの、同じ所を返す関数（無ければ、描き直しで閉じる）／cls … 足す名前（warn＝注意の色）
 *   PopWin.close(true)＝閉じて、押した所へ戻る／PopWin.place()＝置き直す／PopWin.anchor()＝いま開いている所（無ければ null）
 *   押した所には aria-expanded と class pw-on が付く。置き場: 右 → 左 → すぐ下か上。閉じるのは もう一度押す・×・Esc・外を押す */
(function (root) {
  'use strict';
  var box = null, cur = null, raf = 0;
  function at() {
    if (!cur) return null;
    if (!cur.el.isConnected && cur.o.find) { var e = cur.o.find(); if (e) { mark(cur.el, false); cur.el = e; mark(e, true); } }
    return cur.el.isConnected ? cur.el : null;
  }
  function mark(el, on) { el.classList.toggle('pw-on', on); if (el.matches('button,a,[role="button"]')) el.setAttribute('aria-expanded', String(on)); }
  function place() {
    if (!cur) return;
    var el = at(); if (!el) { close(); return; }
    var r = el.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight, vw = document.documentElement.clientWidth, vh = window.innerHeight, x, y;
    if (r.bottom < 0 || r.top > vh || (!r.width && !r.height)) { close(); return; } // 押した所が画面から出た
    y = Math.max(8, Math.min(vh - h - 8, (r.top + r.bottom) / 2 - h / 2));
    if (r.right + 10 + w <= vw - 8) x = r.right + 10;
    else if (r.left - 10 - w >= 8) x = r.left - 10 - w;
    else { x = Math.max(8, Math.min(vw - w - 8, r.left)); y = vh - r.bottom >= r.top ? Math.min(r.bottom + 8, Math.max(8, vh - h - 8)) : Math.max(8, r.top - h - 8); }
    box.style.left = Math.round(x) + 'px'; box.style.top = Math.round(y) + 'px';
  }
  function later() { cancelAnimationFrame(raf); raf = requestAnimationFrame(place); }
  function close(back) {
    if (!cur) return; var el = cur.el; cur = null; mark(el, false); box.remove(); box = null;
    if (back && el.isConnected) { if (el.tabIndex < 0 && !el.matches('button,a,input,select')) return; el.focus({ preventScroll: true }); }
  }
  function open(el, o) {
    o = o || {}; var same = cur && at() === el; close(); if (same) return null;
    cur = { el: el, o: o }; mark(el, true);
    box = document.createElement('div'); box.className = 'pw' + (o.cls ? ' ' + o.cls : ''); box.tabIndex = -1; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', o.label || 'くわしく');
    var x = document.createElement('button'); x.type = 'button'; x.className = 'pw-x'; x.setAttribute('aria-label', '閉じる'); x.textContent = '×'; x.onclick = function () { close(true); };
    var b = document.createElement('div'); b.className = 'pw-b'; b.innerHTML = o.html || '';
    box.appendChild(x); box.appendChild(b); document.body.appendChild(box); place(); if (box) box.focus({ preventScroll: true });
    return b;
  }
  document.addEventListener('pointerdown', function (e) { if (!cur || box.contains(e.target) || cur.el.contains(e.target)) return; close(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && cur) { e.stopPropagation(); e.preventDefault(); close(true); } }, true);
  window.addEventListener('scroll', function (e) { if (cur && !(e.target.nodeType === 1 && box.contains(e.target))) later(); }, true);
  window.addEventListener('resize', function () { if (cur) later(); });
  root.PopWin = { version: '1.0', open: open, close: close, place: place, anchor: at };
})(window);
