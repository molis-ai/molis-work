import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { canonicalJsonValue as canonicalize } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { proposalIssueText } from "./governance/mappers.js";
import { randomUUID } from "node:crypto";
import type {
  GoalTreeProposalItemInput,
  GoalTreeProposalItemRecord,
  GoalTreeProposalSubmitInput,
  GoalTreeGoalCreatePayload,
  GoalTreeRelationCreatePayload,
  GoalTreeRelationDeactivatePayload,
  GoalTreeProposalItemExplanation,
  GoalTreeProposalNarrative,
  ProposalAffectedObject,
  GovernanceProvenanceApi,
} from "./contract/governance-collaboration.js";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type RelationInput = Extract<GoalTreeProposalItemInput, { kind: "relation" }>;

const GOAL_TREE_WRITE_AFFECTED_OBJECT_TYPES = new Set<ProposalAffectedObject["object_type"]>([
  "goal",
  "relation",
]);

export interface NormalizedGoalTreeProposalItem {
  item_id: string;
  kind: GoalTreeProposalItemRecord["kind"];
  operation: GoalTreeProposalItemRecord["operation"];
  payload: Record<string, unknown>;
  source_refs: string[];
  reason: string;
  explanation: GoalTreeProposalItemExplanation | null;
  confidence: number;
  affected_objects: ProposalAffectedObject[];
  requires_user_confirmation: true;
  supersedes_item_id: string | null;
}

const LARGE_GOAL_TREE_PROPOSAL_ITEM_COUNT = 5;

/** Existing proposal wire normalization; no owner facts or user decisions are written here. */
export class GoalTreeProposalNormalizer {
  constructor(private readonly provenance: Pick<GovernanceProvenanceApi, "normalizeProposalSource">) {}

  private semanticText(value: unknown, code: TreeErrorCode, message: string, text: ActionErrorText): string {
    const normalized = typeof value === "string" ? value.trim() : "";
    if (!normalized) throw treeErrors[code](message, text);
    return normalized;
  }
  
  private semanticTextList(value: unknown, code: TreeErrorCode, message: string): string[] {
    if (!Array.isArray(value)) throw treeErrors[code](message, { key: "common.error.invalid" });
    return unique(value.map((item) => typeof item === "string" ? item.trim() : "").filter(Boolean));
  }
  
  normalizeGoalTreeProposalNarrative(
    narrative: GoalTreeProposalNarrative | null | undefined,
    itemCount: number,
  ): GoalTreeProposalNarrative | null {
    if (narrative == null) {
      if (itemCount >= LARGE_GOAL_TREE_PROPOSAL_ITEM_COUNT) {
        throw treeErrors["goals.goal_tree_proposal.narrative_required"]("Large proposal lacks a narrative", { key: "goals.error.proposal-narrative-required", args: { count: itemCount } });
      }
      return null;
    }
    if (typeof narrative !== "object" || Array.isArray(narrative)) {
      throw treeErrors["goals.goal_tree_proposal.narrative_invalid"]("Proposal narrative must be an object", { key: "common.error.invalid" });
    }
    const mainPath = this.semanticTextList(
      narrative.main_path,
      "goals.goal_tree_proposal.narrative_main_path_invalid",
      "Proposal main path must be an array",
    );
    if (mainPath.length === 0) {
      throw treeErrors["goals.goal_tree_proposal.narrative_main_path_required"]("Empty proposal main path", { key: "goals.error.proposal-main-path-required" });
    }
    return {
      why_now: this.semanticText(
        narrative.why_now,
        "goals.goal_tree_proposal.narrative_why_now_required",
        "Proposal lacks a reason for acting now", { key: "goals.error.proposal-why-now-required" },
      ),
      problem: this.semanticText(
        narrative.problem,
        "goals.goal_tree_proposal.narrative_problem_required",
        "Proposal lacks a problem statement", { key: "goals.error.proposal-problem-required" },
      ),
      main_path: mainPath,
      expected_effect: this.semanticText(
        narrative.expected_effect,
        "goals.goal_tree_proposal.narrative_effect_required",
        "Proposal lacks an expected result", { key: "goals.error.proposal-effect-required" },
      ),
      non_goals: this.semanticTextList(
        narrative.non_goals,
        "goals.goal_tree_proposal.narrative_non_goals_invalid",
        "Proposal non-goals must be an array",
      ),
    };
  }
  
