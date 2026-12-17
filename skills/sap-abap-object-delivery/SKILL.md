---
name: sap-abap-object-delivery
description: 把 ABAP 对象交付到 SAP 系统（ADT/MCP 通道）：程序/包含/函数模块/类源码的推送与激活、DDIC 对象（域/数据元素/表/结构/表类型）的建与改、事务码（SE93 / RPY_TRANSACTION_INSERT）与 GUI 状态（CUA / 工具栏按钮 / SE41 / gen_cua.js）的配置。含统一铁律（语言必须 ZH、剥本机代理、请求号双规则、HTTP 200 ≠ 激活成功、lock→PUT→unlock→activate 不可颠倒）、按 env 或 SAP_CLIENT_OVERRIDE 切集团、模版硬指标自检、报表交付标准四步、无头运行与 500 根因、激活假成功与假锁判定、DDIC 验证 SQL、建对象脚本四范式、pfno 只碰 01~48。要推源码、跑回归、建表建数据元素改结构、补字段文本、建事务码、批量配按钮、激活失败/对象被锁/按钮点了没反应/MCP 报锁或 CSRF 或 ECONNRESET 时加载。
agent_created: true
---

# ABAP 对象交付（ADT 通道）

适用项目：示例客户 SAP ERP（`$PROJ`，系统 DEV，client 100，用户 devuser）。

三条作业路径共用同一条底层链路 —— **拿 csrf → lock → PUT → unlock → activate → 回读验证**。
本册只写「三条路各自要什么参数」＋「共性铁律」＋「卡住怎么办」；专题细节在 `references/`。

| 要做什么 | 去哪 |
|---|---|
| **所有写对象动作的共同前提**（语言/代理/假锁/集团/请求号/200≠成功） | **§0**（先读，别跳）|
| 推 REPORT / INCLUDE 源码、模版自检、交付四步 | §1 |
| 建/改域、数据元素、表、结构、表类型；验证 SQL；建对象脚本四范式 | §2 |
| 建事务码、配 GUI 状态功能码 | §3 |
| 无头运行报表、ALV 降级、语言切换、500 定位 | §4 |
| 报错/卡住/激活失败/被锁 → 一句话处方 | **§5** |
| 切集团、挂请求 | §0.4 / §0.5 |
| 挂传输请求与推函数模块（FG 内 FORM 形参类型、嵌套结果集） | [`references/push-transport-fm.md`](references/push-transport-fm.md) |
| 文本元素 `TEXT-xxx` 推送/激活/排查、消息类 `T100` 双语言 | [`references/text-elements.md`](references/text-elements.md) |
| ALV 加按钮、CUA 功能码自动登记、标准弹框与返回语义 | [`references/alv-cua.md`](references/alv-cua.md) |
| 无头 500、只回一句拼接消息、短文本为空时的一刀切 | [`references/diagnose-500.md`](references/diagnose-500.md) |
| 探针设计（可判定断言）、E2E 不得手工复位 | [`references/probe-e2e.md`](references/probe-e2e.md) |
| ABAP / SQL 语法陷阱、激活报错速查 | [`references/abap-gotchas.md`](references/abap-gotchas.md) |
| 生产订单 TECO / 用户状态 / 状态判定结构化写法 | [`references/prodorder-status.md`](references/prodorder-status.md) |
| 建表（建壳两段式、S/4 硬校验、abapGit XML 还原、DD09L 缺失） | [`references/create-table.md`](references/create-table.md) |
| 建域/数据元素、字段建模口径（挂元素、CURR 降级、STRING 走域）、`DD03T` 文本 | [`references/field-modeling.md`](references/field-modeling.md) |
| 改结构（`UpdateStructure`）、结构内嵌表类型、删字段连带检查 | [`references/structure-ops.md`](references/structure-ops.md) |
| 删对象（依赖逆序）、传输登记 `E071` 补登 | [`references/delete-and-transport.md`](references/delete-and-transport.md) |
| **事务码与 CUA 的全部参数表、pfno 分段、图标配对、底层五步、四个坑** | [`references/tcode-cua-api.md`](references/tcode-cua-api.md) |

> 分册章节号沿用拆分前的编号（「见 §8.1」这类引用按上表定位）。

---

