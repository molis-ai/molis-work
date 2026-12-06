// Where a built-in plugin is named outside its own package (specs/archive/repository-anti-corruption W1-05; W5-02 PR-C, hub 10-23).
//
// AGENTS.md: a new built-in plugin goes through the Plugin Runtime only, and its registration, its package.json entry and the
// generator (scripts/generate-plugin-registry.mjs) are the whole change. tests/plugin-registry-generation.test.ts uses
// `pluginOutsideMentions` to prove a new plugin is named in no file outside its package. The per-file counts that used to sit
// here beside it (Host files named for a plugin, registerProvider calls, hybrid plugins) were only ever compared with a
// merge-base, and went when 113-2 retired that comparison.
// The two files the generator writes are not counted (their exact paths; whether they are exactly its output is the absolute
// rule its --check is), and neither is a manifest it writes the plugin dependencies of (the two apps' and the root's) while those
// are exactly the packages its generated files import (user 10-19 for the apps; user 10-25 for the root, the union of both files).
import { PLUGIN_DEPENDENCY_MANIFESTS } from "../generate-plugin-registry.mjs";

const PLUGIN_PACKAGE = /^plugins\/native\/([^/]+)\/package\.json$/;
/** Text read besides source files: the plugin manifests (their names), the root and app manifests and the scripts (they name plugin packages). */
const namesPlugins = (file) => file === "package.json" || [PLUGIN_PACKAGE, /^apps\/[^/]+\/package\.json$/, /^scripts\/[^/]+\.(?:mjs|mts)$/].some((pattern) => pattern.test(file));
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The built-in plugin packages of a snapshot: their directory under plugins/native/ and their package name. */
function builtinPlugins(snapshot) {
  const plugins = [];
  for (const file of snapshot.files) {
    const match = PLUGIN_PACKAGE.exec(file);
    if (!match) continue;
    let name;
    try { name = JSON.parse(snapshot.read(file) ?? "{}").name; } catch { name = undefined; }
    if (typeof name === "string") plugins.push({ dir: match[1], name });
  }
  return plugins.sort((a, b) => a.dir.localeCompare(b.dir));
}

/**
 * The files that name plugin packages only because the build lists every plugin: the generated registry files, and an app's
 * package.json whose plugin dependencies are the very packages its generated file imports, no more and no fewer.
 */
export function generatedMentionFiles(snapshot, pluginNames) {
  const files = new Set();
  const imports = new Map();
  for (const { files: generated } of PLUGIN_DEPENDENCY_MANIFESTS) for (const file of generated) {
    const text = snapshot.read(file);
    if (text === null || imports.has(file)) continue;
    files.add(file);
    imports.set(file, new Set([...text.matchAll(/from "([^"]+)\/registration";/g)].map((match) => match[1])));
  }
  for (const { manifest, files: generated } of PLUGIN_DEPENDENCY_MANIFESTS) {
    if (!generated.every((file) => imports.has(file))) continue;
    const imported = new Set(generated.flatMap((file) => [...imports.get(file)]));
    let dependencies;
    try { dependencies = Object.keys(JSON.parse(snapshot.read(manifest) ?? "null")?.dependencies ?? {}); } catch { continue; }
    const plugins = dependencies.filter((name) => pluginNames.has(name));
    if (plugins.length === imported.size && plugins.every((name) => imported.has(name))) files.add(manifest);
  }
  return files;
}

/** Per built-in plugin (`<dir>#outside-files`), the number of files outside its own package that name its package. */
export function pluginOutsideMentions(snapshot, isSource) {
  const plugins = builtinPlugins(snapshot);
  const generated = generatedMentionFiles(snapshot, new Set(plugins.map((plugin) => plugin.name)));
  const texts = snapshot.files.filter((file) => (isSource(file) || namesPlugins(file)) && !generated.has(file)).map((file) => [file, snapshot.read(file)]);
  const record = {};
  for (const plugin of plugins) {
    const own = `plugins/native/${plugin.dir}/`;
    const named = new RegExp(`${escapeRegExp(plugin.name)}(?![\\w-])`);
    record[`${plugin.dir}#outside-files`] = texts.filter(([file, text]) => text !== null && !file.startsWith(own) && named.test(text)).length;
  }
  return record;
}
