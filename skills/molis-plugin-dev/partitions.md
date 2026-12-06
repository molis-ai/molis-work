# 统一工作分区：分区存储、总览表、注意事项、推送与依赖

个人空间（`personal`）和每个项目是同构的「分区」（[统一工作分区](../../specs/unified-partition-plugins/spec.md)）。一个插件装一次（Home 一张安装表），在哪个分区启用就在那个分区有自己的一份数据。本页四节写插件怎样声明；字段都在 Manifest，类型在 `@molis-ai/molis-work-contracts/platform/plugin`，由 SDK 的 `partitionDeclarationProblems` 检查（`parsePluginManifest`／`assertManifest` 与安装都会跑它，写错了装不上）。

> 现状与决定 70 统一方向：全部有状态插件（官方内置、创作台生成与外部安装，含最后 6 个原留主库的内置插件）统一使用独立分区库 `databases.partition` 与单一分区插件宿主，**无任何内置 vs 第三方或 `databases.project` 分叉**；按分区装配在每个启用的分区运行实例，到期定时器随宿主起停，个人空间总览（`overview.read@1`，本人与经本人授权的个人助理）、到期投递与随人设置统一工作。新插件一律照本页写，彻底淘汰旧的「个人插件 / 项目插件 / 主库插件」分裂写法。

## 分区存储

- **全员统一独立分区库（决定 70，零并表特例）**：所有有状态插件（官方内置、创作台与外部安装完全一致，绝不把内置插件表并回主库 `molis-work.db`）一律在 `databases.partition` 声明自己的独立 SQLite 分区库 (`version`, `schema`, `read_permission`, `write_permission`; no library name and no `databases.home`): the file is named for the plugin's UUID alone, `libraries/<plugin_uuid>.db`, so two plugins can never share one, 开启 **`WAL + synchronous=NORMAL` + 懒打开（首次读写才 open）+ 闲置自动关闭连接**，兼顾 5–20 倍写性能与空闲插件零文件句柄、零内存占用；彻底取消 `databases.project` 与双宿主分裂。平台在 `<分区根>/libraries/` 下给每个启用你的分区开一份，分区根只由平台求（个人空间是 `<Home>/personal-space/`，项目是 `<Home>/projects/<id>/`）。代码包（创作台与外部插件）同一写法，经 `services.database` 读写。
- **Local folders follow the two-layer model (`D-10`, acting is granting)**: a folder the person granted through the OS picker stays readable; each folder linked to a project has one switch, read-only (只读) or read-write (可读写), stored in the unified permission service as `dir:write:<workspace_id>`. Flipping it is itself the lasting grant, and it is not silently revoked when the folder is re-cloned or its inode changes. There is no single output folder and no slot limit; the same folder may be linked to several projects. Each project has exactly one default working directory (默认工作目录), always read-write, where work that names no folder goes. Writing or running in a read-only folder is refused with `projects.directory_read_only`. Plugins read the current project's folders with `projects.directories.get@1`.
- **你拿不到别的分区**：插件实例按（插件, 分区）起，只看得到自己分区的库 `libraries/<plugin_uuid>.db` 和 `plugin-files/<plugin_uuid>/`；路径写 `..`、链接或别的分区一律被拒（`S-partition-isolation`）。不要在输入里收 `partition_id` 或 `project_id` 来决定读哪份——分区由调用上下文给。
- **删项目与确认框**：删项目时平台把这个分区的整份库删掉，插件不跑自己的代码；确认框里这一行写在 `databases.partition.deletion`（`label` 写无参词键或一行文字，`order` 定先后），不写就是「{插件名} 在这个项目里的数据」。
- **固定成果版本**：要把对象的某一版存进成果库（`artifacts.produces`），在 `databases.partition.pinned_rows` 写记版本的那张表（`table`、`id_column`、`version_column`、`artifact_id_column`、`artifact_version_column`、`write_columns`，可选 `pending_column`）。平台把这一行和成果库的那一版放进**同一个事务**提交，你不自己附库、不写跨库语句；附进来的只会是本分区的主库。
- **跨分区移动、复制**：由平台搬（放置服务读出、在目标分区放入、再去掉原来那份），你只声明三个动作，类型帮手在 `@molis-ai/molis-work-contracts/platform/actions`：
  - `defineObjectExportAction`：把一个对象读成一条自含的记录（`record`）和它现在的修订号（`revision`）；只在本分区有意义的东西（文件夹、Goal、固定的版本）不放进记录。
  - `defineObjectPutAction`：把带来的记录放进本分区。带 `target_id`（移动）就用原 id；这个 id 在本分区已有对象时，只认完全相同的一份（`sameCarriedRecord`，同一次移动的重试），不同就报冲突、绝不覆盖。不带（复制）就建新对象，同一个 `request_id` 总是同一份。
  - `defineObjectRemoveAction`：移动后去掉原来那份，只在仍是读出时的修订号时去；改过了就报冲突，平台把放进去的那份撤回。
  - 不要在动作输入里收目标项目，也不要自己去打开别的分区的库。这三个动作只给本人用（`audiences: ["user"]`）。
