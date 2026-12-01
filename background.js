/**
 * background.js（MV3 Service Worker）
 * ---------------------------------------------------------------------------
 * 职责：
 *  1. 接收 popup 的「开始 / 停止」指令；
 *  2. 创建 offscreen 文档（Service Worker 里没有 DOM / AudioContext，不能直接处理音频）；
 *  3. 把 offscreen 产出的字幕、状态、音量转发给对应标签页的 content script；
 *  4. 维护每个标签页的会话状态，处理标签关闭 / 页面跳转 / 音频进程崩溃。
 *
 * Chrome / Edge 兼容性：
 *  - 两个浏览器都是 Chromium，API 名称相同（chrome.*）；
 *  - 需要 Chromium 116+：offscreen + tabCapture.getMediaStreamId({targetTabId})
 *    才能把「标签页音频流 ID」交给 offscreen 文档消费。
 *
 * 这个文件不会接触网页 DOM，也不保存音频；音频只在 offscreen 内存中短暂存在。
 * ---------------------------------------------------------------------------
 */

import {
  SESSIONS_KEY,
  SETTINGS_KEY,
  getSettings,
  getConfigIssues,
  isConfigured,
  toDisplaySettings,
  toRuntimeConfig
} from './shared/config.js';
import { toUserMessage } from './shared/api.js';

const OFFSCREEN_URL = 'offscreen.html';
const OFFSCREEN_TARGET = 'offscreen';

/** tabId -> session。Service Worker 休眠后从 storage.session 恢复。 */
let sessions = new Map();
let initPromise = null;
let offscreenPort = null;
let verifyTimer = null;
const startingTabs = new Set();

/* --------------------------------------------------------------------------
 * 初始化 / 持久化
 * ------------------------------------------------------------------------ */

async function ensureInitialized() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const stored = await chrome.storage.session.get(SESSIONS_KEY);
      const list = stored?.[SESSIONS_KEY];
      if (Array.isArray(list)) {
        sessions = new Map(
          list
            .filter((item) => Number.isInteger(item?.tabId))
            .map((item) => [item.tabId, item])
        );
      }
      // 浏览器重启 / 扩展重载后 offscreen 一定不存在，旧会话直接清理。
      if (sessions.size > 0 && !(await hasOffscreenDocument())) {
        sessions.clear();
        await persistSessions();
      }
    } catch (error) {
      console.warn('[VideoTranslator] init failed:', error);
    }
  })();
  return initPromise;
}

async function persistSessions() {
  const list = [...sessions.entries()].map(([tabId, session]) => ({
    tabId,
    id: session.id || '',
    active: Boolean(session.active),
    starting: Boolean(session.starting),
    startedAt: session.startedAt || 0,
    title: session.title || '',
    url: session.url || '',
    status: session.status || '',
    lastError: session.lastError || ''
  }));
  try {
    await chrome.storage.session.set({ [SESSIONS_KEY]: list });
  } catch (error) {
    console.warn('[VideoTranslator] persist failed:', error);
  }
}

/* --------------------------------------------------------------------------
 * offscreen 文档管理
 * ------------------------------------------------------------------------ */

async function hasOffscreenDocument() {
  try {
    if (chrome.offscreen?.hasDocument) return await chrome.offscreen.hasDocument();
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT']
    });
    return contexts.length > 0;
  } catch {
    return false;
  }
}

async function pingOffscreen() {
  try {
    const response = await chrome.runtime.sendMessage({
      target: OFFSCREEN_TARGET,
      type: 'PING'
    });
    return response?.ok === true;
  } catch {
    return false;
  }
}

async function ensureOffscreen() {
  if (!(await hasOffscreenDocument())) {
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_URL,
        reasons: ['USER_MEDIA'],
        justification: '在后台文档中处理标签页音频，用于实时语音识别与字幕翻译'
      });
    } catch (error) {
      // 并发创建时可能抛 “Only a single offscreen document may be created”
      if (!(await hasOffscreenDocument())) throw error;
    }
  }

  // createDocument 返回不代表脚本已经执行完，轮询 PING 等它准备好。
  for (let i = 0; i < 30; i += 1) {
    if (await pingOffscreen()) return;
    await sleep(100);
  }
  throw new Error('音频处理页面启动超时，请重试');
}

async function closeOffscreenIfIdle() {
  if (sessions.size > 0) return;
  try {
    if (await hasOffscreenDocument()) await chrome.offscreen.closeDocument();
  } catch {
    // 文档可能已经被浏览器关闭，忽略
  }
}

async function sendToOffscreen(message) {
  if (!(await hasOffscreenDocument())) {
    throw new Error('音频处理页面未运行');
  }
  try {
    return await chrome.runtime.sendMessage({
      target: OFFSCREEN_TARGET,
      ...message
    });
  } catch (error) {
    throw new Error(`无法连接音频处理页面：${String(error?.message || error)}`);
  }
}

