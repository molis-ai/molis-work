# Plugin 安装与生命周期

管理 Plugin 定义、安装身份、权限授予、启动、崩溃恢复和卸载，让 Host 能追踪一次安装的状态与访问权。

包名：`@molis-ai/molis-work-plugin-runtime`。工作区内部包，通过仓库构建和 Host 装配使用。

Host 的 `stage_scene_metadata` 只供原动作 scope 的 owner 场景服务读取；`callback-context.ts` 从处理器、可用性与场景回调视图中整个删除它。插件看不到 accepted 引用，也不能借 metadata 改变自身的发现、调用或转授权限。`tests/security-invariants-plugin-scene-client.test.ts` 的 FULL17 与 `tests/plugin-action-query.test.ts`、`tests/security-invariants-plugin-action-delegation.test.ts` 覆盖这些边界。


Home 激活通过 `actions.home` 选择稳定插件 provider，并在启动上下文提供 `provider_id`；项目行为不变。`PluginSupervisor.start` 按依赖分层启动（B-10）：`resolvePluginActivation` 给出每个插件要等的提供方（`dependencies`），提供方启动完（运行或失败，与之前逐个启动时一样）依赖方才开始，互不依赖的插件同时启动；调用方失效（`assertCurrent`）时还没提交的启动都被拒，等全部落定后 `start` 才报这个拒绝。Supervisor 条目的 `enabled: false` 登记工厂但不启动，显式 `enable` 才恢复；Host 正常关闭先 `stop(..., { preserve_enabled: true })`，再撤销监督器引用。真实 Home 生命周期验证：`tests/issue-home-runtime.test.ts`。

Host 的 Home 与项目执行器共用可信定义对象的 provider 规则：普通插件的 provider 与 install_id 都使用插件 UUID。Home 复用此包的安装、发行物、私有 KV 与模型调用规则；Local Host 在完整基线核对后才构造 Repository，旧版/坏结构不由 constructor 补表。业务库仍由插件拥有，Home 不造项目 artifacts、端口或事件。公开 Host 的组合回归是 `tests/home-plugin-platform.test.ts`、`tests/home-plugin-private-store.test.ts`、`tests/home-plugin-model-lifecycle.test.ts`；模型与 KV 的原独立回归仍须保留。

`readPluginRuntimeRecords` 只读已验证库中的安装事实，与 Repository 的 `list` 使用同一读取；不构造 Repository、不建表、不启动/恢复实例或修改停用意图。Host 项目设置用这份观察识别已安装的独立插件，不能把同步来的依赖清单当作安装记录。只读连接与缺表拒绝由 `tests/plugin-runtime-integration.test.ts` 验证。

设置声明随 Manifest 核对。安装、换版、启用和恢复读取 Host 给出的作用域归属，禁用保留设置键，卸载释放。异步换版在候选写入前同步重查新键，候选启动期间保留原版独有的键，直到启动完成或原记录恢复。运行定义要使用已安装发行版本的设置声明。验证见 [settings-declaration-admission.test.ts](../../tests/settings-declaration-admission.test.ts)。


An install is keyed by its manifest UUID. The installation record selects the approved package by its full content digest. A package definition must declare sandbox execution before the runtime can install or start it. Identical bytes reuse the installation. Different bytes under the same UUID require the person’s confirmation, even if the display version is empty or unchanged. The preview identifies a changed author label and explains that the replacement takes over data, grants and existing connections, including external accounts. The person can uninstall first. Repair accepts only matching bytes.

## 一次典型调用

PluginRuntime 使用注入的 repository 和 executor；启动或恢复产生新的 grant context，失败和卸载撤销旧 context。SQLite repository 保存安装事实，private storage 按安装 ID 隔离 opaque string 数据。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/index.ts](src/index.ts) | PluginRuntime 与 executor/repository 端口 |
| [src/repository.ts](src/repository.ts) | 安装状态持久化 |
| [src/private-storage.ts](src/private-storage.ts) | 按安装隔离的数据 |
| [src/package-verification.ts](src/package-verification.ts) | 包结构、路径、资源及清单副本检查 |
| [src/locale-packs.ts](src/locale-packs.ts) | 插件语言文件的唯一读取规则：`inspectPluginLocales`（安装、`validate`、`pack` 时读全部语言）、`pluginLocaleReader`（运行时，用到才读）。内容由来源给：开发路径是 [development-loader.ts](src/development-loader.ts) 的 `loadDevelopmentLocalePacks`，打包是 CLI 的文件读取。只有已解析的 `manifest.kind === "content"` 放宽标记字符；判断单条语言文件的工具从 SDK `/ui` 取，这里不写第二份 |
| [src/runtime-rules.ts](src/runtime-rules.ts) | 清单校验、安装身份、必需授权检查这些不碰状态的规则 |
| [src/model-service.ts](src/model-service.ts)、[src/action-scope.ts](src/action-scope.ts) | `services.model` 的规则（谁能调、调之前问什么）与「正在执行哪个动作」的记录。Host 用 `pluginCallSignal` 将待审操作绑定到原激活、分区与 `review:<kind>`。激活结束或该项授权撤销时立即撤回 |
| [src/background-service.ts](src/background-service.ts) | 一次已受理后台执行的原授权、取消与结束；不拥有任务状态或重放 |
| [src/activation-jobs.ts](src/activation-jobs.ts) | 随激活存活的后台作业：在哪里能登记、作业的调用者与 control、共用的 200 ms 重核、按项目停与关闭；不落盘、不重放 |
| [src/memory-repository.ts](src/memory-repository.ts)、[src/native-executor.ts](src/native-executor.ts) | 内存里的安装记录；直接运行插件代码的执行器 |

可对照现有调用方 [apps/local-host/src/plugin-development.ts](../../apps/local-host/src/plugin-development.ts) 阅读装配方式。

## 接入与边界

