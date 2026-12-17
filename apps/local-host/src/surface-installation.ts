import { AsyncLocalStorage } from "node:async_hooks";
import { ActionError, type ActionReference, type ActionRegistryPort } from "@molis-ai/molis-work-contracts/platform/actions";
import { declaresOnly, pluginErrors, type PluginInstanceRecord, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginManifestDigest, readInstalledManifest, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { presentationCatalog, validatePresentationDeclaration } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { fixtureDeclarationsFor } from "./home-side.js";
import { hasStoredPackage } from "./installed-release.js";
import { installedManifestMatches } from "./installed-stage-identity.js";
import { installedPluginEntries } from "./plugin-installation-directory.js";
import { shippedPartByManifestId, PLATFORM_PLUGIN_REGISTRATIONS } from "./plugin-registry.js";
import { PluginPackageStore } from "./plugin-package-store.js";

/** Composition-only read of the system registry. No caller, availability test, or plugin startup. */
export interface SurfaceInstallRegistry extends ActionRegistryPort {
  presentationSystemActions?(): readonly ActionReference[];
}

export interface SurfaceInstallCatalog {
  projectId: string | null;
  home?: string;
  db?: PluginRuntimeDatabase;
  registry?: SurfaceInstallRegistry;
}

const releaseIdentity = (manifest: PluginManifest) =>
  JSON.stringify([manifest.plugin_uuid, pluginManifestDigest(manifest)]);
const hasRelease = (manifest: PluginManifest, record: PluginInstanceRecord) => installedManifestMatches(record, manifest);

type ScopedCheck = { active: boolean; projectId: string | null; identity: string; system: readonly ActionReference[] };
const checks = new AsyncLocalStorage<ScopedCheck>();

async function scopedCheck<Result>(check: ScopedCheck, operation: () => Promise<Result>): Promise<Result> {
  try { return await checks.run(check, operation); }
  finally { check.active = false; }
}

/** What starts from a declaration in the scope: each partition's shipped instances and the Host's fixtures; nothing starts in the Home (113-4). */
function startingManifests(catalog: SurfaceInstallCatalog, scope: "home" | "project"): readonly PluginManifest[] {
  return [
    ...(scope === "project" ? PLATFORM_PLUGIN_REGISTRATIONS.map(entry => entry.manifest) : []),
    ...fixtureDeclarationsFor(catalog.home, scope).map(entry => entry.definition.manifest),
  ];
}

/** The kept package of a sandboxed installation, or `null` when it is not on disk; a package that is there but does not read refuses. */
function keptPackage(packages: PluginPackageStore | undefined, record: PluginInstanceRecord) {
  try {
    return packages?.load(record.plugin_id, record.package_digest);
  } catch (error) {
    if (error instanceof ActionError && error.code === "plugin.package_missing") return null;
    throw error;
  }
}

function installedActions(catalog: SurfaceInstallCatalog, candidate: PluginManifest, scope: "home" | "project", pending: Map<string, PluginManifest>): ActionReference[] {
  const db = catalog.db;
  if (!db) return [];
  const packages = catalog.home ? new PluginPackageStore(catalog.home) : undefined;
  return installedPluginEntries(db).flatMap(({ record, manifest }) => {
    const planned = pending.get(record.plugin_id);
    pending.delete(record.plugin_id);
    if (record.plugin_id === candidate.plugin_uuid) return [];
    const archived = manifest && hasRelease(manifest, record) ? manifest : readInstalledManifest(db, record);
    // A plugin of the Host's build runs over its record at the build's Manifest whatever release the record holds (followHostBuild,
    // docs/releases/POLICY.md §7), so its declared actions are the build's; a built-in release left by an earlier build is not refused.
    const storedPackage = hasStoredPackage(record);
    const followed = !storedPackage && shippedPartByManifestId(record.plugin_id) ? planned : undefined;
    const source = followed ?? (archived && hasRelease(archived, record) ? archived : planned && hasRelease(planned, record) ? planned : undefined);
    if (source && (declaresOnly(source) || source.actions?.length || !storedPackage)) {
      return (source.actions ?? []).filter(action => action.action.scope === scope);
    }
    // A retained installation may precede its declaration reader during restart, and a stored package may not be on disk.
    // Either contributes no provable actions; the complete catalog still refuses actual references to them, and its pending edition
    // was already removed above. A package that is there but does not read still refuses.
    if (!source && !storedPackage) return [];
    const kept = storedPackage && keptPackage(packages, record);
    if (kept === null) return [];
    if (!kept || !hasRelease(kept.packaged.manifest, record)) {
      throw pluginErrors.declaration_invalid(`Cannot read presentation declarations for plugin ${record.plugin_id}`, { key: "common.error.invalid" });
    }
    // A code package's actions are the ones its Manifest declares, as any plugin's.
    return (kept.packaged.manifest.actions ?? []).filter(action => action.action.scope === scope);
  });
}

/** Runtime and package confirmation ask the same complete declaration directory. */
export function assertSurfacePresentation(candidate: PluginManifest, catalog: SurfaceInstallCatalog) {
  if (candidate.presentation === undefined) return;
  const seen = checks.getStore();
  const current = seen?.active && seen.projectId === catalog.projectId && seen.identity === releaseIdentity(candidate) ? seen : undefined;
  const system = current ? current.system : catalog.registry?.presentationSystemActions?.() ?? [];
  const scope = catalog.projectId === null ? "home" : "project";
  const pending = new Map(startingManifests(catalog, scope).map(manifest => [manifest.plugin_uuid, manifest]));
  const installed = installedActions(catalog, candidate, scope, pending);
  pending.delete(candidate.plugin_uuid);
  const declared = [...pending.values()].flatMap(manifest => (manifest.actions ?? []).filter(action => action.action.scope === scope));
  const problems = validatePresentationDeclaration(candidate, presentationCatalog([...system, ...installed, ...declared, ...(candidate.actions ?? [])], true));
  if (problems.length) throw pluginErrors.declaration_invalid("Invalid installed presentation declarations", { key: "common.error.invalid" });
}

export function withSurfacePresentationCheck<Result>(candidate: PluginManifest, catalog: SurfaceInstallCatalog, operation: () => Promise<Result>): Promise<Result> {
  const system = catalog.registry?.presentationSystemActions?.() ?? [];
  return scopedCheck({ active: true, projectId: catalog.projectId, identity: releaseIdentity(candidate), system }, async () => {
    assertSurfacePresentation(candidate, catalog);
    return operation();
  });
}
