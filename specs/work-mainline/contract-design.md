# 第 36 批第 2 项合同设计稿：事项容器、事项来源与主线服务

状态：已实现（2026-11-16，第 36 批第 2 项），落地时的改动记在 §10。设计稿 2026-11-15，已评审（M1～M7 已改入）。需求在[主线](spec.md) §2、§5、§6 与[事项线](../work-line/spec.md) §5、§6（第二片）；本批交合同与服务，切换器、列表菜单与按事项的工作台状态在第 37 批第 2 项。主线服务包第 32 批已建（线读取、安放、后台任务，不存东西），本批在它上面加事项容器与存储。

验收：MLN-12、MLN-13、MLN-14、MLN-18、MLN-22，以及本稿 §9 的 MLC-01～MLC-14（服务层，界面验收随第 37 批）。

## 1. 一览

| # | 做什么 | 落在哪 |
| --- | --- | --- |
| 1 | 事项与主线的类型、动作 | `packages/contracts/src/services/mainline.ts` 增量 |
| 2 | 事项来源声明：呈现声明里一种对象可以带 `item` 一节（新建、自家关联、下一步三个可选动作） | `platform/presentation-declaration.ts`、SDK 的 `validatePresentationDeclaration`；动作形状 `platform/work-items.ts` |
| 3 | 主线存储：每人每项目的事项、分组、顺序、固定、当前、最近、已完成，事项里装的对象 | `horizontal/mainline` 新 Home 库 `mainline/mainline.db` |
| 4 | 「装进事项」是一条 placement 关联，由主线服务用 `placement_relation` 声明（关联名 `holds`） | 主线服务的五个关联动作 |
| 5 | 线读取按事项给；事项来源的下一步上线；安放多「另一件事项」「不归事项」 | `readWorkLine`、`placeTask` |
| 6 | 首批来源：Goals（`goal`：新建、下一步）、Coding（`coding_session`） | 两个插件的呈现声明与动作 |

## 2. 事项与主线

```ts
// 事项本身是一种 ActionSubject：{ kind: "work_item", id: item_id }。placement、搜索、组合服务都按它认。
interface WorkItem {
  item_id: string;
  /** 直接新建的轻量事项的名字；由插件对象变成的事项没有名字，名字、状态、完成向 source 的主人读。 */
  name?: string;
  source?: ActionSubject;
  /** 从哪个对象变回来的；再变成同一种时接回它，日子也照它的，不再问。 */
  was?: ActionSubject;
  created_at: string;
}
interface MainlineGroup {
  group_id: string;
  /** 默认三组：现在、接下来、等别人。改了名字就有 name，界面文字只按 default 取键，不存译文。 */
  default?: "now" | "next" | "waiting";
  name?: string;
  /** 组内先后；固定的在前，顺序也在这里。 */
  items: Array<{ item_id: string; pinned: boolean }>;
}
interface Mainline {
  /** 排列或装进的东西每变一次就换一个。写动作不带它；打开着的页面拿它判断要不要重读。 */
  revision: string;
  items: WorkItem[];
  groups: MainlineGroup[];
  /** 已完成：用户确认后收进去的，最近的在前；可撤销、可放回。 */
  completed: string[];
  current: string | null;
  /** 最近切过的，最近的在前，最多 3 件（MLN-23），不含已完成。 */
  recent: string[];
  /** 本人说先做的那一样，排在线的最前；它不在线上了就不起作用。 */
  first: ActionSubject | null;
}
```

- **事项只是容器（MLN-22）。** 合同里只有名字、由哪个对象变成、装了什么、排在哪；没有状态流、负责人、截止、评论。已完成只是排列的一部分（收进「已完成」折叠区），不是事项的状态：由插件对象变成的事项是否「完成」向主人读，用户确认后才收进去。
- **每人每项目一条主线**，本人、项目从调用上下文取；第一次读时给出默认三组、空事项。
- **一个对象只变成一件事项**：同一 `source` 再「设为事项」返回已有那件。
- 每件事项可以继续装入调用方可读的对象。挂载按加入时间、对象种类和 ID 稳定分页，调用方可选择页长。
- **当前事项按人与项目各一件**，不按窗口；每个窗口自己的工作台状态归第 37 批。最近切过的列表后写为准。

## 3. 动作（`system.mainline`，项目范围）

每件事项有独立的整数修订，从 1 起步。实际改名或转成对象时与事项同笔递增；原名改回也算一次。同名写入、移动事项及改动其他事项均保留该版本。正式对象的正文修订同时计入来源对象当前的修订。

本人、Agent、MCP 都能调（MLN-13）；工作流只能读。写动作都不带 `expected_revision`，后到的写落在当时的排列上（第 113 批去掉单机 CAS，决定 70；原「改排列的写带修订、冲突回 `mainline.conflict`」已删）。权限：读 `mainline:read`，写 `mainline:arrange`（新）；宿主像给角色的权限一样把它加进本机本人的权限，Agent 与 MCP 经同一套授权取得，不另开名单。

**要等别的主人的写（评审 M1）。** `items.create` 的 `from`／`create_as`、`items.convert`、`holds.bind`／`holds.create` 要先以调用方身份读或建来源对象，都声明 `scheduling: "concurrent"`，返回后先 `beforeEffect()` 再提交主线这边。新建来源对象的输入带 `request_id`（由主线服务从调用方给的 `request_id`——没给就用调用号——连同人、项目、种类和名字或事项派生），来源主人按它重放同一个对象；主线这边按来源唯一索引幂等，所以取消或冲突后重试不会多出一个 Goal。

`items.convert` 在请求来源创建前核对主线修订。提交时已经过期的请求直接返回当前排列。来源已创建后发生的排列冲突返回同一错误，使用同一请求号重试会取回该对象并继续绑定。

