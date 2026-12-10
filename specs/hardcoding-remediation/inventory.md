# 写死逻辑盘点清单（附录 A）

[返回方案](spec.md)

**盘点方式。**
- 2026-12-08 起四路只读扫描，基于 main `55c2e7b63e`；
- 2026-12-09 按 main `9dfc41a4cd` 与在途 PR 对账，每条都回到代码前后文核实过；
- 2026-12-09 晚按 main `e12758fba9` 再对账一次：状态列与移动过的行号已更新；
- 不含 `vendor/`、`node_modules/`、`dist/`、测试、`scripts/`、`tooling/`、`specs/`、`docs/`；
- 行号以盘点时的提交为准，开工前按 Step 0 以实码复核。

**「组」列**对应 [spec 第 7 节](spec.md#7-整改项与分批step-0)的分组。

**「状态」列：**
- **待做**：本方案负责；
- **已合 #N**：主线已修；
- **在途 #N**：已有 PR 在改，合入后复核，没改干净的回到本方案；
- **127**：归第 127 批提示词治理；
- **例外**：按 R8 保留。

## A1. 平台↔插件耦合

| # | 位置 | 写死了什么 | 换场景会坏在哪 | 组 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 1 | `apps/local-host/src/project-catalog.ts:172-191` | 伙伴插件：自带插件走 `requiredCompanions`，外装插件只认 `enable_with` | 外装插件的伙伴关系不完整 | A1 | 待做 |
| 2 | `apps/local-host/src/project-catalog.ts:259` | `projectPluginRequirements(db,id,p=>BUILTIN_PLUGIN_REGISTRY.has(p))` | 同步来的项目永远报第三方插件「未安装」 | A1 | 待做 |
| 3 | `apps/local-host/src/plugin-directory.ts:52-58` | `builtinMarks` 只给自带插件「伙伴 / 依赖」标记 | 外装插件在目录里缺标记 | A1 | 待做 |
| 4 | `apps/local-host/src/local-owner-permissions.ts:65`、`native-content-permissions.ts:7` | `manifest.kind === "native"` 时本人自动持有全部动作权限 | 同样的 Manifest，外装插件权限模型不同 | A3 | 待做（Q3 已定） |
| 5 | `apps/local-host/src/permission-host.ts:677-682` | 只给自带插件在启用时记同意 | 同上 | A3 | 待做（Q3 已定） |
| 6 | `apps/local-host/src/page-routes.ts:10`、`web-project-pages.ts:181,228`、`web-project-platform-routes.ts:189-191` | 只按 `shippedParts()` 匹配 `page_routes` 与 `routes` | 外装插件声明的页面路由 404 | A2 | 待做 |
| 7 | `apps/local-host/src/project-action-availability.ts:100`（`reachEntry`）、`partition-plugin-host.ts:523-530` | 可达性只判自带插件 | 两套可达模型 | A2 | 待做（#2801、#2854 已合；复核仍分自带 / 外装两支） |
| 8 | `apps/workbench/src/plugin-catalog.ts:76-120` → `immersive-navigation.ts`、`navigation-surfaces.ts`、`immersive-shell.ts:65` | 导航面板、深链别名在构建时冻结 | 外装插件没有目录面板和深链 | A4 | 待做 |
| 9 | `apps/workbench/src/plugin-workbench.ts:88-206`、`stage-renderers.ts:39` | 搜索行、记录行、样式特性只读编译期目录 | Manifest 写了「三方平等」，运行时只读自带插件 | A4 | 待做 |
| 10 | `apps/workbench/src/plugin-settings-catalog.ts` | 设置页只列自带插件 | 外装插件没有设置页 | A4 | 已合 #2802 |
| 11 | `apps/local-host/src/observation-host.ts:187` | 观测登记读旧注册字段 | 外装插件声明不了观测 | A1 | 已合 #2802（改读 `PluginManifest.observation.coverage`） |
| 12 | `apps/local-host/src/builtin-sync.ts:8-14`、`sync-activation.ts:16` | 同步集合只认自带插件的代码绑定 | 外装插件声明 `sync.collections` 无效 | A6 | 待做 |
| 13 | `apps/local-host/src/memory/memory-plugin-scene.ts:109-118` | 记忆场景首次读取后缓存到重启 | 新装插件的场景要重启才认 | A1 | 待做 |
| 14 | `apps/local-host/src/judgment-rules-host.ts:25` | 规则目标只读自带插件的 `subject_offer_choices` | 外装插件的选项当不了规则目标 | A1 | 待做 |
| 15 | `apps/local-host/src/state-machine-registry.ts:17-23` | Home / 项目作用域按自带插件判 | 外装个人空间插件被判成项目作用域 | A1 | 待做 |
| 16 | `apps/local-host` 约 6 处（`permission-host.ts:679`、`project-host.ts:706`、`project-workspace-actions.ts:167`、`project-plugin-enablement.ts:58`、`personal-sync.ts:32`、`project-plugin-stages.ts:288`） | `builtinPluginByProjectKey(k) ?? builtinPluginByManifestId(k)` | 短 key 与 UUID 两套身份，下游到处分支 | A5 | 待做 |
| 17 | `artifact-type-registry.ts:162-171`、`onboarding-takers.ts:37-42` 等 | 「自带 + 外装」合并逻辑各写一份 | 缺统一目录口 | A1（P1） | 待做；类型作用域部分已合 #2809 |
| 18 | `horizontal/agent-host/src/adapters/prologue-surfaces.ts:286,293`、`apps/local-host/src/agent-definitions/system-prompts.ts:34`、`horizontal/agent-host/src/taskboard-prompt.ts:17`、`apps/local-host/src/assistant/assistant-review-words.ts:26` | 提示词和文案里写「Coding」 | 停用或替换 Coding 后引导错误 | A1 | 待做（提示词正文随 127 搬迁时改为按能力描述） |
| 19 | `apps/workbench/src/browser/knowledge/common.ts:57` | `if (/coding/u.test(name)) return "Coding";` | 名字带 coding 的读者都被标成 Coding | A1 | 待做 |
| 20 | `modules/projects/presets/default-project-plugins.json:3` | 平台模块里写 Schedule 的 UUID | 门禁只扫 TS，漏掉了 | A1 | 待做（Q5 已定：挪到 `release-profiles.json`；等 #2896 合入，撞 `apps/workbench/src/index.ts`） |
| 21 | `packages/contracts/src/platform/ui.ts:38-39`、`apps/workbench/src/plugin-workbench.ts:103-104`、`page-assets.ts:144` | 合同枚举 `coding-basics` / `coding-companions`；Coding 样式注入外壳 | 新样式特性要改合同 | A4 | 待做 |
| 22 | `horizontal/agent-host/src/adapters/prologue-action-gateway.ts:58,468` | `official` 进入给模型的能力发现结果 | `official` 只准显示，不准影响选择 | A1 | 待做 |
| 23 | `apps/local-host/src/plugin-artifact-refresh.ts:6,33` | 30 秒 `setInterval` 兜底刷新 | 固定轮询 | A1 | 待做 |
| 24 | `apps/workbench/src/side-panel-browser.ts:268`、`side-panel-computer.ts:171` | 1500 ms 轮询审查状态 | 固定轮询 | A4 | 待做 |
| 25 | `apps/workbench/src/browser/plugin-frame/parent.ts:840` | `location.reload()`（`refreshShell`） | — | — | 已合 #2808（删 `refreshShell`） |
| 26 | `apps/workbench/src/scripts/context-onboarding.ts:335,346` | 引导文案默认有 Goals、Todo | 仅显示 | A4 | 待做（低） |

## A2. 业务上限、超时与截断

| # | 位置 | 写死了什么 | 静默？ | 组 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 1 | `horizontal/agent-host/src/adapters/prologue-run-start.ts:34` | `max_turns > 100` 拒绝；合同只要求 ≥1 | 显式 | C4 | 待做（Q1：删除） |
| 2 | `apps/local-host/src/assistant/assistant-round-start.ts:12`、`prologue-node-port.ts:50`、`prologue-frozen.ts:118` | 每轮 60 轮、子代理 20 轮、计划轮数公式 | 显式 | C4 | 待做（Q1：设置可调） |
| 3 | `apps/local-host/src/assistant/assistant-delegation.ts:36`、`assistant-continuations.ts:246` | 5 个子任务、2 次追问、8 轮自动续做、每项工作 5 条跟进 | 显式 | C4 | 待做（Q1：设置可调；「每项工作 5 条跟进」已合 #2866） |
| 4 | `apps/local-host/src/connectors/mcp-transport.ts:186,878,990,1715`、`connectors/actions.ts:399` | MCP 调用与读取 30 秒强杀 | 显式 | C3 | 待做（#2815 未覆盖这两个文件） |
| 5 | `apps/local-host/src/connectors/cli.ts:153,170` | 连接器 CLI 固定超时 | 显式 | C3 | 已合 #2815 |
| 6 | `apps/local-host/src/plugin-vcs-service.ts:46-47`、`plugin-source-pull-service.ts:188` | git 读 10 秒 / 写 120 秒 | 显式 | C3 | 已合 #2815 |
| 7 | `apps/local-host/src/model-draft.ts:12,44` | 起草 120 秒；用途 80 字、材料 6 万字上限 | 显式 | C3 | 超时已合 #2815；字数上限待做 |
| 8 | `horizontal/agent-host/src/adapters/prologue-node-port.ts:92-93` | 后台每会话 4 个、工具 schema 32 个后延迟、观察 1000 行 / 64 KB、图片 4 张、正文 2.4 万字、不可信材料 2 万字 | 部分静默 | C4 | 待做 |
| 9 | `horizontal/agent-host/src/adapters/prologue-node-kit.ts:102,236` | 组合指令超过 6.4 万字拒绝开轮 | 显式 | C4 | 待做 |
| 10 | `apps/local-host/src/assistant/assistant-service.ts:352`、`assistant-service-shared.ts:40`、`assistant-outcomes.ts:80` | 草稿超过 2 万字拒存；发送与回答同上限 | 显式 | C1 | 待做（草稿不拒存；发送按 Q2） |
| 11 | `apps/local-host/src/assistant/assistant-inputs.ts:167-171` | 选区、材料各截 4000 字，整条截 2 万字 | **静默**，且是本人输入 | C1 | 待做（Q2：改引用；本人输入不截） |
| 12 | `apps/local-host/src/assistant/assistant-subtask-reports.ts:71`、`assistant-dispatch.ts:152-154` | 子任务汇报截 1400 字；交接只留最近 8 条请求与 1500 字 | 静默 | C1 | 待做 |
| 13 | `horizontal/agent-host/src/code-intelligence/index.ts:56,381,407` | 引用与符号只给前 50 条 | 静默 | C2 | 待做 |
| 14 | `apps/local-host/src/system-materials-actions.ts:268,288-292` | 先截到 2000 个文件、深度 8，再分页 | 静默 | C2 | 已合 #2834（不再先截；深度改 `LIST_L5_MAX_DEPTH = 64`） |
| 15 | `apps/local-host/src/assistant/assistant-work-reads.ts:67,123`、`assistant-surface-http.ts:36`、`assistant-memory-sources.ts:87` | 只读最近 30 轮、40 条关系 | 静默 | C2 | 待做 |
| 16 | `horizontal/knowledge/src/organize.ts:119,349`、`apps/local-host/src/knowledge-actions.ts:237` | 每项目每天 100 条、60 万字 | 显式 | C4 | 待做 |
| 17 | `apps/local-host/src/assistant/assistant-memory-bridge.ts:111`、`horizontal/memory/src/service.ts:342` | 每轮召回 16 条 / 3000 字；默认 8 条 / 2000 字 | 有回执 | F1 | 待做（Q4） |
| 18 | `packages/contracts/src/services/agent-host-write-checkers.ts:66`、`horizontal/agent-host/src/write-checker-actions.ts:56` | 本人配置的写入检查最长 60 秒 | 显式 | C3 | 待做 |
| 19 | `apps/local-host/src/source-pull-intent.ts:12-14,24-27` | 拉取 20 条、1 MB、15 秒 | 对插件静默 | C3 | 待做（时限部分以 #2815 合后为准） |
| 20 | `apps/local-host/src/action-call-log.ts:45-47,91` | 动作日志只留 2000 / 1000 / 200 条 | 静默 | C5 | 待做 |
| 21 | `apps/local-host/src/assistant/assistant-followups.ts:363,375` | 第 51 条关注规则挤掉最早一条；20 个界面 | **静默丢本人配置** | C5 | 已合 #2866 |
| 22 | `apps/workbench/src/browser/plugin-frame/materials-picker.ts:10,61`、`knowledge/picker.ts:21` | 插件请求的 `max` 被压到 30 | 静默 | C5 | 待做 |
| 23 | `packages/contracts/src/services/materials.ts:145-151`、`knowledge.ts:17`、`platform/plugin-agent.ts:160` | 附件 20 份、每次 10 万字、每文件 6 万字；知识每轮 6 万字；Skill 正文 2 万字；Skill 用例 5 个 | 显式 | C4 | 待做（逐项判断是否 L5；Skill 用例 5 个已合 #2866） |
| 24 | `apps/workbench/src/agent-review-surface.ts:409,424` | 批准前 diff 只渲染 600 行 | 有提示、看不全 | C6 | 待做（`C-08` 知情批准） |
| 25 | `apps/local-host/src/computer/computer-ocr.ts:21-32`、`computer-windows.ts:9,18`、`computer-records.ts:63,121` | OCR 80 行 × 200 字、窗口 12 个、操作记录只留最后 400 步 | 静默 | C2 | 待做 |
| 26 | `horizontal/agent-host/src/adapters/prologue-node-port.ts:178`、`prologue-messages.ts:35`、`prologue-conversation-board.ts:40,54,219` | 「让出这些文件」只通知前 5 个会话；重叠检测只看 40 个路径 | 静默 | C2 | 待做 |
| 27 | `modules/local-collab/src/im/reads.ts:24`、`horizontal/blueprints/src/store.ts:112,115`、`apps/local-host/src/assistant/assistant-store.ts:349` | `LIMIT 80` / `LIMIT 50`，无游标 | 静默 | C2 | 在途 #2932（IM）；蓝图已合 #2857；助理存储待做 |
| 28 | `apps/local-host/src/assistant/assistant-task-reports.ts:53,162` | 重试 5 次后静默放弃汇报 | 静默 | C7 | 待做 |
| 29 | `plugins/official-integrations/catalog/src/services/gmail/history-cursor.ts:31-36`、`provider-sync.ts:124-125` | 首次或恢复同步只拉 25 封未读，水位线跳过其余 | 静默 | 插件自管 | 待做（插件内小 PR） |
| 30 | `apps/local-host/src/material-source-providers.ts:187` | 字幕少于 30 段或 200 字母就丢弃 | 静默 | E3 | 待做 |
| 31 | `plugins/native/feed/src/information-plan.ts:16`、`coding/src/cooperation.ts:16`、`modules/shelf/src/clipboard-store.ts:7`、`issues/src/browser/capture.ts:10`、`review.ts:7` | 20 条给模型、委派 3 跳、剪贴板 10 条、120 秒放弃 | 部分静默 | C5 / 插件自管 | 待做（剪贴板 10 条已由 #2866 登记为防腐规范 §4.5 有界环表，转例外） |
| 32 | `apps/local-host/src/connectors/store.ts:1266-1267` | 10 分钟内 2 到 3 次失败才提醒 | — | 插件自管 | 待做（低） |
| 38 | `packages/contracts/src/services/agent-definitions.ts`、`apps/local-host/src/agent-definitions/`、`horizontal/agent-host/src/adapters/prologue-role-materials.ts` | 本人改写的角色提示词原限 20,000 字 | 全文保存、导入与同步；超过单轮预算时按需读取原文 | 决定 91 后续 | 已合（本工作树） |
| 39 | `packages/contracts/src/platform/composer.ts`、`apps/workbench/src/browser/plugin-frame/composer-source-picker.ts` | 来源搜索词限 200 字 | 保留 S-composer-source-call，超限显示提示，原词可以修改后重试 | 决定 91 后续 | 已合（本工作树） |
| 40 | `packages/contracts/src/services/agent-interaction.ts`、`packages/plugin-sdk/src/question-rules.ts`、Prologue 内建 `ask-user` | 模型原可指定文本回答上限 | Molis 题型、卡片及 Coding 已移除该字段，开题时丢弃模型声明的字数；固定 SDK 仍在工具 schema 中列出它 | 决定 91 后续 | 部分完成（待 SDK 工具合同） |
| 41 | `modules/local-collab/src/identity.ts`、`src/im/writes.ts`、`apps/workbench/src/discussion-unified.ts` | 姓名 40、群名 80、话题 120、分享说明 12,000 | 四项服务端长度拒绝已移除；姓名和话题控件限长，当前项目群自动建立，回复一键分享，没有群名或说明输入框 | 决定 91 后续 | 部分完成（两项无现有控件） |

**例外（按 R8 保留并补注释）：**
- `MCP_MESSAGE_MAX_BYTES`、`material-documents-parser.ts:8-11` 防压缩炸弹、`terminal-pty.ts:27`、`MAX_REGEX_REPEAT_COUNT`、上传与包体积上限（`L5`）；
- `modules/local-collab/src/identity.ts:13` 匿名请求限速（`C-01` / `L5`）；
- SVG 清洗深度（`C-05`）；扩展进程探测超时；
- 宿主同步等插件回答的 30 秒（`L5`，§4.2）。

## A3. 语言、地区、时间与显示文案

| # | 位置 | 写死了什么 | 换场景会坏在哪 | 组 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 1 | `horizontal/agent-host/src/adapters/prologue-confirmed-plan.ts:240-613`、`prologue-plan-progress.ts:164-185` | 计划步骤状态写中文备注再读回 | 改字即丢状态 | — | 已合 #2800 |
| 2 | `horizontal/agent-host/src/adapters/prologue-stream.ts:128-136,626-672`、`coding/src/continuation.ts:87`、`timeline.ts:437`、`report.ts:195`、`run-facts.ts:37` | 停止原因与「上下文整理」按中文认 | 同上 | — | 在途 #2810（agent-host 部分已合 #2800） |
| 3 | `packages/contracts/src/platform/model-prompts.ts:29-38` + 约 70 对 `prompts/*.md` / `*.en.md` | 提示词按界面语言挑版本，日文拿中文 | 日文用户 | G | 127 |
| 4 | `packages/kernel/src/contextual.ts:172-460` | 判断框架三语内联、默认 `zh`、按汉字猜语言 | 第四种语言变成中文 | G | 127 |
| 5 | `horizontal/agent-host/src/adapters/prologue-action-tools.ts:108` | 工具标签「读取 / 不可撤回 / 修改」 | 模型可见文本中文 | G | 待做（补进 127） |
| 6 | 约 885 处动作与 schema 的中文 `title` / `description` | 作为工具说明发给模型 | 同上 | G | 127（`model_description`） |
| 7 | `horizontal/agent-host/src/adapters/prologue-surfaces.ts:221-293`、`prologue-run.ts:170,217,232`、`character-import.ts:19-20` | 侧栏浏览器、桌面操控、任务板、界面控制的中文指引 | 同上 | G | 127 |
| 8 | `apps/local-host/src/computer/computer-driver.ts:54-71`、`computer-act.ts:3-16,47-60` | 观察文本中文；选择器要模型写「按钮:保存」 | 模型必须用中文角色名 | G | 待做（补进 127，改按 AX role） |
| 9 | `apps/local-host/src/assistant/assistant-round-materials.ts:93-247`、`assistant-dispatch.ts:165-169,221`、`assistant-delegation.ts:59-60,196` | 每轮上下文中文；内联三语表默认 `zh` | 同上 | G | 待做（补进 127） |
| 10 | `plugins/native/coding/src/continuation.ts:17-19,133-150`、`routes-timeline.ts:85-110`、`browser/main/click-commit.ts:10-29`、`run-folds.ts:20-35`、`history-digest.ts:164` | 续轮与计划调整的中文提示词，并按标记拆回 | 改字即坏 | B7 | 在途 #2824（标记）；提示词正文归 127 |
| 11 | `apps/local-host/src/assistant/assistant-service-shared.ts:140`、`assistant-work-reads.ts:89` | 交接轮靠 `HANDOVER_MARK` 前缀认 | 改字即坏 | R4 | 待做（改 `turn.origin = "handover"`） |
| 12 | `horizontal/agent-host/src/reviews.ts:186-196`、`apps/workbench/src/agent-review-surface.ts:215-223,385` | 授权目标回落按中文 `label` 认 | 权限路径靠文案 | — | 已合 #2800 |
| 13 | `plugins/native/pages/src/store.ts:140,388,467,473`、`workflows/src/store.ts:264`、`modules/judgment-rules/src/record-rules.ts:37-39`、`inbox/src/pages.ts:44` | 「未命名文档 / 文件夹」「材料整理」存进数据 | 英日用户的数据里是中文 | D6 | 待做（PPT 那处归「批次外 4 处」） |
| 14 | `plugins/native/workflows/src/model.ts:257-454`、`browser/link.ts:14-21`、`chain.ts:5`、`handoff.ts:95` | 模板占位符 `{标题}`、`{正文}`；输出剥 `标题：` | 英日用户要打中文 | D4 | 待做 |
| 15 | `apps/local-host/src/agent-definitions/skill-connector-categories.ts:104-111`、`automation-recommender/report-document.ts:3-41`、`apps/mcp/src/action-tools.ts:81-110`、`gmail/recent-mail.ts:10-11` | 内联三语表默认 `zh` | 第四种语言变中文 | G / R6 | 模型可见的归 127；界面的待做（#2859 在改同处语言匹配，合后复核） |
| 16 | `plugins/native/issues/src/naming.ts:26-28,61` | 按文字猜标题语言 | 韩文得到中文标题 | G | 待做（补进 127） |
| 17 | `apps/local-host/src/connectors/actions.ts:758`、`character-native-execution.ts:80` | 按 `error.message` 或中文前缀判断 | 改字即坏 | — | 已合 #2842、#2843 |
| 18 | `modules/local-collab/public/client.js:12-21`、`continuity.html:2` | 写死 `zh-CN`，无 `t()` | 英日用户 | D5 | 待做（与 BL-post113-ui-copy-audit 合并处理） |
| 19 | `apps/workbench/src/browser/work-records/common.ts:64`、`goals/src/momentum-cadence.ts:12-18`、`jelly/src/overview.ts:60`、`jelly/src/plugin.ts:40`、`pages/src/editor-insert-menu.ts:49`、`workflows/src/model.ts:64,426` | 「今天」按 UTC 算 | 东八区早 8 点前、美洲晚上日期错 | D1 | 待做（工作记录在途 #2858） |
| 20 | `plugins/native/schedule/src/actions.ts:44,150`、`reminders.ts:40`、`apps/local-host/src/assistant/assistant-rule-actions.ts:56`、`todo/src/store-normalize.ts:39` | 时间示例写 `+08:00` | 模型照抄 | D2 | 待做 |
| 21 | `packages/plugin-sdk/src/ui/calendar.ts:10,51`、`jelly/src/browser/util.ts:17` | 一周从周一开始 | 周日开头的地区 | D3 | 待做（`calendar.ts` 在途 #2858） |
| 22 | `plugins/native/ppt/src/pptx.ts:34-95` | 文字写死 `lang="zh-CN"` | 拼写检查与字体回退 | D3 | 待做 |
| 23 | `apps/workbench/src/browser/plugin-frame/parent.ts:945`、`horizontal/plugin-studio/src/sandbox-preview-html.ts:47`、`form/src/fillpage.ts:64-65`、`project-home-custom-block.ts:185,208`、`apps/cli/src/protocol.ts:75` | 语言回落写死 `zh-CN` | — | R6 | 待做 |
| 24 | `modules/shelf/src/ocr.ts:8-15`、`apps/local-host/src/material-extraction.ts:12` | OCR 语言只有中英日 | 其他语言 | D3 | 待做（低） |
| 25 | `apps/local-host/src/home-actions.ts:62-63`、`inbox/src/scenes.ts:14`、`feed/src/scenes.ts:17`、`modules/characters/src/service.ts:53`、`character-native-execution.ts:48` | 默认规则与角色指令中文 | 模型可见 | G | 127 |
| 26 | `modules/shelf/prompts/shelf.summarize.*.en.md:2` | 按「中文字数」计长度 | — | G | 127 |
| 27 | `apps/workbench/src/browser/characters/client.ts:118`、`cognia/src/browser/submit.ts:120` | 用 `textContent` 判断状态 | 低 | R4 | 待做（低） |

**规模数字（仅产品代码，供参考，不作为门禁）：**
- 约 5660 处错误构造带中文消息，约 71 处带 `text_key`。界面侧由 `ui-error-words` 转译，归 127-4a。
- 约 605 处 `new Error("…中文…")` 绕过结构化 `ActionError`。

## A4. 写死的身份、地址与手写判断

| # | 位置 | 写死了什么 | 换场景会坏在哪 | 组 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 1 | `packages/contracts/src/platform/plugin-model.ts:39` | `output?: "text" \| "json"`，传不了 schema | 插件自己抠文本 | W0-1 | 在途 #2855 |
| 2 | `plugins/native/todo/src/organize-model.ts:140-160`、`form/src/drafting.ts:40-44`、`coding/src/plan-content.ts:100-115`、`cognia/src/ai.ts:43-48`、`dataset/src/actions.ts:117` | 剥代码块、扫大括号、取首行、`# 标题`、`[S1]` | 模型多写一段就读错 | B1–B5 | 待做 |
| 3 | `apps/local-host/src/agent-definitions/skill-workshop.ts:71,273,288`、`apps/local-host/src/skill-authoring.ts:175` | 宿主侧也手写 `parsedJson` | 试用判定悄悄变 `unknown` | B6 | 待做 |
| 4 | `plugins/native/coding/src/browser/main/click-commit.ts:27,35` | 按「原任务：」「宿主核实的事实」切文本 | — | B7 | 在途 #2824 后复核 |
| 5 | `horizontal/memory/src/service.ts:172-176,358-361,1171`、`text.ts:8-9` | 手调权重、0.85 合并、90 天停用；只认拉丁字母与汉字 | 日文、韩文切不出词 | F1 | 待做（Q4） |
| 6 | `modules/private-work-context/src/project-suggestions.ts:58-75` | 按名字模糊打分 100 / 50 / 20 | 改名或通用名就指错项目 | F2 | 待做 |
| 7 | `apps/local-host/src/material-source-providers.ts:23,71-74,173-229` | B 站、小红书抓取写在宿主；字幕永远优先中文；UA `Chrome/126` | 加站点要改宿主 | E3 | 待做 |
| 8 | `plugins/native/feed/src/source-ports.ts:69-74`、`feed/src/work-events.ts:6`、`inbox/src/work-events.ts:34`、`feed/src/stage-ui.ts:215-220` | 35 个服务手写；组织来源集合两份；按本人写的标签猜服务 | 新连接器改两个插件 | E2 | 待做 |
| 9 | `apps/local-host/src/artifact-library-http.ts:217`、`modules/artifacts/src/artifact-actions.ts:21`、`artifact-document-import.ts:18,120` | 外部文档来源只认四家 | 登记的新来源被拒 | E2 | 待做 |
| 10 | `plugins/native/images/src/browser/connections.ts:14-17`、`images/src/contract.ts:4`、`apps/local-host/src/plugin-image-generation-service.ts:118-119`、`contracts/src/modules/model-providers.ts:24,247-261`、`agent-host/src/model-list.ts:32` | 图像模型表在插件里；协议名两套；`anthropic-version` 写两处 | 新图像模型要改插件 | E4 | 待做 |
| 11 | `apps/local-host/src/automation-recommender/scan.ts:16-58`、`contracts/src/services/automation-recommender.ts:8`、`match.ts:41` | 技术栈表与封闭语言枚举 | Java、Swift、.NET 等没有信号 | F3 | 已合 #2797 |
| 12 | `plugins/native/coding/src/environment-prep.ts:18-121`、`mentions.ts:57-75` | 只认 Node、Cargo、Python；私写符号正则 | Go、Java 报「无依赖」 | F4 | 待做 |
| 13 | `packages/contracts/src/modules/workspace-artifacts.ts:194`、`contracts/src/services/materials.ts:96,113`、`coding/src/mentions.ts:18`、`cognia/src/content.ts:5,11`、`cognia/src/browser/upload.ts:8`、`plugin-sdk/src/material-upload.ts:6-10`、`context-onboarding-documents.ts:16`、`workbench/.../knowledge/import.ts:10-12`、`artifact-document-import.ts:182`、`pages/src/actions.ts:100`、`shelf/src/surface/browser/model.ts:6`、`shelf/src/surface/ai.ts:12-13` | 文件类型与跳过目录约 13 份 | 提取器学会新格式，有些地方仍拒 | E1 | 在途 #2914（平台侧）；coding、cognia、shelf、pages、`workspace-artifacts.ts`、Rust、Office 清单待做 |
| 14 | `apps/local-host/src/host-endpoint.ts:108`、`web-server.ts:64`、`space-web-server.ts:477`、`apps/server/src/main.ts:35`、`apps/mcp/src/context-presentation.ts:32`、`installer/web-service-detection.ts:40-99`、`web-service-process.ts:139` | 4173 字面量与「4173–4199」文案 | 端口回退后 server 连错宿主 | E5 | 待做（字面量已合 #2865 改读 `DEFAULT_HOST_PORT`；`apps/server`、`apps/mcp` 仍不读宿主地址文件） |
| 15 | `apps/local-host/cloudflare/worker.ts:45`、`browser/browser-page.ts:36`、`browser/browser-host.ts:285`、`apps/workbench/src/browser/native-language.ts:51`、`mcp-resident-start.ts:74` | 手写回环判断（`browser-page.ts` 比 SSOT 宽） | 判断不一致 | E5 | 待做（`browser-host`、`native-language`、`mcp-resident-start` 已合 #2865） |
| 16 | `modules/sync-replication/src/endpoint.ts:5`、`modules/local-collab/src/http.ts:41`、`apps/server/src/main.ts:60,82` | `8788`、`4187` 写死 | — | E5 | 待做 |
| 17 | `plugin-sdk/src/integration-declarations.ts:166`、`plugin-sdk/src/oauth.ts:20`、`rss/custom-rss.ts:22-31`、`material-source-reader.ts:30`、`installer/runtime-payload.ts:41` | 本地域名后缀 5 份各不相同 | 紧邻 `C-04`，判断不一致 | E5（P6） | 在途 #2923（三处后缀清单）；`oauth.ts`、`custom-rss.ts` 待做 |
| 18 | `apps/local-host/src/browser/browser-page.ts:18` | 搜索写死 Bing | 地区与偏好 | D3 | 待做 |
| 19 | `apps/local-host/src/contextual/contextual-http.ts:151-154`、`judgment-rules-host.ts:77-109`、`modules/judgment-rules/src/service.ts:264`、`host-complete-text.ts:229-238` | `TYPESAFE_API_KEY` 覆盖界面选择；`MINIMAX_API_KEY` 固定模型 | 发布版也生效 | H | 待做（`HOST_CREDENTIAL_NAMES` 是 `C-02` 净化清单，保留） |
| 20 | `apps/local-host/cloudflare/worker.ts:56`、`active-release-profile.ts:16` | 缺发布档位回落到 `dev` | 部署后悄悄用开发应用 | H | 待做 |
| 21 | `plugins/native/todo/src/contract.ts:27`、`store-normalize.ts:11`、`actions.ts:41`、`browser/detail-panels.ts:26` | 来源枚举写 `lingguang` | 新来源要改 Todo | E2 | 待做 |
| 22 | `apps/local-host/src/runtime-context.ts:69-77`、`character-native-execution.ts:13-15`、`character-import-plugins.ts:27-65`、`contracts/src/platform/external-tools.ts:288-301`、`horizontal/sessions/src/adapters/index.ts:14`、`workbench/.../sessions/sources-bar.ts:46` | 按外部工具名的 if 链与封闭联合 | 新 CLI 代理要改三层 | E4（P9） | 待做 |
| 23 | `apps/desktop/adapters/tauri/src/main.rs:1080` | 只检测三款浏览器、只看 `/Applications` | 与 `shelf_hotkeys.rs` 支持范围不一致 | E6 | 在途 #2920 |
| 24 | `apps/workbench/src/settings-connectors.ts:40-59` | 连接器分组手写，特判 `model-api`、`mcp-bearer` | — | E7 | 待做 |
| 25 | `memory-sources.ts:49,126`、`assistant-memory-tools.ts:92`、`memory-runtime-policy.ts:42`、`agent-host-composition.ts:158` | `"io.molis.work"` 重复；`appVersion: "0.0.0"` | — | E5 | 待做（低） |
| 26 | `apps/local-host/src/connectors/access.ts:1229-1236`、`plugins/native/cognia/src/ai.ts:28-30` | 私有分词与排序 | 语言缺口 | F5 | 待做 |

**例外（核实后保留）：**
- `model-provider-templates.ts` 的模板目录（模型能力来自每个模型的配置，没有按模型名猜能力）；
- OAuth 与 Figma 端点等集成目录数据；Ollama、LM Studio 的模板端口；
- 可被用户覆盖的 `BUILTIN_LANGUAGE_SERVERS` 与 `MOLIS_WORK_BROWSER_PATH`；
- `computer/app-tiers.ts`（`C-07`）；
- `HOST_CREDENTIAL_NAMES`（`C-02` / `C-06`）。

未发现 `if (false)` 或写死的功能开关。

## A2b. B 组彻查：模型按格式写文字、代码再解析（2026-12-09，main `e12758fba9`）

整改口径见方案第 9 节 Q7 与第 7 节 B 组。

| 位置 | 模型被要求写的 | 代码怎么取 | 类型 | 组 | 状态 |
| --- | --- | --- | --- | --- | --- |
| `horizontal/agent-host/src/adapters/prologue-inference.ts:151-154`、`kept-json.ts:11` | — | `mode: "local"` 事后解码；扫括号救 JSON | 宿主基础 | W0-1b | 待做（#2800 已合，等 #2810 / #2824） |
| `plugins/native/todo/src/organize-model.ts:141-160`、`date-reading.ts:115-120` | JSON | 剥代码块、扫 `{}` | 单次 | B1 | 待做（撞 #2894） |
| `plugins/native/form/src/drafting.ts:40-44,140-155` | JSON | 剥代码块后解析 | 单次 | B2 | 待做 |
| `plugins/native/coding/src/plan-content.ts:100-115` | 规划轮末尾 JSON | 取最后代码块或末尾 `{}` | Agent | B3 | 待做（#2810 后） |
| `plugins/native/cognia/src/ai.ts:41-46` | `# 标题` + 正文 | 正则取标题 | 单次 | B4 | 待做 |
| `plugins/native/dataset/src/actions.ts:117` | 只输出列名 | 取首行 | 单次 | B5 | 待做 |
| `apps/local-host/src/skill-workshop.ts:71,154,273,288`、`skill-authoring.ts:175` | 只输出 JSON | `parsedJson` | 单次 | B6 | 待做 |
| `plugins/native/issues/src/naming.ts:34-44,60` | `output: "json"`，title 一行 | `firstLine` | 单次 | B8 | 待做 |
| `plugins/native/feed/src/information-plan.ts:96-134` | `output: "json"` | 按字段读 | 单次 | B9 | 待做 |
| `plugins/native/ppt/src/actions.ts:191-196` → `content-actions.ts:35` | Markdown 分页 | `slidesFromMarkdown` | 单次 | B10 | 待做 |
| `plugins/native/workflows/src/model.ts:452-462`、`handoff.ts:100` | 首行标题 | 切首行、剥「标题：」 | 单次 | B11 | 待做（撞 #2880） |
| `modules/shelf/src/surface/ai.ts:37-41`、`recipes.ts:262-268` | 提取结构 JSON | `decodeJson` | 单次 | B12 | 待做 |
| `plugins/native/coding/src/commit-draft.ts:38-40`、`history-digest.ts:163`、会话标题（#2832 新增） | 首行标题 / 摘要 | 剥代码块、取首行 | 单次（`draftText`） | B13 | 待做（等 W0-1c） |
| `apps/local-host/src/context-onboarding-service.ts:529-541` | `# 标题` + `[Sn]` | 正则 | 单次 | B14 | 待做 |
| `fit.ts:85-89`、`draft-service.ts:86-106`、`knowledge-actions.ts:92-126`、`memory-extractor.ts:39-106`、`memory-upkeep.ts:30-54`、`sessions-ports.ts:402-429` | 只输出 JSON | `structured` 失败后 `readKeptJson` / `salvagedList` | 单次 | B14 | 待做 |
| `horizontal/agent-host/src/adapters/prologue-compaction.ts:32-79` | `{"selections":[…]}` | 找字段后救 JSON | 单次 | B15 | 待做 |
| `announce-guard.ts:214-225`、`ending-review.ts:43-65` | 一行 JSON | `decodeJsonOutput` | 单次 | B15 | 待做 |
| `apps/local-host/src/computer-action-risk.ts:76-91,184,196` | JSON 判决 | 剥代码块解析，判不出按不可逆 | 单次 | B16（Mode C） | 待做 |
| `plugins/native/schedule/src/reply.ts:1-38`、`runtime-wakeups.ts:47`、`wakeup.ts:84` | 首行 `IMPORTANT: yes/no` | 正则读首行再删 | Agent | B17 | 待做 |
| `horizontal/agent-host/src/adapters/prologue-confirmed-plan.ts:244,338-343` | `Progress (NN%)` | `PROGRESS_UPDATE_RE` | Agent | B18 | 待做（#2800 已合，可开） |
| `prologue-confirmed-plan.ts:243,328` | `点数估算：N 点` | `AGENT_ESTIMATE_RE` | Agent | — | 已合 #2800 |
| `plugins/native/coding/src/timeline.ts:420-424` | — | 正则认「只说没做」 | Agent | — | 在途 #2810 |
| `announce-guard.ts:57-64` `writesToolCallAsText` | — | 发现工具调用被写成文字 | 兜底检查 | — | 例外（R8：必要兜底） |

## A5. 同类模式出现次数（参考）

| 模式 | 约数 |
| --- | --- |
| 平台读编译期自带插件登记表 | local-host 约 130 处 / 63 个文件；workbench 约 47 处 |
| 静默 `slice` / `LIMIT` | 约 15 |
| 固定超时强杀 | 约 12（多数已合 #2815） |
| 写死的助理预算 | 约 10 |
| 插件抠模型自由文本 | 8 |
| 私有分词或排序 | 5 |
| 文件类型与跳过目录副本 | 约 13 |
| 回环、端口、后缀字面量 | 约 14 |
| 按厂商或工具名的 if 链 | 约 12 |
| 环境变量悄悄改行为 | 3 |
| 宿主写文字再读回当状态 | 约 30（多数在途 #2800 / #2810 / #2824） |
