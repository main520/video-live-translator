/**
 * content.js
 * ---------------------------------------------------------------------------
 * 注入到每个网页的「字幕层」。
 *
 * 设计要点：
 *  1. 使用 Shadow DOM + 行内样式，隔离网站 CSS，避免字幕被网站样式破坏；
 *  2. 只渲染后台发来的字幕，不读取 config 里的 API Key（内容脚本运行在网页里，
 *     拿不到也不应该拿到密钥）；
 *  3. 支持拖动、位置记忆、全屏时重新挂载、音量动画；
 *  4. 该文件会被声明式注入，也会在扩展安装前已打开的页面上被动态注入，
 *     所以必须做「只初始化一次」的保护。
 * ---------------------------------------------------------------------------
 */

(() => {
  if (window.__VT_CONTENT_LOADED__) return;
  window.__VT_CONTENT_LOADED__ = true;

  const HOST_ID = 'vt-subtitle-host';
  const POSITION_KEY = 'vt_overlay_position_v1';

  const DEFAULT_SETTINGS = {
    overlay: { fontSize: 30, showOriginal: true, opacity: 0.92 },
    llm: { enabled: true, targetLanguage: '简体中文' }
  };

  const STATUS_TEXT = {
    starting: '正在连接音频…',
    listening: '正在聆听…',
    voice: '检测到语音…',
    transcribing: '正在识别…',
    translating: '正在翻译…',
    error: '出错了',
    stopped: '已停止'
  };

  let host = null;
  let shadow = null;
  let panel = null;
  let els = null;
  let settings = structuredClone(DEFAULT_SETTINGS);
  let current = { original: '', translated: '' };
  let visible = false;
  let removeTimer = null;
  let errorTimer = null;
  let savedPosition = null;
  let mounted = false;

  /* ------------------------------------------------------------------------
   * 建立字幕层
   * ---------------------------------------------------------------------- */

  function createElement(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function ensureHost() {
    if (host) {
      if (!host.isConnected) mountHost();
      return;
    }

    host = document.createElement('div');
    host.id = HOST_ID;
    // 全部 inline，避免网站全局样式影响；Shadow DOM 内部再用自己的 CSS。
    host.style.cssText = [
      'all: initial',
      'position: fixed',
      'left: 50%',
      'bottom: 8vh',
      'transform: translateX(-50%)',
      'z-index: 2147483647',
      'width: max-content',
      'max-width: 94vw',
      'pointer-events: none'
    ].join(';');

    shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = SHADOW_CSS;
    shadow.appendChild(style);

    panel = createElement('div', 'vt-panel');
    panel.dataset.visible = 'false';
    panel.dataset.status = 'starting';
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', '视频实时翻译字幕');

    const bar = createElement('div', 'vt-bar');
    bar.title = '拖动移动位置，双击复位';

    const brand = createElement('div', 'vt-brand');
    const dot = createElement('span', 'vt-dot');
    dot.setAttribute('aria-hidden', 'true');
    const status = createElement('span', 'vt-status', '正在连接音频…');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    brand.append(dot, status);

    const lang = createElement('span', 'vt-lang', '');
    const levels = createElement('span', 'vt-levels');
    levels.setAttribute('aria-hidden', 'true');
    const bars = [];
    for (let i = 0; i < 5; i += 1) {
      const line = createElement('i');
      levels.appendChild(line);
      bars.push(line);
    }

    const settingsBtn = createElement('button', 'vt-icon-btn', '⚙');
    settingsBtn.type = 'button';
    settingsBtn.dataset.act = 'settings';
    settingsBtn.title = '打开设置';
    settingsBtn.setAttribute('aria-label', '打开设置');

    const closeBtn = createElement('button', 'vt-icon-btn vt-close', '✕');
    closeBtn.type = 'button';
    closeBtn.dataset.act = 'close';
    closeBtn.title = '停止翻译';
    closeBtn.setAttribute('aria-label', '停止翻译');

    bar.append(brand, lang, levels, settingsBtn, closeBtn);

    const texts = createElement('div', 'vt-texts');
    const original = createElement('div', 'vt-original');
    original.setAttribute('dir', 'auto');
    const translated = createElement('div', 'vt-translated');
    translated.setAttribute('dir', 'auto');
    translated.setAttribute('aria-live', 'polite');
    texts.append(original, translated);

    const error = createElement('div', 'vt-error');
    error.hidden = true;

    panel.append(bar, texts, error);
    shadow.appendChild(panel);

    els = {
      bar,
      status,
      lang,
      levels,
      bars,
      settingsBtn,
      closeBtn,
      texts,
      original,
      translated,
      error
    };
    wireEvents();
    mountHost();
    // VT_SHOW 可能早于字幕层创建；创建完成后补一次样式/语言设置。
    applySettingsToDom();

    // 读取上次拖动的位置（只是显示设置，不含任何密钥）
    chrome.storage.local
      .get(POSITION_KEY)
      .then((data) => {
        const pos = data?.[POSITION_KEY];
        if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
          savedPosition = pos;
          applySavedPosition(pos);
        }
      })
      .catch(() => {});
  }

  function mountHost() {
    if (!host) return;
    // 全屏时只有 fullscreenElement 的子树会被渲染，所以要把字幕层挪进去。
    // 注意：如果网站直接让 <video> 全屏，video 的子元素不会显示（浏览器限制）。
    const fs = document.fullscreenElement || document.webkitFullscreenElement;
    let target = document.documentElement;
    if (fs && fs.tagName !== 'VIDEO' && fs.isConnected) target = fs;
    if (host.parentNode !== target) target.appendChild(host);
    mounted = true;
    if (savedPosition) requestAnimationFrame(() => applySavedPosition(savedPosition));
  }

  function applySavedPosition(position) {
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    const left = Math.min(Math.max(8, position.x * window.innerWidth), maxLeft);
    const top = Math.min(Math.max(8, position.y * window.innerHeight), maxTop);
    host.style.left = `${Math.round(left)}px`;
    host.style.top = `${Math.round(top)}px`;
    host.style.bottom = 'auto';
    host.style.transform = 'none';
  }

  function resetPosition() {
    if (!host) return;
    savedPosition = null;
    host.style.left = '50%';
    host.style.top = 'auto';
    host.style.bottom = '8vh';
    host.style.transform = 'translateX(-50%)';
    chrome.storage.local.remove(POSITION_KEY).catch(() => {});
  }

  /* ------------------------------------------------------------------------
   * 交互：拖动 / 设置 / 关闭
   * ---------------------------------------------------------------------- */

  function wireEvents() {
    els.settingsBtn.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'VT_OPEN_OPTIONS' }).catch(() => {});
    });

    els.closeBtn.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'VT_STOP' }).catch(() => {});
      hideOverlay();
    });

    let drag = null;
    els.bar.addEventListener('pointerdown', (event) => {
      // 点按钮时不拖动
      if (event.composedPath().some((node) => node?.dataset?.act)) return;
      if (event.button !== 0) return;

      const rect = host.getBoundingClientRect();
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        left: rect.left,
        top: rect.top
      };
      host.style.left = `${rect.left}px`;
      host.style.top = `${rect.top}px`;
      host.style.bottom = 'auto';
      host.style.transform = 'none';
      els.bar.setPointerCapture(event.pointerId);
      els.bar.classList.add('vt-dragging');
      event.preventDefault();
    });

    els.bar.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const rect = host.getBoundingClientRect();
      const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
      const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
      const left = Math.min(
        Math.max(8, drag.left + event.clientX - drag.startX),
        maxLeft
      );
      const top = Math.min(
        Math.max(8, drag.top + event.clientY - drag.startY),
        maxTop
      );
      host.style.left = `${Math.round(left)}px`;
      host.style.top = `${Math.round(top)}px`;
    });

    const endDrag = (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag = null;
      els.bar.classList.remove('vt-dragging');
      const rect = host.getBoundingClientRect();
      savedPosition = {
        x: rect.left / Math.max(1, window.innerWidth),
        y: rect.top / Math.max(1, window.innerHeight)
      };
      chrome.storage.local.set({ [POSITION_KEY]: savedPosition }).catch(() => {});
    };
    els.bar.addEventListener('pointerup', endDrag);
    els.bar.addEventListener('pointercancel', endDrag);

    els.bar.addEventListener('dblclick', (event) => {
      if (event.composedPath().some((node) => node?.dataset?.act)) return;
      resetPosition();
    });

    window.addEventListener('resize', () => {
      if (savedPosition) applySavedPosition(savedPosition);
    });

    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
  }

  function onFullscreenChange() {
    if (!host) return;
    const fs = document.fullscreenElement || document.webkitFullscreenElement;
    if (fs && fs.tagName === 'VIDEO') {
      // 原生 video 全屏无法用 DOM 覆盖字幕，只能等用户退出全屏。
      // 这里把字幕层放回 document，保证退出全屏后仍然正常。
      if (host.parentNode !== document.documentElement) {
        document.documentElement.appendChild(host);
      }
      return;
    }
    mountHost();
  }

  /* ------------------------------------------------------------------------
   * 渲染
   * ---------------------------------------------------------------------- */

  function showOverlay() {
    clearTimeout(removeTimer);
    ensureHost();
    visible = true;
    requestAnimationFrame(() => {
      if (!panel) return;
      panel.dataset.visible = 'true';
    });
  }

  function hideOverlay() {
    visible = false;
    if (panel) panel.dataset.visible = 'false';
    current = { original: '', translated: '' };
    renderTexts();
    clearTimeout(removeTimer);
    // 等淡出动画结束再从 DOM 移除，减少对页面的影响
    removeTimer = setTimeout(() => {
      if (!visible && host) {
        host.remove();
        host = null;
        shadow = null;
        panel = null;
        els = null;
        mounted = false;
      }
    }, 280);
  }

  function applySettings(next) {
    if (!next) return;
    settings = {
      overlay: { ...DEFAULT_SETTINGS.overlay, ...(next.overlay || {}) },
      llm: { ...DEFAULT_SETTINGS.llm, ...(next.llm || {}) }
    };
    applySettingsToDom();
  }

  function applySettingsToDom() {
    if (!panel || !els) return;

    const { fontSize, opacity } = settings.overlay;
    panel.style.setProperty('--vt-font-size', `${fontSize}px`);
    panel.style.setProperty('--vt-opacity', String(opacity));
    if (els.lang) {
      els.lang.textContent = settings.llm.enabled
        ? `译：${settings.llm.targetLanguage || '简体中文'}`
        : '仅识别';
      els.lang.hidden = false;
    }
    renderTexts();
  }

  function renderTexts() {
    if (!panel || !els) return;
    if (!host.isConnected) mountHost();

    const original = String(current.original || '').trim();
    const translated = String(current.translated || '').trim();
    const translationEnabled = settings.llm.enabled !== false;
    const showOriginal = settings.overlay.showOriginal !== false;

    const mainText = translationEnabled && translated ? translated : original;
    const subText =
      translationEnabled && translated && showOriginal && original !== translated
        ? original
        : '';

    els.translated.textContent = mainText;
    els.original.textContent = subText;
    els.original.hidden = !subText;
    els.texts.hidden = !mainText;

    const base = Number(settings.overlay.fontSize) || 30;
    const length = mainText.length;
    let factor = 1;
    if (length > 140) factor = 0.68;
    else if (length > 100) factor = 0.76;
    else if (length > 70) factor = 0.86;
    else if (length > 45) factor = 0.94;
    els.translated.style.fontSize = `${Math.round(base * factor)}px`;
  }

  function setStatus(status, message) {
    if (!panel) return;
    panel.dataset.status = status || 'listening';
    els.status.textContent =
      message || STATUS_TEXT[status] || STATUS_TEXT.listening;
    els.status.title = els.status.textContent;
  }

  function setLevel(level) {
    if (!els) return;
    const value = Math.min(1, Math.max(0, Number(level) || 0));
    els.bars.forEach((bar, index) => {
      const weight = [0.55, 0.9, 1, 0.75, 0.5][index];
      bar.style.transform = `scaleY(${Math.max(0.12, value * weight * 1.7)})`;
    });
  }

  function clearError() {
    clearTimeout(errorTimer);
    if (els?.error) {
      els.error.hidden = true;
      els.error.textContent = '';
      els.error.dataset.fatal = 'false';
    }
  }

  function showError(message, fatal = false) {
    if (!panel) showOverlay();
    if (!els) return;
    els.error.hidden = false;
    els.error.textContent = message;
    els.error.dataset.fatal = fatal ? 'true' : 'false';
    clearTimeout(errorTimer);
    if (fatal) {
      setStatus('error', '翻译已停止');
      els.error.textContent = /请重新/.test(message)
        ? message
        : `${message} 请重新点击插件图标开始。`;
    } else {
      errorTimer = setTimeout(() => {
        if (els) els.error.hidden = true;
      }, 8000);
    }
  }

  function handleSubtitle(message) {
    showOverlay();
    clearError();
    current = {
      original: String(message.original || ''),
      translated: String(message.translated || '')
    };
    renderTexts();
  }

  /* ------------------------------------------------------------------------
   * 与后台通信
   * ---------------------------------------------------------------------- */

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    switch (message?.type) {
      case 'VT_PING':
        sendResponse({ ok: true });
        return false;
      case 'VT_SHOW':
        applySettings(message.settings);
        // 新会话开始时清掉上一次残留的字幕和错误。
        current = { original: '', translated: '' };
        clearError();
        renderTexts();
        showOverlay();
        return false;
      case 'VT_HIDE':
        hideOverlay();
        return false;
      case 'VT_SETTINGS':
        applySettings(message.settings);
        return false;
      case 'VT_SUBTITLE':
        handleSubtitle(message);
        return false;
      case 'VT_STATUS':
        showOverlay();
        setStatus(message.status, message.message);
        return false;
      case 'VT_LEVEL':
        setLevel(message.level);
        return false;
      case 'VT_ERROR':
        showError(String(message.message || '未知错误'), Boolean(message.fatal));
        return false;
      default:
        return false;
    }
  });

  // 显示设置由 background 通过 VT_SETTINGS 广播（只含字幕外观，不含密钥）。
  // 内容脚本刻意不监听 storage.local，避免把配置里的 API Key 带进网页环境。

  async function bootstrap() {
    try {
      const state = await chrome.runtime.sendMessage({ type: 'VT_GET_STATE' });
      if (!state) return;
      if (state.active || state.starting) {
        applySettings(state.settings);
        showOverlay();
        if (state.session?.lastError) {
          showError(state.session.lastError, false);
        }
      }
    } catch {
      // 页面加载时扩展可能尚未就绪，忽略即可。
    }
  }

  void bootstrap();

  /* ------------------------------------------------------------------------
   * Shadow DOM 样式
   * ---------------------------------------------------------------------- */

  const SHADOW_CSS = `
    :host { all: initial; }
    *, *::before, *::after { box-sizing: border-box; }

    .vt-panel {
      --vt-font-size: 30px;
      --vt-opacity: 0.92;
      width: max-content;
      max-width: min(920px, 92vw);
      color: #fff;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
        "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      background:
        linear-gradient(180deg,
          rgba(15, 18, 30, var(--vt-opacity)),
          rgba(8, 10, 18, calc(var(--vt-opacity) + 0.04)));
      border: 1px solid rgba(255, 255, 255, 0.13);
      border-radius: 16px;
      box-shadow: 0 22px 70px rgba(0, 0, 0, 0.5),
        inset 0 1px 0 rgba(255, 255, 255, 0.08);
      backdrop-filter: blur(16px) saturate(1.25);
      -webkit-backdrop-filter: blur(16px) saturate(1.25);
      overflow: hidden;
      opacity: 0;
      transform: translateY(10px) scale(0.985);
      transition: opacity 180ms ease, transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
      pointer-events: none;
      user-select: text;
    }
    .vt-panel[data-visible="true"] {
      opacity: 1;
      transform: translateY(0) scale(1);
      pointer-events: auto;
    }

    .vt-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 34px;
      padding: 7px 8px 5px 14px;
      cursor: grab;
      user-select: none;
      touch-action: none;
    }
    .vt-bar.vt-dragging { cursor: grabbing; }

    .vt-brand {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      flex: 1;
    }
    .vt-dot {
      width: 7px;
      height: 7px;
      flex: 0 0 auto;
      border-radius: 50%;
      background: #22c55e;
      box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.15), 0 0 10px rgba(34, 197, 94, 0.7);
      animation: vt-pulse 2s ease-in-out infinite;
    }
    .vt-panel[data-status="voice"] .vt-dot,
    .vt-panel[data-status="transcribing"] .vt-dot,
    .vt-panel[data-status="translating"] .vt-dot {
      background: #f59e0b;
      box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.15), 0 0 10px rgba(245, 158, 11, 0.75);
    }
    .vt-panel[data-status="error"] .vt-dot {
      background: #ef4444;
      box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.16), 0 0 10px rgba(239, 68, 68, 0.75);
      animation: none;
    }

    @keyframes vt-pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.5; transform: scale(0.82); }
    }

    .vt-status {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 12px;
      line-height: 1.4;
      color: rgba(255, 255, 255, 0.72);
      letter-spacing: 0.01em;
    }

    .vt-lang {
      flex: 0 0 auto;
      max-width: 150px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 11px;
      color: rgba(147, 197, 253, 0.9);
      background: rgba(59, 130, 246, 0.12);
      border: 1px solid rgba(96, 165, 250, 0.18);
      border-radius: 999px;
      padding: 2px 7px;
    }

    .vt-levels {
      display: flex;
      align-items: center;
      gap: 2px;
      height: 13px;
      width: 25px;
      flex: 0 0 auto;
      opacity: 0.75;
    }
    .vt-levels i {
      width: 3px;
      height: 100%;
      border-radius: 2px;
      background: linear-gradient(180deg, #93c5fd, #3b82f6);
      transform: scaleY(0.15);
      transform-origin: center;
      transition: transform 120ms ease-out;
    }

    .vt-icon-btn {
      all: unset;
      flex: 0 0 auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 26px;
      height: 26px;
      border-radius: 8px;
      color: rgba(255, 255, 255, 0.64);
      font-size: 15px;
      line-height: 1;
      cursor: pointer;
      transition: background 140ms ease, color 140ms ease;
    }
    .vt-icon-btn:hover,
    .vt-icon-btn:focus-visible {
      background: rgba(255, 255, 255, 0.12);
      color: #fff;
      outline: none;
    }
    .vt-close:hover { background: rgba(239, 68, 68, 0.26); }

    .vt-texts {
      padding: 0 18px 14px;
      max-width: 100%;
    }
    .vt-original {
      margin-bottom: 4px;
      color: rgba(226, 232, 240, 0.74);
      font-size: calc(var(--vt-font-size) * 0.53);
      line-height: 1.4;
      font-weight: 450;
      overflow-wrap: anywhere;
    }
    .vt-translated {
      color: #fff;
      font-size: var(--vt-font-size);
      line-height: 1.35;
      font-weight: 650;
      letter-spacing: 0.005em;
      text-shadow: 0 2px 14px rgba(0, 0, 0, 0.72);
      overflow-wrap: anywhere;
      white-space: pre-wrap;
    }

    .vt-error {
      margin: 0 12px 12px;
      padding: 8px 10px;
      border-radius: 9px;
      border: 1px solid rgba(248, 113, 113, 0.34);
      background: rgba(127, 29, 29, 0.35);
      color: #fecaca;
      font-size: 12px;
      line-height: 1.55;
      white-space: pre-wrap;
      user-select: text;
    }
    .vt-error[data-fatal="true"] {
      background: rgba(127, 29, 29, 0.55);
      border-color: rgba(248, 113, 113, 0.55);
    }

    @media (max-width: 640px) {
      .vt-panel { max-width: 94vw; }
      .vt-texts { padding: 0 14px 12px; }
      .vt-translated { font-size: calc(var(--vt-font-size) * 0.82); }
      .vt-lang { display: none; }
    }

    @media (prefers-reduced-motion: reduce) {
      .vt-panel, .vt-levels i, .vt-dot { transition: none; animation: none; }
    }
  `;
})();
