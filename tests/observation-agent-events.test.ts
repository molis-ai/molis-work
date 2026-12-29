import assert from "node:assert/strict";
import test from "node:test";
import { observeRun, RUN_EVENT_RECORDING, type RecordedRunEvent, type RunObservationStart } from "@molis-ai/molis-work-service-agent-host/testing";
import type { ModelEvent } from "../horizontal/agent-host/node_modules/@prologue/sdk/dist/index.js";
import { agentActionToolName } from "../horizontal/agent-host/dist/adapters/prologue-action-tools.js";
import type { AgentRoundSkill, AgentRunRef, AgentRunView, AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ObservationFactInput } from "@molis-ai/molis-work-contracts/services/observation";

// OCL-01 OCL-05 OCL-06 OCL-08 (specs/observation-collection/design.md §4「各类 AI」): the event projection writes one record for
// every stage a round can report — prompt, tool, usage with the model in force, model switch, compaction, memory, guardrails,
// waiting and retry, changed files, a dispatched subagent, and the end. The runtime's own tool traffic is a pure projection here,
// so every branch is covered without a particular runtime path being the only witness.

const ref: AgentRunRef = { run_id: "run-1", session_id: "session-1" };
const skill: AgentRoundSkill = {
  ref: { source: { kind: "plugin", plugin_id: "io.example" }, skill_id: "release-notes",
    install_id: "install-1" },
  name: "Release notes", tools: [], named: true, body: "Group the notes by area.",
};
const material: AgentTextMaterial = { material_id: "m1", title: "Release notes", text: "v2: faster sync" };
const frozen: AgentRunView["frozen"] = {
  call_id: "call-1", role_id: "reader", execution: "read-only", model_id: "m1",
  prompts: [{ prompt_id: "reader.base", hash: "h4", layer: "base" }], skills: [skill], mcp_tools: [], host_tools: [], text_materials: [], budget: null,
};
const start: RunObservationStart = { task: "Summarise the release notes", prompts: [{ prompt_id: "reader.base", body: "Read carefully." }], skills: [skill], materials: [material] };
const model = { protocol: "openai-compatible", endpoint: "http://127.0.0.1/v1", model: "m1", credential_ref: "fixture" };
const usage = (tokens: number) => ({ input: { source: "reported" as const, tokens }, output: { source: "reported" as const, tokens: 2 },
  cacheRead: { source: "unknown" as const, tokens: undefined }, cacheWrite: { source: "unknown" as const, tokens: undefined },
  cost: { source: "unknown" as const, amount: undefined, currency: undefined } });

