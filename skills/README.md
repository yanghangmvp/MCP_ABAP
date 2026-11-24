# skills/ · 可自动加载的 Agent Skill

这些技能是**一个人跑完整套 ERP 实施项目后沉淀的操作手册**，按「一个事实只有一份权威版本」组织。

安装：

```bash
cp -r skills/sap-* ~/.workbuddy/skills/
```

装完在对话里提到「推报表」「调 BAPI」「建数据元素」等场景会自动匹配加载。

## 清单

| 技能 | 内容 | 体量 |
|---|---|---|
| [sap-abap-bapi-usage](sap-abap-bapi-usage/SKILL.md) | ★ **调 BAPI 之前先看这个**。索引式：`SKILL.md` 只有三张查找表（按 BAPI 名 / 按任务 / 按症状），正文在 `references/` 一个 BAPI 一个文件 | 131 行 + 18 册 1465 行 |
| [sap-abap-pitfalls](sap-abap-pitfalls/SKILL.md) | ★ **踩坑库**。约 120 条「现象 → 根因 → 解法」+ 症状速查表 + 五阶段开工 checklist | 282 行 + 569 行 |
| [sap-abap-prog-push-run](sap-abap-prog-push-run/SKILL.md) | 报表推送 / 激活 / 无头运行 / 测试报告。主册只留主干，专题分七册：传输请求与 FM、文本元素、ALV 按钮与 CUA、500 定位、探针纪律、语法/激活报错、生产订单状态 | 162 行 + 7 册 1089 行 |
| [sap-ddic-object-ops](sap-ddic-object-ops/SKILL.md) | 域 / 数据元素 / 表 / 结构 / 表类型的建与改；主册给铁律、动作序列、卡住速查、建对象脚本的四种范式，另四册：建表 / 字段建模 / 结构改造 / 删除与 E071 | 191 行 + 4 册 432 行 |
| [sap-export-column-mapping](sap-export-column-mapping/SKILL.md) | 导出 Excel 列 ↔ 源码字段的映射判定（「比值对撞 + 总量二次确认」四步法）；主册是四步法与踩坑案例，另四册是 FAGLFLEXT 复现 → 恒等式定位 → ACDOCA 核对 → 导出指引的连续取证链 | 156 行 + 4 册 574 行 |
| [sap-cua-gui-status-functions](sap-cua-gui-status-functions/SKILL.md) | GUI 状态功能码自动登记（`gen_cua.js` 配置驱动），绕开 SE41 人工操作 | 329 行 |
| [sap-s4hana-cloud-adt-connect](sap-s4hana-cloud-adt-connect/SKILL.md) | 接 S/4HANA Cloud 公有云：SSO→reentrance ticket→会话；会话无人值守续期；写对象的锁/406/EU510 排错；ABAP Cloud 语言版本禁用清单 | 425 行 |
| [sap-json-interface-mapping](sap-json-interface-mapping/SKILL.md) | 接口 JSON 键名命中契约：`name_mappings` 大小写、`compress` 丢空值、三形态探针 | 174 行 |
| [sap-tcode-create](sap-tcode-create/SKILL.md) | 批量建事务码：`RPY_TRANSACTION_INSERT` + `ststc_c_type_report` 常量 | 161 行 |
| [sap-dump-to-excel-cell](sap-dump-to-excel-cell/SKILL.md) | 从 short dump 反查「上传 Excel 哪一行哪一列出错」，给出可操作的 Excel 行列坐标 | 144 行 |

## 结构：BAPI 为什么是「索引 + 一文件一册」

原来 BAPI 经验散在四个技能里，同一个坑（如 `EXTENSIONIN` 标识字段必须 `CHAR1`）在三处各写一遍。
现在按「一个事实只在一处有权威版本」重排：

| 内容类型 | 归属 |
|---|---|
| BAPI / 标准函数的**通用规则**（调用、参数结构、静默失效、语言、对账） | `sap-abap-bapi-usage/references/_*.md` |
| **单个 BAPI** 的签名、坑、对账点 | `sap-abap-bapi-usage/references/<bapi-名>.md` |
| **跨多个 BAPI 的专题**（如 SD 增强字段承载链） | `sap-abap-bapi-usage/references/sd-*.md` |

新增一个 BAPI：

