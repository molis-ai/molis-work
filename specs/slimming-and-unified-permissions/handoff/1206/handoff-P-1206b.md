# P 线（权限与调用主体）交接 · 2026-12-06 晚

## 已推到公共分支
- `batch/113-final` @ **5c77f81537**（并入 6db30bf2af 之后的公共头，全仓 build 过，相关用例绿，secrets 过）
- 本次带上的提交：
  - 33719b6ed9 审批规则不填原因（`change_reason` 存空串）
  - 46a68c6f41 A-63 故事点不再限斐波那契
  - 7454bb8862 P3a：
    - 外部 MCP 客户端每个空间一个开关（`client:use`，存进统一权限服务）
    - 任务授权整删
    - 提交说明里有「由拒变放」逐条清单，按统筹同意的清单写

## 本线做完
- MCP：
  - 删 `mcp-tools.json`、`mcp-settings-store`、`mcp-action-grants`；新文件 `mcp-client-calls.ts`。
  - 设置页加开关；授权管理 `mcp-client` 改列权限服务里的授权；外部客户端的 Home 级动作在 Home 处允许。
  - 新安全用例 `tests/security-invariants-mcp-client-switch.test.ts`，覆盖四条：开关关了被拒、C-08、只读文件夹、关开关后零写入。
- 任务授权：
  - 账本、设置页、插件页区域、类别、修订 CAS、`task_subjects` / `task_readable` / `grant_subject`、日程 brief 角色全部删除。
  - 只读一轮读本项目 `query` + `read` 动作。
  - 收窄断言在 `tests/agent-host-composition.test.ts`「S-task-grant-subjects C-11 C-08 C-09 …」。
- 约 50 个测试文件改写或删除；删除清单在三组子代理报告与提交说明里。
- 文档、S- 不变量、三语词条、test-kit 同批更新。
- `test:security` 加跑两条不变量点名的用例。

## 未做（按优先级）
1. **全量摸底 7 个红**（统筹 12-06 派）：
   - `project-policy-save` 在新头本机已绿。
   - 其余 6 个未查：assistant-connector-business、mcp-goal-events、mcp-goal-events-state、security-invariants-doc、security-invariants-knowledge-lifecycle、workflows-step-directory。
2. **BLIND-14 剩余**：
   - 首次调用自动连上项目（`apps/local-host/src/mcp-authority.ts` 约 54–74 行）。
   - `workspace_default` 不再拒绝（`modules/private-work-context/src/project-setup.ts:29`、`project-binding-commands.ts:82`）。
   - 存储层已无 `workspace_default` 绑定，要先设计。
3. overview_grants → 个人空间「空间配置」跨空间开关，以及 D-13 修复。
4. C 线 `c/113-remove-actor-kind` 合入（见 `handoff-C-1206.md`），然后：
   - read_only_effects；
   - BLIND-28：context-ledger、attention-resumption 另被 `apps/sync-worker` 的 `feed.test.mjs`、`attention.test.mjs` 引用。
5. **P3b**：11 个跨时间模块的核对表已出，未开工。都走 `check` / `recordActionGrant` / `revocationSignal`。最重的四块：
   - **delegations**：WorkDelegationStore、`expires_at`、digest 指纹。
   - **assistant**：`disabled_actions` / `confirm_always`。
   - **home_page_approvals**。
   - **sync_policy**：revision 当授权用。
   - 另有 `plugin_consents` 与 `consent-ledger` 并行账本。
   - 顺带：`computer-policy` 仍有 1.5 s 安静窗与「标题含 Molis Work」拒绝，与 C-07 不符。
6. P3c：Skill / Character「谁能改」改经统一权限服务。

## 半成品分支
- 无。全部能编译，已推公共分支；`p/113-wip-1206` 未建。

## 已知红 / 没跑
- `workflows-delegation` W5-01-WORKFLOWS-01：要 `workflows.instances.retry`，别的线删了这个动作，非本线。
- 没跑：
  - `tests/e2e.test.ts`（发版包）。
  - 要专用测试 Chrome（MOLIS_WORK_TEST_CHROME）的几个：connection-card、board-locale-switch、authorization-settings.e2e H1；本机没有。
- 早先 e2e 红、未查：
  - write-checkers-settings PA-41/43；
  - git-edit-conflict-drafts F-plugins-rest-w2-12；
  - project-settings-standalone 超时。
- health:check 剩下的都不是本线：platform-plugin-names 名单与 board 目录搬家、S-14、S-54、S-skill-authoring 用例名。

## 需要用户定的（P3a 带出的产品语义，已按简单做法实现，请确认）
1. **本机自带 Agent 不再逐项授权**：一轮按空间默认读与一般修改，发送和删除仍要允许。原 SKP-10 只在 skill_round 才能读 skills 的收窄随之去掉。
2. **免权限的可撤回系统动作对每个客户端都开着**：不能对单个客户端关掉。
3. **关掉一项动作只拒这一项**：客户端经其他默认放行动作持有的权限照旧。
4. **打开一项时不再先查它当下是否可用**：原 RAC-1331 删除，调用时照样按可用性拒。
