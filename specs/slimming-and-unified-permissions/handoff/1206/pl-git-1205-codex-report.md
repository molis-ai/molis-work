# 第 113 批插件刷新线交付报告

执行写手为 Codex。改动留在 `b/113-pl-git-1205` 的工作树。Git 和 Diff 已接入 C1 刷新合同，Git 的三个页面列表已分页。text-stats 和 shelf 没有在库的原生插件包。按分工只做了静态自查，类型检查、构建、运行回归和合并由统筹接续。

下列位置相对当前工作树。Git、Diff 两节中的 `src/`、`locales/` 和 `README.md` 相对各自插件包。

## Git

### 刷新与失效

| 改动位置 | 行为与理由 |
| --- | --- |
| `src/manifest.ts:150`、`src/browser/client.ts:58`、`src/browser/client.ts:71`、`src/browser/types.ts:16` | `changes` 声明 `revalidate_on_visible`。首次打开读本地仓库，切回由宿主通知。原来定时读的是宿主修订号，事件已能表达这项变化，因此没有声明定时间隔或焦点触发。没有单独的刷新动作，也不会触发远端 Git 操作。 |
| `src/plugin.ts:40`、`src/plugin.ts:55` | 上游就绪、撤回和已订阅事件只失效 `view:changes`。携带目录的变更发 `workspace` 主体。目录设置变化发 `git-directory-settings`，同时照顾跟随默认输出的页与正显示受影响目录的页。上游没有目录身份时重读本项目的 Git 视图。已结束审查继续发布原来的 Git 业务事件。 |
| `src/action-definitions.ts:105`、`src/actions.ts:184`、`src/actions.ts:203` | `git.select-diff` 声明 `invalidates: []`。成功发布并存好固定引用后，按 `git-selection` 主体失效 `view:changes`。若切换了目录，同时通知原目录移除旧入口。无法取得差异的返回值不会触发失效。 |
| `src/action-definitions.ts:113`、`src/actions.ts:115`、`src/actions.ts:130` | `git.save-result` 也声明空的自动失效名单。只有首次真正归档才发 `view:changes` 和 `git-result` 审查 ID。重复保存沿用原固定版本。打开的历史只补读受影响的已展示结果，能与正在进行的翻页衔接。 |
| `src/browser/client.ts:81`、`src/actions.ts:167`、`src/browser/results.ts:122` | 收到整面通知或流重连的无目标通知，重读当前目录、审查、操作和打开的历史。其他目录或主题不读。只变更固定选择时，原有 `git.state` 接受 `part: "selection"`，只读目录身份与保存的引用。已打开的固定差异继续显示原版本。 |
| `src/browser/client.ts:11`、`src/browser/client.ts:27`、`src/browser/page.ts:113`、`src/browser/diff.ts:56`、`src/browser/result-selection.ts:52`、`src/browser/form-drafts.ts:39`、`src/browser/draft-operations.ts:32` | 刷新受宿主通知和当前可见期两个信号约束。借给 Coding 的 Git 面板关闭时等待面板打开，读差异或准备审查时等待该次操作交还界面。目录切换、隐藏、撤权后的迟到读取不能覆盖当前界面或按旧回执清理新草稿。 |

其余命令沿用宿主成功后刷新本插件的默认行为。这个插件没有声明首页、总览、搜索、主线或徽标供数。持久变更由服务端命令完成，浏览器编辑草稿由既有草稿服务管理，因此没有重复从前端广播失效。

### 分页与删除

