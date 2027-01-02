import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  actionHttpStatus,
  definePublishedKind,
  publishedCopyId,
  assertJsonMatches,
  collectPagesSync,
  finishCursorPage,
  isCalendarDate,
  manifestAdvisories,
  pageByKey,
  pageWindow,
  parsePluginManifest,
  splitRequiredFields,
} from "@molis-ai/molis-work-plugin-sdk";
import { isCalendarDate as uiIsCalendarDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionError, actionResultSubject } from "@molis-ai/molis-work-contracts/platform/actions";

// specs/archive/repository-anti-corruption W2-03 (§4.10): a plugin author builds with the helpers the contracts define (`define…Action`,
// `bind…Handler`, `with…`), and gets them from the plugin SDK. The reminders, fragment offers and 成果库 helpers were
// once defined and used by built-in plugins while the SDK did not export them, so generated and third-party plugins could not reach
// them and the API snapshot only showed what the SDK did export. This test names every such helper the contracts' built platform
// modules export and fails when one is neither exported by the SDK nor listed below with the reason it is not.
const platform = fileURLToPath(new URL("../packages/contracts/dist/platform", import.meta.url));

// The SDK is loaded through the entry its package.json declares (the built file), as a plugin would get it, not from its source.
const sdkDirectory = fileURLToPath(new URL("../packages/plugin-sdk/", import.meta.url));
const sdkEntry = (JSON.parse(readFileSync(join(sdkDirectory, "package.json"), "utf8")) as { exports: { ".": { import: string } } }).exports["."].import;
type Declaration = { capability_id: string; operation: string; action: { scope: string; audiences: string[]; effect?: string; plugin?: false } };
interface Sdk {
  [name: string]: unknown;
  defineDueRemindersAction(id: string, kinds: string[], title: string, permissions: string[]): Declaration;
  defineArtifactCompareAction(id: string, title: string, permissions: string[]): Declaration;
  FRAGMENT_ANY_OBJECT: string;
  FRAGMENT_INTENTS: readonly unknown[];
  FRAGMENT_GRANULARITIES: readonly unknown[];
  FRAGMENT_ROLES: readonly unknown[];
}
const sdk = await import(pathToFileURL(join(sdkDirectory, sdkEntry)).href) as Sdk;

/** Helpers a plugin does not take from the SDK, with why. An entry that is exported after all, or no longer exists, fails the test. */
const NOT_FOR_PLUGINS: Readonly<Record<string, string>> = {
  definePlatformPrompt: "Host side: a platform module's own prompt; a plugin declares its prompts in its Manifest",
  bindActionClient: "Host and test side: binds a client to a call context; a running plugin uses `context.services.actions`",
  withPluginWork: "Host side: records which piece of a plugin's work a call is part of, under the plugin the Host knows; a plugin names its work in its control",
  withControlChecks: "Host side: joins a control into the checks of a client that forwards it; a plugin's control reaches them through `context.services.actions`",
};

const HELPER = /^(?:define|bind|with)[A-Z]\w*$/u;

/** The helpers each built platform module exports, as the running module answers them: name to the module that exports it. */
function contractHelpers(modules: Readonly<Record<string, Record<string, unknown>>>): Map<string, string> {
  const defined = new Map<string, string>();
  for (const [file, module] of Object.entries(modules)) {
    for (const [name, value] of Object.entries(module)) if (typeof value === "function" && HELPER.test(name) && !defined.has(name)) defined.set(name, file);
  }
  return defined;
}

/** The contracts' helpers the SDK does not export (and has no reason to hold back), and exceptions that no longer hold. */
function sdkExportGaps(defined: ReadonlyMap<string, string>, exported: ReadonlySet<string>, exempt: Readonly<Record<string, string>>) {
  return {
    missing: [...defined].filter(([name]) => !exported.has(name) && !(name in exempt)).map(([name, file]) => `${name} (${file})`).sort(),
    stale: Object.keys(exempt).filter(name => !defined.has(name) || exported.has(name)).sort(),
  };
}

