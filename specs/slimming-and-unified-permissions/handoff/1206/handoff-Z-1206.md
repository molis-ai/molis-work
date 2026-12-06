# 113-8 线交接（Z → K，2026-12-06）

## 已推（都只推到各自分支，**没有**并进 `batch/113-final`，由 K 线来并）

| 分支 | 最新提交 | 内容 |
| --- | --- | --- |
| `claude/113-8-upgrade-engine-23183f`（PR #2681，仍是草稿） | `21bf63fd2a` | 删休眠期 Home 升级、连续性与回滚引擎（TS），评审修正，以及 **Rust 阶段（BLIND-08）**；已 merge 到 origin/main `13d48747d1` |
| `claude/113-8-blind-15-cli-project`（没开 PR） | `668c868235` | BLIND-15：`v1 --project <id\|名称>`，不再必须写 `--db`；基于 main `ea48f96147` |

### #2681 各提交

- `07b1e0411d`：删源码。
- `31fe2cebb7`：删测试、不变量、词条、文档；归档 upgrade-continuity。
- `dde716d14c`：spec 注明 home-restore-guard 保留。
- 评审修正那一提交（在 `fa486e737f` 之前）：
  - 说明卡：更新版本的库单独算 `store_too_new`，不给重新加载；版本更低或结构不同仍是 `structure_mismatch`，保留重新加载（B112-06 的 e2e 靠这条）。
  - `CODE_KEYS`：两个 schema 拒绝码映射到 `common.error.storage-unavailable`。
  - 无锁读者不留 `-wal/-shm`：断言搬进 `tests/project-catalog.test.ts`。
  - 过时文档：CALL-CHAINS、CHECKLIST、GLOSSARY。
- Rust 提交（`21bf63fd2a` 前一个提交）：
  - 删 `rollback.rs`，以及 `main-rollback` 能力和 `rollback.toml`。
  - 删 `rollback-hold.json` 的读取。
  - `web_identity::Answer` 收成 `Health`，只认 200 + `ok`。
  - 删 `Started::Upgrading`、`wait_for_upgrading_web`、`UPGRADE_WAIT`、升级开场页、`UpgradeOpeningFailure`。
  - `ensure_molis_work_web` 并入 `start_molis_work_web`。
  - `QuitPromptKind` 收成 `quit_asks_first`（布尔）。
  - 删 `quit-confirm-upgrading-body`：三语词条、`build.rs`、workbench `native-language.ts`。
  - 删 `S-desktop-rollback-main-only` 记录与断言。
  - `CONTRACT-CHANGES.md` 的 113-8 条补了 desktop 一行。
- `21bf63fd2a`：merge main。只有 `CALL-CHAINS.md` 冲突：第 11 行取 main，第 12 行取本分支。

## 测试状态

- **Rust**：`node scripts/gates/native-checks.mjs rust` 通过（rustfmt、clippy `-D warnings`、`cargo test` 137 个）。这是在最后一次 merge main 之前跑的；那次 merge 没有碰 `.rs`。
- **#2681 在 `21bf63fd2a` 之前（merge main 前）**：`pnpm build`、`health:check`、`boundary:check`、`secrets:check` 全绿。逐个跑过且通过的测试：
  - 首轮 12 个文件，含 `owner-unavailable.e2e`；
  - Rust 阶段相关的 `desktop-tui`、`security-invariants-desktop-ipc`、`security-invariants-doc`、`ui-text-locale-files`。
- **merge main（`21bf63fd2a`）之后**：`pnpm build` 绿；`security-invariants-desktop-ipc`、`owner-unavailable-isolation`、`action-error-model`、`ui-text-locale-files` 都通过；`health:check`、`boundary:check`、`secrets:check` 都绿（叫停后这一轮跑完了，全部通过）。
- **BLIND-15（`668c868235`）完全没有 build，也没有跑测试**。它的测试新加在 `tests/cli-protocol.test.ts`（「BLIND-15 v1 --project …」），并改了 `--db` 缺失时报错文案的断言。

## 并进 batch 时的注意

- BLIND-15 和 #2681 都改了 `apps/local-host/src/cli-project.ts` 和三语 locale 文件。
  - 在 `cli-project.ts` 里，#2681 删掉了 `upgradeOlderCatalog` 的 import 和调用（第 6 行、约第 70 行）。BLIND-15 的 import 那一行还带着 `upgradeOlderCatalog`，合并时去掉它，只保留新加的 `catalogManagementProjects`。
  - locale 文件：BLIND-15 只改两条（`protocol-db-note`、`protocol-db-required`），新加两条（`protocol-project-unknown`、`protocol-project-ambiguous`）。
- #2681 没有删 `packages/plugin-runtime/src/plugin-upgrade-steps.ts`，只改了一行注释里的链接。插件版本字段、`upgrade_compatibility`、`validateUpgrade`、`upgradePlugin*` 归 X 线 113-5 ④，本线没动。

## 还剩的活（K 线接）

1. **sqlite-baseline 瘦身**（`packages/storage/src/sqlite-baseline.ts`）：
   - 只删非安全部分，不设行数目标；
   - 必须保留三道拒绝：① 版本不符 `schema_version_mismatch`；② 空间归属 `space_ownership_mismatch`（C-11）；③ 结构核对 `schema_structure_mismatch`；
   - PR 正文写清删了什么、为什么这三道留下。
2. **权限矩阵单测**：等 P 线和 #2627 之后再做。

## 已定口径（统筹 12-06 认可）

- home-restore-guard（`assertNoPendingHomeRestore`）不删、不挪。热备恢复（`home-backup.ts`）在用它，属于 C-12。这一点已写进 `contract-identity-design.md:228`。
- 更新版本的库：HTTP 从 503 改为 400（`schema_version_mismatch` 的种类是 `invalid`），统筹同意保留 400。有说明卡的入口仍答 503。
- BSH-01 和 `assertNoPendingArtifactRows` 已删，逐行守卫留在 `plugin-artifact-row-sql.ts:83`。
- 旧库带着残留日志时整个 Home 拒绝启动（`rollback-journal.ts:195`），这符合零迁移，不写补丁。
- 插件表升级段引擎（`upgradePluginTables` 等）在生产代码里已经没有调用方，但留给 X 线，本线不删。
- `docs/` 里的历史评审、设计稿、CHANGELOG、batches 记录中的旧升级说法属于历史记录，不改。
