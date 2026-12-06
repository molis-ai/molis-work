# 第 113 批统筹交接材料

> 状态：临时材料。2026-12-01 统筹换机器时入库，新统筹接手并核对完现状后即可整目录删除；它不是规范，规范以 [总规范](../spec.md) 和 [113 批次页](../../post-anticorruption-roadmap/reference/batches/113.md) 为准。

上一任统筹和各线会话在旧机器上互相传阅的笔记，原样搬来。内容是当时的现状、裁决流水和各线的交接说明；与规范冲突时以规范为准，与远端仓库的实际状态冲突时以远端为准。

## 从哪里读起

- **[coordinator-handoff-1206.md](coordinator-handoff-1206.md)：12-06 晚检查点版交接，最新，先读它**（第十节复查补记、第十一节按决定 85 的协作方式；四条泳道单 `1206/lane-brief-{X,P,B2,K}.md`）。接任提示词是 [coordinator-handoff-prompt-1206.md](coordinator-handoff-prompt-1206.md)。`1206/` 是当天各线检查点 `handoff-{X,P,B2,K}-1206b.md`、早前各线交接、两轮全量分拣 `fullsuite-triage-*.md`、写手报告与未提交改动的补丁。笔记里写的本机路径 `~/Library/Application Support/Claude/side-session-notes/local_cda38eb8-…/` 一律对应这里的 `1206/`。下面 12-04 及更早的材料只作背景。
- **[coordinator-handoff-1204.md](coordinator-handoff-1204.md)：12-04 夜第二次换机器的统筹交接，最新，先读它**（文末有现状快照与接手后的第一步）。`1204/` 是当天各线交接、清单、评审全文与方案的原件，`1204/coordinator-tools/` 是统筹用的脚本。下面两份是 12-01 第一次换机器时的，已过期，只作背景。
- [coordinator-handoff-prompt.md](coordinator-handoff-prompt.md)：交给新统筹会话的完整提示词（仓库与必读、用户规矩、开发模式、多会话模式、波次与硬顺序、两个仓库的现状、等用户的事、第一步）。
- [coordinator-pending-rulings.md](coordinator-pending-rulings.md)：裁决流水，标明哪些是用户原话、哪些是统筹按原则定的。

## 各线的文件

| 线 | 文件 |
| --- | --- |
| G 门禁与 CI | [G-line-gates-wave0.md](G-line-gates-wave0.md)、[G-line-user-questions.md](G-line-user-questions.md) |
| C 合同与机械窗口 | [c-line-w1d-w1e-draft.md](c-line-w1d-w1e-draft.md)、[c-line-w1c-gate-heads-up.md](c-line-w1c-gate-heads-up.md)、[c-line-contract-desk.md](c-line-contract-desk.md)、[c-line-upstream-hot-paths-draft.md](c-line-upstream-hot-paths-draft.md) |
| R 上游与换包 | [r-line-113-7-handoff.md](r-line-113-7-handoff.md)（最终交接）、[r-line-113-7-handoff.checkpoint-1.md](r-line-113-7-handoff.checkpoint-1.md)、[r-line-113-7-mapping.md](r-line-113-7-mapping.md)、[r-line-113-7-remaining.md](r-line-113-7-remaining.md)、[r-line-module-relax-audit.md](r-line-module-relax-audit.md)、[r-line-writer-brief.md](r-line-writer-brief.md)、[r-line-R4-04-design.md](r-line-R4-04-design.md)、[r-line-R4-20-design.md](r-line-R4-20-design.md)、[r-line-permission-port-draft.md](r-line-permission-port-draft.md)、[r-line-permission-port-final.md](r-line-permission-port-final.md)、[r-line-permission-port-pr2.md](r-line-permission-port-pr2.md)、[r1-work-swap-checklist.md](r1-work-swap-checklist.md)、[r1-integration-fixes.md](r1-integration-fixes.md) |
| U 界面定样 | [u-line-wave0-design.md](u-line-wave0-design.md)、[u-line-contract-requests.md](u-line-contract-requests.md) |
