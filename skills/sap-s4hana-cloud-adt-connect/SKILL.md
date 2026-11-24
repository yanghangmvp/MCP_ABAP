---
name: sap-s4hana-cloud-adt-connect
description: 把 ADT / ADT-MCP 接到 SAP S/4HANA Cloud Public Edition（公有云）的完整落地流程。含已实测跑通的认证链路——浏览器 SSO(SAML→IAS) → reentrance ticket → HTTP 安全会话，票据用 MYSAPSSO2 头打到 -api 域名，会话 Cookie 可复用；以及 UI 域名/-api 域名分工、用响应特征反推认证配置、Development Tenant(080) 与 Customizing Tenant(100) 的选择、@mcp-abap-adt/core 只实现 basic/jwt 因而要用本地注入代理接入。另含公有云写对象的坑：CreateClass 报 500 但对象已建、泄漏入队锁（EU510 / ExceptionResourceNoAccess）、用 deletion/check 读 lockUser、ADT 的 UNLOCK 对错句柄静默返回 200、exposition 没有 write 分组、云上没有经典 REPORT 只能用 IF_OO_ADT_CLASSRUN。当需要连 S/4HANA Cloud、Partner Demo/TDD 环境、判断某云租户能不能被 ADT 连、往云上建/改 ABAP 对象、或排查云环境 401/403/授权/对象被锁时加载。**推/改 ABAP 类源码（push_class.py 一条命令）、遇到 423 invalid lock handle、假 S_DEVELOP 授权错、EU510 已被编辑、406 拿不到 lock handle、activationExecuted=false 时，必读 §0.1。会话过期/401 Anmeldung fehlgeschlagen/拿不到 CSRF token/需要重新登录 SSO 时，必读 §0.0（一条命令自动续期，不许再让用户点浏览器）。**
agent_created: true
---

# S/4HANA Cloud Public Edition ↔ ADT / ADT-MCP 接入

适用：`~/ABAP-AI`（ADT MCP = `@mcp-abap-adt/core` v7.x）。
实例：`my000000.s4hana.sapcloud.cn`（中国区 Partner Demo TDD，SID `XFC`，client `080`）。

## 0. 结论先行（2026-09-30 实测跑通）

公有云租户接 ADT **零租户配置**：不需要 OAuth client、不需要通信安排、不需要 Communication System。
链路是 **浏览器 SSO → reentrance ticket → HTTP 安全会话 Cookie**。

```
浏览器  https://<tenant>/sap/bc/adt/core/http/reentranceticket?redirect-url=http://localhost:<port>/adt/redirect
          ↓ 返回 SAML 2.0 AuthnRequest 表单，浏览器 POST 到 IAS 租户
IAS      https://<ias>.accounts.sapcloud.cn/saml2/idp/sso/<ias>     用户登录
          ↓ SAMLResponse 回 ABAP 的 ACS
ABAP     重定向回 redirect-url?reentrance-ticket=<票据>              ← 一次性、短时效
          ↓
换会话   GET https://<tenant>-api.<...>/sap/bc/adt/...?sap-client=080
         Header: MYSAPSSO2: <票据>
                 x-sap-security-session: Create
          → set-cookie: sap-usercontext=sap-client=080; SAP_SESSIONID_<SID>_<client>=...
          ↓
后续     带会话 Cookie 即可反复调用（实测可复用）
```

**两个必须踩准的点**（来自 SAP 官方 `open-ux-tools` 的 `getReentranceTicketAuthInterceptor`，
其注释原文：*"Reentrance tickets work with API hostnames."*）：

1. 票据放进 **`MYSAPSSO2` 请求头** —— 不是 `X-Reentrance-Ticket`，不是 URL 参数
2. 必须打 **`-api` 域名** —— UI 域名不认

## 0.0 会话过期自己续，永远不要让用户去点浏览器（2026-11-13 定稿）

**用户已经明确要求：会话过期不许再找人登录。**

