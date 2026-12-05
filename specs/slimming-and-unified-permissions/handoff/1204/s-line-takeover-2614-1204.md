# S 线接手 #2614（12-04）· 进度笔记

工作树：/Users/yijunwang/code/goalboard/.claude/worktrees/113-s-takeover-2614（分支 s-line/plugin-library-by-uuid，起点 7ecd3073ea）

## 1. 合 main（c22473db47，含 #2620）—— 已完成，合并提交 6da5fa57dd
手解冲突：
- apps/local-host/src/personal-plugin-sync.ts：#2620 把文档上下文改成登记时就算（为 settingsRevision/statusScope），本 PR 把文档放进 `plugin-files/<uuid>/`、借用时才建文件夹并核 owner_files。解法：保留 #2620 的 registration 结构（settingsRevision、statusScope==='document' 时套 versionedSyncRegistration），文档上下文改成惰性取（首次 withReplica 或首次取状态号时才建文件夹、核主人声明），open 收插件文件夹 root。两边行为都在：列出登记不在盘上建东西；#2620 的状态号照给。
- apps/local-host/src/plugin-home-database-client.ts：路径用 `scope.libraryPath()`（UUID），保留 #2620 的 `assertOwnPath` 与连接借用（borrow/lease）。
- packages/contracts/src/platform/plugin-sync-registration.ts：保留 #2620 的 `statusScope?: 'document'`，`open(root, …)` 用本 PR 的参数名与说明。
- tests/security-invariants-sandbox-signed-resources.test.ts：import 取 main 的 `createConnectorSourcePort`，去掉本 PR 已不用的 `homeSqlitePath`。
合并后类型断点（main 新代码碰到本 PR 改过的接口）：
- apps/local-host/src/passive-partition-sync.ts：`scope.libraryPath(store_name)` → `scope.libraryPath()`。
- apps/local-host/src/personal-config-sync.ts：#2620 借 `personalDocumentOptions(home, APPEARANCE_STATE_PATH)` 取外观文件的状态号；本 PR 里那个入口只管插件文件夹。外观是平台 Home 文档，改为直接 `createAtomicFileDocument(<Home>/interface/state.json).revision()`（仅个人空间），只读文件身份。差别：不再逐级查路径里的链接（只 stat，不读写；外观主人自己写这个文件时也不逐级查）。
- `pnpm merge:regenerate` 重生 4 份 API 快照（plugin-registration、plugin、sync-transport、plugin-sdk index）。
- pnpm build 通过。

## 交接（12-04，用户收手指令；头 72ec128cc0 已推送，未强推）
相对 7ecd3073ea 的提交：6da5fa57dd（合 main）、835de9d471（修两处整轮红）、72ec128cc0（WIP 0-A ①②）。

对照 s-2614-fixlist-1204.md：
- 1 合 main 解冲突：已做（见上节）。
- 2 两处整轮红：已做。
  - artifact-plugin-inputs：产品回归。24b130ff5e 让主人文件只认插件 UUID，平台部件 Shelf（system.shelf）声明了 owner_files，启动报 declaration_invalid，接口 503。plugin-sandbox-owner-files.ts 改用 isPluginOrPlatformId（装包仍由 S-reserved-host-prefix 挡 system.）。本机重跑 2/2 绿。
  - Sync Worker Shelf PCSYNC-11/12/15/19/22：同一根因（Shelf 没起来，actions.missing）。
  - PCSYNC-IMG-READ-01：测试应跟随，仍开旧路径 libraries/images.db，改为 pluginLibraryPath(uuid)，断言未动。
  - Sync Worker 本机没跑（缺 wasm 目标和 worker-build，要联网装），靠 CI。
- 3 0-A：
  - ① 已做：plugin-runtime/src/index.ts 的 assertUuidStoresFree，install 与 changeVersion 共用。
  - ② 已做：
    - 合同 PluginExecutor.uninstalled 和 keptDataDiscarded 加参数 PluginInstallationCleanup{owner_files}，由 Runtime 的 installationCleanup 判定（api:update 已更新快照）。
    - 用到的地方：plugin-executor.ts 约 141-154、home-plugin-executor.ts 约 210-212、plugin-installation-cleanup.ts（discardInstallationOwnerData；forgetHomeChoicesOf 只清图片槽、返回布尔）、installed-plugin-lifecycle.ts stageDiscard（约 237-244）。
    - **待统筹认可的兜底**：Runtime 已不持有本安装 Manifest 时（卸载后定义被忘、包读不出），只在同 UUID 没有别家发布者的安装（装着或留数据，且声明了文件或读不到）时才删。否则带丢弃的重装删不掉旧文件夹。
    - ①② 只过了 pnpm build，**一个测试都没跑**。
  - ③ 未做：RAC-357-U1、RAC-316 两条新用例。
  - S-64、S-91 行未改；plugin-executor 注释已改。
- 4 PR 正文：未做。
  - 未做：#2616 拒↔收表、四处由拒改收、S-partition-isolation 行、「同步控制库加两张表不升版本」一句、UPP-34 断言、X 列 6 处缺漏、s-2614-crossover-for-x-1204.md。
  - X 列 3 处过时说明只改了 plugin-executor 那处。
- 5 本机测试：只跑了 artifact-plugin-inputs-http（绿）。health:check、boundary:check 没跑。

由拒改收：本轮没有新增。

下一步：
1. 先逐个跑这六个文件，看 ② 有没有回归：
   - tests/security-invariants-sandbox-owner-files.test.ts
   - tests/installed-plugin-libraries.test.ts
   - tests/plugin-lifecycle-states.test.ts
   - tests/security-invariants-install-identity.test.ts
   - tests/security-invariants-installation-bindings.test.ts
   - tests/security-invariants-in-process.test.ts
2. 然后做 ③、S-64/S-91 行、第 4 项，最后跑 health 与 boundary。
