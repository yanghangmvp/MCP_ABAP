#!/usr/bin/env node
'use strict';
/**
 * abap —— ABAP 统一 CLI 入口（第一版：代理模式）
 *
 * 设计原则：
 *   1. **不重写业务逻辑**。所有子命令代理到 mcp/scripts/ 下已验证的脚本，
 *      只做「统一参数 → 各脚本环境变量」的翻译层。业务脚本里的踩坑修正一行不动。
 *   2. **环境口径统一**。默认 env/onprem/dev.env（工作区或 mcp/src）；--env=<短名|路径> 切换；
 *      --client 覆盖集团。绝不在 CLI 里猜请求号。
 *   3. **可演进**。子命令与底层脚本解耦，将来某个命令想改成原生实现，
 *      只需替换命令表里的 target，外部调用方式不变。
 *
 * 用法速查：
 *   abap help
 *   abap get PROG ZMY_PROG
 *   abap push prog ZMY_PROG --src=/abs/x.abap --desc="付款平台" --pkg=ZGL --corr=DEVK900006
 *   abap text read ZMY_PROG symbols
 *   abap act PROG ZMY_PROG
 *   abap lock list --system
 *   abap q "SELECT bukrs, butxt FROM t001" 50
 *   abap env
 *   abap doctor
 *
 * 全局选项（所有子命令通用）：
 *   --env=dev|qas|s4|<abs path>    env 文件（默认 dev）
 *   --client=300                        覆盖集团（SAP_CLIENT_OVERRIDE）
 *   --dry                               只打印将执行的命令，不执行
 */

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const REPO_ROOT = process.env.MCP_ABAP_ROOT || path.resolve(__dirname, '..');
const MCP_ROOT = process.env.MCP_PROJECT || path.join(REPO_ROOT, 'src');
// 工作区根：优先 ABAP_WS，否则向上找含 env/ 或 backup/ 的目录，最后回落 MCP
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
  return MCP_ROOT;
})();
const WORK = __dirname;

// ─────────────────────────────────────────────────────────────── 参数解析

/**
 * 把 argv 拆成 位置参数 / 选项。
 * 支持 --k=v 与 --flag 两种形态。
 */
function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (const a of argv) {
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq === -1) opt[a.slice(2)] = true;
      else opt[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (a === '-h') {
      opt.help = true;
    } else {
      pos.push(a);
    }
  }
  return { pos, opt };
}

// ─────────────────────────────────────────────────────────────── 环境

const ENV_ALIAS = {
  dev: 'env/onprem/dev.env',
  qas: 'env/onprem/qas.env',
  s4: 'env/s4cloud/s4cloud.env',
};

const DEFAULT_ENV = 'env/onprem/dev.env';

function envPath(rel) {
  const inWs = path.join(ROOT, rel);
  return fs.existsSync(inWs) ? inWs : path.join(MCP_ROOT, rel);
}

function resolveEnvFile(opt) {
  const raw = opt.env;
  if (!raw) return envPath(DEFAULT_ENV);
  if (ENV_ALIAS[raw]) return envPath(ENV_ALIAS[raw]);
  return path.isAbsolute(raw) ? raw : path.join(ROOT, raw);
}

function readEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_]+)=(.*)$/);
    if (m) out[m[1].trim()] = m[2].trim();
  }
  return out;
}

/** 构造子进程环境：基底继承 + env 文件 + 集团覆盖 */
function buildChildEnv(opt, extra) {
  const envFile = resolveEnvFile(opt);
  const env = Object.assign({}, process.env, {
    SAP_ENV_FILE: envFile,
  }, extra || {});
  if (opt.client) env.SAP_CLIENT_OVERRIDE = String(opt.client);
  // ADT 写请求一律不走本机代理
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete env[k];
  env.NO_PROXY = '*';
  env.no_proxy = '*';
  return env;
}

// ─────────────────────────────────────────────────────────────── 输出

const die = (msg, code = 1) => {
  console.error(`abap: ${msg}`);
  process.exit(code);
};

const RED = (s) => (process.stdout.isTTY ? `\x1b[31m${s}\x1b[0m` : s);
const DIM = (s) => (process.stdout.isTTY ? `\x1b[2m${s}\x1b[0m` : s);

