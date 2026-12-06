# 第 113 批 X1 宿主刷新协议 · 写手 Codex

## §8 五问

**§8-2　个人空间能收到项目的失效帧吗？** 不能。外壳逐一核对已授权的分区、插件和主题。个人空间与普通项目各用自己的分区 ID，两个方向都要求分区相等。attention 继续按原权限读取。

**§8-3　Home 和项目实例的 partition_id 怎么写？** Home 常驻实例用 `null`。项目实例用实际 `project_id`，个人空间也用自己的分区 ID。判断依据是宿主颁发给实例的页面授权，Home 页显示在哪个项目中不改变实例身份。

**§8-4　嵌入方收哪些失效？** 可以收同分区中已获授权的被嵌入插件的 `self` 或 `view:<id>`。宿主复核具体被嵌入实例的激活状态。被嵌入插件的聚合数据和写权限各走原授权。

**§8-9　环留多少帧、占多少内存？** 每个 Home 最多留最近 256 帧。按常见元数据帧及 JS 对象约 0.5–1 KiB 估算，典型占用约 128–256 KiB。含大量 subjects 的帧可能更大，环条数只决定可续传的历史深度。

**§8-11　原 attention 使用方怎么接？** 真实工作台标签页和侧栏文档共用 `/api/events`。同一已认证账号域用 Web Lock 选主、BroadcastChannel 转交帧。组件板的 `assistant-board-frame` 用同一路径请求自己的样例 transport，`browser/board/assistant-frame` 返回带 id 的样例帧。样例不占真实工作台的连接。

需求以已接受的《C 线 · S01..S22 统一 Manifest 能力协议设计稿》§2、§4、§5 X1 行、12-05 裁定和本次写手工单为准。验收覆盖传输与续传、按授权投递、来源与合并、切片缓存和迟到补推；旧 view-revision 链留到 X2。



## 实现与边界

唯一 SSE 入口是 `/api/events`。页面提交失效时，UUID、分区和发起页面均由宿主已颁发的页面授权决定。普通查询不触发默认命令刷新。已撤权的激活不能发布排队帧、重放已撤销的数据或写入迟到切片。调度命令在原回执复核之后发布。旧 view-revision、旧帧轮询及旧调用者保留到 X2。

首页保留 3 秒首屏等待和 4 个并发位，主线保留每来源 5 秒等待。迟到帧只带提供方、分区、主题及可选 revision，外壳按当前读者权限取回对应切片。外壳内部的回声标识与机密页面凭据分别生成；同一插件的其他页面能收到变化。搜索无猜测 TTL，未参与刷新或未提供集合版本的来源在下次搜索时重列。双实例卡片按实际分区替换数据与文字授权。

## 由拒变放

只有一项。运行中的插件未声明任何 `ui.views` 时，`services.ui.invalidate()` 安静返回，不记失效、不推动旧 revision。依据是用户 12-05 对 §7.3 的“安静不做，开发时提醒”裁定。停用后的拒绝属于 C-09，仍由原路径执行。C1 基线中被删的原因文字只出现在 `packages/ui-host/src/plugin-client.ts`，没有该原因独占的中英日翻译键。共用的 `ui_host.plugin_denied` 仍服务于停用和其他 UI 权限拒绝。K 负责构建期提醒。

## 逐文件改动

