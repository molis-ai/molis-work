import { openPartitionPluginDatabase, partitionPluginScope } from "@molis-ai/molis-work-app-local-host";
import { CodingSessionStore, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginDatabase } from "@molis-ai/molis-work-contracts/platform/plugin";

/** The `beforeEffect` of a caller that is always current: the seed a test writes is not an action's. */
export const noEffect = async (): Promise<void> => {};

/**
 * Coding's session store over its own library in one partition (`<partition>/libraries/coding.db`, `databases.partition`), through the
 * Host's own `services.database` client (`openPartitionPluginDatabase`, the one the per-partition assembly lends the running Coding): the
 * tables are the library's baseline, and every statement is checked against it. This is how a test seeds or reads what a running Coding
 * keeps; Coding itself is given its own client when it starts. The client also joins the partition's overview index after each write, as
 * the running Coding's does.
 *
 * `home` is the Home the project's partition sits under (the Host's `homeDirectory`), `partition` the project id. `path` is the library's
 * file, for a test that writes a row the store would refuse; `close` closes the library's connections, for a test that reopens it; otherwise
 * they close with the test process.
 */
export function codingLibrary(home: string, partition: string): { sessions: CodingSessionStore; database: PluginDatabase; path: string; close(): void } {
  const scope = partitionPluginScope(home, partition, codingManifest.plugin_uuid, installIdentity(codingManifest));
  const library = openPartitionPluginDatabase(scope, home, codingManifest, () => {}, { install_id: scope.install_id, installation_generation: "1" });
  return { sessions: new CodingSessionStore(library.client), database: library.client, path: scope.libraryPath("coding"), close: () => library.close() };
}

/** {@link codingLibrary}'s session store alone. */
export function codingSessions(home: string, partition: string): CodingSessionStore {
  return codingLibrary(home, partition).sessions;
}
