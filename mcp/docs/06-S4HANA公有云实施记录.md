# 06 · S/4HANA Cloud 公有云实施记录（2026-10 ~ 2026-11）

> 一份**真实公有云实施**的阶段总结：做了什么、卡在哪、怎么解的、留下什么工具。
> 与 01~05 的区别：那五篇是 On-Premise + Basic Auth 的通用套件；本篇是 **ABAP Cloud（S/4HANA Cloud Public Edition）+ SAML/IAS 认证**这条完全不同的路径。
> 脱敏口径：租户用 `my000000`（开发）/ `my000001`（配置测试），技术用户 `CB99800000xx`，传输号 `XFCK9xxxxx`；对象名保留（它们是这套方案的产物，换个项目改前缀即可）。

---

## 0. 一句话结论

公有云上做 ABAP 实施，**难点不在写 ABAP，在通道和语言版本**：

- **通道**：ADT 不走 Basic/OAuth，只能 `浏览器 SSO(SAML→IAS) → reentrance ticket → 会话 Cookie`，且必须 HTTP/2 + `stateful` 头，否则锁句柄活不过一次请求（表现为 423/403 满天飞，全是假象）。
- **语言版本**：ABAP Cloud 禁经典 BAPI、禁 `WRITE`、禁一批经典语法。**BAPI 这条路在公有云上根本走不通**，必须换 OData / EML。
- **两者的代价**：前 3 天的时间几乎全花在通道上，写出代码反而快。所以这套东西必须沉淀成脚本，不要再手搓。

---

## 1. 环境与链路

### 1.1 一个系统，两个 client

| Client | 角色 | 能否改代码 | 会话文件 |
|---|---|---|---|
| `080` | 开发 client（ABAP Environment） | ✅ 唯一可写 | `mcp/src/env/s4cloud/.s4cloud-session` |
| `100` | 配置测试 client | ❌ 403 `ExceptionResourceNoAccess` | `mcp/src/env/s4cloud/.s4cloud-session-100` |

三条已验证事实：

1. **两个 client 的 ABAP 代码是同一份**：080 推上去的类，100 立刻读出同 md5 内容，不需要传输/同步。
2. **100 报 403 与权限配置无关**，是测试 client 本身禁止改代码。别去申请 `S_DEVELOP`。
3. **分工固定**：080 改代码 + 激活；100 跑业务、验数据、真实过账（配置与自建表数据只在 100 有）。

### 1.2 认证链路（零租户配置）

```
浏览器  https://<tenant>/sap/bc/adt/core/http/reentranceticket?redirect-url=http://localhost:<port>/adt/redirect
          ↓ 返回 SAML 2.0 AuthnRequest 表单，浏览器 POST 到 IAS 租户
IAS     https://<ias>.accounts.sapcloud.cn/saml2/idp/sso/<ias>     用户登录
          ↓ SAMLResponse 回 ABAP 的 ACS
ABAP     重定向回 redirect-url?reentrance-ticket=<票据>              ← 一次性、短时效
          ↓
换会话   GET https://<tenant>-api.<...>/sap/bc/adt/...?sap-client=080
         Header: MYSAPSSO2: <票据>  +  x-sap-security-session: Create
          → set-cookie: sap-usercontext=...; SAP_SESSIONID_<SID>_<client>=...
```

两个必须踩准的点（来自 SAP 官方 `open-ux-tools` 注释 *"Reentrance tickets work with API hostnames"*）：

1. 票据放 **`MYSAPSSO2` 请求头** —— 不是 `X-Reentrance-Ticket`，不是 URL 参数；
2. 必须打 **`-api` 域名** —— UI 域名不认。

**不需要**：OAuth client、通信安排、Communication System、`SAP_COM_0043`。SAP 官方表述 *"no further back-end preparation is necessary"*。

### 1.3 会话过期必须自己续（不许叫人登录）

早期每次过期都让人开浏览器点登录，被明确否掉。现在一条命令：

```bash
mcp/scripts/s4cloud/s4-session.sh          # client 080，先检查、无效才续期
mcp/scripts/s4cloud/s4-session.sh 100      # client 100
mcp/scripts/s4cloud/s4-session.sh 080 --force
```

退出码 0 = 会话可用；1 = 续期失败（详情 `/tmp/s4-session-refresh.log`）。实测有登录态时 **2.8 秒**跑完。