- `apps/local-host/README.md`　补充宿主总线、分区、续传环和撤权的开发要求，更新搜索刷新说明。
- `apps/local-host/src/aggregate-slices.ts`　按激活、分区、会话、投影与输入隔离。revision 允许重用；无 revision 的迟到结果交接一次。
- `apps/local-host/src/attention-changes.ts`　保留原 attention 合并与项目通知，注释指向复用总线。
- `apps/local-host/src/attention-http.ts`　提供有 id 的多种 SSE 帧、Last-Event-ID 和会话中止；单来源主线补读复用 attention 的授权。
- `apps/local-host/src/home-plugin-executor.ts`　Home 激活以 null 分区登记；服务端失效从真实上下文发出。
- `apps/local-host/src/home-plugin-http.ts`　Home 插件路由传递发起页身份，页面失效交给统一授权入口。
- `apps/local-host/src/index.ts`　导出宿主 SSE 处理函数，供现有传输 owner 测试直接走同一实现。
- `apps/local-host/src/mainline-actions.ts`　把主线提供方的窗口、调用权限、会话与激活生命周期绑定给切片读取。
- `apps/local-host/src/mainline-http.ts`　保留主线初读的时间窗，用原窗口和实际分区读取一个来源。
- `apps/local-host/src/permission-host.ts`　订阅统一权限服务的真实撤权事件，立即中止对应激活的刷新，沿用原插件调用中止。
- `apps/local-host/src/plugin-actions-client.ts`　在原路由委托与页面动作调用期间记录页面标识，离开后失效。
- `apps/local-host/src/plugin-executor.ts`　在真实的插件事件投递上接入声明的刷新触发器。
- `apps/local-host/src/plugin-host-services.ts`　将当前项目激活与视图服务接入总线，保留旧 revision 通知。
- `apps/local-host/src/plugin-page-actions.ts`　带入可信页面身份和原权限，刷新动作继续经 ActionService。
- `apps/local-host/src/plugin-page-authority.ts`　为页面颁发非凭据的回声标识，捕获实例、分区与合法嵌入关系；阻断插件访问总线及他人失效入口。
- `apps/local-host/src/plugin-page-http.ts`　以授权请求解析 invalidate 与页面投递复核，校验插件、安装作用域与激活代次。
- `apps/local-host/src/plugin-refresh.ts`　将成功命令、返回有变化的刷新动作、已订阅的事件投递映射到对应提供方和主题。
- `apps/local-host/src/plugin-scheduler-owner.ts`　成功回执经过调度器复核才发布失效；旧 view_changed 语义仅用于旧链。
- `apps/local-host/src/project-host.ts`　在 Home 接上 attention、搜索及成功动作的出口，在宿主关闭时退订。
- `apps/local-host/src/project-plugin-http.ts`　项目路由把原页面授权里的回声标识传给命令。
- `apps/local-host/src/refresh-action.ts`　按激活与主题合并并发刷新，连接撤权和请求的 AbortSignal。
- `apps/local-host/src/search-actions.ts`　将搜索失效的 revision 交给索引主人。
- `apps/local-host/src/shell-events.ts`　实现每 Home 的 256 帧续传环、reset、高水位游标、合并、撤权复核与迟到切片通知。
- `apps/local-host/src/surface-actions.ts`　把首页投影的提供方、读者权限、请求参数及取消信号传入缓存；迟到结果通知对应切片。
- `apps/local-host/src/surface-home-directory.ts`　首页目录携带真实项目分区 ID。
- `apps/local-host/src/surface-home-display.ts`　为可见目录中的提供方输出实际切片分区和唯一 overview 来源。
- `apps/local-host/src/surface-home-http.ts`　以相同的首页权限处理单切片读取和 reset 后核对；其余组合路径沿用原时限。
- `apps/local-host/src/surface-home-text.ts`　为首页已有文字授权标出实际安装分区；局部换片只释放该分区的旧授权。
- `apps/local-host/src/web-catalog-index-routes.ts`　Home 的 attention 路由只读当前数据，流由 Home 公共入口供给。
- `apps/local-host/src/web-http.ts`　复用现有本机敏感读取的同源、回环和凭据检查来保护 SSE。
- `apps/local-host/src/web-project-platform-routes.ts`　项目的 attention 路由只读当前数据，页签通过 Home 公共入口连流。
- `apps/local-host/src/web-request.ts`　在既有 Home 请求守卫之后、项目选择之前处理唯一 /api/events。
- `apps/workbench/src/assistant-board-frame.ts`　为组件板的助理样例指定隔离的样例事件端点。
- `apps/workbench/src/browser/board/assistant-frame.ts`　在组件板假 transport 上按 /api/events 协议提供带 id 的 attention 帧。
- `apps/workbench/src/browser/home-slice.ts`　合并首页当前实例的行和文字授权，同 UUID 的另一个分区保留其导航、摘要与授权。
- `apps/workbench/src/browser/plugin-frame/child.ts`　兑现 SDK 页面端的 onRefresh、invalidate、可见性和撤权处理。
- `apps/workbench/src/browser/plugin-frame/parent.ts`　把已有 MessagePort、授权和可见性接到刷新路由。
- `apps/workbench/src/browser/plugin-frame/types.ts`　补充父子消息和可信外壳保存的授权元数据。
- `apps/workbench/src/browser/plugin-frame/view.ts`　按插件、视图、分区和嵌入关系核对后派发不冒泡 DOM 事件；消费者经原 MessagePort 通知子页。
- `apps/workbench/src/browser/project-home.ts`　首页在根元素接收不冒泡的刷新事件；按 UUID 与分区补读，reset 仅标记该分区有版本的切片。
- `apps/workbench/src/browser/shell-event-stream.ts`　同一账号域的外壳共享 Web Lock、BroadcastChannel、游标和 SSE；页面隐藏或关闭时释放连接。
- `apps/workbench/src/scripts/client/attention.ts`　复用选主连接，按分区过滤 attention 和主线通知，按来源局部更新主线。
- `docs/system/CONTRACT-CHANGES.md`　同步现行 SSE 路径与 attention 的读取条件。
- `docs/system/SECURITY-INVARIANTS.md`　登记 C-01、C-09、C-10、C-11、D-13 在刷新链的守卫与拒绝测试。
- `horizontal/mainline/README.md`　记录每来源等待预算、原窗口补读与提供方版本。
- `horizontal/mainline/src/index.ts`　每来源等五秒，允许授权仍有效的迟到结果补推；增量读取过滤提供方和真实分区。
- `horizontal/observation/src/coverage-plan.ts`　将声明式刷新动作归入已有动作出口；传输帧不新写业务记录。
- `horizontal/search/README.md`　记录搜索按提供方版本及明确失效重列。
- `horizontal/search/src/index.ts`　删除 freshMs 猜测 TTL；按分区、来源、参与声明与版本决定重列，保留索引权限和失败重试。
- `horizontal/surfaces/README.md`　记录首页部分返回和迟到切片交接。
- `horizontal/surfaces/src/home.ts`　保留提供方自报的首页卡片 revision。
- `horizontal/surfaces/src/values.ts`　三秒预算限定首页首次等待，原四个并发位继续处理已排队的工作；讨论区沿用原取消行为。
- `packages/contracts/src/platform/dom-events.ts`　按序登记 molis-work:view-refresh 的 owner、detail 和元素派发目标。
- `packages/contracts/src/platform/presentation.ts`　首页 overview 返回值允许自报 revision。
- `packages/contracts/src/platform/search-sources.ts`　允许来源省略集合版本；标准分页助手继续返回真实集合版本。
- `packages/contracts/src/platform/shell-events.ts`　统一精准目标合并与主题判断，公开可信页面刷新元数据。C1 的 refresh.ts 保持原合同。
- `packages/contracts/src/platform/work-events.ts`　主线事件来源可返回不透明 revision。
- `packages/contracts/src/services/mainline.ts`　增加单来源读取和切片元数据，整表与局部更新共用事件归位和排序。
- `packages/contracts/src/services/surface-composition.ts`　首页插件卡片可携带提供方版本。
- `packages/design-system/src/surface-home-display.ts`　首页显示合同暴露每个切片的安装分区。
- `packages/kernel/src/action-settlement.ts`　结算时提供实际解析出的插件 UUID 和提供方分区。
- `packages/plugin-runtime/src/action-provider.ts`　让动作目录消费 Manifest 的标准 search.sources 声明。
- `packages/plugin-sdk/README.md`　补充页面刷新开发要求、合并和撤权。
- `packages/plugin-sdk/src/browser.ts`　导出浏览器端刷新处理器。
- `packages/plugin-sdk/src/ui/refresh.ts`　实现每个 handler 的单次执行、一个合并待办、可见性和 AbortSignal。
- `packages/ui-host/README.md`　同步无视图静默返回和停用后拒绝的服务合同。
- `packages/ui-host/src/plugin-client.ts`　先核对停用，再检查是否有已声明视图，按 target 转发。
- `skills/molis-plugin-dev/elements.md`　更新无视图、页面回声与授权的英文插件协议。
- `skills/molis-plugin-dev/host.md`　补充宿主投递、分区、回声、命令默认值和撤权的英文说明。
- `skills/molis-plugin-dev/ui.md`　以 onRefresh 取代平台轮询辅助的写法，保留插件自主管理定时器。
- `tests/appearance-side-windows.e2e.test.ts`　更新多窗口端点，增加单 Chrome 双窗口选主和接任游标断言。
- `tests/artifacts-platform-provider.test.ts`　移除退役的 freshMs 测试参数。
- `tests/attention-context.e2e.test.ts`　原断线和项目消失场景改用 /api/events。
- `tests/attention-route.test.ts`　保留 attention 语义，覆盖带 id 的 HTTP 续传、单次 reset 和后续实时帧。
- `tests/fixtures/reference-owners.ts`　共用检索 fixture 移除退役 TTL 参数。
- `tests/home-pages-service.test.ts`　生成首页的原拒绝断言改到复用端点。
- `tests/idle-request-budget.e2e.test.ts`　空闲请求预算跟踪新的总线路径。
- `tests/mainline-line-read.test.ts`　覆盖五秒后首屏先返回、迟到通知及相同时间窗的取回。
- `tests/plugin-frame-browser-diagnostics.test.ts`　覆盖 D-13 双向分区隔离、嵌入、回声、reset 及 SDK handler 合并中止。
- `tests/plugin-ui-invalidate.test.ts`　将无视图改断言静默，覆盖默认 self、显式空数组、服务失效合并、refresh 的 changed 和同 revision 去重。
- `tests/security-invariants-plugin-pages.test.ts`　断言 403、伪造作用域被拒、真实撤权中止、迟到输出和排队调用不生效。
- `tests/security-invariants-surface-home-text.test.ts`　测试单分区 HTTP 读取与另一分区的文字、入口及展示版本保留。
- `tests/sessions-search-assistant.test.ts`　更新会话检索测试使用的 SearchService 选项。
- `tests/surface-composition.test.ts`　覆盖三秒首次返回、单次取回、版本隔离及撤权后无补推。
- `tests/system-search-artifact-open.test.ts`　更新成果检索测试使用的 SearchService 选项。
- `tests/system-search.test.ts`　保留索引语义，在原用例上验证经过时间、同版本、其他分区与明确失效。
- `tooling/gates/api/contracts/platform/actions.txt`　api:update 生成的公共类型快照。
- `tooling/gates/api/contracts/platform/dom-events.txt`　api:update 生成的公共类型快照。
- `tooling/gates/api/contracts/platform/plugin.txt`　api:update 生成的公共类型快照。
- `tooling/gates/api/contracts/platform/presentation.txt`　api:update 生成的公共类型快照。
- `tooling/gates/api/contracts/platform/shell-events.txt`　api:update 生成的公共类型快照。
- `tooling/gates/api/contracts/services/mainline.txt`　api:update 生成的公共类型快照。
- `tooling/gates/api/contracts/services/surface-composition.txt`　api:update 生成的公共类型快照。
- `tooling/gates/api/plugin-sdk/browser.txt`　api:update 生成的公共类型快照。
- `tooling/gates/first-screen.json`　首屏参考工具使用真实的新 SSE 路径。
 
