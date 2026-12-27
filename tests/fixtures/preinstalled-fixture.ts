import { afterEach, beforeEach } from "node:test";
import type { PluginDefinition, PluginLifecycleReceipt, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginManifestDigest, PluginRuntime, preinstallConsents, type PluginConsentLedger, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { HOST_CODE_OWNERS, PREINSTALLED_LIST, pluginInstallRecords } from "@molis-ai/molis-work-app-local-host/testing";

type ListEntry = { manifest: PluginManifest; manifest_digest: string; readonly package_digest: string };
/**
 * The list entries a stand-in took the place of, and what they listed before: put back when the outermost running test ends (hooks
 * registered once here run around every test and subtest, so they count how deep the running tests are).
 */
const replaced = new Map<ListEntry, Pick<ListEntry, "manifest" | "manifest_digest">>();
let depth = 0;
beforeEach(() => { depth += 1; });
afterEach(() => {
  depth -= 1;
  if (depth > 0) return;
  for (const [entry, original] of replaced) Object.assign(entry, original);
  replaced.clear();
});

/**
 * A test's stand-in for a plugin the release preinstalls (129-6 ②). The Runtime asks only who a definition is: the package the release's
 * list names for its UUID (its bytes and its Manifest), run in the extension process. `preinstalled` marks the very definition object so
 * (its code still runs in this process, as the test wrote it), so whatever the test keyed by that object stays the same; a frozen one is
 * copied, so use what it answers. A stand-in whose Manifest is not the one listed is listed in its place for the rest of the test, as a
 * release that shipped it would list it (the list is read once per process): a later stand-in of the same UUID takes its place again, and
 * the list is put back as the release has it once the test ends. A release lists one package per UUID, so a test that moves a plugin onto
 * another Manifest lists the new one only when it is that release's turn.
 * A definition whose UUID the release does not preinstall is left as it is: it installs like any other plugin.
 */
export function preinstalled<Definition extends PluginDefinition>(definition: Definition): Definition {
  const listed = PREINSTALLED_LIST.find(entry => entry.plugin_uuid === definition.manifest.plugin_uuid) as ListEntry | undefined;
  if (!listed) return definition;
  const manifestDigest = pluginManifestDigest(definition.manifest);
  if (manifestDigest !== listed.manifest_digest) {
    if (!replaced.has(listed)) replaced.set(listed, { manifest: listed.manifest, manifest_digest: listed.manifest_digest });
    Object.assign(listed, { manifest: definition.manifest, manifest_digest: manifestDigest });
  }
  const marks = { execution: "sandbox", package_digest: listed.package_digest } as const;
  return Object.isExtensible(definition) ? Object.assign(definition, marks) : { ...definition, ...marks };
}

type Installs = { readonly runtime: { installPreinstalled(definition: PluginDefinition): PluginLifecycleReceipt } } | PluginRuntimeDatabase;

/**
 * The start entry of a preinstalled stand-in, as the Home's reconciliation leaves it (`ensurePreinstalled`): the definition marked
 * (`preinstalled`) and installed into the platform's install table (or the install database given) by `installPreinstalled`, with the
 * grants that installation holds, so the start replays it. A definition the release does not preinstall is started as given.
 */
export function preinstalledEntry(installs: Installs, given: PluginDefinition): { definition: PluginDefinition; grants?: string[] } {
  const definition = preinstalled(given);
  if (definition.package_digest === undefined || !PREINSTALLED_LIST.some(entry => entry.package_digest === definition.package_digest)) return { definition };
  const runtime = "runtime" in installs ? installs.runtime
    // A bare install table: presentations of the listed packages are checked when a Home reconciles them.
    : new PluginRuntime(pluginInstallRecords(installs), undefined, { owners: HOST_CODE_OWNERS, assertPresentation: () => {} });
  const { install } = runtime.installPreinstalled(definition);
  return { definition, grants: [...install.grants] };
}

/**
 * Test plugins that stand for preinstalled plugins under UUIDs the release's list does not name: the consents installing the application
 * would give each (`preinstallConsents`, recorded as `host_build`), with the given stand-ins counted among the listed sources, as if the
 * release listed them all. Their start entries are then ordinary ones.
 */
export function standInConsents(ledger: PluginConsentLedger, definitions: readonly PluginDefinition[]): { definition: PluginDefinition }[] {
  const ids = new Set(definitions.map(definition => definition.manifest.plugin_uuid));
  const listed = (pluginId: string) => ids.has(pluginId) || PREINSTALLED_LIST.some(entry => entry.plugin_uuid === pluginId);
  for (const definition of definitions) {
    const grants = preinstallConsents(definition.manifest, listed);
    if (grants.length) ledger.record({ plugin_id: definition.manifest.plugin_uuid, manifest_digest: pluginManifestDigest(definition.manifest), granted_by: "host_build", grants, at: new Date().toISOString() });
  }
  return definitions.map(definition => ({ definition }));
}
