# 113-5 ②：自带插件搬进同一个扩展进程（只读方案，S 线，12-05）

依据：SLIM 总规范 C-10（:55）、C1 行「唯一单 ExtensionHost，零 host/sandbox 分叉」（:633）、§5.9「自带插件整体搬进新宿主是第二步」（:1018）、12-05 清点（:1278）。代码现状看的是 origin/main 829aab052a。

## 1. 现状

- **哪些插件在宿主进程里跑**：目录里全部 20 个自带插件都在宿主进程里跑：coding、cognia、dataset、diff、feed、form、git、goals、images、inbox、issues、jelly、lingguang、pages、ppt、risk、schedule、todo、work-brief、workflows。
  - 它们都是分区插件，没有 Home 级的（`catalogProblems` 禁止目录插件在 Home 跑，`plugin-registry.ts`）。
  - Home 级只有置物架（Shelf）。它是平台部件，不是插件，走 `home-plugins.ts`，不在本次范围内（它用 `ownerFiles.rootPath()`）。
- **装配根（自带插件）**：
  1. `plugin-registry.generated.ts` 从各插件包导入 `registration`，宿主因此把插件的服务端代码也加载进了自己的进程。
  2. `plugin-registry.ts:166` 的 `projectRuntimeDeclarations()`。
  3. `project-plugins.ts:493` 的 `projectPluginEntries()`，调 `registeredNativePlugin()`（`native-plugin-release-artifact.ts:105`），在宿主内执行 `project_runtime.create()`。
  4. 交给 `partition-plugin-host.ts`（`PARTITION_BUILT_INS` :126）和 `PluginPlatform`。
- **外装代码包的路径**：`installed-plugin-definition.ts` 调 `codePackageDefinition`（`installed-code-definition.ts`），再调 `homeExtensionHost(home).load(instance, index.mjs)`。
  - 每个实例一个 worker。
  - 服务按函数引用过 RPC（`peer.ts`、`marshal.ts`），数据库按 bridge 过（`host-adapters.ts`、`worker-adapters.ts`）。

## 2. 能搬的底子（已核）

- 20 个插件的服务端代码只依赖 contracts 和 plugin-sdk（1035 处和 645 处导入，没有别的 `@molis-ai` 包），另外只用纯 npm 库（micromark、sanitize-html、prosemirror、fflate 等）。
- 服务端代码不直接用 `fs`、`net` 或 `child_process`。`fetch` 只出现在浏览器端的 client 文件里。
- 没有插件声明 `local_tools`。
- `project_runtime.create()` 不从宿主拿任何东西（BL-616）。返回值和外装包 `index.mjs` 的默认导出是同一种 `PluginDefinition`。

## 3. 长期形状：一条路，不留宿主内运行

1. **构建时把每个自带插件打成和外装包同格式的代码包**：`manifest.json`、`index.mjs`（默认导出定义）、语言包、Agent 正文。
   - 放在应用自己的只读目录（例如 `apps/local-host/dist/bundled-plugins/<uuid>/`），由 `generate-plugin-registry` 或 local-host 的构建产出。
   - esbuild 打包可以复用 `native-plugin-release-artifact.ts` 里那段。那个文件剩下的「发行物存档／恢复」属于版本机制，整个删掉。
2. **宿主装配**：自带插件和外装包一样走 `codePackageDefinition`，交给 `ExtensionHost.load`。`extensionHostCodeRoots` 加上应用的 bundled-plugins 目录（它不在 Home 里，`assertCodeRoots` 放行）。
3. **registration 改成纯数据**：删掉 `project_runtime.create`、`package_name`、`factory_export`。`registration.ts` 不再导入插件的服务端代码，宿主进程里也就不再加载任何插件的服务端代码。
   - `workbench` 里那些被点名禁止的字段（pageClient、clientUses 等）归 C4 或 X 线，这次不动。