test("every helper the platform contracts define for plugin authors is exported by the plugin SDK", async () => {
  const modules = Object.fromEntries(await Promise.all(readdirSync(platform).filter(name => name.endsWith(".js"))
    .map(async name => [name, await import(pathToFileURL(join(platform, name)).href) as Record<string, unknown>] as const)));
  const exported = new Set(Object.keys(sdk));
  const { missing, stale } = sdkExportGaps(contractHelpers(modules), exported, NOT_FOR_PLUGINS);
  assert.deepEqual(missing, [], "export these from packages/plugin-sdk/src/index.ts, or list them in NOT_FOR_PLUGINS with the reason");
  assert.deepEqual(stale, [], "these NOT_FOR_PLUGINS entries are exported now or not defined any more: remove them");
});

test("the SDK exports are working functions, among them the ones W2-03 added", () => {
  for (const name of [
    "defineDueRemindersAction", "assertDueReminderWindow", "withinDueReminderWindow", "defineFragmentOffersAction",
    "defineArtifactPreviewAction", "bindArtifactPreview", "defineArtifactPinAction", "defineArtifactCompareAction", "bindArtifactCompare",
    "sameArtifactFields", "objectOrMissing", "defineArtifactContinueAction", "bindArtifactContinue", "defineArtifactReferrersAction", "linkedArtifactVersion",
    "linksToArtifactVersion",
    // BL-646 (T-113): a plugin that declares link kinds names its own objects with this.
    "defineArtifactLinkSubjectsAction",
  ]) assert.equal(typeof sdk[name], "function", name);
  assert.equal(sdk.FRAGMENT_ANY_OBJECT, "molis.any-object");
  assert.ok(sdk.FRAGMENT_INTENTS.length > 0 && sdk.FRAGMENT_GRANULARITIES.length > 0 && sdk.FRAGMENT_ROLES.length > 0);
  assert.equal("defineSearchQueryAction" in sdk, false, "decision 19 removed the on-demand search source");
  // Batch 111-3b: a plugin fixes its 成果 with `services.fixedVersions`, which numbers the versions itself; the old pin helpers went with the old writer.
  for (const name of ["nextPinnedVersion", "artifactLineHeadOf"]) assert.equal(name in sdk, false, name);

  // What an author gets from the helpers is the same declaration the Host registers.
  const reminders = sdk.defineDueRemindersAction("notes.reminders.window", ["note"], "到期提醒", ["notes:read"]);
  assert.deepEqual([reminders.operation, reminders.action.scope, reminders.action.audiences], ["query", "home", ["user"]]);
  assert.equal(sdk.defineArtifactCompareAction("notes.artifacts.compare", "笔记", ["notes:read"]).action.effect, "read", "a helper writes the effect it declares");
});

// The rule is checked on modules it can be shown wrong on: a new helper without an export fails, an exception that outlived its reason fails.
test("the export check flags a new helper, a stale exception and nothing else", () => {
  const sources = contractHelpers({ "a.js": {
    defineNewThingAction: (_id: string) => undefined, bindNewThingHandler: async () => undefined, withNewEffect: () => undefined,
    notAHelper: () => undefined, defineConstant: "not a function", definelower: () => undefined,
  } });
  const clean = sdkExportGaps(sources, new Set(["defineNewThingAction", "bindNewThingHandler", "withNewEffect"]), {});
  assert.deepEqual(clean, { missing: [], stale: [] });
  const gaps = sdkExportGaps(sources, new Set(["defineNewThingAction"]), {});
  assert.deepEqual(gaps.missing, ["bindNewThingHandler (a.js)", "withNewEffect (a.js)"]);
  assert.deepEqual(sdkExportGaps(sources, new Set(["defineNewThingAction", "withNewEffect"]), { bindNewThingHandler: "Host side" }), { missing: [], stale: [] });
  const stale = sdkExportGaps(sources, new Set(["defineNewThingAction", "bindNewThingHandler", "withNewEffect"]), { bindNewThingHandler: "now exported", gone: "removed" });
  assert.deepEqual(stale.stale, ["bindNewThingHandler", "gone"]);
});

