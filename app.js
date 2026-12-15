"use strict";
/* POS総合分析 単品ABC・ロス率分析（段1・GitHub Pages 版）
 *   もとは HQ の画面（item_abc_ui.html）。2026-12-11 に写して、数の取り方だけを窓口（GAS）経由に替えた。
 *   計算・商品名の決め方（店×コードごとの最新日の販売時の名前）は変えていない。
 * 信頼境界:
 *   - 数・店や商品の名前は、窓口から来る配信の束（店の POS に登録された名前を含む）＝外から来た字。
 *     画面へは textContent・DOM でだけ入れる（innerHTML に数や名前を混ぜない）。
 *   - 読み口は pos_reader.js の1つだけ（窓口の index・get と、この端末の控え）。札は auth.js だけが持つ。
 *   - この画面の枠（公開）には数・店の名前を置かない。店の並び（store_order.js）は店番号とまとまりの名前だけ。
 * 束（pos_gas_bundles.py が作る）:
 *   表＝t_*（開いたときに1回）・カレンダー＝days・商品＝item_s{店}_d{新部門}_{年月}／item_all_d{新部門}_{年月}
 *   ロス（売上・値引）＝loss_s{店}_{年月}／loss_all_{年月}・廃棄＝waste_{販売日の年月}（行の日付は計上日のまま）
 */
const T_NAMES = {
  store:"t_store_master", item:"t_item_master",
  wasteOv:"t_waste_overrides",        // 2026-08-27: 廃棄の手動補正の内容。該当日を見ている人に「補正済み」と伝えるため。
  clsRules:"t_class_display_rules",   // ABC_CLS_RULES_V1（2026-09-25・PO ゲート2 9/18）: 分類の表示の決まり（HQ 管理の表1か所）
  clsActive:"t_class_active",         // 取引のあった中分類の一覧
  dataGap:"t_data_gap_notice", wasteEx:"t_waste_excluded", nameSplit:"t_item_name_split",
  days:"days"                         // カレンダー: 日 → その日に数のある店
};
const B_ITEM_S   = (st, dept, ym)=> `item_s${st}_d${dept}_${ym}`;
const B_ITEM_ALL = (dept, ym)=> `item_all_d${dept}_${ym}`;
const B_LOSS_S   = (st, ym)=> `loss_s${st}_${ym}`;
const B_LOSS_ALL = (ym)=> `loss_all_${ym}`;
const B_WASTE    = (ym)=> `waste_${ym}`;

// エリア定義（timeband 総合分析と同一）: 首都圏=1G,2G / 北関東=JAF,4G
const REGION_OF = { "1G":"首都圏", "2G":"首都圏", "JAF":"北関東", "4G":"北関東" };
const AREA_ORDER = ["1G","2G","JAF","4G"];

const state = { sel:{},   // ABC_HIER_MULTI_V1: 段ごとに選んでいるもの { 段: [キー…] }（空＝すべて）。state.clsSel は sel[1]（中分類）の別名
  stores:{}, items:{}, wasteOv:[], agg:"avg", result:null,
                deptName:{}, catName:{}, clsName:{},
                thr:{}, thrAdmin:{}, thrMode:"user", adminEditing:false, _ready:false, abcMode:"normal",
                abcGroupDepth:null };   // ABC_GROUPBY_V1: まとめる段（1起点の段数）。null=既定＝1つ上の段
Object.defineProperty(state, "clsSel", { get(){ return state.sel[1]||[]; }, set(v){ state.sel[1]=v; } });   // ABC_HIER_MULTI_V1: V1 の名前のまま読める
// 組込み既定の閾値（管理者デフォルト・自分の設定とも未設定時のフォールバック）
const THR_BUILTIN = { lb:5, ly:15, lr:20, wb:0, wy:1, wr:2 };
// 30%超（ロス率 or 値引率）＝緊急対策アラート閾値
const EMERGENCY_RATE = 0.30;
// 部門/カテゴリ別の組込み既定（旧スタンドアロンABCアプリ 農産/畜産/水産/惣菜 の色分け閾値を移植）
// ロス率＝lb未満🟦／lb〜ly⬜／ly〜lr🟨／lr以上🟥。値引率も同閾値。廃棄率＝wr以上🟥（wb=0で0%🟦）。
const THR_FRESH = { lb:3, ly:8,  lr:13, wb:0, wy:0.3,  wr:0.3  }; // 鮮魚・精肉（生鮮）
const THR_DRIED = { lb:0, ly:3,  lr:8,  wb:0, wy:0.01, wr:0.01 }; // 塩干・加工肉・日配・グロッサリー（>0で廃棄🟥）
const THR_NOSAN = { lb:0, ly:2,  lr:5,  wb:0, wy:0.1,  wr:0.1  }; // 農産
const THR_SOZAI = { lb:5, ly:15, lr:20, wb:0, wy:1,    wr:2    }; // 惣菜
const BUILTIN_DEPT_THR = { "10":THR_NOSAN, "20":THR_FRESH, "30":THR_FRESH, "40":THR_SOZAI, "50":THR_DRIED };
// 2026-09-07 PO確定: 新分類で水産>塩干の番号が 36→33 に変わった。
//   🔴 **新旧の両方を残す**。9/12頃まで単品ABCは旧配信(items)を読むため、
//   片方だけにすると切り替わるまでの間しきい値が当たらない（Dev推奨・当方も同意）。
//   恒久的に両方あっても害はない（旧36は新体系に存在せず、新33は旧体系に存在しない）。
//   PO意図: 生肉と加工品、鮮魚と塩干は日持ちが違う。日持ちする側は厳しめの THR_DRIED。
//   精肉>加工品(20|26)は新体系でも同じ番号のため変更なし。部門5件も番号が同じで変更不要。
const BUILTIN_CAT_THR  = { "20|26":THR_DRIED,   // 精肉>加工品（旧新とも同じ番号）
                           "30|36":THR_DRIED,   // 水産>塩干（**旧**分類・移行期間用）
                           "30|33":THR_DRIED };  // 水産>塩干（**新**分類）
// 部門(＋カテゴリ)から組込み既定を返す。未定義部門は グロッサリー扱い＝塩干プロファイル。
function builtinThr(dept, cat){
  if(cat && BUILTIN_CAT_THR[dept+"|"+cat]) return BUILTIN_CAT_THR[dept+"|"+cat];
  if(BUILTIN_DEPT_THR[dept]) return BUILTIN_DEPT_THR[dept];
  return THR_DRIED;
}
// グループの 部門/カテゴリコードを取得
function groupDeptCat(g, level){
  if(level==="item"){ const it=state.itemsCanon[g.key]||state.items[g.key]; if(it) return {dept:normCode(it.department_code), cat:normCode(it.category_code)}; return {dept:"",cat:""}; }
  // ABC_GROUPBY_V1(S4): グループ行は g.dept/g.cat を持たない（パスで持つ）。
  //   しきい値は**旧コードのまま引く**方針なので、ここは商品マスタ由来の値を使う
  //   item レベルの分岐が主経路。分類レベルはパスの1段目・2段目を使う。
  const _p = hierPathOfGroup(g);
  return {dept:(g.dept||_p[0]||""), cat:(g.cat||_p[1]||"")};
}

// parseCsv・normCode・canonItem・nsSplitByDept は pos_lib.js（裏の作業役と同じ物）。
// 3けた区切り: toLocaleString を何千回も呼ばない（呼ぶたびに書式の部品を作り直して重い）。前と同じ字になる書式を1つずつ作って使い回す
const _nf0 = new Intl.NumberFormat("ja-JP");
const _nf1 = new Intl.NumberFormat("ja-JP", { minimumFractionDigits:1, maximumFractionDigits:1 });
function fmtJPY(n){ if(!isFinite(n)) return "-"; return _nf0.format(Math.round(n)); }
function fmtInt(n){ if(!isFinite(n)) return "-"; return _nf0.format(Math.round(n)); }
// 数量表示：合計モードは整数（1パック単位）。平均モードは小数第1位（3個÷20日=0.15等が0で消えないように）。
function fmtQ(n){ if(!isFinite(n)) return "—"; return state.agg==="avg" ? _nf1.format(n) : _nf0.format(Math.round(n)); }

/* ===== 画面の部品: 要素を作る（字は textContent・属性は setAttribute。HTML として読まない） ===== */
function h(tag, attrs, ...kids){
  const e=document.createElement(tag);
  if(attrs) for(const k in attrs){
    const v=attrs[k]; if(v==null || v===false) continue;
    if(k==="class") e.className=v;
    else if(k==="style") e.style.cssText=v;
    else if(k==="text") e.textContent=v;
    else if(k==="dataset") Object.assign(e.dataset, v);
    else if(k.slice(0,2)==="on" && typeof v==="function") e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v===true ? "" : String(v));
  }
  _kids(e, kids);
  return e;
}
function _kids(e, kids){
  for(const c of kids){
    if(c==null || c===false) continue;
    if(Array.isArray(c)){ _kids(e, c); continue; }
    e.appendChild((c instanceof Node) ? c : document.createTextNode(String(c)));
  }
}
const SVG_NS="http://www.w3.org/2000/svg";
function sv(tag, attrs, ...kids){
  const e=document.createElementNS(SVG_NS, tag);
  if(attrs) for(const k in attrs){ const v=attrs[k]; if(v==null) continue; if(k==="text") e.textContent=v; else e.setAttribute(k, String(v)); }
  _kids(e, kids);
  return e;
}
// 見出しの字（固定の字）＋値（外から来た字）を並べる短い道具
function bold(t){ return h("b", null, t); }
function fmtPct(n){ if(!isFinite(n)) return "—"; return (n*100).toFixed(1)+"%"; }
function setStatus(t){ document.getElementById("status").textContent = t; }
function setProg(p){ const f=document.getElementById("progFill"); document.getElementById("prog").style.display = (p>=0&&p<100)?"":"none"; f.style.width=(p<0?0:p>100?100:p)+"%"; }
function ymd(d){ return d.toISOString().slice(0,10); }
function toKey(isoDate){ return isoDate.replace(/-/g,""); } // YYYY-MM-DD -> YYYYMMDD

    // 2026-08-22 HQ-Claude: 事前生成物の鮮度を利用者に見せる（Dev承認 §0-⑤）。
    //   古いまま静かに正しい顔をする異常は、表示が無いと誰も気づけないため。
    function _renderDataFresh(genAt) {
      try {
        var el = document.getElementById("dataFreshPill");
        if (!el || !genAt) return;
        var d = new Date(String(genAt).replace(" ", "T"));
        if (isNaN(d.getTime())) return;
        var p = function (n) { return String(n).padStart(2, "0"); };
        el.textContent = "データ更新：" + d.getFullYear() + "/" + p(d.getMonth() + 1) + "/" +
          p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
        var hrs = (Date.now() - d.getTime()) / 3600000;
        if (hrs > 36) {                       // 日次更新なので36時間超は明らかに異常
          el.style.background = "#c53030"; el.style.color = "#fff";
          el.title = "最終更新から約" + Math.floor(hrs) + "時間経過しています";
        }
      } catch (e) { /* 表示だけの機能なので、失敗しても本体を止めない */ }
    }
// 表（t_*）と days を1回の読み口でまとめて読む（控えにあれば窓口を呼ばない）。店・商品の表が無ければ止める
async function loadTables(){
  const r = await PosReader.fetchMany(Object.values(T_NAMES));
  const tx = (k)=> r.text.get(T_NAMES[k]);
  if(tx("store")==null || tx("item")==null) throw Object.assign(new Error("店・商品の表が届いていません。担当者にお知らせください。"), { pos:true });
  return tx;
}
async function init(){
  setStatus("表を読み込み中…");
  const tx = await loadTables();
  const stores = parseCsv(tx("store")), items = parseCsv(tx("item"));
  // 小さい一覧。無くても本体は動かす（告知が出ないだけ）。
  state.wasteOv = parseCsv(tx("wasteOv")||"");
  state.dataGap = parseCsv(tx("dataGap")||"");    // DATA_GAP_NOTICE_V1
  state.wasteEx = parseCsv(tx("wasteEx")||"");    // WASTE_NO_POS_V1
  // NAME_SPLIT_DEPT_V1: 商品名のお知らせは部門で分けるので、商品マスタを読んだ後（下の restoreFilters の後）で読む
  loadClsRules(tx("clsRules"));  // ABC_CLS_RULES_V1: 1KB。読めなければ state.clsRules=null＝今までどおり
  const meta = PosReader.meta() || {};
  _renderDataFresh(meta.source_generated_at || meta.generated_at);   // 2026-08-22: 鮮度表示（表示のみ）。配信の作られた時刻
  // 店舗マスタ
  for(const s of stores) state.stores[normCode(s.store_code)] = { code:normCode(s.store_code), name:s.store_name, area:normCode(s.area_code) };
  // 商品マスタ → 名称マップ＋階層マップ（部門▸カテゴリ▸クラス）＋正規化逆引き
  state.deptCats = {};   // dept -> {cat:name}
  state.catClasses = {}; // dept|cat -> {class:name}
  state.masterCanon = {};// canon(item_code) -> {d,c,cl}（廃棄の部門逆引き用）
  state.itemsCanon = {}; // canon(item_code) -> item（商品名の桁ズレ吸収）
  hierInit(items);       // S4: 商品マスタの列で3段/4段を確定（cls2_code の有無）。以降の階層処理はこれに従う
  for(const it of items){
    // バグ①: item_master に紛れ込んだ非商品行（部門名がエリアコード形＝「4G」等のPOS/時間帯データ行）を除外。
    //   これを取り込むと「部門: 4G」のような偽部門が生成され、部門フィルタに混ざる。
    const dName0 = String(it.department_name||"").trim();
    if(AREA_ORDER.includes(dName0) || /^\d[A-Z]$/.test(dName0)) continue;
    const d=normCode(it.department_code), c=normCode(it.category_code), cl=normCode(it.class_code);
    state.items[normCode(it.item_code)] = it;
    const cc=canonItem(it.item_code); if(cc){ state.itemsCanon[cc]=it; state.masterCanon[cc]={d,c,cl,p:hierCodesOfMaster(it)}; }
    if(d) state.deptName[d] = it.department_name || d;
    if(d&&c){ state.catName[d+"|"+c] = it.category_name || c; (state.deptCats[d]=state.deptCats[d]||{})[c]=it.category_name||c; }
    // バグ②: クラス名が空欄のときはコード直表示ではなくカテゴリ名でフォールバック（例 テナント４/430103 → 「テナント４」）。
    if(d&&c&&cl){ const clNm = it.class_name || it.category_name || cl; state.clsName[d+"|"+c+"|"+cl] = clNm; (state.catClasses[d+"|"+c]=state.catClasses[d+"|"+c]||{})[cl]=clNm; }
  }
  buildScopeOptions();
  buildFilters();
  state.thr = loadThr();
  state.thrAdmin = loadThrAdmin();
  state.adminEditing = false;
  bindThrSave();
  bindWdOverlay();
  bindWdDrag();
  bindSearch();
  // 既定期間：直近14日
  const today = new Date();
  const from = new Date(); from.setDate(today.getDate()-13);
  setRange(ymd(from), ymd(today));
  bindCalendar();
  buildDateIndex(tx("days"));   // データ実在日インデックス（時間帯モードと同じ cust_store 由来・束 days）→カレンダー活性判定に使用
  // この画面を閉じるまでの一時記憶（sessionStorage）から 範囲/期間/絞り込み/レベル を復元
  restoreFilters();
  const nsText = tx("nameSplit"), caText = tx("clsActive");
  setTimeout(()=>{ loadNameSplitNote(nsText); loadClsActive(caText); }, 0);   // 2026-09-14 NAME_SPLIT_NOTICE_V1・ABC_CLS_RULES_V1: 選べるようになった後・待たない・失敗しても本体は動く
  state._ready = true;
  setStatus(`マスタ ${Object.keys(state.stores).length} 店 / ${items.length} 商品 読込済。条件を選んで「分析を実行」`);
}

// 店の並び＝正の表（_共通\店の並び\store_order.csv）の順（store_order.js の STORE_ORDER）。並びに無い店は最後に店番号の順
function storesInOrder(){
  const pos = new Map((Array.isArray(window.STORE_ORDER) ? window.STORE_ORDER : []).map((c,i)=>[String(c), i]));
  const at = (s)=> pos.has(s.code) ? pos.get(s.code) : 1e6;
  return Object.values(state.stores).sort((a,b)=> (at(a)-at(b)) || (a.code.length-b.code.length) || (a.code<b.code ? -1 : a.code>b.code ? 1 : 0));
}
function buildScopeOptions(){
  const sel = document.getElementById("scope");
  sel.replaceChildren();
  const add=(v,t,parent)=>{ const o=document.createElement("option"); o.value=v; o.textContent=t; (parent||sel).appendChild(o); };
  add("ALL","■ 全店合計");
  add("REGION:首都圏","── 首都圏（1G+2G）合計");
  add("REGION:北関東","── 北関東（JAF+4G）合計");
  for(const a of AREA_ORDER) add("AREA:"+a, `　・${a}エリア合計`);
  // 店舗（エリア順・名称のみ）
  const og = document.createElement("optgroup"); og.label="店舗（個別）"; sel.appendChild(og);
  for(const s of storesInOrder()) add("STORE:"+s.code, `${s.name}`, og);
}
// ===== 曜日（月→日 表示順） =====
const WD_LABEL = ["日","月","火","水","木","金","土"]; // getDay() index
const WD_ORDER = [1,2,3,4,5,6,0];                       // 表示順：月火水木金土日
// 曜日・前の日は、日の数だけしか種類が無いので覚えておく（同じ答え・何十万行でも new Date を毎行作らない）
const _wdMemo=new Map();
function weekdayOf(dk){ let w=_wdMemo.get(dk); if(w===undefined){ const y=+dk.slice(0,4),m=+dk.slice(4,6),d=+dk.slice(6,8); w=new Date(y,m-1,d).getDay(); _wdMemo.set(dk,w); } return w; }

/* ===== S4 配線: 分類階層アダプタ（2026-09-01）=====
 *   ClassHier のスキーマ判定を、この画面の3段処理へ配す。
 *   旧CSV（cls2_code なし）では **既存の3段と同じ値**を返す（受入 S4-4）。
 *   そのため旧スキーマでは名称・子要素の参照先を state.deptName / deptCats … の
 *   **同じオブジェクト**にしてある（別表を作らない＝二重管理でズレる余地を残さない）。
 *   🔑 コードは親パスとセットでしか意味を持たない（cls4='1' は青果ではサラダ類・精肉では和牛）。
 *      キーは必ずフルパス。単一コードの辞書は作らない。
 */
const HIER = { schema:null, levels:[], isNew:false, h:null, nameMaps:[], childMaps:[] };
const HIER_SEL_IDS    = ["fDept","fCat","fClass","fClass4"];
// ABC_ORDER_V1: 案内文は**段の名前から作る**（2026-09-07）。
//   固定配列だと体系が変わったとき旧の名前が残る（新体系なのに「（カテゴリを先に）」）。
//   旧体系では従来とまったく同じ文字列になる:
//     ①部門 (指定なし)/() ②カテゴリ (部門を先に)/(カテゴリすべて) ③クラス (カテゴリを先に)/(クラスすべて)
const HIER_MASTER_OLD = ["department_code","category_code","class_code"];  // 旧: マスタの列名は取引CSVと違う

function hierInit(masterRows){
  const CH = (typeof window!=="undefined" && window.ClassHier) ? window.ClassHier : null;
  const head = (masterRows && masterRows[0]) ? masterRows[0] : {};
  HIER.schema = CH ? CH.detectSchema(head) : { id:"old3", levels:[
    {key:"dept",label:"部門",code:"department",name:null},
    {key:"cat", label:"カテゴリ",code:"category",name:null},
    {key:"class",label:"クラス",code:"class",name:null}] };
  HIER.isNew  = HIER.schema.id === "new4";
  HIER.levels = HIER.schema.levels.map((lv,i)=>({
    key:lv.key, label:lv.label, code:lv.code, name:lv.name,
    selId:HIER_SEL_IDS[i]||("fLv"+i),
    ph:    i===0 ? "（指定なし）" : "（"+HIER.schema.levels[i-1].label+"を先に）",
    phAll: i===0 ? "" : "（"+lv.label+"すべて）" }));
  if(HIER.isNew){
    // 新体系は名称もCSVが持つ。エンジンにフルパスで積む（名称の解決はエンジンに任せる）。
    HIER.h = new CH.Hierarchy(HIER.schema);
    for(const r of (masterRows||[])) HIER.h.add(r);
    HIER.nameMaps = []; HIER.childMaps = [];
  }else{
    HIER.h = null;
    HIER.nameMaps  = [state.deptName, state.catName, state.clsName];   // 参照を共有（コピーしない）
    HIER.childMaps = [null, state.deptCats, state.catClasses];         // 添字＝親の段数
  }
}
function hierDepth(){ return HIER.levels.length; }
function hierLevelIndex(lv){ for(let i=0;i<HIER.levels.length;i++) if(HIER.levels[i].key===lv) return i+1; return 0; }
// 旧UIのレベル名(dept/cat/class/item)を段数へ写す。class は「最深の分類段」。
function hierDepthOfLevel(lv){
  const i=hierLevelIndex(lv); if(i) return i;
  if(lv==="dept") return 1;
  if(lv==="cat")  return Math.min(2, hierDepth());
  return hierDepth();   // class / item
}
function hierPathKey(codes, depth){ return codes.slice(0, depth).join("|"); }
// CLASS_UNSET_V1（PO 2026-10-09「クラス00はクラス未設定と出して」）
//   クラスが付いていない商品（クラスのコードが 00＝小分類までしか入っていない）は、「クラス0」ではなく「クラス未設定」と出す。
//   どの小分類かが分かるときは「クラス未設定（小分類の名前）」。名前が引けるものは今までどおり。
//   新分類のクラスの段（cls5）だけ。ほかの段・ほかのコードは変えない。時間帯分析（clsLabelOf）と同じ決まり。
const CLS_UNSET_LABEL = "クラス未設定";
function hierUnsetName(codes, depth){
  try{
    const lv = HIER.levels[depth-1];
    if(!lv || lv.key !== "cls5") return "";
    const c = String(codes[depth-1]==null ? "" : codes[depth-1]).trim();
    if(c === "" || !/^0+$/.test(c)) return "";
    let sub = "";
    try{ sub = (depth > 1) ? (hierNameRawBase(codes, depth-1) || "") : ""; }catch(_){ sub = ""; }
    return sub ? (CLS_UNSET_LABEL + "（" + sub + "）") : CLS_UNSET_LABEL;
  }catch(_){ return ""; }
}
function hierNameRawBase(codes, depth){    // 表にある名前だけ（見つからなければ ""）
  if(depth<1 || depth>HIER.levels.length) return "";
  if(HIER.h){
    const nm=HIER.h.nameAt(codes, depth);
    const lb=HIER.levels[depth-1].label+(codes[depth-1]||"");
    return (nm===lb) ? "" : nm;        // エンジンの「名称なし」フォールバックは未解決として扱う
  }
  const m=HIER.nameMaps[depth-1];
  return (m && m[hierPathKey(codes,depth)]) || "";
}
function hierNameRaw(codes, depth){    // 見つからなければ "" （フォールバックは呼び手が決める）。クラスの 00 だけは「クラス未設定」
  return hierNameRawBase(codes, depth) || hierUnsetName(codes, depth);
}
function hierNameAt(codes, depth){
  if(depth<1 || depth>HIER.levels.length) return "";
  return hierNameRaw(codes,depth) || (HIER.levels[depth-1].label + (codes[depth-1]||""));
}
// depth=0 で最上位の一覧。depth>=1 は codes（親パス）直下の子。
function hierChildrenAt(codes, depth){
  if(HIER.h) return HIER.h.childrenAt(codes||[], depth).map(x=>({code:x.code, name:x.name}));
  if(depth===0){
    const m=HIER.nameMaps[0]||{};
    return Object.keys(m).sort((a,b)=>Number(a)-Number(b)).map(c=>({code:c,name:m[c]}));
  }
  const cm=HIER.childMaps[depth]; if(!cm) return [];
  const set=cm[hierPathKey(codes,depth)]||{};
  return Object.entries(set).map(([c,n])=>({code:c,name:n})).sort((a,b)=>Number(a.code)-Number(b.code));
}
// LEGACY_CLS_FALLBACK (2026-09-02): 明細行が新分類の列を持たない月への手当て。
//   S2 で export に cls 列が載ると、マスタは翌朝から新列を持つのでスキーマは4段に切り替わる。
//   しかし過去月の items/*.csv は S3 で作り直すまで旧形式のままで、cls2_code が undefined になり
//   codes[0]==="" として捨てられる＝過去月が画面から消える。item_name(:1452) と同じくマスタへ寄せる。
//   分類は商品単位で決まるため、商品マスタ（毎晩再生成・cls列あり）から引けば必ず一致する。
//   item_code を持たない行（loss_ui のロールアップ）は対象外＝従来どおり素通しする。
function hierCodesOf(row){
  const out=[]; for(const lv of HIER.levels) out.push(normCode(row[lv.code]));
  if(out[0]!=="") return out;
  const raw=normCode(row.item_code); if(!raw) return out;
  const m=state.masterCanon[canonItem(raw)];
  if(m && m.p && m.p[0]) return m.p.slice();
  return out;
}
function hierCodesOfMaster(it){
  if(HIER.isNew) return HIER.levels.map(l=> normCode(it[l.code]));
  return HIER_MASTER_OLD.map(f=> normCode(it[f]));
}
function hierPathOf(flt){
  if(!flt) return HIER.levels.map(()=> "");
  if(flt.path) return HIER.levels.map((l,i)=> flt.path[i]||"");
  const legacy=[flt.dept||"", flt.cat||"", flt.class||""];
  return HIER.levels.map((l,i)=> legacy[i]||"");
}
// ABC_GROUPBY_V1(S4): フォールバックの長さを**段数に合わせる**。
//   旧は常に3要素を返していたため、新体系(4段)では長さが合わなかった。
function hierPathOfGroup(g){
  if(g && g.path) return g.path;
  const legacy=[ (g&&g.dept)||"", (g&&g.cat)||"", (g&&g.cls)||"" ];
  return HIER.levels.map((l,i)=> legacy[i]||"");
}
function hierReadFilters(){
  const path = hierVals();
  const f = { path, dept:path[0]||"", cat:path[1]||"", class:path[2]||"" };
  if(path[0] && state.clsSel.length>1) f.clsIn = state.clsSel.slice();   // ABC_CLS_MULTI_V1: 複数選んだ中分類
  if(path[0]){ const ms=msFilterSel(); if(ms) f.selIn = ms; }   // ABC_HIER_MULTI_V1: 段ごとに選んだもの（中分類・小分類・クラス）。集計の判定はこれで行う
  return f;
}
// 段数がHTMLの固定3個より多いスキーマのとき、足りない<select>を作る（旧スキーマでは何もしない）。
function hierEnsureSelects(){
  // 🔴 ABC_ORDER_V1（2026-09-07）
  //   旧: document.querySelector(".filter-stack") は**ページ最初の** .filter-stack を返す。
  //       それは「📍 範囲・期間」の箱で、①②③が入っているのは2つ目（🔎 絞り込み）。
  //       静的HTMLに無い④だけが最初の箱へ付き、④→①→②→③ の順に見えていた。
  //   新: ①の入っている箱を基準にし、**1つ前の段のすぐ後ろ**へ入れて並びを保証する。
  const first = document.getElementById(HIER.levels[0].selId);
  const stack = (first && first.closest) ? first.closest(".filter-stack")
                                         : document.querySelector(".filter-stack");
  if(!stack) return;
  let prev = null;
  for(let i=0;i<HIER.levels.length;i++){
    const lv=HIER.levels[i];
    const cur=document.getElementById(lv.selId);
    if(cur){ prev = cur.parentNode; continue; }   // 静的HTMLにある段はそのまま使う
    const wrap=h("div", null,
      h("label", { for:lv.selId, text:"①②③④⑤".charAt(i)+' '+lv.label }),
      h("select", { id:lv.selId, disabled:true }, h("option", { value:"", text:lv.ph })));
    if(prev && prev.parentNode===stack) stack.insertBefore(wrap, prev.nextSibling);
    else stack.appendChild(wrap);
    prev = wrap;
  }
  // 静的HTMLのラベルは旧体系のまま（① 部門 / ② カテゴリ / ③ クラス）。
  //   新体系では ②中分類 ③小分類 なので、**実際の段名に合わせて書き換える**。
  //   旧体系では同じ文字列になるので何も変わらない。
  for(let i=0;i<HIER.levels.length;i++){
    const el=document.getElementById(HIER.levels[i].selId);
    if(!el || !el.parentNode) continue;
    const lb=el.parentNode.querySelector("label");
    if(lb) lb.textContent = "①②③④⑤".charAt(i)+' '+HIER.levels[i].label;
  }
  if(HIER.isNew){
    const _fg=(first && first.closest) ? first.closest(".fgroup") : null;   // ABC_FGLABEL_FIX（2026-09-28）: ①の入っている箱の見出し
    const lbl=_fg ? _fg.querySelector(".fglabel") : null;
    if(lbl) lbl.textContent = "🔎 絞り込み（"+HIER.levels.map(l=>l.label).join(" ▸ ")+"）";
  }
}

