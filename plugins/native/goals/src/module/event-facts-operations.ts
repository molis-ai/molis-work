import { goalErrors } from "./errors.js";
import type { ConfigureGoalEventsInput, GoalAcceptanceReading, GoalEventTypeDefinition, GoalRecord, ReportGoalWorkEventInput, ConfigureGoalEventsResult, GoalEventConfigView, GoalIntentSourceKind, GoalEventHistoryPage, GoalEventHistoryQuery, GoalEventLatestReports, GoalEventLatestReportsQuery, GoalEventListPage, GoalEventListQuery, GoalEventTimelinePage, GoalWorkEventRecord, GoalReportWorkEventRecord, ReportGoalEventsInput, ReportGoalEventsRecordedResult } from "../contract/goals.js";
import { GoalsCommandContext, requestHash } from "./command-support.js";
import type { GoalEventFactsRepository } from "./event-facts-records.js";
import { configurationPayload, assertNextTypeVersion, normalizeBinding, normalizePayload, normalizeTypeDefinition, sameTypeShape, parseOptionalReportProgress } from "./event-facts-validation.js";
import { randomUUID } from "node:crypto";
import type { GoalEventState } from "./event-state.js";
import { eventActorKind } from "./event-state-authorization.js";
import { requireWritableGoal } from "./command-support.js";
import { mapReportEvent, mapStoredWorkEvent, mapTimelineItem } from "./event-facts-validation.js";
import type { StoredWorkEvent } from "./event-facts-records.js";

export function createGoalEventFactsConfig(context: GoalsCommandContext, records: GoalEventFactsRepository) {
  function requireTypeOnGoal(goal: GoalRecord, typeId: string, addedTypes: GoalEventTypeDefinition[]): void {
    if (addedTypes.some((type) => type.type_id === typeId)) return;
    if (records.config.typeExistsOnGoal(goal.goal_id, typeId)) return;
    throw goalErrors["goals.event_type.not_found"]("Record type not found on goal", { key: "goals.error.event-type.not-found" });
  }
  function requireRequirementOnGoal(goal: GoalRecord, requirementId: string, reading: GoalAcceptanceReading | undefined): void {
    if (reading?.requirements.some((requirement) => requirement.id === requirementId)) return;
    if (goal.acceptance_criteria.some((criterion) => criterion.criterion_id === requirementId)) return;
    const linked = records.requirements.linkedGoal(requirementId, goal.goal_id);
    if (linked === goal.goal_id) return;
    if (linked || context.repository.criterionGoalId(requirementId)) {
      throw goalErrors["goals.event_config.cross_goal_requirement"]("Requirement belongs to another goal", { key: "goals.error.event-config.cross-goal-requirement" });
    }
    throw goalErrors["goals.event_config.requirement_not_found"]("Requirement not found", { key: "goals.error.event-config.requirement-not-found" });
  }
  return {
    applyTypes(goal: GoalRecord, input: ConfigureGoalEventsInput, configVersion: number, at: string): GoalEventTypeDefinition[] {
    const added: GoalEventTypeDefinition[] = [];
    const seen = new Set<string>();
    for (const raw of input.types ?? []) {
      const type = normalizeTypeDefinition(raw, input.actor_id);
      if (seen.has(type.type_id)) {
        throw goalErrors["goals.event_config.duplicate_type_id"]("Duplicate record type in one configuration", { key: "goals.error.event-config.duplicate-type-id", args: { name: type.name } });
      }
      seen.add(type.type_id);
      const latest = records.config.latestType(goal.goal_id, type.type_id);
      if (!latest) {
        if (type.version !== 1) {
          throw goalErrors["goals.event_config.invalid_type_version"]("A new record type must start at version 1", { key: "goals.error.event-config.invalid-type-version", args: { name: type.name } });
        }
        records.config.insertType({ projectId: goal.project_id, goalId: goal.goal_id, type, createdAt: at, configVersion, actorId: input.actor_id });
        added.push(type);
        continue;
      }
      if (type.version < latest.version) {
        throw goalErrors["goals.event_config.cannot_rewrite_type"]("Cannot overwrite an earlier record type version", { key: "goals.error.event-config.cannot-rewrite-type", args: { name: type.name, version: type.version } });
      }
      if (type.version === latest.version) {
        if (!sameTypeShape(latest, type)) {
          throw goalErrors["goals.event_config.cannot_rewrite_type"]("Cannot change a stored record type version", { key: "goals.error.event-config.cannot-rewrite-type", args: { name: type.name, version: type.version } });
        }
        continue;
      }
      if (type.version !== latest.version + 1) {
        throw goalErrors["goals.event_config.type_version_gap"]("Record type version must increment by one", { key: "goals.error.event-config.type-version-gap", args: { name: type.name, version: latest.version + 1 } });
      }
      assertNextTypeVersion(latest, type);
      records.config.insertType({ projectId: goal.project_id, goalId: goal.goal_id, type, createdAt: at, configVersion, actorId: input.actor_id });
      added.push(type);
    }
    return added;
  },
    applyBindings(goal: GoalRecord, input: ConfigureGoalEventsInput, addedTypes: GoalEventTypeDefinition[], configVersion: number, at: string) {
    const added: Array<{ type_id: string; requirement_id: string }> = [];
    for (const raw of input.requirement_bindings ?? []) {
      const binding = normalizeBinding(raw);
      requireTypeOnGoal(goal, binding.type_id, addedTypes);
      requireRequirementOnGoal(goal, binding.requirement_id, input.acceptance);
      if (records.requirements.bindingExists(goal.goal_id, binding.type_id, binding.requirement_id)) continue;
      records.requirements.insertBinding({
        ...binding,
        project_id: goal.project_id,
        goal_id: goal.goal_id,
        created_in_config_version: configVersion,
        created_at: at,
      });
      added.push(binding);
    }
    return added;
  },
    prepareReport(goal: GoalRecord, input: ReportGoalWorkEventInput, index: number) {
    const typeId = input.type_id?.trim();
    if (!typeId) throw goalErrors["goals.event_report.type_required"]("Missing report type", { key: "goals.error.event-report.type-required", args: { number: index + 1 } });
    const type = records.config.getType(goal.goal_id, typeId, input.type_version);
    if (!type) {
      throw goalErrors["goals.event_type.version_not_found"]("Record type version not found on goal", { key: "goals.error.event-type.version-not-found", args: { number: index + 1 } });
    }
    const title = input.title?.trim();
    if (!title) throw goalErrors["goals.event_report.title_required"]("Missing report title", { key: "goals.error.event-report.title-required", args: { number: index + 1 } });
    const fields = normalizePayload(type.fields, input.fields);
    return { type, title, fields };
  },
  };
}
export type GoalEventFactsConfig = ReturnType<typeof createGoalEventFactsConfig>;



