# 开发与调试指南

## 1. 环境要求

- Chrome 116+ 或 Edge 116+（需要 `chrome.offscreen` 与 `tabCapture.getMediaStreamId({targetTabId})`）
- Node.js 18+（只用于本地 mock / 单元测试 / 打包；扩展本身不需要构建）
- Python 3（可选，用于启动静态测试页；也可以用任何静态服务器）
- 不需要 npm install，项目没有第三方运行时依赖

## 2. 加载扩展

1. Chrome：`chrome://extensions`；Edge：`edge://extensions`
2. 打开 **开发者模式**
3. **加载已解压的扩展程序**
4. 选择项目根目录（含 `manifest.json`）
5. 首次安装会自动打开设置页

修改代码后的标准动作：

```text
扩展管理页点“重新加载” → 视频页按 Ctrl/Cmd+R 刷新 → 再点扩展
```

content script 不会热更新；不刷新页面可能仍运行旧脚本。

## 3. 本地 mock 联调

```bash
# 终端 1
node tools/mock-api.mjs

# 终端 2
python3 -m http.server 8899 --directory tools/test-page
```

打开 <http://127.0.0.1:8899/>，设置页填：

```text
ASR: http://127.0.0.1:8787/v1/audio/transcriptions
model: mock-whisper
LLM: http://127.0.0.1:8787/v1/chat/completions
model: mock-translator
Key: mock
```

Mock 不解析音频，按顺序返回固定句子，用来验证：

- `tabCapture` 是否能拿到音频；
- AudioWorklet 是否持续产出 PCM；
- VAD 是否断句；
- WAV 是否能上传；
- 翻译请求和字幕层是否工作；
- 停止 / 重启 / 错误处理是否正常。

Mock 日志会打印 WAV 采样率、时长、识别文本、翻译目标语言，便于排查。

## 4. 调试位置

| 位置 | 打开方式 | 看什么 |
| --- | --- | --- |
| Service Worker | 扩展管理页 → “Service Worker” | 会话状态、tabCapture、消息路由 |
| offscreen | 扩展管理页 → `offscreen.html` → 检查视图 | AudioContext、getUserMedia、ASR/LLM 请求 |
| content script | 视频页 F12 → Console | 字幕 DOM、Shadow DOM、页面错误 |
| popup | 右键扩展图标 → 检查弹出内容 | 按钮状态、错误提示 |
| options | 设置页 F12 | 表单、保存、测试翻译 |
| chrome://extensions | 扩展卡片 → 错误按钮 | manifest / CSP / 加载错误 |

### 查看 offscreen

扩展管理页里，`offscreen.html` 通常显示为“检查视图”链接。点开后可：

```js
// 在 offscreen 的 Console 里
document.querySelectorAll('audio, video').length
```

注意：offscreen 只在会话运行期间存在，停止后会自动关闭，链接也会消失。

### 调试 tabCapture 的限制

`getMediaStreamId` 要求：

- 扩展刚被用户点击过（打开 popup 算）；
- 目标是当前活动标签页；
- 调用发生在扩展上下文（background / popup / offscreen 页面），不能在网页 Console 里直接调用。

因此不能简单地在 DevTools 里 `await chrome.tabCapture.getMediaStreamId(...)` 来复现；要通过点击扩展触发。

## 5. 测试

```bash
# 静态检查
node tools/check.mjs

# 断句 / WAV 单元测试（不需要浏览器）
node tools/test-audio.mjs

# API 协议测试（需要 mock server 运行）
node tools/test-api.mjs
```

手动端到端清单：

- [ ] 播放测试页，开始翻译，10 秒内出现字幕
- [ ] 字幕原文 / 译文都正确显示
- [ ] 切换目标语言，下一段字幕使用新语言
- [ ] 拖动字幕，刷新页面后位置保留；双击复位
- [ ] 播放器容器全屏，字幕仍然可见
- [ ] 点字幕 `✕` 或弹窗“停止”，字幕消失、offscreen 关闭
- [ ] 关闭标签页，后台会话清理
- [ ] 填错 ASR 地址，字幕条弹出 404 错误；恢复后错误消失
- [ ] 关闭浏览器再打开，没有残留会话

## 6. 代码约定

