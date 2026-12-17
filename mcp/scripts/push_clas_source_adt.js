#!/usr/bin/env node
/**
 * 直连 ADT 推送全局类(CLAS)源码并激活（不经 MCP，绕开 MCP 侧的 401）。
 * 流程: GET discovery(取 CSRF) -> LOCK -> PUT source/main -> UNLOCK -> ACTIVATE -> 回读校验
 *
 * 用法:
 *   CLS=ZCL_XXX SRC_FILE=/abs/x.abap CORR_NR=DEVK900113 \
 *     [SAP_ENV_FILE=/abs/env/onprem/dev.env] node mcp/scripts/push_clas_source_adt.js
 *
 * 注意:
 *   - 必须 proxy:false（本机 HTTP(S)_PROXY 会让写请求 socket hang up）。
 *   - 可传输对象必须给 CORR_NR（父请求号），缺号直接退出，不臆测请求号。
 *   - 集团取 env 文件的 SAP_CLIENT；改可传输对象不带 SAP_CLIENT_OVERRIDE。
 */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const fs = require('fs');
const path = require('path');
const { watchLock, dropLock } = require('./lib/lockguard');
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
const CLS = (process.env.CLS || '').toUpperCase();
const SRC_FILE = process.env.SRC_FILE || '';
const CORR = process.env.CORR_NR || '';

const env = {};
for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Za-z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}
const CLIENT = process.env.SAP_CLIENT_OVERRIDE || env.SAP_CLIENT || '';

if (!CLS || !SRC_FILE) {
  console.error('用法: CLS=ZCL_XXX SRC_FILE=/abs/x.abap CORR_NR=... node scripts/work/push_clas_source_adt.js');
  process.exit(1);
}
if (!fs.existsSync(SRC_FILE)) {
  console.error(`源文件不存在: ${SRC_FILE}`);
  process.exit(1);
}
if (!CORR) {
  console.error('缺少 CORR_NR（可传输对象必须给父请求号），停手。');
  process.exit(1);
}

const source = fs.readFileSync(SRC_FILE, 'utf8').replace(/\r\n/g, '\n');
const lower = CLS.toLowerCase();
const base = `/sap/bc/adt/oo/classes/${lower}`;
const CORR_Q = (first) => `${first ? '?' : '&'}corrNr=${encodeURIComponent(CORR)}`;

const http = axios.create({
  baseURL: env.SAP_URL,
  timeout: 180000,
  validateStatus: () => true,
  auth: { username: env.SAP_USERNAME, password: env.SAP_PASSWORD },
  proxy: false,
  maxBodyLength: Infinity,
  maxContentLength: Infinity,
  ...(CLIENT ? { params: { 'sap-client': CLIENT } } : {}),
});

const cookies = {};
function absorb(res) {
  const sc = res.headers && res.headers['set-cookie'];
  if (!sc) return;
  for (const c of sc) {
    const kv = String(c).split(';')[0];
    const i = kv.indexOf('=');
    if (i > 0) cookies[kv.slice(0, i)] = kv.slice(i + 1);
  }
}
function cookieHeader() {
  return Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
}

let csrf = '';
async function adt(method, url, opts = {}) {
  const res = await http.request({
    method,
    url,
    data: opts.data,
    headers: {
      'x-sap-adt-sessiontype': 'stateful',
      'x-csrf-token': opts.fetchCsrf ? 'fetch' : csrf || 'Fetch',
      Cookie: cookieHeader(),
      ...(opts.headers || {}),
    },
  });
  absorb(res);
  const t = res.headers && (res.headers['x-csrf-token'] || res.headers['X-CSRF-Token']);
  if (t && t !== 'Required') csrf = t;
  return res;
}

// 注意：这里必须抛错而不是 process.exit —— 直接退出会跳过 finally 里的 UNLOCK，
// 对象被锁死后同账号再次 LOCK 会被 403 拒绝，且要等会话超时才自动释放。
function fail(step, res) {
  const e = new Error(`❌ ${step} => ${res.status}`);
  e.adtBody = String(res.data).slice(0, 2000);
  throw e;
}

