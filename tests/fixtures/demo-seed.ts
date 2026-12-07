import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path, { dirname, join } from "node:path";
import { rm } from "node:fs/promises";
import { acceptanceActions, acceptanceRequestId, type AcceptanceDecideRequest } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { IMPORTED_DOCUMENT_SCHEMA_VERSION } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_PRODUCER, DOCUMENT_ARTIFACT_TYPE } from "@molis-ai/molis-work-module-artifacts";
import { partitionOfDatabasePath, partitionRoot } from "@molis-ai/molis-work-module-projects";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import {
  BUILTIN_PLUGIN_IDS,
  DEMO_PROJECT_ID,
  LOCAL_OWNER_PERMISSIONS,
  LocalProjectDatabase,
  MolisWorkLocalHost,
  acquireHomeOwner,
  decideProjectReview,
  molisWorkHostProjectReference,
  openProjectVersionStores,
  projectReviewPerson,
  readProjectReview,
  recordShippedEnabledConsentAtHome,
  seedDemoBoard,
} from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { DEMO_ACTOR, finishGoalsDemoSeed, seedGoalsDemo, type GoalsDemoAct, type GoalsDemoAcceptanceRequest } from "./goals-sample-seed.js";

export const DEMO_CORE_ARTIFACT_ID = "demo/core-lifecycle-record";
export const FIXTURE_UNSEEDED_PLUGINS: readonly string[] = [FEED_PLUGIN_ID];

function registerSampleDeliverable(databasePath: string, projectId: string): void {
  const store = new LocalProjectDatabase(databasePath);
  try {
    const { artifacts } = openProjectVersionStores(store);
    const producer = ARTIFACT_PRODUCER;
    for (const [version, title, content] of [
      [1, "生命周期记录已接通", "从约定、报告到收尾形成完整记录"],
      [2, "可用的生命周期记录", "约定要求已有支持事实，演示收尾"],
    ] as const) {
      if (artifacts.query.getArtifactVersion(projectId, { artifact_id: DEMO_CORE_ARTIFACT_ID, version })) continue;
      artifacts.commands.registerVersion({
        project_id: projectId,
        actor_id: DEMO_ACTOR,
        artifact_id: DEMO_CORE_ARTIFACT_ID,
        version,
        artifact_type_id: DOCUMENT_ARTIFACT_TYPE,
        schema_version: IMPORTED_DOCUMENT_SCHEMA_VERSION,
        producer,
        metadata: { origin: "demo-seed" },
        content: { kind: "inline", payload: { source: "file", source_id: `生命周期记录.md:v${version}`, source_url: null, title, content: `# ${title}\n\n${content}\n`, format: "markdown", warnings: [] } },
        origin: { kind: "imported", file_name: "生命周期记录.md" },
        title,
        media_type: "text/markdown",
        ...(version > 1 ? { supersedes_version: version - 1 } : {}),
      });
    }
    store.checkpoint();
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
  const assertCurrent = () => { if (host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "示例项目的宿主已关闭"); };
  const person = await projectReviewPerson({ host, project }, undefined, assertCurrent);
  const caller = { ...person, actor_id: DEMO_ACTOR };
  const { capability_id, version } = acceptanceActions.decide;
  const provider = host.inspectActionMetadata(caller, project).find(row => row.capability_id === capability_id && row.version === version);
  if (!provider) throw new Error("示例决定的原动作未启动");
  const { provider_id } = provider.provider;
  for (const item of items) {
    const draft: AcceptanceDecideRequest = { subject: item.subject, version: item.version, accepts: item.accepts, returns: [] };
    const request_id = acceptanceRequestId(item.subject);
    const entry = {
      caller,
      action: Object.freeze({ source: "management" as const, conversation_ref: `demo:${item.subject.provider_id}`, message_ref: `demo:${request_id}` }),
      assertCurrent,
    };
    const { reference } = await readProjectReview(host, project, { action: { capability_id, version, provider_id }, request_id, draft }, entry);
    await decideProjectReview(host, project, { reference, choice_id: "apply", request_key: request_id }, entry);
  }
}

/**
 * Test-only fixture seeder: populates the sample Goals dataset and sample artifact versions into a project database
 * through public Goals and Acceptance actions on a disposable Local Host.
 */
export async function seedDemoGoals(databasePath: string, projectId = DEMO_PROJECT_ID): Promise<void> {
  seedDemoBoard(databasePath, projectId);
  registerSampleDeliverable(databasePath, projectId);
  const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), "molis-work-fixture-seed-"));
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
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, membersWithoutCatalog: "every shipped plugin" });
  let succeeded = false;
  try {
    const project = molisWorkHostProjectReference({ projectId, databasePath });
    const caller: ActionCallContext = {
      actor_id: DEMO_ACTOR,
      project_id: projectId,
      audience: "user",
      principal: { kind: "human", entry: "workbench" },
      permissions: [...LOCAL_OWNER_PERMISSIONS],
    };
    await host.inspectActions(caller, project);
    const client = host.actionClient(project);
    const existing = await client.invoke<{ items?: Array<{ goal_id?: string }> }>(caller, { capability_id: "goals.list", version: 1 }, {});
    if (!existing.items?.some(goal => goal.goal_id === "V1")) {
      const act: GoalsDemoAct = (capability, version, input) =>
        client.invoke(caller, { capability_id: capability, version }, input);
      const result = await seedGoalsDemo({
        act,
        providerId: GOALS_PLUGIN_ID,
        hasExistingDemoGoal: () => false,
      });
      if (result.accept_demo_requirements?.length) {
        await acceptSampleRequirements(host, project, result.accept_demo_requirements);
        await finishGoalsDemoSeed(act);
      }
    }
    succeeded = true;
  } finally {
    await host.close();
    if (succeeded) {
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
      "INSERT OR IGNORE INTO projects (project_id, display_name, source, data_class, created_at, updated_at) VALUES (?, ?, 'created', 'user', ?, ?)",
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
    await recordShippedEnabledConsentAtHome(home, project.project_id, catalog.listProjectPlugins(project.project_id));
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
