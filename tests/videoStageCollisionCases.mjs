/**
 * [INPUT]: videoStageFixture 导入预检与正式画笔。双倍画布支持左右对齐、文字换行和局部取色。
 * [OUTPUT]: 核对两行标题与成排图名分离。验证窄字形换字、退场、遮挡、缺帧、变色与错误回退。
 * [POS]: 复用实际位移路径。用不同题材验证试绘、拼图与跳帧结果。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {runtime} from './videoStageFixture.mjs'

function exhibit(kind='') {
  const right=kind==='right', flip=x=>right?960-x:x
  const cues=[{startSec:0,endSec:4},{startSec:4,endSec:8}]
  let draws=[],seeks=0,reads=0,playing=false
  const canvas={localName:'canvas',width:1920,height:1080,isConnected:true,closest:()=>false,childNodes:[],
    getBoundingClientRect:()=>({left:0,top:0,width:960,height:540,right:960,bottom:540}),
    getContext:()=>({getImageData(l,t,w,h){
      reads++
      assert.ok(!playing)
      if(kind==='denied')throw Error('不可读')
      const data=new Uint8ClampedArray(w*h*4)
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const ink=draws.some(({box:[a,b,c,d]})=>x+l>=a&&x+l<c&&t+y>=b&&t+y<d)
        const color=(kind==='mask'&&ink)||(kind==='panel'&&t+y<80)?80:kind==='dark'?42:
          ink&&kind!=='clipped'&&(x%6<2||y%8===0)?35:218
        data.set([color,color,color,kind==='glass'?90:255],(y*w+x)*4)
      }
      return {data,width:w,height:h}
    }})}
  class Brush {
    canvas=canvas
    globalAlpha=1
    globalCompositeOperation='source-over'
    textBaseline='alphabetic'
    fillStyle='#232323'
    getImageData(...args){return canvas.getContext('2d').getImageData(...args)}
    getTransform(){return {a:2,b:0,c:0,d:2,e:0,f:0}}
    measureText(s){
      const size=parseInt(this.font),w=size*s.length*(size>30?.61:1)
      const l=this.textAlign==='center'?w/2:this.textAlign==='left'?0:w
      return {width:w,actualBoundingBoxLeft:l,actualBoundingBoxRight:w-l,
        actualBoundingBoxAscent:size*.8,actualBoundingBoxDescent:size*.1}
    }
    fillText(s,x,y){
      const m=this.measureText(s)
      draws.push({s,x,y,box:[x-m.actualBoundingBoxLeft,y-m.actualBoundingBoxAscent,
        x+m.actualBoundingBoxRight,y+m.actualBoundingBoxDescent].map(k=>2*k)})
    }
    strokeText(){}
    clearRect(){}
  }
  const raw=Brush.prototype.fillText,window={CanvasRenderingContext2D:Brush}
  const env={window,document:{getElementById:id=>id==='sip-video-cues'?{textContent:JSON.stringify(cues)}:null,
    body:{querySelectorAll:()=>[canvas]}},getComputedStyle:()=>({display:'block',visibility:'visible',opacity:1})}
  function paint(t) {
    draws=[];seeks++
    const c=new Brush()
    const narrow=kind.startsWith('narrow')
    const switchAt=kind==='narrowStill'?Infinity:kind==='narrowFlash'?3.5:2.45
    const line=t>switchAt?'两处温室同时供水':'各自独立供水'
    const fade=t>=4 && t<4.5 && ['dissolve','moving','static','mixed'].includes(kind)
    if(fade)c.globalAlpha=kind==='static'?1:1-(t-4)*2
    c.textAlign=right?'right':'left'
    c.font='36px monospace'
    if(kind!=='noTitle'&&(t<4||kind==='continues'||fade)){
      if(kind==='outline')c.strokeText('1962',flip(53),72)
      c.fillText('1962',flip(53),kind==='high'?51:kind==='drift'?70+t:72)
    }
    if(t>=4&&!fade)return
    c.font='16px serif'
    if(kind==='color'&&t>3)c.fillStyle='#623d3d'
    if(fade&&kind==='mixed')c.globalAlpha*=.7
    c.fillText(line,flip(54),102+(fade&&kind==='moving'?(t-4)*90:0))
    c.textAlign='center';c.font='13px sans-serif';c.fillStyle='#345151'
    if(kind==='late'&&t>3.1)return
    c.fillText('温室',flip(narrow?158:151),103)
    if(kind!=='noPeer' && kind!=='narrowNoPeer')c.fillText('果园',flip(815),103)
    if((kind==='obstacle'||kind==='narrowObstacle')&&t>2.4)c.fillText('开关',flip(144),82)
    if(kind==='clone')c.fillText('1962',flip(510),120)
    if(kind==='fail'&&window.__sipVideoSeek.previewInks)throw Error('试绘失败')
  }
  const wrap=runInNewContext(runtime('video_stage_text.js'),env)
  const audit=runInNewContext(runtime('video_stage_audit.js'),env)
  window.__sipVideoSeek=wrap(paint,cues,[])
  const result=JSON.parse(audit({times:[2,6],width:960,height:540,safe:90}))
  const preview=window.__sipVideoSeek
  assert.equal(Brush.prototype.fillText,raw)
  assert.ok(!result.fatal && seeks<=38 && reads<=64)
  assert.equal(JSON.stringify(preview.previewInks??[]),JSON.stringify(result.inks))
  const play=wrap(paint,cues,result.inks),sampleCount=reads
  playing=true
  return {...result,sample(t){
    preview(t);const first=draws
    play(t);assert.deepEqual(draws,first)
    assert.equal(Brush.prototype.fillText,raw)
    assert.equal(reads,sampleCount)
    return draws
  }}
}

test('左右两端的标题与换字说明共用相同位移，图名保持原位，跳帧等同拼图',()=>{
  for(const mode of ['left','right']){
    const {issues,inks,labels,sample}=exhibit(mode)
    assert.equal(issues.length,0)
    assert.equal(inks.length,3)
    assert.equal(new Set(inks.map(r=>r.dy)).size,1)
    assert.ok(inks.every(r=>r.shot===0&&r.dy<0&&r.dx===0))
    assert.ok(labels[0].includes('温室')&&labels[0].includes('各自独立供水'))
    for(const t of [3.96,.02,1.5,2.45,2.46,3.44]){
      const [title,desc,anchor,peer]=sample(t)
      assert.equal(desc.s,t>2.45?'两处温室同时供水':'各自独立供水')
      assert.equal(desc.y-title.y,30)
      assert.ok(title.box[1]>=24 && desc.box[3]+10<=anchor.box[1])
      assert.equal(anchor.y,103);assert.equal(peer.y,103)
      assert.equal(anchor.x,mode==='right'?809:151)
    }
    assert.equal(sample(4.1).length,0)
  }
})

test('无成组依据、跨镜标题、不能确认落点及试绘失败时保留原位和重叠告警',()=>{
  for(const mode of ['moving','static','mixed','noTitle','noPeer','continues','high','outline','clone','color','drift','obstacle','late','fail','glass','denied','dark','panel','clipped']){
    const {issues,inks,sample}=exhibit(mode)
    assert.equal(inks.length,0,mode)
    assert.match(issues[0]??'',/各自独立供水.*温室.*持续重叠/,mode)
    assert.equal(sample(2).find(r=>r.s==='各自独立供水').y,102,mode)
  }
})


test('旧图在后一镜继续淡出，标题与最后一句一起留在原位移，前一句不延续',()=>{
  const {issues,inks,sample}=exhibit('dissolve')
  assert.equal(issues.length,0)
  const last=sample(3.96)
  for(const t of [4.46,4,4.18,4.04])assert.deepEqual(sample(t),last)
  assert.deepEqual(inks.filter(r=>r.carryUntil).map(r=>r.text).sort(),['1962','两处温室同时供水'])
  assert.deepEqual(sample(4.58),[])
})

test('短句只擦到图名边缘，后半镜连续换成长句并压住图名才一起上移',()=>{
  const {issues,inks,sample}=exhibit('narrow')
  assert.equal(issues.length,0)
  assert.equal(inks.length,3)
  for (const t of [3.94,.05,2.55,1.51]){
    const [head,desc,pin]=sample(t)
    assert.equal(pin.x,158)
    assert.equal(pin.y,103)
    assert.equal(desc.y-head.y,30)
    assert.ok(desc.box[3]+10<=pin.box[1])
  }
})

test('图名字形擦边但没有稳定长句，或试绘不安全时，保留位置且不误报',()=>{
  for (const mode of ['narrowStill','narrowFlash','narrowNoPeer','narrowObstacle']){
    const {issues,inks,sample}=exhibit(mode)
    assert.equal(issues.length,0,mode)
    assert.equal(inks.length,0,mode)
    assert.equal(sample(3.96)[1].y,102)
  }
})