## 统筹运行的定向用例

所有测试均沿用既有 owner 文件。本工作树按工单未运行测试、未绑定回环、未提交。先在本机共用槽完成构建，再由 `node scripts/run-tests.mjs <文件>` 串行运行。多窗口用例复用一个隔离测试 Chrome。

- `tests/appearance-side-windows.e2e.test.ts`
- `tests/artifacts-platform-provider.test.ts`
- `tests/attention-context.e2e.test.ts`
- `tests/attention-route.test.ts`
- `tests/home-pages-service.test.ts`
- `tests/idle-request-budget.e2e.test.ts`
- `tests/mainline-line-read.test.ts`
- `tests/plugin-frame-browser-diagnostics.test.ts`
- `tests/plugin-ui-invalidate.test.ts`
- `tests/security-invariants-plugin-pages.test.ts`
- `tests/security-invariants-surface-home-text.test.ts`
- `tests/sessions-search-assistant.test.ts`
- `tests/surface-composition.test.ts`
- `tests/system-search-artifact-open.test.ts`
- `tests/system-search.test.ts`
- `tests/dom-events-contract.test.ts`
- `tests/security-invariants-web-sessions.test.ts`
- `tests/security-invariants-plugin-scheduler.test.ts`
- `tests/plugin-stopped-services.test.ts`
- `tests/security-invariants-surface-composition.test.ts`
- `tests/plugin-pages-isolation.e2e.test.ts`


