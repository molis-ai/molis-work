// Build-time bundler for all shipped built-in plugins (Batch 113 113-5 ②, SLIM-07 / C-10):
// bundles each built-in plugin's runtime factory (excluding workbench browser `client.ts`) into
// `apps/local-host/dist/builtin-plugins/<plugin_uuid>/index.mjs` plus static pre-start metadata in
// `meta.json` so every built-in runs in the same confined ExtensionHost process as installed plugins.
import { build } from "esbuild";
import { checkCatalogActionSchemas } from "@molis-ai/molis-work-kernel";
import { manifestSvgIconPaths, svgIconToDataUri } from "@molis-ai/molis-work-plugin-sdk";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WORKSPACE_PACKAGES } from "./workspace-packages.mjs";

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

const { registeredPluginLocaleFiles } = await import(pathToFileURL(join(root, "apps/local-host/dist/registered-plugin-files.js")).href);

await mkdir(outRoot, { recursive: true });

const hostPackage = JSON.parse(await readFile(join(root, "apps/local-host/package.json"), "utf8"));
const catalog = [];
const keep = new Set(["catalog.json", "shared", "locales"]);
const localeFiles = new Set();
await mkdir(join(outRoot, "locales"), { recursive: true });
const chunks = new Set();
await mkdir(join(outRoot, "shared"), { recursive: true });
let builtCount = 0;
let unchangedCount = 0;

// A package may ship several plugins. Give each a separate entry and share only code from the same package.
const packages = WORKSPACE_PACKAGES.filter(pkg => pkg.kind === "plugin").sort((a, b) => a.path < b.path ? -1 : 1);
for (const { path, name } of packages) {
  const pkgDir = join(root, path);
  const { registration, workbench } = await import(`${name}/registration`);
  const entries = Array.isArray(registration) ? registration : [registration];
  const result = await build({
    entryPoints: entries.map(({ manifest }, index) => ({ in: `plugin:${index}`, out: `${manifest.plugin_uuid}/index` })),
    plugins: [{
      name: "plugin-entry",
      setup(api) {
        api.onResolve({ filter: /^plugin:/ }, args => ({ path: args.path.slice("plugin:".length), namespace: "plugin" }));
        api.onLoad({ filter: /.*/, namespace: "plugin" }, args => {
          const { factory_export, manifest } = entries[args.path];
          const input = Array.isArray(registration) ? JSON.stringify(manifest) : "";
          return { resolveDir: pkgDir, contents: `import { ${factory_export} as create } from "./dist/plugin.js";\nexport default create(${input});\n` };
        });
      },
    }],
    outdir: outRoot,
    outExtension: { ".js": ".mjs" },
    splitting: true,
    chunkNames: "shared/[hash]",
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

  const forbiddenBundle = [...new Set(Object.values(result.metafile.outputs)
    .flatMap(out => out.imports.filter(item => item.external).map(item => item.path))
    .filter(specifier => FORBIDDEN_BUNDLE_MODULES.has(specifier)))].sort();
  if (forbiddenBundle.length > 0) {
    throw new Error(`${name}: built-in runtime bundle imports forbidden Host module(s): ${forbiddenBundle.join(", ")}`);
  }
  for (const [inputPath, info] of Object.entries(result.metafile.inputs)) {
    if (inputPath.includes("node_modules/")) continue;
    const bad = [...new Set(info.imports.map(item => item.path).filter(specifier => FORBIDDEN_PLUGIN_MODULES.has(specifier)))].sort();
    if (bad.length > 0) {
      throw new Error(`${name}: workspace module ${inputPath} imports forbidden Host module(s): ${bad.join(", ")}`);
    }
  }

  const outputs = new Map(result.outputFiles.map(file => [file.path, file.text]));
  for (const [file, code] of outputs) {
    if (dirname(file) !== join(outRoot, "shared")) continue;
    chunks.add(basename(file));
    await writeIfChanged(file, code);
  }
  for (const { manifest, create, readLocale } of entries) {
    const code = outputs.get(join(outRoot, manifest.plugin_uuid, "index.mjs"));
    if (!code) throw new Error(`${name}: esbuild produced empty bundle`);
    await writePlugin(name, create(), code, readLocale ?? registeredPluginLocaleFiles(name, manifest), pkgDir, workbench);
  }
}

async function writePlugin(package_name, definition, code, readLocale, pkgDir, workbench) {
  const { manifest } = definition;
  const uuid = manifest.plugin_uuid;
  if (keep.has(uuid)) throw new Error(`${package_name}: duplicate plugin_uuid ${uuid}`);
  keep.add(uuid);
  const localeDigests = {};
  for (const lang of manifest.ui.locales?.available ?? []) {
    const path = `locales/${lang}.json`;
    const text = readLocale(path);
    if (text === null) throw new Error(`${package_name}: missing ${path}`);
    const digest = createHash("sha256").update(text).digest("hex");
    localeDigests[path] = digest;
    localeFiles.add(digest + ".json");
    await writeIfChanged(join(outRoot, "locales", digest + ".json"), text);
  }
  const iconDataUris = {};
  for (const path of manifestSvgIconPaths(manifest)) {
    const uri = svgIconToDataUri(await readFile(join(pkgDir, path), "utf8"));
    if (!uri) throw new Error(`${package_name}: invalid SVG icon ${path}`);
    iconDataUris[path] = uri;
  }
  for (const service of manifest.connection_services ?? []) for (const method of service.auth.methods) {
    // C-06: these launch declarations are the programs available at install, all pinned by the Host.
    if (method.stdio && !/^\d+\.\d+\.\d+$/u.test(hostPackage.dependencies[method.stdio.package] ?? "")) {
      throw new Error(`${package_name}: the Host must pin ${method.stdio.package} before it can run via stdio`);
    }
  }
  const checkedSchemas = checkCatalogActionSchemas(JSON.parse(JSON.stringify(manifest.actions ?? [])));
  catalog.push({ package_name, manifest, checkedSchemas, localeDigests, iconDataUris, workbench: workbench && {
    contributions: workbench.contributions.map(({ descriptor }) => ({ descriptor })),
    hasClient: Boolean(workbench.clientFactory), clientMounts: workbench.clientMounts,
  } });
  const entrySha256 = createHash("sha256").update(code, "utf8").digest("hex");
  const meta = {
    plugin_uuid: uuid,
    entry_sha256: entrySha256,
    has_health: typeof definition.health === "function",
    has_event_types: Array.isArray(definition.event_types) && definition.event_types.length > 0,
    ...(definition.prompt_bodies !== undefined ? { prompt_bodies: definition.prompt_bodies } : {}),
    ...(definition.agent_skills !== undefined ? { agent_skills: definition.agent_skills } : {}),
    ...(definition.methods !== undefined ? { methods: definition.methods } : {}),
  };

  const pluginDir = join(outRoot, uuid);
  await mkdir(pluginDir, { recursive: true });
  const changedCode = await writeIfChanged(join(pluginDir, "index.mjs"), code);
  const changedMeta = await writeIfChanged(join(pluginDir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  if (changedCode || changedMeta) builtCount += 1;
  else unchangedCount += 1;
}

await writeIfChanged(join(outRoot, "catalog.json"), `${JSON.stringify(catalog)}\n`);
await pruneStaleEntries(join(outRoot, "shared"), chunks);
await pruneStaleEntries(join(outRoot, "locales"), localeFiles);
await pruneStaleEntries(outRoot, keep);
process.stdout.write(`builtin plugins: ${catalog.length} ready (${builtCount} updated, ${unchangedCount} unchanged) -> ${outRoot}\n`);
