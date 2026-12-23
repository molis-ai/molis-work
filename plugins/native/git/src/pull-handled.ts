import type { PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import type { GitPlatform } from "./vcs.js";

/** The plain comments the person is done with. GitHub has no such state for them, so it is kept here and nobody else sees it. */
export function handledComments(platform: GitPlatform) {
  const stores = () => createPartitionStores(platform.services.database!, (db: PluginDatabaseTransaction) => db, { label: "a handled comment" });
  return {
    of: (ids: readonly string[]): ReadonlySet<string> => stores().read(db => new Set(ids.filter(id => db.get("SELECT 1 FROM git_pull_handled WHERE comment_id = ?", [id])))),
    mark: (id: string, handled: boolean): Promise<void> => stores().write(db => { db.run(handled ? "INSERT OR IGNORE INTO git_pull_handled (comment_id) VALUES (?)" : "DELETE FROM git_pull_handled WHERE comment_id = ?", [id]); }),
  };
}
