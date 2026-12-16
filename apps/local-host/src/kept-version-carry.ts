import { existsSync, lstatSync } from "node:fs";
import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { publishedVersionUuids as readPublishedVersionUuids } from "@molis-ai/molis-work-service-placement";
import { FIXED_VERSIONS_TABLE, fixedVersionRows, openAssetBlobStore, openHomeSqliteFile, type FixedVersionsDatabase } from "@molis-ai/molis-work-storage";
import { assertOwnPartitionFile } from "./partition-platform-services.js";
import { partitionPluginScope } from "./partition-plugin-assembly.js";
import { hasPersonalLibrary, withPartitionLibrary } from "./publishing-record.js";

/**
 * A moved object takes the versions its owner keeps along (batch 111, contract-identity-design §11.3.8): their records go from the owner's
 * library where the object was to its library where it is now, and their bytes count as that partition's, for who may read them and for
 * that partition's deletion. Run once the object is only at `to`. Each step can be asked again: records already there are kept, bytes
 * already counted there are left, and records left behind by a cut are removed on the next call. The 成果库 of each project picks the change
 * up when it next rebuilds its index. Says whether there was anything to carry.
 */
export function carryKeptVersions(home: string, object: { readonly kind: string; readonly id: string }, ownerPluginId: string, from: string, to: string): boolean {
  if (from === to) return false;
  const source = libraryFile(home, from, ownerPluginId);
  if (!source) return false;
  const sourceDb = openHomeSqliteFile(source, { waitForLock: true });
  try {
    if (!hasTable(sourceDb)) return false;
    const versions = fixedVersionRows(sourceDb as unknown as FixedVersionsDatabase).list(object.kind, object.id);
    if (!versions.length) return false;
    // Published versions stay anchored to the personal space (asset_blobs.partition_id = "personal") so moving the original
    // into a project — and later deleting that project — never breaks or destroys valid published references in other projects.
    const published = from === PERSONAL_SPACE_PROJECT_ID ? publishedVersionUuids(home, versions.map(version => version.version_uuid)) : new Set<string>();
    const carry = versions.filter(version => !published.has(version.version_uuid));
    if (!carry.length) return false;
    const target = libraryFile(home, to, ownerPluginId);
    // The owner put the object there, so its library there exists; one that does not leaves the versions where they are, for the next call.
    if (!target) throw new ActionError("placement.target_unavailable", "Target project has no library for this plugin", { text_key: "workbench.kept-version.error.target-unavailable" });
    const targetDb = openHomeSqliteFile(target, { waitForLock: true });
    try {
      if (!hasTable(targetDb)) throw new ActionError("placement.target_unavailable", "Target library does not support fixed versions", { text_key: "workbench.kept-version.error.target-unavailable" });
      const rows = fixedVersionRows(targetDb as unknown as FixedVersionsDatabase);
      targetDb.exec("BEGIN IMMEDIATE");
      try {
        for (const version of carry) if (!rows.get(version.version_uuid)) rows.insert({ ...version, local_refs_json: null });
        // One pinned there before these arrived took a number they already had.
        rows.renumber(object.kind, object.id);
        targetDb.exec("COMMIT");
      } catch (error) { targetDb.exec("ROLLBACK"); throw error; }
    } finally { targetDb.close(); }
    openAssetBlobStore(home).relocate(ownerPluginId, carry.map(version => version.version_uuid), to);
    sourceDb.exec("BEGIN IMMEDIATE");
    try {
      const remove = sourceDb.prepare(`DELETE FROM ${FIXED_VERSIONS_TABLE} WHERE version_uuid = ?`);
      for (const version of carry) remove.run(version.version_uuid);
      sourceDb.exec("COMMIT");
    } catch (error) { sourceDb.exec("ROLLBACK"); throw error; }
    return true;
  } finally { sourceDb.close(); }
}

function libraryFile(home: string, partitionId: string, pluginId: string): string | null {
  const scope = partitionPluginScope(home, partitionId, pluginId, pluginId);
  const file = assertOwnPartitionFile(home, partitionId, scope.assertOwnPath(scope.libraryPath()));
  if (!existsSync(file)) return null;
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new ActionError("actions.forbidden", "Plugin library is not a regular file", { text_key: "common.error.forbidden" });
  return file;
}

function hasTable(db: ReturnType<typeof openHomeSqliteFile>): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(FIXED_VERSIONS_TABLE));
}

function publishedVersionUuids(home: string, versionUuids: readonly string[]): Set<string> {
  if (!versionUuids.length || !hasPersonalLibrary(home)) return new Set();
  return withPartitionLibrary(home, PERSONAL_SPACE_PROJECT_ID, false, db => readPublishedVersionUuids(db, versionUuids));
}