// ─────────────────────────────────────────────────────────────── 命令表
//
// 每个命令返回 { script, args, env }：
//   script —— mcp/scripts/ 下的脚本文件名
//   args   —— 传给脚本的位置参数
//   env    —— 额外环境变量（脚本用 env 传参的那些）

const COMMANDS = {
  // ── 读源码 ────────────────────────────────────────────────
  get: {
    usage: 'abap get <TYPE> <NAME> [GROUP] [--out=path]',
    desc: '读取对象源码到 stdout（或写文件）',
    note: 'TYPE: PROG|INCL|FM|CLAS|INTF|TABL|STRU|DTEL|DDLS|DDLX；FM 需给函数组',
    run({ pos, opt }) {
      const [type, name, group] = pos;
      if (!type || !name) die(`用法: ${this.usage}`);
      const args = [type, name];
      if (group) args.push(group);
      if (opt.out) args.push(`--out=${opt.out}`);
      return { script: 'get_source.js', args };
    },
  },

  // ── 推源码 ────────────────────────────────────────────────
  push: {
    usage: 'abap push <prog|incl|fm|clas> <NAME> [GROUP] --src=<file> [选项]',
    desc: '推送源码并激活（含 lock/unlock/activate 全流程）',
    note: [
      'KIND 与所需参数：',
      '  prog  <NAME> --src=F --desc="中文标题" [--pkg=$TMP] [--corr=X]',
      '  incl  <NAME> --src=F [--desc=...] [--pkg=$TMP] [--corr=X]',
      '  fm    <FM>   <函数组> --src=F [--corr=X]',
      '  clas  <NAME> --src=F [--corr=X]',
      '非 $TMP 包必须给 --corr（父请求号）。CLI 绝不自行取号。',
    ].join('\n'),
    run({ pos, opt }) {
      const [kind, name, group] = pos;
      const k = String(kind || '').toLowerCase();
      if (!k || !name) die(`用法: ${this.usage}`);
      if (!opt.src) die('缺少 --src=<源码文件路径>');
      const src = path.isAbsolute(opt.src) ? opt.src : path.join(process.cwd(), opt.src);
      if (!fs.existsSync(src)) die(`源码文件不存在: ${src}`);

      // preflight ①：prog/incl 的包由 CLI 决定，非 $TMP 必须显式给请求号
      //（硬约定：绝不自行创建/猜测）。fm/clas 的包由对象现网决定，请求号给了就透传，
      // 缺号由底层脚本自己拒绝，CLI 不代判。
      const isProg = k === 'prog' || k === 'incl';
      const pkg = opt.pkg || '$TMP';
      if (isProg) {
        if (pkg !== '$TMP' && !opt.corr) {
          die(`对象落在 ${pkg}（可传输包），必须显式给 --corr=<父请求号>。不会代为取号。`);
        }
        if (pkg === '$TMP' && opt.corr) {
          console.error(DIM('[preflight] $TMP 对象通常不需要请求号，--corr 已忽略'));
        }
      }

      const base = { SRC_FILE: src };
      const wantCorr = isProg ? (pkg !== '$TMP' ? opt.corr : '') : opt.corr;
      if (wantCorr) base.CORR_NR = String(wantCorr);

      switch (k) {
        case 'prog':
          return {
            script: 'push_prog_source.js',
            args: [],
            env: Object.assign(base, {
              PROG_NAME: String(name).toUpperCase(),
              PKG: pkg,
              ...(opt.desc ? { DESC: String(opt.desc) } : {}),
            }),
          };
        case 'incl':
          return {
            script: 'push_prog_source.js',
            args: [],
            env: Object.assign(base, {
              PROG_NAME: String(name).toUpperCase(),
              PROG_TYPE: 'include',
              PKG: pkg,
              ...(opt.desc ? { DESC: String(opt.desc) } : {}),
            }),
          };
        case 'fm': {
          if (!group) die('push fm 需要函数组：abap push fm <FM名> <函数组> --src=F');
          return {
            script: 'push_fm_source.js',
            args: [],
            env: Object.assign(base, {
              TARGET_FM: String(name).toUpperCase(),
              TARGET_GROUP: String(group).toUpperCase(),
            }),
          };
        }
        case 'clas':
          return {
            script: 'push_clas_source_adt.js',
            args: [],
            env: Object.assign(base, { CLS: String(name).toUpperCase() }),
          };
        default:
          die(`不认识的 KIND: ${k}（可用 prog|incl|fm|clas）`);
      }
    },
  },

  // ── 文本元素 ──────────────────────────────────────────────
  text: {
    usage: 'abap text <read|push> <PROG> [symbols|selections] [--file=F]',
    desc: '文本元素读写（read 打到 stdout；push 从 JSON 推）',
    note: '推文本前务必先 read 留档并与本地 JSON diff，避免覆盖前台改动。',
    run({ pos, opt }) {
      const [action, prog, which] = pos;
      if (!action || !prog) die(`用法: ${this.usage}`);
      if (action === 'read') {
        const args = [String(prog).toUpperCase(), which || 'symbols'];
        if (opt.active) args.push('--active');
        return { script: 'read_textelements.js', args };
      }
      if (action === 'push') {
        if (!opt.file) die('text push 需要 --file=<textelements json>');
        const f = path.isAbsolute(opt.file) ? opt.file : path.join(process.cwd(), opt.file);
        if (!fs.existsSync(f)) die(`JSON 不存在: ${f}`);
        return {
          script: 'push_textelements.js',
          args: [],
          env: Object.assign({ TE_FILE: f }, opt.corr ? { CORR_NR: String(opt.corr) } : {}),
        };
      }
      die(`未知动作: ${action}（可用 read|push）`);
    },
  },

  // ── 激活 ──────────────────────────────────────────────────
  act: {
    usage: 'abap act <TYPE> <NAME> [GROUP]',
    desc: '激活对象（FUGR/FF 需给函数组）',
    note: 'TYPE: PROG|CLAS|INTF|TABL|STRU|TTYP|DTEL|DOMA|VIEW|FUGR/FF',
    run({ pos }) {
      const [type, name, group] = pos;
      if (!type || !name) die(`用法: ${this.usage}`);
      const args = [type, name];
      if (group) args.push(group);
      return { script: 'activate_obj.js', args };
    },
  },

  // ── 锁 ────────────────────────────────────────────────────
  lock: {
    usage: 'abap lock <list|fix|diag|wait> [...]',
    desc: '锁查看 / 释放 / 诊断 / 等待',
    note: [
      'abap lock list [--system]',
      'abap lock fix [--uri=/sap/bc/adt/...]',
      'abap lock diag PROG ZFID001C',
      'abap lock wait PROG ZFID001C --max=300',
    ].join('\n'),
    run({ pos, opt }) {
      const sub = pos[0];
      if (!sub) die(`用法: ${this.usage}`);
      const args = pos.slice(0);
      if (opt.system) args.push('--system');
      if (opt.uri) args.push(`--uri=${opt.uri}`);
      if (opt.max) args.push(`--max=${opt.max}`);
      return { script: 'lock.js', args };
    },
  },

  // ── 查询 / 运行 ───────────────────────────────────────────
  q: {
    alias: ['query'],
    usage: 'abap q "<SQL>" [rows]',
    desc: '数据预览查询（查真实数据记得 --client=300）',
    run({ pos }) {
      const [sql, rows] = pos;
      if (!sql) die(`用法: ${this.usage}`);
      return { script: 'adt.js', args: ['query', sql, ...(rows ? [rows] : [])] };
    },
  },

  run: {
    usage: 'abap run <REPORT>',
    desc: '在指定集团运行报表',
    run({ pos }) {
      if (!pos[0]) die(`用法: ${this.usage}`);
      return { script: 'adt.js', args: ['run', pos[0]] };
    },
  },

  table: {
    usage: 'abap table <TABL> [rows]',
    desc: '表数据预览（SELECT * 前 N 行）',
    run({ pos }) {
      if (!pos[0]) die(`用法: ${this.usage}`);
      return { script: 'adt.js', args: ['table', pos[0], ...(pos[1] ? [pos[1]] : [])] };
    },
  },

  dumps: {
    usage: 'abap dumps [user] [top]',
    desc: '列最近短转储',
    run({ pos }) {
      return { script: 'adt.js', args: ['dumps', ...pos] };
    },
  },

  dump: {
    usage: 'abap dump <dump_id>',
    desc: '读某条短转储全文',
    run({ pos }) {
      if (!pos[0]) die(`用法: ${this.usage}`);
      return { script: 'adt.js', args: ['dump', pos[0]] };
    },
  },

  // ── 自检 ──────────────────────────────────────────────────
  env: {
    usage: 'abap env',
    desc: '打印当前生效环境（脱敏，只显示 host/client/user）',
    run({ opt }) {
      const file = resolveEnvFile(opt);
      if (!fs.existsSync(file)) return { inline: () => die(`env 文件不存在: ${file}`) };
      const env = readEnvFile(file);
      let host = '(未配置)';
      try { host = new URL(env.SAP_URL).host; } catch (e) { /* ignore */ }
      const effClient = opt.client || env.SAP_CLIENT || '(未配置)';
      return {
        inline: () => {
          console.log(`env file   : ${file}`);
          console.log(`host       : ${host}`);
          console.log(`client     : ${effClient}${opt.client ? `  (--client 覆盖，env 内为 ${env.SAP_CLIENT || '空'})` : ''}`);
          console.log(`user       : ${env.SAP_USERNAME || env.SAP_USER || '(未配置)'}`);
          console.log(`language   : ${env.SAP_LANGUAGE || '(用户主语言)'}`);
          if (opt.client && effClient !== '300') {
            console.log(DIM('提示：查真实业务数据通常需要 --client=300（100 为空壳）'));
          }
        },
      };
    },
  },

  doctor: {
    usage: 'abap doctor',
    desc: '环境自检：env 文件 / 依赖 / 锁账本 / 关键脚本',
    run({ opt }) {
      return {
        inline: () => {
          let bad = 0;
          const ok = (s) => console.log(`  ok    ${s}`);
          const no = (s) => { bad += 1; console.log(`  ${RED('FAIL')}  ${s}`); };
          const warn = (s) => console.log(`  warn  ${s}`);

          console.log(`node        : ${process.version}`);
          console.log(`workspace   : ${ROOT}`);
          console.log(`mcp root    : ${MCP_ROOT}`);
          console.log('');

          console.log('环境');
          for (const [k, rel] of Object.entries(ENV_ALIAS)) {
            const p = envPath(rel);
            if (fs.existsSync(p)) {
              const env = readEnvFile(p);
              const hasCred = env.SAP_URL && (env.SAP_USERNAME || env.SAP_USER) && env.SAP_PASSWORD;
              if (hasCred) ok(`--env=${k}  → ${rel} (client ${env.SAP_CLIENT || '?'})`);
              else no(`--env=${k}  → ${rel} 缺 SAP_URL/USER/PASSWORD`);
            } else {
              warn(`--env=${k}  → ${rel} 不存在`);
            }
          }
          const cur = resolveEnvFile(opt);
          if (fs.existsSync(cur)) ok(`当前默认生效: ${cur}`);
          else no(`当前默认 env 不存在: ${cur}`);

          console.log('\n依赖');
          const mcp = MCP_ROOT;
          fs.existsSync(path.join(mcp, 'dist/lib/config.js')) ? ok('mcp-abap-adt/dist/lib/config.js') : no('mcp-abap-adt/dist/lib/config.js 缺失（lockguard 依赖）');
          try {
            require.resolve('@mcp-abap-adt/connection', { paths: [mcp] });
            ok('@mcp-abap-adt/connection 可解析');
          } catch (e) { no('@mcp-abap-adt/connection 不可解析'); }
          try {
            require.resolve('axios', { paths: [mcp] });
            ok('axios 可解析');
          } catch (e) { no('axios 不可解析'); }

          console.log('\n关键脚本');
          for (const s of ['get_source.js', 'push_prog_source.js', 'push_fm_source.js',
            'push_clas_source_adt.js', 'read_textelements.js', 'push_textelements.js',
            'activate_obj.js', 'lock.js', 'adt.js', 'lib/lockguard.js']) {
            fs.existsSync(path.join(WORK, s)) ? ok(s) : no(`${s} 缺失`);
          }

          console.log('\n锁账本');
          const ledger = path.join(ROOT, 'backup', 'locks');
          if (!fs.existsSync(ledger)) {
            ok('尚无账本目录（没有遗留锁）');
          } else {
            const n = fs.readdirSync(ledger).filter((f) => f.endsWith('.json')).length;
            n ? warn(`账本有 ${n} 条遗留锁，跑 abap lock fix`) : ok('账本为空');
          }

          console.log('');
          if (bad) {
            console.log(RED(`自检未通过：${bad} 项失败`));
            process.exit(1);
          }
          console.log('自检通过');
        },
      };
    },
  },
};

