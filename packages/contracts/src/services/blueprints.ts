import { ACTION_REFERENCE_SCHEMA, ACTION_SUBJECT_SCHEMA, inputSchemaFor,
  type ActionAudience, type ActionDefinition, type ActionSchema, type ActionSubject, type ExactActionReference, type InferActionInput,
} from "../platform/actions.js";
import { defineErrorCodes } from "../platform/action-errors.js";
import { blueprintDraftSourceSchema } from "../platform/blueprint-source.js";
import {
  ADOPTION_OUTCOMES, ADOPTION_REVISION_SCHEMA, BLUEPRINT_LIMITS, BLUEPRINT_PART_ORIGIN_SCHEMA, BLUEPRINT_SOURCE_SCHEMA,
  type AdoptionOutcome, type AdoptionRevision, type Blueprint, type BlueprintPartOrigin, type BlueprintProposal, type BlueprintSource,
} from "../platform/blueprints.js";
import { objectSchema } from "../platform/object-schema.js";
import type { ContractDescriptor } from "../platform/package.js";
import type { SandboxJson } from "../platform/plugin-sandbox.js";
import { SETTINGS_CONSEQUENCES, SETTINGS_LAYERS, SETTINGS_SOURCES, type SettingConsequence, type SettingLayer, type SettingSource } from "../platform/settings.js";
import { LOCALE_TAG, OWNED_TEXT_REF_SCHEMA, TEXT_REF_SCHEMA, type OwnedTextRef, type TextRef } from "../platform/ui-text.js";

/** Public drafts and adoption records. Signed scene packages and three-way upgrades belong to batch 45. */
export const servicesBlueprintsContract = {
  contractId: /* @version contract.io.molis.work.service.blueprints "io.molis.work.service.blueprints.v{version}" */ "io.molis.work.service.blueprints.v1",
  kind: "service",
  schemaVersion: /* @version contract.io.molis.work.service.blueprints */ 1,
  maturity: "partial",
  ssot: "specs/scene-and-page-contract/spec.md",
} as const satisfies ContractDescriptor;

/** Shared provider of public scene actions. */
export const BLUEPRINTS_PROVIDER_ID = "system.blueprints";

/**
 * The scene owner's refusals (specs/scene-and-page-contract/spec.md, the error-model paragraph of section 13): a part whose owner does
 * not declare it, a step whose owner revision moved, a dependency that is not installed, and a preview that expired before it was used.
 * Declared once, so callers of the `system.blueprints` provider (a workflow, a Skill, the interface) can tell them apart.
 */
export const blueprintsErrors = /* @__PURE__ */ defineErrorCodes("blueprints", {
  part_unsupported: "invalid",
  step_conflict: "conflict",
  dependency_unmet: "unavailable",
  preview_expired: "not_found",
});

type DraftSource = Extract<BlueprintSource, { kind: "draft" }>;
export type BlueprintDraftSaveInput<Body = Blueprint> = { blueprint: Body } & (
  | { expected_revision: null }
  | { draft_id: string; expected_revision: number }
);
export interface BlueprintDraftReadInput { draft_id: string }
export interface BlueprintDraftResult { draft: { source: DraftSource; blueprint: Blueprint; locale: string } }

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
export interface BlueprintPackSaveInput { source: DraftSource | { kind: "adoption"; adoption_id: string } }
export interface BlueprintPackSaveResult { preview_id: string }

export type BlueprintCurrentValue =
  | { state: "present"; value: SandboxJson; origin: BlueprintPartOrigin | null; revision?: AdoptionRevision; setting_source?: SettingSource; value_unavailable?: string }
  | { state: "missing" }
  | { state: "unavailable"; reason: string };

export type BlueprintPreviewCandidate =
  | { kind: "owner"; action: ExactActionReference; subject?: ActionSubject; current: BlueprintCurrentValue }
  | { kind: "bundled"; plugin_id: string; version: string };

const actionableDecisions = ["create", "reuse", "update", "needs_choice", "needs_install"] as const;
const previewSkipReasons = ["invalid_proposal", "undeclared", "owner_disabled", "sandbox_unsupported", "unsupported", "scope_mismatch", "owner_unavailable", "value_unavailable", "dependency_unmet"] as const;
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
  expires_at: string;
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

const skipReasons = ["invalid_proposal", "undeclared", "owner_disabled", "sandbox_unsupported", "not_selected", "dependency_unmet", "unsupported", "scope_mismatch", "owner_unavailable", "value_unavailable", "revision_changed", "reused", "shared", "no_revert"] as const;
const appliedCurrentStates = ["changed", "owner_unavailable"] as const;
const pendingCurrentStates = ["owner_unavailable", "owner_replaced"] as const;
type BlueprintApprovalStep = { page_id: string; version: number; approval_request_id: string };
type BlueprintStepError = { code: string; message: string };
type InterruptedStep =
  | ({ state: "needs_approval" } & BlueprintApprovalStep)
  | { state: "failed"; error: BlueprintStepError }
  | { state: "pending_verification"; request_id: string; current?: (typeof pendingCurrentStates)[number] }
  | { state: "skipped"; reason: (typeof skipReasons)[number] };