  private normalizeGoalTreeProposalItemExplanation(
    explanation: GoalTreeProposalItemExplanation | null | undefined,
    index: number,
  ): GoalTreeProposalItemExplanation | null {
    if (explanation == null) return null;
    if (typeof explanation !== "object" || Array.isArray(explanation)) {
      throw treeErrors["goals.goal_tree_proposal.item_explanation_invalid"](`Explanation for item ${index + 1} must be an object`, { key: "common.error.invalid" });
    }
    return {
      problem: this.semanticText(
        explanation.problem,
        "goals.goal_tree_proposal.item_problem_required",
        "Item lacks a problem statement", { key: "goals.error.proposal-item-problem-required", args: { number: index + 1 } },
      ),
      expected_effect: this.semanticText(
        explanation.expected_effect,
        "goals.goal_tree_proposal.item_effect_required",
        "Item lacks an expected result", { key: "goals.error.proposal-item-effect-required", args: { number: index + 1 } },
      ),
      non_goals: this.semanticTextList(
        explanation.non_goals,
        "goals.goal_tree_proposal.item_non_goals_invalid",
        `Non-goals of item ${index + 1} must be an array`,
      ),
      depends_on_item_ids: this.semanticTextList(
        explanation.depends_on_item_ids,
        "goals.goal_tree_proposal.item_dependencies_invalid",
        `Dependencies of item ${index + 1} must be an array`,
      ),
    };
  }
  
