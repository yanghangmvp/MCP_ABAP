# mcp/scripts/s4cloud/ · S/4HANA Cloud 公有云通道

On-Premise 那套脚本走 **Basic Auth**；公有云走 **SAML/IAS → reentrance ticket → 会话 Cookie**，且必须 HTTP/2 + `stateful` 头。
两者不能混用，所以单独放一目录。

配套阅读：[mcp/docs/06-S4HANA公有云实施记录.md](../../docs/06-S4HANA公有云实施记录.md)、
技能 [sap-s4hana-cloud-adt-connect](../../../skills/sap-s4hana-cloud-adt-connect/SKILL.md)。

## 前置

```bash
# 依赖：Playwright（自动登录用）+ 一个 ABAP Cloud 租户的 IAS 账号
npm i playwright playwright-core

# 目录约定（S4_ROOT 可改）—— 公有云配置独占 mcp/src/env/s4cloud/，不与 OP 混放
$S4_ROOT/env/s4cloud/ias.env               # IAS_USER=... / IAS_PASSWORD=...（权限 600，顶格写，不能带 #）
$S4_ROOT/env/s4cloud/s4cloud.env           # 租户域名 / 通信用户 / OAuth client（令牌脚本读它）
$S4_ROOT/env/s4cloud/.s4cloud-session      # 080 会话，脚本自动生成
$S4_ROOT/env/s4cloud/.s4cloud-session-100  # 100 会话
$S4_ROOT/env/s4cloud/.ias-profile/         # IAS 登录态（Playwright 持久化 profile）
$S4_ROOT/env/s4cloud/.ias-profile-100/     # 100 的登录态

# OP 配置另放 mcp/src/env/onprem/，两套互不覆盖：
$S4_ROOT/env/onprem/dev.env                # Basic Auth 连接参数
```

> **`env/` 必须进 `.gitignore`**。库里只放模板 `ias.env.example`。
> 分开的理由很实际：公有云这套是"会话 Cookie + 浏览器登录态"，过期就重写；OP 那套是"账号密码 + 集团"，
> 长期不变。混在一个目录里，清理会话文件时容易顺手删掉 OP 的 `dev.env`。

## 六个脚本

| 脚本 | 职责 | 典型用法 |
|---|---|---|
| `s4-session.sh` | 检查会话；无效则调自动登录续期。退出码即状态 | `./s4-session.sh 080` / `./s4-session.sh 100 --force` |
| `s4cloud-sso-auto.js` | Playwright 持久化 profile 免人工登录，截获 reentrance ticket，用 `MYSAPSSO2` 头打 `-api` 域名换会话 Cookie | 一般不直接调，由 `s4-session.sh` 拉起 |
| `adt-proxy.js` | **会话注入代理**：MCP 只支持 basic/jwt，没有它就无法把会话 Cookie 交给 MCP | `S4_API_HOST=... node adt-proxy.js 9797 &` |
| `write-class.js` | 推类源码并激活，**带锁轮询重试**（对象被 Eclipse 等锁着时等它释放） | `node write-class.js ZCL_X /tmp/X.abap --tries 20` |
| `push_class.py` | 推类 / 结构 / 表类型 / 数据元素：`LOCK → PUT → 语法检查 → 激活 → UNLOCK`，一条命令 | 见下 |
| `push_ddic.py` | 批量建 DDIC 结构 / 表类型（blueSource + `builtInType` 等 ADT 细节已封装） | 见下 |

### adt-proxy.js —— 缺了它整套公开云通道不成立

`@mcp-abap-adt/core` v7.0.3 的认证只实现 basic / jwt，拿不到"SAML→IAS→会话 Cookie"这条链。
代理做两件事：**去掉 `Authorization` 头**（Bearer 会抢占会话，实测 401）、**注入并跟随会话 Cookie**。

```bash
# 1) 先拿到会话文件（首次会自动开浏览器登录一次）
./s4-session.sh 080

# 2) 起代理，MCP 侧指向它
export S4_API_HOST=my000000-api.s4hana.sapcloud.cn
node adt-proxy.js 9797 &
# MCP 配置：SAP_URL=http://127.0.0.1:9797  SAP_AUTH_TYPE=basic（用户名密码随便填，会被丢弃）
```

