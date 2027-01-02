// PA-22: base SDK adoption behavior and retained review/budget boundaries.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { chinesePagePacks, pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";
import { agentHostNoticeText, checkName, cutAtSpace } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type PrologueUsageReceipt, savedAgentHistoryView } from "@molis-ai/molis-work-service-agent-host";
import { createPrologueSavedHistory } from "../horizontal/agent-host/dist/adapters/prologue-recovery.js";
import { confirmedSteps } from "../horizontal/agent-host/dist/adapters/prologue-unknown-writes.js";
import {
  applyRunEvent,
  closeInterruptedPrologueStream,
  emptyPrologueStreamState,
  prologuePhaseOf,
  settleProloguePending,
  type PrologueEvent,
  type PrologueStreamState,
} from "@molis-ai/molis-work-service-agent-host/testing";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";

const { buildExport, createPrologueError } = await import(createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url)).resolve("@prologue/sdk")) as { buildExport(input: object): { runs: object[] }; createPrologueError(code: string, message: string): Error };
const AT = "2026-09-19T00:00:00.000Z";

test("SAI-03/07: peer results remain notices while person input remains a user message", () => {
  const state = emptyPrologueStreamState();
  apply(state, { type: "prompt", role: "user", source: "peer", text: "Child result and original reference." },
    { type: "prompt", role: "user", source: "person", text: "My supplement.", steerId: "person-input" });
  assert.deepEqual(state.turns.map(turn => [turn.kind, turn.text]), [["notice", "Child result and original reference."], ["user", "My supplement."]]);
  apply(state, { type: "prompt", role: "user", source: "peer", text: "", notice: "subagent-input" });
  assert.deepEqual([state.turns.at(-1)?.kind, state.turns.at(-1)?.text, state.turns.at(-1)?.notice], ["notice", "", "subagent-input"]);
});

// Decision 97: the run view keeps what the runtime reported about a recovered round or held-back history, and every page words it from
// `common.agent.*` in its own language, so the Host writes no Chinese (or any language) into the turn.
test("a recovered round and held-back history are Host notices with facts, worded by pages in each language", () => {
  const state = emptyPrologueStreamState();
  apply(state, { type: "run-recovered", atMs: 0, transcript: "durable-prefix", operations: [
    { summary: "edit cart.mjs", outcome: "completed" }, { summary: "pnpm test", outcome: "failed" },
    { summary: "rm build", outcome: "not-dispatched" }, { summary: "git push", outcome: "unknown" }] },
  { type: "history-projected", sourceRun: { kind: "run", id: "older", revision: 1 }, omitted: 3, reason: "unattributed-opening" });
  const [recovered, history] = state.turns;
  assert.deepEqual([recovered?.kind, recovered?.text, recovered?.notice, history?.kind, history?.text, history?.notice],
    ["notice", "", "recovered", "notice", "", "history-omitted"]);
  assert.deepEqual(recovered?.recovered?.operations.map(operation => operation.outcome), ["completed", "failed", "not-dispatched", "unknown"]);
  assert.deepEqual(history?.history, { omitted: 3 });
  for (const locale of ["zh", "en", "ja"]) {
    const read = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
    const lines = agentHostNoticeText(recovered!, read)!.split("\n");
    assert.equal(lines.length, 5, locale);
    assert.ok(lines.slice(1).every((line, index) => line.includes(["edit cart.mjs", "pnpm test", "rm build", "git push"][index]!)), locale);
    assert.ok(agentHostNoticeText(history!, read)!.includes("3"), locale);
  }
  const zh = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  assert.equal(agentHostNoticeText(recovered!, zh)!.split("\n")[1], "已执行：edit cart.mjs");
});

test("supplements retain user wording and distinguish receipt, context inclusion and the end of the round before a read", () => {
  const state = emptyPrologueStreamState();
  apply(state, { type: "prompt", role: "user", text: "保留测试", steerId: "steer-1" },
    { type: "prompt", role: "user", text: "只看当前文件", steerId: "steer-2" });
  const received = state.turns[0];
  assert.deepEqual(received?.steer, { id: "steer-1", state: "received", source: "person" }, "a prompt without an acceptance timestamp does not invent one");
  apply(state, { type: "steer-applied", steerId: "steer-1" }, { type: "cancelled" });
  // Neither was read before the round was cancelled: both are unread, whether the context took it or not (specs/ai-input-receipts D17).
  assert.deepEqual(state.turns.map(turn => [turn.text, turn.steer?.state]), [["保留测试", "unread"], ["只看当前文件", "unread"]]);
  assert.equal(received?.steer?.state, "received", "later projection must not rewrite a prior view");
  assert.equal(state.unknown_frames, 0);
});

test("a child Agent is one step from its start to its end, and an earlier view keeps the step as it was", () => {
  const state = emptyPrologueStreamState();
  const refs = { session: { kind: "session", id: "child-s", revision: 1 }, run: { kind: "run", id: "child-r", revision: 1 },
    parentSession: { kind: "session", id: "s", revision: 1 }, parentRun: { kind: "run", id: "r", revision: 1 } };
  const started = (id: string) => ({ type: "subagent-started", ref: { kind: "subagent", id, revision: 1 }, key: id, character: "reviewer", ...refs }) as PrologueEvent;
  const ended = (id: string, outcome: string) => ({ type: "subagent-ended", ref: { kind: "subagent", id, revision: 1 }, state: outcome, ...refs }) as PrologueEvent;
  apply(state, started("a"), started("b"), started("a"));
  const before = state.activity[0];
  apply(state, ended("a", "completed"), ended("b", "cancelled"));
  assert.deepEqual(state.activity.map(step => [step.call_id, step.name, step.target, step.state, step.error_code]),
    [["subagent-a", "subagent", "reviewer", "completed", undefined], ["subagent-b", "subagent", "reviewer", "failed", "CANCELLED"]]);
  assert.equal(before?.state, "started", "the step a view already holds is replaced, not changed");
  apply(state, started("c"), ended("c", "failed"));
  assert.equal(state.activity.at(-1)?.state, "failed");
  assert.equal(state.activity.at(-1)?.error_code, undefined);
  assert.ok([before, ...state.activity].every(item => !item?.summary), "the reader supplies words from state and code");
  apply(state, { type: "tool-call", call: { id: "subagent-d", name: "read" } }, started("d"), ended("d", "completed"));
  assert.deepEqual(state.activity.slice(-2).map(item => [item.name, item.state]), [["read", "started"], ["subagent", "completed"]],
    "a child with the same projected id cannot settle a separate read");
  assert.equal(state.unknown_frames, 0);
});

test("CUI-02: parallel drafts can be discarded independently and an output sample cannot open or settle a command", () => {
  const state = emptyPrologueStreamState();
  const tool = { type: "tool-generation", modelCallId: "m", name: "read", phase: "started", bytes: 0 };
  apply(state, { ...tool, index: 0 }, { ...tool, index: 1 });
  const first = state.tool_previews;
  apply(state, { ...tool, index: 0, phase: "receiving", bytes: 5 }, { ...tool, index: 1, phase: "discarded" });
  assert.deepEqual(first?.map(item => item.bytes), [0, 0]);
  assert.deepEqual(state.tool_previews?.map(item => [item.index, item.bytes]), [[0, 5]]);
  const sample = { type: "command-progress", callId: "c", commandId: "cmd", phase: "running", bytes: 42, tail: ["line"] };
  apply(state, sample);
  assert.ok(!("command_preview" in state));
  assert.equal(state.activity.length, 0);
  apply(state, { type: "tool-call", call: { id: "c", name: "run-command" } }, sample);
  assert.equal(state.command_preview?.bytes, 42);
  apply(state, { ...sample, phase: "finished" });
  assert.equal(state.command_preview, undefined);
  assert.equal(state.activity[0]?.state, "started");
  assert.deepEqual(state.command_calls, []);
  assert.equal(state.unknown_frames, 0);
});

function apply(state: PrologueStreamState, ...events: PrologueEvent[]): void {
  for (const event of events) applyRunEvent(state, event, AT);
}

function receipt(source: "reported" | "estimated"): PrologueUsageReceipt {
  return {
    input: { tokens: 1200, source },
    output: { tokens: 340, source },
    cacheRead: { tokens: 800, source },
    cacheWrite: { tokens: 0, source },
    cost: { source: "reported", amount: 0.019, currency: "USD" },
  };
}

test("streamed text becomes one assistant turn, closed by the next structural event", () => {
  const state = emptyPrologueStreamState();
  apply(
    state,
    { type: "prompt", role: "user", text: "看看登录为什么卡" },
    { type: "text-delta", text: "我先" },
    { type: "text-delta", text: "读一下登录相关文件。" },
    { type: "tool-call", call: { id: "call-1", name: "read", input: { path: "src/login.ts" } } },
  );

  assert.deepEqual(state.turns.map((turn) => [turn.kind, turn.text]), [
    ["user", "看看登录为什么卡"],
    ["assistant", "我先读一下登录相关文件。"],
  ]);
  assert.deepEqual(state.activity.map((entry) => [entry.name, entry.target, entry.state]), [
    ["read", "src/login.ts", "started"],
  ]);
  assert.equal(state.streaming, "", "结构性事件到来时要把流式文本收成一轮");
});

