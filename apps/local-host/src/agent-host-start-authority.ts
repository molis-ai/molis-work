import { actionReferenceOf, isExactAction, isRecord, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import {
  ActionError,
  actionErrorFromAvailability,
  bindActionClient,
  exactActionView,
  LOCAL_PERSON_ACTOR_ID,
  PERSONAL_SPACE_PROJECT_ID,
  wasSetOffByItself,
  type ActionCallContext,
  type ActionClient,
  type ActionReference,
  type ActionView,
  type BoundActionClient,
  type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { ALL_PLUGINS_SUBJECT_KEY, capability, permissionScopeKey, permissionSubjectOf, subjectKeyOf, WORK_RECORDS_READ_PERMISSION, type CallPrincipal, type PermissionGrantQuery, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { AGENT_SIDE_PANEL_PERMISSION, WORKSPACE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { agentPickReadsMaterials } from "@molis-ai/molis-work-contracts/services/agent-host";
import { knowledgeActions, knowledgeStandingAction } from "@molis-ai/molis-work-contracts/services/knowledge";
import { isMemoryLookUp, MEMORY_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/memory";
import { SESSIONS_HISTORY_PERMISSION } from "@molis-ai/molis-work-contracts/services/sessions";
import { SKILLS_PROVIDER_ID, SKILLS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/skills";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { assertActionInput, currentCallId, newCallId } from "@molis-ai/molis-work-kernel";
import { currentPluginInvocation, enclosingPluginsOf, workBehind } from "@molis-ai/molis-work-plugin-runtime";
import type { RoundReadsBy } from "@molis-ai/molis-work-service-assistant";
import { roundMemory, standsInKnowledge, type AgentMaterialReaders, type AgentStartAuthority, type TurnContextStarter } from "@molis-ai/molis-work-service-agent-host";
import { readConversationAttachment } from "@molis-ai/molis-work-service-materials";
import { currentNamedSkills, roundRoleSkills, roundSkillCatalog, type RoundSkillReaders } from "./agent-continuation-starts.js";
import type { AgentHostCompositionOptions } from "./agent-host-composition.js";
import {
  currentCallLocale,
  currentOriginalInput,
  nobodyThere,
  resolveTurnContextStarter,
  revokedUnlessHostClosing,
  mayReadFiles,
  runPlaces,
  startedBy,
} from "./agent-host-composition-helpers.js";
import { executorDelivery } from "./assistant/assistant-action-policy.js";
import { readCurrentRole, resolveRoleCharacter, spaceRoles } from "./characters-host.js";
import { shippedOwnerManifest } from "./host-surfaces.js";
import { authorizeMcpAction, authorizeMcpActions, prepareMcpActionReview } from "./mcp-action-client.js";
import { assertMemories, memoryForAgentRun, openedMemories } from "./memory/memory-host.js";
import { homeAgentDefinitions } from "./agent-definitions/instructions.js";
import { skillConsumerOf } from "./memory/memory-plugin-scene.js";
import { servicePermission } from "./permission-host.js";
import { declaredAndHeld } from "@molis-ai/molis-work-service-permissions";
import { ACTIONS_DELEGATE_PERMISSION, artifactReadCallers, carriedPermissions, hostServiceEffect } from "./plugin-callers.js";
import { RoundChanges, undoneFor } from "./plugin-changes.js";
import { connectedAccountServices, spacePlugins } from "./plugin-directory.js";
import { personTurnedOff } from "./person-settings/index.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { pluginPrompts } from "./plugin-instructions.js";
import { projectPluginRoles } from "./plugin-local-tools-service.js";
import { modelRoundLocale, replyLanguage, resolveConfiguredHome } from "./product-home.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess } from "./project-host-ports.js";
import type { MolisWorkLocalHost } from "./project-host.js";

export interface PluginRoundReport {
  reference: ExactActionReference;
  /** What goes with every call besides what the model gives: the model is not told of these fields, and what it says of them does not count. */
  input?: Readonly<Record<string, unknown>>;
  beforeEffect(): Promise<void>;
  assertCurrent(): void;
  accept(output: unknown): void;
}

/**
 * What sort of round is prepared. `conversation`: one of the plugin's own conversations (`agent.run.start`, `goOn`), the only sort that may be given the
 * side panel. The rest is of a piece of the plugin's work (`services.agents`): `reads` for a role that only reads, whose gateway then gives it what the
 * project's enabled parts offer to read, or nothing (`false`); `report`, bound apart from that to a single command of the installation for that round (2026-12-10);
 * `turn_context`, optional page/selection/object/work-subject context for non-Assistant rounds; and whose piece of work it is.
 */
export interface PluginRoundKind {
  conversation?: true;
  reads?: boolean;
  report?: PluginRoundReport;
  pieces_of_work?: ActionCallContext["pieces_of_work"];
  turn_context?: TurnContextStarter;
}

type RoundHost = Pick<HostActionClients & HostActionDirectory, "inspectActions" | "actionClient" | "homeActionClient"> & Partial<Pick<HostAuthorizationAccess, "permissions">>;

/** Filter the live catalog at discovery, invocation and every authority recheck. */
function scopedRoundHost(host: RoundHost, accepts: (view: ActionView) => boolean): RoundHost {
  return {
    inspectActions: async (caller, reference) => reference
      ? (await host.inspectActions(caller, reference)).filter(accepts)
      : [],
    actionClient: (reference, preparePlugins) => host.actionClient(reference, preparePlugins),
    homeActionClient: () => host.homeActionClient(),
    get permissions() { return host.permissions; },
  };
}

/** A project command on the provider's own data. External work can also be declared on a local_write via its services. */
export function isLocalReport(view: Pick<ActionView, "operation" | "action">): boolean {
  const action = view.action;
  return view.operation === "command" && action.effect === "local_write" && action.scope === "project" && !action.space && !action.external
    && action.audiences.includes("agent") && !action.required_actions?.length && !action.required_roles?.length
    && !action.agent_scenario?.review && !action.requires_trusted_decision && action.execution?.cost !== "metered"
    && action.permissions.every(permission => {
      const service = hostServiceEffect(permission);
      return permission === "storage:private" || service === "read"
        || (service === undefined && permission !== "actions:invoke" && permission !== ACTIONS_DELEGATE_PERMISSION);
    });
}

/** The action as the model is shown it: without the fields the plugin fills in itself. */
function withoutFixed(view: ActionView, fixed: PluginRoundReport["input"]): ActionView {
  const { properties, required, ...schema } = view.action.input_schema;
  if (!fixed || !isRecord(properties)) return view;
  const open = (name: unknown) => !Object.hasOwn(fixed, String(name));
  return { ...view, action: { ...view.action, input_schema: { ...schema, properties: Object.fromEntries(Object.entries(properties).filter(([name]) => open(name))), ...(Array.isArray(required) ? { required: required.filter(open) } : {}) } } };
}

/** The report has its own one-action catalog. The round's ordinary gateway and child rounds cannot use it. */
async function bindRoundReport(host: RoundHost, owner: HostPluginCaller, project: LocalHostProjectReference, actor: ActionCallContext, report: PluginRoundReport) {
  const ref = report.reference;
  const source = scopedRoundHost(host, view => isExactAction(view, ref)
    && view.provider.kind === "plugin" && view.provider.plugin_id === owner.plugin_id && view.provider.plugin_install_id === owner.install_id
    && view.provider.project_id === project.project_id && isLocalReport(view));
  const authorize = (signal?: AbortSignal) => authorizeMcpAction(source, { ...actor, signal }, ref, project, report.beforeEffect, report.assertCurrent);
  const { service, context } = await authorize();
  const view = await service.discoverOne(context, ref);
  if (!view) throw new ActionError("actions.forbidden", "Report action is not an authorized project write", { text_key: "common.error.forbidden" });
  if (!view.availability.available) throw actionErrorFromAvailability(view.availability);
  return { view: withoutFixed(view, report.input), async submit(input: unknown, signal: AbortSignal) {
    await report.beforeEffect();
    const live = await authorize(signal);
    const output = await live.service.invoke({ ...live.context, plugin_round_report: ref }, ref, report.input ? { ...(isRecord(input) ? input : {}), ...report.input } : input);
    live.context.assert_authority_current?.(ref);
    report.accept(output);
    return output;
  } };
}

/** Under what the person ticks the projects the personal space may read (`personal-access-http.ts`), and what is ticked now. */
const PERSONAL_TICKS = { scopeKey: permissionScopeKey({ kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }), subjectKey: `space:${PERSONAL_SPACE_PROJECT_ID}` };
const personalSpaceTicks = (service: { listGrantsSync(query: PermissionGrantQuery): readonly { readonly capability: string }[] }, effect: "allow" | "deny" = "allow") =>
  service.listGrantsSync({ ...PERSONAL_TICKS, capabilityPrefix: "space:", effect }).map(({ capability: tick }) => tick);

/** What the person's own content is read by whatever a catalog holds: their project's files, conversations in other AI tools, work records and connected accounts. */
const PERSONS_OWN = [WORKSPACE_READ_PERMISSION, SESSIONS_HISTORY_PERMISSION, WORK_RECORDS_READ_PERMISSION, PLUGIN_CONNECTIONS_PERMISSION] as const;
/** Whether a plugin may read the person's own content by this one, as it is asked when it reads itself. */
const readsBy = (service: Pick<UnifiedPermissionService, "check" | "holdsService">, plugin_uuid: string, space: string, permission: string): boolean =>
  permission === PLUGIN_CONNECTIONS_PERMISSION || permission === WORK_RECORDS_READ_PERMISSION
    ? service.holdsService({ plugin_uuid, space, permission, effect: permission === PLUGIN_CONNECTIONS_PERMISSION ? "external_send" : "read" }) : declaredAndHeld(service, plugin_uuid, space, [permission]);

/** Whether a plugin the briefing is done for is still enabled in `space` now (catalog reach when bound, else UPS enabled check). */
const pluginReachable = (host: Partial<Pick<MolisWorkLocalHost, "currentProjectPluginReach">>, service: Pick<UnifiedPermissionService, "check">, plugin: string, space: string): boolean => {
  const reach = host.currentProjectPluginReach?.(space);
  if (reach) return reach(plugin) === true;
  return service.check({
    scope: { kind: "partition", partitionId: space }, subject: { kind: "plugin", pluginUuid: plugin },
    caller: { principal: { kind: "plugin", plugin_uuid: plugin }, project_id: space },
    capability: capability.action("assistant.scheduled.run"), effect: "read",
  }).verdict !== "deny";
};

/** Whether all of `by` stands now, for the plugin and for those it had the round done for: what a round of an earlier Host read by, whose take-backs in between nobody counted. */
export function stillReadsBy(host: Pick<MolisWorkLocalHost, "permissions"> & Partial<Pick<MolisWorkLocalHost, "currentProjectPluginReach">>, plugin: string, others: readonly string[], projectId: string, by: Omit<RoundReadsBy, "over">): boolean {
  const service = host.permissions?.service;
  if (!service) return false;
  const ticks = by.ticks.length ? new Set(personalSpaceTicks(service)) : undefined;
  const initialDenies = projectId === PERSONAL_SPACE_PROJECT_ID ? new Set(by.denies ?? []) : undefined;
  const noNewDeny = !initialDenies || personalSpaceTicks(service, "deny").every(denied => initialDenies.has(denied));
  return pluginReachable(host, service, plugin, projectId)
    && by.permissions.every(permission => readsBy(service, plugin, projectId, permission)) && by.ticks.every(tick => ticks!.has(tick)) && noNewDeny
    && others.every(other => pluginReachable(host, service, other, projectId) && (by.shared ?? []).every(permission => readsBy(service, other, projectId, permission)));
}

/**
 * The hand-in of a round that a time of `owner`'s opened with the Assistant (`assistant.scheduled.run`): the report tool a plugin's own reading round
 * has, held to the same installation's own data. The round read as much as that plugin may, and every other it is done for (`given.plugins`), without what
 * is left alone (`given.without`); anything they read by that was taken back since it was asked for ends the hand-in, also when it was given again
 * meanwhile, and so does the plugin's own end (C-09).
 */
export async function scheduledRoundReport(localHost: Pick<MolisWorkLocalHost, "inspectActions" | "actionClient" | "homeActionClient" | "permissions" | "lifecycle"> & Partial<Pick<MolisWorkLocalHost, "currentProjectPluginReach" | "projectPluginReach" | "assistantStore">>, runtimeId: string,
  owner: HostPluginCaller, project: LocalHostProjectReference, asked: { readonly action: string; readonly input?: Readonly<Record<string, unknown>> }, given: { readonly plugins: readonly string[]; readonly without: readonly string[] }) {
  const service = localHost.permissions?.service, space = project.project_id;
  if (!service) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "common.error.unavailable" });
  const epoch = service.revocationEpoch(), call_id = currentCallId() ?? newCallId(), subjectOf = (plugin_uuid: string) => subjectKeyOf(permissionSubjectOf({ kind: "plugin", plugin_uuid }));
  const homeScope = permissionScopeKey({ kind: "home" }), scopes = [homeScope, permissionScopeKey({ kind: "partition", partitionId: space })];
  const holds = (permission: string) => readsBy(service, owner.plugin_id, space, permission);
  // One given during the round counts too: it reads by that from then on.
  const declared = owner.declaration.manifest.permissions.map(({ permission }) => permission), held = declared.filter(holds);
  const actorOf = (more: Partial<ActionCallContext> = {}): ActionCallContext => ({ ...(given.plugins.length ? { answers_plugins: given.plugins } : {}), actor_id: `agent:${runtimeId}`, call_id, project_id: space, audience: "agent", principal: { kind: "plugin", plugin_uuid: owner.plugin_id }, permissions: [], locale: currentCallLocale(owner), ...more });
  // What another plugin may not read of the person's own is left alone for it: known as every action names it, those that ask each plugin for it among them.
  const named = given.plugins.length ? new Set<string>([...PERSONS_OWN, ...(await localHost.inspectActions(actorOf(), project)).flatMap(view => view.action.explicit_plugin_permissions ?? [])]) : new Set<string>();
  const own = declared.filter(permission => named.has(permission) && !given.without.includes(permission)), shared = own.filter(permission => given.plugins.every(other => readsBy(service, other, space, permission)));
  const without = [...new Set([...given.without, ...own.filter(permission => !shared.includes(permission))])];
  // In the personal space it reads the projects the person ticked: one they untick ends the report as well, whichever it was reading and whenever they ticked it.
  const personal = space === PERSONAL_SPACE_PROJECT_ID, ticked = personal ? personalSpaceTicks(service) : [], denied = personal ? personalSpaceTicks(service, "deny") : [];
  const revoked = (plugin: string, permissions: readonly string[]) => permissions.some(permission =>
    scopes.some(scope => service.revokedSince(epoch, scope, subjectOf(plugin), capability.service(permission)))
    || (permission === WORK_RECORDS_READ_PERMISSION && (service.revokedSince(epoch, homeScope, subjectOf(plugin), capability.pluginContext)
      || service.revokedSince(epoch, homeScope, ALL_PLUGINS_SUBJECT_KEY, capability.pluginContext))));
  const takenBack = () => localHost.permissions?.service !== service || held.some(permission => !holds(permission)) || revoked(owner.plugin_id, declared)
    || given.plugins.some(other => !pluginReachable(localHost, service, other, space) || shared.some(permission => !readsBy(service, other, space, permission)) || revoked(other, shared))
    || personal && service.revokedSince(epoch, PERSONAL_TICKS.scopeKey, PERSONAL_TICKS.subjectKey, { prefix: "space:" });
  const stands = () => {
    owner.assertActive();
    if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Action runtime has closed", { text_key: "common.error.unavailable" });
    if (takenBack())
      throw new ActionError("actions.forbidden", "A permission was taken back from the plugin during the round", { text_key: "common.error.forbidden" });
  };
  const bind = async ({ session_id }: { readonly session_id: string }) => {
    const standsHere = () => {
      stands();
      if (localHost.assistantStore?.().ofSession(LOCAL_PERSON_ACTOR_ID, session_id)?.hands_in?.over === true) {
        throw new ActionError("actions.forbidden", "A permission was taken back from the plugin during the round", { text_key: "common.error.forbidden" });
      }
    };
    const actor = actorOf({ audit_actor_id: `agent:${runtimeId}:${session_id}`, runtime_session_id: session_id, assert_authority_current: standsHere, ...(without.length ? { reads_without: without } : {}) });
    const view = (await localHost.inspectActions(actor, project)).find(one => one.capability_id === asked.action && one.provider.plugin_install_id === owner.install_id);
    if (!view) throw new ActionError("actions.forbidden", "Report action is not one of the plugin's own", { text_key: "common.error.forbidden" });
    return bindRoundReport(localHost, owner, project, actor, {
      reference: actionReferenceOf(view), ...(asked.input ? { input: structuredClone(asked.input) } : {}),
      beforeEffect: async () => {
        standsHere();
        if (given.plugins.length && localHost.projectPluginReach) {
          const reach = await localHost.projectPluginReach(space);
          if (given.plugins.some(other => reach(other) !== true)) {
            throw new ActionError("actions.forbidden", "A permission was taken back from the plugin during the round", { text_key: "common.error.forbidden" });
          }
        }
        standsHere();
      },
      assertCurrent: standsHere, accept: () => {},
    });
  };
  return { bind, takenBack, without, reads_by: { permissions: held, ticks: ticked, ...(denied.length ? { denies: denied } : {}), ...(shared.length ? { shared } : {}) } };
}

/**
 * What one Plugin is allowed to start, resolved from its own declarations.
 *
 * A Plugin that declares no Agent gets an authority with no roles, so every
 * start attempt fails the first gate. A project with no workspace bound gets no
 * authorized directory, so it fails the third — both are true answers, and
 * neither invents a fallback.
 */
export async function startAuthority(
  runtime: MolisWorkProjectRuntime,
  pluginId: string,
  options: AgentHostCompositionOptions,
  caller?: HostPluginCaller,
  { conversation, reads, report, pieces_of_work, turn_context }: PluginRoundKind = {},
): Promise<AgentStartAuthority> {
  const { localHost, homeDirectory } = options;
  const locale = currentCallLocale(caller) ?? modelRoundLocale(homeDirectory);
  // A round's own calls are the plugin's that started it (113 W1-e), never the assistant's; the Characters listing, which no plugin
  // started, reads as the Host itself.
  const roundPrincipal: CallPrincipal = caller ? { kind: "plugin", plugin_uuid: caller.plugin_id } : { kind: "system" };
  // A plugin's Agent declarations come only from its running activation (PG-051 RAC-195). A call without one (the Characters host
  // listing actions) gets none: it lists what it may call, and a run of a plugin role finds no role and is refused.
  const declared = caller ? { manifest: caller.declaration.manifest.agent, prompts: pluginPrompts(caller.declaration) } : undefined;
  const manifest = caller?.declaration.manifest ?? shippedOwnerManifest(pluginId);
  // The Host's role resolver, for every plugin whose Agent runs here: for the role the person chose, which one the declaration keeps
  // (`own_role_only`) refuses where the round starts, and for a role its own round hands a part of the work to.
  const pluginRoles = caller && manifest?.agent ? projectPluginRoles(homeDirectory ?? resolveConfiguredHome(), runtime.project_id,
    pluginInstallRecords(runtime.store.db), () => localHost.shelf?.records() ?? []) : null;
  const original = currentOriginalInput(caller);
  const reference = { project_id: runtime.project_id, storage_key: runtime.store.path };
  const projectRecord = caller ? pluginInstallRecords(runtime.store.db).get(caller.install_id) : undefined;
  const record = caller ? projectRecord ?? localHost.shelf?.installation(caller.install_id) ?? null : null;
  // Whose attachments a round's pictures are: this installation's, in this project, or in the Home for a Home-level one (as its materials client keeps them).
  const attachmentOwner = caller ? { plugin_id: pluginId, install_id: caller.install_id, project_id: projectRecord ? runtime.project_id : null } : null;
  const named = currentNamedSkills(caller);
  const handed = executorDelivery(caller);
  // The round's number: the call that starts it (agent.run.start), else a new one. The Runtime calls its tools later, in its own loop,
  // outside that call, so the number goes into every tool call's context instead of being read from the scope.
  const callId = currentCallId() ?? newCallId();
  // The installation's own running call this start or check is made in, as every call the plugin makes keeps it (`plugin-actions-client.ts`
  // `dependencyCaller`): the plugins it came through stay in the question (C-11) and the installations whose artifacts it may read stay
  // as they were, so what the Host reads for it is never wider than the plugin's own call.
  const invocation = currentPluginInvocation(), outer = invocation && invocation.install_id === caller?.install_id ? invocation : undefined;
  // Whoever had this plugin start the round is given what comes of it, so what they may not read is kept from it (S-observation-records ⑭).
  const given = [...new Set([...(outer?.caller.answers_plugins ?? []), ...(enclosingPluginsOf(outer?.caller, pluginId).enclosing_plugins ?? [])])];
  const behind = workBehind(pieces_of_work ? { pieces_of_work } : outer?.caller), narrowed = reads !== undefined || report !== undefined;
  const starterContext = resolveTurnContextStarter(outer && "definition" in outer ? outer.caller.context_reader : undefined, turn_context);
  const starter = startedBy(invocation);
  const instruction = handed?.pageInstruction;
  const holds = servicePermission(() => localHost.permissions?.service, projectRecord ? runtime.project_id : null);
  // The round's tools read the project's files, and what they read comes back to the plugin: without that permission it is given no folder (decision 127).
  const permissions = localHost.permissions?.service;
  const without = outer?.caller.reads_without, readsFiles = mayReadFiles(permissions, caller && pluginId, runtime.project_id, without);
  const places = readsFiles ? await runPlaces(options, runtime.project_id) : { writable: [], directories: undefined, worktrees: async () => [] };
  // The installation's own call with its own grants: how a round reads as the plugin that starts it, never as the round or the person.
  const asPlugin: ActionCallContext | undefined = caller && record ? { actor_id: caller.actor_id, project_id: runtime.project_id, audience: "plugin", principal: roundPrincipal,
    // What the installation holds now, as the permission service answers it in its space (perm-11b).
    permissions: carriedPermissions(record.grants, permission => holds(record, permission)),
    host_plugin: caller, plugin_install_id: caller.install_id, call_id: callId, locale, ...enclosingPluginsOf(outer?.caller, pluginId), ...artifactReadCallers(outer?.caller, caller) } : undefined;
  // A read of the person's picks ends when the plugin stops or when the call that asked for it does.
  const readSignals = [caller?.signal, outer?.signal].filter((signal): signal is AbortSignal => signal !== undefined);
  const lookSetting = manifest?.agent?.conversation?.second_look?.setting;
  const readSignal = readSignals.length > 1 ? AbortSignal.any(readSignals) : readSignals[0];
  return {
    call_id: callId,
    ...(instruction ? { round_instructions: [instruction] } : {}),
    ...(handed?.task ? { executor_task: handed.task } : {}),
    ...(handed?.tells ? { caller_tells: handed.tells } : {}),
    undone: session_ids => undoneFor(homeDirectory ?? resolveConfiguredHome(), session_ids),
    assertMemories: (round, ids) => assertMemories(localHost, { project_id: runtime.project_id, consumer: "agent", plugin_id: pluginId, ...round }, ids),
    openedMemories: ({ session_id }, ids) => openedMemories(localHost, session_id, ids),
    reply_language: replyLanguage(locale),
    ...(caller && lookSetting ? { looksWanted: () => !personTurnedOff(homeDirectory ?? resolveConfiguredHome(), caller.install_id, lookSetting) } : {}),
    assertBeforeDispatch: () => {
      caller?.assertActive();
      if (localHost.lifecycle && localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Action runtime has closed", { text_key: "common.error.unavailable" });
    },
    ...(caller?.signal ? { revocationSignal: revokedUnlessHostClosing(caller.signal, localHost) } : {}),
    ...(original ? { original_input: original } : {}),
    ...(starterContext ? { turn_context: starterContext } : {}),
    // Read again before each look and act, so the person taking it back holds for a round under way.
    ...(conversation && record && starter && holds(record, AGENT_SIDE_PANEL_PERMISSION)
      ? { sidePanel: () => holds(record, AGENT_SIDE_PANEL_PERMISSION) }
      : conversation && record && starter && manifest?.permissions.some(({ permission }) => permission === AGENT_SIDE_PANEL_PERMISSION) ? { sidePanelOff: true as const } : {}),
    ...(starter ? { startedBy: starter } : {}), ...(nobodyThere(invocation) ? { nobody_there: true as const } : {}), ...behind,
    ...(caller && record ? { sessionInstallation: {
      generation: record.installation_generation,
      ...(localHost.assistantStore ? {
        async childSlot(session, subject, grant) {
          const reservation = sha256Json([subject, session, grant.version]);
          return localHost.assistantStore!().dispatchSlots(LOCAL_PERSON_ACTOR_ID).slot(session, reservation, () => {
            caller.assertActive();
            grant.assertCurrent();
          }, null);
        },
      } : {}),
    } } : {}),
    // The pictures a round of this installation brings are its own attachments, read by the platform (audit §6).
    ...(attachmentOwner ? { attachmentImage: async ref => (await readConversationAttachment(homeDirectory ?? resolveConfiguredHome(), attachmentOwner, ref, { as: "image" })).image! } : {}),
    manifest: declared?.manifest ?? { roles: [] },
    // A round works in a read-write folder or one of the Host's worktrees of the default directory, never in a read-only folder (SSC-15).
    authorizedDirectories: places.writable.map(folder => folder.canonical_path),
    ...(readsFiles ? {} : { noFolderFor: () => new ActionError("actions.plugin_permission", `Plugin does not declare or hold ${WORKSPACE_READ_PERMISSION}, so its rounds are given no project folder`, { text_key: "workbench.kernel.error.plugin-permission" }) }),
    ...(places.directories ? { directories: places.directories } : {}),
    worktrees: places.worktrees,
    // Called by agent-host once a start in a folder was checked, never by listing: a default location is made only to be used.
    ...(options.prepareDirectory ? { prepareFolder: async (canonicalPath: string) => {
      const folder = places.writable.find(item => item.canonical_path === canonicalPath);
      if (folder) await options.prepareDirectory!(runtime.project_id, folder.workspace_id, "write");
    } } : {}),
    prompts: declared?.prompts ?? [],
    // A round reads the shared catalog as the plugin that starts it, with its own grants (§3.1); only the Skills the Host's own delegation
    // named are read as the person who named them. The named list is the one the Host bound to this call, never anything in its input.
    ...(caller && record && asPlugin ? roundSkills({ client: localHost.actionClient(reference), plugin: asPlugin,
      ...(named?.named.from === "host" ? { delegated: { refs: named.named.refs, person: { actor_id: named.person.actor_id,
        project_id: runtime.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [SKILLS_READ_PERMISSION], call_id: callId, locale } } } : {}),
      named: named?.named.refs ?? [], consumer: skillConsumerOf(pluginId, runtime.project_id, homeDirectory) }, homeDirectory) : {}),
    // The person's picks for a round are read as the plugin itself would read them: the same two actions, with its own call and grants, marked `for_model` so pieces kept from AI are refused.
    ...(caller && asPlugin ? { materialReaders: pluginMaterialReaders(bindActionClient(localHost.actionClient(reference), () => ({ ...asPlugin, for_model: true as const, ...(readSignal ? { signal: readSignal } : {}) })), readSignal),
      sourceStands: pluginSourceStands(bindActionClient(localHost.actionClient(reference), () => ({ ...asPlugin, for_model: true as const, ...(caller.signal ? { signal: caller.signal } : {}) }))) } : {}),
    mcp_owner: { project_id: runtime.project_id, plugin_id: pluginId },
    space: () => {
      try { return spacePlugins(runtime.project_id, homeDirectory ?? resolveConfiguredHome()); }
      catch (error) { hostLog.warn("agent-host", "space_plugins_unreadable", error, { project_id: runtime.project_id }); throw error; }
    },
    connectedServices: () => {
      try { return connectedAccountServices(homeDirectory ?? resolveConfiguredHome()); }
      catch (error) { hostLog.warn("agent-host", "connected_services_unreadable", error, { project_id: runtime.project_id }); throw error; }
    },
    actions: roundActionPort({ localHost, homeDirectory, runtime, pluginId, caller, reference, roundPrincipal, callId, locale, behind, given, without, answered: options.answered, followJob: options.followJob, narrowed, reads, report }),
    ...(pluginRoles && caller ? { roles: () => spaceRoles(homeDirectory, caller.actor_id, runtime.project_id, pluginRoles), resolveCharacter: (choice, actorId) => resolveRoleCharacter(homeDirectory, actorId, runtime.project_id, choice, pluginRoles),
      readCharacter: (version, actorId) => readCurrentRole(homeDirectory, actorId, runtime.project_id, version, pluginRoles) } : {}),
    // The platform memory under the Agent work switch: the person's and this project's, where they apply.
    memory: context => memoryForAgentRun(localHost, { project_id: runtime.project_id, session_id: context.session_id, plugin_id: pluginId,
      ...(manifest?.memory_scene ? { memory_scene: manifest.memory_scene } : {}), ...(context.character ? { character: context.character } : {}),
      // The use is named by the plugin doing the work: the person's request is never cut into a label (decision 91).
      used_for: manifest?.name ?? pluginId }),
  };
}

interface RoundActionPortInput {
  readonly localHost: MolisWorkLocalHost;
  readonly homeDirectory: string | undefined;
  readonly runtime: MolisWorkProjectRuntime;
  readonly pluginId: string;
  readonly caller: HostPluginCaller | undefined;
  readonly reference: LocalHostProjectReference;
  readonly roundPrincipal: CallPrincipal;
  readonly callId: string;
  readonly locale: string | undefined;
  readonly behind: ReturnType<typeof workBehind>;
  readonly given: readonly string[];
  readonly without: ActionCallContext["reads_without"];
  readonly answered: AgentHostCompositionOptions["answered"];
  readonly followJob: AgentHostCompositionOptions["followJob"];
  readonly narrowed: boolean;
  readonly reads: boolean | undefined;
  readonly report: PluginRoundReport | undefined;
}

/** Builds the round's action gateway port: scoped discovery, undo tracking, review preparation and live re-authorization. */
function roundActionPort({ localHost, homeDirectory, runtime, pluginId, caller, reference, roundPrincipal, callId, locale, behind, given, without, answered, followJob, narrowed, reads, report }: RoundActionPortInput): NonNullable<AgentStartAuthority["actions"]> {
  return async (runtimeId, { validate, session, skillRound, memory, context, pieces_of_work, sent_from } = {}) => {
    // A round says whose work it is itself; a look outside of any goes by the call it is made in.
    // Whoever is given what comes of this conversation, in every round there, whoever began the round.
    const answers = new Set([...given, ...(session ? await answered?.(runtimeId, sent_from ?? session.session_id) ?? [] : [])]);
    answers.delete(pluginId);
    const forWork = { ...(pieces_of_work ? pieces_of_work.length ? { pieces_of_work } : {} : behind), ...(answers.size ? { answers_plugins: [...answers] } : {}), ...(without?.length ? { reads_without: without } : {}) };
    const runtimeMemory = memory ? { plugin_id: pluginId, current_scene: memory.current_scene, spaces: [...memory.spaces], ...(memory.skipped ? { skipped: [...memory.skipped] } : {}), ...(memory.character ? { character: memory.character } : {}) } : undefined;
    // `actor_id` selects the Agent's grants in this project. `principal` keeps the originating plugin, whose live permission decision
    // must also allow every action. A read-only round admits project reads and registered Home MCP tools only. The session is checked by the Host,
    // never one read from the request or the tool input: it scopes what the tools write and who is recorded as author (`agent:<runtime>:<session>`).
    const source = narrowed ? scopedRoundHost(localHost, view => reads === true && view.operation === "query"
      && view.action.effect === "read" && (view.action.scope === "project" || localHost.connectorMcp?.hasTool(view) === true)) : localHost;
    // `skill_round` is the Host's word about this round (§2.3): the grant resolution gets it, so the round's own reads of `system.skills` need
    // no separate 对外接入 grant, and the handler context gets it only on those calls. A tool call into any other
    // plugin's action never carries it, and nothing in the tool input can set it (S-skill-delegation §2.6). The round's memory scene and
    // class restrictions, and the selection a memory read is held to, travel the same way.
    // The text budget of the Skills the round picks for itself, from its model's window once the Runtime froze it (D-15; `budgetSkills`).
    let autoChars: number | undefined;
    // What it finds, checks and puts before the person includes what must be asked each time (C-08); only the call the person approved runs it.
    const asks = narrowed || wasSetOffByItself(forWork.pieces_of_work) ? {} : { asks_person: true as const };
    const baseCaller = (signal?: AbortSignal, memorySelection?: { assert_current(): void }): ActionCallContext => ({
      actor_id: `agent:${runtimeId}`, call_id: callId,
      project_id: runtime.project_id, audience: "agent", principal: roundPrincipal, permissions: [], locale, ...forWork,
      ...(skillRound ? { skill_round: { ...structuredClone(skillRound), ...(autoChars === undefined ? {} : { auto_chars: autoChars }) } } : {}),
      ...(memorySelection ? { memory_context_selection: memorySelection } : {}), ...(runtimeMemory ? { runtime_memory: structuredClone(runtimeMemory) } : {}),
      ...(session ? { runtime_session_id: session.session_id, audit_actor_id: `agent:${runtimeId}:${session.session_id}` } : {}), ...(signal ? { signal } : {}),
      ...(context ? { context_reader: context } : {}),
    });
    // What the person can take back runs without asking them, as with the Assistant; not in a round held to less than that, nor where nobody was there to have it done.
    const store = localHost.assistantStore, changes = session && store && !narrowed && !wasSetOffByItself(forWork.pieces_of_work)
      ? new RoundChanges(homeDirectory ?? resolveConfiguredHome(), runtime.project_id, session.session_id, view => store().policies.runsUnasked(view, roundPrincipal, runtime.project_id)) : undefined;
    const checkBefore = async () => { caller?.assertActive(); await validate?.(); caller?.assertActive(); };
    const checkSync = (signal?: AbortSignal, memorySelection?: { assert_current(): void }) => () => {
      caller?.assertActive(); signal?.throwIfAborted(); memorySelection?.assert_current();
      if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Action runtime has closed", { text_key: "common.error.unavailable" });
    };
    const current = async (signal?: AbortSignal, action?: ExactActionReference, memorySelection?: { assert_current(): void }, asking = true) => {
      const authorized = await authorizeMcpActions(source, { ...baseCaller(signal, memorySelection), ...(asking && asks) }, reference, checkBefore, checkSync(signal, memorySelection));
      return { ...authorized, context: action?.provider_id === SKILLS_PROVIDER_ID ? authorized.context : withoutSkillRound(authorized.context) };
    };
    const currentOne = async (action: ActionReference, signal?: AbortSignal, memorySelection?: { assert_current(): void }) => {
      const authorized = await authorizeMcpAction(source, { ...baseCaller(signal, memorySelection), ...asks }, action, reference, checkBefore, checkSync(signal, memorySelection));
      return { ...authorized, context: action.provider_id === SKILLS_PROVIDER_ID ? authorized.context : withoutSkillRound(authorized.context) };
    };
    // A narrowed round is told of the person's memory cards as any other and opens them itself. That look-up is the platform's, handed to the round beside
    // its actions and authorized alone: it is no action of the round's, and nothing the round calls is given the right to it (S-task-grant-subjects).
    const alone = scopedRoundHost(localHost, view => isMemoryLookUp({ capability_id: view.capability_id, provider_id: view.provider.provider_id }));
    const look = async (action: ActionReference, signal?: AbortSignal, memorySelection?: { assert_current(): void }) => {
      const { service, context } = await authorizeMcpAction(alone, baseCaller(signal, memorySelection), action, reference, checkBefore, checkSync(signal, memorySelection));
      return { service, context: withoutSkillRound(context) };
    };
    const ownMemory = narrowed && runtimeMemory ? await roundMemory({
      discoverOne: async action => { const { service, context } = await look(action); return service.discoverOne(context, action); },
      invoke: async (action, input, signal, memorySelection) => { memorySelection?.assert_current(); const { service, context } = await look(action, signal, memorySelection); return service.invoke(context, action, input); },
    }, runtime.project_id) : undefined;
    // What may start work that goes on by itself, as it was found: said again by the call that starts it.
    const starters = new Map<string, ActionView>(), named = ({ capability_id, provider_id }: ExactActionReference) => JSON.stringify([provider_id, capability_id]);
    const noted = <View extends ActionView | undefined>(view: View): View => { if (view?.action.background_job) starters.set(named(actionReferenceOf(view)), view); return view; };
    const lookUp = async (action: ActionReference) => { const authorized = await currentOne(action); return noted(await authorized.service.discoverOne(authorized.context, action)); };
    /** A change runs without asking only while its undo is offered as well: that is looked up with it. */
    const withUndo = async (view: ActionView | undefined) => {
      if (!changes || !view) return view;
      const { capability_id, provider: { provider_id } } = view, undo = RoundChanges.undoOf(view);
      changes.one({ capability_id, provider_id }, view);
      if (undo) changes.one(undo, await lookUp(undo).catch(() => undefined));
      return view;
    };
    return {
      ...(ownMemory ? { memory: ownMemory } : {}),
      ...(report && caller && session ? { bindRoundReport: () => bindRoundReport(localHost, caller, reference,
        { ...withoutSkillRound(baseCaller()), assert_authority_current: checkSync() },
        { ...report, beforeEffect: async () => { await checkBefore(); await report.beforeEffect(); } }) } : {}),
      budgetSkills: chars => { autoChars = chars; },
      // Memories are looked up and kept with the round's own tools, as the Assistant's are: a second way in would be held to less, and offer what no AI may do.
      discover: async () => { const authorized = await current(), views = (await authorized.service.discover(authorized.context)).filter(view => view.provider.provider_id !== MEMORY_PROVIDER_ID); views.forEach(noted); return changes?.all(views) ?? views; },
      discoverOne: async action => withUndo(await lookUp(action)),
      ...(changes ? { direct: (view: ActionView) => changes.direct(view) } : {}),
      prepareReview: async (view, input, automaticPolicy) => {
        const held = await prepareMcpActionReview(localHost, { actor_id: `agent:${runtimeId}`, call_id: callId,
          project_id: runtime.project_id, audience: "agent", principal: roundPrincipal, permissions: [], locale, ...forWork, ...asks, ...(session ? { runtime_session_id: session.session_id, audit_actor_id: `agent:${runtimeId}:${session.session_id}` } : {}) }, view, input, reference,
          checkBefore, () => {
            caller?.assertActive(); if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Action runtime has closed", { text_key: "common.error.unavailable" });
          });
        if (automaticPolicy !== "reversible") return held;
        await withUndo(view);
        return { ...held, beforeEffect: async () => { await held.beforeEffect(); await withUndo(view); } };
      },
      invoke: async (action, input, signal, memorySelection, review, holdRead, step) => {
        memorySelection?.assert_current();
        const authorized = await current(signal, action, memorySelection, review !== undefined);
        const { context } = authorized, view = changes?.known(action);
        const output = await authorized.service.invoke({ ...context, reviewed_account: review?.reviewedAccount,
          ...(holdRead && context.skill_round ? { skill_round: { ...context.skill_round, hold_read: holdRead } } : {}),
          assert_authority_current: (ref, required) => {
            review?.assertCurrent(); context.assert_authority_current?.(ref, required);
          } }, action, input);
        if (view) changes!.made(view, input, output, step);
        const started = caller && session && !narrowed ? starters.get(named(action)) : undefined;
        if (started) await followJob?.(caller!, sent_from ?? session!.session_id, started, output, checkSync());
        return output;
      },
      check: async (action, input) => checkActionInput(await currentOne(action), action, input),
    };
  };
}

/** An input checked as dispatch will check it, against the action as this grant discovers it now; runs nothing. */
async function checkActionInput(authorized: { context: ActionCallContext; service: Pick<ActionClient, "discover"> & Partial<Pick<ActionClient, "discoverOne">> }, reference: ExactActionReference, input: unknown): Promise<void> {
  const view = await exactActionView(authorized.service, authorized.context, reference);
  if (!view) throw new ActionError("actions.missing", "The original Agent action is no longer accessible", { text_key: "workbench.agent-review.operation-missing" });
  assertActionInput(view.action.input_schema, input);
}

/** The round's `skill_round` stays on the Host's own `system.skills` calls: no other action's handler sees it (§2.6, S-skill-delegation). */
function withoutSkillRound(context: ActionCallContext): ActionCallContext {
  if (context.skill_round === undefined) return context;
  const rest = { ...context };
  delete rest.skill_round;
  return rest;
}

/**
 * The reads of a round's picks (`AgentStartAuthority.materialReaders`), with the starting plugin's own call: the actions and inputs the
 * plugin would use itself, so a pick it could not read itself is not read for it. A picked definition is found through the same
 * read-only symbols action the plugin's own picker lists them with (`workspace:read`; S-code-intelligence).
 */
function pluginMaterialReaders(actions: BoundActionClient, signal: AbortSignal | undefined): AgentMaterialReaders {
  return { materials: input => actions.invoke(materialsActions.read, input), knowledge: input => actions.invoke(knowledgeActions.read, input),
    symbols: input => actions.invoke(workspaceReadActions.symbols, input), ...(signal ? { signal } : {}) };
}

/**
 * Whether the plugin can still read a source an earlier round of its conversation was told of (`AgentStartAuthority.sourceStands`). Any
 * other piece than a file goes through the knowledge service, which refuses an archived or excluded one too, reads its heading alone and keeps
 * no record of a look.
 */
function pluginSourceStands(actions: BoundActionClient): NonNullable<AgentStartAuthority["sourceStands"]> {
  const stands = standsInKnowledge(input => actions.invoke(knowledgeStandingAction, input));
  return ref => agentPickReadsMaterials(ref) ? actions.invoke(materialsActions.read, { ref, mode: "head" }) : stands(ref.subject);
}

/** One round's reads of the shared catalog: what it may freeze, and the Skills its role works with. */
function roundSkills(readers: RoundSkillReaders, home: string | undefined) {
  const sceneSkills = readers.consumer === "agent" || !readers.plugin.permissions.includes(SKILLS_READ_PERMISSION) ? [] :
    homeAgentDefinitions(home ?? resolveConfiguredHome()).skills.scene(readers.plugin.project_id ?? "home", readers.consumer).skills;
  return { skillCatalog: roundSkillCatalog(readers), roleSkills: roundRoleSkills(readers), sceneSkills };
}
