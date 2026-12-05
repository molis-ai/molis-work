# #2613（P 线 0a，头 93bc1866e5）合并改动清单 · 统筹 12-04

三份评审合成一张：安全评审 `p-2613-security-review-1204.md`、C 合审 `c-2613-contract-review-1204.md`、方向审阅 `direction-review-2613-p0a-1204.md`。按用户 12-04 的新做法：这张清单和 0b 叠在同一条分支上一次做完，做完报一次头，一次评审、一次整轮。途中不用逐条回我；只有「要用户定」的写在文末那一节里回我。

## 一、统筹裁定：三类动作不随 0a 放开（按严的定，不放开现有拒绝）

安全评审发现：`actionPermission`（`apps/local-host/src/permission-host.ts:149-165`）判定时作用域一律取调用方自己的空间，Home 上登记的动作也算「同空间」，于是同一空间任何已启用插件都能直接调受众含 plugin、效果标成 read / local_write 的宿主动作。其中三类有用户决定管着，0a 不得放开，维持「持有声明并获授的许可才能调」，没有的被拒，各补一条断言拒绝本身的用例：

1. **用本人已登录账号的**（第 70 条「已登录账号给别的插件用要本人点一次」；矩阵 :268 个人空间的已连服务先勾选，D-13）：
   - `connectors.records.read`、`connectors.account.read` 等（`connector-record-actions.ts:25-27`）
   - 连接器 MCP 工具与 `resources.read`（`connector-mcp-actions.ts:79-106`；效果按外部服务器自报的标记判 `mcp-tool-actions.ts:91-95`，不能拿自报标记当依据）
   - `connectors.web_search.query`（`web-search-actions.ts:27-29`）凡是走本人账号或本人密钥的
2. **启动本机程序的**（用户 12-03：声明 + 授权，确认单单独一行；与本 PR 自己的「exec 要问人」一致）：
   - `agent.mcp.save` + `agent.mcp.control connect`（`agent-host-capabilities.ts:458-467`，处理器 `library-actions.ts:18-45`）——能配置任意 stdio 程序并启动，却标成 local_write。效果改实（exec），或保留许可门，二选一，结果必须是没授权的插件被拒。
3. **改本人连接设置的**：`connectors.connection.control`、`authorization.cancel`、`local.prepare`、`cli.prepare`、`setup.prepare`、`setup.execute`、`images.connections.save`（能改 `base_url`）。

做法你定（把目标的真实作用域传给 check() 让地板生效 / 改实效果标记 / 这几项保留 holdsPermission），原则是：不新造名单特例，优先让统一权限服务按真实作用域与真实效果自己得出拒绝；做不到的那几项在 PR 正文写明是过渡、由哪一刀收。

顺带核实并回我一句：`images.connections.save` 改 `base_url` 后，已存的凭据会不会发到新地址。会的话是独立的安全缺陷，单列。

## 二、正文要补列的由拒变放（有依据，如实列出）

- 花钱的模型类调用不止 `agent.draft-text`：`images.jobs.start`（付费生图）、灵光、工作流、PPT、Cognia、技能等 metered 动作——依据矩阵 :264「插件 A → 平台服务（模型…）ALLOW」。逐个列出动作名。
- 上面第一节里不走本人账号的那部分（例如不用本人账号的联网搜索），依据 :228 / :263。
- 写明：0a 合入后本人没有入口对「某个插件调某个动作」写显式拒绝（第 107 条：不做单项开关，不想让某个插件用就停用它）。

## 三、必须改

1. `notePluginLeftPartition` / `notePluginJoinedPartition`（`permission-host.ts:91-97, 125-132`）只有测试在调，注释却说宿主装配会调——Home 级插件被移出某个分区后，权限服务仍算它启用（C-09 缺口）。接上并补用例；接不上就删掉并写明由谁挡。
2. 正文与 S-15 行说「C-11 跨空间仍被拒」，但 0a 这条路碰不到这道地板（作用域与 `project_id` 都设成调用方自己的空间，:156-161），实际挡跨项目的是每个项目各自的动作目录；PW-2 测的只是「插件在那个分区没启用」。说法改准；第一节若改成传真实作用域，这条随之成立，用例补上。
3. （C）`docs/system/CONTRACT-CHANGES.md` 登记三项：删 `allowed_capability_ids`；`own_call`（见下一条）；调用者是插件本身时改由 `pluginPermits` 判、拒绝码 `actions.plugin_permission`。正文补一句对调用方的影响。
4. （C + 方向）`own_call`：内核能按调用方推断就在本 PR 删掉这个公开合同选项；推断不了回我原因（文件:行）并在注释写明哪一刀删。无论哪种，内核守卫排除生成的首页（`context.home_page`），补一条断言拒绝本身的用例。

## 四、建议（同批带上）

- 目录逐行算可用性时每行问一次 check()、读一次权限库——同一次遍历里记住答案或发现时不问；正文「availability 反映 check() → P3a」按实际改。
- 测试替身 `pluginPermits` 集中成一个；测 LocalHost 的用例改用内存库的真权限服务。
- `runsPluginsBeside` 注释写明只给开发入口用、何时删；登记键与 `spaceOf` 对不上（只会更严）顺手对齐。
- 委托（`plugin-action-delegation.ts:36-66`）：B 现在能借 A 的全部可达范围，将来对 B 写的拒绝能经委托绕过（评审推断）——让嵌套调用也问一次 B，或写进 S-43 并说明为什么不问。
- 旧注释还在说 consumes 名单把关：`projects.ts:403`、`workspace-artifacts.ts:12/:576`、`plugin-callers.ts:82`、`plugin-executor.ts:110`、`plugin-platform.ts:112`、`permissions.ts:246`——并进 0b 文案清单。
- 正文测试表里的「action-dependencies」实际在 `security-invariants-plugin-dependencies.test.ts`，改对。

## 五、0b（叠在同一条分支）

- 删 Manifest `consumes` 的读写；`local-web-actions.ts:123` 页面阶段的 consumes 判定一并删（否则同一个插件后台能调、页面读不到）。
- 25+ `HOST_SERVICE_PERMISSIONS`：出一张表（每项：谁在读、改走权限服务后的效果、有没有由拒变放）。没有由拒变放或依据清楚的一并叠进来；拿不准的留表里回我。

## 六、要用户定的（做完上面再回我，一次回）

目前我的判断是没有：第一节三类按严的维持拒绝，第二节有矩阵作依据、由我如实告诉用户。你做的过程中若发现哪一项按严的做会让现有自带插件用不了（例如某个自带插件今天靠声明 + 安装授权在调这三类动作，改后被拒），把插件名、动作名、文件:行列出来回我——那是要问用户的。