/** Registering a Goal's event types, requirement bindings, and reading the configuration back. */
export function createGoalEventConfiguration(context: GoalsCommandContext, records: GoalEventFactsRepository, configWrites: GoalEventFactsConfig, state: GoalEventState) {
  function configureInTransaction(input: ConfigureGoalEventsInput, hash: string): ConfigureGoalEventsResult {
      const replay = context.replay<Omit<ConfigureGoalEventsResult, "replayed">>(
        input.project_id, input.actor_id, "configure_goal_events", input.idempotency_key, hash,
      );
      if (replay) return { ...replay, replayed: true };

      const goal = requireWritableGoal(context, input.project_id, input.goal_id);
      const actorKind = eventActorKind(input.actor_kind);
      const nextVersion = (records.config.getConfig(goal.goal_id)?.current_version ?? 0) + 1;
      const at = context.now().toISOString();
      const addedTypes = configWrites.applyTypes(goal, input, nextVersion, at);
      const addedBindings = configWrites.applyBindings(goal, input, addedTypes, nextVersion, at);
      if (addedTypes.length === 0 && addedBindings.length === 0) {
        throw goalErrors["goals.event_config.no_changes"]("Configuration adds no types, versions or bindings", { key: "goals.error.event-config.no-changes" });
      }

      const eventId = `gevt-${randomUUID()}`;
      records.config.upsertConfig({
        project_id: goal.project_id,
        goal_id: goal.goal_id,
        current_version: nextVersion,
        updated_at: at,
        updated_by: input.actor_id,
      });
      records.config.insertConfigVersion({
        projectId: goal.project_id,
        goalId: goal.goal_id,
        version: nextVersion,
        actorId: input.actor_id,
        createdAt: at,
        configEventId: eventId,
      });
      const payload = {
        config_version: nextVersion,
        types: addedTypes,
        requirement_bindings: addedBindings,
      };
      const cursor = context.repository.appendEvent({
        eventId,
        projectId: goal.project_id,
        actorId: input.actor_id,
        type: "goal.event_config.updated",
        objectType: "goal_event_config",
        objectId: goal.goal_id,
        // A journal reason is someone's own words; Goals' own records leave it empty and are named by their type when read (plugins-10).
        reason: "",
        payload,
        at,
        goals: { changed: [goal.goal_id] },
      });
      records.workEvents.insertWorkEvent({
        event_id: eventId,
        project_id: goal.project_id,
        goal_id: goal.goal_id,
        kind: "configuration",
        type_id: null,
        type_version: null,
        // Named from what it registered when read, in the reader's language (`event-title.ts`, plugins-10).
        title: "",
        payload,
        actor_id: input.actor_id,
        actor_kind: actorKind,
        received_at: at,
        journal_seq: cursor,
        config_version: nextVersion,
      });
      state.adoptOwner({
        project_id: goal.project_id,
        goal_id: goal.goal_id,
        actor_id: input.actor_id,
        source: "configuration",
        outcome: goal.outcome,
      });
      const outcome = { config: configView(goal.project_id, goal.goal_id), event_id: eventId, observed_event_cursor: cursor };
      context.remember(goal.project_id, input.actor_id, "configure_goal_events", input.idempotency_key, hash, outcome, at);
      return { ...outcome, replayed: false };
  }
  function configView(projectId: string, goalId: string): GoalEventConfigView {
    const current = records.config.getConfig(goalId);
    return {
      project_id: projectId,
      goal_id: goalId,
      version: current?.current_version ?? 0,
      types: records.config.listLatestTypes(goalId),
      requirement_bindings: records.requirements.listBindings(goalId),
      updated_at: current?.updated_at ?? null,
      updated_by: current?.updated_by ?? null,
    };
  }
  return {
    configure(input: ConfigureGoalEventsInput): ConfigureGoalEventsResult {
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      types: input.types ?? [],
      requirement_bindings: input.requirement_bindings ?? [],
    });
    return context.repository.immediate(() => configureInTransaction(input, hash));
  },
    readConfig(projectId: string, goalId: string): GoalEventConfigView {
    context.requireGoal(projectId, goalId);
    return configView(projectId, goalId);
  },
  };
}
export type GoalEventConfiguration = ReturnType<typeof createGoalEventConfiguration>;

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const DEFAULT_LATEST_REPORTS = 5;
const MAX_LATEST_REPORTS = 20;