test("推理作为活动出现，按原顺序与正文、工具调用分开，且不进入模型说过的话", () => {
  const state = emptyPrologueStreamState();
  apply(state,
    { type: "prompt", role: "user", text: "修一下登录" },
    { type: "reasoning-delta", text: "先确认登录入口，" },
    { type: "reasoning-delta", text: "再看会话校验。" },
  );
  assert.deepEqual(state.activity.map(entry => [entry.name, entry.state, entry.output]), [["reasoning", "started", "先确认登录入口，再看会话校验。"]],
    "推理进行中是一条正在进行的活动");
  apply(state,
    { type: "text-delta", text: "我先读登录文件。" },
    { type: "reasoning-delta", text: "入口在 src/login.ts。" },
    { type: "tool-call", call: { id: "call-1", name: "read", input: { path: "src/login.ts" } } },
  );
  assert.deepEqual(state.turns.map(turn => [turn.kind, turn.text]), [["user", "修一下登录"], ["assistant", "我先读登录文件。"]], "推理不拼进正文");
  assert.deepEqual(state.activity.map(entry => [entry.name, entry.state]), [["reasoning", "completed"], ["reasoning", "completed"], ["read", "started"]]);
  const order = [...state.turns.map(turn => [turn.sequence, turn.kind]), ...state.activity.map(entry => [entry.sequence, entry.name])]
    .sort((a, b) => Number(a[0]) - Number(b[0])).map(entry => entry[1]);
  assert.deepEqual(order, ["user", "reasoning", "assistant", "reasoning", "read"], "推理、正文和工具保持出现顺序");
  apply(state, { type: "reasoning-delta", text: "x".repeat(20_000) }, { type: "completed" });
  const long = state.activity.at(-1)!;
  assert.equal(long.output!.length, 16_384); assert.equal(long.output_truncated, true); assert.equal(long.state, "completed", "结束时推理随之收尾");
});

/** A round as its device exports it: the events, and beside them what the events cannot say. */
const savedRound = (events: object[], round: object = {}) => {
  const portable = buildExport({ sessionId: "s", runs: [{ runId: "r", events }] });
  return savedAgentHistoryView(JSON.stringify({ ...portable, runs: portable.runs.map(run => ({ ...run, round: { started_at: AT, materials: [], ...round } })) })).runs[0]!;
};

test("CUI-26: one confirmation survives a delegated call timing out, even if both the person and the board recorded it", async () => {
  const call = { id: "take-back", name: "stop-delegated-work", input: { work_id: "part" } };
  const events = [{ type: "tool-call", call }, { type: "failed", error: createPrologueError("RUN_INTERRUPTED", "Time limit reached") }];
  const said = { call_id: call.id, settled: { outcome: "failed" as const, at: AT } };
  const board = async () => [{ call_id: call.id, settled: { ...said.settled, by: "board" as const } }];
  assert.deepEqual(await confirmedSteps(events, [], board), await board(), "no result or preview event is needed");
  const settled_steps = await confirmedSteps(events, [said], board);
  assert.deepEqual(settled_steps, [said]);
  assert.equal(savedRound(events).activity[0]?.state, "unknown");
  assert.deepEqual(savedRound(events, { settled_steps }).activity[0]?.settled, said.settled);
  assert.deepEqual(await confirmedSteps(events, [{ ...said, settled: { ...said.settled, outcome: "completed" } }], board), []);
  assert.deepEqual(await confirmedSteps([{ type: "text-delta" }], [], async () => assert.fail("no delegated calls")), []);
});

test("CUI-26: only a successful file change replaces the preview with its path, live and in saved history", () => {
  const start = "project/subfolder/".repeat(14), path = start + "updated.ts";
  const events: PrologueEvent[] = [
    { type: "tool-call", call: { id: "a", name: "edit", input: { path, new_string: "private content" } } },
    { type: "tool-call", call: { id: "b", name: "write", input: { path: start + "refused.ts" } } },
    { type: "tool-result", callId: "a", name: "edit", outcome: "returned", text: "" },
    { type: "tool-result", callId: "b", name: "write", outcome: "failed", deniedBy: "person", errorCode: "EFFECT_NOT_AUTHORIZED", text: "" },
    { type: "completed" },
  ];
  const live = emptyPrologueStreamState();
  apply(live, ...events.slice(0, 2));
  const preview = live.activity[0]!;
  apply(live, ...events.slice(2));
  assert.ok(preview.target.endsWith("…"));
  for (const { activity } of [live, savedRound(events)]) {
    assert.deepEqual(activity.map(item => [item.state, item.target]), [["completed", path], ["failed", preview.target]]);
    assert.ok(!JSON.stringify(activity).includes("private content"));
  }
});

test("CUI-26: a completed run with no change receipt distinguishes an unchanged file from an unobserved write", () => {
  const events = [
    { type: "tool-call", call: { id: "w", name: "write", input: { path: "a.ts" } } },
    { type: "tool-result", callId: "w", name: "write", outcome: "returned", text: "" },
  ];
  assert.deepEqual(savedRound([...events, { type: "completed" }]).turn_changes, []);
  assert.equal(savedRound([{ type: "completed" }]).turn_changes, undefined);
  assert.deepEqual(savedRound([...events, { type: "turn-changes", turn: 0, changes: [
    { path: "a.ts", byteLength: 4, digest: "abc", checkpointId: "c" },
  ] }, { type: "completed" }]).turn_changes?.flatMap(turn => turn.files.map(file => file.path)), ["a.ts"]);
});

test("CUI-26: a long write target uses the same redaction on screen and in saved history", () => {
  const tail = "ghp_" + "a".repeat(36), path = "project/subfolder/".repeat(14) + tail + ".ts";
  const events: PrologueEvent[] = [
    { type: "tool-call", call: { id: "a", name: "write", input: { path } } },
    { type: "tool-result", callId: "a", name: "write", outcome: "returned", text: "" },
    { type: "completed" },
  ];
  const live = emptyPrologueStreamState();
  apply(live, ...events);
  const target = live.activity[0]!.target;
  assert.ok(!target.includes(tail));
  assert.equal(target, savedRound(events).activity[0]!.target);
});

test("115-7: what a long command is listed by has no part of a key at its cut, for the page hands it on to the next round (C-02)", () => {
  const target = (input: object) => { const state = emptyPrologueStreamState(); apply(state, { type: "tool-call", call: { id: "c", name: "run-command", input } } as PrologueEvent); return state.activity[0]!.target; };
  const words = "check ".repeat(29), long = (rest: string) => target({ executable: words + rest });
  assert.match(long(`https://me:${"hunter2".repeat(3)}@example.test/`), /check …$/u);
  const path = `/Users/someone/${"deep/".repeat(60)}a.ts`;
  assert.match(long(path), /^.{200}…$/u, "a path is cut where it always was: what is left of it still reads as one");
});

test("CUI-26: a saved copy can distinguish two files with one safe name and a later edit of the first", () => {
  const paths = ["src/sk-settings.ts", "src/sk-checkout.ts", "src/sk-settings.ts"];
  const events = [...paths.map((path, turn) => ({ type: "turn-changes", turn,
    changes: [{ path, byteLength: turn + 1, digest: String(turn), checkpointId: "c" + turn }] })), { type: "completed" }];
  const files = savedRound(events, { file_numbers: [0, 1, 0] }).turn_changes!.flatMap(turn => turn.files);
  assert.equal(new Set(files.map(file => file.path)).size, 1);
  assert.notEqual(files[0]!.file_number, files[1]!.file_number);
  assert.equal(files[0]!.file_number, files[2]!.file_number);
  for (const file_numbers of [[0], [0, -1, 0], [0, "other", 0]]) {
    assert.throws(() => savedRound(events, { file_numbers }), { code: "agent.history_invalid" });
  }
});

test("115-7: a saved copy whose notes, or what stood before its round, are not what was written is refused", () => {
  const told = (item: unknown) => ({ told: { s: { kind: "unsettled", items: [item] } } }), check = { what: "check", check_id: "types", name: "Types", state: "failed" };
  assert.doesNotThrow(() => savedRound([{ type: "completed" }], { ...told(check), before: { changed: true, commands: { c: "own" } }, cut_off: ["c"] }));
  for (const wrong of [told({ ...check, state: "bogus" }), told({ what: "command", command: "x", end: "bogus" }), told(null), { told: { s: { kind: "macro", changes: [] } } }, { before: { commands: { c: "mine" } } }, { before: null }, { cut_off: [1] }]) assert.throws(() => savedRound([{ type: "completed" }], wrong), { code: "agent.history_invalid" }, JSON.stringify(wrong));
});