test("R2-01/02/03: an author builds a closed action input and keeps its scope and permissions", async () => {
  const { arraySchema, createActionDefinition, isRecord, nullableSchema, objectSchema } = await import("@molis-ai/molis-work-plugin-sdk");
  const { assertActionInput } = await import("@molis-ai/molis-work-kernel");
  assert.equal(isRecord([]), false);
  assert.equal(isRecord(null), false);
  assert.equal(isRecord(new Date()), true);
  assert.equal(isRecord(Object.create(null)), true);
  const properties = { title: { type: "string" }, tags: arraySchema(nullableSchema({ type: "string" })) };
  const input = objectSchema(properties, ["title"]);
  const meta = { title: "Read", description: "Read notes", audiences: ["user"] as const, permissions: ["notes:read"],
    subject_kinds: ["note"], input_schema: input };
  const action = createActionDefinition("notes.read", "query", meta);
  assert.deepEqual(action, { capability_id: "notes.read", operation: "query", action: { ...meta, kind: "query", effect: "read", scope: "project" } });
  assertActionInput(input, { title: "a" });
  assertActionInput(input, { title: "a", tags: ["x", null] });
  // An undeclared field is dropped, not refused (W1-b).
  assert.deepEqual(assertActionInput(input, { title: "a", extra: true }), { title: "a" });
  for (const value of [{}, { title: "a", tags: [333] }]) {
    assert.throws(() => assertActionInput(input, value), { code: "actions.input_invalid" });
  }
  assert.throws(() => assertActionInput(objectSchema(properties), { title: "a" }), { code: "actions.input_invalid" });
  const command = createActionDefinition("notes.home", "local_write", { ...meta, scope: "home", scheduling: "concurrent" });
  assert.equal(command.action.scope, "home");
  assert.equal(command.action.kind, "operation");
  assert.equal(command.action.scheduling, "concurrent");
  assert.deepEqual(command.action.audiences, ["user"]);
});

test("R2-04: the browser exposes recovery from a failure, never from thrown words", async () => {
  const browser = await import("@molis-ai/molis-work-plugin-sdk/browser");
  assert.equal("messageOf" in browser, false);
  assert.equal(browser.stepOf(Object.assign(new Error(), { recovery: "open_model_settings" })), "open_model_settings");
  assert.equal(browser.stepOf("retry"), null);
  assert.equal(browser.stepOf(null), null);
});

test("R2-04: shared HTML escaping preserves text, attributes and existing entities", async () => {
  const { escapeHtml } = await import("@molis-ai/molis-work-plugin-sdk/ui");
  assert.equal(escapeHtml(`<img title="Tom's & tea">`), "&lt;img title=&quot;Tom&#039;s &amp; tea&quot;&gt;");
  assert.equal(escapeHtml("&amp; &#039;"), "&amp;amp; &amp;#039;");
  assert.equal(escapeHtml("中文 😀"), "中文 😀");
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(undefined), "");
  assert.equal(escapeHtml(0), "0");
  assert.equal(escapeHtml({ toString: () => "<custom>" }), "&lt;custom&gt;");
  // A page script written as a string carries the escaper as `${escapeHtml}`: the copy it gets answers the same.
  const carried = new Function(`return (${escapeHtml});`)() as typeof escapeHtml;
  assert.equal(carried(`<a title='x' href="y">&</a>`), escapeHtml(`<a title='x' href="y">&</a>`));
});

test("SDK parseJson reads stored JSON text and answers the fallback for anything else", async () => {
  const { parseJson } = await import("@molis-ai/molis-work-plugin-sdk");
  assert.deepEqual(parseJson('{"a":1}', {}), { a: 1 });
  assert.deepEqual(parseJson("[1,2]", []), [1, 2]);
  assert.equal(parseJson<unknown>("null", "fallback"), null, "JSON null is valid text, not a parse failure");
  const fallback = { fallback: true };
  assert.equal(parseJson("not json", fallback), fallback);
  for (const value of [undefined, null, 42, true, { a: 1 }, ["json"]]) {
    assert.equal(parseJson(value, fallback), fallback, `a ${typeof value} is not stored JSON text`);
  }
  assert.equal(parseJson("0", 7), 0, "a falsy parsed value is the answer, not the fallback");
});

