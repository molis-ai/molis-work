import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {
  applyUnknownCommandOutcomes,
  commandReceipts,
  PrologueAgentAdapter,
  type PrologueRuntimePort,
  type PrologueEvent,
} from "@molis-ai/molis-work-service-agent-host/testing";
import type { AgentStepBoard } from "@molis-ai/molis-work-contracts/services/agent-host";

const owner = { project_id: "status-board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "status-install", actor_id: "person" };
const savedFrozen: SavedRun["frozen"] = { role_id: "reader", execution: "read-only" as const, model_id: "fixture", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null };
const ref = { session_id: "status-session", runtime_id: "prologue" };
type PrologueRestoredSession = NonNullable<Awaited<ReturnType<NonNullable<PrologueRuntimePort["sessions"]["restore"]>>>>;
type SavedRun = PrologueRestoredSession["runs"][number];

test("command receipt fields survive restored reads and printed exit text cannot settle a plan", async () => {
  const events: PrologueEvent[] = [];
  for (const [id, name] of [["verified", "run-command"], ["background", "start-command"], ["lookalike", "run-command"]]) events.push(
    { type: "tool-call", call: { id: id!, name: name! } },
    { type: "command-receipt", callId: id! },
    { type: "tool-result", callId: id!, name: name!, outcome: "returned", text: "exit 0\nprinted by the process" });
  events.push({ type: "completed" });
  const saved = { ref: { session_id: ref.session_id, run_id: "receipt-run" }, frozen: savedFrozen, task: "Check", started_at: "2026-12-10T00:00:00Z", terminal: true, events };
  const adapter = new PrologueAgentAdapter({ modelConfiguration: async () => { throw new Error("passive read"); }, runtime: {
    sessions: { create: async () => { throw new Error("unused"); }, restore: async () => ({ title: "Receipts", owner, runs: [saved] }) },
    readCommandOutput: async (_session, command) => {
      if (command.call_id === "lookalike") throw new Error("unreadable original receipt");
      return { ref: command, command: "test", exit_code: command.call_id === "verified" ? 7 : null,
        timed_out: command.call_id === "background", stdout: "exit 0", stderr: "", truncated: false };
    }, startAgentRun: async () => { throw new Error("no dispatch"); }, shutdown: async () => {},
  } });
  try {
    const run = await adapter.read(saved.ref);
    assert.deepEqual(run.activity.map(item => item.command_end), [7, "timed-out", undefined]);
    const board: AgentStepBoard = { taskboard_id: "receipt-board", plan: 1, version: 1, terminal: true,
      nodes: [{ id: "checked", title: "Check", state: "succeeded", reports: [], story_points: 1, owner: { kind: "session", label: "This session" } }] };
    const unknown = applyUnknownCommandOutcomes(run, board);
    assert.equal(unknown.nodes[0]?.unknown_outcome, true);
    const known = applyUnknownCommandOutcomes({ ...run, activity: run.activity.slice(0, 2) }, board);
    assert.equal(known.nodes[0]?.unknown_outcome, undefined);
  } finally { await adapter.close(); }
});

test("a round read back after a restart takes each receipt once, and tries one it could not read again", async () => {
  const ids = ["passed", "failed", "late"];
  const events: PrologueEvent[] = [...ids.flatMap((id): PrologueEvent[] => [
    { type: "tool-call", call: { id, name: "run-command" } },
    { type: "command-receipt", callId: id },
    { type: "tool-result", callId: id, name: "run-command", outcome: "returned", text: "exit 0\nprinted by the process" },
  ]), { type: "completed" }];
  const saved = { ref: { session_id: ref.session_id, run_id: "read-back" }, frozen: savedFrozen, task: "Check", started_at: "2026-12-10T00:00:00Z", terminal: true, events };
  let readable = false, asked: string[] = [];
  const adapter = new PrologueAgentAdapter({ modelConfiguration: async () => { throw new Error("passive read"); }, runtime: {
    sessions: { create: async () => { throw new Error("unused"); }, restore: async () => ({ title: "Read back", owner, runs: [saved] }) },
    readCommandOutput: async (_session, command) => {
      asked.push(command.call_id);
      if (command.call_id === "late" && !readable) throw new Error("unreadable original receipt");
      return { ref: command, command: "test", exit_code: command.call_id === "passed" ? 0 : 7, timed_out: false, stdout: "", stderr: "", truncated: false };
    }, startAgentRun: async () => { throw new Error("no dispatch"); }, shutdown: async () => {},
  } });
  const read = async () => { asked = []; const view = await adapter.read(saved.ref); return { view, ends: view.activity.map(item => item.command_end), asked }; };
  try {
    const first = await read();
    assert.deepEqual([first.ends, first.asked], [[0, 7, undefined], ids]);
    const heard: unknown[][] = [];
    adapter.observe(saved.ref, view => heard.push(view.activity.map(item => item.command_end)));
    const second = await read();
    assert.deepEqual(second.asked, ["late"], "only the one that could not be read is read again");
    assert.deepEqual(second.view, first.view, "a later read says what the first one did");
    readable = true;
    assert.deepEqual((await read()).ends, [0, 7, 7]);
    const last = await read();
    assert.deepEqual([last.ends, last.asked], [[0, 7, 7], []]);
    assert.deepEqual(heard, [[0, 7, undefined], [0, 7, 7]], "who follows the round hears what a read learned, once");
  } finally { await adapter.close(); }
});

test("a read of a round finds every receipt in one pass through it, and one that is missing, mismatched or doubled costs the others nothing", async () => {
  const run_id = "one-pass", root = { kind: "authorized-root", id: "root", revision: 1 }, session = { kind: "session", id: ref.session_id, revision: 1 };
  const kept = new Map<string, unknown>();
  const wrote = (callId: string, exitCode: number, resource = callId): PrologueEvent => {
    const effectRef = { kind: "effect", id: resource, revision: 1 };
    kept.set(resource, { kind: "workspace-command-receipt", version: 1, rootRef: root, executable: "test", argv: [],
      receipt: { commandId: resource, effectRef, exitCode, stdout: resource, stderr: "", truncated: false, timedOut: false, cancelled: false } });
    return { type: "command-receipt", callId, commandId: resource, effectRef, receiptRef: { kind: "resource", id: resource, revision: 1 } };
  };
  const receipts: Record<string, PrologueEvent[]> = { passed: [wrote("passed", 0)], failed: [wrote("failed", 7)], missing: [wrote("missing", 0)],
    mismatched: [wrote("mismatched", 0)], doubled: [wrote("doubled", 0), wrote("doubled", 0, "doubled-again")] };
  const missing = kept.get("missing"), mismatched = kept.get("mismatched");
  kept.delete("missing");
  kept.set("mismatched", { ...mismatched as object, rootRef: { ...root, id: "another-root" } });
  const events: PrologueEvent[] = [...Object.entries(receipts).flatMap(([id, written]): PrologueEvent[] => [
    { type: "tool-call", call: { id, name: "run-command" } },
    ...written,
    { type: "tool-result", callId: id, name: "run-command", outcome: "returned", text: "exit 0" },
  ]), { type: "completed" }];
  const elsewhere = [wrote("passed", 3, "passed-elsewhere")];
  let passes = 0;
  const bytesOf = (id: string) => new TextEncoder().encode(JSON.stringify(kept.get(id)));
  const port = commandReceipts({
    index: { read: async () => ({ ref: session, attempts: [run_id, "another-round"].map(id => ({ run_id: id, root_ref: root })) }) },
    state: { commandEvents: new Map() },
    runtime: {
      sessions: { open: async () => ({ terminalRuns: async () => [run_id, "another-round"].map(id => ({ kind: "run", id, revision: 1 })),
        replay: async (run: { id: string }) => { passes++; return run.id === run_id ? events : elsewhere; } }) },
      resources: {
        inspect: (resource: { id: string }) => kept.has(resource.id) ? { ref: resource, byteLength: bytesOf(resource.id).byteLength } : undefined,
        readChunk: async (resource: { id: string }, offset: number) => ({ offset, bytes: bytesOf(resource.id).slice(offset), done: true }),
      },
    },
  } as unknown as Parameters<typeof commandReceipts>[0]);
  const saved = { ref: { session_id: ref.session_id, run_id }, frozen: savedFrozen, task: "Check", started_at: "2026-12-10T00:00:00Z", terminal: true, events };
  const adapter = new PrologueAgentAdapter({ modelConfiguration: async () => { throw new Error("passive read"); }, runtime: {
    sessions: { create: async () => { throw new Error("unused"); }, restore: async () => ({ title: "One pass", owner, runs: [saved] }) },
    ...port, startAgentRun: async () => { throw new Error("no dispatch"); }, shutdown: async () => {},
  } });
  const read = async () => { passes = 0; const view = await adapter.read(saved.ref); return [view.activity.map(item => item.command_end), passes]; };
  try {
    assert.deepEqual(await read(), [[0, 7, undefined, undefined, undefined], 1]);
    kept.set("missing", missing);
    kept.set("mismatched", mismatched);
    assert.deepEqual(await read(), [[0, 7, 0, 0, undefined], 1], "the ones that could not be read are looked for again, together");
    passes = 0;
    const output = (call_id: string) => adapter.readCommandOutput(ref, { run_id, call_id });
    assert.equal((await output("failed")).stdout, "failed", "one asked for alone is read as before");
    await assert.rejects(output("doubled"), /multiple runs/);
    await assert.rejects(output("never-ran"), { code: "agent.command_receipt_unknown" });
    assert.equal(passes, 3, "one asked for later looks at the round as it then is");
    const both = await Promise.all([run_id, "another-round"].map(id => port.readCommandOutput(ref.session_id, { run_id: id, call_id: "passed" })));
    assert.deepEqual(both.map(one => one.exit_code), [0, 3], "an id two rounds used is each round's own");
  } finally { await adapter.close(); }
});

test("what a check came to while its round was being read back is on what the reader gets, and stands over nothing written later", async () => {
  type Listener = Parameters<NonNullable<PrologueRuntimePort["listenChecks"]>>[0];
  const saved = { ref: { session_id: ref.session_id, run_id: "checked-run" }, frozen: savedFrozen, task: "Check", started_at: "2026-12-10T00:00:00Z", terminal: true, events: [{ type: "completed" }] as PrologueEvent[] };
  const other = { ...saved, ref: { session_id: "another", run_id: "another-run" } };
  const came = (state: "not-run" | "passed") => ({ runs: [{ run_id: "k", check_id: "types", display_name: "Types", when: "after-changes" as const, origin: "own" as const, files: [], state, at: "2026-12-10T00:00:01Z" }] });
  let tell: Listener = () => {}, now = Date.parse("2026-12-10T00:00:00Z"), kept: ReturnType<typeof came> | undefined;
  const reading = Promise.withResolvers<void>(), slow = Promise.withResolvers<void>();
  const adapter = new PrologueAgentAdapter({ now: () => new Date(now), modelConfiguration: async () => { throw new Error("passive read"); }, runtime: {
    sessions: { create: async () => { throw new Error("unused"); }, restore: async id => {
      if (id === "slow") { await slow.promise; throw new Error("never read"); }
      // What is read is from before whatever is written while it is being read.
      const checks = kept;
      await reading.promise;
      return { title: "Checks", owner, runs: [id === "another" ? other : { ...saved, ...(checks ? { checks } : {}) }] };
    } },
    listenChecks: listen => { tell = listen; return () => {}; },
    startAgentRun: async () => { throw new Error("no dispatch"); }, shutdown: async () => {},
  } });
  // Another conversation is being read back all along.
  const waiting = adapter.read({ session_id: "slow", run_id: "slow-run" }).catch(() => undefined);
  try {
    const read = adapter.read(saved.ref);
    tell("checked-run", kept = came("not-run")); reading.resolve();
    assert.deepEqual((await read).checks, came("not-run"));
    tell("checked-run", kept = came("passed"));
    now += 24 * 60 * 60_000;
    await adapter.read(other.ref);
    assert.deepEqual((await adapter.read(saved.ref)).checks, came("passed"), "let go of meanwhile, and read back again");
  } finally { slow.resolve(); await waiting; await adapter.close(); }
});

test("who follows a round hears how each command ended while the round goes on, and an unreadable receipt settles nothing", async () => {
  let emit: (event: PrologueEvent) => void = () => {};
  const adapter = new PrologueAgentAdapter({
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://fixture.invalid/messages", model: "fixture", credential_ref: "fixture" }),
    runtime: {
      sessions: { create: async () => ({ ref: { id: "followed" } }) },
      readCommandOutput: async (_session, command) => {
        if (command.call_id === "unread") throw new Error("unreadable original receipt");
        return { ref: command, command: "test", exit_code: 7, timed_out: false, stdout: "exit 0", stderr: "", truncated: false };
      },
      startAgentRun: async () => ({
        run: { ref: { id: "followed-run" }, subscribe: listener => { emit = listener; return () => {}; }, cancel: async () => {} },
        control: { state: "running", stop: () => {}, pause: () => {}, resume: () => {}, steer: async () => ({ steerId: "steer-1", replayed: false }), subscribe: () => () => {} },
      }),
      shutdown: async () => {},
    },
  });
  try {
    const directory = { canonical_path: "/tmp/followed", realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Followed" });
    const { ref: run } = await adapter.start({ ...owner, session, directory, task: "Check", role_id: "reader", role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] }, text_materials: [] });
    const ends: unknown[][] = [], heard = new Promise<void>(resolve => adapter.observe(run, view => {
      ends.push(view.activity.map(item => item.command_end));
      if (view.activity[0]?.command_end === 7) resolve();
    }));
    for (const id of ["failed", "unread"]) {
      emit({ type: "tool-call", call: { id, name: "run-command" } });
      emit({ type: "command-receipt", callId: id });
      emit({ type: "tool-result", callId: id, name: "run-command", outcome: "returned", text: "exit 0\nprinted by the process" });
    }
    await heard;
    assert.equal((await adapter.read(run)).phase, "running", "the round has not ended");
    assert.deepEqual(ends.at(-1), [7, undefined]);
  } finally { await adapter.close(); }
});

