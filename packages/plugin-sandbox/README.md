# Generated plugin sandbox (macOS)

Migration goal: `goal-reorg-f2`. SSOT: `docs/SSOT-MATRIX.md`.

S0 execution foundation for `specs/archive/plugin-builder/work-items/agent-built-plugins/spec.md`.
This package does not install plugins, run the authoring agent, implement build gates,
or render generated interfaces. Those hosts must supply explicit grants and connected services.

```ts
const runner = await createSandboxRunner({
  bundlePath, contract,
  identity: { projectId, installationId, pluginId: contract.pluginId, namespace: 'preview' },
  grants, services,
});
try { const output = await runner.call('notes.list', input, { signal, beforeEffect }); }
finally { await runner.stop(); }
```

The bundle is one self-contained ESM file exporting `operations`, whose keys exactly
match the contract: `export const operations = { 'notes.list': async (input, sdk) => ... }`.
The host snapshots the bundle before execution. SDK calls are asynchronous; every call
must be awaited. Return values and thrown `{code,message}` errors cross a bounded JSON
channel. Declared errors retain their codes; unexpected errors use `sandbox.plugin_error`.
Trusted Host errors may carry `SandboxError.outcome = 'unknown'`. A service timeout or
an adapter reporting an uncertain external result fences subsequent effects and rejects
the operation even if plugin code catches the SDK error and returns a fallback. Worker
error JSON cannot supply this marker, and it does not carry into the next explicit call.

Contracts use a strict, bounded JSON Schema subset. Object schemas require `properties` and
`required`; an input field the operation does not declare is dropped before the worker gets it (batch 113 W1-b), and a
result still matches its schema. Arrays require `items`. Supported constraints
are enum/const, numeric ranges, string/array lengths, and string date/date-time/URI formats.
Unsupported schema keywords fail validation. Operations are explicitly `query` or `command`;
queries cannot declare storage/artifact/project-database writes or events. Every command declares `effect`
(`local_write`, or `destructive` when it deletes what the product cannot bring back) and a query declares none (batch
113 W1-d); the projected action takes that effect, nothing is read from the id. Examples require exactly one of
`output`, `outputIncludes`, or a declared `error`. The later build-gate host runs examples.

`assertProposalContract` reuses the same pure envelope/schema/example validation for saved
read-only proposals; their example arrays may be empty and their commands may leave `effect` out. It grants no execution authority:
`assertContract` and the actual runner still require behavioral examples. It does not read
a bundle, start a process or accept grants. Portable authoring also checks its own closed
field representation and the design system's actual component/binding validators.

A command with `effects.background` declares `background_job`: a local status query id, required string `id`/`input`/`state` paths, and disjoint `done`/`failed` lists from the state enums. The SDK owns validation and static action projection. Installed quick and slow runners share one background lane with the same bundle, identity, effects and services, a ten-minute operation budget and a sixty-second service budget; the lane gets no background service. The four outstanding-execution limit remains per broker. Stop closes all runners and late handles; a dead call is never replayed.

The package owns durable business job ids and records; `execution_id` is an ephemeral broker handle. Acceptance must atomically change only pending to accepted, preserving a target's earlier running or terminal write. Status after restart reports confirmed business facts: absent a terminal result or current survival evidence, show “待核对” and the last confirmed state. The platform neither invents failed records nor rolls back previously committed SQL/files/HTTP effects as a group. See `tests/security-invariants-sandbox-signed-background.test.ts` (RAC2871–2877).

On macOS, `/usr/bin/sandbox-exec` launches the same Node executable as the trusted host,
with no inherited environment. Seatbelt denies process creation, network access, and all
file writes. Read access covers only the staged bundle/worker, Node executable, macOS
runtime libraries, entropy devices, and the root directory entry required by Node startup.
A clean Node process reports the libraries dyld actually loaded. The profile allows exact
paths to regular dylib files beside Node, in its distribution's `lib` directory, or in a
Homebrew keg's `lib` directory. File metadata may be inspected. Unsupported layouts or
missing libraries fail with `sandbox.node_runtime_unavailable` and an official Node recovery
instruction before the worker starts.
Native addons are disabled. A single stdin/stdout JSON channel carries operations and SDK
requests; stderr is discarded with a byte cap. Malformed output terminates the process.
Unsupported platforms fail closed. This profile is tested with the repository's Node 24
on macOS; application packaging must verify its bundled Node against the same tests.