## 0. 统一铁律（写任何对象之前逐条过）

### 0.1 语言必须是 ZH

MCP 服务端取不到 `SAP_LANGUAGE` 时会**主动补** `sap-language=EN`（`mcp/src/dist/lib/clients.js`），
新建对象的 `MASTERLANG` 就落成 `E`。`mcp/scripts/call-adt-tool.js` 已修（把 env 键值注入子进程）；
全局 `~/.workbuddy/mcp.json` 的 `adt-dev` 需带 `"env": {"SAP_LANGUAGE":"ZH","NO_PROXY":"*"}`。

**DDIC 对象主语言创建后不可修改 —— 错了只能删除重建。**

同理，ADT 运行会话 `sy-langu = EN`：建 TCODE 的 `language` 参数、取文本的语言都受影响（见 §3、§4）。

### 0.2 必须剥本机代理

本机 `HTTP(S)_PROXY` 指向 `127.0.0.1`，ADT 走它必挂：`socket hang up`（DELETE 基本必现）/
`ECONNRESET` / CSRF 校验失败。脚本里要么删掉代理变量并设 `NO_PROXY=*`，要么 `axios({ proxy: false })`。
`abap` CLI 已在启动子进程时统一剥除。

### 0.3 不信任 "locked by another user"

MCP 把 `message.includes('locked')` 和**任何 403** 都翻译成这句话，实际多半是 CSRF / 权限 403。
真锁的报文是「使用者 `<USER>` 当前编辑 `<OBJ>`」。判定靠 LOCK 探测（`abap lock diag PROG ZXXX`），不靠报错文案。

### 0.4 集团切换（最容易踩）

| 脚本 | 切集团方式 |
|---|---|
| `push_prog_source.js` | `SAP_ENV_FILE=/tmp/sap300.env`（读 env 的 `SAP_CLIENT`）**或** `SAP_CLIENT_OVERRIDE=300`（优先级高于 env） |
| `call-adt-tool.js` | `SAP_ENV_FILE=/tmp/sap300.env` |
| `adt.js`（query/table/run/dumps） | **只认** `SAP_CLIENT_OVERRIDE`，env 里的 `SAP_CLIENT` 对它无效 |

生成 300 环境文件：
```bash
awk '{if($0~/^SAP_CLIENT=/)print "SAP_CLIENT=300"; else print}' mcp/src/env/onprem/dev.env > /tmp/sap300.env && chmod 600 /tmp/sap300.env
```
判断实际落到哪个集团：看输出 `[adt] client = N`。**`$TMP` 对象是集团相关的**，测试程序必须建在目标集团。

**⚠ 可传输对象（非 $TMP）推送报 403 时先换集团，别当权限问题**：
`Object R3TR PROG ZXXXX locked in task DEVK900007 (USER) not specified for this client`
＝ 该对象已在**另一个集团**的任务里被锁，**换回请求所属集团再推即可**
（实例：`ZFIB001` 用 `/tmp/sap300.env` 报 403，用 `mcp/src/env/onprem/dev.env`＝100 一次通过）。`$TMP` 不受此限。

### 0.5 请求号有两条互不通用的规则

| 场景 | 传什么 |
|---|---|
| **ADT LOCK / PUT / CREATE**（推源码、建 DDIC） | `corrNr` = **父请求号**（如 `DEVK900006`） |
| **`RS_CORR_INSERT`**（TCODE / CUA 等宿主 API 内部登记） | `transport_number` = **任务号**（如 `DEVK900007`） |

两者是不同函数的**不同要求，别互套**。任务号与父请求的对应关系：`E070-STRKORR`（任务行的 `STRKORR` 指向父请求）。
**绝不自行创建请求号**；缺号就停手等人工给。

### 0.6 HTTP 200 ≠ 成功

- 激活返回 200，要判正文 `activationExecuted="false"` 并从 `<msg type="E"><txt>` 取错 —— 激活同时是语法检查闸门。
- ADT `UNLOCK` 返回 200 不代表真释放（新会话 + 旧 handle 也返 200，锁还在）。唯一可靠释放 = **复用加锁时的会话 cookie + 原 handle 重放**（`lib/lockguard.js` 已实现）。
- `CreateTable` 报 CSRF 失败而 inactive 对象已存在时是**正常现象**，判据看紧随的 `update+activate` 是否回 `"activated":true`。

