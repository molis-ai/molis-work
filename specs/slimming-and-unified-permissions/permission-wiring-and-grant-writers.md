# 统一权限服务：旧授权文件的接线与删除、谁在写授权

状态：现行（第 113 批 P 线，随 #2429 入库）。本页是这两张表的唯一权威版本；`specs/post-anticorruption-roadmap/reference/batches/113.md` 只放指针。

## 一、旧授权文件 → 接线步骤 → 删除步骤

**规则：** 每一组的「接线」和「删除」都在同一个 PR 里完成，不分两次。接线就是把调用方改成调 `UnifiedPermissionService.check(request)`，再把旧文件和它的测试、错误码、配置一并删掉。

**为什么不会有两条并行的判定路：**

- 在这一组的 PR 合入之前，旧文件仍是这类调用的唯一判定路，新服务对它没有调用方。
- PR 合入之后，只剩新服务一条路。
- 任何一次调用，任何时候都只走一条路。

**组号对应 113.md 波 3 的 P 线分组：**

| 组 | 内容 |
| --- | --- |
| P3a | 模型与 Coding、子代理、后台任务 |
| P3b | 定时与工作流 |
| P3c | MCP、外部会话、连接器 |
| P3d | 浏览器、桌面操控、工作终端 |
| P3e | 同步 |
| P3f | 目录两层 |

**前置：**

- 所有组都在 #2429 合入之后。#2429 合入的前提是合同小 PR #2446、W1-e（`ActionCallContext.principal`）都已合入。
- P3a 排在 R 线换包（`113-7` ④⑤）之后（113.md 第 136 行）。
- P3d 排在 T 线把 C-07 的真实进程识别搬到不会被删的位置之后（113.md 第 133 行）。

