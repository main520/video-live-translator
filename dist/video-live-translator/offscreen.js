/**
 * offscreen.js
 * ---------------------------------------------------------------------------
 * 运行在扩展的 offscreen 文档里（有 DOM / Web Audio，但没有界面）。
 *
 * 音频链路：
 *   tabCapture 音频流
 *     ├─> AudioContext.destination        （把声音放回扬声器，否则标签页会静音）
 *     └─> AudioWorklet（PCM 采集，100ms 一块）
 *           └─> VAD 断句 -> WAV 编码 -> ASR API -> LLM 翻译 -> 字幕
 *
 * 为什么要 VAD 断句？
 *   OpenAI Whisper 这类接口需要「完整音频文件」，不能直接把无限长的直播流塞进去。
 *   这里用音量检测把连续说话切成 2.5~7 秒的片段，并在静音处下刀，减少把词切断。
 *
 * 安全：音频只在内存里存在几秒；API Key 只在扩展内部使用，不进入网页。
 * ---------------------------------------------------------------------------
 */

import { transcribeAudio, translateText, toUserMessage } from './shared/api.js';
import { BLOCK_MS, Segmenter, encodeWav } from './shared/audio.js';

const OFFSCREEN_TARGET = 'offscreen';
const MAX_PENDING_SEGMENTS = 3;

/** tabId -> session */
const sessions = new Map();
const startingTabs = new Set();

/* --------------------------------------------------------------------------
 * 与 Service Worker 的长连接
 * ------------------------------------------------------------------------ */

let port = null;

function connectPort() {
  try {
    port = chrome.runtime.connect({ name: 'vt-offscreen' });
    port.onDisconnect.addListener(() => {
      port = null;
      // Service Worker 可能被浏览器回收后重启，稍后重连即可。
      setTimeout(connectPort, 800);
    });
    post({ type: 'READY' });
  } catch {
    port = null;
    setTimeout(connectPort, 1200);
  }
}

function post(message) {
  if (!port) return;
  try {
    port.postMessage(message);
  } catch {
    // 端口断开时忽略，重连后新消息会继续发送
  }
}

connectPort();

/* --------------------------------------------------------------------------
 * 消息入口
 * ------------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== OFFSCREEN_TARGET) return false;

  handleMessage(message)
    .then((result) => sendResponse(result))
    .catch((error) => {
      sendResponse({ ok: false, error: toUserMessage(error) });
    });
  return true;
});

async function handleMessage(message) {
  switch (message.type) {
    case 'PING':
      return { ok: true, sessions: [...sessions.keys()] };
    case 'START':
      return startSession(message);
    case 'STOP':
      await stopSession(message.tabId, {
        notify: true,
        sessionId: message.sessionId
      });
      return { ok: true };
    case 'UPDATE_CONFIG': {
      const session = sessions.get(message.tabId);
      if (session && message.config && (!message.sessionId || message.sessionId === session.sessionId)) {
        session.config = message.config;
        session.segmenter.updateConfig(message.config.capture);
      }
      return { ok: true };
    }
    default:
      return { ok: false, error: '未知消息' };
  }
}

/* --------------------------------------------------------------------------
 * 启动一个标签页的音频处理
 * ------------------------------------------------------------------------ */

