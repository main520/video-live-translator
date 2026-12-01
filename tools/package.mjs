/**
 * tools/package.mjs — 生成可直接“加载解压缩扩展”的目录 + zip。
 *
 * 产物：
 *   dist/video-live-translator/            解压即用的插件目录
 *   dist/video-live-translator-1.0.0.zip   分发包（解压后加载文件夹）
 *
 * Chrome / Edge 出于安全策略不允许普通用户直接双击安装 .crx，
 * 因此“直接使用”的正确形式是：解压 → 打开扩展管理页 → 开启开发者模式 →
 * 加载已解压的扩展程序。详见 README。
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const outDir = join(root, 'dist', 'video-live-translator');
const zipPath = join(root, 'dist', `video-live-translator-${manifest.version}.zip`);

const files = [
  'manifest.json',
  'background.js',
  'offscreen.html',
  'offscreen.js',
  'pcm-processor.js',
  'content.js',
  'popup.html',
  'popup.css',
  'popup.js',
  'options.html',
  'options.css',
  'options.js',
  'shared/config.js',
  'shared/api.js',
  'shared/audio.js',
  'icons/icon16.png',
  'icons/icon32.png',
  'icons/icon48.png',
  'icons/icon128.png',
  'PRIVACY.md',
  'LICENSE'
];

if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

for (const file of files) {
  const source = join(root, file);
  if (!existsSync(source)) {
    console.error(`缺少文件：${file}`);
    process.exit(1);
  }
  const target = join(outDir, file);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, target);
}

writeFileSync(
  join(outDir, 'README.txt'),
  [
    '视频实时翻译字幕 · Video Live Translator',
    '==========================================',
    '',
    '功能：捕获当前标签页视频声音，调用语音识别与大模型 API，实时显示双语字幕。',
    '支持：Chrome 116+ / Edge 116+（Manifest V3）。',
    '',
    '一、安装',
    '1. Chrome 打开 chrome://extensions，Edge 打开 edge://extensions。',
    '2. 打开“开发者模式”。',
    '3. 点击“加载已解压的扩展程序”，选择本文件夹。',
    '',
    '二、配置',
    '1. 点击扩展图标 → 全部设置。',
    '2. 填写语音识别接口（OpenAI 兼容 /audio/transcriptions）与模型。',
    '3. 填写大模型翻译接口（OpenAI 兼容 /chat/completions）与模型。',
    '4. 填写对应的 API Key。',
    '5. 点击“测试翻译”，通过后保存。',
    '',
    '三、使用',
    '1. 打开有声音的视频网页并播放。',
    '2. 点击扩展图标 → 开始翻译。',
    '3. 约 3~10 秒后出现字幕；可拖动字幕位置，双击顶部复位。',
    '',
    '四、限制',
    '- 网站直接让 <video> 全屏时，浏览器不允许 DOM 覆盖字幕；请用网页全屏。',
    '- DRM 视频、静音标签页、浏览器内部页面无法正常识别。',
    '- 需要用户自备 API，插件不提供 Key，也不代付费用。',
    '',
    '五、隐私',
    '音频发送到你配置的语音识别接口，文本发送到你配置的翻译接口；',
    '插件没有开发者服务器，不统计、不保存字幕。详见 PRIVACY.md。',
    '',
    '完整源码、架构说明、调试方法和本地 mock 测试见源码仓库的 README.md / docs/。',
    ''
  ].join('\n'),
  'utf8'
);

writeFileSync(
  join(outDir, 'INSTALL.txt'),
  [
    '视频实时翻译字幕 · 安装说明',
    '==============================',
    '',
    'Chrome / Edge 都使用 Chromium 内核，安装方式相同：',
    '',
    '1. 把本文件夹放在一个固定位置（不要删除）。',
    '2. Chrome 打开 chrome://extensions',
    '   Edge   打开 edge://extensions',
    '3. 打开右上角（Edge 在左侧）的“开发者模式”。',
    '4. 点击“加载已解压的扩展程序”，选择本文件夹。',
    '5. 点击扩展图标 → 打开设置，填写语音识别和大模型翻译接口。',
    '6. 打开视频网页，点击扩展图标 → 开始翻译。',
    '',
    '注意：浏览器不允许直接安装第三方 .crx 文件；',
    '“加载已解压的扩展程序”是 Chrome / Edge 官方支持的开发安装方式。',
    '正式上架请分别提交 Chrome Web Store 和 Microsoft Edge Add-ons。',
    ''
  ].join('\n'),
  'utf8'
);

if (existsSync(zipPath)) rmSync(zipPath, { force: true });
const zip = spawnSync('zip', ['-r', '-q', zipPath, 'video-live-translator'], {
  cwd: join(root, 'dist'),
  encoding: 'utf8'
});
if (zip.status !== 0) {
  console.error('zip 打包失败：', zip.stderr || zip.error);
  process.exit(1);
}

console.log(`已生成目录：${outDir}`);
console.log(`已生成压缩包：${zipPath}`);