// ===== カスケード絞り込み（部門▸カテゴリ▸クラス）＋ 見るレベル制限 =====
function _fillSel(id, items, ph){
  const sel=document.getElementById(id); sel.replaceChildren();
  const o0=document.createElement("option"); o0.value=""; o0.textContent=ph; sel.appendChild(o0);
  for(const it of items){ const o=document.createElement("option"); o.value=it.code; o.textContent=it.name; sel.appendChild(o); }
}
function buildFilters(){
  hierEnsureSelects();                       // S4: 4段スキーマのときだけ不足分の<select>を作る
  const top=HIER.levels[0];
  _fillSel(top.selId, hierChildrenAt([],0), top.ph);
  for(let i=1;i<HIER.levels.length;i++){
    const el=document.getElementById(HIER.levels[i].selId);
    el.replaceChildren(h("option", { value:"", text:HIER.levels[i].ph })); el.disabled=true;
  }
  for(let i=0;i<HIER.levels.length;i++){
    const last = (i===HIER.levels.length-1);
    document.getElementById(HIER.levels[i].selId)
      .addEventListener("change", i>=CLS_MULTI_I ? (function(ix){ return function(){ msFromSelect(ix); }; })(i)   // ABC_HIER_MULTI_V1
                                   : last ? updateLevelOptions : (function(ix){ return function(){ onHierChange(ix); }; })(i));
  }
  updateLevelOptions();
  msPopInitAll();                             // ABC_CLS_MULTI_V1 → ABC_HIER_MULTI_V1: 中分類・小分類・クラスのすべてに
}
// i段目が変わった → i+1段目以降を作り直す（上位が空なら下位は選べない＝従来のカスケードと同じ）
// ABC_HIER_MULTI_V1: 2段目から下（中分類・小分類・クラス）は、選んでいるもの（state.sel）から作る。
//   部門が変わった（i=0）ときは、この集計範囲（店）・部門で前に選んだものを当てる。
function onHierChange(i){
  if(i===0){ msMemoLoad(); nsOnDeptChange(); }   // NAME_SPLIT_DEPT_V1: 商品名のお知らせも選んだ部門に
  for(let d=Math.max(i+1, CLS_MULTI_I); d<HIER.levels.length; d++) msRender(d);
  updateLevelOptions();
}
/* ===== ABC_CLS_RULES_V1（2026-09-25・PO ゲート2 了承 9/18）=====
 *  決まり（class_display_rules_latest.csv・HQ 管理の表1か所）:
 *    hide    … 行と絞り込みに出さない（資材7中分類）。部門・店の合計には含める。
 *    no_rank … ABC の順位づけと値引・廃棄の色から外す（水産テナント）。画面には「対象外」で出す・合計にも含める。
 *  取引の有無（class_active_latest.csv）: 絞り込みの中分類を「選んだ期間・範囲に取引のあったもの」に絞る（時間帯分析と同じ基準）。
 *  どちらも新体系（cls 列あり）のときだけ効く。読めなければ今までどおり。選んでいる中分類は消さずに残す。
 */
function loadClsRules(text){
  state.clsRules = null;
  try{
    if(text==null) return;   // 束が無い＝今までどおり（決まりなし）
    const rows = parseCsv(text);
    const hide = new Set(), noRank = new Set(), names = {};
    for(const r of rows){
      const k = normCode(r.cls2_code)+"|"+normCode(r.cls3_code), rule = normCode(r.rule);
      if(rule==="hide") hide.add(k); else if(rule==="no_rank") noRank.add(k); else continue;
      names[k] = normCode(r.cls3_name) || k;
    }
    state.clsRules = { hide, noRank, names };
  }catch(e){ console.warn("class_display_rules", e.message); }
}
function loadClsActive(text){
  try{
    if(text==null){ state.clsActive = null; refreshClassOptions(); return; }
    const rows = parseCsv(text);
    const byYm = new Map();
    for(const r of rows){
      const ym = normCode(r.ym); if(!/^\d{6}$/.test(ym)) continue;
      if(!byYm.has(ym)) byYm.set(ym, []);
      byYm.get(ym).push({ st:normCode(r.store_code), k:normCode(r.cls2_code)+"|"+normCode(r.cls3_code), days:String(r.days||"") });
    }
    state.clsActive = byYm.size ? byYm : null;
  }catch(e){ state.clsActive = null; console.warn("class_active", e.message); }
  refreshClassOptions();
}
// 選んだ期間・範囲に取引のあった「部門|中分類」の集合。期間の月が一覧に1つでも無ければ null（分からない＝絞らない）
function activeClsKeys(){
  if(!state.clsActive || !HIER.isNew) return null;
  const f = _v("dateFrom").replace(/-/g,""), t = _v("dateTo").replace(/-/g,"");
  if(!/^\d{8}$/.test(f) || !/^\d{8}$/.test(t) || f>t) return null;
  const stores = scopeStores(_v("scope"));
  const out = new Set();
  let y = +f.slice(0,4), m = +f.slice(4,6);
  const endYm = t.slice(0,6);
  for(let guard=0; guard<40; guard++){
    const ym = String(y)+String(m).padStart(2,"0");
    const list = state.clsActive.get(ym);
    if(!list) return null;
    const d0 = (ym===f.slice(0,6)) ? +f.slice(6,8) : 1;
    const d1 = (ym===endYm) ? +t.slice(6,8) : 31;
    for(const x of list){
      if(out.has(x.k) || !stores.has(x.st)) continue;
      if(x.days.slice(d0-1, d1).indexOf("1")>=0) out.add(x.k);
    }
    if(ym===endYm) return out;
    m++; if(m>12){ m=1; y++; }
  }
  return null;
}
// 絞り込み用の子の一覧: 中分類（2段目）だけ、決まりの hide と、期間・範囲に取引の無いものを外す
function hierChildrenForFilter(codes, depth){
  const list = hierChildrenAt(codes, depth);
  if(!HIER.isNew || depth!==1 || !codes || !codes[0]) return list;
  const R = state.clsRules, act = activeClsKeys();
  return list.filter(x=>{
    const k = codes[0]+"|"+x.code;
    if(R && R.hide.has(k)) return false;
    if(act && !act.has(k)) return false;
    return true;
  });
}
// 期間・範囲・一覧の読み込みが変わったら中分類の選択肢を作り直す（選んでいる値は残す）
function refreshClassOptions(){
  if(!HIER.isNew || !HIER.levels[1] || !HIER.levels[0]) return;
  const top = _v(HIER.levels[0].selId), lv = HIER.levels[1];
  const sel = document.getElementById(lv.selId);
  if(!sel || !top) return;
  clsRender();          // ABC_CLS_MULTI_V1: 選んでいる中分類は、1つでも複数でも消さずに残す（取引のない期間は印を付けて残す）
  sel.disabled = false;
  const p = document.getElementById("clsPop"); if(p) clsPopOpen();   // 一覧を開いたまま期間が変わったら中身を作り直す
}
function clsRuleKeyOf(g){
  if(!HIER.isNew) return "";
  const c = hierPathOfGroup(g);
  return (c && c[0] && c[1]) ? c[0]+"|"+c[1] : "";
}
// 合計を出した後で呼ぶ: 表示しない分類の行を外し、判定外の行に印を付ける（ctx に数を残す）
function clsApplyRules(list, ctx){
  ctx.clsHidden = null; ctx.clsNoRank = null;
  const R = state.clsRules;
  if(!R || !HIER.isNew) return list;
  const fp = hierPathOf(ctx.flt||null);
  const pinned = new Set();   // その中分類を自分で選んでいるときは隠さない
  if(fp[0] && fp[1]) pinned.add(fp[0]+"|"+fp[1]);
  if(fp[0] && ctx.flt && ctx.flt.selIn) for(const [,a] of ctx.flt.selIn) for(const k of a) pinned.add(fp[0]+"|"+k.split("|")[0]);   // ABC_HIER_MULTI_V1: 選んだ中分類（小分類・クラスで選んだものの中分類も）
  const out = [], hid = { n:0, sales:0, names:[] }, nr = { n:0, sales:0, names:[] };
  for(const g of list){
    const k = clsRuleKeyOf(g);
    if(k && R.hide.has(k) && !pinned.has(k)){
      hid.n++; hid.sales += g.sales; const nm = R.names[k]||k; if(hid.names.indexOf(nm)<0) hid.names.push(nm); continue;
    }
    g.noRank = !!(k && R.noRank.has(k));
    if(g.noRank){ nr.n++; nr.sales += g.sales; const nm = R.names[k]||k; if(nr.names.indexOf(nm)<0) nr.names.push(nm); }
    out.push(g);
  }
  if(hid.n) ctx.clsHidden = hid;
  if(nr.n) ctx.clsNoRank = nr;
  return out;
}
function renderClsRuleNote(ctx){
  const el = document.getElementById("clsRuleNote"); if(!el) return;
  const parts = [];
  const hd = ctx && ctx.clsHidden, n = ctx && ctx.clsNoRank;
  if(hd) parts.push(["表示しない分類（"+hd.names.join("・")+"）の ", bold(hd.n+"件"), `（売上 ${fmtJPY(valByAgg(hd.sales))}円）は一覧に出していません。上の合計には含めています。`]);
  if(n) parts.push([n.names.join("・")+" の ", bold(n.n+"件"), "は、ABC の順位と値引・廃棄の色の判定から外し、", h("span", { class:"nr-tag", text:"対象外" }), "として一覧の最後に出しています（合計には含めています）。"]);
  el.replaceChildren(...parts.flatMap((p,i)=> i ? [h("br"), ...p] : p));
  el.style.display = parts.length ? "" : "none";
}
/* ===== ABC_CLS_MULTI_V1（2026-09-28・PO）→ ABC_HIER_MULTI_V1（2026-09-28・PO）=====
 *  V1: 中分類（2段目）を複数選べるようにし、選んだ内容を部門ごとに覚える。集計範囲は前回のもので開く。
 *  V2（ABC_HIER_MULTI_V1・PO「選んだ中分類の中から小分類を、その後にクラスも任意に選んで、上の階層から順に絞り込めるように。
 *      選び方は中分類と一緒。店舗別・部門別にそのPCで記憶」）:
 *    ・2段目から下（中分類・小分類・クラス）を同じ仕組みで選ぶ。見た目・操作は V1 の中分類と同じ
 *      （見た目はプルダウンのまま・押すと一覧／クリック＝その1つだけ／Ctrl＋クリック＝足す・外す／
 *        Shift＋クリック＝前に押した所からここまで／選んだ行はグレーの網掛け・✓ なし）。
 *    ・下の段の一覧は「上の段で選んだものの子」だけ。上の段が「すべて」なら、その上で選べる全部の子（PO 9/28「上の階層がすべてなら、
 *      下の階層は自由に選べるように」）。親が2つ以上のときは、親ごとに見出しを付けて並べる。部門だけは今までどおり先に選ぶ
 *      （商品のデータも記憶も部門ごと）。
 *    ・絞り込みは上から順の「かつ」（中分類で選んだもの、その中の小分類で選んだもの、その中のクラスで選んだもの。「すべて」の段は絞らない）。
 *      上の段で外したものの子は、下の段からも外す。上の段で足したものの子は、下の段で絞っているときだけ全部足す
 *      （足した中分類が、小分類で絞っているせいで0件になる、を起こさない）。上の段を「すべて」にしても、下の段で選んだものは残す。
 *    ・覚える単位は「集計範囲（店・エリア）×部門」（V1 は部門だけ）。このPCのブラウザ（localStorage）に置く＝しきい値の保存と同じ。
 *  選んでいるものは state.sel[段]（空＝すべて）。キーは中分類からのパス（中分類 "c3"・小分類 "c3|c4"・クラス "c3|c4|c5"）。
 *    🔑 コードは親とセットでしか意味を持たない（小分類 '1' は青果ではサラダ類・精肉では和牛）ので、パスで持つ。
 *  上の段から続けて1つずつのときは <select> の値もそのコード＝今までの処理（見るレベル・しきい値・一時記憶）がそのまま動く。
 *  そうでないときは表示用の値 CLS_MULTI_V を入れ、hierVals() はその段を "" で返す（集計の判定は flt.selIn で行う）。
 */
const CLS_MULTI_I = 1;                          // 複数選べる最初の段（0起点の2段目＝新体系の中分類）。ここから下はすべて同じ仕組み
const CLS_MULTI_V = "__multi__";
const MS_MEMO_KEY = "itemabc_hier_memo_v2";     // { "<体系>|<集計範囲>|<部門>": { "1":[中分類…], "2":[小分類…], "3":[クラス…] } }（すべて＝その段なし）
                                                // V1 の記憶（itemabc_cls_memo_v1・部門ごとの中分類）は読まない（消しもしない）
const LAST_SCOPE_KEY = "itemabc_last_scope_v1";
// 各段の選択値。1つに決まっていない段は ""
function hierVals(){ return HIER.levels.map(l=>{ const v=_v(l.selId); return v===CLS_MULTI_V ? "" : v; }); }
function msLevels(){ const a=[]; for(let d=CLS_MULTI_I; d<HIER.levels.length; d++) a.push(d); return a; }
function msSel(d){ return state.sel[d]||[]; }
function msTop(){ return _v(HIER.levels[0].selId); }
function msCodes(top, key){ return [top].concat(key.split("|")); }        // キー → 部門からのコード列
function msParentKey(key){ const i=key.lastIndexOf("|"); return i<0 ? "" : key.slice(0,i); }
function msName(top, key){ const c=msCodes(top,key); return hierNameRaw(c, c.length) || c[c.length-1]; }
// 区切りは「、」（小分類・クラスは「鉄板・焼き物」のように名前に「・」を含むものが多く、「・」だと選んだ数を読み違える）
function msShortNames(top, keys, max, sep){ const n=keys.map(k=>msName(top,k)), j=sep||"、"; return n.length<=max ? n.join(j) : n.slice(0,max).join(j)+" ほか"+(n.length-max)+"件"; }
function msMissNote(top, key, d){ const R=state.clsRules; return (d===CLS_MULTI_I && R && R.hide.has(top+"|"+key)) ? "表示しない分類" : "この期間に取引なし"; }
// 上の段から続けて1つずつか（d 段目まで）。そうなら <select> に本当のコードを入れられる
function msSingleTo(d){ for(let j=CLS_MULTI_I; j<=d; j++){ if(msSel(j).length!==1) return false; } return true; }
function msKids(top, pk, d){ return hierChildrenAt(pk ? msCodes(top,pk) : [top], d).map(x=>({ key:(pk ? pk+"|" : "")+x.code, code:x.code, name:x.name })); }
// キーの並びはマスタの順（コードを段ごとに数で比べる）
function msCmp(a, b){
  const x=a.split("|"), y=b.split("|");
  for(let i=0; i<Math.min(x.length,y.length); i++){
    if(x[i]===y[i]) continue;
    const nx=Number(x[i]), ny=Number(y[i]);
    return (x[i]!=="" && y[i]!=="" && isFinite(nx) && isFinite(ny)) ? nx-ny : (x[i]<y[i] ? -1 : 1);
  }
  return x.length-y.length;
}
// j 段目で効いている分類（キー）: 選んでいればそれ。「すべて」なら上の段で効いているものの子の全部（中分類は決まりの hide と期間・範囲の取引で絞る）
function msEffKeys(j){
  if(j<CLS_MULTI_I) return [""];
  if(msSel(j).length) return msSel(j).slice();
  const top=msTop(), out=[];
  for(const pk of msEffKeys(j-1)) for(const x of hierChildrenForFilter(pk ? msCodes(top,pk) : [top], j)) out.push((pk ? pk+"|" : "")+x.code);
  return out;
}
// d 段目の一覧の親（キー）。中分類の親は部門そのもの（""）。選んでいるものの親は必ず入れる（取引の無い期間でも選択が見える）
function msParents(d){
  const ps=msEffKeys(d-1);
  for(const k of msSel(d)){ const pk=msParentKey(k); if(ps.indexOf(pk)<0) ps.push(pk); }
  return ps.sort(msCmp);
}
// key（j 段目）が、上の段で選んでいるものに入っているか（「すべて」の段は見ない）
function msAllowed(j, key){
  const p=key.split("|");
  for(let i=CLS_MULTI_I; i<j; i++){ const s=msSel(i); if(s.length && s.indexOf(p.slice(0,i).join("|"))<0) return false; }
  return true;
}
// d 段目の一覧（親ごと）。中分類だけ、決まりの hide と期間・範囲の取引で絞る（V1 と同じ・hierChildrenForFilter）
function msGroups(d){
  const top=msTop(); if(!top) return [];
  return msParents(d).map(pk=>({ pk,
    label: pk ? pk.split("|").map((c,i,a)=> msName(top, a.slice(0,i+1).join("|"))).join(" ▸ ") : "",
    kids: hierChildrenForFilter(pk ? msCodes(top,pk) : [top], d).map(x=>({ key:(pk ? pk+"|" : "")+x.code, code:x.code, name:x.name })) }));
}
// d 段目のプルダウンを state.sel に合わせて作り直す（選んでいるものが一覧に無い期間でも、印を付けて残す）
// ABC_CLS_MULTI_SIMPLE（2026-09-28 PO「ここまで難しくしなくて大丈夫」）: 文字は選んだ名前を並べる（3つまで・超えたら「ほか N件」）
function msRender(d){
  const lv=HIER.levels[d]; if(!lv) return;
  const sel=document.getElementById(lv.selId); if(!sel) return;
  const top=msTop();
  if(!top || !msParents(d).length){                    // 部門を選んでいない（今までと同じ）
    state.sel[d]=[]; msPopClose(d); _fillSel(lv.selId, [], lv.ph); sel.disabled=true; sel.title=""; return;
  }
  sel.disabled=false;
  const gs=msGroups(d), s=msSel(d);
  _fillSel(lv.selId, gs.length===1 ? gs[0].kids : [], lv.phAll);
  if(gs.length===1) for(const k of s){
    if(gs[0].kids.some(x=>x.key===k)) continue;
    const o=document.createElement("option"); o.value=k.split("|").pop(); o.textContent=msName(top,k)+"（"+msMissNote(top,k,d)+"）"; sel.appendChild(o);
  }
  if(s.length===1 && msSingleTo(d)) sel.value=s[0].split("|").pop();
  else if(s.length){ const o=document.createElement("option"); o.value=CLS_MULTI_V; o.textContent=msShortNames(top, s, 3); sel.appendChild(o); sel.value=CLS_MULTI_V; }
  else sel.value="";
  sel.title = (sel.value===CLS_MULTI_V) ? s.map(k=>msName(top,k)).join("、") : "";
}
// ── 店・部門ごとの記憶（localStorage・読めない/書けない環境では覚えないだけ） ──
function msMemoKey(){ const top=msTop(); return top ? ((HIER.schema&&HIER.schema.id)||"")+"|"+_v("scope")+"|"+top : ""; }
function msMemoAll(){ try{ const m=JSON.parse(localStorage.getItem(MS_MEMO_KEY)||"{}"); return (m && typeof m==="object") ? m : {}; }catch(e){ return {}; } }
// この店・部門の記憶を当てる。商品マスタから無くなった分類は捨てる（取引の無い期間のものは残す＝選択が勝手に消えない）。並びはマスタの順
function msMemoLoad(){
  state.sel={};
  const k=msMemoKey(); if(!k) return;
  const m=msMemoAll()[k]; if(!m || typeof m!=="object") return;
  const top=msTop();
  for(const d of msLevels()){
    const want=Array.isArray(m[d]) ? m[d] : [];
    state.sel[d]=want.filter(k=> typeof k==="string" && msAllowed(d,k) && msKids(top, msParentKey(k), d).some(x=>x.key===k)).sort(msCmp);
  }
}
function msMemoPut(){
  const k=msMemoKey(); if(!k) return;
  try{
    const m=msMemoAll(), v={};
    for(const d of msLevels()) if(msSel(d).length) v[d]=msSel(d).slice();
    if(Object.keys(v).length) m[k]=v; else delete m[k];
    localStorage.setItem(MS_MEMO_KEY, JSON.stringify(m));
  }catch(e){}
}
function lastScopeSave(){ try{ localStorage.setItem(LAST_SCOPE_KEY, _v("scope")); }catch(e){} }
function lastScopeRestore(){ try{ const v=localStorage.getItem(LAST_SCOPE_KEY); if(v && _hasOpt("scope",v)) document.getElementById("scope").value=v; }catch(e){} }
function _sameList(a,b){ return a.length===b.length && a.every((x,i)=>x===b[i]); }
// 利用者が選び直した: 下の段を合わせ、覚えて、プルダウンと下の段を作り直す（今までの変更と同じ流れ）
function msSet(d, next){
  const prev=msSel(d);
  if(_sameList(next, prev)) return;
  state.sel[d]=next.slice(); msFollow(d, prev); msMemoPut(); msRender(d); onHierChange(d);
}
// d 段目を選び直した後の下の段: 外した親の子は外す／足した親の子は、その段で絞っているときだけ全部足す
//   （その段が「すべて」なら足さないが、さらに下の段のために「新しく効くようになった親」として渡す）。
//   「すべて」にした・「すべて」から選んだときは足さない（すべてにしても、下の段で選んだものは残す）
function msFollow(d, prev){
  const top=msTop();
  let added = (prev.length && msSel(d).length) ? msSel(d).filter(k=>prev.indexOf(k)<0) : [];
  for(let j=d+1; j<HIER.levels.length; j++){
    const want=new Set(msSel(j).filter(k=> msAllowed(j,k)));
    const grow=[];
    for(const pk of added) for(const x of msKids(top, pk, j)) grow.push(x.key);
    if(want.size) for(const k of grow) want.add(k);
    state.sel[j]=[...want].sort(msCmp); added=grow;
  }
}
// <select> の値が直接変わった（画面の操作ではなく、古い呼び出しや検査の道具から）: その1つを選んだのと同じに扱う
function msFromSelect(d){
  const v=_v(HIER.levels[d].selId); if(v===CLS_MULTI_V) return;
  const ps=msParents(d);
  msSet(d, v ? [((ps.length===1 && ps[0]) ? ps[0]+"|" : "")+v] : []);
}
// 集計の判定に渡す: 選んでいる段ごとのキー（何も選んでいなければ null）
function msFilterSel(){ const out=[]; for(const d of msLevels()) if(msSel(d).length) out.push([d, msSel(d).slice()]); return out.length ? out : null; }
function msSets(flt){ return (flt && flt.selIn && flt.selIn.length) ? flt.selIn.map(([d,a])=>[d, new Set(a)]) : null; }
// 行（部門からのコード列）が、選んでいるものに入るか（上から順の「かつ」）
function msPass(sets, codes){ for(const [d,set] of sets){ if(!set.has(codes.slice(1, d+1).join("|"))) return false; } return true; }
// V1 の名前（refreshClassOptions・検査の道具から呼ぶ）
function clsRender(){ msRender(CLS_MULTI_I); }
function clsSet(next){ msSet(CLS_MULTI_I, next); }
function clsPopOpen(){ msPopOpen(CLS_MULTI_I); }
function clsPopClose(focusBack){ msPopClose(CLS_MULTI_I, focusBack); }
// ── 一覧（プルダウンを押したときに出る）。段ごとに1つ・同時に開くのは1つだけ ──
function msPopId(d){ return d===CLS_MULTI_I ? "clsPop" : "clsPop"+d; }   // 中分類は V1 と同じ id
function msHitId(d){ return d===CLS_MULTI_I ? "clsHit" : "clsHit"+d; }
function msPopInitAll(){ for(const d of msLevels()) msPopInit(d); }
function msPopInit(d){
  const lv=HIER.levels[d]; if(!lv) return;
  const sel=document.getElementById(lv.selId);
  if(!sel || (sel.parentNode && sel.parentNode.classList.contains("msel"))) return;
  const wrap=document.createElement("div"); wrap.className="msel";
  sel.parentNode.insertBefore(wrap, sel); wrap.appendChild(sel);
  sel.tabIndex=-1;                                   // 操作は上に重ねたボタンで受ける（見た目はプルダウンのまま）
  const hit=document.createElement("button"); hit.type="button"; hit.className="msel-hit"; hit.id=msHitId(d);
  hit.setAttribute("aria-haspopup","listbox"); hit.setAttribute("aria-label", lv.label+"を選ぶ（Ctrl・Shift＋クリックで複数）");
  wrap.appendChild(hit);
  hit.addEventListener("click", ()=>{ if(sel.disabled) return; if(document.getElementById(msPopId(d))) msPopClose(d); else msPopOpen(d); });
  hit.addEventListener("keydown", (e)=>{ if(e.key==="ArrowDown" && !sel.disabled){ e.preventDefault(); msPopOpen(d); const f=document.querySelector("#"+msPopId(d)+" .msel-row"); if(f) f.focus(); } });
  document.addEventListener("pointerdown", (e)=>{ if(document.getElementById(msPopId(d)) && !wrap.contains(e.target)) msPopClose(d); }, true);
  document.addEventListener("keydown", (e)=>{ if(e.key==="Escape" && document.getElementById(msPopId(d))) msPopClose(d, true); });
}
function msPopClose(d, focusBack){
  const p=document.getElementById(msPopId(d)); if(!p) return;
  p.remove();
  if(focusBack){ const h=document.getElementById(msHitId(d)); if(h) h.focus(); }
}
function msPopOpen(d){
  const lv=HIER.levels[d], sel=document.getElementById(lv.selId), top=msTop();
  for(const j of msLevels()) msPopClose(j);           // 開くのは1つだけ
  if(!top || !sel || sel.disabled) return;
  const gs=msGroups(d), s=msSel(d);
  const list=h("div", { class:"msel-list" });
  for(const g of gs){
    const rows=g.kids.map(x=>({ key:x.key, name:x.name, sub:"" }));
    for(const k of s){ if(msParentKey(k)===g.pk && !g.kids.some(x=>x.key===k)) rows.push({ key:k, name:msName(top,k), sub:msMissNote(top,k,d) }); }
    if(gs.length>1) list.appendChild(h("div", { class:"msel-grp", text:g.label }));
    for(const x of rows) list.appendChild(h("div", { class:"msel-row", dataset:{ code:x.key, vis:(x.sub?"":"1") }, role:"option", tabindex:"-1" },
      h("span", { class:"mk" }), h("span", { text:x.name }), x.sub ? h("span", { class:"sub", text:"（"+x.sub+"）" }) : null));
  }
  const p=h("div", { id:msPopId(d), class:"msel-pop", dataset:{ lv:String(d) }, role:"listbox", "aria-multiselectable":"true" },
    h("div", { class:"msel-row all", dataset:{ all:"1" }, role:"option", tabindex:"-1" }, h("span", { class:"mk" }), h("span", { text:lv.phAll })),
    list,
    h("div", { class:"msel-foot" },
      h("span", null, "Ctrl＋クリック：足す・外す", h("br"), "Shift＋クリック：まとめて選ぶ"),
      h("button", { type:"button", class:"btn btn-ghost msel-close", text:"閉じる" })));
  sel.parentNode.appendChild(p);
  msPopSync(p);
  p.addEventListener("click", msPopClick);
  p.addEventListener("keydown", msPopKey);
}
// 選んでいる行をグレーにする。「すべて」のときは全部の行が選ばれた見た目（Ctrl＋クリックで外していける）
function msPopSync(p){
  const d=+p.dataset.lv, s=msSel(d), all=!s.length, on=new Set(s);
  p.querySelectorAll(".msel-row").forEach(r=>{
    const x = r.dataset.all ? all : (all || on.has(r.dataset.code));
    r.classList.toggle("on", x); r.setAttribute("aria-selected", String(x)); r.querySelector(".mk").textContent = "";   // ABC_CLS_MULTI_SIMPLE: ✓ は付けない
  });
}
const _msAnchor = {};   // Shift＋クリックの起点（段ごとに、最後に押したもの）
function msPopClick(e){
  const p=e.currentTarget, d=+p.dataset.lv;
  if(e.target.closest(".msel-close")){ msPopClose(d, true); return; }
  const row=e.target.closest(".msel-row"); if(!row) return;
  if(row.dataset.all){ _msAnchor[d]=null; msSet(d, []); msPopClose(d, true); return; }   // すべて＝今までの「（〜すべて）」と同じ
  const code=row.dataset.code, add=(e.ctrlKey||e.metaKey);
  if(!add && !e.shiftKey){ _msAnchor[d]=code; msSet(d, [code]); msPopClose(d, true); return; }   // クリック＝その1つだけ（今までのプルダウンと同じ）
  // Ctrl・Shift のときは一覧を開いたまま。「すべて」の状態からは「見えている全部」を起点にする
  const order=[...p.querySelectorAll(".msel-list .msel-row")].map(r=>r.dataset.code);
  const shown=[...p.querySelectorAll('.msel-list .msel-row[data-vis="1"]')].map(r=>r.dataset.code);
  const base=msSel(d).length ? msSel(d) : shown;
  let cur;
  if(e.shiftKey){                                   // Shift＝起点からここまで（Ctrl も押していれば今の選択に足す）
    const a=order.indexOf(_msAnchor[d]), b=order.indexOf(code);
    const range = (a<0) ? [code] : order.slice(Math.min(a,b), Math.max(a,b)+1);
    cur = new Set(add ? base.concat(range) : range);
  }else{                                            // Ctrl＝足す・外す
    cur = new Set(base);
    if(cur.has(code)) cur.delete(code); else cur.add(code);
    if(!cur.size) return;                           // 0件にはしない（最後の1つは外せない）
    _msAnchor[d]=code;
  }
  const next = (shown.length && shown.every(c=>cur.has(c))) ? [] : order.filter(c=>cur.has(c));   // 見えている全部が入ったら「すべて」
  msSet(d, next);
  msPopSync(p);
}
// キーボード: ↑↓で移動・Enter＝その1つだけ・スペース＝足す・外す（Ctrl＋クリックと同じ）・Esc＝閉じる
function msPopKey(e){
  const rows=[...e.currentTarget.querySelectorAll(".msel-row")], i=rows.indexOf(document.activeElement);
  if(e.key==="ArrowDown" || e.key==="ArrowUp"){
    e.preventDefault();
    const j=(i<0) ? 0 : Math.max(0, Math.min(rows.length-1, i+(e.key==="ArrowDown"?1:-1)));
    rows[j].focus();
  }else if((e.key==="Enter" || e.key===" ") && i>=0){
    e.preventDefault();
    rows[i].dispatchEvent(new MouseEvent("click", { bubbles:true, ctrlKey:(e.key===" " || e.ctrlKey), shiftKey:e.shiftKey }));
  }
}
function onDeptChange(){ onHierChange(0); }   // 既存の呼び出し元（復元処理）のために名前を残す
function onCatChange(){ onHierChange(1); }
function filterDepth(){
  const p=hierVals();   // ABC_CLS_MULTI_V1: 中分類が複数なら部門までが固定（中分類ごとにまとめられる）
  let n=0;
  for(let i=0;i<p.length;i++){ if(p[i]) n=i+1; }
  return n;
}
// ABC_LEVELS_V1（2026-09-07）: 見るレベルは体系の段数から作る。
//   規則 = 「3段目以降の分類段（＋商品）で、絞り込みより深いもの」。
//   旧体系(部門1/カテゴリ2/クラス3)   → クラス, 商品        ＝従来と同じ
//   新体系(…中分類2/小分類3/クラス4) → 小分類, クラス, 商品 ＝3つ
//   名前は原本（②新分類コード一覧表）の語をそのまま使う。
function updateLevelOptions(){
  const fd = filterDepth();
  const order=[];
  for(let i=2;i<HIER.levels.length;i++){        // 0起点で2＝3段目以降
    if(i+1 <= fd) continue;                     // 絞り込み済みの段より深いものだけ
    order.push({v:HIER.levels[i].key, t:HIER.levels[i].label});
  }
  order.push({v:"item", t:"商品（部門が必要）"});   // 2026-09-28: 実際に要るのは部門（エリア・全店でも出せる）。前は「店舗が必要」と書いていた
  const sel=document.getElementById("level"); const cur=sel.value;
  sel.replaceChildren();
  for(const o of order){ const opt=document.createElement("option"); opt.value=o.v; opt.textContent=o.t; sel.appendChild(opt); }
  if(cur && [...sel.options].some(o=>o.value===cur)) sel.value=cur;
  else sel.value="item";   // 既定＝商品（前回選択が無い場合）
  updateThrTargetLabel();
  updateAbcToggleLabel();
  saveFilters();
}
// 保存先ラベル（現在の絞り込み＝保存単位）を更新
function updateThrTargetLabel(){
  const tl=document.getElementById("thrTargetLabel"); if(!tl) return;
  const t=currentTargetKey(); tl.textContent = t ? t.label : "全体の既定";
}
// ABC_GROUPBY_V1: まとめる単位の選択肢を作り直し、出し入れを決める。
//   🔴 PO判断: 「押せるのに何も起きないボタンはそもそも表示させずに削除」。
//      候補が0件（絞り込みが最下段）のときは**ボタンごと出さない**。
//   🔴 ただし消して終わりにしない。**消えた分の行き先を決める**（A11）。
//      グループ別を選んでいる最中に候補が消えると、操作部だけ消えて内部は
//      グループ別のまま＝触れない状態が残る。通常ABCへ戻して表示と状態を合わせる。
let _abcToggleBusy = false;   // 下で renderResult を呼ぶため、入れ子を防ぐ
function updateAbcToggleLabel(){
  if(_abcToggleBusy) return;
  const lv=document.getElementById("level").value;
  const cands=groupCandidates(lv);
  const btn=document.querySelector('#abcModeSeg button[data-abc="byclass"]');
  const wrap=document.getElementById("abcGroupWrap");
  const sel=document.getElementById("abcGroupBy");
  const hint=document.querySelector(".abc-mode-hint");

  if(!cands.length){
    if(btn) btn.style.display="none";
    if(wrap) wrap.style.display="none";
    if(state.abcMode==="byclass"){
      state.abcMode="normal";
      const nb=document.querySelector('#abcModeSeg button[data-abc="normal"]');
      [...document.getElementById("abcModeSeg").children]
        .forEach(x=>x.classList.toggle("on",x===nb));
      _abcToggleBusy=true;
      try{ saveFilters(); if(state.result){ applyAbc(); renderResult(); } }
      finally{ _abcToggleBusy=false; }
    }
    if(hint) hint.textContent="※絞り込みが最下段のため、まとめる段がありません";
    return;
  }

  if(btn){ btn.style.display=""; btn.textContent="グループ別ABC"; }
  if(sel){
    sel.replaceChildren();
    for(const c of cands){
      const o=document.createElement("option");
      o.value=String(c.depth); o.textContent=c.label; sel.appendChild(o);
    }
    const use=abcGroupDepthFor(cands);      // 既定の規則は1か所（ABC_GROUPBY_V2）
    sel.value=String(use); state.abcGroupDepth=use;
    // 🔴 ABC_GROUPBY_V2: **表が描かれた段と食い違ったら作り直す**。
    //   V1 は候補0件のときしか再描画せず、1件以上で段が落ちたときだけ
    //   「select はクラス別・表は小分類のまま」という食い違いが残っていた（A12）。
    //   描画時の段は r.groupByDepth に持たせてあるので、それと比べる。
    const rendered = (state.result && state.result.grouped)
                   ? state.result.groupByDepth : null;
    if(rendered != null && rendered !== use){
      _abcToggleBusy=true;
      try{ saveFilters(); applyAbc(); renderResult(); }
      finally{ _abcToggleBusy=false; }
    }
  }
  if(wrap) wrap.style.display = (state.abcMode==="byclass") ? "" : "none";

  const spec=groupSpec(lv);
  const _self = (lv==="item") ? "商品"
              : ((HIER.levels[hierLevelIndex(lv)-1]||{}).label || lv);
  if(hint) hint.textContent = spec
    ? `※${spec.label}＝${_self}を${spec.label.replace(/別$/,"")}ごとにまとめ、グループ内で順位付け＋グループ小計を表示`
    : "※グループ化は最上位の段では無効（通常ABCと同じ）";
}

