import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { ImError } from "../errors.js";
import type { ActionFactory, BoundActions } from "./types.js";

/** Platform actions Continuity uses directly (independent of any project plugin). */
export const CONTINUITY_BASE_ACTIONS = [
  { capability_id: "artifacts.read", provider_id: "system.artifacts" },
] as const satisfies readonly ActionReference[];

export type ContinuityRole = "artifacts.read";

export interface ResolvedContinuityAction {
  readonly reference: ActionReference;
  readonly plugin_id: string;
}

export interface ResolvedContinuityActions {
  readonly bound: BoundActions;
  readonly roles: Partial<Record<ContinuityRole, ResolvedContinuityAction>>;
}

export class ContinuityActions {
  constructor(readonly factory: ActionFactory) {}
  async connect(input: Parameters<ActionFactory>[0]): Promise<ResolvedContinuityActions> {
    input.validate();
    const bound = this.factory(input);
    await bound.client.discover(bound.caller);
    input.validate();
    const roles: Partial<Record<ContinuityRole, ResolvedContinuityAction>> = {
      "artifacts.read": { reference: CONTINUITY_BASE_ACTIONS[0], plugin_id: CONTINUITY_BASE_ACTIONS[0].provider_id },
    };
    return { bound, roles };
  }
  async invoke<T>(resolved: ResolvedContinuityActions, role: ContinuityRole, input: unknown): Promise<T> {
    const entry = resolved.roles[role];
    if (!entry) throw new ImError("im.continuity.progress_unavailable", "No progress provider enabled for this project", 503, { text_key: "workbench.local-collab.error.progress-unavailable" });
    const { bound } = resolved;
    const { reference } = entry;
    await bound.caller.validate_authority?.(reference);
    bound.caller.signal?.throwIfAborted();
    const result = await bound.client.invoke(bound.caller, reference, input);
    await bound.caller.validate_authority?.(reference);
    return result as T;
  }
}
