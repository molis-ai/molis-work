import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { UiFileResult, UiLocalePack, UiProjectedLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { PLATFORM_PLUGIN_REGISTRATIONS } from "@molis-ai/molis-work-app-local-host";
import { builderManifest } from "@molis-ai/molis-work-plugin-studio";
import { parseLocalePack, platformTextOwner, pluginTextOwner, projectedLocalePack, type LocalePackOptions, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** The platform's own owners of words, keyed by the last segment of their names (`workbench`, `im-ui`, `system.shelf`). */
const PLATFORM_OWNERS = new Set(["workbench", "im-ui", "system.shelf"]);
const BUILT_IN = new Map<string, { readonly plugin_uuid: string; readonly ui?: unknown }>([
  ...PLATFORM_PLUGIN_REGISTRATIONS.map(entry => [entry.manifest.plugin_uuid, entry.manifest] as const),
  [builderManifest.plugin_uuid, builderManifest],
]);

/**
 * Whose words a shipped language file holds, read as the Host reads it (batch 113 W1-c2): from its owner's Manifest, never from the file.
 * A built-in's Manifest is its registration; a package's is the `manifest.json` or `pack-content.json` beside its `locales/`; an Integration
 * catalog provider, which has neither, is keyed by its connector id (`createCatalogIntegrationPlugin`'s `text_prefix`), the folder it is in.
 */
export function shippedTextOwner(owner: string, file: string): TextOwner {
  if (PLATFORM_OWNERS.has(owner)) return platformTextOwner(owner);
  const builtIn = BUILT_IN.get(owner);
  if (builtIn) return pluginTextOwner(builtIn);
  const folder = dirname(dirname(file));
  for (const name of ["manifest.json", "pack-content.json"]) {
    const path = join(folder, name);
    if (!existsSync(path)) continue;
    const manifest = JSON.parse(readFileSync(path, "utf8")) as { plugin_uuid: string; ui?: unknown };
    if (manifest.plugin_uuid === owner) return pluginTextOwner(manifest);
  }
  if (relative(ROOT, folder).startsWith(join("plugins", "official-integrations", "catalog", "providers"))) {
    return pluginTextOwner({ plugin_uuid: owner, ui: { locales: { text_prefix: folder.slice(folder.lastIndexOf("/") + 1) } } });
  }
  throw new Error(`no Manifest found for the owner ${owner} of ${file}`);
}

/** A language file the repository ships, parsed for its owner as the Host would. */
export function parseShippedLanguageFile(file: string | URL, options: Omit<LocalePackOptions, "owner"> = {}): UiFileResult<UiLocalePack> {
  const path = typeof file === "string" ? (file.startsWith("/") ? file : join(ROOT, file)) : fileURLToPath(file);
  const source = readFileSync(path, "utf8");
  const owner = (JSON.parse(source) as { owner?: unknown }).owner;
  if (typeof owner !== "string") throw new Error(`${path} names no owner`);
  return parseLocalePack(source, { file: options.file ?? path, ...options, owner: shippedTextOwner(owner, path) });
}

/**
 * A shipped language file as the Host projects it to a page (`projectedLocalePack`): with the prefix its owner's keys take, so
 * `installTextForTest` and `createTextReader` find its words by key as a page does.
 */
export function shippedPack(file: string | URL): UiProjectedLocalePack {
  const path = typeof file === "string" ? (file.startsWith("/") ? file : join(ROOT, file)) : fileURLToPath(file);
  const parsed = parseShippedLanguageFile(path);
  if (!parsed.ok) throw new Error(`${path} does not parse: ${JSON.stringify(parsed.problems)}`);
  return projectedLocalePack(parsed.value, shippedTextOwner(parsed.value.owner, path));
}
