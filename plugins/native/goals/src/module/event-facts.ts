import { goalIntentRequirements } from "../intent-requirements.js";
import type { CreateGoalIntentRequirementInput, CreateGoalIntentResult, GoalEventIntentApi, GoalHungRequirement, GoalIntentSourceKind, AcknowledgeGoalEventInput, GoalEventAcknowledgementCategory, GoalEventAcknowledgementReference, GoalEventAcknowledgementsApi, GoalEventMutationResult, ConfigureGoalEventsInput, ConfigureGoalEventsResult, GoalEventConfigView, GoalEventFactsApi, GoalEventHistoryPage, GoalEventHistoryQuery, GoalEventLatestReports, GoalEventLatestReportsQuery, GoalEventListPage, GoalEventListQuery, GoalEventStateApi, GoalRequirementLink, GoalEventTimelinePage, GoalWorkEventRecord, ReportGoalEventsInput, ReportGoalEventsRecordedResult } from "../contract/goals.js";
import { GoalsCommandContext, requestHash } from "./command-support.js";
import { createGoalEventFactsRepository, type GoalEventFactsRepository } from "./event-facts-records.js";
import { GoalEventState } from "./event-state.js";
import { goalErrors } from "./errors.js";
import type { StoredWorkEvent } from "./event-facts-records.js";
import { requiredText } from "./event-facts-validation.js";
import { createGoalEventStateRepository, type GoalEventStateRepository } from "./event-state-records.js";
import { eventActorKind, mutateGoalEventState } from "./event-state-authorization.js";
import { insertGoalSystemEvent } from "./event-system-payload.js";
import { requireWritableGoal } from "./command-support.js";
import { createGoalEventConfiguration, type GoalEventConfiguration } from "./event-facts-operations.js";
import { createGoalEventFactsConfig, type GoalEventFactsConfig } from "./event-facts-operations.js";
import { createGoalEventReads, type GoalEventReads } from "./event-facts-operations.js";
import { createGoalEventReporting, type GoalEventReporting } from "./event-facts-operations.js";
import { goalRequirementTerms, readGoalRequirementLinks } from "./event-facts-validation.js";
import type { GoalEventCompletionContext } from "./event-state-authorization.js";
import { resolveGoalPolicy } from "./query.js";

export function createGoalEventIntent(context: GoalsCommandContext, records: GoalEventFactsRepository, state: GoalEventState, actorKind: (kind: "user" | "runtime" | undefined) => "user" | "runtime" | null): GoalEventIntentApi {
  return {
    replay(projectId: string, actorId: string, idempotencyKey: string, hash: string): CreateGoalIntentResult | null {
    return context.replay(projectId, actorId, "create_goal_intent", idempotencyKey, hash);
  },
    remember(projectId: string, actorId: string, idempotencyKey: string, hash: string, result: CreateGoalIntentResult, at: string): void {
    context.remember(projectId, actorId, "create_goal_intent", idempotencyKey, hash, result, at);
  },
    recordArtifacts(input: {
    project_id: string;
    goal_id: string;
    actor_id: string;
    actor_kind?: "user" | "runtime";
    source_kind?: GoalIntentSourceKind;
    outcome?: string;
    requirements?: CreateGoalIntentRequirementInput[];
  }): GoalHungRequirement[] {
    const goal = context.requireGoal(input.project_id, input.goal_id);
    state.adoptOwner({
      project_id: input.project_id,
      goal_id: input.goal_id,
      actor_id: input.actor_id,
      source: "intent",
      outcome: input.outcome,
    });
    const at = context.now().toISOString();
    // Goals records only that it hung each requirement and where it came from; the requirement itself goes to the platform's
    // acceptance once this transaction has committed (`acceptance.requirements.set@1`, contract-design §10.3).
    const hung = goalIntentRequirements(input.goal_id, input.requirements);
    for (const requirement of hung) {
      records.requirements.insertLink({
        project_id: input.project_id, goal_id: input.goal_id, requirement_id: requirement.requirement_id,
        origin: { kind: "create_input" }, created_in_config_version: 0, created_at: at,
      });
    }
    state.insertSystem(goal, input.actor_id, actorKind(input.actor_kind), {
      operation: "intent_created",
      source_kind: input.source_kind ?? "web",
    });
    return hung;
  },
  };
}
export type GoalEventIntent = ReturnType<typeof createGoalEventIntent>;

/** What an acknowledgement may point at, by the system operation that wrote the record; a configuration record is a requirement too. */
const SYSTEM_CATEGORIES: Readonly<Record<string, GoalEventAcknowledgementCategory>> = {
  observation_note: "note",
  agreement_set: "requirement",
  user_decision: "decision",
};

