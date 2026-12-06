# 第 113 批 X1b 刷新协议宿主侧收尾

负责人为 X1b 写手。工作树为 `113-x1-1205`，分支为 `x/113-x1-refresh-host`，HEAD 为 `53862796c1`，第一轮为 `a8a45d5573`。以 12 月 5 日的设计稿、工单和统筹的 `x1-verify-1205/` 失败日志为依据。

**合并条件还差评审第 4 条的一处源码授权和统筹运行回归。** 项目与 Home 两个宿主已保留无视图时的页面 revision 行为，也已补了覆盖聚合通知的回归。唯一仍拦住该通知的代码在可写清单以外的 `packages/ui-host/src/plugin-client.ts:59`。本轮没有提交或执行测试，下面逐项区分代码修复与运行验证。

## 第一轮红灯

| 项目 | 判定与依据 | 本轮处理 |
| --- | --- | --- |
| WLN-37 的 `slices` | 产品回归。日志失败在 `tests/mainline-line-read.test.ts:79`，该项目已关闭来源。第 101 行还覆盖调用者无来源权限。可读来源的终态有 `slices`，停用来源不应出现在返回的刷新地址里。 | 构造地址时复用动作目录给当前读者的可用性，空集合省略字段。原两处断言保留。在 `horizontal/mainline/src/index.ts:329`。 |
| X1-06 的多余帧 | 产品回归。首次 `changed:false` 后收到的是无 revision 的 `self`，插件查询返回的主题是 `home`。夹具在启动钩子内主动调用了 `ui.invalidate()`，当时页面通道已经登记。 | 两个宿主均在实例进入 running 后才转发服务调用。声明的刷新动作继续检查 `changed === true`，并按主题去重 revision。在 `apps/local-host/src/plugin-host-services.ts:99`、`apps/local-host/src/home-plugin-executor.ts:97`、`apps/local-host/src/plugin-refresh.ts:21`。 |
| DOM 事件主人、fixture 的 3≠2 | 产品回归及其连带失败。首页收到自己的切片后发布了属于 `tab-workspace` 的宣告。注入故障的 fixture 也数到了这处真实违规。 | 首页在匹配帧上直接更新待重读切片，继续监听工作区发布的手动刷新。未更改 fixture、计数或已知缺口表。在 `apps/workbench/src/browser/project-home.ts:279`、`apps/workbench/src/browser/project-home.ts:297`。 |
| WAS-05 的第一个 `allowed` 为 false | 测试夹具缺陷。第一轮日志落在原第 218 行。统一端点要求页面证明与同源 Origin 或 Referer，旧夹具只有 Cookie。会话保活已经按获准的 SSE 请求及其响应的 close 事件工作。 | 外壳显式使用证明读取 SSE。合法夹具传入签发时的证明和同源 Referer。原有跨有效期、关闭、拒绝与撤销断言均保留。在 `tests/security-invariants-web-sessions.test.ts:211`、`apps/workbench/src/browser/shell-event-stream.ts:55`、`apps/local-host/src/web-sessions.ts:237`。 |
| 56-1，删除和未知项目的流地址 | 产品回归。项目解析前的私有读取守卫先返回了 403。 | 项目级 GET 先解析目录。目录确认不存在时返回 404 和 `catalog.project_not_found`。存在时先验同源与凭据，再以 307 导向唯一 `/api/events`。有、无凭据和删除后的路径均有断言。在 `apps/local-host/src/web-http.ts:277`、`apps/local-host/src/web-request.ts:108`、`tests/attention-route.test.ts:292`。 |
| 56-1，短暂 404 后页面没有收到 attention | 产品回归。日志表明已重新请求流，但未观察到页面事件。保留窗口的游标已经追平时，服务可以成功恢复连接且没有首帧，原消费者只靠帧触发恢复读取。 | 失联后的 open 会触发当前 attention 地址重读。普通 404 继续原退避。只有明确的目录错误码才让对应项目停读并让出 leader；其他项目的页签不会被这一通知停掉。未改浏览器用例、重试时间或超时。改动在 `apps/workbench/src/browser/shell-event-stream.ts:28` 和 `apps/workbench/src/scripts/client/attention.ts:217`，原浏览器现场仍须统筹复跑。 |
| 体检，contracts 的行为函数 | 工程边界回归。`placeWorkLineEvents` 在合同中修改整组事件。 | 整线组装在 `horizontal/mainline/src/index.ts:323`，浏览器局部合并在 `apps/workbench/src/scripts/client/attention.ts:158`。合同仅提供建立任务索引和返回一个新事件的两个小纯函数，保留跨来源任务的关联，移除了旧的整组修改函数。在 `packages/contracts/src/services/mainline.ts:453`、`packages/contracts/src/services/mainline.ts:465`。 |
| 体检，测试混读源码和产物、深入包内部 | 两条均为测试依赖缺陷，来自首页测试同一个源码导入。 | 首页切片合并从工作台公开入口导出，测试与夹具统一使用构建产物。安全断言原样保留。在 `apps/workbench/src/index.ts:130`与 `tests/security-invariants-surface-home-text.test.ts:8`。 |

