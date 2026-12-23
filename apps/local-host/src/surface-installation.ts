import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { ActionError, type ActionReference, type ActionRegistryPort, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { declaresOnly, pluginErrors, type PluginInstanceRecord, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiSlotDescriptor } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { pluginManifestDigest, readInstalledManifest, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { presentationCatalog, validatePresentationDeclaration } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { fixtureDeclarationsFor } from "./home-side.js";
import { hasPackage } from "./installed-release.js";
import { installedManifestMatches } from "./installed-stage-identity.js";
import { installedPluginEntries } from "./installed-stage-identity.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { PREINSTALLED_LIST } from "./preinstalled-packages.js";
import type { RenderedSurfaceSlot } from "./surface-home-http.js";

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
    ...(scope === "project" ? PREINSTALLED_LIST.map(entry => entry.manifest) : []),
    ...fixtureDeclarationsFor(catalog.home, scope).map(entry => entry.definition.manifest),
  ];
}

/** The kept package of a sandboxed installation, or `null` when it is not on disk; a package that is there but does not read refuses. */
function keptPackage(packages: PluginPackageStore | undefined, record: PluginInstanceRecord) {
  try {
    return packages?.installed(record);
  } catch (error) {
    if (error instanceof ActionError && (error.code === "plugin.package_missing" || error.code === "plugin.package_withdrawn")) return null;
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
    const packaged = hasPackage(record);
    const source = archived && hasRelease(archived, record) ? archived : planned && hasRelease(planned, record) ? planned : undefined;
    if (source && (declaresOnly(source) || source.actions?.length || !packaged)) {
      return (source.actions ?? []).filter(action => action.action.scope === scope);
    }
    if (!source && !packaged) return [];
    const kept = packaged && keptPackage(packages, record);
    if (kept === null) return [];
    if (!kept || !hasRelease(kept.packaged.manifest, record)) {
      throw pluginErrors.declaration_invalid(`Cannot read presentation declarations for plugin ${record.plugin_id}`, { key: "common.error.invalid" });
    }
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

export interface SurfaceSlotSource {
  readonly contribution_id: string;
  readonly surface: string;
  readonly target_slot_id: string;
  readonly producer: string;
  readonly slots: readonly UiSlotDescriptor[];
  readonly installation: SurfaceInstallationRef;
}

export interface SurfaceSlotRecord {
  readonly id: string;
  readonly pluginId: string;
  readonly source: SurfaceSlotSource;
  readonly slot: UiSlotDescriptor;
  readonly subjects: readonly ActionSubject[];
  readonly signal: AbortSignal;
  assertCurrent(): void;
  read?: AbortController;
  render?: RenderedSurfaceSlot;
}

const slotDenied = () => new ActionError("actions.forbidden", "Slot does not belong to this page", { text_key: "common.error.forbidden" });

export function pageSurfaceSlotState() {
  let lastMount = 0;
  const slots = new Map<string, { slot: SurfaceSlotRecord; lifetime: AbortController }>();
  const close = (id: string) => {
    const entry = slots.get(id);
    if (!entry) return;
    slots.delete(id);
    entry.lifetime.abort(slotDenied());
    entry.slot.read?.abort(slotDenied());
    entry.slot.render = undefined;
  };
  return {
    reserve(mount: number, pluginId: string, source: SurfaceSlotSource, slotId: string, subjects: readonly ActionSubject[], current: () => void) {
      current();
      const declared = source.slots.filter(slot => slot.slot_id === slotId && slot.accepts_forms?.length);
      if (mount <= lastMount || declared.length !== 1) throw slotDenied();
      lastMount = mount;
      const id = randomUUID(), lifetime = new AbortController();
      const slot: SurfaceSlotRecord = {
        id, pluginId, source, slot: declared[0]!, subjects, signal: lifetime.signal,
        assertCurrent() {
          current(); lifetime.signal.throwIfAborted();
          if (slots.get(id)?.slot !== slot) throw slotDenied();
        },
      };
      slots.set(id, { slot, lifetime });
      return slot;
    },
    require(id: string) {
      const slot = slots.get(id)?.slot;
      if (!slot) throw slotDenied();
      slot.assertCurrent();
      return slot;
    },
    close,
    dispose() { for (const id of slots.keys()) close(id); },
  };
}
