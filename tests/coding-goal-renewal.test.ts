import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginJobControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentRoundMaterialsResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { agentHostCapabilities as agent, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CodingSessionStore, CODING_DATABASE } from "@molis-ai/molis-work-plugin-coding";
import { processItemVersionUuid } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingRoundGoal, goalsGiven, goalTakenIn, keepGoalContext, currentGoalContext, runGoalContext, savedGoalContext } from "../plugins/native/coding/dist/goal-context.js";
import type { CodingActivation } from "../plugins/native/coding/dist/route-activation.js";
import { startCodingObservation } from "../plugins/native/coding/dist/routes.js";
import { withRound } from "../plugins/native/coding/dist/rounds.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";

// What `coding-goal-while-waiting` cannot reach from outside: a start that fails after the Goal was asked for, the app closing before the version is kept, another caller.

/** One Goal, and Coding's conversations `one` and `two` on it, each going on from a first round. */
async function onGoal() {
  type Item = { artifact_id: string; version: number; artifact_type_id: string; schema_version: number; content: { payload: unknown } };
  const kept = new Map<string, object>(), storage = new Map<string, unknown>();
  let goal = { outcome: "BLUE", at: "2026-12-26T01:00:00.000Z", by_person: true }, cursor = 1, readable = true;
  const invoke = async ({ capability_id }: { capability_id: string }) => {
    if (!readable) throw new Error("The Goal cannot be read");
    if (capability_id.includes("acceptance")) return { views: [{ requirements: [], asked: null }] };
    const its = { project_id: "p", goal_id: "g" };
    return capability_id.includes("contract") ? { goal: { ...its, title: "Print", outcome: goal.outcome } }
      : { ...its, observed_event_cursor: cursor, goal_event_cursor: cursor, agreement: { version: cursor, outcome: goal.outcome, updated_at: goal.at, updated_by_person: goal.by_person }, current_decisions: [], acceptance_subject: { provider_id: "goals", subject: { kind: "goal", id: "g" } } };
  };
  const read = ({ version_uuid }: { version_uuid: string }) => kept.get(version_uuid) ?? null;
  const context = { project_id: "p", plugin_id: "coding", services: { actions: { invoke }, artifacts: { read },
    storage: { get: (key: string) => storage.get(key), set: (key: string, value: unknown) => { storage.set(key, value); } },
    processItems: { readOwn: read, head: (line: string) => [...kept.values()].find(item => (item as Item).artifact_id === line) ?? null,
      record({ content: { payload }, ...item }: Item) {
        const artifact = { ...item, payload, version_uuid: processItemVersionUuid({ ...item, payload }), availability: "available", lifecycle_state: "active", producer_plugin_id: "coding" };
        kept.set(artifact.version_uuid, artifact);
        return { artifact };
      } } } } as unknown as CodingActivation["context"];
  const execution = { sessions: { byRuntimeSession: (_project: string, id: string) => ({ session_id: `coding-${id}` }) } };
  let a = { context, execution, projectId: "p", goals: goalsGiven() } as unknown as CodingActivation;
  const first = keepGoalContext(context, "", (await currentGoalContext(context, "g")).snapshot).reference.version_uuid;
  for (const id of ["one", "two"]) storage.set(`goal-context:coding-${id}`, JSON.stringify({ version_uuid: first }));
  const from = (id: string, run_id = "waited") => ({ session_id: id, run_id });
  return {
    first, kept, storage,
    get activation() { return a; },
    change(outcome: string, by_person: boolean) { goal = { outcome, by_person, at: `2026-12-26T02:00:0${++cursor}.000Z` }; },
    cannotRead() { readable = false; },
    restart() { a = { ...a, goals: goalsGiven() }; },
    /** The platform asks as a round begins: the version it is to go by, if another than the one that waited had. */
    async ask(id = "one", held = first, caller = id) {
      const { materials } = await codingRoundGoal(a).handle({ runtime_session_id: caller } as ActionExecutionContext,
        { session: { runtime_id: "r", session_id: id }, role_id: "builder", task: "", goes_on: { from: from(id), held: [{ id: "coding-goal", version_uuid: held }] } }) as AgentRoundMaterialsResult;
      return materials[0]?.renews?.version_uuid;
    },
    takeIn: (version: string, id = "one") => goalTakenIn(a, `coding-${id}`, { frozen: { continued_from: from(id), text_materials: [{ material_id: "coding-goal", source_version_uuid: version }] } } as unknown as AgentRunView),
  };
}

