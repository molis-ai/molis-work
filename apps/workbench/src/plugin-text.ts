import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ManifestTextResolver } from "@molis-ai/molis-work-plugin-sdk/ui";

type CatalogTextScope = <T>(manifest: PluginManifest, draw: (resolve?: ManifestTextResolver) => T) => T;
let catalogTextScope: CatalogTextScope | undefined;

/** The host binds static, registered catalog contributions to their own packaged source. */
export function installCatalogTextScope(scope: CatalogTextScope): void {
  if (catalogTextScope && catalogTextScope !== scope) throw new Error("Workbench catalog text scope already installed");
  catalogTextScope = scope;
}

export function drawCatalogText<T>(manifest: PluginManifest, draw: (resolve?: ManifestTextResolver) => T): T {
  return catalogTextScope ? catalogTextScope(manifest, draw) : draw();
}
