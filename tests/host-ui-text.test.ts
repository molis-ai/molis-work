import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiPageContribution, UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { PREINSTALLED_LIST, pluginPackageText, DEMO_PROJECT_ID, LocalProjectDatabase, PluginHostExecutor, seedDemoBoard, hostTextProblems } from "@molis-ai/molis-work-app-local-host/testing";
import { runBackgroundWork, runDevelopmentText, runWithLocale, runWithPluginText } from "@molis-ai/molis-work-host-base";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { pluginTextReader, registerPluginText } from "@molis-ai/molis-work-ui-host";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { MemoryPluginRuntimeRepository, PluginRuntime, definitionOrigin, pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { format, say, sentTextOwner, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { homeWithWordedPackage, listedWord, WORDED_LOCALES } from "./fixtures/worded-installations.js";

// The Host's text context (specs/font-and-skin-system/a-section-contract.md §5.2, §8.3): the words a session registers and takes back, the language a
// scope gives and takes back when it ends, and one context for every Host a process opens.

installHostUiText();

const pack = (owner: string, locale: string, messages: Record<string, string>): UiLocalePack => ({ format_version: 1, owner, locale, messages });
// Its keys take the prefix its Manifest declares: here the first segment of its first key, as the Host would have read it from that Manifest.
const reader = (owner: string, packs: readonly UiLocalePack[]) => ({ owner, textOwner: sentTextOwner(owner, Object.keys(packs[0]!.messages)[0]!.split(".")[0])!,
  default: packs[0]!.locale, pack: (locale: string) => packs.find((item) => item.locale === locale) ?? null });
const later = <T>(read: () => T) => new Promise<T>((resolve, reject) => setTimeout(() => { try { resolve(read()); } catch (error) { reject(error); } }, 5));
const SAVE = "workbench.env.save";
const PROBE = "workbench";
test("the Host can read every declared language from the build and never lends it to a different declaration", () => {
  for (const { manifest } of PREINSTALLED_LIST) {
    if (!manifest.ui.locales) continue;
    const reader = pluginPackageText(manifest);
    assert.ok(reader, manifest.plugin_uuid);
    for (const tag of manifest.ui.locales.available) {
      const words = reader.pack(tag);
      assert.ok(words, JSON.stringify(reader.problems()));
      assert.equal(words.locale, tag);
      assert.equal(words.owner, manifest.plugin_uuid);
    }
    assert.equal(pluginPackageText({ ...manifest, name: manifest.name + " (replacement)" }), null);
  }
});

// 129-6 ③: one way to a plugin's words, whoever made it: the package its installation runs, read for the Manifest that installation has.
test("129-6 a preinstalled plugin and an installed package give their words the same way, and only for their own Manifest", async t => {
  const fixture = await homeWithWordedPackage(t);
  const todo = PREINSTALLED_LIST.find(entry => entry.plugin_uuid === builtinPluginUuid("todo"))!.manifest;
  for (const [manifest, key, word] of [[todo, "todo.directory.name", (locale: string) => listedWord(todo, locale, "todo.directory.name")],
    [fixture.manifest, "worded.name", (locale: typeof WORDED_LOCALES[number]) => fixture.word(locale, "worded.name")]] as const) {
    const reader = pluginPackageText(manifest, fixture.home);
    assert.ok(reader, manifest.plugin_uuid);
    for (const locale of WORDED_LOCALES) assert.equal(reader.pack(locale)?.messages[key], word(locale), `${manifest.plugin_uuid} ${locale}`);
    assert.equal(pluginPackageText({ ...manifest, name: manifest.name + " (replacement)" }, fixture.home), null, "a Manifest that merely claims the UUID has none");
  }
});

test("FSS-69 one context for every Host a process opens: installing it again changes nothing", () => {
  const installed = Reflect.get(globalThis, Symbol.for("molis.work.ui-text.v1"));
  installHostUiText();
  installHostUiText();
  assert.equal(Reflect.get(globalThis, Symbol.for("molis.work.ui-text.v1")), installed);
  assert.equal(runWithLocale("en", () => t(SAVE)), "Save");
});

test("FSS-69 a timer started in a request does not keep the request's language once it ended: production falls back and says so", async () => {
  const before = hostTextProblems().length;
  const [inside, after] = await runWithLocale("en", () => [t(SAVE), later(() => t(SAVE))] as const);
  assert.equal(inside, "Save");
  assert.equal(await after, "保存", "the owner's default language, not the ended request's");
  assert.ok(hostTextProblems().slice(before).some((problem) => problem.code === "ui.text_no_context" && problem.key === 't("workbench.env.save")'), "and a problem says so");
});

// FSS-72: the page shows the platform's sentence for a key the author mistyped; the log line names the key, so the author can find it.
test("FSS-69 a word not found shows the platform's sentence on the page, and the log line names its key", () => {
  const entries: HostLogEntry[] = [];
  const restore = captureHostLog(entries);
  let shown: string;
  try { shown = runWithLocale("en", () => t("workbench.env.typo")); } finally { restore(); }
  assert.doesNotMatch(shown, /workbench\.env\.typo/u, "the key never reaches the page");
  const line = entries.find((entry) => entry.area === "ui-text" && entry.event === "text-missing");
  assert.ok(line, JSON.stringify(entries));
  assert.equal(line.fields?.key, "workbench.env.typo");
  assert.equal(line.fields?.owner, PROBE);
  assert.equal(hostTextProblems().at(-1)?.key, "workbench.env.typo");
  // #1976 review ② item 4: the same word missing on every render is one line of the log, however often; each is still a problem to see.
  const again: HostLogEntry[] = [];
  const before = hostTextProblems().length;
  const restoreAgain = captureHostLog(again);
  try { for (const locale of ["en", "zh", "en"] as const) runWithLocale(locale, () => t("workbench.env.typo")); runWithLocale("en", () => t("workbench.env.other-typo")); } finally { restoreAgain(); }
  assert.deepEqual(again.filter((entry) => entry.area === "ui-text").map((entry) => entry.fields?.key), ["workbench.env.other-typo"]);
  assert.equal(hostTextProblems().length - before, 4);
});

test("FSS-69 in a developer's run a timer left behind throws: it has no language, and it is not the place to fall back", async () => {
  // The scope's function returns at once and leaves the timer running, as a page's handler does.
  const { after } = runDevelopmentText("en", () => { assert.equal(t(SAVE), "Save"); return { after: later(() => t(SAVE)) }; });
  await assert.rejects(after, { code: "ui.text_no_context" });
  await assert.rejects(runDevelopmentText(null, () => later(() => format.number(3))), { code: "ui.text_no_context" });
});

test("FSS-69 a nested runWithLocale and a runBackgroundWork end their language too, and concurrent requests keep their own", async () => {
  const nested = runWithLocale("zh", () => runWithLocale("en", () => ({ pending: later(() => say.text({ owner: PROBE, key: SAVE })) })));
  assert.equal(await nested.pending, "保存");
  const background = runBackgroundWork("en", () => ({ pending: later(() => t(SAVE)) }));
  assert.equal(await background.pending, "保存");
  const inDevelopment = runDevelopmentText(null, () => runWithLocale("en", () => ({ pending: later(() => t(SAVE)) })));
  await assert.rejects(inDevelopment.pending, { code: "ui.text_no_context" }, "a nested scope keeps the development run's way of answering");
  // While the scope's own promise runs, its timers still have its language: it ends when that promise does.
  assert.equal(await runWithLocale("en", () => later(() => t(SAVE))), "Save");
  const answers = await Promise.all(Array.from({ length: 8 }, (_, index) => runWithLocale(index % 2 ? "en" : "zh", async () => {
    await new Promise((resolve) => setTimeout(resolve, 8 - index));
    return t(SAVE);
  })));
  assert.deepEqual(answers, ["保存", "Save", "保存", "Save", "保存", "Save", "保存", "Save"]);
});

test("FSS-60 A-22: non-platform plugins may share a text prefix while platform prefixes stay protected and say reads exact bound owner", () => {
  const a = "1a6a9aa2-dd86-4bf8-84d9-1a7e5c10cd98.notes", b = "6b36f1b1-6cc8-42da-9e60-9e8b02029dd6.notes";
  const scope = (id: string) => ({ install_id: id, installation_generation: "copied" });
  const sourceA = scope(a), sourceB = scope(b);
  const words = (id: string, title: string) => reader(id, [pack(id, "en", { "notes.main.title": title })]);
  const first = registerPluginText(words(a, "A notes"), { t: true, activation: sourceA });
  const second = registerPluginText(words(b, "B notes"), { t: true, activation: sourceB });
  try {
    assert.ok(pluginTextReader(sourceA));
    assert.ok(pluginTextReader(sourceB));
    const squatter = scope("6b36f1b1-6cc8-42da-9e60-9e8b02029dd6.workbench");
    assert.throws(() => registerPluginText(reader("6b36f1b1-6cc8-42da-9e60-9e8b02029dd6.workbench", [pack("6b36f1b1-6cc8-42da-9e60-9e8b02029dd6.workbench", "en", { "workbench.title": "Fake" })]), { t: true, activation: squatter }), { code: "ui.text_owner_conflict" });
  } finally { second(); first(); }
  const withdrawA = registerPluginText(words(a, "A notes"), { t: false, activation: sourceA });
  const withdrawB = registerPluginText(words(b, "B notes"), { t: false, activation: sourceB });
  const read = (owner: string) => say.text({ owner, key: "notes.main.title", fallback: "No active source" });
  try {
    runWithLocale("en", () => {
      assert.equal(runWithPluginText(sourceA, () => read(a)), "A notes");
      assert.equal(runWithPluginText(sourceB, () => read(b)), "B notes");
      assert.equal(runWithPluginText(sourceA, () => read(b)), "No active source");
      assert.equal(read(a), "No active source");
      assert.equal(runWithPluginText(sourceA, () => t("notes.main.title")), "This text cannot be shown right now");
    });
  } finally { withdrawA(); withdrawB(); }
});

/** A project plugin with one stage view whose page says its own words, and the files its Manifest declares, counting what is read. */
function viewsProbe(title = "My own words", zhTitle = "我自己的词", oldWord = "") {
  const id = "3b03460a-e541-4adc-a9ba-c00530d8bc50", contribution_id = `${id}.main`;
  const files: Record<string, string> = {
    "locales/en.json": JSON.stringify(pack(id, "en", { "views-probe.main.title": title, ...(oldWord ? { "views-probe.main.old": oldWord } : {}) })),
    "locales/zh.json": JSON.stringify(pack(id, "zh", { "views-probe.main.title": zhTitle })),
  };
  const reads: string[] = [];
  const view: UiPageContribution = { descriptor: { contribution_id, kind: "embedded", label: "Probe", slots: [], surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }] } };
  const read = createActionDefinition(`${id}.read`, "query", { title: "Read", description: "Read the installation’s title", audiences: ["user"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: {} }, output_schema: { type: "string" } });
  const waiting = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), tail = Promise.withResolvers<string>();
  const definition: PluginDefinition = { manifest: { plugin_uuid: id, name: "Views probe",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }], permissions: [],
    capabilities: { provides: [read.capability_id] }, actions: [read], routes: [{ route_id: "words", method: "GET", path: "/words" }], artifacts: { produces: [], consumes: [] },
    ui: { contributions: [contribution_id], views: [{ view_id: "main", slot: "stage", title: "Probe", contribution_id }], locales: { default: "en", available: ["en", "zh"], text_prefix: "views-probe" } } },
  async start() {
    return { views: [view], actions: [{ ...read, handle: () => later(() => t.text("views-probe.main.title")) }],
      routes: [{ route_id: "words", async handle(request) {
        if (request.query.hold) {
          entered.resolve();
          await waiting.promise;
          tail.resolve(t.text("views-probe.main.title"));
        }
        return { status: 200, body: say.text({ owner: id, key: "views-probe.main.old", fallback: t.text("views-probe.main.title") }) };
      } }] };
  } };
  const words = pluginLocaleReader(definition.manifest, (path) => { reads.push(path); return files[path] ?? null; })!;
  return { definition, words, reads, read, waiting, entered, tail };
}

