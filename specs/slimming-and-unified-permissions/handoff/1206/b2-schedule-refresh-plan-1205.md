# B2 · Schedule 接统一刷新：要改的文件（只读盘点，12-05，未写代码）

依据：`c-manifest-protocol-design-1205.md` §5 schedule 行（`watchRevision`、`ui.invalidate`、`view_changed`），加统筹处理里用户 12-05 的四条答复。
盘点基于 #2625 工作树（merge-base c452e046），另查了 origin/main。

## 先决条件（开工前要满足）

- #2625 已合（统筹定：#2625 合后由 B2 一人先后做）。
- **X1 已合。** origin/main 上合同已有 `onRefresh?`（`packages/contracts/src/platform/ui.ts:596`）和 `PluginUiClient.invalidate(target?)`（`plugin-host-services.ts:32`）。但 `packages/ui-host`、`plugin-sdk` 里还没有 `onRefresh` 的实现，`/api/events` 也还没有。没有 X1，Schedule 换过去页面就不会自动更新了。
- P 的 `task-grants.ts`，以及 B2 迁库：设计稿 §5 写的是同一写手先后做，刷新改造排在迁库之后。

## 要改的文件

**Schedule 插件**
1. `plugins/native/schedule/src/browser/client.ts:26-48`
   - 删掉 `host.scope.watchRevision(read /view-revision, …)` 这段 2 秒核对，连同 `observedRevision` 与 `data-view-revision` 的比对。
   - 改成 `host.onRefresh(event => …)`。
   - 保留原有的「忙时不重画」判断：表单、恢复或操作对话框开着、正在写时不画。
   - 新合同下忙时怎么办有两种写法，待定：
     - 记一个待办，等空了再画；
     - 直接返回，依赖 §2.3-4 的合并规则。这条规则只在 handler 运行期间合并，handler 返回就丢，所以 Schedule 要自己记待办。
   - `event.signal` 传给 `refreshStage`。
2. `plugins/native/schedule/src/browser/types.ts:12`：`scope: Pick<UiClientScope, "watchRevision" | …>` 改成新的 host 形状，加 `onRefresh`，去掉 `watchRevision`。
3. `plugins/native/schedule/src/browser/stage.ts:124-125`：`dataset.viewRevision` 的回写只服务于旧的 revision 核对，随之删掉。
4. `plugins/native/schedule/src/plugin.ts`
   - `:27`：`reconcileSchedule(…, () => services.ui.invalidate())` 保留，按需带 target（见第 6 条）。
   - `:31-38`：唤醒动作在 `finally` 里 `tellOpenPages`（失败时也写了失败的那一轮，所以总要通知）。
     - 新链下，普通命令由宿主按 `invalidates` 发帧；按用户 7.1，没写 `invalidates` 默认 `["self"]`，所以普通命令不用改。
     - 唤醒是调度器发起的，按 §2.3-2 要等调度器核对回执后才发，而且失败的也要通知，这超出了 `invalidates`（只管成功）。所以保留插件自己调 `services.ui.invalidate`。
     - 要和 X 确认：唤醒成功时宿主默认的 `["self"]` 帧和插件自己的帧会不会各发一次（重复也无害）；或者唤醒动作写 `invalidates: []`，由插件自己发。
   - `:45` 注释「由 Host 在命令成功后让页面重读」改成新口径。
5. `plugins/native/schedule/src/runtime-wakeups.ts:28-37`：`tellOpenPages` 保留（C-09 的中止与撤权检查已有）。注释里的 PG-061 和 view-revision 改成新口径；按需改为 `ui.invalidate({ topics: [...] })`。
6. `plugins/native/schedule/src/manifest.ts`
   - `:97` 的 `views[directory]`：要不要加 `refresh`（例如 `revalidate_on_visible`）待定。现在切回可见会立刻核对一次，等价于 `revalidate_on_visible: true`；不加的话，隐藏期间漏掉的帧也会在切回可见时送一次（§2.3-4），所以可以不加。
   - 动作的 `invalidates`：24 个 `operation` 里的命令按 7.1 默认 `["self"]` 就够。只有会影响全局搜索的命令（任务的新建、改动、归档，以及唤醒写入新一轮）需要加 `"search"`。Schedule 有搜索来源 `schedule.search.entries@1`（`search.ts`），而 7.2 删了「每个成功命令都让搜索重列」，不加的话搜索结果会旧。
   - 「哪些命令要加 `search`」是设计稿 §8-7 的逐个清点，开工时做。
   - Schedule 没有 `overview_projection`、`mainline`、`badges` 声明（它写总览走的是 `services.overview` 客户端），所以 topics 只涉及 `self` 和 `search`。
7. `plugins/native/schedule/README.md:100`，以及描述「页面怎么知道变了」的段落：改成 `onRefresh` 与 `invalidate`。

**平台：`view_changed`**
- 设计稿把 `scheduler.ts:75`、`plugin-scheduler-owner.ts:78,81` 的 `view_changed:false` 列为要删。
- Schedule 自己的 src 里没有 `view_changed`（`git grep` 为空）；在用的只有 feed（`runtime-wake.ts:36`、`source-actions.ts:150`）。
- 所以合同和宿主那几行归 C2+X2 删，Schedule 这边不用改。

## 测试

- `tests/fixtures/schedule-host.ts:19-20`：夹具的 `scope.watchRevision` 桩改成 `onRefresh` 桩。
- `tests/schedule-isolated-page.e2e.test.ts`
  - `:220-221`：拦 `/view-revision` 请求。
  - `:275-314`：失败的命令不推进 revision；SSR 的 `data-view-revision` 与核对结果一致时零重读；至少核对 2 次。
  - 这几段都锁在旧轮询上，要改成断言新语义：
    - 失败的命令不发帧；
    - 对话框开着时收到帧不重画，关掉后补画；
    - 没有帧就零重读。
- `tests/schedule-client-bundle.test.ts`：如果它检查 bundle 里的 `watchRevision`，要一起改（未细看）。
- 新增：唤醒失败也通知页面；唤醒被撤权或取消时不通知（C-09），在 `schedule-runtime-delivery` 或 `schedule-resident-runtime` 里补。

## 文档与 Skill

- `packages/ui-host/README.md:102` 写的是「`watchRevision` 真实消费者是 Files/Git」，但 Schedule 也在用。这条归 C2 删，B2 不改，只提醒一下。
- Skill（`elements.md`、`ui.md` 的 `onRefresh` 写法）归 C1/C2 改。Schedule 改造不另改 Skill，除非出现 Schedule 特有的「忙时记待办」写法值得写进 Skill 当例子。

## 估量

约 150～250 行（插件约 60～100 行，e2e 改写占大头）。