4. **同批连根删**：
   - `PluginDefinition.execution` 和 `PluginInstanceRecord.execution` 的 `"host" | "sandbox"` 二分（合同改动）。
   - `registerHostCode` 和 `registeredByHost`（按对象身份认宿主代码）。`HOST_CODE_OWNERS.owns` 改成「包来自应用自带目录」，对应「官方 UUID 只认随应用自带的清单」。
   - plugin-runtime 的 `inProcess` 准入（`install-identity.ts:79`，BL-588，S-75⑥）。
   - `plugin-stop-hook.ts` 的宿主分支。
   - 约 20 处 `execution === "sandbox"` 分支：`partition-plugin-host:333`、`plugin-local-tools-service:20`、`plugin-sandbox-owner-files:59`、`surface-home-directory`、`scope-installations:214`、`plugin-install-service`、`kit-actions`、`plugin-data-export`、`memory-plugin-scene`、`skill-catalog-host`。

## 4. 各块怎么接

- **服务端口**：不加新口。`start(context)` 里的服务过 RPC，数据库过 bridge，和外装包同一条路。
  - 要补的是 marshal 的缺口：getter 只读一次，类实例丢原型，Symbol 键传不过去。
  - 实施时逐个插件跑现有测试来暴露问题，补在平台的 marshal 或 bridge 里，不给插件开私路。
- **分区库**：不变。`PluginDatabase` 留在宿主，懒打开和 WAL 也留在宿主，插件拿到的是 bridge。
  - 风险是每条 SQL 都要跨线程、跨进程同步阻塞一次。feed 收录、目标这类写得多的插件要量一下。
- **owner_files**：客户端照样过 RPC。`rootPath()` 在 ExtensionHost 里被拒（RAC-354），自带插件里没人调它（只有 Shelf 和宿主内的终端服务调）。images 只用客户端方法，没有影响。
- **刷新链**：`invalidate` 和 `refresh` 走服务或动作回到宿主，不变。
- **权限求交**：`requireGrant` 和上下文函数都在宿主侧裁决，不变。等 #2627 合入后在它上面接。
- **partitionSync**：今天只给宿主内的插件（`partition-plugin-host.ts:333` 排除了 sandbox）。7 个自带插件在用：coding、cognia、images、issues、jelly、risk、todo。
  - 统一后外装代码包也会拿到同步，这是**由拒变放**。依据是 C1「零 host/sandbox 分叉」（SLIM:633）和 C-10。会在 PR 正文里单列。
- **崩溃重启**：`codePackageDefinition` 已经做到下一次用到时重新拉起，符合 SLIM §3 第 5 条。

## 5. 卡点：需要先补平台，或者先拍板

1. **ExtensionHost 只在 macOS 上能起**（`launch.ts` 报 `unsupported_platform`）。
   - CI 的全量和产品子集都跑在 ubuntu 上。外装包的测试今天都靠 darwin-skip 跳过。
   - 自带插件搬进去以后，Linux 上的自带插件全部跑不起来，大部分测试会红。
   - 推荐：非 macOS 只用 Node 自带的权限模型那一层约束（不加 Seatbelt），产品仍只发 macOS。
   - 这是**由拒变放**：外装包在 Linux 上也能起了，S-extension-host-isolation 要改。**需要用户拍板。**
2. **测试夹具**：约 150 个测试文件在进程内定义 `PluginDefinition` 对象（靠闭包），58 个用 `registerHostCode`。
   - 零双轨意味着没有进程内加载器。这些夹具要改成磁盘上的模块，经同一个 ExtensionHost 加载；靠闭包断言的测试要改成走公开动作或读库来断言。
   - 推荐这样做，不给宿主留可注入的进程内加载开关。但工作量很大。**需要统筹认可做法和拆批方式。**
3. **内存**：现在是「每个运行实例一个 worker」。20 个插件乘以分区数，3 个分区约 60 个 V8 isolate，估计 0.6 到 1 GB，和规范的「约 50MB」差很远。
   - 推荐改成「每个插件一个 worker，分区实例在 worker 内按实例键区分」。但这会改变 C-09 的「停一个分区就丢掉该分区所持函数」的做法（要靠按实例划分的函数表来守住）。**需要统筹或安全评审拍板。**
