# Host 能力注册与调用

按明确的 capability 身份注册处理器，使 Host 能发现和调用功能而不把业务逻辑塞进分发器。

包名：`@molis-ai/molis-work-kernel`。工作区内部包，通过仓库构建和 Host 装配使用。

## 一次典型调用

ActionService.registerProvider 注册同一提供方的合同、处理器与消费场景，并返回注销函数；discover 从底层唯一 CapabilityRegistry 派生授权目录。invoke 在实际派发前检查宿主策略（`admit`）、授权、提供方实例、可用性及输入输出合同。

每次调用有一个调用编号（`call_id`）：同一次入口级操作（一个页面请求、一次工具调用、一轮助理、一条命令）引起的所有调用共用它，只用于诊断，不是身份、不授予权限。内核给没带编号的调用补上：沿用此刻打开的作用域（[call-scope.ts](src/call-scope.ts)）里的编号，没有就新生成一个；处理器拿到的执行上下文里一定有。每次 `invoke` 与 `invokeSync` 恰好结算一次（[action-settlement.ts](src/action-settlement.ts)）：处理器的结果或失败，以及处理器之前的每一种拒绝（缺失、提供方变化、无权、输入不合、限流、宿主策略、同步入口自己的检查），都交给宿主的 `settled` 钩子；拒绝带 `refused: true`，表示处理器根本没跑。

事务内的插件数据接口使用 invokeSync，处理器必须由可信注册方显式声明 `execution: "sync"`，与异步调用复用原记录和校验。它不等待 Promise：异步授权、未声明同步的处理器和意外 Promise 返回均被拒绝。此声明是处理器实现合同，Kernel 不为违反合同的处理器回滚已发生的副作用。Local Host 的同步端口只接收 plugin audience 的私有 SDK 动作；公共动作仍走异步调度，不能借同步端口绕过队列或异步策略。

## 从哪里读代码

公开入口有两个：根入口 [src/index.ts](src/index.ts) 和情境排序的子入口 [src/contextual.ts](src/contextual.ts)（`@molis-ai/molis-work-kernel/contextual`）。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/index.ts](src/index.ts) | 包的根入口，导出动作服务、能力注册表及调用方使用的核心接口 |
| [src/capability-registry.ts](src/capability-registry.ts) | 能力登记、撤下、查找、可用性检查与处理器调用，定义 CapabilityRegistry 及处理器类型 |
| [src/call-scope.ts](src/call-scope.ts) | 核心：调用编号的作用域：生成、沿用、随操作结束关闭；记下「这个编号下留了调用记录」 |
| [src/action-settlement.ts](src/action-settlement.ts) | 核心：一次调用的结算：补编号、描述被调的动作、告诉 `settled` 钩子它怎样结束 |
| [src/action-service.ts](src/action-service.ts) | 核心：`ActionService`（注册、发现、授权、调用、`beforeEffect`、场景） |
| [src/action-scene-execution.ts](src/action-scene-execution.ts) | 场景只读回调与有限的绑定/消费写入控制 |
| [src/action-schema.ts](src/action-schema.ts) | 核心：schema 编译与输入校验 |
| [src/subject-offer-choices.ts](src/subject-offer-choices.ts) | 核心：从目录派生事项动作选项，供判断规则与场景引用的兼容检查用 |
| [src/action-authorship.ts](src/action-authorship.ts) | 核心：`authorship: "session"` 的唯一检查点 |
| [src/contextual.ts](src/contextual.ts) | 情境排序（平台产品服务，纯函数），子入口 `@molis-ai/molis-work-kernel/contextual`，见下一节 |

可对照现有调用方 [apps/local-host/src/local-host.ts](../../apps/local-host/src/local-host.ts) 阅读装配方式。

## 情境排序（平台产品服务）

