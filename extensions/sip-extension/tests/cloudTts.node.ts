/**
 * [INPUT]: cloudTts 协议适配器和内存 HTTP 回执。
 * [OUTPUT]: 验证九种服务的请求字段、音频解码和错误脱敏。
 * [POS]: 不使用真实密钥。实际浏览器播放由 cloud_tts_e2e.py 验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import test from "node:test";
import { customEndpoint, presets, synthesize } from "../src/lib/cloudTts.ts";

const input = "一段测试文字";
const key = "fixture-only";
const profile = (id: string) => ({
  id, key, url: "https://fixture.invalid/v1/", voice: presets[id].voices[0], model: presets[id].models[0] || "",
});
const wav = new Uint8Array(46);
wav.set(new TextEncoder().encode("RIFF....WAVEdata"));
wav.fill(255, 16, 20);
const mp3 = "ID3audio";
for (const id of Object.keys(presets)) {
  test(id + " 按协议发送并正确解析音频", async t => {
    const p = profile(id);
    let calls = 0;
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      calls++;
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      const headers = new Headers(init.headers);
      if (calls === 2) {
        assert.equal(id, "qwen");
        assert.equal(url, "https://fixture.aliyuncs.com/voice.wav");
        assert.equal(headers.has("authorization"), false);
        return new Response(wav);
      }
      assert.ok(url.startsWith(id === "custom" ? customEndpoint(p.url) : presets[id].url));
      const body = JSON.parse(String(init.body));
      assert.ok(JSON.stringify(body).includes(input));
      if (!["doubao", "mimo", "elevenlabs"].includes(id)) assert.equal(headers.get("authorization"), "Bearer " + key);
      switch (id) {
        case "doubao":
          assert.equal(headers.get("X-Api-Key"), key);
          assert.equal(headers.get("X-Api-Resource-Id"), p.model);
          assert.equal(body.req_params.speaker, p.voice);
          return new Response(["ID3a", "udio"].map(s => JSON.stringify({ data: btoa(s), code: 0 })).join("\n"));
        case "deepseek":
          assert.equal(body.voice_id, p.voice);
          return new Response(wav);
        case "qwen":
          assert.equal(body.input.voice, p.voice);
          return Response.json({ output: { audio: { url: "https://fixture.aliyuncs.com/voice.wav" } } });
        case "mimo":
          assert.equal(headers.get("api-key"), key);
          assert.equal(body.messages[1].content, input);
          return Response.json({ choices: [{ message: { audio: { data: btoa(String.fromCharCode(...wav)) } } }] });
        case "minimax":
          assert.equal(body.voice_setting.voice_id, p.voice);
          return Response.json({ data: { audio: "494433617564696f" } });
        case "elevenlabs":
          assert.equal(headers.get("xi-api-key"), key);
          assert.ok(url.endsWith("/" + p.voice));
          assert.equal(body.model_id, p.model);
          break;
        default:
          assert.equal(body.model, p.model);
          assert.equal(body.voice, id === "siliconflow" ? p.model + ":" + p.voice : p.voice);
          assert.equal(body.input, input);
      }
      return new Response(mp3);
    });
    const clip = await synthesize(p, input);
    assert.equal(calls, id === "qwen" ? 2 : 1);
    if (["qwen", "mimo", "deepseek"].includes(id)) {
      assert.equal(clip.mime, "audio/wav");
      const view = new DataView(Uint8Array.from(atob(clip.data), c => c.charCodeAt(0)).buffer);
      assert.equal(view.getUint32(4, true), 38);
      assert.equal(view.getUint32(16, true), 26);
    } else {
      assert.equal(clip.mime, "audio/mpeg");
      assert.equal(atob(clip.data), mp3);
    }
  });
}

test("目的地校验、接口补全、空密钥与超长请求", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("不得发出请求"); });
  for (const url of ["http://example.com", "https://user:pass@host/", "https://host/?key=123", "file:///tmp"]) {
    assert.throws(() => customEndpoint(url));
  }
  assert.equal(customEndpoint("http://127.0.0.1:3000/v1/audio/speech/"), "http://127.0.0.1:3000/v1/audio/speech");
  await assert.rejects(synthesize({ ...profile("openai"), key: "" }, input), /API Key/);
  await assert.rejects(synthesize(profile("qwen"), "a".repeat(641)), /过长/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("不回传服务端错误正文，不向第三方地址下载千问音频", async t => {
  let status = 401;
  const fetch = t.mock.method(globalThis, "fetch", () => Response.json({
    error: key, output: { audio: { url: "https://external.invalid/anything" } },
  }, { status }));
  await assert.rejects(synthesize(profile("qwen"), input), /API Key/);
  status = 429;
  await assert.rejects(synthesize(profile("qwen"), input), /额度/);
  status = 200;
  await assert.rejects(synthesize(profile("qwen"), input), /地址无效/);
  await assert.rejects(synthesize(profile("openai"), input), /未收到有效/);
  assert.equal(fetch.mock.callCount(), 4);
});
