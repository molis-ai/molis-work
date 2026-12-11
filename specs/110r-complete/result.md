# T4 交付结果

基线为 `lane/110r-assistant` 的 `b42b2a5d61`。代码和测试已提交到 `lane/110r-complete`。已验证数据库和服务行为、⌘K 与 @ 的脚本渲染、受影响包构建及三项门禁。签名页面等真实 Host 用例仍有验证缺口，见下文。

## 七项交付

| 项 | 涉及文件 | 行为与证据 |
| --- | --- | --- |
| 1. 会话分页 | `horizontal/sessions/src/{session-queries,session-list-store,runtime-view,store}.ts`、`tests/sessions-service.test.ts` | SQLite 按最近活动降序、会话键升序续读。权限、目录、归类、工具、别名和文字过滤在查询内完成。列表最多返回一页加一行，再为当页补充归类详情。来源计数与待归类总数由独立 SQL 聚合，仍覆盖完整可读范围。查询计划使用 `external_sessions_activity_idx`。测试将逐页结果与独立预期和一次读完的结果核对，覆盖同时间键、大小写、别名过滤、中途删除游标行和待返回行，以及在游标前后插入。 |
| 2. 项目副本身份 | `packages/contracts/src/services/placement.ts`、`horizontal/placement/src/project-copy-{identity,preview,journal}.ts`、`apps/local-host/src/personal-project-copy.ts`、两项副本测试 | 引用、预览条目和源／目标身份使用字符串分区号。个人分区显式传 `PERSONAL_SPACE_PROJECT_ID`，可作为被引用的依赖。选为复制根的仍须是独立项目。目标个人空间标题读取语言包。测试核对三种语言、两端的分区号、独立对象 ID、拒绝旧的空值，以及项目复制重试。 |
| 3. 搜索分区标注 | `packages/contracts/src/services/search.ts`、`horizontal/search/src/index.ts`、设计系统的 `search-hit-caption.ts`、`browser-helpers.ts`、`composer-menus.ts`、工作台的 `global-search.ts`、`composer-source-picker.ts` 及三种语言包 | 服务给每个命中填入 `partition_label`。项目附带名称，个人分区使用保留编号，Shelf 等 Home 级内容使用空标注。没有项目名称目录的服务调用使用该项目的真实编号。⌘K 和两个 @ 入口共用标注显示函数，沿用已有结果分组和菜单描述控件。`SearchScope` 注释按实际权限更新。服务用例验证可见范围与名称，脚本用例验证最终显示文本。 |
| 4. W0-A 合同 | `packages/contracts/src/platform/{partition-scope,placement,actions,plugin-partition,plugin-sync-registration,push-publication}.ts`（发布声明复用原定义）、`src/modules/sync-replication.ts`、合同包导出、插件 SDK 及 Host 的 `personal-space.ts` | 分区常量唯一的定义移到 `partition-scope.ts`，原 placement 子模块不再导出。已有 actions、插件 SDK 和 Host 公共入口转引同一个常量。保留搜索实际消费的 `PartitionLabel`。移除 `PersonalSpaceId`、`PersonLayer`、`FactScope`、诊断空实现及其合同、两组未使用的同步范围清单及派生类型。Home 文档绑定保留原有精确种类。Manifest 与发布合同共用 `PushLocalRefDeclaration`，既有 Manifest 解析用例通过。 |
| 5. 放置关联 | `modules/context-ledger/src/repository.ts`、`horizontal/placement/src/index.ts`、`tests/{context-ledger,work-placement}.test.ts` | 基线建表新增范围、关系种类、目标模块、目标 ID、边键的复合索引。`related()` 按目标查询。实际 SQLite 查询计划命中 `context_edges_target_idx`。六条关联的测试挂起读取，验证最多同时读四条，完成一条才补一条；打乱完成顺序后，结果仍按码元时间排序，同一时间保留账本顺序。 |
| 6. 观测清理 | `horizontal/observation/src/cleanup.ts`、`tests/observation-management.test.ts`、`docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md` §4 | 手动清理及磁盘上限共用留存清理每批 500 条的临时表和集合删除。磁盘上限只删足以降到上限的最老记录，共享快照在最后一条引用消失时才计入释放量。跨批用例核对剩余记录、保留中的记录、快照字节、覆盖缺口及清理统计；批量上限沿用 L5-15。 |
| 7. 工作台、签名断言及文档 | `apps/workbench/src/scripts/client/placement.ts`、`plugins/native/images/src/browser/result.ts`、`tests/{shell-declared-placement-rows,security-invariants-surface-home-signed}.test.ts`、`docs/system/PACKAGE-BOUNDARIES.md`、`horizontal/knowledge/README.md` | 删除 `openObject` 的空分区特殊分支和 `objectOf` 的闲置参数。图片及 Shelf 固定结果提供实际打开位置，本地原位打开、外部项目跳转均有脚本测试。两个文档写明全文／总览索引及 SEL 在 search，卡片表与卡片索引在 knowledge；共用分词及 `fts-statement.ts` 有意保留在 storage。 |