### 0.7 ADT 写链路的两个必备请求头

缺一个就会 423 `invalid lock handle`：`sap-adt-connectionid`（全程同一个 UUID）
+ **`x-sap-adt-sessiontype: stateful`**。LOCK 的 handle 在**响应正文** `<LOCK_HANDLE>` 里，**不在响应头**。

---

## 1. 路径 A：推程序源码

```bash
abap push prog ZFID001C --src=$PWD/FICO/ZFID001C.abap --desc="收款认领" --pkg=ZFICO --corr=DEVK900006
abap push incl ZXXX_INC  --src=... --desc="..."          # INCLUDE（源码里没有 REPORT 语句）
```
等价老写法：`SAP_ENV_FILE=... SRC_FILE=... node mcp/scripts/push_prog_source.js`（`PROG_NAME` / `PROG_TYPE=include` / `PKG` / `CORR_NR` / `DESC`）。
流程：POST 创建 → LOCK → PUT `source/main` → UNLOCK → ACTIVATE。对象已存在自动跳过创建，改源码只需重跑。

**4 处协议细节（错一个就 400/406）**

1. 创建报文根元素是 `program:abapProgram`（不是 `app:program`），属性带 `adtcore:name/description/type=PROG/P`、`adtcore:masterLanguage`、`abapLanguageVersion="standard"`、`program:programType`，POST 到 `/sap/bc/adt/programs/programs?pureCreation=true`。
2. 激活 URL 必须带 `method=activate`：`/sap/bc/adt/activation?method=activate&preauditRequested=true&version=inactive`，否则 `Parameter method could not be found`。
3. 激活报文用 `adtcore:objectReferences` + `adtcore:objectReference`（自造 `activation/item` → `System expected the element '{…}objectReferences'`）。
4. **激活 200 ≠ 成功**，见 §0.6。

`TRDIR-SUBC` 的真实来源是 `program:programType`（`I`=include / `1`=可执行），`adtcore:type` 只标资源类别；
INCLUDE 是**独立资源**（`/sap/bc/adt/programs/includes`），POST 到 `/programs/programs` 会一律建成可执行程序。

**★ 程序标题必须显式给 `DESC`**：不传时 SAP 落成模板默认值 `DIAG`，而且程序创建过就 skip create ⇒ **永远改不回来**。
已存在的程序若 `DESC` 与现网不同，`push_prog_source.js` 会自动用 lockHandle 单独 PUT 元信息回写（包名用**现网读到的**，不能用本次 `PKG`，否则会把程序挪包）。

### 1.0 动手前先对齐项目模版（两次返工换来的规矩）

**"能跑通" ≠ "合项目规范"。**

| 纠错原话 | 根因 | 治本 |
|---|---|---|
| 「你是真的不遵守规范啊ZIFLOG。你把这个表建好不就行了，为嘛不见数据元素」 | 建 `ZIFLOG` 时 7 个字段用匿名内置类型 | 建表字段**一律挂数据元素**，STRING 走域 `STRING`（见 §2） |
| 「你就不能按照我们的程序模版来创建吗」 | 报表没按 `开发模板/ABAP_报表程序开发模板.abap` 写 | 照模版重写 |

**动手顺序（不可跳）**：① 读 `开发模板/` 对应模版（报表 / 批导 / 文本元素 CSV）；② 找**同类型、正在跑**的程序当实现范式；③ 再写代码。

**硬指标自检清单**（写完逐条过）：