function projectRig(t: TestContext, localePacks?: (definition: PluginDefinition) => ReturnType<typeof pluginLocaleReader>, ui: UiHost = new UiHost(),
  repository = new MemoryPluginRuntimeRepository()) {
  const directory = mkdtempSync(join(tmpdir(), "molis-host-ui-text-")), file = join(directory, "board.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const events = { appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event), eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  const activations = new Map<string, PluginStartContext>();
  class CapturingExecutor extends PluginHostExecutor {
    override start(definition: PluginDefinition, context: PluginStartContext) {
      activations.set(context.install_id, context);
      return super.start(definition, context);
    }
  }
  const executor = new CapturingExecutor({ actions, project_id: DEMO_PROJECT_ID, actor_id: "user",
    artifacts: new ArtifactsModule({ db: store.db, ...events }), processItems: new ProcessItemsModule({ db: store.db, ...events }), ui,
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }), ...(localePacks ? { localePacks } : {}) });
  const runtime = new PluginRuntime(repository, executor, { owners: ISOLATED_OWNERS, actions });
  t.after(async () => {
    try { for (const item of runtime.list()) if (item.state === "running") await runtime.stop(item.install_id); }
    finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
  });
  return { runtime, actions, activation: (installId: string) => activations.get(installId)! };
}

