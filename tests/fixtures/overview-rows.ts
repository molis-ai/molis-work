import type { TestContext } from "node:test";
import { mainOverviewLibrary, openPartitionPluginDatabase, openPluginProjectLibrary, overviewWriteJoiner, partitionPluginScope, pluginOverviewFor, runningPartitionPlatformServices, type LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import type { OverviewKind, PluginInstanceRecord, PluginManifest, PluginOverviewRows } from "@molis-ai/molis-work-contracts/platform/plugin";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { overviewRows } from "@molis-ai/molis-work-plugin-sdk";

/**
 * Writes a main-database plugin's overview rows (V17) as its running instance does, through the platform's own `services.overview`: in
 * one transaction of the plugin's library client, stamped with the plugin's installation in that partition, and the Home's overview read
 * again afterwards. For a test that seeds a plugin's own table directly and needs the row its write would have kept with it.
 */
export async function writeMainOverviewRows(home: string, store: Pick<LocalProjectDatabase, "db" | "path">, projectId: string, manifest: PluginManifest,
  write: (rows: PluginOverviewRows) => void): Promise<void> {
  const library = openPluginProjectLibrary({ db: store.db, path: store.path }, manifest, () => {}, { install_id: "overview-test-seed", installation_generation: "1" }).client;
  const installId = installIdentity(manifest);
  const record = { install_id: installId, plugin_id: manifest.plugin_uuid, state: "running" } as PluginInstanceRecord;
  const context = { install_id: installId };
  const client = pluginOverviewFor(manifest, context, library, store.db, () => {}, () => record,
    overviewWriteJoiner(home, projectId, installId, () => mainOverviewLibrary(home, projectId, installId, manifest)));
  if (!client) throw new Error(`${manifest.plugin_uuid} 没有声明主库总览`);
  await library.transaction(async () => {}, tx => client.join(tx, write));
}

/**
 * Writes a partition-database plugin's overview rows (`molis_overview_rows` inside `<partition>/libraries/<plugin_uuid>.db`)
 * through `openPartitionPluginDatabase` and notifies the Home's overview index.
 */
export async function writePartitionOverviewRows(home: string, projectId: string, manifest: PluginManifest,
  write: (rows: PluginOverviewRows) => void): Promise<void> {
  const installId = installIdentity(manifest);
  const scope = partitionPluginScope(home, projectId, manifest.plugin_uuid, installId);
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
