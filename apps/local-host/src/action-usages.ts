import {
  ACTION_REFERENCE_SCHEMA, ACTION_USAGE_SCHEMA, ACTION_USAGES_INPUT_SCHEMA, ACTION_USAGES_INPUT_TYPE, ACTION_USAGES_OUTPUT_TYPE, ActionError, actionErrorFromAvailability,
  assertCallerCurrent, bindActionHandler, defineActionUsagesAction, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionHandlerBinding,
  type ActionProviderRegistration, type ActionReference, type ActionUsage, type ActionUsagesInput, type ActionView, type InferActionInput,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { capability, isDirectLocalPerson, mcpActionReference, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { localizeWebErrorMessage, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { resolveActionLibraryWords } from "./action-words.js";
import { homeInstallationDirectory } from "./effective-plugin-manifests.js";
import { grantClientId, grantProjectId, listClientGrants } from "./mcp-action-client.js";
import type { HostActionClients, HostPluginReach, HostProjects } from "./project-host-ports.js";
import { readPartitionPluginMembershipSet } from "./project-plugin-state.js";
import { manifestWordResolver, pluginPackageText } from "./ui-text-provider.js";

/** Who uses an action, or anything of a plugin: each owner of saved references is asked for its own (`defineActionUsagesAction`), and nobody it could not ask passes for nobody using it. */

interface ReportedActionUsage extends ActionUsage { source: ActionReference; reporter: string }
/** `issues` says, in the reader's words, whom nothing could be learnt from: what they hold is unknown, not none. */
export interface ActionUsagesResult { usages: ReportedActionUsage[]; issues: string[] }
/** The person's whole Home: what is kept once for all of it, each open space the plugin is on in, and those not open now, which are named and not opened for this. */
export interface PluginUsagesResult {
  everywhere: ActionUsagesResult;
  spaces: ({ project_id: string; title: string } & ActionUsagesResult)[];
  not_open: { project_id: string; title: string }[];
}

const RESULT = { type: "object", properties: { usages: { type: "array", items: { ...ACTION_USAGE_SCHEMA, properties: { ...ACTION_USAGE_SCHEMA.properties, source: ACTION_REFERENCE_SCHEMA, reporter: { type: "string" } },
  required: [...ACTION_USAGE_SCHEMA.required, "source", "reporter"] } }, issues: { type: "array", items: { type: "string" } } }, required: ["usages", "issues"] };
const SPACE = { project_id: { type: "string" }, title: { type: "string" } };
const PLUGIN_INPUT = { type: "object", properties: { plugin_id: { type: "string", minLength: 1 } }, required: ["plugin_id"] } as const;

export const actionUsageActions = {
  read: { capability_id: "actions.usages.read", operation: "query", action: {
    title: "Read capability usages", description: "Find saved references to one capability, or with plugin_id to anything of one plugin, in this space: workflow steps, triggers and runs under way, role scopes, the home page, navigation and external grants. Each usage lists in uses which actions, views, blocks, objects or roles of the plugin it needs. issues names owners that could not be asked: treat those as unknown, never as unused. Do not invoke the capability.",
    kind: "query", effect: "read", scope: "home", scheduling: "concurrent", audiences: ["user", "agent", "mcp"], space: "home", permissions: [], subject_kinds: [],
    input_schema: ACTION_USAGES_INPUT_SCHEMA, output_schema: RESULT } } as ActionDefinition<InferActionInput<typeof ACTION_USAGES_INPUT_SCHEMA>, ActionUsagesResult>,
  plugin: { capability_id: "actions.usages.plugin", operation: "query", action: {
    title: "Read plugin usages in every space", description: "Find what uses one plugin across the person's spaces, before it is turned off, uninstalled or replaced. Spaces that are not open are listed and stay closed.",
    kind: "query", effect: "read", scope: "home", scheduling: "concurrent", audiences: ["user"], space: "home", permissions: [], subject_kinds: [],
    input_schema: PLUGIN_INPUT, output_schema: { type: "object", properties: { everywhere: RESULT, spaces: { type: "array", items: { ...RESULT, properties: { ...SPACE, ...RESULT.properties }, required: ["project_id", "title", ...RESULT.required] } },
      not_open: { type: "array", items: { type: "object", properties: SPACE, required: ["project_id", "title"] } } }, required: ["everywhere", "spaces", "not_open"] } } } as ActionDefinition<InferActionInput<typeof PLUGIN_INPUT>, PluginUsagesResult>,
};

/** The Home whose installations and spaces are read. */
export interface UsageHome {
  readonly directory: string;
  readonly host: Pick<HostProjects, "projects"> & Pick<HostActionClients, "actionClient" | "homeActionClient" | "localPersonContext"> & Pick<HostPluginReach, "projectPluginReach" | "projectPluginInstalls">
    & { partitions(): Promise<readonly { project_id: string; display_name: string }[]> };
}

const reports = ({ action }: Pick<ActionDefinition | ActionView, "action">) => action.input_type === ACTION_USAGES_INPUT_TYPE && action.output_type === ACTION_USAGES_OUTPUT_TYPE;

/**
 * The plugins of this space that keep such references and do not run here now: turned off, taken out with their data kept, or not started. They have
 * no row in the directory, so they would pass for owners with nothing to say. One that runs and is missing there is one this caller may not read.
 */
async function silentOwners({ directory: home, host }: UsageHome, caller: ActionCallContext, asked: ActionUsagesInput, answering: readonly ActionView[]): Promise<string[]> {
  if (!caller.project_id) return [];
  const read = await readPartitionPluginMembershipSet(home, caller.project_id);
  if (read.state !== "known") return [];
  const here = new Set([...answering.map(view => view.provider.provider_id), ...host.projectPluginInstalls(caller.project_id).map(({ plugin_id }) => plugin_id)]);
  const installed = homeInstallationDirectory(home);
  return [...new Set([...read.value.members, ...read.value.disabled, ...read.value.removed])].flatMap(id => {
    const manifest = here.has(id) || id === asked.plugin_id ? undefined : installed.get(id)?.manifest;
    if (!manifest?.actions?.some(definition => reports(definition) && definition.action.audiences.includes(caller.audience))) return [];
    return [readWorkbenchText("workbench.action-usages.issue.not-running", caller.locale, textArgs({ plugin: pluginNameWords(manifest, manifestWordResolver(pluginPackageText(manifest, home), caller.locale)).name }))];
  });
}

/**
 * Reporters are found by their contract type in the caller's own directory (its project, or Home). Owners the caller may not read are not in that
 * directory; one that is listed but refuses this caller, and one that does not run here, are named in `issues`.
 */
async function usagesFor(client: ActionClient, caller: ActionCallContext, asked: ActionUsagesInput, home: UsageHome | undefined): Promise<ActionUsagesResult> {
  // What a plugin keeps of its own goes with it.
  const reporters = (await client.discover(caller)).filter(view => reports(view) && view.provider.provider_id !== asked.plugin_id), usages: ReportedActionUsage[] = [], issues: string[] = [];
  const names = resolveActionLibraryWords(reporters, { homeDirectory: home?.directory, locale: caller.locale }).providers;
  const report = (reporter: string, error: unknown) => issues.push(readWorkbenchText("workbench.action-usages.error.report", caller.locale,
    textArgs({ reporter, reason: localizeWebErrorMessage(error, "common.error.unavailable", caller.locale) })));
  for (const reporter of reporters) {
    const name = names.get(reporter) ?? reporter.provider.title;
    if (!reporter.availability.available) { report(name, actionErrorFromAvailability(reporter.availability)); continue; }
    const source = actionReferenceOf(reporter);
    try {
      const result = await client.invoke(caller, source, asked) as { usages: ActionUsage[] };
      const ids = new Set<string>();
      for (const usage of result.usages) {
        if (ids.has(usage.usage_id)) throw new ActionError("actions.usage_invalid", "Duplicate usage id from action reporter", { text_key: "common.error.invalid" });
        ids.add(usage.usage_id);
      }
      usages.push(...result.usages.map(usage => ({ ...usage, source, reporter: name })));
    } catch (error) {
      caller.signal?.throwIfAborted();
      report(name, error);
    }
  }
  return { usages, issues: home ? [...issues, ...await silentOwners(home, caller, asked, reporters)] : issues };
}

/** Every space is asked as the person there, one after another: opening none, and finding in each only what that space lets them read. */
async function pluginUsages(home: UsageHome, asked: { plugin_id: string }, caller: ActionCallContext): Promise<PluginUsagesResult> {
  // Other spaces' names and contents are the person's own to see: never a plugin's page, a judgment or anything acting for them.
  if (!isDirectLocalPerson(caller)) throw new ActionError("actions.forbidden", "Reading usages across spaces requires the person", { text_key: "common.error.forbidden" });
  const { host } = home;
  const ask = async (space?: LocalHostProjectReference) => {
    const person = await host.localPersonContext(space, caller.signal);
    assertCallerCurrent(caller);
    return usagesFor(space ? host.actionClient(space) : host.homeActionClient(), { ...person, ...(caller.locale ? { locale: caller.locale } : {}) }, asked, home);
  };
  const everywhere = await ask(), key = ({ source, usage_id }: ReportedActionUsage) => JSON.stringify([source.provider_id, source.capability_id, usage_id]);
  const said = new Set([...everywhere.usages.map(key), ...everywhere.issues]);
  const found: PluginUsagesResult = { everywhere, spaces: [], not_open: [] };
  for (const { project_id, display_name: title } of await host.partitions()) {
    if (!(await host.projectPluginReach(project_id))(asked.plugin_id)) continue;
    const open = host.projects().find(project => project.project_id === project_id && project.state === "ready");
    if (!open) { found.not_open.push({ project_id, title }); continue; }
    try {
      const { usages, issues } = await ask(open);
      // What is kept once for the whole Home answers in every space.
      found.spaces.push({ project_id, title, usages: usages.filter(usage => !said.has(key(usage))), issues: issues.filter(issue => !said.has(issue)) });
    } catch (error) {
      caller.signal?.throwIfAborted();
      assertCallerCurrent(caller);
      found.spaces.push({ project_id, title, usages: [], issues: [localizeWebErrorMessage(error, "common.error.unavailable", caller.locale)] });
    }
  }
  assertCallerCurrent(caller);
  return found;
}

/** Registered once at Home, so every project sees the same query. */
export function actionUsagesProvider(clientFor: (caller: ActionCallContext) => ActionClient, home?: UsageHome, permissions?: () => UnifiedPermissionService | undefined): ActionProviderRegistration {
  const grants = defineActionUsagesAction("mcp.grants.usages", "对外接入的授权", [], "home");
  // Which clients may call what is the owner's own configuration; other clients never read it.
  const grantReporter: typeof grants = { ...grants, action: { ...grants.action, audiences: ["user"] } };
  const definitions: ActionDefinition[] = [actionUsageActions.read], handlers: ActionHandlerBinding[] = [
    bindActionHandler(actionUsageActions.read, (input, caller) => usagesFor(clientFor(caller), caller, input, home))];
  if (home) {
    definitions.push(actionUsageActions.plugin);
    handlers.push(bindActionHandler(actionUsageActions.plugin, (input, caller) => pluginUsages(home, input, caller)));
  }
  if (permissions) {
    definitions.push(grantReporter);
    handlers.push(bindActionHandler(grantReporter, async (input, caller) => {
      const service = permissions();
      return { usages: service ? await grantUsages(service, input, caller) : [] };
    }));
  }
  return {
    provider: { provider_id: "system.action-usages", title: "能力", title_text: { owner: "workbench", key: "workbench.provider.action-usages" }, kind: "system" },
    definitions, handlers,
  };
}

/** Each client's decision belongs to one provider and capability, whatever its version; asked about a plugin, a client that has several is one place that uses them. */
async function grantUsages(service: UnifiedPermissionService, { action, plugin_id }: ActionUsagesInput, caller: ActionCallContext): Promise<ActionUsage[]> {
  const provider = action ? action.provider_id : plugin_id;
  const prefix = !provider ? capability.action("") : action ? capability.mcpAction(provider, action.capability_id) : capability.mcpAction(provider, "").slice(0, -"\"]".length);
  const places = new Map<string, { client: string; allowed: boolean; uses: { kind: "action"; id: string }[] }>();
  for (const grant of await listClientGrants(service, caller, prefix)) {
    const target = mcpActionReference(grant.capability), client = grantClientId(grant);
    if (!target || action && target.capability_id !== action.capability_id || provider && target.provider_id !== provider || grantProjectId(grant) !== caller.project_id) continue;
    const id = JSON.stringify([client, caller.project_id, target.provider_id]);
    let place = places.get(id);
    if (!place) places.set(id, place = { client, allowed: false, uses: [] });
    place.allowed ||= grant.effect === "allow";
    if (!place.uses.some(use => use.id === target.capability_id)) place.uses.push({ kind: "action", id: target.capability_id });
  }
  return [...places].map(([usage_id, { client, allowed, uses }]) => ({
    usage_id, uses, enabled: allowed,
    title: client === "agent:prologue"
      ? readWorkbenchText("workbench.action-usages.grant.builtin-ai", caller.locale)
      : readWorkbenchText("workbench.action-usages.grant.mcp-client", caller.locale, textArgs({ client })),
    detail: readWorkbenchText(allowed ? "workbench.action-usages.grant.enabled" : "workbench.action-usages.grant.disabled", caller.locale),
    href: `/settings/runtimes?${new URLSearchParams({ client, ...(caller.project_id ? { project: caller.project_id } : {}) })}`,
  }));
}