Limits cover admission, in-flight SDK calls, rolling call/event budgets, channel size,
V8 heap, external resident memory, operation/startup/service wall time, and total process
CPU. CPU is a process-lifetime budget, not a per-operation allocation. All active sandbox
runners share one host-wide `BatchProcessMonitor` (`src/process-monitor.ts`) that runs a
single batched `/bin/ps` poll every 200 ms while at least one runner is registered (zero
idle timers when none are active) and isolates per-runner callback faults; OS scheduling
can exceed that interval. Limits terminate the process
group, reject queued calls, abort host services and clean staged files. A new instance must
be explicitly started by the lifecycle host after a crash.

Host adapters receive a frozen identity bound to the channel, an AbortSignal and a
`beforeEffect()` guard preserving the trusted Host invocation. It never enters the worker's
JSON channel. Recheck the guard after asynchronous waits and before storage commits,
nested actions and network dispatch. Operation deadlines include admission and final
authority checks after reaching the head of the queue. Cancelling queued work does not
terminate another running operation; cancelling active work terminates its channel without
replaying an operation whose external result may be unknown. Never
derive storage scope or artifact ownership from plugin payloads. `storage.transaction`
must serialize by the complete identity, give the callback a private Map snapshot, and
atomically persist only after success while the signal is active. Broker quota checks run
inside that transaction. Artifact writes need the host artifact service's own quota and
ownership checks. Capability adapters must preserve this identity when calling other
plugins. Logical resource names map to host-approved resources; never join untrusted names
to a filesystem path. Adapters must honor cancellation before committing side effects.
Missing adapters, missing effect declarations, or omitted grants deny the call.

`materials.readLocalPage` hands the Host an address as data and gets back extracted text: the Host decides (plain HTTP to a loopback
name, never its own ports, every redirect held to the same rule) and fetches; no socket, no resolved address, no header comes back. The
`original` methods keep, read and forget the file the person handed the Host's entry, by a key the plugin chooses, never a path; a
file crosses in parts of at most 256 KiB (`materials.readOriginalRange`, each part a full Host read with the first part's `revision`
passed back so a file that changes meanwhile is refused), and the SDK's `readOriginal(key, { maxBytes })` loops over the parts. Both
effects (`materials: ['fetch_local']`, `['original']`) are declared by the operation, approved by the person, and never in a query (S-65).

`projects.exist(ids)` uses the activation's own `services.projects` client (BL-680, S-96). The operation declares `effects.projects: ["exist"]`, and both the approved effects and the current Runtime `projects:exist` grant must allow it. Only booleans for the requested ids cross; at most 200 ids, no names or project enumeration. Signed and generated app Manifests derive only this permission from the validated contract, with the full Manifest shape still checked; install means grant, so the installation holds it once installed. Revocation and stopped activations keep the shared client's refusal behavior.

`ownerFiles.stat/list/read/write` reach the files the plugin's Manifest declares (`owner_files`) through the Host's
`services.ownerFiles`, the same client the Host's own plugins get (S-64). Only those four members cross: no `rootPath`,
no writer callback. A path is a relative string of at most 512 characters; the Host's port then holds it to a declared
top-level entry and refuses `..`, absolute paths, links and special nodes. A `read` is one file of at most 256 KiB
(`null` when there is none; a larger one is refused before it is read); a `list` is at most 1000 entries; a `write` is 1 to
16 steps (`mkdir`, `write`, `replace_atomic`, `copy`, `remove`, `set_access`) with base64 bytes, each file at most 256 KiB
and the call at most 512 KiB, and runs after the call's `beforeEffect()`. The operation declares `effects.ownerFiles`
(`read`, or `read` and `write`; a query cannot write) and the person approves it. The folder is the installation's own: in a
partition, `<partition root>/plugin-files/<installation>/<store_name>/` (`personal-space/` or `projects/<project>/`). An uninstall that keeps no
data, and a reinstall that drops the data an uninstall kept, remove the installation's folder (the Host's executors, not the
plugin); an uninstall that keeps the data leaves it to the same installation id.

