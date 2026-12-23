/**
 * [INPUT]: video_stage_audit 的直绘字形、实测字幕框和按原时刻重绘的入口。
 * [OUTPUT]: 将跨镜被挡的等距题注转成同一局部位移。只免除试绘证实解决的遮挡。
 * [POS]: 仅预检执行。颜色和遮挡复查失败时沿用原告警。逐帧绘制由 video_stage_text 执行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
({times,width,height,safe},cues) => {
  const records=[], groups=new Map(), fixed=new Set(), unit=Math.min(width,height);
  function mark(ctx,args,m,box,glyph) {
    if (!safe || !cues.length || args.length!==3 || args[0]!==box.text || !/^\p{L}$/u.test(box.text) ||
        !Number.isFinite(args[1]) || !Number.isFinite(args[2]) || !/^#[\da-f]{6}$/i.test(ctx.fillStyle) ||
        ctx.textAlign!=='center' || ctx.textBaseline!=='middle' || ctx.direction==='rtl' ||
        (ctx.shadowColor && ctx.shadowColor!=='rgba(0, 0, 0, 0)') || (ctx.filter && ctx.filter!=='none')) return;
    const em=Number(String(ctx.font).match(/\b(\d+(?:\.\d+)?)px\b/)?.[1]);
    if (!em || Math.abs(m.b)>.13*m.a || Math.abs(m.a-m.d)>.01*m.a || Math.abs(m.b+m.c)>.01*m.a) return;
    box.letter={m,em,x:args[1],y:args[2],left:args[1]-glyph.actualBoundingBoxLeft,
      right:args[1]+glyph.actualBoundingBoxRight,foot:glyph.actualBoundingBoxDescent,font:ctx.font,from:ctx.fillStyle,alpha:ctx.globalAlpha};
  }
  function same(a,b) {
    return b && a.font===b.font && a.from===b.from && a.alpha===b.alpha && a.y===b.y &&
      ['a','b','c','d','e','f'].every(k=>a.m[k]===b.m[k]);
  }
  // x 与 y 属于作者坐标。局部字距、字色和字序一起定位，不能仅凭相同的字搬动文字。
  function collect(canvas,shot,boxes,hits,pill,strokes) {
    const W=canvas.width,H=canvas.height;
    for (let i=0;i<boxes.length;) {
      const a=boxes[i].letter;
      if (!a) { i++; continue; }
      const start=i++;
      while(i<boxes.length && same(a,boxes[i].letter)) i++;
      const line=boxes.slice(start,i), {m,em,x,y,font,from}=a;
      if (line.length<3 || line.length>12 || line.some(b=>strokes?.has(b.text))) continue;
      const step=line[1].letter.x-x;
      if (step<em*.8 || step>em*2.4 || line.some((b,j)=>Math.abs(b.letter.x-x-step*j)>.05)) continue;
      const text=line.map(b=>b.text);
      const key=JSON.stringify([W,H,font,from,x,y,step,text]);
      if (!groups.has(key)) groups.set(key,[]);
      const left=Math.min(...line.map(b=>b.letter.left)),right=Math.max(...line.map(b=>b.letter.right));
      const foot=Math.max(...line.map(b=>b.letter.foot));
      const bottom=Math.max(m.b*left,m.b*right)+m.d*(y+foot)+m.f;
      groups.get(key).push({canvas,shot,line,boxes,covered:line.some(b=>hits.has(b)),bottom,
        top:pill.top*H/height,angle:m.b/m.a,m,run:{W,H,font,from,x,y,em,step,text,left,right,foot}});
    }
  }
  function observe(canvas,r,pill,i,boxes,strokes,full) {
    const sx=r.width/canvas.width, sy=r.height/canvas.height, hits=new Set();
    for (const box of boxes) {
      const w=box.w*sx,h=box.h*sy,x=r.left+box.x*sx,y=r.top+box.y*sy;
      if (!(h>=unit*.015 && h<unit*.11 && w<=pill.width*1.5 &&
          x>pill.left && x<pill.right && y>pill.top && y<pill.bottom)) continue;
      hits.add(box);
      records.push({box,i});
    }
    if (full && boxes.length<=24 && i<cues.length) collect(canvas,i,boxes,hits,pill,strokes);
  }

  function bounds(row,pad) {
    return [Math.min(...row.map(b=>b.x-b.w/2))-pad,Math.min(...row.map(b=>b.y-b.h/2))-pad,
      Math.max(...row.map(b=>b.x+b.w/2))+pad,Math.max(...row.map(b=>b.y+b.h/2))+pad];
  }
  // 同一块读回覆盖原处与落点。比较底色中位数，排除跨越色带、没有反差和透明底。
  function surface(canvas,src,dst,letter) {
    const left=Math.floor(Math.min(src[0],dst[0])), top=Math.floor(dst[1]);
    const w=Math.ceil(Math.max(src[2],dst[2]))-left, h=Math.ceil(src[3])-top;
    if (left<0 || top<0 || left+w>canvas.width || top+h>canvas.height || w*h>131072) return false;
    const pixels=canvas.getContext('2d').getImageData(left,top,w,h).data;
    const median=(b,k)=>{
      const values=[];
      for(let j=1;j<=9;j++) for(let i=1;i<=21;i++) {
        const x=Math.floor(b[0]+i*(b[2]-b[0])/22)-left,y=Math.floor(b[1]+j*(b[3]-b[1])/10)-top;
        const p=4*(y*w+x);
        if(pixels[p+3]===255) values.push(pixels[p+k]);
      }
      return values.length>=170 ? values.sort((a,b)=>a-b)[values.length>>1] : NaN;
    };
    let contrast=0;
    for(let k=0;k<3;k++){
      const a=median(src,k), b=median(dst,k);
      if (!(Math.abs(a-b)<=52)) return false;
      contrast+=[.21,.72,.07][k]*(b-parseInt(letter.from.slice(1+k*2,3+k*2),16));
    }
    return Math.abs(contrast)*letter.alpha>=45;
  }
  function blocked({line,boxes,m,run},rise) {
    const dst=bounds(line,run.em*m.d*.24);
    return boxes.some(b=>!line.includes(b) &&
      b.x+b.w/2>dst[0]-m.c*rise && b.x-b.w/2<dst[2]-m.c*rise &&
      b.y+b.h/2>dst[1]-m.d*rise && b.y-b.h/2<dst[3]-m.d*rise);
  }
  function checked(record,boxes,rule) {
    const {canvas,line,m}=record, shifted=[];
    for (const old of line) {
      const matches=boxes.filter(b=>b.text===old.text && b.letter?.alpha>=old.letter.alpha*.76 &&
        Math.abs(b.x-old.x+m.c*rule.rise)<1 && Math.abs(b.y-old.y+m.d*rule.rise)<1);
      if (matches.length!==1) return false;
      shifted.push(matches[0]);
    }
    const pad=rule.em*m.d*.22, dst=bounds(shifted,pad);
    if (dst[3]>rule.limit || dst[1]<canvas.height*.58 || boxes.some(b=>!shifted.includes(b) &&
        b.x+b.w/2>dst[0] && b.x-b.w/2<dst[2] && b.y+b.h/2>dst[1] && b.y-b.h/2<dst[3])) return false;
    return surface(canvas,bounds(line,0),bounds(shifted,0),shifted[0].letter);
  }
  function confirm(inks,redraw,budget) {
    let left=Math.min(6,budget);
    for (const list of groups.values()) {
      const seen=list.filter(r=>r.covered);
      if (seen.length<2 || seen.length>left) continue;
      const {canvas,run,m,angle}=seen[0];
      if (new Set(list.map(r=>r.shot)).size!==list.length ||
          list.some(r=>r.canvas!==canvas || Math.abs(r.angle-angle)>.04 || r.bottom<.74*run.H) ||
          !seen.some(r=>Math.hypot(r.m.e-m.e,r.m.f-m.f)>run.em*m.d*.4)) continue;
      const limit=Math.min(...list.map(r=>r.top))-1;
      const rise=Math.max(...seen.map(r=>(r.bottom-limit)/r.m.d))+run.em*.46;
      if (!(rise>0 && rise<=run.em*3.1) || seen.some(r=>r.m.d*rise>.11*run.H) ||
          list.some(r=>blocked(r,rise))) continue;
      const lettering={...run,rise,limit,angle};
      const rules=list.map(r=>({shot:r.shot,lettering}));
      left-=seen.length;
      try {
        if (!seen.every(r=>checked(r,redraw(r.shot,canvas,rules),lettering))) continue;
        inks.push(...rules);
        for (const r of seen) for (const b of r.line) fixed.add(b);
      } catch {} // 画布不可读或复画失败，保留原遮挡告警。
    }
  }
  function warning() {
    const covered=new Map();
    for (const {box,i} of records) {
      if (fixed.has(box)) continue;
      const hit=covered.get(box.text);
      if (!hit) covered.set(box.text,{first:i,repeated:false});
      else if (times[hit.first]!==times[i]) hit.repeated=true;
    }
    const hits=[...covered].filter(([,hit])=>hit.repeated);
    if (!hits.length) return;
    const sample=hits.slice(0,6).map(([text])=>text.slice(0,28)).join("、");
    const at=times[hits[0][1].first].toFixed(1);
    return at+"s 等处，字幕多次盖住画布标注中的「"+sample+"」。请让整组标注离开底部 "+safe+"px 字幕区，保留原字幕位置";
  }
  return {mark,observe,confirm,warning};
}
