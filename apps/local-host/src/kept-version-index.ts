import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ArtifactsCommandApi, KeptVersionsAnswer } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { PLUGIN_LIBRARIES_DIRECTORY } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { ARTIFACTS_PLUGIN_ID } from "@molis-ai/molis-work-module-artifacts";
import { FIXED_VERSIONS_TABLE, fixedVersionRows, openHomeSqliteFile, type FixedVersionsDatabase } from "@molis-ai/molis-work-storage";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { readPartitionReachSync } from "./partition-plugin-reach.js";
import { effectivePluginManifests, partitionReachesPlugin } from "./effective-plugin-manifests.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { assertOwnPartitionFile } from "./partition-plugin-scope.js";
import { partitionPluginScope } from "./partition-plugin-scope.js";
import { databaseStamp } from "./sync-status-revision.js";

const PAGE = 500;
const unreadable: KeptVersionsAnswer = { unavailable: true, reason: "owner_unreadable" };

/** Per open 成果库: the owners an index was last brought up to date from, and what their libraries looked like; no entry when one could not be read. */
const seen = new WeakMap<ArtifactsCommandApi, { readonly owners: readonly string[]; readonly libraries: string | null }>();

/**
 * Brings a project's 成果库 index of owner-kept versions in line with the owners (batch 111, publish-and-reference §2 "登记与重建"). The
 * record is the platform's own table in each owner's partition library, read here read-only and without running the owner. An owner that
 * produces 成果 in this project answers with all its versions; one that is no longer in the project (turned off, uninstalled with its data
 * kept) or whose library cannot be read answers that it is unavailable, so its versions stay listed as they were and nothing is dropped.
 * Only an owner that answered, or whose library is gone with its data, drops what it no longer has.
 */
export function refreshKeptVersionIndex(home: string, projectId: string, artifacts: ArtifactsCommandApi): void {
  const producers = effectivePluginManifests(projectId, home).filter(manifest => manifest.artifacts?.produces?.length && manifest.databases?.partition);
  const owners = [...new Set([...producers.map(manifest => manifest.plugin_uuid), ...artifacts.keptVersionOwners(projectId)])];
  const libraries = librariesStamp(home, projectId, owners);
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
  if (complete) seen.set(artifacts, { owners, libraries });
  else seen.delete(artifacts);
}

/**
 * The same, for one version asked for by its UUID that is not in the index, or is there as not readable. A missing one may have come from
 * another device or with an object that moved here, and only a change in an owner's library can have brought it, so anything else costs a
 * look at their files. Whether an unreadable one is back (`listed`) depends on its owner, which is asked. Says whether it was refreshed.
 */
export function refreshMissedKeptVersion(home: string, projectId: string, artifacts: ArtifactsCommandApi, miss: { readonly listed: boolean; readonly inTransaction: boolean }): boolean {
  const last = seen.get(artifacts), libraries = librariesStamp(home, projectId, last?.owners ?? []);
  if (libraries === null || !miss.listed && last?.libraries === libraries) return false;
  refreshKeptVersionIndex(home, projectId, artifacts);
  // What was just written goes if the transaction around this lookup is rolled back, so it is not remembered as done.
  if (miss.inTransaction) seen.delete(artifacts);
  return true;
}

/**
 * Whether one partition still holds this version as its own: its owner is in effect there and its library records it, or cannot be read just
 * now. A project that is gone, or where the plugin is turned off, holds nothing.
 */
export function keptVersionHeld(home: string, partitionId: string, owner: Pick<PluginManifest, "plugin_uuid" | "runtime">, versionUuid: string): boolean {
  const reach = readPartitionReachSync(home, partitionId);
  if (reach === null || reach && !partitionReachesPlugin(owner.plugin_uuid, owner, reach.reachable, reach.disabled)) return false;
  const answer = fromLibrary(home, partitionId, owner.plugin_uuid, rows => rows.get(versionUuid) !== null);
  return answer === "unreadable" || answer === true;
}

