#!/usr/bin/env node
/**
 * S/4HANA Cloud —— 自动续期 ADT 会话（无需人工每次点浏览器）
 *
 * 背景：这套租户的 ADT 既不走 OAuth 也不支持 Basic，只能
 *   SAML(IAS) 登录 → 一次性 reentrance ticket → 换 HTTP 会话 Cookie。
 *   以前每次会话过期都要人手动开浏览器、粘贴链接、点登录。
 *
 * 本脚本用 Playwright 的**持久化 profile** 把 IAS 登录态留在磁盘：
 *   1. 第一次（profile 为空）需要人工在弹窗里登录一次；
 *   2. 之后只要 IAS 的 SSO Cookie 还有效，脚本打开票据页就会自动跳回，
 *      全程无人值守，自己建好 ADT 会话并写入会话文件。
 *   3. 若提供了 env/s4cloud/ias.env（IAS_USER / IAS_PASSWORD），连登录页也自动填表提交。
 *
 * 用法：
 *   node s4cloud-sso-auto.js                      # 有头，缺登录时留窗口给人操作
 *   node s4cloud-sso-auto.js --headless           # 静默，失败即退出（自动化用）
 *   node s4cloud-sso-auto.js --client 080 --session <file>
 *
 * 退出码：0 成功；2 需要人工登录；1 其它失败
 * 日志：/tmp/sso-auto.log
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

// 依赖延迟加载：没装依赖时给一句人话，而不是一屏 require 堆栈
const getChromium = () => {
  try {
    return require('playwright-core').chromium;
  } catch {
    console.error('缺少依赖 playwright-core。二选一：'
      + '\n  cd mcp/src && npm install          # 源码部署装一次'
      + '\n  或用 mcp/releases 的整包（已含 node_modules）');
    process.exit(1);
  }
};

const argOf = (name, dft) => {
  // 支持 --name=value 与 --name value 两种写法
  const eqHit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eqHit) return eqHit.split('=').slice(1).join('=');
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length && !process.argv[i + 1].startsWith('--')) {
    return process.argv[i + 1];
  }
  return dft;
};

const CLIENT = argOf('client', process.env.S4_CLIENT || '080');
const UI_HOST = argOf('ui', process.env.S4_UI_HOST || 'https://my000000.s4hana.sapcloud.cn');
const API_HOST = argOf('api', process.env.S4_API_HOST || 'https://my000000-api.s4hana.sapcloud.cn');

// 工作根目录：优先 S4_ROOT；否则从脚本位置向上找含 env/ 的目录（工作区布局）
// 找不到就报错，不给一个猜的默认值——猜错只会让会话文件落到奇怪的位置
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
const ENV_DIR = process.env.S4_ENV_DIR
  || (ROOT ? path.join(ROOT, 'env', 's4cloud') : '');
if (!ENV_DIR) {
  console.error('未找到工作根目录（含 env/ 的目录）。请设置 S4_ROOT，例如：'
    + '\n  export S4_ROOT=$HOME/my-abap-ws    # 该目录下应有 env/s4cloud/');
  process.exit(1);
}
const SESSION_FILE = argOf('session', process.env.S4_SESSION || path.join(ENV_DIR, '.s4cloud-session'));
const PROFILE = argOf('profile', process.env.S4_PROFILE || path.join(ENV_DIR, '.ias-profile'));
const IAS_ENV = argOf('ias-env', path.join(ENV_DIR, 'ias.env'));
const HEADLESS = process.argv.includes('--headless');
const WAIT_MS = Number(argOf('wait', '300000'));
const LOG = '/tmp/sso-auto.log';

// 浏览器可执行文件：留空则用 Playwright 自带 chromium。
// 若 Playwright 版本与已下载的 chromium 目录不匹配（期望 1248 装的 1243 这类），
// 用 --chrome=<可执行文件路径> 或环境变量 PW_CHROME 直接指定，省掉重新下载。
const EXE = argOf('chrome', process.env.PW_CHROME || '');

// 回跳地址：SAP 只接受 localhost 形态（用 127.0.0.1 或怪端口会被 400 拒）。
// 不需要真的监听端口——下面用 page.route 在浏览器内把这个请求截住，取出票据即可。
const PORT = Number(argOf('port', process.env.S4_PORT || '55812'));
const REDIRECT = `http://localhost:${PORT}/adt/redirect`;

function log(line) {
  const s = `[${new Date().toISOString()}] ${line}\n`;
  try { fs.appendFileSync(LOG, s); } catch { /* ignore */ }
  process.stdout.write(s);
}

