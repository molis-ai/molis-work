# 113 收尾泳道 P：统一权限服务与调用主体（Mode C，单写手）

- 分支：`pnpm worktree:new 113-p --from origin/batch/113-final`（需要 X 的枢纽改动时 `--from` X 的泳道分支），PR 目标 `batch/113-final`，1 个 PR、按步骤分提交。
- 先读：交接第三节 P、第十节、第十一节；`1206/handoff-P-1206b.md`；`1206/handoff-C-1206.md`（actor_kind）。

## 输入
- P3a 已在公共分支（MCP 每空间一个开关、任务授权整删，5c77f81537）。
- 已定：一切授权经 UnifiedPermissionService，默认长期有效、行为即授权；外部 MCP 每空间一个开关（用户 12-06）。

## 独占写目录
- `horizontal/permissions/`、`modules/private-work-context/`、`apps/local-host/src/mcp-*.ts`、`apps/local-host/src/computer/`、`apps/mcp/`，以及 P3b 涉及的跨时间模块里的授权部分（delegations、assistant 的 disabled_actions/confirm_always、home_page_approvals、sync_policy、plugin_consents/consent-ledger）。
- 动到 `packages/contracts` 时把改动交给 X 泳道或栈在 X 分支上，不自己改枢纽。

## 交付（按顺序）
0. 用户 12-06 按推荐项同意交接第五节 5～8：自带 Agent 按空间默认读与一般修改；免权限系统动作不按工具单独关；关一项只拒这一项；打开开关不先查可用性（删 RAC-1331）。
1. 摸底全量 P 的 6 个红；第二轮新红 plugin-permission-switch.e2e、security-invariants-local-mcp。
2. BLIND-14 剩余（首次调用自动连项目；`workspace_default` 先出设计再改）；overview_grants → 个人空间「空间配置」跨空间开关＋D-13。
3. 并 `c/113-remove-actor-kind`（workAccess 只认宿主入口），read_only_effects，BLIND-28。
4. `computer-policy` 的 1.5 秒安静窗与「标题含 Molis Work 就拒」改成按真实 PID 隔离自身窗口（C-07），补真拒绝测试。
5. P3b：11 个跨时间模块＋约 30 个 `*-authority` 收进统一权限服务（只走 check / recordActionGrant / revocationSignal）；P3c：Skill/Character「谁能改」。

## 验收（≤3）
1. T1 全过；C-07、C-08、C-09、C-11 的真拒绝测试在本 PR 头上全绿。
2. 仓内不再有统一权限服务之外的审批、授权、委托账本或私有 TTL。
3. 每条「由拒变放」在 PR 正文单列并指到用户决定原文；交接第五节 5～8 项按用户裁定落地。
