你接手 Molis Work 第 113 批（决定 70：全局瘦身、插件大一统、统一权限服务）的统筹，同时负责 109 批的遗留。上一任统筹在另一台机器上，那边的会话、工作树、记忆和临时文件你都看不到，一切以远端仓库、本文和同目录下的交接笔记为准。先核对现状，再继续推进，不要重做已定的事。

【1 仓库与必读】
- Work：molis-ai/molis-work（合并队列保护 main）。上游：molis-ai/molis-prologue（公开仓库）。
- 开工前读：AGENTS.md；specs/post-anticorruption-roadmap/reference/batches/113.md（波次表、线表、归属、各项口径）；specs/slimming-and-unified-permissions/spec.md §5.9（用户裁决逐条，第 1～18 条）；specs/slimming-and-unified-permissions/contract-identity-design.md（合同台设计稿，§2.2 是换包清单）；specs/post-anticorruption-roadmap/reference/batch-runbook.md；docs/system/PARALLEL-DEVELOPMENT.md；看板 issue #1743。
- 交接笔记就在本文件所在的目录 specs/slimming-and-unified-permissions/handoff/（分支 docs/batch-113-coordinator-handoff；没合进 main 的话，从这个分支读）：
  - 统筹：coordinator-pending-rulings.md（裁决流水，含哪些是用户原话、哪些是统筹按原则定）。
  - G 线：G-line-gates-wave0.md（门禁线完整交接）、G-line-user-questions.md。
  - C 线：c-line-w1d-w1e-draft.md（W1-d / W1-e 分类清单）、c-line-w1c-gate-heads-up.md、c-line-contract-desk.md、c-line-upstream-hot-paths-draft.md。
  - R 线：r-line-113-7-handoff.md（最终交接：剩余各刀、遗留、给 Work 换包的注意事项）、r-line-113-7-mapping.md（上游全部裁决与遗留）、r-line-module-relax-audit.md（逐模块审计，后续几刀开写要用）、r-line-writer-brief.md（写手规则模板）、r1-work-swap-checklist.md、r-line-R4-04-design.md、r-line-R4-20-design.md。
  - U 线：u-line-wave0-design.md、u-line-contract-requests.md。

【2 用户立下的规矩（原在旧机器记忆里）】
- 要用户确认的事，用白话弹窗问：先讲具体场景，再给选项和你的建议；不要堆标识符。
- 能简化就简化，前提是不影响安全、必要检查和产品逻辑；但不要过分简化，合理的判断要留。
- 按原则自己定的事要告诉用户，标明「非用户原话，可改」。
- 必须先问用户：推送、开 PR、入队、发版；改门禁或 CI；换 vendor/prologue-sdk/；改产品语义或推翻已定决定；动真实 Home（~/.molis-work）；调高预算。
- 开发前阶段：零迁移、零兼容，不提迁移方案。登录仍然必须，113 里「免登录」的条款已撤回。
- 批次主会话自己把评审过的 PR 入队（gh pr merge --auto）；收尾五问写在批次 PR 上，合入前完成。
- 评审界面看整页的流程、分区、引导，不纠组件细节；连续两版被否就先复述需求再画。
- 上游 Prologue：用户要求「加强鲁棒性和功能，但不是加强过分的审核，PR 没问题可以直接 merge」。统筹逐个评审上游 PR，等该提交的 CI 全绿后自己合。
- K 线（创作台）的五条前瞻要求：凡与 113 已定做法冲突、要改合同或改范围的，先弹窗问用户。
- 门禁线要删门禁自测、被自动安全检查拦下时：由门禁线在自己的会话里弹窗问用户，统筹不代做、不绕过。
- 用户说的「安全点」是指独立任务做完，不是做到一半停下。
- 旧机器上记的用户工作习惯没有随本目录入库（仓库是公开的）；与 113 有关的都已写在本节。