- **One baseline, no upgrade steps; upgrading means a new plugin**: `schema` holds the complete current structure, and the platform creates it idempotently (`CREATE TABLE IF NOT EXISTS`, C-12). There are no `upgrades` steps and no plugin library upgrade or rollback engine; `version` is only the library's baseline number, checked when the library opens (a mismatch stops only this plugin). During development an old dev Home is wiped and rebuilt, with no migration and no question about keeping it. To change the structure of a published plugin, publish a new plugin with a new UUID and a new partition library; a same-UUID replacement whose `databases` declaration differs is refused (`plugin.upgrade_validation_failed`). A way for the new plugin to take over the old library's data comes later.
- **随本人走的设置不放分区库**：本人在任何分区都一样的偏好（默认服务、上次用的文件夹）声明在 `person_settings.keys`：每个键写 `key` 和 `kind`（`preference`、`secret_ref`、`connection_ref`、`local_path`）。只有 `preference` 能写 `portable: true`，跟着本人同步到他的其他设备；密钥引用、连接引用、本机路径标 `portable` 会被拒（`S-person-settings-private`）。这些设置只给本机本人和你自己的后台读写，项目 Agent、助理和别的插件都读不到。

```json
{
  "databases": { "partition": { "version": 1, "schema": "CREATE TABLE todos (...);\n<OVERVIEW_TABLE_SQL>",
    "read_permission": "todo:read", "write_permission": "todo:write",
    "deletion": { "label": { "key": "todo.project-deletion.data" }, "order": 10 },
    "pinned_rows": { "table": "todos", "id_column": "id", "version_column": "version", "artifact_id_column": "artifact_id",
      "artifact_version_column": "artifact_version", "write_columns": ["updated_at"] } } },
  "person_settings": { "keys": [
    { "key": "default_list", "kind": "preference", "portable": true },
    { "key": "export_folder", "kind": "local_path" }
  ] }
}
```

## 总览表与到期提醒

个人空间要能一眼看到所有分区的待办、日程、通知和简报，又不能为此把每个项目都启动起来。做法是：**你在自己的分区库里维护一张平台定好格式的总览表，平台只读它。**

1. 在 Manifest 写 `overview_projection: { kinds: [...] }`，种类只能是 `task`（待办）、`event`（日程）、`notification`（通知）、`brief`（简报）、`background_task`（还在跑的后台工作）、`scheduled_run`（定时运行）；可选 `title_text` 给总览里的显示名。不写列名映射、不写 SQL。所有有状态插件统一在自己的独立分区库建 `molis_overview_rows` 表，无需区分主库插件与分区库插件。
2. 从 `@molis-ai/molis-work-contracts/platform/plugin` 导入 `OVERVIEW_TABLE_SQL`（表名 `molis_overview_rows`）原样放进 `databases.partition.schema`，少了装不上。
3. 写业务数据的**同一个事务**里用 SDK 的 `overviewRows(tx)` 顺手更新：`upsert(kind, row)`、`remove(kind, rowId)`、`removePrefix(kind, prefix)`。开发期自觉保持总览摘要精简（标题长度、带时区的时刻、待办状态 `open`／`done`／`cancelled`、优先级 0–3、合法 IANA 时区、通知级别 `info`／`warning`／`urgent`），由插件决定每个种类要保留哪些行，要发布的行连同提醒时间都写全。宿主按安装和种类分页读取完整投影。

