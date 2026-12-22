# 发布前检查清单

每次发布把这份清单复制进发布 PR 的描述，逐项勾选；做不到的项写明原因，不删项。规则出处是 [POLICY.md](POLICY.md)。

当前处于**开发前阶段（2026-11-26 定）**：产品版本为 0.1.0（未公开发布；插件与技能/角色无版本号，按 `plugin_uuid` 与内容摘要识别），零存量外部用户、零旧 Home 保留、零数据迁移、零开发金样。所有持久化 SQLite 库与配置文件一律固定为干净 v1 基线，采用幂等 `CREATE TABLE IF NOT EXISTS` 与单 Home 独占写锁（`C-12`），结构调整直接原地修改基线；旧本机开发 Home 直接删除并干净重建。原 [0.3.0 候选](v0.3.0.md)只作历史记录。

## 1. 定版本，写材料

- [ ] 对照上个 tag 以来的变化选次版本或补丁（[POLICY.md](POLICY.md) 第 2 节）。各库与带版本文件清单见第 3 节。
- [ ] 这个版本是 1.0.0 或之后、并且会装到开发机之外吗？用户 2026-10-08 的决定 #15：「不留兼容」到第一个装到开发机之外的版本为止；用户 2026-10-29 又定「1.0.0 之前都是开发版本」，2026-11-26 进一步明确开发前阶段零存量、零迁移、全量 v1。两样都是的话，发布 PR 把版本号、日期和提交写进 [docs/system/CONTRACT-CHANGES.md](../system/CONTRACT-CHANGES.md) 顶部的「起点日期」，把第 3 节标为已结束，并启用第 4 节的读取兼容与持久化升级链（第 5 节的前置须在发版前就位）。有一样不是的话，在这一项写明「不是外部版本」，所有合同与持久化库继续保持干净 v1、不写升级段。
- [ ] 改版本号：同一个 PR 里改根 `package.json` 的 `version`、`apps/desktop/src-tauri/` 的 `tauri.conf.json`、`Cargo.toml` 与 `Cargo.lock` 里的 `molis-work-desktop`，以及 `apps/local-host/src/product-version.ts` 的 `PRODUCT_VERSION`（Feed、搜索运行时、MCP 客户端、Codex 会话传输的版本都从它取）。`node scripts/verify-release-versions.mjs` 核对这五处一致（[POLICY.md](POLICY.md) 第 1 节）。
- [ ] 内置插件清单摘要：`PREINSTALLED_LIST` 中的全部现行内置插件均为无版本号声明（按 `plugin_uuid` 与内容摘要随宿主构建跟随）；跑 `tests/plugin-declaration-rules.test.ts` 与 `tests/bundled-plugin-grants.test.ts` 核对构建后的目录、授权跟随及声明规则。官方集成、示例与第三方插件同样无插件版本号。按第 4.5 节方法取得实际清单摘要并写入发布说明；表应覆盖整个目录，不只覆盖早期 7 个项目 Runtime 插件。
- [ ] [CHANGELOG.md](CHANGELOG.md)：`[Unreleased]` 改成 `[<版本>] - <日期>`，上面另起一个空的 `[Unreleased]`，页尾比较链接（若有）跟着改。
- [ ] 写 `docs/releases/v<版本>.md`，包含「兼容与升级」（开发前阶段说明干净 v1 与需手动重接的 Runtime；1.0 起列库版本变更与升级说明）和「发布范围与验证」（真实的回归数字、已知失败、没验证的东西）。
- [ ] `node scripts/verify-release-versions.mjs` 通过（打 tag 时再加 `--tag v<版本>`）。

## 2. 验证