test("OCL-01 OCL-05 OCL-06 OCL-08: a round's main event path becomes its work records, with the model in force", () => {
  const facts: ObservationFactInput[] = [];
  const observer = observeRun({ record: fact => { facts.push(fact); } }, ref, frozen, start, model);
  observer.event({ type: "text-delta", text: "Ready to " });
  observer.event({ type: "reasoning-delta", text: "first think" });
  observer.event({ type: "text-delta", text: "help." });
  observer.event({ type: "prompt", role: "system", text: "You are a reader.", source: "app" });
  observer.event({ type: "tool-call", call: { id: "t1", name: "read", input: { path: "notes.md" } } });
  observer.event({ type: "tool-result", callId: "t1", name: "read", text: "the notes", outcome: "returned" });
  const sent = (model: string, sequence = 1) => ({ sequence, kind: "first", protocol: "openai-compatible", model, outcome: "completed" });
  observer.event({ type: "usage-recorded", callId: "c1", attempt: sent("m1"), receipt: usage(10) });
  observer.event({ type: "model-switched", from: { protocol: "openai-compatible", model: "m1" }, to: { protocol: "openai-compatible", model: "m2" } });
  observer.event({ type: "usage-recorded", callId: "c2", attempt: sent("m2"), receipt: usage(20) });
  observer.event({ type: "compaction-usage-recorded", callId: "c3", receipt: usage(30) });
  observer.event({ type: "compacted", replaced: 2 });
  observer.event({ type: "memory-recalled", injected: [{ id: "memory-1", version: 2 }], omitted: [], unavailable: [], retrieval: { outcome: "ready" } });
  observer.event({ type: "awaiting-approval", effectRef: { kind: "effect", id: "e1", revision: 1 }, pendingRef: { kind: "pending", id: "p1", revision: 1 }, why: "allow?" });
  observer.event({ type: "awaiting-input", pendingRef: { id: "q1" }, kind: "question", why: "answer?" });
  observer.event({ type: "retry-waiting", model: "m2", attempt: 1, waitMs: 100, retryAtMs: 1, reason: "rate-limited", why: "busy" });
  observer.event({ type: "turn-changes", turn: 1, changes: [{ path: "notes.md", byteLength: 10, digest: "digest-1", checkpointId: "checkpoint-1" }] });
  observer.event({ type: "subagent-started", session: { id: "child-session" }, run: { id: "child-run" }, character: "child" });
  observer.event({ type: "subagent-ended", session: { id: "child-session" }, run: { id: "child-run" }, state: "completed" });
  observer.event({ type: "completed" });

  const factsOf = (name: string) => facts.filter(fact => fact.fact === name);
  const line = (fact: ObservationFactInput) => `${fact.fact}:${fact.stage ?? ""}:${fact.outcome}`;
  assert.deepEqual(facts.map(line), [
    "agent.run:started:succeeded", "agent.instructions::succeeded", "agent.materials::succeeded", "agent.skill:selected:succeeded", "agent.skill:effective:succeeded",
    "agent.reply::succeeded", "agent.prompt:system:succeeded", "agent.tool:read:succeeded",
    "agent.usage:model:succeeded", "agent.model:switched:succeeded", "agent.usage:model:succeeded", "agent.usage:compaction:succeeded",
    "agent.compaction:ended:succeeded", "agent.memory:recalled:succeeded",
    "agent.waiting:approval:waiting", "agent.waiting:input:waiting", "agent.retry::waiting",
    "agent.changes::succeeded", "agent.subagent:started:succeeded", "agent.subagent:ended:succeeded", "agent.run:ended:succeeded",
  ]);
  const reply = factsOf("agent.reply")[0]!;
  assert.deepEqual(reply.evidence?.map(item => item.role), ["reply", "reasoning"], "the reply and the reasoning the model reported");
  const prompt = factsOf("agent.prompt")[0]!;
  assert.equal(prompt.detail?.source, "app");
  const tool = factsOf("agent.tool")[0]!;
  assert.deepEqual(tool.evidence?.map(item => item.ref.kind), ["content", "content"], "a runtime tool's input and result are kept as evidence");
  const uses = factsOf("agent.usage");
  assert.deepEqual(uses.map(fact => fact.conditions?.model), [{ provider: "openai-compatible", model_id: "m1" }, { provider: "openai-compatible", model_id: "m2" }, undefined],
    "each receipt is under the model it names; one that names none is under no model, not under the last one in use");
  assert.deepEqual(uses.map(fact => fact.detail?.model_call_id), ["c1", "c2", "c3"]);
  assert.equal(factsOf("agent.compaction")[0]!.detail?.replaced, 2);
  assert.deepEqual(factsOf("agent.memory")[0]!.subjects?.at(-1), { kind: "memory", id: "memory-1", version: 2 });
  assert.deepEqual(factsOf("agent.retry")[0]!.detail, { reason: "rate-limited", attempt: 1, wait_ms: 100 });
  assert.deepEqual(factsOf("agent.changes")[0]!.evidence?.map(item => item.ref), [{ kind: "owner", owner: "agent-runtime", id: "checkpoint-1", version: "digest-1" }]);
  assert.deepEqual(factsOf("agent.subagent").map(fact => [fact.stage, fact.detail?.child_run_id, fact.subjects?.at(-1)]), [
    ["started", "child-run", { kind: "agent_session", id: "child-session" }], ["ended", "child-run", { kind: "agent_session", id: "child-session" }]]);
  assert.equal(factsOf("agent.run").at(-1)!.stage, "ended");
  assert.ok(facts.every(fact => fact.work?.run_id === "run-1" && fact.subjects?.[0]?.id === "session-1"), "every record belongs to the round");
});

