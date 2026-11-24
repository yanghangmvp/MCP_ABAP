# 本地改动与构建约束

> 这份文档记录**本地私有改动**，以及一个必须先知道的构建陷阱。
> 上游 npm 包（`@mcp-abap-adt/core@7.0.3`）不含以下任何内容。

---

## ⚠️ 头号约束：`src/` 落后于 `dist/`，不可直接重编译

**这是本仓库最危险的陷阱。`src/` 是上游 main 分支的较早快照，`dist/` 是经过大量实战修复的构建产物，两者不同步。**

用 `tsc -p tsconfig.json` 重新编译会把 `dist/` 覆盖成 `src/` 的落后状态，**静默丢失功能，且不报任何错**。

2026-11-23 实测（`tools/list` 逐条对比）：

| 项目 | `src/` | `dist/` | 重编译后丢失 |
|---|---|---|---|
| 工具总数（`readonly,high`） | — | 210 | **9 个** |
| `HighLevelHandlersGroup` 注册 | 146 | 152 | 7 个 |
| `CompactHandlersGroup` 注册 | 22 | 28 | 6 个 |
| `ReadOnlyHandlersGroup` 注册 | 29 | 31 | 2 个 |
| `adtObjectOps.js` 导出函数 | — | — | 4 个 |

丢失的具体工具：

```
AddMessage            UpdateMessage          CallIcfService
CreateTableIndex      UpdateTableIndex       DeleteTableIndex
GetTableIndexes       GetTableTechnicalSettings
SetTableTechnicalSettings
```

对应的 handler 源码（如 `src/handlers/table/high/handleCreateTableIndex.ts`）**在 `src/` 和 git 历史里都不存在**，只存在于 `dist/*.js`。

`adtObjectOps.js` 另缺这 4 个函数，其中 `lockAdt` / `runLocked` 的**会话语言处理**（DDIC 文本按会话语言写入，实测 T100 表验证）也只存在于 `dist/`：

```
activateWrittenObject   writtenActivationFields
checkSourceOrThrow      checkObjectAndReport
```

### 因此，改动的正确姿势

已固化成脚本，不要手搓：

```bash
npm run build                                 # 编译到 .build-out，只补 dist 缺的文件
node scripts/build-safe.mjs --only=lib/x.js   # 确认某文件要用 src 版时才覆盖
npm run build:force                           # 全量覆盖（危险，等同旧行为）
```

手工步骤等价于：

1. 改 `src/`（保持源码语义可读）。
2. 编译到临时目录，**不要覆盖 `dist/`**：
   ```bash
   node_modules/.bin/tsc -p tsconfig.json --outDir /tmp/tsc-out
   ```
3. 只把**本次动到的文件**从 `/tmp/tsc-out` 复制进 `dist/`。
4. 若是新增工具，手工同步 `dist/lib/handlers/groups/*.js` 的注册（`require` + `toolDefinition` 两项）。
5. 用工具清单回归，确认**数量只增不减**：
   ```bash
   node verify.mjs --env-path=<env>     # 应与改动前一致或 +N
   ```

### 构建保护（已做，2026-11-23）

`npm run build` 之前引用 `scripts/prune-dist.mjs`（该文件不存在），且等于
`tsc && 覆盖 dist`，跑一次会静默丢 9 个工具、工具数 212 → 203。
现在 `build` 指向 `scripts/build-safe.mjs`：编译到 `.build-out/` 后逐文件比对，
只补 `dist` 没有的文件，内容不同的一律保留 `dist` 并列入冲突报告。

完整清单（28 个 dist 独有模块 + 271 个冲突文件）见 **`docs/SRC-VS-DIST.md`**。

### 根治方向（未做）

那 28 个模块是本地扩展，上游 `fr0ster/mcp-abap-adt` 并没有，所以无法从 GitHub 找回，
只能逐个反编译（约 2433 行 JS）。回填优先级与理由见 `docs/SRC-VS-DIST.md` 末节。


---

## 本地扩展一：文本元素（2026-11-23）

上游 `@mcp-abap-adt/adt-clients` 没有 textelements 资源，此工具直接驱动 ADT 端点。

| 文件 | 作用 |
|---|---|
| `src/lib/textElements.ts` | 收发与序列化逻辑 |
| `src/handlers/textelement/readonly/handleGetTextElements.ts` | `GetTextElements` |
| `src/handlers/textelement/high/handleUpdateTextElements.ts` | `UpdateTextElements` |

