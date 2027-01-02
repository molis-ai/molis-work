import { ActionError, isSubjectReader, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { PluginDueServiceWatch, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ObjectChange } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { ServiceKind } from "@molis-ai/molis-work-service-assistant";
import { installedPluginDeclaration } from "./effective-plugin-manifests.js";
import { syncIntegrationRegistry } from "./integration-registry.js";
import { homeSlot, homeTable } from "@molis-ai/molis-work-host-base";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { serviceSwitchedOff } from "./permission-host.js";

/** What a service's plugin asks its service with. */
const ASKS_WITH = /^(?:network|secret):/u;

/** What of outside services can be waited for (S-97), from what is installed: a plugin that sleeps says the same as one that runs, and is started as it is asked. */
export function serviceKinds(home: string): readonly ServiceKind[] {
  return (existingPartitionPluginHost(home)?.declaring(one => one.kind === "source" && !!one.messages) ?? []).flatMap(plugin_uuid => {
    const { integrations = [], actions = [] } = installedPluginDeclaration(home, plugin_uuid)?.manifest ?? {};
    return integrations.flatMap(({ kind: of, integration_id, service_id, messages = [] }) => of !== "source" || !service_id ? [] : messages.flatMap(({ kind, target, settings, states, state_words, icon, scopes = [], private_scopes }) => {
      const use = actions.find(({ action }) => action?.account?.service_id === service_id && isSubjectReader(action) && action.subject_kinds.includes(kind))?.action?.account;
      const named = syncIntegrationRegistry(home)?.connectionService(service_id), service = named?.word(named.declaration.title) ?? service_id;
      return use ? [{ plugin_uuid, integration_id, service, kind, ...(target ? { target } : {}), ...(settings ? { settings } : {}), ...(states ? { states } : {}), ...(icon ? { icon } : {}), ...(state_words && named ? { state_word: (state: string) => state_words[state] && named.word(state_words[state]) } : {}), ...(private_scopes ? { private_scopes } : {}), use: { service_id, methods: use.methods, scopes: [...new Set([...use.scopes ?? [], ...scopes])] } }] : [];
    }));
  });
}

/**
 * Whether the service is asked at all for who waits in that project. Turned off or taken out of it, or kept from its accounts or its service there, its plugin says nothing there,
 * wherever it is asked: that is for the person to change, and what waits stands.
 */
export function mayBeAsked(home: string, permissions: Parameters<typeof serviceSwitchedOff>[0], plugin_uuid: string, project: string): boolean {
  const asks_with = (installedPluginDeclaration(home, plugin_uuid)?.manifest?.permissions ?? []).map(({ permission }) => permission).filter(permission => permission === PLUGIN_CONNECTIONS_PERMISSION || ASKS_WITH.test(permission));
  return existingPartitionPluginHost(home)?.isOn(plugin_uuid, project) !== false && !asks_with.some(permission => serviceSwitchedOff(permissions, plugin_uuid, project, permission));
}

/** Where a service is asked for who waits in that project. An account is the person's and no project's: where its plugin may ask in their own space too, it is asked there, and no project is opened for it. */
export const askedIn = (home: string, permissions: Parameters<typeof serviceSwitchedOff>[0], plugin_uuid: string, project: string): string => existingPartitionPluginHost(home)?.isOn(plugin_uuid, PERSONAL_SPACE_PROJECT_ID) && mayBeAsked(home, permissions, plugin_uuid, PERSONAL_SPACE_PROJECT_ID) ? PERSONAL_SPACE_PROJECT_ID : project;

/** What services are being asked for plugins right now (`hearForPlugins`), each to see for itself whether it still may: run when a plugin gives up what it waited for. */
const asking = homeSlot("plugin-service-watches-asking", () => new Set<() => void>());
export const askingForPlugins = (home: string): Set<() => void> => homeTable(home, asking);

/** In the register such a thing goes by the slot of the plugin that waits for it, whatever account is bound to that: nobody else hears of it under this name. */
export const SERVICE_WATCH = "slot:";
export const watchedByService = (id: string): { readonly slot_id: string; readonly name: string } => { const [, slot_id, name] = JSON.parse(id.slice(SERVICE_WATCH.length)) as [string, string, string]; return { slot_id, name }; };
/** What the register is to wait for (`services.due.watch` with `thing`); refused for what no service tells of, and for a slot that is not this plugin's own. */
export function serviceWatchSubject(home: string, manifest: PluginManifest, { slot_id, kind, name }: PluginDueServiceWatch["thing"]): ObjectChange["subject"] {
  const slot = manifest.connections?.slots.find(one => one.slot_id === slot_id && one.service_id !== undefined && one.binding !== "per_record");
  const of = slot && serviceKinds(home).find(one => one.kind === kind && one.target && one.use.service_id === slot.service_id);
  if (!of || typeof name !== "string" || !name.trim()) throw new ActionError("actions.input_invalid", "No service tells of such a thing", { text_key: "common.error.invalid" });
  return { plugin_uuid: of.plugin_uuid, kind, id: `${SERVICE_WATCH}${JSON.stringify([manifest.plugin_uuid, slot_id, name])}` };
}
