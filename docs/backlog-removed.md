# 已删除或不在 main 的 BL 编号

本表只做墓碑，不重新打开事项。现行文档引用历史编号时先查这里；`specs/backlog/` 下没有对应文件，不代表事项仍未处理。

上半张表是关键历史编号和替代关系；末尾「缺失编号速查」是完整允许名单，按当前活文档生成，不是新的待办。两者重复的编号以替代关系为准。

| 编号 | 处置 | 依据 / 替代 |
| --- | --- | --- |
| BL-b122-4-acceptance | 已签认并删除 | 2026-12-31，[#4784](https://github.com/molis-ai/molis-work/pull/4784)（第 `122-4` 批）：本人签认通过并移除待验收条目，记录见 [batches/122.md](../specs/post-anticorruption-roadmap/reference/batches/122.md)。 |
| BL-coding-wake-claim-reread | 已实现并删除 | 2026-12-31，正文已记明 2026-12-23 随 `115-2A` 删去补读循环，改由 `createContinuationStarts` 的 `takeUp` 承接（见 `tests/agent-continuation-start.test.ts`）。 |
| BL-pane-startup-restore-overwrites-request | 已随架构重构淘汰 | 2026-12-31，第 91B-0 批已废除 `?workbenchPane=` 独立克隆文档与旧 `pane-clones.ts` 恢复路径，原时间线风险不再存在。 |
| BL-525 | 已实现并删除 | 2026-12-31，`apps/local-host/src/connector-directory.ts` 宿主硬编码目录卡已随第 44B 批官方集成声明式连接器驱动化收口并删除。 |
| BL-622 | 已实现并删除 | 2026-12-31，`databases.partition` 与星型发布/引用已随第 106/109/111 批向第三方沙箱包平等开放，旧 Home 库 `project_rows` 假设已随零双轨淘汰。 |
| BL-shell-goals-leftovers | 已清理并删除 | 2026-12-31，原四处 Goals 外壳特例文件（`placement.ts`、`goal-input-client.ts`、`assistant-materials.ts`、`shell-page-renderer.ts` 中的 `createWorkbenchGoalsPageRenderer` 与 `goal-tree-pane`）均已随第 44B/91B 批移除或通用化。 |
| BL-125 | 已实现并删除 | 2026-12-31，原六项创作台英文残留已随第 16/127-4 批与三语词包治理（`#4163`）收口，`apps/workbench/src/i18n/studio-en.ts` 与 `plugin-component-client.ts` 均已退役。 |
| BL-129 | 源码已删除并关闭 | 2026-12-31，`apps/local-host/src/home-offer-actions.ts` 已移除，首页改由公共呈现组合与声明式动作承接。 |
| BL-373 | 源码已删除并关闭 | 2026-12-31，`apps/local-host/src/assistant/assistant-pages.ts` 与旧 `plugin-builder/agent-surface.ts` 已删除，创作台已归入 `horizontal/plugin-studio` 并与平台页面目录统一。 |
| BL-inbox-home-org-source-copy | 已实现并删除 | 2026-12-31，`plugins/native/inbox/src/work-events.ts` 中写死的 `github`/`gmail`/`youtube_channel` 组织来源名单已移除。 |
| BL-sdk-unused-diff-tools | 已核实并删除 | 2026-12-31，`compareHunks`、`parseUnifiedDiff` 与 `unifiedErrors` 仍由 `@molis-ai/molis-work-plugin-sdk/diff-view` 导出，并已于 `115-9` 在生产代码 `plugins/native/git/src/browser/pulls-view.ts` 恢复使用（`compareHunks` 内部调用 `parseUnifiedDiff` 并抛出 `unifiedErrors`），原“SDK 无人调用”前提不再成立；仅 Feed 的 `renderFeedOverlays` 已从仓库移除。 |
| BL-220 | 源码已删除并关闭 | 2026-12-31，`horizontal/agent-host/src/write-checker-actions.ts` 已删除，写后检查命令校验改由第 115-3 批统一运行记录与策略承接。 |
| BL-324 | 已随归档闭环 | 2026-12-31，`repository-anti-corruption` 已归档且 `node scripts/check-spec-coverage.mjs --strict-refs` 零 `stale-reference`，不再存在未识别编号问题。 |
| BL-963 | 已被现行需求取代 | 2026-12-31，统一输入重做已由第 10/11 批合入主干，后续语音入口由 [unified-input-voice](../specs/unified-input-voice/spec.md) 与第 120 批承接，原旧 PR `#631` 占位条目不再保留。 |
| BL-335 | 已实现并删除 | 2026-12-31，跨插件与工作台拖放体验（原情境 W5）已随第 119-4 批（及 119-5 讨论/Coding 落点、`#4646` 等）合入交付。 |
| BL-1002 | 剩余项已实现并删除 | 2026-12-31，127-2（`#3135`）已移除方法/Skill 正文 20,000 字保存限制，并通过 `rolePromptDelivery` 与 `read-role-prompt` 实现超 64,000 字组合指令按需分页读取；远端验证见 [validation-127-2.md](../specs/archive/prompt-governance/validation-127-2.md)，本人验收见 [BL-b127-2-acceptance](../specs/backlog/BL-b127-2-acceptance.md)（取代 2026-12-09 部分清理行）。 |
| BL-home-36a6-acceptance | 委托验收通过 | 2026-12-28，[首页五种状态、插件新建、来源提示与窄窗重试均可用](qa/2026-12-28/ninth-pass.md)。 |
| BL-b58-subtask-acceptance | 委托验收通过 | 2026-12-28，[父子与兄弟子任务可分别保留草稿和位置，停止结果未知时可核对再继续](qa/2026-12-28/ninth-pass.md)。 |
| BL-b103-acceptance | 委托验收通过 | 2026-12-28，[补验终端运行与释放、创作台归属、设置重开及同机打开速度后，项目休眠与唤醒通过](qa/2026-12-28/ninth-pass.md)。 |
| BL-segmented-compaction | 已实现 | 2026-12-28，旧对话按事情分段压缩随换包 [#4577](https://github.com/molis-ai/molis-work/pull/4577) 换上（[决定 131](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-131)）；对比脚本和三次成绩在 [long-conversations](../scripts/evaluation/long-conversations/README.md)。 |
| BL-b118-3-acceptance | 委托验收通过 | 2026-12-27，[首次设置给出目录和默认位置提示，首个编程任务在所选文件夹落盘](qa/2026-12-27/eighth-pass.md)。 |
| BL-b36-roles-acceptance | 委托验收通过 | 2026-12-27，[角色停用与撤销、原件变更与项目跟随、助理和 Coding 选角](qa/2026-12-27/eighth-pass.md)。 |
| BL-directory-group-tools-acceptance | 委托验收通过 | 2026-12-27，[订阅读到下一条前保持原文，保留历史可查，收件箱搜索和窄窗返回](qa/2026-12-27/eighth-pass.md)。 |
| BL-materials-acceptance | 委托验收通过 | 2026-12-27，[资料预览与固定版本、任务和代码引用返回、差异页与默认来源授权](qa/2026-12-27/eighth-pass.md)。 |
| BL-skill-packs-acceptance | 委托验收通过 | 2026-12-27，[技能包本机导入、使用方式、停用及重新启用、保留数据卸载](qa/2026-12-27/eighth-pass.md)。 |
| BL-b112-acceptance | 委托验收通过 | 2026-12-27，[日历视图、分类、重复范围与随手记，媒体导入和日文识别](qa/2026-12-27/eighth-pass.md)。 |
| BL-b16-appearance-acceptance | 委托验收通过 | 2026-12-27，[原生窗口恢复与外观切换、组件板上的样张和动效](qa/2026-12-27/eighth-pass.md)。 |
| BL-b111-3a-acceptance | 委托验收通过 | 2026-12-27，[个人空间引导与中断恢复、快速记录、发布与撤回、项目引用和市场分组](qa/2026-12-27/eighth-pass.md)。 |
| BL-b47-acceptance | 委托验收通过 | 2026-12-27，[从创作台安装、设置停用和保留数据卸载、安装文件修复及跨空间数据隔离](qa/2026-12-27/eighth-pass.md)。 |
| BL-b124-7-acceptance | 委托验收通过 | 2026-12-28，[来信与附件、知识库重看、动态转换、发送核对和三题评测详情](qa/2026-12-27/eighth-pass.md)。 |
| BL-b91-0b-acceptance | 委托验收通过 | 2026-12-28，[四套外观、设置、组件板交互与插件分屏](qa/2026-12-27/eighth-pass.md)。 |
| BL-stf-real-page-acceptance | 委托验收通过 | 2026-12-28，[置物架、对话停靠、跨插件传递、中键标签、第三方插件与助理读写](qa/2026-12-27/eighth-pass.md)。 |
| BL-b40-governance-help-acceptance | 委托验收通过 | 2026-12-28，[判断规则分别试用两条订阅规则，设置、图片、订阅和经创作台安装的插件帮助可恢复原侧栏](qa/2026-12-27/eighth-pass.md)。 |
| BL-1057 | 委托验收通过 | 2026-12-26，[创作台样例安装后使用原处连接卡，取消保留草稿，失败重试后重复点击只保存一次](qa/2026-12-26/sixth-pass.md)。用本地测试账号验证。 |
| BL-005 | 委托验收通过 | 2026-12-26，[项目记忆的更正、跨项目隔离和停用、恢复、删除后的重启回读](qa/2026-12-26/sixth-pass.md)。正式安装版的本人试用仍由 [BL-memory-own-app-walkthrough](../specs/backlog/BL-memory-own-app-walkthrough.md) 跟踪。 |
| BL-999 | 旧限制已撤销 | 2026-12-26，[五处输入的旧上限已移除，长中文和补充字符完整保存](qa/2026-12-26/sixth-pass.md)。真机组词和读屏留在 [BL-016](../specs/backlog/BL-016.md)。 |
| BL-home-customization | 已实现 | 2026-12-28，自定义首页随 [121-3](../specs/post-anticorruption-roadmap/reference/batches/121.md#batch-121-item-3) 交付（[决定 132](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-132)）；整项验收归 121-5。 |
| BL-004 | 委托验收通过 | 2026-12-26，[跨项目关联、移动、拒绝后重试和重启回读](qa/2026-12-26/fourth-pass.md)。 |
| BL-400 | 委托验收通过 | 2026-12-26，[成果终稿交付、再次引用与撤下](qa/2026-12-26/fourth-pass.md)。 |
| BL-sqlite-sqld11 | 委托验收通过 | 2026-12-26，[macOS release 包内 Node 与 SQLite 实测](qa/2026-12-26/fourth-pass.md)。 |
| BL-950 | 委托验收通过 | 2026-12-26，[原生目录多选、撤下一项、保留授权与四档时间范围](qa/2026-12-26/third-pass.md)。 |
| BL-b123-6-acceptance | 委托验收通过 | 2026-12-26，[报名人数、工作流、图表刷新与冻结、模板、文稿导出和评测详情](qa/2026-12-26/third-pass.md)。 |
| BL-b38-settings-adoption-acceptance | 委托验收通过 | 2026-12-26，[项目按项采用设置、离开后重开、保留手工修改的撤销](qa/2026-12-26/third-pass.md)。 |
| BL-written-source-links | 已完成 | 2026-12-27，用户定由平台核对：写入前拿链接与这次对话读到的比对，差三个字符以内就退回一次，附上读到的那条；原样再交则放行。见 [Agent Host](../horizontal/agent-host/README.md) 的 A link copied with a slip。 |
| BL-401 | 委托验收通过 | 2026-12-26，[按决定 25 验证接受要求与批准完成各自生效](qa/2026-12-26/second-pass.md)。 |
| BL-952 | 委托验收通过 | 2026-12-26，[桌面 Shelf 选段写入 Pages 和无标题段落命名](qa/2026-12-26/second-pass.md)。 |
| BL-954 | 委托验收通过 | 2026-12-26，[打包 Local 客户端中连续阅读两篇中英文文稿](qa/2026-12-26/second-pass.md)。 |
| BL-plugin-local-time-zone | 已完成 | 2026-12-28，宿主每分钟核对一次时区，变了就把在旧时区里启动、现在空闲的插件重新启动，忙着的等它做完。见[作者手册](platform/PLUGIN-DEVELOPMENT.md)。 |
| BL-992 | 历史核对完成 | 2026-12-26，[对照 personal、主线和 #1877 采用树的编号及拒绝用例](qa/2026-12-26/second-pass.md)。 |
| BL-catalog-locale-split | 现行文案代验通过 | 2026-12-26，[技能限制与在用标本已核对，旧目标缺失标本已移除](qa/2026-12-26/second-pass.md)。 |
| BL-001 | 历史已结，清除重复待办 | 2026-12-26，[01 批试用单已经接受委托验证](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-002 | 旧要求已替换 | 2026-12-26，[助理四块左栏已被新布局替代](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-007 | 委托验收通过 | 2026-12-26，[⌘K 打开对应的 Goal 与文稿](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-008 | 委托验收通过 | 2026-12-26，[工作台整体视觉与窄窗层级](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-017 | 历史已结，清除重复待办 | 2026-12-26，[已接受侧栏验证，私人站点未登录](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-105 | 委托验收通过 | 2026-12-26，[项目选择、开场、引导与更新页](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-delete-files-writer-worktrees | 已完成 | 2026-12-28，删项目并选连同文件删除时，默认输出文件夹旁边写手用过的副本一起删，不动别的项目的；仓库登记随文件夹里的 `.git` 一起没有了。路上遇到链接就不删、留着重试，见 [S-102](system/security-invariants/S-102.md)。本人自己关联的文件夹旁边的副本不在此列，那些文件夹不随项目删。 |
| BL-test-install-pty-permissions | 已完成 | 2026-12-29：`node-pty` 自带的 `spawn-helper` 没有执行位，终端首次启动会给安装来源里的那份补上，而安装摘要把权限算在内，同一份安装因此被判为 refreshed。现在安装出来的那份一律带执行位，摘要也按带执行位算；`tests/install.test.ts` 有用例。 |
| BL-item-contents-type-names | 已完成 | 2026-12-29 核对：随 [#4302](https://github.com/molis-ai/molis-work/pull/4302) 改为按插件自己的名字分组（`work-item-contents.ts` 的 `renderContentsEntries`），不再显示类型代号。 |
| BL-944 | 已完成 | 2026-12-29 核对：资料标题和项目名都已没有字数上限，长标题与表情字符整条存入、原样读回（`tests/artifact-document-import.test.ts` SLIM-20）；RAC-438 已递归检查宿主全部子目录（B27G-08，[#2010](https://github.com/molis-ai/molis-work/pull/2010)）；删除项目时比较 `fresh.path !== target.path` 的那段代码已随 [#2371](https://github.com/molis-ai/molis-work/pull/2371) 删除，T-365 没有对象可测。 |
| BL-first-screen-pty-client | 已完成 | 2026-12-28 核对、2026-12-29 补清 `characters/loader.ts` 预加载：助理终端、角色页和插件页均仅在打开终端时按需加载 `/desktop/pty-client.js`；`tests/assistant-terminal.e2e.test.ts` 与 `tests/settings-modules.e2e.test.ts` 验证未打开时不加载。 |
| BL-board-refresh-size | 接口已删除 | 2026-12-28 核对：`/api/board/refresh` 随 [#3402](https://github.com/molis-ai/molis-work/pull/3402) 删除，产品代码里已没有调用。 |
| BL-text-provider-conflict | 已不会发生 | 2026-12-29 按代码核对（没有重现当时的页面）：一份文档只装一次文字上下文，语言脚本再执行一次会直接返回（`language-entry.ts` 的 `installLanguageAssets`）；服务端重复安装同一个提供者不报错（SDK `installUiText`）。 |
| BL-532 | 不再需要 | 2026-12-28 核对：保留了哪些规则已在卸载结果里说明（BL-915）；插件带来的规则只能用在它自己声明的用途上，别处选不到（`judgment-uses.ts` 的 `other_use`），卸载时没有另外的绑定会丢。确认框已说明数据会一并删除。 |
| BL-prologue-queue-timer-overflow | 上游已修 | 2026-12-29 核对：队列的计时器只负责唤醒，触发时先重读当前时钟，再按它安排下一项（Prologue `9a2229db5`，`queue.ts` 的 `rearm`）；上游用例「overdue work and the next alarm survive a real Node restart」覆盖停机后恢复。现用的 `bbefe8b6b4` 包已含这处修改。 |
| BL-skill-category-prompt-text | 已完成 | 2026-12-29 核对：`skill-connector-categories.ts` 已删除，给模型的类别信息改为结构化字段（`skill-catalog.ts` 的 `skillConnections`），不再有中英两份硬写的说明。 |
| BL-092 | 文案已改（不做单独侧栏预览） | 2026-12-29 核对：侧栏现在写「这个插件没有提供预览，可以在插件中打开。」（`workbench.side-panel-files.plugin-offers-no-preview-can-open-its-plugin`），不再把日程叫成文件。2026-12-30 用户确认：Jelly 不需要单独的侧栏预览，维持「在插件中打开」即可。 |
| BL-b35-stored-text-keys | 已完成 | 2026-12-28 核对：引导读不了外部会话的原因已存键（`context-onboarding-sources.ts` 的 `sessionReadRefusal`）；看图能力没标注时的提示已是平台唯一一条英文内部提示 `vision.unmarked`。 |
| BL-studio-replaced-package-error | 已完成 | 2026-12-28 核对：[#3496](https://github.com/molis-ai/molis-work/pull/3496) 起先核对是不是同一份构建，再判断有没有构建；`tests/plugin-studio-build.test.ts` 分别验证目录移开和换新两种情形。 |
| BL-platform-live-announcer | 已完成 | 2026-12-28 播报原语随 [#2524](https://github.com/molis-ai/molis-work/pull/2524) 进平台、审批卡改用它；2026-12-29 补齐 `announce.ts` 的 `alertHeld` 保留窗并移除侧栏私有 `say`。各页面自己固定角色的状态行保留。 |
| BL-945 | 委托验收通过 | 2026-12-26，[状态环在组件板与 Goals 中的呈现](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-946 | 委托验收通过 | 2026-12-26，[空项目首次新建 Goal 的触发时机](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-947 | 旧要求已替换 | 2026-12-26，[旧首页日期条与按日轮询已移除](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-948 | 委托验收通过 | 2026-12-26，[大目录的扫描进度与保存数量](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-949 | 委托验收通过 | 2026-12-26，[从模型设置返回保留资料选择](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-951 | 委托验收通过 | 2026-12-26，[标签组的层级与颜色，仅 PTG-10](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-995 | 委托验收通过 | 2026-12-26，[首个项目前后的判断规则](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-onboarding-journeys-project-deleted | 已实现并删除 | 2026-12-27，删项目时引导忘掉它的记录，随后由引导自己的定期清理立即删掉暂存文件；没有 Host 在运行时，下次启动清掉。没有改用 `blobs/`：那里按成果保管原件，不适合临时副本 |
| BL-assistant-maximized | 委托验收通过 | 2026-12-26，[助理最大化与还原 WLN-41～45](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-b47-package-install-discard-kept-data | 旧要求已替换 | 2026-12-26，[按插件 UUID 重装并沿用已保留数据](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-b91b1-sessions-workbench-organize-entry | 委托验收通过 | 2026-12-26，[外部会话在项目内整理 SRB-19～21](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-capability-cpk11 | 委托验收通过 | 2026-12-26，[能力包中搜索、查看用量与编辑技能](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-first-screen-hidden-side-doc | 委托验收通过 | 2026-12-26，[问题收集首次加载与再次打开](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-sessions-sources-catalog-acceptance | 委托验收通过 | 2026-12-26，[会话组件、目录状态及手机开关热区](qa/2026-12-26/backlog-acceptance.md)。 |
| BL-314 | 已并入 120-3 并删除 | 2026-12-24，[#4007](https://github.com/molis-ai/molis-work/pull/4007)（第 120-3 批）：消息与附件去向追踪统一落定，原回执阶段 4（Goal 页独立 Context Ledger 边提议）随旧回执线收尾移除。 |
| BL-316 | 已随 120-3 统一按轮回执删除 | 2026-12-24，[#4007](https://github.com/molis-ai/molis-work/pull/4007)（第 120-3 批）：助理回执与交付说明已按统一按轮读与消息/附件去向重做，原 `step_board` 旧记录核对项不再保留。 |
| BL-arrange-own-folder | 已实现并删除 | 2026-12-23，[#3803](https://github.com/molis-ai/molis-work/pull/3803)（第 118-3 批后续）：助理自己摆的方案里包含需要代码文件夹的插件时，引导页同样按插件声明询问代码文件夹。 |
| BL-long-work-prologue | 九处已修、一处定为不改，删除 | 2026-12-26，[#4168](https://github.com/molis-ai/molis-work/pull/4168)（第 115-2A 步审查后）：前九处在 Prologue 修好并换进来（来历见[构建来源](../vendor/prologue-sdk/README.md)）。⑩「平台查明」的新说法没有做：本人同日定为不改。 |
| BL-long-work-decisions | 已定完并删除 | 2026-12-26，本人逐条定完，写进[第 115-2A 步的方案](../specs/post-anticorruption-roadmap/reference/batches/115.md#plan-115-2a-settled)：四件要改，四件保持不变，另两处不用改。 |
| BL-assistant-source-finding | 已修复并删除 | 2026-12-23，[#3852](https://github.com/molis-ai/molis-work/pull/3852)（第 117-3 批后续）：修正个人助理能力目录展示、不完整附件标注与技能错误句柄指引，结清来源查找缺口。 |
| BL-declared-labels | 已实现并删除 | 2026-12-23，[#3857](https://github.com/molis-ai/molis-work/pull/3857)（第 118-3 批后续）：插件在 `presentation` 里声明的状态名与字段名在首页、速看、对话、讨论与事项页按主人词典统一显示。 |
| BL-search-quota-words | 已实现并删除 | 2026-12-23，[#3911](https://github.com/molis-ai/molis-work/pull/3911)：内置网页搜索免费额度用完时结构化识别并在搜索入口、Feed 与外部连接设置中明示原因与切换去处。 |
| BL-043 | 已实现并删除 | 2026-12-23，[#3759](https://github.com/molis-ai/molis-work/pull/3759) 结清：[#3734](https://github.com/molis-ai/molis-work/pull/3734) 工作流重构已支持只读查询独立作为步骤，后续步骤可引用前面任意步骤的输出。 |
| BL-discussion-recipient-without-room | 实测不成立并删除 | 2026-12-23，第 132 批：选择项目页装着讨论。在那一页用「发给」选「项目主讨论」，历史读得出，写的话也发得出去。 |
| BL-memory-p2-consolidation | 已完成并删除 | 2027-01-01，夜里把零散的记忆归纳成规律已随第 116-4 步合入（#4758、#4754、#4663），本次复审时销账。 |
| BL-memory-p2-dedup | 已完成并删除 | 2027-01-01，夜里合并重复的记忆已随第 116-4 步合入（#4758、#4754、#4663），本次复审时销账。 |
| BL-memory-p2-decay | 已完成并删除 | 2027-01-01，14 天没用的收成一行、90 天没用的往后排已随第 116-4 步合入（#4758、#4754、#4663），本次复审时销账。 |
| BL-locomo-non-commercial | 已完成并删除 | 2027-01-02，一骏定：验收跑完就撤掉。题目、三语文字、许可声明和手册那一段都已删除（决定 164）。 |
| BL-memory-contract-residues | 已清完并删除 | 2026-12-23，第 116-2 批：合同里的旧字段说明和 `used` 状态都已去掉，剩下两处注释改成现在的说法。 |
| BL-342 | 已取消 | 2026-12-20 一骏决定，Coding 不增加答题模式，助理移除该模式。聊天框始终发消息，问卷在卡内填写。见[交互 AC-03](../specs/ai-interaction-experience/spec.md)。 |
| BL-b99-acceptance | 不再适用并删除 | 2026-12-24，[决定 126 ②](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-126)去掉了并行写入，也就没有「把子任务的成果整合回主工作区」这一步；一轮的固定变更只列它自己经审查的写入。 |
| BL-memory-learn-formatting | 已完成并删除 | 2027-01-02，一骏定要做。AI 写过的内容，本人用同一种办法重新排版两样以上，夜里归纳成一条习惯，下次对话说一声，能撤（决定 164 ③）。 |
| BL-312 | 已补回归并删除 | 2026-12-20，[Coding 报告终态回归](../tests/coding-report-terminal-inputs.test.ts)用真实 SDK 跑撤回、更正和停止三轮，核对运行记录、模型请求和重新打开的固定版本报告。[3d-1](../specs/ai-input-receipts/stage-validation.md#coding-回执3d) 已区分生命周期五态和报告三态。 |
| BL-313 | 已补回归并删除 | 2026-12-20，[Coding 报告跨会话回归](../tests/coding-material-consumption.test.ts)通过公开路由保存带围栏的补充并在新会话引用报告。模型收到完整报告和固定版本，报告原文、摘要中的引文和版本号都留在不可信材料区，系统提示与用户任务保持不变。 |
| BL-310 | 已补回归并删除 | 2026-12-20，[Coding 补充回执回归](../tests/coding-input-replay.test.ts)在真实宿主收下补充后截断回复。运行中和结束后手动重发都复用原输入编号，记录和模型输入各一份，队列和页面均无重复。 |
| BL-397 | 已实现并删除 | 2026-12-21，第 124-4 批：项目资料和对话输入框都能读旧版 `.doc`、`.xls`、`.ppt` 的正文。读取代码在 [`office-binary`](../horizontal/materials/src/office-binary/index.ts)，回归见 [`office-binary.test.ts`](../tests/office-binary.test.ts)。 |
| BL-sandbox-local-ports | 已实现并删除 | 2026-12-22，第 115-2 批：macOS 命令沙箱按联网开关放开本机端口，断网时关上并停下带着端口的命令；各 Home 存凭证的目录对命令和文件工具关上。见 [S-command-sandbox](system/security-invariants/S-command-sandbox.md) 和[本人决定](../specs/post-anticorruption-roadmap/reference/batches/115.md#decisions-115-2)。 |
| BL-inbox-partial-refresh | 已修复并删除 | 2026-12-20，收件箱整页刷新（原 `plugins/native/inbox/src/browser/refresh.ts`）按本次读取结果更新来源提示。[浏览器回归](../tests/inbox-pages-recovery.e2e.test.ts)覆盖来源失效、重复刷新与恢复，核对当前记录、选中材料和草稿。 |
| BL-listbox-multiselect-sdk | 已实现并删除 | 2026-12-19，[UXP-18 列表多选与动效完成](../specs/product-experience-polish/spec.md#listbox-selection)。Todo、Inbox 和组件板复用 SDK 的 `bindListboxSelection`，Todo、Inbox 和 Feed 用 `waitForMotion` 等列表补位。 |
| BL-coding-send-authority-cost | 已修复并删除 | 2026-12-22，Coding 的六个执行方动作声明 `owner_only`，「是不是本人」由 Host 自己核对，不再每次复查都停下来等 Coding 的工作线程。复查一次不少，也没有缓存；撤权、停用、换账号后立刻失效的回归见 [`coding-work-executor.test.ts`](../tests/coding-work-executor.test.ts)。 |
| BL-partition-library-old-open | 已修复并删除 | 2026-12-14，[本轮集成](../specs/archive/bl-next-1214/spec.md)（Lane A）：`plugin-home-database-client.ts`、`passive-partition-sync.ts` 与全部 17 处测试／夹具统一迁至 `@molis-ai/molis-work-storage` 的 `openPartitionLibrary` / `createLibraryPool`（随 `releaseHeldHomeSqlite` 按 Home 统一释放），并彻底删除 `openPartitionPluginLibrary` 与其导出，全仓只剩一条分区库打开链。 |
| BL-mr21-personal-purge-finalize | 已修复并删除 | 2026-12-14，[本轮集成](../specs/archive/bl-next-1214/spec.md)（Lane B）：个人同步服务端 `/v1/changes` 与 `/v1/round` 透出已校验的 `server_purged_at` 凭据，本机个人同步拉取路径识别 30 天清理墓碑后经受保护入口调用 `finalizeExpiredPersonalProject`，保持幂等、未结清拒绝与重试、零 `project.restored` 误发、#2200 顺序保护与 `assertAccountCurrent` 账号围栏；`PCSYNC-OPT-16` 同步收口。 |
| BL-skill-import-followups | 已修复并删除 | 2026-12-14，[本轮集成](../specs/archive/bl-next-1214/spec.md)（Lane C）：`skills.import.{selectDirectory,preview,confirm}` 按合同支持无 `project_id` 落入个人空间（`home`）并保留本人直操与撤权复核；预览与工作台技能导入面板展示新建／更新、文件数与体积，并在重导时随勾选实时列出确认后将被移除的旧技能。 |
| BL-1034 | 已修复并删除 | 2026-12-14，[本轮集成](../specs/archive/bl-next-1214/spec.md)（Lane D）：成果详情委派入口与助理 `offerExecutors` 复用分区可用性结论，不提前启动 129-1 延后执行插件，排除状态读取失败／不可用／中途移出项目的执行方，事件仅传 `plugin_id`（UUID）且零硬编码 Coding。 |
| BL-post113-platform-plugin-names-and-reload-cleanup | 实测已满足并删除 | 2026-12-14，[本轮集成](../specs/archive/bl-next-1214/spec.md)复核基线 `5044b1a264`：`tooling/gates/platform-plugin-names.json` 仅余 5 份显式登记的协议常量文件（共 7 处，含 `git_host`、`diff.changeset.v1`/`coding.changeset.v1`、`git_hosts`、`diff.unified`），零插件耦合；`plugins/` 下 `location.reload()` 为 0，`apps/workbench/src/` 仅余 `browser/language-entry.ts:136` 一处语言切换重载。 |
| BL-966 | 已修复并删除 | 2026-12-12，Todo 同步和携入在写入前校验来源、关联、等待信息、编辑字段和历史。非法数据不会改变原待办、历史和概览。见[需求与验证](../specs/archive/bl-five-1212/spec.md)。 |
| BL-goals-cited-object-names | 已实现并删除 | 2026-12-09，产品收尾分支；行为、验证与未验证项见 [需求与证据](../specs/archive/bl-product-followups/spec.md)。 |
| BL-goals-concern-cite-picker | 已实现并删除 | 2026-12-09，产品收尾分支；行为、验证与未验证项见 [需求与证据](../specs/archive/bl-product-followups/spec.md)。 |
| BL-remove-standalone-worktree | 已实现并删除 | 2026-12-09，产品收尾分支；行为、验证与未验证项见 [需求与证据](../specs/archive/bl-product-followups/spec.md)。 |
| BL-skill-import-project-directory | 已实现并删除 | 2026-12-09，产品收尾分支；行为、验证与未验证项见 [需求与证据](../specs/archive/bl-product-followups/spec.md)。 |
| BL-action-input-declared-vs-actual | 已实现并删除 | 2026-12-13，#3144：没人读的字段和说不出必要性的限制直接删，必要的限制只写在动作声明一处（用户 2026-12-12）。 |
| BL-actions-definition-casts | 已实现并删除 | 2026-12-12，第 56-3 批：把定义强转或标成手写类型的写法清零，`tooling/gates/lint/no-handwritten-action-input.grit` 连同处理器输入上的强转一起拦，挡在 `pnpm lint:ci`。[执行方案](../specs/archive/action-input-contracts/spec.md#plan-56-3) |
| BL-hardcoding-remediation | 已收尾并删除 | 2026-12-12，[#3061](https://github.com/molis-ai/molis-work/pull/3061)（`0f8168b768`）：写死整改方案已完成（[归档方案](../specs/archive/hardcoding-remediation/spec.md)），高影响复查项全部修复，剩余中、低影响项移至 [BL-hardcoding-reaudit-1211](../specs/backlog/BL-hardcoding-reaudit-1211.md)。 |
| BL-coding-self-text-readback | 已落实并删除 | [#3032](https://github.com/molis-ai/molis-work/pull/3032) 在步骤上记入插入事实。恢复、报告和步骤页都读 `inserted.acceptance`，不解析回报。复核 `prologue-step-amend` 和 `coding-runtime-regressions`。[原两项](https://github.com/molis-ai/molis-work/blob/dc81bfbf434b105064f4d887a1d720c1a7ba608b/specs/backlog/BL-coding-self-text-readback.md) |
| BL-coding-session-title-structured | 已落实并删除 | [#3013](https://github.com/molis-ai/molis-work/pull/3013) 的后台起名经 `agent.draft-text` 请求结构化结果，读取 `value.title`。复核 `coding-session-title` 的无效结果与重命名交错。与上一项原在同一文件。 |
| BL-docs-code-divergence-1211 | 逐项核对后移除 | [原 41 项及归属](https://github.com/molis-ai/molis-work/blob/dc81bfbf434b105064f4d887a1d720c1a7ba608b/specs/backlog/BL-docs-code-divergence-1211.md)。原表 35 项已合，A7 已标出省略长度。H3、H6 由 #3018 保留导入全文及网页按需读取，复核 `characters-import`、`browser-observation-text`。本分支 [D6–D8](../specs/archive/bl-next-1212/spec.md) 删除设置空节、概览空回调、无人读取的 WorkspaceRef。资料目录实际用到 FilesCollection，在交接处按合同检查，保留该类型。 |
| BL-decision-90-91-final-sweep | 原草稿已合，删除 | [原逐项判定、保留项与来源](https://github.com/molis-ai/molis-work/blob/dc81bfbf434b105064f4d887a1d720c1a7ba608b/specs/backlog/BL-decision-90-91-final-sweep.md)。#2951、#2994、#3014、#3018 已合。原文与状态回归见 `assistant-thread-reply`、`pages-comments`、`contextual-fragment-offers`、`assistant-tool-words`。工作流交接的标题与正文已由 [#3008](https://github.com/molis-ai/molis-work/pull/3008) 和 #3013 改为结构化输出，复核 `workflows-plugin`。后续 [124-3b](../specs/post-anticorruption-roadmap/reference/batches/124.md#batch-124-item-3) 重写仍需保持此行为。其余两份复查单各自跟踪。 |
| BL-decision-90-91-codex-sweep | 已合入并删除 | 2026-12-13：2026-12-11 用户 1～6 项裁定与确认缺陷已随 #3018 及对应审查修复合入，`redact-secrets.ts` 的 `[REDACTED]` 脱敏旁路另在安全修复波次（`P1-25`）独立闭合；原 77 KB 清单留存于历史提交 [`b99e173891`](https://github.com/molis-ai/molis-work/blob/b99e173891a942def3bf9483076ce7b8999296cb/specs/backlog/BL-decision-90-91-codex-sweep.md)。 |
| BL-977 | 已落实并删除 | [ARCV-04](../specs/archive/architecture-convergence/progress.md) 收拢五处前缀和 Todo 检查。剩余灵光保存已随 [#2882](https://github.com/molis-ai/molis-work/pull/2882) 移除业务截断。当前正文、消息和首行标题不再为限长展开全文，读取也保留原件。复核 `lingguang-actions`、`lingguang-store`、`lingguang-material` 的长标题和非 BMP 字符。[原性能测量及边界](https://github.com/molis-ai/molis-work/blob/dc81bfbf434b105064f4d887a1d720c1a7ba608b/specs/backlog/BL-977.md) |
| BL-927 | 已核实，删除 | 2026-12-12，[#3126](https://github.com/molis-ai/molis-work/pull/3126) 已合。settings-connectors 由来源权限找到当前提供方，名称来自目录，项目链接用其标识。connectors-settings 脚本只接收已准备的文字和去处。[#3143](https://github.com/molis-ai/molis-work/pull/3143) 覆盖三语名称和改名。connectors-settings-behaviors 另核对外装提供方 UUID 和项目标签、无提供方不造链接、断开后不展示下一步。原出处 [PG-070](../specs/archive/repository-anti-corruption/privileges.md)。 |
| BL-566 | 已落实并删除 | [#2950 的消费类型授权裁定](https://github.com/molis-ai/molis-work/pull/2950) 已落实到固定版本正文与安装确认。[授权与拒绝验证](../specs/archive/plugin-recent-and-artifact-read/validation.md) |
| BL-home-recent-coverage | 已落实并删除 | [#2950 的最近来源裁定](https://github.com/molis-ai/molis-work/pull/2950) 已落实到 Manifest 声明、首页聚合、简报与点击重读。[范围与验证](../specs/archive/plugin-recent-and-artifact-read/validation.md) |
| BL-home-plugin-rows | 已修复并删除 | 2026-12-25，12-24 全仓审查整改（[决定 126](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-126)，R-43）：Pages、Todo、Goals、Coding、Feed、Inbox 不再自己截到 5 条，首页按本人设的条数读，另说还有几件。 |
| BL-assistant-rules-cancel-and-revoke | 已修复并删除 | 2026-12-12，四处都没有新增 C-09 例外：提醒规则读完页面列表后，按原调用再核对一次才写；判断规则的修改许可一直核对到写入事务内，撤回后再授予只对新请求有效；定时先进队列、最后只写一次记录，不再写了又删；设置页的提醒规则走助理面板动作，与 `assistant.rules.add` 共用字段 schema。交错用例在 `tests/assistant-attention.test.ts`、`tests/functions-authoring-actions.test.ts`、`tests/assistant-followups-collaborator.test.ts`、`tests/assistant-rule-pages.test.ts`。 |
| BL-rollback-acceptance | 随升级与回滚引擎删除关闭并删除 | 2026-12-06，第 113 批 113-8：「回到上一版」（`home rollback`、设置 › 更新的回退、说明卡的回退按钮）随休眠期 Home 升级、连续性与回滚引擎整体删除（零迁移，决定 70），没有可验收的对象。 |
| BL-upgrade-snapshot-key-dependency | 随升级与回滚引擎删除关闭并删除 | 2026-12-06，第 113 批 113-8：升级快照（`packages/storage/src/upgrade-snapshot.ts`）随休眠期 Home 升级引擎删除，清单里记密钥依赖的要求随之不存在。 |
| BL-onboarding-journey-flaky | 已修复并删除 | 2026-11-30：是页面问题，不是用例点错。页面上还留着一条较早的失败提示时，在网页正文框里打过字、400 毫秒的输入保存已经发出，再按网页那组的移除：按下让正文框失焦，失焦的 change 处理在 `finally` 里因为全局 `error` 非空就同步整页重画，被按住的移除按钮被换掉，松开时不产生 click；重画把还没删的正文写回框里、焦点放回正文框，正好是 CI 的现场。修法是 change 处理只为自己的改动或自己的失败重画（`apps/workbench/src/scripts/context-onboarding.ts`）。[开始引导回归](../tests/onboarding-journey.e2e.test.ts) FSS-37 用可控顺序（让一次选择保存失败、接着打字、等保存发出、再按移除）复现：修前每次在等「只剩一组」处超时，修后通过，并核对进入下一步时保存的选择只有文件夹、没有网页正文。CI 上那条失败提示从哪来，旧日志没有记，未能确认 |
| BL-1026 | 剩余项已修复并删除 | 2026-12-12，插件设置的项目和个人空间列表独立加载与重试，见[需求与验证](../specs/archive/bl-five-1212/spec.md)。2026-12-09 复核 main `45e1e46db8` 时，旧权限开关已随 install means grant 删除，入口凭据拒绝已有 security-invariants-plugin-permissions-http.test.ts 覆盖。 |
| BL-1020 | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：①前缀碰撞、②跨提交删前缀、③嵌套规则、④拆分前后样式比较均随 CSS 拆分器退役：d9a37ed72f（#2703）、bc7d99acaa（#2410）；plugin-workbench.ts:92-94 直接交完整样式，plugin-styles.test.ts:32-47 有相等断言。⑤403 KB/节省量仅旧优化补数；不代表全站视觉验收。 |
| BL-1021 | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：①运行时 owner 已用 Manifest plugin_uuid（plugin-sdk/src/ui/text-owner.ts:35-43）；门禁旧目录尾名当前没有碰撞，不把未来假设立项。②ui-text-provider.ts:265-273 按声明下发词典；③工作台共用词典当前仅有common/workbench前缀；提及插件的词条用于宿主界面，未发现插件专属键混入，不新增“文案不得提插件”的政策。 |
| BL-1024 | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：①integration-registry.ts:130-134,400-411 已按声明装配；②实际账号来自 connectors/access.ts:863-880，返回 config 不能覆盖绑定且保留键过滤；③integration-registry.ts:575-598 失败留 pending、下次重试；④attach 与 enable 路径分开；⑤SDK integration-declarations.ts:383-391 已检查连接方法子集（BL-690）。无已证实故障，删除纯核查/补测要求。 |
| BL-1027 | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：①PG-053 两份归档切片的措辞核查无现存故障，characters/terminal.ts:124-125 已判空；②Images/Shelf 旧动作视图随 b819fbbf61（#2155）、b57fd115ff（#2294）删除，现为 modules/shelf/src/contract.ts 的共同合同；③plugins/native/ppt/src/plugin.ts:42-55,106-119 在 contentStations 为空时明确拒绝，原项只是补测，无当前行为缺陷。 |
| BL-1029 | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：①旧 /api/functions/by-key 路由已移除，functions-plugin.test.ts:687,715 与 system-functions-actions.test.ts:133-137 覆盖；②Feed writer 注册、同步事务与 finally 撤绑定在 runtime-writes.ts:90-108、runtime-ports.ts:241-252，已有 await 后写拒绝；③plugin-evidence-service.ts:65-85 只释放本 holder，Feed history-pages/runtime-reconcile 留住所有正文，feed-evidence-holds.test.ts 有共享正文回归。 |
| BL-984 | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：直接 bind 确未另验 tenant pin（connectors/actions.ts:522-541），但正常激活 oauth.ts:2073-2102 已核站点并钉住；access.ts:580-582 显示 reauth_required，:631-634 拒请求并提示重连。旧无 pin 复现由底层 store fixture 制造，未证实正常生产入口缺陷；不新增重复 guard，不宣称 bind 检查已实现。 |
| BL-b32-review-followups | 剩余项已修复并删除 | 2026-12-13，[本轮](../specs/archive/bl-next-1213/spec.md)补齐 [#2093 复核](https://github.com/molis-ai/molis-work/pull/2093#issuecomment-6898179457) ②和③。任务按提供方及任务编号识别跟进，覆盖归档、建图前及较早工作。逐步询问按版本写入，冲突时核对当前决定。① Images 已于 2026-12-09 改用结构化失败原因和三语词条。 |
| BL-windows-pathext-batch-files | 已修复并删除 | 2026-12-13，[本轮](../specs/archive/bl-next-1213/spec.md)按 [#2578](https://github.com/molis-ai/molis-work/pull/2578) 的 C-06 约束，Windows 查找仅选能直接启动的 .exe、.com，跳过 .cmd、.bat，找不到时走原有不可用提示。通过模拟 Windows 路径及临时文件验证。 |
| BL-batch27-audit-followups | 剩余项已修复并删除 | 2026-12-13，[本轮](../specs/archive/bl-next-1213/spec.md)补齐③a、③b。能力标题缺失时主行只说动作，审批镜像失败显示词典提示，原始错误和编号保留在诊断。2026-12-09，复核 main `45e1e46db8`：①Inbox CPU 已由 #2351（5f06caf340）解决；②Feed source_name 为第三方来源文字、无已复现内部泄漏；③c stop_category 已结构化（#2800），未知第三方停止文字保留不另立缺陷；④B27SRC-05/07、⑤BFP-02/03、⑥Jelly 规模、⑦UN/IMG 余项、⑧最终 Full/C/数字均为补证；⑨红例已由 #2046 分流；⑩batch-27.json 已随 cb03f3e196（#2188）删除。 |
| BL-mr21-review-followups | 清理旧子项；[剩余保留](../specs/backlog/BL-mr21-review-followups.md) | 2026-12-09，复核 main `45e1e46db8`：①仅缺“禁止裸 slice”新静态门禁；按本轮删除纯补检查要求，不改现有门禁，实际截断归 BL-1002/1028。②#2255 已统一 findExactActionView；⑤113 B2 G4 已改发送键。⑦server/migrations/0001_sync.sql:2 已为 CHECK(version=1)；⑧旧 visual-audit 工作流已退役（113-2）；⑨仅验收编号缺测试引用，SSC-04 行为由 project-catalog directory_revoked 守，SAI-14/15已有引用，BCD-13旧迁移前提取消。 |
| BL-daily-a1-residuals | 清理旧子项；[剩余保留](../specs/backlog/BL-daily-a1-residuals.md) | 2026-12-09，复核 main `45e1e46db8`：D0328：source-pull-runtime.ts:9 已只从 builtin-drivers 读运行时；D0205 生命周期路径与测试分层已重做；D0229 FI7b 由 T-121 完成、规模由 #2026 承接；D0238 读取已分批，context-ledger.test.ts 有406份材料按200/200/6返回。剩余规模/编号补证按本轮移除。 |
| BL-work-line-layout-observers | 三项均已核实，删除 | 2026-12-09，复核 main `45e1e46db8`：2：work-line-layout.ts 已由 4e71dafa93（#2218）重写，旧 data-back/左翼 run 不再存在；相关测量在 nextFrame 后进行（:13,118,157-158,174），旧同步循环观察对象消失。2026-12-12，原 1、3 由[本轮](../specs/archive/bl-next-1212/spec.md)修复。`work-line-titlebar.e2e` 在隔离浏览器实拖侧栏，验证页签随可用宽度缩放并复原，无观察循环。启用减少动态效果时，未绘制完成前仍隐藏，绘制完成即显示，无脚本时保留 3 秒兜底。 |
| BL-test-suite-unification | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：自写 oracle 的16个文件未具名、未定位实际业务错误；5个直接 SQLite 导入中升级链/快照3文件已删除，其余 npm-distribution-smoke/runtime-payload 有意测试打包 storage。test-kit/src/sqlite.ts:2 重导同一个 storage 函数，直接 import 本身不改变行为；剩余只是口径和测试迁移，不改产品代码，不宣称已迁完。 |
| BL-work-line-background-provider-gaps | 清理旧子项；[剩余保留](../specs/backlog/BL-work-line-background-provider-gaps.md) | 2026-12-09，复核 main `45e1e46db8`：Alchemist 研究运行半项随 ae9f8948c7（#2279）删除，无 provider 可补；仅关闭该半项，平台作业选择仍见活条目。 |
| BL-goal-evidence-limits | 清理旧子项；[剩余保留](../specs/backlog/BL-goal-evidence-limits.md) | 2026-12-09，复核 main `45e1e46db8`：①②同轮来源规则属决定35③，非缺陷；③独立复查分档与⑥“true提升档位”随8e7fd7da3f（#2777）取消；④EvidenceLedger/judgeObjective为已记录可选采用；⑦未动项沿用属决定35②，state.ts:31 与 work-acceptance-parts.ts:17 已提供 carried/旧版本提示；⑧service.ts:231-235 已拒绝所见版本改变；⑨非同轮命令只记 wrong_object，不再有复查档位。⑤及⑪～⑯原条已关闭。⑩后台/子任务保守判定不另列缺陷，co-cited问题保留。 |
| BL-520 | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：Characters 已是 modules/characters 平台模块（PG-085），无 plugins/native/characters；agent-host-composition.ts:100,222,238 装配的 CharactersAgentCatalog 正是平台内部端口，不再等“变成插件或归平台”的决定。 |
| BL-053 | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：①drop_wheel_macos.rs:1418-1440 已实现浅深纸面与字色；②modules/shelf/src/surface/browser/document.ts:101-131 与 panel_keys 设置已实现 Esc/复制/粘贴/删除。删除旧实现待办不等于本人真机验收；轮盘后续设计仍归119-3/55-5。 |
| BL-134 | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：Feed factory.ts:89、Inbox client.ts:141、工作台 home-model-settings.ts:70 均在共享失败原因前加“当前输入已保留”句；共同出口由调用方补语境的路径已实现，B27-FF04/05/06有记录。 |
| BL-1002（2026-12-09 首轮清理） | 已清理旧子项（2026-12-31 整项关闭，见表顶 `BL-1002` 行） | 2026-12-09，复核 main `45e1e46db8`：1默认Prompt注册106-114无正文业务限长；5host-complete-text.ts:257-259仅拒空白，prompt/system不再分别限长；6instructionMaterials完整分段不是截断，不为常量另开任务。 |
| BL-1028 | 清理旧子项；[剩余保留](../specs/backlog/BL-1028.md) | 2026-12-09，复核 main `45e1e46db8`：4allowedDomains数量20已去，materials-service.ts:65-99全量传且有26域名测试；5旧sandbox source config链已换成ExtensionHost消息端口，integration-registry.ts:107-111,367-397原样交config，无当前旧字节cap核验对象。DNS/权限底线保留。 |
| BL-1003 | 剩余项已修复并删除 | 2026-12-14，[本轮集成](../specs/archive/bl-next-1214/spec.md)（Lane D）：`artifact-document-import.ts` 与 `browser/knowledge/import.ts` 对齐列表可用性与实际 `registry.accountRead("documents", ...)` 读取实现、`connections:use` 授权及 `BL-694` 沙箱域名声明，覆盖内置来源、已连账号但缺读取实现的第三方来源、撤权与跨 Home 隔离。2026-12-09 复核 main `45e1e46db8`：1 来源表与执行均捕获同一个 home；2 `integration-declarations.ts:161-175` 已拒同名 `document_source` 冲突。 |
| BL-1005 | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：①file-secret-store.ts:323-344,551-555将认证失败明确报secret_entry_decryption_failed，secret-store-format.test.ts:112-121已有坏tag拒读/文件不变；②:498-510,542-585允许定向删除或重写坏条目，:255-269恢复原master、不自动换key；③prefix删除658-671明示不解密、只删匹配引用，唯一旧项目生产调用随75892d881c（#2371）移除。纯补组合测试删除，不操作真实凭据。 |
| BL-330 | 已完成并删除 | 2026-12-21，[119-2 实现记录](../specs/post-anticorruption-roadmap/reference/batches/119.md#batch-119-2-record)：插件页的按钮写 `data-context-new`，在「建」面板里说一句、先看再建；Todo、Pages、Inbox 已接。 |
| BL-331 | 已完成并删除 | 2026-12-21，[119-2 实现记录](../specs/post-anticorruption-roadmap/reference/batches/119.md#batch-119-2-record)：`attach.find` 用系统搜索取候选，放在末尾；Pages「追加到文档」已接。 |
| BL-332 | 已完成并删除 | 2026-12-21，[119-2 实现记录](../specs/post-anticorruption-roadmap/reference/batches/119.md#batch-119-2-record)：`multiple` 的入口可拆成几条，逐条去掉、逐条请求号、逐条撤销；Todo 已声明。 |
| BL-336 | 已完成并删除 | 2026-12-23，[119-5 方案与记录](../specs/post-anticorruption-roadmap/reference/batches/119.md#batch-119-5-plan)：置物架的动作在共同动作目录里；架子上的行能拖进输入框、文稿和插件，多选能「一起交给助理」，桌面版到窗口边上转成系统拖放；讨论输入框收带出处的外部引文，联验归 132-6。 |
| BL-333 | 已完成并删除 | 2026-12-21，[119-2 实现记录](../specs/post-anticorruption-roadmap/reference/batches/119.md#batch-119-2-record)：「放进 Inbox」是 `inbox.capture`，与工作流交接走同一条接收路径；`passageDraft` 由 Pages 与 Inbox 共用。 |
| BL-1018 | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：①AST扫描确有限，但contracts/platform/ui.ts:483-485及运行时贡献入口拒spread后plugin_id，未发现冒名漏洞；②plugin-host-executor.test.ts:123-137已有拒绝不覆盖；③placement/index.ts:441,790,856-880拒多提供方；④artifacts/artifact-actions.ts:150-194已返回通用plugins/other；⑤artifact-pins.ts:226-236的title无业务上限，browser-ui.ts:221-222按owner标题安全显示。剩余只是扫描/证据范围，未声称视觉已验收。 |
| BL-623 | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：同一W4-01探针走完全部生命周期只是补验收组合；probe-plugin-installed.test.ts:32仍只覆盖安装/发现/调用/重启，但security-invariants-plugin-lifecycle.test.ts:60,79,156,191-241已有升级/停用跨重启/卸载/主体拒绝，plugin-trust-http.test.ts:94有BL623-08。无已定位行为失败，不宣称本轮测试或本人验收。 |
| BL-b05-review-nonblockers | 目录合同已对齐 | 2026-12-09，复核 main `45e1e46db8`：①删除答复不明保留key在project-settings.ts:249-255，纯补测；②旧目录浮层已换系统选择器；③DirectoriesPage已收敛ProjectDirectoryPage；④directoryPage仅补测；⑤presentation-declaration.ts:106-110拒无owner；⑥git/schemas.ts:37,46已as const并复制；⑧capabilities.ts:2-9已修flex级联；⑨amber色差无当前具体故障；⑩judgment-rules/ui.ts已有稳定三语键；SSC-04目录读取拒撤权已在project-catalog.ts:463-467，余项补编号；SSC-29旧行缺口与零迁移不符；设置GET复用read.directories（project-workspace-http.ts:68-70）。 ⑦ [现行合同](../specs/shared-sources-and-surfaces/spec.md)按 D-10 核对九个动作、目录权限和运行位置，C-1 标为历史。 |
| BL-b35-review-followups | 逐项复核后删除（非本轮产品修复） | 2026-12-09，复核 main `45e1e46db8`：S8 tool-fetcher.ts:58-81虽有宽类型断言但消费者只读已有toolsRoot/registry，纯重构建议；S10图为有注释的截图placeholder、无当前主题行为故障；attach独立权限是已接受materials:read上的未来可选建议（plugin-materials.ts:89-95），未发现越权；SDK已在d9a37ed72f改通用ui/code-basics命名，不为文件拆分偏好留待办。 |
| BL-b36-review-followups-roles | 已核实剩余两项，删除 | 2026-12-09，复核 main `45e1e46db8`：renderAlert尾部替换在feedback.ts:66-68当前结构下正确，纯重构；导入来源可见在import-ui.ts:28/import-client.ts:247，纯补e2e；旧停用确认已无；候选primary层级为视觉建议无故障证据；source-ladder注释当前已明确；第6轮focus-visible已有全局样式；RAC-2850触控为补测；coding-session-follow旧时序建议无当前复现；characters v2注释与当前v1不符；agent-action-selection.e2e已随d9a37ed72f删除。2026-12-12，[#3134](https://github.com/molis-ai/molis-work/pull/3134) 撤掉说明小字。[#3143](https://github.com/molis-ai/molis-work/pull/3143) 按调用方语言提供角色管理链接。[本轮](../specs/archive/bl-next-1212/spec.md) 验证个人原件和项目成员三语目录及本人原题，修复候选面板 Esc 和回焦，保留菜单优先，见 kit-catalog、project-role-picker.e2e。本人验收留在 BL-b36-roles-acceptance。 |
| BL-986 | 已修复并删除 | 2026-12-09，分支 `claude/bl-small-fixes-f6ec3b`：Artifacts 的 link-subjects 端口拒绝时改抛结构化 `ActionError`（`artifacts.link_subjects_failed`，kind `internal`），不再漏成未分类异常；Goals 的 `namedGoal` / `goalExists` 对同一个 Goal 只读一次。用例在 `tests/artifact-links.test.ts` 与 `tests/goals-declared-stage.test.ts`。 |
| BL-983 | 已修复并删除 | 2026-12-09，分支 `claude/bl-small-fixes-f6ec3b`：连接器 CLI 与引导说明按自有键查（`Object.hasOwn`），`constructor`、`__proto__` 之类原型上的名字不再查到东西。用例在 `tests/connector-cli.test.ts`。 |
| BL-1016 | 已修复并删除 | 2026-12-09，分支 `claude/bl-small-fixes-f6ec3b`：`review-show` / `review-shown` 带上本次展示的 nonce，同一个槽位连着两次展示时，前一次的回执只结清前一次。用例在 `tests/plugin-frame-toolbar-actions.test.ts`（只加载工作台源码，避免与 e2e 的构建产物混载）。 |
| BL-550 | 已完成并删除 | 2026-12-09，分支 `claude/bl-small-fixes-f6ec3b`：质感收尾的页面脚本从字符串改为带类型的 `packages/design-system/src/browser/craft-finish.ts`，构建时由 esbuild 打成 `dist/craft-finish-client.js`，经 `page-clients.ts` 读入，`CRAFT_FINISH_CLIENT_SCRIPT` 的出口不变。 |
| BL-009 | 按新批次验收关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：界面与手册已重做，验收随新批次进行，旧验收条目不再保留。 |
| BL-111 | 按新批次验收关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：界面与手册已重做，验收随新批次进行，旧验收条目不再保留。 |
| BL-320 | 按新批次验收关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：界面与手册已重做，验收随新批次进行，旧验收条目不再保留。 |
| BL-batch20-membership-acceptance | 按新批次验收关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：界面与手册已重做，验收随新批次进行，旧验收条目不再保留。 |
| BL-165 | 按新批次验收关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：界面与手册已重做，验收随新批次进行，旧验收条目不再保留。 |
| BL-1009 | 未复现观察关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：一次性或偶发的观察，之后未再复现；CI 现在失败会重跑并记为 flaky，再出现时带证据另立新条目。 |
| BL-1023 | 未复现观察关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：一次性或偶发的观察，之后未再复现；CI 现在失败会重跑并记为 flaky，再出现时带证据另立新条目。 |
| BL-1053 | 未复现观察关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：一次性或偶发的观察，之后未再复现；CI 现在失败会重跑并记为 flaky，再出现时带证据另立新条目。 |
| BL-101 | 未复现观察关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：一次性或偶发的观察，之后未再复现；CI 现在失败会重跑并记为 flaky，再出现时带证据另立新条目。 |
| BL-110 | 未复现观察关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：一次性或偶发的观察，之后未再复现；CI 现在失败会重跑并记为 flaky，再出现时带证据另立新条目。 |
| BL-412 | 未复现观察关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：一次性或偶发的观察，之后未再复现；CI 现在失败会重跑并记为 flaky，再出现时带证据另立新条目。 |
| BL-997 | 未复现观察关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：一次性或偶发的观察，之后未再复现；CI 现在失败会重跑并记为 flaky，再出现时带证据另立新条目。 |
| BL-host-log-stray-input-invalid | 未复现观察关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：一次性或偶发的观察，之后未再复现；CI 现在失败会重跑并记为 flaky，再出现时带证据另立新条目。 |
| BL-connections-draft-resume-covered | 未复现观察关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：一次性或偶发的观察，之后未再复现；CI 现在失败会重跑并记为 flaky，再出现时带证据另立新条目。 |
| BL-assistant-more-menu-shift | 未复现观察关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：一次性或偶发的观察，之后未再复现；CI 现在失败会重跑并记为 flaky，再出现时带证据另立新条目。 |
| BL-installed-plugin-mac-fixtures | 未复现观察关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：一次性或偶发的观察，之后未再复现；CI 现在失败会重跑并记为 flaky，再出现时带证据另立新条目。 |
| BL-032 | 按模型能力不打补丁关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：属模型能力问题，不加禁令、正则或特例补丁。 |
| BL-089 | 按模型能力不打补丁关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：属模型能力问题，不加禁令、正则或特例补丁。 |
| BL-104 | 按模型能力不打补丁关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：属模型能力问题，不加禁令、正则或特例补丁。 |
| BL-037 | 由第 116 批结清并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：由记忆批 [116](../specs/post-anticorruption-roadmap/reference/batches/116.md) 承接，[116-3](../specs/post-anticorruption-roadmap/reference/batches/116.md#batch-116-item-3) 定自动写入的默认值，并让一次性事项不进长期记忆。 |
| BL-093 | 由第 116 批结清并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：由记忆批 [116](../specs/post-anticorruption-roadmap/reference/batches/116.md) 承接，[116-3](../specs/post-anticorruption-roadmap/reference/batches/116.md#batch-116-item-3) 定自动写入的默认值，并让一次性事项不进长期记忆。 |
| BL-160 | 无使用数据关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：没有使用数据支撑；真觉得烦时再另立新条目。 |
| BL-mcp-delegation-chain | 接受现行行为关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：接受现行行为：下一次调用会重新核对并拒绝。 |
| BL-mcp-dependency-caller-revoke | 接受现行行为关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：接受现行行为：下一次调用会重新核对并拒绝。 |
| BL-1045 | 接受现行行为关闭并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：接受现行行为：下一次调用会重新核对并拒绝。 |
| BL-167 | 移到路线书远期项并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：移到[暂缓与条件项 · 远期（未排批）](../specs/post-anticorruption-roadmap/reference/deferred.md#far-term-unscheduled)，不排批次。 |
| BL-169 | 移到路线书远期项并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：移到[暂缓与条件项 · 远期（未排批）](../specs/post-anticorruption-roadmap/reference/deferred.md#far-term-unscheduled)，不排批次。 |
| BL-030 | 移到路线书远期项并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：移到[暂缓与条件项 · 远期（未排批）](../specs/post-anticorruption-roadmap/reference/deferred.md#far-term-unscheduled)，不排批次。 |
| BL-034 | 移到路线书远期项并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：移到[暂缓与条件项 · 远期（未排批）](../specs/post-anticorruption-roadmap/reference/deferred.md#far-term-unscheduled)，不排批次。 |
| BL-039 | 移到路线书远期项并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：移到[暂缓与条件项 · 远期（未排批）](../specs/post-anticorruption-roadmap/reference/deferred.md#far-term-unscheduled)，不排批次。 |
| BL-334 | 移到路线书远期项并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：移到[暂缓与条件项 · 远期（未排批）](../specs/post-anticorruption-roadmap/reference/deferred.md#far-term-unscheduled)，不排批次。 |
| BL-307 | 移到路线书远期项并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：移到[暂缓与条件项 · 远期（未排批）](../specs/post-anticorruption-roadmap/reference/deferred.md#far-term-unscheduled)，不排批次。采用线 10-20 已停，余项归第 62／65 批。 |
| BL-308 | 移到路线书远期项并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：移到[暂缓与条件项 · 远期（未排批）](../specs/post-anticorruption-roadmap/reference/deferred.md#far-term-unscheduled)，不排批次。采用线 10-20 已停，余项归第 62／65 批。 |
| BL-app-account-environment | 并入发行批 REL-2 并删除 | 2026-12-09 用户定（BL 不确定条目裁定）：打包时选账号环境、dev 回调地址由配置生成，记在 [REL-2](../specs/post-anticorruption-roadmap/reference/batches/rel-2.md#review-2026-12-09)。 |
| BL-969 | 已修复并删除 | 2026-12-09，分支 `claude/bl-small-fixes-f6ec3b`：项目关系缺失（`project_relation_missing`）改为 `internal`（HTTP 500），拒绝后不回写关系。用例在 `tests/runtime-binding-error-codes.test.ts`。 |
| BL-1019 | 已修复并删除 | 2026-12-09，分支 `claude/bl-small-fixes-f6ec3b`：agent-host 每条起步路径只核一次动作是否受支持（`frozenGateway` 先核再取授权动作）；流事件已按自有键分派，用例补上 `constructor` / `toString` / `__proto__` 帧都算未知帧（`tests/prologue-stream.test.ts`）。 |
| BL-frame-container-double-read | 已修复并删除 | 2026-12-09，分支 `claude/bl-small-fixes-f6ec3b`：读法成立：画框重画时为展开块新建正文并再读一次。`plugins/native/goals/src/browser/frame-blocks.ts` 现在让同一块正文在读取途中共用这一次读取，读完即释放、下次打开重新读。原 e2e `tests/workbench-frame-container.e2e.test.ts` 已在瘦身中删除，新用例在 `tests/goals-frame-blocks.test.ts`（不加载 Goals 构建产物）。 |
| BL-side-browser-socket-drops-last-frame | 已修复并删除 | 2026-12-09，分支 `claude/bl-small-fixes-f6ec3b`：侧栏浏览器帧通道在两帧未写出时留住最新一帧（只留一帧、后到的替换先到的），写完回调里通道空出就补发，静止前的最后一帧不再丢失。用例在 `tests/browser-socket-close-pending-bind.test.ts`：同一轮交出多帧时最后一帧仍送到。 |
| BL-startup-names-yarn-bun | 已修复并删除 | 2026-12-09，分支 `claude/dreamy-dubinsky-d9aa1f`：按 Yarn Berry 与 Bun 的官方文档逐项过了一遍，C-06 名单只收紧。`launch` 加 `YARN_PLUGINS`、`YARN_INJECT_ENVIRONMENT_FILES`、`BUN_OPTIONS`、`BUN_BE_BUN`、`BUN_RUNTIME_TRANSPILER_CACHE_PATH`；`redirect` 加 `YARN_GLOBAL_FOLDER`、`YARN_CACHE_FOLDER`、`YARN_PNP_UNPLUGGED_FOLDER`、`BUN_INSTALL`、`BUN_INSTALL_CACHE_DIR`、`BUN_INSTALL_GLOBAL_DIR`、`BUN_INSTALL_BIN`（`packages/contracts/src/platform/local-process.ts`）。Bun 没有指定 bunfig 的变量。登记在 `docs/system/CONTRACT-CHANGES.md`「C-06 名单变更登记」，两组各一条用例在 `tests/security-invariants-local-mcp.test.ts`。 |
| BL-1008 | 已修复并删除 | 2026-12-09，分支 `claude/dreamy-dubinsky-d9aa1f`：修前连接器来源的地址解析到私网时，宿主把驱动抛出的拒绝归成 `provider_failed`，Feed 记成「中断、可安全重试」，不开来源故障。现在宿主认出自己那次私网拒绝，把这次拉取收成 `configuration`（`apps/local-host/src/connectors/access.ts`），Feed 停在失败、开来源故障、同一幂等键重放不再拉取。RSS 路径本来就是不可重试的配置错误，没改。用例在 `tests/security-invariants-source-account.test.ts` 与 `tests/feed-connectors.test.ts`。 |
| BL-connection-card-key-origin-fixed-head | 已修复并删除 | 2026-12-09，分支 `claude/dreamy-dubinsky-d9aa1f`：`other`、`paste`、`key`、`refused` 几步都把去向写进固定标头，位置和选账号那步相同；图片目标用同一句话，服务自己的密钥写发往的地址（`apps/workbench/src/connection-need-card.ts`），沿用现有三语词条。标记用例在 `tests/security-invariants-connection-card.test.ts`，460×560 小窗口用例（每步下限、滚到底整行可见、按钮可按）在 `tests/security-invariants-connection-card.e2e.test.ts`。 |
| BL-371 | 已修复并删除 | 2026-12-09，分支 `claude/sad-varahamihira-29f999`：运行时能力矩阵加 `session.message`（会话之间替人传信）。适配器按接上的 `messages.sendForPeople` 与 `messages.act` 声明，Host 报告时按实际接线收窄。Coding 的委派在建会话前先查这一项，不支持就回 `coding.runtime_unavailable`；原来「建好会话、失败后归档」的分支已删。用例在 `tests/coding-state-coalesce.test.ts` 与 `tests/agent-host.test.ts` |
| BL-goals-contract-forwards | 已修复并删除 | 2026-12-09，分支 `claude/sad-varahamihira-29f999`：Goals 的 `./contract` 不再转发 SDK 的 `array`/`nullable`，Goals 内部改为直接从 SDK 引入，`CONTRACT_RUNTIME_EXPORTS` 同步删去。`object` 单独判断后保留：它是 Goals 自己的包装（放宽成 `ActionSchema` 来配手写类型），和 `text`、`identifier` 同类，不是转发 |
| BL-sandbox-schema-required | 已修复并删除 | 2026-12-09，分支 `claude/sad-varahamihira-29f999`：`JsonSchema` 改为按 `type` 区分的联合类型，与 `assertJsonSchema` 一致：`object` 必写 `properties` 与 `required`，`array` 必写 `items`。没有选「缺省当空」，理由记在 `docs/system/CONTRACT-CHANGES.md` 第 3 节 |
| BL-contract-schema-version-readers | 已修复并删除 | 2026-12-09，分支 `claude/sad-varahamihira-29f999`：`ContractDescriptor.schemaVersion` 与 7 个描述符里的这一项删除；Evaluation 的 `rule_version` 改读 `EVALUATION_RULES_REVISION`（仍为 1）。API 快照与它的更新命令已在 `113-2` 退役，没有可重新生成的快照 |
| BL-framed-area-tidy | 已完成并删除 | 2026-12-09，bl-cleanup-batch：① `FRAMED_AREA_MIN_WIDTH`、`FRAMED_AREA_WIDE_FROM`、`FramedAreaOptions` 改为文件内私有；`FRAMED_AREA_STEADY_MS` 有测试读取保留导出；`FRAMED_AREA_LIMIT`、`TASK_GRANTS_UNAVAILABLE` 已不存在；② `installationOf` 已不存在 |
| BL-d16-feed-information-plan-copy | 已完成并删除 | 2026-12-09，bl-cleanup-batch：`feed.information-plan.rule-ready` 三语与两份提示词改为保存即生效、只作用于新条目、可先用样例试、随时可改可删；未跑 Feed 评测 |
| BL-coding-resource-limit-wording | 已完成并删除 | 2026-12-09，bl-cleanup-batch：`RESOURCE_LIMIT_EXCEEDED` 单独归为 `too-large`（三语「超出单次上限」，提示拆小、分批或换方式读），轮次预算仍为 `budget`；断言并入 `tests/coding-timeline-symbol-words.test.ts` |
| BL-coding-integration-permission-reason | 已完成并删除 | 2026-12-09，bl-cleanup-batch：权限现由 Git Manifest 声明，`review:git-integration` 理由（三语）补上「在独立工作树里运行的会话」；同意按插件 UUID + 种类 + 对象记，不看理由文字，改理由不触发重新确认 |
| BL-coding-changeset-diff-field | 已完成并删除 | 2026-12-09，bl-cleanup-batch：删 `CodingFileChange.diff` 字段与解析校验，写入方、标本和测试同步；开发前零兼容，不升类型版本 |
| BL-home-exports-cleanup | 已完成并删除 | 2026-12-09，bl-cleanup-batch：① 删 `homeStarts`／`PluginHomeStart` 与视图级 `start` 整条链（contracts `UiViewStartEntry`、`UiViewIntakeEntries.start`、ui-host 复制、目录词条），首页起点只由 surfaces 的 `startsFor` 读意图级 `start`；② `SurfaceCorrection`、`SurfaceCorrectionsDatabase` 不再从包入口导出，`declaredAction` 改为文件内私有；③ `locale-switch.ts` 已随决定 93 删除；④ `project-home-shortcuts` 词条已为零 |
| BL-shared-tool-copies | 已完成并删除 | 2026-12-09，bl-cleanup-batch：其余手写 `isRecord`/`isObject` 与 HTML 转义改用 contracts/SDK 的 `isRecord` 与 SDK `/ui` 的 `escapeHtml`。保留：内联客户端脚本的本地副本（不能 import）、`web-service-platform.ts` 的 `escapeXml`（XML 要 `&apos;`）、Feed `runtime-connector.ts` 的 `isPlainObject`（还核原型） |
| BL-1066 | 已完成并删除 | 2026-12-09，bl-cleanup-batch：`compareCodeUnits` 与 `isRecord` 放进 `packages/contracts/src/platform/json.ts`；SDK `json-value.ts` 仍留自己的一份（`scripts/gates/translations.mjs` 打包 SDK 源码时只给 contracts 的 `platform/ui`、`platform/actions` 配别名，改门禁归统筹）；contracts 与各插件、模块里剩下的手写码元比较器改用它。保留：`question-rules.ts` 的 `momentOrder`（比较 `string|number`）、两分支 `? -1 : 1` 比较器、不能 import 的内联客户端脚本 |
| BL-d16-keep-edits-catalog-leftovers | 已完成并删除 | 2026-12-09：组件板（现在在 `tooling/design-board/src/catalog-keep-edits.ts`）「提示里的按钮」「你写的」「步骤上的小点」「字段到达光」四节的标本改成编辑一条团队笔记的中性场景，三语词条都在组件板按需词包 `workbench.catalog-keep-edits.*`；只剩组件板在用的 23 个工作台词条（`workbench.client-keep.*` 9 个、`workbench.client-records.publish-first-version`、`workbench.ui.rule-changed-*` 等 13 个）从 `zh`/`en`/`ja` 主词包删除。设置帮助里判断规则的 `how`/`scope` 三语改成「自动保存、保存即生效」与「试一试不执行动作、插件规则另存一份」。 |
| BL-458 | 已修复并删除 | 2026-12-09：搜索来源（`GET /api/contextual/surfaces`）一页读一次：`apps/workbench/src/scripts/client/contextual-surfaces.ts` 的读取器由上下文工具栏与每个插件页面框共用，插件开关（`molis-work:plugins-changed`）后重读，读失败不留；`mountFrame` 与页面授权并行读，不再串行多等一次。不轮询。 |
| BL-over-frame-room-content-sized | 已修复并删除 | 2026-12-09：`over-frame.ts` 的 `pageRoom` 只把高度不随内容长的裁剪框（定高、上下都定位、伸展的 flex/grid 子项、带 px 上限的框按上限）算进页面能用的高度；随内容长的裁剪框跳过，被压小的区域能长回来。 |
| BL-quiet-reopen-overrides-choice | 已修复并删除 | 2026-12-09：静默重开（`reopenRecord`）在本人于页面里点按或按键、页面自己发出选择、或外壳撤回请求（`molis-work:open-record` 的 `signal`，框内收到 `open-record-cancel`）时让位，本人的选择为准。 |
| BL-host-surface-stage-owner | 已修复并删除 | 2026-12-09：`pluginWorkbenchPacks` 与 `sharedStageModel` 都从 `WORKBENCH_SURFACE_CATALOG`（`HostSurfaceRegistration`）取宿主表面，不再查内置插件目录。 |
| BL-settings-doors-web-entry | 已修复并删除 | 2026-12-09：三个设置入口改为通用 `webEntryDoor`（`apps/local-host/src/settings-entry-doors.ts`，新增 `enter`），删除 `with*SettingsEntry` 与三组凭据集合；拒绝条件进 S-page-entry-actions 5，项目须等于入口签发时的项目。 |
| BL-b42-acceptance | 随 Skill 去版本关闭并删除 | 2026-12-09 BL 复查：第 113 批 c24a0e3c0b（#2665）删除 `skills.drafts.*`、`skills.versions.list` 与 `skill_drafts` 表（决定 70 ⑤），草稿、采纳与版本对照都不在了；保存即生效的验收留在 BL-b41-acceptance。 |
| BL-n14-rule-stale-reload-listen | 随后写者赢关闭并删除 | 2026-12-09 BL 复查：c0aa5f2bf2（#2600）删除判断规则页的「载入最新版／放回」常驻提示，规则改为后写者赢（spec §5.9 口径二十八第 6 项，D6），要听、要走的提示格已不存在。 |
| BL-647 | 已修复并删除 | 2026-12-09 BL 复查：恢复之后才装上的产出插件，其声明的成果类型照常校验与登记（S-81 不放宽），回归在 `tests/security-invariants-artifact-declarations.test.ts`。 |
| BL-531 | 已修复并删除 | 2026-12-09 BL 复查：主体提议的默认规则按当前目录补齐目标（`modules/judgment-rules` 的 `completeDeclaredRuleTargets`，Host 在 `judgment-rules-host.ts` 传入现行目录），不再用登记时的快照。 |
| BL-690 | 已修复并删除 | 2026-12-09 BL 复查：集成声明的 `connection_methods` 按服务自己声明的认证方式校验（`packages/plugin-sdk/src/integration-declarations.ts`），未声明的方式报结构化错误。 |
| BL-938 | 已退场并删除 | 2026-12-09 BL 复查：Goal 页的「最近结果」贡献（Goals `decision-results.ts`、`decision-results-ui.ts` 及其样式与文案）删除。 |
| BL-evaluation-read-cost | 已修复并删除 | 2026-12-09 BL 复查：观察服务新增公开动作 `observation.evidence.list`（每次最多 100 条，权限与 `evidence.get` 逐条一致），评测按页批量读证据，不再每条一次调用。 |
| BL-context-ledger-initialize-schema | 已修复并删除 | 2026-12-09 BL 复查：关系账本不再建表，只核对 `context_edges` 存在；建表归库的 owner 显式调 `createContextLedgerSchema`（`CREATE TABLE IF NOT EXISTS`，C-12），`initializeSchema` 选项删除。 |
| BL-1014 | 随 CAS 退场关闭并删除 | 2026-12-09 BL 复查：针对的 `tests/memory-settings-cas.e2e.test.ts` 与记忆设置 CAS 已由 467af9589f（slim-15）删除；AGENTS「不以单人 CAS 阻断本机保存」。 |
| BL-174 | 按不干涉原则关闭并删除 | 2026-12-09 BL 复查：无模型时按内容形状猜去处（短句记待办、长段记灵光）即「用脆正则猜意图」，与 AGENTS 不干涉原则及决定 70 ① 相悖。 |
| BL-962 | 随角色去版本关闭并删除 | 2026-12-09 BL 复查：decb32d4fc（#2645，113 A2）删除 `selectPublication`，`modules/characters` 已无发布版本（决定 70 ④）。 |
| BL-composer-old-home-draft-revision | 按零兼容关闭并删除 | 2026-12-09 BL 复查：旧 Home 草稿修订号兼容属 1.0 前零存量、零兼容范围（AGENTS 一）；`tests/fixtures/golden-homes` 已删除。 |
| BL-1013 | 随用例删除关闭 | 2026-12-09 BL 复查：目标用例 `tests/goals-tree.e2e.test.ts` 已在 d9a37ed72f（#2703）删除。 |
| BL-113 | 随旧创作台退场关闭并删除 | 2026-12-09 BL 复查：旧 builder「显示问题→交回设计→门禁重试」流水线随 113-5 K1（#2464）删除；新创作台为 Coding Agent + Advanced Settings + Isolated Test Sandbox（决定 70 ③），修复轮由第 114 批重新设计。 |
| BL-505 | 已满足删除条件 | 2026-12-09 BL 复查：条目自身的删除条件已满足：`SANDBOX_SERVICE_FATE`、`SANDBOX_NOT_GIVEN`、`packages/plugin-sandbox`、`contracts/platform/plugin-sandbox.ts` 都已不存在（113 X-2a 单 ExtensionHost）。 |
| BL-551 | 随部件包删除关闭 | 2026-12-09 BL 复查：`plugin-component-*` 已在 113-8 删除，打包对象不在了。 |
| BL-b47-package-prompt-default-version | 随去版本关闭并删除 | 2026-12-09 BL 复查：决定 70 ③④ 去掉插件与提示词版本号和原地升级；`releaseInstructions` 全仓已无。 |
| BL-manifest-view-group-personal | 随个人插件分类退役关闭 | 2026-12-09 BL 复查：决定 66 取消个人插件分类，`isPersonalPlugin` 已删；`packages/contracts/src/platform/ui.ts` 的 `personal` 是任何分区都可声明的功能分组。 |
| BL-same-id-same-range | 随去版本关闭并删除 | 2026-12-09 BL 复查：决定 70 ③④：无原地升级，升级 = 新 UUID（可选 `supersedes`），「同编号同版本范围」不会再出现。 |
| BL-studio-minimax-code-generation | 随旧创作台退场关闭并删除 | 2026-12-09 BL 复查：`apps/local-host/src/plugin-builder/` 已删（113-5 K1，决定 70 ③）；新创作台由第 114 批重做。 |
| BL-writer-worktree-parent-gone | 按零迁移关闭并删除 | 2026-12-09 BL 复查：修旧数据的升级路径属 1.0 前零迁移范围（AGENTS 一）。 |
| BL-072 | 随装配统一关闭并删除 | 2026-12-09 BL 复查：条目自注「随 44B 清空构建期装配例外同步消失，代码合入时同步销账」；版本化升级与恢复链已随决定 70 ④ 删除。 |
| BL-1025 | 随沙箱包库删除关闭 | 2026-12-09 BL 复查：`SandboxPackageStore` 已删（740d23dbb9 #2574、d9a37ed72f #2703）。 |
| BL-1049 | 随旧创作台退场关闭并删除 | 2026-12-09 BL 复查：所指 `apps/local-host/src/plugin-builder/agent-surface.ts` 与 `sandboxPluginManifest` 已删（113-5 K1）；生成插件的图标由第 114 批新创作台按 Manifest 重新处理。 |
| BL-1059 | 随离线快照与升级链删除关闭 | 2026-12-09 BL 复查：离线快照属已删的升级链；`computer` 已在 `apps/local-host/src/home-stores.ts` 与 HOME-DATA 登记，两份 MCP 动作 JSON 已随 #2703 删除。 |
| BL-1069 | 随后写者赢关闭并删除 | 2026-12-09 BL 复查：D6 后写者赢落地后各读取版本字段均为可选（如 `plugins/native/cognia/src/store.ts` 的 `expectedEtag?`），不再有「漏带版本」这类拒绝可区分。 |
| BL-1070 | 随升级链删除关闭 | 2026-12-09 BL 复查：升级链已随决定 70 ④ 删除，对象不在了。 |
| BL-126 | 按零迁移关闭并删除 | 2026-12-09 BL 复查：v7 维护项；真实 Home 已于 10-30 清空重建，1.0 前零迁移。 |
| BL-139 | 随 L() 退场关闭并删除 | 2026-12-09 BL 复查：运行时 `L()` 已退场，界面文字走稳定键 `t()`；en.json 不再有「Started」误译。 |
| BL-487 | 按零迁移关闭并删除 | 2026-12-09 BL 复查：`sessions.db` 已换成 `external-sessions/external-sessions.db`（`horizontal/sessions/src/store.ts`），旧数据清理无对象（零迁移，真实 Home 10-30 重建）。 |
| BL-625 | 随 project_reach 退役关闭 | 2026-12-09 BL 复查：决定 66 退役 `project_reach`，沙箱已删除；`tests/action-read-history.test.ts` 断言该读取不再提供。 |
| BL-shelf-admit-folder | 前提已变关闭 | 2026-12-09 BL 复查：`modules/shelf/src/admissions.ts` 的 `admitFolder` 现在复制字节，不再关联工作目录，输入／输出目录角色的前提不在。 |
| BL-692 | 随身份统一关闭并删除 | 2026-12-09 BL 复查：决定 70 ④ 与补充③：插件身份只认 UUID 精确匹配、撞身份只问一次是否替换（`packages/plugin-runtime/src/install-identity.ts`、安装预览 `replacing`），嵌套与占用身份不再存在。 |
| BL-693 | 随沙箱限额退役关闭 | 2026-12-09 BL 复查：`DEFAULT_SANDBOX_LIMITS`／`SandboxCallControl` 全仓已无；业务限额归插件 Manifest（决定 70 ②）。 |
| BL-970 | 随身份统一关闭并删除 | 2026-12-09 BL 复查：点分路径嵌套身份已退役，插件只认 UUID；`apps/local-host/src/install-identity.ts` 已不存在。 |
| BL-979 | 随去签名关闭并删除 | 2026-12-09 BL 复查：决定 70 ③ 去签名；RAC-241 与按安装起的沙箱进程全仓已不存在。 |
| BL-1063 | 已完成并删除 | 2026-12-09，`claude/bl-copy-leaks-f7f9e6`：① 模型设置的拒绝提示（`apps/workbench/src/scripts/settings-models.ts` 的 `refused()`）只在真的换了钥匙时写「拒绝了新密钥」：密钥框有字，或下拉选中的连接不是页面打开时的那条；密钥框留空又没换连接时，检查的是现有密钥，按现有密钥被拒说。② 核对后无需改：保存路由（`apps/local-host/src/web-model-settings.ts`）在写入前由 `verifyModelConnection` 检查，没通过就抛错、不写；`rememberModelCheck(..., "connected")` 只在通过后调用，被拒的这次不进「上次检查」，与连接一侧（④d，#1903）同一口径。 |
| BL-987 | 已完成并删除 | 2026-12-09，`claude/bl-copy-leaks-f7f9e6`：连接器卡片外的视图改用卡片同一上限。`apps/workbench/src/settings-connector-guide.ts` 新增 `connectorName(card)`（按 `CONNECTOR_NAME_MAX_CHARS` 整字截断），请求页头与设备码提示（`settings-connector-request.ts`）、引导文字与占位、设置页（`settings-connectors.ts`）都用它；连接详情的来源行（`settings-connector-account.ts`）按 `CONNECTOR_SOURCE_MAX_CHARS` 截断。用例：`tests/connectors-settings-behaviors.test.ts`「BL-987: views outside the card cut a package's declared name and source to the card's limit」。 |
| BL-composer-source-words-installed | 已完成并删除 | 2026-12-09，`claude/bl-copy-leaks-f7f9e6`：条目点名的两处（`web-capabilities.ts` 的 `libraryTitles`、`task-grants-settings-http.ts` 与 `task-grant-actions.ts`）已随 #2703（决定 70）删除。现存唯一只按内置登记取词、会盖掉运行中发行物文字的是授权页的插件名（`apps/local-host/src/authorization-action-owners.ts` 的 `authorizationOwnerTitles`）：改为在所选项目里先用 `runningPluginTextIn` 按此刻运行的发行物取词，取不到才退回 `registeredInstallationText`，与输入框来源、插件目录同源。`registeredInstallationText` 的其余调用方（scope-installations、plugin-install-service、authorization-uninstalled-plugins）已优先运行中或已存包的文字，或针对已卸载的条目。 |
| BL-judgment-rules-step-bar-narrow | 已完成并删除 | 2026-12-09，`claude/bl-copy-leaks-f7f9e6`：判断规则步骤条（`apps/workbench/src/judgment-rules/ui.ts`、`styles.ts`）在 760 px 以下只让当前一步显示名字并占满余宽，其余两步只留序号（名字视觉隐藏、仍被读屏读出），按钮至少 44 px；词条不变。在 375 px 与桌面宽度、中英日三语、深浅两色下核过不折行、不溢出。 |
| BL-config-files-unversioned | 随版本链删除关闭 | 2026-12-09 BL 复查：`tooling/versions.json`、`tooling/gates/version-exceptions.json` 已删（决定 70 ④）。 |
| BL-contract-optional-field-old-packages | 按零兼容关闭并删除 | 2026-12-09 BL 复查：「旧签名包遇合同加项要重打包」属旧包兼容问题：1.0 前零兼容，决定 70 ③④ 去签名与版本。 |
| BL-golden-attachment-replay | 随金样退役关闭 | 2026-12-09 BL 复查：决定 69／70 零开发金样（AGENTS 一），金样门禁已删。 |
| BL-golden-coverage-uncovered | 随金样退役关闭 | 2026-12-09 BL 复查：`tooling/gates/golden-coverage.json` 已删，金样机制退役（决定 69／70）。 |
| BL-settings-sandbox-execution | 随去签名关闭并删除 | 2026-12-09 BL 复查：`packages/plugin-sdk/src/sandbox-manifest.ts` 已删，插件统一在单一 ExtensionHost 执行（决定 70 ③）。 |
| BL-storage-removed-library | 随升级扫描退役关闭 | 2026-12-09 BL 复查：`scripts/gates/store-schemas.mjs`、`home-upgrade.ts`、`home-upgrade-stores.ts`、`tooling/gates/schemas` 已删（决定 70 ④ 零迁移）。 |
| BL-versioned-file-refusal-words | 随升级链删除关闭 | 2026-12-09 BL 复查：`catalogUpgradePending`／`readUpgradeStore` 已删，`computer-http.ts`／`browser-http.ts` 无版本拒绝（决定 70 ④）。 |
| BL-installed-cross-project-newer-version-approval | 随去版本关闭并删除 | 2026-12-09 BL 复查：决定 70 ③④ 去签名与版本，升级 = 新 UUID；所述报错文案全仓已无。 |
| BL-plugin-library-recursive-query | 按 S-59 新口径关闭并删除 | 2026-12-09 BL 复查：用户 2026-12-03 定：S-59 改为「插件单句语句不设时长与内存上限」（`docs/system/SECURITY-INVARIANTS.md`），项目库的 `recurses` 检查也已随 d9a37ed72f 删除，扩到其他库与新口径相悖。 |
| BL-933 | 随双实例废除关闭 | 2026-12-09 BL 复查：决定 66 定废除 `dual_instance`，109 落地；只剩拒绝该字段的用例。 |
| BL-941 | 随沙箱子进程退役关闭 | 2026-12-09 BL 复查：113 X-2a 退役沙箱子进程，`tests/security-invariants-sandbox-agent-bodies.test.ts` 改用内存 `PluginInstallService`，挂住的情形不存在。 |
| BL-board-navigation-e2e-flaky | 随用例删除关闭 | 2026-12-09 BL 复查：目标用例已在 d9a37ed72f（#2703，e2e 收为 62 个文件）删除。 |
| BL-fixture03-unregistered-opening | 已由 R-47 覆盖关闭 | 2026-12-09 BL 复查：所属 spec 已归档，造不出的拒绝路径的诊断行由 R-47 用例覆盖。 |
| BL-golden-assertions-weak | 随金样删除关闭 | 2026-12-09 BL 复查：金样 Home 已在 dea06dcdc0（#2356，决定 69）删除。 |
| BL-golden-memberships-empty | 随金样删除关闭 | 2026-12-09 BL 复查：金样 Home 已在 dea06dcdc0（#2356，决定 69）删除。 |
| BL-n14-resize-listeners | 随文件删除关闭 | 2026-12-09 BL 复查：`client-keep.ts` 已在 c0aa5f2bf2（#2600）删除，无 resize 监听残留。 |
| BL-runtime-mcp-actions-snapshot | 随快照与中央版本退役关闭 | 2026-12-09 BL 复查：快照与中央版本已在 f6a71f616c（113-2 G1）删除。 |
| BL-1030 | 随巨型例外表退役关闭 | 2026-12-09 BL 复查：`tooling/gates` 下已无巨型单元例外表，计数门禁于 f6a71f616c 退役；巨型拆分由 BL-post113-giant-unit-refactor-and-pr-advisory 承接。 |
| BL-1031 | 随去签名关闭并删除 | 2026-12-09 BL 复查：决定 70 去掉运行期签名、信任分级与发布者撤销，apps 中无发布者信任代码。 |
| BL-142 | 随用例删除关闭 | 2026-12-09 BL 复查：目标用例已在 d9a37ed72f（#2703）删除。 |
| BL-565 | 由决定 85 回答关闭 | 2026-12-09 BL 复查：决定 85（12-06）定三档测试：`full-suite` 从日常 PR 摘除，只在夜间 main、阶段关口与核心换包运行；CI 阻断护栏见 AGENTS 三。 |
| BL-b16-verification-evidence | 随回放与门禁变更关闭 | 2026-12-09 BL 复查：`studio:replay` 已随旧创作台删除（决定 70），首屏检查改为按需工具（决定 70 ⑮）。 |
| BL-persistent-format-first-upgrade | 按零迁移关闭并删除 | 2026-12-09 BL 复查：`initial-versions.mjs` 与版本门禁已在 f6a71f616c 删除；`format.jelly.workspace` 与 `GMAIL_LIVE_CURSOR_VERSION` 已无（决定 69，零迁移）。 |
| BL-ui-audit-browser-flaky | 随用例删除关闭 | 2026-12-09 BL 复查：目标用例已在 d9a37ed72f（#2703）删除。 |
| BL-workbench-current-tabs-flaky | 随用例删除关闭 | 2026-12-09 BL 复查：目标用例已在 d9a37ed72f（#2703）删除。 |
| BL-workbench-current-tabs-local | 随用例删除关闭 | 2026-12-09 BL 复查：目标用例已在 d9a37ed72f（#2703）删除。 |
| BL-567 | 随提示词英文单份关闭 | 2026-12-09 BL 复查：`renderer-gap-en.ts` 已删；给模型的提示词与工具说明固定英文单份（AGENTS 四，提示词治理）。 |
| BL-b16-action-description-ab | 随提示词英文单份关闭 | 2026-12-09 BL 复查：给模型的文字固定英文单份、`reply_language` 单点注入（AGENTS 四），A/B 问题已有答案。 |
| BL-first-screen-duplicate-requests | 随单 SSE 关闭 | 2026-12-09 BL 复查：`/api/home/events` 与 `/api/placement/related` 已不在 apps，事件改单复用 SSE（829aab052a）。 |
| BL-b32-acceptance-entry | 已完成并删除 | 2026-12-09 BL 复查：条目自述由 39-2 履行，a717e44284（#2105）已在 main。 |
| BL-search-query-abort | 已完成并删除 | 2026-12-09 BL 复查：实现与 QEA-11～13 用例已随 d9a37ed72f（#2703）合入：`tests/system-search-cancellation.test.ts`、`tests/system-search.test.ts`、`tests/search-references.test.ts`。 |
| BL-619 | 已完成并删除 | 2026-12-09 BL 复查：`project_rows`、`projectRowsStatements` 已删（107／109-3 #2371）；决定 66 定代码合入时同步销账。 |
| BL-620 | 已完成并删除 | 2026-12-09 BL 复查：Home 插件库已删，`inspectPluginProjectSchema`、`registerPluginProjectCleanup`、`plugin-project-cleanup.ts` 都已不存在。 |
| BL-621 | 已完成并删除 | 2026-12-09 BL 复查：`dual_instance` 只剩拒绝用例（`tests/plugin-runtime-scope.test.ts`）；到期提醒走 `horizontal/scheduler` 的 `services.due`（113-4）。 |
| BL-961 | 已完成并删除 | 2026-12-09 BL 复查：`packages/test-kit/src/boundaries.ts` 的 `PLUGIN_MODULE_IMPORT_ALLOWLIST` 已为空；Shelf 已移到 `modules/shelf`（44B）。 |
| BL-968 | 已完成并删除 | 2026-12-09 BL 复查：关注条目改为各主人自己的库（`molis_attention_entries`，`apps/local-host/src/attention-reader.ts`，113 第 20 项 d9a37ed72f），已无可空 owner 的平台表。 |
| BL-998 | 已完成并删除 | 2026-12-09 BL 复查：039eda471b（#2435，SUP-01）删除项目指引的长度上限（`apps/workbench/src/project-guidance-settings.ts`、`modules/projects/src/project-guidance*.ts`）。 |
| BL-mcp-action-pipelines-merge | 已完成并删除 | 2026-12-09 BL 复查：d9a37ed72f（#2703）删除 `external-mcp-actions.ts` 与 `connector-mcp-actions.ts`，两条管线已合为一。 |
| BL-plugin-action-signal-on-disable | 已完成并删除 | 2026-12-09 BL 复查：7f84fa6a07（#2619）：`packages/plugin-runtime/src/action-scope.ts` 的 `pluginCallSignal` 在停用或撤权时中止在途调用。 |
| BL-1007 | 已完成并删除 | 2026-12-09 BL 复查：`apps/local-host/src/plugin-terminal-panels.ts` 对不合法的终端会话号拒绝（`isTerminalSessionId`），MCP 路径经同一函数。 |
| BL-136 | 已完成并删除 | 2026-12-09 BL 复查：`packages/ui-host/src/request-client.ts` 支持 `init.readOnly` 标记读取（6089386e84 #2315）。 |
| BL-378 | 已完成并删除 | 2026-12-09 BL 复查：`apps/local-host/src/characters-host.ts` 为 `kind:"system"`，`io.molis.work.characters` 与 `molis-work-plugins/characters.js` 全仓已无。 |
| BL-392 | 已完成并删除 | 2026-12-09 BL 复查：`apps/workbench/src/terminal/pane.ts` 已删，安装器用 `RUNTIME_DISPLAY_NAMES`，终端目录无写死运行时名。 |
| BL-526 | 已完成并删除 | 2026-12-09 BL 复查：删项目时 `apps/local-host/src/partition-platform-services.ts` 以 `{partition_id}` 调 `forgetAndCollect`，释放证据持有与正文。 |
| BL-694 | 已完成并删除 | 2026-12-09 BL 复查：任意包可声明 `document_import`（`packages/plugin-sdk/src/integration-declarations.ts`），宿主已接线（`apps/local-host/src/integration-declarations.ts`）。 |
| BL-993 | 已完成并删除 | 2026-12-09 BL 复查：`packages/kernel/src/capability-registry.ts`（W1-f）实现同名动作不相遇与 `actions.provider_ambiguous`。 |
| BL-project-runtime-settings-baseline | 已完成并删除 | 2026-12-09 BL 复查：`apps/local-host/src/project-database-schema.ts` 已把 `PROJECT_RUNTIME_SETTINGS_SCHEMA_SQL` 纳入基线；升版链已废（决定 70 ④）。 |
| BL-record-gone-from-framed-plugins | 已完成并删除 | 2026-12-09 BL 复查：`apps/workbench/src/browser/plugin-frame/parent.ts` 框桥转发 `recordGone`，`plugin` 取框身份。 |
| BL-subject-context-sandbox | 已完成并删除 | 2026-12-09 BL 复查：`sandbox-manifest.ts` 已删（插件大一统），外装插件与内置同走 `apps/local-host/src/project-plugin-stages.ts` 的 `partitionStageEntries`。 |
| BL-todo-home-presentation | 已完成并删除 | 2026-12-09 BL 复查：Todo 经 `overview_projection` 上首页（`plugins/native/todo/src/overview.ts`，决定 66 校准）。 |
| BL-command-refresh-manifest-opt-in | 已完成并删除 | 2026-12-09 BL 复查：113 已落 `PluginRefreshPolicy`（`packages/contracts/src/platform/plugin-manifest.ts`）与 SDK `onRefresh`（`packages/plugin-sdk/src/ui/refresh.ts`）。 |
| BL-retained-key-tables-typed | 已完成并删除 | 2026-12-09 BL 复查：`apps/workbench/src/settings-plugins.ts` 已 `satisfies Record<…>` 并以 JSON 注入页面脚本。 |
| BL-extension-host-abort-signal | 已完成并删除 | 2026-12-09 BL 复查：`apps/local-host/src/extension-host/marshal.ts` 已有跨进程 AbortSignal 桥（d9a37ed72f）。 |
| BL-home-sandbox-library-removal | 已完成并删除 | 2026-12-09 BL 复查：`home-plugin-executor.ts`、`plugin-sandbox-home-library.ts`、`installed-home-upgrade-recovery.ts` 已删，contracts 无 `home_library`，S-91 已移除（113）。 |
| BL-installed-release-from-studio | 已完成并删除 | 2026-12-09 BL 复查：`installed-release-shape.ts` 已删，`AgentRelease`、`inDesignOrder`、`MODEL_STAND_IN_PREFIX`、`INSTALLED_MODEL_KEY` 在 local-host 已无（113）。 |
| BL-657 | 已完成并删除 | 2026-12-09 BL 复查：`craft-finish-pages.ts` 已删，`modules/shelf` 已建（决定 66／44B），销账条件满足。 |
| BL-942 | 已完成并删除 | 2026-12-09 BL 复查：`tests/home-package-project-reach.e2e.test.ts`、`tests/plugin-trust-home-upgrade.e2e.test.ts` 已删，tests 中已无写死绝对路径。 |
| BL-302 | 已完成并删除 | 2026-12-09 BL 复查：8cdd368a5f（#2047）：子运行共用父运行的执行器（`prologue-run.ts`），用例 `subagent-after-write` 在 `tests/coding-round-reviews.test.ts`。 |
| BL-390 | 已完成并删除 | 2026-12-09 BL 复查：8cdd368a5f（#2047）：`note` 按 `run_id` 找尝试，`attempts[attempt.index]` 已无。 |
| BL-probe-plugin-esbuild | 已完成并删除 | 2026-12-09 BL 复查：d9a37ed72f：`tests/probe-plugin.test.ts` 传入宿主的 `ESBUILD_BINARY_PATH`。 |
| BL-seatbelt-tests-unrun | 已完成并删除 | 2026-12-09 BL 复查：`.github/workflows/ci.yml` 的 `security-invariants-macos` 作业在 macos-latest 跑 `test:security:macos` 与 `--with-macos-cases`，并列入汇总门的 needs。 |
| BL-composer-frame-sources | 已完成并删除 | 2026-12-09 BL 复查：83b10e462c（#2016）：框自己声明 `sources`（`composer-parent.ts`），选了别的主人的材料时 composer 不发送。 |
| BL-118 | 已完成并删除 | 2026-12-09 BL 复查：`apps/workbench/src/i18n/*.ts` 已删，稳定键在 `resources/locales`，health 门禁第 8 项查缺键与重复主人；未用键进 CI 归 127-4c。 |
| BL-client-script-comment-bytes | 已完成并删除 | 2026-12-09 BL 复查：7acf6bea7a（#2211）：所有下发 JS 经 esbuild `legalComments:"none"`（`web-assets.ts`、`served-page-text.ts`）。 |
| BL-plugin-frame-stylesheet-cache | 已完成并删除 | 2026-12-09 BL 复查：1b5763e78e（102-1）：插件框改载 `molis-work-plugin-base.css`（<80 KB），不再载 1.1 MB 的 workbench.css。 |
| BL-137 | 已核实并删除 | 2026-11-30：要测的路径已不在。旧路径是 agent-host 的 `prologue-documents.ts`：`parsePrologueDocument` 把原件 stage 成 SDK 资源、`runtime.parseResource` 得到派生资源，finally 两份都 `revoke`。第 35 批 #2123（`38219496f4`，2026-11-19）删除该文件与运行时 `documents` 端口，助理文档改存平台附件。当前 main（`214ed215f5`，随包 `@prologue/sdk` 0.1.0-rc.4，上游 `8c80bab3`）全仓不再调用 `parseResource`；`@prologue/sdk` 只在 `horizontal/agent-host` 依赖，其中 `resources.stage` 仅用于角色指令文字（`stageTextResource`），不碰附件。现行文档入口都走宿主本地读取器、不建 SDK 资源：助理附件（`assistant-attachments.ts`）与插件材料客户端／沙箱 SDK 的 `attach`（`plugin-materials-service.ts`）→ `attachConversationFile` → `.docx` 走 `material-office-worker`，其余走 `extractHomeMaterial`；材料导入（`material-upload.ts`）、插件 `extract` 与成果原文（`artifact-original-text.ts`）也直接走 `extractHomeMaterial`。因此没有「两份资源释放耗时」可测，不做 8 MiB 实测；图片仍按引用每轮进 SDK（单份资源），不在本条。 |
| BL-plugin-id-length-limit | 已修复并删除 | 2026-12-09：插件只认 UUID（决定 70／第 113 批）后，长度上限之争换成「是不是插件 UUID」。Goals 进度来源的 `origin.plugin_id` 原用短名正则 `^[a-z][a-z0-9.-]{0,99}$`，数字开头的 UUID 被拒、报告丢了跳转；改用 contracts 的 `isPluginUuid`（`platform/plugin-identity`），Coding 写进度来源时也从短名 `coding` 改成自己的 UUID。安装控制（`plugins.install.*` 的 `plugin_id`、`bundled.plugin_id`）、目录授权请求与 `assistant.methods.read` 的 `plugin_id` 由字面量 200 改为 `PLUGIN_UUID_PATTERN`／`isPluginUuid`；授权确认与连接器槽位早已用它。助理侧把 `plugin_id` 截成 120 位的四处（`assistant-landing.ts`、`assistant-service.ts`、`assistant-send-materials.ts` 两处）改为原样保留，后面没有靠 120 位的存储列。情境落点与焦点的 120 上限此前已删。 |
| BL-vux36-assistant-repeat-node-growth | 已核实并删除 | 2026-11-30：在当前 main（`1e8d0cd0b4`）与旧记录所在的 `8d8aa76a` 上，用专用测试浏览器复跑原用例 `VUX-36`（历史文件 `tests/assistant-repeat-no-accumulation.e2e.test.ts`，已退役）（断言与阈值未改，只在探针副本里加降速与堆快照），都不再增长。当前 main：正常速度与 6 倍降速（开局即降 3 次、热身后降 1 次）都是节点 2919→2919、监听器 295→295、数组 ±0；每 3 轮记一次也不动，结束后再等 20 秒仍不变；每轮开始与结束的助理面板正文长度与摘要、当前事项、iframe 数都一样。`8d8aa76a`：6 倍 ×2、12 倍 ×2、6 倍加 4 核满载 ×2 都是 3413→3413、418→418，旧记录的 +64／+18 在本机复现不了，增长依赖当时机器的负载与环境，不是降速本身。堆快照前后对照（CDP `HeapProfiler.takeHeapSnapshot`，6 倍）：当前 main 的 Document 23→23、Window 15→15、监听器对象 1144→1144、脱离文档的元素 23→23 且是同一批（一次性，不随轮数增长）；`8d8aa76a` 加负载时是 29→29、20→20、1638→1638、5→5。新出现的对象都能从活页面经 `__ARRIVAL_ASSISTANT__` 的闭包与 `HTMLDocument` 走到，是原样重画替换，没有旧元素、监听器或旧 iframe 文档被留住，因此不改产品代码。不涉及 113 U/X 正在替换的外壳或插件框架。 |
| BL-feed-sync-shape-lengths | 已修复并删除 | 2026-12-09：Feed 同步形状不再带业务长度：消息标题与摘要（`plugins/native/feed/src/store/items/replication.ts`）、信号（`store/signals-replication.ts`）、来源（`store/sources-replication.ts`）与规则（`src/replication.ts`）的 `validate` 只核类型与必填，大小只剩平台的同步项上限（L5）。本机写入同样不再裁标题与摘要（`store/items/rows.ts` 的 `normalizeTitle`/`normalizeSummary` 原样存，回归在 `tests/feed-whole-units.test.ts`），与 #2866（A7，不设业务上限、不静默截断）一致。Feed 自己派生的预览（同步摘要、正文节选、交入摘要、错误摘要）仍按整字切短，是显示用的派生物、不是存储上限。 |
| BL-feed-source-readd-replica | 已修复并删除 | 2026-12-09：`plugins/native/feed/src/store/sources-replication.ts` 的 `restore` 与本机 `source-service.ts` 的 `revive` 对齐：一台设备删掉再加回的来源，在另一台上回来、暂停、删除时关掉的（定时、账号连接）仍关着，本机自己的设置保留；删历史的删除忘掉上次拉取，留历史的留着。此前收到墓碑时整行换成可移植形状，本机设置与上次拉取都丢了。回归：`tests/security-invariants-personal-sync.test.ts`（S-131 PCSYNC-14，两种历史决定）。接收端本机拉取位置（`listener_instances`）不随副本合并，留后续。 |
| BL-527 | 已核实并删除（不成立） | 2026-12-09：要扫的「写了文件但 `hold` 或提交失败」的孤儿正文在 FI-4 之后不会由 Feed 产生：先加后写（`services.evidence.hold` 返回后平台拉取才写正文，hold 失败则什么都不写）；写了而提交失败的，中断的拉取记录点名这些正文、留着供同一操作重放，删来源时经 `release` 一并放掉；证据账只删无人持有的正文（`packages/storage/src/adapters/evidence-ledger.ts`）。没有需要宽限期清扫的对象，也就不加周期任务。 |
| BL-1060 | 已完成并删除 | 2026-12-09：`specs/post-anticorruption-roadmap/reference/tracks.md` 的 C1 行补上 `packages/kernel/`、`packages/storage/`，依据是第 05 批主会话裁定第 3 条；归属与 `scripts/package-owners.mjs`（`packages/kernel` 在共享核心名单里）、`docs/system/PACKAGE-BOUNDARIES.md`（kernel 列「深」、适配层在 `packages/storage/src/adapters/`）一致。第 05 批裁定里「C1 行还没写」一句同步改成已补。 |
| BL-cross-batch-workspaces-docs | 已完成并删除 | 2026-12-09：`specs/sessions-rebuild/contract-design.md` 的状态句与第 7.3、8.1、9 节里的旧目录动作名改成现行 `projects.directories.*`（`packages/contracts/src/modules/projects.ts`：`get`、`add`、`remove`、`set_access`、`set_default`、`repair`、`map_source`、`unmap_source`、`set_instructions`）。原条目写的 `add_input`、`remove_input`、`set_output` 也已不是现名（批 113 D-10 两层模型取代），没有照抄。第 34 批已实现 `horizontal/sessions`，该稿不再是「还没实现」，状态句也按此写。仍用旧名的 `specs/shared-sources-and-surfaces/spec.md` 不在原条目范围，没改。 |
| BL-idle-draft-view-still-kept | 已完成并删除 | 2026-12-04：#2609（`claude/113-u-frame-flush`）把复核落在框内 flush（`apps/workbench/src/browser/plugin-frame/drafts.ts`）：本框经 `host.drafts` 最后写下并落地的值按键记着，回 `draft-flushed` 前逐键读回一次，与最后写下的不同（闲着的那处被另一视图盖掉）或 `compareAndSwap` 没换成，就按没存下报给顶层，切语言、切换账号与退出登录都会先问；最后一次写是删掉草稿的键不算本视图的。对所有用 `host.drafts` 的插件生效，SDK `/page-drafts` 不另开一条路。证明：[ASR-04 用例](../tests/security-invariants-plugin-drafts.e2e.test.ts)「a frame whose draft another view wrote over, or whose compareAndSwap lost, is not reported kept」。 |
| BL-connector-setup-focus | 已核实并删除 | 2026-11-30：旧失败的原因是测试时机，不是页面抢焦点。重载后保留的卡片链接已在 DOM 里，但助理面板还在 `hidden` 中，对隐藏元素调 `focus()` 不生效，`activeElement` 停在 body；首败后重试能过即因读取响应快慢不同。#1846 已在原连接设置回归（`tests/connector-setup.e2e.test.ts`，已退役）加 T01-CONNECTOR-FOCUS-01：扣住重开对话的真实读取响应，断言链接已在而面板仍隐藏；放行后等链接可见、不在 `[hidden]`/`[inert]` 内，再核对仍是同一设置请求、链接获得焦点、Enter 打开带密码框的原授权表单。工作台在面板打开时没有移动焦点的代码，不涉及产品改动。最新 main（e6f13e7a55）在隔离 Home 的测试浏览器连跑 5 次全过。 |
| BL-934 | 随旧创作台退场关闭并删除 | 2026-12-02，第 113 批 `113-5` K1（[#2464](https://github.com/molis-ai/molis-work/pull/2464)）删除旧 JSON-DSL 创作台、它挂载的 Skill 章节、`agent-prompts.ts` 与 `studio:replay` 回放，这条要走查、要回放的对象都不在了。新创作台（Coding Agent + Advanced Settings + Isolated Test Sandbox）的 Skill 与手册走查随 [114 创作台专项](../specs/post-anticorruption-roadmap/reference/batches/114.md) 做，真实模型冒烟改在 Isolated Test Sandbox 里跑。 |
| BL-side-browser-alert-overwritten | 已修复并删除 | 2026-12-02：侧栏浏览器的 `say`（`apps/workbench/src/side-panel-browser.ts`）让 `alert` 留到下一条 `alert` 或本人的下一次点按、按键（单按修饰键不算），期间的礼貌播报（页面加载完的「已打开《标题》」、助理操作摘要）直接丢、不排队，下一次渲染照常补上「已打开」。确定性用例在 `tests/workbench-browser-targets.e2e.test.ts`：拒绝说出之后页面才加载完，`role` 仍是 `alert`、文字仍是拒绝原因；本人点地址栏并打开下一页后「已打开」照常播出。 |
| BL-side-browser-stale-frame-after-resize | 已修复并删除 | 2026-12-02：侧栏浏览器视图变矮后画面停在旧尺寸（确认卡出现后画布 813 对视图 694），不是帧在 socket 里被丢，是 Chrome 没出新尺寸的帧。打开页面时 `refreshScreencast` 可能被并发调两次（页面启动与接上同时、两个窗口同一时刻接上），两次都发 `Page.startScreencast`，第二次被拒（「Screencast is already active」），失败处理把 `screencasting` 清空而 Chrome 仍在录；之后 resize 以为没在录、不发 stop 直接 start，又被拒，新尺寸的帧不来。`apps/local-host/src/browser/browser-page.ts` 把 screencast 的起停排成一条串行队列，每轮执行时现读页面与尺寸、自己收尾，失败不拖住后面的轮次。用例在 `tests/side-panel-browser.e2e.test.ts`：两个窗口同一时刻接上同一页，静止页上视图变矮、再改回，收到的帧都跟到新尺寸。 |
| BL-project-delete-unindexed-child-sessions | 已修复并删除 | 2026-12-04，第 113 批 A 线：删项目时 `purgeConversations`（`horizontal/agent-host/src/adapters/prologue-session-purge.ts`）把父索引 `child_openings` 里没有自己索引的子任务随父对话一起清，决定按会话编号先记进父索引的 `purge_previews`，全部对话用 `previewPurgeMany`／`purgeMany` 一批清（删项目不再逐条清）；交回存着的决定前核对 `sessionRef`，对不上报错、什么都不交。回归在 `tests/prologue-resource-return.test.ts` |
| BL-im-discussion-iui02-linux-flake | 已核实并删除 | 2026-11-30：11-13 合并队列 run 43420074833 的 `2 !== 1` 出在 #2020 之前，那时计数不分调用方；PPT/Pages 命令后搜索索引刷新与项目资料补读用所有者上下文（无 `query_only`）读同一对象，慢机上落进窗口。#2020 起只计讨论入口的只读查询（#2062 加深调用栈，#2105 换 PPT）；此后 11-14～11-30 合并队列 414 次（安全不变量作业 2,484 个，含首轮重试记录）IUI-02 零失败、零重试。[用例](../tests/security-invariants-im-discussion-surfaces.test.ts)现把这场竞态做成必现：窗口内先发 PPT 命令、等到索引的所有者读取，断言不计入讨论；本机变异（发送时证明两次）照旧 `2 !== 1` 并指向讨论入口两行；撤权与跨项目拒绝断言不变。 |
| BL-workbench-unused-deps | 已完成并删除 | 2026-11-28：`apps/workbench/package.json`（及 `scripts/workspace-packages.mjs`）移除零引用的 `marked` 与 `sanitize-html` 并同步 `pnpm-lock.yaml`；`plugins/native/pages` 自用的 `marked` 保留，构建与页面资源体积不变（[27](../specs/post-anticorruption-roadmap/reference/batches/27.md#收尾检查)）。 |
| BL-626 | 已完成并删除 | 2026-12-04，第 113 批 X-3：装进来的代码包可以声明 `local_tools`，与自带插件同一条（[总规范 §5.9](../specs/slimming-and-unified-permissions/spec.md) 第 69 条）。读包时的拒绝（`packages/plugin-runtime/src/install-identity.ts`）、宿主按来源不给的分支（`apps/local-host/src/plugin-declared-services.ts`、`plugin-local-tools-service.ts`）删掉；安装确认单上 `local-tools:read` 一行“查看你电脑上装了哪些工具”，同意即持有授权，调用时宿主照旧查授权与实例是否在跑。用例：`tests/plugin-runtime-scope.test.ts` RAC-742，S-79 改写 |
| BL-code-package-terminal | 已完成并删除 | 2026-12-04，第 113 批 X-3：装进来的代码包可以声明 `terminal:run` 用 `services.terminal`，与自带插件同一条。`apps/local-host/src/plugin-package.ts` 的 `refuseTerminalDeclaration` 与 `plugin-terminal-service.ts` 起服务前的沙箱拒绝删掉；安装确认单单列“会在你电脑上运行程序”一行（`apps/workbench/src/package-install-card.ts`，三语）；终端仍由宿主起（`shell: false`、环境净化，C-06 不变）。用例：`tests/security-invariants-plugin-install.test.ts` BL910-01、`tests/security-invariants-plugin-trust-http.test.ts` BL910-03、`tests/security-invariants-plugin-terminal-launch.test.ts` RAC-2557，S-103、S-60 改写 |
| BL-955 | 已完成并删除 | 2026-12-03：唯一余项 Shelf 的 `SHELF_ENGINES`（`modules/shelf/src/runtimes.ts`）随 113 批 Shelf 终端删除一并删去，外部工具名单只剩登记表 `packages/contracts/src/platform/external-tools.ts` 一处及其派生 |
| BL-094、BL-095 | 已完成并删除 | 2026-11-30 核回：第 27 批 #2010 已合入的 Feed 失败反馈在当前 main（`f6a71f616c`）上复跑 `tests/feed-feedback.e2e.test.ts` B27-FF01～03 通过（专用测试浏览器、本地替身来源）。BL-094：403 只出一次即时提示、失败标记，写明「来源网站拒绝了访问，已有消息都保留着」，原文与 ETag 保留，运行记录留诊断码；切换表单后旧错误为零、原输入保留；恢复后重试导入新内容。BL-095：从「添加来源」打开的目录订阅表单提交写「添加来源」，默认选中少数派，36氪仍在首位且可手选（用例补了手选断言）。本人实物验收仍在 [BL-batch27-acceptance](../specs/backlog/BL-batch27-acceptance.md) ⑦ |
| BL-976 | 已修复并删除 | 2026-11-30：沿真实入口复现——选区对象标题刚好 200 单元或带前缀后 emoji 跨过第 200 单元时，主工作台与窗格交给助理的操作卡被宿主整张拒收（「选中内容的标题需要 1–200 个字符」），退回「在手」路径后页面消息又用 `slice(0, 200)` 切出半个字符。现由 `context-actions.ts` 的 `selectionTitle` 统一生成「选中的内容 · 原标题」，超出时按整字截到 199 单元加「…」，对象引用保留原标题；`assistant-page-messages.ts` 的标题、正文截断改用 SDK `cutHead`。[整字回归](../tests/workbench-context-whole-characters.test.ts)以短标题对照，经真实 `AssistantService.offerFromPage` 与助理页面消息脚本读回卡片和在手材料，核对标题、正文与对象引用。200 沿用助理现有材料标题上限，不是新的公共合同。 |
| BL-plugin-files-model-preference-upgrade | 随插件自选模型退场关闭并删除 | 2026-12-03，第 113 批 X-2a：外装插件改为代码包、在 ExtensionHost 里拿和内置插件同一份 `context.services`，插件自己的模型选择（`plugin-files/<install_id>/.model-settings/preference.json`、`apps/local-host/src/model-configuration.ts`、`PluginModelClient.configuration`、`effects.modelSettings`）整条删除，这个文件不再存在，升级过程也就没有要枚举的东西 |
| BL-mcp-pool-orphan-process-groups | 已完成并删除 | 2026-12-04，第 113 批 N 线：本机 MCP 程序在跑时把进程组记进 Home 的 `connectors/mcp-process-groups/` 下、每个宿主自己一份的账本（按宿主进程号与启动时间命名，`apps/local-host/src/connector-mcp-process-groups.ts`），正常关完划掉；拿到 Home 锁之后（`acquireUpgradedHomeOwner`）才取走宿主已不在跑的账本，领头进程的启动时间、进程组号与命令行都对得上才整组结束，复用了号的别的进程不动，同一 Home 上没拿到锁的另一个实例不结束任何进程（C-09，[本机 MCP 回归](../tests/security-invariants-local-mcp.test.ts)） |
| BL-local-mcp-declared-home-variables | 已完成并删除 | 2026-12-04，第 113 批 N 线：主目录与配置目录变量（`HOME`、`USERPROFILE`、`HOMEDRIVE`、`HOMEPATH`、`APPDATA`、`LOCALAPPDATA`、`XDG_CONFIG_HOME` 等六个 `XDG_*`）归进 C-06 的 `redirect` 组（`packages/contracts/src/platform/local-process.ts`）：任何调用方给的一律按名拒，继承来的是本人的设置照留；本机 MCP 声明的 `platformEnvironment` 只剩 `PATH`、`SHELL`。同批 `hostChildEnvironment` 不再把宿主自己读的 `MINIMAX_API_KEY`、`TYPESAFE_API_KEY` 交给它启动的程序（C-06 S-36，[本机 MCP 回归](../tests/security-invariants-local-mcp.test.ts)） |
| BL-mcp-event-stream-request-timeout | 已完成并删除 | 2026-12-04，第 113 批 N 线：远端 MCP 的 GET 事件流算连接自己的请求，`guardConnectorMcpFetch`（`apps/local-host/src/connector-mcp.ts`）对它只核连接仍有效与池里这条没退役（`McpOperationControl.retired`），不核当前操作、不带操作的信号与写前核对，空闲时或跨进下一次操作的重连不再被拒；本机路径的 30 秒只限到回应头为止（与公网一路相同），流本身不设总时长，每条消息（事件流的一个事件，或别的回答的整个正文）限 `MCP_MESSAGE_MAX_BYTES`（16 MiB，两路都套）；工具清单缓存另加最长 5 分钟（`MCP_LISTING_MAX_AGE_MS`，事件流没有心跳、半开连接分不出，过了就重列）（[MCP 回归](../tests/connector-mcp.test.ts)） |
| BL-971 | 已核实并删除 | 2026-11-30：旧记录的两处 `slice(0, 120)` 早已不在，`apps/local-host/src/assistant/assistant-followups.ts` 的 `tellReminder()` 只用一次 `cutHead(…, 120)` 生成标题，通知正文与打开目标共用它，无需改代码。[提醒回归](../tests/assistant-reminders.test.ts)沿真实通知存取路径传入「118／119 个 ASCII + 😀」，读回已存通知逐项核对正文、打开目标标题与原对象 ID：前者保留完整 emoji，后者在 emoji 前截断。只核字符完整性，120 不是新的平台限额，业务限额另按第 113 批决定。 |
| BL-033 | 已完成并删除 | 2026-11-30：隔离 Home、专用测试浏览器、1440×640，只按 Tab／Shift+Tab／Enter（真实按键，不用脚本 focus）。同一对话里一张建议卡（Todo 建议）在前、一张确认卡（Todo 写入）在后。Tab 依次落在建议卡「运行、忽略」与确认卡「准确参数与能力、允许执行、拒绝、工作权限」，再到信息栏、下一步行与输入框；Shift+Tab 逐站反向，卡外各站也一致，每站都在可见区并有焦点环。**查出并修了一处**：在建议卡上按 Enter 运行后焦点留在这张卡上，但随后重读把结果行加在下面、对话又钉回底部，卡头被推出对话可见区（窗口矮或 Linux 字体时复现，CI 全量 39 号分片首先报出）。改为焦点留在对话里时先放开跟随（`molisFollow.release()`）再把它显示在原处（`apps/workbench/src/scripts/client/assistant-conversation.ts`）。复验：运行后卡片整张在可见区，确认卡仍等待、两个方向都能走到；在「允许执行」上按 Enter 只批准那次写入，确认卡离开、焦点回到输入框，已运行的建议卡不变，Shift+Tab 仍能走回；两次 Enter 各只多一条待办。VoiceOver 与中文输入法真机实测不在本条，各按原记录保留（历史走查回归 `tests/assistant-page-cards.e2e.test.ts`，已退役；原记录见 [system-assistant §14](../specs/archive/system-assistant/implementation.md)）。 |
| BL-128 | 随决定 70 关闭并删除 | 2026-11-28，[决定 70](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70)（`D-58` ③，覆写决定 16／68）：取消动作注册期跨动作引用语义硬拒，前移为 `plugin validate` 构建期非阻断告警；详见[总规范](../specs/slimming-and-unified-permissions/spec.md)与 [113-1](../specs/post-anticorruption-roadmap/reference/batches/113.md#batch-113-item-1)／[113-5](../specs/post-anticorruption-roadmap/reference/batches/113.md#batch-113-item-5)。 |
| BL-r7-counting-gates | 随决定 70 关闭并删除 | 2026-11-28，[决定 70](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70)（`D-59`）：废止对抗式审查 R7 三组「只许减少」机械计数门禁（裸 `new Error` 计数、死键/行数、旧注释号），质量规范前移至开发指引与测试准入「三不写」；详见[总规范](../specs/slimming-and-unified-permissions/spec.md)与 [113-1](../specs/post-anticorruption-roadmap/reference/batches/113.md#batch-113-item-1)／[113-2](../specs/post-anticorruption-roadmap/reference/batches/113.md#batch-113-item-2)。 |
| BL-golden-replay-gate-trust | 随决定 69／70 退役并删除 | 2026-11-28，[决定 69](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-69)已全面退役开发期金样 Home 与 `golden-replay` CI 作业，[决定 70](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70)同步关停清理该过时门禁待办（[113-1](../specs/post-anticorruption-roadmap/reference/batches/113.md#batch-113-item-1)；其余 10 条升级连续性关联待办与 `S-upgrade-*` 文档随休眠升级引擎在 [113-2](../specs/post-anticorruption-roadmap/reference/batches/113.md#batch-113-item-2)／[113-8](../specs/post-anticorruption-roadmap/reference/batches/113.md#batch-113-item-8) 一并退役登记）。 |
| BL-connection-card-image-key-check | 随决定 70 关闭并删除 | 2026-11-28，[决定 70](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70)（`D-30`）：废止保存图像／模型 API Key 前强制先发网络请求验真，允许离线直接保存并提供可选「测试连接」按钮；详见[总规范](../specs/slimming-and-unified-permissions/spec.md)与 [113-6](../specs/post-anticorruption-roadmap/reference/batches/113.md#batch-113-item-6)。 |
| BL-b16-hardcoded-appearance-check | 随决定 70 关闭并删除 | 2026-11-28，[决定 70](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70)（`D-33` 与防线左移）：不再新建运行期／全仓硬编码外观硬拦门禁，色彩/字体/令牌工艺标准前移至 `skills/molis-design-ui/` 开发指引与轻量静态检查，绝不阻断用户运行期自定义外观（[113-1](../specs/post-anticorruption-roadmap/reference/batches/113.md#batch-113-item-1)）。 |
| BL-workbench-diagnostic-spacing | 已修复并删除 | 第 20 批英暗窄屏发现的 `change.Diagnostic ID`：根因在共用请求助手 `createUiFailureView` 的 `place()` 把正文与诊断按钮直接相接，块级错误行里两者无间隔，读屏也连读；改为有按钮时正文后留一个词间空格（弹出提示是弹性布局，空格折叠、外观不变），无按钮不留（[请求助手回归](../tests/ui-request-client.test.ts) · 历史诊断编号实页回归 `tests/request-failure-call-id.e2e.test.ts`，已退役）。 |
| BL-b05-gate-residues | 已完成并删除 | 第 05 批遗留的两条历史金样条目已随 #2203（`7edbbeaff8`）与 #2356（`dea06dcdc0`，决定 69 Clean v1）全部移除，全仓零命中；其余门禁残留由 `UPG1-i-verify-03` 钉住不回流（[版本门禁回归](../tests/verify-release-versions.test.ts)）。 |
| BL-unused-integration-packages | 已完成并删除 | `plugins/official-integrations/web-query/` 整包已移除，`plugins/official-integrations/youtube/` 已在第 44B 批收编进 `rss` 连接器驱动（[审查报告](../specs/archive/quality-experience-audit/report.md) · [合同变更](../docs/system/CONTRACT-CHANGES.md) · [包产物回归](../tests/npm-package.test.ts)）。 |
| BL-home-events-endpoint-unused | 已完成并删除 | `apps/local-host/src/home-dock-http.ts` 与 `web-request.ts` 中无调用方的 `/api/home/events` 及 `/api/home/events/open` HTTP 转发与只读放行已移除，正式动作 `home.events.read/open@1` 及 MCP 回归保留（[审查规格](../specs/archive/quality-experience-audit/spec.md) · [动作回归](../tests/home-event-actions.test.ts) · 历史路由回归 `tests/home-events.e2e.test.ts`，已退役）。 |
| BL-delegated-overview-read、BL-overview-revoke-model-context | 已修复 | [B2R-01／02](../specs/archive/b108-review-remediation/spec.md)覆盖插件转托、逐字段撤权及后续模型输入。 |
| BL-due-delivery-after-listener | 已修复 | [B2R-03](../specs/archive/b108-review-remediation/spec.md)覆盖助理写入失败、中断和重投。 |
| BL-side-enable-browser-test | 已补浏览器回归 | 历史 Issues 侧窗用例 `tests/issue-global-navigation.e2e.test.ts`（已退役）覆盖确认前、失败重试和启用后的录入。 |
| BL-task-report-plugin-added-later | 已修复 | 历史项目主对话实操 `tests/assistant-task-reports.e2e.test.ts`（已退役）覆盖先建对话再启用 Images 和相反次序。任务结束时按当前授权读表，两项结果合并一次汇报，项目间独立。 |
| BL-g4-dormant-data-sample | 工程已验证，体验合并验收 | [20 项目实测](../tests/call-budget.test.ts)覆盖真实待办与全脏刷新，更新中界面进入[本人验收第八项](../specs/backlog/BL-b108-acceptance.md)。 |
| BL-b44c-sandbox-integration-marks | 已实现并删除 | 2026-12-12，第 129 批 2.2：服务图标写在 `connection_services[].mark`，随应用带的和安装的插件同一种读法（`packages/plugin-sdk/src/ui/svg-sanitize.ts` 清洗，`tests/declared-connection-services.test.ts`）。 |
| BL-b44c-psd01-remainder | 已按批准口径验证 | 从完整插件集合逐一拔除、冷启、投递新提醒并还原备份，分别验证移除 Git 图标及执行器不可用。两份旧 Attention 声明分别拒绝、随后实际同步。109-2 验证后续 Git 迁移。[44C 收尾](../specs/post-anticorruption-roadmap/reference/batches/44c.md#batch-44c-remediation) |
| BL-b44c-g1-exception-kinds | 具名决定已落实 | 一骏于 2026-11-26 批准五处上游工具名和一处历史记忆键。后者已随决定 69 删除并退出名单。跨设备演示按能力发现操作，移除五行共八处命中。[具名决定](../specs/archive/plugin-specials-demotion/spec.md#2026-11-26-整改决定) · [演示实现](../modules/local-collab/tooling/continuity-demo.mts) |
| BL-b44-psd03-sample-plugin | 单包九项完成 | 一个固定签名的应用包安装一次，项目实例提供工作能力，Home 实例提供个人来源。真实收件、检索、场景采用与审查批准均有读回。[签包回归](../tests/plugin-sample-equal-standing.test.ts) · [助理交互](../tests/fixtures/signed-tool-review.ts) · [整改合同](../specs/post-anticorruption-roadmap/reference/batches/44c.md#batch-44c-remediation) |
| BL-965 | 已完成并删除 | 2026-11-30：要处理的 `scripts/contextual-slice/dock-compare.mts`、`read-audit.mts` 已随 [#2163](https://github.com/molis-ai/molis-work/pull/2163)（`2526d48b52`）连同整个 `scripts/contextual-slice/` 退役删除；main（`ec7066d43e`）无同名或换名脚本，`scripts`、`tooling`、`server` 里也没有再从 `apps/local-host/dist` 取 `localWebActionContext` 拼本人上下文的脚本，无有效调用方。`scripts/gates/action-contract-host.mjs` 读 `local-owner-permissions.js` 属门禁脚本，不在本条范围。 |
| BL-080 | 已完成并删除 | 2026-11-30：plugin-builder 例外随 [#2239](https://github.com/molis-ai/molis-work/pull/2239)（`1ab4eb5b6b`，创作台归平台，改由 `apps/local-host/src/host-surface-list.ts` 与 `apps/workbench/src/host-surfaces.ts` 的平台入口挂载）移出，旧 Alchemist 随 [#2279](https://github.com/molis-ai/molis-work/pull/2279)（`ae9f8948c7`）删除并清空 `tests/builtin-plugin-assembly-gate.test.ts` 的 `APPROVED_BUILD_TIME_EXCEPTIONS`（现为空 `Map`）。main（`ec7066d43e`）的 `builtin-plugins.ts`、`plugin-registry.generated.ts`、宿主装配与各 `package.json` 不再出现两者，也没有 `*-native-plugin-http.ts`。 |
| BL-1004 | 随旧 Alchemist 删除而失效并删除 | 2026-11-30：两件事都只存在于旧 Alchemist，已随 [#2279](https://github.com/molis-ai/molis-work/pull/2279)（`ae9f8948c7`，决定 66）连同插件一起删除。超长材料提示：`alchemist.prompt_too_long` 由 `apps/local-host/src/alchemist-prologue.ts` 拒绝、`plugins/native/alchemist/src/studio/server/jobs/lens-job-handler.ts` 保留原因、`plugins/native/alchemist/src/client-views.ts` 显示「材料太长」（[`a1117b3bad`](https://github.com/molis-ai/molis-work/commit/a1117b3bad)，T-351），对应 `tests/alchemist-actions.test.ts`、`tests/alchemist-host.test.ts`。终态刷新后的继续入口：`plugins/native/alchemist/src/client.ts` 与 `tests/alchemist-terminal-refresh.e2e.test.ts`、`tests/alchemist-workbench.e2e.test.ts`（[`f640b5b0f1`](https://github.com/molis-ai/molis-work/commit/f640b5b0f1)，T-366）。main（`214ed215f5`）上以上文件、`plugins/native/alchemist/`、`/api/alchemist` 与 `prompt_too_long` 码均不存在，生产装配与登记不再出现 Alchemist；剩余命中只是删除后的说明注释、否定断言与录制夹具。没有替代实现可核，研究类能力的重做归 [BL-377](../specs/backlog/BL-377.md)。历史出处 [第 02 批旧来源](../specs/post-anticorruption-roadmap/reference/batch-02-legacy-sources.md) 保留。 |
| BL-b44-home-dock-default-rule | 已完成并删除 | 2026-11-27：在 `PluginRegistration` 新增 `home_dock_default` 声明，Inbox 在 `plugins/native/inbox/src/registration.ts` 声明该字段，`apps/local-host/src/home-actions.ts` 改为读取插件登记而不再硬编码 `io.molis.work.inbox`（`PLAT-18`） |
| BL-test-browser-stray-download、BL-images-result-download-crdownload-flaky | 已修复并删除 | 2026-11-30：两条是同一原因。CI 首败诊断（11-07～11-14 共 7 次，Chrome 156/157）里页面那笔图片下载每次都完成且 68 字节 PNG 正确，多出的 `downloads.html(.crdownload)` 都以 `Cr24` 开头、页面下载事件里没有；本机复现为 Chrome 优化指南经下载服务从 `optimizationguide-pa.googleapis.com/downloads` 拉模型包（CRX3），原有启动参数挡不住，同因还让 `work-placement-journeys` 读到过它。测试浏览器标准参数加 `--disable-features=OptimizationHints` 后不再发出这些请求；图片用例「一次点击一次下载、文件名与字节」断言不变（启动器原 `packages/test-kit/src/browser/launch.ts`，现并入 `packages/test-kit/src/browser/page.ts` · 历史用例 `tests/images-result-whole-characters.e2e.test.ts`，已退役）。 |
| BL-b44-onboarding-mail-source | 已完成并删除 | 2026-11-27：上下文引导邮件来源改为由 `BuiltinIntegrationDriver.contextOnboarding` 声明并在 `apps/local-host/src/builtin-drivers.ts` 与 `context-onboarding-{sources,store,delta,service}.ts` 按通用来源契约接入，平台主代码不再点名 `gmail`（`PLAT-21`） |
| BL-sdk-home-aggregate-query-export | 已完成并删除 | 2026-11-26：第 108 批（V17）删除首页聚合与 `home_aggregate` 标记，SDK 不再导出 `isHomeAggregateQuery`；接替它的 `isProjectReadQuery` 是项目面板与事项线（`horizontal/mainline`）共用的只读项目查询判定，随 SDK 根入口导出（[108](../specs/post-anticorruption-roadmap/reference/batches/108.md)） |
| BL-inbox-update-blocks-host | 已完成并删除 | 2026-11-26，#2351（Full suite run `45955228649` 全绿）：`packages/kernel` 增加单调递增 `directoryGeneration()`、单场景 O(1) `sceneViewOne` / `sceneBindingFunction` / `sceneBindingMatches`、冻结 Schema / `allowed_actions` 的 `WeakMap` 复用及非 `subject-offers` 的 `stageMetadataUsage` 窄查询；`apps/local-host` 在 `HostAvailability.check` 引入绑定 `(directoryGeneration, currentReadCheckGeneration)` 的 `VerifiedCheckPlan`（命中时仍逐项实时校验可用性与场景绑定，代际或可用性变化立即回退完整 `resolve`），收窄 `local-host-scenes`（`check` / `runScene`）与 `PluginSceneService.registeredByThis` 单场景点查并预编译 `SqlitePluginRuntimeRepository` / `catalogDataStamp` 语句。20 条固定规则 × 5 样本实测：`evaluate` p50 空闲 `1,686→528 ms`（含读页 `2,067→728 ms`）、`CPU_THROTTLE=3` `2,689→684 ms`（含读页 `3,214→842 ms`），最大事件循环延迟 `381～1,130→127～220 ms`，单样本 `discoverScenes` `305→23`、`usages` `205→3`、`discoverOne` `837→251`、纯单次 POST `discover=0`；中途同步撤权/停用立即拒绝且零落库回归见 `tests/inbox-action-scenes.test.ts` |
| BL-jelly-command-readers | 已完成并删除 | 2026-11-26：它留着 Jelly 表驱动处理器的读值函数与 `store` 那层的 `as`，因为全部命令共用一个 `JellyCommand`（值是 `unknown`）。第 112-2 批删掉了 `JellyCommand` 与共用处理器，18 个动作各自由 schema 推导输入（[112](../specs/post-anticorruption-roadmap/reference/batches/112.md#batch-112-closeout)，[#2338](https://github.com/molis-ai/molis-work/pull/2338)） |
| BL-b36-review-followups | 已完成并删除 | 2026-11-26。主线按事项保存修订号，新事项从 1 起算。改名、转换及来源版本变化会更新读取修订号。空名字统一报错，重复完成保留排列版本，两处共用下一步合同。两处提供方身份已由 [44C #2333](https://github.com/molis-ai/molis-work/pull/2333) 统一。[事项合同](../specs/work-mainline/contract-design.md) |
| BL-work-line-event-card-line-read | 已完成并删除 | 2026-11-26。事件卡按本人权限、对象种类及时间窗口核对是否在线，每次核对只发现一次目录，只问声明了该对象种类的登记方，任务总表读取次数为 0。[事件卡合同](../specs/work-line/spec.md#44-点一个事件) |
| BL-122 | 不再适用并删除 | 2026-11-26：它要把 `jelly-whisper` 的 SwiftPM 包构建改成挡合并；第 112-1 批连根删除了 `jelly-whisper`（WhisperKit、626 MB 语音模型下载链）和 CI 里那一步 `continue-on-error`，Swift 检查只剩挡合并的类型检查（[112](../specs/post-anticorruption-roadmap/reference/batches/112.md#batch-112-item-1)） |
| BL-398 | 不再适用并删除 | 2026-11-26：关对话框停不下本机语音模型的下载与转写；第 112-1 批删除了本机转写与模型下载，音视频导入只保存原件，这条下载不再存在（[112](../specs/post-anticorruption-roadmap/reference/batches/112.md#batch-112-item-1)） |
| BL-639 | 不再适用并删除 | 2026-11-25：它问的是 `databases.home` 按项目拆的分区库升级后怎么办；第 107 批删掉了那个复用器，分区库改为每个分区一份 `databases.partition`，版本按库声明的一份现行结构开（[107](../specs/post-anticorruption-roadmap/reference/batches/107.md)） |
| BL-1055 | 已完成并删除 | SDK 与设计系统共用折叠组件，Images、Goals 已接入，Files 旧面板随 #2009 退役。[SCF-01](../specs/archive/shared-ui-folds/spec.md#验收标准) |
| BL-1061 | 已完成并删除 | 连接行、原处连接卡和设计系统的自然高度折叠共用选择器函数。[SCF-02](../specs/archive/shared-ui-folds/spec.md#验收标准) |
| BL-schedule-reads-actions-render-alert | 已完成并删除 | 日程读取失败使用共享提示的动作槽，点击重试会再次读取。[SCF-03](../specs/archive/shared-ui-folds/spec.md#验收标准) |
| BL-coding-write-check-batch-read | 已完成并删除 | Coding 时间线按轮读取写后检查，逐写入匹配回执，并保留成功缓存与 30 秒重试。[请求与回放次数](../specs/archive/coding-checks-and-run-endings/spec.md#bl-coding-write-check-batch-read) |
| BL-run-terminal-cleanup | 已完成并删除 | 五种终态覆盖资源释放、页面、等待中调用、观测及重启后的工作步骤；补齐记忆历史分页验证。[终态对照与验收](../specs/archive/coding-checks-and-run-endings/spec.md#bl-run-terminal-cleanup) |
| BL-921 | 已完成并删除 | 记录槽在存储层拒绝普通换绑，明确换用核对原账号。[实现与回归](../specs/archive/record-bindings-and-mcp-relogin/spec.md) |
| BL-1050 | 已完成并删除 | 连接页经项目 MCP 目录汇总 Coding 配置的用途，自动换用另属 BL-1045。[实现与回归](../specs/archive/record-bindings-and-mcp-relogin/spec.md) |
| BL-1051 | 已完成并删除 | 自定义 MCP 重登预填认证方式，令牌和客户端密钥框留空。[实现与回归](../specs/archive/record-bindings-and-mcp-relogin/spec.md) |
| BL-1000 | 已完成并删除 | 2026-11-23：修复模型和 HTTP 替身的逐块 UTF-8 转换，真实 HTTP 分别切开中文和 emoji，逐字核对收到的正文。[验收记录](../specs/archive/test-fixture-utf8-linux-head/spec.md#bl-1000) |
| BL-linux-repro-source-head | 已完成并删除 | 2026-11-23：Linux 回归取源、检出失败即停，在构建和测试前核对并记录实际提交。[验收记录](../specs/archive/test-fixture-utf8-linux-head/spec.md#验收记录) |
| BL-989 | 已修复并删除 | 2026-11-24。项目设置读取与永久删除交错时，目录库确认项目已不存在后，设置请求返回 404（`catalog.project_not_found`）。目录库仍有项目时保留数据库打开失败的诊断。回归核对目录库记录、项目文件和同一删除请求的回执。 [#2283](https://github.com/molis-ai/molis-work/pull/2283) |
| BL-secret-entry-storage-code | 已修复并删除 | 2026-11-24。本机凭据条目格式错误和解密失败分别返回 `storage.secret_entry_invalid` 和 `storage.secret_entry_decryption_failed`。MCP 调用保留对应的错误码和恢复提示。凭据快照沿用其完整性错误码。 [#2283](https://github.com/molis-ai/molis-work/pull/2283) |
| BL-1040 | 已完成并删除 | 第 27 批 [#2010](https://github.com/molis-ai/molis-work/pull/2010) 已在没有远端时隐藏「建 PR…」，三种 Git 状态提示均为普通文字。2026-11-23 在隔离 Home 复验并补上无远端时中英文无障碍树都没有 PR 入口、已有暂存文件仍可本地提交的断言（`tests/git-source-controls.e2e.test.ts`）。 |
| BL-1037 | 已完成并删除 | 2026-11-23 在主干 `8192cc7b10` 的 Goals 调用链打开空项目的 Goals 与画布，没有新增 `goals.stage.read` 输入不合法的「未执行」记录。`tests/goals-momentum.e2e.test.ts` 直接读取隔离 Home 的调用记录并断言这一点。 |
| BL-coding-change-reader-narrow-toolbar | 已完成并删除 | 2026-11-23 Coding 固定变更阅读器的工具条随可用宽度换行，选中的长路径在行内省略，底色收在清单框内。`tests/code-diff-reader.e2e.test.ts` 在中英文、明暗色下检查横向边界，并在 390 px 验证「设为变更输出」可用 Tab 到达且点击会发出请求。 |
| BL-1032 | 已完成并删除 | 2026-11-24。设备接续演示的固定文档从运行中的 Pages 声明取成果格式、来源对象类型、版本和签名。启动器回归读到第 2 版文档并完成交接、同请求重试与重启回读。隔离 Home 另从 Inbox 选材料并提交一次，直接打开可编辑的 Pages 草稿，原事项保留待确认。 |
| BL-1047 | 已完成并删除 | 2026-11-24。组件板、问卷导出的填写页和宿主侧栏错误页共用内联图标声明。`tests/page-reads-quiet.e2e.test.ts` 在独立 Chrome 核对三个响应分别为 200、200、404，`/favicon.ico` 请求数均为 0。 |
| BL-1068 | 已完成并删除 | 2026-11-24。原插件同步手册 `skills/molis-plugin-dev/sync.md`（已移除；现行同步与外部会话文档见[空间同步协调](../modules/sync-replication/README.md)与[外部会话服务](horizontal/sessions.md)）说明旧 Work 会话和交接同步已移除，并写明外部 AI 会话的本机索引、读取许可和原文按需读取边界。以 Host 同步目录和外部会话服务的实际接线为准。 |
| BL-golden-generation-nondeterministic | 已完成并删除 | 2026-11-23。生成时暂停 Prologue 队列未来任务的唤醒，保留待执行记录。常速和模拟慢机两条字节比较通过，签名金样 `0.1.1-dev.8` 重生成一致。 [#2273](https://github.com/molis-ai/molis-work/pull/2273) · [验证结果](../specs/archive/golden-determinism-computer/spec.md#验证结果) |
| BL-golden-computer-settings | 已完成并删除 | 2026-11-23。`0.1.1-dev.8` 经助手设置保存 `computer/settings.json`，macOS 设置入口读回。模拟 Linux 结果明确为 `not-run`。三份金样回放及覆盖门禁通过。 [#2273](https://github.com/molis-ai/molis-work/pull/2273) · [验证结果](../specs/archive/golden-determinism-computer/spec.md#验证结果) |
| BL-feed-precise-wakeup | 已完成并删除 | 2026-11-23，[#2257](https://github.com/molis-ai/molis-work/pull/2257)（`404b0842f7`）：Feed 运行时唤醒改按所有启用自动拉取来源的最早下次到期时刻精确登记，无自动拉取来源时清除唤醒作业，覆盖启动/恢复、来源增删改/启停/暂停恢复、拉取完成/失败/退避与错过决定重算，并清理历史 30 秒周期唤醒作业，恢复 Feed 项目空闲休眠；见 [103.md](../specs/post-anticorruption-roadmap/reference/batches/103.md) |
| BL-resting-readings-persistence | 已完成并删除 | 2026-11-23，[#2254](https://github.com/molis-ai/molis-work/pull/2254)（`1aa131f035`）：新增 `RestingReadingsStore` 为休眠项目的首页聚合读数（后台任务、运行概览）持久化轻量只读摘要投影并校验存储空间/项目身份/授权指纹（`packages/plugin-runtime` 只读 `readPluginConsents`），宿主重启后首页直接读取而不再后台逐个拉起休眠项目运行时，不升库版本并同步修订 `docs/system/security-invariants/S-49.md`；见 [103.md](../specs/post-anticorruption-roadmap/reference/batches/103.md) |
| BL-project-sqlite-opens-and-ro-pool | 已完成并删除 | 2026-11-23，[#2253](https://github.com/molis-ai/molis-work/pull/2253)（`55113d7952`）：将 `packages/storage/src/sqlite-baseline.ts` 的 `heldHomeSqlite` 演进为按 Home 空间归属的 RO/RW 分槽连接池（覆盖离线恢复/回滚与独立目录关闭释放），按目录与插件成员版本复用项目只读快照并将 `HomeLine` 纯只读查询与 `ProjectLine` 并发口径对齐，同步按实测严格向下收紧 `tooling/gates/call-budget.json`（总 `projectPluginReads` 113→6、总 `sqliteOpens` 118→4）；见 [103.md](../specs/post-anticorruption-roadmap/reference/batches/103.md) |
| BL-discover-one-mcp-and-assistant | 已完成并删除 | 2026-11-23，[#2255](https://github.com/molis-ai/molis-work/pull/2255)（`86318acd55`）：为 `AgentActionClient`、常驻动作网关（`/api/internal/action-service`）与 `ActionService` 贯通原生 `discoverOne` 点查，去掉 `mcp-server.ts` 每次调用前的 `ensureCatalog()`（保留重名冲突检查），清理 `horizontal/agent-host`、`plugin-sdk/src/action-cards.ts` 与 `packages/kernel` 剩余按精确引用 `discover().find(...)` 热路径，并在 `@molis-ai/molis-work-contracts/platform/actions` 统一收口 `findExactActionView`（同步结清 `BL-mr21-review-followups` 第 ② 项）；见 [103.md](../specs/post-anticorruption-roadmap/reference/batches/103.md) |
| BL-sync-conflict-keep-one-press | 已完成并删除 | 2026-11-23：手动采用远端版本时，一次确认逐批传完待保留的本机附件，比较窗口显示进度。35 个附件、断网与重开协调器的定向回归，以及创作台单次确认均在隔离 Home 通过。见[规格与验证](../specs/archive/sync-conflict-keep-one-press/spec.md)。 |
| BL-memory-shared-scene-session-binding | 已完成并删除 | 2026-11-22（排入[第 63A 批](../specs/post-anticorruption-roadmap/reference/batches/63a.md) 前置并当场收口）：按用户拍板方案 A，非助理插件会话目标 `MemorySessionTarget` 及 `memorySessionTargetSchema` 必带精确 `plugin_id` 与 `provider_id`（助理会话禁止携带），阶段一原位收严 `format.memory.session-clear-plan = 1`（不升版本、无旧格式兜底）；受保护插件会话 HTTP 入口改为 `/projects/:project_id/api/memory/sessions/:kind/:plugin_id/:id/*`（可选 query `memory_session_provider`），设置页 S-47 白名单补 `memory_session_plugin` / `memory_session_provider`，会话总览与项目页失败重试均按宿主核实后的所属插件清晰标注归属（`packages/contracts/src/services/memory-session.ts`、`horizontal/memory/src/session-clear.ts`、`apps/local-host/src/memory/memory-session-binding.ts`、`apps/local-host/src/memory/memory-host.ts`、`apps/local-host/src/memory/memory-runtime-policy.ts`、`apps/workbench/src/settings-memory.ts`、`plugins/native/coding/src/ui.ts`）。同步修掉双插件同场景实装暴露的四处阻断：非内置插件学习记忆被 `reaches !== true` 误拒、同项目双插件注册 `memory.learning.run` 冲突（支持插件命名空间 `<prefix>.memory.learning.run@1` 严格合同匹配）、同场景跨插件待审候选来源 `session_id` 串入另一插件 `assert_memory_sources_current` 回调，以及 `PluginPlatform` 未登记非内置插件 `memory_scene`。真实双插件实装（Coding + `Alt Coder` 同项目共报 `memory_scene: "coding"`、同业务 `session_id` 碰撞）全流程验证记忆形成、来源会话读取、真实 Chrome 管理页打开/归属展示/项目重试分流、跨插件隔离与停用/撤权拒绝，见 `tests/memory-session-binding.test.ts`、`tests/memory-session-management.e2e.test.ts`、`tests/memory-session-settings.test.ts` 与 `docs/system/CONTRACT-CHANGES.md`。 |
| BL-b44-shared-styles-plugin-names | 已完成并删除 | 2026-11-22 第 44 批复核阶段 5（[#2258](https://github.com/molis-ai/molis-work/pull/2258)）提前结清（PEQ-08）：平台共用样式（`packages/design-system/src/`、`apps/workbench/src/styles/`）中的 `.goal-*` / `.inbox-*` / `.shelf-*` / `.coding-*` / `.git-*` / `.form-tabs` / `[data-feed-*]` 等插件点名全部泛化为平台中性名（`.mw-object-status`、`.mw-collection-*`、`.mw-tree`、`.mw-reference-*`、`.mw-detail-context`、`.mw-stage-tabs`、`[data-stage-custom-layout]`、`[data-stage-danger]`、`[data-mw-plain-input]`、`[data-craft-land]`、`[data-craft-focal]`、`[data-record-owner]`）或迁回所属插件样式表；`scripts/gates/plugin-styles.mjs` 新增 `findSharedStylePluginSelectors` 永久门禁并在 `tests/plugin-styles-gate.test.ts` 补齐变异测试（原 #2259 / #2251 规划于第 91/91B 批的同类去插件名清理已提前落实，`44B`/`91-0c`/`91B` 只需承接容器/布局升级、G1 门禁协同与预算复核） |
| BL-project-arrival-goals-direct-read | 已完成并删除 | 2026-11-22 第 44 批复核结清：`goalsHostActions` 已删除；`apps/local-host/src/project-arrival-http.ts` 改为经动作目录发现通用 `isResumeSummaryAction` 并读平台项目指导 `pinnedProjectGuidanceRead`（第 44 批 #2155 / #2187 / #2192） |
| BL-memory-session-kinds | 已完成并删除 | 2026-11-22 第 44 批复核结清：`packages/contracts/src/services/memory-session.ts` 已改用通用 `MemoryScene`/`MEMORY_SESSION_SCENE_SCHEMA`，`apps/local-host/src/memory/memory-session-binding.ts` 与 `memory-learning.ts` 已按 `isMemorySessionBindingAction` + `pluginMemoryScene` 泛化发现（第 44 批 44-5 与 #2209） |
| BL-637 | 已由平台通用工作终端替代并删除 | 2026-11-22 第 44 批复核结清：第 44 批 44-4（PEQ-17）已删除 `startGoalTerminalClient`，改为平台通用对象工作终端 `startWorkTerminalClient()`（`apps/workbench/src/terminal-client.ts`，任何声明 `work_terminals` 的插件共用）；`/desktop/pty-client.js` 按需加载见 `BL-first-screen-pty-client`（已完成） |
| BL-178 | 已完成并删除 | 2026-11-22 第 44 批复核结清：第 44 批 44-5（PEQ-09）已将平台材料模型缓存迁至独立平台目录 `{home}/materials/models`（`MATERIALS_HOME_STORE`，`apps/local-host/src/material-home.ts`），不再使用 `lingguang/models` |
| BL-1015 | 已修复并删除 | 2026-11-22 第 44 批复核结清：`plugins/native/goals/src/browser/momentum.ts`（原 `momentum-client.ts`）在未选中 Goal 时不再拼接空 `goal_id=`；`document-routes.ts:30` 与 `stage-action.ts:98` 对空 `goal_id` 亦安全归为空串而非返回 400 |
| <a id="bl-risk-sync"></a>BL-risk-sync | 已完成并删除 | 2026-11-22，M1-B1 随 [#2223](https://github.com/molis-ai/molis-work/pull/2223) 将项目风险接入个人空间同步。Risk 拥有 `risks` 集合及其版本 1 的便携格式，传递项目内风险、业务状态、历史和带类型的引用。项目目录负责项目的身份和删除。Schedule 管理复查任务和执行状态，接收风险只写风险记录、引用和历史。[AC-M1-01](../specs/personal-cloud-sync/plugin-replication.md#verification) 在两个隔离的个人 Home 上验证了首次接收、增量更新、并发冲突、显式解决和删除标记，以及收到无效字段、重复历史事件或跨项目标识时保留原记录和历史。[Risk 回归用例](../tests/risk-plugin.test.ts#L13)。2026-11-23 用户确认结项。 |
| BL-586 | 已完成并删除 | 2026-11-22：第 47 批 47-1（子分支 `47/one-platform`）。用户定范围为「Home 一份＋项目一份」：另一位发布者用同一插件编号签的包是另一个插件，范围按「插件编号＋发布者」记（S-80），项目页的舞台、目录、语言文件与「隐藏」各按自己的安装；验收用例 `tests/home-installed-plugins.test.ts`「BL-586 …」。同一范围里两家并存另记 BL-same-id-same-range |
| BL-1064 | 已完成并删除 | 2026-11-23 随 [#2275](https://github.com/molis-ai/molis-work/pull/2275) 合入 `ae014586f4`。macOS 插件沙箱按 dyld 实际加载的文件逐个授权。缺失或越界的 Node 动态库在启动插件前拒绝，安装入口提示换用官方 Node。已在临时 Homebrew 24.22.2 安装上通过 CLI 签名插件安装和 Seatbelt 回归。路径与验证见 [BL-1064 规格书](../specs/archive/bl-1064-node-sandbox/spec.md)。 |
| BL-generated-plugin-prompt-binding-baseline | 同因，随 BL-1064 结清 | 2026-11-23：同一干净基线 `5bfd52b87b` 上，官方 Node 24.15.0 通过，Homebrew 24.22.2 在首次安装时失败；修复后两份 Node 均通过提示词绑定回归。macOS 用例排程继续由 [BL-seatbelt-tests-unrun](backlog-removed.md) 跟踪。 |
| BL-925 | 随决定 66 退役并删除 | 2026-11-22，[决定 66](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-66)（[特殊逻辑平民化](../specs/archive/plugin-specials-demotion/spec.md)、[统一工作分区](../specs/unified-partition-plugins/spec.md)）：Shelf 收归纯平台 `modules/shelf`（`system.shelf`），`dual_instance` 双实例机制整体废除归零，「第 3 个双实例插件出现时重评 Manifest 实例分节」的触发条件永不成立，直接关闭删除。 |
| BL-plugin-release-module-source | 已完成并删除 | 2026-11-21 第 103 批 103-1（[#2205](https://github.com/molis-ai/molis-work/pull/2205)，`1faf24dbf0`）：`HOST_BUILD_TRUST` 内置插件在 `persistReleaseArtifact` 不再捕获与写入 `module_source`（仅保留 Manifest），第三方原生安装包仍保留 `module_source` 与回退恢复，旧库既有行继续合法读取不做迁移；见 [103.md](../specs/post-anticorruption-roadmap/reference/batches/103.md) |
| BL-skill-settings-installed-plugin-scenes | 已完成并删除 | 2026-11-22，[#2248](https://github.com/molis-ai/molis-work/pull/2248)（技能与能力包负责人，`system.skills` / `horizontal/kit` / 技能设置页）：技能设置与能力包场景候选改读宿主运行时当前作用域有效登记（内置插件 + 已安装且运行中、健康、未撤权的签名第三方插件），停用／卸载／撤权即时移除并拒绝新绑定，沙箱清单校验（`sandboxPluginManifest` / `readSandboxPackage`）同步承接 `memory_scene`，公开 API／动作快照／路由表快照与 `OBSERVATION_COVERAGE_PLAN` 已同步；真实签名第三方沙箱包生产路径集成与浏览器测试见 `tests/skill-catalog-runtime.test.ts`、`tests/security-invariants-skill-import.test.ts`、`tests/security-invariants-kit-catalog.test.ts`、`tests/skill-settings.e2e.test.ts`。 |
| BL-home-lead-capability | 已完成并删除 | 2026-11-22：用户定删掉（路线书决定 62 ③）。`presentation.overview.lead`、`surfaces.compose@1` 的 `lead` 组、首页页面数据的 `lead` 与外壳收养、归还插件主区页面的代码一并删除；还写着它的 Manifest 与描述被拒（`tests/surface-home-contracts.test.ts`）。登记见 `docs/system/CONTRACT-CHANGES.md` 第 8 节。 |
| BL-b44-shell-goals-state | 已完成并删除 | 2026-11-21：通用的页面客户端接口 `workbench.pageClient` 取代第 44 批的 `pageClients`（[页面客户端生命周期](../specs/archive/page-client-lifecycle/spec.md)），Goals 的页面数据、选中项、画布与看板框、归档与回收站视图、后台刷新与决定回执从外壳搬回 Goals，写成 `plugins/native/goals/src/browser/` 里带类型的 TypeScript 并由 esbuild 打包；外壳页面脚本不再点名 Goals（PCL-02），剩下几处原记 BL-shell-goals-leftovers（已于 2026-12-31 清理关闭，见表顶） |
| BL-1062 | 已完成并删除 | 2026-11-22：第 36A 批动效项（36A-7）给连接页的折叠补了逐帧断言：高度与箭头同一时钟（同时长、同延迟、同曲线，时长等于 `--dur-move`），五个时刻上裁切层与折叠同高、高度进度与箭头进度一致且单调（`tests/connections-page.e2e.test.ts`）。 |
| BL-b44-coding-scene-enum | 已完成并删除 | 2026-11-21，[#2209](https://github.com/molis-ai/molis-work/pull/2209)（用户经弹窗定）：合同不再写 `"coding"`，场景是插件在 Manifest `memory_scene` 申报的名字，平台只有 `assistant`、`common`、`agent`、`both`；Coding 申报 `coding`，已存取值不变、不升库版本；名单在 Host 启动时从内置插件与留存包读，运行中新装的新场景重启后生效、安装预览会说。合同改动记在 `docs/system/CONTRACT-CHANGES.md` 第 8 节 |
| BL-b44-information-plan-to-feed | 已完成并删除 | 2026-11-21，[#2209](https://github.com/molis-ai/molis-work/pull/2209)：动作改为 Feed 的 `feed.information.plan@1`，提示词键改到 Feed 名下，人改过的提示词由 Agent 定义库 1→2 的升级步骤搬过去（`CONTRACT-CHANGES.md`「当前保留机制」） |
| BL-b44-feed-home-dir-and-styles | 已完成并删除 | 2026-11-21，[#2209](https://github.com/molis-ai/molis-work/pull/2209)：Home 的 `feed/`（密钥与证据）升级时整目录改名为 `security/`；共用列表类名改 `mw-`，只属于 Feed 的规则搬进 Feed 样式表；别的插件的同类问题与门禁另记 BL-b44-shared-styles-plugin-names |
| BL-feed-product-version-replay | 已完成并删除 | 2026-11-22 修复产品升版后的 Feed 重放。重放同内容时沿用已有成果，捕捉内容变化才追加版本。发布清单的前置项随之删除。见[需求与回归](../specs/archive/feed-product-version-replay/spec.md)。 |
| BL-127 | 已完成并删除 | 2026-11-21：第 36A 批壳层对话批（36A-3）把细指针窗口里对话栏的键、信息栏的标签与动作、分段选择和下一步按钮落到 28px，对话里的复制键保持 22px 的样子、可点范围补到 28px（`DESIGN.md`「控件高度」、`apps/workbench/src/styles/work-line.ts`、`tests/touch-targets.e2e.test.ts`「BL-127」断言）；合入号随下一批补。 |
| BL-tests-umask | 已完成并删除 | 2026-11-19：离线恢复与运行时备份测试夹具显式设置权限，在 `umask 077` 与 `022` 下均通过原权限断言（`apps/local-host/src/installer/runtime-installation-files.ts`、`tests/fixtures/home-restore.ts`、`tests/fixtures/runtime-config-backups.ts`、`tests/home-snapshot-cli.test.ts`、`tests/security-invariants-home-restore-recovery.test.ts`、`tests/security-invariants-runtime-backups.test.ts`），由 [#2171](https://github.com/molis-ai/molis-work/pull/2171)（`9d25c9d1cd`）合入，正式交付项 [73-3](../specs/post-anticorruption-roadmap/reference/batches/73.md#batch-73-item-3) 离线恢复回归切片；条目 2026-11-20 删除 |
| BL-981 | 已完成并删除 | 2026-11-19：知识检索不可读原因与模型所选理由按完整字符边界截断（`horizontal/knowledge/src/errors.ts`、`tests/knowledge-locate-budget.test.ts`），由 [#2177](https://github.com/molis-ai/molis-work/pull/2177)（`4f2bd4e5f5`）合入；条目 2026-11-20 删除 |
| BL-985 | 已完成并删除 | 2026-11-19：Images 五个输入框与服务端共用同一套按字符计数和上限校验（`plugins/native/images/src/limits.ts`、`plugins/native/images/src/browser/limits.ts`、`tests/images-input-limits.e2e.test.ts`），由 [#2177](https://github.com/molis-ai/molis-work/pull/2177)（`4f2bd4e5f5`）合入；条目 2026-11-20 删除 |
| BL-1033 | 已完成并删除 | 2026-11-21 核对后结清：第 06 批 N13 由 [#2009](https://github.com/molis-ai/molis-work/pull/2009)（`a720834a09`，2026-11-13）合入。Dataset 请求改用 SDK `pluginRequest`，带页面 `scope` 与 `readRefusal`（`plugins/native/dataset/src/browser/request.ts`）。表格离开后，传输中或保存中的请求会被取消（`AbortError`）。正文晚到时不会刷进已卸载的旧页面，也不会弹出确认框。宿主以 403 `actions.scope_mismatch` 拒绝读取时，页面显示「无权读取此内容」并给重试。证据：`tests/dataset-actions.e2e.test.ts` 的「BSH-09 BL-1033」transport／body／save 三条，在 main `af56e57e52` 用隔离 Home 与测试浏览器重跑，全文件 6/6 通过 |
| BL-1038 | 已完成并删除 | 2026-11-23：[清点 F-17](../specs/archive/accessible-editor-controls/spec.md) 的六个插件已由 [#2010](https://github.com/molis-ai/molis-work/pull/2010) 补齐控件名称及标签。本次补齐项目设置的双语插件行名称和组件板图标按钮标本，锁定名称必填类型，并在测试浏览器与隔离 Home 逐项核查。 |
| BL-1039 | 已完成并删除 | 2026-11-21 核对后结清：第 27 批 action-copy 片由 [#2010](https://github.com/molis-ai/molis-work/pull/2010)（`539d2d7d46`，2026-11-12）合入。首次使用「资料已经准备好」在没连模型时，重试按钮叫「连好后继续整理」，英文叫「Continue after connecting」；连上后叫「继续整理／Continue」（`apps/workbench/src/scripts/context-onboarding.ts`）。本次一并删掉词包里已没有引用的旧键 `workbench.context-onboarding.connected-continue`（「已连接，继续整理」／「Connected — continue」）。证据：`tests/context-onboarding-action-copy.e2e.test.ts`（ACTCOPY-01／02）在中英文、深浅色、1440／1024／390 下逐一核对无障碍树的按钮名，并断言旧文案不出现；在 main `af56e57e52` 用隔离 Home 与测试浏览器重跑 1/1 通过。本人验收随 [BL-batch27-acceptance](../specs/backlog/BL-batch27-acceptance.md) ⑦ |
| BL-1052 | 已完成并删除 | 2026-11-23。390px 英文组件板的滚动区回到 366px，Compose 筛选可在视口内完整打开，表格仍可在自己的滚动区到达末列。回归覆盖四节及整板。见 [DTC-01](../specs/archive/d-track-ui-closeout/spec.md#验收标准) |
| BL-note-onboarding-migrate | 已完成并删除 | 2026-11-23。新手引导的普通和警告提示复用 `renderNote`，删除 `.ob-note` 副本，长授权按钮在窄屏内换行。Sessions 授权引导已对照中英、浅深色和三宽度的前后截图。见 [DTC-02](../specs/archive/d-track-ui-closeout/spec.md#验收标准) |
| BL-stagger-token-adoption | 已完成并删除 | 2026-11-23。页面和助理的首显阶梯统一使用 `--dur-stagger`，最多四项按 60ms 错开，减少动态效果时延迟为零。见 [DTC-03](../specs/archive/d-track-ui-closeout/spec.md#验收标准) |
| BL-975 | 已完成并删除 | 2026-11-21：Feed 入库的标题（300）与摘要（2 000）、手工捕获的摘要（240）、来源同步预览的摘要（320）与正文（1 600）、错误摘要（400）各按原上限改用 SDK `cutHead`，边界上的两单元字整个保留或整个舍去，保存读取后不再有半个字（`tests/feed-whole-units.test.ts`），由 [#2195](https://github.com/molis-ai/molis-work/pull/2195) 合入。 |
| BL-982 | 已完成并删除 | 2026-11-21：RAC-2711 的 capture 替身按端口合同返回 `write` 的结果，断言分成「调用方同步收到原拒绝对象」与「拒绝前写入的 source_rule 条目回滚」两组；Feed 的调用级拒绝改用 SDK 公开的 `actionErrorKind`，拒绝表去掉已由 forbidden 覆盖的 `actions.forbidden`、`actions.plugin_permission`，权限语义不变（RAC-2712 仍逐码钉住）。成果线被占的 `artifacts.plugin_denied` 仍按 forbidden，等实际案例另定。由 [#2195](https://github.com/molis-ai/molis-work/pull/2195) 合入。 |
| BL-959 | 已完成并删除 | 2026-11-20：`AgentStepReportAuthor` 从 `@molis-ai/molis-work-contracts/services/agent-host` 公开导出，API 快照随之更新；Coding 步骤详情的 `StepReportAuthor` 改为直接引用它，包外调用者从该子路径 `import type` 编译通过；由 [#2193](https://github.com/molis-ai/molis-work/pull/2193) 合入，原属 [53-1](../specs/post-anticorruption-roadmap/reference/batches/53.md#batch-53-item-1) 的 Backlog 验收，53-1 其余照旧 |
| BL-967 | 已完成并删除 | 2026-11-20：宿主 `PluginHostExecutorOptions.databaseFor` 的注释按 `homeLibraryFor` 改写——它是宿主给启动名单上定义的库声明，决定怎样开库而不决定有没有库；不在名单上的（或沙箱的）按安装记录在台账下开 Manifest 声明的库，只拒绝声明 `project_rows` 与缺少或不符的安装记录；行为未变，来源 [#1210 评审](https://github.com/molis-ai/molis-work/pull/1210#issuecomment-6384193830)，由 [#2193](https://github.com/molis-ai/molis-work/pull/2193) 合入 |
| BL-974 | 已完成并删除 | 2026-11-21：助理分段发送材料只在完整字符之间切。普通轮（`chunked`）与评论线程（`threadReplyMaterials`）共用 `apps/local-host/src/assistant/assistant-material-parts.ts`：每段至多 18,000 个 UTF-16 单元，跨边界的 🟢 整个进下一段，每段能单独解码，按序拼回即原文，段号与总段数照旧；子任务交回材料的截断改用 `cutHead`。`docs/platform/PLUGIN-DEVELOPMENT.md` 写明评论上下文 `text` 至多 100,000 个单元、超出宿主拒收。回归在 `tests/assistant-business-gateway.test.ts` 与 `tests/assistant-thread-reply.test.ts`（真实 Host + Prologue），修复前在「每段能单独解码」处失败 |
| BL-1006 | 已完成并删除 | [93-1](../specs/post-anticorruption-roadmap/reference/batches/93.md#batch-93-item-1) 由 [#2148](https://github.com/molis-ai/molis-work/pull/2148)（`59ab3bf6fd`，2026-11-19）合入。普通离开、带收尾动作的离开和撤权时，同页每个在途请求都获得自己的错误对象和正确原因码。 |
| BL-browser-socket-close-pending-bind | 已完成并删除 | [93-2](../specs/post-anticorruption-roadmap/reference/batches/93.md#batch-93-item-2) 由 [#2149](https://github.com/molis-ai/molis-work/pull/2149)（`a87afa196b`，2026-11-19）合入。侧栏连接关闭后会释放已有监听，晚到的项目检查不会再挂监听。 |
| BL-973 | 已完成并删除 | 2026-11-18：图片插件 README 的浏览器回归命令补列 `images-result-whole-characters.e2e.test.ts`（下载链接、实际文件名与 Shelf 留存回执里的两单元字），由 [#2144](https://github.com/molis-ai/molis-work/pull/2144) 合入，正式交付项 [92-1](../specs/post-anticorruption-roadmap/reference/batches/92.md#batch-92-item-1)；条目 2026-11-20 删除 |
| BL-1017 | 已完成并删除 | 2026-11-18：Goals 两份测试的夹具关闭即使前一步抛错也依次清完本次 Host 与临时目录并报首个异常（`tests/fixtures/ordered-cleanup.ts`），由 [#2146](https://github.com/molis-ai/molis-work/pull/2146) 合入，正式交付项 [92-3](../specs/post-anticorruption-roadmap/reference/batches/92.md#batch-92-item-3)；条目 2026-11-20 删除 |
| BL-964 | 已完成并删除 | 2026-11-20：Plugin Runtime 的路由分发与撤下贡献共用一处「是不是流」的判断 `streamsLines`（`packages/plugin-runtime/src/routes.ts`），即 Manifest 现行唯一允许的 POST `"ndjson"`；`offered-contributions.ts` 不再把任一已声明的 `stream` 当成流。撤下贡献时等着的普通请求立即答 403，进行中的流不被这个 403 截断、由路由的实例监视取消（499）且晚到的尾巴不写；见 `tests/plugin-route-stream-lifecycle.test.ts` 的 W5-01-STREAM-06 |
| BL-960 | 已完成并删除 | 2026-11-20：补 RAC-181 等待期间撤权的拒绝测试。`tests/agent-host-actions.test.ts` 先等到 `agent.run.wait` 已在跟这一轮（Runtime 的订阅数可见为 1），再经人的权限开关 `PluginRuntime.regrant` 关掉一项可选权限（撤下发起调用的那次激活），之后让这一轮变化：调用方收到 `actions.forbidden`、拿不到轮次视图、拒绝里不带轮次内容，调用记录只留代码，订阅放掉。拒绝来自调用方的插件身份在处理器返回后的最终授权检查；不需要改产品代码 |
| BL-project-membership-revision-read | 已完成并删除 | 2026-11-20：项目插件成员的版本化读取（`ProjectPluginMembershipService.readSnapshot`）改由项目库主人一条语句读出成员、隐藏项与最近一次成员增删事件（`modules/projects/src/project-records-repository.ts` 的 `pluginMembershipFacts`），不再另查 `project_events`；常开、个人插件的列表与隐藏规则和不带版本的读取共用同一套，revision 计算口径不变，加了又删回原样仍按事件检出。见 `tests/project-plugin-membership-revision.test.ts` 以这个编号开头的用例与 `tests/project-plugin-membership-http.test.ts` |
| BL-015、BL-1048、BL-b16-capsule-native-verification | 随胶囊删除，并入 BL-capsule-redo | 第 44 批第 7 项（2026-11-17）删掉桌面工作胶囊（PEQ-13）；仍成立的要求由 [BL-capsule-redo](../specs/backlog/BL-capsule-redo.md) 承接 |
| BL-report-rounds-auto-cap | 已完成并删除 | 第 97 批 97-1（2026-11-19）：宿主为没有对话来源的任务起的只汇报一轮在轮次上记 `report_only`，两处上限（接续起跑、委托交回）共用 `roundsOnItsOwn`，跳过汇报轮、不加也不清零；标记存在库里，重启后照样分得出。用户定不升助理库版本、不迁移：标记之前存下的汇报轮照旧计数。见 [97.md](../specs/post-anticorruption-roadmap/reference/batches/97.md#batch-97-item-1) |
| BL-work-line-report-batch | 已完成并删除 | 第 97 批 97-2（2026-11-19）：`AssistantTaskReports` 把一次读取里同一项目结束的行交成一批，`AssistantReportRounds.report` 起一轮列出全部结果（一件时措辞照旧），忙时整批等下一次空闲；每件任务仍各一条提醒、按任务去重。见 [97.md](../specs/post-anticorruption-roadmap/reference/batches/97.md#batch-97-item-2) |
| BL-work-line-held-review-on-card | 已完成并删除 | 2026-11-23，事项线卡片从原待审队列读提案并记录本人同意或拒绝，核对项目、插件安装、会话和版本，沿用计算机操作静默期。见 [规格与验收](../specs/archive/work-line-held-reviews/spec.md)。 |
| BL-work-line-bundle-duplicate-sdk-text | 已完成并删除 | 2026-11-23，工作栏并入项目首页浏览器入口，共用 SDK 文字和渲染。工作台脚本净减 17,858 字节，现行路由预算扣回等量字节。见 [体积实测](../specs/archive/work-line-held-reviews/spec.md#体积实测)。 |
| BL-set-output-revision | 已完成并删除 | 2026-11-20：插件页面设输出目录（`UiPageWorkspaces.setOutput`）与打开说明文件时，外壳把确认框读到的目录 `revision` 随请求交给 Host（`apps/workbench/src/browser/plugin-frame/workspaces.ts`），Host 按它调 `projects.directories.set_output@1` / `set_instructions@1`，不再在写入请求里重读（`apps/local-host/src/plugin-page-workspaces.ts`）；期间别处改过目录就按 `actions.conflict` 拒绝，页面得到「项目的文件夹刚在别处改过」的提示，别处的选择保留，再问一次按最新目录确认即可。两窗口回归见 `tests/plugin-page-workspaces.e2e.test.ts`「BL-set-output-revision」 |
| BL-coding-changeset-deleted-kind | 已完成并删除 | 第 99 批 99-1（2026-11-21，[#2207](https://github.com/molis-ai/molis-work/pull/2207)）：宿主读一轮审批时也带上以这一轮为来源、同一插件与同一安装发起的整合审批；Coding 把经批准并确认生效的子任务整合带回的文件（新增、修改、删除）列进本轮固定变更，会话自己独立工作树的整合、普通删除命令以及结果未知／失败／被拒／待审都不列。固定变更版本不升、旧清单照常重开。命令直接删文件留 [BL-coding-command-path-receipts](../specs/backlog/BL-coding-command-path-receipts.md)。见 [99.md](../specs/post-anticorruption-roadmap/reference/batches/99.md#decisions) |
| BL-375 | 已完成并删除 | 第 98 批（2026-11-19）：几个插件可以声明同一种过程项类型，每份记着平台写下的生产插件；接收方 `services.artifacts.listConsumable()` 取全部有权读取的，或按 `producer_plugin_id`、`artifact_type_id` 只取某一家、某一类；成果类型仍按 S-82 一个属主。开工前检查、合同与验收 BL375-01～07 见 [98.md](../specs/post-anticorruption-roadmap/reference/batches/98.md#batch-98-item-1-check) |
| BL-feed-sql-driver-name、BL-feed-run-now-missed-again、BL-missed-runs-never-expire | 已完成并删除 | 第 95 批（2026-11-18）：Feed 连接工厂改名 `fromProjectConnection`；「现在做」把来源放回错过的那一刻并在错过记录上留决定，睡眠或重启后照做一次、不再问；Feed、定时任务、助理跟进错过的事都从 `due_at` 起留七天，到期没处理的自动跳过（一次性提醒与任务一并结束），运行面板与首页汇总一次，「知道了」记在 `run/expired-seen.json`；见 [95.md](../specs/post-anticorruption-roadmap/reference/batches/95.md) |
| BL-schedule-one-off-detail、BL-schedule-view-refresh-followups | 已完成并删除 | 第 96 批后续（2026-11-20）：编辑一次性任务时，表单不再给「每天」的时间，改写一行它哪天几点跑（详情渲染出的 `data-schedule-task-once` 带上格式化的运行时间，浏览器用例从真正建出的一次性任务进入）；Schedule 的每个命令动作（页面、助理、MCP、提醒与定时操作的唤醒）结束后都推页面版本（调用方仍有权限时），页面首次核对也重读，页面重读按先后编号、晚回来的旧答复不再画，后台重读不标已读，对账在授权清理之后出错时也补推；见 `tests/schedule-isolated-page.e2e.test.ts`、`tests/schedule-task-grants.test.ts` 里以这两个编号开头的用例 |
| BL-schedule-update-task-lookup | 已完成并删除 | 第 96 批 96-1（2026-11-19）：`schedule.tasks.update@1` 按编号只读这一项（Schedule 端口 `getTask`），没写重复规则时保留原规则，别的项目、已归档的编号答「定时任务不存在」；见 [96.md](../specs/post-anticorruption-roadmap/reference/batches/96.md) |
| BL-schedule-detail-refresh-after-failed-round | 已完成并删除 | 第 96 批 96-2（2026-11-19）：一轮写回与后台停下任务、改下次时间时 Schedule 调 `services.ui.invalidate()`，开着的详情经 `scope.watchRevision` 就地显示刚没跑成的一轮和原因，重读期间保留用户的新选择；余项 BL-schedule-view-refresh-followups；见 [96.md](../specs/post-anticorruption-roadmap/reference/batches/96.md) |
| BL-home-library-second-statement | 已完成并删除 | 2026-11-19：插件的 Home 库一次给两句时不再只跑第一句、悄悄丢第二句——客户端的关键字过滤（`apps/local-host/src/project-statement-protocol.ts`）跑项目库同一个扫描 `readSqlStatementShape`，宿主里跑的（`services.database`）与沙箱的（`services.database_statements`）都抛 `more than one statement`，两句都不执行，尾部只有空白和注释照常；见 [SQLite 第二步 §3.3](../specs/archive/sqlite-driver-switch/spec.md) |
| BL-plugin-cli-dev-uncoded-errors | 已完成并删除 | 2026-11-19：`molis-work plugin dev` 被拒时各给自己的码，不再一律报 `plugin.manifest_invalid`：普通非空状态目录 `host.plugin_development_directory_occupied`（目录原样不动）、标记不认得 `host.plugin_development_directory_unsupported`、漏写 `--allow-unsigned-development` 为 `plugin.unsigned_development_required`、dev 其余无码失败兜底 `plugin.development_failed`；`plugin.manifest_invalid` 兜底只留给 `validate`，手册与 Skill 的「误报」说明已删。归入 [48-1](../specs/post-anticorruption-roadmap/reference/batches/48.md#batch-48-item-1) 的 CLI 子项，已由 [#2152](https://github.com/molis-ai/molis-work/pull/2152)（`517c2c6716`）合入；48-1 其余照原排期。 |
| BL-attention-404-by-code | 已完成并删除 | 2026-11-19：宿主只在目录库说没有这个项目时回 404 并带 `catalog.project_not_found`，目录库读失败不再报成 404，不指向项目的地址仍是不带码的 404；工作台提醒（`attention.ts`）的读取与事件流只在这个码上停读，别的 404 当普通失败、照原节奏重连并自行恢复。归入 [56-1](../specs/post-anticorruption-roadmap/reference/batches/56.md#batch-56-item-1) 的提醒子项，已由 [#2160](https://github.com/molis-ai/molis-work/pull/2160)（`a462bf81f2`）合入；56-1 其余照原排期。 |
| BL-1065 | 已完成并删除 | 2026-11-19 用户决定：动态与研究正文继续加密，同一个 Home 共用一把钥匙。`packages/storage/src/adapters/evidence-content.ts` 的 `keySharingRoots` 一处列出共用目录（`feed/evidence` 与每个 `alchemist/projects/*/search-content`），缺钥时任一处有旧正文就保留、拒绝新写入（`storage.evidence_content.key_unavailable`）、不铸替代钥，全部为空才在首次保存时建钥；Feed 同步（`host.source_pull.evidence_key_missing`）与研究搜索（`alchemist.research_evidence_key_missing`）缺钥时先停下说明，不取数。隔离 Home 回归 `tests/security-invariants-evidence-shared-key.test.ts`（S-12） |
| BL-desktop-same-version-install | 已完成并删除 | 第 94 批（2026-11-19）：开发机重装同版本 App 后，打开就换上新构建——桌面在版本相同时比两边构建指纹 `dist/.molis-work-build.json` 的 `created_at`，只装更晚的构建，回退保留照旧先判（`apps/desktop/adapters/tauri/src/web_service.rs`）；隔离 Home 实操 DSV-01～05 见 [94.md](../specs/post-anticorruption-roadmap/reference/batches/94.md) |
| BL-knowledge-restore-partial-catalog | 已完成并删除 | 第 73 批 73-3 知识卡切片（2026-11-18）：Search 的 `indexedCatalog` 给出 `unsettled()`（主人登记但索引里没有完整一遍的来源），`KnowledgeOrganizer.reconcile` 不按这些来源判卡不在，打开卡片与后台整理两条入口都保住卡的行号、正文、手改与排除，不重复花额度；完整列过且主人确实删了的照旧清理。本项验收「恢复 Home、搜索索引还没追齐时保住知识卡，用缺失条目稍后重新出现的样本回归」由回归 `tests/knowledge-cards.test.ts`、`tests/knowledge-fresh-catalog.test.ts` 覆盖（条目在来源追齐前缺席、追齐后重新出现）；见 [73.md](../specs/post-anticorruption-roadmap/reference/batches/73.md#batch-73-item-3) |
| BL-980 | 已完成并删除 | 2026-11-18：`openHomeSqliteFile`（`packages/storage/src/home-sqlite.ts`）的注释分开写只读与可写两种打开——只读遇缺失文件报错且不建文件，可写会建空库，`file:` URL 带 `mode=rw` 不建；行为未变，来源 [#1255 评审](https://github.com/molis-ai/molis-work/pull/1255#issuecomment-6392998821) 不挡合并第 4 项。归入 [92-2](../specs/post-anticorruption-roadmap/reference/batches/92.md#batch-92-item-2)，已由 [#2145](https://github.com/molis-ai/molis-work/pull/2145) 合入。 |
| BL-917 | 已完成并删除 | 第 61 批（2026-11-18）：Feed 账号来源扩到 Home 能按账号拉取的每个服务——平台 `services.sourcePull.accounts()` 答已连接、能否拉取与服务名，Feed「其他服务的账号」一处选服务；见 [服务矩阵 §3](platform/service-matrix.md) |
| BL-action-card-outcome-text、BL-work-brief-source-name-text | 已完成并删除 | 2026-11-17：动作卡片结果与 Work Brief 来源名改存文字引用（`OwnedTextRef`），助理库 1→2、项目库 4→5、Work Brief 库 1→2 把旧句子转成 `{ literal }`（见 `docs/system/CONTRACT-CHANGES.md`「存下的句子改成文字引用」） |
| BL-359、BL-360 | 已完成并删除 | 第 39 批（2026-11-16）：`AgentReviewQueue` 在拒绝、取消与结算后释放执行闭包与宿主签发 caller（`horizontal/agent-host/src/reviews.ts`、`apps/local-host/src/plugin-callers.ts`、`tests/agent-review-lifecycle.test.ts`、`tests/prologue-git.test.ts`）；待审投影携带 `AgentReviewDecisions` 可决定性，恢复或撤权后不再提供无效批准按钮且保留草稿与焦点（`tests/agent-review-decisions.test.ts`、`tests/agent-review-http.test.ts`、`tests/agent-review-presenters.e2e.test.ts`）；见 [39.md](../specs/post-anticorruption-roadmap/reference/batches/39.md) |
| BL-328 | 已完成并删除 | 第 30 批「最小真实评测路径」补齐隔离 Home 可复现评测命令 `pnpm eval:run`（`scripts/run-evaluation.mts`），严拒 `~/.molis-work`、默认 stand-in 可复现校验并支持 Gemini 在线模式内联读取密钥跑完删 Home；见 [30.md](../specs/post-anticorruption-roadmap/reference/batches/30.md) |
| BL-340 | 已完成并删除 | 2026-11-23，[#2256](https://github.com/molis-ai/molis-work/pull/2256)（QA-024 第二片，[PTG-06](../specs/archive/plugin-tab-groups/spec.md#验收标准)）：Pages 目录和灵光列表各有一个 Tab 停靠点，方向键移焦点，空格切换多选，⌘/Ctrl+A 加选当前可见条目。Pages 文件夹、文档和行内按钮用 treegrid 表达，列表刷新时保留同组同条目的焦点。键盘多选接入原有的 Pages 多来源和灵光批量操作，浏览器回归见 `tests/plugin-tab-groups.e2e.test.ts` 与 `tests/lingguang-plugin.e2e.test.ts`。 |
| BL-051、BL-182、BL-222、BL-540 | 已完成并删除 | 第 33 批（2026-11-14）：子任务尝试预算与「再给 3 次」、子任务重试带 `source: "host"`、命令未知结局与四节收尾报告及步骤进度扣除、Coding 经宿主公开启动时刻判断中断（不再调 `process.uptime()`）；实物走查集中收成 [BL-batch33-acceptance](../specs/backlog/BL-batch33-acceptance.md) |
| BL-041、BL-102、BL-112、BL-138、BL-910、BL-958 | 第 27 批验收集中跟踪 | 第 27 批 #2010 收成 [BL-batch27-acceptance](../specs/backlog/BL-batch27-acceptance.md)；原条目删除 |
| BL-091、BL-096、BL-103、BL-131、BL-367、BL-569、BL-701、BL-803、BL-819、BL-821、BL-901、BL-911、BL-913、BL-914、BL-915、BL-918、BL-919、BL-920 | 已完成并删除 | 第 27 批 #2010（`539d2d7d46`，2026-11-12）；验收余项见 BL-batch27-acceptance |
| BL-plugin-dev-state-dir-before-locale-check、BL-catalog-specimen-default-margin | 已完成并删除 | 第 14 批登记的两条小缺口，2026-11-13 14／27 收口 PR 修掉；见 [14.md 合入记录](../specs/post-anticorruption-roadmap/reference/batches/14.md#实现进度与合入记录) |
| BL-166 | 已完成并删除 | 第 42 批（2026-11-16）：通用技能「改一份我的」记住来源，`~~` 占位符换成自己用的，采用时可关掉原来的，原来的出新版时可看差别、带进草稿或先不管；见 [42.md](../specs/post-anticorruption-roadmap/reference/batches/42.md)。连接 MCP 仍在连接设置里做，技能只声明工具 |
| BL-b42-followups | 已完成并删除 | 2026-11-23：[#2271](https://github.com/molis-ai/molis-work/pull/2271) 完成六项。① 起草、修订、回放和 Feed 的信息方案共用宿主文字回执记账；② 关闭原技能失败有独立提示；⑤ 采用条说明多草稿覆盖；⑥ 标出已删技能的草稿；⑦ 删除后可「只恢复内容」；⑧ 按当前技能版本统计使用次数。原 ③④ 随 #2101 合入。逐项验收见[第 42 批余项](../specs/archive/bl-b42-followups/spec.md) |
| BL-goals-methods-as-skills | 已完成并删除 | 第 41 批第 2 项：规划与拆解方法是随系统自带的技能包，Goals 不再有方法库；见 [41.md](../specs/post-anticorruption-roadmap/reference/batches/41.md) |
| BL-376 | 已并入 BL-377 | [BACKLOG.md](../specs/BACKLOG.md) 顶部说明；Alchemist 由 [BL-377](../specs/backlog/BL-377.md) 整体重做，编号不复用 |
| BL-928 | 已完成并删除 | 真实 Home 干净重建，2026-11-07 #1914（`d125b36f5c`） |
| BL-linux-ci-browser-reds | 已完成并删除 | 2026-11-13 #2044 放宽首页截止、#2046 修其余 Linux 浏览器用例；批次 15 已记「BL 已删」 |
| BL-side-files-merged-reads | 已完成并删除 | 第 06 批 N52 已并入并完成；批次 06 与依赖表保留历史说明 |
| BL-b12-coding-executor-reads、BL-b12-secret-names-and-cut | 已完成并删除 | 第 12 批合后审计整改：Coding 执行改一次 `projectDirectories` 读、`shapes.ts` 改用合同类型、`readInstructions` 把回执带回页面；`contextFileSkip` 与 Rust 副本补常见密钥文件名，并钉住 vendored SDK 的截断句；2026-11-14 |
| BL-b12-onboarding-take-followups | 已完成并删除 | 第 12 批合后审计整改：承接失败/不可用时完成页说明原因并提供去插件页；2026-11-14 |
| BL-1074 | 已完成并删除 | [#2029](https://github.com/molis-ai/molis-work/pull/2029) 修复跨进程插件框架不跟随页面 reduced-motion；原生 Linux no-fail-fast full suite [43546443501](https://github.com/molis-ai/molis-work/actions/runs/43546443501) 的 shard 21 首轮 `coding-question-card.e2e` 6/6，无 CDP 超时；该 run 整体仍红在 shard 7／17（合并基线既有）与 shard 26 的 `workbench-frame-container.e2e`（该用例没有设页面 reduce，新逻辑只多一次页面读取，重试仍红，需在合并后的 main 上另核）；2026-11-14 删除 |
| BL-golden-prompt-uses-flaky、BL-materials-object-link | 已完成并删除 | 第 06 批合后审计（2026-11-13）：golden-prompt 偶发由生成期屏蔽知识整理 2 秒定时器稳定（`tests/golden-home.test.ts` 42/42）；资料对象链接恢复（`tests/appearance-side-windows.e2e.test.ts` 3/3，页面资源许可 +155 B）；见 [06.md 合入记录](../specs/post-anticorruption-roadmap/reference/batches/06.md#batch-06-audit) |
| BL-1071 | 已关闭；两个历史事项曾同号 | 2026-11-07 #1921 删除 S-102 的条目；Memory 的 SDK 采用随 [#2020](https://github.com/molis-ai/molis-work/pull/2020) 合入。编号不再复用 |
| BL-memory-p0-closure | 已完成并删除 | Memory P0 经 [#2020](https://github.com/molis-ai/molis-work/pull/2020) 合入；继续跟踪的事项已列在 [BACKLOG](../specs/BACKLOG.md) |
| BL-memory-p1-contract | 已完成并删除 | 第 31 批「SDK 窗口一」完成 Memory P1 合同四问拍板并落地 SDK / Host 接线（① 20 版计数历史覆盖整理撤销窗口且每条自动改动记结构化 `policy` + `trigger_evidence`；② `memory/memory.db` `2 → 3` 正文单一写主人；③ Export v2 嵌于 Molis 信封 v1 并整包拒绝旧 `goal_ids`；④ 适用条件切为通用对象引用 `applies.objects`）；见 [31.md](../specs/post-anticorruption-roadmap/reference/batches/31.md) |
| BL-1076、BL-1077 | 已按用户决定关闭 | 随 [#2020](https://github.com/molis-ai/molis-work/pull/2020) 合入；[本人走查](../specs/backlog/BL-memory-own-app-walkthrough.md)另列，历史真实 Home 影响仍未知 |
| BL-161、BL-164 | 已完成并删除 | 第 12 批第一项（`4d8bc20bf2`）：计划卡与任务板按位置编号、「未开始」统一为「等待前一步」；见 [12.md 合入记录](../specs/post-anticorruption-roadmap/reference/batches/12.md) |
| BL-feed-wake-resets-page、BL-assistant-card-press-scrolls | 已修复并删除 | 随 [#2020](https://github.com/molis-ai/molis-work/pull/2020) 合入，Feed FBR-07/FSS-35 与助理 AC-05 在[最终 Linux 全量](https://github.com/molis-ai/molis-work/actions/runs/43467505571)首轮通过 |
| BL-skill-hand-and-tools-consumers | 已关闭并删除 | 第 41 批：`find-skills`／`read-skill` 没有消费者，从 Molis 工具目录删掉，原因记在 `RUNTIME_TOOLS_NOT_OFFERED`；见 [Skill 策略 §10](../specs/prologue-strategies/skill.md) |
| BL-coding-skill-auto | 已完成并删除 | 2026-11-11 第 09 批审计整改补做，见 [specs/README](../specs/README.md) 与 [第 09 批](../specs/post-anticorruption-roadmap/reference/batches/09.md) |
| BL-onboarding-language-node-retention | 已完成并删除 | 2026-11-23 完成。FSS-37 的欢迎区保留由 [#2123](https://github.com/molis-ai/molis-work/pull/2123) 先行恢复，这次补齐晚到重绘时的「继续」节点保留和问候语言。整份引导回归 16/16，见 [OPENFIX-01](../specs/archive/onboarding-language-503/spec.md#验收) |
| BL-blank-503-notice | 已完成并删除 | 2026-11-23 完成。工作台项目页遇到本机服务 503 时展示双语原因和重试，服务恢复后可回到原地址。见 [OPENFIX-02](../specs/archive/onboarding-language-503/spec.md#验收) |
| BL-ui-client-scope-watch-revision | 已完成并删除 | 2026-11-23，公开 `UiClientScope` 补上宿主已有的 `watchRevision` 签名，Git、Coding、Schedule 共用。见 [SCC-01](../specs/archive/sdk-contract-closeouts/spec.md#验收标准)。 |
| BL-artifact-sdk-handler-binding | 已完成并删除 | 2026-11-23，成果 SDK 的八个动作按现行 schema 推导输入并共用 `bindActionHandler`，Shelf 直接使用平台给的可消费列表。见 [SCC-02、SCC-03](../specs/archive/sdk-contract-closeouts/spec.md#验收标准)。 |
| BL-coding-changeset-view-shared | 已完成并删除 | 2026-11-23，Coding 和 Diff 通过 SDK `/diff-view` 的 `compareCodingChangeSet` 读取固定变更视图。见 [SCC-04](../specs/archive/sdk-contract-closeouts/spec.md#验收标准)。 |
| BL-b47-prompt-register-newest-fallback | 修复仍在、回归随 BL-installed-cross-project-newer-version-approval 重写 | 2026-11-26，同一签名插件跨项目运行时登记在用的最高版。新版退出后恢复旧版默认文字和条目，保留用户改动。旧版无声明时清空登记。最后一个实例停用后可继续编辑，卸载后清除。见签名包回归 `tests/generated-plugin-prompt-binding.test.ts`（2026-12-02 删，重写转 [BL-installed-cross-project-newer-version-approval](backlog-removed.md)）和[纯内容包回归](../tests/prompt-registration.test.ts)。 |
| BL-123 | 存储归属已修复并删除活条目 | 记忆账本、留存清理和遗忘文件已归入 `horizontal/memory`。证据账本留在 `packages/storage`，改用平台权限合同。项目副本此前已归入 `modules/sync-replication`。见 [110 批合入记录](../specs/post-anticorruption-roadmap/reference/batches/110.md#batch-110-delivery)。 |
| BL-b125-5-acceptance | 已签认并删除 | 2026-12-26，[#4088](https://github.com/molis-ai/molis-work/pull/4088)（第 125-5 批）：日程、待办与提醒整项验收经本人试用并签认，复看结果记入 [125-5 签认记录](../specs/post-anticorruption-roadmap/reference/batches/125.md#batch-125-item-5-signoff)。 |
| BL-118-3-scene-upgrade-diff | 已关闭并删除 | 2026-12-23，[#3777](https://github.com/molis-ai/molis-work/pull/3777)（第 118-3 批）：随两套官方场景包交付一并移除原 `ONB-55` 场景包新版差异对照待办，见 [118-3 进度记录](../specs/post-anticorruption-roadmap/reference/batches/118.md#batch-118-3-progress)。 |
| BL-plugin-page-bundle-size | 已完成并删除 | 2026-12-20，[#3548](https://github.com/molis-ai/molis-work/pull/3548)：复用预装页面客户端内重复键与文本，64 项按需页面资源从 3,769,328 字节降至 3,463,568 字节，回到原预算内。 |
| BL-workbench-inline-unopened-plugins | 已完成并删除 | 2026-12-18，[#3402](https://github.com/molis-ai/molis-work/pull/3402)（第 129-2 批）：内置插件页面统一迁至浏览器隔离框按需加载，所有未打开插件不再把页面文档内联进工作台，见 [129-2 交付记录](../specs/post-anticorruption-roadmap/reference/batches/129.md#batch-129-plan-2)。 |

其余在 git 历史中曾经出现、后来随事项完成或总表迁移删除的编号，按同一规则处理：先查对应 PR/提交，不为历史编号新建文件，也不复用编号。

## 已并入 BL-b16-server-text-residue

BL-455、BL-456、BL-457、BL-459、BL-460、BL-461、BL-462、BL-463、BL-464、BL-545、BL-546 已合并为 [BL-b16-server-text-residue](../specs/backlog/BL-b16-server-text-residue.md)。第 16 批 #2031（`206884b447`，2026-11-12）删除了所有 `plugins/native/*/src/en.ts`；旧条不再单独跟踪，残留服务端文案按新条逐插件核。

## 缺失编号速查（2026-11-13）

共 176 个编号在非归档文档里被引用，但 main 的 specs/backlog 没有对应文件。

| 编号 | 引用文件数 | 处置 |
| --- | ---: | --- |
| BL-915 | 13 | 已完成/并入/验收条目；见上表 |
| BL-411 | 11 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-701 | 11 | 已完成/并入/验收条目；见上表 |
| BL-491 | 10 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-910 | 10 | 已完成/并入/验收条目；见上表 |
| BL-1071 | 9 | 历史已删，Memory 分支复用；见上表 |
| BL-108 | 9 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-321 | 9 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-376 | 9 | 已完成/并入/验收条目；见上表 |
| BL-530 | 9 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-628 | 9 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-914 | 9 | 已完成/并入/验收条目；见上表 |
| BL-1076 | 8 | 只在 #2020 分支；见 BL-memory-p0-closure |
| BL-157 | 8 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-301 | 8 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-303 | 8 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-911 | 8 | 已完成/并入/验收条目；见上表 |
| BL-144 | 7 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-309 | 7 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-803 | 7 | 已完成/并入/验收条目；见上表 |
| BL-901 | 7 | 已完成/并入/验收条目；见上表 |
| BL-912 | 7 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-928 | 7 | 已完成/并入/验收条目；见上表 |
| BL-102 | 6 | 已完成/并入/验收条目；见上表 |
| BL-131 | 6 | 已完成/并入/验收条目；见上表 |
| BL-145 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-149 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-156 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-352 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-367 | 6 | 已完成/并入/验收条目；见上表 |
| BL-543 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-544 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-569 | 6 | 已完成/并入/验收条目；见上表 |
| BL-588 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-596 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-645 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-680 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-880 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-900 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-937 | 6 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-041 | 5 | 已完成/并入/验收条目；见上表 |
| BL-096 | 5 | 已完成/并入/验收条目；见上表 |
| BL-138 | 5 | 已完成/并入/验收条目；见上表 |
| BL-146 | 5 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-152 | 5 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-163 | 5 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-180 | 5 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-183 | 5 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-493 | 5 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-595 | 5 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-700 | 5 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-791 | 5 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-819 | 5 | 已完成/并入/验收条目；见上表 |
| BL-918 | 5 | 已完成/并入/验收条目；见上表 |
| BL-919 | 5 | 已完成/并入/验收条目；见上表 |
| BL-958 | 5 | 已完成/并入/验收条目；见上表 |
| BL-coding-skill-auto | 5 | 已完成/并入/验收条目；见上表 |
| BL-091 | 4 | 已完成/并入/验收条目；见上表 |
| BL-103 | 4 | 已完成/并入/验收条目；见上表 |
| BL-1058 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-1077 | 4 | 只在 #2020 分支；见 BL-memory-p0-closure |
| BL-112 | 4 | 已完成/并入/验收条目；见上表 |
| BL-150 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-154 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-221 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-323 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-350 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-455 | 4 | 已并入 BL-b16-server-text-residue |
| BL-490 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-492 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-501 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-521 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-646 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-713 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-790 | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-821 | 4 | 已完成/并入/验收条目；见上表 |
| BL-assistant-card-press-scrolls | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-feed-wake-resets-page | 4 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-side-files-merged-reads | 4 | 已完成/并入/验收条目；见上表 |
| BL-121 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-130 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-141 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-143 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-151 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-172 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-181 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-300 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-354 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-356 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-366 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-379 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-388 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-403 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-404 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-459 | 3 | 已并入 BL-b16-server-text-residue |
| BL-470 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-545 | 3 | 已并入 BL-b16-server-text-residue |
| BL-546 | 3 | 已并入 BL-b16-server-text-residue |
| BL-581 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-583 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-589 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-691 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-710 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-711 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-715 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-802 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-814 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-913 | 3 | 已完成/并入/验收条目；见上表 |
| BL-920 | 3 | 已完成/并入/验收条目；见上表 |
| BL-935 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-936 | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-browser-site-decisions-unreadable | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-composer-source-refresh | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-linux-ci-browser-reds | 3 | 已完成/并入/验收条目；见上表 |
| BL-golden-prompt-uses-flaky | 3 | 已完成/并入/验收条目；见上表 |
| BL-materials-object-link | 1 | 已完成/并入/验收条目；见上表 |
| BL-memory-p0-closure | 3 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-083 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-088 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-1036 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-1067 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-1074 | 2 | 已完成并删除；见上表 |
| BL-114 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-132 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-147 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-155 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-158 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-159 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-18 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-311 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-322 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-353 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-355 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-363 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-372 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-386 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-393 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-396 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-456 | 2 | 已并入 BL-b16-server-text-residue |
| BL-457 | 2 | 已并入 BL-b16-server-text-residue |
| BL-460 | 2 | 已并入 BL-b16-server-text-residue |
| BL-461 | 2 | 已并入 BL-b16-server-text-residue |
| BL-462 | 2 | 已并入 BL-b16-server-text-residue |
| BL-463 | 2 | 已并入 BL-b16-server-text-residue |
| BL-464 | 2 | 已并入 BL-b16-server-text-residue |
| BL-481 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-494 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-555 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-559 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-615 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-616 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-618 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-714 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-755 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-780 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-781 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-916 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-926 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-939 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-956 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-background-inherits-page-locale | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-catalog-specimen-default-margin | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-coding-write-check-row-acceptance | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-computer-records-shape | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-contract-comment-stale-versions | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-first-screen-gate-prework | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-json-parse-copies | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-local-protection-version-check | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-memory-p2 | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-model-preference-save-overwrite | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-phone-home-tools-stay-visible | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-plugin-dev-state-dir-before-locale-check | 2 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-020 | 1 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-090 | 1 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-099 | 1 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
| BL-100 | 1 | 历史/旧总表；按 git 历史或 PR 查，不新建同号 |
