/**
 * options.js
 * ---------------------------------------------------------------------------
 * 设置页逻辑：
 *  - 表单 <-> chrome.storage 的读写；
 *  - 服务商预设、API Key 显隐、滑杆实时数值；
 *  - “测试翻译”按钮，用当前表单（不保存）真实请求一次大模型；
 *  - 未保存修改提示。
 *
 * 这里会接触 API Key，但只存在于扩展页面与 storage.local，
 * 不会发给 content script，也不会写进 console。
 * ---------------------------------------------------------------------------
 */

import {
  ASR_PRESETS,
  DEFAULT_SETTINGS,
  LLM_PRESETS,
  TARGET_LANGUAGES,
  getConfigIssues,
  getSettings,
  isHttpUrl,
  normalizeSettings,
  saveSettings
} from './shared/config.js';
import { testTranslation, toUserMessage } from './shared/api.js';

const $ = (id) => document.getElementById(id);

const form = $('settingsForm');
const asrPreset = $('asrPreset');
const asrPresetHint = $('asrPresetHint');
const asrEndpoint = $('asrEndpoint');
const asrKey = $('asrKey');
const asrModel = $('asrModel');
const asrLanguage = $('asrLanguage');
const asrPrompt = $('asrPrompt');

const llmPreset = $('llmPreset');
const llmPresetHint = $('llmPresetHint');
const llmEnabled = $('llmEnabled');
const llmEndpoint = $('llmEndpoint');
const llmKey = $('llmKey');
const llmModel = $('llmModel');
const targetLanguage = $('targetLanguage');
const targetLanguages = $('targetLanguages');
const customPrompt = $('customPrompt');

const fontSize = $('fontSize');
const fontSizeOut = $('fontSizeOut');
const opacity = $('opacity');
const opacityOut = $('opacityOut');
const showOriginal = $('showOriginal');

const segmentMinMs = $('segmentMinMs');
const segmentMinOut = $('segmentMinOut');
const segmentMaxMs = $('segmentMaxMs');
const segmentMaxOut = $('segmentMaxOut');
const silenceMs = $('silenceMs');
const silenceOut = $('silenceOut');
const vadThresholdDb = $('vadThresholdDb');
const vadOut = $('vadOut');
const minSpeechRatio = $('minSpeechRatio');
const ratioOut = $('ratioOut');

const testBtn = $('testBtn');
const testResult = $('testResult');
const saveState = $('saveState');
const toast = $('toast');

let dirty = false;
let saving = false;
let testing = false;
let toastTimer = null;
let toastHideTimer = null;

/* --------------------------------------------------------------------------
 * 初始化
 * ------------------------------------------------------------------------ */

async function init() {
  buildSelects();
  bindEvents();
  $('version').textContent = chrome.runtime.getManifest().version;
  const settings = await getSettings();
  fillForm(settings);
  setupScrollSpy();
}

function buildSelects() {
  for (const preset of ASR_PRESETS) {
    const option = document.createElement('option');
    option.value = preset.id;
    option.textContent = preset.label;
    asrPreset.appendChild(option);
  }

  for (const preset of LLM_PRESETS) {
    const option = document.createElement('option');
    option.value = preset.id;
    option.textContent = preset.label;
    llmPreset.appendChild(option);
  }

  for (const language of TARGET_LANGUAGES) {
    const option = document.createElement('option');
    option.value = language;
    option.textContent = language;
    targetLanguages.appendChild(option);
  }

  // 识别语言下拉从共享配置读取，保持和 popup / 文档一致
  const asrLanguages = [
    ['auto', '自动检测'],
    ['zh', '中文'],
    ['en', 'English'],
    ['ja', '日本語'],
    ['ko', '한국어'],
    ['es', 'Español'],
    ['fr', 'Français'],
    ['de', 'Deutsch'],
    ['ru', 'Русский'],
    ['pt', 'Português'],
    ['it', 'Italiano'],
    ['ar', 'العربية'],
    ['vi', 'Tiếng Việt'],
    ['th', 'ไทย']
  ];
  for (const [value, label] of asrLanguages) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    asrLanguage.appendChild(option);
  }
}