```bash
~/ABAP-AI/scripts/s4-session.sh          # client 080，先检查、无效才续期
~/ABAP-AI/scripts/s4-session.sh 100      # client 100
~/ABAP-AI/scripts/s4-session.sh 080 --force   # 强制换新会话
```

退出码 0 = 会话可用；1 = 续期失败（详情 `/tmp/s4-session-refresh.log`）。
拿到会话后照常 `push_class.py`，**不需要任何人工动作**。

### 实现：`mcp/scripts/s4cloud/s4cloud-sso-auto.js`（Playwright 持久化 profile）

> **配置分两个目录，别混放**：公有云的全部在 `mcp/portable/env/s4cloud/`（会话、登录态会过期被重写）；
> OP 的 Basic Auth 配置在 `mcp/portable/env/onprem/`（填一次管半年）。清理会话时误删 OP 配置是踩过的坑。

| 组件 | 位置 |
|---|---|
| 浏览器 profile（存 IAS 登录态） | `mcp/portable/env/s4cloud/.ias-profile`（100 用 `.ias-profile-100`） |
| IAS 账号密码 | `mcp/portable/env/s4cloud/ias.env` 的 `IAS_USER` / `IAS_PASSWORD`（权限 600） |
| 会话文件 | `mcp/portable/env/s4cloud/.s4cloud-session`（100 用 `.s4cloud-session-100`） |

流程：打开票据页 → 若 IAS 未登录则自动填表提交 → 截获 `reentrance-ticket` →
`MYSAPSSO2` 打 `-api` 域名建会话 → 写会话文件。实测有登录态时 **2.8 秒**跑完。

### 四个必须踩对的点（少一个就卡死）

1. **`--no-proxy-server`** —— 沙箱会注入 `HTTP_PROXY`，Chrome 继承后**挡住到 IAS 的
   POST**，表现为页面停在 SAML 表单不动、URL 不变、没有任何报错。必加。
2. **`redirect-url` 只能是 `http://localhost:<port>/adt/redirect`** ——
   用 `127.0.0.1` 或怪端口（如 `:9`）SAP 直接返回 **HTTP 400**，连表单都不给。
3. **SAML 表单不一定自动提交** —— 响应是 `<body onload="document.forms[0].submit()">`，
   headless 下 onload 里的 inline 脚本有时不执行。补一次
   `page.evaluate(() => document.forms[0].submit())`。
4. **不需要真的监听端口** —— 用 `page.route('**/adt/redirect*')` 在浏览器内截住回跳，
   取 URL 上的票据后 `fulfill` 一个空页即可。省掉常驻服务。

### 判定「续期成功」的标准

`discovery` 返回 `application/atomsvc+xml` 且 Cookie 里有 `SAP_SESSIONID`。
`nodestructure` 复测返回 405/403 **不代表会话不可用**，别拿它当判据。

### 凭据维护

`mcp/portable/env/s4cloud/ias.env` 里两行**必须顶格写、不能带 `#`**（模板注释形式会被读到空值，实测踩过）：

```
IAS_USER=xxx@xxx
IAS_PASSWORD=xxx
```

IAS 侧登录态彻底过期（长期没用）时，脚本会在有头模式下把窗口留给人工；
`--headless` 下退出码 2 表示需要人工。此时先确认 `ias.env` 已正确填写。

## 0.1 推 ABAP 类：只跑一条命令，别再手搓 curl（2026-11-12 定稿）

**先看这条，能省半天。**

```bash
python3 ~/.workbuddy/skills/sap-s4hana-cloud-adt-connect/scripts/push_class.py \
  --file ZZCL_IMP_PROCESS_MM001.abap \
  --class ZZCL_IMP_PROCESS_MM001 \
  --base https://my000000-api.s4hana.sapcloud.cn --client 080
```

脚本已封装 csrf → LOCK → PUT → 语法检查 → **UNLOCK** → ACTIVATE 全链路，并把下面所有坑写死。
**要改行为就改脚本，不要临时手写 curl / 手写 python 复现**——半天推不上去全是这么来的。