- [ ] `pnpm install --frozen-lockfile`，整体 `pnpm build`，`pnpm test`。全量优先在 `full-suite.yml` 的 CI 分片运行，本机补 macOS 专属路径（见 [并行开发规范](../system/PARALLEL-DEVELOPMENT.md) 第 7 节）；浏览器用例需要本机 Chrome。全量回归期间不改源码、脚本、`package.json` 和 `skills/`（`AGENTS.md`「构建与测试」）。
- [ ] 失败的用例逐个分清：产品回归、预期变化、测试缺陷、环境与时序；对照干净基线工作树的结果。发布说明里写数字，不写「通过」两个字。
- [ ] 分列桌面首次安装、真实客户端接入及隔离进程测试。例如[历史重构验收](../../specs/archive/post-reorganization-acceptance/acceptance.md)核对了 0.1.14 的 CLI、HTTP 和 MCP 子进程，未覆盖桌面首次安装和真实客户端。
- [ ] `pnpm health:check`、`pnpm boundary:check` 与 `pnpm secrets:check` 通过。
- [ ] 构建安装包：`pnpm desktop:build:macos`（先跑版本核对，产物在 `release/macos/`，附 SHA256）。公开发行需要 Developer ID 签名与 Apple 公证，缺凭据时 tag 构建会失败（`.github/workflows/release-macos.yml`）；没有公证的本机构建不叫公开发行包。
- [ ] 安装器：源码与 `dist` 不一致会停止（`horizontal/installer/src/home-source.ts` 的 `assertFreshRepositoryBuild`）；所以发布构建前整体 `pnpm build`，不复用旧的 `dist`。
- [ ] 发 npm 归档（`pnpm package:npm` 的产物对外发出）时，飞书/Lark 连接器带来的两件已接受的事要如实写出（用户 2026-10-10 决定：接受，两件事写进安装说明和这份清单，不加 `overrides`，不打包依赖树；`specs/archive/repository-anti-corruption/spec.md` §1、`apps/local-host/README.md` 的飞书/Lark 连接器一条）。（1）`docs/installation.md` 与 `docs/installation.en.md` 的「npm 路径上的飞书/Lark 连接器」一节还成立，发布说明的「兼容与升级」写同样两条：归档里的 `basic-ftp` 是带高危公告 GHSA-c475-qrg2-pj4r 的 5.x（只有用户自己把代理配成指向 FTP 上的 PAC 文件才会走到）；`keytar` 的安装脚本要联网或编译工具链，装好后连接器每次启动都读写钥匙串里服务名 `lark-mcp` 的一项并建 `lark-mcp-nodejs` 数据目录，都在 Home 之外（Home 之外的状态清单见 [HOME-DATA.md](../system/HOME-DATA.md) 第 8 节；该包的日志目录 `~/Library/Logs/lark-mcp-nodejs/` 不限于 npm 路径，安装说明同一小节末尾也写了）。（2）决定的前提还在：`npm view @larksuiteoapi/lark-mcp version` 仍是归档里固定的版本（有新版本就看它的依赖有没有升到 `basic-ftp` 6.2.1 以上；`basic-ftp` 5.x 线发了修复版本、或 `get-uri` 声明的范围已能解析到 6.2.1 以上，也算前提变了），归档的 `package.json` 没有 `overrides`，`bundledDependencies` 里没有 `@larksuiteoapi/lark-mcp` 及其依赖树（里面本来有工作区包，不算），连接器没有改成别的接法；前提变了就重新弹窗问，不沿用这条决定。`node scripts/run-tests.mjs tests/npm-package.test.ts` 把（1）（2）里能机器核对的部分固定下来。

<a id="3-各库版本表"></a>
## 3. 存储架构与持久化基线（Clean v1）

开发前阶段（Clean v1，零存量、零迁移、零历史读时兼容）：所有持久化 SQLite 库一律采用幂等 `CREATE TABLE IF NOT EXISTS`、单 Home 独占写锁与 `WAL + synchronous=NORMAL`（无中央版本表、无 `upgrades` 升级链、无休眠期升级/回滚引擎）。每个存储块的 owner、表、备份与卸载规则见 [docs/system/HOME-DATA.md](../system/HOME-DATA.md) 与 `apps/local-host/src/home-stores.ts`。路径均相对 Home（默认 `~/.molis-work`，`MOLIS_WORK_HOME` 可改）。

创作台在空 Home 新建草稿后，重启须保留配图使用的安装及连接。角色保存并由用户采用后，从 Characters 读回作者的正文。

