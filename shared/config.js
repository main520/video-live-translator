/**
 * shared/config.js
 * ---------------------------------------------------------------------------
 * 插件配置的「唯一数据源」：默认值、预设服务商、读写 chrome.storage、校验。
 *
 * 为什么单独放一个模块？
 * - background / popup / options / offscreen 都需要读写同一份配置；
 * - 集中做 normalize，避免旧版本配置缺字段导致运行时崩溃；
 * - 集中放预设，用户切换服务商时只需要填一次 API Key。
 *
 * 注意：API Key 只保存在 chrome.storage.local（当前浏览器本机），
 * 不会同步到云端，也不会发送给网页内容脚本。
 * ---------------------------------------------------------------------------
 */

export const SETTINGS_KEY = 'vt_settings_v1';
export const SESSIONS_KEY = 'vt_sessions_v1';

/** 所有可调参数的默认值。新增字段时记得同步 normalizeSettings。 */
export const DEFAULT_SETTINGS = {
  asr: {
    // OpenAI 兼容的 /audio/transcriptions 完整地址
    endpoint: 'https://api.openai.com/v1/audio/transcriptions',
    apiKey: '',
    model: 'whisper-1',
    // 'auto' 表示让服务端自动识别语言；否则填 ISO-639-1，如 zh / en / ja
    language: 'auto',
    // 给识别模型的提示词，可放人名、产品名、专有名词，减少听错
    prompt: ''
  },
  llm: {
    enabled: true,
    // OpenAI 兼容的 /chat/completions 完整地址
    endpoint: 'https://api.deepseek.com/chat/completions',
    apiKey: '',
    model: 'deepseek-chat',
    targetLanguage: '简体中文',
    // 追加到系统提示词里的自定义要求，例如术语表、语气
    customPrompt: ''
  },
  capture: {
    // 一段音频最短 / 最长时长（毫秒）
    segmentMinMs: 2500,
    segmentMaxMs: 7000,
    // 连续静音多久后断句（毫秒）
    silenceMs: 450,
    // 音量阈值（dBFS）。低于该值视为静音；环境噪声大时调高（如 -35）
    vadThresholdDb: -45,
    // 有效语音占比低于该值时不上传，节省 API 费用
    minSpeechRatio: 0.05
  },
  overlay: {
    fontSize: 30,
    showOriginal: true,
    opacity: 0.92
  }
};

/** 语音识别服务商预设（都要求 OpenAI 兼容接口）。 */
export const ASR_PRESETS = [
  {
    id: 'openai',
    label: 'OpenAI Whisper',
    endpoint: 'https://api.openai.com/v1/audio/transcriptions',
    model: 'whisper-1',
    hint: '需要 OpenAI API Key。也支持 gpt-4o-mini-transcribe 模型。'
  },
  {
    id: 'groq',
    label: 'Groq（速度快、有免费额度）',
    endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
    model: 'whisper-large-v3-turbo',
    hint: '在 console.groq.com 创建 API Key。'
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    endpoint: 'https://api.siliconflow.cn/v1/audio/transcriptions',
    model: 'FunAudioLLM/SenseVoiceSmall',
    hint: '国内访问方便；语言参数建议设为「自动检测」。'
  },
  {
    id: 'custom',
    label: '自定义（OpenAI 兼容）',
    endpoint: '',
    model: '',
    hint: '任何接受 multipart/form-data、返回 {"text": "..."} 的接口都可以。'
  }
];

/** 大模型翻译服务商预设（都要求 OpenAI 兼容 /chat/completions）。 */
export const LLM_PRESETS = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    endpoint: 'https://api.deepseek.com/chat/completions',
    model: 'deepseek-chat',
    hint: '性价比高，适合中英互译。'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o-mini',
    hint: '稳定、速度快。'
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    endpoint: 'https://api.siliconflow.cn/v1/chat/completions',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    hint: '国内访问方便，可选多种开源模型。'
  },
  {
    id: 'ollama',
    label: 'Ollama 本地模型',
    endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
    model: 'qwen2.5:7b',
    hint: '本机运行、完全离线；需要设置 OLLAMA_ORIGINS=*。'
  },
  {
    id: 'custom',
    label: '自定义（OpenAI 兼容）',
    endpoint: '',
    model: '',
    hint: '任何 OpenAI 兼容的 chat/completions 接口。'
  }
];

export const TARGET_LANGUAGES = [
  '简体中文',
  '繁體中文',
  'English',
  '日本語',
  '한국어',
  'Español',
  'Français',
  'Deutsch',
  'Русский',
  'Português',
  'Italiano',
  'العربية',
  'Tiếng Việt',
  'ไทย'
];

export const ASR_LANGUAGES = [
  { value: 'auto', label: '自动检测' },
  { value: 'zh', label: '中文' },
  { value: 'en', label: 'English' },
  { value: 'ja', label: '日本語' },
  { value: 'ko', label: '한국어' },
  { value: 'es', label: 'Español' },
  { value: 'fr', label: 'Français' },
  { value: 'de', label: 'Deutsch' },
  { value: 'ru', label: 'Русский' },
  { value: 'pt', label: 'Português' },
  { value: 'it', label: 'Italiano' },
  { value: 'ar', label: 'العربية' },
  { value: 'vi', label: 'Tiếng Việt' },
  { value: 'th', label: 'ไทย' }
];

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * 深合并：只合并普通对象，数组和基础类型直接覆盖。
 * 这样用户旧配置里缺少的新字段会自动使用默认值。
 */