/** What another device gets of a round with these events. */
async function savedCopy(rawEvents: readonly object[], checks?: object): Promise<string> {
  const owner = { project_id: "p", plugin_id: "coding", actor_id: "person" };
  const sessionRef = { kind: "session" as const, id: "s1", revision: 1 };
  const savedIndex = {
    schema: 1, ref: sessionRef, title: "Test", owner: { ...owner, install_id: "i1" },
    attempts: [{ started_at: AT, task: "fix", run_id: "r1", frozen: { role_id: "builder", execution: "operate", model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null }, ...(checks ? { checks } : {}) }],
  };
  const fakeRuntime = {
    listOpenWork: async () => ({ items: [], unavailable: [] }),
    sessions: {
      open: async () => ({
        exportPackage: async () => buildExport({ sessionId: "s1", runs: [{ runId: "r1", events: rawEvents as never }] }),
        replay: async () => rawEvents,
        terminalRuns: async () => [{ kind: "run", id: "r1", revision: 1 }],
      }),
    },
    effects: { openEffects: () => [], pendings: { readByOrigin: async () => [] } },
    boards: { list: () => [] },
  };
  const savedHistory = createPrologueSavedHistory(fakeRuntime as never, { read: async () => savedIndex } as never, { failures: async () => ({}), ends: async () => ({}), before: async () => undefined, cutOff: () => [] });
  return savedHistory.read("s1", owner, () => {});
}

test("115-7: a key that streamed in pieces is taken out of the copy whatever lies between them, and what is said and done stays in its order (C-02)", async () => {
  const text = (said: string) => ({ type: "text-delta", text: said }), thought = (said: string) => ({ type: "reasoning-delta", text: said });
  const tokens = { source: "reported", tokens: 1 }, usage = { type: "usage", receipt: { input: tokens, output: tokens, cacheRead: tokens, cacheWrite: tokens, cost: { source: "unknown" } } }, call = { type: "tool-call", call: { id: "r", name: "read", input: { path: "a.ts" } } }, result = { type: "tool-result", callId: "r", name: "read", outcome: "returned", text: "" };
  const pieces = ["https://me:hun", "ter2hun", "ter2@example.test/"], [one, two, three] = pieces as [string, string, string];
  const told = async (...events: object[]) => {
    const copy = await savedCopy([...events, { type: "completed" }]), run = savedAgentHistoryView(copy).runs[0]!;
    assert.doesNotMatch(copy, /hun|ter2/u);
    return [...run.turns.filter(turn => turn.text).map(turn => [turn.sequence!, turn.text] as const), ...run.activity.map(item => [item.sequence!, item.name === "reasoning" ? `(${item.output})` : item.name] as const)].sort((a, b) => a[0] - b[0]).map(([, said]) => said);
  };
  const hidden = "https://[redacted]@example.test/";
  assert.deepEqual(await told(text("Use "), text(one), text(two), text(three)), [`Use ${hidden}`]);
  assert.deepEqual(await told(text(one), usage, text(two), usage, text(three), usage, call, result, text("Read.")), [hidden, "read", "Read."], "a service that counts after every piece");
  assert.deepEqual(await told(thought(one), usage, thought(two), usage, thought(three), text("Done.")), [`(${hidden})`, "Done."]);
  assert.deepEqual(await told(text(one), usage, { type: "runtime-said", text: "Go on." }, { type: "model-response-repair", reason: "output-truncated" }, thought("Where was I?"), text(two), text(three)), [hidden, "continue-writing", "(Where was I?)"], "an answer continued past the output limit");
  assert.deepEqual(await told(text("First."), call, result, text("Second."), thought("Hm."), text("Third.")), ["First.", "read", "Second.", "(Hm.)", "Third."]);
});

test("P2-10 & P1-18: saved history export skips duplicate/empty turn-changes in fileNumbers and binds write_file_numbers", async () => {
  const first = "src/sk-settings.ts", second = "src/sk-checkout.ts";
  const rawEvents = [
    { type: "tool-call", call: { id: "w0", name: "edit", input: { path: first } } },
    { type: "tool-result", callId: "w0", name: "edit", outcome: "returned", text: "" },
    { type: "tool-call", call: { id: "w1", name: "write", input: { path: first } } },
    { type: "tool-result", callId: "w1", name: "write", outcome: "returned", text: "" },
    { type: "turn-changes", turn: 1, changes: [{ path: first, byteLength: 4, digest: "d1", checkpointId: "cp1" }] },
    // Duplicate turn-changes for turn 1 must be skipped identically to applyTurnChanges.
    { type: "turn-changes", turn: 1, changes: [{ path: first, byteLength: 5, digest: "d1-dup", checkpointId: "cp1-dup" }] },
    // Empty turn-changes must also be skipped identically to applyTurnChanges.
    { type: "turn-changes", turn: 99, changes: [] },
    { type: "tool-call", call: { id: "w2", name: "write", input: { path: second } } },
    { type: "tool-result", callId: "w2", name: "write", outcome: "returned", text: "" },
    { type: "turn-changes", turn: 2, changes: [{ path: second, byteLength: 6, digest: "d2", checkpointId: "cp2" }] },
    { type: "completed" },
  ];
  const exported = await savedCopy(rawEvents, { runs: [{ run_id: "k", check_id: "language-server", display_name: "tsserver", when: "after-changes", origin: "platform", files: [first], state: "failed", at: AT, output: `${first}:1 not "sk-checkout"`,
    errors: { count: 1, files: 1, first: { path: first, line: 1, text: 'Type "sk-checkout" is not a number' } } },
    { run_id: "k2", check_id: "own", display_name: checkName(`curl ${"x".repeat(100)} https://me:${"hunter2".repeat(3)}@example.test/`), when: "after-changes", origin: "own", files: [second], state: "failed", at: AT,
      errors: { count: 1, files: 1, first: { path: second, line: 2, text: cutAtSpace(`${"wrong ".repeat(46)}https://me:${"hunter2".repeat(3)}@example.test/`, 300) } } }] });
  assert.ok(!/sk-(settings|checkout)/u.test(exported), "C-02: a key in what the language server found, or in the name of its file, stays on this device");
  assert.ok(!exported.includes("hunter2"), "and so does one where a name or an error was cut, which reads as no key any more");
  const view = savedAgentHistoryView(exported);
  const run = view.runs[0]!;
  assert.deepEqual([run.checks?.runs[0]?.errors?.count, run.checks?.runs[0]?.errors?.first.line], [1, 1]);
  const files = run.turn_changes!.flatMap(turn => turn.files);
  assert.equal(files.length, 2, "duplicate and post-terminal turn-changes must not break saved history readback");
  assert.notEqual(files[0]!.file_number, files[1]!.file_number);
  const writes = run.activity.filter(item => item.activity_kind === "file-change");
  assert.deepEqual(writes.map(item => item.file_number), [files[0]!.file_number, files[0]!.file_number, files[1]!.file_number]);
});

test("CUI-25: the history another device reads keeps what the model thought apart from what it answered, in order", () => {
  const run = savedRound([
    { type: "prompt", role: "user", source: "person", text: "修一下登录\n<envelope>内部载荷</envelope>", atMs: 1 }, { type: "prompt", role: "system", text: "SYSTEM RULES", atMs: 1 },
    { type: "reasoning-delta", text: "先确认登录入口，" }, { type: "reasoning-delta", text: "再看会话校验。" },
    { type: "text-delta", text: "我先读" }, { type: "reasoning-delta", text: "" }, { type: "text-delta", text: "登录文件。" },
    { type: "reasoning-delta", text: "入口在 src/login.ts。" }, { type: "text-delta", text: "已修好。" }, { type: "completed" },
  ], { request: "修一下登录" });
  const order = [...run.turns.map(turn => [turn.sequence, turn.kind, turn.text]), ...run.activity.map(item => [item.sequence, item.name, item.output])].sort((a, b) => Number(a[0]) - Number(b[0])).map(entry => entry.slice(1));
  assert.deepEqual(order, [["user", "修一下登录"], ["reasoning", "先确认登录入口，再看会话校验。"], ["assistant", "我先读登录文件。"], ["reasoning", "入口在 src/login.ts。"], ["assistant", "已修好。"]],
    "the person's own words, not the message the model was sent");
  assert.doesNotMatch(JSON.stringify(run), /内部载荷|SYSTEM RULES/);
  assert.deepEqual([run.phase, run.requested], ["completed", true]);
});