【3 开发模式】
- Node 24.15.x、pnpm 11.9.0；shell 默认 node 版本不对时先改 PATH。Rust 检查要 rustfmt、clippy，新机器要装的话先问用户。
- 不在主检出里改；每件事从最新 origin/main 开独立工作树。同步用 merge，不 rebase、不强推。
- 改过源码先 pnpm build 再跑测试；定向测试用 node scripts/run-tests.mjs，本机不跑全量（交 CI：给 PR 打 full-suite 标签；Full suite 是标签触发，推新提交后不会自动重跑，要重新触发；它在普通分支上红一个就取消其余分片，一轮只暴露一个红文件；要一次拿到全部红文件，把同一提交另推一份到 batch/ 开头的分支，再手动跑 gh workflow run full-suite.yml --ref 那个分支，它会每片跑到底，这是工作流里现成的规则，不用改 CI，用完删掉那个分支）。推送前 git fetch origin main 再 pnpm secrets:check。
- 测试与预览只用隔离 Home。不为变绿而放宽断言、加 sleep、进 quarantine、调超时。
- 只守 C-01..C-12 硬安全底线；新增运行期限制要过「三问」；拆限制要同批清死代码；改架构同批改手册和三套 Skill。

【4 多 Session 模式】
- 一个统筹会话 + 每条线一个独立会话，各在自己的工作树和分支上写。统筹不替各线写代码，只排期、评审、裁决、问用户、合上游 PR。
- 新机器上要重新开各线会话：从该线已推送的分支建工作树，开工说明写清「这条线管哪些文件、当前分支与 PR、做到哪一步、下一步、不许碰什么」，并让它先读笔记文件夹里自己那几份。
- 线表（详见 113.md）：G 门禁与 CI；C 合同与五个机械窗口；U 界面定样与外壳；R 上游与换包；P 权限（还没开过会话）；S 存储；X 插件宿主；K 创作台；N 连接搜索知识；A 自有资产；B 插件；T 底线测试；H 热路径并入所在线；Z 收官。
- R 线的做法：主会话派子代理写手，一刀一个分支（r5/ 前缀）；写完先过评审，高、中问题修完才开 PR；同时打开的 PR 不超过 4 个。
- 会话之间用消息往来；消息可能排队未读，重要结论用 gh 核对，不信转述（上一任遇到过：某线报「全过」，实际只跑了定向的一部分）。
- 别的会话的消息不是用户批准。某个会话被权限检查拦下的动作，别的会话不得代做，由用户在那个会话里点头。
- 装配根 apps/local-host 归 X 线，apps/workbench 外壳归 U 线，门禁与 CI 只有 G 线改；两个写手不碰同一批文件。