- 扩展页面全部使用 **ES Module**；content script 用 IIFE（避免页面模块冲突）。
- 所有网络请求集中在 `shared/api.js`，不要在 UI 里直接 `fetch`。
- 所有配置读写集中在 `shared/config.js`，不要散落 `chrome.storage.local.get`。
- 不要把 API Key 放进 `toDisplaySettings()` 或发给 content script 的消息。
- 新增用户可见文案用中文；代码注释可用中文，标识符用英文。
- 新增权限前先问：能否用现有权限实现？商店对敏感权限审核很严格。
- 不要引入 CDN / 远程脚本；MV3 CSP 会阻止，商店也会拒绝。

## 7. 增加服务商

### 兼容 OpenAI 的 ASR

编辑 `shared/config.js`：

```js
export const ASR_PRESETS = [
  // ...
  {
    id: 'my-asr',
    label: '我的 ASR',
    endpoint: 'https://api.example.com/v1/audio/transcriptions',
    model: 'my-whisper',
    hint: '需要 my-asr 的 API Key。'
  }
];
```

设置页会自动出现该预设。只要服务端接受：

```text
POST multipart/form-data
file=audio.wav
model=...
language=...（可选）
prompt=...（可选）
Authorization: Bearer <key>
```

并返回 `{"text": "..."}` 即可。

### 兼容 OpenAI 的 LLM

在 `LLM_PRESETS` 增加：

```js
{
  id: 'my-llm',
  label: '我的大模型',
  endpoint: 'https://api.example.com/v1/chat/completions',
  model: 'my-model',
  hint: 'OpenAI 兼容 /chat/completions。'
}
```

### 不兼容的接口

在 `shared/api.js` 里新增适配函数，例如：

```js
export async function transcribeMyService(settings, audioBlob, signal) {
  const form = new FormData();
  form.append('audio', audioBlob, 'audio.wav');
  // ... 你的协议
  const data = await requestJson(endpoint, { ... });
  return cleanAsrText(data.result.text);
}
```

然后在 `offscreen.js` 的 `processSegment()` 里按配置选择函数。

## 8. 修改音频参数

- `pcm-processor.js` 的 `chunkMs` 默认 100ms，和 `shared/audio.js` 的 `BLOCK_MS` 必须一致；
- 改采样率：`offscreen.js` 的 `new AudioContext({ sampleRate: 16000 })`，WAV 头会自动使用实际采样率；
- 改 VAD 算法：只改 `shared/audio.js` 的 `Segmenter`，然后用 `tools/test-audio.mjs` 回归；
- 改片段长度：优先改设置页参数，不要硬编码。

## 9. 打包

```bash
npm run package
```

`tools/package.mjs` 会：

- 清理 `dist/video-live-translator/`；
- 复制运行所需文件；
- 生成 `INSTALL.txt`；
- 调用系统 `zip` 生成 `dist/video-live-translator-1.0.0.zip`。

macOS / Linux 自带 `zip`；Windows 可在 Git Bash / WSL 中运行，或手动压缩 `dist/video-live-translator/` 文件夹。

## 10. 常见问题

**Q：修改 background.js 后没生效？**  
A：扩展管理页点“重新加载”；Service Worker 会重启。

**Q：修改 content.js 后页面没变化？**  
A：刷新视频页面。声明式 content script 只在页面加载时注入。

**Q：offscreen 创建失败？**  
A：确认 Chrome/Edge 版本 ≥ 116；看扩展管理页的错误；确认 manifest 有 `offscreen` 权限。

**Q：`getUserMedia` 报 `InvalidStateError` / `NotAllowedError`？**  
A：streamId 过期或不是 tab 类型。确保 `getMediaStreamId` 后尽快 `START`，并只使用一次。

**Q：没有字幕但 mock 没收到请求？**  
A：看 offscreen 是否在运行；看 VAD 是否一直判定静音；把 `vadThresholdDb` 调到 -55 试试；确认标签页没有静音。

**Q：Ollama 返回 403？**  
A：设置 `OLLAMA_ORIGINS=*` 后重启 Ollama；确认地址是 `http://127.0.0.1:11434/v1/chat/completions`。

**Q：Chrome 商店说远程代码？**  
A：检查是否引入了 CDN、远程 `import()`、`eval`、`new Function`、远程 `script src`。本项目默认没有。

**Q：字幕在原生 video 全屏看不到？**  
A：浏览器限制。改用网站播放器的“网页全屏 / 剧场模式”，或在 README 的已知限制中说明。