test("122-3 the files a turn wrote are named as the project's files, also from a worktree, and a round outside the project's folders names none", () => {
  const directories = { directories_revision: "r", default: "main", read_write: ["main", "docs"], read: [] };
  const named = (more: Partial<AgentRunView["frozen"]>) => {
    const facts: ObservationFactInput[] = [];
    observeRun({ record: fact => { facts.push(fact); } }, ref, { ...frozen, ...more }, start, model)
      .event({ type: "turn-changes", turn: 1, changes: ["guide/notes.md", "./plan.md", "../elsewhere.md"].map((path, at) => ({ path, byteLength: 1, digest: `d${at}`, checkpointId: "c" })) });
    const { subjects, detail } = facts.find(fact => fact.fact === "agent.changes")!;
    return [subjects!.slice(1), detail];
  };
  const files = (folder: string) => [{ kind: "workspace_file", id: `${folder}:guide/notes.md`, version: "d0" }, { kind: "workspace_file", id: `${folder}:plan.md`, version: "d1" }];
  assert.deepEqual(named({ directories: { ...directories, execution: { kind: "folder", workspace_id: "docs" } } }), [files("docs"), { files: 3 }]);
  assert.deepEqual(named({ directories: { ...directories, execution: { kind: "worktree", worktree_id: "w1" } } }), [files("main"), { files: 3, worktree_id: "w1" }]);
  assert.deepEqual(named({}), [[], { files: 3 }]);
});

test("OCL-08: a round's failures, cancellation, action tools and compaction variants keep their outcomes", () => {
  const facts: ObservationFactInput[] = [];
  // An action tool is known by the reference the round froze, never by its name alone: its record names the provider and capability.
  const notes = { provider_id: "fixture.notes", capability_id: "notes.record" }, tool = agentActionToolName(notes);
  const observer = observeRun({ record: fact => { facts.push(fact); } }, ref, { ...frozen, action_tools: [notes] }, start, model);
  observer.event({ type: "tool-call", call: { id: "a1", name: tool, input: { note: "x" } } });
  observer.event({ type: "tool-result", callId: "a1", name: tool, text: "recorded", outcome: "returned" });
  observer.event({ type: "tool-call", call: { id: "t2", name: "read", input: { path: "notes.md" } } });
  observer.event({ type: "tool-result", callId: "t2", name: "read", text: "denied", outcome: "failed", errorCode: "files.forbidden" });
  observer.event({ type: "compaction-skipped" });
  observer.event({ type: "compaction-failed", error: { code: "CONTEXT_COMPACTION_INVALID", safeMessage: "private words" } });
  observer.event({ type: "compaction-cancelled" });
  observer.event({ type: "compaction-usage-recorded", callId: "c3", receipt: usage(30) });
  observer.event({ type: "memory-recalled", injected: [{ id: "memory-2", version: 1 }], omitted: [], unavailable: [], retrieval: { outcome: "failed" } });
  observer.event({ type: "memory-recalled", retrieval: { outcome: "cancelled" } });
  observer.event({ type: "subagent-ended", session: { id: "child-session" }, run: { id: "child-run" }, state: "failed" });
  observer.event({ type: "subagent-ended", session: { id: "child-session-2" }, run: { id: "child-run-2" }, state: "cancelled" });
  observer.event({ type: "failed", error: { code: "agent.timeout", safeMessage: "timed out" } });
  observer.event({ type: "cancelled" });
  const factsOf = (name: string) => facts.filter(fact => fact.fact === name);
  assert.deepEqual(factsOf("agent.tool").map(fact => [fact.stage, fact.outcome, fact.evidence?.map(item => item.ref.kind)]), [
    [tool, "succeeded", ["missing", "missing"]], ["read", "failed", ["missing", "missing"]]]);
  assert.equal(factsOf("agent.tool")[0]!.evidence?.every(item => item.ref.kind === "missing" && item.ref.reason === "by_rule"), true);
  assert.equal(factsOf("agent.tool")[1]!.evidence?.every(item => item.ref.kind === "missing" && item.ref.reason === "by_rule"), true, "failed non-action tools never store raw input or result");
  assert.deepEqual([factsOf("agent.tool")[0]!.detail?.provider_id, factsOf("agent.tool")[0]!.detail?.capability_id], [notes.provider_id, notes.capability_id]);
  assert.equal(factsOf("agent.tool")[1]!.detail?.provider_id, undefined, "a runtime tool names no action");
  assert.equal(factsOf("agent.tool")[1]!.detail?.code, "files.forbidden");
  assert.deepEqual(factsOf("agent.compaction").map(fact => [fact.stage, fact.outcome]), [["ended", "no_action"], ["ended", "failed"], ["ended", "cancelled"]]);
  assert.deepEqual(factsOf("agent.compaction")[1]!.detail, { code: "CONTEXT_COMPACTION_INVALID", failure_class: "unclassified" }, "a code and its sort, never the runtime's words");
  assert.deepEqual(factsOf("agent.usage").map(fact => [fact.stage, fact.detail?.model_call_id]), [["compaction", "c3"]]);
  assert.deepEqual(factsOf("agent.memory").map(fact => fact.outcome), ["failed", "cancelled"], "a recall that failed or was cancelled is not recorded as complete");
  assert.deepEqual(factsOf("agent.subagent").map(fact => [fact.stage, fact.outcome]), [["ended", "failed"], ["ended", "cancelled"]]);
  assert.deepEqual(factsOf("agent.run").map(fact => [fact.stage, fact.outcome, fact.detail?.code]).slice(-2), [["ended", "failed", "agent.timeout"], ["ended", "cancelled", undefined]]);
});

