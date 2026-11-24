#!/usr/bin/env node
/**
 * build-safe — compile to a scratch directory and merge into `dist/` safely.
 *
 * WHY THIS EXISTS
 * `dist/` is the source of truth for this fork, not `src/`. 13 files present in
 * `dist/` — 6 handlers (table technical settings, compact router) and 7 lib
 * modules — have no TypeScript source at all, and several files that DO have a
 * source were hand-patched directly in `dist/` afterwards (utils.js gained
 * withForcedLanguage, clients.js gained the bare-write diagnostics,
 * adtObjectOps.js gained four functions). A plain `tsc -p tsconfig.json` writes
 * over all of that and `SetTableTechnicalSettings` vanishes from `tools/list`
 * with no error at all. (2026-11-23 回填前是 28 个文件 / 9 个工具；
 * 逐条清单见 docs/SRC-VS-DIST.md。)
 *
 * So: compile somewhere else, then decide per file.
 *   - file only in the build  -> new, copy it
 *   - identical bytes         -> nothing to do
 *   - different bytes         -> do NOT touch dist (it is the tested version),
 *                                report it, and let a human pass --only=
 *
 * USAGE
 *   node scripts/build-safe.mjs                     check + copy new files only
 *   node scripts/build-safe.mjs --only=lib/x.js     overwrite just these
 *   node scripts/build-safe.mjs --only=lib/x.js,lib/y.js
 *   node scripts/build-safe.mjs --force              overwrite everything (risky)
 *   node scripts/build-safe.mjs --keep               leave .build-out/ for diffing
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, '.build-out');

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const onlyArg = args.find((a) => a.startsWith('--only='));
const FORCE = hasFlag('--force');
const KEEP = hasFlag('--keep');
const ONLY = onlyArg
  ? new Set(
      onlyArg
        .slice('--only='.length)
        .split(',')
        .map((s) => s.trim().replace(/\\/g, '/'))
        .filter(Boolean),
    )
  : null;

const rel = (base, full) => path.relative(base, full).split(path.sep).join('/');

/** Every file under `dir`, relative, sorted. */
function walk(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) out.push(rel(dir, full));
    }
  }
  return out.sort();
}

function main() {
  const tsc = path.join(ROOT, 'node_modules/.bin/tsc');
  if (!fs.existsSync(tsc)) {
    console.error('缺少编译器: node_modules/.bin/tsc');
    console.error('不要用 npm install 补装（会按 ^ 范围漂版本、破坏已验证的依赖树）。');
    console.error('用 npm pack typescript@<version> 解压到 node_modules/typescript。');
    process.exit(1);
  }

  console.log('编译到 .build-out/ ...');
  fs.rmSync(OUT, { recursive: true, force: true });
  try {
    execFileSync(tsc, ['-p', 'tsconfig.json', '--outDir', OUT], {
      cwd: ROOT,
      stdio: 'inherit',
    });
  } catch {
    console.error('编译失败，dist 未被触碰。');
    process.exit(1);
  }

  const built = walk(OUT);
  const existing = walk(DIST);
  const existingSet = new Set(existing);

  const added = [];
  const same = [];
  const conflicts = [];
  const written = [];

  for (const r of built) {
    const from = path.join(OUT, r);
    const to = path.join(DIST, r);
    if (!existingSet.has(r)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      added.push(r);
      continue;
    }
    if (fs.readFileSync(from).equals(fs.readFileSync(to))) {
      same.push(r);
      continue;
    }
    const selected = FORCE || (ONLY && ONLY.has(r));
    if (selected) {
      fs.copyFileSync(from, to);
      written.push(r);
    } else {
      conflicts.push(r);
    }
  }

  // Files that exist in dist with no build counterpart: functionality that
  // lives ONLY in dist. Never deleted — this is the list that would be lost by
  // a plain `tsc` + `rm -rf dist` cycle.
  const builtSet = new Set(built);
  const distOnly = existing.filter(
    (r) => !builtSet.has(r) && (r.endsWith('.js') || r.endsWith('.d.ts')),
  );

  console.log('\n─── 结果 ───');
  console.log(`  新增并写入   ${added.length}`);
  console.log(`  已指定覆盖   ${written.length}`);
  console.log(`  内容相同     ${same.length}`);
  console.log(`  冲突(未覆盖) ${conflicts.length}`);
  console.log(`  dist 独有    ${distOnly.length}`);

  if (written.length) {
    console.log('\n已按 --only 覆盖:');
    for (const r of written) console.log(`  ${r}`);
  }

  if (conflicts.length) {
    console.log('\n以下文件编译产物与 dist 不同，已保留 dist 版本（dist 是实测通过的版本）:');
    for (const r of conflicts.slice(0, 40)) console.log(`  ${r}`);
    if (conflicts.length > 40) console.log(`  ... 共 ${conflicts.length} 个`);
    console.log(
      '\n确认某个文件确实该用 src 版本时: node scripts/build-safe.mjs --only=<上面的路径>',
    );
  }

  if (distOnly.length) {
    console.log('\n以下文件只存在于 dist（src 无对应源码，重建会永久丢失）:');
    for (const r of distOnly) console.log(`  ${r}`);
    console.log('清单同步记录在 docs/SRC-VS-DIST.md。');
  }

  if (!KEEP) fs.rmSync(OUT, { recursive: true, force: true });
  else console.log(`\n保留 .build-out/ 供比对（${OUT}）`);
}

main();
