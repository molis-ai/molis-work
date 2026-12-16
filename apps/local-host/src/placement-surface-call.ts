import { AsyncLocalStorage } from "node:async_hooks";
import { ActionError, READ_ONLY_EFFECTS, WORKFLOW_CONTENT_SCHEMAS, actionViewFor, narrowAllowedEffects, type ActionClient, type ActionExecutionContext, type ActionSubjectContext, type ActionView, type WorkflowItemRef } from "@molis-ai/molis-work-contracts/platform/actions";
import { placementActions, PLACEMENT_PROVIDER_ID, type PlacedObject } from "@molis-ai/molis-work-contracts/services/placement";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { PlacementPorts } from "@molis-ai/molis-work-service-placement";
import { sameReference } from "./contextual/contextual-service.js";
import { placementCallPorts } from "./placement-call.js";
import { observeSurfaceCommand } from "./surface-command-delivery.js";
import { homeChanged, homeReference as ref, type SurfaceReceiver } from "./surface-home-display.js";

type Effect = "describe" | "link" | "convert";
export type SurfacePlacementCall = {
  effect: Effect; source: PlacedObject; reader: ActionView; receiver?: SurfaceReceiver;
  client: ActionClient; actor: string; project: string; revision?: string;
  beforeWrite?(): void;
  checkedRevision?: string; committed?: true; consumed?: true;
};

const selection = new AsyncLocalStorage<SurfacePlacementCall>();
const sameItem = (a: { kind: string; id: string }, b: { kind: string; id: string }) => a.kind === b.kind && a.id === b.id;
const receiverResult = compileActionSchema(WORKFLOW_CONTENT_SCHEMAS.receive.output);

export async function withSurfacePlacementCall<Result>(bound: SurfacePlacementCall, run: () => Promise<Result>): Promise<Result> {
  try {
    const result = await selection.run(bound, run);
    if (!bound.consumed) throw homeChanged();
    return result;
  } catch (cause) {
    if (!bound.committed || cause instanceof ActionError && cause.code === "actions.outcome_unknown") throw cause;
    throw new ActionError("actions.outcome_unknown", "Placement accepted without a verifiable result", { cause, text_key: "common.error.outcome-unknown" });
  }
}

/** Called by the existing placement handler. This projection can enter once and only for the original action and caller. */
export function surfacePlacementCallPorts(ports: PlacementPorts, origin: ActionExecutionContext, alive: () => boolean): PlacementPorts {
  const bound = selection.getStore();
  if (!bound || bound.consumed || origin.actor_id !== bound.actor || origin.project_id !== bound.project || origin.audience !== "user"
    || !origin.current_action || !sameReference(origin.current_action, { ...placementActions[bound.effect], provider_id: PLACEMENT_PROVIDER_ID }))
    return placementCallPorts(ports, origin, alive);
  bound.consumed = true;
  const { source, reader, receiver, client } = bound;
  let created: PlacedObject | undefined;
  const sourceRead = async (caller: ActionExecutionContext) => {
    const read = await client.invoke({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }, ref(reader), { subject_id: source.id }) as ActionSubjectContext;
    if (!sameItem(read.subject, source) || bound.revision !== undefined && read.revision !== bound.revision) throw homeChanged();
    bound.checkedRevision = read.revision;
    return read;
  };
  const safe = placementCallPorts({ ...ports, surfaceSource: source, async scope(project) {
    const forSource = project === source.project_id, forReceiver = receiver && project === bound.project;
    if (!forSource && !forReceiver) throw homeChanged();
    const views = () => [...new Set([...(forSource ? [reader] : []), ...(forReceiver ? [receiver.action, receiver.reader] : [])])];
    return { caller: origin, client: {
      discover: views,
      discoverOne: (_caller, reference) => actionViewFor(views(), reference),
      async invoke(caller, reference, input) {
        if (forSource && sameReference(reference, ref(reader)) && isRecord(input) && input.subject_id === source.id)
          return sourceRead({ ...origin, ...caller });
        if (forReceiver && sameReference(reference, ref(receiver.action))) {
          const target = ref(receiver.action);
          const observed = observeSurfaceCommand({ ...caller, async validate_authority(target) {
            await caller.validate_authority?.(target);
            await sourceRead(origin);
            bound.beforeWrite?.();
          }, assert_authority_current(target, permissions) {
            caller.assert_authority_current?.(target, permissions);
            if (!bound.committed) bound.beforeWrite?.();
          } }, target);
          let result: unknown;
          try { result = await client.invoke(observed.caller, target, input); }
          catch (error) { if (observed.mayHaveWritten(error)) bound.committed = true; throw error; }
          bound.committed = true;
          const subject = isRecord(result) && isRecord(result.subject) ? result.subject : undefined;
          if (receiverResult(result) !== true || !subject || subject.kind !== receiver.kind
            || typeof subject.id !== "string" || !subject.id.trim()) throw homeChanged();
          const item: WorkflowItemRef = { subject: { kind: receiver.kind, id: subject.id }, title: String((result as { title: unknown }).title) };
          created = { kind: receiver.kind, id: item.subject.id, project_id: bound.project };
          return item;
        }
        if (forReceiver && created && sameReference(reference, ref(receiver.reader)) && isRecord(input) && input.subject_id === created.id) {
          const result = await client.invoke({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }, ref(receiver.reader), input) as ActionSubjectContext;
          if (!sameItem(result.subject, created)) throw homeChanged();
          return result;
        }
        throw homeChanged();
      },
    } };
  } }, origin, alive);
  return { ...safe, async beforeEffect() {
    await safe.beforeEffect?.();
    if (bound.effect === "link") { await sourceRead(origin); bound.beforeWrite?.(); }
  } };
}