async function startSession({ tabId, streamId, config, sessionId }) {
  if (!Number.isInteger(tabId)) throw new Error('无效的标签页');
  if (!streamId) throw new Error('缺少音频流 ID');
  if (startingTabs.has(tabId)) throw new Error('该标签页正在启动，请稍候');
  startingTabs.add(tabId);

  let stream = null;
  let audioContext = null;

  try {
    if (sessions.has(tabId)) await stopSession(tabId, { notify: false });

    // 关键：offscreen 里用 streamId 消费 tabCapture 产生的音频流。
    // constraints 必须使用 chromeMediaSource: 'tab'，这是扩展专用写法。
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      },
      video: false
    });

    // 16kHz 单声道足够语音识别，能显著减小 WAV 体积。
    // 若浏览器没有采纳 16k，WAV 头会使用实际 sampleRate，仍然能正常识别。
    try {
      audioContext = new AudioContext({
        sampleRate: 16000,
        latencyHint: 'interactive'
      });
    } catch {
      // 极少数设备不支持指定 16k，退回设备默认采样率；WAV 头会写实际值。
      audioContext = new AudioContext({ latencyHint: 'interactive' });
    }

    await audioContext.audioWorklet.addModule(
      chrome.runtime.getURL('pcm-processor.js')
    );

    const source = audioContext.createMediaStreamSource(stream);
    const worklet = new AudioWorkletNode(audioContext, 'vt-pcm-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { chunkMs: BLOCK_MS }
    });

    // AudioWorklet 只有连到 destination 才会被音频图持续拉动。
    // 用一个 0 增益节点，避免把 PCM 再播放一遍。
    const silentGain = audioContext.createGain();
    silentGain.gain.value = 0;
    source.connect(worklet);
    worklet.connect(silentGain);
    silentGain.connect(audioContext.destination);

    // tabCapture 会接管标签页声音，必须手动接回扬声器，否则用户听不到视频。
    source.connect(audioContext.destination);

    await audioContext.resume();
    if (audioContext.state === 'suspended') {
      // 某些自动播放策略下需要再尝试一次；仍然失败就明确报错。
      await audioContext.resume().catch(() => {});
    }
    if (audioContext.state !== 'running') {
      throw new Error('浏览器暂停了音频处理，请重新点击开始');
    }

    const session = {
      tabId,
      sessionId: sessionId || '',
      stream,
      audioContext,
      source,
      worklet,
      silentGain,
      config,
      sampleRate: audioContext.sampleRate,
      stopRequested: false,
      closing: false,

      segmenter: new Segmenter(config.capture),

      queue: [],
      processing: false,
      controllers: new Set(),

      blockIndex: 0,
      lastVoiceAt: Date.now(),
      lastStatusKey: '',
      lastErrorAt: 0,
      lastErrorMessage: '',
      lastTranscriptKey: '',
      lastTranscriptAt: 0,

      watchdog: null
    };
    sessions.set(tabId, session);

    worklet.port.onmessage = (event) => {
      if (session.stopRequested) return;
      const data = event.data;
      if (data instanceof Float32Array) onAudioBlock(session, data);
    };
    worklet.port.start();

    worklet.onprocessorerror = () => {
      void failSession(session, '音频处理器发生错误，请重新开始翻译');
    };

    audioContext.onstatechange = () => {
      if (
        !session.closing &&
        !session.stopRequested &&
        audioContext.state === 'closed'
      ) {
        void failSession(session, '音频上下文已关闭，请重新开始翻译');
      }
    };

    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        if (!session.stopRequested) {
          void failSession(session, '标签页音频已停止（视频可能被关闭或静音）');
        }
      });
    }

    // 长时间没有声音时提示一次，避免用户以为插件没工作。
    session.watchdog = setInterval(() => {
      if (session.stopRequested) return;
      if (Date.now() - session.lastVoiceAt > 20000) {
        postStatus(
          session,
          'listening',
          '还没有检测到语音，请确认视频正在播放且标签页没有静音'
        );
        session.lastVoiceAt = Date.now();
      }
    }, 5000);

    post({ type: 'STARTED', tabId, sessionId: session.sessionId });
    postStatus(session, 'listening', '正在聆听，请播放视频');
    return { ok: true };
  } catch (error) {
    // 启动到一半失败时把资源全部释放，避免麦克风 / 音频图标一直亮着。
    try {
      stream?.getTracks().forEach((track) => track.stop());
    } catch {
      // ignore
    }
    try {
      await audioContext?.close();
    } catch {
      // ignore
    }
    sessions.delete(tabId);
    throw new Error(toUserMessage(error));
  } finally {
    startingTabs.delete(tabId);
  }
}

/* --------------------------------------------------------------------------
 * 音量检测 + 断句
 * ------------------------------------------------------------------------ */

function onAudioBlock(session, data) {
  session.blockIndex += 1;
  const event = session.segmenter.push(data);

  if (session.blockIndex % 2 === 0) {
    post({
      type: 'LEVEL',
      tabId: session.tabId,
      sessionId: session.sessionId,
      level: event.level
    });
  }

  if (event.voiced) session.lastVoiceAt = Date.now();
  if (event.type === 'voice') {
    postStatus(session, 'voice', '检测到语音，正在断句…');
  }

  if (event.type === 'segment') {
    let wav;
    try {
      wav = encodeWav(event.chunks, session.sampleRate);
    } catch {
      return;
    }
    if (wav.size < 4096) return;

    if (session.queue.length >= MAX_PENDING_SEGMENTS) {
      session.queue.shift();
      postError(session, '处理速度跟不上，已跳过一段较早的音频');
    }
    session.queue.push({ blob: wav });
    void pumpQueue(session);
  }
}

