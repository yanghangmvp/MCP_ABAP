# MCP_ABAP — SAP ABAP ADT MCP 快速部署套件

> 从一个真实 ERP 实施项目里沉淀出来的「开箱即用 + 少踩坑」方案。
> 目标：换个项目、换个人，**5 分钟把 ABAP ADT MCP 跑起来**，并且不重复踩已经踩过的坑。

## 仓库分两块

| 目录 | 是什么 | 边界 |
|---|---|---|
| `mcp/` | 能跑起来的 ABAP ADT 通道：MCP Server 便携构建、离线整包、23 个 ADT 作业脚本（含统一 CLI `abap`）、部署与踩坑文档 | 只要连通 SAP，取这一块就够 |
| `skills/` | 6 个可被 Agent 自动加载的技能包（BAPI 索引、踩坑库、对象交付、公有云、接口 JSON、Excel） | 与 MCP 解耦，可单独拷进 `~/.workbuddy/skills/` |

两块互不依赖：`mcp/` 不需要 `skills/` 才能运行，`skills/` 里的命令默认按仓库根的相对路径书写（`node mcp/scripts/adt.js ...`）。

## 这是什么

| 层次 | 内容 | 位置 |
|---|---|---|
| MCP Server | 上游 `mcp-abap-adt` v7.0.3 的本地分支（dist 为真相源，含本地扩展），`readonly,high` 下 202 个工具（105 写 + 97 读，2026-11-24 实测；以 `tools/list` 为准） | `mcp/src/` |
| 离线整包 | 含 `node_modules`，免 `npm install`、免外网，解压即用：`MCP_ABAP-offline-<日期>.zip`（整合包：MCP + 脚本 + 技能 + 文档）/ `mcp-abap-adt-portable-local-<日期>.zip`（仅 MCP） | Releases 页附件 / `mcp/releases/` |
| 一键安装 | 生成 env（权限 600）+ 合并 `~/.workbuddy/mcp.json`（改动前自动备份） | `mcp/src/install.mjs` |
| 自检 | 验证 server 启动 / 工具数量 / 到 SAP 的端到端 SQL | `mcp/src/verify.mjs` |
| 作业脚本 | 23 个 ADT 直连脚本：统一 CLI `abap`（get/push/text/act/lock/q/run/dumps/doctor）、回读源码、推源码、推文本元素、激活、查 dump、删探针、CUA 登记、E2E 探针生成、锁账本 | `mcp/scripts/` |
| 公有云脚本 | 6 个 S/4HANA Cloud 专用：会话自动续期、SSO 免人工登录、会话注入代理、推类/推 DDIC | `mcp/scripts/s4cloud/` |
| 经验文档 | 写入铁律、踩坑清单、脚本手册、交付检查清单 | `mcp/docs/` |
| 技能包 | 6 个可自动加载的 Agent Skill：BAPI **索引**（一个 BAPI 一个文件）、120 条踩坑库、对象交付（推送/DDIC/TCODE/CUA 三合一）、公有云、接口 JSON、Excel | `skills/` |
| 示例档案 | 一份真实项目作业总纲的脱敏版：开工前必问的 8 件事 + 填好的样例 | `skills/examples/` |

**适用范围**：On-Premise ECC / S/4HANA + Basic Auth + ADT（S_ADT_RES 权限）+ Node.js >= 22；客户端以 WorkBuddy 为主，stdio 配置同样适用于其他 MCP 客户端。

**不适用范围**：BTP / ABAP Cloud 的 JWT、service key 认证（上游支持，本包未随包验证）；Kerberos SSO（为压缩路径深度已移除可选原生依赖，可 `npm i kerberos` 补回）。

**公有云（ABAP Cloud / Public Edition）另有一套独立通道**：不走 Basic Auth，而是 `浏览器 SSO(SAML→IAS) → reentrance ticket → 会话 Cookie`，且必须 HTTP/2 + `stateful` 头。脚本在 `mcp/scripts/s4cloud/`，全景见 [mcp/docs/06](mcp/docs/06-S4HANA公有云实施记录.md)。

---

## 离线整合包：不想 clone、或目标机没外网

