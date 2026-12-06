# U4 徽标 · 短设计（未写码）· 12-05

> **113 不做，供 125-3 参考**（统筹 12-05 裁定）：
> - 依据：决定 82 写明「56-1 的提醒口径与角标协议以 125-3 为准」，`56.md` 也写明角标协议随 125-3 交付。
> - 文末「要统筹定的」①②③ 三条，留给 125-3 开工时再定。
> - C1 已合入的 `badges?` Manifest 块不动。

- 作者：113 U 线。
- 依据：
  - 统筹 12-05 裁定：不建 `setBadge`；收到 `badges` 帧就重读 `query_action`；和现有 attention 数字收成一条链，不另起第二套。
  - 现状：`origin/main` `2369816e19` 与 X1 `6583e74a13`。

## 一句话

徽标就是 `/api/attention` 这次读取里多出的一部分 `badges`。
- 宿主替每个声明了 `badges.query_action` 的已启用插件，以本人身份调一次这个动作，得到「数字或红点」。
- 页面沿用现有那一条订阅：收到 attention 帧，或收到 topics 含 `badges` 的 invalidate 帧，就重读。
- 画在左侧插件栏和页签上。
- 不新建接口、不新建 SSE、不新建表，平台不替插件数数。

## 现状（核对过）

- 合同：C1 已有 `badges?: { query_action?, refresh? }`（`plugin-manifest.ts:274`），`InvalidateTopic` 含 `"badges"`。
  - 没有 `setBadge`，没有任何消费方。
  - `query_action` 的输出形状也还没定。
- attention 这条链（X1 改过以后）：
  - `attention-http.ts` 一次读取，把通知、后台任务、主线和市场待投递数一起返回。
  - 页面的 `scripts/client/attention.ts` 经 X1 的 `subscribeShellEvents` 收 `attention` 帧以后重读，再派发 `molis-work:attention`。
  - 助理铃铛、后台任务数、主线底栏都从这一份结果画。
- 外壳现在的角标只有两种：市场更新数 `.plugin-rail-update-count`，以及后台任务数。都不是插件声明的。
  - 收件箱的「待你处理」条目没有按插件显示在栏位上。

## 设计

### 1. 合同（一处，C 线落，或随 U4 同 PR 落，请统筹定）

- `query_action` 的输出：`PluginBadgeReading = { count?: number; dot?: boolean }`。
  - 两项都没有，就不显示。
  - 不带 `tone`、`label` 文案：栏位上只是一个数字或一个点，说明文字归插件自己的页面。
  - 「只认数字和点」是展示约定，不是限额：数字多大都照实显示，宽度交给 CSS。
- 删除 spec §5.7 S09 与 `elements.md` S09 行中的 `services.ui.setBadge`，改成「数据变了调 `invalidate({ topics: ["badges"] })`」。只有一条路。

### 2. 宿主（`attention-http.ts` 加一部分）

- `AttentionSources` 加 `badges?(only?: string): Promise<Record<plugin_uuid, PluginBadgeReading>>`。
  - 项目页取本项目已启用的插件；Home 页取 Home 级插件，`partition_id = null`。
  - 个人空间不跨进别的项目，和 attention 现有范围一致。
- 读法：
  - 经 ActionService 以本人身份调用 `query_action`，与首页、主线切片同一条（X1 的 `aggregate-slices.ts`）。按 `(plugin_uuid, partition_id, revision)` 缓存。
  - 迟到的插件不拖累整次读取：先回已有的，迟到的那一片经 `attention` 帧补推。等待时间沿用首页和主线已定的值，不另设。
  - 某一插件读失败，该插件记 `null`：页面保留它上次显示的值，其他照常（与 attention 每部分各自失败的规则一致）。
- 按插件局部重读：`GET /api/attention?part=badges&plugin_uuid=<id>` 只回那一份。只是同一路由的筛选参数，不是第二个接口。
- 停用、移出、撤权以后不再调用，也不留它的数字：随 U2 的 `directory` 帧在页面上移除（C-09）。

### 3. 帧（零新增）

