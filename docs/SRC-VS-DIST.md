# src / dist 不一致清单

> 维护提醒：这份清单描述的是**本 fork 的既有事实**，不是待清理的债务。
> 每次新增只存在于 `dist` 的实现，都要在这里登记；否则下一个跑 `npm run build`
> 的人会把它们一起清掉，而且没有任何报错。

## 结论先说

**`dist/` 是唯一真相源，`src/` 是历史参考。**

原因有三条，都是实测过的：

1. **28 个模块只有 `dist` 有**（13 个 lib + 15 个 handler），`src` 里从来没有。
   它们是本地扩展，上游 `fr0ster/mcp-abap-adt` 也没有，无法从 GitHub 找回。
2. **有源码的文件也被直接在 `dist` 上手改过**。`utils.js` 多了
   `withForcedLanguage`（DDIC 文本语言，实测 T100 才定下来的做法）、
   `clients.js` 多了 `annotateTimeout` / `annotateBareWriteFailure`（超时与裸写失败的诊断）、
   `adtObjectOps.js` 多了 4 个函数。这些改动从未回写 `src`。
3. `npm run build` 原来等于 `tsc && 覆盖 dist`，跑一次会**静默**丢掉
   9 个工具（`AddMessage` `UpdateMessage` `CallIcfService` `CreateTableIndex`
   `UpdateTableIndex` `DeleteTableIndex` `GetTableIndexes`
   `GetTableTechnicalSettings` `SetTableTechnicalSettings`），
   工具数从 212 掉到 203，`tools/list` 里看不出来。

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

上一次运行结果：内容相同 1493、冲突 271、dist 独有 56（28 个模块 × js+d.ts）。

## dist 独有的 28 个模块

### lib（13）

| 模块 | 用途 |
|---|---|
| `atcCheckVariant` | ATC 检查变体的读写 |
| `checkMessages` | 语法检查消息归一化 |
| `dataPreviewParser` | Data Preview 返回的 XML 解析 |
| `functionModuleCreate` | 函数模块创建（PI 场景） |
| `icfCall` | ICF 服务调用/维护 |
| `messageClassXml` | 消息类 XML 构造 |
| `sapErrorPage` | SAP 错误页（401 登录页）识别 |
| `serverVersion` | 构建标识，写进每条失败信息 |
| `sessionLanguage` | 会话语言处理 |
| `tableIndexOps` | 表索引创建/更新/删除的请求编排 |
| `tableIndexXml` | 索引节点与索引 JSON 源解析 |
| `tableSettingsXml` | 表技术设置的 XML 构造与解析 |
| `transportConflict` | 传输请求冲突的识别 |

### handlers（15）

9 个工具 handler：

- `handlers/table/readonly/handleGetTableIndexes`
- `handlers/table/readonly/handleGetTableTechnicalSettings`
- `handlers/table/high/handleCreateTableIndex`
- `handlers/table/high/handleUpdateTableIndex`
- `handlers/table/high/handleDeleteTableIndex`
- `handlers/table/high/handleSetTableTechnicalSettings`
- `handlers/messageclass/high/handleAddMessage`
- `handlers/messageclass/high/handleUpdateMessage`
- `handlers/system/high/handleCallIcfService`

配套核心与 compact 组：

- `handlers/messageclass/high/editMessageCore`（读出整类消息、改一条、写回，避免覆盖）
- `handlers/compact/high/handleHandlerAtc`
- `handlers/compact/high/handleHandlerInactiveObjects`
- `handlers/compact/high/handleHandlerQuery`
- `handlers/compact/high/handleHandlerRuntime`
- `handlers/compact/high/handleHandlerSearch`

## 改代码的正确姿势

**改已有逻辑**：先读 `dist` 里的实际实现，在 `dist` 改完立即用真实系统验证，
再同步一份等价改动到 `src`（保持两边语义一致，便于将来回填）。

**加新工具**：写在 `src`，用 `build-safe` 编译进 `dist`；如果是整体覆盖式改动，
确认工具数没有减少：

```bash
node scripts/build-safe.mjs --only=<改动的文件>
node /tmp/listtools.mjs "$PWD" "$ENV" /tmp/after.txt   # 或任意 tools/list 客户端
```

**绝对不要**：`rm -rf dist && npx tsc`。那会丢掉上面 28 个模块和所有手改。

## 回填的进展

`src` 目前缺 2433 行 JS 对应的 TypeScript（9 个 handler 1260 行 + `editMessageCore` 430 行
+ 4 个 lib 743 行）。逐个反编译没有测试覆盖，语义漂移风险高于收益，
所以先用 `build-safe` 把「构建丢功能」这个真实风险关掉。

回填优先级（按新项目复用价值）：

1. `handleGetTableIndexes` + `tableIndexXml` —— 验证索引是否真建上了，新项目必用
2. `handleGetTableTechnicalSettings` + `tableSettingsXml` —— 只读，风险低
3. `handleAddMessage` / `handleUpdateMessage` + `editMessageCore` —— 消息维护
4. `handleCallIcfService` + `icfCall` —— 仅接口场景
5. 表索引与表技术设置的写侧（`tableIndexOps`）—— 有写风险，最后做
