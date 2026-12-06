# U 线 · 插件刷新与分页铺开方案（只读调研，未动代码）· 12-05

> **统筹裁定（12-05，以此为准，正文未逐处改）**：
> - §5-1：不加 `ui.icon`。
> - §5-2：本刀不动那 4 份表。
> - §5-3：U3 并进 C2+X2。
> - §5-4：**兜底整页重载不留**。骨架变了就原地重挂那一格或那一块；U2 开工时，确实做不到原地的情形逐条列给统筹。
> - §5-5：随 U1 做，PR 里列进「放开限制」。
> - §5-6：交 L2。
> - §6-2：由 U2 补发 `connect()` 时的 `directory` 帧。
> - §6-5：`reset` 时只重读目录，对齐一次。
> - U4 徽标：**归 125-3，113 不做**（统筹 12-05 撤回指派，依据决定 82 与 `56.md`）。已写的 `u4-badges-design-1205.md` 留作 125-3 的参考；C1 的 `badges?` 块不动。U 线只做 U1 评审、U2、U3。
> - U1 已交 Codex：工作树 `113-u1-1205`，分支 `u/113-u1-dir-1205`，报告写到 `u1-1205-codex-report.md`，出来后 U 评审。

- 作者：113 U 线（会话 `113-u-2617-d49c18`）。执行交 Codex，U 线评审，统筹负责合并。
- 依据：
  - `c-manifest-protocol-design-1205.md` 的 §1、§2、§4、§5 U 行、§7.6、§8-8 与「统筹处理（12-05）」
  - `x1-1205-codex-report.md` 与分支 `x/113-x1-refresh-host`（`6583e74a13`）
  - `l1-1205-codex-report.md` 与分支 `s/113-l1-paging-1205`（`79ff2e2d73`）
  - `origin/main` `2369816e19`（C1 #2633 已合入）
- 在途 PR 撞文件：用 `gh api …/pulls/<n>/files` 取全量文件表比对过，结果见 §4。

## §1 一页结论

**U 真正要写的只有三刀，外加一刀看情况。**
- X1 已经把首页、搜索、主线、插件帧、`view-refresh` 事件和 `directory` 帧的收发都做了。
- L1 已经把总览、到期登记和个人待办的游标分页做了。

| 刀 | 做什么 | 先等谁 | 能不能现在开工 |
|---|---|---|---|
| **U1 动态目录** | 页签图标、视图和保活改为读外壳拿到的插件目录数据（`data-plugin-directory`）；删 `PLUGIN_TAB_ICON`、`pluginTabGlyphs()`、`MAX_ENTRIES/MAX_VIEWS/MAX_COMPANIONS` 与名字截断；`KEPT_PANE_FRAMES` 逐出时优先留声明了 `keep_alive` 的视图 | 只等 C1（已合入） | **能**；和所有在途 PR 不撞代码文件 |
| **U2 `directory` 帧原地更新** | 宿主在插件加入、移出、启用、停用、重启时发 `directory` 帧（X1 现在只在激活断开或撤权时发）；外壳收帧后复用 `plugin-membership.ts` 已有的「取一次页面、原地对齐」逻辑；去掉 4 处 `location.reload()`（用户 12-05 定 7.6「改成原地更新」） | X1 合入、U1 合入；`initialization.ts` 要排在 #2517、#2627 之后 | X1 合入后 |
| **U3 外壳侧旧刷新链拆除** | 删 `tab-workspace-plugins.ts` 向所有面广播 `select-item{invalidate}`、`workbench-pane-invalidate` 和 `workbench-view-invalidate` 中继，以及 `editing-graph` 的 `refreshHome` 钩子；6 个不在 iframe 里的面改听 `molis-work:view-refresh`（X1 已登记并派发） | B 全部完成；**并进 C2+X2 同一个 PR**（推荐） | 最后 |
| ~~U4~~ | 徽标：**归 125-3，113 不做**（决定 82）；参考设计见 `u4-badges-design-1205.md` | — | 不做 |

**§8-8 首页分工**：X1 已经按「内容归 `presentation`、刷新策略归 `home`」落地，U 不改首页内容。
- 内容：首页卡片照旧由 `presentation.overview`、`objects`、`start` 供数。X1 没给 `PresentationOverview` 类型加 `revision`，首页卡片用的是总览投影应答里已有的 revision（`overview.answer.revision`）。（12-05 经 X 核对更正）
- 刷新：Manifest 的 `home` 块只放 `refresh`（C1 已是 `home?: { refresh? }`）。
- 建议：不再新增 `home.widgets`，spec §5.7.4 的文字由 C 线改成「内容见 `presentation`」。这一点我按 X1 代码对齐，没另找 X 口头确认，请统筹转 X 核一句。

