import "./fixtures/host-provisions-source.js";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_STUDIO_HOME_TABLES, StudioDrafts, StudioPlans, type StudioPlanContent } from "@molis-ai/molis-work-plugin-studio";
import { registerHomeTables } from "@molis-ai/molis-work-storage";

registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

// What stands beside a draft in batch 114-2: the plan the assistant proposes with what the person picked of it, and every build that worked
// with the source it came from. Both go with the draft.

async function studio(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-work-studio-plan-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal")), plans = new StudioPlans(home);
  const draft = await drafts.create("Expenses"), folders = drafts.folders(draft.build_uuid);
  const write = (text: string) => writeFileSync(join(folders.draft, "src/index.ts"), text);
  return { home, drafts, plans, id: draft.build_uuid, folders, write };
}
const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;

const PLAN: StudioPlanContent = {
  steps: [{ now: "Look for invoices in mail", then: "Drop them in", who: "person" }, { now: "Type them into a sheet", then: "Read by itself", who: "plugin" }],
  options: [{ title: "By trip", why: "What one trip cost" }, { title: "By month", why: "What is still missing" }],
  pages: [{ title: "Expenses", why: "All of them" }, { title: "Report", why: "To hand in" }],
  rules: [{ text: "Remind me before the {when}", choices: ["25th", "last day"] }],
  uses: [{ permission: "model:invoke", reason: "Read the amount" }],
};

test("what the person picked stays when the assistant saves its plan again, and an option that says something else is picked again", async t => {
  const { plans, id } = await studio(t);
  assert.deepEqual(plans.state(id), { plan: null, chosen: {}, choose_again: false });
  const { plan } = plans.save(id, PLAN), [trip, month] = plan!.options, [rule] = plan!.rules;
  const picked = { option: trip!.id, later: [plan!.pages[1]!.id], rules: { [rule!.id]: "last day" } };
  assert.deepEqual(plans.choose(id, picked)!.chosen, picked);
  // The assistant adds a page and reorders the ways: what was picked is still the same thing.
  const again = plans.save(id, { ...PLAN, options: [PLAN.options[1]!, PLAN.options[0]!], pages: [...PLAN.pages, { title: "Today", why: "What to do" }] });
  assert.deepEqual([again.chosen, again.choose_again], [picked, false]);
  assert.deepEqual(again.plan!.options.map(option => option.id), [month!.id, trip!.id]);
  // It rewords the picked way: that is another way, under an id nothing had, and the person picks again.
  const reworded = plans.save(id, { ...PLAN, options: [{ title: "By trip", why: "And who pays" }, PLAN.options[1]!] });
  assert.deepEqual([reworded.chosen.option, reworded.choose_again], [undefined, true]);
  assert.ok(![trip!.id, month!.id].includes(reworded.plan!.options[0]!.id));
  assert.deepEqual(reworded.chosen.rules, picked.rules, "what still says the same is still picked");
  // Put back in the old words, it is not the entry that went away either.
  const back = plans.save(id, { ...PLAN, options: [] }), more = plans.save(id, PLAN);
  assert.equal(back.plan!.options.length, 0);
  assert.ok(more.plan!.options.every(option => ![trip!.id, month!.id, reworded.plan!.options[0]!.id].includes(option.id)));
});

test("the person can pick only what the plan offers as it is now", async t => {
  const { plans, id } = await studio(t);
  assert.equal(plans.choose(id, { option: "o1" }), null, "there is no plan yet");
  const { plan } = plans.save(id, PLAN), option = plan!.options[0]!.id, rule = plan!.rules[0]!.id;
  plans.choose(id, { option });
  for (const wrong of [{ option: "o9" }, { option, later: ["p9"] }, { option, rules: { [rule]: "next year" } }, { option, rules: { r9: "25th" } }]) {
    assert.equal(plans.choose(id, wrong), null, JSON.stringify(wrong));
  }
  assert.deepEqual(plans.state(id).chosen, { option });
});

test("a build that worked is kept with its source, a failed one is not, and going back brings the whole source back", async t => {
  const { drafts, id, folders, write } = await studio(t), source = () => readFileSync(join(folders.draft, "src/index.ts"), "utf8");
  const first = await drafts.build(id, { words: "Make it" }), one = source();
  assert.equal(first.ok, true, JSON.stringify(first.errors));
  write(one.replace("label: manifest.name", "label: `${manifest.name}, second`"));
  const second = await drafts.build(id, { words: "Add a page" });
  write("this does not compile (");
  assert.equal((await drafts.build(id, { words: "Break it" })).ok, false);
  assert.deepEqual(drafts.builds(id).map(({ version, words }) => [version, words]), [[second.version, "Add a page"], [first.version, "Make it"]]);
  // Half-written files go with the source they were part of.
  writeFileSync(join(folders.draft, "src/half.ts"), "export const half");
  await drafts.restoreSource(id, first.version);
  assert.equal(source(), one);
  assert.equal(existsSync(join(folders.draft, "src/half.ts")), false);
  const back = await drafts.build(id, { words: null });
  assert.equal(back.version, first.version);
  assert.deepEqual(drafts.builds(id).map(({ version }) => version), [first.version, second.version, first.version], "it is the latest again");
  assert.deepEqual(readdirSync(folders.kept).sort(), [first.version, second.version].sort(), "the same content is on disk once");
  await assert.rejects(drafts.restoreSource(id, "0000000000000000"), refused("plugin_builder.build_missing"));
  await assert.rejects(drafts.restoreSource(id, "../../drafts"), refused("plugin_builder.build_missing"));
  assert.equal(source(), one);
});

test("a draft's plan, its builds and their files go with it", async t => {
  const { drafts, plans, id, folders } = await studio(t);
  plans.save(id, PLAN);
  await drafts.build(id);
  assert.equal(readdirSync(folders.kept).length, 1);
  await drafts.remove(id);
  assert.equal(existsSync(folders.kept), false);
  assert.equal(plans.state(id).plan, null);
  assert.equal(plans.save(id, PLAN).plan, null, "a draft that is gone takes no plan");
  await assert.rejects(async () => drafts.builds(id), refused("plugin_builder.draft_missing"));
});
