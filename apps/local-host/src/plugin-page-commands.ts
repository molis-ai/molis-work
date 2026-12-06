import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * The plugin whose own open page sent the request a call acts for, by the act the route's entry made (`user_action.message_ref`, one per
 * request, made by the Host's entry and carried into every call the route makes), while that route runs. Host-only, never read from input
 * or written anywhere.
 */
const pageCommands = new Map<string, string>();

/** Notes that the request with this act came from this plugin's own page, until `end` is called. */
export function notePageCommand(messageRef: string, pluginId: string): () => void {
  pageCommands.set(messageRef, pluginId);
  return () => { if (pageCommands.get(messageRef) === pluginId) pageCommands.delete(messageRef); };
}

/**
 * The plugin whose own page set off this call's request, if one did, however deep the call is made under that request (it is read by the
 * act the request's entry made, which every call of the request carries). The permission service reads it: the Host cannot prove the
 * person clicked in a plugin's page, so a call such a page set off is no trusted act of the person's (统筹 12-05 security review, option 1
 * only for the person's own act in the Host's trusted UI). The page echo of a refresh is another question, answered only for the direct
 * call (`commandFromPluginPage` in plugin-actions-client.ts, X1).
 */
export function setOffByPluginPage(caller: Pick<ActionCallContext, "user_action">): string | undefined {
  return caller.user_action ? pageCommands.get(caller.user_action.message_ref) : undefined;
}