关键实现细节（别改坏）：代理维护**进程内 cookie jar** 并跟随 `Set-Cookie` 演进。
如果每次请求都用会话文件里的固定 Cookie 覆盖，SAP 会把每个请求当新会话 → LOCK 的 handle 在 PUT 时失效（423）或残留入队锁（EU510）。

### push_class.py

```bash
# 推类源码（对象已归属某个请求时必须带 --corr，否则 409 锁冲突）
python3 push_class.py --kind cls  --class ZZCL_STDAPI_MM001 --file X.abap \
        --base https://my000000-api.s4hana.sapcloud.cn --client 080 --corr XFCK9xxxxx

# 推 DDIC 结构（结构 PUT 必须带 corrNr，不带会报 "Parameter corrNr could not be found"）
python3 push_class.py --kind stru --class ZZS_MM008_IN --file ZZS_MM008_IN.ddl \
        --base https://my000000-api.s4hana.sapcloud.cn --client 080 --corr XFCK9xxxxx

# 只差最后一步：先 dry-run 看会发什么请求
python3 push_class.py --kind cls --class Z --file X.abap --base ... --dry-run
```

`--kind` 取 `cls` / `stru` / `tabl` / `dtel` / `tt`；`--no-activate` 只写不激活。

### push_ddic.py

```bash
python3 push_ddic.py --type stru --name ZZS_MM008_IN --file ZZS_MM008_IN.ddl \
        --package ZZSTDAPI --description "供应商主数据接口-传入结构" \
        --base https://my000000-api.s4hana.sapcloud.cn --client 080
```

## 环境变量

| 变量 | 作用 |
|---|---|
| `S4_ROOT` | 工作根目录（含 `env/`）。未设时脚本从自身位置向上找含 `env/` 的目录；找不到直接报错，不给猜的默认值 |
| `S4_ENV_DIR` | 公有云配置目录，默认 `S4_ROOT/env/s4cloud` |
| `S4_SESSION` | 直接指定会话文件，覆盖 `S4_ROOT/env/s4cloud/.s4cloud-session` |
| `S4_DEV_API` / `S4_DEV_UI` | 开发 client 域名（默认占位 `my000000`） |
| `S4_TEST_API` / `S4_TEST_UI` | 配置测试 client 域名（默认占位 `my000001`） |
| `PW_CHROME` | 指定浏览器可执行文件；Playwright 版本与已下载 chromium 不匹配时用 |

## 排查顺序（照这个来，别一上来怀疑权限）

| 现象 | 真因 | 处置 |
|---|---|---|
| `423` + `invalid lock handle` | 没带 `X-sap-adt-sessiontype: stateful`，或 Cookie 未跟随 `Set-Cookie` | 先查这两个，不是授权问题 |
| `403` / `RS_ACCESS_PERMISSION` / `S_DEVELOP` | 八成是 URL 拼错（`MODIFY?s...`、`&` 与 `?` 混用） | 打印实际 URL 逐字核对 |
| `406` 但对象明明锁上了 | LOCK 的 `Accept` 缺 datatype | `application/vnd.sap.as+xml;charset=utf-8;dataname=com.sap.adt.lock.result` |
| `EU510 使用者 X 当前编辑 Y` | 上次失败泄漏的锁，或持锁直接激活 | 先 `_action=UNLOCK` 再 activate |
| `activationExecuted="false"` | 源码与激活版一致，SAP 跳过激活 | **不算失败**，只看 body 里 `type="E"` |
| `MODIFICATION_SUPPORT=NoModification` | ADT 声明，与权限无关 | stateful 会话下 PUT 照样 200 |
| `401 Anmeldung fehlgeschlagen` | 会话真过期 | 跑 `s4-session.sh` |

## 未随包提供（按需自建）

早期还有一批直连脚本（`adt-push-h2.js` / `adt-activate.js` / `adt-check.js` / `adt-h2-read.js` / `sso-browser.js` /
`s4cloud-adt-proxy.js` / `s4-inject-proxy.js` / `s4-preview.js`），它们是打通通道过程中的实验链：
HTTP/2 单连接推源码、语法检查、通道诊断、免密取票、会话注入代理、本地预览转发。

**现在 `push_class.py` + `s4-session.sh` 已覆盖主要用途**，代理那条路（给 MCP 注入 Cookie）也已被"直接读会话文件打 `-api`
域名"取代，因此不再随包维护。需要时按 `mcp/docs/06` 第 10 节的清单自己重写，逻辑都是现成的。
