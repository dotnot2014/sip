/**
 * [INPUT]: Joka 的原版 Canvas 渲染器、主题目录、灵感画廊、组合生成器及 Sip 本机字体。
 * [OUTPUT]: 生成原尺寸 PNG；可选字体离线或拉取失败时自动清理失败缓存并回退内嵌霞鹜文楷出图。构建脚本复用同一入口生成模板缩略图。
 * [POS]: 只接收宿主发来的金句。无网络字体，不向页面插入用户文本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { renderPosterCanvas } from "../../../joka-mobile/src/core/renderer";
import { POSTER_THEMES, POSTER_RATIOS, DEFAULT_AUTHOR, DEFAULT_TYPOGRAPHY, DEFAULT_QR_CODE } from "../../../joka-mobile/src/core/themes";

import { CURATED_LOOKBOOK_SHOWCASE, generateLookbookBatch } from "../../../joka-mobile/src/core/lookbookGenerator";

const recipes = new Map();
const featured = {
  "magazine-editorial":"窗畔柔光", "keynote-spotlight":"星际地平", "silk-gallery":"丝绸流体",
  "bauhaus-cobalt":"建筑蓝图", "acid-neon-zine":"孔版双色", "receipt-memo":"深夜小票",
  "calendar-prism":"水磨石历", "dappled-washi":"远山墨韵", "placard-ribbon":"等高地形",
  "chat-grid":"玻璃折光", "sunset-silk":"焦糖余晖",
};
// 让图案铺满画面，避免原卡片遮住光影。
const fullPage = {
  "magazine-editorial":"broadsheet", "keynote-spotlight":"cinema",
  "silk-gallery":"letterpress", "bauhaus-cobalt":"swiss",
  "placard-ribbon":"bookpage", "chat-grid":"swiss",
};
for (const [id,name] of Object.entries(featured)) {
  const preset=CURATED_LOOKBOOK_SHOWCASE.find(r=>r.id==="curated-"+id);
  if(!preset) throw new Error("未找到 Joka 画廊方案 "+id);
  const key = id==="receipt-memo" ? "midnight-slip" : id==="sunset-silk" ? "caramel" : id;
  recipes.set(key,{...preset,name,themeId:fullPage[id] ?? preset.themeId});
}
// 固定组合，保证缩略图、预览和导出使用同一配方。
for(const [seed,theme,background,id,name] of [
  [3,"tategaki","ink-mountain","verse","山水竖笺"],
  [5,"obsidian","sun-halo","halo","日蚀光环"],
  [6,"swiss","risograph-duo","duo","双色印刷"],
  [8,"ticket","peach-aura","stub","桃色票根"],
  [15,"polaroid","lavender-fog","instant","树影相纸"],
]){
  const preset=generateLookbookBatch({filter:"all",seed,batchSize:32})
    .find(r=>r.themeId===theme && r.background.presetId===background);
  if(!preset) throw new Error("未找到 Joka 组合 "+id);
  recipes.set(id,{...preset,name});
}
const fontMap={"lxgw-wenkai":"wenkai","zhuque-fangsong":"zhuque","noto-sans-sc":"sans","noto-serif-sc":"serif","smiley-sans":"smiley"};
const files = {zhuque:"zhuque.woff2",wenkai:"wenkai.ttf",serif:"notoserif.otf",sans:"notosans.otf",smiley:"smiley.ttf"};
const loads = new Map();
function loadFont(id) {
  if (!loads.has(id)) {
    const job = (async () => {
      const face = await new FontFace("Sip" + id, `url("/fonts/${files[id]}")`).load();
      document.fonts.add(face);
    })().catch((err) => {
      if (loads.get(id) === job) loads.delete(id);
      throw err;
    });
    loads.set(id, job);
  }
  return loads.get(id);
}
function loadFontWithTimeout(id, ms) {
  let timer;
  const job = loadFont(id);
  return Promise.race([
    job,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (loads.get(id) === job) loads.delete(id);
        reject(new Error("字体下载超时"));
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
const logo = new Image();
logo.src="/joka/logo.png";
const graphic = new Set(["swiss-poster","acid-zine","swiss","klein","spotlight-card","terminal","receipt-memo","apple-note","chat","vinyl","magazine-cover"]);
const brush = new Set(["washi","letterpress","notebook","calendar","tategaki"]);
const send = payload => window.nsh?.postMessage(JSON.stringify(payload));

async function render(p) {
  const recipe=recipes.get(p.theme);
  const theme=POSTER_THEMES.find(t=>t.id===(recipe?.themeId ?? p.theme));
  const ratio=POSTER_RATIOS.find(r=>r.id===p.ratio);
  let font=files[p.fontId]?p.fontId:(fontMap[recipe?.fontId] ?? (brush.has(theme.id)?"wenkai":graphic.has(theme.id)?"sans":"serif"));
  let fallbackFont=false;
  try {
    await (font==="wenkai"?loadFont(font):loadFontWithTimeout(font,8500));
  } catch (err) {
    if(font==="wenkai") throw err;
    font="wenkai";
    fallbackFont=true;
    await loadFont("wenkai");
  }
  if(p.showLogo) await logo.decode();
  const orig=p.quoteOrig.trim(), zh=p.quoteZh.trim();
  const text=[orig,zh!==orig?zh:""].filter(Boolean).join("\n\n");
  const n=Array.from(text).length;
  const short=n<=24;
  const latin=short && /^[\x20-\x7e\s]+$/.test(text);
  const typography={...DEFAULT_TYPOGRAPHY,exportScale:1,
    showAttribution:true,showKicker:!!p.showTitle,
    fontScale:latin?2.32:short?1.8:n<65?1.43:1.2,
    lineHeight:short?1.32:1.68,
    letterSpacing:latin?-1:0.5,
    decorMarkStyle:graphic.has(theme.id)?"none":"theme",
    ...(recipe && {
      background:recipe.background,lightOverlay:recipe.lightOverlay,
      highlightStyle:recipe.highlightStyle,dropCap:!!recipe.dropCap && !short,
      paperStack:!!recipe.paperStack,paperTexture:recipe.paperTexture ?? "auto",
      cardSurface:recipe.cardSurface ?? "theme",cardRadius:recipe.cardRadius ?? "theme",
      framePresentation:recipe.framePresentation ?? "flat",
    }),
    bookmarkRibbon:false,panguSpacing:false,
  };
function wrapCanvasText(ctx, text, maxWidth) {
  const lines = [];
  for (const para of String(text || "").split(/\r?\n/)) {
    let cur = "";
    for (const ch of para) {
      const next = cur + ch;
      if (ctx.measureText(next).width > maxWidth && cur) {
        lines.push(cur);
        cur = ch === " " ? "" : ch;
      } else {
        cur = next;
      }
    }
    lines.push(cur);
  }
  return lines;
}

function drawFadedBlock(ctx, text, x, y, maxWidth, fontSpec, lineHeight, color, direction) {
  ctx.save();
  ctx.font = fontSpec;
  const lines = wrapCanvasText(ctx, text, maxWidth).slice(0, 4);
  const blockH = Math.max(lineHeight, lines.length * lineHeight);
  const off = document.createElement("canvas");
  off.width = Math.max(1, Math.ceil(maxWidth + 8));
  off.height = Math.max(1, Math.ceil(blockH + 16));
  const octx = off.getContext("2d");
  octx.font = fontSpec;
  octx.fillStyle = color;
  octx.textBaseline = "top";
  lines.forEach((ln, idx) => octx.fillText(ln, 0, idx * lineHeight));
  octx.globalCompositeOperation = "destination-in";
  const grad = octx.createLinearGradient(0, 0, 0, blockH);
  if (direction === "in") {
    grad.addColorStop(0, "rgba(0,0,0,0.06)");
    grad.addColorStop(0.5, "rgba(0,0,0,0.46)");
    grad.addColorStop(1, "rgba(0,0,0,0.92)");
  } else {
    grad.addColorStop(0, "rgba(0,0,0,0.92)");
    grad.addColorStop(0.5, "rgba(0,0,0,0.46)");
    grad.addColorStop(1, "rgba(0,0,0,0.06)");
  }
  octx.fillStyle = grad;
  octx.fillRect(0, 0, off.width, off.height);
  ctx.globalAlpha = 0.42;
  ctx.drawImage(off, x, y);
  ctx.restore();
  return blockH;
}

function renderContextualQuoteCard(p, theme, fontFamily, ratio) {
  const width = 1080;
  const ratioMap = { "3:4": 1440, "4:5": 1350, "1:1": 1080 };
  const height = ratioMap[ratio?.id] || 1440;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  const outerBg = theme?.palette?.outer || theme?.background || "#F3EFE8";
  const cardBg = theme?.palette?.card || theme?.surface || (theme?.isDark ? "#18191E" : "#FBF9F5");
  const ink = theme?.palette?.text || (theme?.isDark ? "#EAE2D3" : "#22201C");
  const accent = theme?.palette?.accent || "#C85A27";

  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, outerBg);
  bgGrad.addColorStop(1, theme?.isDark ? "#0F1014" : "#E8E1D6");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  const margin = 76;
  const cardX = margin;
  const cardY = margin;
  const cardW = width - margin * 2;
  const cardH = height - margin * 2;

  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.12)";
  ctx.shadowBlur = 42;
  ctx.shadowOffsetY = 18;
  ctx.fillStyle = cardBg;
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, 24);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = theme?.isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(cardX + 1, cardY + 1, cardW - 2, cardH - 2, 24);
  ctx.stroke();

  const padX = 86;
  const innerX = cardX + padX;
  const innerW = cardW - padX * 2;
  let y = cardY + 96;

  // Opening quote mark & subtle date
  ctx.save();
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.52;
  ctx.font = `400 108px Georgia, serif`;
  ctx.textBaseline = "top";
  ctx.fillText("“", innerX - 6, y - 34);
  ctx.restore();

  const now = new Date();
  const dateStr = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, "0")}.${String(now.getDate()).padStart(2, "0")}`;
  ctx.save();
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.34;
  ctx.font = `400 26px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText(dateStr, innerX + innerW, y + 6);
  ctx.restore();

  y += 96;
  const before = String(p.contextBefore || "").trim();
  const after = String(p.contextAfter || "").trim();
  const orig = String(p.quoteOrig || "").trim();
  const zh = String(p.quoteZh || "").trim();
  const mainText = [orig, zh && zh !== orig ? zh : ""].filter(Boolean).join("\n\n");

  const mainFontSize = mainText.length < 48 ? 50 : mainText.length < 110 ? 42 : 36;
  const mainLH = Math.round(mainFontSize * 1.68);
  const ctxFontSpec = `400 30px "${fontFamily}", serif`;
  const mainFontSpec = `400 ${mainFontSize}px "${fontFamily}", serif`;

  // Measure vertically to center comfortably in card
  ctx.font = mainFontSpec;
  const mainLines = wrapCanvasText(ctx, mainText, innerW);
  const maxMainLines = Math.max(4, Math.floor((cardH - 420) / mainLH));
  const clippedMain = mainLines.slice(0, maxMainLines);

  if (before) {
    const h = drawFadedBlock(ctx, before, innerX, y, innerW, ctxFontSpec, 48, ink, "in");
    y += h + 34;
  }

  ctx.save();
  ctx.fillStyle = ink;
  ctx.font = mainFontSpec;
  ctx.textBaseline = "top";
  clippedMain.forEach((ln, idx) => ctx.fillText(ln, innerX, y + idx * mainLH));
  ctx.restore();
  y += clippedMain.length * mainLH;

  if (after) {
    y += 34;
    drawFadedBlock(ctx, after, innerX, y, innerW, ctxFontSpec, 48, ink, "out");
  }

  // Footer colophon hairline
  const footerY = cardY + cardH - 160;
  ctx.save();
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.12;
  ctx.fillRect(innerX, footerY, innerW, 1.5);
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.78;
  ctx.fillRect(innerX, footerY - 0.5, 48, 3);
  ctx.restore();

  const bookLabel = p.episodeTitle || "";
  const subLabel = [p.showTitle, p.timeLabel].filter(Boolean).join(" · ");
  ctx.save();
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.9;
  ctx.font = `600 32px "${fontFamily}", serif`;
  ctx.textBaseline = "top";
  ctx.fillText(bookLabel.slice(0, 26), innerX, footerY + 34);
  if (subLabel) {
    ctx.globalAlpha = 0.48;
    ctx.font = `400 24px "${fontFamily}", sans-serif`;
    ctx.fillText(subLabel.slice(0, 38), innerX, footerY + 80);
  }
  ctx.restore();

  // Seal stamp (no harsh white box)
  const sealW = 92;
  const sealH = 44;
  const sealX = innerX + innerW - sealW;
  const sealY = footerY + 42;
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.65;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(sealX, sealY, sealW, sealH, 6);
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.9;
  ctx.font = `500 24px "${fontFamily}", serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("细品", sealX + sealW / 2, sealY + sealH / 2 + 1);
  ctx.restore();

  return canvas;
}

  const author={...DEFAULT_AUTHOR,enabled:p.showLogo,name:"Sip",showDate:false};
  const url=/^https?:\/\//.test(p.shareUrl)?p.shareUrl:"";
  if(p.showContext && (String(p.contextBefore||"").trim() || String(p.contextAfter||"").trim())) {
    const canvas=renderContextualQuoteCard(p,theme,"Sip"+font,ratio);
    canvas.dataset.fallbackFont=fallbackFont?"1":"";
    return canvas;
  }
  const res=renderPosterCanvas({
    text, attribution:[p.episodeTitle,p.timeLabel].filter(Boolean).join("   ·   "), kicker:p.showTitle,
  }, theme, {family:"Sip"+font,weight:graphic.has(theme.id)?700:400,sans:font==="sans"||font==="smiley"}, ratio, typography,
    {author,avatarImage:p.showLogo?logo:null,qrCode:{...DEFAULT_QR_CODE,enabled:!!url,content:url}});
  if(res.truncated) throw new Error("文字太长，请缩短选段或调整比例");
  res.canvas.dataset.fallbackFont=fallbackFont?"1":"";
  return res.canvas;
}
window.sipJoka = {render,themes:POSTER_THEMES.map(({id,name})=>({id,name})).concat(Array.from(recipes,([id,r])=>({id,name:r.name})))};
window.addEventListener("message", async e=>{
  if(e.source && e.source!==window)return;
  const job=typeof e.data==="string"?JSON.parse(e.data):e.data;
  if(!job || job.type!=="render")return;
  try {
    const canvas=await render(job.payload);
    send({type:"png",ticket:job.ticket,width:canvas.width,height:canvas.height,dataUri:canvas.toDataURL("image/png"),fallbackFont:canvas.dataset.fallbackFont==="1"});
  } catch(err) {send({type:"failed",ticket:job.ticket,message:String(err.message||err)});}
});
send({type:"ready"});