| # | 旧文件（行数） | 现在判定什么 | 接线：改由谁调 `check` | 删除步骤 |
| --- | --- | --- | --- | --- |
| 1 | `apps/local-host/src/agent-work-authority.ts`（24） | 运行时查看一件 Host 工作时，问「这件工作现在能调什么」 | 运行时用 `caller`（agent 主体 + `delegated_by`）调 `check` | P3a 同一 PR |
| 2 | `apps/local-host/src/assistant/assistant-authority.ts`（315） | 助理可用动作清单、`directEligible`、`confirmAlways` | 清单只按插件是否启用（宿主端口）和 `check` 的结果给出。`confirmAlways` 改由 C-08 作用类别的 `prompt` 决定 | P3a |
| 3 | `apps/local-host/src/assistant/assistant-action-policy.ts`（67） | 项目没接入的插件，它的动作不提供给助理（S-72） | 「是否接入」是启用状态，由宿主端口回答，不另设判定 | P3a |
| 3′ | `assistant/assistant-work-permissions.ts`（186）、`assistant-connection-authority.ts`、`assistant-delegation*.ts`、`assistant-permission-transitions.ts`、`assistant-work-permission-http.ts`；`authorization-delegations.ts`（105） | 助理工作的委托与授权账本 | 委托链由 `caller.delegated_by` 表达，授权记录统一写 `permission_grants` | P3a |
| 4 | `horizontal/agent-host/src/adapters/prologue-approvals.ts`（353） | 把 Prologue 待批的作用转进 Host 审阅队列 | 换包后，上游的权限端口直接调 `check`。只有 C-08 需要问人的项走统一的 `prompt` → 批准卡 → `recordGrant` | P3a，排在换包后。判定部分删掉；卡片显示并入统一 `prompt` 出口 |
| 4′ | `agent-host` 的 `prologue-exact-permission.ts`、`review-permission-rules.ts`、`delegation-permissions.ts`、`delegation-scopes.ts` | 精确授权与审阅规则 | 同第 4 行 | P3a |
| 5 | `horizontal/agent-host/src/subagent-authority.ts`（61） | 子代理拿当前 Host 的授权，不继承父代理的工具闭包 | 子代理沿用父代理的 `caller`，并加上 `delegated_by`。#2446 已从主体里删掉 `subagent` | P3a |
| 6 | `apps/local-host/src/mcp-authority.ts`（94） | `assertMcpToolAllowed`，以及 MCP 的运行时上下文 | `check(subject = mcp_client)`，对它自己服务的 `mcp-tool:<serverId>:` 工具适用同域默认放行 | P3c |
| 7 | `apps/local-host/src/mcp-background-authority.ts`（44） | 命令被接受后，保留 MCP 传输的身份与授权 | 身份只从调用上下文来（`caller`），授权只看 `permission_grants` | P3c |
| 8 | `apps/local-host/src/mcp-action-grants.ts`（123） | MCP 客户端的动作授权，与它被拒时的错误 | 用 `check` 判定；拒绝统一为 `actions.forbidden` 加 `details.floor` | P3c，同一 PR 删掉它的错误码 |
| 9 | `apps/local-host/src/computer/computer-policy.ts`（101） | 桌面操控：防自批、落点 PID、截屏、窗口文字不改变答案 | ① 属于 C-07 的判定（自批、真实 PID、密码框、鉴权窗）留在 T 线搬去的位置，不进权限服务。② 「能不能操控这个 App」走 `check(capability = computer:*)`。③ 非安全的冷却（`SELF_APPROVAL_QUIET_MS`）在核对是否属于 C-07 后，要么并入 ①，要么删掉 | P3d，排在 T 线 C-07 之后 |
| 10 | `apps/local-host/src/plugin-page-authority.ts`（502，只指其中的授权判断） | 页面能否打开、`taskGrantsChoice` | 授权判断改成 `check`。启用与分区由宿主端口回答。release、实例与渲染部分归 X 线 | 随 X 线 `srcdoc`（`113-5` ②）那次改造，P 线写判断部分（113.md 第 126 行） |
| 11 | `apps/local-host/src/plugin-page-task-grants-http.ts`（46） | 页面里任务读取授权的区域 | 本人在页面上选择即授权：`recordActionGrant(caller)` | P3b |
| 12 | `apps/local-host/src/task-grant-actions.ts`（383）＋ `task-grant-categories.ts`（203）、`task-grant-subjects.ts`（57） | `agent.task_grants.*` 三个动作；任务主体 `agent:task:…` | 主体改为合同的 `scheduled_task`（`taskId` 必填），授权写 `permission_grants` | P3b |
| 13 | `apps/local-host/src/task-grants-settings-http.ts`（113） | 设置页里的任务授权 | 设置页的读写改走权限服务。界面跟 U 线「权限与放行」的定样 | P3b |
| 14 | **联网（现在没有统一入口）**：`installed-plugin-network.ts`（84）在宿主这一侧做 https、端口、凭据检查；D-19 的材料读内网目前查插件已有的 `local:network` 记录；`agent-host` 的 `node-model-dns.ts` 再向公共 DNS 复核一次 | 插件和材料能不能访问某个网络来源 | ① 宿主这一侧的 C-04 地板（https、默认端口、不带凭据、防 SSRF）保留，它是底线。② 「这个插件能不能联网 / 访问内网」统一走 `check(subject = plugin:<uuid>, capability = local:network)`，主体不能用 human | 安装时征得同意并写 `permission_grants`：X 线（`113-5` 本机访问征得同意，波 3），P 线会审。D-19 的分支在 #2429 接线时改成调 `check`。`node-model-dns.ts` 随 D-19 删（N 线） |
| 15 | **本机访问（现在没有统一入口）**：`local-owner-permissions.ts`（131），本人经材料服务读项目目录；项目目录的「只读 / 可读写」现在各处自己判断 | 能不能读写某个目录 | 读：操作系统已授权的目录默认可读，再过 `anyone` 地板（`isPathInsideRoot`）和凭据地板。写：`setDirectoryAccess` 写入 `dir:write:<dir_id>` 的拒绝或允许 | P3f（目录两层）。只读目录被撤权时 `onRevoked` 当场中止的测试也在这个 PR |

