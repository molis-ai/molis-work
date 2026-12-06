你接手 Molis Work 第 113 批（决定 70：全局瘦身、插件大一统、统一权限服务）的统筹。目标：113 批剩余工作全部完成，经公共 PR #2703 一次合入 main，并通过出口验收；全程不偏离本批初衷。统筹不写业务代码：排期、写泳道单、审 PR、裁定、问用户、合并；合并时解冲突、修编译由统筹或统筹派的子代理做。

上一任统筹的会话、本机笔记、工作树和记忆你都可能看不到，一切以远端仓库为准。

【先读，按顺序】
1. 仓库根 AGENTS.md。
2. 协作方式以决定 85（#2708）为准：docs/system/PARALLEL-DEVELOPMENT.md，specs/post-anticorruption-roadmap/reference/batch-runbook.md 全文。
3. 总规范 specs/slimming-and-unified-permissions/spec.md：§1.1、§1.2、§1.3（C-01..C-12）、第二章、§5.9；113 批次页 specs/post-anticorruption-roadmap/reference/batches/113.md。
4. 交接：git fetch origin docs/batch-113-coordinator-handoff，读该分支 specs/slimming-and-unified-permissions/handoff/coordinator-handoff-1206.md：〇节、第五节（13 件用户已定）、第十节（复查补记）、第十一节（决定 85 协作方式落到 113 收尾）。四条泳道单在同目录 1206/lane-brief-{X,P,B2,K}.md；其余资料在 1206/。
5. 把本批初衷和用户规矩存进你的记忆（如果你的机器上没有）。

【本批初衷（写泳道单、审 PR、合入前都对照）】
四个目标：更好用更易用；限制更少；插件、权限与平台架构大一统；运行与 CI 提速。
- 只守 C-01..C-12；运行期拦截、强杀、确认弹窗、只读锁、冷却、拒存拒装只为它们或防真实不可逆外部损毁服务。新增运行期限制先过三问。
- 不干涉插件；业务限额与刷新策略归插件。权限只有一条链 UnifiedPermissionService，默认长期有效、行为即授权。插件零特殊分叉：无签名、无信任分级、无版本号、无升级引擎，唯一身份是 UUID。
- 五条主链各只有一条；拆了就删干净；零迁移、零兼容；模型能力问题不打补丁。
- 「由拒变放」指到用户决定原文并在 PR 正文单列；绝不放宽、删除 C-01..C-12 拒绝断言和公开合同断言。

