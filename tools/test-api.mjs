/**
 * tools/test-api.mjs — 用本地 mock 服务验证识别 / 翻译的协议与清洗逻辑。
 * 需要先运行：node tools/mock-api.mjs
 * 运行：node tools/test-api.mjs
 */
import assert from 'node:assert/strict';
import {
  ApiError,
  cleanAsrText,
  cleanTranslation,
  toUserMessage,
  transcribeAudio,
  translateText
} from '../shared/api.js';
import { encodeWav } from '../shared/audio.js';

const asr = {
  endpoint: 'http://127.0.0.1:8787/v1/audio/transcriptions',
  apiKey: 'mock',
  model: 'mock-whisper',
  language: 'auto',
  prompt: ''
};
const llm = {
  enabled: true,
  endpoint: 'http://127.0.0.1:8787/v1/chat/completions',
  apiKey: 'mock',
  model: 'mock-translator',
  targetLanguage: '简体中文',
  customPrompt: ''
};

const pcm = new Float32Array(16000).fill(0.05);
const wav = encodeWav([pcm], 16000);

const original = await transcribeAudio({ asr }, wav);
assert.ok(original.length > 0);
console.log('✓ ASR:', original);

const translated = await translateText({ llm }, original);
assert.ok(translated.length > 0);
console.log('✓ LLM:', translated);

// 文本清洗
assert.equal(cleanAsrText('[Music]'), '');
assert.equal(cleanAsrText('  hello   world  '), 'hello world');
assert.equal(cleanAsrText('请不吝点赞 订阅 转发 打赏支持明镜与点点栏目'), '');
assert.equal(cleanAsrText('你好 世界'), '你好世界');
assert.equal(cleanTranslation('```text\n你好\n```'), '你好');
assert.equal(cleanTranslation('译文：你好'), '你好');
assert.equal(cleanTranslation('“你好”'), '你好');
console.log('✓ 文本清洗');

// HTTP 错误
try {
  await transcribeAudio(
    { asr: { ...asr, endpoint: 'http://127.0.0.1:8787/v1/nope' } },
    wav
  );
  assert.fail('应当抛出 404');
} catch (error) {
  assert.ok(error instanceof ApiError);
  assert.equal(error.status, 404);
  assert.match(toUserMessage(error), /404/);
  console.log('✓ HTTP 错误映射:', toUserMessage(error));
}

// 网络错误
try {
  await translateText(
    { llm: { ...llm, endpoint: 'http://127.0.0.1:9/v1/chat/completions' } },
    'hello'
  );
  assert.fail('应当抛出网络错误');
} catch (error) {
  assert.match(toUserMessage(error), /网络请求失败/);
  console.log('✓ 网络错误映射:', toUserMessage(error));
}

console.log('\nAPI 协议测试全部通过。');