实现要点（Playwright 持久化 profile）：

| 踩点 | 症状 | 解法 |
|---|---|---|
| 沙箱注入 `HTTP_PROXY` | 页面停在 SAML 表单不动、URL 不变、无任何报错 | Chrome 加 `--no-proxy-server` |
| `redirect-url` 用 `127.0.0.1` 或怪端口 | SAP 直接 **HTTP 400**，连表单都不给 | 必须 `http://localhost:<port>/adt/redirect` |
| SAML 表单靠 `<body onload>` 提交 | headless 下有时不执行 | 补一次 `page.evaluate(() => document.forms[0].submit())` |
| 回跳地址需要真监听 | 要常驻端口，麻烦 | `page.route('**/adt/redirect*')` 在浏览器内截住，`fulfill` 空页即可 |

判据：`discovery` 返回 `application/atomsvc+xml` 且 Cookie 里有 `SAP_SESSIONID`。
**`nodestructure` 返回 405/403 不代表会话坏**，别拿它当判据。

### 1.4 配置目录：公有云与 OP 必须分开放

一次现场踩到的教训：OP 的 `dev.env`、公有云的 `ias.env` / `s4cloud.env` / 会话文件 / 浏览器登录态全堆在
`env/` 一个目录里。公有云那部分**每次续期都会重写**，清理时很容易连 OP 的 `dev.env` 一起删掉；
反过来，给 OP 换环境时也容易把公有云会话覆盖掉。所以从这一版起按用途分目录：

```text
<WORK_ROOT>/env/
├── onprem/                  # OP：Basic Auth，账号密码 + 集团，长期不变
│   ├── dev.env
│   ├── qas.env
│   └── gsdev.env
└── s4cloud/                 # 公有云：会话 + 登录态，会过期、会被重写
    ├── s4cloud.env          # 租户域名 / 通信用户 / OAuth client
    ├── ias.env              # IAS_USER / IAS_PASSWORD（权限 600）
    ├── .s4cloud-session     # 080 会话，脚本生成
    ├── .s4cloud-session-100 # 100 会话
    ├── .ias-profile/        # 080 的 IAS 登录态（Playwright profile）
    └── .ias-profile-100/    # 100 的
```

约定：

| 项 | 规则 |
|---|---|
| 公有云脚本默认路径 | `${S4_ENV_DIR:-<S4_ROOT>/env/s4cloud}`；`s4-session.sh`、`s4cloud-sso-auto.js`、`push_class.py` 一致 |
| OP 脚本默认路径 | `SAP_ENV_FILE`（默认 `<MCP_ROOT>/env/onprem/dev.env`，本仓库安装包内为 `mcp/src/env/`） |
| 入库 | `env/` 整个目录不入库，只放 `.example`；OP 与公有云的模板也分开放 |
| 不该做的事 | 不要把公有云会话文件放进 OP 配置目录，也不要让两套共用同一个 `*.env` |

判断归属很简单：**会过期、会被脚本自动重写的是公有云；填一次管半年的是 OP。**

---

## 2. 交付台账

本次公有云实施分两条线，都是**可复用的平台级组件**，不是一次性报表。

### 2.1 通用批导平台（包 `ZZSTDIMP`）

前端 UI5（`zzimpmain`）+ 后端 RAP 服务 `ZUI_IMP_LOG_O4`：上传 Excel → 解析 → 分组 → 逐单提交 → 按行回写日志。

平台类只做三件事，**业务字段映射放在 API 封装类里，不放平台类**：

```
解析 JSON → 按 zz_group_key 归组 → 每组调一次 ZZCL_STDAPI_xxx → 结果按 LINE 回写日志
```

关键设计结论（换项目照样成立）：

1. **分组键由使用者按模板配置**，不能写死业务字段。模式三选：`FIELD`（按字段分组，支持复合键）/ `ROW`（一行一单）/ `ALL`（整批一次）。
2. **前端注入 `ZZ_GROUP_KEY`，后端只做 `SORT BY` + `LOOP AT GROUP`**。这是「通用平台」与「某模板专用逻辑」的分界线。
3. **分组兜底绝不允许退化成"整表一组"**，否则全部行被塞进同一张凭证。兜底顺序：业务主键 → 行号。
4. **一张凭证 = 一次 `inbound` 调用**，不分批切开；失败只写日志不抛异常，同一张凭证所有行写同样结果。
5. **切批单位必须是"凭证"，不是"行数"**。105 行生成 1 张凭证时，按 100 行切会生成 2 张错凭证。

