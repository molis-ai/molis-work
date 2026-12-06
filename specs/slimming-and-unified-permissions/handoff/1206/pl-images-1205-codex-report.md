# 第 113 批 · images 插件刷新执行报告

执行写手为 Codex。本线插件、随包说明和插件专属测试已改，验证到静态自查。**合入门槛是共享 SDK 的总览 500 行上限**。现行 SDK 会拒绝同类第 501 条，连带回滚同一事务中的图片任务写入。统筹合入 X1 和总览修复后再认定运行结果。

工作树为 `113-pl-images-1205`。实际检出的分支是 `b/113-pl-images-1205`，派工文字写的是 `a/113-a-1205`。开始时工作树干净，基线为 `f719856204`（C1）。所有改动留在原工作树，新增的 `plugins/native/images/src/refresh.ts` 也需纳入提交。下文的 `src/`、`locales/` 和 `README.md` 均相对 `plugins/native/images/`，其余路径相对仓库根目录。

## 刷新声明及理由

| 位置 | 声明 | 用户能看到的变化与原因 |
| --- | --- | --- |
| `src/manifest.ts:72` | 目录视图 `interval_ms: 2500`、`revalidate_on_visible: true` | 生成期间可能失去执行权限，实例只在内存中记录中断。可见时由宿主复核，切回也重新读取。X1 的间隔策略按视图生效，因此空闲可见时也会收到间隔事件。隐藏时宿主停表。 |
| `src/manifest.ts:40` | `overview_projection.refresh.revalidate_on_visible` | 当前分区提供 `background_task` 投影。打开总览时重新读取本插件供数。 |
| `src/manifest.ts:42` | `mainline.tasks_action` 指向现有 `images.background.tasks`，`refresh.revalidate_on_visible` | 主线能发现同一份后台任务。重新打开会按当时的时间计算运行中及近期结束的记录。 |
| `src/manifest.ts:41`、`src/search.ts:7` | 搜索源 `images.search.entries` 声明 `refresh: {}` | 搜索按任务的精准失效重读本插件切片，无定时或焦点触发。Manifest 与动作共用同一份 `kinds` 和动作名。 |

这些读取都来自本地，未声明 `refresh.action`，刷新不会请求图片厂商或产生生成费用。images 没有独立首页卡片或徽标供数。首页标题栏使用的后台任务归主线任务来源，无须加 `home` 或 `badges`。

| 写入入口 | 失效声明与发送时机 |
| --- | --- |
| `jobs.start`、`jobs.cancel`，见 `src/actions.ts:40`、`src/actions.ts:41` | 两者声明 `invalidates: []`。相同受理请求能重放，停止已结束的任务也能成功。只有插入、状态转换或重启恢复真正改到行时，事务提交后才以 `image_job` 和具体 ID 通知目录、总览、搜索、主线。后台成功、失败及到期处理沿用这条路径。见 `src/refresh.ts:4`、`src/store.ts:39`、`src/store.ts:120`、`src/service.ts:296`。 |
| `jobs.delete`，见 `src/actions.ts:42` | 成功删除声明同一组四个 topics。X1 用动作的 `image_job` 和输入的 `id` 定位已消失的行。若数据库已经提交、随后清理图片文件失败，动作不会有成功通知，插件在当前授权仍有效时补发已发生的删除并保留原错误。见 `src/service.ts:174`。 |
| `connections.save`、`connections.delete`，见 `src/actions.ts:36`、`src/actions.ts:37` | 两者声明 `invalidates: []`。配置属于本人设置，多个分区共用。实际提交触发各活跃实例的 `personSettings.onChange`，只给该实例的目录服务列表发 `person_setting / connections`。新建请求重放不写设置，分阶段删除已生效的步骤仍能被看到。见 `src/plugin.ts:44`。 |
| 平台连接卡，见 `src/browser/connections.ts:230` | 本页实际连上账号后调用 `host.invalidate`，指定 `view:directory` 与对应的 `image_connection`，本页直接读回服务。浏览器取消连接时不通知别的页面。 |
| `images.images.save_copy`，见 `src/actions.ts:32` | 图片本身没有改动，副本由接收方写入。该命令沿用宿主默认的本插件刷新，不声明聚合面。 |

## 前端与分页