test("RT-2 each guard stop flushes the final reply, records the guard and ends its own round once", () => {
  for (const [event, stage, outcome] of [
    [{ type: "tripped", stage: "input", rail: "prompt", why: "blocked" }, "input", "refused"],
    [{ type: "tripped", stage: "output", rail: "source", why: "failed", railFailed: true }, "output", "failed"],
  ] as const) {
    const facts: ObservationFactInput[] = [];
    const observer = observeRun({ record: fact => { facts.push(fact); } }, ref, frozen, start, model);
    observer.event({ type: "text-delta", text: "最后一段" });
    observer.event(event);
    assert.deepEqual(facts.filter(f => f.fact === "agent.guard").map(f => [f.stage, f.outcome]), [[stage, outcome]]);
    assert.equal(facts.filter(f => f.fact === "agent.reply").length, 1);
    assert.deepEqual(facts.filter(f => f.stage === "ended").map(f => [f.fact, f.outcome, f.detail]), [["agent.run", "cancelled", { reason: event.type }]]);
  }
});

test("RT-2 a noticed repeat is recorded as a guard note and does not end the round", () => {
  const facts: ObservationFactInput[] = [];
  const observer = observeRun({ record: fact => { facts.push(fact); } }, ref, frozen, start, model);
  observer.event({ type: "repeat-noticed", kind: "repeated-calls", count: 3, tool: "read" } as never);
  assert.deepEqual(facts.filter(f => f.fact === "agent.guard").map(f => [f.stage, f.outcome, f.detail]), [["repeat", "succeeded", { kind: "repeated-calls", count: 3, tool: "read" }]]);
  assert.equal(facts.filter(f => f.stage === "ended").length, 0, "the runtime only tells the model; the round goes on");
});

