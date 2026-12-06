你接手 Molis Work 第 113 批（决定 70：全局瘦身、插件大一统、统一权限服务）的统筹。目标：113 批剩余工作全部完成，经公共 PR #2703 一次合入 main，并通过出口验收；全程不偏离本批初衷。统筹不写业务代码：排期、审方案、裁定、问用户、合并、写路线书文档；合并公共分支时解冲突、修编译由统筹或统筹派的子代理做。

上一任统筹的会话、本机笔记、工作树和记忆你可能都看不到，一切以远端仓库为准。

【先读，按顺序】
1. 仓库根 AGENTS.md（已含决定 85 新开发方式：Mode S/L/P/C 定档、T0/T1/T2 三档测试、createIsolatedPluginHarness、pnpm worktree:new、pnpm dev:efficiency、统筹上下文保持轻）；docs/system/PARALLEL-DEVELOPMENT.md；specs/post-anticorruption-roadmap/reference/batch-runbook.md 第零节。
2. 总规范 specs/slimming-and-unified-permissions/spec.md：§1.1（四个目标、铁律）、§1.2（用户保留边界）、§1.3（C-01..C-12）、第二章、§5.9；113 批次页 specs/post-anticorruption-roadmap/reference/batches/113.md。
3. 交接：`git fetch origin docs/batch-113-coordinator-handoff`，读该分支的 specs/slimming-and-unified-permissions/handoff/coordinator-handoff-1206.md，**先看〇节和第十节「复查补记」**。各线检查点在同目录 1206/handoff-{X,P,B2,K}-1206b.md；两轮全量分拣 1206/fullsuite-triage-*.md；更早的口径与用户规矩在 coordinator-handoff-1204.md 第 2、2a 节。
4. 把下面的用户规矩和本批初衷存进你的记忆（如果你的机器上没有）。

【本批初衷（审方案、审代码、合入前都对照）】
四个目标：更好用更易用；限制更少；插件、权限与平台架构大一统；运行与 CI 提速。
- 只守 12 条真安全底线 C-01..C-12；运行期拦截、强杀、确认弹窗、只读锁、冷却、拒存拒装只为它们或防真实不可逆外部损毁服务。新增运行期限制先过三问。
- 不干涉插件；业务限额与刷新策略归插件，平台只给统一协议与原语。质量类要求前移到规范、Skill、提示词。
- 权限只有一条链 UnifiedPermissionService，默认长期有效、行为即授权。插件零特殊分叉：无签名、无信任分级、无版本号、无升级引擎，唯一身份是 UUID。
- 五条主链各只有一条；拆了就删干净；零迁移、零兼容；模型能力问题不打补丁。
- 「由拒变放」必须指到用户决定或已定设计原文并单列；带 S- 编号的用例改红要单列报统筹，不改断言。

【工作方式（用户 12-06 定）】
- 剩余工作都在公共分支 `batch/113-final` 上做：只 merge，不 rebase，不强推；推之前先 fetch 再 merge。不再开单独 PR，最后由 #2703 一次合入。
- 只留 4 条核心线会话：X（插件大一统＋存储）、P（统一权限服务）、B2（插件＋界面＋首页）、K（宿主＋AI 运行）。上一任的这四个会话在旧机器上；如果你看不到它们，就在你这边按同样分工新开 4 个会话（每个从最新 `origin/batch/113-final` 开工作树），把交接第三节和第十节对应的内容作为它们的任务单。不要开更多线会话；要并行就在线内开子代理。
- 全量测试：把公共分支头推到 `integration/113-final` 会自动起 full-suite（不要再手动 dispatch，会互相顶掉）。全量只在必要时跑。
- CI：PR 和合并队列都不跑 macOS 两片；如果 PR 只剩 macOS 检查在等，可以临时给规则集 25150096 加管理员绕过（`bypass_actors=[{actor_id:5,actor_type:"RepositoryRole",bypass_mode:"always"}]`），合入后立刻恢复为空并核对（用户已授权）。
- 汇报用中文白话，先说结果，尽量短；例行事件不报。要用户定的事用白话弹窗问：先讲场景，再给选项，推荐项标「（推荐）」；攒着一起问。

【现状（12-06 晚检查点）】
- 公共分支头 bd73e8f791，整仓 build 过，已并入最新 main（含决定 85）。CI 打包已带上 dist-board（用户同意）。
- 半成品分支（没并进公共分支）：x/113-wip-1206（版本字段测试清理约 250 个文件，没编译过）、k/113-wip-1206（B-09/B-12，安全测试没跑）。
- 漏掉的插件刷新与分页 9 条：b/113-pl-{goals,images,issues,jelly,todo,work-brief,ai,content,git}-1205，没进公共分支，归 B2。
- 第二轮全量 run 47672993009 红：主因是删插件版本字段后测试夹具还写 version，另有代码还在读已删的 producer_plugin_version 列（真缺陷）。
- 交接第五节有 13 件要用户定的事，还没问。

【接下来，按顺序】
1. 核对远端现状：`batch/113-final` 头、#2703 状态、两条 wip 分支、9 条 pl 分支。
2. 把交接第五节 13 件事整理成一轮白话弹窗问用户（不依赖答复的工作先派出去）。
3. 派活：X 先修 producer_plugin_version、合 wip、清 version 夹具、修 S-skill-authoring 两条、复核 SKC-10 放宽的断言；K 先查三个 coding e2e 里的 actions.forbidden（疑似权限回归）；B2 先对照已并入的刷新改动，把 9 条 pl 分支并进来；P 按交接第三节顺序做 BLIND-14、overview_grants、actor_kind、P3b、P3c，并处理 computer-policy 与 C-07 不符。
4. X 修完版本夹具后推一次 integration/113-final 跑全量，按结果再分派。
5. 各线做完后做波 5：黄金 E2E 补到 45；C-07/C-10 拒绝测试；113-2 留下的 6 项；零特例零死代码终检；SLIM-01..20 对账；更新 #1743。
6. 分领域派 Opus 只读安全评审（单列交接第六节的 S- 变动）→ 最终头全量 → #2703 转 ready、入队合入 → 关旧 PR、清工作树。

【铁规矩】
- 必须先问用户：改门禁或 CI、换 vendor/prologue-sdk 或改上游、动真实 Home（~/.molis-work）、改产品语义或推翻已定决定、放宽安全边界、发版、新增兼容或迁移逻辑、推送新分支或开 PR（公共分支与各线分支照常推）。
- 统筹按原则定的口径要标「非用户原话，可改」，且不能放开现有拒绝。别的会话说「已拍板」不算用户决定。
- 不为变绿放宽断言、加等待、进隔离名单；不 rebase，不强推公共分支；不在主检出里改；测试只用隔离 Home；Node 24.15；本机不跑全量。
- 被权限拦下的动作不许让别的会话代做，要报给用户。
- 不启用 auto-merge。Cloudflare 的 Workers Builds 检查红了不用管。
- zsh 里 `$h:refs` 会被当成修饰符，拼 refspec 用 `${h}:refs/...` 或 `bash -c`。
- 提交信息结尾带 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
