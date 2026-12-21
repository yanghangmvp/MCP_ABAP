# CHANGELOG

按「问题 → 根因 → 改法 → 验证」记录。**不记录"改了哪些文件"，记录"为什么这么改"** —— 半年后需要的是后者。

倒序，最新在上。

---

## 2026-12-21 · 离线整合包（MCP 运行时 + 脚本 + 技能 + 文档）与 verify 默认路径修复

**问题**
README 一直写「到 Releases 页下载离线整包」，但 Releases 为空；本地 `mcp/releases/` 只有一个 11-24 的纯 MCP 便携包（只含 `bin/ dist/ node_modules/ install.mjs verify.mjs INSTALL.md TOOLS.md env 模板`），不含 23 个作业脚本、6 个技能和文档。拿到这个包的人只能接 MCP，`abap` CLI、技能里写的命令全部落空。另外按 INSTALL.md 第 3 步跑 `node verify.mjs --name=dev` 必报「找不到 env 文件」：`install.mjs` 写到 `env/onprem/<name>.env`，`verify.mjs` 默认读 `env/<name>.env`。

**根因**
便携包打包脚本 `pack-portable.mjs` 只认 `mcp/src/` 一块，设计目标是「只要 MCP」；脚本、技能、文档散在仓库另外两处，没有人把它们装进同一个包。verify 的默认路径写在「配置目录分家」（`env/onprem/`）之前，分家时只改了 install 没改 verify。

**改法**
- 产出 `mcp/releases/MCP_ABAP-offline-20261221.zip`（约 12 MB，不进 git）：目录按仓库布局摆放 —— `mcp/src/`（便携运行时，同 11-24 包）、`mcp/scripts/`（23 脚本 + `lib/` + `s4cloud/`）、`mcp/docs/`（6 篇）、`skills/`（6 技能 + `examples/`）、`README.md` `CHANGELOG.md` `LICENSE` `NOTICE.md`，外加根目录 `离线安装说明.md`
- 布局与仓库一致（`mcp/scripts` 与 `mcp/src` 同级），`abap.js` 的 `REPO_ROOT=mcp/`、`MCP=mcp/src` 无需改动即可工作；只拷 `mcp/src/` 单独用也成立（等同旧便携包）
- `mcp/src/verify.mjs`：默认 env 改为先找 `env/onprem/<name>.env`，找不到再回落 `env/<name>.env`
- 文档：`README.md` 加「离线整合包」段并把「离线整包」行指向实际产物；`mcp/releases/README.md` 补两个包的清单与组装方式

**验证**
- `unzip -t` 通过；解压到空目录后 `node mcp/src/bin/mcp-abap-adt.js --version` → `7.0.3`
- `ABAP_WS=<解压目录> node mcp/scripts/abap.js doctor`：依赖可解析、10 个关键脚本在位（env 未生成时按预期只报缺 env）
- `node install.mjs --env-only --name=dev ...` 生成 `env/onprem/dev.env`（权限 600）→ `node verify.mjs --name=dev` → server 启动、212 工具（readonly,high）
- 包内无真实凭据（仅 `*.example`），无 `.DS_Store` / `__MACOSX`；scripts / skills / docs 文件清单与仓库逐一对齐（104 / 43 / 6）

---

## 2026-12-17 · 统一 CLI `abap` 与锁账本入仓（现场 11-24 的 W1 产出补入仓库）

**问题**
技能正文已经改用 `abap push prog ...` / `abap q ...` / `abap lock diag ...` 这类短命令，但仓库里没有 `abap` CLI，也没有它依赖的 `lock.js` / `activate_obj.js` / `push_clas_source_adt.js` / `lib/lockguard.js` / `push_prog_update.js`——照技能敲命令会找不到脚本。现场 `scripts/abap.js`（11-24 建、12-07 改）与 4 个依赖脚本都硬编码了本机路径 `/Users/<user>/Desktop/ABAP-AI`。

**根因**
CLI 是在现场工作区写的（代理模式，`ROOT` = 现场目录、`WORK` = `scripts/work/`），没做仓库的路径自适应；依赖脚本也是从现场脚本直接长出来的。

**改法**
- 入仓 `mcp/scripts/abap.js`（542 行）+ `lock.js`、`activate_obj.js`、`push_clas_source_adt.js`、`push_prog_update.js`、`lib/lockguard.js`，共 6 个文件
- 路径全部改为自适应（与 `prep_object.js` 同款）：`REPO_ROOT` = `mcp/`，`MCP` = `mcp/src`，工作区根 `ROOT` 优先 `ABAP_WS`，否则向上找含 `env/` 或 `backup/` 的目录，最后回落 `mcp/src`；默认 env 在「工作区 `env/onprem/dev.env`」与「`mcp/src/env/onprem/dev.env`」间自动取存在的那个
- CLI 的 `WORK` 改为 `__dirname`（`mcp/scripts/`），`resolveEnvFile` 支持工作区 / `mcp/src` 双布局
- 文档：`mcp/scripts/README.md` 加「统一入口」段与 5 个脚本；`mcp/docs/04` 加 `abap` 小节与脚本清单；`README.md` 脚本数 18 → 23、公有云 4 → 6、路线 B 示例改用 `abap` 命令；顺带修 3 处过期的 `cd mcp/portable && npm install`