`projectDatabase.get/all/transaction` reach the plugin's own tables in the project's library through the
Host's `services.project_database`, adapted by `sandboxDatabase`. The broker bounds what crosses before the
adapter sees it: SQL of at most 16384 characters without NUL, at most 256 parameters that are null, finite
numbers or strings, and a transaction of 1 to 64 `{ sql, parameters }` statements. The Host's client then
checks every statement against the plugin's tables. A transaction is one Host write transaction, so a refused
statement writes none of it. BLOBs, infinities and integers past 2^53 do not cross back. The Host's refusal
codes (`plugin.project_database.*`) reach the plugin; other failures become `sandbox.database_error`.

`database.get/all/transaction` reach the plugin's own library in the partition the call runs in (`databases.partition`,
batch 109-3): `<partition root>/libraries/<store_name>.db`, the same file a built-in plugin with `databases.partition` gets as
`services.database`. The Host builds it as `services.database_statements` for the (plugin, partition) instance, with the same
bounds, killable process and refusal codes as `projectDatabase`; the partition is the instance's, never a value from the
package, so another partition's library is never reached (S-partition-isolation). A package declares `effects.projectDatabase`
or `effects.database`, not both (`sandbox.invalid_contract`). There is no library in the Home for a sandboxed app.

A statement does not run on the Host's thread (S-59). Neither SQLite driver the Host has can interrupt a statement that is
running and `Worker.terminate()` cannot stop a native call, so the Host gives a sandboxed plugin `services.project_statements`
in place of `services.project_database`: the statements run in a process of their own that the Host kills with SIGKILL when
one runs past its time (`plugin.project_database.statement_timeout`) or takes the process past its memory
(`statement_memory`); the next statement starts a fresh process. `all` is read row by row and stops at the first row past
1000 rows or 512 KiB of text and numbers: `sandbox.database_result_too_large` (page with `LIMIT` and `OFFSET`). The Host's
check refuses a recursive query (a CTE that reads itself, with or without `RECURSIVE`) with
`plugin.project_database.statement_refused`. A write transaction is all of its statements or none: a killed, cancelled or
revoked one commits nothing.

`interaction.questionHtml/cardHtml/nextStepsHtml` reach the Host's `services.interaction`, which only draws html
from what the plugin passes and writes nothing, so no effect is declared or granted for it (S-56). The broker
takes objects only: a wrong argument count, a value that is not an object, or an unknown method is
`sandbox.invalid_request`, and an option counts only when it is exactly `true`. The Host checks each shape
again before drawing; without the service the call is `sandbox.service_unavailable`.

The trusted Host can pass per-call `limits.operationTimeoutMs` and `limits.serviceTimeoutMs`
from current capability metadata. They are copied when the call enters the queue and do
not mutate process defaults or another call's policy. Values must be positive timer-safe
integers. These controls never cross worker JSON and do not change grants, CPU, memory,
queue or frequency limits. The Host revalidates the selected policy in `beforeEffect()`.

`createHttpsProxy` is the package's strict network adapter. It requires exact approved DNS
domains, HTTPS port 443, and no credentials in URLs. Every DNS answer must be public
unicast; the connection pins one checked IP while retaining the original hostname for
TLS certificate validation and SNI. It never follows redirects, uses proxy environment
variables, or performs a second DNS lookup. Request/response sizes and the entire request
duration are bounded. Responses must use identity encoding. Secret references resolve
only in the trusted host, and each secret specifies its header and permitted domains.
Responses containing the secret or common URI/JSON/base64/hex encodings are rejected.
Approved upstreams necessarily receive the injected credential: approve only trusted APIs;
the scanner cannot prove absence of every possible upstream transformation of a secret.
The generated-plugin Host currently supplies its own `installed-plugin-network.ts` adapter
for preview policy and its existing fake-IP DNS allowance. That adapter also preserves
invocation guards; its address policy is distinct from this package's strict proxy.

`HttpsProxyOptions.resolveHostname(hostname, signal)` is an optional trusted-host port;
its default remains `dns.lookup(..., {all:true, verbatim:true})`. A host using a VPN with
fake-IP DNS can inject its approved DNS-over-HTTPS resolver here. Return **all** address
and family pairs, including ordinary private answers; the proxy rejects the whole set
when any address is private, malformed, or has a mismatched family. Resolver execution
shares the request deadline and AbortSignal. Checked addresses are copied before further
awaits and the connection still pins one address. This port is never exposed to plugin
code, SDK request fields, or the plugin contract. It does not authorize new destinations.

