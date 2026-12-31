// 91-2 C1: a plugin page follows a round of its own plugin's session as frames; the Host checks the page before every frame.
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { PrologueAgentAdapter, runViewVersion, type PrologueEvent, roundHandle, waitForRunChange } from "@molis-ai/molis-work-service-agent-host/testing";
import { agentRunPatch, applyAgentRunFrame, type AgentRunStreamFrame, type AgentRunView, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { createRoundState } from "../horizontal/agent-host/dist/adapters/prologue-node-kit.js";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { BUILDER_PLUGIN_ID, PLUGIN_STUDIO_INSTALL_ID, studioDraftInstallId } from "@molis-ai/molis-work-plugin-studio";
import { followPluginRun } from "../apps/local-host/dist/plugin-page-http.js";

const owner = { project_id: "project-one", plugin_id: "plugin-one", install_id: "install-one", actor_id: "person-one" };
const session = { runtime_id: "prologue", session_id: "s1" }, run = { session_id: "s1", run_id: "r1" };
const turn = (n: number, text = `turn ${n}`) => ({ turn_id: `t${n}`, kind: "assistant" as const, text, at: null });
const step = (n: number, state = "started") => ({ call_id: `c${n}`, name: "read", target: "", state, summary: "read", at: null }) as AgentRunView["activity"][number];
const view = (parts: Partial<AgentRunView>): AgentRunView => ({ ref: run, phase: "running", turns: [], activity: [], awaiting_input: [], ended_at: null, ...parts }) as unknown as AgentRunView;

function page(over: Partial<Omit<typeof owner, "project_id">> & { project_id?: string | null } = {}) {
  const life = new AbortController();
  let checks = 0;
  return { life, checks: () => checks, page: { ...owner, ...over, signal: life.signal, async beforeEffect() { checks++; life.signal.throwIfAborted(); } } };
}

function fakeAdapter(first: AgentRunView, sessionOwner: object = owner) {
  const listeners = new Set<(view: AgentRunView) => void>();
  let current = first;
  const adapter = {
    readSession: async () => ({ owner: sessionOwner, runs: [run] }),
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

test("agentRunPatch removes fields that transition to explicit undefined own properties across JSON round-trip", () => {
  const before = view({
    phase: "stopped",
    stop_reason: "已停止",
    stop_category: "stopped",
    stop_reason_code: "person",
  });
  const after = view({
    ...before,
    phase: "running",
    stop_reason: undefined,
    stop_category: undefined,
    stop_reason_code: undefined,
  });
  const patch = agentRunPatch(before, after);
  assert.ok(patch && patch.type === "patch");
  assert.deepEqual(patch.fields, { phase: "running" });
  assert.deepEqual([...(patch.removed ?? [])].sort(), ["stop_category", "stop_reason", "stop_reason_code"]);
  const rebuilt = applyAgentRunFrame(before, JSON.parse(JSON.stringify(patch)) as AgentRunStreamFrame)!;
  assert.equal(rebuilt.phase, "running");
  assert.equal(rebuilt.stop_reason, undefined);
  assert.equal(rebuilt.stop_category, undefined);
  assert.equal(rebuilt.stop_reason_code, undefined);
  assert.equal("stop_reason" in rebuilt, false);
  assert.equal("stop_category" in rebuilt, false);
  assert.equal("stop_reason_code" in rebuilt, false);
  assert.equal(agentRunPatch(after, { ...after }), undefined, "matching explicit undefined own properties produce no patch");
});

test("streaming text-delta does not resend unchanged fact collections or empty lists, and later state updates do not throw on frozen views", async t => {
  let emit: (event: PrologueEvent) => void;
  const control = { state: "running", subscribe() { return () => {}; } };
  const started = { control, run: { ref: { id: run.run_id }, subscribe(listener: typeof emit) { emit = listener; return () => {}; } } };
  const adapter = new PrologueAgentAdapter({
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://fixture.invalid", model: "offline", credential_ref: "fixture" }),
    runtime: {
      sessions: { create: async () => ({ ref: { id: session.session_id } }) },
      shutdown: async () => {},
      startAgentRun: async input => roundHandle({ effects: {}, state: createRoundState() } as never, input, {
        started,
        session: { ref: { id: session.session_id } },
        actionReviews: {},
        hostStop: () => undefined,
      } as never),
    },
  });
  const grant = page();
  const waiters: Array<() => void> = [];
  const notifyFrame = () => { for (const wake of waiters.splice(0)) wake(); };
  const { output, frames } = response(() => { notifyFrame(); return true; });
  const waitForFrame = (predicate: () => boolean) => predicate()
    ? Promise.resolve()
    : new Promise<void>(resolve => {
      const check = () => { if (predicate()) resolve(); else waiters.push(check); };
      waiters.push(check);
    });
  t.after(async () => { grant.life.abort(); await adapter.close(); });
  const directory = { canonical_path: "/tmp/stream-patch-stability", realpath_verified: true };
  const created = await adapter.createSession({ ...owner, title: "Stability" });
  await adapter.start({
    ...owner,
    session: created,
    directory,
    task: "Check",
    role_id: "reader",
    role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] },
  });
  emit!({ type: "text-delta", text: "nobody listening" });
  const latest = (await adapter.readSession(created)).latest_run;
  assert.equal(latest?.turns.at(-1)?.text, "nobody listening");
  assert.deepEqual(latest?.turns, (await adapter.read(run)).turns);
  const following = followPluginRun(grant.page, adapter, created, run, output);
  const current = () => frames.reduce<AgentRunView | undefined>(applyAgentRunFrame, undefined)!;
  await waitForFrame(() => frames.length >= 1);

  // Empty command_outputs and awaiting_input must stay referentially stable during text-delta.
  const beforeEmptyDelta = frames.length;
  emit!({ type: "text-delta", text: "opening" });
  await waitForFrame(() => frames.length > beforeEmptyDelta);
  const emptyDeltaPatch = frames[beforeEmptyDelta]!;
  assert.equal(emptyDeltaPatch.type, "patch");
  assert.equal(emptyDeltaPatch.fields, undefined, "empty command_outputs and awaiting_input are not resent");

  const skillRef = (skill_id: string) => ({ source: { kind: "plugin" as const, plugin_id: "242f7cad-0dfb-433e-9cec-78141a7051e4" }, install_id: "i1", skill_id });
  const skillInput = (handle: string) => ({ provider_id: SKILLS_PROVIDER_ID, capability_id: skillCatalogActions.readBodies.capability_id, input: { refs: [handle] } });
  const offerPayload = (offer_id: string) => JSON.stringify({
    offer: { offer_id, title: `Offer ${offer_id}`, action: { capability_id: "notes.create", provider_id: "p", version: 1 }, input: {}, digest: `digest-${offer_id}` },
  });

  emit!({ type: "turn-changes", turn: 1, changes: [{ path: "a.ts", byteLength: 10, digest: "d1", checkpointId: "cp1" }] });
  emit!({ type: "tool-call", call: { id: "offer-call-1", name: "molis-suggest-scope" } });
  emit!({ type: "tool-result", callId: "offer-call-1", name: "molis-suggest-scope", outcome: "returned", text: offerPayload("o1") });
  emit!({ type: "tool-call", call: { id: "skill-call-1", name: "read-capability", input: skillInput("s1") } });
  emit!({ type: "tool-result", callId: "skill-call-1", name: "read-capability", outcome: "returned",
    text: JSON.stringify({ results: [{ ref: skillRef("sk1"), ok: true, name: "Skill 1", body: "body-1" }] }) });
  emit!({ type: "model-switched", from: { protocol: "anthropic-compatible", model: "offline" }, to: { protocol: "anthropic-compatible", model: "model-b" } });
  emit!({ type: "command-receipt", callId: "cmd-1" });
  emit!({ type: "awaiting-input", pendingRef: { id: "q1", revision: 1 }, kind: "text", why: "Question 1" });
  emit!({ type: "retry-waiting", model: "model-b", attempt: 1, waitMs: 5000, retryAtMs: Date.parse("2026-12-15T00:05:00.000Z"), reason: "rate-limited", why: "429", status: 429 });
  await waitForFrame(() => Boolean(current().retry_wait && current().awaiting_input.length === 1 && current().command_outputs?.length === 1));

  // Snapshot the live frozen published view before subsequent mutations.
  let publishedBefore!: AgentRunView;
  const stopPeek = adapter.observe(run, v => { publishedBefore = v; });
  stopPeek();
  assert.ok(Object.isFrozen(publishedBefore.turn_changes));
  assert.ok(Object.isFrozen(publishedBefore.offers));
  assert.ok(Object.isFrozen(publishedBefore.skill_reads));
  assert.ok(Object.isFrozen(publishedBefore.retry_wait));
  assert.ok(Object.isFrozen(publishedBefore.model_switch));
  assert.ok(Object.isFrozen(publishedBefore.command_outputs));
  assert.ok(Object.isFrozen(publishedBefore.awaiting_input));

  // An unrelated event while retry_wait and all fact collections are populated resends none of them.
  const beforeSleep = frames.length;
  emit!({ type: "agent-control", state: "sleeping", untilMs: Date.parse("2026-12-15T01:00:00.000Z") });
  await waitForFrame(() => frames.length > beforeSleep);
  const sleepPatch = frames[beforeSleep]!;
  assert.equal(sleepPatch.type, "patch");
  assert.deepEqual(Object.keys(sleepPatch.fields ?? {}), ["sleeping_until"]);

  // First text-delta clears retry_wait; second text-delta resends zero unchanged fields.
  const beforeDelta1 = frames.length;
  emit!({ type: "text-delta", text: "hello" });
  await waitForFrame(() => frames.length > beforeDelta1 && current().retry_wait === undefined);
  const beforeDelta2 = frames.length;
  emit!({ type: "text-delta", text: " world" });
  await waitForFrame(() => frames.length > beforeDelta2);
  const deltaPatch = frames[beforeDelta2]!;
  assert.equal(deltaPatch.type, "patch");
  assert.equal(deltaPatch.fields, undefined, "populated turn_changes/offers/skill_reads/model_switch/command_outputs/awaiting_input are not resent on text-delta");
  assert.equal(deltaPatch.removed, undefined);
  assert.equal(deltaPatch.activity, undefined);
  assert.equal(deltaPatch.turns?.entries.at(-1)?.text, "hello world");

  // Mutating every previously frozen fact collection/object must not throw and must not alter publishedBefore.
  emit!({ type: "turn-changes", turn: 2, changes: [{ path: "b.ts", byteLength: 20, digest: "d2", checkpointId: "cp2" }] });
  emit!({ type: "tool-call", call: { id: "offer-call-2", name: "molis-suggest-scope" } });
  emit!({ type: "tool-result", callId: "offer-call-2", name: "molis-suggest-scope", outcome: "returned", text: offerPayload("o2") });
  emit!({ type: "tool-call", call: { id: "skill-call-2", name: "read-capability", input: skillInput("s2") } });
  emit!({ type: "tool-result", callId: "skill-call-2", name: "read-capability", outcome: "returned",
    text: JSON.stringify({ results: [{ ref: skillRef("sk2"), ok: true, name: "Skill 2", body: "body-2" }] }) });
  emit!({ type: "model-switched", from: { protocol: "anthropic-compatible", model: "model-b" }, to: { protocol: "anthropic-compatible", model: "model-c" } });
  emit!({ type: "command-receipt", callId: "cmd-2" });
  emit!({ type: "awaiting-input", pendingRef: { id: "q2", revision: 1 }, kind: "text", why: "Question 2" });
  emit!({ type: "retry-waiting", model: "model-c", attempt: 2, waitMs: 5000, retryAtMs: Date.parse("2026-12-15T00:06:00.000Z"), reason: "unavailable", why: "503", status: 503 });
  emit!({ type: "completed" });
  await following;

  const finalView = current();
  assert.equal(finalView.phase, "completed");
  assert.equal(finalView.turn_changes?.length, 2);
  assert.equal(finalView.offers?.length, 2);
  assert.equal(finalView.skill_reads?.length, 2);
  assert.equal(finalView.model_switch?.now, "model-c");
  assert.equal(finalView.command_outputs?.length, 2);
  assert.equal(finalView.awaiting_input.length, 2);
  assert.equal(finalView.retry_wait, undefined);
  assert.equal(publishedBefore.turn_changes?.length, 1);
  assert.equal(publishedBefore.offers?.length, 1);
  assert.equal(publishedBefore.skill_reads?.length, 1);
  assert.equal(publishedBefore.model_switch?.now, "model-b");
  assert.equal(publishedBefore.command_outputs?.length, 1);
  assert.equal(publishedBefore.awaiting_input.length, 1);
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
      startAgentRun: async input => roundHandle({ effects: {}, state: createRoundState() } as never, input, { started, session: { ref: { id: session.session_id } },
        actionReviews: {}, hostStop: () => undefined } as never) },
  });
  const grant = page(), { output, frames } = response();
  t.after(async () => { grant.life.abort(); await adapter.close(); });
  const directory = { canonical_path: "/tmp/stream-notify", realpath_verified: true };
  const created = await adapter.createSession({ ...owner, title: "Stream" });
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
  const links = { ref: child, session: { kind: "session", id: "worker", revision: 1 }, run: { kind: "run", id: "first", revision: 1 },
    parentSession: { kind: "session", id: run.session_id, revision: 1 }, parentRun: { kind: "run", id: run.run_id, revision: 1 } } as const;
  for (const event of [{ type: "subagent-started", ...links, key: "check" }, { type: "subagent-ended", ...links, state: "completed" }]) {
    const waiting = waitForRunChange(adapter, run, runViewVersion(current()), 5000, AbortSignal.timeout(2000));
    emit!(event);
    const step = (await waiting).view.activity.at(-1);
    assert.equal(step?.state, event.type === "subagent-started" ? "started" : "completed");
    assert.deepEqual(step?.child_run, { session_id: "worker", run_id: "first" });
    assert.deepEqual(current().activity.at(-1)?.child_run, step.child_run, "the public stream carries the same attempt as a scoped read");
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
    const frozen: AgentRunView["frozen"] = { role_id: "reader", execution: "read-only", model_id: "fixture", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null };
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
  const isRefused = (error: unknown) => {
    assert.ok(error instanceof Error);
    const refusal = error as Error & { code?: string; text_key?: string };
    assert.equal(refusal.code, "actions.forbidden");
    assert.equal(refusal.text_key, "common.error.forbidden");
    assert.ok(!/[\u4e00-\u9fff]/u.test(refusal.message), "developer diagnostic message stays English (decision 97)");
    return true;
  };
  for (const other of [{ plugin_id: "plugin-two" }, { install_id: "install-two" }, { actor_id: "person-two" }, { project_id: "project-two" }]) {
    const runs = fakeAdapter(view({})), { output, frames } = response();
    await assert.rejects(followPluginRun(page(other).page, runs.adapter, session, run, output), isRefused);
    assert.deepEqual(frames, []);
    assert.equal(runs.listening(), 0);
  }
  const runs = fakeAdapter(view({})), { output } = response();
  await assert.rejects(followPluginRun(page().page, runs.adapter, session, { session_id: "s1", run_id: "elsewhere" }, output), isRefused);
});

