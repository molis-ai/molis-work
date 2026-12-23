import path from "node:path";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";

/** How the Host names one project: its id, and the database file it opens. A database with no project id is named by its path. */
export function molisWorkHostProjectReference(input: {
  databasePath: string;
  projectId: string;
}): LocalHostProjectReference {
  const storageKey = path.resolve(input.databasePath);
  return {
    project_id: input.projectId.trim() || `database:${storageKey}`,
    storage_key: storageKey,
  };
}