### 2.2 标准化 API 封装类库（包 `ZZSTDAPI`）

统一命名 `ZZCL_STDAPI_<模块><编号>`，公开方法只有一个 `inbound( i_req ) → o_resp`，内部封装 OData / EML 细节。上层平台类因此与具体接口解耦。

接口目录登记 31 个（MM 14 / PP 4 / SD 8 / FI 5），本期落地：

| 接口 | 类 | 数据来源 |
|---|---|---|
| 物料凭证创建 | `ZZCL_STDAPI_MM001` | OData `API_MATERIAL_DOCUMENT_SRV` 深插入 |
| 物料主数据创建 | `ZZCL_STDAPI_MM007` | OData `API_PRODUCT_SRV` 深插入（5 个嵌套节点） |
| 供应商主数据建/改 | `ZZCL_STDAPI_MM008` | `API_BUSINESS_PARTNER` 的 `A_BusinessPartner` 深插入 + 逐节点 PATCH |
| 销售单据建/改/删 | `ZZCL_STDAPI_SD001` | 5 种单据（OR/CBRE/CBFD/DMR/CMR），EML + OData 双路径 |
| 销售发票创建/冲销 | `ZZCL_STDAPI_SD005` | OData `API_BILLING_DOCUMENT_SRV` + `Cancel` |
| MM/SD/PP/FI 查询类 ×9 | `MMI010-014`、`SD006/008`、`PPI004`、`FII003-005` | CDS 视图 + `$expand`（BOM 走 OData） |

配套 DDIC 约定：每个接口 4 个结构 + 2 个表类型（`ZZS_<IF>_REQ/IN/OUT/RESP` + `ZZT_<IF>_OUT`），
`REQ` = include `zzs_rest_in` + `req:zzs_rest_timestamp`；`RESP` = include `zzs_rest_out` + `count` + `data` 表。

**类库收敛的实例价值**：`SD001` 重构前 897 行、9 个全公开方法、三段 POST 各 100 行重复、4 个逻辑 bug（`EXIT` 截断价格更新、EML key 漏 `%key-` 前缀、`FOR ALL ENTRIES` 未判空、`CATCH ... RETURN` 吞异常）；重构后单一入口 + 15 个私有方法，`inbound` 是唯一 public。

---

## 3. ADT 写入通道：从「改不了」到「一条命令」

### 3.1 排错顺序（别一上来怀疑权限）

| 现象 | 真因 | 处置 |
|---|---|---|
| `423` + `invalid lock handle`，handle 是空串 | **会话漂移**：没带 stateful 头 / Cookie 未跟随 `Set-Cookie` | 不是权限问题 |
| `403` / `RS_ACCESS_PERMISSION` / `S_DEVELOP` | 八成是**假的**：URL 拼错（`MODIFY?s...`、`&` 与 `?` 混用把参数塞进路径） | 打印实际 URL 逐字核对 |
| `406` 但对象已被锁上 | LOCK 的 `Accept` 缺 datatype | `application/vnd.sap.as+xml;charset=utf-8;dataname=com.sap.adt.lock.result` |
| `EU510 使用者 X 当前编辑 Y` | 自己上次失败泄漏的锁，或持锁直接激活 | 先 `_action=UNLOCK` 再 activate |
| `activationExecuted="false"` | 源码与激活版一致，SAP 跳过激活 | **不算失败**，只认 body 里 `type="E"` 的消息 |
| `MODIFICATION_SUPPORT=NoModification` | ADT 对该对象的声明，与权限无关 | stateful 会话下 PUT 照样 200 |
| `409`：`LIMU METH X 已在用户 Y 的请求 Z 中锁定` | 方法级对象已记在另一请求 | 写同一请求号（`--corr`） |

### 3.2 三个不许动的点

