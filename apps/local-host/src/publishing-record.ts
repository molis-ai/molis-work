import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ArtifactsCommandApi, KeptVersionsAnswer } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { PUSH_POINTER_PATTERN, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { PLUGIN_LIBRARIES_DIRECTORY } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { PushLocalRefDeclaration } from "@molis-ai/molis-work-contracts/platform/push-publication";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ARTIFACTS_PLUGIN_ID } from "@molis-ai/molis-work-module-artifacts";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { lineageIdOf, publishingTargets, type PublishingDatabase } from "@molis-ai/molis-work-service-placement";
import { FIXED_VERSIONS_TABLE, fixedVersionRows, openHomeSqliteFile, resolveHomeDirectory, type FixedVersionsDatabase } from "@molis-ai/molis-work-storage";
import { effectivePluginManifests, partitionReachesPlugin } from "./effective-plugin-manifests.js";
import { hostLog } from "./host-log.js";
import { assertOwnPartitionFile, partitionPluginScope, readPartitionReachSync } from "./partition-plugin-scope.js";
import { LocalProjectDatabase } from "./project-database-schema.js";
import { databaseStamp } from "./sync-owner-connections.js";

// ---- Partition publishing record & arrival notifications ----

function library(home: string, partitionId: string): LocalProjectDatabase {
  const path = partitionDatabasePath(home, partitionId);
  if (!existsSync(path)) throw new ActionError("placement.project_missing", "Published project missing locally", { text_key: "workbench.placement-actions.project-not-found" });
  return new LocalProjectDatabase(path, { existingOnly: true });
}

export function withPartitionLibrary<T>(home: string, partitionId: string, write: boolean, work: (db: PublishingDatabase) => T): T {
  const store = library(home, partitionId);
  try { return write ? store.db.transaction(() => work(store.db)).immediate() : work(store.db); } finally { store.close(); }
}

export const hasPersonalLibrary = (home: string) => existsSync(partitionDatabasePath(home, PERSONAL_SPACE_PROJECT_ID));

export function recordedPublishing(home: string, partitionId: string, assetUuid: string) {
  if (!hasPersonalLibrary(home)) return undefined;
  return withPartitionLibrary(home, PERSONAL_SPACE_PROJECT_ID, false, db => publishingTargets(db).get(partitionId, assetUuid));
}

const arrivals = new Map<string, Set<(partitionIds: readonly string[]) => void>>();
export function publishingArrived(home: string, partitionIds: readonly string[]): void { for (const heard of arrivals.get(resolveHomeDirectory(home)) ?? []) heard(partitionIds); }
export function onPublishingArrived(home: string, heard: (partitionIds: readonly string[]) => void): () => void {
  const key = resolveHomeDirectory(home), listeners = arrivals.get(key) ?? new Set();
  arrivals.set(key, listeners.add(heard));
  return () => { listeners.delete(heard); if (!listeners.size) arrivals.delete(key); };
}

// ---- Owner-kept version index reconciliation ----

const PAGE = 500;
const unreadable: KeptVersionsAnswer = { unavailable: true, reason: "owner_unreadable" };
const seen = new WeakMap<ArtifactsCommandApi, { readonly owners: readonly string[]; readonly libraries: string | null }>();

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
    reconcile(owner, ownerAnswer(home, projectId, owner) === null ? { versions: [] } : { unavailable: true, reason: "owner_unavailable" });
  }
  if (complete) seen.set(artifacts, { owners, libraries });
  else seen.delete(artifacts);
}

export function refreshMissedKeptVersion(home: string, projectId: string, artifacts: ArtifactsCommandApi, miss: { readonly listed: boolean; readonly inTransaction: boolean }): boolean {
  const last = seen.get(artifacts), libraries = librariesStamp(home, projectId, last?.owners ?? []);
  if (libraries === null || !miss.listed && last?.libraries === libraries) return false;
  refreshKeptVersionIndex(home, projectId, artifacts);
  if (miss.inTransaction) seen.delete(artifacts);
  return true;
}

export function keptVersionHeld(home: string, partitionId: string, owner: Pick<PluginManifest, "plugin_uuid" | "runtime">, versionUuid: string): boolean {
  const reach = readPartitionReachSync(home, partitionId);
  if (reach === null || reach && !partitionReachesPlugin(owner.plugin_uuid, owner, reach.reachable, reach.disabled)) return false;
  const answer = fromLibrary(home, partitionId, owner.plugin_uuid, rows => rows.get(versionUuid) !== null);
  return answer === "unreadable" || answer === true;
}

export function keptVersionIn(home: string, partitionId: string, pluginId: string, versionUuid: string): PluginFixedVersion | null {
  const answer = fromLibrary(home, partitionId, pluginId, rows => ({ version: rows.get(versionUuid) }));
  if (answer === "unreadable") throw new ActionError("actions.unavailable", "Fixed version library is unreadable", { text_key: "workbench.kept-version.error.unreadable" });
  return answer === null || answer === "empty" ? null : answer.version;
}