/** One version as its owner's library in this partition records it; null when that library does not have it. Throws when it cannot be read now. */
export function keptVersionIn(home: string, partitionId: string, pluginId: string, versionUuid: string): PluginFixedVersion | null {
  const answer = fromLibrary(home, partitionId, pluginId, rows => ({ version: rows.get(versionUuid) }));
  if (answer === "unreadable") throw new ActionError("actions.unavailable", "Fixed version library is unreadable", { text_key: "workbench.kept-version.error.unreadable" });
  return answer === null || answer === "empty" ? null : answer.version;
}

/** Marks the owner's own record withdrawn, once. A version its library no longer has needs nothing. */
export function withdrawKeptVersion(home: string, partitionId: string, pluginId: string, versionUuid: string, at: string): void {
  if (!keptVersionIn(home, partitionId, pluginId, versionUuid)) return;
  const scope = partitionPluginScope(home, partitionId, pluginId, pluginId);
  const db = openHomeSqliteFile(assertOwnPartitionFile(home, partitionId, scope.assertOwnPath(scope.libraryPath())), { waitForLock: true });
  try { db.prepare(`UPDATE ${FIXED_VERSIONS_TABLE} SET withdrawn_at = ? WHERE version_uuid = ? AND withdrawn_at IS NULL`).run(at, versionUuid); } finally { db.close(); }
}

/** The owners' libraries in this partition as their files are now, and which plugins have one at all; null when there is no such partition here. */
function librariesStamp(home: string, projectId: string, owners: readonly string[]): string | null {
  try {
    const directory = join(partitionPluginScope(home, projectId, ARTIFACTS_PLUGIN_ID, ARTIFACTS_PLUGIN_ID).root, PLUGIN_LIBRARIES_DIRECTORY);
    const names = readdirSync(directory).filter(name => name.endsWith(".db")).sort();
    return JSON.stringify([names, names.filter(name => owners.includes(name.slice(0, -".db".length))).map(name => databaseStamp(join(directory, name)))]);
  } catch { return null; }
}

/** All the versions an owner keeps in one partition; null when it has no library there. */
function ownerAnswer(home: string, projectId: string, pluginId: string): KeptVersionsAnswer | null {
  const answer = fromLibrary(home, projectId, pluginId, rows => {
    const versions: PluginFixedVersion[] = [];
    for (let page = rows.page(null, PAGE); page.length; page = page.length < PAGE ? [] : rows.page(page.at(-1)!.version_uuid, PAGE)) versions.push(...page);
    return versions;
  });
  return answer === "unreadable" ? unreadable : answer === null ? null : { versions: answer === "empty" ? [] : answer };
}

/** Reads an owner's records in one partition, read-only and without running it; null when it has no library there, `empty` when it keeps none. */
function fromLibrary<T>(home: string, projectId: string, pluginId: string, read: (rows: ReturnType<typeof fixedVersionRows>) => T): T | null | "empty" | "unreadable" {
  let file: string;
  try {
    const scope = partitionPluginScope(home, projectId, pluginId, pluginId);
    file = assertOwnPartitionFile(home, projectId, scope.assertOwnPath(scope.libraryPath()));
  } catch { return "unreadable"; }
  let stat: ReturnType<typeof lstatSync>;
  try { stat = lstatSync(file); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "unreadable"; }
  if (stat.isSymbolicLink() || !stat.isFile()) return "unreadable";
  let db: ReturnType<typeof openHomeSqliteFile>;
  try { db = openHomeSqliteFile(file, { readOnly: true, waitForLock: true }); } catch { return "unreadable"; }
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(FIXED_VERSIONS_TABLE)) return "empty";
    return read(fixedVersionRows(db as unknown as FixedVersionsDatabase));
  } catch { return "unreadable"; }
  finally { db.close(); }
}