**要用户拍板的：无。** 有 6 条要统筹定，见 §5，都是分工或口径问题，不改产品语义。

## §2 逐刀

### U1 动态目录

- **目标**：页签和目录上插件的图标、视图、保活偏好全部来自运行期的插件目录。官方、自造、创作台、外装插件走同一条路，不再读构建期白名单；装上就有正确的图标，不靠 `data-installed-plugin-icon` 兜底。
- **改的文件**：
  - `apps/workbench/src/plugin-directory.ts`
    - 删 `MAX_ENTRIES=200, MAX_VIEWS=32, MAX_COMPANIONS=32` 和三处 `.slice(0, …)`。
    - `line(value, 80/120/40/200)` 去掉按长度截字，溢出交给 CSS（AGENTS「严禁静默截断插件数据，视觉溢出仅归 CSS」）。去控制字符和 `KEY` 标识规则保留：键要写进属性和选择器，属于安全约束。
    - `ClientDirectoryEntry` 加 `icon`（打开插件时那个视图的 `icon`，取法用 X1 新增的 `stageOpeningView()`；没有就 `"package"`）和 `keep_alive_views`。
  - `apps/workbench/src/plugin-catalog.ts`：删 `pluginTabGlyphs()`。平台自己的面（home、market、`PLATFORM_NAVIGATION`）的图标写进同一份客户端目录。
  - `apps/workbench/src/index.ts`：删导出。
  - `apps/workbench/src/primitive-catalog.ts`：组件板改读目录。
  - `apps/workbench/src/scripts/client/tab-workspace.ts`
    - 删第 34 行的 `PLUGIN_TAB_ICON` 和第 63 行的兜底。
    - 改成 `iconOf(id)`，从 `readClientPluginDirectory(document)` 取值。
    - `KEPT_PANE_FRAMES` 的逐出顺序：先逐出没声明 `keep_alive` 的视图。上限 4 不动，属于第 91B 批定的资源参数。
  - `apps/workbench/src/scripts/client/tab-workspace-strip.ts:17` 和 `tab-workspace-plugins.ts:4`：改调 `iconOf`，判断「是不是插件」改用目录。
  - `apps/workbench/src/plugin-frame.ts:26`：删 `data-installed-plugin-icon`。
- **依赖**：C1（已合入），不依赖 X1。和在途 PR 不撞代码文件。
- **测试**：并进已有的 owner 文件，不新开文件。
  - `tests/plugin-directory.test.ts`：33 个视图、201 个插件都照样画出来；长名字不截断；控制字符照样去掉。
  - `tests/plugin-hue-declaration.test.ts`、`tests/plugin-catalog-registry.test.ts`、`tests/plugin-market-catalog.test.ts`、`tests/characters-appearance.test.ts`、`tests/soft-workbench-refinement.test.ts`：凡读 `pluginTabGlyphs` 或 `PLUGIN_TAB_ICON` 的都改读目录。
  - 新断言写进 `tests/home-plugin-stage-pages.test.ts`：外装插件页签的图标等于它 Manifest 里视图的 `icon`。
  - 浏览器回归：`tests/immersive-workbench.e2e.test.ts`。
- **删什么**：`PLUGIN_TAB_ICON`、`pluginTabGlyphs`、`data-installed-plugin-icon`、`MAX_ENTRIES/MAX_VIEWS/MAX_COMPANIONS`、长度截断，以及锁死这些数字的断言（三不写①）。
- **手册**：`skills/molis-plugin-dev/ui.md` 的「图标与视图」一节写清图标只来自视图的 `icon`；`keep_alive` 是偏好，不保证常驻。
- **不在本刀**：
  - `SURFACE_ALIASES`、`RECORD_ROWS`、`NO_REOPEN_RECORDS`、`PLUGIN_MANIFEST_IDS`，同在第 34 行，属于私有钩子迁移，见 §5-2。
  - local-host `plugin-directory-read.ts` 的 `MAX_ENTRIES=1000`：那是**读本机文件夹**的条数，不是插件目录，设计稿 §4 把两者混了，见 §5-6。

### U2 `directory` 帧取代整页重载

