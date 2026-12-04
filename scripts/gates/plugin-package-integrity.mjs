import fs from "node:fs";
import path from "node:path";

/** Where installable plugin packages live: any folder below these with a `manifest.json` next to its `package.json`. */
export const PLUGIN_PACKAGE_ROOTS = ["plugins", "examples"];

/**
 * Folders whose every package is one kind of plugin: each direct child with a `package.json` must ship a `manifest.json`
 * (it is not skipped as "not a plugin"), and the Manifest's `kind` must be that kind. A directory rule, no package named.
 */
export const KIND_BY_FOLDER = { "plugins/official-integrations": "integration" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const SOURCE_UUID = /\bplugin_uuid:\s*"([^"]*)"/u;

function packageFolders(directory) {
  if (!fs.existsSync(directory)) return [];
  const result = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
    const child = path.join(directory, entry.name);
    if (fs.existsSync(path.join(child, "manifest.json")) && fs.existsSync(path.join(child, "package.json"))) result.push(child);
    else result.push(...packageFolders(child));
  }
  return result;
}

function readJson(file) {
  try {
    return { value: JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Decision ② (user 2026-12-01): one install-package check for every plugin, official or not, instead of a list of named packages.
 * Each package that ships a `manifest.json` must have a parseable Manifest with a UUID identity and at least one entrypoint, must
 * publish the Manifest in `package.json` `files`, and a literal `plugin_uuid` in its `src/index.ts` must match the Manifest.
 */
export function checkPluginPackageIntegrity(repositoryRoot, { roots = PLUGIN_PACKAGE_ROOTS, kinds = KIND_BY_FOLDER } = {}) {
  const errors = [];
  for (const [kindFolder, kind] of Object.entries(kinds)) {
    const directory = path.join(repositoryRoot, kindFolder);
    if (!fs.existsSync(directory)) continue;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const child = path.join(directory, entry.name);
      if (!fs.existsSync(path.join(child, "package.json"))) continue;
      const relative = `${kindFolder}/${entry.name}`;
      if (!fs.existsSync(path.join(child, "manifest.json"))) { errors.push(`${relative}: missing manifest.json`); continue; }
      const { value } = readJson(path.join(child, "manifest.json"));
      if (value !== undefined && value?.kind !== kind) errors.push(`${relative}/manifest.json: kind must be "${kind}"`);
    }
  }
  for (const folder of roots.flatMap(root => packageFolders(path.join(repositoryRoot, root))).sort()) {
    const relative = path.relative(repositoryRoot, folder).split(path.sep).join("/");
    const manifest = readJson(path.join(folder, "manifest.json"));
    if (manifest.error !== undefined) {
      errors.push(`${relative}/manifest.json: does not parse (${manifest.error})`);
      continue;
    }
    const { plugin_uuid: uuid, entrypoints } = manifest.value ?? {};
    if (typeof uuid !== "string" || !UUID.test(uuid)) errors.push(`${relative}/manifest.json: plugin_uuid must be a UUID`);
    if (!Array.isArray(entrypoints) || entrypoints.length === 0) errors.push(`${relative}/manifest.json: entrypoints must not be empty`);
    const packageJson = readJson(path.join(folder, "package.json"));
    if (packageJson.error !== undefined) {
      errors.push(`${relative}/package.json: does not parse (${packageJson.error})`);
    } else if (!Array.isArray(packageJson.value?.files) || !packageJson.value.files.includes("manifest.json")) {
      errors.push(`${relative}/package.json: files must include manifest.json`);
    }
    const entry = path.join(folder, "src/index.ts");
    const declared = fs.existsSync(entry) ? SOURCE_UUID.exec(fs.readFileSync(entry, "utf8"))?.[1] : undefined;
    if (declared !== undefined && declared !== uuid) errors.push(`${relative}/src/index.ts: plugin_uuid differs from manifest.json`);
  }
  return errors;
}
