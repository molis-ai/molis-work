import { isSubjectReader, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { ReferenceKindCandidate } from "./adapters/prologue-model-switch.js";

/** What of an action's declaration says which kinds a person may point at with it. */
export type DeclaredReference = Parameters<typeof isSubjectReader>[0] & {
  audiences: readonly string[];
  subject_kinds: readonly string[];
  search_source?: { kinds: ReadonlyArray<{ kind: string; title: string }> };
};

export function pluginReferenceKinds(plugin_id: string, installation: string, actions: readonly DeclaredReference[]): ReferenceKindCandidate[] {
  const read = new Set(actions.filter(action => isSubjectReader(action) && action.audiences.includes("agent")).flatMap(action => action.subject_kinds));
  return actions.flatMap(action => action.search_source?.kinds ?? []).filter(entry => read.has(entry.kind)).map(entry => ({ plugin_id, installation, kind: entry.kind, title: entry.title }));
}

/** Available actions from the installations shown in this project. */
export function projectReferenceKinds(views: readonly ActionView[], shown: ReadonlySet<string> | undefined): ReferenceKindCandidate[] {
  const plugins = new Map<string, { pluginId: string; installation: string; views: ActionView[] }>();
  for (const view of views) {
    const pluginId = view.provider.plugin_id ?? view.provider.provider_id;
    if (!view.availability.available || (shown && isPluginUuid(pluginId) && !shown.has(pluginId))) continue;
    const key = view.provider.plugin_install_id ?? view.provider.provider_id;
    if (!plugins.has(key)) plugins.set(key, { pluginId, installation: key, views: [] });
    plugins.get(key)!.views.push(view);
  }
  return [...plugins.values()].flatMap(plugin => pluginReferenceKinds(plugin.pluginId, plugin.installation, plugin.views.map(view => view.action)));
}