// 2026-08-27 PO判断: エリア/全社の合計から外す店。
//   店舗81はテナント運営で**POS売上が無く廃棄だけ**がある。
//   合計に入れると分子(廃棄)だけ増え、JAFエリアと全社の廃棄率が実態より高く出る。
//   単店(STORE:81)で選んだ時だけ見えるようにし、合計には混ぜない。
//   ※ 廃棄率は売上0のため Infinity → fmtPct が「—」を返す（既存実装のまま）。
const EXCLUDE_FROM_TOTALS = new Set(["81"]);

// scope → 対象店舗コード集合
function scopeStores(scope){
  if(scope==="ALL") return new Set(Object.keys(state.stores).filter(c=>!EXCLUDE_FROM_TOTALS.has(c)));
  if(scope.startsWith("REGION:")){ const r=scope.slice(7); return new Set(Object.values(state.stores).filter(s=>REGION_OF[s.area]===r && !EXCLUDE_FROM_TOTALS.has(s.code)).map(s=>s.code)); }
  if(scope.startsWith("AREA:")){ const a=scope.slice(5); return new Set(Object.values(state.stores).filter(s=>s.area===a && !EXCLUDE_FROM_TOTALS.has(s.code)).map(s=>s.code)); }
  if(scope.startsWith("STORE:")) return new Set([scope.slice(6)]);
  return new Set();
}
function scopeLabel(scope){
  if(scope==="ALL") return "全店合計";
  if(scope.startsWith("REGION:")) return scope.slice(7);
  if(scope.startsWith("AREA:")) return scope.slice(5)+"エリア";
  if(scope.startsWith("STORE:")){ const s=state.stores[scope.slice(6)]; return s?s.name:scope.slice(6); }
  return scope;
}
function levelLabel(lv){
  if(lv==="item") return "商品";
  const i=hierLevelIndex(lv);
  if(i) return HIER.levels[i-1].label;
  if(lv==="dept"||lv==="cat"||lv==="class"){
    const d=hierDepthOfLevel(lv);
    return (HIER.levels[d-1]&&HIER.levels[d-1].label) || {dept:"部門",cat:"カテゴリ",class:"クラス"}[lv];
  }
  return lv;
}
// 絞り込みを読みやすい名称文字列に（段数はスキーマ依存。上位が空でも下位だけを出す従来の挙動を保つ）
function filterLabel(flt){
  if(!flt) return "";
  const codes=hierPathOf(flt), p=[];
  const ms=new Map(flt.selIn||[]);   // ABC_HIER_MULTI_V1: 段 → 選んだキー
  for(let i=0;i<codes.length;i++){
    if(codes[i]) p.push(hierNameAt(codes, i+1));
    else if(codes[0] && ms.has(i)) p.push(msShortNames(codes[0], ms.get(i), 3, "＋"));   // ABC_HIER_MULTI_V1: 選んだものの名前。見出しの「・合計」と混ざらないよう＋でつなぐ
  }
  return p.join(" ▸ ");
}
// 範囲＝集計範囲（エリア/店舗）＋絞り込み（部門…）。sep で区切り。
function rangeLabel(ctx){
  const s=scopeLabel(ctx&&ctx.scope);
  const f=filterLabel(ctx&&ctx.flt);
  return f ? `${s} × ${f}` : s;
}

// ===== データ実在日の判定（時間帯モードと同じ cust_store 由来・日単位）＝カレンダー活性化／データ有無ガード =====
// state.dateStores = { "YYYY-MM-DD": Set(store) }：その日にPOS(可視化)データが取り込まれている店舗。
// 束 days（列: date_key, stores＝店番号を空白で区切った物）から作る。配信の月別 v_daily_timeband_cust_store_YYYY_MM.csv を束にした物。
//   前の画面は 13〜14 か月の月ファイルを1本ずつ読んでいた（開くたびに 14 本・2.8MB）。束は1本で、控えにあれば窓口を呼ばない。
function buildDateIndex(text){
  const idx = {};
  try{
    for(const r of parseCsv(text || "")){
      const dk = normCode(r.date_key); if(!/^\d{8}$/.test(dk)) continue;
      const iso = `${dk.slice(0,4)}-${dk.slice(4,6)}-${dk.slice(6,8)}`;
      const set = idx[iso] || (idx[iso] = new Set());
      for(const st of String(r.stores || "").split(" ")) if(st) set.add(st);
    }
  }catch(e){ console.warn("days", e && e.message); }
  state.dateStores = idx;
  const p=document.getElementById("calPop"); if(p && p.style.display!=="none") renderCal();  // 開いていれば反映
  return idx;
}
async function ensureDateIndex(){ return state.dateStores || {}; }
// その日、scope の店舗のいずれかにデータがあるか（未ロード時は null＝不明）
function dayHasScopeData(iso, stores){
  const idx=state.dateStores; if(!idx) return null;
  const ss=idx[iso]; if(!ss) return false;
  for(const st of stores){ if(ss.has(st)) return true; }
  return false;
}
// scope のデータ実在期間ラベル（例「2025-09-01 〜 2026-07-06」）
function availRangeLabel(scope){
  const idx=state.dateStores; if(!idx) return "";
  const stores=scopeStores(scope); const ks=[];
  for(const iso in idx){ const ss=idx[iso]; for(const st of stores){ if(ss.has(st)){ ks.push(iso); break; } } }
  if(!ks.length) return ""; ks.sort();
  return `${ks[0]} 〜 ${ks[ks.length-1]}`;
}
// 指定店舗群・期間[kFrom,kTo] にデータ実在日があるか（日単位）
async function rangeHasData(stores, kFrom, kTo){
  const idx=await ensureDateIndex();
  if(!idx || !Object.keys(idx).length) return true;   // 取得不能ならブロックしない
  for(const iso in idx){ const k=iso.slice(0,4)+iso.slice(5,7)+iso.slice(8,10); if(k<kFrom||k>kTo) continue; const ss=idx[iso]; for(const st of stores){ if(ss.has(st)) return true; } }
  return false;
}
// 結果本体（表・凡例・ツール・検索）の表示切替
function _setResultBodyVisible(v){
  const d = v?"":"none";
  const q=(sel)=>{ const e=document.querySelector(sel); if(e) e.style.display=d; };
  q("#rankCard .tbl-wrap"); q("#rankCard .legend"); q("#tblSearchBox"); q("#rankCard .rank-tools");
}
// 「データがありません」パネル（フリーズ誤認防止・現在のDOM条件で描画）
function renderEmptyState(){
  // 2026-08-18: 旧形式の警告は必ず消す。前回実行の警告が残ると、
  //   データ0件や別レベルの結果に対して誤った注意書きが出たままになる。
  const _ln=document.getElementById("legacyNote"); if(_ln){ _ln.style.display="none"; _ln.textContent=""; }
  const _wo=document.getElementById("wasteOverrideNote"); if(_wo){ _wo.style.display="none"; _wo.textContent=""; }
  dgHideNote();   // DATA_GAP_NOTICE_V1
  wxHideNote();   // WASTE_NO_POS_V1
  const scope=document.getElementById("scope").value;
  const from=document.getElementById("dateFrom").value||"—", to=document.getElementById("dateTo").value||"—";
  const flt=hierReadFilters();
  const fl=filterLabel(flt);
  document.getElementById("rankCard").style.display="";
  document.getElementById("totalBanner").style.display="none";
  document.getElementById("rankTitle").textContent="📋 データなし";
  _setResultBodyVisible(false);
  const rng=availRangeLabel(scope);
  const es=document.getElementById("emptyState");
  es.replaceChildren(
    h("div", { class:"es-ico", text:"📭" }),
    h("div", { class:"es-title", text:"データがありません" }),
    h("div", { class:"es-msg" }, "選択した範囲・期間（", bold(scopeLabel(scope)+(fl?" × "+fl:"")), "／", bold(`${from} 〜 ${to}`), "）に該当する売上データが見つかりませんでした。"),
    rng ? h("div", { class:"es-hint" }, "💡 この範囲でデータがあるのは ", bold(rng), " です。期間を変えて「▶ 分析を実行」してください。")
        : h("div", { class:"es-hint", text:"💡 期間や範囲（エリア／店舗）を変えて「▶ 分析を実行」してください。" }));
  es.style.display="";
  setProg(-1);
  setStatus("データがありません（期間・範囲をご確認ください）");
}

// ===== カレンダー（ドラッグ／Shift で範囲選択） =====
let _calYM = {y:0,m:0}, _calDrag=false, _calAnchor=null;
function setRange(a,b){ if(a&&b&&a>b){ const t=a;a=b;b=t; } document.getElementById("dateFrom").value=a||""; document.getElementById("dateTo").value=b||""; updatePeriodBtn(); }
function updatePeriodBtn(){ const f=document.getElementById("dateFrom").value, t=document.getElementById("dateTo").value;
  document.getElementById("periodBtn").textContent=(f&&t)?`${f} 〜 ${t}`:"— 〜 —";
  const cs=document.getElementById("calSel"); if(cs) cs.textContent=(f&&t)?`${f} 〜 ${t}`:"未選択";
  saveFilters(); refreshClassOptions(); }   // ABC_CLS_RULES_V1: 期間が変われば中分類の選択肢も変わる
function paintCal(){ const from=document.getElementById("dateFrom").value, to=document.getElementById("dateTo").value;
  document.querySelectorAll("#calGrid .cday").forEach(c=>{ c.classList.remove("sel","inrange"); const iso=c.dataset.iso; if(!iso)return;
    if(from&&to){ if(iso===from||iso===to) c.classList.add("sel"); else if(iso>from&&iso<to) c.classList.add("inrange"); } }); }
function renderCal(){ const {y,m}=_calYM;
  document.getElementById("calTitle").textContent=`${y}年 ${m+1}月`;
  const grid=document.getElementById("calGrid"); grid.replaceChildren();
  ["日","月","火","水","木","金","土"].forEach(w=>{ const e=document.createElement("div"); e.className="cdow"; e.textContent=w; grid.appendChild(e); });
  const startDow=new Date(y,m,1).getDay(), dim=new Date(y,m+1,0).getDate();
  // データ実在日（cust_store 由来・日単位）で活性化判定。未ロードなら背景で読込→完了後に再描画。
  const stores = scopeStores(document.getElementById("scope").value);
  const idxReady = !!state.dateStores;
  const idxEmpty = idxReady && !Object.keys(state.dateStores).length;
  if(!idxReady) ensureDateIndex();
  const note = document.getElementById("calNote");
  if(note){
    note.textContent = !idxReady ? "⏳ データのある日を確認中です（数秒で反映します）"
                     : idxEmpty ? "⚠ データのある日を確認できませんでした（今日までを選べる状態で表示しています）" : "";
    note.style.display = note.textContent ? "" : "none";
  }
  const todayIso = ymd(new Date());
  for(let i=0;i<startDow;i++){ const e=document.createElement("div"); e.className="cday empty"; grid.appendChild(e); }
  for(let dd=1;dd<=dim;dd++){ const iso=`${y}-${String(m+1).padStart(2,'0')}-${String(dd).padStart(2,'0')}`; const dow=new Date(y,m,dd).getDay();
    // 未ロード時は未来日のみ暫定グレー。ロード済みは「その日データのある店舗が scope に無い」＝グレー。
    // ABC_CAL_V1（2026-09-22 PO）: 旧は未ロード時に「今日まで全部あり」と仮表示していたため、抜けた日もグレーにならなかった。
    //   新: 読み終わるまでは全日グレー（読み終わると ensureDateIndex が開いているカレンダーを描き直す）。
    //       一覧が1本も取れなかったときだけ、期間を選べなくならないよう今日までを選べる状態にする。
    const has = idxReady ? (idxEmpty ? (iso<=todayIso) : dayHasScopeData(iso, stores)) : false;
    const noData = !has;
    const e=document.createElement("div"); e.className="cday"+(dow===0?" sun":dow===6?" sat":"")+(noData?" nodata":""); e.textContent=dd; e.dataset.iso=iso; if(noData) e.title="この日は取込済みデータがありません"; grid.appendChild(e); }
  paintCal();
}
function calOpen(){ const f=document.getElementById("dateFrom").value||ymd(new Date()); const d=new Date(f+"T00:00:00"); _calYM={y:d.getFullYear(),m:d.getMonth()}; renderCal(); document.getElementById("calPop").style.display="block"; }
function bindCalendar(){
  document.getElementById("periodBtn").addEventListener("click",(e)=>{ e.stopPropagation(); const p=document.getElementById("calPop"); if(p.style.display==="none"){calOpen();}else{p.style.display="none";} });
  document.getElementById("calPrev").addEventListener("click",(e)=>{ e.stopPropagation(); if(--_calYM.m<0){_calYM.m=11;_calYM.y--;} renderCal(); });
  document.getElementById("calNext").addEventListener("click",(e)=>{ e.stopPropagation(); if(++_calYM.m>11){_calYM.m=0;_calYM.y++;} renderCal(); });
  document.getElementById("calApply").addEventListener("click",(e)=>{ e.stopPropagation(); document.getElementById("calPop").style.display="none"; });
  document.getElementById("calClear").addEventListener("click",(e)=>{ e.stopPropagation(); setRange("",""); paintCal(); });
  const grid=document.getElementById("calGrid");
  grid.addEventListener("mousedown",(e)=>{ const c=e.target.closest(".cday"); if(!c||c.classList.contains("empty")||c.classList.contains("nodata"))return; e.preventDefault();
    const iso=c.dataset.iso; const curFrom=document.getElementById("dateFrom").value;
    if(e.shiftKey && (_calAnchor||curFrom)){ setRange(_calAnchor||curFrom, iso); } else { _calDrag=true; _calAnchor=iso; setRange(iso,iso); }
    paintCal(); });
  grid.addEventListener("mouseover",(e)=>{ if(!_calDrag)return; const c=e.target.closest(".cday"); if(!c||c.classList.contains("empty")||c.classList.contains("nodata"))return; setRange(_calAnchor,c.dataset.iso); paintCal(); });
  document.addEventListener("mouseup",()=>{ _calDrag=false; });
  document.addEventListener("click",(e)=>{ const p=document.getElementById("calPop"); if(p && p.style.display!=="none" && !p.contains(e.target) && e.target.id!=="periodBtn"){ p.style.display="none"; } });
}

// ===== 数の束を読む（読み口は pos_reader.js の1か所） =====
// 期間 [kFrom,kTo]（YYYYMMDD）に入る年月（YYYYMM）の並び
function monthsBetween(kFrom, kTo){
  const out=[]; let y=+kFrom.slice(0,4), m=+kFrom.slice(4,6); const end=kTo.slice(0,6);
  for(let g=0; g<240; g++){ const ym=String(y)+String(m).padStart(2,"0"); out.push(ym); if(ym>=end) break; m++; if(m>12){ m=1; y++; } }
  return out;
}
// 店ごとの束と全店の束の、どちらを読むかを決める（どちらも同じ行＝数は変わらない。読む量だけが違う）。
//   比べるのは「まだ控えに無い分の大きさ（gzip）＋1本ごとの手間（窓口がファイルを探して開く分・約 0.3MB 相当とみる）」。
//   1店だけのときは店ごと。同じなら本数の少ない全店。
const PER_NAME_COST = 300000;
function pickBundles(stores, months, perStore, perAll){
  const ps=[], pa=[];
  for(const ym of months){
    for(const st of stores){ const n=perStore(st, ym); if(PosReader.has(n)) ps.push(n); }
    const a=perAll(ym); if(PosReader.has(a)) pa.push(a);
  }
  if(stores.size<=1 || !pa.length) return ps;
  const cost=(ns)=> ns.reduce((s,n)=> s + (PosReader.isCached(n) ? 0 : PosReader.size(n) + PER_NAME_COST), 0);
  return cost(ps) < cost(pa) ? ps : pa;
}
// 束を読み分けた行を、名前＋版ごとにこのタブの間だけ覚える（2回目の実行で、読み分け直さない）。上限を超えたら古い物から捨てる
const _rowsMemo = new Map(); let _rowsMemoN = 0; const ROWS_MEMO_MAX = 800000;   // 約 80 万行（全店の1か月分のロスの束が入る大きさ・店の PC のメモリを食いすぎない）
// 重い読み分け・集計の前に、字（いま何をしているか）を1回画面に出してから進む。隠れたタブでは描かないので、短い時計でも進む
function paintYield(){ return new Promise(res=>{ let done=false; const go=()=>{ if(!done){ done=true; res(); } }; if(document.visibilityState!=="hidden") requestAnimationFrame(()=>setTimeout(go,0)); setTimeout(go,120); }); }
async function loadRows(names, what){
  const out = new Map(), need = [];
  for(const n of names){
    const key = n+"@"+PosReader.ver(n), rows = _rowsMemo.get(key);
    if(rows){ _rowsMemo.delete(key); _rowsMemo.set(key, rows); out.set(n, rows); }
    else need.push(n);
  }
  if(need.length){
    setStatus(`${what}を読み込み中…（${need.length}本）`); setProg(3);
    const slow = setTimeout(()=> setStatus(`${what}を読み込み中…　時間がかかっています（通信を確かめています）`), 8000);
    let r;
    try{ r = await PosReader.fetchMany(need, { onProgress:(d,t)=> setProg(t ? Math.min(90, 5+d/t*85) : 50) }); }
    finally{ clearTimeout(slow); }
    setStatus(`${what}を読み分け中…`); await paintYield();
    for(const n of need){
      const tx = r.text.get(n); if(tx==null) continue;
      const rows = parseCsv(tx);
      _rowsMemo.set(n+"@"+PosReader.ver(n), rows); _rowsMemoN += rows.length; out.set(n, rows);
    }
    for(const [k, rows] of _rowsMemo){ if(_rowsMemoN <= ROWS_MEMO_MAX) break; _rowsMemo.delete(k); _rowsMemoN -= rows.length; }
    setProg(-1);
  }
  return out;
}
// 廃棄行の部門/カテゴリ/クラスを解決：自前が有効ならそれ、999999/空欄なら item_code をマスタ逆引き（先頭ゼロ正規化）
function resolveWaste(r){
  const codes = hierCodesOf(r);
  if(codes[0] && codes[0]!=="999999") return {path:codes, d:codes[0], c:codes[1]||"", cl:codes[2]||""};
  const m = state.masterCanon[canonItem(r.item_code)];
  if(!m) return {path:HIER.levels.map(function(){ return ""; }), d:"", c:"", cl:""};
  return {path:(m.p||[m.d,m.c,m.cl]), d:m.d, c:m.c, cl:m.cl};
}
// 廃棄日を販売日へ -1日シフト（loss_ui の waste_amount_shifted と同じ帰属に合わせる）
const _wsMemo=new Map();
function wasteShiftKey(dk){ const hit=_wsMemo.get(dk); if(hit!==undefined) return hit; const v=_wasteShiftKey(dk); _wsMemo.set(dk,v); return v; }
function _wasteShiftKey(dk){ const y=+dk.slice(0,4),m=+dk.slice(4,6),dd=+dk.slice(6,8); const t=new Date(y,m-1,dd); t.setDate(t.getDate()-1); return `${t.getFullYear()}${String(t.getMonth()+1).padStart(2,'0')}${String(t.getDate()).padStart(2,'0')}`; }

// ===== 抽出条件の一時記憶（sessionStorage＝この画面/タブを閉じるまで保持） =====
const FILTER_SKEY = "itemabc_filters";
function _v(id){ const e=document.getElementById(id); return e?e.value:""; }
function saveFilters(){
  if(!state._ready) return;
  try{
    const _p=hierVals();   // ABC_CLS_MULTI_V1: 中分類が複数のときは空（中分類は部門ごとの記憶が正）
    const o={ scope:_v("scope"), from:_v("dateFrom"), to:_v("dateTo"),
              path:_p, dept:_p[0]||"", cat:_p[1]||"", cls:_p[2]||"", level:_v("level"), agg:state.agg, abc:state.abcMode,
              abcGrp:state.abcGroupDepth };   // ABC_GROUPBY_V1: まとめる段も憶える
    sessionStorage.setItem(FILTER_SKEY, JSON.stringify(o));
  }catch(e){}
}
function _hasOpt(id,val){ const e=document.getElementById(id); return !!e && [...e.options].some(o=>o.value===val); }
function restoreFilters(){
  let o=null; try{ o=JSON.parse(sessionStorage.getItem(FILTER_SKEY)||"null"); }catch(e){ o=null; }
  if(!o){ lastScopeRestore(); return false; }   // ABC_CLS_MULTI_V1: 新しく開いたときは前回の集計範囲で始める
  if(o.scope && _hasOpt("scope",o.scope)) document.getElementById("scope").value=o.scope;
  if(o.from && o.to) setRange(o.from,o.to);
  if(o.agg){ state.agg=o.agg; [...document.getElementById("aggSeg").children].forEach(x=>x.classList.toggle("on",x.dataset.agg===o.agg)); }
  if(o.abc){ state.abcMode=o.abc; [...document.getElementById("abcModeSeg").children].forEach(x=>x.classList.toggle("on",x.dataset.abc===o.abc)); }
  // ABC_GROUPBY_V1: まとめる段を復元。候補外なら updateAbcToggleLabel が既定へ落とす。
  if(o.abcGrp) state.abcGroupDepth=parseInt(o.abcGrp,10)||null;
  // カスケードを上位から順に復元（段数はスキーマ依存。復元できない段が出たらそこで打ち切る）
  const _sp = o.path || [o.dept, o.cat, o.cls];
  for(let i=0;i<HIER.levels.length;i++){
    const v=_sp[i]; if(!v) break;
    const id=HIER.levels[i].selId;
    // ABC_HIER_MULTI_V1: 中分類から下（小分類・クラス）は、店・部門ごとの記憶が正（部門を戻した時点で当ててある）
    if(i>=CLS_MULTI_I) break;
    if(!_hasOpt(id,v)) break;
    document.getElementById(id).value=v;
    if(i<HIER.levels.length-1) onHierChange(i);
  }
  updateLevelOptions();
  if(o.level && _hasOpt("level",o.level)) document.getElementById("level").value=o.level;
  updateThrTargetLabel();
  return true;
}

async function runAnalysis(){
  if(state._running) return;   // 多重実行（連打・読込中クリック）を防止＝壊れた結果/競合の防止
  state._running = true;
  const runBtn=document.getElementById("runBtn"); if(runBtn){ runBtn.disabled=true; runBtn.style.opacity=".6"; }
  saveFilters();
  setBusy(true);
  try{
    await PosReader.index();   // 目次（30 分たっていれば取り直す）。束の名前と版はこの目次で決める
    const scope = document.getElementById("scope").value;
    const level = document.getElementById("level").value;
    const flt = hierReadFilters();
    const from = document.getElementById("dateFrom").value, to = document.getElementById("dateTo").value;
    if(!from||!to){ alert("期間を入力してください"); return; }
    if(from>to){ alert("開始日が終了日より後です"); return; }
    const kFrom=toKey(from), kTo=toKey(to);
    const stores = scopeStores(scope);

    if(level==="item" && !flt.dept){ alert("商品レベルは『絞り込み① 部門』を選んでください（商品データが部門単位のため）"); return; }
    if(stores.size===0){ alert("対象店舗がありません。集計範囲をご確認ください。"); return; }
    // データが存在しない期間・範囲は、重い読込に入る前に即「データがありません」を表示（フリーズ誤認防止）
    // WASTE_NO_POS_V1（PO 2026-10-14）: POS の無い店（店81）だけを選んだときは、売上の明細の有無で止めない。
    //   売上の明細が一度も無いので、この確認では必ず止まり、廃棄が見られなかった（PO 決定＝1店だけ選んだときは廃棄を見せる）。
    //   全店・地域・エリアの集計範囲には店81 が入らない（scopeStores）ので、ほかの店・範囲の動きは変えない。
    const _noPosOnly = stores.size > 0 && Array.from(stores).every(c => EXCLUDE_FROM_TOTALS.has(c));
    if(!_noPosOnly && !(await rangeHasData(stores, kFrom, kTo))){ renderEmptyState(); return; }

    if(level==="item"){
      await runItemLevel(stores, flt, kFrom, kTo);   // 単店でもエリア/全店合計でも、対象店舗群を合算
      return;
    }
    await runLossLevel(level, flt, stores, kFrom, kTo);
  }catch(e){ setProg(-1); setStatus(runError(e)); console.error(e); }
  finally{ state._running=false; setBusy(false); if(runBtn){ runBtn.disabled=false; runBtn.style.opacity="1"; } }
}

