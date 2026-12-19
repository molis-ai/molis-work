import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { isFrozenRegisteredManifest, pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { HOST_CODE_OWNERS } from "./host-code-owners.js";
import { hasPackage, sameInstalledRelease, type InstalledRelease } from "./installed-release.js";

/** The query a framed stage document is asked for with; without it the page is a direct visit and opens the workbench. */
export const FRAME_PARAM = "frame", FRAME_VALUE = "workbench";
const FRAME_QUERY = FRAME_PARAM + "=" + FRAME_VALUE;

type Release = Omit<SurfaceInstallationRef, "scope">;

/** The installation the page was drawn for: its UUID-based install id and generation (decision 70: a package's digest is content, not identity). */
export function installedPageRelease({ install_id, installation_generation, manifest_digest }: Release): Readonly<Release> {
  return Object.freeze({ install_id, installation_generation, manifest_digest });
}

export { sameInstalledRelease };

export const installedStageIdentity = (scope: SurfaceInstallationRef["scope"], record: Release): SurfaceInstallationRef =>
  ({ scope, ...installedPageRelease(record) });

const STAGE_INSTALLATION = "installation";
export function installedStagePath(prefix: string, pluginId: string, installation: SurfaceInstallationRef, sideView?: string): string {
  return prefix + "/plugins/" + encodeURIComponent(pluginId) + "?" + FRAME_QUERY + "&" + STAGE_INSTALLATION + "=" + encodeURIComponent(JSON.stringify(installation))
    + (sideView === undefined ? "" : "&side=" + encodeURIComponent(sideView));
}

export function requestedStageInstallation(url: URL): SurfaceInstallationRef | undefined {
  const values = url.searchParams.getAll(STAGE_INSTALLATION);
  if (!values.length) return undefined;
  const invalid = () => new ActionError("actions.input_invalid", "Invalid stage installation reference", { text_key: "common.error.invalid" });
  if (values.length !== 1 || values[0]!.length > 1200 || url.searchParams.get(FRAME_PARAM) !== FRAME_VALUE) throw invalid();
  let value: unknown;
  try { value = JSON.parse(values[0]!); } catch { throw invalid(); }
  if (!isRecord(value) || Object.keys(value).some(key => !["scope", "install_id", "installation_generation", "manifest_digest"].includes(key))) throw invalid();
  const { scope, install_id, installation_generation, manifest_digest } = value;
  if ((scope !== "project" && scope !== "home") || !identityPart(install_id) || !identityPart(installation_generation)
    || !identityPart(manifest_digest)) throw invalid();
  return { scope, install_id, installation_generation, manifest_digest };
}
const identityPart = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;

export function assertStageInstallation(scope: SurfaceInstallationRef["scope"], record: PluginInstanceRecord | null | undefined,
  expected?: SurfaceInstallationRef): asserts record is PluginInstanceRecord {
  if (!record || record.state !== "running" || (expected && (expected.scope !== scope || !sameInstalledRelease(expected, record)))) {
    throw new ActionError("actions.provider_changed", "Original plugin installation changed", { text_key: "workbench.installed.error.reopen" });
  }
}

const frozenDigests = new WeakMap<PluginManifest, string>();
/** S-75: a row running a package on an id the Host owns, or on a UUID the release preinstalls whose listed package it is not, declares nothing. */
const ownedIdTaken = (record: Pick<PluginInstanceRecord, "plugin_id" | "manifest_digest"> & { readonly package_digest: string }): boolean =>
  HOST_CODE_OWNERS.ids.has(record.plugin_id) || HOST_CODE_OWNERS.preinstalled.has(record.plugin_id)
    && !HOST_CODE_OWNERS.preinstalled.matches(record.plugin_id, record.package_digest, record.manifest_digest);

/** S-75: whether a row runs a package on an id the Host owns, or on a UUID the release preinstalls whose listed package it is not. */
export const takesOwnedId = (record: Pick<PluginInstanceRecord, "plugin_id" | "manifest_digest" | "package_digest">): boolean =>
  hasPackage(record) && ownedIdTaken(record);

export function installedManifestMatches(record: Pick<PluginInstanceRecord, "plugin_id" | "manifest_digest"> & Partial<Pick<PluginInstanceRecord, "install_id" | "package_digest">>, manifest: PluginManifest | undefined): manifest is PluginManifest {
  if (!manifest || record.plugin_id !== manifest.plugin_uuid || record.install_id !== undefined && record.install_id !== record.plugin_id
    || hasPackage(record) && ownedIdTaken(record)) return false;
  const frozen = isFrozenRegisteredManifest(manifest);
  const digest = frozen && frozenDigests.get(manifest) || pluginManifestDigest(manifest);
  if (frozen) frozenDigests.set(manifest, digest);
  return record.manifest_digest === digest;
}

/** C-10/C-11: the manifest and activation must both belong to the specified installation. */
export function activationMatchesInstallation(record: Pick<PluginInstanceRecord, "plugin_id" | "install_id" | "installation_generation" | "manifest_digest">,
  source: { readonly manifest: PluginManifest; readonly activation: PluginStartContext }): boolean {
  return record.install_id === record.plugin_id && source.activation.plugin_id === record.plugin_id && source.activation.install_id === record.install_id
    && source.activation.installation_generation === record.installation_generation && installedManifestMatches(record, source.manifest);
}

export function runningInstallationMatches(record: PluginInstanceRecord,
  source: { readonly manifest: PluginManifest; readonly activation: PluginStartContext }): boolean {
  return record.state === "running" && activationMatchesInstallation(record, source);
}

/** The renderer must have the artifact of this exact installed release, even when its version string did not change. */
export function installedStageReleaseMatches(record: PluginInstanceRecord, release: InstalledRelease | undefined,
  activeManifest?: PluginManifest): release is InstalledRelease {
  return !!release && release.pluginId === record.plugin_id && release.digest === record.package_digest
    && installedManifestMatches(record, release.packaged.manifest ?? activeManifest);
}