## 评审逐条落点

1. **确切视图 ID，已实现。** Host 根据实际挂载的槽、贡献和已选视图，在授权中只签发该视图的 ID、策略和可选动作。主舞台选择和渲染共用 Manifest 的规则。侧栏携带已选 ID；请求 ID 与已解析的挂载不符时拒绝。浏览器按授权匹配 `view:<id>`。实现位于 `packages/contracts/src/platform/plugin-manifest.ts:26`、`apps/local-host/src/plugin-page-http.ts:50`、`apps/local-host/src/plugin-page-authority.ts:228`、`apps/workbench/src/side-view-document.ts:79`、`apps/workbench/src/browser/plugin-frame/view.ts:177`。同贡献三视图的例子在 `tests/security-invariants-plugin-pages.test.ts:941`。
2. **按工单留给 K1 合入后统筹。** 本轮未合并两份主题谓词。
3. **请求体与帧的物理上限，已实现。** 页面入口和进程内服务共用 256,000 字节的元数据上限。HTTP 读取器按收到的原始字节计数；进程内服务先缩小 subjects，再限制保留的元数据。在进历史环之前，按 UTF-8 的序列化字节数为 subjects 设 16 KiB 上限。单次和同批合并后都检查。超过帧上限的合法通知保留主题、作用域及适用的 revision，省略整份 subjects。覆盖了中文多字节、两份各自合规但合并后超限，以及超过 HTTP 和进程内元数据上限的请求。在 `apps/local-host/src/plugin-page-http.ts:82`、`apps/local-host/src/shell-events.ts:19`、`apps/local-host/src/shell-events.ts:112`、`tests/security-invariants-plugin-pages.test.ts:931`、`tests/plugin-ui-invalidate.test.ts:191`。
4. **无视图插件的聚合通知，需统筹。** 无视图时，项目与 Home 宿主均已隔开页面 revision 的旧出口。在 `apps/local-host/src/plugin-host-services.ts:107`、`apps/local-host/src/home-plugin-executor.ts:102`。新增用例让一个无视图、声明首页切片的插件一次发送视图与五个聚合主题，检查外壳收到的主题、分区以及页面 revision。在 `tests/plugin-ui-invalidate.test.ts:102`。当前唯一的上游入口仍由 `packages/ui-host/src/plugin-client.ts:59` 整体跳过无视图调用；因此该用例预期仍会失败。已请求仅此文件的例外，尚未获准。统筹可在此处保留停用检查和有视图分支，给无视图分支取显式主题，去掉 `self` 与 `view:*` 后，非空才调用同一 `views.invalidate({ ...target, topics })`。省略目标、空主题和仅视图主题均保持安静。
5. **本次命令的 origin，已实现。** 页面独有的 routed client 只在直接 invoke 时登记本次执行的授权检查函数，在 finally 清除；读取时核对插件 UUID。其他调用在同一异步栈上也使用自己的执行标识。去除了 AsyncLocalStorage 回退。实现位于 `apps/local-host/src/plugin-actions-client.ts:20`、`apps/local-host/src/plugin-page-actions.ts:73`、`apps/local-host/src/plugin-refresh.ts:20`。分别断言两个插件实际发出的 origin，在 `tests/plugin-ui-invalidate.test.ts:203`。
6. **按读者过滤实时和重放帧，已实现。** 复用现行 `overviewReadable` 对活目录及调用者读取资格的判断，使用与其他本地网页入口相同的受信人类调用上下文。流在实际写出帧前复核会话及分区可读性。回归覆盖未授权的历史帧、连接存续期间撤回旧分区并允许新分区，及随后下发的帧。在 `apps/local-host/src/project-host.ts:673`、`apps/local-host/src/web-request.ts:90`、`apps/local-host/src/attention-http.ts:88`、`tests/attention-route.test.ts:312`。安全文档在 `docs/system/SECURITY-INVARIANTS.md:28`。
7. **嵌入对象的 kind 与 id，已写入手册。** 在同一分区的已绑定嵌入关系内，包含页可在 `target.subjects` 收到对象引用，读取正文仍经过页面原有权限。在 `skills/molis-plugin-dev/elements.md:92`、`skills/molis-plugin-dev/host.md:13`、`skills/molis-plugin-dev/ui.md:197`。
8. **同步提交的失效，已实现。** 复用同步适配器已有的成功提交回调，按接收方的插件 UUID 与分区寻找当前运行实例，只入队一次 `self`。同一轮按该实例合并。只读轮询、失败操作和没有消除等待项的重试不触发通知。实际覆及 receive、resolve、恢复和解决等待的重试；无活实例时不唤醒插件。在 `apps/local-host/src/runtime-sync-registration.ts:67`、`apps/local-host/src/runtime-sync-scope.ts:28`、`tests/runtime-sync-coordinator.test.ts:74`。
9. **非 iframe 页面接 SDK 生命周期，已实现。** 外壳通过登记的 Manifest UUID 惰性打开该页面授权，向工厂提供 `onRefresh` 与 `invalidate`。两类页面共用现有 SDK 的串行处理、挂起合并、取消和撤权，以及宿主的同一输送实现。页面没有使用这些端口时不会打开刷新授权。实现位于 `apps/workbench/src/scripts/client/editing-graph.ts:145`、`apps/workbench/src/browser/plugin-frame/parent.ts:304`、`apps/workbench/src/browser/plugin-frame/view.ts:188`、`apps/workbench/src/browser/plugin-frame/child.ts:119`。构建出的浏览器宿主的端口、授权、取消、关闭用例在 `tests/plugin-frame-browser-diagnostics.test.ts:1068`。

