import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { GoalsRouteContext } from "./types.js";
import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { goalsFailure, goalsRoute } from "./failure.js";
import type { GoalsRoutePorts } from "./types.js";
import { goalsActions } from "../actions.js";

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
