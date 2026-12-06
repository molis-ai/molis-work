# 第 113 批 P1「页面授权与本机路径」第二轮

写手任务 `p1pa2`。分支 `p1/113-p1-page-auth-1205`，本轮从 `88e71ee7d0` 继续，合并两轮的比较基线为 `a06098e73f`。行号指当前工作树，已删除文件和旧行为注明基线。

**交付状态为部分完成。** C-03、两个仍有效的 WebSession 之间的页面调用隔离、安全表和切语言测试已改。工作树的 11 个无宿主定向用例通过，安全表登记检查为 0 项。**页面归属还有两处生产接线，暂不能按整项完成合入。** 受信进程的连接在 `web-sessions.ts` 中，非网页预览的调用者在 `home-pages-actions.ts` 中。首轮范围限定三个宿主源码文件，本轮明确追加了两份安全表记录。已请求确认这两个文件的写入范围。文末附有在隔离副本实测通过、可直接应用于本工作树的补丁。

## 两轮合并后的改动

| 位置 | 行为和对应底线 |
| --- | --- |
| `apps/local-host/src/permission-host.ts:57`、`:75`、`:84`、`:112` | **C-03**。删掉首轮加入的项目目录查库、`home` 形参和三个为查库引入的依赖。读、写、删除共用真实路径检查，逐级寻找最近存在的祖先时先检查链接自身。普通待创建文件仍可由真实父目录判断。权限地板不再把项目目录关联当作读许可。 |
| `tests/project-approvals.test.ts:962`、`:975` | **C-03**。从 `a06098e73f` 逐字恢复原测试，保留真实文件、未创建文件、目录链接、原始 `..`、相对路径和 NUL。新增真实文件系统用例，对 `read`、`local_write`、`destructive` 各断言悬空链接本身、其下目标及根目录被换成链接后均返回 C-03。首轮专测“未登记即拒”的用例随规则移除。 |
| `apps/local-host/src/plugin-page-authority.ts:174`、`:180`、`:207`、`:239`、`:262`、`:282`、`:318`、`:340`、`:383` | **C-09、C-11 / S-47**。两轮去掉插件页的独立空闲时钟、文案授权的固定截止时间及专用过期标志。插件页与文案保留原会话、安装和作用域。绑定请求和在途副作用均检查正在发请求的 WebSession。收到原会话撤销信号后关闭页、撤销在途请求、清除文案并解除监听。原会话失效时，终端授权和关闭动作也会重新核对。未取得签发信号的入口见下文。 |
| `apps/local-host/src/home-page-authority.ts:56`、`:103`、`:127`、`:150`、`:159`、`:173`、`:218`、`:237` | **C-09、C-11 / S-home-page-authority**。生成首页与只读预览去除独立空闲截止时间。HTTP 绑定和动作执行复核签发归属。归属结束会移除页面记录、收回已签发主体并取消在途调用。预览登记接受自身的取消信号。按页关闭仍核项目，撤下与删除仍按原路径清理。 |
| `tests/security-invariants-plugin-pages.test.ts:509` | **B12 / S-47 / S-web-sessions / C-09、C-11**。原会话闲置 45 分钟后可继续调用。新增两个会话同时有效时的跨会话绑定与关闭拒绝，及在途副作用复核请求凭据的断言。登出立即中止已绑定请求，另一会话照常使用。保留原会话到期、页面终端与关闭动作写入的断言。 |
| `tests/home-pages-service.test.ts:95`、`:128`、`:150`；`tests/security-invariants-surface-home-text.test.ts:87` | **C-09、C-11 / S-home-page-authority、S-web-sessions、SCS-12**。线上首页与预览均拒绝另一个仍有效的会话，45 分钟空闲后仍可查询，登出或原会话到期后在途动作和新调用均被拒。直接给预览传入取消信号时，也断言取消后的在途调用、再次调用与再次打开均被拒。首页文案的 HTTP 用例在 45 分钟后读取，并保留原有跨项目、伪造、释放与换源拒绝断言。 |
| `apps/local-host/README.md:153`、`docs/system/security-invariants/S-47.md:7` | **C-09 / S-47**。手册说明页面服从原 WebSession。S-47 使用裁定原文并引用 B12 现名。同一行目录选择器授权的正文和引用保留。 |
| `tests/language-switch-reload.e2e.test.ts:106`、`:140` | **FSS-35，产品交互**。首轮将切语言输入锁断言从旧的 `tests/security-invariants-language-switch-lock.e2e.test.ts:14` 移入产品测试。本轮恢复旧用例在读取 `ownerNode.inert` 前的一个 `setTimeout(0)` 事件循环轮次，验证页面所有者自行清除属性后，输入锁会重新生效。 |
| 已删 `docs/system/security-invariants/S-language-switch-lock.md:5`；`docs/system/SECURITY-INVARIANTS.md:19` | 输入锁保护重载前的编辑内容，归 FSS-35。安全索引按目录枚举，仓库没有另一条显式索引需删。移除单行记录后也查不到旧文件名或编号引用。 |

