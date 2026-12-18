import type { PluginLocaleRead } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { CATALOG_CONNECTORS, catalogIntegrationManifest, githubIntegrationManifest, gmailIntegrationManifest, rssIntegrationManifest } from "./index.js";
import { providerLocales } from "./locale-files.js";
import * as factories from "./plugin.js";
import { readLocaleFile } from "./provider-locale.js";

const manifests = [
  rssIntegrationManifest,
  githubIntegrationManifest,
  gmailIntegrationManifest,
  ...CATALOG_CONNECTORS.map(({ id }) => catalogIntegrationManifest(id)),
];

/** Each plugin's own factory in plugin.ts, named after its words' prefix (`google-calendar` → `createGoogleCalendarPlugin`). */
function factoryOf(manifest: PluginManifest) {
  const name = `create${manifest.ui.locales!.text_prefix!.replace(/(?:^|-)([a-z])/gu, (_, letter: string) => letter.toUpperCase())}Plugin`;
  const factory = (factories as Readonly<Record<string, (manifest: PluginManifest) => PluginDefinition>>)[name];
  if (typeof factory !== "function") throw new Error(`plugin.ts has no factory ${name} for ${manifest.plugin_uuid}`);
  return { name, factory };
}

export const registration: readonly (PluginRegistration & { readLocale: PluginLocaleRead })[] = manifests.map(manifest => {
  const { name, factory } = factoryOf(manifest);
  const words = providerLocales[manifest.ui.locales!.text_prefix!] ?? {};
  return {
    manifest,
    create: () => factory(manifest),
    package_name: "@molis-ai/molis-work-integration-catalog",
    factory_export: name,
    readLocale: (path: string) => readLocaleFile(words, path),
  };
});
