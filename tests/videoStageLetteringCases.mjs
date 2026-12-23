/**
 * [INPUT]: videoStageFixture 装入生产预检和文字画笔。模拟缩放、旋转和双语字幕。
 * [OUTPUT]: 核对跨镜字距、整体跟随、全组退场和无法验证时的原告警。
 * [POS]: 用移动星图和英文题注检验通用规则。实际成片另由 WebKit 验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {runtime} from './videoStageFixture.mjs'

function stage({kind='',word='小熊星座',portrait=false}={}) {
  const [width,height]=portrait?[540,960]:[960,540]
  const W=width*2,H=height*2,top=portrait?.82:.88
  const cues=[{startSec:0,endSec:4},{startSec:4,endSec:8}]
  const pill={textContent:kind==='empty'?'':'星图移动',
    getBoundingClientRect:()=>({left:.28*width,right:.72*width,top:top*height,bottom:.98*height,width:.44*width,height:(.98-top)*height})}
  let paints,reads=0,visits=0,mode=kind
  const canvas={width:W,height:H,isConnected:true,localName:'canvas',closest:()=>false,childNodes:[],
    getBoundingClientRect:()=>({left:0,right:width,top:0,bottom:height,width,height}),
    getContext:()=>({getImageData(x,y,w,h){
      reads++
      if(kind==='blocked') throw Error('不允许取色')
      const data=new Uint8ClampedArray(w*h*4)
      for(let i=0;i<data.length;i+=4){
        const v=kind==='dark'?30:kind==='split'&&y+Math.floor(i/4/w)<H*top-22?70:182
        data.set([v,v,v,255],i)
      }
      return {data,width:w,height:h}
    }})}
  class Brush {
    canvas=canvas
    font='500 30px serif'
    textAlign='center'
    textBaseline='middle'
    globalAlpha=.8
    globalCompositeOperation='source-over'
    fillStyle='#203041'
    getTransform(){return {...this.m}}
    measureText(){
      return {width:26,actualBoundingBoxLeft:13,actualBoundingBoxRight:13,
        actualBoundingBoxAscent:13,actualBoundingBoxDescent:13}
    }
    fillText(s,x,y){paints.push({s,x,y,alpha:this.globalAlpha,m:this.getTransform()})}
    strokeText(){}
    clearRect(){}
  }
  const orig=Brush.prototype.fillText,win={CanvasRenderingContext2D:Brush}
  const doc={getElementById:id=>id==='sip-video-cues'?{textContent:JSON.stringify(cues)}:
    id==='sip-sub-pill'?pill:null,body:{querySelectorAll:()=>[canvas]}}
  const env={window:win,document:doc,getComputedStyle:()=>({visibility:'visible',opacity:1,display:'block'})}
  const wrap=runInNewContext(runtime('video_stage_text.js'),env)
  const audit=runInNewContext(runtime('video_stage_audit.js'),env)
  function draw(t) {
    visits++;paints=[]
    const c=new Brush()
    const a=kind==='static'?1:1+t*.01
    const slope=kind==='steep'?.16:-.05
    c.m={a,b:a*slope,c:-a*slope,d:a,e:t===3.5?105:W*.46+(kind==='static'?0:t*14),f:H*top+(t===3?146:21)}
    if(kind==='single' && t>4)c.m.f=H*.60
    if(kind==='missing'&&win.__sipVideoSeek.previewInks)return
    if((kind==='different'&&t>=4)||mode==='tint')c.fillStyle='#40231f'
    if(kind==='shadow')c.shadowColor='#222222'
    if(kind==='outline')c.strokeText(word[0],-60,0)
    Array.from(word).forEach((ch,n)=>{
      const x=(n-(word.length-1)/2)*42
      if(mode==='mirror'){c.m.b=.12;c.m.c=-.12}
      if(mode==='other')c.font='500 31px serif'
      if(mode==='hidden')c.canvas.isConnected=false
      c.fillText(ch,x,kind==='scatter'?n%2*8:0)
    })
    if(kind==='obstacle')c.fillText('航线',0,-32)
    if(kind==='unrelated')c.fillText('其他说明',0,4)
    assert.equal(c.globalAlpha,.8)
    assert.equal(c.fillStyle,(kind==='different'&&t>=4)||mode==='tint'?'#40231f':'#203041')
  }
  win.__sipVideoSeek=kind==='noop'?draw:wrap(draw,cues,[])
  const report=JSON.parse(audit({times:[2,6],width,height,safe:portrait?192:76}))
  assert.equal(report.fatal,false)
  assert.equal(Brush.prototype.fillText,orig)
  assert.deepEqual(JSON.parse(JSON.stringify(win.__sipVideoSeek.previewInks||[])),report.inks)
  const seen=reads
  const render=wrap(draw,cues,report.inks)
  return {report,seen,visits,render(t,preview=false,variant=kind){
    mode=variant;canvas.isConnected=true
    if(preview)win.__sipVideoSeek(t)
    else render(t)
    assert.equal(Brush.prototype.fillText,orig)
    assert.equal(reads,seen)
    return paints
  }}
}

test('移动星图逐字排版按原图局部坐标上移。旋转、字距、原色、透明度和跳帧保持一致',()=>{
  for(const options of [{},{word:'ORION',portrait:true}]){
    const {report,render,seen}=stage(options)
    assert.deepEqual(report.issues,[])
    assert.equal(report.inks.filter(x=>x.lettering).length,2)
    assert.ok(seen>=2 && seen<=6)
    const a=render(2),b=render(6)
    assert.equal(a.map(r=>r.s).join(''),options.word||'小熊星座')
    assert.ok(a[0].y<0 && a[0].y>=-92)
    for(const group of [a,b]){
      assert.ok(group.every(x=>x.y===a[0].y&&x.alpha===group[0].alpha&&x.alpha>.59))
      assert.ok(group.slice(1).every((x,i)=>x.x-group[i].x===42))
    }
    if (!options.portrait) {
      const side=render(3.5)
      assert.ok(side.every(x=>x.alpha===side[0].alpha&&x.alpha>0&&x.alpha<.45))
    }
    assert.deepEqual(a,render(2,true))
    assert.deepEqual(a,render(2))
    assert.ok(render(3).every(x=>x.alpha===0))
  }
})

test('衬色、其他标注、相机或试绘不满足条件时保留字幕告警和原位',()=>{
  for(const kind of ['static','blocked','dark','split','obstacle','different','steep','scatter','outline','shadow','missing','noop']){
    const {report,render}=stage({kind})
    assert.ok(report.issues.some(q=>q.includes('字幕多次盖住')),kind)
    assert.ok(!report.inks.some(x=>x.lettering),kind)
    assert.equal(render(2)[0].y,0,kind)
  }
})

test('无字幕、单次经过和逐字读数不触发移动。其他被挡文字仍单独上报',()=>{
  for(const options of [{kind:'empty'},{kind:'single'},{word:'2026'}]){
    const {report,render}=stage(options)
    assert.equal(report.inks.some(x=>x.lettering),false)
    assert.equal(render(6)[0].y,0)
  }
  const {report}=stage({kind:'unrelated'})
  assert.ok(report.issues.some(x=>x.includes('其他说明')))
})

test('预检规则只跟随同一题注，换色、换字体、改变角度和离屏绘制均沿用原位',()=>{
  const {render}=stage()
  const origin=render(2)
  for(const mode of ['tint','other','mirror','hidden']){
    assert.ok(render(2,false,mode).every(row=>row.y===0&&row.alpha===.8),mode)
    assert.deepEqual(render(2),origin)
  }
})
