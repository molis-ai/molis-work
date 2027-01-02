import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PLUGIN_STUDIO_HOME_TABLES, StudioDrafts, StudioQa, type StudioRequirement, unlikeWays, wrongWays } from "@molis-ai/molis-work-plugin-studio";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { declaredAction } from "./fixtures/studio-manifest.js";

// Batch 114-3, decision 167: how each requirement comes about is settled before any code, held against what there is as it is saved and
// against the build as soon as there is one. What the person is to get stays theirs; how it is met is the team's to put right.

registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

type Entry = Omit<StudioRequirement, "requirement_id">;
const entry = (more: Partial<Entry> = {}): Entry => ({ statement: "The unit is still chosen", expected: "Fahrenheit after reopening", via: "page_saved", where: "The converter page", keeps: "plugin", capability_id: "units.choose", ...more });
const MEMBERS = ["designer", "frontend", "backend", "migration", "qa"];
const wrong = (given: Entry[], parts?: Parameters<typeof wrongWays>[1], offered: [string, { untried?: true }][] = [["todo.items.create", {}], ["mail.send", { untried: true }]]) => wrongWays(given, parts, MEMBERS, new Map(offered));

test("a way that cannot come true is said as the list is saved, each with what to put right", () => {
  assert.deepEqual(wrong([entry()]), []);
  const told: [given: Partial<Entry>, says: RegExp][] = [
    [{ keeps: "nothing" }, /has to be there after reopening/u],
    [{ capability_id: undefined }, /name in capability_id the command/u],
    [{ via: "action", keeps: "elsewhere" }, /name in uses the actions that do/u],
    [{ uses: ["todo.items.gone"] }, /nothing here offers todo\.items\.gone/u],
    [{ uses: ["mail.send"] }, /mail\.send cannot be tried in the sandbox/u],
  ];
  for (const [given, says] of told) {
    const said = wrong([entry(given)]);
    assert.equal(said.length, 1, JSON.stringify(said));
    assert.match(said[0]!, says);
    assert.match(said[0]!, /^“The unit is still chosen”/u, "by the requirement it is about");
  }
  // What only the person can try may take what the sandbox has not. Without a catalog nobody can tell what is offered, and nothing is said of it.
  assert.deepEqual(wrong([entry({ via: "person", uses: ["mail.send"] })]), []);
  assert.deepEqual(wrongWays([entry({ uses: ["todo.items.gone"] })], undefined, MEMBERS), []);
  // A refusal, a reading or a layout keeps nothing, and that is as it should be.
  for (const via of ["refused", "action", "page", "layout"] as const) assert.deepEqual(wrong([entry({ via, keeps: "nothing", capability_id: undefined })]), [], via);
});

test("handed out, every file is one member's, the language files too", () => {
  const parts = [{ who: "backend", files: ["src/index.ts", "manifest.json"] }, { who: "frontend", files: ["src/client.ts", "locales/zh.json"] }];
  assert.deepEqual(wrong([entry()], parts), []);
  assert.match(wrong([entry()], [parts[0]!])[0]!, /nobody writes the language files/u);
  assert.match(wrong([entry()], [...parts, { who: "lead", files: ["manifest.json"] }])[0]!, /manifest\.json is given to more than one/u);
  assert.match(wrong([entry()], [...parts, { who: "tester", files: ["tests/a.test.ts"] }])[0]!, /nobody here goes by tester/u);
});

test("a build says at once where it came out otherwise than the list", () => {
  const manifest = { actions: [declaredAction("units.choose"), declaredAction("units.chosen", { query: true })], requires: [{ capability_id: "todo.items.create", reason: "x" }] } as never;
  assert.deepEqual(unlikeWays([entry({ uses: ["todo.items.create"] }), entry({ via: "person", capability_id: "units.gone" })], manifest), []);
  const [missing, kind, call, ...rest] = unlikeWays([entry({ capability_id: "units.save" }), entry({ capability_id: "units.chosen" }), entry({ uses: ["todo.items.list"] })], manifest);
  assert.match(missing!, /is about units\.save, which this build has not$/u);
  assert.match(kind!, /units\.chosen, which this build has, and not as page_saved needs it/u);
  assert.match(call!, /takes todo\.items\.list, which the Manifest does not name in requires/u);
  assert.deepEqual(rest, []);
});

