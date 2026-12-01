# 术语表

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：只守 `C-01..C-12` 硬安全底线、`L5-01..L5-14` 物理底线与【不干涉原则 / 平台-插件彻底解耦（`S01..S22` Opt-In Manifest）】，全员插件统一为唯一 `plugin_uuid`、独立分区库、单扩展进程与按需懒加载 `srcdoc` iframe（零运行期签名与插件版本号），登录仍为必需（已登录后断网或登录过期只暂停同步、不锁本机数据），权限与跨能力同域默认放行收口至 `UnifiedPermissionService`（默认长期有效、卸载重装不清理），Plugin Studio 重塑为特化 Coding Agent。
> 本文中涉及旧 `WorkDelegationStore` 有限委托、输入只读/唯一输出项目目录、双实例插件、发布者签名、`consumes` 二次白名单、升级失败诊断号 / `home rollback` / `upgrade_compatibility` 与 `packages/im-ui` 的词条仅为过渡期现役记录，将于 `113-3`～`113-8` 随代码同步删改。

状态：现行（2026-10-08，按 main `bf99c8cb` 的代码核对，并按同日全部 27 项用户决定修订；2026-11-15 补 §2.9 记忆四项；2026-11-17 补有限委托、人审、可信决定、受保护入口、批准来源与提交意向，并经用户批准落定 §4 U1～U7 界面统一用词及内部黑话禁用规范）。第 5 节的代码改名尚未全部执行。

这份表回答「同一个东西在仓库里该叫什么」。依据是用户 2026-10-08 的决定（`specs/archive/repository-anti-corruption/spec.md` §1「术语表收敛范围」）：文档里一个概念一个名字、一个定义；代码内部标识符随之改名；用户看得见的用词变化先列清单、经用户批准再发。任务来源是 `docs/prompts/repository-anti-corruption.md` §4.15。

## 0. 怎么用

- 「用名」一栏是文档、spec、Skill、代码注释和新标识符里唯一的写法。「旧称」不再用于新写的内容。
- 三种名字分开记：文档用名、代码标识符、界面文字。界面文字只在「界面现状」里记录，改界面用词要用户批准（第 4 节）。
- 代码里的旧标识符在第 5 节的改名完成前仍在，各条的「代码」是读代码时的对照。持久化或合同里的标识符（动作 id、字段名、权限串、表和列）改名等于改数据或合同，按 `AGENTS.md` 的合同规则先经用户确认，第 5 节单独分类，不默认执行。
- 增删或改名一个术语，在同一个 PR 里改本表和第 4、5 节的清单。
- 界面文字最终存成翻译词典的值，词典的键不随措辞变；术语怎样对应键见 2.7。
- 已有定义的相邻词不在这里重复：Module、Horizontal Service、平台产品服务、Plugin、App 见 [ARCHITECTURE](ARCHITECTURE.md) §3；Home 见 [PRODUCT](../../PRODUCT.md)「Platform and Plugins」（一个 Home 一个常驻宿主）和 [HOME-DATA](HOME-DATA.md)（Home 下每个库与文件归谁）；「每项事实一个主人」和包的成熟度见 [SSOT-MATRIX](../SSOT-MATRIX.md)。

## 1. 速查

