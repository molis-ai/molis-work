// 91-2 C1: a plugin page follows a round of its own plugin's session as frames; the Host checks the page before every frame.
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { PrologueAgentAdapter, runViewVersion, type PrologueEvent } from "@molis-ai/molis-work-service-agent-host";
import { roundHandle, waitForRunChange } from "@molis-ai/molis-work-service-agent-host/testing";
import { agentRunPatch, applyAgentRunFrame, type AgentRunStreamFrame, type AgentRunView, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { followPluginRun } from "../apps/local-host/dist/plugin-run-stream.js";

const owner = { project_id: "project-one", plugin_id: "plugin-one", install_id: "install-one", actor_id: "person-one" };
const session = { runtime_id: "prologue", session_id: "s1" }, run = { session_id: "s1", run_id: "r1" };
const turn = (n: number, text = `turn ${n}`) => ({ turn_id: `t${n}`, kind: "assistant" as const, text, at: null });
const step = (n: number, state = "started") => ({ call_id: `c${n}`, name: "read", target: "", state, summary: "read", at: null }) as AgentRunView["activity"][number];
const view = (parts: Partial<AgentRunView>): AgentRunView => ({ ref: run, phase: "running", turns: [], activity: [], awaiting_input: [], ended_at: null, ...parts }) as unknown as AgentRunView;

function page(over: Partial<typeof owner> = {}) {
  const life = new AbortController();
  let checks = 0;
  return { life, checks: () => checks, page: { ...owner, ...over, signal: life.signal, async beforeEffect() { checks++; life.signal.throwIfAborted(); } } };
}

function fakeAdapter(first: AgentRunView) {
  const listeners = new Set<(view: AgentRunView) => void>();
  let current = first;
  const adapter = {
    readSession: async () => ({ owner, runs: [run] }),
    observe: (_run: unknown, listener: (view: AgentRunView) => void) => { listeners.add(listener); listener(current); return () => listeners.delete(listener); },
  } as unknown as AgentRuntimeAdapter;
  return { adapter, publish(next: AgentRunView) { current = next; for (const listener of listeners) listener(next); }, listening: () => listeners.size };
}

function response(write: (data: string) => boolean = () => true) {
  const output = new ServerResponse(new IncomingMessage(new Socket()));
  const frames: AgentRunStreamFrame[] = [];
  output.write = ((data: string) => { frames.push(JSON.parse(data.slice("data: ".length))); return write(data); }) as typeof output.write;
  output.flushHeaders = () => {};
  return { output, frames };
}

test("a patch carries only what changed and rebuilds the same view", () => {
  const a = view({ turns: [turn(1)], activity: [step(1)], sleeping_until: "2026-12-14T00:00:00.000Z" } as Partial<AgentRunView>);
  assert.equal(agentRunPatch(a, { ...a }), undefined, "the same entries and values are no change");
  const b = view({ ...a, turns: [a.turns[0]!, turn(2)], activity: [step(1, "completed")], phase: "completed" } as Partial<AgentRunView>);
  delete (b as { sleeping_until?: string }).sleeping_until;
  const patch = agentRunPatch(a, b)!;
  assert.deepEqual(patch, { type: "patch", fields: { phase: "completed" }, removed: ["sleeping_until"],
    turns: { from: 1, entries: [turn(2)] }, activity: { from: 0, entries: [step(1, "completed")] } });
  assert.deepEqual(applyAgentRunFrame(a, JSON.parse(JSON.stringify(patch))), b);
});

test("a page follows its own round: the whole view, then changes, then end; every frame is checked first", async () => {
  const runs = fakeAdapter(view({ turns: [turn(1)] })), grant = page(), { output, frames } = response();
  const following = followPluginRun(grant.page, runs.adapter, session, run, output);
  await setImmediate();
  runs.publish(view({ turns: [turn(1), turn(2, "partial")] }));
  await setImmediate();
  runs.publish(view({ turns: [turn(1), turn(2, "partial answer")], phase: "completed", ended_at: "2026-12-14T00:00:01.000Z" }));
  await following;
  assert.deepEqual(frames.map(frame => frame.type), ["view", "patch", "patch", "end"]);
  let rebuilt: AgentRunView | undefined;
  for (const frame of frames) rebuilt = applyAgentRunFrame(rebuilt, frame);
  assert.deepEqual(rebuilt, view({ turns: [turn(1), turn(2, "partial answer")], phase: "completed", ended_at: "2026-12-14T00:00:01.000Z" }));
  assert.ok(grant.checks() >= 4, "the page's grant is checked before it opens and before each frame");
  assert.equal(runs.listening(), 0, "the round is no longer observed once the stream ends");
});

test("CUI-02: only SDK publication advances a page past a control or tool boundary", async t => {
  let emit: (event: PrologueEvent) => void, changed: () => void;
  const control = { state: "running", subscribe(listener: () => void) { changed = listener; return () => {}; } };
  const started = { control, run: { ref: { id: run.run_id }, subscribe(listener: typeof emit) { emit = listener; return () => {}; } } };
  const adapter = new PrologueAgentAdapter({
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://fixture.invalid", model: "offline", credential_ref: "fixture" }),
    runtime: { sessions: { create: async () => ({ ref: { id: session.session_id } }) }, shutdown: async () => {},
      startAgentRun: async input => roundHandle({ effects: {} } as never, input, { started, session: { ref: { id: session.session_id } },
        actionReviews: { observeReconciliation: () => () => {} }, hostStop: () => undefined } as never) },
  });
  const grant = page(), { output, frames } = response();
  t.after(async () => { grant.life.abort(); await adapter.close(); });
  const directory = { canonical_path: "/tmp/stream-notify", realpath_verified: true };
  const created = await adapter.createSession({ ...owner, directory, title: "Stream" });
  await adapter.start({ ...owner, session: created, directory, task: "Check", role_id: "reader",
    role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] } });
  const following = followPluginRun(grant.page, adapter, created, run, output);
  const current = () => frames.reduce<AgentRunView | undefined>(applyAgentRunFrame, undefined)!;
  await setImmediate();
  control.state = "paused"; changed!();
  await setImmediate();
  assert.equal(current().phase, "running", "raw control arrived before its journal block");
  emit!({ type: "agent-control", state: "paused" });
  await setImmediate();
  assert.equal(current().phase, "paused");
  control.state = "running"; changed!();
  await setImmediate();
  assert.equal(current().phase, "paused");
  emit!({ type: "agent-control", state: "running" });
  emit!({ type: "text-delta", text: "正在检查" });
  emit!({ type: "tool-generation", index: 0, name: "run-command", callId: "c", bytes: 17, phase: "ready", target: "node" });
  await setImmediate();
  const draft = current();
  assert.equal(draft.phase, "running");
  assert.equal(draft.turns.at(-1)?.text, "正在检查");
  assert.equal(draft.tool_previews?.[0]?.target, "node");
  assert.deepEqual(draft.activity, []);
  emit!({ type: "tool-call", call: { name: "run-command", id: "c" } });
  await setImmediate();
  assert.equal(current().tool_previews, undefined);
  assert.equal(current().activity[0]?.state, "started");
  const progress = { type: "command-progress", phase: "running", callId: "c", commandId: "cmd" } as const;
  emit!({ ...progress, bytes: 5, tail: ["first"] });
  emit!({ ...progress, bytes: 12, tail: ["last"] });
  await setImmediate();
  assert.deepEqual(current().command_preview, { call_id: "c", command_id: "cmd", bytes: 12, tail: ["last"] });
  assert.deepEqual(current().command_outputs, []);
  emit!({ type: "command-receipt", callId: "c" });
  emit!({ type: "tool-result", callId: "c", name: "run-command", text: "done", outcome: "returned" });
  await setImmediate();
  assert.equal(current().command_preview, undefined);
  assert.deepEqual(current().command_outputs, [{ call_id: "c", run_id: run.run_id }]);
  const child = { kind: "subagent", id: "child", revision: 1 };
  for (const event of [{ type: "subagent-started", ref: child, key: "check" }, { type: "subagent-ended", ref: child, state: "completed" }]) {
    const waiting = waitForRunChange(adapter, run, runViewVersion(current()), 5000, AbortSignal.timeout(2000));
    emit!(event);
    assert.equal((await waiting).view.activity.at(-1)?.state, event.type === "subagent-started" ? "started" : "completed");
  }
  control.state = "completed"; changed!();
  await setImmediate();
  assert.equal(current().phase, "running");
  emit!({ type: "completed" });
  await following;
  assert.equal(current().phase, "completed");
  assert.equal(frames.at(-1)?.type, "end");
});

