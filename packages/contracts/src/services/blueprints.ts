import { blueprintDraftSourceSchema, objectSchema } from "../platform/shared-helpers.js";
import { ACTION_REFERENCE_SCHEMA, ACTION_SUBJECT_SCHEMA, inputSchemaFor, type ActionAudience, type ActionDefinition, type ActionSchema, type ActionSubject, type ExactActionReference, type InferActionInput } from "../platform/actions.js";
import { defineErrorCodes } from "../platform/action-errors-and-client.js";
import { ADOPTION_OUTCOMES, ADOPTION_REVISION_SCHEMA, BLUEPRINT_PART_ORIGIN_SCHEMA, BLUEPRINT_SOURCE_SCHEMA, type AdoptionOutcome, type AdoptionRevision, type Blueprint, type BlueprintAsk, type BlueprintOpening, type BlueprintPartOrigin, type BlueprintProposal, type BlueprintSource } from "../platform/blueprints.js";
import type { JsonValue } from "../platform/json.js";
import { NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES } from "../platform/refresh.js";
import { type TextArgs, LOCALE_TAG, OWNED_TEXT_REF_SCHEMA, TEXT_REF_SCHEMA, type OwnedTextRef, type TextRef } from "../platform/ui-surface-types.js";
import type { PluginDeclarationProblem } from "../platform/plugin-core-specs.js";
import { SETTINGS_CONSEQUENCES, SETTINGS_LAYERS, SETTINGS_SOURCES, type SettingConsequence, type SettingLayer, type SettingSource } from "../platform/settings.js";

/** Shared provider of public scene actions. */
export const BLUEPRINTS_PROVIDER_ID = "system.blueprints";

/**
 * The scene owner's refusals (specs/scene-and-page-contract/spec.md, the error-model paragraph of section 13): a part whose owner does
 * not declare it, a step whose owner revision moved, and a dependency that is not installed. A preview does not expire: the owner revisions it was made on are checked again when it is applied.
 * Declared once, so callers of the `system.blueprints` provider (a workflow, a Skill, the interface) can tell them apart.
 */
export const blueprintsErrors = /* @__PURE__ */ defineErrorCodes("blueprints", {
  part_unsupported: "invalid",
  step_conflict: "conflict",
  dependency_unmet: "unavailable",
  /** The draft was saved again after the save that is to be taken back. */
  draft_changed: "conflict",
});

type DraftSource = Extract<BlueprintSource, { kind: "draft" }>;
type PackageSource = Extract<BlueprintSource, { kind: "package" }>;
export type BlueprintSavedSource = Extract<BlueprintSource, { kind: "saved" }>;
export type BlueprintDraftSaveInput<Body = Blueprint> = {
  blueprint: Body;
  draft_id?: string;
  /** Informational only (D6): local draft saves succeed last-write-wins and say how the save is taken back (`undo`). */
  expected_revision?: number | null;
};
export interface BlueprintDraftReadInput { draft_id: string }
export interface BlueprintDraftSnapshot { source: DraftSource; blueprint: Blueprint; locale: string }
export interface BlueprintDraftUndo { draft_id: string; revision: number; previous?: BlueprintDraftSnapshot }
export interface BlueprintDraftResult {
  draft: BlueprintDraftSnapshot;
  /** What `blueprints.drafts.restore` takes back: this save, with the draft it replaced; a new one had none. */
  undo: BlueprintDraftUndo;
  /** Non-blocking blueprint inspection warnings saved with an incomplete draft (`data-03`); enforced on adoption preview. */
  warnings?: readonly PluginDeclarationProblem[];
}

export type BlueprintAdoptionTarget =
  | { kind: "personal" | "current_project" }
  | { kind: "new_project"; display_name: string };
export type BlueprintAdoptedTarget = { kind: "personal" } | { kind: "project"; project_id: string };

export type BlueprintPreviewSelection =
  | { kind: "create" }
  | { kind: "reuse" | "update"; subject: ActionSubject };