- [ ] 程序头八字段齐全：单位/程序名称/程序描述/开发编号/功能顾问/申请日期/技术顾问/开发日期 + **摘要**（一.业务背景 / 二.使用场景 / 三.程序使用）+ **注意** + **变更记录**（含本次请求号）
- [ ] 输出行结构 `ty_alv` ＋ `DATA gt_alv TYPE TABLE OF ty_alv WITH EMPTY KEY`
- [ ] **ALV 一律 LVC**：`lvc_t_fcat` / `lvc_s_layo` / `lvc_title` / `disvariant` ＋ `REUSE_ALV_GRID_DISPLAY_LVC`（项目在跑报表清一色 LVC；SLIS 连 `COLTEXT` 都没有）
- [ ] 事件段 `INITIALIZATION` / `AT SELECTION-SCREEN OUTPUT` / `AT SELECTION-SCREEN` / `START-OF-SELECTION` / `END-OF-SELECTION`
- [ ] `END-OF-SELECTION` 按 `sy-batch IS INITIAL` 分流：前台 `frm_show_alv`，后台 `frm_send_data`（纯查询报表用假脱机 `frm_show_list`，并在程序头「注意」写明原因）
- [ ] FORM 命名对齐模版：`frm_get_data` / `frm_show_alv` / `frm_build_fcat` / `frm_adjust_fcat` / `frm_fill_fcat` / `frm_layout` / `frm_display`
- [ ] `frm_fill_fcat` 用模版范式 `USING p_fname p_coltext p_edit p_table p_field`（`p_coltext TYPE lvc_txtcol`）
- [ ] 空数据：`frm_get_data` 末尾 `MESSAGE TEXT-003 TYPE 'S' DISPLAY LIKE 'E'` + `LEAVE LIST-PROCESSING`（后台跑加 `sy-batch IS INITIAL` 保护）
- [ ] 界面文案**零中文字面量**，全走 `TEXT-xxx`；编号按模版 CSV：`001/002` 块/界面标题、`003` 未查询到数据、`010+` 消息弹窗、`T01+` 列标题
- [ ] **推程序必须带 `DESC`**

### 1.1 报表交付标准四步（缺一步就是半成品）

```bash
node mcp/scripts/<生成器>.js                                    # 1. 源码 + 文本元素 + CUA 配置（项目私有脚本）
abap push prog <PROG> --src=... --desc="..." --pkg=ZFICO --corr=X # 2. 推源码并激活
abap text push <PROG> --file=textelements/<PROG>.json --corr=X    # 3. 文本元素（PUT 完必须单独激活）
node mcp/scripts/gen_cua.js                                      # 4. GUI 状态（见 §3）
```

**第 3、4 步最容易漏**：不做的话程序能跑、文本也对，但工具栏上一个自定义按钮都没有、也没有 TCODE 入口。
文本元素是**独立可激活对象**（`PROG/PX`），激活父程序不会连带激活它 —— 静默无效。
**推文本前必须先 `abap text read` 留档并与本地 JSON diff**，否则前台改过的文本会被无痕冲掉。

---

## 2. 路径 B：建 / 改 DDIC 对象

```bash
SAP_ENV_FILE=$PWD/mcp/src/env/onprem/dev.env node mcp/scripts/call-adt-tool.js CreateDomain \
  '{"domain_name":"ZDXXX","description":"中文描述","package_name":"ZFICO","transport_request":"DEVK900006","datatype":"CHAR","length":10,"activate":true}'
node mcp/scripts/call-adt-tool.js CreateDataElement "$(cat /tmp/dtel.json)"
node mcp/scripts/call-adt-tool.js CreateTable ...
node mcp/scripts/call-adt-tool.js UpdateTable "$(cat /tmp/tabl.json)"    # 带 ddl_code + activate
node mcp/scripts/call-adt-tool.js CreateStructure "$(cat /tmp/stru.json)"
```

- **含中文的参数一律走文件**：`node mcp/scripts/call-adt-tool.js <Tool> "$(cat /tmp/xxx.json)"` —— 该脚本**不解析 `@` 前缀**（`@/tmp/x.json` 只会被当字面量 JSON）。用 shell 命令替换把内容灌进 argv。
- 数据元素参数名分两套：`CreateDataElement` 用 `short_label/medium_label/long_label/heading_label`；`UpdateDataElement` 用 `field_label_short/…`；`type_kind` 取值 `domain` | `predefinedAbapType` | …
- **枚举/代码型字段才配 ZD 域**，文本/日期/金额一律 `predefinedAbapType`（用户口径）。
- 表 DDL 照抄 `ZTFI0002`：`@EndUserText.label` + `@AbapCatalog.*`、`key mandt : mandt not null;` 起头、**末尾 `include zscomm_log;`**（时间戳结构，包 ZGL）。
- **DDL 要求 key 字段连续**：FS 里主键散落时，必须把 key 提前到主键组。
- 建完核 `TADIR.MASTERLANG=1`（ZH）。