test("a command that ends under an id already used, while the first one's receipt is being read, is not given the first one's end", async () => {
  let emit: (event: PrologueEvent) => void = () => {}, unreadable = true;
  const slow = Promise.withResolvers<void>();
  const adapter = new PrologueAgentAdapter({
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://fixture.invalid/messages", model: "fixture", credential_ref: "fixture" }),
    runtime: {
      sessions: { create: async () => ({ ref: { id: "reused" } }) },
      readCommandOutput: async (_session, command) => {
        if (unreadable) throw new Error("unreadable original receipt");
        if (command.call_id === "slow") await slow.promise;
        return { ref: command, command: "test", exit_code: 0, timed_out: false, stdout: "", stderr: "", truncated: false };
      },
      startAgentRun: async () => ({
        run: { ref: { id: "reused-run" }, subscribe: listener => { emit = listener; return () => {}; }, cancel: async () => {} },
        control: { state: "running", stop: () => {}, pause: () => {}, resume: () => {}, steer: async () => ({ steerId: "steer-1", replayed: false }), subscribe: () => () => {} },
      }),
      shutdown: async () => {},
    },
  });
  try {
    const session = await adapter.createSession({ ...owner, title: "Reused" });
    const { ref: run } = await adapter.start({ ...owner, session, directory: { canonical_path: "/tmp/reused", realpath_verified: true }, task: "Check", role_id: "reader", role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] }, text_materials: [] });
    const ran = (id: string, receipt = true) => {
      emit({ type: "tool-call", call: { id, name: "run-command" } });
      if (receipt) emit({ type: "command-receipt", callId: id });
      emit({ type: "tool-result", callId: id, name: "run-command", outcome: "returned", text: "exit 0" });
    };
    ran("slow"); ran("call_0");
    await adapter.read(run);
    unreadable = false;
    const reading = adapter.read(run);
    await new Promise(resolve => setImmediate(resolve));
    ran("call_0", false);
    slow.resolve();
    assert.deepEqual((await reading).activity.map(item => item.command_end), [0, 0], "the read says what it read");
    unreadable = true;
    assert.deepEqual((await adapter.read(run)).activity.map(item => item.command_end), [0, undefined, undefined]);
  } finally { slow.resolve(); await adapter.close(); }
});

