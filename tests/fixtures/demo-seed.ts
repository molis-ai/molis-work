import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { rm } from "node:fs/promises";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { BUILTIN_PLUGIN_IDS, DEMO_PROJECT_ID, LocalProjectDatabase, recordShippedEnabledConsentAtHome, acquireHomeOwner, seedDemoGoals as seedProjectSamples } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";

// The seeded test project keeps the samples it had before batch 109-1 (user 2026-11-27): Feed is installed there, but its samples are left
// out, as they were while Feed had a Home half the seed passed over. The demo project a person opens still gets Feed's samples on first
// open. Tests about those samples seed them through the Host's `seedDemoGoals` itself.
export const FIXTURE_UNSEEDED_PLUGINS: readonly string[] = [FEED_PLUGIN_ID];

export function seedDemoGoals(databasePath: string, projectId?: string): Promise<void> {
  return seedProjectSamples(databasePath, projectId, { leaveOut: FIXTURE_UNSEEDED_PLUGINS });
}

/**
 * The board a Web server serves from its fixture input (`databasePath` and `projectId`, which only a test gives it), made a project the
 * Home's catalog lists under the demo project's id, with every plugin the app ships. A Web server always binds the Home's catalog, and a
 * partition the catalog does not list starts no plugin (UPP-21); listed, the board runs what it ran when every plugin was a member of an
 * unlisted one. Returns the board's database, seeded by `seed`.
 */
export async function catalogFixtureBoard(home: string, seed: (databasePath: string, projectId: string) => void | Promise<void> = seedDemoGoals): Promise<string> {
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  let databasePath: string, catalogPath: string;
  try {
    const { project } = await catalog.ensureDemoProject({ actor_id: "fixture-board", user_confirmed: true });
    assert.equal(project.project_id, DEMO_PROJECT_ID);
    catalogPath = catalog.databasePath;
    const listed = new Set<string>(catalog.listProjectPlugins(project.project_id));
    for (const plugin_id of BUILTIN_PLUGIN_IDS) {
      if (!listed.has(plugin_id)) catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "fixture-board" });
    }
    // The person turned these plugins on, as the product's own entries record it (决定 70 行为即授权; batch 113 P3): their agreement to the services those plugins use only on a stored allow.
    await recordShippedEnabledConsentAtHome(home, project.project_id, catalog.listProjectPlugins(project.project_id));
    databasePath = project.database_path;
  } finally { catalog.close(); }
  // An ordinary project, as the unlisted board was, not the regenerable demo: that one reruns each plugin's sample whenever it starts (Feed's
  // too, which the fixture leaves out), and only the demo id may be one. No product path makes this row, so the test writes it.
  const db = openTestSqlite(catalogPath);
  try { assert.equal(db.prepare("UPDATE projects SET data_class = 'user' WHERE project_id = ?").run(DEMO_PROJECT_ID).changes, 1); }
  finally { db.close(); }
  for (const file of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]) await rm(file, { force: true });
  await rm(join(dirname(databasePath), "libraries"), { recursive: true, force: true });
  await seed(databasePath, DEMO_PROJECT_ID);
  return databasePath;
}

/** The test's own connection to a board `catalogFixtureBoard` made: a project the catalog lists is opened in the Home's managed mode. */
export function openFixtureBoard(home: string, databasePath: string): LocalProjectDatabase {
  const owner = acquireHomeOwner(home);
  try { return new LocalProjectDatabase(databasePath, { homeStorage: { home, owner } }); }
  finally { owner.release(); }
}
