import { requestErrors } from "./errors.js";
import { randomUUID } from "node:crypto";
import type { GovernanceRecordsApi, GoalTreeProposalDecisionResult } from "../contract/governance-collaboration.js";
import { GovernanceRepository, type GovernanceJournal, type GovernanceSqliteDatabase } from "./repository.js";

/** Goal Tree submission, check and decision keys share one idempotent journal. */
export class GovernanceProposalOperationStore {
  private readonly repository: GovernanceRepository;
  constructor(db: GovernanceSqliteDatabase, private readonly journal: GovernanceJournal) {
    this.repository = new GovernanceRepository(db, journal);
  }

  executeSubmission(input: Parameters<GovernanceRecordsApi["executeGoalTreeSubmission"]>[0],
    operation: Parameters<GovernanceRecordsApi["executeGoalTreeSubmission"]>[1]) {
    const result = this.execute("submit_goal_tree_proposal", input, () => {
      const value = operation();
      return { value, at: value.proposal.created_at };
    });
    return { ...result.value, replayed: result.replayed };
  }

  executeCheck(input: Parameters<GovernanceRecordsApi["executeGoalTreeCheck"]>[0],
    operation: Parameters<GovernanceRecordsApi["executeGoalTreeCheck"]>[1]) {
    return this.execute("check_goal_tree_proposal", input, operation).value;
  }

  executeGoalTreeDecision<TTransition>(input: Parameters<GovernanceRecordsApi["executeGoalTreeDecision"]>[0],
    operation: () => { value: Omit<GoalTreeProposalDecisionResult<TTransition>, "replayed">; at: string }): GoalTreeProposalDecisionResult<TTransition> {
    const result = this.execute("decide_goal_tree_proposal", input, operation);
    return { ...result.value, replayed: result.replayed };
  }

  recordGoalTreeDecision(input: Parameters<GovernanceRecordsApi["recordGoalTreeDecision"]>[0]): number {
    this.repository.appendEvent({
      event_id: randomUUID(), project_id: input.project_id, actor_id: input.authority.actor_id,
      type: "goal_tree_proposal.decided", object_type: "goal_tree_proposal", object_id: input.proposal_id,
      // A journal reason is someone's own words; Goals' own records leave it empty and are named by their type when read (plugins-10).
      reason: "",
      payload: {
        runtime_actor_id: input.runtime_actor_id, authority_source: input.authority.authority_source,
        conversation_ref: input.authority.conversation_ref, message_ref: input.authority.message_ref,
        whole_confirmation_prompted: input.authority.whole_confirmation_prompted === true,
        prompted_proposal_id: input.authority.prompted_proposal_id ?? null,
        applied_item_ids: input.applied_item_ids, rejected_item_ids: input.rejected_item_ids,
        revised_item_ids: input.revised_item_ids, conflict_item_ids: input.conflict_item_ids,
        revision_proposal_ids: input.revision_proposal_ids, semantic_review: input.semantic_review,
      }, at: input.at,
    });
    return this.repository.eventCursor(input.project_id);
  }

  private execute<T>(operationName: "submit_goal_tree_proposal" | "check_goal_tree_proposal" | "decide_goal_tree_proposal",
    input: Parameters<GovernanceRecordsApi["executeGoalTreeSubmission"]>[0],
    operation: () => { value: T; at: string }): { value: T; replayed: boolean } {
    return this.repository.immediate(() => {
      const saved = this.journal.getIdempotency(input.project_id, input.actor_id, operationName, input.idempotency_key);
      if (saved) {
        if (saved.request_hash !== input.request_hash) {
          throw requestErrors.idempotency_key_reused("Idempotency key reused with different input", { key: "goals.error.request.idempotency-key-reused" });
        }
        const value = saved.outcome as T | null;
        if (value) return { value, replayed: true };
      }
      const result = operation();
      this.journal.putIdempotency({
        projectId: input.project_id, actorId: input.actor_id, operation: operationName, key: input.idempotency_key,
        requestHash: input.request_hash, outcome: result.value, at: result.at,
      });
      return { value: result.value, replayed: false };
    });
  }

  recordRevision(input: Parameters<GovernanceRecordsApi["recordGoalTreeRevision"]>[0]): number {
    this.repository.appendEvent({
      event_id: randomUUID(), project_id: input.project_id, actor_id: input.authority.actor_id,
      type: "goal_tree_proposal.revision_requested", object_type: "goal_tree_proposal", object_id: input.proposal_id,
      reason: "",
      payload: {
        supersedes_proposal_id: input.supersedes_proposal_id, supersedes_item_ids: input.supersedes_item_ids,
        authority_source: input.authority.authority_source, conversation_ref: input.authority.conversation_ref,
        message_ref: input.authority.message_ref,
      }, at: input.at,
    });
    return this.repository.eventCursor(input.project_id);
  }

  recordCheck(input: Parameters<GovernanceRecordsApi["recordGoalTreeCheck"]>[0]): number {
    this.repository.appendEvent({
      event_id: randomUUID(), project_id: input.project_id, actor_id: input.actor_id,
      type: "goal_tree_proposal.checked", object_type: "goal_tree_proposal", object_id: input.proposal_id,
      reason: "",
      payload: { conflict_item_ids: input.conflict_item_ids, planning_issue_codes: input.planning_issue_codes },
      at: input.at,
    });
    return this.repository.eventCursor(input.project_id);
  }

  recordSubmission(input: Parameters<GovernanceRecordsApi["recordGoalTreeSubmission"]>[0]): number {
    this.repository.appendEvent({
      event_id: randomUUID(), project_id: input.project_id, actor_id: input.actor_id,
      type: input.supersedes_proposal_id ? "goal_tree_proposal.revised" : "goal_tree_proposal.submitted",
      object_type: "goal_tree_proposal", object_id: input.proposal_id,
      reason: "",
      payload: { root_goal_id: input.root_goal_id,
        base_event_cursor: input.base_event_cursor, version: input.version,
        supersedes_proposal_id: input.supersedes_proposal_id, item_ids: input.item_ids },
      at: input.at,
    });
    return this.repository.eventCursor(input.project_id);
  }
}
