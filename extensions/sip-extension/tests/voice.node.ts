/**
 * [INPUT]: 模型偏好、转写采样协议、字幕时间轴和语音桥接。
 * [OUTPUT]: 验证分段边界、采样端序、过期偏好与回环限制。
 * [POS]: 语音纯函数和请求边界回归。不调用识别服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from "node:test";
import assert from "node:assert/strict";
import { pcm16, preferred, recognize, sentences, srt } from "../src/lib/voiceClient.ts";
import { localVoice } from "../src/lib/sipBridge.ts";

test("保留失效的明确选择，避免静默替换模型", () => {
  const models = [
    { id: "qwen", installed: false },
    { id: "base", installed: true },
  ];
  assert.equal(preferred(models), "base");
  assert.equal(preferred(models, "qwen"), "qwen");
});
test("中英长句分段不切开代理对，不跳过末尾", () => {
  const text = "中文。hello!\n" + "😄".repeat(173) + "末尾";
  const parts = sentences(text);
  assert.equal(parts.join(""), text.replace("\n", ""));
  assert.ok(parts.every((p) => [...p].length <= 160));
});
test("有符号 16 位采样与毫秒进位", () => {
  assert.deepEqual(
    [...Buffer.from(pcm16(new Float32Array([-1, 0.5, 1])), "base64")],
    [0, 128, 0, 64, 255, 127],
  );
  assert.equal(
    srt([{ start: 59.9999, end: 3600.01, text: "字幕" }]),
    "1\n00:01:00,000 --> 01:00:00,010\n字幕\n",
  );
});
test("长文件逐段使用绝对时间。取消后不再发下一段", async () => {
  let calls = 0;
  const mock = {
    runtime: {
      sendMessage: async () => {
        calls++;
        return { ok: true, segments: [{ start: 0, end: 1, text: "句子" }] };
      },
    },
  };
  Object.assign(globalThis, { browser: mock });
  const audio = new Float32Array(31 * 16000);
  const rows = await recognize(
    audio,
    "base",
    () => true,
    () => {},
  );
  assert.equal(calls, 2);
  assert.equal(rows[1].start, 29.95);
  assert.deepEqual(
    await recognize(
      audio,
      "base",
      () => calls < 3,
      () => {},
    ),
    [],
  );
  assert.equal(calls, 3);
  Reflect.deleteProperty(globalThis, "browser");
});
test("网页不能发起下载、任意路径请求或把音频传给远端地址", async () => {
  assert.throws(() => localVoice("install", {}));
  assert.throws(() => localVoice("../other", {}));
  const local = {
    get: async (key: string) => ({ [key]: { bridgeUrl: "http://127.0.0.1.example.invalid", token: "sample" } }),
  };
  Object.assign(globalThis, { browser: { storage: { local } } });
  await assert.rejects(localVoice("recognize", {}), /仅可连接本机/);
  Reflect.deleteProperty(globalThis, "browser");
});