4. **local_tools**：今天外装包被拒（S-79），只有宿主内插件能用，而自带插件没人用。零分叉要求二选一：
   - (a) 对所有插件放开（由拒变放 S-79）；
   - (b) 删掉这项能力。要先确认创作台和测试没有用户。
   - 推荐 (b)，前提是确认确实无人使用。**需要拍板。**
5. **平台要先补的跨进程形态**。这些都补在 marshal、bridge 或 SDK 里，不给插件开私路。
   - **`AbortSignal`**：动作的 `signal` 和 `background.keep` 的 `control.signal` 过 marshal 后会变成函数引用加一份发送时的快照。feed 约 80 处、coding 约 34 处、goals、schedule 都靠真实的 signal（`timers/promises` 的 `setTimeout({signal})`、`AbortSignal.any`）。要加一种 signal 桥：worker 侧重建真 signal，宿主中止时推一条消息过去。
   - **带属性的函数**：例如 coding 里的 `Object.assign(control.beforeEffect, { assert_current, signal })`。过 marshal 后只剩一个光函数，属性全丢了，需要在合同层改形状。
   - **同步的业务库回调**：`services.sync.collection/sections/aggregate/copy` 的 `create(db, ctx)` 拿到的是活的 `PluginSyncBusinessDatabase`，`PluginSyncContext.documents` 和 `SyncDocumentStorage.files` 也是活句柄。今天的 bridge 只认 database。约 17 个插件用到，需要加 sync 的 bridge。
     - 被动同步会在插件没运行时调 `partitionSync`，所以要能为同步临时起一个 worker。
   - **事务内绑定的句柄**：例如 `attention.join`、`contextLedger` 写入口、`artifacts.join`、`reviews`、`vcs`。feed 的 `within(transaction, …)` 在同步事务里拿这些句柄，要像 `handle-lifetimes` 那样按事务管生命周期。
   - **宿主里还在跑插件的界面代码**：`registration.workbench.contributions` 带渲染函数，`specimens` 也是函数（coding、diff），壳在宿主进程里调它们（`apps/workbench/src/ui-composition.ts:23`、`declared-stages.ts`）。
     - 不处理的话，同一份插件代码在宿主和 worker 各跑一份。
     - 这部分和 113-5 ② 的 A2（按需懒加载 srcdoc、清 C4 pageClient）是同一件事。需要定先后：A2 先落，或者本批把宿主侧渲染改成调进 worker。**需要统筹定。**
   - **入口拆分**：`registration.ts` 和 `index.ts` 都会导入 client 和样式，而这些模块用 `readFileSync(new URL(…, import.meta.url))` 读文件。每个插件要拆出一个只含运行时的入口，供打包用。界面资源留给宿主静态托管。
6. **同文件冲突**：#2656（去签名、安装身份）和 #2627（权限求交，含 `project-plugins.ts`、`plugin-local-tools-service.ts`）都动到同一批文件。等这两个合入以后再开工。

## 6. 会变的 S- 条目（实施时在 PR 正文单列）

- S-extension-host-isolation：适用范围扩到全部插件；macOS-only 那一条按第 5 节第 1 项的结论改。
- S-59：同步阻塞那段，宿主和 worker 的表述要改。
- S-75⑥：`inProcess` 准入删除。
- S-15、S-80、S-95：「宿主构建的代码」改成「随应用自带的包」。
- S-79：local_tools，按第 5 节第 4 项的结论改。
- S-57、S-66、S-67、S-91、S-98、S-39、S-52：「与宿主内运行的插件同一份」这类说法收成一种。

## 7. 建议的 PR 顺序

1. 平台准备：Linux 启动方式、marshal 缺口、worker 粒度、partitionSync 统一、构建出自带包、按来源目录认身份。
2. 20 个插件一次切过去，同批删掉 `execution` 二分、`registerHostCode`、`inProcess`、发行物存档；夹具同批改完。

不留开关，所以第 2 步必须一次完成。如果夹具量太大，可以先在第 1 步把夹具改成「磁盘模块经 ExtensionHost 加载」，这一步不依赖自带插件已经搬过去。

## 进度（12-05 晚）：分支 s/113-s-native-ext，本地已提交 3 次，尚未推送

已做完：不依赖 #2656、#2627 的部分。