## 验证与需统筹

- 工作树 `x/113-x1-refresh-host`，起点 `9585997f85`。修改保留在当前工作树。
- `pnpm -s api:update` 已生成 8 份有变动的快照，快照检查确认 129 个文件的 5,970 条声明与源码一致。`node scripts/gates/dom-events.mjs` 与 `git diff --check` 均通过。
- `pnpm -s boundary:check` 通过，报告的 errors 为空。
- 完整构建已通过，71 个工作区包、根项目 TypeScript、PTY 客户端与宿主资源清单均已生成。为适应沙箱，原生编译使用临时 Swift 模块缓存与本地 ad-hoc 签名，验毕已清理本次临时缓存。
- `pnpm -s typecheck:tests:check` 通过。799 个文件的 3,506 条历史类型诊断与仓库逐文件基线一致，新增测试没有增加诊断。
- **需统筹实跑**。待执行范围为上列 21 个定向测试文件。首页与主线的迟到补推、浏览器选主接任、C-09 撤权和 D-13 双向隔离等运行时行为在此工作树均未执行。
- 没有发现需要改动 S- 编号测试断言语义的冲突。讨论区 SCS-09 继续在超时取消，首页使用自己的迟到取回路径。

## X1c 403 修复

`56-1 BL-attention-404-by-code` 的 403 发生在宿主确认项目存在之后。`apps/local-host/src/web-server.ts:208` 把 Home 控制令牌绑定到请求，第 244 行传给页面处理器的是页面令牌。原跳转拿页面令牌作鉴权比较，导致正确的 Home 控制头和有效的浏览器页面会话都被拒绝。

