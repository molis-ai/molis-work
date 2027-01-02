import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
// W3-05-1: the cross-reference checks on a group of action declarations (`inspectActionCrossReferences`, plugin SDK). A declaration
// that points at another action (undo, background job, fragment and subject options) or into its own output (the result object)
// is held to what it points at: the target is in the same registration, is the kind of action the pointer needs, is in the same
// scope, and the places named inside an input or an output are in the schema. Each rule has a group that passes and a group that
// breaks only that rule; what an author is told is written out in full, so a rule that is dropped or reworded fails here.
// The tests after the rule table show where the pass runs: a registration with the Kernel, and a Manifest when it is parsed, which is
// also how a plugin is installed and defined. The last test sweeps every bundled Manifest.
import assert from "node:assert/strict";
import test from "node:test";
import {
  ActionError, FRAGMENT_ANY_OBJECT, SUBJECT_CONTEXT_INPUT_SCHEMA, SUBJECT_CONTEXT_OUTPUT_SCHEMA, SUBJECT_CONTEXT_TYPE,
  SUBJECT_REFERENCE_TYPE, SUBJECT_STATE_INPUT_SCHEMA, SUBJECT_STATE_OUTPUT_SCHEMA, SUBJECT_STATE_TYPE,
  defineFragmentOffersAction, defineSubjectOffersAction,
  type ActionDefinition, type FragmentOfferChoice, type SubjectOfferChoice,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { inspectActionCrossReferences, inspectActionDeclarations, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { declarationManifest, manifestProblems, declarationIssues } from "./fixtures/declaration-manifest.js";

type Part = Record<string, unknown>;

/** A definition that passes every rule on its own; `over` replaces fields of its `action`, `top` those of the definition. */
function defined(id: string, operation: "command" | "query", over: Part = {}, top: Part = {}): Part {
  return {
    capability_id: id, operation,
    action: { title: id, description: id, kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write", scope: "project", permissions: [], subject_kinds: [],
      audiences: ["user"], input_schema: { type: "object" }, ...over },
    ...top,
  };
}

const ID = { type: "string" };
const NOTE_OUTPUT = { type: "object", properties: { note: { type: "object", properties: { id: ID, version: { type: "integer" } } } } };
const REMOVE_INPUT = { type: "object", properties: { note_id: ID }, required: ["note_id"] };
const undo = (over: Part = {}) => ({ capability_id: "notes.remove", input: { note_id: "note.id" }, ...over });
const add = (over: Part = {}) => defined("notes.add", "command", { output_schema: NOTE_OUTPUT, undo: undo(), ...over });
const remove = (over: Part = {}, top: Part = {}) => defined("notes.remove", "command", { input_schema: REMOVE_INPUT, ...over }, top);

const JOB_OUTPUT = { type: "object", properties: { run: { type: "object", properties: { jobId: ID } } } };
const job = (over: Part = {}) => ({ status: { capability_id: "jobs.status" }, id: "run.jobId", input: "id", state: "status", done: ["done"], failed: ["failed"], ...over });
const start = (over: Part = {}) => defined("jobs.start", "command", { output_schema: JOB_OUTPUT, background_job: job(), ...over });
const status = (over: Part = {}, top: Part = {}) => defined("jobs.status", "query", {
  input_schema: { type: "object", properties: { id: ID }, required: ["id"] }, output_schema: { type: "object", properties: { status: ID } }, ...over }, top);

const problems = (...definitions: unknown[]) => inspectActionCrossReferences(definitions);

// ---- undo ---------------------------------------------------------------------------------------------------------------------

test("an undo names another command of the same registration, fills its inputs from the output of the change, and a group that does is accepted", () => {
  assert.deepEqual(problems(add(), remove()), []);
  const many = defined("notes.remove-many", "command", { input_schema: { type: "object", properties: { ids: { type: "array", items: ID } }, required: ["ids"] } });
  assert.deepEqual(problems(add({ undo: undo({ capability_id: "notes.remove-many", input: { ids: ["note.id"] } }) }), many), [], "a one-item list wraps the value");
  assert.deepEqual(problems(add({ undo: undo({ capability_id: "notes.remove-many", input: { ids: ["note.key"] } }) }), many),
    ["Action notes.add: undo input position note.key is not in the contract of this output"], "the path inside the list is the one looked up");
  assert.deepEqual(problems(add({ undo: undo({ input: { note_id: "note.id", reason: "note.version" } }) }), remove({ input_schema: { ...REMOVE_INPUT, properties: { note_id: ID, reason: ID } } })), [],
    "an input the undo command takes but does not need may be filled");
});

test("134-4 a change is read back by a query of the same registration, filled whole from its output", () => {
  const read = (over: Part = {}, top: Part = {}) => defined("notes.change", "query", { input_schema: { type: "object", properties: { note_id: ID }, required: ["note_id"] }, ...over }, top);
  const seen = (change_view: unknown) => add({ undo: undefined, change_view });
  assert.deepEqual(problems(seen({ capability_id: "notes.change", input: { note_id: "note.id" } }), read()), []);
  assert.deepEqual(problems(seen({ capability_id: "notes.change", input: { note_id: "note.id" } })), ["Action notes.add change_view notes.change is not a query of the same provider and scope"]);
  assert.deepEqual(problems(seen({ capability_id: "notes.change", input: { id: "note.id" } }), read()), ["Action notes.add change_view does not fill the input of notes.change"]);
  assert.deepEqual(problems(seen({ capability_id: "notes.change", input: { note_id: "note.key" }, places: "note.places" }), read()),
    ["Action notes.add change_view path note.key is not in its output", "Action notes.add change_view path note.places is not in its output"]);
});

test("an undo whose command is not in the group, or is the change itself, is refused", () => {
  assert.deepEqual(problems(add()), ["Action notes.add: undo command notes.remove is not declared by the same provider"]);
  assert.deepEqual(problems(add({ undo: undo({ capability_id: "notes.add" }) })), ["Action notes.add: the undo command cannot be the action itself"]);
});

test("an undo command that is a query, or lives in another scope, is refused", () => {
  assert.deepEqual(problems(add(), remove({ kind: "query" }, { operation: "query" })), ["Action notes.add: undo command notes.remove is not a command of the same scope"]);
  assert.deepEqual(problems(add(), remove({ scope: "home" })), ["Action notes.add: undo command notes.remove is not a command of the same scope"]);
});

test("an undo command that runs a program, sends out, or deletes irreversibly is refused", () => {
  assert.deepEqual(problems(add(), remove({ effect: "read" })), []);
  assert.deepEqual(problems(add(), remove({ effect: "local_write" })), []);
  for (const effect of ["exec", "external_send", "destructive"] as const) {
    assert.deepEqual(problems(add(), remove({ effect })), ["Action notes.add: undo command notes.remove must only make a local change"], effect);
  }
});

test("an undo fills exactly the inputs its command takes: no field it does not take, none left out that it requires", () => {
  assert.deepEqual(problems(add({ undo: undo({ input: { note_id: "note.id", extra: "note.id" } }) }), remove()), ["Action notes.add: undo input field extra is not an input of notes.remove"]);
  assert.deepEqual(problems(add(), remove({ input_schema: { ...REMOVE_INPUT, properties: { note_id: ID, version: ID }, required: ["note_id", "version"] } })),
    ["Action notes.add: the undo input is missing required input version of notes.remove"]);
  assert.deepEqual(problems(add({ undo: undo({ input: { note_id: "note.id" } }) }), remove({ input_schema: { type: "object" } })),
    ["Action notes.add: undo input field note_id is not an input of notes.remove"], "an input that is not described is not an input");
});

test("the inputs an undo command takes and requires are read through its schema's branches: a branch's own requirement is no one's", () => {
  const branches = (required: boolean) => remove({ input_schema: { anyOf: [{ properties: { note_id: ID }, ...(required ? { required: ["note_id"] } : {}) }, { properties: { other: ID }, required: ["other"] }] } });
  assert.deepEqual(problems(add(), branches(true)), [], "a field of one branch is an input, and what only a branch requires is not required of every value");
  assert.deepEqual(problems(add({ undo: undo({ input: { other: "note.id" } }) }), branches(false)), []);
  const together = remove({ input_schema: { type: "object", allOf: [{ properties: { note_id: ID, reason: ID }, required: ["note_id", "reason"] }] } });
  assert.deepEqual(problems(add(), together), ["Action notes.add: the undo input is missing required input reason of notes.remove"], "what every branch of an allOf requires is required");
  const ref = { $ref: "#/definitions/reason" };
  for (const allOf of [[{ anyOf: [ref, {}] }, ref], [ref, { anyOf: [ref, {}] }]]) {
    const command = remove({ input_schema: { ...REMOVE_INPUT, allOf, definitions: { reason: { properties: { reason: ID }, required: ["reason"] } } } });
    assert.deepEqual(problems(add(), command), ["Action notes.add: the undo input is missing required input reason of notes.remove"]);
  }
  const referenced = remove({ input_schema: { $ref: "#/definitions/input", definitions: { input: REMOVE_INPUT } } });
  assert.deepEqual(problems(add(), referenced), []);
  assert.deepEqual(problems(add({ undo: undo({ input: { extra: "note.id" } }) }), referenced),
    ["Action notes.add: undo input field extra is not an input of notes.remove", "Action notes.add: the undo input is missing required input note_id of notes.remove"], "a reference is followed for both properties and requirements");
});

test("an undo reads its inputs from places the change's output declares", () => {
  const missing = "Action notes.add: undo input position note.id is not in the contract of this output";
  assert.deepEqual(problems(add({ output_schema: undefined }), remove()), [missing], "no output schema, nothing to read from");
  assert.deepEqual(problems(add({ output_schema: { type: "object" } }), remove()), [missing], "an open object declares no field");
  assert.deepEqual(problems(add({ output_schema: { type: "object", properties: { note: { type: "object", properties: { key: ID } } } } }), remove()), [missing]);
  assert.deepEqual(problems(add({ undo: undo({ input: { note_id: ["note.title"] } }) }), remove()), ["Action notes.add: undo input position note.title is not in the contract of this output"]);
});

// ---- background jobs ----------------------------------------------------------------------------------------------------------

test("a background job names a status query of the same registration that takes the job id and reports the state, and a group that does is accepted", () => {
  assert.deepEqual(problems(start(), status()), []);
});

test("a status query that is missing, is a command, or lives in another scope is refused", () => {
  const refused = "Action jobs.start: background task status query jobs.status is not declared by the same provider, or is not a query of the same scope";
  assert.deepEqual(problems(start()), [refused]);
  assert.deepEqual(problems(start(), status({ kind: "operation" }, { operation: "command" })), [refused]);
  assert.deepEqual(problems(start(), status({ scope: "home" })), [refused]);
});

test("the job id is read from the output of the command; the status query takes it in the named input and reports the state in the named output", () => {
  assert.deepEqual(problems(start({ output_schema: { type: "object", properties: { run: { type: "object" } } } }), status()), ["Action jobs.start: task id position run.jobId is not in the contract of this output"]);
  assert.deepEqual(problems(start({ background_job: job({ input: "job_id" }) }), status()), ["Action jobs.start: status query input position job_id is not in the input contract of jobs.status"]);
  assert.deepEqual(problems(start({ background_job: job({ state: "phase" }) }), status()), ["Action jobs.start: state position phase is not in the output contract of jobs.status"]);
  assert.deepEqual(problems(start(), status({ output_schema: undefined })), ["Action jobs.start: state position status is not in the output contract of jobs.status"]);
});

// ---- fragment and subject options ---------------------------------------------------------------------------------------------

const fragmentChoice: FragmentOfferChoice = { offer_id: "make", title: "Make", intent: "organize", apply: "record", hint: "Make something", action: { capability_id: "notes.make" } };
const fragments = (...choices: FragmentOfferChoice[]) => defineFragmentOffersAction("notes.fragments", [FRAGMENT_ANY_OBJECT], "Fragments", [], choices);
const subjectChoice: SubjectOfferChoice = { offer_id: "open", title: "Open", action: { capability_id: "notes.open" } };
const subjects = (...choices: SubjectOfferChoice[]) => defineSubjectOffersAction("notes.offers", ["note"], "Offers", [], choices);

test("each fragment option points at an action of the same registration and scope", () => {
  const make = defined("notes.make", "command");
  assert.deepEqual(problems(fragments(fragmentChoice), make), []);
  const refused = "Action notes.fragments: target action notes.make of fragment offer make is not declared by the same provider, or has a different scope";
  assert.deepEqual(problems(fragments(fragmentChoice)), [refused]);
  assert.deepEqual(problems(fragments(fragmentChoice), defined("notes.make", "command", { scope: "home" })), [refused]);
  assert.deepEqual(problems(fragments(fragmentChoice, { ...fragmentChoice, offer_id: "second", action: { capability_id: "notes.other" } }), make),
    ["Action notes.fragments: target action notes.other of fragment offer second is not declared by the same provider, or has a different scope"], "every option is read");
});

test("each subject option points at an action of the same registration and scope that handles the option's subject kinds", () => {
  const open = defined("notes.open", "command", { subject_kinds: ["note"] });
  assert.deepEqual(problems(subjects(subjectChoice), open), []);
  const refused = "Action notes.offers: target action notes.open of subject offer open is not declared by the same provider, or has a different scope";
  assert.deepEqual(problems(subjects(subjectChoice)), [refused]);
  assert.deepEqual(problems(subjects(subjectChoice), defined("notes.open", "command", { subject_kinds: ["note"], scope: "home" })), [refused]);
  const unsupported = "Action notes.offers: target action notes.open of subject offer open does not support the declared subject kinds";
  assert.deepEqual(problems(subjects(subjectChoice), defined("notes.open", "command", { subject_kinds: ["page"] })), [unsupported]);
  assert.deepEqual(problems(subjects(subjectChoice), defined("notes.open", "command", { subject_kinds: [] })), [], "a target that names no kinds handles any");
  assert.deepEqual(problems(subjects({ ...subjectChoice, subject_kinds: ["note"] }), defined("notes.open", "command", { subject_kinds: ["note", "page"] })), [], "it may handle more");
});

test("a subject option offered for fewer kinds than its query is held to those kinds", () => {
  const query = defined("notes.offers", "query", { subject_kinds: ["note", "page"], subject_offer_choices: [{ ...subjectChoice, subject_kinds: ["page"] }] });
  assert.deepEqual(problems(query, defined("notes.open", "command", { subject_kinds: ["page"] })), []);
  assert.deepEqual(problems(query, defined("notes.open", "command", { subject_kinds: ["note"] })),
    ["Action notes.offers: target action notes.open of subject offer open does not support the declared subject kinds"]);
});

test("a subject option offered for kinds its query does not have is the shape check's to report, not reported again here", () => {
  const open = defined("notes.open", "command", { subject_kinds: ["page"] });
  assert.deepEqual(problems(subjects({ ...subjectChoice, subject_kinds: ["undeclared-kind"] }), open), []);
  assert.deepEqual(problems(subjects({ ...subjectChoice, subject_kinds: [] }), open), []);
  assert.deepEqual(problems(subjects({ ...subjectChoice, subject_kinds: "note" as never }), open), []);
  assert.deepEqual(problems(defined("notes.offers", "query", { subject_kinds: "note", subject_offer_choices: [subjectChoice] }), open), []);
});

// ---- the result object --------------------------------------------------------------------------------------------------------

const subject = (resultSubject: unknown, over: Part = {}) => defined("notes.save", "command", { output_schema: NOTE_OUTPUT, result_subject: resultSubject, ...over });

test("a result object is read from places the output declares", () => {
  assert.deepEqual(problems(subject({ id: "note.id" })), []);
  const involved = { subject_kinds: ["folder", "note"] };
  assert.deepEqual(problems(subject({ kind: "note", id: "note.id" }, involved)), []);
  assert.deepEqual(problems(subject({ kind: "other", id: "note.id" }, involved)), ["Action notes.save: result subject kind must be one of the action's subject_kinds"]);
  assert.deepEqual(problems(subject({ id: "note.id", revision: "note.version" })), []);
  assert.deepEqual(problems(subject({ id: "note.key" })), ["Action notes.save: result subject position note.key is not in the output contract"]);
  assert.deepEqual(problems(subject({ id: "note.id", revision: "note.rev" })), ["Action notes.save: result subject position note.rev is not in the output contract"]);
  assert.deepEqual(problems(subject({ id: "note.key", revision: "note.rev" })), ["Action notes.save: result subject position note.key is not in the output contract", "Action notes.save: result subject position note.rev is not in the output contract"]);
  assert.deepEqual(problems(subject({ id: "note.id" }, { output_schema: undefined })), ["Action notes.save: result subject position note.id is not in the output contract"], "no output schema declares nothing");
  assert.deepEqual(problems(subject({ revision: "note.version" })), ["Action notes.save: result subject positions must be written as paths in the output"]);
  assert.deepEqual(problems(subject({ id: "note.id", revision: 3 })), ["Action notes.save: result subject positions must be written as paths in the output"]);
  assert.deepEqual(problems(subject({ id: "note.id", state: "note.version", made: true })), []);
  assert.deepEqual(problems(subject({ id: "note.id", state: "note.status" })), ["Action notes.save: result subject position note.status is not in the output contract"]);
  assert.deepEqual(problems(subject({ id: "note.id", made: { unless: "note.version" } })), []);
  assert.deepEqual(problems(subject({ id: "note.id", made: { unless: "note.again" } })), ["Action notes.save: result subject position note.again is not in the output contract"]);
  assert.deepEqual(problems(subject({ id: "note.id", made: false })), ["Action notes.save: result subject made must be true, { unless } or left out"]);
});

test("CORE-14 input_subject is validated against input_schema just like result_subject", () => {
  const inputSchema = { type: "object", properties: { doc_id: ID, expected_cursor: { type: "integer" }, target: { type: "object", properties: { id: ID, base_rev: ID } } } };
  const withInput = (inputSubject: unknown, over: Part = {}) => defined("notes.update", "command", { input_schema: inputSchema, input_subject: inputSubject, ...over });
  assert.deepEqual(problems(withInput({ id: "doc_id" })), []);
  assert.deepEqual(problems(withInput({ id: "doc_id", expected_revision: "expected_cursor" })), []);
  assert.deepEqual(problems(withInput({ id: "target.id", expected_revision: "target.base_rev" })), []);
  assert.deepEqual(problems(withInput({ id: "missing_id" })), ["Action notes.update: input subject position missing_id is not in the input contract"]);
  assert.deepEqual(problems(withInput({ id: "doc_id", expected_revision: "missing_rev" })), ["Action notes.update: input subject position missing_rev is not in the input contract"]);
  assert.deepEqual(problems(withInput("doc_id")), ["Action notes.update: the input subject declaration must be an object giving the input path of id (and optionally expected_revision)"]);
  assert.deepEqual(problems(withInput({ id: "doc_id", expected_revision: 3 })), ["Action notes.update: input subject positions must be written as paths in the input"]);
  for (const absent of [undefined, null]) assert.deepEqual(problems(withInput(absent)), []);
});

test("a result object that is not an object is refused, whatever it is: nothing else reports it, and at use the string would stop the Assistant after the change was made", () => {
  const notAnObject = "Action notes.save: the result subject declaration must be an object giving the output path of id (and optionally revision and state)";
  for (const declared of ["note.id", "", true, 0, 3, ["note.id"], []]) assert.deepEqual(problems(subject(declared)), [notAnObject], JSON.stringify(declared));
  for (const absent of [undefined, null]) assert.deepEqual(problems(subject(absent)), [], `${absent}: not declared`);
  assert.deepEqual(problems(subject(false)), [], "false: declared to answer with something else than its subject kind (134-4)");
  assert.deepEqual(problems(subject("note.id", { output_schema: undefined })), [notAnObject], "an output the declaration could not be found in does not add a second problem");
  assert.deepEqual(problems(subject("note.id", { title: "" })), [notAnObject], "it is reported with the body incomplete too: the shape check reports the body, not this");
});

test("a path is found through properties, branches and references inside the schema, and only there", () => {
  const found = (schema: unknown) => problems(subject({ id: "note.id" }, { output_schema: schema }));
  const note = { type: "object", properties: { id: ID } };
  assert.deepEqual(found({ anyOf: [{ type: "null" }, { type: "object", properties: { note } }] }), []);
  assert.deepEqual(found({ oneOf: [{ type: "object", properties: { note } }] }), []);
  assert.deepEqual(found({ allOf: [{ type: "object" }, { properties: { note } }] }), []);
  assert.deepEqual(found({ type: "object", properties: { note: { $ref: "#/definitions/note" } }, definitions: { note } }), []);
  assert.deepEqual(found({ type: "object", properties: { note: { $ref: "#/$defs/note" } }, $defs: { note } }), []);
  assert.deepEqual(found({ type: "object", properties: { note: { anyOf: [{ $ref: "#/$defs/note" }] } }, $defs: { note } }), []);
  assert.deepEqual(found({ $ref: "#/definitions/root", definitions: { root: { type: "object", properties: { note } } } }), []);
  assert.deepEqual(found({ type: "object", properties: { note: { $ref: "#/properties/other" }, other: note } }), [], "a pointer into the schema's own properties");
  assert.deepEqual(found({ type: "object", properties: { id: ID, note: { $ref: "#" } } }), [], "a schema that contains itself");
  assert.deepEqual(found({ type: "object", properties: { note: { $ref: "#/definitions/wrapper/properties/note" } }, definitions: { wrapper: { properties: { note } } } }), [], "a pointer of several steps");
  assert.deepEqual(found({ type: "object", properties: { note: { $ref: "#/definitions/a~1b" } }, definitions: { "a/b": note } }), [], "~1 is a slash in a pointer");
  assert.deepEqual(found({ type: "object", properties: { note: { $ref: "#/definitions/a~0b" } }, definitions: { "a~b": note } }), [], "~0 is a tilde");
  assert.deepEqual(found({ type: "object", properties: { note: { $ref: "#/definitions/a%20b" } }, definitions: { "a b": note } }), [], "a pointer in a URI is percent-decoded");
  const missing = ["Action notes.save: result subject position note.id is not in the output contract"];
  assert.deepEqual(found({ type: "object", properties: { note: { $ref: "other.json#/note" } } }), missing, "another document is not followed");
  assert.deepEqual(found({ type: "object", properties: { note: { $ref: "#/definitions/absent" } } }), missing);
  assert.deepEqual(found({ type: "object", properties: { note: { $ref: "#/definitions/%zz" } } }), missing, "a pointer that cannot be decoded names nothing");
  assert.deepEqual(found({ type: "object", patternProperties: { "^n": note } }), missing);
  assert.deepEqual(found({ type: "object", additionalProperties: note }), missing);
  assert.deepEqual(found({ type: "object", properties: { note: { type: "string" } } }), missing, "a leaf has no fields");
  assert.deepEqual(found({ $ref: "#", type: "object" }), missing, "a reference to itself ends");
  assert.deepEqual(found({ anyOf: [{ $ref: "#/anyOf/0" }] }), missing, "a reference loop ends");
});

// ---- shapes this pass leaves to the shape checks ----------------------------------------------------------------------------

test("a definition or a reference that is incomplete is skipped, never reported here or thrown on", () => {
  for (const whole of [undefined, null, 5, "actions", {}, [], [null, 5, "x", [], {}], [{ capability_id: "a" }], [{ capability_id: "a", action: 7 }],
    [{ capability_id: "a", action: {} }], [{ capability_id: "bad id!", action: {} }]]) {
    assert.deepEqual(inspectActionCrossReferences(whole), []);
  }
  const incomplete: Part[] = [
    add({ undo: undo({ input: {} }) }), add({ undo: undo({ input: { note_id: "not a path" } }) }), add({ undo: undo({ capability_id: 7 }) }),
    add({ undo: "notes.remove" }), add({ undo: undo({ input: [] }) }), add({ undo: undo({ input: { note_id: ["a.b", "c.d"] } }) }),
    { ...add(), operation: "query" },
    start({ background_job: job({ status: "jobs.status" }) }), start({ background_job: job({ id: 7 }) }), start({ background_job: job({ input: "not a path" }) }),
    start({ background_job: job({ state: undefined }) }), { ...start(), operation: "query" },
    defined("notes.offers", "query", { fragment_offer_choices: "all", subject_offer_choices: [null, 5, {}, { offer_id: "x" }, { offer_id: "x", action: {} }, { action: { capability_id: "a" } }] }),
  ];
  for (const definition of incomplete) {
    assert.deepEqual(problems(definition), [], JSON.stringify(definition));
    assert.notDeepEqual(inspectActionDeclarations([definition], undefined), [], `the shape check reports it: ${JSON.stringify(definition)}`);
  }
});

test("problems come in the order of the definitions, then undo, job, fragment options, subject options, result object; the first of a repeated definition counts", () => {
  const everything = defined("notes.all", "command", {
    output_schema: { type: "object" }, undo: undo({ capability_id: "notes.gone" }), background_job: job(), result_subject: { id: "note.id" },
    fragment_offer_choices: [fragmentChoice], subject_offer_choices: [subjectChoice],
  });
  assert.deepEqual(problems(everything, add()), [
    "Action notes.all: undo command notes.gone is not declared by the same provider",
    "Action notes.all: undo input position note.id is not in the contract of this output",
    "Action notes.all: background task status query jobs.status is not declared by the same provider, or is not a query of the same scope",
    "Action notes.all: task id position run.jobId is not in the contract of this output",
    "Action notes.all: target action notes.make of fragment offer make is not declared by the same provider, or has a different scope",
    "Action notes.all: target action notes.open of subject offer open is not declared by the same provider, or has a different scope",
    "Action notes.all: result subject position note.id is not in the output contract",
    "Action notes.add: undo command notes.remove is not declared by the same provider",
  ]);
  assert.deepEqual(problems(add(), remove(), add({ undo: undo({ capability_id: "notes.gone" }) })), [], "a repeat is the shape check's to report");
});

// ---- where the pass runs ------------------------------------------------------------------------------------------------------

const provider = { provider_id: "notes", title: "Notes", kind: "plugin" as const };
/** Registers the definitions with a Kernel the way a provider does, handlers that do nothing; returns what the Kernel says. */
function registered(...definitions: Array<Part | object>): ActionError | undefined {
  const typed = definitions as unknown as ActionDefinition[];
  try { new ActionService().registerProvider({ provider, definitions: typed, handlers: typed.map(definition => ({ ...definition, handle: () => ({}) })) }); return undefined; }
  catch (error) { if (error instanceof ActionError) return error; throw error; }
}

function refused(...definitions: Array<Part | object>) {
  const error = registered(...definitions);
  assert.ok(error);
  assert.equal(error.code, "actions.definition_invalid");
  assert.equal(error.text_key, "common.error.invalid");
  return error.cause;
}

// ---- the items of a list ------------------------------------------------------------------------------------------------------

test("a query that lists things says where the list is and what tells one item from another, all in its own output", () => {
  const item = { type: "object", properties: { id: ID, note: { type: "object", properties: { title: ID } } } }, output = (items: unknown) => ({ type: "object", properties: { found: { type: "object", properties: { items } }, total: ID } });
  const list = (over: Part = {}, items: unknown = { type: "array", items: item }) => defined("notes.list", "query", { output_schema: output(items), result_items: { list: "found.items", id: "id", title: "note.title", ...over } });
  assert.deepEqual(problems(list()), []);
  assert.deepEqual(problems(list({}, { type: "array", items: { anyOf: [{ type: "null" }, item] } })), [], "the item is read through its branches");
  assert.deepEqual(problems(list({ list: "items" })), ["Action notes.list: list position items is not in the contract of this output"]);
  assert.deepEqual(problems(list({ id: "key", title: "title" })), ["Action notes.list: each item of list found.items must declare key", "Action notes.list: each item of list found.items must declare title"]);
  assert.deepEqual(problems(list({}, item)), ["Action notes.list: each item of list found.items must declare id", "Action notes.list: each item of list found.items must declare note.title"], "one thing is not a list of them");
  for (const kind of [{ type: "object" }, { properties: { a: ID } }, { type: "boolean" }, {}]) assert.deepEqual(problems(list({ id: "key", title: undefined }, { type: "array", items: { properties: { key: kind } } })), ["Action notes.list: each item of list found.items must declare key"], "only a text or a number tells one from another");
  assert.deepEqual(problems(list({ id: "key", title: undefined }, { type: "array", items: { properties: { key: { anyOf: [{ type: "null" }, { type: "integer" }] } } } })), []);
  assert.deepEqual(problems(list({ id: ["note.title", "id"] })), []);
  assert.deepEqual(problems(list({ id: ["id", "key"] })), ["Action notes.list: each item of list found.items must declare key"], "each of the fields that only together tell it apart");
  const paged = (input: Part, answer: Part = { next_cursor: ID }) => defined("notes.list", "query", { input_schema: { type: "object", properties: input }, output_schema: { type: "object", properties: { items: { type: "array", items: item }, ...answer } }, result_items: { list: "items", id: "id", next: "after" } });
  assert.deepEqual(problems(paged({ after: ID })), []);
  for (const wrong of [paged({ cursor: ID }), paged({ after: ID }, {})]) assert.deepEqual(problems(wrong), ["Action notes.list: the paging input after or the output next_cursor is not declared"]);
  const shape = ["Action notes.list result_items must be on a query and give the dot path of a list in its output, and of the id (and title) inside one item; next and words name inputs"];
  for (const wrong of ["items", { list: "found.items" }, { list: "found.items[]", id: "id" }, { list: "found.items", id: "id", next: "" }, { list: "found.items", id: "id", words: "" }, { list: "found.items", id: [] }, { list: "found.items", id: ["id"] }]) assert.deepEqual(inspectActionDeclarations([defined("notes.list", "query", { output_schema: output({ type: "array", items: item }), result_items: wrong })], undefined), shape);
  assert.deepEqual(inspectActionDeclarations([defined("notes.list", "command", { output_schema: output({ type: "array", items: item }), result_items: { list: "found.items", id: "id" } })], undefined), shape);
});

test("the Kernel refuses a registration whose references do not hold, with the problems found", () => {
  assert.equal(registered(add(), remove()), undefined);
  assert.equal(registered(start(), status()), undefined);
  assert.deepEqual(refused(add()), ["Action notes.add: undo command notes.remove is not declared by the same provider"]);
  assert.deepEqual(refused(add(), remove({ scope: "home" })), ["Action notes.add: undo command notes.remove is not a command of the same scope"]);
  assert.deepEqual(refused(add({ output_schema: undefined }), remove()), ["Action notes.add: undo input position note.id is not in the contract of this output"]);
  assert.deepEqual(refused(start()), ["Action jobs.start: background task status query jobs.status is not declared by the same provider, or is not a query of the same scope"]);
  assert.deepEqual(refused(fragments(fragmentChoice)), ["Action notes.fragments: target action notes.make of fragment offer make is not declared by the same provider, or has a different scope"]);
  assert.deepEqual(refused(subjects(subjectChoice)), ["Action notes.offers: target action notes.open of subject offer open is not declared by the same provider, or has a different scope"]);
  assert.deepEqual(refused(subject({ id: "note.key" })), ["Action notes.save: result subject position note.key is not in the output contract"]);
  assert.deepEqual(refused(subject("note.id")), ["Action notes.save: the result subject declaration must be an object giving the output path of id (and optionally revision and state)"]);
});

test("the Kernel reports a shape problem and a reference problem together, shape first, and a shape problem alone when the definition is incomplete", () => {
  const untitled = defined("notes.untitled", "command", { title: "" });
  assert.deepEqual(refused(untitled), ["Action notes.untitled has incomplete input, output, permission, or display metadata"]);
  assert.deepEqual(refused(untitled, add()), ["Action notes.untitled has incomplete input, output, permission, or display metadata", "Action notes.add: undo command notes.remove is not declared by the same provider"]);
  assert.deepEqual(refused(add({ undo: undo({ input: { note_id: "not a path" } }) }), remove()), ["Action notes.add undo must be a reversible command declaring a same-provider undo capability_id and output paths for its input"]);
});

test("a Manifest whose references do not hold is not a Manifest: parsing it names the problems, and a group that holds parses", () => {
  assert.equal(manifestProblems(declarationManifest({ actions: [add(), remove()] })), "");
  assert.equal(manifestProblems(declarationManifest({ actions: [add()] })), "Action notes.add: undo command notes.remove is not declared by the same provider");
  assert.equal(manifestProblems(declarationManifest({ actions: [start(), status({ output_schema: undefined })] })),
    "Action jobs.start: state position status is not in the output contract of jobs.status");
  assert.equal(manifestProblems(declarationManifest({ actions: [defined("notes.untitled", "command", { title: "" }), add()] })),
    "Action notes.untitled has incomplete input, output, permission, or display metadata；Action notes.add: undo command notes.remove is not declared by the same provider");
  assert.equal(manifestProblems(declarationManifest({ actions: [subject("note.id")] })), "Action notes.save: the result subject declaration must be an object giving the output path of id (and optionally revision and state)");
  assert.throws(() => parsePluginManifest(declarationManifest({ actions: [add()] })), (error: unknown) => (error instanceof ActionError && error.kind === "invalid") && error.code === "plugin.declaration_invalid");
});

test("the Plugin Runtime does not install a plugin whose Manifest has a reference that does not hold", () => {
  const definition = (...actions: Part[]) => ({ manifest: declarationManifest({ actions }) as never, start: async () => ({ actions: [] }) });
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  assert.doesNotThrow(() => runtime.install({ definition: definition(add(), remove()), deployment: "local", grants: [] }));
  assert.throws(() => new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }).install({ definition: definition(add()), deployment: "local", grants: [] }),
    (error: unknown) => (error instanceof ActionError && error.kind === "invalid") && error.code === "plugin.declaration_invalid" && /undo command notes\.remove is not declared by the same provider/.test(declarationIssues(error)));
});

