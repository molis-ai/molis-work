# Coding

编码会话、本轮执行，以及它们产出的变更集、报告与图。

包名：`@molis-ai/molis-work-plugin-coding`。

## 它拥有什么

- **执行成果与过程项**：执行报告 `coding.report.v1` 进成果库；变更集 `coding.changeset.v1`、图 `coding.diagram.v1`、计划与目标快照是 Coding 自己的过程项（不进成果库）。
  每个都带产出它的那一轮执行，读的人总能回到「这是怎么来的」。
- **目标输入快照**：`coding.goal-context.v1` 保存用户确认的 Goal 合同与事件事实。它不是新 Goal，不改变原目标状态；本轮通过精确引用消费，报告保留原目标归属。
- **计划**：规划角色只读，通过 `submit-result` 提交步骤、完成条件与阻塞。页面只展示该轮有效的结构化提案，用户可采用和调整。草稿采用修订冲突检查；用户确认后发布固定 `coding.plan.v1`，通过材料进入原工作区的一轮执行。后续改计划需重新确认，重复执行请求返回已有 Run，状态仍由原 Run 提供，执行结束不代表步骤验收。普通任务不必先规划。计划按叶子步骤斐波那契点数加权汇总整体预计进度，区分用户跳过（`skipped`）、移出范围（`scope_removed`）与含未知结局命令待对账步骤（`unknown_outcome`）。
  固定计划只保留计划、任务与原会话/轮次引用，不记录本机目录。目录仍在本机草稿和原规划 Run 中；开始执行前通过当前授权读取本机原规划 Run，核对其完成状态、规划角色和已授权目录。新设备可读取和引用同步的固定版本，但没有原规划执行时须重新规划；不能从云端来源字段取得执行权限。旧 schema 不作读取回退，开发前阶段不做旧数据迁移。
- **声明式落位**：导航、设置、端口全部写在 Manifest 里，宿主代码里不出现 `coding` 这个 id。

## 它不拥有什么

模型与凭据（宿主设置）、批准决定（用户在宿主审查面里做）、工作区目录（宿主授权后给）、
命令执行（走 Agent Host 的审批路径）。

## 关键约定

**图不是 SVG。** 本轮执行产出的是节点与连线的结构，由宿主来画。
让模型直接吐 SVG 意味着模型输出变成应用自己 DOM 里的标记，中间只隔着一个消毒器——
那种白名单是会被绕过的。现在标签一律作为文本节点进入，注入面不存在。

**模型所见和界面所见。** 角色规则、方法和动作说明使用登记的英文原文，回复语言、任务板和工作策略由宿主统一装配。界面和报告按当前语言显示本插件的方法名与目录标题。自动技能目录的标题取自 `coding.auto-skill-catalog` 的登记词条，改写说明的首行不改目录名。选中的技能随本轮提供，不重复列入目录。只有本轮可选的自动技能才需要正文工具。选中或可自动读取的技能声明了附件时，才在角色允许的范围内加入 `system.skills` 的 `skills.resource.read`，按完整 `ref` 和已声明的路径读取。工具只读，启用状态、权限、点名和资源校验仍由宿主逐次检查。界面的本轮使用行和运行详情按所属插件、安装和技能的完整引用取当前语言的目录名，保留运行当时记录的模型名称。

以自动技能目录为例，`src/prompts.ts` 和 `src/material-labels.ts` 共用 `autoCatalog.title`。服务端 `src/skill-tools.ts` 用 `english.messages[autoCatalog.title.key]` 取模型目录标题，静态导入的 `locales/en.json` 随内置插件打包，离线运行不另读源码或界面语言。界面按 `material_id` 找回同一词条，使用当前界面语言，切换语言不改变本轮可用工具。`tests/coding-auto-skills.test.ts` 检查模型收到的内容，`tests/coding-timeline-symbol-words.test.ts` 检查同一记录在三种语言的显示。

代码、项目资料、目标、计划、分工和恢复记录按来源作为数据传入。目录只给索引，引用原文要用记录中的精确引用。`@` 选的文件、文件夹和定义以精确引用随这一轮作为挑选传入（`changed: "read-latest"`：按发送时的样子读），平台开轮时读取，文字里写的 `@` 不读；重做和从停下处继续带上原轮的 `@`（`round.replay.mentions`），重新检查和请 AI 重新问不带，收据和旧答复不能追加文件。固定计划、历史回执和审查意见不能授予新权限，宿主按当前权限执行必要的审查。重试子任务时，仍在运行的父任务收到子任务标识、角色标识、状态、错误和有来源证明的分工。父任务结束后，仍由宿主控制尝试额度。额度用尽时需先增加额度。没有额度记录时，界面预填的草稿由本人决定是否发送。

把资料交给 Agent 时，`codingData` 用公共 `fencedMaterialText` 同时生成正文和声明位置。拼接任务、断点或摘要用 `joinMaterialText` 显式传入分隔符。每组 `material_notice_offsets` 只对应所在任务或单份材料的 UTF-16 坐标。转交和重试保留原有位置，用户粘贴的相同文字不新增记录。宿主在实际送达时按本轮调用记一次，排队和只交付按需指针都不计入。`tests/coding-work-executor.test.ts` 覆盖这条路径。

**换技能重做。** 新一轮从原轮的本地回执读取实际请求，再按当前权限查验资料。重跑检查保留原命令及检查范围，催促、断点和等待保留相应事件。重新问时按原轮次、题号和版本查验已关闭的问题，读取会话中该题最新保存的草稿。未确认的草稿始终是参考资料。不会用页面译名、上一次开发要求或模型收到的整段文字替代本次请求。缺少临时选材时需重新选择，执行固定计划、并行分工、一次性答复或单独的交接材料需从原入口重新发起。

**本轮材料是项目资料。** 用户在统一的资料选择器里为下一轮选资料（成果、导入的文档、Pages、工作目录里的文件、别的会话的报告……，`specs/archive/project-knowledge` PMAT-18）；
一轮最多带 200 份材料：开始时 Coding 逐份经 `knowledge.read` 读取此刻的正文与版本，前 30 份随本轮内联（超 12,000 字只放开头并提示怎样接着读），第 31–200 份生成结构化按需目录，全部钉住本轮开始时的 `read_revision`（续读经 `knowledge.read` 或 `materials.read` 均强制校验同一版本，不混读中途改版）；任一份读不到时这一轮不开始，保留草稿与其余材料并给出结构化恢复动作。
Coding 不按类型解析材料，也没有输入端口。运行中的这一轮保持开始时读到的内容。无材料可以直接执行。

