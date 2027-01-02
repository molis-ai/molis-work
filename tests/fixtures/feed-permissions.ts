import { feedManifest } from "@molis-ai/molis-work-plugin-feed";

/** All action permissions declared by `feedManifest` (test helper). */
export const FEED_ACTION_PERMISSIONS: string[] = [
  ...new Set((feedManifest.actions ?? []).flatMap(definition => definition.action.permissions)),
];