| 用名 | 一句话 | 界面现状 | 旧称与易混写法 |
| --- | --- | --- | --- |
| 动作（Action） | 一项已注册、带版本和输入输出合同的可调用操作；所有入口调用同一份 | 能力（指目录条目）；动作（指页面推荐按钮，见 U1） | 能力、函数、工具（指目录条目时） |
| 动作目录 | 动作服务按调用者算出的、当下可发现的动作清单 | 能力库 | 共同目录、能力目录、能力板、动作库 |
| 动作服务 | 注册、发现、授权、调用动作的共用服务 | 能力服务 | 统一动作服务（全称，可用） |
| 有限委托（工作委托） | 本人对一项工作或持续工作选定的权限方式、范围和有效期；跨轮、等待和重启复用，越界、撤权、停止或内容变化后不再沿用；事实归 `horizontal/agent-host` 的 `WorkDelegationStore` | 授权与审批 | 持续授权（只说方式时）、工作权限（笼统时）、delegation grant（代码） |
| 统一权限服务 | 全仓唯一的授权判断与记账服务（`UnifiedPermissionService`，合同 `platform/permissions`，实现归 `horizontal/project-approvals`）：授权按（作用域、主体键、能力）长期有效，只有本人手动撤销才失效并即时中止在途写入 | 权限与放行 | 各自的 `*-authority`、`*-policy`、`*-grants`、有限委托（第 113 批起收口到它） |
| 调用主体（`CallPrincipal`） | 宿主签进调用上下文的「谁在调」：本人、助理、子代理、定时任务、工作流、插件（插件发起的 AI 工作也算这个插件）、外部 MCP 客户端或平台自身；永不从输入读。「是不是本人直接操作」只用 `isDirectHuman` 判 | 无（内部） | `isPerson`（各处口径不一的旧判断） |
| 效应（`EffectClass`） | 一次调用对外界的影响档：`read`、`local_write`、`exec`、`external_send`、`destructive`；只有后两档（`C-08`）默认要问 | 无（内部） | 动作的三值 `effect`（第 113 批原地换成五档） |
| 资产 UUID 与资产引用（`AssetRef`） | 每个对象、固定版本、文件一个 UUID，事实只在主人库里；别处只存「主人 ＋ 资产 UUID ＋ 当时的信息」，现况向主人读（合同 `platform/asset-ref`） | 引用、原对象已不在 | 跨库同提交、在别处复制一份事实 |
| 人审（显式人审） | 某个动作在生效前必须由有权限的真人，按当前对象与版本作出决定；AI 代批、bot、插件自报都不算 | 待审批、人工确认 | 审批（泛称）、approval（混用）、确认（指一般确认时） |
| 可信决定 | 本人经受保护入口提交、由平台记录到项目库 `project_review_decisions` 的不可变决定；记录决定、对象版本、选项、原入口与本人出处 | 审批来源里的本人决定 | 审批记录（指一般审查时）、平台批准（不准确） |
| 受保护入口 | Host 为可信决定签发的唯一入口：Web `/api/project-approvals/*`、CLI `review-request`／`review-decide`、管理 MCP `molis_work_v1_review_request`／`molis_work_v1_review_decide`、验收卡 `/api/acceptance/decide`；身份与 `ActionUserAction` 只从入口上下文取，代码统一到 `decideProjectReview` | 无（内部） | 审批页（页面不是入口本身）、管理入口（只说传输时） |
| 批准来源 | 一条决定或授权是谁给的：本人决定、沿用授权、自动策略、AI 代批；界面按这个区分，不把 AI 代批算真人票 | 审批来源 | 审批方式、来源（裸写） |
| 调用编号（call id） | 宿主给一次入口级操作的编号，贯穿它引起的每次动作与宿主能力调用，只用于诊断，不是身份 | 诊断编号（英文 Diagnostic ID；2026-10-10 用户已批准；「设置 › 诊断」、「能力 › 调用记录」和经共用请求助手显示的错误详情里已出现：装了助手的内联页面，和工作台主程序里已迁到助手的部分（设置一组、项目设置）；工作台的导航、Feed、插件挂载、助理底栏、放置、搜索和插件客户端的错误详情还没有，随 W3-10-2～4、W5-04） | 调用 id、trace id、请求编号；一次性键（`x-molis-work-idempotency-key` 防重放，不是它）；助理与 Agent 工具活动的 `call_id`（一行活动的标识，不是它） |
| 调用记录 | Home 里近期调用的诊断记录：谁调了什么、怎样结束，不写输入与结果 | 调用记录 | 动作调用日志（`docs/system/SECURITY-INVARIANTS.md` S-12 的写法） |
| 运行状态（界面） | 菜单栏「运行」面板说的在运行／等着／没在运行：宿主与后台任务此刻的状态 | 在运行、等着、没在运行（菜单栏「运行」、设置 › 运行） | 包运行状态（`docs/SSOT-MATRIX.md` 里指包的运行方式时，必须写全「包运行状态」） |
| 错过的事 | 事实主人（Schedule、Feed、助理定时）记下的一行：到点晚过宽限（10 分钟）没有自动跑的那一次；平台只按类型汇总展示，点「现在做／跳过」回到主人执行 | 菜单栏「运行」、首页错过提示 | 漏掉的任务、未跑的任务；没在运行（那是宿主停了，不是某一件错过） |
| 地址文件 | Home 里的 `run/endpoint.json`：宿主监听后写的端口、进程号和开始时间，不含令牌；桌面与命令行／MCP 读它，读的人照旧核身份，核不过就当没有 | 无（文件） | 端点文件、端口文件 |
| 诊断号 | 升级失败等被拒时生成的 `D-` 加 8 位十六进制：同一轮、同一个库稳定，换一轮换号；拿它在宿主日志里找原因（发行批 REL-3 接「发送诊断」） | 说明卡上的「复制诊断号」 | 错误编号（指调用记录那类时）、调用编号 |
| 回到上一版 | 保留上一版程序与升级前快照，一条命令 `home rollback` 或设置 › 更新里的按钮把两者放回去；默认先另存现在的数据；回退后停在上一版，直到「重新装上」 | 设置 › 更新、说明卡 | 回滚、降级（口语可以，文档写「回到上一版」） |
| 读取分组 | 插件在 Manifest `read_groups` 里声明的一组自己的只读动作，带显示名和一句「包含什么」；是本人让后台任务读数据时的一个开关（一「类」） | 能读的数据里的一类（如「日历」「待办」） | 读取类别（指声明时）、按插件授权（没声明分组的插件才整个算一类） |
| 任务主体 | 一个后台任务在动作授权里的身份 `agent:task:<项目>:<安装>:<key>`：项目与安装由宿主从调用上下文填，插件只给 key；没有默认放开的动作，只读本人为这个任务打开的类别 | 无（界面上是任务的「能读的数据」） | 任务客户端、任务授权（指主体时） |
| 宿主能力（typed capability） | 已删除（R8「删 typed 通道」）：注册表里曾经不带 `action` 的条目；宿主的服务现在都登记成动作 | 无 | 裸写的「能力」「Capability」 |
| 插件私有文件（`ownerFiles` / `owner_files`） | 插件在自己 Manifest 的 `owner_files` 里声明、放在 Home 的文件树（顶层条目、读写权限），只经 `services.ownerFiles` 读写；只有这一套 | 无 | `files`（旧的启动条目声明与 `services.files`，PG-022 P2b 已删，现在只叫 `ownerFiles`）、`initialize_owner_files`（启动钩子，已删，由插件在自己的 `start` 里写） |
| 判断规则 | 已发布、版本不可变的判断：给一段内容，返回选择、是非概率或分数 | 判断规则 | 判断函数、Function、Functions |
| 消费场景 | 插件或系统里真正使用判断结果的位置 | 用途（见 U4） | 判断场景、去向、消费入口、消费场景（界面禁用） |
| 推荐选项 | 判断结果里「建议做什么」的一项 | 推荐动作 | 行为（behavior） |
| Skill | 按需读取的文字做法，不授予任何权限 | 技能（英文 `Skill` / `Skills`，见 U3） | 方法（指这个时）、Method |
| 能力包（kit） | 做一类事要用的东西放在一起看：技能、MCP、工具，以及搭配的角色和角色的提示词。是现算的聚合视图，不存：一个插件的安装就是一个包，另有「Molis Work 自带」和「你的角色」两个；条目由各自的事实主人上报，`horizontal/kit` 只汇总、拼包（`kit.catalog.list@1`）。定义见 2.3 | 能力包（设置 › 能力包；英文 AI kits） | 技能包（那是只带技能的内容插件）、套件、方法库；`kit` 只用在代码、路由和键里 |
| 提示词改写文件 | 本人对提示词的改写导出成的文件（`format: "molis.prompt-overrides"`），导回时逐条看过、版本对得上才套用；是用户自己的数据，不是包，从不安装，也不随内容包走 | 能力包「导入文件」里的「提示词改写」 | 把它算进内容包；「提示词包」 |
| Skill 目录 | 一个范围（某个项目，或个人空间）里装着的全部 Skill，每项带精确引用 `SkillRef`、在这个范围的状态（关、自动、仅手动）和能不能用；归宿主的 Agent 定义登记，由 `system.skills` 的 `skills.catalog.list@1` 等动作读写（`packages/contracts/src/services/skills.ts`，`specs/skill-packs/contract-design.md` 第 8 节）。助理和 Coding 读同一份，不各存名单 | 设置里「技能」一节 | 共同目录（指它时；共同目录是动作目录的旧称，不指 Skill）、方法目录、平台方法目录 |
| 规划方法 | 技能目录里随系统自带的技能包（`packages/system-skills/planning-methods`，37 个）；和 Goals 没有关系 | 规划方法、规划与拆解 | Goals 的方法库、方法包（method pack） |
| 我的技能 | 本人在能力包页新建／修改、用这台电脑的发布身份签名的一个内容包（项目与个人空间各一个）；与从本机导入的同类 | 能力包页的「我的技能」 | 个人方法库、自建方法 |
| 连接方式 | 一个服务的授权途径（OAuth、命令行、令牌、MCP） | 连接方式 | method（代码里的 `ConnectorMethod*`） |
| Agent | 多轮、带工具、按角色运行并受审查的 AI 工作者；外部的叫外部 Agent，是在外部 Runtime 里运行的工作者 | 日常界面写 AI 或助理；与外部工具对比时写内置 AI（见 U6、4.1） | 把 Claude Code、Codex 这类产品叫 Agent（它们是 Runtime） |
| Runtime（AI Runtime） | 能运行 Agent 或与用户对话的 AI 环境，含外部 AI 工具这个产品（Claude Code、Codex 等） | 具体产品名、外部 AI 工具、电脑上的 AI 工具（见 U6、4.1） | 把外部产品叫 Agent；与 Plugin Runtime、项目运行对象混写（见 2.3） |
| 外部工具 | 登记表（`platform/external-tools`）里的一个外部 AI 开发工具；范围比外部 Runtime 大，Molis 只读其会话、不运行的也算（见 2.3） | 无 | 把它和 Runtime 当同义词；厂商、插件 |
| 产品入口 | 外部工具的一个可用形态，登记表一行一个：CLI、IDE、桌面、云端分开，国内、国际分开 | 无 | 把同品牌的几个入口当成一个 |
| 外部会话 | 外部工具自己保有的对话会话；Molis 在本人打开的读取范围内只建索引、按来源实时只读正文，不存对话全文（标题与建议短引文除外）、不发消息、不托管运行（见 2.3） | 外部会话、历史会话 | 把它和 Coding 会话、个人助理的「工作」或已退役的旧 Sessions 库混写 |
| 会话来源 | 一个产品入口在某个位置（本机目录或已连接账号）可被读取的一组会话（`entry_id` + `location_key`） | 来源、读取来源 | 把同品牌的本机与云端混成一个来源 |
| 读取范围 | 本人对每个会话来源设的开关、目录白名单与账号连接选择，以及每个项目的「允许个人助理读取本项目外部会话」开关 | 读取范围 | 默认全开扫描；把项目文件夹授权当成外部会话读取授权 |
| 待归类 | 还没唯一对应到某个现存项目的外部会话（含无项目线索、多项目歧义、工具上报未确认、本人留作待归类、原项目已删除） | 待归类 | 未分配、孤儿会话 |
| Agent role | 插件或系统声明的 Agent 工作方式，起跑时被冻结 | 角色（「系统与插件带来的角色」） | 角色、role、Character（指它时） |
| 写后检查器 | 人在平台的项目设置里、和项目的目录一起，给一个已授权文件夹存的检查命令：Agent 写完一个它适用的文件后，经命令审查跑一次 | 无（设置页未做） | 检查器（裸写）、checker、诊断器 |
| 等待检查器 | Agent 的一步在等一个条件时，由宿主按 SDK 的节奏去看那个条件的代码，只看不改 | 无 | 检查器（裸写）、condition checker |
| Character | 个人拥有的 AI 做事方式，每次保存是一个版本（原件）；加进项目就是这个项目的角色，「做事方式」和「能用什么」两节各自跟随原件或只改本项目。选角色只给稳定引用，起跑时由 Host 钉住版本；可另外发布成成果库里的固定版本。是宿主设置里的一节（设置 › 角色、项目设置 › 角色），不是插件 | 角色（「我的角色」「这个项目的角色」） | 角色（泛称）、Characters 插件、草稿（指已保存的原件时） |
| 项目（Project） | 唯一的工作边界与身份，`project_id` | 项目 | Board（指项目时） |
| 项目的目录（输入目录、输出目录） | 项目关联的本机文件夹，各带角色：输入只读、可以有多个；输出唯一，Agent、终端、Git 在这里写和跑。没选过输出时就是默认输出目录 `<Home>/outputs/<project_id>`，第一次用到才建；读写都经 `projects.directories.get@1` 和本人的六个 `projects.directories.*` 动作，带 `expected_revision`（[共同设计](../../specs/shared-sources-and-surfaces/spec.md) §3） | 项目设置 →「输入与输出」 | 工作区、工作目录（都指项目文件夹时已退役）；「能力」「目录」的别义见本表其他行 |
| 目标资料库（Goals 根记录） | Goals 在每个项目库里的根记录，一个项目一条，不是项目本身 | 目标资料库（报错与动作「初始化目标资料库」） | Board（指它时） |
| 讨论（项目讨论） | 右栏里一个项目的群聊与 Thread，在用并继续迭代的产品功能 | 讨论、项目讨论、群聊与 Thread | IM 实验、实验线（它不是实验） |
| 当前约定（Goal 的） | 一条 Goal 现在要遵守的约定与要求，是 Goals 记下的、带版本的事实，每次修改是一条事件；Runtime 放宽或替换已有约定要引用本人授权；Goal 按它收尾 | 当前约定 | 把助理侧栏 AI 自称采纳的约束也叫它（那是「AI 记下的约定」） |
| AI 记下的约定 | 助理侧栏列出的、AI 在处理说明里自称采纳为约束、目标或完成条件的补充；只是 AI 的自称，Molis 没有核对，不可编辑，要改就从那条补充发更正（`specs/ai-input-receipts/spec.md` §9.2、D41） | AI 记下的约定（英文 What the AI noted as agreed；2026-10-19 起，此前叫「当前约定」） | 当前约定（指它时）、已生效的约定 |
| 处理说明（acknowledge） | AI 对一条补充、笔记、要求或本人的决定说「我读到了，我这样处理」；是 AI 的自称，不证明已经照做，Molis 没有核对。落点分两处：`acknowledge-inputs` 是运行时的系统工具，说明落在运行账里，说的是对话里的补充；`goals.events.acknowledge` 是 Goals 的动作，说明落在 Goal 时间线上，说的是 `gevt-` 记录（笔记、要求、本人的决定），只给 MCP 与助理、Agent 调用（`specs/ai-input-receipts/spec.md` §8.4、RCPT-376～383） | 处理说明（时间线上的类型名同；英文 How it will be handled） | 回执（读到状态才叫读到回执）、确认 |
| 常开插件 | 已删除（第 44B 批，决定 66）：没有哪项声明能让插件每个项目都有、删不掉。原来唯一的常开插件 Shelf 现在是 Runtime 托管的平台部件（`system.shelf`），不进插件列表与项目成员；`openPlugin=shelf` 一类的链接按声明打开它的侧栏格（`docs/system/EXTENSION-POINTS.md` §3.7；`docs/system/SECURITY-INVARIANTS.md` S-34） | 无（界面上它就是右栏的一格） | 平台自带（指 Shelf 时）、常驻插件 |
| 平台部件名 | 平台自己的地方与部件在代码里的名字（`home`、`attention`、`shelf`、`search` 一类的呈现位置、页面事件的 `owner`、`system.` 开头的提供方）；和插件 id 同字也不是插件名。判据：它指的是壳上固定的一处或平台的一个服务，撤掉任何插件它都还在（例：置物架 2026-11-24 起是平台部件，`SURFACE_SLOT_KINDS` 的 `shelf` 与页面事件 `owner: "shelf"` 指的是这个部件）。反过来，平台代码为了某个插件的内容去认它的 id，不算部件名 | 按各自的显示名 | 用它给插件特判找理由 |
| 双实例插件 | 已退役（第 109-3 批）：一个插件在每个分区各跑一份完整实例，不再分 Home 一半与项目一半；见[统一装配设计](../../specs/unified-partition-plugins/unified-assembly-design.md) | 无 | 双实例、Home 一半、项目一半（均已删除） |
| 随激活作业 | 插件这次激活保留、Manifest `background.jobs` 声明过的后台作业（`services.background.keep`）：属于安装，不属于登记它的调用，只有安装自己的授权；单次调用取消、撤权不停它，插件停止、项目关闭或删除、Home 关闭就停，不落盘、不重放（`docs/system/SECURITY-INVARIANTS.md` S-52，`docs/platform/PLUGIN-DEVELOPMENT.md`「随激活存活的后台作业」） | 无 | 后台作业（裸写，见 2.5）、activations 表（Coding 旧写法） |
| 宿主事件 | 宿主自己发出、插件按 Manifest 声明订阅的事件（X-6），`host.` 前缀；投递方式由类型表固定：定向的只投给事件上记着的那个安装，广播的投给持有登记权限的每个订阅安装；即时、不落库、不重投，订阅不写来源插件（S-54） | 无（用户看不见） | 插件事件（指它时；插件事件由运行中的插件发、落项目库）、领域事件（X-6 的另一种来源，还没有订阅口） |
| 插件的名字 | `project_plugin_id`、`manifest.plugin_id`、`manifest.name`、界面显示名、目录与包名，五样各有用处 | 显示名中英文混用 | 见第 3 节 |
| 翻译键 | 界面文字在语言文件里的稳定标识，标识概念和位置，不含措辞；措辞是对应语言的值 | 无（用户看不见） | 中文原文当键（第 16 批前的写法，见 2.7） |
| 文字主人 | 一句界面文字归谁：插件的 `plugin_id`，或平台主人的名字（现行登记为 `workbench` 与 `im-ui`，见 `packages/design-system/resources/registry.json`）；每个主人一张词表，不合成一张 | 无（用户看不见） | 词典所有者；把 `common.*` 当作谁都能写的词（它归 `workbench`） |
| 语言文件 | 一个文字主人一种语言的一份词表，`locales/<语言>.json`：插件在 Manifest 的 `ui.locales` 声明，平台主人在资源登记表登记语言目录；工作台、宿主、内置与外部插件沿同一套规则取词 | 无 | `*_EN` 词典、`ui.messages`（第 16 批前的写法）、合成总表 `EN` |
| 文字引用（`TextRef`） | 存下来以后才显示的一句话：键加参数，或用户的原文（`literal`），不存译好的句子；平台绑上主人后叫 `OwnedTextRef`（`@molis-ai/molis-work-contracts/platform/ui`） | 无 | 存译文、存已格式化的日期和数字 |
| 文字上下文 | 进程里装一次的「现在用哪种语言、去哪查词」，SDK 的 `t`、`say`、`format` 每次读它；由宿主装（`apps/local-host/src/ui-text-provider.ts`），测试用 `installTextForTest` | 无 | — |
| 语言读取器 | 一个文字主人的语言文件在运行时的读口：哪种语言第一次用到才读那个文件，坏文件不抛（`pluginLocaleReader`，`packages/plugin-runtime/src/locale-packs.ts`） | 无 | — |
| 基线文件 | `packages/design-system/resources/` 下的共同规格（`ui-spec.json`，有哪些令牌角色、哪些锁定）、内置皮肤（Soft Workbench、Folio）和字体方案；令牌的值只在这里 | 无 | 把 `palette.ts` 当来源（它只把值写成 CSS） |
| 皮肤 | 一整套颜色、阴影、圆角、动效的值文件（`skins/<id>.json`）；内置 Soft Workbench 与 Folio，Home 保存选中的准确引用 | 外观设置里的皮肤 | Tray、Pill：第 16 批前只换圆角和控件高度的差量，已删除 |
| 字体方案 | 一套字族、字重、字距与离线字体的描述（`fonts/<id>.json`）；皮肤推荐一个 | 字体 | 字体栈（那是方案算出来的一个值） |
| 展示快照 | 一页用的规格、皮肤、字体、语言的身份与问题，不带令牌值和译文（`UiEnvironmentSnapshot`，`resolveUiEnvironment` 算）；首屏与已打开入口共用 | 无 | — |
| 成果（Artifact） | 人要留存、引用的固定版本与导入文件，存在成果库；类型在 Manifest 的 `artifacts.produces` 声明 | 成果 | 交给别的插件接着用的数据不是成果，叫过程项 |
| 风险（Risk） | 项目里独立记录的一件可能出问题的事：标题、描述、影响 × 可能性、处置、负责人、状态、进展和关联对象；事实归风险插件，Goal 的顾虑只引用 | 风险 | 隐患、问题（Goal 的顾虑不是风险） |
| 顾虑（Concern） | Goals 里对当前 Goal 的一条具体问题，走要求—证据—认可；可以引用一条风险（`cited_subjects`），但不复制风险字段或状态 | 问题与风险（Goal 页面） | 风险（指它时）、Goal 风险 |
| 复查（Review） | 风险详情里按需安排的一次性 Schedule 对象任务；到点由后台助理读一轮，结果留在 Schedule，风险插件不调 AI、不自动改处置 | 复查 | 自动跟踪、定时复查 |
| 过程项（process item） | 交给别的插件接着用的数据，在 Manifest 的 `process_items.produces` 声明；不进成果库、侧栏文件和搜索 | 界面里没有单独的词 | 不要叫成果 |
| 可承接上手材料（`intake`） | 插件在动作的 `intake` 里声明自己能承接上手或交付材料（`platform/item-intake`，如 `code_root`、`documents`、`items` 等，第 44 批 44-1 收拢原第 12 批过渡字段 `onboarding.takes`）；平台按声明发现承接者，不按插件名写名单 | 上手承接、交给插件 | 不要叫「交给 Coding」；原过渡字段 `onboarding.takes` 已收拢 |
| 只有声明的插件（content） | Manifest 写 `kind: "content"` 的插件：只有身份与展示、`methods`（技能）、`blueprint`（场景包）、`requires`、`upgrade_compatibility`、界面文字和范围（`runtime: { scope: "home" }`）；入口、权限、能力、成果类型、界面贡献都是空列表，其余键一出现就由 SDK 的 `inspectContentPlugin` 点名拒绝（`plugin.declaration_invalid`）。只从签名的内容包（`CONTENT_PACKAGE_FILES`）安装，不起进程、不挂路由、不进 MCP 工具表；技能包和场景包都用它（`specs/skill-packs/contract-design.md` 第 3 节）。不是场景包建议（第 20 批 `BlueprintProposal`）里的 `content` | 还没有界面；文档与将来的界面都叫「只有声明的插件」 | 内容插件；技能包（只指带技能的那种）；内容包（指它的安装包，不指插件）；`pack.json`、`SkillPackRegistry`（2026-10-19 删掉的第二条安装路） |
| 场景包（blueprint） | 内容包的场景正文，定义起步步骤，以及角色、Skill、能力、账号、设置和内容建议。默认正文在 `blueprint.json`，Manifest 的 `blueprint.locales` 列出随包译文。 | 场景包 | 场景套组；场景方案、方案（不再用） |
| 发布者签名 | 插件包由谁发布的签名；它只决定安装信任：要不要首次确认、跑不跑沙箱、动作提供方身份。官方、个人、创作台生成和第三方插件在别处待遇一样 | 界面里没有单独的词 | 官方插件、第三方插件（不是待遇上的分类） |
| 归属角色 | SSOT 各表「归属」列的角色词，由 `scripts/package-owners.mjs` 的 `ROLE_BY_KIND` 按包的类别生成：应用、平台包、Module、横向服务、内置插件、官方集成、工具；`packages/contracts`、`packages/kernel`、`packages/plugin-sdk`、`apps/local-host`、`apps/workbench`、`horizontal/agent-host` 另记「共享核心」。评审人写在 `.github/CODEOWNERS`，同一个脚本生成，`pnpm boundary:check` 校验 | 界面里没有 | — |
| 组件板 | 设计系统的组件与状态标本页，本地宿主的 `/__ui/catalog`（`pnpm web` 起宿主，默认 `http://127.0.0.1:4173`）；不是 Goals 的看板 | 规格板、控件板混用 | 规格板、控件板、component board |
| 工作（助理的） | 助理里一项持续的事：用户说的话、助理的回复和它派出去的任务都归在一项工作下，有自己的草稿和进展 | 工作（新工作、我的工作、切换工作）；英文 work | 任务（指它时）、会话（指它时）、受托工作（只在文档里，不对外） |
| 任务 | 交给某个执行者（Coding、子代理、后台）去做的具体一件 | 任务；英文 task | 工作（指它时）、作业（界面不用；代码与错误信息里的「后台作业」见 2.5） |
| 子任务 | 一项任务或工作再委托出去的一件 | 子任务；英文 sub-task（不写 subtask、Subtask） | 子工作、子代理（指被委托的那件事时；子代理是执行它的 Agent） |
| 子代理（subagent） | 被委托执行一项子任务的 Agent；子任务是被委托的那件事，子代理是执行它的执行者 | 日常界面统一指事称「子任务」（不暴露执行体词「子代理」「原子任务」） | 子任务（指那件事时）、子工作、原子任务 |
| 子任务对话（sub-task conversation） | 在右侧任务浮窗内查看某个子代理的消息、过程与结果，并直接给这一步补充要求；子输入与主助理输入分开 | 子任务对话、子对话 | 子代理对话（不写 subtask conversation）、子聊天 |
| 任务浮窗（task float） | 工作台右侧既有的任务卡浮层；从任务卡切到子任务对话时，主助理对话与底部主输入不动 | 任务浮窗、右侧浮窗 | 任务面板（指后台任务面板时）、侧栏 |
| 直接对话（direct conversation） | 用户直接进入某个子任务或 Character 的对话发话，不经父模型代转，也不伪装成父代理或系统消息 | 直接对话 | 子代理代转、父代理转话 |
| 输入归属（input ownership） | 一次发送归给哪个对象，由发送时冻结的逻辑目标与精确执行引用决定；切换阅读对象不改变已发请求，旧执行或撤权由 owner 拒绝 | 无单独界面词（接收者行显示发给谁） | 收件人（指登记对象时）、目标（界面只指 Goal）、发到 |
| 一轮（turn） | AI 从读到输入到交回结果的一次运行 | 这一轮、下一轮；英文 turn（不写 round） | round |
| 送达方式 | AI 运行中再发一句时的三种送法：补充（默认，模型边界读到）、打断并改向、下一轮再做；键位说明里「下一轮再做」叫排队 | 补充、打断并改向、下一轮再做；英文 Add、Interrupt and redirect、Do it next turn | 这一轮结束后再做、打断（单写，指它时） |
| 接收者（发给谁） | 输入框里这句话发给的对象：助理、某项工作或任务、子任务、项目讨论的群或话题。一个输入框（§10.2 甲）里页面登记给底栏的接收对象，代码与框架桥里也叫「收件人」，与这个是同一件事 | 「发给：对象」；英文 Send to；代码与框架桥「收件人」 | 目标（界面上「目标」只指 Goal）、发到 |
| 一个输入框（one input） | 第 11 批按用户 2026-11-10 选「甲」：工作台底栏的唯一输入框；插件页面不挂自己的框，登记为收件人，底栏在前台是它时发给它（specs/unified-input-voice/spec.md §10.2～§10.4） | 一个输入框、收件人 | 三个入口各挂一个输入框、第二个框 |
| 事项来源（work-item source） | 在呈现声明提供 `item` 的对象类型，负责自己对象和可选的创建、关联、下一步 | 事项来源 | 主线复制的对象 |
| 主线排列（mainline arrangement） | 一个人为一个项目安排的事项分组、顺序、固定与当前事项，由主线服务保存 | 主线、排列 | 事项线事件本身 |
| 事项（work item） | 一件要办成的事的容器：左上角那一格显示并切换的那一个（一条线属于一个事项；没选时是项目的线）。事项的事实归主线服务（`specs/work-mainline/spec.md`） | 事项 | 把线上的一项叫事项（那是事件）、任务（指它时） |
| 线上的事件（work event） | 事项线上的一项：插件或助理按 Manifest 声明的事件读取动作登记的一件值得跟的事，名字与状态词由登记方当次给出，平台不存标题（`specs/work-line/spec.md` §5、WLN-37）。界面与文档里单写「事件」只在事项线的语境里指它，别处加限定（见 2.5） | 事件 | 事项（指它时）、任务（指它时）、插件事件／宿主事件（那是另外几种事件） |
| 后台任务（事项线的） | 一个事件背后的一次后台执行，或一项不属于任何事件的后台执行：谁在办、到哪一步、为哪个事件、结果交回给谁。各插件与平台按同一形状报到后台任务总表，在「在办」清单里所属事件的下面看，等你的进卡叠（36A 第 3 项做完以前，仍从输入框里的后台任务图形进面板）（`specs/work-line/spec.md` §4.5、§6.4，WLN-39）。和「后台作业」的关系见 2.5 | 后台任务（面板标题）；任务（行与卡里） | 事件（指它时）、后台作业（指面板里的一项时） |
| 事项线 | 这项平台能力的名字：把插件和助理登记的事件按办完、在办、接下来排给人看（`specs/work-line/spec.md`）。界面里不再有「线」：事件在三张清单里，等你的在卡叠里，事项在左上角那一格（底栏第十三版，2026-11-17） | 无（用户看到的是三个图标和清单） | 后台任务条、任务线、Dock（指它时） |
| 账户条（account bar） | 底部左边那一块：头像（带同步的点）、名字、通知、插件、设置 | 无（用户看到的是头像和名字） | 个人栏、Dock |
| 卡叠（card stack） | 底部右边那一块：等你的事一张一张叠着，最前面那张能直接回答 | 该你 | 通知、待办（指它时） |
| 信息栏（info bar） | 对话开着时对话栏右边、卡叠正上方那一栏：手上这件事的信息，或点开的那张清单（办完、在办、接下来） | 信息 | 详情栏、右栏 |
| 对话栏（dialog column） | 输入框正上方、和它同宽的对话；上面一行小标题写这是对谁说的 | 对话 | 对话框标签、左栏 |
| 要求（挂在对象上的） | 对一个对象（助理的后台任务、待办、Goal 等，按「提供方 + 对象」定位）逐条写明的、要它满足的事；每条自带「要不要本人认可」，改了字或改了这一项就升一个版本，之前的核对与认可不再算数。事实归 `modules/acceptance`（`specs/proactive-assistant/spec.md` §7.3.1、PWA-144～147） | 要求 | 验收标准（指这份记录时）、检查表 |
| 交付版本 | 执行方说「这一版做好了」时记下的确切版本；每条要求按最后一次动到它的那一版来核，没动到的沿用上一轮 | 所核版本 | 最新版（指具体哪一版时） |
| 核对（check） | 对一条要求、一个确切版本的一次检查记录：结论、方法、看到了什么、引用的证据。层级由平台算，不由报告方写：只有执行方自己的说明是「自述」，引用的命令回执与成果版本都查得到、确实属于这一版才是「机器核过」 | 工程检查、产品实操；只有自述、没有证据、证据过期、核错了对象、证据读不到、检查没通过 | 验证通过（没有层级时） |
| 认可、退回 | 本人对一条要求的结论：认可是这一项在这一版上算数；退回可以附原因（不强制），这一项回到返工。只有本人自己的页面能做（S-acceptance-person-decides），执行成功、核验通过、本人认可是三种分开的读数 | 认可、退回；你已认可；已退回 · 在返工 | 验收通过（指单条要求时）、批准 |
| 要求栏 | 事件卡上点「逐项审阅」后出现在工作面左侧的一栏：一条要求一张卡，在这里认可、退回、改要求；打开时助理对话框收起 | 逐项对照、逐项审阅 | 检查表面板、验收面板 |