1. **每请求都带 `X-sap-adt-sessiontype: stateful`** —— 这是本次第一号坑。不带则锁句柄下一个请求失效，PUT 一律 423，还会伪装成授权错误。
2. **Cookie 必须随响应演进**（cookiejar 自动接管）。每次用文件里的旧 `SAP_SESSIONID` 覆盖 = 每请求新会话。
3. **`lockHandle` 同时放 header 与 query**：`x-sap-adt-lock-handle: <h>` + `?lockHandle=<h>`；句柄在 LOCK **响应体** `<LOCK_HANDLE>` 里，不在头里。

写流程固定：`LOCK → PUT → UNLOCK → ACTIVATE`，顺序不可颠倒（持锁激活报 EU510）。

### 3.3 一次误判的教训

第一轮把 `MODIFICATION_SUPPORT=NoModification` + 423 判成「用户缺 `S_DEVELOP`」，据此走了「申请权限 / 手工粘贴源码」的弯路。
实际根因是 **HTTP/1.1 每请求新连接导致 ABAP 上下文丢失**——换 HTTP/2 单连接 + stateful 头，同一账号立刻可写。
**判据总结：报 423 先看头，报 403 先看 URL，报 406 先看 Accept，401 `Anmeldung fehlgeschlagen` 才是会话过期。**

---

## 4. ABAP Cloud 语言版本硬约束（最容易白干）

公有云上的类属 **ABAP for Cloud Development**，下列写法直接不可用，别写完再发现：

| 禁用项 | 报错 / 症状 | 替代 |
|---|---|---|
| 经典 BAPI（`BAPI_GOODSMVT_CREATE`、`BAPI2017_GM_*`、`BAPIRET2_T`） | `不允许使用 表 BAPI2017_GM_ITEM_CREATE` | OData 服务，或 EML `MODIFY ENTITIES OF i_xxx` |
| `WRITE ... TO` | `"WRITE" is not allowed in the current ABAP language version` | `\|{ p_value }\|` 字符串模板 |
| `TYPE p LENGTH 8 DECIMALS 2` 作**形参** | 保存期失败，**只回 `OO_SOURCE_BASED 011`，不给行号不给消息** | 先 `TYPES ty_qty TYPE p LENGTH 8 DECIMALS 2.` 再用 `TYPE ty_qty` |
| `AT NEW` / `AT END OF` | 警告 G3Q（废弃） | `LOOP AT ... GROUP BY ( key = <ls>-field )` + `LOOP AT GROUP` |
| `cl_abap_regex` / `cl_abap_matcher` | **语法检查 0 问题，激活才报** `Field "CL_ABAP_REGEX" is unknown` | 手写 `find( )` 解析 |
| 经典 `REPORT` | 云上没有报表容器 | `IF_OO_ADT_CLASSRUN` + `main( out )`（`out` 只在 `main` 里，抽方法要传 `TYPE REF TO if_oo_adt_classrun_out`） |
| 组件名以下划线开头 | ABAP 组件名非法 | 前后端统一 `ZZ_GROUP_KEY`（原 `__GROUP_KEY`） |

细节坑：

- `TYPES: BEGIN OF ...` 块内**每个组件都要逗号结尾**，最后一个也是；句号会让语句提前结束 → `The statement END is unexpected`。
- 方法内 `TYPES`/`DATA` 必须放在**可执行语句之前**，不能写在 `IF` 里。
- 保留字做字段名（如 `type`）只能用 `ASSIGN COMPONENT 'TYPE' OF STRUCTURE` 动态访问。
- `checkruns` 返回 0 条 ≠ 没语法错误，**真实错误看激活响应**（`activation.py CLOB <类名>` 打印全量消息）。

---

## 5. OData / EML 写法与坑

### 5.1 创建：深插入，且导航不能单建

- 供应商是 BP 角色（`FLVN01`/`FLVN00`），**`A_Supplier` 不能单独 POST 建号**，必须 `A_BusinessPartner` 深插入，再用导航 `to_Supplier → to_SupplierCompany / to_SupplierPurchasingOrg`。
- 返回判定：201 成功；`o_resp-sapnum` 取业务单号。

### 5.2 修改：PATCH 不支持嵌套

- 逐节点 PATCH；系统给号（`AddressID`/`OrdinalNumber`/`BankIdentification`）**先 GET 导航取第一个值**，再 PATCH。
- PATCH body **不能带 key 字段**，POST 补建**必须带** → 每个节点留一份带 key 的 `*_post` 副本。
- 空值 = 不改（部分更新），**不支持清空**。