test("SLIM-01 non-interference and Opt-In Manifest decoupling: Postel schema, refresh bounds, evolution advisories, and cursor pagination primitives", () => {
  const openSchema = { type: "object" as const, required: ["id"], properties: { id: { type: "string" as const } } };
  const closedSchema = { ...openSchema, additionalProperties: false as const };
  const failSchema = (_kind: "invalid_json" | "invalid_schema" | "schema_mismatch", reason: string): never => { throw new Error(reason); };
  assert.doesNotThrow(() => assertJsonMatches(openSchema, { id: "1", future_field: 42 }, failSchema));
  assert.throws(() => assertJsonMatches(closedSchema, { id: "1", future_field: 42 }, failSchema), /unexpected property future_field/);

  const baseManifest = {
    plugin_uuid: "33333333-3333-4333-8333-333333333333",
    name: "Opt-In Decoupled Plugin",
    publisher: { publisher_id: "local" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  };
  const minimal = parsePluginManifest(baseManifest);
  assert.equal(minimal.home, undefined, "plugin without S01..S22 opt-in participates in zero home/overview slots");
  assert.equal("version" in minimal, false, "unified manifests remain versionless");

  for (const badInterval of [0, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const parsed = parsePluginManifest({
      ...baseManifest,
      home: { refresh: { interval_ms: badInterval } },
    });
    assert.equal(parsed.home?.refresh?.interval_ms, undefined);
  }
  const clamped = parsePluginManifest({ ...baseManifest, home: { refresh: { interval_ms: 9_999_999_999 } } });
  assert.equal(clamped.home?.refresh?.interval_ms, 2 ** 31 - 1);

  const evoNotes = manifestAdvisories({
    ...baseManifest,
    ui: { contributions: [], locales: { default: "en", available: ["en"], future_flag: true } },
  });
  const evo = evoNotes.find(note => note.code === "unknown-evolution-field" && note.path === "ui.locales.future_flag");
  assert.ok(evo, "unknown evolution field advisory emitted without blocking parse");
  assert.equal(evo.message.key, "common.plugin-manifest.unknown-field");

  const all = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  const p1 = pageByKey(all, { page_size: 2 }, 20, item => item.id, "reader", ["demo"]);
  assert.deepEqual(p1.items.map(item => item.id), ["a", "b"]);
  assert.ok(p1.next_cursor);
  const remaining = all.filter(item => item.id !== "b");
  const p2 = pageByKey(remaining, { page_size: 2, cursor: p1.next_cursor! }, 20, item => item.id, "reader", ["demo"]);
  assert.deepEqual(p2.items.map(item => item.id), ["c", "d"]);
  assert.equal(p2.next_cursor, null);
  assert.throws(() => pageByKey(all, { page_size: 0 }, 20, item => item.id, "reader", ["demo"]), { code: "actions.input_invalid" });

  assert.equal(finishCursorPage([1, 2, 3], 2, x => String(x)).items.length, 2);
  assert.equal(finishCursorPage([1, 2], 2, x => String(x)).next_cursor, null);
  const onePage = Array.from({ length: 200_000 }, (_, index) => index);
  assert.deepEqual(collectPagesSync(() => ({ items: onePage, next_cursor: null })), onePage);
  assert.throws(() => collectPagesSync(cursor => ({ items: [1], next_cursor: cursor ?? "same" })), /cursor|loop|repeat|循环/i);
});

test("an author's published kind compares kept content and only continues from that version", async () => {
  const { createIsolatedPluginHarness } = await import("@molis-ai/molis-work-test-kit");
  const note = definePublishedKind<{ title: string; body: string }>({ kind: "note", title: "Note", title_text: { key: "notes.name" },
    artifact_type_id: "notes.note", read: ["notes:read"], write: ["notes:write"] });
  const uuid = "4147ed23-bb9f-409a-bf50-c42a2f99809f";
  const uuid2 = "9c4a12de-6b20-4810-9a7d-2f6c1e4b8a02";
  const artifact = { version_uuid: uuid, artifact_type_id: "notes.note", content_kind: "reference", content_ref: uuid,
    availability: "available", version: 1, title: "Original", origin: { kind: "pinned", subject: { kind: "note", id: "a" } } };
  const artifact2 = { ...artifact, version_uuid: uuid2, content_ref: uuid2 };
  const stored = new Map<string, { title: string; body: string }>();
  let failSave = false;
  let body = "first", kept: unknown;
  const copies: string[] = [];
  const handlers = note.bind({
    async fix(input) {
      assert.equal(input.object_id, "a");
      assert.equal(input.object_kind, "note");
      assert.ok("json" in input.content);
      kept = structuredClone(input.content.json);
      stored.set(uuid, kept as { title: string; body: string });
      return { ref: { asset_uuid: uuid, owner: "system.notes", snapshot: { at: "2026-01-01T00:00:00Z", type: input.artifact_type_id, title: input.title } },
        version: { ...input, version_uuid: uuid, ordinal: 1, source_revision: null, local_refs_json: null, fixed_by: "owner", withdrawn_at: null,
          media_type: "application/json", sha256: "a".repeat(64), size: 1, fixed_at: "2026-01-01T00:00:00Z" }, created: true };
    },
    matchesJson(id, type, current) {
      assert.equal(id, uuid);
      assert.equal(type, "notes.note");
      return (current as { body: string }).body === (kept as { body: string }).body;
    },
    async readJson(id) {
      const found = stored.get(id);
      assert.ok(found, `unexpected version uuid ${id}`);
      return found;
    },
  }, {
    snapshot: () => ({ title: "Original", body }),
    preview: note => ({ text: note.body, media_type: "text/plain" }),
    async save(note, _caller, copyId) {
      if (failSave) throw new Error("save failed");
      copies.push(note.body);
      return { surface: id, title: note.title, id: copyId };
    },
  });
  const id = "8e43f990-97be-478e-ad91-6fb430fba3e1";
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: "local-person", project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" },
      permissions: [...new Set(note.actions.flatMap(action => action.action.permissions))] },
    plugins: [{ id,
    actions: note.actions.map(action => ({ ...action, provider_id: id, provider: { provider_id: id, kind: "plugin", title: "Notes" }, availability: { available: true } })),
    invoke: (ref, input, caller) => handlers.find(h => h.capability_id === ref.capability_id)!.handle({ ...caller, async beforeEffect() {} }, input),
  }],
  });
  const call = (capability_id: string, input: unknown) => boundActions.invoke(note.actions.find(action => action.capability_id === capability_id)!, input);
  const pinned = await call(note.push.pin_action, { subject_id: "a" });
  assert.deepEqual(pinned, { artifact: { version_uuid: uuid }, ordinal: 1, recovered: false });
  const { action: pin } = note.actions.find(action => action.capability_id === note.push.pin_action)!;
  assert.deepEqual(actionResultSubject(pin, { subject_id: "a" }, pinned), { subject: { kind: pin.subject_kinds[0], id: "a" }, revision: null },
    "a caller that keeps what its work produced learns which object was saved");
  assert.deepEqual(await call(note.produces.compare.capability_id, { artifact }), { state: "same" });
  body = "second";
  assert.deepEqual(await call(note.produces.compare.capability_id, { artifact }), { state: "changed" });
  assert.partialDeepStrictEqual(await call(note.push.preview_action, { artifact }), { data: "first" });
  await assert.rejects(call(note.push.continue_action, { artifact: { ...artifact, content_kind: "inline", payload: { body: "forged" } } }), { code: "actions.input_invalid" });
  const save = (request_id: string, target = artifact) => call(note.push.continue_action, { artifact: target, request_id });
  const first = await save("copy");
  assert.deepEqual(await save("copy"), first);
  assert.notDeepEqual(await save("a different copy"), first);
  assert.deepEqual(copies, ["first", "first", "first"]);
  // 3C #38: reusing the same request_id with a different version_uuid must conflict with HTTP 409 (matching dataset/form).
  stored.set(uuid2, { title: "Second", body: "second" });
  await assert.rejects(
    save("copy", artifact2),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, "actions.conflict");
      assert.equal((error as { text_key?: string }).text_key, "common.error.conflict");
      assert.equal(actionHttpStatus(error), 409);
      return true;
    },
  );
  assert.equal(publishedCopyId("p1", "copy"), publishedCopyId("p1", "copy"));
  assert.notEqual(publishedCopyId("p1", "copy"), publishedCopyId("p1", "other"));
  // A failed first save releases the claim so a subsequent call with another version_uuid succeeds.
  failSave = true;
  await assert.rejects(save("retry-after-fail", artifact), { message: "save failed" });
  failSave = false;
  const second = await save("retry-after-fail", artifact2) as { open: { surface: string; title: string; id: string } };
  assert.equal(second.open.surface, id);
  assert.equal(second.open.title, "Second");
  assert.deepEqual(await save("retry-after-fail", artifact2), second);
  // Project-scoped: reusing the same request_id in another project succeeds with a distinct copy id.
  const otherCaller = { actor_id: "u", project_id: "other-project", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["notes:read", "notes:write"], async beforeEffect() {} };
  const continueHandler = handlers.find(h => h.capability_id === note.push.continue_action)!;
  const otherProject = await continueHandler.handle(otherCaller, { artifact: artifact2, request_id: "copy" }) as { open: { id: string } };
  assert.notEqual(otherProject.open.id, (first as { open: { id: string } }).open.id);
});

