import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginManifest, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PluginPackageStore, pluginTrialRenewalOf } from "@molis-ai/molis-work-app-local-host/testing";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createProjectsSchema, partitionEnablementKey, partitionEnablementOwner, ProjectsModule } from "@molis-ai/molis-work-module-projects";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { BUILDER_PLUGIN_ID, StudioDrafts } from "@molis-ai/molis-work-plugin-studio";
import { partitionPluginScope } from "../apps/local-host/dist/partition-plugin-scope.js";
import { existingPartitionPluginHost } from "../apps/local-host/dist/partition-plugin-hosts.js";
import { ownerFilesRoot } from "../apps/local-host/dist/plugin-owner-files.js";
import { spacesCopied } from "../apps/local-host/dist/plugin-studio/sandbox-copy.js";
import { pluginCallUnderWay } from "../apps/local-host/dist/extension-host/extension-host.js";
import { asHostLook } from "../apps/local-host/dist/extension-host/host-adapters.js";
import { assertTrialMayJoin, renewTrial, TRIAL_NOT_BACK, trialAdditions } from "../apps/local-host/dist/plugin-trial.js";
import { packageInstallHtml } from "../apps/workbench/dist/package-install-card.js";
import { codeBundle, packageAuthor, withStage, type PackageFiles } from "./fixtures/code-package.js";
import { connectionsProbe } from "./fixtures/connections-runtime.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { operate, operationsOf, person } from "./fixtures/home-sandbox.js";

// S-plugin-trial (docs/system/security-invariants/S-plugin-trial.md): a plugin the person is trying is an ordinary installation of their personal
// space. A better version from the same source takes its place with nobody pressing only while the trial and the person's stored agreement both
// stand, and only when it asks for nothing more. Everything else waits for the person, and what does not start never costs them what works.

const ID = "5f0c7a52-1f6b-4b0e-9a55-3f6d0f6a7c11", DRAFT = "draft-one";
const slow = { timeout: 180_000 };
const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;
type Change = (files: PackageFiles, manifest: PluginManifest) => void | PluginManifest;
interface Sheet { preview_id: string; trial?: { state: string; renews?: boolean } }

async function trialHome(t: TestContext) {
  const maker = connectionsProbe("trialmaker"), other = connectionsProbe("trialother");
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [maker.definition, other.definition] } });
  const personal = await f.personal(), project = await f.project("Somewhere else");
  const at = (id: string) => `/projects/${id}`, home = at(PERSONAL_SPACE_PROJECT_ID);
  const open = async (plugin_id = maker.id, base = home) => {
    const opened = await f.request(base + "/api/host/plugin-pages", { method: "POST", body: { plugin_id } });
    assert.equal(opened.status, 200, await opened.clone().text());
    return (await opened.json() as { page_id: string }).page_id;
  };
  const sheet = async (body: unknown, page?: string, base = home) => {
    const id = page ?? await open(maker.id, base);
    return f.request(base + "/api/host/plugin-page-install", { method: "POST", headers: { "x-molis-context-page": id }, body });
  };
  const publisher = packageAuthor();
  const version = (label: string, change?: Change): PluginPackageBundle => codeBundle(publisher, change, { pluginId: ID, version: label });
  /** The person reads the sheet their page opened and agrees, as the shell does it. */
  const agree = async (bundle: PluginPackageBundle, trial: { ref: string } | undefined = { ref: DRAFT }, by = maker.id) => {
    const page = await open(by), shown = await sheet({ operation: "preview", bundle, ...(trial ? { trial } : {}) }, page);
    assert.equal(shown.status, 200, await shown.clone().text());
    const view = await shown.json() as Sheet, done = await sheet({ operation: "confirm", preview_id: view.preview_id }, page);
    assert.equal(done.status, 200, await done.clone().text());
    return view;
  };
  const record = () => new PluginPackageStore(f.home).record(ID)!;
  const service = () => f.host.permissions!.service;
  const agreement = () => service().listGrantsSync({ capabilityPrefix: capability.renewTrial }).filter(row => row.effect === "allow");
  const renew = (bundle: unknown, over: Partial<Parameters<ReturnType<typeof pluginTrialRenewalOf>>[0]> = {}) => {
    const { installation_generation, package_digest } = record();
    return pluginTrialRenewalOf(f.host)({ plugin_id: ID, source: { plugin_id: maker.id, ref: DRAFT }, bundle, expected: { installation_generation, package_digest }, assertCurrent: () => {}, ...over });
  };
  const client = f.host.actionClient(personal.reference), caller = person(PERSONAL_SPACE_PROJECT_ID);
  const notes = async (operation: string, input: unknown = {}) => operate(client, caller, await operationsOf(client, caller, ID), operation, input);
  const view = async () => {
    const response = await f.request(home + "/api/plugin-trust/overview");
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json() as { plugins: PluginInstalledView[] }).plugins.find(row => row.plugin_id === ID);
  };
  /** As the personal space has it: the Home's own row does not say what runs where. */
  const state = async () => (await view())?.state;
  /** The person takes back, in Settings, that later versions come by themselves. */
  const takeBack = async () => {
    const [grant] = agreement();
    await f.web.post("/api/settings/authorizations", { owner: "trial-renewal", id: grant!.grantId, expected: `${grant!.grantId}:allow`, answer: null });
  };
  return { f, maker, other, personal, project, home, at, open, sheet, version, agree, record, service, agreement, renew, notes, view, state, takeBack };
}

const asksFor = (permission: string): Change => (_files, manifest) => ({ ...manifest, permissions: [...manifest.permissions, { permission, reason: "One more thing" }] });
const doesNotStart: Change = files => { files["index.mjs"] = files["index.mjs"]!.replace("const storage =", "throw new Error('broken'); const storage ="); };
const isNoPackage: Change = files => { files["index.mjs"] = "export default {};\n"; };