| 动作 | 输入 → 输出 | 说明 |
| --- | --- | --- |
| `mainline.read@1`（查询） | `{}` → `{ mainline, sources }` | `sources` 是这个调用方目录里声明了事项来源的种类：`[{ kind, owner, create: boolean, next: boolean }]`，供「设为事项」「建成 xx」 |
| `mainline.read@1`（查询） | `{ counts?: true }` → `{ mainline, counts? }` | 主线；带 `counts` 时一次给出每件事项与每组的等你、在跑数（评审 M2：切换器不按事项逐个读线，MLN-17、MLN-23、WLN-19） |
| `mainline.subject.read@1`（查询） | 平台的主体读取形状 | `work_item` 作为主体：轻量事项给名字，由对象变成的给来源对象的标题（以调用方身份读）；placement、搜索、组合服务按它认事项（评审 M3） |
| `mainline.items.create@1` | `{ name } \| { from: ActionSubject } \| { create_as: { kind, name } }`，可带 `group_id`、`request_id` → `{ mainline, item }` | 起个名字；把对象设为事项（先以调用方身份读一次对象，读不到就拒）；「建成 xx」以调用方身份调来源的新建动作，再把新对象设为事项。默认放进第一组的最后 |
| `mainline.items.convert@1` | `{ item_id, kind }`，可带 `request_id` → `{ mainline, item }` | 「变成 xx」：在来源里新建对象并和轻量事项绑上，装的东西不变，名字改向来源读（MLN-21 在第 37 批走界面） |
| `mainline.items.detach` | `{ item_id }` → `{ mainline, item }` | 「变回轻事项」：只解除和来源对象的绑定。名字照它当时显示的留下，那个对象改为装在事项里，再「变成」同一种时接回原来那个（MLN-30） |
| `mainline.items.rename@1` | `{ item_id, name }` | 只对轻量事项 |
| `mainline.first.set` | `{ subject: ActionSubject \| null }` → `{ mainline }` | 「换一件先做」；`null` 回到原来的先后 |
| `mainline.objects.complete` | `{ subject, completed }` → `{ subject }` | 请对象的主人标完成或重开。主人没声明 `item.complete` 就拒。要 `mainline:control`：排事项的权限不含动别人的对象 |
| `mainline.items.move@1` | `{ item_id, group_id, index, pinned? }` | 组内拖动、移到别的组、固定在前。`index` 是组里看到的位置，固定的始终在前 |
| `mainline.items.complete@1` | `{ item_id, completed: boolean }` | 收进已完成、撤销、放回；事项不存在或已在所求状态就返回当前排列 |
| `mainline.items.remove@1` | `{ item_id }` | 从主线移出：删容器和它的「装进」关联，不删装的对象、不删来源对象（MLN-10） |
| `mainline.groups.edit@1` | `{ op: "add" \| "rename" \| "delete" \| "move", ... }` | 删组时组里的事项并到相邻的组（前一组，没有前一组就后一组），一件不丢（MLN-04） |
| `mainline.switch@1` | `{ item_id: string \| null }` | 切换当前事项；`null` 是不选事项；更新最近切过 |
| `mainline.items.contents@1`（查询） | `{ item_id, page_size?, cursor? }` → `{ held: ActionSubject[], next_cursor, related: [{ source, subjects }], issues }` | 每页给出装入的对象引用，末页的游标为 `null`。首页以调用方身份读取来源插件的关联和问题。标题与形态由组合服务取 |

**「装进事项」的 placement 关联**（批次文件：用 placement 已有的 `placement_relation` 声明写，声明方是主线服务）。主线服务在自己的提供方上声明关联 `holds` 的五步，输入输出照 `defineTaskServesAction` 的写法在合同里固定：

| 步 | 动作 | 形状 |
| --- | --- | --- |
| `list` | `mainline.holds.list` | `{ subject }` → `{ targets: ActionSubject[] }`（`target: { kind: "work_item" }`；显示词走拥有方字典键，不硬编码 `noun: "事项"`，见 D-97；动作无 `@1` 后缀，见决定 70） |
| `bind` | `mainline.holds.bind@1` | `{ subject, target }` → `{ targets }`：放进事项（可以同时在几件事项里） |
| `release` | `mainline.holds.release@1` | `{ subject, target }` → `{ targets }`：只删这条关联 |
| `candidates` | `mainline.holds.candidates@1` | `{ subject }` → `{ targets: [{ subject, current }] }`：「放进事项」可选的事项，当前事项在前 |
| `create` | `mainline.holds.create@1` | `{ subject, name }` → `{ targets }`：新建一件轻量事项并放进去 |

放进之前以调用方身份读一次这个对象（`resolveActionSubject`），读不到就拒（`mainline.subject_unreadable`），所以不能把读不到的东西装进来。placement 的服务代码今天按 Goal 关联写（第 32 批记过）。为免第 44 批再对两种形状（评审 M4），本批在 `platform/placement.ts` 加按角色通用的关联动作定义器（`definePlacementRelationAction(role, …)`：`list`／`bind`／`release`／`candidates`／`create`，主体与目标都是 `ActionSubject`），`holds` 用它；Goals 的 `goal` 关联照旧，第 44 批改 placement 服务读多个关联名、让对象菜单的「放进事项」经 placement 走时再换。本批不为事项另写关联名或通道。

## 4. 事项来源声明

写在呈现声明里那种对象上（主线 §5：和呈现声明同一段）：

