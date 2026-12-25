/**
 * [INPUT]: videoStageFixture 提供画布。独立用例检验成组标题、逐字题注、离屏纹理裁切、渐变淡出、曲线对读、点群投影、透镜、印版、错参、投影方向、标牌轨迹、入镜标注、边注、跨镜图注、成组彩图例及译文行框。
 * [OUTPUT]: node --test tests/VideoStage.test.mjs 校验启动错误、字号字色、转场角标与边注位移。覆盖字距、取景、长译文合排、双语停顿、字幕遮挡、贴图灰底、重复原话起音、跨镜轨迹与故障恢复。
 * [POS]: 用内存节点校验台词和绘制顺序。WebKit 负责最终排版。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import './videoCaptionWrapCases.mjs'
import './videoStageLetteringCases.mjs'
import './videoStageMatteCases.mjs'
import './videoStageFadeCases.mjs'
import './videoStageTraceCases.mjs'
import './videoStageFontCases.mjs'
import './videoStageMarginCases.mjs'
import './videoStageContrastCases.mjs'
import './videoStageLegendCases.mjs'
import './videoStageParticlesCases.mjs'
import './videoStageCollisionCases.mjs'
import './videoStageEntryCases.mjs'
import './videoStagePanelCases.mjs'
import './videoStagePlateCases.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runtime, typeStage, auditCaption } from './videoStageFixture.mjs'
import { runInNewContext } from 'node:vm'

test("时间轴未载入时区分语法错误和浏览器对象遮蔽，不重放脚本", () => {
  const window = {__sipStageMissingSeek:true, __sipVideoSeek() {}}
  const scripts = [
    {src:'external.js',textContent:'!!!'},
    {id:'sip-stage-primitives',textContent:'!!!'},
    {type:'application/json',textContent:'{"sample": 3}'},
    {type:'module',textContent:'export const data = 1;'},
    {textContent:'window.executed = true'}
  ]
  const audit = runInNewContext(runtime('video_stage_audit.js'), {window, document:{scripts}})
  const inspect = () => JSON.parse(audit({times:[0], width:1920, height:1080, safe:0}))
  assert.match(inspect().issues[0], /缺少时间轴函数/)
  scripts.push({textContent:"'use strict'; const x = 03; function document() {} document.createElement('canvas')"})
  const failure = inspect()
  assert.equal(failure.fatal, true)
  assert.match(failure.issues[0], /SyntaxError/)
  assert.match(failure.issues[1], /document.*遮蔽/)
  assert.equal(window.executed, undefined)
})

function motion(cues) {
  return runInNewContext(runtime('video_stage_clock.js'))(cues)
}

function clock(cues) {
  return motion(cues).shot
}

test('画布只移动遮住数字的小单位，保留数字与实测压缩宽度', () => {
  const {Canvas,wrap,ctx} = typeStage()
  const original = Canvas.prototype.fillText
  const draw = wrap(t => {
    ctx.fillText(256,100,300,320)
    ctx.fillText('个',321,285)
    ctx.fillText('256',100,300,160)
    ctx.fillText('个',280,285)
    return t
  })
  assert.equal(draw(2),2)
  assert.deepEqual(ctx.calls[0],[256,100,300,320])
  assert.ok(ctx.calls[1][1]>332 && ctx.calls[1][1]<341)
  assert.deepEqual(ctx.calls[2],['256',100,300,160])
  assert.deepEqual(ctx.calls[3],['个',280,285])
  assert.equal(Canvas.prototype.fillText,original)
})

test('居中数字和单位按左右墨迹避让，已压缩或画布右侧没有余量时保持原位', () => {
  const {wrap,ctx} = typeStage()
  ctx.textAlign = 'center'
  const draw = wrap(max => {
    ctx.fillText('28',1008,441,max)
    ctx.fillText('小时',1141,456,1600)
  })
  draw(1500)
  assert.deepEqual(ctx.calls[0],['28',1008,441,1500])
  assert.ok(Math.abs(ctx.calls[1][1] - (1008 + 92 + 51 + 51*.18)) < 1e-6)
  draw(136)
  assert.equal(ctx.calls[3][1],1141)
  ctx.canvas.width=1200
  draw(1500)
  assert.equal(ctx.calls[5][1],1141)
})

test('单独斜切的数字回到单位坐标后，只按同高处的字形留空', () => {
  const {wrap,ctx} = typeStage()
  const draw = wrap(shear => {
    ctx.matrix = {a:2,b:0,c:shear*2,d:2,e:200,f:600}
    ctx.fillText('256',0,0)
    ctx.matrix = {a:2,b:0,c:0,d:2,e:0,f:0}
    ctx.fillText('个',321,285)
  })
  draw(-.075)
  // 共同高度落在数字坐标 [-54,-15]。右端取 332 + 54 × .075。
  assert.ok(Math.abs(ctx.calls[1][1] - (332 + 54*.075 + 39*.18)) < 1e-6)
  draw(.075)
  assert.ok(Math.abs(ctx.calls[3][1] - (332 - 15*.075 + 39*.18)) < 1e-6)
  draw(-1)
  assert.equal(ctx.calls[5][1],321)
  ctx.canvas.width=740
  draw(-.075)
  assert.equal(ctx.calls[7][1],321)
})

test('单位避让不跨帧、不跨画布、不改动故意叠字、旋转字或越界排版', () => {
  const {Canvas,wrap,ctx} = typeStage()
  const other = new Canvas()
  const original = Canvas.prototype.fillText
  for (const [value,x,y,change] of [
    ['个',321,215], ['个',341,285], ['个',200,285], ['一条消息',321,285],
    ['个',321,285,c=>{c.matrix.b=.1}], ['个',321,285,c=>{c.matrix.e=3}],
    ['个',321,285,c=>{c.textAlign='right'}], ['个',321,285,c=>{c.canvas.width=365}],
  ]) {
    const current = new Canvas()
    wrap(() => {
      current.fillText('256',100,300)
      change?.(current)
      current.fillText(value,x,y)
    })(0)
    assert.deepEqual(current.calls.at(-1),[value,x,y])
  }
  const seek = wrap(t => {
    if(t===0) ctx.fillText(256,100,300)
    else if(t===1) {ctx.fillText(256,100,300);other.fillText('个',321,285)}
    else if(t===2) throw Error('检查异常恢复')
    else ctx.fillText('个',321,285)
  })
  seek(0);seek(3);seek(1)
  assert.equal(ctx.calls[1][1],321)
  assert.equal(other.calls[0][1],321)
  assert.throws(()=>seek(2),/检查异常恢复/)
  assert.equal(Canvas.prototype.fillText,original)
})

test('跨镜轨迹按实测起音过点，同向不停顿，停留和折返均不越界', () => {
  const {time, track} = motion([
    {id:'s',startSec:0,endSec:2,speech:1.5,parts:[{text:'开门',at:0,marks:[0,.5]}]},
    {id:'t',startSec:2,endSec:7,speech:4,parts:[{text:'过山过桥',at:0,marks:[0,.1,.625,.75]}]},
  ])
  assert.equal(time(0,.5,'开'), 0)
  assert.equal(time(0,.5,'门'), .75)
  assert.equal(time(1,.1,'过',2), 4.5)
  assert.equal(time(1,.8,'雨'), 6)
  assert.equal(time(1,8), 7)
  assert.equal(time(2), null)
  assert.equal(time('constructor'), null)
  assert.equal(time(.5), null)
  const path = track([[time(0),0,5],[time(1),60,10],[time(1,.1,'过',2),61,10],[7,30,0]])
  const dx = 1e-5
  const vLeft = (60-path(2-dx)[0])/dx, vRight = (path(2+dx)[0]-60)/dx
  assert.ok(vLeft > .1 && Math.abs(vLeft-vRight)<.001)
  for (let i = 250; i >= 0; i--) {
    const [x,y] = path(2+i/100)
    assert.ok(x>=60 && x<=61)
    assert.equal(y,10)
  }
  assert.deepEqual([...path(4.5)],[61,10])
  assert.deepEqual([...path(22)],[30,0])
  assert.deepEqual([...path(-1)],[0,5])
  assert.deepEqual([...path(2)],[60,10])
})

test('同镜两个数量共用开头时，按进度区分实测起音，指定次数优先', () => {
  const {time, shot, track} = motion([{
    id:'water',startSec:12,endSec:22,speech:8,parts:[
      {text:'注入一千五百升',at:0,marks:[0,.1,.25,.3,.35,.4,.45]},
      {text:'剩下一千升',at:.6,marks:[.6,.7,.75,.8,.9]}
    ]
  }])
  const a = time(0,.7,'一千五百'), b = time(0,.59,'一千')
  assert.deepEqual([a,b],[14,18])
  assert.equal(time(0,.59,'一千',1),14)
  assert.equal(time(0,.1,'一千',2),18)
  assert.equal(time(0,.5,'一千',3),17)
  assert.equal(time(0,.4,'一千'),14)
  assert.equal(shot(21).at('一千'),14)
  const move = track([[a,1],[b,2]])
  for (const t of [18,16,14,16]) assert.equal(move(t)[0],1+(t-14)/4)
})

test('重复原话跨分句匹配，缺少完整起音或有效进度时保留首次出现', () => {
  const parts = [
    {text:'𠮷 AI，𠮷',at:0,marks:[0,.05,.05,.375]},
    {text:'AI。𠮷 ai',at:.5,marks:[.5,.5,.875,.9,.9]}
  ]
  const build = () => motion([{id:'line',startSec:1,endSec:9,speech:8,parts}]).time
  const time = build()
  assert.equal(time(0,.42,'𠮷AI'),4)
  assert.equal(time(0,.86,'𠮷AI'),8)
  for (const p of [NaN,undefined,2,-1]) assert.equal(time(0,p,'𠮷AI'),1)
  delete parts[1].marks
  assert.equal(build()(0,.86,'𠮷AI'),1)
})

test('相同时间以最后一个有效点为准，反复跳转与调用者改值不会改变轨迹', () => {
  const {track} = motion([])
  const rows = [[2,11],[0,1],[null,0],[1,2,3],[1,NaN],[2,5]]
  const sample = track(rows)
  rows[1][1] = 100
  sample(0)[0] = 200
  assert.equal(sample(1)[0],3)
  assert.equal(sample(0)[0],1)
  assert.equal(sample(2)[0],5)
  assert.equal(track([[1,42]])(0)[0],42)
  assert.equal(track([])(0).length,0)
  assert.equal(track(null)(0).length,0)
})

test('脚本只坏一帧时，按原帧率和本镜边界重采样，不改正常帧', () => {
  const wrap = runInNewContext('(' + runtime('video_stage_seek.js') + ')')
  for (const fps of [24, 25, 30, 60]) {
    const calls = [], t = 1.5
    const sample = wrap(time => {
      calls.push(time)
      if (Math.abs(time-t) < .65/fps) throw Error('单帧故障')
      return true
    }, [{startSec:1, endSec:2}])
    assert.equal(sample(t-1/fps, fps), false)
    assert.deepEqual(calls, [t-1/fps])
    assert.equal(sample(t, fps), true)
    assert.ok(calls.at(-1) < t && calls.at(-1) > t-1/fps)
    assert.ok(calls.every(time => time >= t-1/fps && time < t+1/fps))
    assert.equal(sample(t+1/fps, fps), false)
    assert.throws(() => sample(t), /单帧故障/)
  }
})

test('不可跨镜借用画面，连续脚本故障保留原始错误', () => {
  const wrap = runInNewContext('(' + runtime('video_stage_seek.js') + ')')
  const cues = [{startSec:0,endSec:1}, {startSec:1,endSec:2}]
  for (const time of [0, .999, 1, 1.999, 2]) {
    const calls = []
    const run = wrap(t => { calls.push(t); if(t===time) throw Error('切点') }, cues)
    assert.throws(() => run(time, 24), /切点/)
    assert.deepEqual(calls, [time])
  }
  const run = wrap(t => { if(t>=.5) throw Error(t===.5 ? '原始故障' : '持续异常') }, cues)
  assert.throws(() => run(.5, 24), /原始故障/)
})

test('预检按采样序号返回脚本异常，普通布局问题不触发补画', () => {
  const script = runInNewContext(runtime('video_stage_audit.js'), {
    window:{ __sipVideoSeek(t){ if (t===3) throw Error('出错的镜头') } },
    document:{
      getElementById:()=>null,
      body:{querySelectorAll:()=>[{
        parentElement:null, childNodes:[{nodeType:3,nodeValue:'边界文字'}],
        closest:()=>false, localName:'p',
        getBoundingClientRect:()=>({left:50,top:400,width:500,height:80,right:550,bottom:480})
      }]}
    },
    getComputedStyle:()=>({visibility:'visible',opacity:1,display:'block',fontSize:'36px'})
  })
  const result = JSON.parse(script({times:[1,3,5],width:400,height:720,safe:100}))
  assert.equal(result.fatal, true)
  assert.deepEqual(result.failed,[1])
  assert.equal(result.labels.length,3)
  assert.ok(result.issues.some(msg=>msg.includes('文字横向超出')))
})

// 模拟横屏插画的双倍分辨率画布。两镜使用相同的角标字体、坐标和不同的字色。
const shots = [{startSec:0,endSec:2},{startSec:2,endSec:4}]
function corner(ctx, t) {
  ctx.font='bold 20px serif'
  ctx.textAlign='left'
  ctx.textBaseline='middle'
  ctx.fillStyle=t<2?'#f8f6ef':'#1c3045'
  ctx.getImageData=(_,__,w,h)=>({data:new Uint8ClampedArray(w*h*4).fill(0xff)})
}

test('固定角标三帧均偏浅才借用本片同位置的深色。不开字幕也检查，录制不读像素', () => {
  const times=[]
  const {inks,issues,labels}=auditCaption((c,t)=>{
    times.push(t)
    corner(c,t)
    c.fillText(t<2?'Route A':'Route B',24,28)
  },{cues:shots,safe:0})
  assert.deepEqual(issues,[])
  assert.deepEqual(labels,[['Route A'],['Route B']])
  assert.deepEqual(times,[1,3,.36,1.76])
  assert.equal(inks.length,1)
  assert.equal(inks[0].to,'#1c3045')
  const {Canvas,ctx,wrap,window}=typeStage()
  Object.assign(ctx,{canvas:{isConnected:true,width:1920,height:1080},globalAlpha:1,
    globalCompositeOperation:'source-over',matrix:{a:2,b:0,c:0,d:2,e:40,f:20}})
  const painted=[]
  Canvas.prototype.fillText=function() {painted.push(this.fillStyle); if(painted.length===16) throw Error('原稿出错')}
  const draw=wrap(t=>{
    corner(ctx,0)
    ctx.getImageData=()=>assert.fail('录制不能读回')
    ctx.fillText('Route A',24,28)
    assert.equal(ctx.fillStyle,'#f8f6ef')
    ctx.fillText('Route A',24,29)
    ctx.fillText('Route B',24,28)
    ctx.globalAlpha=.5
    ctx.fillText('Route A',24,28)
    ctx.globalAlpha=1
    ctx.fillText('Route A',24,28,100)
  },shots,inks)
  for (const t of [1.99,2,0]) draw(t)
  const original='#f8f6ef', fixed='#1c3045'
  assert.deepEqual(painted,[fixed,...Array(9).fill(original),fixed,...Array(4).fill(original)])
  assert.throws(()=>draw(.5),/原稿出错/)
  assert.equal(ctx.fillStyle,original)
  // 预检后才拍拼图。同一绘制器在取色前后使用不同规则，录制不依赖该页状态。
  window.__sipVideoSeek=wrap(()=>ctx.fillText('Route A',24,28),shots)
  window.__sipVideoSeek(1)
  window.__sipVideoSeek.previewInks=inks
  window.__sipVideoSeek(1)
  assert.deepEqual(painted.slice(-2),[original,fixed])
})

test('百分比坐标经 JSON 往返的末位差异不影响配色，实际移位仍不改色', () => {
  const {Canvas,ctx,wrap}=typeStage()
  Object.assign(ctx,{canvas:{isConnected:true,width:1080,height:1920},globalAlpha:1,
    globalCompositeOperation:'source-over',matrix:{a:1,b:0,c:0,d:1,e:0,f:0}})
  corner(ctx,0)
  const slot={width:1080,height:1920,x:1004.4,y:73.44,sx:1,sy:1,
    font:ctx.font,align:ctx.textAlign,baseline:ctx.textBaseline}
  const inks=[{shot:0,slot,text:'Line C',from:ctx.fillStyle,to:'#1c3045'}]
  const painted=[]
  Canvas.prototype.fillText=function(){ painted.push(this.fillStyle) }
  const x=1080*.93
  assert.notEqual(x,slot.x)
  wrap(()=>{ctx.fillText('Line C',x,1080*.068);ctx.fillText('Line C',x+.001,1080*.068)},shots,inks)(1)
  assert.deepEqual(painted,['#1c3045','#f8f6ef'])
})

test('同一角标跨镜保留时跟随底色切换，短暂掠过、断镜和不同文字不提前换色', () => {
  const inspect = (cut, {text='路线', gap=0}={}) => {
    const cues=[...shots,{startSec:4+gap,endSec:6}]
    const {inks}=auditCaption((c,t)=>{
      corner(c,t<2 ? 2 : 0)
      if (t>=2 && t<cut) c.getImageData=(_,__,w,h)=>{
        const data=new Uint8ClampedArray(w*h*4)
        for(let i=3;i<data.length;i+=4) data[i]=255
        return {data}
      }
      c.fillText(t<4?text:'路线',24,28)
    },{cues,times:[1,3,5]})
    assert.deepEqual(inks.map(i=>i.shot),[2])
    return {inks,cues}
  }
  const {inks,cues}=inspect(3.2)
  assert.equal(inks[0].startSec,3.3)
  assert.equal(inspect(3.6).inks[0].startSec,undefined)
  assert.equal(inspect(3.2,{text:'图例'}).inks[0].startSec,undefined)
  assert.equal(inspect(3.2,{gap:.05}).inks[0].startSec,undefined)

  const {Canvas,ctx,wrap}=typeStage()
  Object.assign(ctx,{canvas:{isConnected:true,width:1920,height:1080},globalAlpha:1,
    globalCompositeOperation:'source-over',matrix:{a:2,b:0,c:0,d:2,e:40,f:20}})
  const painted=[]
  Canvas.prototype.fillText=function(){painted.push(this.fillStyle)}
  const draw=wrap(()=>{corner(ctx,0);ctx.fillText('路线',24,28)},cues,inks)
  for(const t of [4.5,3.29,3.3,6,3.9])draw(t)
  assert.deepEqual(painted,['#1c3045','#f8f6ef','#1c3045','#f8f6ef','#1c3045'])
})

test('保护描边、运动、非实色、渐隐、转场、混色和无法取色的角标，复核失败不改变正常镜号', () => {
  for (const reason of ['stroke','move','alpha','gradient','shadow','center','accent','fade','mixed',
                         'taint','fault','lost','palette','clear','transparent','rotate']) {
    const result=auditCaption((c,t)=>{
      corner(c,t)
      if (reason==='stroke') c.strokeText('路线',24,28)
      if (reason==='alpha') c.globalAlpha=.8
      if (reason==='gradient') c.fillStyle={}
      if (reason==='shadow') c.shadowColor='#000000'
      if (reason==='accent') c.fillStyle='#ffa100'
      if (reason==='palette') c.fillStyle='#f8f6ef'
      if (reason==='rotate') c.getTransform=()=>({a:2,b:.1,c:0,d:2,e:40,f:20})
      if (reason==='taint') c.getImageData=()=>{throw Error('不可读')}
      if (reason==='transparent' || reason==='mixed' || (reason==='fade' && t<1)) {
        c.getImageData=(_,__,w,h)=>{
          const data=new Uint8ClampedArray(w*h*4).fill(255)
          const end=data.length*(reason==='mixed' ? .4 : 1)
          for(let i=0;i<end;i+=4) data.fill(0,i,i+(reason==='transparent'?4:3))
          return {data}
        }
      }
      if (reason==='fault' && t<1) throw Error('补采失败')
      if (reason==='lost' && t===1.76) return
      c.fillText('路线',reason==='center'?400:reason==='move' && t<1?25:24,28)
      if (reason==='clear') c.clearRect(0,0,1920,1080)
    },{cues:shots})
    assert.deepEqual(result.inks,[],reason)
    assert.deepEqual(result.failed,[],reason)
    assert.deepEqual(result.issues,[],reason)
  }
})

test('角标取色每片最多 64 次，跳过的采样仍保留文字', () => {
  let reads=0
  const cues=Array.from({length:75},(_,i)=>({startSec:i,endSec:i+1}))
  const result=auditCaption((c,t)=>{
    corner(c,t)
    c.getImageData=()=>{reads++;throw Error('拒绝读回')}
    c.fillText('文章出处',24,28)
  },{cues,times:cues.map(c=>c.startSec+.5)})
  assert.equal(reads,64)
  assert.deepEqual(result.inks,[])
  assert.deepEqual(result.labels.at(-1),['文章出处'])
})

test('画布实字在两个时刻被实际字幕挡住才修订，保留原有文字记录', () => {
  const draw=c=>c.fillText('河岸',400,490)
  const result=auditCaption(draw)
  assert.deepEqual(result.labels,[['河岸'],['河岸']])
  assert.equal(result.issues.length,1)
  assert.match(result.issues[0],/1\.0s.*字幕多次盖住.*河岸/)
  assert.deepEqual(auditCaption(draw,{safe:0}).issues,[])
  assert.deepEqual(auditCaption(draw,{subtitle:''}).issues,[])
  assert.deepEqual(auditCaption(draw,{times:[1,1]}).issues,[])
  assert.deepEqual(auditCaption((c,t)=>{if(t===1){draw(c);draw(c)}}).issues,[])
  assert.deepEqual(auditCaption((c,t,p)=>{p.textContent=t===1?'这一句':'';draw(c)}).issues,[])
})

test('跳过字幕两侧、半透明装饰、离屏贴图、已清空的字和大幅旋转', () => {
  const result=auditCaption(c=>{
    c.fillText('已清空',400,490)
    c.clearRect(0,0,1920,1080)
    c.fillText('靠左',200,490)
    c.fillText('靠上',400,440)
    c.fillText('压缩到左侧',285,490,20)
    c.fillStyle='rgba(0, 0, 0, 0.2)'
    c.fillText('暗纹',400,490)
    c.fillStyle='#123456'
    c.getTransform=()=>({a:2,b:1,c:0,d:2,e:40,f:-380})
    c.fillText('旋转装饰',400,490)
    const off=new c.constructor()
    off.canvas={isConnected:false}
    off.fillText('离屏',400,490)
    c.drawImage(off.canvas,0,0)
  })
  assert.deepEqual(result.issues,[])
  assert.ok(result.labels[0].includes('离屏'))
  assert.ok(!result.labels[0].includes('已清空'))
})

// 不透明物体周围叠一层纹理。用边缘像素区分正常透明底、衬板、渐隐和未裁切的材质。
function textureRead(kind = 'noise') {
  return (_x, _y, w, h) => {
    const data = new Uint8ClampedArray(w * h * 4)
    for (let i = 0; i < w * h; i++) {
      const x = i % w, y = Math.floor(i / w)
      const body = x >= w / 4 && x < w * .75 && y >= h / 4 && y < h * .75
      const a = {transparent:0, solid:255, fade:70+x*4}[kind] ?? 173
      const v = kind === 'plate' ? 105 : 60+(i*13)%140
      data.set(body && kind !== 'grain' ? [210,120,60,255] :
        [v,kind === 'tinted' ? v-44 : v,v,a],4*i)
    }
    return {data}
  }
}

test('只复核多帧可见的同一张离屏贴图，不把衬板、透明边缘和全屏颗粒当成灰底', () => {
  const src = {localName:'canvas',width:400,height:280,isConnected:false}
  const draw = c => c.drawImage(src,20,30)
  const hit = auditCaption(draw,{read:textureRead(),safe:0})
  assert.equal(hit.issues.length,1)
  assert.match(hit.issues[0],/离屏贴图边缘/)
  for (const kind of ['transparent','solid','plate','tinted','fade','grain']) {
    assert.deepEqual(auditCaption(draw,{read:textureRead(kind)}).issues,[],kind)
  }
  let reads = 0
  const count = (...args) => { reads++; return textureRead()(...args) }
  const ignored = c => {
    c.drawImage(src,1000,0)
    c.drawImage(src,0,0,5,5)
    c.drawImage(src,0,0,960,540)
    c.drawImage(src,0,0,100,100,0,0,200,200)
    draw(c)
    c.clearRect(0,0,1920,1080)
  }
  assert.deepEqual(auditCaption(ignored,{read:count}).issues,[])
  assert.equal(reads,0)
  assert.deepEqual(auditCaption(c=>{draw(c);draw(c)},{times:[1,1],read:count}).issues,[])
  assert.equal(reads,1)
  assert.deepEqual(auditCaption(c=>c.drawImage({...src},0,0),{read:count}).issues,[])
  assert.deepEqual(auditCaption(draw,{read:()=>{throw Error('不能读贴图')}}).issues,[])
})

test('预检限制全片读回次数，超出预算仍继续记录文字', () => {
  let reads = 0
  const result = auditCaption(c=>{
    for(let i=0;i<32;i++) c.drawImage({localName:'canvas',width:480,height:270},0,0)
    c.fillText('继续画',0,0)
  },{times:[1,2,3,4],read:(...args)=>{reads++;return textureRead('transparent')(...args)}})
  assert.equal(reads,12)
  assert.deepEqual(result.labels,[['继续画'],['继续画'],['继续画'],['继续画']])
})

test('完整取景只保护本镜绑定的图片，复用同一节点做特写时恢复原样', () => {
  const original='file:///job/assets/cover.png'
  function img(src,w=600) {
    const vars=new Map()
    return {src,clientWidth:w,clientHeight:480,isConnected:true,vars,
      setAttribute(k,v){ vars.set(k,v) },removeAttribute(k){ vars.delete(k) },
      style:{ setProperty(k,v){vars.set(k,v)}, getPropertyValue(k){return vars.get(k)},
         removeProperty(k){vars.delete(k)} }}
  }
  const first=img(original), watermark=img('file:///job/assets/logo.png'), hidden=img(original,1)
  const protect=runInNewContext(runtime('video_stage_media.js'),{
    URL,document:{baseURI:'file:///job/stage.html',images:[first,watermark,hidden]},
    getComputedStyle:()=>({transform:'scale(1.25)'}),
    DOMMatrixReadOnly:class {a=1.25; d=1.25}
  })
  assert.equal(protect({}),null)
  const seek=protect({1:['./assets/cover.png']})
  first.complete=false
  first.clientHeight=0
  seek(1)
  assert.ok(first.vars.has('data-sip-frame'), '切镜时尚未解码的原图，首帧就应采用完整取景')
  first.complete=true
  first.clientHeight=480
  seek(1)
  assert.equal(first.vars.get('--sip-frame-x'),'60.00px')
  assert.equal(first.vars.get('--sip-frame-y'),'48.00px')
  assert.equal(watermark.vars.size+hidden.vars.size,0)
  seek(2)
  assert.equal(first.vars.size,0)
  seek(1)
  first.src=watermark.src
  seek(1)
  assert.equal(first.vars.size,0)
})

test('补画与普通舞台按原话的第几次出现取起音，跨镜倒放不串时', () => {
  const shot=clock([
    {id:'x',startSec:0,endSec:3,speech:2.5,parts:[
      {text:'𠮷，AI',at:0,marks:[0,.2,.2]},
      {text:'又说 AI',at:.6,marks:[.6,.64,.84,.84]}
    ]},
    {id:'y',startSec:3,endSec:5,speech:2,parts:[{text:'黑白',at:0}]}
  ])
  assert.equal(shot(0).at('𠮷'),0)
  assert.equal(shot(0).at('ai'),.5)
  assert.equal(shot(0).at('AI',2),2.1)
  assert.equal(shot(2).at('！！'),null)
  assert.equal(shot(3).at('AI'),null)
  assert.equal(shot(4).at('白'),4)
  assert.equal(shot(5).progress,1)
  assert.equal(shot(5.1),null)
  assert.equal(shot(2).id,'x')
})

test('局部补画只接管所选镜头，按旁白起音绘制两种不同路径', () => {
  const lines=[], inherited=[]
  const canvas={style:{},getContext:()=>new Proxy({
    fillText(text){lines.push(text)},
    createRadialGradient(){return {addColorStop(){}}},
    measureText(text){return {width:text.length * 25}},
  },{get(obj,key){return obj[key] ?? (()=>{})}})}
  const narration='绿光直行，黄光散开'
  const scenes=[0,4,8].map(startSec=>({
    startSec,endSec:startSec+4,narration,headline:'光的路径',visualBeat:'画出两束光'
  }))
  const shot=clock(scenes.map(s=>({...s,speech:4,parts:[
    {text:narration,at:0,marks:[.25,.25,.3,.4,.75,.75,.8,.9]}]})))
  const window={SipStage:{shot},__sipVideoSeek:t=>inherited.push(t)}
  const draw=runInNewContext(runtime('video_storyboard.js'),{
    window,document:{getElementById:()=>canvas}
  })
  draw({scenes,selected:[1],files:{},palette:{},width:720,height:1280})
  const seek=t=>{lines.length=0; window.__sipVideoSeek(t); return lines.slice()}
  assert.ok(!seek(4.6).includes('绿光'))
  assert.ok(seek(5.1).includes('绿光'))
  assert.ok(seek(7.1).includes('黄光'))
  assert.ok(!seek(6.8).includes('黄光'))
  assert.equal(canvas.style.display,'block')
  seek(8)
  assert.equal(canvas.style.display,'none')
  assert.deepEqual(inherited,[0,8])
})

function hud(cues, {maxHeight = 90, rows = () => 1, pillHeight, onFonts, measure} = {}) {
  const nodes = new Map()
  const element = () => ({
    childNodes: [], style: {}, scrollHeight: 150,
    set textContent(s) { this.text = s; this.childNodes.length = 0 },
    get textContent() { return this.childNodes.length ? this.childNodes.map(n => n.textContent).join('') : this.text },
    appendChild(n) { this.childNodes.push(n) },
  })
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, element())
    return nodes.get(id)
  }
  const secondary = get('sip-sub-secondary')
  Object.defineProperty(secondary, 'scrollHeight', {get: () => rows(secondary.textContent) * 25})
  Object.defineProperty(get('sip-sub-pill'), 'scrollHeight', {get: () =>
    pillHeight ? pillHeight(get('sip-sub-primary').textContent, secondary.textContent) :
      secondary.style.display === 'none' ? 100 : 150})
  const seek = runInNewContext(runtime('video_caption_hud.js') + '\nupdateHud', {
    CUES: cues, TOTAL: cues.at(-1).endSec, SHOW_SUBS: true, maxHeight,
    getComputedStyle(){measure?.();return {lineHeight:'25px'}},
    document: {getElementById: get, createElement: element, fonts:{addEventListener:(k,fn) => onFonts?.(fn)}}
  })
  const line = get('sip-sub-primary')
  return t => {
    seek(t)
    return {
      text: line.textContent,
      translation: get('sip-sub-secondary').textContent,
      offset: get('sip-sub-pill').style.marginBottom,
      active: line.childNodes.find(n => n.className.endsWith('-now'))?.textContent,
      opacity: Number(get('sip-sub-hud').style.opacity),
      scale: get('sip-sub-pill').style.transform,
      spans: line.childNodes.map(n => n.textContent)
    }
  }
}

test('未配对的长译文放得下就保留整句。主字幕与实测起音照常切换。字体变化后再量', () => {
  const full = 'A train needs more space to stop on wet rails.'
  const cue = {startSec:0,endSec:8,speech:8,parts:[
    {text:'遇到降雨',at:0},{text:'轨道湿滑',at:.6,marks:[.6,.65,.8,.85]}],
    translation:[{text:'A train needs more',at:0},{text:'space to stop on wet rails.',at:.4}],
    wholeTranslation:full}
  let count=0, changed, lines=2
  const seek=hud([cue], {maxHeight:180, rows:()=>lines, measure:()=>count++, onFonts:fn=>changed=fn})
  const later=seek(6.5)
  assert.equal(later.translation,full)
  assert.equal(later.text,'轨道湿滑')
  assert.equal(later.scale,'scale(1)')
  assert.equal(seek(1).translation,full)
  assert.equal(seek(1).text,'遇到降雨')
  assert.deepEqual(seek(6.5),later)
  assert.equal(count,1)
  lines=3
  changed()
  assert.equal(seek(1).translation,cue.translation[0].text)
  assert.equal(seek(4).translation,cue.translation[1].text)
  assert.equal(count,2)
  lines=1
  changed()
  assert.deepEqual(seek(6.5),later)
})

function trainCue() {
  return {startSec:10, endSec:18, speech:8, parts:[
    {text:'信号、道岔……列车进站', at:0, marks:[.04,.09,.15,.21,.43,.51,.55,.6]},
    {text:'雨停了', at:.75, marks:[.75,.78,.86]},
  ], wholeTranslation:'Signals, switches… A train pulls in just as the rain stops.',
  translation:[{text:'Signals, switches… A train',at:0},{text:'pulls in just as the rain stops.',at:.5}]}
}

test('窄屏整句放不下时，两种语言都在停顿后的实测起音换段，逆序定位与换字体可还原', () => {
  const cue=trainCue(), original=JSON.stringify(cue)
  let refresh, measures=0, fullRows=3
  const seek=hud([cue], {maxHeight:180, rows:t=>t===cue.wholeTranslation?fullRows:2,
    measure:()=>measures++,onFonts:fn=>refresh=fn})
  const cut=10+.43*8, after=seek(cut), before=seek(cut-.001)
  assert.equal(after.text,'列车进站')
  assert.ok(after.active.startsWith('列'))
  assert.equal(after.translation,'A train pulls in just as the rain stops.')
  assert.equal(before.text,'信号、道岔……')
  assert.equal(before.translation,'Signals, switches…')
  assert.equal(seek(16).text,'雨停了')
  assert.equal(seek(16).translation,after.translation)
  assert.equal(measures,1)
  fullRows=2
  refresh()
  assert.equal(seek(cut).translation,cue.wholeTranslation)
  assert.equal(seek(cut).text,cue.parts[0].text)
  fullRows=3
  refresh()
  assert.deepEqual(seek(cut-.001),before)
  assert.deepEqual(seek(cut),after)
  assert.equal(measures,3)
  assert.equal(JSON.stringify(cue),original)
})

test('保留已有主字幕边界和闭引号。两种语言的标点可用全角、半角或重复符号', () => {
  for (const [zh,en] of [['…」','...”'],['：',':'],['；',';'],['——','—']]) {
    const cue=trainCue()
    cue.parts=[{text:'开门'+zh,at:0,marks:[.1,.2]},{text:'车到站了',at:.38,marks:[.38,.43,.5,.6]}]
    cue.wholeTranslation='Doors open'+en+' The train has reached its destination.'
    const seek=hud([cue],{maxHeight:180,rows:t=>t===cue.wholeTranslation?3:1})
    assert.equal(seek(13).translation,'Doors open'+en)
    assert.equal(seek(13.04).translation,'The train has reached its destination.')
    assert.equal(seek(13.04).text,'车到站了')
  }
})

test('行尾隐藏的标点参与停顿计数。出现第二个冒号就不能猜测译文指向哪一个', () => {
  const cue=trainCue()
  cue.parts=[{text:'车站公布消息',ending:'：',at:0,marks:[.05,.1,.14,.2,.25,.29]},
    {text:'请在终点换乘',at:.4,marks:[.4,.52,.61,.72,.81,.9]}]
  cue.wholeTranslation='Platform announcement: please change trains at the last stop.'
  cue.translation=[{text:'Platform announcement: please',at:0},{text:'change trains at the last stop.',at:.5}]
  const probe=()=>hud([cue],{maxHeight:180,rows:t=>t===cue.wholeTranslation?3:1})
  const seek=probe()
  assert.equal(seek(10).text,'车站公布消息')
  assert.equal(seek(10).translation,'Platform announcement:')
  assert.equal(seek(13.2).translation,'please change trains at the last stop.')
  cue.parts[1].text='提醒：终点换乘'
  assert.equal(probe()(10).translation,cue.translation[0].text)
})

test('停顿不唯一、时刻、数字范围、网址、缺少起音、时间不足时保留整镜原切法', () => {
  for (const change of [
    c=>c.wholeTranslation=c.wholeTranslation.replace('…','—'),
    c=>c.wholeTranslation+='… More',
    c=>c.parts[1].text+='…',
    c=>delete c.parts[0].marks,
    c=>c.parts[0].marks.pop(),
    c=>c.parts[0].marks[4]=.21,
    c=>c.parts[1].at=.48,
    c=>c.speech=1.7,
    c=>c.wholeTranslation='Many letters'.repeat(9)+'… Now arriving.',
    ...['12:30','12…30','https://example.org'].map(value=>c=>{
      const text='开往'+value+'的列车'
      c.parts=[{text,at:0,marks:Array.from(text.match(/[\p{L}\p{N}]/gu),(_,i)=>.05*i)}]
      c.wholeTranslation='Train '+value+' is now arriving.'
    }),
  ]) {
    const cue=trainCue()
    change(cue)
    const seek=hud([cue],{maxHeight:180,rows:t=>t===cue.wholeTranslation?3:1})
    assert.equal(seek(10).translation,cue.translation[0].text)
    assert.equal(seek(10+cue.speech*.8).translation,cue.translation[1].text)
    assert.equal(seek(10).text,cue.parts[0].text)
  }
})

test('停顿后最后一段合排超高时整镜保留原切法', () => {
  const cue=trainCue()
  const seek=hud([cue],{maxHeight:180,rows:t=>t===cue.wholeTranslation?3:1,
    pillHeight:(zh,en)=>zh==='雨停了' && en.startsWith('A train') ? 190:150})
  assert.equal(seek(10).translation,cue.translation[0].text)
  assert.equal(seek(17).translation,cue.translation[1].text)
  assert.equal(seek(14).text,cue.parts[0].text)
})

test('任一主字幕与整句合排超出安全区，整镜沿用分段，反向进入也一致', () => {
  const wholeTranslation='The river widens once the snow melts.'
  const cue={startSec:0,endSec:6,speech:6,parts:[{text:'雪融化',at:0},{text:'河道渐渐变宽',at:.5}],
    translation:[{text:'The river widens',at:0},{text:'once the snow melts.',at:.33}],wholeTranslation}
  for (const order of [[1,4],[4,1]]) {
    const seek=hud([cue], {maxHeight:180,
      pillHeight:(zh,en)=>zh==='河道渐渐变宽' && en===wholeTranslation?195:150})
    for(const at of order) {
      const view=seek(at)
      assert.equal(view.translation,cue.translation[at===1?0:1].text)
      assert.equal(view.text,cue.parts[at===1?0:1].text)
      assert.equal(view.scale,'scale(1)')
    }
  }
})

test('问句退场时不把英文留给答句，主字幕保留译文占位，倒放恢复原基线', () => {
  const seek=hud([{startSec:0,endSec:8,speech:8,parts:[{text:'要吗？',at:0},{text:'要。',at:.5}],
    translation:[{text:'Need it?',at:0},{text:'',at:.5}]}])
  const answer=seek(4)
  assert.equal(answer.text,'要。')
  assert.equal(answer.translation,'')
  assert.equal(answer.offset,'30px')
  assert.equal(seek(3.999).translation,'Need it?')
  assert.equal(seek(3.999).offset,'0px')
  assert.deepEqual(seek(4),answer)
})

test('同文不同节奏按起音高亮，停顿中不提前点亮下一词', () => {
  const seek = hud([
    {startSec:0,endSec:4,speech:4,parts:[{text:'Blue, then red!',at:0,marks:[0,0,0,0,.2,.2,.2,.2,.90,.90,.90]}]},
    {startSec:4,endSec:8,speech:4,parts:[{text:'Blue, then red!',at:0,marks:[0,0,0,0,.1,.1,.1,.1,.5,.5,.5]}]}
  ])
  assert.match(seek(3.5).active, /then/)
  assert.match(seek(3.6).active, /red/)
  assert.match(seek(7.5).active, /red/)
  assert.match(seek(3.5).active, /then/)
  assert.equal(seek(3.5).text, 'Blue, then red!')
})

test('切镜不多留前镜两帧，查找空档不会提前显示结尾', () => {
  const seek = hud([
    {startSec:.2,endSec:2,speech:1.8,parts:[{text:'第一镜',at:0}]},
    {startSec:2,endSec:5,speech:2.7,parts:[{text:'第二镜',at:0},{text:'收尾',at:.5}]}
  ])
  assert.equal(seek(0).opacity,0)
  assert.equal(seek(2).text,'第二镜')
  assert.ok(seek(2.04).opacity > .8)
  assert.equal(seek(3.35).text,'收尾')
  assert.equal(seek(1.99).text,'第一镜')
})

test('数字、日期和表情不被拆散，双语字幕缩放受安全区约束', () => {
  const str = '拍摄于2015年4月15日，下降1,234.5%🌅'
  const view = hud([{startSec:0,endSec:4,speech:4,parts:[{text:str,at:0}],translation:[{text:'Sunset',at:0}]}])(1)
  assert.equal(view.text,str)
  assert.ok(view.spans.some(word => word.includes('2015年4月15日')))
  assert.ok(view.spans.some(word => word.includes('1,234.5%')))
  assert.ok(view.spans.some(word => word.includes('🌅')))
  assert.ok(parseFloat(view.scale.split('(')[1])<=.6)
})
