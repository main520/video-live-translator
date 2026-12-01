# Chrome Web Store / Microsoft Edge Add-ons 上架检查清单

> 说明：本清单帮助你把项目整理成符合 **Manifest V3** 和两家商店常见要求的提交包。
> 是否通过审核由平台决定，尤其 `tabCapture`、`offscreen`、`<all_urls>` 属于敏感权限，
> 需要在商店表单里给出真实、具体、可验证的用途说明。**不能保证一定过审。**

## 1. 当前包已经满足的规范

- [x] `manifest_version: 3`
- [x] 无远程 JavaScript、无 `eval`、无 `new Function`
- [x] 所有脚本随包分发；CSP 为 `script-src 'self'; object-src 'self'`
- [x] 无内联 `<script>`、无内联事件处理器
- [x] 权限最小化到功能所需：`tabCapture`、`offscreen`、`storage`、`scripting`、`activeTab`
- [x] 用户点击扩展后才开始捕获；不在后台偷偷录音
- [x] 有隐私政策模板（`PRIVACY.md`）
- [x] 有图标：16 / 32 / 48 / 128
- [x] 有设置页、错误提示、停止按钮
- [x] 不收集分析数据、不包含广告 SDK
- [x] `minimum_chrome_version: 116`（`offscreen` + 新 `getMediaStreamId` 所需）

## 2. 提交前必须改的内容

- [ ] 把 `PRIVACY.md` 部署到公开 HTTPS 页面，拿到 URL。
- [ ] 把隐私政策里的 `<仓库 URL>`、`<联系邮箱>` 替换成真实信息。
- [ ] 准备商店截图（Chrome 推荐 1280×800 或 640×400）。
- [ ] 准备 128×128 商店图标（可直接用 `icons/icon128.png`）。
- [ ] 写商店描述，明确“需要用户自备 API Key”。
- [ ] 确认版本号：修改 `manifest.json` 的 `version`。
- [ ] 运行 `node tools/check.mjs` 和两个测试脚本。
- [ ] 运行 `npm run package`，用生成的 zip 提交。
- [ ] 在 Chrome 和 Edge 各做一次真实视频回归（至少一个网站）。

## 3. 商店文案建议

### 简短描述（不超过 132 字符）

> 捕获当前标签页视频声音，调用语音识别与大模型 API，实时生成双语字幕。支持 Chrome / Edge，数据只发送到你配置的接口。

### 详细描述

```text
视频实时翻译字幕会在当前网页上叠加双语字幕：

1. 捕获当前标签页的音频（不录屏、不访问麦克风）；
2. 调用你配置的 OpenAI 兼容语音识别接口，把语音转成文字；
3. 调用你配置的大模型接口翻译成目标语言；
4. 把原文和译文显示在视频画面上。

特点：
- 支持任意 HTML5 视频网页；
- 语音识别与翻译服务可分别配置；
- 支持 OpenAI、Groq、硅基流动、DeepSeek、Ollama 等兼容接口；
- 字幕可拖动、可调字号、可显示/隐藏原文；
- 无开发者服务器、无统计、无广告；
- API Key 只保存在本机浏览器。

使用前需要在设置页填写你自己的语音识别与大模型 API 接口和 Key。
本扩展不提供 API Key，也不代付 API 费用。
```

### 权限用途说明（可直接填商店表单）

**tabCapture**

> Capture the audio of the active tab after the user clicks the extension, so it can be transcribed and translated into subtitles. Audio is never captured in the background without a user action.

**offscreen**

> Run a hidden extension document that hosts Web Audio and getUserMedia. Manifest V3 service workers have no DOM or AudioContext, so this is required to process tab audio.

**storage**

> Store the user's API endpoint, model, API key, subtitle appearance and segmentation preferences locally. API keys are not synced or sent to the developer.

**scripting**

> Inject the subtitle content script into tabs that were already open before the extension was installed or updated. No page content is read.

**activeTab**

> Limit access to the tab the user explicitly invokes the extension on.

**host permissions (`http://*/*`, `https://*/*`)**

> The extension must display subtitles on arbitrary video websites chosen by the user, and must be able to call the user-configured speech-recognition and LLM API endpoints (which can be any HTTPS domain). It does not read page content, cookies, passwords, or browsing history.

## 4. 隐私问卷怎么填

不同商店的表单措辞不同，原则是**如实披露**：

- 是否收集数据：开发者不收集；但扩展会把音频/文本发送到**用户自己配置的第三方接口**。
- 数据类型：
  - **Website content**：当前标签页的音频、识别文本（仅用于识别/翻译）。
  - **Authentication information**：用户填写的 API Key（仅本地存储，用于调用其自己的接口）。
