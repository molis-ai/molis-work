import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { bindPresentationOverviewHandler, collectPages, definePresentationOverviewAction, definePresentationValuesAction, bindPresentationValuesHandler, inspectActionDeclarations, isPresentationValuesAction,
  parsePluginManifest, readPresentationOverview } from "@molis-ai/molis-work-plugin-sdk";
import { assertSurfaceDescription, presentationCatalog, presentationFormFields, presentationOverviewProblems, presentationText, presentationValuesProblems,
  validatePresentationDeclaration } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { installTextForTest, platformTextOwner, say, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionError, defineSearchEntriesAction, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONTEXT_RELATION_TYPES } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { PRESENTATION_OVERVIEW_INPUT_SCHEMA, PRESENTATION_OVERVIEW_OUTPUT_SCHEMA, PRESENTATION_VALUES_INPUT_SCHEMA, PRESENTATION_VALUES_OUTPUT_SCHEMA, type OwnedPresentationObject, type PresentationObject, type PresentationOverviewPage,
  type PresentationValueItem, type PresentationValues } from "@molis-ai/molis-work-contracts/platform/presentation";
import { SURFACES_PROVIDER_ID, surfaceCompositionActions, type SurfaceDescription } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { DECLARATION_PLUGIN_ID, DECLARATION_TEXT_OWNER, DECLARATION_TEXT_PREFIX, DECLARATION_UI, declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";
// specs/shared-sources-and-surfaces §5–§7 (C-2, C-3): the contracts and the SDK's shared checks. Nothing registers these actions in the
// product yet, so the providers here are stand-ins answering what each test gives them; the refusals are the Kernel's schema checks and
// the SDK's own. Proven here: SSC-06 (a wrong declaration is refused at install, saying which item), SSC-10 (the assistant's choice is held
// to its candidates), SSC-13 (a stale value says when it was read, by schema and by the shared check), SSC-18 (the overview action's
// schemas, its declared starts and the starts it returns), and the contract half of SSC-07 (a description holds references, never values).
// What a person reads (`label`, `note`, a surface's words) is checked with batch 14's text tools, and `presentationText` writes the text form.
// Moved to batch 15 item 2: SSC-14 (`renderPresentationForm`). Left to batch 15 S-1: SSC-07's determinism, SSC-08, SSC-09, SSC-11 and SSC-19 (SCS-01,
// SCS-03, SCS-05, SCS-07).
const context = (audience: ActionCallContext["audience"]): ActionCallContext => ({ actor_id: `${audience}:someone`, project_id: "p", audience, principal: simulatedPrincipal(audience), permissions: [] });
const code = (expected: string) => (error: unknown) => (error as ActionError).code === expected;
const reference = (definition: ActionDefinition) => ({ capability_id: definition.capability_id });

function serving(providerId: string, definitions: ActionDefinition[], handlers: ActionHandlerBinding[]) {
  // the Host's permission service as it answers inside one space (113 P 0a PW-6)
  const settled: Array<{ ok: boolean; output_mismatch?: readonly string[] }> = [];
  const service = new ActionService(undefined, { settled: (_call, _described, outcome) => { settled.push(outcome); }, pluginPermits: permitsInOneSpace });
  service.registerProvider({ provider: { provider_id: providerId, title: "替身", kind: "system", project_id: "p" }, definitions, handlers });
  return Object.assign(service, { settled });
}
const answering = (definition: ActionDefinition, answer: (input: unknown) => unknown): ActionHandlerBinding =>
  ({ capability_id: definition.capability_id, handle: (_caller, input) => answer(input) });

const values = definePresentationValuesAction("notes.presentation.values", ["note"], "笔记的显示字段", ["notes:read"]);
const overview = definePresentationOverviewAction("notes.presentation.overview", "笔记概况", ["notes:read"]);
const note = { kind: "note", id: "n1" };

test("the values and overview helpers give declarations the SDK's action checks accept, and a Home-level overview is a plain Home read", () => {
  assert.deepEqual(inspectActionDeclarations([values, overview], undefined), []);
  assert.equal(isPresentationValuesAction(values.action), true);
  assert.equal(isPresentationValuesAction(overview.action), false);
  assert.equal(values.action.execution?.cost, "none");
  for (const execution of [undefined, {}, { cost: "unknown" }, { cost: "metered" }]) assert.equal(isPresentationValuesAction({ ...values.action, execution }), false);
  assert.deepEqual([values.action.scheduling, values.action.effect, values.action.subject_kinds, values.action.audiences], ["concurrent", "read", ["note"], ["user", "plugin", "agent", "mcp"]]);
  const home = definePresentationOverviewAction("todo.presentation.overview", "待办概况", [], "home");
  assert.deepEqual([home.action.scope, home.action.effect, overview.action.scope], ["home", "read", "project"]);
  assert.deepEqual(inspectActionDeclarations([home], undefined), []);
});

test("SSC-13 (contract half): a value the owner cannot read now comes back stale with when it was read; the schema holds the states and the limits", async () => {
  let answer: PresentationValues = { items: [] };
  const service = serving("notes", [values], [bindPresentationValuesHandler(values, () => answer)]);
  const ask = (input: unknown, audience: ActionCallContext["audience"] = "user") => service.invoke({ ...context(audience), permissions: ["notes:read"] }, reference(values), input);
  answer = { items: [{ subject: note, revision: "r1", state: "stale", values: { title: "周报" }, read_at: "2026-11-08T09:00:00.000Z" }] };
  assert.deepEqual(await ask({ subjects: [note], fields: ["title"] }), answer);
  for (const audience of ["plugin", "agent", "mcp"] as const) await ask({ subjects: [note], fields: ["title"] }, audience);
  answer = { items: [{ subject: note, revision: "r1", state: "stale", values: { title: "周报" }, read_at: "上午九点" }] };
  assert.deepEqual(await ask({ subjects: [note], fields: ["title"] }), answer);
  assert.ok((service.settled.at(-1)?.output_mismatch?.length ?? 0) > 0, "read_at is a date-time");
  answer = { items: [{ subject: note, revision: "r1", state: "unknown" as "ok" }] };
  assert.deepEqual(await ask({ subjects: [note], fields: [] }), answer);
  assert.ok((service.settled.at(-1)?.output_mismatch?.length ?? 0) > 0, "four states only");
  const many = Array.from({ length: 51 }, (_, index) => ({ kind: "note", id: `n${index}` }));
  answer = { items: many.map(subject => ({ subject, revision: "r1", state: "ok", values: { title: subject.id } })) };
  assert.deepEqual(await ask({ subjects: many, fields: ["title"] }), answer);
  await assert.rejects(ask({ subjects: [], fields: ["title"] }), code("actions.input_invalid"), "at least one object");
  // No project in the input: one named there is dropped before the handler, and the answer is the plain one.
  answer = { items: [{ subject: note, revision: "r1", state: "ok", values: { title: "周报" } }] };
  assert.deepEqual(await ask({ subjects: [note], fields: ["title"], project_id: "other" }), await ask({ subjects: [note], fields: ["title"] }), "no project in the input");
});

test("the values handler gives only the fields asked for, and nothing but the state for an object the caller cannot see or that is gone", async () => {
  const service = serving("notes", [values], [bindPresentationValuesHandler(values, () => ({ items: [
    { subject: note, revision: "r1", state: "ok", values: { title: "周报", body: "正文", status: "draft" } },
    { subject: { kind: "note", id: "n2" }, revision: "r2", state: "forbidden", values: { title: "别人的" }, read_at: "2026-11-08T09:00:00.000Z" },
    { subject: { kind: "note", id: "n3" }, revision: "r3", state: "deleted", values: { title: "删掉的" } },
  ] }))]);
  const read = await service.invoke({ ...context("user"), permissions: ["notes:read"] }, reference(values), { subjects: [note, { kind: "note", id: "n2" }, { kind: "note", id: "n3" }], fields: ["title", "status"] });
  assert.deepEqual(read, { items: [
    { subject: note, revision: "r1", state: "ok", values: { title: "周报", status: "draft" } },
    { subject: { kind: "note", id: "n2" }, revision: "r2", state: "forbidden" },
    { subject: { kind: "note", id: "n3" }, revision: "r3", state: "deleted" },
  ] });
});

test("SSC-18 (schema half): the overview action carries the platform's two schemas; a summary is bound to its own owner, and the owner chooses the preview size", async () => {
  assert.deepEqual([overview.action.input_schema, overview.action.output_schema], [PRESENTATION_OVERVIEW_INPUT_SCHEMA, PRESENTATION_OVERVIEW_OUTPUT_SCHEMA]);
  let answer: unknown;
  const service = serving("notes", [overview], [answering(overview, () => answer)]);
  const ask = () => service.invoke({ ...context("user"), permissions: ["notes:read"] }, reference(overview), {});
  const start = [{ capability_id: "notes.create" }];
  answer = { summary: { key: "notes.overview.summary", args: [{ name: "count", kind: "number", number: 3 }] }, next_cursor: null, items: [note], start };
  assert.deepEqual(await ask(), answer);
  answer = { summary: { literal: "三篇草稿" }, next_cursor: null, items: [], start: [] };
  await ask();
  // POLISH-78, POLISH-82: a tree of the plugin's own objects with how far each has come, and a few sentences for the head of the first page.
  const outline = { title: { key: "notes.overview.outline" }, nodes: [{ subject: note, depth: 0, progress: { done: 1, total: 3 } }, { subject: { kind: "note", id: "n9" }, depth: 1 }] };
  const lede = { label: { key: "notes.overview.version" }, as_of: "2026-11-22T08:00:00.000Z", sentences: [{ text: "三篇草稿在等你看。", sources: ["notes"], mark: "yours" }] };
  answer = { summary: { literal: "三篇草稿" }, next_cursor: null, items: [], start: [], outline, lede };
  assert.deepEqual(await ask(), answer);
  answer = { summary: { literal: "x" }, next_cursor: null, items: [], start: [], lede: { label: { key: "notes.overview.title" }, sentences: [], invite: { text: { key: "notes.overview.invite" }, action: { key: "notes.overview.write" } } } };
  await ask();
  // The answer is not closed (W1-b), so a summary naming an owner passes the action; the Home's binding, which gives every text the owner
  // from its own catalog, refuses it, and the overview is left out rather than shown as another owner's words.
  answer = { summary: { owner: "workbench", key: "notes.overview.summary" }, next_cursor: null, items: [], start: [] };
  const named = await ask() as { summary: unknown };
  assert.equal(tryOwnedTextRef(named.summary, platformTextOwner("notes")), null);
  assert.deepEqual(tryOwnedTextRef({ key: "notes.overview.summary" }, platformTextOwner("notes")), { key: "notes.overview.summary", owner: "notes" });
  for (const [what, value] of [
    ["six objects", { summary: { literal: "x" }, next_cursor: null, items: Array.from({ length: 6 }, (_, index) => ({ kind: "note", id: `n${index}` })), start: [] }],
    ["four starts", { summary: { literal: "x" }, next_cursor: null, items: [], start: Array.from({ length: 4 }, () => start[0]) }],
    ["thirteen outline nodes", { summary: { literal: "x" }, next_cursor: null, items: [], start: [], outline: { ...outline, nodes: Array.from({ length: 13 }, (_, index) => ({ subject: { kind: "note", id: `n${index}` }, depth: 0 })) } }],
    ["nine sentences", { summary: { literal: "x" }, next_cursor: null, items: [], start: [], lede: { ...lede, sentences: Array.from({ length: 9 }, () => ({ text: "x" })) } }],
  ] as const) {
    answer = value;
    assert.deepEqual(await ask(), value, what);
  }
  const refused: ReadonlyArray<readonly [string, unknown]> = [
    ["no start list", { summary: { literal: "x" }, next_cursor: null, items: [] }],
    ["a start without its capability_id", { summary: { literal: "x" }, next_cursor: null, items: [], start: [{}] }],
    ["a third outline level", { summary: { literal: "x" }, next_cursor: null, items: [], start: [], outline: { ...outline, nodes: [{ subject: note, depth: 2 }] } }],
    ["an outline without its title", { summary: { literal: "x" }, next_cursor: null, items: [], start: [], outline: { nodes: outline.nodes } }],
    ["an unknown sentence mark", { summary: { literal: "x" }, next_cursor: null, items: [], start: [], lede: { ...lede, sentences: [{ text: "x", mark: "urgent" }] } }],
  ];
  for (const [what, value] of refused) {
    answer = value;
    assert.deepEqual(await ask(), value, what);
    assert.ok((service.settled.at(-1)?.output_mismatch?.length ?? 0) > 0, what);
  }
  // The input names no project: one named there is dropped before the handler.
  answer = { summary: { literal: "三篇草稿" }, next_cursor: null, items: [], start: [] };
  assert.deepEqual(await service.invoke({ ...context("user"), permissions: ["notes:read"] }, reference(overview), { project_id: "other" } as never), answer);
});

const search = defineSearchEntriesAction("notes.search.entries", [{ kind: "note", title: "笔记", surface: DECLARATION_PLUGIN_ID }], "笔记", []);
const command = (capabilityId: string, kinds: string[]) => ({ capability_id: capabilityId, operation: "command", action: { title: "笔记操作",
  description: "改一篇笔记", kind: "operation", scope: "project", effect: "local_write", permissions: [], subject_kinds: kinds, audiences: ["user"], input_schema: { type: "object" } } });
const ownValues = definePresentationValuesAction("notes.presentation.values", ["note"], "笔记的显示字段", []);
const ownOverview = definePresentationOverviewAction("notes.presentation.overview", "笔记概况", []);
// An overview's start names one of this Manifest's actions with a starting point on its intake (contract-design §2.4): a blank note here.
const startable = { ...command("notes.create", []), action: { ...command("notes.create", []).action, intake: { intake_id: "notes.create", item_kind: "note", title: "笔记",
  verb: "新建", describe: "新建一篇空白笔记", accepts: [], examples: [], start: { title: "写一条笔记", hint: "先写下来。" } } } };
const ownActions: unknown[] = [search, ownValues, ownOverview, command("notes.publish", ["note"]), startable];
const noteObject = {
  kind: "note",
  fields: [{ key: "title", role: "title", label: { key: "declaration-rules.note.title" } }, { key: "state", role: "status" }, { key: "summary", role: "summary" }],
  status: { field: "state", map: { draft: { ring: "draft", attention: "needs_acceptance" }, published: { ring: "done" } } },
  forms: { chip: { fields: ["title"] }, row: { fields: ["title", "summary"] } },
  // `goals.attach` is another provider's: this Manifest cannot tell whether it exists, so it passes here and is checked against the whole directory by S-1.
  actions: [{ ref: "notes.publish", primary: true, when: { status: ["draft"], slots: ["plugin-slot", "attention"] }, input_from: { note_id: "title" } }, { ref: "goals.attach" }],
  text: { lines: ["title", "state"] },
};
const ownStart = { capability_id: "notes.create" };
const declaration = { objects: [noteObject], overview: { capability_id: "notes.presentation.overview", note: { key: "declaration-rules.overview.note" }, start: [ownStart] } };
const presenting = (presentation: unknown, actions: unknown[] = ownActions) => manifestProblems(declarationManifest({ ui: DECLARATION_UI, actions, presentation }));
const withObject = (part: Record<string, unknown>) => ({ objects: [{ ...noteObject, ...part }] });
const withOverview = (part: Record<string, unknown>) => ({ ...declaration, overview: { ...declaration.overview, ...part } });

test("IUI-01 SSC-06: a right declaration parses for every plugin alike, and an author's own check of it finds nothing; a Manifest without one is unchanged", () => {
  assert.equal(presenting(declaration), "");
  assert.deepEqual(parsePluginManifest(declarationManifest({ ui: DECLARATION_UI, actions: ownActions, presentation: declaration })).presentation, declaration);
  assert.deepEqual(validatePresentationDeclaration({ plugin_uuid: DECLARATION_PLUGIN_ID, ui: DECLARATION_UI, actions: ownActions, presentation: declaration }), []);
  assert.equal(presenting({ objects: [] }), "");
  assert.equal(manifestProblems(declarationManifest()), "");
  assert.equal(presenting(withObject({ status: { ...noteObject.status, map: { ...noteObject.status.map,
    draft: { ...noteObject.status.map.draft, label: { key: "declaration-rules.note.draft" } } } } })), "", "a state may carry the owner's own word");
});

test("SCS-15 notices use the object's own actions and text keys; external effects are explicit", () => {
  const reason = { key: "declaration-rules.note.locked" };
  const unavailable = { when: { status: ["draft"], codes: ["notes.locked"] }, reason, next: "goals.attach" };
  const actions = [{ ...noteObject.actions[0], unavailable }, noteObject.actions[1]];
  assert.equal(presenting(withObject({ actions })), "");
  for (const invalid of [{ ...unavailable, when: {} }, { ...unavailable, when: { status: [] } },
    { ...unavailable, when: { codes: [""] } }, { ...unavailable, reason: { literal: "locked" } },
    { ...unavailable, reason: { key: "other.note.locked" } }, { ...unavailable, next: "notes.publish" },
    { ...unavailable, next: "elsewhere.read" }]) {
    assert.match(presenting(withObject({ actions: [{ ...actions[0], unavailable: invalid }, actions[1]] })), /\.unavailable/u);
  }
  const definition = command("notes.publish", ["note"]);
  const sending = (external: unknown) => ({ ...definition, action: { ...definition.action, external } });
  assert.deepEqual(inspectActionDeclarations([sending(true)], undefined), []);
  for (const invalid of [false, "true", 1]) assert.ok(inspectActionDeclarations([sending(invalid)], undefined).length > 0);
});

test("SCS-09 values declarations refuse metered, external and model-backed reads", () => {
  const manifest = (extra: Record<string, unknown>) => ({ actions: [search, { ...ownValues, action: { ...ownValues.action, ...extra } }],
    presentation: withObject({ actions: [] }) });
  for (const extra of [{ permissions: ["model:invoke"] }, { external: true }, { execution: undefined }, { execution: { cost: "unknown" } }, { execution: { cost: "metered" } }]) {
    assert.match(validatePresentationDeclaration(manifest(extra)).join("\n"), /not call a model, send anything out or charge/u);
  }
});

test("SCS-09 SSC-18 readers accept extra schema fields and annotations while keeping inputs callable and outputs readable", () => {
  const locale = { type: "string" };
  const valuesInput = { ...PRESENTATION_VALUES_INPUT_SCHEMA, required: ["fields", "subjects"],
    properties: { ...PRESENTATION_VALUES_INPUT_SCHEMA.properties, locale } };
  const valuesOutput = { ...PRESENTATION_VALUES_OUTPUT_SCHEMA, description: "Rendered values",
    properties: { ...PRESENTATION_VALUES_OUTPUT_SCHEMA.properties, more: { type: "boolean" } } };
  const overviewInput = { type: "object", properties: { locale } };
  const overviewOutput = { ...PRESENTATION_OVERVIEW_OUTPUT_SCHEMA, required: ["start", "next_cursor", "items", "summary"],
    properties: { ...PRESENTATION_OVERVIEW_OUTPUT_SCHEMA.properties, more: { type: "boolean" } } };
  const check = (valuesInputSchema: unknown, valuesOutputSchema: unknown, overviewInputSchema: unknown, overviewOutputSchema: unknown) =>
    presenting(declaration, ownActions.map(action => action === ownValues
      ? { ...ownValues, action: { ...ownValues.action, input_schema: valuesInputSchema, output_schema: valuesOutputSchema } }
      : action === ownOverview ? { ...ownOverview, action: { ...ownOverview.action, input_schema: overviewInputSchema, output_schema: overviewOutputSchema } } : action));
  assert.equal(check(valuesInput, valuesOutput, overviewInput, overviewOutput), "");
  assert.match(check({ ...valuesInput, required: ["subjects", "fields", "locale"] }, valuesOutput, overviewInput, overviewOutput), /definePresentationValuesAction/);
  assert.match(check(valuesInput, { ...valuesOutput, properties: { items: { type: "string" } } }, overviewInput, overviewOutput), /definePresentationValuesAction/);
  assert.match(check(valuesInput, valuesOutput, { ...overviewInput, required: ["locale"] }, overviewOutput), /definePresentationOverviewAction/);
  assert.match(check(valuesInput, valuesOutput, overviewInput, { ...overviewOutput, properties: { ...overviewOutput.properties, summary: { type: "array" } } }), /definePresentationOverviewAction/);
});

test("IUI-01 SSC-06: a wrong declaration is refused at install and the author is told which item is wrong", () => {
  const at = "presentation.objects[0]";
  const fields = noteObject.fields;
  const refused: ReadonlyArray<readonly [unknown, string, unknown[]?]> = [
    [{ ...declaration, mounts: [] }, "presentation does not accept these fields: mounts"],
    [withObject({ owner: "notes" }), `${at} does not accept these fields: owner`],
    [withObject({ kind: "task" }), `${at}.kind must be an object kind already declared by this plugin's search sources or actions`],
    // A values action listing a kind does not declare it: the object kind is the plugin's own already, never one the declaration brings.
    [withObject({ kind: "memo" }), `${at}.kind must be an object kind already declared by this plugin's search sources or actions`, [...ownActions, definePresentationValuesAction("notes.memo.values", ["memo"], "备忘", [])]],
    [declaration, `${at}.kind note has no values action: declare a read action that lists this kind of object with definePresentationValuesAction`, ownActions.filter(action => action !== ownValues)],
    [{ objects: [noteObject, noteObject] }, "presentation.objects[1].kind note is declared twice"],
    [withObject({ fields: [...fields, { key: "body", role: "body" }] }), `${at}.fields[3].role is not a platform field role`],
    [withObject({ fields: [...fields, { key: "2nd", role: "excerpt" }] }), `${at}.fields[3].key must start with a lowercase letter and use only a-z, 0-9 and _`],
    [withObject({ fields: [...fields, { key: "title", role: "excerpt" }] }), `${at}.fields[3].key title is repeated`],
    [withObject({ forms: { row: { fields: ["title", "body"] } } }), `${at}.forms.row.fields lists undeclared fields: body`],
    [withObject({ forms: { page: { fields: ["title"] } } }), `${at}.forms does not accept these fields: page`],
    [withObject({ status: { ...noteObject.status, field: "title" } }), `${at}.status.field must be a field of this object whose role is status`],
    [withObject({ status: { field: "state", map: { draft: { ring: "pending" } } } }), `${at}.status.map.draft.ring is not a state ring state`],
    [withObject({ status: { field: "state", map: { draft: { ring: "draft", attention: "urgent" } } } }), `${at}.status.map.draft.attention is not a platform attention mark`],
    // A state's own word is the owner's, written like a field's label: a text reference under the plugin's own prefix, never a literal.
    [withObject({ status: { field: "state", map: { draft: { ring: "draft", label: "草稿" } } } }), `${at}.status.map.draft.label must be a text reference`],
    [withObject({ status: { field: "state", map: { draft: { ring: "draft", label: { key: "goals.note.draft" } } } } }),
      `The key of ${at}.status.map.draft.label must use this plugin's own text prefix or the platform's shared common.`],
    [withObject({ actions: [{ ref: "notes.publish@2" }] }), `${at}.actions[0].ref must be a valid capability_id`],
    [withObject({ actions: [{ ref: "bad ref" }] }), `${at}.actions[0].ref must be a valid capability_id`],
    [withObject({ actions: [{ ref: "notes.publish" }, { ref: "notes.publish" }] }), `${at}.actions[1].ref is repeated`],
    [withObject({ actions: [{ ref: "notes.publish", when: { status: ["archived"] } }] }), `${at}.actions[0].when.status can only list states in this object's status.map`],
    [withObject({ actions: [{ ref: "notes.publish", when: { slots: ["page"] } }] }), `${at}.actions[0].when.slots can only list platform slots`],
    [withObject({ actions: [{ ref: "notes.publish", input_from: { note_id: "body" } }] }), `${at}.actions[0].input_from.note_id must point to a field declared by this object`],
    [withObject({ text: { lines: ["title", "body"] } }), `${at}.text.lines lists undeclared fields: body`],
    [{ objects: [{ kind: "note", fields: [{ key: "title", role: "title", label: "标题" }], forms: {} }] }, `${at}.fields[0].label must be a text reference`],
  ];
  for (const [presentation, problem, actions] of refused) assert.equal(presenting(presentation, actions), problem, problem);
  assert.throws(() => parsePluginManifest(declarationManifest({ ui: DECLARATION_UI, actions: ownActions, presentation: withObject({ kind: "task" }) })), code("plugin.declaration_invalid"));
});

test("SSC-18 an overview names an own reader with the fields the caller needs and offers only own starts", () => {
  const changed = { ...ownOverview, action: { ...ownOverview.action, output_schema: { ...ownOverview.action.output_schema, required: ["summary"] } } };
  assert.match(presenting(declaration, ownActions.map(action => action === ownOverview ? changed : action)), /presentation\.overview.*definePresentationOverviewAction/);
  assert.match(presenting(withOverview({ capability_id: "notes.publish" })), /presentation\.overview.*definePresentationOverviewAction/);
  assert.equal(presenting(withOverview({ capability_id: "goals.overview" })), "presentation.overview must point to one of this Manifest's own actions (capability_id must match)");
  const notOwn = "presentation.overview.start[0] must be one of this Manifest's own actions (capability_id must match)";
  assert.equal(presenting(withOverview({ start: [{ capability_id: "goals.create" }] })), notOwn);
  assert.equal(presenting(withOverview({ start: [{ ...ownStart, provider_id: "notes" }] })), notOwn);
  assert.equal(presenting(withOverview({ start: [ownStart, ownStart] })), "presentation.overview.start[1] is repeated");
  assert.equal(presenting(withOverview({ start: [{ capability_id: "notes.publish" }] })), "The action presentation.overview.start[0] points to must have a start for the create entry (intake.start)",
    "an own action with no starting point on its intake is not a start (contract-design §2.4)");
  assert.equal(presenting(withOverview({ start: Array.from({ length: 4 }, () => ownStart) })),
    [1, 2, 3].map(index => `presentation.overview.start[${index}] is repeated`).join("；"));
  const changedValues = { ...ownValues, action: { ...ownValues.action, output_schema: { type: "object" } } };
  assert.match(presenting(declaration, ownActions.map(action => action === ownValues ? changedValues : action)), /notes\.presentation\.values.*definePresentationValuesAction/);
});

test("the catalog answers present, absent or unknown: this Manifest's own actions, and the whole directory once S-1 passes it", () => {
  const own = presentationCatalog(ownActions);
  assert.deepEqual([own("notes.publish"), own("goals.attach")], ["present", "unknown"]);
  const directory = presentationCatalog(ownActions, true);
  assert.deepEqual([directory("notes.publish"), directory("goals.attach")], ["present", "absent"]);
  assert.deepEqual(validatePresentationDeclaration({ plugin_uuid: DECLARATION_PLUGIN_ID, ui: DECLARATION_UI, actions: ownActions, presentation: declaration }, directory),
    ["presentation.objects[0].actions[1].ref goals.attach is not in the action directory"]);
});

test("SSC-18 (runtime half): the starts an overview returns only pick among the declared ones, each once", () => {
  const summary = { literal: "三篇草稿" };
  assert.deepEqual(presentationOverviewProblems(declaration.overview, { summary, subjects: [note], start: [ownStart] }), []);
  assert.deepEqual(presentationOverviewProblems(declaration.overview, { summary, subjects: [], start: [] }), []);
  assert.deepEqual(presentationOverviewProblems(declaration.overview, { revision: "", summary, subjects: [], start: [] }), ["revision is empty: leave it out when there is none"]);
  assert.deepEqual(presentationOverviewProblems(declaration.overview, { summary, subjects: [], start: [ownStart, { capability_id: "notes.publish" }, ownStart] }),
    ["start[1] notes.publish is not in the declared overview.start", "start[2] notes.create is repeated"]);
  assert.deepEqual(presentationOverviewProblems({ capability_id: "notes.presentation.overview" }, { summary, subjects: [], start: [ownStart] }),
    ["start[0] notes.create is not in the declared overview.start"]);
  // POLISH-78: an outline reads top to bottom, each object once, and never counts past its total.
  const title = { key: "notes.overview.outline" }, child = { subject: { kind: "note", id: "n2" }, depth: 1 } as const;
  const tree = (nodes: unknown[]) => presentationOverviewProblems(declaration.overview, { summary, subjects: [], start: [], outline: { title, nodes } } as never);
  assert.deepEqual(tree([{ subject: note, depth: 0, progress: { done: 1, total: 2 } }, child]), []);
  assert.deepEqual(tree([child]), ["outline.nodes[0] is a child item with no parent before it"]);
  assert.deepEqual(tree([{ subject: note, depth: 0 }, { subject: note, depth: 1 }]), ["outline.nodes[1] is repeated"]);
  assert.deepEqual(tree([{ subject: note, depth: 0, progress: { done: 3, total: 2 } }]), ["outline.nodes[0] has a done count larger than its total"]);
});

test("SSC-13 (code half): an answer whose stale item has no read_at, or that says more than was asked, has a problem the page shows as unreadable", () => {
  const asked = { subjects: [note, { kind: "note", id: "n2" }], fields: ["title"] };
  assert.deepEqual(presentationValuesProblems(asked, { items: [{ subject: note, revision: "r1", state: "stale", values: { title: "周报" }, read_at: "2026-11-08T09:00:00.000Z" },
    { subject: { kind: "note", id: "n2" }, revision: "r2", state: "forbidden" }] }), []);
  assert.deepEqual(presentationValuesProblems(asked, { items: [
    { subject: note, revision: "r1", state: "stale", values: { title: "周报" } },
    { subject: { kind: "note", id: "n2" }, revision: "r2", state: "deleted", values: { title: "删掉的" } },
    { subject: note, revision: "r1", state: "ok", values: { title: "周报", body: "正文" } },
    { subject: { kind: "note", id: "n9" }, revision: "r9", state: "ok" },
  ] }), ["items[0] is stale, so it needs read_at", "items[1] is deleted, so it can only give the state", "items[2] answers the same object twice", "items[2] gives fields that were not asked for", "items[3] is not an object that was asked about"]);
});

// What a person reads, checked with batch 14's text tools (a-section §2.3, §2.4). These need T4's `/ui` (`textRefProblems`,
// `tryOwnedTextRef`, `say`, `installTextForTest`): they compile once batch 14 is in.
const owned = (ref: unknown) => withObject({ fields: [{ key: "title", role: "title", label: ref }, ...noteObject.fields.slice(1)] });

test("SSC-06 (words): a label or note is a key of the plugin's own words or common., never a literal; a wrong one is refused saying where", () => {
  assert.equal(presenting(owned({ key: "common.title" })), "");
  assert.match(presenting(owned({ literal: "标题" })), /^presentation\.objects\[0\]\.fields\[0\]\.label: /u);
  assert.match(presenting(owned({ key: "declaration-rules.note.title", literal: "标题" })), /^presentation\.objects\[0\]\.fields\[0\]\.label: /u);
  assert.equal(presenting(owned({ key: "goals.note.title" })), "The key of presentation.objects[0].fields[0].label must use this plugin's own text prefix or the platform's shared common.");
  assert.match(presenting(withOverview({ note: { literal: "同步来的资料不算你接下的工作" } })), /^presentation\.overview\.note: /u);
  assert.equal(presenting(withOverview({ note: { key: "feed.overview.note" } })), "The key of presentation.overview.note must use this plugin's own text prefix or the platform's shared common.");
});

test("SSC-10 (words): every word on a composed surface is bound to its owner, or the choice is malformed and the candidates are shown", () => {
  const candidates = description([{ kind: "attention", state: "ok", items: [] }]);
  const group = { kind: "attention", state: "ok", items: [] };
  for (const [what, value] of [
    ["a title without its owner", { ...candidates, groups: [{ ...group, title: { key: "notes.surface.title" } }] }],
    ["a reason with both a key and a literal", { ...candidates, reason: { owner: "notes", key: "notes.surface.why", literal: "因为" } }],
  ] as const) assert.throws(() => assertSurfaceDescription(value, candidates), code("actions.output_invalid"), what);
  // The hidden-above label is the candidates' (the value's does not count), so it is checked there: the service's self-check refuses one without its owner.
  const unbound = description([{ ...group, hidden_above: { count: 2, label: { key: "common.surface.hidden-above" } } }]);
  assert.throws(() => assertSurfaceDescription(unbound, unbound), code("actions.output_invalid"), "a hidden-above label without its owner");
  assert.deepEqual(assertSurfaceDescription({ ...candidates, reason: { literal: "按你上次的调整排" } }, candidates).description.reason, { literal: "按你上次的调整排" });
});

test("presentationText: one line per text line from the owner's values, its words bound to the owner without throwing; stale values say so", () => {
  const messages = { "declaration-rules.note.title": "标题", "declaration-rules.note.edited": "改了正文", "declaration-rules.note.kept": "留着", "declaration-rules.note.draft": "草稿" };
  const revoke = installTextForTest({ locale: "zh", packs: [
    shippedPagePack("workbench", "zh"), shippedPagePack("workbench", "en"), shippedPagePack("workbench", "ja"),
    { format_version: 1, owner: DECLARATION_PLUGIN_ID, locale: "zh", messages },
    { format_version: 1, owner: DECLARATION_PLUGIN_ID, locale: "en", messages: { "declaration-rules.note.title": "Title", "declaration-rules.note.edited": "Edited", "declaration-rules.note.kept": "Keep" } },
  ], owners: [DECLARATION_TEXT_OWNER] });
  try {
    const object: OwnedPresentationObject = { ...noteObject, owner: DECLARATION_PLUGIN_ID, owner_prefix: DECLARATION_TEXT_PREFIX,
      fields: [...noteObject.fields, { key: "activity", role: "activity" }, { key: "call", role: "judgment" }] as OwnedPresentationObject["fields"],
      text: { lines: ["title", "state", "activity", "call", "summary"] } } as OwnedPresentationObject;
    const values = { title: "周报", state: "draft", activity: { key: "declaration-rules.note.edited" }, call: { label: { key: "declaration-rules.note.kept" }, reason: { literal: "下周还要用" } } };
    const item: PresentationValueItem = { subject: note, revision: "r1", state: "ok", values };
    assert.equal(presentationText(object, item, "zh-CN"), "标题：周报\ndraft\n改了正文\n留着（下周还要用）");
    assert.equal(presentationText(object, { ...item, values: { ...values, title: "Paper", call: { ...values.call, reason: { literal: "OK" } } } }, "en"), "Title: Paper\ndraft\nEdited\nKeep(OK)");
    const unavailable = say.text({ owner: "workbench", key: "common.text.unavailable" }, { locale: "zh-CN" });
    const forged = presentationText(object, { ...item, values: { ...values, activity: { key: "goals.note.edited" } } }, "zh-CN");
    assert.equal(forged.split("\n")[2], unavailable, "a word under another owner's prefix shows as unavailable, never as that owner's");
    const stale = presentationText(object, { ...item, state: "stale", read_at: "2026-11-08T09:00:00.000Z" }, "zh-CN").split("\n");
    assert.deepEqual([stale.length, stale.slice(1)], [5, ["标题：周报", "draft", "改了正文", "留着（下周还要用）"]]);
    const named = { ...object, status: { field: "state", map: { draft: { ring: "draft", label: { key: "declaration-rules.note.draft" } } } } } as OwnedPresentationObject;
    assert.equal(presentationText(named, item, "zh-CN").split("\n")[1], "草稿", "a state with the owner's own word reads as that word");
    assert.equal(presentationText(named, { ...item, values: { ...values, state: "published" } }, "zh-CN").split("\n")[1], "published", "a state without one keeps its value");
    assert.equal(presentationText(object, { subject: note, revision: "r1", state: "forbidden" }, null), "");
    assert.equal(presentationText(object, { subject: note, revision: "r1", state: "deleted" }, null), "");
  } finally {
    revoke();
  }
});

test("a form the object does not declare steps down to the next simpler one it does; with none left the platform draws its fallback", () => {
  const object: PresentationObject = {
    kind: "note",
    fields: [{ key: "title", role: "title" }, { key: "state", role: "status" }, { key: "summary", role: "summary" }],
    status: { field: "state", map: { draft: { ring: "draft", attention: "needs_acceptance" }, done: { ring: "done" } } },
    forms: { chip: { fields: ["title"] }, card: { fields: ["title", "summary", "state"] } },
  };
  assert.deepEqual(presentationFormFields(object, "chip"), { form: "chip", fields: ["title", "state"] });
  assert.deepEqual(presentationFormFields(object, "row"), { form: "chip", fields: ["title", "state"] });
  assert.deepEqual(presentationFormFields(object, "card"), { form: "card", fields: ["title", "summary", "state"] });
  assert.deepEqual(presentationFormFields(object, "peek"), { form: "card", fields: ["title", "summary", "state"] });
  const withoutStatus: PresentationObject = { kind: "note", fields: [{ key: "title", role: "title" }], forms: { card: { fields: ["title"] } } };
  assert.equal(presentationFormFields(withoutStatus, "row"), null);
  assert.deepEqual(presentationFormFields(withoutStatus, "peek"), { form: "card", fields: ["title"] });
});

const composeRequest = (slot: Record<string, unknown>) => ({ slot, subjects: [note] });
const item = { subject: note, owner_plugin_id: "notes", form: "row", state: "ok", fields: [{ key: "title", role: "title" }],
  actions: [{ ref: "notes.publish", provider_id: "notes", primary: true, prepared_input: { note_id: "id" }, consequence: ["external"] }, { ref: "open", primary: false }] };
const description = (groups: unknown[]): SurfaceDescription => ({ composed_by: "rules", revision: "d1", corrections_revision: "0", groups } as SurfaceDescription);
const otherNote = { ...item, subject: { kind: "note", id: "n2" }, actions: [{ ref: "open", primary: true }] };
const todo = { ...item, subject: { kind: "todo", id: "t1" }, owner_plugin_id: builtinPluginUuid("todo"), actions: [] };
const notesGroup = { kind: "plugin", owner_plugin_id: "notes", state: "ok", items: [item, otherNote] };
const attentionGroup = { kind: "attention", state: "ok", items: [todo] };

test("surfaces.compose@1: a plugin-slot names the plugin and its slot and no other place does; the first slice answers the person and plugins", async () => {
  const { compose, correct } = surfaceCompositionActions;
  assert.deepEqual(inspectActionDeclarations([compose, correct], undefined), []);
  assert.deepEqual([compose.operation, compose.action.scheduling, compose.action.audiences, correct.operation, correct.action.audiences, correct.action.effect],
    ["query", "concurrent", ["user", "plugin"], "command", ["user"], "local_write"]);
  const service = serving(SURFACES_PROVIDER_ID, [compose], [answering(compose, () => description([]))]);
  const ask = (input: unknown, audience: ActionCallContext["audience"] = "user") => service.invoke(context(audience), reference(compose), input);
  await ask(composeRequest({ kind: "plugin-slot", plugin_id: builtinPluginUuid("goals"), slot_id: "goals.detail.evidence" }));
  await ask(composeRequest({ kind: "conversation" }), "plugin");
  await ask({ ...composeRequest({ kind: "conversation" }), delivery_subjects: [note], expanded: true });
  await ask({ ...composeRequest({ kind: "discussion" }), expanded: true });
  await ask({ slot: { kind: "attention" }, task: "reviewing" });
  // A caller named in the input is dropped before the service: the answer is the one for the caller the Host passed.
  assert.deepEqual(await ask({ slot: { kind: "home" }, actor_id: "someone-else" }), await ask({ slot: { kind: "home" } }));
  for (const [what, input] of [
    ["a plugin-slot without its slot", composeRequest({ kind: "plugin-slot", plugin_id: builtinPluginUuid("goals") })],
    ["the old name of the place", composeRequest({ kind: "plugin-mount", plugin_id: builtinPluginUuid("goals"), slot_id: "goals.detail.evidence" })],
    ["the old name of the slot", composeRequest({ kind: "plugin-slot", plugin_id: builtinPluginUuid("goals"), mount_id: "goals.detail.evidence" })],
    ["a conversation naming a plugin", composeRequest({ kind: "conversation", plugin_id: builtinPluginUuid("goals") })],
    ["an unknown place", composeRequest({ kind: "page" })],
    ["an unknown task", { slot: { kind: "home" }, task: "playing" }],
    ["deliveries in a discussion", { ...composeRequest({ kind: "discussion" }), delivery_subjects: [note] }],
    ["deliveries without a requested list", { slot: { kind: "conversation" }, delivery_subjects: [note] }],
    ["a repeated delivery", { ...composeRequest({ kind: "conversation" }), delivery_subjects: [note, { id: note.id, kind: note.kind }] }],
    ["expanding a plugin slot", { ...composeRequest({ kind: "plugin-slot", plugin_id: "notes", slot_id: "notes.own" }), expanded: true }],
    ["a false expansion flag", { ...composeRequest({ kind: "discussion" }), expanded: false }],
  ] as const) await assert.rejects(ask(input), code("actions.input_invalid"), what);
  for (const audience of ["agent", "mcp", "workflow"] as const) await assert.rejects(ask({ slot: { kind: "home" } }, audience), code("actions.forbidden"), audience);
});

test("SSC-07 (contract half): a composed description holds references and forms (the service writes no field value); a merge names only a platform relation type", async () => {
  const { compose } = surfaceCompositionActions;
  let answer: unknown;
  const service = serving(SURFACES_PROVIDER_ID, [compose], [answering(compose, () => answer)]);
  const ask = () => service.invoke(context("user"), reference(compose), { slot: { kind: "attention" } });
  const title = { owner: "workbench", key: "common.surface.attention" };
  const merged = [{ subject: { kind: "todo", id: "t1" }, owner_plugin_id: builtinPluginUuid("todo"), relation: CONTEXT_RELATION_TYPES.created_from }];
  answer = description([{ kind: "attention", state: "ok", title, items: [{ ...item, merged }],
    hidden_above: { count: 2, label: { owner: "workbench", key: "common.surface.hidden-above", args: [{ name: "count", kind: "number", number: 2 }] } } }]);
  assert.deepEqual(await ask(), answer);
  answer = { ...description([]), reason: { literal: "按你上次的调整排" } };
  await ask();
  const refused: ReadonlyArray<readonly [string, unknown]> = [
    ["a prepared value instead of a field reference", description([{ kind: "attention", state: "ok", items: [{ ...item, actions: [{ ref: "notes.publish", provider_id: "notes", primary: true, prepared_input: { note_id: 7 } }] }] }])],
    ["a directory action without its provider", description([{ ...notesGroup, items: [{ ...item, actions: [{ ref: "notes.publish", primary: true }] }] }])],
    ["a generic operation with a provider", description([{ ...notesGroup, items: [{ ...item, actions: [{ ref: "open", provider_id: "notes", primary: true }] }] }])],
    ["an old timestamp on a current item", description([{ ...notesGroup, items: [{ ...item, read_at: "2026-11-08T09:00:00.000Z" }] }])],
    ["a relation type outside the table", description([{ kind: "attention", state: "ok", items: [{ ...item, merged: [{ ...merged[0], relation: "placement.used_in" }] }] }])],
    ["an unknown consequence", description([{ kind: "attention", state: "ok", items: [{ ...item, actions: [{ ref: "open", primary: false, consequence: ["slow"] }] }] }])],
    ["an unknown form", description([{ kind: "attention", state: "ok", items: [{ ...item, form: "page" }] }])],
    ["no corrections revision", { composed_by: "rules", revision: "d1", groups: [] }],
  ];
  for (const [what, value] of refused) {
    answer = value;
    assert.deepEqual(await ask(), value, what);
    assert.ok((service.settled.at(-1)?.output_mismatch?.length ?? 0) > 0, what);
  }
  // The description is the service's own answer and not closed (W1-b): a value it never writes beside a field reference is only data.
  answer = description([{ kind: "attention", state: "ok", items: [{ ...item, values: { title: "周报" } }] }]);
  assert.deepEqual(await ask(), answer);
});

test("a group leaves out only disabled plugins: the person's description may say how many and whose, a plugin's only that some were left out", async () => {
  const { compose } = surfaceCompositionActions;
  let answer: unknown;
  const service = serving(SURFACES_PROVIDER_ID, [compose], [answering(compose, () => answer)]);
  const ask = (audience: ActionCallContext["audience"]) => service.invoke(context(audience), reference(compose), { slot: { kind: "attention" } });
  // What each audience is given is the service's to decide (batch 15 S-1); the contract carries both shapes and nothing else.
  answer = description([{ kind: "attention", state: "ok", items: [], excluded: [{ reason: "disabled", count: 3, owner_plugin_id: builtinPluginUuid("inbox") }] }]);
  assert.deepEqual(await ask("user"), answer);
  answer = description([{ kind: "attention", state: "ok", items: [], excluded: [{ reason: "disabled" }] }]);
  assert.deepEqual(await ask("plugin"), answer);
  // The service writes nothing else about a left-out plugin; its answer is not closed (W1-b), so a field it never writes is only data.
  answer = description([{ kind: "attention", state: "ok", items: [], excluded: [{ reason: "disabled", title: "Inbox" }] }]);
  assert.deepEqual(await ask("user"), answer);
  for (const [what, excluded] of [
    ["forbidden, which would tell what the caller cannot see", { reason: "forbidden", count: 1 }],
    ["a count of none", { reason: "disabled", count: 0 }],
  ] as const) {
    answer = description([{ kind: "attention", state: "ok", items: [], excluded: [excluded] }]);
    assert.deepEqual(await ask("user"), answer, what);
    assert.ok((service.settled.at(-1)?.output_mismatch?.length ?? 0) > 0, what);
  }
});

test("SSC-10: the assistant's choice keeps only what the candidates have, records what it dropped, and shows the candidates when it is malformed", () => {
  const candidates = description([notesGroup, attentionGroup]);
  assert.deepEqual(assertSurfaceDescription(candidates, candidates), { description: candidates, dropped: [] });
  const chosen = { ...candidates, composed_by: "assistant", revision: "a1", reason: { owner: "workbench", key: "common.surface.reason" }, groups: [
    // The assistant may order the groups, and pick and order the items of each among that group's candidates.
    attentionGroup,
    { ...notesGroup, items: [
      // It may say which actions and which one leads; the prepared input and the consequences stay the candidate's.
      { ...item, actions: [{ ref: "notes.publish", provider_id: "notes", primary: false, prepared_input: { note_id: "summary" } }, { ref: "notes.delete", provider_id: "notes", primary: true }] },
      { ...item, subject: { kind: "note", id: "n9" } },
      { ...otherNote, form: "card" },
    ] },
  ] };
  const checked = assertSurfaceDescription(chosen, candidates);
  assert.deepEqual(checked.description, { ...chosen, groups: [attentionGroup, { ...notesGroup, items: [{ ...item, actions: [{ ...item.actions[0], primary: false }] }] }] });
  assert.deepEqual(checked.dropped, [{ subject: note, action: "notes.delete" }, { subject: { kind: "note", id: "n9" } }, { subject: { kind: "note", id: "n2" } }]);
  const malformed: ReadonlyArray<readonly [string, unknown]> = [
    ["a group the candidates do not have", { ...chosen, groups: [{ kind: "continue", state: "ok", items: [] }] }],
    ["an owner on an attention group", { ...chosen, groups: [{ ...attentionGroup, owner_plugin_id: builtinPluginUuid("todo") }] }],
    ["a plugin group without its owner", { ...chosen, groups: [{ kind: "plugin", state: "ok", items: [] }] }],
    ["another plugin's group", { ...chosen, groups: [{ ...notesGroup, owner_plugin_id: builtinPluginUuid("todo"), items: [] }] }],
    ["one group twice", { ...chosen, groups: [attentionGroup, { ...attentionGroup, items: [] }] }],
    ["two primary actions", { ...chosen, groups: [{ ...notesGroup, items: [{ ...item, actions: item.actions.map(action => ({ ...action, primary: true })) }] }] }],
    ["one object twice", { ...chosen, groups: [{ ...attentionGroup, items: [todo, todo] }] }],
    ["another corrections revision", { ...chosen, corrections_revision: "7" }],
    ["a key outside the contract", { ...chosen, values: {} }],
  ];
  for (const [what, value] of malformed) assert.throws(() => assertSurfaceDescription(value, candidates), code("actions.output_invalid"), what);
  // What the composition service does with it (batch 15 S-1): a malformed choice shows the candidates instead.
  const shown = (value: unknown) => {
    try {
      return assertSurfaceDescription(value, candidates).description;
    } catch (error) {
      if (error instanceof ActionError && error.code === "actions.output_invalid") return candidates;
      throw error;
    }
  };
  assert.equal(shown(malformed[0]?.[1]), candidates);
});

test("SCS-14 SCS-15 the assistant cannot redirect a provider, rewrite a notice or change the folded count", () => {
  const notices = [{ reason: { owner: "notes", key: "notes.locked" }, next: { ref: "notes.read", provider_id: "notes", primary: false } }];
  const candidate = { ...item, notices };
  const group = { ...notesGroup, overflow: { count: 2 }, items: [candidate] };
  const candidates = description([group]);
  const [publish] = item.actions;
  const forged = { ...candidates, groups: [{ ...group, overflow: { count: 7 }, items: [{ ...candidate,
    actions: [{ ...publish, provider_id: "another" }], notices: [{ reason: { owner: "another", key: "another.fake" } }],
  }] }] };
  const checked = assertSurfaceDescription(forged, candidates);
  assert.deepEqual(checked.description.groups, [{ ...group, items: [{ ...candidate, actions: [] }] }]);
  assert.deepEqual(checked.dropped, [{ subject: note, action: "notes.publish" }]);
  const self = description([{ ...group, items: [{ ...candidate, actions: [publish, { ...publish, provider_id: "another", primary: false }] }] }]);
  assert.deepEqual(assertSurfaceDescription(self, self).dropped, []);
});

test("SSC-10 (IUI-05): a group's facts are the candidates'; the value's state, read_at, excluded and hidden_above do not take effect", () => {
  const candidates = description([attentionGroup]);
  const forged = { ...attentionGroup, state: "stale", read_at: "2026-11-08T09:00:00.000Z", excluded: [{ reason: "disabled", count: 3, owner_plugin_id: builtinPluginUuid("todo") }],
    hidden_above: { count: 9, label: { owner: "workbench", key: "common.surface.hidden-above" } } };
  assert.deepEqual(assertSurfaceDescription({ ...candidates, groups: [forged] }, candidates).description.groups, [attentionGroup], "the assistant cannot say a value is old, or that something was left out");
  const held = description([{ ...attentionGroup, state: "stale", read_at: "2026-11-08T09:00:00.000Z", excluded: [{ reason: "disabled" }],
    hidden_above: { count: 2, label: { owner: "workbench", key: "common.surface.hidden-above" } } }]);
  assert.deepEqual(assertSurfaceDescription({ ...held, groups: [attentionGroup] }, held).description.groups, held.groups, "nor leave out what the service says");
  // The group rules hold on the candidates themselves, so the service's self-check (the candidates as the value) refuses a misplaced state.
  const wrong: ReadonlyArray<readonly [string, unknown]> = [
    ["disabled outside a plugin group", { ...attentionGroup, state: "disabled" }],
    ["undeclared outside a plugin group", { ...attentionGroup, state: "undeclared" }],
    ["an owner on an attention group", { ...attentionGroup, owner_plugin_id: builtinPluginUuid("todo") }],
    ["a plugin group without its owner", { ...attentionGroup, kind: "plugin" }],
    ["a plugin group holding another plugin's item", { ...attentionGroup, kind: "plugin", owner_plugin_id: "notes" }],
    ["stale without read_at", { ...attentionGroup, state: "stale" }],
    ["read_at on a group that is not stale", { ...attentionGroup, read_at: "2026-11-08T09:00:00.000Z" }],
  ];
  for (const [what, group] of wrong) {
    const composed = description([group]);
    assert.throws(() => assertSurfaceDescription(composed, composed), code("actions.output_invalid"), what);
  }
});

test("SSC-10 (IUI-05): an object stays only in the group its candidate is in; put in another, the attention group among them, it is dropped and recorded", () => {
  const candidates = description([notesGroup, attentionGroup]);
  const checked = assertSurfaceDescription({ ...candidates, groups: [{ ...attentionGroup, items: [item] }, { ...notesGroup, items: [todo, otherNote] }] }, candidates);
  assert.deepEqual(checked.description.groups, [{ ...attentionGroup, items: [] }, { ...notesGroup, items: [otherNote] }],
    "a note is not waiting for you because the assistant put it there, and Notes' group holds only Notes' things");
  assert.deepEqual(checked.dropped, [{ subject: note }, { subject: todo.subject }]);
});

test("IUI-06 surfaces.correct@1 commits from the corrections revision: only the person can set a form, remove, pin or reset", async () => {
  const { correct } = surfaceCompositionActions;
  const service = serving(SURFACES_PROVIDER_ID, [correct], [answering(correct, () => ({ corrections_revision: "1" }))]);
  const ask = (input: Record<string, unknown>, audience: ActionCallContext["audience"] = "user") => service.invoke(context(audience), reference(correct), { slot: { kind: "attention" }, expected_revision: "0", ...input });
  assert.deepEqual(await ask({ correction: "form", form: "card" }), { corrections_revision: "1" });
  await ask({ correction: "form", form: "chip", subject: note });
  await ask({ correction: "remove", subject: note });
  await ask({ correction: "pin", subject: note, position: 0 });
  await ask({ correction: "reset", subject: note });
  await ask({ correction: "reset" });
  for (const [what, input] of [
    ["a form correction without its form", { correction: "form" }],
    ["a form correction with a position", { correction: "form", form: "card", position: 1 }],
    ["a removal of the whole place", { correction: "remove" }],
    ["a removal with a form", { correction: "remove", subject: note, form: "row" }],
    ["a pin without its position", { correction: "pin", subject: note }],
    ["a pin with a negative position", { correction: "pin", subject: note, position: -1 }],
    ["a reset with a form", { correction: "reset", form: "row" }],
    ["a reset with a position", { correction: "reset", subject: note, position: 0 }],
    ["an unknown correction", { correction: "hide", subject: note }],
  ] as const) await assert.rejects(ask(input), code("actions.input_invalid"), what);
  assert.deepEqual(await service.invoke(context("user"), reference(correct), { slot: { kind: "attention" }, correction: "remove", subject: note }), { corrections_revision: "1" }, "expected_revision is optional for local corrections (Decision 70)");
  await assert.rejects(ask({ correction: "remove", subject: note }, "plugin"), code("actions.forbidden"), "a plugin does not rearrange the person's layout");
});

test("the platform relation types keep placement's own names and add created_from", () => {
  assert.deepEqual(CONTEXT_RELATION_TYPES, { copied_from: "placement.copied_from", derived_from: "placement.derived_from", created_from: "created_from" });
});

test("SLIM-20-L1s direct overview binding rejects invalid page sizes before invoking the owner", async () => {
  let reads = 0;
  const binding = bindPresentationOverviewHandler(overview, 2, () => {
    reads++;
    return { subjects: [note], summary: { key: "notes.summary" }, start: [] };
  });
  const caller = { ...context("user"), beforeEffect: async () => {} };
  for (const page_size of [0, -1, 0.5, Infinity, NaN, null, "2"]) {
    await assert.rejects(async () => binding.handle(caller, { page_size }), { code: "actions.input_invalid" });
  }
  assert.equal(reads, 0);
  assert.deepEqual(await binding.handle(caller, { page_size: 1 }), { summary: { key: "notes.summary" }, start: [], items: [note], next_cursor: null });
});

test("an overview is read as far as its reader has a place for, and says how many there are in all", async () => {
  const subjects = Array.from({ length: 7 }, (_, at) => ({ kind: "note", id: "n" + at })), asked: unknown[] = [];
  const binding = bindPresentationOverviewHandler(overview, 3, () => ({ subjects, summary: { key: "notes.summary" }, start: [] }));
  const caller = { ...context("user"), beforeEffect: async () => {} };
  const read = async (request: object) => { asked.push(request); return await binding.handle(caller, request) as PresentationOverviewPage; };
  const signal = new AbortController().signal;
  const some = await readPresentationOverview(read, signal, 4);
  assert.deepEqual([some.subjects.map(row => row.id), some.total, asked], [["n0", "n1", "n2", "n3"], 7, [{ page_size: 4 }]], "one page, and the count of all");
  const all = await readPresentationOverview(read, signal);
  assert.deepEqual([all.subjects.length, all.total], [7, undefined]);
  assert.equal((await readPresentationOverview(read, signal, 7)).total, undefined, "nothing is left over");
  // An owner that pages by itself: smaller pages are read on, and where it does not say how many there are, everything is read.
  const own = (total?: number) => async ({ cursor }: { cursor?: string | null }) => {
    const at = Number(cursor ?? 0);
    return { summary: { key: "notes.summary" }, start: [], items: subjects.slice(at, at + 2), next_cursor: at + 2 < subjects.length ? String(at + 2) : null, ...(total === undefined ? {} : { total }) };
  };
  assert.deepEqual([(await readPresentationOverview(own(7), signal, 3)).subjects.length, (await readPresentationOverview(own(), signal, 3)).subjects.length], [4, 7]);
});

test("SLIM-20-L1s cancel stops a sequence of distinct page cursors and discards a page cancelled during its read", async () => {
  const stop = new AbortController(), reason = new Error("surface closed");
  let reads = 0;
  const request = async () => {
    reads++;
    if (reads === 2) setImmediate(() => stop.abort(reason));
    assert.ok(reads < 8, "an event-loop turn must deliver the queued cancellation");
    return { items: [], next_cursor: String(reads) };
  };
  await assert.rejects(collectPages(request, stop.signal), error => error === reason);
  assert.equal(reads, 2);
  await assert.rejects(collectPages(request, stop.signal), error => error === reason);
  assert.equal(reads, 2);
  const pending = new AbortController();
  let release!: (page: { items: string[]; next_cursor: null }) => void;
  const blocked = collectPages(() => new Promise<{ items: string[]; next_cursor: null }>(resolve => { release = resolve; }), pending.signal);
  pending.abort(reason);
  try { await assert.rejects(blocked, error => error === reason); }
  finally { release({ items: [], next_cursor: null }); }
  const late = new AbortController();
  await assert.rejects(collectPages(async () => { late.abort(reason); return { items: ["late"], next_cursor: null }; }, late.signal), error => error === reason);
});

test("SLIM-20-L1-ci a completed page read leaves its provider usable and caller and provider cancellation retain their own reasons", async () => {
  const service = new ActionService();
  const action = definePresentationValuesAction("notes.values", ["note"], "Notes", []);
  const start = Promise.withResolvers<void>(), release = Promise.withResolvers<{ items: never[]; next_cursor: null }>();
  let block = false, callerSignal: AbortSignal | undefined;
  const dispose = service.registerProvider({ provider: { provider_id: "notes", title: "Notes", kind: "system", project_id: "p" }, definitions: [action],
    handlers: [{ ...action, handle: async caller => {
      callerSignal = caller.signal;
      assert.ok(caller.execution_signal);
      const items = await collectPages(async () => {
        if (block) { start.resolve(); return release.promise; }
        return { items: [], next_cursor: null };
      }, caller.execution_signal);
      return { items };
    } }] });
  const ask = (signal?: AbortSignal) => service.invoke({ ...context("user"), signal }, reference(action), { subjects: [{ kind: "note", id: "n" }], fields: ["title"] });
  const person = new AbortController(), reason = new Error("closed");
  try {
    assert.deepEqual(await ask(), { items: [] });
    assert.equal(callerSignal, undefined);
    assert.deepEqual(await ask(person.signal), { items: [] });
    assert.equal(callerSignal, person.signal);
    person.abort(reason);
    await assert.rejects(ask(person.signal), error => error === reason);
    assert.deepEqual(await ask(), { items: [] });
    block = true;
    const activeCaller = new AbortController(), reading = ask(activeCaller.signal);
    await start.promise;
    dispose();
    await assert.rejects(reading, { code: "actions.provider_changed" });
    assert.equal(activeCaller.signal.aborted, false);
  } finally { release.resolve({ items: [], next_cursor: null }); dispose(); }
});
