#!/usr/bin/env node
'use strict';
/**
 * lock.js —— ADT 编辑锁的查看 / 诊断 / 释放
 *
 * 用法：
 *   node mcp/scripts/lock.js list                 # 看账本里我们遗留的锁（+ 系统锁概览）
 *   node scripts/work/lock.js fix                  # 重放释放账本里全部遗留锁（复刻原会话）
 *   node scripts/work/lock.js fix --uri=/sap/bc/adt/oo/classes/zcl_x
 *   node scripts/work/lock.js diag PROG ZFID001C   # 判定这把锁是谁的 + 能不能自己解
 *   node scripts/work/lock.js wait PROG ZFID001C --max=300
 *
 * 说明：
 *   - 「账本」= backup/locks/*.json，由 lib/lockguard 在每次 LOCK 成功时写入、UNLOCK 时删除。
 *     账本里有的锁＝我们自己泄漏的，能程序化释放。
 *   - 账本里没有的锁＝大概率 SE80/SE38 前台开着（真人在编辑），只能等对方关闭。
 *   - ADT 的 UNLOCK 返 200 不代表真释放，因此 fix/diag 都用「LOCK 探测」验证。
 *
 * 集团：默认取 env 文件 SAP_CLIENT；用 SAP_CLIENT_OVERRIDE 覆盖。
 */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const LIB = path.join(__dirname, 'lib', 'lockguard.js');
const {
  ACCEPT_LOCK, applyEnvFile, listLedger, stripProxy, ensureCsrf, recoverAll, recoverUri, replayUnlock,
  classify, errText, objectUri, recordLock, dropLock, LEDGER_DIR,
} = require(LIB);

// --- 路径自适应 ---
// REPO_ROOT = mcp/（含 src/ 与 scripts/）；MCP = mcp/src（含 node_modules 与 dist）
// 工作区根 ROOT：优先 ABAP_WS，否则向上找含 env/ 或 backup/ 的目录，最后回落 MCP
const REPO_ROOT = process.env.MCP_ABAP_ROOT || path.resolve(__dirname, '..');
const MCP = process.env.MCP_PROJECT || path.join(REPO_ROOT, 'src');
const ROOT = (() => {
  const fromEnv = process.env.ABAP_WS || process.env.SAP_ROOT;
  if (fromEnv) return path.resolve(fromEnv);
  let d = __dirname;
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(d, 'env')) || fs.existsSync(path.join(d, 'backup'))) return d;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return MCP;
})();
const DEFAULT_ENV_FILE = (() => {
  const inWs = path.join(ROOT, 'env', 'onprem', 'dev.env');
  return fs.existsSync(inWs) ? inWs : path.join(MCP, 'env', 'onprem', 'dev.env');
})();
const ENV_FILE = process.env.SAP_ENV_FILE || DEFAULT_ENV_FILE;
const CLIENT = process.env.SAP_CLIENT_OVERRIDE || '';

stripProxy();

const argv = process.argv.slice(2);
const cmd = argv[0] || 'list';
const positional = argv.slice(1).filter((a) => !a.startsWith('--'));
const flag = (name, def) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};

async function rawConn(envFile) {
  applyEnvFile(envFile);
  if (CLIENT) process.env.SAP_CLIENT = CLIENT;
  const { getConfig } = require(path.join(MCP, 'dist/lib/config.js'));
  const { createAbapConnection } = require(require.resolve('@mcp-abap-adt/connection', { paths: [MCP] }));
  const conn = createAbapConnection(getConfig());
  await conn.connect();
  conn.setSessionType('stateful');
  await ensureCsrf(conn);
  return conn;
}

function clientOf(envFile) {
  const txt = fs.readFileSync(envFile, 'utf8');
  const m = txt.match(/^SAP_CLIENT=(.*)$/m);
  return CLIENT || (m ? m[1].trim() : '');
}

function sysLocks(envFile, client) {
  try {
    const out = execFileSync(process.execPath, [path.join(__dirname, 'adt.js'), 'run', 'ZLOCK_LIST'], {
      env: Object.assign({}, process.env, {
        SAP_ENV_FILE: envFile,
        SAP_CLIENT_OVERRIDE: client,
      }),
      encoding: 'utf8',
      timeout: 60000,
    });
    const body = out.split(/run status\s*=\s*\d+/)[1] || out;
    const count = (body.match(/count\s*=\s*(\d+)/) || [])[1];
    return { count: count === undefined ? null : Number(count), raw: body.trim() };
  } catch (e) {
    return { count: null, raw: `(读取系统锁失败：${e.message.split('\n')[0]})` };
  }
}

async function tryLock(conn, uri) {
  try {
    const r = await conn.makeAdtRequest({
      url: `${uri}?_action=LOCK&accessMode=MODIFY`,
      method: 'POST',
      headers: { Accept: ACCEPT_LOCK },
    });
    const h = String(r.data || '').match(/<LOCK_HANDLE>([^<]+)<\/LOCK_HANDLE>/)?.[1];
    return { handle: h || '', status: r.status, text: String(r.data || '') };
  } catch (e) {
    const resp = e.response || {};
    return { handle: '', status: resp.status || 0, text: String(resp.data || e.message || '') };
  }
}