// （前の画面の「直近 30 日は全店の1本・それより前は店ごとの全期間の1本」の切り替えは無くした。束は月ごとで、全店の束にも期間の切れ目が無い）

// ===== 部門/カテゴリ/クラス：loss_ui ベース =====
async function runLossLevel(level, flt, stores, kFrom, kTo){
  // 売上・値引＝loss_s{店}_{年月}／loss_all_{年月}（少ない方）・廃棄＝waste_{販売日の年月}。1回の読み口でまとめて読む
  const months = monthsBetween(kFrom, kTo);
  const salesNames = pickBundles(stores, months, B_LOSS_S, B_LOSS_ALL);
  const wasteNames = months.map(B_WASTE).filter(n=> PosReader.has(n));
  const got = await loadRows(salesNames.concat(wasteNames), "ロスデータ");
  setStatus("集計中…"); await paintYield();
  const groups = new Map();
  const days = new Set();
  const excl = { n:0, waste:0, sales:0 };   // 分類不明（売上）／逆引き不能（廃棄）
  const _depth=hierDepthOfLevel(level);          // S4: このレベルが何段目か（旧3段では dept=1/cat=2/class=3）
  const _fpath=hierPathOf(flt);
  const keyOf=(codes)=> hierPathKey(codes,_depth);
  const nameOf=(codes)=> hierNameAt(codes,_depth);
  const _uncl=(c)=> c==="" || c==="999999";
  const newGroup=(k,codes)=>{ const g={ key:k, name:nameOf(codes), path:codes.slice(0,_depth), dept:codes[0]||"", cat:codes[1]||"", cls:codes[2]||"", sales:0, qty:0, disc:0, dqty:0, waste:0, wqty:0, wd:[0,0,0,0,0,0,0], wdSales:[0,0,0,0,0,0,0], wdDisc:[0,0,0,0,0,0,0], wdWaste:[0,0,0,0,0,0,0] }; groups.set(k,g); return g; };
  const _fin=msSets(flt);   // ABC_HIER_MULTI_V1: 段ごとに選んだもの（中分類・小分類・クラス）
  const passFlt=(codes)=>{ for(let i=0;i<_fpath.length;i++){ if(_fpath[i] && codes[i]!==_fpath[i]) return false; } if(_fin && !msPass(_fin, codes)) return false; return true; };
  // 中間段が空/999999 の行は、そのレベルでは分類不明（最上位レベルでは判定しない＝従来どおり）
  const levelUncl=(codes)=>{ for(let i=1;i<_depth;i++){ if(_uncl(codes[i])) return true; } return false; };
  // 売上・値引の1行取込（全店CSV／店舗別CSV 共通スキーマ）
  const foldSales=(r)=>{
    const dk = normCode(r.date_key);
    if(dk<kFrom||dk>kTo) return;
    if(!stores.has(normCode(r.store_code))) return;
    const codes=hierCodesOf(r);
    // loss_ui CSV はロールアップ行（店計=部門空／部門計=カテゴリ空／カテゴリ計=クラス空）を含む。
    // 二重計上防止のため黙って除外（「分類不明」注記には含めない）。999999 のみ真の分類不明として注記。
    // LEGACY_CLS_FALLBACK: 分類が引けない行を黙って捨てない。
    //   item_code を持たない行（loss_ui のロールアップ）は従来どおり静かに除外する（二重計上防止）。
    //   item_code を持つのに引けない＝マスタにも無い商品。「分類不明」に数えて画面に出す。
    if(codes[0]===""){ if(normCode(r.item_code)){ excl.n++; excl.sales+=Math.abs(parseFloat(r.sales_amt)||0); } return; }
    if(codes[0]==="999999"){ excl.n++; excl.sales+=Math.abs(parseFloat(r.sales_amt)||0); return; }
    if(!passFlt(codes)) return;
    for(let i=1;i<_depth;i++){ if(codes[i]==="") return; }
    for(let i=1;i<_depth;i++){ if(codes[i]==="999999"){ excl.n++; excl.sales+=Math.abs(parseFloat(r.sales_amt)||0); return; } }
    days.add(dk);
    const k=keyOf(codes); const g=groups.get(k)||newGroup(k,codes);
    const q=parseFloat(r.sales_qty)||0;
    const sa=Math.abs(parseFloat(r.sales_amt)||0), da=Math.abs(parseFloat(r.discount_amount)||0), wi=weekdayOf(dk);
    g.sales += sa; g.qty += q; g.disc += da;
    g.wd[wi] += q; g.wdSales[wi] += sa; g.wdDisc[wi] += da;
  };
  for(const n of salesNames){ const rows=got.get(n); if(rows) for(const r of rows) foldSales(r); }
  // 廃棄（waste_item ＋ マスタ逆引き：先頭ゼロ正規化・販売日へ-1日シフト）
  for(const n of wasteNames) for(const r of (got.get(n)||[])){
    if(!stores.has(normCode(r.store_code))) continue;
    const dk = wasteShiftKey(normCode(r.date_key));
    if(dk<kFrom||dk>kTo) continue;
    const res = resolveWaste(r);
    // 2026-09-01 HQ: 絶対値を取らない。訂正伝票(マイナス計上)が相殺されず二重計上になるため。
    const wamt=parseFloat(r.waste_amount)||0;
    if(!res.path[0] || res.path[0]==="999999"){ excl.waste+=wamt; continue; }   // マスタにも無く逆引き不能
    if(!passFlt(res.path)) continue;
    if(levelUncl(res.path)){ excl.waste+=wamt; continue; }
    const k=keyOf(res.path); const g=groups.get(k)||newGroup(k,res.path);
    g.waste += wamt; g.wqty += (parseFloat(r.waste_qty)||0);
    g.wdWaste[weekdayOf(dk)] += wamt;
  }
  const wdCount=[0,0,0,0,0,0,0];
  for(const dk of days) wdCount[weekdayOf(dk)]++;
  finishResult(level, [...groups.values()], days.size, { scope:document.getElementById("scope").value, flt, excl, hasDiscQty:false, wdCount });
}

// ===== 商品：items CSV（店舗×部門・期間月）＋ waste_item。store集合に対応（エリア/全店合計も商品粒度で可） =====
async function runItemLevel(stores, flt, kFrom, kTo){
  const dept=flt.dept;
  // 商品＝item_s{店}_d{部門}_{年月}／item_all_d{部門}_{年月}（少ない方）・廃棄＝waste_{販売日の年月}。1回の読み口でまとめて読む
  //   部門の番号は束を作るときの新しい部門（cls2）。商品マスタの列で 3段/4段 を決める画面の「①部門」と同じ番号
  const months = monthsBetween(kFrom, kTo);
  const itemNames = pickBundles(stores, months, (st,ym)=> B_ITEM_S(st, dept, ym), (ym)=> B_ITEM_ALL(dept, ym));
  if(itemNames.length===0){ renderEmptyState(); return; }
  const wasteNames = months.map(B_WASTE).filter(n=> PosReader.has(n));
  const got = await loadRows(itemNames.concat(wasteNames), `商品データ（${stores.size}店舗）`);
  // 全店の束を選んだときも、範囲の店の行だけを使う（店ごとの束を読んだときと同じ行になる）
  const rows=[];
  for(const n of itemNames) for(const r of (got.get(n)||[])) if(stores.has(normCode(r.store_code))) rows.push(r);
  // WASTE_ITEM_ALL_V1（PO 10/15・Dev 13:10）: 廃棄は、部門〜クラスのレベル（runLossLevel）と同じ全店のファイル（state.wasteAll）から、選んだ店の行だけを取る。
  //   店ごとの廃棄ファイルは店舗別の配信（昼すぎ）まで前の日の版のままで、全店のファイル（朝の配信）と決まりが数時間ずれ、
  //   明細の届いていない日の廃棄が商品レベルにだけ残った。元を1つにして、どのレベルでも同じ廃棄を出す。
  //   対象日数（下の days）は今までどおり「その範囲に行がある日」。明細の無い日の廃棄の行は全店のファイルに無いので、部門レベルと同じ数え方になる。
  //   （束でも同じ: 廃棄は全店の waste_{年月} の1つだけで、部門〜クラスのレベルと同じ束を読む）
  const waste = [];
  for(const n of wasteNames) for(const r of (got.get(n)||[])) if(stores.has(normCode(r.store_code))) waste.push(r);
  setProg(-1); setStatus("集計中…"); await paintYield();
  const inRange=(dk)=> dk>=kFrom&&dk<=kTo;
  const _fpathI=hierPathOf(flt);
  // 部門(1段目)はファイル選択で既に絞られているので2段目以降だけを見る（従来と同じ）
  const _finI=msSets(flt);   // ABC_HIER_MULTI_V1: 段ごとに選んだもの（中分類・小分類・クラス）
  const passCC=(codes)=>{ for(let i=1;i<_fpathI.length;i++){ if(_fpathI[i] && codes[i]!==_fpathI[i]) return false; } if(_finI && !msPass(_finI, codes)) return false; return true; };
  const days=new Set();
  const g=new Map();
  // ── 2026-08-18 A-2: 商品名は「販売時点の名前」を優先する ─────────────────────
  // 従来は集計後に item_master から名前を後引きしていた（旧 L996）。master は
  // 1コード=1名前・最後勝ちのため、インストアコードが店舗間で衝突すると
  // 別店の商品名で表示され、エリア/全店合算では別商品の数値が1行に混ざっていた。
  //
  // 代表名の決め方（実データ実査 2026-08-18 に基づく）:
  //   同一(店,コード)で名前が複数ある例は7月で1,708件。うち1,696件は
  //   「サッポロ黒ラベル350ML → 山本由伸デザイン缶」型の**改名**で、同一商品。
  //   単純に code+name で集計すると、この改名品が2〜3行に分裂して分析が壊れる。
  //   そこで **(店,コード)ごとに最新 date_key の名前＝代表名** を解決し、
  //   その店のその商品は全期間その1名に寄せる。
  //     - 改名          → 同じ代表名に寄るので 1行に統合
  //     - 店舗間コード衝突 → 店ごとに代表名が違うので 別行に分離（受入条件E-②）
  //   CSVに item_name が無い月（改修前に生成された過去月）は master へフォールバック
  //   ＝従来どおりの挙動になり、退行しない。
  const SEP="\u0001";   // 集計キーの区切り（ソースに生の制御文字を書かない）
  const repName=new Map();   // store|canon -> {name, dk}   代表名(その店の最新名)
  const nameByDay=new Map(); // store|canon|dk -> 最初に見た名前（総称コード判定用）
  const generic=new Set();   // store|canon   総称コード(同日に複数名が併存)
  for(const r of rows){
    const nm=(r.item_name||"").trim(); if(!nm) continue;
    const code=normCode(r.item_code); if(!code) continue;
    const k=normCode(r.store_code)+"|"+canonItem(code);
    const dk=normCode(r.date_key);
    // 総称コードの検出（Dev指摘 2026-08-18・実データで検証済み）:
    //   「改名」は名前が時系列で入れ替わるだけなので、同じ日に2つの名前が並ぶことはない。
    //   「総称コード」(0000000000000 に 雑誌/揚物/その他野菜/外税10% が同居)は
    //   同じ日に複数の名前が併存する。実測(202607)= 総称は併存23〜30日 / 改名は併存0日。
    //   → 総称と判定した(店,コード)には代表名を適用せず、行の生名で分離する。
    //     （代表名を当てると全部が最新名1行に潰れてしまう＝受入条件E-③違反）
    const dkey=k+"|"+dk, seen=nameByDay.get(dkey);
    if(seen===undefined) nameByDay.set(dkey,nm);
    else if(seen!==nm) generic.add(k);
    const cur=repName.get(k);
    if(!cur || dk>=cur.dk) repName.set(k,{name:nm,dk});
  }
  const masterName=(canon)=>{ const it=state.itemsCanon[canon]||state.items[canon]; return it?it.item_name:""; };
  // 表示名の解決:
  //   総称コード → 行の生名（分離）／通常 → その店その商品の代表名 → master → コード表示
  //   廃棄行は名前を持たないため raw が空。総称コードの廃棄はどの商品か特定できないので
  //   master/コード表示のバケットに落ちる（帰属不明を無理に按分しない＝正直な扱い）。
  const nameFor=(store,canon,raw)=>{
    const k=normCode(store)+"|"+canon;
    if(generic.has(k)){
      const rn=(raw||"").trim();
      if(rn) return rn;
      return masterName(canon) || ("商品 "+canon);
    }
    const r=repName.get(k);
    return (r&&r.name) || masterName(canon) || ("商品 "+canon);
  };
  // 商品コードは canon（先頭ゼロ除去）でキー化＝売上(13桁)と廃棄(12桁)の桁ズレでも同一商品に統合。
  // グループのMapキーは canon+代表名 だが、x.key は canon のまま保つ
  // （部門/カテゴリ逆引き groupDeptCat・filterKeysOf が master を canon で引くため）。
  // ABC_LEVELS_V1: グループに**階層パス**を持たせる。
  //   持たないと、まとめ方が旧3段（dept/cat/cls）前提のままになり、
  //   新体系でクラス別ABCが旧クラスでまとまる。
  const get=(canon,nm,codes)=>{ const mk=canon+SEP+nm; let x=g.get(mk); if(!x){ x={key:canon,name:nm,dept,path:(codes||[]).slice(),sales:0,qty:0,disc:0,dqty:0,waste:0,wqty:0,wd:[0,0,0,0,0,0,0],wdSales:[0,0,0,0,0,0,0],wdDisc:[0,0,0,0,0,0,0],wdWaste:[0,0,0,0,0,0,0]}; g.set(mk,x);} else if(codes && (!x.path || !x.path.length)) x.path=codes.slice(); return x; };
  const legacyYm=new Set();   // item_name を持たない＝改修前に生成された月（受入条件E-④の警告用）
  const blankItems=new Map(); // BLANK_NAME_NOTICE_V1: 名前が届かず商品マスタにも無い商品（画面で「商品 <コード>」）
  for(const r of rows){
    const dk=normCode(r.date_key); if(!inRange(dk)) continue;
    const codesR=hierCodesOf(r); if(!passCC(codesR)) continue;   // 分類の段は1回だけ引く（下の get にも同じ物を渡す）
    const code=normCode(r.item_code); if(!code) continue;
    if(!(r.item_name||"").trim()) legacyYm.add(dk.slice(0,6));
    days.add(dk);
    const cn=canonItem(code);
    const x=get(cn,nameFor(r.store_code,cn,r.item_name),codesR); const qy=parseFloat(r.sales_qty)||0;
    if(bnIsBlank(r.item_name, x.name, cn)) bnAdd(blankItems, cn, r.store_code, Math.abs(parseFloat(r.sales_amt)||0));   // BLANK_NAME_NOTICE_V1
    const sa=Math.abs(parseFloat(r.sales_amt)||0), da=Math.abs(parseFloat(r.discount_amount)||0), wi=weekdayOf(dk);
    x.sales += sa;
    x.qty   += qy;
    x.disc  += da;
    x.dqty  += Math.abs(parseFloat(r.discount_qty)||0);
    x.wd[wi] += qy; x.wdSales[wi] += sa; x.wdDisc[wi] += da;
  }
  // 廃棄：部門を逆引きで解決（999999もマスタで部門復元）→当部門のものを canon でマージ・販売日へ-1日シフト
  // 2026-08-18 A-2/C: 廃棄データは商品名を持たない。売上側で解決した「(店,コード)の代表名」を
  //   そのまま補助マスタとして使い、同じグループへ合流させる（新しい表を作らずCを満たす）。
  //   代表名が無い（その店その商品の売上が範囲内に無い）場合は master へフォールバック。
  for(const r of waste){
    const res=resolveWaste(r); if(res.path[0]!==dept) continue;
    if(!passCC(res.path)) continue;
    const dk=wasteShiftKey(normCode(r.date_key)); if(!inRange(dk)) continue;
    const code=normCode(r.item_code); if(!code) continue;
    days.add(dk);
    const cn=canonItem(code);
    const x=get(cn,nameFor(r.store_code,cn,r.item_name));
    const wa=parseFloat(r.waste_amount)||0;   // 2026-09-01 HQ: 訂正の相殺を効かせる
    x.waste += wa;
    x.wqty  += (parseFloat(r.waste_qty)||0);
    x.wdWaste[weekdayOf(dk)] += wa;
  }
  // 名前は get() 時点で確定済み（販売時点の代表名）。master 後引きはフォールバックとして
  // nameFor() 内でのみ使う＝旧 L996 の「全件を master で上書き」は廃止（すり替わりの元）。
  for(const x of g.values()){ if(!x.name) x.name = masterName(x.key) || ("商品 "+x.key); }
  const wdCount=[0,0,0,0,0,0,0]; for(const dk of days) wdCount[weekdayOf(dk)]++;
  finishResult("item", [...g.values()], days.size, { scope:document.getElementById("scope").value, flt, hasDiscQty:true, wdCount, legacyYm:[...legacyYm].sort(), blankItems:[...blankItems.values()] });
}

function finishResult(level, list, dayCount, ctx){
  // 派生指標
  for(const g of list){
    g.loss = g.disc + g.waste;
    g.lossRate  = g.sales>0 ? g.loss/g.sales : (g.loss>0?Infinity:0);
    g.discRate  = g.sales>0 ? g.disc/g.sales : 0;
    g.wasteRate = g.sales>0 ? g.waste/g.sales : (g.waste>0?Infinity:0);
  }
  // 合計（曜日別 売上/値引/廃棄 も保持＝オーバーレイ用）
  const T = aggRows(list);
  T.key = "__total__"; T.name = "合計";
  // ABC_CLS_RULES_V1: 合計（T）は全部の行で出した後。ここで表示しない分類の行を外し、判定外に印を付ける
  list = clsApplyRules(list, ctx);
  state.result = { level, rows:list, total:T, days:Math.max(1,dayCount), ctx };
  renderClsRuleNote(ctx);
  if(list.length===0){ renderEmptyState(); return; }   // 明確な「データがありません」表示（フリーズ誤認防止）
  applyAbc();      // ABC区分＋並び（通常ABC／クラス別ABC をモードで切替）
  renderResult();
  let msg = `分析完了：${levelLabel(level)} ${state.result.rows.length}件 / 対象日数 ${dayCount}日 / 範囲 ${scopeLabel(ctx.scope)}`;
  if(ctx.excl && ctx.excl.n>0) msg += `（分類不明＝売上${fmtJPY(ctx.excl.sales)}円・廃棄${fmtJPY(ctx.excl.waste)}円分を除外）`;
  setStatus(msg);
  renderLegacyNote(ctx);
  renderWasteOverrideNote(ctx);
  renderDataGapNote(ctx);     // DATA_GAP_NOTICE_V1
  renderWasteExclNote(ctx);   // WASTE_NO_POS_V1
  renderBlankNameNote(ctx);   // BLANK_NAME_NOTICE_V1
}

// 2026-08-27: 廃棄データを手動補正した日を含む期間に、その事実を出す（PO指示）。
//   元データの入力ミス（例: 数量2で13,333,332円）をそのまま出すと分析が壊れるので
//   補正するが、**補正したこと自体を伏せない**。黙って値が変わっているのが一番危ない。
//   表示条件は「選択中の期間に入っている」かつ「選択中の集計範囲の店である」こと。
function renderWasteOverrideNote(ctx){
  const el = document.getElementById("wasteOverrideNote");
  if(!el) return;
  const list = state.wasteOv || [];
  if(!list.length){ el.style.display="none"; el.textContent=""; return; }
  const f = (document.getElementById("dateFrom").value||"").replace(/-/g,"");
  const t = (document.getElementById("dateTo").value||"").replace(/-/g,"");
  const stores = scopeStores((ctx && ctx.scope) || "ALL");
  const hit = list.filter(r=>{
    const d = String(r.date_key||"").trim();
    if(!d) return false;
    if(f && d < f) return false;
    if(t && d > t) return false;
    return stores.has(normCode(r.store_code));
  });
  if(!hit.length){ el.style.display="none"; el.textContent=""; return; }
  const fd = (d)=> d.slice(0,4)+"/"+d.slice(4,6)+"/"+d.slice(6,8);
  // 理由（note）は「,」や「"」を含むことがある。parseCsv が引用符の中をそのまま読むので、途中で切れない
  const ul = h("ul", { style:"margin:.35rem 0 0 1.1rem;padding:0" }, hit.map(r=>{
    const st = state.stores[normCode(r.store_code)];
    const nm = st ? st.name : ("店舗"+r.store_code);
    return h("li", null, bold(fd(String(r.date_key))+" "+nm), "：", r.note||"（理由の記載なし）");
  }));
  el.replaceChildren(
    "🛠️ ", bold("この期間には、廃棄データを手動で補正した日が含まれています（"+hit.length+"件）"), h("br"),
    ul,
    h("span", { style:"opacity:.85", text:"※元データの明らかな入力ミスを、同一商品の他日の値で置き換えています。実際の廃棄額は不明のため、この日を含む集計は参考値として扱ってください。" }));
  el.style.display="block";
}

// お知らせの中の一覧（表）を作る。見出しの行と左の列は、枠の中で送っても残る（app.css の table.note-tbl）
//   cols: [{ label, cls }]・rows: [[字, 字, …]]（字は textContent で入れる）
function noteTable(cols, rows, tone){
  return h("table", { class:"note-tbl " + (tone==="b" ? "nt-b" : "nt-y") },
    h("thead", null, h("tr", null, cols.map(c=> h("th", { class:c.cls||null, text:c.label })))),
    h("tbody", null, rows.map(r=> h("tr", null, r.map((v,i)=> h("td", { class:(cols[i] && cols[i].cls)||null, text:v }))))));
}

// BLANK_NAME_NOTICE_V1 BEGIN — 商品名が届いていない商品を知らせる（2026-09-14 PO 決定・handoff 7012／7131 行）
//   数えるのは、画面で「商品 <コード>」と出ている商品だけ（届いた名前が空欄で、商品マスタにも名前が無い）。
//   商品マスタの名前で補えている空欄は数えない（利用者は困らないため）。商品名の列が無い古い月（item_name が undefined）も数えない。
//   🔴 分析画面を止めない: alert／confirm／モーダル／画面を覆う表示は使わない。既存の警告と同じ枠に出し、× で閉じる（その日・同じ件数は出さない）。
// 公開の画面なので、人の名前は置かない（前の画面は課と名前を出していた）。推測: 連絡先は本部の担当者でよい（未決・報告に書く）
const BLANK_NAME_CONTACT = "本部の担当者";

function bnIsBlank(rawName, shownName, canon){
  try{ return rawName != null && !String(rawName).trim() && shownName === ("商品 " + canon); }catch(_){ return false; }
}

function bnAdd(map, canon, store, sales){
  try{
    let x = map.get(canon);
    if(!x){ x = { code:canon, stores:new Set(), sales:0, rows:0 }; map.set(canon, x); }
    x.stores.add(String(store == null ? "" : store));
    x.sales += Number(sales) || 0;
    x.rows += 1;
  }catch(_){ /* 数えられなくても分析は続ける */ }
}


function bnClosedKey(n){
  const d = new Date();
  return "abcBlankNameClosed:" + d.getFullYear() + "-" + (d.getMonth()+1) + "-" + d.getDate() + ":" + n;
}

function bnCloseNote(n){
  try{ window.localStorage.setItem(bnClosedKey(n), "1"); }catch(_){ /* 保存できなくても閉じる */ }
  try{ const el = document.getElementById("blankNameNote"); if(el) el.style.display = "none"; }catch(_){}
}

function renderBlankNameNote(ctx){
  try{
    const el = document.getElementById("blankNameNote");
    if(!el) return;
    const items = ((ctx && ctx.blankItems) || []).filter(x => x && x.code).slice().sort((a, b) => (b.sales - a.sales) || (a.code < b.code ? -1 : 1));
    const n = items.length;
    let closed = false;
    try{ closed = window.localStorage.getItem(bnClosedKey(n)) === "1"; }catch(_){ closed = false; }
    if(!n || closed){ el.style.display = "none"; el.replaceChildren(); return; }
    const sn = sc => { try{ const s = state && state.stores && state.stores[normCode(sc)]; return (s && s.name) || sc; }catch(_){ return sc; } };
    const total = items.reduce((s, x) => s + (Number(x.sales) || 0), 0);
    const storeNames = [];
    for(const x of items){ for(const sc of x.stores){ const nm = sn(sc); if(storeNames.indexOf(nm) < 0) storeNames.push(nm); } }
    const storeText = storeNames.slice(0, 2).join("・") + (storeNames.length > 2 ? " ほか" : "");
    el.replaceChildren();
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.title = "閉じる（今日は表示しません）";
    close.style.cssText = "float:right;border:none;background:transparent;cursor:pointer;font-size:1rem;line-height:1;color:#ffd98a;padding:0 2px;";
    close.onclick = function(){ bnCloseNote(n); return false; };
    el.appendChild(close);
    el.appendChild(h("div", null,
      "📝 ", bold("商品名が届いていない商品が " + n + " 件あります"), "（売上 " + fmtJPY(total) + " 円・店 " + storeText + "）", h("br"),
      "配信元で改修中です。お手数ですが" + BLANK_NAME_CONTACT + "までお知らせください。"));
    const toggle = document.createElement("a");
    toggle.href = "#";
    toggle.textContent = "一覧を見る";
    toggle.style.cssText = "color:#ffd98a;text-decoration:underline;";
    const list = h("div", { class:"note-list", style:"display:none" },
      noteTable([{ label:"商品コード" }, { label:"店" }, { label:"売上", cls:"n" }],
        items.slice(0, 300).map(x=> [x.code, Array.from(x.stores).map(sn).join("・"), fmtJPY(Number(x.sales) || 0)])));
    toggle.onclick = function(ev){
      try{
        if(ev && ev.preventDefault) ev.preventDefault();
        const open = list.style.display === "none";
        list.style.display = open ? "block" : "none";
        toggle.textContent = open ? "一覧を閉じる" : "一覧を見る";
        if(open) stickySync();
      }catch(_){}
      return false;
    };
    el.appendChild(toggle);
    el.appendChild(list);
    el.style.display = "block";
  }catch(e){ /* 表示の補助なので、失敗しても画面は止めない */ }
}
// BLANK_NAME_NOTICE_V1 END

// NAME_SPLIT_NOTICE_V1 BEGIN — 商品名が店によって違う商品を知らせる（2026-09-14 PO 決定4）
//   元は配信の item_name_split_latest.csv（HQ管理の表の「名前がそろわない商品」・毎日更新）。
//   🔴 分析画面を止めない（PO 2026-09-14「ポップアップで分析画面が利用できなくなるようなことがないように注意」）:
//      alert／confirm／モーダル／画面を覆う表示は使わない。既存の警告と同じ枠に1行だけ出し、× で閉じる（その日は出さない）。
//      CSV が無い・壊れている・0件なら何も出さない。どこで失敗しても例外を外へ出さない。
// 元の一覧は束 t_item_name_split（開いたときに表と一緒に読む）。
const _NS = { rows: [] };

function nsClosedKey(n){
  const d = new Date();
  return "abcNameSplitClosed:" + d.getFullYear() + "-" + (d.getMonth()+1) + "-" + d.getDate() + ":" + n;
}

function nsFmtDate(s){
  s = String(s == null ? "" : s);
  return /^\d{8}$/.test(s) ? s.slice(0, 4) + "/" + s.slice(4, 6) + "/" + s.slice(6, 8) : s;
}

// NAME_SPLIT_TABLE_V1: 商品コードごとにまとめる（届いた順）。「商品コード＋届いた名前」は先頭から300件まで。
//   ただし、もう入れた商品の別の名前は入れる（Worker と同じ決まり）
function nsGroup(rows){
  const sn = sc => { try{ const s = state && state.stores && state.stores[normCode(sc)]; return (s && s.name) || sc; }catch(_){ return sc; } };
  const byCode = new Map();
  let ng = 0;
  for(const r of rows){
    let c = byCode.get(r.item_code);
    let x = c && c.get(r.item_name);
    if(!x){
      if(ng >= 300 && !c) continue;
      if(!c){ c = new Map(); byCode.set(r.item_code, c); }
      x = { name:r.item_name, stores:[], last:"" };
      c.set(r.item_name, x);
      ng++;
    }
    x.stores.push(sn(r.store_code));
    if(String(r.last_date || "") > x.last) x.last = String(r.last_date || "");
  }
  return byCode;
}