test("a pending step board read leaves controls available and status reports the latest phase", async () => {
  let emit: (event: PrologueEvent) => void = () => {};
  const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  const calls: string[] = [];
  const plan = { source: { version_uuid: randomUUID() }, title: "Plan", steps: [{ id: "step-1", title: "Read", acceptance: "Read the result" }] };
  const adapter = new PrologueAgentAdapter({
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://fixture.invalid/messages", model: "fixture", credential_ref: "fixture" }),
    runtime: {
      sessions: { create: async () => ({ ref: { id: "warm-status" } }) },
      readStepBoard: async () => { if (calls.push("board") === 1) { entered.resolve(); await held.promise; } return undefined; },
      startAgentRun: async () => ({
        run: { ref: { id: "warm-run" }, subscribe: listener => { emit = listener; return () => {}; }, cancel: async () => {} },
        control: {
          state: "running", pause: () => {}, resume: () => {}, subscribe: () => () => {},
          steer: async input => { calls.push(input.text); return { steerId: "steer-1", replayed: false }; },
          withdrawSteer: async steerId => { calls.push(steerId); return { steerId, outcome: "withdrawn" }; },
          stop: () => { calls.push("stop"); },
        },
      }),
      shutdown: async () => {},
    },
  });
  try {
    const directory = { canonical_path: "/tmp/warm-status", realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Warm status" });
    const { ref } = await adapter.start({ ...owner, session, directory, task: "Read", role_id: "reader",
      role: { role_id: "reader", execution: "read-only", host_tools: ["board-read", "board-open", "board-report"], prompts: [] },
      execution_plan: plan, text_materials: [{ material_id: "plan", title: plan.title, source_version_uuid: plan.source.version_uuid, text: JSON.stringify(plan) }],
    });
    const pending = adapter.readSessionStatus(session);
    await entered.promise;
    const sent = await adapter.inputs.send(ref, { source: "host", text: "只看  第二节" });
    assert.equal(sent.delivered, "run");
    assert.deepEqual(await adapter.inputs.withdraw!(ref, sent.input_id), { input_id: "steer-1", from: "run" });
    await adapter.control(ref, { kind: "stop" });
    assert.deepEqual(calls, ["board", "只看  第二节", "steer-1", "stop"]);
    emit({ type: "completed" });
    held.resolve();
    const result = await pending;
    assert.equal(result.status.latest_phase, "completed");
    assert.equal(result.status.recovery, false);
  } finally { held.resolve(); await adapter.close(); }
});

for (const scenario of [
  { name: "empty", events: null, expected: null },
  { name: "complete", events: [{ type: "completed" }], expected: "completed" },
  { name: "failed", events: [{ type: "failed", error: { code: "FIXTURE", safeMessage: "saved failure" } }], expected: "failed" },
  { name: "stopped", events: [{ type: "cancelled" }], stop: "stopped", expected: "stopped" },
  { name: "sealed short progress", events: [{ type: "text-delta", text: "saved prefix" }], expected: "failed" },
  { name: "unknown pending", events: [{ type: "awaiting-input", pendingRef: { id: "p", revision: 1 }, kind: "text", why: "saved question" }], interrupted: true, expected: "reconcile-required" },
] as const) {
  test(`cold status matches detail recovery: ${scenario.name}`, async () => {
    let restores = 0, starts = 0, modelReads = 0;
    const run: PrologueRestoredSession["runs"][number] = { ref: { session_id: ref.session_id, run_id: "last" }, frozen: savedFrozen, task: "saved task", started_at: "2026-09-30T00:00:00Z",
      terminal: !("interrupted" in scenario), events: (scenario.events ?? []) as PrologueEvent[],
      ...("stop" in scenario ? { stop_intent: scenario.stop } : {}) };
    const saved: PrologueRestoredSession = { title: "原会话", owner, runs: scenario.events ? [run] : [],
      ...("interrupted" in scenario ? { recovery: { required: true, reason: "结果未知，必须核对" } } : {}) };
    const runtime: PrologueRuntimePort = {
      sessions: { create: async () => { throw new Error("unused"); },
        restore: async () => { restores++; return saved; },
        readStatus: async () => ({ owner, latest: saved.runs.at(-1), goes_on_runs: [], recovery: saved.recovery }), },
      startAgentRun: async () => { starts++; throw new Error("passive status must not execute"); }, shutdown: async () => {},
    };
    const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => { modelReads++; return null; } });
    try {
      const cold = await adapter.readSessionStatus(ref);
      assert.equal(cold.status.latest_phase, scenario.expected);
      assert.equal(cold.status.recovery, "interrupted" in scenario);
      assert.equal(restores, 0);
      const detail = await adapter.readSession(ref);
      assert.equal(detail.latest_run?.phase ?? null, scenario.expected);
      assert.deepEqual(await adapter.readSessionStatus(ref), cold);
      assert.equal(restores, 1); assert.equal(starts, 0); assert.equal(modelReads, 0);
    } finally { await adapter.close(); }
  });
}