/* --------------------------------------------------------------------------
 * 标签页通信
 * ------------------------------------------------------------------------ */

async function sendToTab(tabId, message, { retryInject = false } = {}) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (error) {
    if (!retryInject) return null;
    // 页面在扩展安装前就已打开时，声明式 content script 不会自动注入，需要补一次。
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js']
      });
      return await chrome.tabs.sendMessage(tabId, message);
    } catch {
      return null;
    }
  }
}

async function ensureContentScript(tabId) {
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { type: 'VT_PING' });
    if (pong?.ok) return true;
  } catch {
    // 没有接收方，继续注入
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });
    return true;
  } catch (error) {
    throw new Error(
      `无法在当前页面显示字幕（${String(error?.message || error)}）。` +
        '浏览器设置页、扩展商店等受保护页面不支持注入。'
    );
  }
}

async function notifyFatal(tabId, message) {
  await updateBadge(tabId, '');
  await sendToTab(tabId, {
    type: 'VT_ERROR',
    message,
    fatal: true
  });
  // 弹窗可能开着；它没有会话可查，需要单独通知。
  try {
    await chrome.runtime.sendMessage({ type: 'VT_FATAL', tabId, message });
  } catch {
    // 没有打开的扩展页面
  }
}

async function updateBadge(tabId, text, color = '#2563eb') {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    await chrome.action.setBadgeText({ tabId, text });
    await chrome.action.setTitle({
      tabId,
      title: text ? '视频实时翻译字幕：运行中' : '视频实时翻译字幕'
    });
  } catch {
    // 标签页可能已经关闭
  }
}

/* --------------------------------------------------------------------------
 * 会话生命周期
 * ------------------------------------------------------------------------ */

async function startSession({ tabId, streamId }) {
  if (!Number.isInteger(tabId)) throw new Error('无效的标签页');
  if (startingTabs.has(tabId)) throw new Error('该标签页正在启动，请稍候');
  startingTabs.add(tabId);
  try {
    return await startSessionInner({ tabId, streamId });
  } finally {
    startingTabs.delete(tabId);
  }
}

async function startSessionInner({ tabId, streamId }) {
  await ensureInitialized();

  if (!Number.isInteger(tabId)) throw new Error('无效的标签页');

  const tab = await chrome.tabs.get(tabId);
  if (!/^https?:/i.test(tab.url || '')) {
    throw new Error('只支持普通网页（http/https）。浏览器内部页面无法捕获音频。');
  }

  const settings = await getSettings();
  if (!isConfigured(settings)) {
    const issues = getConfigIssues(settings);
    throw new Error(issues[0] || '请先在设置中填写语音识别与翻译接口');
  }

  // 同一标签页只允许一个会话，先优雅停止旧的。
  if (sessions.has(tabId)) {
    await stopSession(tabId, { hide: false, force: true, silent: true });
  }

  // 在 Service Worker 里获取 streamId。用户点击扩展图标打开 popup 后，
  // 当前标签页会被标记为“已被扩展调用”，此时可以捕获它的音频。
  if (!streamId) {
    streamId = await getTabStreamId(tabId);
  }
  if (!streamId) throw new Error('没有拿到标签页音频流，请重试');

  await ensureOffscreen();

  const sessionId = makeSessionId();
  const session = {
    id: sessionId,
    active: false,
    starting: true,
    startedAt: Date.now(),
    title: tab.title || '',
    url: tab.url || '',
    status: 'starting',
    lastError: ''
  };
  sessions.set(tabId, session);
  await persistSessions();

  try {
    // 把 streamId 交给 offscreen。offscreen 必须在 ID 过期前调用 getUserMedia。
    const response = await sendToOffscreen({
      type: 'START',
      tabId,
      sessionId,
      streamId,
      config: toRuntimeConfig(settings)
    });
    if (!response?.ok) throw new Error(response?.error || '音频采集启动失败');

    // 启动过程中用户可能已经点了“停止”；不要留下一个没有会话的 offscreen。
    if (sessions.get(tabId)?.id !== sessionId) {
      await sendToOffscreen({ type: 'STOP', tabId, sessionId }).catch(() => {});
      throw new Error('启动已取消');
    }

    // 音频启动后再注入字幕层，避免拖慢 streamId 的消费。
    await ensureContentScript(tabId);
    await sendToTab(tabId, {
      type: 'VT_SHOW',
      settings: toDisplaySettings(settings)
    });
    await updateBadge(tabId, 'ON');
    return { ok: true, session: publicSession(tabId) };
  } catch (error) {
    sessions.delete(tabId);
    await persistSessions();
    await updateBadge(tabId, '');
    try {
      await sendToOffscreen({ type: 'STOP', tabId, sessionId });
    } catch {
      // ignore
    }
    await closeOffscreenIfIdle();
    throw error;
  }
}