test("FSS-60 FSS-63 the active stage owner supplies its own language pack and reads each file once", async (t) => {
  const probe = viewsProbe();
  const { runtime, activation } = projectRig(t, (definition) => definition.manifest.plugin_uuid === probe.definition.manifest.plugin_uuid ? probe.words : null);
  const installId = runtime.install({ definition: probe.definition, deployment: "local", grants: [] }).install.install_id;
  await runtime.start(installId);
  const stage = runtime.contribution(installId);
  assert.ok(stage);
  assert.equal(stage.views?.length, 1);
  const read = (locale: "zh" | "en") => pluginTextReader(activation(installId))!.pack(locale)!.messages["views-probe.main.title"];
  assert.equal(read("en"), "My own words");
  assert.equal(read("zh"), "我自己的词");
  assert.deepEqual(probe.reads, ["locales/en.json", "locales/zh.json"], "each language's file once");
  read("en");
  read("zh");
  assert.deepEqual(probe.reads, ["locales/en.json", "locales/zh.json"], "a second request reads no files");
  await runtime.uninstall(installId);
  assert.equal(pluginTextReader(activation(installId)), null, "released with the session");
});

test("FSS-60 the words leave with the session even when something released before them throws", async (t) => {
  const probe = viewsProbe(), id = probe.definition.manifest.plugin_uuid, extra = `${id}.extra`;
  const manifest = { ...probe.definition.manifest, permissions: [{ permission: "ui:register", reason: "Registers a page of its own" }],
    ui: { ...probe.definition.manifest.ui, contributions: [...probe.definition.manifest.ui.contributions, extra] } };
  const definition: PluginDefinition = { manifest, async start(context) {
    context.services!.ui.register({ descriptor: { contribution_id: extra, kind: "primary-page", label: "Extra", slots: [] } });
    return probe.definition.start(context);
  } };
  // Taking the page back throws, as a defect in any release before the words would (#1976 review ② item 3).
  class StuckUi extends UiHost { override unregister(): void { throw new Error("unregister stuck for the test"); } }
  const { runtime, activation } = projectRig(t, (given) => given.manifest.plugin_uuid === id ? probe.words : null, new StuckUi());
  const installId = runtime.install({ definition, deployment: "local", grants: ["ui:register"] }).install.install_id;
  await runtime.start(installId);
  assert.equal(pluginTextReader(activation(installId)), probe.words);
  await runtime.uninstall(installId).catch(() => undefined);
  assert.equal(pluginTextReader(activation(installId)), null, "the words are taken back all the same");
});

