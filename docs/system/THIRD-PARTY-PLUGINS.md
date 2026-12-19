# 第三方插件：安装与运行模型

状态：本地包导入、安装预览、确认替换、统一 `ExtensionHost` 沙箱执行（macOS + Linux）和设置页入口已实现。远程市场目录属于独立规划。

由来：最初为「用户自行安装插件」给出方案，现已按第 1 节落地为官方与外部插件完全同构的运行模型；运行期签名信任分级与插件版本号已由决定 70 废除（第 4 节）。

## 白话说明

作者用 `plugin-cli` 生成分发包，或由插件创作台产出同构代码包。本人从插件设置、CLI 或工作台安装单确认首次安装和内容替换。官方内置、自造、创作台与外部代码包全部跑在统一的 `ExtensionHost` 扩展进程（`execution: "sandbox"`）里，并受统一权限服务（`home/home.db`）约束。

## 1. 现行已实现与仍在规划中的部分

**已实现（生产能力）**：

- **`tooling/plugin-cli` 四命令**：仅提供 `create`、`dev`、`pack` 与 `install`（`tooling/plugin-cli/src/cli.ts`；不再设独立的 `validate`、`sign`、`pack-content` 或 `pack-bundled` 命令，校验随 `pack` 一并完成并输出非阻断建议）。打包拒绝符号链接、越界路径与超限包，不执行 glob 或 npm lifecycle scripts（`package-files.ts`）。
- **唯一 UUID 身份与统一权限落账**：安装按插件 UUID 登记在 `<Home>/home/home.db` 的 `plugin_runtime_installs` 表（不再有独立 `plugin-runtime.db`、`plugin_publishers` 或项目库安装表）。本人对声明的同意与长期授权全部收口至 `<Home>/home/home.db` 的统一权限服务 `permission_grants`（`plugin:consent:*` 等）；**卸载与重装绝不清理已授予的长期权限**，同 UUID 重装平滑续用。
- **安装、替换与个人空间开放**：安装与修复经 `apps/local-host/src/plugin-install-service.ts`。外壳展示权限、范围及将要替换的包，并把选择交给常驻 Host。带代码的外部包同样支持装入个人空间（`projects/personal/`，与普通项目同构），个人空间安装确认单显式提示「会在你所有项目里运行」。
- **统一 `ExtensionHost` 沙箱执行（macOS + Linux）**：官方内置插件、自造插件、创作台生成包与外部代码包（`manifest.json`、`index.mjs`、可选 `client.mjs` 与 `client.css`、`locales/`、`prompts/`、`skills/`）全部运行在唯一的 `ExtensionHost` 进程中，采用统一 `execution: "sandbox"`、每个插件一个 worker（`apps/local-host/src/extension-host/`）：
  - **macOS (`darwin`)**：Seatbelt `sandbox-exec` + Node `--permission` + `--no-addons` + 空环境（双重隔离）。
  - **Linux (`linux`)**：外层隔离（每一档都用 `bwrap --unshare-net`，2026-12-12 起不再接受 `unshare -rn`；`local:files` 档强制要求 `bwrap` 遮罩凭据目录、Home 与具体真实 `.env`）+ Node `--permission` + `--no-addons` + 空环境，缺隔离工具一律 fail-closed（`extension_host.runtime_unavailable`）。
  - **其他平台（如 `win32`）**：fail-closed 拒绝启动（`extension_host.unsupported_platform`）。
  - 页面经 `srcdoc` iframe 载入插件自己的 `client.mjs` 与 `client.css`，都从它安装的包按带钥匙的确切地址供给（预装的与本人装的同一条路，129-6 ④a），CSP 只按确切路径放行这两样，样式取的图片仅限 `data:`、`blob:` 与宿主自己的 `/assets/`，字体仅限 `/assets/`，`@import` 仅限 `/assets/` 与这份样式自己的确切路径（`C-04`）；存储统一经 `databases.partition` 落 `<partition>/libraries/<plugin_uuid>.db`（WAL），跨宿主服务调用经隔离通道并守 `beforeEffect()`（`C-09`）。
- **单次确认、长期有效授权（#9）**：外部插件与内置插件执行同一套规则，零按来源或官方标识的权限特权分支。需要直接使用本机文件/网络（`local_access`）、终端（`terminal:run` / `local-tools:read`）、Git（`vcs:run`）、装入个人空间或端口默认接线（`ports.inputs[].default_source` / `ports.input_groups[].default`）时，均在安装确认单以白话单行说明并征得本人一次同意；同意后默认长期有效（跨会话、重启、升级与同 UUID 重装均不失效），随时可在设置页手动撤销并即时止写（`C-09`）；`C-03`/`C-04`/`C-06`/`C-08` 永不放松。
- **无版本号替换与前代迁移**：插件彻底去除版本号与升级兼容声明。同一 UUID、相同内容重装不问；内容不同经本人预览确认后替换，若 `databases` 声明变化则拒绝替换，须作为新插件（新 UUID）安装，并可声明 `supersedes` 在本人同意后经只读 `services.predecessor` 迁移旧数据。
- **本机开发试跑例外**：`molis-work plugin dev` 仅用于隔离开发目录试跑，由 Runtime 的 `inProcess.admit` 守住极少数进程内例外（仅限开发目录刚加载的那一个与测试夹具，按对象身份放行，其余进程内请求一律 `plugin.in_process_denied`）。
- **随应用附带的分发包**：由应用清单中的官方 UUID 与内容摘要认出（仅用于展示层可选官方标签，运行期零来源分支）。

