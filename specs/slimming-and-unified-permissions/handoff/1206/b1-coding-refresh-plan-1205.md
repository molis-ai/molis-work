# B1 · Coding 接刷新协议的方案（只出方案，不写代码）· 12-05

依据：`c-manifest-protocol-design-1205.md` §1、§2、§5「coding」行与「统筹处理（12-05）」里用户的 7.1/7.3/7.6 答复。代码位置以 #2622 头 89c75c87bf 为准。动手要等 C1（合同）和 X1（新链）合入。

## 1. `watchRevision` → `onRefresh`

**现状**
- `plugins/native/coding/src/browser/main/directory-mount.ts:83`：页面可见时每 2 秒 GET `/view-revision`（`PluginViewRevisions`），版本变了就 `read(false)`；同文件 :84 另有 `whenVisible` 每次转为可见时读一次。
- 服务端只有一处主动失效：`session-lifecycle.ts:49` 归档/恢复后 `services.ui.invalidate()`；其余靠宿主「命令成功后自动刷新」（`project-host.ts:786-800`）。
- Git 嵌在 Coding 页里（`ui.embedded_plugins` 含 Git、Diff），它自己的 `plugins/native/git/src/browser/client.ts:41` 也是 `watchRevision`，忙时返回 `false` 让下一轮再读；Git 服务端 `plugin.ts:38` 调 `ui.invalidate()`。

**去向**
- 前端：`directory-mount.ts` 改成 `host.onRefresh(event => read(false, event.signal))`，删 :83 的 `watchRevision`、`browser/types.ts:6` `Lifetime` 里的 `watchRevision`；:84 的 `whenVisible` 读改为在 Manifest 的 `directory` 与 `conversation` 视图上声明 `refresh: { revalidate_on_visible: true }`（行为相同：切回可见读一次），首次挂载照常读一次。不写 `interval_ms`（现在的 2 秒只是等版本号，新链由失效帧推来，不需要定时）。
- 服务端：`session-lifecycle.ts:49` 改成 `services.ui.invalidate({ topics: ["view:directory", "overview"], subjects: [本会话] })`，只让目录和总览重读那一条。
- 命令：按用户 7.1 答复，没写 `invalidates` 的命令默认 `["self"]`，所以 Coding 不补也不退化。B1 只做两件事：① 不改任何视图的命令（如只读型探测、复制草稿）写 `invalidates: []`，免得白刷；② 只动目录的会话命令写 `["view:directory", "overview"]`。要逐个数（设计稿 §8-7），动手时列进 PR。
- Git（若归 B1，见待定 b）：`client.ts:41` 同样改 `onRefresh`；「忙就返回 false 下轮再读」改成：忙时记一个 `stale` 标记，忙完自己读一次（新链里 handler 同时只跑一个、后来的合并成一个待办，不再有「返回 false」的语义）。`plugin.ts:38` 改带 topics/subjects 的 `invalidate`。
- 嵌入：Git 帧在 Coding 页里收不收 Git 自己的失效帧，等 X 答 §8-4（倾向收）。`plugin-page-authority.ts:341` 放行嵌入插件读 view-revision 的那段由 C2+X2 删，不在 B1。

## 2. `clientUses: ["git"]`（`registration.ts:25`）

**现状**：编译期私有登记字段。工作台把 Git 的客户端打进 Coding 的帧，作为 `host.clients.git` 交给 Coding（`browser/workbench.ts:75` 挂 Git 伴随浏览器：`show`、`browse`、`offerCommitDraft`）；连带 `plugin-workbench.ts:52-82` 的 `withUsedClients`、`stylesheetUses` 合并，`plugin-registry.ts:43,68` 与 `scripts/generate-plugin-registry.mjs:53` 的校验。全仓只有 Coding 用。