test("FSS-63 a plugin with no language files reads nothing and registers nothing", async (t) => {
  const probe = viewsProbe();
  const { runtime, activation } = projectRig(t);
  const installId = runtime.install({ definition: probe.definition, deployment: "local", grants: [] }).install.install_id;
  await runtime.start(installId);
  assert.equal(pluginTextReader(activation(installId)), null);
  assert.deepEqual(probe.reads, []);
  await runtime.uninstall(installId);
});

test("FSS-60 FSS-69 the same copied installation identifiers cannot mix readers; old routes cannot borrow a new activation", async t => {
  const a = viewsProbe("First title", "甲的标题", "First version only"), b = viewsProbe("Second title", "乙的标题");
  const first = projectRig(t, definition => definitionOrigin(definition) === a.definition ? a.words : null);
  const copied = new MemoryPluginRuntimeRepository();
  const second = projectRig(t, definition => definitionOrigin(definition) === b.definition ? b.words : null, new UiHost(), copied);
  const record = first.runtime.install({ definition: a.definition, deployment: "local", grants: [] }).install;
  const installId = record.install_id;
  copied.save(record);
  second.runtime.register(b.definition);
  await first.runtime.start(installId);
  await second.runtime.start(installId);
  assert.notEqual(first.activation(installId), second.activation(installId));
  assert.equal(first.activation(installId).installation_generation, second.activation(installId).installation_generation);
  const caller = { actor_id: "user", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: DEMO_PROJECT_ID, permissions: [], locale: "en" as const };
  assert.deepEqual(await Promise.all([first.actions.client.invoke(caller, a.read, {}), second.actions.client.invoke(caller, b.read, {})]), ["First title", "Second title"]);
  const one = first.runtime.contribution(installId), two = second.runtime.contribution(installId);
  assert.ok(one && two);
  const english = { method: "GET" as const, pathname: "/words", params: {}, query: {}, body: undefined, actor_id: "user",
    execution: { locale: "en" as const, beforeEffect: async () => undefined } };
  assert.equal((await one.routes![0]!.handle(english)).body, "First version only");
  assert.equal((await two.routes![0]!.handle(english)).body, "Second title", "missing key cannot fall back to the other Home");
  const pending = one.routes![0]!.handle({ ...english, query: { hold: "1" } });
  await a.entered.promise;
  const old = first.activation(installId);
  try {
    await first.runtime.stop(installId);
    await first.runtime.start(installId);
  } finally { a.waiting.resolve(); }
  assert.notEqual(first.activation(installId), old);
  assert.equal((await pending).status, 403);
  assert.notEqual(await a.tail.promise, "First title", "a withdrawn handler cannot read the restarted installation's English words");
  assert.notEqual(await a.tail.promise, "甲的标题", "a withdrawn handler cannot read even the old default words");
  assert.equal(pluginTextReader(old), null, "the withdrawn page cannot obtain a language pack");
  assert.equal((await one.routes![0]!.handle(english)).status, 403, "a stale handler remains withdrawn");
  assert.equal((await two.routes![0]!.handle(english)).body, "Second title", "the unrelated Home remains live");
});

