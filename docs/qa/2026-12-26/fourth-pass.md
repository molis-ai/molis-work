# 2026-12-26 · 第四轮委托验收

[上一轮](third-pass.md)的 61 项中，53 项部分通过先逐项核对。3 项满足委托范围，1 项已由主线取消，原清单仍有 57 项。加上主线新增的空间动效，当前分支共 58 项待验收，Backlog 共 294 条。委托验收不代表本人签认或允许合并。

| 原范围 | 结果 |
| --- | --- |
| 53 项部分通过 | 3 项通过、1 项由主线取消、48 项部分通过、1 项功能复验通过后仍待本人看实物 |
| 其余 8 项 | 各自补查能独立验证的部分，保留 8 项 |
| 主线变化 | [#4134](https://github.com/molis-ai/molis-work/pull/4134) 按决定 126 移除 BL-b99-acceptance。新增 BL-stf-real-page-acceptance 另列 |

## 已通过与仍需确认

- **BL-004**。对照[归档验收 AC1–7](../../../specs/archive/work-placement/spec.md)，沿用导出和早期验收证据。本轮从系统文件框选入 TXT，在冬季采购创建文档，关联到展会安排，检查来源、权限和重试。修复可用操作被标为不可用、目标项目缺插件却提示源对象不能移动。实测[移到目标项目后的正文](https://github.com/molis-ai/molis-work/blob/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/qa/2026-12-26/placement-moved.png)。重启后从展会安排首页仍能定位。修复后的未启用提示另有自动化回归。
- **BL-400**。复核[成果定位归档](../../../specs/archive/artifact-positioning/spec.md)的 S1–S7、A1–A7 和 A4b，含原 1280 与 390 宽走查。本轮用工作台、侧栏和测试宿主复验。连续操作从已有两版计划的目标开始，交付终稿，把同一版作为第二个目标的输入。第二个目标只有终稿编号，「被谁引用」列出目标。移除输入后双方引用消失，第一目标的交付物与成果版本仍可读取。最后一段使用应用接口与页面渲染验证。
- **BL-sqlite-sqld11**。在本地用 macOS arm64、官方 Node 24.15.0 和 release 配置打出 Tauri App，通过本地签名验证。直接从包内调用存储驱动，内存数据库返回 3.51.3，与包内 Node 和插件审核常量一致。核对了[原打包要求](../../../specs/archive/sqlite-driver-switch/spec.md)。本轮只做本地打包冒烟，未签发、安装或发布正式版。
- **ROLE-14**。原件变更后两个项目分别保留或跟随，重开后检查默认成员。用可复现的测试模型启动助理、Coding 各一条新任务，核对请求中的角色指令与 Coding 冻结角色。修正组件板里来源列被挤成空框，检查[窄窗示例](https://github.com/molis-ai/molis-work/blob/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/qa/2026-12-26/role-source.png)。保留[第 36 批本人观感](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b36-roles-acceptance.md)。
- **BL-940**。预览原先遮住文件列表，也把本机文件操作挡住了。[修复后的预览](https://github.com/molis-ai/molis-work/blob/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/qa/2026-12-26/shelf-preview.png)可直接打开、复制文件。用系统文本编辑器核对打开的是置物架内的副本，原文件与副本正文一致。没有改写系统剪贴板，复制粘贴和拖到 Finder 保留待验。

## 登录页

[旧版窗口](https://github.com/molis-ai/molis-work/blob/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/qa/2026-12-26/signin-before.png)和[修复后窗口](https://github.com/molis-ai/molis-work/blob/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/qa/2026-12-26/signin-row.png)均为 1180 × 760 的 macOS 隔离 App。两种现象要分开复现。

1. 离线试用只提供账号密码。独立的官方测试版用测试环境客户端匿名查询，返回密码、邮箱验证码、短信、Google、GitHub。切换方法不应增加服务未开放的入口。
2. [#3811](https://github.com/molis-ai/molis-work/pull/3811) 丢失原登录图标的绑定，[#4009](https://github.com/molis-ai/molis-work/pull/4009) 把验证码和第三方入口分成满宽两行。已恢复原图标和横排，隐藏当前方式。实点邮箱、短信、密码，表单和替换图标随之变化。另在 320、390 和 1180 宽验证。未提交凭据、发送验证码或发起第三方登录。
3. 正式环境旧地址返回 404。按[账号规格](../../../specs/unified-account/spec.md)改为 Auth 现行域名后，Work 正式客户端以本机来源只读查询仍为 `403 POLICY_MISMATCH`。需核实正式客户端登记、来源及服务端策略。连接器代理的旧域名冲突已从部署模板移除，未改线上服务。生产登录尚未通过。

## 版本与复验范围

原生项目与文档操作起于 `b6cf5eaac5`，后同步到主线 `b4dce69090`（#4175）。正式包在同步后于独立工作树构建，只据此核对包内运行时。最新桌面试用与登录测试包均为 `872653119b`，使用独立数据目录和临时端口。后续主线 #4178 仅变更测试工具的包边界检查及文档。测试数据为临时创建的项目和文件。

本轮定向测试分批执行，按文件取最近一次完整复验结果，另计只跑了 FSS-36 的项目选择文件，共 140 个文件、1,437 个通过用例。不同版本的结果不可视作单次完整测试。登录页修复前新增检查在 1180 宽失败，修复后登录页 6 项与项目选择页的双语弹窗 1 项通过。输入框测试曾有一个超时，单独补跑后再整文件运行 35/35 通过。全量 T1 第一次被本机时长上限拦下，第二次在并发测试超时后停止，相关文件单独补跑通过。本轮不计完整 T1、T2 或远端 CI 通过。

构建、健康、包边界、lint、敏感信息、四组测试类型、Backlog 索引和严格引用检查通过。`pnpm page-assets:check` 仍有一项失败。用 Node 24.15.0 与 pnpm 11.9.0 在独立工作树重建主线 `01144c8742`，两次各测 107 个资源。插件包预算为 3,950,000 字节，主线 4,079,869，本分支 4,080,952。差额为角色脚本 763 字节、置物架脚本 176 字节和样式 144 字节。其他五组均未超限。未提高预算。

## 逐项结果

按上轮状态排列。1–53 先复查部分通过，54–61 为原清单的其他项，62 是新加入的动效。表中原生指本轮或明确标出的前轮 macOS 窗口操作。浏览器由独立测试宿主加载产品页面，自动化还包括服务与存储测试。未实际执行的条件列在最后一栏。

### 原部分通过的 53 项

| 序号 | 事项 | 结论与方式 | 操作、预期和结果 | 剩余条件 |
| --- | --- | --- | --- | --- |
| 1 | [BL-003](../../../specs/backlog/BL-003.md) · Todo 待办闭环 | 部分通过 · 原生＋回归 | 第三轮在 App 中把报价转成待办并撤销完成。本轮覆盖收件箱来源、待回复、整理、模型返回和操作回执。 | 用两种角色整理同一份真实材料，追到工作完成。 |
| 2 | BL-004 · 个人空间与项目间发布和引用 | 委托通过 · 原生＋回归 | 从系统文件框选择展板清单，转成文档后关联到展会安排，从目标首页打开采购项目的原件。移到未启用文档的位置被拒绝，原件保留。改选已启用的项目，旧列表清空，新项目仍显示 38 块展板。修正错误提示后复测了权限、复制、引用和重启。重启新版 App 后清单仍在目标首页。 | 委托范围完成。 |
| 3 | [BL-006](../../../specs/backlog/BL-006.md) · 选区推荐与情境操作 | 部分通过 · 原生＋回归 | 置物架展示插入正文、作为引用插入等操作。选区新建、附加与多目标选择另有中英日画面。 | 用真实模型核对多个来源应用的推荐排序、取消与重试。 |
| 4 | [BL-011](../../../specs/backlog/BL-011.md) · 从 Feed 到 Inbox，再写入 Pages | 部分通过 · 原生＋回归 | 桌面项目列出同一条报价的订阅和收件箱来源。补测生成文稿、回链、缺少插件及失败后恢复。 | 接真实订阅，等新消息到达后由实际助理写稿并核对来源。 |
| 5 | [BL-012](../../../specs/backlog/BL-012.md) · 首次带入来源与授权 | 部分通过 · 原生＋回归 | 全新 Home 进入个人空间，之前实测的本地目录选择、撤下和日期范围有引导回归覆盖。 | 外部服务首次授权、取消与首次同步仍需测试账号。 |
| 6 | [BL-013](../../../specs/backlog/BL-013.md) · 项目讨论、重试与多人权限 | 部分通过 · 浏览器 | 按本地和协作两部分检查。讨论阅读位置、发消息、离线重试及切项目失败时的导出归属有回归。 | 跨设备多人断线重连、共享边界和结论回查仍待实测。 |
| 7 | [BL-1057](sixth-pass.md) · 生成插件的原处连接卡 | 部分通过 · 浏览器＋核档 | 实跑外壳连接卡，覆盖取消、发起处失效、绑定与返回。旧生成插件样例已随旧创作台退役。 | 需要按现行插件合同生成并安装一个样例，重复取消、失败重试及仅提交一次。 |
| 8 | [BL-109](../../../specs/backlog/BL-109.md) · 原生窗口与首屏性能 | 部分通过 · 原生 | 重启进入项目列表，在两个项目间打开同一份清单，核对标题、正文与侧栏。 | 慢导入过程中连续输入、返回 Coding 目录及大量历史下的实测。 |
| 9 | BL-400 · 成果交付与再次引用 | 委托通过 · 原生＋回归 | 复查原 S1–S7、A1–A7 走查，另验侧栏、固定版本、交付、退回和详情重试。把计划终稿交付到第一个目标，第二个目标引用同一版，反查能看到第二个目标。移除后反向引用消失，原交付和终稿仍在。 | 委托范围完成。 |
| 10 | [BL-953](../../../specs/backlog/BL-953.md) · 输入、附件与代码差异 | 部分通过 · 原生＋回归 | 系统文件框确实交付了 TXT，中文正文完整。另验差异比较和输入区。 | 三处输入框拖放及大规模代码差异的缩放、复制与定位恢复。 |
| 11 | [BL-b108-acceptance](../../../specs/backlog/BL-b108-acceptance.md) · 个人空间与多项目隔离 | 部分通过 · 原生＋回归 | 在全新个人空间保存两条内容，使用三个测试项目中的两个核对首页与资料归属。 | 跨项目提醒、日报、图片服务中断和各项目总览组合。 |
| 12 | [BL-b111-3a-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b111-3a-acceptance.md) · 个人空间、发布与市场 | 部分通过 · 原生＋回归 | 个人空间连续记录两句，切换去向后在灵光看到第二句。重启后项目选择可用。另测存储设置及发布流程。 | 在桌面把文稿与表格一起发布，换版、撤销、撤回后核对另存副本和市场分组。 |
| 13 | [BL-b118-3-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b118-3-acceptance.md) · 首次选代码文件夹 | 部分通过 · 浏览器 | 重走首次设置和目录选择。选中目录可以进入后续流程。 | 需在选中的目录执行首个真实编程任务并核对落盘路径。 |
| 14 | [BL-b119-2-acceptance](../../../specs/backlog/BL-b119-2-acceptance.md) · 从选区或自然语言创建 | 部分通过 · 原生＋回归 | 从材料建立文档，文件名去扩展名后作为标题，正文原样保留。另测单一目标、多目标与选区。 | 用自然语言实际生成标题、到期日，检查排序和补充信息。 |
| 15 | [BL-b127-2-acceptance](../../../specs/backlog/BL-b127-2-acceptance.md) · 语言切换和多轮改写 | 部分通过 · 浏览器 | 测试中英日选区和创建界面，登录页与角色设置也检查了语言和宽度。 | 真实多轮改写及不同入口的语言纠偏。 |
| 16 | [BL-b16-appearance-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b16-appearance-acceptance.md) · 外观设置、首屏与组件板 | 部分通过 · 原生＋回归 | 实际重启桌面应用，检查项目选择与主页。外观设置、首屏与组件板可重跑。 | 系统菜单、窗口恢复、首帧时序和 Folio 的最终观感。 |
| 17 | [BL-b17-risk-acceptance](../../../specs/backlog/BL-b17-risk-acceptance.md) · 风险侧栏与来源 | 部分通过 · 浏览器 | 侧栏打开已保存的风险，编辑后展开相同记录，检查返回和复核状态。 | 用有真实风险的项目观察处置后简报更新，以及来源失效后的处理。 |
| 18 | [BL-b19-work-brief-acceptance](../../../specs/backlog/BL-b19-work-brief-acceptance.md) · 工作简报与依据 | 部分通过 · 原生＋回归 | 首页空白简报原有提示难懂，改为直接说明可生成项目简报。补查草稿跨章节、版本切换与引用。 | 真实来源逐句核对、改写和提案采纳。 |
| 19 | [BL-b32-acceptance](../../../specs/backlog/BL-b32-acceptance.md) · 事项、工作台与交办 | 部分通过 · 浏览器 | 检查工作线事件标签、插件任务窗口及事项工作台入口。 | 在不同入口交办同一事项，完成后检查结果回流与逐项认可。 |
| 20 | [BL-b34-sessions-acceptance](../../../specs/backlog/BL-b34-sessions-acceptance.md) · 外部工具的真实会话历史 | 部分通过 · 浏览器 | 使用隔离的会话历史检查工作台定位、跟进和跳至任务。 | 要求在日常 Home 和实际外部工具会话上复核，本轮未读取。 |
| 21 | [BL-b35-acceptance](../../../specs/backlog/BL-b35-acceptance.md) · 外部会话导入引导 | 部分通过 · 浏览器 | 检查外部会话跟进到 Coding 任务及反向打开，使用测试目录。 | 真实工具历史的新旧项目首次导入、增量续读、权限变化和初始化。 |
| 22 | [BL-b36-roles-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b36-roles-acceptance.md) · 角色设置、生效与恢复 | 待本人看实物 · 原生＋回归 | 沿用原生新建、编辑、取消停用和撤销记录。两个项目对同一原件分别保留本地修改、恢复跟随并重载。发起助理与 Coding 新任务，核对上下文和冻结的角色。修复组件板标签后检查 5 个示例和 24 个画面。 | 仅剩 ROLE-14 本人看实物确认界面。新任务使用测试模型，已验角色选择与传入，未评价真实模型输出。 |
| 23 | [BL-b40-governance-help-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b40-governance-help-acceptance.md) · 按需帮助与治理事项 | 部分通过 · 原生＋浏览器 | 对照中英文、浅深色、三种宽度的 12 张帮助示例。另在文档和置物架核对按钮及空白提示，修复放置位置和权限的误导文案。 | 四项治理入口和其他插件按需帮助仍需逐页实操。 |
| 24 | [BL-b41-acceptance](../../../specs/backlog/BL-b41-acceptance.md) · 技能选择、重新生成与保存 | 部分通过 · 浏览器 | 覆盖技能目录、选择标签和项目设置的消费与权限范围。 | 在同一条模型回复上换技能重做、本次不用和失败续做。 |
| 25 | [BL-b47-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b47-acceptance.md) · 插件创作、安装、升级和恢复 | 部分通过 · 浏览器 | 检查安装确认、重装、保留数据和发布者信任列表。 | 创作台到正式安装、损包修复、撤销信任、不同发布者同编号及设置导入需连走。 |
| 26 | [BL-b58-subtask-acceptance](https://github.com/molis-ai/molis-work/blob/cbad29840fec3c42eb3199d13b96e904603ce0b5/specs/backlog/BL-b58-subtask-acceptance.md) · 子任务对话与审批返回 | 部分通过 · 浏览器 | 核对助理子任务对话和工作台任务窗口，覆盖返回和审批路径。 | 真实父子与兄弟对话间的阅读位置、结果未知后续处理。 |
| 27 | [BL-b59-subtask-acceptance](../../../specs/backlog/BL-b59-subtask-acceptance.md) · 助理与 Coding 的真实子任务 | 部分通过 · 浏览器 | 检查 Coding 子任务页面、角色派工与助理子任务。 | 需要由真实模型从两个入口分别派发并跟进。 |
| 28 | [BL-b91-0b-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b91-0b-acceptance.md) · 四套外观与共享交互 | 部分通过 · 浏览器 | 复查外观设置、组件板与个人空间的多种窗口尺寸。 | 四套外观下的全部设置、共用控件及真实触屏。 |
| 29 | [BL-b91-4-acceptance](../../../specs/backlog/BL-b91-4-acceptance.md) · Coding 多轮任务与引用 | 部分通过 · 浏览器 | 复核运行中的任务板、输入和引用，另查对话工作台。 | 真实多轮 Coding 的引用残留、触控及首次理解时间。 |
| 30 | [BL-batch27-acceptance](../../../specs/backlog/BL-batch27-acceptance.md) · 项目选择、审批卡与窄窗设置 | 部分通过 · 原生＋回归 | 原生重开到项目选择，实际切换采购和展会。补查窄栏审批、全局搜索及损包卸载。 | 共享问卷窄卡、损包设置页及同批所有入口的双语、主题、宽度组合。 |
| 31 | [BL-batch33-acceptance](../../../specs/backlog/BL-batch33-acceptance.md) · Coding 中断与资料恢复 | 部分通过 · 浏览器 | 用测试历史走会话跟进、任务板、子任务和主界面返回。 | 在真实编程任务中途退出，重开后核对失效资料与归属。 |
| 32 | [BL-dialog-36a3-acceptance](../../../specs/backlog/BL-dialog-36a3-acceptance.md) · 对话栏、动效和位置恢复 | 部分通过 · 原生＋回归 | 预览报价后 Esc 回焦原条目，复测讨论阅读、任务工作线和底栏。 | 原型十条路径的逐步计数、阅读位置及真实动效。 |
| 33 | [BL-draft-return-acceptance](../../../specs/backlog/BL-draft-return-acceptance.md) · 从设置返回原任务 | 部分通过 · 浏览器 | 连接卡跳至设置后返回，回读原目标再继续。对照第三轮的设置往返和本次取消、单次递送。 | 关闭原生窗口后重进以及分屏草稿与配置失败的连续组合。 |
| 34 | [BL-home-36a6-acceptance](https://github.com/molis-ai/molis-work/blob/cbad29840fec3c42eb3199d13b96e904603ce0b5/specs/backlog/BL-home-36a6-acceptance.md) · 首页五组内容和异常状态 | 部分通过 · 原生＋回归 | 个人空间记录、带内容的普通项目和被关联项目都已打开，核对真实主页与上一轮 60 组画面。 | 旧方案的独立目标段和现行入口不同，需与第 121 批统一结论，不在这里改布局。 |
| 35 | [BL-materials-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-materials-acceptance.md) · 资料预览、选择和往返 | 部分通过 · 原生＋回归 | 从系统文件框取 TXT，预览、转文档、项目内打开和跨项目查看时内容一致。上轮另验固定副本与原文件互不影响。 | 从任务、Coding 文件和差异页分别打开资料后回到原位置。 |
| 36 | [BL-skill-packs-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-skill-packs-acceptance.md) · 技能包导入和独立启停 | 部分通过 · 浏览器＋核档 | 复查导入、独立开关、授权撤销与目录访问。现行决定 118 的自动启用与旧单的初始状态不同。 | 实际撤销发布者、卸载后的提示和宽屏保存后的键盘焦点。 |
| 37 | BL-sqlite-sqld11 · 正式包中的 Node 与 SQLite | 委托通过 · 打包 | 用官方 Node 24.15.0 打出本地 macOS release 包。包内运行时以项目存储驱动执行 SELECT sqlite_version()，得到 3.51.3。Node 内置版本和插件审核常量相同，.nvmrc、CI 和打包脚本的 Node 版本一致。 | 本地打包冒烟完成，未发布。 |
| 38 | [BL-surface-home-acceptance](../../../specs/backlog/BL-surface-home-acceptance.md) · 四个插件的首页卡片 | 部分通过 · 原生＋回归 | 在采购项目打开订阅与收件箱报价、速览、返回、从首页进入文档，展会项目显示关联入口。 | Goals 与 Coding 有内容的四卡同屏、跨入口显示和完整故障重试矩阵。 |
| 39 | [BL-unified-input-acceptance](../../../specs/backlog/BL-unified-input-acceptance.md) · 统一输入、语音与权限 | 部分通过 · 原生＋回归 | 桌面个人空间写入中文并按回车保存，另测输入、语音控件和上下文。 | 需要真实录音、麦克风拒绝、中文输入法组词与软键盘。 |
| 40 | [BL-unified-input-coding-acceptance](../../../specs/backlog/BL-unified-input-coding-acceptance.md) · Coding 输入框与模型切换 | 部分通过 · 浏览器 | 检查 Coding 任务板、技能标签和下一轮角色选择。 | 运行中换模型与思考力度、中断再续做的真实输入。 |
| 41 | [BL-webkit-390px-spotchecks](../../../specs/backlog/BL-webkit-390px-spotchecks.md) · WebKit 窄窗与辅助功能 | 部分通过 · 原生＋回归 | 在当代 macOS 的桌面 WebView 检查窄侧栏，浏览器另验 390 宽的角色页面。 | 还需旧版 macOS、真实 VoiceOver、长对话和软键盘。 |
| 42 | [BL-work-records-acceptance](../../../specs/backlog/BL-work-records-acceptance.md) · 工作记录、预览和清理 | 部分通过 · 浏览器 | 检查清理预览与当前筛选匹配、预览失败重试、容量提示和组件板。 | 在真实多日工作记录中核对每类对象、暂停及恢复，未清除个人记录。 |
| 43 | [BL-workbench-navigation-acceptance](../../../specs/backlog/BL-workbench-navigation-acceptance.md) · 导航、标签与分屏 | 部分通过 · 原生＋回归 | 在两个项目间沿关联打开原件，移动后再从回执转到新页。检查切换、分屏与标签关闭。 | 触屏和多种真机窗口尺寸下的完整回焦路径。 |
| 44 | [BL-005](sixth-pass.md) · 记忆的生效、纠错与遗忘 | 部分通过 · 核档 | 沿用已验证的隔离记忆、纠错和遗忘记录。此次未用真实对话验证模型召回。 | 真实多轮纠错、停用、重启再问。 |
| 45 | [BL-010](../../../specs/backlog/BL-010.md) · 创作台的完整实际场景 | 部分通过 · 浏览器＋核档 | 现行创作台和安装链可分开测，已查安装确认与保留已有数据。 | 用真实需求从生成开始，连续修改、安装并重开作品。 |
| 46 | [BL-014](../../../specs/backlog/BL-014.md) · Shelf 系统划选与拖放 | 部分通过 · 原生 | 系统文件选择器接收测试清单，侧栏能预览。检查普通与加宽侧栏。 | 从 Finder 跨窗拖放及其他应用划选时的误触情况。 |
| 47 | [BL-325](../../../specs/backlog/BL-325.md) · 应用内的电脑操作与接管 | 部分通过 · 核档 | 本次用电脑操作桌面 App，未启动产品自身的电脑控制任务。 | 需要产品自身跨应用操作、人工接管和系统拒绝。 |
| 48 | [BL-940](../../../specs/backlog/BL-940.md) · 原生文件打开、复制与拖出 | 部分通过 · 原生＋回归 | 重启后从展会安排打开置物架。双击展板清单，点「打开副本」。系统文本编辑器打开的路径属于置物架，正文仍为 38 块展板。编辑时按钮隐藏，退出后恢复。另用 320 像素测试宿主核对复制路径。 | 仍需从 App 复制到系统并粘贴，拖到 Finder 后核对文件。未改写系统剪贴板。 |
| 49 | [BL-988](../../../specs/backlog/BL-988.md) · 历史防腐清单的提交对照 | 部分通过 · 历史核对 | 重查 #1051、#1076 的 PR 正文和讨论。最后提交分别是 7dea592f5、98b415579，现有对照只覆盖较早版本及部分清单。 | 原 84 个文件与后 38 个文件的对应表，及 #1051 最后同步后原三文件的同版本对照。 |
| 50 | [BL-b103-acceptance](https://github.com/molis-ai/molis-work/blob/cbad29840fec3c42eb3199d13b96e904603ce0b5/specs/backlog/BL-b103-acceptance.md) · 项目休眠与唤醒 | 部分通过 · 原生＋回归 | 已打开多个项目并从一处转到另一处。补测空闲休眠、后台任务和定时激活，沿用上轮两个项目实等十分钟的记录。 | 需完整观测定时任务自动唤醒、实际运行时不睡以及同机速度对比。 |
| 51 | [BL-b112-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b112-acceptance.md) · 日历实物与重复日程 | 部分通过 · 原生＋回归 | 个人空间随手记与灵光回读，另测日历视图、重复日程、单次例外和材料处理。 | 在 App 逐视图改本次、以后和全部，补齐双主题、三语言及其他同批功能。 |
| 52 | [BL-b44c-acceptance](../../../specs/backlog/BL-b44c-acceptance.md) · 桌面热键、剪贴板和拖入 | 部分通过 · 原生 | 在系统文件框定位测试文件，返回置物架。未替换个人剪贴板内容。 | 全局热键、系统权限变化、其他应用剪贴板与跨窗拖入整条路径。 |
| 53 | BL-b99-acceptance · Coding 并行修改与删除 | 主线取消 · 主线核对 | 主线按决定 126 取消并行写入，对应验收项已从主线删除。 | 不再适用，不计入验收通过。 |

### 原清单其余 8 项

| 序号 | 事项 | 结论与方式 | 操作、预期和结果 | 剩余条件 |
| --- | --- | --- | --- | --- |
| 54 | [BL-016](../../../specs/backlog/BL-016.md) · 中文输入法与 VoiceOver | 待实测 · 原生＋回归 | 实测在桌面输入及回车保存。浏览器有输入组合与焦点回归。 | 未验证真实中文输入法候选窗口、软键盘、VoiceOver。 |
| 55 | [BL-929](../../../specs/backlog/BL-929.md) · 真实 Home 体验 | 待实测 · 原生＋回归 | 复验成果库入口、目标输入与目标视图。 | 真实账号 OAuth、日常 Home 与原检查单中要求的本人使用。 |
| 56 | [BL-999](sixth-pass.md) · 评论与大纲中的中文输入 | 待实测 · 浏览器 | 确认中文正文保存，窄屏表单有单独测试。 | 各字数上限附近实际用输入法跨过边界并提交，逐项核对评论、大纲、项目名和目标标题。 |
| 57 | [BL-b124-2-acceptance](../../../specs/backlog/BL-b124-2-acceptance.md) · 真实服务账号连接与撤权 | 待实测 · 服务＋回归 | 官方测试版使用五种方式。实点邮箱、短信和密码，其他方式保持四个图标同排。另核对连接器授权恢复。未向服务提交账号。 | 需在获准的外部账号上做首次连接、撤权、重连和新邮件附件读取。 |
| 58 | [BL-b37-generated-home-mainline-acceptance](../../../specs/backlog/BL-b37-generated-home-mainline-acceptance.md) · 生成首页与事项工作台 | 待实测 · 原生＋回归 | 普通项目首页加载简报空态、已有内容和关联资料。另测事项工作台。 | 尚未逐项覆盖采用后的生成首页、横向对照、回退及应用实际窗口的 12 组外观。 |
| 59 | [BL-memory-own-app-walkthrough](../../../specs/backlog/BL-memory-own-app-walkthrough.md) · 本人在日常应用中的体验 | 待实测 · 本人验收 | 清单要求本人在正式安装版及日常 Home 中对比体验。本次只使用隔离目录。 | 保留本人第 1 至 12 项的实测和判断，特别是第 9、10 项和第 12 项的第二个项目。 |
| 60 | [BL-resident-runtime-acceptance](../../../specs/backlog/BL-resident-runtime-acceptance.md) · 休眠后处理错过的任务 | 待实测 · 原生＋回归 | 独立客户端使用临时端口并能退出重开。进程休眠、应用关闭有独立用例。 | 没有让用户电脑合盖睡眠、改变登录启动或系统驻留设置。仍需整机睡醒、补做及跳过。 |
| 61 | [BL-b124-7-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b124-7-acceptance.md) · 资料、工作流和评测试用 | 待实测 · 原生＋回归 | 从测试材料到文档及项目关联有实操。补查资料复用、知识库重读、订阅转目标、工作流检查和评测详情。 | 按原单保留完整试用和本人签认，真实外部服务沿用账号验收项。 |

### 主线新增

| 序号 | 事项 | 结论与方式 | 操作、预期和结果 | 剩余条件 |
| --- | --- | --- | --- | --- |
| 62 | [BL-stf-real-page-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-stf-real-page-acceptance.md) · 页面间传递动效 | 新增待验 · 新增核对 | 实测文件进入置物架、转到文档及跨项目打开。另核对空间传递在组件板和工作台中的实现。 | 按原单保留本人对宽窄窗、明暗、中键后台标签与减少动态效果的实际观感。 |

## 可复查的测试

逐行列出实际运行的相关文件，文件名省略 `tests/` 和 `.test.ts`。同一文件跨事项只计一次。登录页、打包和跨目标引用另见上文。没有列测试文件的行只做了历史核对或实机操作。

| 序号 | 相关测试 |
| --- | --- |
| 1 | `todo.e2e`、`todo-waiting.e2e`、`todo-from-inbox`、`todo-actions`、`todo-organize`、`todo-model-replies` |
| 2 | `work-placement`、`work-placement-restart`、`placement-attach-goals`、`placement-relation`、`security-invariants-placement-revert`、`form-placement-flush` |
| 3 | `contextual-make.e2e`、`contextual-selection.e2e`、`contextual-interaction` |
| 4 | `feed-inbox-pages-loop`、`inbox-pages-recovery.e2e`、`inbox.e2e`、`inbox-native-plugin` |
| 5 | `onboarding-journey.e2e` |
| 6 | `discussion-flow.e2e`、`discussion-reading.e2e`、`discussion-sending.e2e`、`security-invariants-im-discussion-surfaces` |
| 7 | `security-invariants-connection-card.e2e` |
| 8 | `workbench-frame.e2e` |
| 9 | `artifact-walkthrough.e2e`、`artifact-detail.e2e`、`artifact-plugin-inputs-http`、`goal-artifact-inputs`、`goal-deliverables`、`goal-deliverable-proposals`、`artifacts-actions-browser` |
| 10 | `diff-comparison.e2e`、`composer.e2e`、`assistant-material-strip.e2e` |
| 11 | `personal-space-jot.e2e`、`home-recent.e2e` |
| 12 | `personal-space-jot.e2e`、`publishing.e2e`、`settings-storage.e2e` |
| 13 | `onboarding-journey.e2e` |
| 14 | `contextual-make.e2e`、`contextual-selection.e2e` |
| 15 | `contextual-make.e2e`、`contextual-selection.e2e` |
| 16 | `appearance-settings.e2e`、`appearance-home-snapshot`、`catalog-gallery.e2e` |
| 17 | `risk-plugin.e2e`、`risk-plugin` |
| 18 | `work-brief.e2e`、`work-brief-plugin` |
| 19 | `work-line-event-tab.e2e`、`plugin-task-window.e2e`、`matters-page.e2e`、`matters-assistant.e2e` |
| 20 | `sessions-workbench.e2e`、`sessions-follow.e2e` |
| 21 | `sessions-follow.e2e`、`sessions-workbench.e2e` |
| 22 | `project-role-picker.e2e`、`characters-roles-service`、`coding-picked-role`、`coding-role-dispatch`、`catalog-gallery.e2e`、`characters-agent-host` |
| 23 | `workbench-frame.e2e`、`on-demand-help-nux`、`governance-provenance`、`governance-collaboration-module` |
| 24 | `coding-skill-labels.e2e`、`skill-catalog-runtime` |
| 25 | `plugin-install-review.e2e`、`plugin-install-and-migration.e2e`、`plugin-trust-lists.e2e`、`security-invariants-broken-package-uninstall` |
| 26 | `assistant-subtasks.e2e`、`plugin-task-window.e2e` |
| 27 | `assistant-subtasks.e2e`、`coding-subtask-page.e2e`、`coding-role-dispatch` |
| 28 | `appearance-settings.e2e`、`catalog-gallery.e2e`、`catalog-workspace.e2e` |
| 29 | `coding-task-board.e2e`、`composer.e2e` |
| 30 | `workbench-browser-targets.e2e`、`global-search-candidates.e2e`、`remaining-forms-viewport.e2e`、`security-invariants-broken-package-uninstall` |
| 31 | `sessions-follow.e2e`、`coding-task-board.e2e`、`coding-subtask-page.e2e` |
| 32 | `work-line-event-tab.e2e`、`discussion-reading.e2e`、`workbench-frame.e2e` |
| 33 | `security-invariants-connection-card.e2e`、`security-invariants-return-trips` |
| 34 | `home-plugin-rows.e2e`、`home-recent.e2e` |
| 35 | `shelf-client-boundaries.e2e`、`diff-comparison.e2e`、`assistant-material-strip.e2e` |
| 36 | `security-invariants-skill-import`、`security-invariants-skill-catalog`、`skill-catalog-runtime`、`skill-catalog-actions` |
| 37 | `sqlite-version-notice`、`sqlite-build-options`、`sqlite-driver-conformance`、`security-invariants-plugin-project-database`、`runtime-payload` |
| 38 | `home-plugin-rows.e2e`、`home-recent.e2e` |
| 39 | `composer.e2e`、`voice-composer.e2e`、`voice-frame.e2e`、`assistant-input.e2e` |
| 40 | `coding-task-board.e2e`、`coding-skill-labels.e2e`、`coding-picked-role` |
| 41 | `workbench-frame.e2e` |
| 42 | `work-records-settings.e2e`、`work-records-board` |
| 43 | `tab-split-drop.e2e`、`workbench-frame.e2e`、`immersive-workbench.e2e` |
| 45 | `plugin-install-review.e2e`、`plugin-install-and-migration.e2e` |
| 46 | `shelf-client-boundaries.e2e` |
| 48 | `shelf-client-boundaries.e2e` |
| 50 | `host-sleep`、`security-invariants-activation-jobs`、`coding-background-tasks`、`local-host-close` |
| 51 | `jelly-actions.e2e`、`jelly-actions`、`jelly-calendar`、`jelly-native-material` |
| 52 | `shelf-client-boundaries.e2e` |
| 54 | `composer.e2e` |
| 55 | `artifact-walkthrough.e2e`、`goals-stage.e2e`、`goal-artifact-inputs` |
| 56 | `remaining-forms-viewport.e2e` |
| 57 | `connector-provider-contracts`、`connector-authorization-recovery`、`connector-oauth-broker` |
| 58 | `work-brief.e2e`、`matters-page.e2e`、`matters-assistant.e2e` |
| 60 | `host-sleep`、`local-host-close` |
| 61 | `material-recent-uses`、`knowledge-reads`、`feed-goal-promotion`、`feed-goal-promotion-authority`、`workflows-each.e2e`、`settings-evaluation.e2e` |
| 62 | `spatial-transfer-board.e2e`、`spatial-transfer-shell.e2e`、`one-motion`、`plugin-sdk-motion` |