export function deepMerge(base, patch) {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return patch === undefined ? base : patch;
  }
  const out = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

const clampNumber = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

const cleanString = (value, fallback = '') =>
  typeof value === 'string' ? value.trim() : fallback;

/** 把任意来源（storage / 表单 / 消息）的配置整理成可信结构。 */
export function normalizeSettings(input) {
  const merged = deepMerge(structuredClone(DEFAULT_SETTINGS), isPlainObject(input) ? input : {});
  const min = clampNumber(merged.capture.segmentMinMs, 1500, 6000, 2500);
  const max = clampNumber(merged.capture.segmentMaxMs, 3000, 15000, 7000);

  return {
    asr: {
      endpoint: cleanString(merged.asr.endpoint, DEFAULT_SETTINGS.asr.endpoint),
      apiKey: cleanString(merged.asr.apiKey),
      model: cleanString(merged.asr.model, DEFAULT_SETTINGS.asr.model),
      language: cleanString(merged.asr.language, 'auto') || 'auto',
      prompt: cleanString(merged.asr.prompt)
    },
    llm: {
      enabled: Boolean(merged.llm.enabled),
      endpoint: cleanString(merged.llm.endpoint, DEFAULT_SETTINGS.llm.endpoint),
      apiKey: cleanString(merged.llm.apiKey),
      model: cleanString(merged.llm.model, DEFAULT_SETTINGS.llm.model),
      targetLanguage: cleanString(merged.llm.targetLanguage, '简体中文') || '简体中文',
      customPrompt: cleanString(merged.llm.customPrompt).slice(0, 2000)
    },
    capture: {
      segmentMinMs: min,
      // 保证 max 至少比 min 大 500ms
      segmentMaxMs: Math.max(max, min + 500),
      silenceMs: clampNumber(merged.capture.silenceMs, 200, 1500, 450),
      vadThresholdDb: clampNumber(merged.capture.vadThresholdDb, -70, -20, -45),
      minSpeechRatio: clampNumber(merged.capture.minSpeechRatio, 0, 1, 0.05)
    },
    overlay: {
      fontSize: clampNumber(merged.overlay.fontSize, 16, 72, 30),
      showOriginal: Boolean(merged.overlay.showOriginal),
      opacity: clampNumber(merged.overlay.opacity, 0.3, 1, 0.92)
    }
  };
}

/** 读取配置。所有页面都应通过这个函数读取，不要直接读 storage。 */
export async function getSettings() {
  if (!globalThis.chrome?.storage?.local) return normalizeSettings();
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return normalizeSettings(data?.[SETTINGS_KEY]);
}

/** 保存配置并返回规范化后的结果。 */
export async function saveSettings(settings) {
  const normalized = normalizeSettings(settings);
  if (globalThis.chrome?.storage?.local) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: normalized });
  }
  return normalized;
}

/** 只改一部分字段，例如只切换目标语言。 */
export async function patchSettings(patch) {
  const current = await getSettings();
  return saveSettings(deepMerge(current, patch));
}

/**
 * 发给内容脚本的配置：绝对不能包含 API Key。
 * 内容脚本运行在网页里，只应该拿到显示相关的设置。
 */
export function toDisplaySettings(settings) {
  return {
    overlay: { ...settings.overlay },
    llm: {
      enabled: settings.llm.enabled,
      targetLanguage: settings.llm.targetLanguage
    }
  };
}

/** 发给 offscreen 的运行时配置：只包含识别 / 翻译需要的部分。 */
export function toRuntimeConfig(settings) {
  return {
    asr: { ...settings.asr },
    llm: { ...settings.llm },
    capture: { ...settings.capture }
  };
}

export function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 常见云端服务商必须填 Key；本地 / 自建服务允许不填。 */
export function knownProviderNeedsKey(endpoint) {
  return /(^|\.)openai\.com|(^|\.)deepseek\.com|(^|\.)groq\.com|(^|\.)siliconflow\.(cn|com)|(^|\.)moonshot\.cn|(^|\.)dashscope\.aliyuncs\.com/i.test(
    endpoint || ''
  );
}

/**
 * 是否已经可以开始工作。
 * 只检查「地址 + 模型」，Key 交给服务端判断——这样 Ollama、自建 Whisper 也能用。
 */
export function isConfigured(settings) {
  const s = normalizeSettings(settings);
  if (!isHttpUrl(s.asr.endpoint) || !s.asr.model) return false;
  if (s.llm.enabled && (!isHttpUrl(s.llm.endpoint) || !s.llm.model)) return false;
  return true;
}

/** 给 popup 用的缺失项提示。 */
export function getConfigIssues(settings) {
  const s = normalizeSettings(settings);
  const issues = [];
  if (!isHttpUrl(s.asr.endpoint)) issues.push('语音识别接口地址无效');
  if (!s.asr.model) issues.push('未填写语音识别模型');
  if (s.llm.enabled) {
    if (!isHttpUrl(s.llm.endpoint)) issues.push('翻译接口地址无效');
    if (!s.llm.model) issues.push('未填写翻译模型');
  }
  if (knownProviderNeedsKey(s.asr.endpoint) && !s.asr.apiKey) {
    issues.push('语音识别 API Key 为空');
  }
  if (s.llm.enabled && knownProviderNeedsKey(s.llm.endpoint) && !s.llm.apiKey) {
    issues.push('翻译 API Key 为空');
  }
  return issues;
}