变体：`--dry-run`（只验锁与凭据，不写）、`--no-activate`、`--cookie-file <路径>`（切 client）、
`--user/--password`（走 basic，不用 Cookie）、`--corr <请求号>`（PUT 报 409 已在某请求中锁定时带）、
`--kind cls|stru|tabl|dtel|tt`（结构/表类型/数据元素走同一个脚本，DDIC 的 corrNr 是必填）。

脚本两份等价来源：技能目录内 `mcp/scripts/s4cloud/push_class.py`，或仓库 `mcp/scripts/s4cloud/push_class.py`
（仓库版多 `--kind` 与 `--dry-run`，DDIC 也走它）。会话不存在时先跑 `s4cloud/s4-session.sh`。

### 推不上去时按这个顺序查（别一上来怀疑权限）

| 现象 | 真因 | 处置 |
|---|---|---|
| `423` + `invalid lock handle` / handle 是空串 | **会话漂移**：没带 stateful 头，或 Cookie 没跟随 `Set-Cookie` | 见下「三个必踩对的点」，不是权限问题 |
| `403` / `RS_ACCESS_PERMISSION` / `S_DEVELOP` | 八成是**假的**。先看是不是 URL 拼错（`MODIFY?s...`、`&` 与 `?` 混用把参数塞进路径） | 打印实际请求 URL 逐字核对；真权限问题极少（本人是开发者业务用户） |
| `406` 但对象已被锁上 | LOCK 的 `Accept` 少了 datatype | `application/vnd.sap.as+xml;charset=utf-8;dataname=com.sap.adt.lock.result` |
| LOCK 报 `EU510 使用者 X 当前编辑 Y` | 自己上一次失败泄漏的锁，**或持锁直接激活** | 先 `_action=UNLOCK` 再 activate；UNLOCK 只认真句柄，猜/空句柄静默 200 是假成功 |
| `activationExecuted="false"` | 源码与激活版一致时 SAP 跳过激活，**不算失败** | 只认 body 里 `type="E"` 的消息；有 E 才失败 |
| `MODIFICATION_SUPPORT=NoModification` | ADT 对该对象的声明，**与权限无关** | 不管它，stateful 会话下 PUT 照样 200 |
| `409 ExceptionResourceLockConflict`：`对象 LIMU METH XXX 已在用户 Y 的请求 Z 中锁定` | **不是真锁**，是方法级对象已记在另一个请求里，写入必须指明同一请求 | 加 `--corr <Z>` 重推（脚本已支持） |

### 三个必踩对的点（改代码时不许动）

1. **每个请求都带 `X-sap-adt-sessiontype: stateful`**。不带 → 服务端按无状态处理，LOCK 句柄下一个请求就失效，PUT 一律 423；同时会伪装成授权错误。这是本次第一号坑。
2. **Cookie 必须随响应演进**。用 `http.cookiejar` 自动接管（脚本里 `HTTPCookieProcessor`）。若每次用文件里的旧 `SAP_SESSIONID` 覆盖，等于每请求一个新会话，锁必然失效。
3. **`lockHandle` 同时放 header 与 query**：`x-sap-adt-lock-handle: <h>` + `?lockHandle=<h>`。句柄从 LOCK 响应体 `<LOCK_HANDLE>` 取，不在头里。

### 公有云标准形态：一个系统，两个客户端（2026-11-13 用户确认）

**080 和 100 不是两套系统，是同一个 S/4HANA Cloud 租户的两个 client。代码仓库共用，配置/业务数据各自独立。**

| Client | 主机 | 角色 | 能否改代码 | 会话文件 |
|---|---|---|---|---|
| 080 | `my000000-api.s4hana.sapcloud.cn` | **开发 client** | ✅ 唯一可写处 | `mcp/portable/env/s4cloud/.s4cloud-session` |
| 100 | `my000001-api.s4hana.sapcloud.cn` | **配置测试 client** | ❌ 403 `ExceptionResourceNoAccess` | `mcp/portable/env/s4cloud/.s4cloud-session-100` |