test("a plugin reads its turn and the person's page through the SDK, also when the call it serves was pinned to one action", async () => {
  const { readPluginContext, readPluginTurn } = await import("@molis-ai/molis-work-plugin-sdk");
  const { createIsolatedPluginHarness } = await import("@molis-ai/molis-work-test-kit");
  const pluginId = "7a1d5b92-1234-4abc-8def-111122223333";
  const turn = { model_id: "a-model", reply_language: "en", time_zone: "America/Los_Angeles" }, selection = { text: "selected", truncated: false, unsaved: false };
  const probe = {
    capability_id: "probe.turn", operation: "query" as const,
    provider: { provider_id: pluginId, title: "Probe", kind: "plugin" as const, plugin_id: pluginId },
    action: { title: "Probe", description: "Read what the turn holds", kind: "query" as const, effect: "read" as const, scope: "project" as const,
      audiences: ["user"] as const, permissions: [] as const, subject_kinds: [] as const, input_schema: { type: "object" as const, properties: {} } },
    availability: { available: true as const },
  };
  const read = (context: Record<string, unknown>) => createIsolatedPluginHarness({ context,
    plugins: [{ id: pluginId, actions: [probe], invoke: async (_ref, _input, _caller, { actions }) => [await readPluginTurn(actions), await readPluginContext(actions, "selection")] }],
  }).actions.invoke({ actor_id: "someone", project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [],
    allowed_actions: [{ capability_id: probe.capability_id, provider_id: pluginId }] }, probe, {});
  assert.deepEqual(await read({ turn, selection }), [turn, selection]);
  assert.deepEqual(await read({}), [null, null], "outside a turn there is nothing to read");
});

