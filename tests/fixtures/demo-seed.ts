import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path, { dirname, join } from "node:path";
import { rm } from "node:fs/promises";
import { acceptanceActions, acceptanceRequestId, type AcceptanceDecideRequest } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { IMPORTED_DOCUMENT_SCHEMA_VERSION } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_PRODUCER, DOCUMENT_ARTIFACT_TYPE } from "@molis-ai/molis-work-module-artifacts";
import { partitionOfDatabasePath, partitionRoot } from "@molis-ai/molis-work-module-projects";
import { ensureStorageSpace, openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { BUILTIN_PLUGIN_IDS, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import {
  DEMO_PROJECT_ID,
  LocalProjectDatabase,
  acquireHomeOwner,
  decideProjectReview,
  molisWorkHostProjectReference,
  openProjectVersionStores,
  projectReviewPerson,
  readProjectReview,
  recordProjectEnabledConsentAtHome,
  seedDemoBoard,
} from "@molis-ai/molis-work-app-local-host/testing";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { keepLibraryVersion, type LibraryBodyStore } from "./library-versions.js";
import { DEMO_ACTOR, finishGoalsDemoSeed, seedGoalsDemo, type GoalsDemoAct, type GoalsDemoAcceptanceRequest } from "./goals-sample-seed.js";

export const DEMO_CORE_ARTIFACT_ID = "demo/core-lifecycle-record";
export const FIXTURE_UNSEEDED_PLUGINS: readonly string[] = [FEED_PLUGIN_ID];

/**
 * The sample deliverable, kept as the 成果库 keeps an imported file: its body in an asset store (`bodies`), the row a reference to it. Written
 * again on a board seeded before, it is the same version (a replay) and its body is put again, for the Home that reads it this time.
 */
async function registerSampleDeliverable(databasePath: string, projectId: string, bodies: LibraryBodyStore): Promise<string> {
  const store = new LocalProjectDatabase(databasePath);
  try {
    const { artifacts } = openProjectVersionStores(store);
    const producer = ARTIFACT_PRODUCER;
    const versions: Array<{ readonly version: number; readonly version_uuid: string }> = [];
    for (const [version, title, content] of [
      [1, "生命周期记录已接通", "从约定、报告到收尾形成完整记录"],
      [2, "可用的生命周期记录", "约定要求已有支持事实，演示收尾"],
    ] as const) {
      versions.push((await keepLibraryVersion(bodies, artifacts, {
        project_id: projectId,
        actor_id: DEMO_ACTOR,
        artifact_id: DEMO_CORE_ARTIFACT_ID,
        version,
        artifact_type_id: DOCUMENT_ARTIFACT_TYPE,
        schema_version: IMPORTED_DOCUMENT_SCHEMA_VERSION,
        producer,
        metadata: { origin: "demo-seed" },
        payload: { source: "file", source_id: `生命周期记录.md:v${version}`, source_url: null, title, content: `# ${title}\n\n${content}\n`, format: "markdown", warnings: [] },
        origin: { kind: "imported", file_name: "生命周期记录.md" },
        title,
        media_type: "text/markdown",
        ...(version > 1 ? { supersedes_version: version - 1 } : {}),
      })).artifact);
    }
    store.checkpoint();
    return versions.find(row => row.version === 2)!.version_uuid;
  } finally {
    store.close();
  }
}

async function acceptSampleRequirements(
  host: MolisWorkLocalHost,
  project: ReturnType<typeof molisWorkHostProjectReference>,
  items: readonly GoalsDemoAcceptanceRequest[],
): Promise<void> {
  if (!items.length) return;
  const assertCurrent = () => { if (host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Demo project host closed", { text_key: "common.error.unavailable" }); };
  const person = await projectReviewPerson({ host, project }, undefined, assertCurrent);
  const caller = { ...person, actor_id: DEMO_ACTOR };
  const { capability_id } = acceptanceActions.decide;
  const provider = host.inspectActionMetadata(caller, project).find(row => row.capability_id === capability_id);
  if (!provider) throw new Error("示例决定的原动作未启动");
  const { provider_id } = provider.provider;
  for (const item of items) {
    const draft: AcceptanceDecideRequest = { subject: item.subject, version: item.version, accepts: item.accepts, returns: [] };
    const request_id = acceptanceRequestId(item.subject);
    const entry = {
      caller,
      action: Object.freeze({ source: "web" as const, conversation_ref: `demo:${item.subject.provider_id}`, message_ref: `demo:${request_id}` }),
      assertCurrent,
    };
    const { reference } = await readProjectReview(host, project, { action: { capability_id, provider_id }, request_id, draft }, entry);
    await decideProjectReview(host, project, { reference, choice_id: "apply", request_key: request_id }, entry);
  }
}

/**
 * Test-only fixture seeder: populates the sample Goals dataset and sample artifact versions into a project database
 * through public Goals and Acceptance actions on a disposable Local Host.
 */
export async function seedDemoGoals(databasePath: string, projectId = DEMO_PROJECT_ID): Promise<void> {
  seedDemoBoard(databasePath, projectId);
  const resolvedDb = path.resolve(databasePath);
  const targetPartition = partitionOfDatabasePath(resolvedDb);
  const targetHome = targetPartition?.homeDirectory
    ?? (path.basename(path.dirname(path.dirname(resolvedDb))) === "projects" ? path.dirname(path.dirname(path.dirname(resolvedDb))) : undefined);
  const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), "molis-work-fixture-seed-"));
  if (targetHome) {
    ensureStorageSpace(targetHome);
    fs.copyFileSync(path.join(targetHome, "storage-space.json"), path.join(home, "storage-space.json"));
  } else {
    const siblingSpace = path.join(path.dirname(resolvedDb), "storage-space.json");
    if (fs.existsSync(siblingSpace)) fs.copyFileSync(siblingSpace, path.join(home, "storage-space.json"));
  }
  // The seed runs on its own disposable Home (every shipped plugin, none of the target's catalog, never beside a Host the test already runs
  // there), so the deliverable's body is kept where that Host reads it, and moves to the target with the seeded libraries once the seed is done:
  // the Home the project is in, or, for a database outside a Home's layout, the database's own directory, which is opened as its Home.
  const seedBodies = openAssetBlobStore(home), bodies: Parameters<typeof seedBodies.put>[0][] = [];
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, membersWithoutCatalog: "every shipped plugin" });
  let succeeded = false;
  try {
    // After the Host has made its Home, whose database the asset store shares.
    const deliverableUuid = await registerSampleDeliverable(databasePath, projectId, { put: asset => { bodies.push(asset); return seedBodies.put(asset); } });
    const project = molisWorkHostProjectReference({ projectId, databasePath });
    const caller = { ...await host.localPersonContext(project), actor_id: DEMO_ACTOR };
    const client = host.actionClient(project);
    const existing = await client.invoke(caller, { capability_id: "goals.list" }, {}) as { goals: Array<{ goal_id: string }> };
    if (!existing.goals.some(goal => goal.goal_id === "V1")) {
      const act: GoalsDemoAct = <Result>(capability: string, _version: number, input: unknown) =>
        client.invoke(caller, { capability_id: capability }, input) as Promise<Result>;
      const result = await seedGoalsDemo({
        act,
        providerId: GOALS_PLUGIN_ID,
        hasExistingDemoGoal: () => false,
      });
      if (result.accept_demo_requirements?.length) {
        await acceptSampleRequirements(host, project, result.accept_demo_requirements);
        await finishGoalsDemoSeed(act, deliverableUuid);
      }
    }
    succeeded = true;
  } finally {
    await host.close();
    if (succeeded) {
      const targetBodies = openAssetBlobStore(targetHome ?? path.dirname(resolvedDb));
      for (const asset of bodies) await targetBodies.put(asset);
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

/**
 * Registers a normal catalog-tracked project under `DEMO_PROJECT_ID` for test fixtures,
 * enables the requested shipped plugins, and seeds it with `seed`.
 */
export async function catalogFixtureBoard(
  home: string,
  seed: (databasePath: string, projectId: string) => void | Promise<void> = seedDemoGoals,
  plugins: readonly string[] = BUILTIN_PLUGIN_IDS,
): Promise<string> {
  const init = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const catalogPath = init.databasePath;
  init.close();
  const databasePath = join(home, "projects", DEMO_PROJECT_ID, "molis-work.db");
  seedDemoBoard(databasePath, DEMO_PROJECT_ID);
  const now = new Date().toISOString();
  const db = openTestSqlite(catalogPath);
  try {
    db.prepare(
      "INSERT OR IGNORE INTO projects (project_id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)",
    ).run(DEMO_PROJECT_ID, "Molis Work 示例项目", now, now);
  } finally {
    db.close();
  }
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  try {
    const project = catalog.getProject(DEMO_PROJECT_ID);
    assert.equal(project.project_id, DEMO_PROJECT_ID);
    const listed = new Set<string>(catalog.listProjectPlugins(project.project_id));
    for (const plugin_id of plugins) {
      if (!listed.has(plugin_id)) catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "fixture-board" });
    }
    await recordProjectEnabledConsentAtHome(home, project.project_id, catalog.listProjectPlugins(project.project_id));
  } finally { catalog.close(); }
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