```ts
interface PresentationObject {
  // ……现有字段
  /** 这种对象能变成事项。标题、状态、是否完成读这一份声明的字段与状态映射（状态环取 done 家族即完成），不另写一份。 */
  readonly item?: {
    /** 「建成 xx」「变成 xx」：本 Manifest 自己的动作，形状见 `defineItemCreateAction`。没有就不出现在这两处的选项里。 */
    readonly create?: string;
    /** 自家关联：这个插件里和这个对象相关的东西（`defineItemRelatedAction`）。 */
    readonly related?: string;
    /** 本人在线上标完成、重开时调的动作（`defineItemCompleteAction`）。声明了它，这种对象到日子就是「要做的事」；没声明，日子只是一个时间。 */
    readonly complete?: string;
    /** 下一步：一句话、能不能直接开始、开始时调哪个动作（`defineItemNextAction`）。 */
    readonly next?: string;
  };
}
```

- 三个引用都是 `capability_id@version`，必须是本 Manifest 自己的、形状对得上的动作；SDK 的 `validatePresentationDeclaration` 检查，作者和平台跑同一份（`parsePluginManifest`）。装上的插件与内置插件同一条路，宿主没有按插件名的分支（MLN-14）。
- **完成信号**（主线 §5 的一行）不另声明：完成就是状态映射到 done 家族；变化经第 32 批的「等你」读取那一个订阅送到页面（事项线合同设计稿 §11），不另起事件。
- 动作形状（`platform/work-items.ts`，SDK 转出）：
  - `create`：`{ name, request_id }` → `{ subject }`；同一 `request_id` 返回同一个对象。少了日子就建不了的（日历），在声明里写明要 `date`，页面先问哪天再建，动作多收一个 `date`。
  - `complete`：`{ subject, completed }` → `{ subject }`。
  - `related`：`{ subject }` → `{ subjects: ActionSubject[] }`，最多 200 个。
  - 「本来就属于这件事项」（`defineItemBelongingAction`）：`{ item_ids }` → `{ items: [{ item_id, subjects }] }`。主人自己记着这层关系时声明它，按形状发现，不写进呈现声明；一次问清所有事项，列在事项里、计入等你的件数。助理用它给出在事项里开的对话（MLN-16、MLN-17）。
  - `next`：`{ subjects: ActionSubject[] }` → `{ items: [{ subject, next: null | { text: string; waiting_on?: string; start?: { action: ExactActionReference; input: Record<string, unknown> } } }] }`：一次批量；`text` 是动词开头的短句，`waiting_on` 是「还差什么、在等谁」（本批文件设计语言建议）；`start` 只能是来源自己的动作。
- 主线服务读声明：宿主从同一份可信目录交给它（同组合服务的 `SurfacePlugin`），插件不能自报别家的种类。

## 5. 线读取与安放

- **线读取按事项给。** `mainline.line.read@1` 的输入加可选的 `item`（事项 id）。不带时照第 32 批（项目的线）。带上时：
  - 只留主体在这件事项里的事件：事项的来源对象、装进的对象、来源的自家关联里的对象；
  - 装进的对象里没有登记方报、但呈现声明有时间角色的，从主人的呈现取值（一种对象一次批量）读出：有 `due_at` 的放「接下来」、有 `happened_at` 的放「已办」、状态映射带 `needs_decision`／`needs_acceptance` 的放「现在」旁边并算等你；三样都没有的不上线，只在「这件事的东西」里；
  - 来源有 `next` 的，下一步作为一个建议事件放在「接下来」的最前（`suggestion` 种类，`open` 为来源对象）；
  - 背后任务照第 32 批：任务总表里为这些事件办的，以及装进这件事项的任务。
  - 时间角色：沿用呈现声明已有的 `due_at`（排在）、`happened_at`（发生于），不新增角色；日程的「开始于」随第 53 批接日程时再看（事项线合同设计稿 §8 已定）。
- **安放的两种新去处。** `mainline.place@1` 的输入加一个与 `to` 并列的 `item`（评审 M5：「为哪个事件办」和「在哪件事项里」是两个维度）：`{ kind: "item", item_id }` 放进另一件事项——同时解除它在别的事项里的「装进」，所以只出现在一条线上；`{ kind: "none" }` 不归事项，从所有事项里拿出。任务进事项就是 `holds` 关联绑上任务对象，任务为哪个事件办以及授权、预算、数据范围照常。带 `item` 时须有 `mainline:place` 与 `mainline:arrange`；更换归属在主线库一次提交，原有归属在失败时保留。

- **一条线的先后（122-2）。** `workPathOf`（`packages/contracts/src/services/work-line.ts`）把读到的事件、任务和排列排成「办完的 → 现在能做的 → 以后会来找人的 → 还没开始的」。页面在已经读到的内容上跑，服务替助理跑，两边是同一个函数。
  - 先后只看事实：本人点了先做的 → 前一件做完、轮到它的 → 有人停下来等回答的（等得久的在前）→ 出错要看的 → 过期和今天到期的 → 新来的 → 有别的事在等、自己又没人在办的；一样时按本人排的事项顺序。排在别的事后面的不在「现在能做的」里（§11）。
  - 只对声明了 `complete` 的种类，到日子才算「要做的事」。
  - 页面上，已经站在本人眼前的那件一直在最前，直到它答完、放一放或本人换一件；这只是页面自己的规矩，服务给助理的先后不受影响。
  - 本人放一放的排到以后，菜单里的件数也不算它。
  - 提供方报的一行只要打开的地方不对，就只少那个链接，并报一条问题；行本身照样显示。
- **路上发生的事。** 事件可带 `along_the_way`：它说的是「那段对话里定过什么」，不代表那个对象结束了，所以不影响对象自己在线上的位置，也不计入「等你」。

## 6. 存储（`mainline/mainline.db`，`horizontal/mainline` 的 Home 库）