**仍在规划中（尚未实现）**：

- **远程目录索引与官方上架审核**：插件市场目前展示内置目录与本地已装包；独立远程插件市场与签名/审核服务按 `BL-058` 后续规划，不进本机运行期。
- **Windows 原生隔离沙箱**：Windows（`win32`）的 AppContainer / Job Object 隔离属后续跨端规划（当前 `win32` 按 `extension_host.unsupported_platform` 明确拒绝）。

## 2. 原则

1. **插件代码一律隔离于 `ExtensionHost`（`execution: "sandbox"`）与 `srcdoc` iframe。** 内置与外部插件共享同一套隔离执行模型，业务代码不进持有密钥与写权的宿主主进程，也不直接进宿主浏览器页面（仅 `molis-work plugin dev` 与测试夹具走宿主显式放行的 `inProcess.admit` 例外，S-75 ⑥）。
2. **身份 = 唯一插件 UUID。** 同一 UUID 同一份内容重装不问；内容不同由本人确认替换，替换前写明作者文字变化与接手的数据、授权和连接。不同 UUID 的插件可以同名。能力发现向模型返回全部候选的 UUID、显示名、摘要和能力。官方标签只在界面显示。
3. **行为即授权、长期有效、可随时撤销。** 安装时逐项用白话展示权限与原因（支持随包 `ui.locales` 三语词包与 `permissions[].reason_text`、`read_groups[].title_text/description_text`、`actions[].action.title_text/description_text`），本人确认即落账为长期授权；同一分区内已启用插件跨能力调用按 `scope_default` 默认放行（外部私人账号 Feed 条目除外，须显式声明 Feed 读取权限）；随时可手动撤销且立即止写（`C-09`）。
4. **一个 Home 一个执行进程。** 命令行 `molis-work plugin install` 不自己安装，一律转发给常驻宿主执行。
5. **不静默替换、不静默扩权。** 同一 UUID 换内容只在本人看过预览并确认后发生；新增权限、外部连接或默认连线变更必须在预览中显式标出并征得同意。

## 3. 安装命令与流程

运行 `molis-work plugin install <源码目录或 bundle.json> [<project-id>]`（支持传 `personal` 装入个人空间），常驻 Host 通过同一安装服务一步完成校验、预览确认与激活。界面从设置页「安装插件包」或原处安装单执行同一路径。

## 4. 包内容、替换与唯一身份边界

插件 UUID 标识安装。Host 校验清单副本、包内路径、入口、语言文件与声明资源，安装记录（`<Home>/home/home.db` 的 `plugin_runtime_installs`）保存经本人确认的整包摘要 `package_digest`。运行期与安装期**零发布者签名校验、零信任分级、零版本号**；包内作者字段仅为展示文字（来源仅分三态：你做的 / Molis Work 自带 / 从安装包装的，作者名仅作次要说明不升徽章）。

### 4.1 宿主保留身份边界（S-34 / S-75）

安装只有一条路：取证校验、预览、本人确认、安装、启动，无按来源或官方标识的行为分支。宿主仅保护其随应用预装的标识不被外部包冒用（`PluginOwners.preinstalled`，按发行版预装清单里的 UUID 与包摘要判断）：

| 维度 | 宿主随应用自带插件 | 外部包 / 自造 / 创作台产物 |
| --- | --- | --- |
| 身份与保留前缀 | 使用随应用登记的官方 UUID；仅展示层带官方徽章 | 不得占用随应用登记的官方 UUID、`system.` 前缀、他人默认规则键或保留词条前缀（`plugin.id_namespace_conflict` / `plugin.rule_key_reserved`，S-75、S-reserved-host-prefix） |
| 执行模型 | 统一 `ExtensionHost`（`execution: "sandbox"`） | 同左，统一 `ExtensionHost`（`execution: "sandbox"`）；仅 `plugin dev` 与测试夹具走 `inProcess.admit` 例外 |
| 首次确认与特殊能力 | 随应用自带清单默认同意 | 本人在安装确认单一次同意（含 `local_access`、`terminal:run`、`vcs:run`、个人空间「会在你所有项目里运行」提示与端口默认连线），同意后长期有效、可随时撤销 |
| 动作提供方身份 | 裸 `plugin_id`（`resolveActionProviderId`） | 同左，裸 `plugin_id` |

Manifest 中会改变跨插件默认接线的两类声明，在安装预览里单列征得本人一次同意：

