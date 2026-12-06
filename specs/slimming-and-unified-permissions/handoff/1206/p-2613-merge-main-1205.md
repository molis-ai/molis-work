# #2613 第一段收口笔记（P 线，12-05）

## RAC-576 根因（完整测试 47456572821，片 22/60）

`tests/plugin-registry-generation.test.ts`「RAC-576 W5-02-REG-05」把仓库已跟踪文件拷到干净目录，跑真实的
`scripts/check-package-boundaries.mjs`，要求零错误。它报：

```
apps/local-host/src/permission-host.ts: [app-direct-database] @molis-ai/molis-work-app-local-host is an App composition
boundary and must not import database implementation node:sqlite (node:sqlite)
```

即本 PR 0a 为「没有 Home 的宿主」加的 `new DatabaseSync(":memory:")` 直接写在 App 层，违反了 App 组装层不碰数据库实现的
边界（`packages/test-kit/src/boundaries.ts` 的 `app-direct-database`）。是产品代码问题，不是生成物没重生，也不是夹具要跟
`consumes` / `plugin: false` 一起改。断言不动。

修法（长期形状）：内存权限库归权限服务自己——`horizontal/permissions/src/permission-memory.ts` 新增
`memoryPermissionDatabase()`（同一张 `PERMISSIONS_HOME_TABLES` 表，宿主关闭即没），由包入口导出；
`apps/local-host/src/permission-host.ts` 的 `createHostPermissions` 改用它，App 不再 import `node:sqlite`。行为不变。

## 合 main（origin/main 02eb0f5c69，含 #2615 A、#2619 N、#2621 T）

六处文本冲突（交接说五处，实际还有 `tests/functions-authoring-actions.test.ts`）：

1. `apps/local-host/src/permission-host.ts`
   - import：两边并集。本分支的 `capability` / `permissionSubjectOf` / 动作类型 / `ASSISTANT_PERSONAL_OWNER` /
     `rememberInDirectoryPass`，加 main（#2619）的 `pluginErrors`、`abortPluginActivationCalls`；
     `PluginManifest` 与 `pluginErrors` 并成一行 import。`node:sqlite` 删掉（见 RAC-576）。
   - `createHostPermissions` / `close()`：本分支的「无 Home 宿主用内存库、有 Home 才订 `onHeldHomeSqliteReleased`」
     保留；main 的「撤权时中止该插件在途的激活调用」（`service.onRevoked` → `abortPluginActivationCalls`）保留，
     `close()` 里先 `stopAborts()`、再停失效订阅、再关内存库。无 Home 宿主同样订撤权中止（规则一条链）。
2. `apps/local-host/src/plugin-actions-client.ts` `dependencyCaller`：本分支删 `consumes` 名单后只按 `pin` 钉
   `allowed_actions`；main（#2619）把 `signal: outer?.caller.signal` 改成 `outer?.signal`（在途激活调用的中止信号）。
   合并后两者都在：`signal: outer?.signal` + `...(pin ? { allowed_actions: [pin] } : {})`。main 那侧的
   `consumed` / `allowed_capability_ids` 分支不要（本 PR 已删字段）。
3. `docs/system/CONTRACT-CHANGES.md`：两条独立的 12-04 条目并存（P 0a/0b 在前，N 线 C-06 主目录变量在后）。
4. `docs/system/security-invariants/S-15.md`：main（#2497）把 `installed-plugin-execution`（macOS）那组用例从「只在本机跑」
   挪到「CI 里跑」；本分支改过那组标题（PG006-01/03/05 PW-6 PW-4）。用本分支的标题、按 main 的列位置挪。
5. `docs/system/security-invariants/S-47.md`：main（#2497）把本机列整段（signed-form-gateway、surface-home-signed）
   并进 CI 列、本机列留空；本分支改过其中标题（SYS-15 S-47）。用本分支的标题、按 main 的列位置挪。
6. `tests/functions-authoring-actions.test.ts`「D-16 M0 C-09」：main（#2615）把零写入断言加严成「库与 WAL 逐字节不变」
   （`refusedUntouched`）；本分支把「停用后保存」的拒绝码改为网关的 `actions.plugin_permission`。合并：
   `refusedUntouched(name, code = "functions.edit_not_allowed")`，停用那步传 `actions.plugin_permission`；两步都用
   main 的逐字节断言，没有放宽。

语义交叉点（无文本冲突）：
- main 新进来的用例没有 `capabilities.consumes`（grep 过，只剩 artifacts / process_items 的同名字段）。
- `#2615` 的 `functions.rule.<key>` 改名：本分支代码不引用旧名 `publishedFunctionAction` / `functions.published.*`。
- `tooling/gates/api/contracts/platform/plugin.txt` 被合并驱动取了 main 侧（还带 `allowed_capability_ids`），
  `pnpm merge:regenerate`（= `pnpm api:update`）重生。