### 协议要点（全部实测）

- **文本元素是独立可激活对象（`PROG/PX`）**。PUT 只写 inactive 版本；激活父程序 `PROG/P` **不会**连带激活它（SAP 回 `activationExecuted="false"` 且无消息，静默无效）。必须单独激活，`adtcore:uri` 用 textelements 自身的 URL。
- **激活不接受 `corrNr`**（400）。而 LOCK 和 PUT 在对象属于可传输包时**都必须带**。
- **PUT 是条件请求**：已存在资源用 `If-Match: <etag>`，不存在（GET→404）用 `If-None-Match: *`。
- 两个子资源媒体类型不同：
  `application/vnd.sap.adt.textelements.symbols.v1` / `...selections.v1`。
- 序列化格式：
  - symbols：`@MaxLength:<n>\nKEY=TEXT\n`，块间空行；`n` ≈ 字符数（中文按 2）+ 10
  - selections：`KEY` 左对齐 8 位 + `=` + 文本
- **语言**：文本元素按登录语言存储，语言来自 LOCK 打开的会话。`UpdateTextElements` 的 `language` 参数即传此处。
- **成功判定**：HTTP 200 不算成功。唯一依据是激活后回读 **active 版本非空**（实现里 `verified` 字段）。

### 实测记录（DEV 100，2026-11-23）

| 用例 | 结果 |
|---|---|
| `GetTextElements ZFID001A` | 163 symbols + 6 selections，中文与 key 全部正确 |
| `GetTextElements ZFI222` | 2 symbols + 10 selections |
| `UpdateTextElements ZTEST_TE_DEMO`（$TMP）| 写入 2+2，`success/activated/verified` 全 true |
| 读回 active 版本 | 内容一致 |
| 测试对象 `ZTEST_TE_DEMO` | 已删除，TADIR 0 行 |

---

## 本地扩展二：写通道的 CSRF 预热（重要根因）

**现象**：MCP 的写工具（`UpdateProgram`、`CreateProgram`、`UpdateTable` 等）在本系统返回
`ADT 401`，body 是 SAP 的「登录失败」HTML 页。这是 `scripts/` 下 7 个"绕开 MCP 直连 ADT"脚本存在的原因。

**根因**：写操作是**连接上的第一个请求**时，连接里既没有 CSRF token 也没有会话 cookie。
SAP 对无 CSRF 的 POST 直接回 401 登录页，而 `AbstractAbapConnection` 的"陈旧 token 重试"逻辑要求
`getCsrfToken() !== null` 才触发 —— 首次写入因此得到裸 401，重试路径根本进不去。

**修复**：写之前先发一个 `x-csrf-token: Fetch` 的 GET（且必须在 stateful 模式下，因为它返回的
cookie 是 LOCK handle 的绑定依据）。`writeTextElements` 已内建此步。

**实测证明这是通用根因，不是文本元素专属**（同一进程内依次调用）：

| 步骤 | 结果 |
|---|---|
| ① `UpdateProgram`（连接冷） | **401** |
| ② `UpdateTextElements`（内部预热） | 成功 |
| ③ `UpdateProgram`（连接已热） | **成功**，`steps_completed: lock→check→update→unlock→activate` |

**待办**：把这个预热下沉到 connection 或公共写入口，则下列脚本可从根上退役：
`activate_obj.js`、`activate_multi.js`、`create_table_direct.js`、`create_structure_direct.js`、
`create_fugr_fm_direct.js`、`push_clas_source_adt.js`、`push_tb_table_ddl.js`、`push_ttyp.js`。

---

## 环境备忘

- 本机 `node_modules` 曾因 `npm install` 被中断而损坏（`zod`/`sdk`/`fast-xml-parser`/`adt-clients` 等
  7 个包缺 `package.json`，另 3 个被静默升级）。恢复方式是解压
  `portable/mcp-abap-adt-portable-local-*.zip` 里的 `node_modules`（该包按实测版本精确安装）。
- 编译需要 `typescript` 与 `@types/node`，两者在 `devDependencies` 里声明但本地未安装；
  用 `npm pack` + 解压到 `node_modules/` 的方式补齐，避免 `npm install` 重新解析整棵树。