1. **66183dc757**
   - ExtensionHost 在非 Mac 上只套 Node 权限模型这一层（用户 12-05 定），删掉 `unsupported_platform`。
   - 改成每个插件一个 worker，每个实例在 worker 里有自己的函数表。
     - 关掉一个实例会连根释放它的函数，另一个实例照常运行（C-09）。
     - 宿主阻塞时，同一 worker 里另一个实例发来的同步调用当场处理，避免互等。
   - 代码包的默认导出可以是工厂函数，每个实例调一次。
   - AbortSignal 跨进程后是真的信号；函数上挂的属性随函数一起传过去。
   - images 改成按实例键存服务。
2. **78ab86fcc7**
   - 宿主交给插件的句柄，插件再交还给宿主时，宿主拿到的是自己原来那个对象。
   - 用途：插件把事务交给 `attention.join` 这类服务时，服务拿到的是宿主自己的事务。
3. **9fc02c2fa6**
   - 20 个自带插件各加一个 `./runtime` 入口，构建时打成 `dist/builtin-plugins/<uuid>/`，这个目录也是 ExtensionHost 的代码根。有测试逐个加载这 20 个插件。
   - 同步服务交给插件的句柄活到这一次同步操作结束。
   - 新增测试夹具工具 `tests/fixtures/plugin-code-package.ts`，附一个样板测试。

内存实测：20 个自带插件 × 3 个分区，只加载，还没有 start。
- 每个插件一个 worker：ExtensionHost 进程 RSS 约 85MB。
- 每个实例一个 worker：约 215MB。

已跑的检查：
- ExtensionHost、代码包、安装、同步相关的定向测试全过。
- `installed-plugin-host` 有一条在机器负载高时偶发失败，单独重跑和整文件重跑都过。
- `boundary:check` 过；`api:update` 没有产生改动。

等 #2656、#2627 合入以后再做：
- 宿主夹具入口改成接收代码包目录。做完 Codex 才能按 `s-native-ext-fixture-batches.md` 的分批开工。
- `partitionSync` 去掉宿主内运行才能用的限制。
- `local_tools` 对全体插件开放，并绑定到正在运行的动作。
- 删掉 `execution` 的宿主内与沙箱两种值、`registerHostCode` 和 `inProcess`。
- 身份改成按应用自带目录认。

不受这两个 PR 影响、还没做的：去掉那些只因 ExtensionHost 不能在 Linux 上启动而写的 darwin 跳过。打算放在开 PR 之前做，交给 Linux CI 来验证。

## 方向审阅三点与 C4+X5 并入（12-05 晚，统筹转达后写入）

1. **「自带即同意」记进统一权限服务。**
   - 应用自带的包在安装时，由平台代本人写一条同意记录，记在 UnifiedPermissionService 里，和本人亲手同意走同一张表、同一条撤销路径。
   - 代码里不留 `owns()`、`registeredByHost` 这类按来源跳过检查的判断。`HOST_CODE_OWNERS.owns` 和 `registerHostCode` 一起删掉。
   - 认身份只回答一件事：包是不是来自应用自带目录。是的话，安装时写下这条同意，之后的检查一律只读权限记录。
2. **local_tools 的同意也记进统一权限服务。**
   - 插件在 Manifest 里声明，本人在安装时同意一次，记录长期有效、可以撤销。
   - 使用时要求在声明了 `local-tools:read` 的动作里调用，并绑定到正在运行的那个动作（补上 #2627 复审记下的缺口）。
   - S-79 的由拒变放，依据写决定 70。
