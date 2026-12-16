import type {
  AcknowledgeGoalEventInput,
  GoalEventAcknowledgementCategory,
  GoalEventAcknowledgementReference,
  GoalEventAcknowledgementsApi,
  GoalEventMutationResult,
} from "../contract/goals.js";
import { requestHash, type GoalsCommandContext } from "./command-support.js";
import { goalErrors } from "./errors.js";
import type { StoredWorkEvent } from "./event-facts-work-event-records.js";
import type { GoalEventFactsRepository } from "./event-facts-repository.js";
import { requiredText } from "./event-facts-validation.js";
import type { GoalEventStateRepository } from "./event-state-repository.js";
import { eventActorKind, mutateGoalEventState, type GoalEventStateWriteDeps } from "./event-state-write.js";
import { insertGoalSystemEvent } from "./event-system-insert.js";
import { requireWritableGoal } from "./goal-writable.js";

/** What an acknowledgement may point at, by the system operation that wrote the record; a configuration record is a requirement too. */
const SYSTEM_CATEGORIES: Readonly<Record<string, GoalEventAcknowledgementCategory>> = {
  observation_note: "note",
  agreement_set: "requirement",
  user_decision: "decision",
};

function acknowledgeable(event: StoredWorkEvent): { category: GoalEventAcknowledgementCategory; operation: string | null } | null {
  if (event.kind === "configuration") return { category: "requirement", operation: null };
  const operation = event.kind === "system" ? String(event.payload.operation ?? "") : "";
  const category = SYSTEM_CATEGORIES[operation];
  return category ? { category, operation } : null;
}

/**
 * An AI session's statement that it read a note, a requirement or the person's decision on a Goal and how it will treat it. A claim, not a
 * fact about the Goal: it lands as one `system` record on the Goal's timeline and changes nothing else. Who said it comes from the call
 * (`by`); the record it is about is copied from that record, not from the input. The note's length (1 to 300 characters) and the treatment
 * word are the action schema's rules. A cancelled Goal takes it like any ordinary record and stays cancelled.
 */
export class GoalEventAcknowledgements implements GoalEventAcknowledgementsApi {
  private readonly writes: GoalEventStateWriteDeps;

  constructor(
    private readonly context: GoalsCommandContext,
    private readonly facts: GoalEventFactsRepository,
    records: GoalEventStateRepository,
  ) {
    this.writes = { context, records, host: {
      requireWritableGoal: (projectId, goalId) => requireWritableGoal(context, projectId, goalId),
      actorKind: eventActorKind,
    } };
  }

  acknowledge(input: AcknowledgeGoalEventInput): GoalEventMutationResult {
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      event_id: input.event_id,
      treatment: input.treatment,
      note: input.note,
      read_cursor: input.read_cursor,
    });
    return mutateGoalEventState(this.writes, input, "acknowledge_goal_event", hash, (goal, actorKind) => {
      const note = requiredText(input.note, "goals.event_note.body_required", "Acknowledgement note is empty", { key: "goals.error.event-note.body-required" }).trim();
      const reference = this.reference(goal.goal_id, input.event_id);
      this.assertCursor(goal.project_id, input.read_cursor, reference);
      const event = insertGoalSystemEvent(this.context, this.facts, goal, input.actor_id, actorKind, {
        operation: "input_acknowledged",
        reference,
        treatment: input.treatment,
        note,
        read_cursor: input.read_cursor,
        by: { channel: input.by.channel, runtime_id: input.by.runtime_id, session_id: input.by.session_id },
      });
      return { event_id: event.event_id, observed_event_cursor: event.journal_seq, recorded: true as const };
    });
  }

  /** The record on this Goal the caller named. One refusal covers a record that does not exist, is on another Goal or in another project. */
  private reference(goalId: string, eventId: string): GoalEventAcknowledgementReference {
    const event = this.facts.workEvents.getWorkEvent(goalId, eventId);
    if (!event) throw goalErrors["goals.event_acknowledgement.reference_missing"]("Referenced record not found on goal", { key: "goals.error.event-acknowledgement.reference-missing" });
    const kind = acknowledgeable(event);
    if (!kind) throw goalErrors["goals.event_acknowledgement.reference_kind"]("Only notes, requirements and user decisions can be acknowledged", { key: "goals.error.event-acknowledgement.reference-kind" });
    // The record's own heading as stored (its author's words), or for a configuration record the one type it added: never Goals' words
    // about an operation, which are put into the reader's language when shown (`acknowledgementReferenceTitle`, plugins-10).
    const types = event.kind === "configuration" && Array.isArray(event.payload.types) ? event.payload.types as { name?: unknown }[] : [];
    const title = event.title || (types.length === 1 && typeof types[0]!.name === "string" ? types[0]!.name : "");
    return { event_id: event.event_id, category: kind.category, operation: kind.operation, title, journal_seq: event.journal_seq };
  }

  /** The cursor is the session's own word for how far it had read: it only has to exist, and not be before the record it answers. */
  private assertCursor(projectId: string, cursor: number, reference: GoalEventAcknowledgementReference): void {
    if (cursor > this.context.repository.eventCursor(projectId)) {
      throw goalErrors["goals.event_acknowledgement.cursor_invalid"]("Acknowledgement cursor does not identify a project event", { key: "common.error.invalid" });
    }
    if (cursor < reference.journal_seq) {
      throw goalErrors["goals.event_acknowledgement.cursor_before_reference"]("Acknowledgement cursor precedes the referenced event", { key: "goals.error.event-acknowledgement.cursor-before-reference" });
    }
  }
}