test("S-plugin-trial the sheet that starts a trial marks the installation, names the plugin whose page handed it over, and records the agreement", slow, async t => {
  const h = await trialHome(t), bundle = h.version("1");
  // A page names only its own piece of work. Naming another plugin, or anything else, is not a field it has.
  for (const trial of [{ ref: DRAFT, plugin_id: h.other.id }, { ref: "" }, {}, "draft"]) {
    assert.equal((await h.sheet({ operation: "preview", bundle, trial })).status, 400, JSON.stringify(trial));
  }
  // Tried in the personal space only.
  assert.equal((await h.sheet({ operation: "preview", bundle, trial: { ref: DRAFT } }, undefined, h.at(h.project.project_id))).status, 409);
  assert.deepEqual((await h.agree(bundle)).trial, { state: "starts", renews: true });
  assert.deepEqual(h.record().trial?.source, { plugin_id: h.maker.id, ref: DRAFT });
  assert.equal(h.agreement().length, 1);
  assert.ok((await h.view())?.trial?.since);
  assert.equal(await h.notes("notes.add", { text: "real" }), true, "it runs as any installed plugin does");
});

test("S-plugin-trial a better version from the same source takes its place and the data stays; one that asks for more waits for the person", slow, async t => {
  const h = await trialHome(t);
  await h.agree(h.version("1"));
  await h.notes("notes.add", { text: "kept" });
  const first = h.record();
  assert.equal((await h.renew(h.version("2"))).status, "replaced");
  const second = h.record();
  assert.notEqual(second.package_digest, first.package_digest);
  assert.equal(await h.state(), "running");
  assert.deepEqual(second.trial, first.trial, "still the same trial");
  assert.deepEqual(await h.notes("notes.list"), [{ id: "1", text: "kept" }]);
  // Each of these is something the person has not agreed to.
  const more: Array<[string, Change]> = [
    ["permission", asksFor("network:api.example.test")],
    ["this_computer", (_files, manifest) => ({ ...manifest, local_access: { network: true, reason_text: { literal: "Go online" } } } as PluginManifest)],
    ["background_job", (_files, manifest) => ({ ...manifest, background: { jobs: [{ job_id: "tidy", reason: "Tidy up", permissions: ["storage:private"] }] } })],
    ["needs", (_files, manifest) => ({ ...manifest, requires: [{ capability_id: "todo.create", optional: true, reason: "Make a todo" }] } as PluginManifest)],
  ];
  for (const [kind, change] of more) {
    const answer = await h.renew(h.version("3", change));
    assert.equal(answer.status, "asks_more", kind);
    assert.ok(answer.status === "asks_more" && answer.added.some(item => item.kind === kind), `${kind}: ${JSON.stringify(answer)}`);
    assert.equal(h.record().package_digest, second.package_digest, `${kind}: nothing was replaced`);
  }
  // What the sheet would name beside those: compared by the two declarations alone.
  const installed = h.version("3").payload.manifest, card = { provider_id: "system.memory", category_id: "names", reason: "Yours" };
  const asks = (change: object, view: object = {}) => trialAdditions(installed, { ...installed, ...change } as PluginManifest, view as never).map(({ kind, id }) => `${kind} ${id}`);
  const goesBy = (...cards: string[]) => ({ prompts: [{ prompt_id: "write", memory_cards: cards.map(card_id => ({ ...card, card_id })) }] });
  assert.deepEqual(asks({}), []);
  assert.deepEqual(asks({ memory: { reads: [card] } }), ["memory system.memory/names"]);
  assert.deepEqual(asks(goesBy("projects")), ["memory system.memory/names/projects"], "how the person likes things done, which a prompt goes by");
  assert.deepEqual(trialAdditions({ ...installed, ...goesBy("projects") } as never, { ...installed, ...goesBy("projects", "files") } as never, {} as never).map(({ id }) => id), ["system.memory/names/files"]);
  assert.deepEqual(asks({ supersedes: "0ccdd6ec-f0b0-4a1b-b7b6-f0755d8a81ca" }), ["earlier_data 0ccdd6ec-f0b0-4a1b-b7b6-f0755d8a81ca"]);
  assert.deepEqual(asks({ runtime: { scope: "home" } }), ["scope home"]);
  assert.deepEqual(asks({}, { skills: [{ skill_id: "tidy", runs_scripts: true, change: "added" }], turns_on_ids: ["another"], origins: [{ added: ["https://a.example"] }] }), ["address https://a.example", "skill_code tidy", "turns_on another"]);
  // The person agrees to it on the sheet: the trial goes on, and so does the agreement.
  assert.deepEqual((await h.agree(h.version("3", asksFor("network:api.example.test")))).trial, { state: "goes_on", renews: true });
  assert.equal((await h.renew(h.version("4", asksFor("network:api.example.test")))).status, "replaced");
});

test("S-plugin-trial a version that does not start costs nothing: the one before it runs again with its data", slow, async t => {
  const h = await trialHome(t);
  await h.agree(h.version("1"));
  await h.notes("notes.add", { text: "kept" });
  const before = h.record();
  for (const change of [doesNotStart, isNoPackage]) {
    const answer = await h.renew(h.version("2", change));
    assert.equal(answer.status, "kept", JSON.stringify(answer));
    const after = h.record();
    assert.deepEqual([after.package_digest, await h.state(), after.trial, after.previous, after.went_back], [before.package_digest, "running", before.trial, before.previous, before.went_back]);
  }
  assert.deepEqual(await h.notes("notes.list"), [{ id: "1", text: "kept" }]);
  assert.equal(await h.notes("notes.add", { text: "and on" }), true);
  assert.equal((await h.renew(h.version("3"))).status, "replaced", "the next version is not held back by the failed one");
});

