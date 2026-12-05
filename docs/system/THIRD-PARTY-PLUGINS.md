# 第三方插件：安装方案

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：只守 `C-01..C-12` 硬安全底线与【不干涉原则】，全员插件统一为唯一 UUID、独立分区库、单扩展进程与按需懒加载 `srcdoc` iframe（零运行期签名与插件版本号），权限与跨能力同域默认放行收口至统一轻量权限服务（默认长期有效、卸载重装不清理），Plugin Studio 重塑为特化 Coding Agent。
> 本文中涉及Seatbelt 双轨宿主、`databases.project` / `databases.home`、休眠升级引擎、`tooling/versions.json` 及 380 条 `studio:replay` 的条款仅为过渡期现役记录，将于 `113-2`～`113-8` 随代码同步删改。

状态：本地包导入、安装预览、确认替换和设置页入口已实现。远程市场属于独立规划。

任务来源：`docs/prompts/repository-anti-corruption.md` §4.6「第三方插件」：用户自行安装插件的路径目前不存在，给出方案（安装命令、签名信任、市场入口、沙箱边界），不在本步实现。扩展点清单见 [EXTENSION-POINTS.md](EXTENSION-POINTS.md) 3.2，内置插件的迁移计划见 [RUNTIME-MIGRATION.md](RUNTIME-MIGRATION.md)。

## 白话说明

作者用 CLI 生成分发包。本人从插件设置、CLI 或工作台安装单确认首次安装和内容替换。代码包由 ExtensionHost 执行。

## 1. 现行已实现与仍在规划中的部分

**已实现（生产能力）**：

- `tooling/plugin-cli`：提供 `create`、`validate`、`pack`、`pack-content`、`pack-bundled`、`dev` 与 `install`（`tooling/plugin-cli/src/cli.ts`）。打包拒绝符号链接、越界路径与超限包，不执行 glob 或生命周期脚本（`package-files.ts`）。
- 安装按插件 UUID 登记。Home 级 `plugin_consents` 记录本人对声明的同意。
- 安装与修复经 `apps/local-host/src/plugin-install-service.ts`。外壳展示权限、范围及将要替换的包，并把选择交给常驻 Host。
- 执行与同等合同（第 113 批 X-2a）：装好的包是代码包（`manifest.json`、`index.mjs`、可选 `client.mjs` 与 `locales/`），和内置插件跑在同一个 ExtensionHost 进程里，每个插件一个 worker（`apps/local-host/src/extension-host/`）：进程只读代码根，不能写文件、起程序、直接联网，联网只经 `services.connections`，存储只经宿主服务（S-extension-host-isolation）；页面是 `srcdoc` 帧载入的 `client.mjs`，帧的策略只放行这个插件自己的页面代码。官方、自造、创作台与外装插件用同一套 Manifest 声明（`resume_summary`、`placement_relation`、`settings_entries`、`memory_scene`、`state_machines`、多语言 `ui.locales` 等），没有按来源的分支。
- 升级兼容声明与本机开发：`upgrade_compatibility.compatible_from_versions` / `migratable_from_versions` 支持显式确认换版；`molis-work plugin dev --allow-unsigned-development` 仅用于隔离开发目录试跑，由 Runtime 的 `inProcess.admit` 守住唯一进程内例外（宿主构建不拥有的其余进程内代码一律被 `plugin.in_process_denied` 拒绝）。
- 随应用附带的分发包由应用目录中的 UUID 与内容摘要认出，也通过普通安装预览。

**仍在规划中（尚未实现）**：

- **远程目录索引与官方上架审核**：插件市场目前展示内置目录与本地已装包；远程签名目录索引与官方审核流程按 `BL-058` 后续规划。
- **非 macOS 平台**：装进来的代码包跑在 ExtensionHost 里，它现在只在 macOS 上启动（外层再套一层 Seatbelt）；别的系统上宿主不启动它，代码包不运行（`extension_host.unsupported_platform`，S-extension-host-isolation），跨平台属 C 端计划。
- **完整第三方轮询集成（自定义 `service_id` 接入 Feed）**：第三方集成包声明自定义 `service_id` 尚不能直接接入 Feed 账号来源（见 [EXTENSION-POINTS.md](EXTENSION-POINTS.md) §3.3 V-BASE-01）。

