import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActionProvider, StudioDrafts, StudioQa, studioQaVerdict, type StudioSpeaker, type StudioLayoutSample, type PluginStudioPorts, type SandboxDraftRef, type StudioQaProblem, type StudioQaState, type StudioRenewal, type StudioRound } from "@molis-ai/molis-work-plugin-studio";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { writeExpenses } from "./fixtures/studio-expenses.js";

// Batch 114-2: once the work is done and QA has seen it, the plugin the person tries takes the new version. The Studio says when; what the
// person agreed to, the swap and the way back are the installation service's (tests/security-invariants-plugin-trial.test.ts).
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

async function studio(t: TestContext, given: { trial?: boolean; rehearsal?: { ok: boolean; alike?: boolean; reason?: string; code?: string }; outcome?: StudioRenewal | null; keeps?: object; names?: object } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "studio-renewal-"))), partition = () => join(home, "projects", "personal"), done: string[] = [];
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let beforeAnswer: (() => Promise<void>) | undefined;
  const drafts = new StudioDrafts(home, partition), qa = new StudioQa(home), service = new ActionService(undefined, {
    beforeEffect: (_caller, ref) => ref.capability_id === "plugin_builder.qa.person" ? beforeAnswer?.() : undefined,
  });
  const draft = await drafts.create("Expenses"), { build_uuid } = draft;
  let finished!: () => void, said: string | null = null, current = false, settled!: () => void;
  const over = new Promise<void>(resolve => { settled = resolve; });
  let speaker: StudioSpeaker | undefined;
  const ports = {
    // The Host says when the work a message is for is done (`StudioCall.finished`).
    agent: () => ({ speaker: () => speaker, lastSaid: () => said, async send(round: StudioRound) { finished = round.finished ?? (() => {}); said = round.person ? round.task : null; return { session_id: "s", run_id: "r" }; }, whileStill: (_build: string, _session: string, work: () => Promise<unknown>) => work() }),
    catalog: () => ({ parts: () => [], left: () => undefined, installed: () => ({ manifest: given.keeps ? { databases: { partition: given.keeps } } : {}, trial: given.trial ?? true, content: "one", off: [] }), ...given.names }),
    sandbox: () => ({ async preview({ build, build_uuid, plugin_uuid }: SandboxDraftRef) {
      const report = JSON.parse(await readFile(join(build, "build-result.json"), "utf8"));
      return { build_uuid, plugin_uuid, ok: report.ok, version: report.version, has_client: report.outputs.includes("client.mjs"), actions: [], views: [], problems: [] };
    }, triedFor: () => "", async start() { return { ok: true, problems: [], actions: [], views: [] }; }, async rehearse() { done.push("rehearsed"); const { ok, alike = ok, reason = "", code = "read-failed" } = given.rehearsal ?? { ok: true }; if (!alike) queueMicrotask(settled); return { ok, alike, problems: alike ? [] : [{ code, text: reason }], spaces: alike ? [] : [{ place: 1, findings: [{ code }] }] }; } }),
    trials: () => ({ current: () => current, async renew(_version: unknown, call: { assertCurrent(): void }) { call.assertCurrent(); done.push("renewed"); if (given.outcome === undefined || given.outcome === null) current = true; queueMicrotask(settled); return given.outcome ?? null; } }),
  } as unknown as PluginStudioPorts;
  const provider = pluginStudioActionProvider(home, partition, ports);
  service.registerProvider(provider);
  const caller = (audience: "user" | "agent" | "mcp", locale: string): ActionCallContext => ({ actor_id: audience === "user" ? LOCAL_PERSON_ACTOR_ID : "agent:prologue", project_id: null, audience, principal: audience === "user" ? simulatedPrincipal("user") : audience === "mcp" ? simulatedPrincipal("mcp", "mcp:x") : { kind: "system" }, permissions: [...PLUGIN_STUDIO_PERMISSIONS], locale });
  const call = <T>(name: string, input: object, audience: "user" | "agent" | "mcp" = "user", locale = "en") => service.invoke(caller(audience, locale), { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: `plugin_builder.${name}` }, input) as Promise<T>;
  await writeExpenses(drafts.folders(build_uuid).draft, draft.plugin_uuid);
  await call("session.send", { build_uuid, text: "Add a row" });
  assert.equal((await call<{ ok: boolean }>("build", { build_uuid })).ok, true);
  const [one] = qa.save(build_uuid, [{ via: "saved", where: "Its page", keeps: "plugin", statement: "Adds a row", expected: "One row more" }]);
  return { build_uuid, done, call, qa,
    /** What the action does by itself, without what the platform checks once it is over. */
    bare: (name: string, input: object, signal: AbortSignal) => provider.handlers.find(({ capability_id }) => capability_id === `plugin_builder.${name}`)!.handle({ ...caller("user", "en"), signal } as never, input as never),
    reviewing: (test: Pick<PluginStudioPorts, "sandbox" | "browser">) => {
      Object.assign(ports, test);
      speaker = { build_uuid, session_id: "lead", words: null, theirs: false, member: { role_id: "qa", session_id: "isolated" } };
    },
    requirement_id: one!.requirement_id, manifest: join(drafts.folders(build_uuid).draft, "manifest.json"),
    onAnswer: (work: () => Promise<void>) => { beforeAnswer = work; },
    breakBuild: async () => {
      await writeFile(join(drafts.folders(build_uuid).draft, "src/client.ts"), "export default (");
      assert.equal((await call<{ ok: boolean }>("build", { build_uuid })).ok, false);
    },
    repair: async () => { await writeExpenses(drafts.folders(build_uuid).draft, draft.plugin_uuid, "Repaired"); return drafts.build(build_uuid); },
    record: (result: "passed" | "failed" | "unverifiable") => { qa.record(build_uuid, drafts.version(build_uuid)!, "s", [{ requirement_id: one!.requirement_id, result, evidence: "looked" }]); },
    change: async () => { await appendFile(join(drafts.folders(build_uuid).draft, "src/index.ts"), "\nglobalThis.console.debug(\"another version\");\n"); assert.equal((await call<{ ok: boolean }>("build", { build_uuid })).ok, true); return drafts.version(build_uuid)!; },
    drop: async (capability_id: string) => {
      const file = join(drafts.folders(build_uuid).draft, "manifest.json"), manifest = JSON.parse(await readFile(file, "utf8"));
      await writeFile(file, JSON.stringify({ ...manifest, actions: manifest.actions.filter((one: { capability_id: string }) => one.capability_id !== capability_id) }));
      assert.equal((await call<{ ok: boolean }>("build", { build_uuid })).ok, true);
    },
    version: () => drafts.version(build_uuid)!, finish: () => { finished(); }, over: () => over,
    /** What an outside tool asked for is done: that is read from the files, a moment after the end of the work is told. */
    theirsDone: async () => { for (const end = Date.now() + 10_000; drafts.elsewhere(build_uuid);) { assert.ok(Date.now() < end, "what the outside tool asked for is done"); await new Promise(resolve => setImmediate(resolve)); } },
    /** Writes a line that leaves the build as it was. */
    remark: async () => { const before = drafts.version(build_uuid); await appendFile(join(drafts.folders(build_uuid).draft, "src/index.ts"), "\n// Said for whoever reads it.\n"); assert.equal((await call<{ ok: boolean }>("build", { build_uuid })).ok, true); assert.equal(drafts.version(build_uuid), before); },
    installed: async () => (await call<{ installed: { current: boolean; renewal: StudioRenewal | null; found: string | null } }>("drafts.get", { build_uuid })).installed };
}
/** Lets what was started after the answer come to where it would have acted. */
const later = async () => { for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve)); };

