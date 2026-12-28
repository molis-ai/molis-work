import { libraryPartition } from "../module/command-support.js";
import type { GoalTreeProposalDecisionRecord, GoalTreeProposalItemRecord, GoalTreeProposalRecord, GovernanceSnapshot, GoalTreeItemOwner, GoalTreeSemanticReview, GovernanceRecordsApi, NewNativeGoalTreeProposal, NewNativeGoalTreeProposalItem, GoalTreeProposalDecisionResult } from "../contract/governance-collaboration.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { mapGoalTreeProposal, mapGoalTreeProposalDecision, mapGoalTreeProposalItem, text, type GovernanceRow, type GoalTreeApprovalHistory, json } from "./mappers.js";
import { treeErrors, requestErrors } from "./mappers.js";
import { randomUUID } from "node:crypto";
import { assertGovernanceTransition, deriveGoalTreeProposalState } from "./mappers.js";

export interface GovernanceSqliteStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid?: number | bigint };
}

/**
 * What Governance needs of a SQLite connection: statements, a transaction that nests, and a point it can roll back to without ending
 * the transaction (the Goal Tree preview). No free SQL: Governance sends nothing a plugin's statement check would refuse.
 * `savepoint` undoes the body's writes when `keep` is false or the body throws, and gives the body's value either way.
 */
export interface GovernanceSqliteDatabase {
  prepare(sql: string): GovernanceSqliteStatement;
  transaction<T>(operation: () => T): (() => T) & { immediate(): T };
  savepoint<T>(body: () => { readonly keep: boolean; readonly value: T }): T;
}

/**
 * The project's journal as Governance reaches it (PG-094 S9-1): the storage package's methods over `events` and
 * `idempotency_records`, which are not Goals' tables, so no statement here names either one (a plugin's SQL is refused when it does).
 */
export interface GovernanceJournal {
  eventCursor(projectId: string): number;
  appendEvent(input: {
    eventId: string; projectId: string; actorId: string; type: string; objectType: string; objectId: string;
    reason: string; payload: unknown; at: string;
  }): number;
  getIdempotency(projectId: string, actorId: string, operation: string, key: string): { request_hash: string; outcome: unknown } | null;
  putIdempotency(input: {
    projectId: string; actorId: string; operation: string; key: string; requestHash: string; outcome: unknown; at: string;
  }): void;
}

export function createGovernanceRepository(db: GovernanceSqliteDatabase, journal: GovernanceJournal, approvals?: GoalTreeApprovalHistory) {
  const self = {
    journal,
    immediate<T>(operation: () => T): T {
    return db.transaction(operation).immediate();
  },
    eventCursor(projectId: string): number {
    return journal.eventCursor(projectId);
  },
    snapshot(projectId: string): GovernanceSnapshot {
    return {
      goal_tree_proposals: self.listGoalTreeProposals(projectId),
    };
  },
    getGoalTreeProposal(projectId: string, proposalId: string): GoalTreeProposalRecord | null {
    return self.listGoalTreeProposals(projectId).find((item) => item.proposal_id === proposalId) ?? null;
  },
    listGoalTreeProposals(projectId: string): GoalTreeProposalRecord[] {
    const decisionsByProposal = new Map<string, GoalTreeProposalDecisionRecord[]>();
    const latestDecisionByItem = new Map<string, GoalTreeProposalDecisionRecord>();
    const effects = db.prepare("SELECT *, rowid AS stored_row FROM goal_tree_item_effects").all() as GovernanceRow[];
    const records = effects.map(row => {
      const approval = approvals?.read(projectId, text(row.approval_id));
      if (!approval || approval.review.target.subject.kind !== "goal-tree-proposal" || approval.review.target.subject.id !== row.proposal_id) {
        throw new ActionError("actions.conflict", "Materialized proposal item lacks its original decision", { text_key: "common.error.conflict" });
      }
      return mapGoalTreeProposalDecision(row, approval, libraryPartition(db));
    });
    for (const decision of records.sort((left, right) => left.created_at.localeCompare(right.created_at)
      || left.decision_id.localeCompare(right.decision_id))) {
      decisionsByProposal.set(decision.proposal_id, [
        ...(decisionsByProposal.get(decision.proposal_id) ?? []), decision,
      ]);
      // A final decision supersedes all previous conflicts, including events recorded in the same millisecond.
      if (decision.decision !== "conflict" || latestDecisionByItem.get(decision.item_id)?.decision === "conflict" || !latestDecisionByItem.has(decision.item_id)) {
        latestDecisionByItem.set(decision.item_id, decision);
      }
    }
    const itemsByProposal = new Map<string, GoalTreeProposalItemRecord[]>();
    for (const row of db.prepare(
      "SELECT *, rowid AS stored_row FROM goal_tree_proposal_items ORDER BY proposal_id, ordinal, item_id",
    ).all() as GovernanceRow[]) {
      const item = mapGoalTreeProposalItem(libraryPartition(db), row, latestDecisionByItem.get(text(row.item_id)) ?? null);
      itemsByProposal.set(item.proposal_id, [...(itemsByProposal.get(item.proposal_id) ?? []), item]);
    }
    return (db.prepare(
      "SELECT *, rowid AS stored_row FROM goal_tree_proposals ORDER BY created_at DESC, proposal_id",
    ).all() as GovernanceRow[]).map((row) => mapGoalTreeProposal(libraryPartition(db), 
      row,
      itemsByProposal.get(text(row.proposal_id)) ?? [],
      decisionsByProposal.get(text(row.proposal_id)) ?? [],
    ));
  },
    appendEvent(input: {
    event_id: string; project_id: string; actor_id: string; type: string;
    object_type: string; object_id: string; reason: string; payload: unknown; at: string;
  }): void {
    journal.appendEvent({
      eventId: input.event_id, projectId: input.project_id, actorId: input.actor_id, type: input.type,
      objectType: input.object_type, objectId: input.object_id, reason: input.reason, payload: input.payload, at: input.at,
    });
  },
  };
  return self;
}
export type GovernanceRepository = ReturnType<typeof createGovernanceRepository>;

