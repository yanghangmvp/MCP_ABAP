#!/bin/bash
# 确保 S/4HANA Cloud 的 ADT 会话可用；过期就自动续期（无需人工登录）。
#
# 用法：
#   ./s4-session.sh              # client 080（开发，可写）
#   ./s4-session.sh 100          # client 100（配置测试，只读）
#   ./s4-session.sh 080 --force  # 强制换新会话
#
# 环境变量（都可覆盖，脚本里不写死任何真实租户）：
#   S4_ROOT       工作根目录，含 env/ 与 scripts/。未设时从脚本位置向上找含 env/ 的目录；
#                 找不到直接报错（不给猜的默认值，免得会话文件落到别处）
#   S4_ENV_DIR    公有云配置目录，默认 $S4_ROOT/env/s4cloud（OP 配置在 env/onprem/，两套分开）
#   S4_DEV_API    开发 client 的 -api 域名，默认 https://my000000-api.s4hana.sapcloud.cn
#   S4_DEV_UI     开发 client 的 UI 域名
#   S4_TEST_API   配置测试 client 的 -api 域名，默认 https://my000001-api.s4hana.sapcloud.cn
#   S4_TEST_UI    配置测试 client 的 UI 域名
#
# 退出码：0 会话可用；1 续期失败（详情 /tmp/s4-session-refresh.log）
set -u

CLIENT="${1:-080}"
FORCE="${2:-}"

# 工作根目录：优先 S4_ROOT；否则从脚本位置向上找含 env/ 的目录
if [ -z "${S4_ROOT:-}" ]; then
  _probe="$(cd "$(dirname "$0")" 2>/dev/null && pwd)"
  _n=0
  while [ "$_n" -lt 5 ]; do
    if [ -d "$_probe/env" ]; then S4_ROOT="$_probe"; break; fi
    _probe="$(dirname "$_probe")"
    _n=$((_n + 1))
  done
fi
if [ -z "${S4_ROOT:-}" ]; then
  echo "未找到工作根目录（含 env/ 的目录）。请设置 S4_ROOT，例如：" >&2
  echo "  export S4_ROOT=\$HOME/my-abap-ws    # 该目录下应有 env/s4cloud/" >&2
  exit 2
fi
DIR="$S4_ROOT"

DEV_API="${S4_DEV_API:-https://my000000-api.s4hana.sapcloud.cn}"
DEV_UI="${S4_DEV_UI:-https://my000000.s4hana.sapcloud.cn}"
TEST_API="${S4_TEST_API:-https://my000001-api.s4hana.sapcloud.cn}"
TEST_UI="${S4_TEST_UI:-https://my000001.s4hana.sapcloud.cn}"

# 公有云配置独占 env/s4cloud/：ias.env、s4cloud.env、会话、IAS 登录态都在这里
ENV_DIR="${S4_ENV_DIR:-$DIR/env/s4cloud}"

if [ "$CLIENT" = "100" ]; then
  SESSION="$ENV_DIR/.s4cloud-session-100"
  PROFILE="$ENV_DIR/.ias-profile-100"
  API="$TEST_API"
  UI="$TEST_UI"
else
  SESSION="$ENV_DIR/.s4cloud-session"
  PROFILE="$ENV_DIR/.ias-profile"
  API="$DEV_API"
  UI="$DEV_UI"
fi

check() {
  [ -s "$SESSION" ] || return 1
  local code
  # 沙箱/公司代理会拦 SAP 域名，这里显式清空代理变量
  code=$(env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy \
    curl -s -o /dev/null -w '%{http_code}' --max-time 25 \
    -H "Cookie: $(cat "$SESSION")" -H 'Accept: application/atomsvc+xml' \
    "$API/sap/bc/adt/discovery?sap-client=$CLIENT" 2>/dev/null)
  [ "$code" = "200" ]
}

if [ "$FORCE" != "--force" ] && check; then
  echo "[s4-session] client=$CLIENT 会话有效，无需续期"
  exit 0
fi

echo "[s4-session] client=$CLIENT 会话无效或已过期，自动续期中…"
node "$DIR/scripts/s4cloud-sso-auto.js" --headless \
  --client "$CLIENT" --session "$SESSION" --profile "$PROFILE" \
  --api "$API" --ui "$UI" --wait=90000 >/tmp/s4-session-refresh.log 2>&1
rc=$?

if [ "${rc}" -eq 0 ] && check; then
  echo "[s4-session] 已续期并复测通过"
  exit 0
fi

echo "[s4-session] 自动续期失败（退出码 ${rc}），详情：/tmp/s4-session-refresh.log"
exit 1