必须记住的三条：

1. **代码在 080 改完，100 立刻可见，不需要任何传输/同步**（实测：100 读出的源码与 080 推送版 md5 相同）。以前说「要用户把代码同步到 100」是错的，别再说。
2. **100 报 403 与权限配置无关，是测试 client 本身禁止改代码**。不要再往 100 推代码、不要在 100 上折腾 `S_DEVELOP`。
3. **分工固定**：改代码+激活 → 080；跑业务、验数据、真实过账 → 100（配置和自建表数据只在 100 有）。所以「改完想看效果」直接连 100 测，一步都不用等。

后续所有公有云项目都按这个形态假设，除非用户另行说明。

- 用户 ADT/Eclipse 里的登录名是**邮箱登录的本人**，与 SSO 拿到的是同一个 `CB99800000xx`；不要假设 MCP 用的是另一个「通信用户」。
- **老的本地注入代理（9797/9798）已弃用**，现在直接读会话文件打 `-api` 域名，不需要代理，也就不存在「刷新会话后必须重启代理」的问题了。

### 语言版本硬约束（比推送姿势更容易白干）

公有云上的类属 **ABAP for Cloud Development**，下列经典写法直接不可用，别写完再发现：

- 禁 `BAPI2017_GM_ITEM_CREATE` / `BAPI_GOODSMVT_CREATE` / `BAPIRET2_T` 等经典 BAPI 与结构。
- **禁 `WRITE ... TO`**（报 `"WRITE" is not allowed in the current ABAP language version`）⇒ 数值转文本用字符串模板 `|{ p_value }|`（不带千分位），再 `REPLACE ',' WITH '.'`。
- **形参不能用内建带长度数值类型**：`IMPORTING iv TYPE p LENGTH 8 DECIMALS 2` **保存期直接失败**，且只回 `ExceptionResourceScanDuringSaveFailure` / `OO_SOURCE_BASED 011`，**不给任何行号**。先 `TYPES ty_qty TYPE p LENGTH 8 DECIMALS 2.`，形参写 `TYPE ty_qty`。TYPES 组件里可以直接写 `p LENGTH n DECIMALS m`，只有形参不行。
- **`AT NEW / AT END OF` 在云版本已废弃**（警告 G3Q）⇒ 改用 `LOOP AT ... GROUP BY ( key = <ls>-field )` + `LOOP AT GROUP`。
- 货物移动改走 **EML + RAP 业务对象**：`MODIFY ENTITIES OF I_MaterialDocumentTP ENTITY MaterialDocument CREATE ...` + `EXECUTE ... Activate`；或调项目内已封装的 OData 类（如 `ZZCL_STDAPI_MM001`）。
- 禁经典 `REPORT`；控制台程序 = 全局类实现 `IF_OO_ADT_CLASSRUN`。
- 组件名**不能以下划线开头**（`__GROUP_KEY` → `ZZ_GROUP_KEY`）。

## 1. 域名分两个，别搞混

| 用途 | 域名形态 | 例 |
|---|---|---|
| Fiori / 浏览器登录 / reentranceticket 入口 | `<tenant>.<region>...` | `https://my000000.s4hana.sapcloud.cn` |
| 通信 / ADT / 机器访问 | **`<tenant>-api.<region>...`** | `https://my000000-api.s4hana.sapcloud.cn` |

探测认证必须先打 `-api` 域名。打 UI 域名只会拿到 SAML 登录页（`200` + `text/html` + 3099 字节 + `sap-authenticated: pending`），
会误判成"连不上"。两者 IP 也可能不同（实测 UI `.99` / API `.98`）。

## 2. 用响应特征反推配置

对 `GET <api-host>/sap/bc/adt/discovery?sap-client=080` 逐个变体探测：

