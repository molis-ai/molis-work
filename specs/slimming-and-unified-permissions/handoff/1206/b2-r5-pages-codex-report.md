Pages 已接入统一刷新，并将文档、文件夹、评论、生成记录、模板和固定版本六类列表改为游标分页。改动留在工作树，未提交、合并或推送。PR #2627 涉及的 Manifest `permissions` 段与 `HEAD` 逐字一致。四个新增源文件仍未跟踪，评审提交时需一并纳入。[manifest.ts:58](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/manifest.ts:58)

**验证到静态层。** `git diff --check` 通过，130 个 Pages TypeScript 源文件的只读类型检查为零诊断，14 个改动测试文件与 `HEAD` 按同一口径比较无新增诊断。按要求未安装、构建或运行测试。合批还有两项依赖：Inbox 仍读取旧响应字段，远端同步缺少提交后通知接口。

### 1. Manifest 刷新声明

| 位置 | 声明 | 理由 |
| --- | --- | --- |
| `directory` 导航视图 | `revalidate_on_visible`、`revalidate_on_focus` | 用户切回目录或窗口时能看到其他入口已保存的文档。收到带对象的通知时只读对应文档或文件夹。 [manifest.ts:91](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/manifest.ts:91) |
| `comments` 侧栏 | `revalidate_on_visible` | 侧栏再次显示时核对当前文档的评论。其他文档的评论、文件夹和生成记录不会触发读取。 [manifest.ts:90](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/manifest.ts:90) · [comment-side-client.ts:161](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/comment-side-client.ts:161) |
| `search.sources` | `revalidate_on_visible`，复用 `pages.search.entries` | 搜索按当前文档的 revision 取数，文档变化时另发 `search`。 [manifest.ts:24](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/manifest.ts:24) · [actions.ts:100](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/actions.ts:100) |

三处都读本地数据，沿用宿主手动刷新，省略 `refresh.action`、事件订阅和定时刷新。Pages 在首页提供静态新建入口，没有动态首页、总览、主线或徽标投影。[actions.ts:121](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/actions.ts:121)

### 2. 命令与精确失效

| 动作 | `invalidates` | 实际通知 |
| --- | --- | --- |
| 文档新建、编辑、删除、撤销、导入、提取、`landing.*`、`placement.put/remove` | `[]` | 提交后按实际变更的 `pages_document` ID 发 `self, search`。相同内容保存不升 revision，重放和回滚不发。 [store.ts:156](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/store.ts:156) · [store.ts:225](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/store.ts:225) · [landing-actions.ts:50](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/landing-actions.ts:50) |
| `promote`、`artifacts.pin/continue`、引导建文档、工作流新建与接收 | `[]` | 固定版本等文档行与成果共同提交后再发。多篇交接按各次实际提交的文档发，外层动作不重复通知。 [plugin.ts:48](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/plugin.ts:48) · [actions.ts:384](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/actions.ts:384) · [content-actions.ts:13](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/content-actions.ts:13) |
| `folders.create` | `["view:directory"]` | 成功必定新建，宿主从 `folder.id` 取得 subject。 [actions.ts:180](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/actions.ts:180) |
| `folders.update/delete` | `[]` | 改名只通知该文件夹的目录，同名不发。删除文件夹时，再对实际移回根目录、revision 改变的文档发 `self, search`。 [store.ts:362](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/store.ts:362) |
| `comments.append/reply` | `[]` | 新消息提交后发 `view:comments`，subject 为所属文档。重复请求不发，搜索不受影响。 [comment-actions.ts:23](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/comment-actions.ts:23) · [comments-store.ts:111](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/comments-store.ts:111) |
| `generate`、`ai` | `[]` | 生成记录实际落库后对请求 ID 发 `self`。成稿提交时另对新文档发 `self, search`。已完成请求重放不发，写作候选也不发。 [store-generations.ts:39](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/store-generations.ts:39) · [generate.ts:20](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/generate.ts:20) |

同一事务内的对象 ID 会去重。写入经过 `beforeEffect()`，提交成功后才调用 `services.ui.invalidate`，发送前再检查取消信号及当前授权。[plugin.ts:37](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/plugin.ts:37) · [refresh.ts:17](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/refresh.ts:17)

### 3. 列表分页

六个动作均接受 `PageRequest`，返回 `{ items, next_cursor }`，默认每页 50 项。续页按游标里的排序值比较，上一页末项被删后仍可继续。[pagination.ts:9](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/pagination.ts:9)

