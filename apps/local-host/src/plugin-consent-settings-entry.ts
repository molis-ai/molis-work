import type { ActionUserAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { routedMaterialLinks } from "./material-paste-entry.js";

// What a page's own entry door issued for one request (`web-entry-actions.ts`, B9); the Host's settings doors are `webEntryDoor`s too
// (`settings-entry-doors.ts`), each keeping its own issued credentials. Their text is audit evidence, never the credential.
const webEntries = new WeakSet<ActionUserAction>();
// What a door's `enter` issued: it keeps its identity through the Host's queue snapshots, and is no protected page action.
const kept = new WeakSet<ActionUserAction>();

/** Only `webEntryDoor` calls these: the issued object keeps its identity through the Host's queue while its request lasts. */
export function issueWebEntryAction(action: ActionUserAction): void { webEntries.add(action); }
export function revokeWebEntryAction(action: ActionUserAction): void { webEntries.delete(action); }
export function keepHostUserAction(action: ActionUserAction): void { kept.add(action); }
export function releaseHostUserAction(action: ActionUserAction): void { kept.delete(action); }
export function hasProtectedWebAction(action: ActionUserAction | undefined): action is ActionUserAction & { readonly source: "web" } {
  return Boolean(action && action.source === "web" && webEntries.has(action));
}

/** The protected review entry also issues a request-local immutable action to the management transport. */
export async function withProtectedHostAction<T>(action: ActionUserAction, invoke: () => Promise<T>): Promise<T> {
  if (webEntries.has(action)) return invoke();
  webEntries.add(action);
  try { return await invoke(); } finally { webEntries.delete(action); }
}

/** Snapshot ordinary audit locators as before; an issued, immutable credential keeps its identity through the Host's queue. */
export function snapshotHostUserAction(action: ActionUserAction): ActionUserAction {
  return webEntries.has(action) || kept.has(action) || routedMaterialLinks.has(action) ? action : { ...action };
}