### 安全索引第 69 行的独立依据

`docs/system/SECURITY-INVARIANTS.md:69` 保留首轮的 **C-05 / S-13** 改写。受控 SDK 来源是 `vendor/prologue-sdk/prologue-sdk-0.1.0-rc.4.tgz.provenance.json:12` 所列的提交 `16d157178c31`。验收看三个实际结果：模型的系统消息没有该记忆，用户消息中的 JSON 带不可信数据说明，存储中仍是用户写入的原文。分别对应 `tests/prologue-memory-boundary.test.ts:81`、`:84`、`:87`、`:97`。本轮核对了代码和包来源，真实回环模型用例列入统筹清单。

## 由拒变放

| 场景 | 旧行为 | 当前行为及依据 |
| --- | --- | --- |
| 插件页请求、页面文案 | 独立页面时钟满 30 分钟后拒绝，并附带过期标志。 | 原 WebSession 和安装有效即可继续。适用 B12、C-09。 |
| 插件页终端、已声明的离页收尾动作 | 页面空闲 30 分钟，可用终端和最后一次收尾也被拒。 | 原授权仍有效时终端可用，关页可以执行自己的收尾一次。 |
| 已显示的首页文案 | 引用自签发起满 30 分钟便拒绝读取。 | 原会话、安装与来源有效且引用尚未释放时，允许读取原文案。 |
| 已采用的生成首页和只读预览 | 空闲 30 分钟后拒绝绑定和调用。 | 原会话有效时首页可调用已批准动作，预览可查询。 |
| 正常真实路径在项目登记目录外 | `88e71ee7d0` 对本人读取相邻项目、Home 或个人空间、系统选择器授予的目录、带入对话的附件，都会先用项目登记表否决。目录 ID 未匹配或目录已解除关联也会触发同一否决。 | 移除这项地板否决。后续结果仍取决于本人操作、当前授权、凭据名单与跨空间规则。这些例子是权限入口的语义，目前生产调用尚未传入 `resourcePath`。 |

## 由放变拒

| 生效层 | 本轮与上一轮的变化 |
| --- | --- |
| **C-03，读** | 相对 `a06098e73f`，悬空链接及其下方目标不可作为普通“文件还没创建”放行。首轮已处理读，本轮保留。 |
| **C-03，写** | 相对 `88e71ee7d0`，`local_write` 遇到悬空链接或其下目标即拒。 |
| **C-03，删除及破坏性写** | 相对 `88e71ee7d0`，`destructive` 遇到同样路径即拒。已有的目录链接拒绝也覆盖被替换的根，本轮新增真实根替换断言。 |
| **C-11，插件页** | 即使签发者仍有效，另一有效 WebSession 复用页面请求也被拒。原请求通过后，副作用前复核不再接受另一会话的证明。已识别签发会话的页面也拒绝由其他会话发起收尾。 |
| **C-11，生成首页与预览** | 另一有效 WebSession 试图绑定线上页或预览、或通过项目接口关闭该页时被拒。关闭和文案释放核对当前归属，首个请求尚未携带页面证明的边界见下文。 |
| **C-09，已绑定生命周期** | 原 WebSession 撤销会立即取消已绑定的在途请求。直接传入预览生命周期时，已取消信号不能新开预览，已开预览不能继续调用或提交在途副作用。关页携带收尾写入而页面已经收回时也拒绝，普通重复关闭可结束。 |

## 两类来源与前端关闭路径