// ---- the bundled Manifests ----------------------------------------------------------------------------------------------------

test("every bundled Manifest's references hold, and the sweep sees each kind of reference", () => {
  const manifests = PAGE_REGISTRATIONS.map(entry => entry.manifest);
  const failures = manifests.flatMap(manifest => inspectActionCrossReferences(manifest.actions).map(problem => `${manifest.plugin_uuid}: ${problem}`));
  assert.deepEqual(failures, []);
  // The sweep means something only while the bundled set exercises each kind of reference the rules check.
  const actions = manifests.flatMap(manifest => (manifest.actions ?? []).map(definition => definition.action));
  const seen = {
    undo: actions.filter(action => action.undo).length,
    background_job: actions.filter(action => action.background_job).length,
    fragment_offer_choices: actions.flatMap(action => action.fragment_offer_choices ?? []).length,
    subject_offer_choices: actions.flatMap(action => action.subject_offer_choices ?? []).length,
    result_subject: actions.filter(action => action.result_subject).length,
    result_items: actions.filter(action => action.result_items).length,
  };
  for (const [kind, count] of Object.entries(seen)) assert.ok(count > 0, `no bundled Manifest declares ${kind}`);
});

test("A4-K state protocol accepts its query read for meaning and rejects context/state mixtures", () => {
  const definition: ActionDefinition = { capability_id: "example.state", operation: "query", action: {
    title: "状态", description: "只读状态", kind: "query", effect: "read", scope: "project", audiences: ["user", "agent"], permissions: ["artifact:read"], subject_kinds: ["document"],
    input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_STATE_TYPE, input_schema: SUBJECT_STATE_INPUT_SCHEMA, output_schema: SUBJECT_STATE_OUTPUT_SCHEMA,
  } };
  assert.deepEqual(inspectActionDeclarations([definition], []), []);
  // Meaning, not bytes: the same schemas with keys in another order and descriptions added, or an input that also takes optional fields.
  const reordered = (schema: Record<string, unknown>) => ({ description: "说明", ...Object.fromEntries(Object.entries(schema).reverse()) });
  for (const action of [
    { ...definition.action, input_schema: reordered(SUBJECT_STATE_INPUT_SCHEMA), output_schema: reordered(SUBJECT_STATE_OUTPUT_SCHEMA) },
    { ...definition.action, input_schema: SUBJECT_CONTEXT_INPUT_SCHEMA },
  ]) assert.deepEqual(inspectActionDeclarations([{ ...definition, action }], []), [], JSON.stringify(action));
  for (const action of [
    { ...definition.action, input_type: "example.other" },
    { ...definition.action, output_schema: SUBJECT_CONTEXT_OUTPUT_SCHEMA },
    { ...definition.action, input_schema: { type: "object", properties: {} } },
    { ...definition.action, output_type: SUBJECT_CONTEXT_TYPE },
    { ...definition.action, scope: "home" as const },
  ]) assert.ok(inspectActionDeclarations([{ ...definition, action }], []).length, JSON.stringify(action));
  assert.ok(inspectActionDeclarations([{ ...definition, operation: "command" }], []).length);
  assert.deepEqual(inspectActionDeclarations([{ ...definition, action: { ...definition.action, output_type: SUBJECT_CONTEXT_TYPE, input_schema: SUBJECT_CONTEXT_INPUT_SCHEMA, output_schema: SUBJECT_CONTEXT_OUTPUT_SCHEMA } }], []), [], "existing context contract stays valid");
});