Run after building contracts and this package:

```sh
node --import tsx --test tests/plugin-sandbox.test.ts tests/plugin-sandbox-network.test.ts
```

Tests exercise real Seatbelt process isolation, successful asynchronous SDK calls and
independent queues, unauthorized calls, storage quota, malformed/oversized IPC, deadlines,
RSS termination, and process cleanup. HTTPS transport tests mock DNS/TLS transport to
verify pinning, hostname checks, redirects and secret echoes. A real public HTTPS success
requires DNS returning public addresses. A VPN's `198.18.0.0/15` fake-IP responses are
deliberately rejected rather than weakening SSRF protection.

The optional real-network test injects Agent Host's existing safe resolver without
adding an Agent Host dependency to this package. It asserts npm's ping returns HTTP 200
with a JSON response through a checked, pinned public address. Run it explicitly:

```sh
MOLIS_SANDBOX_NETWORK_E2E=1 node --import tsx --test --test-name-pattern='real registry' tests/plugin-sandbox-network.test.ts
```

For a transparent VPN with known fake-IP DNS but no proxy environment variable, add
`MOLIS_SANDBOX_NETWORK_DOH=1` to that **test** command to explicitly configure its host
resolver's existing DoH fallback. This test-only setting still preserves ordinary private
answers and validates every resulting address; it does not change production defaults.

## 开发要求

创作台沙箱的 TypeScript SDK 只复制 `SANDBOX_SDK_CONTRACT_DECLARATIONS` 中当前类型需要的声明。固定读取协议复用动作 schema 和呈现数据形状，这些声明不带动作运行入口，开发者的代码仍走原 G1 和 G2 检查。

`platform/plugin-sandbox.ts` 要用别的合同里的类型时，不直接引那个合同的整份文件（它会带进动作目录等上百个声明，Mac 上 G2 报「Cannot find module」）：把要用的类型放进一个不再引别处的小文件（如 `platform/material-ref.ts`、`services/conversation-attachments.ts`），原合同转出它，再把这个小文件加进 `SANDBOX_SDK_CONTRACT_DECLARATIONS`。清单里的声明也不能出现 `AbortSignal`（G2 只带 ES2022 库）。两条都由 `tests/agent-built-plugins-authoring.test.ts` 的「every relative import in the SDK declarations…」在各平台核对。