/* --------------------------------------------------------------------------
 * 识别 + 翻译队列
 * ------------------------------------------------------------------------ */

async function pumpQueue(session) {
  if (session.processing || session.stopRequested) return;
  session.processing = true;

  try {
    while (session.queue.length > 0 && !session.stopRequested) {
      const job = session.queue.shift();
      await processSegment(session, job);
    }
  } finally {
    session.processing = false;
  }
}

async function processSegment(session, job) {
  if (session.stopRequested) return;

  postStatus(session, 'transcribing', '正在识别语音…');
  const controller = new AbortController();
  session.controllers.add(controller);

  let original = '';
  try {
    original = await transcribeAudio(
      { asr: session.config.asr },
      job.blob,
      controller.signal
    );
  } catch (error) {
    if (!session.stopRequested) {
      postError(session, `语音识别失败：${toUserMessage(error)}`);
      postStatus(session, 'listening', '继续聆听中…');
    }
    return;
  } finally {
    session.controllers.delete(controller);
  }

  if (session.stopRequested || !original) {
    if (!session.stopRequested) postStatus(session, 'listening', '');
    return;
  }

  // 相邻片段偶尔会返回完全相同的句子（音乐、掌声），短时间内去重。
  const key = original.replace(/\s+/g, '').toLowerCase();
  if (key === session.lastTranscriptKey && Date.now() - session.lastTranscriptAt < 2500) {
    postStatus(session, 'listening', '');
    return;
  }
  session.lastTranscriptKey = key;
  session.lastTranscriptAt = Date.now();

  let translated = '';
  if (session.config.llm.enabled) {
    postStatus(session, 'translating', '正在翻译…');
    const translateController = new AbortController();
    session.controllers.add(translateController);
    try {
      translated = await translateText(
        { llm: session.config.llm },
        original,
        translateController.signal
      );
    } catch (error) {
      if (!session.stopRequested) {
        postError(session, `翻译失败：${toUserMessage(error)}`);
      }
    } finally {
      session.controllers.delete(translateController);
    }
  }

  if (session.stopRequested) return;

  post({
    type: 'SUBTITLE',
    tabId: session.tabId,
    sessionId: session.sessionId,
    original,
    translated,
    at: Date.now()
  });
  postStatus(session, 'listening', '');
}

/* --------------------------------------------------------------------------
 * 停止 / 异常
 * ------------------------------------------------------------------------ */

async function stopSession(tabId, { notify = true, sessionId = null } = {}) {
  const session = sessions.get(tabId);
  if (!session) return;
  if (sessionId && session.sessionId !== sessionId) return;

  session.stopRequested = true;
  clearInterval(session.watchdog);

  for (const controller of session.controllers) {
    try {
      controller.abort();
    } catch {
      // ignore
    }
  }
  session.controllers.clear();

  session.closing = true;
  try {
    session.worklet.port.onmessage = null;
    session.worklet.disconnect();
  } catch {
    // ignore
  }
  try {
    session.source.disconnect();
  } catch {
    // ignore
  }
  try {
    session.silentGain.disconnect();
  } catch {
    // ignore
  }
  try {
    session.stream.getTracks().forEach((track) => track.stop());
  } catch {
    // ignore
  }
  try {
    await session.audioContext.close();
  } catch {
    // ignore
  }

  sessions.delete(tabId);
  if (notify) post({ type: 'STOPPED', tabId, sessionId: session.sessionId });
}

async function failSession(session, message) {
  if (session.stopRequested) return;
  post({
    type: 'FATAL',
    tabId: session.tabId,
    sessionId: session.sessionId,
    message
  });
  await stopSession(session.tabId, { notify: false });
}

/* --------------------------------------------------------------------------
 * 状态 / 错误 / 工具
 * ------------------------------------------------------------------------ */

function postStatus(session, status, message) {
  const key = `${status}|${message}`;
  if (key === session.lastStatusKey) return;
  session.lastStatusKey = key;
  post({
    type: 'STATUS',
    tabId: session.tabId,
    sessionId: session.sessionId,
    status,
    message
  });
}

function postError(session, message) {
  const now = Date.now();
  // 同一个错误 5 秒内只提示一次，避免每个片段都弹一遍。
  if (message === session.lastErrorMessage && now - session.lastErrorAt < 5000) {
    return;
  }
  session.lastErrorMessage = message;
  session.lastErrorAt = now;
  post({
    type: 'ERROR',
    tabId: session.tabId,
    sessionId: session.sessionId,
    message,
    fatal: false
  });
}
