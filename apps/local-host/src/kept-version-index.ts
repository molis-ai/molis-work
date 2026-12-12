import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ArtifactsCommandApi, KeptVersionsAnswer } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { PLUGIN_LIBRARIES_DIRECTORY } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { ARTIFACTS_PLUGIN_ID } from "@molis-ai/molis-work-module-artifacts";
import { FIXED_VERSIONS_TABLE, fixedVersionRows, openHomeSqliteFile, type FixedVersionsDatabase } from "@molis-ai/molis-work-storage";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { hostLog } from "./host-log.js";
import { assertOwnPartitionFile } from "./partition-platform-services.js";
import { partitionPluginScope } from "./partition-plugin-assembly.js";
import { databaseStamp } from "./sync-status-revision.js";

const PAGE = 500;
const unreadable: KeptVersionsAnswer = { unavailable: true, reason: "owner_unreadable" };

/** What the owners' libraries looked like when an index was last brought up to date, per open 成果库; null when one could not be read. */
const seen = new WeakMap<ArtifactsCommandApi, string | null>();

/**
 * Brings a project's 成果库 index of owner-kept versions in line with the owners (batch 111, publish-and-reference §2 "登记与重建"). The
 * record is the platform's own table in each owner's partition library, read here read-only and without running the owner. An owner that
 * produces 成果 in this project answers with all its versions; one that is no longer in the project (turned off, uninstalled with its data
 * kept) or whose library cannot be read answers that it is unavailable, so its versions stay listed as they were and nothing is dropped.
 * Only an owner that answered, or whose library is gone with its data, drops what it no longer has.
 */
export function refreshKeptVersionIndex(home: string, projectId: string, artifacts: ArtifactsCommandApi): void {
  const producers = effectivePluginManifests(projectId, home).filter(manifest => manifest.artifacts?.produces?.length && manifest.databases?.partition);
  const libraries = librariesStamp(home, projectId);
  const answered = new Set<string>();
  let complete = true;
  const reconcile = (owner: string, answer: KeptVersionsAnswer) => {
    if ("unavailable" in answer && answer.reason === "owner_unreadable") complete = false;
    const { skipped } = artifacts.reconcileOwnerVersions(projectId, { plugin_id: owner, binding_signature: owner }, answer);
    if (skipped) hostLog.warn("artifacts", "kept_versions_skipped", null, { project_id: projectId, plugin_id: owner, count: skipped });
  };
  for (const { plugin_uuid: owner } of producers) {
    answered.add(owner);
    reconcile(owner, ownerAnswer(home, projectId, owner) ?? { versions: [] });
  }
  for (const owner of artifacts.keptVersionOwners(projectId)) {
    if (answered.has(owner)) continue;
    // Out of the project, with its library still here: its data was kept. A library that is gone took its versions with it.
    reconcile(owner, ownerAnswer(home, projectId, owner) === null ? { versions: [] } : { unavailable: true, reason: "owner_unavailable" });
  }
  seen.set(artifacts, complete ? libraries : null);
}

/**
 * The same, for one version asked for by its UUID that is not in the index: it may have come from another device or with an object that
 * moved here. Only a change in the libraries can have brought it, so anything else costs a look at the files. Says whether it was refreshed.
 */
export function refreshMissedKeptVersion(home: string, projectId: string, artifacts: ArtifactsCommandApi): boolean {
  const libraries = librariesStamp(home, projectId);
  if (libraries === null || seen.get(artifacts) === libraries) return false;
  refreshKeptVersionIndex(home, projectId, artifacts);
  return true;
}

/** Every plugin library of the partition as its files are now; null when there is no such partition here. */
function librariesStamp(home: string, projectId: string): string | null {
  try {
    const directory = join(partitionPluginScope(home, projectId, ARTIFACTS_PLUGIN_ID, ARTIFACTS_PLUGIN_ID).root, PLUGIN_LIBRARIES_DIRECTORY);
    return JSON.stringify(readdirSync(directory).filter(name => name.endsWith(".db")).sort().map(name => databaseStamp(join(directory, name))));
  } catch { return null; }
}

/** All the versions an owner keeps in one partition; null when it has no library there. */
function ownerAnswer(home: string, projectId: string, pluginId: string): KeptVersionsAnswer | null {
  let file: string;
  try {
    const scope = partitionPluginScope(home, projectId, pluginId, pluginId);
    file = assertOwnPartitionFile(home, projectId, scope.assertOwnPath(scope.libraryPath()));
  } catch { return unreadable; }
  let stat: ReturnType<typeof lstatSync>;
  try { stat = lstatSync(file); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : unreadable; }
  if (stat.isSymbolicLink() || !stat.isFile()) return unreadable;
  let db: ReturnType<typeof openHomeSqliteFile>;
  try { db = openHomeSqliteFile(file, { readOnly: true, waitForLock: true }); } catch { return unreadable; }
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(FIXED_VERSIONS_TABLE)) return { versions: [] };
    const rows = fixedVersionRows(db as unknown as FixedVersionsDatabase), versions: PluginFixedVersion[] = [];
    for (let page = rows.page(null, PAGE); page.length; page = page.length < PAGE ? [] : rows.page(page.at(-1)!.version_uuid, PAGE)) versions.push(...page);
    return { versions };
  } catch { return unreadable; }
  finally { db.close(); }
}