function acknowledgeable(event: StoredWorkEvent): { category: GoalEventAcknowledgementCategory; operation: string | null } | null {
  if (event.kind === "configuration") return { category: "requirement", operation: null };
  const operation = event.kind === "system" ? String(event.payload.operation ?? "") : "";
  const category = Object.hasOwn(SYSTEM_CATEGORIES, operation) ? SYSTEM_CATEGORIES[operation] : undefined;
  return category ? { category, operation } : null;
}

/**
 * An AI session's statement that it read a note, a requirement or the person's decision on a Goal and how it will treat it. A claim, not a
 * fact about the Goal: it lands as one `system` record on the Goal's timeline and changes nothing else. Who said it comes from the call
 * (`by`); the record it is about is copied from that record, not from the input. The note's length (1 to 300 characters) and the treatment
 * word are the action schema's rules. A cancelled Goal takes it like any ordinary record and stays cancelled.
 */
export function createGoalEventAcknowledgements(context: GoalsCommandContext, facts: GoalEventFactsRepository, records: GoalEventStateRepository): GoalEventAcknowledgementsApi {
  const writes = { context, records, host: {
      requireWritableGoal: (projectId: string, goalId: string) => requireWritableGoal(context, projectId, goalId),
      actorKind: eventActorKind,
    } };
  function readReference(goalId: string, eventId: string): GoalEventAcknowledgementReference {
    const event = facts.workEvents.getWorkEvent(goalId, eventId);
    if (!event) throw goalErrors["goals.event_acknowledgement.reference_missing"]("Referenced record not found on goal", { key: "goals.error.event-acknowledgement.reference-missing" });
    const kind = acknowledgeable(event);
    if (!kind) throw goalErrors["goals.event_acknowledgement.reference_kind"]("Only notes, requirements and user decisions can be acknowledged", { key: "goals.error.event-acknowledgement.reference-kind" });
    // The record's own heading as stored (its author's words), or for a configuration record the one type it added: never Goals' words
    // about an operation, which are put into the reader's language when shown (`acknowledgementReferenceTitle`, plugins-10).
    const types = event.kind === "configuration" && Array.isArray(event.payload.types) ? event.payload.types as { name?: unknown }[] : [];
    const title = event.title || (types.length === 1 && typeof types[0]!.name === "string" ? types[0]!.name : "");
    return { event_id: event.event_id, category: kind.category, operation: kind.operation, title, journal_seq: event.journal_seq };
  }
  function assertCursor(projectId: string, cursor: number, reference: GoalEventAcknowledgementReference): void {
    if (cursor > context.repository.eventCursor(projectId)) {
      throw goalErrors["goals.event_acknowledgement.cursor_invalid"]("Acknowledgement cursor does not identify a project event", { key: "common.error.invalid" });
    }
    if (cursor < reference.journal_seq) {
      throw goalErrors["goals.event_acknowledgement.cursor_before_reference"]("Acknowledgement cursor precedes the referenced event", { key: "goals.error.event-acknowledgement.cursor-before-reference" });
    }
  }
  return {
    acknowledge(input: AcknowledgeGoalEventInput): GoalEventMutationResult {
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      event_id: input.event_id,
      treatment: input.treatment,
      note: input.note,
      read_cursor: input.read_cursor,
    });
    return mutateGoalEventState(writes, input, "acknowledge_goal_event", hash, (goal, actorKind) => {
      const note = requiredText(input.note, "goals.event_note.body_required", "Acknowledgement note is empty", { key: "goals.error.event-note.body-required" }).trim();
      const reference = readReference(goal.goal_id, input.event_id);
      assertCursor(goal.project_id, input.read_cursor, reference);
      const event = insertGoalSystemEvent(context, facts, goal, input.actor_id, actorKind, {
        operation: "input_acknowledged",
        reference,
        treatment: input.treatment,
        note,
        read_cursor: input.read_cursor,
        by: { channel: input.by.channel, runtime_id: input.by.runtime_id, session_id: input.by.session_id },
      });
      return { event_id: event.event_id, observed_event_cursor: event.journal_seq, recorded: true as const };
    });
  },
  };
}
export type GoalEventAcknowledgements = ReturnType<typeof createGoalEventAcknowledgements>;

