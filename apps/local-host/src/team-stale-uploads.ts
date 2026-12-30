import { existsSync } from "node:fs";
import { PROJECT_GUIDANCE_JOURNAL, partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import { namespacedReplicaDatabase, retireReplicaUploads, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import { readDatabaseSpace, readStorageSpace } from "@molis-ai/molis-work-storage";
import { LocalProjectDatabase } from "./project-database-schema.js";

/** The member can still read. Only retire outbound operations after their own
 * contributions are durable on Shelf. Keep the partition and every live binding.
 * Rescan dirty keys against the authoritative head on the next scoped round. */
export function retireProjectUploads(home: string, id: string, path: string, catalog: ReplicaDatabase, check: () => void) {
  const space = readStorageSpace(home);
  if (space?.kind !== "team" || partitionDatabasePath(home, id) !== path) throw new Error("SPACE_OWNERSHIP_MISMATCH");
  if (existsSync(path)) {
    const project = new LocalProjectDatabase(path);
    try {
      if (readDatabaseSpace(project.db)?.spaceId !== space.spaceId) throw new Error("SPACE_OWNERSHIP_MISMATCH");
      retireReplicaUploads(namespacedReplicaDatabase(project.replicationDatabase, PROJECT_GUIDANCE_JOURNAL), JSON.stringify([id, PROJECT_GUIDANCE_JOURNAL, id]), check);
    } finally { project.close(); }
  }
  retireReplicaUploads(catalog, id, check);
}