function bindEvents() {
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveAll();
  });
  form.addEventListener('input', markDirty);
  form.addEventListener('change', markDirty);

  asrPreset.addEventListener('change', () => {
    const preset = ASR_PRESETS.find((item) => item.id === asrPreset.value);
    if (!preset) return;
    if (preset.id !== 'custom') {
      asrEndpoint.value = preset.endpoint;
      asrModel.value = preset.model;
    }
    asrPresetHint.textContent = preset.hint || '';
    markDirty();
  });

  llmPreset.addEventListener('change', () => {
    const preset = LLM_PRESETS.find((item) => item.id === llmPreset.value);
    if (!preset) return;
    if (preset.id !== 'custom') {
      llmEndpoint.value = preset.endpoint;
      llmModel.value = preset.model;
    }
    llmPresetHint.textContent = preset.hint || '';
    markDirty();
  });

  // 手动改地址 / 模型后，预设下拉自动切到“自定义”
  asrEndpoint.addEventListener('change', syncAsrPreset);
  asrModel.addEventListener('change', syncAsrPreset);
  llmEndpoint.addEventListener('change', syncLlmPreset);
  llmModel.addEventListener('change', syncLlmPreset);

  document.querySelectorAll('.secret-toggle').forEach((button) => {
    button.addEventListener('click', () => {
      const input = $(button.dataset.target);
      if (!input) return;
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      button.textContent = reveal ? '隐藏' : '显示';
    });
  });

  bindRange(fontSize, fontSizeOut, (value) => `${value}px`);
  bindRange(opacity, opacityOut, (value) => `${Math.round(value * 100)}%`);
  bindRange(segmentMinMs, segmentMinOut, (value) => `${(value / 1000).toFixed(1)}s`);
  bindRange(segmentMaxMs, segmentMaxOut, (value) => `${(value / 1000).toFixed(1)}s`);
  bindRange(silenceMs, silenceOut, (value) => `${value}ms`);
  bindRange(vadThresholdDb, vadOut, (value) => `${value} dB`);
  bindRange(minSpeechRatio, ratioOut, (value) => `${Math.round(value * 100)}%`);

  $('resetCapture').addEventListener('click', () => {
    const c = DEFAULT_SETTINGS.capture;
    segmentMinMs.value = String(c.segmentMinMs);
    segmentMaxMs.value = String(c.segmentMaxMs);
    silenceMs.value = String(c.silenceMs);
    vadThresholdDb.value = String(c.vadThresholdDb);
    minSpeechRatio.value = String(c.minSpeechRatio);
    updateOutputs();
    markDirty();
    showToast('识别调优参数已恢复默认，记得保存', 'info');
  });

  $('resetAll').addEventListener('click', () => {
    const confirmed = window.confirm(
      '确定恢复全部默认设置吗？这会清空已填写的 API Key 和接口地址。'
    );
    if (!confirmed) return;
    void (async () => {
      const settings = await saveSettings(structuredClone(DEFAULT_SETTINGS));
      fillForm(settings);
      showToast('已恢复全部默认设置', 'success');
    })();
  });

  testBtn.addEventListener('click', () => {
    void runTest();
  });

  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void saveAll();
    }
  });

  window.addEventListener('beforeunload', (event) => {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.vt_settings_v1) return;
    if (dirty || saving) return;
    void (async () => {
      const settings = await getSettings();
      fillForm(settings);
    })();
  });
}

function bindRange(input, output, format) {
  const update = () => {
    output.textContent = format(Number(input.value));
  };
  input.addEventListener('input', update);
  input._updateOutput = update;
}

/* --------------------------------------------------------------------------
 * 表单 <-> 配置
 * ------------------------------------------------------------------------ */