| 动作和位置 | 输入、输出与页面行为 |
| --- | --- |
| `git.state` · `src/action-definitions.ts:101`、`src/projection.ts:71`、`src/browser/list.ts:70` | 文件列表接受 `PageRequest`，返回 `Page<GitListItem>` 加目录、状态摘要和固定选择。游标按组和完整路径排序。同一路径已暂存和未暂存的两行均可到达。组标题显示完整组数，默认 30 行，按“查看更多变更”继续。 |
| `git.operations` · `src/action-definitions.ts:111`、`src/reviewed-actions.ts:149`、`src/browser/source.ts:54` | 操作列表按请求时间和审查 ID 倒序。首页显示六条，之后可以逐页查看。已有草稿或刚提交的操作若不在已展示页，则按 `operation_id` 定位原回执，仍核对实际结果再处理草稿。 |
| `git.results` · `src/action-definitions.ts:107`、`src/reviewed-actions.ts:164`、`src/actions.ts:106`、`src/browser/results.ts:63` | 已确定的暂存和撤销暂存结果使用相同的审查游标，默认 30 条，按需读取这页的归档。刷新保留已选记录。保存及审查回调可按 `review_id` 找到旧结果。等待中、执行中、未知的记录继续遵守原来的结果语义。 |
| `src/pagination.ts:4`、`src/routes.ts:10`、`src/browser/request.ts:23`、`src/browser/page.ts:128` | 三个列表共用 contracts 的 `PageRequest` 与 `Page<T>`。续页从上页最后一个稳定键之后读取，末页明确返回 `next_cursor: null`。插件 HTTP 路由和 Coding 借用客户端的页面动作都传同一游标和数值页长。 |

`git.summary` 是生成提交草稿、判断能否合并和选择分支所需的单仓库摘要。`git.inspect`、`git.conflict`、`git.pr-support`、`git.reconcile-index` 和 `git.writers.integration.read` 各返回一次检查或一次固定比较。提交草稿列举 30 个文件会写明剩余数，冲突提示列举八项也说明总数，完整文件可从列表查看。这些动作和提示保持原语义。两个由 Coding 消费的数组查询见后面的跨包事项。

删除了 `watchRevision`、读取 `/view-revision` 的请求与借用客户端的旧路由例外、操作列表丢掉第七条以后的 `.slice(0, 6)`、三语里的 `git.list.reading-workspace`。新分页控件在 `src/ui.ts:57`、`src/ui.ts:62`、`src/ui.ts:72`，对应文案在 `locales/zh.json:96`、`locales/en.json:120`、`locales/ja.json:116`。包内说明在 `README.md:37` 和 `README.md:39`。

删除了 `tests/git-client-bundle.test.ts:52` 对旧修订 URL 的要求。生命周期测试改为投递实际协议形状的通知。真实 Host 审批测试改为观察已暂存的文件行，保留确认、拒绝、真实索引及提交断言，见 `tests/plugin-page-reviews.e2e.test.ts:70`。

## Diff

- `src/manifest.ts:137` 和 `src/manifest.ts:140` 分别为 `browse` 和 `comparison` 声明 `revalidate_on_visible`。两处显示同一份本地比较。没有轮询、焦点触发、远端刷新动作或聚合供数。
- `src/plugin.ts:41` 和 `src/plugin.ts:45` 在上游就绪、撤回时失效这两个具体视图。就绪回调先复核当前交付。Diff 的两个业务动作均是查询，没有命令需要声明 `invalidates`。
- `src/browser/page.ts:21`、`src/browser/page.ts:58`、`src/browser/types.ts:9` 接入 `host.onRefresh`。首次可见、用户换文件及重读都保留所选索引。新输入确已缩短时沿用回到第一项的处理。其他视图主题会跳过，撤权、隐藏、被更新选择赶上的响应不能覆盖新内容。删除了每次可见都由插件直接发起读取的旧写法。包内说明见 `README.md:30`。
- `src/actions.ts:24` 的 `diff.state` 返回一个固定比较。`src/comparison.ts:181` 用原始 `change_index` 选文件，同路径的多次出现各有位置，文件选择器已有全部文件。`diff.compare` 是一对文本的计算，保留原有输入长度与计算预算。没有独立列表查询或静默丢行需要改成分页。

## text-stats

无需改动。`git ls-files -- plugins/native/text-stats` 无输出，当前工作树没有该插件的 Manifest、页面或动作。`specs/slimming-and-unified-permissions/end-state-packages.md:143` 将旧目录列为构建残留。本包没有分页、刷新声明、删除项或插件测试。

## shelf

无需改动。`git ls-files -- plugins/native/shelf` 无输出，同一规格第 143 行记录了旧目录。当前置物架的主人为 `modules/shelf`，属于平台模块。这个原生插件没有分页、刷新声明、删除项或插件测试。

