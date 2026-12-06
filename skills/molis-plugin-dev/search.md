# 系统搜索：让你的内容能被搜到、打开到

工作台 ⌘K、个人助理、工作流和外部 MCP 客户端都用同一个系统动作 `search.query` 找内容。插件不接入搜索服务的代码，也不写索引；你只**声明一个搜索来源**，其余由系统做：首次建立索引、按版本增量更新、删除清理、失败重试、按调用者权限过滤、打开前核对。你的表、业务状态和校验规则不变。

需求与合同：`specs/archive/system-search/spec.md`；协议定义在 `@molis-ai/molis-work-contracts/platform/actions`（`platform/search-sources.ts`），SDK 同名导出。

## 要做的三件事

1. **对象读取器。** 可搜索的每种对象都要有读取器（见 [continuity.md](continuity.md) 第 1 条）。搜索的正文就从它来，所以助理读到的与搜索索引的是同一份。对象不存在、已删除或已归档时抛 `<plugin>.not_found`：搜索据此把旧结果移出，助理显示“已不存在”。

2. **条目列出动作。** 一个来源列出你的全部当前可搜索条目，系统按版本比对：

   ```ts
   import { bindSearchEntriesHandler, defineSearchEntriesAction } from "@molis-ai/molis-work-plugin-sdk";

   export const notesSearchEntries = defineSearchEntriesAction("notes.search.entries", 1,
     [{ kind: "note", title: "笔记", surface: "notes" }],   // 对象种类、给人看的名字、工作台打开它的插件标识
     "笔记", ["notes:read"]);                               // 不传第六个参数就是项目范围，处理器按 caller.project_id 列；个人范围见下

   bindSearchEntriesHandler(notesSearchEntries, caller => store.list(caller.project_id!).map(note => ({
     subject: { kind: "note", id: note.id },
     revision: String(note.version),       // 你自己的版本；任何会被搜到的内容一变，它就必须变
     title: note.title,
     summary: "",                          // 允许明文进入索引的简短文字（可空）
     updated_at: note.updated_at,
     content: "context",                   // 正文经读取器进入索引；"summary" 表示只索引标题与摘要
     open: { surface: "notes", id: note.id },
   })));
   ```

   `bindSearchEntriesHandler` 负责排序、游标分页和集合版本；**按决定 70（`113-4`/`113-5`/`110-1` `SLIM-20`）**：全部插件统一按当前分区（`"personal"` 或项目分区）独立分库声明搜索来源，不再新建旧 `"home"` 作用域双来源；全面取消 `32_000` 字符静默截断、`400` 候选硬顶与 `freshMs = 3_000` 盲重列，改由分块索引、游标分页与预计算切片缓存支撑（这个来源自己的刷新策略写在动作的 `search_source.refresh` 上；写了它，或有命令声明 `invalidates` 含 `search`，索引就信任来源的版本号直到收到失效）；列表里不要放已删除、已丢弃、已归档的对象——不在列表里，就会从索引里删掉。

3. **能按 id 打开。** `open.surface` 是工作台插件标识，`open.id` 是对象在你页面里的 id。工作台先经 `search.open` 让你的读取器核对对象还在，再打开：支持条目标签的插件用 `molis-work:select-item`；要在自己页面里就地打开，在视图上声明 `record_kinds`，页面用 `host.onOpenRecord` 接 `open-record { kind, id, text, reason: "search" }`，自己滚到并用 SDK 的 `markRecordText` 标出命中文字；外壳不进你的页面找文字。处理器显示出记录就返回 `true`，返回 `false`、抛错或没注册时外壳给一句轻提示。本人在 ⌘K 的「全部」里会搜到别的项目的内容：点开时工作台先跳到那个项目，再在那里同样开你的视图、发同一条 `open-record`，你的页面不用分辨是从哪里来的。自带插件旧的 `searchRow` 登记各插件改完后删。

   范围：`search.query` 的 `scope` 有 `all`（默认，本项目＋个人）、`project`、`personal`，以及只给本人在工作台直接用的 `everywhere`（全部打开着的项目＋个人）。插件页面、插件动作、Agent、工作流与 MCP 调 `everywhere` 一律被拒（`actions.forbidden`），别的项目的结果也打不开。

## 哪些内容能进索引

