/**
 * [INPUT]: video_stage_audit 提供字形、实测时间、复画与取色预算。
 * [OUTPUT]: 检验持续叠字和换字后才出现的遮挡。验证两行标题与退场图层后输出位移和退场边界，否则保留告警。
 * [POS]: 只在预检试画。图名保留原锚点，拼图与成片共用 video_stage_text 的坐标匹配。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
({times, cues, labels, inks, issues, safeTop, light, ratio, read}) => {
  const pairs = [], edges = [], pending = [];
  function find(canvas,shot,marks,strokes) {
    if (pairs.length >= 4 || marks.length < 2 || marks.length > 12) return;
    const list = marks.filter(a => a.slot && a.alpha === 1 && !strokes?.has(a.text) &&
      a.x >= a.w/2 && a.x+a.w/2 <= canvas.width && a.y >= a.h/2 && a.y+a.h/2 <= safeTop*canvas.height &&
      !marks.some(b => a!==b && a.text===b.text));
    let edge;
    for (const [i,a] of list.entries()) for (const b of list.slice(i+1)) {
      const h = Math.min(a.h,b.h);
      const dx = Math.abs(a.x-b.x);
      // 同字体、同对齐方式的分段排字无法判定归属。
      if ((a.slot.font===b.slot.font && a.slot.align===b.slot.align) ||
          dx < h || Math.abs((a.x-a.w/2)-(b.x-b.w/2)) < h*.5 ||
          a.text.includes(b.text) || b.text.includes(a.text) ||
          (a.w+b.w)/2 <= dx || (a.h+b.h)/2-Math.abs(a.y-b.y) < h*.6) continue;
      // 不同字体会让首句在图名边缘相差几个像素。先留候选，原有的明显叠字优先。
      if ((a.w+b.w)/2-dx < h*.5) {
        if (marks.length>=4 && a.y<canvas.height*.32 && a.slot.align!==b.slot.align &&
            (a.slot.align==='center' || b.slot.align==='center')) edge ??= {canvas,shot,a,b};
        continue;
      }
      pairs.push({canvas,shot,a,b});
      return;
    }
    if (edge && edges.length<4) edges.push(edge);
  }

  const left = a => a.x-a.w/2, right = a => a.x+a.w/2;
  const top = a => a.y-a.h/2, bottom = a => a.y+a.h/2;
  const equal = (a,b) => JSON.stringify(a)===JSON.stringify(b);
  const fixed = (a,b,dy=0) => b && a.text===b.text && b.from===a.from && equal(a.slot,b.slot) &&
    Math.abs(b.x-a.x)<.5 && Math.abs(b.y-a.y-dy)<.5 && Math.abs(b.w-a.w)<.5 && Math.abs(b.h-a.h)<.5;

  // 靠边大标题及下一行共享起笔端。中对齐的短名必须有同排同款的远端伙伴。
  function group(marks, line, pin) {
    if (!line?.origin || !line.slot || line.alpha!==1 || !pin?.slot || pin.slot.align!=='center' || pin.alpha!==1) return;
    const head=marks[marks.indexOf(line)-1];
    if (!head?.origin || head.alpha!==1 || head.from!==line.from || head.origin.align!==line.origin.align ||
        head.origin.baseline!==line.origin.baseline || Math.abs(head.origin.x-line.origin.x)>line.h*.45 ||
        head.h<line.h*1.45 || head.h>line.h*3.5 || top(line)-bottom(head)<line.h*.12 ||
        top(line)-bottom(head)>line.h*1.45) return;
    const {width,height,align}=line.origin;
    const leading=align==='left';
    if (bottom(line)>height*.32 || (leading ? left(line)>width*.15 : right(line)<width*.85) ||
        (leading ? pin.x<=line.x : pin.x>=line.x)) return;
    const peer=marks.find(b=>b.slot && b.alpha===1 && b.from===pin.from && equal(b.slot,pin.slot) &&
      Math.abs(b.y-pin.y)<pin.h*.22 && (leading ? b.x-pin.x : pin.x-b.x)>width*.32);
    if (peer) return {head,line,pin,peer};
  }

  // 描画前取同一块底图。描画后复读，确认两行的左右与中部都有笔画，且未被后画的图形覆盖。
  function legible(bg,fg,area,head,line,dy) {
    const {x,y,w,h}=area, counts=[0,0,0,0,0,0], total=[0,0,0,0,0,0];
    const luminance=light(bg[0],bg[1],bg[2]);
    const ink=light(...head.from.slice(1).match(/../g).map(c=>parseInt(c,16)));
    if (ratio(luminance,ink)<4) return false;
    for (let j=0;j<h;j+=2) for (let i=0;i<w;i+=2) {
      const k=(j*w+i)*4, px=x+i, py=y+j-dy;
      if (bg[k+3]!==255 || fg[k+3]!==255) return false;
      for (let n=0;n<3;n++) if (Math.abs(bg[k+n]-bg[n])>24) return false;
      const row=py<bottom(head)+2 ? head : line;
      if (px<left(row)-2 || px>right(row)+2 || py<top(row)-2 || py>bottom(row)+2) {
        for (let n=0;n<3;n++) if (Math.abs(fg[k+n]-bg[k+n])>40) return false;
        continue;
      }
      const bin=(row===head?0:3)+Math.min(2,Math.max(0,Math.floor((px-left(row))*3/row.w)));
      total[bin]++;
      if (ratio(luminance,light(fg[k],fg[k+1],fg[k+2]))>2) counts[bin]++;
    }
    return counts.every((n,i)=>n>total[i]*.015 && n<total[i]*.8);
  }
  function verify({head,line,marks,time},canvas,dy,rules,sample) {
    const pad=Math.max(3,Math.ceil(.18*line.h));
    const x=Math.floor(Math.min(left(head),left(line)))-pad,y=Math.floor(top(head)+dy)-pad;
    const w=Math.ceil(Math.max(right(head),right(line)))+pad-x,h=Math.ceil(bottom(line)+dy)+pad-y;
    if (y<canvas.height*.024 || x<0 || x+w>canvas.width || w*h>131072 ||
        marks.some(b=>b!==head && b!==line && right(b)>x && left(b)<x+w && top(b)<y+h && bottom(b)>y)) return false;
    let bg;
    const moved=sample(canvas,time,{rules,before(ctx,text){
      if (ctx.canvas===canvas && text===head.text && !bg) bg=read(ctx,x,y,w,h);
    }});
    if (!bg || !moved || marks.length!==moved.length ||
        !marks.every((b,i)=>fixed(b,moved[i],b===head||b===line?dy:0))) return false;
    const fg=read(canvas.getContext('2d'),x,y,w,h);
    return fg && legible(bg,fg,{x,y,w,h},head,line,dy);
  }

  // 连续两次看到同一图层的四个锚点同步减淡，再确认它们已离场。
  function exit(canvas,shot,last,rules,sample) {
    const end=cues[shot].endSec, next=cues[shot+1];
    if (!next) return true;
    const group=[last.head,last.line,last.pin,last.peer];
    const {head,line}=last;
    const present=marks=>marks.some(m=>m.text===head.text || m.text===line.text);
    const first=sample(canvas,end+.04);
    if (!first) return false;
    if (!present(first)) return true;
    const until=Math.min(end+.8,next.endSec-.04);
    if (until<end+.3 || inks.some(r=>r.shot===shot+1 && (r.text===line.text || r.text===head.text))) return false;
    const later=sample(canvas,end+.18), gone=sample(canvas,until);
    if (!later || !gone || present(gone)) return false;
    const opacity=marks=>{
      const rows=group.map(a=>marks.find(b=>fixed(a,b)));
      if (rows.every(c=>c && c.alpha===rows[0].alpha)) return rows[0].alpha;
    };
    const a=opacity(first), b=opacity(later);
    if (!(a<1 && a>b+.04 && b>0)) return false;
    for (const r of rules) if (r.text===head.text || r.text===line.text) r.carryUntil=until;
    const moved=sample(canvas,end+.18,{rules});
    return moved && moved.length===later.length && later.every((c,i)=>
      fixed(c,moved[i],c.text===head.text||c.text===line.text ? rules[0].dy : 0) && moved[i].alpha===c.alpha);
  }

  function raise({canvas,shot,a,b},held,sample,edge=false) {
    const [caption,anchor]=a.slot.align==='center'?[b,a]:[a,b];
    const initial=group(held,held.find(m=>m.text===caption.text),held.find(m=>m.text===anchor.text));
    if (!initial) return;
    const {head,line,pin,peer}=initial, {startSec,endSec}=cues[shot];
    if (labels[shot-1]?.includes(head.text) || labels[shot+1]?.includes(head.text) ||
        inks.some(r=>r.shot===shot)) return;
    const frames=[], byWord=new Map([[head.text,head]]);
    // 口播中途换字时，长短文案与标题始终共用同一位移。
    for (const time of [startSec+.06,times[shot],startSec+.72*(endSec-startSec),endSec-.06]) {
      const marks=sample(canvas,time);
      if (!marks) return;
      const next=group(marks,marks.find(c=>c.origin && equal(c.origin,line.origin)),marks.find(c=>c.text===pin.text));
      if (!next || !fixed(head,next.head) || !equal(head.origin,next.head.origin) ||
          !fixed(pin,next.pin) || !fixed(peer,next.peer) || next.line.from!==line.from) return;
      byWord.set(next.line.text,next.line);
      frames.push({...next,time,marks});
    }
    if (edge) {
      // 仅擦边不处理。换字后两次都看到新句遮住图名，才能移动整组。
      const next=frames[2].line;
      if (next.text===line.text || !fixed(next,frames[3].line) ||
          Math.min(right(pin),right(next))-Math.max(left(pin),left(next))<pin.h*.5 ||
          Math.min(bottom(pin),bottom(next))-Math.max(top(pin),top(next))<pin.h*.6) return;
    }
    const dy=Math.floor(top(pin)-Math.max(...frames.map(r=>bottom(r.line)))-pin.h*.8);
    if (dy>=0 || -dy>canvas.height*.05 || byWord.size>4) return;
    const rules=[...byWord.values()].map(c=>({shot,text:c.text,slot:c.origin,from:c.from,dx:0,dy}));
    if (!frames.every(f=>verify(f,canvas,dy,rules,sample))) return;
    if (exit(canvas,shot,frames[frames.length-1],rules,sample)) return rules;
  }
  function stable({shot,canvas,a,b},sample,same) {
    const t=times[shot];
    if (t-cues[shot].startSec<.9 || inks.some(r=>r.shot===shot && (r.text===a.text || r.text===b.text))) return;
    let held;
    for (const gap of [.4,.8]) {
      held=sample(canvas,t-gap);
      if (!held || ![a,b].every(r=>held.some(c=>same(r,c) && c.alpha===1 &&
          Math.hypot(c.x-r.x,c.y-r.y)<1 && Math.abs(c.w-r.w)<1 && Math.abs(c.h-r.h)<1))) return;
    }
    return held;
  }
  function confirm(pair,sample,same) {
    const held=stable(pair,sample,same);
    if (!held) return;
    const {shot,a,b}=pair,t=times[shot];
    pending.push({pair,held,index:issues.length});
    issues.push('第 '+(shot+1)+' 镜 ('+t.toFixed(1)+'s) 标注「'+a.text+'」与「'+b.text+'」持续重叠。请分开排布，检查同位置的长短文字和转场，保留原意和指向');
  }
  // 完成原有的交接、入镜与底板复查后才动用剩余帧。复画失败时保留原告警。
  function repair(sample,same) {
    for (const {pair,held,index} of pending.reverse()) {
      try {
        const rules=raise(pair,held,sample);
        if (!rules) continue;
        inks.push(...rules);
        issues.splice(index,1);
      } catch {}
    }
    // 擦边候选沿用总数和取样上限。复画不通过就不改动，也不新增告警。
    for (const pair of edges.slice(0,4-pairs.length)) {
      try {
        const held=stable(pair,sample,same);
        const rules=held && raise(pair,held,sample,true);
        if (rules) inks.push(...rules);
      } catch {}
    }
  }
  return {pairs,edges,find,confirm,repair};
}
