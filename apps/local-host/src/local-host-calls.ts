import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { type ActionService } from "@molis-ai/molis-work-kernel";
import { ActionError, actionErrorFromAvailability, requireSynchronous, type ActionCallContext, type ActionReference, type SyncActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostErrors } from "@molis-ai/molis-work-host-base";
import { snapshotHostUserAction } from "./installed-stage-identity.js";
import { normalizeReference, type LocalHostOptions, type ProjectLine, type RuntimeEntry } from "./local-host-project-line.js";
import { verifiedCaller } from "./plugin-callers.js";

const immutableRefLists = new WeakSet<readonly unknown[]>();

function snapshotRefs<T extends object>(items: readonly T[]): readonly T[] {
  if (immutableRefLists.has(items)) return items;
  const frozen = Object.freeze(items.map(item => Object.freeze({ ...item })));
  immutableRefLists.add(frozen);
  return frozen;
}

export function snapshotCaller(caller: ActionCallContext): ActionCallContext {
  return { ...caller, permissions: Object.isFrozen(caller.permissions) ? caller.permissions : Object.freeze([...caller.permissions]),
    ...(caller.user_action ? { user_action: snapshotHostUserAction(caller.user_action) } : {}),
    ...(caller.allowed_actions ? { allowed_actions: snapshotRefs(caller.allowed_actions) } : {}),
  };
}

/** Long calls outside the project queue are cancelled before close waits for their cleanup. */
export function callSignal(definition: { action?: { scheduling?: string } }, entry: () => Pick<RuntimeEntry<unknown>, "observing"> | undefined, signal: AbortSignal | undefined): { signal?: AbortSignal } {
  const closing = definition.action?.scheduling === "concurrent" ? entry()?.observing.signal : undefined;
  if (!closing) return signal ? { signal } : {};
  return { signal: signal ? AbortSignal.any([signal, closing]) : closing };
}

/** A call keeps the Host's real closing fence across its asynchronous owner checks. */
export function hostAuthorityContext(caller: ActionCallContext, current: () => boolean): ActionCallContext {
  const assertActive = () => {
    if (!current()) throw new ActionError("actions.host_closed", "Action host closed", { text_key: "common.error.unavailable" });
    caller.signal?.throwIfAborted();
  };
  return { ...caller, assert_authority_current: (reference, requiredPermissions) => {
    assertActive();
    requireSynchronous(caller.assert_authority_current?.(reference, requiredPermissions), "Final authority check must be synchronous");
    assertActive();
  } };
}

/** What a synchronous client asks of the Host that hands it out. */
export interface SyncClientHost<Runtime> {
  readonly actionService: ActionService;
  readonly line: ProjectLine<Runtime>;
  readonly options: Pick<LocalHostOptions<Runtime>, "actionAvailability">;
  assertRunning(): void;
}

/** What a synchronous call may reach (`ActionService` `admitSync`): an action only plugins call, ready now, with everything it requires ready too. */
export function admitSyncCall<Runtime>(host: SyncClientHost<Runtime>, caller: ActionCallContext, capability: ActionReference): void {
  const actions = host.actionService.discover(caller);
  const check = (reference: ActionReference, ancestors: ReadonlySet<string>): void => {
    const key = reference.capability_id, action = actions.find(item => item.capability_id === key);
    if (!action) throw new ActionError("actions.missing", "Action not registered or inaccessible", { text_key: "common.error.not-found" });
    if (action.action.audiences.length !== 1 || action.action.audiences[0] !== "plugin") {
      throw new ActionError("actions.async_required", "Public action requires async dispatch", { text_key: "common.error.internal" });
    }
    if (reference.provider_id && reference.provider_id !== action.provider.provider_id) throw new ActionError("actions.provider_changed", "Action provider changed", { text_key: "workbench.local.error.provider-changed" });
    if (!action.availability.available) throw actionErrorFromAvailability(action.availability);
    if (ancestors.has(key)) throw new ActionError("actions.dependency_cycle", "Cyclic action dependency", { text_key: "workbench.local.error.dependency-cycle" });
    const state = requireSynchronous(host.options.actionAvailability?.(caller, action), "Host availability requires async dispatch");
    if (state && !state.available) throw actionErrorFromAvailability(state);
    for (const dependency of action.action.required_actions ?? []) check(dependency, new Set(ancestors).add(key));
  };
  check(capability, new Set());
}

/** Transaction-bound Plugin SDK calls only; public actions retain queued asynchronous dispatch. */
export function createSyncActionClient<Runtime>(host: SyncClientHost<Runtime>, reference: LocalHostProjectReference): SyncActionClient {
  const project = normalizeReference(reference), entry = host.line.ensureEntry(project);
  return { invokeSync: (caller, capability, input) => {
    host.assertRunning();
    if (!host.line.isReady(entry)) {
      throw hostErrors.project_closing("Synchronous action requires an open project", { key: "workbench.local.error.project-closed" });
    }
    if (caller.project_id !== project.project_id) throw new ActionError("actions.scope_mismatch", "Caller project mismatch", { text_key: "common.error.forbidden" });
    if (caller.audience !== "plugin") throw new ActionError("actions.forbidden", "Sync entry requires a trusted SDK caller", { text_key: "common.error.forbidden" });
    return host.actionService.invokeSync(verifiedCaller(snapshotCaller(caller)), capability, input);
  } };
}
