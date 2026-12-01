# 视频实时翻译字幕 · Video Live Translator

> 源码仓库：<https://github.com/main520/video-live-translator>

一个基于 **Manifest V3** 的 Chrome / Edge 浏览器扩展：捕获当前标签页的视频声音，调用**语音识别 API** 转成文字，再调用**大模型 API** 翻译，最后把双语字幕实时覆盖在视频画面上。

> 同一套源码同时适用于 Chrome 和 Edge（两者都是 Chromium 内核，扩展 API 一致）。
> 不上传数据到开发者服务器，不需要注册账号，API Key 由你自己填写。

![字幕效果](docs/screenshots/store-1280x800.png)

<p align="center">
  <img src="docs/screenshots/popup.png" alt="插件弹窗" width="380" />
</p>

## 目录

- [功能特性](#功能特性)
- [工作原理](#工作原理)
- [直接使用（安装）](#直接使用安装)
- [配置 API](#配置-api)
- [使用方法](#使用方法)
- [本地零成本测试](#本地零成本测试)
- [项目结构](#项目结构)
- [源码阅读顺序](#源码阅读顺序)
- [关键实现说明](#关键实现说明)
- [权限与隐私](#权限与隐私)
- [开发与调试](#开发与调试)
- [打包与上架](#打包与上架)
- [已知限制](#已知限制)
- [常见问题](#常见问题)
- [License](#license)

## 功能特性

- **实时双语字幕**：原文 + 译文同时显示，译文为主、原文为辅，可关闭原文。
- **任意网页视频**：YouTube、Bilibili、Coursera、Udemy、网课、本地 HTML5 播放器等，只要声音在标签页里。
- **标签页音频捕获**：使用 `chrome.tabCapture`，只捕获当前标签页，不监听麦克风、不录屏。
- **VAD 智能断句**：按音量自动切成 2.5～7 秒的片段，在静音处下刀，减少把单词切断。
- **WAV 上传**：AudioWorklet 采集 PCM，前端编码为 16-bit WAV，兼容 OpenAI Whisper、Groq、硅基流动等接口。
- **两家 API 独立配置**：语音识别和翻译可以用不同服务商，只要兼容 OpenAI 协议。
- **大模型翻译**：支持 DeepSeek、OpenAI、硅基流动、Ollama、LM Studio 等 `/chat/completions` 接口。
- **字幕可拖动**：鼠标拖动位置、双击复位，位置会记住；全屏时自动把字幕层移入全屏容器。
- **音量动画 / 状态提示**：一眼看出插件是否在收音、识别、翻译。
- **错误可见**：API Key 错误、额度不足、网络失败都会直接显示在字幕条和弹窗里。
- **隐私优先**：无统计、无远程代码、无开发者服务器；API Key 不进入网页内容脚本。
- **纯源码、无构建依赖**：没有 webpack / React，加载文件夹即可运行，适合学习 MV3。

## 工作原理

```mermaid
sequenceDiagram
  participant P as popup（用户点击）
  participant B as background（Service Worker）
  participant T as 当前标签页
  participant O as offscreen（音频处理）
  participant A as ASR API
  participant L as LLM API
  participant C as content（字幕层）

  P->>B: VT_START { tabId }
  B->>T: chrome.tabCapture.getMediaStreamId
  T-->>B: streamId
  B->>O: START { streamId, config }
  O->>T: getUserMedia(tab audio)
  O->>O: AudioWorklet 采集 PCM → VAD 断句 → WAV
  O->>A: POST /audio/transcriptions (WAV)
  A-->>O: { text }
  O->>L: POST /chat/completions
  L-->>O: 译文
  O-->>B: SUBTITLE { original, translated }
  B-->>C: VT_SUBTITLE
  C->>C: Shadow DOM 覆盖显示字幕
```

更细的模块职责、消息协议和并发处理见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 直接使用（安装）

源码仓库：<https://github.com/main520/video-live-translator>

也可以先克隆源码，再加载项目根目录：

```bash
git clone https://github.com/main520/video-live-translator.git
```

Chrome / Edge 出于安全策略，**不允许普通用户直接双击安装第三方 `.crx`**。官方支持的“直接使用”方式是：

1. 下载 / 解压 `dist/video-live-translator-1.0.0.zip`（或直接使用 `dist/video-live-translator/` 文件夹）。
2. 把文件夹放到一个固定位置，不要删除。
3. 打开扩展管理页：
   - Chrome：`chrome://extensions`
   - Edge：`edge://extensions`
4. 打开右上角（Edge 在左侧）的 **开发者模式**。
5. 点击 **加载已解压的扩展程序**，选择 `video-live-translator` 文件夹。
6. 点击浏览器工具栏里的插件图标 → **开始翻译**。

> 发布到 Chrome Web Store / Microsoft Edge Add-ons 后，用户就可以一键安装，不再需要开发者模式。上架流程见 [docs/STORE-CHECKLIST.md](docs/STORE-CHECKLIST.md)。

安装后首次打开设置页，按下一节填写接口。弹窗里的“全部设置”也可以随时打开设置。

## 配置 API

插件需要两个 **OpenAI 兼容** 接口：

### 1. 语音识别（ASR）

| 项目 | 值 |
| --- | --- |
| 协议 | `POST multipart/form-data`，返回 JSON 里的 `text` |
| 接口示例 | `https://api.openai.com/v1/audio/transcriptions` |
| 模型示例 | `whisper-1`、`whisper-large-v3-turbo`、`FunAudioLLM/SenseVoiceSmall` |
| Key | 云端服务必填；本地 / 自建服务可留空 |

常见服务商：

| 服务商 | 接口地址 | 模型 |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1/audio/transcriptions` | `whisper-1`（也支持 `gpt-4o-mini-transcribe`） |
| Groq | `https://api.groq.com/openai/v1/audio/transcriptions` | `whisper-large-v3-turbo` |
| 硅基流动 | `https://api.siliconflow.cn/v1/audio/transcriptions` | `FunAudioLLM/SenseVoiceSmall` |
| 自建 Whisper | 你的 OpenAI 兼容地址 | 你的模型名 |

> 识别语言建议先选“自动检测”。部分服务商不支持 `language` 或 `prompt` 参数，插件只在填写后才发送，留空即可。

### 2. 大模型翻译（LLM）

| 项目 | 值 |
| --- | --- |
| 协议 | `POST application/json`，OpenAI `chat/completions` |
| 接口示例 | `https://api.deepseek.com/chat/completions` |
| 模型示例 | `deepseek-chat`、`gpt-4o-mini`、`qwen2.5:7b` |
| Key | 云端服务必填；Ollama 可留空 |

常见服务商：

| 服务商 | 接口地址 | 模型 |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/chat/completions` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1/chat/completions` | `gpt-4o-mini` |
| 硅基流动 | `https://api.siliconflow.cn/v1/chat/completions` | `Qwen/Qwen2.5-7B-Instruct` |
| Ollama | `http://127.0.0.1:11434/v1/chat/completions` | `qwen2.5:7b` |

Ollama 默认可能拒绝扩展的 `chrome-extension://` Origin，启动前设置：

```bash
OLLAMA_ORIGINS='*' ollama serve
```

### 填写步骤

1. 打开插件设置页。
2. 选择服务商预设，或直接填完整 URL + 模型名。
3. 填 API Key；本地服务可留空。
4. 目标语言可以选预设，也可以直接输入“粤语”等自定义语言。
5. 点 **测试翻译** 验证翻译接口。
6. 点 **保存设置**。

> 云端接口请使用 `https://`。如果填 `http://`，API Key 和音频会以明文经过网络。

## 使用方法

1. 打开有声音的视频网页并播放。
2. 点击工具栏里的插件图标。
3. 选择目标语言，点 **开始翻译**。
4. 约 3～10 秒后出现第一条字幕；之后会随着说话持续更新。
5. 拖动字幕顶部可以移动位置，双击顶部复位。
6. 点字幕右侧 `✕` 或弹窗里的 **停止翻译** 结束；标签页关闭 / 跳转也会自动停止。

**音频会继续从扬声器播放**：`tabCapture` 会接管标签页声音，插件在 offscreen 里把音频重新接回 `AudioContext.destination`，不会让视频静音。

## 本地零成本测试

项目自带：

- `tools/mock-api.mjs`：假的 ASR + 翻译服务，不解析音频，按顺序返回固定句子；
- `tools/test-page/`：30 秒英文旁白的测试页；
- `tools/test-audio.mjs` / `tools/test-api.mjs`：单元测试。

启动：

```bash
cd video-live-translator

# 终端 1：启动 mock API
node tools/mock-api.mjs

# 终端 2：启动测试页
python3 -m http.server 8899 --directory tools/test-page
```

打开 <http://127.0.0.1:8899/>，在插件设置里填：

```text
ASR 接口：http://127.0.0.1:8787/v1/audio/transcriptions
ASR 模型：mock-whisper
LLM 接口：http://127.0.0.1:8787/v1/chat/completions
LLM 模型：mock-translator
API Key：mock（本地服务可留空）
```

播放测试音频 → 点击插件 → 开始翻译。Mock 会返回固定句子，字幕内容与真实语音不完全对应，这是正常的；换成真实 ASR 后就准确了。

运行测试：

```bash
node tools/check.mjs        # manifest / 语法 / CSP 静态检查
node tools/test-audio.mjs   # VAD 断句 + WAV 编码单元测试
node tools/test-api.mjs     # 需要 mock API 正在运行
```

## 项目结构

```text
video-live-translator/
├── manifest.json            # MV3 清单：权限、入口、CSP
├── background.js            # Service Worker：会话管理、tabCapture、消息路由
├── offscreen.html/.js       # 后台音频处理：getUserMedia、AudioWorklet、ASR/LLM 队列
├── pcm-processor.js         # AudioWorklet：多声道混单声道，每 100ms 发一块 PCM
├── content.js               # 网页字幕层：Shadow DOM、拖动、全屏、错误提示
├── popup.html/.css/.js      # 工具栏弹窗：开始/停止、快捷设置
├── options.html/.css/.js    # 设置页：API、字幕外观、断句调优、测试
├── shared/
│   ├── config.js            # 默认配置、预设、storage 读写、校验
│   ├── api.js               # ASR / LLM 请求、超时、错误映射、文本清洗
│   └── audio.js             # 纯函数：RMS、VAD 断句状态机、WAV 编码
├── icons/                   # 16/32/48/128 图标
├── docs/
│   ├── ARCHITECTURE.md      # 架构、消息协议、设计取舍
│   ├── STORE-CHECKLIST.md   # Chrome / Edge 上架检查清单
│   ├── DEVELOPMENT.md       # 调试与二次开发
│   └── screenshots/
├── tools/
│   ├── mock-api.mjs         # 本地 mock API
│   ├── test-page/           # 本地测试页 + 旁白音频
│   ├── test-audio.mjs
│   ├── test-api.mjs
│   ├── check.mjs
│   ├── package.mjs
│   └── make-icons.py
├── dist/                    # 打包产物（运行 npm run package 生成）
├── PRIVACY.md
├── LICENSE
└── README.md
```

## 源码阅读顺序

建议按这个顺序读，每条链路都能单独理解：

1. `manifest.json`：先看权限和入口，理解 MV3 的组成。
2. `shared/config.js`：配置结构、预设、如何避免把 Key 发给网页。
3. `popup.js`：用户点击“开始”后只把 `tabId` 发给后台。
4. `background.js`：`tabCapture.getMediaStreamId` → 创建 offscreen → 维护会话。
5. `offscreen.js`：`getUserMedia` → AudioWorklet → 断句 → 调用 API。
6. `pcm-processor.js` + `shared/audio.js`：PCM、VAD、WAV 的细节。
7. `shared/api.js`：OpenAI 兼容协议、超时、错误提示。
8. `content.js`：Shadow DOM 字幕层、拖动、全屏重挂载。
9. `options.js`：设置页与“测试翻译”。

## 关键实现说明

### 为什么需要 offscreen 文档？

MV3 的 Service Worker 没有 DOM，也没有 `AudioContext` / `getUserMedia`。`chrome.offscreen` 允许扩展创建一个隐藏的扩展页面，专门做音频处理。

### 为什么用 AudioWorklet，而不是 MediaRecorder？

- `MediaRecorder` 分段容易丢 WebM 头，且不是所有 ASR 服务商都支持 WebM；
- AudioWorklet 能拿到原始 PCM，自己编码 WAV，兼容性最好；
- 可以在音频线程里稳定地按 100ms 切块，方便做 VAD。

### VAD 断句逻辑

`shared/audio.js` 的 `Segmenter`：

- 每 100ms 计算一次 RMS / dBFS；
- 低于阈值视为静音；
- 检测到语音后保留最近 400ms 作为预卷，避免第一个字被切掉；
- 连续静音达到 `silenceMs` 且片段不短于 `segmentMinMs` 时断句；
- 连续说话达到 `segmentMaxMs` 时强制断句；
- 有效语音占比低于 `minSpeechRatio` 的片段直接丢弃，避免把纯音乐送去识别。

### 字幕如何覆盖全屏视频？

监听 `fullscreenchange`，把字幕宿主节点移动到 `document.fullscreenElement` 里面。大多数网站（YouTube、Bilibili 等）全屏的是播放器容器 `<div>`，因此有效。

如果网站直接让 `<video>` 元素全屏，浏览器只渲染 video 子树，任何 DOM 都无法覆盖。这是浏览器限制，不是插件 bug；请使用网站的“网页全屏 / 剧场模式”。

### 为什么翻译语言改了能立即生效？

设置保存后 `chrome.storage.onChanged` 通知 background，background 把新的运行时配置发给正在运行的 offscreen 会话（`UPDATE_CONFIG`），下一段字幕就会用新语言。API Key 不会经过 content script。

### 会话隔离

每次开始生成一个 `sessionId`，offscreen 的所有消息都带上它。快速停止 / 重新开始时，旧会话的延迟消息会被 background 丢弃，避免把旧字幕或旧错误写到新会话里。

## 权限与隐私

| 权限 | 用途 |
| --- | --- |
| `tabCapture` | 捕获当前标签页音频（必须由用户点击扩展触发） |
| `offscreen` | 在隐藏页面里运行 Web Audio / getUserMedia |
| `storage` | 保存 API 配置、字幕位置、会话状态 |
| `scripting` | 在扩展安装前已打开的页面上补注入字幕层 |
| `activeTab` | 配合用户点击，限制对当前标签页的访问 |
| `host_permissions` | 在任意视频网站显示字幕；请求你配置的 API 域名 |

**数据流**：

- 标签页音频 → 你配置的 ASR 接口；
- 识别文本 → 你配置的 LLM 接口；
- 字幕 → 当前网页的 Shadow DOM；
- API Key → `chrome.storage.local`（本机，不云同步），不进入网页。

插件没有开发者服务器、没有统计、没有远程代码。完整说明见 [PRIVACY.md](PRIVACY.md)。

## 开发与调试

### 加载源码

直接加载项目根目录（包含 `manifest.json`）即可，不需要构建：

1. `chrome://extensions` / `edge://extensions`
2. 开发者模式
3. 加载已解压的扩展程序 → 选择项目根目录

修改代码后点扩展卡片上的“重新加载”，并**刷新视频页面**（content script 需要重新注入）。

### 调试位置

- **Service Worker**：扩展管理页 → 点击“Service Worker”链接；
- **offscreen**：扩展管理页 → 找到 `offscreen.html` → 检查视图；
- **content script**：视频页 F12 → Console（它运行在隔离世界，页面 JS 不能直接访问它的变量）；
- **popup**：右键插件图标 → 检查弹出内容；
- **设置页**：直接 F12。

### 常见开发问题

- `getMediaStreamId` 报 “Extension has not been invoked”：必须由用户点击扩展图标触发，不能在 DevTools 里直接调用；
- `getUserMedia` 报错：streamId 过期，或 offscreen 创建失败；
- 没有字幕但状态在“聆听”：看 mock/server 是否收到请求，检查 VAD 阈值和标签页是否静音；
- 本地 Ollama 403 / CORS：设置 `OLLAMA_ORIGINS=*`；
- 修改后行为没变：重新加载扩展 + 刷新页面。

更完整的调试方法见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

## 打包与上架

```bash
npm run package
```

产物：

- `dist/video-live-translator/`：可直接“加载已解压”的目录；
- `dist/video-live-translator-1.0.0.zip`：分发包（解压后加载文件夹）。

上架：

- Chrome Web Store：上传 zip，填写隐私政策 URL、权限用途、截图；
- Microsoft Edge Add-ons：上传同一个 zip，流程类似；
- 详细检查清单和权限说明模板见 [docs/STORE-CHECKLIST.md](docs/STORE-CHECKLIST.md)。

> “符合规范”指代码使用 MV3、无远程代码、权限声明完整；**是否通过商店审核由平台决定**，尤其 `tabCapture` / `<all_urls>` 属于敏感权限，需要在描述里写清楚用途。

## 已知限制

- **原生 `<video>` 全屏**无法覆盖字幕（浏览器限制），请用网页全屏。
- **DRM 视频**（Netflix 等）可能捕获不到声音。
- **标签页静音 / 系统音量为 0** 时没有音频可识别。
- 语音识别按片段上传，**延迟约 3～10 秒**，不是逐字实时。
- 背景音乐、多人抢话、强噪声会影响断句和识别准确率。
- 每段单独翻译，缺少跨句上下文；人名 / 术语可通过设置里的“识别提示词”和“翻译偏好”改善。
- 需要 ASR 接受 WAV `multipart/form-data`；Azure OpenAI 等非标准路径需要自行加适配。
- API Key 明文保存在本机 `chrome.storage.local`，共用电脑时请注意。
- 浏览器内部页面（`chrome://`、`edge://`、扩展商店）不能注入字幕。

## 常见问题

**Q：为什么点击开始后没有声音了？**  
A：正常实现会把音频接回扬声器。如果没有声音，检查标签页是否被静音，或重新开始一次；也看 offscreen 是否有报错。

**Q：为什么一直没有字幕？**  
A：先看弹窗/字幕条是否显示错误；再看 ASR 接口是否收到请求。若状态一直是“聆听”，可能是 VAD 阈值过高（环境太安静）或音频没在播放。把阈值调低（如 -50）试试。

**Q：可以用本地模型吗？**  
A：可以。ASR 用兼容 OpenAI 的本地 Whisper 服务；翻译用 Ollama / LM Studio 的 `/v1/chat/completions`。本地地址允许不填 Key。

**Q：会上传我的视频画面吗？**  
A：不会。只捕获音频，不截屏、不录屏、不访问摄像头。

**Q：为什么字幕在全屏时不见了？**  
A：网站直接让 `<video>` 全屏时，浏览器不允许 DOM 覆盖。请用网站播放器里的“网页全屏 / 剧场模式”。

**Q：可以同时翻译多个标签页吗？**  
A：可以，每个标签页有独立会话；但每个会话都会独立调用 API，注意费用。

## License

[MIT](LICENSE)