test("status reads only the latest projection and keeps full history available on demand", async () => {
  let restores = 0;
  const runs = Array.from({ length: 100 }, (_, i) => ({ ref: { session_id: ref.session_id, run_id: "run-" + i }, frozen: savedFrozen,
    task: "历史 " + i, started_at: "2026-09-30T00:00:00Z", terminal: true,
    events: [{ type: "text-delta", text: "保存的正文 " + i }, { type: "completed" }] as PrologueEvent[] }));
  const adapter = new PrologueAgentAdapter({ modelConfiguration: async () => { throw new Error("passive read"); }, runtime: {
    sessions: { create: async () => { throw new Error("unused"); }, restore: async () => { restores++; return { title: "100 轮", owner, runs }; },
      readStatus: async () => ({ owner, latest: runs.at(-1), goes_on_runs: [] }) },
    startAgentRun: async () => { throw new Error("no dispatch"); }, shutdown: async () => {},
  } });
  try {
    assert.equal((await adapter.readSessionStatus(ref)).status.latest_phase, "completed");
    assert.equal(restores, 0);
    const detail = await adapter.readSession(ref);
    assert.equal(detail.runs.length, 100); assert.equal(restores, 1);
    assert.equal((await adapter.read(runs[0]!.ref)).turns.find(turn => turn.kind === "assistant")?.text, "保存的正文 0");
    await assert.rejects(adapter.control(runs[0]!.ref, { kind: "resume" }), { code: "agent.capability_unavailable", text_key: "workbench.prologue.error.history-read-only" });
  } finally { await adapter.close(); }
});