(async () => {
  console.log(`env=${ENV_FILE} client=${CLIENT} class=${CLS} corr=${CORR} lines=${source.split('\n').length}`);

  let r = await adt('GET', '/sap/bc/adt/discovery', {
    fetchCsrf: true,
    headers: { Accept: 'application/atomsvc+xml' },
  });
  console.log(`csrf => ${csrf ? csrf.slice(0, 12) + '...' : '(none)'}  (discovery ${r.status})`);
  if (!csrf) fail('CSRF', r);

  r = await adt('POST', `${base}?_action=LOCK&accessMode=MODIFY${CORR_Q(false)}`, {
    headers: {
      Accept:
        'application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result;q=0.8, ' +
        'application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result2;q=0.9',
    },
  });
  const lockHandle = String(r.data).match(/<LOCK_HANDLE>([^<]+)<\/LOCK_HANDLE>/)?.[1];
  if (!lockHandle) fail('LOCK', r);
  console.log(`locked => ${lockHandle.slice(0, 12)}...`);
  watchLock({ uri: base, handle: lockHandle, cookies: cookieHeader(), envFile: ENV_FILE });

  let putOk = false;
  try {
    r = await adt('PUT', `${base}/source/main?lockHandle=${encodeURIComponent(lockHandle)}${CORR_Q(false)}`, {
      data: source,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', Accept: 'text/plain' },
    });
    if (r.status >= 400) fail('PUT source', r);
    putOk = true;
    console.log(`PUT source => ${r.status}`);
  } finally {
    const u = await adt('POST', `${base}?_action=UNLOCK&lockHandle=${encodeURIComponent(lockHandle)}`, {});
    console.log(`unlocked => ${u.status}`);
    if (u.status < 300) dropLock(lockHandle);
  }
  if (!putOk) process.exit(2);

  const actBody =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<adtcore:objectReferences xmlns:adtcore="http://www.sap.com/adt/core">' +
    `<adtcore:objectReference adtcore:uri="${base}" adtcore:type="CLAS/OC" adtcore:name="${CLS}"/>` +
    '</adtcore:objectReferences>';
  r = await adt('POST', '/sap/bc/adt/activation?method=activate&preauditRequested=true&version=inactive', {
    data: actBody,
    headers: {
      'Content-Type': 'application/vnd.sap.adt.activation.v1+xml',
      Accept: 'application/vnd.sap.adt.activation.v1+xml',
    },
  });
  const body = String(r.data);
  console.log(`activate => ${r.status}`);
  const failed = /activationExecuted="false"/.test(body);
  const msgs = [...body.matchAll(/<msg[^>]*type="([EAW])"[^>]*>[\s\S]*?<txt>([\s\S]*?)<\/txt>/g)];
  msgs.forEach((m) => console.log(`  [${m[1]}] ${m[2]}`));
  if (failed && msgs.length === 0) console.log('  (raw)', body.slice(0, 800));

  const g = await adt('GET', base, { headers: { Accept: 'application/xml' } });
  const version = String(g.data).match(/adtcore:version="([^"]+)"/)?.[1];
  console.log(`final version => ${version}`);

  const gs = await adt('GET', `${base}/source/main`, { headers: { Accept: 'text/plain' } });
  const live = String(gs.data).replace(/\r\n/g, '\n');
  const same = live.trim() === source.trim();
  console.log(`回读比对 => ${same ? '一致' : '不一致'} (live ${live.length} chars)`);
  if (!same) {
    fs.writeFileSync('/tmp/clas_live_after_push.abap', live, 'utf8');
    console.log('现网内容已存 /tmp/clas_live_after_push.abap');
  }

  if (failed || version !== 'active' || !same) {
    console.log('DONE(WITH ISSUES)');
    process.exit(3);
  }
  console.log('DONE');
})().catch((e) => {
  if (e.adtBody) {
    console.error(e.message);
    console.error(e.adtBody);
  } else {
    const d = e.response ? `${e.response.status} ${String(e.response.data).slice(0, 800)}` : e.message;
    console.error('ERR', d);
  }
  process.exit(1);
});