```sql
CREATE TABLE mainline_items (owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, item_id TEXT NOT NULL,
  name TEXT, source_kind TEXT, source_id TEXT, created_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (owner_actor_id, project_id, item_id),
  CHECK ((name IS NULL) != (source_kind IS NULL)));
CREATE UNIQUE INDEX mainline_items_source ON mainline_items (owner_actor_id, project_id, source_kind, source_id) WHERE source_kind IS NOT NULL;
CREATE TABLE mainline_arrangements (owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, revision TEXT NOT NULL, arrangement TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_actor_id, project_id));
CREATE TABLE mainline_holds (owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, item_id TEXT NOT NULL, subject_kind TEXT NOT NULL, subject_id TEXT NOT NULL, added_at TEXT NOT NULL,
  PRIMARY KEY (owner_actor_id, project_id, item_id, subject_kind, subject_id));
CREATE INDEX mainline_holds_subject ON mainline_holds (owner_actor_id, project_id, subject_kind, subject_id);
```

- 存的只有：轻量事项的名字、来源引用、装进的引用、排列（MLN-12）；查不到插件对象的标题、状态或正文。测试按列名与内容核对。
- 删除项目：在宿主的项目删除主人表里加一项，删掉这个项目的三张表的行（同 Characters 的 `charactersProjectData`）。
- 同步：主线是个人数据，个人同步合同落地之前只在本机（主线 §6）。
- **Pre-1.0 零迁移与 `SLIM-05`（已取代原 v1/v2 版本号拒读方案）**：空库按当前建表语句幂等建表（`CREATE TABLE IF NOT EXISTS`），不做表结构/版本号拒读；仅守 `C-11` 归属。

## 7. 记录（MLN-18）

放进、移动、切换、完成、移出都是动作调用，网关的出口记录（`horizontal/observation` 的 `exitRecord`）已经写下操作者、动作、输入与结果；这些动作的输入输出只有事项 id、轻量事项的名字和对象引用，没有对象正文。不另写一份记录通道。测试核对：一次放进留下一条 `action.call`，带操作者与事项引用，查不到对象正文。

## 8. 开工前检查（15 项）

| # | 结论 |
| --- | --- |
| 1 事实主人 | 事项容器与排列、「装进」关联归主线服务；对象内容、完成与否、下一步归来源插件；任务为哪个事件办归任务主人 |
| 2 插件同等待遇 | 任何插件在呈现声明里写 `item` 就是事项来源；Goals、Coding 走同一条；测试用装上的沙箱插件验 |
| 3 能力注册 | 全部动作注册在 `system.mainline` 一处；关联用 `placement_relation`，不另写名单 |
| 4 合同 | `services/mainline` 增量；`platform/presentation-declaration` 加 `item`；新 `platform/work-items`；跑 `api:update`、`actions:update`、`versions:generate` |
| 5 包边界 | 存储与规则在 `horizontal/mainline`；宿主只装配与给目录；插件只声明 |
| 6 表与存储 | 新 Home 库只由主线服务读写 |
| 7 兼容与迁移 | 不涉及：新库从版本 1 开始 |
| 8 安全边界 | 本人、项目从上下文取；装进、设为事项都先以调用方身份读对象；新增 `S-mainline-own-line`：别人的、别的项目的事项与读不到的对象被拒，各一条拒绝测试 |
| 9 调用次数 | 读主线一次查库；线读取按事项时，发现一遍，每家登记方一次、每种对象的呈现取值一次批量、下一步一种来源一次批量；不按对象逐个请求 |
| 10 升级与数据 | 新库版本 1；金样随升级回放重生 |
| 11 成果与过程项 | 不涉及 |
| 12 页面、外壳与文字 | 本批不出界面；默认分组名存 `default` 键，不存译文 |
| 13 错误 | `mainlineErrors` 加 `conflict`、`item_missing`、`subject_unreadable`、`source_unavailable` |
| 14 冲突面 | `horizontal/mainline`、`services/mainline`、呈现声明、Goals 与 Coding 的呈现声明；第 39 批分支也改 Goals Manifest，按依赖顺序合并 |
| 15 全局最优 | 插件：一份声明三种可选动作；平台：主线、placement、组合服务各管一段；助理：同一组动作即可安放到另一件事项；后续：第 37 批只接界面与工作台状态，第 44 批去掉 Goal 一等概念时不用改事项（关联不按 Goal 形状写） |

## 9. 验收（服务层）

| 编号 | 怎样验 |
| --- | --- |
| MLC-01 | 第一次读给出默认三组；起个名字建成轻量事项，放进第一组最后（MLN-08 服务部分） |
| MLC-02 | 移动、固定、改组后顺序立即生效，重开库后保持（MLN-03 服务部分） |
| MLC-03 | 删组时组内事项并到相邻组，一件不丢（MLN-04） |
| MLC-04 | 写落在当时的排列上：不要求读时的修订，带来旧修订也不拒（第 113 批改，原「过期修订被拒」已删） |
| MLC-05 | 设为事项与建成 xx：以调用方身份读或建来源对象；同一对象再设返回原事项；没声明 `create` 的不出现在 `sources` 的可建里（MLN-08、MLN-14） |
| MLC-06 | 装进、移出只改关联，不删对象；移出事项不删装的对象和来源对象（MLN-10） |
| MLC-07 | 存储里只有名字、引用与排列，查不到插件对象的标题、状态或正文（MLN-12） |
| MLC-08 | 别人的、别的项目的事项，与读不到的对象，都被拒并留诊断行（MLN-13、`S-mainline-own-line`） |
| MLC-09 | 一个装上的沙箱插件在呈现声明写 `item` 后与内置插件一样出现在 `sources`，可设为事项、可给下一步（MLN-14、WLN-22 服务部分） |
| MLC-10 | 线读取按事项只给这件事项里的事件、带时间角色的装进对象与来源的下一步；没装 Goals 时照常（WLN-21、WLN-22 服务部分） |
| MLC-11 | 安放到另一件事项、不归事项：只改「装进」关联，任务不停、不重做（WLN-32、WLN-36 服务部分） |
| MLC-13 | 等别的主人的写：取消后用同一请求重试只得到一个来源对象，等待期间排列被改也照样落地、只建一个；`next.start` 指向别家提供方的被拒；`mainline.read` 带 `counts` 一次给出每件与每组的数（调用次数） |
| MLC-14 | `work_item` 作为主体能读出名字；放进另一件事项后只在那一件里 |
| MLC-12 | 放进、移动、切换、完成各留一条工作记录，带操作者与事项引用，无正文（MLN-18）；合同里没有状态流、负责人、截止、评论字段（MLN-22） |
| MLC-15 | 空库幂等建表，事项改名后重开保留；按 `SLIM-05` 与 Pre-1.0 零迁移规则，不再以版本号或表结构比对拒读，仅守 `C-11` 空间归属。 |

