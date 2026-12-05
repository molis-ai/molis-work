# R 线 113-7 交接状态（2026-11-30，main = b483d6369）

开着的 PR：无。7 个分支都已推到上游（只推分支、没开 PR），全部基于 b483d6369，merge 不 rebase。动没动 Rust 一栏指分支里是否改了 crates/。

| 刀 | 分支 | 头 | 做到哪 | 评审 | 未修 / 下一步 | Rust |
|---|---|---|---|---|---|---|
| R4-08 工作区放宽 | r5/workspace-relax | 2b93eeb9c | 功能 + 两轮评审修正已提交（头为 WIP 标记） | 第 2 轮：H1 大小写绕过存储守卫、M1 rm 祖先删 store、M2 正则 ReDoS、M3 watch 发 store 事件——**均已修**；L1/L3/L4 已修 | L2（摄入跳过超限文件不留痕）未修：要么给 IndexBuild 加 skipped 字段（改 Work 可见类型）、要么开发期诊断，需定；修正后**全量 quality 未跑**（上次全量在 c7afc7ede：TS 全过，Rust 一条 command_path::background_and_interactive_share_the_same_rule 偶发 3 s 超时、单跑 3 次过）。下一步：全量 quality → 第 3 轮短评审（只看 2b93eeb9c）→ PR | 是 |
| R4-06 效果策略小项 E-01/E-03/E-06 | r5/effect-policy-items | 85094f475 | 功能 + 评审修正全部完成（非 WIP） | 评审 M1（MCP 征求「其他」丢答）、M2（datetime 混偏移误判）已修；L1/L4/L6 已修；追加「read 效果基础设施失败一律 failed、不进对账、树停写过滤 read」已做 | 修正后**全量 quality 被叫停未跑完**（上次全量 cfbc15337 过）。待统筹裁：双重失败时抛动作自己的码而非存储码（码集合不变，换包说明 B7 写明）；read 执行器抛 EFFECT_RECONCILE_REQUIRED 时状态 failed 但仍抛该码。L2/L3 不做。下一步：全量 quality → 短评审修正部分 → PR。合并顺序：动了 R4-08 文件 1 行，R4-08 先合 | 否 |
| R4-18 ui-control / 测试替身 | r5/ui-control-testing | c386c643e（WIP） | 功能完成；评审修正做了大半 | 评审 H1（等人批期间换 origin 绕过「别看」）、H2（`#route` 哈希路由被当同页）——**代码已修、测试已加**；L1/L2/L3 已修；L6 代码已修 | 未完：H2 文档（ui-control README、observe-act.md ~96 行、换包说明 B3 仍写锚点放宽）；L5 文档（observe-act.md:114、computer-use.md:19，及「等人不计时只在传 clockMs 时成立」）；L6 PUT 测试（放 memory-host-network-parity.live 两台都跑）；全量 quality 未跑。下一步：补完 → 全量 → 短评审 → PR | 否 |
| R4-12b 任务板 / 调度 | r5/taskboard-schedule | 40d86f87b（WIP） | 功能完成；评审修正部分完成 | 评审 **H1**（driveBoard 记结果可把 needs-reconciliation 改写成 failed → 可被 retry 重放，底线 #3）：代码已改为带 expectedVersion 的条件写 + 冲突重读，**回归测试未写**、换包说明 B.10 未改；**M1**（claim 窗口里节点被改派给别的角色不被拒，C-11）：**未修**（计划：openCollaborationAttempt 同步核 holder 并以 scope:{node,generation} 交给 beginAttempt）；L1 未修；L2 加了 ScheduleRun.discarded? 但快照/换包说明/测试未补（**public-api 检查此刻会红**）；L3 代码改了缺测试 | 下一步：补 H1 回归测试（见下方复现 B）、修 M1、L1、补 L2 快照与 C 节、L3 测试 → 全量 → 短评审 → PR。冲突预警：subagent-placement.ts ~116 行与 R4-11 同区 | 否 |
| R4-16 资源 / 来源 / 媒体类型 | r5/resource-source | 8db93c081 | 功能完成、全量 quality 过 | 评审（交接提前收尾）：无高、中。byteLength 改可选只出现在入参，不破坏 Work。低：L1 maxOpenStages 64×8 MiB 暂存内存不计总容量；L2 网搜 GET 端点带 `#` 时 query 被吞（用 new URL + searchParams）；L3 测试 key 为假值 | 评审**未查完**：PL-23 排队/取消零写入、PL-32 purge 先撤后清窗口 / 多词打分 / 截断标记、PL-33 分窗窗数上限与预算、旧代码失败核验、文档。下一步：补查这几项（可再派一次短评审）→ 修低项 → PR | 否 |
| R4-04 只读工具并发 / 头尾截断 / 图片 mediaType / run-script | r5/tool-concurrency | d84f123bd | 四项全部完成（非 WIP） | **未评审** | 全量 quality 被叫停在 Rust 阶段（TS 431 文件 / 5641 测试全过，consumer 过；Rust 文件没改）。待裁：并发宽度夹紧诊断复用 `tool-timeout-clamped`；`intoWaves`/`lockOn` 公开但内置已不用、`TOOL_PARALLEL_LIMIT`/`CODE_MODE_RESULT_TOO_LARGE` 留码不再产生（下一接口窗口删）；`image.mediaType` 放宽为统筹已批例外，主换包清单已加例外行。下一步：全量 → 评审 → PR。R4-18 的「模型 surface-observe 命中 ask 能问」要在 R4-04 合入后改 tool/core/invoke.ts | 否 |
| R4-20 流式先推后存 / run-blocks / 模型超时 180 s | r5/streaming-append | e6fe0bdf8 | 全部完成，全量 quality EXIT 0 | **未评审** | 待统筹点头：session 合同「保存成功后才发布」改为按边界类 / 流式类分说（已写好，边界事件逐个点名）；块接不上只读到断口、不经 onLedgerFailure 报（与设计便条第四节不同）；块大小 / 并块时机为内部常量未进 config；最坏超时一目标 < 360 s（原 < 120 s），Agent 另有 15 分钟墙钟。Tauri 真机未跑，Node 子进程强杀已跑。下一步：评审 → PR | 否 |