export interface BlueprintPreviewChange<Proposal = BlueprintProposal> {
  part_id: string;
  proposal?: Proposal;
  selection?: BlueprintPreviewSelection;
  action?: ExactActionReference;
}
export interface BlueprintAdoptionPreviewInput<Proposal = BlueprintProposal> {
  source: BlueprintSource;
  target: BlueprintAdoptionTarget;
  part_ids: string[];
  changes?: BlueprintPreviewChange<Proposal>[];
  upgrade_of?: string;
}

export interface BlueprintAdoptionApplyInput { preview_id: string; part_ids: string[]; request_id: string }
export interface BlueprintAdoptionReadInput { adoption_id: string }
export interface BlueprintAdoptionUndoInput extends BlueprintAdoptionReadInput { request_id: string }

/** A kind of thing the space has that could not be read, by its owner's name where it has one: it is left out and the rest still saves. */
export interface BlueprintMissedKind { kind: BlueprintProposal["kind"]; title?: OwnedTextRef }
export interface BlueprintSetupCaptureResult { blueprint: Blueprint; missed: BlueprintMissedKind[] }
/** Without `setup_id` a new one. With it, that one is replaced, or put back where it was deleted. */
export interface BlueprintSetupSaveInput<Body = Blueprint> { setup_id?: string; blueprint: Body }
export interface BlueprintSetup { source: BlueprintSavedSource; blueprint: Blueprint; locale: string }
/** `previous` is what stood before, for taking the change back; null for a new one. */
export interface BlueprintSetupSaveResult { setup: BlueprintSetup; previous: BlueprintSetup | null }
export interface BlueprintSetupInput { setup_id: string }

export type BlueprintCurrentValue =
  | { state: "present"; value: JsonValue; origin: BlueprintPartOrigin | null; revision?: AdoptionRevision; setting_source?: SettingSource; value_unavailable?: string }
  | { state: "missing" }
  | { state: "unavailable"; reason: string };

export type BlueprintPreviewCandidate =
  { kind: "owner"; action: ExactActionReference; subject?: ActionSubject; current: BlueprintCurrentValue };

const actionableDecisions = ["create", "reuse", "update", "needs_choice", "needs_install", "needs_connection"] as const;
const previewSkipReasons = ["invalid_proposal", "undeclared", "owner_disabled", "not_installed", "scope_mismatch", "owner_unavailable", "value_unavailable", "dependency_unmet"] as const;
type PreviewDecision =
  | { decision: (typeof actionableDecisions)[number] }
  | { decision: "skip"; reason: (typeof previewSkipReasons)[number] };
export type BlueprintPreviewPart = PreviewDecision & {
  part_id: string;
  title?: OwnedTextRef;
  summary?: OwnedTextRef;
  proposal: BlueprintProposal;
  layer: SettingLayer;
  candidates: BlueprintPreviewCandidate[];
  device_only?: true;
  correction_type?: "boolean" | "string" | "json";
  consequences: SettingConsequence[];
  affected_step_ids: string[];
};

const dependencyChanges = ["added", "removed", "changed"] as const;
export type BlueprintUpgradePart = {
  part_id: string;
  current: BlueprintCurrentValue;
  keep_user_changes: boolean;
  dependency_changes: Array<{ part_id: string; change: (typeof dependencyChanges)[number] }>;
} & (
  | { before: BlueprintProposal; after: BlueprintProposal | null }
  | { before: null; after: BlueprintProposal }
);
export interface BlueprintUpgradeComparison { adoption_id: string; locale: string; parts: BlueprintUpgradePart[] }

export interface BlueprintAdoptionPreviewResult {
  preview_id: string;
  source: BlueprintSource;
  target: BlueprintAdoptionTarget;
  locale: string;
  parts: BlueprintPreviewPart[];
  upgrade?: BlueprintUpgradeComparison;
}

export interface BlueprintOwnerReceipt {
  action: ExactActionReference;
  subject: ActionSubject;
  revision: AdoptionRevision;
}