function readIasCreds() {
  try {
    const txt = fs.readFileSync(IAS_ENV, 'utf8');
    const get = (k) => {
      const m = txt.match(new RegExp(`^\\s*${k}\\s*=\\s*(.+)$`, 'm'));
      return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
    };
    const u = get('IAS_USER');
    const p = get('IAS_PASSWORD');
    return u && p ? { user: u, pass: p } : null;
  } catch {
    return null;
  }
}

async function bootstrap(ticket) {
  const url = `${API_HOST}/sap/bc/adt/discovery?sap-client=${CLIENT}`;
  const res = await fetch(url, {
    headers: {
      MYSAPSSO2: ticket,
      'x-sap-security-session': 'Create',
      'X-CSRF-Token': 'fetch',
      Accept: 'application/atomsvc+xml',
    },
  });
  const ct = res.headers.get('content-type') || '';
  const body = await res.text();
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const isAdt = /atomsvc\+xml|application\/xml|atom\+xml/.test(ct) || body.includes('<app:service');
  log(`[session] HTTP ${res.status}  ${ct}  ${body.length} 字符  ADT=${isAdt ? '是' : '否'}`);
  if (!isAdt) return { ok: false, reason: `票据换会话失败（HTTP ${res.status}）` };

  const jar = {};
  for (const c of cookies) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    if (i > 0) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  }
  const keep = Object.keys(jar).filter((k) => /^SAP_SESSIONID|^sap-usercontext|^sap-ssolist/i.test(k));
  const cookieStr = keep.map((k) => `${k}=${jar[k]}`).join('; ');
  if (!cookieStr) return { ok: false, reason: '响应里没有会话 Cookie' };

  fs.writeFileSync(SESSION_FILE, cookieStr + '\n', { mode: 0o600 });

  // 只用 Cookie 复测，确认会话真的可用
  let replayStatus = 0;
  try {
    const r2 = await fetch(`${API_HOST}/sap/bc/adt/repository/nodestructure?sap-client=${CLIENT}`, {
      headers: { Cookie: cookieStr, Accept: 'application/xml' },
    });
    replayStatus = r2.status;
    await r2.text();
  } catch (e) {
    log(`[session] 复测异常 ${e.message}`);
  }

  return {
    // 判定标准：discovery 返回了 ADT 数据且拿到了含 SAP_SESSIONID 的会话 Cookie。
    // 复测端点（nodestructure）非 2xx 不代表会话不可用，只作参考，不参与判定。
    ok: keep.some((k) => /^SAP_SESSIONID/i.test(k)),
    status: res.status,
    ct,
    hasSessionId: keep.some((k) => /^SAP_SESSIONID/i.test(k)),
    replayStatus,
    cookieLen: cookieStr.length,
  };
}

// 在 IAS 登录页自动填表（只在提供了 ias.env 时启用）
async function tryAutoLogin(page, creds) {
  try { await page.waitForLoadState('domcontentloaded', { timeout: 15000 }); } catch { /* ignore */ }
  try { await page.waitForTimeout(1500); } catch { /* ignore */ }

  const info = await page.evaluate(() => ({
    url: location.href,
    title: document.title,
    inputs: [...document.querySelectorAll('input')].map((i) => ({ n: i.name, id: i.id, t: i.type })),
    buttons: [...document.querySelectorAll('button, input[type=submit]')]
      .map((b) => (b.innerText || b.value || '').trim()).filter(Boolean).slice(0, 12),
  })).catch(() => null);
  log('[ias] 页面结构 ' + JSON.stringify(info));

  const userSel = 'input[name="j_username"], input#j_username, input[name="username"], input#username, input[type="email"]';
  const passSel = 'input[name="j_password"], input#j_password, input[name="password"], input#password, input[type="password"]';
  try {
    const u = page.locator(userSel).first();
    if (await u.count() === 0) { log('[ias] 没找到账号输入框'); return false; }
    await u.fill(creds.user);
    const p = page.locator(passSel).first();
    if (await p.count() === 0) { log('[ias] 没找到密码输入框'); return false; }
    await p.fill(creds.pass);
    const btn = page.locator('button[type="submit"], input[type="submit"], #logOnFormSubmit').first();
    if (await btn.count() > 0) await btn.click();
    else await p.press('Enter');
    log('[ias] 已自动提交登录表单');
    return true;
  } catch (e) {
    log(`[ias] 自动填表失败：${e.message}`);
    return false;
  }
}

