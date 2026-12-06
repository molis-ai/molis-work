# P3 方案：借本人账号的来源与连接（表 22、24、`feed.sources.wake`）与四处 `plugin: false` 的替换（P 线，12-05）

给统筹定。只写场景、两种做法的调用链与推荐；第一节的 A 已在 #2628 WIP 里，第二节还没动代码。

## 一、来源管理与连接（22 `connections:use`、24 `sources:*`）与 `feed.sources.wake`

**场景**：插件 X 在本项目里没声明任何拉取或连接许可。本人给 Feed 绑了自己的 GitHub 账号做一个来源。X 调
`feed.sources.update` 把这个来源的范围改大、`feed.sources.schedule` 设成每小时；平台时钟到点以 Feed 的身份、用本人绑的
账号去拉（`plugins/native/feed/src/runtime-wake.ts`），X 再读 Feed 条目就拿到了。或者 X 直接调 `feed.sources.wake`，让本人
已设定时且已到点的来源马上被拉。这是「借 Feed 用本人账号」。

### 做法 A：按最初调用的插件核（推荐，#2628 WIP 已按此写）

- 调用链：X → `feed.sources.update` → 内核 `pluginPermits` → `apps/local-host/src/permission-host.ts` `actionPermission`：
  动作点名的许可里，凡是宿主服务表（`plugin-service-permissions.ts` `HOST_SERVICE_EFFECTS`）定为 `exec` / `external_send`
  的（`sources:pull_*`、`sources:read_repository`、`connections:use`），**调用插件自己**要持有（Manifest 声明 + 安装同意，
  权限服务 `service:<许可>` 只认已存允许），否则 `actions.plugin_permission`、零写入。然后才按动作效果问权限服务。
- Feed 的来源设置四个动作点名它会改到的全部拉取（`runtime-actions.ts` 的 `PULLS`），`wake` 沿用 tick 的许可，所以：
  - 没声明拉取的 X：`update` / `schedule` / `enabled` / `register` / `wake` 都拒（`wake` 由此收口，#2613 正文里列的
    「`wake` 由拒变放」在 P3 关掉）。
  - 声明了并在安装时得到本人同意的插件（本人已同意「这个插件可以用账号拉来源」）：照常能用。
- 通用：任何动作只要会用一项「只认已存允许」的平台服务（跑程序、外发、用本人账号），提供方自己持有不外借；这也正好接替
  #2613 的 Home 级过渡门——Home 上用本人账号或密钥的连接器动作改为点名 `connections:use`，过渡门删掉（见第三节）。
- 不新造许可名、不新造名单、不弹卡（运行中不问人，C-08 的「问」留给 ② 窗口）。

### 做法 B：改来源配置本身要已存允许

- 调用链：X → `feed.sources.update` → `actionPermission` → `check(action:feed.sources.update, effect)`；来源设置四个动作的
  效果改标 `external_send`（理由：它决定之后用本人账号往外拉什么），于是走第 5 步 `prompt`，没有本人对「X 调这个动作」
  的已存允许就拒。
- 问题：效果标错（本身是本机写）；粒度是「X 能不能改来源」，和 X 有没有拉取许可无关；目前没有生产入口写这条允许
  （② 窗口），实际等于对所有插件拒；`wake` 要另标或另议。

### 推荐 A

按真实效果判（用了谁的账号就核谁），一条通用规则同时收掉 22、24、`wake` 与 Home 过渡门，和统筹对 `agent.mcp.*` 定的
「持有它声明的那项才能调」同一口径。

## 二、#2613 四处 `plugin: false`（收口清单一）改成按真实作用域与效果拒

