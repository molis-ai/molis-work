import { ActionError, actionErrorFromAvailability, bindActionHandler, requireSynchronous, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteBinding, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { actionErrorResponse, isCodedFailure } from "./errors.js";

// The two binders a plugin uses to put its actions behind an HTTP route or behind its owner (W3-02-C; they lived in the contracts, with
// a status table of their own). A route answers a failed action the way every other exit does: the status of the failure's kind and the one body.

/** The route's own request mapper rejecting the request is the caller's mistake, unless it already raised an error of ours. */
function routeInput<Input>(map: (request: PluginRouteRequest) => Input, request: PluginRouteRequest): Input {
  try { return map(request); }
  catch (error) {
    if (isCodedFailure(error)) throw error;
    throw new ActionError("actions.input_invalid", "Route input mapping failed", { text_key: "common.error.invalid" });
  }
}

/**
 * Check caller-supplied project fields against the bound project and pass only business fields to the action. The body is an object of
 * fields or nothing; a list is not fields (spread, it would become `{ "0": … }`), so it is the caller's mistake.
 */
export function projectRouteFields(request: PluginRouteRequest, projectId: PluginStartContext["project_id"]): Record<string, unknown> {
  if (Array.isArray(request.body)) throw new ActionError("actions.input_invalid", "Route body is a list, not an object of fields", { text_key: "common.error.invalid" });
  const fields = request.body && typeof request.body === "object" ? { ...request.body as Record<string, unknown> } : {};
  for (const requested of [request.query.project_id, fields.project_id]) {
    if (requested !== undefined && requested !== projectId) {
      throw new ActionError("actions.scope_mismatch", "Route request names another project", { text_key: "common.error.project-mismatch" });
    }
  }
  delete fields.project_id;
  return fields;
}

/** A plugin HTTP route only adapts transport to an action; execution always goes through the Host. */
export function bindPluginActionRoute<Input, Output>(
  context: PluginStartContext,
  definition: ActionDefinition<Input, Output>,
  input: (request: PluginRouteRequest) => Input,
  route_id = definition.capability_id,
): PluginRouteBinding {
  return { route_id, async handle(request) {
    try {
      if (!context.actor_id || request.actor_id !== context.actor_id) throw new ActionError("actions.forbidden", "Route actor does not match the plugin owner", { text_key: "common.error.forbidden" });
      if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Host action service is unavailable", { text_key: "common.error.unavailable" });
      const emit = request.emit;
      return { status: 200, body: await context.services.actions.invoke(definition, routeInput(input, request), request.execution, emit ? { on_progress: event => emit(event) } : undefined) };
    } catch (error) {
      return actionErrorResponse(error);
    }
  } };
}

/** An action over the local owner's personal state and 成果: it runs only for that owner and never impersonates the startup owner. */
export function bindOwnerPluginAction<Input, Output>(
  context: PluginStartContext,
  definition: ActionDefinition<Input, Output>,
  /** `caller` says which project the call is for, for a Home instance whose actions serve the caller's project. */
  handle: (input: Input, beforeWrite: () => Promise<void>, caller: ActionExecutionContext) => Output | Promise<Output>,
  dependencies: readonly ActionReference[] = [],
): ActionHandlerBinding {
  const checkDependencies = (caller: ActionCallContext): ActionAvailability => {
    if (!context.actor_id || caller.actor_id !== context.actor_id) return { available: false, code: "actions.owner_mismatch", reason: "Caller does not own the local data", text_key: "workbench.plugin-runtime.error.owner-only" };
    for (const dependency of dependencies) {
      const state = context.services?.actions?.availability(dependency);
      if (!state) return { available: false, code: "actions.dependency_unknown", reason: "Host dependency check is unavailable", text_key: "common.error.unavailable" };
      if (!state.available) return state;
    }
    return { available: true };
  };
  return bindActionHandler(definition, async (input, caller) => {
    const owner = checkDependencies(caller);
    if (!owner.available) throw actionErrorFromAvailability(owner);
    const beforeWrite = async () => {
      caller.signal?.throwIfAborted();
      if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Host action service is unavailable", { text_key: "common.error.unavailable" });
      // The plugin's own registration of this action: look up the single action instead of discovering the full project catalog on every write.
      const reference = { capability_id: definition.capability_id, provider_id: context.provider_id };
      const candidate = await context.services.actions.discoverOne(reference);
      const current = candidate && candidate.provider.plugin_install_id === context.install_id ? candidate : undefined;
      if (!current) throw new ActionError("actions.missing", "Action registration was removed before save", { text_key: "workbench.plugin-runtime.error.save-unavailable" });
      await caller.validate_authority?.({ capability_id: definition.capability_id, provider_id: current.provider.provider_id });
      if (!current.availability.available) throw actionErrorFromAvailability(current.availability);
      await caller.beforeEffect();
      for (const permission of definition.action.permissions) context.requireGrant(permission);
      requireSynchronous(caller.assert_authority_current?.(), "Final authorization check must be synchronous");
      caller.signal?.throwIfAborted();
    };
    // A query writes nothing, and the registry already routed it to the live registration after the Host checked its
    // availability. Only a command confirms, before it writes, that the action is still the one published: discovering
    // every action of the project on each read made plain page refreshes pay for it.
    if (definition.operation !== "query") await beforeWrite();
    return handle(input, beforeWrite, caller);
  }, dependencies.length ? { availability: checkDependencies } : undefined);
}
