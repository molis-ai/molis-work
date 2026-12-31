# 定时任务按任务授权读取业务数据：第 18 批实施方案与开工前检查

状态：历史方案记录（2026-11-07 完成；**注意**：第 18 批引入的 Task Grants / `agent.task_grants.*` 与 `config/mcp-tools.json` 逐项授权均已在第 113 批 `P3a` 删除并统一收口至 `UnifiedPermissionService`，现行口径见 [S-08](../../docs/system/security-invariants/S-08.md)）。下面保留原方案与决定的历史文本。

- **类型**：横向能力（按任务的动作授权）为主；产品线（Schedule 插件）；底层与架构（授权与安全边界）。按[需求开发流程](../post-anticorruption-roadmap/reference/development-workflow.md)第 1.1 节属**大需求**：跨 C1、宿主和 E 三处，带一处合同改动和安全边界变化。
- **决策标记**：要决策：勾选界面定样（第 5 节）。可信写入放在平台确认面、由 D 落，统筹 2026-11-04 已定（第 8 节）。
- **用到的横向能力**：统一动作目录与能力网关、动作授权（`config/mcp-tools.json` 的逐客户端授权）、插件 Agent 服务、平台调度。**会改动的**：动作授权多一种主体；插件 Agent 服务能带这种主体启动只读业务角色。
- **相邻的线**：19 批简报和场景 Skill 用这条通路取数（A 轨）；「授权与放行」一页（D 轨）要列出并能撤回这种授权；02② 的合同一片（N26、N27、N29）先落。
- **负责人**：方案与 Schedule 一侧 E 轨；合同 C1；宿主改动随 E 的使用片一起落（轨道规则 4）；平台确认面 D 轨。


