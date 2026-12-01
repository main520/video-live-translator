# 架构设计

本文说明插件为什么这样拆分、消息怎么流动、音频如何变成字幕，以及二次开发时可以改哪里。

## 1. 组件与职责

| 组件 | 运行环境 | 职责 |
| --- | --- | --- |
| `manifest.json` | — | MV3 清单：权限、入口、CSP、content script 匹配 |
| `popup` | 扩展弹窗 | 用户交互、开始/停止、快捷设置、状态展示 |
| `background.js` | Service Worker | 会话状态、`tabCapture`、创建 offscreen、消息路由、badge |
| `offscreen` | 隐藏扩展页面 | `getUserMedia`、Web Audio、AudioWorklet、VAD、ASR/LLM 队列 |
| `content.js` | 网页隔离世界 | Shadow DOM 字幕、拖动、全屏重挂载、错误提示 |
| `options` | 扩展标签页 | API 配置、预设、测试翻译、字幕/断句参数 |
| `shared/config.js` | 扩展页面 / SW | 配置模型、预设、storage、校验、显示配置裁剪 |
| `shared/api.js` | offscreen / options | OpenAI 兼容请求、超时、错误映射、文本清洗 |
| `shared/audio.js` | offscreen / Node 测试 | RMS、VAD 状态机、WAV 编码（纯函数） |
| `pcm-processor.js` | AudioWorkletGlobalScope | 多声道混单声道、100ms PCM 分块 |

### 为什么这样拆？

- **Service Worker 没有 DOM / Web Audio**，必须用 offscreen 承载音频；
- **popup 会关闭**，不能把长时间任务放在 popup；
- **content script 在网页里**，不应该接触 API Key，只接收显示数据；
- **纯函数抽到 shared**，让 VAD / WAV 可以脱离浏览器做单元测试。

## 2. 顶层数据流

```mermaid
flowchart LR
  U[用户点击扩展] --> P[popup]
  P -->|VT_START tabId| B[background]
  B -->|getMediaStreamId| T[当前标签页]
  B -->|START streamId + config| O[offscreen]
  T -->|tab audio| O
  O -->|AudioWorklet PCM| A[VAD Segmenter]
  A -->|WAV| ASR[ASR API]
  ASR -->|text| O
  O -->|text| LLM[LLM API]
  LLM -->|translation| O
  O -->|port: SUBTITLE| B
  B -->|VT_SUBTITLE| C[content]
  C -->|Shadow DOM| V[视频画面]
```

## 3. 启动时序

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant Popup
  participant SW as background
  participant Tab
  participant Off as offscreen
  participant API as ASR/LLM

  User->>Popup: 点击“开始翻译”
  Popup->>SW: VT_START { tabId }
  SW->>Tab: chrome.tabCapture.getMediaStreamId({ targetTabId })
  Tab-->>SW: streamId
  SW->>Off: createDocument(offscreen.html)
  SW->>Off: PING（等待脚本就绪）
  SW->>Off: START { tabId, sessionId, streamId, config }
  Off->>Tab: getUserMedia({ chromeMediaSource:'tab', ... })
  Off->>Off: AudioContext + AudioWorklet
  Off->>Off: source → destination（保持可听）
  Off-->>SW: STARTED
  Off-->>SW: STATUS listening
  SW->>Tab: ensureContentScript + VT_SHOW
  SW->>SW: badge = ON

  loop 每 100ms
    Tab-->>Off: PCM block
    Off->>Off: Segmenter.push()
  end

  Off->>API: POST WAV
  API-->>Off: { text }
  Off->>API: POST chat/completions
  API-->>Off: 译文
  Off-->>SW: SUBTITLE
  SW->>Tab: VT_SUBTITLE
```

## 4. 会话状态机

```text
idle
  │ VT_START
  ▼
starting ──失败──> idle（清理 offscreen / badge）
  │ STARTED
  ▼
listening ⇄ voice ⇄ transcribing ⇄ translating
  │
  ├─ VT_STOP / 标签关闭 / 页面跳转 / FATAL
  ▼
