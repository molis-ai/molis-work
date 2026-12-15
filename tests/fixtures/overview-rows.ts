import { mkdirSync } from "node:fs";
import type { TestContext } from "node:test";
import { openPartitionPluginDatabase, partitionPluginScope, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host";
import type { OverviewKind, PluginManifest, PluginOverviewRows } from "@molis-ai/molis-work-contracts/platform/plugin";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { overviewRows } from "@molis-ai/molis-work-plugin-sdk";

/**
 * Writes a partition-database plugin's overview rows (`molis_overview_rows` inside `<partition>/libraries/<plugin_uuid>.db`)
 * through `openPartitionPluginDatabase` and notifies the Home's overview index.
 */
export async function writePartitionOverviewRows(home: string, projectId: string, manifest: PluginManifest,
  write: (rows: PluginOverviewRows) => void): Promise<void> {
  const installId = installIdentity(manifest);
  const scope = partitionPluginScope(home, projectId, manifest.plugin_uuid, installId);
  mkdirSync(scope.root, { recursive: true });
  const library = openPartitionPluginDatabase(scope, home, manifest, () => {}, { install_id: installId, installation_generation: "1" });
  try {
    await library.client.transaction(async () => {}, tx => write(overviewRows(tx)));
  } finally {
    library.close();
  }
}

/** Read one row per page so observing both projects requires the Home reader to follow its cursor. */
export function observeOverviewRows(t: TestContext, home: string, kind: OverviewKind, rowIds: readonly string[]): Promise<void> {
  const index = runningPartitionPlatformServices(home)!.overview;
  const read = index.read.bind(index);
  const observed = Promise.withResolvers<void>();
  const seen = new Set<string>();
  const observe: typeof read = (reach, query = {}) => {
    if (query.kinds && !query.kinds.includes(kind)) return read(reach, query);
    if (query.cursor == null) seen.clear();
    const page = read(reach, { ...query, page_size: 1 });
    for (const row of page.items) if (row.kind === kind) seen.add(row.row_id);
    if (rowIds.every(id => seen.has(id))) observed.resolve();
    return page;
  };
  t.mock.method(index, "read", observe);
  return observed.promise;
}

/** An early response (including a partial answer) must let the test release its held provider. */
export async function beforeOverviewResponds(response: Promise<unknown>, ...signals: Promise<void>[]): Promise<void> {
  const ready = await Promise.race([
    Promise.all(signals).then(() => true),
    response.then(() => false),
  ]);
  if (!ready) throw new Error("Overview request finished before the expected reads were observed");
}
