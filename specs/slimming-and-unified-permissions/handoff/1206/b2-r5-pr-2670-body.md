第 113 批 113-6 ④「插件适配统一刷新与分页」中 B2 负责的 5 个插件：Feed、Inbox、Pages、PPT、Form。以 main 上 X1（#2646）的协议为准，参考 #2654 的做法。

## 每个插件做了什么

| 插件 | Manifest 刷新声明 | 写入后的失效 | 分页 | 删掉的 |
|---|---|---|---|---|
| Feed | 目录视图：重新可见时，以及收到 `HOST_CONNECTION_CHANGED_EVENT` 时；首页、总览 `scheduled_run`、主线：重新可见时 | 命令一律 `invalidates: []`。事务内收集实际变化的 `{kind,id}`，提交后再 `services.ui.invalidate`，按 self/search/home/overview/mainline 分开发。页面命令、定时拉取、连接器回调、监听器恢复共用这条路 | 消息列表、阅读器材料、规则、推荐、判断目录、拉取历史改用游标（默认 200 条，沿用原首屏）；「显示更多」 | 保存后下一帧整面重读、`whenVisible` 里的自行重读、`view_changed: false`、数字偏移翻页与三语「上一页／下一页」、每个来源只留 8 次拉取历史、总览里 200/250 行的插件自设上限 |
| Inbox | 目录、首页、主线：重新可见时；搜索源动作 `inbox.search.entries` 的 `search_source.refresh`：重新可见时 | 状态命令声明 `["self","search","home","mainline"]` 加 `result_subject`，由平台在成功后刷新该事项。入箱、判断、生成文稿在提交且确有变化后才发失效 | `inbox.list`、`inbox.pages.results`、`inbox.judgment.recommendations` | 文稿历史 `.slice(0, 12)`、每次重新可见时自行重读、页面写入后不带目标的广播、路由层无条件的 `changed()` 回调 |
| Pages | 目录：重新可见与获得焦点时；评论侧栏、搜索源动作的 `search_source.refresh`：重新可见时 | 文档、文件夹、评论、生成记录：提交后按实际变化的对象发 `self`/`search`/`view:comments`/`view:directory` | 文档、文件夹、评论、生成记录、模板、固定版本六类列表；「显示更早版本」 | 目录自建的 `visibilitychange`、`focus`、助理写入与放置变化重读；刷新时重设正在编辑文档的路径（改为在现有 `EditorView` 里吸收变化并保住选区） |
| PPT | 目录、搜索源动作的 `search_source.refresh`：重新可见时 | 新建类命令 `["self","search"]`；条件写入用 `[]`，提交后再发 | `ppt.list`、`ppt.outline_pages`；「显示更多」 | 放置变化与模型就绪时的整表重读；放映模式 250ms 的守望定时器（改由 `scope.whenVisible` 的清理回调退出） |
| Form | 目录、搜索源动作的 `search_source.refresh`：重新可见时 | 同 PPT。答卷提交与导入只在确有新答卷时发 `self` | `form.list`、`form.results`（统计仍覆盖全部答卷，CSV 仍导出全部）；「显示更多」 | 放置变化与模型就绪时的整表重读；文本与日期答案预览只显示最后 3 条的截断 |

保留未动的：单次输入的字数与字节上限、安全与物理底线、给模型的上下文预算、`LIMIT 1` 存在性判断、标题等字段的字符规整，以及平台合同上的上限（`PRESENTATION_LIMITS.overview_subjects`、总览每类 500 行）。搜索的 `*.search.entries` 和工作流内容站的 `list` 保留各自的公开合同。

`select-item` 的选择处理全部保留。5 个插件里原本都没有响应 `detail.invalidate` 的分支。

## 按 C3（#2662）收口

合入含 C3 的 main 后，Manifest 不再有 `search` 块和 `mainline.events_action`：搜索源的刷新策略改写在各自 `*.search.entries` 动作的 `search_source.refresh` 上，主线块只留 `refresh`，工作事件动作仍由它自己的角色被主线找到。为这些块抽出的 `*SearchSource` 常量与 Feed 的 `feedSearchKinds` 一并删掉。

**搜索索引的时序：采用 #2658 的 `ShellEvents.raised`。** 搜索源声明了 `search_source.refresh` 后，索引会信任自己列出的版本，所以必须在主人发起变更的同一刻就知道。原来要等推给页面的事件帧合并完、对象核验完才知道，`system-search-host` 因此失败：Pages 改了正文，紧接着搜旧词还能搜到。