- **目标**：在任一窗口里加入、移出、启用、停用或重启插件，所有页签和侧栏都原地增删目录行、页签和分屏格，不整页刷新；草稿、滚动位置和别的插件帧都保住。
- **宿主侧**：
  - X1 的 `ShellEvents.directory(partition_id)` 现在只在 `plugin-page-authority.ts:200,211` 调，也就是激活断开或撤权时；**加入和启用时不发**。
  - U2 在两个地方补发：
    - 成员变更的唯一服务出口：项目插件增删（`/api/settings/projects/<id>/plugins`）的处理处，以及 Home 的 `changeHomePlugin`（`home-plugin-http.ts`）。
    - 激活 `connect()`。
  - 同一事件循环内合并成一帧，沿用 X1 的合并方式。
  - 帧里只有 `partition_id`，不带插件身份，外壳自己重读；不新增字段。
- **外壳侧**：
  1. `plugin-membership.ts`：订阅 `subscribeShellEvents`，收到本分区的 `directory` 帧就调已有的 `fetchPage → 原地对齐`。本窗口自己发起的变更走同一条路，不再分两套。第 23 行的 `reload()` 只留作最后兜底，即页面骨架真的变了、没法原地对齐的情况，见 §5-4。
  2. `initialization.ts:419`（重启、解除隔离）：请求成功后在该格原地重新挂载插件帧（`molisPluginFrames.mount`），不重载。
  3. `home-plugin-page.ts:78`（Home 插件启用、停用）：原地重画状态区并挂载或卸载插件帧。
  4. `side-view-document.ts:152`（侧栏「启用后打开」）：改成通知父页重开这个侧栏页签，只换侧栏自己的 iframe，主页面不动；需要的 surfaceClient 配置由父页的目录给，见 §6-3。
- **不归 U**：
  - `plugin-frame/parent.ts:581` 的 `refresh-shell`：goals 先在 B 组改用 `onRefresh`，C2+X2 再删消息和处理器（属于「要删的 9 样」第 5 项）。
  - coding `settings/mcp.ts:248`：归 B 的 coding 组（排在 #2622 后）。
  - goals `page-refresh.ts:242`：归 B。
- **依赖**：
  - X1 合入。会撞 X1 的 `side-view-document.ts`、`plugin-page-authority.ts`、`home-plugin-http.ts`，所以必须等它合入。
  - U1 合入，要用目录数据的形状。
  - `initialization.ts` 同时被 #2517（X-T）和 #2627（X-3）改，U2 排在它们之后，或者合并时解决冲突。
  - 被移出的插件，它自己帧里的草稿靠 B2 #2626 的 `saveOnDraftFlush` 在卸载前存下，建议排在 #2626 之后。
- **测试**：
  - `tests/plugin-picker-pins.e2e.test.ts`：同一项目开两个页签，在 A 里移出再加回一个插件。断言：B 的目录和页签随之变化；两边 `window` 上的标记都还在（证明没重载）；B 的正文草稿还在；被移出插件的帧收到撤权（C-09，复用 X1 的 `verify → revoke`）。
  - `tests/home-plugin-stage-pages.test.ts`：Home 插件停用、启用不重载。
  - `tests/issue-page.e2e.test.ts`：重启后原地挂载。
  - `tests/security-invariants-plugin-pages.test.ts`：只加不改。另一个分区的 `directory` 帧不触发本页对齐；个人空间收不到项目分区的帧（§8-2 已由 X1 守住，加一条回归）。
- **删什么**：上面 4 处 `location.reload()`，`plugin-membership.ts` 里只为重载服务的分支，以及相应的废弃词条（如果有）。

### U3 外壳侧旧刷新链拆除（并进 C2+X2）

- **目标**：外壳只剩一条刷新链：`/api/events` 帧 → 外壳转发 → iframe 走端口 `refresh`，非 iframe 走 `molis-work:view-refresh`。
- **「要删的 9 样」里落在外壳（工作台）的部分，归 U3**：
  - 第 4 项 `select-item` 的 `invalidate`，发送方在 `tab-workspace-plugins.ts:262` 的 `invalidateLocal`。
  - 第 7 项 `workbench-pane-invalidate` 和 `workbench-view-invalidate` 中继，在 `tab-workspace-plugins.ts:263-270`。
  - 与此相连的 `editing-graph.ts:158` 的 `refreshHome` 钩子：首页已由 X1 改成听 `view-refresh` 和 `home` 帧。