test("checking composition without a key event preserves the IME tail for Enter", async t => {
  t.mock.method(performance, "now", () => 1_000);
  const { createImeGuard } = await import("@molis-ai/molis-work-plugin-sdk/browser");
  const ime = createImeGuard(500);
  assert.equal(ime.isActive(), false);
  ime.start();
  assert.equal(ime.isActive(), true);
  const t0 = performance.now();
  ime.ended(t0);
  // Zero-arg calls within tailMs must compare against performance.now() (same monotonic clock) and not wipe endedAt.
  assert.equal(ime.isActive(), true);
  assert.equal(ime.isActive(), true);
  assert.equal(ime.isActive({ key: "Enter", timeStamp: t0 + 250 }), true);
  assert.equal(ime.isActive({ key: "Enter", timeStamp: t0 + 600 }), false);
});

test("D-02: isAbortError detects cross-realm abort shapes consistently across root, execution and browser entries", async () => {
  const execution = await import("@molis-ai/molis-work-plugin-sdk/execution");
  const browser = await import("@molis-ai/molis-work-plugin-sdk/browser");
  assert.equal(sdk.isAbortError, execution.isAbortError);
  assert.equal(browser.isAbort, browser.isAbortError);

  const abortLike: unknown[] = [
    new DOMException("cancelled", "AbortError"),
    Object.assign(new Error("cancelled"), { name: "AbortError" }),
    Object.assign(new Error("aborted"), { code: "ABORT_ERR" }),
    { name: "AbortError" },
    { code: "ABORT_ERR" },
    Object.assign(Object.create(null), { name: "AbortError" }),
  ];
  const nonAbort: unknown[] = [
    new Error("failure"),
    new DOMException("timed out", "TimeoutError"),
    { name: "TypeError" },
    { code: "ENOENT" },
    {},
    null,
    undefined,
    "AbortError",
    20,
  ];
  for (const check of [sdk.isAbortError as (error: unknown) => boolean, execution.isAbortError, browser.isAbortError, browser.isAbort]) {
    for (const candidate of abortLike) assert.equal(check(candidate), true);
    for (const candidate of nonAbort) assert.equal(check(candidate), false);
  }
});