**另有，同样按组删除：**

- `personal-space-authority.ts`：个人空间跨空间开关。归 P3f 或 U 线「空间配置」，走同一服务的空间授权。
- `plugin-sync-authority.ts`、`personal-runtime-sync-authority.ts`：归 P3e。
- `plugin-trust-*`、`installed-permission-projection.ts`、`plugin-consent-settings-*`、`plugin-permission-settings-http.ts`：信任分级随 X 线去签名（`113-5` ①）删除；同意与设置的部分归 X 线波 3，P 线写判断。
- `plugin-service-permissions.ts`：只是 Manifest 权限与服务构建器的对照，不是判定入口，保留。

**不属于这张表：**

- `horizontal/permissions` 的 `decisions`、`rules`、`coverage`：这是项目审批，即可信用户决定，不是权限判定。随改名为 `horizontal/permissions` 留在同一个包里。
- `home-restore-policy`、`memory-runtime-policy`、`artifact-row-storage-policy` 等：不是授权。

## 二、谁在写授权

**前提**（合同小 PR #2446）：

- 写方法有七个：`recordGrant`、`recordActionGrant`、`copyGrantsFrom`、`setDirectoryAccess`、`setProjectTrustTier`、`patchToggle`、`revoke`。
- 七个的第一个参数都是签名调用方 `caller`。`isDirectHuman(caller)` 为假一律拒（C-05）。
- 统筹已定：不给 `system` 开例外。

**现在的写入点（`main` 上逐个查过）：**

- `mcp-settings-store` 的 `writeMcpActionGrants` / `replaceMcpClientGrants` / `removeMcpActionGrants`，调用方有：
  - `web-mcp-action-settings`
  - `task-grant-actions`
  - `task-grant-subjects`
- `plugin-directory-store` 的 `saveDirectoryGrant`，调用方是 `plugin-directory-service`。
- `plugin-runtime` 的 `recordInstallConsents`（安装时写同意）。
- `project-approvals` 的规则表与 `home_page_approvals`：这两张是决定，不是授权，但同样只走本人入口。

### 1. 本人直接操作

caller 是宿主从受保护的本人入口签出的本人：已登录本人会话的 HTTP 请求加 `user_action`，没有 `delegated_by`，也没有 `scene_binding`。

| 操作 | 写方法 | 入口 |
| --- | --- | --- |
| 安装 / 启用插件；声明了 `local_access` / `terminal:run` 的，在同一张卡上同意 | `recordActionGrant(本人, local:* …)` | 安装卡（`installer/web-service`）；创作台「一键安装」也是本人点的，走同一个入口 |
| PERM-T07 安装声明了 `supersedes` 的新插件，并勾选「沿用旧插件的授权」 | 统一权限服务 | 宿主在安装卡核实同空间的前代安装及保留包，目标成为该空间成员后，复核前代和目标的原安装与空间成员关系，再复制授权。选项默认关闭，只复制此空间的长期权限，明确拒绝照常生效。 |
| 把插件加进项目 | `recordActionGrant(本人, …)` | 项目的插件页 |
| 设置项目目录为只读 / 可读写 | `setDirectoryAccess(本人, …)` | 「权限与放行」 |
| 改项目信任档 | `setProjectTrustTier(本人, …)` | 同上 |
| 加 MCP 服务、完成 OAuth、填 Token；打开外部会话的单开关；勾选个人空间允许跨入的空间 | `recordActionGrant` / `patchToggle` | 设置页、个人空间的「空间配置」 |
| 关掉或重新打开插件的本机文件 / 联网 | `patchToggle(本人, …)`（关 = 显式拒绝） | 「权限与放行」 |
| 撤销 | `revoke(本人, grantId)` | 同上 |
| 操作系统的目录选择器里选目录（项目目录，或插件请求的目录） | `recordActionGrant(本人, …)`，`user_action` 为 `os_picker` | 发起方可以是插件。但宿主是在选择器返回「已选」的那一刻签出本人，不是用插件那次调用的身份。C-07 保证 AI 操作不了我们自己的选择器 |
| 删除项目时清掉它这个分区下的授权 | `revoke(本人, …)` 逐条 | `project-deletion-service`，操作者由入口给 |
| 采纳自动化建议（`automation.adoption.adopt`，只开放给本人）、采纳蓝图 | 需要授权的项走 `recordActionGrant(本人, …)` | 卡片按钮 |
| 任务页里「能读的数据」那一块（`agent.task_grants.set`，只开放给本人） | 见第 3 节第 1 行：这一块随 D-23 删掉 | — |