test("63-1: a receipt that arrives after the model changed stays with the request it belongs to", () => {
  const facts: ObservationFactInput[] = [];
  const observer = observeRun({ record: fact => { facts.push(fact); } }, ref, frozen, start, model);
  const body = new TextEncoder().encode("{}");
  observer.request({ runId: "run-1", sessionId: "session-1", callId: "c1", endpoint: "http://127.0.0.1/v1", protocol: "openai-compatible", model: "m1", body, attachments: 0,
    status: "response-observed", httpStatus: 200, ttftMs: 12, durationMs: 80, prefixHash: "p1", toolsHash: "t1", promptIncludesCache: true });
  observer.event({ type: "fallback", from: "m1", to: "m2", why: "unavailable", callId: "c2" });
  observer.event({ type: "usage-recorded", callId: "c1", receipt: usage(10) });
  observer.event({ type: "usage-recorded", callId: "c1", receipt: usage(10) });
  const failure = { code: "MODEL_HTTP_ERROR", status: 429, retryable: true, dispatched: true, unanswered: false };
  observer.event({ type: "usage-recorded", callId: "c3", attempt: { sequence: 2, kind: "retry", protocol: "openai-compatible", model: "m1", outcome: "failed", failure }, receipt: usage(0) });
  const uses = facts.filter(fact => fact.fact === "agent.usage");
  assert.deepEqual(uses.map(fact => [fact.outcome, fact.conditions?.model?.model_id, fact.detail?.attempt_kind, fact.detail?.failure_class]),
    [["succeeded", "m1", undefined, undefined], ["failed", "m1", "retry", "rate_limited"]], "a receipt reported twice is one record");
  assert.equal(uses[0]!.detail?.cache_read_tokens, undefined);
  assert.equal(uses[0]!.detail?.cache_read_tokens_source, "unknown", "what the provider did not report is said to be unknown, not zero");
  const { ttft_ms, duration_ms, http_status, prompt_prefix_hash, tools_hash, prompt_includes_cache } = facts.find(fact => fact.fact === "agent.model_request")!.detail!;
  assert.deepEqual([ttft_ms, duration_ms, http_status, prompt_prefix_hash, tools_hash, prompt_includes_cache], [12, 80, 200, "p1", "t1", true]);
  observer.request({ runId: "run-1", sessionId: "session-1", callId: "c4", endpoint: "http://127.0.0.1/v1", body, attachments: 0, status: "response-observed", httpStatus: 500 });
  assert.equal(facts.at(-1)!.outcome, "failed", "an error page is an answer, and not a success");
});