test("CUI-25: a saved round reads by the same facts as one of this device: names, ends, refusals, attachments and supplements", () => {
  const run = savedRound([
    { type: "prompt", role: "user", source: "person", text: "envelope", atMs: 1 },
    { type: "tool-call", call: { id: "t", name: "run-command", input: { command: "pnpm test" } } }, { type: "command-receipt", callId: "t", commandId: "cmd", effectRef: { kind: "effect", id: "e1", revision: 1 }, receiptRef: { kind: "resource", id: "r1", revision: 1 } },
    { type: "tool-result", callId: "t", name: "run-command", text: "1 failing", outcome: "returned" },
    { type: "prompt", role: "user", source: "person", steerId: "steer-1", text: "顺便看看标题", atMs: 2 }, { type: "prompt", role: "user", source: "peer", steerId: "steer-2", text: "别的会话说的", atMs: 3 },
    { type: "tool-call", call: { id: "w", name: "write", input: { path: "a.ts" } } }, { type: "tool-result", callId: "w", name: "write", text: "The person declined this action", outcome: "failed", deniedBy: "person" },
    { type: "tool-call", call: { id: "b", name: "run-command", input: { command: "rm -rf /" } } }, { type: "tool-result", callId: "b", name: "run-command", text: "COMMAND_DENIED", outcome: "failed" },
    { type: "text-delta", text: "改不了。" }, { type: "completed" },
  ], { request: "修好用例", materials: [{ material_id: "m1", title: "说明.md" }], ends: { t: 1 }, failures: { b: { code: "COMMAND_DENIED", reason: "not-authorized" } } });
  assert.deepEqual(run.activity.map(item => [item.name, item.state, item.command_end ?? item.ended_by ?? item.failure_reason]), [["run-command", "completed", 1], ["write", "failed", "person-declined"], ["run-command", "failed", "not-authorized"]]);
  assert.deepEqual([run.activity[0]!.target, run.activity[1]!.target], ["pnpm test", "a.ts"]);
  assert.deepEqual(run.materials, [{ material_id: "m1", title: "说明.md" }]);
  assert.deepEqual(run.turns.map(turn => [turn.kind, Boolean(turn.steer), turn.text]), [["user", false, "修好用例"], ["user", true, "顺便看看标题"], ["assistant", false, "改不了。"]], "another session's report has a sender only a live record can check");
  // A round no words of the person's opened says so, instead of an empty message of theirs.
  assert.equal(savedRound([{ type: "prompt", role: "user", source: "app", text: "Continue", atMs: 1 }, { type: "text-delta", text: "接着做。" }, { type: "completed" }]).requested, false);
  const checked = { call_id: "step", settled: { outcome: "failed", at: AT } };
  for (const settled_steps of [null, [null], [checked, checked], [{ ...checked, settled: { outcome: "unknown", at: AT } }],
    [{ ...checked, settled: { outcome: "completed", at: AT, by: "model" } }]]) {
    assert.throws(() => savedRound([{ type: "completed" }], { settled_steps }), { code: "agent.history_invalid" });
  }
  for (const broken of [{ started_at: 1 }, { materials: [{ title: "no id" }] }, { request: 7 }, { timing: {} }, { failures: { b: null } }, { failures: { b: { fields: [{ path: 1 }] } } }, { ends: { t: "well" } }, { ends: [] },
    { capability_words: { c: { title: "x" } } }, { stop_category: "whatever" }, { stop_intent: "gone" }, { acts: false }]) assert.throws(() => savedRound([{ type: "completed" }], broken), { code: "agent.history_invalid" });
});

test("a tool result completes exactly its own call", () => {
  const state = emptyPrologueStreamState();
  apply(
    state,
    { type: "tool-call", call: { id: "call-1", name: "read", input: { path: "a.ts" } } },
    { type: "tool-call", call: { id: "call-2", name: "grep", input: { pattern: "retry" } } },
    { type: "tool-result", callId: "call-2", name: "grep", text: "3 hits", outcome: "returned" },
  );
  assert.deepEqual(state.activity.map((entry) => [entry.call_id, entry.state]), [
    ["call-1", "started"],
    ["call-2", "completed"],
  ]);
  assert.equal(
    applyRunEvent(state, { type: "tool-result", callId: "unknown", name: "x", text: "" }, AT),
    false,
    "对不上任何调用的结果不应改动投影",
  );
});

test("an estimated usage number is never presented as the provider's own", () => {
  const reported = emptyPrologueStreamState();
  apply(reported, { type: "usage", receipt: receipt("reported") });
  assert.deepEqual(reported.usage.tokens, { input: 1200, output: 340, cached_input: 800, cache_creation: 0 });
  assert.equal(reported.usage.cost_usd, 0.019);
  assert.equal(reported.usage.unavailable_reason, undefined);

  const estimated = emptyPrologueStreamState();
  apply(estimated, { type: "usage", receipt: receipt("estimated") });
  assert.equal(estimated.usage.unavailable_reason, "estimated");
});

test("waiting for approval stops the run and records what needs deciding", () => {
  const state = emptyPrologueStreamState();
  apply(state, {
    type: "awaiting-approval",
    effectRef: { id: "effect-1" },
    pendingRef: { id: "pending-1" },
    why: "要改 src/login.ts",
    character: "builder@2",
  });

  assert.equal(state.phase, "awaiting-review");
  assert.deepEqual(state.awaiting_approval, [{
    pending_id: "pending-1",
    effect_id: "effect-1",
    why: "要改 src/login.ts",
    character: "builder@2",
  }]);

  assert.equal(settleProloguePending(state, "pending-1"), true);
  assert.equal(state.phase, "running", "答完之后循环继续，不是终态");
  assert.deepEqual(state.awaiting_approval, []);
});

test("an approval arriving as awaiting-input is not double counted", () => {
  const state = emptyPrologueStreamState();
  apply(
    state,
    { type: "awaiting-approval", effectRef: { id: "e" }, pendingRef: { id: "p" }, why: "写文件" },
    { type: "awaiting-input", pendingRef: { id: "p" }, kind: "effect-approval", why: "写文件" },
  );
  assert.equal(state.awaiting_approval.length, 1);
  assert.deepEqual(state.awaiting_input, [], "审批不重复登记成普通提问");
});

test("a call still waiting for approval when the round ends reads as not executed, not as unknown (BL-100)", () => {
  const readCall: NonNullable<Parameters<typeof closeInterruptedPrologueStream>[1]> = waiting =>
    waiting.effect_id === "effect-1" && waiting.pending_id === "pending-1" ? "edit-1" : undefined;
  const stopped = emptyPrologueStreamState();
  apply(stopped,
    { type: "tool-call", call: { id: "edit-1", name: "edit", input: { path: "src/report.md" } } },
    { type: "awaiting-approval", effectRef: { id: "effect-1" }, pendingRef: { id: "pending-1" }, why: "要改 src/report.md" });
  applyRunEvent(stopped, { type: "cancelled" }, AT, readCall);
  assert.equal(stopped.phase, "cancelled");
  assert.deepEqual(stopped.activity.map((entry) => [entry.name, entry.state]), [["edit", "failed"]]);
  assert.equal(stopped.activity[0]!.ended_by, "round-ended");

  // A restart replays the same events; the waiting call was never dispatched either.
  const restored = emptyPrologueStreamState();
  apply(restored,
    { type: "tool-call", call: { id: "edit-1", name: "edit", input: { path: "src/report.md" } } },
    { type: "awaiting-approval", effectRef: { id: "effect-1" }, pendingRef: { id: "pending-1" }, why: "要改 src/report.md" });
  closeInterruptedPrologueStream(restored, readCall);
  assert.deepEqual(restored.activity.map((entry) => [entry.name, entry.state]), [["edit", "failed"]]);
  assert.equal(restored.activity[0]!.ended_by, "round-ended");

  // A call that had already been dispatched keeps the honest "unknown": it may have happened.
  const dispatched = emptyPrologueStreamState();
  apply(dispatched, { type: "tool-call", call: { id: "edit-2", name: "edit", input: { path: "src/a.md" } } });
  closeInterruptedPrologueStream(dispatched);
  assert.deepEqual(dispatched.activity.map((entry) => [entry.name, entry.state]), [["edit", "unknown"]]);
});