```bash
# 示例：为物料移动 BAPI 建册，文件名取 bapi-goodsmvt-create.md
cp skills/sap-abap-bapi-usage/references/_模板.md \
   skills/sap-abap-bapi-usage/references/bapi-<bapi名>.md
# 填完，在 SKILL.md 的三张表里各加一行
```

不改任何已有文件。命名规则：BAPI 全名小写、`_` 转 `-`；专题用 `<域>-<主题>`；通用规则用 `_` 前缀。单文件超 250 行考虑再拆。

## 结构：主册 + references（大文件一律这么拆）

主册超过 ~300 行就拆。判据不是内容总量，而是**一次对话里真正需要常驻的有多少**：

| 放哪 | 放什么 |
|---|---|
| `SKILL.md` | 触发条件、主干流程（每次都要走的步骤）、速查表，以及一张「要做什么 → 读哪册」的索引 |
| `references/<主题>.md` | 单一主题的深挖：某类对象的完整操作、某个报错的定位链路、某个案例的取证过程 |

三条硬规矩：

1. **分册不改章节号** —— 拆的时候保留原编号（§8.1 还是 §8.1），跨册的「见 §8.1」不用全库改；主册索引表负责指路。
2. **一个事实只有一处** —— 同一个坑不在分册间复制；主册只放判据 + 一行指引。
3. **单册超 300 行再拆** —— 否则拆成一堆 50 行的碎片，读的人要在文件之间来回跳。

现状：BAPI 18 册、prog-push-run 7 册、ddic 4 册、export-column-mapping 4 册；其余技能仍是单文件（≤350 行）。

## 什么内容不进技能库

判断一个东西该不该独立成技能，看三条：

1. **是不是一次性任务** —— 是的话归位到某份文档，不建技能（例：BDC→BAPI 迁移，改完就结束）
2. **是不是只对某个项目成立** —— 是的话属项目档案，放 `skills/examples/`（例：某项目的命名规范、系统拓扑）
3. **去掉会不会丢知识** —— 不会的话说明它与别处重复，删掉只留一处

三条都不满足（可复用 + 跨项目 + 有独有知识）才独立成技能。

## 与仓库其余部分的分工

| 内容 | 在哪 |
|---|---|
| ADT 写入六铁律（跨项目确定的硬约束） | [`mcp/docs/02-ADT写入铁律.md`](../mcp/docs/02-ADT写入铁律.md) |
| 脚本用法与环境变量 | [`mcp/docs/04-作业脚本手册.md`](../mcp/docs/04-作业脚本手册.md) 与 [`mcp/scripts/README.md`](../mcp/scripts/README.md) |
| 新项目开工到交付的检查清单 | [`mcp/docs/05-交付流程与检查清单.md`](../mcp/docs/05-交付流程与检查清单.md) |
| 一个真实项目的作业总纲长什么样 | [`skills/examples/project-ops-template.md`](examples/project-ops-template.md) |

**技能只放「换个项目也成立」的方法与判据。** 环境地址、请求号、甲方命名规范、对象清单属项目私有，一律不进 skills。

## 脱敏

技能原文写于真实客户项目，本目录是脱敏后的发布版：

| 原文 | 替换为 |
|---|---|
| 客户名 | `示例客户` |
| 系统 SID | `DEV` / `DEV-B` |
| 客户端号 | `100` / `300` |
| 内网地址 | `sapdev.example.com` |
| 账号 | `devuser` |
| 传输号 | `DEVK9xxxxx` |
| 项目工作区路径 | `$PROJ` |
| 人名 / 工号 | `张三` / `G000001` |

对象名保留 `ZMY_*` / `ZBPM_*` 这类形式作为示例锚点——去掉后「参照实现」类引用会失去落点。

### 占位符约定

技能里的路径只有两种写法，看到就知道该换成什么：

| 写法 | 含义 | 你该怎么做 |
|---|---|---|
| `$PROJ` | 你自己项目的作业工作区根目录 | 换成实际路径，例如 `~/my-abap-ws`。该目录下应有 `env/`（连接配置）与源码目录 |
| `mcp/scripts/...`、`mcp/docs/...` | 本仓库内的相对路径 | 相对**仓库根**，clone 后直接可用，不用改 |

约定来源一次，技能里不再重复解释。新增技能若出现别的前缀（`$SRC`、`$HOME/xxx`），视为缺陷，应改为上述两种之一。