第 4 条待应用的最小补丁如下，只涉及被排除文件中的转发判断。项目和 Home 的两个 revision 出口及验收用例已在本工作树里。

```diff
-        if (manifest.ui.views?.length) views.invalidate(target);
+        if (manifest.ui.views?.length) {
+          views.invalidate(target);
+        } else if (Array.isArray(target?.topics)) {
+          const topics = target.topics.filter(topic => topic !== "self" && (typeof topic !== "string" || !topic.startsWith("view:")));
+          if (topics.length) views.invalidate({ ...target, topics });
+        }
```

## 由拒变放

本轮没有新增数据访问授权。已删除或未知项目的 GET 现在返回目录确认的 404，原先为 403。这条响应不包含事件；有效项目的跳转和最终流仍受同源及凭据检查。评审第 4 条待落实的是已有服务调用的通知范围。放宽帧内 subjects 的处理只会引起同一授权主题重读，底层读取继续核对权限。

## 验证证据

| 核验 | 实际结果 |
| --- | --- |
| `pnpm -s build` | 通过。用 Node 24.15.0、pnpm 11.9.0 和共用槽完成工作区构建，原生 helper 使用临时 Swift 缓存和 ad-hoc 签名。首次构建发现刷新动作仍引用目标校验函数，已恢复该宿主内部导出。71 个包全部构建成功；最后一次元数据预算修改后，再次执行完整构建命令，重建 2 个受影响包，其余 69 个命中缓存，根 TypeScript 与最终资源构建成功。 |
| `pnpm -s api:update` 及快照对照 | 通过。原有 actions、plugin、shell-events 三份未提交快照均保留。还重生了 mainline 服务快照。最后一次生成改动 0 个文件；独立对照确认 129 个快照、5,976 条声明与源码一致。页面方改读授权中的单一 view；主线消费者改用两个纯投影函数；舞台渲染和页面授权共用 Manifest 选视图规则。 |
| `pnpm -s health:check --base origin/main` | 通过，对照合并基点 `f7198562`。中途发现一处新增的 local-host 到 workbench 导入，已将共同的默认舞台选择函数移至 Manifest 合同，未新增依赖豁免。原体检三条不再报错。 |
| DOM、依赖与源码核对 | `node scripts/gates/dom-events.mjs` 通过；`node scripts/test-imports.mjs --report tests/security-invariants-surface-home-text.test.ts` 对该文件无修改建议，扫描的 2,276 个测试进程配置中源／产物混读为 0。构建出的普通外壳与 iframe 脚本均通过语法解析。 `git diff --check` 通过，所有仓内修改都在授权清单内。 |
| `pnpm -s typecheck:tests:check` | 测试代码的静态类型门禁通过，3505 条历史诊断与基线一致。 |
| 行为验证与安全评审 | 本轮没有执行任何测试文件，没有绑定端口，也没有提交或开 PR。底部是需要统筹实际运行的清单；端到端恢复、隔离测试及 CI 结果以该轮记录为准。 |