下面这些文件逐字取自 #2658 分支头 `3e9a9fa50e`，哪个 PR 先合，另一个都能干净合入：
- 平台：`apps/local-host/src/shell-events.ts`、`search-actions.ts`、`runtime-sync-registration.ts`（同步来的行也通知搜索），以及 `apps/local-host/README.md` 的对应段落。去掉了 `ShellEvents.listen`。
- 测试：把 `listen` 改成 `subscribe` 的 13 个测试文件与夹具，以及 `runtime-sync-reference` 里 BCDR-01（同步来的行能被下一次搜索找到）。

## 合批时补的修复

- **跨包消费方随新形状一起改**（谁改字段，谁在同一个 PR 里改完）：
  - Feed 读 `inbox.list`、Inbox 读文稿生成 role 的 `generations.list` 时，都沿 `next_cursor` 读完。
  - 重生了路由表快照。Feed 的 API 快照已随 #2667 从 main 删除，合并时依 main 一并删去。
  - 约 30 个跨包测试和夹具改为读 `items`，只改取数方式。
- **Feed**：提交后不再重新调用 `beforeEffect`。定时拉取传进来的来源守卫会被本次提交改动而自锁，结果限流退避的唤醒被误判成 `feed.source_changed`。现在只在取消信号已中止时不发通知；失效通知不是业务写入。
- **Inbox（RAC-808）**：状态命令原先在写入后调用 `services.ui.invalidate`。宿主处理它时会再问一次调用方的授权，于是出现了「写入之后的检查点」，安全用例因此判定一次已经写入的变更没有被拒绝。改为在动作上声明 `invalidates` 和 `result_subject`，由平台在成功后发送，调用写入之后不再问调用方。
- **Pages**：判断「保存无变化」原先比较原始 JSON，按编辑器结构比较才对。默认属性写不写出来不再算改动，不会因此多出一个版本（QEA-70）。
- **PPT**：因选择而打开演示稿时，和点击行一样把编辑区标为忙碌，结束后再放开。
- **Form**：导出答卷类型 `Results`，供填写页引用。
- **提交后的失效通知不再掩盖已成功的写入（安全评审）**：宿主处理 `ui.invalidate` 时会重新核验调用方。写入提交后调用方若已被撤权，这一步会抛错，调用方便以为写入失败而重试。Feed 的 `commitAs`、PPT 与 Form 的 `notify`、Inbox 的失效辅助函数，现在和 Pages 一样接住这个错误：只是不发通知，写入照常生效、结果照常返回。新增的测试：`form-draft-questions`（撤权后草稿题目只写一次，已答的问题组不能重复使用）、`feed-runtime-ports`、`ppt-actions`，以及 `inbox-action-scenes` QEA-91（通知被拒时，判断与流水照常记下）。
- **Feed 拉取历史分页（安全评审）**：目录里每个来源只读最近 20 次拉取（`FEED_SOURCE_RUN_PAGE_SIZE`，这是 Feed 自己定的页大小），各来源从哪里接着读记在 `run_cursors` 里。来源面板的「显示更多」整页再读一次，用 `runs` 参数指明这个来源从哪里接着读更早的拉取。`FeedApplication.snapshot()` 默认只返回第一页消息，并带上 `next_cursor`。删除了一次读完全部历史的 `runHistory`。
- **Feed 总览**：`overview_projection` 加上 `revalidate_on_focus`。原本已排定、时间却已过去的拉取，在没有写入时也会在回到页面时更新。

## 断言与 S- 编号用例的改动（请统筹过目）

**只改了取数路径、安全断言原样保留的 S- 用例：**
- `tests/security-invariants-attention-inbox.test.ts:204`、`:670`（S-attention-handling、S-inbox-entry-key）：`.entries` → `.items`
- `tests/runtime-plugin-http-discovery.test.ts:395`、`:643–644`（S-47）：`.forms` / `.presentations` → `.items`
- `tests/inbox-action-scenes.test.ts:263`（S-inbox-entry-key）：建议读取取 `.items`
- `tests/assistant-thread-reply.test.ts:118`、`:133`（S-18-102-02/03）：`.threads` → `.items`
- `tests/home-mcp-actions.test.ts:168–169`（注释 S3）：`.entries` → `.items`