/** Paged reads of a Goal's work events, timeline and latest reports, and the channel its intent came in on. */
export function createGoalEventReads(context: GoalsCommandContext, records: GoalEventFactsRepository) {
  function latestWorkEventRows(projectId: string, goalId: string, query: GoalEventHistoryQuery) {
    context.requireGoal(projectId, goalId);
    const beforeCursor = query.before_cursor;
    if (beforeCursor != null && (!Number.isInteger(beforeCursor) || beforeCursor < 1)) {
      throw goalErrors["goals.event_list.invalid_cursor"]("Latest event cursor must be a positive integer", { key: "common.error.invalid" });
    }
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      throw goalErrors["goals.event_list.invalid_limit"]("Invalid event page size", { key: "goals.error.event-list.invalid-limit", args: { limit: MAX_PAGE_SIZE } });
    }
    return records.workEvents.listLatestWorkEvents(goalId, beforeCursor ?? null, limit);
  }
  return {
    listEvents(projectId: string, goalId: string, query: GoalEventListQuery = {}): GoalEventListPage {
    context.requireGoal(projectId, goalId);
    const afterCursor = query.after_cursor ?? 0;
    if (!Number.isInteger(afterCursor) || afterCursor < 0) {
      throw goalErrors["goals.event_list.invalid_cursor"]("Event cursor must be a nonnegative integer", { key: "common.error.invalid" });
    }
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      throw goalErrors["goals.event_list.invalid_limit"]("Invalid event page size", { key: "goals.error.event-list.invalid-limit", args: { limit: MAX_PAGE_SIZE } });
    }
    const rows = records.workEvents.listWorkEvents(goalId, afterCursor, limit);
    return {
      events: rows.map((row) => mapStoredWorkEvent(records, row)),
      next_cursor: rows.length === limit ? rows[rows.length - 1]!.journal_seq : null,
      observed_event_cursor: context.repository.eventCursor(projectId),
    };
  },
    listLatestEvents(projectId: string, goalId: string, query: GoalEventHistoryQuery = {}): GoalEventHistoryPage {
    const rows = latestWorkEventRows(projectId, goalId, query);
    return {
      events: rows.map((row) => mapStoredWorkEvent(records, row)),
      next_cursor: rows.length === (query.limit ?? DEFAULT_PAGE_SIZE) ? rows[rows.length - 1]!.journal_seq : null,
      observed_event_cursor: context.repository.eventCursor(projectId),
    };
  },
    listLatestTimeline(projectId: string, goalId: string, query: GoalEventHistoryQuery = {}): GoalEventTimelinePage {
    const rows = latestWorkEventRows(projectId, goalId, query);
    return {
      items: rows.map((row) => mapTimelineItem(records, row)),
      next_cursor: rows.length === (query.limit ?? DEFAULT_PAGE_SIZE) ? rows[rows.length - 1]!.journal_seq : null,
      observed_event_cursor: context.repository.eventCursor(projectId),
    };
  },
    listLatestReports(projectId: string, goalId: string, query: GoalEventLatestReportsQuery = {}): GoalEventLatestReports {
    context.requireGoal(projectId, goalId);
    const limit = query.limit ?? DEFAULT_LATEST_REPORTS;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LATEST_REPORTS) {
      throw goalErrors["goals.event_list.invalid_limit"]("Invalid latest report limit", { key: "goals.error.event-list.invalid-limit", args: { limit: MAX_LATEST_REPORTS } });
    }
    return {
      reports: records.workEvents.listLatestReportEvents(goalId, limit).map((row) => mapReportEvent(records, row)),
      observed_event_cursor: context.repository.eventCursor(projectId),
    };
  },
    readEvent(projectId: string, goalId: string, eventId: string): GoalWorkEventRecord {
    context.requireGoal(projectId, goalId);
    const row = records.workEvents.getWorkEvent(goalId, eventId);
    if (!row) throw goalErrors["goals.event.not_found"]("Goal event not found", { key: "goals.error.event.not-found" });
    return mapStoredWorkEvent(records, row);
  },
    readIntentSourceKind(projectId: string, goalId: string): GoalIntentSourceKind | null {
    context.requireGoal(projectId, goalId);
    const row = records.workEvents.getIntentCreatedEvent(goalId);
    const value = row?.payload.source_kind;
    if (value === "web" || value === "onboarding" || value === "runtime" || value === "tree") {
      return value;
    }
    return null;
  },
  };
}
export type GoalEventReads = ReturnType<typeof createGoalEventReads>;

