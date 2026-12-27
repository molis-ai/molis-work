import { type BoundActionClient, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteRequest, PluginRouteBinding, PluginRouteResponse } from "@molis-ai/molis-work-contracts/platform/plugin";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import type { EventWriteCommon, GoalDocumentHistoryQuery } from "../action-schema.js";
import { goalEventClosureKinds } from "../contract/goals.js";
import { goalsActions } from "../actions.js";
import { eventDecisionVersion } from "../decision-offers.js";
import { goalErrors } from "../module/errors.js";

/**
 * What a Goals route needs from whoever mounts it: the actions this request may call, as the person who made it. The route's address
 * is the plugin prefix the page calls (BL-386), so no prefix port is needed; a write's retry key travels in its body, and the page
 * reads the project's view on its own next request, so no cache port is needed either.
 */
export interface GoalsRoutePorts {
  actions(request: PluginRouteRequest): BoundActionClient;
}

/** One request a Goals route serves: the Manifest's path parameters, the query and body, and the actions bound to it. */
export interface GoalsRouteContext {
  params: Readonly<Record<string, string>>;
  query: Readonly<Record<string, string>>;
  body: Record<string, unknown>;
  actions: BoundActionClient;
}

/** Owners classify their failures; the Goals transport shares the SDK's status and response body. */
export function goalsFailure(error: unknown): PluginRouteResponse {
  const { status, body } = actionErrorResponse(error);
  return { status, body };
}

/** One declared Goals route: its handler sees the request through the ports, and any failure answers as the SDK says. */
export function goalsRoute(
  route_id: string, ports: GoalsRoutePorts, handle: (context: GoalsRouteContext) => Promise<PluginRouteResponse>,
): PluginRouteBinding {
  return { route_id, handle: async (request: PluginRouteRequest) => {
    try {
      const body = request.method === "GET" ? {} : request.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw invalidField("Expected a JSON object");
      return await handle({
        params: request.params, query: request.query,
        body: body as Record<string, unknown>,
        actions: ports.actions(request),
      });
    } catch (error) { return goalsFailure(error); }
  } };
}

/** A Goal's event document: read its state, timeline, one event or one history item (GET), and write to it (`goals.event-*`, POST). */
export function goalEventRoutes(ports: GoalsRoutePorts): PluginRouteBinding[] {
  return [
    goalsRoute("goals.history-read", ports, async (context) => {
      const result = await context.actions.invoke(goalsActions.historyItem, { goal_id: context.params.goalId!, item_id: context.params.itemId! });
      if (!result) return goalsFailure(new ActionError("goals.event.not_found", "Goal history record not found", { kind: "not_found", text_key: "goals.error.event.not-found" }));
      return { status: 200, body: result };
    }),
    goalsRoute("goals.event-read", ports, async (context) =>
      ({ status: 200, body: await context.actions.invoke(goalsActions.event, { goal_id: context.params.goalId!, event_id: context.params.eventId! }) })),
    goalsRoute("goals.event-state", ports, async (context) => {
      const state = await context.actions.invoke(goalsActions.state, { goal_id: context.params.goalId! });
      return { status: 200, body: { ...state, review_version: eventDecisionVersion(state) } };
    }),
    goalsRoute("goals.event-timeline", ports, async (context) =>
      ({ status: 200, body: await context.actions.invoke(goalsActions.history, { goal_id: context.params.goalId!, ...readTimelineQuery(context) }) })),
    ...EVENT_WRITE_ACTIONS.map((action) => goalsRoute(`goals.${action}`, ports, (context) => writeEvent(action, context))),
  ];
}

type EventWriter = (actions: BoundActionClient, common: EventWriteCommon, body: Record<string, unknown>) => Promise<unknown>;

async function writeEvent(action: EventWriteAction, context: GoalsRouteContext): Promise<PluginRouteResponse> {
  const body = context.body;
  const idempotencyKey = goalRetryKey(body, action);
  const result = await EVENT_WRITERS[action](context.actions, { goal_id: context.params.goalId!, idempotency_key: idempotencyKey }, body);
  return { status: 200, body: result };
}

