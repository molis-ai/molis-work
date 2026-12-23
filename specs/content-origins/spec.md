# 内容出处与引用反查（123-5）

状态：**本期暂停**（用户 2026-12-22 定，[决定 115](../post-anticorruption-roadmap/reference/decisions.md#decision-115)）。方案按 `origin/main` `a311331b53` 核对，已按一轮代码评审的意见修改；第 9 节三处待定、样稿也还没确认。恢复时先按当时的主线重新核对，再定这三处。没有产品代码。

任务来自[第 123 批 `123-5`](../post-anticorruption-roadmap/reference/batches/123.md#batch-123-item-5)，口径以[决定 76](../post-anticorruption-roadmap/reference/decisions.md#decision-76)、[决定 84](../post-anticorruption-roadmap/reference/decisions.md#decision-84)、[决定 86](../post-anticorruption-roadmap/reference/decisions.md#decision-86) 为准，界面以 2026-12-21 已确认的[出处样稿](../../docs/design/whole-product/index.html#origin)为准。

## 1. 做完以后

1. AI 写进文稿、演示、待办的内容，左侧有一条细线和「AI 起草 · 可编辑」。
2. 你改了哪一段，那一段的标记就消失，别的段不受影响。
3. 点标记，或从页末的「查看出处」，右栏列出谁写的、什么时候写的、来自哪些资料。标记消失以后仍能查。
4. 原件删了，右栏仍向你显示当时的标题和版本，并注明原件已不在或打不开。
5. 导出的 Word、PPT、JSON 和发布出去的固定版本里，没有标记，也没有来源。
6. 反过来能问「这份资料被哪些内容用过」，供 [`124-6`](../post-anticorruption-roadmap/reference/batches/124.md#batch-124-item-6) 做重看清单。
7. 新插件声明一个块、在保存时说一声「写了哪几段、现在有哪几段」，就有同样的标记、出处和反查，不用自己画面板，也不用写同步。

## 2. 现状

| 位置 | 现在怎样 | 缺什么 |
| --- | --- | --- |
| 文稿 | 每个顶层块有稳定编号，「何时加、何时改」记在正文外的 `block_stamps_json`。「材料生成文稿」把所用材料全文附在正文末尾 | 不知道哪段是 AI 写的。附录会一起导出到 Word |
| 演示 | 每页有编号和同样的时间戳。「AI 整理成大纲」读完文档就写幻灯片 | 来源完全不留 |
| 待办 | `sources` 已有来源插件、标题、摘录和对象，`edited_fields` 记本人改过的字段 | 来源没有版本号，也不知道是不是 AI 起草 |
| 对象关系 | `modules/context-ledger` 的 `context_edges` 记谁连谁，Feed、Goals、助理和移动复制在用 | 不记当时的标题。随插件同步要用 `sections` 写法，这三个插件都不是。没有跨插件反查 |
| 固定版本 | `molis_fixed_versions` 是放在插件库里的平台表：插件的 SQL 碰不到，平台写，平台同步 | 这正是本项要照抄的结构 |
| 调用出口 | 每次调用结束都经过 `hostCallReports().observed`，带调用者、动作、输入和结果 | 没有人据此记下「这个对话读过哪些资料」 |

`home_relations` 全仓没有。

## 3. 设计

### 3.1 谁存什么

| 层 | 放在哪里 | 存什么 | 丢了怎么办 |
| --- | --- | --- | --- |
| 出处记录 | 内容主人自己的分区库，平台表 `molis_content_*` | 每段谁写的、改没改过、来自哪些资料 | 标记和出处的唯一事实 |
| 反查索引 | `home.db` 的 `home_relations` | 谁用了谁，只有编号和版本 | 从各插件库重建 |
| 对话读过什么 | `home.db` 的 `conversation_reads` | 某个对话读过或收到的对象、版本、标题和时间 | 不能重建；旧内容照常显示，新写的如实说没有记下 |

标记不进正文。导出管线读的是正文，所以带不出标记，不需要在导出处再清一遍。

不直接用 `context_edges`：它没有当时的标题和段落，也带不进这三个插件的同步。它继续管原来的关系，不搬。「内容来自哪些资料」只在新表，「挂在哪个目标下、从哪份复制来」仍在旧表。

### 3.2 出处记录

三张表由平台建在插件的分区库里，做法与 `molis_fixed_versions` 相同。插件的 SQL 读写都碰不到，也不能声明同名的表。

```sql
CREATE TABLE IF NOT EXISTS molis_content_origins (     -- 一段一行，只记有出处的段
  object_kind TEXT NOT NULL, object_id TEXT NOT NULL,
  part_id     TEXT NOT NULL,              -- 段、页的编号；整件一个标记时为 ''
  draft_id    TEXT NOT NULL,              -- 指向一组来源
  author_kind TEXT NOT NULL CHECK (author_kind IN ('assistant','agent','client','model','plugin','workflow')),
  author_name TEXT NOT NULL,
  words_sha256 TEXT NOT NULL,             -- 这一段最近一次的文字，用来判断是否真的改了
  written_at  TEXT NOT NULL,
  edited_at   TEXT,                       -- 本人改过的时间；有值就不再显示标记
  gone_at     TEXT,                       -- 这一段已从内容里删掉；撤销删除时恢复
  PRIMARY KEY (object_kind, object_id, part_id)
);
CREATE TABLE IF NOT EXISTS molis_content_sources (
  object_kind TEXT NOT NULL, object_id TEXT NOT NULL,
  draft_id     TEXT NOT NULL,             -- given、read 属于一稿；used 为 ''
  part_id      TEXT NOT NULL,             -- used 属于一段；given、read 为 ''
  basis        TEXT NOT NULL CHECK (basis IN ('given','read','used')),
  source_owner TEXT NOT NULL,             -- plugin_uuid，或 system.<module>
  source_kind  TEXT NOT NULL,
  source_id    TEXT NOT NULL,             -- 插件对象为资产 UUID
  revision     TEXT NOT NULL,             -- 没有版本号时为 ''
  title        TEXT, excerpt TEXT,        -- 只留本机
  other_space  INTEGER NOT NULL DEFAULT 0,-- 来自别的空间，整行只留本机
  seen_at      TEXT NOT NULL,             -- 第一次读到这一版的时间，之后不改
  PRIMARY KEY (object_kind, object_id, draft_id, part_id, basis, source_owner, source_kind, source_id, revision)
);
CREATE TABLE IF NOT EXISTS molis_content_origin_changes ( -- 撤销一次 AI 修改时还原用
  change_id TEXT PRIMARY KEY, object_kind TEXT NOT NULL, object_id TEXT NOT NULL,
  rows_json TEXT NOT NULL, created_at TEXT NOT NULL
);
```

`basis` 决定面板怎么写：

- `given` 写「依据」：生成时明确交给模型的，或本人附到对话里的材料。
- `read` 写「起草前读过」：对话里读过，不断言用上了。
- `used` 写「数据来自」或「引自」：图表取数、引用原话、结论引用，不表示 AI 写的。

**一段显示哪些来源。** 取它那一稿里 `seen_at` 不晚于 `written_at` 的，同一份资料有几版时取其中最晚的一版。后来才读的资料不会算到先写的段上。

**稿怎么分。** 对话写同一件内容共用一稿，避免「改动次数 × 读过的资料」这么多行；插件自己调模型，每次生成一稿。

**清理。** 段删掉时只记 `gone_at`，14 天后的下一次写入再删行，与文稿保留可撤销修改的时间相同。一稿没有任何在用、待恢复或撤销记录里的段时，它的来源一起删。

### 3.3 插件怎么接

Manifest 加一个可选块。不声明就没有表、没有服务、没有开销。

```ts
content_origins: { objects: [{ kind: "pages_document", parts: true, sync_collection: "documents" }] }
```

`kind` 必须是本插件有读取动作的对象种类，并且要有 `databases.partition`。`parts: true` 表示按段记，省略表示整件一个标记。`sync_collection` 指这种对象所在的同步集合，省略就不同步出处。

```ts
interface PluginContentOriginsClient {
  /** 在插件自己的写事务里记，随内容一起提交。内容没存，出处也不存；出处出错只退掉出处，内容照存。 */
  join<T>(transaction: PluginDatabaseTransaction, write: (writer: PluginContentOriginsWriter) => T): T;
  /** 还该显示标记的段。 */
  marks(kind: string, ids: readonly string[]): ReadonlyMap<string, readonly ContentMark[]>;
}
interface PluginContentOriginsWriter {
  /** 保存之后的样子：这次写了哪几段，现在一共有哪几段。谁写的、文字变没变、哪段不见了，都由平台判断。 */
  saved(object: ActionSubject, save: {
    readonly changed: readonly ContentPart[];
    readonly present: readonly string[];
    /** 插件自己调模型写的段，连同交给模型的材料。 */
    readonly model?: { readonly parts: readonly string[]; readonly sources: readonly ContentSourceInput[] };
  }): void;
  /** 取数或引用。给出这一段现在用的全部来源，换掉原来的；空数组表示不再用。 */
  uses(object: ActionSubject, part: string, sources: readonly ContentSourceInput[]): void;
  /** 记住这次修改之前的出处；撤销时整组还原，不重新判断作者。 */
  keep(object: ActionSubject, changeId: string): void;
  restore(object: ActionSubject, changeId: string): void;
  removed(object: ActionSubject): void;
}
interface ContentPart {
  readonly id: string;
  /** 这一段的文字，不含评论、备注和版式。平台只留摘要值。 */
  readonly words: string;
  /** 从哪一段来：拆段、剪切粘贴、合并留下的副本、重复待办的下一条。先沿用那一段的记录，再判断文字。 */
  readonly from?: string;
  /** 原话照录，不算起草。 */
  readonly quoted?: true;
}
```

**出处不能拖累保存。** 出处写在事务里的一个保存点中。它自己出错时只退到保存点，正文照常保存，平台记一条诊断，这一段暂时没有标记或标记没撤。取消和撤权不在此列：那时正文和出处都不写（C-09）。

插件拿到的只有标记，拿不到平台替它附上的来源。助理可能读过这个插件无权读的东西，标题也不能经它漏出去。

### 3.4 谁写的

作者只看平台签发的调用者（C-05）。不能只看 `audience === "user"`：插件自己的后台代码调用自己的动作时，`audience` 也是 `user`，只是 `principal` 是插件。按下表从上到下取第一条：

| 情形 | 记成 | 正文标记 |
| --- | --- | --- |
| `quoted` 的段 | 不记作者，来源另用 `uses` | 不显示 |
| `model.parts` 里的段 | `model` | 显示 |
| 平台证明是本人直接操作（`isDirectHuman`） | 已有记录的段记 `edited_at`，没有记录的不新增 | 撤掉 |
| 助理 | `assistant` | 显示 |
| Coding 等插件的 AI 轮次 | `agent` | 显示 |
| 外部 AI 客户端 | `client` | 显示 |
| 工作流 | `workflow` | 不显示，右栏可查。它可能只是搬数据 |
| 其余：插件的后台代码、别的插件转来的调用 | `plugin` | 不显示，右栏可查；也不算本人改过 |

AI 又改了你改过的一段，这一段重新算 AI 写的。

助理照你的原话记下一条时，平台分不出是不是原话，仍会显示标记。只有明确用「引用」的动作不标。

### 3.5 什么算改过

平台拿这一段的 `words` 和 `words_sha256` 比，不同才算改过。

- 加评论、写块备注、挪位置、改版式、补默认属性，文字没变，不算。
- 误删后撤销，同一段文字原样回来，清掉 `gone_at`，标记还在。
- 改了又按撤销退回原文，标记不恢复。
- 拆成两段或剪切粘贴，用 `from` 沿用出处。拆开后两段文字都变了，标记撤掉，出处仍能查；整段搬走文字没变，标记还在。
- 撤销一次 AI 修改用 `restore`，回到修改前的样子：原来是你写的就没有标记，不管是谁按的撤销。

### 3.6 起草前读过什么

开发规范要求平台能看到的事实由平台附上，不让模型填报，所以动作不加「请写明来源」这种参数。记录点有两处：

| 记录点 | 记什么 | 写成 |
| --- | --- | --- |
| 调用出口 `hostCallReports().observed` | AI 调用成功的顶层读取：标准对象读取和 `knowledge.read`。列表、搜索结果、工具内部的连带读取不算 | `read` |
| 一轮开始、平台装入本人附上的材料时 | 本人附上的对象。助理的 `linkSentMaterials` 与插件轮次的 `pluginMaterialReaders` 两条路都要接，出口看不到它们是给谁读的 | `given` |

- **怎么认出读取。** 出口只给动作编号，没有输入输出类型。宿主拿编号查自己的动作登记（`projectCatalogActionDescriptor`），再用 `isSubjectReader` 判断，不按结果长相猜，也不改 `packages/kernel`。
- **怎么知道主人。** 对象读取用动作所属的插件。`knowledge.read` 的结果没有主人，按对象种类找唯一的读取方；找不到或不止一个就不记，与 `S-material-origins` 的规则一致。
- **归到哪个对话。** 按平台签发的 `audit_actor_id`，跨轮不变，所以「先总结三封邮件，下一轮存成文稿」也有来源。子代理有自己的会话，建子会话的地方（`subagentGateway`）登记它属于哪个对话，读过的归到上级。
- **没有稳定会话的外部客户端**不记读取，写入照样标为 AI，右栏写「没有记下来源」，不和别人共用一个对话。
- **别的空间的资料**照记，但 `other_space = 1`：只留本机，只给本人看。
- **清理。** 每行带对话所在项目和资料所在项目。任一项目删除时经 `forgetProject` 删掉；对话删除时删掉它的全部；插件连数据一起卸载时删掉它的对象。
- 观测记录可以由本人暂停，也会滚动清理，所以出处不从观测库取。

### 3.7 反查索引

```sql
CREATE TABLE IF NOT EXISTS home_relations (
  partition_id TEXT NOT NULL, plugin_uuid TEXT NOT NULL,
  object_kind  TEXT NOT NULL, object_id   TEXT NOT NULL,
  source_owner TEXT NOT NULL, source_kind TEXT NOT NULL, source_id TEXT NOT NULL,
  basis TEXT NOT NULL, revision TEXT NOT NULL, seen_at TEXT NOT NULL,
  PRIMARY KEY (partition_id, plugin_uuid, object_kind, object_id, source_owner, source_kind, source_id, basis, revision)
);
CREATE INDEX IF NOT EXISTS home_relations_source ON home_relations (source_owner, source_kind, source_id, partition_id);
```

- 只收现在还在内容里的段所显示的来源（3.2 的规则）。段删了、换了来源，对应的行就没有了。
- 不同版本、不同用法各占一行。第一段依据第 1 版、第二段依据第 3 版时，两行都在，`124-6` 能看出第一段要重看。
- 另有一张 `home_relation_libraries` 记哪些插件库需要重读。表归 `modules/context-ledger`，它已经是跨对象关系的主人。
- 更新复用 `packages/storage` 的 `derivedIndex`，与跨项目总览同一套：提交前标脏，提交后只读重读。只有动了出处的事务才标脏。打标失败不影响插件保存。停用、卸载、删项目时清掉，重新启用时重读。

### 3.8 查询

| 动作 | 谁能用 | 返回 |
| --- | --- | --- |
| `content.origins.get` | 本人、助理 | 一段或一件内容的作者、时间、来源，以及每个来源现在的状态 |
| `content.origins.used_by` | 本人、助理、有 `content-origins:read` 的插件 | 用过某份资料的内容，按游标分页 |

每个来源都用调用者自己的权限现查：

| 现在的状态 | 本人在本机看 | 助理等其他调用者 |
| --- | --- | --- |
| 读得到 | 现在的标题、当时的版本，可打开；有摘录就显示 | 同左 |
| 读不到，不论是删了还是没权限 | 当时的标题、版本和摘录，写明「原件已不在或打不开」 | 只说有一份资料读不到，不给标题、编号和摘录，不区分原因 |

原件删掉以后，已经查不出这个调用者当初有没有权限，所以保存的标题只给本人。

反查先按调用者现在能读的空间过滤，再逐条核对。插件只得到自己所在空间的结果，没权限和不存在都不列出。索引正在重读时返回 `refreshing`，读失败返回 `unavailable`，不当成没有结果。

### 3.9 同步、移动、复制、发布、删除

| 情形 | 处理 |
| --- | --- |
| 同步到另一台设备 | 平台集合 `@content_origins` 跟着 `sync_collection` 的选择走（`follows`）：那个集合没开，出处也不出去 |
| 同步带什么 | 作者、时间、改过与否，来源的编号、版本和用法。标题、摘录和 `other_space` 的行一律不带 |
| 收到同步 | 缺的字段当作「对方没给」，不清掉本机已有的标题和摘录，也不因此算有变化 |
| 两台设备都改过 | 同一段先比 `written_at`，新的算数；同一稿里有一边改过，就算改过 |
| 移到别的空间 | 作者、时间、来源都跟着走，来源改成 `other_space = 1`；移回来再改回去 |
| 复制、从固定版本新建 | 不带。新内容从头算 |
| 发布固定版本、导出 | 不带 |
| 恢复备份 | 出处记录随插件库恢复，索引全部标脏后重读 |
| 删除内容 | 插件调 `removed`，与删除同一事务 |

移动沿用固定版本随对象搬家的顺序：先写到新库，再从旧库删；中途停下，重试不会丢也不会重复。

### 3.10 界面

- **标记**：SDK 出一个 `renderOriginMark`，样式进设计系统，文字用 `common.origin.*`。文稿里用编辑器装饰画，不进文档结构，复制粘贴带不走。
- **出处栏**：工作台右栏的一个内置块，由工作台画。页面调 `host.contentOrigins.open({ kind, id, part })`。三个插件和新插件都用这一个。
- 可点样稿（未确认）：[文稿](../../docs/design/whole-product/index.html#origin-doc)、[出处栏](../../docs/design/whole-product/index.html#origin-side)、[演示](../../docs/design/whole-product/index.html#origin-slides)、[待办](../../docs/design/whole-product/index.html#origin-todo)。比已确认的一屏多两点：相连的几段共用一个标签，左侧细线本身也能点开出处。
- 状态齐全：加载、没有记录、读失败可重试、原件已不在或打不开、别的空间。三语、深浅色、键盘可达，390 宽度下可用。

## 4. 三个插件

**演示（`plugins/native/ppt/`）**，按页记，`words` 是标题、要点和备注。

- `ppt.outline_ai` 走 `model`，来源是所选文档；粘贴的文字没有来源，只记作者。
- `ppt.outline` 不用模型，用 `uses` 记来源文档。
- `ppt.create`、`ppt.update` 和撤销删页走 `saved`。换图、刷新图表文字没变，标记不动。
- `ppt.charts.set`、`ppt.charts.refresh` 用 `uses` 记这一页的数据表；去掉图表时传空数组。
- `slideContent`、`deckContent` 和固定版本的内容不变，本来就没有这些字段。

**文稿（`plugins/native/pages/`）**，按顶层块记。一个列表、一张表格各算一段。

- `pages.generate` 走 `model`，材料原文写进 `excerpt`。正文末尾的材料附录去掉（待用户定，见第 9 节）。
- `pages.create`、`pages.update`、插入、替换走 `saved`。
- `pages.attach.quote`，以及带来源的追加，标 `quoted` 并用 `uses` 记引自哪里。不带来源的追加走 `saved`。
- AI 或工作流修改前调 `keep`，编号用现有的 `change_id`；`pages.revert` 调 `restore`。
- 编辑器保存时带上新块从哪一块来（拆段、剪切粘贴）。合并留下的副本用 `copy_of` 填 `from`。
- 编辑器里 AI 写出整段并插入时，保存请求带上这些块的编号，走 `model`；替换选中的文字不标（待用户定，见第 9 节）。
- 导入文件、从模板新建不记。

**待办（`plugins/native/todo/`）**，整条一个标记，`words` 是标题和备注。日期、重要、等待不算。

- 整理后新增的走 `model`，来源取这条的 `sources`，补上版本号。采纳时本人改过标题或备注，直接算改过。
- 整理后并入或更新已有待办：只加来源的用 `uses`；真的换了标题或备注才走 `model`。只标完成或重开的，不动出处。
- 助理新建或修改走 `saved`，撤销用 `keep` 和 `restore`。
- 重复待办的下一条用 `from`。
- 待办的 `sources` 仍是详情页来源卡片的事实，卡片不动。每次增加来源（`addSource`）都在同一事务里用 `uses` 记一次，只为反查。标记只在详情里显示，列表不加。

## 5. 新插件的接入要求

写成有条件的要求，不强制。

- 插件把 AI 写的内容存成用户能看、能改的东西，就应当接入；不存这类内容的，不用管。
- 声明了就由平台检查：种类、分区库、对象读取动作、同步集合。写入只能记自己的内容，并且要在同一事务里。
- 「导出不带标记」平台查不到，写进作者必须遵守的约定。
- 没接的插件照常安装使用，只是没有标记、出处和反查。不加构建警告：平台无法从声明判断存的是不是 AI 内容，警告会误报。

要一起改的说明：`skills/molis-plugin-dev/`（`SKILL.md` 一条指引，`elements.md` 一节）、`docs/platform/PLUGIN-DEVELOPMENT.md`、`examples/plugin-sample`，以及创作台自己的开发标准 `horizontal/plugin-studio/src/settings.ts`。创作台不会自动读 Skill 正文，漏了它，创作台生成的插件就不会接。

## 6. 安全

新增一条 `S-content-origins`，附拒绝测试：

1. 插件的 SQL 不能读写这三张表，也不能声明同名表或冒用同步集合。
2. 作者、时间和 `read` 类来源只由平台写。插件传来的作者字段被拒绝。
3. 取消或撤权之后不写（C-09）：和内容在同一事务，提交前复核。
4. 插件读标记时，看不到自己没有提供的来源。
5. 保存的标题和摘录只给本人。其他调用者分不清原件是删了还是没权限。
6. 反查不返回调用者读不了的空间和对象，也不能借此探出某个编号存在。
7. 内容没开同步时，它的出处不出这台机器；开了也不带标题、摘录和别的空间的来源。
8. 同步收到的记录要核对空间、分区、主人和字段，多余字段拒绝。

不放宽任何现有的拒绝。

## 7. 拆分

| PR | 内容 | 主要目录 | 前置 |
| --- | --- | --- | --- |
| ① 出处记录 | 三张平台表、Manifest 块、服务、同步、移动、`content.origins.get`、`S-content-origins` | `packages/{contracts,plugin-sdk,storage}`、`apps/local-host` | 无 |
| ② 反查索引 | `home_relations`、`content.origins.used_by` | `modules/context-ledger`、`apps/local-host` | ① |
| ③ 读过什么、出处栏、接入说明 | `conversation_reads`、右栏内置块、标记组件、Skill、手册、示例、创作台标准 | `apps/{local-host,workbench}`、`packages/plugin-sdk`、`skills`、`docs` | ① |
| ④ 演示 | 第 4 节 | `plugins/native/ppt` | ③ |
| ⑤ 文稿 | 第 4 节 | `plugins/native/pages` | ③、118-3 |
| ⑥ 待办 | 第 4 节 | `plugins/native/todo` | ③、118-3 |

**Step 0**

1. 拆小：①②③按平台能力拆，④⑤⑥每个插件一张。[决定 86](../post-anticorruption-roadmap/reference/decisions.md#decision-86) 要求先落索引；索引要从出处记录汇总，所以 ① 在前，② 紧接着做。
2. 防撞（2026-12-22 实查在途 PR）：
   - 文稿、待办的存储和动作文件正被 [#3768](https://github.com/molis-ai/molis-work/pull/3768)、[#3777](https://github.com/molis-ai/molis-work/pull/3777) 改，待办另有 [#3773](https://github.com/molis-ai/molis-work/pull/3773)。⑤⑥等它们合入。
   - ②③ 要在 `home-stores.ts` 登记新表，[#3782](https://github.com/molis-ai/molis-work/pull/3782) 也在改这个文件。
   - ③ 开工前要重查右栏在途改动（119-4、132-4）。
   - 目前没有 PR 改 `plugins/native/ppt/`。
3. Wave 0：不需要，没有别的泳道等这份合同。
4. 模式：① 改 `packages/storage` 并新增安全记录，按 Mode C，单写手、独立复验，开工要用户点头。②③ 按 Mode L 叠在 ① 上，同在 `apps/local-host`，由同一个写手依次做。④⑤⑥各按 Mode S，可以并行。都跑 T0 和 T1，浏览器和整套交给远端 CI。

本项暂停期间，`124-6`、`114-7A` 都不等它。恢复后，`124-6` 的跨插件反查接 ①②，`114-7A` 的统一出处接 ①③。

## 8. 验收

每个 PR 用隔离的插件测试夹具写行为测试，不断言源码文字。

| 要证明的事 | 怎么验 |
| --- | --- |
| 改一段只撤一段 | 助理写三段，本人改第二段，重开后一、三有标记，二没有，三段都能查出处 |
| 不算改过的操作 | 加评论、写备注、挪位置、改版式、换图、刷新图表、误删后撤销，标记都还在 |
| 拆段和搬动 | 在 AI 段落中间回车，两段都能查出处；整段剪切粘贴，标记和出处都在 |
| 撤销 AI 的修改 | 助理改了本人写的段，再由助理撤销，这一段没有标记 |
| 并发 | 本人和助理同时改同一段，留下的副本带 AI 标记，本人那份没有 |
| 插件后台写入 | 插件用自己的后台任务改 AI 写的段，不当成本人改过 |
| 原话不标 | 助理引用合同里的一句，没有「AI 起草」，右栏写「引自」 |
| 并入已有待办 | 把邮件并进本人写的待办，没有标记，反查能找到 |
| 先后顺序 | 写第一段、读资料、写第二段，资料只出现在第二段的来源里 |
| 跨轮有来源 | 第一轮读三份资料，第二轮存成文稿，右栏列出三份 |
| 附件和子代理 | 助理与 Coding 各附一份资料起草，右栏写「依据」；子代理读的资料归到主对话 |
| 原件删除 | 本人看到当时的标题、版本和摘录；助理和插件只知道有一份读不到 |
| 不漏给别人 | 助理读了个人空间的资料再写进项目，同步载荷、插件返回和助理查询里都没有它的标题和编号 |
| 移动 | 文稿从个人空间移到项目再移回来，本人在本机一直能查到来源 |
| 导出干净 | 解包 `.docx` 和 `.pptx`，查正文、备注、关系和元数据；JSON 导出和固定版本同样查 |
| 同步 | 两个隔离 Home 互传，标记、改过与否一致，载荷不带标题；传过去改完再传回来，原设备的标题还在；内容没开同步时什么都不出去 |
| 反查 | 一份资料被文稿、演示、待办各用一次，反查得到三条；删掉那一页或换掉数据表后少一条；依据过两个版本时两版都列出；停用插件后消失，启用后恢复；删掉索引能重建出同样结果 |
| 删项目 | 删掉项目后，`home.db` 里没有它的读取记录和索引行 |
| 取消不写 | 写到一半取消，内容和出处都没有 |
| 出处出错不影响保存 | 让出处表写入失败，三个插件的正文、幻灯片和待办照常保存，重开后内容完整 |
| 没接入的插件不变 | 没声明 `content_origins` 的插件，库里没有新表，保存、同步和导出结果与之前相同 |
| 不唤醒休眠项目 | 沿用现有的唤醒预算测试，反查不启动插件、不打开项目 |

整项实走和真实模型对照由 `123-5` 恢复后自己做，`123-6` 不验这部分（[决定 115](../post-anticorruption-roadmap/reference/decisions.md#decision-115)）。

## 9. 待用户定

每一项都有两种做法可以来回切的样稿：[附录](../../docs/design/whole-product/index.html#origin-appendix)、[原件删除](../../docs/design/whole-product/index.html#origin-excerpt)、[AI 改写](../../docs/design/whole-product/index.html#origin-rewrite)。

| 事项 | 建议 | 理由与代价 |
| --- | --- | --- |
| 材料生成的文稿，末尾的材料全文附录 | 去掉，改到右栏看 | 正文和 Word 里不再夹着大段原始材料。代价：材料原文只在生成它的那台设备上能看到，别的设备和项目成员看不到 |
| 原件删除后，右栏还显不显示当时的摘录 | 对本人显示 | 样稿里删除后只留标题和版本。附录去掉以后，这里是唯一还能核对原文的地方，所以建议改掉样稿这一处 |
| 选中文字让 AI 改写 | 替换原有文字的不标；AI 新写并插入的整段才标 | 你看过候选才采用，原文也是你的 |

## 10. 不做

- 不给已有内容补标记，也不猜旧内容是不是 AI 写的。
- 工作简报、Cognia 不在本项。Cognia 的跨插件反查等本项恢复后再接，工作简报没有安排。
- 不做「资料变了自动提醒」，那是 `124-6`。
- 不改 `context_edges` 现有的用途。