test("a better version goes in only once QA has seen it: what is unchecked or failed stays out", async t => {
  const h = await studio(t);
  h.finish();
  h.record("failed");
  h.finish();
  await later();
  assert.deepEqual(h.done, []);
  assert.partialDeepStrictEqual(await h.installed(), { current: false, renewal: null }, "the page can offer it all the same");
  h.record("passed");
  h.finish();
  await h.over();
  await later();
  assert.deepEqual(h.done, ["rehearsed", "renewed"], "tried on a copy first");
  assert.partialDeepStrictEqual(await h.installed(), { current: true, renewal: null });
});

test("what only the person can check does not hold it back", async t => {
  const h = await studio(t);
  h.record("unverifiable");
  h.finish();
  await h.over();
  assert.deepEqual(h.done, ["rehearsed", "renewed"]);
});

test("a version that loses the person's data on the copy never reaches what they use, and the page says why", async t => {
  const h = await studio(t, { rehearsal: { ok: false, reason: "expenses.list no longer reads" } });
  h.record("passed");
  h.finish();
  await h.over();
  await later();
  assert.deepEqual(h.done, ["rehearsed"]);
  assert.partialDeepStrictEqual(await h.installed(), { current: false, renewal: { state: "kept", reason: "expenses.list no longer reads" } });
});

