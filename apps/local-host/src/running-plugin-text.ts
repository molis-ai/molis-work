import type { HostHomeParts } from "./project-host-ports.js";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginManifestDigest, type PluginHostLifecycle } from "@molis-ai/molis-work-plugin-runtime";
import { pluginTextReader, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import type { LocalProjectDatabase } from "./project-database.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { projectPluginPlatform, runningProjectPluginState } from "./project-plugin-state.js";
import type { ShelfPart } from "./shelf-part.js";

type Scope = {
  readonly supervisor: Pick<PluginHostLifecycle, "activeInstance">;
  readonly runtime: { get(id: string): PluginInstanceRecord };
};
/** A running release's Manifest and its own language files, read from the activation the page's words come from. */
export type RunningPluginText = { readonly manifest: PluginManifest; readonly reader: PluginTextReader | null };
/** Which release a word belongs to: the plugin, and the installation its record names. */
export type RunningRelease = { readonly plugin_id: string; readonly install_id?: string };

/**
 * One live release, checking the durable identity before using the activation's language files: the installation record is running
 * this very Manifest (generation, digest), and the release is the one asked for. Built-in, installed or made in
 * the studio alike: the words come from the running activation, as the plugin directory takes them.
 */
export function runningPluginText(platform: Scope | null | undefined, release: RunningRelease): RunningPluginText | null {
  const source = platform?.supervisor.activeInstance?.(release.plugin_id)?.source?.();
  if (!platform || !source) return null;
  const { activation, manifest } = source, record = platform.runtime.get(activation.install_id);
  if (release.install_id !== undefined && activation.install_id !== release.install_id) return null;
  if (record.state !== "running" || record.plugin_id !== release.plugin_id || manifest.plugin_uuid !== record.plugin_id
    || record.installation_generation !== activation.installation_generation
    || pluginManifestDigest(manifest) !== record.manifest_digest) return null;
  return { manifest, reader: pluginTextReader(activation) };
}

/** Shelf's running words when it is already started; strictly passive, never starts Shelf. */
function runningShelfText(shelf: ShelfPart | undefined, release: RunningRelease): RunningPluginText | null {
  if (!shelf || release.plugin_id !== shelf.manifest.plugin_uuid) return null;
  const source = shelf.lifecycle.activeInstance?.(release.plugin_id)?.source?.();
  if (!source) return null;
  const { activation, manifest } = source, record = shelf.installation(activation.install_id);
  if (!record || (release.install_id !== undefined && activation.install_id !== release.install_id)) return null;
  return { manifest, reader: pluginTextReader(activation) };
}

/** The running release behind a word in a project: its own Runtime, its installed plugins, then Shelf. */
export function runningPluginTextIn({ store, localHost, projectId }: {
  store: LocalProjectDatabase; localHost: HostHomeParts; projectId: string;
}): (release: RunningRelease) => Promise<RunningPluginText | null> {
  let state: ReturnType<typeof runningProjectPluginState> | undefined;
  return async release => {
    // Built-in and installed plugins run on the project's one platform (47-1 B); one with a library in each partition, on its own instance there.
    state ??= runningProjectPluginState(store, projectId);
    const current = await state;
    const found = runningPluginText(current && projectPluginPlatform(current, release.plugin_id), release);
    if (found) return found;
    return runningShelfText(localHost.shelf, release);
  };
}

/** Outside a project only Shelf runs in the Home. */
export function runningHomePluginText(localHost: Pick<MolisWorkLocalHost, "shelf">): (release: RunningRelease) => Promise<RunningPluginText | null> {
  return async release => runningShelfText(localHost.shelf, release);
}