```ts
import { overviewRows } from "@molis-ai/molis-work-plugin-sdk";
await services.database.transaction(caller.beforeEffect, tx => {
  tx.run("UPDATE todos SET done = 1 WHERE id = ?", [id]);
  overviewRows(tx).upsert("task", { row_id: id, title, status: "done", remind_at: null, updated_at: now });
});
```

- For recurring events, declare a positive integer `overview_projection.event_window_days` when the plugin uses a forward horizon. `overviewEventWindowEnd(now, projection)` gives its exclusive end, or `null` when omitted. Use stable occurrence IDs and roll the series in its own time zone.
- 需要在插件后台使用本人设置时，在 `start` 中先读一次，再登记 `context.services.personSettings.onChange(refresh)`。本机编辑或其他设备的设置同步到达后，由活跃实例重读。回调只收到变更信号，读取仍由安装的本人设置服务核权。
- **平台怎么读**：只读连接（`SQLITE_OPEN_READONLY`），不运行你的代码、不起你的实例；每行的分区和安装由平台从读的位置盖章，你写不了也冒充不了。同步写入或恢复将该库标成待读，有提醒的写入及时校准到期登记。总览前台至多开一个源库，多库待刷新时，宿主后台逐库读。页面收到 `updating: true` 时展示已返回的摘要和更新提示，并重新查询直到刷新完成。收到 `incomplete: true` 时提示部分来源暂时读不到。只有仍在刷新的来源才需要自动再读。插件在分区停用、卸载或分区删除时，平台立刻删掉对应行。
- **谁能看**：本机本人看他现在能读的分区；个人助理只看本人授给它的分区和摘要字段；项目 Agent、MCP、工作流和别的插件看不到。总览只放摘要，不放正文；`row_id` 会随行交给能看总览的读者，只写对象的标识，不要拼进标题或正文。
- **到期提醒从这张表来**：待办和日程的 `remind_at` 由平台交给到期登记表，到点只唤醒你在那个分区的实例，别的分区不动（`S-partition-wake-scope`）。另一台设备同步来的提醒也会响；同一个键、同一个时间只响一次。到点后满七天才处理到的不再执行，只记为过期（第 95-3 批的规则）。不用另外自己登记这类提醒。

## Attention entries (items that wait on the person)

An entry says "this object of mine needs the person, for this reason". The entry is the plugin's own row; what the person did with it (done, dismissed, reopened) is the platform's.

