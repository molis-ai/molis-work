# 第 113 批 · Work Brief 刷新线交付报告

负责人为 Work Brief 执行写手，合入与运行验证归统筹。插件代码和两个已有测试文件已改好，保留在当前工作树。实际分支为 `b/113-pl-work-brief-1205`，基于 `origin/main` 的 `f719856204`。任务描述中的分支名为 `a/113-a-1205`。本次沿用实际检出的分支。

以下 `src/`、`locales/` 和 `README.md` 相对于 `plugins/native/work-brief/`，其他路径相对于仓库根目录。

## 刷新由谁发、由谁读

| 位置 | 声明或行为 | 理由 |
| --- | --- | --- |
| `src/manifest.ts:71`、`src/browser/client.ts:208`、`src/browser/reads.ts:80` | 导航视图 `brief` 声明 `revalidate_on_visible: true`。首次挂载读一次，随后订阅 `host.onRefresh`，由页面生命周期退订。 | 切回页面需要看到保存结果和当前可读的依据。失效通知只匹配 `self` 或 `view:brief` 及正在显示的简报。尚无主简报时允许读取首次创建通知。未给目标时重读当前正文、比较、选中的旧版及已展开的目录。 |
| `src/manifest.ts:45`、`src/presentation.ts:81` | 首页 `home.refresh = {}`。 | 首页从分区库读取主简报开头、待处理数和专题预览，已有本地供数动作。 |
| `src/manifest.ts:44`、`src/store.ts:39` | 个人总览 `overview_projection.refresh = {}`。 | 总览读取主简报版本随事务写入的投影。 |
| `src/manifest.ts:46`、`src/presentation.ts:15` | 搜索源声明 `list_action: "work-brief.search.entries"` 和 `refresh: {}`，与已有搜索动作共用对象类型声明。 | 搜索从本地的简报记录和现行版本生成条目。 |

三个聚合块接受手动刷新和精准失效。插件没有主线或徽标供数，也没有周期、聚焦或远端拉取策略。页面原有「刷新简报」按钮有独立业务含义，经 `work-brief.briefs.refresh` 重读各来源，有差异才存新版。打开界面或刷新聚合面只读已保存的数据。上述行为记在 `README.md:43`。

| 命令及位置 | 如何失效 |
| --- | --- |
| `briefs.save` · `src/actions.ts:77`、`src/briefs.ts:159` | `invalidates: []`，由实际提交分支通知。新版本更新其所在面，待处理提案只更新本插件。相同请求重放，包括事务中发现已有结果，均沿用原回执。 |
| `briefs.refresh` · `src/actions.ts:81`、`src/briefs.ts:223`、`src/briefs.ts:231` | `invalidates: []`。只有实际提交了新版本才通知。读取期间若另一调用已写入相同内容，本次返回 `changed: false` 并跳过通知。 |
| `briefs.edit` · `src/actions.ts:85`、`src/briefs.ts:237` | `invalidates: []`。新增、改写、删除句子发布了新版才通知。删除已不存在的句子返回当前简报。 |
| `proposals.resolve` · `src/actions.ts:89`、`src/briefs.ts:255` | `invalidates: []`。放弃提案只影响本插件，采纳提案会发布新版本。 |
| `versions.fix` · `src/actions.ts:93`、`src/fix.ts:62`、`src/fix.ts:89` | `invalidates: []`。首次固定改变固定标记、搜索修订和更新时间。重复固定，包括事务中发现已固定，返回同一成果。 |
| `next.run`、`next.set` · `src/actions.ts:94`、`src/actions.ts:97`、`src/next.ts:75`、`src/next.ts:87` | 保留决定 7.1 的默认 `self`。这两个动作改变简报上的处置记录，返回 `brief_id` 并声明结果对象，让宿主只通知该简报。被执行的其他插件动作自行通知其消费者。 |

前五个动作的空数组关闭宿主无条件发出的默认通知。事务提交后，`src/briefs.ts:128` 和 `src/plugin.ts:38` 经 `services.ui.invalidate` 附上 `{ kind: "brief", id }`，只送以下范围。

