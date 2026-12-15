/* ===== 分類階層エンジン（S4 4段化・2026-08-28 埋め込み）=====
   正本: 配信側の class_hier.js（この写しは公開の画面用。中身は正本と同じに保つ）
   この時点では**定義のみ**。既存の3段処理は一切変更していない。
   新列(cls2_code)が無いCSVでは detectSchema が旧3段を返すため、
   配線後も本番の現行exportでは従来どおり動く（受入 S4-4）。 */
/* 分類階層エンジン（2026-08-28 / S4 UI 4段化の中核）
 *
 * 【なぜ独立させたか】
 *   4段化は 6モードのUIに散らばる階層処理を書き換える作業になる。
 *   各ファイルで書き直すと必ず食い違うので、**1つのエンジンを作って全モードに配る**。
 *   まずここを Node で単体検証し、緑になってから本番HTMLへ埋め込む。
 *
 * 【設計の要（これを外すと必ず壊れる）】
 *   分類コードは**親パスとセットでしか意味を持たない**。
 *     cls4='1' は 青果/野菜 の下では「サラダ類」、精肉/牛肉 の下では「和牛」、
 *     日配の下では「冷凍食品」（実測30種以上）。
 *   ⇒ ノードのキーも名称の辞書も、必ず**フルパス**（'10|11|1|90'）で持つ。
 *      単一コードをキーにした瞬間、後勝ちで上書きされ 30種が1つに潰れる。
 *      （timeband_ui の CAT_MAP / CLS_MAP が現にこの形）
 *
 * 【新旧どちらのCSVでも動く】
 *   本番のexportは 9/9 まで旧3段（department / category / class）のまま。
 *   新列（cls2_code…）が**在れば4段、無ければ従来どおり3段**として動く。
 *   これにより S4-4「本番3モードの既存機能に退行がない」を満たす。
 */
