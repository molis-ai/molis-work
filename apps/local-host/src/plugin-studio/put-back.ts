import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { StudioDrafts } from "@molis-ai/molis-work-plugin-studio";
import { PluginPackageStore } from "../plugin-package-store.js";

/** The very package an installation runs, as the Studio still keeps it, and what it declares. */
export interface StudioPackage { readonly bundle: PluginPackageBundle; readonly manifest: PluginManifest }

/**
 * For an installation whose package cannot be read any more (batch 114-4): the person's own plugin has no file they could choose again, and the
 * Studio keeps the build it came from. Only the same package, whole, is one: anything else is as good as none.
 */
export async function studioPackageOf(home: string, record: Pick<PluginInstanceRecord, "plugin_id" | "package_digest">): Promise<StudioPackage | undefined> {
  if (!record.package_digest) return undefined;
  const bundle = await new StudioDrafts(home, () => partitionRoot(home, PERSONAL_SPACE_PROJECT_ID)).installedFrom(record.plugin_id, record.package_digest).catch(() => undefined);
  const manifest = bundle && new PluginPackageStore(home).declaredBy(record, bundle);
  return manifest && { bundle, manifest };
}

/** The package to put back where the installation's own cannot be read at all, and none where what is kept of it will do. */
export const packageToPutBack = async (home: string, record: PluginInstanceRecord): Promise<PluginPackageBundle | undefined> =>
  new PluginPackageStore(home).installedManifest(record) ? undefined : (await studioPackageOf(home, record))?.bundle;

/** What the package declares that one press puts back, without a file the person would have to find; undefined where there is no such press. */
export async function putsBack(home: string, record: PluginInstanceRecord): Promise<{ readonly manifest: PluginManifest; readonly in_studio: boolean } | undefined> {
  if (record.package_source === "release") return undefined;
  const own = new PluginPackageStore(home).installedManifest(record), manifest = own ?? (await studioPackageOf(home, record))?.manifest;
  return manifest && { manifest, in_studio: !own };
}
