# 人机协作层（飞书 / QQ / 企业微信）

分工：**agent 干重活，人只做决策**。

```
agent 在工作台/插件里：读包 → 复算 → 写署名 → 导出
        ↓  handoff_share（或 GET /im/card 先看效果）
飞书卡片 / QQ 键盘 / 企微 markdown  —— 按钮随状态变化（动态菜单）
        ↓  人点「理解无误」「确认收尾」
POST /feishu/event 等回调  →  只认登记过的账号  →  改包 → 回一张新卡片
```

## 启动

```bash
cp im/config.example.json im/config.json   # 填 appId / token / actors
node im/server.mjs --config im/config.json --port 8787
```

回调地址填到各平台后台：

| 平台 | 回调 | 说明 |
| --- | --- | --- |
| 飞书 | `POST /feishu/event` | 支持 `url_verification` 与 `card.action.trigger`；按钮用 `behaviors:[{type:"callback",value}]`，写法对齐 dsh-lark-link |
| QQ | `POST /qq/event` | `INTERACTION_CREATE`；键盘按钮的 `action.data` 是 JSON |
| 企业微信 | `POST /wechat/event` | 没有回调按钮，用编号指令（回复 `1` 就是第一个动作） |

## 三个平台的能力差

| | 飞书 | QQ | 企业微信 |
| --- | --- | --- | --- |
| 交互按钮 | ✅ schema 2.0 卡片 | ✅ 内联键盘 | ❌ 只能编号指令 |
| 动态菜单 | ✅ 按身份+状态生成 | ✅ 同 | ✅ 同（渲染成编号列表） |
| 回执 | toast + 新卡片 | op 12 应答 | 直接回 markdown |

## 动态菜单长什么样

同一个人、不同状态看到的按钮不同（`handoff-im.js` 的 `buildMenu`）：

| 场景 | 提交方看到 | 复核方看到 |
| --- | --- | --- |
| 刚发出，没人复述 | 打开工作台 / 刷新状态 | **写复述** / 打开工作台 |
| 复述待确认 | **理解无误，开始复核** / 补充说明 | 打开工作台 / 刷新状态 |
| 复核完（已回执） | **确认收尾** / 提出问题 | — |
| L2 已复核 | 请第二个人独立复核 | 同 |
| L3 独立复核 | 不再提示邀请 | 同 |

## 安全边界

- **只认登记过的人**：`actors` 里没有的 IM 账号点按钮 → 直接拒绝，包不变。
- **验来源**：飞书 `verificationToken`、QQ/企微共享密钥；签名用 HMAC，`timingSafeEqual` 比。
- **插件不持有凭据**：`handoff_share` 只渲染；要真发就请网关代发（`HANDOFF_IM_URL` + `HANDOFF_IM_TOKEN`）。
- **令牌不落盘**：token 只存在网关进程内存里。

## 离线可验

`node tools/verify-im.mjs` 用本地 mock 平台跑完 42 项，不需要任何真实凭据。

## 邮件订阅

在自己的网关配置里填已经验证的发件地址与同意接收通知的邮箱。每个邮箱可以订阅
`review-requested`、`review-returned` 或 `handoff-closed`。服务器从
`HANDOFF_EMAIL_API_KEY` 读取 Resend 密钥。调用已鉴权的 `POST /im/notify`，正文如
`{"channel":"email","event":"review-requested"}`。网关只读取配置指定的交接包，
并核对状态与订阅事件一致后才发信。请把 `baseUrl` 设为评审者可以打开的工作台地址。
邮件只含包号、待办数和工作台链接。
失败时可在邮件服务的幂等窗口内重试同一事件，发信请求带收件人级幂等键。
收件人不再需要提醒时，从网关配置中移除对应订阅。

公开网页可生成邮件草稿。后台订阅由自行运行的网关发送。