test("D-09: browser collectPages paginates sequentially, respects AbortSignal/onPage, and guards repeated cursors", async () => {
  const { collectPages } = await import("@molis-ai/molis-work-plugin-sdk/browser");

  const seenCursors: Array<string | null> = [];
  const pages: Record<string, { items: number[]; next_cursor: string | null }> = {
    "": { items: [1, 2], next_cursor: "c1" },
    c1: { items: [3], next_cursor: "c2" },
    c2: { items: [4, 5], next_cursor: null },
  };
  const all = await collectPages(async cursor => {
    seenCursors.push(cursor);
    return pages[cursor ?? ""]!;
  });
  assert.deepEqual(all, [1, 2, 3, 4, 5]);
  assert.deepEqual(seenCursors, [null, "c1", "c2"]);

  assert.deepEqual(await collectPages(async () => ({ items: ["a"], next_cursor: undefined })), ["a"]);
  assert.deepEqual(await collectPages(async () => ({ items: ["b"], next_cursor: "" })), ["b"]);

  // Pre-aborted signal rejects before invoking readPage.
  const preAborted = new AbortController();
  preAborted.abort(new DOMException("already stopped", "AbortError"));
  let called = 0;
  await assert.rejects(
    collectPages(async () => { called += 1; return { items: [], next_cursor: null }; }, { signal: preAborted.signal }),
    { name: "AbortError", message: "already stopped" },
  );
  assert.equal(called, 0);

  // Mid-flight abort stops before reading the next page.
  const midFlight = new AbortController();
  let midCalls = 0;
  await assert.rejects(
    collectPages(async cursor => {
      midCalls += 1;
      if (cursor === null) {
        midFlight.abort(new DOMException("left view", "AbortError"));
        return { items: [1], next_cursor: "c1" };
      }
      return { items: [2], next_cursor: null };
    }, { signal: midFlight.signal }),
    { name: "AbortError", message: "left view" },
  );
  assert.equal(midCalls, 1);

  // onPage returning false stops early (sync and async) and reports hasMore.
  const seenMore: boolean[] = [];
  const partial = await collectPages(async cursor => pages[cursor ?? ""]!, {
    onPage: async (page, hasMore) => {
      seenMore.push(hasMore);
      if (page.items.includes(3)) return false;
    },
  });
  assert.deepEqual(partial, [1, 2, 3]);
  assert.deepEqual(seenMore, [true, true]);

  // Repeated cursor throws by default, stops cleanly when onRepeatCursor returns false, or rethrows custom errors.
  await assert.rejects(
    collectPages(async () => ({ items: [1], next_cursor: "loop" })),
    { message: "Repeated page cursor" },
  );
  let repeatCount = 0;
  const stoppedOnRepeat = await collectPages(
    async () => { repeatCount += 1; return { items: [repeatCount], next_cursor: "loop" }; },
    { onRepeatCursor: () => false },
  );
  assert.deepEqual(stoppedOnRepeat, [1, 2]);
  await assert.rejects(
    collectPages(
      async () => ({ items: [1], next_cursor: "loop" }),
      { onRepeatCursor: cursor => { throw Object.assign(new Error(`custom:${cursor}`), { code: "custom.repeat" }); } },
    ),
    { code: "custom.repeat", message: "custom:loop" },
  );
});

