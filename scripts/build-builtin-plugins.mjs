// Build-time bundler for all shipped built-in plugins (Batch 113 113-5 ②, SLIM-07 / C-10):
// bundles each built-in plugin's runtime factory (excluding workbench browser `client.ts`) into
// `apps/local-host/dist/builtin-plugins/<plugin_uuid>/index.mjs` plus static pre-start metadata in
// `meta.json` so every built-in runs in the same confined ExtensionHost process as installed plugins.
import { build } from "esbuild";
import { manifestSvgIconPaths, svgIconToDataUri } from "@molis-ai/molis-work-plugin-sdk";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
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

const { registeredPackageDirectory, registeredPluginLocaleFiles } = await import(pathToFileURL(join(root, "apps/local-host/dist/registered-plugin-files.js")).href);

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

const hostPackage = JSON.parse(await readFile(join(root, "apps/local-host/package.json"), "utf8"));
const catalog = [];
const keep = new Set(["catalog.json"]);
let builtCount = 0;
let unchangedCount = 0;

for (const registration of PLATFORM_PLUGIN_REGISTRATIONS) {
  const { manifest } = registration;
  const uuid = manifest.plugin_uuid;

  const { pkgDir, entry } = runtimeEntryFor(registration.package_name);
  const stdinSource = `import { ${registration.factory_export} as __createBuiltinPlugin } from ${JSON.stringify(entry)};\nexport default __createBuiltinPlugin();\n`;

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
  if (!code) throw new Error(`${registration.package_name}: esbuild produced empty bundle`);

  const forbiddenBundle = [...new Set(Object.values(result.metafile.outputs)
    .flatMap(out => out.imports.filter(item => item.external).map(item => item.path))
    .filter(specifier => FORBIDDEN_BUNDLE_MODULES.has(specifier)))].sort();
  if (forbiddenBundle.length > 0) {
    throw new Error(`${registration.package_name} (${uuid}): built-in runtime bundle imports forbidden Host module(s): ${forbiddenBundle.join(", ")}`);
  }
  for (const [inputPath, info] of Object.entries(result.metafile.inputs)) {
    if (inputPath.includes("node_modules/")) continue;
    const bad = [...new Set(info.imports.map(item => item.path).filter(specifier => FORBIDDEN_PLUGIN_MODULES.has(specifier)))].sort();
    if (bad.length > 0) {
      throw new Error(`${registration.package_name} (${uuid}): workspace module ${inputPath} imports forbidden Host module(s): ${bad.join(", ")}`);
    }
  }

  const definition = registration.create();
  const { package_name, workbench } = registration;
  await writePlugin(package_name, definition, code, registeredPluginLocaleFiles(package_name, manifest), pkgDir, workbench);
}