test("a start that failed after somebody else's change leaves no word on the round that starts once the person has changed the Goal", async () => {
  const g = await onGoal();
  g.change("RED", false);
  assert.equal(await g.ask(), undefined);
  g.change("GREEN", true);
  const as = await g.ask();
  assert.ok(as && as !== g.first);
  assert.deepEqual(g.takeIn(as), { goal_changed: true });
});

test("two conversations that go on with the same Goal go by one version of it, and each keeps it", async () => {
  const g = await onGoal();
  g.change("GREEN", true);
  const [one, two] = [await g.ask("one"), await g.ask("two")];
  assert.ok(one && one === two);
  assert.deepEqual([g.takeIn(one, "one"), g.takeIn(two!, "two")], [{ goal_changed: true }, { goal_changed: true }]);
  assert.ok(g.kept.has(one) && ["one", "two"].every(id => String(g.storage.get(`goal-context:coding-${id}`)).includes(one)));
});

test("the app closed before the version was kept: the round is still taken in, and the next one that begins by itself goes by the Goal as the person left it", async () => {
  const g = await onGoal();
  g.change("GREEN", true);
  const lost = await g.ask();
  g.restart();
  assert.deepEqual(g.takeIn(lost!), {});
  assert.equal(await g.ask("one", lost), lost, "the same content is the same version");
  assert.deepEqual(g.takeIn(lost!), { goal_changed: true });
});

test("a Goal that cannot be read fails the call and leaves no word; one kept that cannot be read does not keep a round from being taken in; no other conversation is told", async () => {
  const g = await onGoal();
  g.change("GREEN", true);
  assert.equal(await g.ask("one", g.first, "two"), undefined);
  const as = await g.ask();
  g.storage.set("goal-context:coding-one", JSON.stringify({ version_uuid: "00000000-0000-4000-8000-000000000000" }));
  assert.deepEqual(g.takeIn(as!), {});
  g.cannotRead();
  await assert.rejects(g.ask("two"), /cannot be read/);
  assert.deepEqual(g.takeIn(g.first, "two"), {});
});

