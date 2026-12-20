// The state ring's values (DESIGN.md「状态环」), published through the `platform/ui` subpath like `ui-text.ts`. A contract that names a
// state (the presentation declaration's `status.map`, specs/shared-sources-and-surfaces §5) imports it from here, because the contracts
// never import the SDK. What a ring looks like (geometry, paths, icons and the words under it) stays in the SDK's `/ui`.

/** Each family is one look; its `states` are the names a caller may write for it, the family's own key among them. Visual aliases only: callers retain their business state and label. */
export const STATE_RING_FAMILIES = [
  {"key": "idle", "label": "Not started", "states": ["idle"]},
  {"key": "connected", "label": "Ready", "states": ["ready", "connected"]},
  {"key": "running", "label": "Running", "states": ["doing", "starting", "running", "generating", "saving", "indexing"]},
  {"key": "done", "label": "Done / Saved", "states": ["done", "saved", "round-ended", "staged"]},
  {"key": "waiting", "label": "Queued / Waiting", "states": ["queued", "waiting"]},
  {"key": "answer", "label": "Needs you", "states": ["answer", "approval", "reauth"]},
  {"key": "paused", "label": "Paused / Stopped", "states": ["paused", "stopped", "cancelled", "disabled"]},
  {"key": "blocked", "label": "Blocked", "states": ["blocked", "unavailable", "quarantined"]},
  {"key": "syncing", "label": "Syncing", "states": ["syncing"]},
  {"key": "retrying", "label": "Retrying", "states": ["retrying"]},
  {"key": "failed", "label": "Failed", "states": ["failed"]},
  {"key": "partial", "label": "Partially done", "states": ["partial"]},
  {"key": "interrupted", "label": "Interrupted", "states": ["interrupted"]},
  {"key": "verify", "label": "Needs check", "states": ["verify", "conflict"]},
  {"key": "stale", "label": "Outdated", "states": ["stale"]},
  {"key": "disconnected", "label": "Disconnected", "states": ["disconnected"]},
  {"key": "unsaved", "label": "Unsaved / Draft", "states": ["unsaved", "draft", "unstaged", "untracked"]},
  {"key": "unread", "label": "Unread", "states": ["unread"]},
  {"key": "read", "label": "Read", "states": ["read"]},
  {"key": "archived", "label": "Archived", "states": ["archived", "material"]},
  {"key": "trashed", "label": "Trash", "states": ["trashed"]},
] as const;

export type StateRingFamily = typeof STATE_RING_FAMILIES[number]["key"];
export type StateRingState = typeof STATE_RING_FAMILIES[number]["states"][number];
