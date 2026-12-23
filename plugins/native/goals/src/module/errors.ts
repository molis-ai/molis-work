import { defineErrorCodes, ACTION_ERROR_TEXT_KEYS, ActionError, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { storedRecordErrors } from "../stored-json.js";
import type { PlanningGraphIssue } from "../contract/goals.js";

const goals_board = defineErrorCodes("goals.board", {
  exists: "conflict",
  not_found: "not_found",
});

const goals_event = defineErrorCodes("goals.event", {
  not_found: "not_found",
});

const goals_goal = defineErrorCodes("goals.goal", {
  acceptance_invalid: "invalid",
  already_satisfied: "invalid",
  archive_state_unchanged: "invalid",
  archived: "invalid",
  decomposition_review_invalid: "invalid",
  exists: "invalid",
  input_source_missing: "invalid",
  title_required: "invalid",
  trash_record_missing: "invalid",
  trashed: "invalid",
});

const goals_goal_tree_proposal = defineErrorCodes("goals.goal_tree_proposal", {
  relation_not_active: "invalid",
  relation_type_invalid: "invalid",
});

const goals_root = defineErrorCodes("goals", {
  not_found: "not_found",
});

const goals_relation = defineErrorCodes("goals.relation", {
  already_exists: "conflict",
  not_active: "invalid",
  not_found: "not_found",
  self_reference: "invalid",
});

const goals_request = defineErrorCodes("goals.request", {
  idempotency_key_reused: "invalid",
  invalid: "invalid",
});

const commandErrors = {
  "goals.board.exists": goals_board.exists,
  "goals.board.not_found": goals_board.not_found,
  "goals.event.not_found": goals_event.not_found,
  "goals.goal.acceptance_invalid": goals_goal.acceptance_invalid,
  "goals.goal.already_satisfied": goals_goal.already_satisfied,
  "goals.goal.archive_state_unchanged": goals_goal.archive_state_unchanged,
  "goals.goal.archived": goals_goal.archived,
  "goals.goal.decomposition_review_invalid": goals_goal.decomposition_review_invalid,
  "goals.goal.exists": goals_goal.exists,
  "goals.goal.input_source_missing": goals_goal.input_source_missing,
  "goals.goal.title_required": goals_goal.title_required,
  "goals.goal.trash_record_missing": goals_goal.trash_record_missing,
  "goals.goal.trashed": goals_goal.trashed,
  "goals.goal_tree_proposal.relation_not_active": goals_goal_tree_proposal.relation_not_active,
  "goals.goal_tree_proposal.relation_type_invalid": goals_goal_tree_proposal.relation_type_invalid,
  "goals.not_found": goals_root.not_found,
  "goals.relation.already_exists": goals_relation.already_exists,
  "goals.relation.not_active": goals_relation.not_active,
  "goals.relation.not_found": goals_relation.not_found,
  "goals.relation.self_reference": goals_relation.self_reference,
  "goals.request.idempotency_key_reused": goals_request.idempotency_key_reused,
  "goals.request.invalid": goals_request.invalid,
  "goals.storage.record_unreadable": storedRecordErrors.record_unreadable,
} as const;

const goals_event_acknowledgement = defineErrorCodes("goals.event_acknowledgement", {
  cursor_before_reference: "invalid",
  cursor_invalid: "invalid",
  reference_kind: "invalid",
  reference_missing: "not_found",
});

export const acknowledgementErrors = {
  "goals.event_acknowledgement.cursor_before_reference": goals_event_acknowledgement.cursor_before_reference,
  "goals.event_acknowledgement.cursor_invalid": goals_event_acknowledgement.cursor_invalid,
  "goals.event_acknowledgement.reference_kind": goals_event_acknowledgement.reference_kind,
  "goals.event_acknowledgement.reference_missing": goals_event_acknowledgement.reference_missing,
} as const;

const goals_event_config = defineErrorCodes("goals.event_config", {
  binding_requirement_required: "invalid",
  binding_type_required: "invalid",
  cannot_rewrite_type: "invalid",
  cross_goal_requirement: "invalid",
  duplicate_field_id: "invalid",
  duplicate_type_id: "invalid",
  executable_content: "invalid",
  field_id_required: "invalid",
  field_name_required: "invalid",
  field_purpose_required: "invalid",
  invalid_type_id: "invalid",
  invalid_type_version: "invalid",
  no_changes: "invalid",
  requirement_not_found: "invalid",
  reserved_field: "invalid",
  type_id_required: "invalid",
  type_name_required: "invalid",
  type_purpose_required: "invalid",
  type_version_gap: "invalid",
  unsupported_field_format: "invalid",
  unsupported_property: "invalid",
});

const goals_event_list = defineErrorCodes("goals.event_list", {
  invalid_cursor: "invalid",
  invalid_limit: "invalid",
});

const goals_event_report = defineErrorCodes("goals.event_report", {
  cross_goal_reference: "invalid",
  forged_authority: "invalid",
  invalid_actor_kind: "invalid",
  missing_required_field: "invalid",
  title_required: "invalid",
  type_required: "invalid",
  unknown_field: "invalid",
  unknown_progress_field: "invalid",
});

const goals_event_requirement = defineErrorCodes("goals.event_requirement", {
  unread: "unavailable",
});

const goals_event_type = defineErrorCodes("goals.event_type", {
  not_found: "invalid",
  version_not_found: "invalid",
});

export const eventErrors = {
  "goals.event_config.binding_requirement_required": goals_event_config.binding_requirement_required,
  "goals.event_config.binding_type_required": goals_event_config.binding_type_required,
  "goals.event_config.cannot_rewrite_type": goals_event_config.cannot_rewrite_type,
  "goals.event_config.cross_goal_requirement": goals_event_config.cross_goal_requirement,
  "goals.event_config.duplicate_field_id": goals_event_config.duplicate_field_id,
  "goals.event_config.duplicate_type_id": goals_event_config.duplicate_type_id,
  "goals.event_config.executable_content": goals_event_config.executable_content,
  "goals.event_config.field_id_required": goals_event_config.field_id_required,
  "goals.event_config.field_name_required": goals_event_config.field_name_required,
  "goals.event_config.field_purpose_required": goals_event_config.field_purpose_required,
  "goals.event_config.invalid_type_id": goals_event_config.invalid_type_id,
  "goals.event_config.invalid_type_version": goals_event_config.invalid_type_version,
  "goals.event_config.no_changes": goals_event_config.no_changes,
  "goals.event_config.requirement_not_found": goals_event_config.requirement_not_found,
  "goals.event_config.reserved_field": goals_event_config.reserved_field,
  "goals.event_config.type_id_required": goals_event_config.type_id_required,
  "goals.event_config.type_name_required": goals_event_config.type_name_required,
  "goals.event_config.type_purpose_required": goals_event_config.type_purpose_required,
  "goals.event_config.type_version_gap": goals_event_config.type_version_gap,
  "goals.event_config.unsupported_field_format": goals_event_config.unsupported_field_format,
  "goals.event_config.unsupported_property": goals_event_config.unsupported_property,
  "goals.event_list.invalid_cursor": goals_event_list.invalid_cursor,
  "goals.event_list.invalid_limit": goals_event_list.invalid_limit,
  "goals.event_report.cross_goal_reference": goals_event_report.cross_goal_reference,
  "goals.event_report.forged_authority": goals_event_report.forged_authority,
  "goals.event_report.invalid_actor_kind": goals_event_report.invalid_actor_kind,
  "goals.event_report.missing_required_field": goals_event_report.missing_required_field,
  "goals.event_report.title_required": goals_event_report.title_required,
  "goals.event_report.type_required": goals_event_report.type_required,
  "goals.event_report.unknown_field": goals_event_report.unknown_field,
  "goals.event_report.unknown_progress_field": goals_event_report.unknown_progress_field,
  "goals.event_requirement.unread": goals_event_requirement.unread,
  "goals.event_type.not_found": goals_event_type.not_found,
  "goals.event_type.version_not_found": goals_event_type.version_not_found,
} as const;

const goals_event_agreement = defineErrorCodes("goals.event_agreement", {
  change_mismatch: "invalid",
  no_changes: "invalid",
  outcome_required: "invalid",
  unauthorized_change: "invalid",
});

const goals_event_closure = defineErrorCodes("goals.event_closure", {
  cancelled: "invalid",
  invalid_kind: "invalid",
});

const goals_event_concern = defineErrorCodes("goals.event_concern", {
  accept_requires_user_decision: "invalid",
  cited_subject_invalid: "invalid",
  cross_goal_reference: "invalid",
  evidence_not_subsequent: "invalid",
  evidence_required: "invalid",
  id_required: "invalid",
  not_found: "not_found",
  scope_required: "invalid",
  statement_required: "invalid",
  title_required: "invalid",
});

const goals_event_decision = defineErrorCodes("goals.event_decision", {
  change_mismatch: "invalid",
  conclusion_required: "invalid",
  cross_goal_reference: "invalid",
  duplicate_option: "invalid",
  effect_conflict: "invalid",
  effect_scope_mismatch: "invalid",
  effect_widened: "invalid",
  invalid_effect: "invalid",
  invalid_options: "invalid",
  missing_proposed_change: "invalid",
  not_found: "not_found",
  option_not_found: "not_found",
  question_required: "invalid",
  request_not_found: "not_found",
  scope_expanded: "invalid",
  scope_required: "invalid",
  stale_commitment: "conflict",
  superseded: "invalid",
  unexpected_proposed_change: "invalid",
});

const goals_event_note = defineErrorCodes("goals.event_note", {
  body_required: "invalid",
});

const goals_event_progress = defineErrorCodes("goals.event_progress", {
  cursor_not_on_goal: "invalid",
  future_cursor: "invalid",
  invalid_source: "invalid",
  summary_required: "invalid",
});

const goals_event_resume = defineErrorCodes("goals.event_resume", {
  already_open: "invalid",
  not_resumable: "invalid",
});

const goals_event_state = defineErrorCodes("goals.event_state", {
  not_owner: "forbidden",
});

export const stateErrors = {
  "goals.event_agreement.change_mismatch": goals_event_agreement.change_mismatch,
  "goals.event_agreement.no_changes": goals_event_agreement.no_changes,
  "goals.event_agreement.outcome_required": goals_event_agreement.outcome_required,
  "goals.event_agreement.unauthorized_change": goals_event_agreement.unauthorized_change,
  "goals.event_closure.cancelled": goals_event_closure.cancelled,
  "goals.event_closure.invalid_kind": goals_event_closure.invalid_kind,
  "goals.event_concern.accept_requires_user_decision": goals_event_concern.accept_requires_user_decision,
  "goals.event_concern.cross_goal_reference": goals_event_concern.cross_goal_reference,
  "goals.event_concern.cited_subject_invalid": goals_event_concern.cited_subject_invalid,
  "goals.event_concern.evidence_not_subsequent": goals_event_concern.evidence_not_subsequent,
  "goals.event_concern.evidence_required": goals_event_concern.evidence_required,
  "goals.event_concern.id_required": goals_event_concern.id_required,
  "goals.event_concern.not_found": goals_event_concern.not_found,
  "goals.event_concern.scope_required": goals_event_concern.scope_required,
  "goals.event_concern.statement_required": goals_event_concern.statement_required,
  "goals.event_concern.title_required": goals_event_concern.title_required,
  "goals.event_decision.change_mismatch": goals_event_decision.change_mismatch,
  "goals.event_decision.conclusion_required": goals_event_decision.conclusion_required,
  "goals.event_decision.cross_goal_reference": goals_event_decision.cross_goal_reference,
  "goals.event_decision.duplicate_option": goals_event_decision.duplicate_option,
  "goals.event_decision.effect_conflict": goals_event_decision.effect_conflict,
  "goals.event_decision.effect_scope_mismatch": goals_event_decision.effect_scope_mismatch,
  "goals.event_decision.effect_widened": goals_event_decision.effect_widened,
  "goals.event_decision.invalid_effect": goals_event_decision.invalid_effect,
  "goals.event_decision.invalid_options": goals_event_decision.invalid_options,
  "goals.event_decision.missing_proposed_change": goals_event_decision.missing_proposed_change,
  "goals.event_decision.not_found": goals_event_decision.not_found,
  "goals.event_decision.option_not_found": goals_event_decision.option_not_found,
  "goals.event_decision.question_required": goals_event_decision.question_required,
  "goals.event_decision.request_not_found": goals_event_decision.request_not_found,
  "goals.event_decision.scope_expanded": goals_event_decision.scope_expanded,
  "goals.event_decision.scope_required": goals_event_decision.scope_required,
  "goals.event_decision.stale_commitment": goals_event_decision.stale_commitment,
  "goals.event_decision.superseded": goals_event_decision.superseded,
  "goals.event_decision.unexpected_proposed_change": goals_event_decision.unexpected_proposed_change,
  "goals.event_note.body_required": goals_event_note.body_required,
  "goals.event_progress.cursor_not_on_goal": goals_event_progress.cursor_not_on_goal,
  "goals.event_progress.future_cursor": goals_event_progress.future_cursor,
  "goals.event_progress.invalid_source": goals_event_progress.invalid_source,
  "goals.event_progress.summary_required": goals_event_progress.summary_required,
  "goals.event_resume.already_open": goals_event_resume.already_open,
  "goals.event_resume.not_resumable": goals_event_resume.not_resumable,
  "goals.event_state.not_owner": goals_event_state.not_owner,
} as const;

export const goalErrors = { ...commandErrors, ...eventErrors, ...stateErrors, ...acknowledgementErrors };
export type GoalErrorCode = keyof typeof goalErrors;

/** Graph issues are also returned as data. A refusal names its own words without copying the graph's description. */
export const planningErrors = {
  "goals.planning.goal_missing": { message: "Relation refers to a missing goal", key: "goals.error.not-found" },
  "goals.planning.goal_trashed": { message: "Relation refers to a trashed goal", key: "goals.error.goal.trashed" },
  "goals.planning.relation_self_reference": { message: "A goal cannot link to itself", key: "goals.error.relation.self-reference" },
  "goals.planning.relation_duplicate": { message: "Duplicate active goal relation", key: "goals.error.relation.already-exists" },
  "goals.planning.part_of_cycle": { message: "Goal hierarchy contains a cycle", key: "goals.error.hierarchy-cycle" },
  "goals.planning.dependency_cycle": { message: "Goal dependencies contain a cycle", key: "goals.error.dependency-cycle" },
  "goals.planning.execution_cycle": { message: "Goal hierarchy and dependencies form an execution cycle", key: "goals.error.execution-cycle" },
} as const satisfies Record<PlanningGraphIssue["code"], { message: string; key: string }>;

/** The public relation hook can also return a platform refusal with its own classification. */
export function relationGraphError(issue: { code: string; message: string }): ActionError {
  const failure = Object.hasOwn(planningErrors, issue.code) ? planningErrors[issue.code as PlanningGraphIssue["code"]] : undefined;
  return new ActionError(issue.code, failure?.message ?? issue.message, {
    text_key: failure?.key ?? ACTION_ERROR_TEXT_KEYS[platformErrorKind(issue.code) ?? "invalid"],
  });
}
