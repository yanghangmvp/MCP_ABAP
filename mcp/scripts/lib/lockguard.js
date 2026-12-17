'use strict';
/**
 * lockguard —— ADT 编辑锁的「记账 / 兜底释放 / 残留锁自动恢复」
 *
 * 背景（反复踩到的坑）：
 *   1. 推送脚本 LOCK 成功后进程被 SIGTERM / SIGPIPE / 超时杀掉，UNLOCK 没跑，
 *      锁留在 TRDIR / SEOClass 上，之后同账号再 LOCK 一律 403「使用者 xxx 当前编辑」。
 *      实测：客户端进程退出后锁**不会**随会话立刻释放，会挂很久。
 *   2. `?_action=UNLOCK` 返回 200 不代表真释放（新会话 + 旧 handle 也是 200，但锁还在）。
 *      唯一可靠的释放方式：**复用加锁时的会话 cookie + 原 lockHandle** 重放 UNLOCK（已实测）。
 *   3. 用户 SE80/SE38 前台开着对象时占用的是同一套锁，但那是真人在编辑，不能抢。
 *
 * 因此本模块做三件事：
 *   - recordLock / dropLock：每次加锁把 {uri, handle, cookies, client, envFile} 落盘到
 *     backup/locks/，正常解锁即删除；进程被强杀则留条目。
 *   - replayUnlock：读条目 → 复刻原会话 cookie → 重放 UNLOCK → 再用 LOCK 探测验证真释放。
 *   - guardConnection：包住 conn.makeAdtRequest，自动记账；LOCK 撞 403 时先尝试恢复自己
 *     遗留的锁并自动重试一次，仍失败才抛错（并给出分类提示）。
 *
 * 用法（MCP 连接式脚本，一行替换）：
 *   const { openConnection } = require('./lib/lockguard');
 *   const conn = await openConnection({ envFile: ENV_FILE });   // 已 connect + 已装锁闸
 *
 * 用法（自建 axios 会话的脚本）：
 *   const { recordLock, dropLock, installGuards } = require('./lib/lockguard');
 *   // LOCK 成功后：recordLock({ uri, handle, cookies: cookieHeader(), envFile: ENV_FILE });
 *   // UNLOCK 成功后：dropLock(handle);
 */
const fs = require('fs');
const path = require('path');

// --- 路径自适应 ---
// REPO_ROOT = mcp/（含 src/ 与 scripts/）；MCP = mcp/src（含 node_modules 与 dist）
// 工作区根 ROOT：优先 ABAP_WS，否则向上找含 env/ 或 backup/ 的目录，最后回落 MCP
const REPO_ROOT = process.env.MCP_ABAP_ROOT || path.resolve(__dirname, '..', '..');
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
const LEDGER_DIR = path.join(ROOT, 'backup', 'locks');

const ACCEPT_LOCK =
  'application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result;q=0.8, ' +
  'application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result2;q=0.9';

// ---------------------------------------------------------------- env 与依赖

/** 本机 HTTP(S)_PROXY 会让 ADT 请求 socket hang up —— 一律剥掉 */
function stripProxy() {
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete process.env[k];
  process.env.NO_PROXY = '*';
  process.env.no_proxy = '*';
}

function parseEnvFile(envFile) {
  const out = {};
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_]+)=(.*)$/);
    if (m) out[m[1].trim()] = m[2].trim();
  }
  return out;
}