| 已提交的变化 | topics | 聚合面刷新依据 |
| --- | --- | --- |
| 主简报新版 | `self, home, search, overview` | 页面正文、首页开头或统计、搜索修订及跨分区总览投影可能变化。 |
| 专题简报新版 | `self, home, search` | 首页专题排序或待处理总数、搜索条目可能变化。总览投影只收主简报。 |
| 提案新增、替换或撤下 | `self` | 提案只呈现在对应简报内。 |
| 首次固定版本 | 主简报 `self, search`，专题另加 `home` | 搜索条目的记录修订和时间更新。专题更新时间还参与首页排序。固定操作不改主简报总览行。 |

浏览器的业务写入全部经动作，发起页读取自己的写入结果，其他页签和聚合面由宿主投递。页面没有额外调用 `host.invalidate`。后台重读在每次异步返回后检查 `event.signal`、页面生命周期和读取序号。编辑或写入期间收到的通知在结束后处理，同一提案仍适用的选择、编辑框选区和版本菜单滚动位置会保留。实现见 `src/browser/reads.ts:27`、`src/browser/page.ts:46`、`src/browser/client.ts:19`、`src/browser/types.ts:15`。

## 列表与数据完整性

| 动作 | 改动与理由 |
| --- | --- |
| `work-brief.briefs.list` | 采用 contracts 的 `PageRequest → Page<BriefRecord>`。主简报在前，专题按更新时间倒序，同一时间按 ID 排序。SQL 使用完整排序键作为游标；默认每页 20，可传页大小，末页返回 `next_cursor: null`。插件导航页只显示分区主简报。位置见 `src/actions.ts:31`、`src/actions.ts:64`、`src/briefs.ts:135`、`src/store.ts:73`、`src/database.ts:32`。 |
| `work-brief.versions.list` · 新增 | 采用 `PageRequest → Page<BriefVersionHead>`，可指定简报，默认读取主简报，按版本号倒序续读。历史菜单展开才读第一页，「查看更早版本」沿游标追加，选择任一版再读其正文。见 `src/actions.ts:66`、`src/briefs.ts:136`、`src/store.ts:120`、`src/browser/reads.ts:8`、`src/browser/brief.ts:17`、`src/browser/client.ts:151`、`src/styles.ts:40`。 |
| `work-brief.briefs.get` | 单版详情及可选对比不再附送整份版本目录。句子、依据、人工修改、下一步处置和版本差异均按一次详情请求完整返回，引用仍按调用者权限复核。见 `src/actions.ts:69`、`src/briefs.ts:141`。 |
| `work-brief.search.entries` | SQL 按稳定 ID 翻页，只为本页条目读取正文并生成搜索摘要。对外沿用搜索宿主实际调用的 `SearchEntriesInput / SearchEntriesPage`，字段为 `cursor, limit` 与 `entries, next_cursor, collection_revision`。集合修订覆盖所有可索引简报的 ID 和修订号，每页仍需扫描这些小字段。见 `src/presentation.ts:89`、`src/store.ts:88`、`src/store.ts:93`、`packages/contracts/src/platform/search-sources.ts:31`、`horizontal/search/src/index.ts:713`。 |
| `work-brief.presentation.overview` | 首页摘要是单个预览。简报数和待处理数改用 SQL 对整个分区统计，专题只读取首页合同接受的预览 ID。见 `src/store.ts:82`、`src/presentation.ts:81`。 |
| 其他读取 | `presentation.values` 按调用方给定的对象取展示值，`subject.read` 使用既有正文偏移读取合同，`artifacts.preview` 读取一个固定成果。搜索条目的 400 字是摘要，正文可经 `subject.read` 分段读取。同步传输该简报的完整状态，以现行同步合同为准。见 `src/presentation.ts:74`、`src/presentation.ts:95`、`src/fix.ts:40`、`src/replication.ts:136`。 |

视图 ID 由浏览器和 Manifest 共用，公开包入口保留既有导出并提供两个列表元素类型，见 `src/identity.ts:5`、`src/index.ts:1`。新动作纳入原有只读权限组，动作说明、版本按钮已补全中英日三语，见 `src/manifest.ts:39`、`src/manifest-action-text.ts:3`、`locales/zh.json:152`、`locales/en.json:182`、`locales/ja.json:177`。

