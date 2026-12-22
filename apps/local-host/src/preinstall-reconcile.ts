/**
 * The release's preinstalled packages in an install table (129-6 ②): a Home's, or a standalone library's own. The list
 * (`preinstalled-packages.ts`) is read once per process and reconciled once per install table, synchronously, by the process that holds
 * it, before any of its partitions opens; nothing reconciles again while it runs (an update is seen by the next launch). Every plugin then
 * starts the one way: from its installation row and the package that row names (`installedPackage`).
 *
 * For each listed package: a UUID with no row is installed; a row the person uninstalled stays uninstalled; a row already running this
 * package is left unless its default consents still need recording. A row with other content moves to this package, keeping its data and its
 * installation; a row of a listed UUID that no release's list installed (no `package_source: "release"`) was someone else's package before
 * this release shipped the UUID, and is left alone (it fails to start, `plugin.id_namespace_conflict`). A row a release's list installed
 * whose package this release no longer lists is withdrawn: it does not run, its data stays, and the person is told once for the release
 * (`plugin.package_withdrawn`). Each package is applied on its own, so one that fails leaves the others installed.
 */
import { createHash } from "node:crypto";
import type { PluginDefinition, PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PluginRuntime, readInstalledManifest, type PluginConsentLedger, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { raisePluginWithdrawnNotices } from "./assistant/assistant-connection-notices.js";
import { HOST_CODE_OWNERS } from "./host-code-owners.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { pluginChanged } from "./partition-plugin-scope.js";
import { directoryWordResolver, installationText } from "./ui-text-provider.js";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { PREINSTALLED_LIST, type PreinstalledDeclaration } from "./preinstalled-packages.js";
import { assertSurfacePresentation, type SurfaceInstallRegistry } from "./surface-installation.js";
import { dropHomeTable, existingHomeTable, homeSlot, homeTable } from "./home-tables.js";

/** What reconciling one listed package (or one withdrawn row) does. */
export type PreinstallStep =
  | { readonly kind: "install"; readonly entry: PreinstalledDeclaration }
  | { readonly kind: "replace" | "same" | "uninstalled" | "conflict"; readonly entry: PreinstalledDeclaration; readonly record: PluginInstanceRecord }
  | { readonly kind: "withdrawn"; readonly record: PluginInstanceRecord };

/**
 * What reconciling `list` with an install table's `records` does, worked out from them alone: each row's recorded `package_source` says
 * whether a release's list installed it, and the list's `manifest_digest` (computed by the build) whether it runs the listed Manifest.
 */
export function preinstallPlan(list: readonly PreinstalledDeclaration[], records: readonly PluginInstanceRecord[]): PreinstallStep[] {
  const rows = new Map(records.filter(record => record.install_id === record.plugin_id).map(record => [record.plugin_id, record]));
  const steps: PreinstallStep[] = list.map(entry => {
    const record = rows.get(entry.plugin_uuid);
    if (!record) return { kind: "install", entry };
    if (record.state === "uninstalled") return { kind: "uninstalled", entry, record };
    if (record.package_source !== "release") return { kind: "conflict", entry, record };
    if (record.package_digest === entry.package_digest && record.manifest_digest === entry.manifest_digest) return { kind: "same", entry, record };
    return { kind: "replace", entry, record };
  });
  const listed = new Set(list.map(entry => entry.plugin_uuid));
  for (const record of rows.values()) {
    if (listed.has(record.plugin_id) || record.state === "uninstalled" || !record.package_digest || record.package_source !== "release") continue;
    steps.push({ kind: "withdrawn", record });
  }
  return steps;
}

/** The install table to reconcile, and what its installs record and are checked against. */
export interface PreinstallTarget {
  /** One key per install table, so it is reconciled once per process: a Home's real path, or a standalone library's install store. */
  readonly key: string | object;
  readonly db: PluginRuntimeDatabase;
  /** The Home the table is in; none for a standalone library, which keeps no packages and records no consents. */
  readonly home?: string;
  readonly consents?: PluginConsentLedger;
  /** The Host's action registry, for the system actions a presentation may name (checked at Home scope, `assertSurfacePresentation`). */
  readonly registry?: SurfaceInstallRegistry;
}

/** A listed package as the Runtime installs it: its Manifest, digest and boundary. Reconciling starts nothing. */
const listedDefinition = (entry: PreinstalledDeclaration): PluginDefinition => ({
  manifest: entry.manifest, execution: "sandbox", package_digest: entry.package_digest,
  start: () => { throw pluginErrors.state_invalid("Reconciling a preinstalled package starts nothing", { key: "common.error.invalid" }); },
});

/** The release, as the list names its packages: a withdrawn plugin is told once for each release that leaves it out. */
const RELEASE = createHash("sha256").update(PREINSTALLED_LIST.map(entry => `${entry.plugin_uuid}:${entry.package_digest}`).sort().join("\n")).digest("hex").slice(0, 16);

const reconciled = homeSlot("preinstall-reconciled", () => true), reconciledStores = new WeakSet<object>();
const done = (key: string | object) => typeof key === "string" ? existingHomeTable(key, reconciled) !== undefined : reconciledStores.has(key);

/**
 * Reconciles the release's preinstalled packages into an install table, once per process for each table (`PreinstallTarget.key`). A
 * replacement marks the installation's libraries in every partition first and has them read again afterwards, as any replacement does.
 */
export function ensurePreinstalled(target: PreinstallTarget, changed?: { marked(installId: string): void; changed(installId: string): void }): void {
  if (done(target.key)) return;
  const records = pluginInstallRecords(target.db), { home } = target;
  const steps = preinstallPlan(PREINSTALLED_LIST, records.list());
  if (typeof target.key === "string") homeTable(target.key, reconciled); else reconciledStores.add(target.key);
  // Nothing is admitted to the Host's process: a listed package runs in the extension process only.
  const runtime = new PluginRuntime(records, undefined, {
    owners: HOST_CODE_OWNERS, inProcess: { admit: new Set() }, ...(target.consents ? { consents: target.consents } : {}),
    assertPresentation: manifest => assertSurfacePresentation(manifest, { db: target.db, ...(home ? { home } : {}), projectId: null, ...(target.registry ? { registry: target.registry } : {}) }),
  });
  const withdrawn: { plugin_id: string; plugin: string }[] = [];
  let wrote = false;
  for (const step of steps) {
    const pluginId = step.kind === "withdrawn" ? step.record.plugin_id : step.entry.plugin_uuid;
    try {
      if (step.kind === "install" || (step.kind === "same" && target.consents && step.record.pending_preinstall_consents)) {
        runtime.installPreinstalled(listedDefinition(step.entry));
        wrote = true;
      } else if (step.kind === "replace") {
        changed?.marked(step.record.install_id);
        runtime.installPreinstalled(listedDefinition(step.entry));
        wrote = true;
        changed?.changed(step.record.install_id);
      } else if (step.kind === "conflict") hostLog.warn("plugins", "preinstalled_uuid_taken", undefined, { plugin_id: pluginId });
      else if (step.kind === "withdrawn") {
        // The `{plugin}` slot: the plugin's own name, from the Manifest it was installed with, in its words where they can still be read.
        const manifest = readInstalledManifest(target.db, step.record);
        withdrawn.push({ plugin_id: pluginId, plugin: manifest ? pluginNameWords(manifest, directoryWordResolver(home ? installationText(step.record, home) : null)).name : pluginId });
      }
    } catch (error) {
      hostLog.warn("plugins", "preinstall_failed", error, { plugin_id: pluginId, step: step.kind });
    }
  }
  // The Home's declarations are read again once, after every package is in, not once per row.
  if (home && wrote) pluginChanged(home);
  if (home) raisePluginWithdrawnNotices(home, RELEASE, withdrawn);
}

/** Forgets that a Home's table was reconciled once its Host closes: a Home opened again (a test's, a restore's) is reconciled afresh. */
export function forgetPreinstalled(key: string): void {
  dropHomeTable(key, reconciled);
}