`MCP_ABAP-offline-<日期>.zip`（约 12 MB）：MCP 运行时（含 `node_modules`）+ 23 个作业脚本 + 6 个技能 + 6 篇文档，**免 `npm install`、免外网，解压即用**。目录与仓库一致：

```
MCP_ABAP-offline-20261221/
├── 离线安装说明.md        ← 先看这个
├── mcp/src/               便携运行时（bin / dist / node_modules / install.mjs / verify.mjs / env 模板）
├── mcp/scripts/           23 个脚本（abap.js 统一 CLI、lib/ 锁账本、s4cloud/ 公有云）
├── mcp/docs/              6 篇经验文档
└── skills/                6 个技能 + examples/
```

解压到固定短路径 → `cd mcp/src && node install.mjs --name=dev ...` → 重启 WorkBuddy 点「信任」。只想要 MCP、不要脚本和技能时，单拷 `mcp/src/` 也能用（等同下面的便携包）。

---

## 路线 A：只要 MCP，最快上线（推荐）

1. 到仓库 **Releases** 页（或 `mcp/releases/`）取 `mcp-abap-adt-portable-local-<日期>.zip`（约 11 MB，含 node_modules）。
2. 解压到**固定的短路径**，解压后不要再挪动（配置里写的是绝对路径）：
   - Windows：`C:\tools\mcp-abap-adt\`
   - macOS / Linux：`~/tools/mcp-abap-adt/`
   > Windows 不要放在「下载」或多层中文目录下，会撞 260 字符路径上限；用 7-Zip 解压更稳。
3. 在解压目录里执行：

```bash
node install.mjs --name=dev \
  --url=https://your-s4-host:44300 \
  --client=300 \
  --user=YOUR_USER \
  --pass=YOUR_PASSWORD
```

   也可以直接 `node install.mjs` 交互式填写（密码不回显）。脚本会在包内生成 `env/onprem/dev.env` 并把 `adt-dev` 合并进 `~/.workbuddy/mcp.json`。
4. **完全退出并重启** WorkBuddy，到连接器/MCP 管理页对 `adt-dev` 点「信任」。只关窗口不生效。
5. 自检：

```bash
node verify.mjs --name=dev                                  # 只验证 server 与工具集
node verify.mjs --name=dev --sql="SELECT mandt, mtext FROM t000"   # 端到端连通
```

详细参数、排错表见 [mcp/docs/01-部署指南.md](mcp/docs/01-部署指南.md)，包内原始说明见 `mcp/src/INSTALL.md`。

---

## 路线 B：clone 仓库，连作业脚本一起用

```bash
git clone https://github.com/yanghangmvp/MCP_ABAP.git
cd MCP_ABAP
```

`mcp/src/` 是可读源码（**不含** `node_modules`）。作业脚本通过 `require.resolve` 复用 MCP 包的依赖，需要补上依赖，二选一：

```bash
# 离线：把 zip 里的 mcp-abap-adt/node_modules 解压到 mcp/src/node_modules
# 在线：
cd mcp/src && npm install --omit=dev
```

然后在 `mcp/src/` 里跑一次 `install.mjs --name=dev ...`。生成的 `mcp/src/env/onprem/dev.env` 同时供 MCP Server 和 `mcp/scripts/` 使用；脚本默认读它，也可用 `SAP_ENV_FILE` 指向别的环境文件。

```bash
# 统一 CLI（推荐）：先自检，再干活
node mcp/scripts/abap.js doctor
node mcp/scripts/abap.js get PROG ZMY_PROGRAM --out=/tmp/before.abap     # 回读现网源码（改任何既有对象前的第一步）
node mcp/scripts/abap.js q "SELECT bukrs, butxt FROM t001" 20            # 查数
node mcp/scripts/abap.js dumps                                          # 看短转储
node mcp/scripts/abap.js push prog ZMY_PROGRAM --src=x.abap --desc="标题" --pkg=ZMY_PKG --corr=DEVK900006