**main 上已有、本 PR 改了期望值的断言（行为按设计改变）：**
- `tests/inbox-evaluate-reads.e2e.test.ts` BFP-01：判断后整页读取次数由 1 改为 0。统一刷新只重读被判断的事项，不再读整页；「通知在 20 条建议显示之后」的断言不变。
- `tests/context-ledger.test.ts`：原断言「超大请求也只拿到 200 条」改为拿到全部 405 条，并补了游标续读与材料游标分批的断言。属于删除插件固定条数截断，依据 AGENTS「业务限额主权归插件……严禁静默截断插件数据」和统筹派活原话「删掉插件自己的轮询、location.reload 和固定条数截断」。
- `tests/plugin-query-consumers.test.ts`：舞台路由改用游标，原来针对数字偏移的三条拒绝用例换成针对 `page_size` 的非法值和已废弃的 `offset`，其余拒绝用例不变。
- `tests/personal-plugins-review-fixes.test.ts:233/235`：Pages 和 Form 的请求函数多了第 4 个参数 `AbortSignal`，正则随之更新。

**本 PR 自己新加的断言，后来随设计调整的：**
- `tests/inbox-plugin.test.ts:211`：同一状态重复提交，现在会再刷新一次该事项（平台按声明发送）。原先断言「不多发」，与 RAC-808 冲突，取 RAC-808。
- `tests/feed-runtime-ports.test.ts`：「提交后取消」的场景改为在写入过程中取消，断言不变：结果保留、不发通知。

## 完整测试 47625525164（头 48ab316aa2）的分类与处理

14 个分片加 Sync Worker 的失败全部与本 PR 有关，没有 main 上本来就红的：同一时段 main 系的其他集成分支（113-k-studio 47628991249、113-b1 47624571751、113-bc4 47624423044 等）完整测试全绿。

**产品回归（本 PR 引入，已修）**
- **Feed 读局部文档，替换了宿主的可信文档**（分片 52 RAC-2516 拖拽把手、潜在影响连接槽授权）。宿主把页面每次带参数读到的文档存为可信文档，Frame 素材投影和连接槽核验都以它为准；Feed 只读一行或一个来源时，可信文档变成片段，Goal Frame 的拖拽把手全部被拒。改为每次都读整页：刷新、「显示更多」（同一读取加深一页）、来源「更早的拉取」（整页读取，带 `runs={"source_id","cursor"}`）都读整页。删掉了局部读取的 `part`（index / messages / item / source / source-panel）、客户端的拼装逻辑，以及只为它存在的 `FeedQuery.window`、`SourceQuery.ids`。页面路由参数最多 4 个，所以拉取历史的位置合成一个 `runs` 参数。
- **Feed 被刷新接管的详情读取不再标已读**（分片 8 FULL16）。刷新接管时以 `read=false` 重读详情，打开时欠下的「标为已读」丢了。现在记下欠着的已读，谁读完详情谁兑现；人手动标未读后不会被刷新再标回去。
- **Feed 新加账号来源时，连接卡所在的账号槽被整页重绘换掉**（分片 18 ASC-70）。重绘时保留仍有连接卡的账号槽，卡结束后再随下一次读取更新。
- **Feed 选好账号后选择器不更新**（本机复跑 RAC-2518 发现）。账号绑定在宿主那边，不在页面文档里；选好后文档读回来没变就不重绘，选择器仍是旧的。现在选好账号后先清掉该账号槽的「已读过」记号，随后重读宿主的绑定。
- **PPT 抢走了平台的行选择**（分片 30 QEA-72）。列表里有这一行时交给平台像点击一样处理；只有列表读完后仍不在页内的演示稿才由 PPT 直接打开（保留忙碌状态）。
- **Pages 两个动作的描述太短**（分片 19）：补成说明读了什么。
- **宿主投递失效前的对象核验读取被记成本人的真实工作**（分片 44 context-onboarding OCL-02）。Pages 的失效带上对象后，宿主会以本机本人身份读一次 `pages.subject.read` 核验谁能收到；这次读取在导入期间被记为 `real`。`apps/local-host/src/attention-http.ts` 的 `shellSubjectReader` 现在在 `withObservationSource("system_check")` 里读，记为平台自检，默认查询不计入真实工作。**这一处改的是平台文件（X1 / #2658 一侧没有动这个文件），请统筹确认。**

