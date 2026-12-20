import { forgetAutomationOffers, forgetAutomationPreferences } from "./automation-recommender/index.js";
import { homeInstallationDirectory } from "./effective-plugin-manifests.js";
import { forgetPartitionPlatformRecords } from "./partition-platform-services.js";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { existsSync } from "node:fs";
import { rm, rmdir } from "node:fs/promises";
import { dirname } from "node:path";
import { memoryErrors, purgeProjectMemories, hasMemoryLedger, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { sessionsProjectData } from "@molis-ai/molis-work-service-sessions";
import { randomUUID } from "node:crypto";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEXT_SEARCH_STORE, forgetHomeProject, hasStorageBusinessFiles, homeSqlitePath, pluginLibraryFile, resolveHomeDirectory, type HomeBlock, type HomeProjectForgetting, type HomeTables } from "@molis-ai/molis-work-storage";
import { HOME_DATABASE_TABLES } from "./home-stores.js";
import { projectDeletedRegistry, WORK_RECORDS_PRIORITY, type ProjectDeletedHooks, type ProjectDeletedOwner } from "./project-deleted-hooks.js";
import { ProjectDeletedDeferred } from "./project-deleted-deferred.js";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { namedProjectDataLabel, projectDataLabel } from "./project-deletion-words.js";
import { declarationText } from "./ui-text-provider.js";
import { purgeAssistantProject } from "./assistant/assistant-project-purge.js";
import { forgetProjectConnectionBindings } from "./connectors/access.js";

/** The two owners whose data sits in a running service: what each says in the deletion receipt and, if it has one, in the dialog. */
export const MEMORY_OWNER = { id: "memory", label: { key: "workbench.project-deletion.memory" } } as const;
export const SEARCH_OWNER = { id: "search", label: null } as const;
/** The project's AI conversations in the Agent runtime: kept across the demo's reset, which keeps the panels that name them. */
export const AGENT_SESSIONS_OWNER = { id: "agent-sessions", label: { key: "workbench.project-deletion.conversations" }, survivesRebuild: true } as const;
/** External sessions' per-project AI read permit and filing suggestions (sessions-rebuild §8.5); a running Host updates its open index too. */
export const EXTERNAL_SESSIONS_OWNER = { id: "external-sessions", label: sessionsProjectData.label } as const;

/**
 * Memory is kept in the Agent runtime, which one process of the Home owns: the executor, the resident Web Host. A
 * process that does not run it (the CLI, the uninstaller, a Host that only forwards to the resident Host) cannot clear
 * it and must not start one to try: where the Home has an Agent runtime the step is deferred, to stay pending in the
 * receipt until the executor runs it. Where it has none there is no store, and only the ledger can hold notes about the
 * project.
 */
export function memoryOwnerWithoutService(home: string): ProjectDeletedOwner {
  const check = () => {
    if (hasStorageBusinessFiles(agentRuntimeDirectory(home))) throw new ProjectDeletedDeferred("Memory cleanup requires the agent runtime", true);
  };
  return {
    ...MEMORY_OWNER, check,
    async clear(projectId, receipt) {
      if (receipt && (receipt.project_id !== projectId || !receipt.deletion_id.trim())) throw memoryErrors.forbidden("Project deletion receipt is outside the cleanup scope", { key: "common.error.forbidden" });
      check();
      if (!hasMemoryLedger(home)) return;
      const ledger = openMemoryLedger({ homeDirectory: home });
      try {
        const key = `memory-project-delete:${projectId}`;
        const marker = ledger.marker(LOCAL_PERSON_ACTOR_ID, key)?.body as { operation_id?: string; complete?: boolean } | undefined;
        const operation = receipt?.deletion_id ?? (marker?.complete === false && marker.operation_id ? marker.operation_id : `memory-project-delete:${randomUUID()}`);
        if (!receipt) ledger.setMarker(LOCAL_PERSON_ACTOR_ID, key, { operation_id: operation, complete: false }, new Date().toISOString());
        await purgeProjectMemories({ backend: null, ledger, caller: { actor_id: LOCAL_PERSON_ACTOR_ID,
          project_id: projectId, consumer: "ui", person: true, current_scene: "common", purpose: "management", operation_id: operation } }, projectId);
        if (!receipt) ledger.setMarker(LOCAL_PERSON_ACTOR_ID, key, { operation_id: operation, complete: true }, new Date().toISOString());
      } finally { ledger.close(); }
    },
  };
}