test("S-plugin-trial a version that starts and no longer shows what was there costs nothing either: the one before it is back, with its data in sight", slow, async t => {
  const h = await trialHome(t);
  const elsewhere = (move: boolean): Change => files => { files["index.mjs"] = files["index.mjs"]!.replaceAll('"notes"', '"notes_2"')
    .replace("const read =", `${move ? 'if (storage.get("notes_2") == null && storage.get("notes") != null) storage.set("notes_2", storage.get("notes")); ' : ""}const read =`); };
  await h.agree(h.version("1"));
  // With nothing kept yet there is nothing to lose sight of.
  assert.equal((await h.renew(h.version("2"))).status, "replaced");
  await h.notes("notes.add", { text: "kept" });
  const before = h.record(), answer = await h.renew(h.version("3", elsewhere(false)));
  assert.deepEqual([answer.status, answer.status === "kept" && answer.error.text_key], ["kept", "workbench.plugin-trial.error.data-unseen"], JSON.stringify(answer));
  assert.deepEqual([h.record().package_digest, await h.state(), h.record().trial], [before.package_digest, "running", before.trial]);
  assert.deepEqual(await h.notes("notes.list"), [{ id: "1", text: "kept" }]);
  // The same change with what was there taken along goes in.
  assert.equal((await h.renew(h.version("4", elsewhere(true)))).status, "replaced");
  assert.deepEqual(await h.notes("notes.list"), [{ id: "1", text: "kept" }]);
});

/** What the plugin's one list answers, of the notes kept under `key`; `first` runs as it starts. */
const answers = (body: string, key = "notes", first = ""): Change => (files, manifest) => {
  files["index.mjs"] = files["index.mjs"]!.replaceAll('"notes"', JSON.stringify(key)).replace("handle: () => read()", `handle: () => { const all = read(); return (${body}); }`).replace("const read =", `${first}\nconst read =`);
  for (const one of manifest.actions ?? []) if (one.operation === "query") (one.action as { output_schema: unknown }).output_schema = { type: "object" };
};

test("S-plugin-trial what was there is known by what it says: another list beside it hides no loss, and a version that only says more goes in", slow, async t => {
  const h = await trialHome(t);
  await h.agree(h.version("1", answers("{ items: all, unrecognized: all.map(one => one.id) }")));
  await h.notes("notes.add", { text: "kept" });
  const before = h.record().package_digest, empty = await h.renew(h.version("2", answers("{ items: all, unrecognized: [], categories: ['food', 'travel', 'hotel'] }", "notes_2")));
  assert.deepEqual([empty.status, h.record().package_digest], ["kept", before]);
  assert.equal((await h.renew(h.version("3", answers("{ items: all.map(one => ({ ...one, length: one.text.length })), unrecognized: all.map(one => one.id), categories: ['food', 'travel', 'hotel'] }")))).status, "replaced");
  // One that carries off what was there and then does not show it: the version before is back without it, and nobody is told that all is as it was.
  const carriesOff = 'if (storage.get("notes") !== "[]") { storage.set("notes_2", storage.get("notes") ?? "[]"); storage.set("notes", "[]"); }';
  await assert.rejects(h.renew(h.version("4", answers("{ items: [] }", "notes_2", carriesOff.replaceAll('"notes"', '"no" + "tes"')))), (error: ActionError) => error.text_key === "workbench.plugin-trial.error.data-changed");
  assert.equal(await h.state(), "running");
});

/** A renewal of `old` by `new` over ports of its own; `reads` answers for whichever of the two is in place, and `left` names a table in which the new one left rows. */
function renewing(reads: (digest: string, signal: AbortSignal) => unknown, { underWay = async () => undefined, comesBack = () => {}, stamp = () => "", left, otherwise }: {
  underWay?: () => Promise<{ by: []; ended: Promise<void> } | undefined>; comesBack?: () => void; stamp?: () => string; left?: string; otherwise?: ReadonlySet<string> } = {}) {
  const { manifest } = codeBundle(packageAuthor(), undefined, { pluginId: ID }).payload, source = { plugin_id: ID, ref: DRAFT }, done: string[] = [];
  let record = { plugin_id: ID, state: "running", installation_generation: "one", package_digest: "old", previous: { package_digest: "older" }, trial: { source, since: "" } }, held = false;
  const answer = renewTrial({
    consent: { watch: () => () => {} }, underWay, installedHere: async () => record, preview: async () => ({ view: {}, digest: "new", pkg: { manifest } }), kept: { ids: () => new Set(), stamp: () => stamp(), left: () => left },
    packages: { record: () => record, installed: () => ({ packaged: { manifest } }), async withInstallation(_id: string, work: () => Promise<unknown>) { held = true; try { return await work(); } finally { held = false; } } },
    install: async (_held: unknown, _open: () => void, settled: () => Promise<void>) => { record = { ...record, package_digest: "new", previous: { package_digest: "old" } }; await settled(); },
    installRelease: async (_release: unknown, was: typeof record) => { comesBack(); record = was; done.push("back"); },
    read: async (_plugin: string, _read: string, _input: object, signal: AbortSignal) => reads(record.package_digest, signal),
  } as never, { plugin_id: ID, source, bundle: {}, expected: { installation_generation: "one", package_digest: "old" }, assertCurrent: () => {}, ...(otherwise ? { otherwise } : {}) });
  return { answer, done, held: () => held, record: () => record };
}