插件调 `services.ui.invalidate({ topics: ["badges"] })` 后，X1 已有的 invalidate 帧会带上 `plugin_uuid` 与 `partition_id`。
- `attention.ts` 收到 topics 含 `badges` 的 invalidate 帧，只按 `plugin_uuid` 重读那一份（上一节的筛选参数）。
- 收到 `attention`、`reset` 帧，整份重读，徽标跟着一起读。

### 4. 页面（U）

- `scripts/client/attention.ts`：结果里多一项 `badges`，随 `molis-work:attention` 一起派发，不加新的 DOM 事件。
- 一个画徽标的小模块：听 `molis-work:attention`，按 `plugin_uuid` 找到栏位上的插件格和页签条上的页签，画数字或点。
  - 样式把 `.plugin-rail-update-count` 抽成共用的 `.mw-count-badge`。
  - `aria-label` 走三语词条，如 `workbench.plugin-badge.count`。
- `badges.refresh` 的 `interval_ms`、`revalidate_on_visible`、`revalidate_on_focus`：照 X1 在 `plugin-frame/view.ts:253-255` 的写法。
  - 只在页面可见时计时，到点只做第 3 节的「只读这一份」。
  - 不另起全局轮询。没声明的插件零唤醒。

### 5. 和 attention 的关系（只有一条链）

- 读取：同一路由 `/api/attention`。
- 推送：同一条 `/api/events`，以及同一个主窗口选举（Web Lock 与 BroadcastChannel）。
- 页面事件：同一个 `molis-work:attention`。
- 不从 attention 条目自动推出徽标：要显示收件箱待处理数，由收件箱自己声明 `badges.query_action`，在动作里调 `listWaiting()` 数。保持按需声明（Opt-In），平台不猜。

## 切分

| 项 | 内容 |
|---|---|
| 目标 | 声明了 `badges` 的插件在栏位和页签上显示数字或红点，数据变了即时更新；没声明的零参与 |
| 文件 | `apps/local-host/src/attention-http.ts`、各分区装配 `sources` 的位置（`project-host.ts`、Home 侧同名处）、`apps/workbench/src/scripts/client/attention.ts`、新建一个画徽标的小模块（放在 `scripts/client/`）、`styles/immersive-navigation.ts`、`tab-workspace-strip.ts`、三语词条、`packages/contracts`（输出类型，见第 1 节）、`skills/molis-plugin-dev/elements.md` 与 S09 行、`horizontal/observation` 覆盖登记（新的读取入口） |
| 依赖 | X1 合入（attention 帧与切片）、U2 合入（移出时清掉徽标） |
| 测试 | `tests/attention-route.test.ts`：多出的 `badges` 部分；某一插件失败不影响其他；停用后不再调用。`tests/plugin-rail-selection.test.ts`：栏位上的数字和点。`tests/security-invariants-attention-inbox.test.ts`：另一个分区读不到、撤权以后零读取，只加不改。 |
| 删什么 | 无旧代码可删；`setBadge` 从 spec 与 Skill 文字里删 |

## 要统筹定的

1. **`setBadge` 从合同里拿掉，要改 spec。**
   - spec `slimming-and-unified-permissions` §5.7 S09 写了 `services.ui.setBadge({count, dot, tone, label})`。
   - 路线书 `125-3` 写「原 `56-1` 的角标协议（Manifest `badges` 与 `services.ui.setBadge`）随本步交付（决定 82）」。
   - 两处都要改成「声明 `query_action` 并调用 `invalidate`」。另外，`125-3` 把徽标排在那一批：现在提前到 113 做，是否与决定 82 冲突，请统筹判断，需要时再问用户。
2. 输出类型 `PluginBadgeReading` 由 C 线加，还是随 U4 同 PR 加。推荐随 U4 同 PR 加：只有 U4 消费，「谁加字段谁改完」。
3. 不带 `tone` 和 `label`。推荐不带，以后有真实需要再加。

## 没查清的

- 页签条上的页签，和栏位上的插件格，在分屏或多标签时是不是一一对应：同一个插件开了两个页签时，两个都画，还是只画栏位。倾向两个都画，数字相同。
- Home 侧装配 `AttentionSources` 的确切位置，等 X1 合入后照它的写法找。