### 2.1 验证 SQL（`abap q "<SQL>"`）

```sql
SELECT obj_name, masterlang, devclass FROM tadir WHERE obj_name IN (...)   -- 1=ZH，E=英文
SELECT fieldname, position, keyflag, rollname FROM dd03l WHERE tabname='ZTFI000x' AND as4local='A' ORDER BY position
SELECT rollname, domname, datatype, leng, decimals FROM dd04l WHERE rollname LIKE 'ZE%' AND as4local='A'
```
坑：`IN (...)` 过长撞 255 字符文本上限，改用 `as4date` / `LIKE`；**SQL 不支持 JOIN**（报「仅允许一个 SELECT 语句」）。

### 2.2 建对象脚本：四种范式（在 `references/` 展开）

| 范式 | 场景 | 去哪 |
|---|---|---|
| 一 · 从零建一组对象（域→DTEL→表） | 新功能整套对象 | 本册下方 + `references/create-table.md` |
| 二 · 按外部字典复刻表 / 给已有表加字段 | 字段矩阵四个子命令：`ddl` / `dtel` / `table` / `verify` | `references/field-modeling.md` |
| 三 · 结构改造（加组件/补字段文本/改字段名） | `GetStructure` → 备份 → 锚点替换 → `UpdateStructure` → 回读比对 | `references/structure-ops.md` |
| 四 · 删对象 | 先查引用，按依赖逆序删，每批 ≤2 个 | `references/delete-and-transport.md` |

自检三条（每条都踩过）：
- 字段**一律挂数据元素**，不写 `abap.char(1)` 这类匿名类型（否则 `DD03T` 文本全空、ALV 列标题一片空白）；
- `STRING` 走**域 `STRING`**（`type_kind='domain'`），不是 `predefinedAbapType`；
- 每批 **≤ 8 个对象**（沙箱约 2 分钟会 SIGTERM），脚本必须支持按名过滤分批跑；跑完核 `E071`。

**判据：什么时候该写脚本** —— 一次性 ≤3 个对象直接单调用；同一套字段做 3 遍以上或要幂等/分批才写脚本；
改一个字段就 `GetStructure` → 手改 DDL → `UpdateStructure`。

**结构改造两条硬约束**：备份后缀必须逐轮不同（`_nest` / `_labels` / `_v11`），同后缀会静默覆盖基线；
**`UpdateTable` 对结构无效**（`Resource controller does not support method PUT`），结构只能 `UpdateStructure`。

---

## 3. 路径 C：配外围对象（TCODE + GUI 状态）

**共同前提**：`/sap/bc/adt/discovery` 顶层集合里**既没有 `tcodes` 也没有 GUI 状态**。
可行路径只有一条 —— **写 `$TMP` 报表调 SAP 宿主 API**，由 SAP 自身完成一致性登记。
（直接 INSERT `TSTC`/`TSTCT` 或绕过 `RS_CUA_*` 写 `EUDB` 会漏掉 TADIR/E071 登记，留下「表里有、请求里没有」的不一致。）

### 3.1 事务码：`RPY_TRANSACTION_INSERT`（在 `SAPLSEUK`，不是 `SAPLSE93`）

```abap
CALL FUNCTION 'RPY_TRANSACTION_INSERT'
  EXPORTING
    transaction       = <TCODE>                    " 必输
    program           = <PROGRAM>                  " 必输
    transaction_type  = ststc_c_type_report        " ★ 见下
    shorttext         = <中文文本>                  " TSTCT-TTEXT
    language          = '1'                        " ★ 1=ZH，ADT 会话是 EN
    development_class = 'ZFICO'
    transport_number  = 'DEVK9000xx'               " ★ 任务号，不是父请求号（§0.5）
  EXCEPTIONS ...
```

**`transaction_type` 是最大的坑**：类型 `rglif-docutype`（CHAR1），函数体 `CASE` **没有 `WHEN OTHERS`**。
传错 → CASE 全不匹配 → **什么都不做但 sy-subrc = 0**，而 `RS_CORR_INSERT` 已在 CASE **之前**跑过
⇒ **TADIR 多出一条 TRAN 记录、TSTC 里什么都没有**。常量来自类型池 `STSTC`，直接引用 `ststc_c_type_report` 即可。