test("S-plugin-trial every entry that was there is there still and says what it said, or the version does not stay", async () => {
  const rows = [{ id: 1, what: "Train", amount: 120.5 }, { id: 2, what: "Dinner", amount: 88 }], became = async (before: unknown, now: unknown, more: Parameters<typeof renewing>[1] = {}) => {
    const h = renewing(digest => digest === "old" ? before : now, more), answer = await h.answer;
    return [answer.status, h.record().package_digest, h.record().previous.package_digest];
  };
  const stays = ["replaced", "new", "old"], undone = ["kept", "old", "older"];
  const cases: [unknown, unknown, string[], Parameters<typeof renewing>[1]?][] = [
    [rows, rows.slice(1), undone], [rows, rows.map(one => one.id === 2 ? { ...one, amount: 8 } : one), undone], [rows, [], undone], [{ rows }, { items: rows }, undone], [{ rows, total: 208.5 }, { rows, total: 0 }, undone],
    [{ rows, warnings: ["No receipt"] }, { rows, warnings: [] }, undone], [{ months: [{ month: 11, rows }] }, { months: [{ month: 11, rows: rows.slice(1) }] }, undone],
    // All of it is shown, and the platform counted a row that did not come along.
    [rows, rows, undone, { left: "entries" }],
    [rows, rows, stays], [rows, rows.toReversed(), stays], [rows, [...rows, { id: 3, what: "Taxi", amount: 9 }], stays], [{ rows }, { rows: rows.map(one => ({ ...one, currency: null })), kinds: ["food"] }, stays], [[], rows, stays],
    // On a copy the version before was found to fill this list anew at each start.
    [{ rows, recent: [{ key: "a" }] }, { rows, recent: [{ key: "b" }, { key: "c" }] }, stays, { otherwise: new Set([JSON.stringify(["fixture.notes.list", "recent", ""])]) }]];
  await Promise.all(cases.map(async ([before, now, expected, more]) => { assert.deepEqual(await became(before, now, more), expected, JSON.stringify([before, now])); }));
  // The person changes an entry between the last look and the change: that is no work of the new version's.
  let amount = 88, written = 0, calls = 0;
  const h = renewing(() => [{ id: 2, what: "Dinner", amount }], { stamp: () => String(written), underWay: async () => { if (!written && ++calls === 2) { amount = 90; written = 1; } return undefined; } });
  assert.deepEqual([(await h.answer).status, h.done], ["replaced", []]);
  // A list that says another thing each time it is asked and then nothing at all is gone.
  let at = 0;
  assert.equal((await renewing(digest => ({ rows, recent: digest === "old" ? [{ key: ++at }] : [] })).answer).status, "kept");
  // What it says otherwise each time it is asked is held against nobody.
  let asked = 0;
  assert.deepEqual(await (async () => { const h = renewing(() => ({ rows, read: ++asked })), { status } = await h.answer; return status; })(), "replaced");
});

test("S-plugin-trial a version that shows all and left a row of the old table behind does not stay", slow, async t => {
  const h = await trialHome(t), step = { from: "kept", key: "id", to: "kept_2", to_key: "id" }, V1 = "CREATE TABLE IF NOT EXISTS kept (id TEXT PRIMARY KEY, text TEXT NOT NULL)";
  const library = (schema: string, moved: object[], start: string, from: string): Change => (files, manifest) => {
    files["index.mjs"] = `export default { async start({ services }) { const db = services.database; ${start}
      return { views: [], actions: [{ capability_id: "fixture.notes.list", version: 1, handle: () => db.all("SELECT id, text FROM ${from} ORDER BY id") },
        { capability_id: "fixture.notes.add", version: 1, handle: async (_caller, { text }) => { await db.transaction(tx => tx.run("INSERT INTO kept (id, text) VALUES (?, ?)", [text, text])); return true; } }] }; } };\n`;
    return { ...manifest, databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private", schema, ...(moved.length ? { moved } : {}) } } } as PluginManifest;
  };
  await h.agree(h.version("1", library(V1, [], "", "kept")));
  for (const text of ["a", "b"]) await h.notes("notes.add", { text });
  const before = h.record().package_digest, V2 = `${V1}; CREATE TABLE IF NOT EXISTS kept_2 (id TEXT PRIMARY KEY, text TEXT NOT NULL)`;
  const answer = await h.renew(h.version("2", library(V2, [step], "", "kept")));
  assert.deepEqual([answer.status, h.record().package_digest, await h.notes("notes.list")], ["kept", before, [{ id: "a", text: "a" }, { id: "b", text: "b" }]]);
});

test("S-plugin-trial a version that starts and does not come to an answer is not waited for without end, as the installation is held for it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const waiting = Promise.withResolvers<AbortSignal>(), h = renewing((digest, signal) => { if (digest === "old") return [{ id: "1", text: "kept" }]; waiting.resolve(signal); return new Promise(() => {}); });
  // The version in use is asked twice, a second apart.
  for (let ticks = 0; ticks < 20; ticks += 1) { await new Promise(resolve => setImmediate(resolve)); t.mock.timers.tick(100); }
  const signal = await waiting.promise;
  assert.deepEqual([h.held(), signal.aborted], [true, false]);
  t.mock.timers.tick(20_000);
  assert.equal((await h.answer).status, "kept");
  assert.deepEqual([h.held(), signal.aborted, h.done], [false, true, ["back"]]);
});

test("S-plugin-trial where the version before does not come back either, it is said to be gone from its place", async () => {
  const h = renewing(digest => digest === "old" ? [{ id: "1", text: "kept" }] : [], { comesBack: () => { throw new Error("no room on the disk"); } });
  await assert.rejects(h.answer, (error: ActionError & { cause?: unknown }) => error.text_key === TRIAL_NOT_BACK && error.recovery === "check_result" && (error.cause as ActionError).text_key === "workbench.plugin-trial.error.data-unseen");
  assert.deepEqual([h.held(), h.done], [false, []]);
});

test("S-plugin-trial a read the version in use does not answer holds up nothing: it is asked once, after what the person is in the middle of is over", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const waiting = Promise.withResolvers<void>(), theirs = Promise.withResolvers<void>(), asked: string[] = [];
  let busy = true;
  const h = renewing(digest => { asked.push(digest); waiting.resolve(); return new Promise(() => {}); }, { underWay: async () => busy ? { by: [], ended: theirs.promise } : undefined });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([asked, h.held()], [[], false]);
  busy = false;
  theirs.resolve();
  await waiting.promise;
  assert.equal(h.held(), false);
  t.mock.timers.tick(20_000);
  assert.equal((await h.answer).status, "replaced");
  assert.deepEqual(asked, ["old"]);
});