- `apps/local-host/src/web-sessions.ts:181` 新增 `boundWebRequestAuthenticated`。它只在模块内读取请求绑定的 `expected`，交给既有的 `webRequestAuthenticated` 校验，只返回布尔值。未绑定的请求返回 `false`。
- `apps/local-host/src/web-http.ts:248` 的 `authorizePrivateRead` 接收鉴权结果，统一检查 Fetch Metadata、Origin 和 Referer。顶层入口在第 281 行传入显式凭据的校验结果，项目跳转在第 361 行传入绑定凭据的校验结果。控制令牌留在宿主鉴权层。
- `apps/local-host/src/web-request.ts:76` 将页面处理器的参数明确命名为 `pageToken`。第 108 行先处理目录 404，第 115 行只把请求和响应交给跳转。
- `tests/attention-route.test.ts:299` 在原用例中用正确 Origin 和错误控制令牌请求同一个项目事件流，第 300 行断言 403。

Node 24.15.0 下，`pnpm --filter @molis-ai/molis-work-app-local-host exec tsc -p tsconfig.json --noEmit` 和 `git diff --check` 均通过。用临时 Home 的真实项目目录和内存 HTTP 请求调用生产路由，确认同源 Home 控制头、有效浏览器会话配同源 Referer 均返回 `307 /api/events`。错误或缺失凭据、仅带会话 Cookie、跨站、来源缺失或不匹配均返回 403。已删除及未知项目的事件流均返回 `404 catalog.project_not_found`。原 HTTP 用例的夹具需要监听回环端口，沙箱内未运行。