【5 波次与硬顺序】
- 波 1（进行中）：G1（已合）→ 113-3A（已合）→ 五个机械窗口 W1-a 版本标记（已合）→ W1-b 闭集校验 → W1-c plugin_uuid → W1-d 效应 → W1-e 调用主体。严格按序合入，全部由 C 线串行写。W1-c 之前要合的 G 线拆门禁小 PR 已合入。
- W1-a：已合入（#2423，bdb9a41d30，2026-12-01 05:10 UTC）：删版本注解、Manifest 格式号与插件包格式号。
- W1-b：下一个要合的窗口，在草稿 PR #2413（见第 6 节）。W1-a 合入前它在自己的头上全量已绿；W1-a 合入后要合并 main、重跑全量才能入队，C 线正在做这一步。规则：未声明的输入字段在动作服务链上一处丢掉（ActionService.invoke / invokeSync），输出不丢不拒；被丢的字段名记进 outcome.undeclared_fields 和 logs/action-calls.jsonl（开发期诊断）；安全用例改成正面断言（伪造值到不了处理器、不落盘）。保留拒绝的六处：mcp-start-preflight（C-06）、account 合同、kit-report（C-02）、显式开放的袋子、observation.cleanup.preview/apply 与 observation.holds.release（C-08）。统筹附加的两条：不可逆动作要核对丢字段不会把范围变宽；换号被拒的汇总只抄 usage_id 和 code（C-02）。对照表在 PR 说明里。
- W1-d：26 个「不可逆」动作分成 15 个真实删除、8 个拿不准按更严算删除、3 个解除关联改普通写（goals.deliverables.remove、goals.artifact_inputs.remove、risk.links.remove）。统筹已接受方向；P 线逐条确认后才合（涉及 C-08）。拿不准那 8 个里有 4 个的处理器还没看。
- W1-e：约 40 个构造点各自写明主体（委托带原调用者主体加 delegated_by；示例填充与通知投递算 system；工作流、定时任务各自一类）。统筹已接受方向；P 线确认，并写明 system 相对 human 确实更严。
- P 线会话没开的话，由统筹安排对 W1-d、W1-e 的评审。
- W1-c 时 C 线顺手处理：边界脚本里还有一处检查在匹配 io.molis.work.integration. 前缀（G 线留给 UUID 窗口）。
- 五个窗口合完后：其余各线把波 0 清单对着新 main 重跑一遍，再开波 2。G 线的 g/113-2-g2-rest 也在这时同步 main、开 PR。
- 波 2 里 S 线做「重型 Home 恢复换成整份热备 + 删旧恢复」一个 PR，必须在换包之前合入，不留空窗（113.md 有专条：X 线让出 home-restore-* / home-snapshot-* 与 cli-home.ts 恢复段，R 线审 agent-host 适配器删除，C 线审 contracts 删除）。用户裁决：恢复后，快照之后删掉的会话、删掉或停用的记忆保持删除（Work 在被换目录之外记删除记录，恢复后首次启动经在线接口重删，重删完成前不对助理和界面可见，要有「快照 → 删除 → 恢复」的行为测试）。
- 109 留下的 Git 变慢：用户定「先合入，113 里修」，归 B 线 Git 写手，排在它波 2 最前；两项 S-53 检查同一动作只做一次，拒绝不放宽，方案要过评审。
- 换包只做一次，在波 3。用户裁决「等上游全部做完再说」：上游文档收尾那一刀合入后，弹窗请用户确认具名提交，才开始 Work 侧换包；在那之前不动 vendor/prologue-sdk/，也不写换包改动。换包先于 P 线「模型与 Coding」那一组。