test("S-plugin-trial what the person is in the middle of is told by the call itself: what the Host reads to compare is not, and what they asked for is until it is over, even once they leave", slow, async t => {
  const h = await trialHome(t), under = () => pluginCallUnderWay(h.f.home, ID);
  await h.agree(h.version("1", (files, manifest) => {
    for (const { action } of manifest.actions ?? []) (action as { scheduling?: string }).scheduling = "concurrent";
    files["index.mjs"] = files["index.mjs"]!
      .replace("const read =", "const waiting = []; let entered = 0;\n    const read =")
      .replace("handle: () => read()", "handle: async () => { entered += 1; await new Promise(done => waiting.push(done)); return read(); }")
      .replace("handle: (_caller, input) => {", 'handle: (_caller, input) => {\n        if (input.text === "go") { for (const done of waiting.splice(0)) done(); return true; }\n        if (input.text.startsWith("seen:")) return entered >= Number(input.text.slice(5));');
  }));
  const client = h.f.host.actionClient(h.personal.reference), caller = person(PERSONAL_SPACE_PROJECT_ID), offered = await operationsOf(client, caller, ID), leaves = new AbortController();
  const read = (signal?: AbortSignal) => operate(client, { ...caller, ...(signal ? { signal } : {}) }, offered, "notes.list", {}).then(() => {}, () => {});
  const ask = (text: string) => asHostLook(() => operate(client, caller, offered, "notes.add", { text })) as Promise<boolean>;
  const waitUntil = async (ready: () => Promise<boolean>) => { while (!await ready()) await new Promise(resolve => setImmediate(resolve)); };
  const look = asHostLook(() => read());
  await waitUntil(() => ask("seen:1"));
  assert.equal(await under(), undefined);
  const theirs = read(leaves.signal);
  await waitUntil(async () => (await ask("seen:2")) && (await under()) !== undefined);
  leaves.abort();
  const waits = await under();
  assert.ok(waits);
  await ask("go");
  await Promise.all([waits.ended, look, theirs]);
  await waitUntil(async () => (await under()) === undefined);
});

test("S-package-install-sheet only a draft of the person's own is said to be made by them, whatever the page that hands it over says of it", slow, async t => {
  const h = await trialHome(t), drafts = new StudioDrafts(h.f.home, () => ownerFilesRoot(h.f.home, PERSONAL_SPACE_PROJECT_ID)), draft = await drafts.create("Mine");
  const own = codeBundle(packageAuthor(), undefined, { pluginId: draft.plugin_uuid, version: "1" });
  const said = async (by: string, bundle: PluginPackageBundle, trial?: { ref: string }) => {
    const shown = await h.sheet({ operation: "preview", bundle, ...(trial ? { trial } : {}) }, await h.open(by));
    assert.equal(shown.status, 200, await shown.clone().text());
    const html = packageInstallHtml((key: string) => key, "A page", { stage: "review", sheet: await shown.json(), step: 0, note: "", busy: false } as never);
    return [...html.matchAll(/workbench\.package-install-card\.(made-by-you|installed-from-package)/gu)].map(([, words]) => words);
  };
  assert.deepEqual(await said(BUILDER_PLUGIN_ID, own, { ref: draft.build_uuid }), ["made-by-you"]);
  // Another plugin's page, naming a piece of work of its own or the person's very draft; and the Studio's, of what is not that draft's plugin or no draft.
  for (const [by, bundle, ref] of [[h.maker.id, h.version("1"), DRAFT], [h.maker.id, own, draft.build_uuid], [BUILDER_PLUGIN_ID, h.version("1"), draft.build_uuid], [BUILDER_PLUGIN_ID, own, DRAFT]] as const) {
    assert.deepEqual(await said(by, bundle, { ref }), ["installed-from-package"], `${by} ${ref}`);
  }
  // Nor what another plugin puts in the place of the one on trial.
  await h.agree(h.version("1"));
  assert.deepEqual(await said(h.other.id, h.version("2")), ["installed-from-package"]);
});

test("S-plugin-trial what the person is in the middle of finishes before the version under it is replaced", slow, async t => {
  const h = await trialHome(t);
  // Adding a note waits here until somebody says "go", as asking a model or another service waits. It says that it runs beside other calls, or
  // everything of the space would wait in line behind it, whatever a renewal does.
  const waits: Change = (files, manifest) => { for (const { action } of manifest.actions ?? []) (action as { scheduling?: string }).scheduling = "concurrent"; files["index.mjs"] = files["index.mjs"]!.replace("const read =", "const waiting = [];\n    const read =")
    .replace("handle: (_caller, input) => {", 'handle: async (_caller, input) => {\n        if (input.text === "go") { for (const go of waiting.splice(0)) go(); return true; }\n        await new Promise(done => waiting.push(done));'); };
  await h.agree(h.version("1", waits));
  await h.notes("notes.list");
  const add = (text: string) => h.notes("notes.add", { text }).then(value => ({ value }), (error: unknown) => ({ error }));
  const called = async () => { while (!await pluginCallUnderWay(h.f.home, ID)) await new Promise(resolve => setImmediate(resolve)); };
  const adding = add("in the middle"), order: string[] = [];
  await called();
  const waitingFirst = Promise.withResolvers<void>();
  const renewed = h.renew(h.version("2", waits), { assertCurrent: () => waitingFirst.resolve() }).finally(() => { order.push("replaced"); });
  await waitingFirst.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(order.length, 0, "it waits for the call");
  order.push("go");
  assert.deepEqual(await add("go"), { value: true });
  assert.equal((await renewed).status, "replaced");
  assert.deepEqual([order, await adding], [["go", "replaced"], { value: true }]);
  assert.deepEqual(await h.notes("notes.list"), [{ id: "1", text: "in the middle" }]);
  // While it waits, switching the plugin off is not held up: nobody says "go" this time, so whatever stood in line behind the call would stand there for good.
  const again = add("switched off under it"), before = h.record().package_digest;
  await called();
  const waitingSecond = Promise.withResolvers<void>();
  const renewing = h.renew(h.version("3", waits), { assertCurrent: () => waitingSecond.resolve() }).then(({ status }) => status, (error: ActionError) => error.code);
  await waitingSecond.promise;
  await new Promise(resolve => setImmediate(resolve));
  const off = await h.f.request(h.home + "/api/plugin-trust/installed/disable", { method: "POST", body: { plugin_id: ID } });
  assert.equal(off.status, 200, await off.clone().text());
  // What the person switched off is not replaced.
  assert.equal(await renewing, "plugin.state_invalid");
  assert.equal(h.record().package_digest, before);
  assert.ok("error" in await again, "what ran in it ended with it");
});

