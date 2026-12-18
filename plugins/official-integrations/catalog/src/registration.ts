import type { PluginLocaleRead } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { CATALOG_CONNECTORS, catalogIntegrationManifest, githubIntegrationManifest, gmailIntegrationManifest, rssIntegrationManifest } from "./index.js";
import { providerLocales } from "./locale-files.js";
import { createPlugin } from "./plugin.js";
import { readLocaleFile } from "./provider-locale.js";

const manifests = [
  rssIntegrationManifest,
  githubIntegrationManifest,
  gmailIntegrationManifest,
  ...CATALOG_CONNECTORS.map(({ id }) => catalogIntegrationManifest(id)),
];

export const registration: readonly (PluginRegistration & { readLocale: PluginLocaleRead })[] = manifests.map(manifest => {
  const words = providerLocales[manifest.ui.locales!.text_prefix!] ?? {};
  return {
    manifest,
    create: () => createPlugin(manifest),
    package_name: "@molis-ai/molis-work-integration-catalog",
    factory_export: "createPlugin",
    readLocale: (path: string) => readLocaleFile(words, path),
  };
});