/** A real observer and session store, with the Host's replies and clock under the test's control. */
async function observing(t: TestContext, fault: "wait" | "round" | "busy" | "status" | "persistent" | "send" | "rename" | "save" | "skip" | "agent.session_unknown" | "actions.forbidden") {
  const g = await onGoal(), db = memoryPluginDatabase(CODING_DATABASE.schema, ["p"]);
  t.after(() => db.close());
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("coding") }));
  const sessions = new CodingSessionStore(db), at = "2026-12-26T02:00:00.000Z", beforeEffect = async () => {};
  await sessions.create(beforeEffect, { project_id: "p", session_id: "coding-one", title: "Print", runtime_id: "r", at });
  await sessions.setRuntimeSession(beforeEffect, "p", "coding-one", "one", at);
  await sessions.setState(beforeEffect, "p", "coding-one", fault === "wait" ? "queued" : "done", at);
  g.change("GREEN", fault !== "skip");
  const version = await g.ask() ?? g.first;
  assert.equal(version !== g.first, fault !== "skip");
  const run = { ref: { session_id: "one", run_id: "continued" }, phase: "completed", turns: [], frozen: { goes_on: "wait",
    continued_from: { session_id: "one", run_id: "waited" }, text_materials: [{ material_id: "coding-goal", source_version_uuid: version }] } } as unknown as AgentRunView;
  // The Host's status is a snapshot. Once it has answered, it can finish the wait before Coding asks for open waits.
  const busy = new Set<string>(), following = new Map();
  let cancelled = 0, sent = false, unavailable = fault === "persistent";
  let resumed = fault !== "wait", scans = 0, reads = 0, follows = 0;
  const invoke = async ({ capability_id }: { capability_id: string }) => {
    if (capability_id === agent.readSessionStatuses.capability_id) {
      scans++;
      if (fault === "agent.session_unknown" || fault === "actions.forbidden") return [{ session_id: "one", code: fault, error: "Unavailable" }];
      if (scans === 1 && fault === "busy") busy.add("coding-one");
      if (unavailable || scans === 1 && fault === "status") return [{ session_id: "one", code: "actions.execution_failed", error: "Unavailable" }];
      return [{ session_id: "one", latest_phase: sent ? "running" : "completed", checkpoint_busy: false, recovery: false, ...(resumed ? { goes_on_runs: ["continued"] } : {}) }];
    }
    if (capability_id === agent.readBackground.capability_id) return [];
    if (capability_id === agent.readSession.capability_id) return { latest_run: sent ? { ref: { session_id: "one", run_id: "new" } } : run };
    if (capability_id === agent.readRun.capability_id) {
      reads++;
      if (fault === "round" && reads === 1) throw new Error("Round temporarily unavailable");
      if (fault === "send" && !sent) {
        await sessions.roundStarted(beforeEffect, "p", "coding-one", "2026-12-26T02:01:00.000Z", null);
        following.set("coding-one", { cancel() { cancelled++; } });
        sent = true;
      }
      return run;
    }
    throw new Error(capability_id);
  };
  const rename = () => sessions.rename(beforeEffect, "p", "coding-one", "New title", "2026-12-26T02:02:00.000Z");
  if (fault === "rename") {
    const save = sessions.setState.bind(sessions);
    t.mock.method(sessions, "setState", async (...[before, ...args]: Parameters<typeof save>) =>
      save(async () => { await before(); await rename(); }, ...args), { times: 1 });
  }
  const stop = new AbortController();
  const keep = (name: string, work: (control: PluginJobControl) => Promise<void>) => {
    if (name === "follow") follows++;
    const done = name === "observe" ? work({ job: name, signal: stop.signal, beforeEffect, assert_authority_current() {} }) : Promise.resolve();
    return { done, cancel() {} };
  };
  const { context, goals } = g.activation;
  if (fault === "save" || fault === "skip") {
    const set = g.storage.set.bind(g.storage);
    let fail = true;
    t.mock.method(g.storage, "set", (key: string, value: unknown) => {
      if (fail && key.startsWith("round:")) { fail = false; throw new Error("Receipt temporarily unavailable"); }
      return set(key, value);
    });
  }
  const a = { projectId: "p", goals, following, busy, takingIn: new Map(),
    context: { ...context, services: { ...context.services, actions: { invoke }, background: { keep } } },
    execution: { sessions, goalTitles: { read: async () => {} } },
    waits: { openWaits: async () => { resumed = true; return new Map(); } } } as unknown as CodingActivation;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  syncBuiltinESMExports();
  t.after(() => { stop.abort(); t.mock.timers.reset(); syncBuiltinESMExports(); });
  startCodingObservation(a);
  return {
    first: g.first, version, run, context,
    get cancelled() { return cancelled; },
    async changed() {
      unavailable = false;
      await rename();
    },
    get title() { return sessions.get("p", "coding-one").title; },
    get state() { return sessions.get("p", "coding-one").state; },
    get linked() { return savedGoalContext(context, "coding-one")?.reference.version_uuid; },
    get calls() { return { scans, reads, follows }; },
    async observe() { t.mock.timers.tick(5_000); await nextTurn(); busy.clear(); },
  };
}