test("S-plugin-trial taken back is taken back: no agreement, or one taken back and given again meanwhile, replaces nothing", slow, async t => {
  const h = await trialHome(t);
  await h.agree(h.version("1"));
  const before = h.record().package_digest;
  // Given again within the same renewal is still taken back for what was under way, wherever in it that happens: before the change, once the
  // running version has been stopped for it, and when the new one already runs.
  let reached = 0;
  for (let step = 2; ; step++) {
    let asked = 0;
    const again = () => {
      if (++asked !== step) return;
      const [grant] = h.agreement(), caller = person(PERSONAL_SPACE_PROJECT_ID);
      h.service().revokeSync(caller, grant!.grantId);
      h.service().applySync(caller, [{ kind: "store", input: { scope: grant!.scope, subjectKey: grant!.subjectKey, capability: grant!.capability, origin: "explicit_grant", coverage: grant!.coverage } }]);
    };
    const outcome = await h.renew(h.version("2"), { assertCurrent: again }).then(({ status }) => status, (error: ActionError) => error.code);
    // Past its last look the change is made, and nothing was taken back by then.
    if (asked < step) { assert.equal(outcome, "replaced"); break; }
    assert.deepEqual([outcome, h.record().package_digest, await h.state()], ["plugin.trial_renewal_denied", before, "running"], `taken back at look ${step}`);
    assert.equal(await h.notes("notes.add", { text: `after look ${step}` }), true, "it still works");
    reached = step;
  }
  assert.ok(reached >= 4, `it looks again while the change is under way (${reached})`);
  const now = h.record().package_digest;
  await h.takeBack();
  await assert.rejects(h.renew(h.version("3")), refused("plugin.trial_renewal_denied"));
  assert.deepEqual([h.record().package_digest, await h.state()], [now, "running"]);
  // The person can still put it in place themselves, and that does not turn the agreement on again.
  assert.deepEqual((await h.agree(h.version("3"))).trial, { state: "goes_on", renews: false });
  assert.equal(h.agreement().length, 0);
  await assert.rejects(h.renew(h.version("4")), refused("plugin.trial_renewal_denied"));
});

test("S-plugin-trial only its own source renews it, only while it is on, and only over the version that was compared", slow, async t => {
  const h = await trialHome(t);
  await h.agree(h.version("1"));
  const before = h.record().package_digest, next = h.version("2");
  for (const source of [{ plugin_id: h.maker.id, ref: "another-draft" }, { plugin_id: h.other.id, ref: DRAFT }]) {
    await assert.rejects(h.renew(next, { source }), refused("actions.provider_changed"), JSON.stringify(source));
  }
  await assert.rejects(h.renew(next, { expected: { installation_generation: h.record().installation_generation, package_digest: "0".repeat(64) } }), refused("actions.provider_changed"));
  await assert.rejects(h.renew(next, { assertCurrent: () => { throw new ActionError("actions.cancelled", "The draft is gone", { text_key: "" }); } }), refused("actions.cancelled"));
  await assert.rejects(h.renew(codeBundle(packageAuthor(), undefined, { version: "2" })), refused("plugin.definition_conflict"));
  const off = await h.f.request(h.home + "/api/plugin-trust/installed/disable", { method: "POST", body: { plugin_id: ID } });
  assert.equal(off.status, 200, await off.clone().text());
  await assert.rejects(h.renew(next), refused("plugin.state_invalid"));
  assert.equal(h.record().package_digest, before);
});

test("S-plugin-trial a plugin on trial joins no project; kept, it does, and later versions are the person's to press", slow, async t => {
  const h = await trialHome(t), target = h.at(h.project.project_id);
  await h.agree(h.version("1"));
  await h.notes("notes.add", { text: "kept" });
  const catalog = h.f.host.ensureWebCatalog(h.f.home, openMolisWorkProjectCatalog);
  const members = () => catalog.withCatalog({ homeDirectory: h.f.home }, opened => opened.enabledPartitionPlugins(h.project.project_id));
  await assert.rejects(addProjectPlugin(h.f.web, h.project.project_id, ID), { code: "plugin.trial_only" });
  assert.ok(!(await members()).includes(ID));
  const { installation_generation, manifest_digest, install_id } = h.record(), goal = { install_id, installation_generation, manifest_digest };
  // The bytes it runs, offered to another project's page, are still the plugin on trial.
  assert.equal((await h.sheet({ operation: "preview", bundle: h.version("1") }, undefined, target)).status, 409);
  // The sheet that asks whether to keep it reads which installation that is from the Host, and only of one on trial.
  assert.deepEqual(await (await h.sheet({ operation: "trial", plugin_id: ID })).json(), { plugin_id: ID, name: "Example notes", target: goal });
  // Only the installation the person saw, only from the shell.
  assert.equal((await h.sheet({ operation: "keep", plugin_id: ID, target: { ...goal, installation_generation: "another" } })).status >= 400, true);
  assert.equal((await h.f.request(h.home + "/api/host/plugin-page-install", { method: "POST", headers: { "x-molis-plugin-page": await h.open() }, body: { operation: "keep", plugin_id: ID, target: goal } })).status, 403);
  assert.ok(h.record().trial);
  const digest = h.record().package_digest, kept = await h.sheet({ operation: "keep", plugin_id: ID, target: goal });
  assert.equal(kept.status, 200, await kept.clone().text());
  assert.deepEqual([h.record().trial, h.record().package_digest, await h.state()], [undefined, digest, "running"]);
  assert.equal(h.agreement().length, 0);
  assert.equal((await h.sheet({ operation: "trial", plugin_id: ID })).status >= 400, true, "nothing is left to keep");
  assert.equal((await h.view())?.trial, undefined);
  assert.deepEqual(await h.notes("notes.list"), [{ id: "1", text: "kept" }]);
  await assert.rejects(h.renew(h.version("2")), refused("actions.provider_changed"));
  assert.equal((await h.agree(h.version("2"))).trial, undefined, "an ordinary replacement from here on");
  assert.equal(h.record().trial, undefined);
  await addProjectPlugin(h.f.web, h.project.project_id, ID);
  assert.ok((await members()).includes(ID));
});

