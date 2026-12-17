import { existsSync } from "node:fs";
import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { publishingTargets, type PublishingDatabase } from "@molis-ai/molis-work-service-placement";
import { LocalProjectDatabase } from "./project-database.js";

function library(home: string, partitionId: string): LocalProjectDatabase {
  const path = partitionDatabasePath(home, partitionId);
  if (!existsSync(path)) throw new ActionError("placement.project_missing", "Published project missing locally", { text_key: "workbench.placement-actions.project-not-found" });
  return new LocalProjectDatabase(path, { existingOnly: true });
}
export function withPartitionLibrary<T>(home: string, partitionId: string, write: boolean, work: (db: PublishingDatabase) => T): T {
  const store = library(home, partitionId);
  try { return write ? store.db.transaction(() => work(store.db)).immediate() : work(store.db); } finally { store.close(); }
}

export const hasPersonalLibrary = (home: string) => existsSync(partitionDatabasePath(home, PERSONAL_SPACE_PROJECT_ID));

/** The personal space owns the target, including withdrawal and the type of the version it published. */
export function recordedPublishing(home: string, partitionId: string, assetUuid: string) {
  if (!hasPersonalLibrary(home)) return undefined;
  return withPartitionLibrary(home, PERSONAL_SPACE_PROJECT_ID, false, db => publishingTargets(db).get(partitionId, assetUuid));
}


/**
 * A round of synchronization ended, with what another of the person's devices recorded in these partitions (none, when only something else
 * came, such as a project a publishing was waiting for): the Host that holds the Home refreshes them and carries out what it can.
 */
const arrivals = new Map<string, Set<(partitionIds: readonly string[]) => void>>();
export function publishingArrived(home: string, partitionIds: readonly string[]): void { for (const heard of arrivals.get(resolveHomeDirectory(home)) ?? []) heard(partitionIds); }
export function onPublishingArrived(home: string, heard: (partitionIds: readonly string[]) => void): () => void {
  const key = resolveHomeDirectory(home), listeners = arrivals.get(key) ?? new Set();
  arrivals.set(key, listeners.add(heard));
  return () => { listeners.delete(heard); if (!listeners.size) arrivals.delete(key); };
}
