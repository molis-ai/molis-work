# Search

**白话：** 在当前项目与个人范围里找到插件里的真实内容，并告诉调用者去哪里打开；它不理解内容是什么意思，也不决定谁能读。本人在工作台按 ⌘K 时还能搜全部项目（范围 `everywhere`）。

**范围：** `all`（默认）＝调用者的项目＋个人内容；`project`、`personal` 各取一边。`everywhere`＝`all` 再加这个 Home 里其他**此刻打开着**的项目，只给本人直接操作（`audience: "user"` 且 `isDirectHuman`）——Agent、工作流、MCP、插件页面、定时与后台任务一律 `actions.forbidden`，也打不开别的项目的结果（C-11，`S-search-cross-project`）。每个项目用本人对那个项目自己的访问去读、用那个项目自己的读取器核对；没打开（休眠或只为一次到期被唤醒）的项目不为一次按键去打开，结果里的 `projects` 按名字列出它们（`searched: false`），工作台在状态行说「没打开的项目这次没有搜」。打开别的项目里的结果时，工作台跳到那个项目的工作台，再像在那里选中一样打开；视图在 `record_kinds` 里列了这种记录的，经页面接口 `open-record` 把记录与命中文字交给插件自己显示和标出，外壳不读插件页面的文档（BLIND-21）。

**类别：** 平台产品服务（[系统架构 §3](../system/ARCHITECTURE.md)）。哪些来源进索引、查询只返回调用者能用的来源、打开前怎样核对，是跨插件的产品策略，放在这里；但搜索不拥有任何插件的业务事实，对象是否存在、正文是什么总向所有者读。位置暂不变动，仍在 `horizontal/search`。

**提供：** 搜索来源发现（动作目录里按输入输出类型识别：来源是 `molis.search.entries.window.v1` 与 `molis.search.entries.page.v1`；没有“查询时再搜”的来源，那种按需查询的协议在产品里没有生产方，已按决定 19 删除，见 [CALL-CHAINS §7](../system/CALL-CHAINS.md)）、可重建的本地全文索引（中日韩单字与双字、拉丁词前缀）、按集合版本与条目版本的增量同步、失败保留与重试、停用与卸载清理、按调用者权限过滤的查询、打开前的对象核对。系统动作 `search.query`、`search.open`、`search.status`、`search.rebuild`、`search.references`、`search.fragment.offers`（提供方 `system.search`）。

**技术状态：** `{home}/search/search.db`：来源的集合版本、同步时间与错误；每个条目的版本、标题、允许持久化的摘要与正文、打开位置。全部可以删除后从各插件重建。同一文件里另有总览索引与项目资料卡片的字（`knowledge_card_index`、`knowledge_card_fts`，项目资料经 `packages/storage` 写入，从 `home.db` 的卡片重填）；搜索不读卡片。

**不拥有：** 插件的表与业务规则、对象正文的解释（归各插件的对象读取器）、权限授予（归动作服务与各入口的授权）、可信身份、会话与助理交互。

**当前来源与 Goal：** `horizontal/search`，索引适配 `packages/storage` 的 `openTextSearchIndex`，Host 装配 `apps/local-host/src/search-actions.ts`。见 `specs/archive/system-search/spec.md`。