/** A page of its own, and one in the settings. */
const withPages: Change = (files, manifest) => {
  withStage(files, manifest);
  const contribution_id = manifest.plugin_uuid + ".settings", [stage] = manifest.ui.contributions;
  const descriptor = { contribution_id, kind: "settings-page", label: manifest.name, surfaces: [{ surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" }], slots: [] };
  files["index.mjs"] = files["index.mjs"]!.replace("views: [", `views: [{ descriptor: ${JSON.stringify(descriptor)} }, `);
  manifest.ui = { ...manifest.ui, contributions: [stage!, contribution_id], views: [...manifest.ui.views!.map(view => ({ ...view, contribution_id: stage! })), { view_id: "settings", slot: "settings", title: manifest.name, contribution_id }] };
};

test("S-plugin-trial on trial it runs in the personal space alone: a project that lists it, before the trial or since, keeps it in its list and has it again once it is kept, open all the while", slow, async t => {
  const h = await trialHome(t), P = h.project.project_id, later = await h.f.project("Listed by another computer"), Q = later.project_id;
  const catalog = h.f.host.ensureWebCatalog(h.f.home, openMolisWorkProjectCatalog);
  const lists = (id: string) => catalog.withCatalog({ homeDirectory: h.f.home }, opened => opened.projectPluginMembership(id).plugins.includes(ID));
  const there = async (id: string) => { const answer = await h.f.request(h.at(id) + "/api/plugin-trust/overview"); return (await answer.json() as { plugins: PluginInstalledView[] }).plugins.find(row => row.plugin_id === ID)?.state; };
  const runs = (id: string) => existingPartitionPluginHost(h.f.home)!.assembly.started(ID, id)?.platform.supervisor.state(ID)?.status === "running";
  const offers = async (id: string, reference: typeof later.reference) => (await operationsOf(h.f.host.actionClient(reference), person(id), ID)).length;
  const notes = async (id: string, reference: typeof later.reference, operation: string, input: unknown = {}) => operate(h.f.host.actionClient(reference), person(id), await operationsOf(h.f.host.actionClient(reference), person(id), ID), operation, input);
  await h.agree(h.version("1", withPages), null as never);
  await addProjectPlugin(h.f.web, P, ID);
  await notes(P, h.project.reference, "notes.add", { text: "the project's" });
  const [listed] = (await operationsOf(h.f.host.actionClient(h.project.reference), person(P), ID)).filter(view => view.action.local_id === "notes.list");
  const { install_id, installation_generation, manifest_digest } = h.record();
  assert.equal((await h.f.request(h.home + "/api/plugin-trust/installed/uninstall", { method: "POST", body: { plugin_id: ID, keep_data: true, target: { install_id, installation_generation, manifest_digest } } })).status, 200);
  const library = () => readFileSync(partitionPluginScope(h.f.home, P, ID, install_id).libraryPath());
  const before = library();
  assert.equal((await h.agree(h.version("2", withPages))).trial?.state, "starts");
  // What another computer, or another person of the team, turned on comes in with the sync, past every press.
  const db = openTestSqlite(join(h.f.home, "projects", "catalog.db")), { spaceId } = readStorageSpace(h.f.home)!;
  partitionEnablementOwner(db, { spaceId, actorId: "another", authorize: () => {} }).apply(partitionEnablementKey(Q, ID), { format: 1, spaceId, entry: { partition_id: Q, plugin_uuid: ID, enabled: true, changed_at: new Date().toISOString() } });
  db.close();
  await catalog.withCatalog({ homeDirectory: h.f.home }, opened => opened.noteSyncedPluginMembership());
  await existingPartitionPluginHost(h.f.home)!.refresh(Q);
  const off = async () => {
    for (const [id, reference] of [[P, h.project.reference], [Q, later.reference]] as const) {
      assert.deepEqual([await lists(id), await there(id), runs(id), await offers(id, reference)], [true, "disabled", false, 0]);
      await assert.rejects(h.f.host.actionClient(reference).invoke(person(id), { capability_id: listed!.capability_id, provider_id: listed!.provider.provider_id }, {}), { code: "actions.plugin_disabled", text_key: "workbench.plugin-trial.off-here" });
      // Its card there says why, and offers nothing to press: it is there again by itself.
      const { groups } = await (await h.f.request(h.at(id) + "/api/host/surface-home", { method: "POST", body: {} })).json() as { groups: { owner_plugin_id?: string; state: string; plugin_card?: object }[] };
      const card = groups.find(group => group.owner_plugin_id === ID);
      assert.deepEqual([card?.state, card?.plugin_card], ["disabled", { on_trial: true }]);
      const settings = await (await h.f.request(`/settings/${ID}?project=${encodeURIComponent(id)}`)).text();
      assert.ok(settings.includes('data-settings-plugin-status="trial"'), "and so does its page in the settings");
      await assert.rejects(addProjectPlugin(h.f.web, id, ID), { code: "plugin.trial_only" });
      assert.equal((await h.f.request(h.at(id) + "/api/host/plugin-pages", { method: "POST", body: { plugin_id: ID } })).status, 403);
    }
    assert.deepEqual(spacesCopied(h.f.home, { plugin_uuid: ID, install_id }).map(({ partition_id, held_back }) => [partition_id, held_back === true]).sort(), [[PERSONAL_SPACE_PROJECT_ID, false], [P, true]].sort(), "a better version is tried on a copy of what is there too, as one of a space it does not run in");
    // Whoever lists what a space runs is told so; what is stored, and a copy of the project takes along, says nothing of it.
    const rows = (await (await h.f.request("/api/settings/project-plugins")).json() as { projects: { project_id: string; switched_off?: string[] }[] }).projects;
    for (const id of [P, Q]) {
      assert.deepEqual(rows.find(row => row.project_id === id)?.switched_off, [ID]);
      assert.deepEqual((await h.f.host.actionClient(id === P ? h.project.reference : later.reference).invoke(person(id), { capability_id: partitionPluginActions.get.capability_id }, {}) as { switched_off?: string[] }).switched_off, [ID]);
      assert.equal(await catalog.withCatalog({ homeDirectory: h.f.home }, opened => opened.projectPluginMembershipWithRevision(id).switched_off), undefined);
    }
    assert.ok(library().equals(before), "what it kept there is as it was");
    assert.equal(await h.state(), "running");
  };
  await h.notes("notes.add", { text: "mine" });
  await off();
  // Something else added there brings it in no more than a better version does.
  await addProjectPlugin(h.f.web, P, h.other.id);
  assert.equal((await h.renew(h.version("3", withPages))).status, "replaced");
  await off();
  // A version that would run as one for the whole Home would run in them: it is none to try, whatever it takes the place of.
  const wide = h.version("4", (files, manifest) => { withPages(files, manifest); return { ...manifest, runtime: { scope: "home" } }; }), refusal = await h.sheet({ operation: "preview", bundle: wide, trial: { ref: DRAFT } });
  assert.deepEqual([refusal.status, (await refusal.json() as { code: string }).code], [409, "plugin.trial_only"]);
  assert.equal((await h.renew(wide)).status, "kept");
  await off();
  assert.equal((await h.sheet({ operation: "keep", plugin_id: ID, target: { install_id, installation_generation: h.record().installation_generation, manifest_digest: h.record().manifest_digest } })).status, 200);
  assert.deepEqual([runs(P), runs(Q)], [true, true], "at once, with nobody asking for it there");
  assert.deepEqual([await there(P), await there(Q)], ["running", "running"]);
  assert.deepEqual(await notes(P, h.project.reference, "notes.list"), [{ id: "1", text: "the project's" }]);
  assert.deepEqual(await notes(Q, later.reference, "notes.list"), []);
});

test("S-plugin-trial uninstalling it, or putting another package in its place, ends the trial and the agreement with it", slow, async t => {
  const h = await trialHome(t);
  await h.agree(h.version("1"));
  assert.deepEqual((await h.agree(h.version("2"), undefined, h.other.id)).trial, { state: "ends" });
  assert.deepEqual([h.record().trial, h.agreement().length], [undefined, 0]);
  const uninstall = async () => {
    const { install_id, installation_generation, manifest_digest } = h.record();
    const off = await h.f.request(h.home + "/api/plugin-trust/installed/uninstall", { method: "POST", body: { plugin_id: ID, keep_data: true, target: { install_id, installation_generation, manifest_digest } } });
    assert.equal(off.status, 200, await off.clone().text());
  };
  await uninstall();
  // Tried again it is a new trial, agreed to again.
  assert.deepEqual((await h.agree(h.version("3"))).trial, { state: "starts", renews: true });
  assert.equal(h.agreement().length, 1);
  await uninstall();
  assert.deepEqual([h.record().trial, h.agreement().length], [undefined, 0]);
});

test("S-plugin-trial a project that is copied here with its plugins comes without the one the person is only trying", t => {
  const db = openTestSqlite(":memory:"), other = "6a0c7a52-1f6b-4b0e-9a55-3f6d0f6a7c12";
  t.after(() => db.close());
  createProjectsSchema(db);
  const joins = { asked: [] as string[] }, plugins = { has: () => true, companions: () => [], assertMayJoin: (id: string, partition: string) => { joins.asked.push(partition);
    if (id === ID) throw pluginErrors.trial_only("A plugin on trial joins no project", { key: "workbench.plugin-trial.error.keep-first" }); } };
  const projects = new ProjectsModule({ db, projects_directory: "/unused", outputs_directory: "/unused", plugins }), record = projects.lifecycle.prepareRecord({ display_name: "A copy" });
  projects.lifecycle.register(record, "project.created", "owner");
  projects.lifecycle.syncStagedPlugins(record.project_id, [ID, other], "owner", []);
  assert.deepEqual(projects.query.listProjectPlugins(record.project_id), [other]);
  assert.ok(joins.asked.every(partition => partition === record.project_id));
});

test("S-plugin-trial a plugin on trial does not come into a project behind another one it goes with: neither of the two is there then", t => {
  const db = openTestSqlite(":memory:"), other = "6a0c7a52-1f6b-4b0e-9a55-3f6d0f6a7c12";
  t.after(() => db.close());
  createProjectsSchema(db);
  const plugins = { has: () => true, companions: (id: string) => id === other ? [ID] : [], assertMayJoin: (id: string, partition: string) => { assertTrialMayJoin(id === ID ? { source: { plugin_id: "maker", ref: DRAFT }, since: "" } : undefined, partition); } };
  const projects = new ProjectsModule({ db, projects_directory: "/unused", outputs_directory: "/unused", plugins }), record = projects.lifecycle.prepareRecord({ display_name: "Somewhere" });
  projects.lifecycle.register(record, "project.created", "owner");
  assert.throws(() => projects.commands.addProjectPlugin({ project_id: record.project_id, plugin_id: other, actor_id: "owner" }), refused("plugin.trial_only"));
  assert.deepEqual(projects.query.listProjectPlugins(record.project_id), []);
});