> [!IMPORTANT]
> **2026-11-22 架构校准（[决定 66](../post-anticorruption-roadmap/reference/decisions.md#decision-66)：[特殊逻辑平民化](../archive/plugin-specials-demotion/spec.md) + [统一工作分区](../unified-partition-plugins/spec.md)）**：按[决定 66](../post-anticorruption-roadmap/reference/decisions.md#decision-66)（`108`～`109`）：Schedule、Todo、Inbox、Goals 均为统一分区插件，各自读写当前分区库；跨分区只读汇总只经 `overview_projection` 索引（仅本机本人可读，Agent/MCP/插件调用被拒，`S-partition-isolation`）。

## 1. 用户的决定

2026-11-04，经统筹转达：

1. **按任务勾选**：建定时任务时，由用户勾选它能读哪几类（例如待办、Inbox、日程，装着 Goals 时还有目标）。这份授权只给这一个任务，可以随时撤回，不跟助理共用。
2. **「日程」的口径**：Jelly 日历加 Schedule 的提醒；待办的日期算在待办查询里。

## 2. 产品检查

**从结果倒推。** 用户在 Schedule 里新建或打开一个定时任务，写「每天 8 点，列出跟进日已到的在等事项，以及今天的日程和卡住的目标」，在「能读的数据」里勾上待办、日程、目标，确认一次。第二天 8 点任务自动跑，用户在这条任务的对话里看到结果。中途撤回某一类，下一次运行就读不到那一类，结果里如实说「没有授权读日程」。

**每一步站不站得住**（产品治理第 3 节）：

| 步骤 | 保护或解决什么 | 缺哪个事实或决定 | 之前给过没有 | 怎样少打断 |
| --- | --- | --- | --- | --- |
| 勾选能读的数据 | 无人值守的 Agent 只能读到用户同意的那几类；用户决定的范围 | 这个任务要读哪几类 | 没有：授权按任务，不借助理的 | 只在建任务或改范围时出现一次；不勾就是原来的「读项目文件」任务，不多一步 |
| 确认 | 写入授权的必须是本人（安全不变量 S-17） | 本人的确认 | 没有 | 勾选与确认在同一个平台面里一次完成，不先在插件里勾、再到平台确认一遍 |
| 插件改了读取能力后再确认 | 不在用户不知道时扩大可读范围（「发现不扩权」，§5.4） | 新的能力要不要读 | 只确认过旧的 | 只在任务卡片上标「有一类需要重新确认」，下次打开时处理，不弹窗 |

**已有的授权接着用。** 任务停用后再启用、Schedule 停用后再启用、版本升级而读取能力没变，授权都还在，不重新问。

**AI 的部分。** 角色提示词不写动作 id 和版本，Agent 经目录查找（Prologue 手册的工具位置）。读不到就如实说读不到；模型漏查、误读不按症状补丁，结果的依据在回复里列出所读的来源。

**归谁。** 「按任务的授权主体」是平台能力：以后工作流程、场景 Skill、别的插件的后台任务都会要（第 4 节第 2 项）。Schedule 只是第一个用的。

**别漏掉的路径。** 没有可读的来源（项目里没装这些插件）；勾选后插件被停用；撤回一类；归档任务；卸载 Schedule；删项目；第一次和第二次进入任务表单；中英文两种界面。

## 3. 设计

### 3.1 授权主体怎么标识

新的主体是一个**任务主体**，客户端 id 写成

```
agent:task:<project_id>:<plugin_install_id>:<subject_key>
```

- `project_id`、`plugin_install_id` 由宿主从当次调用上下文取（S-17），插件给不了；`subject_key` 由插件给（Schedule 用自己的 `task_id`），宿主只接受合同里 `TASK_GRANT_SUBJECT_KEY_PATTERN`（`packages/contracts/src/services/agent-task-grants.ts`）写的形状，不含 `:`，所以组成的 id 不会与别的主体混淆。
- 前缀 `agent:` 让它沿用 Agent 受众（`apps/local-host/src/mcp-action-grants.ts:17` 的 `actionClientAudience`），所以只能用 `audiences` 里含 `agent` 的动作。
- 同一个插件的不同任务、不同项目里同名的任务、别的插件用同样的 key，得到的都是不同的主体，互不相借。
- 一个插件只能为**自己的安装**发起和使用任务主体：插件给的只有 `subject_key`，前面三段宿主填。

### 3.2 记在哪、谁写、谁读

**记在哪。** 沿用逐客户端动作授权的那份记录（`config/mcp-tools.json`，`apps/local-host/src/mcp-settings-store.ts`）：一条授权就是一个 `McpActionGrant`（客户端、项目、动作、版本、提供方、接受的权限、启用），带 `generation`。不新建表、不改记录形状，所以没有库结构变化，也不需要升级步骤。选它的理由：逐次核对、撤权后排队调用被拒、权限变了就不认这些规矩（S-08）都已经在这份记录上，换一处存就要再写一遍。

**按什么粒度记。** 用户勾的是「类」，记下的是**这一刻**目录里这一类的每个只读动作各一条：

- 「类」是提供方在 Manifest 里声明的**读取分组**（用户 2026-11-05 定，第 9 节 O1）：一组有自己的 id、显示名、一句「包含什么」，列出本插件自己的几个动作；宿主装配时核对组里每个动作都是本插件的、`audiences` 含 `agent`、只读（判据见第 9 节 G3），不符就拒绝这份 Manifest。可勾的类就是目录里本项目可见的这些分组；名单从目录来，宿主里不写插件名（硬约束：不另写名单）。没声明分组的插件，它全部符合条件的动作合成一类（插件同等待遇：第三方不声明也能用）；声明了分组的插件，不在任何组里的动作不给任务主体。**系统提供方默认不进任务类别**（第 18 批统筹 2026-11-06 定）：类别来自插件（有 Manifest 的安装），或来自在自己登记时声明 `task_readable: true` 的提供方（`ActionProvider.task_readable`，整个提供方算一类）。没有这一声明的系统提供方（`system.*`，如搜索、放置、记忆）与 MCP 来源没有 Manifest、可能跨插件读，会绕开按插件分组的授权，所以 `list` 不列它们，`set` 点名它们整次 `actions.input_invalid`，主体即使有它们的记录一轮里也找不到。宿主不写提供方名单，`task-grant-categories.ts` 的 `readableByTask` 只认 `kind` 为 `plugin` 或这一声明（S-task-grant-subjects ⑥）；本批只有项目资料（`system.knowledge`，只读本项目的资料、不跨插件）声明，所以它照第 8 节第 2 条作为一类出现、默认不勾。本批的口径：待办 = Todo 的「待办」组，Inbox = Inbox 的「来信」组，日程 = Jelly 的「日历」组加 Schedule 的「提醒」组，目标 = Goals 的「目标」组；Jelly 的笔记、Schedule 的定时操作各自另成一组，默认不勾。
- 界面上每一类写明包含什么（就是分组声明里那一句，例如 Jelly「日历」写「日历事项与进展」），用户知道勾了什么。分组的显示名与说明照 Manifest 的其余文字一样走翻译（英文随插件包）。
- 只读动作才收：宿主建授权时拒绝 `operation` 不是 `query` 的动作。
- 以后提供方新增或改了只读动作、或往已勾的组里加了动作，已勾的类**不自动扩大**：新动作没有记录，读不到；版本或权限变了的动作，原记录不再匹配（`matches` 的现有规则），读不到。宿主在读授权时报出「这一类有未确认的读取能力」，任务卡片上标出来。

**谁写。** 只有本人，经平台自己的确认面：

- 平台动作 `agent.task_grants.set@1`：受众只有 `user`，输入是任务主体（插件安装与 key）和勾选的类；宿主在执行时重新读目录，整体替换这个主体的记录：主体原来就有记录的类原样保留（新增的能力仍未确认，提供方暂时不在时记录等它回来），只有新勾的类、和本人带 `confirm: true` 重新允许的类按此刻目录展开成动作记录，展开为空的整次拒绝（规则 R1～R5 见 `specs/proactive-assistant/task-grants-platform-area.md` §3.6（#1860），2026-11-05 统筹，#1860 评审）。插件、Agent、MCP 客户端、工作流都调不到（S-17 的同一条规矩）。
- 平台动作 `agent.task_grants.clear@1`：受众 `user` 和 `plugin`；插件只能清**自己安装下**的主体。只减不增，所以给插件是安全的（Schedule 归档任务时调）。
- 平台动作 `agent.task_grants.list@1`：受众 `user` 和 `plugin`，插件只能列自己安装下的主体；一次返回这个安装在本项目的全部主体与各类状态（`granted` 已授权、`needs_confirmation` 需重新确认、`unavailable` 暂时读不到、`removed` 已不再提供）；给本人的可勾类别只列 `set` 此刻能当新类接受的（R5）：此刻没有可调用动作的类（提供方停用、展开为空）不列，已持有它的主体在自己的状态里看到 `unavailable`；任务列表打开时调一次，不按任务逐个请求（开工前检查第 9 项）。
- 「对外接入」一页（`apps/local-host/src/mcp-action-access.ts:54`）目前把授权里出现过的客户端 id 都列成可编辑的客户端：任务主体要从那份列表里排除，改在「授权与放行」一页按任务列出，可撤回（D 轨）。

**谁读。** 只有宿主：插件 Agent 服务启动这一轮时把主体交给动作客户端；每次 Agent 调动作时由 `authorizeMcpActions` 重新读。

### 3.3 运行时怎么用

1. Schedule 到点调 `services.agents.run({ role_id: "brief", title, task, grant_subject: task_id })`。
2. 插件 Agent 服务（`apps/local-host/src/plugin-agent-service.ts`）：
   - 只有 `workspace: "business"`、`execution: "read-only"` 的角色才接受 `grant_subject`；别的角色带了就拒（`actions.input_invalid`）。
   - 带了 `grant_subject` 的，启动请求设 `action_gateway: true`，动作客户端的身份换成任务主体（`preparePlugin(caller, subject)`，`apps/local-host/src/agent-host-composition.ts:263` 的 `actor_id` 从固定的 `agent:${runtimeId}` 改为由这里传入；审计作者照旧 `agent:<runtime>:<会话>`）。
   - **没带的业务角色不给网关**：插件启动的 Agent 不能借内置 Agent（`agent:prologue`）那份共用授权。这是今天的行为，写成不变量钉住。
3. 网关（`horizontal/agent-host/src/run-start.ts` 的 `frozenGateway`）：角色只读，`operate` 为 false，写类工具一律回「只能读」（`adapters/prologue-action-gateway.ts:243`、`250`、`368`），这一层不用改。
4. 目录：`find-capabilities` 只列这个主体被授权的动作（`resolveMcpActionContext` 按 `client_id` 过滤）。任务主体**没有默认放开的动作**：`openByDefault` 对任务主体一律 false，连项目资料也要勾（最少权限；项目资料作为一类出现、默认不勾，统筹 2026-11-04 定）。项目资料能成为一类，是因为它的提供方在登记时声明了 `task_readable`（§3.2）；别的系统提供方不声明，不是类别。

### 3.4 撤权、停用、删任务之后

| 发生了什么 | 结果 | 由谁做 |
| --- | --- | --- |
| 本人撤回一类或全部 | 下一次动作调用起就被拒（`mcp.action_revoked`）；已在排队的调用也被拒 | 平台确认面或「授权与放行」调 `set`／`clear`；每次调用重新读记录（3.5） |
| 任务停用 | 不再到点运行，授权留着；再启用照旧能读 | Schedule 现有逻辑 |
| 任务归档 | 授权清除 | Schedule 归档时调 `clear`；宿主另在读取时核对：插件的 `list` 结果里找不到对应任务的主体，由 Schedule 在对账作业里清（防止漏清） |
| Schedule 停用 | 插件 Agent 服务拒绝启动（安装不是运行中、`agent:run` 不在授权里，`plugin-agent-service.ts:35` 的 `check`）；授权留着，再启用照旧能读 | 现有 |
| Schedule 从项目移除 | 等同停用：授权留着；安装编号不变，加回来后照旧能读。要收回授权，在「能读的数据」或「授权与放行」里撤回 | 现有（移除不清授权，只有卸载清） |
| Schedule 卸载 | 这个安装下全部任务主体的授权清除 | 宿主卸载插件的动作（`plugins.installed.uninstall@1`，`apps/local-host/src/plugin-install-actions.ts:123`）按 `agent:task:<project>:<install>:` 前缀清 |
| 删项目 | 这个项目的任务主体授权清除 | `ProjectDeletionService`（`apps/local-host/src/project-deletion-service.ts`）按 `agent:task:<project>:` 前缀清 |
| 提供方停用或卸载 | 那一类的动作不在目录里，调用被拒；记录留着，提供方回来、形状没变就恢复 | 现有目录与授权规矩 |
| 动作版本或权限变了 | 旧记录不匹配，读不到；任务卡片标「需要重新确认」 | 现有 `matches` 规矩 + `list` 报状态 |

### 3.5 无人值守只能读，每次调用都重新核对

- **只能读**有三层，任一层都够：角色 `execution: "read-only"`（网关不给写）；`agent.task_grants.set` 只收 `query` 动作；到点的一轮一旦需要人确认就被取消（`plugin-agent-service.ts:110`）。
- **每次调用都重新核对**：任务主体的动作客户端走现有的 `authorizeMcpActions`（`apps/local-host/src/mcp-action-client.ts`），每次 `discover`／`invoke` 都重新读授权记录和目录、按调用开始时钉住的记录比世代（`pinMcpActionGrants`），执行前的最后一次同步检查（`assert_authority_current`）再读一次。插件安装与 `agent:run` 授权由插件 Agent 服务的 `check` 每 100 毫秒及每次调用前核对。

### 3.6 Schedule 一侧

- **新角色** `brief`：`workspace: "business"`、`execution: "read-only"`、`host_tools: []`（业务角色可用的宿主工具都不需要），提示词 `schedule-brief`：说明手边是经目录查到的只读能力、读不到就说读不到（历史方案曾沿用回复首行 `IMPORTANT` 文本标记，**已由 D-90 取代**：重要性改走结构化字段，不再靠首行关键词解析）。原 `reader` 角色不变。
- **任务种类不存表**：有任务主体授权的任务用 `brief`，没有的用 `reader`。到点时 Schedule 用一次 `agent.task_grants.list`（或按单个主体读）决定。所以 Schedule 的表、动作输入输出都不变，不碰 05 批的升级链（「首次改库结构前 U1 必须就位」）。
- **就绪检查按种类**：`tasks.readiness` 的输出不变（`model`、`workspace`）；页面按任务种类解读：读数据的任务不要求工作区，要求至少一类已授权；读文件的任务照旧要工作区。
- **归档清授权**：`tasks.archive` 成功后调 `agent.task_grants.clear`；对账作业（现有 `SCHEDULE_RECONCILE_JOB`）顺手清掉已归档或不存在任务的主体：没清成的 `clear` 留着重试；每次启动后扫一遍，用的是 Schedule 本来就要读的第一份 `list`（到点的一轮读它来选角色），对账作业自己不调，所以项目只是启动、没有任务到点时不产生任务授权调用（#1879 Full suite 的 `cli-goals-actions` 用例，2026-11-06）。
- **界面**（用户 2026-11-04 定样，见 3.7 末）：任务详情里「能读的数据」一段，放平台区域（3.7）；任务列表的每行标出种类（读文件／读数据）和「需要重新确认」。新建任务改在详情里直接写，不再弹对话框；能读的数据在任务建好后选。

### 3.7 勾选与确认放在哪（要定样，并发预警）

插件页面的代码不能代表本人写授权：插件页面调的是插件自己的路由和动作，受众是 `plugin`，不是 `user`；如果插件页面能直接写，插件就能悄悄给自己的任务加权限。所以**勾选并写入**要在平台自己的确认面上完成。方案：

| 方案 | 做法 | 取舍 |
| --- | --- | --- |
| **A（推荐）** | Schedule 表单上的「选择能读的数据」按钮请平台打开确认面；勾选框就在平台确认面里，本人勾完点确认，平台写入；回到表单显示结果 | 一次操作完成，可信；确认面由 D 轨做，Schedule（E）只做入口和状态显示。别的插件以后要按任务授权，用同一个确认面 |
| B | 勾选框在 Schedule 表单里，保存时平台确认面列出所勾的类，本人再确认一次 | 勾选和插件表单在一起，但本人要看两遍；插件预填的勾选可能和本人想的不同，确认面要逐类再显示，实际是两套勾选 |
| C | 只在「授权与放行」一页里按任务管理 | 最省开发，但建任务时找不到入口，用户要换页面，违背「建任务时勾选」 |

平台确认面怎样被插件打开（登记的 DOM 事件，还是插件调一个返回「需要本人确认」的平台动作，由工作台接住），在定样时和 D 轨一起定；无论哪种，写入都只走 `agent.task_grants.set` 的 `user` 受众。

**定样结果（用户 2026-11-04）**：不弹窗，选 **F 开关即生效**（[原型](../../docs/design/archive/schedule-task-grants/README.md)）。「平台确认面」落成**插件页面里的一块平台区域**：

- Schedule 只决定它放在任务详情的哪里，给出任务主体的 key；区域里的内容（类别、开关、说明、撤销）由平台画、平台写，插件读不到也改不了。
- 一类一个开关，拨一下就是一次 `agent.task_grants.set`（`user` 受众），平台只认真实的点按（`isTrusted`）；下面一行写刚才的变化，可撤销；有新的读取能力时那一行给「允许」。
- 这是新的平台能力：区域怎样挂进插件页面（DOM 事件或声明的挂点）、怎样防止插件在上面盖一层假的、点按怎样核实，P3 由 D 轨定，作为一条新的安全不变量过评审，测试先在没有保护的代码上红过。
- 「授权与放行」一页照旧按任务列出、可撤回（D 轨）。

P3 的挂法与防遮盖（插件只给位置与 key、工作台画在插件框外、只认真实点按的几条检查、新的安全不变量、合同改动与待用户定的三点）见[插件页面里的平台区域](task-grants-platform-area.md)。

## 4. 安全不变量的变化

按 [SECURITY-INVARIANTS](../../docs/system/SECURITY-INVARIANTS.md)第 3 节加一行、改两行。测试都要先在没有保护的代码上红过。

**新增 S-108（暂编，落地时按表顺延）：按任务的授权主体。** 拒绝什么：

1. 别的任务（同一安装、同一项目的另一个 key）拿不到这份授权：用 A 的授权以 B 的主体调，目录里看不到、调用被拒（`actions.missing` 或 `mcp.action_revoked`）。
2. 助理（`agent:prologue`）和外部 MCP 客户端都拿不到：给任务主体授权后，内置 Agent 与 MCP 客户端的目录里没有多出这些动作。
3. 别的插件、别的项目拿不到：同一个 key 由另一个安装或在另一个项目里使用，得到的是另一个主体，没有授权。
4. 撤回后立即读不到：撤回后下一次 `invoke` 被拒；撤回时已在排队的调用在最后一次检查被拒；被拒的调用不写业务记录。
5. 只有本人能写：`agent.task_grants.set` 以 `plugin`、`agent`、`mcp`、`workflow` 受众调，都按没有这个能力拒（`actions.missing`），不留记录；插件调 `clear`／`list` 只作用于自己的安装，给别的安装的主体被拒。
6. 只收只读：`set` 里含 `operation` 不是 `query` 的动作，整次被拒。
7. 不默认放开：任务主体在没有记录时目录为空，项目资料也不例外。
8. 插件启动的 Agent 不借共用授权：不带 `grant_subject` 的业务角色没有网关；带了 `grant_subject` 的非只读或非业务角色被拒。
9. 外部 MCP 客户端的身份不能以 `agent:` 开头（若现有规则已经保证，写出是哪条并加用例钉住；若没有，就是补洞）。
10. 卸载 Schedule、删项目后，对应前缀下的授权记录不在。

测试文件暂定 `tests/security-invariants-task-grants.test.ts`，进 `test:security`（不依赖浏览器，Linux 上能稳定跑）。

**修改 S-08**：授权的客户端多一种「任务主体」，写明它的标识由宿主组成、规矩与 MCP 客户端相同（逐次核对、撤销后排队调用被拒、权限变了不认），并加上「任务主体没有默认放开的动作」。

**修改 S-17**：插件 Agent 一轮的动作身份只从宿主来：任务主体的项目与安装取自调用上下文，插件只给 key；Agent 的工具输入里带主体被拒。

## 5. 拆片与落地顺序

按[轨道规则](../post-anticorruption-roadmap/reference/tracks.md#section-5)：合同先行（规则 1），宿主改动和使用它的那片一起落（规则 4），借文件由主人落（规则 7）。

| 片 | 内容 | 谁落 | 前置 | 验收 |
| --- | --- | --- | --- | --- |
| P0 合同 | `PluginAgentRunInput` 加可选的 `grant_subject`（`packages/contracts/src/platform/plugin-agents.ts`）；Manifest 加读取分组声明（第 9 节 O1；C1 定放在 Manifest 的哪一段，按轨道规则 1 先拆段再加）；`agent.task_grants.set`／`clear`／`list` 三个平台动作的输入输出类型（放在 `packages/contracts/src/platform/` 现有的动作授权合同旁，C1 定具体文件）；`pnpm api:update`、`pnpm actions:update` | C1，单独的合同 PR | 02② 的合同一片已合入（它会重排动作版本与 `agent.*` 的 id、重生成快照） | 快照 diff 只含这几项 |
| P1 定样（已定：F 开关即生效） | 平台确认面（方案 A 的勾选与确认）、Schedule 表单的「能读的数据」一行与列表标记；正常、没有可读来源、需要重新确认、撤回后、失败五种状态；浅深色、1440／1024／390、中英文 | D（确认面）与 E（Schedule 入口），一起出 2～3 个方案给用户 | 本方案审过；可与 P0 并行 | 用户拍板，写进 [§5.4.1](spec.md) 的决策记录 |
| P2 宿主＋Schedule | 宿主：任务主体与三个平台动作、`openByDefault` 排除、`plugin-agent-service.ts` 带主体启动、卸载与删项目清理、「对外接入」排除任务主体；S-108 与 S-08、S-17 的改动及测试。各插件补读取分组（Todo、Inbox、Jelly、Schedule、Goals 的 Manifest，各一处）。Schedule：`brief` 角色与提示词、按授权决定角色、按种类的就绪显示、归档与对账清授权、表单入口与列表标记 | E（宿主文件按规则 4 随这片落；`mcp-action-grants.ts`、`plugin-agent-service.ts`、`agent-host-composition.ts` 不在任何轨道的独占表里，也不在规则 4 的热文件名单里） | P0 合入；P1 定样 | PWA-148～152 |
| P3 确认面 | 插件页面里的平台区域（定样 F：挂点、防遮盖、只认真实点按，连同新的安全不变量）与「授权与放行」一页按任务列出、可撤回 | D | P0 合入；P1 定样；与 P2 同时落或先落 | PWA-148、PWA-151 |
| P4 实走 | 临时 Home 里用真实插件数据跑一次每日简报任务：勾选、到点、撤回一类、归档 | E | P2、P3 合入 | PWA-153 [人工] |

P2 与 P3 改不同的文件，可以并行；两者都依赖 P0。按「一项交付完整做完才开 PR」，P2 是一个 PR，P3 是一个 PR。

**和 02② 的关系**（核账里已列）：P0 在 02② 的合同一片之后；P2 只在 `plugins/native/schedule/src/manifest.ts` 一行（N26 改 `schema_version`）与之同文件，测试与提示词不写死动作版本（N27）、不用带 `.vN` 的 `agent.*` id（N29）。

## 6. 开工前检查

逐项回答[需求开发流程](../post-anticorruption-roadmap/reference/development-workflow.md)第 4 节。

| # | 项 | 回答 |
| --- | --- | --- |
| 1 | 事实主人 | 新事实只有一项：「某个任务主体能读哪些动作」，主人是宿主的动作授权（与 MCP 逐客户端授权同一份记录，同一个主人）。任务本身归 Schedule；Schedule 不保存授权，只读平台的 `list`。被读的待办、Inbox、日程、目标仍归各自插件，经它们公开的只读动作读，不出现第二个主人 |
| 2 | 插件同等待遇 | 任务主体是平台能力，任何插件都能用同一套：`services.agents.run` 的 `grant_subject` 与三个平台动作；宿主里不写 Schedule 的名字，类的名单来自目录。不新增构建期接线 |
| 3 | 能力注册 | 三个平台动作在宿主登记一次，进动作合同快照；Agent 读数据仍用各插件已登记的动作。可信身份（项目、安装）取自调用上下文，插件只给 key。三个动作都不等模型或外部服务，不需要 `scheduling: "concurrent"`；到点运行的 Agent 由已有的 Schedule 唤醒动作承载 |
| 4 | 合同 | 改：`PluginAgentRunInput` 加一个可选字段；新增三个平台动作的类型；Manifest 加读取分组声明（2026-11-05 用户定）。M1 之前，不留兼容期，一个 PR 改完消费者（只有 Schedule 用）。先单独开合同 PR（P0），排在 02② 合同一片之后。授权记录的形状不变 |
| 5 | 放在哪个包 | 宿主：扩展已有的动作授权与插件 Agent 服务（`apps/local-host`），不是新的平台服务，所以不另开 `horizontal/` 包；依赖方向不变（宿主依赖合同，Schedule 只依赖合同与 SDK）。Schedule 的改动都在自己的包里 |
| 6 | 表与存储 | 不新建表。授权记在已有的 `config/mcp-tools.json`，记录形状不变。Schedule 的表不变（任务种类由有无授权决定，不存列） |
| 7 | 兼容与迁移 | 不加。旧任务没有授权，照旧是读文件的任务，这是新功能的自然默认，不是兼容逻辑 |
| 8 | 安全边界 | 碰：动作授权与动作网关（S-08）、可信身份（S-17）。新增 S-108，改 S-08、S-17，拒绝测试见第 4 节 |
| 9 | 调用次数 | 建或改任务：打开确认面读一次目录，确认写一次。任务列表：一次 `list`，不按任务逐个请求。到点一轮：启动时一次准备；Agent 每次查找或调用各做一次授权核对与目录读取，与助理今天的成本相同；不新增轮询 |
| 10 | 升级与数据 | 升级后已有任务、对话与授权都在；授权记录钉的是动作版本与权限，提供方升级改了形状的那几项会显示「需要重新确认」，不会静默扩大或悄悄失效而不说 |
| 11 | 成果与过程项 | 不涉及：结果仍是任务对话里的回合，不进成果库，也不交给别的插件 |
| 12 | 页面与外壳 | Schedule 只在自己的面板里加一行和一个标记；确认面是平台的，挂在工作台上（D 轨）。若插件经 DOM 事件请工作台打开确认面，事件在 `packages/contracts/src/platform/dom-events.ts` 登记（规则 4 的聚合文件，同路径一起落）。页面资源会有小幅增长，在 P2、P3 的 PR 里写明字节数 |
| 13 | 错误 | 复用已有的码（`actions.missing`、`actions.input_invalid`、`mcp.action_revoked`、`mcp.grant_invalid`）；真要新码，用 `defineErrorCodes` 在 `mcp` 主人下声明，不写 Error 子类 |
| 14 | 冲突面 | C1 独占：`packages/contracts/src/platform/`、`tooling/gates/api/`、`tooling/gates/actions/`（P0 由 C1 落）。D 独占：平台设置页与确认面（P3 由 D 落）。E：`plugins/native/schedule/`。宿主文件不在独占表与热文件名单里，随 P2 落。聚合文件：若加 DOM 事件则碰 `dom-events.ts`，页面资源碰 `scripts/gates/page-assets.mjs`，按规则 4 一起落。与 02② 的同文件只有 Schedule 的 Manifest 一行 |

## 7. 预警

按[需求开发流程](../post-anticorruption-roadmap/reference/development-workflow.md)第 6 节，需要发一张，由统筹决定是否发到团队群：

1. **一句话**：按任务授权的勾选与写入要放在平台确认面，不在 Schedule 的页面里，否则插件能给自己加权限。
2. **情形**：界面变化（新的平台确认面）；可能沉淀成横向能力（任务主体以后别的后台任务也会用）；底层逻辑调整（授权与安全边界）。
3. **影响**：E（Schedule 入口变成按钮加状态）、D（新确认面、「授权与放行」一页多一类）、C1（合同）、A（19 批简报用同一通路）。
4. **方案**：见 3.7，推荐 A。
5. **要谁回答**：统筹；界面定样要用户看。
6. **卡住哪部分**：P1 定样和 P3；P0 合同与 P2 的宿主部分不受影响。
7. **时限**：1 个工作日。

## 8. 统筹的决定

统筹 2026-11-04 定（[#1764 评论](https://github.com/molis-ai/molis-work/pull/1764)），三条都按方案的推荐：

1. **勾选放在平台确认面**（3.7 方案 A），由 D 轨落；Schedule 只做入口和状态显示。
2. **项目资料作为一类出现，默认不勾。**（落法见 §3.2：它的提供方登记时声明 `task_readable`。）
3. **新不变量的编号落地时顺延**（表里现在排到 S-107）。

## 9. 完整性复查（2026-11-05）

P0 开工前，对照 main（`540b7ffdb`）的代码把 §5.4.1、PWA-148～153 与本方案逐条重核了一遍。用户的三项决定、统筹的三项决定都已写进需求与方案；下面是还没写到、或写得不够的地方。G1～G5 收紧方案，按推荐直接定，P0、P2、P3 照此做；O1 改变产品语义，等用户定。

| # | 缺口 | 现在的代码 | 定为 |
| --- | --- | --- | --- |
| G1 | §3.3 第 4 条和 S-108 第 7 条说任务主体「没有默认放开的动作、目录为空」，可只排除了项目资料那一条 | `openByDefault` 的第一条对**所有**客户端放开「系统提供方、不要权限」的动作（`apps/local-host/src/mcp-action-grants.ts:50`），任务主体也会拿到 | 任务主体整个跳过 `openByDefault`，两条都不算；目录里只有授权记录里的动作。S-108 第 7 条的用例同时覆盖这两条 |
| G2 | S-108 第 9 条要求核实：外部 MCP 客户端的身份不能以 `agent:` 开头 | **没有保证**。MCP 服务自己只用 `runtime:<id>` 或 `local-mcp`（`apps/local-host/src/mcp-server.ts:121`）；动作网关的 HTTP 入口却接受任何 `client_id`（`apps/local-host/src/action-gateway-http.ts:28`），拿到网关令牌的转发进程可以自称 `agent:prologue` 或 `agent:task:…`。匹配授权只比 `client_id`（`matches`），表 A 那些动作的受众又都含 `mcp`，所以能借走内置 Agent 的授权，任务主体落地后也能借走任务的授权 | 网关入口只收 `runtime:` 开头的身份和 `local-mcp`，其余按 `actions.input_invalid` 拒绝，不留记录。先写在今天代码上能红的拒绝用例。这已经是今天的洞（`agent:prologue`），用户 2026-11-05 定现在单独小修（认领板「小修与插队」），不等 P2 |
| G3 | §3.2 说「只读动作才收」，判据是 `operation` 为 `query` | 平台已经有判效果的函数 `actionEffect()`（`packages/contracts/src/platform/actions.ts:382`），首页聚合（S-49）就是按「查询，且 `effect` 不写或写 `read`」收的 | 判据改成和 S-49 一样：`operation` 为 `query`，并且 `actionEffect(...)` 是 `read`。`set` 拒绝其余动作（S-108 第 6 条按这个判据写用例） |
| G4 | §3.7 定样 F 只写了「防止插件在上面盖一层假的」，反方向没写 | 插件页面在框架里跑（`apps/workbench/src/browser/plugin-frame/parent.ts`）。如果平台区域放在插件的文档**里面**，插件能把它设成透明、在下面摆一个诱饵，用户以为点的是别的，实际拨了开关——这是点击劫持，`isTrusted` 拦不住，因为点按是真的 | P3 的验收加一条：平台区域的透明度、位置、层级插件都管不到（推荐由工作台画在插件框外，插件只报占位），拨动后的变化行和「撤销」一直看得见。写进 P3 的新不变量，带一条「插件把区域设透明或盖住时，开关不响应」的拒绝用例 |
| G5 | 定样里的几种状态，验收表里没有对应的行 | — | 新增 PWA-154：保存失败时开关回到原位，原授权不变；「撤销」恢复到上一次的授权；没有可读来源时只给项目资料一类；某类插件停用时那一行写明暂时读不到、授权还在，插件回来就恢复 |

**O1 可读类别按什么分（产品语义，待用户定）。** 方案按提供方分组：勾一个插件，就是这个插件此刻全部的只读动作。对照表 A 和动作目录，这比用户说的范围宽：

- 勾「Jelly」，除了日历（`jelly.calendar.list`、`jelly.calendar.progress`、`jelly.item.get`），还能读笔记全文（`jelly.search`、`jelly.note.export`）和整个工作区的导出（`jelly.workspace.export`）。用户说的「日程」是 Jelly 日历。
- 勾「Schedule」，除了提醒，还能读同一个项目里别的定时任务的说明，以及别的插件登记的定时操作的输入（`schedule.tasks.list` 的 `operations[].input`）。
- 待办是 Home 级的：`todo.items.list` 带 `all_projects` 就能读所有项目的待办。

可选的做法：

- **A 照现在按插件分**，界面写清每一类实际包含什么（原型已经写了 Jelly「日历与笔记」）。不改 Manifest，P0 不变；代价是授权比需要的宽。
- **B 提供方在 Manifest 里声明「读取分组」**（例如 Jelly 分「日历」「笔记」，Schedule 分「提醒」「定时操作」），一组一个开关，组内只能是只读动作；没声明分组的插件照 A 整个算一类。最贴近用户说的「日程」，权限最小；代价是 Manifest 合同多一项（最热的快照，按轨道规则 1 排队），Jelly、Schedule、Todo 各补声明，P0 变大一点。P0 本来就要等 02② 的合同一片，等的时间可以用来写这一项。
- **C 先 A，B 记一条 BL 以后做**。M1 之后再加，要按合同过渡期带读取兼容，比现在加贵。

推荐 B。

**用户 2026-11-05 定 B。** 已改进 §3.2；P0 加上 Manifest 的读取分组声明，P2 里 Jelly、Schedule、Todo、Inbox、Goals 各补自己的分组。G2 的网关补洞，用户同日定**现在单独小修**，不等 P2。

## 10. P2 开工前带入的几条（2026-11-05）

P0 合同（#1841）评审时，合同台与评审台留给 P2 的几条，加上同日用户的两项决定。P2 的开工前检查逐条答完再动手。

| # | 事项 | 现状与做法 |
| --- | --- | --- |
| C1 | 提供方删掉一个读取分组后，已勾这一类的任务显示什么 | **用户 2026-11-05 定**：那一行写「这一类已不再提供」，给「移除」，任务从此读不到这一类。合同加第 4 个状态 `removed`（`agent.task_grants.list`，随本节同一个合同 PR）。没声明分组的提供方开始声明分组时，原有记录按动作归入新的组，不扩大；不在任何组里的显示「这一类已不再提供」（用户 2026-11-06 改定，取代原来「整个提供方那一类同样是 `removed`」的说法，见 [spec.md §5.4.1](spec.md) 决策记录）。这一类自己的名字已经不在，行上显示提供方的名字。宿主要知道一条授权当初是勾哪一类得来的：授权记录本身不带分组，P2 设计时定在哪里记（记在授权记录旁，或读取时按「动作已不在任何组里」判断），写进 P2 的开工前检查第 6 项 |
| C2 | `scope: "home"` 的查询怎样归组：`todo.items.list` 带 `all_projects` 会跨项目读（第 9 节 O1） | **不用另定**：`all_projects` 要 `readable_project_ids`，宿主只把它给本人的调用（`project_reach: "person"`，PG-014）；任务主体是 `agent` 受众，Todo 按 `actions.forbidden` 拒绝（`plugins/native/todo/src/actions.ts` 的 `todoAccess`）。所以任务只读得到本项目的待办。S-108 加一条拒绝用例钉住：给任务主体授权「待办」后带 `all_projects: true` 调，被拒、不写记录。另要在 P2 核实：项目里的任务主体能否被授权 Home 级插件（Todo）的 `home` 范围查询——「对外接入」一页现在按调用的范围筛目录（`mcp-action-access.ts` 的 `catalog`），按任务授权不能照搬这一筛法 |
| C3 | 省略 `group_id` 只对没声明分组的提供方有效 | 合同注释已写（#1841）；S-108 加一条：对声明了分组的提供方省略 `group_id`，`set` 整次被拒。**2026-11-06 收窄**（[P3 设计稿 §3.6](task-grants-platform-area.md) R1，#1860 复审，统筹定）：这条与「组不存在」的校验只对请求里**新加入**的类生效；这个主体原本就有记录的类按原记录认、不再校验（`removed` 的类可能带已不再声明的 `group_id`，或不带 `group_id`），否则任务上有一个 `removed` 的类时拨任何开关都会被拒。P2a 改合同注释时同步写一句 |
| C4 | GLOSSARY 加「读取分组」「任务主体」 | 随 P2 加（`docs/system/GLOSSARY.md`） |
| C5 | SDK README 的「负责」与「改动后必跑」 | 已随 #1841 补上（`tests/plugin-read-groups.test.ts`），P2 不用再改 |
| C6 | P2 的评审与合并 | **用户 2026-11-05 晚定**：统筹不再管第 18 批。本批主会话给每个 PR 开评审会话；评审审过当前头、CI 绿，主会话自己入合并队列；碰宿主、安全不变量或 SDK 的带全量。只有产品语义与红线问用户 |