function fillForm(settings) {
  const s = normalizeSettings(settings);

  // 重新载入表单时把密钥恢复为隐藏状态
  document.querySelectorAll('.secret-toggle').forEach((button) => {
    const input = $(button.dataset.target);
    if (input) input.type = 'password';
    button.textContent = '显示';
  });

  asrEndpoint.value = s.asr.endpoint;
  asrKey.value = s.asr.apiKey;
  asrModel.value = s.asr.model;
  ensureOption(asrLanguage, s.asr.language, s.asr.language);
  asrLanguage.value = s.asr.language;
  asrPrompt.value = s.asr.prompt;
  syncAsrPreset(false);

  llmEnabled.checked = s.llm.enabled;
  llmEndpoint.value = s.llm.endpoint;
  llmKey.value = s.llm.apiKey;
  llmModel.value = s.llm.model;
  targetLanguage.value = s.llm.targetLanguage;
  customPrompt.value = s.llm.customPrompt;
  syncLlmPreset(false);

  fontSize.value = String(s.overlay.fontSize);
  opacity.value = String(s.overlay.opacity);
  showOriginal.checked = s.overlay.showOriginal;

  segmentMinMs.value = String(s.capture.segmentMinMs);
  segmentMaxMs.value = String(s.capture.segmentMaxMs);
  silenceMs.value = String(s.capture.silenceMs);
  vadThresholdDb.value = String(s.capture.vadThresholdDb);
  minSpeechRatio.value = String(s.capture.minSpeechRatio);

  updateOutputs();
  dirty = false;
  updateSaveState();
}

function updateOutputs() {
  for (const input of [
    fontSize,
    opacity,
    segmentMinMs,
    segmentMaxMs,
    silenceMs,
    vadThresholdDb,
    minSpeechRatio
  ]) {
    input._updateOutput?.();
  }
}

function collectForm() {
  return normalizeSettings({
    asr: {
      endpoint: asrEndpoint.value,
      apiKey: asrKey.value,
      model: asrModel.value,
      language: asrLanguage.value,
      prompt: asrPrompt.value
    },
    llm: {
      enabled: llmEnabled.checked,
      endpoint: llmEndpoint.value,
      apiKey: llmKey.value,
      model: llmModel.value,
      targetLanguage: targetLanguage.value,
      customPrompt: customPrompt.value
    },
    capture: {
      segmentMinMs: Number(segmentMinMs.value),
      segmentMaxMs: Number(segmentMaxMs.value),
      silenceMs: Number(silenceMs.value),
      vadThresholdDb: Number(vadThresholdDb.value),
      minSpeechRatio: Number(minSpeechRatio.value)
    },
    overlay: {
      fontSize: Number(fontSize.value),
      opacity: Number(opacity.value),
      showOriginal: showOriginal.checked
    }
  });
}

function syncAsrPreset(mark = true) {
  const endpoint = asrEndpoint.value.trim();
  const model = asrModel.value.trim();
  const preset =
    ASR_PRESETS.find(
      (item) =>
        item.id !== 'custom' && item.endpoint === endpoint && item.model === model
    ) || ASR_PRESETS.find((item) => item.id === 'custom');
  asrPreset.value = preset.id;
  asrPresetHint.textContent = preset.hint || '';
  if (mark) markDirty();
}

function syncLlmPreset(mark = true) {
  const endpoint = llmEndpoint.value.trim();
  const model = llmModel.value.trim();
  const preset =
    LLM_PRESETS.find(
      (item) =>
        item.id !== 'custom' && item.endpoint === endpoint && item.model === model
    ) || LLM_PRESETS.find((item) => item.id === 'custom');
  llmPreset.value = preset.id;
  llmPresetHint.textContent = preset.hint || '';
  if (mark) markDirty();
}

/* --------------------------------------------------------------------------
 * 保存 / 校验 / 测试
 * ------------------------------------------------------------------------ */

function validate(settings, { requireLlm = true } = {}) {
  const errors = [];
  if (!settings.asr.endpoint) errors.push('请填写语音识别接口地址');
  else if (!isHttpUrl(settings.asr.endpoint)) errors.push('语音识别接口地址不是 http(s) URL');
  if (!settings.asr.model) errors.push('请填写语音识别模型名');

  if (requireLlm && settings.llm.enabled) {
    if (!settings.llm.endpoint) errors.push('请填写翻译接口地址');
    else if (!isHttpUrl(settings.llm.endpoint)) errors.push('翻译接口地址不是 http(s) URL');
    if (!settings.llm.model) errors.push('请填写翻译模型名');
    if (!settings.llm.targetLanguage) errors.push('请填写目标语言');
  }
  return errors;
}

