/**
 * A test plugin built as a code package (`PLUGIN_PACKAGE_FILES`), the one format every plugin runs from (batch 113-5 ②): no test plugin
 * runs in the Host's process. The test writes the plugin's entry as ES module source (it may import the fixture modules beside this
 * file, the contracts and the SDK); this bundles it, with everything it imports, into `<home>/plugin-packages/<plugin UUID>/index.mjs`
 * beside its `manifest.json`, where the Home's ExtensionHost reads code.
 *
 * The plugin's code runs in its worker, not in the test: what the test wants to see of it, it reads through the plugin's actions, its
 * library, or the platform's records, never through a variable the plugin's code closes over.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";

const fixtures = dirname(fileURLToPath(import.meta.url));

/** A Node built-in, for bundled CommonJS that asks for one; the same banner the build gives the plugins it ships. */
const BUILTINS = `const require = id => {
  const builtin = process.getBuiltinModule(id);
  if (builtin === undefined) throw new Error("A bundled plugin cannot load " + id);
  return builtin;
};`;

export interface FixturePackage {
  /** The package's directory, under the Home's installed plugin packages. */
  readonly directory: string;
  /** Its `index.mjs`. */
  readonly entry: string;
  readonly manifest: PluginManifest;
}

/**
 * Bundle `source` (an ES module whose default export is the plugin's definition, or a function that makes one per instance) into a code
 * package for `manifest`, in the Home `home`. Relative imports in `source` resolve from `tests/fixtures/`.
 */
export async function writeFixturePackage(home: string, manifest: PluginManifest, source: string): Promise<FixturePackage> {
  const directory = join(home, "plugin-packages", manifest.plugin_uuid);
  await mkdir(directory, { recursive: true });
  const entry = join(directory, PLUGIN_PACKAGE_FILES.entry);
  await build({
    stdin: { contents: source, resolveDir: fixtures, sourcefile: "fixture-entry.ts", loader: "ts" },
    bundle: true, format: "esm", platform: "node", target: "node24", charset: "utf8", outfile: entry, banner: { js: BUILTINS }, logLevel: "error",
  });
  await writeFile(join(directory, PLUGIN_PACKAGE_FILES.manifest), `${JSON.stringify(manifest, null, 2)}\n`);
  return { directory, entry, manifest };
}