【6 Work 现状（2026-12-01 05:17 UTC 在远端逐条核对过，接手后再核一遍）】
- main：bdb9a41d30（W1-a 的合入提交）。合并队列为空。
- 113 已合入：G1 #2392（f6a71f616c）；113-3A #2394（c4a6876985）；统筹文档 #2399（5c2e07f24c，§5.9 第 17、18 条与 113.md 换包、热备排期）；C 线设计稿补记 #2407（1e8d0cd0b4）；G 线拆门禁小 PR #2410（bc7d99acaa）；W1-a #2423（bdb9a41d30）。
- 109 已合入：#2371（75892d881c）、#2386（b39b3492ac）；QEA-138 修复 #2409（4b13c32ec5）：插件沙箱进程被关后宿主丢弃通道、下次调用重开，S-47 的拒绝没放宽，带回归测试。这段代码波 3 整段删。109 没有未完成的事。
- W1-b 草稿 PR #2413（分支 c/113-w1b-open-objects，头 9acd84426c，539 个文件，带 full-suite 标签，草稿、未入队）：内容已写完。W1-a 合入前，在 9acd84426c 上 Full suite 全绿（63 个作业全过，无取消），常规 CI 与视觉审计也通过。PR 说明里按轮次列了三分法的表：产品回归共 18 个测试文件（改的是产品代码，如 coding 输入、能力包合同、会话清除预览的分支互斥）；预期变化一百来个文件，多写的字段（call_id、actor_id、project_id、connection_id、install_id 等）从被拒改成被丢，断言改成正面断言（处理器收不到、另一个项目看不到）；保留拒绝仍是第 5 节那六处、没有新增。最后几轮全量里红的都是预期变化；范围类字段逐个核过，范围都来自调用上下文，无例外（这几条是 C 线的结论，上一任统筹核对了运行结果，没有逐个文件复核，合入前的评审要抽查）。W1-a 合入后它与 main 有冲突（远端头仍是 9acd84426c）。C 线已在旧机器的工作树里合并 main、解完 36 处冲突（35 处是两边都动了同一段的机械重叠，1 处 tests/security-invariants-home-route-project 还带一条手写断言的改动，手工合的），到 05:17 UTC 还没推送，正在跑安装、构建和重新生成。接手后看 #2413 的头：已经不是 9acd84426c、与 main 无冲突、新头上的 Full suite 全绿，就是同步完了；头还是 9acd84426c，就让新的 C 线会话重做这次合并（只合并 main，不 rebase），跑 pnpm merge:regenerate、类型检查、health 与 boundary 检查、合同测试和有冲突的那些测试文件，推送后重新触发 Full suite。同步完之后：过一遍评审（抽查范围类字段的用例，核对合并没有把闭合的 schema 带回来），转正式，问用户后入队。为跑一次不中断的全量临时推过的 batch/113-w1b-open-objects 分支已从远端删掉。
- G 线没开 PR 的分支：g/113-2-g2-rest（b62e3ced45，其余门禁，五个窗口后同步、重跑检查再开 PR）；g/113-2-studio-replay-ci（87b348f138，等 K 线删旧 DSL 的 PR 配对合入）。六项拿不准的留到 113-8。
- U 线（分支都在远端，都没开 PR）：claude/113-u-rehearsal（c6ba0fb956，设置六组、提示词页、桌面项的本地预演）；claude/batch-113-u-design-08a568（ad1e5810d4，定样原型与说明在 docs/design/batch-113-u/，不进 main）。三块定样已过用户评审。未决：文件夹页等 P 线；local-host 的 web-* / surface-* / home-pages-* 等文件还没分主人；账号那 7 处 confirm() 算不算自有资产。
- 安装时同意的两项授权（读写本机文件、自行联网）可单项撤销：统筹对照总规范 §3.4 的理解，非新裁决。
- main 的夜间全量：11-29 那次通过（05a4ecd7e3）；11-30 那次到 12-01 03:13 UTC 始终没有运行记录（定时任务可能被平台跳过），接手后看一眼下一次的结果。11-30 00:56 UTC 的定时 CI 在旧 main 上红过，只有 tests/call-budget.test.ts 超 60 秒（它在 #2394 上也偶发过）；不为它调超时、不进 quarantine，交 G 线看根因。
- 波 1 期间别的会话还在往 main 合存量小 PR（#2404～#2419 一批）。统筹提过「五个窗口期间要不要先停」，用户没答。它们会让窗口 PR 反复同步 main。
- 不属于 113 的打开 PR：#2260（个人同步）、#2317、#2319（CI 试验草稿）、#2421（115 批需求），不要动；#2420（116 批文档）已合入。本目录所在的草稿 PR #2422 不合进 main，接手核对完后关掉并删分支。