async function list(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-studio-ways-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { build_uuid } = await new StudioDrafts(home, () => join(home, "projects", "personal")).create("Units"), qa = new StudioQa(home);
  return { qa, build_uuid, save: (...given: Entry[]) => qa.save(build_uuid, given), state: (version = "1") => qa.state(build_uuid, version).requirements,
    record: (requirement_id: string, result: "passed" | "failed", session = "qa", version = "1") => qa.record(build_uuid, version, session, [{ requirement_id, result, evidence: "Seen" }]) };
}

test("met in another way, a requirement is the same one, and has to be checked again", async t => {
  const { save, state, record } = await list(t), other = entry({ statement: "It converts", expected: "3.107 miles", via: "action", keeps: "nothing", capability_id: "units.convert" });
  const [chosen, converts] = save(entry(), other) as [StudioRequirement, StudioRequirement];
  for (const { requirement_id } of [chosen, converts]) record(requirement_id, "passed");
  assert.deepEqual(save(entry(), other).map(({ requirement_id }) => requirement_id), ["r1", "r2"]);
  assert.deepEqual(state().map(({ result }) => result), ["passed", "passed"], "saved as it stands, nothing is lost");
  save(entry({ capability_id: "units.remember", start: "One conversion made" }), other);
  assert.deepEqual(state().map(({ requirement_id, result, capability_id, start }) => [requirement_id, result, capability_id, start]), [["r1", null, "units.remember", "One conversion made"], ["r2", "passed", "units.convert", undefined]]);
  record("r1", "passed");
  assert.equal(state()[0]!.result, "passed");
  // Going back to the way it was met before brings back nothing that was found then.
  save(entry(), other);
  assert.equal(state()[0]!.result, null);
  // What was seen to fail has failed until it is checked again, however the way is worded since.
  record("r1", "failed");
  save(entry({ where: "The same page, said otherwise" }), other);
  assert.equal(state()[0]!.result, "failed");
  record("r1", "passed");
  assert.equal(state()[0]!.result, "passed");
  save(entry(), other);
  assert.equal(state()[0]!.result, null, "a failure that was mended comes back with nothing");
  // What the person is to get is another requirement once it is worded otherwise.
  assert.deepEqual(save(entry({ expected: "Anything" }), other).map(({ requirement_id }) => requirement_id), ["r3", "r2"]);
});

test("a run that was cut off hides nothing that was measured before it", async t => {
  const { qa, build_uuid, save } = await list(t), failed = () => qa.measuredFailure(build_uuid, "r1", "1"), run = () => qa.begin(build_uuid, "1", "qa", "r1", "sandbox");
  save(entry());
  assert.equal(failed(), false);
  run().keep({ instance: "sandbox", steps: [] }, { result: "failed", evidence: "It was gone" });
  assert.equal(failed(), true);
  run();
  assert.equal(failed(), true, "begun and never finished");
  save(entry({ where: "The page, said otherwise" }));
  assert.equal(failed(), true);
  run().keep({ instance: "sandbox", steps: [] }, { result: "passed", evidence: "It stayed" });
  assert.equal(failed(), false);
});

test("changing the way starts no new count of how often it failed", async t => {
  const { save, state, record } = await list(t);
  save(entry());
  for (const [at, session] of ["one", "two", "three"].entries()) {
    save(entry({ capability_id: `units.try-${at}` }));
    record("r1", "failed", session, String(at));
  }
  assert.equal(state("3")[0]!.stuck, 3);
  save(entry({ capability_id: "units.try-again" }));
  assert.equal(state("3")[0]!.stuck, 3);
});

test("of two that say the same, each keeps what was found of it", async t => {
  const { save, state, record } = await list(t), page = entry({ via: "action", where: "The page" }), asked = entry({ via: "action", where: "The Assistant" });
  save(page, asked);
  record("r2", "passed");
  save(asked, page);
  assert.deepEqual(state().map(({ requirement_id, where, result }) => [requirement_id, where, result]), [["r2", "The Assistant", "passed"], ["r1", "The page", null]]);
});
