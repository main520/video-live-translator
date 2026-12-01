/**
 * popup.js
 * ---------------------------------------------------------------------------
 * 点击扩展图标后弹出的控制面板。
 *
 * 开始流程（重要）：
 *   1. popup 只负责把 tabId 发给 background；
 *   2. background 在扩展被用户点击后调用 chrome.tabCapture.getMediaStreamId，
 *      拿到当前标签页的音频流 ID；
 *   3. background 把 streamId 转给 offscreen，offscreen 用 getUserMedia 开始采集。
 *
 * streamId 由 background 在扩展被调用后获取，popup 关闭不会中断启动流程。
 * ---------------------------------------------------------------------------
 */

import {
  TARGET_LANGUAGES,
  getConfigIssues,
  getSettings,
  patchSettings
} from './shared/config.js';

const $ = (id) => document.getElementById(id);

const tabLabel = $('tabLabel');
const settingsBtn = $('settingsBtn');
const setupWarning = $('setupWarning');
const setupMessage = $('setupMessage');
const setupBtn = $('setupBtn');
const statusDot = $('statusDot');
const statusText = $('statusText');
const statusSub = $('statusSub');
const toggleBtn = $('toggleBtn');
const errorBox = $('errorBox');
const targetLanguage = $('targetLanguage');
const showOriginal = $('showOriginal');
const fontSize = $('fontSize');
const fontSizeValue = $('fontSizeValue');
const openOptions = $('openOptions');
const versionLabel = $('versionLabel');

let tab = null;
let state = null;
let settings = null;
let busy = false;
let busyLabel = '';
let elapsedTimer = null;
let pollTimer = null;
let renderingForm = false;
let lastError = '';

const STATUS_LABELS = {
  starting: '正在连接音频…',
  listening: '正在聆听',
  voice: '检测到语音',
  transcribing: '正在识别…',
  translating: '正在翻译…',
  error: '运行中（有错误）'
};

/* --------------------------------------------------------------------------
 * 初始化
 * ------------------------------------------------------------------------ */

async function init() {
  versionLabel.textContent = `v${chrome.runtime.getManifest().version}`;

  for (const language of TARGET_LANGUAGES) {
    const option = document.createElement('option');
    option.value = language;
    option.textContent = language;
    targetLanguage.appendChild(option);
  }

  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  tab = tabs?.[0] || null;

  if (tab?.title) {
    tabLabel.textContent = tab.title;
    tabLabel.title = tab.title;
  } else if (tab?.url) {
    tabLabel.textContent = tab.url;
  }

  await reloadSettings();
  await refresh();
  startElapsedTimer();

  // 弹窗保持打开时，每隔 2 秒同步一次后台状态（例如 API 报错、识别进度）。
  pollTimer = setInterval(() => {
    if (busy) return;
    const active = document.activeElement;
    if (active && ['SELECT', 'INPUT', 'TEXTAREA'].includes(active.tagName)) return;
    void refresh();
  }, 2000);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.vt_settings_v1) return;
    void (async () => {
      await reloadSettings();
      await refresh();
    })();
  });
}

async function reloadSettings() {
  try {
    settings = await getSettings();
  } catch {
    settings = null;
  }
}

async function refresh() {
  if (!tab?.id) {
    renderUnsupported('无法读取当前标签页');
    return;
  }
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'VT_GET_STATE',
      tabId: tab.id
    });
    if (!response?.ok) throw new Error(response?.error || '无法获取状态');
    state = response;
    render();
  } catch (error) {
    state = null;
    showError(String(error?.message || error));
    render();
  }
}

/* --------------------------------------------------------------------------
 * 渲染
 * ------------------------------------------------------------------------ */

