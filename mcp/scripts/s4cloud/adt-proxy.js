#!/usr/bin/env node
/**
 * S/4HANA Cloud ABAP Environment —— ADT 会话注入代理
 *
 * ============ 为什么需要它 ============
 * 公有云租户的 ADT 走 "浏览器 SSO（SAML→IAS）→ reentrance ticket → HTTP 安全会话" 这条链，
 * 凭据是 **会话 Cookie**（`SAP_SESSIONID_<SID>_<CLIENT>=...`）。
 * 而 `@mcp-abap-adt/core` v7.0.3 的服务层只实现了 basic / jwt 两种认证（见
 * dist/server/BaseMcpServer.js 的注释："certificate/kerberos/saml ... are NOT implemented here"），
 * 无法直接把会话 Cookie 交给它。
 *
 * 实测（2026-09-30）：
 *     会话 Cookie + `Authorization: Basic <任意>` → 200 ✅（Basic 头被忽略）
 *     会话 Cookie + `Authorization: Bearer <任意>` → 401 ❌（Bearer 会抢占）
 * 所以本代理**去掉 Authorization、注入 Cookie** 后转发，MCP 侧配 basic 即可无侵入接入。
 *
 * ============ 用法 ============
 *   S4_API_HOST=my000000-api.s4hana.sapcloud.cn node adt-proxy.js [port]   # 默认 9797
 *   # 或 S4_ROOT 已指向工作区时，会话文件自动从 $S4_ROOT/env/s4cloud/ 取
 *
 * MCP 侧：
 *   SAP_URL=http://127.0.0.1:<port>   SAP_CLIENT=080   SAP_SYSTEM_TYPE=cloud
 *   SAP_AUTH_TYPE=basic               SAP_USERNAME/PASSWORD 随便填（会被代理丢弃）
 *
 * 会话文件：默认 $S4_ROOT/env/s4cloud/.s4cloud-session，可用 S4_SESSION 覆盖；
 *           每次请求现读，刷新会话无需重启代理。
 * 刷新会话：node s4cloud-sso-auto.js
 */
'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

// 工作根目录：优先 S4_ROOT，否则从脚本位置向上找含 env/ 的目录
const resolveRoot = () => {
  if (process.env.S4_ROOT) return path.resolve(process.env.S4_ROOT);
  let d = __dirname;
  for (let i = 0; i < 5; i += 1) {
    if (fs.existsSync(path.join(d, 'env'))) return d;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return '';
};
const ROOT = resolveRoot();

const PORT = Number(process.argv[2] || process.env.S4_PROXY_PORT || 9797);
// 目标域名：公有云每个租户不同，不给默认值，避免连错系统
const TARGET_HOST = process.env.S4_API_HOST || process.env.SAP_URL_HOST || '';
if (!TARGET_HOST) {
  console.error('缺少目标域名。请设置 S4_API_HOST，例如：'
    + '\n  export S4_API_HOST=my000000-api.s4hana.sapcloud.cn');
  process.exit(1);
}
const SESSION_FILE = process.env.S4_SESSION
  || (ROOT ? path.join(ROOT, 'env', 's4cloud', '.s4cloud-session') : '');
if (!SESSION_FILE) {
  console.error('未找到会话文件位置。请设置 S4_ROOT（工作区根）或 S4_SESSION（直接指定文件）。');
  process.exit(1);
}
const LOG = process.env.S4_PROXY_LOG || '/tmp/s4cloud-proxy.log';

function log(line) {
  const s = `[${new Date().toISOString()}] ${line}\n`;
  fs.appendFileSync(LOG, s);
}
log('--- proxy start ---');

function sessionCookies() {
  try {
    return fs.readFileSync(SESSION_FILE, 'utf8').trim();
  } catch {
    return '';
  }
}

// ★ 公有云关键：ADT 的 lock → PUT → unlock 必须落在**同一个 ABAP 会话**上。
//   曾经的做法是每个请求都用会话文件里的固定 Cookie 覆盖，看似"稳定"，实则致命：
//   SAP 在响应里 Set-Cookie 下发新的 SAP_SESSIONID 后，下一次请求又被旧值顶回去，
//   于是每个请求都被 SAP 当成新会话 ⇒ LOCK 的 handle 在 PUT 时失效（423）或入队锁残留（EU510）。
//   正确做法：代理自己维护一份持续 Cookie（从会话文件初始化，后续跟随 Set-Cookie 演进）。
const CONNECTION_ID = process.env.SAP_ADT_CONNECTION_ID || 's4cloud-adt-conn-01';

// 进程内 cookie jar：name -> value
const jar = Object.create(null);
function jarLoad() {
  for (const part of sessionCookies().split(';')) {
    const s = part.trim();
    if (!s) continue;
    const i = s.indexOf('=');
    if (i > 0) jar[s.slice(0, i).trim()] = s.slice(i + 1).trim();
  }
}
function jarHeader() {
  return Object.keys(jar).map((k) => `${k}=${jar[k]}`).join('; ');
}
function jarUpdate(setCookie) {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const raw of list) {
    const [pair] = String(raw).split(';');
    const i = pair.indexOf('=');
    if (i <= 0) continue;
    const k = pair.slice(0, i).trim();
    const v = pair.slice(i + 1).trim();
    if (/max-age=0/i.test(raw) || v === '') delete jar[k];
    else jar[k] = v;
  }
}
jarLoad();

