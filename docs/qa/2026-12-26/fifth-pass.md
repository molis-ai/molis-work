# 2026-12-26 · 第五轮委托验收

[第四轮](fourth-pass.md)和此前的清理已随 [#4164](https://github.com/molis-ai/molis-work/pull/4164) 合入。对照提交 `59dc91def9` 与其直接父提交，本次移出的 30 项均有[移除记录](../../backlog-removed.md)。其中 24 项通过委托验收、3 项属于历史结项、3 项由后续要求替换。主线索引共 294 项。以下 58 个编号逐项核对，保留原单及本人确认要求。

## 隔离版实测

使用 macOS 桌面版、独立 Home 和本机测试账号。项目、报价和消息均为示例，没有访问日常 Home、系统剪贴板或真实服务账号。首轮定向回归基于 `ef5a46632d`。首次设置和跨插件实操使用 `85df903a41`。最终应用按 `0cd337c03d` 在独立工作树重新构建并签名。启动时核对包内提交号，锁屏后只读检查隔离项目，确认原消息、已读状态、未完成的待办和唯一来源仍在。未重跑最后一版的桌面点击流程。

- **个人空间**。曾在首次设置选择「写代码」后关窗。原来重启后点继续会[回到语言页](qa5-resume-old.png)。现在从[个人空间](qa5-resume-card.png)点「继续设置」，[直接恢复到确认页](qa5-resume-fixed.png)，保留项目名、默认文件夹和首条消息。未提交模型请求。
- **跨插件操作**。从[冬季采购首页](qa5-project-home.png)打开[订阅原文](qa5-feed.png)，核对「已加入收件箱」。回首页打开[同一条收件记录](qa5-inbox.png)，点击「转为待办」后从回执打开[待办详情](qa5-todo.png)。标题与消息一致，只有一条来源。点来源回到原收件箱标签。打开 Coding，确认未选模型时能看见提示和输入区。
- **待复核**。首次打开示例项目出现一次「暂时无法读取账号状态」，点「重试」后恢复。仅观察到这次本地现象，无法认定与正式环境的 403 同源。
- **正式环境**。此前查询登录方式返回 `403 POLICY_MISMATCH`，尚未核实具体配置。按要求只准备本地检查、受条件限制的补登记和复验脚本。模拟响应和内存数据库分别测试 4 与 18 个场景。未登录 Cloudflare，未读写生产库，未部署。

## 工程复验

插件浏览器包从 4,080,952 降至 3,924,637 字节，原上限 3,950,000 字节。107 个资源的六项检查均通过。20 个内置客户端可在未挂载页面时加载。目标页在中、英、日三种语言下分别检查 1440、1024、390 像素的操作文字、纯文本、转义和列表。

按每个文件最后一轮汇总，67 个定向测试文件均通过。`remaining-forms-viewport.e2e` 的 1024 像素用例曾两次超过 60 秒。另从工作视图直达的两次诊断也曾超时。最终构建中，原文件的 1024 和 390 像素用例在原 60 秒限制内分别用时 17.4 和 12.0 秒，均核对到最后刷新。超时原因尚未确定。

首次 CI 发现翻译检查需要在编译前加载 SDK。在无 dist 目录复现 11 处私有导入无法解析后，修复源码路径。再将三个插件的文案转发改为直接引用，检查器仍能识别原来 257 个调用。最终构建、资源和本地健康检查通过。插件加载、收件箱联动和文案引用 56 个用例重跑通过。包边界、lint、敏感信息、需求引用及四组测试类型已在本轮分别通过，未在每次调整后全部重跑。

本机 `pnpm t1` 完成构建后，受影响的 571 个测试文件按两路并行预估 98 分钟，超过 30 分钟运行限制。未绕过限制，未在本机跑 T2。下表引用的文件只为列明的局部行为提供证据。首次设置及 Web 用例仅选跑相关场景。

## 逐项记录

| 原单 | 本次核对 | 尚缺的证据 | 对应测试 |
| --- | --- | --- | --- |
| [BL-003](../../../specs/backlog/BL-003.md) · Todo 待办闭环 | 桌面版把收件箱里的报价转为待办，点回执打开，看到「已保存」「待处理」和 1 个来源。点来源回到原收件记录。重启后只读核对隔离数据，待办和来源均保留。 | 用两种角色整理同一份真实材料，追到工作完成。 | [todo-from-inbox](../../../tests/todo-from-inbox.test.ts)、[todo-organize](../../../tests/todo-organize.test.ts) |
| [BL-006](../../../specs/backlog/BL-006.md) · 选区推荐与情境操作 | 检查选区操作菜单和按顺序排列的建议。没有连接真实模型。 | 用真实模型核对多个来源应用的推荐排序、取消与重试。 | [contextual-interaction](../../../tests/contextual-interaction.test.ts) |
| [BL-011](../../../specs/backlog/BL-011.md) · 从 Feed 到 Inbox，再写入 Pages | 桌面版打开一条测试订阅，看到了原文和「已加入收件箱」。回到项目，从收件箱打开同一条，来源显示「研究库」。修复页面挂载前导入报错后，订阅、收件箱和文档联动回归 17/17 通过。 | 接真实订阅，等新消息到达后由实际助理写稿并核对来源。 | [feed-inbox-pages-loop](../../../tests/feed-inbox-pages-loop.test.ts) |
| [BL-012](../../../specs/backlog/BL-012.md) · 首次带入来源与授权 | 用测试材料检查导入中途失败后能否继续，保留已经修改的资料。 | 外部服务首次授权、取消与首次同步仍需测试账号。 | [context-onboarding](../../../tests/context-onboarding.test.ts) |
| [BL-013](../../../specs/backlog/BL-013.md) · 项目讨论、重试与多人权限 | 核对讨论对象的顺序、归属和展示范围。 | 跨设备多人断线重连、共享边界和结论回查仍待实测。 | [security-invariants-im-discussion-surfaces](../../../tests/security-invariants-im-discussion-surfaces.test.ts) |
| [BL-1057](sixth-pass.md) · 生成插件的原处连接卡 | 检查插件声明的连接目标和实际安装范围。现行创作台生成物仍待核对。 | 需要按现行插件合同生成并安装一个样例，重复取消、失败重试及仅提交一次。 | [security-invariants-connection-card](../../../tests/security-invariants-connection-card.test.ts) |
| [BL-109](../../../specs/backlog/BL-109.md) · 原生窗口与首屏性能 | 桌面版重启后保留外观和速记去向。首次进示例项目时提示暂时无法读取账号状态，点重试后恢复，原因未确定。另测目录与导航。 | 慢导入过程中连续输入、返回 Coding 目录及大量历史下的实测。 | [workbench-frame.e2e](../../../tests/workbench-frame.e2e.test.ts) |
| [BL-953](../../../specs/backlog/BL-953.md) · 输入、附件与代码差异 | 核对长标题文件和引用资料能否传到 Coding。 | 三处输入框拖放及大规模代码差异的缩放、复制与定位恢复。 | [coding-composer-materials](../../../tests/coding-composer-materials.test.ts) |
| [BL-b108-acceptance](../../../specs/backlog/BL-b108-acceptance.md) · 个人空间与多项目隔离 | 离线个人空间的两条速记分别存进 Jelly 和灵光。建了三个示例项目，从项目选择页进入冬季采购。 | 跨项目提醒、日报、图片服务中断和各项目总览组合。 | [personal-space-jot.e2e](../../../tests/personal-space-jot.e2e.test.ts) |
| [BL-b111-3a-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b111-3a-acceptance.md) · 个人空间、发布与市场 | 隔离 App 中先把速记存到 Jelly，再切到灵光，从侧栏读回第二条。中断「写代码」设置并重启，修复前会从语言页重来。修复后从个人空间点「继续设置」，直接回到第 7 步，原项目名、默认目录和首条消息均保留。 | 在桌面把文稿与表格一起发布，换版、撤销、撤回后核对另存副本和市场分组。 | [personal-space-jot.e2e](../../../tests/personal-space-jot.e2e.test.ts)、[published-copies.e2e](../../../tests/published-copies.e2e.test.ts)、[publishing.e2e](../../../tests/publishing.e2e.test.ts)、[onboarding-journey.e2e](../../../tests/onboarding-journey.e2e.test.ts)、[web](../../../tests/web.test.ts) |
| [BL-b118-3-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b118-3-acceptance.md) · 首次选代码文件夹 | 实际重开桌面版核对「写代码」确认页的默认目录、项目名称、首条消息和所选插件。浏览器另测选择目录的归属，未创建真实编程任务。 | 需在选中的目录执行首个真实编程任务并核对落盘路径。 | [coding-onboarding-take](../../../tests/coding-onboarding-take.test.ts)、[onboarding-journey.e2e](../../../tests/onboarding-journey.e2e.test.ts) |
| [BL-b119-2-acceptance](../../../specs/backlog/BL-b119-2-acceptance.md) · 从选区或自然语言创建 | 在测试浏览器中从选区创建，核对单目标、多目标、材料和不同语言。 | 用自然语言实际生成标题、到期日，检查排序和补充信息。 | [contextual-make.e2e](../../../tests/contextual-make.e2e.test.ts) |
| [BL-b127-2-acceptance](../../../specs/backlog/BL-b127-2-acceptance.md) · 语言切换和多轮改写 | 在三个宽度打开中文、英文和日文目标页，检查按钮文字、转义和列表。模型多轮改写另验。 | 真实多轮改写及不同入口的语言纠偏。 | [workbench-language.e2e](../../../tests/workbench-language.e2e.test.ts) |
| [BL-b16-appearance-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b16-appearance-acceptance.md) · 外观设置、首屏与组件板 | 桌面版从英文切到中文、选择深色，两次重启后选择保留。另检验外观快照。 | 系统菜单、窗口恢复、首帧时序和 Folio 的最终观感。 | [appearance-home-snapshot](../../../tests/appearance-home-snapshot.test.ts) |
| [BL-b17-risk-acceptance](../../../specs/backlog/BL-b17-risk-acceptance.md) · 风险侧栏与来源 | 检查侧栏打开、编辑已保存的风险和展开成整页。 | 用有真实风险的项目观察处置后简报更新，以及来源失效后的处理。 | [risk-plugin.e2e](../../../tests/risk-plugin.e2e.test.ts) |
| [BL-b19-work-brief-acceptance](../../../specs/backlog/BL-b19-work-brief-acceptance.md) · 工作简报与依据 | 在简报里切换章节和版本，检查草稿是否保留。 | 真实来源逐句核对、改写和提案采纳。 | [work-brief.e2e](../../../tests/work-brief.e2e.test.ts) |
| [BL-b32-acceptance](../../../specs/backlog/BL-b32-acceptance.md) · 事项、工作台与交办 | 检查真实事件卡的提案、操作和回到原事项的路径。 | 在不同入口交办同一事项，完成后检查结果回流与逐项认可。 | [work-line-event-tab.e2e](../../../tests/work-line-event-tab.e2e.test.ts) |
| [BL-b34-sessions-acceptance](../../../specs/backlog/BL-b34-sessions-acceptance.md) · 外部工具的真实会话历史 | 用隔离的历史记录测试选择范围和内容变化后的处理，没有读取日常 Home。 | 要求在日常 Home 和实际外部工具会话上复核，本轮未读取。 | [context-onboarding-sessions](../../../tests/context-onboarding-sessions.test.ts) |
| [BL-b35-acceptance](../../../specs/backlog/BL-b35-acceptance.md) · 外部会话导入引导 | 检查混合工作目录和历史资料的引导，使用测试用资料。 | 真实工具历史的新旧项目首次导入、增量续读、权限变化和初始化。 | [context-onboarding-batch33](../../../tests/context-onboarding-batch33.test.ts) |
| [BL-b36-roles-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b36-roles-acceptance.md) · 角色设置、生效与恢复 | 复测新一轮启动期间改选角色的生效时机。原单的视觉确认仍保留。 | 仅剩 ROLE-14 本人看实物确认界面。新任务使用测试模型，已验角色选择与传入，未评价真实模型输出。 | [coding-picked-role](../../../tests/coding-picked-role.test.ts) |
| [BL-b40-governance-help-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b40-governance-help-acceptance.md) · 按需帮助与治理事项 | 复测帮助提示的可见性与隐藏页优先级。治理各入口尚未全部实操。 | 四项治理入口和其他插件按需帮助仍需逐页实操。 | [on-demand-help-nux](../../../tests/on-demand-help-nux.test.ts) |
| [BL-b41-acceptance](../../../specs/backlog/BL-b41-acceptance.md) · 技能选择、重新生成与保存 | 检查技能调用的事件、绑定和恢复。未连接真实模型重做同一回复。 | 在同一条模型回复上换技能重做、本次不用和失败续做。 | [runtime-skill-flow](../../../tests/runtime-skill-flow.test.ts) |
| [BL-b47-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b47-acceptance.md) · 插件创作、安装、升级和恢复 | 核对替换包显示发布者变化与信任信息。 | 创作台到正式安装、损包修复、撤销信任、不同发布者同编号及设置导入需连走。 | [plugin-trust-view](../../../tests/plugin-trust-view.test.ts) |
| [BL-b58-subtask-acceptance](../../../specs/backlog/BL-b58-subtask-acceptance.md) · 子任务对话与审批返回 | 测试父任务恢复后如何接收已暂停子任务的原回答。 | 真实父子与兄弟对话间的阅读位置、结果未知后续处理。 | [assistant-subtasks.e2e](../../../tests/assistant-subtasks.e2e.test.ts) |
| [BL-b59-subtask-acceptance](../../../specs/backlog/BL-b59-subtask-acceptance.md) · 助理与 Coding 的真实子任务 | 测试从保存的编程会话进入子任务并返回。未使用联网模型派发。 | 需要由真实模型从两个入口分别派发并跟进。 | [coding-subtask-page.e2e](../../../tests/coding-subtask-page.e2e.test.ts) |
| [BL-b91-0b-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b91-0b-acceptance.md) · 四套外观与共享交互 | 检查主页面、侧栏重新渲染时的语言与阅读位置。 | 四套外观下的全部设置、共用控件及真实触屏。 | [home-plugin-locale](../../../tests/home-plugin-locale.test.ts) |
| [BL-b91-4-acceptance](../../../specs/backlog/BL-b91-4-acceptance.md) · Coding 多轮任务与引用 | 桌面版进入 Coding 后看到默认位置、示例任务和选择模型提示。另测长标题和已选材料传入编程对话。 | 真实多轮 Coding 的引用残留、触控及首次理解时间。 | [coding-composer-materials](../../../tests/coding-composer-materials.test.ts) |
| [BL-batch27-acceptance](../../../specs/backlog/BL-batch27-acceptance.md) · 项目选择、审批卡与窄窗设置 | 桌面版在项目选择页同时列出个人空间和三个独立示例项目。另测浏览器上传延迟和目标变化时的处理。 | 共享问卷窄卡、损包设置页及同批所有入口的双语、主题、宽度组合。 | [workbench-browser-targets.e2e](../../../tests/workbench-browser-targets.e2e.test.ts) |
| [BL-batch33-acceptance](../../../specs/backlog/BL-batch33-acceptance.md) · Coding 中断与资料恢复 | 检验后台读取失败时是否保留上次真实命令结果。 | 在真实编程任务中途退出，重开后核对失效资料与归属。 | [coding-runtime-regressions](../../../tests/coding-runtime-regressions.test.ts) |
| [BL-dialog-36a3-acceptance](../../../specs/backlog/BL-dialog-36a3-acceptance.md) · 对话栏、动效和位置恢复 | 检查共享动效定义。未据此判定交互动效本人验收通过。 | 原型十条路径的逐步计数、阅读位置及真实动效。 | [one-motion](../../../tests/one-motion.test.ts) |
| [BL-draft-return-acceptance](../../../specs/backlog/BL-draft-return-acceptance.md) · 从设置返回原任务 | 检查携带草稿和步骤从设置返回，以及重开设置页的路径。 | 关闭原生窗口后重进以及分屏草稿与配置失败的连续组合。 | [settings-return-trips.e2e](../../../tests/settings-return-trips.e2e.test.ts) |
| [BL-home-36a6-acceptance](../../../specs/backlog/BL-home-36a6-acceptance.md) · 首页五组内容和异常状态 | 实测普通项目主页从「下一步」分别打开订阅和收件箱里的同一条消息，核对最近、收件箱及依据。另测插件内容展开。 | 旧方案的独立目标段和现行入口不同，需与第 121 批统一结论，不在这里改布局。 | [home-plugin-rows.e2e](../../../tests/home-plugin-rows.e2e.test.ts) |
| [BL-materials-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-materials-acceptance.md) · 资料预览、选择和往返 | 检验助理选择资料时遇到符号读取失败的处理。 | 从任务、Coding 文件和差异页分别打开资料后回到原位置。 | [assistant-composer-materials](../../../tests/assistant-composer-materials.test.ts) |
| [BL-skill-packs-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-skill-packs-acceptance.md) · 技能包导入和独立启停 | 复测首次导入、重新选择和取消时的预览提示，以及技能导入限制。 | 实际撤销发布者、卸载后的提示和宽屏保存后的键盘焦点。 | [settings-skills-client](../../../tests/settings-skills-client.test.ts)、[security-invariants-skill-import](../../../tests/security-invariants-skill-import.test.ts) |
| [BL-surface-home-acceptance](../../../specs/backlog/BL-surface-home-acceptance.md) · 四个插件的首页卡片 | 在有实际测试数据的普通项目中核对收件箱卡片、来源和打开入口。另测插件首页的行数与展开状态。 | Goals 与 Coding 有内容的四卡同屏、跨入口显示和完整故障重试矩阵。 | [home-plugin-rows.e2e](../../../tests/home-plugin-rows.e2e.test.ts) |
| [BL-unified-input-acceptance](../../../specs/backlog/BL-unified-input-acceptance.md) · 统一输入、语音与权限 | 在测试环境下检查首次语音说明、录音状态和交给输入框的内容。 | 需要真实录音、麦克风拒绝、中文输入法组词与软键盘。 | [voice-composer.e2e](../../../tests/voice-composer.e2e.test.ts) |
| [BL-unified-input-coding-acceptance](../../../specs/backlog/BL-unified-input-coding-acceptance.md) · Coding 输入框与模型切换 | 验证运行信息的读取失败及恢复。仍缺真实编程时的切换体验。 | 运行中换模型与思考力度、中断再续做的真实输入。 | [coding-runtime-regressions](../../../tests/coding-runtime-regressions.test.ts) |
| [BL-webkit-390px-spotchecks](../../../specs/backlog/BL-webkit-390px-spotchecks.md) · WebKit 窄窗与辅助功能 | 独立浏览器在 1024 和 390 像素分别核对关系创建、失败重试、取消、停用及刷新，最终构建用时 17.4 和 12.0 秒。此前有超时，未据此认定旧版 WebKit 或 VoiceOver 通过。 | 还需旧版 macOS、真实 VoiceOver、长对话和软键盘。 | [remaining-forms-viewport.e2e](../../../tests/remaining-forms-viewport.e2e.test.ts) |
| [BL-work-records-acceptance](../../../specs/backlog/BL-work-records-acceptance.md) · 工作记录、预览和清理 | 检查不同记录类型的标识与展示。本轮未清除日常记录。 | 在真实多日工作记录中核对每类对象、暂停及恢复，未清除个人记录。 | [work-records-board](../../../tests/work-records-board.test.ts) |
| [BL-workbench-navigation-acceptance](../../../specs/backlog/BL-workbench-navigation-acceptance.md) · 导航、标签与分屏 | 从项目主页依次打开订阅、收件箱、待办与 Coding。点击待办来源会选回已打开的收件箱标签。另测拖动最后一个标签与分屏。 | 触屏和多种真机窗口尺寸下的完整回焦路径。 | [tab-split-drop.e2e](../../../tests/tab-split-drop.e2e.test.ts) |
| [BL-005](sixth-pass.md) · 记忆的生效、纠错与遗忘 | 用隔离数据复测记忆保留时间和删除申请的管理状态。 | 真实多轮纠错、停用、重启再问。 | [memory-retention-roundtrip](../../../tests/memory-retention-roundtrip.test.ts)、[memory-management-forgetting](../../../tests/memory-management-forgetting.test.ts) |
| [BL-010](../../../specs/backlog/BL-010.md) · 创作台的完整实际场景 | 用样例验证切换空间、依赖启用和安装范围。 | 用真实需求从生成开始，连续修改、安装并重开作品。 | [plugin-install-review.e2e](../../../tests/plugin-install-review.e2e.test.ts) |
| [BL-014](../../../specs/backlog/BL-014.md) · Shelf 系统划选与拖放 | 检查从置物架把文件与图片交给助理的路径。 | 从 Finder 跨窗拖放及其他应用划选时的误触情况。 | [context-carry-shelf](../../../tests/context-carry-shelf.test.ts) |
| [BL-325](../../../specs/backlog/BL-325.md) · 应用内的电脑操作与接管 | 检查电脑操作完成后任务如何记账，未接管用户桌面。 | 需要产品自身跨应用操作、人工接管和系统拒绝。 | [computer-use-task-done](../../../tests/computer-use-task-done.test.ts) |
| [BL-940](../../../specs/backlog/BL-940.md) · 原生文件打开、复制与拖出 | 复核置物架的副本、目录归属和文件读写。没有操作系统剪贴板。 | 仍需从 App 复制到系统并粘贴，拖到 Finder 后核对文件。未改写系统剪贴板。 | [shelf-owner-files](../../../tests/shelf-owner-files.test.ts) |
| [BL-988](../../../specs/backlog/BL-988.md) · 历史防腐清单的提交对照 | 再核对 #1076 原 PR 与 16 条讨论、#1051 的 5 条讨论。后一次 38 文件首轮 388/389，修正后另跑 17 条。没有发现两轮的完整文件对照。 | 尚缺 #1076 原 84 个文件和后 38 个文件的对应表、#1051 末次同步后的三文件对照，以及 #1080 等部分历史本机记录。 | [历史核对](historical-checks.md) |
| [BL-b103-acceptance](../../../specs/backlog/BL-b103-acceptance.md) · 项目休眠与唤醒 | 复测项目休眠、关闭等待及后台工作的防休眠条件。 | 需完整观测定时任务自动唤醒、实际运行时不睡以及同机速度对比。 | [project-scheduler-retry](../../../tests/project-scheduler-retry.test.ts)、[local-host-close](../../../tests/local-host-close.test.ts)、[security-invariants-activation-jobs](../../../tests/security-invariants-activation-jobs.test.ts) |
| [BL-b112-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b112-acceptance.md) · 日历实物与重复日程 | 检验日历视图切换、重开时的记录和日期计算。 | 在 App 逐视图改本次、以后和全部，补齐双主题、三语言及其他同批功能。 | [jelly-actions.e2e](../../../tests/jelly-actions.e2e.test.ts)、[jelly-calendar](../../../tests/jelly-calendar.test.ts) |
| [BL-b44c-acceptance](../../../specs/backlog/BL-b44c-acceptance.md) · 桌面热键、剪贴板和拖入 | 验证工作卡进入置物架后仍保有原内容，未触发用户系统快捷键。 | 全局热键、系统权限变化、其他应用剪贴板与跨窗拖入整条路径。 | [shelf-actions](../../../tests/shelf-actions.test.ts) |
| [BL-016](../../../specs/backlog/BL-016.md) · 中文输入法与 VoiceOver | 核对往输入框放入内容及撤销。仍缺输入法候选栏和读屏实测。 | 未验证真实中文输入法候选窗口、软键盘、VoiceOver。 | [composer-put](../../../tests/composer-put.test.ts) |
| [BL-929](../../../specs/backlog/BL-929.md) · 真实 Home 体验 | 独立账户测试确认登录页按服务端返回的方式展示。正式环境此前返回 403 POLICY_MISMATCH。本轮仅离线测试检查和补登记脚本，未登录或改动正式环境。 | 真实账号 OAuth、日常 Home 与原检查单中要求的本人使用。 | [account-entry.e2e](../../../tests/account-entry.e2e.test.ts) |
| [BL-999](sixth-pass.md) · 评论与大纲中的中文输入 | 两个宽度下的关系编辑器回归通过，仅能补充表单证据。程序化输入未覆盖真实中文输入法。 | 各字数上限附近实际用输入法跨过边界并提交，逐项核对评论、大纲、项目名和目标标题。 | [remaining-forms-viewport.e2e](../../../tests/remaining-forms-viewport.e2e.test.ts) |
| [BL-b124-2-acceptance](../../../specs/backlog/BL-b124-2-acceptance.md) · 真实服务账号连接与撤权 | 在隔离测试中验证拒绝、超时和授权结果的恢复。 | 需在获准的外部账号上做首次连接、撤权、重连和新邮件附件读取。 | [connector-authorization-recovery](../../../tests/connector-authorization-recovery.test.ts) |
| [BL-b37-generated-home-mainline-acceptance](../../../specs/backlog/BL-b37-generated-home-mainline-acceptance.md) · 生成首页与事项工作台 | 核对运行记录的发布者与内置入口归属，没有判定生成首页已经实际可用。 | 尚未逐项覆盖采用后的生成首页、横向对照、回退及应用实际窗口的 12 组外观。 | [home-runtime-trust-records](../../../tests/home-runtime-trust-records.test.ts) |
| [BL-memory-own-app-walkthrough](../../../specs/backlog/BL-memory-own-app-walkthrough.md) · 本人在日常应用中的体验 | 测试删除申请后的记忆管理页面。本人日常使用仍单独验收。 | 保留本人第 1 至 12 项的实测和判断，特别是第 9、10 项和第 12 项的第二个项目。 | [memory-management-forgetting](../../../tests/memory-management-forgetting.test.ts) |
| [BL-resident-runtime-acceptance](../../../specs/backlog/BL-resident-runtime-acceptance.md) · 休眠后处理错过的任务 | 复测驻留调度在重启和客户端更新后的状态，未让整机休眠。 | 没有让用户电脑合盖睡眠、改变登录启动或系统驻留设置。仍需整机睡醒、补做及跳过。 | [schedule-resident-runtime](../../../tests/schedule-resident-runtime.test.ts) |
| [BL-b124-7-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b124-7-acceptance.md) · 资料、工作流和评测试用 | 检查最近使用的资料和逐项运行工作流。仍缺外部服务与实际评测试用。 | 按原单保留完整试用和本人签认，真实外部服务沿用账号验收项。 | [material-recent-uses](../../../tests/material-recent-uses.test.ts)、[workflows-each.e2e](../../../tests/workflows-each.e2e.test.ts) |
| [BL-stf-real-page-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-stf-real-page-acceptance.md) · 页面间传递动效 | 检查工作台中起点或终点不在页面时的动效处理。 | 按原单保留本人对宽窄窗、明暗、中键后台标签与减少动态效果的实际观感。 | [spatial-transfer-shell.e2e](../../../tests/spatial-transfer-shell.e2e.test.ts) |
