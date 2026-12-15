// 裏の作業役（Web Worker・同じ置き場のファイル）。重い読み分け（商品名のゆれ 15万行）を画面の外で行う。
//   窓口（GAS）とは話さない＝札（トークン）は持たない・受け取らない。受け取るのは、画面が読み終えた CSV の字だけ。
"use strict";
importScripts("pos_lib.js" + (self.location.search || ""));   // 画面と同じ版（?v=）の部品を読む
self.onmessage = function(e){
  const m = e.data || {};
  try{
    if(m.kind === "names"){
      self.postMessage({ id:m.id, ok:true, data:nsSplitByDept(parseCsv(m.text), m.dmap, m.max) });
    }else{
      self.postMessage({ id:m.id, ok:false, error:"unknown kind" });
    }
  }catch(err){ self.postMessage({ id:m.id, ok:false, error:String((err && err.message) || err) }); }
};
