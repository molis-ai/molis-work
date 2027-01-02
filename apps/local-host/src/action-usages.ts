import {
  ACTION_REFERENCE_SCHEMA, ACTION_USAGE_SCHEMA, ACTION_USAGES_INPUT_SCHEMA, ACTION_USAGES_INPUT_TYPE, ACTION_USAGES_OUTPUT_TYPE, ActionError, actionErrorFromAvailability,
  assertCallerCurrent, bindActionHandler, defineActionUsagesAction, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionHandlerBinding,
  type ActionProviderRegistration, type ActionReference, type ActionUsage, type ActionUsagesInput, type ActionView, type InferActionInput,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { capability, isDirectLocalPerson, isHostAgentClient, actionReferenceOfGrant, type PermissionAnswer, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { localizeWebErrorMessage, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { resolveActionLibraryWords } from "./action-words.js";
import { homeInstallationDirectory } from "./effective-plugin-manifests.js";
import { isPersonalScopePackage } from "./installed-release.js";
import { grantClientId, grantProjectId, listClientGrants } from "./mcp-action-client.js";
import type { HostActionClients, HostPluginReach, HostProjects } from "./project-host-ports.js";
import { partitionTimesSet } from "./partition-platform-services.js";
import { spaceName } from "./personal-space.js";
import { readPartitionPluginMembershipSet } from "./project-plugin-state.js";
import { manifestWordResolver, pluginPackageText } from "./ui-text-provider.js";

/** Who uses an action, or anything of a plugin: each owner of saved references is asked for its own (`defineActionUsagesAction`), and nobody it could not ask passes for nobody using it. */

interface ReportedActionUsage extends ActionUsage { source: ActionReference; reporter: string }
/** `issues` says, in the reader's words, whom nothing could be learnt from: what they hold is unknown, not none. */
export interface ActionUsagesResult { usages: ReportedActionUsage[]; issues: string[] }
/** A space the plugin is in. `off`: turned off or taken out there with its data kept, so what names it there does not work now. `timed`: it has set a reminder or work for a time to come there. */
interface PluginSpace { project_id: string; title: string; off?: true; timed?: true }
/** The person's whole Home: what is kept once for all of it, each open space the plugin is in, and those not open now, which are named and not opened for this. */
export interface PluginUsagesResult { everywhere: ActionUsagesResult; spaces: (PluginSpace & ActionUsagesResult)[]; not_open: PluginSpace[] }

const RESULT = { type: "object", properties: { usages: { type: "array", items: { ...ACTION_USAGE_SCHEMA, properties: { ...ACTION_USAGE_SCHEMA.properties, source: ACTION_REFERENCE_SCHEMA, reporter: { type: "string" } },
  required: [...ACTION_USAGE_SCHEMA.required, "source", "reporter"] } }, issues: { type: "array", items: { type: "string" } } }, required: ["usages", "issues"] };
const SPACE = { project_id: { type: "string" }, title: { type: "string" }, off: { const: true }, timed: { const: true } };
const PLUGIN_INPUT = { type: "object", properties: { plugin_id: { type: "string", minLength: 1 } }, required: ["plugin_id"] } as const;

export const actionUsageActions = {
  read: { capability_id: "actions.usages.read", operation: "query", action: {
    title: "Read capability usages", description: "Find saved references to one capability, or with plugin_id to anything of one plugin, in this space: workflow steps, triggers and runs under way, role scopes, the home page, navigation and external grants. Each usage lists in uses which actions, views, blocks, objects, roles or Skills of the plugin it needs. issues says who could not be asked and which places are left out for you: treat those as unknown, never as unused. Do not invoke the capability.",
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

/** The plugins this space has or had: those it uses, those turned off and those taken out with their data kept. None when its membership cannot be read. */
async function pluginsOf(home: string, projectId: string): Promise<ReadonlySet<string>> {
  const read = await readPartitionPluginMembershipSet(home, projectId);
  return new Set(read.state === "known" ? [...read.value.members, ...read.value.disabled, ...read.value.removed] : []);
}

/**
 * The plugins of this space that keep such references and have no row in the caller's directory, so they would pass for owners with nothing to say:
 * those that do not run here, and for the person also one that runs with its reading turned off. Anyone else is not told of what they may not read.
 */
async function silentOwners({ directory: home, host }: UsageHome, caller: ActionCallContext, asked: ActionUsagesInput, answering: readonly ActionView[]): Promise<string[]> {
  if (!caller.project_id) return [];
  const plugins = await pluginsOf(home, caller.project_id), answers = new Set(answering.map(view => view.provider.provider_id));
  const running = new Set(host.projectPluginInstalls(caller.project_id).map(({ plugin_id }) => plugin_id)), installed = homeInstallationDirectory(home), person = isDirectLocalPerson(caller);
  return [...plugins].flatMap(id => {
    const manifest = answers.has(id) || id === asked.plugin_id || running.has(id) && !person ? undefined : installed.get(id)?.manifest;
    if (!manifest?.actions?.some(definition => reports(definition) && definition.action.audiences.includes(caller.audience))) return [];
    return [readWorkbenchText(running.has(id) ? "workbench.action-usages.issue.not-readable" : "workbench.action-usages.issue.not-running", caller.locale, textArgs({ plugin: pluginNameWords(manifest, manifestWordResolver(pluginPackageText(manifest, home), caller.locale)).name }))];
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
  if (home) issues.push(...await silentOwners(home, caller, asked, reporters));
  // The sidebar and what clients may call, for one, are the person's alone to read, and have no row in anyone else's directory.
  if (caller.audience !== "user") issues.push(readWorkbenchText("workbench.action-usages.issue.not-open", caller.locale));
  return { usages, issues: [...new Set(issues)] };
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
  const { manifest, record } = homeInstallationDirectory(home.directory).get(asked.plugin_id) ?? {}, personal = isPersonalScopePackage(manifest);
  for (const partition of await host.partitions()) {
    const { project_id } = partition, title = spaceName(partition);
    // A personal plugin is on in every space without being its member. Where it is off it is still installed, and goes or changes there too.
    const on = (await host.projectPluginReach(project_id))(asked.plugin_id) === true;
    if (!on && !personal && !(await pluginsOf(home.directory, project_id)).has(asked.plugin_id)) continue;
    const space: PluginSpace = { project_id, title, ...(on ? {} : { off: true }), ...(record && partitionTimesSet(home.directory, record.install_id, project_id) ? { timed: true } : {}) };
    const open = host.projects().find(project => project.project_id === project_id && project.state === "ready");
    if (!open) { found.not_open.push(space); continue; }
    try {
      const { usages, issues } = await ask(open);
      // What is kept once for the whole Home answers in every space.
      found.spaces.push({ ...space, usages: usages.filter(usage => !said.has(key(usage))), issues: issues.filter(issue => !said.has(issue)) });
    } catch (error) {
      caller.signal?.throwIfAborted();
      assertCallerCurrent(caller);
      found.spaces.push({ ...space, usages: [], issues: [localizeWebErrorMessage(error, "common.error.unavailable", caller.locale)] });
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
  const prefix = !provider ? capability.action("") : action ? capability.actionOf(provider, action.capability_id) : capability.actionOf(provider, "").slice(0, -"\"]".length);
  const places = new Map<string, { client: string } & Record<PermissionAnswer, Set<string>>>();
  for (const grant of await listClientGrants(service, caller, prefix)) {
    const target = actionReferenceOfGrant(grant.capability), client = grantClientId(grant);
    if (!target || action && target.capability_id !== action.capability_id || provider && target.provider_id !== provider || grantProjectId(grant) !== caller.project_id) continue;
    const id = JSON.stringify([client, caller.project_id, target.provider_id]);
    let place = places.get(id);
    if (!place) places.set(id, place = { client, allow: new Set(), ask: new Set(), deny: new Set() });
    place[grant.effect].add(target.capability_id);
  }
  // A client that may call some is a place that uses those; one that may call none is listed as turned off. Only the Host's own Agent can put
  // a question to the person (`asksPerson`), so for any other client an answer of asking each time refuses the call.
  return [...places].map(([usage_id, { client, allow, ask, deny }]) => {
    const own = isHostAgentClient(client), open = [...new Set([...allow, ...own ? ask : []])], shut = [...new Set([...deny, ...own ? [] : ask])];
    return {
      usage_id, uses: (open.length ? open : shut).map(id => ({ kind: "action", id })), enabled: open.length > 0,
      title: client === "agent:prologue"
        ? readWorkbenchText("workbench.action-usages.grant.builtin-ai", caller.locale)
        : readWorkbenchText("workbench.action-usages.grant.mcp-client", caller.locale, textArgs({ client })),
      detail: readWorkbenchText(allow.size ? "workbench.action-usages.grant.enabled" : ask.size ? "workbench.authorization.answer-ask" : "workbench.action-usages.grant.disabled", caller.locale),
      when_gone: readWorkbenchText("workbench.action-usages.grant.gone", caller.locale),
      href: `/settings/runtimes?${new URLSearchParams({ client, ...(caller.project_id ? { project: caller.project_id } : {}) })}`,
    };
  });
}
