# mcp/scripts/ · ADT 直连作业脚本

不依赖 MCP Server，直接走 ADT REST 接口。独立会话、可指定集团，补 MCP 工具「不能带 client」的短板。

## 前置

```bash
# 1. 连接配置（从模板复制后填真实值，不要提交）
cp mcp/src/env/onprem/dev.env.example mcp/src/env/onprem/dev.env && chmod 600 mcp/src/env/onprem/dev.env

# 2. 依赖（mcp/releases/ 的整包已含 node_modules，源码部署需装一次）
cd mcp/src && npm install --omit=dev && cd ../..

# 3. 冒烟
node mcp/scripts/adt.js query "SELECT bukrs, butxt FROM t001"
```

## 统一入口：`abap.js`

`abap.js` 是代理层：把常用动作收成一条命令，底层脚本的踩坑修正一行不动。

```bash
node mcp/scripts/abap.js doctor                      # 环境自检：env / 依赖 / 关键脚本 / 锁账本
node mcp/scripts/abap.js get PROG ZMY_PROG --out=/tmp/before.abap
node mcp/scripts/abap.js push prog ZMY_PROG --src=x.abap --desc="标题" --pkg=ZMY_PKG --corr=DEVK900006
node mcp/scripts/abap.js text read ZMY_PROG symbols --active
node mcp/scripts/abap.js act PROG ZMY_PROG
node mcp/scripts/abap.js lock list --system
node mcp/scripts/abap.js q "SELECT bukrs, butxt FROM t001" 20 --client=300
```

子命令：`get / push(prog|incl|fm|clas) / text(read|push) / act / lock(list|fix|diag|wait) / q / run / table / dumps / dump / env / doctor`。
全局选项：`--env=dev|qas|s4|<路径>`、`--client=N`、`--dry`。非 `$TMP` 包缺 `--corr` 会被 preflight 直接拒绝（CLI 绝不代取请求号）。
工作区根（env、`backup/locks` 账本所在）优先取 `ABAP_WS`，否则向上找含 `env/` 或 `backup/` 的目录，最后回落 `mcp/src`。

所有脚本都认这三个环境变量：

| 变量 | 作用 |
|---|---|
| `SAP_ENV_FILE` | 指定另一份连接配置（切环境/切集团最常用） |
| `SAP_CLIENT_OVERRIDE` | 临时改集团号。**写对象时不要带**，见 `mcp/docs/02` 铁律 |
| `SAP_LANGUAGE_OVERRIDE` | 改会话语言，验证文本元素时必须 `zh` |

## 改变动前的第一步

| 脚本 | 用途 |
|---|---|
| `prep_object.js` | **一次性预取**（只读）：源码 + 文本元素激活版 + TADIR + 请求归属 + 档案命中段 + 归档 diff，并行发出，一轮拿齐并直接给判据。替代原本 5~6 轮串行往返。产出落 `backup/prep_<名>_<时间戳>/` |
| `get_source.js` | 只取源码：`PROG` / `INCL` / `FM` / `CLAS` / `TABL` / `STRU` / `DTEL` |

```bash
# 改任何既有对象之前先跑这个；工作区根由 ABAP_WS 指定，或自动向上找含 env/ 的目录
ABAP_WS=$PROJ node mcp/scripts/prep_object.js PROG ZFIR_0237
ABAP_WS=$PROJ node mcp/scripts/prep_object.js FM  ZCBS_ISC001 ZFG_CBS001   # 第三参数是函数组
ABAP_WS=$PROJ node mcp/scripts/prep_object.js CLAS ZCL_IF_LOG --json
```

## 收录的作业脚本

### 取数与运行

| 脚本 | 用途 |
|---|---|
| `abap.js` | **统一 CLI 入口**（代理模式）。子命令见上，内置 preflight |
| `adt.js` | 主力工具。`query` / `table` / `run` / `dumps` / `dump` 五个子命令 |
| `call-adt-tool.js` | 直接调单个 MCP 工具名，用来绕过 MCP 封装做底层验证 |

### 推送与激活

| 脚本 | 用途 |
|---|---|
| `push_prog_source.js` | 推 REPORT 源码（`SRC_FILE` / `PROGS` 批量） |
| `push_fm_source.js` | 推函数模块（`TARGET_GROUP` / `TARGET_FM`） |
| `push_clas_source_adt.js` | 直连 ADT 推全局类并激活（`CLS` / `SRC_FILE` / `CORR_NR`） |
| `push_prog_update.js` | 更新已存在 REPORT 源码（lock→PUT→unlock，不激活） |
| `push_include_source.js` | 推 INCLUDE |
| `push_table_ddl.js` | 推表 DDL |
| `push_textelements.js` | 推文本元素（`TE_FILE` 指向 JSON） |
| `read_textelements.js` | 回读文本元素做备份/比对 |
| `check_activation.js` | 单独查激活状态 |
| `_act_dbg.js` | 激活失败时打印 SAP 原始响应 |
| `act_dump_prog.js` | 只做激活并打印原始报文，**带消息行号**，用来钉死语法错误位置 |
| `delete_prog.js` | 删程序（含 inactive 残留） |

### 对象与结构

