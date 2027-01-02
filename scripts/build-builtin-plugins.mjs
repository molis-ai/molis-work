// Build-time packer for the plugins the app preinstalls (129-6 ①, C-10): each plugin of every workspace plugin package becomes a
// standard code package (`PLUGIN_PACKAGE_FILES`), the same format a person installs, its page script and stylesheet included, checked by the Host's own package reader and
// unpacked under `apps/local-host/dist/preinstalled-plugins/<plugin_uuid>/<package_digest>/`. `preinstalled.json` lists them with their
// Manifests (`apps/local-host/src/preinstalled-packages.ts`). Every plugin's code is one self-contained `index.mjs` that runs in the
// confined ExtensionHost like any installed package's.
import { build } from "esbuild";
import { checkCatalogActionSchemas, checkedSchemaDigests } from "@molis-ai/molis-work-kernel";
import { codePackageFiles, manifestAdvisories, manifestSvgIconPaths, promptBodyPath } from "@molis-ai/molis-work-plugin-sdk";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertPluginPackagePath, parsePluginPackage, pluginManifestDigest, pluginPackageDigest } from "@molis-ai/molis-work-plugin-runtime";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WORKSPACE_PACKAGES } from "./workspace-packages.mjs";
import { compactPluginModule } from "./compact-plugin-module.mjs";
import { compactPluginCss } from "./compact-plugin-css.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const hostDist = join(root, "apps/local-host/dist");
const outRoot = join(hostDist, "preinstalled-plugins");
const LIST_FILE = "preinstalled.json";

/** Node built-ins a confined ExtensionHost plugin source must never import (C-02/C-03/C-04/C-06/C-10). */
const FORBIDDEN_PLUGIN_MODULES = new Set([
  "fs", "node:fs", "fs/promises", "node:fs/promises",
  "sqlite", "node:sqlite",
  "child_process", "node:child_process",
  "net", "node:net", "http", "node:http", "https", "node:https", "http2", "node:http2",
  "dgram", "node:dgram", "tls", "node:tls", "dns", "node:dns", "dns/promises", "node:dns/promises",
  "worker_threads", "node:worker_threads", "cluster", "node:cluster", "inspector", "node:inspector",
]);
/** Node built-ins no dependency (even in node_modules) may pull into a plugin's code. */
const FORBIDDEN_BUNDLE_MODULES = new Set([...FORBIDDEN_PLUGIN_MODULES].filter(name => !/^(node:)?fs(\/promises)?$/u.test(name)));

const SAFE_REQUIRE_BANNER = `function require(id) {
  const builtin = process.getBuiltinModule(id);
  if (builtin === undefined) throw new Error("Preinstalled plugin code cannot load " + id);
  return builtin;
}`;

const hostModule = name => import(pathToFileURL(join(hostDist, name)).href);
const { readKeptPackage } = await hostModule("plugin-package.js");
const { tightenServedCss } = await hostModule("served-page-text.js");

const connectorsPackage = JSON.parse(await readFile(join(root, "horizontal/connectors/package.json"), "utf8"));
const listed = [];
const kept = new Map();
let builtCount = 0;
let unchangedCount = 0;
await mkdir(outRoot, { recursive: true });

