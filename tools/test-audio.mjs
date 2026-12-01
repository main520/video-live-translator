/**
 * tools/test-audio.mjs — 断句与 WAV 编码的单元测试（不依赖浏览器）。
 * 运行：node tools/test-audio.mjs
 */
import assert from 'node:assert/strict';
import {
  Segmenter,
  encodeWav,
  computeRms,
  rmsToDb,
  levelFromDb,
  BLOCK_MS
} from '../shared/audio.js';

const SAMPLE_RATE = 16000;
const BLOCK_SAMPLES = (SAMPLE_RATE * BLOCK_MS) / 1000;

function tone(amplitude = 0.2, blocks = 1) {
  const all = [];
  for (let b = 0; b < blocks; b += 1) {
    const data = new Float32Array(BLOCK_SAMPLES);
    for (let i = 0; i < data.length; i += 1) {
      data[i] = Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE) * amplitude;
    }
    all.push(data);
  }
  return all;
}

function silence(blocks = 1) {
  return Array.from({ length: blocks }, () => new Float32Array(BLOCK_SAMPLES));
}

// --- RMS / dB -------------------------------------------------------------
assert.equal(computeRms(new Float32Array(100)), 0);
assert.ok(computeRms(tone(0.5)[0]) > 0.3);
assert.ok(rmsToDb(0) < -100);
assert.equal(levelFromDb(-60), 0);
assert.equal(levelFromDb(0), 1);

// --- 正常断句 -------------------------------------------------------------
const segmenter = new Segmenter({
  segmentMinMs: 500,
  segmentMaxMs: 1500,
  silenceMs: 200,
  vadThresholdDb: -40,
  minSpeechRatio: 0.1
});

let event = segmenter.push(tone(0.25)[0]);
assert.equal(event.type, 'voice');
assert.equal(event.voiced, true);

// 继续说话到超过最短时长
for (let i = 0; i < 4; i += 1) event = segmenter.push(tone(0.25)[0]);
assert.equal(event.type, 'active');

// 连续静音 2 块后应当在静音处切分
event = segmenter.push(...silence(1));
assert.equal(event.type, 'active');
event = segmenter.push(...silence(1));
assert.equal(event.type, 'segment');
assert.ok(event.chunks.length >= 5);
assert.ok(event.ratio > 0.5);
console.log('✓ 正常语音在静音处断句');

// --- 低语音占比丢弃 -------------------------------------------------------
const quiet = new Segmenter({
  segmentMinMs: 500,
  segmentMaxMs: 1000,
  silenceMs: 200,
  vadThresholdDb: -40,
  minSpeechRatio: 0.6
});
assert.equal(quiet.push(tone(0.25)[0]).type, 'voice');
for (let i = 0; i < 8; i += 1) {
  const e = quiet.push(...silence(1));
  if (e.type === 'skip') {
    assert.equal(e.reason, 'low-speech-ratio');
    console.log('✓ 低语音占比片段被丢弃');
    break;
  }
}
assert.ok(quiet.blocks.length === 0, '切分后应清空缓存');

// --- 最长片段强制切分 -----------------------------------------------------
const forced = new Segmenter({
  segmentMinMs: 500,
  segmentMaxMs: 800,
  silenceMs: 500,
  vadThresholdDb: -40,
  minSpeechRatio: 0.1
});
forced.push(tone(0.25)[0]);
let forcedEvent = null;
for (let i = 0; i < 20; i += 1) {
  forcedEvent = forced.push(tone(0.25)[0]);
  if (forcedEvent.type === 'segment') break;
}
assert.equal(forcedEvent.type, 'segment');
assert.ok(forcedEvent.chunks.length <= 8);
console.log('✓ 连续说话时按最长时长强制切分');

// --- WAV 编码 -------------------------------------------------------------
const chunks = [...tone(0.25, 3), ...silence(2)];
const wav = encodeWav(chunks, SAMPLE_RATE);
const buffer = Buffer.from(await wav.arrayBuffer());
assert.equal(buffer.toString('ascii', 0, 4), 'RIFF');
assert.equal(buffer.toString('ascii', 8, 12), 'WAVE');
assert.equal(buffer.toString('ascii', 36, 40), 'data');
assert.equal(buffer.readUInt16LE(22), 1, 'mono');
assert.equal(buffer.readUInt32LE(24), SAMPLE_RATE);
assert.equal(buffer.readUInt16LE(34), 16, '16-bit');
assert.equal(buffer.readUInt32LE(40), chunks.length * BLOCK_SAMPLES * 2);
assert.equal(buffer.length, 44 + buffer.readUInt32LE(40));
assert.equal(wav.type, 'audio/wav');
console.log('✓ WAV 头与 PCM 长度正确');

// --- 配置变更后不残留旧片段 ------------------------------------------------
const changing = new Segmenter({ segmentMinMs: 1000, segmentMaxMs: 2000 });
changing.push(tone(0.25)[0]);
assert.equal(changing.active, true);
changing.updateConfig({ segmentMinMs: 500, segmentMaxMs: 1000, silenceMs: 200 });
assert.equal(changing.active, false);
assert.equal(changing.blocks.length, 0);
console.log('✓ 修改配置会清空未提交片段');

console.log('\n音频单元测试全部通过。');