const skipReasons = ["invalid_proposal", "undeclared", "owner_disabled", "not_installed", "not_selected", "dependency_unmet", "scope_mismatch", "owner_unavailable", "value_unavailable", "revision_changed", "reused", "shared", "no_revert"] as const;
const appliedCurrentStates = ["changed", "owner_unavailable"] as const;
const pendingCurrentStates = ["owner_unavailable", "owner_replaced"] as const;
/** Non-shared plugin keys carry the dictionary owner from the setting's binding. The message is diagnostic only. */
export type BlueprintStepError = { code: string; message: string; text_key?: string; text_owner?: string; text_args?: TextArgs };
type InterruptedStep =
  | { state: "failed"; error: BlueprintStepError }
  | { state: "pending_verification"; request_id: string; current?: (typeof pendingCurrentStates)[number] }
  | { state: "skipped"; reason: (typeof skipReasons)[number] };

export type BlueprintApplyStep = { part_id: string } & (
  | { state: "not_started" }
  | { state: "needs_install"; preview_id: string }
  /** No account of this category is connected. The person connects one where accounts are kept; continuing then links it. */
  | { state: "needs_connection"; category: string }
  | { state: "applied"; outcome: AdoptionOutcome; receipt: BlueprintOwnerReceipt; current?: (typeof appliedCurrentStates)[number] }
  | { state: "applied"; outcome: "reused"; current?: (typeof appliedCurrentStates)[number] }
  | InterruptedStep
);

export type UndoStep = { part_id: string } & (
  | { state: "restored"; receipt: BlueprintOwnerReceipt }
  | { state: "detached"; receipt?: BlueprintOwnerReceipt }
  | InterruptedStep
);

type UndoOperation = "revert" | "remove";
export interface UndoResult<Operation extends UndoOperation = UndoOperation> { operation: Operation; request_id: string; steps: UndoStep[] }

interface BlueprintAdoptionIdentity {
  adoption_id: string;
  source: BlueprintSource;
  target: BlueprintAdoptedTarget;
  locale: string;
}
export interface BlueprintAdoptionApplyResult extends BlueprintAdoptionIdentity { steps: BlueprintApplyStep[] }
export interface BlueprintAdoptionReadResult extends BlueprintAdoptionIdentity { apply_steps: BlueprintApplyStep[]; latest_undo: UndoResult | null }
export interface BlueprintAdoptionUndoResult<Operation extends UndoOperation = UndoOperation> { adoption_id: string; undo: UndoResult<Operation> }

/** A scene the person can pick: one a package on this computer carries, or one they saved themselves. */
export interface BlueprintLibraryPack {
  source: PackageSource | BlueprintSavedSource;
  title: TextRef;
  /** What it is for and what to do first. A saved one says neither. */
  work?: TextRef;
  first_task?: TextRef;
  /** What a saved one holds, counted: there is no sentence about it to show. Content is counted by its owner's name for it. */
  holds?: { kind: BlueprintProposal["kind"]; name?: TextRef; count: number }[];
  opening?: BlueprintOpening;
  part_ids: string[];
  /** The plugins it opens, by `plugin_uuid`: the plan says where what one of them declares to take (a code folder) is. */
  plugins: string[];
  place?: Blueprint["place"];
  ask?: BlueprintAsk;
  /** The space it was asked for still holds something this scene set up. Taking the scene out again clears it. */
  in_use?: true;
}

export interface BlueprintLibraryResult {
  /** The person's own saved ones first, latest first, then those a package on this computer carries, in the reader's language. Empty when one record was asked for. */
  packs: BlueprintLibraryPack[];
  /** Newest first, one page. */
  drafts: { source: DraftSource; title: TextRef }[];
  /** Newest first, one page. */
  adoptions: { adoption_id: string; title: TextRef; target: BlueprintAdoptedTarget; request: BlueprintAdoptionApplyInput }[];
  /** Pass back as `drafts_cursor` for the next page of drafts; null when none follow. */
  drafts_next_cursor: string | null;
  /** Pass back as `adoptions_cursor` for the next page of adoptions; null when none follow. */
  adoptions_next_cursor: string | null;
  preview?: BlueprintAdoptionPreviewResult;
  /** For a selected new-project adoption, the destination already exists in the catalog. */
  target_created?: boolean;
}
/** The library's lists are read a page at a time (P1-10); each list starts at its first page unless its own cursor is given. */
export interface BlueprintLibraryPageInput {
  adoption_id?: never; preview_id?: never;
  drafts_cursor?: string | null; adoptions_cursor?: string | null;
  /** The reader chooses the page size; the owner's default applies when it is absent. */
  page_size?: number;
}
export type BlueprintLibraryInput = BlueprintLibraryPageInput | BlueprintAdoptionReadInput | { preview_id: string };