test("BL-100: exact pending origins close every matching call and leave another unfinished dispatch unknown", () => {
  for (const ending of ["cancelled", "failed", "tripped", "completed", "prefix", "run-recovered"] as const) {
    const state = emptyPrologueStreamState();
    apply(state,
      { type: "tool-call", call: { id: "edit-1", name: "edit" } },
      { type: "tool-call", call: { id: "edit-2", name: "edit" } },
      { type: "tool-call", call: { id: "already-dispatched", name: "run-command" } },
      { type: "awaiting-approval", effectRef: { kind: "effect", id: "effect-1", revision: 3 }, pendingRef: { kind: "pending", id: "pending-1", revision: 5 }, why: "first" },
      { type: "awaiting-approval", effectRef: { kind: "effect", id: "effect-2", revision: 7 }, pendingRef: { kind: "pending", id: "pending-2", revision: 9 }, why: "second" });
    const readCall: NonNullable<Parameters<typeof closeInterruptedPrologueStream>[1]> = waiting => {
      if (waiting.effect_id === "effect-1" && waiting.pending_id === "pending-1") {
        assert.equal(waiting.effect_revision, 3); assert.equal(waiting.pending_revision, 5); return "edit-1";
      }
      if (waiting.effect_id === "effect-2" && waiting.pending_id === "pending-2") {
        assert.equal(waiting.effect_revision, 7); assert.equal(waiting.pending_revision, 9); return "edit-2";
      }
      return undefined;
    };
    if (ending === "prefix") closeInterruptedPrologueStream(state, readCall);
    else applyRunEvent(state, ending === "run-recovered"
      ? { type: ending, atMs: 1, transcript: "durable-prefix", operations: [] }
      : ending === "failed" ? { type: ending, error: { code: "RUN_INTERRUPTED", safeMessage: "interrupted" } }
      : ending === "tripped" ? { type: ending, stage: "input", rail: "fixture", why: "stop" } : { type: ending }, AT, readCall);
    assert.deepEqual(state.activity.slice(0, 2).map(item => item.state), ["failed", "failed"], ending);
    assert.ok(state.activity.slice(0, 2).every(item => item.ended_by === "round-ended"), ending);
    // However the round was cut short: nobody knows what became of a command that was out. One that completed had all its answers.
    assert.equal(state.activity[2]!.state, ending === "completed" ? "started" : "unknown", ending);
    assert.equal(state.activity[2]!.ended_by, undefined);
  }
});

test("reading the rest of a long text that was out as the round was cut short did not get done: nothing is left to check", () => {
  for (const name of ["read-resource", "grep-resource", "read-round-text"]) {
    const state = emptyPrologueStreamState();
    apply(state, { type: "tool-call", call: { id: "reading", name } });
    applyRunEvent(state, { type: "cancelled" }, AT);
    assert.deepEqual([state.activity[0]!.state, state.activity[0]!.ended_by], ["failed", "round-ended"], name);
  }
});

test("BL-100: unavailable or ambiguous approval origins never prove that an activity was not executed", () => {
  for (const relation of ["missing", "duplicate", "reused-completed-id", "answered"] as const) {
    const state = emptyPrologueStreamState();
    apply(state, { type: "tool-call", call: { id: "same-call", name: "edit" } });
    if (relation === "reused-completed-id") apply(state, { type: "tool-result", callId: "same-call", name: "edit", text: "saved", outcome: "returned" });
    if (relation === "duplicate" || relation === "reused-completed-id") apply(state, { type: "tool-call", call: { id: "same-call", name: "edit" } });
    apply(state, { type: "awaiting-approval", effectRef: { id: "effect-original" }, pendingRef: { id: "pending-original" }, why: "wait" });
    let unanswered = true;
    const readCall = () => relation === "missing" || !unanswered ? undefined : "same-call";
    if (relation === "answered") unanswered = false; // Even a stale waiting entry is not a current approval fact.
    closeInterruptedPrologueStream(state, readCall);
    assert.deepEqual(state.activity.map(item => item.state), relation === "reused-completed-id" ? ["completed", "unknown"] : relation === "duplicate" ? ["unknown", "unknown"] : ["unknown"], relation);
    assert.ok(state.activity.every(item => item.ended_by === undefined), relation);
  }
});

test("BL-100: answered and completed calls keep their original evidence when another approval is open", () => {
  const state = emptyPrologueStreamState();
  apply(state,
    { type: "tool-call", call: { id: "completed", name: "edit" } },
    { type: "tool-result", callId: "completed", name: "edit", text: "saved bytes", outcome: "returned" },
    { type: "awaiting-approval", effectRef: { id: "old-effect" }, pendingRef: { id: "answered" }, why: "old" },
    { type: "tool-call", call: { id: "approved-without-receipt", name: "edit" } },
    { type: "awaiting-approval", effectRef: { id: "new-effect" }, pendingRef: { id: "open" }, why: "new" });
  assert.equal(settleProloguePending(state, "answered"), true);
  closeInterruptedPrologueStream(state, waiting => waiting.pending_id === "open" ? "completed" : "approved-without-receipt");
  assert.deepEqual(state.activity.map(item => item.state), ["completed", "unknown"]);
  assert.equal(state.activity[0]!.output, "saved bytes");
  assert.ok(state.activity.every(item => item.ended_by === undefined));
});

test("a guardrail stop is terminal but is not a failure", () => {
  const state = emptyPrologueStreamState();
  apply(state, { type: "tripped", stage: "output", rail: "secret-scan", why: "输出里有密钥形状的串" });
  assert.equal(state.phase, "stopped");
  // The person reads the category; the diagnostic names the rail for developers.
  assert.equal(state.stop_category, "guardrail");
  assert.match(state.stop_reason ?? "", /\bsecret-scan\b/u);

  const railBroke = emptyPrologueStreamState();
  apply(railBroke, { type: "tripped", stage: "input", rail: "pii", why: "", railFailed: true });
  assert.equal(railBroke.stop_category, "guardrail-error");
});

test("the runtime's own list is no part of a round, and no frame it did not understand", () => {
  const state = emptyPrologueStreamState();
  assert.equal(applyRunEvent(state, { type: "todo-changed", items: [{ id: "a", text: "读取", state: "pending" }] } as never, null), false);
  assert.equal(state.unknown_frames, 0);
});

test("a question to the person is named by what it asks", () => {
  const state = emptyPrologueStreamState();
  apply(state, { type: "tool-call", call: { id: "q1", name: "ask-user", input: { why: "截止日期定在哪天？", questions: [] } } });
  assert.equal(state.activity[0]!.target, "截止日期定在哪天？");
  // A questionnaire reads as its own question, not the model's reason for asking (seen with MiniMax-M3).
  apply(state, { type: "tool-call", call: { id: "q2", name: "ask-user", input: { why: "用户拒绝删除这条待办，需要明确下一步怎么处理",
    questions: [{ prompt: "这条待办你想怎么处理？", options: ["保留不动", "改个截止日期"] }, { prompt: "要提醒你吗？", options: ["要", "不要"] }] } } });
  assert.equal(state.activity[1]!.target, "这条待办你想怎么处理？\n要提醒你吗？");
});

test("compaction is a phase, not an outcome", () => {
  const state = emptyPrologueStreamState();
  apply(state, { type: "compaction-started" });
  assert.equal(state.phase, "compacting");
  assert.deepEqual(
    [state.activity.at(-1)?.name, state.activity.at(-1)?.state, state.activity.at(-1)?.target, state.activity.at(-1)?.summary, state.activity.at(-1)?.output, state.activity.at(-1)?.compaction],
    ["compaction", "started", "", "", undefined, { outcome: "started" }],
  );
  apply(state, { type: "compacted" });
  assert.equal(state.phase, "running");
  assert.deepEqual(
    [state.activity.at(-1)?.state, state.activity.at(-1)?.target, state.activity.at(-1)?.summary, state.activity.at(-1)?.output, state.activity.at(-1)?.compaction],
    ["completed", "", "", undefined, { outcome: "updated" }],
  );

  const failed = emptyPrologueStreamState();
  // Decision 97: the run view keeps structured compaction facts even when a page pack is active; pages word them in their own language.
  withPagePacks("zh", chinesePagePacks(), () => apply(failed, { type: "compaction-started" }, { type: "compaction-failed" }));
  assert.equal(failed.phase, "running", "压缩失败不结束这一跑");
  assert.equal(failed.stop_reason, undefined, "放得下就接着跑，不先写停下的原因");
  assert.deepEqual(
    [failed.activity.at(-1)?.state, failed.activity.at(-1)?.target, failed.activity.at(-1)?.summary, failed.activity.at(-1)?.output, failed.activity.at(-1)?.compaction],
    ["failed", "", "", undefined, { outcome: "failed" }],
  );
  apply(failed, { type: "failed", error: { code: "CONTEXT_COMPACTION_INVALID", safeMessage: "Compaction failed; the old prefix is still in force." } } as never);
  assert.equal(failed.phase, "failed");
  assert.equal(failed.stop_category, "compaction-failed");
});

test("an unrecognized frame is counted, neither treated as progress nor dropped (BL-1019: prototype names included)", () => {
  const state = emptyPrologueStreamState();
  apply(state, { type: "some-future-frame", payload: { a: 1 } } as PrologueEvent);
  assert.equal(state.unknown_frames, 1);
  for (const type of ["constructor", "toString", "__proto__"]) apply(state, { type } as unknown as PrologueEvent);
  assert.equal(state.unknown_frames, 4, "a frame named after an Object.prototype member is unknown, not dispatched to it");
  assert.deepEqual(state.turns, []);
  assert.deepEqual(state.activity, []);
  assert.equal(state.phase, "starting");
});