**目标关联用于下一轮。** 会话可选择本项目 Goal，先看完整合同与进展再确认固定版本。发送前若目标变化，
需要重新查看确认。超过单次内联容量的目标快照和整理上下文前的原话按需完整读取。归档、删除或超出宿主物理限制时显式拒绝，不截断或偷换版本。报告依据本轮固定来源保存归属，
不依据会话后来改选的目标。工作约定版本与目标合同修订分别显示，新报告保存原工作约定版本；旧报告不回填。已保存报告可查看当前原目标、填写并确认进展，通过 Goals 原事件记录精确成果引用；
目标变化拒绝旧确认，同一确认的重试读取原回执。目标时间线可打开原固定报告并返回原会话继续，
不会替换下一轮关联、自动发起任务或验收目标。没有原目标或来源不可确认时不回写；
固定报告缺失时不重新拼接替代。用户可将一份已保存报告设为 report 输出端口的当前值；下游读取原精确引用，不复制报告。
旧确认不能覆盖后来的输出选择，已保存报告和历史来源不受切换影响。Coding「产物」面按引用读取已保存的报告（成果库）与固定变更（过程项），支持标题搜索、刷新、类型/修改数/版本/归档标记及重开精确版本；未保存预览不会混入。通用成果页展示保存时的报告正文，并可返回原固定成果及其任务；变更集不进成果库，其逐条文件提案及批准与执行状态在 Coding 产物面和 Diff 里查看。来源、身份、版本或正文不可用时不提供业务预览，也不读取运行时重新生成。Shelf 可接收 Coding 固定报告和变更为独立副本，保存为固定文字材料后再供下一轮选择；Character 可明确选用本项目已发布的精确版本或不使用；本轮冻结正文与来源，下一轮改选、角色更新或停用不改变已有执行及报告。直接多模态输入、其他成果类型与协作链仍待接通；Character 行为收益和整体体验未完成验收。

- 需求书：[`specs/coding-plugin/spec.md`](../../../specs/coding-plugin/spec.md)

项目首页通过项目 Runtime 读 `CodingSessionStore` 的会话元数据，不加载 Run 正文或工作区。原 `coding.sessions.create` 返回 `session`，输出身份是 `session.session_id` 和 `session.updated_at`；首页据此打开同一会话，读不到时保留创建事实、只重试打开。

## 当前执行入口

会话输入区可以选择技能、MCP 工具与只读资料来源，并固定下一轮使用的版本。只读资料可用于讨论/评审，外部工具仍走宿主逐笔审查。模型和凭据、工作区授权、连接与执行账各归现有宿主能力。具体已验证路径和未完成部分见需求书 §0。

**报告保留步骤评价。** 新保存的执行报告同时固定原计划完成条件、原步骤图与模型回报，以及保存时的用户评价。返工、未评价和过期评价分别显示；图或计划不可读不阻止保留已有答复，但明确无法判断。后续评价不改写固定报告，需回原任务查看当前评价；旧报告不回填，单步通过也不代表 Goal 验收。

**按轮次查看固定变更。** 结束的一轮可以读取原 Agent Host 文本审查与执行回执，并一并纳入经批准且执行方确认生效的子任务成果整合带回的文件（新增、修改、删除），主动保存为该会话/轮次唯一的过程项 `coding.changeset.v1`。同一文件的多次提案分开保留，分别显示批准决定和保存时已执行、未执行、失败或未知；会话自己独立工作树的整合（可能跨多轮）、普通命令、二进制或外部操作产生的变化不在覆盖范围内，固定版本不代表当前磁盘状态。旧版本按原引用读取，读取失败不能用当前 Git 差异替代。只要增减行数时，读取动作 `coding.changesets.read` 带 `stats: true`（页面路由 `?stats=1`）：只回每个文件落盘后的净增减行，不带文件内容；没有写入落盘（全部被拒，或这一轮没有写入）时是 0 行、文件列表为空；有写入失败或结果不明、或同一文件多次写入之间被改过而说不准时回 `stats: null`，不估一个数。回合结束卡的「+a −b」用的就是这一种读取。

保存后可点击前后行号，填写多条意见；服务端依据固定版本推导引用原行，追加到原任务草稿，由原输入区发送。意见不批准写入，执行仍走宿主审查。本机浏览器保留尚未加入草稿的意见，正式草稿沿用原会话持久化；不另建执行账。保存不自动切换输出，用户明确选择后，原 `changeset` 输出通过默认连线进入 Diff，且不更换 Diff 当前输入组。桌面在右栏阅读，窄屏展开时使用完整内容区，收起恢复对话。

**待审提案可拒绝并反馈。** 运行中的文本修改在宿主审查面填写意见后，点击「拒绝并反馈」把这份提案拒绝，并将意见交给原执行。原决定与意见先保存，再让模型继续；新提案仍需单独批准。填写意见时不能直接批准，避免意见未送出却放行。浏览器本标签页保留尚未提交的意见，刷新或切换会话不会丢失；成功提交后清除草稿，已保存意见和执行记录可在重启后查看。反馈交付失败明确报错，不声称 Agent 已收到，也不自动重放。当前输入针对整份文本提案，运行中逐行定位仍待完善。


用 Tab 移到较早轮次的子任务时，会话保留当前阅读位置。关闭子任务对话或返回后，原按钮重新可见并接回焦点，输入框保留草稿。子任务卡和打开后的对话共用当前语言的角色名。

只读协作通过原协调者和 Prologue 子任务能力派出代码调查、独立评审。结果区显示原任务、权限、实际工具活动、尝试额度与历次结果（`attempts` / `prior_attempts` / `retry_source`）、完整报告和子任务单独用量；可停止执行中的子任务，对结束结果记录接受或返工，并在父轮活跃时通过宿主指示（`source: "host"`）重派、父轮结束后通过 `agent.subagents.command` 的 `retry` 和 `extend-budget` 延续原模型配置与尝试预算。返工意见带原父子引用加入任务草稿，由人发送新一轮，原结果保留。子任务报告只传原文，页面在隔离框内用 SDK 的 `/rich-text` 渲染 Markdown 并清洗内容。「并行写入」按用户保存的独立目录分工派出写入子任务；主任务只读：它持有写入工具只为交给子任务，自己的主工作区在运行时只读，写、改和命令都被目录拒绝；子任务每项修改与命令仍走原审查。会话 `/state?workspace_id=...` 按当前选定工作目录返回结构化环境准备事实（依赖、端口、环境变量键名，不读取密钥值），轮次结尾由四节报告卡汇总交付、带代码版本的验证、未完事项与下一步。