async function stopSession(tabId, { hide = true, force = false, silent = false } = {}) {
  await ensureInitialized();
  if (!Number.isInteger(tabId)) return { ok: false, error: '无效的标签页' };

  const session = sessions.get(tabId);
  const sessionId = session?.id || null;
  const existed = sessions.delete(tabId);
  if (existed) await persistSessions();

  if (existed || force) {
    try {
      await sendToOffscreen({ type: 'STOP', tabId, sessionId });
    } catch {
      // offscreen 可能已经不在了
    }
  }

  await updateBadge(tabId, '');
  if (hide) await sendToTab(tabId, { type: 'VT_HIDE' });
  if (!silent) console.info('[VideoTranslator] stopped tab', tabId);
  await closeOffscreenIfIdle();
  return { ok: true, wasActive: existed };
}

function publicSession(tabId) {
  const session = sessions.get(tabId);
  if (!session) return null;
  return {
    active: Boolean(session.active),
    starting: Boolean(session.starting),
    startedAt: session.startedAt || 0,
    title: session.title || '',
    url: session.url || '',
    status: session.status || '',
    lastError: session.lastError || ''
  };
}

async function getTabState(tabId) {
  await ensureInitialized();
  let session = sessions.get(tabId);

  // 会话还标着运行中，但 offscreen 已经没了：说明音频进程崩溃 / 被浏览器回收。
  if (session && !(await hasOffscreenDocument())) {
    sessions.delete(tabId);
    session = null;
    await persistSessions();
    await notifyFatal(
      tabId,
      '音频处理进程已停止（浏览器可能回收了后台页面），请重新开始翻译。'
    );
  }

  const settings = await getSettings();
  return {
    ok: true,
    active: Boolean(session?.active),
    starting: Boolean(session?.starting),
    session: session ? publicSession(tabId) : null,
    configured: isConfigured(settings),
    issues: getConfigIssues(settings),
    settings: toDisplaySettings(settings)
  };
}

/* --------------------------------------------------------------------------
 * offscreen -> background 的消息
 * ------------------------------------------------------------------------ */

async function handleOffscreenMessage(message) {
  if (!message || typeof message.type !== 'string') return;
  const tabId = message.tabId;
  const session = Number.isInteger(tabId) ? sessions.get(tabId) : null;

  // 快速停止 / 重新开始会产生旧会话的延迟消息，用 sessionId 过滤掉。
  if (message.sessionId && session?.id && message.sessionId !== session.id) return;

  switch (message.type) {
    case 'STARTED': {
      if (!Number.isInteger(tabId)) return;
      const current = sessions.get(tabId) || {
        startedAt: Date.now(),
        title: '',
        url: '',
        lastError: ''
      };
      current.active = true;
      current.starting = false;
      current.status = 'listening';
      sessions.set(tabId, current);
      await persistSessions();
      break;
    }

    case 'STATUS': {
      if (!session) return;
      session.status = message.status || 'listening';
      await persistSessions();
      await sendToTab(
        tabId,
        {
          type: 'VT_STATUS',
          status: session.status,
          message: message.message || ''
        },
        { retryInject: true }
      );
      break;
    }

    case 'LEVEL': {
      if (!session) return;
      await sendToTab(tabId, {
        type: 'VT_LEVEL',
        level: Number(message.level) || 0
      });
      break;
    }

    case 'SUBTITLE': {
      if (!session) return;
      // 新的成功字幕说明接口已恢复，清掉上一次错误状态。
      if (session.lastError) {
        session.lastError = '';
        await persistSessions();
        await updateBadge(tabId, 'ON');
      }
      await sendToTab(
        tabId,
        {
          type: 'VT_SUBTITLE',
          original: String(message.original || ''),
          translated: String(message.translated || ''),
          at: Number(message.at) || Date.now()
        },
        { retryInject: true }
      );
      break;
    }

    case 'ERROR': {
      if (!session) return;
      session.lastError = String(message.message || '未知错误');
      await persistSessions();
      await updateBadge(tabId, '!', '#dc2626');
      await sendToTab(
        tabId,
        {
          type: 'VT_ERROR',
          message: session.lastError,
          fatal: Boolean(message.fatal)
        },
        { retryInject: true }
      );
      break;
    }

    case 'FATAL': {
      if (!Number.isInteger(tabId)) return;
      const messageText = String(message.message || '音频处理意外停止');
      sessions.delete(tabId);
      await persistSessions();
      await notifyFatal(tabId, messageText);
      break;
    }

    case 'STOPPED': {
      if (!Number.isInteger(tabId)) return;
      sessions.delete(tabId);
      await persistSessions();
      await updateBadge(tabId, '');
      await sendToTab(tabId, { type: 'VT_HIDE' });
      await closeOffscreenIfIdle();
      break;
    }

    default:
      break;
  }
}