// One event of every kind the SDK can send that the table says is recorded. The type makes the list complete, as it does the table: an SDK with a
// new kind of event does not compile until it has a row there, and a row that says `recorded` needs an example here.
const pending = { kind: "pending", id: "p1", revision: 1 } as const, session = { kind: "session", id: "session-2", revision: 1 } as const, run = { kind: "run", id: "run-2", revision: 1 } as const;
const runtimeError = { code: "TOOL_TIMEOUT", safeMessage: "private words" };
const examples: { readonly [Type in RecordedRunEvent]: Record<string, unknown> } = {
  prompt: { role: "user", text: "Also check the dates", steerId: "s1", source: "person", atMs: 1 }, "text-delta": { text: "a" }, "reasoning-delta": { text: "b" },
  "tool-call": { call: { id: "t1", name: "read", input: {} } }, "tool-result": { callId: "t1", name: "read", text: "x", outcome: "returned" },
  "usage-recorded": { callId: "c1", receipt: usage(1) }, "compaction-usage-recorded": { callId: "c2", receipt: usage(1) },
  "compaction-started": { preparation: "completed" }, compacted: { replaced: 3 }, "compaction-skipped": {}, "compaction-failed": { error: runtimeError }, "compaction-cancelled": {},
  "memory-recalled": { method: "recall", segmentation: "given", injected: [], omitted: [], unavailable: [], retrieval: { receiptId: "r1", outcome: "ready", attempts: [{ algorithm: "vector", outcome: "failed", errorCode: "X" }, { algorithm: "keyword", outcome: "ready" }],
    cost: { recallerCalls: 1, recallerUsage: { inputTokens: 5 }, directoryEntries: 1, directoryEnumerations: 1, directoryTraversal: "full", metadataReads: 1, bodyReads: 1, recordsScanned: 2, candidatesExposed: 2, complete: true, elapsedMs: 9 } } },
  "memory-context": { callId: "c1", status: "response-observed", tokens: 10, budgetTokens: 20, basis: "provider-reported", references: [{ receiptId: "r1", id: "m1", version: 1 }], parts: [] },
  "context-truncated": { source: "web", chars: 900, limit: 100 }, "history-projected": { sourceRun: run, omitted: 2, reason: "unattributed-opening" },
  "steer-applied": { steerId: "s1" }, "steer-read": { steerIds: ["s1", "s2"], callId: "c1" }, "steer-withdrawn": { steerId: "s3" },
  "awaiting-approval": { effectRef: { kind: "effect", id: "e1", revision: 1 }, pendingRef: pending, why: "allow?" }, "awaiting-input": { pendingRef: pending, kind: "text", why: "answer?" },
  "pending-settled": { pendingRef: pending }, "pending-expired": { pendingRef: pending }, "pending-cancelled": { pendingRef: pending },
  "retry-waiting": { model: "m1", attempt: 1, waitMs: 1, retryAtMs: 2, reason: "rate-limited", why: "busy" }, fallback: { from: "m1", to: "m2", why: "down" },
  "model-switched": { from: { protocol: "a", model: "m1" }, to: { protocol: "a", model: "m2" } }, "model-response-repair": { reason: "output-truncated" },
  "repeat-noticed": { kind: "repeated-calls", count: 3 }, "inbound-flagged": { kind: "web", origin: "t1", rules: ["r1", "r2"] }, tripped: { stage: "input", rail: "x", why: "y", railFailed: false },
  "effect-unknown": { effectRef: { kind: "effect", id: "e1", revision: 1 }, session, rootSession: session, effectKind: "command", summary: "private words" },
  "turn-changes": { turn: 0, changes: [] }, "subagent-started": { ref: { id: "sub" }, key: "k", session, run, parentSession: session, parentRun: run },
  "subagent-ended": { ref: { id: "sub" }, state: "completed", session, run, parentSession: session, parentRun: run }, "handed-off": { from: "a", to: "b", dropped: [] },
  "objective-checked": { status: "stalled" }, "agent-control": { state: "paused" },
  "run-recovered": { atMs: 1, transcript: "durable-prefix", operations: [{ effect_id: "e1", kind: "command", summary: "private words", outcome: "unknown" }] },
  completed: {}, failed: { error: runtimeError }, cancelled: {},
};

test("63-1: every kind of event the runtime can send is recorded, or the table says why not", () => {
  const written = (type: ModelEvent["type"], event: Record<string, unknown>) => {
    const facts: ObservationFactInput[] = [];
    const observer = observeRun({ record: fact => { facts.push(fact); } }, ref, frozen, start, model), opened = facts.length;
    observer.event({ type, ...event } as never);
    // What is folded until the round goes on (a reply's text, a tool's call) is written by the next step.
    if (type === "text-delta" || type === "reasoning-delta") observer.event({ type: "completed" });
    if (type === "tool-call") observer.event({ type: "tool-result", callId: "t1", name: "read", text: "x", outcome: "returned" });
    return facts.slice(opened);
  };
  for (const [type, recording] of Object.entries(RUN_EVENT_RECORDING) as [ModelEvent["type"], (typeof RUN_EVENT_RECORDING)[ModelEvent["type"]]][]) {
    if (recording === "recorded") {
      const facts = written(type, examples[type as RecordedRunEvent]);
      assert.ok(facts.length > 0, `${type} is recorded`);
      assert.ok(!JSON.stringify(facts).includes("private words"), `${type} keeps codes, never the runtime's message (S-18)`);
      continue;
    }
    assert.match(recording.not_recorded, /^[a-z][a-z_]*$/u, `${type} says why it is not kept`);
    assert.deepEqual(written(type, { callId: "c1", receipt: usage(1), items: [], names: [], text: "x" }), [], `${type} is not kept`);
  }
  assert.deepEqual(written("steer-read", examples["steer-read"]).map(fact => fact.detail?.steer_id), ["s1", "s2"], "each supplement the reply read is its own record");
  assert.deepEqual(written("memory-context", { ...examples["memory-context"], status: "prepared" }), [], "a request only put together is not yet one that carried memory");
  const recall = written("memory-recalled", examples["memory-recalled"])[0]!;
  assert.deepEqual([recall.detail?.retrieval_attempts, recall.detail?.recaller_calls, recall.detail?.recaller_input_tokens, recall.detail?.elapsed_ms], [2, 1, 5, 9]);
});