## 平台缺口与跨包事项

1. **宿主审查读取粒度。** `packages/contracts/src/platform/plugin-reviews.ts:174` 的 `reviews.list` 只接受种类和目录。`apps/local-host/src/plugin-reviews-service.ts:237` 校验这两个参数，再读取本项目队列并筛选当前安装。Git 可以缩小返回页面的数据和归档读取量，但每页历史、按 ID 取回执仍要由服务返回整组匹配记录。插件始终经受控审查服务访问。类似地，每次工作树续页仍执行只读的 `git status`，见 `plugins/native/git/src/repository.ts:67`。状态列表反映读取当时的磁盘内容。
2. **Coding 的两个数组合同留待联改。** `git.writers.list`、`git.writers.integration.results` 目前返回完整数组。调用方在 `plugins/native/coding/src/git-actions.ts:35`、`plugins/native/coding/src/git-actions.ts:41` 定义数组合同，在 `routes-writers.ts:35`、`start-round.ts:138`、`start-round.ts:255`、`environment-prep.ts:150`、`routes-changesets.ts:24` 直接列举或筛选。单改 Git 会破坏工作树分配和结果读取。`tests/security-invariants-review-kinds.test.ts:415` 还按返回空数组验证受权调用。两项保留原合同，无截断和临时双格式。若要切换，需统筹同时纳入 Coding 写手及这条安全断言对应的结果形状。
3. **四个共享测试仍读取旧字段。** `tests/coding-companion-http.test.ts:101` 需验证 `items` 中的未暂存文件。`tests/system-agent-service.test.ts:106`、`tests/default-output-first-use.test.ts:132`、`tests/default-output-first-use.test.ts:133`、`tests/agent-host-composition.test.ts:360` 需从 `items` 读取原有操作或结果。它们超出本线的插件自有测试范围，留给统筹保留原断言语义后联跑。
4. **手册和快照。** 统筹可在统一手册中用“同目录内的固定选择或单条归档”和“游标不依赖行号”做例子。四个插件在 `tooling/gates/api/plugins/native/` 均无对应快照目录，本线未运行 `api:update`。

## 验证与统筹回归清单

本线只做静态自查。Node 为 `v24.15.0`。已检查实际 diff 和工作树范围、改动 TypeScript 源的语法、三语 JSON 及增删键、contracts 公开导出与 X1 的浏览器端接口。`git diff --check` 通过。没有运行类型检查、构建、测试或机器槽任务。没有可以据此判定通过或失败的运行用例，包括带 S- 编号的用例。

| 统筹在合入 X1 后运行 | 覆盖行为 |
| --- | --- |
| `tests/git-plugin.test.ts`、`tests/git-host-actions.test.ts`、`tests/git-client-bundle.test.ts` | 目录失效、撤权交付、只读选择和客户端入口 |
| `tests/git-product-http.test.ts`、`tests/git-operation-details.test.ts` | 同一路径两侧分别分页，插入新审查后续页无重漏，原始回执按 ID 定位，归档和重启 |
| `tests/git-edit-review-history.e2e.test.ts`、`tests/git-source-controls.e2e.test.ts`、`tests/plugin-page-reviews.e2e.test.ts` | 真实归档选择、编辑草稿、提交、源代码控制与 S-47 可信确认 |
| `tests/companion-client-lifecycle.e2e.test.ts` | 三种“查看更多”入口、定向归档、焦点、隐藏、复挂、断线整面重读、未结束的差异和审查 |
| `tests/diff-client-bundle.test.ts`、`tests/diff-plugin.test.ts`、`tests/companion-state-html.test.ts`、`tests/workspace-plugin-graph.test.ts` | Diff 双视图、上游就绪与撤回、重复路径索引、已中止的迟到响应和固定版本 |
| 上述四个共享测试，另加 `tests/security-invariants-review-kinds.test.ts` 和 `tests/security-invariants-plugin-pages.test.ts` | 新响应字段的共享调用方，以及既有 S-50、S-47 安装隔离和权限语义 |