const token = { type: "string", pattern: "\\S" } as const;
const locale = { type: "string", pattern: LOCALE_TAG.source } as const;
const nullValue = { type: "null" } as const;
const boolean = { type: "boolean" } as const;
const version = blueprintDraftSourceSchema.properties.revision;
const items = <const S extends ActionSchema>(schema: S) =>
  ({ type: "array", items: schema } as const);
const partIds = { ...items(token), uniqueItems: true } as const;
const exactAction = {
  ...ACTION_REFERENCE_SCHEMA,
  required: ["capability_id", "provider_id"],
} as const;

// The service validates a draft and the accepted replacement suggestions with the existing Blueprint inspector.
const blueprintBody = { type: "object" } as const;
const proposalBody = blueprintBody;
const saveDraftInput = inputSchemaFor<BlueprintDraftSaveInput<InferActionInput<typeof blueprintBody>>>()(objectSchema({
  draft_id: token, expected_revision: { oneOf: [version, nullValue] }, blueprint: blueprintBody,
}, ["blueprint"]));
const draftReadInput = inputSchemaFor<BlueprintDraftReadInput>()(objectSchema({ draft_id: token }));
const draftSnapshot = objectSchema({
  source: blueprintDraftSourceSchema, blueprint: blueprintBody, locale,
});
const draftWarning = objectSchema({
  skill_id: { type: "string" }, path: { type: "string" }, reason: { type: "string" },
}, ["reason"]);
const draftUndo = objectSchema({ draft_id: token, revision: version, previous: draftSnapshot }, ["draft_id", "revision"]);
const draftSaved = objectSchema({ draft: draftSnapshot, undo: draftUndo, warnings: items(draftWarning) }, ["draft", "undo"]);
const draftResult = objectSchema({ draft: draftSnapshot });

const personalTarget = objectSchema({ kind: { const: "personal" } });
const previewTarget = { oneOf: [
  personalTarget,
  objectSchema({ kind: { const: "current_project" } }),
  objectSchema({ kind: { const: "new_project" }, display_name: token }),
] } as const;
const adoptedTarget = { oneOf: [
  personalTarget, objectSchema({ kind: { const: "project" }, project_id: token }),
] } as const;
const previewSelection = { oneOf: [
  objectSchema({ kind: { const: "create" } }),
  objectSchema({ kind: { enum: ["reuse", "update"] }, subject: ACTION_SUBJECT_SCHEMA }),
] } as const;
const previewChange = objectSchema({
  part_id: token, proposal: proposalBody, selection: previewSelection, action: exactAction,
}, ["part_id"]);
const previewInput = inputSchemaFor<BlueprintAdoptionPreviewInput<InferActionInput<typeof proposalBody>>>()(objectSchema({
  source: BLUEPRINT_SOURCE_SCHEMA, target: previewTarget, part_ids: partIds,
  changes: { ...items(previewChange), uniqueItems: true }, upgrade_of: token,
}, ["source", "target", "part_ids"]));

const applyInput = inputSchemaFor<BlueprintAdoptionApplyInput>()(objectSchema({
  preview_id: token, part_ids: partIds, request_id: token,
}));
const readInput = inputSchemaFor<BlueprintAdoptionReadInput>()(objectSchema({ adoption_id: token }));
const undoInput = inputSchemaFor<BlueprintAdoptionUndoInput>()(objectSchema({ adoption_id: token, request_id: token }));
const setupInput = inputSchemaFor<BlueprintSetupInput>()(objectSchema({ setup_id: token }));
const setupSaveInput = inputSchemaFor<BlueprintSetupSaveInput<InferActionInput<typeof blueprintBody>>>()(objectSchema({ setup_id: token, blueprint: blueprintBody }, ["blueprint"]));
const setup = objectSchema({ source: objectSchema({ kind: { const: "saved" }, setup_id: token }), blueprint: blueprintBody, locale });
const captureResult = objectSchema({ blueprint: blueprintBody, missed: items(objectSchema({ kind: token, title: OWNED_TEXT_REF_SCHEMA }, ["kind"])) });