(function (root) {
  "use strict";

  // 旧スキーマ: 部門 → カテゴリ → クラス
  var SCHEMA_OLD = {
    id: "old3",
    filterField: null,
    levels: [
      { key: "dept", label: "部門", code: "department", name: null },
      { key: "cat", label: "カテゴリ", code: "category", name: null },
      { key: "class", label: "クラス", code: "class", name: null }
    ]
  };

  // 新スキーマ: 分類1（フィルタ）＋ 部門 → 中分類 → 小分類 → クラス
  var SCHEMA_NEW = {
    id: "new4",
    filterField: { key: "cls1", label: "分類1", code: "cls1_code", name: "cls1_name" },
    levels: [
      { key: "cls2", label: "部門", code: "cls2_code", name: "cls2_name" },
      { key: "cls3", label: "中分類", code: "cls3_code", name: "cls3_name" },
      { key: "cls4", label: "小分類", code: "cls4_code", name: "cls4_name" },
      { key: "cls5", label: "クラス", code: "cls5_code", name: "cls5_name" }
    ]
  };

  var UNCLASSIFIED = "（未分類）";

  function norm(v) { return v == null ? "" : String(v).trim(); }

  /** CSVの1行（またはヘッダ配列）から、どちらのスキーマかを判定する。 */
  function detectSchema(headerOrRow) {
    var has = Array.isArray(headerOrRow)
      ? function (k) { return headerOrRow.indexOf(k) >= 0; }
      : function (k) { return Object.prototype.hasOwnProperty.call(headerOrRow, k); };
    return has("cls2_code") ? SCHEMA_NEW : SCHEMA_OLD;
  }

  /**
   * 階層の器。
   *   add(row) を行数ぶん呼ぶと、パスごとの名称と親子関係が育つ。
   *   キーは必ずフルパス。単一コードでは引けない（引けてはいけない）。
   */
  function Hierarchy(schema) {
    this.schema = schema;
    this.nameByPath = Object.create(null);   // 'depth\u0000path' -> 名称
    this.childrenOf = Object.create(null);   // 親パス -> {子コード: true}
    this.filterValues = Object.create(null); // 分類1コード -> 名称
  }

  /** 行から各段のコードを取り出す。空になった段より下は存在しない（浅い商品）。 */
  Hierarchy.prototype.codesOf = function (row) {
    var out = [];
    for (var i = 0; i < this.schema.levels.length; i++) {
      var c = norm(row[this.schema.levels[i].code]);
      if (c === "") break;
      out.push(c);
    }
    return out;
  };

  Hierarchy.prototype.filterOf = function (row) {
    var f = this.schema.filterField;
    return f ? norm(row[f.code]) : "";
  };

  /** パス配列 -> キー文字列。**この関数以外でキーを作らないこと。** */
  Hierarchy.prototype.pathKey = function (codes, depth) {
    var d = depth == null ? codes.length : depth;
    return codes.slice(0, d).join("|");
  };

  Hierarchy.prototype.add = function (row) {
    var codes = this.codesOf(row);
    for (var d = 1; d <= codes.length; d++) {
      var key = d + "\u0000" + this.pathKey(codes, d);
      var lv = this.schema.levels[d - 1];
      var nm = lv.name ? norm(row[lv.name]) : "";
      // 名称は「先に入った非空を採る」。サーバ側で正規名称に解決済みのため、
      // ここで多数決や上書きをする必要は無い（＝クライアントで名称が揺れない）。
      if (nm && !this.nameByPath[key]) this.nameByPath[key] = nm;
      var parent = (d - 1) + "\u0000" + this.pathKey(codes, d - 1);
      (this.childrenOf[parent] || (this.childrenOf[parent] = Object.create(null)))[codes[d - 1]] = true;
    }
    var f = this.schema.filterField;
    if (f) {
      var fc = norm(row[f.code]);
      if (fc) this.filterValues[fc] = norm(row[f.name]) || fc;
    }
    return codes;
  };

  /** 表示名。**depth と フルパスの両方**を渡すこと。コード単体では引けない。 */
  Hierarchy.prototype.nameAt = function (codes, depth) {
    if (!codes.length || depth < 1) return "";
    if (depth > codes.length) return "";
    var nm = this.nameByPath[depth + "\u0000" + this.pathKey(codes, depth)];
    if (nm) return nm;
    // 名称が無い＝新旧どちらでも起こりうる（旧CSVは名称列を持たない）。
    // コードをそのまま出す。**別の段の名称で埋めない**（取り違えの元）。
    return this.schema.levels[depth - 1].label + codes[depth - 1];
  };

  /** パンくず用。上位から順に [{depth,label,code,name}] を返す。 */
  Hierarchy.prototype.trail = function (codes) {
    var out = [];
    for (var d = 1; d <= codes.length; d++) {
      out.push({
        depth: d,
        label: this.schema.levels[d - 1].label,
        code: codes[d - 1],
        path: this.pathKey(codes, d),
        name: this.nameAt(codes, d)
      });
    }
    return out;
  };

  /** ある親パスの直下の子コード一覧（ドリルダウンの選択肢）。 */
  Hierarchy.prototype.childrenAt = function (codes, depth) {
    var parent = depth + "\u0000" + this.pathKey(codes, depth);
    var set = this.childrenOf[parent];
    if (!set) return [];
    var self = this;
    return Object.keys(set).sort(cmpCode).map(function (c) {
      var p = codes.slice(0, depth).concat([c]);
      return { code: c, path: self.pathKey(p, depth + 1), name: self.nameAt(p, depth + 1) };
    });
  };

  /** コードの並び順。数値なら数値順、そうでなければ文字順（新体系の英数字混在に備える）。 */
  function cmpCode(a, b) {
    var na = Number(a), nb = Number(b);
    var oka = a !== "" && isFinite(na), okb = b !== "" && isFinite(nb);
    if (oka && okb) return na - nb;
    if (oka) return -1;
    if (okb) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  /**
   * 絞り込み判定。
   *   flt.path : 上位から順のコード配列（[] なら全件）
   *   flt.cls1 : 分類1（SM / SM外 / 経費）。**階層ではなくフィルタ**
   */
  Hierarchy.prototype.pass = function (row, flt) {
    if (!flt) return true;
    if (flt.cls1 && this.filterOf(row) !== flt.cls1) return false;
    var want = flt.path || [];
    if (!want.length) return true;
    var codes = this.codesOf(row);
    for (var i = 0; i < want.length; i++) {
      if (!want[i]) continue;
      if (codes[i] !== want[i]) return false;
    }
    return true;
  };

  /**
   * 集計キーと表示名。level は 1..N（1=最上位）。
   * 段が足りない行（浅い商品・未分類）は**落とさず**「（未分類）」として残す。
   * 集計から黙って消すと、合計が合わない原因が誰にも分からなくなる（受入条件 S4-6）。
   */
  Hierarchy.prototype.groupOf = function (row, level) {
    var codes = this.codesOf(row);
    if (codes.length < level) {
      var shallow = this.pathKey(codes, codes.length);
      return {
        key: level + "\u0000" + shallow + "|" + UNCLASSIFIED,
        name: UNCLASSIFIED,
        codes: codes,
        unclassified: true
      };
    }
    return {
      key: level + "\u0000" + this.pathKey(codes, level),
      name: this.nameAt(codes, level),
      codes: codes.slice(0, level),
      unclassified: false
    };
  };

  /**
   * 集計。**画面と単体テストで同じコードを通す**ためにここへ置く。
   *   HTML側に集計を書くと Node で検証できず、目視に頼ることになる。
   *
   *   opts.cls1  : 分類1フィルタ（''で全件）
   *   opts.path  : 上位から順のコード配列（[]で最上位）
   *   opts.amt/qty: 金額・数量のフィールド名
   *   opts.abcA/abcB: ABCの累積構成比しきい値（既定 0.80 / 0.95）
   *
   * 返り値の rows は売上降順。**未分類も1グループとして必ず含める**（S4-6）。
   */
  Hierarchy.prototype.aggregate = function (rows, opts) {
    opts = opts || {};
    var level = (opts.path || []).length + 1;
    var isItem = level > this.schema.levels.length;
    var amtF = opts.amt || "sales_amt", qtyF = opts.qty || "sales_qty";
    var itemF = opts.item || "item_code", nameF = opts.itemName || "item_name";
    var flt = { cls1: opts.cls1 || "", path: opts.path || [] };
    var map = Object.create(null), order = [];
    var total = 0, tiers = Object.create(null);
    // 分類1フィルタを掛けると、**分類1そのものが空の行**（未分類）は落ちる。
    // 黙って落とすと合計が合わなくなり、原因が誰にも分からない。
    // 落とした分は数えて返し、画面に注記として出す（既存ABCの「分類不明」注記と同じ考え方）。
    var dropped = { n: 0, amt: 0 };

    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!this.pass(r, flt)) {
        if (flt.cls1 && this.filterOf(r) === "") {
          dropped.n++;
          dropped.amt += parseFloat(r[amtF]) || 0;
        }
        continue;
      }
      var amt = parseFloat(r[amtF]) || 0, qty = parseFloat(r[qtyF]) || 0;
      total += amt;
      var t = norm(r.resolve_tier);
      if (t) tiers[t] = (tiers[t] || 0) + 1;

      var key, name, uncl = false, code = null;
      if (isItem) {
        key = "I:" + norm(r[itemF]);
        name = norm(r[nameF]) || norm(r[itemF]);
      } else {
        var g = this.groupOf(r, level);
        key = g.key; name = g.name; uncl = g.unclassified;
        if (!uncl) code = g.codes[level - 1];
      }
      var row = map[key];
      if (!row) {
        row = map[key] = { key: key, name: name, code: code, unclassified: uncl,
                           amt: 0, qty: 0, n: 0, tiers: Object.create(null) };
        order.push(row);
      }
      row.amt += amt; row.qty += qty; row.n++;
      if (t) row.tiers[t] = (row.tiers[t] || 0) + 1;
    }

    order.sort(function (a, b) { return b.amt - a.amt; });
    var A = opts.abcA == null ? 0.80 : opts.abcA;
    var B = opts.abcB == null ? 0.95 : opts.abcB;
    var cum = 0;
    for (var j = 0; j < order.length; j++) {
      cum += order[j].amt;
      order[j].share = total > 0 ? order[j].amt / total : 0;
      order[j].cum = total > 0 ? cum / total : 0;
      order[j].abc = order[j].cum <= A ? "A" : order[j].cum <= B ? "B" : "C";
    }
    return {
      level: level, isItem: isItem,
      levelLabel: isItem ? "商品" : this.levelLabel(level),
      rows: order, total: total, tiers: tiers, dropped: dropped
    };
  };

  Hierarchy.prototype.levelLabel = function (level) {
    var lv = this.schema.levels[level - 1];
    return lv ? lv.label : String(level);
  };

  Hierarchy.prototype.depth = function () { return this.schema.levels.length; };

  var api = {
    SCHEMA_OLD: SCHEMA_OLD,
    SCHEMA_NEW: SCHEMA_NEW,
    UNCLASSIFIED: UNCLASSIFIED,
    detectSchema: detectSchema,
    Hierarchy: Hierarchy,
    cmpCode: cmpCode
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ClassHier = api;
})(typeof window !== "undefined" ? window : globalThis);