- `src/browser/client.ts:13`、`src/browser/client.ts:42`、`src/browser/types.ts:16` 使用 X1 的 `host.onRefresh`。只有 `self` 或本目录的通知进入处理器。给了任务 ID 就读相应记录，服务变更只读服务列表。未给 target 时读服务、已展开的历史和当前选中记录。各异步读取在写界面前核对事件信号、页面和分区。首屏在第一次可见时读取一次，保留的 `whenVisible` 还给账号卡提供隐藏时的取消信号，后续可见刷新由宿主投递。
- `src/actions.ts:22`、`src/actions.ts:38`、`src/actions.ts:63`、`src/routes.ts:20` 将 `images.jobs.list@1`、`GET /jobs` 统一为 C1 的 `PageRequest` → `Page<ImageJob>`。现在返回 `items`、`next_cursor`。没有保留旧 `jobs` 字段。默认每页 30 条，调用方可指定 `page_size`。见 `src/limits.ts:15`、`README.md:21`。
- `src/database.ts:21`、`src/store.ts:16`、`src/store.ts:56`、`src/service.ts:145` 使用创建时间和 ID 双列降序索引。游标保存上页最后一条的这两个值，同时间的记录也有确定次序。新插入任务、删除上页末行都不移动续页边界。SQL 只多读一行判断有无下一页，非法游标返回现有的 `images.invalid`。
- `src/ui.ts:46`、`src/browser/commands.ts:140`、`src/browser/jobs.ts:55` 提供“查看更早的生成记录”。翻页追加，整面刷新保留已经展开的条数。来自搜索的记录可以按 ID 直接打开，无须先翻到对应页。见 `src/browser/commands.ts:85`、`src/browser/commands.ts:165`。
- `src/browser/page.ts:18`、`src/browser/jobs.ts:77`、`src/browser/jobs.ts:113`、`src/browser/list.ts:42` 让翻页与通知按顺序读取，按 ID 合并变更，保留未变的行、缩略图和滚动位置。连接列表内容相同时保留原控件。选中的详情可独立于当前页存在，快速完成的后台结果也不会被晚到的“已受理”回执改回运行中。见 `src/browser/result.ts:90`、`src/browser/jobs.ts:35`、`src/browser/compose.ts:54`、`src/browser/connections.ts:123`。
- 三语增加“查看更早的生成记录”和“记录暂时无法打开”，同时更新动作的分页说明。见 `locales/zh.json:61`、`locales/en.json:62`、`locales/ja.json:61`。随包行为说明在 `README.md:66`。

### 其他列表为什么没有改格式

| 动作 | 现状与边界 |
| --- | --- |
| `images.connections.list`、`images.connection.usages` | 前者履行生图角色的 `{connections}` 合同，后者按一个账号查全部使用位置。二者都没有在读出时丢弃记录。插件现有 20 个服务上限在保存时明确报错。见 `packages/contracts/src/platform/plugin-role-protocols.ts:139`、`src/actions.ts:56`、`src/connections.ts:86`。 |
| `images.search.entries`、`images.files.entries` | 已通过共享合同使用 `cursor / limit`、`entries / next_cursor / collection_revision`，所有结果可翻完。共享 helper 当前先收集完整条目再计算集合 revision、切页，深页仍有全量计算成本。见 `src/search.ts:28`、`src/search.ts:31`、`packages/contracts/src/platform/search-sources.ts:135`、`packages/contracts/src/platform/file-sources.ts:119`。 |
| `images.background.tasks` | 共享合同仍为 `{} → {source, tasks}`，没有分页输入，返回 schema 仍有 `maxItems: 500`。images 返回本分区正在生成和结束十分钟内可报告的任务，未自行截断。要让主线按共同游标翻页，须连同共享合同与读取方一起改。见 `src/actions.ts:64`、`src/background.ts:16`、`packages/contracts/src/platform/background-tasks.ts:121`。 |
| `jobs.get`、图片和文件正文等单对象查询 | 按已知 ID 读取单一任务或文件，无续页。搜索摘要和总览标题仍是展示用摘要，目录详情能看到完整提示词。 |

## 已删除