test("CUI-02: a fresh view replaces the lost suffix and ends only for a sealed round, even without display timing", async () => {
  for (const terminal of [true, false]) {
    const frozen: AgentRunView["frozen"] = { workspace: "none", role_id: "reader", execution: "read-only", model_id: "fixture", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null };
    const saved = { ref: run, frozen, task: "Check", started_at: "2026-12-10T00:00:00Z", terminal, events: [
      { type: "text-delta", text: "保存的前缀" }, { type: "tool-call", call: { id: "c", name: "read" } },
      { type: "tool-generation", index: 0, name: "read", bytes: 4, phase: "receiving" },
    ] };
    const unused = async (): Promise<never> => { throw new Error("passive restore"); };
    const adapter = new PrologueAgentAdapter({ modelConfiguration: unused, runtime: { startAgentRun: unused, shutdown: async () => {},
      sessions: { create: unused, restore: async () => ({ title: "Stream", owner, runs: [saved] }) } } });
    const grant = page(), { output, frames } = response();
    try {
      const following = followPluginRun(grant.page, adapter, session, run, output);
      await setImmediate();
      grant.life.abort();
      await following;
      assert.deepEqual(frames.map(frame => frame.type), terminal ? ["view", "end"] : ["view"]);
      const restored = applyAgentRunFrame(view({ turns: [turn(1, "保存的前缀和丢失的后缀")] }), frames[0]!)!;
      assert.equal(restored.turns.at(-1)?.text, "保存的前缀");
      assert.equal(restored.activity[0]?.state, "unknown");
      assert.equal(restored.tool_previews, undefined);
      assert.equal(restored.ended_at, null);
      assert.equal(restored.phase, terminal ? "failed" : "reconcile-required");
    } finally { await adapter.close(); }
  }
});

