import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { CharacterImportRuntimeId } from "@molis-ai/molis-work-contracts/modules/characters";

interface PluginSources { runtime: CharacterImportRuntimeId; root: string; projectRoot?: string;
  text(path: string): string | null; entries(path: string): string[]; warn(message: string): void }
const inside = (root: string, target: string) => { const part = relative(root, target); return !part || (!isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`)); };
const isDir = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };
const component = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/.test(value);

/** Read installation metadata only; never scan orphaned cache versions for Skills. */
export function installedPluginSkillRoots(source: PluginSources): string[] {
  const { runtime, root, text, entries, warn } = source, result = new Set<string>();
  const layout = externalTool(runtime).character_import.plugin_index;
  if (!layout) {
    if (existsSync(join(root, "plugins"))) warn(readWorkbenchText("workbench.characters.import.plugin.unsupported-index"));
    return [];
  }
  // R8 third-party fixed formats: each reader decodes its installation index within the verified cache.
  const json = (path: string): Record<string, unknown> | null => {
    if (!existsSync(path)) return null;
    try { const body = text(path); if (body === null) return null; const value: unknown = JSON.parse(body);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid object");
      return value as Record<string, unknown>;
    } catch { warn(readWorkbenchText("workbench.characters.import.plugin.index-invalid", undefined, textArgs({ path }))); return null; }
  };
  const add = (pluginRoot: string) => {
    if (!isDir(pluginRoot)) { warn(readWorkbenchText("workbench.characters.import.plugin.dir-missing", undefined, textArgs({ path: pluginRoot }))); return; }
    const cacheRoot = join(root, "plugins/cache");
    if (!isDir(cacheRoot) || !inside(realpathSync(cacheRoot), realpathSync(pluginRoot))) { warn(readWorkbenchText("workbench.characters.import.plugin.outside-cache", undefined, textArgs({ path: pluginRoot }))); return; }
    const manifest = json(join(pluginRoot, layout.manifest));
    if (!manifest) { warn(readWorkbenchText("workbench.characters.import.plugin.manifest-missing", undefined, textArgs({ path: pluginRoot }))); return; }
    const values = manifest.skills === undefined ? ["./skills"] : [...(layout.include_default_skills ? ["./skills"] : []), ...(Array.isArray(manifest.skills) ? manifest.skills : [manifest.skills])];
    for (const value of values) {
      if (typeof value !== "string" || isAbsolute(value) || value.includes("\0") || value.includes("\\")) { warn(readWorkbenchText("workbench.characters.import.plugin.skill-path-unsupported", undefined, textArgs({ path: pluginRoot }))); continue; }
      const path = resolve(pluginRoot, value);
      if (!inside(pluginRoot, path) || (existsSync(path) && !inside(realpathSync(pluginRoot), realpathSync(path)))) { warn(readWorkbenchText("workbench.characters.import.plugin.skill-path-outside", undefined, textArgs({ path: pluginRoot }))); continue; }
      if (isDir(path)) result.add(path);
    }
  };
  if (layout.format === "installed-json") {
    const index = json(join(root, "plugins/installed_plugins.json")), settings = json(join(root, "settings.json"));
    const enabled = { ...(settings?.enabledPlugins as Record<string, unknown> | undefined),
      ...(source.projectRoot ? json(join(source.projectRoot, ".claude/settings.json"))?.enabledPlugins as Record<string, unknown> | undefined : {}),
      ...(source.projectRoot ? json(join(source.projectRoot, ".claude/settings.local.json"))?.enabledPlugins as Record<string, unknown> | undefined : {}) };
    const marketplaces = json(join(root, "plugins/known_marketplaces.json"));
    if (index?.plugins && typeof index.plugins === "object" && !Array.isArray(index.plugins)) {
      for (const [id, installs] of Object.entries(index.plugins)) {
        if (enabled?.[id] === false || !Array.isArray(installs)) continue;
        const matching = installs.filter(value => value && typeof value === "object" &&
          (value.scope === "user" || (source.projectRoot && ["project", "local"].includes(value.scope) && value.projectPath === source.projectRoot)));
        if (matching.length > 1) { warn(readWorkbenchText("workbench.characters.import.plugin.multiple-versions", undefined, textArgs({ id }))); continue; }
        const install = matching[0];
        if (install && typeof install.installPath === "string" && isAbsolute(install.installPath)) {
          const cache = join(root, "plugins/cache");
          if (!isDir(install.installPath) || !isDir(cache) || !inside(realpathSync(cache), realpathSync(install.installPath))) { warn(readWorkbenchText("workbench.characters.import.plugin.path-outside-or-missing", undefined, textArgs({ id }))); continue; }
          const manifest = json(join(install.installPath, layout.manifest));
          const split = id.lastIndexOf("@"), name = id.slice(0, split), market = id.slice(split + 1);
          const location = (marketplaces?.[market] as Record<string, unknown> | undefined)?.installLocation;
          let marketDefault: unknown;
          if (typeof location === "string" && isAbsolute(location) && isDir(location)
            && inside(realpathSync(root), realpathSync(location))) {
            const registry = json(join(location, ".claude-plugin/marketplace.json"));
            if (Array.isArray(registry?.plugins)) marketDefault = registry.plugins.find(entry => entry && entry.name === name)?.defaultEnabled;
          }
          const defaultEnabled = typeof marketDefault === "boolean" ? marketDefault : manifest?.defaultEnabled !== false;
          if (enabled[id] === true || (enabled[id] !== false && defaultEnabled)) add(install.installPath);
        }
      }
    }
  } else if (layout.format === "enabled-toml") {
    const enabled = new Map<string, boolean>(), config = text(join(root, "config.toml")) ?? "";
    for (const match of config.matchAll(/^\[plugins\."([^"\r\n]+)"\]\s*\r?\n([\s\S]*?)(?=^\[|$(?![\s\S]))/gm)) {
      const value = match[2]!.match(/^enabled\s*=\s*(true|false)\s*(?:#.*)?$/m)?.[1];
      if (value) enabled.set(match[1]!, value === "true");
    }
    const installed = new Set([...enabled].filter(([, value]) => value).map(([id]) => id)), cache = join(root, "plugins/cache");
    let remote = false;
    // Remote installation markers are the only evidence consulted for remote entries absent in config.toml.
    for (const market of entries(cache)) if (component(market) && isDir(join(cache, market))) {
      for (const name of entries(join(cache, market))) if (component(name) && isDir(join(cache, market, name))) {
        const marker = json(join(cache, market, name, ".codex-remote-plugin-install.json"));
        if (marker?.schema_version === 1 && typeof marker.remote_plugin_id === "string" && enabled.get(`${name}@${market}`) !== false) {
          installed.add(`${name}@${market}`); remote = true;
        }
      }
    }
    if (remote) warn(readWorkbenchText("workbench.characters.import.plugin.codex-remote-marker"));
    for (const id of installed) {
      const split = id.lastIndexOf("@"), name = id.slice(0, split), market = id.slice(split + 1);
      if (split < 1 || !component(name) || !component(market)) { warn(readWorkbenchText("workbench.characters.import.plugin.id-invalid", undefined, textArgs({ id }))); continue; }
      const parent = join(cache, market, name);
      const versions = entries(parent).filter(version => component(version) && isDir(join(parent, version)) && existsSync(join(parent, version, layout.manifest)));
      if (versions.length !== 1) { warn(readWorkbenchText("workbench.characters.import.plugin.cache-version-ambiguous", undefined, textArgs({ id, count: String(versions.length) }))); continue; }
      add(join(parent, versions[0]!));
    }
  }
  return [...result];
}
