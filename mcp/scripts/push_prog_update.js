/**
 * 更新已存在 REPORT 程序的源码：lock -> PUT source/main -> unlock（不激活，激活交给 activate_obj.js）
 * 与 push_include_source.js 同源，区别只在目标 URI 是 programs/programs/<prog>/source/main。
 *
 * 用法：
 *   SRC_FILE=/abs/path/x.abap PROG_NAME=ZMY_PROG CORR_NR=DEVK900487 \
 *   node mcp/scripts/push_prog_update.js
 *
 * 可选：CORR_NR 指定传输请求（默认取 LOCK 响应里的 CORRNR）。
 * 注意：必须 proxy:false —— 本机 HTTP(S)_PROXY 指向 127.0.0.1，会让 ADT 请求打到代理上。
 */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const fs = require('fs');
const path = require('path');
const { watchLock, dropLock } = require('./lib/lockguard');
const { randomUUID } = require('crypto');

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
const MCP_PROJECT = MCP;
const axios = require(require.resolve('axios', { paths: [MCP_PROJECT] }));

const ENV_FILE = process.env.SAP_ENV_FILE || DEFAULT_ENV_FILE;
const envText = fs.readFileSync(ENV_FILE, 'utf8');
const env = {};
for (const line of envText.split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}

const PROG = process.env.PROG_NAME;
const CLIENT = process.env.SAP_CLIENT_OVERRIDE || env.SAP_CLIENT || '';
const SRC_FILE = process.env.SRC_FILE;
if (!PROG) {
  console.error('PROG_NAME not set');
  process.exit(1);
}
if (!SRC_FILE) {
  console.error('SRC_FILE not set');
  process.exit(1);
}
const SRC = fs.readFileSync(SRC_FILE, 'utf8');

const connId = randomUUID().replace(/-/g, '');
let cookies = {};
let csrf = '';

const http = axios.create({
  baseURL: env.SAP_URL,
  timeout: 120000,
  validateStatus: () => true,
  auth: { username: env.SAP_USERNAME, password: env.SAP_PASSWORD },
  proxy: false,
  ...(CLIENT ? { params: { 'sap-client': CLIENT } } : {}),
});

function cookieHeader() {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function adt(method, url, data, extraHeaders = {}) {
  const headers = {
    Accept: 'application/xml',
    'sap-adt-connectionid': connId,
    'x-sap-adt-sessiontype': 'stateful',
    ...(cookieHeader() ? { Cookie: cookieHeader() } : {}),
    ...(csrf ? { 'x-csrf-token': csrf } : {}),
    ...extraHeaders,
  };
  const res = await http.request({ method, url, data, headers });
  for (const c of res.headers['set-cookie'] || []) {
    const [pair] = c.split(';');
    const idx = pair.indexOf('=');
    if (idx > 0) cookies[pair.slice(0, idx)] = pair.slice(idx + 1);
  }
  const t = res.headers['x-csrf-token'];
  if (t) csrf = t;
  return res;
}

function pick(xml, tag) {
  const m = String(xml).match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return m ? m[1] : '';
}

(async () => {
  const progUri = `/sap/bc/adt/programs/programs/${PROG.toLowerCase()}`;
  const srcUri = `${progUri}/source/main`;
  let lockHandle = null;

  try {
    let r = await adt('GET', srcUri, null, { Accept: 'text/plain', 'x-csrf-token': 'Fetch' });
    if (r.status >= 400) throw new Error(`Read failed: ${r.status} ${String(r.data).slice(0, 300)}`);
    console.log('[0] session primed, csrf =', !!csrf, ', remote source size =', String(r.data).length,
      ', local size =', SRC.length);

    const wantCorr = process.env.CORR_NR || '';
    r = await adt('POST',
      `${progUri}?_action=LOCK&accessMode=MODIFY${wantCorr ? `&corrNr=${encodeURIComponent(wantCorr)}` : ''}`, null,
      { Accept: 'application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result' });
    if (r.status >= 400) throw new Error(`Lock failed: ${r.status} ${String(r.data).slice(0, 500)}`);
    lockHandle = pick(r.data, 'LOCK_HANDLE');
    const respCorr = pick(r.data, 'CORRNR');
    const corrNr = wantCorr || respCorr;
    console.log('[1] locked, handle =', lockHandle, ', SAP 返回 corrNr =', respCorr || '(空)', ', 本次使用 =', corrNr || '(空)');
    watchLock({ uri: progUri, handle: lockHandle, cookies: cookieHeader(), envFile: ENV_FILE, corrNr: corrNr || '' });

    r = await adt('PUT', `${srcUri}?lockHandle=${encodeURIComponent(lockHandle)}${corrNr ? `&corrNr=${corrNr}` : ''}`,
      SRC, { 'Content-Type': 'text/plain; charset=utf-8', Accept: 'text/plain' });
    if (r.status >= 400) throw new Error(`Update failed: ${r.status} ${String(r.data).slice(0, 800)}`);
    console.log('[2] source updated, sent size =', SRC.length);

    await adt('POST', `${progUri}?_action=UNLOCK&lockHandle=${encodeURIComponent(lockHandle)}`, null);
    dropLock(lockHandle);
    lockHandle = null;
    console.log('[3] unlocked — 下一步请用 activate_obj.js PROG', PROG, '激活');
  } catch (e) {
    console.error('ERROR:', e.message);
    if (lockHandle) {
      try {
        await adt('POST', `${progUri}?_action=UNLOCK&lockHandle=${encodeURIComponent(lockHandle)}`, null);
        console.log('[!] lock released after error');
      } catch { /* ignore */ }
    }
    process.exitCode = 1;
  }
})();