# 也可以直接调底层脚本
node mcp/scripts/get_source.js PROG ZMY_PROGRAM --out=/tmp/before.abap
node mcp/scripts/adt.js query "SELECT bukrs, butxt FROM t001"
node mcp/scripts/adt.js dumps
```

脚本清单与全部环境变量见 [mcp/docs/04-作业脚本手册.md](mcp/docs/04-作业脚本手册.md)。

---

## 三个必须记住的配置要点

1. **`NO_PROXY=*`（`no_proxy=*`）别删**。本机/公司代理指向 `127.0.0.1` 时，ADT 请求会 `socket hang up`，表象和「连不上 SAP」一样。`install.mjs` 已自动写入。
2. **`--exposition` 里 `high` 与 `low` 互斥**，只能二选一。`readonly,high` = 只读 + 写操作（建对象、改源码、激活），日常开发用这个。
3. **MCP 工具不能指定集团**，连哪个集团由 env 里的 `SAP_CLIENT` 决定。要切集团就配多套：`node install.mjs --name=qas ...`，互不覆盖。

`~/.workbuddy/mcp.json`（**没有点前缀**）手动配置示例：

```json
{
  "mcpServers": {
    "adt-dev": {
      "command": "/absolute/path/to/node",
      "args": [
        "/absolute/path/to/mcp-abap-adt/bin/mcp-abap-adt.js",
        "--env-path=/absolute/path/to/env/onprem/dev.env",
        "--exposition=readonly,high"
      ],
      "env": {
        "NODE_TLS_REJECT_UNAUTHORIZED": "0",
        "NO_PROXY": "*",
        "no_proxy": "*"
      },
      "disabled": false
    }
  }
}
```

---

## 经验文档（这才是复用价值所在）

| 文档 | 解决什么问题 |
|---|---|
| [01 · 部署指南](mcp/docs/01-部署指南.md) | 多系统/多集团、手动配置、报错对照表、自检排错 |
| [02 · ADT 写入铁律](mcp/docs/02-ADT写入铁律.md) | 六条硬约束 + 「返回成功但数据没变」的判定手法 |
| [03 · 踩坑清单](mcp/docs/03-踩坑清单.md) | 约 40 条「现象 → 根因 → 解法」，覆盖语法 / DDIC / FM / JSON 接口 / F4 / 探针 |
| [04 · 作业脚本手册](mcp/docs/04-作业脚本手册.md) | 23 个脚本的用途、参数、示例与前置条件（含统一 CLI `abap`） |
| [05 · 交付流程与检查清单](mcp/docs/05-交付流程与检查清单.md) | 新项目开工到交付的五阶段 checklist |
| [06 · S/4HANA 公有云实施记录](mcp/docs/06-S4HANA公有云实施记录.md) | ★ 公有云（ABAP Cloud）这条完全不同的路：SAML/IAS 通道、stateful 锁、语言版本禁用清单、CDS `LA(020)`、OData/EML 写法、性能与并发的实测结论 |

---

## 技能包（Skills）— 把「怎么做」交给 AI 自动加载

`mcp/docs/` 是给人读的，`skills/` 是给 AI 读的：每个目录一个 `SKILL.md`，把「遇到 X 就按 Y 顺序做」写成可自动匹配加载的技能，不需要每次重新解释上下文。

```bash
cp -r skills/sap-* ~/.workbuddy/skills/     # 装进 WorkBuddy
```

| 技能 | 解决什么问题 |
|---|---|
| `sap-abap-bapi-usage` | ★ **BAPI 索引**：一个 BAPI 一个文件（15 个接口册 + 3 个通用册 + 新增模板），SKILL.md 只有三张查找表；新增一个 BAPI = 加一个文件 + 索引加一行 |
| `sap-abap-pitfalls` | ★ 约 120 条「现象 → 根因 → 解法」+ 症状速查表 + 五阶段开工 checklist |
| `sap-abap-object-delivery` | ★ **对象交付主册**（三条路径 + 12 册专题）：推源码 / 激活 / 无头运行 / 500 定位 / ALV 按钮与 GUI 状态 / 文本元素 / 测试报告；DDIC（域 / 数据元素 / 表 / 结构 / 表类型）建与改；外围对象（批量建事务码 `RPY_TRANSACTION_INSERT` + 批量登记 GUI 状态功能码 `gen_cua.js`，都绕开 SE93/SE41 人工操作） |
| `sap-json-interface-mapping` | 接口报文键名命中契约、`compress` 丢空值、三形态探针 |
| `sap-excel-io-ops` | Excel 两个方向：**进**（上传 dump 反查到具体单元格，含 TAB 拆列坑）、**出**（导出列 ↔ 源码字段映射，数据对撞不按标签猜） |
| `sap-s4hana-cloud-adt-connect` | ADT 接 S/4HANA Cloud 公有云：SAML/IAS 认证链路、会话无人值守续期、写对象的锁与 406/EU510 排错、ABAP Cloud 语言版本禁用清单 |

技能原文写于真实客户项目，发布版已做**客户名 / 内网地址 / 账号 / 传输号 / 人名 / 本地路径**的泛化替换，技术判断与结构未改。对照表见 [skills/README.md](skills/README.md)。

### 什么内容不进技能库

技能只收「**换个项目照样成立**」的东西。系统拓扑、请求号、命名规范、对象清单、项目封装的接口签名 —— 这些是甲方和团队定的，换项目全变，**不进技能库**。

想看一份合格的「项目作业总纲」长什么样，见 [**skills/examples/project-ops-template.md**](skills/examples/project-ops-template.md)：一份真实项目总纲的脱敏版，第 0 节列出了**开工前必须问清的 8 件事**（这部分任何项目都能直接用），1~10 节是填好的样例 —— 抄结构，别抄命名和约定。

---

## 安全与合规

- `mcp/src/env/onprem/*.env` 含明文凭据，**已在 `.gitignore` 中排除**，权限 600；不要提交、不要贴进 issue、不要写进交付物。
- **OP 与公有云配置分目录存放**，不共用同一个 `*.env`：

  ```
  <WORK_ROOT>/env/
  ├── onprem/     # OP：Basic Auth，账号密码 + 集团，长期不变
  └── s4cloud/    # 公有云：会话 Cookie + IAS 登录态，会过期、被脚本自动重写
  ```

  理由：公有云那半边每次续期都覆盖写，混在 OP 目录里清理时容易连带删掉 `dev.env`。
  公有云脚本默认读 `${S4_ENV_DIR:-<S4_ROOT>/env/s4cloud}`，可用 `S4_ENV_DIR` 覆盖。
- 写 SAP 前先查锁、先留 backup；能 dry-run 就 dry-run。生产系统慎用写类工具。
- 本仓库**不含**任何客户业务源码、功能说明书、测试报告或真实连接信息。作业脚本已做路径自适应与对象名泛化。
- 源码基于 MIT 协议的 [`fr0ster/mcp-abap-adt`](https://github.com/fr0ster/mcp-abap-adt) v7.0.3。上游已迭代到 19.x，本包**锁版本不跟随升级**（升级需重跑工具集回归）。溯源与改动清单见 [NOTICE.md](NOTICE.md)、[LICENSE](LICENSE)。

---

## 维护：怎么持续往里沉淀

这个仓库越用越值钱，所以关键不是一次整理得多漂亮，而是**每次优化都进得来**。改动只有三类，落点不同：

| 你改了什么 | 落在哪 | 怎么落地 |
|---|---|---|
| MCP 源码（加工具 / 修缺陷） | `mcp/src/` | 直接改。运行链路指向这里，改完即刻生效；编译验证后 commit |
| 技能（判据 / 坑位 / 方法） | `skills/` | 直接改，commit |
| 作业脚本 | 你自己的 `$PROJ/scripts/` | 改完跑下面那条命令，把该入库的挑出来脱敏进 `mcp/scripts/` |

### 一条命令看两边差多少

```bash
node mcp/scripts/sync-check.mjs --live=$PROJ
```

`$PROJ` 是你的现场工作区根（含 `env/` 与 `scripts/`）。输出三类：

- **只现场有** —— 大多数是项目专用脚本，**不必入库**；通用工具才值得挑出来
- **两边不同** —— 按差异行比例降序。比例小通常是脱敏/路径改造（正常），比例大要逐行核对是不是逻辑分叉
- **只仓库有** —— 现场删了，还是当初没同步过去

它只对「文档引用了不存在的文件」「README 工具数与 `TOOLS.md` 清单不同步」报非零退出码。**脚本差异不算错** —— 发布版做过路径参数化和对象名泛化，本来就不会与现场版逐字相同。

### 收工前的固定动作

```bash
# 1) 看漂移
node mcp/scripts/sync-check.mjs --live=$PROJ

# 2) 动过 MCP 源码：类型检查 + 构建保护（只报告，不冲掉 dist）
cd mcp/src && npx tsc --noEmit -p tsconfig.json && node scripts/build-safe.mjs && cd ../..

# 3) 要发出去时打个整包（产物在 mcp/releases/，不进 git）
cd mcp/src && node scripts/pack-portable.mjs --out ../releases && cd ../..

# 4) 提交
git add -A && git commit -m "..." && git push
```

### 三条不许破的规矩

1. **一份真源**。MCP 只有 `mcp/src`。不要再往外复制一份 dist —— 历史上 `mcp/portable` 就是这么长出来、然后烂掉的（缺工具、缺修复、数字写错）。
2. **产物不进 git**。zip 走 Release 附件；`dist/` 保留（它是这个 fork 的真相源），但重新构建前必须跑 `build-safe`，否则会静默丢掉只有 dist 实现的工具。
3. **数字不手写**。工具数、脚本数写进文档，就必须能被 `sync-check` 核对出来。

改动记录写在 [CHANGELOG.md](CHANGELOG.md)，格式是「问题 → 根因 → 改法 → 验证」。

---

## 目录结构

```
MCP_ABAP/
├── README.md                 本文件
├── CHANGELOG.md              改动记录（问题 → 根因 → 改法 → 验证）
├── NOTICE.md                 上游溯源 / 版本 / 改动清单
├── LICENSE                   上游 MIT 许可（保留原版权声明）
│
├── mcp/                      ── MCP 本体与配套（跑 ABAP 通道所需的一切）
│   ├── src/                  ★ 唯一开发源：上游 v7.0.3 + 本地扩展，dist 为真相源
│   │   ├── src/              TypeScript 源码（回填进行中，13 个模块仍只有 dist）
│   │   ├── dist/             运行产物，也是改动入口；`npm run build` 走 build-safe 保护
│   │   ├── TOOLS.md          工具清单（202 项，与 README 的数字由 sync-check 互校）
│   │   ├── scripts/pack-portable.mjs   一条命令重打发布包
│   │   └── env/              onprem/ 与 s4cloud/ 模板（入库只有 *.env.example）
│   ├── releases/             发布说明（zip 走 Releases 附件，不入库）
│   ├── scripts/              23 个 ADT 直连作业脚本（On-Premise；abap.js = 统一 CLI）
│   │   ├── abap.js           ★ 统一 CLI 入口（代理模式）
│   │   ├── prep_object.js    改对象前的一轮预取（最常用的一个）
│   │   ├── lock.js / lib/lockguard.js  编辑锁查看/释放/诊断 + 锁账本
│   │   ├── sync-check.mjs    仓库 vs 现场工作区的漂移检查
│   │   └── s4cloud/          6 个公有云脚本（SSO 续期 / 会话代理 / 推类 / 推 DDIC）
│   └── docs/                 部署指南 / 写入铁律 / 踩坑清单 / 脚本手册 / 交付清单 / 公有云记录
│
└── skills/                   ── 可自动加载的 Agent Skill（与 MCP 解耦）
    ├── README.md             技能索引与选型（含 $PROJ 占位符约定与脱敏规则）
    ├── examples/             项目作业总纲示例档案（脱敏，抄结构不抄约定）
    └── sap-*/                6 个技能（对象交付 12 分册、BAPI 索引 18 分册、踩坑库 120 条 等）
```

> **只改 `mcp/src`。** 2026-11-24 之前仓库里另有一份 `portable/`，是 fork 的手工快照，
> 与真实开发副本各走各的，越优化差距越大。现在并成一份，改动只有一条路径：
> 改 `mcp/src` → `node scripts/pack-portable.mjs --out ../releases` → 传 Release。