归类表 [partition-inventory.md](../unified-partition-plugins/partition-inventory.md) 第 226、285 行在 T2 基线中已经分别指向 `horizontal/search/src/text-index-store.ts` 和 `horizontal/knowledge/src/cards-store.ts`。已核对两个文件存在，本次沿用这两行。与 T2 基线改动列表逐文件比对，交集为空。

## 构建和门禁

使用 Node `v24.15.0`，先执行 `source ~/.nvm/nvm.sh && nvm use 24.15`。下列包均通过 `pnpm --filter <完整包名> run build`。共同前缀为 `@molis-ai/molis-work-`。

- `contracts`、`plugin-sdk`、`design-system`、`module-context-ledger`
- `service-sessions`、`service-placement`、`service-search`、`service-observation`、`service-knowledge`
- `plugin-images`、`app-workbench`、`app-local-host`

Host 构建将 `SWIFT_MODULECACHE_PATH`、`CLANG_MODULE_CACHE_PATH` 指到独立临时目录。测试所需的内置插件、桌面及服务端产物已补建。最初使用默认 Swift 缓存、缺少测试依赖或缺少根启动器产物的构建，均在准备对应依赖后重跑。

| 检查 | 最终结果 |
| --- | --- |
| `pnpm health:check` | 通过。首次在新增文件纳入 Git 后，表所有权检查发现分页 SQL 的临时名称与持久表 `projects` 同名。改为 `catalog_project_ids` 后，会话测试与门禁均通过。 |
| `pnpm boundary:check` | 通过，67 个包，0 个错误。 |
| `pnpm lint:ci` | 通过，4458 个文件。 |
| `git diff --check b42b2a5d61` | 通过。 |

## 定向行为测试

指定入口 `MOLIS_WORK_TEST_JOBS=1 node scripts/run-tests.mjs tests/security-invariants-project-copy-preview.test.ts` 在打开测试套件前探测回环端口。当前环境返回 `listen EPERM 127.0.0.1`。下表使用同一 Node 版本、测试文件和仓库机器槽，每组串行，使用独立临时 Home。可在工作树根复现的执行方式如下。

```sh
t4_case() (
  source ~/.nvm/nvm.sh && nvm use 24.15 || exit 1
  t4_home=$(mktemp -d) || exit 1
  trap 'rm -rf -- "$t4_home"' EXIT
  export MOLIS_WORK_HOME="$t4_home" MOLIS_WORK_TEST_JOBS=1 NODE_ENV=test
  export MOLIS_WORK_SECRET_BACKEND=file MOLIS_WORK_ENCRYPTION_KEY=""
  node scripts/machine-slot.mjs run test --label T4-targeted -- \
    node --import tsx --test --test-concurrency=1 "$@"
)
```

