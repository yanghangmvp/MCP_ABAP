#!/usr/bin/env node
/**
 * 改对象前的「一次性预取」工具（只读）。
 *
 * 解决什么：改一个已存在对象时，原本要串行跑 get_source / read_textelements×2 /
 *   查 TADIR·E071 / 翻档案 / diff 归档 共 5~6 轮往返。本脚本把这些**并行**发出去，
 *   一轮拿齐，并把结论（现网 vs 归档是否一致、文本元素几条、挂哪个请求号、
 *   档案哪几段相关）直接判给你，不用再自己拼。
 *
 * 用法：
 *   node scripts/work/prep_object.js PROG ZFIR_0237
 *   node scripts/work/prep_object.js FM  ZCBS_ISC001 ZFG_CBS001
 *   node scripts/work/prep_object.js CLAS ZCL_IF_LOG
 *   node scripts/work/prep_object.js INCL ZFIR_0237_TOP
 *
 *   --out=<dir>     指定输出目录（默认 backup/prep_<NAME>_<yyyymmdd_hhmm>）
 *   --client=300    指定集团（默认取 env/dev.env 的 SAP_CLIENT=100）
 *   --json          只打 JSON 摘要，便于后续脚本消费
 *   --no-diff       跳过与本地归档的 diff
 *   --lang=ZH       文本元素语言（默认 env 的 SAP_LANGUAGE 或 ZH）
 *
 * 产出（输出目录内）：
 *   现网源码.abap / 文本符号.txt / 选择文本.txt / 元数据.txt
 *   档案摘录.md / diff_vs_归档.txt / 摘要.json
 *
 * 约定：
 *   - 只读，不做任何 LOCK / PUT / 激活。
 *   - proxy:false（本机代理会让 ADT 请求打到代理上）。
 *   - 异常只印 e.message（axios 错误对象带 Basic Auth 头，会把凭据打到终端）。
 *   - 集团默认 100（可传输对象所属集团）；查 300 业务数据是另一回事，不走本脚本。
 */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { execFileSync } = require('child_process');

// 工作区根：优先 ABAP_WS；否则从脚本位置向上找含 env/ 或 backup/ 的目录
const ROOT = (() => {
  const fromEnv = process.env.ABAP_WS || process.env.SAP_ROOT;
  if (fromEnv) return path.resolve(fromEnv);
  let d = __dirname;
  for (let i = 0; i < 5; i += 1) {
    if (fs.existsSync(path.join(d, 'env')) || fs.existsSync(path.join(d, 'backup'))) return d;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return path.resolve(__dirname, '..');
})();

// axios 所在目录：优先 ABAP_MCP_HOME，其次常见的几处布局
const MCP_PROJECT = (() => {
  const cands = [
    process.env.ABAP_MCP_HOME,
    path.join(ROOT, 'mcp-abap-adt'),
    path.resolve(__dirname, '..', 'src'),
    path.resolve(__dirname, '..'),
  ].filter(Boolean);
  const hit = cands.find((p) => {
    try { require.resolve('axios', { paths: [p] }); return true; } catch { return false; }
  });
  if (!hit) {
    console.error('找不到 axios。请设置 ABAP_MCP_HOME 指向 MCP 安装目录（含 node_modules），'
      + '\n或在该目录执行 npm install。');
    process.exit(2);
  }
  return hit;
})();
const axios = require(require.resolve('axios', { paths: [MCP_PROJECT] }));

// ---------- 参数 ----------
const argv = process.argv.slice(2);
const flag = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  return argv.includes(`--${name}`) ? true : dflt;
};
const positional = argv.filter((a) => !a.startsWith('--'));

const TYPE = (positional[0] || '').toUpperCase();
const NAME = (positional[1] || '').toUpperCase();
let SUB = positional[2] || '';

if (!TYPE || !NAME) {
  console.error(
    'usage: prep_object.js <PROG|INCL|FM|CLAS|INTF|TABL|STRU|DTEL> <NAME> [GROUP] ' +
      '[--out=dir] [--client=100|300] [--json] [--no-diff] [--lang=ZH]',
  );
  process.exit(2);
}
if (TYPE === 'FM' && !SUB) {
  console.error('提示：未传函数组，将按 TFDIR 自动解析（也可显式传第三个参数）。');
}