「独立工作树」可准备并审查从默认工作目录的仓库提交创建的新目录/分支，批准后由宿主记下，按它自己的 `worktree_id` 认，不算项目的目录，也不进项目目录簿；之后可把它选为这个会话以后各轮的执行位置（「用于下一轮」，项目的默认工作目录不变）。准备和选用本身不启动模型；Git 注册保存目录与原始提交，原 SDK Effect 保存审查及执行回执。主仓库未提交内容、活动内容过滤器、已改变的提交起点或未知执行结果会明确阻止继续。失败时保留已创建目录与分支，旧批准不会重复执行；可勾选 1–4 个已建好的独立工作树，填写任务与完成条件并保存，再选择并行写入发送。工作树与分工在发送时固定；关闭/刷新保留未保存的本窗口分工草稿，保存后沿用原会话配置。下一轮改分工不改本轮权限或历史。成果整合：写手的子任务成果，以及会话在选中的工作树里跑出的改动（那一行的「整合回主工作区」），都逐个文件审查，批准后整合回默认工作目录。

Coding 每次发送明确冻结 60 轮执行预算；固定计划按步骤计算若需更多轮次，保留较大值。达到上限会停止，可在原会话开始下一轮继续；宿主仍逐笔检查当前权限和需要的审查。

The project's folders come from the [current-project settings protocol](../../../docs/platform/PROJECT-SETTINGS.md): Coding, Files and Git read them through `projects.directories.get`, each with its `access` (`read` or `read_write`) and `default`. A round runs in one of the project's read-write folders; one that names no folder runs in the default working directory, and a read-only folder is never written in or run in (`projects.directory_read_only`); reading it is always allowed. The round's folders are frozen when it starts (`RunDirectories`: `default`, `read_write[]`, `read[]`, `execution` `{ kind: "folder", workspace_id }` or `{ kind: "worktree", worktree_id }`). Repository instruction files (AGENTS.md and the like) are read only for a round in the default working directory or one of its Host worktrees. The project keeps no browsing choice. A session may instead run its rounds in a worktree the Host made for it, named by `worktree_id`; that is not one of the project's directories. Manage the folders in Project Settings → Folders.

短草稿（提交说明、会话标题、接续摘要）与角色指令一样，在 `src/prompts.ts` 声明到 `manifest.prompts`，正文只写在 `prompts/<prompt_id>.md`。构建时生成 `PluginDefinition.prompt_bodies`，宿主在 Coding 运行时登记，支持用户覆盖（PG-051）。`agent.draft-text` 传 `prompt` id、材料和所选模型。提交说明和会话标题另外传 `output.schema`，读取宿主校验后的 `value`。提交说明由标题和要点拼成，校验失败时把完整原文交给用户编辑。接续摘要直接使用回复原文，保留代码围栏。三处都读取 `truncated`，在提交说明提示、标题原答或接续摘要旁标明截断。Host 使用原调用插件身份解析，不能在业务输入声明 owner。材料裁剪、摘要降级及提交前的用户审阅仍由 Coding 负责。相关回归：`tests/coding-commit-draft.test.ts`、`tests/coding-history-summary-http.test.ts`、`tests/prompt-registration.test.ts`。

## 初始输入原件

普通发送在 `original_input` HTTP 信封中携带稳定输入键及未拼接的正文。受保护 Host 入口固定作者与首次受理时间，沿原 Action 控制传给 AgentHost；原件只由既有加密 Session attempt 保存，Coding 不建正文账。Run 的材料、摘要、计划和继续说明不反推为本人原话。同 Session 继续只携带原 Run 引用；原输入重试沿用身份/时间，不授权重复执行未知结果。队列与跨 Session 原件继承待后续 P0 接入，旧来源不明记录不回填。

**每轮怎样拼成（决定 90）。** 开轮时 Coding 在自己的私有存储里记下这一轮的结构化记录 `round:<runtime session>:<run>`（`src/rounds.ts`）：这一轮自己的请求（不含前面的对话摘要）、它所服务的原任务（续轮、催它接着做、计划都指回原任务）、续轮所接的那一行、所带摘要的正文与来源、重做时要再带上的 `@` 挑选。报告、计划原任务、提交说明、会话摘要、后续摘要和页面折叠都读这份记录，不再在发给模型的正文里找【前面的对话摘要】【继续上一轮】等标题来拆分；没有记录的轮次按模型读到的原文显示。

**不改、不截你的原话（决定 91）。** 摘要、续轮、提交说明里引用你的请求、补充、审查意见和步骤备注一律整段引用；摘要放不下时写明原话全文在哪份材料里，并给摘要轮附上材料 `EARLIER_WORDS_TITLE` 供模型按需读；写摘要的那次模型调用拿不到这份材料，给它的材料只说下一轮会整段带上。给模型读的这些说明是英文单份，你的原话照原样。重试原因、交付说明、给知识库的查询与给其他插件的会话摘要都不截；@ 选的每一项都和 ＋ 的挑选一样按平台的上限读（见 [PROLOGUE-AI.md](../../../docs/platform/PROLOGUE-AI.md) 里「The person's picks」一段）；这一次选的读不到时在开轮前点名拒绝，重做或接着做时带上的原轮 `@` 读不到就不带，并在这一轮开头以结构化数据（`mentions_left_out`）点名。在工作树里进行的一轮（包括给它的补充）不从项目文件夹带 `@` 的内容，而以结构化数据（`mentions_read_in_worktree`）列出路径，由它在工作树里自己读。页面输入框不设 `maxlength`，粘贴的内容不会被悄悄截掉；委派的拒绝与退回理由超过委派信能存下的长度（Runtime 投递记录的上限）时明说拒收，不截。会话标题不截第一句：新会话先显示「新编码会话」，不论这一轮由页面、排队还是委派开始，这一轮的跟随作业都会在会话仍未命名时请模型另起一个可改的标题（`coding.session-title` 指令，宿主按 `{"title": "…"}` 校验，失败时保留默认标题，原回复可在发起起草的轮次展开查看），你已命名或在模型写时改过名的会话不改。委派建出的会话标题照你写的或未命名标记存，「委派」只是 `delegated` 字段，显示时按语言加上。