// A package may ship several plugins: each gets its own self-contained code, built from that plugin's own factory.
const packages = WORKSPACE_PACKAGES.filter(pkg => pkg.kind === "plugin").sort((a, b) => a.path < b.path ? -1 : 1);
for (const { path, name } of packages) {
  const pkgDir = join(root, path);
  const { registration, workbench } = await import(pathToFileURL(join(pkgDir, "dist/registration.js")).href);
  const entries = Array.isArray(registration) ? registration : [registration];
  const factories = Array.isArray(registration) ? await import(pathToFileURL(join(pkgDir, "dist/plugin.js")).href) : {};
  const result = await build({
    entryPoints: entries.map(({ manifest }, index) => ({ in: `plugin:${index}`, out: `${manifest.plugin_uuid}/index` })),
    plugins: [{
      name: "plugin-entry",
      setup(api) {
        api.onResolve({ filter: /^plugin:/ }, args => ({ path: args.path.slice("plugin:".length), namespace: "plugin" }));
        api.onLoad({ filter: /.*/, namespace: "plugin" }, args => {
          const { factory_export, manifest } = entries[args.path];
          // Only for a factory that takes its Manifest: one that has its own would carry it twice.
          const input = factories[factory_export]?.length ? JSON.stringify(manifest) : "";
          return { resolveDir: pkgDir, contents: `import { ${factory_export} as create } from "./dist/plugin.js";\nexport default create(${input});\n` };
        });
      },
    }],
    outdir: outRoot,
    outExtension: { ".js": ".mjs" },
    absWorkingDir: pkgDir,
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "node",
    packages: "bundle",
    target: "node24",
    charset: "utf8",
    // Names stay, so a stack trace from a plugin still says where it failed.
    minifyWhitespace: true,
    minifySyntax: true,
    banner: { js: SAFE_REQUIRE_BANNER },
  });

  const forbiddenBundle = [...new Set(Object.values(result.metafile.outputs)
    .flatMap(out => out.imports.filter(item => item.external).map(item => item.path))
    .filter(specifier => FORBIDDEN_BUNDLE_MODULES.has(specifier)))].sort();
  if (forbiddenBundle.length > 0) {
    throw new Error(`${name}: plugin code imports forbidden Host module(s): ${forbiddenBundle.join(", ")}`);
  }
  for (const [inputPath, info] of Object.entries(result.metafile.inputs)) {
    if (inputPath.includes("node_modules/")) continue;
    const bad = [...new Set(info.imports.map(item => item.path).filter(specifier => FORBIDDEN_PLUGIN_MODULES.has(specifier)))].sort();
    if (bad.length > 0) {
      throw new Error(`${name}: workspace module ${inputPath} imports forbidden Host module(s): ${bad.join(", ")}`);
    }
  }

  const outputs = new Map(result.outputFiles.map(file => [file.path, file.contents]));
  for (const { manifest, create, readLocale } of entries) {
    const code = outputs.get(join(outRoot, manifest.plugin_uuid, "index.mjs"));
    if (!code?.length) throw new Error(`${name}: esbuild produced empty code for ${manifest.plugin_uuid}`);
    await writePackage(name, create(), code, readLocale ?? (path => readFileSync(join(pkgDir, path), "utf8")), pkgDir, workbench);
  }
}

/** The files of one plugin's standard package, each from where its build keeps it. */
async function packageFiles(package_name, manifest, definition, code, readLocale, pkgDir, workbench) {
  const files = new Map([[PLUGIN_PACKAGE_FILES.manifest, Buffer.from(JSON.stringify(manifest))], [PLUGIN_PACKAGE_FILES.entry, Buffer.from(code)]]);
  const missing = what => { throw new Error(`${package_name}: ${manifest.plugin_uuid} declares ${what}, which its build does not ship`); };
  if (workbench?.clientFactory) {
    const source = await readFile(fileURLToPath(workbench.clientFactory), "utf8");
    files.set(PLUGIN_PACKAGE_FILES.client, Buffer.from(compactPluginModule(source)));
  }
  const style = workbench?.stylesheet ? compactPluginCss(await tightenServedCss(workbench.stylesheet)) : "";
  if (style) files.set(PLUGIN_PACKAGE_FILES.style, Buffer.from(style));
  for (const lang of manifest.ui.locales?.available ?? []) {
    const path = `${PLUGIN_PACKAGE_FILES.locales}/${lang}.json`;
    assertPluginPackagePath(path);
    files.set(path, Buffer.from(readLocale(path) ?? missing(path)));
  }
  for (const { prompt_id } of manifest.prompts ?? []) {
    files.set(promptBodyPath(prompt_id), Buffer.from(definition.prompt_bodies?.[prompt_id] ?? missing(`prompt ${prompt_id}`)));
  }
  for (const skill of manifest.methods ?? []) {
    if (skill.body) files.set(skill.body, Buffer.from(definition.methods?.find(item => item.skill_id === skill.skill_id)?.body ?? missing(skill.body)));
    for (const resource of skill.resources ?? []) {
      assertPluginPackagePath(resource.path);
      files.set(resource.path, await readFile(join(pkgDir, resource.path)));
    }
  }
  for (const path of manifestSvgIconPaths(manifest)) {
    assertPluginPackagePath(path);
    files.set(path, await readFile(join(pkgDir, path)));
  }
  const allowed = codePackageFiles(manifest).paths;
  for (const path of files.keys()) if (!allowed.has(path)) throw new Error(`${package_name}: ${path} is not a file of the package format`);
  return [...files].map(([path, bytes]) => ({ path, content_base64: bytes.toString("base64") }));
}