## 10. 落地时的改动（2026-11-16）

- 库文件名是 `mainline/mainline.db`（与 assistant、placement 等宿主的 Home 库同一写法），不是设计时写的 `.sqlite`。
- `holds` 五步的字段用 `definePlacementRelationAction` 的通用名：输入 `subject`／`target`／`name`，输出 `targets`（候选是 `targets: [{ subject, current }]`），不是 `item`／`items`。
- `request_id`：`items.create` 与 `items.convert` 都可带调用方自己的请求 id；来源收到的 `request_id` 由它（没给就用调用号）、人、项目、种类和名字（或被变成的事项）派生。所以同一次操作里建两个不同的对象得到两个，别人的请求也重放不出这个人的对象。
- 来源的发现按安装的提供方 id 对：Host 信任的安装用插件 id，别的安装用安装身份（`plugin-install-…`）；`sources` 里的 `owner` 仍给插件 id。来源各步只在调用方目录里可用时才算：`sources` 的 `create`、`next` 按调用方此刻能不能调来给，没有授权就是 `false`。种类本身仍列出，因为把已有对象设为事项不需要任何一步。
- 按事项读线时，登记方只能报自己种类的事件，所以来源对象的事件要由来源自己登记；别家登记的事件经来源的「相关」进到这件事项。
- 安放带 `item` 时，任务没有主体读取，核对的是它在调用方自己的任务总表里；读不到就拒（`mainline.subject_unreadable`）。
- `mainline.read` 的 `counts` 从任务总表一次读出：一件事项的数算它装进的任务和为它的来源或装进的对象办的任务，每个任务只算一次。

## 11. 事和事的关联（122-3，2026-12-27）

