# 第 113 批交接（2026-12-06 晚，检查点版）

> 远端副本说明：文中「本目录」「笔记目录」指上一任统筹本机的笔记目录，对应本分支的 `specs/slimming-and-unified-permissions/handoff/1206/`。临时目录 scratchpad 里的东西不在远端，需要的都已复制进 `1206/`。

## 〇、一句话

四条核心线（X、P、B2、K）都已停在安全检查点，能编译的代码全部推到公共分支 `batch/113-final`，头是 **`bd73e8f791`**（整仓 build 过）。编译不过的半成品在两条 wip 分支。最后由 PR [#2703](https://github.com/molis-ai/molis-work/pull/2703)（草稿）一次合入 main。

**复查后补的重点（详见第十节）**：① 12-05 九个插件的刷新与分页（`b/113-pl-*-1205`）没进公共分支，之前交接漏列，归 B2；② K 线三个 coding e2e 可能有真的权限回归；③ X 线 SKC-10 有一处断言被放宽要复核；④ 交接只在本机和 Artifact，远端没有。

## 一、分支与工作方式

- **公共分支** `batch/113-final`：只 merge，不 rebase、不强推；推前先 fetch 再 merge。
- **已并入最新 main**（含决定 85 新开发方式 #2708、#2702、#2671），合并提交 e7d36d0b40。
- **半成品分支**（没编译通过，不要直接并）：
  - `x/113-wip-1206` @ d864c2ed7b：测试里版本字段的清理，约 250 个文件；含 plugin-install-cli、probe-plugin-installed 两步安装用例的修法。
  - `k/113-wip-1206` @ aa9fee31d3：B-09/B-12，能编译，但多项安全测试没跑；改了 S-web-sessions、S-return-trip 两条记录，待安全评审。
- **全量测试**：推到 `integration/113-final` 会自动起 full-suite（不要再手动 dispatch，会顶掉在跑的那轮）。
- **CI**：PR 和合并队列不跑 macOS 两片；打包已带上 `dist-board`（d7b0645655，用户 12-06 同意改 CI）。

### 决定 85 新开发方式（main 已定，各线已通知）

- 开工前 30 秒定档 Mode S/L/P/C；碰 C-01..C-12、核心引擎（storage/kernel/@prologue/sdk）、CI 的走 C 档。
- T0：单包编译 + 本模块单测；T1：交付前一次 affected-tests + `pnpm health:check`；T2 全量只在最后（或核心引擎改动后）跑。
- 新测试用 `packages/test-kit` 的 `createIsolatedPluginHarness`，不拉整机。
- `tests/ci-product-subset.txt` 是 main 精选约 80 个文件。
- `pnpm worktree:new`、`pnpm dev:efficiency`；线内互不重叠目录可并发派写手子代理；统筹上下文保持轻。

## 二、全量测试

- **摸底 run 47666504481**（旧头 3b4718575d）：123 个文件红。58 个因为打包漏了 `dist-board`（已修 CI，待下一轮全量确认；其中 35 个浏览器超时未确认同因），其余 65 个已按线分派。第 6 片日志拉不下来，没算进去。清单：本目录 `fullsuite-triage-47666504481.md`。
- **run 47672993009**（头 6c2be694b8，含 dist-board 修复）：已跑完，失败；分拣见第十节第 5 条。
- K 改了 contracts＋kernel（B-14/B-04），按决定 85 必须过一次 T2 全量。

## 三、各线状态

### X 线（插件大一统＋存储）— local_2788f815
- **做完**：删插件版本字段（60785c9499）；删「放弃旧数据」链（数据按 UUID 保留、重装接手）；plugin-cli 收成四条 create/dev/pack/install（BLIND-13，5559e158d6），validate/pack-content/pack-bundled 已删，手册、Skill、S-84、合同已同步。
- **没做完（按优先级）**：
  1. S-skill-authoring 两条（health 唯一剩的安全不变量项）：确认拒绝还在、改指现存用例，没有就补测试。
  2. SLIM-17 `scopeOf`、摸底全量 X 的 17 个红、Goals 存储基线三测（「molis-work.db 结构与基线不符」）。
  3. 并 `x/113-wip-1206`，收尾测试类型错误（本线约 770 处）。
  4. Goals 进 srcdoc；supersedes 迁移工具（方案已批）；draftWords＋installation_generation；S 线余项（删 HomePluginHost/ProjectPluginPlatform、Inbox/Goals/Feed/Schedule 迁库、Artifact 与过程项合表、113-4 ②）；113-5 ② 自带插件进单扩展进程；sync-namespace。
- **已知红**：plugin-install-cli、probe-plugin-installed 两步安装用例（修法在 wip）；S-surface-home-signed 两条 S- 用例（测试还在传 version，B2 转来）；约十个测试夹具带 installation version。

### P 线（统一权限服务）— local_7fc942ce
- **做完**：P3a 的 MCP 每空间一个开关（client:use 存权限服务）、任务授权整删；规则不填原因（33719b6ed9）；A-63（46a68c6f41）；新安全用例 mcp-client-switch 四条，收窄断言在 agent-host-composition；由拒变放逐条写在提交说明里。
- **没做完**：① 摸底全量 P 的 6 个红（project-policy-save 新头已绿）；② BLIND-14 剩余（首次调用自动连项目、workspace_default 需先设计）；③ overview_grants → 个人空间跨空间开关＋D-13；④ actor_kind 合入（c/113-remove-actor-kind）、read_only_effects、BLIND-28；⑤ P3b（核对表已出）；⑥ P3c。
- **已知红**：workflows-delegation W5-01-WORKFLOWS-01（别的线删了 retry 动作，要定归属）；e2e.test.ts 和三个要测试 Chrome 的没跑。

### B2 线（插件＋界面＋首页）— local_e6d768b5
- **做完**：技能删除去版本比对；Goals 余项；付费结果 C3/5/8/11/12/13/15；首页第一刀前半（`surfaces.home-layout.read/save/undo/reset@1`，每人一份块排法、调整、撤销、恢复默认，三语/文档/Skill 同步）；修了删版本后首页 compose_failed 等红。
- **没做完**：① 首页第一刀后半（按条纠正并进排法、删 home_order）；② 摸底全量 B2 的红（Goals 8、插件 7、工作台 e2e 13，另 4）；③ plugin-callers PW-6 改游标分页结构；④ C14 PPT 上限、Todo 标题截断（交插件定，截了明示「还有 N」）；⑤ 首页第二、三刀；12 类资产；U 线余项；设置三层与四处样稿；BLIND-25。
- **已知**：首页「调整」没有 e2e，也没截图（本机没测试 Chrome）。

### K 线（宿主＋AI 运行）— local_6d30ae0c
- **做完**：kernel 迟到结果/置物架；L5 #2693；3b 打包动作 `plugin_builder.package@1`；S-14/S-54 记录；B-02 桌面冷启动；B-14＋B-04；B-10＋B-03③；action-read-history；QRF-04。sqlite-baseline 三道拒绝保留。
- **没做完**：① 摸底全量 K 的 8 个红（cli-protocol、web-route-table、context-ledger、knowledge-round-fact、coding-product-http、coding-git-handoff/coding-inputs/code-incremental 三个 e2e）；② B-09/B-12（在 wip 分支）；③ 3b 页面按钮（随 K2-c）；④ 两张总览表合一（等 X 迁库）；⑤ 权限矩阵单测。
- **已知红**：plugin-trust-view、plugin-lifecycle 两例、broken-package-uninstall 一例（非 K 改动，要查归属）。B-10 记录跳转没在浏览器看过。

## 四、收尾流程

1. 看 run 47672993009 结果，按线分派剩余红（先在新头确认）。
2. 各线按第三节顺序继续；X 先并 wip、清 S-skill-authoring。
3. 波 5：黄金 E2E 补到 45；C-07/C-10 拒绝测试；113-2 留下的 6 项；零特例零死代码终检；SLIM-01..20 对账；更新 #1743。
4. 统筹按领域派 Opus 只读安全评审（单列下面第六节的 S- 变动）；头推 `integration/113-final` 跑全量；修红。
5. #2703 转 ready，入队合入 main；关旧 PR、清工作树。

## 五、要用户定（攒着一起用白话弹窗问，带「（推荐）」）

**早先留下的**
1. Schedule 归档后保留读权限（推翻 PWA-151）——建议同意。
2. 换 vendor 包解除 Prologue SDK 三个记忆上限（16 条/1000 字/引用 200 字）。
3. 平台统一「漏跑 7 天」窗口（RUN_MISSED_KEPT_MS）改插件自定——建议先保留。

**X 线**
4. 功能已按决定 70 删掉的那批 S- 用例：删并写依据（X 推荐）还是改写。涉及 S-84 kept_data、S-147 badUpgrade、B47-K1 discard、RAC-25 preflight、S-75 停用替换、S-18 preflight。

**P 线**
5. 自带 Agent 改为按空间默认读写（原来逐项授权）。
6. 免权限的系统动作不能按客户端关。
7. 关掉单个动作，不收回经其他动作已持有的权限。
8. 打开时不再查可用性（删 RAC-1331）。

**K 线**
9. B-10 记录跳转：少了「页面开着才算」的核对和会话页提示，是否接受。
10. B-09 外观通知改绑本机登录。
11. B-12 kit 缓存不做（守 C-09）。
12. 起不来的依赖不挡下游（保持现状）。

**B2 线**
13. 新装插件的首页块排到最后但默认隐藏（默认首页不变），还是默认显示。

## 六、最终安全评审要单列的 S- 变动

- S-upgrade-plugin-steps-scope 记录与两份测试删除（X 60785c9499；依据：决定 70 零升级引擎、零死代码）。
- 放弃旧数据链删除（数据按 UUID 保留）。
- S-14 改指现存 Rust 用例、S-54 按实际用例名（K e8cfed085d），断言未动。
- P3a：任务授权整删（D-23，删除清单已批，加收窄断言）；mcp-client-switch 四条新用例；由拒变放见 P 提交说明。
- K wip：S-web-sessions、S-return-trip 记录改动（未并入公共分支）。
- 上面第五节第 4 项那批 S- 用例的去留。

## 七、已定口径（节选，完整见旧版交接第七节）

- **用户原话（12-06）**：队列不跑 macOS；改 CI 多带 dist-board；认 Rust 测试删凑数用例；创作台跨空间保持现状；目录（默认工作目录保留、绑定照旧自动加、新目录默认可读写）；规则不填原因；⌘W/⌘1～9/⌘,；长期说明 AI 只能提议；Feed 用默认搜索源；首页（保留自定义网页、每人一份、直接生效、撤一步、先不分享、不限数量）；外部 MCP 每空间一个开关。
- **统筹口径（非用户原话，可改）**：direct_person_entry 保留；workAccess 只认宿主入口；密钥随本人改地址走；单机 CAS 不阻断保存；付费结果只有取消/撤权/停用/解绑才丢；home-restore-guard 保留；sqlite-baseline 三道拒绝保留；supersedes 装时同意、只读、求交。

## 八、资料位置

- 本目录（`~/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/`）：
  - 各线检查点：`handoff-{X,P,B2,K}-1206b.md`
  - 旧版总交接：`batch-113-handoff-1206.md`
  - 早前各线：`handoff-{A,B1,C,D,L5,Q,R,S,U,Z}-1206.md`
  - 其他：`b2-bp-audit-1206.md`、`x-noversion-report.md`、`k-113-6-*.md`、`d-blind-hotpath-audit-1206.md`
- 统筹提示词：`batch-113-coordinator-prompt-1206.md`（已同步本版）。
- 方案 Artifact：首页 https://claude.ai/artifact/4hrcWnVrkyVKiFLNJyQs13 ；权限样稿 https://claude.ai/artifact/Pyb4ELrJXc5Lurc5M33kFi 。

## 九、会话

保留四条核心线 X、P、B2、K，都已停下待命。U 线（local_85be3b07）空闲，可归档。

## 十、复查补记（交接后核对工作树与各线笔记时发现的）

### 1. 12-05 插件刷新与分页（pl-*）没进公共分支 —— 最大的遗漏
12-05 的 Codex 写手给 9 个插件做了「刷新声明、按对象失效、游标分页」，都依赖 X1 #2646。这批改动**一条也没并进 `batch/113-final`**，之前两版交接都没列：
- 已推送的 wip 分支（各 1～2 个提交）：`b/113-pl-goals-1205`（另含事件配置去单人 CAS）、`b/113-pl-images-1205`（付费图片保留、去 20 条上限）、`b/113-pl-issues-1205`、`b/113-pl-jelly-1205`、`b/113-pl-todo-1205`、`b/113-pl-work-brief-1205`。
- 原来只在本机工作树、从没提交的三条，复查时统筹代为提交并推送（未编译、未测试）：`b/113-pl-ai-1205`@60daf51fc3、`b/113-pl-content-1205`@a36f12d020（Pages、Form、Dataset、PPT、Workflows）、`b/113-pl-git-1205`@03a6447040。
- 各写手报告在本目录 `pl-*-1205-codex-report.md`；相关的平台上限清单在 `l2-backlog-1205.md`（presentation subjects 上限、搜索 50 条等，要改成游标分页并单列「由拒变放」）。
- 与 B2 已并入的 `b/113-b2-refresh-5`（Feed、Inbox、Pages、PPT、Form）有重叠，要先对一下哪些已被覆盖。**归 B2 线**，排在首页 1b 之前或同优先级。

### 2. 各线笔记里有、正文漏写的
- **X**：`plugin-upgrades` 的 SKC-10 有一处断言被放宽，必须复核（不许为变绿放宽）；B47-K1/K2 用例删了但 `S-package-install-sheet.md` 没改；supersedes 方案在 `x-supersedes-plan-1206.md`。
- **P**：`computer-policy` 还有 1.5 秒安静窗和「窗口标题含 Molis Work 就拒」，与 C-07（按真实 PID 隔离自身窗口）不符；`plugin_consents` 与 `consent-ledger` 两本并行账要并进统一权限服务（P3b）；早先的 e2e 红没查：write-checkers-settings PA-41/43、git-edit-conflict-drafts F-plugins-rest-w2-12、project-settings-standalone 超时。
- **K**：coding-git-handoff、coding-inputs、code-incremental 三个 e2e 日志里都有 `index_update_failed actions.forbidden`，**可能是真的权限回归**，要先查；plugin-lifecycle 两例是 `listGrants` 没带调用方身份；K 早先留下的：4096 令牌上限改由 prologue-run 传入模型窗口、sessions 理由截 120 字/证据截 4 条（合同常量，按决定 70 应归插件）、入门资料草稿的 20 分钟时钟。
- **B2**：权限与放行单页原来写「等 P3a」，P3a 已推，现在可以开工；首页第二刀要删 `horizontal/home`；第三刀等 S05 `capture.quick_entries`。
- **归属不明**：`workflows-delegation` W5-01 红，是某条线删了 `workflows.instances.retry`，要查是谁删的、删得对不对。

### 3. 工作树
- 共 100 个工作树。除上面三条 pl 外，还有几处没提交的改动，大部分已在公共分支里，差异已存成补丁放在本目录：`113-x-noversion-1206.patch`（X）、`113-s-signed-role.patch`（S 线旧活，85% 已在）、`113-p-x3fix.patch`（P，2 个文件，约一半不在）、`113-x-batch-final.patch`（1 行，已在）。
- 其余本地未推的提交都已核过：b2-2625 只是合 main；x-cli-1205 已被 5559e158d6 取代；g-113-macos-sel 已被 #2702 取代。
- 不属于 113 的工作树有未推送的提交，别动：`panorama-decision-86`、`roadmap-decision-86`、`arch-governance-20261128`、`review-108-45c156`、`codex-bl-*`。
- 113 合入后按常设授权清理已合并、干净的工作树。

### 4. 其他
- 第二轮全量 run 47672993009（头 6c2be694b8）结果：失败，31 个作业红、2 个过。分拣见本目录 `fullsuite-triage-47672993009.md`，摘要在下面第 5 条。
- 还开着、但不属于 113 的 PR：#2668（Billing 同步额度，草稿）、#2319、#2317（CI 试验草稿）、#2260（个人同步 M1-B3）。
- 109 批已在 11-30 合入（#2371），没有单独遗留；只在 113 代码里删的问题按「随 113 删除」处理。
- 本会话还开着一个监视公共分支推送的后台脚本；自动入队脚本的名单已空。
- 本交接和各线笔记**只在这台机器的笔记目录和 Artifact 里**，远端仓库没有。如果下一任统筹在别的机器，需要先推到远端（例如原来的 `docs/batch-113-coordinator-handoff` 分支）。

### 5. 第二轮全量分拣（run 47672993009，头 6c2be694b8；第 19 片日志拉不下来）
- 可见 156 个文件红：比摸底轮少掉 62 个、仍红 62 个、新红 94 个。全文：本目录 `fullsuite-triage-47672993009.md`。
- **dist-board 打包修复有效**：找不到 dist-board 的报错清零；摸底时 36 个页面等待超时里 28 个消失。仍红的：plugin-trust-view（workbench 缺 `renderMolisWorkPrimitiveCatalog` 导出）、fill-message（思考预算词条）、interaction-client，以及 8 个页面超时（goal-closure-refusal、goal-event-document、goals-proposal、memory-session-ui-decisions、plugin-frame-readiness、work-brief-page、write-checkers-settings、interaction-client），没诊断。
- **新红的主因是删插件版本字段（X 60785c9499）后测试夹具和部分代码没跟上**：
  - 约 30 个文件报「只有声明的插件不能写 "version"」：测试还在写 version，修法多半就在 `x/113-wip-1206` 的 250 个文件里。
  - 约 30 处 `no such column: v.producer_plugin_version`（如 demo-plugin-sample，在存储查询里）：**代码或 SQL 还在读已删的列，是真缺陷**，归 X。
  - 6 个 `surfaces.compose_failed`、4 个「molis-work.db 结构与基线不符」。
  - 约 49 个安装/升级/生命周期测试是断言不符，消息都指向已删的版本、升级、两步安装行为：按第五节第 4 项「删用例写依据还是改写」的用户决定处理，不许放宽断言。
- **Sync Worker** 集成测试 PCSYNC-01/11/12/15/22 红，没和上轮对比，要查（可能与 B2 首页排法走个人配置同步或删版本有关）。
- 按文件名粗分的新红：X 约 45（插件、成果、升级、生命周期、技能、一批 security-invariants）；P 2（plugin-permission-switch.e2e、security-invariants-local-mcp）；B2 约 30（首页与呈现位、todo、work-brief、feed、kit、goals 配置等）；K 约 12（automation 推荐与采纳、assistant-methods、cognia-runtime、cross-device-launcher、prompt-registration、schedule-one-off-tasks 等）。
- **建议顺序**：X 先修 `producer_plugin_version` 并并入 wip、清掉 version 夹具，然后再跑一轮全量看真正剩下的红，再分派；不要在这轮结果上逐个修。