## 2. 原则

1. **第三方代码不进宿主进程，也不进浏览器页面。** 宿主进程里执行（`execution: "host"`）只留给随宿主编译的内置插件，由 Plugin Runtime 强制（BL-588，S-75 ⑥：宿主构建不拥有的代码配进程内定义被拒，例外只有开发目录刚加载的那一个和宿主收到的测试夹具，按对象身份由宿主代码放行）；第三方一律 `execution: "sandbox"`，界面由平台的 UI 目录画。
2. **身份 = 发布者密钥指纹 + `plugin_id`。** 密钥变了就是另一个插件（沿用 PLUGIN-PLATFORM.md §2）。
3. **权限 = Manifest 声明的上限 ∩ 用户逐项授予的。** 安装时用户看到每一项权限和它的理由（直白温和、无黑话；支持随包签名的多语言 `ui.locales`——`molis-work plugin create` 默认生成 `en`/`zh`/`ja` 三语词包与 `permissions[].reason_text`，现行公共合同同步支持可选 `permissions[].reason_text`、`read_groups[].title_text/description_text` 与 `actions[].action.title_text/description_text` 声明，与内置插件同等待遇）；没有「全部允许」。
4. **一个 Home 一个执行进程。** 命令行不自己安装，转给常驻宿主（`AGENTS.md` 硬约束）。
5. **不静默升级、不静默扩权。** 升级只在同一发布者、版本更高、授权不超出已授予范围时进行（沿用现有升级规则）；签名的包装进来的插件，新版本比旧版本多要的权限，由你在预览里看到并同意后才有，升级本身也是你点“安装”才发生（BL-623）。

## 3. 安装命令与流程

运行 `molis-work plugin install <bundle.json> <project-id>` 查看预览。加上 `--confirm` 后，常驻 Host 通过同一安装服务消费本人的预览并激活插件。界面从设置或原处安装单执行同样的操作。

## 4. 包内容与替换

插件 UUID 标识安装。Host 校验清单副本、包内路径、入口、语言文件与声明资源，安装记录保存经本人确认的整包摘要。同一 UUID 和相同内容复用现有安装。不同内容须由本人确认后替换。修复只接受和记录中摘要匹配的原包。作者文字供预览展示。

### 4.1 只问「这段代码是不是主人」（第 113 批 X-1a，决定 70）

安装只有一条路：取证据、预览、本人确认、安装、启动。没有信任等级，也不按来源、官方标识或插件名分支。唯一的问题是：这段代码是不是它所说之物的主人。宿主构建拥有它随发布带的 `plugin_uuid`、默认规则键与词条前缀，认的是宿主代码自己登记的那个定义对象（`PluginOwners.owns`，按对象身份，不看 Manifest、包字段、调用输入或存下的记录写什么，S-34）。

| | 宿主构建拥有的代码 | 其余代码（插件包、开发目录、创作台产物） |
| --- | --- | --- |
| 身份 | 它的 `plugin_uuid` 在宿主构建登记里，且定义对象就是登记的那个 | 不得占用宿主构建拥有的 `plugin_uuid`、`system.` 前缀、别人的默认规则键或词条前缀（`plugin.id_namespace_conflict`／`plugin.rule_key_reserved`，S-75、S-reserved-host-prefix） |
| 执行 | 宿主进程（`execution: "host"`） | 沙箱（`execution: "sandbox"`）；唯一的进程内例外是宿主代码逐个放行的定义对象（`inProcess.admit`：开发目录刚加载的那一个与测试夹具，S-75 ⑥） |
| 首次确认 | 不弹窗；宿主按声明代为同意并记账（`granted_by: "host_build"`） | 本人在预览里确认；权限逐项列出 |
| 默认连线、默认输入组 | 默认同意 | 必须显式同意 |
| 动作提供方身份 | `plugin_id` | 同左，裸 `plugin_id`（`resolveActionProviderId`，第 113 批 W1-f 起不分在哪里运行；别人占不了它，因为安装已拒绝占用宿主构建 `plugin_uuid` 的代码） |