- **接收方改听 `view-refresh` 或直接删分支**：
  - `plugin-frame/surface-slot-parent.ts:281`
  - `materials-stage.ts:67`
  - `scripts/client/deferred-plugin-client.ts:106`
  - `scripts/client/context-actions.ts:169`、`plugin-workbench.ts:404`、`judgment-rules/client-events.ts:33`：这三处只是忽略 invalidate，删掉那个分支即可。
- **9 样里其余各项归 C2+X2，或者归插件（B）**：
  - view-revision 长轮询
  - `parent.ts:308-323` 的帧轮询，以及 `parent.ts:462,469,639` 的 `select{invalidate}` 端口消息
  - `watchRevision`
  - `refreshShell`
  - `invalidateView`
  - 命令成功后的旧自动刷新（7.1 用户定的默认 `["self"]` 已在 X1 新链上，不删）
  - `view_changed:false`
  - 插件侧的 `select-item` 监听（feed `factory.ts:160`、inbox `client.ts:99`、coding `mount-events.ts:29`、pages `document.ts:307`），这些归 B
- **为什么并进同一个 PR**：
  - `select-item.invalidate` 字段一删，发送方和接收方必须同时改完（「谁删字段谁在同 PR 改完全部」）。
  - 分两个 PR 合，中间会有一段「旧链的帧没人收」或者「外壳还在发已删的字段」。
  - U 在 C2+X2 的 PR 里提交外壳这一份，并评审这部分。
- **依赖**：B 全部组完成。会撞 X1 和 #2517 的 `editing-graph.ts`，以及 X1、#2517、#2623 的 `dom-events.ts`。
- **测试**：
  - `tests/plugin-ui-invalidate.test.ts`（X1 已扩写）：加「外壳不再广播 `select-item{invalidate}`」。
  - `tests/dom-events-contract.test.ts`：跟着合同变。
  - `tests/plugin-frame-browser-diagnostics.test.ts`：非 iframe 面收到 `view-refresh` 会重读。
- **删什么**：上述发送方、中继和接收分支；`select-item` 的 `invalidate?` 字段归 C2。

### U4 徽标：归 125-3，113 不做

- 依据：决定 82 写明「56-1 的提醒口径与角标协议以 125-3 为准」，`56.md` 也写明角标协议（`badges` 与 `services.ui.setBadge`）随 125-3 交付。
- C1 已合入的 `badges?: { query_action?, refresh? }` 块不动，它就是 125-3 要兑现的协议位。
- U 线写的参考设计 `u4-badges-design-1205.md` 留给 125-3。那里列的三条，等 125-3 开工时再定：
  1. 要不要拿掉 `setBadge`
  2. 输出类型由谁加
  3. 带不带 `tone` 和 `label`

## §3 各聚合面怎么接 refresh / invalidate 与分页（核对现状后）

| 面 | 刷新怎么接 | 分页怎么显示 | 谁做 | 状态 |
|---|---|---|---|---|
| 首页 | 根元素听 `view-refresh`；收 `home` 帧按 `(uuid, partition)` 只补读那一片；`reset` 只把有 revision 的片标脏（`project-home.ts:270-296`） | 首页卡片是摘要，不分页；看全部就打开插件 | X1 | 已做；U3 只删旧的 `refreshHome` 钩子 |
| 跨项目总览、个人待办 | 750ms 更新中重试暂留，L1 保留了原表达式；终态改等 `overview` 帧（S 线） | 先显示一页，再点「加载更多待办」（`personal-tasks.ts:50`，L1）；后台汇总读到末页 | L1 / S | L1 在验 |
| 搜索 | 删 `freshMs`；按 `search` 帧和 revision 决定是否重列（X1） | `global-search.ts` 原本就按 `next_cursor` 翻页 | X1 | 已做 |
| 主线 | 每个来源等 5 秒，迟到的切片经 SSE 补推（X1 `mainline-http.ts`、`attention.ts`） | `services/mainline.ts` 由 X1 扩写 | X1 | 已做 |
| 徽标 | 无消费方 | — | 125-3 | 113 不做 |
| 页签和分屏里的插件帧 | iframe 走端口 `refresh` → `onRefresh`；非 iframe 走 `view-refresh`（X1 `view.ts`） | 插件自己用 `Page`/`next_cursor` | X1；插件归 B | 已做 |
| 目录、页签栏本身 | `directory` 帧 → 原地对齐 | 目录不分页，也不再设条数上限（U1） | U1、U2 | 本方案 |

## §4 文件冲突与顺序

撞文件（只列 U 会改的文件）：