// 别名归一
for (const [name, def] of Object.entries(COMMANDS)) {
  if (def.alias) for (const a of def.alias) COMMANDS[a] = def;
}

// ─────────────────────────────────────────────────────────────── 帮助

function printHelp() {
  console.log(`abap —— ABAP 统一入口

用法: abap <命令> [参数] [--选项]

命令：
  get     <TYPE> <NAME> [GROUP]        读对象源码
  push    <prog|incl|fm|clas> ...      推源码并激活
  text    <read|push> <PROG> ...       文本元素读写
  act     <TYPE> <NAME> [GROUP]        激活对象
  lock    <list|fix|diag|wait> ...     锁管理
  q       "<SQL>" [rows]               数据预览查询
  run     <REPORT>                     运行报表
  table   <TABL> [rows]                表数据预览
  dumps   [user] [top]                 最近短转储
  dump    <id>                         短转储全文
  env                                  当前环境（脱敏）
  doctor                               环境自检

全局选项：
  --env=dev|qas|s4|<路径>              env 文件（默认 dev）
  --client=300                         覆盖集团
  --dry                                只打印命令，不执行

示例：
  abap doctor
  abap get PROG ZMY_PROG
  abap push prog ZMY_PROG --src=x.abap --desc="付款平台" --pkg=ZGL --corr=DEVK900006
  abap q "SELECT bukrs, butxt FROM t001" 20 --client=300
  abap lock list --system

单个命令详情：abap <命令> --help`);
}

