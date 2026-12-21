import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONTEXT_ITEM_IDS, pluginContextPermission, type PluginContextItem, type PluginContextSettings } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { ALL_PLUGINS_SUBJECT_KEY, capability, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { installedProjectPlugins, partitionReachesPlugin } from "./effective-plugin-manifests.js";
import { readPartitionReachesSync } from "./partition-plugin-reach.js";
import { directoryWordResolver, installationText } from "./ui-text-provider.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import type { WebRequestContext } from "./web-route-table.js";
import { webManagementAuthenticated } from "@molis-ai/molis-work-host-base";

const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [] };
const HOME = { kind: "home" } as const;
const itemCapability = (item: PluginContextItem) => capability.service(pluginContextPermission(item));

/** A plugin the switches may name. `in_use`: some space of this Home has it on, so the person meets it. */
interface SwitchedPlugin { readonly plugin_uuid: string; readonly title: string; readonly in_use: boolean }

/** This Home's plugins, by the names the person knows them by. */
function switchedPlugins(home: string): SwitchedPlugin[] {
  const spaces = readPartitionReachesSync(home);
  return installedProjectPlugins(home).flatMap(({ plugin_id, manifest, record }) => !manifest || record?.state === "uninstalled" ? []
    : [{ plugin_uuid: plugin_id, title: record ? pluginNameWords(manifest, directoryWordResolver(installationText(record, home))).name : manifest.name,
      in_use: spaces.some(({ reachable, disabled }) => partitionReachesPlugin(plugin_id, manifest, reachable, disabled)) }])
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** What the person turned off, the only thing stored: in the permission service alone. */
const turnedOff = async (service: UnifiedPermissionService) =>
  (await service.listGrants(PERSON, { scopeKey: "home", capabilityPrefix: capability.pluginContext, effect: "deny" }, { page_size: Number.MAX_SAFE_INTEGER })).items;

/** Which plugins may read what the person is working on: those in use, and any other the person turned something off for. */
export async function readPluginContextSettings(service: UnifiedPermissionService, plugins: readonly SwitchedPlugin[]): Promise<PluginContextSettings> {
  const off = new Set((await turnedOff(service)).map(row => JSON.stringify([row.subjectKey, row.capability])));
  const isOff = (subject: string, name: string) => off.has(JSON.stringify([subject, name]));
  return { enabled: !isOff(ALL_PLUGINS_SUBJECT_KEY, capability.pluginContext), plugins: plugins.flatMap(({ plugin_uuid, title, in_use }) => {
    const subject = pluginSubjectKey(plugin_uuid), enabled = !isOff(subject, capability.pluginContext);
    const off = PLUGIN_CONTEXT_ITEM_IDS.filter(item => isOff(subject, itemCapability(item)));
    return in_use || !enabled || off.length ? [{ plugin_uuid, title, enabled, off }] : [];
  }) };
}

/** One switch: every plugin, one plugin, or one item of one plugin. */
export async function switchPluginContext(service: UnifiedPermissionService, plugins: readonly { plugin_uuid: string }[], body: Record<string, unknown>): Promise<void> {
  const { plugin_uuid, item, enabled } = body;
  const invalid = (message: string) => new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
  if (typeof enabled !== "boolean") throw invalid("enabled must be a boolean");
  if (item !== undefined && (plugin_uuid === undefined || !PLUGIN_CONTEXT_ITEM_IDS.includes(item as PluginContextItem))) throw invalid("item must be a context item of one plugin");
  const plugin = plugin_uuid === undefined ? undefined : plugins.find(row => row.plugin_uuid === plugin_uuid);
  if (plugin_uuid !== undefined && !plugin) throw new ActionError("actions.missing", "Plugin is not installed", { text_key: "workbench.installed-plugin.not-found" });
  const subjectKey = plugin ? pluginSubjectKey(plugin.plugin_uuid) : ALL_PLUGINS_SUBJECT_KEY;
  const name = item === undefined ? capability.pluginContext : itemCapability(item as PluginContextItem);
  if (!enabled) { await service.patchToggle(PERSON, { scope: HOME, subjectKey, capability: name, enabled }); return; }
  // On is the default, so turning it on again takes the refusal away and stores nothing.
  for (const row of await turnedOff(service)) if (row.subjectKey === subjectKey && row.capability === name) await service.revoke(PERSON, row.grantId);
}

/** `GET` and `POST /api/settings/plugin-context`: the person's own switches, refused to a plugin's page and to anything but their settings (C-05). */
export async function handlePluginContextSettingsHttp({ request, response, url, serverOptions, localHost }: WebRequestContext): Promise<boolean> {
  if (url.pathname !== "/api/settings/plugin-context" || request.method !== "GET" && request.method !== "POST") return false;
  const control = authorizationSettingsControl(request, response, localHost, serverOptions.assertAccountCurrent);
  try {
    control.assertCurrent();
    if (!webManagementAuthenticated(request)) throw new ActionError("actions.forbidden", "Only the person may change what plugins read", { text_key: "common.error.forbidden" });
    const service = localHost.permissions?.service, home = serverOptions.homeDirectory;
    if (!service || !home) throw new ActionError("actions.service_unavailable", "Plugin context settings need a Home", { text_key: "common.error.unavailable" });
    const plugins = switchedPlugins(home);
    if (request.method === "POST") {
      const body = await readLocalWebBody(request);
      control.assertCurrent();
      await switchPluginContext(service, plugins, body);
    }
    const state = await readPluginContextSettings(service, plugins);
    control.assertCurrent();
    sendLocalWebJson(response, 200, state);
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  } finally { control.dispose(); }
  return true;
}