/** The idempotency operation a report is recorded under. */
export const REPORT_GOAL_EVENTS_OPERATION = "report_goal_events";

/**
 * Recording the work events an agent reports on a Goal, with the progress summary that may ride along. What was checked against the
 * Goal's requirements is reported to the platform's acceptance by the executor itself (`acceptance.deliveries.record@1`,
 * `acceptance.reports.submit@1`, contract-design §10.3): a report here carries no judgment, and an earlier request that still
 * carries `judgments` is refused by the action's input shape.
 */
export function createGoalEventReporting(context: GoalsCommandContext, records: GoalEventFactsRepository, configWrites: GoalEventFactsConfig, state: GoalEventState) {
  return {
    report(input: ReportGoalEventsInput): ReportGoalEventsRecordedResult {
    const progress = parseOptionalReportProgress(input.progress);
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      events: input.events,
      progress,
    });
    return context.repository.immediate(() => {
      const replay = context.replay<Omit<ReportGoalEventsRecordedResult, "replayed">>(
        input.project_id, input.actor_id, REPORT_GOAL_EVENTS_OPERATION, input.idempotency_key, hash,
      );
      if (replay) return { ...replay, replayed: true };

      const goal = requireWritableGoal(context, input.project_id, input.goal_id);
      if (!state.isEventStateOwner(goal.goal_id)) {
        throw goalErrors["goals.event_state.not_owner"]("Goal has no event state owner", { key: "goals.error.event-state.not-owner" });
      }
      const prepared = input.events.map((item, index) => configWrites.prepareReport(goal, item, index));
      const at = context.now().toISOString();
      const actorKind = eventActorKind(input.actor_kind);
      const stored: GoalReportWorkEventRecord[] = [];
      for (const item of prepared) {
        const eventId = `gevt-${randomUUID()}`;
        const cursor = context.repository.appendEvent({
          eventId,
          projectId: goal.project_id,
          actorId: input.actor_id,
          type: "goal.work_event.recorded",
          objectType: "goal_work_event",
          objectId: eventId,
          reason: item.title,
          payload: {
            type_id: item.type.type_id,
            type_version: item.type.version,
            fields: item.fields,
          },
          at,
          goals: { changed: [goal.goal_id] },
        });
        const event: StoredWorkEvent = {
          event_id: eventId,
          project_id: goal.project_id,
          goal_id: goal.goal_id,
          kind: "report",
          type_id: item.type.type_id,
          type_version: item.type.version,
          title: item.title,
          payload: item.fields,
          actor_id: input.actor_id,
          actor_kind: actorKind,
          received_at: at,
          journal_seq: cursor,
          config_version: records.config.getConfig(goal.goal_id)?.current_version ?? null,
        };
        records.workEvents.insertWorkEvent(event);
        stored.push(mapReportEvent(records, event));
      }
      if (progress) {
        state.writeProgress(goal, input.actor_id, actorKind, {
          summary: progress.summary,
          based_on_cursor: records.workEvents.maxGoalCursor(goal.goal_id),
          next_step: progress.next_step,
          next_actor: progress.next_actor,
        });
      }
      const outcome = {
        events: stored,
        observed_event_cursor: context.repository.eventCursor(goal.project_id),
      };
      context.remember(goal.project_id, input.actor_id, REPORT_GOAL_EVENTS_OPERATION, input.idempotency_key, hash, outcome, at);
      return { ...outcome, replayed: false };
    });
  },
  };
}
export type GoalEventReporting = ReturnType<typeof createGoalEventReporting>;

export { configurationPayload };
