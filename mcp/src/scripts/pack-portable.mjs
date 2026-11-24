#!/usr/bin/env node
/**
 * 打包便携版（portable）：产出免 npm install、免外网、解压即用的 zip。
 *
 * 用法:
 *   node scripts/pack-portable.mjs                  # 打包，输出到 release-out/
 *   node scripts/pack-portable.mjs --out ../../releases   # 指定输出目录（仓库发布位）
 *   node scripts/pack-portable.mjs --skip-install   # 复用上次 stage 的 node_modules
 *
 * 设计约束（与 2026-09 ~ 2026-11 手工打出的包保持一致）:
 *   1. 只带运行时：bin/ dist/ node_modules/ 精简 package.json + 4 个素材文件 + env 模板
 *   2. 不带 src/ tests/ tools/ docs/ .git/ .DS_Store
 *   3. 重建扁平依赖树（npm install 而非复制），最长相对路径须 < 200 字符，
 *      否则 Windows 解压报「名称太长」
 *   4. 剔除 optional / 开发 / 原生包：kerberos fsevents sap-rfc-lite tsx biome @types
 *   5. 文件名全英文，zip 用 -X 去扩展属性（避免 __MACOSX，Windows 解压不乱码）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const PKG_NAME = 'mcp-abap-adt';
const KEEP_FILES = ['install.mjs', 'verify.mjs', 'INSTALL.md', 'TOOLS.md'];
const DROP_MODULES = ['kerberos', 'fsevents', 'sap-rfc-lite', 'tsx', 'biome', '@types'];
const MAX_PATH_LEN = 200;
const IS_WIN = process.platform === 'win32';

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const flag = (name) => argv.includes(name);

const OUT_DIR = path.resolve(opt('--out', path.join(ROOT, 'release-out')));
const SKIP_INSTALL = flag('--skip-install');

const die = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};
const step = (msg) => console.log(`▸ ${msg}`);
const ok = (msg) => console.log(`  ✓ ${msg}`);

// ---------- 1. 前置校验 ----------
step('校验打包素材');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const missing = [];
for (const f of ['bin', 'dist', ...KEEP_FILES, 'env']) {
  const p = path.join(ROOT, f);
  if (!fs.existsSync(p)) missing.push(f);
}
if (missing.length) {
  die(`缺少打包素材: ${missing.join(', ')}\n` +
      `  install.mjs / verify.mjs / INSTALL.md / TOOLS.md 若丢失，可从历史 portable zip 内提取:\n` +
      `    unzip -o -q <zip> "mcp-abap-adt/install.mjs" -d /tmp/x && cp /tmp/x/mcp-abap-adt/* .`);
}
ok(`素材齐全（${pkg.name}@${pkg.version}）`);

const envExamples = [];
(function walkEnv(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const full = path.join(d, e.name);
    if (e.isDirectory()) walkEnv(full);
    else if (e.name.endsWith('.example') || e.name === 'README.md') envExamples.push(full);
  }
})(path.join(ROOT, 'env'));
if (!envExamples.length) die('env/ 下没有 .example 模板，打出的包别人无法配置连接');
ok(`连接模板 ${envExamples.length} 个`);

// ---------- 2. 建 stage ----------
const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-pack-'));
const stage = path.join(stageRoot, PKG_NAME);
fs.mkdirSync(stage, { recursive: true });
step(`准备 stage: ${stage}`);

for (const f of ['bin', 'dist', ...KEEP_FILES]) {
  const src = path.join(ROOT, f);
  const dst = path.join(stage, f);
  if (fs.statSync(src).isDirectory()) {
    fs.cpSync(src, dst, { recursive: true, filter: (s) => !s.includes('.DS_Store') });
  } else {
    fs.copyFileSync(src, dst);
  }
}
for (const f of envExamples) {
  const rel = path.relative(path.join(ROOT, 'env'), f);
  const dst = path.join(stage, 'env', rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(f, dst);
}
ok('bin / dist / 素材 / env 模板 已复制');

// 用「当前本地已装的实际版本」作为精确版本号，只声明 16 个运行时依赖：
//   - 带 ^ 会被装到未验证的新版本（实测漂到 adt-clients 5.8.0 / axios 1.21.1）
//   - 用 package-lock.json 又会把 2026-09 那版开发依赖树（express / qs / jest）一起拖进来
const exactDeps = {};
const notInstalled = [];
for (const name of Object.keys(pkg.dependencies || {})) {
  const p = path.join(ROOT, 'node_modules', name, 'package.json');
  if (!fs.existsSync(p)) { notInstalled.push(name); continue; }
  exactDeps[name] = JSON.parse(fs.readFileSync(p, 'utf8')).version;
}
// 本地缺装的依赖（如 pino / pino-pretty 这类上游遗留声明）允许跳过，
// 但必须先确认 dist 里确实没有引用，否则打出的包一跑就报 MODULE_NOT_FOUND。
if (notInstalled.length) {
  const blob = (function readDist(dir) {
    let out = '';
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) out += readDist(full);
      else if (e.name.endsWith('.js')) out += fs.readFileSync(full, 'utf8');
    }
    return out;
  })(path.join(ROOT, 'dist'));
  const reallyUsed = notInstalled.filter((n) =>
    blob.includes(`"${n}"`) || blob.includes(`'${n}'`) || blob.includes(`/${n}/`));
  if (reallyUsed.length) {
    die(`本地缺装但 dist 有引用：${reallyUsed.join(', ')}\n  先在本目录执行 npm install 再打包`);
  }
  ok(`跳过未被引用的声明依赖: ${notInstalled.join(', ')}`);
}
const stagePkg = {
  name: pkg.name,
  version: pkg.version,
  description: 'SAP ABAP ADT MCP server (portable build) — full CRUD for on-prem and ABAP Cloud',
  license: pkg.license || 'MIT',
  main: 'dist/index.js',
  types: 'dist/index.d.ts',
  bin: { 'mcp-abap-adt': './bin/mcp-abap-adt.js' },
  engines: { node: '>=22.0.0' },
  dependencies: exactDeps,
};
fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(stagePkg, null, 2) + '\n');
ok(`版本锁定 ${Object.keys(exactDeps).length} 个运行时依赖（按本地实测版本）`);

// INSTALL.md 里的打包日期跟着刷新
const installMd = path.join(stage, 'INSTALL.md');
if (fs.existsSync(installMd)) {
  const before = fs.readFileSync(installMd, 'utf8');
  const after = before.replace(/打包日期 \*\*\d{4}-\d{2}-\d{2}\*\*/, `打包日期 **${new Date().toISOString().slice(0, 10)}**`);
  if (after !== before) {
    fs.writeFileSync(installMd, after);
    ok('INSTALL.md 打包日期已刷新');
  }
}