// 表（見出しの行は枠の中で送っても残る・左の「商品コード」の列も残る＝app.css の #nameSplitPanel table）
function nsTable(byCode){
  const tb = h("tbody");
  let gi = 0;
  for(const [code, names] of byCode){
    const list = Array.from(names.values()).sort((a, b) => b.stores.length - a.stores.length);   // 店の多い名前から
    list.forEach((x, i) => {
      const st = h("td", { class:"st" });
      x.stores.forEach((s, k) => { if(k) st.appendChild(document.createTextNode("・")); st.appendChild(h("span", { text:s })); });
      tb.appendChild(h("tr", { class:(gi % 2 ? "g1" : "g0") + (i === 0 ? " gs" : "") },
        i === 0 ? h("td", { class:"c", rowspan:String(list.length), text:code }) : null,
        h("td", { class:"nm", text:x.name }), h("td", { class:"n", text:String(x.stores.length) }), h("td", { class:"d", text:nsFmtDate(x.last) }),
        st));
    });
    gi++;
  }
  return h("table", { class:"nsp-tbl" },
    h("thead", null, h("tr", null, h("th", { text:"商品コード" }), h("th", { text:"届いた商品名" }), h("th", { class:"n", text:"店数" }), h("th", { text:"最後に売れた日" }), h("th", { text:"その名前で届いた店" }))),
    tb);
}

function nsPanelClose(){
  try{ const p = document.getElementById("nameSplitPanel"); if(p){ p.style.display = "none"; p.replaceChildren(); } }catch(_){}
  try{ const a = document.getElementById("nameSplitToggle"); if(a) a.textContent = "一覧を見る"; }catch(_){}
  stickySync();
}

function nsPanelOpen(n, rows, dname, noScroll){
  const p = document.getElementById("nameSplitPanel");
  if(!p) return false;
  const byCode = nsGroup(rows);
  // NAME_SPLIT_DEPT_V1: 選んでいる部門の名前を出す
  const close = h("button", { type:"button", class:"btn btn-ghost nsp-close", text:"× 一覧を閉じる" });
  close.onclick = function(){ nsPanelClose(); return false; };
  p.replaceChildren(
    h("div", { class:"nsp-head" },
      h("span", { class:"nsp-title", text:"⚠️ 商品名が店によって違う商品" + (dname ? "（" + dname + "）" : "") }),
      h("span", { class:"nsp-sub", text:(dname ? dname + "の" : "") + "全 " + fmtInt(n) + " 件のうち、先頭の " + fmtInt(byCode.size)
        + " 件。商品コードごとに、届いた商品名と、その名前で届いた店を並べています（店の多い名前から）。" }),
      close),
    h("div", { class:"nsp-wrap" }, nsTable(byCode)));
  p.style.display = "block";
  stickySync();
  if(!noScroll){ try{ p.scrollIntoView({ block:"start", behavior:"smooth" }); }catch(_){} }
  return true;
}

// 商品（先頭ゼロを除いたコード）→ ① 部門のコード（振り分けは pos_lib.js の nsSplitByDept・裏の作業役と同じ物）
function nsDeptMap(){
  const dm = {};
  try{ for(const cc in state.masterCanon){ const p = state.masterCanon[cc].p; dm[cc] = (p && p[0]) || ""; } }catch(_){}
  return dm;
}

function nsDeptSel(){
  try{ return document.getElementById((HIER.levels[0] && HIER.levels[0].selId) || "fDept"); }catch(_){ return document.getElementById("fDept"); }
}
function nsCurDept(){ const s = nsDeptSel(); return s ? normCode(s.value) : ""; }
function nsDeptName(d){
  const s = nsDeptSel();
  const o = s ? Array.from(s.options).find(x => x.value === d) : null;
  return o ? o.textContent : d;
}
// 部門を選んでいないとき: 部門ごとの数（① 部門の並び順・選択肢に無い部門は最後に）
function nsDeptCountsNodes(){
  const D = _NS.depts || {}, seen = new Set(), parts = [];
  const s = nsDeptSel();
  for(const o of (s ? Array.from(s.options) : [])){
    if(!o.value) continue;
    seen.add(o.value);
    const x = D[o.value];
    if(x && x.n) parts.push(o.textContent + " " + fmtInt(x.n));
  }
  let other = 0;
  for(const d in D) if(!seen.has(d)) other += D[d].n;
  if(other) parts.push("部門が付いていない商品（新しい分類が未設定） " + fmtInt(other));
  // 部門の名前と数の途中では折り返さない
  return parts.flatMap((x, i) => (i ? ["・"] : []).concat([h("span", { style:"white-space:nowrap", text:x })]));
}

// ① 部門が変わった（onHierChange(0) から）→ 数と一覧をその部門に替える。開いていた一覧はその部門の一覧に替える
function nsOnDeptChange(){
  try{
    if(!_NS.depts) return;                          // まだ読めていない（読めたときに描く）
    const d = nsCurDept();
    if(d === _NS.dept) return;
    const p = document.getElementById("nameSplitPanel");
    const wasOpen = !!(p && p.style.display !== "none");
    renderNameSplitNote();
    if(wasOpen){
      const cur = d ? _NS.depts[d] : null;
      if(cur && cur.n && !_NS.folded && nsPanelOpen(cur.n, cur.rows, nsDeptName(d), true)){
        const a = document.getElementById("nameSplitToggle"); if(a) a.textContent = "一覧を閉じる";
      }else nsPanelClose();
    }
  }catch(_){ /* 表示の補助なので、失敗しても画面は止めない */ }
}

function nsCloseNote(n){
  try{ window.localStorage.setItem(nsClosedKey(n), "1"); }catch(_){ /* 保存できなくても閉じる */ }
  // NAME_SPLIT_TABLE_V1: 消さずに1行にたたむ（押すとまた開く・PO 10/29）。一覧の枠も閉じる
  _NS.folded = true;
  nsPanelClose();
  renderNameSplitNote();
}

function nsOpenNote(n){
  try{ window.localStorage.removeItem(nsClosedKey(n)); }catch(_){}
  _NS.folded = false;
  renderNameSplitNote();
}

function renderNameSplitNote(){
  try{
    const el = document.getElementById("nameSplitNote");
    if(!el) return;
    // NAME_SPLIT_DEPT_V1: 数は ① 部門で選んでいる部門のもの。部門を選んでいないときは全部の数と部門ごとの数だけ（一覧は出さない）
    const N = _NS.n || 0;                            // 全部門の数（× の印はこの数で持つ＝部門を替えてもたたんだまま）
    const dept = nsCurDept();
    _NS.dept = dept;
    const cur = dept ? ((_NS.depts || {})[dept] || { n:0, rows:[] }) : null;
    const n = dept ? cur.n : N;
    const dname = dept ? nsDeptName(dept) : "";
    const head = (dept ? dname + " で" : "") + "商品名が店によって違う商品";
    let closed = false;
    try{ closed = window.localStorage.getItem(nsClosedKey(N)) === "1"; }catch(_){ closed = false; }
    if(_NS.folded != null) closed = _NS.folded;   // NAME_SPLIT_TABLE_V1: この画面で押した方を優先（保存できないときも）
    if(!N || !n || !_NS.depts){ el.style.display = "none"; nsPanelClose(); return; }
    if(!dept) nsPanelClose();                        // 部門を選んでいないときは一覧を出さない
    el.replaceChildren();
    el.style.padding = closed ? ".3rem .7rem" : ".55rem .7rem";
    if(closed){
      // NAME_SPLIT_TABLE_V1: × で閉じたら消さずに1行だけ残す。押すとまた開く（PO 10/29）
      const bar = h("a", { href:"#", id:"nameSplitReopen", title:"お知らせを開く", style:"display:block;color:#ffd98a;text-decoration:none;" },
        "⚠️ " + head + " " + fmtInt(n) + " 件　", h("span", { style:"text-decoration:underline", text:"▸ 開く" }));
      bar.onclick = function(ev){ try{ if(ev && ev.preventDefault) ev.preventDefault(); }catch(_){} nsOpenNote(N); return false; };
      el.appendChild(bar);
      el.style.display = "block";
      return;
    }
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.title = "閉じる（1行にたたみます。押すとまた開きます）";
    close.style.cssText = "float:right;border:none;background:transparent;cursor:pointer;font-size:1rem;line-height:1;color:#ffd98a;padding:0 2px;";
    close.onclick = function(){ nsCloseNote(N); return false; };
    el.appendChild(close);
    if(!dept){
      el.appendChild(h("div", null,
        "⚠️ ", bold(head + "が " + fmtInt(n) + " 件あります"), h("br"),
        "部門ごと: ", nsDeptCountsNodes(), h("br"),
        h("span", { id:"nameSplitHint", text:"① 部門を選ぶと、その部門の商品の数と一覧が出ます。" })));
      el.style.display = "block";
      return;
    }
    el.appendChild(h("div", null,
      "⚠️ ", bold(head + "が " + fmtInt(n) + " 件あります"), h("br"),
      "各店のご担当またはバイヤーで、POS の登録名のご確認をお願いします（配信側の変換で違って見えることもあります）。"));
    const toggle = document.createElement("a");
    toggle.href = "#";
    toggle.id = "nameSplitToggle";
    const pp = document.getElementById("nameSplitPanel");
    toggle.textContent = (pp && pp.style.display !== "none") ? "一覧を閉じる" : "一覧を見る";
    toggle.title = "画面の上に、幅いっぱいの一覧を出します";
    toggle.style.cssText = "color:#ffd98a;text-decoration:underline;";
    // NAME_SPLIT_TABLE_V1: 表は左の狭い列ではなく、画面の上の幅いっぱいの枠（#nameSplitPanel）に出す
    toggle.onclick = function(ev){
      try{
        if(ev && ev.preventDefault) ev.preventDefault();
        const p = document.getElementById("nameSplitPanel");
        if(p && p.style.display !== "none"){ nsPanelClose(); }
        else if(nsPanelOpen(n, cur.rows, dname)){ toggle.textContent = "一覧を閉じる"; }
      }catch(_){}
      return false;
    };
    el.appendChild(toggle);
    el.style.display = "block";
  }catch(e){ /* 表示の補助なので、失敗しても画面は止めない */ }
}

// ABC_BG_WORKER_V1: 15万行は画面の外（裏の作業役 pos_worker.js・同じ置き場のファイル）で読み分ける。
//   作業役には CSV の字と部門の対応だけを渡す（窓口の札は渡さない）。作業役が使えないときは、この画面で読み分ける。
// NAME_SPLIT_DEPT_V1: 受け取るのは、全部の数（n）と、部門ごとの数と表に出す先頭300件分の行だけ（部門を替えても読み直さない）
let _posWorker = null, _posWorkerSeq = 0;
function workerRun(kind, payload){
  return new Promise((resolve, reject)=>{
    try{
      if(!_posWorker) _posWorker = new Worker("pos_worker.js?v=" + encodeURIComponent((window.POS_CONFIG && POS_CONFIG.build) || ""));
    }catch(e){ reject(e); return; }
    const id = ++_posWorkerSeq;
    const w = _posWorker;
    const done = (ev)=>{ const m = ev.data || {}; if(m.id !== id) return; w.removeEventListener("message", done); w.removeEventListener("error", fail); if(m.ok) resolve(m.data); else reject(new Error(m.error || "worker")); };
    const fail = (ev)=>{ w.removeEventListener("message", done); w.removeEventListener("error", fail); try{ ev.preventDefault(); }catch(_){} _posWorker = null; reject(new Error("worker")); };
    w.addEventListener("message", done); w.addEventListener("error", fail);
    w.postMessage(Object.assign({ id, kind }, payload));
  });
}
async function loadNameSplitNote(text){
  if(text == null) return;                                    // 一覧が無い（今までの !r.ok と同じ）
  const dmap = nsDeptMap();
  let d;
  try{ d = await workerRun("names", { text: text, max: 300, dmap: dmap }); }catch(e){ d = undefined; }
  if(d){ _NS.n = d.n; _NS.depts = d.depts; renderNameSplitNote(); return; }
  try{
    const s = nsSplitByDept(parseCsv(text), dmap, 300);
    _NS.n = s.n; _NS.depts = s.depts;
    renderNameSplitNote();
  }catch(e){ /* 一覧が無くても画面は動かす */ }
}
// NAME_SPLIT_NOTICE_V1 END

// DATA_GAP_NOTICE_V1 BEGIN — 届いたデータの行が欠けている店×日を知らせる（2026-10-07 PO 案A）
//   元は配信の data_gap_notice_latest.csv（日次の控え pos_file_notice から・毎日更新）。
//   1本のファイルの行の上限（29,997 行）に当たり、閉店前の時間帯の行が届いていない店×日。
//   配信元の出し直しが届くと一覧から消える＝このお知らせも自動で消える。
//   出す条件は、廃棄の手動補正のお知らせ（renderWasteOverrideNote）と同じ:「選択中の期間に入っている」かつ「選択中の集計範囲の店である」。
//   🔴 分析画面を止めない: alert／confirm／モーダル／画面を覆う表示は使わない。既存の警告と同じ枠に出し、× で閉じる（その日は出さない）。
//      CSV が無い・壊れている・0件なら何も出さない。どこで失敗しても例外を外へ出さない。
// 元の一覧は束 t_data_gap_notice（開いたときに表と一緒に読む）。

function dgHm(v){
  const s = String(v == null ? "" : v).trim();
  return /^\d{2}:\d{2}/.test(s) ? s.slice(0, 5) : "";
}

function dgGapText(r){
  const kept = dgHm(r.kept_last_time), usual = dgHm(r.usual_last_time);
  let t = kept ? (kept + " より後") : "閉店前の時間帯";
  if(usual) t += "（いつもは " + usual + " ごろまで会計があります）";
  return t;
}