for (const [fault, when] of [
  ["wait", "the wait ends between reading the status and the open waits"],
  ["round", "the resumed round cannot be read once"],
  ["busy", "a send is in progress while the resumed round is discovered"],
  ["status", "just this session's status cannot be read once"],
] as const)
  test(`Coding keeps the changed Goal without a page when ${when}`, async t => {
    const f = await observing(t, fault);
    await f.observe();
    assert.deepEqual(f.calls, { scans: 1, reads: fault === "round" ? 1 : 0, follows: 0 });
    assert.equal(f.state, "done");
    assert.equal(withRound(f.context, f.run).round?.goal_changed, undefined);
    assert.equal(f.linked, f.first);
    await f.observe();
    assert.equal(withRound(f.context, f.run).round?.goal_changed, true);
    assert.equal(f.linked, f.version);
    assert.equal(runGoalContext(f.context, f.run).goal?.reference.version_uuid, f.version);
    await f.observe();
    const rested = f.calls;
    assert.equal(f.state, "done");
    await f.observe();
    assert.deepEqual(f.calls, rested, "once the session is at rest the observer no longer asks the Host");
    assert.equal(f.calls.reads, fault === "round" ? 2 : 1);
    assert.equal(f.calls.follows, 1);
  });

for (const code of ["agent.session_unknown", "actions.forbidden"] as const)
  test(`a session the Host refuses (${code}) neither changes the Goal nor keeps an idle project awake`, async t => {
    const f = await observing(t, code);
    await f.observe();
    await f.observe();
    assert.deepEqual(f.calls, { scans: 1, reads: 0, follows: 0 });
    assert.equal(f.linked, f.first);
  });

for (const by of ["person", "other"] as const)
  test(`a failed receipt write preserves the decision about the Goal last changed by ${by}`, async t => {
    const f = await observing(t, by === "person" ? "save" : "skip");
    await f.observe();
    assert.equal(f.calls.follows, 0);
    assert.equal(withRound(f.context, f.run).round?.goal_changed, undefined);
    assert.equal(withRound(f.context, f.run).round?.goal_passed_over, undefined);
    await f.observe();
    const round = withRound(f.context, f.run).round;
    assert.deepEqual([round?.goal_changed, round?.goal_passed_over], by === "person" ? [true, undefined] : [undefined, true]);
    assert.equal(f.linked, by === "person" ? f.version : f.first);
    assert.equal(f.calls.follows, 1);
  });

test("a send accepted while the observer reads a resumed round keeps its state and follower", async t => {
  const f = await observing(t, "send");
  await f.observe();
  assert.equal(f.state, "running");
  assert.equal(f.cancelled, 0);
  assert.equal(f.calls.follows, 0);
  await f.observe();
  assert.equal(withRound(f.context, f.run).round?.goal_changed, true);
  assert.equal(f.cancelled, 0);
  assert.equal(f.calls.follows, 0, "the older round is recorded as history");
  assert.equal(f.state, "running");
});

test("an idle session that stays unreadable backs off, a new write is seen on the next poll", async t => {
  const f = await observing(t, "persistent");
  await f.observe();
  await f.observe();
  await f.observe();
  assert.equal(f.calls.scans, 2);
  await f.observe();
  assert.equal(f.calls.scans, 3);
  await f.changed();
  await f.observe();
  assert.equal(f.calls.scans, 4);
  assert.equal(f.calls.follows, 1);
  assert.equal(f.linked, f.version);
});

test("renaming the session as the resume is recorded never loses the round's follower", async t => {
  const f = await observing(t, "rename");
  await f.observe();
  assert.equal(f.title, "New title");
  assert.equal(f.calls.follows, 0);
  await f.observe();
  assert.equal(f.title, "New title");
  assert.equal(f.calls.follows, 1);
  assert.equal(withRound(f.context, f.run).round?.goal_changed, true);
});