const studio = { plugin_id: BUILDER_PLUGIN_ID, install_id: PLUGIN_STUDIO_INSTALL_ID, project_id: null, actor_id: LOCAL_PERSON_ACTOR_ID };
const draft = { ...studio, project_id: PERSONAL_SPACE_PROJECT_ID, install_id: studioDraftInstallId("draft-one") };
test("the Studio's own page follows its drafts' conversations, and no plugin's page does", async () => {
  const runs = fakeAdapter(view({ phase: "completed" }), draft), { output, frames } = response();
  await followPluginRun(page(studio).page, runs.adapter, session, run, output);
  assert.deepEqual(frames.map(frame => frame.type), ["view", "end"]);
  for (const [asking, held] of [
    [studio, { ...draft, plugin_id: "plugin-one" }], [studio, { ...draft, install_id: "install-one" }], [studio, { ...draft, install_id: PLUGIN_STUDIO_INSTALL_ID }],
    [studio, { ...draft, project_id: "project-one" }], [studio, { ...draft, actor_id: "person-two" }],
    [{ ...studio, install_id: "install-one" }, draft], [{ ...studio, plugin_id: "plugin-one" }, draft], [{}, draft],
  ] as const) {
    const runs = fakeAdapter(view({ phase: "completed" }), held), { output, frames } = response();
    await assert.rejects(followPluginRun(page(asking).page, runs.adapter, session, run, output), (error: { code?: string }) => error.code === "actions.forbidden");
    assert.deepEqual(frames, []);
    assert.equal(runs.listening(), 0);
  }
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
  const { pluginPageRequest, pluginPagesFor } = await import("@molis-ai/molis-work-app-local-host/testing");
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

const { frameRunFollower }: typeof import("../apps/workbench/src/browser/plugin-frame/streams.js") =
  browserModule("plugin-frame/streams", { AbortController, URLSearchParams, TextDecoder, queueMicrotask });

test("one upstream per page and round replays the newest view until its last subscriber leaves", async () => {
  const lifetime = new AbortController();
  const sent: { signal: AbortSignal; write(frame: AgentRunStreamFrame): void; close(): void }[] = [];
  const follower = frameRunFollower("/api/host/plugin-run-stream", async (_, init) => {
    const signal = init!.signal!;
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      signal.addEventListener("abort", () => controller.close(), { once: true });
      sent.push({signal, write: frame => controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(frame) + "\n\n")), close: () => controller.close()});
    } }));
  }, lifetime.signal);
  const events: string[] = [];
  const follow = (name: string) => follower.follow(session, run, v => events.push(name + "-" + v.phase), end => events.push(name + "-" + end));
  const stop = follow("first");
  const stopEarly = follow("early");
  stopEarly();
  assert.equal(sent.length, 1);
  sent[0]!.write({type:"view",view:view({})});
  await setImmediate();
  let snapshot: AgentRunView | undefined;
  const broken = follower.follow(session, run, value => {
    snapshot = value;
    throw new Error("consumer left");
  }, end => events.push("broken-" + end));
  const second = follow("second");
  await setImmediate();
  broken();
  assert.ok(snapshot && Object.isFrozen(snapshot) && Object.isFrozen(snapshot.turns));
  assert.deepEqual(events, ["first-running","broken-false","second-running"]);
  stop();
  assert.equal(sent[0]!.signal.aborted,false);
  sent[0]!.write({type:"patch",fields:{phase:"completed"}});
  sent[0]!.write({type:"end"});
  sent[0]!.close();
  await setImmediate();
  assert.deepEqual(events.slice(3), ["second-completed","second-true"]);
  second();
  const old = follow("old");
  old();
  assert.equal(sent[1]!.signal.aborted,true);
  follow("new");
  await setImmediate();
  follow("also");
  follower.follow(session,{...run,run_id:"other"},()=>{});
  assert.equal(sent.length, 4, "a stale stream closing must leave its replacement and other rounds alone");
  lifetime.abort();
  await setImmediate();
  assert.ok(sent.slice(1).every(call => call.signal.aborted));
  assert.equal(events.length,5);
});