  private parseGoalTreeWriteItem(raw: GoalTreeProposalItemInput, itemIndex: number): {
    item_id?: string;
    kind: "goal" | "relation";
    operation: "create" | "deactivate";
    payload: GoalTreeGoalCreatePayload | GoalTreeRelationCreatePayload | GoalTreeRelationDeactivatePayload;
    explanation?: GoalTreeProposalItemExplanation | null;
    affected_objects?: ProposalAffectedObject[];
    supersedes_item_id?: string | null;
  } {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw treeErrors["goals.goal_tree_proposal.kind_invalid"](`Unsupported kind for proposal item ${itemIndex + 1}`, { key: "goals.error.proposal-item-kind", args: { number: itemIndex + 1 } });
    }
    if (raw.kind !== "goal" && raw.kind !== "relation") {
      throw treeErrors["goals.goal_tree_proposal.kind_invalid"](`Unsupported kind for proposal item ${itemIndex + 1}`, { key: "goals.error.proposal-item-kind", args: { number: itemIndex + 1 } });
    }
    if (!raw.payload || typeof raw.payload !== "object" || Array.isArray(raw.payload)) {
      throw treeErrors["goals.goal_tree_proposal.item_payload_invalid"](`Missing structured payload for item ${itemIndex + 1}`, { key: "common.error.invalid" });
    }
    const envelope = this.writeItemEnvelope(raw, itemIndex);
    if (raw.kind === "goal") {
      if (raw.operation !== "create") {
        throw treeErrors["goals.goal_tree_proposal.use_event_agree"]("A proposal cannot edit an existing goal agreement", { key: "goals.error.proposal-new-goals-only" });
      }
      return {
        ...envelope,
        kind: "goal",
        operation: "create",
        payload: this.goalCreatePayload(raw.payload, itemIndex),
      };
    }
    if (raw.operation !== "create" && raw.operation !== "deactivate") {
      throw treeErrors["goals.goal_tree_proposal.item_operation_invalid"](`Invalid operation on relation item ${itemIndex + 1}`, { key: "common.error.invalid" });
    }
    if (raw.operation === "create") {
      return {
        ...envelope,
        kind: "relation",
        operation: "create",
        payload: this.relationCreatePayload(raw.payload, itemIndex),
      };
    }
    return {
      ...envelope,
      kind: "relation",
      operation: "deactivate",
      payload: this.relationDeactivatePayload(raw.payload, itemIndex),
    };
  }

  private writeItemEnvelope(raw: GoalTreeProposalItemInput, itemIndex: number): {
    item_id?: string;
    explanation?: GoalTreeProposalItemExplanation | null;
    affected_objects?: ProposalAffectedObject[];
    supersedes_item_id?: string | null;
  } {
    if (Object.prototype.hasOwnProperty.call(raw, "item_id") && raw.item_id != null && typeof raw.item_id !== "string") {
      throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`Item ${itemIndex + 1} ID must be a string`, { key: "common.error.invalid" });
    }
    if (
      Object.prototype.hasOwnProperty.call(raw, "supersedes_item_id")
      && raw.supersedes_item_id != null
      && typeof raw.supersedes_item_id !== "string"
    ) {
      throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`Superseded ID for item ${itemIndex + 1} must be a string or null`, { key: "common.error.invalid" });
    }
    return {
      ...(typeof raw.item_id === "string" ? { item_id: raw.item_id } : {}),
      ...(raw.explanation === undefined ? {} : { explanation: raw.explanation }),
      ...(raw.affected_objects === undefined ? {} : { affected_objects: raw.affected_objects }),
      ...(raw.supersedes_item_id === undefined
        ? {}
        : { supersedes_item_id: raw.supersedes_item_id }),
    };
  }

  private goalCreatePayload(payload: GoalTreeGoalCreatePayload, itemIndex: number): GoalTreeGoalCreatePayload {
    const location = `Goal item ${itemIndex + 1}`;
    if (!Object.prototype.hasOwnProperty.call(payload, "title")) {
      throw treeErrors["goals.goal_tree_proposal.goal_title_required"](`${location} needs a title`, { key: "goals.error.proposal-goal-title-required", args: { number: itemIndex + 1 } });
    }
    if (typeof payload.title !== "string") {
      throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} title must be a string`, { key: "common.error.invalid" });
    }
    if (!payload.title.trim()) {
      throw treeErrors["goals.goal_tree_proposal.goal_title_required"](`${location} needs a title`, { key: "goals.error.proposal-goal-title-required", args: { number: itemIndex + 1 } });
    }
    const result: Mutable<GoalTreeGoalCreatePayload> = { title: payload.title };
    for (const field of ["outcome", "why", "business_logic"] as const) {
      if (!Object.prototype.hasOwnProperty.call(payload, field)) continue;
      if (typeof payload[field] !== "string") {
        throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} field ${field} must be a string`, { key: "common.error.invalid" });
      }
      result[field] = payload[field];
    }
    if (Object.prototype.hasOwnProperty.call(payload, "priority")) {
      if (typeof payload.priority !== "number" || !Number.isFinite(payload.priority)) {
        throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} priority must be a number`, { key: "common.error.invalid" });
      }
      result.priority = payload.priority;
    }
    if (Object.prototype.hasOwnProperty.call(payload, "goal_id")) {
      if (typeof payload.goal_id !== "string") {
        throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} goal ID must be a string`, { key: "common.error.invalid" });
      }
      result.goal_id = payload.goal_id.trim() || `goal-${randomUUID()}`;
    } else {
      result.goal_id = `goal-${randomUUID()}`;
    }
    if (!Object.prototype.hasOwnProperty.call(payload, "requirements") || payload.requirements == null) {
      return result;
    }
    if (!Array.isArray(payload.requirements)) {
      throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} requirements must be an array`, { key: "common.error.invalid" });
    }
    result.requirements = payload.requirements.map((row, requirementIndex) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} requirement must be an object`, { key: "common.error.invalid" });
      }
      if (typeof row.statement !== "string" || !row.statement.trim()) {
        throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} has an empty requirement statement`, { key: "goals.error.proposal-requirement-empty", args: { item: itemIndex + 1, requirement: requirementIndex + 1 } });
      }
      const parsed: Mutable<NonNullable<GoalTreeGoalCreatePayload["requirements"]>[number]> = { statement: row.statement };
      if (Object.prototype.hasOwnProperty.call(row, "requirement_id")) {
        if (typeof row.requirement_id !== "string") {
          throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} requirement ID must be a string`, { key: "common.error.invalid" });
        }
        parsed.requirement_id = row.requirement_id;
      }
      if (Object.prototype.hasOwnProperty.call(row, "human_decision_required")) {
        if (typeof row.human_decision_required !== "boolean") {
          throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} human decision flag must be a boolean`, { key: "common.error.invalid" });
        }
        parsed.human_decision_required = row.human_decision_required;
      }
      return parsed;
    });
    return result;
  }

  /** A relation's reason is optional (BP goals relation reason optional); given, it is text. */
  private relationReason(payload: RelationInput["payload"], location: string): string {
    if (payload.reason == null) return "";
    if (typeof payload.reason !== "string") {
      throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} reason must be a string`, { key: "common.error.invalid" });
    }
    return payload.reason;
  }

  private relationType(value: unknown, location: string): "part_of" | "depends_on" {
    if (value !== "part_of" && value !== "depends_on") {
      throw treeErrors["goals.goal_tree_proposal.relation_type_invalid"](`${location} type must be part_of or depends_on`, { key: "goals.error.proposal-relation-type" });
    }
    return value;
  }

  private relationCreatePayload(payload: Extract<RelationInput, { operation: "create" }>["payload"], itemIndex: number): GoalTreeRelationCreatePayload {
    const location = `Relation item ${itemIndex + 1}`;
    const missing = [
      ...(typeof payload.from_goal_id !== "string" || !payload.from_goal_id.trim() ? ["from_goal_id"] : []),
      ...(typeof payload.to_goal_id !== "string" || !payload.to_goal_id.trim() ? ["to_goal_id"] : []),
      ...(!Object.prototype.hasOwnProperty.call(payload, "type") ? ["type"] : []),
    ];
    if (missing.length) {
      throw treeErrors["goals.goal_tree_proposal.relation_required"](`${location} lacks required endpoints or type`, { key: "goals.error.relation-required" });
    }
    if (typeof payload.from_goal_id !== "string" || typeof payload.to_goal_id !== "string") {
      throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} requires string endpoint IDs`, { key: "common.error.invalid" });
    }
    return {
      from_goal_id: payload.from_goal_id,
      to_goal_id: payload.to_goal_id,
      type: this.relationType(payload.type, location),
      reason: this.relationReason(payload, location),
    };
  }

  private relationDeactivatePayload(payload: Extract<RelationInput, { operation: "deactivate" }>["payload"], itemIndex: number): GoalTreeRelationDeactivatePayload {
    const location = `Relation item ${itemIndex + 1}`;
    const reason = this.relationReason(payload, location);
    const hasRelationId = Object.prototype.hasOwnProperty.call(payload, "relation_id");
    const hasFrom = Object.prototype.hasOwnProperty.call(payload, "from_goal_id");
    const hasTo = Object.prototype.hasOwnProperty.call(payload, "to_goal_id");
    const hasType = Object.prototype.hasOwnProperty.call(payload, "type");
    const hasEndpoints = hasFrom || hasTo || hasType;
    if (hasRelationId) {
      if (typeof payload.relation_id !== "string" || !payload.relation_id.trim()) {
        throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} relation ID must be a nonempty string`, { key: "common.error.invalid" });
      }
      if (!hasEndpoints) {
        return { relation_id: payload.relation_id, reason };
      }
    }
    const missing = [
      ...(typeof payload.from_goal_id !== "string" || !payload.from_goal_id.trim() ? ["from_goal_id"] : []),
      ...(typeof payload.to_goal_id !== "string" || !payload.to_goal_id.trim() ? ["to_goal_id"] : []),
      ...(!hasType ? ["type"] : []),
    ];
    if (missing.length) {
      throw treeErrors["goals.goal_tree_proposal.relation_required"](`${location} lacks a relation ID or complete endpoints and type`, { key: "goals.error.relation-to-remove-required" });
    }
    if (typeof payload.from_goal_id !== "string" || typeof payload.to_goal_id !== "string") {
      throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${location} requires string endpoint IDs`, { key: "common.error.invalid" });
    }
    return {
      from_goal_id: payload.from_goal_id,
      to_goal_id: payload.to_goal_id,
      type: this.relationType(payload.type, location),
      reason,
      ...(hasRelationId ? { relation_id: payload.relation_id } : {}),
    };
  }

  normalizeGoalTreeProposalItems(
    items: GoalTreeProposalSubmitInput["items"],
  ): NormalizedGoalTreeProposalItem[] {
    if (!Array.isArray(items) || items.length === 0) {
      throw treeErrors["goals.goal_tree_proposal.items_required"]("Proposal has no change items", { key: "goals.error.proposal-items-required" });
    }
    const ids = new Set<string>();
    const normalized = items.map((rawItem, index) => {
      const item = this.parseGoalTreeWriteItem(rawItem, index);
      const payload: Record<string, unknown> = { ...item.payload };
      const itemId = item.item_id?.trim() || `goal-tree-proposal-item-${randomUUID()}`;
      if (ids.has(itemId)) {
        throw treeErrors["goals.goal_tree_proposal.item_id_duplicate"]("Duplicate item ID in proposal", { key: "common.error.invalid" });
      }
      ids.add(itemId);
      const issues: Array<{ code: string; path: string; message: string; expected?: string }> = [];
      let source: ReturnType<GovernanceProvenanceApi["normalizeProposalSource"]> | undefined;
      try { source = this.provenance.normalizeProposalSource(rawItem, index); }
      catch (error) {
        const details = (error as { details?: { issues?: typeof issues } }).details;
        if (!details?.issues) throw error;
        issues.push(...details.issues);
      }
      const seenObjects = new Set<string>();
      const affectedObjects: ProposalAffectedObject[] = [];
      const addAffectedObject = (object: ProposalAffectedObject, objectIndex: number): void => {
        const path = `items[${index}].affected_objects[${objectIndex}]`;
        if (!object || typeof object !== "object" || !GOAL_TREE_WRITE_AFFECTED_OBJECT_TYPES.has(object.object_type)) {
          issues.push({ code: "goals.goal_tree_proposal.affected_object_type_invalid", path: `${path}.object_type`,
            message: `${path}.object_type must be "goal" or "relation"; use object_type/object_id instead of kind/id` });
        }
        const objectId = typeof object?.object_id === "string" ? object.object_id.trim() : "";
        if (!objectId) issues.push({ code: "goals.goal_tree_proposal.affected_object_required", path: `${path}.object_id`,
          message: `${path}.object_id must be a non-empty object ID` });
        if (!objectId || !object || !GOAL_TREE_WRITE_AFFECTED_OBJECT_TYPES.has(object.object_type)) return;
        const key = `${object.object_type}:${objectId}`;
        if (seenObjects.has(key)) return;
        seenObjects.add(key);
        affectedObjects.push({ object_type: object.object_type, object_id: objectId });
      };
      if (item.affected_objects !== undefined && !Array.isArray(item.affected_objects)) {
        issues.push({ code: "goals.goal_tree_proposal.affected_objects_required", path: `items[${index}].affected_objects`,
          message: `items[${index}].affected_objects must be an array of objects; goal and relation items may omit it so it can be derived from payload` });
      } else item.affected_objects?.forEach(addAffectedObject);
      if (item.kind === "goal") {
        const goalId = String(payload.goal_id ?? "").trim();
        if (goalId) addAffectedObject({ object_type: "goal", object_id: goalId }, affectedObjects.length);
      }
      if (item.kind === "relation") {
        const relationId = String(payload.relation_id ?? "").trim();
        const fromGoalId = String(payload.from_goal_id ?? "").trim();
        const toGoalId = String(payload.to_goal_id ?? "").trim();
        if (relationId) addAffectedObject({ object_type: "relation", object_id: relationId }, affectedObjects.length);
        if (fromGoalId) addAffectedObject({ object_type: "goal", object_id: fromGoalId }, affectedObjects.length);
        if (toGoalId) addAffectedObject({ object_type: "goal", object_id: toGoalId }, affectedObjects.length);
      }
      if (affectedObjects.length === 0 && issues.length === 0) {
        issues.push({ code: "goals.goal_tree_proposal.affected_objects_required", path: `items[${index}].affected_objects`,
          message: `Item ${index + 1} must specify affected_objects; provide object_type/object_id when it cannot be derived from payload` });
      }
      if (issues.length) {
        // The provenance owner and the affected-object validation above produce this finite set.
        throw treeErrors[issues[0]!.code as TreeErrorCode](`Invalid proposal item at ${issues[0]!.path}`, proposalIssueText(issues[0]!.code, index), {
          path: issues[0]!.path, issues,
          recovery: "Fix the listed fields and retry goals.tree.submit; a failed call does not create a proposal.",
        });
      }
      return {
        item_id: itemId,
        kind: item.kind,
        operation: item.operation,
        payload: canonicalize(payload) as Record<string, unknown>,
        ...source!,
        explanation: this.normalizeGoalTreeProposalItemExplanation(item.explanation, index),
        affected_objects: affectedObjects,
        supersedes_item_id: item.supersedes_item_id?.trim() || null,
      };
    });
    for (const [index, item] of normalized.entries()) {
      if (items.length >= LARGE_GOAL_TREE_PROPOSAL_ITEM_COUNT && !item.explanation) {
        throw treeErrors["goals.goal_tree_proposal.item_explanation_required"]("Large proposal lacks an item explanation", { key: "goals.error.proposal-item-explanation-required", args: { count: items.length, number: index + 1 } });
      }
      for (const dependencyId of item.explanation?.depends_on_item_ids ?? []) {
        if (dependencyId === item.item_id) {
          throw treeErrors["goals.goal_tree_proposal.item_dependency_self"]("Item depends on itself", { key: "goals.error.proposal-item-depends-on-self", args: { number: index + 1 } });
        }
        if (!ids.has(dependencyId)) {
          throw treeErrors["goals.goal_tree_proposal.item_dependency_unknown"]("Dependency not found in proposal", { key: "goals.error.proposal-item-dependency-missing", args: { number: index + 1 } });
        }
      }
    }
    return normalized;
  }
}

function unique<T>(values: T[]): T[] { return [...new Set(values)]; }

const goals_board = defineErrorCodes("goals.board", {
  not_found: "not_found",
});

const goals_goal_tree_proposal = defineErrorCodes("goals.goal_tree_proposal", {
  actor_required: "invalid",
  affected_object_required: "invalid",
  affected_object_type_invalid: "invalid",
  affected_objects_required: "invalid",
  authority_source_invalid: "invalid",
  base_cursor_invalid: "invalid",
  confidence_invalid: "invalid",
  conversation_ref_required: "invalid",
  decision_item_closed: "invalid",
  decision_item_duplicate: "invalid",
  decision_item_not_found: "invalid",
  decision_item_required: "invalid",
  decision_not_pending: "invalid",
  decisions_required: "invalid",
  goal_decomposition_invalid: "invalid",
  goal_definition_invalid: "invalid",
  goal_id_required: "invalid",
  goal_title_required: "invalid",
  id_required: "invalid",
  item_dependencies_invalid: "invalid",
  item_dependency_self: "invalid",
  item_dependency_unknown: "invalid",
  item_effect_required: "invalid",
  item_explanation_invalid: "invalid",
  item_explanation_required: "invalid",
  item_id_conflict: "invalid",
  item_id_duplicate: "invalid",
  item_non_goals_invalid: "invalid",
  item_operation_invalid: "invalid",
  item_payload_invalid: "invalid",
  item_problem_required: "invalid",
  item_revision_unknown: "invalid",
  item_revision_without_proposal: "invalid",
  items_required: "invalid",
  kind_invalid: "invalid",
  message_ref_required: "invalid",
  narrative_effect_required: "invalid",
  narrative_invalid: "invalid",
  narrative_main_path_invalid: "invalid",
  narrative_main_path_required: "invalid",
  narrative_non_goals_invalid: "invalid",
  narrative_problem_required: "invalid",
  narrative_required: "invalid",
  narrative_why_now_required: "invalid",
  not_found: "not_found",
  payload_shape_invalid: "invalid",
  prompted_proposal_id_required: "invalid",
  relation_action_invalid: "invalid",
  relation_required: "invalid",
  relation_self_reference: "invalid",
  relation_type_invalid: "invalid",
  revision_item_id_duplicate: "invalid",
  revision_item_id_exists: "invalid",
  revision_item_required: "invalid",
  revision_item_unexpected: "invalid",
  revision_not_owner: "forbidden",
  revision_not_pending: "invalid",
  summary_required: "invalid",
  use_event_agree: "invalid",
  user_actor_required: "invalid",
  user_authority_required: "invalid",
  user_confirmation_required: "invalid",
  whole_confirmation_ambiguous: "invalid",
  whole_confirmation_conflict: "invalid",
  whole_confirmation_mixed: "invalid",
  whole_confirmation_requires_pristine_proposal: "invalid",
});

const goalErrors = defineErrorCodes("goals", {
  not_found: "not_found",
});

const goals_planning = defineErrorCodes("goals.planning", {
  dependency_cycle: "invalid",
  execution_cycle: "invalid",
  part_of_cycle: "invalid",
});

export const treeErrors = {
  "goals.board.not_found": goals_board.not_found,
  "goals.goal_tree_proposal.actor_required": goals_goal_tree_proposal.actor_required,
  "goals.goal_tree_proposal.affected_object_required": goals_goal_tree_proposal.affected_object_required,
  "goals.goal_tree_proposal.affected_object_type_invalid": goals_goal_tree_proposal.affected_object_type_invalid,
  "goals.goal_tree_proposal.affected_objects_required": goals_goal_tree_proposal.affected_objects_required,
  "goals.goal_tree_proposal.authority_source_invalid": goals_goal_tree_proposal.authority_source_invalid,
  "goals.goal_tree_proposal.base_cursor_invalid": goals_goal_tree_proposal.base_cursor_invalid,
  "goals.goal_tree_proposal.confidence_invalid": goals_goal_tree_proposal.confidence_invalid,
  "goals.goal_tree_proposal.conversation_ref_required": goals_goal_tree_proposal.conversation_ref_required,
  "goals.goal_tree_proposal.decision_item_closed": goals_goal_tree_proposal.decision_item_closed,
  "goals.goal_tree_proposal.decision_item_duplicate": goals_goal_tree_proposal.decision_item_duplicate,
  "goals.goal_tree_proposal.decision_item_not_found": goals_goal_tree_proposal.decision_item_not_found,
  "goals.goal_tree_proposal.decision_item_required": goals_goal_tree_proposal.decision_item_required,
  "goals.goal_tree_proposal.decision_not_pending": goals_goal_tree_proposal.decision_not_pending,
  "goals.goal_tree_proposal.decisions_required": goals_goal_tree_proposal.decisions_required,
  "goals.goal_tree_proposal.goal_decomposition_invalid": goals_goal_tree_proposal.goal_decomposition_invalid,
  "goals.goal_tree_proposal.goal_definition_invalid": goals_goal_tree_proposal.goal_definition_invalid,
  "goals.goal_tree_proposal.goal_id_required": goals_goal_tree_proposal.goal_id_required,
  "goals.goal_tree_proposal.goal_title_required": goals_goal_tree_proposal.goal_title_required,
  "goals.goal_tree_proposal.id_required": goals_goal_tree_proposal.id_required,
  "goals.goal_tree_proposal.item_dependencies_invalid": goals_goal_tree_proposal.item_dependencies_invalid,
  "goals.goal_tree_proposal.item_dependency_self": goals_goal_tree_proposal.item_dependency_self,
  "goals.goal_tree_proposal.item_dependency_unknown": goals_goal_tree_proposal.item_dependency_unknown,
  "goals.goal_tree_proposal.item_effect_required": goals_goal_tree_proposal.item_effect_required,
  "goals.goal_tree_proposal.item_explanation_invalid": goals_goal_tree_proposal.item_explanation_invalid,
  "goals.goal_tree_proposal.item_explanation_required": goals_goal_tree_proposal.item_explanation_required,
  "goals.goal_tree_proposal.item_id_conflict": goals_goal_tree_proposal.item_id_conflict,
  "goals.goal_tree_proposal.item_id_duplicate": goals_goal_tree_proposal.item_id_duplicate,
  "goals.goal_tree_proposal.item_non_goals_invalid": goals_goal_tree_proposal.item_non_goals_invalid,
  "goals.goal_tree_proposal.item_operation_invalid": goals_goal_tree_proposal.item_operation_invalid,
  "goals.goal_tree_proposal.item_payload_invalid": goals_goal_tree_proposal.item_payload_invalid,
  "goals.goal_tree_proposal.item_problem_required": goals_goal_tree_proposal.item_problem_required,
  "goals.goal_tree_proposal.item_revision_unknown": goals_goal_tree_proposal.item_revision_unknown,
  "goals.goal_tree_proposal.item_revision_without_proposal": goals_goal_tree_proposal.item_revision_without_proposal,
  "goals.goal_tree_proposal.items_required": goals_goal_tree_proposal.items_required,
  "goals.goal_tree_proposal.kind_invalid": goals_goal_tree_proposal.kind_invalid,
  "goals.goal_tree_proposal.message_ref_required": goals_goal_tree_proposal.message_ref_required,
  "goals.goal_tree_proposal.narrative_effect_required": goals_goal_tree_proposal.narrative_effect_required,
  "goals.goal_tree_proposal.narrative_invalid": goals_goal_tree_proposal.narrative_invalid,
  "goals.goal_tree_proposal.narrative_main_path_invalid": goals_goal_tree_proposal.narrative_main_path_invalid,
  "goals.goal_tree_proposal.narrative_main_path_required": goals_goal_tree_proposal.narrative_main_path_required,
  "goals.goal_tree_proposal.narrative_non_goals_invalid": goals_goal_tree_proposal.narrative_non_goals_invalid,
  "goals.goal_tree_proposal.narrative_problem_required": goals_goal_tree_proposal.narrative_problem_required,
  "goals.goal_tree_proposal.narrative_required": goals_goal_tree_proposal.narrative_required,
  "goals.goal_tree_proposal.narrative_why_now_required": goals_goal_tree_proposal.narrative_why_now_required,
  "goals.goal_tree_proposal.not_found": goals_goal_tree_proposal.not_found,
  "goals.goal_tree_proposal.payload_shape_invalid": goals_goal_tree_proposal.payload_shape_invalid,
  "goals.goal_tree_proposal.prompted_proposal_id_required": goals_goal_tree_proposal.prompted_proposal_id_required,
  "goals.goal_tree_proposal.relation_action_invalid": goals_goal_tree_proposal.relation_action_invalid,
  "goals.goal_tree_proposal.relation_required": goals_goal_tree_proposal.relation_required,
  "goals.goal_tree_proposal.relation_self_reference": goals_goal_tree_proposal.relation_self_reference,
  "goals.goal_tree_proposal.relation_type_invalid": goals_goal_tree_proposal.relation_type_invalid,
  "goals.goal_tree_proposal.revision_item_id_duplicate": goals_goal_tree_proposal.revision_item_id_duplicate,
  "goals.goal_tree_proposal.revision_item_id_exists": goals_goal_tree_proposal.revision_item_id_exists,
  "goals.goal_tree_proposal.revision_item_required": goals_goal_tree_proposal.revision_item_required,
  "goals.goal_tree_proposal.revision_item_unexpected": goals_goal_tree_proposal.revision_item_unexpected,
  "goals.goal_tree_proposal.revision_not_owner": goals_goal_tree_proposal.revision_not_owner,
  "goals.goal_tree_proposal.revision_not_pending": goals_goal_tree_proposal.revision_not_pending,
  "goals.goal_tree_proposal.summary_required": goals_goal_tree_proposal.summary_required,
  "goals.goal_tree_proposal.use_event_agree": goals_goal_tree_proposal.use_event_agree,
  "goals.goal_tree_proposal.user_actor_required": goals_goal_tree_proposal.user_actor_required,
  "goals.goal_tree_proposal.user_authority_required": goals_goal_tree_proposal.user_authority_required,
  "goals.goal_tree_proposal.user_confirmation_required": goals_goal_tree_proposal.user_confirmation_required,
  "goals.goal_tree_proposal.whole_confirmation_ambiguous": goals_goal_tree_proposal.whole_confirmation_ambiguous,
  "goals.goal_tree_proposal.whole_confirmation_conflict": goals_goal_tree_proposal.whole_confirmation_conflict,
  "goals.goal_tree_proposal.whole_confirmation_mixed": goals_goal_tree_proposal.whole_confirmation_mixed,
  "goals.goal_tree_proposal.whole_confirmation_requires_pristine_proposal": goals_goal_tree_proposal.whole_confirmation_requires_pristine_proposal,
  "goals.not_found": goalErrors.not_found,
  "goals.planning.dependency_cycle": goals_planning.dependency_cycle,
  "goals.planning.execution_cycle": goals_planning.execution_cycle,
  "goals.planning.part_of_cycle": goals_planning.part_of_cycle,
} as const;
export type TreeErrorCode = keyof typeof treeErrors;