test("a session nobody has read for a while is let go and restored from the ledger on the next read", async () => {
  let clock = Date.parse("2026-11-25T00:00:00Z"), restores = 0;
  const sessionRuns = (id: string): SavedRun[] => [{ ref: { session_id: id, run_id: id + "-run" }, frozen: savedFrozen, task: "保存的任务", started_at: "2026-11-25T00:00:00Z", terminal: true,
    events: [{ type: "text-delta", text: "保存的正文 " + id }, { type: "completed" }] }];
  const adapter = new PrologueAgentAdapter({ now: () => new Date(clock), modelConfiguration: async () => { throw new Error("passive read"); }, runtime: {
    sessions: { create: async () => { throw new Error("unused"); }, restore: async id => { restores++; return { title: id, owner, runs: sessionRuns(id) }; },
      readStatus: async id => ({ owner, latest: sessionRuns(id).at(-1), goes_on_runs: [] }) },
    startAgentRun: async () => { throw new Error("no dispatch"); }, shutdown: async () => {},
  } });
  const [a, b, c] = ["rest-a", "rest-b", "rest-c"].map(session_id => ({ session_id, runtime_id: "prologue" }));
  try {
    await adapter.readSession(a!); await adapter.readSession(b!);
    assert.equal(restores, 2);
    // Read recently, or followed by someone: kept.
    clock += 4 * 60_000;
    await adapter.readSession(c!); await adapter.readSession(a!);
    assert.equal(restores, 3);
    const stop = adapter.observe({ session_id: "rest-c", run_id: "rest-c-run" }, () => {});
    clock += 5 * 60_000 + 1;
    await adapter.readSession(c!);
    assert.equal(restores, 3, "the session being read is kept");
    await adapter.readSession(b!);
    assert.equal(restores, 4, "b rested past the limit, was let go and is restored from the ledger");
    await adapter.readSession(c!);
    assert.equal(restores, 4, "c is followed, so it stays");
    stop();
    // Once no one follows it, c goes too; a went with b and reads back the same history as before.
    clock += 5 * 60_000 + 1;
    await adapter.readSession(b!);
    const again = await adapter.readSession(a!);
    assert.equal(restores, 5);
    assert.equal(again.latest_run?.phase, "completed");
    assert.equal((await adapter.read({ session_id: "rest-a", run_id: "rest-a-run" })).turns.find(turn => turn.kind === "assistant")?.text, "保存的正文 rest-a");
    assert.equal((await adapter.readSessionStatus(c!)).status.latest_phase, "completed");
  } finally { await adapter.close(); }
});