| 存储块 / 文件 | 位置 | 引擎 / 形式 | 定义与归属 | Clean v1 基线说明 |
| --- | --- | --- | --- | --- |
| **Home 共用块**（权限、主线、引导、创作台、知识、证据、固定资产的正文登记 `asset_blobs`、云 IM、外观、上下文账本、插件安装记录、助理、Team 页面草稿与待发布、放置、Agent 定义/声明、提示词、连接器、出站 MCP、网页搜索、导航固定、随本人设置、原文件/附件、判断规则、到期登记、角色、蓝图、外部会话、记忆账本，共 31 组平台表） | `home/home.db` | SQLite WAL（4 块之一） | `apps/local-host/src/home-stores.ts#HOME_DATABASE_TABLES` | 幂等 `CREATE TABLE IF NOT EXISTS` 初始化；插件业务表永不入此库；开发期结构变动直接清空重建本机开发 Home |
| **观测与评测块**（工作记录与端到端评测） | `observation/observation.db` | SQLite WAL（4 块之一） | `apps/local-host/src/home-stores.ts#HOME_DATABASE_TABLES`（`OBSERVATION_HOME_TABLES`、`EVALUATION_HOME_TABLES`） | 与 `home/home.db` 同口径，保留 `L5-15` 64 MiB 磁盘上限 / 90 天滚动清理（无每日条数硬顶） |
| **搜索与总览索引块**（可重建派生库） | `search/search.db` | SQLite WAL（4 块之一） | `packages/storage/src/search-store.ts`（开库与重建）、`horizontal/search/src/text-index-store.ts`、`horizontal/search/src/overview-index.ts` | 纯派生缓存，不存唯一事实；异常时清空重建 |
| **个人同步队列块** | `sync/sync.db`（及账号空间 `spaces/<spaceId>/sync/sync.db`） | SQLite WAL（4 块之一） | `modules/sync-replication/src/database.ts`（`SYNC_HOME_TABLES`） | 多端增量复制与真并发冲突出口（`C-12`），遵循 Postel 宽容读与 additive-only |
| **项目目录库** | `projects/catalog.db` | SQLite WAL | `apps/local-host/src/project-catalog-contract.ts` | 项目身份、Session/workspace 关联与 `workspace_default`、删除收据 |
| **分区主库**（每个项目 `projects/<project_id>/` 及个人空间 `projects/personal/`） | `<partition>/molis-work.db` | SQLite WAL | `apps/local-host/src/project-database-schema.ts` | 分区平台主库，不再混放插件业务表；发布与引用的 `push_targets`、`push_references`、`push_reference_versions`、`push_copy_requests` 也在这里（`horizontal/placement` 的 `PUBLISHING_SCHEMA_SQL`） |
| **插件分区独立库**（全部有状态内置、外装与创作台插件统一） | `<partition>/libraries/<plugin_uuid>.db` | SQLite WAL + `synchronous=NORMAL`（懒打开长连接） | 各插件 Manifest `databases.partition` 与 `apps/local-host/src/partition-plugin-host.ts` | 每个 `(plugin_uuid, partition)` 物理隔离；所有插件一视同仁；声明了成果类型的插件，库里另有平台自有的固定版本表 `molis_fixed_versions`（`packages/storage/src/fixed-versions.ts`，插件的 SQL 碰不到） |
| **固定资产的正文** | `blobs/<编号前两位>/<资产 UUID>`（写入中的暂存在 `blobs/.staging/`） | 普通文件，不可变 | `packages/storage/src/asset-blobs.ts`（对应行是 `home/home.db` 的 `asset_blobs`） | 每个编号只写一次，内容不同就拒绝；整个 Home 备份先复制各分区库，再 `home/`，最后 `blobs/`（`apps/local-host/src/home-backup.ts` 的 `COPIED_LAST`），库里记着的版本在快照里必有登记和正文；暂存不带 |
| **项目讨论库** | `server/server.sqlite` | SQLite WAL | `modules/local-collab/src/database.ts` | 本机项目讨论 IM 事实 |
| **Agent 运行记录库** | `agent-runtime/records.sqlite` | SQLite | `horizontal/agent-host`（Prologue Runtime） | 助理与子代理运行记录、检查点与输入暂存 |
| **密钥与凭据文件** | `security/secrets.json`、系统钥匙串或 `security/secrets.key` | 凭据密文与本机主密钥 | `packages/storage/src/adapters/file-secret-store.ts` | 按 `C-02` 分开核验。快照包含凭据密文和服务连接，主密钥留在本机。凭据不进同步，异机恢复不保证能够解密。结构不符拒写并保留原文件 |
| **其他平台配置文件** | `config/{installation,web-service,mcp-tools,ui-locale,onboarding,project-arrival,desktop}.json`、`shelf/catalog.json`、`runtime-integrations/<runtime>.json`、`computer/records/<id>/record.json` | JSON | 各所属宿主/模块 | 读时宽容忽略未知扩展键（安全块与密钥/凭据文件除外）；高版本或损坏时不静默覆盖原件 |