const json = { type: ["null", "boolean", "number", "string", "array", "object"] } as const;
const currentValue = { oneOf: [
  objectSchema({
    state: { const: "present" }, value: json, origin: { oneOf: [BLUEPRINT_PART_ORIGIN_SCHEMA, nullValue] }, revision: ADOPTION_REVISION_SCHEMA, setting_source: { enum: SETTINGS_SOURCES }, value_unavailable: token,
  }, ["state", "value", "origin"]),
  objectSchema({ state: { const: "missing" } }),
  objectSchema({ state: { const: "unavailable" }, reason: token }),
] };
const previewCandidate = objectSchema({ kind: { const: "owner" }, action: exactAction, subject: ACTION_SUBJECT_SCHEMA, current: currentValue }, ["kind", "action", "current"]);
const previewFields = {
  part_id: token, title: OWNED_TEXT_REF_SCHEMA, summary: OWNED_TEXT_REF_SCHEMA, proposal: proposalBody, layer: { enum: SETTINGS_LAYERS }, candidates: items(previewCandidate),
  device_only: { const: true }, correction_type: { enum: ["boolean", "string", "json"] }, consequences: { ...items({ enum: SETTINGS_CONSEQUENCES }), uniqueItems: true }, affected_step_ids: partIds,
} as const;
const previewPart = { oneOf: [
  objectSchema({ ...previewFields, decision: { enum: actionableDecisions } }, ["part_id", "proposal", "layer", "candidates", "consequences", "affected_step_ids", "decision"]),
  objectSchema({ ...previewFields, decision: { const: "skip" }, reason: { enum: previewSkipReasons } }, ["part_id", "proposal", "layer", "candidates", "consequences", "affected_step_ids", "decision", "reason"]),
] };
const comparison = {
  part_id: token, current: currentValue, keep_user_changes: boolean,
  dependency_changes: items(objectSchema({ part_id: token, change: { enum: dependencyChanges } })),
};
const nullableProposal = { oneOf: [proposalBody, nullValue] };
const upgradePart = { oneOf: [
  objectSchema({ ...comparison, before: proposalBody, after: nullableProposal }),
  objectSchema({ ...comparison, before: nullValue, after: proposalBody }),
] };
const previewResult = objectSchema({
  preview_id: token, source: BLUEPRINT_SOURCE_SCHEMA, target: previewTarget, locale, parts: items(previewPart),
  upgrade: objectSchema({ adoption_id: token, locale, parts: items(upgradePart) }),
}, ["preview_id", "source", "target", "locale", "parts"]);

const part = { part_id: token };
const receipt = objectSchema({ action: exactAction, subject: ACTION_SUBJECT_SCHEMA, revision: ADOPTION_REVISION_SCHEMA });
const stepError = objectSchema({
  code: token,
  message: token,
  text_key: token,
  text_owner: token,
  text_args: { type: "object", additionalProperties: { type: ["string", "number", "object"] } },
}, ["code", "message"]);
const interrupted = [
  objectSchema({ ...part, state: { const: "failed" }, error: stepError }),
  objectSchema({ ...part, state: { const: "pending_verification" }, request_id: token, current: { enum: pendingCurrentStates } }, ["part_id", "state", "request_id"]),
  objectSchema({ ...part, state: { const: "skipped" }, reason: { enum: skipReasons } }),
] as const;
const applied = { ...part, state: { const: "applied" }, current: { enum: appliedCurrentStates } } as const;
const applyStep = { oneOf: [
  objectSchema({ ...part, state: { const: "not_started" } }),
  objectSchema({ ...part, state: { const: "needs_install" }, preview_id: token }),
  objectSchema({ ...part, state: { const: "needs_connection" }, category: token }),
  objectSchema({ ...applied, outcome: { enum: ADOPTION_OUTCOMES }, receipt }, ["part_id", "state", "outcome", "receipt"]),
  objectSchema({ ...applied, outcome: { const: "reused" } }, ["part_id", "state", "outcome"]),
  ...interrupted,
] };
const undoStep = { oneOf: [
  objectSchema({ ...part, state: { const: "restored" }, receipt }),
  objectSchema({ ...part, state: { const: "detached" }, receipt }, ["part_id", "state"]),
  ...interrupted,
] };
const undoFields = { request_id: token, steps: items(undoStep) };
const undoResult = objectSchema({ operation: { enum: ["revert", "remove"] }, ...undoFields });
const adoptionIdentity = { adoption_id: token, source: BLUEPRINT_SOURCE_SCHEMA, target: adoptedTarget, locale };
const applyResult = objectSchema({ ...adoptionIdentity, steps: items(applyStep) });
const readResult = objectSchema({ ...adoptionIdentity, apply_steps: items(applyStep), latest_undo: { oneOf: [undoResult, nullValue] } });
const undoOutput = (operation: UndoOperation) => objectSchema({
  adoption_id: token, undo: objectSchema({ operation: { const: operation }, ...undoFields }),
});

