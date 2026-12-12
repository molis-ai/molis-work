import { existsSync } from "node:fs";
import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { publishingTargets, type PublishingDatabase } from "@molis-ai/molis-work-service-placement";
import { LocalProjectDatabase } from "./project-database.js";

function library(home: string, partitionId: string): LocalProjectDatabase {
  const path = partitionDatabasePath(home, partitionId);
  if (!existsSync(path)) throw new ActionError("placement.project_missing", "这台电脑上没有这个项目");
  return new LocalProjectDatabase(path, { existingOnly: true });
}
export function withPartitionLibrary<T>(home: string, partitionId: string, write: boolean, work: (db: PublishingDatabase) => T): T {
  const store = library(home, partitionId);
  try { return write ? store.db.transaction(() => work(store.db)).immediate() : work(store.db); } finally { store.close(); }
}

export const hasPersonalLibrary = (home: string) => existsSync(partitionDatabasePath(home, PERSONAL_SPACE_PROJECT_ID));

/** What the personal space records of a version and a project, for the permission service: the only ground an asset read is given on. */
export function recordedPublishing(home: string, partitionId: string, assetUuid: string): "published" | "withdrawn" | undefined {
  if (!hasPersonalLibrary(home)) return undefined;
  return withPartitionLibrary(home, PERSONAL_SPACE_PROJECT_ID, false, db => publishingTargets(db).get(partitionId, assetUuid)?.state);
}


/** What another of the person's devices recorded has arrived in one partition: the Host that holds the Home carries it out and refreshes. */
const arrivals = new Map<string, Set<(partitionId: string) => void>>();
export function publishingArrived(home: string, partitionId: string): void { for (const heard of arrivals.get(resolveHomeDirectory(home)) ?? []) heard(partitionId); }
export function onPublishingArrived(home: string, heard: (partitionId: string) => void): () => void {
  const key = resolveHomeDirectory(home), listeners = arrivals.get(key) ?? new Set();
  arrivals.set(key, listeners.add(heard));
  return () => { listeners.delete(heard); if (!listeners.size) arrivals.delete(key); };
}