**验证**
- `node mcp/scripts/abap.js doctor`（`ABAP_WS=现场工作区`）全绿：env 三套 / 依赖可解析 / 10 个关键脚本在位 / 锁账本 94 条遗留锁给出 warn
- `abap env` 正确打印脱敏后的 host/client/user；`abap push prog ... --dry` 参数翻译正确；非 `$TMP` 包缺 `--corr` 被 preflight 拒绝（exit 1）
- 6 个文件 `node -c` 语法全过；`sync-check` 文档引用全部存在
- 私有路径 / 真实账号零残留（`grep Desktop|yanghang|ED2|handdev|航哥` 为空）

---

## 2026-12-17 · 对象交付三册合一 `sap-abap-object-delivery`（现场 11-24 晚的更新补入仓库）

**问题**
`sap-abap-prog-push-run`（162 行 + 7 册）、`sap-ddic-object-ops`（191 行 + 4 册）、`sap-tcode-cua-setup`（494 行）三个技能分开挂着，实际作业时是同一件事的三段：推源码 → 建/改 DDIC → 配 TCODE 与 GUI 状态，共用同一条 ADT 链路（csrf → lock → PUT → unlock → activate）和同一套铁律。现场 2026-11-24 晚已合并为 `sap-abap-object-delivery`，仓库停在合并前状态，两边开始漂移。

**根因**
拆分按「写到哪类对象」切的，不是按「一次交付会不会一起出现」切的。合并只做在现场 `~/.workbuddy/skills/`，没回流仓库。

**改法**
- 新建 `skills/sap-abap-object-delivery/`：主册 343 行（§0 统一铁律：语言 ZH / 剥代理 / 假锁 / 集团切换 / 请求号双规则 / 200≠成功 / stateful 头；§1 推源码 → §2 DDIC → §3 事务码与 GUI 状态 → §4 运行验证 → §5 卡住速查 → §6 测试报告 → §7 相关技能），12 册 references（原 11 册迁入 + `tcode-cua-api.md` 由 `sap-tcode-cua-setup` 494 行下沉，只去 frontmatter 加一行定位说明）
- 删除旧三目录；交叉引用 10 处同步（`README.md`、`skills/README.md`、`mcp/scripts/README.md`、`skills/examples/project-ops-template.md`、`sap-abap-bapi-usage` SKILL + `bdc-fallback.md`、`sap-abap-pitfalls` SKILL + `casebook.md`、`alv-cua.md`、`probe-e2e.md`）
- 踩坑库补 6 条（从公有云技能摘要过来，症状速查表口径）：stateful 头 / 先 UNLOCK 再 ACTIVATE / URL 拼接伪权限错 / 形参 `TYPE p LENGTH` / 云版本禁 `WRITE ... TO` / `AT NEW` 已废弃
- `sap-s4hana-cloud-adt-connect` 补 2026-12-17 两条：会话文件实际在 `$PROJ/env/s4cloud/.s4cloud-session`（`--cookie-file` 显式传）、行为池类实现走 `includes/implementations` + `push_class_include.py`
- 发布版脱敏沿用既有口径：客户名→示例客户、ED2→DEV、ED2K9→DEVK9、handdev02→devuser、`~/Desktop/ABAP-AI`→`$PROJ`、`scripts/work/`→`mcp/scripts/`、`env/onprem/`→`mcp/src/env/onprem/`

**验证**
- 技能清单 8 → 6：bapi-usage / pitfalls / object-delivery / s4cloud / json-interface / excel-io
- 全仓搜旧技能名零残留（仅本文件历史条目保留）；主册 12 个 references 链接全部存在
- `sync-check`：文档引用全部存在、工具数 README 202 对 TOOLS.md 202
- markdown 相对链接 263 条，`mcp/`、`skills/` 侧失效 0（14 条全在 `mcp/src/` 上游文档，既有问题）

---

## 2026-11-24（三）· Excel 两个方向合并为 `sap-excel-io-ops`

**问题**
`sap-dump-to-excel-cell`（144 行，上传 dump 反查到单元格）与 `sap-export-column-mapping`（156 行 + 4 册，导出列 ↔ 源码字段映射）分开挂着。两者作业方向相反，但用的是同一组手法：读本地 Excel、拿 SAP 侧数据逐位对撞、绝不按列标签猜。分开时「先复现到逐位、再谈差异」这条心法在两边各写一遍，口径桥（残余差额必须声明对标哪个项目号）也只挂在导出那份里，上传侧要写结论时找不到。

