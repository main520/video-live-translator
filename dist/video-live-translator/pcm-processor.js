/**
 * pcm-processor.js
 * ---------------------------------------------------------------------------
 * 运行在 AudioWorkletGlobalScope 里的音频处理器。
 *
 * 普通页面脚本不能直接读取 AudioContext 的原始采样，AudioWorklet 可以。
 * 这里把多声道混成单声道，每 chunkMs（默认 100ms）向主线程发送一块 Float32 PCM。
 *
 * 为什么不在主线程用 ScriptProcessorNode？
 *  - ScriptProcessorNode 已废弃，且在部分页面/设备上会有明显卡顿；
 *  - AudioWorklet 运行在独立音频线程，时序更稳定。
 * ---------------------------------------------------------------------------
 */

class PcmProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const chunkMs = Number(options?.processorOptions?.chunkMs) || 100;
    // sampleRate 是 AudioWorkletGlobalScope 的全局变量
    this._chunkSize = Math.max(128, Math.round((sampleRate * chunkMs) / 1000));
    this._buffer = new Float32Array(this._chunkSize);
    this._offset = 0;
  }

  process(inputs, outputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    const left = input[0];
    const right = input[1];
    if (!left) return true;

    for (let i = 0; i < left.length; i += 1) {
      // 立体声取平均；单声道直接使用左声道
      const sample = right ? (left[i] + right[i]) * 0.5 : left[i];
      this._buffer[this._offset] = sample;
      this._offset += 1;

      if (this._offset >= this._chunkSize) {
        const chunk = this._buffer;
        this._buffer = new Float32Array(this._chunkSize);
        this._offset = 0;
        // 转移 ArrayBuffer 所有权，避免复制
        this.port.postMessage(chunk, [chunk.buffer]);
      }
    }

    // 输出静音。主线程仍会把这个节点接到 0 增益，保证音频图持续运行。
    const output = outputs[0]?.[0];
    if (output) output.fill(0);
    return true;
  }
}

registerProcessor('vt-pcm-processor', PcmProcessor);
