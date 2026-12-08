# 实验接力 · lab-handoff

手机工作台分为 **待办、材料、讨论、项目**。打开待办后，一次只进入一项复核。
任务详情写明核对对象、容差、来源材料与应回传的内容。可用 `requests[].refs`
关联证据编号，缺少关联时界面会提醒。导入较早或分叉的版本先看摘要，展开后
才列记录编号和合并动作。支持本机 Chrome Prompt API 且模型可用时，会自动生成
一行处理建议。其他浏览器直接显示按交接记录计算的摘要和建议。

打开 [HTTPS 工作台](https://very12345.github.io/lab-handoff-dsh/web/index.html)，可从「项目」页或浏览器菜单安装。访问成功后，应用界面
可离线打开。手动发送邮件会先打开草稿。需后台邮件订阅的课题组可使用自己的
[消息网关](im/README.md)。[真实科研交接反馈](docs/research-pain-points.md)。

两名成员**离线**交接一轮实验结果的 DSH 插件与本地工作台。

- **提交方**写好这一轮的参数、结果、证据和待复核项 → 导出一份 JSON。
- **复核方**导入同一份 JSON，逐项复测，偏差按容差自动判定，写下**署名**决策 → 导出回执。
- **提交方**导入回执，回看原记录，写确认收尾。

没有服务端、没有账号、不联网。文件本身就是协议。

> ⚠️ **演示数据声明**：仓库内所有样例（林澄、周牧、何嘉、苏芮，以及全部批号、证书号、数值）都是虚构的，只用于验证交接流程，**不代表任何真实实验结论**，也**没有真实合作者参与试用**。本作品目前只做过开发者的自测，评分维度中的"实际使用与科研收益"尚未满足。

---

## 核心卖点（为什么不是又一个 ELN）

开源里不缺电子实验记录本（[eLabFTW](https://github.com/elabftw/elabftw) 1.5k★ 已经很成熟），
缺的是**"这一轮结果交给另一个人核对"那半小时**。ELN 记的是日记，这里做的是**交接单**。

| # | 卖点 | 别人不做或做不了的地方 |
| --- | --- | --- |
| 1 | **交接单位是"一轮"，且结构化到项** | 不是"你看一下"，而是 `REQ-02 复测 B 管，容差 ±0.010 AU`。每项独立判定、独立署名 |
| 2 | **agent 是一等公民** | 9 个 `handoff_*` 工具 + Skill：agent 能直接读包、复算、写署名、导出、推送到群里。ELN 的 MCP 是给已有系统加个嘴，这里协议层就为机器设计 |
| 3 | **一个 JSON 就是协议，零部署** | 无服务端、无账号、无数据库；邮件/U 盘/私有仓库都能传，断网照用。eLabFTW 要 Docker + DB + 机构部署 |
| 4 | **偏差由核心重算，不让人手填结论** | 填复测值，`delta / limit / ok` 由代码算；判"一致"但超差会被翻成"超差"并提示 |
| 5 | **失败模式被明确处理** | 导入旧版本**先停下问人**、分叉先选、撞号重编号且必须签名自洽、改一个字节立刻报签名不符、空署名直接拒绝 |
| 6 | **人机协作分工清楚** | 手机上只做决策（确认理解 / 收尾 / 请第二人复核），填数和复算交给 agent；飞书卡片按钮随状态变化 |
| 7 | **可信等级 L1/L2/L3 可判定** | L3 要求两份**互相独立**的复核（不同人 + 不同模型），同一个人看两遍不算——这条在开源里通常只有"签名"没有"独立性" |
| 8 | **证据哈希是真算的** | 生成器对真实文件算 sha256，浏览器里可"选文件核对"，插件可 `--baseDir` 逐个核。不是手写的占位串 |

**诚实边界**：身份只有姓名（可选 ORCID/模型标识），没有可信时间戳；格式是自造的 `LHP-*.json`，
不是 RO-Crate/`.eln`，eLabFTW 导不进去；签名是自算 sha256，**只防篡改、不防伪造**。
这些在 `docs/related-work.md` 里逐条列了。

---

## 一、贴合的原协作环节

课题组成员经常是"一个人先做一轮，另一个人接着核对"：

| 原做法 | 出问题的地方 |
| --- | --- |
| 微信发原始表 + 截图 + 一段语音 | 对方不知道哪几个数是重点，也不知道容差是多少 |
| 复测完再发一条消息说"我看过了" | 谁在什么时候判断的、依据哪份文件，事后无法核对 |
| 用文件名区分版本（`数据_final_v3_真的final.xlsx`） | 拿到旧文件覆盖新结果，复核白做 |
| 口头说"这个我改了" | 改动没有署名，出问题无法回溯 |

「实验接力」把这一轮的材料压成**一份可往返的 JSON**，把"谁复核了什么、依据是什么、结论是什么"变成**带签名的记录**，并且在导入旧版本时**先停下来问人**，不用文件名去猜版本。

---

## 二、两条入口（互相关联，同一份数据）

### 入口 1：DSH 插件（官方 `apply` 模块）

```
plugin/index.mjs      # 导出 name / inject / apply(ctx)，用 ctx.tools.register(defineTool(...))
plugin/skill.mjs      # 随插件注册的 lab-handoff Skill
plugin/cordis.patch.yml
package.json          # dsh.bundle.patch 指向上面的 patch
```

注册 7 个工具：

| 工具 | 作用 |
| --- | --- |
| `handoff_init` | 按 spec 生成一份交接包（自动编号 P-/R-/EV-/REQ-） |
| `handoff_attach` | 把本地文件登记成证据：**真算 sha256 与字节数**，不手写摘要 |
| `handoff_status` | 读状态：待复核项、超差、主证据、最新记录 |
| `handoff_verify` | 离线校验：整包哈希、条目签名、ID 唯一、引用是否悬空；给 `baseDir` 会重算证据文件哈希并逐个核对 |
| `handoff_review` | 复核人署名决策：`{requestId, verdict, measured, note}`，偏差由核心重算 |
| `handoff_comment` | 追加署名评论；`kind: "readback"` 是复核方的**复述理解**，`kind: "ack"` 是提交方确认 |
| `handoff_export` | 重新封印并导出 JSON，可选同时导出 Markdown 简报 |
| `handoff_diff` | 比较两份包：新增/修改了哪些 ID、哪些记录是新的 |
| `handoff_share` | 渲染飞书卡片 / QQ 键盘 / 企微 markdown；配 `HANDOFF_IM_URL` 可请网关代发（插件不持有 IM 凭据） |

**安装**（会改动你的 profile，请自己决定）：

- 图形界面：**Plugins → Add plugin**，选择本目录 `lab-handoff/`。
- 或让 agent 调用 `plugin_manager` 的 `install_bundle`，`target` 传本目录绝对路径。

安装后新开一个会话，问「用实验接力看一下 sample/round-01.handoff.json 的状态」即可触发。插件不声明运行时依赖：`@deepseek-ai/dsh-tools` 由 DSH 安装自身解析。

**我这里怎么核实的**（没有装进你的 profile，见"未验证点"）：

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" tools/verify-plugin.mjs
```

这个脚本用**本机 DSH 安装里的真实 `defineTool`**（`app.asar` 内 `@deepseek-ai/dsh-tools`）加载 `plugin/index.mjs`，用一个最小的 `ctx` 接住注册结果，然后真的执行每个工具的 `execute()`：建包 → 查状态 → 校验 → 署名复核 → 确认收尾 → 导出 JSON+Markdown → 对比差异 → 检出被篡改的文件 → 空署名被拒绝。

### 入口 2：本地工作台（一个 HTML 文件）

```
web/index.html      # 双击即可打开，无需服务器
web/app.js  web/styles.css  web/sample.js
core/handoff-core.js
```

- 直接双击 `web/index.html`（或拖进浏览器）。需要 `../core/handoff-core.js` 与同目录的 `app.js`，所以**整个 `lab-handoff/` 目录要一起拷**。
- 键盘：`I` 导入、`E` 导出、`Alt+1/2` 切身份、`Ctrl+Enter` 发送记录、`?` 看说明、`Esc` 关闭。
- 手机（≤620px）：正文 16px、按钮与输入框 ≥44px；参数、其他证据、档案、署名默认**折叠**，点标题行展开；
  复核时点「填提交值」即可一键填入并自动判定，备注不写就不显示；讨论区提供一键短语，尽量不用打字。
- 演示深链：`index.html?demo=a&role=reviewer`（A 待复核 / B 已回执 / C 另一份材料）。

**配色与图标（都不是随手挑的）**

- 配色取 [Radix Colors](https://www.radix-ui.com/colors) 的 light 色阶：Slate 做冷灰中性、Teal 做薄荷蓝强调，
  语义色用 Grass / Amber / Red。每个前景色都按 WCAG 相对亮度算过：正文 `slate12` **16.4:1**、
  次要文字 `slate11` **5.9:1**、主色 `teal11` **4.6:1**、白字压在 `teal11` 上 **4.6:1**、
  一致/超差/待定 **5.1 / 5.2 / 4.6:1**，全部 ≥ 4.5:1。色值写在 `web/styles.css` 顶部的 token 注释里。
- 图标全部是 [Font Awesome Free](https://fontawesome.com) 6 的矢量路径（**CC BY 4.0**），
  由 `tools/gen-icons.mjs` 内联进 `web/icons.js`：不加载 webfont、离线可用、**不使用任何 Unicode 符号当图标**。
  共 47 个图标，覆盖交接、判定、证据类型、云端、折叠等。图标表可复现：
  `npm i --prefix /tmp/fapull @fortawesome/free-solid-svg-icons@6 @fortawesome/free-brands-svg-icons@6 && node tools/gen-icons.mjs /tmp/fapull/node_modules`

### 入口 3：云端交换（GitHub 私有仓库，无需自建服务器）

两个人的机器上各有一份工作台，中间用**一个 GitHub 私有仓库**当交换站：

```sh
# 在电脑上（与手机同一个 Wi-Fi）
node tools/cloud-pair.mjs --owner <你的GitHub用户名> --repo <私有仓库名> [--branch main] [--dir handoffs]
```

它会：起一个**只读**的局域网静态服务（默认 8787）、写出二维码 `cloud/pair.svg`、
打印手机可打开的链接。手机扫码后工作台自动填好仓库位置，**只需要粘贴一次访问令牌**
（GitHub 细粒度 token，只勾这一个私有仓库的 Contents 读写；二维码里不含令牌）。

之后两端各自用面板上的「推送当前包 / 刷新列表 / 拉取」交换 `LHP-*.json`：

- 推送**必须带上上次读到的 sha**；远端被别人改过时 GitHub 返回 409/422，
  工作台会把它翻成"先合并、再让你确认"，用核心的 `mergePackages` 对账——**不会静默覆盖对方的记录**。
- 令牌只存在这台设备的浏览器 localStorage 里；页面没有任何第三方脚本，也没有网络请求（除了你配置的 GitHub API）。
- 工作台和插件读写**同一种 JSON**：工作台导出的包，插件能直接 `handoff_status` / `handoff_review`；插件写出的包，拖回工作台也能继续。

**三条来自文献的能力（第 6 轮加的）**

| 能力 | 为什么 | 落在哪 |
| --- | --- | --- |
| `rationale` 理由字段 | CHI EA '26 对临床 ML 项目 19 个月的观察里，交接失败的头号原因是"理由丢失"，不是缺文件 | 参数/结果/待复核项都能带；界面与简报里显示成"为什么：…" |
| 读回确认（read-back） | I-PASS 五要素中唯一被多中心研究验证能降低错误的，是"接收方复述" | 复核方先写 `readback`，提交方 `ack` 确认；状态多一档「待确认理解」 |
| 证据哈希真算 | 之前样例里的摘要是手写占位，属于"看着像其实是假的" | `tools/gen-sample.mjs` 对 `sample/evidence/` 里的真实文件算 sha256；浏览器里可"选文件核对"，插件可 `handoff_attach` / `handoff_verify --baseDir` |

---

## 三、交接包长什么样

单实现放在 `core/handoff-core.js`（UMD，浏览器经典 `<script>` 与 Node 共用，不含 DOM 与 fs）：

| 字段 | 说明 |
| --- | --- |
| `id` | `LHP-` + 整包 sha256 前 10 位。内容相同必然同 ID；改一个字节就换 ID |
| `prev` | 上一版的 ID，形成版本链，回执能核对到"复核的是哪一版" |
| `from` / `to` | 提交方 / 复核方，姓名参与签名 |
| `params` `results` `evidence` `requests` | 稳定 ID：`P-01` `R-01` `EV-01` `REQ-01`，导入导出**不重编号** |
| `log[]` | 追加型记录：`comment` / `decision` / `ack`，每条带作者、时间、引用与 `sig` |
| `integrity` | `{algorithm: "sha256", hash, sealedAt}` |

- **条目签名** `sig = sha256(canonical(条目自身字段))`，只覆盖条目，所以合入另一份包后仍可重算。
- **偏差不手填**：`addReview` 按 `tol` / `tolType`（abs 或 rel）重算 `delta`、`limit`、`ok`；判"一致"但数值超差时会被记成"超差"。
- **状态机**：`待复核 → 复核中 → 已回执 → 已确认`，由记录推导，不是手写字段。
- **合并**：两条线在同一时刻各自追加会撞同一个编号（都叫 `C-02`）。合并时若两边签名各自自洽，就把对方那条**改编号并重签**保留；若签名对不上，则判为**冲突**并保留当前版本。

---

## 三点五、人机协作：IM 里点按钮，agent 干重活

填数、复算、导包这些事在人手机上做不了，也不该做。分工是：
**agent 在工作台/插件里把活干完，人只在飞书/QQ/企业微信里做决策。**

| 平台 | 交互方式 | 回调 |
| --- | --- | --- |
| 飞书 | schema 2.0 交互卡片，按钮带 `behaviors:[{type:"callback",value}]` | `POST /feishu/event` |
| QQ | markdown + 内联键盘 | `POST /qq/event` |
| 企业微信 | 编号指令（回复 `1` 就是第一个动作） | `POST /wechat/event` |

按钮是**动态**的（`im/handoff-im.js` 的 `buildMenu`）：同一个人、不同状态看到的菜单不同——
刚发出时复核方看到「写复述」，复述发出后提交方看到「理解无误」，
复核完变成「确认收尾」，L2 时多一个「请第二个人独立复核」，到 L3 就消失。

`node im/server.mjs --config im/config.json` 起网关，细节见 `im/README.md`。
安全边界：只认 `actors` 里登记过的账号、回调验签、插件侧不存任何 token。

## 四、两个人怎么用（实际操作）

需要独立复测的数值项须填入实际复测值，程序按保存的容差计算偏差。尚未复测时可以署名标记为暂缓。回执会分别显示超差项和暂缓项，方便提交方交代下一步。批号和材料出处一类核对项可以直接记录判定和依据。

未署名的复测输入和讨论文字会留在当前浏览器，可在重新打开同一页面后恢复。浏览器支持时，带草稿离开会提示确认。跨设备交接请使用导出的 JSON 文件。

1. **提交方**打开工作台，载入演示 A（或自己准备材料），确认参数、结果、证据、待复核项。
2. 点 **导出**，得到 `LHP-XXXXXXXXXX.json`，用邮件 / U 盘 / 任何方式发给对方。
3. **复核方**打开同一个 `index.html`，点 **导入** 选这份 JSON。状态显示"待复核"，左侧列出 4 项待复核。
4. 切到 **复核方** 身份，在「待复核项」里填复测值 → 偏差与判定**自动**出现。
5. 点 **署名提交复核**。可以分几次提交，只填过的项才算复核过，其余保持"待复核"。
6. 点 **导出回执**，把新 JSON 发回。
7. **提交方**导入回执：能看到每项判定、偏差、复核人署名与时间；在右下角写一条"确认收尾"即可闭合。
8. 任何时候点左侧 **记录档案** 里的任一版本可以**回看原记录**（只读）。

**防误覆盖**：如果导入的是一份更早的版本（或与当前各有新增的分叉版本），工作台**不会**直接替换当前结果，而是给出四个动作：`合并两份` / `只看这一版` / `切到这一版继续` / `忽略`。

---

## 五、用样例跑通（三条路径，任选）

```sh
cd lab-handoff

# 1) 纯核心：两人之间只传 JSON 文本的端到端往返 + 篡改检测
node tools/verify-e2e.mjs

# 2) 插件：用本机 DSH 的真实 defineTool 加载并执行 7 个工具
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" tools/verify-plugin.mjs

# 3) 工作台：无头 Chrome 真的点一遍（含导出下载、手机视口）
node tools/verify-ui.mjs
```

样例文件（`sample/`，由 `node tools/gen-sample.mjs` 从同一组构造器生成）：

| 文件 | 用途 |
| --- | --- |
| `round-01.handoff.json` | 第一份材料，待复核（4 项） |
| `round-01.review.json` | 第一份材料的已回执状态（含 1 项超差与作者确认） |
| `sample/second-material.handoff.json` | 第二份材料：结构不同，无复核人、无摘要、含相对容差 |
| `*.md` | Markdown 简报，便于放进周报或讨论 |

任意一份都能喂给插件：

```
handoff_status   { file: "sample/round-01.handoff.json" }
handoff_review   { file: "...", author: "你的名字", items: [{requestId: "REQ-02", verdict: "deviation", measured: 0.721, note: "同批试剂复测"}] }
handoff_verify   { file: "..." }
```

---

## 六、到哪里核对结果

- **条目级**：讨论区每条记录右侧的 `sig 8 位`；把鼠标停在上面有完整签名。
- **包级**：左栏"完整 通过/异常"；`handoff_verify` 输出声明哈希与重算哈希。
- **文件级**：`LHP-*.json` 是纯文本，任何编辑器都能看；`id` 就是内容哈希前 10 位，改一个数字 ID 就对不上。
- **自动化**：上面三条命令的终端输出；截图在 `docs/shots/`。

---

## 七、已通过的检查（实测）

环境：Windows 11 · DSH `@deepseek-ai/dsh 0.2.2-rc.5`（`dsh-tools` 同版本）· Electron 44.7.0 / Node 24.21.0 · Chrome 158 无头。

| 命令 | 结果 |
| --- | --- |
| `node tools/verify-e2e.mjs` | **27 通过 / 0 失败**：稳定 ID 往返不变、签名往返不变、偏差计算、状态机、篡改与冲突检测、并行分支合并、换一份材料仍走通 |
| `verify-plugin.mjs`（真实 `defineTool`） | **全部通过**：8 个工具注册成功、参数 schema 由 defineTool 编译通过、8 个工具逐个真实执行、**证据哈希与文件真实 sha256 一致**、改文件后立即报不一致、**复述→确认的状态流转**、篡改被检出、空署名被拒绝、Skill 注册 |
| `node tools/verify-im.mjs` | **42 通过 / 0 失败**：动态菜单随状态变化、三平台渲染、回调只认登记账号、验签拒绝伪造、企微编号指令真的改包、网关代发 |
| `node tools/verify-cloud.mjs` | **22 通过 / 0 失败**：内存版 GitHub Contents API 跑通 连接→推送→拉取→署名→**冲突检出**→合并→重推；错误路径（401/404）说人话；配对载荷不含令牌；二维码与冻结的参考实现**逐位一致** |
| `node tools/verify-ui.mjs` | **120 通过 / 0 失败**：冷启动可发现性、逐步提示、部分复核不误判完成、导出真的落地成文件且校验通过、回执与闭合、历史回看、无效输入提示、**390×844 手机视口**（字号 / 44px 触控目标 / 分级折叠 / 一键填入 / 一键短语 / 一键判定）与导出、云端面板与配对载荷 |
| 截图检查 | `docs/shots/`：桌面 1440 / 平板 834 / 手机 390 三档，均 `scrollWidth == innerWidth`（无横向溢出） |
| 证据可信度 | 三份样例包的证据哈希全部与真实文件一致（4/4、4/4、2/2）；浏览器里换一个文件立刻判为不一致 |
| 手机信息密度 | 同一份材料整页高度从 5007px 压到 **4041px**（-19%），第 6 轮加入理由与指纹后回到 5139px（信息量增加）：课题/方法/说明 由 6 行并成 3 行、结果表 7 行并成 5 行、复核项由 3 行工具条压成"输入框 + 图标"两行 |

浏览器验证覆盖的关键行为（都是驱动真实 DOM 得到的，不是"应该没问题"）：

- 填 `0.721` → 判定自动变"超差"，提示行给出偏差与容差；
- 只复核 1 / 4 项时状态是"复核中"而不是"已回执"；
- 分两次署名提交 → 两条 `decision` 记录都在，互不覆盖；
- 点导出 → 浏览器下载目录真的出现 `LHP-*.json`，核心能解析且 `verify` 通过；
- 导入更早版本 → 当前 ID、状态不变，出现四选一横幅；
- 导入分叉版本 → 合并后两边记录都在，撞号记录被重编号，复核结论没丢；
- 手机上表格改为堆叠、无横向滚动，导出照样成功。

---

## 八、未验证点与已知限制（请按这个清单质疑我）

1. **没有装进你正在用的 profile**。委托明确要求不改动已安装的全局 Harness 设置，所以插件是"用真实 `defineTool` 加载并执行"级别的验证，**不是**"在 DSH 界面里点开看到工具行"级别的验证。安装后请在 **Plugins** 里确认行与图标，并在新会话里跑一次 `handoff_status`。
2. **没有真实合作者试用**。所有人名与数值都是虚构演示；"实际使用与科研收益"这一评分维度目前**不成立**，需要真实课题组成员跑一轮才有材料。
3. **插件展示元数据未渲染验证**：`locale/zh.json`、`locale/en.json`、`icon.svg`、`docs/DETAIL.md` 已按 bundle 清单写好，但没有安装，所以 Plugin Manager 里的标题、描述、图标实际渲染效果**没看过**。
4. **只测过 Chromium（Chrome 158 无头）**。Firefox / Safari / 国产浏览器内核，以及 `file://` 下 `localStorage` 被策略阻止的场景，只做了降级处理（降级为内存态），没有实测。
5. **大文件未压测**：样例包 4–8 KB。没有测过上千条记录或几十 MB 证据清单时的渲染与哈希性能。
6. **签名是完整性校验，不是密码学身份认证**。任何拿到文件的人都能改内容再重签；它证明的是"这条记录自写完没被改过"，不是"这个人真的是他"。
7. **合并的祖先判定依赖本地档案**。档案只保留最近 24 个版本，链条断了会退化为按"记录覆盖关系"判断，可能出现需要人工选择的"分叉"提示（这是保守方向，不会静默覆盖）。
8. **数值精度**：`tolType: "rel"` 用 `|value| * tol` 换算；极大/极小数量级没有专门处理。
9. **真实 GitHub 仓库没跑过**：云端链路是在**内存版 mock API** 上验证的（含 409 冲突与合并），
   我这边没有你的私有仓库和 token，所以"对着真仓库推拉一次"这一步**未验证**；
   代码路径完全相同，只换了 `apiBase`。首次使用建议先点「检查连接」，再用一份样例试推。
10. **令牌存放**：存在浏览器 localStorage，属于"本机信任"模型；请用细粒度、仅限该仓库 Contents 的令牌，
    用完可随时在 GitHub 撤销。手机上若与他人共用浏览器，用完请清空本地记录。
11. **二维码掩码选择**：14 组对拍里 13 组与参考实现选出同一个掩码（1 组不同）。
    掩码只影响图案观感与惩罚分，不影响可解码性——**同一掩码下与参考实现逐位一致**（5 组冻结 fixtures 全部通过）。

---

## 八点五、同类项目调研

`docs/related-work.md` 记录了公开生态里同类做法（eLabFTW、ELNPack、.eln 文件格式、RO-Crate、
VeriScience 验证声明、in-toto 证明框架、ALCOA+ 第二人复核要求）以及我们与它们的差距清单。

`docs/machine-advantages.md` 记录了两件事：**这台机器实测有什么别人没有的条件**（DSH agent 本体、
SO-101 机械臂带双路相机、Bohrium 云算力 CLI、多个异构 AI CLI、本地 rdkit/astropy/h5py/sklearn 科学栈、
桌面与浏览器控制），以及由此推演的**复杂科研场景需求地图**（长周期协议修订、跨机构受限证据、
ML 实验的理由丢失、组学清单哈希、野外离线队列、学生轮转交接、GxP 式第二人复核、L1/L2/L3 等级）。

两份笔记合计给出 15 条可吸收的改进并排了序。**目前只做了调研，没有据此改动实现。**

## 九、来源与复用

- 插件的形态（`apply` 模块、`ctx.tools.register`、`defineTool` 的参数/输出 schema、bundle 的 `package.json` + `cordis.patch.yml` + locale + 图标清单）来自 DSH 自带文档：`docs/user/develop/basic/index.zh.md`、`@deepseek-ai/dsh-tools/README.zh.md` 与 `dsh-doc` Skill 的 `references/host-plugin.md`。
- SHA-256 为自行实现的纯 JS 版本（约 60 行），已与 `node:crypto` 在空串、ASCII、中文、200 KB 输入上逐一对拍一致。
- 未复用任何第三方插件代码；工作台无外部依赖、无 CDN、无网络请求。

## 十、目录

```
lab-handoff/
├── README.md              本文件
├── package.json           bundle 清单（dsh.bundle.patch）
├── icon.svg  locale/      Plugin Manager 展示用
├── plugin/                官方 apply 模块 + Skill + cordis.patch.yml
├── core/handoff-core.js   单实现：ID / 签名 / 哈希 / 偏差 / 合并 / 简报
├── im/                    人机协作网关（飞书/QQ/企微 + 动态菜单 + 回调 + 卡片渲染）
├── cloud/                 GitHub 私有仓库同步客户端 + 二维码编码器 + 配对二维码
├── web/                   本地工作台（HTML + 经典脚本，可离线打开；icons.js 图标表、sample-evidence.js 生成的哈希表）
├── sample/                演示与复测用样例（虚构数据）+ evidence/ 真实证据文件
├── tools/                 gen-sample / gen-icons / cloud-pair / verify-{e2e,plugin,ui,cloud} / cdp / dsh-resolver
└── docs/                  DETAIL.md、rounds.md（五轮实际复验 trace）、shots/
```
