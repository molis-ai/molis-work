import assert from "node:assert/strict";
import test from "node:test";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRoundMaterialsResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { processItemVersionUuid } from "@molis-ai/molis-work-plugin-sdk";
import { codingRoundGoal, goalsGiven, goalTakenIn, keepGoalContext, currentGoalContext } from "../plugins/native/coding/dist/goal-context.js";
import type { CodingActivation } from "../plugins/native/coding/dist/route-activation.js";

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