### 2. 本人在审批卡上点「允许（长期）/ 仅本次」（AI 或插件发起，本人拍板）

**到达 `recordGrant` 的路径：**

1. 发起方的调用拿到 `check` 返回的 `prompt`，在那里挂起。
2. 宿主在审阅界面出一张卡。这一步沿用 `horizontal/permissions` 的受保护决定入口，并核对精确版本。
3. 本人在宿主的可信界面点按钮，形成一次已登录本人会话的 HTTP 请求。
4. 宿主为这次点击签出 `PermissionCaller`：主体是 human，`user_action` 为审批卡，没有 `delegated_by`。
5. 调用 `recordGrant(本人, { origin: "explicit_grant", source: "approval_card", lifespan: "permanent" })`。点「仅本次」时写 `lifespan: "once", call_id: <发起方那次调用的 call_id>`。
6. 发起方带上 `once_grant_id` 重新 `check`。

**两条约束：**

- 发起方从头到尾拿不到本人的 caller。合同里「仅本次」绑定的 `call_id` 是授权输入里的字段，和写入者的 `caller` 是两回事。
- 这一类覆盖：
  - 浏览器站点（⑥）、操控某个桌面应用（⑦）；
  - Git 远端与破坏性操作（D-21）；
  - 所有 C-08 外发与删除；
  - 换包后 Prologue 待批的作用（经它的权限端口进同一个 `prompt` 出口，P 线换包后的独立接线 PR）。

### 3. 「行为即授权」里发起方不是本人的情形

| 情形 | 落账那一刻的 caller | 我的结论 |
| --- | --- | --- |
| AI 在对话里替人建定时任务或工作流（`schedule.tasks.create` 对 `agent` 与 `mcp` 开放） | `agent` 或 `mcp_client` | **建任务时不写任何授权，不论谁建的**（D-23，统筹 12-01 裁定）。任务主体 `scheduled_task:<taskId>` 在自己项目内的读按第 3 步同域默认放行，继承分区已启用的能力集；跨项目读与 C-08 在运行时走 `prompt`，由本人在卡上拍板。`task-grant-*` 的读分类与 `agent.task_grants.*` 三个动作随 P3b 删除 |
| 创作台建草稿 | 本人在界面上点「新建草稿」时是本人；助理调动作建的不写授权 | 草稿目录是宿主建在个人空间分区里的 `<个人分区根>/plugin-files/plugin-studio/drafts/<build_uuid>/`。本人点「新建草稿」的那次请求里登记 `dir_id`，并调 `setDirectoryAccess(本人, "personal", dir_id, "read-write")`；删稿时 `revoke(本人, …)`。运行目录的判定见下文 P3f 第一刀 |
| 新建项目时默认带上的插件 | 本人在界面上建项目时，caller 是本人 | 第 113 批新项目不默认安装插件，建项目时本人勾了的才落账，caller 是本人。开机不再预写（统筹已定） |
| 外部 AI 工具经 MCP 新建或关联项目、关联工作目录（SUP-03，`apps/mcp/src/context-tools.ts`、`modules/projects/src/workspace.ts`、`modules/private-work-context` 两处） | `mcp_client` | **用户 12-01 定「先只读，我开一次才能写」。** MCP 可以新建与关联，不再要 `user_confirmed`；关联不是授权，不写 `dir:write`。关联进来的目录对 AI 默认只读，本人在 Molis 里开一次「可读写」后一直有效。不给 MCP 开例外。拒绝测试：MCP 关联后 AI 写该目录被拒，本人开了之后放行 |
| 本人在对话里说「记住 XXX」（⑩） | `agent` | 这是保存资产，不是权限授权，不经写方法。谁能改资产（`asset:edit:*`）默认只有本人（判断规则另放持有 `functions:manage` 的已启用插件，用户决定 #103），不受影响 |