1. **受信非浏览器进程确实可以开页。** `apps/local-host/src/web-sessions.ts:115` 将带私有控制头的请求排除在浏览器页面会话签发之外，`:173` 另行核验受信进程凭据。`apps/local-host/src/web-server.ts:185`、`:208`、`:213` 先建立请求上下文并完成通用鉴权。合法的开页 POST 可走 `apps/local-host/src/plugin-page-http.ts:67`、`:147`。现有集成客户端实际发送该头，见 `tests/fixtures/home-runtime.ts:60` 与 `tests/security-invariants-plugin-pages.test.ts:53`。当前工作树未将签发请求的 socket 关闭事件接入页面记录。
2. **本人有不经过网页的预览动作入口。** `packages/contracts/src/services/home.ts:223` 登记 `home.pages.preview@1`。`horizontal/home/src/service.ts:60`、`:253` 接受本人上下文，`:266` 把它完整交给宿主端口。`apps/local-host/src/project-host.ts:295` 装配生产端口，`:460` 提供项目动作客户端。实际丢失取消信号的位置在 `apps/local-host/src/home-pages-actions.ts:56`。工作台的 HTTP 入口另见 `apps/local-host/src/home-pages-http.ts:175`。已在临时 Home 写入草稿，用真实 ActionService 和上述生产端口以本人身份调用该动作，未启动 HTTP 服务。工作树实际能打开预览，取消调用者后仍能查询。
3. **插件页。** `apps/workbench/src/browser/plugin-frame/parent.ts:287` 取到页面号后注册离页清理，`:290` 发带 `keepalive` 的 DELETE。节点被移除、浏览器发生非缓存卸载时都会清理，见 `packages/ui-host/src/client-lifecycle.ts:47`、`:147`。普通切页或进入往返缓存只暂停显示；工作台在 `apps/workbench/src/scripts/client/tab-workspace-panes.ts:383` 对仍挂载的插件 iframe 设置 `hidden`。关工作台标签先更新分组，见 `apps/workbench/src/scripts/client/tab-workspace-places.ts:202`；分组关闭只写标签状态和可撤销记录，见 `apps/workbench/src/scripts/client/plugin-tab-groups.ts:69`。实际销毁视图才会触发清理。浏览器崩溃、离页请求失败，或签发成功但客户端未收到页面号时，前端不能保证发出或送达关闭。
4. **生成首页、预览及文案。** `apps/workbench/src/browser/project-home.ts:164`、`:389`、`:440` 把离页、挂起及销毁交给首页控制器。`apps/workbench/src/browser/project-home-pages.ts:42`、`:205`、`:690` 处理签发后取消挂载及销毁线上和对比预览。文档在 `apps/workbench/src/browser/plugin-frame/home-page-document.ts:513` 发带 `keepalive` 的 DELETE。文案在 `apps/workbench/src/browser/project-home.ts:91` 尝试释放，失败会被忽略。这些都是源码核查，前端未改，也未在此沙箱启动浏览器。

## 交 P 线

> 根包含的长期做法（请求带 `resourceRoot` 或根 ID、由 projects 主人注入窄口 port、pathFloor 只核「在给定根内、全程无链接」、跨项目可见性交 `crossFloor`）**不在本轮做**：生产代码现在没有任何调用方传 `resourcePath`，第一个真实接线在 P 线后续。

现有凭据名单与跨空间检查在 `horizontal/permissions/src/permission-evaluate.ts:87`、`:108`、`:110`。本轮交付到真实路径与链接检查，未实现给定根包含。

## 验证与存疑

- 工作树源码的离线副本用 Node 24.15.0、冻结依赖及源码入口运行。四份 owner 文件中的 11 个无宿主用例通过，0 失败、0 跳过，覆盖两个 C-03 用例、已有 C-09 权限用例、B12、生成首页与预览、ASR-07、两条 RAC-2442、F-hc2-08 和两条 WAS-05。使用真实临时文件、符号链接、WebSessions 和页面授权实现。
- 逐字比对恢复的 C-03 旧测试、切语言事件循环断言及 S-47 的目录选择器段。两轮合计 8 个 TypeScript 源码和测试文件通过 Node 语法检查，`git diff --check` 通过，安全表的 `securityInvariantProblems` 结果为 0 项。没有提交、构建、绑定端口、运行真实 Home、修改门禁或加入隔离名单。
- 源码入口的 `tsc --noEmit` 仍报告 `modules/sync-replication/src/transport.ts:69` 的 TS2769，涉及 `Buffer` 与 `fetch` 请求体。两个额外首页审批用例 `S-home-page-approval SPC-11 ONB-27` 和 `SPC-11 113-4②` 一起运行时，Node 24.15.0 在 Async ID 原生断言处以 SIGABRT 结束。用 `88e71ee7d0` 原源码、原用例和相同隔离环境复现了相同断言。两例均未记通过，也未改其断言。
- **页面归属阻塞。** `web-sessions.ts:265` 只向带页面证明的请求返回会话信号，`:273` 对无 reader 且无会话时返回。浏览器若在仅有 cookie 的首个 HTML 导航中签发页面，工作树能在首次凭证请求时核对原会话并订阅撤销，但在首次使用前不能保证立刻收回，直接关闭或释放文案也可能被拒。已安装插件的 HTML 签发点见 `apps/local-host/src/installed-plugin-http.ts:198`、`apps/local-host/src/installed-plugin-page.ts:37`。受信 socket 断开以及生产端口打开的非网页预览取消也尚未驱动回收。未绑定浏览器信号前，缺少页面证明的受信调用只能复核原会话存活，也无法核对请求是否出自该会话。上述记录仍可能占用打开名额。将附录新增的 B12 受信连接断言用于当前工作树时，它在签发 socket 关闭后未能观察到在途请求取消。该断言在附录接线后通过，原断言保留。已有的页面终端用例覆盖授权的存活；实际终端传输仍须统筹回归。