test("terminal events close the streamed text and set an honest phase", () => {
  const completed = emptyPrologueStreamState();
  apply(completed, { type: "text-delta", text: "问题在重试次数。" }, { type: "completed" });
  assert.equal(completed.phase, "completed");
  assert.equal(completed.turns.at(-1)?.text, "问题在重试次数。");

  const failed = emptyPrologueStreamState();
  apply(failed, { type: "failed", why: "模型连接中断" });
  assert.equal(failed.phase, "failed");
  assert.equal(failed.stop_reason, "模型连接中断");

  const cancelled = emptyPrologueStreamState();
  apply(cancelled, { type: "cancelled" });
  assert.equal(cancelled.phase, "cancelled");
});

test("PA-24: the runtime's newer frames are read, not counted as unknown: sleeping, per-turn changes, a model switch", () => {
  const state = emptyPrologueStreamState();
  const until = Date.parse("2026-10-09T10:00:00Z");
  apply(state, { type: "text-delta", text: "等构建跑完再看。" }, { type: "agent-control", state: "sleeping", untilMs: until });
  assert.equal(state.sleeping_until, "2026-10-09T10:00:00.000Z");
  assert.equal(state.activity.at(-1)?.name, "sleep-wait");
  assert.equal(state.activity.at(-1)?.state, "started");
  assert.equal(state.turns.at(-1)?.text, "等构建跑完再看。", "the text said before sleeping is closed as its own turn");
  apply(state, { type: "agent-control", state: "running" });
  assert.equal(state.sleeping_until, undefined);
  assert.equal(state.activity.at(-1)?.state, "completed");
  apply(state, { type: "turn-changes", turn: 2, changes: [{ path: "src/a.ts", byteLength: 120, digest: "d1", checkpointId: "cp-1" },
    { path: "src/b.ts", byteLength: 40, digest: "d2", checkpointId: "cp-1" }] });
  assert.equal(state.turn_changes.length, 1);
  assert.deepEqual(state.turn_changes[0]!.files.map(file => [file.path, file.byte_length, file.checkpoint_id]), [["src/a.ts", 120, "cp-1"], ["src/b.ts", 40, "cp-1"]]);
  assert.equal(applyRunEvent(state, { type: "turn-changes", turn: 2, changes: [{ path: "src/a.ts", byteLength: 1, digest: "x", checkpointId: "cp-9" }] }, AT), false,
    "a turn is reported once; a replayed copy does not add a second entry");
  apply(state, { type: "model-switched", from: { protocol: "anthropic-compatible", model: "small" }, to: { protocol: "anthropic-compatible", model: "large" } });
  assert.equal(state.activity.at(-1)?.name, "model-switch");
  assert.equal(state.activity.at(-1)?.target, "small → large");
  assert.equal(state.unknown_frames, 0);
  // A Run that ends while asleep is not left asleep.
  const ended = emptyPrologueStreamState();
  apply(ended, { type: "agent-control", state: "sleeping", untilMs: until }, { type: "cancelled" });
  assert.equal(ended.sleeping_until, undefined);
  assert.equal(ended.activity.at(-1)?.state, "completed");
});

test("pausing is reported as still running until the runtime really pauses", () => {
  assert.equal(prologuePhaseOf("pausing"), "running");
  assert.equal(prologuePhaseOf("sleeping"), "running", "a Run asleep goes on by itself; it waits for nobody");
  assert.equal(prologuePhaseOf("paused"), "paused");
  assert.equal(prologuePhaseOf("reconcile-required"), "reconcile-required");
  assert.equal(prologuePhaseOf("completed"), "completed");
});


test("用量按网络调用累加，流式快照与最终账单不重复计费", () => {
  const state = emptyPrologueStreamState();
  const first = receipt("reported");
  apply(state, { type: "usage", receipt: first }, { type: "usage", receipt: first },
    { type: "usage-recorded", callId: "a", receipt: first },
    { type: "usage-recorded", callId: "a", receipt: first });
  assert.equal(state.usage.tokens.input, 1200);
  apply(state, { type: "usage-recorded", callId: "b", receipt: receipt("estimated") });
  assert.equal(state.usage.tokens.input, 2400);
  assert.equal(state.usage.tokens.output, 680);
  assert.equal(state.usage.cost_usd, 0.038);
  assert.equal(state.usage.unavailable_reason, "estimated");
});

test("未知用量和非美元费用不被呈现为完整的零或美元", () => {
  const state = emptyPrologueStreamState();
  const unknown = { ...receipt("reported"), input: { source: "unknown" as const, tokens: undefined },
    cacheRead: { source: "unknown" as const, tokens: undefined },
    cost: { source: "reported", amount: 3, currency: "CNY" } };
  apply(state, { type: "usage-recorded", callId: "a", receipt: unknown });
  assert.equal(state.usage.unavailable_reason, "partial");
  assert.equal(state.usage.cost_usd, undefined);
  assert.equal(state.usage.tokens.cached_input, undefined);
});

test("失败保留已有回答和工具证据，错误使用 SDK 的安全说明", () => {
  const state = emptyPrologueStreamState();
  apply(state,
    { type: "text-delta", text: "已经定位到问题" },
    { type: "tool-call", call: { id: "a", name: "read", input: { path: "a.ts" } } },
    { type: "tool-result", callId: "a", name: "read", text: "x".repeat(20000) },
    { type: "failed", error: { code: "network-denied", safeMessage: "域名未通过检查" } });
  assert.equal(state.turns.at(-1)?.text, "已经定位到问题");
  assert.equal(state.activity[0]?.output?.length, 16384);
  assert.equal(state.activity[0]?.output_truncated, true);
  assert.equal(state.stop_reason, "network-denied: 域名未通过检查");
});


test("工具状态来自明确回执，不从可读文本猜成功或失败", () => {
  const state = emptyPrologueStreamState();
  for (const id of ["returned", "failed", "old"]) apply(state, { type: "tool-call", call: { id, name: "read" } });
  apply(state,
    { type: "tool-result", callId: "returned", name: "read", text: "ERROR: this is file content", outcome: "returned" },
    { type: "tool-result", callId: "failed", name: "read", text: "human safe explanation", outcome: "failed", errorCode: "PATH_DENIED" },
    { type: "tool-result", callId: "old", name: "read", text: "looks successful" });
  assert.deepEqual(state.activity.map(item => item.state), ["completed", "failed", "unknown"]);
  assert.match(state.activity[1]!.summary, /PATH_DENIED/);
});

test("text, tool calls and original questions keep their first visible order through streaming and replay", () => {
  const events: PrologueEvent[] = [
    { type: "text-delta", text: "先确认" },
    { type: "text-delta", text: "名称。" },
    { type: "tool-call", call: { id: "ask", name: "ask-user" } },
    { type: "awaiting-input", pendingRef: { id: "question", revision: 1 }, kind: "text", why: "名称是什么？" },
    { type: "tool-result", callId: "ask", name: "ask-user", text: "问题已过期", outcome: "failed" },
    { type: "text-delta", text: "未收到答案。" },
    { type: "completed" },
  ];
  const live = emptyPrologueStreamState();
  const replay = emptyPrologueStreamState();
  for (const event of events) {
    applyRunEvent(live, event, AT);
    applyRunEvent(replay, event, null);
  }
  const order = (state: typeof live) => [
    ...state.turns.map(turn => [turn.sequence, turn.text]),
    ...state.activity.map(activity => [activity.sequence, activity.call_id]),
    ...state.awaiting_input.map(question => [question.sequence, question.pending_id]),
  ].sort((a, b) => Number(a[0]) - Number(b[0]));
  assert.deepEqual(order(live), [[1, "先确认名称。"], [2, "ask"], [3, "question"], [4, "未收到答案。"]]);
  assert.deepEqual(order(replay), order(live));
  assert.equal(replay.turns[0]?.at, null, "missing replay times remain unknown");
  assert.equal(replay.activity[0]?.at, null);
  assert.equal(live.activity[0]?.state, "failed", "result updates the original call without moving it");
});

test("streaming text retains its first observed time and position when a later event closes it", () => {
  const state = emptyPrologueStreamState();
  applyRunEvent(state, { type: "text-delta", text: "保留已读内容" }, AT);
  const sequence = state.streaming_sequence;
  applyRunEvent(state, { type: "text-delta", text: "，随后停止" }, "2026-09-20T01:00:00Z");
  assert.equal(state.streaming_sequence, sequence);
  applyRunEvent(state, { type: "cancelled" }, "2026-09-20T02:00:00Z");
  assert.equal(state.turns[0]?.sequence, sequence);
  assert.equal(state.turns[0]?.at, AT);
});

