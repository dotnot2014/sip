/**
 * [INPUT]: videoStageFixture 读取预载脚本。内存画布模拟带孔物体、阴影与图案合成。
 * [OUTPUT]: 核验离屏贴图轮廓、材质细节、异常退路与初始化边界。
 * [POS]: 通过 VideoStage.test.mjs 运行。浏览器的混合结果另用实片检查。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { runtime } from './videoStageFixture.mjs'

function scene(options={}) {
  const size=96
  class CanvasPattern {}
  const boot={}
  class Brush {
    canvas={width:size,height:size,localName:'canvas',isConnected:false}
    fillStyle=new CanvasPattern()
    globalAlpha=.75
    globalCompositeOperation='overlay'
    shadowBlur=0
    shadowOffsetX=0
    shadowOffsetY=0
    filter='none'
    calls=0
    reads=0
    writes=0
    pixels=new Uint8ClampedArray(size*size*4)
    constructor() {
      for(let i=0;i<size*size;i++){
        const x=i%size, y=Math.floor(i/size)
        const body=x>=16&&x<80&&y>=16&&y<80
        const hole=x>=37&&x<59&&y>=37&&y<59
        const edge=x>=80&&x<86&&y>16&&y<80
        const a=options.backing??0
        this.pixels.set(body&&!hole?[80,37,13,255]:edge?[6,11,19,84]:[0,0,0,a],4*i)
      }
      this.canvas.owner=this
    }
    getTransform(){return {a:1,b:0,c:0,d:1,e:0,f:0,...options.transform}}
    getContextAttributes(){return {colorSpace:options.color||'srgb'}}
    getImageData(){
      this.reads++
      if(this.reads===options.failRead)throw Error('拒绝读回')
      return {data:this.pixels.slice()}
    }
    putImageData(image,x,y){
      this.writes++
      if(options.failWrite)throw Error('不可写')
      assert.equal(x+y,0)
      this.pixels.set(image.data)
    }
    fillRect(...args){
      this.calls++
      if(options.failPaint)throw Error('原画笔异常')
      this.last=args
      for(let i=0;i<size*size;i++){
        const j=i*4,gray=options.solid?121:options.ramp?48+(i%size):options.checker?75+122*(i%2):53+(i*19%157)
        if(this.pixels[j+3]===255)this.pixels.set([gray,65,30,255],j)
        else if(!options.clipped){
          const a=options.fade?85+i%97:Math.round(255*this.globalAlpha)
          this.pixels.set([gray,options.tinted?gray-39:gray,gray,a],j)
        }
      }
      this.painted=this.pixels.slice()
      return 37
    }
  }
  const thumb={
    getContext(){
      return {
        drawImage(src){this.image=src.owner.pixels},
        getImageData(x,y,w,h){
          const d=new Uint8ClampedArray(w*h*4)
          for(let i=0;i<w*h;i++){
            const j=4*(Math.floor((Math.floor(i/w)+.5)*size/h)*size+Math.floor((i%w+.5)*size/w))
            d.set(this.image.subarray(j,j+4),4*i)
          }
          return {data:d}
        },
      }
    },
  }
  const document={currentScript:boot,createElement:()=>thumb}
  const window={document,CanvasPattern,CanvasRenderingContext2D:Brush}
  const original=Object.getOwnPropertyDescriptor(Brush.prototype,'fillRect')
  if(options.locked)Object.defineProperty(Brush.prototype,'fillRect',{writable:false})
  runInNewContext(runtime('video_stage_matte.js'),{window,document,Uint8ClampedArray})
  return {Brush,c:new Brush(),boot,original,stop:()=>boot.__sipFinishMatte?.()}
}

test('纹理仅保留在不透明表面，孔洞、车窗、半透明毛边和投影逐字节复原',()=>{
  for(const blend of ['overlay','soft-light']){
    const {c,stop}=scene()
    c.globalCompositeOperation=blend
    const original=c.pixels.slice()
    assert.equal(c.fillRect(1,1,94,94),37)
    assert.equal(c.writes,1)
    assert.equal(c.calls,1)
    assert.equal(c.globalCompositeOperation,blend)
    assert.deepEqual(c.last,[1,1,94,94])
    for(let i=0;i<c.pixels.length;i+=4){
      const ref=original[i+3]===255?c.painted:original
      for(let j=0;j<4;j++)assert.equal(c.pixels[i+j],ref[i+j])
    }
    stop()
  }
})

test('衬板、平滑渐变、双色格、染色纹理、已裁切图案与半透底不动',()=>{
  for(const opts of [{solid:true},{ramp:true},{checker:true},{tinted:true},{fade:true},{clipped:true},{backing:17},{backing:255}]){
    const {c,stop}=scene(opts)
    c.fillRect(0,0,96,96)
    assert.equal(c.calls,1)
    assert.equal(c.writes,0,JSON.stringify(opts))
    assert.deepEqual(c.pixels,c.painted)
    stop()
  }
})

test('主画面、普通合成、非图案、投影、局部框和大画布不读原图',()=>{
  for(const [cfg,patch,args]of [
    [{},{globalCompositeOperation:'source-over'}],[{},{globalCompositeOperation:'multiply'}],
    [{},{fillStyle:'#777'}],[{},{globalAlpha:1}],[{},{globalAlpha:.1}],
    [{},{shadowBlur:3}],[{},{filter:'blur(2px)'}],[{color:'display-p3'},{}],
    [{transform:{c:.1}},{}],[{},{},[0,0,50,50]],[{},{},[200,220,96,96]],
    [{},{canvas:{width:96,height:96,localName:'canvas',isConnected:true}}],
    [{},{canvas:{width:8192,height:8192,localName:'canvas',isConnected:false}},[0,0,8192,8192]],
  ]){
    const {c,stop}=scene(cfg)
    Object.assign(c,patch)
    c.fillRect(...(args||[0,0,96,96]))
    assert.equal(c.reads,0)
    assert.equal(c.writes,0)
    assert.equal(c.calls,1)
    stop()
  }
})

test('探测或写回异常时只画一次，原画笔错误照常上报',()=>{
  for(const cfg of [{failRead:1},{failRead:2},{failWrite:true},{locked:true}]){
    const {c,stop}=scene(cfg)
    assert.equal(c.fillRect(0,0,96,96),37)
    assert.equal(c.calls,1)
    assert.deepEqual(c.pixels,c.painted)
    stop()
  }
  const {c,stop}=scene({failPaint:true})
  assert.throws(()=>c.fillRect(0,0,96,96),/原画笔异常/)
  assert.equal(c.calls,1)
  stop()
})

test('初始化限量，定位前撤下监听。被画稿保存的旧函数也停止取色',()=>{
  const {Brush,c,stop,boot,original}=scene()
  const hook=c.fillRect
  for(let i=0;i<24;i++)c.fillRect(0,0,96,96)
  assert.ok(c.reads>0&&c.reads<=24)
  stop()
  assert.deepEqual(Object.getOwnPropertyDescriptor(Brush.prototype,'fillRect'),original)
  assert.equal(boot.__sipFinishMatte,undefined)
  const b=new Brush()
  b.fillRect(0,0,96,96)
  const stale=new Brush()
  hook.call(stale,0,0,96,96)
  assert.equal(stale.reads,0)
  assert.equal(b.reads,0)
  const other=scene()
  const saved=other.c.fillRect
  const custom=other.Brush.prototype.fillRect=function(...args){return saved.apply(this,args)}
  other.stop()
  assert.equal(other.c.fillRect,custom)
  other.c.fillRect(0,0,96,96)
  assert.equal(other.c.reads,0)
})