test("why a version could not take over is told for as long as it is the one that is offered, whatever became of a later try", async t => {
  const reason = "Three old rows were left behind.", h = await studio(t, { rehearsal: { ok: false, reason } });
  h.record("passed");
  h.finish();
  await h.over();
  await later();
  await h.breakBuild();
  assert.partialDeepStrictEqual(await h.installed(), { current: false, renewal: { state: "kept", reason } });
  assert.ok((await h.repair()).ok);
  assert.partialDeepStrictEqual(await h.installed(), { current: false, renewal: null }, "another version has not been tried yet");
});

test("the person reads what QA ran by the names of its actions in their language, another plugin's too; the record itself keeps none", async t => {
  const asked: string[][] = [], todo = "e09bb1cc-e709-492a-a1f8-b27ed89514c8";
  const h = await studio(t, { names: {
    made: (_manifest: unknown, _read: unknown, { locale }: { locale: string }) => ({ titles: { "expenses.add": locale === "zh" ? "记一笔" : "Add one" } }),
    actions: async () => [{ provider_id: "someone-else", capability_id: "todo.create", title: "Not this one" }, { provider_id: todo, capability_id: "todo.create", title: "Add a to-do" }],
    elsewhere: (ids: string[]) => { asked.push(ids); return [{ provider_id: todo, capability_id: "todo.list", title: "List to-dos" }]; },
  } }), { build_uuid, requirement_id } = h;
  const step = (capability_id: string, plugin_uuid?: string) => ({ kind: "invoke" as const, ok: true, completed: true, capability_id, ...(plugin_uuid ? { plugin_uuid } : {}) });
  const names = async (audience: "user" | "agent", locale = "en") => (await h.call<StudioQaState>("requirements.get", { build_uuid }, audience, locale)).requirements[0]!.verification?.steps.map(({ action }) => action);
  h.qa.begin(build_uuid, h.version(), "qa", requirement_id, "i").keep({ instance: "i", steps: [step("expenses.add")] }, { result: "passed", evidence: "" });
  assert.deepEqual([await names("user", "zh"), await names("user"), asked], [["记一笔"], ["Add one"], []], "the others are looked up only where one of theirs was called");
  h.qa.begin(build_uuid, h.version(), "qa", requirement_id, "i").keep({ instance: "i", steps: [step("expenses.add"), step("todo.create", todo), step("todo.list", todo), step("expenses.gone"), { kind: "reopen", ok: true }] }, { result: "passed", evidence: "" });
  assert.deepEqual(await names("user"), ["Add one", "Add a to-do", "List to-dos", undefined, undefined]);
  assert.ok((await names("agent"))!.every(name => name === undefined));
});

test("where the others' names cannot be looked up, the person reads the record all the same, and a call that was taken back is still taken back", async t => {
  const todo = "e09bb1cc-e709-492a-a1f8-b27ed89514c8", taken = new AbortController();
  let meanwhile = () => {};
  const h = await studio(t, { names: { made: () => ({ titles: { "expenses.add": "Add one" } }), actions: async () => { meanwhile(); throw new Error("The directory is closing"); }, elsewhere: () => [] } }), input = { build_uuid: h.build_uuid };
  const step = (capability_id: string, plugin_uuid?: string) => ({ kind: "invoke" as const, ok: true, completed: true, capability_id, ...(plugin_uuid ? { plugin_uuid } : {}) });
  h.qa.begin(h.build_uuid, h.version(), "qa", h.requirement_id, "i").keep({ instance: "i", steps: [step("expenses.add"), step("todo.create", todo)] }, { result: "passed", evidence: "" });
  const [one] = (await h.call<StudioQaState>("requirements.get", input)).requirements;
  assert.deepEqual([one!.result, one!.verification!.steps.map(({ action }) => action)], ["passed", ["Add one", undefined]]);
  meanwhile = () => taken.abort();
  await assert.rejects(async () => h.bare("requirements.get", input, taken.signal), { name: "AbortError" });
});

