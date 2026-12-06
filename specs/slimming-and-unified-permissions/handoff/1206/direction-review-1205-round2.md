# 方向审阅第二轮 · 12-05（#2627、#2641、#2656、#2654、s-native-ext-plan）

头：#2627 `d49bba04a7`；#2641 `dfacc3123f`；#2656 `1549844b48`；#2654 `d434f7131a`。初读由子代理做（#2627、#2656 用 Opus，#2641、#2654 用 Sonnet），下面标「已核」的由方向审阅本人对照代码核过。

## #2627（P3/X-3）

12-04 那轮的意见大多已改：`via: "install_grant"` 已删；Home 过渡门已删；「没声明就不发服务」已删；#2613 带进来的四组 `plugin: false` 已收（改成 `space: "personal"`）；`terminal:run` 和 `local-tools:read` 的安装同意已写进权限服务，端口改成必填；`serving` 登记已并进现有登记。「只声明 `connections:use`、不写槽也能加载」是通用改法，不是给 Inbox 开的口子。

1. 高（已核）`plugin: false` 在非测试代码里从 main 的 17 处涨到 27 处，本 PR 新加 16 处：删掉 Home 过渡门后，改成逐个动作加 `plugin: false` 挡插件（`connector-*-actions.ts` 9 个文件、`web-search-actions.ts:20`、`modules/shelf/src/surface/actions.ts:36`、`search.ts:22,32`、`placement.ts:121`）。这在 main 上是「有授予就能用」，现在是由放变拒，正文没列。长期形状：`action.space` 增加 Home 这一值，由权限服务按作用域判，再把这些 `plugin: false` 连根删掉。
2. 中高（已核）整链持有（`permission-host.ts:228-276`）：链上有插件没持有执行或外发类服务，就直接拒、不问本人。结果是 Inbox 补声明 `connections:use`，Coding 补 `vcs:run`，S-43 的转交插件补 `mcp:external`，等于把「目标权限重复申报」请了回来。规则本身是统筹 12-05 按安全评审定的，有 C-11 依据；但 §2.4 矩阵对插件间的外发和破坏类写的是 PROMPT。长期形状：答「要问」，本人同意后记成该插件的长期允许，Manifest 声明只用来提前答掉这一问。
3. 中：「是否由插件页面发起」靠模块级 Map 旁路查（`plugin-page-commands.ts:8`），只有 `actionPermission` 读它；页面路由仍给这次调用发了本人的 `user_action`（`plugin-actions-client.ts:76`）。别处是否把它当成本人亲手操作，待核实。长期形状：在调用身份上写明来源。
4. 中：权限服务之外仍有第二份答案：`holdsPermission`（:94-98，只剩 `manage_permission` 那一处在用，但没标过渡）、`servicePermits` 缺省时退回 `grants.includes`、`use.read` 参数把外发类许可降成「读」来问（:175-186）、两份 `holdsService`（`plugin-service-allow.ts:40-50` 与 `permission-host.ts:190`）、可选端口 `requireRead?` / `recordEnabledConsent?`。
5. 低：`actions:delegate` 仍读安装授予；`home-plugins.ts:249-251` Home 启动时自动给置物架和创作台记执行、外发两类长期允许，正文应写明这是宿主自动记的。

## #2641（L1 分页）

1. 中（已核）一批数字既不在 L5-01..14 里，也没有登记：观测按每个上报者每天 64 MiB 计额度，超了就丢（`horizontal/observation/src/writer.ts:130`）；JSON 请求体 256 KiB 改成写死的字面量（`acceptance-http.ts:91`、`mainline-http.ts:110`）；个人设置值 16 KiB 超限拒绝（`person-settings/src/index.ts:106`）；文档展开 20 MiB 按绝对字节算（L5-01 是按压缩比）；`SKILL_ROUND_AUTO_LIMIT`、`ONBOARDING_DOCUMENT_TEXT_MAX`。逐个改成登记进 §5.7.2 的 L5，或者删掉。
2. 中（已核）分页有两种形状：对象正文用 `{offset, page_size}` 按字符偏移分页（`action-subjects.ts:60`，默认 32,000 字），其余用 `{cursor, page_size}`；游标至少有 4 处各自拼接（`sqlite-keyset-page.ts:25`、`text-search-index.ts:429`、`attention-reader.ts:220`、`refresh.ts:77`）。长期形状：合同里只给一套 encode/decode 和一个 `page_size` 校验，默认值由插件声明。
3. 低：新增的截断 `.slice(0, 1000)`（总览 held 行标题）、`.slice(0, 12 - nodes.length)`（目标图 12 个节点），待核实是不是只用于展示；有几条边界测试锁死了具体数字（第 501 个、第 60,001 个字符），建议收成「超过旧上限都成功」。
4. 正面：总览事件窗口改成 Manifest 里可选的 `overview_projection.event_window_days`，平台代码没点名任何插件；刷新链和动作链没有为分页另开路。

