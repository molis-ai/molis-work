import { ActionError, type ActionCallContext, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertPluginConsentActionEntry } from "./installed-plugin-consent-actions.js";
import { resolveForCall, type HostActionClient } from "./local-host-types.js";

/** Resolve the provider from this caller's real project directory, then pin that exact owner for the invocation. */
export async function pluginActionProvider(client: HostActionClient, caller: ActionCallContext, reference: ActionReference): Promise<string> {
  return (await pluginActionView(client, caller, reference)).provider.provider_id;
}

/** Resolve this call's target so a disabled installation can give its refusal even after its offer is withdrawn. */
export async function pluginActionView(client: HostActionClient, caller: ActionCallContext, reference: ActionReference): Promise<ActionView> {
  caller.signal?.throwIfAborted();
  assertPluginConsentActionEntry(caller, reference);
  const view = await resolveForCall(client, caller, reference);
  caller.signal?.throwIfAborted();
  if (!view || (reference.provider_id && view.provider.provider_id !== reference.provider_id)) {
    throw new ActionError("actions.dependency_missing", "Action or version not registered in the project", { text_key: "workbench.capabilities.capability-selection-unavailable" });
  }
  return view;
}
