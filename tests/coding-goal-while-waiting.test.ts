import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { at, board, conversation, look, type Step } from "./fixtures/ai-conversation.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { untilPasses } from "./fixtures/until-passes.js";

// Decided 2026-12-26: a Goal the person changes while a conversation waits holds for the round it goes on with by itself; a change that is not theirs does not.

/** A Coding conversation on the Goal "printer" whose first round waits for the file `ready`, and what the round it goes on with is sent and keeps. */
async function waiting(t: TestContext) {
  const waits: Step = () => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "ready" } }], reason: "The export" } });
  const c = await conversation(t, "Coding", [look, said => ({ name: "board-plan", input: { ...board(said), nodes: [{ id: "one", title: "Print it", dependsOn: [] }] } }), () => ({ name: "board-open", input: { node: "one" } }), waits, () => "Waiting.",
    look, at("one", "succeeded"), () => "Printed.", () => "Yes."], { plugins: ["coding", "goals"].map(builtinPluginUuid) });
  const goal = await c.goal("printer", "PRINT_IN_BLUE");
  await goal.require("ON_PLAIN_PAPER", true);
  await c.say("Print it once the export is there.");
  const page = `${c.coding}/${await c.open()}`;
  return { ...c, goal, page, async arrive() {
    const before = c.requests.length;
    await writeFile(join(c.f.directory, "ready"), "ready");
    await untilPasses(() => assert.equal(c.script.length, 1), { timeout: 30_000 });
    // Only the background observer records the round. The page reads that record.
    const runs = await untilPasses(async () => {
      await c.f.call(c.project, `${c.coding}?archived=false`);
      const { runs } = (await c.f.call<{ runs: (AgentRunView & { round?: { goal_changed?: true; goal_passed_over?: true } })[] }>(c.project, page)).body;
      assert.ok(runs.length === 2 && runs[1]!.ended_at && (runs[1]!.round?.goal_changed || runs[1]!.round?.goal_passed_over), JSON.stringify([runs.length, runs[1]?.phase, runs[1]?.stop_reason, runs[1]?.round, runs[1]?.frozen.text_materials.map(item => [item.material_id, item.source_version_uuid])]));
      return runs;
    }, { timeout: 30_000 });
    return { sent: JSON.stringify(c.requests[before]!), run: runs[1]!, goalOf: (nth: number) => runs[nth]!.frozen.text_materials.find(item => item.material_id === "coding-goal")?.source_version_uuid };
  } };
}

for (const [what, change, words] of [["outcome", (goal: Goal) => goal.change("PRINT_IN_GREEN"), "PRINT_IN_GREEN"], ["requirement", (goal: Goal) => goal.require("ON_GLOSSY_PAPER", true), "ON_GLOSSY_PAPER"]] as const)
  test(`the person changes the Goal's ${what} while the conversation waits: the round it goes on with goes by it, says so, and its report can cite it`, { timeout: 120_000 }, async t => {
    const w = await waiting(t);
    await change(w.goal);
    const { sent, run, goalOf } = await w.arrive();
    assert.ok(sent.includes(words), "it is sent as the person left it");
    assert.deepEqual([run.phase, run.round!.goal_changed, run.round!.goal_passed_over], ["completed", true, undefined]);
    assert.ok(goalOf(1) && goalOf(1) !== goalOf(0), "at a version of its own");
    const { selected } = (await w.f.call<{ selected: { snapshot: unknown } }>(w.project, `${w.page}/goal`)).body;
    assert.ok(JSON.stringify(selected.snapshot).includes(words), "the conversation goes by it from here on");
    const report = await w.f.call(w.project, `${w.page}/runs/${run.ref.run_id}/report`, {});
    assert.equal(report.status, 200, JSON.stringify(report.body));
    assert.ok(JSON.stringify(report.body).includes(goalOf(1)!), "the report cites that version");
  });
type Goal = Awaited<ReturnType<Awaited<ReturnType<typeof conversation>>["goal"]>>;

test("somebody else changes the Goal while the conversation waits, also after the person did: the round goes by what the one that waited had and says so, and the person's next message brings the latest", { timeout: 180_000 }, async t => {
  for (const personFirst of [false, true]) await t.test(personFirst ? "after the person" : "alone", async t => {
    const w = await waiting(t);
    if (personFirst) await w.goal.change("PRINT_IN_GREEN");
    await w.goal.require("ON_ANY_PAPER", false);
    const { sent, run, goalOf } = await w.arrive();
    assert.ok(!sent.includes("ON_ANY_PAPER") && !sent.includes("PRINT_IN_GREEN"));
    assert.deepEqual([run.phase, run.round!.goal_changed, run.round!.goal_passed_over, goalOf(1)], ["completed", undefined, true, goalOf(0)]);
    await w.say("Is it printed?");
    assert.ok(JSON.stringify(w.requests.at(-1)).includes("ON_ANY_PAPER"));
  });
});
