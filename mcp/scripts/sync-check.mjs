#!/usr/bin/env node
/**
 * 仓库 vs 现场工作区 —— 漂移检查（只读，不改任何文件）
 *
 * 解决什么：
 *   这个仓库是"沉淀版"，日常作业发生在另一个工作区。两边都有作业脚本，
 *   时间一长必然漂移：现场新写了脚本没入库、仓库改过的脚本现场还是旧版。
 *   靠人记不可靠，所以每次收工跑一遍，把差异变成清单。
 *
 * 用法：
 *   node mcp/scripts/sync-check.mjs --live=$PROJ
 *   node mcp/scripts/sync-check.mjs --live=$PROJ --only=scripts
 *   node mcp/scripts/sync-check.mjs --live=$PROJ --json
 *
 *   --live=<dir>   现场工作区根（必填）。也可用环境变量 ABAP_LIVE_WS
 *   --only=<what>  scripts | skills | docs | all（默认 all）
 *   --json         机器可读输出
 *
 * 判读：
 *   只现场有   → 可能是新写的通用工具（该入库，需脱敏），也可能是项目专用（不该入库）
 *   只仓库有   → 现场删了？还是当初就没同步过去？两种情况都值得看一眼
 *   两边不同   → 漂移。先判断哪边是新的，别默认仓库是旧版
 *
 * 退出码：0 无漂移；1 有漂移；2 用法错误
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');

const argv = process.argv.slice(2);
const argOf = (name, dft) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dft;
};
const LIVE = argOf('live', process.env.ABAP_LIVE_WS || '');
const ONLY = argOf('only', 'all');
const AS_JSON = argv.includes('--json');

if (!LIVE) {
  console.error('缺少 --live。用法：'
    + '\n  node mcp/scripts/sync-check.mjs --live=$PROJ'
    + '\n（$PROJ 是你的现场工作区根，含 env/ 与 scripts/）');
  process.exit(2);
}
const LIVE_ROOT = path.resolve(LIVE);
if (!fs.existsSync(LIVE_ROOT)) {
  console.error(`现场工作区不存在：${LIVE_ROOT}`);
  process.exit(2);
}

const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');

// 粗略量化两文件的差异规模：用"行集合差"近似，够用来区分「只改了几行路径」和「逻辑分叉」
function diffScale(a, b) {
  const A = fs.readFileSync(a, 'utf8').split('\n');
  const B = fs.readFileSync(b, 'utf8').split('\n');
  const setB = new Map();
  for (const l of B) setB.set(l, (setB.get(l) || 0) + 1);
  let common = 0;
  for (const l of A) {
    const c = setB.get(l);
    if (c) { common += 1; setB.set(l, c - 1); }
  }
  const changed = Math.max(A.length, B.length) - common;
  const pct = Math.round((changed / Math.max(A.length, B.length, 1)) * 100);
  return { changed, pct };
}

// 收集相对路径 → 绝对路径；跳过缓存与私有目录
function walk(base, rel = '', out = new Map(), depth = 0) {
  if (depth > 8) return out;
  let entries;
  try { entries = fs.readdirSync(path.join(base, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const r = rel ? path.join(rel, e.name) : e.name;
    if (e.isDirectory()) walk(base, r, out, depth + 1);
    else if (e.isFile()) out.set(r, path.join(base, r));
  }
  return out;
}

// 只关心"会写进去的资产"：脚本与技能文档
const KEEP = /\.(js|mjs|sh|py|md)$/i;

// byName=true：按文件名比（现场 scripts/work/ 与仓库 mcp/scripts/ 是扁平化关系，
// 按相对路径比会把每一层嵌套都算成"只现场有"，全是噪声）
function compare(repoDir, liveDir, label, { byName = false, ignore = [] } = {}) {
  const pick = (map) => {
    const out = new Map();
    for (const [rel, abs] of map) {
      if (!KEEP.test(rel) || ignore.some((x) => rel.includes(x))) continue;
      const key = byName ? path.basename(rel) : rel;
      const prev = out.get(key);
      if (!prev || fs.statSync(abs).mtimeMs > fs.statSync(prev.abs).mtimeMs) {
        out.set(key, { rel, abs });
      }
    }
    return out;
  };
  const repo = pick(walk(path.join(REPO, repoDir)));
  const live = pick(walk(path.join(LIVE_ROOT, liveDir)));

  const liveOnly = [];
  const repoOnly = [];
  const differ = [];
  for (const [key, v] of live) {
    const r = repo.get(key);
    if (!r) { liveOnly.push(`${liveDir}/${v.rel}`); continue; }
    if (md5(v.abs) !== md5(r.abs)) {
      differ.push({
        pair: `${liveDir}/${v.rel}  ↔  ${repoDir}/${r.rel}`,
        ...diffScale(v.abs, r.abs),
      });
    }
  }
  for (const [key, v] of repo) if (!live.has(key)) repoOnly.push(`${repoDir}/${v.rel}`);

  // 差异大的排前面：pct 高说明不只是改了几行路径
  differ.sort((a, b) => b.pct - a.pct);
  return { label, liveOnly, repoOnly, differ };
}

const results = [];
if (ONLY === 'all' || ONLY === 'scripts') {
  results.push(compare('mcp/scripts', 'scripts', '作业脚本', {
    byName: true,
    // 现场 scripts/work/archive/ 是历史归档（一次性脚本），不参与对比
    ignore: ['/cua/_build/', '/archive/'],
  }));
}
if (ONLY === 'all' || ONLY === 'skills') {
  results.push(compare('skills', 'skills', '技能', {}));
}

// 文档里的路径引用是否都真实存在
function danglingRefs() {
  const pat = /((?:mcp|skills)\/[A-Za-z0-9_./-]+\.(?:js|mjs|json|md|zip|sh|py|abap))/g;
  const bad = [];
  const scan = (dir) => {
    for (const [, abs] of walk(path.join(REPO, dir))) {
      if (!abs.endsWith('.md')) continue;
      const txt = fs.readFileSync(abs, 'utf8');
      for (const m of txt.matchAll(pat)) {
        if (!fs.existsSync(path.join(REPO, m[1]))) bad.push({ file: path.relative(REPO, abs), target: m[1] });
      }
    }
  };
  scan('mcp/docs');
  scan('skills');
  if (fs.existsSync(path.join(REPO, 'mcp/scripts'))) scan('mcp/scripts');
  return bad;
}
const dangling = (ONLY === 'all' || ONLY === 'docs') ? danglingRefs() : [];

// 工具数一致性：README 声明值 vs TOOLS.md 清单条数
// 不去运行时数注册表——server 端有多层去重与隐藏，离线复算总会差十几项，报出来的数字反而不准。
// 两份文档对不上就说明"加了工具但没更清单"，这是能真正查出来的问题。
function toolCount() {
  const readmePath = path.join(REPO, 'README.md');
  const toolsMd = path.join(REPO, 'mcp/src/TOOLS.md');
  if (!fs.existsSync(readmePath) || !fs.existsSync(toolsMd)) return null;
  const m = fs.readFileSync(readmePath, 'utf8').match(/(\d+)\s*个工具/);
  if (!m) return null;
  const declared = Number(m[1]);
  // TOOLS.md 里每个工具一行，形如 "- GetTableContents"
  const listed = fs.readFileSync(toolsMd, 'utf8').split('\n').filter((l) => /^-\s+\S/.test(l)).length;
  return { declared, actual: listed, scope: 'README vs TOOLS.md' };
}
const tools = toolCount();

// 硬问题：必须处理。脚本差异不算——仓库是脱敏发布版，两边本来就不会逐字相同
const hardIssue = dangling.length > 0
  || Boolean(tools && tools.actual !== null && tools.declared !== tools.actual);
const drift = hardIssue;

if (AS_JSON) {
  console.log(JSON.stringify({ live: LIVE_ROOT, results, dangling, tools, drift }, null, 2));
  process.exit(hardIssue ? 1 : 0);
}

console.log(`仓库   ${REPO}`);
console.log(`现场   ${LIVE_ROOT}`);
console.log('');

for (const r of results) {
  console.log(`── ${r.label} ──`);
  if (!r.liveOnly.length && !r.repoOnly.length && !r.differ.length) {
    console.log('  一致');
    console.log('');
    continue;
  }
  if (r.differ.length) {
    console.log(`  两边不同（${r.differ.length}）—— 按差异比例降序；比例小通常是脱敏/路径改造，比例大要看是不是逻辑分叉`);
    for (const d of r.differ) {
      const flag = d.pct >= 25 ? '  ← 差异大，逐行核对' : '';
      console.log(`    ~ ${String(d.pct).padStart(3)}%  ${d.changed} 行  ${d.pair}${flag}`);
    }
  }
  if (r.repoOnly.length) {
    console.log(`  只仓库有（${r.repoOnly.length}）—— 现场删了，还是当初没同步过去？`);
    for (const f of r.repoOnly) console.log(`    - ${f}`);
  }
  if (r.liveOnly.length) {
    console.log(`  只现场有（${r.liveOnly.length}）—— 大多数是项目专用脚本，不必入库；通用工具才值得挑出来`);
    const show = r.liveOnly.slice(0, 8);
    for (const f of show) console.log(`    + ${f}`);
    if (r.liveOnly.length > show.length) {
      console.log(`    …… 另 ${r.liveOnly.length - show.length} 个（全量：加 --json）`);
    }
  }
  console.log('');
}

if (ONLY === 'all' || ONLY === 'docs') {
  console.log('── 文档引用 ──');
  if (!dangling.length) console.log('  全部存在');
  else {
    console.log(`  指向不存在的文件（${dangling.length}）`);
    for (const d of dangling.slice(0, 20)) console.log(`    ${d.file}  ->  ${d.target}`);
    if (dangling.length > 20) console.log(`    …… 另 ${dangling.length - 20} 条`);
  }
  if (tools) {
    const bad = tools.actual !== tools.declared;
    console.log(`  工具数：README 写 ${tools.declared}，TOOLS.md 列了 ${tools.actual}`
      + (bad ? `   ← 差 ${Math.abs(tools.declared - tools.actual)} 个，加工具时漏更清单` : ''));
  }
  console.log('');
}

if (hardIssue) {
  console.log('★ 有必须处理的项：');
  if (dangling.length) console.log(`  - ${dangling.length} 处文档引用了不存在的文件`);
  if (tools && tools.actual !== null && tools.declared !== tools.actual) {
    console.log(`  - 工具数不一致：文档 ${tools.declared}，实际 ${tools.actual}`);
  }
  console.log('');
  console.log('脚本差异不在此列。仓库是脱敏发布版（路径参数化、对象名占位），');
  console.log('与现场版不逐字相同是正常的；要留意的是「现场新写了通用工具」——挑出来脱敏后入库即可。');
  process.exit(1);
}
console.log('无必须处理的项。');
console.log('（脚本/技能差异属发布版与现场版的正常区别；比例大的建议 diff 一眼，确认不是逻辑分叉）');
process.exit(0);