export type BlueprintApplyStep = { part_id: string } & (
  | { state: "not_started" }
  | { state: "needs_install"; preview_id: string }
  | { state: "applied"; outcome: AdoptionOutcome; receipt: BlueprintOwnerReceipt; approval?: BlueprintApprovalStep; current?: (typeof appliedCurrentStates)[number] }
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

export interface BlueprintLibraryResult {
  drafts: { source: DraftSource; title: TextRef }[];
  adoptions: { adoption_id: string; title: TextRef; target: BlueprintAdoptedTarget; request: BlueprintAdoptionApplyInput }[];
  preview?: BlueprintAdoptionPreviewResult;
  /** For a selected new-project adoption, the destination already exists in the catalog. */
  target_created?: boolean;
}
export type BlueprintLibraryInput = { adoption_id?: never; preview_id?: never } | BlueprintAdoptionReadInput | { preview_id: string };

const token = { type: "string", pattern: "\\S" } as const;
const locale = { type: "string", pattern: LOCALE_TAG.source } as const;
const timestamp = { type: "string", format: "date-time" } as const;
const nullValue = { type: "null" } as const;
const boolean = { type: "boolean" } as const;
const version = blueprintDraftSourceSchema.properties.revision;
const items = <const S extends ActionSchema>(schema: S, maxItems: number = BLUEPRINT_LIMITS.parts) =>
  ({ type: "array", maxItems, items: schema } as const);
const partIds = { ...items(token), uniqueItems: true } as const;
const exactAction = {
  ...ACTION_REFERENCE_SCHEMA,
  properties: { ...ACTION_REFERENCE_SCHEMA.properties, version },
  required: ["capability_id", "version", "provider_id"],
} as const;

// The service validates a draft and the accepted replacement suggestions with the existing Blueprint inspector.
const blueprintBody = { type: "object" } as const;
const proposalBody = blueprintBody;
const saveDraftInput = inputSchemaFor<BlueprintDraftSaveInput<InferActionInput<typeof blueprintBody>>>()({ oneOf: [
  objectSchema({ expected_revision: nullValue, blueprint: blueprintBody }),
  objectSchema({ draft_id: token, expected_revision: version, blueprint: blueprintBody }),
] });
const draftReadInput = inputSchemaFor<BlueprintDraftReadInput>()(objectSchema({ draft_id: token }));
const draftResult = objectSchema({ draft: objectSchema({
  source: blueprintDraftSourceSchema, blueprint: blueprintBody, locale,
}) });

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
const packInput = inputSchemaFor<BlueprintPackSaveInput>()(objectSchema({ source: { oneOf: [
  blueprintDraftSourceSchema, objectSchema({ kind: { const: "adoption" }, adoption_id: token }),
] } }));
const packResult = objectSchema({ preview_id: token });

const json = { type: ["null", "boolean", "number", "string", "array", "object"] } as const;
const currentValue = { oneOf: [
  objectSchema({
    state: { const: "present" }, value: json, origin: { oneOf: [BLUEPRINT_PART_ORIGIN_SCHEMA, nullValue] }, revision: ADOPTION_REVISION_SCHEMA, setting_source: { enum: SETTINGS_SOURCES }, value_unavailable: token,
  }, ["state", "value", "origin"]),
  objectSchema({ state: { const: "missing" } }),
  objectSchema({ state: { const: "unavailable" }, reason: token }),
] };
const previewCandidate = { oneOf: [
  objectSchema({ kind: { const: "owner" }, action: exactAction, subject: ACTION_SUBJECT_SCHEMA, current: currentValue }, ["kind", "action", "current"]),
  objectSchema({ kind: { const: "bundled" }, plugin_id: token, version: token }),
] };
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
  preview_id: token, expires_at: timestamp, source: BLUEPRINT_SOURCE_SCHEMA, target: previewTarget, locale, parts: items(previewPart),
  upgrade: objectSchema({ adoption_id: token, locale, parts: items(upgradePart, 2 * BLUEPRINT_LIMITS.parts) }),
}, ["preview_id", "expires_at", "source", "target", "locale", "parts"]);