## 剩余排程（未开写）
- Wave 3：R4-19（官方默认件，只新增可选导出）→ R4-09（装配 / MCP / 探测 / 配置；不改 guardrailOnError 默认、记 not-done；MCP 工具登记读 config.tool.maxTimeoutMs）；并行 R4-11（子代理登记 / 恢复）、R4-12a（队列 / 后台 / 等待）。
- Wave 4：R4-10（坏行隔离 / 恢复），在 R4-11、R4-12a 之后。
- 测试归拢 1–2 个 PR。
- 文档收尾（合入 = 上游全部做完，然后把最终 main 提交交统筹问用户换包）。

## 已分派给后续刀的遗留
- 给 R4-09：QUESTIONNAIRE_LIMITS 可配（config.tool）；observationTtlMs 是否从 surfaces.limits 挪进 config；**config.source 从未传给 createSourceRegistry（装配 bug），ingestSourceFrom 每文件一整块，超 4000 字文件被隔离不可检索**；MCP 工具登记读 config.tool.maxTimeoutMs；guardrailOnError 默认不改记 not-done。
- R4-04 合入后的尾巴：模型 surface-observe 命中 ask 也能问（tool/core/invoke.ts 只读路径带 gate + surface-observe `subjectOf: namedByOwner`）。
- 后续刀 / not-done：ask-user 工具入参解析仍拒未知字段与形状错字段（R4-03 的文件，按 §3.5.1 宜宽容丢弃）；默认 onFailure（要改模型工具 schema）；assess() 抖动升 destructive 保留不改；JPEG/WebP 截图不缩。
- 文档收尾要带：#198 低项（session-create 工具说明、behaviour-tail.md D、hand-off drop 不过滤历史）；#199 errors-exports.md A2 两句；#200 低项（model-session-tree.md B4/D、session-tree record 先进程后落盘的取舍）；agent-loop-defaults.md B（maxTurns 8→20、护栏超时 5→30 s，App 传了值不受影响）；把 #199 合入提交 909b992a4 记进换包总表；各刀分片换包说明并入总表。
- 下一批接口窗口候选：删 GUARDRAIL_FAILED、SOURCE_LIMIT_EXCEEDED、TOOL_PARALLEL_LIMIT、CODE_MODE_RESULT_TOO_LARGE；删公开但不用的 intoWaves / lockOn；轮次用尽改 AGENT_BUDGET_EXCEEDED；「护栏被跳过」专门信号；AGENTS.md §3.7.1 warn-and-continue 措辞对齐。

## 只在这台机器上的东西
- 7 个子代理工作树（<仓库>/.claude/worktrees/agent-*）：都已提交并推送，工作区干净，可以丢。
- 共享便条目录（side-session-notes/…）：r-line-113-7-mapping.md（全部裁决与遗留，本文已摘要）、r-line-R4-04-design.md、r-line-R4-20-design.md（设计便条，内容已落进各自分支的换包说明与模块合同）、r-line-writer-brief.md（写手规则模板）、r-line-113-7-remaining.md（旧排程）、r-line-module-relax-audit.md（逐模块松绑审计，40 KB）。
- scratchpad：PR 正文草稿 pr-*.md（已开 PR 的都在 GitHub 上）、两个评审复现测试（下附）、scan.sh（推送前密钥 / 本机路径扫描）、runq.sh、各次 quality 日志。
- 本 R 线主会话：上一节「重启会话让 autoCompactWindow 生效」作废（换机器后新会话自然读到 .claude/settings.json）。

