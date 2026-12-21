import type { IncomingMessage } from "node:http";
import { inDirectoryPass, resolutionError, resolveAction, type ActionResolution, type ActionResolutionSource, type ActionSelection } from "@molis-ai/molis-work-kernel";
import { entryUserAction, webEntryMessage } from "./entry-user-action.js";
import { captureWebSessionAuthority } from "./web-sessions.js";
import { ActionError, READ_ONLY_EFFECTS, bindActionClient, narrowAllowedEffects, requireSynchronous, type ActionClient, type ActionCallContext, type ActionDefinition, type ActionProvider, type ActionReference, type BoundActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionUserAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { HostCapabilityDescriptor, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { holdsInstalledEdition } from "@molis-ai/molis-work-plugin-runtime";
import type { MolisWorkLocalHost } from "./project-host.js";
import { activeLocale, inLanguagePreview } from "./web-locale.js";
import { ACCOUNT_PROVIDER_ID, ACCOUNT_PERMISSIONS } from "@molis-ai/molis-work-service-account";
import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import { CHARACTER_ACTION_PERMISSIONS } from "@molis-ai/molis-work-module-characters";
import {
  CONNECTOR_ACCOUNT_PERMISSIONS,
  CONNECTOR_MANAGEMENT_READ,
  CONNECTOR_MANAGEMENT_WRITE,
  CONNECTOR_PROVIDER_ID,
  CONNECTOR_RECORDS_READ,
  EXTERNAL_MCP_PERMISSION,
  HOME_ACTION_PERMISSIONS,
  HOME_PROVIDER_ID,
  HOST_PROVIDER_ID,
  PLUGIN_INSTALL_PERMISSIONS,
  PLUGIN_INSTALL_PROVIDER_ID,
  WEB_SEARCH_MANAGE,
  WEB_SEARCH_QUERY,
} from "./local-provider-permissions.js";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { PLUGIN_CONSENT_PERMISSIONS, PLUGIN_CONSENT_PROVIDER_ID } from "./installed-plugin-consent-actions.js";
import { ASSISTANT_RULES_PROVIDER, ASSISTANT_RULE_ACTIONS, ASSISTANT_FOLLOW_UP_ACTIONS, ASSISTANT_RUNS_ACTIONS, assistantThreadActions } from "./assistant/assistant-line-actions.js";
import { FUNCTIONS_PROVIDER_ID, functionsActions, functionAuthoringActions, functionContextActions } from "@molis-ai/molis-work-module-judgment-rules";
import { projectRuntimeSettingOwner, runtimeSettingsActions } from "./project-guidance-actions.js";
import { materialOriginActions, materialRecentActions, partitionPluginActions, PROJECT_WORKSPACE_PROVIDER_ID, projectDirectoryActions, projectPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { PROJECT_GUIDANCE_PROVIDER_ID, PROJECT_GUIDANCE_READ_PERMISSION, PROJECT_GUIDANCE_WRITE_PERMISSION } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { MATERIALS_PROVIDER_ID, materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { SEARCH_PERMISSIONS, SEARCH_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/search";
import { ACCEPTANCE_DECIDE_PERMISSION, ACCEPTANCE_PROVIDER_ID, ACCEPTANCE_READ_PERMISSION, ACCEPTANCE_REPORT_PERMISSION } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { MAINLINE_ARRANGE_PERMISSION, MAINLINE_CONTROL_PERMISSION, MAINLINE_PLACE_PERMISSION, MAINLINE_PROVIDER_ID, MAINLINE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/mainline";
import { PLACEMENT_PERMISSIONS, PLACEMENT_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/placement";
import { MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/memory";
import { KNOWLEDGE_PERMISSIONS, KNOWLEDGE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/knowledge";
import { SESSIONS_PERMISSIONS, SESSIONS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/sessions";
import { ARTIFACT_ACTION_PERMISSIONS, ARTIFACTS_PROVIDER_ID } from "@molis-ai/molis-work-module-artifacts";
import { SURFACES_PROVIDER_ID, surfaceCompositionActions } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { SKILLS_PROVIDER_ID, SKILLS_PERMISSIONS, skillAuthoringActions, skillImportActions, skillWorkshopActions } from "@molis-ai/molis-work-contracts/services/skills";
import { APPEARANCE_PROVIDER_ID, APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION } from "@molis-ai/molis-work-contracts/platform/ui";
import { PLUGIN_DATA_EXPORT_PERMISSION, PLUGIN_DATA_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/plugin";
import { KIT_AGENT_DEFINITIONS_PROVIDER_ID, KIT_AGENT_MCP_PROVIDER_ID, KIT_AGENT_TOOLS_PROVIDER_ID, KIT_MCP_ACCESS_PROVIDER_ID, KIT_PROVIDER_ID, KIT_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/kit";
import type { PluginInstanceRecord, PluginManifest, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import { matchingActions } from "./local-host-project-line.js";
import { actionPermission, servicePermission } from "./permission-host.js";
import { carries } from "./plugin-callers.js";

/**
 * C-03/C-11: what the person carries to read their project's folders through the materials service. Not in `LOCAL_OWNER_PERMISSIONS`: before
 * Files retired, a folder read reached the person only through Files' installation grant, so no other route's cap held it, and it
 * still does not. The routes that read folders (the side panel's file source, the reader) add it to their own cap.
 */
export const MATERIALS_OWNER_PERMISSIONS: readonly string[] = materialsActions.read.action!.permissions;

const asks = (definitions: Iterable<{ readonly action?: { readonly permissions: readonly string[] } }>) =>
  [...definitions].flatMap(definition => definition.action?.permissions ?? []);

/**
 * What the person at this computer holds over each provider the Host registers itself, by the provider id it registers under
 * (PG-007 stage 4). A provider the Host registers with no entry here gives the person nothing, whatever permissions its actions
 * ask: holding `artifact:write` over Characters is not holding it over every Host action that asks for it.
 *
 * C-11: this directory holds only the platform's grants over its own providers. Plugin actions and scenes use their running installation.
 */
function ownerProviders(): ReadonlyMap<string, readonly string[]> {
  const entries: Array<readonly [string, readonly string[]]> = [
    [ARTIFACTS_PROVIDER_ID, ARTIFACT_ACTION_PERMISSIONS],
    [HOME_PROVIDER_ID, HOME_ACTION_PERMISSIONS],
    [ACCOUNT_PROVIDER_ID, ACCOUNT_PERMISSIONS],
    [APPEARANCE_PROVIDER_ID, [APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION]],
    [CONNECTOR_PROVIDER_ID, [...CONNECTOR_ACCOUNT_PERMISSIONS, CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE, CONNECTOR_RECORDS_READ, PLUGIN_CONNECTIONS_PERMISSION, WEB_SEARCH_QUERY, WEB_SEARCH_MANAGE, KIT_READ_PERMISSION]],
    [PLUGIN_CONSENT_PROVIDER_ID, PLUGIN_CONSENT_PERMISSIONS],
    // Importing Skills is installing the package the import makes: the same provider, the person's own (batch 08, 08-8).
    // Writing a Skill of one's own is the same: the package of own Skills is installed here (batch 41).
    [PLUGIN_INSTALL_PROVIDER_ID, [...PLUGIN_INSTALL_PERMISSIONS, ...asks([...Object.values(skillImportActions), skillAuthoringActions.save, skillAuthoringActions.remove, skillAuthoringActions.draft])]],
    // Known answers, trying and sources: trying and 「告诉助理怎么改」 call the text model as well.
    [SKILLS_PROVIDER_ID, [...new Set([...SKILLS_PERMISSIONS, ...asks(Object.values(skillWorkshopActions))])]],
    // The AI kit and the Host's own reporters it gathers: the person's to read (specs/capability-pack/contract-design.md §4.7).
    [KIT_PROVIDER_ID, [KIT_READ_PERMISSION]],
    // What a surface can be composed from reads the person's own Skill catalog (62-3).
    [SURFACES_PROVIDER_ID, asks(Object.values(surfaceCompositionActions))],
    // The mainline service asks the providers again as the person; a command's own action is still authorized on its own.
    [MAINLINE_PROVIDER_ID, [MAINLINE_READ_PERMISSION, MAINLINE_CONTROL_PERMISSION, MAINLINE_PLACE_PERMISSION, MAINLINE_ARRANGE_PERMISSION]],
    // Requirements and acceptance: the person reads, writes what is asked, and is the only one who accepts or returns.
    [ACCEPTANCE_PROVIDER_ID, [ACCEPTANCE_READ_PERMISSION, ACCEPTANCE_REPORT_PERMISSION, ACCEPTANCE_DECIDE_PERMISSION]],
    [KIT_AGENT_TOOLS_PROVIDER_ID, [KIT_READ_PERMISSION]],
    [KIT_AGENT_DEFINITIONS_PROVIDER_ID, [KIT_READ_PERMISSION]],
    [KIT_AGENT_MCP_PROVIDER_ID, [KIT_READ_PERMISSION]],
    [KIT_MCP_ACCESS_PROVIDER_ID, [KIT_READ_PERMISSION]],
    [PROJECT_GUIDANCE_PROVIDER_ID, [PROJECT_GUIDANCE_READ_PERMISSION, PROJECT_GUIDANCE_WRITE_PERMISSION]],
    [FUNCTIONS_PROVIDER_ID, asks([...Object.values(functionsActions), ...Object.values(functionAuthoringActions), ...Object.values(functionContextActions)])],
    [projectRuntimeSettingOwner.provider_id, asks(Object.values(runtimeSettingsActions))],
    [PROJECT_WORKSPACE_PROVIDER_ID, asks([...Object.values(projectDirectoryActions), ...Object.values(projectPluginActions), ...Object.values(partitionPluginActions), ...Object.values(materialRecentActions), ...Object.values(materialOriginActions)])],
    // The platform's materials service reads the person's own project folders, as Files did for them (Files retirement, BSH-08).
    [MATERIALS_PROVIDER_ID, [...MATERIALS_OWNER_PERMISSIONS, ...asks([materialsActions.open, materialsActions.capture])]],
    [CHARACTER_PLUGIN_ID, CHARACTER_ACTION_PERMISSIONS],
    [ASSISTANT_RULES_PROVIDER, asks([...Object.values(ASSISTANT_RULE_ACTIONS), ...Object.values(ASSISTANT_FOLLOW_UP_ACTIONS), ...Object.values(ASSISTANT_RUNS_ACTIONS), ...Object.values(assistantThreadActions)])],
    [SEARCH_PROVIDER_ID, SEARCH_PERMISSIONS],
    // Platform directory: these two providers also expose model-backed actions to the person.
    [KNOWLEDGE_PROVIDER_ID, [...KNOWLEDGE_PERMISSIONS, "model:invoke"]],
    [SESSIONS_PROVIDER_ID, [...SESSIONS_PERMISSIONS, "model:invoke"]],
    [PLACEMENT_PROVIDER_ID, PLACEMENT_PERMISSIONS],
    [MEMORY_PROVIDER_ID, MEMORY_PERMISSIONS],
    // Unified plugin data sections and read-only business export (Audit #7, PEQ-09).
    [PLUGIN_DATA_PROVIDER_ID, [PLUGIN_DATA_EXPORT_PERMISSION]],
  ];
  const providers = new Map<string, readonly string[]>();
  for (const [provider, permissions] of entries) providers.set(provider, [...new Set([...providers.get(provider) ?? [], ...permissions])]);
  return providers;
}

const providers = ownerProviders();

/**
 * What the person holds over the Host-registered provider `providerId`, for an action that asks `asked`. The Host's own provider
 * (`HOST_PROVIDER_ID`) is only ever registered by Host code, so the person holds what each of its actions asks; the route's cap
 * still narrows it. An external MCP server's tools register one provider per connection or per plugin and server (`#mcp:`):
 * the person holds the external MCP permission and `connections:use` over those, and nothing else.
 */
export function localOwnerPermissionsOver(providerId: string, asked: readonly string[] = []): readonly string[] {
  if (providerId === HOST_PROVIDER_ID) return asked;
  // Platform provider-id format (ActionProvider): bound MCP tools hold just these two connection permissions (C-11).
  return providers.get(providerId) ?? (providerId.includes("#mcp:") ? [EXTERNAL_MCP_PERMISSION, PLUGIN_CONNECTIONS_PERMISSION] : []);
}

/**
 * The person's platform permissions before a route narrows them. Plugin permissions are resolved for the caller's running installations.
 * Each platform action still requires the person's grant over its provider.
 */
export const LOCAL_OWNER_PERMISSIONS: readonly string[] = [...new Set([
  EXTERNAL_MCP_PERMISSION, PLUGIN_CONNECTIONS_PERMISSION,
  ...[...providers].flatMap(([provider, held]) =>
    provider === MATERIALS_PROVIDER_ID ? held.filter(permission => !MATERIALS_OWNER_PERMISSIONS.includes(permission)) : held),
])];

type LocalActionMetadata = ReturnType<MolisWorkLocalHost["inspectActionMetadata"]>[number];

/** Host-issued request-local owner fence; never populated from page input. */
export interface LocalWebStageRead {
  readonly manifest: PluginManifest;
  readonly install_id: string;
  readonly installation_generation: string;
  readonly scope: "home" | "project";
  assertCurrent(): void;
  /** Keep a successful read's authority check until the whole page is ready to send. */
  onRead?(check: () => void): void;
}

/** What the Host's own entry adds to the person's call: the file the person handed it (an import), never any authority. */
export type LocalWebEntry = Pick<ActionCallContext, "original_file"> & { readonly user_action?: () => ActionUserAction; readonly stage_read?: LocalWebStageRead; readonly assertCurrent?: () => void };

export function localPersonCaller(reference: LocalHostProjectReference | undefined, permissions: readonly string[], signal?: AbortSignal,
  originalFile?: ActionCallContext["original_file"]): ActionCallContext {
  const locale = activeLocale();
  return { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: reference?.project_id ?? null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...permissions], signal,
    ...(locale ? { locale } : {}), ...(originalFile ? { original_file: originalFile } : {}),
    ...(inLanguagePreview() ? { allowed_effects: READ_ONLY_EFFECTS } : {}) };
}

/** A Runtime provider's authority always comes from its installation, never from the person's Host grants. */
function ownerReaches(provider: ActionProvider, permissions: readonly string[], ownerCap: readonly string[]): boolean {
  if (provider.plugin_install_id !== undefined) return false;
  const held = localOwnerPermissionsOver(provider.provider_id, permissions);
  return permissions.every(permission => ownerCap.includes(permission) && held.includes(permission));
}

const localAuthorityRefused = () => new ActionError("actions.forbidden", "Local action grant expired", { text_key: "workbench.installed.error.permission-expired" });

function localWebCaller(reference: LocalHostProjectReference | undefined, builtinPermissions: readonly string[], signal?: AbortSignal, entry: LocalWebEntry = {}) {
  const sessionCurrent = captureWebSessionAuthority();
  sessionCurrent();
  entry.assertCurrent?.();
  signal?.throwIfAborted();
  // What a handler sends back to be shown follows the page the call came from; a call no page made keeps the handler's default.
  const caller = localPersonCaller(reference, builtinPermissions, signal, entry.original_file);
  return { caller, sessionCurrent };
}

async function localWebActionContextWithCatalog(host: MolisWorkLocalHost, reference: LocalHostProjectReference | undefined,
  builtinPermissions: readonly string[], signal?: AbortSignal, entry: LocalWebEntry = {}, stageAction?: ActionDefinition): Promise<{ caller: ActionCallContext; catalog: readonly LocalActionMetadata[] }> {
  const { caller, sessionCurrent } = localWebCaller(reference, builtinPermissions, signal, entry);
  // Inspection activates the actual project providers. Metadata alone never supplies a grant.
  const catalog = await host.inspectPreparedActionMetadata(caller, reference);
  signal?.throwIfAborted();
  const repository = reference ? await host.withProject(reference, runtime => pluginInstallRecords(runtime.store.db)) : undefined;
  return { caller: localWebAuthority(host, reference, caller, sessionCurrent, catalog, repository, host.shelf?.records() ?? [], entry, stageAction), catalog };
}

/** Only the authenticated local-user transport uses this adapter; it is not an Agent/MCP grant resolver. */
export async function localWebActionContext(host: MolisWorkLocalHost, reference: LocalHostProjectReference | undefined,
  builtinPermissions: readonly string[], signal?: AbortSignal, entry: LocalWebEntry = {}, stageAction?: ActionDefinition): Promise<ActionCallContext> {
  return (await localWebActionContextWithCatalog(host, reference, builtinPermissions, signal, entry, stageAction)).caller;
}

/** The local owner's context in a project (or in none): Shelf's routes and the Home's overview build it the same way. */
export const localOwnerContext = (host: MolisWorkLocalHost, project: LocalHostProjectReference | undefined) => localWebActionContext(host, project, LOCAL_OWNER_PERMISSIONS);

/** Restrict an existing person's project call to the Home directory. Both scopes must still authorize each child. */
export async function restrictLocalCallerToHome(host: MolisWorkLocalHost, origin: ActionCallContext): Promise<ActionCallContext> {
  const base = { ...origin, project_id: null, user_action: undefined };
  const current = () => requireSynchronous(origin.assert_authority_current?.(), "Personal settings authority check must be synchronous");
  current();
  const metadata = await host.inspectPreparedActionMetadata(base);
  const home = localWebAuthority(host, undefined, base, current, metadata, undefined, host.shelf?.records() ?? []);
  const allowed = home.allowed_actions?.filter(ref => !origin.allowed_actions || origin.allowed_actions.some(original =>
    original.capability_id === ref.capability_id && (!original.provider_id || original.provider_id === ref.provider_id)));
  return { ...base, allowed_actions: allowed, validate_authority: async ref => {
    await origin.validate_authority?.(ref); await home.validate_authority?.(ref);
  }, assert_authority_current: (ref, required) => {
    requireSynchronous(origin.assert_authority_current?.(ref, required), "Adoption authority check must be synchronous");
    requireSynchronous(home.assert_authority_current?.(ref, required), "Personal settings authority check must be synchronous");
  } };
}

/** The homepage may use only registrations and installations that are already here: a Home owner not yet started adds none. */
export function openProjectPersonContext(host: MolisWorkLocalHost, reference: LocalHostProjectReference, store: LocalProjectDatabase, signal?: AbortSignal) {
  const { caller, sessionCurrent } = localWebCaller(reference, LOCAL_OWNER_PERMISSIONS, signal);
  const metadata = host.inspectActionMetadata(caller, reference);
  return { metadata, inspect: () => host.inspectActionMetadata(caller, reference), caller: localWebAuthority(host, reference, caller, sessionCurrent, metadata,
    pluginInstallRecords(store.db), host.shelf?.records() ?? []) };
}

/**
 * Building the authority is synchronous and checks every listed action's grants, so it is one directory pass: each installation record is read once
 * for it (not once per action and permission). The checks it hands out run later, each reading afresh.
 */
function localWebAuthority(...args: Parameters<typeof buildLocalWebAuthority>): ActionCallContext {
  return inDirectoryPass(() => buildLocalWebAuthority(...args));
}

/**
 * Stage-read authority: the owner's own actions, and another provider's only while the Host's one permission service lets the owner reach it,
 * asked as the owner in the caller's space (batch 113 P 0b; no Manifest list, no grant snapshot of its own). The check kept for later asks the
 * service again, so a person's revoke stops the next read (C-09).
 */
function stageReadAuthority(host: MolisWorkLocalHost, owner: LocalWebStageRead, reference: LocalHostProjectReference | undefined,
  accepted: readonly LocalActionMetadata[], sourceChecks: Map<LocalActionMetadata, () => void>): LocalActionMetadata[] {
  const ownActions = new Set(owner.manifest.actions?.map(action => `${action.capability_id}`));
  const permits = actionPermission(() => host.permissions?.service);
  const asOwner: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: reference?.project_id ?? null, audience: "plugin",
    principal: { kind: "plugin", plugin_uuid: owner.manifest.plugin_uuid }, permissions: [] };
  return accepted.filter(view => {
    if (ownActions.has(`${view.capability_id}`)) {
      return view.provider.plugin_id === owner.manifest.plugin_uuid && view.provider.plugin_install_id === owner.install_id
        && (owner.scope === "home" ? !view.provider.project_id : view.provider.project_id === reference?.project_id);
    }
    // Asked as the owner itself, carrying no permissions: the permission service answers from what the owner holds now (each held service
    // the action names, then the action in the space the owner works in), before listing and again before each read.
    if (!permits(asOwner, view, view.provider)) return false;
    sourceChecks.set(view, () => { if (!permits(asOwner, view, view.provider)) throw localAuthorityRefused(); });
    return true;
  });
}

function buildLocalWebAuthority(host: MolisWorkLocalHost, reference: LocalHostProjectReference | undefined, base: ActionCallContext, sessionCurrent: () => void,
  catalog: readonly LocalActionMetadata[], projectRepository: Pick<PluginRuntimeRepository, "list" | "get"> | undefined,
  homeInstalled: readonly PluginInstanceRecord[], entry: LocalWebEntry = {},
  stageAction?: ActionDefinition): ActionCallContext {
  const { permissions: builtinPermissions, signal } = base;
  sessionCurrent();
  signal?.throwIfAborted();
  const installed = projectRepository?.list() ?? [];
  // C-09/C-11: the Home owns the installation. Each instance contributes its own live state in its registered scope.
  const projectRecords = new Map(installed.filter(row => row.state === "running").map(row => [row.install_id, row]));
  const homeRecords = new Map(homeInstalled.filter(record => record.state === "running").map(record => [record.install_id, record]));
  // The installation a provider's grants come from is the one its registration names, not whatever its provider id looks like:
  // a plugin that ships with the Host registers under its plugin_id, and its Host-assembled providers share that id. A project's
  // Plugin Runtime registers with its project_id, the Home's without, and that selects the provider's instance.
  const inProject = (provider: ActionProvider) => Boolean(provider.project_id);
  const installOf = (provider: ActionProvider) => provider.plugin_install_id === undefined ? undefined
    : (inProject(provider) ? projectRecords : homeRecords).get(provider.plugin_install_id);
  // The person's own permissions reach only what the Host registers itself, and over each such provider only what the person holds
  // over that provider (PG-007): a permission held over Characters is not held over another Host action that asks for it. A
  // provider the Plugin Runtime registered, built in or not, names its installation, and is reached only through what that installation
  // declares and holds now: for each of its own permissions the permission service's answer (`servicePermission`, the same one the plugin's
  // own services read, in the space its Runtime runs for), so the person switching one off closes its actions here at once (S-15, C-09); a
  // platform service it declares is answered at the action's door instead (`carries`: `actions.plugin_permission`, 统筹 12-05 ruling A).
  const scopeMatches = (provider: ActionProvider, scope: "home" | "project") =>
    (!provider.project_id || provider.project_id === reference?.project_id) && (scope === "home" || !!reference);
  const holds = (provider: ActionProvider, install: PluginInstanceRecord, permission: string) => install.grants.includes(permission)
    && carries(permission, held => servicePermission(() => host.permissions?.service, provider.project_id ?? null)(install, held));
  // Consult UnifiedPermissionService for explicit `deny` overrides on a plugin's action/scene (`C-09`, `P1-06`).
  const deniedByPermissions = (provider: ActionProvider, cap: string): boolean => {
    const permissions = host.permissions?.service;
    if (!permissions || !provider.plugin_id) return false;
    const scope = provider.project_id
      ? { kind: "partition" as const, partitionId: provider.project_id }
      : { kind: "home" as const };
    const principal = { kind: "plugin" as const, plugin_uuid: provider.plugin_id };
    const decision = permissions.check({
      scope,
      subject: { kind: "plugin", pluginUuid: provider.plugin_id },
      caller: { principal, project_id: provider.project_id ?? null },
      capability: cap,
      effect: "read",
    });
    return decision.verdict === "deny" && decision.reasonKey === "permissions.deny.explicit";
  };
  const accept = (view: LocalActionMetadata, ownerCap: readonly string[]) => {
    if (!scopeMatches(view.provider, view.action.scope)) return false;
    if (ownerReaches(view.provider, view.action.permissions, ownerCap)) return true;
    const install = installOf(view.provider);
    return view.provider.kind === "plugin"
      && !!install && install.plugin_id === view.provider.plugin_id
      && view.action.permissions.every(permission => holds(view.provider, install, permission))
      && !deniedByPermissions(view.provider, capability.action(view.capability_id));
  };
  const accepted = catalog.filter(view => accept(view, builtinPermissions));
  // Scene-only plugins have no action from which to infer their local-user permissions. Inspect actual registrations using what the
  // installations declare, then accept only the matching running owner and only what it holds now.
  const candidates = [...new Set([...builtinPermissions, ...[...projectRecords.values(), ...homeRecords.values()].flatMap(row => row.grants)])];
  const scenes = host.inspectSceneMetadata({ ...base, permissions: candidates }, reference);
  signal?.throwIfAborted();
  const scenePermissions = scenes.flatMap(view => {
    const install = installOf(view.provider);
    if (!scopeMatches(view.provider, view.definition.scope) || view.provider.kind !== "plugin"
      || !install || install.plugin_id !== view.provider.plugin_id
      || deniedByPermissions(view.provider, capability.action(`scene:${view.definition.scene_id}`))) return [];
    return [...view.definition.permissions, ...view.definition.configuration_permissions ?? []].filter(permission => holds(view.provider, install, permission));
  });
  const owner = entry.stage_read;
  owner?.assertCurrent();
  const sourceChecks = new Map<LocalActionMetadata, () => void>();
  const authority = owner ? stageReadAuthority(host, owner, reference, accepted, sourceChecks) : accepted;
  const permissions = [...new Set([...builtinPermissions, ...accepted.flatMap(view => view.action.permissions), ...scenePermissions])];
  const stage = owner && stageAction && owner.manifest.ui.views?.some(view => view.stage_data?.action === stageAction.capability_id)
    ? authority.find(view => view.capability_id === stageAction.capability_id
      && view.provider.plugin_id === owner.manifest.plugin_uuid && view.provider.plugin_install_id === owner.install_id
      && (owner.scope === "home" ? !view.provider.project_id : view.provider.project_id === reference?.project_id)) : undefined;
  // Only the authenticated stage can inspect the person's wider metadata; execution keeps the original cap and refs.
  const metadata = stage ? catalog.filter(view => accepted.includes(view) || accept(view, LOCAL_OWNER_PERMISSIONS)) : [];
  const permissionSet = new Set(permissions);
  const acceptedActions = resolverOver(accepted, reference?.project_id);
  const metadataActions = metadata.length ? resolverOver(metadata, reference?.project_id) : undefined;
  const assertAuthority = (action?: ActionReference, required: readonly string[] = []) => {
    sessionCurrent();
    entry.assertCurrent?.();
    signal?.throwIfAborted();
    owner?.assertCurrent();
    if (!required.every(permission => permissionSet.has(permission))) throw localAuthorityRefused();
    if (!action) return;
    // The same answer the registry gives (W1-f): several providers and none named goes back to the caller as it is.
    const resolved = acceptedActions(action);
    if (resolved.kind === "ambiguous") throw resolutionError(resolved);
    let original = resolved.kind === "found" ? resolved.view : undefined;
    let ownerCap = builtinPermissions;
    if (!original && action.provider_id && metadataActions) {
      const inspected = metadataActions(action);
      original = inspected.kind === "found" ? inspected.view : undefined;
      ownerCap = LOCAL_OWNER_PERMISSIONS;
    }
    if (original) {
      sourceChecks.get(original)?.();
    }
    if (original && original.provider.plugin_install_id === undefined && accept(original, ownerCap)) return;
    const installId = original?.provider.plugin_install_id;
    const install = !installId || !original ? undefined : inProject(original.provider) ? projectRepository?.get(installId)
      : host.shelf?.installation(installId) ?? undefined;
    const held = original && installOf(original.provider);
    if (!original || !install || !held || !holdsInstalledEdition(install, held) || install.state !== "running" || install.plugin_id !== original.provider.plugin_id
      || !original.action.permissions.every(permission => holds(original.provider, install, permission))
      || deniedByPermissions(original.provider, capability.action(original.capability_id))) {
      throw localAuthorityRefused();
    }
  };
  return { ...base, permissions: Object.freeze(permissions),
    allowed_actions: Object.freeze(authority.map(view => Object.freeze({ capability_id: view.capability_id, provider_id: view.provider.provider_id }))),
    ...(stage && owner ? { stage_scene_metadata: Object.freeze({ actor_id: base.actor_id, audience: base.audience, project_id: base.project_id,
      entry: Object.freeze({ capability_id: stage.capability_id, provider_id: stage.provider.provider_id }),
      owner: Object.freeze({ plugin_id: owner.manifest.plugin_uuid, install_id: owner.install_id, installation_generation: owner.installation_generation, scope: owner.scope }),
      scenes: Object.freeze((owner.manifest.action_scenes ?? []).map(scene => Object.freeze({ scene_id: scene.scene_id, version: scene.version }))),
      actions: Object.freeze(metadata.map(view => Object.freeze({ capability_id: view.capability_id, provider_id: view.provider.provider_id }))) }) } : {}),
    validate_authority: assertAuthority,
    assert_authority_current: assertAuthority,
  };
}

/** `resolveAction` over one request's authorized rows: the row a reference means, or every candidate when it names no provider of several. */
function resolverOver(views: readonly LocalActionMetadata[], projectId: string | undefined) {
  const byIdentity = new Map<string, HostCapabilityDescriptor[]>(), viewOf = new Map<HostCapabilityDescriptor, LocalActionMetadata>();
  const identity = (reference: { readonly capability_id: string }) => JSON.stringify([reference.capability_id]);
  for (const view of views) {
    const descriptor: HostCapabilityDescriptor = { capability_id: view.capability_id, operation: view.operation, action: view.action, action_provider: view.provider };
    viewOf.set(descriptor, view);
    const bucket = byIdentity.get(identity(view));
    if (bucket) bucket.push(descriptor); else byIdentity.set(identity(view), [descriptor]);
  }
  const source: ActionResolutionSource = { candidates: reference => byIdentity.get(identity(reference)) ?? [] };
  return (action: ActionReference): Exclude<ActionResolution, { kind: "found" }> | { readonly kind: "found"; readonly view: LocalActionMetadata } => {
    const resolution = resolveAction(source, { project_id: projectId ?? null }, action);
    return resolution.kind === "found" ? { kind: "found", view: viewOf.get(resolution.descriptor)! } : resolution;
  };
}

/**
 * The person's own action client, for one request. Its calls share one authority snapshot, so a caller must not keep the client
 * across requests (in a cached handler, or a follow-up that runs later): a grant given later would stay out of its snapshot until
 * the process restarts. Someone acting for the person later (the Assistant's scheduled follow-up) binds a new client when it acts.
 */
export type LocalWebActionClient = BoundActionClient & {
  /** Authorized action declarations already prepared for this request's snapshot; callers still invoke through the dispatcher. */
  declaredMatching(select: ActionSelection): Promise<readonly LocalActionMetadata[]>;
};

export function bindLocalWebActions(host: MolisWorkLocalHost, reference: LocalHostProjectReference | undefined,
  builtinPermissions: readonly string[], entry: LocalWebEntry & { readonly signal?: AbortSignal } = {}): LocalWebActionClient {
  return boundLocalWebClient(host, reference, builtinPermissions, entry, caller => caller);
}

/**
 * The project's AI working for the person in one project, from a shell page's request: the person's own authority, narrowed to
 * `permissions`, with the `agent` audience, so a provider that keeps something from a project's AI until the person allows it
 * (external sessions behind the project's AI read permit, sessions-rebuild contract design §7.4) decides as it would for any agent.
 * It never reaches more than the person's call would. Onboarding reads the sessions it organizes this way (batch 35 item 1).
 */
export function bindLocalWebProjectAiActions(host: MolisWorkLocalHost, reference: LocalHostProjectReference,
  permissions: readonly string[], entry: LocalWebEntry & { readonly signal?: AbortSignal } = {}): BoundActionClient {
  return boundLocalWebClient(host, reference, permissions, entry, caller => ({ ...caller, audience: "agent", principal: { kind: "assistant" }, permissions: caller.permissions.filter(permission => permissions.includes(permission)) }));
}

/**
 * The person's client for one action a page reads by itself (a plugin's declared stage data, T-133): the same snapshot as
 * `bindLocalWebActions`, narrowed to that action. Its call carries only the permissions the action declares, of those the person's
 * local authority reaches, and reaches no other action; what the installation holds in the permission service, its generation and its running state are checked
 * as for any local call (`validate_authority`, and the dispatcher's own checks).
 */
export function bindLocalWebAction(host: MolisWorkLocalHost, reference: LocalHostProjectReference | undefined,
  definition: ActionDefinition, entry: LocalWebEntry & { readonly signal?: AbortSignal } = {}): BoundActionClient {
  const declared = definition.action.permissions;
  const same = (action: ActionReference) => action.capability_id === definition.capability_id;
  return boundLocalWebClient(host, reference, declared, entry, caller => {
    const owner = entry.stage_read;
    if (!owner) return { ...caller, permissions: caller.permissions.filter(permission => declared.includes(permission)), allowed_actions: (caller.allowed_actions ?? []).filter(same) };
    owner.assertCurrent();
    // The caller's synchronous check (`assertAuthority` above, made for this same `stage_read`) opens with this owner's fence and
    // runs only Host reads after it, so the fence is not run a second time here: every nested read of the stage passes this check,
    // and each fence re-serializes the whole Manifest. The asynchronous check keeps its own fence after the await.
    return { ...caller, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS),
      validate_authority: async target => { await caller.validate_authority?.(target); owner.assertCurrent(); } };
  }, definition);
}

/** Invoke one exact, Home-registered Catalog action as the person, without preparing a project runtime. */
export async function invokeLocalWebCatalogAction<Input, Output>(host: MolisWorkLocalHost, resolveProject: () => Promise<LocalHostProjectReference>,
  action: ActionDefinition<Input, Output> & { provider_id: string }, input: Input,
  authority: { signal: AbortSignal; sessionCurrent(): void; accountCurrent?(): void }): Promise<Output> {
  const assertSession = () => { authority.sessionCurrent(); authority.signal.throwIfAborted(); authority.accountCurrent?.(); };
  assertSession();
  const definition = { ...action }, ownerCap = [...definition.action.permissions];
  const catalog = host.projectCatalogActions;
  const registration = catalog.descriptor(definition), provider = registration?.action_provider;
  const metadata = registration?.action;
  if (!provider || provider.provider_id !== definition.provider_id || !metadata?.audiences.includes("user")
    || !ownerReaches(provider, metadata.permissions, ownerCap)) throw localAuthorityRefused();
  const permissions = metadata.permissions;
  const assertAuthority = (target: ActionReference = definition, required: readonly string[] = permissions) => {
    assertSession();
    if (catalog.descriptor(definition) !== registration) throw new ActionError("actions.provider_changed", "Action reloaded before effect", { text_key: "workbench.local.error.provider-changed" });
    if (target.capability_id !== definition.capability_id || target.provider_id !== definition.provider_id
      || !required.every(permission => permissions.includes(permission))) {
      throw localAuthorityRefused();
    }
  };
  const reference = await resolveProject();
  assertAuthority();
  return invokeWithLocalWebAuthority(catalog.client(reference), {
    ...localPersonCaller(reference, permissions, authority.signal), allowed_actions: [definition],
    validate_authority: target => { assertAuthority(target); }, assert_authority_current: assertAuthority,
  }, definition, input);
}

async function invokeWithLocalWebAuthority<Input, Output>(client: ActionClient, caller: ActionCallContext,
  definition: ActionDefinition<Input, Output>, input: Input, control?: Parameters<BoundActionClient["invoke"]>[2],
  transport?: Parameters<BoundActionClient["invoke"]>[3]): Promise<Output> {
  const result = await bindActionClient(client, () => caller).invoke(definition, input, control, transport);
  // A stage read's assertAuthority already opens with the same owner fence.
  caller.assert_authority_current?.(definition);
  return result;
}

/**
 * The person at this machine's page, for one request, after origin and control-token checks: carries the request's
 * authority snapshot and web-entry provenance (`entryUserAction`), never branching on plugin or action name.
 */
export function bindWebEntryActions(host: MolisWorkLocalHost, reference: LocalHostProjectReference, request: IncomingMessage): BoundActionClient {
  const message = webEntryMessage(request);
  return bindLocalWebActions(host, reference, LOCAL_OWNER_PERMISSIONS, { user_action: () => entryUserAction("web", reference.project_id, message) });
}

const preparedHostClients = new WeakMap<object, (reference?: LocalHostProjectReference) => ReturnType<MolisWorkLocalHost["homeActionClient"]>>();

/** Internal hook allowing `MolisWorkLocalHost` to supply an already-prepared action client without widening its public method signatures. */
export function registerPreparedHostClient(
  host: object,
  factory: (reference?: LocalHostProjectReference) => ReturnType<MolisWorkLocalHost["homeActionClient"]>,
): void {
  preparedHostClients.set(host, factory);
}

function boundLocalWebClient(host: MolisWorkLocalHost, reference: LocalHostProjectReference | undefined, builtinPermissions: readonly string[],
  entry: LocalWebEntry & { readonly signal?: AbortSignal }, narrow: (caller: ActionCallContext) => ActionCallContext, single?: ActionDefinition): LocalWebActionClient {
  let client: ReturnType<MolisWorkLocalHost["homeActionClient"]> | undefined;
  let preparedClient: ReturnType<MolisWorkLocalHost["homeActionClient"]> | undefined;
  let preparedOnce = false;
  const activeClient = () => {
    if (preparedOnce) {
      preparedOnce = false;
      return preparedClient ??= preparedHostClients.get(host)?.(reference) ?? (reference ? host.actionClient(reference) : host.homeActionClient());
    }
    return client ??= reference ? host.actionClient(reference) : host.homeActionClient();
  };
  // A bound client serves one request: its calls share one authority snapshot instead of inspecting the whole directory per call.
  // A grant revoked meanwhile is still refused, because every call re-reads its owner (validate_authority) and the dispatcher re-checks availability.
  let context: Promise<{ caller: ActionCallContext; catalog: readonly LocalActionMetadata[] }> | undefined;
  // Provenance belongs to this authenticated entry; it grants no permissions and never comes from an action input.
  const asEntry = (caller: ActionCallContext): ActionCallContext => entry.user_action ? { ...caller, user_action: entry.user_action() } : caller;
  const current = () => context ??= localWebActionContextWithCatalog(host, reference, builtinPermissions, entry.signal, entry, single)
    .then(snapshot => {
      preparedOnce = true;
      return { caller: narrow(snapshot.caller), catalog: snapshot.catalog };
    })
    .catch(error => { context = undefined; throw error; });
  const entrance = (caller: ActionCallContext, action: ActionReference) => {
    if (action.capability_id !== single?.capability_id) return false;
    const matches = (caller.allowed_actions ?? []).filter(ref => ref.capability_id === action.capability_id);
    return matches.length === 1 && (!action.provider_id || action.provider_id === matches[0]!.provider_id);
  };
  return {
    // What is available can depend on where the act came from (a tree decision needs the page's own provenance), so a discovery carries it too.
    discover: async () => {
      entry.stage_read?.assertCurrent();
      const { caller } = await current(), actionCaller = asEntry(caller), bound = activeClient();
      const views = await (entry.stage_read ? matchingActions(bound, actionCaller,
        (definition, provider) => entrance(caller, { ...definition, provider_id: provider.provider_id })) : bound.discover(actionCaller));
      entry.stage_read?.assertCurrent();
      return entry.stage_read ? views.filter(view => entrance(caller, { ...view, provider_id: view.provider.provider_id })) : views;
    },
    // The one view `discover` would list, under the same entrance rule.
    discoverOne: async action => {
      entry.stage_read?.assertCurrent();
      const { caller } = await current(), view = await activeClient().discoverOne(asEntry(caller), action);
      entry.stage_read?.assertCurrent();
      return view && (!entry.stage_read || entrance(caller, { ...view, provider_id: view.provider.provider_id })) ? view : undefined;
    },
    declaredMatching: async select => {
      entry.stage_read?.assertCurrent();
      const { caller, catalog } = await current();
      const allowed = new Set((caller.allowed_actions ?? []).map(ref => `${ref.provider_id ?? ""}\0${ref.capability_id}`));
      entry.stage_read?.assertCurrent();
      return catalog.filter(view => allowed.has(`${view.provider.provider_id}\0${view.capability_id}`)
        && (!entry.stage_read || entrance(caller, { ...view, provider_id: view.provider.provider_id }))
        && select(view, view.provider));
    },
    // A control (whose call this is still counting, say) joins this caller's checks the way every bound client joins it: at the
    // dispatcher's validation, its last synchronous check and each `beforeEffect` of the handler, up to the effect itself.
    invoke: async (definition, input, control, transport) => {
      const { caller } = await current();
      entry.stage_read?.assertCurrent();
      if (entry.stage_read && !entrance(caller, definition)) throw new ActionError("actions.forbidden", "Stage entry or provider differs from page binding", { text_key: "common.error.forbidden" });
      const result = await invokeWithLocalWebAuthority(activeClient(), asEntry(caller), definition, input, control, transport);
      entry.stage_read?.onRead?.(() => caller.assert_authority_current?.(definition));
      return result;
    },
  };
}