- **可以**：你已经明文存着、也会显示给这个人的文字：标题、正文、题目、单元格、备注。
- **只给摘要（`content: "summary"`）**：正文加密存放或属于别人私下的内容（Feed 保留的原文、会话里的终端输出）；把能公开的标题、来源、摘要放进 `summary`。
- **不要**：密钥、令牌、授权信息；二进制；别人的回答（例如问卷的填写结果）；运行日志。
- **没有“查询时再搜”这种来源。** 内容不能写进索引的，就按“只给摘要”声明，正文留在你手里；系统搜索只列出和读取，不在查询时调用你的搜索（`defineSearchQueryAction` 已删除，Manifest 里这样声明会被拒绝）。

## 权限与范围

- **来源的受众不能比你原有的读取更宽。** 原来只给本机界面看的内容（例如 Shelf 的剪贴板历史，所有剪贴板动作都只对 `user`）单独声明一个来源，第六个参数传 `["user"]`：索引照常建立，助理、工作流与 MCP 客户端发现不到它，授予也不能放宽。来源必须对 `user` 开放（索引以本机用户建立），否则声明检查拒绝。
- 调用者看不到你的来源，就看不到你的结果；正文由读取器提供的条目，还要求调用者能用读取器。这些都由动作目录的现有授权决定（Web 用户、每个 MCP 客户端的授予、助理的单独开关、生成插件的安装授权），不要自己再判断一遍。
- 项目作用域的来源只在该项目里被搜到；`"home"` 作用域的来源在任何项目和项目外都能在“个人”范围搜到。
- 插件在项目里被停用或卸载，系统删掉它的索引内容；重新启用后从你的数据重建。

## 让人挑一个对象（`search.references`）

Agent 问「挂在哪个 Goal 下」这类要人挑对象的题时，候选来自系统动作 `search.references@1`：按种类在调用者的项目里搜，每一个都经它的主人的读取器、以调用者的权限重新读过才给出，模型给不了候选。人提交之后、交给运行之前，宿主再读一遍；读取器抛 `<plugin>.not_found` 或调用者已不能读，这一题就被拒，原因是 `reference-unavailable`（宿主的原因，与 SDK 的题型原因并列）。

你不用为此多写什么：声明了搜索来源、读取器按现在的状态回答，你的对象就能被挑、被复核。不要在读取器里放宽「还在」的判断，它就是复核用的那一读。

## 不要做的

- 不要为搜索另建表、另存一份正文，或在你的动作里调用搜索服务。
- 不要让 `revision` 在内容不变时每次都变（每次都会重读正文），也不要在内容变了时不变（结果会过期）。
- 不要在条目里放调用者不该看到的字段：条目是按“能用这个来源”的授权返回的。
- 生成插件（插件创作台）目前还不能声明搜索来源：它们的动作由设计的 operations 派生，不含协议型动作。

## 样例与验证

- 每个分区一份存储、一个来源：Todo（`todo.search.entries`，在个人空间和每个项目里各读自己那份）。
- 项目内容：Form（`plugins/native/form/src/search.ts`）、Pages（`pages.search.entries`）、Goals（版本与读取器一致）。
- 只给摘要：Feed（`feed.search.entries`，保留正文加密）、Inbox、Sessions。
- 按分区读：Cognia、Jelly（三种对象、三个读取器）。
- 只给本机的人：Shelf 剪贴板（`shelf.clipboard.search.entries`，受众 `user`）。
- 宿主提供的动作：Characters（不是插件；`modules/characters/src/action-bindings.ts` 的 `bindCharactersActions` 绑定，宿主在 `apps/local-host/src/characters-host.ts` 注册提供方）。
- Runtime 插件：Coding（路由兑现）。
- 测试：`tests/system-search.test.ts`（协议、中文与短词、增量、失败、停用、重建）、`tests/system-search-host.test.ts`（真实宿主、项目隔离、MCP 授权、未知插件仅凭声明接入）、`tests/system-search-lifecycle.test.ts`（停用/启用、重启、MCP 进程、助理消费）、`tests/search-references.test.ts`（挑对象的候选）、`tests/security-invariants-object-references.test.ts`（S-26：提交前的复核）。

## Long searchable content

Publish the complete authorized text or use `subjectContextPage(snapshot, request, caller)`. Search follows its opaque `next_cursor` under the original caller, checks the object and revision at every read, and indexes the joined text. Page sizes count Unicode code points. An owner reporting an incomplete body without a continuation keeps the partial-content flag. Source page size is a caller choice. Continue a listing until its cursor is null.