// 连接配置：2026-11-17 起 env/ 分家，OP 配置在 env/onprem/；旧布局回退 env/
const ENV_FILE = process.env.SAP_ENV_FILE || [
  path.join(ROOT, 'env', 'onprem', 'dev.env'),
  path.join(ROOT, 'env', 'dev.env'),
].find((p) => fs.existsSync(p));
if (!ENV_FILE || !fs.existsSync(ENV_FILE)) {
  console.error('找不到连接配置。请设置 SAP_ENV_FILE，或把配置放到 '
    + 'env/onprem/dev.env（工作区根 ' + ROOT + '）。');
  process.exit(2);
}
const env = {};
for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Za-z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}

const CLIENT = String(flag('client', process.env.SAP_CLIENT_OVERRIDE || env.SAP_CLIENT || ''));
const LANG = String(flag('lang', process.env.SAP_LANGUAGE || env.SAP_LANGUAGE || 'ZH'));
const JSON_ONLY = !!flag('json', false);
const DO_DIFF = !flag('no-diff', false);

const stamp = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
})();
const OUT_DIR = String(flag('out', path.join(ROOT, 'backup', `prep_${NAME}_${stamp}`)));
fs.mkdirSync(OUT_DIR, { recursive: true });

const L = (s) => String(s).toLowerCase();

// ---------- HTTP 底座 ----------
const http = axios.create({
  baseURL: env.SAP_URL,
  timeout: 120000,
  validateStatus: () => true,
  auth: { username: env.SAP_USERNAME, password: env.SAP_PASSWORD },
  proxy: false,
  params: { ...(CLIENT ? { 'sap-client': CLIENT } : {}) },
});

// ★ 每个并行任务必须用**独立会话**（独立 connectionid + 独立 cookie/csrf）。
//   共用一条 stateful 会话并发发请求会被 SAP 判 403（实测：datapreview 全 403），
//   而 ADT 的 403 又会被上层翻成「locked / CSRF 失败」，极难定位。
function newSession(path = '/sap/bc/adt/core/discovery') {
  const cid = randomUUID().replace(/-/g, '');
  const j = {};
  let tok = '';
  const ckh = () => Object.values(j).join('; ');

  const call = async (method, url, data, extra = {}) => {
    const r = await http.request({
      method,
      url,
      data,
      headers: {
        'sap-adt-connectionid': cid,
        'x-sap-adt-sessiontype': 'stateful',
        ...(ckh() ? { Cookie: ckh() } : {}),
        ...(tok ? { 'x-csrf-token': tok } : {}),
        ...extra,
      },
    });
    for (const c of r.headers['set-cookie'] || []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      // 必须存整段 `name=value`：只存 value 会让 Cookie 头退化成裸值，SAP 报「CSRF 令牌验证失败」
      if (i > 0) j[pair.slice(0, i).trim()] = pair;
    }
    if (r.headers['x-csrf-token']) tok = r.headers['x-csrf-token'];
    return r;
  };

  const prime = async () => {
    // Accept 必须是 application/xml —— 用 */* 拿到的 token 对 datapreview 会被判 403
    const r = await call('GET', path, null, { Accept: 'application/xml', 'x-csrf-token': 'Fetch' });
    if (!tok) throw new Error(`csrf fetch failed ${r.status}`);
    return r;
  };

  return { call, prime, get csrf() { return tok; } };
}

// 源码读取：stateless 足够
function srcUri(t, name, sub) {
  switch (t) {
    case 'PROG': return `/sap/bc/adt/programs/programs/${L(name)}/source/main`;
    case 'INCL': return `/sap/bc/adt/programs/includes/${L(name)}/source/main`;
    case 'FM': return `/sap/bc/adt/functions/groups/${L(sub)}/fmodules/${L(name)}/source/main`;
    case 'CLAS': return `/sap/bc/adt/oo/classes/${L(name)}/source/main`;
    case 'INTF': return `/sap/bc/adt/oo/interfaces/${L(name)}/source/main`;
    case 'TABL': return `/sap/bc/adt/ddic/tables/${L(name)}/source/main`;
    case 'STRU': return `/sap/bc/adt/ddic/structures/${L(name)}/source/main`;
    case 'DTEL': return `/sap/bc/adt/ddic/dataelements/${L(name)}`;
    default: throw new Error(`unsupported type ${t}`);
  }
}

