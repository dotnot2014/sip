/**
 * [INPUT]: 独立正文范围、人工复核的书目信息和四组实际保存的 Markdown。
 * [OUTPUT]: 按页输出正文片段、代码、导航残留、署名、日期和计时的对照。
 * [POS]: 只读回放结果。失败页面计零。不能把代理指标解释成准确率。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { marked } from "marked";
import { parseHTML } from "linkedom";
import fs from "node:fs";

const folder=process.argv[2];
const read = file=>fs.readFileSync(folder+"/"+file+".jsonl","utf8").trim().split("\n").map(s=>JSON.parse(s));
const ids = new Set(JSON.parse(fs.readFileSync("corpus.json")).map(r=>r.id));
const refs=read("ref").filter(r=>ids.has(r.id));
if (new Set(refs.map(r=>r.id)).size !== ids.size || refs.length !== ids.size) throw Error("样本缺失或重复");
const compact=s=>s.normalize("NFKC").replace(/[\s\p{Cf}]/gu,"");
const code=s=>s.replace(/\r\n/g,"\n").trim();
const authors=s=>s.toLowerCase().split(/,|;| & | and |、/).map(compact).filter(Boolean).sort().join("|");
const round=n=>Math.round(n*1000)/1000;
const avg=a=>a.length?round(a.reduce((a,b)=>a+b,0)/a.length):null;
const arms=["old","sip","plus","wx"];
const results=[];
for (const arm of arms) {
  const saved=new Map(read(arm+"/saved").map(r=>[r.id,r]));
  for (const r of refs) {
    const row=saved.get(r.id);
    if (!row) throw Error("缺少结果 "+r.id);
    const [,fm="",body=""]=(row.md||"").match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)||[];
    if(row.md && !body) throw Error("不能读取正文 "+r.id);
    const field=re=>{const m=fm.match(re);return m?JSON.parse(m[1]):""};
    const author=field(/^author:\n  - (".*")$/m),date=field(/^published: (".*")$/m);
    const html=marked.parse(body);
    const doc=parseHTML("<html><body>"+html+"</body></html>").document;
    const visible=compact(doc.body.textContent);
    // 每页等权。均匀抽取至多 80 段。目录独立计算链接文字。
    const text=compact(r.text);
    const chunks=[];
    for(let i=0;i+32<=text.length;i+=Math.max(32,Math.ceil(text.length/80)))chunks.push(text.slice(i,i+32));
    const exact=new Map();
    for (const p of doc.querySelectorAll("pre")) {
      const s=code(p.textContent);
      exact.set(s,(exact.get(s)||0)+1);
    }
    const hits=r.code.filter(raw=>{
      const s=code(raw), n=exact.get(s)||0;
      if (n) exact.set(s,n-1);
      return n>0;
    }).length;
    const names=new Set([...doc.querySelectorAll("a")].map(a=>compact(a.textContent)));
    const linkLabels=[...new Set(r.links.map(compact).filter(s=>s.length>=3))];
    const day=date.slice(0,10);
    const savedLinks=new Set([...doc.querySelectorAll("a[href]")].map(a=>{
      try { return new URL(a.getAttribute("href"),r.url).href+"|"+a.textContent.replace(/\s/g,""); }
      catch { return ""; }
    }));
    results.push({arm,id:r.id,url:r.url,kind:r.kind,split:r.split,scope:r.scope,replace:r.replace,ok:!!row.md,
      err:row.error||"",text:avg(chunks.map(s=>Number(visible.includes(s)))),code:r.code.length,hits,
      nav:r.nav.filter(s=>savedLinks.has(s)).length,updatedOnly:!!r.updatedOnly,links:avg(linkLabels.map(s=>Number(names.has(s)))),
      author, day,authorOK:r.author?Number(authors(author)===authors(r.author)):null,dateOK:r.date?Number(day===r.date):null,
      ms:round(row.ms),wxMs:round(r.wxMs)});
  }
}
fs.writeFileSync(folder+"/results.json",JSON.stringify(results,null,2));
for(const subset of ["all","primary","development","holdout","supplement","index","replace","blog","docs","rendered"]) {
  for(const arm of arms) {
    const a=results.filter(r=>r.arm===arm&&(subset==="all"||subset==="primary"&&r.split!=="supplement"||r.split===subset||r.kind===subset||subset==="replace"&&r.replace));
    const sum=k=>a.reduce((s,r)=>s+r[k],0);
    const f=k=>a.filter(r=>r[k]!=null).map(r=>r[k]);
    console.log(subset,arm,a.length,sum("ok"),avg(f("text")),sum("hits")+"/"+sum("code"),a.filter(r=>r.nav).length,avg(f("links")),sum("authorOK")+"/"+f("authorOK").length,sum("dateOK")+"/"+f("dateOK").length);
  }
}