| U 文件 | 也在改的 |
|---|---|
| `side-view-document.ts`、`plugin-page-authority.ts`、`home-plugin-http.ts`、`shell-events.ts`、`plugin-frame/view.ts`、`shell-event-stream.ts` | X1 |
| `editing-graph.ts` | X1、#2517 |
| `initialization.ts` | #2517、#2627 |
| `packages/contracts/src/platform/dom-events.ts` | X1、#2517、#2623 |
| `apps/workbench/resources/locales/{zh,en,ja}.json` | #2623、#2604、#2627、#2634、#2638、L1（JSON 按键合并，冲突好解） |
| `skills/molis-plugin-dev/{ui,elements,host}.md` | X1、L1、#2517、#2604、#2613、#2614、#2622、#2626、#2638、#2640 |
| U1 的全部代码文件（`plugin-directory.ts`、`plugin-catalog.ts`、`tab-workspace*.ts`、`plugin-frame.ts`、`primitive-catalog.ts`） | **无** |

B1 #2622、B2 #2625、P #2613/#2628、S #2614/#2604 都不碰 U 的代码文件，只撞手册和词条。

**顺序**：
1. #2623（排全量中）
2. U1：现在就能开工；建议从合入 #2623 后的 main 开分支，免得自己撞词条
3. X1
4. #2517、#2627
5. #2626
6. U2
7. B 各组
8. C2+X2+U3（同一个 PR）
9. ~~U4~~：归 125-3

U2 和 B 可以并行：U2 不碰插件代码；coding `mcp.ts:248` 和 goals `page-refresh.ts:242` 归 B。

## §5 要统筹定的（不改产品语义，不需要弹窗问用户）

1. **插件级 `ui.icon` 要不要加进合同？** 设计稿 S11 写了 `ui.icon`，但 Manifest 里只有视图级的 `icon`。
   - 推荐：**不加**。页签图标取打开插件时那个视图的 `icon`（`stageOpeningView`），合同零改动。
   - 备选：C 线加 `ui.icon`，U1 优先读它。
2. **第 34 行另外 4 份静态表谁迁？**（`SURFACE_ALIASES` → `deep_link_aliases`；`RECORD_ROWS`、`NO_REOPEN_RECORDS`、`PLUGIN_MANIFEST_IDS` → `onOpenRecord`，已定）
   - 推荐：外壳读取一侧随 U1 改读目录（目录里带 `deep_link_aliases`）；静态表等 B 的 feed、inbox、goals 组声明好以后，由 C2+X2+U3 一起删。
3. **U3 并进 C2+X2 同一个 PR**，U 写外壳那一份并评审这部分。推荐照此。
4. **`plugin-membership.ts` 最后兜底的重载保不保留？** 只有页面骨架真的变了、没法原地对齐时才用，比如页面主人的启动脚本出现或消失。保留时先存界面状态，并记一条诊断。
   - 推荐：保留。用户定的启用、停用、加入、移出、重启这几条常见路径全部原地更新，并有回归测试断言不重载。
5. **`plugin-directory.ts` 去掉名字和标题按长度截字，属于「放开限制」。**
   - 依据：AGENTS「严禁静默截断插件数据（视觉溢出仅归 CSS）」。不涉及 `C-01..C-12`：去控制字符和 `KEY` 规则仍在。
   - 推荐：随 U1 一起做。
6. **local-host `plugin-directory-read.ts` 的 `MAX_ENTRIES=1000`。** 这是插件读本机文件夹时一次列出的条数（结果带 `truncated: true`），不是插件目录。设计稿 §4 把它当成目录上限是误读。
   - 推荐：交给分页线（L）改成游标分页；U 不动。

## §6 没查清的

1. ~~徽标归谁~~：已定，归 125-3（决定 82），113 不做。
2. X1 合入时，`directory` 帧在激活 `connect()` 时补发，是 X1 自己补还是 U2 补；U2 默认自己补，开工前看 X1 终稿。
3. 侧栏「启用后打开」原地挂载要用的插件 surfaceClient 配置：父页目录里有没有现成的，还是要宿主多返回一份。没有的话，U2 退一步只重载侧栏自己的 iframe，主页面不动。
4. `data-plugin-contribution`（非 iframe 的插件贡献面）在第 113 批收口后还剩哪些。若已全部变成 iframe，U3 的接收方改动会更少。
5. 多窗口：第二个窗口不是选出来的主窗口，靠 BroadcastChannel 收 `directory` 帧，X1 已有；离线后重连收到的 `reset` 要不要也触发一次目录对齐。倾向**要**：只重读目录这一份，不算全局失效广播。