| 动作 | 游标与顺序 | 页面或调用方用法 |
| --- | --- | --- |
| `pages.list` | 星标降序、更新时间按秒降序、折叠大小写的标题、文档 ID | 目录读完，以支持本地筛选、文件夹计数和跨页选择。 [store.ts:84](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/store.ts:84) |
| `pages.folders.list` | 折叠大小写的名称、文件夹 ID 升序 | 目录单独读完文件夹，保留折叠状态和滚动位置。 [store.ts:91](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/store.ts:91) · [browser/list.ts:313](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/browser/list.ts:313) |
| `pages.comments.list` | 限当前 `page_id`，按创建时间、线程 ID 升序 | 侧栏读完当前文档的线程，保留当前讨论、输入草稿和滚动位置。 [comments-store.ts:43](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/comments-store.ts:43) · [comment-side-client.ts:71](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/comment-side-client.ts:71) |
| `pages.generations.list` | 更新时间、请求 ID 降序 | 动作及 MCP 调用方按游标续读。Inbox 的旧消费点见第 6 节。 [store-generations.ts:34](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/store-generations.ts:34) |
| `pages.templates` | 唯一模板 ID 升序 | 动作调用方可续读，页面模板菜单沿用插件内置顺序。 [actions.ts:332](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/actions.ts:332) |
| `pages.versions.list` | 限当前文档，按固定版本号降序 | 「显示更早版本」续读。刷新保留已展开深度和仍可读的选中版本，跳过已归档或不可读版本。 [store.ts:96](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/store.ts:96) · [browser/document.ts:258](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/browser/document.ts:258) |

`pages.search.entries` 保留搜索合同。文件投影、成果反向引用和工作流内容清单需要完整集合，内部逐页读完再交付。[actions.ts:292](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/actions.ts:292) · [content-actions.ts:31](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/content-actions.ts:31)

### 4. 删除与保留

- 移除目录自建的 `visibilitychange`、窗口 `focus`、助理写入及放置变化重读。目录、评论侧栏、版本选择器现由 `host.onRefresh` 接收通知。异步读取结束后检查 `signal`，有 subjects 时只读命中的对象。原有 `molis-work:select-item` 选择和移动前保存处理保留。[browser/events.ts:125](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/browser/events.ts:125) · [browser/library.ts:43](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/browser/library.ts:43) · [browser/document.ts:322](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/browser/document.ts:322)
- 移除刷新时重设正在编辑文档的路径。未保存草稿保留原版本基线；已保存文档在现有 `EditorView` 中吸收变化，按段落 ID 恢复文本选区两端。自动保存的输入防抖保留。[browser/editor.ts:14](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/browser/editor.ts:14) · [editor-block-ids.ts:188](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/editor-block-ids.ts:188)
- 文档与文件夹不再合装在一次列表响应里，固定版本选择器也不再按最大版本号一次生成全部选项。三语均删除 `pages.note.assistant-changed`，加入「显示更早版本」及新动作说明。Pages 原有业务列表未发现需删除的固定行数上限，也没有遗留的 `view_changed`、`detail.invalidate` 分支、数据轮询、`location.reload()` 或对应废弃错误码。[plugin.ts:111](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/plugin.ts:111) · [zh.json:370](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/locales/zh.json:370)

### 5. 测试改动与受保护用例

以下是已写入测试的验证内容，运行结果待评审方取得。

| 改动测试 | 断言验证什么 |
| --- | --- |
| [pages-store.test.ts:22](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/tests/pages-store.test.ts:22) | 在通知出口用第二个数据库连接读取已提交数据，同时核对 topics 和 subjects。覆盖导入中途回滚、成功重试、相同保存、重复评论、拒绝写入、文件夹改名与删除、生成与重放、重复删除。 |
| [pages-store.test.ts:92](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/tests/pages-store.test.ts:92) | 55 篇文档跨过默认首页，验证同名同秒排序。分别删除文档、文件夹、评论和生成记录的上一页末项，再验证余项的 ID、顺序和尾页游标。 |
| [pages-publication.test.ts:144](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/tests/pages-publication.test.ts:144) · [pages-plugin.test.ts:5317](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/tests/pages-plugin.test.ts:5317) | 新固定版本插入、旧游标对应版本归档后仍能续读；模板分页覆盖真实模板 ID，尾页正确结束。 |
| [pages-blank-discard.test.ts:194](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/tests/pages-blank-discard.test.ts:194) | 无关 subject 不发请求，读取中途取消不改界面，命中只查一个 ID。外部修改期间标题和正文草稿保留，保存追上新版本后提示消失。 |
| [pages-actions.e2e.test.ts:232](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/tests/pages-actions.e2e.test.ts:232) · [pages-editing-ownership.e2e.test.ts:127](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/tests/pages-editing-ownership.e2e.test.ts:127) | 用真实 HTTP 写入替代模拟窗口聚焦，检查编辑器 DOM 身份和选区两端；重复自动保存只产生一次实际 revision。 |