async function writePlugin(package_name, definition, code, readLocale, pkgDir, workbench) {
  const { manifest } = definition;
  const uuid = manifest.plugin_uuid;
  if (keep.has(uuid)) throw new Error(`${package_name}: duplicate plugin_uuid ${uuid}`);
  keep.add(uuid);
  const locales = {};
  for (const lang of manifest.ui.locales?.available ?? []) {
    const path = `locales/${lang}.json`;
    const text = readLocale(path);
    if (text === null) throw new Error(`${package_name}: missing ${path}`);
    locales[path] = text;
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
  catalog.push({ package_name, manifest, locales, iconDataUris, workbench: workbench && {
    contributions: workbench.contributions.map(({ descriptor }) => ({ descriptor })),
    clientFactory: workbench.clientFactory, clientMounts: workbench.clientMounts,
  } });
  const entrySha256 = createHash("sha256").update(code, "utf8").digest("hex");
  const meta = {
    plugin_uuid: uuid,
    entry_sha256: entrySha256,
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

// Also bundle all official integration packages under `plugins/official-integrations/*` into the same ExtensionHost
// `dist/builtin-plugins/` code root (Wave B2: replaces compile-time `INTEGRATION_DRIVERS` and Host-process `startBuiltinDriver`).
const integrationsSourceRoot = join(root, "plugins/official-integrations");
const integrationOutDir = join(outRoot, "integrations");
await mkdir(integrationOutDir, { recursive: true });
keep.add("integrations");

function inlineLocaleSourcePlugin(integrationsRoot) {
  return {
    name: "inline-integration-locales",
    setup(buildApi) {
      buildApi.onLoad({ filter: /fallback-text-source\.js$/ }, async (args) => {
        // Resolve the owning official integration package dynamically from args.path rather than assuming a single package index.
        const rel = relative(integrationsRoot, args.path);
        const topDir = rel.split(/[\\/]/)[0];
        const pkgDir = topDir && !topDir.startsWith("..") ? join(integrationsRoot, topDir) : null;
        const localesDir = pkgDir ? join(pkgDir, "locales") : null;
        const files = {};
        if (localesDir && existsSync(localesDir)) {
          for (const entry of await readdir(localesDir, { withFileTypes: true })) {
            if (entry.isFile() && entry.name.endsWith(".json")) {
              files[`locales/${entry.name}`] = await readFile(join(localesDir, entry.name), "utf8");
            }
          }
        }
        return {
          contents: `const FILES = ${JSON.stringify(files)};\nexport function readCatalogLocale(path) { return Object.hasOwn(FILES, path) ? FILES[path] : null; }\n`,
          loader: "js",
        };
      });
    },
  };
}

/**
 * The bundled runtime and Host drivers read no files: each service's own words (`providers/<service>/locales/*.json`, and nothing else
 * from `providers/`) are put into `provider-locale.js` as data, in a fixed order, so the same sources build the same bundle.
 */
function inlineProviderLocalesPlugin(integrationsRoot) {
  return {
    name: "inline-provider-locales",
    setup(buildApi) {
      buildApi.onLoad({ filter: /provider-locale\.js$/ }, async (args) => {
        const rel = relative(integrationsRoot, args.path);
        const topDir = rel.split(/[\\/]/)[0];
        const providersDir = topDir && !topDir.startsWith("..") ? join(integrationsRoot, topDir, "providers") : null;
        const files = {};
        if (providersDir && existsSync(providersDir)) {
          const services = (await readdir(providersDir, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
          for (const service of services) {
            const localesDir = join(providersDir, service, "locales");
            if (!existsSync(localesDir)) continue;
            const names = (await readdir(localesDir, { withFileTypes: true })).filter(entry => entry.isFile() && entry.name.endsWith(".json")).map(entry => entry.name).sort();
            for (const name of names) files[`${service}/locales/${name}`] = await readFile(join(localesDir, name), "utf8");
          }
        }
        return {
          contents: `const FILES = ${JSON.stringify(files)};\nexport function providerLocale(service, path) { const key = service + "/" + path; return Object.hasOwn(FILES, key) ? FILES[key] : null; }\n`,
          loader: "js",
        };
      });
    },
  };
}

const integrationPackageEntries = existsSync(integrationsSourceRoot)
  ? (await readdir(integrationsSourceRoot, { withFileTypes: true }))
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort()
  : [];

const hostDriverImports = [];
const hostDriverNames = [];
const runtimeImports = [];
const runtimeCases = [];

for (const dirName of integrationPackageEntries) {
  const pkgDir = join(integrationsSourceRoot, dirName);
  const pkgJsonPath = join(pkgDir, "package.json");
  if (!existsSync(pkgJsonPath)) continue;
  const pkgJson = JSON.parse(await readFile(pkgJsonPath, "utf8"));
  const driversImport = pkgJson.exports?.["./drivers"]?.import;
  const driversEntry = typeof driversImport === "string" ? driversImport : null;
  const runtimeEntry = existsSync(join(pkgDir, "dist/extension-entry.js")) ? "./dist/extension-entry.js" : null;
  if (!driversEntry) continue;

  const driversModule = await import(pathToFileURL(join(pkgDir, driversEntry)).href);
  const drivers = driversModule.drivers;
  if (!drivers) throw new Error(`${pkgJson.name}: ${driversEntry} does not export drivers`);

  const alias = `drivers_${hostDriverNames.length}`;
  hostDriverImports.push(`import { drivers as ${alias} } from ${JSON.stringify(join(pkgDir, driversEntry))};`);
  hostDriverNames.push(alias);

  const definitions = drivers.integrations?.({
    provider: () => () => { throw new Error("integration provider is not bound while reading declarations"); },
  }) ?? [];

  let runtimeAlias = null;
  if (runtimeEntry) {
    runtimeAlias = `create_${runtimeImports.length}`;
    runtimeImports.push(`import { createOfficialIntegration as ${runtimeAlias} } from ${JSON.stringify(join(pkgDir, runtimeEntry))};`);
  }

  for (const definition of definitions) {
    const manifest = definition.manifest;
    const uuid = manifest.plugin_uuid;
    if (!runtimeAlias) throw new Error(`${pkgJson.name}: missing extension entry`);
    runtimeCases.push(`  [${JSON.stringify(uuid)}, ${runtimeAlias}],`);
    const entrySource = `import { createOfficialIntegration } from "../integrations/runtime.mjs";\nexport default createOfficialIntegration(${JSON.stringify(uuid)}, ${JSON.stringify(manifest)});\n`;
    await writePlugin(pkgJson.name, definition, entrySource, definition.connectionText?.readLocale, pkgDir);
  }
}

if (runtimeImports.length > 0) {
  const runtimeSource = [
    ...runtimeImports,
    `const FACTORIES = new Map([`,
    ...runtimeCases,
    `]);`,
    `export function createOfficialIntegration(pluginUuid, manifest) {`,
    `  const factory = FACTORIES.get(pluginUuid);`,
    `  if (!factory) throw new Error("Unknown official integration UUID: " + pluginUuid);`,
    `  return factory(pluginUuid, manifest);`,
    `}`,
    ``,
  ].join("\n");

  const runtimeResult = await build({
    stdin: {
      contents: runtimeSource,
      resolveDir: root,
      sourcefile: "official-integrations-runtime.mjs",
      loader: "js",
    },
    absWorkingDir: root,
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "node",
    packages: "bundle",
    target: "node24",
    charset: "utf8",
    banner: { js: SAFE_REQUIRE_BANNER },
    plugins: [inlineLocaleSourcePlugin(integrationsSourceRoot), inlineProviderLocalesPlugin(integrationsSourceRoot)],
  });
  const runtimeCode = runtimeResult.outputFiles[0]?.text;
  if (!runtimeCode) throw new Error("official integrations runtime: esbuild produced empty bundle");
  const forbiddenBundle = [...new Set(Object.values(runtimeResult.metafile.outputs)
    .flatMap(out => out.imports.filter(item => item.external).map(item => item.path))
    .filter(specifier => FORBIDDEN_BUNDLE_MODULES.has(specifier)))].sort();
  if (forbiddenBundle.length > 0) {
    throw new Error(`official integrations runtime imports forbidden Host module(s): ${forbiddenBundle.join(", ")}`);
  }
  for (const [inputPath, info] of Object.entries(runtimeResult.metafile.inputs)) {
    if (inputPath.includes("node_modules/")) continue;
    const bad = [...new Set(info.imports.map(item => item.path).filter(specifier => FORBIDDEN_PLUGIN_MODULES.has(specifier)))].sort();
    if (bad.length > 0) {
      throw new Error(`official integrations runtime: workspace module ${inputPath} imports forbidden Host module(s): ${bad.join(", ")}`);
    }
  }
  await writeIfChanged(join(integrationOutDir, "runtime.mjs"), runtimeCode);
}

const hostDriversSource = [
  ...hostDriverImports,
  `export const drivers = [${hostDriverNames.join(", ")}];`,
  ``,
].join("\n");

const hostDriversResult = await build({
  stdin: {
    contents: hostDriversSource,
    resolveDir: root,
    sourcefile: "official-integrations-host-drivers.mjs",
    loader: "js",
  },
  absWorkingDir: root,
  bundle: true,
  write: false,
  format: "cjs",
  platform: "node",
  packages: "bundle",
  target: "node24",
  charset: "utf8",
  plugins: integrationPackageEntries.length > 0
    ? [
        inlineLocaleSourcePlugin(integrationsSourceRoot),
        inlineProviderLocalesPlugin(integrationsSourceRoot),
      ]
    : [],
});
const hostDriversCode = hostDriversResult.outputFiles[0]?.text;
if (!hostDriversCode) throw new Error("official integrations host-drivers: esbuild produced empty bundle");
await writeIfChanged(join(integrationOutDir, "host-drivers.cjs"), hostDriversCode);

await writeIfChanged(join(outRoot, "catalog.json"), `${JSON.stringify(catalog)}\n`);
await pruneStaleEntries(integrationOutDir, new Set(["runtime.mjs", "host-drivers.cjs"]));
await pruneStaleEntries(outRoot, keep);
process.stdout.write(`builtin plugins: ${catalog.length} ready (${builtCount} updated, ${unchangedCount} unchanged) -> ${outRoot}\n`);