宿主原生定义在宿主进程运行，普通代码包在 ExtensionHost 运行。同一 UUID 只有一条安装记录。留存数据需要清理时，本人可明确授权清除该插件的私有数据。Host 按 UUID 与真实库结构清理所属文件、数据库和私有 KV，已交换的成果继续由成果库管理。

清单摘要、包含代码与资源的整包摘要和项目库结构比较共用 SDK 的 `canonicalJsonText(value, "null")`。整包摘要确定本次预览、落盘和修复对应的内容。

私人存储增加可选的 `compareAndSet(key, expected, value)`：仅当当前值与 expected 完全相同才原子替换；expected 为 null 表示仅在 key 不存在时创建。返回 false 表示冲突，未修改数据。SQLite 实现使用单条条件写入，检查当前安装权限，支持不同连接间的冲突检测。旧 `get/set/delete` 不变；第三方 Host 未提供该可选方法时，需要原子更新的插件必须明确拒绝，不能用先读后写冒充原子操作。

这是单 key 的条件写入，不是任意多 key 事务，也不提供跨设备团队同步。消费者可把同一次原子提交的状态放在一个带修订标记的值中；不要在冲突后盲目重跑含外部副作用的逻辑。

运行实例可在 `PluginAppContribution.sync` 兑现已声明集合。未声明、重复或缺少必要增量方法的实现拒绝启动；只有声明而未兑现的集合仍不可用。`bindRuntimeSyncCollection` 从现有 Supervisor 查找已启用实例，不安装、不补权、不恢复停用意图；包装后的日志、冲突与附件方法每次核对账号、当前实例、安装世代、整包摘要、Manifest 和私有存储授权，附件等待返回后再次复核。它只提供生命周期安全的局部绑定；实际 Host 复用自己的 Home/项目平台生成共同目录，并按真实作用域封装键值，Runtime 不导入同步协调器或解释业务内容。

