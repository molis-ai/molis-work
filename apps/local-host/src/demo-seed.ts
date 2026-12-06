import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionOfDatabasePath, partitionRoot, writeProjectRoot } from "@molis-ai/molis-work-module-projects";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { registerDemoDeliverable } from "./demo-deliverable.js";
import { DEMO_PROJECT_ID } from "./demo-project-id.js";
import { acceptDemoProjectRequirements, runDemoPluginSeed } from "./plugin-demo-seed.js";
import { LocalProjectDatabase } from "./project-database.js";
import { runningProjectPluginPlatforms } from "./project-plugins.js";

export { DEMO_PROJECT_ID };

const DEMO_ACTOR = "demo-user";

/**
 * A new project's library for the sample: the platform's root row and nothing of any plugin's.
 * Each plugin creates its own tables when the project is first opened, and writes its sample via `manifest.demo_seed`.
 */
export function seedDemoBoard(databasePath: string, projectId = DEMO_PROJECT_ID): void {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const store = new LocalProjectDatabase(databasePath);
  try {
    writeProjectRoot(store.db, projectId, new Date().toISOString());
    store.checkpoint();
  } finally {
    store.close();
  }
}

/**
 * Seeds project-scoped plugin samples into a new project database through a disposable Host, invoking each running
 * project-scoped plugin's declared `manifest.demo_seed` action without naming any specific plugin.
 * Home-scoped plugins (`manifest.runtime?.scope`) seed on first open in the real Home via `initializeDemoPlugins`.
 */
export async function seedDemoProject(databasePath: string, projectId = DEMO_PROJECT_ID,
  options: { /** Plugins installed in the project whose samples a test fixture leaves out (it names them, the Host does not). */ readonly leaveOut?: readonly string[] } = {}): Promise<void> {
  seedDemoBoard(databasePath, projectId);
  registerDemoDeliverable(databasePath, projectId);
  // Loaded lazily: the Host imports the catalog, which imports this seed.
  const { MolisWorkLocalHost, molisWorkHostProjectReference } = await import("./project-host.js");
  const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), "molis-work-demo-seed-"));
  // Ensure the target Home has an established StorageSpace and carry it into the throwaway Host so every
  // per-partition plugin library (`<partition>/libraries/<plugin_uuid>.db`) seeded here binds to the target Home's space.
  const resolvedDb = path.resolve(databasePath);
  const targetPartition = partitionOfDatabasePath(resolvedDb);
  const targetHome = targetPartition?.homeDirectory
    ?? (path.basename(path.dirname(path.dirname(resolvedDb))) === "projects" ? path.dirname(path.dirname(path.dirname(resolvedDb))) : undefined);
  if (targetHome) {
    ensureStorageSpace(targetHome);
    fs.copyFileSync(path.join(targetHome, "storage-space.json"), path.join(home, "storage-space.json"));
  } else {
    const siblingSpace = path.join(path.dirname(resolvedDb), "storage-space.json");
    if (fs.existsSync(siblingSpace)) fs.copyFileSync(siblingSpace, path.join(home, "storage-space.json"));
  }
  // A disposable Home with no catalog: the seeding Host says its partition enables every shipped plugin, so each one's sample is written.
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, membersWithoutCatalog: "every shipped plugin" });
  let succeeded = false;
  try {
    const project = molisWorkHostProjectReference({ projectId, databasePath });
    const assertCurrent = () => { if (host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "示例项目的宿主已关闭"); };
    await host.inspectActions({ actor_id: DEMO_ACTOR, actor_kind: "user", audience: "user", principal: { kind: "system" }, project_id: projectId, permissions: [] }, project);
    const platforms = await host.withProject(project, ({ store }) => runningProjectPluginPlatforms(store, projectId));
    if (!platforms.length) return;
    // The samples are written on the person's press that makes the sample project, which is their allow of the plugins it turns on (batch
    // 113 P3, user 12-05 popup 「算作允许」): this throwaway Host, built to run every shipped plugin, recorded that allow in its own Home when
    // it started them (`consentEveryMember`), gone when it closes.
    const client = host.actionClient(project);
    for (const [platform, state] of platforms.flatMap(platform => platform.supervisor.states().map(state => [platform, state] as const))) {
      if (state.status !== "running" || !state.install_id) continue;
      const manifest = platform.supervisor.manifest(state.plugin_id);
      if (!manifest?.demo_seed || manifest.runtime?.scope || options.leaveOut?.includes(manifest.plugin_uuid)) continue;
      const ref = manifest.demo_seed;
      const definition = manifest.actions?.find(action => action.capability_id === ref.capability_id && action.version === ref.version);
      if (!definition) continue;
      const installId = state.install_id;
      const meta = host.inspectActionMetadata(
        { actor_id: DEMO_ACTOR, project_id: projectId, audience: "workflow", principal: { kind: "system" }, permissions: [...definition.action.permissions] },
        project,
      ).find(row => row.capability_id === ref.capability_id && row.version === ref.version && row.provider.plugin_install_id === installId);
      const providerId = meta?.provider.provider_id ?? state.plugin_id;
      await runDemoPluginSeed({
        projectId,
        actorId: DEMO_ACTOR,
        client,
        entry: {
          manifest,
          providerId,
          current: () => platform.supervisor.state(state.plugin_id)?.status === "running" && platform.supervisor.state(state.plugin_id)?.install_id === installId,
        },
        assertCurrent,
        assertSyncCurrent: assertCurrent,
        acceptDemoRequirements: items => acceptDemoProjectRequirements(host, project, items, DEMO_ACTOR),
      });
    }
    succeeded = true;
  } finally {
    await host.close();
    if (succeeded) {
      // Carry seeded per-partition plugin libraries (`libraries/<uuid>.db`) and owner files into the target partition directory.
      const sourceRoot = partitionRoot(home, projectId);
      const targetRoot = path.dirname(path.resolve(databasePath));
      for (const subdir of ["libraries", "plugin-files"] as const) {
        const from = path.join(sourceRoot, subdir);
        if (!fs.existsSync(from)) continue;
        const to = path.join(targetRoot, subdir);
        fs.mkdirSync(to, { recursive: true, mode: 0o700 });
        for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
          if (entry.name.endsWith("-wal") || entry.name.endsWith("-shm") || entry.name.endsWith("-journal")) continue;
          const dest = path.join(to, entry.name);
          for (const sidecar of ["-wal", "-shm", "-journal"]) fs.rmSync(dest + sidecar, { force: true });
          fs.cpSync(path.join(from, entry.name), dest, { recursive: true, force: true });
        }
      }
    }
    await fs.promises.rm(home, { recursive: true, force: true });
  }
}

/** Backwards-compatible alias kept for existing catalog/test imports; delegates to plugin-neutral `seedDemoProject`. */
export const seedDemoGoals = seedDemoProject;

/**
 * Starts the sample board of a demo fixture whose library is not there yet, and answers when it is written (null when there is nothing to
 * seed). Plugin demo seed actions take a moment, so the first request waits for it; a failure answers that request, like any other.
 */
export function startDemoSeed(fixture: { readonly demo?: boolean; readonly databasePath: string } | null | undefined): Promise<void> | null {
  if (!fixture?.demo || fs.existsSync(fixture.databasePath)) return null;
  const seeding = seedDemoProject(fixture.databasePath);
  seeding.catch(() => undefined);
  return seeding;
}