「跑不跑沙箱」是这张表的结果：宿主构建不拥有的代码一律沙箱，安装前检查 Manifest 能不能映射到沙箱形态（第 5 节），映射不了的在安装时拒绝并说明（`plugin.declaration_invalid`），不降级成宿主进程。

Manifest 里有两类声明会改变这个插件在别处的效果，安装预览里单列，每一类单独同意或拒绝，宿主构建不拥有的代码都要显式同意：

| 声明 | 同意的是什么 |
| --- | --- |
| `ports.inputs[].default_source` | 默认连线记录来源插件 UUID 与端口。另一插件不能接管这条连线。 |
| `ports.input_groups[].default` | 默认用这一组输入 |

同意是同意账本（Home 级，Plugin Runtime 拥有）里的一行，带同意的人（`user` 或 `host_build`）和当时的 Manifest 摘要；声明变了就是新的一项，要新的同意。本人随时可以撤回：撤回只写 `revoked_at`，之后默认连线都不再认这一行，宿主也不会再为随它发布的插件代为同意。

用户没有采纳的另两种做法：

- **只认官方签名**：市场就是官方目录，没有侧载。最简单，但用户自己做的、同事之间传的插件装不上。
- **本步不开第三方路径**：把缺口记进 C 端计划（路线图 W1-21）。

受信表已落地在 Home 级 `plugin-runtime/plugin-runtime.db` 的 `plugin_publishers` 表（owner 是 `packages/plugin-runtime`，备份类别「必备份」，见 [HOME-DATA.md](HOME-DATA.md) §3.4），对所有项目生效；各项目的安装记录留在对应项目库的 `plugin_runtime_installs`。

### 状态机元数据