function render() {
  const supported = Boolean(tab?.url && /^https?:/i.test(tab.url));
  const active = Boolean(state?.active);
  const starting = Boolean(state?.starting);

  if (!supported) {
    renderUnsupported('浏览器内部页面不支持音频捕获');
    return;
  }

  document.body.dataset.running = active || starting ? 'true' : 'false';

  const issues = settings ? getConfigIssues(settings) : ['配置读取失败'];
  const configured = issues.length === 0;

  if (busy) {
    statusDot.dataset.state = 'starting';
    statusText.textContent = busyLabel;
    statusSub.textContent = '请稍候，不要关闭弹窗';
    setToggle('处理中…', true, true);
    setupWarning.hidden = true;
    errorBox.hidden = !lastError;
    return;
  }

  if (active) {
    const status = state?.session?.status || 'listening';
    statusDot.dataset.state = state?.session?.lastError ? 'error' : 'active';
    statusText.textContent = STATUS_LABELS[status] || '正在运行';
    statusSub.textContent = buildActiveSubtitle();
    setToggle('停止翻译', false, false);
    setupWarning.hidden = true;
    // 只显示后台会话里的错误。接口恢复后 background 会清掉 lastError，
    // 这里同步隐藏错误框，而不是一直保留本地字符串。
    if (state?.session?.lastError) {
      showError(state.session.lastError);
    } else {
      hideError();
    }
    startElapsedTimer();
  } else if (starting) {
    statusDot.dataset.state = 'starting';
    statusText.textContent = '正在启动…';
    statusSub.textContent = '正在准备音频处理';
    setToggle('正在启动…', true, true);
    setupWarning.hidden = true;
    hideError();
    stopElapsedTimer();
  } else {
    stopElapsedTimer();
    if (!configured) {
      statusDot.dataset.state = 'idle';
      statusText.textContent = '需要完成设置';
      statusSub.textContent = issues[0] || '请先填写接口信息';
      setToggle('请先完成设置', true, false);
      setupWarning.hidden = false;
      setupMessage.textContent = issues.slice(0, 2).join('；');
    } else {
      statusDot.dataset.state = 'idle';
      statusText.textContent = '准备就绪';
      statusSub.textContent = '捕获当前标签页声音，生成双语字幕';
      setToggle('开始翻译', false, false);
      setupWarning.hidden = true;
    }
    errorBox.hidden = !lastError;
  }

  renderQuickSettings();
}

function renderUnsupported(reason) {
  document.body.dataset.running = 'false';
  statusDot.dataset.state = 'idle';
  statusText.textContent = '当前页面不可用';
  statusSub.textContent = reason || '请打开一个视频网页后再试';
  setToggle('当前页面不可用', true, false);
  setupWarning.hidden = true;
  stopElapsedTimer();
}

function buildActiveSubtitle() {
  const startedAt = Number(state?.session?.startedAt || 0);
  const elapsed = startedAt ? formatElapsed(Date.now() - startedAt) : '';
  const target = settings?.llm?.enabled
    ? `翻译为 ${settings.llm.targetLanguage}`
    : '仅显示识别文本';
  return elapsed ? `已运行 ${elapsed} · ${target}` : target;
}

function renderQuickSettings() {
  if (!settings) return;
  renderingForm = true;

  const target = settings.llm.targetLanguage || '简体中文';
  if (![...targetLanguage.options].some((option) => option.value === target)) {
    const option = document.createElement('option');
    option.value = target;
    option.textContent = target;
    targetLanguage.appendChild(option);
  }
  targetLanguage.value = target;

  showOriginal.checked = Boolean(settings.overlay.showOriginal);
  const size = Number(settings.overlay.fontSize) || 30;
  const clamped = Math.min(60, Math.max(16, size));
  fontSize.value = String(clamped);
  fontSizeValue.textContent = String(clamped);

  renderingForm = false;
}

function setToggle(label, disabled, spinner) {
  toggleBtn.textContent = label;
  toggleBtn.disabled = Boolean(disabled);
  toggleBtn.dataset.spinner = spinner ? 'true' : 'false';
}

function showError(message) {
  lastError = String(message || '');
  if (!lastError) {
    hideError();
    return;
  }
  errorBox.hidden = false;
  errorBox.textContent = lastError;
}

function hideError() {
  lastError = '';
  errorBox.hidden = true;
  errorBox.textContent = '';
}

/* --------------------------------------------------------------------------
 * 开始 / 停止
 * ------------------------------------------------------------------------ */

async function toggleCapture() {
  if (busy) return;
  if (state?.active || state?.starting) {
    await stopCapture();
  } else {
    await startCapture();
  }
}