async function fetchSource() {
  const res = await http.request({
    method: 'GET',
    url: srcUri(TYPE, NAME, SUB),
    headers: {
      Accept: 'text/plain',
      'sap-adt-connectionid': randomUUID().replace(/-/g, ''),
      'x-sap-adt-sessiontype': 'stateless',
    },
  });
  if (res.status >= 400) throw new Error(`get_source ${res.status}: ${String(res.data).slice(0, 300)}`);
  const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
  const file = path.join(OUT_DIR, '现网源码.abap');
  fs.writeFileSync(file, text, 'utf8');
  return { text, file, lines: text.split('\n').length, chars: text.length };
}

// 文本元素：需要 stateful + CSRF（primer 不能带 textelements Accept，会 406）
async function fetchText(sub) {
  const sess = newSession();
  const tb = `/sap/bc/adt/textelements/programs/${L(NAME)}`;
  await sess.prime();

  const r = await sess.call('GET', `${tb}/source/${sub}`, null, {
    Accept: `application/vnd.sap.adt.textelements.${sub}.v1`,
    'sap-adt-version': 'active',
    'sap-language': LANG,
  });
  if (r.status >= 400) throw new Error(`textelements/${sub} ${r.status}`);
  const raw = String(r.data);
  const file = path.join(OUT_DIR, sub === 'symbols' ? '文本符号.txt' : '选择文本.txt');
  fs.writeFileSync(file, raw, 'utf8');
  return { raw, file, count: countTextEntries(raw, sub) };
}

// 返回体是纯文本：`001=标题` / `T01=执行状态` / `P_MAX  =最大处理条数`；
// `@MaxLength:n` 是属性行，不算条目。
function countTextEntries(raw, sub) {
  const lines = String(raw).split(/\r?\n/);
  const re = sub === 'symbols' ? /^(?:\d{3}|T\d{2})\s*=/ : /^[A-Za-z0-9_]{3,}\s*=/;
  return lines.filter((l) => re.test(l.trim())).length;
}

// ---------- SQL 数据预览 ----------
// ★ 同一会话内**串行**发查询：datapreview 并发会被 403。
async function sqlRunner() {
  const sess = newSession();
  await sess.prime();
  return async function runSql(query, rows = 50) {
    const r = await sess.call('POST', `/sap/bc/adt/datapreview/freestyle?rowNumber=${rows}`, query, {
      'Content-Type': 'text/plain; charset=utf-8',
      Accept: 'application/xml, application/vnd.sap.adt.datapreview.table.v1+xml',
    });
    if (r.status >= 400) {
      const msg = (String(r.data).match(/<message[^>]*>([^<]*)<\/message>/) || [])[1] || `HTTP ${r.status}`;
      const body = String(r.data).replace(/\s+/g, ' ').slice(0, 200);
      throw new Error(`sql ${r.status}: ${msg} | ${body}`);
    }
    return parsePreview(r.data);
  };
}

// 单次查询（独立会话），用于主流程前的必要解析
async function quickSql(query, rows = 10) {
  const s = newSession();
  await s.prime();
  const r = await s.call('POST', `/sap/bc/adt/datapreview/freestyle?rowNumber=${rows}`, query, {
    'Content-Type': 'text/plain; charset=utf-8',
    Accept: 'application/xml, application/vnd.sap.adt.datapreview.table.v1+xml',
  });
  if (r.status >= 400) {
    const msg = (String(r.data).match(/<message[^>]*>([^<]*)<\/message>/) || [])[1] || `HTTP ${r.status}`;
    throw new Error(`sql ${r.status}: ${msg}`);
  }
  return parsePreview(r.data);
}

// FM 的函数组名未必等于调用方传的值 —— 以 TFDIR-PNAME（SAPL<组>）为准。
// 实测 ZCBS_ISC001 的包含程序是 SAPLZCBS_ISC001，传 ZFG_CBS001 也能读到源码（ADT 宽松匹配），
// 但 TADIR/E071 的归属要按真实组名查，否则查不到。
async function resolveFuncGroup(fm, given) {
  try {
    const r = await quickSql(`SELECT funcname, pname FROM tfdir WHERE funcname = '${fm}'`);
    if (r.rows.length) {
      const p = String(r.rows[0][1] || '');
      if (p.startsWith('SAPL')) return p.slice(4);
      if (p) return p;
    }
  } catch {
    /* 解析失败退回调用方给的值 */
  }
  return given;
}

