/**
 * shared/audio.js
 * ---------------------------------------------------------------------------
 * 纯函数音频工具 + 音量断句状态机（不依赖 DOM / chrome API）。
 *
 * 拆出来的好处：
 *  - offscreen.js 只负责“接线”（AudioWorklet -> Segmenter -> API）；
 *  - 断句、RMS、WAV 编码可以用 Node 单独测试（见 tools/test-audio.mjs）；
 *  - 学习时可以单独阅读这一部分，不被浏览器 API 干扰。
 * ---------------------------------------------------------------------------
 */

export const BLOCK_MS = 100;
const PRE_ROLL_BLOCKS = 4; // 400ms 预卷，避免第一个字被切掉

/** 计算一块 PCM 的均方根音量（0~1）。 */
export function computeRms(data) {
  if (!data || data.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) sum += data[i] * data[i];
  return Math.sqrt(sum / data.length);
}

/** 把 RMS 转成 dBFS。静音下限设为 -140dB，避免 log(0)。 */
export function rmsToDb(rms) {
  return 20 * Math.log10(Math.max(rms, 1e-7));
}

/** 把 dB 映射到 0~1，用于字幕上的音量条。 */
export function levelFromDb(db) {
  return Math.min(1, Math.max(0, (db + 60) / 60));
}

/**
 * 音量断句状态机。
 *
 * 输入：每 100ms 一块 Float32 PCM。
 * 输出事件：
 *   { type: 'idle' }                   仍在等待说话
 *   { type: 'voice' }                  刚检测到说话，开始收集
 *   { type: 'active' }                 正在收集
 *   { type: 'segment', chunks }        一段有效语音，可以送去 ASR
 *   { type: 'skip', reason }           这一段几乎全是静音/噪声，不上传
 */
export class Segmenter {
  constructor(config = {}) {
    this.updateConfig(config);
    this.reset();
  }

  updateConfig(config = {}) {
    const minMs = Number(config.segmentMinMs) || 2500;
    const maxMs = Number(config.segmentMaxMs) || 7000;
    const silenceMs = Number(config.silenceMs) || 450;
    const thresholdDb = Number.isFinite(Number(config.vadThresholdDb))
      ? Number(config.vadThresholdDb)
      : -45;
    const minSpeechRatio = Number.isFinite(Number(config.minSpeechRatio))
      ? Number(config.minSpeechRatio)
      : 0.05;
    const minBlocks = Math.max(2, Math.round(minMs / BLOCK_MS));
    const maxBlocks = Math.max(minBlocks + 2, Math.round(maxMs / BLOCK_MS));
    const silenceNeeded = Math.max(2, Math.round(silenceMs / BLOCK_MS));

    const timingChanged =
      minBlocks !== this.minBlocks ||
      maxBlocks !== this.maxBlocks ||
      silenceNeeded !== this.silenceNeeded ||
      thresholdDb !== this.thresholdDb ||
      minSpeechRatio !== this.minSpeechRatio;

    this.thresholdDb = thresholdDb;
    this.minSpeechRatio = minSpeechRatio;
    this.minBlocks = minBlocks;
    this.maxBlocks = maxBlocks;
    this.silenceNeeded = silenceNeeded;

    // 只有断句参数真的改变时才丢弃未提交片段；
    // 仅切换翻译语言时不应打断正在收集的音频。
    if (timingChanged && this.blocks?.length) this.reset();
  }

  reset() {
    this.active = false;
    this.preRoll = [];
    this.blocks = [];
    this.voicedBlocks = 0;
    this.silenceBlocks = 0;
  }

  /**
   * @param {Float32Array} data 一块 100ms 单声道 PCM
   * @returns {{type: string, db: number, level: number, voiced: boolean, chunks?: Float32Array[], reason?: string, ratio?: number}}
   */
  push(data) {
    const rms = computeRms(data);
    const db = rmsToDb(rms);
    const voiced = db >= this.thresholdDb;
    const level = levelFromDb(db);
    const base = { db, level, voiced };

    if (!this.active) {
      this.preRoll.push({ data, voiced });
      if (this.preRoll.length > PRE_ROLL_BLOCKS) this.preRoll.shift();

      if (!voiced) return { ...base, type: 'idle' };

      this.active = true;
      this.blocks = this.preRoll.slice();
      this.preRoll = [];
      this.voicedBlocks = this.blocks.filter((block) => block.voiced).length;
      this.silenceBlocks = 0;
      return { ...base, type: 'voice' };
    }

    this.blocks.push({ data, voiced });
    if (voiced) {
      this.voicedBlocks += 1;
      this.silenceBlocks = 0;
    } else {
      this.silenceBlocks += 1;
    }

    const shouldCut =
      this.blocks.length >= this.maxBlocks ||
      (this.blocks.length >= this.minBlocks &&
        this.silenceBlocks >= this.silenceNeeded);

    if (!shouldCut) return { ...base, type: 'active' };

    const chunks = this.blocks.map((block) => block.data);
    const ratio = this.voicedBlocks / this.blocks.length;
    const speechEnough = ratio >= this.minSpeechRatio;

    // 重置状态；触发切分的这一块已经包含在本段里。
    this.active = false;
    this.blocks = [];
    this.preRoll = [];
    this.voicedBlocks = 0;
    this.silenceBlocks = 0;

    return speechEnough
      ? { ...base, type: 'segment', chunks, ratio }
      : { ...base, type: 'skip', reason: 'low-speech-ratio', ratio };
  }
}

/**
 * 把若干 Float32 PCM 块编码成 16-bit 单声道 WAV。
 * WAV 兼容性最好：OpenAI / Groq / SiliconFlow / 自建 Whisper 都支持。
 */
export function encodeWav(chunks, sampleRate) {
  const totalSamples = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const bytesPerSample = 2;
  const dataSize = totalSamples * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true); // byte rate
  view.setUint16(32, bytesPerSample, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 1) {
      const sample = Math.max(-1, Math.min(1, chunk[i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

function writeAscii(view, offset, text) {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}