| 响应 | 含义 |
|---|---|
| `200` + `text/html` + `sap-authenticated: pending` | 打的是 **UI 域名**，被 SAML SSO 拦成登录页 |
| `401` + `WWW-Authenticate: Basic realm="...[SID/client][alias]"` | 不带 Authorization 头时先挑战 Basic |
| `401` + `WWW-Authenticate: Bearer realm="...[SID/client]", error="invalid_token"` | **Bearer 已启用**，且挑战里**没有 `scope=`** |
| `200` + `application/atomsvc+xml` + `sap-authenticated: true` | **认证通过**，拿到真正的 ADT discovery |

**ADT 端点的 Bearer 挑战不带 `scope=`** ⇒ ADT 不按 OAuth scope 授权，授权靠用户本身
（`SAP_BR_DEVELOPER` + IAM App `F6093_DEV_OBJ_TRAN`）。

### 2.1 认证打法对照表（实测，别再试错）

| 打法 | 结果 |
|---|---|
| `-api` + `MYSAPSSO2: <票据>` | **200 + 真实 ADT XML** ✅ |
| UI 域名 + `MYSAPSSO2: <票据>` | 200 但 `text/html` 登录页 ❌ |
| `-api` + `X-Reentrance-Ticket` / `?sap-reentrance-ticket=` / `?reentrance-ticket=` | 401 ❌ |
| 同一票据第二次使用 | 401 `Anmeldung fehlgeschlagen` —— **票据一次性** ❌ |
| 会话 Cookie only | 200 ✅ |
| 会话 Cookie + `Authorization: Basic <任意>` | **200** ✅ Basic 头被忽略 |
| 会话 Cookie + `Authorization: Bearer <任意>` | **401** ❌ **Bearer 会抢占** |

最后一行是选型的关键：MCP 若用 `SAP_AUTH_TYPE=jwt` 会发 Bearer 而把会话打掉；
必须用 **basic**，或由代理把 `Authorization` 直接删掉。

## 3. MCP 侧：core v7.0.3 接不了会话 Cookie，用本地注入代理

`@mcp-abap-adt/core` v7.0.3 的 `dist/server/BaseMcpServer.js` 明确只实现两种认证：

```js
// Determine auth type from connection config
const authType = connectionConfig.authType || (username && password ? 'basic' : 'jwt');
// Only basic/jwt are wired into the connection path below. SAP_AUTH_TYPE
// also parses certificate/kerberos/saml, but they are NOT implemented here
if (authType !== 'basic' && authType !== 'jwt') throw new Error(...);
```

`SAP_AUTH_TYPE` 会被 `parseAuthType` 解析成 `basic|jwt|saml|certificate|kerberos`，
但 `saml` 走到上面直接被抛错。`SAP_SESSION_COOKIES_B64` 虽在 `@mcp-abap-adt/auth-stores`
里定义并被 `envLoader` 读取，**core 从头到尾没有把它传给连接层**
（core 的 `dist` 里搜不到 `sessionCookies`）。

**解法：本地注入代理，零改代码。**

```
MCP ──http──> 127.0.0.1:9797（代理：删 Authorization、注入 Cookie）──https──> <tenant>-api...
```

实测通过代理 `GET /sap/bc/adt/discovery` → `200 application/atomsvc+xml 456588B auth=true`。

### 3.1 另一个坑：令牌端点硬编码（历史记录，本方案已绕过）

`@mcp-abap-adt/auth-broker` 把令牌地址拼成 `` `${uaaUrl}/oauth/token` ``（XSUAA 格式），
`mcp-auth --credential`（client_credentials）同样硬编码，**配不出 `/sap/bc/sec/oauth2/token`**。
`mcp-sso` 虽支持 `--token-endpoint`，但其 OIDC flow 白名单不含 client_credentials。
→ 云场景不要走 MCP 自带的取令牌逻辑，直接走代理。

## 4. 选对租户

Partner Demo / TDD 套餐（产品号 8012331）与客户侧 3SL 都是同构的两 client：