async function startCapture() {
  if (!tab?.id) {
    showError('无法读取当前标签页');
    return;
  }
  if (!/^https?:/i.test(tab.url || '')) {
    showError('只支持普通网页（http/https）');
    return;
  }

  busy = true;
  busyLabel = '正在连接音频…';
  hideError();
  render();

  try {
    const fresh = await getSettings();
    settings = fresh;
    const issues = getConfigIssues(fresh);
    if (issues.length > 0) {
      await chrome.runtime.openOptionsPage();
      throw new Error(issues[0]);
    }

    // streamId 统一由 background 获取：
    // popup 可能会在操作过程中关闭，而且部分 Chromium 版本要求
    // getMediaStreamId 在 Service Worker 里调用。
    const response = await chrome.runtime.sendMessage({
      type: 'VT_START',
      tabId: tab.id
    });
    if (!response?.ok) throw new Error(response?.error || '启动失败');

    busy = false;
    await refresh();
  } catch (error) {
    busy = false;
    showError(friendlyCaptureError(error));
    await refresh();
  } finally {
    busy = false;
    render();
  }
}

async function stopCapture() {
  busy = true;
  busyLabel = '正在停止…';
  hideError();
  render();

  try {
    const response = await chrome.runtime.sendMessage({
      type: 'VT_STOP',
      tabId: tab?.id
    });
    if (!response?.ok) throw new Error(response?.error || '停止失败');
    busy = false;
    await refresh();
  } catch (error) {
    busy = false;
    showError(String(error?.message || error));
  } finally {
    busy = false;
    render();
  }
}

function friendlyCaptureError(error) {
  const text = String(error?.message || error || '');
  if (/has not been invoked|not been invoked/i.test(text)) {
    return '浏览器未授权捕获。请先切换到视频标签页，再点击插件图标重试。';
  }
  if (/Cannot capture|chrome:\/\/|edge:\/\//i.test(text)) {
    return '当前页面不支持捕获，请打开普通视频网页。';
  }
  if (/Permission|NotAllowed/i.test(text)) {
    return '没有获得标签页音频权限，请重新点击开始。';
  }
  return text || '启动失败，请重试';
}

/* --------------------------------------------------------------------------
 * 快捷设置
 * ------------------------------------------------------------------------ */

async function updateSetting(patch) {
  if (renderingForm) return;
  try {
    settings = await patchSettings(patch);
    renderQuickSettings();
    render();
  } catch (error) {
    showError(String(error?.message || error));
  }
}

let fontTimer = null;

targetLanguage.addEventListener('change', () => {
  void updateSetting({ llm: { targetLanguage: targetLanguage.value } });
});

showOriginal.addEventListener('change', () => {
  void updateSetting({ overlay: { showOriginal: showOriginal.checked } });
});

fontSize.addEventListener('input', () => {
  fontSizeValue.textContent = fontSize.value;
  clearTimeout(fontTimer);
  fontTimer = setTimeout(() => {
    void updateSetting({ overlay: { fontSize: Number(fontSize.value) } });
  }, 180);
});

/* --------------------------------------------------------------------------
 * 计时器 / 入口
 * ------------------------------------------------------------------------ */

function startElapsedTimer() {
  if (elapsedTimer) return;
  elapsedTimer = setInterval(() => {
    if (state?.active && !busy) {
      statusSub.textContent = buildActiveSubtitle();
    }
  }, 1000);
}

function stopElapsedTimer() {
  if (elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`;
}

toggleBtn.addEventListener('click', () => {
  void toggleCapture();
});

settingsBtn.addEventListener('click', () => chrome.runtime.openOptionsPage());
openOptions.addEventListener('click', () => chrome.runtime.openOptionsPage());
setupBtn.addEventListener('click', () => chrome.runtime.openOptionsPage());

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== 'VT_FATAL') return false;
  if (tab?.id && message.tabId !== tab.id) return false;
  // 后台已经结束会话；先把本地状态标成非运行，再显示错误，
  // 否则下一帧 render 会把它当成“运行中无错误”而隐藏。
  busy = false;
  if (state) state = { ...state, active: false, starting: false, session: null };
  showError(String(message.message || '音频处理意外停止'));
  render();
  return false;
});

window.addEventListener('unload', () => {
  stopElapsedTimer();
  if (pollTimer) clearInterval(pollTimer);
});

void init().catch((error) => {
  console.error('[VideoTranslator] popup init failed:', error);
  showError(String(error?.message || error));
  renderUnsupported('初始化失败，请关闭弹窗重试');
});