### 4. 没有人在场的写

| 情形 | 结论 |
| --- | --- |
| 开机为随应用自带的插件预写允许 | 删除（统筹已定）。自带插件只在本人安装或加进项目的那次落账 |
| demo seed | 能走同一个本人入口就走，走不了就删。现有调用方在 #2429 接线时逐个列出 |
| 卸载时清掉任务授权（`forgetTaskGrantSubjects(…, "uninstalled")`） | 删除。卸载不清权，任务主体改用 `taskId`（UUID），不会因为同一个 id 回来而复活 |
| 云同步落地 | `permission_grants` 不同步，只在本机 Home：每台设备上由本人各自允许（现状，保持）。`personal-project-approval-sync` 同步的是项目审批决定，不是授权 |
| 恢复热备（#2436） | 本人发起的整 Home 文件级恢复，不经写方法。服务经 `invalidations` 重新读索引。恢复回来的是本人以前的决定 |
| `copyGrantsFrom` | 只在本人安装新插件、勾选「沿用」的那一刻触发（第 1 节），没有后台触发点 |
| `plugin-development`（开发态加载插件） | 接线时核对它是否写同意记录。写的话，改成走安装卡的本人入口 |

### 由此带来的内核改动与后续 PR

- **「可读写」是显式允许（SUP-03 的落法，统筹 12-01 裁定，#2429「一次改到位」）：**
  - AI 往某目录写文件，要求该分区的空间主体上存有 `dir:write:<dir_id>` 的允许；没有就按 `directory_read_only` 拒。有了再按授权或信任档判。
  - 本人点「可读写」，就是 `setDirectoryAccess(本人, …)` 写下这条允许。MCP 关联目录时什么都不写，所以默认只读。
  - 现有调用点里凡是「没有拒绝就当可写」的判断，接线时全部删掉，不留两种读法。
- **项目自己的输出目录：** 本人建项目时，在那次本人操作里落允许。MCP 新建的项目分两种情况：
  - 输出目录是 Molis 在 Home 里自建的：属于分区自有存储，不走这条规则。
  - 输出目录是外部文件夹：同样默认只读。
- **本人在 Molis 里关联目录：** 按本人这次操作里的选择落账，默认值保持现行行为，不另设新默认。
- **本人为某个主体新建工作目录：** 在那次本人操作里登记 `dir_id` 并调 `setDirectoryAccess(本人, …, "read-write")`，删掉工作目录时 `revoke(本人, …)`。
  - 这是通用规则，不按插件写判断。创作台建草稿、任何插件的 Agent 建自己的工作目录都走这一条。
  - 经动作目录由助理或命令行调用（不是本人直接操作）建的，不写授权，也不因此失败；之后 AI 写这个目录会被拒，直到本人打开「可读写」。
- **拒绝测试：**
  - MCP 关联目录后，AI 写该目录被拒；本人打开之后放行。
  - MCP 新建项目并带外部输出目录，AI 写被拒。
  - 助理经动作建的工作目录，AI 写被拒。
- **P3f 第一刀（统筹 12-01 同意提前；排在 #2429 与 W1-e 合入之后，不等换包）：**
  - 改动：把 `apps/local-host/src/agent-host-composition.ts` 里的 `directoryAuthorized`、`workspaceAt`、`runPlaces` 改为「该分区在目录库登记过的任一目录（或其派生 worktree），读写交统一权限服务判」。检查点与子任务续跑同改，改完不留「输出目录」那一支。
  - 拒绝测试：未登记的目录被拒；只读目录不能写。
  - 同一个 PR 里，把 `AGENTS.md` 硬约束中「一个输出目录、其余是只读输入」那一行，以及 `projects.directories.get@1` 的说明，改成两层口径。
  - `agent-host-composition.ts` 属于 X 线名下，PR 描述里要列出动了哪些地方。
  - 创作台 K2-b 依赖 #2429、W1-e、P3f 第一刀和 S-PR3。