// ---------- 3. 重建扁平依赖 ----------
step('安装运行时依赖（重建扁平树）');
if (SKIP_INSTALL) {
  const cached = path.join(ROOT, 'release-out', '.nm-cache');
  if (!fs.existsSync(cached)) die('--skip-install 但 release-out/.nm-cache 不存在');
  fs.cpSync(cached, path.join(stage, 'node_modules'), { recursive: true });
  ok('复用缓存 node_modules');
} else {
  try {
    execFileSync('npm', ['install', '--omit=dev', '--omit=optional', '--ignore-scripts',
      '--no-audit', '--no-fund', '--loglevel=error'], {
      cwd: stage,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...process.env },
    });
  } catch (e) {
    die(`npm install 失败，检查网络或代理后重试\n${e.message}`);
  }
  ok('依赖安装完成（精确版本）');
}

// npm install 会在 stage 里生成 package-lock.json，去掉；package.json 已是精简版
fs.rmSync(path.join(stage, 'package-lock.json'), { force: true });

// 兜底剔除
const nm = path.join(stage, 'node_modules');
let dropped = 0;
for (const m of DROP_MODULES) {
  const p = path.join(nm, m);
  if (fs.existsSync(p)) { fs.rmSync(p, { recursive: true, force: true }); dropped++; }
}
// 嵌套层里的同名包一并清掉
(function pruneNested(d, depth) {
  if (depth > 6) return;
  let entries;
  try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const full = path.join(d, e.name);
    if (DROP_MODULES.includes(e.name)) { fs.rmSync(full, { recursive: true, force: true }); dropped++; continue; }
    if (e.name.startsWith('@')) { pruneNested(full, depth + 1); continue; }
    if (e.name === 'node_modules') { pruneNested(full, depth + 1); continue; }
    const nested = path.join(full, 'node_modules');
    if (fs.existsSync(nested)) pruneNested(nested, depth + 1);
  }
})(nm, 0);
if (dropped) ok(`剔除 ${dropped} 个可选/开发/原生包`);

