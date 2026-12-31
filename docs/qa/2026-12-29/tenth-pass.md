# Molis Work 第十轮委托验收进度

2026-12-29 暂停。沿用[第九轮](../2026-12-28/ninth-pass.md)的编号，复核范围为 41 项，其中 7 项优先代验。下表按实际进度记录。原条目尚有验收条件未满足，暂停时均保留。代验人是 Codex。

## 暂停位置

- [#4613](https://github.com/molis-ai/molis-work/pull/4613) 已合入，上轮三项已从主线移除。隔离版 macOS App 基于 `ebc5d349db`。登录使用本机测试服务。没有访问日常 Home、写入系统剪贴板或登录生产环境。
- 本轮 132 个不同测试文件有结果，按每个文件最后一次运行计，127 个通过，5 个未通过。另有 20 个桌面相关单元文件和 11 个浏览器文件尚未启动。复测跨数次本地构建，数字不能作为单一版本的全量结果。下表的文件数按事项关联，存在重复。
- 记忆右栏和风险插件已有本地修改。记忆页 16 项、风险插件 20 项单元及 3 项浏览器回归已通过。预装插件已重新生成。原生包仍为改动前的版本，暂停时已退出。未执行本轮 T1、CI 或合并。
- 暂停前最后核对的远端主线为 `980f15eb26`，已包括风险右栏、项目首页和设置入口的新改动。恢复时先核实最新主线，整合本地修复，再重新构建签名隔离包。从实际 App 复核记忆、风险、首页、登录与设置返回。

## 需先复查的失败

| 测试文件 | 观察结果 |
| --- | --- |
| [images-actions](../../../tests/images-actions.e2e.test.ts) | 固定配方编辑首次未过，复跑时中英文的模型服务失效提示未过。 |
| [workbench-columns](../../../tests/workbench-columns.e2e.test.ts) | 两次停在工作流菜单的不同步骤。需复核菜单打开和选择操作。 |
| [settings-return-trips](../../../tests/settings-return-trips.e2e.test.ts) | 日程进入模型设置后返回草稿，浏览器清理失败。 |
| [plugin-place-key](../../../tests/plugin-place-key.e2e.test.ts) | 移走最后一个标签页后检查项目首页读取次数时，浏览器清理失败。 |
| [notification-tab-name](../../../tests/notification-tab-name.e2e.test.ts) | 从通知打开改名后的 Coding 会话，等待新标题超时。 |

另有一条历史场景待复查。双窗口待办合并的 12 种组合通过。模拟另一个窗口已删除记录时，没有观察到预期的拒绝响应。最后一次补测排队时暂停。这条外部脚本单独记账。检查器按[决定 88](../../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-88)及原 PA-41（`tests/write-checkers-settings-http.test.ts`，已随 `#4151` 退役并由 [security-invariants-checks-http](../../../tests/security-invariants-checks-http.test.ts) 承接）验最后一次保存，保留原规则。

## 逐项记录

“通过、失败、未跑”只统计该项对应的仓库测试文件。原生操作、补充浏览器场景和历史核对另记。编号跳过前几轮已经移除的事项。


### 优先代验的 7 项

| 编号 | 事项 | 通过 / 失败 / 未跑 | 本轮实际进度 | 剩余条件 |
| --- | --- | --- | --- | --- |
| 1 | [BL-b34-sessions-acceptance](../../../specs/backlog/BL-b34-sessions-acceptance.md) · 外部工具的真实会话历史 | 7 / 0 / 0 | 在隔离目录导入不同工具的会话，核对会话归属、离线读取、跟进与归档后的文件状态。 | 实际工具积累的历史和跨日增量未覆盖。应用内创建的 Coding 会话不能证明外部导入效果。 |
| 2 | [BL-batch27-acceptance](../../../specs/backlog/BL-batch27-acceptance.md) · 项目选择、审批卡与窄窗设置 | 13 / 0 / 0 | 复查项目搜索、插件重装和表单。中英文、深浅色、三档宽度逐组核对数据表、演示稿、时间轴、订阅、收件箱和提醒规则。文档查找栏不遮住标签，替换后重开能读到新正文。 检查器在 15 组窗口中按最后一次提交保存，非法程序名会被拒绝。待办两窗同时改动的 12 组均保留了冲突行和另一标题。 | 一窗删除待办、另一窗继续编辑时，未捕获预期的 404。需确认删除与保存的先后顺序，检查未保存草稿和相邻待办。 |
| 3 | [BL-dialog-36a3-acceptance](../../../specs/backlog/BL-dialog-36a3-acceptance.md) · 对话栏、动效和位置恢复 | 6 / 0 / 0 | 主菜单选事项，打开一条计划事件，输入草稿并反向选中三字。切走、切回、刷新后均保留选区。开启减少动态效果后，明暗两组的五个停留点都没有未结束的动画。 | 现行切换要三步，旧原型是一步。还需对照十条动线，检查切换过程中打断动画的效果。 |
| 5 | [BL-surface-home-acceptance](../../../specs/backlog/BL-surface-home-acceptance.md) · 四个插件的首页卡片 | 11 / 0 / 0 | 同一首页加载目标、收件箱、Coding 和订阅。逐个令来源不可读再重试。速览关闭后，迟到的重试结果没有打断首页编辑。 | 同一条记录在四个入口间连续操作、展开时撤权及读屏反馈仍待查。 |
| 6 | [BL-work-records-acceptance](../../../specs/backlog/BL-work-records-acceptance.md) · 工作记录、预览和清理 | 4 / 0 / 0 | 进入保留与清理、占用等页面，检查暂停、恢复、保留期限变短时的取消与确认，以及容量不足提醒。 | 还需连续多天的记录，以及助理实际引用这些记录前后的结果。 |
| 7 | [BL-b37-generated-home-mainline-acceptance](../../../specs/backlog/BL-b37-generated-home-mainline-acceptance.md) · 生成首页与事项工作台 | 9 / 0 / 0 | 用受控的建议，逐次核对放弃、排除一项后应用、撤销、重做和恢复默认后的存储结果。另看事项排序、资料和全部事项。 | MLN-20 仍要求在真实项目中用三到五件事连续工作一天。 |
| 8 | [BL-memory-own-app-walkthrough](../../../specs/backlog/BL-memory-own-app-walkthrough.md) · 正式安装版的记忆功能试用 | 6 / 0 / 0 | 原生窗口在两个项目搜同一句话。分别只看到入场时间和展台高度，切到个人范围另有两条。打开管理页复现英文选项截断。 修复后，隔离浏览器中英日、深浅色、三档宽度的 18 组均无横向滚动。 | 修复尚未装入新签名包。先在新包打开长项目名并改保留期，正式安装版和日常资料的效果仍未验证。 |

### 其余 34 项

| 编号 | 事项 | 通过 / 失败 / 未跑 | 本轮实际进度 | 剩余条件 |
| --- | --- | --- | --- | --- |
| 9 | [BL-003](../../../specs/backlog/BL-003.md) · 从消息创建待办、完成和重开 | 7 / 0 / 0 | 从消息及选区创建待办，核对回到原消息、完成、重开与等待他人时的状态。 两个窗口同时编辑，12 组均保留冲突的双方内容。 | 先复查另一窗口已删除该待办时的草稿保护，再核对不同角色的真实使用。 |
| 10 | [BL-006](../../../specs/backlog/BL-006.md) · 选中文字后的推荐操作 | 2 / 0 / 0 | 在选区打开创建面板，核对预填原文、缺项确认及取消后没有误创建。 | 真实模型对多个来源应用的推荐顺序与重试仍待查。 |
| 11 | [BL-011](../../../specs/backlog/BL-011.md) · 从订阅消息写入文稿 | 7 / 0 / 0 | 将测试订阅消息转入收件箱，核对生成文档时的引用、失败后保留请求与重试。 | 真实订阅到达及实际助理写稿仍未验证。 |
| 12 | [BL-012](../../../specs/backlog/BL-012.md) · 首次带入来源与授权 | 3 / 0 / 0 | 走首次引导。核对来源选择、已有内容和连接取消后的返回。 | 仍需服务方测试账号完成授权和首次同步。 |
| 13 | [BL-013](../../../specs/backlog/BL-013.md) · 项目讨论、重试与多人权限 | 7 / 0 / 0 | 隔离 Mac 的项目主讨论中保存入场结论，展开依据回到原话。开公开话题并重启，消息、结论和话题都在。切到个人讨论记下展证提醒，未混入项目内容。 补走「周五发布说明」，开话题、附复测记录、分享结论、从事项查回两条依据，原文保持不变。 | 本地核心流程已代验。IM-13 的真机软键盘、读屏未完成。团队可见范围和多人恢复按 SRV-4-1、SRV-6-A/C 另验。 |
| 14 | [BL-109](../../../specs/backlog/BL-109.md) · 原生窗口输入和首屏性能 | 3 / 0 / 0 | 隔离项目创建 180 条有运行时标识的 Coding 会话。目录找到第 001 条，写草稿，离开后再打开仍能看见原文。 | 样本只有会话和标题。还缺长对话正文下的输入与首屏对照，以及完整视觉走查。 |
| 15 | [BL-953](../../../specs/backlog/BL-953.md) · 输入、附件与代码差异 | 2 / 0 / 0 | 复查代码对比的版本、长文件定位、布局切换和回到原件，检查暂存与批准的范围。 | 实际三处输入框拖放、缩放和系统复制仍需连贯验证。 |
| 16 | [BL-b108-acceptance](../../../specs/backlog/BL-b108-acceptance.md) · 个人空间和项目之间的数据隔离 | 3 / 1 / 0 | 核对个人快速记录、跨项目授权和图片任务中断后的恢复。另在原生窗口切项目检查记忆和讨论的范围。 | 图片页首次卡在固定配方编辑，复跑卡在模型服务失效后的提示。仍需核对关闭项目后的到点提醒、图片服务与日报。 |
| 17 | [BL-b119-2-acceptance](../../../specs/backlog/BL-b119-2-acceptance.md) · 从选区或自然语言创建待办和日程 | 2 / 0 / 0 | 选取原文创建待办和日程，检查目标位置、必需字段和输入保留。 | 自然语言补标题、日期和排序需要真实模型。 |
| 18 | [BL-b127-2-acceptance](../../../specs/backlog/BL-b127-2-acceptance.md) · 语言切换和多轮改写 | 2 / 0 / 0 | 检查回复语言选择和 Coding 对话的语言传递。 | 需在真实模型下跨中英日多个入口连续改写。 |
| 19 | [BL-b17-risk-acceptance](../../../specs/backlog/BL-b17-risk-acceptance.md) · 风险侧栏与来源 | 3 / 0 / 0 | 未装目标插件的项目里记录报关延误，展开侧栏、改处置、刷新简报、关闭再重开。中断三种读取可就地重试。两次定时复查各打开各自的对话。 两轮用了受控答复，定时触发、打开原对话和处置保存走实际服务。 | 修复已在重建的预装插件中验证，尚未打进新签名 App。复核新版风险右栏、两轮对话入口和读取重试后再清。 |
| 20 | [BL-b19-work-brief-acceptance](../../../specs/backlog/BL-b19-work-brief-acceptance.md) · 工作简报与引用来源 | 4 / 0 / 0 | 更新风险后刷新简报，首页摘要与引用随之改变。复查编辑、版本切换、来源和草稿。 | 仍缺逐处取舍提案、个人与项目切换，以及执行中取消后跨版本回查和清除。 |
| 21 | [BL-b32-acceptance](../../../specs/backlog/BL-b32-acceptance.md) · 事项、工作台与交办 | 2 / 0 / 0 | 从当前事项打开事件和对话，核对标题栏、草稿、任务状态和待回复的提示。 | 交办到真实执行、被打断后接续，以及旧动线和当前布局的逐条对照仍未完成。 |
| 22 | [BL-b35-acceptance](../../../specs/backlog/BL-b35-acceptance.md) · 首次导入外部会话 | 4 / 0 / 0 | 用隔离会话核对引导来源、权限未开、已有会话与跟进到 Coding。 | 需实际外部工具的首次导入、后续增量及权限恢复。 |
| 23 | [BL-b41-acceptance](../../../specs/backlog/BL-b41-acceptance.md) · 技能选择、重新生成与保存 | 1 / 0 / 0 | 检查选用的技能、自动选用标记和重新选择入口。 | 同一轮真实回复上替换技能、临时不用和失败后继续仍待查。 |
| 25 | [BL-b59-subtask-acceptance](../../../specs/backlog/BL-b59-subtask-acceptance.md) · 助理与 Coding 派发子任务 | 2 / 0 / 0 | 分别看助理和 Coding 的子任务入口、结果回到父任务和输入框。 | 还需真实模型从两个入口实际派发和追问。 |
| 26 | [BL-b91-4-acceptance](../../../specs/backlog/BL-b91-4-acceptance.md) · Coding 多轮任务与引用 | 2 / 0 / 0 | 检查 Coding 的引用来源、材料归属和多轮展示。 | 需要真实多轮任务、触屏返回和初次阅读时间。 |
| 27 | [BL-batch33-acceptance](../../../specs/backlog/BL-batch33-acceptance.md) · Coding 中断与资料恢复 | 2 / 0 / 0 | 在恢复用例中检查中断的会话、重复材料和历史读取失败。 | 实际编程任务运行中退出后，资料失效切换与再次接续仍待查。 |
| 28 | [BL-draft-return-acceptance](../../../specs/backlog/BL-draft-return-acceptance.md) · 从设置返回原任务 | 5 / 1 / 0 | 从隔离包的订阅内容进入设置，切换语言，打开工作记录，再回到原文和未发送草稿。另查分屏返回的目标。 | 日程从模型设置返回草稿的用例清理失败。仍需逐入口复核返回目标及关闭原生窗口后的接续。 |
| 29 | [BL-unified-input-acceptance](../../../specs/backlog/BL-unified-input-acceptance.md) · 统一输入、语音与权限 | 2 / 0 / 0 | 核对语音入口、输入框状态、菜单和草稿保护。 | 未实际录音、切换麦克风授权或调出手机软键盘。 |
| 30 | [BL-unified-input-coding-acceptance](../../../specs/backlog/BL-unified-input-coding-acceptance.md) · Coding 输入框与模型切换 | 2 / 0 / 0 | 在原生窗口切换 Coding 会话和项目首页，返回后还保留未发送输入。另查排队时的输入。 | 缺真实任务运行中换模型、切思考力度和中断后接续。 |
| 31 | [BL-webkit-390px-spotchecks](../../../specs/backlog/BL-webkit-390px-spotchecks.md) · WebKit 窄窗和辅助功能 | 2 / 0 / 0 | 核对当前工作台与设置页的窄窗行为。 | 当前 Mac 不能覆盖指定的旧版 WebKit。仍需该版本的 390 像素窗口与 VoiceOver。 |
| 32 | [BL-workbench-navigation-acceptance](../../../specs/backlog/BL-workbench-navigation-acceptance.md) · 页面导航、标签切换和分屏 | 4 / 2 / 0 | 工作台打开文档长标题和右侧文件，切换项目菜单与标签。中英文、深浅色、五档宽度逐组测量。记录消失、启动失败和卸载分别有提示，插件菜单与新增页均能看到琥珀色标记。 窄窗的长标题省略后，悬停和无障碍名称完整。 | 分屏移走最后一个标签、从旧通知打开改名后的会话、同时打开两侧栏时的工作流菜单仍需复测。 |
| 33 | [BL-010](../../../specs/backlog/BL-010.md) · 从需求生成、修改和安装插件 | 0 / 0 / 3 | 本轮未启动对应的专项测试。 | 还需把真实需求交给模型，生成、修改、安装并重开同一作品。 |
| 34 | [BL-014](../../../specs/backlog/BL-014.md) · Shelf 系统划选与拖放 | 0 / 0 / 2 | 本轮未启动对应的专项测试。 | 跨应用系统划选、误触和 Finder 拖放还未完成。 |
| 35 | [BL-325](../../../specs/backlog/BL-325.md) · 应用内的电脑操作与接管 | 0 / 0 / 2 | 本轮未启动对应的专项测试。 | 尚未由产品连续操作其他应用二十步，未测试系统拒绝与人工接管。 |
| 36 | [BL-940](../../../specs/backlog/BL-940.md) · 打开、复制和拖出原生文件 | 0 / 0 / 3 | 本轮未启动对应的专项测试。 | 仍需系统复制后粘贴、拖到 Finder 并比对文件，未写系统剪贴板。 |
| 37 | [BL-988](../../../specs/backlog/BL-988.md) · 按历史提交补查回归测试 | [历史记录](../2026-12-26/historical-checks.md) | 对照前次逐提交清单。#1080 点名的七份测试在候选和合入版各通过 66 项，本轮没有重跑历史版本。 | #1076 的 84 份与 38 份手选文件仍缺完整对应表。#1080 其余 147 份没有补跑记录。 |
| 39 | [BL-b44c-acceptance](../../../specs/backlog/BL-b44c-acceptance.md) · 桌面热键、剪贴板和拖入 | 0 / 0 / 3 | 本轮未启动对应的专项测试。 | 全局热键、权限变化、跨应用拖放与剪贴板仍缺实机操作。 |
| 40 | [BL-016](../../../specs/backlog/BL-016.md) · 中文输入法与 VoiceOver | 0 / 0 / 2 | 在隔离 App 中输入了中文讨论、搜索和草稿。输入法专项未启动。 | 直接输入文字无法证明输入法候选、手机软键盘或读屏效果。 |
| 41 | [BL-929](../../../specs/backlog/BL-929.md) · 在日常环境中登录和使用 | 0 / 0 / 6 | 隔离包连接本机测试服务。四种宽度均见邮箱、短信、Google 和 GitHub 同排。搜索并打开展会项目。 账号专项回归尚未启动。 | 正式账号、日常安装环境和生产回调未验证。 |
| 42 | [BL-b124-2-acceptance](../../../specs/backlog/BL-b124-2-acceptance.md) · 真实服务账号连接与撤权 | 1 / 0 / 4 | 本轮只完成连接页面回归。连接替换、文档导入、账号和邮件专项未启动。 | 各真实服务的首次授权、撤权、重连及新附件仍待查。 |
| 43 | [BL-resident-runtime-acceptance](../../../specs/backlog/BL-resident-runtime-acceptance.md) · 休眠后处理错过的任务 | 0 / 0 / 3 | 本轮未启动对应的专项测试。 | 未让使用中的电脑合盖或修改开机设置，仍需睡过实际任务再核对补做与跳过。 |
| 44 | [BL-conversation-reading](../../../specs/backlog/BL-conversation-reading.md) · 同一轮对话的理解与阅读 | 1 / 0 / 4 | 本轮只完成 Coding 引用专项。三种对话阅读界面的对照和助理轮次专项未启动。 | 仍需陌生试用者五秒辨认、误点记录、真机触摸和读屏。 |

## 暂停时未启动的 31 份文件

以下清单保留恢复入口。已经结束的浏览器、App 和排队进程不需要再停止。

### 桌面相关单元（20）

- [plugin-studio-agent.test.ts](../../../tests/plugin-studio-agent.test.ts)
- [plugin-studio-settings.test.ts](../../../tests/plugin-studio-settings.test.ts)
- [shelf-origin-project-deleted.test.ts](../../../tests/shelf-origin-project-deleted.test.ts)
- [computer-use-task-done.test.ts](../../../tests/computer-use-task-done.test.ts)
- [computer-use-reliability.test.ts](../../../tests/computer-use-reliability.test.ts)
- [shelf-owner-files.test.ts](../../../tests/shelf-owner-files.test.ts)
- [shelf-current-format.test.ts](../../../tests/shelf-current-format.test.ts)
- [shelf-coding-results.test.ts](../../../tests/shelf-coding-results.test.ts)
- [pages-input-rules.test.ts](../../../tests/pages-input-rules.test.ts)
- [composer-rules.test.ts](../../../tests/composer-rules.test.ts)
- [account-refresh-pages.test.ts](../../../tests/account-refresh-pages.test.ts)
- [artifact-browser.test.ts](../../../tests/artifact-browser.test.ts)
- [connector-replacement.test.ts](../../../tests/connector-replacement.test.ts)
- [connector-document-import.test.ts](../../../tests/connector-document-import.test.ts)
- [connector-account-actions.test.ts](../../../tests/connector-account-actions.test.ts)
- [gmail-mail-content.test.ts](../../../tests/gmail-mail-content.test.ts)
- [host-sleep.test.ts](../../../tests/host-sleep.test.ts)
- [web-resident-health.test.ts](../../../tests/web-resident-health.test.ts)
- [resident-management-actions.test.ts](../../../tests/resident-management-actions.test.ts)
- [conversation-reading.test.ts](../../../tests/conversation-reading.test.ts)

### 浏览器（11）

- [studio-qa-browser.e2e.test.ts](../../../tests/studio-qa-browser.e2e.test.ts)
- [context-carry-shelf.e2e.test.ts](../../../tests/context-carry-shelf.e2e.test.ts)
- [shelf-client-boundaries.e2e.test.ts](../../../tests/shelf-client-boundaries.e2e.test.ts)
- [security-invariants-plugin-terminals.e2e.test.ts](../../../tests/security-invariants-plugin-terminals.e2e.test.ts)
- [bl-product-followups.e2e.test.ts](../../../tests/bl-product-followups.e2e.test.ts)
- [account-registration.e2e.test.ts](../../../tests/account-registration.e2e.test.ts)
- [account-entry.e2e.test.ts](../../../tests/account-entry.e2e.test.ts)
- [account-cohort-ordering.e2e.test.ts](../../../tests/account-cohort-ordering.e2e.test.ts)
- [conversation-reading.e2e.test.ts](../../../tests/conversation-reading.e2e.test.ts)
- [assistant-turn-reading.e2e.test.ts](../../../tests/assistant-turn-reading.e2e.test.ts)
- [coding-round-reading.e2e.test.ts](../../../tests/coding-round-reading.e2e.test.ts)
