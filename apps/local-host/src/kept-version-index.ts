import { lstatSync } from "node:fs";
import type { ArtifactsCommandApi, KeptVersionsAnswer } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { FIXED_VERSIONS_TABLE, fixedVersionRows, openHomeSqliteFile, type FixedVersionsDatabase } from "@molis-ai/molis-work-storage";
import { assertOwnPartitionFile } from "./partition-platform-services.js";
import { partitionPluginScope } from "./partition-plugin-assembly.js";

const PAGE = 500;

/**
 * Brings a project's 成果库 index of owner-kept versions in line with the owners (batch 111, publish-and-reference §2 "登记与重建"). The
 * record is the platform's own table in each owner's partition library, read here read-only and without running the owner. An owner that
 * produces 成果 in this project answers with all its versions; one that is no longer in the project (turned off, uninstalled with its data
 * kept) or whose library cannot be read answers that it is unavailable, so its versions stay listed as they were and nothing is dropped.
 * Only an owner that answered drops what it no longer has.
 */
export function refreshKeptVersionIndex(input: {
  readonly home: string;
  readonly projectId: string;
  /** The plugins in effect in the project. */
  readonly manifests: readonly PluginManifest[];
  readonly artifacts: ArtifactsCommandApi;
}): void {
  const answered = new Set<string>();
  for (const manifest of input.manifests) {
    if (!(manifest.artifacts?.produces?.length) || !manifest.databases?.partition) continue;
    answered.add(manifest.plugin_uuid);
    input.artifacts.reconcileOwnerVersions(input.projectId, { plugin_id: manifest.plugin_uuid, binding_signature: manifest.plugin_uuid },
      ownerAnswer(input.home, input.projectId, manifest.plugin_uuid));
  }
  for (const owner of input.artifacts.keptVersionOwners(input.projectId)) {
    if (answered.has(owner)) continue;
    input.artifacts.reconcileOwnerVersions(input.projectId, { plugin_id: owner, binding_signature: owner }, { unavailable: true, reason: "owner_unavailable" });
  }
}

function ownerAnswer(home: string, projectId: string, pluginId: string): KeptVersionsAnswer {
  let file: string;
  try {
    const scope = partitionPluginScope(home, projectId, pluginId, pluginId);
    file = assertOwnPartitionFile(home, projectId, scope.assertOwnPath(scope.libraryPath()));
  } catch { return { unavailable: true, reason: "owner_unreadable" }; }
  let stat: ReturnType<typeof lstatSync>;
  try { stat = lstatSync(file); }
  // No library yet: the owner was never used here, so it keeps no version here.
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? { versions: [] } : { unavailable: true, reason: "owner_unreadable" }; }
  if (stat.isSymbolicLink() || !stat.isFile()) return { unavailable: true, reason: "owner_unreadable" };
  let db: ReturnType<typeof openHomeSqliteFile>;
  try { db = openHomeSqliteFile(file, { readOnly: true }); } catch { return { unavailable: true, reason: "owner_unreadable" }; }
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(FIXED_VERSIONS_TABLE)) return { versions: [] };
    const rows = fixedVersionRows(db as unknown as FixedVersionsDatabase), versions: PluginFixedVersion[] = [];
    for (let page = rows.page(null, PAGE); page.length; page = page.length < PAGE ? [] : rows.page(page.at(-1)!.version_uuid, PAGE)) versions.push(...page);
    return { versions };
  } catch { return { unavailable: true, reason: "owner_unreadable" }; }
  finally { db.close(); }
}

/** Whether the owner's library in one partition records this version; null when that library cannot be read now. */
export function keptVersionRecorded(home: string, partitionId: string, pluginId: string, versionUuid: string): boolean | null {
  const answer = ownerAnswer(home, partitionId, pluginId);
  return "unavailable" in answer ? null : answer.versions.some(version => version.version_uuid === versionUuid);
}