## 复现 A：R4-18 H1（等人批期间换 origin）scratchpad/race.test.ts
```ts
import { expect, it } from "vitest";
import { createRuntime, type Effect, type ClockReading, type UiSurface } from "../src/index.js";
import { createUiControl } from "../src/experimental.js";
import { createMemoryHost } from "../src/testing/api/index.js";
it("navigation during approval wait captures a denied origin", async () => {
  let origin = "https://example.com"; let looks: string[] = [];
  const s: UiSurface = { kind: "browser", identity: async () => origin + "/x", scope: async () => origin,
    observe: async () => { looks.push(origin); return new TextEncoder().encode("secret of " + origin); },
    perform: async () => undefined, close: async () => undefined };
  const runtime = await createRuntime({ app: { appId: "prologue.harness", appVersion: "0.1.0" }, host: createMemoryHost(), rules: [
    { source: "user", effect: "allow", match: { what: "surface" } },
    { source: "user", effect: "ask", match: { what: "surface", scope: "https://example.com", action: "observe" } },
    { source: "user", effect: "deny", match: { what: "surface", scope: "https://bank.example", action: "observe" } },
  ] as any });
  let ids = 0;
  const control = createUiControl({ chain: runtime.effects, store: runtime.resources, newId: () => "r-" + (ids += 1), screenshots: "allow-raw" });
  const now = await runtime.readClock();
  const t = control.attach(s);
  const gate = { awaitApproval: async (effect: Effect, n: ClockReading) => {
    origin = "https://bank.example"; // tab navigates while human thinks
    await runtime.effects.pendings.answer(effect.pending!.ref, { kind: "effect-approval", answer: "allow" }, n);
    return runtime.effects.whenSettled(effect.ref, n);
  } };
  let err: unknown;
  try { const seen = await control.observe({ targetRef: t.ref, kind: "dom", nowMs: 0, now, gate });
    console.log("STORED:", new TextDecoder().decode(runtime.resources.read(seen.body, 0).bytes)); } catch (e) { err = e; console.log("ERR", (e as any).code); }
  expect({ looks, err: (err as any)?.code }).toEqual({});
  await runtime.shutdown();
});
```

## 复现 B：R4-12b H1（driveBoard 改写 needs-reconciliation）scratchpad/probe/tbprobe.test.ts
```ts
import { it } from "vitest";
import { createTaskBoardStore, driveBoard } from "../src/index.js";
const log = (...a: unknown[]) => { process.stderr.write("[" + JSON.stringify(a) + "\n"); };
const slow = () => ({ put: () => new Promise((r) => setTimeout(r, 5)), list: async () => [] });

it("race", async () => {
  let n = 0;
  const boards = createTaskBoardStore(() => `b${++n}`, slow() as never);
  const board = await boards.admit({ nodes: [{ id: "a", title: "a", dependsOn: [], onFailure: "fail-dependents" }] });
  const res = await driveBoard({ boards, ref: board.ref,
    dispatch: async (node) => { void boards.transition({ ref: board.ref, nodeId: node.id, to: "needs-reconciliation" }); return { state: "failed" }; } });
  log("final", res.board.nodes.map((x) => x.state));
});
it("cancel", async () => {
  let n = 0;
  const boards = createTaskBoardStore(() => `c${++n}`);
  const board = await boards.admit({ nodes: ["a","b","c","d"].map((id) => ({ id, title: id, dependsOn: [], onFailure: "fail-dependents" as const })) });
  let stop = false; const started: string[] = [];
  const res = await driveBoard({ boards, ref: board.ref, limits: { maxInFlight: 2, maxDispatches: 10 }, cancelled: () => stop,
    dispatch: async (node) => { started.push(node.id); stop = true; await new Promise((r) => setTimeout(r, 5)); return { state: "succeeded" }; } });
  log("cancel", started, res.stoppedBecause, res.board.nodes.map((x) => x.state));
});
it("budget", async () => {
  let n = 0;
  const boards = createTaskBoardStore(() => `d${++n}`);
  const board = await boards.admit({ nodes: ["a","b","c","d","e"].map((id) => ({ id, title: id, dependsOn: [], onFailure: "fail-dependents" as const })) });
  let max = 0, cur = 0;
  const res = await driveBoard({ boards, ref: board.ref, limits: { maxInFlight: 2, maxDispatches: 3 },
    dispatch: async () => { cur++; max = Math.max(max, cur); await new Promise((r) => setTimeout(r, 1)); cur--; return { state: "succeeded" }; } });
  log("budget", res.dispatched, res.stoppedBecause, max);
});
it("error-wait", async () => {
  let n = 0;
  const boards = createTaskBoardStore(() => `e${++n}`);
  const board = await boards.admit({ nodes: ["a","b"].map((id) => ({ id, title: id, dependsOn: [], onFailure: "fail-dependents" as const })) });
  let first = true;
  const res = await driveBoard({ boards, ref: board.ref, limits: { maxInFlight: 2, maxDispatches: 10 },
    dispatch: async (node) => {
      if (first) { first = false; await boards.cancel?.({ ref: board.ref } as never).catch(() => undefined); }
      await new Promise((r) => setTimeout(r, 3)); return { state: "succeeded" }; } }).catch((e) => ({ err: String(e) }));
  log("errwait", res, boards.get(board.ref).nodes.map((x) => x.state));
});
```