## 统筹运行清单

优先按顺序跑下面九个文件。最后一个覆盖 shell 页面客户端真实登记，浏览器用例使用项目的隔离测试浏览器。

```text
tests/mainline-line-read.test.ts
tests/plugin-ui-invalidate.test.ts
tests/dom-events-contract.test.ts
tests/security-invariants-web-sessions.test.ts
tests/attention-route.test.ts
tests/attention-context.e2e.test.ts
tests/security-invariants-plugin-pages.test.ts
tests/plugin-frame-browser-diagnostics.test.ts
tests/goals-workbench-registration.test.ts
```

同步提交、首页安全测试以及第一轮关联回归也应纳入本次验证。运行器为 `node scripts/run-tests.mjs <文件>`，本机按共用槽串行运行。随后由 CI 运行 `full-suite`，安全评审另行完成。

```text
tests/runtime-sync-coordinator.test.ts
tests/security-invariants-runtime-sync.test.ts
tests/security-invariants-surface-home-text.test.ts
tests/security-invariants-plugin-scheduler.test.ts
tests/security-invariants-surface-composition.test.ts
tests/plugin-stopped-services.test.ts
tests/plugin-pages-isolation.e2e.test.ts
tests/home-pages-service.test.ts
tests/appearance-side-windows.e2e.test.ts
tests/idle-request-budget.e2e.test.ts
tests/surface-composition.test.ts
tests/artifacts-platform-provider.test.ts
tests/sessions-search-assistant.test.ts
tests/system-search-artifact-open.test.ts
tests/system-search.test.ts
tests/builtin-plugin-composition.test.ts
```

## 未完成与存疑

评审第 4 条的唯一剩余源码位置和预期失败用例见上。第 2 条依用户要求延期。WAS-05 的有效期、浏览器短暂 404 与跨页 leader 接替、所有新增行为用例和 CI 全量本轮均未运行，安全评审尚未进行。统筹已有测试结果只作第一轮证据。

核对时，工作树的本地 `origin/main` 引用为 `2369816e19`，与本分支的合并基点为 `f719856204`，主线有两个本分支未包含的提交。同步和开 PR 留给有 Git 写权限的统筹。