工作区依赖：`@molis-ai/molis-work-contracts`。其他运行依赖见 [package.json](package.json)。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-plugin-runtime typecheck
pnpm --filter @molis-ai/molis-work-plugin-runtime build
```

已有行为示例与回归：[plugin-runtime-integration.test.ts](../../tests/plugin-runtime-integration.test.ts)、[plugin-private-storage.test.ts](../../tests/plugin-private-storage.test.ts)。完成上述构建后运行：

```bash
node scripts/run-tests.mjs tests/plugin-runtime-integration.test.ts tests/plugin-private-storage.test.ts
```

阅读测试中的输入与断言，可以看到接入方式、结果和错误分支。

Host 使用 `runInPluginAction` 将已验证的安装、动作定义和调用控制绑定到生成插件的公开操作；嵌套调用不借用上游插件的安装身份，取消和撤权仍沿原调用检查。

动作可用性在同步只读作用域读取插件自己的设置，按原调用者权限检查；写入、模型执行与回调结束后的访问均拒绝。插件动作、动作可用性和全部场景回调共用隔离后的上下文视图，视图不含 Host 签发的 `host_plugin`；Runtime 内部保留原上下文检查授权，插件继续经自己的 SDK 服务调用。 `original_input` 含嵌套 Action 引用也必须独立复制，插件修改自己的视图不能改变 Host 留存的本人原件证明；回归沿用 S-18 callback mutations。已受理后台执行保留原调用身份与授权控制，但明确剥离只属于当次操作的 `original_input`，由 RAC-53 同时验证正常后台结果仍提交。

## 开发要求

来源控制 `assert_memory_sources_current` 留在真实 invocation caller，和 Host issued 身份一样不交给可变 callback view。来源 owner 的嵌套调用在原生命周期内使用它；函数只能拒绝，不能授权原件或记忆写入。

保留作业的初检、sweep 和工作都进入它自己的 scope，并退出源 action/route/SDK 的调用局部上下文；作业不因来源调用结束而停止；作业需要的权限仍按该作业自己接受时的安装授权检查（S-52、RAC-2909）。


`listPluginProjectDatabases(database)` 只读项目库的现行插件 ledger，沿该 owner 的严格 parser 返回插件 UUID、库结构版本与表；不激活插件、不迁移或初始化账本，不向 Host 暴露跨 owner SQL。

显式解除隔离时，Runtime 先把安装转为可恢复状态，再启动新激活，使启动期间声明的常驻作业接受同一安装检查；启动失败恢复隔离。普通恢复仍拒绝隔离安装，不能绕过用户决定。验证见 `tests/plugin-compatible-recovery-http.test.ts` 与 `tests/plugin-host-executor.test.ts`。

- 负责：插件身份、安装、授予、隔离、生命周期与回滚。
- 不负责：Module 业务事实、提供方协议。
- 公开入口：`@molis-ai/molis-work-plugin-runtime`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（Manifest 解析与版本比较，路由器的拒绝用它的 `actionErrorResponse` 答）。方向：平台包只依赖 contracts/platform 与更低层平台包，公开发布面（contracts、plugin-sdk）在最下层（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 安装声明由 SDK 校验，插件自己持有业务状态并执行写入。回归见 [security-invariants-state-machine-declarations.test.ts](../../tests/security-invariants-state-machine-declarations.test.ts)。
  - 启动兑现：代码在贡献里交出的 `state_machines` 必须和 Manifest 逐台一致（`contribution.ts` 的 `assertStateMachines`）。状态机按需自愿申报（决定 70）：代码不交出就不欠，交出了就逐台核对，谁写的都一样；触发动作引用不查动作目录。新增一种核对项时沿这一处加，不在宿主里另写。
  - 生命周期样板：`lifecycle-machine.ts` 的 `PLUGIN_LIFECYCLE_MACHINE` 的状态与家族取自公开词表 `pluginLifecycle`，安装库由 `lifecycleGuarded` 包住，机器没列的步子在写库前被拒。要新增一种生命周期步子，先改这张转换表和它的测试。
  - 登记与只读查询：`state-machine-registry.ts` 的 `projectStateMachines` 是唯一的投影函数，`stateMachineActionProvider` 是 `system.state-machines` 的实现；宿主只给来源（内置清单、只读打开的安装库）。投影不建表、不启动插件，逐字段抄出声明的五项，别的不外带。回归见 [security-invariants-state-machine-registry.test.ts](../../tests/security-invariants-state-machine-registry.test.ts)。
  - 项目同意仍由同一个 consent ledger 保存：subject 是规范编码的项目与 install_id，批准集合与当时 digest 一起留存；重授在一个事务内撤旧建新。升级后的声明相同或缩小不重写旧行，声明增加须重新确认；卸载保留数据也清掉全部项目授权。
  - 安装事实存 SQLite repository；私有存储按安装 ID 隔离。
  - 只有声明的插件（`kind: "content"`）是「已声明、不启动」（`runtime-rules.ts` 的 `declaresOnly`）：安装、启用、停用、卸载、恢复的记录与状态和其他插件一样，但不选入口（`selected_entrypoint` 为空串）、启动与恢复不调执行器、不兑现 contribution，所以不起进程、不登记动作；它的 `requires` 不挡它启用（`resolution.ts`），不满足时由 Skill 目录把相应 Skill 标为不可用。它的 Skill 由宿主从验过的留存包登记。回归见 `tests/security-invariants-content-package.test.ts`（SKC-02）。
  - 每次重装已卸载的安装，都在注册代码、保存新代之前同步调用 Host 的 `PluginExecutor.prepareReinstall`，补清原文件登记、按记录连接等授权；保留私有数据也不能跳过。授权 owner 失败就拒绝发布，原卸载记录不变，关闭后新建 Runtime 也照常检查。这个端口不删私有数据；不能在同步安装中重放允许异步返回的 `uninstalled`。回归见 `tests/security-invariants-installation-records.test.ts` 的 RAC-472/473。
  - 稳定 install_id 用于私有数据；installation_generation 区分每次确认安装，重启、启停和升级不变，卸载重装生成新值。持久任务绑定二者。安装记录必有 installation_generation 与 execution（`host` 或 `sandbox`），缺的记录不是当前 schema。
  - `stop()` 默认记录 disabled；Host 正常关闭可传 `preserve_enabled: true`，停止进程与撤销上下文后保留 installed 状态。该选项不能重新启用已经 disabled 的安装，失败仍记录 crashed。是否启动由 Host 的当前启用策略决定。崩掉（crashed）或还没启动（installed）的安装被默认停止也记 disabled：没有活实例，不调停止钩子，崩溃码与恢复次数留在记录上；带 `preserve_enabled` 停止这两种、停止 quarantined 或已卸载的，都以 `plugin.state_invalid` 拒绝，记录不变（隔离只由显式解除隔离放开）。崩溃 → 停用 → 启用走 `start`、不走 `recover`：不花恢复次数，`recovery_count` 原样留着。读不到安装记录时 `stop` 仍放掉本进程激活的实例（先撤销授权、再调执行器的 `stop`）；缺记录本身就是这次 `stop` 的失败，以 `plugin.definition_missing` 报出，钩子同步抛错还是异步拒绝都一样，错误码不变。回归见 `tests/plugin-lifecycle-states.test.ts` 的 RAC-1193、RAC-1194、RAC-2400。
  - 不保留数据的卸载后 Host 还要调用 `deleteInstallationData`，但不能删除已交换出去的 Artifacts。
  - 已 disabled 的安装可以升级与回滚：只换版本，安装仍是 disabled，不启动新旧任何一版的实例（插件自带的 `validateUpgrade` 与私有数据捕获照常运行，生成插件没有），失败也不会启动旧实现（其余失败的升级恢复升级前的旧实现）。Host 重启后 Supervisor 不登记 disabled 的安装；带目标定义的 `upgrade`/`rollback` 会为它登记并保持撤销启用状态，之后 `enable` 启动的是切换后的版本。对没登记过、又不是 disabled 的插件，升级回答 `plugin_unknown` 且不留状态。启用只由显式 start/enable 完成。
  - 宿主对确切项目安装包调用受控 `enable` 时，Supervisor 出队复查原安装和授权，并让原 disabled 记录沿唯一 Runtime 启动路径提交。受控启动在安装锁内执行原异步授权，启动执行器与兑现声明之后再核对，写前做最后同步检查。提交前不分配可供懒启动的启用状态。若 Runtime 已合法保存而原调用随后失效，继续监督该实例以便正常关闭，拒绝向原调用交付激活结果。新的撤销仍按原启用 epoch 生效。
  - 卸载后的确认安装是新的安装（新 installation_generation，沿用 install_id），可以是别的已发布版本。卸载时保留了私有数据的，目标版本要声明 `compatible_from_versions` 包含被卸载的版本（Host 随带的更新版本、生成插件回到更低版本不受此限），否则以 `plugin.kept_data_incompatible` 拒绝；调用者明确带 `discard_kept_data: true`（人确认放弃旧数据）才全新安装，Runtime 只放行这次安装，保留的私有数据由 Host 删除。未保留数据则不受限制。已安装的插件更换内容（包看整包摘要，没有包的定义看 Manifest 摘要）只能经本人确认的替换（`upgrade`），即使显示版本相同；没有版本号顺序，`compatible_from_versions` 不放行新内容（决定 70）。没做完的确认安装用 `abandonInstall(installed, earlier?)` 退回：记录整条回到它顶替的那条已卸载记录（版本、Manifest 指纹、installation_generation、是否保留数据都不变），第一次安装没有可退回的记录（不带 `earlier`），就记为已卸载、不保留数据；运行中的实例先停。只能撤销 `installed` 指明的那次安装，且只在行仍属于它时：已被后来的安装顶替的不动；行已在这次安装自己的 installation_generation 上被卸载的也不动（不是这次安装做的，是人做的，他对数据去留的选择要算数；已退回到 `earlier` 的重放不受此限）。两种情形都以 `plugin.install_replaced` 拒绝（与「指明的不是同一安装、已卸载的记录」的 `plugin.state_invalid` 区分开），调用者据此不去动属于新安装或人那次选择的密钥、数据和提示词。这样下一次确认安装仍被问到保留数据的取舍。
  - 插件 UUID 拥有 `libraries/<uuid>.db` 和 `plugin-files/<uuid>/`。保留数据的卸载保留其目录，明确放弃数据时只清理该 UUID 的目录和能确认归属的库。S-64、S-91 保留路径、安全开库和跨 UUID 隔离的拒绝。
  - Supervisor 对宿主构建不拥有的条目，条目不带 `grants` 时按 `defaultGrants`：已有安装持有的授权仍都在 Manifest 声明里就重放它（同一构建的下次启动不被当成静默改 grant），否则是声明的全部（安装即授权，用户 2026-11-28）；宿主构建拥有的条目按 `hostBuildGrants`（见下一条），条目自己的 `grants` 对它不起作用；升级失败后无论旧实现是否在运行，事件合同都回到旧版本的。
  - 动作的提供方编号只在一处算（第 113 批 X-1a，`install-identity.ts` 的 `resolveActionProviderId`）：不分在 ExtensionHost 还是宿主进程里跑，都答裸 `plugin_id`（第 113 批 W1-f 删去代码包的 `plugin:` 前缀）；只读安装留下的记录，不读调用者。一个 `plugin_id` 只指一份安装，是因为安装已经拒了占用宿主构建 `plugin_uuid` 却不是它主人的代码（`assertInstallIdentity`）。`pluginActionProvider` 登记的提供方总带 `plugin_install_id`（它读哪一份安装的授权），凡是要从登记找回「是哪份安装」的地方（本机网页的授权、`bindOwnerPluginAction` 的嵌套复查、插件自己的动作客户端）都认 `plugin_install_id`，不拿 `provider_id` 当安装编号用。Runtime 构造必填 `owners`（`PluginOwners`：宿主构建拥有的 `plugin_uuid`、按对象身份认的 `owns`、默认规则键与词条前缀的主人），宿主给 `HOST_CODE_OWNERS`；安装与启动/恢复都检查 S-75：不是主人的代码不得占用这些 id、`system.` 前缀、别人的规则键或词条前缀。安装拒绝在任何安装、同意或私有数据准备/清理之前；启动冲突只记 crashed 诊断、撤销提供方。
  - 兑现检查（`assertContributionMatchesManifest`）两个方向都查：提供了没声明的一律拒；声明了没提供的，默认也拒。声明了的动作、场景、视图、路由、命令、端口与事件都要兑现（第 109-3 批删去双实例的 `partial` / `outside_project` 放宽，一个插件在每个分区跑一份完整实例）。同一个动作 id 登记两次时，动作服务答 `kernel.capability_duplicate`，第二个被拒、记为 `plugin.contribution_unredeemed`，不静默覆盖。
  - 同一个 UUID 卸载重装后 `install_id` 相同、`installation_generation` 不同，所以服务不能只比 `install_id`：`action-scope.ts` 的 `PluginInstance` 与 `inPluginInstance` 把世代一起比，`assertPluginActionCurrent`、`assertCapturedPluginActionCurrent` 收实例而不是 `install_id`，动作、场景与后台作业的作用域都带世代，每个服务的检查（私有存储、文件、数据库、项目库、成果与端口输出、事件、动作与能力调用、动作目录与查询、模型与模型设置、主人文件、材料、后台、图片，以及宿主一侧的动作依赖、Agent、终端、安装目录、通知、定时器、已授权目录）一律经 `inPluginInstance`。宿主据 `PluginStartContext.installation_generation` 建检查。新加的服务不要自己比 `install_id`；写测试时找不到「旧世代的句柄被拒」就是缺陷，先补最小的拒绝。事件的发布者身份 `PluginEventPublisherIdentity` 不带世代，发布前拿 Runtime 当前的安装记录核对。
  - 插件在项目库里自己的表：`project-database.ts` 的 `inspectPluginProjectSchema` 先切句、试建、看试建出了什么（拒绝码 `plugin.project_database.declaration_invalid`），`openPluginProjectDatabase` 在一个 `BEGIN IMMEDIATE` 事务里对照账本 `plugin_project_databases` 建表或核对，不符以 `object_taken`、`version_mismatch`、`shape_mismatch` 拒绝并回滚；SQLite 由宿主借来（一个空的内存库、storage 的 `listSqliteObjects` 与 `describeSqliteSchema`），本包不依赖任何 SQLite 库。逐句检查 `project-database-statements.ts` 的 `pluginStatementGuard`：关键字过滤之后才 `EXPLAIN`（SQLite 准备语句时就执行设标志的 `PRAGMA` 与 `REINDEX`，准备之前必须先挡住），`EXPLAIN` 带着真实参数，判过的语句按文本缓存，`schema_version` 一变全部重判；步骤名单按 `PLUGIN_STATEMENT_SQLITE_VERSION`（3.51.3）写成，宿主的 SQLite 不是这一版就全拒，直到有人照新版本重新核对名单；虚表只放行 `json_each`、`json_tree`，按每个连接上的实例认，不按名字。规则的全貌见开发手册「项目库里插件自己的表」，安全边界在 S-46。
  - 插件表的升级段（`plugin-upgrade-steps.ts`，[升级链设计](../../specs/archive/upgrade-continuity/upgrade-chain-design.md) §2.4，安全边界 S-upgrade-plugin-steps-scope）：Manifest 的 `databases.project.upgrades`、`databases.home.upgrades` 只有 SQL，所有插件过同一份三层检查。第一层 `pluginUpgradeSteps` 按词读段（空白只认 ASCII 的五个，引号外只认 ASCII），只放行行语句（`INSERT`、`UPDATE`、`DELETE`）和改表与索引的几种结构语句，`IF`、带库名的名字、`AS SELECT`、触发器、视图、`PRAGMA` 都拒。第二层在 SQLite 的授权回调里准备每一句（宿主借来 `rows`、`schema` 两个回调，即 storage 的 `nativeSqliteOwnerBoundary`、`nativeSqliteSchemaBoundary`），范围每句之后重算：当前的表减去开始时记下的平台与别的插件的表；行语句先不带回调 `EXPLAIN`，用到 `PLUGIN_UPGRADE_NONDETERMINISTIC_FUNCTIONS` 里的函数报 `upgrade_nondeterministic`。第三层在提交前比对：平台与别的插件在 `sqlite_schema` 里的行逐字不变，这个插件的对象与新版本声明一致（触发器逐字），最终范围的表没有 `AUTOINCREMENT`；`foreign_key_check` 查最终范围的每张表，行数只在 `reduces_rows` 点名的表上可以变少（改名的表带着行数走）。外键在事务外关、提交或回滚后打开并读回；开始范围上的触发器在第一段之前删、最后一段之后按声明建回。项目库的 `upgradePluginProjectTables` 最后改账本那一行的版本与表名，Home 库的 `upgradePluginHomeLibrary` 写 `PRAGMA user_version`；任何拒绝都整轮回滚、库原样不动，码是 `upgrade_out_of_scope`、`upgrade_nondeterministic`、`upgrade_failed`。`pluginProjectTablesVersion` 只读账本里的版本。安装和换版本共用 `assertPluginUpgradeSteps` 的声明检查。已装签名包以读取旧数据的校验、当前安装的授权和绑定主人通过提交。
  - 动作与场景的调用范围记开始的先后（`action-scope.ts` 的 `lastBegunPluginInvocation`）：动作里再调的动作、场景回调沿用外层那次的位置，后台作业沿用受理它的那次，删项目时「删除开始前就已开始的调用」才把它们都算进去（S-18）。
  - 插件拒绝时能说的话（第 113 批 C 批二，`plugin-refusal-door.ts`）：`pluginActionProvider` 与 `pluginSceneHandler` 是插件的门，处理器抛出的失败与动作、场景位置的不可用都过 `pluginRefusalDoor(词条前缀, 激活)`。门调用 contracts 的 `pluginMayNameTextKey(key, textPrefix)`，保留本插件前缀下的键和共用拒绝句。其他键连同 `text_args` 去掉，错误码、kind、details 与 message 原样传出。宿主处理缺少可信前缀的路由回答时省略此参数，只认共用句。宿主在门里替插件报的失败（ExtensionHost 的「插件没有回应」）用 `platformRefusal(error)` 登记，过门不剥；插件代码在扩展进程里拿不到这份登记。插件转抛宿主动作带键的失败会失去宿主的话，这是取舍。保留了本插件前缀下的键的失败，门同时记下是哪一份激活拒绝的（`refusingActivation(error)`，只在门里写、插件拿不到）；宿主动作出口凭它读那份激活自己的词包（local-host `pluginRefusalWords`），不从失败内容认主人。回归见 `tests/action-error-model.test.ts`。
  - 宿主构建拥有的插件（`owners.owns` 认出的定义对象）一律跟当前构建（用户 2026-10-08，[发布策略](../../docs/releases/POLICY.md)第 7 节做法 A）：已有安装（未卸载，同一 install_id 即同一插件 UUID）的记录与构建的清单不同，不论版本更高、更低还是同版本摘要不同，启动时都改成构建的清单（`version`、`publisher_id`、`manifest_digest`、`selected_entrypoint`、`grants`、`updated_at`；`recordToFollow`、`followHostBuild`），不看 `upgrade_compatibility`，不调 `validateUpgrade`。`install_id`、`installation_generation`、`state`、`installed_at`、`retain_private_data` 不变，私有数据留在这次安装上；部署环境和执行信任边界仍不能借启动改变。授权是安装即授权（用户 2026-11-28；[发布策略](../../docs/releases/POLICY.md)第 7.8 节）：全新安装与每次跟随都持有构建清单声明的全部（`hostBuildGrants`），不论调用者传什么 `grants`；记录持有的与之不同（例如测试经 `runtime.grant` 收窄过）时下次启动跟随恢复。没有给本人逐项开关的入口，`runtime.grant` 只给宿主内部与测试用。Supervisor 对这类条目不恢复任何存档发行物（`directlyUsable` 恒为真），`upgradeCandidates` 不列它们；当前构建的发行物照旧存档，记录自己的（版本，摘要）在表里总有一行。宿主构建不拥有的插件规则不变：版本更低、更高但没有声明来源、同版本不同摘要仍拒绝，Supervisor 仍恢复存档发行物；已卸载的记录不在此列，重装仍走保留数据的规则（`keptDataRefusal`）。
  - `stop()` 在返回 Promise 前撤销当前 activation 的 grant 与动作注册，再按原生命周期队列调用清理 hook；调用者不必等待清理完成，迟到的模型文字和结果就已无权交付。被它打断、仍在进行的启动或恢复（插件代码在这期间碰到已撤销的授权而失败）算取消，不算崩溃：以 `plugin.state_invalid` 失败，不记 crashed、不加 `recovery_count`，被打断的解除隔离把隔离原样恢复；排着的停止随后照常处理记录。回归见 `tests/plugin-lifecycle-states.test.ts` 的 RAC-1465～RAC-1469。
  - `services.model`（W3-06 E）：`createPluginModelClient` 只在 Manifest 声明 `model:invoke` 或只读的 `model:read`的插件上由宿主建出来（宿主构建的与 ExtensionHost 里的代码包同一条）。`choices()` 与 `availability()` 认二者之一（既声明又持有），两样都不持时 `choices()` 抛 `plugin.grant_denied`、`availability()` 答 `actions.plugin_permission`；`complete()` 只认 `model:invoke`。`pluginActionProvider` 给每个动作处理器包一层 `runInPluginAction`（`AsyncLocalStorage`），记下正在执行的安装、动作声明和这次调用的 `ActionExecutionContext`；`complete` 只认这份记录，插件不传调用上下文。放行条件：记录属于本安装、动作声明含 `model:invoke` 且 `scheduling: "concurrent"`、实例在运行且安装持有授权、这次调用的 `beforeEffect()` 通过，之后才查指令（只收本插件自己的 `InstructedPrompt`，`system` 也是）和请求格式（超时与输出 token 照插件给的用、不设上限，不给就由宿主按所选模型的窗口派生，只按 JS 定时器 2^31-1 毫秒夹紧；格式不对答 `plugin.model_request_invalid`）；调用者本身不另问 `model:invoke`（第 113 批 P3 计费第 13 行：网关按动作声明向本人、Agent 与客户端核，同域插件按默认放行；图片服务与 `agent:run` 同理）；模型返回后同样的授权再问一遍才把结果交出去，所以动作返回之后（`actions.expired`）、取消、撤权、停用的调用拿不到结果。拒绝码都是 `plugin.model_*`，用 `defineErrorCodes("plugin", …)` 声明（`pluginModelErrors`）。端口（`PluginModelPort`）只由宿主实现；这个包不依赖 agent-host，JSON 解码也由端口的 `decodeJson` 给。作用域记录是模块级状态：一个测试进程里要从同一处加载这个包（源码和构建各一份，记录互不可见）。
  - 场景回调由 `scene-provider.ts` 放进同一执行作用域，记录真实场景声明及读写用途；`currentPluginInvocation` 供服务和嵌套调用保存原调用者，`currentPluginAction` 仍只返回动作。只读场景不能经存储、事件、成果或嵌套调用写入，写回调结束后也不能留后台写入（`tests/security-invariants-plugin-scenes.test.ts`）。
  - 模型选择（W5-01）：`availability(selection?)` 与请求的 `selection` 只接供应商/模型 ID；Runtime 在首次等待前校验并复制，Host 解析当前已配置模型。明确选择失败不改用默认；`plugin.model_selection_invalid` 表示缺少或无效的 ID 形状，配置不可用仍按 Host 原错误返回。
  - 进程内代码只给宿主构建拥有的代码（BL-588，S-75 ⑥，[设计](../../specs/archive/repository-anti-corruption/slices/bl588-non-host-trust-in-host-process.md)）：宿主构建不拥有的 `execution: "host"` 定义装不上，也启动不了（`plugin.in_process_denied`，在 `install-identity.ts` 的 `assertInstallIdentity`，安装与每次启动、恢复前都经它；计入 `isIdentityFailure`，不重复恢复）。例外只有构造选项 `inProcess.admit` 里的那些定义对象，按对象身份、由宿主代码给；没给这个选项的 Runtime 不查（只有测试里的裸 Runtime），所以宿主里每处 `new PluginRuntime(` 与 `createPluginPlatform(` 都要点名它（门禁 `tests/plugin-in-process-call-sites.test.ts`）。它不进 contracts 与插件 SDK。
  - 呈现声明先通过宿主注入的完整目录检查再安装、跟随构建或换版；缺少可信检查端口直接拒绝。严格相同的已装发行物只在重挂时免外部引用存在性检查。失败换版中的原发行物恢复还要在锁内重查原安装归属，范围见[呈现组合 §14.4](../../specs/surface-composition/spec.md)。回归：`tests/security-invariants-surface-installation.test.ts`。
  - 同意由安装记录和本人操作决定。Manifest 里要同意的声明（默认连线、默认输入组）不让安装被拒：`install` 的 `consents` 写进同意账本（`consent-ledger.ts`，表 `plugin_consents` 是 Home 级，由宿主放进 Home Runtime 库、经构造选项 `consents` 给进来），宿主构建拥有的代码由宿主代为同意（`host_build`），其余只认人给的同意（`user`）；撤回写 `revoked_at`，不改写不删除，宿主下一次启动不会让已撤回的同意复活。
  - 卸载仅对当前进程的活实例执行 stop；冷安装无需加载代码。先撤销激活并保存卸载状态，再调用幂等的宿主清理；无论清理成功或抛错，都释放该插件 UUID 下的已加载实现。清理失败仍原样抛出宿主错误，再次卸载继续实际清理，不重写卸载记录和数据保留选择、不恢复权限或再次 stop。有待完成的宿主清理，或选择删除数据但仍持有主人目录时，重装以 `plugin.uninstall_cleanup_pending` 拒绝。须重试卸载并释放目录。其他正在进行的卸载仍以 `plugin.state_invalid` 拒绝重装。失败不阻断后续排队操作，旧操作完成只释放自己的队尾标记，后续队尾仍保护未结束的队列。运行中仍拒绝重复注册。回归见 `tests/plugin-methods-runtime.test.ts`（RAC-196-U1）、`tests/plugin-lifecycle-states.test.ts`（RAC-196-U2～U4、RAC-357-U1）与 `tests/security-invariants-sandbox-owner-files.test.ts`（RAC-357-U1，真实项目/Home 链接拒绝及重试）。
  - 已完成卸载且上次不留私有数据的安装，重装前同步重清：现有输入与 grant 清单合法性检查通过后，`keptDataDiscarded` 在注册定义、生成世代和保存新安装前完成主人文件及 KV owner 的清理。缺同步能力或 KV owner 端口以 `plugin.state_invalid` 拒绝，现有 `ActionError` 原样，普通宿主失败以 `plugin.executor_failed` 拒绝；原卸载记录不变，没有新安装行或注册定义。路径拒绝前文件/KV均不删；后一步故障可留下部分删除进度，重试幂等补完。Project 组合传入 `deleteInstallationData`，Home 复用已有 storage，Native 无外部清理 hook 时仍可重装。旧保留数据并明确 `discard_kept_data` 的通知仍在新安装保存后，外部 KV 处理与回滚不变。真实文件/KV、同对象/新对象、跨重启、缺端口与真实 KV 删除失败的回归均为上述两文件的 RAC-357-U1。
  - 条件写入是单 key CAS（`expected: null` 表示仅在不存在时创建），不是多 key 事务。
  - Host 不提供原子方法时，需要原子更新的插件必须明确拒绝，不能用先读后写冒充。
  - 路由器自己的拒绝答平台的码和动作层已有的句子（W3-02-C）：没有路由要的权限 `actions.forbidden`（403），本项目没有启用该插件 `actions.plugin_disabled`（403），插件未运行 `actions.plugin_unavailable`（503），声明了路由却没有处理器 `actions.execution_failed`（500，插件自身的错）；响应体是 `{ error, code }`。状态由 SDK 的 `actionErrorResponse` 按 kind 给，路由器不写状态数字。
  - 内部 route 可携带可信 `execution`（signal/beforeEffect）保留原调用控制；HTTP 适配器不得从参数或 JSON body 构造它，actor 名称不授予内部调用权。
  - 在途调用跟着激活走（C-09，第 113 批 N 线）：动作处理器与可写的场景回调拿到的 `signal` 同时跟着调用方和这次激活（`action-scope.ts` 的 `beginPluginActivation`/`pluginCallSignal`）。这个信号在调用开始时取定、记在调用范围的 `signal` 上，平台服务、写前核对与插件再发起的调用都问它、不问 `caller.signal`；调用范围的 `caller` 始终是调度方交来的那个对象本身、不复制（宿主与内核按这个对象认一次调用，如本人决定的预留），只有交给处理器的视图是带新信号的副本（`pluginCallCaller`）。激活被撤（停用、卸载、Home 或项目关闭、启动失败收回）时，它在途的调用立即以 `actions.plugin_unavailable` 中止；本人撤掉插件的某项授权时，宿主（`apps/local-host/src/permission-host.ts` 订阅 `onRevoked`）调 `abortPluginActivationCalls`，该插件所有激活在途的调用以 `plugin.grant_denied` 中止，实例照常运行，之后的调用按当时的授权重核。中止之后的写入照旧由写前核对拒绝。只读场景回调（目录遍历每个场景一次）只带调用方的信号。回归见 `tests/security-invariants-plugin-callback-context.test.ts`。
  - 事件发布检查项目和当前安装，发布 client 绑定 activation，旧 client 在重启后仍失效。订阅游标绑定 install_id 与安装世代，重装不能继承旧订阅的进度；未绑定身份的旧游标只保留为历史，新订阅从当前日志尾开始。
  - 事件处理器收到自己的安装身份、signal 和 beforeEffect；异步等待后先检查再产生副作用。先持久写 delivering，确认时复查实例/版本/订阅；中断后的未知处理隔离，不自动重放，尚未派出的启动失败可以恢复。关闭数据库前 await events.close()。
  - 隔离事件由 Host 管理入口读取和明确 retry/skip，插件 clients 没有恢复方法。确认绑定所见事件、游标 revision、安装世代和代码版本；只推进当前事件，决定与 actor/依据历史同事务保存，重装和过期确认拒绝。恢复不授予权限，实际重试仍走原订阅检查。
  - 输入图仅投递可用且未归档的固定版本；`onUpstreamReady` 的 `beforeEffect` 在异步等待后复查输入和当前执行实例。输入通知用于刷新投影，不用于一次性业务命令。激活新实例时撤销旧上下文并重新计算当前输入；关闭时先取消并结束输入协调，再关闭数据库。
  - 固定成果输入优先于普通输出线；状态、引用和连线展示共用同一版的解析规则，缺失、不可读或归档时不改读最新版本。成果输入须在 Manifest 的 `artifacts.consumes` 声明；SDK 的输入状态、引用和正文每次检查当前读取授权，正文仍走成果 client 的权限与类型校验。回归见 [plugin-fixed-input-sdk.test.ts](../../tests/plugin-fixed-input-sdk.test.ts)。
- 项目库离线检查：`inspectPluginProjectDatabase` 复用正常打开的现有 row 校验，只读核 UUID、库结构版本和数据库对象；`inspectPluginProjectDatabaseSet` 复用原安装/发行声明读取与 Manifest parser 核完整 owner 集合，不初始化库或运行插件。
- 改动后必跑：`node scripts/run-tests.mjs tests/security-invariants-state-machine-declarations.test.ts tests/security-invariants-plugin-materials.test.ts tests/plugin-runtime-integration.test.ts tests/plugin-private-storage.test.ts tests/plugin-upgrades.test.ts tests/plugin-host-executor.test.ts tests/plugin-events.test.ts tests/plugin-platform-composition.test.ts tests/plugin-event-recovery.test.ts tests/plugin-release-artifact.test.ts tests/plugin-lifecycle-states.test.ts tests/bundled-plugin-grants.test.ts tests/runtime-provider-identity.test.ts tests/plugin-declaration-rules.test.ts tests/action-artifact-references.test.ts tests/plugin-declarative-mounting.test.ts tests/plugin-model-service.test.ts tests/plugin-model-selection.test.ts tests/plugin-project-database-ledger.test.ts tests/security-invariants-plugin-project-database.test.ts tests/security-invariants-plugin-background.test.ts tests/security-invariants-activation-jobs.test.ts tests/plugin-upgrade-steps.test.ts tests/security-invariants-plugin-upgrade-steps.test.ts` Home 装配/服务改动另跑：`node scripts/run-tests.mjs tests/home-plugin-platform.test.ts tests/home-plugin-private-store.test.ts tests/home-plugin-model-lifecycle.test.ts tests/home-store-baselines.test.ts tests/issue-home-runtime.test.ts tests/local-web-actions.test.ts`。
- 相关手册：[docs/platform/PLUGIN-PLATFORM.md](../../docs/platform/PLUGIN-PLATFORM.md)、[skills/molis-plugin-dev/host.md](../../skills/molis-plugin-dev/host.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

`services.background` 只在定义声明 `background_job` 或 Manifest `background.jobs` 时由 Host 提供，与模型是否配置、平台是否有 Home 无关；只能由本安装仍活跃的并发 command 受理。捕获 Kernel 保留的原注册与权限后，使用既有 `createExecutionLifetime` 建立一次有限执行；模型通过 `runInPluginAction` 读到这个新控制，原处理器的控制仍按时结束。两个执行器先关闭所有后台执行，再等待插件清理；撤权后的成功、失败都不能写业务事实，停止后不重放。公开回归：`tests/security-invariants-plugin-background.test.ts`、`tests/plugin-model-service.test.ts`。

`keep(job, work)` 保留随激活存活的作业（PG-038，`docs/system/SECURITY-INVARIANTS.md` S-52）：只认 Manifest `background.jobs` 声明的作业，只在三处登记——本安装的命令通过了最后一次授权检查之后（`markPluginActionChecked`：动作自己的 `beforeEffect()` 返回、`assertPluginActionCurrent` 核过一次写入、宿主记下一个返回了的命令），登记时 `assertCapturedPluginActionCurrent` 再同步核一次原调用；激活的 `start()` 返回之前（Host 给的 `starting` 窗口）；同一激活的另一个作业里（`runInPluginJob` 的作用域，登记时同样核作业自己还在跑）。作业的调用者是安装自己（宿主给的 actor、`plugin` 受众、调用记录里自己的编号），不带原调用者；每次写与每个激活共用的 200 ms 定时器上同步重核运行状态、激活、Host 读到的安装记录与权限，停了就中止，之后经平台服务的写一律拒。`createPluginBackgroundClient` 的 `stopProject`（删项目）与 `stopProjectJobs`（关项目）停那个项目里的作业，`close()` 随激活停全部。公开回归：`tests/security-invariants-activation-jobs.test.ts`。

`createPluginOwnerFilesClient` 绑定现有安装 gate 与真实 `currentPluginAction`，不另建实例寿命或关闭协议。读取检查读权限；`write` 等待原 `beforeEffect()` 后，每个同步原语重查写权限、原 caller 与取消。返回、抛错和异步回调都会撤销 writer。初始化入口只由可信 Host 调用，代码包、项目与升级预检不提供此服务；IO 端口没有授权判断。改动后运行 `tests/security-invariants-plugin-owner-files.test.ts`、`tests/security-invariants-plugin-owner-files-registration.test.ts`、`tests/security-invariants-plugin-owner-files-lifecycle.test.ts`。

`createPluginProjectsClient` 只回答调用方传入 id 的存在布尔，限制 200 个且不列举目录；返回前重查激活与当前 grant。所有插件共用该客户端；可选权限经本人设置入口交给实际安装的 Runtime，停用后恢复仅保存 grant，不自动启动。回归见 `tests/security-invariants-plugin-projects.test.ts`。

## 进一步阅读

- [职责与接入说明](../../docs/platform/PLUGIN-DEVELOPMENT.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。

模型原图服务在首次等待前检查并复制字节（只查每张有字节、名称是文字，不设张数与大小上限）。`validateResult()` 同步复核原动作 scope、存活授权、安装及 Host 的原模型快照；成功、普通推理失败与 JSON 解码失败都保留同次执行事实，取消、撤权或过期后不能据此记业务失败。只读 `choices()` 检查安装与模型 grant，不递归调用会重算可用性的完整动作授权。回归见 `tests/security-invariants-plugin-model-materials.test.ts`。

生图服务（Home 实例与装在项目里的实例都有，第 109 批起）由 `image-generation.ts` 核对可信声明、当前实例、动作权限与执行范围。只读 inspect 供可用性判断，不递归进入完整动作可用性。Manifest 自报的 `settings_entries.model_configuration` 已随最后一个主人 Jelly 退役。派出前复核 `expected_revision`，图片结果携带派出时的修订号。交付和业务写入复查 `beforeEffect`、同步授权、当前可用性与原绑定的 `authorization_id`。改名保留本次生成，撤销和停用使本次生成失去写入资格。改这些路径加跑 `tests/plugin-image-generation.test.ts`、`tests/images-service.test.ts`、`tests/home-plugin-platform.test.ts`。见[插件开发手册](../../docs/platform/PLUGIN-DEVELOPMENT.md#生图与项目清理)。

项目关闭与删除（D0039）：激活作业取消后，句柄 done 可以先拒绝；Runtime 另跟踪真实 work，并由宿主停止项目的返回值等到它收尾，再释放数据。等待只覆盖目标项目，不改变单次 bounded background start 的取消语义。

## 账号服务与 `connections:use`

`services.connections` 只给 Manifest 同时声明了 `connections:use` 和 `connections.slots` 的插件（S-57）。只声明 `connections:use`、不写槽的插件照常加载（第 113 批 #2627，统筹 12-05 裁定，决定 70 不干涉原则）：它表示本人一次同意，插件引发的事（来源拉取，或插件自己页面转交、被调动作写了 `connections:use` 的调用，S-15）可以用到本人连接的账号；这样的插件拿不到 `services.connections`。

## 选中资料的派发边界

资料 state 的 retained current 每次进入原实例/动作的同步只读 scope；不能写入、开后台任务或保留回调权限。Host capture 接收器不交插件，只提供 Kernel 的一次 provideSubjectState。

Image providers choose prompt and setting lengths for their own actions. The shared generation port validates the protocol and connection, enforces the calling action’s authority, and rechecks the connection revision after the response.

The installed publisher chooses its event payload. The bus validates the declared event and isolates its serialized JSON for every subscriber. Delivery remains scoped to the authorized installation and its cursor.
