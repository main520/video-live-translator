/**
 * tools/check.mjs — 静态检查：manifest 引用、JS 语法、HTML/CSP 基本规范。
 * 运行：node tools/check.mjs
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let failed = false;

function fail(message) {
  failed = true;
  console.error(`✗ ${message}`);
}

function ok(message) {
  console.log(`✓ ${message}`);
}

function readJson(file) {
  return JSON.parse(readFileSync(join(root, file), 'utf8'));
}

const manifest = readJson('manifest.json');
ok('manifest.json 是合法 JSON');

if (manifest.manifest_version !== 3) fail('manifest_version 必须是 3');

const referenced = new Set([
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  manifest.options_ui?.page,
  ...Object.values(manifest.icons || {}),
  ...Object.values(manifest.action?.default_icon || {}),
  ...(manifest.content_scripts || []).flatMap((entry) => [...(entry.js || []), ...(entry.css || [])])
].filter(Boolean));

for (const file of referenced) {
  if (!existsSync(join(root, file))) fail(`manifest 引用的文件不存在：${file}`);
}
if (!failed) ok(`manifest 引用的 ${referenced.size} 个文件都存在`);

const jsFiles = [];
function walk(dir) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.name === 'dist' || entry.name === 'node_modules') continue;
    const rel = join(dir, entry.name);
    if (entry.isDirectory()) walk(rel);
    else if (entry.name.endsWith('.js')) jsFiles.push(rel);
  }
}
walk('.');
for (const file of jsFiles) {
  const result = spawnSync(process.execPath, ['--check', join(root, file)], {
    encoding: 'utf8'
  });
  if (result.status !== 0) fail(`JS 语法错误：${file}\n${result.stderr}`);
}
if (!failed) ok(`${jsFiles.length} 个 JavaScript 文件语法正常`);

const htmlFiles = ['popup.html', 'options.html', 'offscreen.html'];
for (const file of htmlFiles) {
  const html = readFileSync(join(root, file), 'utf8');
  if (/\son\w+\s*=/i.test(html)) fail(`${file} 含有内联事件处理器，违反扩展 CSP`);
  if (/<script[^>]+src=["']https?:/i.test(html)) fail(`${file} 加载了远程脚本`);
  if (/<script(?![^>]*src=)[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/i.test(html)) {
    fail(`${file} 含有内联脚本，违反扩展 CSP`);
  }
}
if (!failed) ok('HTML 没有远程脚本 / 内联脚本 / 内联事件');

const requiredPermissions = ['tabCapture', 'offscreen', 'storage', 'scripting'];
for (const permission of requiredPermissions) {
  if (!manifest.permissions?.includes(permission)) fail(`缺少权限：${permission}`);
}
if (failed) process.exitCode = 1;
else console.log('\n静态检查全部通过。');
