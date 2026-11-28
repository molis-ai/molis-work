import { homeDefinitionEntries, shippedPartByManifestId } from "./plugin-registry.js";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginFixtureDeclarations, storesWithFixtures, type PluginFixture } from "./home-side.js";
import { assertOwnerFilesEntries } from "./plugin-owner-files-entries.js";

const definitionOf = (fixture: PluginFixture) => "manifest" in fixture ? fixture : fixture.definition;

/** Host configuration is checked before any Home or project instance can start. */
export function assertFixtureScopes(fixtures: { home?: readonly PluginFixture[]; project?: readonly PluginFixture[] } | undefined, hasHome: boolean): void {
  const home = fixtures?.home ?? [];
  assertOwnerFilesEntries([...(hasHome ? homeDefinitionEntries() : []),
    ...pluginFixtureDeclarations(home)], pluginFixtureDeclarations(fixtures?.project ?? []), hasHome ? { stores: storesWithFixtures(fixtures) } : null);
  if (home.length && !hasHome) throw new Error("Home 夹具需要明确的 Home 目录");
  const projectIds = new Set((fixtures?.project ?? []).map(item => definitionOf(item).manifest.plugin_id));
  for (const fixture of home) {
    const id = definitionOf(fixture).manifest.plugin_id;
    if (projectIds.has(id)) throw new Error(`插件 ${id} 不能同时在 Home 与项目启动名单里`);
    if (shippedPartByManifestId(id)) throw new Error(`Home 夹具 ${id} 不能冒充内置插件的定义`);
  }
}

/** A project's start list: a plugin_id that also runs in the Home (a hosted surface or a Home fixture) is refused. */
export function projectScopeEntries<Entry extends { definition: PluginDefinition }>(entries: readonly Entry[], homeIds: ReadonlySet<string>): readonly Entry[] {
  for (const entry of entries) if (homeIds.has(entry.definition.manifest.plugin_id)) {
    throw new Error(`插件 ${entry.definition.manifest.plugin_id} 不能同时在 Home 与项目启动名单里`);
  }
  return entries;
}
