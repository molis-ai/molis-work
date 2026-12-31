import assert from "node:assert/strict";
import test from "node:test";
import { ActionService, compileActionSchema, sampleRetainedActionDirectoryAsync, type RetainedActionDirectory } from "@molis-ai/molis-work-kernel";
import { bindActionClient, bindActionHandler, defineSubjectContextAction, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { PRESENTATION_OVERVIEW_OUTPUT_SCHEMA, definePresentationOverviewAction, definePresentationValuesAction, type PresentationOverviewDeclaration, type PresentationValues, type PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import { readPresentationOverview } from "@molis-ai/molis-work-plugin-sdk";
import { PLACEMENT_PROVIDER_ID, placementActions } from "@molis-ai/molis-work-contracts/services/placement";
import { SURFACES_PROVIDER_ID, surfaceCompositionActions, type SurfaceDescription, type SurfaceGroup, type SurfaceInstallationRef, type SurfacePluginCard } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { assertSurfaceDescription, isPresentationOverviewReader, validatePresentationDeclaration } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { SurfaceCompositionService, type SurfacePlugin } from "@molis-ai/molis-work-service-surfaces";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

const owner = "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c";
// The notes owner keys its words with `notes`: its Manifest's ui.locales.text_prefix, which the Host reads into its catalog entry.
const NOTES_LOCALES = { default: "zh", available: ["zh"], text_prefix: "notes" };
const words = pluginTextOwner({ plugin_uuid: owner, ui: { locales: NOTES_LOCALES } });
const release = { scope: "project", install_id: "notes-project", installation_generation: "gen-2", manifest_digest: "notes-digest" } satisfies SurfaceInstallationRef;
const overview = definePresentationOverviewAction("notes.overview", "Overview", []);
const open = { view_id: "stage", panel: "create-dialog" };
// The start form is the start action's own (contract-design §2.4): its intake's `start.open`, and the overview names only the action.
const formWith = (route: Record<string, unknown>) => ({ capability_id: "notes.create", operation: "command", action: {
  scope: "project", kind: "operation", effect: "local_write", audiences: ["user"], permissions: [], subject_kinds: [], title: "Create", description: "Create a note",
  input_schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
  intake: { intake_id: "notes.create", item_kind: "note", title: "Note", verb: "Create", describe: "Create a blank note", accepts: [], examples: [],
    start: { title: "Write a note", hint: "Write it down first.", open: route } },
} }) as unknown as ActionDefinition;
const formAction = formWith(open);
const declaration = { capability_id: "notes.overview", 
  start: [{ capability_id: "notes.create" }] } satisfies PresentationOverviewDeclaration;

test("SSC-18 overview declarations require the common free read protocol and an own Manifest stage for the start form", () => {
  const manifest = { plugin_uuid: owner, actions: [overview, formAction], ui: { views: [{ view_id: "stage", slot: "stage" }], locales: NOTES_LOCALES },
    presentation: { objects: [], overview: declaration } };
  assert.equal(overview.action.execution?.cost, "none");
  // SLIM-20-L1s: manifest parsing and directory discovery both copy the next_cursor type array.
  const copied = structuredClone(overview);
  assert.equal(isPresentationOverviewReader(copied), true);
  const schema = PRESENTATION_OVERVIEW_OUTPUT_SCHEMA;
  assert.equal(isPresentationOverviewReader({ ...copied, action: { ...copied.action, output_schema: { ...schema,
    properties: { ...schema.properties, next_cursor: { type: ["string", "number"] } } } } }), false);
  assert.equal(isPresentationOverviewReader(overview), true);
  assert.deepEqual(validatePresentationDeclaration(manifest), []);
  // One home: a plugin's page does not stand in for it (decision 62). A Manifest that still names one is refused, not read around.
  assert.match(validatePresentationDeclaration({ ...manifest, presentation: { objects: [], overview: { ...declaration, lead: { view_id: "stage" } } } }).join("\n"), /presentation\.overview does not accept these fields: lead/);
  for (const action of [
    { ...overview.action, execution: undefined },
    { ...overview.action, execution: { cost: "unknown" } },
    { ...overview.action, execution: { cost: "metered" } },
    { ...overview.action, external: true },
    { ...overview.action, permissions: ["model:invoke"] },
  ]) {
    const bad = { ...overview, action };
    assert.equal(isPresentationOverviewReader(bad), false);
    assert.match(validatePresentationDeclaration({ ...manifest, actions: [bad, formAction] }).join("\n"), /definePresentationOverviewAction/);
  }
  assert.deepEqual(validatePresentationDeclaration({ ...manifest, actions: [overview, formWith({ ...open, panel: "x".repeat(101) })] }), []);
  for (const route of [{ ...open, view_id: "another-owner" }, { ...open, panel: "" }, { ...open, url: "/external" }]) {
    assert.match(validatePresentationDeclaration({ ...manifest, actions: [overview, formWith(route)] }).join("\n"),
      /presentation\.overview\.start\[0\]: intake\.start\.open/);
  }
  assert.match(validatePresentationDeclaration({ ...manifest, ui: { views: [{ view_id: "stage", slot: "settings" }], locales: NOTES_LOCALES } }).join("\n"), /stage/);
});

const card = {
  summary: { owner, key: "notes.home.empty" },
  note: { owner: "workbench", key: "common.presentation.unreadable" },
  start: [{ kind: "form", ...open, installation: release, action: { ref: "notes.create", provider_id: owner, primary: true } }],
  open: { kind: "stage", view_id: "stage", installation: release },
} satisfies SurfacePluginCard;

const group = { kind: "plugin", owner_plugin_id: owner, state: "ok", items: [], plugin_card: card } satisfies SurfaceGroup;
const description = (groups: SurfaceGroup[]): SurfaceDescription => ({ composed_by: "rules", revision: "home-r1", corrections_revision: "0", groups });

test("SCS-11 SCS-12 SSC-18 the Kernel action contract closes start routes, installation bindings and card groups", async () => {
  const settled: Array<{ ok: boolean; output_mismatch?: readonly string[] }> = [];
  const service = new ActionService(undefined, { settled: (_call, _described, outcome) => { settled.push(outcome); } });
  let answer: unknown = description([group]), calls = 0;
  const compose = surfaceCompositionActions.compose;
  service.registerProvider({ provider: { provider_id: SURFACES_PROVIDER_ID, kind: "system", title: "Surfaces", project_id: "project" },
    definitions: [compose], handlers: [{ capability_id: compose.capability_id, handle: () => { calls++; return answer; } }] });
  const caller: ActionCallContext = { actor_id: "local-person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "project", permissions: [] };
  const home = { slot: { kind: "home" } };
  const ask = (input: unknown = home) => service.invoke(caller, compose, input);
  assert.deepEqual(await ask(home), answer);
  assert.equal(calls, 1);

  const start = card.start[0]!;
  for (const plugin_card of [
    { ...card, start: [{ ...start, kind: "invoke" }] },
    { ...card, start: [{ ...start, action: { ...start.action, ref: "open" } }] },
    { ...card, start: [{ ...start, action: { ...start.action, provider_id: undefined } }] },
    { ...card, open: { ...card.open, installation: { ...release, manifest_digest: undefined } } },
    { enable: { kind: "project_membership", action: start.action, installation: release } },
    { enable: { kind: "home_plugin_settings", installation: release } },
  ]) {
    answer = { ...description([]), groups: [{ ...group, plugin_card }] };
    assert.deepEqual(await ask(), answer);
    assert.ok((settled.at(-1)?.output_mismatch?.length ?? 0) > 0);
  }
  answer = { ...description([]), groups: [{ kind: "attention", state: "ok", items: [], plugin_card: card }] };
  assert.deepEqual(await ask(), answer);
  assert.ok((settled.at(-1)?.output_mismatch?.length ?? 0) > 0);
  // The action's output schema no longer knows a group that stands a plugin's page in for the home, nor its field.
  const stand = { installation: release, view_id: "stage" };
  answer = { ...description([]), groups: [{ kind: "lead", owner_plugin_id: owner, state: "ok", items: [], lead: stand }] };
  assert.deepEqual(await ask(), answer);
  assert.ok((settled.at(-1)?.output_mismatch?.length ?? 0) > 0);
  // Outputs are open (W1-b): a field the schema does not declare is data the reader leaves alone, not a refusal. Nothing reads a start's
  // `prepared_input` or a group's `lead`: a pressed start is matched to the card the Host composed itself and invoked with `{}`.
  for (const extra of [{ ...card, start: [{ ...start, action: { ...start.action, prepared_input: { title: "confidential" } } }] }]) {
    answer = { ...description([]), groups: [{ ...group, plugin_card: extra }] };
    assert.deepEqual(await ask(), answer);
  }
  answer = { ...description([]), groups: [{ ...group, lead: stand }] };
  assert.deepEqual(await ask(), answer);
});

test("SCS-12 SSC-18 the SDK retains the candidate card facts and rejects rewritten or misplaced cards", () => {
  const attention = { kind: "attention", state: "ok", items: [] } satisfies SurfaceGroup;
  const candidate = description([attention, group]);
  assert.deepEqual(assertSurfaceDescription(candidate, candidate), { description: candidate, dropped: [] });
  const picked = { ...candidate, composed_by: "assistant", groups: [attention, { ...group, plugin_card: undefined }] };
  assert.deepEqual(assertSurfaceDescription(picked, candidate).description.groups[1]?.plugin_card, card);
  for (const plugin_card of [
    { ...card, summary: { owner, key: "notes.home.other" } },
    { ...card, note: { owner, key: "notes.home.other" } },
    { ...card, start: [{ ...card.start[0], panel: "different-form" }] },
    { ...card, open: { ...card.open, installation: { ...release, manifest_digest: "other-release" } } },
    { ...card, enable: { kind: "home_plugin_settings", installation: { ...release, scope: "home" } } },
  ]) assert.throws(() => assertSurfaceDescription({ ...picked, groups: [attention, { ...group, plugin_card }] }, candidate), { code: "actions.output_invalid" });
  assert.throws(() => assertSurfaceDescription({ ...picked, groups: [{ ...attention, plugin_card: card }, group] }, candidate), { code: "actions.output_invalid" });
  assert.throws(() => assertSurfaceDescription({ ...picked, groups: [{ ...attention, plugin_card: null }, group] }, candidate), { code: "actions.output_invalid" });
  // No group stands a plugin's page in for the home: the kind and its field are gone from the contract.
  for (const lead of [{ kind: "lead", owner_plugin_id: owner, state: "ok", items: [], lead: { installation: release, view_id: "stage" } }, { ...group, lead: { installation: release, view_id: "stage" } }]) {
    const wire: SurfaceGroup = JSON.parse(JSON.stringify(lead)), led = description([wire]);
    assert.throws(() => assertSurfaceDescription(led, led), { code: "actions.output_invalid" });
  }
  const forged = description([{ ...group, plugin_card: { ...card, summary: { owner: "other", key: "notes.home.empty" } } }]);
  assert.throws(() => assertSurfaceDescription(forged, forged), { code: "actions.output_invalid" });
  const unreadableRows = description([{ ...group, state: "unreadable" }]);
  assert.deepEqual(assertSurfaceDescription(unreadableRows, unreadableRows).description, unreadableRows);
  const failedOverview = description([{ ...group, state: "unreadable", plugin_card: { ...card, summary: undefined } }]);
  assert.throws(() => assertSurfaceDescription(failedOverview, failedOverview), { code: "actions.output_invalid" });
});

test("POLISH-78 POLISH-82 the SDK keeps an owner's outline and opening sentences as the candidates give them and refuses a wrong tree or forged words", () => {
  const goal = (id: string) => ({ kind: "note", id });
  const row = (id: string) => ({ subject: goal(id), owner_plugin_id: owner, form: "row", state: "ok", fields: [{ key: "title", role: "title" }], actions: [] }) satisfies SurfaceGroup["items"][number];
  const outline = { kind: "outline", owner_plugin_id: owner, state: "ok", title: { owner, key: "notes.home.outline" }, items: [row("a"), row("b")],
    outline: [{ subject: goal("a"), depth: 0, progress: { done: 1, total: 2 } }, { subject: goal("b"), depth: 1 }] } satisfies SurfaceGroup;
  const lede = { label: { owner, key: "notes.home.version" }, subject: { kind: "note", id: "main" }, as_of: "2026-11-22T08:00:00.000Z",
    latest: { label: { owner, key: "notes.home.daily" }, at: "2026-11-22T08:30:00.000Z", text: "开门提前到 18:30。", subject: { kind: "note", id: "monday" } },
    sentences: [{ text: "交付有延期风险。", sources: ["a2be2d9f-0fd8-4326-bf3a-fe0b50d0c1fe"], mark: "yours" }, { text: "其余按计划。" }] } satisfies NonNullable<SurfacePluginCard["lede"]>;
  const written = { ...group, plugin_card: { ...card, lede } } satisfies SurfaceGroup;
  const candidate = description([written, outline]);
  assert.deepEqual(assertSurfaceDescription(candidate, candidate), { description: candidate, dropped: [] });
  // Lengths are counted as the overview's schema counts them (code points): a sentence the owner's answer passed is not refused
  // here, where a refusal would cost every plugin its place on the page.
  const astral = "𠀀", full = description([{ ...written, plugin_card: { ...card, lede: { ...lede, sentences: Array.from({ length: 9 }, () => ({ text: astral.repeat(601), sources: ["a", "b", "c", "d", astral.repeat(201)] })) } } }]);
  assert.deepEqual(assertSurfaceDescription(full, full).dropped, []);
  // The assistant arranges; it cannot rewrite the tree, the counts or the sentences.
  const picked = (groups: unknown[]) => ({ ...candidate, composed_by: "assistant", groups }) as SurfaceDescription;
  assert.deepEqual(assertSurfaceDescription(picked([{ ...written, plugin_card: undefined }, { ...outline, outline: undefined }]), candidate).description.groups, candidate.groups);
  for (const [what, groups] of [
    ["a rewritten count", [written, { ...outline, outline: [{ ...outline.outline[0], progress: { done: 2, total: 2 } }, outline.outline[1]] }]],
    ["a rewritten newest line", [{ ...written, plugin_card: { ...card, lede: { ...lede, latest: { ...lede.latest, text: "一切正常。" } } } }, outline]],
    ["a rewritten sentence", [{ ...written, plugin_card: { ...card, lede: { ...lede, sentences: [{ text: "一切正常。" }] } } }, outline]],
  ] as const) assert.throws(() => assertSurfaceDescription(picked([...groups]), candidate), { code: "actions.output_invalid" }, what);
  const subjects = Array.from({ length: 13 }, (_, index) => String(index));
  const whole = description([{ ...outline, items: subjects.map(row), outline: subjects.map(id => ({ subject: goal(id), depth: 0 as const })) }]);
  assert.deepEqual(assertSurfaceDescription(whole, whole), { description: whole, dropped: [] });
  const wrong: ReadonlyArray<readonly [string, unknown]> = [
    ["a tree that starts with a child", { ...outline, outline: [{ subject: goal("a"), depth: 1 }] }],
    ["more done than there is", { ...outline, outline: [{ subject: goal("a"), depth: 0, progress: { done: 3, total: 2 } }] }],
    ["the same object twice", { ...outline, outline: [outline.outline[0], outline.outline[0]] }],
    ["a third level", { ...outline, outline: [outline.outline[0], { subject: goal("b"), depth: 2 }] }],
    ["no title", { ...outline, title: undefined }],
    ["a tree on a plugin group", { ...group, outline: outline.outline }],
    ["an outline group without its tree", { ...outline, outline: undefined }],
    ["another plugin's object in it", { ...outline, items: [{ ...row("a"), owner_plugin_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8" }] }],
    ["a label that is not the owner's", { ...written, plugin_card: { ...card, lede: { ...lede, label: { owner: "other", key: "notes.home.version" } } } }],
    ["an empty sentence", { ...written, plugin_card: { ...card, lede: { ...lede, sentences: [{ text: " " }] } } }],
    ["a newest line with another plugin's label", { ...written, plugin_card: { ...card, lede: { ...lede, latest: { ...lede.latest, label: { owner: "other", key: "notes.home.daily" } } } } }],
    ["a newest line that opens nothing", { ...written, plugin_card: { ...card, lede: { ...lede, latest: { ...lede.latest, subject: undefined } } } }],
    ["a newest line without its time", { ...written, plugin_card: { ...card, lede: { ...lede, latest: { ...lede.latest, at: "yesterday" } } } }],
    ["an unknown mark", { ...written, plugin_card: { ...card, lede: { ...lede, sentences: [{ text: "x", mark: "urgent" }] } } }],
    ["sentences on a card without a summary", { ...written, state: "unreadable", plugin_card: { ...card, summary: undefined, lede } }],
  ];
  for (const [what, value] of wrong) {
    const composed = description([value as SurfaceGroup]);
    assert.throws(() => assertSurfaceDescription(composed, composed), { code: "actions.output_invalid" }, what);
  }
});

const project = "project";
const common = { project_id: project, plugin_id: owner, plugin_install_id: release.install_id, kind: "plugin", title: "Notes" } as const;
const caller: ActionCallContext = { actor_id: "local-person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project, permissions: [] };
const compose = surfaceCompositionActions.compose;

function registerComposer(actions: ActionService, plugin: SurfacePlugin, afterSample?: (sample: RetainedActionDirectory) => void, form?: "card") {
  const service = new SurfaceCompositionService();
  return actions.registerProvider({ provider: { provider_id: SURFACES_PROVIDER_ID, title: "Surfaces", kind: "system", project_id: project }, definitions: [compose],
    handlers: [bindActionHandler(compose, (input, context) => {
      const readers = bindActionClient(actions, () => ({ ...context, query_only: true, allowed_effects: ["read"] }));
      return service.compose(input, {
        caller: context, signal: context.signal, beforeEffect: context.beforeEffect, current: () => context.signal?.throwIfAborted(),
        catalog: () => [plugin],
        discover: async () => {
          const directory = await sampleRetainedActionDirectoryAsync(observe => actions.discoverAsync(context, observe), context.retainAuthority!);
          afterSample?.(directory);
          return directory;
        },
        values: (view, input, signal, assertCurrent) => readers.invoke<PresentationValuesInput, PresentationValues>(
          { ...view, provider_id: view.provider.provider_id }, input, { ...context, signal, assert_authority_current: assertCurrent }),
        subject: async () => assert.fail("unexpected subject read"),
        attention: () => [], relations: () => [],
        corrections: { read: () => ({ revision: "0", corrections: form ? [{ correction: "form", form, position: null }] : [] }),
          correct: async () => { throw new Error("unexpected correction"); } },
        home: {
          overview: (view, signal, assertCurrent) => readPresentationOverview(page => readers.invoke({ ...overview, provider_id: view.provider.provider_id }, page,
            { ...context, signal, assert_authority_current: assertCurrent }), signal),
          acceptsEmptyInput: view => compileActionSchema(view.action.input_schema)({}) === true,
          retainCatalog: () => () => undefined, hiddenAboveLabel: () => { throw new Error("unexpected count"); },
        },
      });
    })] });
}

test("SCS-09 SCS-17 the Kernel binds the original directory row across a same-ref replacement immediately after discovery", { timeout: 10_000 }, async () => {
  // A start with no form is called as it is (`invoke`): its intake's start opens nothing.
  const start = { ...formAction, action: { ...formAction.action, input_schema: { type: "object", properties: {} },
    intake: { ...formAction.action.intake!, start: { title: "Write a note", hint: "Write it down first." } } } } as ActionDefinition;
  const capability = { capability_id: start.capability_id };
  const startProvider = "notes-start", overviewProvider = "notes-overview";
  const plugin: SurfacePlugin = { plugin_id: owner, text_owner: words, install_id: release.install_id, scope: release.scope, revision: "release-r1", state: "running", slots: [],
    presentation: { objects: [], overview: { ...declaration, start: [capability] } },
    home: { installation_generation: release.installation_generation, manifest_digest: release.manifest_digest, order: 0 } };
  for (const selected of [true, false]) {
    const actions = new ActionService();
    const replaced = Promise.withResolvers<void>();
    let writes = 0, summaries = 0;
    const registerStart = (definition: ActionDefinition) => actions.registerProvider({ provider: { ...common, provider_id: startProvider },
      definitions: [definition], handlers: [{ ...capability, handle: () => { writes++; } }] });
    const stopStart = registerStart(start);
    const stopOverview = actions.registerProvider({ provider: { ...common, provider_id: overviewProvider }, definitions: [overview],
      handlers: [bindActionHandler(overview, () => {
        summaries++;
        return { summary: { key: "notes.home.empty" }, items: [], next_cursor: null, start: selected ? [capability] : [] };
      })] });
    let stopReplacement: (() => void) | undefined;
    const stopService = registerComposer(actions, plugin, directory => {
      const original = directory.views.find(view => view.capability_id === capability.capability_id)!;
      assert.throws(() => directory.retain([{ ...original }]), { code: "actions.forbidden" });
      queueMicrotask(() => {
        try {
          stopStart();
          stopReplacement = registerStart(formAction);
          replaced.resolve();
        } catch (error) { replaced.reject(error); }
      });
    });
    try {
      const pending = actions.invoke(caller, compose, { slot: { kind: "home" } });
      const result = selected ? assert.rejects(pending, { code: "actions.provider_changed" })
        : pending.then(value => assert.deepEqual((value as SurfaceDescription).groups[1]?.plugin_card, { summary: { owner, key: "notes.home.empty" } }));
      await replaced.promise;
      await result;
      assert.equal(summaries, 1);
      assert.equal(writes, 0);
    } finally {
      stopReplacement?.();
      stopStart();
      stopOverview();
      stopService();
    }
  }
});

test("SCS-09 SCS-17 only displayed object operations retain registrations after overview, including the selected placement action", { timeout: 10_000 }, async () => {
  const note = { kind: "note", id: "note-1" };
  const reader = defineSubjectContextAction("notes.read", "note", "Notes", []);
  const values = definePresentationValuesAction("notes.values", ["note"], "Note values", []);
  const conversation = { ...formAction, capability_id: "notes.conversation" };
  const draft = { ...formAction, capability_id: "notes.draft" };
  const accepted = { ...formAction, capability_id: "notes.accept" };
  const noteDeclaration = {
    kind: "note",
    fields: [{ key: "title", role: "title" }, { key: "stage", role: "status" }],
    status: { field: "stage", map: { ready: { ring: "ready" }, draft: { ring: "draft" } } },
    forms: { row: { fields: ["title"] }, card: { fields: ["title"] } },
    actions: [
      { ref: "notes.conversation", when: { slots: ["conversation"] } },
      { ref: "notes.draft", when: { status: ["draft"] } },
      { ref: "notes.accept", when: { status: ["ready"] } },
    ],
  } as const;
  const plugin: SurfacePlugin = { plugin_id: owner, text_owner: words, install_id: release.install_id, scope: release.scope, revision: "release-r1", state: "running", slots: [],
    presentation: { objects: [noteDeclaration], overview: { capability_id: overview.capability_id } },
    home: { installation_generation: release.installation_generation, manifest_digest: release.manifest_digest, order: 0 } };
  const operations = [conversation, draft, accepted, placementActions.link];
  for (const scenario of [
    { replace: placementActions.link, rejects: false }, { replace: conversation, rejects: false }, { replace: draft, rejects: false },
    { replace: accepted, rejects: true }, { replace: placementActions.link, form: "card", rejects: true },
  ] as const) {
    const actions = new ActionService();
    const entered = Promise.withResolvers<void>(), releaseOverview = Promise.withResolvers<void>();
    let valuesReads = 0;
    const stopRead = actions.registerProvider({ provider: { ...common, provider_id: "notes-reader" }, definitions: [overview, reader, values],
      handlers: [bindActionHandler(overview, async () => {
        entered.resolve();
        await releaseOverview.promise;
        return { summary: { key: "notes.home.summary" }, items: [note], next_cursor: null, start: [] };
      }), bindActionHandler(reader, () => assert.fail("rule values never read a subject body")),
      bindActionHandler(values, () => { valuesReads++; return { items: [{ subject: note, revision: "r1", state: "ok" as const, values: { stage: "ready" } }] }; })] });
    const register = (definition: ActionDefinition) => actions.registerProvider({
      provider: definition === placementActions.link ? { provider_id: PLACEMENT_PROVIDER_ID, title: "Placement", kind: "system" }
        : { ...common, provider_id: definition.capability_id },
      definitions: [definition], handlers: [{ ...definition, handle: () => assert.fail("compose never executes a displayed operation") }],
    });
    const registrations = new Map<ActionDefinition, () => void>(operations.map(definition => [definition, register(definition)]));
    const stopService = registerComposer(actions, plugin, directory => {
      assert.equal(directory.views.find(view => view.capability_id === scenario.replace.capability_id)?.availability.available, true);
    }, "form" in scenario ? scenario.form : undefined);
    try {
      const pending = actions.invoke({ ...caller, permissions: placementActions.link.action.permissions }, compose, { slot: { kind: "home" } });
      await Promise.race([entered.promise, pending.then(() => { throw new Error("overview did not wait"); })]);
      registrations.get(scenario.replace)!();
      registrations.set(scenario.replace, register(scenario.replace));
      const result = scenario.rejects ? assert.rejects(pending, { code: "actions.provider_changed" })
        : pending.then(value => {
          const row = (value as SurfaceDescription).groups[1]?.items[0];
          assert.equal(row?.form, "row");
          assert.deepEqual(row?.actions.map(action => action.ref), ["notes.accept", "open", "peek"]);
        });
      releaseOverview.resolve();
      await result;
      assert.equal(valuesReads, 1);
    } finally {
      releaseOverview.resolve();
      for (const stop of registrations.values()) stop();
      stopRead();
      stopService();
    }
  }
});

for (const selection of ["one row", "two rows together", "two rows separately"]) {
  test("SCS-09 SCS-17 the final registration check rejects replacement with " + selection, async () => {
    const actions = new ActionService();
    const first = { ...formAction, capability_id: "notes.first" };
    const last = { ...formAction, capability_id: "notes.last" };
    const single = selection === "one row";
    const chosen = single ? [first] : [first, last];
    const probe = definePresentationOverviewAction("notes.retained.probe", "Retained directory", []);
    let armed = false, replacements = 0;
    let stopFirst: () => void;
    let stopReplacement: (() => void) | undefined;
    const replaceDuringAvailability = () => {
      if (armed) {
        armed = false;
        stopFirst();
        stopReplacement = register(first);
        replacements++;
      }
      return { available: true } as const;
    };
    const register = (definition: ActionDefinition, availability?: typeof replaceDuringAvailability) => actions.registerProvider({
      provider: { ...common, provider_id: definition.capability_id }, definitions: [definition], availability,
      handlers: [{ ...definition, handle: () => assert.fail("checking a directory must not execute its actions") }],
    });
    stopFirst = register(first, single ? replaceDuringAvailability : undefined);
    const stopLast = single ? undefined : register(last, replaceDuringAvailability);
    const stopProbe = actions.registerProvider({ provider: { ...common, provider_id: "retained-probe" }, definitions: [probe],
      handlers: [bindActionHandler(probe, async (_input, context) => {
        const snapshot = await sampleRetainedActionDirectoryAsync(observe => actions.discoverAsync(context, observe), context.retainAuthority!);
        const views = chosen.map(definition => snapshot.views.find(view => view.capability_id === definition.capability_id)!);
        const prior = selection === "two rows separately" ? snapshot.retain(views.slice(0, 1)) : undefined;
        const guard = snapshot.retain(prior ? views.slice(1) : views);
        armed = true;
        prior?.();
        guard();
        return { summary: { key: "notes.home.summary" }, items: [], next_cursor: null, start: [] };
      })] });
    try {
      await assert.rejects(actions.invoke(caller, probe, {}), { code: "actions.provider_changed" });
      assert.equal(replacements, 1);
    } finally {
      stopReplacement?.();
      stopFirst();
      stopLast?.();
      stopProbe();
    }
  });
}