const person = ["user"] as const;
const drafting = ["user", "agent"] as const;
const libraryInput = inputSchemaFor<BlueprintLibraryInput>()({ oneOf: [
  objectSchema({ drafts_cursor: PAGE_REQUEST_PROPERTIES.cursor, adoptions_cursor: PAGE_REQUEST_PROPERTIES.cursor, page_size: PAGE_REQUEST_PROPERTIES.page_size }, []),
  objectSchema({ adoption_id: token }), objectSchema({ preview_id: token }),
] });
const libraryOutput = objectSchema({
  packs: items(objectSchema({ source: BLUEPRINT_SOURCE_SCHEMA, title: TEXT_REF_SCHEMA, work: TEXT_REF_SCHEMA, first_task: TEXT_REF_SCHEMA, part_ids: partIds, plugins: items(token),
    holds: items(objectSchema({ kind: token, name: TEXT_REF_SCHEMA, count: version }, ["kind", "count"])), opening: blueprintBody,
    place: { const: "personal" }, ask: objectSchema({
      prompt: TEXT_REF_SCHEMA, options: items(TEXT_REF_SCHEMA), title: TEXT_REF_SCHEMA, first_task: TEXT_REF_SCHEMA, first_task_on_skip: { const: "blank" },
    }, ["prompt", "options", "title", "first_task"]),
    in_use: { const: true } }, ["source", "title", "part_ids", "plugins"])),
  drafts: items(objectSchema({ source: blueprintDraftSourceSchema, title: TEXT_REF_SCHEMA })),
  adoptions: items(objectSchema({ adoption_id: token, title: TEXT_REF_SCHEMA, target: adoptedTarget, request: applyInput })),
  drafts_next_cursor: NEXT_CURSOR_SCHEMA, adoptions_next_cursor: NEXT_CURSOR_SCHEMA,
  preview: previewResult, target_created: boolean,
}, ["packs", "drafts", "adoptions", "drafts_next_cursor", "adoptions_next_cursor"]);

