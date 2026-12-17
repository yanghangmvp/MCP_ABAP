#!/usr/bin/env node
/**
 * 直连 ADT 激活任意仓库对象（绕过 MCP 的 ActivateObjects）。
 *
 * 背景：MCP `ActivateObjects` 在本系统稳定返回 403「CSRF 令牌验证失败」，
 *       同一批对象改用直连 activation 端点即成功（本脚本）。
 *
 * 用法：
 *   node mcp/scripts/activate_obj.js TTYP ZBPM_ISP014_VKGRP_T
 *   node scripts/work/activate_obj.js STRU ZBPM_ISP014_HEAD_S
 *   node scripts/work/activate_obj.js FUGR/FF ZBPM_ISP014 ZFG_ISP014
 *   node scripts/work/activate_obj.js PROG ZFID004
 * 可选环境变量：
 *   SAP_ENV_FILE     默认 工作区 env/onprem/dev.env（或 mcp/src/env/onprem/dev.env）
 *   SAP_CLIENT_OVERRIDE  覆盖集团（默认取 env 的 SAP_CLIENT）
 *   PREAUDIT         默认 true；传 0 关闭预检查
 */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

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

const envFile = process.env.SAP_ENV_FILE || DEFAULT_ENV_FILE;
const env = {};
for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
  delete process.env[k];
}
process.env.NO_PROXY = '*';

const CLIENT = process.env.SAP_CLIENT_OVERRIDE || env.SAP_CLIENT || '';

// 对象类型 → ADT 路径模板（{n} = 小写对象名，{g} = 小写函数组）
const URI_MAP = {
  TTYP: '/sap/bc/adt/ddic/tabletypes/{n}',
  STRU: '/sap/bc/adt/ddic/structures/{n}',
  DTEL: '/sap/bc/adt/ddic/dataelements/{n}',
  DOMA: '/sap/bc/adt/ddic/domains/{n}',
  TABL: '/sap/bc/adt/ddic/tables/{n}',
  DDLS: '/sap/bc/adt/ddic/ddl/sources/{n}',
  CLAS: '/sap/bc/adt/oo/classes/{n}',
  INTF: '/sap/bc/adt/oo/interfaces/{n}',
  PROG: '/sap/bc/adt/programs/programs/{n}',
  FUGR: '/sap/bc/adt/functions/groups/{n}',
  'FUGR/FF': '/sap/bc/adt/functions/groups/{g}/fmodules/{n}',
  'FUGR/I': '/sap/bc/adt/functions/groups/{g}/includes/{n}',
  MSAG: '/sap/bc/adt/messageclass/{n}',
};

const connId = randomUUID().replace(/-/g, '');
const cookies = {};
let csrf = '';

const http = axios.create({
  baseURL: env.SAP_URL.replace(/\/$/, ''),
  timeout: 120000,
  validateStatus: () => true,
  proxy: false,
  auth: { username: env.SAP_USERNAME, password: env.SAP_PASSWORD },
});

async function adt(method, url, data, h) {
  const headers = {
    Accept: '*/*',
    'sap-client': CLIENT,
    'sap-adt-connectionid': connId,
    'x-sap-adt-sessiontype': 'stateful',
    'x-csrf-token': 'Fetch',
  };
  const ck = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  if (ck) headers.Cookie = ck;
  if (csrf) headers['x-csrf-token'] = csrf;
  Object.assign(headers, h || {});
  const res = await http.request({ method, url, data, headers });
  for (const c of res.headers['set-cookie'] || []) {
    const p = c.split(';')[0];
    const i = p.indexOf('=');
    cookies[p.slice(0, i)] = p.slice(i + 1);
  }
  const t = res.headers['x-csrf-token'];
  if (t) csrf = t;
  return res;
}

(async () => {
  const type = (process.argv[2] || '').toUpperCase();
  const name = (process.argv[3] || '').toUpperCase();
  const group = (process.argv[4] || '').toLowerCase();
  const tpl = URI_MAP[type];
  if (!tpl) {
    console.error('未知对象类型:', type, '| 支持:', Object.keys(URI_MAP).join(' '));
    process.exit(1);
  }
  if (!name) {
    console.error('用法: node scripts/work/activate_obj.js <TYPE> <NAME> [GROUP]');
    process.exit(1);
  }
  const uri = tpl.replace('{n}', name.toLowerCase()).replace('{g}', group);

  // 先 GET 一次对象本体，建立会话 + 拿 CSRF 与 cookie
  const r0 = await adt('GET', uri);
  console.log(`[prime] GET ${uri} -> ${r0.status}, csrf=${csrf ? 'yes' : 'NO'}`);
  if (!csrf) {
    console.error('[prime] 未取到 CSRF token，SAP 响应片段：', String(r0.data).slice(0, 300));
    process.exit(2);
  }

  const preaudit = process.env.PREAUDIT === '0' ? 'false' : 'true';
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<adtcore:objectReferences xmlns:adtcore="http://www.sap.com/adt/core">\n'
    + `  <adtcore:objectReference adtcore:uri="${uri}?version=inactive" adtcore:name="${name}"/>\n`
    + '</adtcore:objectReferences>';

  const r1 = await adt(
    'POST',
    `/sap/bc/adt/activation?method=activate&preauditRequested=${preaudit}`,
    xml,
    { 'Content-Type': 'application/xml', Accept: 'application/xml' },
  );
  const body = String(r1.data);
  console.log(`[activate] POST activation -> ${r1.status}`);
  const ok = /adtcore:type="[^"]*"|severity="OK"|<i18n:message/i.test(body) && r1.status === 200;
  console.log(body.slice(0, 1500));
  const failed = /severity="(ERROR|error)"/.test(body);
  console.log(failed ? '[结果] FAILED（见上方 severity="ERROR" 明细）' : ok ? '[结果] 请求已受理' : '[结果] 状态未知，请看原始响应');
})();
