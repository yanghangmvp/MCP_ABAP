# 发布包（releases）

**本目录不入库二进制。** zip 走 GitHub Release 附件，仓库只留这个说明文件。

## 为什么

一个整包约 11 MB，每重打一次就永久占一份 git 历史。2026-11 之前它直接躺在仓库里，
三次打包就把 `.git` 撑到 30 MB 以上，而这些东西完全可以用 Release 附件替代。

## 怎么取

到仓库的 **Releases** 页面下载最新附件：

| 附件名 | 说明 |
|---|---|
| `mcp-adt-<版本>.zip` | 免 `npm install`、免外网，解压即用（含 `node_modules`） |

解压到固定短路径后不要再挪动（配置里写的是绝对路径）：

- Windows：`C:\tools\mcp-abap-adt\`
- macOS / Linux：`~/tools/mcp-abap-adt/`

Windows 不要放在「下载」或多层中文目录下，会撞 260 字符路径上限。

## 怎么出包

从 `mcp/src` 打，产物默认进 `release-out/`（已被 `.gitignore` 忽略）：

```bash
cd mcp/src
node scripts/pack-portable.mjs --out ../releases     # 直接产出到本目录
```

打包脚本做的事：只带 `bin/ dist/ node_modules/` + 精简 `package.json` + `install.mjs`
`verify.mjs` `INSTALL.md` `TOOLS.md` + `env/*.example`；依赖按本地实测版本逐个 pin；
重建扁平依赖树（避免 Windows 路径超限）；剔除 `kerberos` `fsevents` `sap-rfc-lite`
`tsx` `biome` `@types`。

出包后按下面的清单自检，再上传：

```bash
unzip -t mcp-abap-adt-portable-local-*.zip | tail -1     # 必须 No errors detected
unzip -q <zip> -d /tmp/pkgcheck && node /tmp/pkgcheck/mcp-abap-adt/bin/mcp-abap-adt.js --version
```

工具数以 `tools/list` 实测为准（`readonly,high`），不要在文档里手写数字。