- **换包后的权限端口适配 PR（P 线写、R 线会审）：**
  - 上游运行的写入交给 `check`。
- **对话板 `createRuntime({ boardAccess })`（统筹 12-01 定分工）：**
  - 上游的同步规则口 `(who, board, action) => boolean` 只问统一权限服务。`check` 是同步的，只读内存索引；判成 `prompt` 的按「不许」处理。
  - 规则：两个普通项目之间拒；个人空间勾选了某项目时可读、可交办；取消勾选后拒。
  - A 线在 PR-2 里写 `conversationBoardAccess` 适配口与装配：用会话索引和开板时给的板键对回调用方与目标分区；端到端拒绝测试也由 A 线写。
  - P 线在 #2429 写服务这一侧的四条测试（已加）。换包后的适配 PR 不再列这一项。
- **调用方所在分区只从签名调用方来：** #2446 把宿主签发的项目 id（`ActionCallContext.project_id`，个人空间也用它表达）加进 `PermissionCaller`。#2429「一次改到位」时删掉 `facts.callerPartition` 这条旁路，不留两种取法。不走动作的调用方（如对话板）由宿主从会话索引填写，不接受输入里带的值。

### 信任档只管命令（用户 12-01 弹窗定「不再问」）

- AI 写文件只看 `dir:write:<dir_id>`：有允许就放行，没有就按 `directory_read_only` 拒，不问信任档。
- 信任档（第 4 步 `tier_default`）只判命令执行：「高效工作区」放行，「谨慎」询问。
- 已在 #2429 实现并配测试：
  - 谨慎档 + 可读写目录：写文件放行，命令仍要问。
  - 谨慎档 + 只读目录：写被拒。
  - 没设可读写的目录：AI 写被拒且不弹卡，本人自己写不受影响。
  - 外部 MCP 服务不借目录的可读写写本机目录。
  - 设回只读、改回谨慎，都是即时撤权。

### 按合同一次改到位（#2429，12-01 深夜，叠在 #2446 上）

- **判定只有一个入口：** `check(request)` 只收一个参数，`PermissionCallFacts` 整个删掉。
  - 是不是本人：`isDirectHuman(request.caller)`。
  - 本人对外发或删除的确认：宿主签进调用的 `caller.user_action`。
  - 调用方所在空间：`caller.project_id`。`system` 的同域默认放行也只在这个空间里。
  - 仅本次授权：`request.once_grant_id` 加 `caller.call_id`，放行时返回 `via: "once"`。
- **宿主才知道的事经一个构造期端口 `PermissionHost` 回答：**
  - `enabled(subject, scope)`：为假一律按 C-09 拒（`permissions.deny.disabled`）。外部 MCP 服务和客户端只有宿主记录说本人启用过才为真。
  - `pathFloor(request)`：需要碰文件系统的地板，对本人也生效。
  - 调用结束清掉没用掉的仅本次授权，改为构造期端口 `callEnded(listener)`，由动作链通知。
- **凭据地板直接调合同的 `isCredentialPath`：** 只对非本人生效。名单与 SDK 的 `hitsHardSensitive` 逐条一致。`character-import-paths` 的 `sensitive()` 中凭据那部分也改调它，扫描另外跳过的目录和文件照旧。
- **七个写方法：** 都按合同签名收签名调用方，`isDirectHuman` 为假一律以 C-05 拒，什么都不落。每个方法对七类非本人调用方各有一条拒绝测试。
- **共用键判断删掉：** 只剩 `system:unbound` 不能落长期授权（C-11）。这一条放在落库处，`recordGrant`、`recordActionGrant`、`patchToggle` 都经过它。
- **跨账号判断删掉：**
  - 原来的 `sameAccount` 从来没有来源。
  - 一个服务只服务一个 Home，一个 Home 属于一个账号（StorageSpace 物理隔离），所以服务看到的作用域都是同一账号的。