其余八个已有文件适配了新响应或分页夹具，保留各自的业务断言：`tests/pages-actions.test.ts:35`、`tests/pages-mcp.test.ts:47`、`tests/pages-comments.test.ts:105`、`tests/pages-project-deleted.test.ts:32`、`tests/pages-assistant-surfaces.e2e.test.ts:112`、`tests/pages-comment-draft-length.e2e.test.ts:49`、`tests/pages-draft-race.test.ts:173`、`tests/pages-surface-naming.test.ts:115`。

**受保护用例有一处确定冲突。** `S-18` 生成租约用例保持原样。带 `S-inbox-entry-key` 注释的跨插件用例也保持原样，其中第 73 行仍取 `.documents[0]`，与新合同确定冲突，需评审方协调改为 `.items[0]`。同文件第 54、87 行还依赖 Inbox 的生成记录消费链。[pages-generation-lease.test.ts:73](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/tests/pages-generation-lease.test.ts:73) · [pages-cross-module.test.ts:73](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/tests/pages-cross-module.test.ts:73) · [保护注释:82](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/tests/pages-cross-module.test.ts:82)

### 6. 保留的上限、平台缺口与跨包消费

**保留的上限。** 正文字符数、导入字节数、节点数及深度、LCS 比较预算、图片与说明长度保护单份输入或计算。模型上下文的 8 个目标、1500／4000 字节选，插入菜单的 8 个建议，以及单次导入或生成的输入数量限制均保留。同步中的 `LIMIT 1` 用于判断记录是否存在。[document.ts:8](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/document.ts:8) · [import-content.ts:19](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/import-content.ts:19) · [version-diff.ts:38](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/version-diff.ts:38) · [link.ts:39](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/link.ts:39) · [browser/context.ts:83](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/browser/context.ts:83) · [landing-editor.ts:57](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/landing-editor.ts:57) · [editor-insert-menu.ts:374](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/editor-insert-menu.ts:374)

**平台缺口。** 远端同步的 `apply` 在宿主事务内部运行。公开合同没有提交成功回调，插件无法区分最终提交和回滚。持续打开的页面因此无法即时获知这一路写入，手动刷新或重新可见时会重读。平台需要向同步 owner 提供提交成功后的变更对象通知。[replication.ts:43](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/pages/src/replication.ts:43) · [plugin-sync.ts:143](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/packages/contracts/src/platform/plugin-sync.ts:143)

**跨包生产消费。** Inbox 调用 `generations.list` 后读取 `.records`，随后对结果调用 `.map()`。使用新合同会使 Inbox 生成历史读取失败。Inbox 需要收集每页 `items`，并沿 `next_cursor` 续读至 `null`。[inbox/plugin.ts:154](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/inbox/src/plugin.ts:154) · [inbox/pages.ts:45](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pages/plugins/native/inbox/src/pages.ts:45)

跨范围测试中仍消费旧形状的位置如下，已留给各自负责人。

| 旧形状 | 位置 |
| --- | --- |
| 文档列表 `.documents` 和旧路由快照 | `tests/contextual-create.test.ts:246`、`tests/plugin-remove-reach.test.ts:47`、`tests/assistant-connector-business.test.ts:127`、`tests/automation-recommendations-studio.e2e.test.ts:22`、`tests/security-invariants-automation-recommender.test.ts:112`、`tests/shipped-plugin-lifecycle.test.ts:30`、`tests/fixtures/web-route-table.snapshot.json:558` |
| 评论列表 `.threads` | `tests/assistant-thread-reply.test.ts:118`、同文件第 246 行起 |
| 生成记录 `.records` 或把 `generations()` 直接当数组 | `tests/inbox-prepared-pages.test.ts:56`、`tests/inbox-pages-actions.e2e.test.ts:66`、`tests/feed-inbox-pages-loop.test.ts:101` |