落地后**四表校验缺一不可**：`TSTC`（`PGMNA`/`DYPNO=1000`/`CINFO=80`）、`TSTCT`（`SPRSL='1'`）、`TSTCC`、`TADIR`、`E071`。
验「真能用」用 `CALL TRANSACTION <tcode> AND SKIP FIRST SCREEN` 循环批量验证并读 `sy-subrc`；
**别用 BDC 驱动选择屏幕** —— 无 GUI 会话必 500「批输入数据中不存在开始 dynpro」。

### 3.2 GUI 状态（CUA）：`gen_cua.js` 一条命令

```bash
node mcp/scripts/gen_cua.js                    # 处理 config/ 下全部程序
node mcp/scripts/gen_cua.js ZFID001B ZFID001C  # 只处理指定程序
node mcp/scripts/gen_cua.js --dry              # 只预演分配结果，不写 SAP
```

配置在 `mcp/scripts/cua/config/<PROG>.json`（`pfno` / `but_no` **不用配**，ABAP 侧自动分配）。

**三条硬约束**：
1. **`pfno` 只能填 01~48**（外加标准自带的 `71` / `80`~`86`）。49 以上不在生成的 CUA 功能键表里 —— 按钮**画得出来、点了必报「无效脚本标识」**（2026-09-18 实锤：ZFID001A~D 原起点 49 全部踩坑，改到 `13/14/16/17/20/36/38/09` 后正常）。
2. **`icon_id` 与 `text_name` 必须成对** —— 配错**不报错**，只是不显示图标。写入前必须查 `ICON` 表校验（`ZCUA_APPLY` 已内置）。
3. **配置文件必须把该程序现存的全部 Z 按钮都写进去** —— 流程是「先全剔 Z 码、再按配置重加」，漏写一个等于把它删掉。

**判定成功不看 `RS_CUA_INTERNAL_GENERATE`**（它必然回 `rc=3 / EC/801`，手工建的 `ZFIR005` 同样如此，是环境固有）。
**唯一依据 = `RS_CUA_GET_FUNCTIONS` 能列出功能码且 `text` 正确。**

传输：CUA 是 `PROG` 的子对象 `CUAD`，随 `R3TR PROG` 一起走，**不需另挂请求**。
`EUDB` 没有 `MANDT` ⇒ CUA 定义**跨集团**，100 里登记 300 同样生效。

> 全部参数表、pfno 分段对照、图标配对表、底层五步、四个编译坑 → [`references/tcode-cua-api.md`](references/tcode-cua-api.md)

### 3.3 新报表交付：谁归谁

| 步骤 | 做什么 | 归哪 |
|---|---|---|
| 1 | 生成源码 + 文本元素 + CUA 配置 | 项目自己的生成器 |
| 2 | 推源码并激活 | 本册 §1 |
| 3 | 文本元素单独激活 | 本册 §1.1 + `references/text-elements.md` |
| 4 | 建 TCODE（§3.1）、配 GUI 状态（§3.2） | 本册 §3 |

---

## 4. 运行与验证

```bash
abap run ZXXX                                          # 默认集团
abap run ZXXX --client=300                             # 指定集团
abap q "SELECT bukrs, butxt FROM t001" 20 --client=300  # 验证 SQL
```

- `run` 走 `/sap/bc/adt/programs/programrun/<name>`，`Accept: text/plain`，服务端渲染成文本表返回。
- **带选择屏幕的报表也能跑**：programrun 会带默认值自动往下走，等价于前台按 F8 —— **选择屏默认值决定取到哪些数据**，截图取数前先确认默认值。
- **★ ALV 报表也能无头验**：无 GUI 时 `REUSE_ALV_GRID_DISPLAY*` **自动降级成清单输出**，返回网格标题 + 列标题 + 数据行的文本表 —— 列标题是不是 `TEXT-T0n` 一眼可见。**唯一硬约束：ALV 调用之前一句 `WRITE` 都不能有**，否则必 500 `Screen output without connection to user`。
- **验文本元素必须带中文会话**：`--lang=zh`（即 `SAP_LANGUAGE_OVERRIDE=zh`）。不传时按用户主语言（本系统 = **EN**）开会话，项目文本池只有 ZH 版 ⇒ 标题/列头**全空**，极易误判成"文本元素没推上去"。
- **不要在报表里用 `SET LOCALE LANGUAGE`** —— 该会话下会 500（`TCP0C ... too long`）。`sy-langu = '1'.` 也改不动 BAPI 取文本语言。**无头会话切语言的唯一有效手段是 HTTP 头 `sap-language`。**

