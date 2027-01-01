import type { ActionSubject, PlacementRelationCandidates } from "@molis-ai/molis-work-contracts/platform/actions";
import { collectPages } from "@molis-ai/molis-work-plugin-sdk/browser";

/** The same open matters and current membership for the placement menu and drag destinations. */
export function workItemTargets(post: (path: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<PlacementRelationCandidates>, subject: ActionSubject, signal?: AbortSignal) {
  return collectPages<PlacementRelationCandidates["items"][number]>(cursor =>
    post("/api/mainline/holds/candidates", cursor ? { subject, cursor } : { subject }, signal), { signal });
}
