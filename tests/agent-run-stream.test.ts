// 91-2 C1: a plugin page follows a round of its own plugin's session as frames; the Host checks the page before every frame.
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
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