**预期变化（测试按新合同同步，没有放宽断言）**
- `action-call-log`：`offset` 已不在 schema，非法输入改用 `page_size: 0`。
- `security-invariants-assistant-thread-offer` RAC-916-L1/L2/L3：评论线程列表是 `Page`；评论侧栏用 `URLSearchParams` 拼游标，vm 上下文补上这个浏览器全局。
- `plugin-sync-authority-lifetime`：Pages 无变化的保存不写库，第二轮冲突用不同标题。
- `list-silent-refresh`（分片 10 两条）：源码形状断言跟随新的刷新结构。
- `security-invariants-im-discussion-surfaces` IUI-02/03/10/21：PPT 失效带对象后，宿主核验读取也带 `query_only/read_only_effects`；按「讨论请求进行中」区分计数。
- `automation-recommendations-studio` AUT-07：漏改的 `.items`。
- `workbench-deferred-clients`、`workbench-frame-container`、`plugin-tab-groups` 的等待条件：Feed 首次显示不再自行重读（重新可见由平台按 `revalidate_on_visible` 派发，首次显示不派发），就绪条件去掉「至少读过一次」。
- `product-interaction` Feed 新建：Feed 的刷新一次一个，外部通知的读取排在新建自己的读取之后；改为断言两次读取都含新来源、且新建读取期间按钮保持禁用。
- `content-editing-regressions` W2-18：①回到窗口重读由平台按 `revalidate_on_focus` 在宿主窗口上派发，测试改为在宿主窗口触发 focus；②无变化的保存不再写库，未编辑的块可能以省略默认属性的形式保存，按编辑器结构比较整篇文档。
- `workbench-frame-container` FBR-05：冷启动选择器翻第二页现在带 `cursor`，拒绝第二页的模拟改认 `cursor`。
- `feed-capture` FBR-07：无关消息的失效现在只读一次整页，不重开阅读器。
- `context-onboarding`：见上，平台自检记录只允许是 `pages.subject.read` 查询，其余仍须全部是 `imported`。
- Sync Worker integration：`s.list(project.project_id)` 原本忽略参数，Pages 的 `list` 多了分页重载后把它当成分页请求；改为 `s.list()`。本机缺 wasm 工具链，没有在本机跑这一项。

**需要平台补的（新增）**
- 平台的 `revalidate_on_focus` 只听宿主窗口的 `focus`。焦点在插件 iframe 里时，切回应用触发的是 iframe 窗口的 `focus`，宿主收不到；原先 Pages 在自己页面里听，现已删除。需要由 `plugin-frame` 子侧把窗口获得焦点转给宿主（X1 一侧）。

## 等 #2627

Feed 和 Inbox 的 Manifest 与 #2627、#2657 会撞文件。本 PR 没有动权限声明、个人空间规则或规则编辑区。#2627 合入后我会合一次 main。

## 需要平台补的（列给统筹，本 PR 未做）

- 跨设备同步提交后，宿主只发不带对象的 `self`，搜索、首页、主线、总览要等下一次刷新才更新。插件拿不到「同步已提交、且确有变化」的信号（PPT、Form、Pages、Feed 都提到了）。
- 别的插件直接写 Attention 之后，已打开的 Inbox 没有可订阅的通用事件，只能等手动刷新或页面重新可见。
- 工作流内容站 `list`、主线 `WorkEventCollection` 仍然一次返回全量；要端到端分页，需改公共合同。

## 本机验证（头 f9179c91f6，基于 origin/main 1aa1197e22）

- `pnpm build` 通过；`pnpm health:check` 通过（`unknownCasts`、`handwrittenActionInputs` 比 merge-base 更低）；`pnpm boundary:check` 通过；`pnpm secrets:check` 通过。
- 已重生路由表快照（API 快照目录已随 #2667 删除）。公开 API 只有 Feed 的 `contract` 有变化：`FeedQuery.get` 的材料参数与 `materials(…)` 由数字偏移改成游标 `cursor`。仓内调用方已同步，没有外部作者在用。
- 逐个文件运行（`node scripts/run-tests.mjs`）：
  - 5 个插件自己的全部 112 个测试文件（`tests/{feed,inbox,pages,ppt,form}-*`）
  - 本 PR 改过的约 30 个跨包测试
  - 平台聚合相关的 13 个：`plugin-refresh-contract`、`plugin-ui-invalidate`、`plugin-authoring`、`translation-check`、`surface-composition`、`security-invariants-plugin-pages`、`mainline-*`、`system-search*`、`home-plugin-stage-pages`
  - 结果：全部通过。`live-product-integration.e2e` 在本机跳过 1 个（需要真实产品环境）。
- 本轮（47625525164 之后）逐个复跑：上面分类里涉及的全部文件都通过。`automation-recommendations-studio.e2e` 需要专用测试浏览器（`MOLIS_WORK_TEST_CHROME`），本机没有，交 CI；`workbench-frame-container`、`feed-capture`、`feed-source-menu-refresh` 第一次在本机负载约 38 时超时，空闲后复跑全部通过。
- 完整测试由统筹起。

🤖 Generated with [Claude Code](https://claude.com/claude-code)