function scheduleOffscreenVerification() {
  clearTimeout(verifyTimer);
  verifyTimer = setTimeout(async () => {
    // Service Worker 重启时端口也会断开，但 offscreen 可能还活着。
    // 因此延迟检查，而不是一断线就清空所有会话。
    if (await hasOffscreenDocument()) return;
    if (sessions.size === 0) return;

    const affected = [...sessions.keys()];
    sessions.clear();
    await persistSessions();
    for (const tabId of affected) {
      await notifyFatal(
        tabId,
        '音频处理进程已停止（浏览器可能回收了后台页面），请重新开始翻译。'
      );
    }
  }, 1500);
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'vt-offscreen') return;
  offscreenPort = port;

  port.onMessage.addListener((message) => {
    // Service Worker 可能刚刚被唤醒，先恢复 storage.session 里的会话。
    void (async () => {
      await ensureInitialized();
      await handleOffscreenMessage(message);
    })();
  });
  void ensureInitialized();

  port.onDisconnect.addListener(() => {
    if (offscreenPort === port) offscreenPort = null;
    scheduleOffscreenVerification();
  });
});

/* --------------------------------------------------------------------------
 * popup / content -> background 的消息
 * ------------------------------------------------------------------------ */

async function handleMessage(message, sender) {
  await ensureInitialized();
  const senderTabId = sender?.tab?.id;
  const tabId = Number.isInteger(message?.tabId) ? message.tabId : senderTabId;

  switch (message?.type) {
    case 'VT_START':
      return startSession({ tabId, streamId: message.streamId });

    case 'VT_STOP':
      return stopSession(tabId, { hide: true, force: true });

    case 'VT_GET_STATE':
      return getTabState(tabId);

    case 'VT_PING':
      return { ok: true };

    case 'VT_OPEN_OPTIONS':
      await chrome.runtime.openOptionsPage();
      return { ok: true };

    default:
      return { ok: false, error: '未知消息' };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // 发给 offscreen 的消息由 offscreen 自己处理，这里不要抢答。
  if (message?.target === 'offscreen') return false;

  handleMessage(message, sender)
    .then((result) => sendResponse(result))
    .catch((error) => {
      sendResponse({ ok: false, error: toUserMessage(error) });
    });
  return true; // 异步 sendResponse
});

/* --------------------------------------------------------------------------
 * 浏览器生命周期
 * ------------------------------------------------------------------------ */

chrome.tabs.onRemoved.addListener((tabId) => {
  void stopSession(tabId, { hide: false, force: true, silent: true });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== 'loading') return;
  const session = sessions.get(tabId);
  if (!session) return;
  // 用户刚点开始、页面恰好还在 loading 时不要误杀。
  if (Date.now() - (session.startedAt || 0) < 3000) return;
  void stopSession(tabId, { hide: false, force: true, silent: true });
});

// 设置页保存后，把新的翻译语言 / 提示词同步给正在运行的 offscreen 会话，
// 同时把「不含密钥」的显示设置广播给内容脚本。
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[SETTINGS_KEY]) return;
  void (async () => {
    await ensureInitialized();
    if (sessions.size === 0) return;
    const settings = await getSettings();
    const runtimeConfig = toRuntimeConfig(settings);
    const displaySettings = toDisplaySettings(settings);
    for (const tabId of sessions.keys()) {
      try {
        const session = sessions.get(tabId);
        await sendToOffscreen({
          type: 'UPDATE_CONFIG',
          tabId,
          sessionId: session?.id,
          config: runtimeConfig
        });
      } catch {
        // offscreen 重启 / 停止时忽略
      }
      await sendToTab(tabId, {
        type: 'VT_SETTINGS',
        settings: displaySettings
      });
    }
  })();
});

chrome.runtime.onStartup.addListener(() => {
  sessions.clear();
  void persistSessions();
});

chrome.runtime.onInstalled.addListener((details) => {
  void (async () => {
    if (details.reason === 'install') {
      // 首次安装打开设置页，引导填写 API。
      try {
        await chrome.runtime.openOptionsPage();
      } catch {
        // ignore
      }
    }
  })();
});

/**
 * 用回调包装 tabCapture.getMediaStreamId。
 * 部分 Chromium 版本的该 API 只保证回调写法，不保证返回 Promise。
 */
function getTabStreamId(tabId) {
  return new Promise((resolve, reject) => {
    try {
      chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message));
        else resolve(streamId);
      });
    } catch (error) {
      reject(error);
    }
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeSessionId() {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }
}