(async () => {
  if (EXE && !fs.existsSync(EXE)) {
    log(`[fatal] 找不到浏览器：${EXE}`);
    process.exit(1);
  }
  fs.mkdirSync(PROFILE, { recursive: true });
  log(`==== 自动 SSO  client=${CLIENT}  headless=${HEADLESS} ====`);

  const ctx = await getChromium().launchPersistentContext(PROFILE, {
    executablePath: EXE || undefined,
    headless: HEADLESS,
    ignoreHTTPSErrors: true,
    viewport: HEADLESS ? { width: 1280, height: 900 } : null,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled',
      // 沙箱会注入 HTTP_PROXY 环境变量，Chrome 会继承它并挡住到 IAS 的 POST。
      // 这里必须显式禁用代理，否则页面会停在 SAML 表单不动。
      '--no-proxy-server',
    ],
  });

  const page = ctx.pages()[0] || await ctx.newPage();
  let ticket = '';
  const grab = (u) => {
    if (ticket) return;
    try {
      const t = new URL(u).searchParams.get('reentrance-ticket');
      if (t) { ticket = t; log(`[ticket] 已捕获（${t.length} 字符）`); }
    } catch { /* ignore */ }
  };
  page.on('request', (r) => grab(r.url()));
  page.on('framenavigated', (f) => grab(f.url()));

  // 拦截回跳请求：拿到 ticket 后直接返回一个空页，避免依赖本地端口监听
  await page.route('**/adt/redirect*', async (route) => {
    grab(route.request().url());
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<h2>SSO ok</h2>' }).catch(() => {});
  });
  page.on('requestfailed', (r) => {
    if (!/\.(png|jpg|css|woff2?|svg)/i.test(r.url())) {
      log(`[net] 失败 ${r.failure()?.errorText || '?'}  ${r.url().slice(0, 110)}`);
    }
  });

  const loginUrl = `${UI_HOST}/sap/bc/adt/core/http/reentranceticket?redirect-url=${encodeURIComponent(REDIRECT)}`;
  log(`[nav] ${loginUrl}`);
  const gres = await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 90000 })
    .catch((e) => { log(`[nav] goto 异常：${e.message.split('\n')[0]}`); return null; });
  log(`[nav] HTTP ${gres ? gres.status() : 'n/a'}`);

  // SAP 返回的是 <body onload="document.forms[0].submit()"> 的 SAML 表单。
  // headless 下 onload 里的 inline 脚本有时不执行，这里补一次手动提交。
  await new Promise((r) => setTimeout(r, 1500));
  try {
    const html = await page.content();
    log(`[dom] ${html.length} 字符 ${JSON.stringify(html.slice(0, 220))}`);
    const n = await page.evaluate(() => document.forms.length);
    if (n > 0) {
      const action = await page.evaluate(() => document.forms[0].action);
      log(`[form] 检测到 ${n} 个表单，手动提交 → ${String(action).slice(0, 80)}`);
      await page.evaluate(() => document.forms[0].submit());
    }
  } catch (e) {
    log(`[form] 提交异常：${e.message}`);
  }

  const creds = readIasCreds();
  const deadline = Date.now() + WAIT_MS;
  let triedAuto = 0;
  let announced = false;
  let lastUrl = '';
  let tick = 0;

  while (Date.now() < deadline && !ticket) {
    await new Promise((r) => setTimeout(r, 1200));
    let u = '';
    try { u = page.url(); } catch { break; }

    // 每次 URL 变化都记一笔，便于判断卡在哪一步
    if (u !== lastUrl) {
      lastUrl = u;
      let t = '';
      try { t = await page.title(); } catch { /* ignore */ }
      log(`[page] ${u}  title=${JSON.stringify(t)}`);
    }

    const onIas = /accounts\.sapcloud\.cn|accounts\.sap\.com|accounts\.cloud\.sap/i.test(u);
    if (onIas && creds && triedAuto < 3) {
      triedAuto += 1;
      await tryAutoLogin(page, creds).catch(() => {});
    }
    if (onIas && !creds && !announced) {
      announced = true;
      log('[wait] IAS 需要登录。窗口已打开，请在里面完成登录（只需这一次，登录态会留在这个 profile 里）');
    }
    tick += 1;
    if (tick % 25 === 0) log(`[wait] 仍在等待，当前 URL=${u}`);
  }

  if (!ticket) {
    log('[fail] 超时未拿到票据');
    if (!HEADLESS) log('[fail] 窗口保持打开，你可以继续在里面登录后重跑一次');
    await ctx.close().catch(() => {});
    process.exit(HEADLESS ? 2 : 2);
  }

  const r = await bootstrap(ticket);
  log(r.ok
    ? `[ok] 会话已写入 ${SESSION_FILE}（${r.cookieLen} 字符，SAP_SESSIONID=${r.hasSessionId ? '有' : '无'}，复测 HTTP ${r.replayStatus}）`
    : `[fail] ${r.reason}`);

  await ctx.close().catch(() => {});
  process.exit(r.ok ? 0 : 1);
})().catch((e) => {
  log(`[fatal] ${e.stack || e.message}`);
  process.exit(1);
});