test("a version that shows anything otherwise on the copy waits for the person's own press", async t => {
  const h = await studio(t, { rehearsal: { ok: true, alike: false, reason: "The new version shows some things differently." } });
  h.record("passed");
  h.finish();
  await h.over();
  await later();
  assert.deepEqual(h.done, ["rehearsed"], "it could go in, and does not go in by itself");
  assert.partialDeepStrictEqual(await h.installed(), { current: false, renewal: { state: "kept", reason: "The new version shows some things differently." } });
});

test("a version that did not start on the copy, for whatever reason, does not take a trial's place by itself", async t => {
  const h = await studio(t, { rehearsal: { ok: true, alike: false, reason: "It did not start on a copy.", code: "start-untold" } });
  h.record("passed");
  h.finish();
  await h.over();
  await later();
  assert.deepEqual(h.done, ["rehearsed"]);
  assert.partialDeepStrictEqual(await h.installed(), { current: false, found: null, renewal: { state: "kept", reason: "It did not start on a copy." } });
});

test("whoever makes a version hears that it cannot take the other one's place as they test it, once for each version", async t => {
  const given = { trial: true, rehearsal: { ok: false, reason: "expenses.list no longer reads" } }, h = await studio(t, given), tested = () => h.call<{ replaces?: { ok: boolean; problems: { text: string }[] } }>("sandbox.test", { build_uuid: h.build_uuid });
  assert.partialDeepStrictEqual((await tested()).replaces, { ok: false, problems: [{ text: "expenses.list no longer reads" }] });
  await tested();
  assert.deepEqual(h.done, ["rehearsed"]);
  await h.change();
  await tested();
  assert.deepEqual(h.done, ["rehearsed", "rehearsed"]);
  // Kept since, it runs in spaces where what was found held up nothing.
  given.trial = false;
  await tested();
  assert.deepEqual(h.done, ["rehearsed", "rehearsed", "rehearsed"]);
});

test("what was found as the latest build was tried in the place of one that is kept for good is there to read before the person puts it in", async t => {
  const given = { trial: false, rehearsal: { ok: true, alike: false, reason: "The imported table goes in once more." } }, h = await studio(t, given), found = async () => (await h.installed()).found;
  assert.equal(await found(), null, "nobody tried it");
  await h.call("sandbox.test", { build_uuid: h.build_uuid });
  assert.deepEqual([await found(), await found(), h.done], ["The imported table goes in once more.", "The imported table goes in once more.", ["rehearsed"]], "reading it tries nothing");
  // What the person tries is tried again as the work ends, and told then.
  given.trial = true;
  await h.call("sandbox.test", { build_uuid: h.build_uuid });
  assert.equal(await found(), null);
  given.trial = false;
  await h.change();
  assert.equal(await found(), null, "another build is another one");
  given.rehearsal = { ok: true, alike: true, reason: "" };
  await h.call("sandbox.test", { build_uuid: h.build_uuid });
  assert.equal(await found(), null);
});

test("nothing is said to be wrong with a build where that only could not be told, nor beside what is said of its renewal", async t => {
  const given: NonNullable<Parameters<typeof studio>[1]> = { trial: false }, h = await studio(t, given);
  const tested = async (code: string) => { given.rehearsal = { ok: code !== "rows-left", alike: false, reason: code, code }; await h.change(); await h.call("sandbox.test", { build_uuid: h.build_uuid }); return (await h.installed()).found; };
  for (const code of ["read-not-compared", "import-untold", "files-left-out"]) assert.equal(await tested(code), null, code);
  for (const code of ["rows-left", "figures-changed", "start-untold"]) assert.equal(await tested(code), code);
  // It asked for more as the work ended, and they kept the one they have before they answered that.
  const asks: typeof given = { outcome: { state: "asks_more" } }, more = await studio(t, asks);
  more.record("passed");
  more.finish();
  await more.over();
  await later();
  Object.assign(asks, { trial: false, rehearsal: { ok: true, alike: false, reason: "Figures differ." } });
  await more.call("sandbox.test", { build_uuid: more.build_uuid });
  assert.deepEqual([more.done, (await more.installed()).renewal, (await more.installed()).found], [["rehearsed", "renewed", "rehearsed"], { state: "asks_more" }, null]);
});