stopped（删除会话，关闭 offscreen，多标签页时保留）
```

- 每个标签页最多一个会话；
- 可以同时有多个标签页会话，每个标签页一个 AudioContext；
- `sessionId` 在每次启动时生成，用于丢弃旧会话的延迟消息；
- 会话元数据存 `chrome.storage.session`，Service Worker 休眠后可恢复。

## 5. 消息协议

### 5.1 popup / content → background

| 消息 | 发送方 | 说明 |
| --- | --- | --- |
| `VT_START { tabId }` | popup | 开始捕获当前标签页 |
| `VT_STOP { tabId }` | popup / content | 停止会话 |
| `VT_GET_STATE { tabId }` | popup / content | 查询会话与显示设置 |
| `VT_PING` | background 注入探测 | 判断 content 是否已加载 |
| `VT_OPEN_OPTIONS` | content | 打开设置页 |

### 5.2 background → offscreen

所有消息都带 `target: 'offscreen'`：

| 消息 | 说明 |
| --- | --- |
| `PING` | 检查 offscreen 是否就绪 |
| `START { tabId, sessionId, streamId, config }` | 启动音频会话 |
| `STOP { tabId, sessionId }` | 停止指定会话 |
| `UPDATE_CONFIG { tabId, sessionId, config }` | 运行中更新翻译语言 / 提示词 / VAD |

### 5.3 offscreen → background（长连接 port）

| 消息 | 说明 |
| --- | --- |
| `READY` | offscreen 脚本已加载 |
| `STARTED { tabId, sessionId }` | 音频链路已启动 |
| `STATUS { status, message }` | listening / voice / transcribing / translating |
| `LEVEL { level }` | 0~1 的音量，用于字幕动画 |
| `SUBTITLE { original, translated }` | 最终字幕 |
| `ERROR { message, fatal }` | 可恢复错误（API 失败等） |
| `FATAL { message }` | 音频链路崩溃，会话结束 |
| `STOPPED { tabId, sessionId }` | 已停止 |

### 5.4 background → content

| 消息 | 说明 |
| --- | --- |
| `VT_SHOW { settings }` | 显示字幕层并应用外观设置 |
| `VT_HIDE` | 隐藏并移除字幕层 |
| `VT_SETTINGS { settings }` | 设置页修改后实时更新外观 / 目标语言标签 |
| `VT_SUBTITLE { original, translated }` | 更新字幕 |
| `VT_STATUS { status, message }` | 状态栏 |
| `VT_LEVEL { level }` | 音量条 |
| `VT_ERROR { message, fatal }` | 错误提示 |

> `VT_SHOW` / `VT_SETTINGS` 里的 settings 是 `toDisplaySettings()` 的结果，只有字幕外观和语言标签，**不包含 API Key**。

## 6. 音频链路细节

### 6.1 tabCapture

```js
const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
```

要求：

- 用户刚刚点击扩展（popup 打开即算一次调用）；
- 目标标签页是当前活动标签页；
- 在 Service Worker 中调用，避免 popup 关闭导致生命周期问题。

### 6.2 offscreen 消费 streamId

```js
navigator.mediaDevices.getUserMedia({
  audio: {
    mandatory: {
      chromeMediaSource: 'tab',
      chromeMediaSourceId: streamId
    }
  },
  video: false
});
```

`chromeMediaSource` 是扩展专用约束，普通网页不能这样写。

### 6.3 保持声音可听

`tabCapture` 会把标签页音频从默认输出中“接管”。必须：

```js
source.connect(audioContext.destination);
```

否则用户会听不到视频声音。

### 6.4 AudioWorklet

- `pcm-processor.js` 每 100ms 发一块 `Float32Array`；
- 左右声道取平均，得到单声道；
- 主线程 `Segmenter` 用 RMS / dBFS 判断语音。

### 6.5 断句参数

| 参数 | 默认 | 作用 |
| --- | --- | --- |
| `segmentMinMs` | 2500 | 最短片段，防止把词切碎 |
| `segmentMaxMs` | 7000 | 连续说话强制断句 |
| `silenceMs` | 450 | 连续静音多久切 |
| `vadThresholdDb` | -45 | 低于此值视为静音 |
| `minSpeechRatio` | 0.05 | 有效语音占比过低则丢弃 |

`Segmenter` 预卷 400ms；触发切分的静音块包含在片段里，所以下一段开头不会重复上一段结尾。

### 6.6 WAV

- 16-bit PCM、单声道；
- 采样率使用 `AudioContext.sampleRate`（通常 16kHz，若浏览器未采纳则使用实际值，WAV 头会正确标注）；
- 文件大小约 `采样率 × 2 × 秒数`，7 秒 16kHz 约 224KB，远低于常见 25MB 限制。

## 7. 翻译与队列

每个片段依次执行：

```text
ASR → cleanAsrText → 去重 → LLM → cleanTranslation → SUBTITLE
```

- 用 `AbortController` 在停止时取消请求；
- 待处理片段最多 3 个，超出时丢弃最旧的，避免延迟无限增长；
- 相同文本 2.5 秒内去重（音乐 / 掌声导致的重复）；
- 翻译失败时仍然显示原文，并提示错误；
- 翻译语言 / 提示词修改通过 `UPDATE_CONFIG` 即时生效，不需要重启会话。

## 8. 内容脚本与全屏

- Shadow DOM + `style.textContent`，与网站 CSS 隔离；
- 宿主节点 `position: fixed`，`z-index: 2147483647`；
- 拖动保存为视口百分比，窗口尺寸变化时重新夹取；
- `fullscreenchange` 时把宿主移入 `document.fullscreenElement`；
- 如果全屏元素是 `<video>`，无法覆盖（浏览器只渲染 video 子树），代码会把它留在 document 上，退出全屏后恢复。

## 9. 安全边界

| 数据 | 可见范围 |
| --- | --- |
| API Key | background / offscreen / options（扩展可信上下文） |
| 音频 | offscreen 内存 + 用户配置的 ASR |
| 识别文本 | offscreen 内存 + 用户配置的 LLM |
| 显示设置 | content script（无 Key） |
| 字幕 | 当前网页 DOM（Shadow DOM） |

- 无远程脚本、无 `eval`、无 `innerHTML`；
- CSP：`script-src 'self'; object-src 'self'`；
- 所有 API 地址都来自用户设置，插件不内置代理。

## 10. 二次开发方向

### 增加一个 ASR 服务商

如果兼容 OpenAI `audio/transcriptions`：只需在 `shared/config.js` 的 `ASR_PRESETS` 增加预设，无需改代码。

不兼容时：在 `shared/api.js` 的 `transcribeAudio()` 里根据配置增加适配分支，或新增 `transcribeXxx()`。

### 增加一个翻译服务商

兼容 `chat/completions`：在 `LLM_PRESETS` 加预设即可。

### 改成流式字幕

当前是“片段级”实时（3~10 秒延迟）。若要逐字实时：

1. 换成支持 WebSocket 的流式 ASR；
2. 在 offscreen 建立 WebSocket，把 PCM 直接推流；
3. 把 partial 结果通过 `STATUS`/`SUBTITLE` 发给 content；
4. 翻译可以等断句后做，或使用流式 LLM。

### 增加术语表

已有“识别提示词”和“翻译偏好”。要做结构化术语表，可在 `shared/config.js` 增加数组，拼进 `buildTranslationMessages()` 的 system prompt。

## 11. 测试策略

- `tools/test-audio.mjs`：纯函数测试，覆盖 VAD 断句、低语音丢弃、强制切分、WAV 头；
- `tools/test-api.mjs`：对 mock server 验证 multipart、JSON、错误映射、文本清洗；
- `tools/check.mjs`：manifest 引用、JS 语法、HTML CSP；
- 手动端到端：测试页 + mock API + 真实 `tabCapture`，验证字幕、停止、错误恢复、全屏。

## 12. 性能与成本

- 每个片段 = 1 次 ASR + 1 次 LLM；
- 默认 7 秒上限，一分钟约 8~20 次请求（取决于停顿）；
- 背景音乐多、噪声大时请求更多；调高 `vadThresholdDb`、`minSpeechRatio` 可减少无效请求；
- 字幕层只在运行时注入，停止后从 DOM 移除。
