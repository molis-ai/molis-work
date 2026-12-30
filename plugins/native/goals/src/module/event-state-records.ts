import type { GoalCitedSubject, GoalEventConcernStatus, GoalEventConcernView, GoalEventScope, GoalEventAgreementChange, GoalEventAppliedDecisionView, GoalEventDecisionCommitment, GoalEventDecisionEffect, GoalEventDecisionOption, GoalEventDecisionPurpose, GoalEventDecisionRequestView, GoalEventTrustedAuthoritySource, GoalEventClosureView, GoalEventProgressSummaryView, GoalEventUnmetReason, GoalAgreementMissingPart, GoalEventAgreementView, GoalEventStateOwnerView, GoalEventWorkStatus } from "../contract/goals.js";
import { storedJson } from "../stored-json.js";
import { rowText, sqliteJson, type GoalsSqliteDatabase } from "./repository.js";

type Row = Record<string, unknown>;

/** `goal_event_concerns`: the concerns raised on a Goal. */
export function createGoalEventConcernRecords(db: GoalsSqliteDatabase) {
  const self = {
    insertConcern(input: {
    concernId: string;
    projectId: string;
    goalId: string;
    eventId: string;
    title: string;
    statement: string;
    scope: GoalEventScope;
    blocksClosure: boolean;
    citedSubjects: readonly GoalCitedSubject[];
    at: string;
  }): void {
    db.prepare(`
      INSERT INTO goal_event_concerns (
        concern_id, goal_id, event_id, title, statement, scope_json,
        blocks_closure, status, cited_subjects_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)
    `).run(
      input.concernId, input.goalId, input.eventId, input.title, input.statement,
      sqliteJson(input.scope), input.blocksClosure ? 1 : 0, sqliteJson(input.citedSubjects), input.at, input.at,
    );
  },
    getConcern(goalId: string, concernId: string): GoalEventConcernView | null {
    const row = db.prepare(
      "SELECT *, rowid AS stored_row FROM goal_event_concerns WHERE concern_id = ? AND goal_id = ?",
    ).get(concernId, goalId) as Row | undefined;
    return row ? mapConcern(row) : null;
  },
    updateConcern(input: {
    concernId: string;
    status: GoalEventConcernStatus;
    previousStatus: GoalEventConcernStatus;
    reason: string;
    resolutionEventId: string;
    citedDecisionId: string | null;
    at: string;
  }): void {
    db.prepare(`
      UPDATE goal_event_concerns SET
        status = ?, previous_status = ?, resolution_reason = ?,
        resolution_event_id = ?, cited_decision_id = ?, updated_at = ?
      WHERE concern_id = ?
    `).run(
      input.status, input.previousStatus, input.reason, input.resolutionEventId,
      input.citedDecisionId, input.at, input.concernId,
    );
  },
    listConcerns(goalId: string): GoalEventConcernView[] {
    return (db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_event_concerns WHERE goal_id = ?
      ORDER BY created_at ASC, concern_id ASC
    `).all(goalId) as Row[]).map(mapConcern);
  },
    openBlockingConcerns(goalId: string): GoalEventConcernView[] {
    return self.listConcerns(goalId).filter((concern) =>
      concern.status === "open" && concern.blocks_closure);
  },
  };
  return self;
}
export type GoalEventConcernRecords = ReturnType<typeof createGoalEventConcernRecords>;

function mapConcern(row: Row): GoalEventConcernView {
  return {
    concern_id: rowText(row.concern_id),
    event_id: rowText(row.event_id),
    title: rowText(row.title),
    statement: rowText(row.statement),
    scope: storedJson(row, "goal_event_concerns", "scope_json", EMPTY_SCOPE),
    blocks_closure: Number(row.blocks_closure) === 1,
    status: rowText(row.status) as GoalEventConcernStatus,
    resolution_reason: row.resolution_reason == null ? null : rowText(row.resolution_reason),
    resolution_event_id: row.resolution_event_id == null ? null : rowText(row.resolution_event_id),
    cited_decision_id: row.cited_decision_id == null ? null : rowText(row.cited_decision_id),
    cited_subjects: storedJson(row, "goal_event_concerns", "cited_subjects_json", [] as GoalCitedSubject[]),
    previous_status: row.previous_status == null ? null : rowText(row.previous_status) as GoalEventConcernStatus,
    created_at: rowText(row.created_at),
    updated_at: rowText(row.updated_at),
  };
}


/** `goal_event_decision_requests` and `goal_event_applied_decisions`: the decisions asked for and the ones applied. */
export function createGoalEventDecisionRecords(db: GoalsSqliteDatabase) {
  function getAppliedDecisionRow(goalId: string, decisionId: string): Row | undefined {
    return db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_event_applied_decisions
      WHERE decision_id = ? AND goal_id = ?
    `).get(decisionId, goalId) as Row | undefined;
  }
  return {
    insertDecisionRequest(input: {
    requestId: string;
    projectId: string;
    goalId: string;
    eventId: string;
    question: string;
    options: GoalEventDecisionOption[];
    scope: GoalEventScope;
    purpose: GoalEventDecisionPurpose;
    proposedChange: GoalEventAgreementChange | null;
    commitment: GoalEventDecisionCommitment | null;
    at: string;
  }): void {
    db.prepare(`
      INSERT INTO goal_event_decision_requests (
        request_id, goal_id, event_id, question, options_json, scope_json,
        purpose, proposed_change_json, commitment_json, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
    `).run(
      input.requestId, input.goalId, input.eventId, input.question,
      sqliteJson(input.options), sqliteJson(input.scope), input.purpose,
      input.proposedChange == null ? null : sqliteJson(input.proposedChange),
      input.commitment == null ? null : sqliteJson(input.commitment), input.at,
    );
  },
    getDecisionRequest(goalId: string, requestId: string): GoalEventDecisionRequestView | null {
    const row = db.prepare(
      "SELECT *, rowid AS stored_row FROM goal_event_decision_requests WHERE request_id = ? AND goal_id = ?",
    ).get(requestId, goalId) as Row | undefined;
    return row ? mapDecisionRequest(row) : null;
  },
    markRequestDecided(requestId: string): void {
    db.prepare("UPDATE goal_event_decision_requests SET status = 'decided' WHERE request_id = ?")
      .run(requestId);
  },
    listDecisionRequests(goalId: string): GoalEventDecisionRequestView[] {
    return (db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_event_decision_requests WHERE goal_id = ?
      ORDER BY created_at ASC, request_id ASC
    `).all(goalId) as Row[]).map(mapDecisionRequest);
  },
    insertAppliedDecision(input: {
    decisionId: string;
    projectId: string;
    goalId: string;
    governanceDecisionId: string;
    requestId: string | null;
    eventId: string;
    selectedOptionId: string | null;
    conclusion: string;
    acceptsRequirements: boolean;
    effects: GoalEventDecisionEffect[];
    scope: GoalEventScope;
    commitment: GoalEventDecisionCommitment;
    authorizedChange: GoalEventAgreementChange | null;
    configVersion: number | null;
    agreementVersion: number | null;
    actorId: string;
    authoritySource: GoalEventTrustedAuthoritySource;
    at: string;
  }): void {
    db.prepare(`
      INSERT INTO goal_event_applied_decisions (
        decision_id, goal_id, governance_decision_id, request_id, event_id,
        selected_option_id, conclusion, accepts_requirements, effects_json, scope_json,
        commitment_json, authorized_change_json, config_version, agreement_version, actor_id, authority_source, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.decisionId, input.goalId, input.governanceDecisionId, input.requestId,
      input.eventId, input.selectedOptionId, input.conclusion, input.acceptsRequirements ? 1 : 0,
      sqliteJson(input.effects), sqliteJson(input.scope), sqliteJson(input.commitment),
      input.authorizedChange == null ? null : sqliteJson(input.authorizedChange),
      input.configVersion, input.agreementVersion, input.actorId, input.authoritySource, input.at,
    );
  },
    getAppliedDecision(goalId: string, decisionId: string): GoalEventAppliedDecisionView | null {
    const row = getAppliedDecisionRow(goalId, decisionId);
    return row ? mapAppliedDecision(row) : null;
  },
    getAppliedDecisionByGovernanceId(goalId: string, governanceDecisionId: string): GoalEventAppliedDecisionView | null {
    const row = db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_event_applied_decisions
      WHERE governance_decision_id = ? AND goal_id = ?
    `).get(governanceDecisionId, goalId) as Row | undefined;
    return row ? mapAppliedDecision(row) : null;
  },
    getAppliedDecisionEventId(goalId: string, decisionId: string): string | null {
    const row = getAppliedDecisionRow(goalId, decisionId);
    return row?.event_id == null ? null : rowText(row.event_id);
  },
    listAppliedDecisions(goalId: string): GoalEventAppliedDecisionView[] {
    return (db.prepare(`
      SELECT d.*, d.rowid AS stored_row FROM goal_event_applied_decisions d
      JOIN goal_work_events e ON e.event_id = d.event_id AND e.goal_id = d.goal_id
      WHERE d.goal_id = ?
      ORDER BY e.journal_seq ASC, d.decision_id ASC
    `).all(goalId) as Row[]).map(mapAppliedDecision);
  },
  };
}
export type GoalEventDecisionRecords = ReturnType<typeof createGoalEventDecisionRecords>;

/** A decision of the Goal, marked with whether it was recorded in the round of work the Goal is in now. */
export type AppliedDecisionWithRound = GoalEventAppliedDecisionView & { in_current_round: boolean };

export function goalForDecisionRequest(db: GoalsSqliteDatabase, requestId: string): string | null {
  const row = db.prepare("SELECT goal_id FROM goal_event_decision_requests WHERE request_id = ?")
    .get(requestId) as { goal_id: string } | undefined;
  return row?.goal_id ?? null;
}

/**
 * Every decision of the Goal in the order it was recorded, each marked with whether it falls in the round of work the Goal is in
 * now: after the latest time it was reopened or resumed. A completed or cancelled Goal works again only through one of those two
 * events, so what was decided before the latest of them belongs to a round that is over.
 */
export function listDecisionsByRound(db: GoalsSqliteDatabase, goalId: string): AppliedDecisionWithRound[] {
  return (db.prepare(`
    SELECT d.*, d.rowid AS stored_row, e.journal_seq > COALESCE((
      SELECT MAX(r.journal_seq) FROM goal_work_events r
      WHERE r.goal_id = ? AND r.kind = 'system'
        AND json_extract(r.payload_json, '$.operation') IN ('completion_reopened', 'work_resumed')
    ), 0) AS in_current_round
    FROM goal_event_applied_decisions d
    JOIN goal_work_events e ON e.event_id = d.event_id AND e.goal_id = d.goal_id
    WHERE d.goal_id = ?
    ORDER BY e.journal_seq ASC, d.decision_id ASC
  `).all(goalId, goalId) as Row[]).map((row) => ({
    ...mapAppliedDecision(row),
    in_current_round: Number(row.in_current_round) === 1,
  }));
}

function mapDecisionRequest(row: Row): GoalEventDecisionRequestView {
  return {
    request_id: rowText(row.request_id),
    event_id: rowText(row.event_id),
    question: rowText(row.question),
    options: storedJson(row, "goal_event_decision_requests", "options_json", []),
    scope: storedJson(row, "goal_event_decision_requests", "scope_json", EMPTY_SCOPE),
    purpose: (row.purpose == null ? "suggestion" : rowText(row.purpose)) as GoalEventDecisionPurpose,
    proposed_change: storedJson<GoalEventAgreementChange | null>(row, "goal_event_decision_requests", "proposed_change_json", null),
    commitment: row.commitment_json == null ? null : storedJson<GoalEventDecisionCommitment>(row, "goal_event_decision_requests", "commitment_json", { outcome: "", requirements: [] }),
    status: rowText(row.status) as GoalEventDecisionRequestView["status"],
    created_at: rowText(row.created_at),
  };
}

function mapAppliedDecision(row: Row): GoalEventAppliedDecisionView {
  return {
    decision_id: rowText(row.decision_id),
    governance_decision_id: rowText(row.governance_decision_id),
    request_id: row.request_id == null ? null : rowText(row.request_id),
    selected_option_id: row.selected_option_id == null ? null : rowText(row.selected_option_id),
    conclusion: rowText(row.conclusion),
    accepts_requirements: Number(row.accepts_requirements) === 1,
    effects: storedJson<GoalEventDecisionEffect[]>(row, "goal_event_applied_decisions", "effects_json", []),
    scope: storedJson(row, "goal_event_applied_decisions", "scope_json", EMPTY_SCOPE),
    commitment: storedJson<GoalEventDecisionCommitment>(row, "goal_event_applied_decisions", "commitment_json", { outcome: "", requirements: [] }),
    authorized_change: storedJson<GoalEventAgreementChange | null>(row, "goal_event_applied_decisions", "authorized_change_json", null),
    config_version: row.config_version == null ? null : Number(row.config_version),
    agreement_version: row.agreement_version == null ? null : Number(row.agreement_version),
    actor_id: rowText(row.actor_id),
    authority_source: rowText(row.authority_source) as GoalEventTrustedAuthoritySource,
    recorded_at: rowText(row.recorded_at),
  };
}


/** `goal_event_progress_summaries` and `goal_event_closures`: what a Goal's work has produced and how it was closed. */
export function createGoalEventOutcomeRecords(db: GoalsSqliteDatabase) {
  return {
    insertProgress(input: {
    summaryId: string;
    projectId: string;
    goalId: string;
    eventId: string;
    summary: string;
    basedOnCursor: number;
    nextStep: string | null;
    nextActor: string | null;
    actorId: string;
    at: string;
  }): void {
    db.prepare(`
      INSERT INTO goal_event_progress_summaries (
        summary_id, goal_id, event_id, summary_text, based_on_cursor,
        next_step, next_actor, actor_id, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.summaryId, input.goalId, input.eventId, input.summary,
      input.basedOnCursor, input.nextStep, input.nextActor, input.actorId, input.at,
    );
  },
    latestProgress(goalId: string): Omit<GoalEventProgressSummaryView, "stale" | "stale_because_cursor"> | null {
    const row = db.prepare(`
      SELECT s.* FROM goal_event_progress_summaries s
      JOIN goal_work_events e ON e.event_id = s.event_id AND e.goal_id = s.goal_id
      WHERE s.goal_id = ?
      ORDER BY e.journal_seq DESC LIMIT 1
    `).get(goalId) as Row | undefined;
    if (!row) return null;
    return {
      summary_id: rowText(row.summary_id),
      event_id: rowText(row.event_id),
      summary: rowText(row.summary_text),
      based_on_cursor: Number(row.based_on_cursor),
      next_step: row.next_step == null ? null : rowText(row.next_step),
      next_actor: row.next_actor == null ? null : rowText(row.next_actor),
      recorded_at: rowText(row.recorded_at),
      actor_id: rowText(row.actor_id),
    };
  },
    insertClosure(input: {
    closureId: string;
    projectId: string;
    goalId: string;
    eventId: string;
    kind: "complete" | "cancel";
    result: string | null;
    reason: string;
    completionApplied: boolean;
    expectedConfigVersion: number;
    expectedAgreementVersion: number;
    configVersion: number | null;
    agreementVersion: number | null;
    unmetReasons: GoalEventUnmetReason[];
    acceptanceRound: number | null;
    at: string;
  }): void {
    db.prepare(`
      INSERT INTO goal_event_closures (
        closure_id, goal_id, event_id, kind, result, reason, completion_applied,
        expected_config_version, expected_agreement_version, config_version, agreement_version,
        unmet_reasons_json, superseded, recorded_at, acceptance_round
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(
      input.closureId, input.goalId, input.eventId, input.kind, input.result,
      input.reason, input.completionApplied ? 1 : 0, input.expectedConfigVersion,
      input.expectedAgreementVersion, input.configVersion, input.agreementVersion,
      sqliteJson(input.unmetReasons), input.at, input.acceptanceRound,
    );
  },
    latestClosure(goalId: string): GoalEventClosureView | null {
    const row = db.prepare(`
      SELECT c.*, c.rowid AS stored_row FROM goal_event_closures c
      JOIN goal_work_events e ON e.event_id = c.event_id AND e.goal_id = c.goal_id
      WHERE c.goal_id = ?
      ORDER BY e.journal_seq DESC LIMIT 1
    `).get(goalId) as Row | undefined;
    return row ? mapClosure(row) : null;
  },
    currentAppliedClosure(goalId: string): GoalEventClosureView | null {
    const row = db.prepare(`
      SELECT c.*, c.rowid AS stored_row FROM goal_event_closures c
      JOIN goal_work_events e ON e.event_id = c.event_id AND e.goal_id = c.goal_id
      WHERE c.goal_id = ?
        AND c.completion_applied = 1 AND c.superseded = 0
      ORDER BY e.journal_seq DESC LIMIT 1
    `).get(goalId) as Row | undefined;
    return row ? mapClosure(row) : null;
  },
    closureByEventId(goalId: string, eventId: string): GoalEventClosureView | null {
    const row = db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_event_closures WHERE event_id = ? AND goal_id = ?
    `).get(eventId, goalId) as Row | undefined;
    return row ? mapClosure(row) : null;
  },
    supersedeAppliedClosures(goalId: string, reason: string | null): void {
    db.prepare(`
      UPDATE goal_event_closures SET superseded = 1, superseded_reason = ?
      WHERE goal_id = ? AND completion_applied = 1 AND superseded = 0
    `).run(reason, goalId);
  },
    setFulfillment(goalId: string, state: "unmet" | "satisfied", at: string): void {
    db.prepare("UPDATE goals SET fulfillment_state = ?, updated_at = ? WHERE goal_id = ?")
      .run(state, at, goalId);
  },
  };
}
export type GoalEventOutcomeRecords = ReturnType<typeof createGoalEventOutcomeRecords>;

function mapClosure(row: Row): GoalEventClosureView {
  return {
    closure_id: rowText(row.closure_id),
    event_id: rowText(row.event_id),
    kind: rowText(row.kind) as GoalEventClosureView["kind"],
    result: row.result == null ? null : rowText(row.result),
    reason: rowText(row.reason),
    recorded: true,
    completion_applied: Number(row.completion_applied) === 1,
    expected_config_version: Number(row.expected_config_version),
    expected_agreement_version: Number(row.expected_agreement_version ?? 0),
    config_version: row.config_version == null ? null : Number(row.config_version),
    agreement_version: row.agreement_version == null ? null : Number(row.agreement_version),
    unmet_reasons: storedJson(row, "goal_event_closures", "unmet_reasons_json", []),
    superseded: Number(row.superseded) === 1,
    superseded_reason: row.superseded_reason == null ? null : rowText(row.superseded_reason),
    recorded_at: rowText(row.recorded_at),
    acceptance_round: row.acceptance_round == null ? null : Number(row.acceptance_round),
  };
}


export function goalHasEventStateOwner(db: GoalsSqliteDatabase, goalId: string): boolean {
  return Boolean(db.prepare(
    "SELECT 1 FROM goal_event_state_owners WHERE goal_id = ? LIMIT 1",
  ).get(goalId));
}

/** `goal_event_state_owners`, `goal_event_work_status` and `goal_event_agreements`: who owns a Goal's event state, its work status and its agreement. */
export function createGoalEventOwnerRecords(db: GoalsSqliteDatabase) {
  return {
    isOwner(goalId: string): boolean {
    return goalHasEventStateOwner(db, goalId);
  },
    readOwner(goalId: string): GoalEventStateOwnerView | null {
    const row = db.prepare(
      "SELECT * FROM goal_event_state_owners WHERE goal_id = ?",
    ).get(goalId) as Row | undefined;
    if (!row) return null;
    return {
      kind: "event_work",
      adopted_at: rowText(row.adopted_at),
      adopted_by: rowText(row.adopted_by),
      source: rowText(row.source) as GoalEventStateOwnerView["source"],
    };
  },
    adoptOwner(input: {
    projectId: string;
    goalId: string;
    actorId: string;
    source: "intent" | "configuration" | "continue";
    at: string;
  }): void {
    db.prepare(`
      INSERT OR IGNORE INTO goal_event_state_owners (
        goal_id, owner, source, adopted_at, adopted_by
      ) VALUES (?, 'event_work', ?, ?, ?)
    `).run(input.goalId, input.source, input.at, input.actorId);
    db.prepare(`
      INSERT OR IGNORE INTO goal_event_work_status (goal_id, work_status, updated_at)
      VALUES (?, 'open', ?)
    `).run(input.goalId, input.at);
  },
    workStatus(goalId: string): GoalEventWorkStatus {
    const row = db.prepare(
      "SELECT work_status FROM goal_event_work_status WHERE goal_id = ?",
    ).get(goalId) as Row | undefined;
    return row ? rowText(row.work_status) as GoalEventWorkStatus : "open";
  },
    setWorkStatus(goalId: string, status: GoalEventWorkStatus, at: string): void {
    db.prepare(`
      INSERT INTO goal_event_work_status (goal_id, work_status, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(goal_id) DO UPDATE SET work_status = excluded.work_status, updated_at = excluded.updated_at
    `).run(goalId, status, at);
  },
    latestAgreement(goalId: string): { version: number; outcome: string; actor_id: string; created_at: string; by_person: boolean } | null {
    const row = db.prepare(`
      SELECT agreements.*, events.actor_kind FROM goal_event_agreements agreements
      LEFT JOIN goal_work_events events ON events.event_id = agreements.event_id
      WHERE agreements.goal_id = ?
      ORDER BY agreements.version DESC LIMIT 1
    `).get(goalId) as Row | undefined;
    if (!row) return null;
    return {
      version: Number(row.version),
      outcome: rowText(row.outcome),
      actor_id: rowText(row.actor_id),
      created_at: rowText(row.created_at),
      by_person: row.actor_kind === "user",
    };
  },
    insertAgreement(input: {
    projectId: string;
    goalId: string;
    version: number;
    outcome: string;
    actorId: string;
    at: string;
    eventId: string;
  }): void {
    db.prepare(`
      INSERT INTO goal_event_agreements (
        goal_id, version, outcome, actor_id, created_at, event_id
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(input.goalId, input.version, input.outcome, input.actorId, input.at, input.eventId);
  },
  };
}
export type GoalEventOwnerRecords = ReturnType<typeof createGoalEventOwnerRecords>;

export function agreementView(
  agreement: { version: number; outcome: string; actor_id: string; created_at: string; by_person: boolean } | null,
  requirementCount: number,
  goalOutcome: string,
): GoalEventAgreementView {
  const outcome = agreement?.outcome?.trim() || goalOutcome.trim();
  const missing: GoalAgreementMissingPart[] = [];
  if (!outcome) missing.push("outcome");
  if (requirementCount < 1) missing.push("requirement");
  return {
    version: agreement?.version ?? 0,
    outcome,
    has_minimum_result_agreement: missing.length === 0,
    missing,
    updated_at: agreement?.created_at ?? null,
    updated_by: agreement?.actor_id ?? null,
    updated_by_person: agreement?.by_person ?? false,
  };
}

/** The Goal event state's four table families, each written by its own class. */
export function createGoalEventStateRepository(db: GoalsSqliteDatabase) {
  const owner = createGoalEventOwnerRecords(db);
  const concerns = createGoalEventConcernRecords(db);
  const decisions = createGoalEventDecisionRecords(db);
  const outcomes = createGoalEventOutcomeRecords(db);
  return {
    owner,
    concerns,
    decisions,
    outcomes,
  };
}
export type GoalEventStateRepository = ReturnType<typeof createGoalEventStateRepository>;

export const EMPTY_SCOPE: GoalEventScope = {
  requirement_ids: [],
  event_ids: [],
  concern_ids: [],
  action: null,
};
