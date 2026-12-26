/**
 * [INPUT]: standalone/cloudAsr.ts context prompt, WAV generator, chunk merger, request builder, and response parsers.
 * [OUTPUT]: Verifies Doubao Flash and OpenAI transcription compatibility plus timestamp offset merging.
 * [POS]: Unit test suite for standalone Cloud ASR.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAsrContextPrompt,
  buildTranscriptionRequest,
  createSilentWavBytes,
  mergeChunkCues,
  parseDoubaoFlashResponse,
  parseOpenAiTranscriptionResponse,
} from "../src/lib/standalone/cloudAsr.ts";

test("buildAsrContextPrompt produces hotwords for doubao and structured context for prompt mode", () => {
  const meta = {
    title: "NextToken Podcast with OpenAI and DeepSeek",
    author: "Joe",
    description: "Discussion on Qwen3 and Whisper pipelines",
  };
  const doubao = buildAsrContextPrompt(meta, "doubao");
  assert.match(doubao, /OpenAI/);
  assert.match(doubao, /DeepSeek/);
  const prompt = buildAsrContextPrompt(meta, "prompt");
  assert.match(prompt, /标题：NextToken/);
  assert.match(prompt, /作者\/主播：Joe/);
});

test("createSilentWavBytes writes valid RIFF WAVE header", () => {
  const wav = createSilentWavBytes(1, 16000);
  assert.equal(wav.byteLength, 44 + 32000);
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), "RIFF");
  assert.equal(String.fromCharCode(...wav.subarray(8, 12)), "WAVE");
});

test("mergeChunkCues offsets and orders multi-chunk segments", () => {
  const merged = mergeChunkCues([
    { offsetSec: 300, cues: [{ start: 1, end: 3, text: "second chunk" }] },
    { offsetSec: 0, cues: [{ start: 0, end: 2, text: "first chunk" }] },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0]!.text, "first chunk");
  assert.equal(merged[1]!.start, 301);
  assert.equal(merged[1]!.end, 303);
});

test("parseDoubaoFlashResponse and parseOpenAiTranscriptionResponse normalize timestamps", () => {
  const doubao = parseDoubaoFlashResponse({
    result: { utterances: [{ text: "你好", start_time: 1500, end_time: 3500 }] },
  });
  assert.deepEqual(doubao, [{ start: 1.5, end: 3.5, text: "你好" }]);

  const openai = parseOpenAiTranscriptionResponse({
    segments: [{ start: 2, end: 4.5, text: "hello world" }],
  });
  assert.deepEqual(openai, [{ start: 2, end: 4.5, text: "hello world" }]);
});

test("buildTranscriptionRequest formats Doubao headers and OpenAI multipart form", async () => {
  const wav = createSilentWavBytes(0.2, 16000);
  const doubaoReq = await buildTranscriptionRequest(
    { id: "d", provider: "doubao", protocol: "doubao-flash", baseUrl: "https://openspeech.bytedance.com/api/v3", model: "bigmodel", apiKey: "uuid-key", useContext: true },
    { bytes: wav, mimeType: "audio/wav", filename: "a.wav", offsetSec: 0 },
    { title: "DeepSeek Talk" },
  );
  assert.match(doubaoReq.url, /\/auc\/bigmodel\/recognize\/flash$/);
  assert.equal((doubaoReq.init.headers as Record<string, string>)["X-Api-Key"], "uuid-key");

  const sfReq = await buildTranscriptionRequest(
    { id: "s", provider: "siliconflow", protocol: "openai-transcriptions", baseUrl: "https://api.siliconflow.cn/v1", model: "Qwen/Qwen3-ASR-1.7B", apiKey: "sk-sf", useContext: true },
    { bytes: wav, mimeType: "audio/wav", filename: "a.wav", offsetSec: 0 },
    { title: "Podcast" },
    "zh",
  );
  assert.equal(sfReq.url, "https://api.siliconflow.cn/v1/audio/transcriptions");
  assert.equal((sfReq.init.headers as Record<string, string>).Authorization, "Bearer sk-sf");
  assert.ok(sfReq.init.body instanceof FormData);
});