test("compaction evidence survives event replay and does not replace task or completed tools", () => {
  const events: PrologueEvent[] = [
    { type: "text-delta", text: "原建议不是已修改" },
    { type: "compaction-started" }, { type: "compacted", replaced: 7 },
    { type: "compaction-started" }, { type: "compaction-skipped" },
    { type: "compaction-started" }, { type: "compaction-cancelled" }, { type: "cancelled" },
  ];
  const live = emptyPrologueStreamState(), replay = emptyPrologueStreamState();
  // Live runs execute in background host context (no locale scope); replaying inside a locale scope produces identical facts.
  for (const event of events) applyRunEvent(live, event, null);
  withPagePacks("zh", chinesePagePacks(), () => {
    for (const event of events) applyRunEvent(replay, event, null);
  });
  assert.deepEqual(live, replay);
  assert.equal(live.turns[0]?.text, "原建议不是已修改");
  assert.deepEqual(
    live.activity.map(item => [item.name, item.state, item.target, item.summary, item.output, item.compaction]),
    [
      ["compaction", "completed", "", "", undefined, { outcome: "updated", replaced: 7 }],
      ["compaction", "completed", "", "", undefined, { outcome: "skipped" }],
      ["compaction", "failed", "", "", undefined, { outcome: "cancelled" }],
    ],
  );
  assert.equal(live.phase, "cancelled");
});


test("字段级用量保留部分回执和缓存写入，未知不混成零，重放不重复", () => {
  const state = emptyPrologueStreamState();
  const a = { ...receipt("reported"), cacheWrite: { source: "reported" as const, tokens: 42 } };
  const b = { ...receipt("reported"), input: { source: "unknown" as const, tokens: undefined },
    output: { source: "estimated" as const, tokens: 10 }, cacheRead: { source: "unknown" as const, tokens: undefined },
    cacheWrite: { source: "reported" as const, tokens: 0 }, cost: { source: "reported", amount: 12, currency: "CNY" } };
  apply(state, { type: "usage-recorded", callId: "one", receipt: a }, { type: "usage-recorded", callId: "two", receipt: b });
  assert.deepEqual(state.usage.tokens, { input: 1200, output: 350, cached_input: 800, cache_creation: 42 });
  assert.deepEqual(state.usage.coverage, { input: "partial", output: "estimated", cached_input: "partial", cache_creation: "reported", cost_usd: "partial" });
  assert.equal(state.usage.cost_usd, 0.019, "外币不能加入美元小计");
  const before = structuredClone(state.usage);
  apply(state, { type: "usage-recorded", callId: "two", receipt: b });
  assert.deepEqual(state.usage, before);
  apply(state, { type: "run-recovered", atMs: 1789900000000, transcript: "durable-prefix", operations: [] });
  assert.deepEqual(state.usage.tokens, before.tokens);
  assert.deepEqual(state.usage.coverage, before.coverage);
  assert.equal(state.usage.unavailable_reason, "interrupted");
});

test("未知来源即使带占位数字也不加入已知用量", () => {
  const state = emptyPrologueStreamState();
  apply(state, { type: "usage-recorded", callId: "unknown", receipt: {
    ...receipt("reported"), input: { source: "unknown", tokens: 999 }, output: { source: "reported", tokens: 0 },
    cacheWrite: { source: "reported", tokens: NaN },
  } });
  assert.equal(state.usage.coverage?.input, "unknown");
  assert.equal(state.usage.tokens.input, 0);
  assert.equal(state.usage.coverage?.output, "reported");
  assert.equal(state.usage.tokens.output, 0);
  assert.equal(state.usage.coverage?.cache_creation, "unknown");
  assert.equal(state.usage.tokens.cache_creation, undefined);
});

test("整理请求计入同一小计但不覆盖主调用快照，旧记录与取消仍标不完整", () => {
  const state = emptyPrologueStreamState(), r = receipt("reported");
  apply(state, { type: "usage", receipt: r }, { type: "compaction-started" },
    { type: "compaction-usage-recorded", callId: "child", receipt: r },
    { type: "compaction-usage-recorded", callId: "child", receipt: r },
    { type: "compacted", replaced: 4, usageRecorded: true });
  assert.equal(state.usage.tokens.input, 2400);
  assert.deepEqual(state.usage.compaction, { recorded_calls: 1, incomplete: false });
  apply(state, { type: "usage-recorded", callId: "main", receipt: r });
  assert.equal(state.usage.tokens.input, 2400);
  apply(state, { type: "compaction-started" }, { type: "compaction-cancelled" });
  assert.deepEqual(state.usage.compaction, { recorded_calls: 1, incomplete: true });
  assert.equal(state.usage.tokens.input, 2400);
  const legacy = emptyPrologueStreamState();
  apply(legacy, { type: "compaction-started" }, { type: "compacted", replaced: 2 });
  assert.deepEqual(legacy.usage.compaction, { recorded_calls: 0, incomplete: true });
  assert.equal(legacy.usage.unavailable_reason, "unreported");
});

test("a command activity names the whole argv, quoted where a shell would need it", () => {
  const state = emptyPrologueStreamState();
  apply(
    state,
    { type: "tool-call", call: { id: "cmd-1", name: "run-command", input: { executable: "npm", argv: ["test"] } } },
    { type: "tool-call", call: { id: "cmd-2", name: "run-command", input: { executable: "node", argv: ["-e", "console.log('x y')"] } } },
  );
  assert.deepEqual(state.activity.map((entry) => entry.target), ["npm test", "node -e 'console.log('\\''x y'\\'')'"]);
});

test("VUX-20/VUX-43: a model call waiting to retry carries the runtime's time and reason until the call answers or the Run ends", () => {
  const state = emptyPrologueStreamState();
  const retryAtMs = Date.parse("2026-10-23T10:00:30Z");
  const wait = (attempt: number, at: number, reason: "rate-limited" | "unavailable" | "not-sent") =>
    ({ type: "retry-waiting", model: "m", attempt, waitMs: 30_000, retryAtMs: at, reason, why: "Too many requests", status: 429 });
  assert.equal(applyRunEvent(state, wait(1, retryAtMs, "rate-limited"), AT), true);
  assert.deepEqual(state.retry_wait, { until: "2026-10-23T10:00:30.000Z", reason: "rate-limited", attempt: 1 });
  assert.equal(state.unknown_frames, 0, "the frame is read, not counted as unknown");
  assert.equal(state.activity.length, 0, "a wait to retry is not a step of the work");
  // A person's added instruction during the wait does not end it; a second failure replaces it; an answer ends it.
  apply(state, { type: "steer-applied" });
  assert.equal(state.retry_wait?.attempt, 1);
  apply(state, { type: "usage-recorded", callId: "c2", receipt: receipt("reported") }, wait(2, retryAtMs + 60_000, "unavailable"));
  assert.deepEqual(state.retry_wait, { until: "2026-10-23T10:01:30.000Z", reason: "unavailable", attempt: 2 });
  assert.equal(applyRunEvent(state, { type: "text-delta", text: "好" }, AT), true);
  assert.equal(state.retry_wait, undefined);
  // A Run that ends while waiting is not left waiting; a frame without a usable time is ignored.
  const ended = emptyPrologueStreamState();
  apply(ended, wait(1, retryAtMs, "not-sent"), { type: "failed", why: "x" });
  assert.equal(ended.retry_wait, undefined);
  const bad = emptyPrologueStreamState();
  assert.equal(applyRunEvent(bad, wait(1, Number.NaN, "rate-limited"), AT), false);
  assert.equal(bad.retry_wait, undefined);
});

test("terminal phases refuse late resurrecting events, and mixed pendings preserve remaining phase", () => {
  // 1. Late non-accounting events after terminal phase cannot resurrect the Run.
  const ended = emptyPrologueStreamState();
  apply(ended, { type: "text-delta", text: "完成。" }, { type: "completed" });
  assert.equal(ended.phase, "completed");
  assert.equal(applyRunEvent(ended, { type: "text-delta", text: "迟到文本" }, AT), false);
  assert.equal(applyRunEvent(ended, { type: "awaiting-approval", effectRef: { kind: "effect", id: "e-late", revision: 1 }, pendingRef: { kind: "pending", id: "p-late", revision: 1 }, why: "late" }, AT), false);
  assert.equal(applyRunEvent(ended, { type: "awaiting-input", pendingRef: { id: "q-late" }, kind: "text", why: "late" }, AT), false);
  assert.equal(applyRunEvent(ended, { type: "model-response-repair", reason: "output-truncated" }, AT), false);
  assert.equal(ended.phase, "completed");
  assert.deepEqual(ended.awaiting_approval, []);
  assert.deepEqual(ended.awaiting_input, []);

  // 2. Settling one pending while another kind remains open transitions phase to the remaining wait.
  const mixed = emptyPrologueStreamState();
  apply(mixed,
    { type: "awaiting-approval", effectRef: { kind: "effect", id: "eff-m", revision: 1 }, pendingRef: { kind: "pending", id: "appr-1", revision: 1 }, why: "审" },
    { type: "awaiting-input", pendingRef: { id: "inp-1" }, kind: "text", why: "问" });
  assert.equal(mixed.phase, "awaiting-input");
  assert.equal(settleProloguePending(mixed, "inp-1"), true);
  assert.equal(mixed.phase, "awaiting-review", "remaining approval keeps phase in awaiting-review");
  assert.equal(settleProloguePending(mixed, "appr-1"), true);
  assert.equal(mixed.phase, "running");
});