function parsePreview(xml) {
  const s = String(xml);
  const blocks = s.match(/<dataPreview:columns>[\s\S]*?<\/dataPreview:columns>/g) || [];
  const cols = [];
  const vals = [];
  for (const b of blocks) {
    cols.push((b.match(/dataPreview:name="([^"]*)"/) || [])[1] || '');
    const out = [];
    const re = /<dataPreview:data(?:\s*\/>|>([\s\S]*?)<\/dataPreview:data>)/g;
    let m;
    while ((m = re.exec(b)) !== null) out.push(m[1] === undefined ? '' : unesc(m[1]));
    vals.push(out);
  }
  const n = vals.length ? Math.max(...vals.map((v) => v.length)) : 0;
  const rows = [];
  for (let i = 0; i < n; i++) rows.push(vals.map((v) => (v[i] === undefined ? '' : v[i])));
  return { cols, rows };
}

const unesc = (s) =>
  String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

// ---------- 元数据（串行，单会话）----------
async function fetchMeta() {
  const out = { client: CLIENT, tadir: null, includes: [], trdir: null, tfdir: null, transports: [], errors: [] };
  let runSql;
  try {
    runSql = await sqlRunner();
  } catch (e) {
    out.errors.push(`sql session: ${e.message}`);
    return out;
  }

  const step = async (label, fn) => {
    try {
      await fn();
    } catch (e) {
      out.errors.push(`${label}: ${String(e.message).slice(0, 140)}`);
    }
  };

  // FM 在 TADIR / E071 里都挂在函数组（FUGR）名下，两个名字都试
  const lookupNames = TYPE === 'FM' ? [...new Set([SUB, NAME].filter(Boolean))] : [NAME];

  await step('TADIR', async () => {
    for (const nm of lookupNames) {
      const r = await runSql(
        `SELECT pgmid, object, obj_name, devclass, korrnum, delflag, masterlang FROM tadir WHERE obj_name = '${nm}'`,
        20,
      );
      if (r.rows.length) {
        const [pgmid, object, objName, devclass, korrnum, delflag, masterlang] = r.rows[0];
        out.tadir = { pgmid, object, objName, devclass, korrnum, delflag, masterlang };
        break;
      }
    }
  });

  if (TYPE === 'PROG') {
    await step('D010INC', async () => {
      const r = await runSql(`SELECT master, include FROM d010inc WHERE master = '${NAME}'`, 300);
      // 只留业务 include：剔掉系统 include（<REPINI>、%_CABAP、DB__SSEL）与类池/接口池（CX_*====CU 这类）
      const user = r.rows
        .map((x) => x[1])
        .filter(
          (x) =>
            x &&
            /^[A-Z0-9_]/.test(x) &&
            !/^(DB__|%_)/.test(x) &&
            !/^(CX|CL|IF)_/.test(x) &&
            !/={2,}/.test(x) &&
            !/=(CT|CU|IT|IU|CO|CP|CI|CC)$/.test(x),
        );
      out.includes = [...new Set(user)];
    });
    await step('TRDIR', async () => {
      const r = await runSql(`SELECT name, subc, rstat, rload, fixpt FROM trdir WHERE name = '${NAME}'`, 5);
      if (r.rows.length) {
        const [, subc, rstat, rload, fixpt] = r.rows[0];
        out.trdir = { subc, rstat, rload, fixpt };
      }
    });
  }

  if (TYPE === 'FM') {
    // TFDIR 无 ACTIVE 列；激活状态在 ENLFDIR.ACTIVE（与 check_activation.js 口径一致）
    await step('TFDIR', async () => {
      const r = await runSql(`SELECT funcname, pname FROM tfdir WHERE funcname = '${NAME}'`, 10);
      if (r.rows.length) out.tfdir = { pname: r.rows[0][1] };
    });
    await step('ENLFDIR', async () => {
      const r = await runSql(`SELECT funcname, active FROM enlfdir WHERE funcname = '${NAME}'`, 10);
      if (r.rows.length) out.tfdir = { ...(out.tfdir || {}), active: r.rows[0][1] };
    });
  }

  // 请求归属：TADIR.KORRNUM 在对象释放后会清空，真实归属看 E071（+E070 取状态）
  await step('E071/E070', async () => {
    const trs = new Set();
    for (const nm of lookupNames) {
      const r = await runSql(
        `SELECT trkorr, pgmid, object, obj_name, objfunc FROM e071 WHERE pgmid = 'R3TR' AND obj_name = '${nm}'`,
        100,
      );
      r.rows.forEach((x) => x[0] && trs.add(x[0]));
    }
    for (const tr of [...trs].slice(0, 8)) {
      const e = await runSql(
        `SELECT trkorr, trfunction, trstatus, strkorr, as4user, as4date FROM e070 WHERE trkorr = '${tr}'`,
        5,
      );
      const row = e.rows[0] || [];
      out.transports.push({
        trkorr: tr,
        trfunction: row[1] || '',
        trstatus: row[2] || '',
        strkorr: row[3] || '',
        as4user: row[4] || '',
        as4date: row[5] || '',
      });
    }
  });

  return out;
}

// ---------- 本地：档案命中 ----------
const ARCHIVE_FILE = process.env.SAP_ARCHIVE_FILE
  || path.join(ROOT, '.workbuddy/memory/档案_系统对象.md');
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function docHits() {
  if (!fs.existsSync(ARCHIVE_FILE)) return { hits: [], refs: [], text: '', hitsDesc: '档案文件缺失' };
  const lines = fs.readFileSync(ARCHIVE_FILE, 'utf8').split(/\r?\n/);
  const nameRe = esc(NAME);

  // 1) 主段：以对象名为标题（`### \`ZFIR_0237\` —— ...`）
  const headRe = new RegExp(`^#{1,4}[ \\t]+\`?\\*{0,2}${nameRe}(?![A-Za-z0-9_])`, 'i');
  const refRe = new RegExp(`(^|[^A-Za-z0-9_])${nameRe}([^A-Za-z0-9_]|$)`, 'i');

  const heads = [];
  lines.forEach((l, i) => {
    if (headRe.test(l)) heads.push(i);
  });

  let main = null;
  if (heads.length) {
    const h = heads[0];
    const level = (lines[h].match(/^#+/) || ['#'])[0].length;
    let end = lines.length - 1;
    for (let i = h + 1; i < lines.length; i++) {
      const m = lines[i].match(/^(#{1,4})[ \t]/);
      if (m && m[1].length <= level) {
        end = i - 1;
        break;
      }
    }
    const MAX = 220;
    const full = end - h + 1;
    const truncated = full > MAX;
    main = { from: h, to: truncated ? h + MAX - 1 : end, full, truncated };
  }

  // 2) 引用点：正文提到但非标题（只报行号，不搬内容）
  const refs = [];
  lines.forEach((l, i) => {
    if (refRe.test(l) && !(main && i >= main.from && i <= main.to)) refs.push(i + 1);
  });

  const chunks = [];
  if (main) {
    chunks.push(
      `### 主段 第 ${main.from + 1}-${main.to + 1} 行${main.truncated ? `（原段 ${main.full} 行，已截断至 220）` : ''}\n` +
        lines.slice(main.from, main.to + 1).join('\n'),
    );
  }
  if (refs.length) {
    chunks.push(
      `### 其他引用（正文提及，未展开）\n` +
        refs.map((ln) => `- L${ln}: ${lines[ln - 1].trim().slice(0, 120)}`).join('\n'),
    );
  }

  const hits = main ? [`L${main.from + 1}-${main.to + 1}`] : [];
  const hitsDesc = main
    ? `主段 L${main.from + 1}-${main.to + 1}${main.truncated ? `（截断，原 ${main.full} 行）` : ''}` +
      (refs.length ? ` + ${refs.length} 处引用` : '')
    : refs.length
      ? `无对象主段，仅 ${refs.length} 处正文引用`
      : '无命中';

  return { hits, refs, text: chunks.join('\n\n'), hitsDesc, main };
}

// ---------- 本地：归档候选 ----------
// 兼容两种布局：
//   平铺    FICO/<对象>_中文.abap
//   新骨架  02_源码/<模块>/<对象目录>/<对象>.abap
function archiveCandidates() {
  const dirs = ['FICO', 'SD', 'MM', 'PP', 'ZGL', 'scripts/work', 'backup'];
  const found = [];
  const collect = (abs, relBase, depth) => {
    if (depth > 3) return;
    let entries;
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = path.join(abs, e.name);
      const rel = path.join(relBase, e.name);
      if (e.isDirectory()) { collect(p, rel, depth + 1); continue; }
      if (!/\.abap$/i.test(e.name)) continue;
      const stem = e.name.replace(/\.abap$/i, '').toUpperCase();
      if (stem !== NAME && !stem.startsWith(NAME + '_')) continue;
      let st;
      try { st = fs.statSync(p); } catch { continue; }
      found.push({ file: p, rel, mtime: st.mtime, size: st.size });
    }
  };
  for (const d of dirs) {
    const abs = path.join(ROOT, d);
    if (fs.existsSync(abs)) collect(abs, d, 0);
  }
  const srcRoot = path.join(ROOT, '02_源码');
  if (fs.existsSync(srcRoot)) collect(srcRoot, '02_源码', 0);
  found.sort((a, b) => b.mtime - a.mtime);
  return found;
}

// 归档与现网的换行/ BOM 差异会造成「整文件全红」的假差异，比对前先规范化
function normalizeText(p) {
  return fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

function unifiedDiff(currentFile, archivedFile, outFile) {
  const tmpA = path.join(OUT_DIR, '.diff_arch.tmp');
  const tmpB = path.join(OUT_DIR, '.diff_now.tmp');
  fs.writeFileSync(tmpA, normalizeText(archivedFile), 'utf8');
  fs.writeFileSync(tmpB, normalizeText(currentFile), 'utf8');
  try {
    try {
      execFileSync('diff', ['-u', tmpA, tmpB], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
      fs.writeFileSync(outFile, '(无差异)\n', 'utf8');
      return { same: true, added: 0, removed: 0, hunks: 0 };
    } catch (e) {
      const txt = e.stdout || '';
      fs.writeFileSync(outFile, txt, 'utf8');
      const lines = txt.split('\n');
      return {
        same: false,
        added: lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length,
        removed: lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length,
        hunks: lines.filter((l) => l.startsWith('@@')).length,
      };
    }
  } finally {
    for (const f of [tmpA, tmpB]) {
      try {
        fs.unlinkSync(f);
      } catch {
        /* ignore */
      }
    }
  }
}

// ---------- 主流程 ----------
(async () => {
  const t0 = Date.now();

  // FM 先解析真实函数组（1 次串行），再并行取数 —— 否则 TADIR/E071 查错对象
  if (TYPE === 'FM') {
    SUB = await resolveFuncGroup(NAME, SUB);
    if (!SUB) {
      console.error('[prep] 无法解析 FM 的函数组，请显式传第三个参数：prep_object.js FM <FM名> <函数组>');
      process.exit(2);
    }
  }

  const report = {
    name: NAME,
    type: TYPE,
    sub: SUB || null,
    client: CLIENT,
    outDir: OUT_DIR,
    source: null,
    textelements: null,
    meta: null,
    doc: null,
    archive: null,
    tadir: null,
    transport: null,
    verdict: [],
    errors: [],
  };

  const jobs = {
    source: fetchSource(),
    doc: Promise.resolve().then(() => docHits()),
    archive: Promise.resolve().then(() => archiveCandidates()),
    meta: fetchMeta().catch((e) => {
      report.errors.push(`meta: ${e.message}`);
      return null;
    }),
  };
  if (TYPE === 'PROG') {
    jobs.tsym = fetchText('symbols').catch((e) => {
      report.errors.push(`textelements/symbols: ${e.message}`);
      return null;
    });
    jobs.tsel = fetchText('selections').catch((e) => {
      report.errors.push(`textelements/selections: ${e.message}`);
      return null;
    });
  }

  const keys = Object.keys(jobs);
  const settled = await Promise.allSettled(keys.map((k) => jobs[k]));
  const got = {};
  keys.forEach((k, i) => {
    const s = settled[i];
    if (s.status === 'fulfilled') got[k] = s.value;
    else report.errors.push(`${k}: ${s.reason && s.reason.message}`);
  });

  if (!got.source) {
    console.error('[prep] 源码读取失败，后续无意义：' + report.errors.join(' | '));
    process.exit(1);
  }

  report.source = { lines: got.source.lines, chars: got.source.chars, file: got.source.file };
  report.doc = got.doc ? { hits: got.doc.hits, refs: got.doc.refs, desc: got.doc.hitsDesc } : null;
  report.meta = got.meta;

  if (got.tsym || got.tsel) {
    report.textelements = {
      symbols: got.tsym ? { count: got.tsym.count, file: got.tsym.file } : null,
      selections: got.tsel ? { count: got.tsel.count, file: got.tsel.file } : null,
    };
  }

  if (DO_DIFF && got.archive && got.archive.length) {
    const best = got.archive[0];
    const diffFile = path.join(OUT_DIR, 'diff_vs_归档.txt');
    const d = unifiedDiff(got.source.file, best.file, diffFile);
    report.archive = { candidate: best.rel, candidates: got.archive.map((a) => a.rel), ...d, diffFile };
  } else if (DO_DIFF) {
    report.archive = { candidate: null, candidates: [], same: null };
  }

  // 元数据落盘
  const metaLines = [`对象: ${TYPE} ${NAME}${SUB ? ' / ' + SUB : ''}`, `集团: ${CLIENT}`, ''];
  const m = got.meta;
  if (m) {
    metaLines.push('## TADIR');
    metaLines.push(m.tadir ? Object.entries(m.tadir).map(([k, v]) => `${k}=${v || '(空)'}`).join('  ') : '(无记录)');
    metaLines.push('');
    if (m.transports) {
      metaLines.push('## E071/E070（请求归属）');
      metaLines.push(
        m.transports.length
          ? m.transports
              .map(
                (t) =>
                  `${t.trkorr}\t${t.trfunction === 'K' ? '请求' : t.trfunction === 'S' ? '任务' : t.trfunction}\t` +
                  `${t.trstatus === 'D' ? '可修改' : t.trstatus === 'R' ? '已释放' : t.trstatus}\t父=${t.strkorr || '-'}\t${t.as4user}/${t.as4date}`,
              )
              .join('\n')
          : '(未挂任何请求)',
      );
      metaLines.push('');
    }
    if (TYPE === 'PROG') {
      metaLines.push('## D010INC（业务 include）');
      metaLines.push(m.includes.length ? m.includes.join('\n') : '(无业务 include —— 单文件程序)');
      metaLines.push('');
      metaLines.push('## TRDIR');
      metaLines.push(m.trdir ? Object.entries(m.trdir).map(([k, v]) => `${k}=${v || '(空)'}`).join('  ') : '(无记录)');
      metaLines.push('');
    }
    if (m.tfdir) {
      metaLines.push('## TFDIR');
      metaLines.push(Object.entries(m.tfdir).map(([k, v]) => `${k}=${v || '(空)'}`).join('  '));
      metaLines.push('');
    }
    if (m.errors && m.errors.length) {
      metaLines.push('## 查询失败');
      metaLines.push(m.errors.join('\n'));
    }
  } else {
    metaLines.push('(元数据未取到)');
  }
  fs.writeFileSync(path.join(OUT_DIR, '元数据.txt'), metaLines.join('\n'), 'utf8');

  if (got.doc && got.doc.text) fs.writeFileSync(path.join(OUT_DIR, '档案摘录.md'), got.doc.text, 'utf8');

  // ---------- 判据 ----------
  const v = report.verdict;

  if (report.archive && report.archive.same === true) {
    v.push('现网与归档一致 —— 仍以现网为基线，改完反向覆盖归档。');
  } else if (report.archive && report.archive.same === false) {
    v.push(
      `现网与归档有差异（+${report.archive.added}/-${report.archive.removed}，${report.archive.hunks} 处 hunk）` +
        ' —— 航哥在 SE80 改过，必以现网源码为基线，改完反向覆盖归档。',
    );
  } else if (report.archive && report.archive.same === null) {
    v.push('本地无同名归档，无基线可 diff，仅以现网为基线。');
  }

  if (TYPE === 'PROG') {
    const s = report.textelements && report.textelements.symbols;
    const sel = report.textelements && report.textelements.selections;
    if (s && sel && (s.count || sel.count)) {
      v.push(
        `文本元素激活版已取：符号 ${s.count} 条 / 选择文本 ${sel.count} 条。` +
          '若本轮要推文本元素，先与 scripts/work/textelements 下现有 JSON 合并，严禁直接覆盖。',
      );
    } else if (!s || !sel) {
      v.push('文本元素未取到（可能是 include / 无文本池）—— 推文本前需人工确认。');
    } else {
      v.push('文本池为空（该程序无文本元素）。');
    }
  }

  if (m && m.tadir) {
    report.tadir = m.tadir;
    v.push(
      `TADIR: 包 ${m.tadir.devclass || '(空)'} · 主语言 ${m.tadir.masterlang || '?'}` +
        `${m.tadir.delflag ? ' · ★删除标记 ' + m.tadir.delflag : ''}`,
    );

    const ts = (m.transports || []).slice().sort((a, b) => (a.trfunction === 'K' ? -1 : 0) - (b.trfunction === 'K' ? -1 : 0));
    const live = ts.filter((t) => t.trstatus === 'D');
    const fmt = (t) =>
      `${t.trkorr}${t.trfunction === 'K' ? '(请求)' : t.trfunction === 'S' ? '(任务)' : ''}` +
      `${t.trstatus === 'R' ? '已释放' : t.trstatus === 'D' ? '可修改' : ''}`;
    if (live.length) {
      const parent = live.find((t) => t.trfunction === 'K') || live[0];
      const task = live.find((t) => t.trfunction === 'S');
      report.transport = { parent: parent.trkorr, task: task ? task.trkorr : null, status: 'D' };
      v.push(
        `在建 ${fmt(parent)}${task ? ` + ${fmt(task)}` : ''} —— 后续改动复用此号，不再询问（约定 §3-13）。`,
      );
    } else if (ts.length) {
      report.transport = { released: ts.map((t) => t.trkorr), status: 'R' };
      v.push(
        `请求归属：${ts.map(fmt).join(' + ')} —— 均已释放、无法再挂对象，本次改动需新请求号；` +
          '缺号即停手等航哥输入，绝不自行创建。',
      );
    } else {
      v.push('未挂任何请求（E071 无记录）—— 若本次要推，缺 CORR_NR 就停手等航哥给号。');
    }
  } else if (m) {
    if (TYPE === 'INCL') {
      v.push('TADIR 无独立记录（include 不单独进 TADIR，归属其主程序 / 函数组）—— 推送前确认主程序的 CORR_NR。');
    } else {
      v.push('TADIR 无记录 —— 对象可能不存在或名字不符；若要新建，先按命名规范查重报方案。');
    }
  }

  if (m && TYPE === 'PROG') {
    if (m.includes && m.includes.length) {
      v.push(`程序含 ${m.includes.length} 个业务 include：${m.includes.slice(0, 6).join(', ')}${m.includes.length > 6 ? ' …' : ''} —— 改动可能落在 include 里。`);
    } else {
      v.push('单文件程序（无业务 include），改动全在主程序。');
    }
  }
  if (m && m.tfdir && m.tfdir.active !== undefined && String(m.tfdir.active).toUpperCase() !== 'X') {
    v.push('ENLFDIR.ACTIVE 非 X —— 该 FM 当前未激活，先查未激活残留。');
  }

  if (report.doc) {
    v.push(report.doc.hits.length ? `档案：${report.doc.desc}，见 档案摘录.md。` : `档案：${report.doc.desc}。`);
  }

  report.elapsedMs = Date.now() - t0;
  fs.writeFileSync(path.join(OUT_DIR, '摘要.json'), JSON.stringify(report, null, 2), 'utf8');

  if (JSON_ONLY) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    return;
  }

  const out = [];
  out.push(`[prep] ${TYPE} ${NAME}${SUB ? ' / ' + SUB : ''}  client=${CLIENT}  ${report.elapsedMs}ms`);
  const relOut = path.relative(ROOT, OUT_DIR);
  out.push(`       产出 ${relOut.startsWith('..') ? OUT_DIR : relOut + '/'}`);
  out.push(`       源码 ${report.source.lines} 行 / ${report.source.chars} 字符`);
  if (report.textelements) {
    const s = report.textelements.symbols;
    const sel = report.textelements.selections;
    out.push(
      `       文本符号 ${s ? s.count + ' 条' : '未取到'}   选择文本 ${sel ? sel.count + ' 条' : '未取到'}`,
    );
  }
  if (report.archive) {
    if (report.archive.same === true) out.push(`       归档 ${report.archive.candidate}  一致`);
    else if (report.archive.same === false)
      out.push(`       归档 ${report.archive.candidate}  差异 +${report.archive.added}/-${report.archive.removed}`);
    else out.push('       归档 无同名文件');
  }
  if (report.errors.length) out.push(`       异常 ${report.errors.length} 条：${report.errors.join(' | ').slice(0, 400)}`);
  out.push('');
  report.verdict.forEach((x) => out.push(`  * ${x}`));
  process.stdout.write(out.join('\n') + '\n');
})().catch((e) => {
  console.error('[prep] ERROR', e && e.message ? e.message : e);
  process.exit(1);
});
