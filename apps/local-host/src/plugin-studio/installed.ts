import { type ActionExecutionContext, ActionError, PERSONAL_SPACE_PROJECT_ID, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { PROJECT_WORKSPACE_PROVIDER_ID, partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { observationSummaryAction, type ObservationSummary } from "@molis-ai/molis-work-contracts/services/observation";
import type { PluginStudioPorts, StudioTimes, StudioUsedAt, StudioUsedBy } from "@molis-ai/molis-work-plugin-studio";
import { actionUsageActions, type PluginUsagesResult } from "../action-usages.js";
import { homeInstallationDirectory } from "../effective-plugin-manifests.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "../local-web-actions.js";
import { earlierKept } from "../plugin-earlier.js";
import type { MolisWorkLocalHost } from "../project-host.js";

/** How far back it is counted how often something was used. */
const COUNTED_DAYS = 30;

type UsagesHost = Pick<MolisWorkLocalHost, "homeActionClient" | "localPersonContext">;
interface UsagesCall { readonly locale?: string | null; readonly signal?: AbortSignal }
/** Who uses an installed plugin in each of the person's spaces, asked as them (`actions.usages.plugin`). */
export async function pluginUsagesBySpace(localHost: UsagesHost, pluginUuid: string, call: UsagesCall): Promise<PluginUsagesResult> {
  const person = { ...await localHost.localPersonContext(undefined, call.signal), ...(call.locale ? { locale: call.locale } : {}) };
  return await localHost.homeActionClient().invoke(person, { ...actionUsageActions.plugin, provider_id: "system.action-usages" }, { plugin_id: pluginUuid }) as PluginUsagesResult;
}

/** The same as one list. */
export async function pluginUsedBy(localHost: UsagesHost, pluginUuid: string, call: UsagesCall): Promise<StudioUsedBy> {
  const { everywhere, spaces, not_open } = await pluginUsagesBySpace(localHost, pluginUuid, call);
  const places = [everywhere, ...spaces].flatMap((found): StudioUsedAt[] => found.usages.map(({ title, detail, href, enabled, uses, when_gone }) => ({ title, enabled, ...(detail ? { detail } : {}), ...(href ? { href } : {}), ...(uses ? { uses } : {}), ...(when_gone ? { when_gone } : {}), ...("title" in found ? { space: found.title as string } : {}) })));
  return { places, spaces: [...spaces, ...not_open].map(({ title }) => title), not_open: not_open.map(({ title }) => title), unknown: [...new Set([everywhere, ...spaces].flatMap(({ issues }) => issues))] };
}

/** What the Studio does with a draft's installed plugin, always as the person who calls and for what only they ask of it (`PluginStudioPorts.installed`). */
export function pluginStudioInstalled(home: string, localHost: Pick<MolisWorkLocalHost, "actionClient" | "homeActionClient" | "localPersonContext"> & Parameters<typeof localWebActionContext>[0], resolveProject: (projectId: string) => Promise<LocalHostProjectReference | null>): NonNullable<ReturnType<NonNullable<PluginStudioPorts["installed"]>>> {
  const asThem = async (caller: ActionExecutionContext, space: string, missing: () => ActionError) => {
    const reference = await resolveProject(space);
    if (!reference) throw missing();
    const own = await localWebActionContext(localHost, reference, LOCAL_OWNER_PERMISSIONS, caller.signal, { assertCurrent: () => { requireSynchronous(caller.assert_authority_current?.()); } });
    return { own, client: localHost.actionClient(reference) };
  };
  const inTheirs = (caller: ActionExecutionContext) => asThem(caller, PERSONAL_SPACE_PROJECT_ID, () => new ActionError("actions.scope_mismatch", "The personal space is not open", { text_key: "common.error.unavailable" }));
  return {
    async call(caller, plugin, capability_id, input) {
      const { own, client } = await inTheirs(caller);
      return client.invoke(own, { capability_id, provider_id: plugin }, input);
    },
    async join(caller, plugin, space) {
      const { own, client } = await asThem(caller, space, () => new ActionError("actions.missing", "The person has no such space", { text_key: "common.error.not-found" }));
      await client.invoke(own, { ...partitionPluginActions.set, provider_id: PROJECT_WORKSPACE_PROVIDER_ID }, { changes: [{ plugin_id: plugin, enabled: true }] });
    },
    usedBy: (caller, plugin) => pluginUsedBy(localHost, plugin, caller),
    async times(caller, plugin) {
      const { own, client } = await inTheirs(caller), since = new Date(Date.now() - COUNTED_DAYS * 86_400_000).toISOString();
      const counted = async (entry?: "workbench" | "desktop" | "assistant") => await client.invoke(own, { ...observationSummaryAction, provider_id: "system.observation" }, { use: "lookback", provider_id: plugin, since, group_by: "action", ...(entry ? { entry } : {}) }) as ObservationSummary;
      const [all, workbench, desktop, assistant] = await Promise.all([counted(), counted("workbench"), counted("desktop"), counted("assistant")]);
      // Nothing on record may be a record that was not kept: that is said, and never called "not used".
      if (all.recording.state !== "recording" || !all.recording.complete_since || all.recording.complete_since > since) return null;
      const of = ({ groups }: ObservationSummary, key: string) => groups.find(group => group.key === key)?.actions.calls ?? 0;
      return Object.fromEntries(all.groups.map(({ key }): [string, StudioTimes] => {
        const person = of(workbench, key) + of(desktop, key), theirs = of(assistant, key);
        return [key, { person, assistant: theirs, others: Math.max(0, of(all, key) - person - theirs) }];
      }));
    },
    // The same count the settings have of it (`plugins.installed.earlier.read`), which takes a press of theirs; here they only look at their own page.
    async earlier(_caller, plugin) {
      const { record, manifest } = homeInstallationDirectory(home).get(plugin) ?? {};
      return !record || !manifest || record.state === "uninstalled" ? null : earlierKept(home, record, manifest);
    },
  };
}