## #2656（去签名收尾）

1. 中（已核）版本身份只在装包这条路上去掉了：`packages/plugin-runtime/src/index.ts:166,283,286` 只在 `!package_digest` 时比版本、按「必须更高版本」拒，宿主构建和开发目录的路径照旧要走。这就按「有没有包」分成了两条路（铁律 8①、§3.3）。
2. 中（已核）`local_skill_source`（`packages/contracts/src/platform/plugin.ts:76`）按来源决定「我的技能」能不能编辑，等于把 `home_local` 换了个名字。应该交给 `edit_authority`（铁律 8②）。
3. 中：引用锁新加了 `package_digest`（`surface-composition.ts:95` 等，顶替了原来签名的位置），内容摘要成了身份的一环；§3.2 要收成只认 UUID。`SkillSelection` 带着 version、install_id、generation 进了公开 API，`last_package_change` 存了版本从几到几，都没写什么时候删。
4. 中：自带 UUID 首次安装时只认应用目录里那份内容，装上之后外来包可以「确认替换」接手（`plugin-install-service.ts:243-246`），和 §3.2 第 3 条「外来包不得占用自带清单里的 UUID」对不上。（替换走 changeVersion 这一推断待核实。）
5. 中（已核）文档还把签名写成现行做法：`docs/SSOT-MATRIX.md:89,98,188,219,224`、`docs/platform/PLUGIN-PLATFORM.md:101,108`、`docs/system/PACKAGE-BOUNDARIES.md:114`。
6. 正面：签名、发布者键、信任档位、错误码、三语词条基本删干净了，没有长出第二条安装链，也没有新加「问一次替换」以外的拦截。

## #2654（六个插件接入统一刷新）

1. 中（已核）Todo 和 Goals 声明了 4 秒轮询、Images 声明了 2.5 秒，同时又走 `ui.invalidate` 推送（`todo/src/manifest.ts:80`、`goals/src/manifest.ts:113,115`、`images/src/manifest.ts:72`），没写什么时候收。这是插件自己声明的，不算平台硬编码；但长期形状是有了精准失效就只留 `revalidate_on_visible`。
2. 中（已核）Goals 和 Images 用的是可选的 `host.onRefresh?.(...)`（`goals/src/browser/page-hooks.ts:330`、`images/src/browser/client.ts:42`），宿主没传就静默不刷新。应改成必传，同批补上宿主侧的传入。
3. 中：平台侧的业务上限还在（SDK 拒写第 501 条总览行、500 个挂接候选、200 条接续明细），应写进合入条件，不只是「另开一刀」。
4. 正面：`plugin-refresh.ts`、`plugin-frame/view.ts:255`、单条 SSE 都只读 Manifest 声明，没点名插件；六个插件都走同一个 SDK 原语；没有新加限频或冷却。

## s-native-ext-plan（自带插件进 ExtensionHost）

形状对：一条路，不留在宿主进程里运行，同批删掉 `execution` 二分、`registerHostCode`、`inProcess`。要注意：

- 「随应用自带视为已同意」要写成同一套权限记录（§3.4），不能靠 `HOST_CODE_OWNERS.owns()` 跳过同意。
- 界面渲染另开一刀之前，同一份插件代码在宿主和 worker 里各跑一份，等于插件链有两条路，要写明在本批内哪一步合成一条。
- Linux 只用 Node 自带权限模型这一层，属于由拒变放，按方案要问用户。
- 夹具改成从磁盘模块经 ExtensionHost 加载，不给宿主留可注入的进程内加载开关。
- `local_tools` 对全体开放，同意要记进权限服务，和 `terminal:run` 同一种做法。

## 五条主链

四个 PR 都没有长出第二套实现。
