# QA 证据

`docs/qa/` 存放历史 QA 证据与逐轮委托验收记录，不是实时验收总账（当前待办以 [统一待办](../../specs/BACKLOG.md) 为准，已移除项见[墓碑](../backlog-removed.md)）。

## 逐轮委托验收与专题核查

- `2026-12-30/`：
  - [118-6 连续两期实操](2026-12-30/two-issues.md)：同一类工作接着做第二期，哪里接不上、怎么修好的。
  - [118-6 更新来源要不要批准](2026-12-30/source-approvals.md)：原来为什么逐个问，现在为什么不问。
- `2026-12-29/`：
  - [第十轮委托验收进度](2026-12-29/tenth-pass.md)：2026-12-29 暂停；复核第九轮留下的 41 项（7 项优先代验），逐项登记当前进度。
- `2026-12-28/`：
  - [第九轮验收](2026-12-28/ninth-pass.md)：复验 44 项，移出 3 项、保留 41 项。
- `2026-12-27/`：
  - [第八轮待验收事项复查](2026-12-27/eighth-pass.md)：复验 57 项，移出 13 项、保留 44 项。
- `2026-12-26/`：
  - [第七轮验收记录](2026-12-26/seventh-pass.md) · [第六轮复验](2026-12-26/sixth-pass.md) · [第五轮委托验收](2026-12-26/fifth-pass.md) · [第四轮委托验收](2026-12-26/fourth-pass.md) · [第三轮委托验收](2026-12-26/third-pass.md) · [第二轮委托验收](2026-12-26/second-pass.md) · [首轮委托验收](2026-12-26/backlog-acceptance.md)
  - [BL-988 · R-01 历史对照](2026-12-26/historical-checks.md)
- `2026-12-12/`：
  - [双字段集合合同下的团队同步实测](2026-12-12/team-sync.md)

## 历史截图

- [2026-12-26 第一至第五轮的 20 张截图](https://github.com/molis-ai/molis-work/tree/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/qa/2026-12-26)随当时的验收记录保存在 Git 历史里。各轮正文的图片链接指向同一提交，便于对照修复前后的表现。离线取图可用 `git show 28912ab82a:docs/qa/2026-12-26/qa5-project-home.png > /tmp/qa5-project-home.png`。
- 当前工作台界面见[产品介绍](../../README.zh.md#现在的工作台)。

- `bug-revalidation/2026-08-30/`：原 36 张早期复验截图（对应已移入 Git 历史 `a45ddf09fc` 的 0.1.x Bug 卡台账与总览）已移出当前工作树，保留在 Git 历史（可用 `git ls-tree -r --name-only a45ddf09fc -- docs/qa/bug-revalidation/2026-08-30` 与 `git show a45ddf09fc:<path>` 取回）；卡片原状态截至 2026-08-31，后续以 `specs/`、`docs/reviews/` 与 [统一待办](../../specs/BACKLOG.md) 为准。
- 新增 QA 证据按日期建子目录；能在测试里断言的结论不只用截图证明。
