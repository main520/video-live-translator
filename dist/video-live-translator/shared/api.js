/**
 * shared/api.js
 * ---------------------------------------------------------------------------
 * 所有和「语音识别 / 大模型翻译」有关的网络请求都集中在这里。
 *
 * 设计原则：
 * 1. 只依赖 OpenAI 兼容协议，方便换服务商：
 *    - ASR : POST  {endpoint}  multipart/form-data  -> { text }
 *    - LLM : POST  {endpoint}  application/json     -> choices[0].message.content
 * 2. 请求超时、HTTP 错误、返回结构差异都在这里消化，业务层只拿文本。
 * 3. 永远不要把 API Key 写进日志、错误信息或页面 DOM。
 *
 * Chrome / Edge 的扩展页面拥有 host_permissions 后可以跨域 fetch，
 * 不受网页 CORS 限制；仍然建议让用户填写完整、准确的接口地址。
 * ---------------------------------------------------------------------------
 */

const ASR_TIMEOUT_MS = 60_000;
const LLM_TIMEOUT_MS = 30_000;

/** 带状态码的 API 错误，方便 UI 给出更准确的提示。 */
export class ApiError extends Error {
  constructor(message, { status = 0, detail = '', kind = 'api' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.kind = kind;
  }
}

function assertHttpUrl(endpoint, label) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new ApiError(`${label}地址不是合法的 URL`, { kind: 'config' });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ApiError(`${label}地址必须以 http:// 或 https:// 开头`, { kind: 'config' });
  }
  return url.toString();
}

function authHeaders(apiKey) {
  const headers = { Accept: 'application/json' };
  // 本地模型通常不需要 Key；空字符串时不要发一个空的 Authorization 头。
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

/**
 * 把调用方 signal 和超时 signal 合并。
 * 不依赖 AbortSignal.any，兼容较老的 Chromium。
 */
function withTimeout(externalSignal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Request timed out', 'TimeoutError'));
  }, timeoutMs);

  const onAbort = () => controller.abort(externalSignal.reason);
  if (externalSignal) {
    if (externalSignal.aborted) onAbort();
    else externalSignal.addEventListener('abort', onAbort, { once: true });
  }

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup() {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onAbort);
    }
  };
}

function tryParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function extractErrorMessage(data, fallback) {
  if (!data) return fallback;
  const raw =
    data?.error?.message ||
    data?.error?.msg ||
    data?.error ||
    data?.message ||
    data?.msg;
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object') {
    try {
      return JSON.stringify(raw).slice(0, 400);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

/**
 * 统一的 JSON 请求。
 * @returns {Promise<any>} 解析后的 JSON
 */
async function requestJson(endpoint, { method = 'POST', headers, body, signal, timeoutMs }) {
  const url = assertHttpUrl(endpoint, '接口');
  const timeout = withTimeout(signal, timeoutMs);
  let response;
  let raw;
  try {
    response = await fetch(url, {
      method,
      headers,
      body,
      signal: timeout.signal,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    });
    // 把读取 body 也放进超时保护里，避免服务端返回响应头后卡住。
    raw = await response.text();
  } catch (error) {
    if (timeout.isTimedOut()) {
      throw new ApiError(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`, {
        kind: 'timeout'
      });
    }
    if (error?.name === 'AbortError') {
      throw new ApiError('请求已取消', { kind: 'aborted' });
    }
    throw new ApiError('网络请求失败，请检查接口地址、网络或代理设置', {
      kind: 'network',
      detail: String(error?.message || error)
    });
  } finally {
    timeout.cleanup();
  }

  const data = tryParseJson(raw);

  if (!response.ok) {
    const detail = extractErrorMessage(data, raw.slice(0, 300));
    throw new ApiError(detail || `HTTP ${response.status}`, {
      status: response.status,
      detail: raw.slice(0, 800)
    });
  }
  if (data === null) {
    throw new ApiError('接口返回的不是 JSON，请确认地址是 OpenAI 兼容接口', {
      status: response.status,
      detail: raw.slice(0, 300),
      kind: 'parse'
    });
  }
  if (data?.error) {
    // 有些服务商会用 200 返回 {"error": ...}
    throw new ApiError(extractErrorMessage(data, '接口返回错误'), {
      status: response.status,
      detail: raw.slice(0, 500)
    });
  }
  return data;
}

/** 把技术错误翻译成普通用户能看懂的中文提示。 */
export function toUserMessage(error) {
  if (!error) return '未知错误';
  if (error instanceof ApiError) {
    if (error.kind === 'timeout') return error.message;
    if (error.kind === 'network') return error.message;
    if (error.kind === 'config') return error.message;
    if (error.kind === 'parse') return error.message;
    if (error.kind === 'aborted') return '请求已取消';
    if (error.kind === 'empty') return '模型没有返回译文，请检查模型名或稍后重试';
    if (error.kind === 'audio') return '音频片段无效，请检查标签页是否正在播放声音';
    if (error.status === 401 || error.status === 403) {
      return `API Key 无效或没有权限（HTTP ${error.status}），请到设置中检查`;
    }
    if (error.status === 404) {
      return '接口地址或模型不存在（HTTP 404），请检查设置中的地址和模型名';
    }
    if (error.status === 413) {
      return '音频片段太大（HTTP 413），请缩短单段时长';
    }
    if (error.status === 429) {
      return '请求太频繁或额度不足（HTTP 429），请稍后再试或检查账户余额';
    }
    if (error.status >= 500) {
      return `服务端错误（HTTP ${error.status}），请稍后重试`;
    }
    return `接口错误（HTTP ${error.status}）：${String(error.message).slice(0, 160)}`;
  }
  if (error?.name === 'TimeoutError') return '请求超时，请检查网络';
  if (error?.name === 'AbortError') return '请求已取消';
  return String(error?.message || error).slice(0, 200);
}

/* --------------------------------------------------------------------------
 * 1. 语音识别
 * ------------------------------------------------------------------------ */

function pickTranscript(data) {
  // 常见的几种 OpenAI 兼容返回结构
  const candidates = [
    data?.text,
    data?.transcript,
    data?.result?.text,
    data?.results?.[0]?.alternatives?.[0]?.transcript,
    data?.data?.[0]?.text
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

/**
 * 上传一段 WAV 音频并返回识别文本。
 * @param {{asr: object}} settings
 * @param {Blob} audioBlob
 * @param {AbortSignal} [signal]
 */
export async function transcribeAudio(settings, audioBlob, signal) {
  const asr = settings?.asr;
  if (!asr?.endpoint || !asr?.model) {
    throw new ApiError('语音识别接口或模型未配置', { kind: 'config' });
  }
  if (!(audioBlob instanceof Blob) || audioBlob.size < 512) {
    throw new ApiError('音频片段为空', { kind: 'audio' });
  }

  const form = new FormData();
  // 文件名后缀会影响部分服务商的解码方式，统一用 .wav
  form.append('file', audioBlob, 'audio.wav');
  form.append('model', asr.model);
  if (asr.language && asr.language !== 'auto') form.append('language', asr.language);
  if (asr.prompt) form.append('prompt', asr.prompt.slice(0, 900));

  const data = await requestJson(asr.endpoint, {
    headers: authHeaders(asr.apiKey),
    body: form,
    signal,
    timeoutMs: ASR_TIMEOUT_MS
  });
  return cleanAsrText(pickTranscript(data));
}

/* --------------------------------------------------------------------------
 * 2. 大模型翻译
 * ------------------------------------------------------------------------ */

export function buildTranslationMessages(settings, text) {
  const target = settings?.llm?.targetLanguage || '简体中文';
  const custom = String(settings?.llm?.customPrompt || '').trim();

  const system = [
    '你是一个专业的视频字幕翻译引擎。',
    `请把用户发来的语音识别文本翻译成：${target}。`,
    '必须遵守以下规则：',
    '1. 只输出译文本身，不要解释、不要加引号、不要输出“翻译：”之类的前缀。',
    '2. 译文要口语化、简洁，适合直接作为视频字幕显示。',
    '3. 保留人名、地名、产品名、数字、代码和专有名词；不确定的专有名词可以保留原文。',
    '4. 如果原文已经是目标语言，或者只是语气词，请原样输出或输出空字符串。',
    '5. 修正语音识别造成的明显错别字和重复词，但不要编造原文没有的信息。',
    '6. 不要输出 Markdown、代码块或额外说明。'
  ].join('\n');

  return [
    { role: 'system', content: custom ? `${system}\n\n补充要求：${custom}` : system },
    { role: 'user', content: text }
  ];
}

function pickLlmContent(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        return part?.text || part?.content || '';
      })
      .join('');
  }
  if (typeof data?.choices?.[0]?.text === 'string') return data.choices[0].text;
  if (typeof data?.output_text === 'string') return data.output_text;
  return '';
}

/**
 * 调用 OpenAI 兼容的 chat/completions 做翻译。
 * @returns {Promise<string>} 清理后的译文
 */
export async function translateText(settings, text, signal) {
  const llm = settings?.llm;
  if (!llm?.endpoint || !llm?.model) {
    throw new ApiError('翻译接口或模型未配置', { kind: 'config' });
  }
  if (!text?.trim()) return '';

  const data = await requestJson(llm.endpoint, {
    headers: {
      ...authHeaders(llm.apiKey),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: llm.model,
      messages: buildTranslationMessages(settings, text),
      stream: false,
      max_tokens: 800
    }),
    signal,
    timeoutMs: LLM_TIMEOUT_MS
  });

  // 原文已经是目标语言时，模型可能按提示词返回空字符串。
  // 这种情况不应该报错：上层会用原文作为字幕。
  return cleanTranslation(pickLlmContent(data));
}

/** 设置页的「测试翻译」按钮使用。 */
export async function testTranslation(settings, sampleText = 'Hello, welcome back to the channel!') {
  return translateText(settings, sampleText);
}

/* --------------------------------------------------------------------------
 * 3. 文本清洗
 * ------------------------------------------------------------------------ */

const NOISE_MARKERS =
  /\[(?:music|音乐|掌声|applause|laughter|笑声|silence|blank_audio|inaudible|听不清)\]/gi;
const PAREN_NOISE =
  /\((?:music|音乐|掌声|applause|laughter|笑声|silence|blank_audio)\)/gi;

// Whisper 在静音 / 背景音乐上常见的“幻觉”句子。命中则丢弃，避免字幕刷广告。
const HALLUCINATION_PATTERNS = [
  /^字幕由.{0,30}提供[。.!！]?$/,
  /请不吝点赞.{0,20}订阅.{0,30}(?:栏目|频道)?/,
  /^订阅.{0,10}频道.{0,10}(?:打开小铃铛)?[。.!！]?$/,
  /^Amara\.org/i,
  /^Thanks? (?:you )?for watching[。.!！]?$/i,
  /^Thank you for watching[。.!！]?$/i,
  /^请不吝点赞.{0,20}$/,
  /^明镜与点点栏目$/
];

/** 去掉纯音乐标记、常见幻觉、多余空白，保留正常句子。 */
export function cleanAsrText(raw) {
  let text = String(raw || '')
    .replace(/\u200b/g, '')
    .replace(NOISE_MARKERS, ' ')
    .replace(PAREN_NOISE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';
  if (HALLUCINATION_PATTERNS.some((pattern) => pattern.test(text))) return '';
  // 只剩下标点 / 符号，按空文本处理
  if (!/[\p{L}\p{N}]/u.test(text)) return '';
  // 中文之间被识别模型插入的空格去掉，让字幕更自然
  text = text.replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1');
  return text.trim();
}

/** 去掉模型可能加上的代码块、引号、“译文：”前缀。 */
export function cleanTranslation(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';

  text = text
    .replace(/^```[a-zA-Z0-9_-]*\s*/, '')
    .replace(/\s*```$/, '')
    .trim();

  text = text.replace(/^(?:译文|翻译|Translation)\s*[:：]\s*/i, '').trim();

  // 只在首尾成对时去掉引号，避免误伤正常引号
  const quotePairs = [
    ['"', '"'],
    ['“', '”'],
    ["'", "'"],
    ['「', '」']
  ];
  for (const [start, end] of quotePairs) {
    if (text.length > 2 && text.startsWith(start) && text.endsWith(end)) {
      text = text.slice(1, -1).trim();
      break;
    }
  }
  return text;
}