## 2. 定义

### 2.1 动作体系

**动作（Action）**

- 定义：一项已注册的操作。它有稳定身份（`capability_id` 加 `version`，要固定提供方时再加 `provider_id`）、类别、作用域、可调用者、所需权限、输入 schema 和可选的输出 schema，由一个提供方的处理器兑现。同一份定义供所有入口使用，入口之间只有可见范围和名称适配的差别。
- 类别（`ActionMetadata.kind`）：`query` 查询、`judgment` 判断、`operation` 操作、`navigation` 打开页面。作用域：`home` 或 `project`。可调用者（`audiences`）：`user`、`agent`、`workflow`、`mcp`、`plugin`。
- 声明不授予权限。`permissions` 只写需要什么；实际授权来自安装授权，以及「对外接入」里逐个客户端（外部 MCP 客户端和内置 Agent 都算一个客户端）授予的 `action_grants`（`docs/modules/actions.md`）。
- 提供方（`ActionProvider`）是 `system`、`plugin` 或 `mcp`（接入的外部 MCP 服务）。「提供方」只指这个；模型厂商叫「供应商」。
- 代码：`ActionDefinition`、`ActionMetadata`、`ActionReference`（`packages/contracts/src/platform/actions.ts`）；插件在 Manifest 的 `actions` 里声明。
- MCP 工具是动作在 MCP 客户端上的呈现，工具名由动作身份派生，通常是 `molis_work_v1_action_<capability_id>__v<version>`（`apps/mcp/src/action-tools.ts` 的 `molisWorkActionToolName`，前缀常量 `MOLIS_WORK_ACTION_TOOL_PREFIX` 也在那里）。它不是另一种对象。
- 取舍：文档和代码写「动作」。以 `Action` 开头的类型名出现在 283 个源码文件里，spec 与架构文档也这么写；「能力」在代码里是注册表条目那一层（capability，见下），界面则把动作叫「能力」（第 4 节 U1）。
- 不是：页面上的按钮。按钮是在某个对象上推荐出来的动作（见推荐选项）。

**动作目录**

- 定义：动作服务按调用者、项目、授权、生命周期和连接状态算出的、当下可发现的动作清单，即 `ActionService.discover(context)` 返回的 `ActionView[]`。它是一个视图，不是第二份登记；事实是已注册的动作和它们的处理器。
- 创作台的「能力板」展示的是面向生成插件的这份目录（`docs/platform/PLUGIN-DEVELOPMENT.md`），不是另一份。
- 旧称（都指它）：共同目录、统一能力目录、能力目录、能力板、能力库、动作库。

**动作服务**

- 定义：让页面、内置 Agent、工作流程、插件和外部 MCP 客户端从同一处注册、发现、授权、调用动作的服务。动作注册一次，所有入口读同一个目录。
- 代码：`ActionService`（`packages/kernel/src/action-service.ts`：`registerProvider`、`discover`、`invoke`、`discoverScenes`、`bind`）；宿主侧的装配在 `apps/local-host/src/local-host.ts`。
- 两个都叫「网关」的东西要分开写：**动作网关**是本机回环 HTTP 转发（`/api/internal/action-service`，`apps/local-host/src/action-gateway.ts`），让 stdio MCP 这类非常驻进程调用常驻宿主的动作服务；**Agent 动作工具**是发给内置 Agent 一轮的工具（`find-capabilities`、`read-capability`、`change-capability`、`suggest-action`、`change-reversible`，`horizontal/agent-host/src/adapters/prologue-action-gateway.ts` 里的 `GATEWAY_TOOLS`），用来找、读、调用动作。

**调用编号（call id）**

- 定义：宿主给一次入口级操作的编号：页面上的一次请求、MCP 的一次 `tools/call`、助理或 Agent 的一轮、一条命令行命令、一次定时触发。这次操作引起的所有动作调用与宿主能力调用共用它，所以一份报告能对到这次操作走过的每一步。字段是 `ActionCallContext.call_id`（合同类型 `ActionCallOrigin`，`packages/contracts/src/platform/actions.ts`），格式是 UUID，给人看的短形式取前 8 位。
- 它不是身份，也不授予权限：只由宿主给，从调用上下文、此刻打开的作用域或新生成取，不从请求头、MCP 参数、`_meta`、业务输入或插件交来的字段读；处理器可以记录或返回它，不能凭它做判断。
- 代码：作用域在 `packages/kernel/src/call-scope.ts`，结算在 `packages/kernel/src/action-settlement.ts`；宿主自己的项目客户端也经 `ActionService.invoke` 结算，没有另一条路（R8 删掉了 typed 口）。调用记录的行带编号（W3-01 B）；给人看的短形式 `shortCallId` 在 `packages/ui-host/src/call-id.ts`，不在内核（W3-01 F）；页面答复在这次操作留了行时带编号（响应头 `x-molis-work-call-id`，错误体里的 `call_id`，W3-01 C），装了共用请求助手的页面和工作台主程序里已迁到助手的部分把错误体里的编号显示成「诊断编号」按钮（`packages/ui-host/src/request-client.ts`，W3-10-1a、W3-10-1b）；助理与 Agent 每一轮的冻结记录带编号（`AgentRunView.frozen.call_id`，不是 `AgentToolActivity.call_id`，那是 Prologue 给一次工具调用的 id）、命令行每条命令一个（W3-01 E）；MCP 的错误文本与命令结果带编号（W3-01 D，`apps/local-host/src/mcp-call-id.ts`）；「能力 › 调用记录」每行显示诊断编号，「设置 › 诊断」按诊断编号查找（W3-01 F）；工作台尚未迁到共用助手的部分和插件客户端的错误详情继续随 W3-10 后续片。
- 界面用名：「诊断编号」（英文 Diagnostic ID），2026-10-10 用户批准（`specs/archive/repository-anti-corruption/spec.md` §1）。文档写「调用编号」，只有讲界面时写「诊断编号」。
- 不是：一次性键 `x-molis-work-idempotency-key`（HTTP 入口防重放，不往下传）；也不是 `runtime_session_id`（Runtime 会话）或 Agent 的 `run_id`；也不是助理与 Agent 工具活动里的 `call_id`（`AgentToolActivity.call_id`、`AssistantActivity.call_id`、`AgentCommandOutputRef.call_id`，在 `packages/contracts/src/services/agent-host.ts` 与 `assistant.ts`）：那是一行活动的标识（Prologue 给每次工具调用的编号，或 Agent Host 为推理、纠正等行合成的字符串），只在所在的一轮内唯一，没有操作含义。所以一轮有一个调用编号，轮里的每行活动各有自己的 `call_id`，两者无关；同一份记录里要同时放这两个编号时，字段名要分开，不并排写两个 `call_id`。

**调用记录**

- 定义：Home 里 `logs/action-calls.jsonl` 的近期记录（`ActionCallLog`，`apps/local-host/src/action-call-log.ts`）：谁在哪个项目调了哪个能力、怎样结束（错误码；只有处理器跑过又失败的命令另存前 200 字的错误信息）、属于哪次操作（每行带调用编号），不写内容（输入与返回）。它是诊断记录，不是业务数据，所以「被取消、撤权、停用的调用不再写任何业务记录」不管它。界面在「能力 › 调用记录」。
- 现状（W3-01 B）：每个命令一行（含宿主自己的 typed 命令），读取只在失败时记，`wait` 不记；处理器之前就被拒绝的调用（取消、撤权、停用、无权、输入不合、限流）也记一行，界面写「未执行」，只记谁、什么动作、结果与错误码，不记内容（用户 2026-10-10 决定：诊断行可以记、硬规则只管业务数据）。页面自己找项目没有的插件的区域（Feed、Inbox、Schedule、Artifacts）时得到的「未启用」是它要的答案，不记行。连续相同的结果只和最后一行合并，同一个调用者连续试不存在的能力 id 是一行；文件按类整理（执行过的命令最近 1000 行，其余最近 200 行）；没有编号的旧行不读（用户 2026-10-10 决定：只认新行）。「能力 › 调用记录」每行显示诊断编号并可复制，「设置 › 诊断」按诊断编号查（W3-01 F）；经共用请求助手显示的错误提示里也有编号按钮（装了助手的内联页面，W3-10-1a；工作台主程序里已迁的设置一组和项目设置，W3-10-1b），工作台的导航、Feed、插件挂载、助理底栏、放置、搜索和插件客户端的还没有（W3-10-2～4、W5-04）。

**读取分组**

- 定义：提供方在自己 Manifest 的 `read_groups` 里声明的一组动作（`PluginReadGroupDeclaration`，`packages/contracts/src/platform/plugin-read-groups.ts`）：组 id、显示名、一句「包含什么」、本插件自己的几个动作。组里只能放对 `agent` 开放的只读查询（`operation` 为 `query`、`actionEffect` 为 `read`），一个动作至多在一组里；不符的 Manifest 读入时被拒（`packages/plugin-sdk/src/read-group-declarations.ts`）。
- 一组就是本人给后台任务打开的一「类」。没声明分组的提供方（含宿主自己的提供方，如项目资料）整个算一类；声明了分组的，不在任何组里的动作不给任务。
- 授权仍按动作逐条记（与 MCP 客户端的授权同一份记录，形状不变）；一条记录属于哪一类，按提供方此刻的分组读出，不另存（`apps/local-host/src/task-grant-categories.ts`）。分组被删、或原来不分组的提供方开始分组，原来那一类显示「已不再提供」（`removed`），读不到。
- 不是：动作的类别（`ActionMetadata.kind`）。

**任务主体**

- 定义：一个后台任务在动作授权里的客户端身份，`agent:task:<project_id>:<plugin_install_id>:<key>`（`apps/local-host/src/task-grant-subjects.ts`）。项目与安装由宿主从当次调用上下文取，插件只给 `key`（合同 `TASK_GRANT_SUBJECT_KEY_PATTERN`，不含 `:`）；同一个 key 在别的安装或项目里是另一个主体。前缀 `agent:` 让它用 Agent 受众，动作网关拒绝任何转发进程自称它（S-08）。
- 只有本人经 `agent.task_grants.set@1` 为它写授权；它没有默认放开的动作（项目资料也要打开），只读、只在自己的项目里；插件的只读业务角色带 `grant_subject` 起跑时，这一轮的动作身份就是它（`docs/system/security-invariants/S-task-grant-subjects.md`）。
- 不是：内置 Agent 的 `agent:<runtime>`，也不是外部 Runtime 的 `runtime:<id>`；「对外接入」一页不列它。

**宿主能力（typed capability）与 Capability**

- 定义：`HostCapabilityDescriptor`（`packages/contracts/src/platform/app-host.ts`）是注册表条目的引用，有 `capability_id`、`version`、`operation`（`query`、`command`、`wait`）。动作是带 `action` 元数据的 capability（`ActionDefinition extends HostCapabilityDescriptor`，`packages/contracts/src/platform/actions.ts`）；R8 删掉了不带 `action` 的 typed 宿主能力（`HostCapabilityDefinition`、`registerCapability`、插件的 `services.capabilities`），注册表里现在只有动作。
- 现状：宿主只有 `LocalHost.registerAction()`（`apps/local-host/src/local-host.ts`）一个登记口，进动作服务；`CapabilityRegistry`（`packages/kernel/src/capability-registry.ts`）只收带 `action` 的定义。Manifest 的 `capabilities.provides` / `consumes` 列的是动作 id，插件经 `services.actions` 只能调用自己声明消费的（`apps/local-host/src/plugin-actions-client.ts`）；动作写在 Manifest 的 `actions`。
- 调用：`LocalHost.invoke()` 只走 `ActionService.invoke`（宿主策略、授权复查、输入输出合同、一次结算都与动作客户端相同）；没有注册的 id 答 `actions.missing`。
- 方向（2026-10-07 用户决定，`specs/archive/repository-anti-corruption/spec.md` §1「两套能力机制收敛」）：对外的只走动作。Goals 的十四个 typed 桥、隔离开发入口与 Agent、调度、工作区的宿主能力先后转成动作，R8「删 typed 通道」把定义类型、注册口和插件的 `services.capabilities` 一起删掉；注册表里没有 typed 条目由 `tests/typed-registry-inventory.test.ts` 核对。
- 写法：文档写「动作」；只有讲注册表类型时写 capability；讲已删除的旧通道写「宿主能力（typed）」。`docs/system/ARCHITECTURE.md` §4 与 `docs/platform/PLUGIN-PLATFORM.md` §3 里的 Capability 指宿主能力这一层。

### 2.2 判断体系

**判断规则（judgment rule）**

- 定义：一条已发布、版本不可变的规则：输入一段内容（至多 8000 字），由 TypeSafe 服务（Jev）按规则返回结构化判断，形态是 `choice`（选一个键）、`noul`（是非加概率）或 `score`（分数）三种之一。草稿不在动作目录里，发布后注册为动作 `functions.published.<function_key>`（类别 `judgment`，权限 `functions:invoke`）。每次调用留一条判断记录（`JudgmentRecord`，库表 `function_judgments`）。判断只推荐，不取得执行授权。
- 归属：`modules/judgment-rules`（草稿、版本、样本、判断记录）；编辑器在 `apps/workbench/src/judgment-rules`，从「能力 → 能力库 → 编辑判断规则」进入 `/capabilities/rules`。没有独立的 Functions 插件。
- 取舍：界面本来就叫「判断规则」。「函数」一词同时被「函数调用」（调用动作）和工作流程里的「模板转换」占用，所以文档不用。
- 不是：工作流程的「模板转换」（衔接类型，代码里叫 `function`，不调用模型）；也不是已被删除的 Functions 插件。

**消费场景（consumption scene）**

- 定义：插件或系统里真正使用判断结果的位置，不是下拉框里的一个标签。它声明触发时机、对象种类、交给判断的上下文和接受的结果形状；谁在使用它，由消费者自己保存的绑定（`ActionSceneBinding`）记录，绑定把「某个场景里的某个位置」连到「某条判断规则」。目录里的「已用在哪」从这些绑定反查，不另存一份。
- 代码：`ActionSceneDefinition`、`ActionSceneBinding`、`ActionSceneHandlerBinding`（`packages/contracts/src/platform/actions.ts`）；插件在 Manifest 的 `action_scenes` 里声明，并兑现 `bindings`、`bind`、`consume`。现有场景：`home.dock`（`apps/local-host/src/home-actions.ts`）、`feed.capture`（`plugins/native/feed/src/scenes.ts`）、`inbox.next`（`plugins/native/inbox/src/scenes.ts`）。
- 旧称：判断场景（skills 与手册里）、去向（skills 里的说法；代码里是 `destination`，规则编辑器的目录里除场景外还含一个 `agent.mcp`，表示交给 Agent 经 MCP 调用）、消费入口（`specs/action-architecture/spec.md` §3）。

**推荐选项（recommendation option）**

- 定义：判断结果里「建议做什么」的一项。一项要么是一个动作引用（`recommended_actions`，精确的 `ActionReference` 加 `provider_id`），要么是消费场景在 `result_schema` 里列出的符号（`suggested_behavior_ids`，只在该场景内有意义，由场景所有者映射到自己的按钮或动作）。推荐不授予执行权限。
- 代码里这一概念大多还叫 behavior：结果类型 `molis.behavior-recommendation.v1`，字段 `suggested_behavior_ids`（也存在 `function_judgments.suggested_json` 里），场景常量已改名 `*_OPTION_ID`；编辑器目录（类型 `JudgmentRuleAuthoringOption`，`packages/contracts/src/modules/functions.ts`；`apps/local-host/src/recommendation-catalog.ts`）的字段已改为 `options`、`option_id`、`option_ids`（2026-11-03，BL-900）。Manifest 的 `behaviors` 已在 2026-10 删除。
- 旧称：行为。文档不再用这个词指它。

### 2.3 AI 执行体系

**Agent**

- 定义：按一个角色运行、有多轮循环和工具、经动作服务使用被授权的动作、副作用进入审查队列的 AI 工作者。一次有界的文字、结构化、图片或判断调用不是 Agent（`docs/platform/PROLOGUE-AI.md` §2）。
- 内置 Agent 由 `horizontal/agent-host` 经 Prologue 运行（动作的可调用者 `agent`，客户端 id `agent:prologue`）；系统级的助理（Assistant）是其中一个，角色 id 是 `assistant`（`apps/local-host/src/assistant/assistant-agent.ts`）；插件用 Manifest 的 `agent` 块声明自己的 Agent（`AgentManifest`）。外部 Agent 是在 Claude Code、Codex 等外部 Runtime 里运行的工作者，经 MCP 使用动作（可调用者 `mcp`）；它所在的外部 Runtime 可由 `horizontal/runtime-host` 启动、恢复。
- 文档里区分两面，一个词只指其中一面：
  - 写 Runtime（已知是哪个产品时写产品名，如 Claude Code）：说的是产品或环境，是被探测、被选用、被当作导入来源、被扫描、被启动、被连接的对象，连同它的命令行、配置目录和进程。
  - 写 Agent（外部的写「外部 Agent」）：说的是在 Runtime 里运行的工作者，是做事、使用自己的登录与权限、请求授权和提问、调用动作、被审查的对象。
  - 判法：看句子里它在做什么。在做事，写 Agent；在被选、被找、被启动，写 Runtime。所以「Claude Code 是一个 Agent」「扫描本地 Agent」都是把产品叫成了工作者，不再这样写；「外部 Agent 使用自己的权限」是对的。