| 声明 | 同意的是什么 |
| --- | --- |
| `ports.inputs[].default_source` | 默认连线记录来源插件 UUID 与端口，其他插件不能私自接管 |
| `ports.input_groups[].default` | 默认采用该组输入 |

同意记录统一落入 `<Home>/home/home.db` 的统一权限服务 `permission_grants`（由 `horizontal/permissions` 拥有，原 `plugin-runtime/plugin-runtime.db` 与 `plugin_publishers` 已删除，见 [HOME-DATA.md](HOME-DATA.md) §3.2）。声明变更须重新确认；本人可随时在设置页撤销，撤销即时生效且不再认可旧同意（`C-09`）。

### 4.2 状态机元数据

`state_machines` 为按需自愿申报（仅对存在多方协作或防越权流转的对象按需声明，简单模型可省略）。校验与打包只读静态声明并计入 Manifest 摘要；安装预演展示与状态机运行边界见 [PLUGIN-PLATFORM.md](../platform/PLUGIN-PLATFORM.md#状态机声明)。

## 5. 隔离边界

- **统一 `execution: "sandbox"`**：官方内置、创作台生成与外部代码包全部跑在唯一的 `ExtensionHost` 进程（`apps/local-host/src/extension-host/`），每个插件独立 worker，不再保留「内置跑宿主进程内、外装跑沙箱」的双轨分支。
- **进程与页面边界（`S-extension-host-isolation`）**：`index.mjs` 在 `ExtensionHost` 的 worker 里启动，按 Manifest 登记动作、视图与声明；`client.mjs` 在 `srcdoc` iframe 内载入。存储、网络、模型与跨插件动作全部经由宿主隔离通道，每次调用复核调用方、统一权限服务与 `beforeEffect()`（`C-09`）。插件代码不得在宿主主进程执行、不得私自写盘或越权读代码根之外的文件、不得绕过 `services.connections` 触发 SSRF（`C-04`）、不得在 `srcdoc` 帧内载入他插件代码或任意内联脚本（`C-05`）。
- **平台支持**：macOS（Seatbelt `sandbox-exec` + Node `--permission`）与 Linux（`bwrap` 外层隔离 + Node `--permission`，缺工具 fail-closed `extension_host.runtime_unavailable`）均运行同一单 `ExtensionHost` 进程；其他未支持平台（如 Windows）按 `extension_host.unsupported_platform` 拒绝启动。
- **`methods`（技能）与 `agent` 提示词**：外部包声明的 `methods`（`skills/<id>/SKILL.md`）与内置插件走同一条注册、冻结与撤销路径，彻底去除技能版本号与业务条数硬顶（仅保留 `[L5]` 物理/DoS 防护）。
- **服务和来源**。同一代码包可同时声明 `connection_services`、`integrations` 和 `actions`，启动时返回 `sources[integration_id]` 与动作处理器。账号来源通过本次拉取的 `control.account` 请求已授权的地址，凭据由宿主附加。随应用提供的插件和服务 ID 保留，安装包的连接固定到原声明方。

## 6. 市场入口与未来演进

- **当前**：内置目录展示随应用附带的插件；本机自造、创作台产物与外部包通过本地侧载 / 设置页「安装插件包」 / `molis-work plugin install` 安装。
- **未来独立市场服务（`BL-058`）**：远端市场索引、上架审核与发行签名属于未来独立市场服务，经外层包信封接入，不改变本机运行期的零签名、UUID 唯一身份与统一权限模型。

## 7. 落点与状态

| 能力 | 位置 | 状态 |
| --- | --- | --- |
| 四命令 CLI（`create` / `dev` / `pack` / `install`） | `tooling/plugin-cli/src/cli.ts`、`apps/desktop/launchers/cli/main.ts` | 已实现（`dev`/`install` 转发给常驻宿主） |
| 安装与替换服务 | `apps/local-host/src/plugin-install-service.ts`、`plugin-install-composition.ts` | 已实现（含个人空间安装与 `supersedes` 前代迁移授权） |
| 统一权限与同意存储 | `horizontal/permissions`（`<Home>/home/home.db` 的 `permission_grants`）+ `packages/plugin-runtime` | 已收口至 `home/home.db`（见 [HOME-DATA.md](HOME-DATA.md) §3.2） |
| 统一 `ExtensionHost` 执行与代码包装载 | `apps/local-host/src/extension-host/`、`installed-code-definition.ts`、`code-package.ts` | 已实现（macOS + Linux 统一 `execution: "sandbox"`） |
| 安装确认单、设置页「安装插件包」与原处安装单 | `apps/workbench/src/settings-plugins.ts`、`package-install-card.ts` | 已实现 |
| 远程市场目录与审核服务 | `BL-058` | 规划中（独立外部服务） |
| Windows 沙箱隔离与第三方自定义 `service_id` 接入 Feed | `apps/local-host/src/extension-host/launch.ts` / V-BASE-01 | 规划中 |
