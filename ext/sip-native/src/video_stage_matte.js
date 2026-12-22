/**
 * [INPUT]: 画稿初始化时的离屏图案铺色，及铺色前后的像素覆盖率。
 * [OUTPUT]: 保留物体表面的混合纹理。仅在透明外沿整圈染灰时复原透明孔与半透像素。
 * [POS]: video_stage_runtime 在作者脚本前安装，接管时间轴前撤销。预检仍独立检查灰底。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
(() => {
  const entry=document.currentScript, proto=window.CanvasRenderingContext2D?.prototype;
  const Pattern=window.CanvasPattern;
  if (!entry || !proto || typeof Pattern!=='function') return;
  const field=Object.getOwnPropertyDescriptor(proto,'fillRect');
  if (!field?.writable || typeof field.value!=='function') return;
  const paint=field.value, n=32;
  let probe, attempts=12, remaining=4*1024*1024;

  // 同预检一样先缩读。排除整幅底纹、空白画布、已有衬板和贴边物体。
  function silhouette(canvas) {
    if (!probe) {
      const thumb=document.createElement('canvas');
      thumb.width=thumb.height=n;
      probe=thumb.getContext('2d',{willReadFrequently:true});
      probe.imageSmoothingEnabled=false;
      probe.globalCompositeOperation='copy';
    }
    probe.drawImage(canvas,0,0,n,n);
    const data=probe.getImageData(0,0,n,n).data;
    let solid=0, clear=0, rim=0;
    for (let y=0; y<n; y++) for (let x=0; x<n; x++) {
      const a=data[(y*n+x)*4+3];
      if (a===255) solid++;
      if (Math.min(x,y,n-1-x,n-1-y)>=3) continue;
      rim++;
      if (a===0) clear++;
    }
    return solid>=n*n*.12 && clear>=rim*.7;
  }

  function prepare(ctx,x,y,w,h) {
    const canvas=ctx.canvas, W=canvas.width, H=canvas.height;
    if (canvas.isConnected || canvas.localName!=='canvas' || Math.min(W,H)<64 ||
        W*H>Math.min(remaining,2*1024*1024) || ctx.shadowBlur || ctx.shadowOffsetX || ctx.shadowOffsetY ||
        (ctx.filter && ctx.filter!=='none') || ![x,y,w,h].every(Number.isFinite)) return;
    const attr=ctx.getContextAttributes?.();
    if (attr?.colorSpace && attr.colorSpace!=='srgb') return;
    const m=ctx.getTransform();
    if (m.b || m.c || m.a<=0 || m.d<=0) return;
    const left=Math.max(0,x*m.a+m.e), top=Math.max(0,y*m.d+m.f);
    const width=Math.min(W,(x+w)*m.a+m.e)-left, height=Math.min(H,(y+h)*m.d+m.f)-top;
    if (!(width>=W*.88 && height>=H*.88)) return;
    attempts--;
    if (!silhouette(canvas)) return;
    remaining-=W*H;
    return {W,H,left,top,width,height,original:ctx.getImageData(0,0,W,H)};
  }

  function restore(ctx,{W,H,left,top,width,height,original}) {
    const before=original.data, after=ctx.getImageData(0,0,W,H).data;
    const alpha=ctx.globalAlpha*255;
    let blank=0, gray=0, low=255, high=0, jumps=0, prev=-1, last;
    const levels=new Set();
    // 只在铺色矩形内部核对原先全透明的外沿。噪点须近灰、透明度一致，且有明暗变化。
    for (let y=0; y<n; y++) for (let x=0; x<n; x++) {
      if (Math.min(x,y,n-1-x,n-1-y)>=3) continue;
      const col=Math.floor(left+width*(x+.5)/n), row=Math.floor(top+height*(y+.5)/n);
      const i=(row*W+col)*4;
      if (before[i+3]) continue;
      blank++;
      const r=after[i], g=after[i+1], b=after[i+2];
      if (Math.abs(after[i+3]-alpha)>2 || Math.max(r,g,b)-Math.min(r,g,b)>10) continue;
      gray++;
      levels.add(r);
      if (x>0 && prev===y*n+x-1 && Math.abs(r-last)>=14) jumps++;
      prev=y*n+x;
      last=r;
      low=Math.min(low,r);
      high=Math.max(high,r);
    }
    // 平滑的明暗过渡与双色格也能覆盖四角。两者保留原画。
    if (blank<n*6 || gray<blank*.95 || high-low<50 || levels.size<12 || jumps<gray*.1) return;

    // 只接收原本实心处的叠色。孔洞、抗锯齿边缘和投影保留铺色前的 RGBA。
    const dst=new Uint32Array(before.buffer), src=new Uint32Array(after.buffer);
    for (let i=0; i<dst.length; i++) if (before[i*4+3]===255) dst[i]=src[i];
    ctx.putImageData(original,0,0);
  }

  function guarded() {
    let snapshot;
    if (attempts>0 && (this.globalCompositeOperation==='overlay' || this.globalCompositeOperation==='soft-light') &&
        this.globalAlpha>=.25 && this.globalAlpha<=.94 && this.fillStyle instanceof Pattern) {
      try { snapshot=prepare(this,...arguments); } catch {} // 受限画布沿用原绘制。
    }
    const value=paint.apply(this,arguments);
    if (snapshot) {
      try { restore(this,snapshot); } catch {} // 读回或写回失败，保留作者的合成结果。
    }
    return value;
  }
  entry.__sipFinishMatte=()=>{
    attempts=0;
    probe=null;
    if (proto.fillRect===guarded) proto.fillRect=paint;
    delete entry.__sipFinishMatte;
  };
  proto.fillRect=guarded;
})();
