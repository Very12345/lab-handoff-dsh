# 同类项目调研（2026-12 学习笔记）

目的：看看公开生态里，"两个人交接一轮实验结果并留签署记录"这件事已经有哪些成熟做法，
哪些可以直接吸收、哪些是我们刻意做轻的。结论按"我们能学到什么"组织，不是项目清单罗列。

---

## 一、电子实验记录本（ELN）——我们做的是它们的一个子功能

| 项目 | 是什么 | 和我们相关的点 |
| --- | --- | --- |
| [eLabFTW](https://github.com/elabftw/elabftw)（1.5k★，AGPL，有 JOSS 论文） | 面向课题组的开源 ELN，按机构部署，浏览器访问 | 有**可信时间戳**与**区块链时间戳**、审计日志、REST API、细粒度权限；生态里已有一堆 **MCP server** 把 ELN 接给 AI 客户端——和我们把能力接进 DSH 是同一个思路 |
| [ELNPack](https://github.com/Athemis/ELNPack) | 把一次实验（Markdown + 附件）导出成 `.eln` 归档 | 附件按 **SHA-256 去重**，且**保存前重新哈希**，用来发现"选完文件到导出之间被改动"——我们目前的证据摘要还是手填的 |
| [.eln 文件格式](https://the.elnconsortium.org/specification/)（[TheELNConsortium/TheELNFileFormat](https://github.com/TheELNConsortium/TheELNFileFormat)） | ELN 厂商联盟定的交换格式：**一个 ZIP 包着的 RO-Crate**，媒体类型 `application/vnd.eln+zip` | 多个 ELN 互相导入导出都走它（如 `any2eln`）；我们的 `LHP-*.json` 是自造格式，别的工具读不了 |

**可借鉴**：导出前把证据哈希真算一遍；格式上往 `.eln`/RO-Crate 靠，就能被现成 ELN 直接吃进去。

---

## 二、科研数据打包规范——"一份 JSON 就是协议"这件事有标准答案

| 规范 | 是什么 | 和我们相关的点 |
| --- | --- | --- |
| [RO-Crate](https://www.researchobject.org/ro-crate/) | 轻量地把"数据 + 元数据"打成一个包（JSON-LD 描述 + 文件），社区标准 | 题面里 PERIKLES 那个例子的主场 [OME/OMERO](https://www.researchobject.org/ro-crate/ome) 就在用；WorkflowHub、nf-prov、LDaCA 也在用。[ELN 场景](https://www.researchobject.org/ro-crate/eln)有专门章节 |
| [VeriScience Research Pack Profile](https://github.com/veriscience/vro)（RO-Crate 1.2 扩展，工作草案 v0.2） | 给"经过人工验证的科研证据"定打包格式，供健康 AI 训练与审计用 | 三个直接对得上的设计：**验证声明要绑 ORCID/ROR 身份**、要声明**利益冲突（COI）**、分 **L1/L2/L3 符合性等级**（L3 = ≥2 份独立验证 + 密码学签名）；还配了 JSON Schema，用 `check-jsonschema` 就能校验 |

**可借鉴**：身份不要停在"自由文本姓名"；把"这份交接可信到什么程度"表达成一个等级；
格式配一份 JSON Schema，别人才能用现成工具验证我们的包。

---

## 三、签名与证明的工业做法——我们的"条目签名"是它的简化版

[in-toto Attestation Framework](https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md) 把一份证明分三层：

1. **Statement**：`subject`（被证明的东西，**靠 digest 绑定**）+ `predicateType` + `predicate`（声明内容）
2. **Predicate**：具体声明（比如 SLSA 的来源信息）
3. **Envelope**：序列化 + **数字签名**（DSSE）

我们现在的做法是把这三层揉进一条 `log`：正文、判定、签名都在同一个对象里，签名只覆盖自己。
好处是极简、`handoff_verify` 一个人就能读；代价是**同一条记录不能让两个人都签**，
也无法表达"我证明的是这份 `LHP-xxx` 的这份判定"。

**可借鉴**：把条目拆成 `subject`（绑 digest）+ `predicate`（判定）+ `signatures[]`（可多方），
签名就从"防篡改"升级成"可累积的联署"。Sigstore/SLSA 那套无密钥签名是更远的目标。

---

## 四、法规侧对"第二人复核"的硬要求——直接决定字段该有什么

- **ALCOA+**（[MHRA GxP 数据完整性指南](https://assets.publishing.service.gov.uk/government/uploads/system/uploads/attachment_data/file/687246/MHRA_GxP_data_integrity_guide_March_edited_Final.pdf)、[WHO Annex 4](https://www.who.int/docs/default-source/medicines/norms-and-standards/guidelines/inspections/trs1033-annex4-guideline-on-data-integrity.pdf)）：
  记录要**可归属、清晰、同步、原始、准确**（外加完整、一致、持久、可得）。
- **第二人复核的范围**（[行业 SOP 示例](https://www.pharmaguideline.net/sop-on-data-integrity/)）：原始数据、计算过程、审计追踪、元数据、日志、仪器使用与校准状态、方法符合性；
  **复核人必须能看到原始数据，而不只是打印出来的汇总。**

**对照我们自己**：`attributable`（有署名 ✓）、`contemporaneous`（带时间 ✓，但本机时钟）、
`original`（证据引用原始文件 ✓ 且主证据置顶 ✓）、`accurate`（偏差由核心按容差重算 ✓）；
**缺**：审计追踪的完整性保证（本机时间可改）、仪器/校准状态这类复核项我们没有类型化。

---

## 五、离线合并：为什么我们没上 CRDT

Automerge / Yjs 这类本地优先方案解决的是"**同一份文档被两边并发编辑**"，
需要 CRDT 才能自动收敛。我们的语义不同：**记录只追加、不许改写**，
所以选了更简单也更贴合语义的策略——

- 撞号（两条线各自新写了 `C-02`）时，**只有两边签名都自洽才重新编号保留**；
- 签名对不上就判冲突、保留当前版本，绝不静默覆盖。

这比 CRDT 弱，但"记录不可改写"这条在科研记录场景里比"自动合并"更重要。

---

## 六、差距清单（诚实对照）

| 维度 | 我们的现状 | 成熟做法 | 差距性质 |
| --- | --- | --- | --- |
| 身份 | 自由文本姓名，姓名进哈希 | ORCID/ROR + COI 声明 | 无法证明"是他本人" |
| 时间 | 条目自带 ISO 时间（本机时钟） | RFC 3161 可信时间戳 / 链上锚定 | 时间可被本机改 |
| 签名 | 自算 sha256，谁都能重算 | DSSE 信封 + 无密钥签名 | 只证明没被改，不证明是谁 |
| 结构 | 一条 `log` 揉三层 | subject / predicate / envelope 分层 | 同一条记录不能多方联署 |
| 打包 | 自造 `LHP-*.json` | RO-Crate / `.eln` | 别的工具读不了 |
| 校验 | 自写 `handoff_verify` | JSON Schema + 现成校验器 | 第三方无法用标准工具验 |
| 分级 | 只有状态机（待复核/复核中/已回执/已确认） | L1/L2/L3 符合性等级 | 缺"可信到哪一级"的表达 |
| 证据完整性 | 引用 + 手填的摘要字符串 | 保存/导出前重新哈希 | 摘要不是算出来的 |
| 复核项覆盖 | 复测值 / 核对 / 判断 | 还含仪器校准状态、审计追踪、方法符合性 | 清单不够全 |

---

## 七、最值得吸收的 7 条（按性价比排序）

1. **证据摘要改成真算的**：导出时对每个本地证据文件算 sha256，导入时校验；现在是手写占位值。
   （来源：ELNPack 的"保存前重新哈希"）
2. **身份升级**：`person` 增加 `orcid`（没有就标 `local`）与 `coi` 字段。
   （来源：VeriScience 的 validation attestation）
3. **条目分层**：`subject`（digest）+ `predicate`（判定）+ `signatures[]`（可多方），
   为"两个人独立复核同一条"留位置。（来源：in-toto Statement/Envelope）
4. **符合性等级**：`L1 交接 / L2 已复核 / L3 双人独立复核`，在简报和界面上标出来。
   （来源：VeriScience）
5. **可选可信时间戳**：接一个 RFC 3161 TSA 给整包盖章；离线时退回本机时间并明确标"未锚定"。
   （来源：eLabFTW）
6. **把 ALCOA+ 的复核范围当待复核项模板**：补上"仪器校准状态""方法符合性""审计追踪"这类项。
   （来源：GxP 第二人复核范围）
7. **导出成 `.eln`/RO-Crate 兼容包**（进阶）：让 eLabFTW 等现成 ELN 能直接导入我们的交接包。
   （来源：ELN Consortium 的 .eln）

---

## 八、建议的落地顺序

- **先做 1、3、4**：改动集中在 `core/handoff-core.js`，不破坏现有格式（旧包仍可读），
  能明显加强"结果可靠"的说服力，而且每条都能写成自动化测试。
- **再做 6**：只是数据/模板层面的补充，成本低。
- **5 与 7 留作后续**：5 需要联网与 TSA 服务，7 需要对齐 RO-Crate 的 JSON-LD 结构，都属于"再来一轮"的量级。

> 说明：以上都是从公开文档读到的工程实践，不是要照搬整套 GxP 合规体系。
> 我们的场景是"课题组内部两人交接"，轻量优先；借的是**思路**，不是合规义务。