- **Development Tenant = client 080** ← ABAP 开发环境在这里，**改代码只能连它**
- **Customizing Tenant = client 100** ← 只做配置/演示/key user 低代码；**ADT 能连、能读，但禁改代码**

### 已实测纠正（2026-11-13，覆盖早期「100 不能连 ADT」的结论）

1. **100 的 ADT 通道是通的**：同样的 reentrance ticket + 会话 Cookie 打 `<test-tenant>-api` 域名，
   `discovery` 返回 200，源码能正常读出（实测读出与 080 推送版同 md5）。
2. **两个 client 的 ABAP 代码是同一份**：080 推上去的类，100 立刻可见，**不需要传输、不需要同步**。
   早期「要用户把代码同步到 100」的判断是错的。
3. **100 报 403 不是权限没配**：`ExceptionResourceNoAccess` 是测试 client 本身禁止改代码，
   去申请 `S_DEVELOP` 或改业务角色都不解决问题。
4. **建对象报 `S_DEVELOP` / `S_ABPLNGVS`（SAP Note 3237141 CAUSE 1）只出现在「连错 client 去写」**，
   处置是换回 080，不是申请授权。

⇒ 固定分工：**080 写代码 + 激活；100 跑业务、验数据、真实过账**（配置与自建表数据只在 100 有）。

租户侧还需：业务角色基于模板 `SAP_BR_DEVELOPER` **生成**（模板只读、不能直接用），
且 **Write Access = Unrestricted**；IAM App `F6093_DEV_OBJ_TRAN` 在角色中激活；
开发对象建在 `ZLOCAL` / `ZCUSTOM_DEVELOPMENT` 的**子包**下。

### 4.1 授权模型：业务用户，不是通信用户

`Maintain Communication Users` 创建通信用户时**没有权限字段**（只有用户名/描述/密码/登录时间），
这是设计如此。ABAP 开发用的是**业务用户**：SAP Note 3237141 与 SAP Help 均表述为
*"The affected **business user** …"* —— 角色挂在开发者本人的用户上。
这也解释了 Eclipse「只要跳网页登录就行」：登录的就是本人。

## 5. 落地路径（本机已实现）

```
[一次性准备]
  租户侧：开发者本人业务用户 → 基于 SAP_BR_DEVELOPER 生成的业务角色，access type 全 Unrestricted
          IAM App F6093_DEV_OBJ_TRAN 激活
  本机：  mcp/scripts/s4cloud-sso.js       浏览器 SSO 换会话
          mcp/scripts/s4cloud-adt-proxy.js 会话注入代理（9797）

[每天/会话过期后]
  node mcp/scripts/s4cloud-sso.js
    → 打印一条 URL，浏览器打开（建议无痕，用带开发权限的用户登录）
    → 脚本抓到票据后立刻建会话，写出 mcp/portable/env/s4cloud/.s4cloud-session
  node mcp/scripts/s4cloud-adt-proxy.js 9797 &        # 代理常驻，现读会话文件，刷新无需重启
```

`mcp/portable/env/s4cloud/s4cloud.env`（MCP 用的配置）：

```ini
SAP_URL=http://127.0.0.1:9797
SAP_CONNECTION_TYPE=http
SAP_CLIENT=080
SAP_LANGUAGE=ZH
SAP_SYSTEM_TYPE=cloud
SAP_AUTH_TYPE=basic          # ★ 不能是 jwt —— Bearer 会抢占会话
SAP_USERNAME=proxy           # 占位，代理会丢弃 Authorization
SAP_PASSWORD=proxy
```

`~/.workbuddy/mcp.json` 里的 `adt-cloud` 条目指向该 env 文件。
**新增 MCP 后需在连接器管理页右上角的"自定义连接器"入口点"信任"才会生效。**

### 5.1 自检方式

以 stdio 拉起 MCP，走 `initialize` → `tools/list` → `tools/call` 即可验证，不必依赖宿主：

