# env/ —— 连接配置目录

两套环境的配置**分开放**，别混在一个目录里。

```
env/
├── onprem/                 On-Premise S/4HANA（Basic Auth，账号密码直连）
│   ├── dev.env.example       ← 模板，复制成 dev.env / qas.env / prd.env
│   └── dev.env               （自己生成，权限 600，不入库）
├── s4cloud/                S/4HANA Cloud Public Edition（ABAP Cloud）
│   ├── s4cloud.env.example   ← 模板，复制成 s4cloud.env
│   ├── ias.env.example       ← IAS 账号模板，复制成 ias.env
│   ├── .s4cloud-session*     （脚本生成的会话 Cookie）
│   └── .ias-profile*/        （浏览器登录态）
└── README.md
```

## 为什么分开

| | `onprem/` | `s4cloud/` |
|---|---|---|
| 认证 | 用户名 + 密码（Basic） | 浏览器 SSO(SAML→IAS) → reentrance ticket → 会话 Cookie |
| 有效期 | 长期，填一次管半年 | 会过期，脚本自动续期且**直接重写文件** |
| 清理风险 | 删了就没了 | 可以随手删，重跑脚本就再生 |

放一个目录里，清会话时容易连带删掉 OP 的 `dev.env`；给 OP 换环境时也可能覆盖掉公有云会话。

## 约定

1. **只有 `*.env.example` 入库**，真实 `.env` 权限 600 且被 `.gitignore` 排除。
2. 新环境文件写进对应子目录，**不再平铺在 `env/` 根下**。
3. 公有云脚本默认读 `${S4_ENV_DIR:-<S4_ROOT>/env/s4cloud}`，可用环境变量覆盖。
4. 凭据不进交付物、不贴 issue、不回显。

细节见仓库（本包随附源码里没有）：`mcp/docs/06-S4HANA公有云实施记录.md` §1.4、
`mcp/scripts/s4cloud/README.md`。