| 动作 | 真实作用域 / 效果 | 做法 |
| --- | --- | --- |
| `assistant.rules.*`、`assistant.followups.*`、`assistant.methods.read` | 本人层面、不分项目 = 个人空间 | 动作定义加一项由主人声明的 `space: "personal"`（「这条动作读写的是个人空间的东西」）；`actionPermission` 对它用个人空间做作用域问权限服务，跨空间地板（C-11）自然得出拒绝 |
| `functions.list / describe / connection.usages` | 本人的判断规则，同上 | 同上 |
| `plugin_builder.drafts.* / build` | 本人的插件草稿，同上 | 同上 |
| `images.connections.save` | 用户第 108 条：只有本人在设置页亲手改地址，AI 和插件不能改 | 见下第 2 点 |
| Feed 来源设置 | 见第一节 | 做法 A（已在 WIP），删 `plugin: false` |

要统筹定的两点：

1. **`space: "personal"` 带来的放开**：个人空间勾选了某个项目后，那个项目里的插件能读写这些个人空间的东西（个人助理
   规则、判断规则清单、插件草稿）；个人空间自己启用的插件同空间默认放行。依据：互调矩阵「个人空间 ↔ 被勾选的空间」一行
   （D-13，「勾选后摘要与正文 ALLOW」）与同空间默认放行。这是由拒变放，会如实列。替代做法是这几组受众只留 `user`、
   `agent`（不含 `plugin`），但那就是换个写法的 `plugin: false`，不推荐。
2. **`images.connections.save`**：现在 Agent、MCP、工作流也能存生图服务（含地址）。
   - 做法 i：受众只留本人，Agent / MCP / 工作流一起收掉（**由放变拒**）。
   - 做法 ii（推荐）：处理器里只在地址变了时拒非本人调用（按 `isDirectHuman`），新建与改名照常；插件以自己身份新建一条
     生图服务配置属同空间本地写，默认放行（由拒变放，依据矩阵「同分区插件」），但它连不上任何账号——连接账号仍由本人在
     平台连接卡里做。更贴第 108 条字面（只管「改地址」），不误伤 Agent 新建。

## 三、顺带：Home 级过渡门（`permission-host.ts` `scope === "home"` 那行）

按第一节 A，Home 上用本人账号或密钥的动作（连接器记录、连接器 MCP 工具与 `resources.read`、走本人账号的联网搜索、连接器
设置）改为点名 `connections:use`（`external_send`，只认已存允许），由同一条「调用插件自己要持有」规则拒；不点名任何许可的
Home 动作按第二节的 `space` 或调用者空间判。之后删掉过渡门。

## 统筹 12-05 裁定（非用户原话）

1. 选 A；「持有」只认权限服务里的已存长期授权。X 线在 #2627 把 `recordInstalledLocalAccess` 改成吃「需要已存允许的许可」清单；
   P3 把清单来源接到宿主服务表 exec/external_send 全部许可，自带插件安装/启用同一步；删 `holdsPermission` 与 `via: "install_grant"`。
   #2627 先合，P3 按 `x/113-x3-packages` 的函数形状写，合入后 merge main。
2. `space: "personal"` 认可。被勾选项目的插件对助理规则/定时、判断规则清单、插件草稿一律拒（矩阵反方向只点名技能/角色/记忆/已连服务，
   一处定义）；个人空间自己启用的插件按同空间默认，由拒变放单列。main 原有 21 处 `plugin: false` 列表发统筹。
3. images 选 ii：地址变了才拒非本人（`isDirectHuman`）；插件新建一条配置列入由拒变放；插件/Agent/MCP/工作流改地址各一条拒绝用例、零写入。
4. 删 Home 过渡门；Home 动作按效果问权限服务（作用域 home，主体 plugin）；用本人账号或密钥的点名 `connections:use`；配拒绝用例。
5. 删「没声明就不发服务」：read/local_write 平台服务对同空间已启用插件一律发出、每次只问权限服务；Manifest permissions 只对
   exec/external_send 有意义。由拒变放表重写，分清「调别家会调模型的动作」与「插件自己调模型、起助手、生图」。
6. 平台登记只留 `currentProjectPluginPlatforms`，删 `serving`/`servingProjectPluginPlatforms`。
7. `servicePermits` 必填；`MATERIAL_PERMISSIONS` 等从表派生；`materials:fetch_local`、`local-tools:read` 作用域 home。
   Git 路由门给文件:行与现在拒什么。