test("one that asks for more waits for the person's sheet; another build leaves that behind", async t => {
  const h = await studio(t, { outcome: { state: "asks_more" } });
  h.record("passed");
  h.finish();
  await h.over();
  await later();
  assert.partialDeepStrictEqual(await h.installed(), { current: false, renewal: { state: "asks_more" } });
});

test("what the person keeps for good is replaced by nobody but them", async t => {
  const h = await studio(t, { trial: false });
  h.record("passed");
  h.finish();
  await later();
  assert.deepEqual(h.done, []);
});

test("what an outside tool asked for is made and checked, and waits for the person to put it in, whatever they say afterwards", { timeout: 60_000 }, async t => {
  const h = await studio(t), waits = async (why: string) => {
    h.record("passed");
    h.finish();
    await h.theirsDone();
    await later();
    assert.deepEqual(h.done, [], why);
    assert.partialDeepStrictEqual(await h.installed(), { current: false, renewal: null }, "the page offers it");
  };
  await h.call("session.send", { build_uuid: h.build_uuid, text: "Change the total" }, "mcp");
  await h.change();
  await waits("nobody asked for it here");
  await h.call("session.send", { build_uuid: h.build_uuid, text: "How is it going?" });
  await waits("a question of theirs does not make it theirs");
  // Done is done where a comment more was built into the same version, too: the next work is the person's own.
  await h.call("session.send", { build_uuid: h.build_uuid, text: "Say what it is for" }, "mcp");
  await h.change();
  await h.remark();
  await waits("it is the outside tool's all the same");
  // What is made for their own words is.
  await h.call("session.send", { build_uuid: h.build_uuid, text: "Change it again" });
  await h.change();
  h.record("passed");
  h.finish();
  await h.over();
  assert.deepEqual(h.done, ["rehearsed", "renewed"]);
});

test("114-2 B14 a change that takes away what was confirmed is not done: it is all to be checked again, what they use stays, and the build before says what it had and is there to go back to", async t => {
  const h = await studio(t), before = h.version();
  h.record("passed");
  await h.drop("expenses.list");
  h.finish();
  await later();
  assert.deepEqual(h.done, []);
  assert.deepEqual((await h.call<StudioQaState>("requirements.get", { build_uuid: h.build_uuid })).requirements.map(({ result }) => result), [null]);
  const { builds } = await h.call<{ builds: { version: string; actions: string[] }[] }>("builds.list", { build_uuid: h.build_uuid });
  assert.deepEqual([builds.length, builds[1]!.version, builds[1]!.actions.filter(id => !builds[0]!.actions.includes(id))], [2, before, ["expenses.list"]]);
  assert.equal((await h.call<{ version: string }>("builds.restore", { build_uuid: h.build_uuid, version: before })).version, before);
  assert.deepEqual((await h.call<StudioQaState>("requirements.get", { build_uuid: h.build_uuid })).requirements.map(({ result }) => result), ["passed"]);
});

test("going back to an earlier version puts that one in, tried on a copy like any other", async t => {
  const h = await studio(t), before = h.version();
  h.record("passed");
  assert.notEqual(await h.change(), before);
  assert.equal((await h.call<{ ok: boolean; version: string }>("builds.restore", { build_uuid: h.build_uuid, version: before })).version, before);
  await h.over();
  await later();
  assert.deepEqual(h.done, ["rehearsed", "renewed"]);
  assert.partialDeepStrictEqual(await h.installed(), { current: true, renewal: null });
});

