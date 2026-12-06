/**
 * Builds every plugin this build ships into the code package format every plugin runs from (`PLUGIN_PACKAGE_FILES`, batch 113-5 ②): a
 * `manifest.json`, one self-contained `index.mjs` whose default export makes the plugin's definition (called once per running instance,
 * each with a definition and state of its own), and the language files its Manifest declares, under
 * `dist/builtin-plugins/<plugin UUID>/`. The ExtensionHost reads that directory as a code root, as it reads the Home's installed packages.
 *
 * The code is each plugin's own runtime entry (`<package>/runtime`): the server code alone, with its npm dependencies inside it. A
 * CommonJS dependency that asks for a Node built-in gets it from `process.getBuiltinModule`; nothing else is looked up at run time.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { pluginLocaleFilePaths } from "@molis-ai/molis-work-plugin-runtime";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const out = join(app, "dist", "builtin-plugins");

/** A Node built-in, for bundled CommonJS that asks for one; any other name is not there to be found. */
const BUILTINS = `const require = id => {
  const builtin = process.getBuiltinModule(id);
  if (builtin === undefined) throw new Error("A bundled plugin cannot load " + id);
  return builtin;
};`;

/** The package's own directory, found from its runtime entry. */
function packageDirectory(name) {
  let directory = dirname(fileURLToPath(import.meta.resolve(`${name}/runtime`)));
  for (;;) {
    try {
      if (JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).name === name) return directory;
    } catch { /* not this one */ }
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`No package directory for ${name}`);
    directory = parent;
  }
}

export async function buildBuiltinPlugins() {
  const { PLATFORM_PLUGIN_REGISTRATIONS } = await import(pathToFileURL(join(app, "dist", "plugin-registry.generated.js")).href);
  rmSync(out, { recursive: true, force: true });
  for (const registration of PLATFORM_PLUGIN_REGISTRATIONS) {
    if (!registration.project_runtime) continue;
    const { manifest } = registration, name = registration.project_runtime.package_name;
    const directory = join(out, manifest.plugin_uuid);
    mkdirSync(directory, { recursive: true });
    await build({
      stdin: { contents: `export { default } from ${JSON.stringify(`${name}/runtime`)};`, resolveDir: app, sourcefile: "entry.mjs", loader: "js" },
      bundle: true, format: "esm", platform: "node", target: "node24", charset: "utf8", outfile: join(directory, "index.mjs"),
      banner: { js: BUILTINS }, logLevel: "error",
    });
    writeFileSync(join(directory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const source = packageDirectory(name);
    for (const file of pluginLocaleFilePaths(manifest)) {
      mkdirSync(dirname(join(directory, file)), { recursive: true });
      writeFileSync(join(directory, file), readFileSync(join(source, file)));
    }
  }
}

if (import.meta.main) await buildBuiltinPlugins();