/** Saves proposal state and the item outcomes linked to the original platform decision. */
export function createGovernanceGoalTreeRecords(db: GovernanceSqliteDatabase, journal: GovernanceJournal, approvals?: GoalTreeApprovalHistory) {
  const repository = createGovernanceRepository(db, journal, approvals);
  const self = {
    recordGoalTreeItemDecision(input: Parameters<GovernanceRecordsApi["recordGoalTreeItemDecision"]>[0]): GoalTreeProposalDecisionRecord {
    const decisionId = `goal-tree-decision-${randomUUID()}`;
    const decisionRecord: GoalTreeProposalDecisionRecord = {
      decision_id: decisionId,
      project_id: input.project_id,
      proposal_id: input.proposal_id,
      item_id: input.item.item_id,
      decision: input.decision,
      actor_id: input.authority.actor_id,
      authority_source: input.authority.authority_source,
      runtime_actor_id: input.runtime_actor_id,
      conversation_ref: input.authority.conversation_ref,
      message_ref: input.authority.message_ref,
      reason: input.reason,
      revision_proposal_id: input.revision_proposal_id,
      materialized_objects: input.materialized_objects,
      created_at: input.at,
    };
    self.insertItemEffect(decisionRecord);
    self.transitionGoalTreeItem({
      proposal_id: input.proposal_id,
      item_id: input.item.item_id,
      state: input.item_state,
      conflict: input.conflict,
      materialized_objects: input.materialized_objects,
      revision_proposal_id: input.revision_proposal_id,
      updated_at: input.at,
    });
    repository.appendEvent({
      event_id: randomUUID(),
      project_id: input.project_id,
      actor_id: input.authority.actor_id,
      type: `goal_tree_proposal.item_${input.decision}`,
      object_type: "goal_tree_proposal_item",
      object_id: input.item.item_id,
      reason: input.reason,
      payload: {
        proposal_id: input.proposal_id,
        item_state: input.item_state,
        authority_source: input.authority.authority_source,
        conversation_ref: input.authority.conversation_ref,
        message_ref: input.authority.message_ref,
        whole_confirmation_prompted: input.authority.whole_confirmation_prompted === true,
        prompted_proposal_id: input.authority.prompted_proposal_id ?? null,
        runtime_actor_id: input.runtime_actor_id,
        materialized_objects: input.materialized_objects,
        revision_proposal_id: input.revision_proposal_id,
        conflict: input.conflict,
      },
      at: input.at,
    });
    return decisionRecord;
  },
    refreshGoalTreeProposalState(projectId: string, proposalId: string, actorId: string, at: string, semanticReview: GoalTreeSemanticReview | null): void {
    const proposal = repository.getGoalTreeProposal(projectId, proposalId);
    if (!proposal) throw treeErrors.not_found("Goal tree proposal not found", { key: "goals.error.proposal-missing" });
    const hasOpen = proposal.items.some((item) => item.state === "pending" || item.state === "conflict");
    const state = deriveGoalTreeProposalState(proposal.items);
    self.transitionGoalTreeProposal(
      proposalId,
      state,
      {
          item_states: Object.fromEntries(proposal.items.map((item) => [item.item_id, item.state])),
          latest_decision_ids: proposal.decisions.map((decision) => decision.decision_id),
          semantic_review: semanticReview ?? proposal.decision?.semantic_review ?? null,
      },
      at,
      hasOpen ? null : at,
    );
    repository.appendEvent({
      event_id: randomUUID(),
      project_id: projectId,
      actor_id: actorId,
      type: "goal_tree_proposal.state_updated",
      object_type: "goal_tree_proposal",
      object_id: proposalId,
      // A journal reason is someone's own words; Goals' own records leave it empty and are named by their type when read (plugins-10).
      reason: "",
      payload: { state, item_states: Object.fromEntries(proposal.items.map((item) => [item.item_id, item.state])) },
      at,
    });
  },
    findGoalTreeItemOwner(itemId: string): GoalTreeItemOwner | null {
    const row = db.prepare(
      "SELECT proposal_id FROM goal_tree_proposal_items WHERE item_id = ?",
    ).get(itemId) as GovernanceRow | undefined;
    return row ? { proposal_id: text(row.proposal_id), project_id: libraryPartition(db) } : null;
  },
    insertGoalTreeProposal(proposal: NewNativeGoalTreeProposal): void {
    db.prepare(`INSERT INTO goal_tree_proposals (
      proposal_id, root_goal_id, submitted_by,
      submitted_session_id, state, version, supersedes_proposal_id,
      base_event_cursor, summary, narrative_json, decision_json,
      created_at, updated_at, decided_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)`)
      .run(
        proposal.proposal_id, proposal.root_goal_id,
        proposal.submitted_by, proposal.submitted_session_id ?? null,
        proposal.state, proposal.version, proposal.supersedes_proposal_id,
        proposal.base_event_cursor,
        proposal.summary, proposal.narrative == null ? null : json(proposal.narrative),
        proposal.created_at, proposal.updated_at,
      );
  },
    insertGoalTreeProposalItem(item: NewNativeGoalTreeProposalItem): void {
    db.prepare(`INSERT INTO goal_tree_proposal_items (
      item_id, proposal_id, ordinal, kind, operation, payload_json,
      source_refs_json, reason, explanation_json, confidence, affected_objects_json,
      baseline_versions_json, state, conflict_json,
      materialized_objects_json, revision_proposal_id, supersedes_item_id,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', NULL, ?, ?, ?)`)
      .run(
        item.item_id, item.proposal_id, item.ordinal, item.kind,
        item.operation, json(item.payload), json(item.source_refs), item.reason,
        item.explanation == null ? null : json(item.explanation), item.confidence,
        json(item.affected_objects), json(item.baseline_versions),
        item.state,
        item.supersedes_item_id, item.created_at, item.updated_at,
      );
  },
    supersedeGoalTreeProposal(proposalId: string, at: string): void {
    db.prepare("UPDATE goal_tree_proposals SET state = 'superseded', updated_at = ? WHERE proposal_id = ?")
      .run(at, proposalId);
    db.prepare(`UPDATE goal_tree_proposal_items SET state = 'superseded', updated_at = ?
      WHERE proposal_id = ? AND state IN ('pending', 'conflict')`).run(at, proposalId);
  },
    setGoalTreeItemCheck(proposalId: string, itemId: string, state: "pending" | "conflict", conflict: Record<string, unknown> | null, at: string): void {
    db.prepare(`UPDATE goal_tree_proposal_items
      SET state = ?, conflict_json = ?, updated_at = ? WHERE item_id = ? AND proposal_id = ?`)
      .run(state, conflict ? json(conflict) : null, at, itemId, proposalId);
  },
    transitionGoalTreeProposal(proposalId: string, state: GoalTreeProposalRecord["state"], decision: Record<string, unknown> | null, at: string, decidedAt: string | null = at): void {
    const current = db.prepare("SELECT state FROM goal_tree_proposals WHERE proposal_id = ?")
      .get(proposalId) as GovernanceRow | undefined;
    if (current) {
      assertGovernanceTransition("goal_tree_proposal", text(current.state) as GoalTreeProposalRecord["state"], state);
    }
    db.prepare(`UPDATE goal_tree_proposals
      SET state = ?, decision_json = ?, updated_at = ?, decided_at = ? WHERE proposal_id = ?`)
      .run(state, decision == null ? null : json(decision), at, decidedAt, proposalId);
  },
    transitionGoalTreeItem(input: {
    proposal_id: string;
    item_id: string;
    state: GoalTreeProposalItemRecord["state"];
    conflict?: Record<string, unknown> | null;
    materialized_objects?: GoalTreeProposalItemRecord["materialized_objects"];
    revision_proposal_id?: string | null;
    updated_at: string;
  }): void {
    const current = db.prepare(
      "SELECT state FROM goal_tree_proposal_items WHERE proposal_id = ? AND item_id = ?",
    ).get(input.proposal_id, input.item_id) as GovernanceRow | undefined;
    if (current) {
      assertGovernanceTransition("goal_tree_item", text(current.state) as GoalTreeProposalItemRecord["state"], input.state);
    }
    db.prepare(`UPDATE goal_tree_proposal_items SET state = ?, conflict_json = ?,
      materialized_objects_json = ?, revision_proposal_id = ?, updated_at = ?
      WHERE proposal_id = ? AND item_id = ?`)
      .run(
        input.state, input.conflict ? json(input.conflict) : null,
        json(input.materialized_objects ?? []), input.revision_proposal_id ?? null,
        input.updated_at, input.proposal_id, input.item_id,
      );
  },
    insertItemEffect(decision: GoalTreeProposalDecisionRecord): void {
    const approval = approvals?.current();
    if (!approval || approval.reference.owner.project_id !== decision.project_id || approval.actor_id !== decision.actor_id
      || approval.review.target.subject.kind !== "goal-tree-proposal" || approval.review.target.subject.id !== decision.proposal_id) {
      throw new ActionError("actions.forbidden", "Original decision is missing from the item transaction", { text_key: "common.error.forbidden" });
    }
    db.prepare(`INSERT INTO goal_tree_item_effects (
      effect_id, proposal_id, item_id, approval_id, result, runtime_actor_id, reason,
      revision_proposal_id, materialized_objects_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        decision.decision_id, decision.proposal_id,
        decision.item_id, approval.decision_id, decision.decision, decision.runtime_actor_id, decision.reason,
        decision.revision_proposal_id, json(decision.materialized_objects),
        decision.created_at,
      );
  },
  };
  return self;
}
export type GovernanceGoalTreeRecords = ReturnType<typeof createGovernanceGoalTreeRecords>;

/** Goal Tree submission, check and decision keys share one idempotent journal. */
export function createGovernanceProposalOperationStore(db: GovernanceSqliteDatabase, journal: GovernanceJournal) {
  const repository = createGovernanceRepository(db, journal);
  function execute<T>(operationName: "submit_goal_tree_proposal" | "check_goal_tree_proposal" | "decide_goal_tree_proposal", input: Parameters<GovernanceRecordsApi["executeGoalTreeSubmission"]>[0], operation: () => { value: T; at: string }): { value: T; replayed: boolean } {
    return repository.immediate(() => {
      const saved = journal.getIdempotency(input.project_id, input.actor_id, operationName, input.idempotency_key);
      if (saved) {
        if (saved.request_hash !== input.request_hash) {
          throw requestErrors.idempotency_key_reused("Idempotency key reused with different input", { key: "goals.error.request.idempotency-key-reused" });
        }
        const value = saved.outcome as T | null;
        if (value) return { value, replayed: true };
      }
      const result = operation();
      journal.putIdempotency({
        projectId: input.project_id, actorId: input.actor_id, operation: operationName, key: input.idempotency_key,
        requestHash: input.request_hash, outcome: result.value, at: result.at,
      });
      return { value: result.value, replayed: false };
    });
  }
  return {
    executeSubmission(input: Parameters<GovernanceRecordsApi["executeGoalTreeSubmission"]>[0], operation: Parameters<GovernanceRecordsApi["executeGoalTreeSubmission"]>[1]) {
    const result = execute("submit_goal_tree_proposal", input, () => {
      const value = operation();
      return { value, at: value.proposal.created_at };
    });
    return { ...result.value, replayed: result.replayed };
  },
    executeCheck(input: Parameters<GovernanceRecordsApi["executeGoalTreeCheck"]>[0], operation: Parameters<GovernanceRecordsApi["executeGoalTreeCheck"]>[1]) {
    return execute("check_goal_tree_proposal", input, operation).value;
  },
    executeGoalTreeDecision<TTransition>(input: Parameters<GovernanceRecordsApi["executeGoalTreeDecision"]>[0], operation: () => { value: Omit<GoalTreeProposalDecisionResult<TTransition>, "replayed">; at: string }): GoalTreeProposalDecisionResult<TTransition> {
    const result = execute("decide_goal_tree_proposal", input, operation);
    return { ...result.value, replayed: result.replayed };
  },
    recordGoalTreeDecision(input: Parameters<GovernanceRecordsApi["recordGoalTreeDecision"]>[0]): number {
    repository.appendEvent({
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
    return repository.eventCursor(input.project_id);
  },
    recordRevision(input: Parameters<GovernanceRecordsApi["recordGoalTreeRevision"]>[0]): number {
    repository.appendEvent({
      event_id: randomUUID(), project_id: input.project_id, actor_id: input.authority.actor_id,
      type: "goal_tree_proposal.revision_requested", object_type: "goal_tree_proposal", object_id: input.proposal_id,
      reason: "",
      payload: {
        supersedes_proposal_id: input.supersedes_proposal_id, supersedes_item_ids: input.supersedes_item_ids,
        authority_source: input.authority.authority_source, conversation_ref: input.authority.conversation_ref,
        message_ref: input.authority.message_ref,
      }, at: input.at,
    });
    return repository.eventCursor(input.project_id);
  },
    recordCheck(input: Parameters<GovernanceRecordsApi["recordGoalTreeCheck"]>[0]): number {
    repository.appendEvent({
      event_id: randomUUID(), project_id: input.project_id, actor_id: input.actor_id,
      type: "goal_tree_proposal.checked", object_type: "goal_tree_proposal", object_id: input.proposal_id,
      reason: "",
      payload: { conflict_item_ids: input.conflict_item_ids, planning_issue_codes: input.planning_issue_codes },
      at: input.at,
    });
    return repository.eventCursor(input.project_id);
  },
    recordSubmission(input: Parameters<GovernanceRecordsApi["recordGoalTreeSubmission"]>[0]): number {
    repository.appendEvent({
      event_id: randomUUID(), project_id: input.project_id, actor_id: input.actor_id,
      type: input.supersedes_proposal_id ? "goal_tree_proposal.revised" : "goal_tree_proposal.submitted",
      object_type: "goal_tree_proposal", object_id: input.proposal_id,
      reason: "",
      payload: { root_goal_id: input.root_goal_id,
        base_event_cursor: input.base_event_cursor, version: input.version,
        supersedes_proposal_id: input.supersedes_proposal_id, item_ids: input.item_ids },
      at: input.at,
    });
    return repository.eventCursor(input.project_id);
  },
  };
}
export type GovernanceProposalOperationStore = ReturnType<typeof createGovernanceProposalOperationStore>;

export function createGovernanceRecordStore(db: GovernanceSqliteDatabase, journal: GovernanceJournal, approvals?: GoalTreeApprovalHistory): GovernanceRecordsApi {
  const goalTrees = createGovernanceGoalTreeRecords(db, journal, approvals);
  const proposalOperations = createGovernanceProposalOperationStore(db, journal);
  return {
    executeGoalTreeSubmission: (...args) => proposalOperations.executeSubmission(...args),
    executeGoalTreeDecision: (input, operation) => proposalOperations.executeGoalTreeDecision(input, operation),
    recordGoalTreeDecision: (input) => proposalOperations.recordGoalTreeDecision(input),
    recordGoalTreeSubmission: (input) => proposalOperations.recordSubmission(input),
    executeGoalTreeCheck: (...args) => proposalOperations.executeCheck(...args),
    recordGoalTreeCheck: (input) => proposalOperations.recordCheck(input),
    recordGoalTreeRevision: (input) => proposalOperations.recordRevision(input),
    recordGoalTreeItemDecision: (...args) => goalTrees.recordGoalTreeItemDecision(...args),
    refreshGoalTreeProposalState: (...args) => goalTrees.refreshGoalTreeProposalState(...args),
    findGoalTreeItemOwner: (...args) => goalTrees.findGoalTreeItemOwner(...args),
    insertGoalTreeProposal: (...args) => goalTrees.insertGoalTreeProposal(...args),
    insertGoalTreeProposalItem: (...args) => goalTrees.insertGoalTreeProposalItem(...args),
    supersedeGoalTreeProposal: (...args) => goalTrees.supersedeGoalTreeProposal(...args),
    setGoalTreeItemCheck: (...args) => goalTrees.setGoalTreeItemCheck(...args),
    transitionGoalTreeProposal: (...args) => goalTrees.transitionGoalTreeProposal(...args),
    transitionGoalTreeItem: (...args) => goalTrees.transitionGoalTreeItem(...args),
    insertGoalTreeDecision: (...args) => goalTrees.insertItemEffect(...args),
  };
}
