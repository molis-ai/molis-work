import type { ActionExecutionContext, ActionUserAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";

/** Only a live Host route registers its frozen user action. The queue preserves that object and plugin callbacks receive a copy. */
export const routedMaterialLinks = new WeakMap<ActionUserAction, { readonly installId: string; readonly url: string }>();

export function isRoutedMaterialLink(caller: ActionExecutionContext, installId: string, url: string): boolean {
  const link = caller.user_action && routedMaterialLinks.get(caller.user_action);
  return !!link && link.installId === installId && link.url === url && caller.audience === "user" && !caller.parent_action && isDirectHuman(caller);
}