function dgSig(rows){
  const s = rows.map(r => normCode(r.store_code) + "@" + String(r.date_key).trim()).sort().join(",");
  let h = 5381;
  for(let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return rows.length + "-" + h.toString(36);
}

function dgClosedKey(sig){
  const d = new Date();
  return "abcDataGapClosed:" + d.getFullYear() + "-" + (d.getMonth()+1) + "-" + d.getDate() + ":" + sig;
}

function dgHideNote(){
  try{ const el = document.getElementById("dataGapNote"); if(el){ el.style.display = "none"; el.replaceChildren(); } }catch(_){}
}

function renderDataGapNote(ctx){
  try{
    const el = document.getElementById("dataGapNote");
    if(!el) return;
    const list = state.dataGap || [];
    if(!list.length){ dgHideNote(); return; }
    const f = (document.getElementById("dateFrom").value||"").replace(/-/g,"");
    const t = (document.getElementById("dateTo").value||"").replace(/-/g,"");
    const stores = scopeStores((ctx && ctx.scope) || "ALL");
    const hit = list.filter(r=>{
      const d = String((r && r.date_key) || "").trim();
      if(!/^\d{8}$/.test(d)) return false;
      if(f && d < f) return false;
      if(t && d > t) return false;
      return stores.has(normCode(r.store_code));
    }).sort((a,b)=>{ const x=String(a.date_key).trim(), y=String(b.date_key).trim(); return x<y?-1:x>y?1:normCode(a.store_code).localeCompare(normCode(b.store_code)); });
    const sig = dgSig(hit);
    let closed = false;
    try{ closed = window.localStorage.getItem(dgClosedKey(sig)) === "1"; }catch(_){ closed = false; }
    if(!hit.length || closed){ dgHideNote(); return; }
    const fd = (d)=> d.slice(0,4)+"/"+d.slice(4,6)+"/"+d.slice(6,8);
    const nStore = new Set(hit.map(r=>normCode(r.store_code))).size;
    const nDay = new Set(hit.map(r=>String(r.date_key).trim())).size;
    el.replaceChildren();
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.title = "閉じる（今日は表示しません）";
    close.style.cssText = "float:right;border:none;background:transparent;cursor:pointer;font-size:1rem;line-height:1;color:#ffd98a;padding:0 2px;";
    close.onclick = function(){ try{ window.localStorage.setItem(dgClosedKey(sig), "1"); }catch(_){} dgHideNote(); return false; };
    el.appendChild(close);
    el.appendChild(h("div", null,
      "⚠️ ", bold("届いたデータが一部欠けている日があります（" + nStore + "店・" + nDay + "日）"), h("br"),
      "閉店前の時間帯の売上が入っていません。配信元に出し直しを依頼中です。届きしだい自動で直ります。"));
    const toggle = document.createElement("a");
    toggle.href = "#";
    toggle.textContent = "一覧を見る";
    toggle.style.cssText = "color:#ffd98a;text-decoration:underline;";
    // 左の枠は幅がせまい。時間帯の列は折り返す（横にスクロールしないと読めない、を避ける）
    const box = h("div", { class:"note-list", style:"display:none" },
      noteTable([{ label:"店" }, { label:"販売日" }, { label:"欠けている時間帯", cls:"wrap" }],
        hit.slice(0, 300).map(r=>{
          const st = state.stores[normCode(r.store_code)];
          return [st ? st.name : ("店舗" + r.store_code), fd(String(r.date_key).trim()), dgGapText(r)];
        })));
    toggle.onclick = function(ev){
      try{
        if(ev && ev.preventDefault) ev.preventDefault();
        const open = box.style.display === "none";
        box.style.display = open ? "block" : "none";
        toggle.textContent = open ? "一覧を閉じる" : "一覧を見る";
        if(open) stickySync();
      }catch(_){}
      return false;
    };
    el.appendChild(toggle);
    el.appendChild(box);
    el.style.display = "block";
  }catch(e){ /* 表示の補助なので、失敗しても画面は止めない */ }
}
// DATA_GAP_NOTICE_V1 END

// WASTE_NO_POS_V1 BEGIN — 売上のデータが届いていない店×日の廃棄を、合計と率に入れていないことを知らせる（2026-10-14 PO・Dev 12:38）
//   PO:「元のデータが来ていない日は廃棄が合計に計上されないようにしてほしい」。外すのは配信のビュー（export_reports.py の v_daily_waste_item）。
//   値が黙って変わらないように、外した店×日を waste_excluded_latest.csv（配信の Stage0 が毎日作る）で受け取り、ここに出す。
//   列: store_code, date_key(計上日), sale_date(販売日＝この画面の日付。廃棄は販売日へ1日戻して並べている), waste_amount, waste_qty, items
//   データが後から届くと一覧から消え、廃棄は合計に戻る＝このお知らせも自動で消える。
//   出す条件は、廃棄の手動補正のお知らせと同じ:「選択中の期間に販売日が入っている」かつ「選択中の集計範囲の店である」（scopeStores）。
//   🔴 分析画面を止めない: alert／confirm／モーダル／画面を覆う表示は使わない。既存の警告と同じ枠に出し、× で閉じる（その日・同じ中身は出さない）。
//      CSV が無い・壊れている・0件なら何も出さない。どこで失敗しても例外を外へ出さない。
// 元の一覧は束 t_waste_excluded（開いたときに表と一緒に読む）。

function wxClosedKey(sig){
  const d = new Date();
  return "abcWasteExclClosed:" + d.getFullYear() + "-" + (d.getMonth()+1) + "-" + d.getDate() + ":" + sig;
}

function wxHideNote(){
  try{ const el = document.getElementById("wasteExclNote"); if(el){ el.style.display = "none"; el.replaceChildren(); } }catch(_){}
}

// WASTE_ITEM_ALL_V1: 一覧（waste_excluded_latest.csv）は 店×日 の全部門の額で、部門を持たない。
//   部門・中分類などで絞っているときは、絞った額ではないことを示す（時間帯分析と同じ書き方）。
function wxAllDeptNote(ctx){
  try{ const f = (ctx && ctx.flt) || null; return hierPathOf(f).some(Boolean) || !!msSets(f); }catch(_){ return false; }
}

function renderWasteExclNote(ctx){
  try{
    const el = document.getElementById("wasteExclNote");
    if(!el) return;
    const list = state.wasteEx || [];
    if(!list.length){ wxHideNote(); return; }
    const f = (document.getElementById("dateFrom").value||"").replace(/-/g,"");
    const t = (document.getElementById("dateTo").value||"").replace(/-/g,"");
    const stores = scopeStores((ctx && ctx.scope) || "ALL");
    const hit = list.filter(r=>{
      const d = String((r && r.sale_date) || "").trim();
      if(!/^\d{8}$/.test(d)) return false;
      if(f && d < f) return false;
      if(t && d > t) return false;
      return stores.has(normCode(r.store_code));
    }).sort((a,b)=>{ const x=String(a.sale_date).trim(), y=String(b.sale_date).trim(); return x<y?-1:x>y?1:normCode(a.store_code).localeCompare(normCode(b.store_code)); });
    const sig = dgSig(hit);
    let closed = false;
    try{ closed = window.localStorage.getItem(wxClosedKey(sig)) === "1"; }catch(_){ closed = false; }
    if(!hit.length || closed){ wxHideNote(); return; }
    const fd = (d)=> d.slice(0,4)+"/"+d.slice(4,6)+"/"+d.slice(6,8);
    const amt = hit.reduce((s,r)=> s + (Number(r.waste_amount) || 0), 0);
    el.replaceChildren();
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.title = "閉じる（今日は表示しません）";
    close.style.cssText = "float:right;border:none;background:transparent;cursor:pointer;font-size:1rem;line-height:1;color:#8fd8ff;padding:0 2px;";
    close.onclick = function(){ try{ window.localStorage.setItem(wxClosedKey(sig), "1"); }catch(_){} wxHideNote(); return false; };
    el.appendChild(close);
    el.appendChild(h("div", null,
      "ℹ️ ", bold("売上のデータが届いていない日の廃棄は、廃棄・ロスの合計と率に入れていません（" + hit.length + "店×日・廃棄 " + fmtJPY(amt) + "円" + (wxAllDeptNote(ctx) ? "・全部門の額" : "") + "）"), h("br"),
      "データが届くと、次の朝に自動で合計へ戻ります。"));
    const toggle = document.createElement("a");
    toggle.href = "#";
    toggle.textContent = "一覧を見る";
    toggle.style.cssText = "color:#8fd8ff;text-decoration:underline;";
    const rows = hit.slice(0, 300).map(r=>{
      const st = state.stores[normCode(r.store_code)];
      return [st ? st.name : ("店舗" + r.store_code), fd(String(r.sale_date).trim()), fmtJPY(Number(r.waste_amount) || 0) + "円"];
    });
    if(hit.length > 300) rows.push(["ほか " + (hit.length - 300) + " 件", "", ""]);
    const box = h("div", { class:"note-list wx", style:"display:none" },
      noteTable([{ label:"店" }, { label:"販売日" }, { label:"廃棄額", cls:"n" }], rows, "b"));
    toggle.onclick = function(ev){
      try{
        if(ev && ev.preventDefault) ev.preventDefault();
        const open = box.style.display === "none";
        box.style.display = open ? "block" : "none";
        toggle.textContent = open ? "一覧を閉じる" : "一覧を見る";
        if(open) stickySync();
      }catch(_){}
      return false;
    };
    el.appendChild(toggle);
    el.appendChild(box);
    el.style.display = "block";
  }catch(e){ /* 表示の補助なので、失敗しても画面は止めない */ }
}
// WASTE_NO_POS_V1 END

// 旧形式データ（商品名を持たない月）の警告＝受入条件E-④。
//   改修前に生成されたCSVには商品名が無いため、同一コードで別商品でも1行に合算されたまま。
//   「名前が古い」だけでなく**数値が混ざっている**ので、無表示だと正しく見えてしまう。
function renderLegacyNote(ctx){
  const el = document.getElementById("legacyNote");
  if(!el) return;
  const yms = (ctx && ctx.legacyYm) || [];
  if(!yms.length){ el.style.display="none"; el.textContent=""; return; }
  const f = (ym)=> ym.slice(0,4)+"年"+String(Number(ym.slice(4,6)))+"月";
  const range = yms.length===1 ? f(yms[0]) : (f(yms[0])+"〜"+f(yms[yms.length-1]));
  el.replaceChildren(
    "⚠️ ", bold(range+" は旧集計のデータです"), "（商品名の付け直しが未反映の月）。", h("br"),
    "この期間は商品名が古いだけでなく、", bold("同じ商品コードを使う別商品の売上・廃棄が1行に合算されたまま"), "です。",
    "順次新しい集計へ更新されます。", h("br"),
    h("span", { style:"opacity:.85", text:"※同じ店で商品コードが別商品に付け替えられた場合、旧商品の実績も新しい商品名に含まれます（改名と区別できないため）。" }));
  el.style.display="block";
}

// ===== ABC区分の付与＋並び（通常／クラス別） =====
// 標準ABC：売上降順で累積構成比。先頭品は常にA（累積「直前まで」で判定）。売上0＝D。
function computeAbcGlobal(rows, abcA, abcB){
  // ABC_CLS_RULES_V1: 判定から外す分類（no_rank）は累積の構成比に入れず、最後に売上順で並べる
  const nrRows = rows.filter(g=>g.noRank).sort((a,b)=>b.sales-a.sales);
  rows = rows.filter(g=>!g.noRank);
  const sold = rows.filter(g=>g.sales>0).sort((a,b)=>b.sales-a.sales);
  const dead = rows.filter(g=>g.sales<=0);
  const tot = sold.reduce((s,g)=>s+g.sales,0);
  let cum=0;
  for(const g of sold){ const before = tot>0?cum/tot:0; cum+=g.sales; g.abc = before<abcA?"A":before<abcB?"B":"C"; }
  for(const g of dead){ g.abc="D"; }
  for(const g of nrRows){ g.abc="—"; }
  return [...sold, ...dead, ...nrRows];
}
// 商品の所属クラス（クラス別ABCのグループキー）。商品マスタ(正規化)から path を作る。
// ABC_LEVELS_V1: 最深の分類段でまとめる（体系に依存しない）。
//   旧: 商品マスタの class_code / class_name（**旧分類**）を直接読んでいたため、
//       新体系でも旧クラスでまとまっていた。
function itemClassOf(g){
  const d = hierDepth();
  const codes = hierPathOfGroup(g);
  if(codes && codes[0]) return groupKeyOf(g, HIER.levels[d-1].key, d);
  // パスが無い（マスタに無い商品など）は従来どおりの見え方に落とす
  const it = state.itemsCanon[g.key]||state.items[g.key];
  const dd = it?normCode(it.department_code):(g.dept||"");
  const c = it?normCode(it.category_code):"";
  const cl = it?normCode(it.class_code):"";
  return { code: dd+"|"+c+"|"+cl,
           name: it ? (it.class_name||("クラス"+cl)) : "（クラス不明）" };
}
// 行リストを合計（合計行／クラス小計で共用）
function aggRows(list){
  const T={ sales:0,qty:0,disc:0,dqty:0,waste:0,wqty:0, wd:[0,0,0,0,0,0,0], wdSales:[0,0,0,0,0,0,0], wdDisc:[0,0,0,0,0,0,0], wdWaste:[0,0,0,0,0,0,0] };
  for(const g of list){ T.sales+=g.sales; T.qty+=g.qty; T.disc+=g.disc; T.dqty+=(g.dqty||0); T.waste+=g.waste; T.wqty+=g.wqty;
    for(let i=0;i<7;i++){ if(g.wd)T.wd[i]+=g.wd[i]; if(g.wdSales)T.wdSales[i]+=g.wdSales[i]; if(g.wdDisc)T.wdDisc[i]+=g.wdDisc[i]; if(g.wdWaste)T.wdWaste[i]+=g.wdWaste[i]; } }
  T.loss=T.disc+T.waste; T.lossRate=T.sales>0?T.loss/T.sales:0; T.discRate=T.sales>0?T.disc/T.sales:0; T.wasteRate=T.sales>0?T.waste/T.sales:0;
  return T;
}
// ABC_LEVELS_V1: グループは**1つ上の段**でまとめる。
//   旧体系では 商品→クラス別 / クラス→カテゴリ別 ＝従来とまったく同じ。
//   新体系では 商品→クラス別 / クラス→小分類別 / 小分類→中分類別。
// ABC_GROUPBY_V1: まとめる段の候補（浅い順）。
//   規則 = 「絞り込みで固定した段より深く、見るレベル自身より浅い段」。
//   絞り込み済みの段でまとめても1グループにしかならないので出さない
//   （updateLevelOptions と同じ考え方）。
function groupCandidates(level){
  const fd = filterDepth();
  const d  = (level==="item") ? HIER.levels.length+1 : hierLevelIndex(level);
  const out = [];
  for(let i=fd+1; i<d; i++){
    const lv = HIER.levels[i-1];
    if(lv) out.push({ depth:i, key:lv.key, label:lv.label });
  }
  return out;
}
// ABC_GROUPBY_V2: 既定の決め方は**ここ1か所**に置く。
//   V1 では groupSpec と updateAbcToggleLabel が独立に同じ規則を書いており、
//   片方だけ直すとずれる形だった（B-5/B-6 と同じ型）。
//   規則: 前に選んだ段が候補に残っていればそれを使う。無ければ**候補の最後＝1つ上の段**。
//         これで改修前と同じ見え方になる（A1/A6/A10）。
function abcGroupDepthFor(cands){
  if(!cands || !cands.length) return null;
  const cur = parseInt(state.abcGroupDepth, 10);
  return cands.some(c=>c.depth===cur) ? cur : cands[cands.length-1].depth;
}
// ABC_GROUPBY_V1: まとめる段は**選択値から**決める。
function groupSpec(level){
  const cands = groupCandidates(level);
  const d = abcGroupDepthFor(cands);
  if(!d) return null;
  const lv = HIER.levels[d-1];
  if(!lv) return null;
  return { by:lv.key, byDepth:d, label:lv.label+"別" };
}
function groupKeyOf(g, by, byDepth){
  // パスの先頭 byDepth 段でまとめる。名称は階層エンジンから引く（体系に依存しない）。
  const d = byDepth || hierLevelIndex(by) || 1;
  const codes = hierPathOfGroup(g);
  const code = hierPathKey(codes, d);
  const lv = HIER.levels[d-1];
  const nm = hierNameAt(codes, d);
  return { code, name: nm || ("（"+((lv&&lv.label)||"分類")+"不明）") };
}
// モードに応じて ABC を付与し、state.result.rows（＋グループ別は grouped）を更新
function applyAbc(){
  const r=state.result; if(!r) return;
  const abcA=(parseFloat(document.getElementById("abcA").value)||80)/100;
  const abcB=(parseFloat(document.getElementById("abcB").value)||95)/100;
  const rows=r.rows;
  const spec = (state.abcMode==="byclass") ? groupSpec(r.level) : null;   // 商品→クラス別／クラス・カテゴリ→部門別
  if(spec){
    const by=spec.by;
    const groups=new Map();
    for(const g of rows){ const c=groupKeyOf(g, by, spec.byDepth); if(!groups.has(c.code)) groups.set(c.code,{code:c.code,name:c.name,by:by,byDepth:spec.byDepth,rows:[]}); groups.get(c.code).rows.push(g); }
    const arr=[...groups.values()];
    for(const grp of arr){
      grp.rows=computeAbcGlobal(grp.rows, abcA, abcB); grp.agg=aggRows(grp.rows); grp.totalSales=grp.agg.sales;
      // オーバーレイ用に集計へグループの素性を付与（名称＋閾値解決用の dept/cat/cls）
      // ABC_GROUPBY_V1(S4): 素性は**パスで持つ**。
      //   旧は dept/cat/cls へ詰め直していたため、新体系（by="cls4"/"cls5"）では
      //   必ず else に落ち、dept に "10|11|1|90" のような連結値が入っていた。
      //   その結果**グループ小計行の閾値が段でずれて解決**されていた。
      grp.path = grp.code ? grp.code.split("|") : [];
      grp.agg.key="__grp__"+grp.code; grp.agg.name=grp.name; grp.agg.path=grp.path;
    }
    arr.sort((a,b)=>b.totalSales-a.totalSales);   // 売上の大きいグループから
    r.grouped=arr; r.groupBy=by; r.groupLabel=spec.label;
    r.groupByDepth=spec.byDepth;   // ABC_GROUPBY_V2: 描いた段。操作部との食い違い検知に使う
    r.groupUnitLabel=(HIER.levels[spec.byDepth-1]||{}).label||"件";   // S5: 表題の単位
    r.rows=arr.flatMap(grp=>grp.rows);            // data-ri 用のフラット順
  } else {
    r.rows=computeAbcGlobal(rows, abcA, abcB);
    r.grouped=null; r.groupBy=null; r.groupLabel=null; r.groupUnitLabel=null;
    r.groupByDepth=null;
  }
}

// ===== 閾値：通常は「自分の設定」を編集（このPCに保持）。管理者デフォルトは🔧ボタンからのみ設定でき、自分が未設定の箇所を補う既定として効く。 =====
function loadThr(){ try{ return JSON.parse(localStorage.getItem("itemabc_thr")||"{}"); }catch(e){ return {}; } }
function saveThr(){ try{ localStorage.setItem("itemabc_thr", JSON.stringify(state.thr||{})); }catch(e){} }
function loadThrAdmin(){ try{ return JSON.parse(localStorage.getItem("itemabc_thr_admin")||"{}"); }catch(e){ return {}; } }
function saveThrAdmin(){ try{ localStorage.setItem("itemabc_thr_admin", JSON.stringify(state.thrAdmin||{})); }catch(e){} }
function defThr(){ return {
  lb:parseFloat(document.getElementById("thrBlue").value), ly:parseFloat(document.getElementById("thrYellow").value), lr:parseFloat(document.getElementById("thrRed").value),
  wb:parseFloat(document.getElementById("wThrBlue").value), wy:parseFloat(document.getElementById("wThrYellow").value), wr:parseFloat(document.getElementById("wThrRed").value) }; }
// 編集対象ストア（管理者設定中＝管理ストア／通常＝自分のストア）
function activeThrStore(){ return state.adminEditing ? state.thrAdmin : state.thr; }
function persistActiveThr(){ if(state.adminEditing) saveThrAdmin(); else saveThr(); }
function thrKeysFor(g, level){
  let codes, depth;
  // ABC_GROUPBY_V1(S4): 段を数値でも受け取る（グループ小計行はまとめた段で解決する）。
  if(typeof level === "number"){
    codes=hierPathOfGroup(g); depth=level;
  }else if(level==="item"){
    const it=state.itemsCanon[g.key]||state.items[g.key]; if(!it) return [];
    codes=hierCodesOfMaster(it); depth=hierDepth();
  }else{
    codes=hierPathOfGroup(g); depth=hierDepthOfLevel(level);
  }
  const keys=[];
  for(let d=depth; d>=1; d--) keys.push(HIER.levels[d-1].key+":"+hierPathKey(codes,d));   // 深い順＝細かい設定が優先
  return keys;
}
// グループの閾値：自分の設定(class▸cat▸dept) ▸ 管理者デフォルト(class▸cat▸dept) ▸ 入力欄(基準) の順。
// 管理者設定中は管理ストアのみで解決（編集対象を明確化）。
function thrValues(g, level){
  const base=defThr(); const keys=thrKeysFor(g, level);
  const dc=groupDeptCat(g, level); const bi=builtinThr(dc.dept, dc.cat);   // 部門/カテゴリ別 組込み既定
  // 解決順：自分の設定 ▸ 管理者デフォルト ▸ 組込み部門別デフォルト ▸ 全体既定(入力欄)
  if(state.adminEditing){ for(const k of keys){ if(state.thrAdmin[k]) return Object.assign({},base,bi,state.thrAdmin[k]); } return Object.assign({},base,bi); }
  for(const k of keys){ if(state.thr[k]) return Object.assign({},base,bi,state.thr[k]); }
  for(const k of keys){ if(state.thrAdmin[k]) return Object.assign({},base,bi,state.thrAdmin[k]); }
  return Object.assign({},base,bi);
}
// 入力欄へ閾値セットを反映
function thrInputsSet(v){ const s=(id,val)=>{ const e=document.getElementById(id); if(e&&val!=null&&!isNaN(val)) e.value=val; };
  s("thrBlue",v.lb);s("thrYellow",v.ly);s("thrRed",v.lr);s("wThrBlue",v.wb);s("wThrYellow",v.wy);s("wThrRed",v.wr); }
// 入力欄(基準値__base__)を復元：管理者設定中＝管理base／通常＝管理base→自分base の順で上書き（自分base優先）
function syncThrInputs(){
  let base;
  if(state.adminEditing) base = Object.assign({}, THR_BUILTIN, state.thrAdmin.__base__||{});
  else base = Object.assign({}, THR_BUILTIN, state.thrAdmin.__base__||{}, state.thr.__base__||{});
  thrInputsSet(base);
}
// 編集状態に応じてUIを更新（管理者設定中＝バナー表示・🔧ボタン非表示・編集中ラベル）
function applyThrModeUI(){
  document.getElementById("adminBanner").style.display = state.adminEditing ? "" : "none";
  document.getElementById("thrAdminBtn").style.display = state.adminEditing ? "none" : "";
  const lbl=document.getElementById("thrEditLabel"); if(lbl){ lbl.textContent = state.adminEditing ? "管理者デフォルトを編集中" : "自分の設定を編集中"; lbl.style.color = state.adminEditing ? "#9a3412" : "var(--brand)"; }
}
function enterAdminEdit(){
  if(!confirm("【管理者専用】ここは管理者がデフォルト値を設定するメニューです。\nここで保存した値が、このPCの『管理者デフォルト』になり、各ユーザーが個別設定していない箇所の既定として適用されます。\n\n一般の方は通常『自分の設定』をご利用ください。\n続けますか？")) return;
  state.adminEditing=true; applyThrModeUI(); syncThrInputs(); renderThrList(); if(state.result) renderResult();
  setStatus("管理者デフォルト編集モード：基準値・部門/中分類/小分類/クラス別の既定を保存できます。「編集を終了」で戻ります。");
}
function exitAdminEdit(){
  state.adminEditing=false; applyThrModeUI(); syncThrInputs(); renderThrList(); if(state.result) renderResult();
  setStatus("管理者デフォルト編集を終了しました。");
}
function rateClass(rate, metric, v){
  v = v || defThr();
  let b,y,r;
  if(metric==="waste"){ b=v.wb/100; y=v.wy/100; r=v.wr/100; } else { b=v.lb/100; y=v.ly/100; r=v.lr/100; }
  if(!isFinite(rate)) return "";
  if(rate>=r) return "hlRed";
  if(rate>=y) return "hlYellow";
  if(rate < (b || 1e-9)) return "hlBlue"; // 廃棄は b=0 → rate=0 のみ青
  return "";
}
function currentTargetKey(){
  const p=hierVals();   // ABC_CLS_MULTI_V1
  for(let d=HIER.levels.length; d>=1; d--){
    if(!p[d-1]) continue;
    const lv=HIER.levels[d-1];
    return { key:lv.key+":"+hierPathKey(p,d), label:lv.label+"："+(hierNameRaw(p,d)||p[d-1]) };
  }
  return null;
}
function thrKeyLabel(k){
  const i=k.indexOf(":"); if(i<0) return k;
  const li=hierLevelIndex(k.slice(0,i)); if(!li) return k;
  const path=k.slice(i+1);
  return HIER.levels[li-1].label+":"+(hierNameRaw(path.split("|"), li)||path);
}
function renderThrList(){
  const el=document.getElementById("thrList"); if(!el) return;
  const store=activeThrStore();
  const storeLbl = state.adminEditing ? "管理者デフォルト（編集中）" : "自分の設定";
  const base=store.__base__;
  const baseTxt = base ? `ロス ${base.lb}/${base.ly}/${base.lr}・廃棄 ${base.wb}/${base.wy}/${base.wr}` : "組込既定 5/15/20・0/1/2";
  const out=[];
  out.push(h("div", { style:"margin-bottom:.25rem;color:var(--muted)" }, "編集対象: ", h("b", { style:"color:var(--brand)", text:storeLbl }), "　全体の既定: "+baseTxt));
  out.push(h("div", { style:"margin-bottom:.25rem;color:#166534;font-size:.78rem" }, "※色分けは", bold("部門/カテゴリ別の組込み既定"), "（農産 0/2/5・畜産/水産 生鮮 3/8/13・塩干/加工肉/日配/グロッサリー 0/3/8・惣菜 5/15/20 ほか）を自動適用。個別に上書き保存も可能です。"));
  out.push(h("div", { style:"margin-bottom:.25rem;color:#991b1b;font-size:.78rem" }, "🚨 全部門共通：ロス率/値引率が", bold("30%超"), "の行は「販促方法要検討」として緊急ハイライトします。"));
  // 通常時は管理者デフォルトが「不足分の既定」として効くことを明示
  if(!state.adminEditing){ const an=Object.keys(state.thrAdmin||{}).length; if(an) out.push(h("div", { style:"margin-bottom:.25rem;color:#9a3412;font-size:.78rem", text:`※未設定の箇所には管理者デフォルト（${an}件設定済）が適用されます` })); }
  const keys=Object.keys(store).filter(k=>k!=="__base__");
  if(!keys.length) out.push(h("span", { style:"color:var(--muted)", text:"部門/中分類/小分類/クラス別の個別保存はありません" }));
  else {
    out.push("個別保存: ");
    keys.forEach((k,i)=>{
      const v=store[k];
      const del=h("a", { href:"#", class:"thr-del", style:"color:#dc2626;margin-left:.3rem;text-decoration:none", title:"この保存を消す", text:"×" });
      del.addEventListener("click",(e)=>{ e.preventDefault(); const s=activeThrStore(); delete s[k]; persistActiveThr(); renderThrList(); if(state.result) renderResult(); });
      if(i) out.push(" ");
      out.push(h("span", { style:"background:#eff6ff;border:1px solid #dbeafe;border-radius:6px;padding:.05rem .4rem;margin:.1rem;display:inline-block" },
        `${thrKeyLabel(k)}（ロス${v.lb}/${v.ly}/${v.lr}・廃棄${v.wb}/${v.wy}/${v.wr}）`, del));
    });
  }
  el.replaceChildren(...out);
}
function bindThrSave(){
  document.getElementById("thrAdminBtn").addEventListener("click", enterAdminEdit);
  document.getElementById("thrAdminExit").addEventListener("click", exitAdminEdit);
  const btn=document.getElementById("thrSaveBtn"); if(btn) btn.addEventListener("click",()=>{
    const store=activeThrStore();
    const t=currentTargetKey();
    const key = t ? t.key : "__base__";
    const label = t ? t.label : "全体の既定";
    store[key]=defThr(); persistActiveThr(); renderThrList(); if(state.result) renderResult();
    const who = state.adminEditing ? "管理者デフォルト" : "自分の設定";
    setStatus(`閾値を「${label}」に保存しました（${who}・このPCに保持）。`);
  });
  const clr=document.getElementById("thrClearBtn"); if(clr) clr.addEventListener("click",()=>{
    if(state.adminEditing){ if(!confirm("管理者デフォルトの保存（基準値＋個別）をすべて消去します。よろしいですか？")) return; state.thrAdmin={}; saveThrAdmin(); }
    else { if(!confirm("自分の保存（基準値＋個別）をすべて消去します。管理者デフォルトは消えません。よろしいですか？")) return; state.thr={}; saveThr(); }
    syncThrInputs(); renderThrList(); if(state.result) renderResult();
  });
  applyThrModeUI(); syncThrInputs(); renderThrList();
}
function hlStyle(cls){ return cls==="hlBlue"?"background:var(--hl-blue)":cls==="hlYellow"?"background:var(--hl-yellow)":cls==="hlRed"?"background:var(--hl-red)":""; }

function valByAgg(sum){ return state.agg==="avg" ? sum/state.result.days : sum; }

function renderResult(){
  const r = state.result;
  document.getElementById("rankCard").style.display="";
  document.getElementById("emptyState").style.display="none";   // 空状態パネルを隠して本体を復帰
  _setResultBodyVisible(true);
  const aggL = state.agg==="avg" ? "1日平均" : "期間合計";
  // ABC_GROUPBY_V1(S5): 単位は段名から。旧は dept/cat 決め打ちで、新体系では常に「クラス」と出ていた。
  const modeNote = r.grouped ? `・${r.groupLabel}ABC ${r.grouped.length}${r.groupUnitLabel||"件"}` : "";
  document.getElementById("rankTitle").textContent = `📋 ${levelLabel(r.level)}別 一覧（${aggL}・${r.rows.length}件${modeNote}）`;

  // 合計バナー（結果ヘッダに大きく表示）
  const T=r.total;
  const lossHl = rateClass(T.lossRate,"loss",defThr());
  const tile=(lbl,val,cls,big)=> h("div", { class:"tb-tile"+(big?" tb-big":"")+" "+(cls||"") }, h("div", { class:"tb-lbl", text:lbl }), h("div", { class:"tb-val" }, val));
  const tb=document.getElementById("totalBanner"); tb.style.display="";
  tb.replaceChildren(
    h("div", { class:"tb-head" }, `📌 ${rangeLabel(r.ctx)}・合計 `, h("span", { class:"tb-sub", text:`対象 ${r.days}日・${aggL}` })),
    h("div", { class:"tb-grid" },
      tile("売上", "¥"+fmtJPY(valByAgg(T.sales)), ""),
      tile("販売数", fmtQ(valByAgg(T.qty)), ""),
      tile("ロス率", fmtPct(T.lossRate), lossHl, true),
      tile("値引率", fmtPct(T.discRate), ""),
      tile("廃棄率", fmtPct(T.wasteRate), ""),
      tile("ロス額", ["¥"+fmtJPY(valByAgg(T.loss)), h("span", { class:"tb-bd", text:`値引 ${fmtJPY(valByAgg(T.disc))}／廃棄 ${fmtJPY(valByAgg(T.waste))}` })], "")));

  // テーブル：順位｜区分｜名称｜月〜日(数量)｜合計数量｜売上金額｜ロス率｜値引率｜廃棄率
  //   名称の列（左から3つ目）は、横に送っても左に残る（app.css の #tbl .big）。見出しの行は枠の上に残る。
  const valL = state.agg==="avg" ? "1日平均" : "合計";
  document.querySelector("#tbl thead").replaceChildren(h("tr", null,
    h("th", { text:"順位" }), h("th", { text:"区分" }), h("th", { class:"big", text:`${levelLabel(r.level)}名` }),
    WD_ORDER.map(idx=> h("th", { class:"num wd", text:WD_LABEL[idx] })),
    h("th", { class:"num", text:`合計数量(${valL})` }), h("th", { class:"num", text:`売上金額(${valL})` }),
    h("th", { class:"rate", text:"ロス率" }), h("th", { class:"rate", text:"値引率" }), h("th", { class:"rate", text:"廃棄率" })));
  const hasDQ = !!(r.ctx && r.ctx.hasDiscQty); // 値引数量が取れるのは商品レベルのみ（loss_uiに列なし）
  const wdCount = (r.ctx && r.ctx.wdCount) || [1,1,1,1,1,1,1];
  const wdVal = (g,idx)=>{ const v=g.wd?g.wd[idx]:0; return state.agg==="avg" ? (wdCount[idx]>0?v/wdCount[idx]:0) : v; }; // 平均=その曜日の平均
  const td = (cls, style, ...kids)=>{ const e=h("td", cls ? { class:cls } : null, ...kids); if(style) e.style.cssText=style; return e; };
  const emgBadge = ()=> h("span", { class:"emg-badge", text:"🚨販促方法要検討" });
  const rowEl = (g, rank, isTotal, ri)=>{
    const nr = !isTotal && !!g.noRank;   // ABC_CLS_RULES_V1: 判定外＝順位・区分・色なし
    const rk = isTotal ? "" : (nr ? h("span", { class:"nr-tag", text:"対象外" }) : String(rank));
    const abc = (isTotal||nr) ? "" : h("span", { class:"abc-"+g.abc, text:g.abc });
    // 緊急対策：ロス率 or 値引率 が30%超（全部門共通）→ 濃い赤＋「販促方法要検討」バッジ
    const emg = !isTotal && !nr && ((isFinite(g.lossRate)&&g.lossRate>EMERGENCY_RATE) || (isFinite(g.discRate)&&g.discRate>EMERGENCY_RATE));
    const nm = isTotal ? "合計" : [h("span", { class:"nm-txt", text:g.name||"", dataset:(r.level==="item" && g.key) ? { code:String(g.key) } : null }), emg ? emgBadge() : null];
    // 行の地色＝ロス率の判定（順位〜ロス率まで）。値引率はロス系閾値、廃棄率は廃棄専用閾値で個別着色。
    // 閾値は部門/カテゴリ/クラス別の保存があればそれを使用（無ければ全体の既定）。
    const v = isTotal ? defThr() : thrValues(g, r.level);
    const rowBg = (isTotal||nr) ? "" : ( emg ? "background:#fca5a5;" : (hlStyle(rateClass(g.lossRate,"loss",v)) ? hlStyle(rateClass(g.lossRate,"loss",v))+";" : "") );
    const rcell=(rate,amt,qty,show,metric)=>{
      const qs = show ? fmtQ(valByAgg(qty)) : "—";
      const emgCell = (metric==="loss" && isFinite(rate) && rate>EMERGENCY_RATE);  // ロス率/値引率30%超＝緊急
      const bg = nr ? "" : (emgCell ? "background:#fca5a5;" : hlStyle(rateClass(rate,metric,v)));
      return td("rate", bg, fmtPct(rate), h("span", { class:"sub", text:`${fmtJPY(valByAgg(amt))}円・${qs}` }));
    };
    return h("tr", isTotal ? { class:"total-row", dataset:{ total:"1" } } : { dataset:{ ri:String(ri!=null?ri:rank-1) } },
      td(null, rowBg, rk), td(null, rowBg, abc), td("big", rowBg, nm),
      WD_ORDER.map(idx=> td("num wd", rowBg, fmtQ(wdVal(g,idx)))),
      td("num", rowBg, fmtQ(valByAgg(g.qty))),
      td("num", rowBg, fmtJPY(valByAgg(g.sales))),
      rcell(g.lossRate, g.loss, (g.dqty||0)+(g.wqty||0), hasDQ, "loss"),
      rcell(g.discRate, g.disc, g.dqty||0, hasDQ, "loss"),
      rcell(g.wasteRate, g.waste, g.wqty, true, "waste"));
  };
  // グループ小計行（列に揃えた小見出し＝そのグループ＝クラス/部門 の合計を併記・閾値色付き）
  // ABC_LEVELS_V1: 小計行の単位も段の名前から。
  const grpUnit = r.level==="item" ? "商品"
    : ((HIER.levels[hierLevelIndex(r.level)-1]||{}).label || "件");
  const clsHeadEl = (grp, gi)=>{
    // ABC_GROUPBY_V1(S4): 段を**数値で**渡す。旧は4段パスの先頭3つを dept/cat/cls へ
    //   詰め直しており、まとめる段と閾値の段がずれていた。
    const v=thrValues({ path:grp.path||[] }, grp.byDepth); const Tg=grp.agg;
    const gnr = !!(state.clsRules && HIER.isNew && grp.path && grp.path[1] && state.clsRules.noRank.has(grp.path[0]+"|"+grp.path[1]));   // ABC_CLS_RULES_V1
    const gemg = !gnr && (isFinite(Tg.lossRate)&&Tg.lossRate>EMERGENCY_RATE)||(isFinite(Tg.discRate)&&Tg.discRate>EMERGENCY_RATE);
    const rc=(rate,amt,metric)=>{ const emgCell=(metric==="loss"&&isFinite(rate)&&rate>EMERGENCY_RATE); const bg=gnr?"":(emgCell?"background:#fca5a5;":hlStyle(rateClass(rate,metric,v))); return td("rate", bg, fmtPct(rate), h("span", { class:"sub", text:`${fmtJPY(valByAgg(amt))}円` })); };
    return h("tr", { class:"cls-head", dataset:{ grp:String(gi) } },
      td("ch-rk", "", "▣"), td(null, ""),
      td("big", "", h("span", { class:"nm-txt", text:grp.name }), h("span", { class:"ch-sub", text:`${grp.rows.length}${grpUnit}` }), gemg ? emgBadge() : null),
      WD_ORDER.map(idx=> td("num wd", "", fmtQ(wdVal(Tg,idx)))),
      td("num", "", fmtQ(valByAgg(Tg.qty))),
      td("num", "", fmtJPY(valByAgg(Tg.sales))),
      rc(Tg.lossRate,Tg.loss,"loss"), rc(Tg.discRate,Tg.disc,"loss"), rc(Tg.wasteRate,Tg.waste,"waste"));
  };
  const capRow = (t)=> h("tr", null, h("td", { colspan:"15", style:"text-align:center;color:#991b1b", text:t }));
  const frag = document.createDocumentFragment();
  frag.appendChild(rowEl(r.total, "", true));
  const CAP=1000;
  if(r.grouped){
    // グループ別ABC：グループ小計行（合計併記）＋グループ内で順位リセット
    let flat=0, shown=0;
    for(let gi=0; gi<r.grouped.length; gi++){
      const grp=r.grouped[gi];
      if(shown>=CAP) break;
      frag.appendChild(clsHeadEl(grp, gi));
      let rank=1;
      for(const g of grp.rows){ if(shown>=CAP) break; frag.appendChild(rowEl(g, rank, false, flat)); rank++; flat++; shown++; }
    }
    if(r.rows.length>shown) frag.appendChild(capRow(`…上位${shown}件のみ表示（全${r.rows.length}件）`));
  } else {
    r.rows.slice(0,CAP).forEach((g,i)=> frag.appendChild(rowEl(g, i+1, false, i)));
    if(r.rows.length>CAP) frag.appendChild(capRow(`…上位${CAP}件のみ表示（全${r.rows.length}件）`));
  }
  document.querySelector("#tbl tbody").replaceChildren(frag);
  syncMainHeight();
  applySearch();   // 再描画後に検索ハイライトを再適用
  warmSearchKeys(); // 探す鍵を、手の空いた間に先に作る
  stickySync();
}
// ===== メイン一覧の検索（上の帯の探す欄。当たった行に色・前後へ移る。Ctrl+F 相当の常設UI） =====
//   字の直し方は共通の部品（_共通\探す欄 の写し search-norm.js／search-words.js）: ひらがな・カタカナ・全角半角・ローマ字・漢字の読み・別の書き方のゆれを吸収。
//   空白で区切った2語以上は、どれも含む行。商品のレベルでは、商品コード（数字）でも当たる。
//   鍵（探される名前を直した字）は名前ごとに1回だけ作って覚える（表を描いたあと、手の空いた間に先に作る）。打ってから少し待って探す
let _searchHits=[], _searchCur=-1, _searchTimer=0, _snWarmTimer=0;
const SN = window.SearchNorm || null;
const _snKeys = new Map();   // 名前（＋コード）→ 鍵
// 部品が読めなかったときだけ使う形（全角半角・大小・カタカナ → ひらがな）
function _kanaFold(s){ return String(s).replace(/[ァ-ヶ]/g, ch=>String.fromCharCode(ch.charCodeAt(0)-0x60)); }
function _normS(s){ let t; try{ t=String(s).normalize('NFKC'); }catch(e){ t=String(s); } return _kanaFold(t.toLowerCase()); }
function _snText(sp){ return (sp.dataset.orig||"") + (sp.dataset.code ? " "+sp.dataset.code : ""); }
function _snKey(t){ let k=_snKeys.get(t); if(k===undefined){ k=SN.key(t); if(_snKeys.size>30000) _snKeys.clear(); _snKeys.set(t,k); } return k; }
function warmSearchKeys(){
  if(!SN) return;
  clearTimeout(_snWarmTimer);
  const spans=[...document.querySelectorAll("#tbl tbody .nm-txt")]; let i=0;
  const step=()=>{
    const t0=performance.now();
    while(i<spans.length && performance.now()-t0<12){ const sp=spans[i++]; if(sp.dataset.orig==null) sp.dataset.orig=sp.textContent; _snKey(_snText(sp)); }
    if(i<spans.length) _snWarmTimer=setTimeout(step, 30);
  };
  _snWarmTimer=setTimeout(step, 300);
}
function _markName(orig, Q, qRaw){
  let s=-1, e=-1;
  if(SN){ const loc=SN.locate(orig, Q); if(loc){ s=loc[0]; e=loc[1]; } }
  else { const i=_kanaFold(String(orig).toLowerCase()).indexOf(_kanaFold(String(qRaw).toLowerCase())); if(i>=0){ s=i; e=i+qRaw.length; } }
  if(s<0 || e<=s) return [orig];   // コードで当たった・形の違いで位置が出ない → 行の色だけ
  return [orig.slice(0,s), h("mark", { class:"hl-s", text:orig.slice(s,e) }), orig.slice(e)];
}
function _clearCur(){ document.querySelectorAll("#tbl tbody tr.search-cur").forEach(t=>t.classList.remove("search-cur")); }
function applySearch(){
  const inp=document.getElementById("tblSearch"); if(!inp) return;
  const qRaw=inp.value.trim();
  const Q = (qRaw && SN) ? SN.terms(qRaw) : null, q = SN ? "" : _normS(qRaw);
  const spans=document.querySelectorAll("#tbl tbody .nm-txt");
  _searchHits=[];
  spans.forEach(sp=>{
    if(sp.dataset.orig==null) sp.dataset.orig=sp.textContent;
    const orig=sp.dataset.orig, tr=sp.closest("tr");
    const hit = !!qRaw && (SN ? (Q.length>0 && SN.hit(_snKey(_snText(sp)), Q)) : _normS(_snText(sp)).includes(q));
    if(hit){ sp.replaceChildren(..._markName(orig, Q, qRaw)); tr.classList.add("search-hit"); _searchHits.push(tr); }
    else { if(sp.firstElementChild) sp.textContent=orig; tr.classList.remove("search-hit","search-cur"); }
  });
  const cnt=document.getElementById("tblSearchCount");
  if(!qRaw){ if(cnt)cnt.textContent=""; _clearCur(); _searchCur=-1; return; }
  if(!spans.length){ if(cnt)cnt.textContent="一覧のあとに探せます"; _searchCur=-1; return; }
  if(!_searchHits.length){ if(cnt)cnt.textContent="0件"; _clearCur(); _searchCur=-1; return; }
  gotoHit((_searchCur<0||_searchCur>=_searchHits.length)?0:_searchCur, true);
}
function gotoHit(i, noScrollIfSame){
  if(!_searchHits.length) return;
  _clearCur();
  _searchCur=((i%_searchHits.length)+_searchHits.length)%_searchHits.length;
  const tr=_searchHits[_searchCur]; tr.classList.add("search-cur");
  try{ tr.scrollIntoView({block:"center",behavior:"auto"}); }catch(e){}
  const cnt=document.getElementById("tblSearchCount"); if(cnt) cnt.textContent=`${_searchCur+1}/${_searchHits.length}件`;
}
function bindSearch(){
  const inp=document.getElementById("tblSearch"); if(!inp || inp.dataset.bound) return;
  inp.dataset.bound="1";
  inp.addEventListener("input", ()=>{ _searchCur=-1; clearTimeout(_searchTimer); _searchTimer=setTimeout(applySearch, 120); });
  inp.addEventListener("keydown",(e)=>{ if(e.key==="Enter"){ e.preventDefault(); clearTimeout(_searchTimer); if(!_searchHits.length) applySearch(); else gotoHit(_searchCur+(e.shiftKey?-1:1)); } });
  document.getElementById("tblSearchNext").addEventListener("click",()=>{ if(_searchHits.length) gotoHit(_searchCur+1); });
  document.getElementById("tblSearchPrev").addEventListener("click",()=>{ if(_searchHits.length) gotoHit(_searchCur-1); });
  document.getElementById("tblSearchClear").addEventListener("click",()=>{ inp.value=""; _searchCur=-1; applySearch(); inp.focus(); });
}
// メイン一覧の高さを「サイドと同じくらい」に合わせる（多行時は内部スクロール）。
function syncMainHeight(){
  // ABC_STICKY_V1（2026-09-18 PO）: 表の枠の高さは「画面の高さ」から決める。
  //   旧: 左の操作欄の高さに合わせていた → 操作欄が画面より長いとページ全体が流れ、見出し・検索窓が画面の外へ出た。
  //   新: 一覧のカード（広い画面）／見出し・検索窓の行（狭い画面）を画面に留め、その下に表の枠がちょうど収まる高さにする。
  const card=document.querySelector(".main .card"), tw=document.querySelector(".tbl-wrap");
  if(!card||!tw || card.style.display==="none") return;
  if(document.body.classList.contains("print-prep")) return;      // 印刷は全行（CSS 側で固定も外す）
  const head=card.querySelector(".rank-head"), legend=card.querySelector(".legend"), banner=card.querySelector(".total-banner");
  const cs=getComputedStyle(card);
  const wide=window.matchMedia("(min-width:1101px)").matches;
  const bannerH=(banner && banner.style.display!=="none")?banner.getBoundingClientRect().height+10:0;
  const headH=head?head.getBoundingClientRect().height:0;
  const legendH=(wide && legend)?legend.getBoundingClientRect().height:0;   // 狭い画面では凡例は表の下へ流れてよい
  const hdrH=(document.getElementById("hdr")||{}).offsetHeight||0;           // 上の帯（固定）の高さ
  const topGap=(wide?10:0)+hdrH;                                            // #rankCard の top（帯＋.6rem）
  const chrome=headH+legendH+bannerH+parseFloat(cs.paddingTop)+parseFloat(cs.paddingBottom)+topGap+22;
  let maxH=Math.max(240, Math.round(window.innerHeight-chrome));
  if(wide){
    // 9/22 画面で確認: 一番下まで流すと、一覧の下の余白（ページの下端まで）の分だけカードが押し上げられ、
    //   題・検索窓が画面の上にはみ出した。カードの実際の高さ（表の枠以外）と下の余白を測って、その分だけ表の枠を短くする。
    const layout=document.querySelector(".layout");
    const below=layout?Math.max(0, Math.round(document.documentElement.scrollHeight-(layout.getBoundingClientRect().bottom+window.scrollY))):0;
    const extra=card.getBoundingClientRect().height-tw.getBoundingClientRect().height;
    maxH=Math.max(240, Math.round(window.innerHeight-topGap-extra-below-6));
  }
  tw.style.minHeight=Math.min(460, maxH)+"px";
  tw.style.maxHeight=maxH+"px";
}
window.addEventListener("resize", ()=>{ if(state.result) syncMainHeight(); });

// 表示中の一覧をExcel(.xls=HTML表)で出力。色（ロス率ハイライト等）も保持。
function exportExcel(){
  const r=state.result; if(!r){ alert("先に「分析を実行」してください。"); return; }
  let tableHtml = document.getElementById("tbl").outerHTML;
  // Excel は CSS変数を解釈しないので実色に置換
  tableHtml = tableHtml
    .replace(/var\(--hl-blue\)/g,"#dbeafe").replace(/var\(--hl-yellow\)/g,"#fef9c3").replace(/var\(--hl-red\)/g,"#fee2e2")
    .replace(/var\(--brand\)/g,"#1f6feb").replace(/var\(--ink\)/g,"#111827").replace(/var\(--muted\)/g,"#6b7280").replace(/var\(--line\)/g,"#e6e8ee");
  const aggL = state.agg==="avg" ? "1日平均" : "期間合計";
  const T=r.total;
  const cap = `単品ABC・ロス率分析　【${rangeLabel(r.ctx)}】　${levelLabel(r.level)}${r.grouped?("・"+r.groupLabel+"ABC"):"・通常ABC"}　対象${r.days}日（${aggL}）`;
  const summary = `合計：売上 ${fmtJPY(valByAgg(T.sales))}円／販売数 ${fmtQ(valByAgg(T.qty))}／ロス率 ${fmtPct(T.lossRate)}（値引 ${fmtPct(T.discRate)}＋廃棄 ${fmtPct(T.wasteRate)}）／ロス額 ${fmtJPY(valByAgg(T.loss))}円`;
  const style = "table{border-collapse:collapse;font-family:Meiryo,sans-serif;font-size:11px}"
    +"td,th{border:1px solid #c9ced8;padding:3px 6px;vertical-align:middle}"
    +"th{background:#eff3fb;color:#1e3a8a;font-weight:bold;text-align:left}"
    +".sub{font-size:8px;color:#666}"
    +".abc-A{background:#dcfce7}.abc-B{background:#fef3c7}.abc-C{background:#fee2e2}.abc-D{background:#e2e8f0}.nr-tag{background:#f1f5f9;color:#475569}"
    +"tr.cls-head td{background:#c7d2fe;font-weight:bold}tr.total-row td{background:#eef2ff;font-weight:bold}"
    +"td.big{mso-number-format:\"\\@\"}";   // 名前の列は「字」として開く（「=」などで始まる名前を Excel が式として動かさない）
  // 表は DOM で作った物（名前は字として入っている）を書き出す＝名前の中の < や & は &lt; &amp; のまま。見出しの2行は字を HTML の形に直してから入れる
  const doc = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="UTF-8"><style>${style}</style></head>`
    +`<body><p style="font-family:Meiryo;font-size:13px;font-weight:bold;margin:0 0 4px">${escapeHtml(cap)}</p>`
    +`<p style="font-family:Meiryo;font-size:11px;margin:0 0 8px">${escapeHtml(summary)}</p>${tableHtml}</body></html>`;
  const safe=(s)=>String(s).replace(/[\\/:*?"<>|\s]/g,"_");
  const fScope = safe(scopeLabel(r.ctx.scope));
  const fFlt = filterLabel(r.ctx.flt).replace(/\s*▸\s*/g,"-");  // 部門-カテゴリ-クラス
  const fFltPart = fFlt ? "_"+safe(fFlt) : "";
  const fname = `単品ABC_${fScope}${fFltPart}_${(document.getElementById("dateFrom").value||"").replace(/-/g,"")}-${(document.getElementById("dateTo").value||"").replace(/-/g,"")}.xls`;
  const blob = new Blob(["﻿"+doc], {type:"application/vnd.ms-excel;charset=utf-8"});
  const url = URL.createObjectURL(blob);
  const a=document.createElement("a"); a.href=url; a.download=fname; document.body.appendChild(a); a.click();
  setTimeout(()=>{ document.body.removeChild(a); URL.revokeObjectURL(url); }, 600);
  setStatus(`Excelを出力しました：${fname}`);
}
// 印刷時：はみ出したセルだけフォントを縮小（拡縮でセル内に収める）。基準11px、最小5px。
function fitPrintCells(){
  const trs=document.querySelectorAll("#tbl tbody tr");
  for(const tr of trs) for(const td of tr.children) td.style.fontSize="";
  void document.getElementById("tbl").offsetWidth;   // 一度だけ再レイアウト
  const writes=[];
  for(const tr of trs){
    for(const td of tr.children){
      const cw=td.clientWidth, sw=td.scrollWidth;     // 読み取りのみ（書き込みは後でまとめて）
      if(cw>4 && sw>cw){ const fs=Math.max(5, Math.floor(12*(cw-2)/sw*10)/10); writes.push([td,fs]); }
    }
  }
  for(const w of writes) w[0].style.fontSize=w[1]+"px";
}
// 印刷の前後で印刷レイアウトを適用/解除（印刷ボタン・Ctrl+P 両対応）
window.addEventListener("beforeprint", ()=>{ if(state.result){ document.body.classList.add("print-prep"); try{ fitPrintCells(); }catch(e){ console.warn(e); } } });
window.addEventListener("afterprint", ()=>{ document.body.classList.remove("print-prep"); document.querySelectorAll("#tbl td,#tbl th").forEach(td=>td.style.fontSize=""); });
function escapeHtml(s){ return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]); }

// ===== Phase3: 曜日指数オーバーレイ（曜日数量欄をドラッグ→ふわっと疑似3D） =====
function weekdayIndexOf(g){
  const r=state.result; const wc=(r.ctx&&r.ctx.wdCount)||[1,1,1,1,1,1,1];
  const dailyAvg = r.days>0 ? g.qty/r.days : 0;
  return WD_ORDER.map(i=>{ const wkAvg=wc[i]>0?g.wd[i]/wc[i]:0; return dailyAvg>0?wkAvg/dailyAvg*100:100; });
}
function _smoothPath(pts){ // Catmull-Rom → cubic bezier（滑らかな曲線）
  if(pts.length<2) return "";
  let d=`M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for(let i=0;i<pts.length-1;i++){
    const p0=pts[i-1]||pts[i], p1=pts[i], p2=pts[i+1], p3=pts[i+2]||p2;
    const c1x=p1[0]+(p2[0]-p0[0])/6, c1y=p1[1]+(p2[1]-p0[1])/6;
    const c2x=p2[0]-(p3[0]-p1[0])/6, c2y=p2[1]-(p3[1]-p1[1])/6;
    d+=` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}
// 曜日別の率（ロス率＝(値引+廃棄)/売上, 値引率, 廃棄率）。WD_ORDER順(月〜日)で返す。
function weekdayRatesOf(g){
  return WD_ORDER.map(i=>{
    const s=(g.wdSales&&g.wdSales[i])||0, dd=(g.wdDisc&&g.wdDisc[i])||0, ww=(g.wdWaste&&g.wdWaste[i])||0;
    const has=s>0;
    return { has, loss: has?(dd+ww)/s:0, disc: has?dd/s:0, waste: has?ww/s:0 };
  });
}
let _wdCurKey=null;
function showWdOverlay(g, mx, my){
  const r=state.result; if(!r||!g||!g.wd) return;
  const el=document.getElementById("wdOverlay"); if(!el) return;
  // 同じ行なら作り直さず位置だけ追従（hoverでの再描画を抑制）
  if(_wdCurKey===g.key && el.style.display==="block"){ _placeOverlay(el,mx,my); el.classList.add("show"); return; }
  _wdCurKey=g.key;
  const idx=weekdayIndexOf(g);
  const wc=(r.ctx&&r.ctx.wdCount)||[1,1,1,1,1,1,1];
  const qty=WD_ORDER.map(wi=> state.agg==="avg" ? (wc[wi]>0?(g.wd[wi]||0)/wc[wi]:0) : (g.wd[wi]||0));  // 曜日別 数量
  const qMax=Math.max(1, ...qty)*1.15;
  const W=870,H=393, padT=58,padB=66, ch=H-padT-padB;   // 現行の1.5倍
  // 表の列と一致させる：行ラベル列(TL)＋曜日7列(WC)＋平均列(TA)。左右は軸ゾーン＝余白として使う。
  const TL=70, TA=94, WC=(W-TL-TA)/7;
  const padL=TL, padR=TA;   // プロット＝曜日7列ブロック
  let lo=Math.min(70,...idx), hi=Math.max(130,...idx); if(hi-lo<40){hi+=10;lo-=10;}
  const X=i=> padL + WC*(i+0.5);            // 各曜日＝その列の中心（表の曜日列と一致）
  const Yi=v=>padT+ch*(1-(v-lo)/(hi-lo));   // 指数＝右軸
  const Yq=v=>padT+ch*(1-v/qMax);           // 数量＝左軸（0起点）
  const cl=v=>Math.max(lo,Math.min(hi,v));
  const baseY=padT+ch, base=Yi(100);
  const bw=WC*0.56;
  const f1=(n)=> n.toFixed(1);
  // 図は SVG の部品を1つずつ作る（字は textContent）。画面の幅が狭いときは、枠に合わせて縮む（viewBox）
  const svg=sv("svg", { viewBox:`0 0 ${W} ${H}`, width:W, height:H, class:"wd-svg", role:"img", "aria-label":"曜日ごとの数量と指数" },
    sv("defs", null, sv("linearGradient", { id:"wgbar", x1:"0", y1:"0", x2:"0", y2:"1" },
      sv("stop", { offset:"0", "stop-color":"#f59e0b", "stop-opacity":"0.85" }), sv("stop", { offset:"1", "stop-color":"#fbbf24", "stop-opacity":"0.45" }))));
  // 数量（棒・左軸）＝主役。濃い琥珀＋大きい数値ラベルで視認性UP
  qty.forEach((q,i)=>{ const y=Yq(q); svg.appendChild(sv("rect", { x:f1(X(i)-bw/2), y:f1(y), width:f1(bw), height:f1(Math.max(0,baseY-y)), rx:"3", fill:"url(#wgbar)", stroke:"#d97706", "stroke-width":"0.6" })); });
  qty.forEach((q,i)=> svg.appendChild(sv("text", { x:f1(X(i)), y:f1(Yq(q)-6), "text-anchor":"middle", "font-size":"15", "font-weight":"800", fill:"#92400e", text:fmtQ(q) })));
  svg.appendChild(sv("line", { x1:padL, y1:f1(base), x2:W-padR, y2:f1(base), stroke:"#cbd5e1", "stroke-width":"1", "stroke-dasharray":"4 4" }));
  svg.appendChild(sv("text", { x:f1(W-padR+7), y:f1(base-3), "font-size":"10", fill:"#94a3b8", text:"平均" }));
  // 指数（線・右軸）＝淡い青で控えめに
  svg.appendChild(sv("path", { d:_smoothPath(idx.map((v,i)=>[X(i),Yi(cl(v))])), fill:"none", stroke:"#93c5fd", "stroke-width":"3", "stroke-linejoin":"round", "stroke-linecap":"round" }));
  idx.forEach((v,i)=>{
    const vy=Yi(cl(v)), above=v>=100; const tc=v>=110?'#f87171':v<=90?'#60a5fa':'#94a3b8';
    svg.appendChild(sv("circle", { cx:f1(X(i)), cy:f1(vy), r:"5", fill:"#fff", stroke:"#93c5fd", "stroke-width":"3" }));
    svg.appendChild(sv("text", { x:f1(X(i)), y:f1(above?vy-11:vy+22), "text-anchor":"middle", "font-size":"14", "font-weight":"700", fill:tc, text:String(Math.round(v)) }));
  });
  WD_ORDER.forEach((wi,i)=>{ const col=wi===0?"#dc2626":wi===6?"#2563eb":"#64748b"; svg.appendChild(sv("text", { x:f1(X(i)), y:H-18, "text-anchor":"middle", "font-size":"20", "font-weight":"700", fill:col, text:WD_LABEL[wi] })); });
  // 軸ラベル：左＝数量(琥珀)／右＝指数(青)
  svg.appendChild(sv("text", { x:"10", y:f1(padT-16), "font-size":"16", "font-weight":"800", fill:"#b45309", text:"数量" }));
  svg.appendChild(sv("text", { x:f1(W-10), y:f1(padT-16), "text-anchor":"end", "font-size":"15", "font-weight":"700", fill:"#93c5fd", text:"指数" }));
  svg.appendChild(sv("text", { x:f1(padL-8), y:f1(baseY-1), "text-anchor":"end", "font-size":"12", fill:"#b45309", text:"0" }));
  svg.appendChild(sv("text", { x:f1(padL-8), y:f1(padT+10), "text-anchor":"end", "font-size":"12", fill:"#b45309", text:fmtQ(qMax) }));
  svg.appendChild(sv("text", { x:f1(W-padR+7), y:f1(Yi(hi)+10), "font-size":"11", fill:"#93c5fd", text:String(Math.round(hi)) }));
  svg.appendChild(sv("text", { x:f1(W-padR+7), y:f1(Yi(lo)), "font-size":"11", fill:"#93c5fd", text:String(Math.round(lo)) }));
  // 曜日別 表（数量＋ロス率/値引率/廃棄率）＋右端に期間平均。左の「数量・ロス率…」の列は、横に送っても残る（app.css の table.wdr）
  const v=thrValues(g, r.level);
  const rates=weekdayRatesOf(g);
  const dcls=(wi)=> wi===0?"sun":wi===6?"sat":null;
  const cellStyle=(e, st)=>{ if(st) e.style.cssText=st; return e; };
  const rcRow=(label,key,metric,avgRate)=> h("tr", null, h("th", { text:label }),
    rates.map(rt=> rt.has ? cellStyle(h("td", { text:fmtPct(rt[key]) }), hlStyle(rateClass(rt[key],metric,v))) : h("td", { style:"color:#cbd5e0", text:"—" })),
    cellStyle(h("td", { class:"avg-col", text:fmtPct(avgRate) }), hlStyle(rateClass(avgRate,metric,v))));
  const tbl=h("table", { class:"wdr" },
    h("colgroup", null, h("col", { style:`width:${TL}px` }), WD_ORDER.map(()=> h("col", { style:`width:${WC.toFixed(2)}px` })), h("col", { style:`width:${TA}px` })),
    h("thead", null, h("tr", null, h("th"), WD_ORDER.map(wi=> h("th", { class:dcls(wi), text:WD_LABEL[wi] })), h("th", { class:"avg-col", text:"平均" }))),
    h("tbody", null,
      h("tr", null, h("th", { text:"数量" }), WD_ORDER.map((wi,i)=> h("td", { class:dcls(wi), text:fmtQ(qty[i]) })), h("td", { class:"avg-col", text:fmtQ(valByAgg(g.qty)) })),
      rcRow("ロス率","loss","loss",g.lossRate),
      rcRow("値引率","disc","loss",g.discRate),
      rcRow("廃棄率","waste","waste",g.wasteRate)));
  el.replaceChildren(
    h("button", { type:"button", class:"wd-close", title:"閉じる", "aria-label":"閉じる", text:"×" }),
    h("div", { class:"wt", text:g.name||"" }),
    h("div", { class:"wsub" }, `曜日：数量（棒・左軸）＋指数（線・右軸/平均=100）／${state.agg==="avg"?"1日平均":"期間合計"}・右端＝期間平均　`, h("span", { style:"color:#93c5fd", text:"（カードはドラッグで移動）" })),
    svg,
    h("div", { class:"wdr-wrap" }, tbl));
  el.style.display="block";
  _placeOverlay(el,mx,my);
  requestAnimationFrame(()=>el.classList.add("show"));
}
function _placeOverlay(el,mx,my){
  const ow=el.offsetWidth||580, oh=el.offsetHeight||440;
  let px=Math.max(8, Math.min(mx+20, window.innerWidth-ow-14));
  let py=my-oh-16; if(py<8) py=my+22; py=Math.min(py, window.innerHeight-oh-12); if(py<8) py=8;
  el.style.left=px+"px"; el.style.top=py+"px";
}
function hideWdOverlay(){ _wdCurKey=null; const el=document.getElementById("wdOverlay"); if(!el)return; el.classList.remove("show","dragging"); setTimeout(()=>{ if(el&&!el.classList.contains("show")) el.style.display="none"; },200); }
// 週間ホバーのカードをドラッグで移動＋×で閉じる（内容は都度再生成のため委譲）
function bindWdDrag(){
  const el=document.getElementById("wdOverlay"); if(!el) return;
  let dragging=false, ox=0, oy=0;
  el.addEventListener("mousedown",(e)=>{
    if(e.target.closest(".wd-close")) return;          // 閉じるボタンはドラッグ対象外
    if(e.target.closest("table.wdr")) {/* 表もドラッグ可 */}
    dragging=true; el.classList.add("dragging");
    const rect=el.getBoundingClientRect(); ox=e.clientX-rect.left; oy=e.clientY-rect.top;
    e.preventDefault();
  });
  document.addEventListener("mousemove",(e)=>{
    if(!dragging) return;
    let x=e.clientX-ox, y=e.clientY-oy;
    x=Math.max(4, Math.min(x, window.innerWidth -el.offsetWidth -4));
    y=Math.max(4, Math.min(y, window.innerHeight-el.offsetHeight-4));
    el.style.left=x+"px"; el.style.top=y+"px";
  });
  document.addEventListener("mouseup",()=>{ if(dragging){ dragging=false; el.classList.remove("dragging"); } });
  el.addEventListener("click",(e)=>{ if(e.target.closest(".wd-close")) hideWdOverlay(); });
}

// ===== ABC区分別 売上構成ポップアップ（合計/グループ小計の名称クリックで表示） =====
let _abcCurKey=null;
function abcBreakdown(rows){
  const acc={A:{s:0,n:0},B:{s:0,n:0},C:{s:0,n:0},D:{s:0,n:0},NR:{s:0,n:0}}; let tot=0;
  for(const g of rows){ const k=g.noRank?"NR":(acc[g.abc]?g.abc:"C"); acc[k].s+=g.sales; acc[k].n++; tot+=g.sales; }   // ABC_CLS_RULES_V1
  return {acc, tot};
}
function showAbcPop(rows, label, mx, my){
  const {acc,tot}=abcBreakdown(rows);
  const desc={A:"売れ筋（上位）",B:"中位",C:"下位",D:"死に筋（売上0）"};
  const tr=(k, tag, s, n, d)=> h("tr", null, h("td", { class:"k" }, tag), h("td", { text:`${fmtJPY(valByAgg(s))}円` }), h("td", { text:`${(tot>0?s/tot*100:0).toFixed(1)}%` }), h("td", { text:`${n}件` }), h("td", { class:"desc", text:d }));
  const body=["A","B","C","D"].map(k=> tr(k, h("span", { class:"abc-"+k, text:k }), acc[k].s, acc[k].n, desc[k]));
  if(acc.NR.n) body.push(tr("NR", h("span", { class:"nr-tag", text:"対象外" }), acc.NR.s, acc.NR.n, "判定から外す分類"));   // ABC_CLS_RULES_V1
  const el=document.getElementById("abcPop");
  el.replaceChildren(
    h("div", { class:"apt", text:`${label}｜ABC区分別 売上構成（${state.agg==="avg"?"1日平均":"期間合計"}）` }),
    h("table", null,
      h("thead", null, h("tr", null, ["区分","売上","構成比","件数",""].map(t=> h("th", { text:t })))),
      h("tbody", null, body),
      h("tfoot", null, h("tr", null, h("td", { class:"k", text:"計" }), h("td", { text:`${fmtJPY(valByAgg(tot))}円` }), h("td", { text:"100%" }), h("td", { text:`${rows.length}件` }), h("td")))));
  el.style.display="block";
  _placeOverlay(el, mx, my);
  requestAnimationFrame(()=>el.classList.add("show"));
}
function hideAbcPop(){ _abcCurKey=null; const el=document.getElementById("abcPop"); if(!el)return; el.classList.remove("show"); setTimeout(()=>{ if(el&&!el.classList.contains("show")) el.style.display="none"; },180); }
function toggleAbcPop(rows,label,mx,my,key){
  const el=document.getElementById("abcPop");
  if(_abcCurKey===key && el && el.style.display==="block"){ hideAbcPop(); return; }
  _abcCurKey=key; hideWdOverlay(); showAbcPop(rows,label,mx,my);
}
function bindWdOverlay(){
  const tb=document.querySelector("#tbl tbody"); if(!tb) return;
  const rowOf=(t)=>{
    const td=t.closest&&t.closest("td.wd"); if(!td)return null;
    const tr=td.closest("tr"); if(!tr||!state.result)return null;
    if(tr.dataset.total==="1") return state.result.total;                                  // 合計行
    if(tr.dataset.grp!=null && tr.dataset.grp!==""){ const grp=state.result.grouped&&state.result.grouped[+tr.dataset.grp]; return grp?grp.agg:null; } // グループ小計行
    const ri=tr.dataset.ri; if(ri==null||ri==="")return null;
    return state.result.rows[+ri];
  };
  // クリックで表示（常時ホバー表示は廃止）。①合計/小計の名称→ABC区分別構成 ②曜日数量セル→曜日指標。
  tb.addEventListener("click",(e)=>{
    // ① 合計行/グループ小計行の名称クリック → ABC区分別 売上構成
    const bc=e.target.closest&&e.target.closest("td.big");
    if(bc){ const tr=bc.closest("tr"); if(tr && state.result){
      if(tr.dataset.total==="1"){ toggleAbcPop(state.result.rows, "合計（全体）", e.clientX, e.clientY, "__T__"); return; }
      if(tr.dataset.grp!=null && tr.dataset.grp!==""){ const grp=state.result.grouped&&state.result.grouped[+tr.dataset.grp]; if(grp){ toggleAbcPop(grp.rows, grp.name, e.clientX, e.clientY, "__G"+tr.dataset.grp); return; } }
    }}
    // ② 曜日数量セル → 曜日指標オーバーレイ
    const g=rowOf(e.target);
    if(!g){ if(_wdCurKey!==null) hideWdOverlay(); return; }
    const el=document.getElementById("wdOverlay");
    if(_wdCurKey===g.key && el && el.style.display==="block"){ hideWdOverlay(); return; }  // トグルで閉じる
    hideAbcPop(); showWdOverlay(g, e.clientX, e.clientY);
  });
  // 表の外をクリックしたら閉じる（ただしオーバーレイ/ポップアップ自体のクリック・ドラッグは除外）
  document.addEventListener("click",(e)=>{
    const tbl=document.getElementById("tbl"), wo=document.getElementById("wdOverlay"), ap=document.getElementById("abcPop");
    const inside = (tbl&&tbl.contains(e.target)) || (wo&&wo.contains(e.target)) || (ap&&ap.contains(e.target));
    if(!inside){ if(_wdCurKey!==null) hideWdOverlay(); if(_abcCurKey!==null) hideAbcPop(); }
  });
}

// イベント
document.getElementById("runBtn").addEventListener("click", runAnalysis);
document.getElementById("exportXlsBtn").addEventListener("click", exportExcel);
document.getElementById("printBtn").addEventListener("click", ()=>{ if(!state.result){ alert("先に「分析を実行」してください。"); return; } window.print(); });
// リセット＝一時記憶もクリアして真っさらに（通常のF5は記憶を保持）
document.getElementById("resetBtn").addEventListener("click", ()=>{ try{ sessionStorage.removeItem(FILTER_SKEY); }catch(e){} location.reload(); });
document.getElementById("aggSeg").addEventListener("click",(e)=>{
  const b=e.target.closest("button"); if(!b) return;
  state.agg=b.dataset.agg;
  [...document.getElementById("aggSeg").children].forEach(x=>x.classList.toggle("on",x===b));
  saveFilters();
  if(state.result) renderResult();
});
// 範囲・レベルの変更も一時記憶に反映（カスケードは updateLevelOptions 内で保存）
document.getElementById("scope").addEventListener("change", ()=>{ lastScopeSave(); if(msTop()) onHierChange(0); saveFilters(); refreshClassOptions();   // ABC_CLS_MULTI_V1・ABC_HIER_MULTI_V1: 店を変えたら、その店・部門の記憶を当てる
  const p=document.getElementById("calPop"); if(p && p.style.display!=="none") renderCal(); });
// ボタン押下の視覚フィードバック（.btn に波紋＝押したか誤認しないように）
document.addEventListener("pointerdown",(e)=>{
  const b=(e.target && e.target.closest) ? e.target.closest(".btn") : null; if(!b) return;
  const rect=b.getBoundingClientRect(); const d=Math.max(rect.width,rect.height);
  const cx=(e.clientX||rect.left+rect.width/2)-rect.left, cy=(e.clientY||rect.top+rect.height/2)-rect.top;
  const rip=document.createElement("span"); rip.className="ripple";
  rip.style.width=rip.style.height=d+"px"; rip.style.left=(cx-d/2)+"px"; rip.style.top=(cy-d/2)+"px";
  b.appendChild(rip); setTimeout(()=>{ try{rip.remove();}catch(_){} },560);
}, true);
document.getElementById("level").addEventListener("change", ()=>{ updateAbcToggleLabel(); saveFilters(); });
// ABC表示の切替（通常／クラス別）。再集計不要・並びだけ作り直す。
document.getElementById("abcModeSeg").addEventListener("click",(e)=>{
  const b=e.target.closest("button"); if(!b) return;
  state.abcMode=b.dataset.abc;
  [...document.getElementById("abcModeSeg").children].forEach(x=>x.classList.toggle("on",x===b));
  saveFilters();
  updateAbcToggleLabel();          // ABC_GROUPBY_V1: 「まとめる単位」の出し入れ
  if(state.result){ applyAbc(); renderResult(); }
});
// ABC_GROUPBY_V1: まとめる単位の変更。再集計は不要で、並べ替えるだけ。
document.getElementById("abcGroupBy").addEventListener("change",(e)=>{
  state.abcGroupDepth=parseInt(e.target.value,10)||null;
  saveFilters();
  if(state.result){ applyAbc(); renderResult(); }
});
// 閾値・ABC区分の変更で即再判定＆再描画（再集計不要）
["abcA","abcB","thrBlue","thrYellow","thrRed","wThrBlue","wThrYellow","wThrRed"].forEach(id=>{
  document.getElementById(id).addEventListener("change", ()=>{ if(state.result){ applyAbc(); renderResult(); } });
});

// ===== 段1（GitHub Pages）で足した物: 上の帯・ログインの幕・画面の切り替え（ホーム／単品分析／利用ガイド）・版の確かめ・表の見出しの写し・サイドの地図 =====
const BUILD = (window.POS_CONFIG && POS_CONFIG.build) || "";
function $(id){ return document.getElementById(id); }
if($("buildText") && BUILD) $("buildText").textContent = "（版 " + BUILD + "）";   // 公開の後に、どの版が出ているかを画面で確かめる

// ── 実行のあいだ、押したボタンのすぐそばに動く印（フリーズに見せない） ──
function setBusy(on){
  const sp=$("runSpin"); if(sp) sp.hidden=!on;
  const st=$("statusBar"); if(st) st.classList.toggle("busy", !!on);
}

// ── 画面（1枚のページの中で切り替える。アドレスは ?v=item・?v=guide。&s= は着く所） ──
const VIEWS = {
  home:  { el:"homeView",  name:"ホーム",     title:"POS総合分析" },
  item:  { el:"app",       name:"単品分析",   title:"単品分析｜POS総合分析" },
  guide: { el:"guideView", name:"利用ガイド", title:"POS総合分析利用ガイド" }
};
const VIEW_ORDER = ["home","item","guide"];
const ITEM_SECS = [["secCond","① 抽出条件"],["secThr","② 閾値の設定"],["rankCard","③ 一覧"]];
const SEC_RE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const NAV = { ready:false };
let _view = "";
function parseLoc(){
  let q; try{ q=new URLSearchParams(location.search); }catch(_){ q=new URLSearchParams(""); }
  let v=q.get("v")||"home"; if(!VIEWS[v]) v="home";
  let s=q.get("s")||""; if(!SEC_RE.test(s)) s="";
  return { v, s };
}
function urlOf(v, s){ return location.pathname + (v==="home" ? "" : "?v="+v+(s ? "&s="+s : "")); }
function navState(){ const s=history.state; return (s && s.pos===1 && VIEWS[s.v]) ? s : null; }
// 開いたときの履歴の札（読み直し・アドレスを打ち替えたときも、アドレスの画面を正にする）
function initNav(){
  const loc=parseLoc(); let st=navState();
  if(!st || st.v!==loc.v) st={ pos:1, v:loc.v, s:loc.s, depth:0, from:"" };
  else st=Object.assign({}, st, { s:loc.s });
  try{ history.replaceState(st, "", location.href); }catch(_){}
  return st;
}
// 画面を移る（履歴に積む＝ブラウザの戻る・「← ひとつ前に戻る」で、元の画面の元の位置へ）
function go(v, opt){
  opt=opt||{};
  if(!VIEWS[v]) v="home";
  const cur=navState()||{ pos:1, v:_view||"home", s:"", depth:0, from:"" };
  const sec=(opt.sec && SEC_RE.test(opt.sec)) ? opt.sec : "";
  try{ history.replaceState(Object.assign({}, cur, { y:Math.round(window.scrollY) }), "", location.href); }catch(_){}
  const st={ pos:1, v, s:sec, depth: opt.replace ? (cur.depth||0) : (cur.depth||0)+1, from: opt.from||"" };
  try{ if(opt.replace) history.replaceState(st, "", urlOf(v, sec)); else history.pushState(st, "", urlOf(v, sec)); }catch(_){}
  render(st, { sec });
}
window.addEventListener("popstate", ()=>{
  const st=navState()||initNav();
  render(st, typeof st.y==="number" ? { y:st.y } : { sec:st.s });
});
function showOnly(id){
  $("gate").hidden=true;
  for(const k in VIEWS){ const el=$(VIEWS[k].el); if(el) el.hidden = VIEWS[k].el!==id; }
}
function render(st, opt){
  opt=opt||{};
  const v=VIEWS[st.v] ? st.v : "home", prev=_view;
  _view=v;
  document.body.classList.remove("v-home","v-item","v-guide"); document.body.classList.add("v-"+v);
  document.title=VIEWS[v].title;
  $("crumb").textContent = v==="home" ? "" : " › "+VIEWS[v].name;
  $("tblSearchBox").hidden = v!=="item";
  const back=$("navBack"), deep=(st.depth||0)>0;
  back.disabled = !deep && v==="home";
  back.title = deep ? "ひとつ前の画面に戻る" : (v==="home" ? "ひとつ前の画面はありません（ホームです）" : "ホームに戻る");
  $("navGuideBack").hidden = !(deep && st.from==="guide");
  if(prev==="item" && v!=="item"){ try{ hideWdOverlay(); hideAbcPop(); }catch(_){} }
  if(!NAV.ready) return;   // ログインの前は幕のまま（通ったら onReady が描く）
  if(v==="home"){ showOnly("homeView"); renderHome(); place(opt); }
  else if(v==="guide"){ showOnly("guideView"); openGuide().then(()=>{ if(_view==="guide") place(opt); }); }
  else openItem(opt);
  window.__posViewAt=performance.now();   // 画面を出した時刻（測る道具が読む）
}
// 着く所: 戻ったときは元の位置・札から来たときはその所（光らせる）・ほかは上
function place(opt){
  if(opt && typeof opt.y==="number") window.scrollTo(0, opt.y);
  else if(opt && opt.sec) land(opt.sec);
  else window.scrollTo(0, 0);
  sideNavSync(); guideSpy(); stickySync();
}
function land(id){
  let el=$(id);
  if(_view==="item"){
    if(!ITEM_SECS.some(x=>x[0]===id)) el=null;
    if(id==="secThr" && el && !el.open) el.open=true;
    if(id==="rankCard" && el && el.style.display==="none"){ setStatus("一覧は「▶ 分析を実行」のあとに出ます。"); id="secCond"; el=$(id); }
  }
  if(_view==="guide" && !(el && el.parentNode===$("guideBody"))) el=null;
  if(_view==="home") el=null;
  if(!el){ window.scrollTo(0, 0); return; }
  const off=($("hdr")?$("hdr").offsetHeight:0)+8;
  window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - off));
  el.classList.remove("landed"); void el.offsetWidth; el.classList.add("landed");
  setTimeout(()=> el.classList.remove("landed"), 1900);
  if(_view==="item"){ setSideCur(id); _sideLock=Date.now()+600; }
  if(_view==="guide"){ setGuideCur(id); _guideLock=Date.now()+600; }
}

// ── ログインの幕（auth.js が使う） ──
function netText(e){
  if(e && e.code==="TIMEOUT") return "待っても返事がありませんでした（窓口が混んでいるかもしれません）。通信を確かめてから、もう一度押してください。";
  return "窓口につながりませんでした（通信の切れ目かもしれません）。もう一度押してください。";
}
const gateUI = {
  show(msg, isErr){
    $("gate").hidden=false;
    for(const k in VIEWS){ const el=$(VIEWS[k].el); if(el) el.hidden=true; }
    const m=$("gateMsg"); m.textContent=msg; m.classList.toggle("err", !!isErr);
    $("gateSpin").hidden=true; $("gateLogin").hidden=true; $("gateRetry").hidden=true;
  },
  gate(msg, isErr, loginFn){
    gateUI.show(msg, isErr);
    const b=$("gateLogin");
    if(loginFn){ b.hidden=false; b.onclick=()=>{ b.disabled=true; loginFn(); }; b.disabled=false; }
  },
  busy(msg){ gateUI.show(msg, false); $("gateSpin").hidden=false; },
  retry(o){
    gateUI.show(o.text, true);
    const r=$("gateRetry"); r.hidden=false; r.disabled=false; r.onclick=()=>{ r.disabled=true; o.retry(); };
    if(o.close){ const b=$("gateLogin"); b.hidden=false; b.disabled=false; b.onclick=()=>{ b.disabled=true; o.close(); }; }
  },
  netText
};
// 窓口の札が通らなくなった（期限切れ・取り消し）→ ログインの幕へ。ログインし直すと、いまの画面に戻る（auth.js login が覚える）
function toLogin(msg){
  PosAuth.prepare();
  gateUI.gate(msg || "ログインの期限が切れました。もう一度ログインしてください。", true, PosAuth.login);
}

// ── 開く: ログインが通ったら、いまの画面を出し、単品分析の表は裏で先に読む ──
let _booted=false, _initP=null;
function startInit(){
  if(_initP) return _initP;
  _initP = init().then(()=>{ _booted=true; window.__posReadyAt=performance.now(); homeState(); }, (e)=>{ _initP=null; homeState(e); throw e; });
  return _initP;
}
function onReady(email){
  const who=$("who"); if(who){ who.textContent=email||""; who.hidden=!email; }
  const lo=$("logoutBtn"); if(lo){ lo.hidden=false; if(email) lo.title=email+" でログイン中。押すと、この端末の札と、この端末に控えた数を消します"; }
  $("homeWhoText").textContent = email ? email+" でログイン中" : ""; $("homeWho").hidden=false;
  NAV.ready=true;
  startInit().catch(()=>{});   // ホームを開いているあいだに、単品分析の表を読んでおく
  const st=navState()||initNav();
  render(st, { sec:st.s });
}
function openItem(opt){
  if(_booted){ showOnly("app"); itemShown(); place(opt); return; }
  gateUI.busy("数の目次と表を読み込んでいます…");
  const slow=setTimeout(()=>{ if(!$("gate").hidden && _view==="item") $("gateMsg").textContent="数の目次と表を読み込んでいます…　時間がかかっています（通信を確かめています）"; }, 8000);
  startInit().then(()=>{
    clearTimeout(slow); if(_view!=="item") return;
    showOnly("app"); itemShown(); place(opt);
  }, (e)=>{
    clearTimeout(slow); if(_view!=="item") return;
    if(e && e.auth){ toLogin(e.message); return; }
    if(e && e.nodata){ gateUI.show(e.message || "数がまだ届いていません。少し時間をおいて開き直してください。", true); return; }
    const isNet = e && (e.code==="NETWORK" || e.code==="TIMEOUT");
    gateUI.retry({ text: isNet ? netText(e) : ("開けませんでした。" + shownError(e)), retry: ()=> openItem(opt) });
  });
}
function itemShown(){ try{ syncMainHeight(); }catch(_){} sideNavSync(); stickySync(); }

// ── ホーム ──
function renderHome(){ homeState(); }
function homeState(err){
  const sp=$("homeItemSpin"), tx=$("homeItemText"); if(!tx) return;
  const box=tx.parentNode;
  if(err){
    if(err.auth){ if(_view==="home") toLogin(err.message); return; }
    sp.hidden=true; box.classList.add("err");
    tx.textContent = err.nodata ? (err.message || "数がまだ届いていません。") : "表を先に読めませんでした。開くと、もう一度読みます。";
  } else if(_booted){ sp.hidden=true; box.classList.remove("err"); tx.textContent="準備できました（すぐ開きます）"; }
  else { sp.hidden=false; box.classList.remove("err"); tx.textContent="表を先に読んでいます…"; }
  // 社内 LAN の画面へのリンク（段2 まで）。窓口がログインした人にだけ返す（公開の画面に社内の番地を置かない）
  const lan=(window.PosReader && PosReader.info) ? PosReader.info().lan : "";
  const a=$("lanLink");
  if(lan){ a.href=lan; a.hidden=false; $("lanNone").hidden=true; }
  else { a.hidden=true; a.removeAttribute("href"); $("lanNone").hidden=false; }
  const pill=$("dataFreshPill"), hf=$("homeFresh");
  if(hf) hf.textContent = (pill && /\d/.test(pill.textContent)) ? pill.textContent : "";
}

// ── 利用ガイド: 本文はログインした人にだけ窓口から受け取り、決まった札と属性だけ残して入れる（受け取った字を HTML として入れない） ──
const G_TAGS = new Set(["section","h2","h3","h4","p","ul","ol","li","b","strong","em","small","span","div","br","table","thead","tbody","tr","th","td","caption","figure","figcaption","code","kbd","mark","a"]);
const G_SVG = new Set(["svg","g","rect","line","path","text","tspan","circle","ellipse","polyline","polygon","defs","marker","title","desc"]);
const G_DROP = new Set(["script","style","iframe","object","embed","link","meta","template","form","input","button","textarea","select","img","video","audio","source","base","noscript","foreignobject"]);
const G_SVG_ATTR = new Set(["viewBox","x","y","x1","y1","x2","y2","width","height","rx","ry","cx","cy","r","d","points","fill","stroke","stroke-width","stroke-dasharray","stroke-linecap","stroke-linejoin","text-anchor","dominant-baseline","font-size","font-weight","opacity","fill-opacity","refX","refY","markerWidth","markerHeight","orient","preserveAspectRatio"]);
const SVGNS = "http://www.w3.org/2000/svg";
function cleanGuide(html){
  const doc=new DOMParser().parseFromString("<!doctype html><html><body>"+String(html)+"</body></html>", "text/html");   // 動かない文書（台本は動かない）
  const frag=document.createDocumentFragment();
  const walk=(src, dst, inSvg)=>{
    for(const n of Array.from(src.childNodes)){
      if(n.nodeType===3){ dst.appendChild(document.createTextNode(n.nodeValue)); continue; }
      if(n.nodeType!==1) continue;
      const tag=n.localName, low=tag.toLowerCase();
      if(G_DROP.has(low)) continue;
      const svg = inSvg || low==="svg";
      if(svg ? !G_SVG.has(tag) : !G_TAGS.has(low)){ if(!svg) walk(n, dst, false); continue; }   // 知らない札は外して中身の字だけ（図の中は捨てる）
      const el = svg ? document.createElementNS(SVGNS, tag) : document.createElement(low);
      for(const at of Array.from(n.attributes)){
        const k=at.name, v=at.value;
        if(/^on/i.test(k)) continue;
        if(k==="id"){ if(/^g-[A-Za-z0-9_-]{1,40}$/.test(v)) el.setAttribute("id", v); continue; }
        if(k==="class"){ const c=v.split(/\s+/).filter(x=>/^g-[A-Za-z0-9_-]{1,40}$/.test(x)).join(" "); if(c) el.setAttribute("class", c); continue; }
        if(k==="role"){ if(/^(?:img|note|presentation)$/.test(v)) el.setAttribute("role", v); continue; }
        if(k==="aria-label"){ el.setAttribute(k, v.slice(0,200)); continue; }
        if(k==="data-go"){ if(VIEWS[v]) el.setAttribute(k, v); continue; }
        if(k==="data-sec"){ if(SEC_RE.test(v)) el.setAttribute(k, v); continue; }
        if((k==="colspan"||k==="rowspan") && !svg){ if(/^[1-9]$/.test(v)) el.setAttribute(k, v); continue; }
        if(!svg) continue;
        if(k==="marker-end"||k==="marker-start"){ if(/^url\(#g-[A-Za-z0-9_-]{1,40}\)$/.test(v)) el.setAttribute(k, v); continue; }
        if(k==="transform"){ if(/^(?:translate|scale|rotate)\([0-9 ,.\-]{1,40}\)$/.test(v)) el.setAttribute(k, v); continue; }
        if(G_SVG_ATTR.has(k) && !/[()<>"'`:;\\]/.test(v) && v.length<=400) el.setAttribute(k, v);
      }
      dst.appendChild(el); walk(n, el, svg);
    }
  };
  walk(doc.body, frag, false);
  return frag;
}
let _guideP=null, _guideHtml=null, _guideBuilt=false, _guideLock=0;
function fetchGuide(){
  if(_guideHtml!=null) return Promise.resolve(_guideHtml);
  if(_guideP) return _guideP;
  _guideP = PosAuth.call("guide", null, { giveUp:PosAuth.GIVEUP_MS }).then((r)=>{
    _guideP=null;
    if(r && r.ok && typeof r.html==="string"){ _guideHtml=r.html; return r.html; }
    const e=new Error((r && r.error) || "利用ガイドを読めませんでした。もう一度押してください。"); e.pos=true; if(r && r.auth) e.auth=true; throw e;
  }, (e)=>{ _guideP=null; throw e; });
  return _guideP;
}
function openGuide(){
  if(_guideBuilt) return Promise.resolve();
  $("guideWait").hidden=false; $("guideErr").hidden=true;
  return fetchGuide().then((html)=>{
    const body=$("guideBody"); body.replaceChildren(cleanGuide(html));
    wireGuide(body); buildTree($("guideTree"), "guide"); _guideBuilt=true; $("guideWait").hidden=true;
  }, (e)=>{
    $("guideWait").hidden=true;
    if(e && e.auth){ toLogin(e.message); return; }
    $("guideErrText").textContent = (e && (e.code==="NETWORK" || e.code==="TIMEOUT")) ? netText(e) : shownError(e);
    $("guideErr").hidden=false;
  });
}
// ガイドの札 → 画面のその所へ（飛んだ先の上の帯に「← 利用ガイドに戻る」。戻ると読んでいた所）
function wireGuide(body){
  body.querySelectorAll(":scope > section").forEach(s=> s.classList.add("g-sec"));
  body.querySelectorAll("a[data-go]").forEach(a=>{
    const v=a.dataset.go; let sec=a.dataset.sec||"";
    if(v==="item" && !ITEM_SECS.some(x=>x[0]===sec)) sec="";
    if(v!=="item") sec="";
    a.setAttribute("href", urlOf(v, sec)); a.classList.add("g-go");
    a.addEventListener("click", (e)=>{
      if(e.ctrlKey||e.metaKey||e.shiftKey||e.button===1) return;
      e.preventDefault(); go(v, { sec, from:"guide" });
    });
  });
}
function setGuideCur(id){
  document.querySelectorAll("#guideTree a[data-sec]").forEach(a=>{ const on=a.dataset.sec===id; a.classList.toggle("on", on); if(on) a.setAttribute("aria-current","true"); else a.removeAttribute("aria-current"); });
}
function guideSpy(){
  if(_view!=="guide" || Date.now()<_guideLock) return;
  const secs=Array.from(document.querySelectorAll("#guideBody > section[id]")); if(!secs.length) return;
  const top=($("hdr")?$("hdr").getBoundingClientRect().bottom:0)+40;
  let cur=secs[0].id;
  for(const s of secs){ if(s.getBoundingClientRect().top<=top) cur=s.id; }
  if(window.innerHeight+window.scrollY >= document.documentElement.scrollHeight-4){   // いちばん下: 見えている最後の節
    for(const s of secs){ const r=s.getBoundingClientRect(); if(r.top<window.innerHeight && r.bottom>top) cur=s.id; }
  }
  setGuideCur(cur);
}