3. **同一份插件代码在宿主和 worker 各跑一份：过渡期与合并点。**
   - 宿主那份只是 `registration.workbench.contributions` 里的渲染函数，外加 coding、diff 的 `specimens`。它们是纯函数 `render({ surface, model })`，拿不到任何服务和库，只把 model 渲成 HTML。
   - **写入只在 worker 那一侧。** 宿主那份只渲染、不写，也不持有插件状态。
   - **合并成一份的那一刀是 C4+X5 删登记。** 它删掉 `workbench.contributions` 和 `pageClient`，渲染改由 srcdoc 页面脚本负责，之后宿主不再运行任何插件代码。
   - C 线设计稿第 446 行把 C4+X5 的前置定为：B 线全部、U5、Goals 进 srcdoc、S 线代码包格式。并说明 C4+X5 要和 S 线第 2 步放在同一个 PR。
   - **建议顺序：** PR① → 渲染那一刀（B、Goals 进 srcdoc）→ PR②（服务端搬进 worker，同 PR 带 C4+X5 把登记收到只剩 manifest）。按这个顺序，宿主和 worker 两份代码从不同时运行，也就没有过渡期。
   - 如果统筹要 PR② 先于渲染那一刀落，过渡期就照上面执行：worker 是唯一写入方，宿主那份只渲染。PR② 正文会写明这一点和合并那一刀。
4. **C4+X5 并进 PR②。** 分工待和 C 线会话对齐，建议：
   - C 线供合同那一半：删 `PluginWorkbenchRegistration`，`PluginRegistration` 类型收到四个字段，同步改生成脚本。
   - S 线做宿主装配：自带插件改走代码包，删 `project_runtime`，最后只剩 `manifest`。
   - 两边在同一个 PR 里落，避免出现「字段删了、自带插件还没变成代码包」的空档。

## C4+X5 分工已和 C 线对齐（12-05 晚）

- **C 线做合同那一半**，作为提交加在 S 分支 `s/113-s-native-ext` 上，不另发补丁：
  - 删除 `PluginWorkbenchRegistration`。
  - `PluginRegistration` 只保留四个字段。
  - 改 `generate-plugin-registry.mjs`。
  - 把 20 个插件 `registration.ts` 里对应的字段一起改掉。
- **S 线做宿主装配那一半。**
- **有几个字段要等前置那一刀落地后才能删：**
  - `home_dock_default` 等 X4 的 `default_rule.joins`；
  - `default_enabled` 等 U 线的 D-01；
  - `project_runtime.keys` 等 X4 改成读视图上的 keys；
  - `catalog_order` 等 U 线换掉目录排序。
- **`demo_seed`**：按用户 12-05 第 134 条直接删，连同 `regenerable_demo`、演示通道和相关测试。
  - 合同字段归 C 线。
  - 宿主里的演示通道（`demo-seed.ts`、`plugin-demo-seed.ts`、`demo-plugin-seed.ts`、`demo-project-lifecycle.ts`）归 X 线还是 S 线，**待统筹定**。不论归谁，都和 C4 在同一个 PR 里落。
- **时间**：C 线等 B 线全部、U5、Goals 进 srcdoc、X4 都合入后，从 S 分支最新的头开工，大约半天交付。
- **在途冲突**：C 线在途的 C3 只改了 `plugin-registration.ts` 里的一行注释（`PluginObservationCoverageDeclaration`），冲突时以 C 线的改法为准。在 S 线喊 C 线之前，C 线不再碰这个文件和生成脚本。

## 统筹 12-05 裁定：演示通道宿主代码归 S 线（C 线代记，非用户原话，可改）

- 宿主里的演示通道归 S 线：`demo-seed.ts`、`plugin-demo-seed.ts`、`demo-plugin-seed.ts`、`demo-project-lifecycle.ts` 及其测试。在 S 线分支上与 C4 同一个 PR 落。
- 合同字段仍归 C 线：Manifest `demo_seed`、登记 `demo_seed`、`regenerable_demo`。
- 按用户决定第 134 条直接删，不留开关、不留死代码。

## 宿主演示通道归 S 线（统筹 12-05 裁定）

- 统筹裁定：宿主里的演示通道归 S 线。
- 涉及文件：`demo-seed.ts`、`plugin-demo-seed.ts`、`demo-plugin-seed.ts`、`demo-project-lifecycle.ts`，以及它们的测试。
- 处理方式：按用户第 134 条「直接删」，连同 `regenerable_demo` 一起删掉，不留开关、死代码或过时的测试。
- 时间：放在 PR②，与 C4 同一个 PR 落地，提交在 S 分支上。
- 合同里的字段（`demo_seed` 等）归 C 线。