```
GetObjectInfo { parent_type: "DEVC/K", parent_name: "ZLOCAL" }
  → success, 119 个子包（/DMO/FLIGHT、Z11221、Z1564…）
GetPackageContents { package_name: "ZLOCAL" }
```

## 6. 云上工具集会被裁剪

`BaseMcpServer` 按 `available_in` 过滤：`program/*` 全套、`SearchSource` 只支持 `onprem,legacy`；
`RuntimeRunProgram`、Profiler/Dump/GatewayErrorLog 只支持 `onprem`。
即「推 REPORT → 运行取数」这条主线在公有云**不成立**（ABAP Cloud 不允许经典 REPORT）。
实测 `--exposition=readonly,high` 下仍列出约 200 个工具，但上面这些调用会失败。

## 6.1 写对象：入队锁（enqueue lock）的坑 —— 2026-09-30 实测

写对象的正常链路（已实测走通）：

```
CreateClass(class_name, package_name)     → 建对象（初态，空骨架）
UpdateClass(class_name, source_code, activate: true)
                                          → lock → 语法检查(checkruns) → PUT 源码 → unlock → activate
```

⚠️ **`UpdateClass` 的 `activate` 默认是 `false`** —— 不显式传 `true` 就只是留在未激活态。

### 暴露模式（exposition）的合法取值

只有 `readonly` / `high` / `low` / `compact` / `system` / `search` 六个分组，**没有 `write`**。
写工具（`CreateClass` / `UpdateClass` / `DeleteClass` / `ActivateClass`）就在 **`readonly,high`** 里，
所以 `--exposition=readonly,high`（本方案默认值）已经能写。`readonly,low` 则给 `LockClassLow` 等原生单步工具。

### 坑 1：CreateClass 报 HTTP 500，但对象其实建出来了

实测 `POST /sap/bc/adt/oo/classes` 返回 **500 text/html**，代理日志 `auth=-`（500 错误页不带 `sap-authenticated` 头，
**不代表没带 Cookie**）。但 `GetObjectInfo` 立刻能查到该对象、描述与包都对 —— 对象**已创建并激活为空骨架**。

**后果**：那一次异常流程泄漏了一个**入队锁**，之后所有写操作（含 `DeleteClass`）都被拒。
**正确反应**：看到 500 先 `GetObjectInfo` 确认对象是否已存在；**不要盲目重试 CreateClass**
（第二次会走到 "already exists" 校验分支，报 400，掩盖真正问题）。

### 坑 2：怎么"看见"这把锁

ADT **没有**列锁的接口，唯一的窗口是删除检查：

```
POST /sap/bc/adt/deletion/check
<body>
<del:checkRequest xmlns:del="http://www.sap.com/adt/deletion" xmlns:adtcore="http://www.sap.com/adt/core">
  <del:object adtcore:uri="/sap/bc/adt/oo/classes/<name>"/>
</del:checkRequest>
```

返回里直接给出答案：

```xml
<del:object del:isDeletable="false" ...>
  <del:lockUser>CB9980000045</del:lockUser>
  <del:message del:type="E"><del:text>已经在编辑 ZZCL_YHTEST_004</del:text></del:message>
```

（`POST /sap/bc/adt/deletion/delete` 同理会返回 `del:isDeleted="false"` + 同样的消息。）

加锁失败本身的报文也很好认：

```xml
<type id="ExceptionResourceNoAccess"/>
<message>使用者 <USER> 当前编辑 <OBJ></message>   <!-- SAP 消息 EU510 -->
```

### 坑 3：ADT 的 UNLOCK 对不匹配的 lockHandle 静默返回 200

实测把句柄换成 `000…0`、甚至完全不传 `lockHandle`，`?_action=UNLOCK` **一律返回 200**。
所以**拿不到真句柄就清不掉锁**，别指望靠猜/靠空 `UnlockClassLow` 解锁 —— 它只是让你以为成功了。

### 坑 4：锁属主 = 自己，也可能锁死自己

两条读取路径可以确认"是谁"：

