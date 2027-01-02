import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { ActionError, defineWorkExecutorActions, WORK_EXECUTOR_ROLES } from "@molis-ai/molis-work-contracts/platform/actions";
// Characterisation of the declaration rules a Manifest is held to (W3-03 PR-0). The rules moved out of the contracts
// package into the plugin SDK and the two longest were split by declaration segment (B1, B2); what an author is told, word
// for word and in the order the checks run, came out the same. Every expected value was read off the rule it describes,
// then confirmed against the code as it stood before the move, and is written out in full on purpose: a check that is
// dropped, reworded or reordered fails here, not somewhere downstream.
import assert from "node:assert/strict";
import test from "node:test";
import { CONTENT_ADOPTION_RESULT_SCHEMA, CONTENT_ADOPTION_REVERT_INPUT_SCHEMA, CONTENT_ADOPTION_REVERT_RESULT_SCHEMA, CONTENT_OFFER_INPUT_SCHEMA, contentOfferOutputSchema, contentAdoptionInputSchema, contentAdoptionReadInputSchema,
  contentAdoptionReadOutputSchema } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { JsonSchema } from "@molis-ai/molis-work-contracts/platform/json";
import {
  DUE_REMINDERS_INPUT_TYPE, FILE_ENTRIES_INPUT_TYPE, FRAGMENT_OFFERS_INPUT_TYPE, WORK_EVENTS_INPUT_TYPE, PLACEMENT_MOVE_INPUT_TYPE,
  SEARCH_ENTRIES_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_TYPE, SUBJECT_REFERENCE_TYPE, WORKFLOW_CONTENT_SCHEMAS,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { defineArtifactPreviewAction, inspectActionDeclarations, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import type { DatabaseSync } from "node:sqlite";
import type { PluginDeclarationProblem } from "@molis-ai/molis-work-contracts/platform/plugin";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import "./fixtures/host-provisions.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { inspectPluginHomeSchema } from "@molis-ai/molis-work-plugin-runtime";
import { describeSqliteSchema, listSqliteObjects, openHomeSqliteFile } from "@molis-ai/molis-work-storage";
import { DECLARATION_PLUGIN_ID, declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";

const KEY = "example.read";
const SEPARATOR = "；";

type Part = Record<string, unknown>;

/** A query action that satisfies every rule; `over` replaces fields of its `action`, `top` those of the definition. */
function defined(over: Part = {}, top: Part = {}): Part {
  return {
    capability_id: "example.read", operation: "query",
    action: { title: "Read", description: "Reads one thing", kind: "query", effect: "read", scope: "project", permissions: [], subject_kinds: [],
      audiences: ["user"], input_schema: { type: "object" }, ...over },
    ...top,
  };
}

/** A judgment use that satisfies every rule. */
function use(over: Part = {}): Part {
  return { use_id: "example.review", title: "Review", description: "Review the note", trigger: "Note submitted", subject_kinds: [],
    options: [{ key: "keep", title: "Keep" }, { key: "skip", title: "Skip" }], ...over };
}
const useRule = (over: Part = {}): Part => ({ function_key: "example_review", name: "Review", instructions: "Review it", subject_kinds: [],
  options: [{ key: "keep", description: "Keep it" }, { key: "skip", description: "Skip it" }], ...over });
const noOptions = "Judgment use example.review requires two or more worded options, or the subject-offers source", unworded = "Judgment use example.review lacks a title, trigger, description or subject kinds";

// ---- (a) every bundled Manifest -------------------------------------------------------------------------------------

test("every bundled Manifest parses and its action declarations raise no problem", () => {
  const manifests = PAGE_REGISTRATIONS.map(entry => entry.manifest);
  const failures = manifests.flatMap(manifest => {
    const problems = inspectActionDeclarations(manifest.actions, manifest.judgment_uses);
    return problems.length ? [`${manifest.plugin_uuid}: ${problems.join(SEPARATOR)}`] : [];
  });
  assert.deepEqual(failures, []);
  assert.deepEqual(manifests.flatMap(manifest => { const verdict = manifestProblems(manifest); return verdict ? [`${manifest.plugin_uuid}: ${verdict}`] : []; }), []);
  // The sweep means something only while the bundled set exercises every kind of declaration the rules check.
  for (const field of ["actions", "judgment_uses", "agent", "methods", "ports", "events"] as const) {
    assert.ok(manifests.some(manifest => manifest[field] !== undefined && (!Array.isArray(manifest[field]) || manifest[field].length > 0)), `no bundled Manifest declares ${field}`);
  }
});

// ---- (d) the fixture itself carries no problem ----------------------------------------------------------------------

test("the fixture Manifest is clean, so a problem in a case below is the case's own", () => {
  assert.equal(manifestProblems(declarationManifest({})), "");
  assert.equal(manifestProblems(declarationManifest({ actions: [defined()], judgment_uses: [use()] })), "");
});

// ---- (b) actions: one rule, one violation ---------------------------------------------------------------------------

const incomplete = [`Action ${KEY} has incomplete input, output, permission, or display metadata`];
const unmarked = [`Action ${KEY} must declare effect as one of: read | local_write | exec | external_send | destructive`];
const workflowShape = { id: "example-list", title: "Example", icon: "list", protocol: 1, role: "list" };
/** A `receive` as the protocol declares it now (W4-6-01): the current flat input with a required request id. */
const receiveNow = { workflow_content: { ...workflowShape, role: "receive" }, kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "agent", "workflow", "mcp"],
  input_type: "molis.workflow.content.receive.input.v1", output_type: "molis.workflow.content.receive.output.v1",
  input_schema: WORKFLOW_CONTENT_SCHEMAS.receive.input, output_schema: WORKFLOW_CONTENT_SCHEMAS.receive.output };
const oldReceiveInput = { type: "object", required: ["payload", "context"],
  properties: { payload: WORKFLOW_CONTENT_SCHEMAS.read.output, context: { type: "object" } } };
const { request_id: _requestId, ...flatWithoutRequestId } = (WORKFLOW_CONTENT_SCHEMAS.receive.input as { properties: Record<string, unknown> }).properties;

const ACTION_RULES: ReadonlyArray<{ rule: string; actions: unknown; uses?: unknown; expected: string[] }> = [
  { rule: "nothing declared", actions: undefined, expected: [] },
  { rule: "an empty list", actions: [], expected: [] },
  { rule: "a conforming definition", actions: [defined()], expected: [] },
  { rule: "actions is not a list", actions: {}, expected: ["actions must be an array"] },
  { rule: "no identity", actions: [{}], expected: ["Action requires a valid capability_id"] },
  { rule: "a blank capability id", actions: [defined({}, { capability_id: " " })], expected: ["Action requires a valid capability_id"] },
  { rule: "a definition twice", actions: [defined(), defined()], expected: [`Duplicate action: ${KEY}`] },
  { rule: "no action body", actions: [defined({}, { action: 5 })], expected: incomplete },
  { rule: "a blank title", actions: [defined({ title: " " })], expected: incomplete },
  { rule: "no description", actions: [defined({ description: undefined })], expected: incomplete },
  { rule: "an unknown kind", actions: [defined({ kind: "other" })], expected: incomplete },
  { rule: "an unknown scope", actions: [defined({ scope: "global" })], expected: incomplete },
  { rule: "an unknown scheduling", actions: [defined({ scheduling: "serial" })], expected: incomplete },
  { rule: "an unknown authorship", actions: [defined({ authorship: "user" })], expected: incomplete },
  { rule: "permissions that are not strings", actions: [defined({ permissions: [1] })], expected: incomplete },
  { rule: "subject kinds that are not strings", actions: [defined({ subject_kinds: "note" })], expected: incomplete },
  { rule: "no audience", actions: [defined({ audiences: [] })], expected: incomplete },
  { rule: "an unknown audience", actions: [defined({ audiences: ["robot"] })], expected: incomplete },
  // 113 W1-d: the effect is written on the action, one of the five; a missing or unknown one is refused, never guessed from the id.
  { rule: "an unknown effect", actions: [defined({ effect: "danger" })], expected: unmarked },
  { rule: "no effect", actions: [defined({ effect: undefined })], expected: unmarked },
  { rule: "plugin: true", actions: [defined({ plugin: true })], expected: incomplete },
  { rule: "no input schema", actions: [defined({ input_schema: undefined })], expected: incomplete },
  { rule: "an output schema that is not an object", actions: [defined({ output_schema: "x" })], expected: incomplete },
  { rule: "a result use without an owner", actions: [defined({ result_use: { use_id: "example.review" } })], expected: [`Action ${KEY} result_use reference is invalid`] },
  { rule: "a conforming result use", actions: [defined({ result_use: { use_id: "example.review", owner: "7dbf91a7-59c1-407d-97e9-67ad0b76db20" } })], expected: [] },
  { rule: "a result view without a summary", actions: [defined({ result_view: { summary: "" } })], expected: [`Action ${KEY} result_view definition is invalid`] },
  { rule: "a conforming result view", actions: [defined({ result_view: { summary: "Done" } })], expected: [] },
  { rule: "a zero timeout", actions: [defined({ execution: { timeout_ms: 0 } })], expected: [`Action ${KEY} execution policy is invalid`] },
  { rule: "a conforming execution policy", actions: [defined({ execution: { timeout_ms: 1000, cost: "none" } })], expected: [] },
  { rule: "required actions that are not a list", actions: [defined({ required_actions: "x" })], expected: [`Action ${KEY} required_actions dependency is invalid`] },
  { rule: "a required action without a capability id", actions: [defined({ required_actions: [{}] })], expected: [`Action ${KEY} required_actions dependency is invalid`] },
  { rule: "a required action with a blank provider", actions: [defined({ required_actions: [{ capability_id: "other.read", provider_id: " " }] })], expected: [`Action ${KEY} required_actions dependency is invalid`] },
  { rule: "conforming required actions", actions: [defined({ required_actions: [{ capability_id: "other.read", provider_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" }] })], expected: [] },
  { rule: "the subject context type with the wrong schemas", actions: [defined({ input_type: SUBJECT_REFERENCE_TYPE })], expected: [`Action ${KEY} does not satisfy the subject context v1 input/output contract`] },
  { rule: "the subject offers type with the wrong schemas", actions: [defined({ output_type: SUBJECT_OFFERS_OUTPUT_TYPE })], expected: [`Action ${KEY} does not satisfy the subject offers v1 input/output contract`] },
  { rule: "subject offer choices on an action that is not the offers query", actions: [defined({ subject_offer_choices: [] })], expected: [`Action ${KEY} subject_offer_choices must declare unique ids, titles, and same-provider target actions`] },
  { rule: "the home event type with the wrong schemas", actions: [defined({ input_type: WORK_EVENTS_INPUT_TYPE })], expected: [`Action ${KEY} work events query must satisfy the full contract`] },
  { rule: "the due reminder type with the wrong schemas", actions: [defined({ input_type: DUE_REMINDERS_INPUT_TYPE })], expected: [`Action ${KEY} due reminders query must use home scope and satisfy the full contract`] },
  { rule: "a background job with a nonpositive follow-up deadline", actions: [defined({ kind: "operation", effect: "local_write",
    background_job: { status: { capability_id: "jobs.status" }, id: "id", input: "id", state: "status", done: ["done"], failed: ["failed"], deadline_ms: 0 } }, { operation: "command" })],
    expected: [`Action ${KEY} background_job.deadline_ms must be a positive integer in milliseconds`] },
  { rule: "a background job that names nothing", actions: [defined({ background_job: {} })], expected: [`Action ${KEY} background_job must be a command declaring status query, id/input/state paths, and done/failed states`] },
  { rule: "an undo that names nothing", actions: [defined({ undo: {} })], expected: [`Action ${KEY} undo must be a reversible command declaring a same-provider undo capability_id and output paths for its input`] },
  { rule: "a search source declared on a plain action", actions: [defined({ search_source: { kinds: [] } })], expected: [`Action ${KEY} does not satisfy search source protocol v1: it needs canonical input and output, query kind, openness to the local user and an open location for the matching object kind (the icon must come from the platform icon set)`] },
  { rule: "the search entries type with the wrong schemas", actions: [defined({ input_type: SEARCH_ENTRIES_INPUT_TYPE })], expected: [`Action ${KEY} does not satisfy search source protocol v1: it needs canonical input and output, query kind, openness to the local user and an open location for the matching object kind (the icon must come from the platform icon set)`] },
  { rule: "fragment offer choices on a plain action", actions: [defined({ fragment_offer_choices: [{}] })], expected: [`Action ${KEY} does not satisfy the input and output contract of fragment action protocol v1`, `Action ${KEY}: fragment offer choices must have a unique id, a name, an intent, a description and a target action version of this provider`] },
  { rule: "the fragment offers type with the wrong schemas", actions: [defined({ input_type: FRAGMENT_OFFERS_INPUT_TYPE })], expected: [`Action ${KEY} does not satisfy the input and output contract of fragment action protocol v1`, `Action ${KEY}: fragment offer choices must have a unique id, a name, an intent, a description and a target action version of this provider`] },
  { rule: "a file source declared on a plain action", actions: [defined({ file_source: {} })], expected: [`Action ${KEY} does not satisfy file source protocol v1: it needs canonical input and output, query kind, openness to the local user, a declaration matching the role and an open location for the matching file kind`] },
  { rule: "the file entries type with the wrong schemas", actions: [defined({ input_type: FILE_ENTRIES_INPUT_TYPE })], expected: [`Action ${KEY} does not satisfy file source protocol v1: it needs canonical input and output, query kind, openness to the local user, a declaration matching the role and an open location for the matching file kind`] },
  { rule: "the placement type with the wrong schemas", actions: [defined({ input_type: PLACEMENT_MOVE_INPUT_TYPE })], expected: [`Action ${KEY} does not satisfy placement protocol v1: it needs canonical input and output, project scope, operations open only to the local user, and an object kind`] },
  { rule: "a workflow content declaration that is not one", actions: [defined({ workflow_content: {} })], expected: [`Action ${KEY} workflow_content declaration is invalid`] },
  { rule: "a workflow content protocol other than 1", actions: [defined({ workflow_content: { ...workflowShape, protocol: 2 } })], expected: [`Action ${KEY} workflow_content declaration is invalid`] },
  { rule: "workflow content that receives while it is the receiver", actions: [defined({ workflow_content: { ...workflowShape, role: "receive", receives: false } })], expected: [`Action ${KEY} workflow_content declaration is invalid`] },
  { rule: "workflow content that takes only tables", actions: [defined({ ...receiveNow, workflow_content: { ...workflowShape, role: "receive", receives: "table" } }, { operation: "command" })], expected: [] },
  { rule: "workflow content that takes something the platform does not know", actions: [defined({ workflow_content: { ...workflowShape, role: "receive", receives: "pictures" } })], expected: [`Action ${KEY} workflow_content declaration is invalid`] },
  { rule: "workflow content without the station contract", actions: [defined({ workflow_content: workflowShape })], expected: [`Action ${KEY} does not satisfy workflow content protocol list v1 input/output contract`] },
  { rule: "W4-6-01 a receive at the current version", actions: [defined(receiveNow, { operation: "command", version: 1 })], expected: [] },
  { rule: "W4-6-01 a receive whose version moved up on its own", actions: [defined(receiveNow, { operation: "command", version: 3 })], expected: [] },
  { rule: "W4-6-01 a receive naming a retired input type with the current schema", actions: [defined({ ...receiveNow, input_type: "molis.workflow.content.receive.input.v2" }, { operation: "command" })],
    expected: [`Action ${KEY} does not satisfy workflow content protocol receive v1 input contract`] },
  { rule: "W4-6-01 a receive with the old wrapped input shape", actions: [defined({ ...receiveNow, input_type: "molis.workflow.content.receive.input.v1", input_schema: oldReceiveInput }, { operation: "command" })],
    expected: [`Action ${KEY} does not satisfy workflow content protocol receive v1 input contract`] },
  { rule: "W4-6-01 a receive whose flat input has no request id", actions: [defined({ ...receiveNow, input_schema: { ...WORKFLOW_CONTENT_SCHEMAS.receive.input, properties: flatWithoutRequestId, required: ["title", "body"] } }, { operation: "command" })],
    expected: [`Action ${KEY} does not satisfy workflow content protocol receive v1 input contract`] },
  { rule: "W4-6-01 a receive that names the current input type but returns another output", actions: [defined({ ...receiveNow, output_type: "molis.workflow.content.receive.output.v2" }, { operation: "command" })],
    expected: [`Action ${KEY} does not satisfy workflow content protocol receive v1 output contract`] },
  { rule: "a query whose kind is operation", actions: [defined({ kind: "operation" })], expected: [`Action ${KEY} operation does not match kind`] },
  { rule: "a query whose kind is judgment", actions: [defined({ kind: "judgment" })], expected: [`Action ${KEY} operation does not match kind`] },
  { rule: "a navigation whose operation is command", actions: [defined({ kind: "navigation", effect: "local_write" }, { operation: "command" })], expected: [`Action ${KEY} operation does not match kind`] },
  { rule: "124-2 a write that says it searches", actions: [defined({ kind: "operation", effect: "local_write", finds: true }, { operation: "command" })], expected: [`Action ${KEY} finds may only be true, on an action whose effect is read`] },
  { rule: "124-2 a field name that is not a word reference", actions: [defined({ input_schema: { type: "object", properties: { coupon: { type: "string", title_text: "优惠码" } } } })], expected: [`Action ${KEY} input coupon title_text must be a single-line text reference without args`] },
  { rule: "Decision 107 #26 a command claiming effect read", actions: [defined({ kind: "operation", effect: "read" }, { operation: "command" })],
    expected: [`Action ${KEY} cannot declare command with effect "read" (read-only actions must be declared as query)`] },
  { rule: "a conforming judgment use", actions: undefined, uses: [use({ default_rule: useRule() })], expected: [] },
  { rule: "a use answered with subject offers", actions: undefined, uses: [use({ options: undefined, option_source: "subject-offers" })], expected: [] },
  { rule: "an unknown option source", actions: undefined, uses: [use({ options: undefined, option_source: "other" })], expected: [noOptions] },
  { rule: "options beside an option source", actions: undefined, uses: [use({ option_source: "subject-offers" })], expected: [noOptions] },
  { rule: "one option", actions: undefined, uses: [use({ options: [{ key: "keep", title: "Keep" }] })], expected: [noOptions] },
  { rule: "an option without words", actions: undefined, uses: [use({ options: [{ key: "keep", title: "Keep" }, { key: "skip" }] })], expected: [noOptions] },
  { rule: "an option twice", actions: undefined, uses: [use({ options: [{ key: "keep", title: "Keep" }, { key: "keep", title: "Again" }] })], expected: [noOptions] },
  { rule: "a use twice", actions: undefined, uses: [use(), use()], expected: ["Duplicate judgment use: example.review"] },
  { rule: "a use without a title", actions: undefined, uses: [use({ title: " " })], expected: [unworded] },
  { rule: "subject kinds that are not strings", actions: undefined, uses: [use({ subject_kinds: [1] })], expected: [unworded] },
  { rule: "a default rule that answers outside the use", actions: undefined, uses: [use({ default_rule: useRule({ options: [{ key: "keep", description: "Keep it" }, { key: "other", description: "Else" }] }) })],
    expected: ["Judgment use example.review default_rule options must be options of the use"] },
  { rule: "a default rule without instructions", actions: undefined, uses: [use({ default_rule: useRule({ instructions: "" }) })], expected: ["Judgment use example.review default_rule is invalid"] },
  { rule: "uses are not a list", actions: undefined, uses: {}, expected: ["judgment_uses must be an array"] },
  { rule: "no use identity", actions: undefined, uses: [{}], expected: ["Judgment use requires a valid use_id"] },
];

for (const { rule, actions, uses, expected } of ACTION_RULES) {
  test(`action declarations: ${rule}`, () => {
    assert.deepEqual(inspectActionDeclarations(actions, uses), expected);
  });
}

// ---- (c) several violations at once: the order is part of what the author reads --------------------------------------

// Everything one definition can break that does not depend on its input/output type, in the order the checks run.
const MANY_IN_ONE = defined({
  result_use: { use_id: "example.review" },
  result_view: { summary: "" },
  execution: { timeout_ms: 0 },
  required_actions: "x",
  subject_offer_choices: [],
  background_job: {},
  undo: {},
  search_source: { kinds: [] },
  // An empty list is only checked against the Manifest (an entry's `prepare`, W4-1); a malformed choice is checked here.
  fragment_offer_choices: [{}],
  file_source: {},
  workflow_content: {},
}, { operation: "command" });
const MANY_IN_ONE_EXPECTED = [
  `Action ${KEY} result_use reference is invalid`,
  `Action ${KEY} result_view definition is invalid`,
  `Action ${KEY} execution policy is invalid`,
  `Action ${KEY} required_actions dependency is invalid`,
  `Action ${KEY} subject_offer_choices must declare unique ids, titles, and same-provider target actions`,
  `Action ${KEY} background_job must be a command declaring status query, id/input/state paths, and done/failed states`,
  `Action ${KEY} undo must be a reversible command declaring a same-provider undo capability_id and output paths for its input`,
  `Action ${KEY} does not satisfy search source protocol v1: it needs canonical input and output, query kind, openness to the local user and an open location for the matching object kind (the icon must come from the platform icon set)`,
  `Action ${KEY} does not satisfy the input and output contract of fragment action protocol v1`,
  `Action ${KEY}: fragment offer choices must have a unique id, a name, an intent, a description and a target action version of this provider`,
  `Action ${KEY} does not satisfy file source protocol v1: it needs canonical input and output, query kind, openness to the local user, a declaration matching the role and an open location for the matching file kind`,
  `Action ${KEY} workflow_content declaration is invalid`,
  `Action ${KEY} operation does not match kind`,
  `Action ${KEY} cannot declare command with effect "read" (read-only actions must be declared as query)`,
];

test("action declarations: one definition that breaks every independent segment reports them in the order of the checks", () => {
  assert.deepEqual(inspectActionDeclarations([MANY_IN_ONE], undefined), MANY_IN_ONE_EXPECTED);
});

test("action declarations: the protocol segments follow the generic ones, whichever types the definition names", () => {
  const protocols = defined({
    input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_OFFERS_OUTPUT_TYPE, result_view: { summary: "" }, undo: {},
  });
  assert.deepEqual(inspectActionDeclarations([protocols], undefined), [
    `Action ${KEY} result_view definition is invalid`,
    `Action ${KEY} does not satisfy the subject context v1 input/output contract`,
    `Action ${KEY} does not satisfy the subject offers v1 input/output contract`,
    `Action ${KEY} undo must be a reversible command declaring a same-provider undo capability_id and output paths for its input`,
  ]);
  const placement = defined({ input_type: PLACEMENT_MOVE_INPUT_TYPE, undo: {}, workflow_content: {} });
  assert.deepEqual(inspectActionDeclarations([placement], undefined), [
    `Action ${KEY} undo must be a reversible command declaring a same-provider undo capability_id and output paths for its input`,
    `Action ${KEY} does not satisfy placement protocol v1: it needs canonical input and output, project scope, operations open only to the local user, and an object kind`,
    `Action ${KEY} workflow_content declaration is invalid`,
  ]);
});

test("action declarations: definitions are reported one after the other, an incomplete one without the checks that need its body", () => {
  const first = defined({ result_use: { use_id: "example.review" } });
  const broken = defined({ title: " ", result_use: { use_id: "example.review" } }, { capability_id: "example.broken" });
  const again = defined({ undo: {} });
  assert.deepEqual(inspectActionDeclarations([first, { nothing: true }, broken, again], undefined), [
    `Action ${KEY} result_use reference is invalid`,
    "Action requires a valid capability_id",
    "Action example.broken has incomplete input, output, permission, or display metadata",
    `Duplicate action: ${KEY}`,
    `Action ${KEY} undo must be a reversible command declaring a same-provider undo capability_id and output paths for its input`,
  ]);
});

test("action declarations: definition problems come before those of the judgment uses, and a use reports its checks in order", () => {
  const broken = use({ options: [], title: " ", default_rule: useRule({ name: "" }) });
  const own = [unworded, noOptions, "Judgment use example.review default_rule is invalid"];
  assert.deepEqual(inspectActionDeclarations([defined({ undo: {} })], [broken, broken]), [
    `Action ${KEY} undo must be a reversible command declaring a same-provider undo capability_id and output paths for its input`,
    ...own, "Duplicate judgment use: example.review", ...own,
  ]);
  assert.deepEqual(inspectActionDeclarations({}, {}), ["actions must be an array", "judgment_uses must be an array"]);
});

// ---- (b) the Manifest-level checks: what `parsePluginManifest` adds around the action declarations ---------------------

const INPUT_TYPE = { artifact_type_id: "example.input", schema_version: 1 };
const OUTPUT_TYPE = { artifact_type_id: "example.output", schema_version: 1 };
const ARTIFACT_PERMISSIONS = [
  { permission: "artifact:read", reason: "Read the inputs" },
  { permission: "artifact:write", reason: "Save the outputs" },
];
// A type pinned into the 成果库 is named and has a preview action of its own plugin (W3-05-2); `OUTPUT_TYPE` itself stays the bare
// type the ports and the process items name.
const OUTPUT_PREVIEW = defineArtifactPreviewAction("example.output.preview", "输出", []);
const PRODUCED_OUTPUT = { ...OUTPUT_TYPE, title: "输出", preview: { capability_id: OUTPUT_PREVIEW.capability_id } };
const CONSUMES_INPUT = { produces: [PRODUCED_OUTPUT], consumes: [INPUT_TYPE] };

/** A Manifest that declares `ports` together with the permissions, types and the preview action they rely on. */
function withPorts(ports: Part, over: Part = {}): Record<string, unknown> {
  return declarationManifest({ permissions: ARTIFACT_PERMISSIONS, artifacts: CONSUMES_INPUT, actions: [OUTPUT_PREVIEW], ports, ...over });
}
const portsOf = (over: Part = {}): Part => ({ inputs: [{ port: "source", ...INPUT_TYPE }], outputs: [{ port: "result", ...OUTPUT_TYPE }], ...over });

const NAMESPACE = DECLARATION_PLUGIN_ID;
const MANIFEST_RULES: ReadonlyArray<{ rule: string; manifest: Record<string, unknown>; expected: string }> = [
  // permissions the declarations use
  { rule: "an action permission the Manifest never declared", manifest: declarationManifest({ actions: [defined({ permissions: ["storage:private"] })] }), expected: "Action example.read uses undeclared permission storage:private" },
  { rule: "a declared action permission", manifest: declarationManifest({ permissions: [{ permission: "storage:private", reason: "Keep notes" }], actions: [defined({ permissions: ["storage:private"] })] }), expected: "" },
  // ports
  { rule: "conforming ports", manifest: withPorts(portsOf({ input_groups: [{ group_id: "only", title: "Only", ports: ["source"] }] })), expected: "" },
  { rule: "an input port with a bad name", manifest: withPorts(portsOf({ inputs: [{ port: "Bad Name", ...INPUT_TYPE }] })), expected: "Invalid input port name" },
  { rule: "an input port twice", manifest: withPorts(portsOf({ inputs: [{ port: "source", ...INPUT_TYPE }, { port: "source", ...INPUT_TYPE }] })), expected: "Input port is repeated: source" },
  { rule: "an input port without a type", manifest: withPorts(portsOf({ inputs: [{ port: "source", schema_version: 1 }] })), expected: "Input port source is missing its artifact type；Input port source type undefined@1 is missing from artifacts.consumes and process_items.consumes" },
  { rule: "an input port with schema_version 0", manifest: withPorts(portsOf({ inputs: [{ port: "source", artifact_type_id: "example.input", schema_version: 0 }] })), expected: "Input port source: invalid schema_version；Input port source type example.input@0 is missing from artifacts.consumes and process_items.consumes" },
  { rule: "an output port with a bad name", manifest: withPorts(portsOf({ outputs: [{ port: "Bad Name", ...OUTPUT_TYPE }] })), expected: "Invalid output port name" },
  { rule: "an output port twice", manifest: withPorts(portsOf({ outputs: [{ port: "result", ...OUTPUT_TYPE }, { port: "result", ...OUTPUT_TYPE }] })), expected: "Output port is repeated: result" },
  { rule: "an output port without a type", manifest: withPorts(portsOf({ outputs: [{ port: "result", schema_version: 1 }] })), expected: "Output port result is missing its artifact type；Output port result type undefined@1 is missing from artifacts.produces and process_items.produces" },
  { rule: "an output port with schema_version 0", manifest: withPorts(portsOf({ outputs: [{ port: "result", artifact_type_id: "example.output", schema_version: 0 }] })), expected: "Output port result: invalid schema_version；Output port result type example.output@0 is missing from artifacts.produces and process_items.produces" },
  { rule: "an input group without an id", manifest: withPorts(portsOf({ input_groups: [{ title: "x", ports: ["source"] }] })), expected: "An input group is missing its ID" },
  { rule: "an input group twice", manifest: withPorts(portsOf({ input_groups: [{ group_id: "g", ports: ["source"] }, { group_id: "g", ports: ["source"] }] })), expected: "Input group is repeated: g" },
  { rule: "an input group without ports", manifest: withPorts(portsOf({ input_groups: [{ group_id: "g", ports: [] }] })), expected: "Input group g must contain at least one port" },
  { rule: "an input group naming an undeclared port", manifest: withPorts(portsOf({ input_groups: [{ group_id: "g", ports: ["source", "nowhere"] }] })), expected: "Input group g refers to undeclared input port nowhere" },
  // W4-03-03: a port's default source and the default input group
  { rule: "a default source naming another plugin's output", manifest: withPorts(portsOf({ inputs: [{ port: "source", ...INPUT_TYPE, default_source: { plugin_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93", port: "before" } }] })), expected: "" },
  { rule: "a default source naming the plugin itself", manifest: withPorts(portsOf({ inputs: [{ port: "source", ...INPUT_TYPE, default_source: { plugin_id: DECLARATION_PLUGIN_ID, port: "result" } }] })), expected: "Input port source: the default source must give another plugin's UUID and output port name, or an output port of the platform materials service (system.materials)" },
  { rule: "a default source with a plugin id that is not one", manifest: withPorts(portsOf({ inputs: [{ port: "source", ...INPUT_TYPE, default_source: { plugin_id: "files", port: "before" } }] })), expected: "Input port source: the default source must give another plugin's UUID and output port name, or an output port of the platform materials service (system.materials)" },
  { rule: "a default source with a bad port name", manifest: withPorts(portsOf({ inputs: [{ port: "source", ...INPUT_TYPE, default_source: { plugin_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93", port: "Before" } }] })), expected: "Input port source: the default source must give another plugin's UUID and output port name, or an output port of the platform materials service (system.materials)" },
  { rule: "a default source that is not an object", manifest: withPorts(portsOf({ inputs: [{ port: "source", ...INPUT_TYPE, default_source: "4d58cf59-d69d-4fb8-8bfe-246a66520f93" }] })), expected: "Input port source: the default source must give another plugin's UUID and output port name, or an output port of the platform materials service (system.materials)" },
  { rule: "one default input group", manifest: withPorts(portsOf({ input_groups: [{ group_id: "a", title: "A", ports: ["source"], default: true }, { group_id: "b", title: "B", ports: ["source"] }] })), expected: "" },
  { rule: "two default input groups", manifest: withPorts(portsOf({ input_groups: [{ group_id: "a", title: "A", ports: ["source"], default: true }, { group_id: "b", title: "B", ports: ["source"], default: true }] })), expected: "At most one input group can be the default group" },
  { rule: "an input group default that is not a boolean", manifest: withPorts(portsOf({ input_groups: [{ group_id: "a", title: "A", ports: ["source"], default: "yes" }] })), expected: "Input group a: default must be a boolean" },
  { rule: "outputs without the write permission", manifest: withPorts(portsOf(), { permissions: [ARTIFACT_PERMISSIONS[0]] }), expected: "Output ports require declaring artifact:write permission" },
  { rule: "inputs without the read permission", manifest: withPorts(portsOf(), { permissions: [ARTIFACT_PERMISSIONS[1]] }), expected: "Input ports require declaring artifact:read permission" },
  { rule: "a type that is both a pinned artifact and a process item", manifest: withPorts(portsOf(), { process_items: { produces: [OUTPUT_TYPE], consumes: [] } }), expected: "Type example.output@1 cannot be both an artifact and a process item" },
  { rule: "an output port whose type is only a process item", manifest: withPorts(portsOf(), { artifacts: { produces: [], consumes: [INPUT_TYPE] }, process_items: { produces: [OUTPUT_TYPE], consumes: [] } }), expected: "" },
  { rule: "an output port whose type is declared nowhere", manifest: withPorts(portsOf(), { artifacts: { produces: [], consumes: [INPUT_TYPE] } }), expected: "Output port result type example.output@1 is missing from artifacts.produces and process_items.produces" },
  { rule: "an input port whose type is declared nowhere", manifest: withPorts(portsOf(), { artifacts: { produces: [PRODUCED_OUTPUT], consumes: [] } }), expected: "Input port source type example.input@1 is missing from artifacts.consumes and process_items.consumes" },
  // events
  { rule: "conforming events", manifest: declarationManifest({ events: { publishes: [{ event_type_id: `${NAMESPACE}.changed`, type_version: 1 }], subscribes: [{ event_type_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed", type_version: 1, from_plugin_ids: ["4d58cf59-d69d-4fb8-8bfe-246a66520f93"] }] } }), expected: "" },
  { rule: "a published event without a valid type id", manifest: declarationManifest({ events: { publishes: [{ event_type_id: "Bad Id", type_version: 1 }] } }), expected: "A published event is missing a valid type ID" },
  { rule: "a published event with version 0", manifest: declarationManifest({ events: { publishes: [{ event_type_id: `${NAMESPACE}.changed`, type_version: 0 }] } }), expected: `Published event ${NAMESPACE}.changed: invalid version` },
  { rule: "a published event in a reserved namespace", manifest: declarationManifest({ events: { publishes: [{ event_type_id: "host.stopped", type_version: 1 }] } }), expected: "Cannot publish host reserved event host.stopped" },
  { rule: "a published event outside the Plugin's namespace", manifest: declarationManifest({ events: { publishes: [{ event_type_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed", type_version: 1 }] } }), expected: `Event 4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed is not in the namespace of ${NAMESPACE}` },
  { rule: "a published event twice", manifest: declarationManifest({ events: { publishes: [{ event_type_id: `${NAMESPACE}.changed`, type_version: 1 }, { event_type_id: `${NAMESPACE}.changed`, type_version: 1 }] } }), expected: `Published event is repeated: ${NAMESPACE}.changed@1` },
  { rule: "a subscription without a valid type id", manifest: declarationManifest({ events: { subscribes: [{ event_type_id: "Bad Id", type_version: 1, from_plugin_ids: ["4d58cf59-d69d-4fb8-8bfe-246a66520f93"] }] } }), expected: "A subscribed event is missing a valid type ID" },
  { rule: "a subscription with version 0", manifest: declarationManifest({ events: { subscribes: [{ event_type_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed", type_version: 0, from_plugin_ids: ["4d58cf59-d69d-4fb8-8bfe-246a66520f93"] }] } }), expected: "Subscribed event 4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed: invalid version" },
  { rule: "a subscription without sources", manifest: declarationManifest({ events: { subscribes: [{ event_type_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed", type_version: 1, from_plugin_ids: [] }] } }), expected: "Subscription to 4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed must name its source plugins explicitly" },
  { rule: "a subscription with a wildcard source", manifest: declarationManifest({ events: { subscribes: [{ event_type_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed", type_version: 1, from_plugin_ids: ["*"] }] } }), expected: "Subscription to 4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed: invalid source declaration" },
  { rule: "a subscription naming a source twice", manifest: declarationManifest({ events: { subscribes: [{ event_type_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed", type_version: 1, from_plugin_ids: ["4d58cf59-d69d-4fb8-8bfe-246a66520f93", "4d58cf59-d69d-4fb8-8bfe-246a66520f93"] }] } }), expected: "Subscription to 4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed: source is repeated: 4d58cf59-d69d-4fb8-8bfe-246a66520f93" },
  { rule: "a subscription twice", manifest: declarationManifest({ events: { subscribes: [{ event_type_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed", type_version: 1, from_plugin_ids: ["4d58cf59-d69d-4fb8-8bfe-246a66520f93"] }, { event_type_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed", type_version: 1, from_plugin_ids: ["4d58cf59-d69d-4fb8-8bfe-246a66520f93"] }] } }), expected: "Subscribed event is repeated: 4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed@1" },
  // methods
  { rule: "conforming methods", manifest: declarationManifest({ methods: [method()] }), expected: "" },
  { rule: "methods that are not a list", manifest: declarationManifest({ methods: {} }), expected: "Skill declarations must be a list" },
  { rule: "a method with a bad id", manifest: declarationManifest({ methods: [method({ skill_id: "Bad Id" })] }), expected: "Invalid skill declaration" },
  { rule: "a method with retired version is rejected (User A3 / DOC-05)", manifest: declarationManifest({ methods: [method({ version: 1 })] }), expected: 'Skill summarize cannot declare "version"' },
  { rule: "a method twice", manifest: declarationManifest({ methods: [method(), method()] }), expected: "Skill is declared twice: summarize" },
  { rule: "a method without a name", manifest: declarationManifest({ methods: [method({ name: " " })] }), expected: "Skill summarize needs a name" },
  // A7: a method name has no length cap of its own (no C-/L5 basis); a long name is accepted as written.
  { rule: "a method with a long name is accepted", manifest: declarationManifest({ methods: [method({ name: "n".repeat(81) })] }), expected: "" },
  { rule: "a method without a summary", manifest: declarationManifest({ methods: [method({ summary: "" })] }), expected: "Skill summarize needs a description of when it applies" },
  // RAC-1757: renaming METHOD_TOOLS to SKILL_TOOLS and the SDK check to inspectSkillDeclarations (T-111) leaves these refusals word for word.
  { rule: "RAC-2636: a text-only method explicitly declares an empty tools array", manifest: declarationManifest({ methods: [method({ tools: [] })] }), expected: "" },
  { rule: "a method omitting its tools array", manifest: declarationManifest({ methods: [method({ tools: undefined })] }), expected: "Skill summarize can only use business tools: find-capabilities, read-capability, change-capability, suggest-action, ask-user, find-tools, context-remaining, board-read, board-open, board-plan, board-revise, board-report, board-wait" },
  { rule: "a method with a tool outside the business set", manifest: declarationManifest({ methods: [method({ tools: ["find-capabilities", "write"] })] }), expected: "Skill summarize can only use business tools: find-capabilities, read-capability, change-capability, suggest-action, ask-user, find-tools, context-remaining, board-read, board-open, board-plan, board-revise, board-report, board-wait" },
  { rule: "ASC-19: a business method can declare persistent waiting", manifest: declarationManifest({ methods: [method({ tools: ["board-wait"] })] }), expected: "" },
  // views
  { rule: "conforming views", manifest: declarationManifest({ ui: uiOf() }), expected: "" },
  { rule: "views that are not a list", manifest: declarationManifest({ ui: uiOf({ views: {} }) }), expected: "ui.views must be an array" },
  { rule: "a view without an id", manifest: declarationManifest({ ui: uiOf({ views: [{ slot: "stage", title: "Main" }] }) }), expected: "View is missing view_id" },
  { rule: "a view twice", manifest: declarationManifest({ ui: uiOf({ views: [view(), view()] }) }), expected: "Duplicate view: main" },
  { rule: "a view with an unknown slot", manifest: declarationManifest({ ui: uiOf({ views: [view({ slot: "floating" })] }) }), expected: "View main has invalid slot" },
  { rule: "a view without a title", manifest: declarationManifest({ ui: uiOf({ views: [view({ title: " " })] }) }), expected: "View main is missing title" },
  { rule: "a view whose contribution is not declared", manifest: declarationManifest({ ui: uiOf({ contributions: [] }) }), expected: `View main contribution ${NAMESPACE}.main is not declared in ui.contributions` },
  // routes
  { rule: "conforming routes", manifest: declarationManifest({ routes: [route()] }), expected: "" },
  { rule: "a route without an id", manifest: declarationManifest({ routes: [route({ route_id: undefined })] }), expected: "Route is missing route_id" },
  { rule: "a route id twice", manifest: declarationManifest({ routes: [route(), route({ path: "/other" })] }), expected: "Duplicate route: example.list" },
  { rule: "a route with an unknown method", manifest: declarationManifest({ routes: [route({ method: "TRACE" })] }), expected: "Route example.list has invalid method" },
  { rule: "a route path without a leading slash", manifest: declarationManifest({ routes: [route({ path: "items" })] }), expected: "Route example.list has invalid path" },
  { rule: "a route path that climbs out", manifest: declarationManifest({ routes: [route({ path: "/../items" })] }), expected: "Route example.list has invalid path" },
  { rule: "a route path twice under another id", manifest: declarationManifest({ routes: [route(), route({ route_id: "example.again" })] }), expected: "Duplicate route path: GET /items" },
  { rule: "a route permission the Manifest never declared", manifest: declarationManifest({ routes: [route({ permission: "storage:private" })] }), expected: "Route example.list requires undeclared permission storage:private" },
  // RAC-21 / RAC-37: explicit limits may reach 45,000,000 bytes, preserving Cognia batch uploads (user decision 2026-10-17).
  { rule: "a route body limit within the bound", manifest: declarationManifest({ routes: [route({ max_body_bytes: 96 * 1024 * 1024 })] }), expected: "" },
  { rule: "a route body limit past the bound", manifest: declarationManifest({ routes: [route({ max_body_bytes: 96 * 1024 * 1024 + 1 })] }), expected: "Route example.list max_body_bytes must be between 1 and 100663296" },
  { rule: "a route body limit that is not a whole positive number", manifest: declarationManifest({ routes: [route({ max_body_bytes: 0.5 })] }), expected: "Route example.list max_body_bytes must be between 1 and 100663296" },
  // required capabilities
  { rule: "a conforming requirement", manifest: declarationManifest({ capabilities: { provides: [] }, requires: [requirement()] }), expected: "" },
  { rule: "a requirement without a capability id", manifest: declarationManifest({ requires: [requirement({ capability_id: undefined })] }), expected: "Requirement is missing capability_id" },
  { rule: "a requirement twice", manifest: declarationManifest({ capabilities: { provides: [] }, requires: [requirement(), requirement()] }), expected: "Duplicate requirement: projects.read.v1" },
  { rule: "a requirement without a reason", manifest: declarationManifest({ capabilities: { provides: [] }, requires: [requirement({ reason: " " })] }), expected: "Requirement projects.read.v1 must include a reason" },
];

function method(over: Part = {}): Part {
  // C-3: `description` and `applies_to` are required in Manifest methods (SKP-08).
  return { skill_id: "summarize", name: "Summarize", summary: "Summarizes what the person selected", tools: ["find-capabilities"],
    description: "When the person asks to summarize what they selected", applies_to: "assistant", ...over };
}
function view(over: Part = {}): Part { return { view_id: "main", slot: "stage", title: "Main", ...over }; }
function uiOf(over: Part = {}): Part {
  return { contributions: [`${NAMESPACE}.main`], views: [view()], ...over };
}
function route(over: Part = {}): Part { return { route_id: "example.list", method: "GET", path: "/items", ...over }; }
function requirement(over: Part = {}): Part { return { capability_id: "projects.read.v1", reason: "Read the current project", ...over }; }

test("Manifest declarations allow a complete author summary", () => {
  const manifest = declarationManifest({ methods: [method({ summary: "s".repeat(301) })] });
  assert.equal(manifestProblems(manifest), "");
});

for (const { rule, manifest, expected } of MANIFEST_RULES) {
  test(`Manifest declarations: ${rule}`, () => {
    assert.equal(manifestProblems(manifest), expected);
  });
}

// ---- (b) the Agent block ---------------------------------------------------------------------------------------------

const reader = { role_id: "reader", name: "Reader" };
const promptOf = (prompt_id: string, over: Part = {}): Part => ({ prompt_id, kind: "agent", class: "editable", reply_language: "follow", title: { literal: prompt_id }, ...over });
const readerPrompt = promptOf("reader");
const TASK_DELEGATE = { role_id: "child", name: "Child" };

/** An Agent block that satisfies every rule, with `over` laid over it; its `prompts` are the Manifest's own (`agentParts`). */
function agentOf(over: Part = {}): Part { return { roles: [reader], prompts: [readerPrompt], ...over }; }
/** The same as a Manifest holds it: the block, and beside it the prompts its roles name. */
function agentParts({ prompts, ...agent }: Part): Part { return { agent, ...(prompts ? { prompts } : {}) }; }
/** One Agent role, and the prompt it needs when it names none. */
function roleOf(over: Part): Part { return agentOf({ roles: [{ ...reader, ...over }] }); }
const withChild = (child: Part, over: Part = {}): Part => agentOf({
  prompts: [readerPrompt, promptOf("child")],
  subagents: { parent_role_ids: ["reader"], roles: [{ ...TASK_DELEGATE, ...child }] }, ...over,
});

const AGENT_RULES: ReadonlyArray<{ rule: string; agent: Part; expected: string }> = [
  { rule: "a conforming Agent block", agent: agentOf(), expected: "" },
  { rule: "no roles", agent: { roles: [] }, expected: "An Agent needs at least one role" },
  { rule: "a role naming a prompt that is not declared", agent: roleOf({ prompts: ["nowhere"] }), expected: "Agent role reader names prompt nowhere, which is not declared as an agent prompt" },
  { rule: "a prompt with a bad id", agent: agentOf({ prompts: [readerPrompt, promptOf("Bad")] }), expected: "Prompt Bad: prompt_id must be lower-case letters, digits, dots and dashes" },
  { rule: "a prompt without a class", agent: agentOf({ prompts: [readerPrompt, promptOf("other", { class: undefined })] }), expected: "Prompt other: class must be editable or internal" },
  { rule: "a prompt said to be the person's own", agent: agentOf({ prompts: [readerPrompt, promptOf("other", { class: "user-owned" })] }), expected: "Prompt other: a plugin cannot declare a user-owned prompt" },
  { rule: "an instruction without a purpose", agent: agentOf({ prompts: [readerPrompt, promptOf("other", { kind: "instruction", person_words: false })] }), expected: "Prompt other: purpose must be a text key or a literal" },
  { rule: "an instruction that does not say whether it sends the person's words", agent: agentOf({ prompts: [readerPrompt, promptOf("other", { kind: "instruction", purpose: { literal: "x" } })] }), expected: "Prompt other: person_words is required of a plugin's instruction: true when its calls send what the person wrote for the AI, false when they send none" },
  { rule: "an instruction for a role that is not declared", agent: agentOf({ prompts: [readerPrompt, promptOf("other", { kind: "instruction", person_words: false, purpose: { literal: "x" }, role_id: "nobody" })] }), expected: "Prompt other: role nobody is not declared" },
  { rule: "a role naming an instruction", agent: agentOf({ roles: [{ ...reader, prompts: ["other"] }], prompts: [promptOf("other", { kind: "instruction", person_words: false, purpose: { literal: "x" } })] }), expected: "Agent role reader names prompt other, which is not declared as an agent prompt" },
  { rule: "a prompt twice", agent: agentOf({ prompts: [readerPrompt, readerPrompt] }), expected: "Prompt reader: declared twice" },
  { rule: "a prompt in an unknown layer", agent: agentOf({ prompts: [readerPrompt, promptOf("other", { layer: "system" })] }), expected: "Prompt other: layer system cannot be declared" },
  { rule: "a prompt in the task layer", agent: agentOf({ prompts: [readerPrompt, promptOf("other", { layer: "task" })] }), expected: "Prompt other: layer task cannot be declared" },
  { rule: "a role with a bad id", agent: agentOf({ roles: [reader, { role_id: "Bad", name: "Bad" }] }), expected: "An Agent role's role_id must be lower-case letters, digits, dots and dashes" },
  { rule: "a role twice", agent: agentOf({ roles: [reader, reader] }), expected: "Agent role reader is declared twice" },
  { rule: "a role with an unknown execution level", agent: roleOf({ execution: "elsewhere" }), expected: "Agent role reader: execution must be read-only, text-edit or operate" },
  { rule: "a role naming a tool there is not", agent: roleOf({ host_tools: ["read_file", "ask-user"] }), expected: "Agent role reader: host_tools names read_file, which is not a tool to name (AGENT_HOST_TOOLS lists them)" },
  { rule: "a role naming a tool every round is given by itself", agent: roleOf({ host_tools: ["remember"] }), expected: "Agent role reader: host_tools names remember, which is not a tool to name (AGENT_HOST_TOOLS lists them)" },
  { rule: "tools that are not a list", agent: roleOf({ host_tools: "read-file" }), expected: "Agent role reader: host_tools must be a list of tool names" },
  { rule: "a text editor that runs commands", agent: roleOf({ execution: "text-edit", host_tools: ["write", "run-command"] }), expected: "Agent role reader: its execution is text-edit, which does not allow run-command" },
  { rule: "a reader that offers changes", agent: roleOf({ host_tools: ["suggest-action"] }), expected: "Agent role reader: its execution is read-only, which does not allow suggest-action" },
  { rule: "a reader that hands writing tools to its children and may not use them itself", agent: roleOf({ host_tools: ["write", "run-command"] }), expected: "" },
  { rule: "a sub-Agent naming a tool there is not", agent: withChild({ host_tools: ["read_file"] }), expected: "Sub-agent role child: host_tools names read_file, which is not a tool to name (AGENT_HOST_TOOLS lists them)" },
  { rule: "external MCP switched on by anything but true", agent: agentOf({ mcp: ["files"] }), expected: "agent.mcp must be true or omitted: it lets this plugin's own Agent use the project's external MCP servers. Tools for every AI are brought by a service in connection_services" },
  { rule: "external MCP switched off in words", agent: agentOf({ mcp: false }), expected: "agent.mcp must be true or omitted: it lets this plugin's own Agent use the project's external MCP servers. Tools for every AI are brought by a service in connection_services" },
  { rule: "an operating role may combine commands and conversation tools", agent: roleOf({ execution: "operate", host_tools: ["run-command", "ask-user"] }), expected: "" },
  { rule: "a text editor may combine file and conversation tools", agent: roleOf({ execution: "text-edit", host_tools: ["write", "ask-user"] }), expected: "" },
  { rule: "SAI-01: a role with declared children can dispatch", agent: withChild({}, { roles: [{ ...reader, host_tools: ["dispatch-subagent"] }] }), expected: "" },
  { rule: "a role hands out without declaring anything but the tools: the helper is the platform's", agent: roleOf({ host_tools: ["dispatch-subagent"] }), expected: "" },
  { rule: "a plugin's child role cannot take the platform helper's name", agent: withChild({ role_id: "helper" }), expected: "A sub-agent role's role_id must be lower-case letters, digits, dots and dashes, and not helper" },
  { rule: "an operating role may hold only conversation tools", agent: roleOf({ execution: "operate", host_tools: ["ask-user"] }), expected: "" },
  { rule: "ASC-19: a role can declare persistent waiting", agent: roleOf({ execution: "operate", host_tools: ["board-wait"] }), expected: "" },
  { rule: "operate does not require a tool declaration", agent: roleOf({ execution: "operate" }), expected: "" },
  { rule: "text-edit does not require a tool declaration", agent: roleOf({ execution: "text-edit" }), expected: "" },
  { rule: "a read-only role can name a folder tool without a directory port", agent: roleOf({ host_tools: ["read-file"] }), expected: "" },
  { rule: "a role without host tools still needs permission to use Skills", agent: roleOf({ skills: [{ source: { kind: "plugin", plugin_id: DECLARATION_PLUGIN_ID }, skill_id: "method" }] }),
    expected: "Roles declaring skills (agent.roles[].skills) require skills:read permission" },
  { rule: "a role with no prompt of its own and none named", agent: { roles: [reader] }, expected: "Agent role reader names no prompts, and no agent prompt has its id" },
  { rule: "a role that names its prompts", agent: { roles: [{ ...reader, prompts: ["shared"] }], prompts: [promptOf("shared")] }, expected: "" },
  { rule: "a conversation that says nothing", agent: agentOf({ conversation: {} }), expected: "" },
  { rule: "a conversation that says every part", agent: agentOf({ conversation: { role_id: "reader", own_role_only: ["reader"], full: { prompt_id: "reader", window_ratio: 0.8, keep_ratio: 0.3 },
    done: { changed_files: { paths: ["docs/report.md"] }, checks_passed: [{ command: "npm", args: ["test"] }, { command: "make" }], stuck_after: 5 }, effort: "high", max_output_tokens: 4_000, rounds_alone: 0, max_total_tokens: 200_000 } }), expected: "" },
  { rule: "a conversation that asks for any file", agent: agentOf({ conversation: { done: { changed_files: {} } } }), expected: "" },
  { rule: "a conversation field that does not exist", agent: agentOf({ conversation: { window_ratio: 0.8 } }),
    expected: "agent.conversation.window_ratio is not a field of the conversation declaration; it has role_id, own_role_only, full, done, materials_action, effort, max_output_tokens, rounds_alone, max_total_tokens, second_look, takes_work" },
  { rule: "a field misspelt inside a part of the conversation", agent: agentOf({ conversation: { full: { window_ration: 0.8 }, done: { action: "x" } } }),
    expected: "agent.conversation.full.window_ration is not a field of the conversation declaration; it has prompt_id, window_ratio, keep_ratio；agent.conversation.done.action is not a field of the conversation declaration; it has done_action, wants, changed_files, checks_passed, stuck_after" },
  { rule: "a conversation that is not a block", agent: agentOf({ conversation: ["reader"] }), expected: "agent.conversation must be an object" },
  { rule: "a conversation part that is not a block", agent: agentOf({ conversation: { full: 0.8 } }), expected: "agent.conversation.full must be an object" },
  { rule: "a conversation starting as a role that is not declared", agent: agentOf({ conversation: { role_id: "nowhere" } }), expected: "agent.conversation.role_id must be one of this plugin's roles" },
  { rule: "a conversation keeping a role that is not declared", agent: agentOf({ conversation: { own_role_only: ["nowhere"] } }), expected: "agent.conversation.own_role_only must be a list of this plugin's roles, each once" },
  { rule: "a conversation keeping a role twice", agent: agentOf({ conversation: { own_role_only: ["reader", "reader"] } }), expected: "agent.conversation.own_role_only must be a list of this plugin's roles, each once" },
  { rule: "a summary prompt that is not declared", agent: agentOf({ conversation: { full: { prompt_id: "nowhere" } } }), expected: "agent.conversation.full.prompt_id must be one of this plugin's agent prompts" },
  { rule: "a full line outside the window", agent: agentOf({ conversation: { full: { window_ratio: 1 } } }), expected: "agent.conversation.full.window_ratio must be a share of the window between 0 and 1" },
  { rule: "a summary that keeps more than the window holds when it is made", agent: agentOf({ conversation: { full: { window_ratio: 0.5, keep_ratio: 0.5 } } }), expected: "agent.conversation.full.keep_ratio must be a share of the window above 0 and below window_ratio" },
  { rule: "a file outside the round's folder", agent: agentOf({ conversation: { done: { changed_files: { paths: ["../report.md"] } } } }), expected: "agent.conversation.done.changed_files.paths must be a list of files, each relative to the round's folder" },
  { rule: "no file at all", agent: agentOf({ conversation: { done: { changed_files: { paths: [] } } } }), expected: "agent.conversation.done.changed_files.paths must be a list of files, each relative to the round's folder" },
  { rule: "a check that is not a command", agent: agentOf({ conversation: { done: { checks_passed: [{ command: "npm", cwd: "/" }] } } }), expected: "agent.conversation.done.checks_passed must be a list of commands, each { command, args? }" },
  { rule: "a blank word on what the check wants", agent: agentOf({ conversation: { done: { wants: " " } } }), expected: "agent.conversation.done.wants must be text for the AI: what done_action still wants" },
  { rule: "a patience outside its range", agent: agentOf({ conversation: { done: { stuck_after: 0 } } }), expected: "agent.conversation.done.stuck_after must be a whole number from 1 to 10" },
  { rule: "materials from an action nobody declares", agent: agentOf({ conversation: { materials_action: "nowhere" } }), expected: "agent.conversation.materials_action must be one of this plugin's actions written with defineRoundMaterialsAction" },
  { rule: "a role that reviews and hands in a form of its own", agent: roleOf({ reviews: true, host_tools: ["read-file", "submit-result"], result_schema: { type: "object", properties: { note: { type: "string" } }, required: ["note"] } }), expected: "Agent role reader: a role that reviews declares neither submit-result nor a result_schema: the Host gives it both" },
  { rule: "a role that reviews and cannot read a file", agent: roleOf({ reviews: true, host_tools: ["run-command"] }), expected: "Agent role reader: a role that reviews names read-file among its host_tools" },
  { rule: "a second look that works as a role there is not", agent: agentOf({ conversation: { second_look: { role_id: "nowhere" } } }), expected: "agent.conversation.second_look.role_id must be one of this plugin's roles" },
  { rule: "a second look turned off by a setting there is not", agent: agentOf({ conversation: { second_look: { setting: "looked-over" } } }), expected: "agent.conversation.second_look.setting must be a key of this plugin's person_settings of the kind preference" },
  { rule: "a role by the name of the platform's own second look", agent: agentOf({ roles: [{ role_id: "second-look", name: "Mine", execution: "read-only", prompts: [], host_tools: ["read-file"] }] }), expected: "An Agent role's role_id cannot be second-look: the platform's own second look has that name" },
  { rule: "work taken without the permission to run the AI", agent: agentOf({ conversation: { takes_work: {} } }), expected: "agent.conversation.takes_work requires agent:run permission" },
  { rule: "work taken as a role that is not a main role", agent: agentOf({ conversation: { takes_work: { role_ids: ["nowhere"] } } }), expected: "agent.conversation.takes_work.role_ids must be a list of this plugin's main roles (agent.roles), each once；agent.conversation.takes_work requires agent:run permission" },
  { rule: "what one of its conversations is, which the platform says", agent: agentOf({ conversation: { takes_work: { kind: "notes_talk" } } }), expected: "agent.conversation.takes_work.kind is not a field of the conversation declaration; it has role_ids；agent.conversation.takes_work requires agent:run permission" },
  { rule: "an effort that does not exist", agent: agentOf({ conversation: { effort: "extreme" } }), expected: "agent.conversation.effort must be one of low, medium, high" },
  { rule: "more rounds alone than the platform lets any plugin have", agent: agentOf({ conversation: { rounds_alone: 51 } }), expected: "agent.conversation.rounds_alone must be a whole number from 0 to 50" },
  { rule: "limits that are not a number of tokens", agent: agentOf({ conversation: { max_output_tokens: 0, max_total_tokens: 1.5 } }),
    expected: "agent.conversation.max_output_tokens must be a whole number of tokens above 0；agent.conversation.max_total_tokens must be a whole number of tokens above 0" },
  { rule: "a sub-Agent parent that is not a declared role", agent: withChild({}, { subagents: { parent_role_ids: ["nowhere"], roles: [] } }), expected: "Sub-agent parent role nowhere is not declared" },
  { rule: "a sub-Agent role with a bad id", agent: withChild({ role_id: "Bad" }), expected: "A sub-agent role's role_id must be lower-case letters, digits, dots and dashes, and not helper" },
  { rule: "a sub-Agent role twice", agent: agentOf({ prompts: [readerPrompt, promptOf("child")], subagents: { parent_role_ids: ["reader"], roles: [TASK_DELEGATE, TASK_DELEGATE] } }), expected: "Sub-agent role child is declared twice" },
  { rule: "a sub-Agent role without a prompt of its id", agent: agentOf({ subagents: { parent_role_ids: ["reader"], roles: [TASK_DELEGATE] } }), expected: "Sub-agent role child has no agent prompt with its id" },
  { rule: "a sub-Agent role naming a parent the block did not register", agent: withChild({ parent_role_ids: ["other"] }), expected: "Sub-agent role child names parent role other, which subagents.parent_role_ids does not have" },
  { rule: "a sub-Agent that writes", agent: withChild({ execution: "operate" }), expected: "Sub-agent role child may not write files" },
  { rule: "a sub-Agent that edits files", agent: withChild({ execution: "text-edit", host_tools: ["edit-file"] }), expected: "Sub-agent role child may not write files" },
  { rule: "a sub-Agent that only runs commands", agent: withChild({ execution: "operate", host_tools: ["read-file", "run-command"] }), expected: "" },
];

for (const { rule, agent, expected } of AGENT_RULES) {
  test(`Agent declarations: ${rule}`, () => {
    assert.equal(manifestProblems(declarationManifest(agentParts(agent))), expected);
  });
}

/** The six actions of the work-executor protocol as a plugin that answers it itself writes them. */
const written = Object.values(defineWorkExecutorActions(Object.fromEntries(WORK_EXECUTOR_ROLES.map(name =>
  [name, { capability_id: `fixture.executor.${name}`, title: name, description: `Answers ${name}`, permissions: ["agent:run"], subject_kinds: ["notes_talk"] }])) as unknown as Parameters<typeof defineWorkExecutorActions>[0]));

test("Agent declarations: a conversation takes work by saying so, and what the platform then answers is not written a second time", () => {
  const takes = (takes_work: Part, over: Part = {}) => declarationManifest({ ...agentParts(agentOf({ conversation: { takes_work } })), permissions: [{ permission: "agent:run", reason: "Work on what it is handed" }], ...over });
  assert.equal(manifestProblems(takes({})), "");
  assert.equal(manifestProblems(takes({ role_ids: ["reader"] })), "");
  // Each of them by name, one alone as well: whichever side is left out is the author's to say.
  const beside = ({ capability_id }: { capability_id: string }) => `agent.conversation.takes_work has the platform answer the work-executor protocol, so ${capability_id} cannot be declared beside it: leave one of the two out`;
  const found = manifestProblems(takes({}, { actions: written }));
  for (const action of written) assert.ok(found.includes(beside(action)), action.capability_id);
  assert.ok(manifestProblems(takes({}, { actions: [written[0]!] })).includes(beside(written[0]!)));
  const taken = { ...written[0]!, capability_id: "agent.work.state", action: { ...written[0]!.action, input_type: undefined, output_type: undefined } };
  assert.ok(manifestProblems(takes({}, { actions: [taken] })).includes(beside(taken)), "nor under a name the platform's answers have");
  assert.equal(manifestProblems(takes({}, { runtime: { scope: "home" } })), "agent.conversation.takes_work needs a plugin that runs in a project: leave out runtime.scope");
});

// ---- (c) several violations at once, across the whole Manifest ---------------------------------------------------------

test("Agent declarations: without an Agent block, an instruction for a role is refused and a plain one is not", () => {
  const instruction = (extra: Part) => declarationManifest({ prompts: [promptOf("other", { kind: "instruction", person_words: false, purpose: { literal: "x" }, ...extra })] });
  assert.equal(manifestProblems(instruction({ role_id: "ghost" })), "Prompt other: role ghost is not declared");
  assert.equal(manifestProblems(instruction({})), "");
});

test("Agent declarations: a block that breaks every segment reports them in the order of the checks", () => {
  const agent = {
    prompts: [readerPrompt, promptOf("Bad"), promptOf("chat", { layer: "task" }), readerPrompt, promptOf("old", { layer: "system" })],
    roles: [{ ...reader, prompts: ["nowhere"], execution: "unknown" }, { role_id: "Bad2", name: "Bad" }, reader],
    conversation: { own_role_only: ["nowhere"], full: { prompt_id: "nowhere", window_ratio: 0 } },
    subagents: { parent_role_ids: ["nowhere"], roles: [{ ...TASK_DELEGATE, parent_role_ids: ["other"] }] },
  };
  assert.equal(manifestProblems(declarationManifest(agentParts(agent))), [
    "Agent role reader names prompt nowhere, which is not declared as an agent prompt",
    "Prompt Bad: prompt_id must be lower-case letters, digits, dots and dashes",
    "Prompt chat: layer task cannot be declared",
    "Prompt reader: declared twice",
    "Prompt old: layer system cannot be declared",
    "Agent role reader: execution must be read-only, text-edit or operate",
    "An Agent role's role_id must be lower-case letters, digits, dots and dashes",
    "Agent role reader is declared twice",
    "agent.conversation.own_role_only must be a list of this plugin's roles, each once",
    "agent.conversation.full.prompt_id must be one of this plugin's agent prompts",
    "agent.conversation.full.window_ratio must be a share of the window between 0 and 1",
    "Sub-agent parent role nowhere is not declared",
    "Sub-agent role child has no agent prompt with its id",
    "Sub-agent role child names parent role other, which subagents.parent_role_ids does not have",
  ].join(SEPARATOR));
});

test("Manifest declarations: a Manifest that breaks every section reports them in the order the sections are checked", () => {
  const broken = declarationManifest({
    actions: [defined({ permissions: ["storage:private"], result_use: { use_id: "example.review" } })],
    judgment_uses: [use({ title: " " })],
    ports: { inputs: [{ port: "Bad Name", ...INPUT_TYPE }], outputs: [] },
    events: { publishes: [{ event_type_id: "host.stopped", type_version: 1 }] },
    agent: { roles: [] },
    methods: {},
    ui: uiOf({ contributions: [] }),
    routes: [route({ method: "TRACE" })],
    requires: [requirement()],
  });
  assert.equal(manifestProblems(broken), [
    `Action ${KEY} result_use reference is invalid`,
    unworded,
    "Action example.read uses undeclared permission storage:private",
    "Invalid input port name",
    "Cannot publish host reserved event host.stopped",
    "An Agent needs at least one role",
    "Skill declarations must be a list",
    `View main contribution ${NAMESPACE}.main is not declared in ui.contributions`,
    "Route example.list has invalid method",
    "Input ports require declaring artifact:read permission",
    "Input port Bad Name type example.input@1 is missing from artifacts.consumes and process_items.consumes",
  ].join(SEPARATOR));
});

// ---- (b) declarations in the current Manifest -----------------------------------------------------------------------------

type BlockFixture = Record<string, unknown> & { ui: Record<string, unknown> };
const BLOCKS: ReadonlyArray<readonly [string, (manifest: BlockFixture) => void]> = [
  ["ports", manifest => { manifest.ports = { inputs: [], outputs: [] }; }],
  ["events", manifest => { manifest.events = {}; }],
  ["routes", manifest => { manifest.routes = []; }],
  ["requires", manifest => { manifest.requires = []; }],
  ["agent", manifest => { Object.assign(manifest, agentParts(agentOf())); }],
  ["actions", manifest => { manifest.actions = []; }],
  ["judgment_uses", manifest => { manifest.judgment_uses = []; }],
  ["ui.views", manifest => { manifest.ui.views = []; }],
];

function blockFixture(): BlockFixture {
  return { ...declarationManifest(), ui: { contributions: [] } };
}

// ---- which rows go to which table (`databases.partition.moved`) -----------------------------------------------------------

const TWO_TABLES = "CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, amount TEXT); CREATE TABLE IF NOT EXISTS entries_2 (id TEXT PRIMARY KEY, number INTEGER, amount TEXT, currency TEXT);";
const STEP = { from: "entries", key: "id", to: "entries_2", to_key: "id" };
const movingManifest = (moved: unknown, more: Part = {}, schema = TWO_TABLES) => declarationManifest({ permissions: ["notes:read", "notes:write"].map(permission => ({ permission, reason: "Keeps notes" })),
  databases: { partition: { version: 1, read_permission: "notes:read", write_permission: "notes:write", schema, ...(moved === undefined ? {} : { moved }) } }, ...more });
/** What reading the Manifest, and then trying its schema out as an installation does, says is wrong: the code and what it is about. */
function movedRefused(manifest: Part): (string | undefined)[][] {
  try {
    const { databases } = parsePluginManifest(manifest);
    inspectPluginHomeSchema(databases!.partition!, { scratch: () => openHomeSqliteFile(":memory:"), objects: db => listSqliteObjects(db as DatabaseSync), shape: db => describeSqliteSchema(db as DatabaseSync) });
    return [];
  } catch (error) {
    assert.ok(error instanceof ActionError && error.code === "plugin.declaration_invalid", String(error));
    assert.equal(error.text_key, "common.error.invalid");
    const problems = error.details!.problems as PluginDeclarationProblem[];
    // Every one is said in each language, with all it names in its place.
    for (const { text_key, text_args } of problems) for (const locale of ["en", "zh", "ja"]) {
      const said = readWorkbenchText(text_key!, locale, textArgs(text_args!));
      assert.ok(!said.includes(text_key!) && !/[{}]/u.test(said) && Object.values(text_args!).every(name => said.includes(String(name))), `${locale} ${text_key}: ${said}`);
    }
    return problems.map(({ code, text_args }) => [code?.replace("plugin.declaration.", ""), ...Object.entries(text_args!).flatMap(([name, value]) => name === "path" ? [] : [String(value)])]);
  }
}

test("moved: the steps rows take are read as written, and a Manifest without any is as it was", () => {
  for (const moved of [undefined, [], [STEP], [STEP, { ...STEP, to: "ENTRIES_3" }]]) {
    const manifest = movingManifest(moved, {}, `${TWO_TABLES} CREATE TABLE IF NOT EXISTS entries_3 (id VARCHAR(40) PRIMARY KEY)`);
    assert.deepEqual([movedRefused(manifest), parsePluginManifest(manifest)], [[], manifest]);
  }
  assert.throws(() => parsePluginManifest(movingManifest(undefined, { databases: { partition: { ...(movingManifest([STEP]).databases as { partition: Part }).partition, moves: [] } } })), { code: "plugin.manifest_invalid" });
});

test("moved: a step that is not whole, goes nowhere, comes twice or takes a synced table is refused", () => {
  for (const moved of [STEP, "entries", [null], [{ from: "entries", key: "id", to: "entries_2" }], [{ ...STEP, key: 1 }], [{ ...STEP, to_key: "" }], [{ ...STEP, where: "amount > 0" }]]) assert.deepEqual(movedRefused(movingManifest(moved)), [["moved_invalid"]], JSON.stringify(moved));
  assert.deepEqual(movedRefused(movingManifest([STEP, { ...STEP, to: "Entries" }, { ...STEP, from: "ENTRIES", key: "ID" }])), [["moved_same_table", "entries"], ["moved_repeated", "ENTRIES", "entries_2"]]);
  const collection = { id: "entries", title: "Entries", schema_version: 1, requires: [] }, tracked = { table: "notes", key: [{ column: "id" }] };
  for (const [named, tracking] of [["entries", [{ ...tracked, table: "entries" }]], ["entries_2", [{ ...tracked, table: "entries_2" }]], ["entries", [{ ...tracked, lookup: { table: "entries", match: [{ column: "id", rowColumn: "entry" }] } }]]] as const) {
    assert.deepEqual(movedRefused(movingManifest([STEP], { sync: { protocol_version: 1, collections: [{ ...collection, tracking }] } })), [["moved_synced", named]]);
  }
  assert.deepEqual(movedRefused(movingManifest([STEP], { sync: { protocol_version: 1, collections: [{ ...collection, tracking: [tracked] }] } }, `${TWO_TABLES} CREATE TABLE notes (id TEXT PRIMARY KEY);`)), [], "another table may be synced");
});

test("moved: a table or a column that the schema beside it does not have, and an id that may repeat or would change its type, are refused before anything is installed", () => {
  assert.deepEqual(movedRefused(movingManifest([{ from: "entry", key: "id", to: "entries_3", to_key: "id" }, { ...STEP, key: "uuid", to_key: "nr" }])),
    [["moved_table_missing", "entry"], ["moved_table_missing", "entries_3"], ["moved_column_missing", "entries", "uuid"], ["moved_column_missing", "entries_2", "nr"]]);
  assert.deepEqual(movedRefused(movingManifest([{ ...STEP, to_key: "number" }])), [["moved_key_repeats", "entries_2", "number"], ["moved_key_type", "entries.id", "entries_2.number"]]);
});

test("N26: each extended declaration is read", () => {
  for (const [name, add] of BLOCKS) {
    const manifest = blockFixture();
    add(manifest);
    assert.equal(manifestProblems(manifest), "", name);
  }
});

test("ui.commands remains invalid even in the current format (BL-363)", () => {
  const manifest = blockFixture();
  manifest.ui.commands = [];
  assert.throws(() => parsePluginManifest(manifest), { code: "plugin.declaration_invalid", text_key: "common.error.invalid", message: /^ui\.commands\b.*obsolete/u });
});

// ---- (e) the shape checks that run before any declaration is read ---------------------------------------------------------

/** A background job the fixture Manifest may declare: it names no permission, since the fixture declares none. */
const JOB = { job_id: "follow", reason: "Follow what was accepted", permissions: [] };
type ManifestCode = "plugin.manifest_invalid" | "plugin.entrypoint_missing" | "plugin.permission_invalid" | "plugin.declaration_invalid";
const SHAPE_RULES: ReadonlyArray<{ rule: string; input: unknown; code: ManifestCode; problem: string | RegExp }> = [
  { rule: "not an object", input: null, code: "plugin.manifest_invalid", problem: /^Manifest .*object/u },
  { rule: "an array", input: [], code: "plugin.manifest_invalid", problem: /^Manifest .*object/u },
  { rule: "a publisher that is not an object", input: declarationManifest({ publisher: "example" }), code: "plugin.manifest_invalid", problem: /^publisher .*object/u },
  { rule: "a plugin_uuid that is not a UUID", input: declarationManifest({ plugin_uuid: "thing" }), code: "plugin.manifest_invalid", problem: /identity.*publisher.*name/u },
  { rule: "a blank name", input: declarationManifest({ name: " " }), code: "plugin.manifest_invalid", problem: /identity.*publisher.*name/u },
  { rule: "no entrypoint and nothing it declares instead", input: declarationManifest({ entrypoints: [] }), code: "plugin.declaration_invalid", problem: "A plugin without code entrypoints must declare at least one skill (methods) or scene pack (blueprint)" },
  { rule: "an entrypoint for an unknown deployment", input: declarationManifest({ entrypoints: [{ deployment: "edge", entrypoint: "./entry.mjs" }] }), code: "plugin.entrypoint_missing", problem: /one .*entrypoint.*deployment/u },
  { rule: "two entrypoints for one deployment", input: declarationManifest({ entrypoints: [{ deployment: "local", entrypoint: "./a.mjs" }, { deployment: "local", entrypoint: "./b.mjs" }] }), code: "plugin.entrypoint_missing", problem: /one .*entrypoint.*deployment/u },
  { rule: "permissions that are not a list", input: declarationManifest({ permissions: {} }), code: "plugin.permission_invalid", problem: /permissions .*array/u },
  { rule: "a permission without a reason", input: declarationManifest({ permissions: [{ permission: "artifact:read" }] }), code: "plugin.permission_invalid", problem: /permissions .*unique.*reason/u },
  { rule: "a permission marked required (install means grant: no permission is optional)", input: declarationManifest({ permissions: [{ permission: "artifact:read", required: true, reason: "x" }] }), code: "plugin.permission_invalid", problem: /permissions .*required/u },
  // Security review 12-05 item 4: read as the platform reads it, so a space before it or another letter case is no way past.
  ...["service:terminal:run", "local:files", "sessions:read", "dir:write:d1", "space:use:all", " Service:terminal:run", "LOCAL:files", "\tsessions:read"].map(permission => (
    { rule: `a platform-only capability ${permission} (X-3: only the person's stored allow gives it)`, input: declarationManifest({ permissions: [{ permission, reason: "x" }] }), code: "plugin.permission_invalid" as const, problem: new RegExp(`^Reserved capability ${permission} .*platform consent$`, "u") })),
  { rule: "a permission twice", input: declarationManifest({ permissions: [ARTIFACT_PERMISSIONS[0], ARTIFACT_PERMISSIONS[0]] }), code: "plugin.permission_invalid", problem: /permissions .*unique.*reason/u },
  { rule: "surface:browser without origins", input: declarationManifest({ permissions: [{ permission: "surface:browser", reason: "Show a site" }] }), code: "plugin.permission_invalid", problem: /surface:browser .*origins.*paths.*queries.*fragments/u },
  { rule: "surface:browser with an origin that has a path", input: declarationManifest({ permissions: [{ permission: "surface:browser", reason: "Show a site", origins: ["https://example.com/docs"] }] }), code: "plugin.permission_invalid", problem: /surface:browser .*origins.*paths.*queries.*fragments/u },
  { rule: "origins on another permission", input: declarationManifest({ permissions: [{ ...ARTIFACT_PERMISSIONS[0], origins: ["https://example.com"] }] }), code: "plugin.permission_invalid", problem: /Only surface:browser .*origins/u },
  { rule: "capabilities that are not an object", input: declarationManifest({ capabilities: [] }), code: "plugin.manifest_invalid", problem: /^capabilities .*object/u },
  { rule: "capabilities.provides that is not a list of strings", input: declarationManifest({ capabilities: { provides: "x" } }), code: "plugin.manifest_invalid", problem: /^capabilities\.provides .*array.*nonempty strings/u },
  { rule: "artifacts.produces that is not a list", input: declarationManifest({ artifacts: { produces: "x", consumes: [] } }), code: "plugin.manifest_invalid", problem: /^artifacts\.produces .*array/u },
  { rule: "an artifact type without an id", input: declarationManifest({ artifacts: { produces: [{ schema_version: 1 }], consumes: [] } }), code: "plugin.manifest_invalid", problem: /type ID .*positive integer schema_version/u },
  { rule: "an artifact type with schema_version 0", input: declarationManifest({ artifacts: { produces: [], consumes: [{ artifact_type_id: "example.input", schema_version: 0 }] } }), code: "plugin.manifest_invalid", problem: /type ID .*positive integer schema_version/u },
  { rule: "process_items that are not an object", input: declarationManifest({ process_items: "x" }), code: "plugin.manifest_invalid", problem: /^process_items .*object/u },
  { rule: "a process item type with schema_version 0", input: declarationManifest({ process_items: { produces: [{ artifact_type_id: "example.item", schema_version: 0 }], consumes: [] } }), code: "plugin.manifest_invalid", problem: /type ID .*positive integer schema_version/u },
  { rule: "ui that is not an object", input: declarationManifest({ ui: "x" }), code: "plugin.manifest_invalid", problem: /^ui .*object/u },
  { rule: "ui.contributions that is not a list of strings", input: declarationManifest({ ui: { contributions: [1] } }), code: "plugin.manifest_invalid", problem: /^ui\.contributions .*array.*nonempty strings/u },
  { rule: "background that is not an object", input: declarationManifest({ background: [] }), code: "plugin.declaration_invalid", problem: "background must be an object" },
  { rule: "background with a field it does not know", input: declarationManifest({ background: { jobs: [JOB], extra: 1 } }), code: "plugin.declaration_invalid", problem: "background does not accept these fields: extra" },
  { rule: "background without jobs", input: declarationManifest({ background: { jobs: [] } }), code: "plugin.declaration_invalid", problem: "background.jobs must declare at least one entry" },
  { rule: "a job_id that is not a lowercase name", input: declarationManifest({ background: { jobs: [{ ...JOB, job_id: "Follow" }] } }), code: "plugin.declaration_invalid", problem: "A background job's job_id must be a name starting with a lowercase letter, containing only lowercase letters, digits and hyphens" },
  { rule: "a job declared twice", input: declarationManifest({ background: { jobs: [JOB, JOB] } }), code: "plugin.declaration_invalid", problem: "Background job is repeated: follow" },
  { rule: "a job with a field it does not know", input: declarationManifest({ background: { jobs: [{ ...JOB, schedule: "hourly" }] } }), code: "plugin.declaration_invalid", problem: "Background job follow does not accept these fields: schedule" },
  { rule: "a job without a reason", input: declarationManifest({ background: { jobs: [{ ...JOB, reason: " " }] } }), code: "plugin.declaration_invalid", problem: "Background job follow must state its purpose (reason)" },
  { rule: "a job whose permissions are not strings", input: declarationManifest({ background: { jobs: [{ ...JOB, permissions: [1] }] } }), code: "plugin.declaration_invalid", problem: "Background job follow: permissions must be an array of strings" },
  { rule: "a job naming a permission the Manifest does not declare", input: declarationManifest({ background: { jobs: [{ ...JOB, permissions: ["storage:private"] }] } }), code: "plugin.declaration_invalid", problem: "Background job follow uses undeclared permission storage:private" },
  { rule: "a declaration problem is its own code", input: declarationManifest({ routes: [route({ method: "TRACE" })] }), code: "plugin.declaration_invalid", problem: "Route example.list has invalid method" },
];

for (const { rule, input, code, problem } of SHAPE_RULES) {
  test(`Manifest shape: ${rule}`, () => {
    assert.throws(() => parsePluginManifest(input), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, code);
      assert.equal(error.kind, "invalid");
      assert.equal(error.text_key, "common.error.invalid");
      if (typeof problem === "string") assert.deepEqual((error.details?.problems as readonly { reason: string }[]).map(item => item.reason), [problem]);
      else assert.match(error.message, problem);
      return true;
    });
  });
}

test("Manifest shape: a kind is an unknown top-level field", () => {
  assert.throws(() => parsePluginManifest(declarationManifest({ kind: "service" })), {
    code: "plugin.manifest_invalid", kind: "invalid", text_key: "common.plugin-manifest.unknown-top-level-field",
    text_args: { field: JSON.stringify("kind") }, details: { reason: "unknown_field", field: "kind" },
  });
});

test("Manifest shape: a plugin that promises other plugins nothing leaves capabilities out", () => {
  const { capabilities: _omitted, ...without } = declarationManifest();
  assert.equal(parsePluginManifest(without).capabilities, undefined);
});

test("Manifest shape: omitting optional publisher parses cleanly (Decision 70)", () => {
  const { publisher: _omitted, ...withoutPublisher } = declarationManifest();
  assert.doesNotThrow(() => parsePluginManifest(withoutPublisher));
});

test("Manifest shape: a current Manifest with every optional block spelled out parses and comes back as the same value", () => {
  const input = declarationManifest({
    permissions: [...ARTIFACT_PERMISSIONS, { permission: "surface:browser", reason: "Show a site", origins: ["https://example.com", "http://localhost:3000"] }],
    artifacts: CONSUMES_INPUT, actions: [OUTPUT_PREVIEW], process_items: { produces: [], consumes: [] }, ports: portsOf(),
    ui: { contributions: [] },
  });
  assert.equal(manifestProblems(input), "");
  assert.deepEqual(parsePluginManifest(input), input);
});


test("every bundled Manifest passes the same contract a new plugin must meet, including declared action permissions", () => {
  const failures = PAGE_REGISTRATIONS.flatMap(entry => {
    try {
      parsePluginManifest(entry.manifest);
      return [];
    } catch (error) {
      return [`${entry.manifest.plugin_uuid}: ${(error as Error).message}`];
    }
  });
  assert.deepEqual(failures, []);
});

// ---- scene content a plugin takes (`adopts`, 118-2) -------------------------------------------------------------------

test("adopts: each content type names the plugin's own actions, in the platform's fixed envelope around the declared body", () => {
  const body = { type: "object", properties: { text: { type: "string" } }, required: ["text"] } satisfies JsonSchema;
  const action = (name: string, read: boolean, input_schema: unknown, output_schema: unknown, over: Part = {}) => defined({
    kind: read ? "query" : "operation", effect: read ? "read" : "local_write", input_schema, output_schema, ...over }, { capability_id: `example.outline.${name}`, operation: read ? "query" : "command" });
  const actions = (over: Record<string, Part> = {}) => [
    action("adopt", false, contentAdoptionInputSchema(body), CONTENT_ADOPTION_RESULT_SCHEMA, over.adopt),
    action("read", true, contentAdoptionReadInputSchema(body), contentAdoptionReadOutputSchema(), over.read),
    action("revert", false, CONTENT_ADOPTION_REVERT_INPUT_SCHEMA, CONTENT_ADOPTION_REVERT_RESULT_SCHEMA, over.revert),
    action("offer", true, CONTENT_OFFER_INPUT_SCHEMA, contentOfferOutputSchema(body), over.offer),
  ];
  const offering = { offer: { capability_id: "example.outline.offer" } };
  const declared = (over: Part = {}) => ({ type: "example.outline.v1", title: { key: "common.connect" }, schema: body, adopt: { capability_id: "example.outline.adopt" },
    read: { capability_id: "example.outline.read" }, revert: { capability_id: "example.outline.revert" }, ...over });
  const verdict = (adopts: unknown, over?: Record<string, Part>) => manifestProblems(declarationManifest({ actions: actions(over), adopts }));
  assert.equal(verdict([declared()]), "");
  const { revert: _revert, ...withoutUndo } = declared();
  assert.equal(verdict([withoutUndo]), "", "taking content back is optional");
  assert.equal(verdict([declared(offering)]), "", "and so is letting it go along with a saved setup");
  for (const [adopts, over, expected] of [
    [{}, undefined, /adopts must be an array/],
    [[declared(), declared()], undefined, /same content type can only be declared once/],
    [[declared({ type: "outline" })], undefined, /<owner>\.<name>\.v<positive integer>/],
    [[declared({ adopt: { capability_id: "other.adopt" } })], undefined, /this plugin declares exactly once/],
    [[declared({ note: 1 })], undefined, /Unknown field/],
    [[declared()], { adopt: { audiences: ["agent"] } }, /audiences must include user/],
    [[declared()], { adopt: { effect: "external_send" } }, /can only write local data/],
    [[declared()], { read: { input_schema: { type: "object" } } }, /platform's fixed adoption schema/],
    [[declared()], { revert: { scope: "home" } }, /the same scope/],
    [[declared(offering)], { offer: { effect: "local_write" } }, /read-only query/],
    [[declared(offering)], { offer: { output_schema: { type: "object" } } }, /platform's fixed adoption schema/],
  ] as const) assert.match(verdict(adopts, over as Record<string, Part> | undefined), expected);
});