/** Each write to the event document, its own fields read from the page's form. */
const EVENT_WRITERS = {
  "event-configure": (actions, common, body) => actions.invoke(goalsActions.configure, {
    ...common,
    types: Array.isArray(body.types) ? body.types as never : undefined,
    requirement_bindings: Array.isArray(body.requirement_bindings) ? body.requirement_bindings as never : undefined,
  }),
  "event-report": (actions, common, body) => actions.invoke(goalsActions.report, {
    ...common,
    events: Array.isArray(body.events) ? body.events as never : [],
    ...(Object.hasOwn(body, "progress") ? { progress: body.progress as never } : {}),
  }),
  "event-progress": (actions, common, body) => actions.invoke(goalsActions.progress, {
    ...common,
    based_on_cursor: requiredInt(body.based_on_cursor, "based_on_cursor"),
    summary: optionalText(body.summary) ?? "",
    next_step: optionalText(body.next_step),
    next_actor: optionalText(body.next_actor),
  }),
  "event-concern": (actions, common, body) => actions.invoke(goalsActions.concern, {
    ...common,
    action: body.action as never,
    concern_id: optionalText(body.concern_id),
    title: optionalText(body.title),
    statement: optionalText(body.statement),
    scope: body.scope && typeof body.scope === "object" ? body.scope as never : undefined,
    blocks_closure: body.blocks_closure === true ? true : body.blocks_closure === false ? false : undefined,
    reason: optionalText(body.reason),
    supporting_event_ids: textArray(body.supporting_event_ids),
    cited_decision_id: optionalText(body.cited_decision_id),
    cited_subjects: Array.isArray(body.cited_subjects) ? body.cited_subjects as never : undefined,
  }),
  "event-decision-request": (actions, common, body) => actions.invoke(goalsActions.requestDecision, {
    ...common,
    question: optionalText(body.question) ?? "",
    options: Array.isArray(body.options) ? body.options as never : [],
    purpose: body.purpose as never,
    proposed_change: body.proposed_change && typeof body.proposed_change === "object" ? body.proposed_change as never : undefined,
    scope: body.scope && typeof body.scope === "object" ? body.scope as never : undefined,
  }),
  "event-agree": (actions, common, body) => actions.invoke(goalsActions.agree, {
    ...common,
    expected_agreement_version: optionalInt(body.expected_agreement_version, "expected_agreement_version"),
    expected_config_version: optionalInt(body.expected_config_version, "expected_config_version"),
    outcome: optionalText(body.outcome),
  }),
  "event-close": (actions, common, body) => {
    const kind = goalEventClosureKinds.find(value => value === body.kind);
    if (!kind) throw goalErrors["goals.event_closure.invalid_kind"]("Closure kind must be complete or cancel", { key: "goals.error.event-closure.invalid-kind" });
    return actions.invoke(goalsActions.close, {
      ...common,
      kind,
      result: optionalText(body.result),
      reason: optionalText(body.reason),
      expected_config_version: optionalInt(body.expected_config_version, "expected_config_version"),
      expected_agreement_version: optionalInt(body.expected_agreement_version, "expected_agreement_version"),
    });
  },
  "event-resume": (actions, common, body) => actions.invoke(goalsActions.resume, {
    ...common,
    reason: optionalText(body.reason),
  }),
  "event-note": (actions, common, body) => actions.invoke(goalsActions.note, {
    ...common,
    body: optionalText(body.body ?? body.note) ?? "",
  }),
} satisfies Record<string, EventWriter>;
type EventWriteAction = keyof typeof EVENT_WRITERS;
const EVENT_WRITE_ACTIONS = Object.keys(EVENT_WRITERS) as EventWriteAction[];

function readTimelineQuery(context: GoalsRouteContext): GoalDocumentHistoryQuery {
  const before = context.query.before_cursor;
  const limit = Number(context.query.limit);
  return {
    ...(before ? { before_cursor: before } : {}),
    ...(Number.isInteger(limit) && limit > 0 ? { limit: Math.min(limit, 100) } : {}),
  };
}

function invalidField(message: string) {
  return new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
}

export function goalRetryKey(body: Record<string, unknown>, prefix: string): string {
  const key = body.idempotency_key;
  if (key == null) return `${prefix}-${randomUUID()}`;
  if (typeof key !== "string" || !key.trim()) throw invalidField("Expected a nonempty idempotency_key");
  return key;
}

export function textArray(value: unknown): string[] | undefined {
  if (value == null) return undefined;
  if (!Array.isArray(value) || value.some(item => typeof item !== "string")) throw invalidField("Expected a list of strings");
  return value;
}

export function optionalText(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== "string") throw invalidField("Expected text");
  const text = value.trim();
  return text || undefined;
}

function optionalInt(value: unknown, name: string): number | undefined {
  return value == null || value === "" ? undefined : requiredInt(value, name);
}

function requiredInt(value: unknown, name: string): number {
  const number = typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number)) throw new ActionError("goals.event_http.invalid_version", `${name} must be an integer`, { text_key: "common.error.invalid" });
  return number;
}