// ── 左のサイド: 画面の地図（ホーム／単品分析／利用ガイド。いまの所に色の面）と、その画面の中の目次 ──
function buildTree(box, v){
  if(!box) return;
  box.replaceChildren(h("div", { class:"tree-h", text:"画面の地図" }));
  for(const k of VIEW_ORDER){
    const here=k===v;
    const a=h("a", { class:"tree-v"+(here?" here":""), href:urlOf(k,""), dataset:{ view:k } }, VIEWS[k].name, here ? h("span", { class:"here-tag", text:"いまここ" }) : null);
    if(here) a.setAttribute("aria-current","page");
    box.appendChild(a);
    if(!here) continue;
    const subs = k==="item" ? ITEM_SECS : k==="guide" ? Array.from(document.querySelectorAll("#guideBody > section[id]")).map(s=>[s.id, ((s.querySelector("h2")||{}).textContent||"").trim()]) : [];
    if(!subs.length) continue;
    const w=h("div", { class:"tree-sub" });
    subs.forEach(([id,label], i)=> w.appendChild(h("a", { href:"#"+id, class:i===0?"on":null, "aria-current":i===0?"true":null, dataset:{ sec:id }, text:label })));
    box.appendChild(w);
  }
  if(v==="home") box.appendChild(h("div", { class:"tree-lan" }, h("div", { class:"tree-h", text:"社内 LAN の画面（段2 まで）" }), h("div", { class:"tree-note", text:"時間帯動向・店えらび" })));
}
function buildTrees(){ buildTree($("homeTree"), "home"); buildTree($("sideNav"), "item"); buildTree($("guideTree"), "guide"); }
// 地図の画面の名前・ホームのカード・上の帯の利用ガイド → その画面へ（新しいタブで開く押し方は、そのまま）
document.addEventListener("click", (e)=>{
  const a=e.target.closest("a[data-view]"); if(!a) return;
  if(e.ctrlKey||e.metaKey||e.shiftKey||e.button===1) return;
  e.preventDefault();
  const v=a.dataset.view; if(!VIEWS[v]) return;
  if(!NAV.ready) return;
  if(v===_view){ window.scrollTo(0, 0); return; }
  go(v);
});

