#!/usr/bin/env node
/**
 * S/4HANA Cloud —— 写入类源码并激活（带锁重试）
 *
 * 背景：该租户的 ADT 对象若被其它 ADT 会话（Eclipse 等）加了入队锁，
 * LOCK 会返回 403 `使用者 <USER> 当前编辑 <OBJ>`（SAP 消息 EU510）。
 * ADT 的 UNLOCK 对不匹配的 lockHandle 会**静默返回 200**，所以拿不到真句柄就清不掉，
 * 只能等对方释放。本脚本按间隔轮询，抢到锁就一次性写入 + 激活。
 *
 * 用法：
 *   node mcp/scripts/s4cloud/write-class.js <类名> <源文件.abap> [--tries 20] [--interval 15]
 *
 * 例：
 *   node mcp/scripts/s4cloud/write-class.js ZZCL_DEMO_004 /tmp/ZZCL_DEMO_004.abap
 *
 * 前置：ADT MCP 侧已能通（本脚本通过 `mcp/scripts/call-adt-tool.js` 调 UpdateClass 工具）。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HERE = __dirname;
const CALLER = path.join(HERE, '..', 'call-adt-tool.js');
const NODE = process.execPath;

const argv = process.argv.slice(2);
function flag(name, dflt) {
  const i = argv.indexOf('--' + name);
  if (i < 0) return dflt;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
}
const tries = Number(flag('tries', 20));
const interval = Number(flag('interval', 15));

const className = argv[0];
const srcFile = argv[1];

if (!className || !srcFile) {
  console.log('用法: node mcp/scripts/s4cloud/write-class.js <类名> <源文件.abap> [--tries 20] [--interval 15]');
  process.exit(1);
}

// 源文件按当前目录解析；相对路径找不到时再试 mcp/scripts 下的相对位置（老用法）
const candidates = path.isAbsolute(srcFile)
  ? [srcFile]
  : [path.resolve(srcFile), path.resolve(HERE, '..', srcFile)];
const abs = candidates.find((p) => fs.existsSync(p)) || candidates[0];
if (!fs.existsSync(abs)) {
  console.log(`❌ 源文件不存在: ${abs}`);
  process.exit(1);
}
const source = fs.readFileSync(abs, 'utf8');
console.log(`类名: ${className.toUpperCase()}`);
console.log(`源码: ${abs} (${source.length} 字节)`);
console.log(`策略: 最多 ${tries} 次，每次间隔 ${interval}s\n`);

const payload = JSON.stringify({ class_name: className, source_code: source, activate: true });

function attempt() {
  const r = spawnSync(NODE, [CALLER, 'UpdateClass', payload], { encoding: 'utf8' });
  return (r.stdout || '') + (r.stderr || '');
}

function sleep(sec) {
  spawnSync(NODE, ['-e', `setTimeout(()=>{}, ${sec * 1000})`], { stdio: 'ignore' });
}

let done = false;
for (let i = 1; i <= tries && !done; i++) {
  const out = attempt();
  const ts = new Date().toISOString().slice(11, 19);

  const locked = /当前编辑|being edited|EU510/i.test(out);
  const ok = /updated.*activated|activated successfully/i.test(out);
  const syntax = /Syntax check failed/i.test(out);

  if (ok) {
    console.log(`[${i} ${ts}] ✅ 已写入并激活`);
    console.log(out.trim());
    done = true;
    break;
  }
  if (syntax) {
    console.log(`[${i} ${ts}] ⚠️ 语法检查未通过（锁已拿到，是源码问题，不再重试）`);
    console.log(out.trim());
    process.exit(2);
  }
  if (locked) {
    console.log(`[${i} ${ts}] ⏳ 对象仍被其它 ADT 会话锁定，${interval}s 后重试…`);
  } else {
    console.log(`[${i} ${ts}] ❌ 非锁原因失败：`);
    console.log(out.trim().split('\n').slice(0, 4).join('\n'));
  }
  if (i < tries) sleep(interval);
}

if (!done) {
  console.log('\n未能完成。请确认：');
  console.log('  1) Eclipse / ADT 客户端是否还连在该系统上并打开着这个类 —— 关掉它或对该类执行「解锁」');
  console.log('  2) 或者换一个类名重新创建');
}