- 负责：生成插件的 macOS 进程隔离与异步宿主中介（网络、存储、项目库、能力调用、经平台的服务账号发请求、读自己手上的文件），以及宿主给这次激活建出来的服务哪些经 broker 送进沙箱（`sandboxServicesFor`），和沙箱不给的服务的启动期拒绝（`assertSandboxDeclarations`）。
- 不负责：插件产品状态、模型执行、安装流程与构建门禁。
- 公开入口：`@molis-ai/molis-work-plugin-sandbox`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/plugin-sandbox`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（共享执行生命周期）、`@molis-ai/molis-work-kernel`（固定读取协议复用动作 schema 编译器）。方向：平台包只依赖 contracts/platform 与更低层平台包（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 沙箱应用包按（插件, 分区）运行，库与文件只在自己的分区（`database` 效果对应 `databases.partition`，第 109-3 批起取代 `homeDatabase`）；集成包仍是 Home 级。分区身份由宿主装配给出，不放进 worker 输入，不由包自行给出。
  - 沙箱不自带能力：宿主必须显式提供授予与已连接的服务，异步中介调用必须被等待。
  - 签名包的角色资料只接受 SDK 从已验签三字段声明派生的无权限形状，方法只接受包里写的完整方法声明（空工具）与它的正文；`assertSandboxAgentDefinition` 在启动时拒绝完整 AgentManifest、非空工具、与声明不符的方法和 Agent skills。文字作为其他 Agent 的不可信材料，不能借此调用 `agents.run`。原服务授权与生命周期检查保持。
  - 服务经 broker 进沙箱是安装信任，不是另一套权限（S-60，PG-017）：沙箱拿到的是宿主按 Manifest 与授权为这次激活建出来的同一份服务，操作声明的效果 ∩ 人批准的授权在 broker 查，宿主服务自己的检查（Manifest 权限、授权、实例是否还在跑、动作作用域、原调用者）照旧；沙箱不给的服务，Manifest 或定义一声明，启动就被拒（`sandbox.service_not_given`），`NOT_GIVEN` 表里每一行在给它的那一片里删掉。宿主的每一项服务在 `SANDBOX_SERVICE_FATE` 里都有决定（新增服务不写决定编译不过），宿主认的权限名在 local-host 的 `HOST_SERVICE_PERMISSIONS` 一处，`tests/security-invariants-sandbox-services.test.ts` 的完整性测试要求每个名字要么被给、要么被一行拒绝。
  - 查询操作不能声明存储、成果或项目库的写入，也不能发事件。签名包的三个呈现读取协议只给声明的本地读取效果，固定 schema 由同一编译器校验样例与运行时请求，普通操作继续用自己的有界 schema。回归：`tests/security-invariants-sandbox-presentation.test.ts`。
  - 本机页面与原文件（S-65）：地址只当数据交给宿主、答复只有抽出的文字；原文件只有插件自己起的键，一段至多 256 KiB，每段是一次完整的宿主读取，版本在段间带回去；两种效果都不能出现在查询里。
  - 主人文件（`ownerFiles`，S-64）：只转 `stat`、`read`、`list`、`write` 四个成员，不转 `rootPath` 与 writer 回调；路径只许相对路径，形状与大小（256 KiB 一个文件、一次 512 KiB、16 步、列 1000 项）先在 broker 一侧查；写在 `beforeEffect()` 之后；查询不能写。
  - 项目库（`projectDatabase`）与分区独立库（`database`，二者只能声明其一）：跨通道的语句先有界再交给宿主，宿主的客户端逐句对照本插件的表；一个事务在宿主一侧整个提交或整个不写；操作声明了、人也批准了才放行。语句不在宿主的线程上执行：宿主把它们交给一个自己能杀的子进程（`services.project_statements`），超时或超内存就杀进程、答带码的错误，`get` 与 `all` 的结果字节都在 SQL Worker 中检查（超限不交给宿主），`all` 另按行数停止，递归查询不开始（S-59）。子进程控制器独立限时、测总 RSS、处理宿主断线，含提交的事务总时限是 3 秒；提交在途被中断返回结果未知。
  - 读权限只覆盖暂存的 bundle/worker、Node 可执行文件与必要系统路径；CPU 是整个进程的预算。RSS 与 CPU 采样经单一宿主批量监控器 `BatchProcessMonitor`（`process-monitor.ts`，200 ms 单次 `/bin/ps`、无活跃进程零定时器、单回调故障隔离），不得退化回每插件各自起 `/bin/ps` 轮询，亦不得弱化 `S-15` 堆外 `Buffer` RSS 与返回后 CPU 死循环截断。
  - 私有存储按完整身份串行，回调拿到快照，只在成功且信号仍有效时原子落盘；适配器在提交副作用前遵守取消。
  - 一次操作发起的 SDK 服务调用，在调起这次 `call()` 当时的异步上下文里运行（`AsyncResource`），不在进程启动时的上下文里，所以宿主按调用上下文给出的东西（调用编号）跟着这次操作走；沙箱不读、不传这些值，也不依赖提供它们的包。
  - 沙箱不能直接联网，Host 必须显式装配网络适配器。`createHttpsProxy` 要求精确批准的域名、443 端口、URL 不带凭据、每个 DNS 答案必须是公网地址；fake-IP 需注入批准的 DoH 解析器。现有生成式 Host 适配器的代理策略见上文，不能把两者误写成同一实现。
- 改动后必跑：`node scripts/run-tests.mjs tests/plugin-sandbox.test.ts tests/security-invariants-sandbox-owner-files.test.ts tests/security-invariants-sandbox-local-original.test.ts tests/plugin-sandbox-network.test.ts tests/security-invariants-plugin-project-database.test.ts tests/security-invariants-sandbox-services.test.ts tests/security-invariants-sandbox-connections.test.ts tests/security-invariants-sandbox-materials.test.ts tests/security-invariants-plugin-materials.test.ts tests/security-invariants-sandbox-model.test.ts tests/security-invariants-sandbox-background.test.ts tests/security-invariants-plugin-projects.test.ts`
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../skills/molis-plugin-dev/SKILL.md)、[docs/platform/PLUGIN-PLATFORM.md](../../docs/platform/PLUGIN-PLATFORM.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