export class GoalEventFacts implements GoalEventFactsApi {
  private readonly records: GoalEventFactsRepository;
  private readonly configWrites: GoalEventFactsConfig;
  /** The concrete classes stay private; outside the facade only the contract's state and intent calls are reachable. */
  private readonly eventState: GoalEventState;
  private readonly eventIntent: GoalEventIntent;
  readonly state: GoalEventStateApi;
  readonly intent: GoalEventIntentApi;
  private readonly configuration: GoalEventConfiguration;
  private readonly reporting: GoalEventReporting;
  private readonly reads: GoalEventReads;

  constructor(private readonly context: GoalsCommandContext) {
    this.records = createGoalEventFactsRepository(context.repository.db);
    this.configWrites = createGoalEventFactsConfig(context, this.records);
    this.eventState = new GoalEventState(
      context,
      this.records,
      createGoalEventStateRepository(context.repository.db),
      {
        requireWritableGoal: (projectId, goalId) => requireWritableGoal(this.context, projectId, goalId),
        actorKind: (kind) => eventActorKind(kind),
        configVersion: (goalId) => this.records.config.getConfig(goalId)?.current_version ?? 0,
        requirementLinks: (goalId) => readGoalRequirementLinks(this.records, goalId),
        requirementTerms: (goalId, reading) => goalRequirementTerms(this.records, goalId, reading),
        readCompletionContext: (projectId, goalId) => this.readCompletionContext(projectId, goalId),
      },
    );
    this.eventIntent = createGoalEventIntent(context, this.records, this.eventState, (kind) => eventActorKind(kind));
    this.state = this.eventState;
    this.intent = this.eventIntent;
    this.configuration = createGoalEventConfiguration(context, this.records, this.configWrites, this.eventState);
    this.reporting = createGoalEventReporting(context, this.records, this.configWrites, this.eventState);
    this.reads = createGoalEventReads(context, this.records);
  }

  configure(input: ConfigureGoalEventsInput): ConfigureGoalEventsResult {
    return this.configuration.configure(input);
  }

  report(input: ReportGoalEventsInput): ReportGoalEventsRecordedResult {
    return this.reporting.report(input);
  }

  readConfig(projectId: string, goalId: string): GoalEventConfigView {
    return this.configuration.readConfig(projectId, goalId);
  }

  listEvents(projectId: string, goalId: string, query: GoalEventListQuery = {}): GoalEventListPage {
    return this.reads.listEvents(projectId, goalId, query);
  }

  listLatestEvents(projectId: string, goalId: string, query: GoalEventHistoryQuery = {}): GoalEventHistoryPage {
    return this.reads.listLatestEvents(projectId, goalId, query);
  }

  listLatestTimeline(projectId: string, goalId: string, query: GoalEventHistoryQuery = {}): GoalEventTimelinePage {
    return this.reads.listLatestTimeline(projectId, goalId, query);
  }

  listLatestReports(projectId: string, goalId: string, query: GoalEventLatestReportsQuery = {}): GoalEventLatestReports {
    return this.reads.listLatestReports(projectId, goalId, query);
  }

  readEvent(projectId: string, goalId: string, eventId: string): GoalWorkEventRecord {
    return this.reads.readEvent(projectId, goalId, eventId);
  }

  readRequirementLinks(projectId: string, goalId: string): GoalRequirementLink[] {
    this.context.requireGoal(projectId, goalId);
    return readGoalRequirementLinks(this.records, goalId);
  }

  readIntentSourceKind(projectId: string, goalId: string): GoalIntentSourceKind | null {
    return this.reads.readIntentSourceKind(projectId, goalId);
  }

  readObservedEventCursor(projectId: string): number {
    return this.context.repository.eventCursor(projectId);
  }

  private readCompletionContext(projectId: string, goalId: string): GoalEventCompletionContext {
    const openDependencies = this.context.repository.db.prepare(`
      SELECT g.goal_id, g.title, g.fulfillment_state
      FROM goal_relations r
      JOIN goals g ON g.goal_id = r.to_goal_id
      WHERE r.from_goal_id = ?
        AND r.type = 'depends_on' AND r.state = 'active'
      ORDER BY g.goal_id
    `).all(goalId) as Array<{ goal_id: string; title: string; fulfillment_state: string }>;
    return {
      open_dependencies: openDependencies
        .filter((row) => row.fulfillment_state !== "satisfied")
        .map((row) => ({ goal_id: row.goal_id, title: row.title })),
      human_approval_required: resolveGoalPolicy(this.context.repository.listActivePolicyBindings(projectId, goalId)).human_approval,
    };
  }

  isEventStateOwner(projectId: string, goalId: string): boolean {
    this.context.requireGoal(projectId, goalId);
    return this.eventState.isEventStateOwner(goalId);
  }

  runImmediate<T>(operation: () => T): T {
    return this.context.repository.immediate(operation);
  }
}