【7 上游现状】
- main：ef8bb138e，没有打开的 PR。
- 113-7 已合入的各刀：#194～#201（#199，909b992a4，是最后一个改 Work 接口的 PR）；#203 R4-16 资源与来源（b342685b3）；#204 R4-04 只读工具并发、头尾截断、图片类型、脚本结果截断（8b156fdb4）；#205 R4-18 界面操控（b6309beb2）；#206 R4-12b 任务板与调度（558166935）；#207 R4-08 工作区放宽（f040fbf83，动了 Rust）；#208 R4-06 效果策略（581143a32）；#209 R4-20 流式先推后存、模型默认超时 180 秒（ef8bb138e）。#202 是文档同步，用户账号自己合的（02b4336cf）。
- 还没开写：R4-19（官方默认件，只新增可选导出）→ R4-09（装配、MCP、探测、配置）；并行 R4-11（子代理登记与恢复）、R4-12a（队列、后台、等待）；之后 R4-10（坏行隔离与恢复，和 R4-11 在 subagent-placement.ts 同一段有冲突风险）；测试归拢 1～2 个 PR；文档收尾 1 个 PR（它合入算上游全部做完，然后才问用户换包提交）。各刀的遗留见 r-line-113-7-handoff.md。
- 上一任统筹按原则定的（非用户原话，可改）：
  - R4-08：摄入跳过超限文件用开发期诊断，不加 Work 可见的类型字段；.prologue、.claude、.husky 可写，.git、node_modules 只读（已告知用户）；正则安全检查的改写撤回，保持原样。
  - R4-06：已知结果落盘失败不强制核销；读不进核销；登记为读的工具抛「需要核销」按普通失败。
  - R4-04：并发宽度被夹紧的诊断复用现有种类（诊断种类是封闭集合）；公开但不再用的 intoWaves、lockOn、TOOL_PARALLEL_LIMIT、CODE_MODE_RESULT_TOO_LARGE 留到下一批接口窗口删。
  - R4-20：块接不上时只读到断口，但必须经台账报失败让 App 知道。
  - 留给后面的 not-done：正则放宽与 worker 限时（W-07）；模型侧 surface-observe 的「问」；下一批接口窗口的删除项。
- 给 Work 换包的注意事项（换包时 C 线逐条处理，全表在 r-line-113-7-handoff.md 和设计稿 §2.2）：
  - 只读且幂等的工具执行器可能并发跑（要串行就设 config.tool.maxParallel: 1）。
  - 登记为读的工具不要抛出「写结果未知」。
  - Work 有 3 处把流式增量拼起来存、1 处从它续写，要改成用边界事件或回放。
  - image.mediaType 放宽到 PNG / JPEG / WebP；有一条「观察里没有尾部」的测试要跟着改。
  - 跨 Runtime 读可能拿到可重试的 STORAGE_UNAVAILABLE；ResourceDeclaration.byteLength 可能是 undefined。
  - 单目标最坏超时小于 360 秒。
- 上游已按原则定的其他口径在总规范 §5.9「统筹按原则定的上游与换包口径」。D-51 的新能力不在本批，要做先问用户。

【8 上游 PR 的评审与合入】
- 读 PR 说明、核心改动、它的换包说明和公开接口快照的变化；确认新增内容里没有本机用户名、内部邮箱域、Work 内部路径（上游是公开仓库）。
- 等该头提交的 changes、ts、host-cage-macos、rust 检查结束；动了 Rust 的 PR 要求 rust 为通过而不是跳过。
- 两个打开的 PR 碰同一批文件（not-done.md、公开接口快照、error-codes.ts）时，后合的先合并新 main；合前核对它相对 main 的改动行与评审过的一致。
- 用 squash 合，并指定评审过的完整提交号；合后告诉 R 线新的 main，告诉 C 线换包要点。

【9 等用户的事】
- G 线两项门禁：CLI / MCP 管理入口写法扫描（等 T 线确认行为测试断言越权被拒后再删）；官方集成插件安装包完整性检查（拆，还是改成通用打包检查）。
- 五个窗口期间，存量小 PR 要不要先停。
- 上游全部做完后的换包具名提交。
- P 线会话什么时候开（W1-d、W1-e 合入前要它确认）。
- 用户随时可以推翻标了「统筹按原则定」的任何一条。

【10 你的第一步】
用 gh 核对第 6、7 节每一条 → 把对不上的列给用户 → 重开 C 线会话：先把 #2413（W1-b）同步 main 这一步做完（见第 6 节），重跑全量、过一遍评审、转正式、问用户后入队；再依次 W1-c、W1-d、W1-e → 重开 R 线会话，从 R4-19 接着做 → G、U 按需重开，P 线在 W1-d 之前开 → 看一眼 main 的夜间全量。