/** 把 env 文件灌进 process.env；返回还原函数 */
function applyEnvFile(envFile) {
  const env = parseEnvFile(envFile);
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  return () => {
    for (const k of Object.keys(env)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
}

/** ADT 写请求必须有 csrf；connect() 自带的那次不一定拿到，显式再取一次 */
async function ensureCsrf(conn) {
  try {
    const r = await conn.makeAdtRequest({
      url: '/sap/bc/adt/discovery',
      method: 'GET',
      headers: { 'x-csrf-token': 'fetch', Accept: 'application/atomsvc+xml' },
    });
    const t = r.headers && (r.headers['x-csrf-token'] || r.headers['X-CSRF-Token']);
    if (t && conn.setCsrfToken) conn.setCsrfToken(t);
    return t || '';
  } catch (e) {
    return '';
  }
}

function libs() {
  const { getConfig } = require(path.join(MCP, 'dist/lib/config.js'));
  const { createAbapConnection } = require(require.resolve('@mcp-abap-adt/connection', { paths: [MCP] }));
  return { getConfig, createAbapConnection };
}

// ---------------------------------------------------------------- 锁账本

function ensureDir() {
  try { fs.mkdirSync(LEDGER_DIR, { recursive: true }); } catch (e) { /* ignore */ }
}

const safe = (s) => String(s || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);

function entryFile(entry) {
  return path.join(LEDGER_DIR, `${safe(entry.client)}__${safe(entry.uri)}__${safe(entry.handle).slice(0, 16)}.json`);
}

/** 记账：LOCK 成功立刻调用 */
function recordLock(entry) {
  if (!entry || !entry.uri || !entry.handle) return null;
  ensureDir();
  const rec = {
    uri: entry.uri,
    handle: entry.handle,
    cookies: entry.cookies || '',
    client: entry.client || process.env.SAP_CLIENT || '',
    envFile: entry.envFile || '',
    corrNr: entry.corrNr || '',
    type: entry.type || '',
    name: entry.name || '',
    pid: process.pid,
    host: require('os').hostname(),
    at: new Date().toISOString(),
  };
  try {
    fs.writeFileSync(entryFile(rec), JSON.stringify(rec, null, 2));
    return rec;
  } catch (e) {
    return null;
  }
}

/** 解锁成功：删条目 */
function dropLock(handle) {
  if (!handle) return;
  ensureDir();
  for (const f of fs.readdirSync(LEDGER_DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(LEDGER_DIR, f), 'utf8'));
      if (rec.handle === handle) fs.unlinkSync(path.join(LEDGER_DIR, f));
    } catch (e) { /* ignore */ }
  }
}

/** 读账本；可按集团 / 对象 URI 过滤 */
function listLedger(filter = {}) {
  ensureDir();
  const out = [];
  for (const f of fs.readdirSync(LEDGER_DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(LEDGER_DIR, f), 'utf8'));
      if (filter.client && String(rec.client) !== String(filter.client)) continue;
      if (filter.uri && String(rec.uri).toLowerCase() !== String(filter.uri).toLowerCase()) continue;
      out.push(Object.assign(rec, { _file: path.join(LEDGER_DIR, f) }));
    } catch (e) { /* ignore */ }
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** 账本条目所属进程是否已不在（只有死进程留下的锁才允许自动抢） */
function isStale(rec) {
  if (!rec || !rec.pid) return true;
  if (Number(rec.pid) === process.pid) return false;
  try {
    process.kill(Number(rec.pid), 0);
    return false;
  } catch (e) {
    return e && e.code === 'ESRCH';
  }
}