test("63-1: gateway tool askedFor preserves MCP provider_id (# and :) and rejects whitespace/control/overlong values", () => {
  const facts: ObservationFactInput[] = [];
  const observer = observeRun({ record: fact => { facts.push(fact); } }, ref, frozen, start, model);
  const connectorProvider = "system.connectors#mcp:conn-1";
  const pluginProvider = "4195638c-0ef3-4d89-9f95-e97baad5e8c8#mcp:server-1";
  observer.event({ type: "tool-call", call: { id: "g1", name: "read-capability", input: { provider_id: connectorProvider, capability_id: "mcp.connector.conn-1.search_notes", input: {} } } });
  observer.event({ type: "tool-result", callId: "g1", name: "read-capability", text: "ok", outcome: "returned" });
  observer.event({ type: "tool-call", call: { id: "g2", name: "change-capability", input: { provider_id: pluginProvider, capability_id: "mcp.external.server-1.record_note", input: {} } } });
  observer.event({ type: "tool-result", callId: "g2", name: "change-capability", text: "denied", outcome: "failed", errorCode: "TOOL_FAILED" });
  observer.event({ type: "tool-call", call: { id: "g3", name: "read-capability", input: { provider_id: "has space#mcp:1", capability_id: "mcp.connector.1.read" } } });
  observer.event({ type: "tool-result", callId: "g3", name: "read-capability", text: "bad", outcome: "failed", errorCode: "TOOL_ARGUMENTS_INVALID" });
  observer.event({ type: "tool-call", call: { id: "g4", name: "read-capability", input: { provider_id: "ctrl\nchar#mcp:1", capability_id: "mcp.connector.1.read" } } });
  observer.event({ type: "tool-result", callId: "g4", name: "read-capability", text: "bad", outcome: "failed", errorCode: "TOOL_ARGUMENTS_INVALID" });
  observer.event({ type: "tool-call", call: { id: "g5", name: "read-capability", input: { provider_id: "a".repeat(513), capability_id: "mcp.connector.1.read" } } });
  observer.event({ type: "tool-result", callId: "g5", name: "read-capability", text: "bad", outcome: "failed", errorCode: "TOOL_ARGUMENTS_INVALID" });

  const tools = facts.filter(fact => fact.fact === "agent.tool");
  assert.deepEqual(tools.map(fact => [fact.detail?.tool_call_id, fact.detail?.provider_id, fact.detail?.capability_id]), [
    ["g1", connectorProvider, "mcp.connector.conn-1.search_notes"],
    ["g2", pluginProvider, "mcp.external.server-1.record_note"],
    ["g3", undefined, undefined],
    ["g4", undefined, undefined],
    ["g5", undefined, undefined],
  ]);
});

test("63-1: observeRun records offered_skills under the round's run_id", () => {
  const facts: ObservationFactInput[] = [];
  const offeredRef = { source: { kind: "plugin" as const, plugin_id: "io.example" }, skill_id: "triage", install_id: "install-1" };
  observeRun({ record: fact => { facts.push(fact); } }, ref, frozen, { ...start, offered_skills: [{ ref: offeredRef }] }, model);
  const offered = facts.find(fact => fact.fact === "agent.skill" && fact.stage === "offered");
  assert.ok(offered, "offered skill fact emitted at round start");
  assert.equal(offered.work?.run_id, "run-1");
  assert.deepEqual(offered.subjects, [{ kind: "agent_session", id: "session-1" }, { kind: "skill", id: "io.example/triage" }]);
  assert.equal(offered.detail?.count, 1);
});
