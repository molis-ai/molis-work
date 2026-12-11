import { PLATFORM_PLUGIN_REGISTRATIONS } from "../../apps/local-host/dist/plugin-registry.generated.js";

const BY_PROJECT_KEY = new Map(PLATFORM_PLUGIN_REGISTRATIONS.map(entry => [entry.project_plugin_id, entry.manifest.plugin_uuid]));

/** A built-in plugin's fixed UUID, by its project key (`todo`, `coding`): for tests that go over several built-ins by name. */
export function builtinPluginUuid(projectKey: string): string {
  const uuid = BY_PROJECT_KEY.get(projectKey);
  if (!uuid) throw new Error(`no built-in plugin under the project key ${projectKey}`);
  return uuid;
}