### 5.3 存在性判断：不要用 404 兜底

**404 ≠ 节点不存在**：实体路径写错、服务未激活同样是 404，会误判成「没建过」然后 POST 也失败，真根因被吞。
正解两条，优先第一条：

1. **SQL 查本地 CDS 视图**（`i_supplier` / `i_suppliercompany` / `i_supplierpurchasingorg` / `i_businesspartner` / `i_businesspartnertaxnumber`），
   三态返回：在 / 不在 / 该实体无对应视图（无视图才退回一次 GET）。**必须带 `WITH PRIVILEGED ACCESS`**，否则后台用户 `No authorization`。
2. 先 `GET /{entity}({keys})`：200 → PATCH，404 → POST 补建。

### 5.4 EML 与 HTTP 的边界

- EML 的 key 必须带 **`%key-` 前缀**（`%key-SalesOrder`），漏了在 `MODIFY ENTITIES` 里直接报关键字找不到。
- EML 失败拿真实消息用 `get_bo_msg( is_reported = ... iv_component = 'SALESORDERITEM' )`，别写死 `"Delete item error"`。
- `COMMIT ENTITIES` **只在「数量 + 价格都改成功」后提交一次**，避免改一半。
- 借贷项（DMR/CMR）**没有可用的 BO 写接口**，改数量/改价/删行只能走 OData `PATCH`/`DELETE`，删整单必须带 **`If-Match: *`**，否则 428。
- 改价要按 `ConditionType='PPR0'` 反查 `PricingProcedureStep/Counter`（视图 `i_debitmemoreqitemprcgelmnt` / `i_creditmemoreqitemprcgelmnt`），再 PATCH 价格节点。

### 5.5 两个业务前提（写代码前先问）

- **启用 ARM 的系统，贷方凭证请求必须引用退货单**（抬头 + 行给 `ReferenceSDDocument`），否则报
  `已激活 ARM 的 CMR/SDF 必须是退货流程的一部分`。这条是配置决定，代码层面绕不过去。
- **价格下发策略**：给了 `conditionratevalue` 才下发 `PPR0` 价格节点，未给则交给 SAP 定价过程。原实现无条件发空值，会把标准定价冲掉。

### 5.6 JSON 序列化

- `/ui2/cl_json=>name_mappings` 是 **HASHED TABLE**：`gt_map = gt_mapping` 之后**不能 APPEND**，要用 `INSERT ... INTO TABLE`。
- 请求/返回各备一张映射表（`pretty_name='X'` 按每层独立推导，嵌套层不能加层级前缀）。

### 5.7 ABAP SQL 在严格语法下的四条限制

1. **`string` 入参不能进 SQL 表达式**：`WHERE ( @ls_in-xxx = '' OR field = @ls_in-xxx )` 报
   `Only elementary types for host variables are permitted in expressions`。
   → 每个可选条件建一张 **RANGE 表**（空表 = 不过滤）+ `AND field IN @r_xxx`。
2. **`SELECT INTO` 类型化表不认 `CURR/QUAN → string`**：`INTO CORRESPONDING FIELDS OF TABLE` 同样报类型不兼容。
   → `INTO TABLE @DATA(lt_raw)` 再 `LOOP + MOVE-CORRESPONDING`。
3. **`FOR ALL ENTRIES` 在严格语法下不稳**：`WHERE col = lt_key-col` 报 `"COL" is invalid here`。
   → `JOIN @lt_key AS k ON ...`，顺带解决列名歧义（主表要给别名 `h~`）。
4. `substring_from/to( off = <表达式> )` 不接受表达式 → 用 `str+off` / `str(len)` 偏移访问。

---

## 6. CDS 视图可用性：`LA(020)` 陷阱

**ABAP Cloud 里不是所有 `I_*` 视图都能进 ABAP SQL。** `@VDM.lifecycle.status: #DEPRECATED`（有 successor）与
`contract.type: #SAP_INTERNAL_API` 的视图会报 `LA(020) 不允许使用 CDS 实体 X`。

**最坑的地方：check 阶段查不出来，只有 activate 才报。** 批量生成 DDL 时必须在激活响应里逐条看。

实测对照（同一系统、同期）：

