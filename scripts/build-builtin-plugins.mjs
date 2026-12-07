// Build-time bundler for all shipped built-in plugins (Batch 113 113-5 ②, SLIM-07 / C-10):
// bundles each built-in plugin's runtime factory (excluding workbench browser `client.ts`) into
// `apps/local-host/dist/builtin-plugins/<plugin_uuid>/index.mjs` plus static pre-start metadata in
// `meta.json` so every built-in runs in the same confined ExtensionHost process as installed plugins.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const outRoot = join(root, "apps/local-host/dist/builtin-plugins");

/** Node built-ins a confined ExtensionHost plugin source must never import (C-02/C-03/C-04/C-06/C-10). */
const FORBIDDEN_PLUGIN_MODULES = new Set([
  "fs", "node:fs", "fs/promises", "node:fs/promises",
  "sqlite", "node:sqlite",
  "child_process", "node:child_process",
  "net", "node:net", "http", "node:http", "https", "node:https", "http2", "node:http2",
  "dgram", "node:dgram", "tls", "node:tls", "dns", "node:dns", "dns/promises", "node:dns/promises",
  "worker_threads", "node:worker_threads", "cluster", "node:cluster", "inspector", "node:inspector",
]);
/** Node built-ins no dependency (even in node_modules) may pull into a built-in bundle. */
const FORBIDDEN_BUNDLE_MODULES = new Set([...FORBIDDEN_PLUGIN_MODULES].filter(name => !/^(node:)?fs(\/promises)?$/u.test(name)));

const SAFE_REQUIRE_BANNER = `function require(id) {
  const builtin = process.getBuiltinModule(id);
  if (builtin === undefined) throw new Error("Built-in plugin bundle cannot load " + id);
  return builtin;
}`;

async function writeIfChanged(file, content) {
  let previous = null;
  try { previous = await readFile(file, "utf8"); }
  catch (error) { if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error; }
  if (previous === content) return false;
  await writeFile(file, content, "utf8");
  return true;
}

async function pruneStaleEntries(directory, keep) {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (!keep.has(entry.name)) await rm(join(directory, entry.name), { recursive: true, force: true });
  }
}

const { registeredPackageDirectory } = await import(pathToFileURL(join(root, "apps/local-host/dist/registered-plugin-files.js")).href);

function runtimeEntryFor(packageName) {
  const pkgDir = registeredPackageDirectory(`${packageName}/registration`);
  const pluginFile = join(pkgDir, "dist/plugin.js");
  if (existsSync(pluginFile)) return { pkgDir, entry: "./dist/plugin.js" };
  const indexFile = join(pkgDir, "dist/index.js");
  if (existsSync(indexFile)) return { pkgDir, entry: "./dist/index.js" };
  throw new Error(`${packageName}: missing dist/plugin.js and dist/index.js; build workspace packages first`);
}

const { PLATFORM_PLUGIN_REGISTRATIONS } = await import(pathToFileURL(join(root, "apps/local-host/dist/plugin-registry.generated.js")).href);
await mkdir(outRoot, { recursive: true });

const keep = new Set();
let builtCount = 0;
let unchangedCount = 0;

for (const registration of PLATFORM_PLUGIN_REGISTRATIONS) {
  if (!registration.project_runtime) continue;
  const { manifest, project_runtime } = registration;
  const uuid = manifest.plugin_uuid;
  keep.add(uuid);

  const { pkgDir, entry } = runtimeEntryFor(project_runtime.package_name);
  const stdinSource = `import { ${project_runtime.factory_export} as __createBuiltinPlugin } from ${JSON.stringify(entry)};\nexport default __createBuiltinPlugin();\n`;

  const result = await build({
    stdin: {
      contents: stdinSource,
      resolveDir: pkgDir,
      sourcefile: "builtin-plugin-entry.mjs",
      loader: "js",
    },
    absWorkingDir: pkgDir,
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "node",
    packages: "bundle",
    target: "node24",
    charset: "utf8",
    banner: { js: SAFE_REQUIRE_BANNER },
  });

  const code = result.outputFiles[0]?.text;
  if (!code) throw new Error(`${project_runtime.package_name}: esbuild produced empty bundle`);

  const forbiddenBundle = [...new Set(Object.values(result.metafile.outputs)
    .flatMap(out => out.imports.filter(item => item.external).map(item => item.path))
    .filter(specifier => FORBIDDEN_BUNDLE_MODULES.has(specifier)))].sort();
  if (forbiddenBundle.length > 0) {
    throw new Error(`${project_runtime.package_name} (${uuid}): built-in runtime bundle imports forbidden Host module(s): ${forbiddenBundle.join(", ")}`);
  }
  for (const [inputPath, info] of Object.entries(result.metafile.inputs)) {
    if (inputPath.includes("node_modules/")) continue;
    const bad = [...new Set(info.imports.map(item => item.path).filter(specifier => FORBIDDEN_PLUGIN_MODULES.has(specifier)))].sort();
    if (bad.length > 0) {
      throw new Error(`${project_runtime.package_name} (${uuid}): workspace module ${inputPath} imports forbidden Host module(s): ${bad.join(", ")}`);
    }
  }

  const definition = project_runtime.create();
  const entrySha256 = createHash("sha256").update(code, "utf8").digest("hex");
  const meta = {
    plugin_uuid: uuid,
    entry_sha256: entrySha256,
    has_partition_sync: typeof definition.partitionSync === "function",
    has_health: typeof definition.health === "function",
    has_event_types: Array.isArray(definition.event_types) && definition.event_types.length > 0,
    ...(definition.agent_prompts !== undefined ? { agent_prompts: definition.agent_prompts } : {}),
    ...(definition.agent_prompt_names !== undefined ? { agent_prompt_names: definition.agent_prompt_names } : {}),
    ...(definition.agent_skills !== undefined ? { agent_skills: definition.agent_skills } : {}),
    ...(definition.instructions !== undefined ? { instructions: definition.instructions } : {}),
    ...(definition.methods !== undefined ? { methods: definition.methods } : {}),
  };

  const pluginDir = join(outRoot, uuid);
  await mkdir(pluginDir, { recursive: true });
  const changedCode = await writeIfChanged(join(pluginDir, "index.mjs"), code);
  const changedMeta = await writeIfChanged(join(pluginDir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  if (changedCode || changedMeta) builtCount += 1;
  else unchangedCount += 1;
}

await pruneStaleEntries(outRoot, keep);
process.stdout.write(`builtin plugins: ${keep.size} ready (${builtCount} updated, ${unchangedCount} unchanged) -> ${outRoot}\n`);