test("trial feedback follows the installed page, including a rebuild while the answer is being saved", async t => {
  const h = await studio(t), { build_uuid, requirement_id } = h, version = h.version();
  const answer = (content = "one") => h.call<StudioQaState>("qa.person", { build_uuid, version, content, requirement_id, result: "right" });
  h.record("unverifiable");
  await assert.rejects(answer(), { code: "plugin_builder.package_changed" }, "a different package is still installed");
  h.finish();
  await h.over();
  assert.partialDeepStrictEqual(await h.installed(), { current: true, version });
  await assert.rejects(answer("another"), { code: "plugin_builder.package_changed" });
  const confirmed = await answer();
  assert.partialDeepStrictEqual(confirmed.requirements[0], { result: "unverifiable", person: { version, result: "right" } });

  const saving = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  h.onAnswer(() => { saving.resolve(); return resume.promise; });
  const late = h.call("qa.person", { build_uuid, version, content: "one", requirement_id, result: "wrong" });
  await saving.promise;
  const next = await h.change();
  h.record("unverifiable");
  resume.resolve();
  await assert.rejects(late, { code: "plugin_builder.package_changed" });
  const now = await h.call<StudioQaState>("requirements.get", { build_uuid });
  assert.equal(now.version, next);
  assert.deepEqual(now.requirements[0]?.person, { result: "right", version }, "the old answer stayed on its own version");
});

test("a failed edit leaves the last working package, preview and findings together, never clearing the new work", async t => {
  const h = await studio(t), input = { build_uuid: h.build_uuid }, version = h.version();
  const pack = () => h.call<{ bundle: unknown; qa: StudioQaState }>("package", input);
  h.record("passed");
  const prior = await pack();
  await h.breakBuild();
  const kept = await pack();
  assert.deepEqual(kept.bundle, prior.bundle);
  assert.equal(kept.qa.version, version);
  assert.equal(kept.qa.previous, true);
  assert.equal(studioQaVerdict(kept.qa), "continue");
  assert.equal(kept.qa.requirements[0]?.result, "passed");
  assert.deepEqual(await h.call("requirements.get", input), kept.qa);
  assert.partialDeepStrictEqual(await h.call("sandbox.preview", input), { ok: true, has_client: true, version });
  assert.partialDeepStrictEqual(await h.call("sandbox.preview", input, "agent"), { ok: false });
  assert.equal((await h.call<StudioQaState>("requirements.get", input, "agent")).version, null);
  h.finish();
  await later();
  assert.deepEqual(h.done, [], "the old pass cannot start an automatic renewal");
  const fixed = await h.repair();
  assert.ok(fixed.ok);
  assert.notEqual(fixed.version, version);
  const ready = await pack();
  assert.equal(ready.qa.previous, undefined);
  assert.equal(ready.qa.requirements[0]?.result, null);
  assert.partialDeepStrictEqual(await h.call("sandbox.preview", input), { ok: true, version: fixed.version });
});

test("a version that would leave the person's rows behind is built and answered with what is wrong, and is not done until that is put right", async t => {
  const table = (name: string) => `CREATE TABLE IF NOT EXISTS ${name} (id TEXT PRIMARY KEY);`, step = { from: "costs", key: "id", to: "expenses_old", to_key: "id" };
  const h = await studio(t, { keeps: { version: 1, schema: table("costs") + table("expenses_old"), moved: [step] } }), input = { build_uuid: h.build_uuid };
  const build = (locale: string, audience: "user" | "agent" = "user") => h.call<{ ok: boolean; warnings: { code: string; text: string; file?: string }[] }>("build", input, audience, locale);
  const state = (audience: "user" | "agent" = "agent") => h.call<StudioQaState>("requirements.get", input, audience), codes = async () => (await state()).moved?.map(({ code }) => code);
  h.record("passed");
  assert.deepEqual([await codes(), studioQaVerdict(await state())], [["plugin.declaration.moved_step_missing", "plugin.declaration.moved_table_dropped"], "continue"]);
  assert.match((await state()).moved![0]!.text, /from costs to expenses_old/u);
  h.finish();
  await later();
  assert.deepEqual(h.done, [], "nothing goes in by itself");
  const said = async (locale: string) => { const built = await build(locale); assert.equal(built.ok, true, "the person can still try and install it"); return built.warnings.filter(({ code }) => code.startsWith("plugin.declaration.")).map(({ code, file, text }) => [code.split(".").at(-1), file, text.includes("costs")]); };
  for (const locale of ["zh", "ja"]) assert.deepEqual(await said(locale), [["moved_step_missing", "manifest.json", true], ["moved_table_dropped", "manifest.json", true]]);

  const manifest = JSON.parse(await readFile(h.manifest, "utf8")), { partition } = manifest.databases;
  await writeFile(h.manifest, JSON.stringify({ ...manifest, databases: { partition: { ...partition, schema: `${partition.schema};${table("costs")}${table("expenses_old")}`, moved: [step] } } }));
  assert.deepEqual(await said("en"), []);
  h.record("passed");
  assert.deepEqual([await codes(), studioQaVerdict(await state())], [undefined, "met"]);
  h.finish();
  await h.over();
  assert.deepEqual(h.done, ["rehearsed", "renewed"]);
});