细节备忘：
- `ACDOCA-HSL` 是**带符号**金额（借正贷负），校验借贷平衡要对贷方取 `abs( )`。
- 科目/业务伙伴号在 `SKB1` / `LFB1` 里是 **10 位补零**存储：查 `100001` 要么写 `0000100001`，要么 `LIKE '%100001%'`。
- 诊断报表与回归报表都放 `$TMP`、不建请求、不传输，源码同步归档到 `mcp/scripts/`。

---

## 5. 卡住怎么办

| 症状 | 处理 |
|---|---|
| `socket hang up` / `ECONNRESET` / `CSRF 令牌验证失败` | 剥代理重试（通常即通）。**连续多次 CSRF 失败要怀疑真锁** —— MCP 把 LOCK 的 403 也翻成这句；用 `ZTEST_ENQ_SHOW` 看 `ESDICT / TABL<表名>`。先跑 `abap lock diag <TYPE> <NAME>` 判真锁 |
| DDIC 对象被 ADT 锁住（`ESDICT`，参数 `TABL<表名>`） | **首选：请人在 SM12 手动删除该锁条目，删完立刻重跑**。锁挂在 ADT 会话上，ABAP 侧解不掉：`ZDEQ_LOCK`(DEQUEUE_ALL) / `ZDEQ3`(_scope='3') / 带旧 handle 的 UNLOCK **都无效**；`DEQUEUE_ESDICT` 参数要用 `OBJTYPE='TABL'`/`OBJNAME=<表名>`（**不是 `TABNAME`**），能跑通回 `done` **但锁依然不释放** —— 别再反复试。次选：等 ADT 会话超时（约 30 min），期间先做没锁的对象 |
| 清完锁重跑建表，`create` 仍报 CSRF 失败 | **正常现象**：inactive 对象已存在时 `CreateTable` 必然失败。判据看紧随的 `update+activate` 是否回 `"activated":true` |
| 「使用者 X 当前编辑 OBJ」（真锁） | 先 `ZLOCK_LIST` / `ZTEST_ENQ_SHOW` 确认锁对象技术名 —— **不等于 `E_xxx`**：程序 include 的锁是 **`ESRDIRE`**。`DEQUEUE_*` 加 `_scope='3'` 也解不掉别人的锁，找持有者或等超时 |
| MCP `UpdateDataElement` 报「locked by another user」 | **ZH 环境下大概率是假锁**。真因：handler 先跑 `validate`（`POST /sap/bc/adt/ddic/dataelements/validation`），对**已存在**对象返 400，而 `isAlreadyExistsError()` **只认英文 `already exists`**，中文判不出就上抛，再撞上「403 一律译成被锁」的兜底。**结论：ZH 环境 MCP 改不了已存在的数据元素** —— 改走 `mcp/scripts/adt_ddic.js` 直连或先删重建（`UpdateDomain` 无此前置，不受影响） |
| 部分列 SELECT 取回来全空（行数对、字段空） | `SELECT 列1,列2 … INTO TABLE @<结构表>` 是**按位置**赋值，不是按字段名。拿 `dd07t` 整行类型接 `domvalue_l, ddtext`，值会落进 `DOMNAME`/`DDLANGUAGE`。**不报错不告警**。修法：自建只含所需列、顺序一致的结构，或 `INTO CORRESPONDING FIELDS OF` |
| DDIC 对象激活失败，报 include 里的旧字段 | 见 [`references/structure-ops.md`](references/structure-ops.md)「删字段的连带检查」，推送用 `mcp/scripts/push_include_source.js` |
| DELETE 报 `Parameter corrNr could not be found` | 补 `?corrNr=<请求号>`；能报这个说明锁已放开，是好事 |
| 需要直连诊断/强删 | `node mcp/scripts/adt_ddic.js probe\|unlock\|delete\|activate dtel\|doma\|tabl <名>` |
| 表/数据元素被删了要恢复 | 系统内无残留可挖，**找原系统 abapGit XML**；只能靠 `DD03L` 逐字段重建，见 `references/create-table.md` |
| 激活表报 `[E] 维护和保存 <表> 的技术设置` | 表壳没有 DD09L（手工/半途建的表）→ **`DeleteTable` 后用 `CreateTable` 重建**，别去补 DD09L |
| 数据元素建了一半就断（`DD04L.AS4LOCAL='L'`、`DATATYPE`/`LENG` 全空） | 创建被中断的半成品。此后 `CreateDataElement` 报 CSRF、`UpdateDataElement` 报「locked」**都解不掉**（`ENQUEUE_READ` 证明无真锁）→ **`DeleteDataElement` 删掉重建即通** |
| `CreateDataElement` 报「位置的数量 < 数据类型 256 的最小数量 (STRING)」 | `STRING` 不能用 `predefinedAbapType`。改 `type_kind='domain'` + `type_name='STRING'`。半成品 SAP 会自动删，直接重跑 |
| 报表（ALV）列标题一片空白，或 SE11 里字段没描述 | 表字段用了**匿名内置类型**（`DD03T` 文本全空）。治本 = 改挂数据元素；应急 = 报表里手写 `SELTEXT_L/M/S` |
| 给已有表补挂数据元素，怕改坏数据 | 只换 `ROLLNAME`、**类型与长度逐字相同** ⇒ `UpdateTable` 不触发透明表转换，数据无损（`ZIFLOG` 实测）。改后逐字段比对 `DD03L` |
| 批量建对象跑到一半被 SIGTERM（约 2 分钟） | 沙箱超时。脚本必须支持按名过滤分批（每批 ≤8）；断了先查有没有半成品对象与 `ESDICT` 锁 |
| 想核字段的 `LOWERCASE` 标志 | `DD03L` 的 ADT 视图**不暴露**该列，且 **ADT DDL 没有字段级 lowercase 语法** ⇒ 外部字典照搬的表复刻不了（编号类字段无功能影响，交付里注明；真要加只能 SE11 手工勾） |
| 无头运行 500 / 只回一句拼接消息 | 见 [`references/diagnose-500.md`](references/diagnose-500.md)；`abap dumps` 拿 id、`abap dump <id>` 读全文，看「Error analysis」段的 procedure 名 + `CX_SY_*` 异常类 |
| 按钮点了没反应 | ①`pfno` 落在 49~70（改 `pfnoPool`）②功能码是源码里已无分支的死码（配置漏写导致被剔）③图标配对错（不报错但不显示）→ §3.2 |