export function withdrawKeptVersion(home: string, partitionId: string, pluginId: string, versionUuid: string, at: string): void {
  if (!keptVersionIn(home, partitionId, pluginId, versionUuid)) return;
  const scope = partitionPluginScope(home, partitionId, pluginId, pluginId);
  const db = openHomeSqliteFile(assertOwnPartitionFile(home, partitionId, scope.assertOwnPath(scope.libraryPath())), { waitForLock: true });
  try { db.prepare(`UPDATE ${FIXED_VERSIONS_TABLE} SET withdrawn_at = ? WHERE version_uuid = ? AND withdrawn_at IS NULL`).run(at, versionUuid); } finally { db.close(); }
}

function librariesStamp(home: string, projectId: string, owners: readonly string[]): string | null {
  try {
    const directory = join(partitionPluginScope(home, projectId, ARTIFACTS_PLUGIN_ID, ARTIFACTS_PLUGIN_ID).root, PLUGIN_LIBRARIES_DIRECTORY);
    const names = readdirSync(directory).filter(name => name.endsWith(".db")).sort();
    return JSON.stringify([names, names.filter(name => owners.includes(name.slice(0, -".db".length))).map(name => databaseStamp(join(directory, name)))]);
  } catch { return null; }
}

function ownerAnswer(home: string, projectId: string, pluginId: string): KeptVersionsAnswer | null {
  const answer = fromLibrary(home, projectId, pluginId, rows => {
    const versions: PluginFixedVersion[] = [];
    for (let page = rows.page(null, PAGE); page.length; page = page.length < PAGE ? [] : rows.page(page.at(-1)!.version_uuid, PAGE)) versions.push(...page);
    return versions;
  });
  return answer === "unreadable" ? unreadable : answer === null ? null : { versions: answer === "empty" ? [] : answer };
}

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

// ---- Fixed-version local references & publisher lookup ----

export function publisherOf(manifests: readonly PluginManifest[], kind: string) {
  for (const { plugin_uuid, push, artifacts } of manifests) {
    const declared = push?.kinds.find(item => item.kind === kind);
    if (declared) return { plugin_uuid, preview_action: declared.preview_action, continue_action: declared.continue_action,
      compare_action: artifacts?.produces?.find(type => type.pin?.capability_id === declared.pin_action)?.compare?.capability_id ?? null };
  }
  return null;
}

interface Correspondence { path: string; subjects: ActionSubject[]; lineages: (string | null)[] }

const isActionSubject = (value: unknown): value is ActionSubject => isRecord(value) && Object.keys(value).length === 2
  && typeof value.kind === "string" && value.kind.length > 0 && typeof value.id === "string" && value.id.length > 0;

export function validCorrespondence(json: unknown): boolean {
  if (json === null) return true;
  if (typeof json !== "string") return false;
  try {
    const data: unknown = JSON.parse(json);
    return Array.isArray(data) && data.every(item => isRecord(item) && Object.keys(item).length === 3
      && typeof item.path === "string" && PUSH_POINTER_PATTERN.test(item.path)
      && Array.isArray(item.subjects) && item.subjects.every(isActionSubject)
      && Array.isArray(item.lineages) && item.lineages.length === item.subjects.length && item.lineages.every(id => id === null || isUuid(id)));
  } catch { return false; }
}

export const relatedLineages = (json: string) => (JSON.parse(json) as Correspondence[]).flatMap(entry => entry.lineages);

function at(value: unknown, [field, ...tail]: readonly string[], replace: (item: unknown) => unknown): unknown {
  if (!isRecord(value) || !Object.hasOwn(value, field!)) return value;
  const { [field!]: item, ...others } = value;
  const next = tail.length ? at(item, tail, replace) : replace(item);
  return next === undefined ? others : { ...others, [field!]: next };
}

export function portableContent(content: unknown, declarations: readonly PushLocalRefDeclaration[],
  owners: () => { spaceId: string; manifests: readonly PluginManifest[] }) {
  const mapping: Correspondence[] = [];
  let context: ReturnType<typeof owners> | undefined;
  const json = declarations.reduce((data, ref) => at(data, ref.path.slice(1).split("/"), items => {
    if (ref.on_push === "strip") return undefined;
    if (!Array.isArray(items) || !items.every(isActionSubject)) throw new ActionError("actions.input_invalid", "Expected related subjects at " + ref.path, { text_key: "common.error.invalid" });
    context ??= owners();
    const { spaceId, manifests } = context;
    const lineages = items.map(({ kind, id }) => {
      const owner = publisherOf(manifests, kind)?.plugin_uuid;
      return owner ? lineageIdOf(spaceId, { owner, kind, id }) : null;
    });
    mapping.push({ path: ref.path, subjects: items, lineages });
    return lineages;
  }), content);
  return { json, correspondence: mapping.length ? JSON.stringify(mapping) : null };
}