| 不可用（改 successor） | 可用 |
|---|---|
| `I_ProductPlant` → `I_ProductPlantBasic` | `I_Supplier*`、`I_Product`、`I_ProductDescription` |
| `I_ProductValuation` → `I_ProductValuationBasic` | `I_InternalOrder`、`I_FixedAsset` |
| `I_MaterialDocumentHeader/Item` → `_2` | `I_SalesOrder`、`I_SalesOrderItem` |
| `I_PurchaseOrder/Item` → `_API01` | `I_BillingDocument`、`I_BillingDocumentItem` |
| `I_PurchasingInfoRecord*` → `...API01` | — |
| `I_BillOfMaterialHeader/Item`（**无替代**） | — |

还有**元素级限制**：`I_BillOfMaterialAPITP` 实体本身能用，但 `Material`/`Plant`/`HeaderValidityStartDate`
等元素不行（`不允许使用 CDS 实体的元素 X`）→ 该接口改走 OData。

其它读法细节：CDS 源码走 `ddic/ddl/sources/<名>/source/main`（`ddic/views/<名>` 恒 403）；BDEF 在
`bo/behaviordefinitions/<n>/source/main`；RAP 行为实现方法在类的 **GetLocalTypes**（`lhc_*` 局部类），主 `source/main` 是空壳。

---

## 7. DDIC 与对象创建（ADT 资源细节）

建对象这条路公有云比 On-Premise 挑剔得多，逐条记：

| 动作 | 必须这么写 |
|---|---|
| 建结构 `POST ddic/structures` | Content-Type **`application/vnd.sap.adt.structures.v2+xml`**，根元素 **`{wbobj/blue}blueSource`**（用 `stru:structure` 报"系统期望 blueSource"）；**Accept 只能 `*/*`**（给 `application/xml` 会 406 + 一条误导性 DA300）；必须带 `corrNr` |
| 建表类型 | `application/vnd.sap.adt.tabletype.v1+xml`，`rowType` 除 `typeKind`/`typeName` 外**必须给 `builtInType`**；`primaryKey` 必须给 `components` + `alias` |
| 建类 `POST oo/classes` | `application/vnd.sap.adt.oo.classes.v4+xml`，Accept `*/*` |
| 建传输请求 | `text/plain; charset=utf-8`，Accept `application/vnd.sap.adt.transportorganizer.v1+xml`（**不是** `...organizertree`，后者 406）；描述含中文**必须带 charset**，否则描述全变 `#` |
| 语法检查 `checkruns` | `application/vnd.sap.adt.checkobjects+xml`（给 `application/xml` 会 415，且脚本**误报"问题 0 条"**） |
| 删 DDIC 对象 | 只能 `DELETE ddic/structures/<name>?lockHandle=..`；`POST deletion/delete` 返回 `isDeleted="false"` + 空 S 消息，**实际没删** |
| 改类描述 | 元数据 GET 的 Accept 只能 `*/*`；LOCK 的 `LOCK_HANDLE` 在**响应体** asx XML；PUT 会**把对象置 inactive**，必须重新激活；UNLOCK 必须 `_action=UNLOCK` + 头 `x-sap-adt-lock-handle`（用 `DELETE ?lockHandle=` 会 403） |

DDIC 源文件格式约束：

- **结构 `.ddl` 里不能写注释**：`//` 和 `"` 都导致 `PUT .../source/main` 返回 404 + `SBD_MESSAGES 007`，且**不指出哪一行**。
- `ZZS_MMI008_*` 这类名字可能**已被别的包占用**（DDIC 名全局唯一）→ 换前缀（本次退成 `ZZS_MM008_*`）。
- 字段一律挂数据元素；`MASTERLANG` 必须是 `1`（ZH）。

---

## 8. 性能与并发（已定论，别再试）

### 8.1 单张凭证成本是固定的

100 环境实测（串行，每张 1 行 311）：

| 凭证数 | 耗时 | 均摊 |
|---|---|---|
| 1 | 0.63 s | 0.63 |
| 5 | 2.29 s | 0.46 |
| 10 | 4.19 s | 0.42 |
| 20 | 8.35 s | 0.42 |

**完全线性，每张 ≈ 0.42 s；单次 action 固定开销 ≈ 0.2 s。**