function printCommandHelp(name) {
  const c = COMMANDS[name];
  if (!c) return printHelp();
  console.log(`${name} —— ${c.desc}\n`);
  console.log(`用法: ${c.usage}`);
  if (c.note) console.log(`\n${c.note}`);
  console.log(`\n全局选项: --env= | --client= | --dry`);
}

// ─────────────────────────────────────────────────────────────── 执行

function exec(cmd, { pos, opt }) {
  const plan = cmd.run({ pos, opt });

  // 纯本地命令
  if (plan.inline) {
    plan.inline();
    return;
  }

  const scriptPath = path.join(WORK, plan.script);
  if (!fs.existsSync(scriptPath)) die(`底层脚本不存在: ${scriptPath}`);

  const env = buildChildEnv(opt, plan.env);
  const argv = [scriptPath, ...plan.args];

  if (opt.dry) {
    console.log(`[dry] script : ${plan.script}`);
    if (plan.args.length) console.log(`[dry] args   : ${plan.args.join(' ')}`);
    console.log(`[dry] env    : SAP_ENV_FILE=${env.SAP_ENV_FILE}`);
    for (const [k, v] of Object.entries(plan.env || {})) {
      console.log(`[dry] env    : ${k}=${String(v).replace(/(PASSWORD|PASSWD|TOKEN)/i, '***')}`);
    }
    if (env.SAP_CLIENT_OVERRIDE) console.log(`[dry] env    : SAP_CLIENT_OVERRIDE=${env.SAP_CLIENT_OVERRIDE}`);
    return;
  }

  const child = spawn(process.execPath, argv, { env, stdio: 'inherit' });
  child.on('error', (e) => die(`启动失败: ${e.message}`));
  child.on('exit', (code, signal) => {
    if (signal) process.exit(1);
    process.exit(code === null ? 1 : code);
  });
}

// ─────────────────────────────────────────────────────────────── main

(function main() {
  const raw = process.argv.slice(2);
  if (!raw.length) return printHelp();

  const name = raw[0];
  if (name === 'help' || name === '--help' || name === '-h') {
    return raw[1] ? printCommandHelp(raw[1]) : printHelp();
  }
  if (name === 'version' || name === '--version') {
    console.log('abap-cli 0.1.0 (proxy mode)');
    return;
  }

  const cmd = COMMANDS[name];
  if (!cmd) {
    console.error(`abap: 未知命令 "${name}"`);
    printHelp();
    process.exit(2);
  }

  const { pos, opt } = parseArgs(raw.slice(1));
  if (opt.help) return printCommandHelp(name);

  try {
    exec(cmd, { pos, opt });
  } catch (e) {
    die(e.message);
  }
})();
