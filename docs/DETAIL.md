# 实验接力（Lab handoff）

提交实验结果和证据，留待复核的事项，请合作者逐项复核并导出回执。

## 功能

- `handoff_init`：按 spec 生成一份交接包，条目自动编号（`P-01`、`R-01`、`EV-01`、`REQ-01`）。
- `handoff_status`：读出待复核项、已有决策、超差项、主证据与最新记录。
- `handoff_verify`：离线校验整包哈希、条目签名、稳定 ID 唯一性与引用完整性。
- `handoff_review`：复核人一次署名多条决策，`measured` 会按容差重算偏差；判"一致"但数值超差时会记成"超差"。
- `handoff_comment`：追加署名评论；`kind: "ack"` 表示提交方确认收尾。
- `handoff_export`：重新封印并导出 JSON，可同时导出 Markdown 简报。
- `handoff_diff`：比较两份包，列出新增/修改的 ID 与新记录。
- `handoff_share`：预览消息卡片。已配置消息网关时，可以指定平台和收件人，请网关发出。
- `handoff_cloud`：检查私有交接仓库，列出、拉取或推送交接包。

随插件注册 `lab-handoff` Skill，说明两人接力时的调用顺序与硬约定（只追加、不手填偏差、署名用真实显示名）。

## 用法

1. 提交方导出交接包（插件 `handoff_init`/`handoff_export`，或本地工作台 `web/index.html` 的「导出」）。
2. 把 JSON 交给复核方（邮件、U 盘、任何文件通道）。
3. 复核方：`handoff_status` 看清待办 → `handoff_review` 逐项给 `{requestId, verdict, measured, note}`。
4. `handoff_export` 导出回执（`prev` 指向原包 ID），再发回提交方。
5. 任一方可用 `handoff_verify` 复核完整性，`handoff_diff` 看变化，`handoff_comment` 追加说明或确认收尾。

包内条目 ID 导入导出后不重编号；条目签名与整包 sha256 都能离线重算，改一个字节就会被 `handoff_verify` 报出来。

## 应用配置

只通过文件传交接包时，网关和 GitHub 都可以留空。保存只写入本机配置。
可请 DSH 助手以 `handoff_cloud` 的 `check` 检查选定分支与目录能否读取，写入以实际推送结果为准。
测试消息需要先指定收件人，收到提醒后才能判断送达。

在插件详情里选择 lab-handoff 组件的「配置」，填写消息网关、共享密钥或 GitHub 私有仓库。
同一台电脑上运行网关时，用「填入本机网关」带入默认地址。粘贴 GitHub 仓库链接会自动识别所有者和仓库名，
分支和目录可展开修改。已设置的地址会自动显示，令牌输入栏不会回显已有值。
另附浏览器工作台 `web/index.html`，可以用来导入、复核和导出。

## 限制

- 签名用于**完整性**校验，不是密码学身份认证：能改内容的人也能重签。
- `handoff_review` 默认写回原文件；原内容不会丢失（记录是追加型的，且新包用 `prev` 指向旧版 ID），
  但需要保留旧文件时请显式传 `out`。
- 样例数据全部是虚构的演示材料，不代表任何真实实验结论。