| 目的 | 请求 |
|---|---|
| 属主 | `GET /sap/bc/adt/oo/classes/<name>` → `adtcore:responsible="CB9980000045"` |
| 创建者 + 传输请求 | `GET /sap/bc/adt/oo/classes/<name>/includes/main/versions` → `author` / `version`（工作台请求号） |

实测 `responsible` 与 `lockUser` **是同一个用户**（就是我们 SSO 登进来的那个），
对象挂在自动生成的工作台请求（如 `XFCK9xxxxx`）下 —— 即**锁是我们自己那次失败创建泄漏的**，
不是被别的同事占用。同一用户来自**另一个会话**的锁，ADT 一样拒（`ExceptionResourceNoAccess`）。

### 处理办法（按优先级）

1. **结束持有它的会话**：锁随 SAP 会话结束而释放。会话空闲超时后重跑 `s4cloud-sso.js` 换新会话最干净。
2. **关掉/断开 Eclipse ADT**（若开着同一系统）。
3. **停止轮询**：反复请求会**保活 SAP 会话**，反而把锁一起留住 —— 想等它自然释放就得先停手。
4. 兜底：**换个对象名重建**。

现成脚本（轮询抢锁，抢到就一次性写入 + 激活）：

```
node mcp/scripts/s4cloud-write-class.js <类名> mcp/scripts/abap/<类名>.abap [--tries 20] [--interval 15]
```

### 附带发现

- **公有云没有经典 REPORT**：控制台程序 = 全局类实现 `IF_OO_ADT_CLASSRUN`（`out->write( … )`），
  包内命名沿 `ZZCL_<负责人>_<序号>` 习惯。
- `checkSourceOrThrow` 会**针对提交的源码**回行列号
  （实测报了 `line 21,43: Method "GET_CLIENT" is unknown`）—— 是很好的"假写入"验证手段。
- 该租户 `cl_abap_context_info=>get_client( )` **不存在**，取集团用 `sy-mandt`。
- 写新类时**不需要**手工指定传输请求，TDD 租户会自动生成一个工作台请求。

## 7. 走过的弯路（别再重犯）

| 曾经的错误结论 | 真相 |
|---|---|
| 需要注册 OAuth client / 配通信安排 / 找 `SAP_COM_0043` | ADT 在公有云**不需要任何通信安排**；`SAP_COM_0043` 与 ADT 无关。SAP 官方：*"no further back-end preparation is necessary"* |
| 抓 Eclipse 预置的 OAuth `client_id` 来复用 | 不存在这样的 client。Eclipse 走的是 reentrance ticket，不是 OAuth |
| 租户入向 OAuth 走 PKCE public client | 那是给 **OData API** 的（且是按 API 而定），与 ADT 通道无关 |
| 票据通过 `X-Reentrance-Ticket` 头或 query 参数传 | 是 **`MYSAPSSO2` 头**，且只认 `-api` 域名 |
| `SAP_AUTH_TYPE=jwt` + 会话 Cookie | Bearer 会抢占，必 401。用 basic，或让代理删掉 Authorization |

**排查顺序建议**：先确认打的是 `-api` 域名 → 再看 `sap-authenticated` 头 → 再确认头名是 `MYSAPSSO2`
→ 最后才怀疑票据本身（一次性、短时效）。

## 8. 环境注意事项

- **代理**：`mcp.json` 里 `NO_PROXY=*` / `no_proxy=*` 让请求绕过本地代理直连。
  `sapcloud.cn` 国内节点直连通常 0.1s 级可达；脚本里统一用
  `env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy curl` 强制直连。
  先确认本地代理端口是否在监听（实测 Clash 7897 可能根本没起）。
- **TLS**：中国区租户用公共 CA 证书，`ssl_verify_result=0`，**不需要** `NODE_TLS_REJECT_UNAUTHORIZED=0`。
- **会话时效**：`SAP_SESSIONID_*` 会因空闲超时失效，失效后重跑 `s4cloud-sso.js` 即可。
