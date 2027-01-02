import { invalidActionInput as invalid, ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionProviderRegistration, assertCallerCurrent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginContextSettings } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { AGENT_SIDE_PANEL_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { ALL_PLUGINS_SUBJECT_KEY, capability, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { installedPluginDeclarations, partitionReachesPlugin } from "./effective-plugin-manifests.js";
import { preinstalledEntryOf } from "./preinstalled-packages.js";
import { readPartitionReachesSync } from "./partition-plugin-scope.js";
import { declarationText, directoryWordResolver } from "./ui-text-provider.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import type { WebRequestContext } from "./web-routing.js";
import { webManagementAuthenticated } from "@molis-ai/molis-work-host-base";

export const PLUGIN_CONTEXT_SETTINGS_PROVIDER_ID = "system.plugin-context";

const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [] };
const HOME = { kind: "home" } as const;

/** A plugin the switches may name. `in_use`: some space of this Home has it on, so the person meets it. `side_panel`: it asks for that permission. */
interface SwitchedPlugin { readonly plugin_uuid: string; readonly title: string; readonly in_use: boolean; readonly side_panel?: boolean; readonly history_preview?: PluginContextSettings["plugins"][number]["history_preview"] }

/** This Home's plugins and Home platform components (such as Shelf), by the names the person knows them by. */
export function switchedPlugins(home: string): SwitchedPlugin[] {
  const spaces = readPartitionReachesSync(home);
  return installedPluginDeclarations(home).flatMap(entry => {
    const { plugin_id, manifest, record, source } = entry;
    if (!manifest || record?.state === "uninstalled") return [];
    const text = declarationText(entry, home);
    const title = text ? pluginNameWords(manifest, directoryWordResolver(text)).name : manifest.name;
    // Only the installed release can identify products covered by the subscription.
    // Other installations can declare a preview without claiming a plan benefit.
    const preview = preinstalledEntryOf(record)?.manifest.sync?.collections.find(row => row.history_preview)?.history_preview;
    return [{
      plugin_uuid: plugin_id,
      ...(preview ? { history_preview: preview } : {}),
      title,
      in_use: source === "platform" || spaces.some(({ reachable, disabled }) => partitionReachesPlugin(plugin_id, manifest, reachable, disabled)),
      side_panel: manifest.permissions.some(item => item.permission === AGENT_SIDE_PANEL_PERMISSION),
    }];
  }).sort((a, b) => a.title.localeCompare(b.title));
}

/** What the person turned off, the only thing stored: in the permission service alone. */
const turnedOff = async (service: UnifiedPermissionService) => (await Promise.all([capability.pluginContext, capability.sidePanel].map(async capabilityPrefix =>
  (await service.listGrants(PERSON, { scopeKey: "home", capabilityPrefix, effect: "deny" }, { page_size: Number.MAX_SAFE_INTEGER })).items))).flat();

/** Which plugins may read what the person is working on, and use the side panel: those in use, and any other the person turned something off for. */
export async function readPluginContextSettings(service: UnifiedPermissionService, plugins: readonly SwitchedPlugin[]): Promise<PluginContextSettings> {
  const off = new Set((await turnedOff(service)).map(row => JSON.stringify([row.subjectKey, row.capability])));
  const isOff = (subject: string, name: string) => off.has(JSON.stringify([subject, name]));
  return { enabled: !isOff(ALL_PLUGINS_SUBJECT_KEY, capability.pluginContext), plugins: plugins.flatMap(({ plugin_uuid, title, in_use, side_panel, history_preview }) => {
    const subject = pluginSubjectKey(plugin_uuid), enabled = !isOff(subject, capability.pluginContext);
    const panel = side_panel ? { side_panel: !isOff(subject, capability.sidePanel) } : {};
    return in_use || !enabled || panel.side_panel === false ? [{ plugin_uuid, title, enabled, ...panel, ...(history_preview ? { history_preview } : {}) }] : [];
  }) };
}

/** One switch: every plugin, or one plugin; or, with `side_panel`, whether one plugin's AI may use the side panel. */
export async function switchPluginContext(
  service: UnifiedPermissionService,
  plugins: readonly { plugin_uuid: string }[],
  body: Record<string, unknown>,
  beforeEffect?: () => void,
): Promise<void> {
  const { plugin_uuid, side_panel, enabled } = body;
  if (typeof enabled !== "boolean") throw invalid("enabled must be a boolean");
  // A narrower change than there is a switch for is refused, not taken for the wider one.
  if (Object.keys(body).some(key => !["plugin_uuid", "side_panel", "enabled"].includes(key))) throw invalid("Unknown plugin context switch");
  if (side_panel !== undefined && (side_panel !== true || plugin_uuid === undefined)) throw invalid("side_panel is one plugin's switch");
  const plugin = plugin_uuid === undefined ? undefined : plugins.find(row => row.plugin_uuid === plugin_uuid);
  if (plugin_uuid !== undefined && !plugin) throw new ActionError("actions.missing", "Plugin is not installed", { text_key: "workbench.installed-plugin.not-found" });
  const subjectKey = plugin ? pluginSubjectKey(plugin.plugin_uuid) : ALL_PLUGINS_SUBJECT_KEY;
  const name = side_panel ? capability.sidePanel : capability.pluginContext;
  if (!enabled) {
    beforeEffect?.();
    await service.patchToggle(PERSON, { scope: HOME, subjectKey, capability: name, enabled });
    return;
  }
  // On is the default, so turning it on again takes the refusal away and stores nothing.
  for (const row of await turnedOff(service)) {
    if (row.subjectKey === subjectKey && row.capability === name) {
      beforeEffect?.();
      await service.revoke(PERSON, row.grantId);
    }
  }
}

interface PluginContextSettingsEntry {
  readonly service: UnifiedPermissionService;
  readonly plugins: readonly SwitchedPlugin[];
  readonly assertCurrent: () => void;
}

const pluginContextDoor = webEntryDoor<PluginContextSettingsEntry>("plugin-context");

export const pluginContextSettingsActions = {
  set: pluginContextDoor.define({
    capability_id: "plugin_context.settings.set",
    title: "Update plugin context settings",
    description: "Allow or block plugins from reading active work context items or using the side panel.",
    scope: "home",
    effect: "local_write",
    input_schema: {
      type: "object",
      properties: {
        plugin_uuid: { type: "string" },
        side_panel: { type: "boolean" },
        enabled: { type: "boolean" },
      },
      // A narrower change than there is a switch for is refused here, not taken for the wider one with its field dropped.
      additionalProperties: false,
    },
  }, async (entry, input, caller) => {
    const check = () => {
      assertCallerCurrent(caller);
      entry.assertCurrent();
    };
    check();
    await caller.beforeEffect();
    await switchPluginContext(entry.service, entry.plugins, input as Record<string, unknown>, check);
    check();
    return readPluginContextSettings(entry.service, entry.plugins);
  }),
};

export function pluginContextSettingsProvider(): ActionProviderRegistration {
  return webEntryProvider(
    PLUGIN_CONTEXT_SETTINGS_PROVIDER_ID,
    "插件上下文",
    Object.values(pluginContextSettingsActions),
    { owner: "workbench", key: "workbench.provider.plugin-context" },
  );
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
      const state = await pluginContextDoor.invoke({
        host: localHost,
        request,
        entry: { service, plugins, assertCurrent: control.assertCurrent },
        signal: responseAbortSignal(response),
        assertCurrent: control.assertCurrent,
      }, pluginContextSettingsActions.set.definition, body as { plugin_uuid?: string; side_panel?: boolean; enabled?: boolean });
      control.assertCurrent();
      sendLocalWebJson(response, 200, state);
      return true;
    }
    const state = await readPluginContextSettings(service, plugins);
    control.assertCurrent();
    sendLocalWebJson(response, 200, state);
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  } finally { control.dispose(); }
  return true;
}