- **宿主装配 `permission-service-host.ts` 删掉：**
  - 它没有调用方，两处地板也一直是空实现。
  - 第一个调用方出现的那个接线 PR（W1-e 之后的 P3 组）再带真实端口一起加回来，不留空实现。
  - 已查到的同步来源：
    - **插件启用：** `projects/catalog.db` 的 `partition_plugins`，用只读的 `LocalSqliteStorage` 加 `ProjectsModule` 读，和 `readPartitionReachSync` 同法。Home 级安装看 `plugin-runtime.db`。
    - **外部 MCP 客户端：** `config/mcp-tools.json`（`readMcpToolPreferenceSync`）。
    - **目录根：** `catalog.db` 的 `workspaces.canonical_path`，按 `dir_id = workspace_id` 查，再用 `isPathInsideRoot` 比对。
  - **缺口：外部 MCP 服务的启用状态现在只能异步读**（Prologue 运行时存的 `molis-mcp` 记录）。P3c 接线时，要先在宿主侧给它一份同步可读的记录。

### 写文件只有目录这一条路（统筹 12-02 评审）

- 凡是写文件，宿主都先把路径解析成它所在的目录，再查 `dir:write:<dir_id>`。`resourcePath` 只给地板用。
- 下面这几种都不放行，一律按 `directory_read_only` 拒，不弹卡：
  - 带 `resourcePath` 的 `local_write`，能力却不是 `dir:write:`（宿主没把路径解析到目录）；
  - Home 范围里的 `dir:write`。
- 下面这几种也绕不开目录的设定：
  - 主体自己持有的 `dir:write:<dir_id>` 长期允许；
  - 仅本次授权；
  - 信任档。
- `local:files` 和 `asset:edit:*` 各走各的规则，不受上面影响。
- 目录设成只读，是在空间上记一条拒绝。本人直接写也会被拒，要等本人改回「可读写」。目录没设可读写时，只有本人能写。
- **删目录里的文件、覆盖式移走（统筹 12-02）：** 宿主同样把路径解析成所在目录，以 `dir:write:<dir_id>` 加效应 `destructive` 来查。
  - 目录不是可读写（没设，或设成只读）：一律按 `directory_read_only` 拒，不弹卡。带 `resourcePath` 的 `destructive` 如果没解析到目录，同样拒。
  - 目录是可读写：按 C-08，与总规范第 5 步、同域默认放行表中 `destructive` 一列一致，即先看第 2 步的长期授权，没有就弹卡，「长期允许」排第一。
  - 本人自己删：带受保护入口的 `user_action` 就直接执行（D-16），不弹卡。目录设成只读时，本人也删不了。
  - 走命令删（如 `rm`）属于命令执行，按信任档判，不在这一段。
- **谁会写出「主体自己持有的 `dir:write:<dir_id>` 允许」：只有一个入口，即上面那张删除卡。**
  - 本人在「AI 删可读写目录里的文件」的卡上点「长期允许」，经 `recordGrant(本人, { source: "approval_card" })` 写出。
  - 这条授权只在删除（`destructive`）时、而且目录仍是可读写时才起作用。
  - 写文件（`local_write`）不看它。目录改成只读或撤掉可读写之后，它什么也打不开。
  - 本人的「可读写」本身只写在空间主体 `space:<partitionId>` 上（`setDirectoryAccess`）。
- 拒绝测试：`tests/project-approvals.test.ts`「写文件只有目录这一条路」「删目录里的文件先看目录」。
- 仅本次授权缺 `call_id`：类型上不允许，运行时仍按 `actions.input_invalid` 拒，什么都不存。测试见「仅本次的授权绑定这一次调用」。