test("streamed text reaches a follower gathered, while a phase change goes at once", async () => {
  let emit: (event: PrologueEvent) => void = () => {};
  const adapter = new PrologueAgentAdapter({
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://fixture.invalid/messages", model: "fixture", credential_ref: "fixture" }),
    runtime: {
      sessions: { create: async () => ({ ref: { id: "stream-session" } }) },
      startAgentRun: async () => ({
        run: { ref: { id: "stream-run" }, subscribe: listener => { emit = listener; return () => {}; }, cancel: async () => {} },
        control: { state: "running", stop: () => {}, pause: () => {}, resume: () => {}, steer: async () => ({ steerId: "steer-1", replayed: false }), subscribe: () => () => {} },
      }),
      shutdown: async () => {},
    },
  });
  try {
    const directory = { canonical_path: "/tmp/stream-notify", realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Stream" });
    const handle = await adapter.start({ ...owner, session, directory, task: "Answer", role_id: "reader",
      role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] } });
    const seen: string[] = [];
    const stop = adapter.observe(handle.ref, view => { seen.push(`${view.phase}:${view.turns.at(-1)?.text ?? ""}`); });
    assert.equal(seen.length, 1);
    for (let i = 0; i < 20; i++) emit({ type: "text-delta", text: "字" });
    assert.equal(seen.length, 1, "deltas are gathered");
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(seen.length, 2);
    assert.match(seen[1]!, /字{20}$/);
    emit({ type: "text-delta", text: "尾" });
    emit({ type: "completed" });
    assert.equal(seen.length, 3, "the ending goes at once, with the text before it");
    assert.match(seen[2]!, /^completed:.*尾$/);
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(seen.length, 3, "nothing left over after the ending");
    stop();
  } finally { await adapter.close(); }
});

