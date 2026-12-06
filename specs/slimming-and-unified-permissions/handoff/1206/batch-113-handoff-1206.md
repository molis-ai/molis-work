# 第 113 批完整交接（2026-12-06 统筹）

## 〇、最新（收拢完成）

- **收拢完成**：公共分支 `batch/113-final` 的头是 `3b4718575d`，`pnpm build` 和 Rust 检查都已通过。下面第三节列的 1～4 都已经并进来，包括 #2627、#2656、P 线、L5 拖拽、B2 的 5 组。
- **全量测试**：已对这个头起了一轮，run 47666504481，分支 `integration/113-final`，用来摸底。
- **4 条核心线都已开工**：
  - X 线：删版本字段、plugin-cli、Goals 进 srcdoc、supersedes、S 线半成品、sync namespace；
  - P 线：补测试、P3a、actor_kind 等；
  - B2 线：先修已知的红，再做 BP、C3–C15、首页；
  - K 线：先并 k/113-6-platform，再做其余部分。
- **已知的红**：
  - todo-organize 3 条；
  - schedule 归档恢复 1 条；
  - S-47 `navigator is not defined`；
  - health 的「平台点名插件」豁免路径；
  - `pnpm typecheck:tests` 约 3350 处测试类型错误，多为删签名、删版本后没清的旧代码，各线顺手清；
  - Goals 的浏览器 golden 测试（FSS-36）没在本机跑。

## 一、一句话现状