口径见决定 128（[#4288](https://github.com/molis-ai/molis-work/pull/4288)）。后台动作和项目里的事项页已做，个人空间见 §12，助理提的见 §13。

**三个动作**（`system.mainline`，合同在 `packages/contracts/src/services/relations.ts`）

| 动作 | 谁能调 | 做什么 |
| --- | --- | --- |
| `relations.find` | 本人、助理、工作流程、外部工具；权限 `mainline:read` | 找出没办完的事项两两之间的关联。可以只问一件事项（`item_id`）或一样东西（`subject`）。不存结果，每次现算 |
| `relations.decide` | 本人、助理；权限 `mainline:arrange` | `first`：两件里哪件先做，已经排好的也这样换过来；`dismiss`：看过或不要。带撤销 |
| `relations.undo` | 同上 | 撤回上面的答复：先后不再算数，依据还在的那条会再出现 |

三个都不给插件：动作写 `plugin: false`，调用后面有插件的（它发起的、经它转手的、答案要交给它的）也拒绝（`S-plugin-context`）。

**关联只有五种**：`order` 先后、`contention` 抢同一样、`affected` 受影响、`together` 该放一起、`related` 只是有关。一对事项只给最要紧的一条，顺序就是下表。`together` 和按次数推的规律还没有来源，在第 ⑦ 片做。

| 平台看到的 | 条件 | 得出 |
| --- | --- | --- |
| `waits` | 任务板上乙的对话排在甲的对话后面 | `order`，`fact`：已经是事实，不问 |
| `both_change` | 两段都还有事没办完的对话给同一样东西改出了新版本，各属一件事；或一边是对话，另一边是本人在它第一次拿到或改出东西以后改的 | `contention` |
| `basis_changed` | 乙的对话拿到这样东西、做出了别的，之后甲改了它，而乙那边再没人动过、也没再拿到它 | `affected` |
| `both_use` | 两件事都放着它，或各有对话用过、改过它 | `related`，没有可答的 |

- **从哪里看**　最近 30 天的工作记录：成功的命令动过的对象、AI 一轮里写的文件、给 AI 的材料（本人带给助理的、开着的那样东西都算；只列名字的清单不算）。取数在 `horizontal/observation/src/touches.ts`，与别的读取同一套权限，一律按「给助理用」的开关；本人关了它，`missing` 写 `off`，不装成没有关联。暂停、丢失、到期的那段也写在 `missing`。
- **算在哪件事头上**　对话算它打开时所在的事项，没有就算唯一装着它的那件；交出去的部分自己在某件事项里，就算那件，不并进派出它的对话，也不倒算给它；自己不在哪件里的，往上找到最近一段在事项里的对话。所在的那件办完了，也不改算到上面。本人改的，算唯一放着那样东西的事项。对不上或在好几件里的不硬归。
- **改了才算改**　只认带回新版本的：放进事项、标为已读、确认提醒这类没有新版本，不算改，只说明那段对话还在往下走。代价是不报版本的写动作（目标的多数、一次改好几样的）会漏。
- **宁可少说**　对话自己又查过什么没有记录，所以变化之后它只要再动过，就当它看过了。固定一个版本不算改了那样东西。对话本身和事项本身不算「同一样东西」。
- **看不到的不说**　名字以调用方身份现读；读不到的、本人标了不给 AI 看的（AI 来问时），牵涉它的关联整条不出现，也不说有。插件临时答不上来是另一回事：`missing` 写 `unread`，`decide` 答「暂时读不到」而不是「已经变了」。
- **定过的先后不跟着东西消失**　看不到就撤不掉，所以依据的那样东西已经不在（它的插件答 `not_found`），先后照说，只是不写是哪样（`reason` 没有 `subject`）。本人自己来问时，读不到的也这样说；AI 来问，没权限读和不给 AI 看的仍整条不说。
- **编号跟着依据走**　`relation_id` 由哪两件、哪种和依据算出：依据没变，收起来的不再出现；依据变了就是另一条。`decide` 先重新找一遍，不在了就拒（`mainline.relation_changed`）。
- **存什么**　`mainline_links`：哪两件、谁先或收起、依据的引用和时间，不存名字（MLN-12）。会让一件事最后等它自己的先后不收（`mainline.relation_circular`）。移出一件事项，它的关联跟着走，放回来时一起回来，但已经会绕成一圈的那条不再放回；删项目时一起清。
- **谁的事项**　按调用方的身份读：外部工具读到的是它自己名下的事项，与 `mainline.read` 一样，不是本人的那份。
- **还差的**　事项的来源插件自己报的「相关」没有算进「放着」；既没有自己的接活动作、也没声明能接活（`agent.conversation.takes_work`）的插件，它的 AI 做的事对不到事项上。

**项目里的事项页**（`apps/workbench/src/browser/matters/relations.ts`、`link-scene.ts`；2026-12-28 本人定稿，组件板「事项」一节有样例）

- **平时只画一条**　整页同时只画最要紧的一条：本人刚点开或刚收起的，其次是等本人定的，最后是本人最近排的先后。两件事各引几根发丝线，收到后一件那一行右端的一句话里（「都在修改「…」」「引用的「…」已修改」「先完成「…」」）。只用事项自己的内容栏，不往页边放；线经过的几行给它让出位置，不压字。窄处不画线，那句话写在前一件下面。只是有关的不画，点开那件事才看得到。
- **点开，两件事走到前面**　两个名字从原来的位置走到左边，其余退后变淡；右边写共同修改的内容、谁改的、能做什么。看着哪个名字，说明和按钮就是哪个的。两个名字是一个 Tab 位，上下键换；在名字上按回车走到按钮，再按才定。刚打开、刚换了按钮的 0.45 秒里不收按键，按住不放也不算。正看着时关联没了，说一句再收起。要减少动态的人直接看到结果。
- **定先后**　「先完成「…」」以后两个名字按先后排好，停约两秒走回原处。已经定的可以交换、取消；取消后，依据还在就重新问。「不设先后顺序」「标为已核对」就地写明，按别的之前可以撤销。
- **最后说的算数**　定先后时，如果本人点过「先做」的那样属于后一件，那个选择一起清掉（`relations.decide` 里做）；后一件里按过「下一件」、等有变化再来的，也放回来。
- **谁改的**　证据里的 `by` 是那段对话的引用，名字以调用方身份现读；读不到就只说是哪件事项里的对话，不影响这条关联。
- **先后存在哪、谁读**　`mainline.read` 的 `orders`：谁先、谁后；`first_done`：前一件已经办完（本人标的，或它自己的插件说的，状态落在完成那一族）。插件说的只在带 `counts` 读时才问，最多等 3 秒；没答上来是 `first_unread`，那一行写明暂时读不到是否完成，不当成没完成。后一件办完的不出现。`workPathOf` 只读这一处，页面、助理、项目列表说的先后一样。后一件挪到「稍后处理」，本人点了先做的照样先做；前一件办完，后一件自己上来，写「前置事项已完成」；眼前正有别的事时，它在队里那一行也写。
- **不会等死**　前一件上没人在办、停在一半，或本人按过「下一件」而它不会自己变，页面都把它排到本人面前，问「确认是否完成」。事项本身的「下一件」是到第二天早上再来。
- **不算在等你**　排在后面的那件里要本人答的，不计入「等你」的数字，圆钮也不为它动，直到轮到它；本人从里面挑出来先做的那一样除外。轮到时圆钮按新来的提示一次；事项页和项目面板都不在眼前时，窗口里另说一句。窗口没开着时不发系统通知。
- **什么时候重读**　打开这一页、任何插件的东西有变化、事项有变化时重读，一次只读一份；等结果的操作只等它之后开始的那一次。页面不在眼前不读，打开一件事项不等它。关了工作记录、没读到、有一段没记录，都在「关联的事项」里写明，事项照常用。
- **插件读不到先后**　调用后面有插件的，`orders` 是空的；助理替插件跑的那一轮读这条线，也按没有先后重排（`S-plugin-context` ⑤）。
- **任务板上排好的先后**　是事实，不画也不问，只在「全部」和「关联的事项」里写明在等谁。

## 12. 个人空间看各项目的事项（122-3 ⑤，2026-12-28）

口径见决定 128 ④：个人空间只读看已互通项目的事项，处理时回原项目。样稿 2026-12-28 本人定稿；这里只写做成了什么样。

**一个动作**　`mainline.elsewhere.read`（`system.mainline`，合同在 `packages/contracts/src/services/project-line.ts`，主机里是 `apps/local-host/src/elsewhere.ts`）。只读，权限 `mainline:read`。`all`：没互通的项目也列出来，供本人挑，助理不能带；`fresh`：先把开着的项目重读一遍，不带就立刻答已存下的。

- **谁能问**　只有本人和个人助理，只在个人空间里。在别的项目里问、工作流程、外部工具、后面有插件的调用都拒（`S-mainline-own-line`），动作目录里也标为不可用。
- **哪些项目**　就是设置里已有的「跨空间使用」（D-13），不另设开关。读完开着的项目以后再查一遍，这期间取消的不说。个人助理另外还要过权限服务那一关，本人单独拒过它的项目也不给。从这一页加入，只加入按下的那一个：总开关原来关着时，以前勾过的和「自动包含所有项目」不跟着恢复（`join`，先收后放，总开关最后开）。选了「全部项目」时，不能在这里单独去掉一个，页面写明去设置里改。
- **数据从哪来**　就是项目列表用的那条线（`ProjectLine`，`apps/local-host/src/project-lines.ts`）：眼前这一件，加后面最多四行。开着的项目现读；没开着的给存下的，带 `read_at`，不为了看一眼去叫醒它；从没读过的答 `line: null`；开着却没答上来的标 `unread`。内容没变时 `read_at` 不改写，所以「截至」只会偏早，不会偏晚。
- **存下的按今天说**　读的时候都先过 `projectLineAt`：到了日子的待办、到了时间的「稍后」算需要处理（存线时记下 `then`，到时它是什么），只是个时间的过了就不说，当天到期的隔天算已逾期。只是计划那天做的（事件的 `planned`，由来源插件说），过了那天照原样写计划日期，不说逾期。项目列表用同一个函数。
- **助理少看到的**　本人标了「不给 AI 看」的那一样，连同它所在事项的名字，整条不说；说不出是哪样东西的也不说。所在事项、排在它前面的事项、来源自己的那句话都不给。还有几个没互通的项目不告诉它。件数（`waiting`、`yours`）不给它，免得把看得到的几件当成全部。
- **改不了**　没有从这里改别的项目的动作，也不给项目里的动作开口子。

**页面**（`apps/workbench/src/browser/matters/away.ts`、`away-scene.ts`；组件板「事项」一节有样例）

- **入口**　个人空间原来没有事项页，现在用和项目一样的入口：项目面板里的「事项」和底栏的圆钮。
- **合成一条线**　各项目的事项按与本人自己的事项同样的先后插进来（`reasonOrder`、`wayOrder`，与 `workPathOf` 同一处），自己的先后不变，每一条写明项目名。打开插件时收到旁边的那条线只带本人自己的。没开着的项目，存下时「进行中」的不当成现在还在进行。自己的和各项目存下的都读到以后（开着却没存过的，等现读回来或失败），才定下眼前是哪件，先后不随哪边先读到而变；定下以后才读到的排在后面。
- **眼前是别的项目的**　主按钮「去「…」处理」打开那个项目里的那样东西，助理对话和讨论消息在那个项目里直接打开；「下一件」只在这个窗口里往后排，不写回项目，它说的话变了就回来。
- **全部**　每个项目一组，只列开头几件，写明另有几件需要处理；没读过、正在读、没读到、没读全、截至什么时候，都就地写。
- **选择项目**　页尾「加入其他项目的事项」（加入过的是「更改」）打开。项目名从左边一列走到前面，互通的由发丝线收进左边同一条线；看着哪个，右边就是它现在的事和「加入」「移出」。改的就是「跨空间使用」那个开关，双向生效、持续有效，按钮旁边写明；已加入的写明移出以后会怎样。
- **什么时候读**　打开这一页时先给存下的，再补开着的项目现在的；之后每分钟一次，页面不在眼前不读。同一个窗口的设置里改了「跨空间使用」立刻重读，盖着设置页也一样；别的窗口改的，后台立刻生效，这一页等下一次读。没读到时保留原样，本人按的才报错。
- **不做的**　项目和项目之间的关联在 §13，还没做。底栏圆钮和通知不因为别的项目的事而动，它们在自己的项目里照常提示。

## 13. 助理读了内容提出的关联（122-3 ⑥，2026-12-28）

口径见决定 128 ③：要读了内容才知道的交给助理，它提的必须选一种关联，写明原因和依据。样稿 2026-12-28 本人定稿；这里只写做成了什么样。

**三个动作**（`system.mainline`，合同与 §11 同一个文件，都不给插件）

| 动作 | 谁能调 | 做什么 |
| --- | --- | --- |
| `relations.suggest` | 助理；权限 `mainline:arrange` | 提一条：哪两件事项，哪一种（`order` 先后、`contention` 抢同一样、`affected` 受影响），一句原因，两边各一样东西、一句原文和要对照的几个字。直接生效，带撤销 |
| `relations.withdraw` | 本人、助理；权限同上 | 撤回提的这一条。本人据此排好的先后留着 |
| `relations.check` | 只有本人；权限同上加 `model:invoke`，按用量计费（`metered`），要有文本模型 | 「检查事项关联」：逐件读没办完的事项里放着的东西，问一次模型，核对后存下。一路报读到第几件 |

提的那条由 `relations.find` 一起答，`reason.code` 是 `read`，`found_by` 是 `assistant`，两边写着什么在 `read.parts`；由 `relations.decide` 一样地答复。一对事项里先说平台看到的，再说助理提的。

- **原文说了才算**　两句话都要能在各自那样东西现在的内容里逐字找到（只有空白不计较），要对照的字要在那句话里，那样东西要放在那件事项里，两边不能是同一样。对不上的：助理来提时拒并说明是哪一边，检查时丢掉。
- **改了就撤**　每次说之前都以调用方身份重读两样东西；任何一句不在了，或那样东西已不在那件事项里，这条就不说，改回来又说。没读到、没权限读、不给 AI 看（AI 来问时）的也不说。不发「已失效」的提示。
- **存什么**　`mainline_suggestions`：哪两件、哪一种、助理写的那句原因、两边各是哪样东西，以及那句话在哪、多长、两个校验值。不存原文（MLN-12），显示时从那样东西里现取，挪了位置也找得到。九十天后不再说；到期的、原文没了的，下一次写入时清掉。移出事项时跟着走，放回来一起回来；删项目时一起清。
- **不再问第二遍**　`relation_id` 由哪两件、哪一种和两句原文算出，所以本人答复过、两处又都没变的不再出现；再提一次得到 `settled`，这一条和答复都再留九十天，答复不会先于它清掉。同两句话抄得长一点短一点、换个说法或种类，都算同一条；一次回答里说了几遍，只留第一遍。
- **检查读什么**　事项里放着的东西的全文，和它本身变成的那个对象。本人按下，收的是模型，所以以项目 AI 的身份读：模型不能拿的文件（C-03）、没放开给项目 AI 的外部会话都不在里面，读过的也记进「AI 读过」。对话不读：它说的是怎么做的，说过的话不会再变。标了不给 AI 看的不读，它是事项本身时整件不读也不计数；读完、送出前再查一遍，这期间标上的就不送。名字、标题和正文里的密钥和本机路径在送出前抹掉，长的整份给，由模型按需读。模型给的只认材料里的编号。
- **说清结果**　`found` 是现在说得出来的条数，和页面、`relations.find` 一致：检查期间移走的、排在已定先后后面的不算。能读的不到两件就不问模型，答 `compared: false`；暂时读不到的、有东西不能给模型的列在 `unread`，助理读不到名字的由页面自己写名字。要读的都在写入之前，写入是最后一步，所以停了什么都不留。
- **不会自己跑**　只有本人按下才检查；每天自动找一遍归 `117-7`。助理办事时顺带提，见下面还差的。

**项目里的事项页**（`apps/workbench/src/browser/matters/check.ts`、`relations.ts`、`link-scene.ts`；组件板「事项」一节有样例）

- **平时**　和 §11 同一条线，行尾那句话前面多一枚助理图标，写助理给的原因。
- **点开**　两个名字下面写各自的出处，对面大字是要对照的几个字，下面是整句原文。两束线各到自己的那几个字：不一致的互相靠近又分开，有先后的从前一件通到后一件。看着哪一件，按钮打开的就是哪一件的那样东西。
- **答复**　不一致的「标为已核对」，有先后的和 §11 一样「先完成「…」」「不设先后顺序」。答完在原处写明「这两处内容不变，就不再提示」，能撤销，约两秒半后走回去。
- **检查**　页尾「检查事项关联」，写明会读几件。读的时候写到第几件，发丝线沿右侧下到那一行，其余变淡，原来画着的那一条先收起；读完再写「正在对比」，随时能停，停了什么都不留。刚停下、刚结束的 0.6 秒里不收按键。结果写时间、几件、发现几条、哪件没读到，没有可对比的资料也写明。只剩一件事项时没有这一行。

**圆钮**（`work-line-layout.ts`、`work-bar.ts`，卡片在 `matters/link-card.ts`）

- 单列一组「事项关联」，放在「等你」下面，只列页面会画的那一条，行尾写谁提的或哪一种。不计数，圆钮也不为它变样子。打开圆钮才读，少于两件事项时不读。
- 展开后是缩小的同一张图：两个名字、各自的字和出处、发丝线。能「在事项页查看」，或「标为已核对」「不设先后顺序」；答完原处写明，能撤销。定先后去事项页。

**助理的回复下面**（`assistant/round-relations.ts`）

- 助理提了一条，它那一轮的回复下面就画同一张图，按钮和事项页一样，多两个「打开「…」」。哪一轮说过哪几条记在那一轮上（`AssistantRound.relations`，只存编号），画的是现在的样子：在别处答过、内容改过的，写「这条关联已处理，或其中一处内容已修改」。
- 什么时候提写在助理的常驻指令里：办事时读到的才提，不另外去找，不替本人改到一致。

**动手前先停下问**（`apps/local-host/src/relation-gate.ts`、`horizontal/mainline` 的 `inTheWay`）

- **什么时候停**　本人直接交代的一轮里，助理要改一样东西，而另一件事项的对话改过它、还有事没办完。在它改之前拦下，也在批准卡出现之前；什么都没改。只看会带回新版本的动作，与 §11 的「改了才算改」同一条。交出去的部分、自动开始的轮次不拦：没有人在等着回答。
- **不看模型记不记得**　检查放在助理每次改东西都要经过的那一处，不靠提示词。查不了的时候照常放行，记一条日志。
- **问的是什么**　就是 §11 的「都在改」，编号相同，所以本人在对话里、事项页或圆钮里答都算。为此记下它想改（`mainline_intents`：哪段对话、哪样东西、什么时候，没有名字和内容），依据里写 `wants`。那段对话再开始一轮，或真的改了，这条就不再算。
- **答了以后**　「先完成「…」」：和别的先后一样，前一件标为完成时提醒本人继续；这期间再让它改，仍会停下说明。「现在修改」：收起这条，并替本人把这句话发给那段对话，它接着改，需要批准的照常批准。
- **不在任何事项里的对话**　先后只能在事项之间排，所以先让助理把这段对话放进一件事项（没有合适的就按本人的话新建），再试一次。
- **告诉模型的话**　登记在 `gateway-prompts.ts`（`subjectInUse` 等三条，原文对不上是 `relationQuote`）；名字读不到、不给 AI 看的不带。

**还差的**　个人空间里项目和项目之间，在下一个 PR。文件的改动不经过这里：批准卡上原有的「另一段对话也在改」照旧。