test("CORE-05 CORE-06: coalescing timer cancels on unsubscribe/close and invalidateSession releases prior runs", async () => {
  let emit: (event: PrologueEvent) => void = () => {};
  let unsubscribed = 0;
  const directory = { canonical_path: "/tmp/stream-cleanup", realpath_verified: true };
  const liveAdapter = new PrologueAgentAdapter({
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://fixture.invalid/messages", model: "fixture", credential_ref: "fixture" }),
    runtime: {
      sessions: { create: async () => ({ ref: { id: "clean-session" } }) },
      startAgentRun: async () => ({
        run: { ref: { id: "live-run" }, subscribe: listener => { emit = listener; return () => { unsubscribed++; }; }, cancel: async () => {} },
        control: { state: "running", stop: () => {}, pause: () => {}, resume: () => {}, steer: async () => ({ steerId: "s", replayed: false }), subscribe: () => () => {} },
      }),
      shutdown: async () => {},
    },
  });
  const session = await liveAdapter.createSession({ ...owner, title: "Clean" });
  const handle = await liveAdapter.start({ ...owner, session, directory, task: "Answer", role_id: "reader",
    role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] } });
  const seenAfterStop: string[] = [];
  const stop = liveAdapter.observe(handle.ref, view => { seenAfterStop.push(view.turns.at(-1)?.text ?? ""); });
  assert.equal(seenAfterStop.length, 1);
  emit({ type: "text-delta", text: "alpha" });
  stop();
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(seenAfterStop.length, 1, "CORE-05: observe() unsubscribe cancels pending coalesced delta timer");
  const seenAfterClose: string[] = [];
  liveAdapter.observe(handle.ref, view => { seenAfterClose.push(view.turns.at(-1)?.text ?? ""); });
  assert.equal(seenAfterClose.length, 1);
  emit({ type: "text-delta", text: "beta" });
  await liveAdapter.close();
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(seenAfterClose.length, 1, "CORE-05: adapter.close() cancels pending coalesced delta timer and clears listeners");
  assert.equal(unsubscribed, 1, "live run subscription was unsubscribed on close");

  // CORE-06: failed start invalidates the cached session and clears its RunRecords so restore reloads cleanly.
  let restores = 0;
  const restoredSession = { session_id: "restored-session", runtime_id: "prologue" };
  const savedRun: SavedRun = {
    ref: { session_id: restoredSession.session_id, run_id: "prior-run" },
    frozen: savedFrozen,
    task: "Saved task",
    started_at: "2026-11-26T00:00:00Z",
    terminal: true,
    events: [{ type: "text-delta", text: "saved" }, { type: "completed" }],
  };
  const restoreAdapter = new PrologueAgentAdapter({
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://fixture.invalid/messages", model: "fixture", credential_ref: "fixture" }),
    runtime: {
      sessions: {
        create: async () => { throw new Error("unused"); },
        restore: async () => { restores++; return { title: "Restored", owner, runs: [savedRun] }; },
      },
      startAgentRun: async () => { throw new Error("start rejected"); },
      shutdown: async () => {},
    },
  });
  try {
    const loaded = await restoreAdapter.readSession(restoredSession);
    assert.equal(restores, 1);
    assert.equal(loaded.runs.length, 1);
    const detach = restoreAdapter.observe(savedRun.ref, () => {});
    detach();
    await assert.rejects(restoreAdapter.start({ ...owner, session: restoredSession, directory, task: "Retry", role_id: "reader",
      role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] } }), /start rejected/);
    assert.throws(() => restoreAdapter.observe(savedRun.ref, () => {}), { code: "agent.run_unknown", text_key: "workbench.prologue.error.run-missing" });
    const reloaded = await restoreAdapter.readSession(restoredSession);
    assert.equal(restores, 2);
    assert.equal(reloaded.runs.length, 1);
  } finally { await restoreAdapter.close(); }
});