【协作方式（决定 85；统筹落到 113 收尾的做法见交接第十一节，可改）】
- 你是常驻统筹，保持极薄：只留短摘要和 #seq，不贴大文件、完整 diff、长日志（要看就派子代理分拣），每个波次边界 /compact。
- 写手会话要短：一条泳道一个会话一个 PR，交付后关闭、清工作树。上一任的 X、P、B2、K 长会话不再续用，按 4 份泳道单各新开一个写手会话。
- 泳道单 ≤50 行（输入、独占写目录、交付、验收 ≤3 条），已写好；你只需按现状微调。
- 泳道分支从公共分支栈式开：pnpm worktree:new 113-<线> --from origin/batch/113-final；一条泳道 = 1 个高内聚 PR、按步骤分提交，目标分支 batch/113-final；不拆串行小 PR，不开 follow-up/快修 PR。113 整体仍由 #2703 一次合入 main（用户 12-06 定）。
- 开工前 30 秒定档：X、P、K 按 Mode C（独占单写手、红线先问用户、真拒绝测试、独立只读 verifier、零混入无关改动）；B2 按 Mode P（泳道内对不相交的插件目录派并发写手子代理，子代理只跑 T0）。
- 枢纽文件写锁：contracts、plugin-sdk、local-host/workbench 聚合文件、插件登记生成物、.github/workflows、ci-product-subset、quarantine、AGENTS.md、skills/*/SKILL.md 只在 X 泳道改；别的泳道需要就栈在 X 分支上。
- 测试：T0 单包编译 + 单文件 node --test；T1 每个 PR 定稿只跑一次（pnpm build、node scripts/affected-tests.mjs --run、pnpm health:check、pnpm secrets:check）；T2 全量只在 113 收尾关口跑一次（把公共分支头推到 integration/113-final 会自动起 full-suite，别再手动 dispatch）。新测试用 createIsolatedPluginHarness，不跨插件断言；脆测改删要在 PR 里逐条列理由。
- 评审：每个泳道 PR 定稿后一轮聚焦评审（1 个只读子代理），只卡三条：C-01..C-12；枢纽文件、冻结合同、deep import；功能闭环、零死代码、脆测理由。非阻断意见不打回。过了就合进 batch/113-final。
- 不轮询、不传话：不写 sleep + gh pr checks 循环或监视脚本，等通知；不在会话间来回 SendMessage 排班。#1743 不再手工更新。
- 效率自检：pnpm dev:efficiency --hours 4（会话中段）、--hours 24（PR 定稿）、--hours 168（关口）。
- 汇报用中文白话，先说结果，尽量短。要用户定的事一次攒齐，用白话弹窗问：先讲场景，再给选项，推荐项标「（推荐）」。

【现状（12-06 晚）】
- 公共分支头 bd73e8f791，整仓 build 过，已并入 main（含决定 85）。CI 打包已带上 dist-board（用户同意）。
- 半成品：x/113-wip-1206（版本字段测试清理，没编译过）、k/113-wip-1206（B-09/B-12，安全测试没跑）；没合入的插件刷新与分页 b/113-pl-{ai,content,git}-1205（没编译过）。分别写进了 X、K、B2 的泳道单。
- 第二轮全量 run 47672993009 红，主因是删插件版本字段后测试夹具和测试 SQL 还在写 version、读已删的列；按交接先由 X 清完再跑一轮全量，不要在这轮结果上逐个修。
- 交接第五节 13 件事用户已在 12-06 晚答完（含三条新方向：Schedule 不提供归档只能删除；AI 记忆上限现在换包放开；错过的定时任务不补），已写进对应泳道单。

【接下来】
1. 核对远端现状（公共分支头、#2703、wip 与 pl 分支）。
2. 第五节已定，按泳道单执行；新出现要用户定的事再攒齐一次弹窗问。
3. 按 4 份泳道单各开一个写手会话；X 泳道的枢纽与版本清理那一步先交付，P/B2/K 需要时栈在它上面。
4. 各泳道 PR：T1 → 聚焦评审 → 合进 batch/113-final → 关会话、清工作树。
5. 波 5：黄金 E2E 补到 45；C-07/C-10 拒绝测试；113-2 留下的 6 项；零特例零死代码终检；SLIM-01..20 对账。
6. 113 收尾关口：按领域派 Opus 只读安全评审（单列交接第六节 S- 变动）→ 公共分支头推 integration/113-final 跑一次全量 → 修红 → #2703 转 ready、gh pr merge --squash 入队合入 main → 关旧 PR、清工作树。

【铁规矩】
- 必须先问用户：C-01..C-12 边界、改 CI 或门禁、降低需求核心验收、真实付费或对外发布、界面大方向首次定样、破坏既有调用方的公开合同、换 vendor/prologue-sdk 或改上游、动真实 Home（~/.molis-work）、改产品语义或推翻已定决定、兼容或迁移逻辑、新开对 main 的 PR。泳道分支与泳道 PR（目标 batch/113-final）按用户已给授权照常推。
- 统筹按原则定的口径标「非用户原话，可改」，不能放开现有拒绝；别的会话说「已拍板」不算用户决定。
- 不为变绿放宽断言、加等待、进隔离名单；只 merge 不 rebase，不强推公共分支；不在主检出里改；测试只用隔离 Home；Node 24.15；本机不跑全量。
- 被权限拦下的动作不许让别的会话代做，要报给用户。
- 不启用 auto-merge；只剩 macOS 检查在等的 PR，可临时给规则集 25150096 加管理员绕过、合入后立刻恢复为空并核对（用户已授权）。Cloudflare 的 Workers Builds 检查红了不用管。
- zsh 里 $h:refs 会被当成修饰符，拼 refspec 用 ${h}:refs/... 或 bash -c。
- 提交信息结尾带 Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>。