### 8.2 「HTTP 会话复用」收益为零 —— 已整段回退

推测每张凭证都在重复做三件事（查通信安排、新建 client、取 CSRF），做了 `open_session` / `http_in_session` / `close_session`。A/B 实测：

| 版本 | 耗时 | 均摊 |
|---|---|---|
| 关闭复用 | 9.66 s / 8.08 s | 0.48 / 0.40 |
| 开启复用 | 9.19 s / 8.30 s | 0.46 / 0.41 |

差别在噪声级。**0.42 s 就是过账本身的成本**，不是 HTTP 准备。既然不劣化但也不收益，代码按"无收益不留"整段回退（保留备份）。

⇒ 提高吞吐只能并发；而并发撞物料/库位锁，**ABAP 侧串行是正确选择**。

### 8.3 并发做在前端

线程数由使用者在前台填（1~8，默认 1），按模板记 localStorage。实测 6 张单据：

| 线程 | 耗时 | 加速 |
|---|---|---|
| 1 | 3308 ms | 1.0× |
| 3 | 1515 ms | 2.2× |
| 6 | 957 ms | 3.5× |

**必须用 `$direct`，不能用 `$auto`** —— 这是本次最危险的一个坑：

> 用 `$auto` 时，同 tick 的请求被合进一个 `$batch`，`setParameter` 被后续调用覆盖。
> 服务端日志显示每轮 3 个 `$batch` 全部 200，界面报 "6/6 成功"，**实际只入库 2 张凭证**。

**验证并发不能看 Promise resolve，也不能看 HTTP 200，要看业务主键是否真的按预期数量生成**（凭证号连号 + 行号顺序交错）。

强制串行的场景：`ALL` 整批提交、自建表（同表并发争表锁）。

---

## 9. 前端 UI5 侧结论

- `ProcessData` 是**同步** OData action，单次请求内拿不到中间进度 → 只能**分批串行**提交 + 自算进度。
- 进度条分母必须是**凭证数**（不是行数），否则分母和实际批次对不上。
- 分组配置按模板存 localStorage（`zzimpmain.groupBy.<模板ID>`），切模板自动恢复；首次使用按字段名启发式猜（强匹配 `DOC_NO|DOCUMENT|BELNR|VOUCHER|HEADER_ID|GROUP_ID`，猜不中退回 `ROW`）。
- **分组预览是配错的唯一早期信号**：本该 25 张却显示 620 张，就是分组键选错了。
- 前端字段名与后端同时生效，改字段名的上线顺序要对齐（本次后端做了 `ZZ_GROUP_KEY` 兼容兜底）。
- 控制器可以**脱离浏览器单测**：把 controller 转成 CommonJS 直接 `require`，对 `_groupRows`/`_packGroups` 跑边界用例（105 行单凭证、105+105+40、30×10、同凭证行不连续、单张 250 行、空分组列）。断言「每张凭证完整落在且仅落在一批 + 行数守恒」。

浏览器侧还有两个与代码无关的数据坑：

- 英文环境下 `EntryUnit=件` 报 `Unit 件 is not created in language EN` → 英文单据要用 `PC` 等英文单位代码。
- 本地预览时浏览器**不能跨域带 SAP 会话 Cookie** → 用 `s4-preview.js` 把静态资源与 `/sap` 转发放同一端口，前端只走同源相对路径 `/sap/opu/...`。

---

## 10. 本期新增脚本清单

分两类：**通道类**（管线，跨项目复用）与**作业类**（生成/推送/文档，按需改）。

### 10.1 通道类

