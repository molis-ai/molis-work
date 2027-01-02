import assert from "node:assert/strict";
import test from "node:test";
import { file, saidIn, studioWorld } from "./fixtures/studio-world.js";

// Batch 114-4: a plugin is changed again and again in one conversation. What fills up is shortened in the middle of a round, and the round goes on.
test("114-4 three changes to one plugin stay one conversation, and a round whose conversation is shortened on the way goes on as the same round", { timeout: 90_000 }, async t => {
  const long = (name: string) => file(`src/${name}.ts`, `// ${"what the person spent, by day ".repeat(7_000)}\n`);
  const world = await studioWorld(t, { lead: [() => "Added who paid.", () => long("one"), () => long("two"), () => long("three"), () => "Every entry has a currency.", () => "Largest first."] });
  const { build_uuid } = await world.draft("Expenses"), ran: { session_id: string; run_id: string }[] = [];
  for (const said of ["Add who paid", "Keep a currency with each entry", "List the largest first"]) {
    ran.push(await world.send(build_uuid, said));
    await world.until(async () => { const { latest_run } = await world.session(build_uuid); return latest_run && latest_run.ref.run_id === ran.at(-1)!.run_id && latest_run.ended_at; });
  }
  assert.ok(world.compactions.length > 0, "it was shortened");
  assert.equal(new Set(ran.map(({ session_id }) => session_id)).size, 1);
  const { runs } = await world.session(build_uuid);
  assert.deepEqual(runs.map(({ run_id }) => run_id).toSorted(), ran.map(({ run_id }) => run_id).toSorted(), "no round was begun besides");
  assert.deepEqual(await world.phases(ran[0]!.session_id), ["completed", "completed", "completed"]);
  const last = world.calls.filter(({ who }) => who === "lead"), [before, after] = [last[1]!.body, last[4]!.body];
  assert.deepEqual([after.system, after.tools], [before.system, before.tools], "what every request begins with stays as it was");
  assert.match(saidIn(after), /Keep a currency with each entry/u, "what the person asked for is still there word for word");
  assert.ok(saidIn(last.at(-1)!.body).length < 3 * 31 * 7_000, "and not all of what was written since goes along");
});