1. Declare `attention.subjects` (each subject type, the object kind it points at, and its reasons) and optionally `attention.waiting` (the types that show in the person's Inbox and the overview's "waiting on you"). Declare the `attention:write` permission beside it (the SDK's declaration check asks for it). Who owns entries is this declaration: the platform reads them unless the person has refused your plugin `attention:write` in the permission service, or your plugin is switched off, held or removed in that space. A stopped plugin's entries are still read, without starting it.
2. Put `ATTENTION_TABLE_SQL` from `@molis-ai/molis-work-contracts/platform/plugin` into `databases.partition.schema` as is (table `molis_attention_entries`).
3. Write entries with the SDK's `attentionEntries(tx, declaration)` in the **same transaction** as the business write they are about: `create({ subject_type, subject_id, reason, entry_id?, detail? })` (idempotent per subject and reason), `setStatus(entryId, status)` (always a new revision, which is how you raise an item again), `deleteSubject(type, id)`. Keep `detail` a small reference (ids, a rule name, a short label), never a copy of the object's title, body or content: the platform neither caps its size nor filters its key names, so keeping it small is yours (a reader shows what you wrote). It must be a plain JSON object; `__proto__`, `constructor` and `prototype` keys are refused.
4. To sync entries between devices, list `ATTENTION_SYNC_COLLECTION` in `sync.collections` as is. Write no sync code: the platform adds the binding to your partition sync. A received revision never goes back.
5. Read all owners' entries, and record the person's handling, through `services.attention`: `list(page)` / `listWaiting(page)` page by cursor; `setStatus({ owner_plugin_uuid, entry_id }, status, seenRevision)` writes only the platform's handling.
6. An `entry_id` is unique only within its owner's library. Where one string must name an entry across owners (a page, a route, a subject id, a link, another plugin's action input such as Inbox's `entry_key`), build it with `attentionEntryKey(entry)` and read it back with `attentionEntryOfKey(key)` (both from `@molis-ai/molis-work-contracts/platform/plugin-attention`); never join or split it by hand and never fall back to a bare `entry_id`. The owner in a key only says where to look: what the caller may read or change is still the call's.

```ts
import { ATTENTION_SYNC_COLLECTION, ATTENTION_TABLE_SQL } from "@molis-ai/molis-work-contracts/platform/plugin";
import { attentionEntries } from "@molis-ai/molis-work-plugin-sdk";

database.transaction(() => caller.beforeEffect(), tx => {
  tx.run("UPDATE reviews SET state = 'needs_decision' WHERE id = ?", [id]);
  attentionEntries(tx, manifest.attention).create({ subject_type: "review", subject_id: id, reason: "needs_decision" });
});
```

How the platform reads them:

- The person's handling wins while the revision it saw is at least your current one. Changing `updated_at`, or the content at the same revision, does not undo it; only a higher revision (raising the item again) shows your status again. Do not bump revisions to fight the person's choice.
- Each row is checked again against your Manifest on every read: an undeclared type or reason, or a row pointing at another plugin's object, is dropped (a content-free line in the local diagnostic log). Entry text is shown as untrusted.
- Entries of a plugin that is disabled, uninstalled, switched off in the partition or refused `attention:write` by the person are not shown; a stopped plugin's entries still are. Your release must be archived (installed through the normal install path) for the platform to read your library.
- An uninstall that removes your data also forgets the person's handling of your entries; one that keeps your data keeps it.
- Paging has no platform cap, and `detail` has no platform size or key-name limit: a row whose detail is not a plain JSON object is dropped with a content-free diagnostic line, anything else is read as written.

## 推送声明

个人空间里的对象可以推一份到项目（第 111 批落地）。现在先声明 `push.kinds`，每种写：

- `kind`：对象种类；
- `export_action` / `put_action`：你自己的两个动作，就是上面跨分区搬运用的那两个（`defineObjectExportAction` 与 `defineObjectPutAction`，输入类型 `molis.push.export.input.v1`、`molis.push.put.input.v1`），只能写你自己 Manifest 里的动作；
- `revision`：导出记录里递增版本的 JSON 指针（如 `/revision`）；
- `local_refs`：只在源分区有意义的字段（指针 + `strip` 去掉或 `remap` 改指推过去的副本）；
- `children`：导出时一起带走的子记录。

推送只复制，不移动，源分区的对象原样留着；目标分区里那份是新对象、归目标分区。

## 依赖与随启用

- `market.category`：插件在市场和插件选择器里归哪一类，八类之一：`write`、`plan`、`data`、`media`、`knowledge`、`develop`、`inform`、`automate`。
- `dependencies`：同一分区里你依赖的其他插件（最多 16 条），每条写对方的 `plugin_uuid` 和给人看的 `reason`（直白一句话，说没有它会怎样）。
  - `enable_with: true`：本人在一个分区启用你时，平台一并启用它，所有插件同一条规则，代替以前写死的「伴生插件」；
  - `optional: true`：没有它你也能用，平台只提示、不强制。
- 不能依赖自己，不能写同一个插件两次。依赖只说明关系，不给你调用它的捷径：跨插件仍只走公开动作与合同。

## 自查

- [ ] 业务数据在 `databases.partition`，没有按输入里的 `project_id` 选库
- [ ] 能移动的对象声明了读出、放入、去掉三个动作；放入遇到已有的同一对象只认完全相同的一份
- [ ] 声明了 `overview_projection` 的，`schema` 里有 `OVERVIEW_TABLE_SQL`，业务写入和 `overviewRows` 在同一个事务
- [ ] Declared `attention.subjects`: `schema` has `ATTENTION_TABLE_SQL`, `attention:write` is requested, entries are written with `attentionEntries` in the business transaction, and `ATTENTION_SYNC_COLLECTION` is listed in `sync.collections` if entries should sync
- [ ] 提醒写在总览表的 `remind_at`，没有自己再造定时器
- [ ] `person_settings` 里只有 `preference` 标了 `portable`
- [ ] `push` 引用的都是自己的动作；`dependencies` 每条都有给人看的 `reason`

### 用自己的提醒和本人的总览

Todo 的 [投影写入](../../plugins/native/todo/src/overview.ts) 与 Jelly 的[发生项](../../plugins/native/jelly/src/overview.ts)在更新业务记录的事务里给 `overviewRows` 写入 `remind_at`。平台从提交后的本地或同步写入维护登记。对于插件自己的超时任务，可沿用 Images 的[队列回调](../../plugins/native/images/src/plugin.ts)。

```ts
// context 是这个分区的启动上下文。entry_key 在该分区、该安装内稳定。
context.services.due?.register({ entry_key: job.id, due_at: job.deadline });
```

Read the installation’s own entries with `services.due.list({ cursor, page_size })`. Continue while `next_cursor` is present.

到期回调用第二个参数的 `beforeEffect()` 复查权限，再把结果写进本分区业务库。通过 `{ reminder: { title, open } }` 返回用户原文和打开目标。工作中断时在提醒上加 `interrupted: true`，助理会按查看时的界面语言说明原因。宿主等待通知接收成功才确认交付。重复交付同一键与时间时读取已完成的业务结果。

受保护的工作台页面用宿主已验证的本人会话读取任务。个人空间首页的「所有项目的待办」就这样读：列出各可读空间里所有插件写的 `task` 行，按插件分组（总规范 §5.9 第 132 条），一行用插件 UUID 打开到它主人的页面（`?openPlugin=<plugin_uuid>&openItem=<row_id>`，页面按目录投影里的 `uuid` 找到这个插件）。写了 `task` 行就会出现，平台不只认某一个插件。下例可放在工作台的个人空间组件内：

```ts
import type { OverviewReadResult } from "@molis-ai/molis-work-contracts/platform/plugin";
let cursor: string | null = null;
do {
  const page: OverviewReadResult = await globalThis.molisWorkRequest("/api/runtime/overview/read", {
    method: "POST", body: { kinds: ["task"], cursor, page_size: 100 },
  });
  renderTasks(page.items);
  cursor = page.next_cursor;
} while (cursor !== null);
```

路由检查本人页面身份，经 `overview.read@1` 取出可读分区和当前字段。**按决定 70（跨空间极简与个人空间特例）**：普通项目空间默认互相隔离不跨空间；**个人空间（`personal`）是唯一特殊空间**（默认仍不跨空间），用户在**个人空间的「空间配置」**下打开跨空间开关并勾选允许使用的空间（统一落入 `UnifiedPermissionService` 持久生效，关闭/取消勾选即时撤权守 `C-09`，取代原助理设置页逐项目 × 逐字段 `overview_grants` 矩阵），个人空间及个人助理仅按已勾选的允许空间读取摘要与正文（勾选即长期有效、不再按次询问；被勾选空间内也可使用个人空间的技能、角色、记忆与已连服务）。插件提供本分区投影，其 SDK 调用不能越权代读未授权空间。见[工作台路由](../../apps/local-host/src/runtime-overview-http.ts)、[总览动作](../../apps/local-host/src/overview-actions.ts)和[页面使用位置](../../apps/workbench/src/browser/personal-tasks.ts)。全部有状态插件（无内置 vs 外部双轨）走同一套零唤醒只读同步发现（`110-2`）与跨库原子推送（`111-1`）路径，插件服务装配见[插件宿主服务](../../apps/local-host/src/plugin-host-services.ts)。

滚动窗口在 Manifest 声明 `overview_projection.rolling_window: true`。从分区移除后再启用，若原分区库仍在，平台为该安装登记一次立即到期的窗口刷新。首次启用空库由插件按实际写入自行登记。有滚动窗口的插件可用 `services.due.register` 登记合同常量 `OVERVIEW_REFRESH_ENTRY_KEY`。即使关机超过七天，平台也只唤醒原分区的原插件来重建当前窗口。处理器在提交前调用 `beforeEffect` 并登记下次刷新。此键不产生用户通知；普通日程的漏提醒仍以七天为限。
