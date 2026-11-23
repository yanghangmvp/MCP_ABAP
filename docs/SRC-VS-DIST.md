# src / dist 不一致清单

> 维护提醒：这份清单描述的是**本 fork 的既有事实**，不是待清理的债务。
> 每次新增只存在于 `dist` 的实现，都要在这里登记；否则下一个跑 `npm run build`
> 的人会把它们一起清掉，而且没有任何报错。

## 结论先说

**`dist/` 是唯一真相源，`src/` 是历史参考。**

原因有三条，都是实测过的：

1. **13 个模块只有 `dist` 有**（7 个 lib + 6 个 handler），`src` 里从来没有。
   它们是本地扩展，上游 `fr0ster/mcp-abap-adt` 也没有，无法从 GitHub 找回。
   （2026-11-23 回填后从 28 个降到 13 个，已回填清单见文末。）
2. **有源码的文件也被直接在 `dist` 上手改过**。`utils.js` 多了
   `withForcedLanguage`（DDIC 文本语言，实测 T100 才定下来的做法）、
   `clients.js` 多了 `annotateTimeout` / `annotateBareWriteFailure`（超时与裸写失败的诊断）、
   `adtObjectOps.js` 多了 4 个函数。这些改动从未回写 `src`。
3. `npm run build` 原来等于 `tsc && 覆盖 dist`，跑一次会**静默**丢掉
   9 个工具（`AddMessage` `UpdateMessage` `CallIcfService` `CreateTableIndex`
   `UpdateTableIndex` `DeleteTableIndex` `GetTableIndexes`
   `GetTableTechnicalSettings` `SetTableTechnicalSettings`），
   工具数从 212 掉到 203，`tools/list` 里看不出来。
   回填完成后这条已大幅收窄：**现在重建只会少 1 个工具 `SetTableTechnicalSettings`**，
   另有 5 个 compact handler 只在 `dist`（默认配置下本就不进 `tools/list`）。

## 现在怎么办

```bash
npm run build                 # 安全：编译到 .build-out，只补 dist 没有的文件
npm run build:check           # 同上，但保留 .build-out 供比对
node scripts/build-safe.mjs --only=lib/utils.js   # 确认某文件该用 src 版时才覆盖
npm run build:force           # 全量覆盖，危险，等同旧行为
```

`build-safe` 的判定规则：

| 情况 | 处理 |
|---|---|
| 只在编译产物里 | 复制进 `dist`（新增）|
| 两边内容相同 | 跳过 |
| 两边内容不同 | **保留 dist**，列进「冲突」清单，不覆盖 |
| 只在 `dist` 里 | 原样保留，列进「dist 独有」清单 |

上一次运行结果（2026-11-23）：内容相同 650、冲突 262、dist 独有 26（13 个模块 × js+d.ts）。

## dist 独有的 13 个模块

### lib（7）

| 模块 | 用途 |
|---|---|
| `atcCheckVariant` | ATC 检查变体的读写 |
| `checkMessages` | 语法检查消息归一化 |
| `dataPreviewParser` | Data Preview 返回的 XML 解析 |
| `functionModuleCreate` | 函数模块创建（PI 场景） |
| `sapErrorPage` | SAP 错误页（401 登录页）识别 |
| `serverVersion` | 构建标识，写进每条失败信息 |
| `transportConflict` | 传输请求冲突的识别 |

### handlers（6）

- `handlers/table/high/handleSetTableTechnicalSettings` —— 表技术设置，唯一还会从 `tools/list` 消失的工具
- `handlers/compact/high/handleHandlerAtc`
- `handlers/compact/high/handleHandlerInactiveObjects`
- `handlers/compact/high/handleHandlerQuery`
- `handlers/compact/high/handleHandlerRuntime`
- `handlers/compact/high/handleHandlerSearch`

### 已回填（2026-11-23，从上面的清单移出）

`lib`：`icfCall` `messageClassXml` `sessionLanguage` `tableIndexOps` `tableIndexXml` `tableSettingsXml`
`handlers`：`handleCallIcfService` `handleAddMessage` `handleUpdateMessage` `editMessageCore`
`handleGetTableIndexes` `handleGetTableTechnicalSettings` `handleCreateTableIndex`
`handleUpdateTableIndex` `handleDeleteTableIndex`

回填后同步补上了 `src` 注册层的缺失项（`ReadOnlyHandlersGroup` 的 `GetTableIndexes` /
`GetTableTechnicalSettings`，`HighLevelHandlersGroup` 的 `Create/Update/DeleteTableIndex`）。
注册层原来是漏的：这些工具在 `dist` 里注册着，`src` 里一个 import 都没有，
所以干净重建会掉工具。**以后回填任何 handler，必须同时检查注册层。**

## 改代码的正确姿势

**改已有逻辑**：先读 `dist` 里的实际实现，在 `dist` 改完立即用真实系统验证，
再同步一份等价改动到 `src`（保持两边语义一致，便于将来回填）。

**加新工具**：写在 `src`，用 `build-safe` 编译进 `dist`；如果是整体覆盖式改动，
确认工具数没有减少：

```bash
node scripts/build-safe.mjs --only=<改动的文件>
node /tmp/listtools.mjs "$PWD" "$ENV" /tmp/after.txt   # 或任意 tools/list 客户端
```

**绝对不要**：`rm -rf dist && npx tsc`。那会丢掉上面 13 个模块和所有手改。

## 回填的进展

2026-11-23 已完成 6 轮回填（`f076ba8` → `a88fbfe`）：表索引三件套、表技术设置、
消息维护三件套、ICF 调用及各自依赖的 lib 模块。原来 28 个 dist-only 模块降到 13 个，
`tools/list` 的重建风险从 9 个工具收窄到 1 个（`SetTableTechnicalSettings`）。

剩余 13 个模块按新项目复用价值排序：

1. `handleSetTableTechnicalSettings` + `tableSettingsXml` 的写侧 —— 唯一还会掉工具的一项
2. `handlers/compact/high/handleHandler*` 5 个 —— 平时不进 `tools/list`，优先级低
3. `atcCheckVariant` / `checkMessages` / `dataPreviewParser` / `sapErrorPage` /
   `serverVersion` / `transportConflict` / `functionModuleCreate` —— 全是无状态的工具函数，
   反编译风险最低，但收益也最低

回填方法（已验证 6 次，照做即可）：

1. 读 `dist` 里的 `.js`，还原成 TypeScript，放进 `src` 的对等路径
2. 同时确认注册层（`src/lib/handlers/groups/*.ts`）里有没有它 —— **这一步最容易漏**
3. `npx tsc --noEmit` 过类型
4. `node scripts/build-safe.mjs --keep`，确认「仅 dist」清单少了这个模块
5. 用 `.build-out` 与 `dist` 各注册一次，比工具名集合，差集必须为空
6. 提交，并在本文件里把该模块从「dist 独有」移到「已回填」
