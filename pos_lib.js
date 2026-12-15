// POS総合分析 単品分析（段1）— 画面と裏の作業役（pos_worker.js）が同じ物を使う小さな部品
//   CSV の読み方・コードのそろえ方・商品名のゆれの振り分けを、1か所に置く（読み方を二重に持たない）
/* exported parseCsv, normCode, canonItem, nsSplitByDept */
"use strict";

// CSV → 行（見出しの名前で引ける物）の並び。
//   引用符（"）を正しく読む: 値の中のコンマ・改行・"" をそのまま字として扱う（前の画面は値の途中で切れていた）。
//   引用符の無い行は速い道（split）で読む。列が足りない行は、その列を undefined のまま（前の画面と同じ）。
function parseCsv(text){
  const s = String(text == null ? "" : text);
  const n = s.length;
  let i = (s.charCodeAt(0) === 0xFEFF) ? 1 : 0;
  let head = null;
  const out = [];
  let q0 = -2;   // 次の引用符の場所（-1＝もう無い）。行ごとに探し直すと、引用符の無い大きな束で、残り全部を毎行なめて止まる（行数×字数）
  while(i < n){
    let fields;
    let nl = s.indexOf("\n", i);
    if(nl < 0) nl = n;
    if(q0 !== -1 && q0 < i) q0 = s.indexOf('"', i);
    if(q0 < 0 || q0 > nl){
      let line = s.slice(i, nl);
      if(line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);
      i = nl + 1;
      if(line === "") continue;
      fields = line.split(",");
    }else{
      fields = [];
      let f = "", q = false, j = i;
      for(; j < n; j++){
        const ch = s.charCodeAt(j);
        if(q){
          if(ch === 34){ if(s.charCodeAt(j + 1) === 34){ f += '"'; j++; } else q = false; }
          else f += s[j];
        }else if(ch === 34) q = true;
        else if(ch === 44){ fields.push(f); f = ""; }
        else if(ch === 10) break;
        else if(ch !== 13) f += s[j];
      }
      fields.push(f);
      i = j + 1;
      if(fields.length === 1 && fields[0] === "") continue;
    }
    if(!head){ head = fields.map(h => h.trim()); continue; }
    const o = {};
    for(let k = 0; k < head.length; k++) o[head[k]] = fields[k];
    out.push(o);
  }
  return out;
}

function normCode(c){ return String(c == null ? "" : c).trim(); }
// 先頭ゼロ除去で正規化（廃棄12桁⇔マスタ13桁の桁ズレ吸収）
const _canonMemo = new Map();   // コードの種類の数だけ覚える（同じ答え・毎行の置き換えを省く）
function canonItem(c){
  const k = c == null ? "" : String(c);
  let v = _canonMemo.get(k);
  if(v === undefined){ v = normCode(k).replace(/^0+/, "") || "0"; if(_canonMemo.size > 200000) _canonMemo.clear(); _canonMemo.set(k, v); }
  return v;
}

// NAME_SPLIT_DEPT_V1（2026-11-02・PO 10/30「選択している部門だけに絞られるように」）
//   部門は、画面が ① 部門の選択肢を作っているのと同じ商品マスタの段（hierCodesOfMaster の 1 段目）で引く。
//   部門ごとに、数（商品コードの数）と、表に出す先頭 max 件分の行を分ける。
//   max を超えても、もう入れた商品の別の名前は入れる（NAME_SPLIT_TABLE_V1 と同じ決まり）。行は表に使う 4 列だけ返す。
function nsSplitByDept(rows, dm, max){
  const all = new Set(), acc = {};
  for(const x of (rows || [])){
    if(!x || !x.item_code || !x.store_code) continue;
    all.add(x.item_code);
    const d = (dm && dm[canonItem(x.item_code)]) || "";
    const o = acc[d] || (acc[d] = { items:new Set(), keep:new Set(), kc:new Set(), rows:[] });
    o.items.add(x.item_code);
    const k = x.item_code + "\u0001" + x.item_name;
    if(!o.keep.has(k)){ if(o.keep.size >= max && !o.kc.has(x.item_code)) continue; o.keep.add(k); o.kc.add(x.item_code); }
    o.rows.push({ item_code:x.item_code, item_name:x.item_name, store_code:x.store_code, last_date:x.last_date });
  }
  const depts = {};
  for(const d in acc) depts[d] = { n:acc[d].items.size, rows:acc[d].rows };
  return { n:all.size, depts:depts };
}
