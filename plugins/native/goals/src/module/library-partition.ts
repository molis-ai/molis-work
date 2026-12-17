import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

const partitions = new WeakMap<object, string | (() => string)>();

/**
 * The partition this library holds: Goals keeps no partition in its own rows (U3, batch 109) and stamps this on the records it hands out.
 * The plugin binds it once, at start, from its trusted start context (`context.project_id`) to the connection every repository reads
 * through; it never reads the platform's root table for it. A test that composes Goals over a library it made binds a reader instead.
 */
export function bindLibraryPartition(db: object, partition: string | (() => string)): void {
  if (!partition) throw new ActionError("actions.unredeemed", "Missing partition for goal library", { text_key: "common.error.unavailable" });
  partitions.set(db, partition);
}

/** The partition bound to this connection; a connection Goals was not started over has none. */
export function libraryPartition(db: object): string {
  const partition = knownLibraryPartition(db);
  if (!partition) throw new ActionError("actions.unredeemed", "Goal library is not bound to a partition", { text_key: "common.error.unavailable" });
  return partition;
}

/** The partition bound to this connection, or `undefined` while it names none (a library composed by hand before its root row exists). */
export function knownLibraryPartition(db: object): string | undefined {
  const bound = partitions.get(db), partition = typeof bound === "function" ? bound() : bound;
  return partition || undefined;
}