- 外部 AI 工具在界面里有许多叫法（原生 Agent、本地 Agent、本机 Agent、外部原生 Agent、外部 Agent、Agent CLI、单写的 Agent、执行工具、Runtime），多数指的是产品而不是工作者。第 4 节 U6 把它们逐条分成两组，建议界面也按这两面写。

**Runtime（AI Runtime）**

- 定义：能运行 Agent 或与用户对话的 AI 环境。本机有两类：Home 唯一的 Prologue Runtime（内置），以及外部 AI 工具。`horizontal/agent-host` 注册 Runtime 并记录各自的能力矩阵，`horizontal/runtime-host` 启动、恢复外部 Runtime 的进程和终端。产品对 Runtime 保持中立（`PRODUCT.md`）。
- 另外两个东西也带 Runtime，写的时候必须加限定：**Plugin Runtime**（`packages/plugin-runtime`，插件的安装、授权、隔离和生命周期；「Runtime 插件」指经它装配的插件；原构建期装配的内置插件已全部迁入 Plugin Runtime，`tests/builtin-plugin-assembly-gate.test.ts` 的 `APPROVED_BUILD_TIME_EXCEPTIONS` 现为空，不得新增，规则见 `AGENTS.md` 硬约束）；**项目运行对象**（`MolisWorkProjectRuntime`，`apps/local-host/src/project-host.ts`，宿主为一个已打开的项目装起来的存储和协调对象）。
- 裸写「Runtime」只指本条的 AI Runtime（`docs/runtime.md` 与 `docs/mcp.md` 都是这个用法）。

**外部工具、产品入口**

- 定义：外部工具是 Molis 之外的 AI 开发工具，唯一的名单是 `packages/contracts/src/platform/external-tools.ts` 的登记表 `EXTERNAL_TOOLS`。产品入口是它的一个可用形态，登记表一行一个，`id` 就是入口的 id：`claude-code` 和 `claude-code-web` 是两个入口。入口之间是否共用会话，实测后才写进 `shares_sessions_with`。
- 和 Runtime 的关系：外部 Runtime 都是外部工具，反过来不成立。登记表里带 `mcp_integration` 或 `terminal` 的入口才是 Molis 接入或运行的 Runtime，`SUPPORTED_RUNTIME_IDS`、`TERMINAL_RUNTIMES` 由这两个字段派生；其余入口只登记它给了什么、缺什么。说「扫描、连接、启动」时对象仍写 Runtime，说「读它的会话、它有没有这项能力」时写外部工具或产品入口。
- 登记不等于接通：登记表写这个工具给了什么，Molis 有没有接上由服务在运行时报告。

**外部会话、会话来源、读取范围、待归类**

- 定义：**外部会话**是外部工具自己保有的对话会话，身份是 `(entry_id, location_key, native_id)` 派生的 `session_key`（前缀 `xs_`，`packages/contracts/src/services/sessions.ts`）。`horizontal/sessions` 只在 `<Home>/external-sessions/external-sessions.db` 里存索引、目录关系缓存、来源进度、读取范围、本人归属决定与模型归属建议；对话全文每次向原来源实时只读，不落盘（标题与 AI 建议短引文是短摘要，不是转录副本），也不向外部工具发消息或恢复进程。
- **会话来源**是一个产品入口在某个位置的一份可读来源，由 `(entry_id, location_key)` 唯一标识（如本机默认目录 `local:default` 或已绑定连接 `connection:<id>`）。没有适配器的入口如实报 `unsupported`（区分 `tool_gap` 与 `adapter_pending`），不伪装成空列表。
- **读取范围**是本人对每个会话来源显式设置的允许开关、可选的目录范围与连接选择（`session_read_scopes`），外加每个项目独立的「允许个人助理读取归入本项目的外部会话」开关（`session_project_ai_reads`，默认关闭）。默认不扫任何外部工具目录；每次列会话、读正文、工具内搜索、系统搜索与个人助理单轮引用都在返回前重新核对读取范围（`S-sessions-recheck-before-return`）。
- **待归类**指尚未由本人归入现存项目、也未能通过唯一项目文件夹或经双向核对的 Git worktree 自动归入单个项目的外部会话（覆盖 `left_unfiled`、`project_gone`、`ambiguous`、`tool_linked`、`relation_gone`、`no_relation` 六档；`reported` 是工具上报绑定下的独立归属状态，不属于待归类）。模型归属建议（`sessions.attribution.suggest@1`）只给出候选、理由与依据，最终归属只由本人决定（`S-sessions-person-decides`）。

**Agent role（角色声明）**

- 定义：插件或系统声明的一种 Agent 工作方式：`role_id`、版本、名称、执行档位（`read-only`、`text-edit`、`workspace-write`、`operate`）、工作区方式、由哪几段提示词按层（`base`、`role`、`project`、`task`）组成。起跑前 Host 从声明里冻结它，运行中不能变宽（`AgentRoleDeclaration`，`packages/contracts/src/platform/plugin-agent.ts`；`docs/horizontal/agent-host.md`）。
- 来源：插件 Manifest 的 `agent.roles`，或系统内置（`apps/local-host/src/agent-definitions/builtin-agents.ts`）。设置的「角色」页把它们列在「系统与插件带来的角色」下。

**Character**

- 定义：个人拥有的 AI 做事方式：标题、指令、可选的内置工具范围和动作范围（用来限制，不授予权限）、可附带导入的规则与 Skill 快照。原件、版本及项目成员归 `modules/characters`。任务存原件或成员的稳定引用，由 Agent Host 在运行开始时钉固定版本。项目成员的做事方式与能用什么默认各自跟随原件，项目改过的一节可恢复跟随。发布为成果 `character.definition.v1` 是独立操作。插件须在 Manifest 的 `characters.role_ids` 声明哪些 Agent role 接受个人角色。
- 归属（2026-10-08 用户决定，`specs/archive/repository-anti-corruption/spec.md` §1「Characters 的代码身份」）：Characters 不是插件，是宿主设置里的一节，界面仍是「设置 › 角色」；代码并进宿主或一个 Module（2026-10-18 定为 `modules/characters`），它的安装记录与 Runtime 条目一起删。文档按「设置的一节」写；只有讲落地前的代码时才写「Characters 插件」。（CHR-1 已落地，2026-10-22；旧安装记录改走维护，见 `docs/releases/CHECKLIST.md`。）
- 现行代码（CHR-1，2026-10-22 已落地；之前是 `plugins/native/characters`，一个经 Plugin Runtime 装配的插件）：Characters 没有自己的包、Manifest、`registration` 和监督器条目。动作声明、处理器与归属绑定在 `modules/characters`，宿主侧有 5 个文件：`apps/local-host/src/characters-host.ts`（为每个项目注册动作提供方）、`apps/local-host/src/characters-http.ts`（页面 14 个地址的门）、`apps/local-host/src/character-import-discovery.ts`、`apps/local-host/src/character-import-plugins.ts`、`apps/local-host/src/character-native-execution.ts`。动作提供方仍叫 `system.characters`（`kind: "plugin"`，标题 Characters，D1），所以动作引用、MCP 工具名与已发布的生产者继续对得上；有了 Module 这一种之后叫什么，是 BL-378。已发布的版本里存着生产者身份（`CHARACTER_PLUGIN_ID`、`CHARACTER_PUBLISHER_SIGNATURE`，`packages/contracts/src/modules/characters.ts:14-15`），`modules/characters/src/publications.ts:26` 读取时核对，两个值保留；发布写入的 `producer_plugin_version` 是产品版本（D4）。这是代码身份，不属于术语改名。
- 代码：`CharacterDraft`、`CharacterContent`（`packages/contracts/src/modules/characters.ts`）。
- 注意：设置的「角色」页同时列出 Character（「我的角色」）和 Agent role（「系统与插件带来的角色」）。界面把两者统称「角色」，文档分开写：个人的叫 Character，声明出来的叫 Agent role。裸写「角色」只用于引用这个界面标签。

**Skill**

- 定义：一份按需读取的文字做法，有名称、适用说明和正文，可声明它会用到的工具；它不授予任何权限，权限仍来自动作授权。同一种东西有三处载体：
  1. 仓库的 `skills/<名>/SKILL.md`，给开发工具和插件创作台用（随安装发布，不挂进用户的 Runtime，第 44 批删除了 `goal-advance`；创作台挂载 `molis-plugin-dev` 的章节，见 `apps/local-host/src/plugin-builder/skill.ts`）。
  2. 插件为 Agent 提供的 Skill：类型 `AgentSkillDeclaration` / `AgentSkillDefinition`（`skill_id`、`version`、`name`、`summary`、`tools`、`body`），Manifest 里有两个位置：`agent.skills` 是插件自己的 Agent 用的，`methods` 是提供给别的 Agent（助理、Character）用的；别的来源（内容包、从本机导入）都进同一个技能目录（`system.skills`）。Coding 旧的项目目录安装（`agent.skills.discover`、`agent.skills.install`）已在第 09 批删掉。起跑时只接受精确的 id 与版本。
  3. Character 里导入的 Skill 快照（`import_snapshot.skills`），每轮选用其中几个。
- 取舍：Prologue SDK、导入来源和代码类型都叫 Skill；只有界面和少数标识符（Manifest 的 `methods` 键、`assistant.methods.*`）叫「方法」，而「方法」在界面里还指规划方法、研究方法、连接方式。所以文档统一写 Skill，其余三个「方法」必须写全名。
- 旧称：方法（指 Skill 时）、Method。

**能力包（kit）**

- 定义：把做一类事要用的东西放在一起看的一个包：技能、MCP、工具，以及搭配的角色和角色的提示词。能力包只是聚合视图，不存任何东西，也没有注册表；每次读时由 `horizontal/kit` 按当前安装现算，界面在设置 › 能力包（`/settings/kit`；旧地址 `/settings/skills` 已删，没有兼容跳转）。
- 三种包：一个插件的安装（`plugin:<install_id>`，应用插件与只有声明的插件都是，插件本身就是一个包，Manifest 不加键）；Molis Work 自带（`system:builtin`：宿主内置的角色与提示词、个人助理和没有归属角色的提示词、全部 Agent 工具、对外的 Molis Work MCP）；你的角色（`system:characters`，你写的 Character）。用户自己组包还没有做（[BL-kit-user-packs](../../specs/backlog/BL-kit-user-packs.md)）。
- 条目五类，各有各的主人：技能（插件声明与 Agent 定义登记）、提示词与插件角色（插件声明与 Agent 定义登记）、Character（`modules/characters`）、工具（Agent Host 的工具全集）、MCP（项目 MCP 归 Agent Host 的 MCP 库，连接带的归连接器，对外的归对外接入）。每个主人写一个上报动作，能力包按登记盖上来源与所属的包，不由上报者自称。
- 能开关的只有技能（关、自动、仅手动，存在 Agent 定义登记）；其余条目在能力包里看，改去它自己的页面。包没有整包停用。
- 导出导回：包导出成一个文件，内容包原样带签名，加上本人的提示词改写和角色、工具、MCP 的引用（只带名字和版本，不带配置、地址和凭据）。导回时各部分走各自的路：内容包走插件的安装确认，提示词改写逐条确认后套用（见「提示词改写文件」），引用只核对这里有没有。
- 合同与设计：`specs/capability-pack/contract-design.md`；代码：`horizontal/kit`、`apps/local-host/src/kit-*.ts`、`apps/workbench/src/settings-kit.ts` 与 `src/browser/kit/`。

**其余三种「方法」（必须写全名）**

- 规划方法（planning method）：拆解与规划用的方法，是技能目录里随系统自带的一包技能（`packages/system-skills/planning-methods`，37 个，给个人助理用，默认「自动」；用户 2026-11-14 定，第 41 批）。和 Goals 没有关系：助理用它拆解，结果要不要写进 Goals 由助理用 Goals 自己的动作决定。Goals 只留图检查与变更影响（`goals.planning.graph.check`、`goals.planning.impact`），不存、不采用方法。旧称：Goals 的方法库、个人方法、`PlanningMethodPack`（已删）。
- 连接方式（connection method）：一个服务可用的授权途径，`ConnectorMethodOption`（`kind` 为 `oauth`、`cli`、`token`、`mcp`，`packages/contracts/src/services/connector-host.ts`）。

**写后检查器与等待检查器（必须写全名）**

- 写后检查器：人在平台的项目设置里（和项目的目录在一起，不在 Coding 的设置页）给一个已授权文件夹保存的一组命令（`agent.write_checkers.list`、`agent.write_checkers.save`；配置的主人是 `horizontal/agent-host`）。Agent 写完一个文件，宿主按配置顺序取第一个适用的，换进文件路径，交给 SDK 经命令审查去跑（`specs/prologue-adoption/spec.md` §6.0p）。代码与存储里叫 write-checker。
- 等待检查器：Agent 的一步等一个外部条件时，宿主替 SDK 去看那个条件的代码（`molis.action-query`、`molis.file-present`，在 `horizontal/agent-host/src/adapters/prologue-checkers.ts`），只看不改。
- 两者都不调模型，也都不是判断规则。裸写「检查器」分不出是哪一个，所以必须写全名。

### 2.4 项目与 Board

**项目（Project）**

- 定义：唯一的工作边界。`project_id` 是它唯一的身份：目录条目用它标识项目，宿主据此选择分区数据库（`docs/system/ARCHITECTURE.md` §2、`docs/modules/projects.md`）。每个分区有一个 SQLite 主库，插件按声明使用主库或持有分区独立库。「个人空间」是保留身份的项目分区，不列为项目，不能改名或删除。
- 内置插件在个人空间与项目的启用方式见 `PRODUCT.md`「Platform and Plugins」。

**项目的目录（输入目录 / 输出目录）**

- 定义：项目关联的本机文件夹，每个带角色 `roles`：**输入**（只读，可多个）与**输出**（唯一，可写；同一个文件夹可以两者都是）。读写经动作：读是 `projects.directories.get@1`（受众含 user、plugin、agent、workflow、mcp），改是本人的 `projects.directories.{add_input,remove_input,set_output,repair,map_source,unmap_source}@1`（权限 `projects:settings`），都带读到的 `expected_revision`，过期以 `actions.conflict` 拒绝。只作输入的目录谁都只能读：Git、终端、Character、Agent 的会话与轮次不在那里写或跑（`projects.directory_input_only`）。
- 默认输出目录：没选过输出的项目，输出是 Home 的 `outputs/<project_id>/`，目录库里是真实的一行（`canonical_path` 是 `project-output:<project_id>`，不存路径）；文件夹第一次写或运行时才建。
- 存储：目录库 `projects/catalog.db` 的 `workspaces`、`workspace_project_memberships`（`role_input`、`role_output` 两列）、`workspace_source_links`（另一台设备的目录对应到本机的哪个文件夹）和 `project_instruction_settings`（关读取的开关与本人确认过的输出；2026-11-19 发布前 v1 复位拍平后的目录库第 1 版基线，后续结构演进经 `apps/local-host/src/project-catalog-contract.ts` 的 `CATALOG_UPGRADES`）；项目库的 `material_recent_uses` 是「最近用过」（同属 `apps/local-host/src/project-database-schema.ts` 第 1 版基线）。
- 旧称：「工作区」「工作目录」在指项目文件夹时退役；「浏览目录 / 首选工作区」是已删除的旧设置，不再有。

**目标资料库（Goals 根记录）**

- 定义：Goals 在每个项目数据库里的根记录，一个项目一条：记录当前聚焦的 Goal，Goals 的其他记录挂在它下面（表 `boards`，`project_id` 是主键，外键指项目库的 `project_root`，由 Goals 的 Manifest 声明：`plugins/native/goals/src/project-database-goals.ts` 的 `GOALS_BOARDS_SQL`；记录类型 `GoalsBoardRecord`，`plugins/native/goals/src/contract/goals.ts`）。它不记项目的名字（S8 起没有 `title` 列，名字的主人是项目目录的 `display_name`）。它不是项目：项目身份是 `project_id`，这条记录用同一个 `project_id` 作键。
- 动作 `goals.board.initialize`（标题「初始化目标资料库」，`plugins/native/goals/src/library-actions.ts:21`）创建它；没有它时 Goals 的读写报「这个项目还没有初始化目标资料库」（`plugins/native/goals/src/module/command-support.ts:23`，2026-10-08 起的界面文案）。项目数据库本身的身份校验已改为核对平台 `project_root`（`apps/local-host/src/managed-project-database.ts:25-27`），不再要求每个项目库都有 `boards` 行。
- 文档写「目标资料库」（与界面同名）；代码里仍叫 Board，改名见 R-A1。

**Board**

- 不再是项目的名字。2026-10 起 `board_id` 已改为 `project_id`（`docs/system/ARCHITECTURE.md` §2），文档里不再用 Board 指项目。
- 代码里还剩的 Board 标识符指的是项目或目标资料库：多数是目标资料库（`GoalsBoardRecord`，表 `boards`）。表名 `boards` 按 2026-10-06 的决定保留（它是 Goals 的根记录，不是第二个身份）；其余标识符的改名见第 5 节。
- 正当的别的用法，不属于改名范围：Goals 的**看板**视图（与列表、依赖画布并列，同一份 Goal 与关系的派生视图）；Agent 的**任务板、步骤板**（Prologue SDK 的概念，`horizontal/agent-host/src/adapters/prologue-taskboard.ts`、`plugins/native/coding/src/taskboard.ts`）；设计系统的**组件板**（`/__ui/catalog`，`DESIGN.md`）。