- 去掉客户端 `schedulePoll`、进度定时器、手动清表和重复挂在可见回调里的历史重读。结果页保存副本按钮的复位计时仍服务于按钮反馈，与读取无关。被删代码没有独占的三语词条。
- 去掉总览写入前的计数、找最旧行、按容量删除旧行，以及仅证明“第 501 条挤掉第一条”的 AP-14 测试。现在直接走共享 `overviewRows.upsert`。十分钟报告期限仍是插件的业务含义，生成历史本身不靠它清理。见 `src/overview.ts:22`、`tests/images-background-reports.test.ts:67`。
- 历史动作和 HTTP 只返回新合同，前端不再全量取历史后覆盖整个列表。

## 统筹验证清单

以下用例均未在本线运行。

| 测试文件 | 需要验证的行为 |
| --- | --- |
| `tests/images-background-reports.test.ts:67` | 501 个仍应上报的 ID 均保留。同文件第 76 行验证并列时间、页末删除和新插入；第 92 行验证回滚与无变化恢复均不通知；第 108 行验证删除已提交、文件清理失败时只通知一次。 |
| `tests/images-plugin.test.ts:55`、`tests/images-plugin.e2e.test.ts:22` | HTTP 两页及跨分区隔离。真实浏览器覆盖页外详情、继续翻页、从外部删除、帧按 ID 读取和未变行的 DOM 身份。 |
| `tests/images-actions.test.ts:65`、`tests/images-service.test.ts:21`、`tests/images-mcp.test.ts:50` | 动作、运行服务与 MCP 都返回新分页格式，重放、授权、真实图片与分区隔离沿用原断言。 |
| `tests/security-invariants-images-sync.test.ts:28`、`tests/security-invariants-images-copy.test.ts` | S-128 同步回读校验完整单页，删除、复制和权限边界仍须回归。 |
| `tests/images-client-bundle.test.ts`、`tests/images-actions.e2e.test.ts`、`tests/images-result-whole-characters.e2e.test.ts`、`tests/images-concurrency.test.ts` | 浏览器产物、服务账号卡、生成详情和并发受理。 |
| `tests/plugin-image-generation.test.ts:56`、`tests/ui-client-lifecycle.e2e.test.ts:131` | 两个共享文件由统筹适配后运行。Host 生图端口测试第 56、68 行仍读 `.jobs`。生命周期夹具第 141、172 行仍返回 `{jobs}`，第 149 行模拟宿主缺 `root / onRefresh / invalidate`。夹具需驱动 X1 的可见、隐藏、卸载语义，保留原有取消和过期响应断言。 |

## 平台缺口与静态证据

1. **总览写入上限直接影响能否受理任务。** `packages/contracts/src/platform/plugin-overview.ts:25` 定义 500，`packages/plugin-sdk/src/overview-rows.ts:42` 在同分区同类第 501 个新行抛错。这与任务写入同一事务。请统筹合入公共上限拆除后验证 S03。插件继续用公共 writer。
2. **冷分区同步后的即时通知尚无插件端提交出口。** 同步接收与删除在宿主事务内执行，`PartitionSyncContext` 提供的服务没有 UI 或提交后回调。见 `src/replication.ts:25`、`packages/contracts/src/platform/plugin.ts:189`。目录下次可见刷新、间隔复核或手动刷新能读到已同步的历史。聚合面能否在远端接收后立即得到失效，需统筹在同步提交出口核对。
3. **验证范围。** `git diff --check` 通过，三份语言 JSON 可解析，已核对新增文案、C1 类型的公开导出和 X1 iframe 的订阅、退订、信号、可见策略。参考 `packages/contracts/package.json:97`、`packages/contracts/src/platform/refresh.ts:51`、X1 的 `packages/plugin-sdk/src/ui/refresh.ts:8` 与 `apps/workbench/src/browser/plugin-frame/child.ts:119`。构建、类型检查、测试、真实浏览器操作均留给统筹。没有 S- 用例执行结果。
4. 本包 API 快照 `tooling/gates/api/plugins/native/images/contract.txt:1` 仅覆盖 `src/contract.ts` 的公开数据类型，本次该文件没有变化。动作在 HTTP、Web、MCP 上的返回格式确已改变。按只做静态自查的约定未运行 `pnpm api:update`。统筹更新统一手册时可补充宿主跳过来源页、首屏由页面自行读取，以及历史动作使用 `next_cursor` 的示例。