作者可在 Manifest 声明机器、版本、状态家族、初始态和终态。校验命令只读静态声明，插件包的 Manifest 摘要覆盖该字段。状态转换和持久数据遵循插件已有的执行及授权边界。阶段一可省略声明；安装预演的展示与创作台生成形态按[状态机路线](../../specs/state-machine-platform/spec.md#13-路线书去处与影响2026-11-08-已并入路线书)推进。

## 5. 隔离边界

- 装好的代码包记作 `execution: "sandbox"`（这个字段随内置插件搬进 ExtensionHost 在 X-2b 删掉）。安装服务在装入前检查，`host` 执行只接受宿主构建拥有的定义对象（`PluginOwners.owns`）与宿主代码逐个放行的例外（`inProcess.admit`）。
- **形态与内置插件相同**（第 113 批 X-2a）：包是代码包，`index.mjs` 在 ExtensionHost 的 worker 里起，按 Manifest 登记动作、视图与声明；`client.mjs` 是页面，在 `srcdoc` 帧里载入。网络、存储、模型、其他动作都只经宿主服务，每次调用复查调用方、授权和 `beforeEffect()`。
- 插件代码不能：在宿主进程里执行；写文件、起程序、直接联网；读代码根之外的文件或别的插件的私有存储；在自己的页面框里载入别的插件的页面代码或内联脚本（S-extension-host-isolation）。
- **`methods`**（2026-10-08 决定）：第三方 Manifest 声明的 `methods`（给其他 Agent 的方法）和内置插件一样登记：安装启动时登记，停用、卸载、升级时收回（切片 W4-02）。校验沿用 Manifest 的规则（`tools` 只能是业务工具），没有正文的方法不登记（`docs/platform/PLUGIN-DEVELOPMENT.md`「给其他 Agent 的方法」）。方法正文是文本不是代码，怎样随包携带由 W4-02 的设计定。
- `kind: "integration"`（轮询外部服务）与内置插件同一套 Manifest 声明；自定义 `service_id` 接入 Feed 见 V-BASE-01。
- **平台限制**：ExtensionHost 外层的 Seatbelt 只在 macOS 上有；别的系统上需要 ExtensionHost 的插件不启动（失败即关闭，`extension_host.unsupported_platform`）。

## 6. 市场入口

- 今天：市场卡片只来自内置目录；用户自己做的插件走创作台。
- 阶段一：本地文件侧载（第 3 节），不需要市场。
- 阶段二：目录索引。一个签名的 JSON：`plugin_id`、版本、包地址、sha256、发布者指纹、摘要。官方索引默认开启并由官方密钥签名；第三方索引需用户自己添加。安装仍走第 3 节的流程，索引只负责「找到包」。
- 审核：只有官方索引的上架要审核（BL-058）。侧载和第三方索引的条目在界面上标「未经官方审核」，并显示发布者指纹。

## 7. 落点与状态

| 能力 | 位置 | 状态 |
| --- | --- | --- |
| `install` 等 CLI 命令 | `tooling/plugin-cli/src/cli.ts`、`apps/desktop/launchers/cli/main.ts` | 已实现（仅转发给常驻宿主） |
| 安装服务 | `apps/local-host/src/plugin-install-service.ts`、`plugin-trust-actions.ts` | 已实现（预览、检查包内容、本人确认以及撤回同意） |
| 同意账本 | `packages/plugin-runtime` + `plugin-runtime/plugin-runtime.db`（`plugin_consents`） | 已实现并登记到 [HOME-DATA.md](HOME-DATA.md) |
| 已确认的包到插件定义 | `apps/local-host/src/installed-code-definition.ts`、`code-package.ts` | 已实现（代码包在 ExtensionHost 里起，与内置插件同一条路） |
| 确认对话框、「安装插件包」与原处安装单 | `apps/workbench/src/settings-plugins.ts` 等 | 已实现 |
| 远程目录索引与官方审核 | `BL-058` | 规划中 |
| 非 macOS 的外层进程隔离与完整轮询集成 | `apps/local-host/src/extension-host/launch.ts` | 规划中（非 macOS 当前失败即关闭，`extension_host.unsupported_platform`；自定义 `service_id` 接入 Feed 见 V-BASE-01） |

## 8. 历史切片与当前余项

| 切片 | 内容 | 当前状态 |
| --- | --- | --- |
| P-1 | 受信表与信任判定（端口、存储、撤销） | 随 T1 / T4 / T5 / T5b 落地；发布者表、信任等级与发布者撤销已由第 113 批 X-1a 删除 |
| P-2 | 安装服务与 `molis-work plugin install`（沙箱包与内容包） | 已随 T2 / T6 及第 44 / 47 批落地 |
| P-3 | 工作台确认对话框、设置页「安装插件包」与原处安装单 | 已随 T7 及第 47 批 47-1 落地 |
| P-4 | 远程目录索引与官方索引签名审核 | 待规划（`BL-058`） |
| P-5 | 跨平台沙箱与第三方自定义 `service_id` 轮询集成扩展 | 待规划（C 端跨平台计划 / V-BASE-01） |

## 9. 尚未定案的后续项

本地安装、整包内容核对、macOS Seatbelt 沙箱及设置页安装入口均已定案并落地；仍在后续阶段待决的只有两项：

1. **市场目录索引与官方审核**：官方签名索引何时上线、审核流程与运营规范（`BL-058`）。
2. **跨平台沙箱与完整第三方轮询集成**：非 macOS 平台的无 `sandbox-exec` 隔离方案，以及第三方自定义 `service_id` 接入 Feed 账号来源（V-BASE-01）。