async function unlockHandle(conn, uri, handle) {
  try {
    await conn.makeAdtRequest({ url: `${uri}?_action=UNLOCK&lockHandle=${encodeURIComponent(handle)}`, method: 'POST' });
  } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------- commands

async function cmdList() {
  const client = clientOf(ENV_FILE);
  const rows = listLedger(client ? { client } : {});
  console.log(`env=${ENV_FILE} client=${client}`);
  console.log(`账本目录 ${LEDGER_DIR}`);
  if (!rows.length) {
    console.log('账本：空（没有我们遗留的锁）');
  } else {
    console.log(`账本：${rows.length} 条（可用 fix 释放）`);
    for (const r of rows) {
      console.log(`  - ${r.uri}`);
      console.log(`    handle=${String(r.handle).slice(0, 16)}...  pid=${r.pid}  at=${r.at}  corr=${r.corrNr || '-'}`);
    }
  }
  if (argv.includes('--system')) {
    const s = sysLocks(ENV_FILE, client);
    console.log(`\n系统当前锁条目：${s.count === null ? '(未知)' : s.count}`);
    if (s.raw) console.log(s.raw.split('\n').slice(0, 30).join('\n'));
  } else {
    console.log('\n（加 --system 可顺带列出系统当前入队锁）');
  }
}

async function cmdFix() {
  const client = clientOf(ENV_FILE);
  const uri = flag('uri');
  const rows = listLedger(Object.assign({ client }, uri ? { uri } : {}));
  const force = !argv.includes('--skip-live');
  if (!rows.length) { console.log('账本里没有待释放的锁。'); return; }
  console.log(`待释放 ${rows.length} 条（client=${client}）：`);
  let ok = 0;
  for (const r of rows) {
    process.stdout.write(`  ${r.uri} ... `);
    if (!force && !isStale(r)) { console.log(`跳过（进程 ${r.pid} 仍在运行）`); continue; }
    const res = await replayUnlock(r, { probeFor: 'all' });
    if (res.ok) {
      ok += 1;
      require(LIB).forget(r);
      console.log('已释放');
    } else {
      console.log(`失败(${res.stage}) ${res.detail}`);
      if (res.stage === 'still-locked') {
        require(LIB).forget(r);
        console.log('    → 会话已失效，这条转移成前台编辑锁或已被他人接管，条目已从账本清除');
      }
    }
  }
  console.log(`\n结果：${ok}/${rows.length} 已释放`);
}

async function cmdDiag() {
  const [type, name, group] = positional;
  if (!type || !name) { console.error('用法: lock.js diag <PROG|INCL|CLAS|TABL|STRU|DTEL|FM> <名> [函数组]'); process.exit(1); }
  const uri = objectUri(type, name, group);
  const client = clientOf(ENV_FILE);
  console.log(`对象 ${type} ${name} → ${uri}  (client=${client})`);

  const ledgerHit = listLedger({ uri });
  console.log(`账本：${ledgerHit.length ? `${ledgerHit.length} 条（我们遗留的锁，可自动释放）` : '无'}`);

  const conn = await rawConn(ENV_FILE);

  const lk = await tryLock(conn, uri);
  const handle = lk.handle;
  if (handle) {
    await unlockHandle(conn, uri, handle);
    console.log(`结论：未被锁（LOCK 探测 ${lk.status}，已立即解锁）`);
    if (ledgerHit.length) {
      for (const r of ledgerHit) require(LIB).forget(r);
      console.log('       顺带清掉了账本里的过期条目');
    }
    return;
  }

  const cls = classify(lk.text);
  console.log(`LOCK 失败 ${lk.status} → ${cls.kind}`);
  if (cls.hint) console.log(`提示：${cls.hint}`);

  if (cls.kind === 'EDIT_LOCK' && ledgerHit.length) {
    console.log('尝试用账本复刻会话释放…');
    const ok = await recoverUri(uri, { client });
    console.log(ok ? '结论：已释放自己遗留的锁，可以重推' : '结论：账本条目解不掉（会话已过期），等对方会话释放或 SM12');
  } else if (cls.kind === 'EDIT_LOCK') {
    console.log('结论：不是锁闸脚本留下的（账本无记录）→ 大概率是 SE80/SE38 前台编辑器，');
    console.log('      或没接入锁闸的旧脚本。前台的请关闭编辑窗口；旧脚本的等 ADT 会话超时即可。');
    console.log('      可用 lock.js wait 轮询，等能加锁了再推。');
  }
}

async function cmdWait() {
  const [type, name, group] = positional;
  if (!type || !name) { console.error('用法: lock.js wait <类型> <名> [函数组] [--max=秒]'); process.exit(1); }
  const uri = objectUri(type, name, group);
  const max = Number(flag('max', '300'));
  const step = 10;
  const t0 = Date.now();
  const client = clientOf(ENV_FILE);
  const conn = await rawConn(ENV_FILE);

  for (;;) {
    const lk = await tryLock(conn, uri);
    const h = lk.handle;
    if (h) {
      await unlockHandle(conn, uri, h);
      console.log(`已可加锁（等待 ${Math.round((Date.now() - t0) / 1000)}s）`);
      return;
    }
    const waited = (Date.now() - t0) / 1000;
    if (waited >= max) {
      console.log(`超时 ${max}s 仍被占用：${classify(lk.text).kind}`);
      process.exit(2);
    }
    // 账本里有就试着自救一次
    if (listLedger({ uri, client }).length) {
      const ok = await recoverUri(uri, { client });
      if (ok) { console.log('已释放自己遗留的锁'); continue; }
    }
    process.stdout.write(`.${''}`);
    await new Promise((r) => setTimeout(r, step * 1000));
  }
}

(async () => {
  switch (cmd) {
    case 'list': await cmdList(); break;
    case 'fix': await cmdFix(); break;
    case 'diag': await cmdDiag(); break;
    case 'wait': await cmdWait(); break;
    default:
      console.error('用法: lock.js list|fix|diag|wait ...');
      process.exit(1);
  }
})().catch((e) => {
  console.error('ERR', errText(e).replace(/\s+/g, ' ').slice(0, 400));
  process.exit(1);
});