async function saveAll() {
  if (saving) return;
  const settings = collectForm();
  const errors = validate(settings);
  if (errors.length > 0) {
    showToast(errors[0], 'error');
    return;
  }

  saving = true;
  saveState.textContent = '保存中…';
  try {
    const saved = await saveSettings(settings);
    fillForm(saved);
    const issues = getConfigIssues(saved);
    if (issues.length > 0) {
      showToast(`已保存，但还需注意：${issues[0]}`, 'info');
    } else {
      showToast('设置已保存，回到视频网页即可开始翻译', 'success');
    }
  } catch (error) {
    showToast(`保存失败：${String(error?.message || error)}`, 'error');
  } finally {
    saving = false;
    updateSaveState();
  }
}

async function runTest() {
  if (testing) return;
  const settings = collectForm();
  if (!settings.llm.enabled) {
    showToast('请先开启“启用大模型翻译”', 'error');
    return;
  }
  // 测试只关心翻译接口，ASR 地址错误不应该阻止用户测试翻译。
  const llmErrors = [];
  if (!settings.llm.endpoint) llmErrors.push('请填写翻译接口地址');
  else if (!isHttpUrl(settings.llm.endpoint)) llmErrors.push('翻译接口地址不是 http(s) URL');
  if (!settings.llm.model) llmErrors.push('请填写翻译模型名');
  if (llmErrors.length > 0) {
    showToast(llmErrors[0], 'error');
    return;
  }

  testing = true;
  testBtn.disabled = true;
  testBtn.textContent = '测试中…';
  testResult.hidden = false;
  testResult.dataset.state = 'loading';
  testResult.textContent = '正在请求翻译接口，最长等待 30 秒…';

  const sample = 'Hello, welcome back to the channel! Today we are testing live subtitles.';
  try {
    const translated = await testTranslation(settings, sample);
    testResult.dataset.state = 'ok';
    testResult.textContent = `原文\n${sample}\n\n译文\n${translated || '（模型返回空译文，可能认为原文已是目标语言）'}`;
  } catch (error) {
    testResult.dataset.state = 'error';
    testResult.textContent = `测试失败\n${toUserMessage(error)}`;
  } finally {
    testing = false;
    testBtn.disabled = false;
    testBtn.textContent = '测试翻译';
  }
}

/* --------------------------------------------------------------------------
 * 状态 / 提示 / 导航
 * ------------------------------------------------------------------------ */

function markDirty() {
  if (dirty) return;
  dirty = true;
  updateSaveState();
}

function updateSaveState() {
  saveState.textContent = dirty ? '有未保存修改' : '已保存';
  saveState.dataset.dirty = dirty ? 'true' : 'false';
}

function showToast(message, type = 'info') {
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  toast.hidden = false;
  toast.textContent = message;
  toast.dataset.type = type;
  // 下一帧再加 data-show，让过渡动画生效
  requestAnimationFrame(() => {
    toast.dataset.show = 'true';
  });
  toastTimer = setTimeout(() => {
    toast.dataset.show = 'false';
    toastHideTimer = setTimeout(() => {
      toast.hidden = true;
    }, 200);
  }, 3400);
}

function ensureOption(select, value, label) {
  if (!value) return;
  if ([...select.options].some((option) => option.value === value)) return;
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label || value;
  select.appendChild(option);
}

function setupScrollSpy() {
  if (!('IntersectionObserver' in window)) return;
  const links = [...document.querySelectorAll('.nav-link')];
  const sections = [...document.querySelectorAll('main section[id]')];
  if (sections.length === 0) return;

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const id = entry.target.id;
        links.forEach((link) => {
          link.classList.toggle('active', link.getAttribute('href') === `#${id}`);
        });
      }
    },
    { rootMargin: '-100px 0px -65% 0px', threshold: 0 }
  );
  sections.forEach((section) => observer.observe(section));
}

void init();
