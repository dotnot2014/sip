/**
 * [INPUT]: Node 按 video_webkit 的顺序组合预检、图注、逐字题注与叠字复核脚本。用可替换的字形、矩阵和像素构建测试画布。
 * [OUTPUT]: runtime 读取内置脚本。typeStage 和 auditCaption 分别执行绘制与预检。
 * [POS]: 只模拟同步画布和字幕边界。检查原型恢复和预检拼图配色，真实排版由 WebKit 验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

export function runtime(file) {
  const script = readFileSync(new URL('../ext/sip-native/src/' + file, import.meta.url), 'utf8')
  return file === 'video_stage_audit.js'
    ? 'args => (' + script + ')(args, ' + runtime('video_stage_contrast.js') + ', ' + runtime('video_stage_lettering.js') + ', ' + runtime('video_stage_collision.js') + ')'
    : script
}

export function typeStage() {
  class Canvas {
    canvas = {width: 1920}
    textAlign = 'left'
    matrix = {a:1,b:0,c:0,d:1,e:0,f:0}
    calls = []
    get font() { return this.currentFont ?? '10px sans-serif' }
    set font(value) { this.currentFont = value }
    getTransform() { return { ...this.matrix } }
    measureText(text) {
      const [width, ascent] = String(text) === '256' ? [232,88] :
        text === '28' ? [184,110] : text === '小时' ? [102,51] : [41,39]
      const left = this.textAlign === 'center' ? width/2 : 0
      return {width,actualBoundingBoxLeft:left,actualBoundingBoxRight:width-left,
        actualBoundingBoxAscent:ascent,actualBoundingBoxDescent:0}
    }
    fillText(...args) { this.calls.push(args) }
  }
  const window = {CanvasRenderingContext2D:Canvas}
  const wrap = runInNewContext(runtime('video_stage_text.js'), {window})
  return {Canvas, wrap, ctx:new Canvas(), window}
}

// 内部画布为两倍分辨率。字幕框在视口坐标，不能拿画布坐标直接比较。
export function auditCaption(draw, {times = [1, 3], safe = 76, subtitle = '这一句', read, cues, sampler, width=960, height=540} = {}) {
  const canvas = {
    localName:'canvas',isConnected:true,childNodes:[],closest:()=>false,
    width:width*2,height:height*2,
    getBoundingClientRect:()=>({left:0,top:0,right:width,bottom:height,width,height})
  }
  const pill = {
    textContent:subtitle,
    getBoundingClientRect:()=>({left:330,top:474,right:630,bottom:520,width:300,height:46})
  }
  class Context {
    canvas=canvas
    fillStyle='#123456'
    globalCompositeOperation='source-over'
    globalAlpha=1
    getTransform(){return {a:2,b:0,c:0,d:2,e:40,f:20}}
    measureText(){return {width:80,actualBoundingBoxLeft:0,actualBoundingBoxRight:80,
      actualBoundingBoxAscent:15,actualBoundingBoxDescent:5}}
    fillText(){}
    strokeText(){}
    drawImage(){}
    clearRect(){}
  }
  const original=Context.prototype.fillText
  const window={CanvasRenderingContext2D:Context,__sipVideoSeek(t){draw(new Context(), t, pill)}}
  const audit=runInNewContext(runtime('video_stage_audit.js'), {
    window,
    document:{
      getElementById:id=>id==='sip-sub-pill'?pill:id==='sip-video-cues' && cues?{textContent:JSON.stringify(cues)}:null,
      body:{querySelectorAll:()=>[canvas]},
      createElement:()=>({getContext:()=>sampler ?? {getImageData:read}}),
    },
    getComputedStyle:()=>({visibility:'visible',opacity:1,display:'block'})
  })
  const result=JSON.parse(audit({times,width,height,safe}))
  assert.equal(Context.prototype.fillText,original)
  assert.equal(JSON.stringify(window.__sipVideoSeek.previewInks ?? []),JSON.stringify(result.inks))
  assert.equal(result.fatal,false)
  return result
}