ADT 直连请求头（照抄 `@mcp-abap-adt/adt-clients/dist/constants/contentTypes.js`）：
- `LOCK` 的 Accept：`application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result;q=0.8, …lock.result2;q=0.9`
- DDIC 对象 `GET` 只认 `Accept: */*`（`application/xml` → 406）
- 文本元素 primer GET **不要带** `Accept: application/vnd.sap.adt.textelements.v1`（406），用通配

---

## 6. 测试报告骨架

`mcp/scripts/ZZTEST_ISP002_测试报告.md` 是范式，章节：
元信息表 → 接口契约（签名/参数/凭证行规则）→ 测试主数据 → 用例与结果表 → 关键用例证据（凭证行明细 + 底表快照）→ 本轮定位并解决的问题（现象 / 排查过程 / 结论 / 处置）→ 遗留事项（责任方）→ 结论。

## 7. 相关技能

| 场景 | 技能 |
|---|---|
| BAPI / 标准函数调用（参数结构、静默失效、按域选型、语言、对账） | `sap-abap-bapi-usage` |
| 跨项目排障经验（120 条现象→根因→解法）、开新项目 checklist | `sap-abap-pitfalls` |
| 接口 JSON 字段名与空值控制（`name_mappings` / `compress`） | `sap-json-interface-mapping` |
| Excel 进出两向对账 | `sap-excel-io-ops` |
| 项目环境、集团、请求号、接口范式、生产对象清单 | 属项目私有，见你自己项目的作业总纲（写法参照仓库 `skills/examples/project-ops-template.md`） |
