# 版本与发布策略

状态：0.1.0 开发前阶段（2026-11-26 更新）。产品载体统一为 0.1.0（插件没有版本号，预装插件以构建清单为准）；尚未对外发布，零存量外部用户、零旧 Home 保留、零数据迁移、零开发金样，全部持久化存储固定为干净 v1 基线（见 [检查清单第 3–4 节](CHECKLIST.md#3-各库版本表)）。原 [0.3.0 候选](v0.3.0.md)只作历史基线记录。

Molis Work 只有一个产品版本，每次发布都带发布说明、CHANGELOG 和一份发布前检查清单。根包、桌面端、Tauri 跟同一版本，插件没有版本号（预装插件按包摘要随发行版的预装清单对账，第 7 节），工作区包保持私有 0.0.0；这一编号归属沿用用户 2026-10-08 的决定（`specs/archive/repository-anti-corruption/spec.md` §1「版本与发布策略」），2026-11-02 定产品为 0.1.0。

- 每次发布做什么、按什么顺序：[CHECKLIST.md](CHECKLIST.md)。
- 改了什么：[CHANGELOG.md](CHANGELOG.md)（按版本）和 `v<版本>.md`（每个版本一篇发布说明）。
- 门禁：`node scripts/verify-release-versions.mjs`，CI 里跑（`.github/workflows/ci.yml` 的「Release versions agree」），构建 macOS 安装包前也跑（`apps/desktop/tooling/build-macos-release.sh`）；发布工作流（`.github/workflows/release-macos.yml`，现在只有手动触发）选 tag `v<版本>` 运行时再加 `--tag`。

## 发行配置

构建脚本、macOS 发行工作流和宿主使用同一份[发行配置](../../apps/local-host/src/release-profiles.json)。运行 `node tooling/release/profile.mjs --profile dev --check` 或将 `dev` 换成 `test`、`release`，查看缺项与重复配置。开发档沿用本机 Auth 与测试应用。随包插件按插件 UUID 与整包摘要登记，构建与发版都不读发布者密钥（决定 70）。发行档的缺项按[发行批](../../specs/post-anticorruption-roadmap/reference/release-batch.md)逐项接入。

## 1. 一个产品版本和它的载体

产品只有一个版本，写在根 `package.json` 的 `version`。带它的另外四处是 `apps/desktop/src-tauri/` 的 `tauri.conf.json`、`Cargo.toml` 与 `Cargo.lock` 里的 `molis-work-desktop`，以及宿主代码里唯一的 `apps/local-host/src/product-version.ts` 的 `PRODUCT_VERSION`；发版 PR 同时改这五处，`node scripts/verify-release-versions.mjs` 核对它们一致、工作区包都是私有 `0.0.0`、当前版本有发布说明和 CHANGELOG 小节（CI 与 `release-macos.yml` 都跑，后者另核对 tag）。

动作、提示词、角色、方法、库与文件格式的版本号写在用它的地方，不再有中央版本表、生成步骤或「是否绕过版本表」的检查（`tooling/versions.json`、`scripts/generate-versions.mjs`、`scripts/gates/version-declarations.mjs`、`scripts/gates/initial-versions.mjs` 随第 113 批 `113-2` G1 退役，决定 70）。代码里的 `/* @version <key> */` 注释、Manifest 的 `schema_version`/`host_api_version` 与插件包格式号已在 `113` 波 1 机械窗口 W1-a 删除；插件、Skill、Character 与动作的版本号本身随 `113-5`/`113-6` 取消。

**信封前缀。** 信封前缀解封时按整串比较，升版本后旧密文打不开，所以要连同读取旧前缀一起设计。

本次候选是 0.1.0。各载体：

| 载体 | 位置 | 规则 | 谁核对 |
| --- | --- | --- | --- |
| 根包 | `package.json` | 产品版本的来源；发布核对从这里读产品版本 | 脚本 |
| 桌面端、Tauri | `apps/desktop/src-tauri/tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 里的 `molis-work-desktop` | 等于产品版本 | 脚本 |
| 写在代码里的一处 | `apps/local-host/src/product-version.ts` 的 `PRODUCT_VERSION`。宿主报出产品版本的每个地方都从它取，不另写一份：Feed 的 User-Agent 与它和搜索运行时交给搜索证据层的 `app.version`、MCP 客户端（`horizontal/connectors/src/mcp-transport.ts` 的 `Client`）的版本、Codex 会话传输（`horizontal/sessions/src/tools/`，版本由 `apps/local-host/src/sessions-ports.ts` 传入）的 `clientInfo.version` 与观测/能力包上报。新增要报出产品版本的地方，导入这个常量，不在脚本里再加一条载体 | 等于产品版本 | 脚本 |
| 发布说明与 CHANGELOG | `docs/releases/v<版本>.md`、`docs/releases/CHANGELOG.md` 里的 `[<版本>]` 一节 | 当前产品版本两者都有；CHANGELOG 第一节永远是 `[Unreleased]` | 脚本 |
| 工作区包 | 每个 `pnpm-workspace.yaml` 列出的包 | 私有，版本固定 0.0.0；它们不单独发布，随产品一起构建 | 脚本 |
| 各库的结构版本 | 参考 [CHECKLIST.md](CHECKLIST.md#3-各库版本表) | 开发前阶段一律固定为 `1`、原地修改 v1 基线、零升级段；1.0 对外发布起按阶段二启用逐版升级 | 开发规范（第 113 批 `113-2` G1 起不再由门禁强制） |

所有插件都没有版本号，按插件 UUID 和内容摘要识别。随应用预装的插件（包括提供服务的插件）按第 7 节跟随应用更新。`vendor/` 里的包版本跟上游。

## 2. 版本号怎么选

1.0.0 之前按 `0.次版本.补丁` 选，1.0.0 是单独的决定，不由这份策略触发。以下是编号含义的例子，不指定下一次发版号；实际选号须核对已有 release/tag，旧 GoalBoard v0.2.0 仍保留。

- **次版本**（0.1.0 → 0.2.0）：发布里有下列任何一项。对开发机或接入方有不兼容变更（MCP 工具、CLI 参数、环境变量、Skill 名称、插件 Manifest 合同，或开发前阶段 v1 基线不兼容旧开发 Home 需要清空重建）；功能被移除；名称改了。待 1.0.0 对外发布启用阶段二后，持久化库版本升级也在此列。
- **补丁**（0.1.0 → 0.1.1）：只修问题，不动对外名称或不兼容的合同/存储结构。
- 补丁发布仍然写 CHANGELOG 和发布说明。

## 3. 什么时候改版本号

常规只在发布 PR 里改，别的 PR 不碰；两次发布之间，main 上的版本是最近一次发布的版本。插件没有版本号，不随发布改；改了预装插件的合并只改它的包摘要，下一次打开 Home 时按新的预装清单对账（第 7 节）。

发布 PR 一次做完：改全部载体 → 把 CHANGELOG 的 `[Unreleased]` 改成 `[<版本>] - <日期>` 并另起一个空的 `[Unreleased]` → 写 `docs/releases/v<版本>.md` → 过检查清单 → 合并后在合并提交上打 tag `v<版本>`，再在这个 tag 上手动运行发布工作流（`release-macos.yml` 只有 `workflow_dispatch`；选 tag 运行才会做 `--tag` 核对并发布 GitHub Release，选分支只构建并上传构建产物）。

**同一个版本号会对应不同的构建。** main 上每个提交都叫最近一次发布的版本；安装器遇到版本相同、内容不同时会原子刷新（`docs/installation.md`「安装边界」），每次安装的 `release.json` 记下 `content_digest`（`horizontal/installer/src/home-release.ts`）。所以不是从 tag 构建的安装，只说「某提交的构建」，在记录里写提交与 `content_digest`，不说成某个版本。

## 4. 每次发布的材料

- **发布说明** `docs/releases/v<版本>.md`：概述、按主题的变化、架构与安装、**兼容与升级**、发布范围与验证（`v0.2.0.md` 的结构）。兼容与升级写清开发期 Home 是否需要干净重建、Runtime 是否需要重新接入（1.0 起列库版本变更与升级链）。发布范围与验证写真实的全量回归数字和没有验证的东西，已知失败逐条列出。GitHub Release 的正文是工作流自动生成的（`generate_release_notes`），不是这篇发布说明，需要时在 Release 页面里放链接。
- **CHANGELOG** `docs/releases/CHANGELOG.md`：按 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的写法，每个版本一节，条目按「升级须知（需要动手）、新增、变化、移除、修复」分组。发布说明讲故事，CHANGELOG 做可查的清单；两者不互相复制。
- **检查清单** [CHECKLIST.md](CHECKLIST.md)：每次发布复制进发布 PR 描述，逐项勾选。

## 5. 数据库版本与产品版本

产品版本不能告诉你一个 Home 能不能被某个构建打开，库版本和基线结构才能。每个库、每类文件的 owner、备份与卸载规则在 [docs/system/HOME-DATA.md](../system/HOME-DATA.md)。

**开发前阶段规则（Clean v1，零迁移、零兼容）：**
- 1.0.0 对外发布之前，零存量外部用户、零旧 Home 保留、零数据迁移、零历史读时兼容、零开发金样。
- 所有持久化 SQLite 存储收敛为 4 个 Home 统一块（`home/home.db`、`observation/observation.db`、`search/search.db`、`sync/sync.db`）、分区主库与各插件独立 WAL 分区库（`<partition>/libraries/<plugin_uuid>.db`，个人空间位于 `projects/personal/`）。表结构采用幂等 `CREATE TABLE IF NOT EXISTS` 与单 Home 独占写锁（`C-12`），结构变动直接原地修改基线；旧本机开发 Home 直接删除并干净重建。
- 原休眠期升级连续性与回滚引擎（Plan A）已彻底移除；跨设备多端同步的向前兼容遵循 Postel 宽容读与 additive-only 增列原则（见 [CONTRACT-CHANGES.md](../system/CONTRACT-CHANGES.md)）。

## 6. 交付状态与尚缺项

- 插件没有版本号（决定 70，`113-5`）：预装插件按包摘要随发行版的预装清单对账（第 7 节）；其余插件（装的、生成的）同一 UUID 内容不同由本人确认替换；本人改自己做的，一直是同一个（[决定 150](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-150)）；别处发来的不兼容升级可以是新插件（新 UUID）。
- 整个 Home 的备份与恢复命令 `molis-work home snapshot`（Host 运行时在线、否则离线）/ `home restore`（只离线）已实现（见 `docs/installation.md`「备份与恢复边界」）；没有备份保留期与自动清理，定时备份留给后续 C 端就绪方案。
- 自动发布：`release-macos.yml` 只能手动触发；公开安装包需要 Developer ID 签名与 Apple 公证（`docs/installation.md`）。
- 账号采用（2026-10-27 用户已定，BL-021）：使用已有个人 Apple Developer 账号，后续接入签名与公证；正式 OAuth 应用优先由公司管理，按[服务接入需求](../../specs/assistant-service-connections/spec.md)逐家核对资格与例外，两项分别管理。当前只确定采用安排，账号有效状态、Team、证书、公证凭据、流水线及最终发行物仍待实施时核验。

## 7. 预装插件随发行版：按内容，不按版本（W5-15；用户 2026-10-08 选做法 A；决定 70 删除插件版本号；129-6 ② 改按预装清单）

插件没有版本号（决定 70，第 113 批 `113-5`）：Manifest 里没有 `version`，也没有 `upgrade_compatibility`；一个插件就是它的插件 UUID 加内容摘要（有包看整包摘要，没有包看 Manifest 摘要 `pluginManifestDigest`）。内置插件因此不再有「清单版本等于产品版本」这回事，Runtime 也不再比版本高低。2026-10-08 那次调查（原第 7.1 至 7.7 节：版本更低、同版本摘要不同两种情形，做法 A 到 F 与门禁 G）讨论的都是插件版本号，插件版本号删除后不再适用，原文已删，需要时看 git 历史。

### 7.8 预装包随发行版对账（129-6 ②，按内容）

- **谁算应用自带。** 只看应用目录里本发行版自己的预装清单（`dist/preinstalled-plugins/preinstalled.json`：每个包的 UUID、包摘要和 Manifest；`apps/local-host/src/preinstalled-packages.ts`）。插件的 Manifest、包、调用方的输入和存下的记录都写不出「我是应用自带的」；清单里的 UUID 只运行清单给它的那个包，在扩展进程里跑（S-34、S-75）。将来哪个预装插件改成独立分发，下一个发行版的清单不再列它，它就是一份已撤下的安装（见下）。
- **做什么。** 宿主每次打开 Home 时按清单对一遍 Home 安装表（`apps/local-host/src/preinstall-reconcile.ts`，每次启动一次、在任何分区打开前）：没有记录的装上；记录跑的就是清单里的包，不动；记录内容不同（较早发行版的包），原地换成清单里的包（`PluginRuntime.installPreinstalled`）：`install_id`、`installation_generation`、`state`、`installed_at`、`retain_private_data` 不变，私有数据、事件订阅、持久任务仍绑在这次安装上，不是卸载再重装；本人卸载过的保持卸载（用户 2026-12-12 定），可以再装回；本人在「设置 › 插件」停用、启用、卸载预装插件，与装的包走同一个设置入口（129-6 ⑤a，用户 2026-12-18 同意）；Home 里存着这个 UUID 的另一个包（某人先装的）不碰，它启动时按身份冲突失败。清单不再列、Home 也没存过的记录是已撤下的：不再运行，数据保留到本人卸载，插件列表里那一行写明原因，并为这个发行版提醒本人一次。部署环境与执行边界不能借对账改变。
- **授权。** 安装即授权（用户 2026-11-28 定）：新装和每次换包都持有新 Manifest 声明的全部，不再声明的去掉、新声明的给上；启动不再改写记录，记录收窄了也不会在下次启动被补回。默认连线与默认输入组的同意按安装应用代为同意（`host_build`），只限来源是平台产出或清单里的插件；本人撤销过的不再补。本人没有逐项开关，不想让插件做某件事就停用或卸载它。安装之后没有改写安装记录授权的方法：插件此刻持有什么一律问统一权限服务（平台服务、路由准入、动作目录、宿主事件同一个答案）。
- **其余插件。** 不在清单里的插件（装的、生成的）：内容相同就是同一份安装，内容不同只能经本人确认的替换（`upgradeCandidates()` 只答 `{ plugin_id, install_id }`）。别处发来的，要升级为不兼容的新形态时作为新插件（新 UUID，可选 `supersedes` 关联前代）安装；本人改自己做的，一直是同一个，旧表不动、旁边建新表，声明了数据同步的只能往上加（[决定 150](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-150)）；卸载时保留的数据与已授予的长期权限属于插件 UUID，同 UUID 重装平滑续用。
- **不做迁移。** 对账与替换都不跑插件代码做数据迁移，也没有插件库升级步骤；插件库只有一份幂等基线。开发前阶段不兼容的旧开发 Home 按检查清单第 4 节直接清空并干净重建；回退到 129-6 ② 之前的版本不受支持。
- **用例。** `tests/preinstall-reconcile.test.ts`（对账规划与 Home 上的实际效果）、`tests/bundled-plugin-grants.test.ts`（新包持有声明的全部、记录收窄后启动不补、清单 UUID 上别的包被拒）与 `tests/plugin-install-owners.test.ts`（`installPreinstalled` 与身份规则）。

### 7.9 对账算安装信任（ac-trust，PG-016）

按发行版换内容，是安装应用这一次同意的一部分，不是某个插件的特权，也不是某个条目手写的标记。

- **判定。** 见第 7.8 节：只有跑着清单里某个包的安装随发行版对账；其余安装不跟，内容不同只走本人确认的替换。
- **为什么只问清单。** 安装应用就同意了它带的包，所以宿主按清单装上和换掉它们；同意账本里 `granted_by: "host_build"` 的那些行是同一份同意，两处同来源（应用目录里的预装清单）。所以改「应用带哪些包」，就是改这份同意，要走安全评审（对照表见 [第三方插件](../system/THIRD-PARTY-PLUGINS.md) 第 4.1 节），不能在某个条目上单独打开。
- **发版时怎么读。** 检查清单第 4.5 节核对的记录，只有跑着预装包的会随发版被换；其余安装发版不动，也不该在核对里出现为「没跟上」。