`src/contextual.ts` 不是内核核心，而是放在内核里的一项平台产品服务（[系统架构 §3](../../docs/system/ARCHITECTURE.md)「平台产品服务」，与记忆、放置、系统搜索同类）：用户在文档里选中一段内容、或手里拿着一个对象时，工作台选区条先给他看什么。它是纯函数：从一次授权目录快照派生候选（片段推荐与事项动作推荐，会写入的一律先确认，不可撤回的不推荐），按结构给规则分，拼出交给判断服务的材料和题面，读回判断的答案，排出前三个、强调、按意图分组的「更多」、「整篇」与助手出面的形式。题面的说明文字（两道题）的默认值也在这里（`DEFAULT_JUDGMENT_WORDING`）：宿主把用户在“设置 › 提示词”里改过的版本传给 `judgmentQuestions`，开头句、按选中范围给的提示句、选项键、助手的五种形式和材料开头的声明仍由这里给出。它不持有任何业务事实，对象事实总向所有者读。

为什么在这里：决定 N-03 选了「平台产品服务」这一类，代码位置不变。内核的核心（上面表格里除 `contextual.ts` 以外的文件）保留目录、分发、可用性、授权与场景兼容。宿主那一半在 `apps/local-host/src/contextual/`，负责 I/O：目录缓存、模型调用、记忆召回、取消、计时与凭据。

它只给工作台自己的选区条用，没有登记成系统动作：HTTP 在 `apps/local-host/src/contextual/contextual-http.ts` 的 `/api/contextual/*`，准备输入与上报信号都经调用者自己的动作，判断只排序、不执行。这是 2026-10-10 的日常取舍，删除条件：助理、工作流、MCP 或插件要用情境推荐时，把它做成只读的系统动作，HTTP 改为调这个动作（[spec 决策记录](../../specs/archive/repository-anti-corruption/spec.md)）。

用的人从子入口取：`import { planContextualLayout } from "@molis-ai/molis-work-kernel/contextual"`；根入口不再转出它，所以只用核心的人加载不到它。下面五条边界（原 `pnpm health:check` 的 K1–K5，检查已随 `113-2` 退役，现由评审把关）：核心不依赖情境排序；只有情境排序读合同的 `services/contextual`；它只读 `platform/actions`、`services/contextual`、`node:crypto` 与内核自己的文件；它无副作用、无模块级可变状态；从目录派生候选的代码不点名任何能力 id 或插件。

## 接入与边界

Registry 负责身份、重复注册、生命周期及派发；ActionService 负责声明合同、权限、消费场景和通用输入输出校验。Host 提供可信上下文与实时策略，实际 handler 继续拥有业务校验、事务和状态转换。