- `applySqliteBaseline`（`packages/storage/src/sqlite-baseline.ts`）与 `openHomeDatabase` / `openHomeBlockDatabase` 按 Clean v1 基线幂等执行 `CREATE TABLE IF NOT EXISTS` 并受单 Home 独占写锁（`C-12`）保护；开发前阶段不维护旧库逐版升级链或版本拒开机制。

<a id="4-真实-home搬开后干净重建"></a>
## 4. 开发期 Home 处置（干净 v1 重建）

**开发前阶段（2026-11-26 定）：** 产品尚未对外发布，零存量外部用户、零旧 Home 保留、零数据迁移、零开发金样。

- 所有持久化库与配置文件均由最新构建直接干净创建，无需执行旧 Home 迁移或维护窗口。
- 自动化测试与日常预览一律使用隔离 `MOLIS_WORK_HOME`；如需刷新本机开发 Home（`~/.molis-work`），按 pid 停止该 Home 的常驻进程后直接删除并干净重建即可。
- [0.1.0 候选](v0.1.0.md) 的历史维护可在 Git 历史中查到。2026-11-07 已用 `1b69dcb222` 做隔离演练并干净重建真实 Home。该记录只证明当次维护，发布构建的安装、回归与本人验收须分别登记。

<a id="45-动完之后"></a>
### 4.5 内置插件清单摘要核对

预装插件的包摘要按 [POLICY.md](POLICY.md) 第 7.8 节核对（打开 Home 时按发行版的预装清单对账）。可在构建好的仓库根目录打印当前构建的清单摘要：

```sh
node --input-type=module -e '
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host";
for (const { manifest } of PREINSTALLED_LIST) {
  console.log(manifest.plugin_uuid, pluginManifestDigest(manifest));
}'
```

在只读拷贝中，对 Home 统一库 `home/home.db` 执行安装记录核对：`SELECT json_extract(record_json,'$.plugin_id'), json_extract(record_json,'$.manifest_digest'), json_extract(record_json,'$.state') FROM plugin_runtime_installs;`。只打开拷贝里的路径，不沿用目录库里指向真实 Home 的路径；逐条确认实际启动的内置插件记录与上面构建清单的摘要一致，`state` 和监督器报告没有启动失败。

## 5. 发布后

- [ ] 合并后在合并提交上打 tag `v<版本>`，再在这个 tag 上手动运行 Release macOS Desktop 工作流（`.github/workflows/release-macos.yml` 现在只有 `workflow_dispatch`，推 tag 不会触发它；选 tag 运行才会做 `--tag` 核对并发布 GitHub Release）。Release 资产和校验和来自同一提交（`docs/installation.md`「发布后的最终产物验收」第 1 条）。
- [ ] 按同一节的第 2 至 5 条逐层验收常驻服务、Runtime 接入、新 Session 和真实项目的用户可见结果，之后才能把消费者可见的修复标成「已安装」。
- [ ] 发布 PR 里补上发布记录位置和上面各项的结果。
