#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 ABAP 类源码推到 S/4HANA（ADT REST）。

用法（最常用，走浏览器 SSO 会话）：
  python3 push_class.py --file ZZCL_IMP_PROCESS_MM001.abap \
      --class ZZCL_IMP_PROCESS_MM001 --base https://my000000-api.s4hana.sapcloud.cn --client 080

  可选 --user/--password 走 basic auth；不给则读 env/s4cloud/.s4cloud-session 的会话 Cookie。

流程：csrf -> LOCK -> PUT -> 语法检查 -> ACTIVATE -> UNLOCK

=== 三个必须踩对的地方（踩过，别再改回去）===

1) **`X-sap-adt-sessiontype: stateful` 必须带**（每个请求都要）。
   不带这个头，ADT 按无状态处理：LOCK 拿到的句柄在下一个请求就已失效，
   PUT 一律 423 `invalid lock handle`。为此浪费了半天，误判成权限问题。

2) **Cookie 必须跟随 Set-Cookie 演进**。
   SAP 会在响应里下发新的 SAP_SESSIONID / sap-contextid。如果每次都用文件里的旧值覆盖，
   每个请求都被当成新会话，锁同样失效。用 http.cookiejar 自动管理。

3) **lock handle 同时放 header 和 query**（单放其一在某些版本上不认）。
   header: `x-sap-adt-lock-handle`，query: `lockHandle`。