test("PRL-14: mergeUsage preserves promptIncludesCache across partial usage snapshots and uses the receipt for context", () => {
  const state = emptyPrologueStreamState();
  const first: PrologueUsageReceipt = {
    input: { source: "reported", tokens: 1200 },
    output: { source: "unknown", tokens: undefined },
    cacheRead: { source: "reported", tokens: 800 },
    cacheWrite: { source: "reported", tokens: 100 },
    cost: { source: "unknown", amount: undefined, currency: undefined },
    promptIncludesCache: true,
  };
  const delta: PrologueUsageReceipt = {
    input: { source: "unknown", tokens: undefined },
    output: { source: "reported", tokens: 250 },
    cacheRead: { source: "unknown", tokens: undefined },
    cacheWrite: { source: "unknown", tokens: undefined },
    cost: { source: "unknown", amount: undefined, currency: undefined },
  };
  apply(state, { type: "usage", receipt: first }, { type: "usage", receipt: delta });
  assert.equal(state.usage_preview?.promptIncludesCache, true);
  assert.equal(state.usage.context?.tokens, 1200, "receipt promptIncludesCache=true prevents double-counting cacheRead/cacheWrite");

  const separate = emptyPrologueStreamState();
  apply(separate, {
    type: "usage-recorded",
    callId: "anthropic-style",
    receipt: { ...first, promptIncludesCache: false },
  });
  assert.equal(separate.usage.context?.tokens, 2100, "receipt promptIncludesCache=false includes cacheRead and cacheWrite");
});

test("reused tool ids settle only the still-open activity of each round", () => {
  const state = emptyPrologueStreamState();
  for (const path of ["first.ts", "second.ts"]) {
    apply(state, { type: "tool-call", call: { id: "repeated", name: "read", input: { path } } },
      { type: "tool-result", callId: "repeated", name: "read", text: path + " contents", outcome: "returned" });
  }
  assert.deepEqual(state.activity.map(entry => [entry.target, entry.state, entry.output]), [
    ["first.ts", "completed", "first.ts contents"], ["second.ts", "completed", "second.ts contents"],
  ]);
});

test("structured provider reasons survive a common HTTP error and do not imply retries", () => {
  // The same reasons a single call gets: an error frame with no status is the provider failing, as it is there.
  for (const [providerReason, status, reason] of [["auth-invalid", undefined, "key_rejected"], ["context-overflow", 400, "context_overflow"],
    ["quota-exceeded", 403, "quota_exhausted"], ["model-not-found", undefined, "request_refused"], ["param-unsupported", undefined, "request_refused"],
    [undefined, 400, "request_refused"], [undefined, 404, "request_refused"], [undefined, 422, "request_refused"], [undefined, undefined, "provider_failed"]] as const) {
    const state = emptyPrologueStreamState();
    apply(state, { type: "failed", error: { code: "MODEL_HTTP_ERROR", safeMessage: "Request rejected", ...(status ? { status } : {}), ...(providerReason ? { providerReason } : {}) } });
    assert.equal(state.phase, "failed");
    assert.deepEqual([state.stop_category, state.model_failure], ["model-failed", reason], `${providerReason} ${status}`);
  }
});

test("SKL-17: a read's handle names the Skill its own reference asked for, also when an earlier reference read nothing", () => {
  const state = emptyPrologueStreamState();
  const ref = (skill_id: string) => ({ source: { kind: "plugin" as const, plugin_id: "242f7cad-0dfb-433e-9cec-78141a7051e4" }, install_id: "install", skill_id });
  const read = { provider_id: SKILLS_PROVIDER_ID, capability_id: skillCatalogActions.readBodies.capability_id };
  apply(state,
    { type: "tool-call", call: { id: "c1", name: "read-capability", input: { ...read, input: { refs: ["s1", "s2"] } } } },
    { type: "tool-result", callId: "c1", name: "read-capability", outcome: "returned", text: JSON.stringify({ results: [
      { ref: ref("first"), ok: false, reason: "over_limit" }, { ref: ref("second"), ok: true, name: "Second", body: "…" }], cut: 1 }) } as PrologueEvent);
  assert.deepEqual(state.skill_reads, [{ ref: ref("second"), name: "Second", call_id: "c1", handle: "s2" }]);
});

test("a recovery after the round was published leaves the published usage as it was", () => {
  const state = emptyPrologueStreamState();
  // A published view shares `usage` with the state and freezes it.
  const published = Object.freeze(state.usage);
  apply(state, { type: "run-recovered", atMs: 0, transcript: "durable-prefix", operations: [] } as PrologueEvent);
  assert.equal(state.usage.unavailable_reason, "interrupted");
  assert.notEqual(state.usage, published);
});

test("fact collections shared with a frozen published view are replaced on write rather than mutated in place", () => {
  const state = emptyPrologueStreamState();
  const ref = (skill_id: string) => ({ source: { kind: "plugin" as const, plugin_id: "242f7cad-0dfb-433e-9cec-78141a7051e4" }, install_id: "install", skill_id });
  const read = { provider_id: SKILLS_PROVIDER_ID, capability_id: skillCatalogActions.readBodies.capability_id };
  const offer = (offer_id: string) => JSON.stringify({
    offer: { offer_id, title: offer_id, action: { capability_id: "notes.create", provider_id: "p", version: 1 }, input: {}, digest: `d-${offer_id}` },
  });
  apply(state,
    { type: "turn-changes", turn: 1, changes: [{ path: "a.ts", byteLength: 5, digest: "d1", checkpointId: "cp1" }] },
    { type: "tool-call", call: { id: "o1", name: "molis-suggest-scope" } },
    { type: "tool-result", callId: "o1", name: "molis-suggest-scope", outcome: "returned", text: offer("offer-1") },
    { type: "tool-call", call: { id: "s1", name: "read-capability", input: { ...read, input: { refs: ["s1"] } } } },
    { type: "tool-result", callId: "s1", name: "read-capability", outcome: "returned",
      text: JSON.stringify({ results: [{ ref: ref("first"), ok: true, name: "First", body: "…" }] }) },
    { type: "retry-waiting", model: "m", attempt: 1, waitMs: 1000, retryAtMs: Date.parse("2026-10-23T10:00:30Z"), reason: "rate-limited", why: "429" });
  const frozenChanges = Object.freeze(state.turn_changes);
  const frozenOffers = Object.freeze(state.offers);
  const frozenReads = Object.freeze(state.skill_reads);
  const frozenRetry = Object.freeze(state.retry_wait!);

  apply(state,
    { type: "turn-changes", turn: 2, changes: [{ path: "b.ts", byteLength: 8, digest: "d2", checkpointId: "cp2" }] },
    { type: "tool-call", call: { id: "o2", name: "molis-suggest-scope" } },
    { type: "tool-result", callId: "o2", name: "molis-suggest-scope", outcome: "returned", text: offer("offer-2") },
    { type: "tool-call", call: { id: "s2", name: "read-capability", input: { ...read, input: { refs: ["s2"] } } } },
    { type: "tool-result", callId: "s2", name: "read-capability", outcome: "returned",
      text: JSON.stringify({ results: [{ ref: ref("second"), ok: true, name: "Second", body: "…" }] }) },
    { type: "retry-waiting", model: "m", attempt: 2, waitMs: 2000, retryAtMs: Date.parse("2026-10-23T10:01:30Z"), reason: "unavailable", why: "503" });

  assert.notEqual(state.turn_changes, frozenChanges);
  assert.notEqual(state.offers, frozenOffers);
  assert.notEqual(state.skill_reads, frozenReads);
  assert.notEqual(state.retry_wait, frozenRetry);
  assert.equal(frozenChanges.length, 1);
  assert.equal(frozenOffers.length, 1);
  assert.equal(frozenReads.length, 1);
  assert.equal(frozenRetry.attempt, 1);
  assert.equal(state.turn_changes.length, 2);
  assert.equal(state.offers.length, 2);
  assert.equal(state.skill_reads.length, 2);
  assert.equal(state.retry_wait?.attempt, 2);
});

test("CUI-16: two tools that use one call id each get their own result", () => {
  const state = emptyPrologueStreamState();
  apply(state, ...["glob", "read"].map(name => ({ type: "tool-call" as const, call: { id: "same", name } })),
    { type: "tool-result", callId: "same", name: "read", outcome: "failed", text: "No such entry" }, { type: "tool-result", callId: "same", name: "glob", outcome: "returned", text: "Ready" });
  assert.deepEqual(state.activity.map(step => [step.name, step.state, step.output]), [["glob", "completed", "Ready"], ["read", "failed", "No such entry"]]);
});