### 2.5 其他易混的词

- **观测和采集层**：平台共用的产品能力（包 `horizontal/observation`，用户看到的名字是「工作记录」），记录获准的用户行为、过程、结果与当时条件，提供工作记录、证据快照、覆盖登记与缺口、样本留存；读取动作、用途与跨项目权限、保留与清理、界面归第 29 批，样本留存由第 30 批接入（现行干净基线 `observation.db` v1、`observation.holds.*@1`）。评测负责判断效果，主动助理负责理解与建议，二者共用记录。第 28 批已接入写入面（#2059，2026-11-14 合入 `4417d2bcd3`）；见[独立需求](../../specs/observation-collection/spec.md)、[合同稿](../../specs/observation-collection/contract-design.md)与[评测设计](../../specs/observation-collection/evaluation-path-design.md)。
- **工作记录**：采集层写成的一条条记录（谁、在哪、什么时候、哪个阶段、结果、当时条件、证据引用和覆盖状态）。它不是业务事实，业务状态仍向主人读；写入面见 `horizontal/observation`。
- **端到端评测**：包 `horizontal/evaluation`、系统动作 `system.evaluation`；从初始意图与条件到真实交付，按冻结样本的独立预期判定、比较和复查。它只持有评测样本、冻结预期、运行结论与人工复查（`<Home>/evaluation/evaluation.db` v1），原始记录、证据与样本留存仍归观测采集层。
- **评测样本留存**：`observation.holds.{put,release,list}@1` 在采集层为评测样本关联的记录与加密快照挂的豁免；有效期默认 120 天，过期失去豁免，删项目或清插件数据优先。
- **隔离回放**：在 `withObservationSource("replay", ...)` 中重跑样本，目标动作的记录标 `source_class: "replay"`；外部发送/连接器写动作被受控 client 阻断并记回执，真实工作查询默认排除回放。它不重写历史事实，内部本地写仍须由场景使用隔离临时项目。
- **未知与失败**：评测结论的闭集是 `passed`/`failed`/`unknown`；覆盖缺口、证据缺失、窗口未完、未曝光、待人工复查归 `unknown`，只有观察到硬违例才判 `failed`。
- **六阶段**：`understanding`、`materials`、`skill`、`interaction`、`execution`、`delivery`，用于定位失败和跨版本差异；没有预期的阶段是未评测，不是通过。
- **证据快照**：主人不保留历史的内容（页面正文、提示词与 Skill 正文、模型实际收到的请求、当时呈现的候选），由采集层按内容摘要加密存一份只读副本，随记录的保留期和清除一起删；主人已有固定版本的只放引用（[D1](../../specs/observation-collection/spec.md#9-决策记录)）。
- **覆盖登记与缺口**：`coverage` 与 `coverage_gaps` 两张登记，按主人、事实、入口、项目记完整／未接入／暂不可用／丢失／截断／已脱敏／到期清除／已清除（`purged`）／不适用／按规则不记；缺记录不能当成没有行为。
- **来源类别**：`real`、`first_read`、`catch_up`、`imported`、`trial`、`replay`、`demo`、`system_check` 八类；前四类区分真实发生、首次读取已有、断线补读与用户导入，后四类是模拟，主动助理、评测与导出默认不进真实成果与效果口径；本人回看保留并标注来源。
- **提供方**与**供应商**：提供方是动作的提供者（`ActionProvider`）；供应商是模型厂商。
- **运行状态**在界面上指宿主与后台任务此刻在不在运行（在运行／等着／没在运行）；包清单里的「运行状态」指包的运行方式（在用／Runtime／构建期／非产品）。文档指后者写全「包运行状态」。
- **错过的事**归事实主人（Schedule、Feed、助理定时），平台不另存；「没在运行」是宿主停了这个容器层面的状态，「错过」是某一件到点没跑的工作层面状态，两者不混。
- **工具**必须加限定：MCP 工具（动作的呈现）、Agent 工具（内置 Agent 一轮里的工具，如 `ask-user`、`find-capabilities`）、执行工具（界面「AI 与执行工具」页里的外部 Runtime）。
- **后台作业**必须加限定：事项线的后台任务（面板里的一项，按后台任务总表的统一形状报上来；下面两种作业各报成一项任务，见速查「后台任务」）；已受理的后台执行（`services.background.start`，一次声明了 `background_job` 的命令受理后继续做完，随那次调用的授权，撤权就停，S-18）；随激活作业（`services.background.keep`，随插件这次激活存活，属于安装，S-52）。
- **事件**必须加限定：线上的事件（事项线上的一项，登记方按 Manifest 声明的事件读取动作报上来，见速查「线上的事件」；只有在事项线的界面和 `specs/work-line/` 里可以单写「事件」）；插件事件（运行中的插件经 `services.events.publish` 发，落项目库、按订阅者续投）；宿主事件（宿主自己发，如定向的 `host.review.settled@1`、广播的 `host.workspace.changed@1`，只投给收件安装、不落库，S-54）；领域事件（构建期插件与 Module 写进项目库事件流的事件，X-6 的另一种来源，还没有订阅口）；页面里的 DOM 事件（`CustomEvent`，登记在 `packages/contracts/src/platform/dom-events.ts`）。
- **角色**在外观里另有两个意思：令牌角色（共同规格里的一个令牌，如 `ink`、`r-card`）和字体角色（`body`、`control`、`title`、`display`、`code` 这类用途）。它们是 `ui-spec.json` 的字段，和 Character、Agent role 无关；文档写全「令牌角色」「字体角色」，不裸写「角色」。
- **Function**：在代码里同时指判断规则（`modules/judgment-rules`）和工作流程的模板转换（衔接类型 `function`）；文档写判断规则或模板转换。
- **呈现形态（名字片、行、卡片、速览）**：智能呈现的四种公共展示形态。名字片只给图标、名字、主人与打开；行加字段与状态；卡片加色带与操作；速览是锚定浮层（窄屏或触屏为底部弹层）。声明归插件 Manifest，确定组合归 `horizontal/surfaces`，渲染入口是 SDK 的 `renderPresentationForm`；不要把首页的插件卡（plugin card）也叫「卡片」。
- **挂载位（surface slot）**：插件在 Manifest 里声明的 `surfaceSlot`，别人经组合把对象放进这个位置；声明带 `accepts_forms`、`refuse_kinds`、`max`。它不是一个插件的整页，也不是第二套挂载协议。
- **接着做**：基础首页三组中的第二组，从工作记录读最近在做的几件，最多三件；写入面第 28 批已接，读取面第 29 批才交付，读不到时这一组不出现，当前首页不画这一组，也不拿别的东西凑。

### 2.6 讨论（项目讨论）

- 定义：右栏的「讨论」页签（页签名「讨论」，页内标题「项目讨论」，内嵌页标题「群聊与 Thread」）：一个项目里的群聊和内联 Thread。它是在用、会继续迭代的产品功能，不是实验，也不是待删的东西（2026-10-08 用户决定，`specs/archive/repository-anti-corruption/spec.md` §1「右栏『讨论』页签与 IM 代码」）。
- 代码：页签与内嵌框在 `apps/workbench/src/side-panel.ts:38,42`；服务端包 `server/`（`@molis-ai/molis-work-server`，Home 下的库 `server/server.sqlite`，表名前缀 `mw_`，`server/src/database.ts`）里的群聊域；界面包 `packages/im-ui`（`@molis-ai/molis-work-im-ui`）；合同子路径 `@molis-ai/molis-work-contracts/services/im`；宿主挂载在 `apps/local-host/src/im-server.ts`。`apps/server` 是同一服务的独立启动器，没有产品入口，去留随功能迭代另定。
- 写法：文档写「讨论」或「项目讨论」，代码缩写是 IM。不再写「IM 实验」「实验线」。它也不在内置插件清单里。
- 同一决定里的三处账目修正不属于命名，列在这里避免误会：`server/server.sqlite` 已登记进 Home 数据与备份表（`docs/system/HOME-DATA.md` 3.4），`uninstall --purge-user-data` 也清除 `server/`（W2-12）；宿主不再直接读它的表（`apps/local-host/src/im-server.ts` 已于 W2-06 改走 `ContinuityService.projectOwner`）；`server` 的包类别已由基础包改成业务包（`scripts/workspace-packages.mjs:36` 标 `module`，按 Module 规则检查）；`packages/im-ui` 是界面包、不拥有事实，仍标 `foundation`（同文件第 37 行），是否改类另待决定。

### 2.7 术语与翻译键

- 现行写法：全系统经 `apps/workbench/resources/languages.json` 并行支持中 / 英 / 日三语（`zh`/`en`/`ja`）并面向 N 语种扩展。代码用 `t("<主人>.<位置>.<元素>", 参数)`，各主人在自己的语言文件（`locales/<语言>.json`）里提供对应语种文案；日期和数字用 `format` / `dateArg` / `numberArg` / `dateTimeLocale()`，存下来以后才显示的系统句子存 `OwnedTextRef` / `TextRef`。平台文字主人登记在 `packages/design-system/resources/registry.json`（现含 `workbench` 位于 `apps/workbench/resources/locales/` 与 `im-ui` 位于 `packages/im-ui/resources/locales/`），各插件在自己的 `locales/` 维护，不合成总表。用法见 `skills/molis-plugin-dev/text-and-appearance.md`。
- 第 14 批先交合同、工具和样例，第 16 批将现有入口一次切换。此前的中文原文键、`*_EN` 聚合与 `ui.messages` 不再是作者写法；旧字段明确拒绝，不在运行时保留两套读取。用户自己的项目名、正文、历史对话和原始回执保留原文。
- 决定（2026-10-08，`specs/archive/repository-anti-corruption/spec.md` §1「界面翻译」，用户没有选推荐）：全部换成稳定键，词典按主人分，CI 查缺失、无用与冲突；路线第 5 波的「翻译按主人分」改成「稳定键」，先做一个插件样板（W5-03）。
- 术语怎样对应键（规则；实际用法有调整时，在同一个 PR 里改本节）：
  1. 键标识概念和位置，不含措辞；各语种（`zh`/`en`/`ja` 及扩展语种）措辞都是语言文件的值。所以第 4 节的界面用词获批后只改对应语言的值，键、代码标识符和文档都不动；不获批就保持现值。各语种值同一批校准，例如「能力」在英文中译作 Capabilities（`apps/workbench/resources/locales/en.json` 的 `workbench.settings-assistant.capabilities`）。
  2. 键用英文小写加点分层，形如 `<主人>.<位置>.<元素>`：主人是插件 `plugin_id` 的最后一段，或平台主人（`workbench`、`im-ui`）；`settings`、`shell` 这类宿主区域写成 `workbench` 的第二段（`workbench.settings.*`），不另设主人。第一段只用小写字母、数字和连字符，所以下表「键里的词」用在第二段起。键里指本表概念的那一段，用下表「键里的词」；旧称不进新键。示例（不是现存的键）：`workbench.judgment_rule.editor.scene`。
  3. 下表的词与第 5 节 R-A 的新标识符同源，代码改名完成后键里的词与标识符一致。
  4. 同一主人、同一语言的词表不允许重复键；检查同时核对主人的声明、各语言缺键、多余键和参数。不同位置的键若指同一概念，措辞仍要对照本表；例如 U1 的「动作库」和「能力库」不能仅靠键不同而并存，语义一致性由评审核对。
  5. 未使用的旧术语不通过改名继续保留；删去无用条目，避免把历史措辞带进新入口。

| 术语 | 键里的词 |
| --- | --- |
| 动作 | `action` |
| 动作目录 | `action_catalog` |
| 动作服务 | `action_service` |
| 宿主能力 | `host_capability` |
| 判断规则 | `judgment_rule` |
| 消费场景 | `scene` |
| 推荐选项 | `recommendation_option` |
| Skill | `skill` |
| 能力包 | `kit` |
| 规划方法 | `planning_method` |
| 研究方法 | `research_method` |
| 连接方式 | `connection_method` |
| Agent | `agent` |
| Runtime（AI Runtime） | `runtime` |
| Agent role | `agent_role` |
| Character | `character` |
| 项目 | `project` |
| 插件 | `plugin` |
| 讨论 | `discussion` |
| 外部会话 | `external_session` |
| 会话来源 | `session_source` |
| 读取范围 | `read_scope` |
| 待归类 | `unfiled` |

### 2.8 状态

| 术语 | 含义 |
| --- | --- |
| 公开状态词汇 | 平台能力对其消费者使用的一组状态 ID 和家族，来自 [contracts 词表](../platform/STATE-VOCABULARY.md) |
| 状态家族 | 状态环的语义类别，例如进行中、需核对，与业务状态 ID 各有各的用途 |
| 状态机声明 | Manifest 的 `state_machines`，包含机器 ID、版本、状态及其家族、初始态和终态 |
| `machine_id` | 一台机器的稳定 ID，由插件 ID 和一个本地名组成 |
| 兑现 | 运行实现提供与清单一致的状态机；Plugin Runtime 在启动前核对，不一致不启动 |
| 登记 | 从定义和已安装发行包的 Manifest 读取出来的机器元数据投影 |
| 流水账 | 状态主人为中断恢复或幂等留在自身库里的操作记录 |

### 2.9 记忆

| 术语 | 含义 |
| --- | --- |
| 有界历史 | 一条记忆只保留最近 N 版正本快照的窗口（默认 20，`config.memory.maxRevisionsPerEntry`），由 Prologue SDK 在单条密文记录里持有；被裁掉的版本明确拒绝恢复 |
| 恢复（restore） | 按保留窗口内的版本把旧正文追加成新版本，重新过写入门；不是回滚，也不改历史 |
| 空 `resident` | 本轮没有常驻记忆引用（`resident: []`）；SDK 不发 resident 召回、不读存储、不做授权往返，但仍留 `outcome: "none"` 的回执 |
| 通用关联对象（`applies.objects`） | 记忆适用条件里的 `{ plugin_id, kind, id }` 引用，用来替代只指向 Goals 的 `goal_ids`；不在记忆合同里点名某个插件 |

### 2.10 技能创作与改进（第 42 批）

| 词 | 定义 | 界面用词 | 不要写成 |
| --- | --- | --- | --- |
| 技能草稿 | 一次改动先成为的未生效版本：属于一个范围，记住对象（新技能／自己的第几版／改一份通用技能）与修订号；采用前不被任何一轮使用 | 草稿 | 临时技能、未保存的技能 |
| 已知答案 | 草稿带着的一次任务、材料与用户认可的结果；回放拿它当对照 | 已知答案 | 测试用例、样本（指评测样本时） |
| 回放 | 只经宿主文字模型、不带工具地按技能正文做一遍已知答案，再把结果和已知答案逐条对照；记录来源 `trial`，不算真实工作 | 回放、试用 | 执行、跑技能 |
| 采用 | 本人把草稿签名安装成「我的技能」包的下一版；采用前必须把每个已知答案在这一修订上回放过，有出入要本人确认 | 采用 | 保存（第 41 批的旧说法）、发布 |
| 恢复 | 从某个已签名版本开一份新草稿，采用后成为下一版；不是回退，不改历史 | 恢复这一版 | 回滚、退回 |
| 改一份 | 把一份通用技能复制成自己的草稿，记住来源与版本，替换 `~~` 占位符；来源出新版时可看差别、带进草稿或先不管 | 改一份我的 | 定制（泛指时）、克隆 |

## 3. 插件的名字

### 3.1 五样名字

| 名字 | 是什么 | 例子 |
| --- | --- | --- |
| `project_plugin_id` | 项目里启用与隐藏、插件切换器、工作面都用的短 id（`ProjectPluginId`） | `goals`、`form`、`plugin-builder` |
| `manifest.plugin_id` | 插件的身份键，安装记录、事件订阅、发行物留存、提示词覆盖（`owner_id`）等都以它为键；签名变了同样视为另一个插件，旧授权、存储和绑定不继承（`docs/platform/PLUGIN-PLATFORM.md` §2） | `io.molis.work.todo` |
| `plugin_uuid` | 插件唯一身份（第 113 批起，合同 `platform/plugin-identity`）：新建、打包、创作台生成时铸造的 UUID，内置插件各持固定值；授权主体键 `plugin:<uuid>`、分区库 `libraries/<uuid>.db` 都按它。允许同名，不认名字、版本、安装号或签名。`113-3A` 只定写法，Manifest 与各处换上去在后续步骤，换完后取代 `manifest.plugin_id` 与 `project_plugin_id` | `3f6c…-4…`（UUIDv4） |
| `manifest.name` | Manifest 里的名字。它不只是导航标题缺省时的显示名：成果类型声明、「继续」与「被谁引用」入口（含按声明链接的插件分组的小标题）里的 `plugin_title` 取它（`apps/local-host/src/artifact-type-registry.ts:180,155,163,199`），成果预览里的「在 X 打开原对象」用它（`apps/local-host/src/artifact-library-http.ts:78`），动作提供方的标题也取它（`packages/plugin-runtime/src/action-provider.ts:34`），所以会出现在界面上 | `Forms`、`待办` |
| 界面显示名 | `manifest.ui.views[].title`，插件切换器和标签页标题用它 | `Forms`、`角色` |
| 目录与包名 | `plugins/native/<目录>`，`@molis-ai/molis-work-plugin-<目录>` | `plugins/native/todo` |

### 3.2 写法规则

- 讲产品时先写界面显示名；要精确指代时写 `project_plugin_id`。路径、包名、`plugin_id` 只在讲代码或身份时写。
- `manifest.name` 应与界面显示名一致，因为上面几处会把它直接显示出来。曾经只有 `characters` 不一致（名称 Characters，界面「角色」）；它按 2.3 的决定并入宿主后（CHR-1，2026-10-22）这个差异已消失。
- 内置插件清单以各包 `src/registration.ts` 为准，`apps/workbench/src/builtin-plugins.ts` 的 `BUILTIN_PLUGIN_CATALOG` 从它们生成（现行代码共 **20 个内置插件**；Files 第 06 批退役、Text Stats 2026-11-22 退役、Alchemist 第 44B 批退役；Characters 并入 `modules/characters`，Artifacts 归 `modules/artifacts`，Shelf 第 44B 批收归平台部件 `modules/shelf`，插件创作台第 47 批收归 `horizontal/plugin-studio`，均不再列入内置插件目录）。官方集成的 `plugin_id` 是 `io.molis.work.integration.<连接器>`（`plugins/official-integrations/*/src/index.ts`）。

### 3.3 内置插件的名字对照

规则上 `plugin_id` 是 `io.molis.work.<project_plugin_id>`，目录和包名与 `project_plugin_id` 相同，界面 UI 声明（`UiContributionDeclaration`）里没有 `plugin_id`，登记时由平台按 Manifest 填（PG-098，2026-10-25）。下表列出全部 **20 个内置插件**，凡不规则的在最后一栏写明；表后第 1–4 条是跨插件的说明。（注：`成果 / artifacts` 现为平台模块 `modules/artifacts`，`Shelf / shelf` 现为平台部件 `modules/shelf`，`插件创作工作台 / plugin-builder` 现为平台自带入口 `horizontal/plugin-studio`，均不在此内置插件表中。）

| `project_plugin_id` | `manifest.name` | 界面显示名 | 不规则之处 |
| --- | --- | --- | --- |
| `goals` | Goals | Goals | |
| `inbox` | Inbox | Inbox | |
| `feed` | Feed | Feed | 存量的捕获成果记着旧生产者 `io.molis.work.native.feed` / `native:feed`（表后第 3 条） |
| `schedule` | Schedule | Schedule | |
| `coding` | Coding | Coding | |
| `git` | Git | Git | |
| `diff` | Diff | Diff | |
| `cognia` | Cognia | Cognia | |
| `images` | 图片 | 图片 | |
| `jelly` | Jelly | Jelly | |
| `lingguang` | 灵光 | 灵光 | |
| `todo` | 待办 | 待办 | |
| `pages` | Pages | Pages | |
| `form` | Forms | Forms | id 单数，名称复数 |
| `dataset` | Dataset | Dataset | |
| `ppt` | PPT | PPT | |
| `workflows` | 工作流程 | 工作流程 | Manifest 的 `plugin_id` 是 `io.molis.work.native.workflows`，比其他插件多一段 `.native.`（表后第 1 条） |
| `issues` | Issue | Issue | |
| `risk` | 风险 | 风险 | |
| `work-brief` | Work Brief | Work Brief | |

中文界面里这 20 个内置插件的显示名中英文混用：15 个用英文（Goals、Inbox、Feed、Schedule、Coding、Git、Diff、Cognia、Jelly、Pages、Forms、Dataset、PPT、Issue、Work Brief），5 个用中文（图片、灵光、待办、工作流程、风险）。Characters（`modules/characters`）、成果（`modules/artifacts`）、Shelf（`modules/shelf`）与插件创作工作台（`horizontal/plugin-studio`）均为平台能力而非内置插件；实验插件（`experiments`）、Files、Text Stats 与 Alchemist 已退役删除，均不在清单里。

表外的几处不规则：

1. **Manifest 的 `plugin_id` 多一段 `.native.`**：只有工作流程（`plugins/native/workflows/src/model.ts:7`）。它是安装记录、事件订阅、发行物留存和提示词覆盖（`owner_id`，`plugins/native/workflows/src/prompts.ts:5`）的键，改名属 R-B8（2026-10-26 已定不做，见 R-C）。
2. **UI 声明里不写 `plugin_id`（PG-098，2026-10-25 已改）**：原来 5 个插件共 16 个描述写成 `io.molis.work.native.<x>`，而它们的 Manifest 是 `io.molis.work.<x>`，构建期装配的插件没有一致性检查，所以没被发现。现在插件写的 `UiContribution.descriptor` 是 `UiContributionDeclaration`，没有 `plugin_id`；平台登记时按受信任的 Manifest 填（`ownedContribution`：`ui:register` 用安装上下文的 `plugin_id`，内置的 `registration.workbench.contributions` 用登记项的 `manifest.plugin_id`），声明自己带 `plugin_id` 一律拒绝（`declaresOwner`）。所以不再有「描述里的身份与 Manifest 不一致」这件事，R-A9 作废。
3. **存量成果版本里记着旧的生产者**：宿主时代 Feed 的出站规则自己写生产者 `FEED_ARTIFACT_PRODUCER`：版本 `0.0.0`、签名 `native:feed`，`plugin_id` 在 10-25（`6cac075ed`）之前是 `io.molis.work.native.feed`，之后是 `io.molis.work.feed`。RAC-510（2026-10-27，批 C）之后 Feed 经 `services.artifacts.join` 写，生产者由平台按 Feed 的 Manifest 盖（`io.molis.work.feed`、跟随产品版本——当时为 `0.3.0`，N34 后已复位为 `0.1.0`、`official-feed-binding`），类型对照 `artifacts.produces` 检查，`FEED_ARTIFACT_PRODUCER` 已删。生产者存在成果表的 `producer_plugin_id`、`producer_binding_signature`（`modules/artifacts/src/repository.ts:52`），所以存量还是旧值，改存量属 R-B9。
4. **贡献 id（`contribution_id`）不是插件 id**：多数内置插件的贡献 id 以 `io.molis.work.native.<x>.` 开头（如 `io.molis.work.native.todo.ui.v1`，`plugins/native/todo/src/ui.ts:4`）。这是贡献 id 的命名空间，不要拿它推 `plugin_id`；它不在改名范围内。


## 4. 界面用词决定记录

以下各项已由用户批准（U8 于 2026-11-04 批准，U1～U7 及 §4.1 于 2026-11-17 批准）。新增或修改用户可见文案时直接遵守本节结论，写作规范详见 [`skills/molis-plugin-dev/text-and-appearance.md`](../../skills/molis-plugin-dev/text-and-appearance.md#怎么写界面文案)。

**U1　动作叫「能力」还是「动作」（2026-11-17 已批准）**

- 现状：界面把动作目录叫「能力」：顶栏「能力」「打开能力服务」（`apps/workbench/src/arrival/shell.ts`），页面「能力库」（`apps/workbench/src/capabilities.ts`、`apps/workbench/src/settings-sections.ts`），创作台「能力板」（`horizontal/plugin-studio/src/agent-studio-client-board.ts`），角色页「角色可选能力」（`modules/characters/src/actions.ts`），助理提示词里的「可用能力目录」（`apps/local-host/src/assistant/assistant-service.ts`），报错「能力未注册或版本已失效」（`packages/kernel/src/action-service.ts`）。在 `apps/workbench/src`、`plugins/native`、`apps/local-host/src` 里，「能力」出现 264 行，「动作」200 行（只数 `.ts/.mts/.mjs`，不含测试和英文翻译文件；含注释、提示词和动作说明，不全是界面文字）。
- 同一页里两个词并用：判断规则编辑器里既有「从动作库加入」「原动作不可用」（`apps/workbench/src/judgment-rules/client-render.ts`），又有「搜索能力」「没有匹配的能力」（`apps/workbench/src/judgment-rules/ui.ts`、`client-render.ts`）。
- 同一组页面两个名字：顶栏进入的是「能力 · 系统服务」，设置里同样四页（能力库、服务连接、对外接入、调用记录）却放在「工具与接入」组下（`apps/workbench/src/settings-sections.ts`）。该组还含「AI 与执行工具」，范围比前者大，所以这一条不要求合并，只请确认。
- 决定（2026-11-17）：界面统一用「能力 / 能力库」指目录里的条目；页面上推荐给用户的下一步仍叫「动作」（「页面动作」「推荐动作」）。代码与文档仍写 Action。

**U2　界面里出现的「Functions」改成「判断规则」（2026-11-17 已批准）**

- 现状：Functions 插件已不存在，但这些用户可见的文字还在用这个名字：`apps/local-host/src/connector-access.ts`（错误提示「请在使用此连接的模型、Images、Functions 或 Coding 设置中……」）、`apps/local-host/src/connector-directory.ts`（TypeSafe 连接的说明与用途标签）、`apps/local-host/src/host-connector-methods.ts` 和 `apps/workbench/src/judgment-rules/client.ts`（「Functions 请求失败」）、`apps/local-host/src/plugin-builder-surface.ts`（「请在 Functions 设置中配置 TypeSafe Key」）、`apps/workbench/src/settings-connector-guide.ts`、`apps/workbench/src/settings-connectors.ts`（含按钮「查看 Functions」，实际链到能力库）。英文界面的对应译文随之改。
- 决定（2026-11-17）：界面全部改为「判断规则」（英文 `judgment rules`）。

**U3　Skill 在界面统一叫「技能」（2026-11-17 已批准）**

- 现状（历史快照，现行文案均已迁入各主人 `locales/*.json`）：Coding 旧词表里曾出现「项目方法」「安装方法」「方法」与「本轮使用的 Skills」混用，助理里曾出现「用一个能力或方法」和物料类型「方法」（`apps/workbench/src/scripts/client/assistant-island.ts`、`apps/workbench/src/settings-agent-diagnostics.ts`）。而「方法」还指规划方法、研究方法、连接方式。
- 决定（2026-11-17）：中文界面指 Skill 的地方统一写「技能」（与「设置 › 能力包」「技能目录」一致），英文写 `Skill` / `Skills`；规划方法、研究方法、连接方式必须写全名。

**U4　消费场景在界面统一叫「用途」（2026-11-17 已批准）**

- 现状：规则编辑器的步骤叫「选择用途」（`apps/workbench/src/judgment-rules/ui.ts`），能力库页和一批报错写「消费场景」（`apps/workbench/src/capabilities.ts`、`apps/local-host/src/judgment-rules-actions.ts`、`apps/local-host/src/local-host.ts`）。
- 决定（2026-11-17）：用户可见处统一写「用途」，替换报错和能力库页里的「消费场景」；文档与代码仍写消费场景。

**U5　Board 残留报错改为「目标资料库」或「项目」（2026-11-17 已批准）**

- 现状：「Board 已存在」「Board ID 和名称不能为空」（`plugins/native/goals/src/module/library-commands.ts`）、「Goal Tree 提案的 base_event_cursor 必须是当前 Board 已观察到的事件游标」（`plugins/native/goals/src/goal-tree-submission.ts`）、「项目数据库必须恰好包含一个 Board」（`apps/local-host/src/managed-project-database.ts`）。这些是动作和命令的报错，用户会在各入口看到。同日的文案改动（#299）已把「Board 不存在」和动作「初始化目标资料库」的说明改成「目标资料库」，所以这 4 处与它不一致。
- 决定（2026-11-17）：统一改为「目标资料库」或「项目」。错误码 `board.not_found` 等属合同，R-B3 保持原名。

**U6　「角色」同时指 Character 和 Agent role；外部 AI 工具和它里面的工作者都被叫成「Agent」**

- 现状（角色）：「角色」页把「我的角色」（Character）和「系统与插件带来的角色」（Agent role）放在一页（`apps/workbench/src/characters/ui.ts:41,47`）；Coding 的提示同一句里写「已发布角色」和「左侧 Characters」（`plugins/native/coding/src/panels-messages.ts:467`）。
- 现状（Agent 一词）：界面里指外部 AI 工具的地方写过「原生 Agent」「本地 Agent」「本机 Agent」「外部原生 Agent」「外部 Agent」「终端 Agent」「Agent CLI」，还有单写的「Agent」（导入对话框的下拉框标签，选项却是 Codex、Claude Code、Cursor 这样的产品；Shelf 的缺省运行工具名）；设置页「AI 与执行工具」写的是「Runtime」和「执行工具」（`apps/workbench/src/settings-renderer.ts:73-74`）。按 2.3 的判法逐条分，绝大多数是产品、导入来源或运行环境，只有几条在说工作者本身。
- 范围：按字面搜过源码里带中文的「Agent」（不含测试、规格、文档和词典文件），指外部 AI 工具或其中工作者的都在下面两张表里。指内置 Agent、插件自己的 Agent（Coding、插件创作台的「代码 Agent」、Schedule 的项目 Agent）和 Agent 这个概念的，不在此列。下面是请你批准的完整字面清单，只换名词，不动别的字。
- 词典（历史说明）：第 16 批前旧英文词典曾分散在各 `*en.ts` 与 `messages.ts`（现均已删除，统一改由各主人 `locales/<语言>.json` 承载）。以下两表保留 2026-10/11 审核时的历史原文对照。

A　指产品、导入来源或运行环境的（按 2.3 是 Runtime；已知是哪个产品时写产品名，`apps/workbench/src/browser/characters/import-client.ts:265` 已经写「本地 Claude Code」这样的名字，那一条不改）

| 位置 | 现在 | 建议 |
| --- | --- | --- |
| `apps/workbench/src/characters/import-ui.ts:3` | 把 Codex、Claude Code 等 Agent 已有的规则、Skills 和附件带进来 | 把 Codex、Claude Code 等已有的规则、Skills 和附件带进来 |
| `import-ui.ts:5` | 下拉框标签「Agent」，选项是 Codex、Claude Code、Cursor 等 | 标签改「Runtime」 |
| `import-ui.ts:7` | 列表的朗读标签「发现的本地 Agent」 | 「发现的本地 Runtime」 |
| `apps/workbench/src/browser/characters/import-client.ts:163` | 指定配置目录时，请先选择 Agent。 | 指定配置目录时，请先选择 Runtime。 |
| `import-client.ts:178` | 可以指定 Agent 配置目录后重试 | 可以指定 Runtime 配置目录后重试 |
| `apps/workbench/src/characters/ui.ts:44` | 从 Codex、Claude Code 等本机 Agent 导入已有的规则与 Skills | 从 Codex、Claude Code 等导入已有的规则与 Skills |
| `import-ui.ts:16` | 小节标题「本地 Agent」（来源未知时的缺省；与 `import-ui.ts:15` 的「Molis 内置引擎」并列，两节是一对环境） | 「本地 Runtime」 |
| `import-ui.ts:16` | 按钮「启动原生 Agent」 | 「启动本地 Runtime」 |
| `import-ui.ts:21` | 再选在 Coding（内置引擎）或本机原生 Agent 里执行 | 再选在 Coding（内置引擎）或本机 Runtime 里执行 |
| `apps/local-host/src/characters-host.ts:92` | 预览已过期，请重新扫描本地 Agent | 预览已过期，请重新扫描本地 Runtime |
| `apps/local-host/src/character-native-execution.ts:72` | 此角色没有本地 Agent 来源 | 此角色没有本地 Runtime 来源 |
| `character-native-execution.ts:87` | 未发现对应 Agent CLI，请安装后重新检查；不会替换为其他引擎 | 未发现对应 Runtime 的命令行，请安装后重新检查；不会替换为其他引擎 |
| `modules/characters/src/action-handlers.ts:121` | 本地 Agent 导入服务尚未接通 | 本地 Runtime 导入服务尚未接通 |
| `apps/local-host/src/character-import-discovery.ts:75,82`、`packages/contracts/src/modules/character-import.ts:42` | 不支持的 Agent 来源 | 不支持的 Runtime 来源 |
| `character-import-discovery.ts:83` | 手动目录必须指定对应 Agent | 手动目录必须指定对应 Runtime |
| `apps/local-host/src/character-import-plugins.ts:91` | 此 Agent 的插件启用索引尚未支持…… | 此 Runtime 的插件启用索引尚未支持…… |
| `horizontal/agent-host/src/character-import.ts:16,20` | 请使用本地 Agent（两条报错） | 请使用本地 Runtime |
| `plugins/native/coding/src/panels-messages.ts:466` | 技能名后的「· 需要原生 Agent」 | 「· 需要本地 Runtime」 |
| `apps/workbench/src/browser/characters/terminal.ts:40` | 正在连接原生 Agent… | 正在连接本地 Runtime… |
| `modules/characters/src/actions.ts:44,46,50,55,62` | 五个动作的标题与说明里的「用本机 Agent 运行」「查找可导入的 Agent」「本机 Agent 配置目录」「本机 Agent 设定」「启动本机 Agent 执行任务」（能力库和 Agent 看得到） | 同样只把「Agent」换成「Runtime」 |
| `modules/shelf/src/runtimes.ts:182,186` | 未发现 Agent；未发现终端 Agent。 | 未发现 Runtime；未发现终端 Runtime。 |
| `modules/shelf/src/runtimes.ts:195`、`modules/shelf/src/surface/browser/model.ts` | 还没有选定运行工具时的缺省名「Agent」 | 「Runtime」 |
| Shelf 词表（原 `messages.ts`，已迁入 `modules/shelf` `locales/*.json`）`shelf.preview.*`、`shelf.bar.*` 的键 | 没有 Agent 也可以先提取 PDF 里的字；未发现终端 Agent。（及其后接「文件已留在架子上。」的两处） | 同样把「Agent」换成「Runtime」 |
| `modules/shelf/src/surface/settings-ui.ts:209,213,224` | 本机文字提取不调用 Agent；不需要 Agent、授权或联网；未发现终端 Agent。暂存、预览、拖出和本机文字提取仍然可用。 | 同样把「Agent」换成「Runtime」 |
| Shelf 词表（原 `messages.ts`，已迁入 `modules/shelf` `locales/*.json`）`shelf.tui.*` 的键 | 未发现终端 Agent。（及其后接「文件已留在架子上。」的一处） | 未发现终端 Runtime。 |

B　说工作者本身的（做事、用自己的权限、请求授权和提问；按 2.3 写「外部 Agent」）

| 位置 | 现在 | 建议 |
| --- | --- | --- |
| `apps/local-host/src/character-native-execution.ts:9` | 原生 Agent 使用自己的登录、模型和权限，仍会读取本机实时规则、插件与 MCP。…… | 外部 Agent 使用自己的登录…… |
| `apps/workbench/src/characters/ui.ts:66` | 外部原生 Agent 使用自己的工具与权限 | 外部 Agent 使用自己的工具与权限 |
| `apps/workbench/src/browser/characters/terminal.ts:31` | 原生 Agent · 授权、提问和操作状态显示在终端中 | 外部 Agent · 授权、提问和操作状态显示在终端中 |
| `modules/shelf/src/runtimes.ts:176` | Workspace Sandbox：Agent 只能写任务工作区 | Workspace Sandbox：外部 Agent 只能写任务工作区 |

不在两张表里的几处：

- 已经一致、不改：`apps/workbench/src/settings-assistant.ts:8` 的「不影响 Coding、外部 Agent 或你自己在页面里操作」（说使用动作的工作者，是 B 组的写法）；`apps/workbench/src/settings-renderer.ts:73-74` 的「AI 与执行工具」「没有可探测的 Runtime」（A 组的写法）；「Molis 内置引擎」（`apps/workbench/src/characters/import-ui.ts:15`、`apps/workbench/src/characters/ui.ts:66`）是内置 Runtime 的叫法，不是把产品叫成 Agent。
- 提示词正文：`modules/shelf/src/surface/prompts.ts:58` 的「不要调用终端 Agent」是登记的提示词（`SHELF_INSTRUCTIONS`，`version: 1`）的一部分，不是界面文案；改它要升提示词版本，所以不随这一批改，另议。
- 旧英文词典里未使用的四个键已随第 16 批旧 `*en.ts` 删除一并清理，按 2.7 第 5 点不再带入现行 `locales/*.json`。

- 决定（2026-11-17）：先区分环境（Runtime）与工作者（Agent），同日第二轮面向「零 AI 基础用户」再收敛界面用词：文档与代码继续严格写 `Runtime` / `Agent`，**日常界面不再向普通用户裸写 `Runtime` 与 `Agent`**——指电脑上装的外部产品统称 **「外部 AI 工具 / 电脑上的 AI 工具」**（已知具体软件名直接写 `Claude Code`、`Codex` 等），指系统自身执行能力写 **「AI」** 或 **「助理」**（需与外部对比时写 **「内置 AI」**）。设置页标题「AI 与执行工具」与「角色」统称保持不变；Coding 与助理里的「左侧 Characters / 在 Characters 里」统一改为「设置 › 角色」。
- 关联：Characters 是设置的一节（2.3）。上面涉及它的文案随它并入宿主（CHR-1，2026-10-22）一起搬到了新位置，位置列已改成现行路径与行号。

**U7　插件显示名中英混用，连接说明里又写英文 id（2026-11-17 已批准）**

- 现状：见 3.3。连接设置的文案用英文 id 称呼插件：「Images」（`apps/local-host/src/connector-directory.ts`、`apps/workbench/src/settings-connector-guide.ts`），而插件切换器里它叫「图片」。`text-stats` 的两个标题大小写不同（该插件 2026-11-22 已退役删除）。`manifest.name` 也会进界面（3.1），当时只有 Characters 的名称与显示名不一致，它并入宿主（CHR-1，2026-10-22）后这条路径就没有不一致了。
- 决定（2026-11-17）：连接说明与设置引用里的插件名一律取界面显示名（「图片」「判断规则」「设置 › 服务连接」）；`Text Stats` 与 `Text stats` 统一为 `Text stats`（该插件 2026-11-22 已退役删除，此条不再有对象）。

### 4.1 面向零 AI 基础用户的界面白话准则、五条标尺与三语核心词表（2026-11-17 批准，2026-11-24 校准三语终版）

- **五条校准标尺**：① **温和友好**（用「你」，禁用公文冷词 `此…` / `该…` / `予以` / `尚未` / `暂无` / `如需` / `已被拒绝` / `未能完成操作`；报错与中断交代「已有内容都保留着」）；② **克制不聒噪**（删 `您可以在` / `正在为您` / `本页面用于` / `请先确认` / `确定要…吗`，不说教不叠括号）；③ **用词精准、守住边界**（只读说只读、结果未知说不确定是否完成、停用不说删除、停止不说撤销）；④ **立场中性可靠**；⑤ **克制信息暴露**（主界面绝不裸露原始错误码 `MODEL_HTTP_ERROR` / `SYNC_*`、JSON 字段名 `result_subject` / `subject.read`、路径与开发命令，技术细节只入「诊断编号」与「设置 › 诊断」）。
- **内部架构词不进日常界面**：`宿主`（改为 `Molis Work`、系统或直接写 `「设置 › …」`）、`Runtime payload`（改为 `安装文件`）、`超出宿主执行边界`（改为 `超出本次允许范围`）、`权威状态 / 投影`（直接说对象名、当前记录、列表或预览）、`幂等运行记录`（改为 `共用运行记录，不重复执行`）、`游标 / 世代 / 父子 Contract`（改为 `同步进度 / 版本 / 层级关联信息`）、`提供方 / 调用方 / 调用者`（改为 `当前已装的功能 / 当前功能 / 使用处`）、`已落盘 / 不会落盘 / 终端通道 / 对象挂载位`（改为 `已保存 / 不会保存 / 终端连接 / 关联内容区`）、指代项目关联文件夹的 `工作区 / 工作目录`（改为 `项目目录 / 输入目录 / 输出目录`）。
- **AI 与工程概念词在日常界面一律转译成直白人话**：`Runtime / 运行时` → `外部 AI 工具 / 电脑上的 AI 工具 / 默认 AI 工具`；`Agent / 内置 Agent` → `AI / 助理 / 内置 AI`；`子代理 / 原子任务` → `子任务`；`Prompt / Runtime Prompt` → 日常说明写 `AI 指令说明 / 做事要求`、生图写 `画面描述`、专用编辑页写 `指令说明（提示词）`；`上下文 / 放进上下文 / 超出上下文窗口 / 整理上下文` → `参考内容 / AI 已收到 / 超出当前 AI 一次能读完的长度 / 浓缩早期对话记录`；裸 `tokens` → 首次说明写 `AI 字数额度（按字数折算为 tokens）`；`快照` → `当时的内容备份 / 已保存的文件版本 / 重新读取`；业务处的 `回执` → `执行结果 / 操作记录`；创作台 `能力板 / 替身 / 门禁 G1–G6 / 规格板 / 规格校验 / 功能合同 / 沙箱试运行` → `项目可供插件使用的功能 / 试运行模拟 / 自动检查 / 组件库 / 功能清单 / 安全试运行`；中文句子里不夹杂英文业务词（`新建 Goal → 新建目标`、`这条 Item → 这条消息`、`开 Thread → 发起话题`）。
- **三语符号、大小写与核心术语**：中/日语引用按钮、菜单或对象名称统一用直角引号 `「…」`，英文用弯引号 `“…”` 与自然美式缩略（`isn’t` / `hasn’t` / `couldn’t`，美式拼写 `authorized` / `judgment` / `canceled`，全界面 Sentence case）；层级路径统一用 ` › `；日语正文用克制温和的 `です・ます` 敬体。常用核心三语对照如下（完整写作规范见 [`skills/molis-plugin-dev/text-and-appearance.md`](../../skills/molis-plugin-dev/text-and-appearance.md#怎么写界面文案)）：

| 概念 | 简体中文（`zh`） | 英文（`en`） | 日语（`ja`） |
| --- | --- | --- | --- |
| 项目 | 项目 | Project | プロジェクト |
| 助理里的持续事项 | 工作 | work | ワーク |
| 委托出的子项 | 子任务 | sub-task | サブタスク |
| 群聊内话题 | 话题 | thread | スレッド |
| 技能（Skill） | 技能 | Skill / Skills | スキル |
| 设置路径示例 | 设置 › 模型 / 设置 › 本机目录 | Settings › Models / Settings › Local folders | 設定 › モデル / 設定 › ローカルフォルダー |
| 常用动作与状态 | 取消 / 保存 / 重试 / 需要你确认 | Cancel / Save / Retry / Needs your review | キャンセル / 保存 / 再試行 / 確認が必要です |

**U8　助理里的工作、任务、子任务与输入框用词（H4，已批准）**

- 现状：助理说「工作」，Coding 与看板说「任务」，同一件被委托出去的事在助理里叫「子任务」、在 Coding 看板叫「子代理」；同一个「轮」在助理英文里是 round、在 Coding 英文里是 turn；排到下一轮的那一项有「下一轮再做」「这一轮结束后再做」「排队」三种写法；输入框的接收者有「发到」「发给」「目标」几种写法。「工作简报」「受托工作」「子工作」只在文档里。盘点见 `specs/post-anticorruption-roadmap/reference/batches/10.md`「H4 对外用词方案」。
- 决定（用户 2026-11-04，看第 10 批定样 `docs/design/archive/unified-input/` 时定）：方案一。工作＝助理里一项持续的事；任务＝交给执行者的具体一件；子任务＝再委托出去的一件；「受托工作」「子工作」不对外，界面写「受托于 X」和「子任务」；简报的产物名仍叫「工作简报」。三条小决定：送达方式叫补充、打断并改向、下一轮再做（键位说明里叫排队）；接收者那一行写「发给」，界面上「目标」只指 Goal；一轮的英文统一 turn。英文 work、task、sub-task。
- 落地：第 1 节的六行；界面文案替换在第 10 批做完——H4 用词替换 #1851（助理 round 改 turn、subtask 改 sub-task、Coding 看板「子代理」标签），它留给 #1846 之后的工作台英文四处 sub-task 随本批补上，并与本批统一输入（接收者行「发给」、送达方式三名用稳定键 `workbench.composer.next-boundary` 等）。接收者行英文保持 `Send to`（用户 2026-11-09 确认改回，本批把组件板英文词典与测试里的写法一并改回）。

## 5. 代码改名后续清单

按类别分。规模是 2026-10-08 在 main `bf99c8cb` 上数的，只用来估大小，落地前要重数：「源码」指已追踪的 `.ts`、`.mts`、`.mjs` 文件，不含任何 `tests/` 目录、`*.test.*`、`.impeccable/` 和 `vendor/`；「测试」指 `tests/` 目录和 `*.test.*`；名字按单词边界数（`@molis-ai/molis-work-plugin-work` 要避开 `-workflows`）。新名字是建议，落地时可调整；落地归路线表里的 W5-14（`specs/archive/repository-anti-corruption/roadmap-2026-10-07.md`）。

### R-A　只改标识符（不动持久化数据，不动合同 id；编译和现有测试可以校验）

| # | 旧标识符 | 建议新名 | 规模 | 说明 |
| --- | --- | --- | --- | --- |
| R-A1 | `GoalsBoardRecord`、`getBoard`、`requireBoard`、`initializeBoard`（含 `InitializeBoardInput`、`InitializeBoardOutput`、`initializeBoardCapability`）、`BoardSnapshot*`（含 `boardSnapshotSchema`、`snapshotBoardCapability`）、`MolisWorkCommands`（在 `library-commands.ts`）、`GOALS_BOARDS_SQL`（原 `GOAL_BOARDS_SCHEMA_SQL`，S8 搬到 `plugins/native/goals`） | 去掉 Board：目标资料库（Goals 根记录）写 `GoalsLibrary*`（如 `GoalsLibraryRecord`、`getGoalsLibrary`、`requireGoalsLibrary`、`initializeGoalsLibrary`）；`BoardSnapshot*` 去掉 Board 前缀，具体名落地时定（`GoalsQuerySnapshot` 已存在，避开）；`MolisWorkCommands` 改 `GoalsLibraryCommands` | 源码：`GoalsBoardRecord` 4 个文件、`getBoard` 10、`initializeBoard` 系 14（`validateManagedBoard`、`readManagedBoard` 已在 S8b 删改，2026-10-24）、`BoardSnapshot` 13；测试：`initializeBoard` 系 58。**2026-10-28 已做（W5-14 片 5）**：Goals 包内 `requireBoard` → `requireGoalsLibrary`，12 个源码文件、24 处（`GoalsCommandContext` 的方法，加 `goal-tree-decision.ts`、`goal-tree-submission.ts` 两个类里的同名私有方法）；没有测试引用它；`getBoard`、`GoalsBoardRecord` 在合同导出里、`boardExists` 在库层，错误码 `goals.board.not_found` 属 R-B3，都没动。 | 表名 `boards` 保留（2026-10-06 决定）。`initializeBoard` 在测试里是初始化项目的目标资料库的公用写法，改名要连测试一起 |
| R-A2 | 文件 `plugins/native/goals/src/module/board-commands.ts`、`plugins/native/goals/src/board-actions.ts`、`board-entry-capabilities.ts`、`board-snapshot-query.ts`；`tests/goals-board-actions.test.ts` | 去掉 `board-` 前缀 | 5 个文件。**2026-10-29 已做（W5-14 片 6）**：`board-entry-capabilities.ts` 已在 #523（`f74e29d86`）删除；其余四个用 `git mv` 改为 `module/library-commands.ts`、`library-actions.ts`、`snapshot-query.ts`、`tests/goals-library-actions.test.ts`，内容不变（测试只改临时目录前缀）。`actions.ts`、`tests/goals-actions.test.ts` 已有，直接去前缀会撞名，所以这两个和 `module/` 里的命令文件用 R-A1 的「目标资料库」叫法 `library-`；`snapshot-query.ts` 不撞名，直接去前缀。文件里的 `MolisWorkCommands`、`goalsBoardActions`、`readMolisWorkSnapshot` 等标识符属 R-A1，没动 | 引用这些路径的 README 和 `docs/` 同步 |
| R-A3 | 判断规则的 TypeScript 类型：`FunctionRecord`、`FunctionDraftPatch`、`FunctionSummary`、`FunctionDescribe`、`FunctionSample`、`FunctionCriteria`、`FunctionInvokeResult`、`FunctionsPrimitive`、`FunctionStatus`、`FunctionAuthoring*` | `JudgmentRule*` | 源码 9 个文件、测试 3 个。**2026-10-26 已做（W5-14 片 4，用户 Q1 批准合同导出名）**：上面各名改为 `JudgmentRuleRecord` 等，`FunctionAuthoring*` → `JudgmentRuleAuthoring*`；同文件里同族的 `FunctionActionMap`、`FunctionSceneMap`、`Functions{CredentialSource,Outcome,PreviewRecord,SettingsStatus}` → `JudgmentRule…`，`FUNCTION_AUTHORING_SUBJECTS`、`isFunctionDestinationId` → `JUDGMENT_RULE_AUTHORING_SUBJECTS`、`isJudgmentRuleDestinationId`。`SYSTEM_*_FUNCTION_KEY` 常量名和 `function_key` 字段是 R-B2，没动。`FunctionAuthoringBehavior` 现叫 `JudgmentRuleAuthoringBehavior`，改成 `…Option` 随 R-A5 | 只改类型名；`function_key`、表和动作 id 见 R-B2 |
| R-A4 | 包 `@molis-ai/molis-work-module-functions`、目录 `modules/functions`、`apps/workbench/src/functions/`、`apps/local-host/src/functions-*.ts` | `judgment-rules` | 原规模为 2026-10-08 的估计。**2026-11-01 已做（T-392）**：私有包与 37 个实现路径原子迁到 `judgment-rules`，活动 import、23 条 dist 导入及现行文档同片更新；公开 `contracts/modules/functions`、导出名、动作与权限保持 | Home 的 `functions` 库路径和快照 owner `modules/functions` 保持，见 R-B2 |
| R-A5 | `FunctionAuthoringBehavior`、`behavior-catalog.ts`、`liveHostFunctionAuthoringCatalog`、常量 `*_BEHAVIOR_ID`（如 `HOME_TALK_BEHAVIOR_ID`） | `…Option`、`recommendation-catalog.ts`、`*_OPTION_ID` | **2026-10-26 已做（W5-14 片 3）**：文件 `behavior-catalog.ts` → `recommendation-catalog.ts`，`liveHostFunctionAuthoringCatalog` → `liveHostJudgmentRuleAuthoringCatalog`（与 R-A3 的 `JudgmentRule*` 一致，宿主内部名）。**2026-10-29 已做（T-111）**：合同导出的 `JudgmentRuleAuthoringBehavior` → `JudgmentRuleAuthoringOption`，12 个 `*_BEHAVIOR_ID` → `*_OPTION_ID`（值不变），源码 7 个文件、测试 6 个。**2026-11-03 已做（BL-900）**：编辑器目录的字段 `behaviors`、`behavior_id`、`behavior_ids` → `options`、`option_id`、`option_ids`，函数 `filterSuggestedBehaviorIds`、`defaultInboxNextBehaviorIds`、`defaultFeedCaptureBehaviorIds` → `…OptionIds`；落库、进动作 schema 的 `suggested_behavior_ids` 属 R-B4，不改；`behavior_id` 字样（含 `suggested_behavior_ids`）源码 35 个文件、测试 29 个（2026-10-28 数，口径见本节开头） | 常量的值（`inbox.admit` 等）不变；编辑器目录是宿主与编辑器之间的形状，未持久化，可一起改 |
| R-A6 | `AgentMethodView`、`AgentMethodRegistration`、`METHOD_TOOLS`、`inspectMethodDeclarations`、`method_owner`、`codingMethods`/`pagesMethods`/`todoMethods` 及其所在文件（`plugins/native/coding/src/methods.ts`、`plugins/native/pages/src/methods.ts`、`plugins/native/todo/src/roles.ts`）。**2026-10-26 已做（W5-14 片 2）**：`codingSkills`/`pagesSkills`/`todoSkills`/`issuesSkills`（Issues 同型，表里原先没列），`coding|pages|issues/src/methods.ts` → `skills.ts`；`todo/src/roles.ts` 里还有 Todo 的角色与提示词，不是只放 Skill 的文件，所以文件不改名，只改常量。其余前五项 **2026-10-29 已做（T-111）**：`AgentMethodView`、`AgentMethodRegistration` → `AgentSkillView`、`AgentSkillRegistration`，`METHOD_TOOLS` → `SKILL_TOOLS`（值不变），`inspectMethodDeclarations` → `inspectSkillDeclarations`，agent-host 授权里的 `method_owner` → `skill_owner`（内存字段，不落库） | `AgentSkill*`、`SKILL_TOOLS`、`inspectSkillDeclarations`、`skill_owner`、`*Skills`、`skills.ts` | 前五项源码 7 个文件，`codingMethods`/`pagesMethods`/`todoMethods` 11 个文件 | 只含类型、函数和文件名。Manifest 的 `methods` 键、`assistant.methods.*`、字段 `method_id` 和助理物料种类值 `"method"` 都是合同或已存数据，见 R-B5 |
| R-A7 | （已作废，2026-10-23）目录 `plugins/native/work` 与包 `@molis-ai/molis-work-plugin-work` 随 Sessions 下线（SC-4）一起删除，改名不再需要 | — | — | 重做 Sessions 时按 BL-177 另起包名 |
| R-A8 | 旧英文词典里找不到字面使用处、又含旧术语的键 | 已随第 16 批旧 `*en.ts` 删除清理 | 原统计 11 条（旧工作台总词典、信息环、判断规则及 Feed 的旧英文文件均已删除） | 现行翻译门禁 `scripts/gates/translations.mjs` 统一核对各主人 `locales/*.json` 缺键与多余键 |
| R-A9 | （已作废，2026-10-25）UI 描述里的 `plugin_id` 不再由插件写，平台按 Manifest 填（3.3 表后第 2 条） | — | — | PG-098 |
| R-A11 | 注释与局部变量里把项目叫 board/Board 的，以及把 Agent role 叫 Characters 的 | 项目；Agent role | 无法按名计数，改 R-A1 时顺带 | 例：`modules/judgment-rules/src/store.ts` 的局部变量 `board`（`plugins/native/goals/src/document-collection.ts` 与 `goal-tree-materialization-order.ts` 里未用的 `_boardId` 已于 2026-10-26 删改，W5-14 片 1）；`plugins/native/goals/src/contract/goals.ts` 的注释；`apps/workbench/src/browser/characters/builtin.ts` 的注释把系统与插件的角色叫 Characters |

### R-B　持久化或合同里的标识符（改名等于改数据或合同）

（2026-10-26 历史决定记录：当时 R-B1～R-B8 决定保持原名记入 R-C，R-B9 源码已改。自 2026-11-26 起开发前阶段零存量、零迁移、全量 v1，修改合同或持久化标识直接原地改 v1 与全部消费者，不再做旧 Home 存量维护。）

| # | 标识符 | 建议 | 规模 | 为什么要先问 |
| --- | --- | --- | --- | --- |
| R-B1 | 字段 `capability_id`（动作与宿主能力的身份字段） | 保留原名，记「`capability_id` 就是动作的 id」 | 源码 202 个文件、1,169 处 | 写在工作流步骤、MCP 授权、判断规则、场景绑定、Character 的动作范围里；改名收益很小，数据和外部授权都要动 |
| R-B2 | 判断规则：动作 id `functions.list`、`functions.describe`、`functions.invoke`、`functions.published.<function_key>`；权限串 `functions:invoke`、`functions:manage`；`FUNCTIONS_PLUGIN_ID`（`io.molis.work.functions`）；字段 `function_key`；库表 `function_judgments` 等；Home 里的 `functions` 库名（`openBaselineHomeSqlite(home, "functions", …)`） | 改成 `judgments.*` / `judgment_rule`，或保留 | `functions.*` 动作 id 源码 9 个文件，权限串 10，`function_key` 28 | 动作 id 派生 MCP 工具名，改名会使已有客户端授权失效；权限串写在安装授权里；库名要走维护（2026-10-26 不做，见 R-C） |
| R-B3 | Board 系：事件类型与错误码 `board.created`、`board.active_goal_changed`、`board.not_found`、`board.exists`；能力 id `io.molis.work.local-host.board.initialize`、`io.molis.work.local-host.board.snapshot`；动作 id `goals.board.initialize` | 动作 `goals.library.initialize`，事件与错误码 `goals_library.*`（如 `goals_library.not_found`） | 事件与错误码 7 个源码文件 | 事件与动作 id 对外可见（2026-10-26 不做，见 R-C） |
| R-B4 | 推荐选项：结果类型 `molis.behavior-recommendation.v1`、字段 `suggested_behavior_ids`、判断规则草稿里的 `scene_map`（值是场景内的符号）、库列 `suggested_json` 里的内容 | `molis.recommendation.v1`、`suggested_option_ids` | 结果类型 6 个源码文件，`suggested_behavior_ids` 30，`scene_map` 9 | 已存的判断记录与草稿里有旧值；结果合同写入严格，读取不兜底，所以要先改存量（2026-10-26 不做，见 R-C） |
| R-B5 | Skill：Manifest 的 `methods` 键；动作 id `assistant.methods.*`（现有 `assistant.methods.read`）；助理里 Skill 的 id 字段 `method_id`（`assistant.methods.read` 的输入和输出字段，`apps/local-host/src/assistant/assistant-rule-actions.ts:61-65,86-87`；物料里的 `method.method_id`）；助理物料种类值 `"method"`（`packages/contracts/src/services/assistant.ts:199`），它存在轮次记录的 `materials` 里（`apps/local-host/src/assistant/assistant-store.ts:107`） | `skills` / `assistant.skills.*` / `skill_id` / `"skill"` | `assistant.methods` 2 个源码文件；`method_id` 在助理一侧 5 个源码文件（`apps/local-host/src/assistant/assistant-rule-actions.ts`、`apps/local-host/src/assistant/assistant-service.ts`、`apps/workbench/src/scripts/client/assistant-island.ts`、`apps/workbench/src/settings-agent-diagnostics.ts`、`packages/contracts/src/services/assistant.ts`） | Manifest 是插件 SDK 的公开合同（`packages/contracts/src/platform/plugin.ts`）；动作 id 派生 MCP 工具名；`method_id` 是动作的输入输出字段；物料种类值存在已存的轮次里，改名要走维护。Goals 的 `method_id` 指规划方法，不在此列（R-C）。**排序**：W4-02 让 Manifest 的 `methods` 对 Runtime 和已安装插件生效（2026-10-08 用户决定，`specs/archive/repository-anti-corruption/spec.md` §1「Runtime 与安装插件声明的 methods」），改键名与它碰同一个 Manifest 合同，应和 W4-02 一起问、或排在它之后，让合同只变一次（2026-10-26 不做，见 R-C） |
| R-B6 | Agent 动作工具名 `find-capabilities`、`read-capability`、`change-capability` | `find-actions`、`read-action`、`change-action`（`suggest-action`、`change-reversible` 已一致） | 源码 6 个文件 46 处，测试 10 个文件 | 助理提示词引用这些名字（`apps/local-host/src/assistant/assistant-agent.ts`），提示词可由用户改写（`user_revision`），改名要升提示词版本并核对用户改写的版本（2026-10-26 不做，见 R-C） |
| R-B7 | 工作流程衔接类型 `function`（模板转换） | `template` | `plugins/native/workflows/src` 的 `actions.ts`、`client.ts`、`model.ts` | 已保存的流程和实例里存着这个值（2026-10-26 不做，见 R-C） |
| R-B8 | 工作流程的 `plugin_id` `io.molis.work.native.workflows` | `io.molis.work.workflows` | 字面量在 `plugins/native/workflows/src/` 的 3 个源码文件（`client.ts:69,213`、`model.ts:8`、`prompts.ts:5`），常量 `WORKFLOWS_PLUGIN_ID` 另有 `actions.ts`、`manifest.ts`、`ui.ts` 引用 | `plugin_id` 是安装记录、事件订阅、发行物留存和提示词覆盖（`owner_id`）的键，改名要改这些存量（2026-10-26 不做，见 R-C） |
| R-B9 | 存量捕获成果的生产者：签名 `native:feed`、版本 `0.0.0`，`plugin_id` 是 `io.molis.work.native.feed`（10-25 之前）或 `io.molis.work.feed` | 改成 Feed Manifest 的身份：`io.molis.work.feed`、当前产品版本（当时为 `0.3.0`，N34 后复位为 `0.1.0`）、`official-feed-binding`。源码已改（RAC-510，批 C：生产者由平台按 Manifest 盖，`FEED_ARTIFACT_PRODUCER` 已删） | 源码已无旧值；存量是成果表 `producer_plugin_id`、`producer_binding_signature` 与版本表 `producer_plugin_version` 里 Feed 写过的行 | 读取不兜底：成果线只认插件号和签名都相同的生产者（PG-107），存量线 Feed 认不出，同一条消息再被捕获时记 `artifact_out_failed`。存量随干净重建处理（见 `docs/releases/CHECKLIST.md` §4） |

### R-C　不改名（记入术语表即可）

- SQL 表 `boards`：2026-10-06 的决定。
- Agent 的任务板、步骤板（`step_board`、`SdkBoard`、`prologue-taskboard`）：Prologue SDK 的概念，不指项目。
- 设计系统的「组件板」、Goals 的「看板」视图及其 CSS：不指项目。
- `agent.skills.*` 宿主能力 id、`skill_id`、`AgentSkill*` 类型：与本表的 Skill 一致，不用改。
- 类型名 `HostCapabilityDescriptor`、`CapabilityRegistry`：本表把 capability 定义为注册表条目，这两个名字与定义一致。
- 构建期 UI 描述和内置插件的 `contribution_id` 里的 `.native.` 段（3.3 第 4 条）：贡献 id 的命名空间，不是插件 id。
- R-B 里用户不确认改名的项，在这里补一行。
- R-B1 `capability_id`：保持原名——就是动作的 id；写在工作流步骤、MCP 授权、判断规则、场景绑定、Character 的动作范围里，改名收益小而数据和外部授权都要动。
- R-B2 `functions.*` 动作 id、权限串、`function_key`、`function_judgments` 等库表与 Home 的 `functions` 库名：保持原名。动作 id 派生 MCP 工具名，改名会使已有客户端授权失效；权限串写在安装授权里；库名要走维护。
- R-B3 Board 系的事件类型与错误码 `board.created`、`board.active_goal_changed`、`board.not_found`、`board.exists` 与动作 id `goals.board.initialize`：保持原名。事件与动作 id 对外可见。两个旧宿主能力 id 已随 typed 通道退役，不在此列。
- R-B4 推荐选项的 `molis.behavior-recommendation.v1`、`suggested_behavior_ids`、判断规则草稿里的 `scene_map`、库列 `suggested_json` 里的内容：保持原名。已存的判断记录与草稿里有旧值；结果合同写入严格，读取不兜底，所以要先改存量。
- R-B5 Skill 的 Manifest `methods` 键、`assistant.methods.*`、`method_id`、物料种类值 `"method"`：保持原名。Manifest 是插件 SDK 的公开合同；动作 id 派生 MCP 工具名；`method_id` 是动作的输入输出字段；物料种类值存在已存的轮次里，改名要走维护。
- R-B6 Agent 动作工具名 `find-capabilities`、`read-capability`、`change-capability`：保持原名。助理提示词引用这些名字，提示词可由用户改写（`user_revision`），改名要升提示词版本并核对用户改写的版本。
- R-B7 工作流程衔接类型 `function`：保持原名。已保存的流程和实例里存着这个值。
- R-B8 工作流程的 `plugin_id` `io.molis.work.native.workflows`：保持原名。`plugin_id` 是安装记录、事件订阅、发行物留存和提示词覆盖（`owner_id`）的键，改名要改这些存量。

## 6. 文档里还没统一的地方

本表只定名字，没有改其他文档。下面是仍用到或提到旧称的现行文档（按字面搜过，个别是在说明旧称已删），由文档对齐的后续切片处理。`skills/` 在全量回归期间不改（`AGENTS.md`），所以 Skill 里的改动排在回归之后。

| 旧称 | 现行文档里的位置 |
| --- | --- |
| 判断场景 | `docs/platform/PLUGIN-DEVELOPMENT.md`、`plugins/native/inbox/README.md`、`tooling/plugin-cli/README.md`、`.cursor/rules/plugin-dev-skill.mdc`、`skills/molis-plugin-dev/{SKILL,elements,examples,host}.md`、`specs/action-architecture/spec.md` |
| 判断函数 | `docs/SSOT-MATRIX.md`、`docs/platform/PROLOGUE-AI.md`、`modules/judgment-rules/README.md`、`skills/molis-plugin-dev/SKILL.md`、`specs/BACKLOG.md`、`specs/action-architecture/spec.md` |
| 共同目录、能力目录、能力板、能力库 | `docs/SSOT-MATRIX.md`、`docs/modules/actions.md`、`docs/modules/shelf.md`、`docs/platform/PLUGIN-DEVELOPMENT.md`、`docs/platform/PROLOGUE-AI.md`、`packages/plugin-sdk/README.md`、`apps/workbench/src/judgment-rules/README.md`、`plugins/native/{coding,feed,inbox}/README.md`、`skills/` 下 6 个文件 |
| 函数调用 | `docs/platform/PROLOGUE-AI.md`、`specs/action-architecture/spec.md` |
| Functions 插件 | `modules/judgment-rules/README.md`、`plugins/native/inbox/README.md`、`apps/workbench/src/judgment-rules/README.md` |
| 方法（指 Skill） | `docs/horizontal/agent-host.md`、`docs/platform/PLUGIN-DEVELOPMENT.md`、`plugins/native/coding/README.md`、`specs/coding-plugin/spec.md` |
| 行为（指推荐选项） | `docs/platform/PLUGIN-DEVELOPMENT.md`、`packages/plugin-sdk/README.md`、`plugins/official-integrations/catalog/README.md`、`skills/molis-plugin-dev/{elements,host,integrations}.md`、`specs/action-architecture/spec.md` |
| Board（指项目） | `docs/mcp.md`、`docs/mcp.en.md`、`plugins/native/goals/README.md` |

按日期的迁移记录和归档 spec（`specs/action-architecture/migration.md`、`specs/archive/`、`specs/molis-work-architecture-reorganization/`）保持当时的写法，不回改。

## 7. 防止旧术语回流

路线里只有一道窄的门禁：W1-04 的旧名计数（`pnpm health:check` 的 `oldNames`，口径在 `scripts/gates/source-counts.mjs` 开头和 `tooling/gates/README.md`）按文件数 TypeScript 源码里的 `goalboard` 和 `board_id` 两种写法，只许减少；它不数本文「旧称」一栏里的词和第 5 节的其余改名（`GOAL_BOARDS_SCHEMA_SQL` 等「Board 当项目」的名字，见 R-A1），不数 `docs/`、`skills/` 里的词，也不数连字符写法 `board-id`。完整的回流门禁仍缺（§4.15：「没有防止旧术语回流的门禁」）。建议在 W5-14 的改名完成后扩一道只许减少的计数门禁：数第 1 节「旧称」一栏在 `docs/`、`skills/` 和源码标识符里的出现次数，做法同 `pnpm health:check` 对兼容标记的计数（对照合并基点，PR 里改基线放不过）。在这之前，靠第 0 节的规则和评审。

### 第 33 批：Coding 与材料恢复闭环的词

- **估点（Story Point）**：Coding 对任务相对工作量、复杂度与不确定性的估计；现行取值为正整数斐波那契（1、2、3、5、8、13、21、34、55、89、144……，无硬封顶），不是小时、token 或费用。未估点写「未估点」，不当作 0 或 1。
- **已估算部分**：Board 里只有部分叶子有估点时，只对已有估点的部分算出的进度；不能说成整个范围的进度，也不能显示 100%。
- **结果未知（unknown outcome）**：命令或外部写入已经发出，但没有拿到可核对的退出结果；所在步骤标「结果未知，待核对」，先核对，不自动重跑，也不计入完成数或加权进度。
- **跳过（skip）**：本人决定不做这一步，但这一步仍在需求范围内；它保留在分母里，不冒充完成，也不等于「移出范围」。
- **移出范围（scope_removed）**：本人明确把一步移出本轮需求范围；它退出完成数与加权进度的分子和分母，历史仍保留。失败尾步的「移出范围」走同一条语义。
- **恢复闭环**：一轮开始时的准备清单、子任务尝试与额度、本轮收尾报告、本轮材料清单、失败/未知结果与重启接续共用的一组状态环、恢复块与入口；实现沉在 `packages/plugin-sdk/ui`，样式与组件板标本由 `packages/design-system` 提供。
- **密钥扣留（secret hold）**：疑似含密钥的文件在本人按单份材料的 `(kind, path, sha256)` 显式选择处理方式前，正文不交给文字模型、采用时也不导入 Pages 或成果库；三选一为只发变量名去值（`strip`）、原样发送（`raw`）、不发（`exclude`），`raw` 绑定内容摘要，文件改动后旧许可失效。