async function writePackage(package_name, definition, code, readLocale, pkgDir, workbench) {
  // The package holds the Manifest as JSON: what `manifest.json` says, without the values JSON leaves out.
  const manifest = JSON.parse(JSON.stringify(definition.manifest));
  const uuid = manifest.plugin_uuid;
  if (kept.has(uuid)) throw new Error(`${package_name}: duplicate plugin_uuid ${uuid}`);
  for (const service of manifest.connection_services ?? []) for (const method of service.auth.methods) {
    // C-06: these launch declarations are the programs available at install, all pinned by the package that starts them.
    if (method.stdio && !/^\d+\.\d+\.\d+$/u.test(connectorsPackage.dependencies[method.stdio.package] ?? "")) {
      throw new Error(`${package_name}: horizontal/connectors must pin ${method.stdio.package} before it can run via stdio`);
    }
  }
  const bundle = parsePluginPackage({ payload: { manifest, files: await packageFiles(package_name, manifest, definition, code, readLocale, pkgDir, workbench) } });
  const package_digest = pluginPackageDigest(bundle.payload);
  kept.set(uuid, package_digest);
  // The Host's own reader: a package it would refuse to install fails the build here. It sanitizes the icons as an install does.
  const { iconDataUris } = readKeptPackage(bundle.payload);
  // A folder is named by its package's digest, so one already there holds these very files.
  const directory = join(outRoot, uuid, package_digest);
  if (existsSync(join(directory, PLUGIN_PACKAGE_FILES.manifest))) unchangedCount += 1;
  else {
    const staging = `${directory}.partial`;
    await rm(staging, { recursive: true, force: true });
    for (const { path, content_base64 } of bundle.payload.files) {
      await mkdir(dirname(join(staging, path)), { recursive: true });
      await writeFile(join(staging, path), Buffer.from(content_base64, "base64"));
    }
    await rename(staging, directory);
    builtCount += 1;
  }
  // The Manifest's digest is computed here once, so a Host reads it instead of computing 65 at each launch (129-6 ②).
  listed.push({ plugin_uuid: uuid, package_digest, manifest, manifest_digest: pluginManifestDigest(manifest), checked_schemas: checkCatalogActionSchemas(manifest.actions ?? []),
    ...(iconDataUris ? { icon_data_uris: iconDataUris } : {}) });
}

// Only the packages this build listed stay: an older release of a plugin, or a plugin no longer shipped, is removed.
for (const entry of await readdir(outRoot, { withFileTypes: true })) {
  if (entry.name === LIST_FILE) continue;
  const digest = kept.get(entry.name);
  if (!entry.isDirectory() || digest === undefined) { await rm(join(outRoot, entry.name), { recursive: true, force: true }); continue; }
  for (const release of await readdir(join(outRoot, entry.name))) {
    if (release !== digest) await rm(join(outRoot, entry.name, release), { recursive: true, force: true });
  }
}
/** The platform's own action definitions, as its contract modules and service packages export them. One this misses is checked as the Host registers it. */
async function platformContracts() {
  const contracts = join(root, "packages/contracts/dist"), definitions = new Set();
  const collect = (value, depth) => {
    if (!value || typeof value !== "object") return;
    if (typeof value.capability_id === "string" && value.action?.input_schema) definitions.add(value);
    else if (depth) for (const child of Object.values(value)) collect(child, depth - 1);
  };
  const files = [...(await readdir(contracts, { recursive: true })).filter(name => name.endsWith(".js")).map(name => join(contracts, name)),
    ...WORKSPACE_PACKAGES.filter(({ path }) => /^(?:horizontal|modules)\//u.test(path)).map(({ path }) => join(root, path, "dist/index.js")).filter(file => existsSync(file))];
  for (const file of files.sort()) collect({ ...await import(pathToFileURL(file).href) }, 3);
  return [...definitions];
}
await writeFile(join(outRoot, LIST_FILE), `${JSON.stringify({ plugins: listed, checked_contracts: checkedSchemaDigests(await platformContracts()) })}\n`, "utf8");
process.stdout.write(`preinstalled plugins: ${listed.length} ready (${builtCount} updated, ${unchangedCount} unchanged) -> ${outRoot}\n`);
// The reminder a plugin author gets from `pack`, for the plugins shipped here. It stops nothing.
const unnamed = listed.flatMap(({ manifest }) => manifestAdvisories(manifest).filter(note => note.code === "unnamed-action-object")
  .map(note => manifest.actions[Number(/^actions\[(\d+)\]/u.exec(note.path)[1])].capability_id));
if (unnamed.length) process.stdout.write(`commands that do not say which object they change (result_subject, input_subject): ${unnamed.join(", ")}\n`);
