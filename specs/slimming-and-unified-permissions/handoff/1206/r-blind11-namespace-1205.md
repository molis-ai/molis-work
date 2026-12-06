# BLIND-11 namespace step: local branch, not pushed (12-05)

Branch `r/113-sync-namespace` in worktree `.claude/worktrees/r-113-sync-blind-ba4e46` (same worktree as #2661; #2661's branch `claude/r-113-sync-blind-ba4e46` is untouched). Head `1126350dad`, one commit on top of #2656 head `31d95ebd0f`. Plan per coordinator ruling: once #2656 merges, `git merge origin/main` (no rebase) and open the PR from main. If #2656 moves first, merge its new head.

Expected merge conflict with #2661 once both are on main: `server/migrations/0001_sync.sql` (#2661 adds `sync_quota`; this adds `sync_policy.cascades`), `server/src/sync/maintenance.rs` (#2661 `schema::check`), `scripts/bench-personal-sync/plans.mjs`, `tests/personal-sync.test.ts`, `server/tests/sync.test.mjs`. All are adjacent edits, not competing ones.

## Draft PR body

第 113 批 `BLIND-11` 剩下的一刀：同步命名空间改为 `{plugin_uuid, collection_id}`，宽容读，删项目后的云端级联清理改按宿主声明。

**改了什么**
- 合同：`PluginSyncIdentity.plugin_id` → `plugin_uuid`；`SpaceSyncPolicy.selections` 改为新类型 `SyncSelectionIdentity { plugin_uuid, collection_id, cascade_children?: true }`，去掉 `schema_version`；删除无人使用的 `SyncCollectionAvailability`（含 `publisher_changed`、`schema_unsupported`）。`pnpm api:update` 更新 3 个快照。对调用方：同步选择、运行实例绑定（`RuntimeSyncCollection`）和授权身份都改用 `plugin_uuid`；插件 Manifest 的集合 `schema_version` 保留，只是不再进命名空间。
- 命名空间：云端与本机副本表名都由 `[plugin_uuid, collection_id]` 决定（`syncNamespace`、`pluginSyncNamespace`、工作台设置页）。
- 宽容读：客户端 `parseSpaceSyncPolicy` 与服务端 `PolicyUpdate::parse` 只读已知字段，其他字段忽略（服务端原样保存回传）。**不做旧格式兼容**：选择缺 `plugin_uuid` 一律无效，不从 `plugin_id` 等旧字段补读。
- 级联清理：`maintenance.rs` 不再匹配 `io.molis.work.module.projects.%` 与集合名。`cascade_children: true` 只出现在宿主登记的项目目录选择（`projectCatalogSyncSelection`）上；服务端把这些命名空间记进 `sync_policy.cascades`，维护时按它连表。写进插件 Manifest 的 `cascade_children` 不会进同步选择、不起作用；设置页提交的选择一律换成宿主登记的那份，页面不能自行声明级联。

**拒收 → 放行（单列）**
- 插件 Manifest 的 `sync` 声明：顶层和每个集合里的未知字段原来一律拒收（「同步声明包含未知字段」，`plugin-sync-foundation` 里 `typo: true` 是坏样例），现在安装时忽略、不进生效的 Manifest。依据 AGENTS.md 决定 70：「拆除……`additionalProperties: false` 严格锁……与强制格式版本拒收」「禁运行期以……规则拒装或拒渲」。已知字段写错（集合为空、id 重复、依赖缺失或成环、版本号非法等）照旧拒收。拼写检查前移到 SDK `manifestAdvisories` 新提示 `unknown-sync-field`（三语词条，只在构建/开发期显示，不挡安装）；`cascade_children` 写进 Manifest 也只得到这条提示。用例改为「装得上、字段被忽略、提示点名」。审批结果（`approval_outcomes`）内部的键仍按原样严格检查，未在本次范围。
- 注意：C 线 #2662 也改 `manifest-advisories.ts`，后合入的一方 merge 解冲突。

**S- 变化（单列）**
- S-136（`tests/security-invariants-sync-discovery.test.ts`）：原「升级格式（`schema_version` 1→2）后原选择保持不可用」改为「插件被新 UUID 替换后原选择保持不可用」（决定 70：升级 = 新 UUID）。断言的性质不变（发现不能批准替换、原选择留在不可用里）；`S-136.md` 里的测试名同步改了。新增同文件 `BLIND-11 an editor cannot declare a purge cascade`。

**测试**
- 新增：Rust `policy.rs` 6 条（宽容读并原样保存、缺 `plugin_uuid` 拒收、级联声明记录、重复选择）；`plugin-sync-foundation` 宽容读、零兼容；`builtin-sync-bindings`「写进 Manifest 的级联不起作用」；`apps/sync-worker/projects.test.mjs` 的级联用例改用宿主真实的 `projectCatalogSyncSelection`（Miniflare，交 CI）。
- 约 40 个测试与夹具里的选择字面量机械改为 `{plugin_uuid, collection_id}`；`apps/sync-worker/test.mjs` 的重复选择用例从「不同 schema_version」改成「多一个未知字段」，仍是 400。
- 本机：`pnpm build` 过；`cargo test`（server）12/12、wasm clippy 干净；`server/tests/sync.test.mjs` 4/4（含查询计划 `--assert-indexed`）；`run-tests` 26 个相关文件全过；用本分支 WASM 手测级联：宿主目录选择 → 子行被清，同 id 但无声明 → 不清。
- 交 CI：`apps/sync-worker/*.test.mjs`（Miniflare）、浏览器 e2e（`personal-sync.e2e.test.ts` 只改了夹具里的选择形状）、全量。

**备注**
- 平台自有集合（`system.*`、`io.molis.work.module.projects.v1`、角色）的 `plugin_uuid` 仍是这些字符串，不是 UUID；字段名按合同统一，值的形状另议。