const part = { part_id: token };
const receipt = objectSchema({ action: exactAction, subject: ACTION_SUBJECT_SCHEMA, revision: ADOPTION_REVISION_SCHEMA });
const approval = { page_id: token, version, approval_request_id: token };
const interrupted = [
  objectSchema({ ...part, state: { const: "needs_approval" }, ...approval }),
  objectSchema({ ...part, state: { const: "failed" }, error: objectSchema({ code: token, message: token }) }),
  objectSchema({ ...part, state: { const: "pending_verification" }, request_id: token, current: { enum: pendingCurrentStates } }, ["part_id", "state", "request_id"]),
  objectSchema({ ...part, state: { const: "skipped" }, reason: { enum: skipReasons } }),
] as const;
const applied = { ...part, state: { const: "applied" }, current: { enum: appliedCurrentStates } } as const;
const applyStep = { oneOf: [
  objectSchema({ ...part, state: { const: "not_started" } }),
  objectSchema({ ...part, state: { const: "needs_install" }, preview_id: token }),
  objectSchema({ ...applied, outcome: { enum: ADOPTION_OUTCOMES }, receipt, approval: objectSchema(approval) }, ["part_id", "state", "outcome", "receipt"]),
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
  objectSchema({}), objectSchema({ adoption_id: token }), objectSchema({ preview_id: token }),
] });
const libraryOutput = objectSchema({
  drafts: items(objectSchema({ source: blueprintDraftSourceSchema, title: TEXT_REF_SCHEMA }), 50),
  adoptions: items(objectSchema({ adoption_id: token, title: TEXT_REF_SCHEMA, target: adoptedTarget, request: applyInput }), 50),
  preview: previewResult, target_created: boolean,
}, ["drafts", "adoptions"]);

/** Public declarations; the scene owner will bind them under system.blueprints. */
export const blueprintActions: {
  library: ActionDefinition<BlueprintLibraryInput, BlueprintLibraryResult>;
  draftSave: ActionDefinition<BlueprintDraftSaveInput, BlueprintDraftResult>;
  draftRead: ActionDefinition<BlueprintDraftReadInput, BlueprintDraftResult>;
  preview: ActionDefinition<BlueprintAdoptionPreviewInput, BlueprintAdoptionPreviewResult>;
  apply: ActionDefinition<BlueprintAdoptionApplyInput, BlueprintAdoptionApplyResult>;
  read: ActionDefinition<BlueprintAdoptionReadInput, BlueprintAdoptionReadResult>;
  revert: ActionDefinition<BlueprintAdoptionUndoInput, BlueprintAdoptionUndoResult<"revert">>;
  remove: ActionDefinition<BlueprintAdoptionUndoInput, BlueprintAdoptionUndoResult<"remove">>;
  packSave: ActionDefinition<BlueprintPackSaveInput, BlueprintPackSaveResult>;
} = {
  library: blueprintAction("blueprints.library.read", /* @version action.blueprints.library.read */ 1, "查看场景草稿和采用记录", "在当前范围继续本人之前的场景采用", "query", person, libraryInput, libraryOutput, false),
  draftSave: blueprintAction("blueprints.drafts.save", /* @version action.blueprints.drafts.save */ 1, "保存场景草稿", "保存场景正文的新稿或按修订保存现有草稿", "command", drafting, saveDraftInput, draftResult, false),
  draftRead: blueprintAction("blueprints.drafts.read", /* @version action.blueprints.drafts.read */ 1, "读取场景草稿", "读取草稿正文和固定的当前修订", "query", drafting, draftReadInput, draftResult, false),
  preview: blueprintAction("blueprints.adoption.preview", /* @version action.blueprints.adoption.preview */ 1, "预览场景采用", "核对选中部分和各主人，返回短期预览及影响", "command", person, previewInput, previewResult),
  apply: blueprintAction("blueprints.adoption.apply", /* @version action.blueprints.adoption.apply */ 1, "采用场景", "按本人确认的预览采用选中部分，回读各主人结果", "command", person, applyInput, applyResult),
  read: blueprintAction("blueprints.adoption.read", /* @version action.blueprints.adoption.read */ 1, "读取场景采用", "回读采用历史与最近一次撤销或移除的结果", "query", person, readInput, readResult),
  revert: blueprintAction("blueprints.adoption.revert", /* @version action.blueprints.adoption.revert */ 1, "撤销场景采用", "按各主人当前凭据尝试恢复本次采用改过的部分", "command", person, undoInput, undoOutput("revert")),
  remove: blueprintAction("blueprints.adoption.remove", /* @version action.blueprints.adoption.remove */ 1, "移除已采用场景", "解除本次场景绑定并回报各部分实际结果", "command", person, undoInput, undoOutput("remove")),
  packSave: blueprintAction("blueprints.packs.save", /* @version action.blueprints.packs.save */ 1, "另存个人场景包", "将固定草稿或采用的快照另存为个人场景包并返回安装预览", "command", person, packInput, packResult),
};

function blueprintAction<Input, Output>(capability_id: string, actionVersion: number, title: string, description: string,
  operation: "query" | "command", audiences: readonly ActionAudience[], input_schema: ActionSchema, output_schema: ActionSchema, concurrent = true,
): ActionDefinition<Input, Output> {
  return { capability_id, version: actionVersion, operation, action: {
    title, description, audiences, input_schema, output_schema, scope: "home", permissions: [], subject_kinds: [],
    kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "write",
    ...(audiences.includes("agent") && !audiences.includes("plugin") ? { plugin: false as const } : {}),
    ...(concurrent ? { scheduling: "concurrent" } : {}),
  } };
}