test("a restored ending waits for the page grant again after a blocked write", async () => {
  const runs = fakeAdapter(view({ phase: "completed" })), grant = page(), { output, frames } = response(() => false);
  const following = followPluginRun(grant.page, runs.adapter, session, run, output);
  await setImmediate();
  grant.page.beforeEffect = async () => { grant.life.abort(); grant.life.signal.throwIfAborted(); };
  output.emit("drain");
  await following;
  assert.deepEqual(frames.map(frame => frame.type), ["view"]);
  assert.equal(runs.listening(), 0);
});

test("a round of another plugin, installation, person or project is refused before anything is sent", async () => {
  for (const other of [{ plugin_id: "plugin-two" }, { install_id: "install-two" }, { actor_id: "person-two" }, { project_id: "project-two" }]) {
    const runs = fakeAdapter(view({})), { output, frames } = response();
    await assert.rejects(followPluginRun(page(other).page, runs.adapter, session, run, output), { code: "actions.forbidden" });
    assert.deepEqual(frames, []);
    assert.equal(runs.listening(), 0);
  }
  const runs = fakeAdapter(view({})), { output } = response();
  await assert.rejects(followPluginRun(page().page, runs.adapter, session, { session_id: "s1", run_id: "elsewhere" }, output), { code: "actions.forbidden" });
});

test("a withdrawn page ends the stream without end, and a slow page gets one frame with everything since its last", async () => {
  let drained = false;
  const runs = fakeAdapter(view({ turns: [turn(1)] })), grant = page(), { output, frames } = response(() => drained);
  const following = followPluginRun(grant.page, runs.adapter, session, run, output);
  await setImmediate();
  for (const text of ["a", "ab", "abc"]) runs.publish(view({ turns: [turn(1), turn(2, text)] }));
  await setImmediate();
  assert.equal(frames.length, 1, "nothing queues behind a page that has not read");
  drained = true; output.emit("drain");
  await setImmediate();
  assert.deepEqual(frames.map(frame => frame.type), ["view", "patch"]);
  assert.deepEqual(applyAgentRunFrame(applyAgentRunFrame(undefined, frames[0]!), frames[1]!)?.turns, [turn(1), turn(2, "abc")]);
  grant.life.abort();
  await following;
  assert.ok(!frames.some(frame => frame.type === "end"), "a cut stream says nothing about the round's end");
  assert.equal(runs.listening(), 0);
});

// The page's own transport guard lets it ask for a run stream: only a GET of that one path, only from a page that is open. Which round it
// may follow is the stream's own check above.
test("S-plugin-run-stream: the plugin page guard admits the stream request of an open page and nothing else on that path", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pluginPageRequest, pluginPagesFor } = await import("@molis-ai/molis-work-app-local-host");
  const home = mkdtempSync(join(tmpdir(), "molis-work-run-stream-guard-"));
  try {
    const authority = pluginPagesFor(home), plugin = "5a2626f9-f7d8-48cb-9601-e71483954f68";
    authority.connect({ manifest: { plugin_uuid: plugin, ui: {}, actions: [], routes: [] } as never, install_id: "install-one", project_id: null, actor_id: "web-user", assertCurrent() {} });
    const opened = authority.open(plugin, null, "web-user");
    const request = (pageId: string, method: string) => ({ headers: { "x-molis-plugin-page": pageId }, method }) as unknown as IncomingMessage;
    const url = new URL("http://127.0.0.1/api/host/plugin-run-stream?session_id=s1&run_id=r1");
    const admitted = request(opened.page_id, "GET");
    await authority.bind(admitted, url);
    assert.ok(pluginPageRequest(admitted), "the open page's stream request is bound to that page");
    await assert.rejects(authority.bind(request(opened.page_id, "POST"), url), { code: "actions.forbidden" });
    await assert.rejects(authority.bind(request("not-an-open-page", "GET"), url), { code: "actions.forbidden" });
    await authority.finish(opened.page_id, undefined);
    await assert.rejects(authority.bind(request(opened.page_id, "GET"), url), { code: "actions.forbidden" }, "a closed page has no stream");
  } finally { rmSync(home, { recursive: true, force: true }); }
});
