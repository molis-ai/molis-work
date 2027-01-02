import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_STUDIO_HOME_TABLES, partKey, partsGone, partsOf, recordStudioInstall, StudioDrafts } from "@molis-ai/molis-work-plugin-studio";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { ownerFilesRoot } from "../apps/local-host/dist/plugin-owner-files.js";
import { withStudioDatabase } from "../horizontal/plugin-studio/dist/drafts.js";
import { missesPart, usesPart } from "../horizontal/plugin-studio/dist/removed.js";
import { StudioRemovals } from "../horizontal/plugin-studio/dist/removals.js";

// Batch 114-4: what a version has no more of the installed one, what the person said of it, and what they asked for since.
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);
const made = ({ fields, page = false }: { fields: object; page?: boolean }) => ({ plugin_uuid: "x", name: "n", ui: { contributions: [], views: page ? [{ view_id: "entries", title: "All entries" }] : [] },
  actions: [{ capability_id: "entries", operation: "query", action: { title: "Read entries", effect: "read", input_schema: { type: "object", properties: {} }, output_schema: { type: "object", properties: fields } } }] }) as never;
const gone = (installed: Parameters<typeof made>[0], next: Parameters<typeof made>[0]) => partsGone(partsOf(made(installed), original => original), made(next)).map(({ kind, id, of_name }) => [kind, id, of_name]);

test("114-4 a field is missed wherever it stands in an answer, by the name of what it belongs to, and not once more for what was in it", () => {
  const entry = (fields: object) => ({ entry: { type: "object", properties: fields }, all: { type: "array", items: { type: "object", properties: { cost: { type: "object", properties: fields } } } } });
  assert.deepEqual(gone({ fields: entry({ id: {}, amount: {} }) }, { fields: entry({ id: {} }) }), [["output", "entry.amount", "Read entries"], ["output", "all.cost.amount", "Read entries"]]);
  assert.deepEqual(gone({ fields: entry({ id: {} }) }, { fields: {} }), [["output", "entry", "Read entries"], ["output", "all", "Read entries"]]);
  // A page that goes by the same id as an action takes none of its fields along.
  assert.deepEqual(gone({ fields: { a: {}, b: {} }, page: true }, { fields: { a: {} } }), [["output", "b", "Read entries"], ["page", "entries", undefined]]);
});

test("114-4 a role and a Skill that a version has no more are missed like an action, by their own names", () => {
  const plugin = (roles: readonly string[], skills: readonly string[]) => ({ plugin_uuid: "x", name: "n", agent: { roles: roles.map(name => ({ role_id: name.toLowerCase(), name })) }, methods: skills.map(name => ({ skill_id: name.toLowerCase(), name })) }) as never;
  const before = partsOf(plugin(["Writer", "Checker"], ["Minutes"]), original => original), missed = partsGone(before, plugin(["Writer"], []));
  assert.deepEqual(missed.map(({ kind, id, name }) => [kind, id, name]), [["role", "checker", "Checker"], ["skill", "minutes", "Minutes"]]);
  const at = (kind: string, id: string) => ({ title: "Weekly", enabled: true, uses: [{ kind, id }] });
  assert.deepEqual(missed.map(part => [usesPart(at(part.kind, part.id), part), usesPart(at(part.kind, "writer"), part)]), [[true, false], [true, false]]);
  assert.deepEqual([missesPart(at("role", "checker"), plugin(["Writer"], [])), missesPart(at("role", "writer"), plugin(["Writer"], []))], [true, false]);
});

function home(t: TestContext) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "studio-removals-")));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { home: directory, drafts: new StudioDrafts(directory, () => ownerFilesRoot(directory, PERSONAL_SPACE_PROJECT_ID)) };
}
test("114-4 what they wanted to keep is asked about again only in a turn of their own, and what they let go is not", async t => {
  const h = home(t), { build_uuid } = await h.drafts.create("Money"), removals = new StudioRemovals(h.home), part = (id: string) => ({ kind: "action" as const, id }), said = () => ["pdf", "csv"].map(id => removals.said(build_uuid, "one").get(partKey(part(id))));
  removals.ask(build_uuid, "one", [part("pdf"), part("csv")], true);
  removals.decide(build_uuid, "one", [part("pdf")], "kept");
  removals.decide(build_uuid, "one", [part("csv")], "agreed");
  removals.ask(build_uuid, "one", [part("pdf"), part("csv")], false);
  assert.deepEqual(said(), ["kept", "agreed"]);
  removals.ask(build_uuid, "one", [part("pdf"), part("csv")], true);
  assert.deepEqual(said(), ["asked", "agreed"]);
});

test("114-4 what they asked for since the version they use is whole after they went back to it", async t => {
  const h = home(t), { build_uuid, plugin_uuid } = await h.drafts.create("Money");
  const build = (version: string, words: string, digest: string) => withStudioDatabase(h.home, ({ writer }) => writer.prepare("INSERT INTO plugin_studio_builds (build_uuid, version, words, own, views, actions, package_digest, created_at) VALUES (?, ?, ?, 1, '[]', '[]', ?, ?)").run(build_uuid, version, words, digest, new Date().toISOString()));
  build("1", "Keep what I spend", "first"); recordStudioInstall(h.home, plugin_uuid, "first");
  build("2", "Add a currency", "second"); recordStudioInstall(h.home, plugin_uuid, "second");
  recordStudioInstall(h.home, plugin_uuid, "first");
  assert.deepEqual(h.drafts.saidSince(build_uuid, "first"), ["Add a currency"]);
  build("3", "And tags", "third");
  assert.deepEqual(h.drafts.saidSince(build_uuid, "first"), ["And tags", "Add a currency"]);
  // The team built once more while the sheet of the third was open.
  build("4", "And a chart", "fourth"); recordStudioInstall(h.home, plugin_uuid, "third");
  assert.deepEqual(h.drafts.saidSince(build_uuid, "third"), ["And a chart"]);
});