## 清理

- 移除页面的 `scope.whenVisible` 自行重读，以及按动作名前缀匹配的 `molis:assistant-effect` 监听。原 E2E 中手工广播该事件的代码一并删除。页面只保留提示条消失用的计时器。见 `src/browser/client.ts:208`、`src/browser/page.ts:75`、`tests/work-brief-page.e2e.test.ts:172`。
- 删除详情内嵌的全量版本数组、搜索先装载全库正文再切页和首页先装载全部简报再统计的路径。删除版本差异渲染只取前 12 项的切片，所有差异都能看见。见 `src/briefs.ts:141`、`src/presentation.ts:81`、`src/browser/brief.ts:157`。旧刷新监听没有专属常量或三语词条。

## 静态自查与统筹验证

已核对 C1 导出、SDK 类型及 X1 实际传入的宿主方法。X1 可对照 `apps/workbench/src/browser/plugin-frame/child.ts:119`、`packages/plugin-sdk/src/ui/refresh.ts:36`、`apps/local-host/src/plugin-refresh.ts:30`。三语 JSON 解析和新增文案键核对通过，`git diff --check` 通过。当前插件没有独立的 `tooling/gates/api/plugins/native/work-brief/` 快照。新文件 `src/browser/reads.ts` 尚未纳入 Git，统筹提交时一并加入。

按分工，类型检查、构建和以下运行验证均待统筹合入 X1 后执行。

| 测试文件 | 核验内容 |
| --- | --- |
| `tests/work-brief-plugin.test.ts` | 第 66 行覆盖动作实际发出的范围、对象、无变化及幂等，第 111 行覆盖同时间排序、翻页期间新增专题和搜索修订。第 733 行的既有长历史用例逐页核验版本顺序。还覆盖权限、固定、同步和总览。 |
| `tests/work-brief-page.e2e.test.ts` | 已有桌面、窄屏用例。第 172 行起经真实助理写入通知看到提案，第 253 行起覆盖无关目标、读取中止和全页刷新，第 283 行起覆盖第 15 项差异、编辑中跨页更新及翻页打开第一版。 |
| `tests/ui-text-locale-files.test.ts` | 包手册要求的语言资源检查。 |
| `tests/plugin-refresh-contract.test.ts`、`tests/project-home-start.e2e.test.ts` | 合入批次时交叉核验共享刷新合同及项目首页。 |

## 平台缺口与存疑

- 首页供数的 `PresentationOverview` 是单个预览，输入没有游标。现行平台合同最多接受 5 个专题、8 句，每句 600 字、4 个来源。总览表字段同样受平台的 500 字标题、2,000 字摘要限制。完整简报、版本、专题清单均可经插件动作读取；如果要求在聚合面直接翻尽内容，需要统筹处理相应平台合同及读方。见 `packages/contracts/src/platform/presentation.ts:16`、`packages/contracts/src/platform/presentation.ts:99`、`packages/contracts/src/platform/plugin-overview.ts:29`、`src/presentation.ts:62`、`src/store.ts:45`。
- 远端同步应用发生在宿主事务内。插件的 `collection` 回调没有提交后的通知点。统筹需核实同步宿主是否在成功提交后通知已打开的简报页及聚合面；当前实现没有在事务中提前广播。见 `src/replication.ts:136`、`src/replication.ts:177`、`packages/contracts/src/platform/plugin-sync.ts:152`。
- `host.invokeAction` 的公开调用参数没有读请求的 `AbortSignal`。本页可以在中止后丢弃返回结果、停止后续重读和界面更新；已经发出的只读请求由宿主收尾。见 `packages/contracts/src/platform/ui.ts:54`、`src/browser/reads.ts:27`。
- 共享文档由统筹同步。`specs/work-brief/contract-design.md:129` 仍描述旧列表与详情内嵌历史，需要记入新分页动作和下一步结果的简报 ID。`skills/molis-plugin-dev/ui.md:197` 仍并列过渡期刷新写法，可在宿主切换完成时更新。
