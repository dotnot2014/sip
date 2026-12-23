/**
 * [INPUT]: WebKit 提供字形、贴图和字幕位置。video_stage_contrast 复查图注。video_stage_lettering 复测移动题注。video_stage_trace 复查静止对照曲线。video_stage_text 复测投影和标牌分组。Rust 提供采样时刻与字幕安全区。
 * [OUTPUT]: 按实际透明度记录遮挡。报告错误、纹理灰底和持续叠字。按口播核对行名。按实测字幕复核移动题注、单块与并排标牌轨迹、文字配色、位置、时机和投影方向。
 * [POS]: 顶角优先借用原片字色。图注共用剩余取色次数。下角核对填字前后的底图。投影、标牌与入镜复测共享帧数预算，不取色。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
({ times, width, height, safe }, contrast, lettering) => {
  const issues = [], labels = [], failed = [], inks = [];
  let fatal = false;
  const result = () => JSON.stringify({ fatal, issues: issues.slice(0, 8), failed, labels, inks });
  if (window.__sipStageMissingSeek || typeof window.__sipVideoSeek !== "function") {
    fatal = true;
    // 本地 WebKit 把脚本错误隐藏为 Script error。仅解析作者的内联脚本，不调用函数。
    for (const script of globalThis.document?.scripts ?? []) {
      if (script.src || script.id?.startsWith("sip-") ||
          (script.type && !/^(text|application)\/(java|ecma)script$/i.test(script.type))) continue;
      const code = script.textContent ?? "";
      try {
        new Function(code);
      } catch (e) {
        if (e instanceof SyntaxError) {
          issues.push("时间轴载入前脚本解析失败。请先修复 SyntaxError " + e.message.slice(0, 160));
        }
      }
      // 声明提升会使同一作用域先前的 document.getElementById 等调用失败。
      for (const name of ["document", "window"]) {
        if (new RegExp("\\bfunction\\s+" + name + "\\s*\\(").test(code) && code.includes(name + ".")) {
          issues.push("请检查同名绘图函数 " + name + " 是否遮蔽了浏览器对象，必要时改名并同步所有调用。");
        }
      }
      if (issues.length >= 8) break;
    }
    if (!issues.length) issues.push("缺少时间轴函数 window.__sipVideoSeek(t)");
    return result();
  }
  delete window.__sipVideoSeek.previewInks;

  // 有些舞台先画入离屏画布，再把整帧拷贝到主画布。只传递实际合成的文字。
  const proto = window.CanvasRenderingContext2D?.prototype;
  const originals = new Map();
  let ink, boxes, tiles;

  // 物体用透明贴图缓存。未裁切的混合纹理会把整块透明底染成等透明度的灰色噪点。
  // 仅预检时读缩略图，保留渲染原样。读不到像素时跳过。
  let probe, reads = 0, matteAt;
  const maxReads = 12;
  const sightings = new WeakMap();
  function hasTextureMatte(src) {
    const n = 32;
    if (!probe) {
      const thumb = document.createElement("canvas");
      thumb.width = thumb.height = n;
      probe = thumb.getContext("2d", { willReadFrequently: true });
      probe.imageSmoothingEnabled = false;
      probe.globalCompositeOperation = "copy";
    }
    originals.get("drawImage").call(probe, src, 0, 0, n, n);
    const data = probe.getImageData(0, 0, n, n).data;
    let opaque = 0, edge = 0, gray = 0, low = 255, high = 0, alpha;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const i = 4 * (y * n + x);
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
      if (a >= 250) opaque++;
      if (Math.min(x, y, n - 1 - x, n - 1 - y) >= 3) continue;
      edge++;
      if (a < 64 || a > 240 || Math.max(r, g, b) - Math.min(r, g, b) > 10) continue;
      alpha ??= a;
      if (Math.abs(a - alpha) > 2) continue;
      gray++;
      low = Math.min(low, r);
      high = Math.max(high, r);
    }
    // 排除透明边、纯色衬板、渐隐阴影和全幅颗粒层。
    return opaque >= n * n * 0.12 && gray >= edge * 0.85 && high - low >= 50;
  }

  function inspectTile(ctx, args) {
    const dst = ctx.canvas;
    const [src, x, y] = args;
    if (matteAt !== undefined || reads >= maxReads || !dst.isConnected || args.length === 9 ||
        src?.localName !== "canvas" || src.isConnected || ctx.globalAlpha < 0.55 ||
        ctx.globalCompositeOperation !== "source-over" || !ctx.getTransform) return;
    const m = ctx.getTransform();
    if (m.b || m.c || m.a <= 0 || m.d <= 0) return;
    const left = x * m.a + m.e, top = y * m.d + m.f;
    const w = (args[3] ?? src.width) * m.a, h = (args[4] ?? src.height) * m.d;
    const area = w * h / (dst.width * dst.height);
    if (!(area >= 0.03 && area < 0.9) || left + w <= 0 || top + h <= 0 ||
        left >= dst.width || top >= dst.height) return;
    if (!tiles.has(dst)) tiles.set(dst, new Set());
    if (tiles.get(dst).size < maxReads) tiles.get(dst).add(src);
  }

  // ---- 固定角标 ----
  // 确认镜号与预检采样一一对应。故障复查会在末尾追加一个时刻。
  let cues = [];
  try {
    const list = JSON.parse(document.getElementById("sip-video-cues")?.textContent || "[]");
    if (Array.isArray(list) && list.length > 1 && list.length + 1 >= times.length &&
        list.every((c, i) => c.startSec <= times[i] && times[i] < c.endSec)) cues = list;
  } catch {}
  const lines = lettering({times,width,height,safe},cues);
  const corners = [], notes = [], legends = [], maxSamples = 64;
  const entrances = [], anchors = [], collisions = [], mirrored = [], plates = [];
  let tracking = false, reflected = false;
  const safeTop = 1 - (safe || 0) / height;
  let samples = 0, strokes, checking, scan;
  // 线性亮度加常数，商即为对比度。只读字形矩形，不把整张画布拷到 CPU。
  const linear = x => x <= 10 ? x / 3294.6 : ((x / 255 + .055) / 1.055) ** 2.4;
  const light = (r,g,b) => .05 + .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
  const ratio = (a,b) => Math.max(a/b, b/a);
  function sampleCorner(ctx, args, m, box) {
    const {width, height} = ctx.canvas;
    const {w, h, x, y} = box;
    const side = Math.min(width, height);
    const from = ctx.fillStyle;
    const upper = y + h/2 <= .12 * height;
    if (samples >= maxSamples || args.length !== 3 || args[0] !== box.text ||
        box.text.length > 48 || !/\p{L}.*\p{L}/u.test(box.text) || m.b || m.c ||
        ctx.globalAlpha !== 1 || !/^#[\da-f]{6}$/i.test(from) ||
        (ctx.filter && ctx.filter !== "none") || (ctx.shadowColor && ctx.shadowColor !== "rgba(0, 0, 0, 0)") ||
        h < .014 * side || h > .045 * side || w > .38 * width ||
        (x - w/2 > .15 * width && x + w/2 < .85 * width)) return;
    // 下角只收贴边对齐的短注。避开中央图表、字幕区和整组排版。
    const edge = x < width/2 ? -1 : 1;
    if (upper && checking) return;
    if (!upper && (!Number.isFinite(args[1]) || !Number.isFinite(args[2]) ||
        y - h/2 < height*2/3 || y + h/2 > safeTop*height ||
        w > width*.22 || w > h*12 || ctx.textAlign !== (edge < 0 ? "left" : "right"))) return;
    const rgb = from.slice(1).match(/../g).map(v => parseInt(v,16));
    const fg = light(...rgb);
    // 保留强调色与中间调，只接受接近纸色或墨色的两端。
    if (Math.max(...rgb) - Math.min(...rgb) > 64 || (fg > .15 && fg < (upper ? .75 : .55))) return;
    const l = Math.floor(x - w/2), t = Math.floor(y - h/2);
    const dx = Math.ceil(x + w/2) - l, dy = Math.ceil(y + h/2) - t;
    if (l < 0 || t < 0 || l+dx > width || t+dy > height || dx*dy > 65536) return;
    const slot = {width, height, x:args[1]*m.a+m.e, y:args[2]*m.d+m.f, sx:m.a, sy:m.d,
      font:ctx.font, align:ctx.textAlign, baseline:ctx.textBaseline};
    const mark = {slot, key:JSON.stringify(slot), text:box.text, from, fg};
    if (!upper) {
      const note = {...mark, edge, l, t, w:dx, h:dy};
      if (checking && ctx.canvas === checking.canvas && sameNote(note, checking)) {
        note.patch = marginPixels(ctx, note);
      }
      return note;
    }
    samples++;
    const data = ctx.getImageData(l, t, dx, dy).data;
    const bg = [];
    for (let j = 0; j < 6; j++) for (let i = 0; i < 20; i++) {
      const k = 4 * (Math.floor((j+.5)*dy/6)*dx + Math.floor((i+.5)*dx/20));
      if (data[k+3] !== 255) return;
      bg.push(light(data[k],data[k+1],data[k+2]));
    }
    return {...mark, bg};
  }

  // 字色和画笔都可以控制渐隐。描边按描边色判断，不能借用上一笔填色。
  function opacityOf(ctx, name) {
    const color = name === 'fillText' ? ctx.fillStyle : name === 'strokeText' ? ctx.strokeStyle : null;
    const alpha = typeof color === 'string' && /^rgba\(.+,\s*([\d.]+)\)$/i.exec(color);
    return ctx.globalAlpha * (alpha ? Number(alpha[1]) : 1);
  }

  // 只量直绘的实字。离屏贴图经过裁切，不能沿用原坐标。
  function measure(ctx, args, text) {
    const canvas = ctx.canvas;
    if ((!safe && !cues.length) || !canvas.isConnected || !text || !ctx.getTransform || !ctx.measureText ||
        boxes.get(canvas)?.length >= 64 || ctx.globalCompositeOperation !== "source-over") return;
    const color = ctx.fillStyle;
    if (typeof color !== "string") return;
    const [str, x, y, limit] = args;
    const m = ctx.getTransform();
    if (m.a*m.d < 0 && (m.b || m.c)) reflected = true;
    // 大幅旋转或倾斜的装饰字没有可靠的横排边界。
    if (!(m.a > 0 && m.d > 0) || Math.abs(m.b) > m.a * 0.18 || Math.abs(m.c) > m.d * 0.3) return;
    const glyph = ctx.measureText(str);
    const scale = limit === undefined ? 1 : Math.min(1, limit / glyph.width);
    const w = (glyph.actualBoundingBoxRight + glyph.actualBoundingBoxLeft) * scale;
    const h = glyph.actualBoundingBoxAscent + glyph.actualBoundingBoxDescent;
    if (!(w > 0 && h > 0)) return;
    const cx = Number(x) - glyph.actualBoundingBoxLeft * scale + w / 2;
    const cy = Number(y) - glyph.actualBoundingBoxAscent + h / 2;
    if (!boxes.has(canvas)) boxes.set(canvas, []);
    const box = {
      text, x: m.a * cx + m.c * cy + m.e, y: m.b * cx + m.d * cy + m.f,
      w: m.a * w, h: m.d * h,
    };
    boxes.get(canvas).push(box);
    if (!tracking && !scan && !checking) lines.mark(ctx,args,m,box,glyph);
    if (scan) {
      scan(ctx, args, m, box);
      return;
    }
    if (tracking) window.__sipVideoSeek.plateProbe?.active.get(ctx)?.marks.push(box);
    if (safe && !tracking && m.f>canvas.height*.6 && m.f<canvas.height*1.2 &&
        m.e>=canvas.width*.05 && m.e<=canvas.width*.95 && box.h>=canvas.height*.015 &&
        Math.abs(box.y-m.f)<canvas.height*.115 && ctx.globalAlpha===1) box.lowOrigin = true;
    if (!tracking && cues.length) {
      try { box.corner = sampleCorner(ctx, args, m, box); } catch {}
    }
    const top = box.y + box.h/2 <= canvas.height*.12 &&
      (box.x-box.w/2 <= canvas.width*.15 || box.x+box.w/2 >= canvas.width*.85);
    if (tracking || (cues.length && !checking)) {
      const side = Math.min(canvas.width,canvas.height);
      if (args.length !== 3 || str !== text || text.length > 24 || !/\p{L}.*\p{L}/u.test(text) ||
          /\p{N}/u.test(text) || !/^#[\da-f]{6}$/i.test(color) || m.b || m.c ||
          box.h < .015*side || box.h > .055*side || box.w > .32*canvas.width ||
          (ctx.filter && ctx.filter !== 'none') || (ctx.shadowColor && ctx.shadowColor !== 'rgba(0, 0, 0, 0)')) return;
      box.from = color;
      box.slot = {width:canvas.width,height:canvas.height,sx:m.a,sy:m.d,font:ctx.font,
        align:ctx.textAlign,baseline:ctx.textBaseline};
      box.alpha = ctx.globalAlpha;
      if (top && box.alpha === 1 && Number.isFinite(x) && Number.isFinite(y)) {
        box.anchor = {...box.slot,x:x*m.a+m.e,y:y*m.d+m.f};
        box.key = JSON.stringify(box.anchor);
      }
    }
  }

  function startFrame() {
    ink = new WeakMap();
    boxes = new WeakMap();
    tiles = new WeakMap();
    strokes = new WeakMap();
    window.__sipLastSeekError = "";
  }
  function fixedLabels(canvas) {
    if (!canvas.isConnected) return [];
    const list = (boxes.get(canvas) || []).flatMap(b => b.corner ? [b.corner] : []);
    return list.filter(a => !strokes.get(canvas)?.has(a.text) &&
      !list.some(b => b !== a && b.key === a.key));
  }
  // 底色混杂时不改。要求大部分区域明显获益，同时保护较难读的四分之一。
  function improves(a, next) {
    let low = 0, clear = 0, better = 0;
    for (const y of a.bg) {
      const before = ratio(y,a.fg), after = ratio(y,next);
      if (before < 2.7) low++;
      if (after >= 4.2) clear++;
      if (after >= 3 && after > before) better++;
    }
    return low > a.bg.length/2 && clear > a.bg.length/2 && better >= a.bg.length*.75;
  }
  function probeLabels(pending, t) {
    if (!pending.length || samples >= maxSamples) return [];
    startFrame();
    try { window.__sipVideoSeek(t); } catch { return []; }
    if (window.__sipLastSeekError) return [];
    return pending.filter(({a,other}) => fixedLabels(a.canvas).some(b => !b.edge &&
      b.key === a.key && b.text === a.text && b.from === a.from && improves(b,other.fg)));
  }
  const clearInk = a => a.bg.filter(y => ratio(y,a.fg) >= 4.2).length > a.bg.length/2;
  function confirmInks() {
    const joins = new Map();
    for (const [shot, cue] of cues.entries()) {
      if (samples >= maxSamples) break;
      let pending = [];
      for (const a of corners.filter(c => c.shot === shot)) {
        const other = corners.find(b => b.shot !== shot && b.canvas === a.canvas && b.key === a.key &&
          b.from !== a.from && clearInk(b) && improves(a,b.fg));
        if (other) pending.push({a, other});
      }
      // 只给候选镜头补采首尾。移动、描边、变色或脚本异常都保留原作。
      for (const phase of [.18,.88]) {
        pending = probeLabels(pending, cue.startSec + phase * (cue.endSec - cue.startSec));
      }
      for (const {a,other} of pending) {
        const rule = {shot, text:a.text, from:a.from, to:other.from, slot:a.slot};
        inks.push(rule);
        if (shot > 0 && Math.abs(cues[shot-1].endSec - cue.startSec) < .001 &&
            corners.some(b => b.shot === shot-1 && b.canvas === a.canvas && b.key === a.key &&
              b.text === a.text && b.from === a.from && clearInk(b))) {
          if (!joins.has(shot)) joins.set(shot, []);
          joins.get(shot).push({a,other,rule});
        }
      }
    }
    // 背景先于旁白切换时，用剩余预算回看上一镜。三次采样跨过半秒，均获益才提前换色。
    for (const [shot, labels] of joins) {
      let pending = labels;
      for (let i = 0; i < 5 && pending.length; i++) {
        const t = cues[shot].startSec - (.1 + i*.2);
        if (t <= times[shot-1] || t >= cues[shot-1].endSec) break;
        pending = probeLabels(pending,t);
        if (i >= 2) for (const {rule} of pending) rule.startSec = t;
      }
    }
    window.__sipLastSeekError = "";
  }

  // ---- 下角边注 ----
  // 亮纹只穿过部分笔画时，整行反色会损伤其余文字。只在原角落内找同色留白。
  function sameNote(a,b) {
    return a.key === b.key && a.text === b.text && a.from === b.from &&
      a.l === b.l && a.t === b.t && a.w === b.w && a.h === b.h;
  }
  function marginPixels(ctx, a) {
    const {width,height} = a.slot;
    const {l,t,w,h,edge} = a;
    const room = (edge < 0 ? l : width-l-w) - width*.04;
    const reach = Math.floor(Math.min(room, width*.06, h*3.5));
    const down = Math.floor(Math.min(h, height*safeTop-t-h));
    if (reach < 0 || down < 0 || t < h || (w+reach)*(2*h+down) > 65536) return;
    const rect = [l + Math.min(0,edge*reach), t-h, w+reach, 2*h+down];
    samples++;
    return {ctx, rect, reach, down, before:ctx.getImageData(...rect).data};
  }
  function offsets(edge,reach,down,h) {
    const options = [];
    for (let i=0; i<=7; i++) {
      const distance = Math.min(reach,Math.round(i*h/2));
      for (const step of [0,-.5,.5,-.75,.75,-1,1]) {
        const dy = Math.round(step*h);
        if ((distance || dy) && dy <= down) options.push({dx:edge*distance,dy,score:0});
      }
      if (distance === reach) break;
    }
    return options;
  }
  function placements(a, previous) {
    const {rect,reach,down,ctx,before} = a.patch;
    const {l,t,w,h,edge,fg} = a;
    const all = boxes.get(ctx.canvas);
    if (all.length >= 64 || all.some(b => b.corner !== a &&
        Math.abs(b.y-t-h/2) < b.h/2 + 2*h && Math.abs(b.x-l-w/2) < b.w/2 + w/2 + reach + h)) return [];
    // 合成后再读一次。原字范围取填字前的底图，其余区域也要避开随后盖上的物体。
    const cols = 24, rows = 8, count = cols*rows;
    function contrastAt(dx,dy,after) {
      let weak = 0, clear = 0;
      for (let j=0; j<rows; j++) for (let i=0; i<cols; i++) {
        const x = dx + Math.floor((i+.5)*w/cols), y = dy + Math.floor((j+.5)*h/rows);
        const k = 4*((t+y-rect[1])*rect[2] + l+x-rect[0]);
        if (before[k+3] !== 255) return;
        let contrast = ratio(fg, light(before[k],before[k+1],before[k+2]));
        if (after && (x<0 || x>=w || y<0 || y>=h)) {
          if (after[k+3] !== 255) return;
          contrast = Math.min(contrast, ratio(fg, light(after[k],after[k+1],after[k+2])));
        }
        if (contrast < 3) weak++;
        if (contrast >= 4.2) clear++;
      }
      return {weak,clear};
    }
    // 原位必须同时存在清晰和难读区域。排除有意弱化的整行水印。
    const base = contrastAt(0,0);
    if (!base || base.weak < count*.3 || base.clear < count*.1 || samples >= maxSamples) return [];
    samples++;
    const after = ctx.getImageData(...rect).data;
    const options = [];
    for (const {dx,dy,score} of previous ?? offsets(edge,reach,down,h)) {
      const next = contrastAt(dx,dy,after);
      if (!next || next.weak > count*.04 || next.clear < count*.9) continue;
      options.push({dx,dy,score:Math.max(score, 3*next.weak + count-next.clear)});
    }
    return options;
  }
  function confirmMargins() {
    // 先为顶角换色和转场留足采样。跨镜重复或无法核对的注释保持原位。
    const phases = [.5,.03,.97,.25,.75];
    let remaining = 12;
    for (const a of notes) {
      if (remaining < phases.length || samples+2*phases.length > maxSamples) break;
      if (labels.some((row,i) => i !== a.shot && row.includes(a.text))) continue;
      const cue = cues[a.shot];
      let options;
      checking = a;
      try {
        for (const phase of phases) {
          remaining--;
          startFrame();
          window.__sipVideoSeek(cue.startSec + phase*(cue.endSec-cue.startSec));
          const note = fixedLabels(a.canvas).find(b => b.patch && sameNote(a,b));
          options = note && !window.__sipLastSeekError ? placements(note,options) : [];
          if (!options.length) break;
        }
      } catch { options = []; }
      finally { checking = null; window.__sipLastSeekError = ""; }
      if (!options.length) continue;
      // 五次均合格才用同一位移。按最差帧选优，同分时尽量靠近原位。
      options.sort((p,q) => p.score-q.score || Math.hypot(p.dx,p.dy)-Math.hypot(q.dx,q.dy));
      const {dx,dy} = options[0];
      inks.push({shot:a.shot, text:a.text, from:a.from, slot:a.slot, dx, dy});
    }
  }

  // ---- 两条原位短注长期叠印 ----
  // 只接收两处独立的字位。排除同字、数值、剪裁、描边和同位换字。
  function findCollision(canvas,shot,marks) {
    if (collisions.length >= 4 || marks.length < 2 || marks.length > 12) return;
    const list = marks.filter(a => a.slot && a.alpha === 1 && !strokes.get(canvas)?.has(a.text) &&
      a.x >= a.w/2 && a.x+a.w/2 <= canvas.width && a.y >= a.h/2 && a.y+a.h/2 <= safeTop*canvas.height &&
      !marks.some(b => a!==b && a.text===b.text));
    for (const [i,a] of list.entries()) for (const b of list.slice(i+1)) {
      const h = Math.min(a.h,b.h);
      const dx = Math.abs(a.x-b.x);
      // 同字体、同对齐方式的分段排字无法判定归属。
      if ((a.slot.font===b.slot.font && a.slot.align===b.slot.align) ||
          dx < h || Math.abs((a.x-a.w/2)-(b.x-b.w/2)) < h*.5 ||
          a.text.includes(b.text) || b.text.includes(a.text) ||
          (a.w+b.w)/2-dx < h*.5 || (a.h+b.h)/2-Math.abs(a.y-b.y) < h*.6) continue;
      collisions.push({canvas,shot,a,b});
      return;
    }
  }

  // 入镜时，一条新标注随对象移动，短暂扫过原地的标注。只错开显字，不挪动引线和文字。
  // 排除同字、数值、描边和成组运动。确认新字刚开始淡入，移开后仍清楚可见。
  function confirmMotion() {
    const maxProbes = 36, maxHandoff = 12;
    let budget = maxProbes;
    // 单帧反字也可能是翻页。镜头前、中、后三次都检出同组镜像读数才转正。
    function confirmPanel(shot) {
      const {startSec,endSec} = cues[shot];
      const span = endSec-startSec;
      if (span < .8 || budget<3) return;
      const seek = window.__sipVideoSeek;
      let shared;
      try {
        for (const phase of [.15,.5,.85]) {
          budget--;
          startFrame();
          const found = new Set();
          seek.panelProbe = found;
          seek(startSec+span*phase);
          if (window.__sipLastSeekError || !found.size) return;
          if (!shared) shared = found;
          else for (const key of shared) if (!found.has(key)) shared.delete(key);
          if (!shared.size) return;
        }
        for (const panel of shared) inks.push({shot,panel});
      } catch {} finally { delete seek.panelProbe; }
    }
    function sample(canvas,t) {
      if (budget <= 0) return;
      budget--;
      startFrame();
      try { window.__sipVideoSeek(t); } catch { return; }
      if (window.__sipLastSeekError || !canvas.isConnected) return;
      const all = boxes.get(canvas) || [];
      if (all.length > 12) return;
      for (const a of all) {
        if (strokes.get(canvas)?.has(a.text) || all.some(b => b !== a && b.text === a.text)) delete a.slot;
      }
      return all;
    }
    // 字幕在舞台绘制后更新。核对同一底板的两次停靠和一次实际遮挡。
    function confirmPlate({shot,canvas}) {
      const cue = cues[shot], t = times[shot], seek = window.__sipVideoSeek;
      if (budget<3 || t-cue.startSec<1.1) return;
      const sx = canvas.width/width, sy = canvas.height/height;
      function at(time) {
        const probe = {active:new WeakMap(),closed:[]};
        let all;
        try {
          seek.plateProbe = probe;
          all = sample(canvas,time);
        } finally { delete seek.plateProbe; }
        const pill = document.getElementById('sip-sub-pill');
        if (!all || !pill?.textContent?.trim() || probe.closed.length>=8) return;
        for (let el=pill;el;el=el.parentElement) {
          const st = getComputedStyle(el);
          if (st.visibility==='hidden' || st.display==='none' || +st.opacity<.5) return;
        }
        const r = pill.getBoundingClientRect();
        if (!(r.width>0 && r.height>0 && r.top>height*.6)) return;
        const groups = probe.closed.filter(g => !g.detached && g.marks.length && g.marks.every(b =>
          all.includes(b) && !strokes.get(canvas)?.has(b.text) &&
          Math.abs(b.x-g.x)+b.w/2 <= g.rx+1 && Math.abs(b.y-g.y)+b.h/2 <= g.ry+1));
        // 并排的两块底板必须等高、分离且同步。重复轮廓或底板相交时沿用原画。
        if (!groups.length || groups.length>2 || groups.some(g=>
          probe.closed.some(other=>g!==other && g.key===other.key))) return;
        const [g,peer] = groups;
        if (peer && (Math.abs(g.y-peer.y)>1 || Math.abs(g.ry-peer.ry)>1 ||
            Math.abs(g.x-peer.x)<=g.rx+peer.rx)) return;
        const marks = groups.flatMap(g=>g.marks);
        const hit = marks.some(b => b.h>canvas.height*.015 &&
          Math.min(b.x+b.w/2,r.right*sx)-Math.max(b.x-b.w/2,r.left*sx) > .1*b.w &&
          Math.min(b.y+b.h/2,r.bottom*sy)-Math.max(b.y-b.h/2,r.top*sy) > .2*b.h);
        return {keys:groups.map(g=>g.key),y:g.y,ry:g.ry,hit,top:r.top*sy,small:Math.min(...marks.map(b=>b.h))};
      }
      const a = at(t);
      if (!a) return;
      const same = b=>b && b.keys.length===a.keys.length && b.keys.every((k,i)=>a.keys[i]===k);
      const b = at(t-.48);
      if (!same(b) || b.hit) return;
      const held = a.hit ? at(t-.96) : a;
      if (!same(held) || held.hit || Math.abs(held.y-b.y)>1) return;
      const rest = Math.max(held.y,b.y);
      const first = a.hit ? a : at(cue.startSec+.07);
      // 大标牌的第一帧常只有底板露头。稍后再测，必须看到真实字形穿过字幕。
      let edge = first;
      if (!first?.hit && same(first) && first.y>=canvas.height && budget>0) edge = at(cue.startSec+.22);
      if (!edge?.hit && budget>0) edge = at(cue.endSec-.07);
      if (!same(edge) || !edge.hit || edge.y-rest<b.ry*.5) return;
      const top = Math.min(held.top,b.top,edge.top);
      const gap = canvas.height*.01, bottom = rest+b.ry;
      let limit = Math.min(safeTop*canvas.height,top-gap);
      // 双语预留两行译文。三次实测同高时，允许贴近停靠点，但仍给字幕留出间隔。
      if (limit-bottom<gap/2 && Math.max(held.top,b.top,edge.top)-top<=1) {
        limit = Math.min(bottom+gap,top-gap);
      }
      if (limit-bottom<gap/2) return;
      const minScale = Math.max(.5, Math.min(1, .021*canvas.height/Math.min(b.small,held.small,edge.small)));
      // 转场前已从画外露头时，先用同一条轮廓确认，再把修正延至该帧。
      let startSec = cue.startSec;
      if (same(first) && first.y>=canvas.height && shot>0 && budget>0) {
        const early = Math.max(cues[shot-1].startSec,cue.startSec-.06);
        const prev = at(early);
        if (same(prev) && prev.y>=first.y) startSec = early;
      }
      for (const key of b.keys) inks.push({shot,startSec,plate:{key,rest,limit,minScale}});
    }
    function same(a,b) {
      return b.slot && b.text === a.text && b.from === a.from &&
        JSON.stringify(b.slot) === JSON.stringify(a.slot);
    }
    // 在同一镜内隔 0.4 秒回看两次。三帧都停在原位才交给已有的一次修订。
    function confirmCollision({shot,canvas,a,b}) {
      const t = times[shot];
      if (budget < 2 || t-cues[shot].startSec < .9 ||
          inks.some(r=>r.shot===shot && (r.text===a.text || r.text===b.text))) return;
      for (const gap of [.4,.8]) {
        const all = sample(canvas,t-gap);
        if (!all || ![a,b].every(r=>all.some(c=>same(r,c) && c.alpha===1 &&
            Math.hypot(c.x-r.x,c.y-r.y)<1 && Math.abs(c.w-r.w)<1 && Math.abs(c.h-r.h)<1))) return;
      }
      issues.push(`第 ${shot+1} 镜 (${t.toFixed(1)}s) 标注「${a.text}」与「${b.text}」持续重叠。请分开排布，检查同位置的长短文字和转场，保留原意和指向`);
    }
    // ---- 转场时同一顶角的说明换字 ----
    // 前后两个镜头各有唯一一条短注。若前镜末尾持续双写，二分找首次交接。
    // 只撤掉前镜原位的旧字。切镜、数值、透明度变化和位置漂移都沿用原画。
    function handoff(a,b) {
      const {shot,canvas}=a;
      const end=cues[shot].endSec;
      let lo=times[shot], hi=end-.24;
      if (hi-lo<.24 || hi-lo>5 || inks.some(r=>r.shot===shot && r.text===a.text)) return;
      function state(t) {
        if (maxProbes-budget>=maxHandoff) return;
        const all=sample(canvas,t);
        if (!all) return;
        const pair=all.filter(r=>r.key===a.key || r.text===a.text || r.text===b.text);
        if (!pair[0]?.slot || pair[0].key!==a.key || !same(a,pair[0])) return;
        if (pair.length===1) return 1;
        if (pair.length===2 && pair[1].key===b.key && same(b,pair[1])) return 2;
      }
      if (state(end-.06)!==2 || state(hi)!==2) return;
      while (hi-lo>1/48) {
        const mid=(lo+hi)/2, count=state(mid);
        if (!count) return;
        if (count===1) lo=mid;
        else hi=mid;
      }
      inks.push({shot,text:a.text,from:a.from,slot:a.anchor,retireSec:lo});
    }
    function gap(a,b) {
      return Math.max(Math.abs(a.x-b.x)-(a.w+b.w)/2,Math.abs(a.y-b.y)-(a.h+b.h)/2);
    }
    function check({canvas,shot},t) {
      const all = sample(canvas,t);
      if (!all) return;
      const pairs = [];
      for (const a of all) for (const b of all) {
        if (a === b || !a.slot || !b.slot || a.alpha < .55 || b.alpha !== 1 ||
            gap(a,b) > -.35*Math.min(a.h,b.h)) continue;
        pairs.push([a,b]);
      }
      if (!pairs.length || budget < 4) return;
      const cue = cues[shot];
      const first = sample(canvas,cue.startSec+.05);
      const before = sample(canvas,t-.24);
      const after = sample(canvas,t+.24);
      const held = sample(canvas,t+.6);
      if (!first || !before || !after || !held) return;
      for (const [a,b] of pairs) {
        const fixed = c => same(b,c) && c.alpha === 1 && Math.hypot(c.x-b.x,c.y-b.y) < 1;
        if (first.some(c=>c.text===a.text) || before.some(c=>c.text===a.text && (!same(a,c) || c.alpha>=.2)) ||
            !before.some(fixed) || !after.some(fixed)) continue;
        const moved = after.find(c=>same(a,c));
        if (!moved || moved.alpha < .8 || gap(moved,b) < .2*a.h ||
            !held.some(c=>same(a,c) && c.alpha >= .8 && gap(c,b) > .2*a.h)) continue;
        inks.push({shot,text:a.text,from:a.from,slot:a.slot,revealSec:t+.24});
        return true;
      }
    }
    tracking = true;
    const done = new Set();
    try {
      for (const a of anchors) {
        if (maxProbes-budget>=maxHandoff) break;
        const b=anchors.find(r=>r.shot===a.shot+1 && r.canvas===a.canvas &&
          r.key===a.key && r.from===a.from && r.text!==a.text);
        if (b) handoff(a,b);
      }
      for (const shot of mirrored) confirmPanel(shot);
      for (const pair of collisions) confirmCollision(pair);
      for (const phase of [.125,.25,.375]) for (const scene of entrances) {
        if (budget < 5) return;
        const {startSec,endSec} = cues[scene.shot];
        const dt = (endSec-startSec)*phase;
        if (done.has(scene.shot) || dt < .3 || dt > 1.4 || startSec+dt+.6 >= endSec) continue;
        if (check(scene,startSec+dt)) done.add(scene.shot);
      }
      for (const scene of plates) confirmPlate(scene);
    } finally { tracking = false; window.__sipLastSeekError = ''; }
  }
  try {
    if (proto) {
      for (const name of ["fillText", "strokeText", "drawImage", "clearRect"]) {
        const original = proto[name];
        if (typeof original !== "function") continue;
        originals.set(name, original);
        proto[name] = function (...args) {
          // 填字之前采样，避免把字色当成底色。
          const opacity = opacityOf(this, name);
          if (name === "fillText" && opacity >= (tracking ? .08 : .55)) {
            measure(this, args, String(args[0]).trim().slice(0, 160));
          }
          const value = original.apply(this, args);
          const dst = this.canvas;
          if (!ink.has(dst)) ink.set(dst, new Set());
          const texts = ink.get(dst);
          if (name === "clearRect") {
            if (args[0] <= 0 && args[1] <= 0 && args[2] >= dst.width && args[3] >= dst.height) {
              texts.clear();
              boxes.delete(dst);
              tiles.delete(dst);
              strokes.delete(dst);
            }
          } else if (opacity >= 0.35) {
            if (name === "drawImage") {
              inspectTile(this, args);
              for (const text of ink.get(args[0]) || []) {
                if (texts.size === 40) break;
                texts.add(text);
              }
            } else if (texts.size < 40) {
              const text = String(args[0]).trim().slice(0, 160);
              texts.add(text);
              if (name === "strokeText") {
                if (!strokes.has(dst)) strokes.set(dst, new Set());
                strokes.get(dst).add(text);
              }
            }
          }
          return value;
        };
      }
    }
    for (const [i, t] of times.entries()) {
      const prefix = "第 " + (i + 1) + " 镜 (" + t.toFixed(1) + "s) ";
      const words = new Set();
      labels.push([]);
      startFrame();
      reflected = false;
      try {
        window.__sipVideoSeek(t);
        if (window.__sipLastSeekError) throw new Error(window.__sipLastSeekError);
      } catch (e) {
        fatal = true;
        failed.push(i);
        issues.push(prefix + "脚本报错 " + String(e.message || e).slice(0, 160));
        continue;
      }
      let visuals = 0, overflow = false, overlap = false;
      const opacity = new WeakMap();
      const visible = el => {
        if (!el) return 1;
        if (!opacity.has(el)) {
          const st = getComputedStyle(el);
          opacity.set(el, st.display === "none" || st.visibility === "hidden"
            ? 0 : Number(st.opacity) * visible(el.parentElement));
        }
        return opacity.get(el);
      };
      const cut = document.getElementById("sip-illustration");
      const pill = safe > 0 && document.getElementById("sip-sub-pill");
      const subtitle = pill && pill.textContent?.trim() && visible(pill) >= 0.5 && pill.getBoundingClientRect();
      const elements = cut && visible(cut) === 1 ? [cut] : document.body.querySelectorAll("*");
      for (const el of elements) {
        if (el.closest("#sip-sub-hud,#sip-progress-track,#sip-grain-layer,defs,clipPath,mask")) continue;
        const tag = el.localName;
        const media = ["svg", "canvas", "img", "video"].includes(tag);
        const direct = Array.from(el.childNodes).filter(n => n.nodeType === 3)
          .map(n => n.nodeValue).join("").trim();
        if ((!media && !direct) || visible(el) < 0.08) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || r.right <= 0 || r.left >= width || r.top >= height || r.bottom <= 0) continue;
        visuals++;
        if (visible(el) < 0.35) continue;
        if (tag === "canvas") {
          for (const text of ink.get(el) || []) if (text) words.add(text);
          const full = i < cues.length && visible(el) === 1 && Math.abs(r.left) <= 1 && Math.abs(r.top) <= 1 &&
            Math.abs(r.width-width) <= 1 && Math.abs(r.height-height) <= 1;
          if (subtitle && visible(el) >= .55) lines.observe(el,r,subtitle,i,boxes.get(el)||[],strokes.get(el),full);
          if (full) {
            for (const a of fixedLabels(el)) (a.edge ? notes : corners).push({...a, canvas:el, shot:i});
            // 短镜不压缩读字时间。全是角标的镜头沿用原来的取色与留白检查。
            const marks = boxes.get(el) || [];
            findCollision(el,i,marks);
            if (marks.length >= 2 && marks.length <= 24 && cues[i].endSec-cues[i].startSec >= 2) {
              const rows = marks.filter(b => b.slot && b.alpha === 1 && !strokes.get(el)?.has(b.text));
              if (rows.length >= 2) legends.push({canvas:el, shot:i, rows, marks});
            }
            if (subtitle && marks.length<=12 && marks.some(b =>
                b.lowOrigin && b.y>el.height*.66 && b.x+b.w/2>subtitle.left*el.width/width &&
                b.x-b.w/2<subtitle.right*el.width/width)) plates.push({shot:i,canvas:el});
            for (const a of marks) {
              if (a.anchor && marks.length<=12 && !strokes.get(el)?.has(a.text) &&
                  !marks.some(b=>a!==b && (a.key===b.key || a.text===b.text))) {
                anchors.push({...a,canvas:el,shot:i});
              }
            }
            if (cues[i].endSec-cues[i].startSec >= 2 && marks.length >= 2 && marks.length <= 12 &&
                marks.some(b=>!b.corner)) entrances.push({canvas:el,shot:i});
          }
          for (const src of tiles.get(el) || []) {
            if (matteAt !== undefined || reads >= maxReads || visible(el) < 0.55) break;
            if (sightings.get(src) === false || sightings.get(src) === t) continue;
            reads++;
            try {
              if (!hasTextureMatte(src)) sightings.set(src, false);
              else if (sightings.has(src)) matteAt = sightings.get(src);
              else sightings.set(src, t);
            } catch { probe = null; sightings.set(src, false); }
          }
        }
        if (!direct) continue;
        words.add(direct.slice(0, 160));
        if (parseFloat(getComputedStyle(el).fontSize) >= 120) continue;
        if (r.right > width + 28 || r.left < -28) overflow = true;
        if (safe > 0 && r.bottom > height - safe + 22 && r.top < height - 12) overlap = true;
      }
      if (reflected && cues[i]) mirrored.push(i);
      labels[i] = [...words].slice(0, 40);
      if (!visuals) {
        fatal = true;
        failed.push(i);
        issues.push(prefix + "未渲染出可见的图文");
      }
      if (overflow) issues.push(prefix + "文字横向超出画布");
      if (overlap) issues.push(prefix + "文字侵入底部 " + safe + "px 字幕安全区");
    }
    if (!fatal && corners.length) confirmInks();
    if (!fatal && notes.length) confirmMargins();
    if (!fatal && (plates.length || mirrored.length || entrances.length || anchors.length || collisions.length)) confirmMotion();
    // 先保留原画配色、交接和动作。只用余下次数核对图注与彩色图例，每帧合读一次。
    if (!fatal && contrast && (corners.length >= 2 || legends.length) && samples + 3 <= maxSamples) {
      function frame(canvas, time, capture) {
        if (samples >= maxSamples) return;
        samples++;
        startFrame();
        scan = capture;
        try {
          window.__sipVideoSeek(time);
          if (window.__sipLastSeekError || !canvas.isConnected) return;
          const marks = boxes.get(canvas) || [];
          if (marks.length > 24) return;
          return marks.filter(b => !strokes.get(canvas)?.has(b.text) &&
            !marks.some(c => c !== b && c.text === b.text));
        } finally { scan = undefined; window.__sipLastSeekError = ""; }
      }
      try {
        inks.push(...contrast({corners, legends, cues, inks, frame, light, ratio, remaining:maxSamples-samples}));
      } catch {} // 无法读取底色时保留已有规则。
    }
    if (!fatal && legends.length && samples+2<=maxSamples && window.__sipVideoSeek.inspectTraces) {
      try { inks.push(...window.__sipVideoSeek.inspectTraces(legends, safeTop, inks, maxSamples-samples)); }
      catch {} // 读线失败保留原画和已核对的所有规则。
    }
    if (!fatal && safe) lines.confirm(inks,(shot,canvas,rules)=>{
      const seek=window.__sipVideoSeek;
      startFrame();
      seek.previewInks=inks.concat(rules);
      try {
        seek(times[shot]);
        return !window.__sipLastSeekError && canvas.isConnected ? boxes.get(canvas) || [] : [];
      } finally { delete seek.previewInks; window.__sipLastSeekError=""; }
    },maxSamples-samples);
    if (inks.length) window.__sipVideoSeek.previewInks = inks;
  } finally {
    for (const [name, original] of originals) proto[name] = original;
  }
  const blocked = lines.warning();
  if (blocked) issues.push(blocked);
  if (matteAt !== undefined) {
    issues.push(matteAt.toFixed(1) + "s 等处，离屏贴图边缘多次出现半透明灰色纹理矩形。检查透明底的材质叠加，让纹理裁在物体轮廓内，保留透明边缘和有意设计的背景");
  }
  return result();
}