## 需统筹跑的测试文件

构建后用仓库的 `node scripts/run-tests.mjs <文件>`。浏览器用仓库的独立测试浏览器。

| 文件 | 验收重点 |
| --- | --- |
| `tests/project-approvals.test.ts` | 原 C-03 地板、三个 effect 的悬空链接和根替换，统一权限其余回归 |
| `tests/security-invariants-plugin-pages.test.ts` | B12 双活会话隔离、在途撤销、受信连接、独立页面和收尾写入 |
| `tests/home-pages-service.test.ts` | 生成首页与预览、本人直接预览、归属取消、原审批用例 |
| `tests/security-invariants-web-sessions.test.ts` | 真正的 HTTP、事件流和 WebSocket 会话到期与撤销 |
| `tests/security-invariants-plugin-terminals.test.ts` | 页面关闭及撤权后的真实终端读写 |
| `tests/security-invariants-surface-home-text.test.ts`、`tests/security-invariants-ui-text-page.test.ts` | 文案长期使用、换源、释放和浏览器会话归属 |
| `tests/home-pages-security.e2e.test.ts`、`tests/language-switch-reload.e2e.test.ts` | 真实页面卸载、生成首页隔离和 FSS-35 输入锁恢复 |
| `tests/prologue-memory-boundary.test.ts` | 当前受控 SDK 发往模型的消息和记忆存储原文 |


## 待范围确认的可应用补丁

补丁基于本轮已改的工作树。涉及两份待确认源码，以及两份既有 owner 测试和已在范围内的首页授权实现。从本报告提取补丁后，`git apply --check` 通过。含新增连接关闭和首次关页断言的隔离副本中，同一组 11 个用例全部通过。

- WebSession 直接提供签发时的会话信号和读者身份；只有 cookie 的 HTML 导航也能立即订阅。已通过“另一有效会话不能关闭尚未使用的页面、签发者可以将它关闭”的断言。
- 对受信进程，原 socket 关闭即回收其页面，中止在途调用。同一宿主范围内的已认证受信连接可在签发连接仍存活时发请求。用未监听端口的真实 Node Socket 验证了关闭和拒绝。
- 本人从非网页入口预览时，生产端口转交 `caller.signal`。在相同的真实 ActionService、草稿和临时 SQLite 条件下，工作树与补丁均能打开并查询预览。取消后，工作树仍可查询，补丁返回 `actions.forbidden`。补丁也拒绝无传输归属、无取消信号的非网页预览，避免分配无法回收的名额。这条收紧仅属于补丁。

<details>
<summary>展开统一差异</summary>

