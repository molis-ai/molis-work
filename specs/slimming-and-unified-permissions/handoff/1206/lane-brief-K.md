# 113 收尾泳道 K：宿主、AI 运行时、桌面与 Coding（Mode C，单写手）

- 分支：`pnpm worktree:new 113-k --from origin/batch/113-final`，PR 目标 `batch/113-final`，1 个 PR、按步骤分提交。
- 先读：交接第三节 K、第十节、第十一节；`1206/handoff-K-1206b.md`；`1206/k-113-6-*.md`；`1206/d-blind-hotpath-audit-1206.md`。

## 输入
- 公共分支已含 B-02、B-14＋B-04（改了 kernel，由 113 收尾关口全量覆盖）、B-10＋B-03③、3b 打包动作。
- 半成品 `k/113-wip-1206`@aa9fee31d3（B-09 去轮询改走外壳事件流、B-12 OAuth 回调与连接卡），能编译，多项安全测试没跑。

## 独占写目录
- `horizontal/agent-host/`、`packages/kernel/`、`horizontal/runtime-host/`、`horizontal/connector-host/`、`horizontal/automation-recommender/`、`modules/shelf/`、`apps/desktop/`、`apps/cli/`、`apps/local-host/src/` 里除枢纽文件与 P 的 mcp/computer 外的宿主文件；创作台的打包按钮页面。
- 枢纽文件改动交给 X 泳道。

## 交付（按顺序）
0. 用户 12-06：错过的定时任务「不补」——删平台 7 天补跑窗口 RUN_MISSED_KEPT_MS 及相关逻辑测试（独占 `horizontal/scheduler/`）；AI 记忆上限「现在换包放开」——在上游 molis-prologue 放开 16 条/1000 字/200 字上限，合进上游 main 后按具名提交换 `vendor/prologue-sdk/`（带 sha256 与 provenance；换包前把上游提交号报用户确认），T2 全量覆盖。B-09、B-10、B-12、依赖不挡下游按推荐项落地。
1. 先查 coding-git-handoff、coding-inputs、code-incremental 日志里的 `index_update_failed actions.forbidden`（疑似权限回归，查清归属，涉及权限服务的交 P）。
2. 摸底全量 K 的红（cli-protocol、web-route-table、context-ledger 换 Feed 现行分页、knowledge-round-fact、coding-product-http）；第二轮新红（automation 推荐与采纳、assistant-methods、cognia-runtime、cross-device-launcher、prompt-registration、schedule-one-off-tasks 等）；plugin-trust-view 缺导出、plugin-lifecycle 的 listGrants 调用方身份。
3. 并 `k/113-wip-1206`：补跑没跑的安全测试，S-web-sessions、S-return-trip 记录改动单列。
4. 3b 页面按钮与 `sandbox_preview`；4096 令牌上限改由 prologue-run 传模型窗口；sessions 理由 120 字/证据 4 条与入门资料 20 分钟时钟按决定 70 交给插件；权限矩阵单测；两张总览表合一（等 X 迁库，可栈在 X 分支上）。

## 验收（≤3）
1. T1 全过；疑似权限回归给出结论并修好。
2. 付费 AI 结果只有取消、撤权、停用、解绑才丢；C-09 撤权后零业务写入的拒绝测试全绿。
3. 交接第五节 9～12 项按用户裁定落地；S- 变动在 PR 正文单列。