// 分析の実行のときの誤り（runAnalysis の catch から）
// 画面に出す誤りの字: この画面が作った字（e.pos）だけを出す。思わぬ誤りの中身（台本の行・内部の名前）は出さず、開発者の道具（console）にだけ残す
function shownError(e){
  if(e && e.pos && e.message) return e.message;
  return "思わぬ誤りで止まりました。もう一度押してください（続くときは担当者にお知らせください）。";
}
function runError(e){
  if(e && e.auth){ toLogin(e.message); return "ログインの期限が切れました。ログインし直してから、もう一度押してください。"; }
  if(e && (e.code==="NETWORK" || e.code==="TIMEOUT")) return netText(e);
  return "エラー: " + shownError(e);
}

// ── 上の帯: ひとつ前に戻る・TOP・利用ガイドに戻る・ログアウト・利用ガイド ──
function bindHeader(){
  $("navBack").addEventListener("click", ()=>{
    const st=navState();
    if(st && (st.depth||0)>0){ history.back(); return; }   // 履歴を戻る（元の画面の元の位置）
    if(_view!=="home") go("home", { replace:true });          // この画面から開いた → ホームへ（履歴を増やさない）
  });
  $("navGuideBack").addEventListener("click", ()=>{
    const st=navState();
    if(st && st.from==="guide" && (st.depth||0)>0) history.back(); else go("guide");
  });
  $("navTop").addEventListener("click", ()=>{
    window.scrollTo(0, 0);
    const tw=document.querySelector("#app .tbl-wrap"); if(tw) tw.scrollTop=0;
    document.querySelectorAll(".side").forEach(s=>{ s.scrollTop=0; });
    if(_view==="item") setSideCur("secCond");
    if(_view==="guide"){ _guideLock=0; guideSpy(); }
  });
  const logout=()=>{
    if(!confirm("ログアウトします。この端末に控えた数も消します（次に開くときは少し時間がかかります）。よろしいですか？")) return;
    PosAuth.logout();
  };
  $("logoutBtn").addEventListener("click", logout);
  $("homeLogout").addEventListener("click", logout);
  $("verReload").addEventListener("click", ()=> location.reload());
  $("guideRetry").addEventListener("click", ()=>{ openGuide().then(()=>{ if(_view==="guide") place({}); }); });
  const gl=$("guideLink"); gl.dataset.view="guide";
  // 利用ガイドの入口に指が乗ったら、本文を先に頼んでおく（押したときに待たない）
  [gl, document.querySelector('#homeView a[data-view="guide"]')].forEach(a=>{
    if(a) ["pointerenter","focus","touchstart"].forEach(ev=> a.addEventListener(ev, ()=>{ if(NAV.ready) fetchGuide().catch(()=>{}); }, { passive:true }));
  });
  $("guideTree").addEventListener("click", (e)=>{ const a=e.target.closest("a[data-sec]"); if(!a) return; e.preventDefault(); land(a.dataset.sec); });
}

// ── 新しい版の確かめ（ver.js を毎回取り直し、開いている版と比べる） ──
//   ① 開いた直後に新しい版が見つかり、まだ何も触っていない → 1回だけ自動で読み直す（同じ版で2回は読み直さない）
//   ② 触ったあと・Google から戻った直後 → 帯「新しい版があります（いま … → 新 …）［読み直す］」
const VER = { touched:false, last:"" };
const VER_SKEY = "pos_abc_ver_reloaded_v1";
window.__posVer = function(b){
  b = String(b||""); if(!b || !BUILD || b===BUILD) return;
  VER.last = b;
  let done=""; try{ done=sessionStorage.getItem(VER_SKEY)||""; }catch(_){}
  if(!VER.touched && !window.__posFromOAuth && done!==b){
    try{ sessionStorage.setItem(VER_SKEY, b); }catch(_){}
    location.reload(); return;
  }
  const band=$("verBand"); if(!band) return;
  $("verText").textContent = `新しい版があります（いま ${BUILD} → 新 ${b}）`;
  band.hidden=false;
};
function verCheck(){
  try{
    const s=document.createElement("script");
    s.src="ver.js?t="+Date.now();
    s.onload=s.onerror=()=>{ try{ s.remove(); }catch(_){} };
    document.head.appendChild(s);
  }catch(_){}
}
["pointerdown","keydown"].forEach(ev=> document.addEventListener(ev, ()=>{ VER.touched=true; }, { capture:true, once:true }));
document.addEventListener("visibilitychange", ()=>{ if(document.visibilityState==="visible") verCheck(); });
setInterval(verCheck, 30*60*1000);

// ── 単品分析の中の目次（左のサイドの地図の下）: 押すとその所へ・送ると今いる所に色の面 ──
let _sideLock=0;
function setSideCur(id){
  document.querySelectorAll("#sideNav a[data-sec]").forEach(a=>{ const on=a.dataset.sec===id; a.classList.toggle("on", on); if(on) a.setAttribute("aria-current","true"); else a.removeAttribute("aria-current"); });
}
function sideNavSync(){
  if(_view!=="item" || Date.now()<_sideLock) return;
  const hdr=$("hdr"), top=(hdr?hdr.getBoundingClientRect().bottom:0)+40;
  let cur="secCond";
  for(const [id] of ITEM_SECS){
    const el=$(id); if(!el || el.style.display==="none" || el.offsetParent===null) continue;
    if(el.getBoundingClientRect().top<=top) cur=id;
  }
  // いちばん下まで送ったら、見えている最後の所
  if(window.innerHeight+window.scrollY >= document.documentElement.scrollHeight-4){
    const rc=$("rankCard"); if(rc && rc.style.display!=="none" && rc.getBoundingClientRect().top<window.innerHeight) cur="rankCard";
  }
  setSideCur(cur);
}
function bindSideNav(){
  $("sideNav").addEventListener("click", (e)=>{
    const a=e.target.closest("a[data-sec]"); if(!a) return;
    e.preventDefault();
    land(a.dataset.sec);
  });
}

// ── 表の見出しの写し: ページを送って、本物の見出しが上の帯（と一覧の見出しの段）の下に隠れたときだけ、同じ見出しを帯のすぐ下に出す ──
//   写しの枠は本物の枠と同じ幅・同じ横の位置（横に送ったら写しも同じだけ送る）。左に残す列も、本物と同じ CSS で残る。押せない・読み上げない。
const STICKY_FRAMES = [
  { wrap:()=>document.querySelector("#rankCard .tbl-wrap"), under:()=>document.querySelector("#rankCard .rank-head") },
  { wrap:()=>document.querySelector("#nameSplitPanel .nsp-wrap") },
  { wrap:()=>document.querySelector("#blankNameNote .note-list") },
  { wrap:()=>document.querySelector("#dataGapNote .note-list") },
  { wrap:()=>document.querySelector("#wasteExclNote .note-list") }
];
const _clones = new Map();   // wrap → { box, table, sig }
let _stickyRaf=0;
function stickySync(){ if(_stickyRaf) return; _stickyRaf=requestAnimationFrame(()=>{ _stickyRaf=0; stickyRun(); }); }
function stickyRun(){
  const host=$("stickyClones"); if(!host) return;
  const hdr=$("hdr"); const hb=hdr?hdr.getBoundingClientRect().bottom:0;
  const seen=new Set();
  for(const f of STICKY_FRAMES){
    const wrap=f.wrap(); if(!wrap) continue;
    const table=wrap.querySelector("table"), thead=table && table.tHead;
    if(!thead || !thead.rows.length) continue;
    seen.add(wrap);
    if(!wrap.dataset.stk){ wrap.dataset.stk="1"; wrap.addEventListener("scroll", stickySync, { passive:true }); }
    let line=hb;
    if(f.under){ const u=f.under(); if(u){ const ur=u.getBoundingClientRect(); if(getComputedStyle(u).position==="sticky" && ur.top<=hb+2 && ur.bottom>hb) line=ur.bottom; } }
    const wr=wrap.getBoundingClientRect(), th=thead.getBoundingClientRect();
    const show = wrap.offsetParent!==null && th.top < line-1 && wr.bottom > line + th.height + 4 && wr.top < line;
    let c=_clones.get(wrap);
    if(!show){ if(c) c.box.hidden=true; continue; }
    // 写しを作る（見出しが変わったときだけ作り直す）
    const sig=thead.textContent+"|"+table.className+"|"+Math.round(th.width);
    if(!c || c.sig!==sig){
      if(c) c.box.remove();
      const box=document.createElement("div"); box.className="stk-clone";
      const t=document.createElement("table"); t.className=table.className;
      if(table.id) t.dataset.of=table.id;
      t.appendChild(thead.cloneNode(true));
      box.appendChild(t); host.appendChild(box);
      // 列の幅を本物にそろえる
      const src=thead.rows[0].cells, dst=t.tHead.rows[0].cells;
      for(let i=0;i<src.length && i<dst.length;i++){ const w=src[i].getBoundingClientRect().width+"px"; dst[i].style.width=w; dst[i].style.minWidth=w; dst[i].style.maxWidth=w; }
      t.style.width=th.width+"px";
      c={ box, table:t, sig }; _clones.set(wrap, c);
    }
    c.box.hidden=false;
    c.box.style.top=line+"px";
    c.box.style.left=(wr.left+wrap.clientLeft)+"px";
    c.box.style.width=wrap.clientWidth+"px";
    c.box.scrollLeft=wrap.scrollLeft;
  }
  for(const [w,c] of _clones){ if(!seen.has(w) || !document.body.contains(w)){ c.box.remove(); _clones.delete(w); } }
}
window.addEventListener("scroll", ()=>{ stickySync(); sideNavSync(); guideSpy(); }, { passive:true });
window.addEventListener("resize", stickySync, { passive:true });

// ── はじめ: 地図を作り、アドレスの画面の帯を整えてから、ログインを確かめる ──
buildTrees();
bindHeader();
bindSideNav();
render(initNav());
setTimeout(verCheck, 1500);
PosAuth.start(onReady, gateUI);