/**
 * The project's conversations live in the Agent runtime, which only the process that runs it can open (see memory above):
 * where the Home has one the step waits for that process; where it has none there is nothing to clear.
 */
export function agentSessionsOwnerWithoutService(home: string): ProjectDeletedOwner {
  const check = () => {
    if (hasStorageBusinessFiles(agentRuntimeDirectory(home))) throw new ProjectDeletedDeferred("Conversation cleanup requires the agent runtime", true);
  };
  return { ...AGENT_SESSIONS_OWNER, check, clear: () => { check(); } };
}

/** The search index is kept up by the Host that runs the search service; a process without it leaves the project's entries to that Host. */
function searchOwnerWithoutService(home: string): ProjectDeletedOwner {
  const check = () => {
    if (existsSync(homeSqlitePath(home, TEXT_SEARCH_STORE))) throw new ProjectDeletedDeferred("Index cleanup requires the running host", true);
  };
  return { ...SEARCH_OWNER, check, clear: check };
}

/**
 * The owners of a project's data in the Home that are plain files, as the packages that keep them declare it. A built-in plugin's
 * own library (`databases.partition`) lives in the project's directory and goes with it, running no code of the plugin's. These come
 * from the catalog without the Host naming the plugin. Their rows in the Home's blocks go by their own `forgetProject` in
 * `HOME_DATABASE_TABLES` (the 成果库's bodies and big originals are assets, which `asset_blobs` forgets with the project). They run in the
 * order the declarations ask (`order`, then catalog order), which is the order the confirmation dialog lists them in.
 */
type DeclaredOwner = ProjectDeletedOwner & { order?: number };