本片遵循 [Memory spec §9.4](../../../specs/prologue-memory-strategy/spec.md#94-c0-首期产品配置与采用决定)。作者证明、同身份不可改文和当前权限不可配置关闭；已有 Host/Agent Adapter 可替换，未接原件读取时明确不可用；用户仍只操作原输入框/继续按钮。聚焦验收为 `tests/coding-original-inputs.test.ts` 与 `tests/coding-continuation.test.ts`，覆盖真实 HTTP/SDK、重启、同输入重试与派生来源拒绝；不代表来源形成或整体 Memory P0 已完成。

## 开发要求

每个需要在后台列表展示的会话保留自己的总览行。会话变更只更新它自己的行。

环境检查只展示成功读取的事实；公开读取的失败outcome、目录截断或实际异常使该分区为unavailable，不能代入零值或空集合。取消仍沿原调用拒绝。检查结果类型由`environment-state.ts`一处定义，页面原位重试复用state读取；非仓库和无HEAD仓库不请求不适用的工作树检查。环境卡安装由`drawEnvironmentReadiness`一处负责，轮次和环境读取顺序均可恢复控件。本地公共renderer输出保持交互属性，模型正文仍走内容净化。

Coding 环境页展示 Git、工作树和 code-intelligence 检出的语言服务。`@文件#定义` 的选择器从本机已安装的服务读定义；选中的定义以文件版本、名字和整行范围作为引用随这一轮传入，开轮时平台以 Coding 的身份、用同一个只读符号动作按名字重新找到它（文件改过时找同名的唯一一个，否则同一行的那个，再否则点名拒绝）。选择器和开轮的读取都只用 `workspace:read`。服务通过标准输入接收已授权的文本，在只读、断网的隔离进程中工作。服务缺失或隔离启动失败时，选择器显示原因。

Coding 的 `coding.subject.state` 只读当前原记录的 active / archived / deleted，不读 Run、不启动 SDK。通用 subject reader 在读取前后核归档和原映射；已归档原件仍由本人原详情入口查看。Search 的更新版本保留原 updated_at/state；资料内容版本只由原有界 title/summary/content 生成 `content-v1:` token。下一轮方式存在 Coding 自己分区库的 `coding_next_configuration` 表里（只在本机，不随同步传输）；方式改变时，配置与 updated_at 在这个库的同一写事务内提交，原 record guard 失败或写入失败不留下新的方式。直接回归：`tests/coding-subject-source.test.ts`、`tests/knowledge-source-retention.test.ts`。

Coding 完成后，原 `follow` 作业仅对已成功回执的 completed Run 调用 `memory.learning.enqueue`。持久任务再次进入当前安装的 `memory.learning.run`，该调用内等待 `memory.learning.form`、SDK 形成、晋升与 ledger 完成。Coding 用自己的同步 SessionStore 核全部实际 Coding 来源 Session 的归档、项目与 runtime 映射；不把闭包存入队列。默认 reviewed 留待审候选，未装配来源主人或持久队列时不旁路提炼。补账仍沿原 SDK 合同：已成候选后 App 投影失败，原操作的有界重试可能再次调用提炼模型，再 replay 同一候选/版本；不能宣称模型 exactly-once。来源归档后的拒绝只挡后续派发和写入，先前已确认的 SDK 事实保留。直接回归：`tests/coding-memory-learning.test.ts`。

Coding 通过原项目内容目录声明“编码会话与草稿”集合，元数据、完整计划、未发送文本与待答内容作为同一项目一致性单元；不读取 Runtime 的私有存储。源端目录、执行 Session、状态、命令/步骤缓存和确认权限不传输。新设备仅得到可编辑的未确认草稿；已有设备保留自己的 Runtime 绑定。活动执行、待核对状态或未结束后台命令期间拒绝替换及删除，稍后重试，不运行云端任务。计划与输入的编辑高水位由 Coding 的授权事务维护，删除后保留；恢复只提高目标版本，旧编辑不能覆盖。Coding 的库从第 1 版起，错版拒绝，不就地补表。真实 Host/Rust/WASM/临时 D1/R2 的大正文往返与 owner 负例已有验证；正常输入路由和浏览器防覆盖已接入并有定向验证，SDK 会话正文沿唯一 Agent Host 的公开导出接口保存为派生只读历史，保持每个原 SDK Session 的独立来源；SDK 仍拥有原执行账本，接收不导入执行授权。新的会话可以保留之前设备的历史段。归档校验、展示和双 Home 往返正在定向验证，不能称真实设备或公网验收完成。

`CodingSessionStore.inputs` 是未发送输入的唯一业务 owner。读取会话返回 `input_revision`；写入文本或待答字段使用 `coding.sessions.update`，遵循决定 88 / 裁决 28 D6（`S-117`）：本机保存采用最后写入生效并单调递增 `input_revision`，同时返回被覆盖的 `previous_inputs` 供一键撤销；`expected_input_revision` 仅作可选观测基线，不再以单人 CAS 拦截保存。非法草稿格式或非法版本号仍返回 400 且不改写同请求其余设置；其他字段仍可独立编辑；动作仍仅 LOCAL，不新增 MCP 工具。窗口缓存保存基线并在覆写早先版本时展示非阻断一键恢复提示；已接受 Run 通过 `clearIfUnchanged` 仅清除启动时捕获的同版本、同正文，不清除后来的输入与待答内容。验证：`tests/security-invariants-coding-inputs.test.ts`（真实 SDK、本机 HTTP 模型替身）。

- 负责：参照 App：编码会话、每轮执行、委派，以及它们产出的变更集、报告与图；自己固定的报告和变更怎样变成可复制的 Markdown 正文（`coding.results.document`），以及自己成果的列表。
- 不负责：模型选择、凭据、批准决定、命令执行本身；别的插件拿到这份正文后怎样加标题、来源和指纹（Shelf 的副本归 Shelf）。
- 公开入口：`@molis-ai/molis-work-plugin-coding`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（变更集的逐行比较 `compareTexts` 与 `splitLines`；变更阅读器与子任务合并预览的比较视图用它的 `/diff-view`；页面用它的 `/rich-text` 浏览器入口显示模型文字，按 SDK 的可选 peer 声明 `micromark`、`micromark-extension-gfm` 和 `sanitize-html`）。会话库是 Coding 在每个分区自己的一份库 `<partition>/libraries/<plugin_uuid>.db`（按插件 UUID 命名），平台借的 `context.services.database`（合同 `platform/plugin-database`），Manifest 的 `databases.partition`（`src/database.ts`）声明表，删项目时整份删掉；宿主不再递原始库句柄。执行入口的四个输入也不再由宿主注入（切片 C2 起 `CodingExecutionPorts` 已删）：模型表与可用性是 `services.model`（权限 `model:read`），Goal 标题是 Goals 的公开读动作 `goals.list`，角色的列表、能不能选与默认是 `characters.roles.list`，会话没有自己的选择时的有效角色是 `characters.roles.resolve`，「宿主就绪」不再有等待（见下「不变量」）。方向：只依赖合同、SDK 与声明过的 Module/Service/UI 包；不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 前台 HTTP/动作调用把原信号、beforeEffect 与同步 checker 传到实际 Host/SDK 写点；报告、变更、计划与启动的最后一次等待后再核。已经接受的 Run 由激活的后台作业 `follow` 跟到底，等待结束后的下一轮由作业 `wake` 接起（`services.background.keep`，Manifest `background.jobs` 声明；PG-038）：只有安装自己的授权，写之前过作业的检查，平台在激活停止、撤权、项目或 Home 关闭时停它们，作业里的计时器带作业的 `signal`。
  - 后台命令读取失败保留最后事实并标未知；activation ready 后恢复持久等待消费者，服务临时故障退避重试，Runtime 不支持 waits 时明确拒绝并停止该消费者，stop 释放。委派保留已经提交或未知的原目标、原信，只能核对同一封信继续送达；失权不得返回受保护正文。
  - 收下交付先检查材料容量（每轮最多 200 项：前 30 项内联，第 31–200 项生成按需目录并钉住起始版本），已有同版本引用不重复添加；合法插步的当前 SDK 图和用户评价一起固定进报告，后续变化不改固定版本。
  - 模型与 Agent 只经 Host 注入的 Prologue 能力，不直接依赖 SDK。
  - [浏览器富文本](src/browser/rich-text.ts)用 SDK 的 `/rich-text` 显示发言、子任务结果和报告。路由和动作只给原文、通知类型和指纹。接续摘要的开场只显示一次，回答开头照抄的压缩标签（`[retained …]`、`[historical …]`）只在显示时略过。报告来源和通知按当前页面语言取词。正在跟随的那一轮由页面按平台流里的事实更新（`src/browser/live-round.ts`），正在写的回复只重算还没写完的那一段（`writtenHtml`），写完的段落只画一次。
  - 页面采用独立 `srcdoc` 帧隔离（`C-10`），Coding 仅渲染自身页面与自有文件面板（`files-face.ts`），不再通过旧 `ui.embedded_plugins` 向页面 DOM 注入 Git 或其他插件的 HTML/脚本；Git 与 Diff 各自在自身独立的 `srcdoc` 帧内渲染与运行。
  - [代码着色](src/browser/main/code-paint.ts)只在会话框内运行。流式代码保留已显示的节点，复制读取原文，变更行按帧着色。
  - [变更阅读器与合并预览](src/browser/change-view.ts)从原始变更和版本引用生成差异。SDK 的 `/diff-view` 负责比较、显示与复制补丁。`codingNetChange` 沿用统计时的判断，只在写入均已生效且前后能衔接时提供净改动。切换并排或统一布局复用当前变更，保留阅读位置与行评论。
  - [交互数据](src/interaction-data.ts)按调用语言准备问题、操作卡和下一步，技能只附名称和选择来源。浏览器通过公开 SDK 显示卡片并用 `host.interaction` 恢复草稿、绑定回答。下一步按顺序触发现有控件，执行前照常核对权限与版本。一轮结束后接着做什么只在它自己的收尾卡上，不在这一行重复。
  - 执行入口的输入都走平台服务与公开动作，宿主不替它递（specs/coding-plugin §H，W5-01-CODING-23–31；PG-047、PG-086、PG-091、V-13）：
    - 模型：Manifest 声明 `model:read`（必需）与 `model:invoke`（可选）。可选的模型是 `context.services.model.choices()`，选定的模型用 `availability(selection)` 核对；`complete()` 在这里不可用（一轮的模型请求归 Agent 运行时）。`model:invoke` 只管三处显式起草：提交说明、会话标题与历史摘要经平台动作 `agent.draft-text`（`src/drafts.ts` 的 `codingDraft`，经 `services.actions`）；关掉它，提交说明的路由答 `plugin.grant_denied`，历史摘要退回 Coding 按记录整理的那一份（PG-035）。全仓库只有这一个模型表来源（V-13），`models.ts` 的 `codingModels` 是唯一读取处。
    - 就绪：路由入口不再等 `execution.ready()`，Agent 能力在被调用时自己初始化。恢复起来的唤醒循环（`wake-loop.ts`）遇到暂时读取失败按 5–30 秒退避重试，不依赖页面查询重新启动；Runtime 明确不支持等待续接时才结束该消费者。
    - Goal 标题：读 Goals 的公开读动作 `goals.list`（`goals-actions.ts` 的 `GOALS_ACTIONS.list`，plugin 受众，能不能调问统一权限服务）。首屏目录通过 `goal-titles.ts` 的 `codingGoalTitles.known` 读取已有标题。查询只刷新内存；独立后台观察每 5 秒读取并保存标题及会话状态到本插件存储，选择 Goal 的命令也会记下标题。查询不写持久记录、不启动唤醒；后台观察在停止或撤权后结束。还没读过的 Goal，目录第一次绘制显示 Goal 的 id，路由一读就换成标题。
    - Character：一次读 `characters.roles.list` 拿到本项目的角色（个人工作里是本人的原件）、各自能不能选与原因、两层默认；会话没有自己的选择时，开第一轮前读 `characters.roles.resolve`。Coding 只存稳定引用（`{kind:"project",member_id}` 或 `{kind:"personal",character_id}`）和标题，版本由 Agent 宿主起跑时钉住；本机程序与工作目录的 `characters.execution` 只给本人。两个读取经 `services.actions` 直接调用，声明 `permissions: []`，不需要授权（role-service-design §5）。
  - 固定成果的正文只有一处写法：`coding.results.document`（定义在 Coding 自己的公开入口 `@molis-ai/molis-work-plugin-coding/contract`（`src/contract.ts`，PG-111），Coding 的 Manifest 声明的就是这个对象，处理器在 `results-document.ts`；plugin 受众的查询，权限 `artifact:read`，输入 `{ reference }`，输出 `{ reference, title, saved_at, markdown }`）。它用 `readOwn` 读自己的版本，已归档、不属于当前项目、不可用、不是报告或变更、成果里的身份与引用不符，一律以 `coding.shelf_material_invalid` 拒绝；别的生产者的版本由平台以 `artifacts.plugin_denied` 先拒。不动 `coding.artifacts.preview`。消费方（Shelf）经 `services.actions.dependencies` 按角色发现它、能不能调由统一权限服务答，宿主不拼这段文字（W5-01-CODING-01 至 -14）。
  - 自己的报告、变更、计划列表经 `services.artifacts.listConsumable({ producer_plugin_id })` 只列平台记在 Coding 名下的版本，再按类型分（`outputs.ts` 的 `codingOutputReferences`；别家同类型的版本不列也不读，BL-375）；宿主不再给列表端口。已归档或不可用的版本不在列表里。
  - 按精确引用消费材料与报告；生产者发布新版本不改写在跑的任务与历史报告；归档、删除或超限显式拒绝，不截断或偷换版本。
  - 目标变化拒绝旧确认，同一确认的重试读取原回执；不替换下一轮关联、不自动发起任务或验收目标。
  - 提示词与方法正文随目录条目声明，Manifest 只写声明。
  - 设置页通过 `workbench.settings` 进入独立 `srcdoc` 框。[设置页入口](src/browser/settings/document.ts) 从 `host.view.initial` 读取项目、运行时和公开连接资料，在框内生成 MCP 表单并加载自己的 `src/settings-styles.ts`。没有选定项目前，只按清单的 `settings_overview` 展示说明和角色，浏览器不启动插件脚本。项目启用操作由工作台承接。
  - 路由只做装配：委派信件的视图（`delegation-view.ts`）与等待/唤醒的判断和文本（`waits.ts`）是纯函数，不读存储、不调宿主。
  - 主页面登记 `UiPageContribution.descriptor` 和 `clientFactory: new URL("./client.mjs", import.meta.url)`。[浏览器入口](src/browser/workbench-factory.ts) 和页面部件打成一个 ESM 模块。和 Pages 一样，esbuild 把部件放入同一个函数作用域，构建时合并其中的重复字符串，默认导出供隔离框挂载。`tsconfig.browser.json` 检查整个浏览器目录。主页面在 `src/browser/main/`：`mount.ts` 按固定顺序装配（`mount-core` 建页面对象，`mount-composer` 先建草稿再建经它保存的部件，其后是任务板和标签、工作部件、事件、表单、发送与刷新）；页面记的东西只在 `main/page.ts` 的 `State`，建好的部件在 `Refs`，所有函数收同一个 `page`，模块里不留 `let`；点击是 `main/click*.ts` 的规则表（选择器互不相交，第一条命中的执行）；请求只经 `main/request.ts`（路由取自 `host.pluginRoute`，不写插件 id 与 `/api/plugins/`）；页面文字是 `coding.*` 稳定键。编辑框的草稿（`src/browser/draft.ts`）输入框归哪个会话只看 `owns`：换到别的会话后、它的首次读取认领之前，敲字、追加、保存都不写进它。
  - 工作台只挂载一个主区。原有的 `navigator` 入口打开同一个页面，四个导航面共用主区左栏。首次可见时，`coding.stage.read` 用本项目的 `CodingSessionStore.list` 读取本人未归档的会话，经 `toDirectoryEntries` 只投影标题、状态、更新时间、目标分组和标识。此查询沿用会话列表的 `artifact:read`，只接受空对象，不能指定别的项目或身份。草稿和运行详情继续走会话读取。
  - 完整状态返回时，目录按会话 ID 更新首屏链接，保留正在点击的目标和键盘焦点。子任务、单独一轮、这轮执行的计划和（旁边放不下时的）任务板，都开在对话自己的标签里（`main/records.ts`）。子任务的标签开着时，工作台输入框里的话只送到这件子任务；关闭后回到原会话的草稿和打开它的那一处。可用 [子任务实操测试](../../../tests/coding-subtask-page.e2e.test.ts) 验证。
  - [页面装配](src/browser/workbench.ts)按挂载位置区分设置页、右列的任务板和主区。主区在宿主给的 `root` 上写入原有布局和会话行，按 `host.projectId()` 与 `host.route()` 构造当前项目的链接与草稿标识。Git 和 Diff 分别在自己的框内运行。步骤与输入回执的独立测试直接打包对应的浏览器模块。
  - 本人发出的话由 `browser/input-receipts.ts` 送：开新一轮的话从按下发送起就在对话末尾（`open`），到会话读取里出现这一轮为止；被拒、取消或排队时撤回，原稿一直在输入框里。回执丢了就按原请求的标识在会话里查，查到算送达，没查到可以用同一标识再发。
  - 任务板只显示宿主的对话任务板（`host.boards.follow`，[CUI-20～22](../../../specs/conversation-execution-ui/spec.md#conversation-board-checks)），不从轮次或计划推算。宽处是工作台右列的 `tasks` 视图（`browser/side-board.ts`），它自己跟随；对话只告诉它是哪段会话、哪件开着，并在自己的标签里打开点中的那件（`main/board.ts`）。两处共用 `browser/task-lines.ts` 的字和画法。固定计划的版本、步骤回报、修订、验收与恢复在计划的标签里（`browser/plan-progress.ts`），数据来自会话读取的 `round_plans`。
  - `coding_sessions`、`coding_plan_drafts` 只由本包读写，而且只经 `services.database`：`CodingSessionStore` 在 `plugin.ts` 的 `start` 里用它建，宿主没有借出这项服务就启动失败（不退回别的路径）。读是同步的 `get/all`；每一种写都是 `async`，第一个参数是 `beforeEffect`，在 `transaction(beforeEffect, 同步体)` 里提交，一次逻辑写动几行就是一个事务（开一轮的改名与置运行中是 `roundStarted`）。`beforeEffect` 取自调用：动作和路由用这次调用的 `beforeWrite`，后台跟随者用「激活还在、没有更新的一轮」（`stillFollowing`），唤醒循环自己开的一轮用「激活是否已停止」的检查（W5-01-CODING-15–21，V-14）。新增写要照这个形状，不直接拿库句柄写。`action-cards.ts` 里手写的 `beforeWrite.assert_current()` 保留：它守的是私有存储里的 `compareAndSet`，不是库事务。项目里的后台任务面板（PG-043，C4）问 Coding 自己的一个查询：`src/home-background.ts` 的 `coding.background.tasks`，项目范围只读（`isProjectReadQuery`），权限只有 `artifact:read`，由 `CodingSessionStore.backgroundSessions` 读本库里进行中、等人处理或留着后台命令的会话（解析不了的列当作没有，只读、不建表、不写）。首页跨项目的列表不调它（第 108 批 V17，S-49）：`CodingSessionStore` 每次写会话都在同一事务里经 SDK 的 `overviewRows` 往本库的总览表写一行 `background_task` 摘要（`codingOverviewRow`），宿主 `apps/local-host/src/home-overview.ts` 只读这些行，不认识 Coding、不唤醒休眠的分区（W5-01-CODING-32–39、50、51）。会话在 Home 进程启动前就记着「进行中」的，答案里写成「需要核对」（停/起 Coding 不是重启：那一次激活晚于轮开始不代表轮被切断）；停掉后台命令是行上的动作命令 `coding.background.stop`（会话面板里的停止走同一个动作的路由 `coding.background-stop`），平台只认回答方自己的动作。
  - 一轮的建议（`offers`）落成会话的操作卡（specs/ai-interaction-experience D25）：存在插件私有存储的 `cards:<session_id>` 下，整份用 `compareAndSet` 原子替换；每条建议按 `offer_id` 只落一张，落卡在调用自己的 `beforeEffect()` 之后，建议的动作此刻已不在这一轮的授权里就不落。卡只经宿主的 `agent.offers.run` 执行（只跑建议点名的那个动作、过动作自己的输入检查），点击以卡的修订号认领，第二次点击不再执行；结果按失败的 kind 记（D26）。页面路由 `coding.card-run`、`coding.card-dismiss`；角色 coordinator、builder 带 `suggest-action`。
- 改动后必跑：`node scripts/run-tests.mjs tests/coding-action-cards.test.ts tests/coding-effect-control.test.ts tests/coding-session-effect-control.test.ts tests/coding-store.test.ts tests/coding-session-follow.test.ts tests/coding-surface.test.ts tests/coding-rich-html.test.ts tests/coding-change-html.test.ts tests/coding-interaction-html.test.ts tests/coding-next-steps.test.ts tests/coding-changeset-http.test.ts tests/coding-subagents-http.test.ts tests/coding-runtime-regressions.test.ts tests/coding-material-consumption.test.ts tests/coding-background-wait.test.ts tests/coding-background-tasks.test.ts tests/host-log-catches.test.ts tests/coding-message-wait.test.ts tests/coding-session-messages.test.ts tests/plugin-client-bundles.test.ts tests/coding-actions.test.ts tests/coding-client-scripts.test.ts tests/coding-ui.test.ts tests/coding-task-lines.test.ts tests/coding-task-board.e2e.test.ts tests/coding-process.test.ts tests/coding-process.e2e.test.ts tests/coding-send.e2e.test.ts tests/coding-live-round.test.ts tests/coding-live-round.e2e.test.ts tests/coding-screen-polish.test.ts tests/coding-companion-stages.test.ts tests/coding-workbench.e2e.test.ts tests/coding-artifacts.test.ts tests/coding-capabilities.test.ts tests/coding-companion-inputs.test.ts tests/coding-delegation-waits.test.ts tests/coding-history-summary-http.test.ts tests/coding-mcp-settings-client.test.ts tests/coding-product-http.test.ts tests/coding-companion-http.test.ts tests/builtin-plugin-agent-texts.test.ts tests/coding-results-document.test.ts tests/shelf-coding-results.test.ts tests/shelf-coding-results-platform.test.ts tests/coding-input-ports.test.ts tests/coding-goal-context-http.test.ts tests/coding-characters-http.test.ts tests/project-plugin-startup.test.ts tests/plugin-model-service.test.ts tests/security-invariants-plugin-installations.test.ts`
- 相关手册：[docs/platform/PROLOGUE-AI.md](../../../docs/platform/PROLOGUE-AI.md)、[skills/molis-prologue-ai/SKILL.md](../../../skills/molis-prologue-ai/SKILL.md)、[skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md)、[specs/coding-plugin/spec.md](../../../specs/coding-plugin/spec.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

Coding 客户端及子面板共享 Host 注入的 UI 挂载生命周期。页面不轮询：会话行的每次变更（页面命令、跟住一轮的 `follow`、唤醒、后台观察）由 `CodingSessionStore` 在提交后经 `services.ui.invalidate` 带上那个会话（`coding_session`）通知，话题是本插件视图与总览，时间或状态变了再加搜索；Agent Host 里的变化也由插件自己通知：跟住一轮的 `follow` 作业在这一轮的阶段、各步工作（子代理的在内）、提问或任务板变了时通知那个会话；人让一个子代理重试、加次数、作答或接着做时，`follow` 作业跟着那个子代理（`subtask-follow.ts`）直到它停下，每次变化通知父会话。页面用 `host.onRefresh` 重读概况、写手目录、打开着的审查与已归档列表，通知点名的是当前会话（或没点名）时才重读会话本身；读取进行中又来的通知在这次读完后再读一次，不丢。正在跑的一轮由页面经 `host.runs.follow` 跟随，逐帧画出（`browser/live-round.ts`）：流给出这一轮的最新事实，问题卡、建议卡和写后检查仍随会话读取带来；断流后重读并再次跟随。会话页每次重新显示时自己读一次；Manifest 的 `conversation` 视图声明 `revalidate_on_focus`（在设置里改过的模型、目录与工具不给 Coding 发通知，回到窗口时重读），`directory` 视图声明 `revalidate_on_visible`。隐藏时停止跟随和时间显示，卸载取消本机请求并释放监听、观察器和定时器。设置页的 MCP 区块已迁入 `workbench.settings` 不透明 `srcdoc` 帧（SLIM-06 6B），经同一帧内请求与声明刷新工作；在那里启用 Coding 后原地读取，不整页重载。草稿仍按原业务规则保存；界面关闭不会停止服务端运行。结果索引在 `src/browser/results-index.ts`，经浏览器类型检查与 esbuild 打包后嵌入既有客户端资源；沿用同一个挂载生命周期，不新增网络资源或宿主接口。

后台 Run follower 是激活的 `follow` 作业，用安装自己的授权和作业的取消信号；停止/待核对状态产生 v1 `run-updated` 刷新提示，携带开始时确认的工作区和原 Run 引用。它不宣称文件已修改，也不将通知失败改为 Run 失败。

`coding.runs.control` 的现行合同包含中途 `switch-model`、补充要求的 `key` 与 `mode`，文字、数字、日期、日期时间题的回答 `value`（T1），对象引用题的回答（`value` 是选中的对象，T2；标题由宿主按对象主人现在的写法换掉），撤回补充与补充的 `about`（回执 3b-2a），以及补充的 `source`（BL-144：`host` 是宿主转交页面代写的话，这一轮记成说明，不记成本人的话）；页面交回问卷卡的字段原样（`values`），由路由用插件开发包的 `questionAnswer` 读成回答再交给动作。固定旧版本的引用明确拒绝，不保留别名或读取旧形状；页面仍走原 HTTP 路径并动态取得现行动作，LOCAL 仅本人可用，MCP 不暴露此控制。验证见 `tests/coding-actions.test.ts` 的 W2-18-CODING-CONTROL-VERSION-01。

Coding 的目标目录、当前约定/状态、进展保存和回执按 id 和版本调用 Goals 注册的五个动作（`src/goals-actions.ts` 的 `GOALS_ACTIONS`：list、contract、state、progress、receipt，只带 id、版本、读写类别和 `goals:read`/`goals:write`，以及 Coding 读用到的字段）；检查输入、受众和权限的仍是 Goals 注册的那份动作，`tests/goals-contract-ownership.test.ts`（RAC-1773）把这里的每一项对到 Goals 的实际动作。Coding 不 import Goals 的合同或实现、不再消费四个旧 typed 协议。Manifest 声明 Goals 读写权限，实例资格取 Host 启动名单的真实 definition；每次路由调用传原取消、提交前复查与同步尾检。目录页仍取100项；固定报告的进展确认只读当前事实，创建给模型的目标材料才执行20k长度约束。

## 补充原件边界

`coding.runs.control` 的本人补充由受保护 HTTP 的 `original_input: {input_id,text,use:"supplement"}` 信封证明；Host 剥离信封并绑定当前安装/动作，`key` 必须为 `send.<input_id>`。业务 `source` 不授予作者身份，无证明按 Host 输入。原话与拼接模型正文分别沿现 SDK 输入主人保存，重试复用同一键，不另建正文记录；初始输入仍用原有无 use 信封。验收见 `specs/ai-input-receipts/spec.md` MIX-IN-01–03。


从断点继续时，页面只指明接哪一轮（`continued_from` 加 `resume: "from-stop"`）：新一轮的任务原样是那一轮的原任务（按开轮记录读出），上一轮做了什么由 AgentHost 按自己的回执另给一份材料（[Prologue AI 手册](../../../docs/platform/PROLOGUE-AI.md)），其中子任务只带 `continuation_task` 中已证明的精确说明；raw `task` 留给历史查看。未知开场明确提示没有带入，不隐去子任务身份、状态或普通 assistant 结果。主会话摘要仍以 App 已保存 task 与合法对话形成，不能因历史归因拒绝而改用 raw SDK 历史兜底。见 `tests/coding-continuation.test.ts`、`tests/agent-continuation-facts.test.ts`、`tests/prologue-subagents.test.ts`。

本人归档/恢复继续使用 `coding.sessions.update` 的 archive 布尔值：原忙碌/恢复检查后先 SDK archive 再业务归档；恢复先业务位再原 SDK restore。草稿没有 Runtime 映射时只改业务位。两侧失败保留实际状态，由本人明确再选，不反向补偿。`coding.sessions.list`/`GET /sessions` 是本人严格分页目录，按平台分页原语收 `cursor`、`page_size`（不写时为 50，不设上限），回 `items`、`next_cursor`；游标绑定项目、归档选择和原排序位置，不读取 Run 正文；刷新时一次读回已显示的条数，列表不缩回第一页；原目录的已归档切换和恢复使用同一 owner 入口。

原独立目录 surface 由同一 workbench client 挂载，沿 services.ui.invalidate → SSE → host.onRefresh 刷新，使用同一 bounded query、owner PATCH 和归档确认框；恢复保持原 Session 身份。行内链接与操作按钮为并列交互元素。定向回归为 tests/session-lifecycle.test.ts、tests/memory-source-owner.test.ts、tests/memory-learning.test.ts 与 tests/coding-memory-learning.test.ts。


## 选中资料的派发边界

subject-state 可向 Kernel 提供当前 owner 的同步 getter：每次读真实 sessions.get，区分明确缺失与权限/数据库失败，并报告原 runtime/session 映射。草稿同样受归档检查，不初始化 SDK；无 observer、epoch 或第二映射表。

### 本会话记忆的绑定读

`coding.sessions.binding.read` 为 user-only、artifact:read 的 `GET /sessions/:sessionId/binding`，严格输出业务 session_id/project_id、原 runtime 引用或 null、archived；只读原业务记录，零执行创建。runtime_session_id 在同一原事务中只能 null→实际 ID；同 ID 幂等且不改时间，改绑/清空返回 `coding.session_binding_conflict`。Memory 的受保护入口经此主人、当前唯一安装和 SDK 持久 owner 求交；业务 id 不是 SDK 身份或写许可。

保存的跨设备会话历史以 SDK 官方导出包的完整事件记录为派生快照；源端在选中上传后通过同一 Prologue Runtime 读取，真实运行未结算时保留队列。目标端只读，不导入批准、执行身份或检查点。`coding.runs.list` 的 `history_before` 对保存历史单独分页，`before` 对本机执行分页；两者不能混用，页面仍使用原 GET 路径，旧动作版本明确拒绝。

提交说明由 Coding 经 `/commit-draft` 起草，不再经旧跨插件 JS 注入直写 Git 客户端内存；Git 在其独立 `srcdoc` 帧内管理草稿与提交审阅。

共享输入材料（QEA-41～46）：父页来源选择随本次提交进入 Coding，与已保存的下一轮材料按完整引用去重；本次选择不写入长期 materialSelections。运行中补充只携带此次来源，三种交付模式都先经同一 owner 读取，再作为资料附到模型正文；原话仍由受保护 original_input 与原 Runtime 记录保存。等待另一轮结束前先验证引用，真正开始时再读。不可读项按提交快照定位，来源条与已保存选择各自恢复，移除不自动重发。未知回应仍由本人显式同 key 重试；正常读取中的真实 Run/queued_inputs 回执调用公共 composer 成功回调，只结算原提交文字与材料，后写内容保留。