| 传给 `t4_case` 的参数 | 结果 |
| --- | --- |
| `tests/sessions-service.test.ts` | 18/18 通过，包含最后一次 SQL 命名调整。 |
| `tests/security-invariants-project-copy-journal.test.ts tests/security-invariants-project-copy-preview.test.ts` | 19/19 通过。 |
| `tests/context-ledger.test.ts tests/work-placement.test.ts` | 28/28 通过，含真实目标查询计划、并发和排序。 |
| `tests/shell-declared-placement-rows.test.ts tests/sessions-service.test.ts` | 26/26 通过。最初的导航测试夹具缺少 `MutationObserver.observe`，补齐后通过。 |
| `tests/tab-workspace-view.test.ts` | 12/12 通过，编译后的 ⌘K 脚本实际渲染了项目、个人空间和 Home 三个结果分组。 |
| `--test-name-pattern='S-composer-source-call\|UPP-34 parsePluginManifest\|copy identity is stable' tests/plugin-frame-browser-diagnostics.test.ts tests/partition-platform-services.test.ts tests/security-invariants-project-copy-preview.test.ts` | 3/3 通过，包含 @ 候选真实父页脚本、Manifest 解析、三语标题。 |
| `--test-skip-pattern='T405-FULL-08' tests/system-search.test.ts tests/security-invariants-search-cross-project.test.ts` | 44/44 通过。文件级完整运行中止的位置见下文。 |
| `--test-skip-pattern='OCL-05: real Host\|OCL-12 PWA-111' tests/observation-management.test.ts tests/observation-layer.test.ts tests/observation-evaluation-holds.test.ts` | 44/44 通过。另以 `--test-name-pattern='^M11-05' tests/observation-management.test.ts` 单跑跨批回归，4/4 通过。 |

表中有重复文件，计数按各次执行列出。测试未启动浏览器，未跑全量。浏览器 E2E 的 SearchHit 夹具已更新为新合同，仅验证了对应的非浏览器脚本路径。

## S- 用例和未验证项

- **S-protected-position-commands**　原断言仅读取旧 `placement.belongs_to` 的键和版本。现读取 placement 范围或 `placement.*` 关系中所有版本的全部列，同时读取全部标题行。准备后、取消后、再次确认返回 409 后，各自核对与初始空快照一致。测试名及拒绝要求均保留。定向执行 `--test-name-pattern=S-protected-position-commands tests/security-invariants-surface-home-signed.test.ts` 时，Node 24.15 在 `InternalCallbackScope::Close` 原生断言中止，未验证签名入口。
- **S-composer-source-call**　保留只向插件返回本人选中的单条引用、避免泄露兄弟结果的断言；新增父页同时显示两个正确归属标题的断言。定向测试通过。副本预览文件的 S-121 用例未改断言，两条都通过。
- **真实 Host**　联跑 `tests/personal-project-copy.test.ts tests/system-search-host.test.ts tests/security-invariants-search-cross-project.test.ts` 时，离线复制及三个跨项目搜索用例通过。S-122 的本地监听收到 `EPERM`；真实 Host 搜索因嵌套 `sandbox-exec` 被拒，Pages 动作未注册，未到标注断言。
- 完整 `tests/system-search.test.ts` 在 40 个用例通过后遇到 Node 原生断言，随后按上表排除真实 Host 的 T405-FULL-08。完整 `tests/observation-management.test.ts` 同样在真实 Host 路径附近中止，OCL-05 和 OCL-12 PWA-111 未获完整通过证据。签名、TCP 和嵌套沙箱用例仍需在可运行这些设施的环境复验。
- **个人分区依赖的边界**　已验证显式个人分区的预览和身份映射，四个真实 owner 的独立项目复制也已通过。聚合 owner 和 Images 原有的独立项目复制策略会拒绝源、目标项目编号相同；未验证这些 owner 跨两个 Home 复制个人分区内的依赖。本次保留其拒绝规则。若也要求这两类 owner 支持该场景，需要与 T3 对齐 `modules/sync-replication/src/aggregate-copy.ts` 的边界。

没有修改 CI、门禁、已定裁定或 T1/T2/T3 禁改文件，没有操作真实 Home，也没有推送、开 PR 或合并。