test("a refused response releases its unread body before another subscription to the same round", async () => {
  let calls = 0, cancelled = 0, delivered = 0;
  const follower = frameRunFollower("/api/host/plugin-run-stream", async () => {
    if (++calls === 1) return new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode("unavailable")); },
      cancel() { cancelled++; },
    }), { status: 503 });
    return new Response('data: {"type":"end"}\n\n');
  }, new AbortController().signal);
  const next = () => new Promise<boolean>(resolve => follower.follow(session, run, () => { delivered++; }, resolve));
  assert.equal(await next(), false);
  assert.equal(cancelled, 1);
  assert.equal(await next(), true);
  assert.equal(delivered, 0);
  assert.equal(calls, 2);
});

test("frameRunFollower does not invoke done when frame lifetime aborts, and reports server end vs cut", async () => {
  const encode = (frames: AgentRunStreamFrame[]) => new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const frame of frames) controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
      controller.close();
    },
  });

  // 1. Aborting frame lifetime while awaiting fetch/stream must NOT invoke done(false).
  const lifetime = new AbortController();
  const doneCalls: boolean[] = [];
  let fetchStarted!: () => void;
  const startedPromise = new Promise<void>(resolve => { fetchStarted = resolve; });
  const follower = frameRunFollower("/api/host/plugin-run-stream", (_url, init) => {
    fetchStarted();
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    });
  }, lifetime.signal);
  follower.follow(session, run, () => {}, ended => { doneCalls.push(ended); });
  await startedPromise;
  lifetime.abort(new Error("frame unmounted"));
  await setImmediate();
  assert.deepEqual(doneCalls, [], "frame unmount must not fire done on a disposed frame");

  // 2. Server stream closing with `end` calls done(true); closing without `end` calls done(false).
  for (const [wireFrames, expected] of [
    [[{ type: "view", view: view({ phase: "completed" }) }, { type: "end" }], true],
    [[{ type: "view", view: view({ phase: "running" }) }], false],
  ] as [AgentRunStreamFrame[], boolean][]) {
    const alive = new AbortController();
    const received: AgentRunView[] = [];
    const finished = new Promise<boolean>(resolve => {
      const client = frameRunFollower("/api/host/plugin-run-stream", async () => new Response(encode(wireFrames), { status: 200 }), alive.signal);
      client.follow(session, run, v => { received.push(v); }, resolve);
    });
    assert.equal(await finished, expected);
    assert.equal(received.length, 1);
  }
});
