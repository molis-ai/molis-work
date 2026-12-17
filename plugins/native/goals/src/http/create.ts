import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { goalsFailure, goalsRoute } from "./failure.js";
import { randomUUID } from "node:crypto";
import type { GoalsRoutePorts } from "./types.js";
import { goalsActions } from "../actions.js";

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