- 剩余工作全部改到公共分支 `batch/113-final` 上做，最后用一个 PR [#2703](https://github.com/molis-ai/molis-work/pull/2703) 一次合入 main。各线原来的单独 PR 已经关闭。
- 公共分支头：`a89bba3aef`。27 条分支已经并进去，还有 12 条没并（见第三节），由一个子代理在按顺序并、解冲突、修编译。
- 今天已经合入 main 的有 18 个：#2654 #2658 #2663 #2664 #2665 #2669 #2674 #2675 #2676 #2677 #2678 #2679 #2680 #2683 #2685 #2689 #2702 等。CI 已经改成 PR 和合并队列都不跑 macOS 两片，只有每晚对 main 的全量还跑。

## 二、已经在公共分支上的（27 条）

| 内容 | 分支 |
|---|---|
| B2：Feed、Inbox、Pages、PPT、Form 接统一刷新与分页 | b/113-b2-refresh-5 |
| B1：业务上限常量清理 | b/113-b1-business-limits |
| A：项目建、改名、绑定、回收去掉确认；长期说明 AI 只能提议、本人确认 | claude/113-a1-projects-guidance、claude/113-a1b-guidance |
| D：分屏只挂载可见格子、宿主读路径提速、桌面命令接线和 Rust 记录、桌面热路径、评测默认不装配、存储热路径 | claude/d-113-* 六条 |
| U：删 desktop=1、删三个平台私有钩子、⌘W/⌘1～9/⌘,、「空间配置」改名、⌘K 跨项目、reload 只留切语言、组件板移出生产包 | u/113-u-* 七条 |
| 113-8：删 Home 升级、回滚引擎（含 Rust）；CLI `--project` | claude/113-8-upgrade-engine-23183f、claude/113-8-blind-15-cli-project |
| C：内部网关 6 条合 1（含请求体按操作当场限额）；direct_person_entry 文档 | c/113-internal-action-service、c/113-direct-person-entry-docs |
| Q：#2641 游标分页；技能篇幅预算（含 fail-closed 修复） | claude/q-113-2641-into-batch、claude/q-113-skill-budget |
| R/N：删 knowledge.db；Feed 网页查询走默认搜索源 | n/113-5-knowledge-db、n/113-5-feed-web-query |
| L5：模型保存不探活、免 Key；思考预算 budget_tokens | claude/113-l5c-model-connections、claude/113-l5d-thinking-budget |
| K：付费 AI 结果不再丢（通用卡点 A1–A8、A12） | K 线直接并入（e73896a3ec） |

## 三、还没并进公共分支的（子代理正按这个顺序并）

| 顺序 | 分支 | 内容 | 状态 |
|---|---|---|---|
| 1 | x/batch-113-final-work@ffe0456807 | #2627（外装包、安装同意）＋ #2656（去签名、只认 UUID）。165 个冲突已经由 X 线解完 | **还没编译通过过**；脚本自动合并了 168 处，可能有语义错误 |
| 2 | claude/113-p-on-batch@594c9df7a8 | P 线 PR1 目录两层模型、Feed 行数修复、规则不填原因 | 单测 158/161（3 条是本机环境问题），e2e 只跑了 3/38，「不填原因」没测 |
| 3 | claude/113-l5e-onboarding-materials | 引导资料步骤支持拖拽 | 自己分支上测过 |
| 4 | b2-bp-* 五条 | 各插件越权清理（goals、coding+git、AI 结果、pages/todo/images/workflows、work-brief+schedule） | 多为半成品，大部分测试没跑；goals 还差 3 点 |
| 以后 | r/113-sync-namespace | 同步命名空间 | 叠在 #2656 上，等第 1 条并完再并 |
| 以后 | c/113-remove-actor-kind | 删 actor_kind | 半成品，P 线接 |
| 以后 | x/113-x-noversion-wip | 删插件版本字段 | 半成品，X 线接 |
| 以后 | s/113-s-one-partition-host、s/113-s-native-ext | 删 HomePluginHost；自带插件进单扩展进程 | 半成品、没编译，X 线接 |
| 进行中 | K 线 k/113-6-platform | 付费结果平台服务组（灵光、Workflows、试跑格、记忆已做；会话/知识/起草/压缩还在做） | 只推自己分支，等收拢完再并 |

## 四、剩下的开发（4 条核心线，都在公共分支上做）

**X 线（插件大一统＋存储）**
1. 删插件版本字段。
2. plugin-cli 收尾，含 BLIND-13。
3. Goals 进 srcdoc。
4. supersedes 迁移工具，方案已批。
5. draftWords 和 installation_generation 一起改。
6. S 线剩下的：删 HomePluginHost/ProjectPluginPlatform、Inbox/Goals/Feed/Schedule 迁库、Artifact 和过程项合表、113-4 ②。
7. 113-5 ②：自带插件进单扩展进程。

**P 线（权限与调用主体）**
1. P3a：旧账改走统一权限服务，顺序是 consent 和 MCP、BLIND-14、task 和委托、overview_grants→跨空间开关，顺带修 D-13。
2. actor_kind（workAccess 保持严格）、read_only_effects、A-63 删 Fibonacci 校验（含 agent-host execution-plan.ts:18）、BLIND-28 并微包。
3. P3b：11 个跨时间模块＋约 30 个 *-authority；P3c：Skill/Character「谁能改」。

**B2 线（插件＋界面＋首页）**
1. 把 5 条 BP 分支做完，goals 还差三点：provenance、agreement 版本、缺理由标记。
2. 插件组付费结果 C3–C15。
3. 首页三刀，方案已批：<https://claude.ai/artifact/4hrcWnVrkyVKiFLNJyQs13>。
4. 12 类资产剩下的组。
5. 设置三层、权限与放行单页（等 P3a）、四处样稿（已批：<https://claude.ai/artifact/Pyb4ELrJXc5Lurc5M33kFi>）、BLIND-25 讨论并入对话底座（先出样子给用户看）。

**K 线（宿主与 AI 运行）**
1. 平台服务组收尾。
2. kernel 超时后迟到结果的处理、Shelf 非 JSON 结果。
3. L5 剩下的：#2693 三处小修。
4. D 线剩下的：B-02、03③、04、09、10、12、14。
5. 113-8 剩下的：sqlite-baseline 瘦身（三道拒绝保留）、权限矩阵单测（等 P3a）。
6. 3b 一键安装（等 #2656）。
7. 两张总览表合一（等 X 迁库）。

**波 5（最后做）**
- 黄金 E2E 补到 45 条。
- C-07、C-10 补拒绝测试。
- 113-2 留下的 6 项。
- 零特例、零死代码终检。
- SLIM-01..20 对账。
- 更新 #1743。

**已知要修**：
- `security-invariants-plugin-pages` 的 S-47 用例报 `navigator is not defined`，是 U 线删 `?desktop=1` 带来的，公共分支上本来就红。收拢完成后由 B2 线修。
- `health:check` 的「平台点名插件」那一项红，因为公共分支上 design-system 组件板的文件搬了位置，要更新 `tooling/gates/platform-plugin-names.json` 里的豁免路径。路径搬家不算放宽门禁。

**K 线平台服务组已完成**：分支 `k/113-6-platform@f6620da4a2`，基于 e73896a3ec。
- 本机构建通过，60 多个相关测试全过；skill-authoring.e2e、全量测试、安全评审还没跑。
- 等收拢完成后并进公共分支。
- 留给后面的：Prologue SDK 自带的三个记忆上限（换 vendor 要用户点头）；整理时 4096 令牌上限要改成由 prologue-run 传入模型窗口；sessions 把理由截到 120 字、证据截到 4 条（合同常量）；入门资料草稿的 20 分钟时钟。

## 五、收尾流程

1. 子代理把第三节 1～4 并完，让公共分支能编译。
2. 核心线在公共分支上把第四节做完，推之前先 fetch，再 merge。
3. 统筹分领域做一次安全评审，对公共分支头起一次完整测试（推到 `integration/113-final`），修红。
4. #2703 转 ready，入队合入 main，关闭剩下的旧 PR，清理工作树。

## 六、要你定的事

1. **Schedule 归档后保留读权限**：为了让「恢复」能还原，B2 让归档不再清掉读权限，这推翻了 PWA-151。统筹建议同意，因为按决定 70，授权长期有效、撤销才失效。
2. **Prologue SDK 里的三个上限**：记忆草稿最多 16 条、每条 1000 字、引用 200 字。改它们要换 vendor 包。
3. **平台统一的「漏跑 7 天」窗口**（RUN_MISSED_KEPT_MS）：要不要改成插件自定。统筹建议先保留。

## 七、已定口径（今天新增，节选）

- **用户原话**：
  - 队列里不重跑 macOS；所有的先 skip macos；只在 Mac 代码时跑（暂缓）。
  - 认 Rust 测试并删凑数用例。
  - 创作台跨空间保持现状。
  - 目录：默认工作目录保留、绑定照旧自动加、新目录默认可读写。
  - 规则不用填原因；加 ⌘W/⌘1～9/⌘,。
  - 长期说明 AI 只能提议；Feed 改用默认搜索源。
  - 首页：保留自定义网页、每人一份、直接生效、撤一步、先不分享、不限数量。
  - 113-2：CI 台数先不压、只删纯看样子的视觉测试、调用预算只留安全那段。
- **统筹口径**（非用户原话，可改）：
  - direct_person_entry 保留。
  - workAccess 只认宿主入口。
  - 密钥：本人改地址时跟着走，AI/插件/导入改地址时不带。
  - 单机 CAS 不阻断保存。
  - 授权落账只针对「以后替人做」的能力。
  - 付费结果：回来就保存，只有取消、撤权、停用、解绑才丢。
  - home-restore-guard 保留。
  - sqlite-baseline 三道拒绝保留。
  - supersedes 装时同意、只读、求交。

## 八、资料位置

- 各线交接：共享笔记 `handoff-{A,B1,C,D,L5,Q,R,S,U,Z}-1206.md`。
- B2 核对：`b2-bp-audit-1206.md`。
- X 去版本进度：`x-noversion-report.md`。
- K：`k-113-6-a-group-into-final-1206.md`、`k-113-6-3-paid-results-inventory-1206.md`。
- D 核对表：`d-blind-hotpath-audit-1206.md`。
- 跟进清单：scratchpad `codex/l1-followup.md`。

## 九、会话

保留 4 条核心线：X、P、B2、K。其余各线已经归档；U 线还有后台任务没结束，可以从侧栏手动归档。

- 用户 12-06「每个空间一个开关（推荐）」：外部 MCP 客户端按「客户端＋空间」一个开关，存进统一权限服务；读和普通写放行，外发和删除逐项问；单个动作可关；关联目录默认只读（P 线 P3a）。

- 用户 12-06「改 CI，多带 dist-board（推荐）」：ci.yml、full-suite.yml 打包步骤多带 dist-board（d7b0645655，在公共分支上）。摸底全量 123 个红：58 个是这个原因，其余 65 个已按线分派（清单 scratchpad fs-triage/summary.md）。
- 最终安全评审单列 S- 删除：S-upgrade-plugin-steps-scope（X 60785c9499，随升级段删，依据决定 70 零升级引擎、零死代码）；放弃旧数据链删除（数据按 UUID 保留，重装接手）。S-14 改指现存 Rust 用例、S-54 按实际用例名（K e8cfed085d）。