**根因**
拆分按「输入是什么」切的（一份是 dump、一份是导出表），没按「手法是不是同一套」切。

**改法**
- 合并为 `sap-excel-io-ops`（306 行 + 4 册 566 行）：§1 **进**（上传：ALSM → 复现读取顺序 → 单元格）→ §2 **出**（导出：四步配方 → 案例 → 四册取证链）→ §3 **共用**（口径桥、openpyxl 双等号、本地环境）
- 正文是两份原文并集，只重排章节号；`references/` 四册原样迁移，未改一字
- 交叉引用 5 处同步（`README.md`、`skills/README.md`、`sap-abap-pitfalls`、`examples/project-ops-template.md`、现场 `sap-abap-ed2-project-ops`）
- 顺带把 §1.4 里指向的技能名改成现行名 `workbuddy-local-office-edit`（原文写的是已不存在的 `tencent-local-office-edit`）

**验证**
- 16 个关键事实点抽查全在位（`{0933;0018;CNY}` / `0-based 列 = COL - 1` / `chr(9)` 拆列 / `0202609` 静默变形 / `ZJE_CE` / `−1,313,108.85` / `650/650` / `Σ=269,762,133.563363` / `==Y2-I2` / `0.018%` 等）
- `references/` 四册与现场原版 `diff -r` 逐字节一致
- 相对链接 90 条失效 0；仓库 8 份 + 现场 9 份 frontmatter 首行全为 `---`
- 全仓 + 现场 + `ABAP-AI` 三处搜旧技能名零残留

---

## 2026-11-24（二）· TCODE 与 CUA 两技能合并，全部技能描述瘦身

**问题**
技能清单里 `sap-tcode-create`（161 行）与 `sap-cua-gui-status-functions`（329 行）分开挂着，但两者是同一件事的两半：ADT 既没有 tcodes 资源也没有 GUI 状态资源，都是「写 `$TMP` 报表调宿主 API」；CUA 那份自己在第 13 行写着「与 `sap-tcode-create` 同构」。实际作业时建 TCODE 和配工具栏按钮总在同一轮里做，模型要先读一份再读另一份。
另一件事：十个技能的 `description` 合计约 7.8 KB，是随系统提示常驻的开销，里面却塞着「pfno/but_no 自动挑号、重跑幂等、图标配对校验」这类本该躺在正文的细节。

**根因**
技能拆分是按「写到哪个对象」切的，不是按「作业时会不会一起出现」切的。`description` 当初是从正文摘要出来的，没做过「常驻成本」这道约束 —— 它只需要让人（和模型）判断「该不该进来」，不需要把进来之后要看的都写了。

**改法**
- 合并为 `sap-tcode-cua-setup`（494 行）：§0 共同前提（ADT 两个资源都没有）→ §1 事务码 → §2 GUI 状态 → §3 新报表交付三步归属。正文是两份原文的并集，只重排章节号与内部引用，事实逐条保留
- 九个技能的 `description` 统一压到 380~620 B（合计 7813 → 4826 B，减 38%），触发词一个没删，删掉的是「含 XXX、含 YYY」这类正文清单
- 交叉引用同步改：`README.md`、`skills/README.md`、`sap-abap-pitfalls`、`sap-abap-prog-push-run`（含 `references/alv-cua.md`）、`examples/project-ops-template.md`
- `.backup/` 进 `.gitignore`（合并前的两份原文留在本地，不进版本库）

**验证**
- 合并版 494 行 vs 原文 161+329=490 行；抽查 16 个关键事实点（`ststc_c_type_report` / `RS_TRANSACTION_ADD` / `noPfk` / `GUI_ICTEXT` / `ICON_SELECT_ALL` / `EUDB` / `ioc:` / `D020S` / `EC 801` / `strip_zcodes` 等）全部在位，`HANDDEV02` 正确未出现在脱敏版
- 十个技能 frontmatter 首行全为 `---`，YAML 可解析
- 全仓 + 现场 `~/.workbuddy/skills` + `~/Desktop/ABAP-AI` 三处搜旧技能名，除历史日志与 `backup/` 快照外零残留

**顺带修掉的**
现场 `~/.workbuddy/skills/` 里，`sap-tcode-create` 与 `sap-cua-gui-status-functions` 两份 `SKILL.md` 的 frontmatter 首行是 `\---`（反引号也被转义成 `\``），YAML 解析不出来 —— 即这两份在现场从来没被加载过。合并后自然消失，现场十份首行现已全部为 `---`。

---