```diff
--- a/apps/local-host/src/web-sessions.ts
+++ b/apps/local-host/src/web-sessions.ts
@@ -283,3 +283,48 @@
       throw new ActionError("actions.forbidden", "页面会话已失效，请刷新页面后重试");
   };
 }
+
+const nativePageLifetimes = new WeakMap<IncomingMessage["socket"], AbortSignal>();
+
+/** A page follows its issuing WebSession or the authenticated native socket that opened it. */
+export function capturePageTransport() {
+  const request = currentRequest.getStore();
+  if (!request) return undefined;
+  const context = requestSessions.get(request);
+  const forbidden = () => new ActionError("actions.forbidden", "页面会话已失效，请刷新页面后重试");
+  if (!context) throw forbidden();
+  const { owner, expected, session } = context;
+  if (session) {
+    const assertCurrent = captureWebSessionAuthority();
+    assertCurrent();
+    return { signal: session.abort.signal, assertCurrent,
+      assertCaller() {
+        const reader = currentRequest.getStore();
+        if (!reader) throw forbidden();
+        const caller = requestSessions.get(reader);
+        if (reader.method === "GET" && reader.headers[WEB_PAGE_SESSION_HEADER] === undefined
+          && caller?.owner === owner && caller.session === session && webBrowserReadAuthenticated(reader, expected)) return;
+        assertCurrent(reader);
+      } };
+  }
+  if (!webRequestAuthenticated(request, expected) || request.socket.destroyed) throw forbidden();
+  const socket = request.socket;
+  let signal = nativePageLifetimes.get(socket);
+  if (!signal) {
+    const lifetime = new AbortController();
+    socket.once("close", () => lifetime.abort());
+    signal = lifetime.signal;
+    nativePageLifetimes.set(socket, signal);
+  }
+  const assertCurrent = (reader?: IncomingMessage) => {
+    if (socket.destroyed || signal.aborted) throw forbidden();
+    if (!reader) return;
+    const caller = requestSessions.get(reader);
+    if (caller?.owner !== owner || caller.expected !== expected || caller.session || !webRequestAuthenticated(reader, expected)) throw forbidden();
+  };
+  return { signal, assertCurrent, assertCaller() {
+    const reader = currentRequest.getStore();
+    if (!reader) throw forbidden();
+    assertCurrent(reader);
+  } };
+}
--- a/apps/local-host/src/home-page-authority.ts
+++ b/apps/local-host/src/home-page-authority.ts
@@ -16,7 +16,7 @@
 import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
 import { approvedHomePageActions, issueHomePageCaller } from "./plugin-callers.js";
 import { activeLocale } from "./web-locale.js";
-import { captureWebSessionAuthority, WEB_PAGE_SESSION_HEADER, webPageToken, webSurfaceSession, withWebSessionRequest } from "./web-sessions.js";
+import { capturePageTransport, WEB_PAGE_SESSION_HEADER, webPageToken, webSurfaceSession } from "./web-sessions.js";
 
 const HOME_PAGE_SESSION_LIMIT = 128;
 
@@ -52,35 +52,22 @@
   detach(): void;
 }
 
-/** The issuing WebSession owns its records. A direct preview can instead follow its caller's cancellation signal. */
-export function capturePageOwner(onEnd: () => void, lifetime?: AbortSignal): PageOwner {
-  const current = captureWebSessionAuthority();
-  current();
-  let session = webSurfaceSession();
-  let signal = session ?? lifetime;
-  if (signal?.aborted) throw pageForbidden();
+/** Pages opened by a transport follow it. A direct preview needs its own cancellable lifetime. */
+export function capturePageOwner(onEnd: () => void, lifetime?: AbortSignal, requireLifetime = false): PageOwner {
+  const transport = capturePageTransport();
+  const signal = transport?.signal ?? lifetime;
+  if ((requireLifetime && !signal) || signal?.aborted) throw pageForbidden();
   signal?.addEventListener("abort", onEnd, { once: true });
   return {
     assertCurrent(reader) {
       if (signal?.aborted) throw pageForbidden();
-      if (!reader || (!session && !webPageToken(reader) && reader.headers[WEB_PAGE_SESSION_HEADER] === undefined)) {
-        current();
-        return;
-      }
-      current(reader);
-      // A navigation can mint a page before its document has a CSRF header. Its first proved reader has the same session.
-      if (!session) {
-        session = withWebSessionRequest(reader, webSurfaceSession);
-        if (session && signal !== session) {
-          signal?.removeEventListener("abort", onEnd);
-          signal = session;
-          signal.addEventListener("abort", onEnd, { once: true });
-        }
-      }
+      if (transport) transport.assertCurrent(reader);
+      else if (reader && (webPageToken(reader) || reader.headers[WEB_PAGE_SESSION_HEADER] !== undefined)) throw pageForbidden();
     },
     assertCaller() {
-      if (webSurfaceSession() !== session) throw pageForbidden();
-      this.assertCurrent();
+      if (signal?.aborted) throw pageForbidden();
+      if (transport) transport.assertCaller();
+      else if (webSurfaceSession()) throw pageForbidden();
     },
     detach() { signal?.removeEventListener("abort", onEnd); },
   };
@@ -124,7 +111,7 @@
       declared: new Set(version.actions.map(actionKey)),
       approved: new Set(approvedActions.map(actionKey)),
       requests: new Set(),
-      owner: capturePageOwner(() => this.close(id, pageForbidden), lifetime),
+      owner: capturePageOwner(() => this.close(id, pageForbidden), lifetime, kind === "home-page-preview"),
       withdraw: () => {},
       revoked: false,
     };
--- a/apps/local-host/src/home-pages-actions.ts
+++ b/apps/local-host/src/home-pages-actions.ts
@@ -54,7 +54,7 @@
       });
     },
     openPreviewSession: (caller: ActionExecutionContext, version: HomePageVersion) => {
-      const { page_session_id } = pluginPagesFor(homeDirectory).homePages.openPreview(caller.project_id!, caller.actor_id, version);
+      const { page_session_id } = pluginPagesFor(homeDirectory).homePages.openPreview(caller.project_id!, caller.actor_id, version, caller.signal);
       return { page_session_id };
     },
     recordSelection: (caller, stage, page, revision, requestId) => {
--- a/tests/security-invariants-plugin-pages.test.ts
+++ b/tests/security-invariants-plugin-pages.test.ts
@@ -534,7 +534,38 @@
       const bound = pluginPageRequest(request)!;
       return { request, signal: bound.signal, end: () => response.emit("close"), beforeEffect: bound.beforeEffect };
     };
+    const native = (socket: Socket, page?: string) => {
+      const request = new IncomingMessage(socket);
+      request.method = "POST"; request.url = page ? "/api/host/plugin-page-check" : "/api/host/plugin-pages";
+      request.headers = { host: "127.0.0.1", "x-molis-work-control-token": "workbench", ...(page ? { "x-molis-plugin-page": page } : {}) };
+      sessions.bind(request, "workbench");
+      return request;
+    };
+    const issuerSocket = new Socket(), readerSocket = new Socket();
+    t.after(() => { issuerSocket.destroy(); readerSocket.destroy(); });
+    const nativeId = withWebSessionRequest(native(issuerSocket), () => authority.open(manifest.plugin_uuid, null, "web-user")).page_id;
+    const nativeRead = native(readerSocket, nativeId);
+    await authority.bind(nativeRead, new URL(nativeRead.url!, "http://127.0.0.1"));
+    const nativeBound = pluginPageRequest(nativeRead)!;
+    await nativeBound.beforeEffect();
+    const closed = new Promise<void>(resolve => issuerSocket.once("close", () => resolve()));
+    issuerSocket.destroy();
+    await closed;
+    assert.ok(nativeBound.signal.aborted, "C-09: the issuing native connection closed its pages and in-flight work");
+    await assert.rejects(nativeBound.beforeEffect(), { code: "actions.forbidden" });
+    await assert.rejects(authority.bind(nativeRead, new URL(nativeRead.url!, "http://127.0.0.1")), { code: "actions.forbidden" });
     const active = open(), idle = open(), leaving = open();
+    const unused = open();
+    const closeFrom = (page: typeof unused, reader: typeof unused) => {
+      const request = new IncomingMessage(new Socket());
+      request.method = "DELETE"; request.url = "/api/host/plugin-pages/" + page.id;
+      request.headers = { host: "127.0.0.1", cookie: reader.cookie, "x-molis-work-page-session": reader.proof };
+      sessions.bind(request, "workbench");
+      return withWebSessionRequest(request, () => authority.finish(page.id, undefined));
+    };
+    await assert.rejects(closeFrom(unused, idle), { code: "actions.forbidden" });
+    await closeFrom(unused, unused);
+    await assert.rejects(send(unused), { code: "actions.forbidden" });
     const terminal = authority.terminalAccess(active.id);
     const stream = await send(active);
     await assert.rejects(send(active, idle), { code: "actions.forbidden" }, "C-11: both sessions are live, only the issuer can use the page");
--- a/tests/home-pages-service.test.ts
+++ b/tests/home-pages-service.test.ts
@@ -147,6 +147,8 @@
     release?.();
   }
 
+  assert.throws(() => pages.openPreview(projectId, LOCAL_PERSON_ACTOR_ID, version), { code: "actions.forbidden" },
+    "S-home-page-authority: a direct preview needs an owner before it can occupy a slot");
   const lifetimeOfPreview = new AbortController();
   const direct = pages.openPreview(projectId, LOCAL_PERSON_ACTOR_ID, version, lifetimeOfPreview.signal);
   const readDirect = () => pages.invokeBySessionId({ pageSessionId: direct.page_session_id, projectId, body, client: actions, permissions: [] });
```

</details>
