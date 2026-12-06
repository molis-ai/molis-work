# 版本与发布策略

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：只守 `C-01..C-12` 硬安全底线与【不干涉原则】，全员插件统一为唯一 UUID、独立分区库、单扩展进程与按需懒加载 `srcdoc` iframe（零运行期签名与插件版本号），权限与跨能力同域默认放行收口至统一轻量权限服务（默认长期有效、卸载重装不清理），Plugin Studio 重塑为特化 Coding Agent。
> 本文中涉及旧 Ed25519 发布者签名与 `plugin_publishers`、Seatbelt 双轨宿主、`databases.project` / `databases.home`、休眠升级引擎、`tooling/versions.json` 及 380 条 `studio:replay` 的条款仅为过渡期现役记录，将于 `113-2`～`113-8` 随代码同步删改。

状态：0.1.0 开发前阶段（2026-11-26 更新）。产品载体统一为 0.1.0（插件没有版本号，内置插件范围以 `plugins/native/*` 与构建后的 `BUILTIN_PLUGIN_CATALOG` 为准）；尚未对外发布，零存量外部用户、零旧 Home 保留、零数据迁移、零开发金样，全部持久化存储固定为干净 v1 基线（见 [检查清单第 3–4 节](CHECKLIST.md#3-各库版本表)）。原 [0.3.0 候选](v0.3.0.md)只作历史基线记录。

Molis Work 只有一个产品版本，每次发布都带发布说明、CHANGELOG 和一份发布前检查清单。根包、桌面端、Tauri 跟同一版本，插件没有版本号（内置插件按内容跟宿主构建，第 7 节），工作区包保持私有 0.0.0；这一编号归属沿用用户 2026-10-08 的决定（`specs/archive/repository-anti-corruption/spec.md` §1「版本与发布策略」），2026-11-02 定产品为 0.1.0。

- 每次发布做什么、按什么顺序：[CHECKLIST.md](CHECKLIST.md)。
- 改了什么：[CHANGELOG.md](CHANGELOG.md)（按版本）和 `v<版本>.md`（每个版本一篇发布说明）。
- 门禁：`node scripts/verify-release-versions.mjs`，CI 里跑（`.github/workflows/ci.yml` 的「Release versions agree」），构建 macOS 安装包前也跑（`apps/desktop/tooling/build-macos-release.sh`）；发布工作流（`.github/workflows/release-macos.yml`，现在只有手动触发）选 tag `v<版本>` 运行时再加 `--tag`。

## 发行配置

构建脚本、macOS 发行工作流和宿主使用同一份[发行配置](../../apps/local-host/src/release-profiles.json)。运行 `node tooling/release/profile.mjs --profile dev --check` 或将 `dev` 换成 `test`、`release`，查看缺项与重复配置。开发档沿用本机 Auth 与测试应用。随包插件按插件 UUID 与整包摘要登记，构建与发版都不读发布者密钥（决定 70）。发行档的缺项按[发行批](../../specs/post-anticorruption-roadmap/reference/release-batch.md)逐项接入。自有版本继续由版本表生成。

## 1. 一个产品版本和它的载体

产品只有一个版本，写在根 `package.json` 的 `version`。带它的另外四处是 `apps/desktop/src-tauri/` 的 `tauri.conf.json`、`Cargo.toml` 与 `Cargo.lock` 里的 `molis-work-desktop`，以及宿主代码里唯一的 `apps/local-host/src/product-version.ts` 的 `PRODUCT_VERSION`；发版 PR 同时改这五处，`node scripts/verify-release-versions.mjs` 核对它们一致、工作区包都是私有 `0.0.0`、当前版本有发布说明和 CHANGELOG 小节（CI 与 `release-macos.yml` 都跑，后者另核对 tag）。

动作、提示词、角色、方法、库与文件格式的版本号写在用它的地方，不再有中央版本表、生成步骤或「是否绕过版本表」的检查（`tooling/versions.json`、`scripts/generate-versions.mjs`、`scripts/gates/version-declarations.mjs`、`scripts/gates/initial-versions.mjs` 随第 113 批 `113-2` G1 退役，决定 70）。代码里的 `/* @version <key> */` 注释、Manifest 的 `schema_version`/`host_api_version` 与插件包格式号已在 `113` 波 1 机械窗口 W1-a 删除；插件、Skill、Character 与动作的版本号本身随 `113-5`/`113-6` 取消。

**信封前缀。** 信封前缀解封时按整串比较，升版本后旧密文打不开，所以要连同读取旧前缀一起设计。

本次候选是 0.1.0。各载体：

| 载体 | 位置 | 规则 | 谁核对 |
| --- | --- | --- | --- |
| 根包 | `package.json` | 产品版本的来源；发布核对从这里读产品版本 | 脚本 |
| 桌面端、Tauri | `apps/desktop/src-tauri/tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 里的 `molis-work-desktop` | 等于产品版本 | 脚本 |
| 写在代码里的一处 | `apps/local-host/src/product-version.ts` 的 `PRODUCT_VERSION`。宿主报出产品版本的每个地方都从它取，不另写一份：Feed 的 User-Agent 与它和搜索运行时交给搜索证据层的 `app.version`、MCP 客户端（`connector-mcp.ts` 的两处 `Client`）的版本、Codex 会话传输的 `clientInfo.version`（`horizontal/runtime-host` 不持有版本，宿主在 `session-runtime-resources.ts` 以 `clientVersion` 选项传入）。新增要报出产品版本的地方，导入这个常量，不在脚本里再加一条载体 | 等于产品版本 | 脚本 |
| 发布说明与 CHANGELOG | `docs/releases/v<版本>.md`、`docs/releases/CHANGELOG.md` 里的 `[<版本>]` 一节 | 当前产品版本两者都有；CHANGELOG 第一节永远是 `[Unreleased]` | 脚本 |
| 工作区包 | 每个 `pnpm-workspace.yaml` 列出的包 | 私有，版本固定 0.0.0；它们不单独发布，随产品一起构建 | 脚本 |
| 各库的结构版本 | 参考 [CHECKLIST.md](CHECKLIST.md#3-各库版本表) | 开发前阶段一律固定为 `1`、原地修改 v1 基线、零升级段；1.0 对外发布起按阶段二启用逐版升级 | 开发规范（第 113 批 `113-2` G1 起不再由门禁强制） |

不属于这份策略的版本：插件（内置、第三方、生成的）都没有版本号，按插件 UUID 加内容摘要认（第 7 节）；`vendor/` 里的包版本跟上游。官方集成（`plugins/official-integrations/*`：GitHub、Gmail、目录连接器、RSS［含 YouTube 频道］）也不属于这份策略：内置插件指 `BUILTIN_PLUGIN_CATALOG` 里的条目（`docs/system/GLOSSARY.md` 第 3.2 节），官方集成另算，也没有插件版本号。它们通过各自的 `./drivers` 导出驱动、经生成的登记清单由 `apps/local-host/src/builtin-drivers.ts` 与 `apps/local-host/src/integration-registry.ts` 统一装配，没有持久的插件安装记录；所以第 7 节的跟随不涉及它们。

## 2. 版本号怎么选

1.0.0 之前按 `0.次版本.补丁` 选，1.0.0 是单独的决定，不由这份策略触发。以下是编号含义的例子，不指定下一次发版号；实际选号须核对已有 release/tag，旧 GoalBoard v0.2.0 仍保留。

- **次版本**（0.1.0 → 0.2.0）：发布里有下列任何一项。对开发机或接入方有不兼容变更（MCP 工具、CLI 参数、环境变量、Skill 名称、插件 Manifest 合同，或开发前阶段 v1 基线不兼容旧开发 Home 需要清空重建）；功能被移除；名称改了。待 1.0.0 对外发布启用阶段二后，持久化库版本升级也在此列。
- **补丁**（0.1.0 → 0.1.1）：只修问题，不动对外名称或不兼容的合同/存储结构。
- 补丁发布仍然写 CHANGELOG 和发布说明。

## 3. 什么时候改版本号

常规只在发布 PR 里改，别的 PR 不碰；两次发布之间，main 上的版本是最近一次发布的版本。插件没有版本号，不随发布改；改了内置插件清单（或清单引进的定义）的合并只改它的内容摘要，Runtime 对宿主构建拥有的内置插件自动跟随当前构建（第 7 节）。

发布 PR 一次做完：改全部载体 → 把 CHANGELOG 的 `[Unreleased]` 改成 `[<版本>] - <日期>` 并另起一个空的 `[Unreleased]` → 写 `docs/releases/v<版本>.md` → 过检查清单 → 合并后在合并提交上打 tag `v<版本>`，再在这个 tag 上手动运行发布工作流（`release-macos.yml` 只有 `workflow_dispatch`；选 tag 运行才会做 `--tag` 核对并发布 GitHub Release，选分支只构建并上传构建产物）。

**同一个版本号会对应不同的构建。** main 上每个提交都叫最近一次发布的版本；安装器遇到版本相同、内容不同时会原子刷新（`docs/installation.md`「安装边界」），每次安装的 `release.json` 记下 `content_digest`（`apps/local-host/src/installer/home-release.ts`）。所以不是从 tag 构建的安装，只说「某提交的构建」，在记录里写提交与 `content_digest`，不说成某个版本。

## 4. 每次发布的材料

- **发布说明** `docs/releases/v<版本>.md`：概述、按主题的变化、架构与安装、**兼容与升级**、发布范围与验证（`v0.2.0.md` 的结构）。兼容与升级写清开发期 Home 是否需要干净重建、Runtime 是否需要重新接入（1.0 起列库版本变更与升级链）。发布范围与验证写真实的全量回归数字和没有验证的东西，已知失败逐条列出。GitHub Release 的正文是工作流自动生成的（`generate_release_notes`），不是这篇发布说明，需要时在 Release 页面里放链接。
- **CHANGELOG** `docs/releases/CHANGELOG.md`：按 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的写法，每个版本一节，条目按「升级须知（需要动手）、新增、变化、移除、修复」分组。发布说明讲故事，CHANGELOG 做可查的清单；两者不互相复制。
- **检查清单** [CHECKLIST.md](CHECKLIST.md)：每次发布复制进发布 PR 描述，逐项勾选。

## 5. 数据库版本与产品版本

产品版本不能告诉你一个 Home 能不能被某个构建打开，库版本和基线结构才能。每个库、每类文件的 owner、备份与卸载规则在 [docs/system/HOME-DATA.md](../system/HOME-DATA.md)。

**开发前阶段规则（用户 2026-11-26 定）：**
- 1.0.0 对外发布之前，零存量外部用户、零旧 Home 保留、零数据迁移、零历史读时兼容、零开发金样。
- 所有持久化 SQLite 库、插件库与带版本文件一律固定版本 `1`（平台库的 `upgrades` 保持空，插件库没有升级段；第 113 批起不再由门禁强制，按开发规范守）；结构变动直接原地修改 v1 基线，版本或结构不符时直接拒绝打开（只有 `search/search.db` 这类可重建的派生索引清空重建）；旧本机开发 Home 直接删除并干净重建。
- 通用升级引擎代码（Plan A）仅休眠保留在仓库中；存储升级链与合同读取兼容均统一自 1.0.0 首次装到开发机之外的版本起启用（见 [CONTRACT-CHANGES.md](../system/CONTRACT-CHANGES.md) 与 [升级连续性](../../specs/archive/upgrade-continuity/spec.md)）。

## 6. 交付状态与尚缺项

- 插件没有版本号（决定 70，`113-5`）：Runtime 对宿主构建拥有的内置插件按内容自动跟随当前构建（第 7 节）；其余插件（装的、生成的）同一 UUID 内容不同由本人确认替换，升级插件就是装一个新插件（新 UUID）。
- 整个 Home 的备份与恢复命令 `molis-work home snapshot`（Host 运行时在线、否则离线）/ `home restore`（只离线）已实现（见 `docs/installation.md`「备份与恢复边界」）；没有备份保留期与自动清理，定时备份留给后续 C 端就绪方案。
- 自动发布：`release-macos.yml` 只能手动触发；公开安装包需要 Developer ID 签名与 Apple 公证（`docs/installation.md`）。
- 账号采用（2026-10-27 用户已定，BL-021）：使用已有个人 Apple Developer 账号，后续接入签名与公证；正式 OAuth 应用优先由公司管理，按[服务接入需求](../../specs/assistant-service-connections/spec.md)逐家核对资格与例外，两项分别管理。当前只确定采用安排，账号有效状态、Team、证书、公证凭据、流水线及最终发行物仍待实施时核验。

## 7. 内置插件跟宿主构建：按内容，不按版本（W5-15；用户 2026-10-08 选做法 A；决定 70 删除插件版本号）

插件没有版本号（决定 70，第 113 批 `113-5`）：Manifest 里没有 `version`，也没有 `upgrade_compatibility`；一个插件就是它的插件 UUID 加内容摘要（有包看整包摘要，没有包看 Manifest 摘要 `pluginManifestDigest`）。内置插件因此不再有「清单版本等于产品版本」这回事，Runtime 也不再比版本高低。2026-10-08 那次调查（原第 7.1 至 7.7 节：版本更低、同版本摘要不同两种情形，做法 A 到 F 与门禁 G）讨论的都是插件版本号，插件版本号删除后不再适用，原文已删，需要时看 git 历史。

### 7.8 跟随当前构建（做法 A，已落地，按内容）

- **主人（PG-016；第 113 批 X-1a 去掉信任等级）。** 跟不跟只问一件事：这段代码是不是宿主构建拥有的，不看插件是谁写的、谁签的、叫什么。宿主自己的代码登记的定义对象（`HOST_CODE_OWNERS.owns`，按对象身份认，`apps/local-host/src/host-code-owners.ts`）才跟（`PluginRuntime.install` 里 `assertInstallIdentity` 答「拥有」时交给 `recordToFollow`，改写是 `followHostBuild`，授权是 `hostBuildGrants`）；其余代码（装进来的包、创作台生成的、开发目录、测试与探针交来的）一律不跟，内容不同只能经本人确认的替换。插件的 Manifest、包和调用方的输入都写不出「我是宿主构建拥有的」；宿主构建拥有的定义不能是沙箱定义（`assertInstallIdentity`，`plugin.grant_denied`）。将来哪个随宿主发布的插件改成独立分发，宿主构建就不再拥有它，也就不再跟随。
- **做什么。** 宿主构建拥有的插件启动时，只要它的安装记录（同一 `install_id`，也就是同一插件 UUID，状态不是已卸载）和当前构建的清单内容不同（摘要不同），就把记录改成当前构建的：`publisher_id`、`manifest_digest`、`selected_entrypoint`、`grants`、`updated_at`（`packages/plugin-runtime/src/install-rules.ts` 的 `recordToFollow` 与 `followHostBuild`）。记录的其余字段不动：`install_id`、`installation_generation`、`state`、`installed_at`、`retain_private_data`、`recovery_count`，所以私有数据、事件订阅、持久任务仍绑在这次安装上，不是卸载再重装。部署环境不能借启动改变（`plugin.state_invalid`），执行信任边界也不能变（`plugin.definition_conflict`）。
- **授权。** 安装即授权（用户 2026-11-28 定）：安装时的一次同意给出 Manifest 声明的全部权限，Manifest 不写 `required`（SDK 的 `parsePluginManifest` 拒绝带它的声明）。全新安装持有清单声明的全部（`hostBuildGrants`），条目自己的 `grants` 不看；跟随新构建时授权改成新清单声明的全部，不再声明的去掉、新声明的给上；记录持有的与构建声明不同时，下次启动恢复成声明的全部。本人没有逐项开关，不想让插件做某件事就停用或卸载它。Runtime 的 `runtime.grant` 只给宿主内部与测试收窄用。
- **监督器。** 对宿主构建拥有的条目不恢复任何存档发行物（`directlyUsable` 恒为真）。当前构建的发行物照旧在启动时写进 `plugin_runtime_release_artifacts`，记录自己的摘要在表里总有一行（Schedule 提醒按它取插件的标题）。`upgradeCandidates()` 不列这些条目：它们启动时就跟上了，市场没有要确认的。
- **其余插件。** 宿主构建不拥有的插件（装的、生成的）：内容相同就是同一份安装，内容不同只能经本人确认的替换（`upgradeCandidates()` 只答 `{ plugin_id, install_id }`），监督器在确认之前恢复存档的发行物，存档不在时 `plugin_release_artifact_missing`。已装包的替换若库声明不同，以 `plugin.upgrade_validation_failed` 拒绝，要改库就作为新插件（新 UUID）装。卸载时保留的数据属于插件 UUID，重装同一 UUID 就接着用。
- **不做迁移。** 跟随与替换都不跑插件代码做数据迁移，也没有插件库升级步骤；插件库只有一份幂等基线。开发前阶段不兼容的旧开发 Home 按检查清单第 4 节直接清空并干净重建。
- **用例。** `tests/plugin-release-artifact.test.ts`（宿主构建拥有的清单内容变了就跟随，授权是新清单声明的全部，内置插件不进市场更新列表）；`tests/bundled-plugin-grants.test.ts`（全新安装持有声明的全部、收窄的记录下次启动恢复、宿主构建拥有的沙箱定义被拒）；`tests/plugin-upgrades.test.ts`（真实项目启动路径下内容不同的记录在启动时跟上）。

### 7.9 跟随算安装信任（ac-trust，PG-016）

跟着宿主的构建换内容，是宿主构建拥有的代码的一部分，不是内置插件的特权，也不是某个条目手写的标记。

- **判定与不跟的。** 见第 7.8 节「主人」一条：只有宿主构建拥有的安装跟随；其余安装不跟，内容不同只走本人确认的替换。
- **为什么只问主人。** 宿主换了构建，宿主构建拥有的记录下次启动就跟上，是因为代码就在宿主构建里，宿主为它担保；同意账本里 `granted_by: "host_build"` 的那些行是同一份担保，两处同来源（`HOST_CODE_OWNERS`）。所以改「宿主构建拥有什么」，就是改这份担保，要走安全评审（对照表见 [第三方插件](../system/THIRD-PARTY-PLUGINS.md) 第 4.1 节），不能在某个条目上单独打开。
- **发版时怎么读。** 检查清单第 4.5 节核对的记录，只有宿主构建拥有的会随发版被改；其余安装发版不动，也不该在核对里出现为「没跟上」。
