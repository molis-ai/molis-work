import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { goalsFailure, goalsRoute } from "./failure.js";
import { randomUUID } from "node:crypto";
import type { GoalsRoutePorts } from "./types.js";
import { goalsActions } from "../actions.js";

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