工作区依赖：`@molis-ai/molis-work-contracts`。其他运行依赖见 [package.json](package.json)。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-kernel typecheck
pnpm --filter @molis-ai/molis-work-kernel build
```

已有行为示例与回归：[local-host.test.ts](../../tests/local-host.test.ts)。完成上述构建后运行：

```bash
node scripts/run-tests.mjs tests/local-host.test.ts
```

阅读测试中的输入与断言，可以看到接入方式、结果和错误分支。

## 开发要求

查询结果在交付前同步复用原调用的注册、可用性、权限与取消检查；同 provider/install 重新登记不能复活等待中的旧查询。该尾检只覆盖 query，command 原有副作用与未知结果语义不变。直接回归：`tests/action-query-result-current.test.ts`。

- 负责：能力注册、发现、授予、动作服务调度（`ActionService`）、调用编号与结算、场景兼容与事项动作选项派生，注册时按 SDK 的 `inspectActionDeclarations` 检查动作与场景声明、按 `inspectActionCrossReferences` 检查同一次注册里的交叉引用，以及按动作声明落实时限与取消（计时与取消的工具 `createExecutionLifetime` 和声明检查都来自 `@molis-ai/molis-work-plugin-sdk`，内核不转出）；另外承载平台产品服务「情境排序」（`src/contextual.ts`，纯函数：派生候选、规则打分、判断材料与题面、读回答案、陈列方案）。
- 不负责：业务状态机、提供方实现、界面渲染、模型调用与凭据、记忆召回、缓存、计时与取消（这些在宿主 `apps/local-host/src/contextual/`）、任何插件或 Module 的业务事实。
- 公开入口：`@molis-ai/molis-work-kernel`（`src/index.ts`）与情境排序的子入口 `@molis-ai/molis-work-kernel/contextual`（`src/contextual.ts`），都经 `dist` 导出，不深入 `src/` 导入；合同 `@molis-ai/molis-work-contracts/platform/kernel`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（只用它的执行生命周期和动作声明检查）；第三方依赖见 `package.json`。方向：平台包只依赖 contracts/platform 与更低层平台包，公开发布面（contracts、plugin-sdk）在最下层（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 目录从唯一的 `CapabilityRegistry` 派生，不另存名单。
  - 平台身份不与插件共用：`kind: "system"` 提供方持有的身份，插件登记同名报 `kernel.capability_duplicate`（`SYSTEM_IDENTITY_REASON`）。懒登记的平台提供方（项目打开时才登记的那些）由宿主在启动时经 `CapabilityRegistry.reserve` 先占住：平台登记之前插件照样拿不到，调用报 `actions.missing`，平台登记之后照常应答（`tests/security-invariants-platform-identities.test.ts`）。
  - 同名候选发现与场景隔离：插件间允许同名插件、同名动作、同名场景（系统身份与平台经 `reserveScenes` 预置的场景仍独占预留，同一提供方或两个 system 提供方重复登记报 `actions.scene_duplicate`；没预置的平台场景若晚于插件同号场景登记，被拒的是平台那份、不撤下插件那份）。消费场景按「提供方 + `scene_id@version`」区分：引用带 `provider_id` 时只找那一份，点名提供方不在时报 `actions.provider_changed`；未指定 `provider_id` 且命中多候选时按 `provider_id` 排序完整返回调用方可见的全部候选供 AI 结合上下文判断（不因 `official` 自动优先、不静默首挑，场景调用歧义报 `actions.provider_ambiguous`；无可见候选时报不存在，不泄漏他项目存在性）。
  - 插件拒绝文案键单一白名单判据（`pluginMayNameTextKey`）：动作门、场景门与宿主 HTTP/MCP 出口统一调用合同的 `pluginMayNameTextKey(key, textPrefix)`——只允许插件自有 `text_prefix` 下的键及已登记的 `common.error.<kind>` / `common.scene-mismatch.*` / `common.input-mismatch.*`，严禁放行未登记键或通配原样输出键；其余拒绝键连同 `text_args` 一律剥离，防止插件借宿主通用词条伪造系统提示。
  - 输入按合同校验；命令、查询与判断的结果不合 `output_schema` 时也照原样交给调用方（避免丢弃已做完或已付费的工作），只在诊断调用记录里写下不合的路径与约束（`output_mismatch`，不含值）。需要封闭键集的安全边界（如能力包上报 `S-kit-catalog`）由消费者自身在信任边界校验。
  - `action.execution` 明确声明的时限与调用频率由统一执行器落实；费用只作声明，未声明为未知。计数按 actor、项目、安装隔离且跨入口共享，注册退出时释放，不承担持久计费。时限只结束调用方的等待（`actions.timeout`），不中止处理器、不作废它之后的写入：迟到的结果照样落下；取消、撤权、停用仍经 signal 和写入 fence 拦下迟到的写入（`C-09`）。
  - `beforeEffect` 每次复查注册版本、可用性、授权与权限；最后一次异步检查后以可信 `assert_authority_current` 同步核对精确来源/目标及原注册、时限和取消，Promise 尾检被拒绝。场景绑定与成功/失败消费在最后等待后使用同一尾检，同时核对当前场景/启用声明的独立权限；停用绑定仍核原配置权限和来源，不新增目标函数授权。调用结束后不能再产生副作用。 可用性拒绝的可选 `kind` 与码、原因一起抛出；动作派发与 Registry 的 typed 派发使用同一分类。
  - 一次同步目录是一轮（`directory-pass.ts`）：提供方自身状态及经 `rememberInDirectoryPass` 读的设置在轮内各读一次，轮外（含每次调用）现读，读失败不留存，轮内一次写（`forgetInDirectoryPass`）让同一轮后面的读重新读；不能把轮内结果带到调用或下一次目录。唯一例外只在列目录的轮里（`inListingPass`，即 `discover`/`inspectActions` 的目录）：每个写入方都会推动某个戳的事实（`rememberAcrossDirectoryPasses`，调用方给戳；如安装记录，每次保存、子进程写完、回滚恢复后都推 `currentReadCheckGeneration()`）戳不变时下一次列目录沿用，戳一变整组重读，连接关闭即丢弃（`forgetAcrossDirectoryPasses`），沿用的值由调用方冻结或复制后交出。其余各轮一律现读、不取沿用的值，戳没变也一样：调用门口（`requireCapability`，`inCheckPass`，嵌在别的轮里也自成一轮）、单独问一项能力的可用性、本机网页的调用方授权、场景自身的读与检查；调用能否通过从不依赖「每个写入方都推了戳」（`tests/action-directory-pass.test.ts` AVC-5）。调用者自己的授权检查（不带引用的 `assert_authority_current`，委托调用者的这一项会沿原调用逐层往上查）也按这一轮算：各行的可用性在轮内只问它一次，只留通过的，拒绝每行照抛；带引用的检查、调用和它的 `beforeEffect` 与最后一次检查都照旧现问（`action-service.ts` 的 `rowCaller`）。`allowed_actions` 名单在轮内第二个不同能力/版本/提供方被问到时建索引；仅重复复核同一目标时仍逐条匹配，不保存允许答案；轮外照旧逐条比对。产生副作用前的检查（`beforeEffect`、`assert_authority_current`、场景绑定与消费的尾检、审批的注册钉住）一律在轮外现读（`outsideDirectoryPass`，C-09）：哪怕调用发生在一轮之内，也不取这一轮记下的答案，首尾两次之间调用方检查同步停用提供方或撤权，尾检看得到（`tests/action-directory-pass.test.ts`「kernel fix A」）。
  - 场景读回调只能查询；绑定与成功/失败消费获得 `ActionSceneExecutionContext.beforeEffect`，原场景和判断被替换、原调用者撤权或取消、回调结束后都拒绝写入。嵌套调用不能移除只读约束，付费查询也不在只读范围内（`tests/security-invariants-plugin-scenes.test.ts`）。
  - 判断回来以后，只有绑定被停用、解绑或改指向别的判断（以及撤权、取消、场景或判断被重新加载）才拒绝消费；同一判断的绑定只是改了名、改了选项（修订号变了），答案照样交给消费者，按发起时的绑定记账。消费者自己决定过期的判断怎么显示，首页、收件箱和 Feed 都只当历史保留。
  - 已认证舞台只可通过自身实际绑定读取 Host 发出的 `stage_scene_metadata` 精确引用。独立 metadata availability 只改变声明的可见性判据及依赖递归，所有回调仍接原窄 caller；普通发现、执行与 retained authority 不读取它。精确引用命中后的纯可见性检查临时使用目标声明的权限，不将它们写回 caller 或交给回调。`usages` 返回前复核来源、目标注册与当前授权，并重读绑定版本；不同入口派发删除该字段。回归见 `tests/security-invariants-plugin-scene-client.test.ts` 的 FULL17，不能把快照解释成最终多舞台 HTML 响应的原子保障。
  - `invokeSync` 只接受显式声明 `execution: "sync"` 的处理器，不等待 Promise，不能借它绕过异步策略。
  - 声明了 `authorship: "session"` 的动作，在派发处拒绝调用上下文带 `runtime_session_missing`（可信的 MCP 适配器给没有稳定 Session 的外部 Runtime 标上）的调用，直接调用和包装动作（首页事项动作、工作流步骤）发起的嵌套调用一样，只在这一处检查（`kernel.runtime_identity_missing`）。
  - 注册时检查同一次注册里的交叉引用（规则在插件 SDK 的 `inspectActionCrossReferences`）：撤销命令、后台任务状态查询、片段与事项选项的目标要在同一次注册里、种类与范围对，被指的字段和位置要在输入输出合同里。检查在 `registerProvider` 原有的一行里调用，不往函数里加行；谁能用目标留到使用时按调用者核对。
  - 调用记录只写谁调了什么、怎样结束，不写输入与结果；业务校验与事务留在处理器里。
  - 调用方可以声明哪些拒绝码是它要的答案（`expectingRefusal`，在 `src/call-scope.ts`；作用域随异步调用传下去）：页面找项目可能没有的插件的区域，「未启用」就是答案，宿主不为这样的拒绝留调用记录行。只对作用域内、调用方自己那一次、处理器之前的、码在声明里的拒绝生效：进入处理器时清空（`startHandler` 经 `insideHandler`，动作的 `execute` 进一次），所以处理器再调的、它派出去还在跑的，被拒了照常记；声明也有终点：它像 `CallScope` 的 `open` 一样，在 `run` 结束（返回、抛出、拒绝）时关闭，所以调用结束后才触发的计时器、流、子进程、插件平台启动里的同一个拒绝照常记；别的拒绝和作用域之外的同一个拒绝也照常记（`tests/action-call-log.test.ts`）。
  - 调用编号只由宿主给：从调用上下文、此刻的作用域或新生成取，不从请求头、工具参数、`_meta`、业务输入或插件交来的字段读。它不是身份，处理器可以记录或返回它，不能凭它做任何决定。作用域随操作结束关闭，之后才触发的回调拿到新编号。入口答复里的编号只在 `recordedCallId()` 有值（这个编号下留了调用记录行）时给，所以人复制到的编号一定查得到（网页：`apps/local-host/src/call-id-response.ts`；MCP：`apps/local-host/src/mcp-call-id.ts`，经网关转发时编号由 MCP 进程写进请求体、常驻宿主在同一个编号下运行，答复体在写了行时带回它）。
  - 每次调用都带宿主签发的 `principal`：派发入口（`bindCall`）收到没有它的上下文抛 `TypeError`。这是宿主自己的编程错误（JavaScript 路径或强转绕过了类型），不是对用户的拦截，不进错误码表；内核不替缺主体的调用猜一个。
  - 一次调用只结算一次：动作的注册表条目只能经 `ActionService.invoke` / `invokeSync` 到达，`execute` 只经 `startHandler` 进入处理器（标记「已开始」、清空免记拒绝的声明），不结算。源码里直接调用 `registry.invoke` / `capabilities.invoke` 的只剩 `ActionService` 自己（R8 删掉了不带 `action` 的 typed 条目与它们的宿主结算）。
  - `admit` 是宿主的异步策略，在解析与授权复查之前跑；`invokeSync` 不跑它（事务里不能等），同步入口自己的检查用第四个参数传入，在结算范围内先跑，它的拒绝同样结算。
  - 核心代码不调用情境排序：核心文件不导入它，也不经入口转手导入它的名字（K1）。根入口不转出它，情境排序走子入口 `@molis-ai/molis-work-kernel/contextual`，所以核心的导入闭包里没有情境排序。它只读 `contracts/platform/actions`、`contracts/services/contextual` 和 `node:crypto`（K2、K3）。
  - 情境排序无 I/O、无计时器、无模块级可变状态，同样的输入得到同样的陈列（K4）。候选只从授权目录来，不点名插件或能力 id（K5）；陈列不删候选；答案里不在候选中的键一律丢掉，模型不能编出动作。会写入的先确认，不可撤回的不推荐。
- 宿主组合使用同一次同步目录取样记录原登记 token 和保留授权。后续只可检查这次目录里的原行；同引用重注册、复制或伪造的行不获得原证明。普通动作目录及插件客户端合同保持原入口。
- query_only 调用在发现和实际派发（含同步）都拒绝 command；传入 assert_authority_current 的权限取当前注册定义，避免发现后权限变化而只读 handler 未调用 beforeEffect 的漏洞。绑定的后代调用保留此收窄。定向验证：`tests/action-query-only.test.ts`、`tests/plugin-action-query.test.ts`。
- 改动后必跑：`node scripts/run-tests.mjs tests/action-service.test.ts tests/action-sync.test.ts tests/action-schema-compiler.test.ts tests/action-dependencies.test.ts tests/action-call-log.test.ts tests/action-concurrency.test.ts tests/execution-lifetime.test.ts tests/action-authorship-dispatch.test.ts tests/contextual-interaction.test.ts tests/contextual-fragment-offers.test.ts tests/contextual-dock-parity.test.ts tests/home-action-scenes.test.ts tests/security-invariants-injection.test.ts tests/action-call-id.test.ts tests/action-cross-references.test.ts tests/action-availability-kind.test.ts tests/action-directory-pass.test.ts`
- 授权尾检与消费者改动另跑：`node scripts/run-tests.mjs tests/mcp-effect-authority.test.ts tests/mcp-scene-effect-authority.test.ts tests/action-authority-tail.test.ts tests/plugin-owner-effect-fence.test.ts tests/action-before-effect.test.ts tests/functions-scene-configuration.test.ts tests/functions-effect-boundaries.test.ts`。
- 相关手册：[specs/action-architecture/spec.md](../../specs/action-architecture/spec.md)、[docs/platform/PLUGIN-PLATFORM.md](../../docs/platform/PLUGIN-PLATFORM.md)、[docs/system/ARCHITECTURE.md](../../docs/system/ARCHITECTURE.md)、[docs/horizontal/README.md](../../docs/horizontal/README.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责与接入说明](../../docs/platform/LOCAL-HOST.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。

`createExecutionLifetime` 统一进程内取消、时限和同步周期监测。实现在 `@molis-ai/molis-work-plugin-sdk`（`src/execution-lifetime.ts`）：外部作者装的只有 contracts 与 SDK，工具放在这里，SDK 不必依赖私有的 Kernel；内核、宿主、调度服务、Shelf 模块和沙箱都直接从 SDK 取同一份，内核自己不再转出。取消后停止监测，异步等待后调用 `assertActive()` 再进入原事务/版本校验；`dispose()` 在 finally 中释放资源并拒绝迟到回调。它不登记任务、不保存状态、不恢复或重试。Images 用于持久取消检查及 180 秒时限。


动作的读取版本字段（`expected_version`、`expected_revision`、`expected_revisions`、`expected_updated_at`）内核不再强制：哪个入口调用都只按动作自己的 Schema 校验一次，Schema 写成可选的不带也能改；带了而对不上，由事实主人按自己的规则拒绝（如 `todo.conflict`）。助理 preflight 复用 `assertActionInput`，与派发同一份校验。回归：`tests/action-service.test.ts`。

后台动作所有者可在处理器仍存活时调用 `ActionExecutionContext.retainAuthority(references)`，保留已有动作的授权和注册实例检查。返回的函数不延长 `beforeEffect`，不授予新能力；后台开始新调用之前应执行它，并在新调用的可信 `validate_authority` 中继续执行。原提供方重新注册、外部撤权或原入口取消均拒绝旧结果。它不持久化：宿主重启后恢复投递需要新的显式用户请求。第二个参数 `{ audience: "workflow" }` 只改看目标时用的受众：接纳和每次复核时，目标见不见得到、可不可用，都按工作流受众看，不按调用者自己的受众；注册实例、原调用的授权与权限、取消照原调用者检查，也不授予任何东西。这是给宿主替原调用者以工作流受众调目标时用的，即插件的动作目录委托（S-43）。插件以自己身份发起的调用（plugin audience、principal 是插件，内核 `pluginPrincipalCall` 判断）保留目标时，每个目标按这个插件对它的一次新调用来看：只钉住这个目标、不受原调用钉住的那项动作限制，能不能调仍由宿主的权限服务判断；别的调用者照原调用的钉子判断。验证：`node scripts/run-tests.mjs tests/action-retained-authority.test.ts`。

返回的临时 `RetainedActionAuthority` 同时提供 `assertCurrent()`：新调用者须在 `validate_authority` 里执行原异步guard，并把它的同步断言与自己的断言合成到 `assert_authority_current`，覆盖下游最后一次权限等待；不复用已结束处理器的 `beforeEffect`。同步断言不得返回Promise。真实Host/Pages交错回归见 `tests/assistant-thread-reply.test.ts` 的S-18-102-02/03。

显式受理的后台执行另用 `retainBackgroundAuthority()`：只在活跃处理器内捕获本动作，固定原注册与可见性，并在异步检查后再次同步核权。可信 HTTP/MCP 入口通过 `retain_background_authority` 分开传输与可撤销授权；没有该入口钩子就仍服从原取消。原始入口钩子不交给处理器，绑定客户端同时保留父调用与自己的授权，不能用子动作的权限替换原调用。这个 guard 不延长旧 `beforeEffect`，后台执行控制由 Runtime 建立。验证：`tests/action-background-authority.test.ts`。

`registeredActionMetadata` 只读当前登记的动作声明，沿目录的同一项目与 audience 过滤，先筛后出行，不调用提供方、处理器、依赖或 Host 可用性策略；结果没有 `availability`，不代表执行许可。常规目录把原可见性检查并进同一次筛选，再给每行算可用性。取消操作的诊断可借它命名，实际动作仍经完整调度与最终授权。

登记的描述在注册时复制一次并整个冻结（`CapabilityRegistry.register`）：`descriptors()`、`descriptor()` 与目录各行（`discover`、`inspect` 的 `action`、`provider`）共用这一份，不再每读一次深拷贝一次（Goals 一家的合同就约 350 KB，目录每页、每次调用都读）。读者改不了它，写入直接抛 `TypeError`，提供方事后改自己的对象也不影响登记；要改的读者自己复制，交给第三方运行时的合同同样先复制（MCP 工具、Agent 工具参数）。回归：`tests/action-service.test.ts`。

显式后台受理的额外权限只收窄原 authority：`retainBackgroundAuthority(additionalPermissions?)` 固定原注册与权限，原 handler 的 beforeEffect 不延长；有入口 hook 时由其复核后台授权，无 hook 时保留原取消。父子 bound 身份分别检查。改这条链补跑 `tests/action-background-authority.test.ts`。

目录单轮缓存只允许同步回调，嵌套读取共享当前轮，异常退出不保留缓存；验证 `tests/action-directory-pass.test.ts`。执行生命周期与声明校验经 SDK 的公开 `/execution` 子路径引用同一实现。

## 选中资料的派发边界

选中资料的 state capture 只允许 query + subject-state 协议及同提供方、安装、项目的精确 reader/source。Kernel 自己保留三项实际注册；严格校验输出与 query 尾检之后才交出 current。current 同步读取前后复核原授权，结束 handler 不延长 beforeEffect。

已知场景的 `discoverScenes` / `usages` 可由可信 Host 传场景引用，在 availability/bindings 回调前选择；普通固定结果兼容性现读原判断及实际依赖，只有 `subject-offers` 消费者查询完整推荐目录。声明选择不保留执行资格，等待后的绑定、注册、授权及取消检查不变；舞台元数据仍走专用权限投影。回归：QEA-90/91、`tests/action-service.test.ts`、`tests/inbox-action-scenes.test.ts` 与原场景拒绝测试。

A registered action receives `execution_signal` for cooperative work such as page traversal. Caller cancellation, the declared timeout and disposal of this registration stop the caller waiting and abort that signal. A traversal must observe the signal to stop its own work. `ActionCallContext.signal` retains the caller’s credential and identity semantics. Finishing a traversal leaves the provider usable by subsequent calls.