| 脚本 | 用途 |
|---|---|
| `adt_ddic.js` | DDIC 直连诊断：`probe` / `unlock` / `delete` / `activate`，绕开 MCP 的「假锁」提示 |
| `set_fm_rfc.js` | 打开/关闭函数模块的 RFC 标记 |
| `activate_obj.js` | 直连 ADT 激活任意对象（绕过 MCP `ActivateObjects` 的 403） |
| `lock.js` | 编辑锁查看 / 释放 / 诊断 / 等待（`list` / `fix` / `diag` / `wait`） |
| `lib/lockguard.js` | 锁账本与自动恢复：LOCK 成功落盘 `backup/locks/`，UNLOCK 即删；被强杀的残留锁可复刻原会话释放 |

### 两个带配置的工具

| 脚本 | 配置目录 | 说明 |
|---|---|---|
| `gen_cua.js` | `mcp/scripts/cua/config/<PROG>.json` + `mcp/scripts/cua/ZCUA_APPLY.tpl.abap` | GUI 状态功能码登记。配置驱动，`pfno` 自动挑号，重跑幂等。仓库给了一份 `ZMY_PROG.json` 作样例，照抄改按钮即可 |
| `gen_e2e_harness.js` | `$PROJ/scripts/harness/<PROG>.json` | 把生产报表复制成 `$TMP` E2E 探针，切开「ALV 渲染限制」与「真实转储」。配置含 `src` / `out` / `replace` / `dumpForm` 四段 |

`gen_e2e_harness.js` 的配置没有通用样例可给（`dumpForm` 是按业务造的测试数据），结构看脚本头注释；`dumpForm` 的写法参照 [`skills/sap-abap-object-delivery/references/probe-e2e.md`](../../skills/sap-abap-object-delivery/references/probe-e2e.md) §8.0.1 的三段式探针范式。

## 技能里提到但本仓库未收录的 13 个

这些都绑定了具体客户对象或具体业务，收进来对别人没有意义。技能正文保留了对它们的**做法描述**，按范式自己写即可：

| 脚本 | 做什么 | 可参照的收录脚本 |
|---|---|---|
| `create_isp014_objects.js` | 一次建整套 DDIC 对象（表+结构+数据元素） | `adt_ddic.js` + `sap-abap-object-delivery` §2 |
| `create_ztepicbcde.js` | 批量建域+数据元素+多张表 | 同上 |
| `add_ztepic01_fields.js` | 给已有表追加字段 + 配套数据元素 | 同上 |
| `add_ztepic07_fields.js` | 按外部数据字典复刻整张表 | 同上 |
| `recreate_ztepic_tables.js` | 从 abapGit XML 还原表 | `push_table_ddl.js` |
| `create_fee_tables.js` | 某套费用报销表的完整定义 | 同上 |
| `create_ziflog_dtel.js` | 给某张日志表补数据元素 | `adt_ddic.js` |
| `probe_dtel_validate.js` | 直探 ADT `dataelements/validation` 真实响应 | `adt_ddic.js` |
| `gen_zfid001x.js` | 某程序族的源码+文本+配置生成器 | `gen_cua.js` |
| `upd_zsfii006_out_v11.js` | 结构改字段的锚点替换范式 | `adt_ddic.js` |
| `s4cloud-sso.js` | S/4 公有云 SSO 换会话（早期人工取票版） | 已被 `s4cloud/s4cloud-sso-auto.js` 取代 |

## 公有云（S/4HANA Cloud）走另一个目录

上面这些脚本全部假设 **Basic Auth + On-Premise**。公有云租户的 ADT 走
`浏览器 SSO(SAML→IAS) → reentrance ticket → 会话 Cookie`，且必须 HTTP/2 + `stateful` 头，
两者不能混用 —— 见 **[s4cloud/](s4cloud/README.md)**：

| 脚本 | 用途 |
|---|---|
| `s4cloud/s4-session.sh` | 会话检查 + 无人值守自动续期 |
| `s4cloud/s4cloud-sso-auto.js` | Playwright 持久化 profile 自动登录，截获票据换会话 |
| `s4cloud/adt-proxy.js` | **会话注入代理（必需）**：MCP 只实现 basic/jwt，没有它无法用会话 Cookie。MCP 侧配 `SAP_URL=http://127.0.0.1:9797` + `SAP_USERNAME/PASSWORD=proxy` |
| `s4cloud/write-class.js` | 推类并激活，带**锁轮询重试**（对象被其它 ADT 会话占着时）。与 `push_class.py` 互补，不能互相替代 |
| `s4cloud/push_class.py` | 类 / 结构 / 表类型 / 数据元素全流程推送（`--kind`） |
| `s4cloud/push_ddic.py` | 批量建 DDIC 结构 / 表类型 |

背景与踩坑全景：[mcp/docs/06-S4HANA公有云实施记录.md](../docs/06-S4HANA公有云实施记录.md)。

## 约定

- 路径自适应：所有脚本以 `REPO_ROOT`（= `mcp/scripts/` 的上一级）为根，`MCP_ROOT` 默认 `mcp/src/`。换目录放也能跑，或用 `MCP_ABAP_ROOT` 显式指定；项目工作区（env / backup）用 `ABAP_WS` 指定，缺省自动探测。
- 脚本里的对象名、传输号、集团号都是**占位示例**（`ZMY_*` / `DEVK9xxxxx`），跑之前换成自己的。
- 新增脚本照这个写：顶部 `require` 之后先放路径自适应三行，再接业务逻辑；用法写在文件头注释里。