| 脚本 | 作用 | 入仓位置 |
|---|---|---|
| `s4-session.sh` | 会话检查 + 自动续期，退出码即状态 | `mcp/scripts/s4cloud/` |
| `s4cloud-sso-auto.js` | Playwright 持久化 profile 免人工登录，截获 reentrance ticket 换会话 | `mcp/scripts/s4cloud/` |
| `push_class.py` | 类/结构/表类型/数据元素：`LOCK → PUT → 检查 → 激活 → UNLOCK` 一条命令，支持 `--corr`、`--kind`、`--create` | `mcp/scripts/s4cloud/` |
| `push_ddic.py` | 批量建 DDIC 结构 / 表类型（blueSource + builtInType 细节已封装） | `mcp/scripts/s4cloud/` |
| `s4cloud-adt-proxy.js` / `s4-inject-proxy.js` | 会话注入代理（供 MCP 用，`@mcp-abap-adt/core` 只实现 basic/jwt）。**现已弃用**：直接读会话文件打 `-api` 域名更简单，也免了「刷新会话必须重启代理」 | 未入仓（保留说明） |
| `adt-push.js` / `adt-push-h2.js` / `adt-activate.js` / `adt-check.js` / `adt-diag.js` / `adt-h2-read.js` / `sso-browser.js` / `s4cloud-write-class.js` | 早期 HTTP/2 直连实验链：推源码、激活、语法检查、通道诊断、免密取票、带锁重试 | 未入仓（被 `push_class.py` 取代） |
| `s4-preview.js` | 本地预览：静态文件 + `/sap` 会话注入转发同端口 | 未入仓（前端侧工具） |

### 10.2 作业类（一次性脚本，方法可复用）

| 脚本 | 作用 |
|---|---|
| `adt_read.py` | 只读：`cls/stru/tt/dtel/search` 回读对象、CDS 源码 |
| `activate.py` | 打印激活**全量**消息（第一个参数是 `CLOB`，不是 `cls`，写错会静默什么都不做） |
| `ddls_get.py` / `view_fields.py` | 取 CDS 源码 / 字段清单，用于确认视图能否进 ABAP SQL |
| `specs_qry.py` → `gen_qry_ddic.py` → `push_plan.py` → `push_classes.py` | 查询类接口流水线：**字段唯一来源 → 校验字段是否真在视图里 + 生成 DDL → 批量推 DDIC → 批量推类** |
| `gen_sd_ddic.py` | SD 接口 DDIC DDL 生成 |
| `rename_cls.py` / `rename_desc.py` | 批量改类名 / 改类描述（含激活一条龙，绕开 ADT 元数据 PUT 的 inactive 陷阱） |
| `build_pages.py` / `pages_batch1*.py` / `pages_batch2.py` / `pages_batch3.py` | 按模板批量生成接口文档页（飞书多维表） |
| `merge_examples.py` / `format_examples.py` / `add_examples.py` | 报文示例排版：单行 JSON → 缩进多行 + 整行合并 + 行高自适应 |
| `testdata/gen_mm001_xlsx.py` | 按官方模板结构生成导入测试数据（4 行表头 + 资料行，日期必须写成文本否则被读成序列号） |

---

## 11. 遗留与未验证

| 项 | 状态 |
|---|---|
| 10 个查询类接口只过了语法与激活，**没实跑** | 080 无业务配置、100 不提供 ABAP 运行通道（ADT 只能读写代码） |
| `ZZCL_TMP_PROBE` 探测类 | 被会话锁住删不掉，会话过期后可删 |
| 请求号分散 | 早期对象落 `XFCK9xxxxx` 多个请求，需合并或单独释放 |
| 接口文档与代码状态不同步 | 交付文档里部分接口状态为空，但代码已存在 → **别拿文档目录当准** |
| 权限收口（评审遗留 P0） | 4 个 `#CHECK` 视图无 DCL、日志 BDEF 开放 CRUD、`ProcessData` 无 `AUTHORITY-CHECK`、自建表零二级索引 |

---

## 12. 换项目直接照做的顺序

1. **先验通道，再写代码**：`s4-session.sh` 拿到会话 → `discovery` 200 → 读一个已有类。通道不通，写什么都没意义。
2. **确认语言版本**：是 ABAP Cloud 还是标准 ABAP。是 Cloud 就先丢掉所有 BAPI 方案，直接 OData/EML。
3. **确认写代码用哪个 client**：080 写、100 测；100 报 403 不折腾。
4. **确认业务前提**：ARM 是否启用、定价过程、期间是否打开、库位/物料是否可用、单位语言。
5. **建对象顺序**：传输请求 → DDIC（结构 → 表类型 → 类）→ 类源码 → 激活 → 回读校验 md5。
6. **查询类先验视图**：`LA(020)` 只有激活才报，先小样本试，再批量。
7. **性能预期**：单张 0.4 s 级别是正常的，别再去优化 HTTP 层，把力气花在并发或减少单据数。
8. **验证看业务主键**，不看 HTTP 200、不看 Promise。
