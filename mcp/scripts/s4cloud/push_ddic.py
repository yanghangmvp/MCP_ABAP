#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 DDIC 结构 / 表类型源码推到 S/4HANA（ADT REST）。

用法：
  # 结构（已存在则只更新源码）
  python3 push_ddic.py --type stru --name ZZS_MM008_IN \
      --file ZZS_MM008_IN.ddl --package ZZSTDAPI \
      --description "供应商主数据接口-传入结构" \
      --base https://my000000-api.s4hana.sapcloud.cn --client 080

  # 表类型
  python3 push_ddic.py --type ttyp --name ZZT_MM008_COMPANY_IN --file ... --package ZZSTDAPI ...

  # 只更新、不新建
  python3 push_ddic.py --type stru --name X --file X.ddl --no-create ...

--file 里放 ADT 读取时看到的那份 DDL 源码（define structure / define table type）。

流程：csrf -> [POST 建壳] -> LOCK -> PUT source/main -> ACTIVATE -> UNLOCK
会话与加锁细节同 push_class.py（stateful 头、Cookie 跟随、handle 双写）。
"""
import argparse
import io
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from push_class import Adt, LOCK_ACCEPT, SESSION_FILE  # noqa: E402

# 对象类型 -> (集合路径, 创建时 Content-Type, 根元素命名空间, 根元素名, adtcore:type)
KINDS = {
    # Content-Type 必须与 discovery 里 app:accept 完全一致，否则 415 Unsupported Media Type
    'stru': ('ddic/structures', 'application/vnd.sap.adt.structures.v2+xml',
             'http://www.sap.com/adt/ddic/structures', 'structure', 'TABL/DS'),
    'ttyp': ('ddic/tabletypes', 'application/vnd.sap.adt.tabletype.v1+xml',
             'http://www.sap.com/adt/ddic/tabletypes', 'tableType', 'TABL/TT'),
}

TTYP_NS = 'http://www.sap.com/dictionary/tabletype'


def ttyp_body(name, description, responsible, rowtype):
    """表类型是 XML 定义（不是 DDL）：行类型指向某个结构/数据元素。"""
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        f'<ttyp:tableType xmlns:ttyp="{TTYP_NS}" xmlns:adtcore="http://www.sap.com/adt/core"'
        f' adtcore:name="{name}" adtcore:type="TTYP/DA" adtcore:description="{description}"'
        f' adtcore:masterLanguage="ZH" adtcore:responsible="{responsible}">'
        '<adtcore:packageRef adtcore:name="ZZSTDAPI"/>'
        '<ttyp:rowType><ttyp:typeKind>dictionaryType</ttyp:typeKind>'
        f'<ttyp:typeName>{rowtype}</ttyp:typeName>'
        '<ttyp:builtInType><ttyp:dataType>STRU</ttyp:dataType>'
        '<ttyp:length>000000</ttyp:length><ttyp:decimals>000000</ttyp:decimals>'
        '</ttyp:builtInType><ttyp:rangeType/></ttyp:rowType>'
        '<ttyp:initialRowCount>00000</ttyp:initialRowCount>'
        '<ttyp:accessType>standard</ttyp:accessType>'
        '<ttyp:primaryKey ttyp:isVisible="true" ttyp:isEditable="true">'
        '<ttyp:definition>standard</ttyp:definition><ttyp:kind>nonUnique</ttyp:kind>'
        '<ttyp:components ttyp:isVisible="false"/><ttyp:alias/></ttyp:primaryKey>'
        '<ttyp:secondaryKeys ttyp:isVisible="true" ttyp:isEditable="true">'
        '<ttyp:allowed>notSpecified</ttyp:allowed></ttyp:secondaryKeys>'
        '</ttyp:tableType>'
    )


def create_body(kind, name, package, description, responsible, language='ZH'):
    # 结构在 ADT 里是 blue source 对象：根元素必须是 {wbobj/blue}blueSource，
    # 用 stru:structure 会被拒（ExceptionInvalidData：系统期望的是元素 blueSource）
    if kind == 'stru':
        ns, root, prefix, typ = 'http://www.sap.com/wbobj/blue', 'blueSource', 'blue', 'TABL/DS'
    else:
        ns, root, prefix, typ = TTYP_NS, 'tableType', 'ttyp', 'TTYP/DA'
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        f'<{prefix}:{root} xmlns:{prefix}="{ns}" xmlns:adtcore="http://www.sap.com/adt/core"'
        f' adtcore:name="{name}" adtcore:type="{typ}"'
        f' adtcore:description="{description}" adtcore:responsible="{responsible}"'
        f' adtcore:masterLanguage="{language}" adtcore:language="{language}">'
        f'<adtcore:packageRef adtcore:name="{package}"/>'
        f'</{prefix}:{root}>'
    )


TR_ACCEPT = 'application/vnd.sap.adt.transportorganizer.v1+xml'


def create_request(adt, description, owner=None, target='LOCAL'):
    """新建工作台请求（K）。描述含中文 ⇒ Content-Type 必须带 charset，否则全变 #。"""
    owner = owner or adt.whoami()[0]
    body = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<tm:root xmlns:tm="http://www.sap.com/cts/adt/tm" tm:useraction="newrequest">'
        f'<tm:request tm:desc="{description}" tm:type="K" tm:target="{target}" tm:cts_project="">'
        f'<tm:task tm:owner="{owner}"/></tm:request></tm:root>'
    )
    st, resp = adt.call('POST', 'cts/transportrequests', body=body.encode('utf-8'),
                        params={'sap-language': 'ZH'},
                        headers={'x-csrf-token': adt.token,
                                 'Content-Type': 'text/plain; charset=utf-8',
                                 'Accept': TR_ACCEPT})
    if st >= 400:
        raise SystemExit(f'新建传输请求失败 HTTP {st}\n{resp[:600]}')
    m = re.search(r'tm:number="([^"]+)"', resp)
    if not m:
        raise SystemExit(f'没拿到请求号：{resp[:400]}')
    return m.group(1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--type', dest='kind', choices=['stru', 'ttyp'], required=True)
    ap.add_argument('--name', required=True)
    ap.add_argument('--file')
    ap.add_argument('--rowtype', help='表类型用：行类型（结构名）')
    ap.add_argument('--package', default='ZZSTDAPI')
    ap.add_argument('--description', default='')
    ap.add_argument('--base', required=True)
    ap.add_argument('--client', default='080')
    ap.add_argument('--user')
    ap.add_argument('--password')
    ap.add_argument('--cookie-file', default=SESSION_FILE)
    ap.add_argument('--no-create', action='store_true')
    ap.add_argument('--no-activate', action='store_true')
    ap.add_argument('--corr', help='传输请求号；不给则自动新建一个 K 请求')
    ap.add_argument('--tr-desc', help='新建请求的描述，默认 ZZSTDAPI <对象名>')
    args = ap.parse_args()

    adt = Adt(args.base, args.client, args.user, args.password, args.cookie_file)
    adt.csrf()
    user, _ = adt.whoami()
    print(f'[csrf] ok  client={args.client}  用户={user or "未识别"}')

    corr = args.corr
    if not corr:
        corr = create_request(adt, args.tr_desc or f'ZZSTDAPI {args.name.upper()}')
        print(f'[tr] 新建请求 {corr}')

    coll, ctype, _, _, _ = KINDS[args.kind]
    name = args.name.upper()
    path = f'{coll}/{name}'
    H = {'x-csrf-token': adt.token}

    # ---------- 1. 建壳（已存在则跳过） ----------
    if not args.no_create:
        # Accept 只能给 */*；给 ddic 专用类型会 406 ResourceNotAcceptable
        st, body = adt.call('GET', f'{path}', headers={'Accept': '*/*'},
                            params={'sap-language': 'ZH'})
        exists = st < 400
        print(f'[probe] HTTP {st}  对象{"已存在" if exists else "不存在"}')
        if not exists:
            st, body = adt.call(
                'POST', coll,
                body=create_body(args.kind, name, args.package,
                                 args.description or name, user or ''),
                params={'sap-language': 'ZH', 'corrNr': corr},
                headers={**H, 'Content-Type': ctype, 'Accept': '*/*'})
            print(f'[create] HTTP {st}')
            if st >= 400:
                print(body[:1200])
                raise SystemExit('创建失败')
    else:
        print('[create] 跳过')

    # ---------- 2. LOCK ----------
    st, body = adt.call('POST', path, body='',
                        params={'_action': 'LOCK', 'accessMode': 'MODIFY'},
                        headers={**H, 'Accept': LOCK_ACCEPT,
                                 'Content-Type': 'application/x-www-form-urlencoded'})
    m = re.search(r'<LOCK_HANDLE>(.*?)</LOCK_HANDLE>', body)
    handle = m.group(1) if m else None
    print(f'[lock] HTTP {st}  handle={"有" if handle else "无"}')
    if st >= 400 or not handle:
        print(body[:800])
        raise SystemExit('加锁失败')

    unlock = dict(method='POST', path=path, body='', params={'_action': 'UNLOCK'},
                  headers={**H, 'x-sap-adt-lock-handle': handle,
                           'Content-Type': 'application/x-www-form-urlencoded'})
    locked = True
    try:
        if args.kind == 'ttyp':
            if not args.rowtype:
                raise SystemExit('ttyp 需要 --rowtype <行类型结构名>')
            body = ttyp_body(name, args.description or name, user or '',
                             args.rowtype.upper())
            st, resp = adt.call('PUT', path, body=body.encode('utf-8'),
                                params={'lockHandle': handle, 'sap-language': 'ZH',
                                        'corrNr': corr},
                                headers={**H, 'x-sap-adt-lock-handle': handle,
                                         'Content-Type': ctype,
                                         'Accept': '*/*'})
            print(f'[put] HTTP {st}  ({len(body)} 字符)')
            if st >= 400:
                print(resp[:1500])
                raise SystemExit('写入失败')
        else:
            if not args.file:
                raise SystemExit('stru 需要 --file <ddl 文件>')
            src = io.open(args.file, encoding='utf-8').read()
            put_params = {'lockHandle': handle, 'sap-language': 'ZH', 'corrNr': corr}
            st, resp = adt.call('PUT', f'{path}/source/main', body=src.encode('utf-8'),
                                params=put_params,
                                headers={**H, 'x-sap-adt-lock-handle': handle,
                                         'Content-Type': 'text/plain; charset=utf-8',
                                         'Accept': 'text/plain'})
            print(f'[put] HTTP {st}  ({len(src)} 字符)')
            if st >= 400:
                print(resp[:1500])
                raise SystemExit('写入失败')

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
            errs = re.findall(r'type="E"[^>]*>.*?<txt>(.*?)</txt>', body, re.S)
            print(f'[activate] HTTP {st}  activationExecuted={executed}  错误={len(errs)}')
            if errs or st >= 400:
                print(body[:1500])
                raise SystemExit('激活失败')
    finally:
        if locked:
            adt.call(**unlock)


if __name__ == '__main__':
    main()