## 2026-11-24 · 收成单仓单一真源，作业脚本参数化

**问题**
仓库里有两份 MCP 的 dist：`mcp/portable/`（11-17 的手工快照）和 `~/mcp/mcp-abap-adt`（在用的开发版）。仓库那份少两个工具（`GetTextElements` / `UpdateTextElements`）、少写通道 CSRF 修复，工具数还写着 210。同时 16 个作业脚本默认读 `env/dev.env`，而 11-17 环境分家后实际路径是 `env/onprem/dev.env`。

**根因**
"优化"发生在开发目录，仓库靠人工同步。同步一次之后就没人记得，差距只会越拉越大。脚本里的 env 默认值写在分家之前，改目录时没跟着改。

**改法**
- 用 `git subtree` 的等价操作（`merge -s ours` + `read-tree --prefix`）把 fork 的 12 次提交并进来，成为 `mcp/src`；删除 `mcp/portable`
- 51 处文档路径 `mcp/portable/` → `mcp/src/`；16 个脚本 `MCP_ROOT` 指向 `mcp/src`
- 脚本默认 env 统一到 `env/onprem/`
- 发布 zip 移出版本库（`*.zip` 进 `.gitignore`），改走 GitHub Release 附件
- 运行链路（运行链路的软链）改指仓库 `mcp/src` —— 之后改 MCP 就天然改在仓库里

**验证**
- 用 `mcp/src` 重打发布包 10.7 MB / 9611 文件，`unzip -t` 无错，包内注册 345 个工具
- markdown 相对链接 267 条，`mcp/`、`skills/` 侧失效 0
- `adt.js query` 连 DEV 100 返回真实数据

---

## 2026-11-24 · 作业脚本去私有路径，缺的脚本补进仓库

**问题**
技能里教人跑的 `s4cloud-adt-proxy.js`、`s4cloud-write-class.js`、`prep_object.js` 在仓库里根本不存在；`~/<工作区>` 这类私有路径散在 10 个技能里；还有 14 处引用指向 `$TMP` 探针源码（按约定测完即删、从不入库）。新项目照着敲会直接找不到文件。

**根因**
技能写于真实项目，脱敏时只替换了客户名和域名，没处理"文件在不在仓库里"。另外上一轮批量把 `scripts/` 改成 `mcp/scripts/` 时，把**现场工作区**的 `scripts/` 也误改了，凭空造出一批指向仓库的假路径。

**改法**
- 技能里的路径统一两种写法：`$PROJ`（读者自己的工作区）、`mcp/scripts/...`（仓库内相对路径），`skills/README.md` 定义一次
- `prep_object.js`（749 行，改对象前的一轮预取）、`adt-proxy.js`（会话注入代理）、`write-class.js`（带锁重试写类）纳入 `mcp/scripts/`，路径改自动探测（`ABAP_WS` / `S4_ROOT` / 向上找 `env/`）
- 探针与 harness 配置的引用改回 `$PROJ/scripts/...`，不再声称仓库里有
- 纠正一处**文档说谎**：`mcp/scripts/README.md` 原写 proxy "已弃用，改为直接读会话文件打 `-api` 域名"。实际现场 `.mcp.json` 的 `adt-cloud` 用的就是 `SAP_URL=http://127.0.0.1:9797` + `SAP_USERNAME=proxy` —— proxy 没弃用，是唯一生效路径

**验证**
- `prep_object.js` 真实环境跑通：1.5 秒取齐源码 / 文本元素 29+5 条 / 包 ZFICO / 8 个请求号 / 档案命中段，零错误
- `adt-proxy.js` 三条分支对：缺域名报错、缺会话位置报错、正常起监听
- 仓库路径引用缺失从 24 个降到 0

---

## 2026-11-24 · 加 sync-check：让"仓库落后于现场"变成可见的清单

**问题**
日常作业在现场工作区，仓库是沉淀版。哪次改完忘了同步、哪个通用脚本没入库，全靠人记。

**根因**
没有"两边差多少"的量化手段。

**改法**
新增 `mcp/scripts/sync-check.mjs`（只读）：
- 作业脚本按**文件名**比对（现场是 `scripts/` + `scripts/work/` 嵌套，仓库是扁平化，按相对路径比会出一百多条噪声）
- 每条差异标出**差异行比例**并降序 —— 比例小通常是脱敏改造，比例大要逐行核对是否逻辑分叉
- 检查文档引用的文件是否存在、README 的工具数与 `TOOLS.md` 清单是否一致
- 退出码只对"文档引用失效 / 清单不同步"报错。脚本差异不算错 —— 发布版与现场版本来就不逐字相同

**验证**
首次运行就抓到实际缺陷：`TOOLS.md` 列了 200 个工具、README 写 202（漏了 `GetTextElements` / `UpdateTextElements`），已补齐。