test("114-2 QA cannot replace a page action with startup or a server call, or certify another sandbox", async t => {
  const h = await studio(t), { build_uuid, qa } = h, version = h.version();
  let instance = "first", loseOnRestart = false, clicked = false, writes = false, rows: number[] = [], layout: StudioLayoutSample[] = [];
  const gate = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const unused = async (): Promise<never> => { throw new Error("Unexpected sandbox action"); };
  h.reviewing({
    sandbox: () => ({
      observePage: async (_own, id, check) => ({ visible: await check(), completed: id === "expenses.add" && !loseOnRestart }),
      instance: () => instance, running: () => version, start: unused, reset: unused, kept: () => [], clear: unused, rehearse: unused, readRehearsal: () => null, triedFor: () => "", spaces: unused, trySpace: unused, leaveSpace: unused,
      preview: async own => ({ build_uuid, plugin_uuid: own.plugin_uuid, has_client: true, ok: true, actions: [], views: [], problems: [], preview_url: "/preview", version, instance_id: instance }),
      invoke: async (own, call) => {
        assert.equal(own.conversation, "isolated");
        if (call.capability_id === "expenses.add") { rows.push(2956); return { ok: true, output: { added: true }, invalidated: [] }; }
        if (call.capability_id === "wait") { gate.resolve(); await resume.promise; }
        return { ok: true, output: { rows, private: "not part of the report" }, invalidated: [] };
      },
      reopen: async () => { if (loseOnRestart) rows = []; return null; },
    }),
    browser: () => ({
      act: unused, look: unused, download: unused, clear: unused, viewOf: () => null, measure: async () => layout,
      check: async (_own, _address, step, change) => { assert.equal(step.node, "node_add"); assert.deepEqual(change, { words: "Recorded" }); if (writes) rows.push(2956); return clicked ? "met" : "unmet"; },
    }),
  });
  const needs = qa.save(build_uuid, [
    { via: "page", where: "Its page", keeps: "plugin", statement: "Press Add", expected: "A confirmation appears" },
    { via: "saved", where: "Its page", keeps: "plugin", capability_id: "expenses.add", statement: "Save one expense", expected: "Reopen and find one amount" },
    { via: "layout", where: "Its page", keeps: "plugin", statement: "Read the total", expected: "All widths allow reading the amount" },
    { via: "action", where: "Its page", keeps: "plugin", statement: "Read the list", expected: "An empty list" },
    { via: "person", where: "Its page", keeps: "plugin", statement: "I like how it feels", expected: "I confirm it" },
    { via: "page_saved", where: "Its page", keeps: "plugin", capability_id: "expenses.add", statement: "Save from the page", expected: "The amount survives reopening" },
  ]);
  const record = (index: number, run?: object[], extra: object = {}) => h.call<StudioQaState & { problems?: StudioQaProblem[] }>("qa.record", { build_uuid, version, findings: [
    { requirement_id: needs[index]!.requirement_id, result: "passed", evidence: "Checked the result", ...(run ? { run } : {}), ...extra },
  ] }, "agent");
  /** The whole call is refused, in words that say which of the two it was. */
  const refused = (said: "not-latest" | "changed") => ({ code: "plugin_builder.qa_unfounded", text_key: `workbench.plugin-studio.error.qa-${said}` });
  /** It is answered why, and what stood before stands. */
  const unrecorded = async (index: number, run?: object[], extra?: object) => {
    const before = qa.state(build_uuid, version).requirements[index], { problems } = await record(index, run, extra);
    assert.deepEqual([problems?.length, problems?.[0]?.requirement_id, problems?.[0]?.recorded], [1, needs[index]!.requirement_id, false]);
    assert.deepEqual(qa.state(build_uuid, version).requirements[index], before);
  };
  const read = { kind: "invoke", capability_id: "expenses.list", checks: [{ path: ["rows", "length"], equals: 1 }, { path: ["rows"], equals: [2956] }] };
  await unrecorded(0);
  await unrecorded(0, [read]);
  await unrecorded(4, [read]);
  await unrecorded(1, [read, { kind: "reopen" }, read]);
  const press = [{ kind: "click", node: "node_add", shows: "Recorded" }];
  assert.equal((await record(0, press)).requirements[0]!.result, "failed");
  clicked = true;
  assert.equal((await record(0, press)).requirements[0]!.result, "passed");
  const save = [{ kind: "invoke", capability_id: "expenses.add" }, { kind: "reopen" }, read];
  const ok = (await record(1, save)).requirements[1]!;
  assert.equal(ok.result, "passed");
  assert.deepEqual(ok.verification?.steps.map(step => step.kind), ["invoke", "reopen", "invoke"]);
  assert.ok(!JSON.stringify(ok).includes("not part of the report"));
  await unrecorded(1, save);
  rows = [];
  const duplicated = (await record(1, [save[0]!, ...save])).requirements[1]!;
  assert.equal(duplicated.result, "failed", "duplicating a row cannot pass");
  assert.deepEqual(duplicated.verification?.steps.at(-1)?.counts, [{ expected: 1, actual: 2 }]);
  assert.deepEqual(duplicated.verification?.steps.at(-1)?.mismatches, [1, 2]);
  loseOnRestart = true;
  assert.equal((await record(1, save)).requirements[1]!.result, "failed", "a successful write that disappears cannot pass");
  // A tester cannot supply a missing write.
  await unrecorded(5, [...press, ...save]);
  const confirm = [...press, { kind: "reopen" }, read];
  const disconnected = (await record(5, confirm)).requirements[5]!;
  assert.equal(disconnected.result, "failed", "the label changed without a page write");
  assert.deepEqual(disconnected.verification?.steps.map(step => [step.visible, step.completed]), [[true, false]]);
  loseOnRestart = false;
  writes = true;
  rows = [];
  assert.equal((await record(5, confirm)).requirements[5]!.result, "passed");
  rows = [];
  const visual = [{ kind: "layout", shows: "Total" }];
  assert.equal((await record(2, visual)).requirements[2]!.result, "failed");
  layout = [320, 390, 600, 1024, 1440].flatMap(width => (["dark", "light"] as const).map(theme => ({ width, theme, controls: 1, issues: [] })));
  assert.equal((await record(2, visual)).requirements[2]!.result, "passed");
  const missing = layout.shift()!;
  assert.equal((await record(2, visual)).requirements[2]!.result, "failed", "a partial sweep cannot prove the layout");
  layout.unshift({ ...missing, issues: ["blocked"] });
  const bad = (await record(2, visual)).requirements[2]!;
  assert.equal(bad.result, "failed");
  assert.deepEqual(bad.verification?.steps[0]?.layout, layout);
  await unrecorded(2, undefined, { result: "unverifiable" });
  assert.equal(qa.state(build_uuid, version).requirements[2]?.result, "failed");
  const earlier = await record(3, [{ ...read, checks: [{ path: ["rows"], equals: [] }] }]);
  assert.equal(earlier.requirements[3]?.result, "passed");
  const late = record(3, [{ ...read, capability_id: "wait" }]);
  await gate.promise;
  assert.equal(qa.state(build_uuid, version).requirements[3]!.result, null, "a rerun invalidates the previous pass immediately");
  instance = "replacement";
  resume.resolve();
  await assert.rejects(late, refused("changed"));
  await assert.rejects(h.call("qa.record", { build_uuid, version: "0123456789abcdef", findings: [{ requirement_id: needs[0]!.requirement_id, result: "failed", evidence: "Seen" }] }, "agent"), refused("not-latest"));
  assert.equal(qa.state(build_uuid, version).requirements[3]!.result, null);
  const changed = qa.save(build_uuid, [{ ...needs[3]!, via: "page" }]);
  assert.notEqual(changed[0]?.requirement_id, needs[3]?.requirement_id);
});