**去向（建议，和设计稿 S11 写的 `ui.assets` 略有不同，请统筹定）**
- 不新加字段：Coding 的 Manifest 已有 `ui.embedded_plugins: [Git, Diff]`，对所有插件一视同仁。X 的加载器按 `embedded_plugins` 把被嵌插件声明为可嵌入的客户端入口（被嵌插件自己在 Manifest `ui.assets` 里声明哪个包可被嵌）装进帧，`host.clients` 改按 **UUID** 取（`host.clients[GIT_PLUGIN_ID]`），不再用短名 `"git"`。
- Git 没启用（依赖是 `optional: true`）时取不到，Coding 现有 `gitBrowser = null` 分支照旧。
- 删：contracts `plugin-registration.ts:78,95` 的 `clientUses`、`plugin-workbench.ts` 的 `withUsedClients` 与相关合并、registry 校验、生成脚本的 `SHORT_ID_LISTS`。这些是平台侧，归 C2+X2 同 PR；B1 只改 Coding（和 Git）这一侧，与 X 的加载器同批或紧随其后。

## 3. `settingsClient`（`registration.ts:22`）

**现状**：Coding 的设置区（方法库 + MCP 服务器列表）由 `codingSettingsContribution` 在服务端出 HTML，再把 `CODING_SETTINGS_CLIENT_SCRIPT` 整段**内联进平台设置页**执行（`plugin-workbench.ts:173,224`；`settings-renderer.ts:75` 还靠「脚本文本里出现了哪个键」挑文案）。插件代码跑在平台文档里，不走 `srcdoc` 那条唯一插件链。

**去向（设计稿 S10：`settingsClient` → `settings.view_id`）**
- Manifest 已有 `view_id: "settings"`、`slot: "settings"` 的视图。设置页改成像其他插件视图一样，在 `srcdoc` 帧里渲染这个视图，由 Coding 同一个 `clientFactory` 挂载（像现在 `host.view.task` 分支那样加 `host.view` 为设置视图的分支），设置区的打包代码并进工作台客户端包。
- 删 `settings-client.ts`、`settingsClient` 登记字段、`pluginSettingsClients`、`settingsText` 的字符串包含挑键（后两样是平台侧，归 X/C2；置物架 `modules/shelf/src/surface/surface.ts:30` 也用 `settingsClient`，它是平台入口，不在 B1）。
- `browser/settings/mcp.ts:248` 启用 Coding 后 `location.reload()`：按用户 7.6 答复改原地更新——启用后等 U 的 `directory` 帧，或本页 `host.invalidate()` 后自己重读；不整页重载。
- `browser/settings/mcp.ts:287` 每 3 秒 `setInterval` 读 MCP 状态：按 7.11 插件自己的定时器不拦。建议仍改成在设置视图声明 `refresh: { interval_ms: 3000, revalidate_on_visible: true }` 加 `onRefresh`，行为不变、隐藏时由平台暂停，少一段自管定时器与 `isConnected` 判断。

## 4. 顺带：`specimens`（`registration.ts:26`）

组件板「插件行视图」（`apps/workbench/src/board-plugin-rows.ts`）读各插件登记的 `specimens`。设计稿 §8-5 倾向挪进测试夹具；Coding 与 Diff 一起处理，跟着 B 线对 §8-5 的结论走，B1 不单独定。

## 顺序与依赖

C1（`refresh` 字段、`onRefresh`、`host.invalidate`、`invalidates`）→ X1（新链、嵌入客户端加载器、设置视图进帧）→ B1 改 Coding（与 Git）→ C2+X2 删旧字段与旧链。Coding 迁库（#2622）先合，同一写手先后做，不并行。

## 要统筹定

a. `clientUses` 的去向用现成的 `ui.embedded_plugins`（加按 UUID 取客户端），还是照设计稿新开 `ui.assets` 的嵌入入口？建议前者，少一个字段、不留两条路。
b. Git 的 `watchRevision`（`client.ts:41`）和服务端 `invalidate`（`plugin.ts:38`）归不归 B1？它嵌在 Coding 页里，和 Coding 一起改最顺。
c. 设置视图进 `srcdoc` 帧需要 X 支持 `slot: "settings"` 的视图挂载，请确认算在 X1 里。
d. `mcp.ts:287` 的 3 秒读改成声明 `interval_ms`（建议），还是保留插件自管定时器。