const server = http.createServer((creq, cres) => {
  const headers = { ...creq.headers };
  delete headers.host;
  delete headers.authorization;      // ★ 关键：Bearer 会抢占会话，直接去掉
  delete headers['content-length']; // 交给 https 模块按流重算
  delete headers['accept-encoding'];

  // 客户端自带 cookie 时以其为准（并同步进 jar），否则用 jar
  const clientCookie = creq.headers.cookie;
  if (clientCookie) {
    for (const part of clientCookie.split(';')) {
      const s = part.trim();
      if (!s) continue;
      const i = s.indexOf('=');
      if (i > 0) jar[s.slice(0, i).trim()] = s.slice(i + 1).trim();
    }
  }
  const cookie = jarHeader();
  if (cookie) headers.cookie = cookie;
  headers.host = TARGET_HOST;

  // 仅在 ADT 资源上钉住连接，OData 等其它服务不受影响
  if (creq.url && creq.url.startsWith('/sap/bc/adt')) {
    const given = creq.headers['sap-adt-connection-id'];
    headers['sap-adt-connection-id'] = given || CONNECTION_ID;
  }

  const preq = https.request(
    { host: TARGET_HOST, port: 443, method: creq.method, path: creq.url, headers },
    (pres) => {
      // ★ 跟随 SAP 下发的会话演进，保证后续请求仍落在同一个 ABAP 会话
      if (pres.headers['set-cookie']) jarUpdate(pres.headers['set-cookie']);
      const out = { ...pres.headers };
      delete out['transfer-encoding'];
      delete out.connection;
      // 会话 Cookie 名带租户 SID 与集团，不写死，取任意 SAP_SESSIONID_* 打印前 8 位即可
      const sidKey = Object.keys(jar).find((k) => k.startsWith('SAP_SESSIONID_'));
      log(
        `${creq.method} ${creq.url} -> ${pres.statusCode} ${out['content-type'] || ''}` +
          ` auth=${out['sap-authenticated'] || '-'} sid=${sidKey ? jar[sidKey].slice(0, 8) : '-'}`,
      );
      cres.writeHead(pres.statusCode || 502, out);
      pres.pipe(cres);
    },
  );

  preq.on('error', (e) => {
    log(`ERR ${creq.method} ${creq.url} -> ${e.message}`);
    if (!cres.headersSent) cres.writeHead(502, { 'Content-Type': 'text/plain' });
    cres.end(`proxy error: ${e.message}`);
  });

  creq.pipe(preq);
});

server.listen(PORT, '127.0.0.1', () => {
  const ok = !!sessionCookies();
  log(`listening on http://127.0.0.1:${PORT}  ->  https://${TARGET_HOST}`);
  log(`session file: ${SESSION_FILE} (${ok ? '已加载' : '缺失，请先跑 s4cloud-sso-auto.js'})`);
  process.stdout.write(`proxy on http://127.0.0.1:${PORT}  session=${ok ? 'loaded' : 'MISSING'}\n`);
});
