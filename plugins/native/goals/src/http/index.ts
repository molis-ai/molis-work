import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { goalsFailure, goalsRoute } from "./events.js";
import { randomUUID } from "node:crypto";
import type { GoalsRoutePorts, GoalsRouteContext } from "./events.js";
import { goalsActions } from "../actions.js";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { goalRelationTypes, type GoalRelationType } from "../contract/goals.js";
import { goalEventRoutes } from "./events.js";

/** `goals.create`: a new Goal from the page's form, answered with its address. */
export function goalCreateRoutes(ports: GoalsRoutePorts): PluginRouteBinding[] {
  return [goalsRoute("goals.create", ports, async (context) => {
    const body = context.body;
    const requiredText = (name: string): string => {
      const result = typeof body[name] === "string" ? body[name].trim() : "";
      if (!result) throw new ActionError("actions.input_invalid", `Missing required goal field ${name}`, { text_key: "goals.error.goal.title-required" });
      return result;
    };
    const optionalText = (name: string): string | undefined => {
      const result = typeof body[name] === "string" ? body[name].trim() : "";
      return result || undefined;
    };
    const draftText = (name: string): string => typeof body[name] === "string" ? body[name].trim() : "";
    const priority = body.priority == null ? undefined : Number(body.priority);
    if (priority != null && (!Number.isFinite(priority) || priority < 0 || priority > 100)) {
      return goalsFailure(new ActionError("actions.input_invalid", "Goal priority must be a number from 0 to 100", { text_key: "goals.error.priority-invalid" }));
    }
    const acceptanceStatements = [
      ...new Set(
        (Array.isArray(body.acceptance_criteria) ? body.acceptance_criteria : [])
          .filter((value): value is string => typeof value === "string")
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    ];
    const goalId = optionalText("goal_id"), parentGoalId = optionalText("parent_goal_id");
    const created = await context.actions.invoke(goalsActions.create, {
      ...(goalId ? { goal_id: goalId } : {}),
      title: requiredText("title"),
      outcome: draftText("outcome"),
      why: draftText("why"),
      business_logic: draftText("business_logic"),
      ...(priority !== undefined ? { priority } : {}),
      ...(parentGoalId ? { parent_goal_id: parentGoalId } : {}),
      dependency_goal_ids: [
        ...new Set(
          (Array.isArray(body.dependency_goal_ids) ? body.dependency_goal_ids : [])
            .filter((value): value is string => typeof value === "string")
            .map((value) => value.trim())
            .filter(Boolean),
        ),
      ],
      requirements: acceptanceStatements.map((statement) => ({ statement })),
      idempotency_key: String(body.idempotency_key ?? `web-goal-${randomUUID()}`),
      source_kind: "web",
    });
    return { status: 201, body: {
      goal: created.goal,
      goal_path: `/goals/${encodeURIComponent(created.goal.goal_id)}`,
      observed_event_cursor: created.observed_event_cursor,
      replayed: created.replayed,
    } };
  })];
}

const pageRequest = ({ query }: GoalsRouteContext): PageRequest => ({
  cursor: query.cursor ?? null, ...(query.page_size === undefined ? {} : { page_size: Number(query.page_size) }),
});

/** A Goal's deliverables (specs/artifact-positioning A5): read them and what can be pinned on the spot; record, pin or remove one. */
export function goalDeliverableRoutes(ports: GoalsRoutePorts): PluginRouteBinding[] {
  return [
    ...goalArtifactInputRoutes(ports),
    goalsRoute("goals.deliverables-read", ports, async (context) => {
      const request = { goal_id: context.params.goalId!, ...pageRequest(context) };
      const body = context.query.kind === "candidates"
        ? await context.actions.invoke(goalsActions.deliverablesCandidates, request)
        : await context.actions.invoke(goalsActions.deliverablesList, request);
      return { status: 200, body };
    }),
    goalsRoute("goals.deliverables-write", ports, async (context) => {
      const goalId = context.params.goalId!;
      const body = context.body;
      if (typeof body.delivered !== "boolean") return goalsFailure(new ActionError("actions.input_invalid", "delivered must be a boolean", { text_key: "common.error.invalid" }));
      // A work object is pinned on the spot and its new version handed in; a version already in the 成果库 is recorded as is.
      const subject = body.subject as { kind?: unknown; id?: unknown } | undefined;
      const value = body.reference as { version_uuid?: unknown } | undefined;
      const reference = { version_uuid: typeof value?.version_uuid === "string" ? value.version_uuid : "" };
      const result = subject && body.delivered
        ? await context.actions.invoke(goalsActions.deliverablesPin, { goal_id: goalId, subject: { kind: String(subject.kind ?? ""), id: String(subject.id ?? "") } })
        : body.delivered
          ? await context.actions.invoke(goalsActions.deliverablesAdd, { goal_id: goalId, reference })
          : await context.actions.invoke(goalsActions.deliverablesRemove, { goal_id: goalId, reference });
      return { status: 200, body: result };
    }),
  ];
}

/**
 * 「作为 Goal 的输入」 (A4b): the Goals to choose from, and recording or removing one version from the 成果库 as a Goal's input.
 */
function goalArtifactInputRoutes(ports: GoalsRoutePorts): PluginRouteBinding[] {
  return [
    goalsRoute("goals.directory", ports, async (context) => {
      const goals: { goal_id: string; title: string }[] = [];
      let after: string | undefined;
      do {
        const page = await context.actions.invoke(goalsActions.list, { limit: 100, after_cursor: after });
        for (const { goal_id, title } of page.goals) goals.push({ goal_id, title });
        after = page.next_cursor ?? undefined;
      } while (after);
      return { status: 200, body: { goals } };
    }),
    goalsRoute("goals.artifact-inputs-read", ports, async (context) =>
      ({ status: 200, body: await context.actions.invoke(goalsActions.artifactInputsList, { goal_id: context.params.goalId!, ...pageRequest(context) }) })),
    goalsRoute("goals.artifact-inputs-write", ports, async (context) => {
      const goalId = context.params.goalId!;
      const body = context.body;
      if (typeof body.used !== "boolean") return goalsFailure(new ActionError("actions.input_invalid", "used must be a boolean", { text_key: "common.error.invalid" }));
      const value = body.reference as { version_uuid?: unknown } | undefined;
      const reference = { version_uuid: typeof value?.version_uuid === "string" ? value.version_uuid : "" };
      // A work object (not yet a version) taken as 「固定这一版」 is pinned through its owner first.
      const subject = body.subject as { kind?: unknown; id?: unknown } | undefined;
      const result = subject && body.used
        ? await context.actions.invoke(goalsActions.artifactInputsPin, { goal_id: goalId, subject: { kind: String(subject.kind ?? ""), id: String(subject.id ?? "") } })
        : body.used ? await context.actions.invoke(goalsActions.artifactInputsAdd, { goal_id: goalId, reference })
          : await context.actions.invoke(goalsActions.artifactInputsRemove, { goal_id: goalId, reference });
      return { status: 200, body: result };
    }),
  ];
}

/**
 * A Goal's input the person has yet to decide (an assistant, an Agent, a workflow or an MCP client only proposed it): accept it, or take it off;
 * and a version of a project-folder file the person fixed, bound by its exact reference. The page asks for one of these; Goals' own actions do it (`goals.inputs.accept` is the person's alone, `goals.inputs.release` is the removal).
 */
export function goalInputRoutes(ports: GoalsRoutePorts): PluginRouteBinding[] {
  return [goalsRoute("goals.inputs", ports, async (context) => {
    const goalId = context.params.goalId!;
    const body = context.body;
    // A version the platform's materials service fixed for the person (「加输入」 → 固定一版): bound by its exact reference, checked by Goals.
    if (body.action === "bind") {
      const title = typeof body.title === "string" && body.title ? { title: body.title } : {};
      return { status: 200, body: await context.actions.invoke(goalsActions.inputsBind, { goal_id: goalId, ref: body.ref as MaterialRef, ...title }) };
    }
    if (typeof body.binding_id !== "string" || !body.binding_id || (body.action !== "accept" && body.action !== "remove")) {
      return goalsFailure(new ActionError("actions.input_invalid", "Input binding or accept/remove action is invalid", { text_key: "common.error.invalid" }));
    }
    const result = body.action === "accept"
      ? await context.actions.invoke(goalsActions.inputsAccept, { goal_id: goalId, binding_id: body.binding_id })
      : await context.actions.invoke(goalsActions.inputsRelease, { goal_id: goalId, binding_id: body.binding_id });
    return { status: 200, body: result };
  })];
}

/** Making a Goal the current one (`goals.active`), archiving or restoring it (`goals.archive`), and moving it to or out of the trash (`goals.trash`). */
export function goalLifecycleRoutes(ports: GoalsRoutePorts): PluginRouteBinding[] {
  return [
    goalsRoute("goals.active", ports, async (context) => {
      const body = context.body;
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      const result = await context.actions.invoke(goalsActions.active, { goal_id: context.params.goalId!, ...(reason ? { reason } : {}),
        idempotency_key: String(body.idempotency_key ?? `web-active-goal-${randomUUID()}`) });
      return { status: 200, body: result };
    }),
    goalsRoute("goals.archive", ports, async (context) => {
      const body = context.body;
      if (typeof body.archived !== "boolean") return goalsFailure(new ActionError("actions.input_invalid", "archived must be a boolean", { text_key: "common.error.invalid" }));
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      const result = await context.actions.invoke(goalsActions.archive, {
        goal_id: context.params.goalId!,
        archived: body.archived,
        ...(reason ? { reason } : {}),
        idempotency_key: String(body.idempotency_key ?? `web-archive-${randomUUID()}`),
      });
      return { status: 200, body: result };
    }),
    goalsRoute("goals.trash", ports, async (context) => {
      const body = context.body;
      if (typeof body.trashed !== "boolean") return goalsFailure(new ActionError("actions.input_invalid", "trashed must be a boolean", { text_key: "common.error.invalid" }));
      const result = await context.actions.invoke(goalsActions.trash, {
        goal_id: context.params.goalId!,
        trashed: body.trashed,
        reason: String(body.reason ?? "").trim(),
        idempotency_key: String(body.idempotency_key ?? `web-trash-${randomUUID()}`),
      });
      return { status: 200, body: result };
    }),
  ];
}

/** A relation the person draws from one Goal to another (`goals.relation-add`), or stops (`goals.relation-deactivate`); a reason is optional. */
export function goalRelationRoutes(ports: GoalsRoutePorts): PluginRouteBinding[] {
  return [
    goalsRoute("goals.relation-add", ports, async (context) => {
      const { body, write } = relationWrite(context);
      if (body.direction !== "outgoing" && body.direction !== "incoming") throw new ActionError("actions.input_invalid", "Invalid relation direction", { text_key: "goals.relation-ui.choose-direction" });
      if (typeof body.type !== "string" || !goalRelationTypes.includes(body.type as GoalRelationType)) throw new ActionError("actions.input_invalid", "Invalid relation type", { text_key: "goals.relation-ui.choose-relationship-type" });
      const goalId = context.params.goalId!;
      const target = typeof body.target_goal_id === "string" ? body.target_goal_id.trim() : "";
      if (!target) throw new ActionError("actions.input_invalid", "Related goal is missing", { text_key: "goals.error.choose-other-goal" });
      const result = await context.actions.invoke(goalsActions.relationAdd, { ...write,
        from_goal_id: body.direction === "outgoing" ? goalId : target,
        to_goal_id: body.direction === "outgoing" ? target : goalId,
        type: body.type as GoalRelationType,
      });
      return { status: 200, body: result };
    }),
    goalsRoute("goals.relation-deactivate", ports, async (context) => {
      const { write } = relationWrite(context);
      const result = await context.actions.invoke(goalsActions.relationDeactivate, { ...write, relation_id: context.params.relationId! });
      return { status: 200, body: result };
    }),
  ];
}

/** Both relation writes take an optional reason; the key the caller sent outside the body comes before one inside it. */
function relationWrite(context: GoalsRouteContext) {
  const body = context.body;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  return { body, write: { idempotency_key: String(body.idempotency_key || randomUUID()), reason } };
}

/** Every route `goalsManifest.routes` declares, one handler each (PG094-09); whoever mounts them supplies the ports. */
export function goalsRoutes(ports: GoalsRoutePorts): PluginRouteBinding[] {
  return [
    ...goalCreateRoutes(ports),
    ...goalRelationRoutes(ports),
    ...goalLifecycleRoutes(ports),
    ...goalEventRoutes(ports),
    ...goalDeliverableRoutes(ports),
    ...goalInputRoutes(ports),
  ];
}