/** Public declarations; the scene owner will bind them under system.blueprints. */
export const blueprintActions: {
  library: ActionDefinition<BlueprintLibraryInput, BlueprintLibraryResult>;
  draftSave: ActionDefinition<BlueprintDraftSaveInput, BlueprintDraftResult>;
  draftRestore: ActionDefinition<{ change: BlueprintDraftUndo }, { restored: true }>;
  draftRead: ActionDefinition<BlueprintDraftReadInput, Pick<BlueprintDraftResult, "draft">>;
  preview: ActionDefinition<BlueprintAdoptionPreviewInput, BlueprintAdoptionPreviewResult>;
  apply: ActionDefinition<BlueprintAdoptionApplyInput, BlueprintAdoptionApplyResult>;
  read: ActionDefinition<BlueprintAdoptionReadInput, BlueprintAdoptionReadResult>;
  revert: ActionDefinition<BlueprintAdoptionUndoInput, BlueprintAdoptionUndoResult<"revert">>;
  remove: ActionDefinition<BlueprintAdoptionUndoInput, BlueprintAdoptionUndoResult<"remove">>;
  setupCapture: ActionDefinition<Record<string, never>, BlueprintSetupCaptureResult>;
  setupSave: ActionDefinition<BlueprintSetupSaveInput, BlueprintSetupSaveResult>;
  setupRead: ActionDefinition<BlueprintSetupInput, BlueprintSetup>;
  setupDelete: ActionDefinition<BlueprintSetupInput, BlueprintSetup>;
} = {
  library: blueprintAction("blueprints.library.read", "View scenario drafts and adoption history", "List the scenes available on this computer, and the drafts and previous adoptions in the current scope so the person can resume one.", "query", person, libraryInput, libraryOutput, false),
  draftSave: blueprintAction("blueprints.drafts.save", "Save scenario draft", "Save a new scenario draft or update an existing one. The last write wins. blueprints.drafts.restore takes it back.", "command", drafting, saveDraftInput, draftSaved, false, "home",
    { undo: { capability_id: "blueprints.drafts.restore", input: { change: "undo" } } }),
  draftRestore: blueprintAction("blueprints.drafts.restore", "Take back a scenario draft change", "Take back one blueprints.drafts.save: put back the draft it replaced, or remove the one it made. Refused once the draft was saved again.", "command", drafting,
    objectSchema({ change: draftUndo }), objectSchema({ restored: { const: true } }), false),
  draftRead: blueprintAction("blueprints.drafts.read", "Read scenario draft", "Read the scenario draft and its pinned current revision.", "query", drafting, draftReadInput, draftResult, false),
  preview: blueprintAction("blueprints.adoption.preview", "Preview scenario adoption", "Check selected parts and their owners. Return a short-lived preview and its impact.", "command", person, previewInput, previewResult),
  apply: blueprintAction("blueprints.adoption.apply", "Adopt a scenario", "Apply the selected parts of the preview confirmed by the person. Read back each owner's result.", "command", person, applyInput, applyResult),
  read: blueprintAction("blueprints.adoption.read", "Read scenario adoption history", "Read the adoption history and the result of the latest undo or removal.", "query", person, readInput, readResult),
  revert: blueprintAction("blueprints.adoption.revert", "Undo scenario adoption", "Use each owner's current receipt to attempt to restore the parts changed by this adoption.", "command", person, undoInput, undoOutput("revert")),
  remove: blueprintAction("blueprints.adoption.remove", "Remove an adopted scenario", "Detach this adoption and report the actual outcome for each part.", "command", person, undoInput, undoOutput("remove")),
  setupCapture: blueprintAction("blueprints.setups.capture", "Read a project as a setup", "Read how this project is set up as something another project could start from: its open plugins, roles, changed Skills and settings, and what its plugins offer. Documents, project guidance, chosen objects, accounts and folder paths are never in it. Nothing is saved.", "query", person, objectSchema({}), captureResult, true, "project"),
  setupSave: blueprintAction("blueprints.setups.save", "Save my setup", "Save a setup for the person to start other projects from, or replace one of theirs. Returns what stood before, so the change can be taken back.", "command", person, setupSaveInput, objectSchema({ setup, previous: { oneOf: [setup, nullValue] } }), false),
  setupRead: blueprintAction("blueprints.setups.read", "Read my setup", "Read one of the person's saved setups in full.", "query", person, setupInput, setup, false),
  setupDelete: blueprintAction("blueprints.setups.delete", "Delete my setup", "Delete one of the person's saved setups and return it, so it can be put back. Projects already made with it stay as they are.", "command", person, setupInput, setup, false),
};

function blueprintAction<Input, Output>(capability_id: string, title: string, description: string,
  operation: "query" | "command", audiences: readonly ActionAudience[], input_schema: ActionSchema, output_schema: ActionSchema, concurrent = true, scope: "home" | "project" = "home", more: Partial<ActionDefinition["action"]> = {},
): ActionDefinition<Input, Output> {
  return { capability_id, operation, action: {
    title, description, audiences, input_schema, output_schema, scope, permissions: [], subject_kinds: [],
    kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write",
    ...(audiences.includes("agent") && !audiences.includes("plugin") ? { plugin: false as const } : {}),
    ...(concurrent ? { scheduling: "concurrent" } : {}), ...more,
  } };
}
