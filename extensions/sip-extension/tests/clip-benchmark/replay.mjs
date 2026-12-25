/**
 * [INPUT]: 固定版本插件、当前插件、公开网页快照和独立的正文选择器。
 * [OUTPUT]: 用隔离 Chromium 生成四组剪藏请求，记录原句、代码和多余导航。
 * [POS]: 只在离线评测中加载 Webxtract。网页脚本和外部请求均禁用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { buildSync } from "esbuild";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";
import fs from "node:fs";
import { extract } from "webxtract";
import { resolve } from "node:path";

const dir = resolve(process.argv[2]);
const input = JSON.parse(fs.readFileSync("corpus.json"));
const base = "d2ba6d1574ab7dc0bb515f3d778902e0e66b2188";
const file = "extensions/sip-extension/src/lib/bilingualExporter.ts";
const old = execFileSync("git", ["show", base + ":" + file], {encoding:"utf8"});
const current = fs.readFileSync("../../src/lib/bilingualExporter.ts", "utf8");
function bundle(source, globalName) {
  return buildSync({stdin:{contents:source,loader:"ts",resolveDir:resolve("../../src/lib")},
    globalName, bundle:true, write:false, format:"iife"}).outputFiles[0].text;
}
const source = bundle(old, "beforeSip") + "\n" + bundle(current, "afterSip");
const browser = await chromium.launch({executablePath:process.env.CHROME,headless:true});
try {
  const page = await browser.newPage({serviceWorkers:"block",javaScriptEnabled:false});
  let html;
  await page.route("**/*", r => r.request().isNavigationRequest() && r.request().frame() === page.mainFrame()
    ? r.fulfill({body:html,contentType:"text/html; charset=utf-8",headers:{"Content-Security-Policy":"default-src 'none'; base-uri 'self'"}})
    : r.abort());
  if (new Set(input.map(r=>r.url)).size !== input.length || new Set(input.map(r=>r.sha256)).size !== input.length) {
    throw Error("存在重复网址或重复快照");
  }
  const names = ["old","sip","plus","wx"];
  for (const n of names) fs.mkdirSync(dir+"/"+n);
  for (const row of input) {
    const {id,url,selector} = row;
    const bytes = fs.readFileSync(dir+"/pages/"+id+".html");
    html = new TextDecoder(row.encoding || "utf-8", {fatal:true}).decode(bytes);
    const sha = createHash("sha256").update(bytes).digest("hex");
    if (sha !== row.sha256 && !process.env.ALLOW_NEW) throw Error("快照有变化 "+id);
    await page.goto(url,{waitUntil:"domcontentloaded"});
    await page.evaluate(source+"\nvoid 0");
    const data = await page.evaluate(selector => {
      const before = beforeSip.buildCleanBilingualHtml("original");
      const after = afterSip.buildCleanBilingualHtml("original");
      const root = document.querySelector(selector);
      if (!root) return {missing:true};
      const clean = root.cloneNode(true);
      clean.querySelectorAll("nav,aside,footer,script,style,form,noscript,button,[hidden],[aria-hidden=true],.comments,#comments,.related,.nosearch").forEach(n=>n.remove());
      for (const node of clean.querySelectorAll("pre > code")) {
        const rows = [...node.querySelectorAll(":scope > .cm-line")];
        if (rows.length && rows.length === node.children.length) node.textContent = rows.map(el=>el.textContent).join("\n");
      }
      const blocks = s => [...clean.querySelectorAll(s)].map(n=>n.textContent.trim()).filter(Boolean);
      const linkKey = n => n.href+"|"+n.textContent.replace(/\s/g,"");
      const kept = new Set([...clean.querySelectorAll("a[href]")].map(linkKey));
      const nav = [...document.querySelectorAll("nav a[href],aside a[href],footer a[href]")]
        .filter(n=>n.textContent.trim().length>=3).map(linkKey).filter(s=>!kept.has(s));
      const meta = {
        excerpt: document.querySelector('meta[name="description"]')?.content || document.querySelector('meta[property="og:description"]')?.content || "",
        siteName: document.querySelector('meta[property="og:site_name"]')?.content ?? location.hostname
      };
      return {before:{...before,...meta},after:{...after,...meta,author:after.author||undefined},text:clean.textContent,code:blocks("pre"),
        links:blocks("a[href]"),nav:[...new Set(nav)],heading:clean.querySelector("h1")?.textContent};
    },selector);
    if (data.missing) throw Error("找不到标注的正文范围 "+id);
    const {before,after,...ref} = data;
    const start = performance.now();
    let w = {};
    try { w=await extract(html,{url,formats:["text","markdown","html"]}); }
    catch(e) { console.log("WX_ERROR",id,e.message); }
    const wxMs=performance.now()-start;
    const wx = {url,title:w.title||url,author:w.authors?.join(", "),published:w.publishedAt,
      html:w.html,markdown:w.markdown,clipScope:"article"};
    // -- 仅对无范围且判为文章的网页试用候选。作者与日期仅补空缺。 --
    const replace = !after.clipScope && w.isArticle && w.isArticleConfidence>=0.8 && !!w.markdown?.trim();
    const plus = {...after,author:after.author||wx.author,published:after.published||w.publishedAt,
      ...(replace?{markdown:w.markdown}: {})};
    for (const [i,doc] of [before,after,plus,wx].entries()) {
      fs.appendFileSync(dir+"/"+names[i]+"/requests.jsonl",JSON.stringify({...doc,id,url,openInSip:false})+"\n");
    }
    fs.appendFileSync(dir+"/ref.jsonl",JSON.stringify({...row,sha256:sha,...ref,wxMs,replace,scope:!!after.clipScope})+"\n");
    console.log(id,ref.text.length,ref.code.length,after.clipScope||"-",replace);
  }
} finally { await browser.close(); }