- 是否出售数据：否。
- 是否用于广告/信用/贷款：否。
- 是否用于与核心功能无关的用途：否。
- 传输是否加密：取决于用户填写的接口；建议在设置页使用 HTTPS。插件默认示例均为 HTTPS（Ollama 本地地址除外）。
- 数据保留：开发者不保留；音频只在内存中数秒，字幕不持久化。

> 如果你不确定某个选项，按“数据会离开设备到用户配置的第三方”来保守披露，并在隐私政策中写清楚。

## 5. 审核风险与应对

| 风险 | 说明 | 应对 |
| --- | --- | --- |
| 敏感权限 `tabCapture` | 商店会重点审查录音类扩展 | 描述里强调“用户点击后才捕获当前标签页、不访问麦克风、不录屏” |
| 广泛 host 权限 | 任意视频网站 + 任意 API 域名 | 解释“通用视频网站”和“用户自定义接口”是核心功能；提供隐私政策 |
| `offscreen` | 可能被问为什么需要隐藏页面 | 说明 MV3 SW 没有 DOM/AudioContext |
| 需要 API Key | 审核员可能无法直接体验 | 提供详细测试说明；如平台允许，提供临时测试 Key；或录制演示视频 |
| 无开发者服务器 | 审核员无法看到后端 | 在描述中说明“BYOK（Bring Your Own Key）”模式 |
| 远程代码 | 无 | 不要引入 CDN 脚本、远程配置、动态 `import()` URL |

### 给审核员的测试说明（可放在“审核备注”）

```text
The extension is BYOK (bring your own key). To test:

1. Open the options page.
2. Set the ASR endpoint to any OpenAI-compatible /audio/transcriptions endpoint,
   and the LLM endpoint to any OpenAI-compatible /chat/completions endpoint.
3. Enter the corresponding API keys.
4. Open a page with HTML5 audio/video, play it, click the extension icon, then
   click "开始翻译".

For a local, no-key test, the repository includes a mock API and a test page:
  node tools/mock-api.mjs
  python3 -m http.server 8899 --directory tools/test-page
Then use http://127.0.0.1:8787/v1/... endpoints and any API key.

Audio is captured only after the user clicks the extension and starts a session.
Subtitles are rendered in a Shadow DOM overlay; no page content is read.
```

## 6. Chrome Web Store 提交流程

1. 注册 Chrome Web Store 开发者账号（需支付一次性费用）。
2. 进入 Developer Dashboard → New item → 上传 zip。
3. 填写名称、简短描述、详细描述、分类（Productivity / Accessibility）。
4. 上传 128×128 图标和至少 1 张截图（1280×800 或 640×400）。
5. 填写隐私政策 URL。
6. 完成隐私问卷（Data usage）。
7. 填写权限用途（Permission justification）。
8. 选择可见性、发行地区。
9. 提交审核。
10. 审核通过后，用户可一键安装。

## 7. Microsoft Edge Add-ons 提交流程

1. 注册 Microsoft Partner Center。
2. 新建 Edge 扩展提交，上传**同一个 zip**。
3. 填写商店信息、隐私政策 URL、支持联系方式。
4. 上传截图、图标。
5. 提交审核。
6. Edge 使用 Chromium 扩展 API，通常无需改代码；如果 Edge 校验对 `minimum_chrome_version` 有意见，可移除该字段，但要在描述中注明需要 Edge 116+。

## 8. 打包命令

```bash
npm run package
```

产物：

```text
dist/video-live-translator/             # 加载已解压
dist/video-live-translator-1.0.0.zip    # 商店上传 / 分发
```

zip 只包含运行所需文件、README.txt、PRIVACY、LICENSE 和安装说明，不包含 `tools/`、`docs/`、测试音频、mock 服务。

## 9. 提交后自检

- [ ] 在干净的新浏览器配置文件中安装，首次打开设置页正常。
- [ ] 不填 Key 时开始按钮给出明确提示，不会静默失败。
- [ ] 填错 Key 时显示可理解的错误，不泄露 Key。
- [ ] 开始后标签页仍有声音。
- [ ] 停止后音频处理页面关闭、字幕消失、tabCapture 指示器消失。
- [ ] 关闭标签页 / 跳转页面后不残留会话。
- [ ] 全屏（播放器容器）时字幕可见。
- [ ] 深色 / 浅色系统主题下 UI 可读。
- [ ] 商店描述、隐私政策、权限说明一致。