=== 两个容易误读的返回 ===
- `MODIFICATION_SUPPORT=NoModification`：**不是没权限**。只要有 stateful 会话，PUT 照样 200。
- 423 报错里 handle 为空串：说明是**会话漂移**（见第 1、2 条），不是句柄错。
"""
import argparse
import base64
import http.cookiejar
import io
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

LOCK_ACCEPT = 'application/vnd.sap.as+xml;charset=utf-8;dataname=com.sap.adt.lock.result'

# 公有云配置独占 env/s4cloud/（OP 的 Basic Auth 配置在 env/onprem/，两套分开）
_S4_ROOT = os.path.expanduser(os.environ.get('S4_ROOT') or '~/ABAP-AI')
ENV_DIR = os.environ.get('S4_ENV_DIR') or os.path.join(_S4_ROOT, 'env', 's4cloud')
SESSION_FILE = os.environ.get('S4_SESSION') or os.path.join(ENV_DIR, '.s4cloud-session')


class Adt:
    def __init__(self, base, client, user=None, password=None, cookie_file=SESSION_FILE):
        self.base = base.rstrip('/')
        self.client = client
        self.host = urllib.parse.urlparse(self.base).hostname
        self.jar = http.cookiejar.CookieJar()
        self.auth = None
        if user:
            raw = f'{user}:{password or ""}'.encode('utf-8')
            self.auth = 'Basic ' + base64.b64encode(raw).decode('ascii')
        elif cookie_file and os.path.exists(cookie_file):
            raw = io.open(cookie_file, encoding='utf-8').read().strip()
            for part in raw.split(';'):
                if '=' not in part:
                    continue
                k, v = part.split('=', 1)
                self.jar.set_cookie(http.cookiejar.Cookie(
                    0, k.strip(), v.strip(), None, False, self.host, False, False,
                    '/', True, False, None, False, None, None, {}))
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            urllib.request.HTTPCookieProcessor(self.jar))
        self.token = None

    def call(self, method, path, body=None, headers=None, params=None):
        q = dict(params or {})
        q.setdefault('sap-client', self.client)
        qs = '&'.join(f'{k}={v}' for k, v in q.items())
        sep = '&' if '?' in path else '?'
        url = f'{self.base}/sap/bc/adt/{path}{sep}{qs}'
        hd = {'X-sap-adt-sessiontype': 'stateful'}   # ★ 必须，见文件头说明
        hd.update(headers or {})
        if self.auth:
            hd['Authorization'] = self.auth
        data = body.encode('utf-8') if isinstance(body, str) else body
        req = urllib.request.Request(url, data=data, headers=hd, method=method)
        try:
            with self.opener.open(req, timeout=180) as resp:
                return resp.status, resp.read().decode('utf-8', 'replace')
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode('utf-8', 'replace')

    def call_h(self, method, path, body=None, headers=None, params=None):
        """需要读响应头时用它（CSRF token 在头里）。"""
        q = dict(params or {})
        q.setdefault('sap-client', self.client)
        qs = '&'.join(f'{k}={v}' for k, v in q.items())
        sep = '&' if '?' in path else '?'
        url = f'{self.base}/sap/bc/adt/{path}{sep}{qs}'
        hd = {'X-sap-adt-sessiontype': 'stateful'}
        hd.update(headers or {})
        if self.auth:
            hd['Authorization'] = self.auth
        data = body.encode('utf-8') if isinstance(body, str) else body
        req = urllib.request.Request(url, data=data, headers=hd, method=method)
        try:
            with self.opener.open(req, timeout=180) as resp:
                return resp.status, dict(resp.headers), resp.read().decode('utf-8', 'replace')
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), e.read().decode('utf-8', 'replace')

    def csrf(self):
        st, hd, body = self.call_h('GET', 'discovery',
                                   headers={'x-csrf-token': 'fetch',
                                            'Accept': 'application/atomsvc+xml'})
        self.token = hd.get('x-csrf-token') or hd.get('X-Csrf-Token')
        if not self.token or self.token in ('Required', 'required'):
            raise SystemExit(f'拿不到 CSRF token（HTTP {st}）。会话过期或凭据被拒。\n{body[:300]}')
        return self.token

    def whoami(self):
        st, body = self.call(
            'GET', 'cts/transportrequests',
            headers={'Accept': 'application/vnd.sap.adt.transportorganizertree.v1+xml'})
        m = re.search(r'<tm:root[^>]*adtcore:name="([^"]+)"', body)
        return (m.group(1) if m else None), st


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--file', required=True)
    ap.add_argument('--class', dest='cls', required=True, help='对象名（类/结构/表/数据元素）')
    ap.add_argument('--kind', default='cls',
                    choices=['cls', 'stru', 'tabl', 'dtel', 'tt'],
                    help='对象类型：cls=类(默认) stru=结构 tabl=表 dtel=数据元素 tt=表类型')
    ap.add_argument('--base', required=True, help='如 https://my000000-api.s4hana.sapcloud.cn')
    ap.add_argument('--client', default='080')
    ap.add_argument('--user')
    ap.add_argument('--password')
    ap.add_argument('--cookie-file', default=SESSION_FILE)
    ap.add_argument('--no-activate', action='store_true')
    ap.add_argument('--corr', help='传输请求号（对象已归属某请求时必填，否则 409 锁冲突）')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    adt = Adt(args.base, args.client, args.user, args.password, args.cookie_file)
    adt.csrf()
    user, _ = adt.whoami()
    print(f'[csrf] ok   {args.base}  client={args.client}  用户={user or "未识别"}')

    CLS = args.cls.upper()
    KIND_PATH = {'cls': 'oo/classes', 'stru': 'ddic/structures', 'tabl': 'ddic/tables',
                 'dtel': 'ddic/dataelements', 'tt': 'ddic/tabletypes'}
    path = f'{KIND_PATH[args.kind]}/{CLS}'
    H = {'x-csrf-token': adt.token}

    lock_params = {'_action': 'LOCK', 'accessMode': 'MODIFY'}
    if args.corr:
        lock_params['corrNr'] = args.corr
    st, body = adt.call('POST', path, body='',
                        params=lock_params,
                        headers={**H, 'Accept': LOCK_ACCEPT,
                                 'Content-Type': 'application/x-www-form-urlencoded'})
    m = re.search(r'<LOCK_HANDLE>(.*?)</LOCK_HANDLE>', body)
    handle = m.group(1) if m else None
    print(f'[lock] HTTP {st}  handle={"有" if handle else "无"}')
    if st >= 400 or not handle:
        print(body[:600])
        raise SystemExit('加锁失败：对象可能被他人锁定')

    unlock = dict(method='POST', path=path, body='', params={'_action': 'UNLOCK'},
                  headers={**H, 'x-sap-adt-lock-handle': handle,
                           'Content-Type': 'application/x-www-form-urlencoded'})
    locked = True

    if args.dry_run:
        adt.call(**unlock)
        locked = False
        print('[dry-run] 锁正常，未写入')
        return

    try:
        src = io.open(args.file, encoding='utf-8').read()
        st, body = adt.call('PUT', f'{path}/source/main', body=src.encode('utf-8'),
                            params=({'lockHandle': handle, 'corrNr': args.corr}
                                    if args.corr else {'lockHandle': handle}),
                            headers={**H, 'x-sap-adt-lock-handle': handle,
                                     'Content-Type': 'text/plain; charset=utf-8',
                                     'Accept': 'text/plain'})
        print(f'[put]  HTTP {st}  ({len(src)} 字符)')
        if st >= 400:
            print(body[:1200])
            raise SystemExit('写入失败')

        chk = ('<?xml version="1.0" encoding="utf-8"?>'
               '<chkrun:checkObjectList xmlns:chkrun="http://www.sap.com/adt/checkrun" '
               'xmlns:adtcore="http://www.sap.com/adt/core">'
               f'<chkrun:checkObject adtcore:uri="/sap/bc/adt/{path}" chkrun:version="inactive"/>'
               '</chkrun:checkObjectList>')
        st, body = adt.call('POST', 'checkruns', body=chk,
                            params={'reporters': 'abapCheckRun'},
                            headers={**H,
                                     'Content-Type': 'application/vnd.sap.adt.checkobjects+xml; charset=utf-8',
                                     'Accept': 'application/vnd.sap.adt.checkmessages+xml'})
        msgs = re.findall(r'<chkrun:message[^>]*text="([^"]*)"', body)
        sevs = re.findall(r'<chkrun:message[^>]*severity="([^"]*)"', body)
        print(f'[check] HTTP {st}  问题 {len(msgs)} 条')
        for i, msg in enumerate(msgs[:30]):
            print(f'   [{sevs[i] if i < len(sevs) else "?"}] {msg[:250]}')
        if any(s.lower() == 'error' for s in sevs):
            raise SystemExit('语法有错误，未激活（对象停在未激活状态，修好后重跑）')

        # ★ 必须先解锁再激活：持锁激活会报 EU510「使用者 XXX 当前编辑 YYY」
        st, _ = adt.call(**unlock)
        locked = False
        print(f'[unlock] HTTP {st}')

        if not args.no_activate:
            act = ('<?xml version="1.0" encoding="utf-8"?>'
                   '<adtcore:objectReferences xmlns:adtcore="http://www.sap.com/adt/core">'
                   f'<adtcore:objectReference adtcore:uri="/sap/bc/adt/{path}"/>'
                   '</adtcore:objectReferences>')
            st, body = adt.call('POST', 'activation', body=act,
                                params={'method': 'activate', 'preauditRequested': 'false'},
                                headers={**H, 'Content-Type': 'application/xml; charset=utf-8',
                                         'Accept': 'application/xml'})
            executed = 'activationExecuted="true"' in body
            # 源码与激活版本一致时，SAP 只做 generation 不做 activation，这不算失败；
            # 真正的失败标志是返回里有 type="E" 的消息。
            errs = re.findall(r'type="E"[^>]*>.*?<txt>(.*?)</txt>', body, re.S)
            print(f'[activate] HTTP {st}  activationExecuted={executed}  错误={len(errs)}')
            if errs or st >= 400:
                print(body[:1500])
                raise SystemExit('激活失败（见上面的消息）')
            print('激活成功' if executed else '激活成功（无变更，SAP 跳过了激活步骤）')
    finally:
        if locked:
            st, _ = adt.call(**unlock)
            print(f'[unlock] HTTP {st}')


if __name__ == '__main__':
    main()