test("FSS-69 nested SDK actions inherit the verified language and a settled child cannot borrow its living parent", async t => {
  const probe = viewsProbe("Default title", "本轮语言");
  const outer = createActionDefinition(`${probe.definition.manifest.plugin_uuid}.outer`, "query", { ...probe.read.action,
    output_schema: { type: "array", items: { type: "string" } } });
  const definition: PluginDefinition = { ...probe.definition,
    manifest: { ...probe.definition.manifest, actions: [probe.read, outer], capabilities: { provides: [probe.read.capability_id, outer.capability_id] } },
    async start(context) {
      const contribution = await probe.definition.start(context);
      assert.ok(contribution);
      let release: ReturnType<typeof Promise.withResolvers<void>>;
      let late: Promise<string>[];
      return { ...contribution, actions: [{ ...probe.read, handle() {
        late.push(release.promise.then(() => say.text({ owner: probe.definition.manifest.plugin_uuid, key: "views-probe.main.title" })));
        return say.text({ owner: probe.definition.manifest.plugin_uuid, key: "views-probe.main.title" });
      } }, { ...outer, async handle() {
        release = Promise.withResolvers<void>(); late = [];
        const actions = context.services!.actions!;
        try {
          const ordinary = await actions.invoke(probe.read, {});
          const forged = await actions.invoke(probe.read, {}, { locale: "en", beforeEffect: async () => undefined });
          release.resolve();
          return [ordinary, forged, ...await Promise.all(late)];
        } finally { release.resolve(); }
      } }] };
    },
  };
  const { runtime, actions } = projectRig(t, given => definitionOrigin(given) === definition ? probe.words : null);
  const installId = runtime.install({ definition, deployment: "local", grants: [] }).install.install_id;
  await runtime.start(installId);
  const caller = { actor_id: "user", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: DEMO_PROJECT_ID, permissions: [], locale: "zh" as const };
  const call = () => actions.client.invoke(caller, outer, {});
  assert.deepEqual(await call(), ["本轮语言", "本轮语言", "Default title", "Default title"], "the action alone carries the trusted language");
  assert.deepEqual(await runWithLocale("zh", call), ["本轮语言", "本轮语言", "Default title", "Default title"], "a settled nested invocation is outside the still-active page's language");
});
