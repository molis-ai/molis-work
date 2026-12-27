import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { registration as coding } from "@molis-ai/molis-work-plugin-coding/registration";
import { registration as git } from "@molis-ai/molis-work-plugin-git/registration";
import { registration as diff } from "@molis-ai/molis-work-plugin-diff/registration";
import { registration as inbox } from "@molis-ai/molis-work-plugin-inbox/registration";
import { registration as schedule } from "@molis-ai/molis-work-plugin-schedule/registration";
import { registration as issues } from "@molis-ai/molis-work-plugin-issues/registration";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { ActionError, intakeMaterial } from "@molis-ai/molis-work-contracts/platform/actions";
// W3-05-2: a 成果 type is declared with a display name and the plugin's own actions (AGENTS.md「成果库」, specs/artifact-positioning
// A1/A4b/A7). Until now only the built-in plugins were held to it, and only by a test (`artifact-type-gate`); a Manifest parsed
// anywhere else - a Runtime install, a generated plugin, the CLI, the sample - could produce a type nobody could read. The rule is
// now part of Manifest parsing, so every route that reads a Manifest applies it. It adds no error code: the author gets
// `plugin.declaration_invalid` with the problems joined, like every other declaration rule.
import assert from "node:assert/strict";
import test from "node:test";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { defineArtifactCompareAction, defineArtifactContinueAction, defineArtifactPinAction, defineArtifactPreviewAction, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { artifactPreview } from "./fixtures/artifact-preview.js";
import { DECLARATION_PLUGIN_ID, declarationManifest, manifestProblems, declarationIssues } from "./fixtures/declaration-manifest.js";

type Part = Record<string, unknown>;
const ID = DECLARATION_PLUGIN_ID;
const SEPARATOR = "；";
const TYPE_ID = "97e2a094-a1e6-4560-8113-8511a1d57858";
const KEY = `${TYPE_ID}@1`;

const preview = defineArtifactPreviewAction(`${ID}.preview`, "笔记", []);
const pin = defineArtifactPinAction(`${ID}.pin`, "note", "笔记", []);
const compare = defineArtifactCompareAction(`${ID}.compare`, "笔记", []);
// 「从这一版继续」 is the continue action's intake (contract-design §2.3): the types it continues from are named there, not on the type.
const resume = defineArtifactContinueAction(`${ID}.continue`, "笔记", [], { item_kind: "note", artifact_types: [{ artifact_type_id: TYPE_ID, schema_version: 1 }] });
const resumeFrom = (artifact_types: { artifact_type_id: string; schema_version: number }[], id = `${ID}.continue`) =>
  defineArtifactContinueAction(id, "笔记", [], { item_kind: "note", artifact_types });
const reference = (action: { capability_id: string }) => ({ capability_id: action.capability_id });
const ref = (action: { capability_id: string }) => `${action.capability_id}`;
/** A copy of an action definition with fields of its `action` replaced. */
const altered = (definition: { action: object }, over: Part, top: Part = {}): Part => ({ ...definition, ...top, action: { ...definition.action, ...over } });
/** The same action as the other operation, consistent in itself (an operation that disagrees with its kind is a shape problem of its own). */
const asCommand = (definition: { action: object }): Part => altered(definition, { kind: "operation", effect: "local_write" }, { operation: "command" });
const asQuery = (definition: { action: object }): Part => altered(definition, { kind: "query" }, { operation: "query" });

const ALL = [preview, pin, compare, resume];
/** A type that names every action it can: the baseline each rule below breaks in one place. */
const noteType = (over: Part = {}): Part => ({
  artifact_type_id: TYPE_ID, schema_version: 1, title: "笔记",
  preview: reference(preview), pin: reference(pin), compare: reference(compare), ...over,
});
/** A Manifest producing the type (and consuming `consumes`), with `actions` as its action list. */
function producing(type: Part, actions: ReadonlyArray<unknown> = ALL, consumes: ReadonlyArray<unknown> = []): Record<string, unknown> {
  return declarationManifest({ actions, artifacts: { produces: [type], consumes } });
}
/** The code and message a Manifest is refused with, or null when it parses. */
function refusal(input: unknown): { code: string; message: string } | null {
  try { parsePluginManifest(input); return null; } catch (error) {
    if ((error instanceof ActionError && ["plugin.manifest_invalid","plugin.entrypoint_missing","plugin.permission_invalid","plugin.declaration_invalid"].includes(error.code) && error.kind === "invalid")) return { code: error.code, message: declarationIssues(error) };
    throw error;
  }
}
function assertRefused(input: unknown, problems: string[]): void {
  assert.deepEqual(refusal(input), { code: "plugin.declaration_invalid", message: problems.join(SEPARATOR) });
}

test("a type with every action it can name, produced and consumed, parses", () => {
  assert.equal(manifestProblems(producing(noteType())), "");
  assert.equal(manifestProblems(producing({ artifact_type_id: TYPE_ID, schema_version: 1, title: "笔记", preview: reference(preview) }, [preview])), "", "name and preview are all a type needs");
  assert.equal(manifestProblems(declarationManifest({ actions: [resumeFrom([{ artifact_type_id: "other.file", schema_version: 1 }])], artifacts: { produces: [], consumes: [{ artifact_type_id: "other.file", schema_version: 1 }] } })), "", "a plugin can continue from a type it only reads");
});

test("a plugin can offer separate continue actions for the kinds it owns", () => {
  const types = [TYPE_ID, "notes.calendar"].map(artifact_type_id => ({ artifact_type_id, schema_version: 1 }));
  const calendar = defineArtifactContinueAction("11111111-1111-4111-8111-111111111112.calendar.continue", "Calendar", [], { item_kind: "event", artifact_types: [types[1]!] });
  assert.equal(manifestProblems(declarationManifest({ actions: [resume, calendar], artifacts: { produces: [], consumes: types } })), "");
});

const publishNote = { kind: "note", pin_action: ref(pin), preview_action: ref(preview), continue_action: ref(resume) };
test("execution and routing plugins do not offer objects for publication", () => {
  for (const { manifest } of [coding, git, diff, inbox, schedule, issues]) {
    assert.equal(parsePluginManifest(manifest).push, undefined, manifest.plugin_uuid);
  }
});

const publishing = (...kinds: unknown[]) => ({ ...producing(noteType()), push: { kinds } });

test("push accepts a producer's three artifact roles with or without local references", () => {
  const local_refs = [{ path: "/folder_id", on_push: "strip" }, { path: "/source/goal_id", on_push: "strip" }, { path: "/links", on_push: "remap" }];
  for (const entry of [publishNote, { ...publishNote, local_refs }]) {
    assert.deepEqual(parsePluginManifest(publishing(entry)).push?.kinds, [entry]);
  }
  const reader = declarationManifest({ actions: ALL, artifacts: { produces: [], consumes: [{ artifact_type_id: TYPE_ID, schema_version: 1 }] } });
  assert.doesNotThrow(() => parsePluginManifest(reader));
  assert.match(manifestProblems({ ...reader, push: { kinds: [publishNote] } }), /push.*artifacts\.produces/u);
});

test("push only accepts distinct, named kinds and their declared fields", () => {
  assert.match(manifestProblems({ ...producing(noteType()), push: { kinds: [publishNote], extra: true } }), /push/u);
  assert.match(manifestProblems(publishing(publishNote, publishNote)), /push\.kinds.*repeated/u);
  for (const kind of [undefined, "", "Bad-kind", 1]) {
    assert.match(manifestProblems(publishing({ ...publishNote, kind })), /push\.kinds/u);
  }
  for (const [field, value] of Object.entries({ export_action: ref(pin), put_action: ref(resume), revision: "/revision", children: ["comment"], extra: true })) {
    assert.ok(manifestProblems(publishing({ ...publishNote, [field]: value })).includes(field), field);
  }
});

test("push requires each role to name the plugin's own action of the right shape and the pin to cover the kind", () => {
  for (const [field, role, wrongRole] of [["pin_action", pin, resume], ["preview_action", preview, compare], ["continue_action", resume, pin]] as const) {
    for (const id of [undefined, reference(role), "other.missing", ref(wrongRole)]) {
      assert.ok(manifestProblems(publishing({ ...publishNote, [field]: id })).includes(field), field);
    }
    const capability_id = `${ID}.wrong`;
    const wrongOperation = role.operation === "command" ? asQuery(role) : asCommand(role);
    for (const invalid of [wrongOperation, altered(role, { output_type: "other.output" })]) {
      const manifest = producing(noteType(), [...ALL, { ...invalid, capability_id }]);
      const push = { kinds: [{ ...publishNote, [field]: capability_id }] };
      assert.ok(manifestProblems({ ...manifest, push }).includes(field), field);
    }
  }
  assert.match(manifestProblems(publishing({ ...publishNote, kind: "page" })), /pin_action.*subject_kinds/u);
});

test("push rejects malformed local references", () => {
  const valid = { path: "/folder_id", on_push: "strip" };
  for (const local_refs of [valid, [null], [{ ...valid, path: "folder_id" }], [{ ...valid, on_push: "keep" }], [{ ...valid, on_push: ["remap"] }], [{ ...valid, extra: true }]]) {
    assert.match(manifestProblems(publishing({ ...publishNote, local_refs })), /local_refs/u);
  }
});

// ---- (a) the name and the preview ------------------------------------------------------------------------------------

test("a produced type without a display name is refused", () => {
  assertRefused(producing(noteType({ title: undefined })), [`Artifact type ${KEY} is missing its display name (title)`]);
  assertRefused(producing(noteType({ title: "  " })), [`Artifact type ${KEY} is missing its display name (title)`]);
  assertRefused(producing(noteType({ title: 7 })), [`Artifact type ${KEY} is missing its display name (title)`]);
});

test("a produced type without a preview action is refused", () => {
  assertRefused(producing(noteType({ preview: undefined })), [`Artifact type ${KEY} is missing its preview action (preview)`]);
  assertRefused(producing(noteType({ preview: "preview" })), [`Artifact type ${KEY} is missing its preview action (preview)`]);
});

test("a preview that is not one of the plugin's own preview queries is refused", () => {
  const wrong = (action: { capability_id: string }) => `Artifact type ${KEY}: preview action ${action.capability_id} is not a preview query declared by this plugin`;
  assertRefused(producing(noteType({ preview: { capability_id: `${ID}.nowhere` } })), [`Artifact type ${KEY}: preview action ${ID}.nowhere is not a preview query declared by this plugin`]);
  assertRefused(producing(noteType({ preview: reference(compare) })), [wrong(compare)]);
  assertRefused(producing(noteType({ preview: reference(pin) })), [wrong(pin)]);
  assertRefused(producing(noteType({ preview: reference(preview) }), [asCommand(preview), pin, compare, resume]), [wrong(preview)]);
  assertRefused(producing(noteType({ preview: reference(preview) }), [pin, compare, resume]), [wrong(preview)]);
});

// ---- (b) fixing on the spot, comparing and continuing -----------------------------------------------------------------

test("a type that can be pinned on the spot has a compare action, and the pin is for one kind of object", () => {
  assertRefused(producing(noteType({ compare: undefined })), [`Artifact type ${KEY} can be pinned on the spot, so it must declare a compare action (compare)`]);
  const twoKinds = altered(pin, { subject_kinds: ["note", "page"] });
  assertRefused(producing(noteType(), [preview, twoKinds, compare, resume]), [`Artifact type ${KEY}: pin action ${ref(pin)} must apply to exactly one kind of object`]);
  assertRefused(producing(noteType(), [preview, altered(pin, { subject_kinds: [] }), compare, resume]), [`Artifact type ${KEY}: pin action ${ref(pin)} must apply to exactly one kind of object`]);
  assert.equal(manifestProblems(producing(noteType({ pin: undefined, compare: undefined }), [preview])), "", "a type nobody pins on the spot needs no compare");
});

test("a pin or compare that is not the plugin's own action of that kind is refused", () => {
  assertRefused(producing(noteType({ pin: reference(preview) })), [`Artifact type ${KEY}: pin action ${ref(preview)} is not a pin command declared by this plugin`]);
  assertRefused(producing(noteType({ pin: { capability_id: `${ID}.nowhere` } })), [`Artifact type ${KEY}: pin action ${ID}.nowhere is not a pin command declared by this plugin`]);
  assertRefused(producing(noteType({ compare: reference(preview) })), [`Artifact type ${KEY}: compare action ${ref(preview)} is not a compare query declared by this plugin`]);
  assertRefused(producing(noteType(), [preview, pin, asCommand(compare), resume]), [`Artifact type ${KEY}: compare action ${ref(compare)} is not a compare query declared by this plugin`]);
  assertRefused(producing(noteType(), [preview, asQuery(pin), compare, resume]), [`Artifact type ${KEY}: pin action ${ref(pin)} is not a pin command declared by this plugin`]);
});

test("a continue intake names only types this Manifest produces or reads, each once, on a continue command; a type no longer names it", () => {
  const read = (actions: ReadonlyArray<unknown>, types: Part[] = [{ artifact_type_id: "other.file", schema_version: 2 }]) => declarationManifest({ actions, artifacts: { produces: [], consumes: types } });
  const other = { artifact_type_id: "other.file", schema_version: 2 };
  assert.equal(manifestProblems(read([resumeFrom([other])])), "");
  assertRefused(read([resumeFrom([{ artifact_type_id: "other.file", schema_version: 3 }])]), [`Action ${ref(resume)} continues from artifact other.file@3, but this Manifest does not declare that type in artifacts.produces or consumes`]);
  assertRefused(read([resumeFrom([other, other])]), [`Action ${ref(resume)}: its intake lists the same artifact type more than once`]);
  assertRefused(read([altered(resumeFrom([other]), { input_type: undefined })]), [`Action ${ref(resume)} accepts artifacts but does not match defineArtifactContinueAction`]);
  assertRefused(read([resumeFrom([other])], [{ ...other, continue: reference(resume) }]),
    [`Artifact type other.file@2 no longer declares continue: "continue from this version" goes on the intake of the continuing action (accepts: [{ kind: "artifact", artifact_types, file? }], contract-design §2.3)`]);
  assert.equal(manifestProblems(read([])), "", "a type that is only read needs nothing");
});

// ---- (c) the reasons come together, in the order the type is read -------------------------------------------------------

test("every problem of every type is reported, produced types first, each in the order name, preview, pin, compare; then fields a type no longer carries; then continue intakes", () => {
  const second = { artifact_type_id: "example.other", schema_version: 3, title: "", compare: reference(preview), continue: reference(pin) };
  const input = declarationManifest({
    actions: [preview, pin, compare, resumeFrom([{ artifact_type_id: TYPE_ID, schema_version: 1 }, { artifact_type_id: "missing.type", schema_version: 1 }])],
    artifacts: {
      produces: [noteType({ title: undefined, preview: undefined, pin: reference(compare), compare: undefined }), second],
      consumes: [{ artifact_type_id: "other.file", schema_version: 1, continue: reference(compare) }],
    },
  });
  const gone = (key: string) => `Artifact type ${key} no longer declares continue: "continue from this version" goes on the intake of the continuing action (accepts: [{ kind: "artifact", artifact_types, file? }], contract-design §2.3)`;
  assertRefused(input, [
    `Artifact type ${KEY} is missing its display name (title)`,
    `Artifact type ${KEY} is missing its preview action (preview)`,
    `Artifact type ${KEY}: pin action ${ref(compare)} is not a pin command declared by this plugin`,
    `Artifact type ${KEY} can be pinned on the spot, so it must declare a compare action (compare)`,
    "Artifact type example.other@3 is missing its display name (title)",
    "Artifact type example.other@3 is missing its preview action (preview)",
    `Artifact type example.other@3: compare action ${ref(preview)} is not a compare query declared by this plugin`,
    gone("example.other@3"),
    gone("other.file@1"),
    `Action ${ref(resume)} continues from artifact missing.type@1, but this Manifest does not declare that type in artifacts.produces or consumes`,
  ]);
});

test("the artifact problems come after the ones the other declarations raise, in the same message", () => {
  const input = declarationManifest({
    actions: [preview, { capability_id: `${ID}.broken`, action: 5 }],
    artifacts: { produces: [noteType({ title: undefined })], consumes: [] },
  });
  assertRefused(input, [
    `Action ${ID}.broken has incomplete input, output, permission, or display metadata`,
    `Artifact type ${KEY} is missing its display name (title)`,
    `Artifact type ${KEY}: pin action ${ref(pin)} is not a pin command declared by this plugin`,
    `Artifact type ${KEY}: compare action ${ref(compare)} is not a compare query declared by this plugin`,
  ]);
});

test("declarations that are not what the shape rules expect do not make the check throw", () => {
  for (const actions of [undefined, [], {}, [null], [5], [{ capability_id: preview.capability_id }], [{ ...preview, action: null }]]) {
    const verdict = refusal(declarationManifest({ ...(actions === undefined ? {} : { actions }), artifacts: { produces: [noteType()], consumes: [] } }));
    assert.equal(verdict?.code, "plugin.declaration_invalid", JSON.stringify(actions));
  }
  assert.equal(refusal(declarationManifest({ artifacts: { produces: [noteType({ preview: null, pin: 1, compare: [], continue: "x" })], consumes: [] }, actions: ALL }))?.code, "plugin.declaration_invalid");
});

test("N26: produced and consumed types require declarations for the actions they name", () => {
  const input = (artifacts: Part) => declarationManifest({ artifacts, actions: [] });
  const result = (artifacts: Part) => manifestProblems(input(artifacts));
  assert.match(result({ produces: [{ artifact_type_id: TYPE_ID, schema_version: 1 }], consumes: [] }), /is missing its display name/);
  assert.match(result({ produces: [noteType()], consumes: [] }), /is not a preview query declared by this plugin/);
  assert.match(result({ produces: [noteType({ preview: undefined })], consumes: [] }), /preview/);
  assert.equal(result({ produces: [], consumes: [{ artifact_type_id: "other.file", schema_version: 1 }] }), "");
  assert.equal(result({ produces: [], consumes: [] }), "");
  assert.match(result({ produces: [], consumes: [{ artifact_type_id: "other.file", schema_version: 1, continue: reference(resume) }] }), /no longer declares continue/);
});

// ---- (e) Runtime applies it on install, from the same parser ------------------------------------------------------------

function definitionOf(manifest: Record<string, unknown>): PluginDefinition {
  return { manifest: manifest as unknown as PluginManifest, async start() { return { contribution_id: ID }; } } as unknown as PluginDefinition;
}

test("Runtime refuses to install a plugin whose type has no preview, and installs one that has", () => {
  const unreadable = definitionOf(declarationManifest({ artifacts: { produces: [{ artifact_type_id: TYPE_ID, schema_version: 1, title: "笔记" }], consumes: [] } }));
  assert.throws(() => new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }).install({ definition: unreadable, deployment: "local" }),
    (error: unknown) => (error instanceof ActionError && error.kind === "invalid") && error.code === "plugin.declaration_invalid" && declarationIssues(error).includes(`Artifact type ${KEY} is missing its preview action (preview)`));
  const note = artifactPreview(ID, TYPE_ID);
  const readable = definitionOf(declarationManifest({ actions: [note.definition], artifacts: { produces: [note.type], consumes: [] } }));
  assert.equal(new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }).install({ definition: readable, deployment: "local" }).install.plugin_id, ID);
});

// ---- (f) the bundled plugins already meet it ----------------------------------------------------------------------------

test("every bundled Manifest parses under the rule, and the sweep covers every kind of type action", () => {
  const manifests = PAGE_REGISTRATIONS.map(entry => entry.manifest);
  assert.deepEqual(manifests.flatMap(manifest => { const verdict = manifestProblems(manifest); return verdict ? [`${manifest.plugin_uuid}: ${verdict}`] : []; }), []);
  const types = manifests.flatMap(manifest => [...manifest.artifacts.produces, ...manifest.artifacts.consumes]) as Array<Part>;
  for (const action of ["preview", "pin", "compare"]) assert.ok(types.some(type => type[action] !== undefined), `no bundled type declares ${action}`);
  assert.ok(manifests.some(manifest => manifest.actions?.some(item => intakeMaterial(item.action.intake, "artifact"))), "no bundled plugin declares a continue intake");
});
