# 发布包（releases）

**本目录不入库二进制。** zip 走 GitHub Release 附件，仓库只留这个说明文件。

## 为什么

一个整包约 11 MB，每重打一次就永久占一份 git 历史。2026-11 之前它直接躺在仓库里，
三次打包就把 `.git` 撑到 30 MB 以上，而这些东西完全可以用 Release 附件替代。

## 怎么取

到仓库的 **Releases** 页面下载最新附件：

| 文件 | 内容 | 适用 |
|---|---|---|
| `MCP_ABAP-offline-<日期>.zip` | **离线整合包**（约 12 MB）：`mcp/src`（便携运行时）+ `mcp/scripts`（23 脚本）+ `mcp/docs`（6 篇）+ `skills`（6 技能）+ `离线安装说明.md`，目录与仓库一致 | 换机器 / 无外网 / 要把脚本和技能一起带走 |
| `mcp-abap-adt-portable-local-<日期>.zip` | **纯 MCP 便携包**（约 11 MB）：只含 `bin/ dist/ node_modules/ install.mjs verify.mjs INSTALL.md TOOLS.md env 模板` | 只要 MCP，不要脚本和技能 |

整合包里的 `mcp/src/` 就是便携包解出来的内容，所以「只要 MCP」时单拷 `mcp/src/` 即可。

### 整合包怎么组装

`pack-portable.mjs` 只打 `mcp/src/` 这一块。整合包在便携包基础上补仓库其余目录，按仓库布局摆放（`mcp/scripts` 与 `mcp/src` 同级，`abap.js` 的路径约定才成立）：

```bash
# 1) 先打便携包（或复用 releases 里最新的 portable zip）
cd mcp/src && node scripts/pack-portable.mjs --out /tmp/pack && cd ../..

# 2) 解到整合包骨架的 mcp/src，再补其余目录
S=MCP_ABAP-offline-$(date +%Y%m%d)
mkdir -p $S/mcp && unzip -q /tmp/pack/mcp-abap-adt-portable-local-*.zip -d /tmp/pack/x
mv /tmp/pack/x/mcp-abap-adt $S/mcp/src
cp -R mcp/scripts mcp/docs $S/mcp/
cp -R skills $S/skills
cp README.md CHANGELOG.md LICENSE NOTICE.md $S/
# 3) 写一份 $S/离线安装说明.md，剔除 .DS_Store 后打包
find $S -name .DS_Store -delete
zip -r -X -q mcp/releases/$S.zip $S
```

出包后自检：`unzip -t` → 解压到空目录 → `node mcp/src/bin/mcp-abap-adt.js --version` → `ABAP_WS=<解压目录> node mcp/scripts/abap.js doctor` → `node install.mjs --env-only ...` 后 `node verify.mjs --name=dev`。包里只应有 `env/**/*.example`，不得出现真实 `*.env`、会话文件或 `.s4cloud-session`。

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