// 路径长度体检（Windows 解压限制）
let longest = { len: 0, p: '' };
(function scan(d) {
  let entries;
  try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(d, e.name);
    const rel = path.relative(stageRoot, full).split(path.sep).join('/');
    if (rel.length > longest.len) longest = { len: rel.length, p: rel };
    if (e.isDirectory()) scan(full);
  }
})(stage);
if (longest.len >= MAX_PATH_LEN) {
  die(`最长相对路径 ${longest.len} 字符，超过 ${MAX_PATH_LEN}，Windows 解压会报「名称太长」:\n  ${longest.p}`);
}
ok(`最长相对路径 ${longest.len} 字符`);

const pkgCount = fs.readdirSync(nm).filter((n) => !n.startsWith('.')).length;
ok(`顶层依赖 ${pkgCount} 个`);

// ---------- 4. 打 zip ----------
fs.mkdirSync(OUT_DIR, { recursive: true });
const zipName = `${PKG_NAME}-portable-local-${stamp}.zip`;
const zipPath = path.join(OUT_DIR, zipName);
if (fs.existsSync(zipPath)) fs.rmSync(zipPath);

const shown = zipPath.startsWith(ROOT + path.sep) ? path.relative(ROOT, zipPath) : zipPath;
step(`压缩 → ${shown}`);
if (IS_WIN) {
  execFileSync('powershell', ['-NoProfile', '-Command',
    `Compress-Archive -Path '${stage}' -DestinationPath '${zipPath}' -Force`], { stdio: 'inherit' });
} else {
  execFileSync('zip', ['-r', '-X', '-q', zipPath, PKG_NAME], { cwd: stageRoot, stdio: 'inherit' });
}

const size = fs.statSync(zipPath).size;
let files = '?';
if (!IS_WIN) {
  const listOut = execFileSync('unzip', ['-l', zipPath]).toString();
  const m = listOut.match(/(\d+)\s+files?\s*$/m);
  if (m) files = m[1];
}

// 可选：缓存 node_modules 以便 --skip-install 重打包（默认不缓存，避免多占 ~100MB）
if (!SKIP_INSTALL && flag('--cache')) {
  const cache = path.join(OUT_DIR, '.nm-cache');
  fs.rmSync(cache, { recursive: true, force: true });
  fs.cpSync(nm, cache, { recursive: true });
  console.log(`  ✓ 已缓存依赖树 → ${path.relative(ROOT, cache)}`);
}

fs.rmSync(stageRoot, { recursive: true, force: true });

console.log('');
console.log(`完成: ${zipPath}`);
console.log(`  版本 ${pkg.version}   大小 ${(size / 1024 / 1024).toFixed(1)} MB   文件 ${files}`);
console.log(`  校验: unzip -t "${zipName}"`);