test("D-09: bindDialogDismiss handles cancel, backdrop clicks, inner drags, signal abort, focus restoration, and cleanup", async () => {
  const { bindDialogDismiss } = await import("@molis-ai/molis-work-plugin-sdk/browser");

  class FakeDialog extends EventTarget {
    open = true;
    closedCount = 0;
    close() {
      this.open = false;
      this.closedCount += 1;
      this.dispatchEvent(new Event("close"));
    }
  }
  const makeEvent = (type: string, target: EventTarget, cancelable = false) => {
    const event = new Event(type, { cancelable });
    Object.defineProperty(event, "target", { value: target });
    return event;
  };

  // Cancel prevents default and closes; focus restores only when connected.
  const dialog = new FakeDialog();
  let focused = 0;
  const trigger = { isConnected: true, focus() { focused += 1; } } as unknown as HTMLElement;
  const unbind = bindDialogDismiss(dialog as unknown as HTMLDialogElement, { restoreFocus: trigger });
  const cancelEvent = makeEvent("cancel", dialog, true);
  dialog.dispatchEvent(cancelEvent);
  assert.equal(cancelEvent.defaultPrevented, true);
  assert.equal(dialog.open, false);
  assert.equal(dialog.closedCount, 1);
  assert.equal(focused, 1);

  // Drag starting inside dialog and ending on backdrop must NOT dismiss.
  dialog.open = true;
  const inner = new EventTarget();
  dialog.dispatchEvent(makeEvent("pointerdown", inner));
  dialog.dispatchEvent(makeEvent("click", dialog));
  assert.equal(dialog.open, true);

  // Click on inner child must NOT dismiss.
  dialog.dispatchEvent(makeEvent("pointerdown", inner));
  dialog.dispatchEvent(makeEvent("click", inner));
  assert.equal(dialog.open, true);

  // Click starting and ending on dialog backdrop DOES dismiss.
  dialog.dispatchEvent(makeEvent("pointerdown", dialog));
  dialog.dispatchEvent(makeEvent("click", dialog));
  assert.equal(dialog.open, false);
  assert.equal(focused, 2);

  // After unbind, events do nothing.
  unbind();
  dialog.open = true;
  dialog.dispatchEvent(makeEvent("click", dialog));
  assert.equal(dialog.open, true);

  // backdrop: false ignores backdrop clicks; signal abort dismisses open dialog via custom onDismiss.
  const dialog2 = new FakeDialog();
  const controller = new AbortController();
  let customDismisses = 0;
  bindDialogDismiss(dialog2 as unknown as HTMLDialogElement, {
    backdrop: false,
    signal: controller.signal,
    onDismiss: () => { customDismisses += 1; dialog2.close(); },
  });
  dialog2.dispatchEvent(makeEvent("click", dialog2));
  assert.equal(dialog2.open, true);
  assert.equal(customDismisses, 0);
  controller.abort();
  assert.equal(dialog2.open, false);
  assert.equal(customDismisses, 1);
});

test("splitRequiredFields validates all named fields and preserves unknown rest safely", () => {
  const missing: Array<string | undefined> = [];
  const invalid = (field?: string): never => {
    missing.push(field);
    throw new Error(`invalid:${field ?? "root"}`);
  };

  const payload = JSON.parse('{"id":"r1","title":null,"extra":42,"__proto__":{"polluted":true}}');
  const { fields, rest } = splitRequiredFields(payload, ["id", "title"] as const, invalid);
  assert.deepEqual(fields, { id: "r1", title: null });
  assert.equal(rest.extra, 42);
  assert.equal(Object.hasOwn(rest, "__proto__"), true);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);

  assert.throws(() => splitRequiredFields({ id: "r1" }, ["id", "title"] as const, invalid), { message: "invalid:title" });
  assert.throws(() => splitRequiredFields({ id: "r1", title: undefined }, ["id", "title"] as const, invalid), { message: "invalid:title" });
  assert.throws(() => splitRequiredFields(null, ["id"] as const, invalid), { message: "invalid:root" });
  assert.deepEqual(missing, ["title", "title", undefined]);
});

test("isCalendarDate checks real Gregorian YYYY-MM-DD dates consistently across root and /ui", () => {
  assert.equal(uiIsCalendarDate, isCalendarDate);
  for (const valid of ["2026-01-01", "2024-02-29", "2000-02-29", "0001-01-01", "0050-06-15", "9999-12-31"]) {
    assert.equal(isCalendarDate(valid), true, valid);
  }
  for (const bad of ["2026-02-29", "2026-02-30", "1900-02-29", "2026-00-10", "2026-13-01", "2026-04-31", "2026-1-1", "2026-01-01T00:00:00Z", "", null, undefined, 20260101]) {
    assert.equal(isCalendarDate(bad), false, String(bad));
  }
});

test("pageWindow clamps MAX_SAFE_INTEGER through shared pageSize and delegates invalid page_size errors", () => {
  assert.deepEqual(pageWindow({ page_size: Number.MAX_SAFE_INTEGER }, 50, ["string"]), {
    size: Number.MAX_SAFE_INTEGER - 1,
    after: null,
  });
  assert.deepEqual(pageWindow({}, 25, ["string"]), { size: 25, after: null });
  assert.throws(
    () => pageWindow({ page_size: 0 }, 50, ["string"]),
    (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
  );
  assert.throws(
    () => pageWindow({ page_size: -1 }, 50, ["string"], reason => { throw new Error(`custom:${reason}`); }),
    { message: "custom:page_size" },
  );
});