/** Removes a directory only when nothing is in it; false when it holds something or is not there. */
async function removeIfEmpty(directory: string): Promise<boolean> {
  try {
    await rmdir(directory);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    if ((error as NodeJS.ErrnoException).code === "ENOTEMPTY" || (error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

export function declaredProjectOwners(home: string): ProjectDeletedOwner[] {
  const declared: DeclaredOwner[] = [
    ...[...homeInstallationDirectory(home).values()].flatMap((entry): DeclaredOwner[] => {
      if (entry.record?.state === "uninstalled" && !entry.record.retain_private_data) return [];
      const manifest = entry.manifest;
      const partition = manifest?.databases?.partition;
      if (!manifest || !partition) return [];
      // A partition's own library (U2): its file and journals live inside the project directory, so deletion removes them (and lists the
      // plugin in confirmation), while a demo rebuild replaces the project directory atomically from staging (`resetDemoProject`) and must
      // not wipe the newly seeded libraries just promoted into place.
      const text = declarationText(entry, home);
      return [{ id: manifest.plugin_uuid, order: partition.deletion?.order, survivesRebuild: true,
        ...partition.deletion ? projectDataLabel(partition.deletion.label, manifest, text) : namedProjectDataLabel("workbench.project-deletion.partition", manifest, text),
        clear: async (projectId: string) => {
          const root = partitionRoot(home, projectId), file = pluginLibraryFile(root, manifest.plugin_uuid);
          await Promise.all(["", "-journal", "-wal", "-shm"].map(suffix => rm(file + suffix, { force: true })));
          // A partition with no catalog row (a fixed-id demo made again) must not keep the folders the library was in: only empty ones go.
          for (const directory of [dirname(file), root]) if (!await removeIfEmpty(directory)) break;
        } }];
    }),
  ];
  return declared.map((item, position) => ({ ...item, position }))
    .sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || a.position - b.position)
    .map(({ order: _order, position: _position, ...owner }) => owner);
}

/**
 * The owners of tables in one of the Home's blocks that forget a deleted project, read from the Host's one list (`HOME_DATABASE_TABLES`) in its
 * order: each runs in one transaction of its block, and no owner is named here.
 */
function homeBlockProjectOwners(home: string, block: HomeBlock, overridden: ReadonlySet<string> = new Set()): ProjectDeletedOwner[] {
  return HOME_DATABASE_TABLES.filter((tables): tables is HomeTables & { readonly forgetProject: HomeProjectForgetting } =>
    tables.block === block && tables.forgetProject !== undefined && !overridden.has(tables.forgetProject.id))
    .map(tables => ({ id: tables.forgetProject.id, label: tables.forgetProject.label, ...block === "observation" ? { priority: WORK_RECORDS_PRIORITY } : {},
      clear: (projectId: string) => forgetHomeProject(home, tables, projectId) }));
}

/**
 * The owners whose data of a project is plain files in the Home: the personal libraries partitioned by `project_id`.
 * Any process on the Home can clear them, so every catalog starts with these; owners that need a running service
 * (runtimes, the search index, the Agent runtime) register themselves when that service exists. Each library's own
 * package says what it deletes and what the confirmation dialog calls its data; this lists only the owners that are
 * part of the Host itself.
 */
export function staticHomeProjectOwners(home: string): ProjectDeletedOwner[] {
  return [
    // The running Assistant closes original work permissions; another process leaves that step pending.
    { id: "assistant", label: { key: "workbench.project-deletion.assistant" }, clear: async projectId => { await purgeAssistantProject(home, projectId); } },
    // What the owners of tables in home.db keep of the project (mainline, permissions, onboarding, knowledge, originals, attachments, rules, characters, blueprints, external sessions).
    // Memory's step is owned by `memoryOwnerWithoutService` below so it defers when the Agent runtime is present.
    ...homeBlockProjectOwners(home, "home", new Set([MEMORY_OWNER.id])),
    // Which account a plugin uses for each of its records in the project (`per_record` slots); installation slots and the accounts themselves stay.
    { id: "plugin-connections", label: null, clear: projectId => { forgetProjectConnectionBindings(home, projectId); } },
    { id: "automation-recommendations", label: null, clear: projectId => { forgetAutomationPreferences(home, projectId); forgetAutomationOffers(home, projectId); } },
    // The platform's records of the partition (batch 106): its due entries, its overview rows and its evidence holds; the bodies stay in the pool.
    { id: "partition-platform", label: null, clear: projectId => { forgetPartitionPlatformRecords(home, projectId); } },
    // Their services exist only in a Host: here they wait for it (the Host's own owners take these ids over while it runs).
    memoryOwnerWithoutService(home),
    agentSessionsOwnerWithoutService(home),
    searchOwnerWithoutService(home),
    // The project's work records and their evaluation (observation.db): last of all (`WORK_RECORDS_PRIORITY`), since any step before may still
    // record work of the project. A running Host's observation layer and evaluation service take these steps over by id, with the same priority.
    ...homeBlockProjectOwners(home, "observation"),
  ];
}

export function homeProjectOwners(home: string): ProjectDeletedOwner[] {
  return [
    ...declaredProjectOwners(home),
    ...staticHomeProjectOwners(home),
  ];
}

/**
 * The owners of one Home in this process. It has every owner whose data is plain files in the Home, so any
 * catalog opened on the Home (the Web server's, an MCP call's, the CLI's) clears them; a running Host adds the owners
 * that need its live services (runtimes, indexes, queues) for as long as it runs. Declared partition plugin owners
 * refresh on the next read after a plugin change. This is the only way to read or run them: `projectDeletedRegistrar` can only add one.
 */
export function projectDeletedHooksFor(homeDirectory: string): ProjectDeletedHooks {
  const hooks = projectDeletedRegistry(homeDirectory);
  if (!hooks.based) {
    // The owners look up live services by the Home's own path, not by the table's key.
    const home = resolveHomeDirectory(homeDirectory);
    hooks.addBase(() => declaredProjectOwners(home), staticHomeProjectOwners(home));
  }
  return hooks;
}