function forget(rec) {
  try { fs.unlinkSync(rec._file || entryFile(rec)); } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------- 恢复

function errText(e) {
  if (!e) return '';
  if (e.adtBody) return String(e.adtBody);
  if (e.response && e.response.data !== undefined) return String(e.response.data);
  return String(e.message || e);
}

const KIND = {
  EDIT_LOCK: 'EDIT_LOCK',
  CLIENT_MISMATCH: 'CLIENT_MISMATCH',
  CORR_MISMATCH: 'CORR_MISMATCH',
  CSRF: 'CSRF',
  OTHER: 'OTHER',
};

/** 把 SAP 原文分类成可处置的几种情形 */
function classify(text) {
  const t = String(text || '');
  if (/not specified for this client|für diesen Mandanten nicht angegeben/i.test(t)) {
    return { kind: KIND.CLIENT_MISMATCH, hint: '锁在别的集团下（请求所属集团），换回 SAP_CLIENT 再推，去掉 SAP_CLIENT_OVERRIDE。' };
  }
  if (/is currently editing|当前编辑|ExceptionResourceNoAccess|ExceptionResourceLocked/i.test(t)) {
    return { kind: KIND.EDIT_LOCK, hint: '对象被编辑锁占用。若账本里没有这条对象（lock.js list 查），就是 SE80/SE38 前台开着，请关闭编辑器后重试。' };
  }
  if (/已在.{0,40}请求.{0,20}锁定|locked in .{0,20}(request|task)/i.test(t)) {
    return { kind: KIND.CORR_MISMATCH, hint: '锁挂在另一个请求/任务号下，按报文里的号重传 CORR_NR。' };
  }
  if (/CSRF/i.test(t)) {
    return { kind: KIND.CSRF, hint: 'CSRF 失败常是锁或会话问题的假象，先 lock.js diag 看真锁。' };
  }
  return { kind: KIND.OTHER, hint: '' };
}

/**
 * 用「原会话 cookie + 原 handle」重放 UNLOCK，并用 LOCK 探测验证是否真释放。
 * @returns {Promise<{ok:boolean, stage:string, detail:string}>}
 */
async function replayUnlock(entry, opts = {}) {
  if (!entry || !entry.uri || !entry.handle) return { ok: false, stage: 'bad-entry', detail: '条目缺少 uri/handle' };
  stripProxy();
  const restore = entry.envFile ? applyEnvFile(entry.envFile) : () => {};
  let conn = null;
  try {
    const { getConfig, createAbapConnection } = libs();
    conn = createAbapConnection(getConfig());
    if (entry.cookies) conn.setInitialCookies(entry.cookies);
    await conn.connect();
    conn.setSessionType('stateful');
    await ensureCsrf(conn);

    const u = await conn.makeAdtRequest({
      url: `${entry.uri}?_action=UNLOCK&lockHandle=${encodeURIComponent(entry.handle)}`,
      method: 'POST',
    });

    // ★ UNLOCK 返 200 不代表成功，必须用 LOCK 探测验证
    const probeUrl = `${entry.uri}?_action=LOCK&accessMode=MODIFY${entry.corrNr ? `&corrNr=${encodeURIComponent(entry.corrNr)}` : ''}`;
    const probe = await conn.makeAdtRequest({ url: probeUrl, method: 'POST', headers: { Accept: ACCEPT_LOCK } });
    const h = String(probe.data || '').match(/<LOCK_HANDLE>([^<]+)<\/LOCK_HANDLE>/)?.[1];
    if (h) {
      await conn.makeAdtRequest({ url: `${entry.uri}?_action=UNLOCK&lockHandle=${encodeURIComponent(h)}`, method: 'POST' });
      return { ok: true, stage: 'released', detail: `unlock=${u.status} probe=lock-ok` };
    }
    const cls = classify(errText(probe));
    if (opts.probeFor === 'all' && cls.kind === KIND.EDIT_LOCK) {
      return { ok: false, stage: 'still-locked', detail: '会话已失效，锁仍被占用（可能转成前台编辑锁）' };
    }
    return { ok: false, stage: 'still-locked', detail: `probe=${probe.status} ${cls.kind}` };
  } catch (e) {
    return { ok: false, stage: 'error', detail: errText(e).replace(/\s+/g, ' ').slice(0, 200) };
  } finally {
    try { restore(); } catch (e) { /* ignore */ }
  }
}

/** 释放某个对象上「我们遗留」的锁（按账本匹配），成功返回 true */
async function recoverUri(uri, filter = {}) {
  let entries = listLedger({ uri, client: filter.client });
  if (!filter.force) entries = entries.filter(isStale);
  for (const e of entries) {
    const r = await replayUnlock(e);
    if (r.ok) { forget(e); return true; }
  }
  return false;
}

/** 释放账本里全部遗留锁，返回明细 */
async function recoverAll(filter = {}) {
  const results = [];
  for (const e of listLedger(filter)) {
    const r = await replayUnlock(e);
    results.push(Object.assign({ uri: e.uri, handle: e.handle, at: e.at, client: e.client }, r));
    if (r.ok) forget(e);
  }
  return results;
}

// ---------------------------------------------------------------- 进程兜底

let pipeGuarded = false;
let guardsInstalled = false;

/** `| head -N` 会让 stdout 写入抛 EPIPE 直接杀进程，UNLOCK 就被跳过了 —— 吞掉它 */
function guardPipe() {
  if (pipeGuarded) return;
  pipeGuarded = true;
  const swallow = (e) => { if (!e || e.code === 'EPIPE') return; };
  try { process.stdout.on('error', swallow); } catch (e) { /* ignore */ }
  try { process.stderr.on('error', swallow); } catch (e) { /* ignore */ }
}

const unlockers = new Set();

/** 登记一个「解锁动作」；进程被信号/异常打断时统一执行 */
function registerUnlock(fn) {
  if (typeof fn === 'function') unlockers.add(fn);
  installGuards();
}

async function runUnlockers() {
  for (const fn of Array.from(unlockers)) {
    try { await fn(); } catch (e) { /* ignore */ }
  }
}

function dbg(msg) {
  if (!process.env.LOCK_DEBUG) return;
  try { fs.appendFileSync(path.join(LEDGER_DIR, 'debug.log'), `${new Date().toISOString()} ${msg}\n`); } catch (e) { /* ignore */ }
}

function installGuards() {
  guardPipe();
  if (guardsInstalled) return;
  guardsInstalled = true;
  const bye = async (code) => {
    dbg('bye start code=' + code);
    await runUnlockers();
    dbg('bye done');
    process.exit(code);
  };
  process.on('SIGINT', () => { console.error('\n[lock] 收到 SIGINT，先解锁再退出'); bye(130); });
  process.on('SIGTERM', () => { console.error('\n[lock] 收到 SIGTERM，先解锁再退出'); bye(143); });
  process.on('SIGHUP', () => { console.error('\n[lock] 收到 SIGHUP，先解锁再退出'); bye(129); });
  process.on('uncaughtException', (e) => {
    console.error('[lock] 未捕获异常：' + (e && e.message));
    bye(1);
  });
  process.on('unhandledRejection', (e) => {
    console.error('[lock] 未处理拒绝：' + (e && e.message));
    bye(1);
  });
}

// ---------------------------------------------------------------- 连接包装

/**
 * 包住 conn.makeAdtRequest：
 *   LOCK 成功 → 记账；UNLOCK 成功 → 销账；
 *   LOCK 撞编辑锁 → 先恢复自己遗留的锁并重试一次，仍不行再抛（附分类提示）。
 */
function guardConnection(conn, ctx = {}) {
  const orig = conn.makeAdtRequest.bind(conn);
  const envFile = ctx.envFile || '';
  const client = ctx.client || process.env.SAP_CLIENT || '';
  const pending = new Map();

  const capture = (resp, url) => {
    const handle = String((resp && resp.data) || '').match(/<LOCK_HANDLE>([^<]+)<\/LOCK_HANDLE>/)?.[1];
    if (!handle) return null;
    const uri = String(url).split('?')[0];
    let cookies = '';
    try { cookies = (conn.getCookies && conn.getCookies()) || ''; } catch (e) { /* ignore */ }
    const corrNr = (String(url).match(/corrNr=([^&]+)/) || [])[1];
    const rec = recordLock({
      uri, handle, cookies, client, envFile,
      corrNr: corrNr ? decodeURIComponent(corrNr) : '',
    });
    if (rec) pending.set(handle, rec);
    return handle;
  };

  conn.makeAdtRequest = async function patched(opts) {
    const url = String((opts && opts.url) || '');
    if (/_action=LOCK/i.test(url)) {
      try {
        const r = await orig(opts);
        capture(r, url);
        return r;
      } catch (e) {
        const cls = classify(errText(e));
        const uri = url.split('?')[0];
        const stale = listLedger({ uri, client }).filter(isStale);
        if (!opts.__lockRetried && cls.kind === KIND.EDIT_LOCK && stale.length) {
          const ok = await recoverUri(uri, { client });
          if (ok) {
            console.log(`[lock] 已释放自己上次遗留的锁，重试加锁：${uri}`);
            const r2 = await orig(Object.assign({}, opts, { __lockRetried: true }));
            capture(r2, url);
            return r2;
          }
        }
        if (cls.hint) console.error(`[lock] ${cls.kind}: ${cls.hint}`);
        throw e;
      }
    }
    if (/_action=UNLOCK/i.test(url)) {
      const r = await orig(opts);
      const h = (url.match(/lockHandle=([^&]+)/) || [])[1];
      if (h) {
        const handle = decodeURIComponent(h);
        dropLock(handle);
        pending.delete(handle);
      }
      return r;
    }
    return orig(opts);
  };

  registerUnlock(async () => {
    for (const [h, rec] of Array.from(pending)) {
      try {
        const r = await replayUnlock(rec);
        if (r.ok || r.stage === 'still-locked') { dropLock(h); pending.delete(h); }
      } catch (e) { /* ignore */ }
    }
  });
  conn.__lockPending = pending;
  return conn;
}

/** MCP 连接式脚本的统一入口：建连 + cookie 会话 + 锁闸 */
async function openConnection(opts = {}) {
  stripProxy();
  if (opts.envFile) applyEnvFile(opts.envFile);
  const { getConfig, createAbapConnection } = libs();
  const conn = createAbapConnection(getConfig());
  await conn.connect();
  if (opts.sessionType !== null) {
    conn.setSessionType(opts.sessionType || 'stateful');
    await ensureCsrf(conn);
  }
  return guardConnection(conn, { envFile: opts.envFile, client: opts.client || process.env.SAP_CLIENT });
}

// ---------------------------------------------------------------- 对象 URI

const URI_BY_TYPE = {
  PROG: (n) => `/sap/bc/adt/programs/programs/${n.toLowerCase()}`,
  INCL: (n) => `/sap/bc/adt/programs/includes/${n.toLowerCase()}`,
  CLAS: (n) => `/sap/bc/adt/oo/classes/${n.toLowerCase()}`,
  INTF: (n) => `/sap/bc/adt/oo/interfaces/${n.toLowerCase()}`,
  TABL: (n) => `/sap/bc/adt/ddic/tables/${n.toLowerCase()}`,
  STRU: (n) => `/sap/bc/adt/ddic/structures/${n.toLowerCase()}`,
  DTEL: (n) => `/sap/bc/adt/ddic/dataelements/${n.toLowerCase()}`,
  TTYP: (n) => `/sap/bc/adt/ddic/tabletypes/${n.toLowerCase()}`,
  DOMA: (n) => `/sap/bc/adt/ddic/domains/${n.toLowerCase()}`,
  VIEW: (n) => `/sap/bc/adt/ddic/views/${n.toLowerCase()}`,
};

function objectUri(type, name, extra) {
  const t = String(type || '').toUpperCase();
  if (t === 'FM') {
    if (!extra) throw new Error('FM 需要函数组：lock.js diag FM <FM名> <函数组>');
    return `/sap/bc/adt/functions/groups/${extra.toLowerCase()}/fmodules/${name.toLowerCase()}`;
  }
  const f = URI_BY_TYPE[t];
  if (!f) throw new Error(`不认识的对象类型 ${type}（可用：${Object.keys(URI_BY_TYPE).join('/')}/FM）`);
  return f(name);
}

/**
 * 自建 axios 会话的脚本用：加锁成功后一句登记
 *   watchLock({ uri, handle, cookies: cookieHeader(), envFile: ENV_FILE,
 *               unlock: () => adt('POST', `${uri}?_action=UNLOCK&lockHandle=${handle}`, {}) })
 */
function watchLock(opts) {
  const rec = recordLock(opts);
  if (rec) {
    // 兜底解锁走 replayUnlock（复刻会话 + 原 handle），不依赖调用方闭包里的变量
    registerUnlock(async () => {
      const r = await replayUnlock(rec);
      if (r.ok) forget(rec);
    });
  }
  return rec;
}

module.exports = {
  ACCEPT_LOCK,
  KIND,
  stripProxy,
  LEDGER_DIR,
  applyEnvFile,
  parseEnvFile,
  recordLock,
  dropLock,
  listLedger,
  forget,
  classify,
  errText,
  replayUnlock,
  recoverUri,
  recoverAll,
  isStale,
  installGuards,
  registerUnlock,
  watchLock,
  guardPipe,
  guardConnection,
  openConnection,
  ensureCsrf,
  objectUri,
};
