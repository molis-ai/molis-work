import { PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import {
  ALL_PLUGINS_SUBJECT_KEY, ASSET_MANAGE_PERMISSIONS, ASSISTANT_ON_REQUEST, PERSONAL_CLIENT_PROMPT_KEY, capability as capabilities, editableAssetKindOf, isDirectHuman, isExternalRuntimeClient, permissionScopeKey, permissionSubjectOf, subjectKeyOf,
  WORK_RECORDS_READ_PERMISSION, type EffectClass, type PermissionCheckRequest, type PermissionDecision, type PermissionDenyFloor, type PermissionScope, type PermissionScopeKey,
  type PermissionSubject, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";

/**
 * What only the Host knows, asked through one port handed in when the service is built: never from the request or a caller's input (C-05).
 * Who is calling, the space they call from, the call itself and its one-time grant are on `request.caller` and `request.once_grant_id`.
 */
export interface PermissionHost {
  /** Work team project access narrows every caller, including a direct human. */
  projectAllows?(request: PermissionCheckRequest): boolean;
  /**
   * Whether the subject is enabled in this scope by the Host's own records; false is refused (C-09). A plugin is enabled while it is turned on
   * here; an outside MCP server only once the person added it here. An outside MCP client is enabled by the person's switch in the space
   * (`client:use`, read from the grants by the evaluator), so the Host answers false for one unless it is the Host's own Agent. A subject with
   * nothing to enable (the person, the assistant, a task, a site) is enabled.
   */
  enabled(subject: PermissionSubject, scope: PermissionScope, capability?: string): boolean;
  /**
   * The Layer 0 floors that need the file system, held for every subject, the person included: a path out of its folder's root or through a
   * link (`isPathInsideRoot` on the resolved path) and the other C-02..C-07 refusals.
   */
  pathFloor(request: PermissionCheckRequest): PermissionDenyFloor | undefined;
  /**
   * Whether the subject, enabled in this scope, holds `permission` now by the Host's own record of what its installation was granted. Only a
   * plugin holds one; anything the Host cannot answer is false.
   */
  holdsPermission(subject: PermissionSubject, scope: PermissionScope, permission: string): boolean;
  /**
   * What the personal space records about this version and that project (`push_targets`, batch 111-1): published there, or withdrawn (also one
   * still being withdrawn); undefined when it records nothing. Without this answer no read is ever given to a project.
   */
  publishing?(partitionId: string, assetUuid: string): "published" | "withdrawn" | undefined;
}

/** A stored row as the evaluation needs it. */
export interface GrantView {
  readonly grantId: string;
  readonly mcpIdentity?: string;
  readonly origin: "action_as_grant" | "explicit_grant";
}

/** The grants the evaluation may read; the service hands in its in-memory index. */
export interface GrantLookup {
  find(scopeKey: PermissionScopeKey, subjectKey: string, capability: string): { readonly allow?: GrantView; readonly deny?: GrantView };
  /** Spends a one-time grant bound to exactly this key and call; undefined when there is none to spend. */
  spendOnce(grantId: string, key: { scopeKey: PermissionScopeKey; subjectKey: string; capability: string; callId: string }): GrantView | undefined;
  /** The allow the person gave for one conversation (Runtime session) of an outside client; undefined when there is none. */
  conversation(scopeKey: PermissionScopeKey, subjectKey: string, capability: string, conversationId: string): GrantView | undefined;
}

/**
 * Who the in-scope defaults (steps 3–4) are for, once step 1 found the subject enabled: the enabled parts of one scope (§2.4 table). A site
 * and a desktop application pass only on a lasting grant. An outside MCP server the person added here (§2.3 ⑤, its adding is the grant for its
 * own tools, `mcp-tool:<id>:*`) is in scope for its own tools only. The runtime's own identity (`system`) stays inside the space its call came from.
 */
function inScope(request: PermissionCheckRequest): boolean {
  const { subject } = request;
  if (subject.kind === "browser" || subject.kind === "desktop_app") return false;
  // The whole-server grant covers this server's own tools and nothing else: not a Work action, a project folder or another server's tool.
  if (subject.kind === "mcp") return request.capability.startsWith(capabilities.mcpTool(subject.serverId, ""));
  if (subject.kind === "system") return request.scope.kind === "partition" && request.scope.partitionId === request.caller.project_id;
  return true;
}

/** The subject key of a partition's own settings: its trust tier, its folders' modes and, for the personal space, its cross-space switch. */
export const spaceSubjectKey = (partitionId: string) => `space:${partitionId}`;

const SERVICE_PREFIX = capabilities.service("");
/** One item of what the person is working on, as a plugin reads it: an ordinary read, with two switches above its own (`pluginContext`). */
const CONTEXT_ITEM_PREFIX = `${capabilities.pluginContext}:`;
/** The project's work records hold what the person was working on, so the context switches keep them back as well (decision 109). */
const WORK_RECORDS = capabilities.service(WORK_RECORDS_READ_PERMISSION);

const ASKS: ReadonlySet<EffectClass> = new Set(["external_send", "destructive"]);
const HOME_SCOPE_KEY = permissionScopeKey({ kind: "home" });
/**
 * The held services that reach this computer itself rather than the space's work (reading a page served on this computer, reading its local
 * tools, reading the person's own command files). At install the Home allow holds in every space the plugin is enabled in. Q3 project enable
 * writes only in that project, including for these services and `local_access`. A previous local or Home refusal still wins (C-09). Every
 * other held service is kept in, and read from, only the space the plugin was installed or enabled in (batch 113 P3 review: a Home allow of
 * any other service never reaches a space through this evaluation). The one place a Home allow is asked for a space is the Host's own
 * question about a Home-level plugin, whose agreements are kept in the Home scope (`holdsService` in `apps/local-host/src/permission-host.ts`):
 * it asks the Home scope only after the space answered with no explicit deny, so the person's refusal in the space comes first, and a plugin
 * not enabled in the Home is refused there (统筹 12-05 security review).
 */
export const THIS_COMPUTER_SERVICES: readonly string[] = ["materials:fetch_local", "local-tools:read", "commands:read"];
const THIS_COMPUTER_CAPABILITIES: ReadonlySet<string> = new Set(THIS_COMPUTER_SERVICES.map(permission => capabilities.service(permission)));
const deny = (floorId: PermissionDenyFloor, reason: string): PermissionDecision => ({ verdict: "deny", floorId, reasonKey: `permissions.deny.${reason}` });
const prompt = (effect: EffectClass): PermissionDecision => ({ verdict: "prompt", promptKey: `permissions.prompt.${effect}`, defaultLifespan: "permanent", allowedLifespans: ["permanent", "once"] });
const allowed = (grant: GrantView): PermissionDecision => ({ verdict: "allow", grantId: grant.grantId, via: grant.origin === "action_as_grant" ? "action_as_grant" : "persistent_grant" });

/** The folder a request writes into, named by its `dir:write:<dir_id>` capability. */
function folderOf(capability: string): string | undefined {
  const prefix = capabilities.dirWrite("");
  return capability.startsWith(prefix) ? capability.slice(prefix.length) : undefined;
}

/** Whether the personal space has ticked `other` (or every space) under its switch. */
function personalAllows(other: string, grants: GrantLookup): boolean {
  const scope = permissionScopeKey({ kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }), subject = spaceSubjectKey(PERSONAL_SPACE_PROJECT_ID);
  const on = (capability: string) => {
    const found = grants.find(scope, subject, capability);
    return Boolean(found.allow && !found.deny);
  };
  return on(capabilities.spaceCross) && (on(capabilities.spaceUse(other)) || on(capabilities.spaceUse("all")));
}

/** The space an outside MCP client's call works in: the space a partition call targets, or, for a Home-wide action, the space it comes from. */
const clientSpace = (request: PermissionCheckRequest): string | null =>
  request.scope.kind === "partition" ? request.scope.partitionId : request.caller.project_id;

/**
 * An outside MCP client is enabled in the space its call works in only while the person's switch for it there is on (`client:use`, batch 113
 * BLIND-14), or, for the conversation it was given in, while the person's "this conversation" answer on the personal-space card holds
 * (S-mcp-personal-binding). The switch turned off is a deny that overrides both. Without a space it is not enabled.
 */
function clientTurnedOn(request: PermissionCheckRequest, subjectKey: string, grants: GrantLookup): boolean {
  if (request.subject.kind !== "mcp_client") return false;
  const space = clientSpace(request);
  if (!space) return false;
  const scopeKey = permissionScopeKey({ kind: "partition", partitionId: space });
  const found = grants.find(scopeKey, subjectKey, capabilities.clientUse);
  if (found.deny) return false;
  if (found.allow) return true;
  const session = request.caller.runtime_session_id;
  return session !== undefined && grants.conversation(scopeKey, subjectKey, capabilities.clientUse, session) !== undefined;
}

/**
 * The personal space is never an outside client's by default (S-mcp-personal-binding): until the person answers, its first use there asks them
 * on a card in place ("allow" lasting first, "this conversation" second). Once they said no (a lasting deny on `client:use`), it is refused, not
 * asked again; turning the switch on in settings lifts that deny.
 */
function personalClientAsk(request: PermissionCheckRequest, subjectKey: string, grants: GrantLookup): PermissionDecision | undefined {
  if (request.capability !== capabilities.clientUse || request.subject.kind !== "mcp_client"
    || !isExternalRuntimeClient(request.subject.clientId) || clientSpace(request) !== PERSONAL_SPACE_PROJECT_ID) return undefined;
  const scopeKey = permissionScopeKey({ kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID });
  if (grants.find(scopeKey, subjectKey, capabilities.clientUse).deny) return undefined;
  return { verdict: "prompt", promptKey: PERSONAL_CLIENT_PROMPT_KEY, defaultLifespan: "permanent", allowedLifespans: ["permanent", "conversation"] };
}

/** The call targets the space it comes from (or the Home for a Home-wide caller): never another project, ticked or not. */
function sameSpace(request: PermissionCheckRequest): boolean {
  const target = request.scope.kind === "partition" ? request.scope.partitionId : null;
  return target === request.caller.project_id;
}

/**
 * C-11 between spaces: only where the personal space ticked the other one, or by the person's own hand. Across accounts is held by the Home
 * itself: one service serves one Home, and one Home is one account's (StorageSpace), so every scope it sees is the same account's.
 *
 * Scope boundary (Decision 88 D4, user 2026-12-08): this floor governs partition-to-partition cross-space data access (e.g. reading another
 * partition's overview or records), where the personal-space switch gates both AI and plugins. Personal-owned Home-registered assets
 * (`action.space === "personal"`, Home-wide Skills, and connected services) follow the companion single authoritative policy right below
 * (`canReachPersonalSpaceAsset` / `personalSpacePluginAllowed`), which exempts the person and all AI callers (assistant, workflow, external MCP)
 * and gates only plugin callers.
 */
function crossFloor(request: PermissionCheckRequest, person: boolean, grants: GrantLookup): PermissionDecision | undefined {
  const target = request.scope.kind === "partition" ? request.scope.partitionId : undefined, from = request.caller.project_id;
  if (target === undefined || from === null || target === from) return undefined;
  // The person's own cross-project push, move, reference or ⌘K jump is an act of theirs, ticked or not (§2.3 4);
  // for partition-to-partition access the switch gates AI and plugins (personal-space assets exempt AI per Decision 88 D4 below).
  if (person) return undefined;
  if (from === PERSONAL_SPACE_PROJECT_ID || target === PERSONAL_SPACE_PROJECT_ID) {
    return personalAllows(from === PERSONAL_SPACE_PROJECT_ID ? target : from, grants) ? undefined : deny("cross_space_not_allowed", "cross_space");
  }
  // Two ordinary spaces stay apart.
  return deny("cross_space_not_allowed", "cross_space");
}

/**
 * How a personal-space asset gates plugin callers (Decision 88 D4, user 2026-12-08):
 * - Person and AI callers (assistant, workflow, external MCP) are ALWAYS exempt for personal-space assets, even when the personal
 *   space has not ticked the caller's project (`D4`: upgrades `#2627` to a user ruling). Only plugin callers are gated.
 * - `"own_space_only"` (`action.space === "personal"`: Assistant rules, judgment rules, plugin drafts):
 *   not in the reverse direction of the personal-space switch; only a plugin running in the personal space itself
 *   (`projectId === PERSONAL_SPACE_PROJECT_ID`) may reach them (still subject to UPS enablement in
 *   `partition:personal`, `C-09`). Plugins of any other space (ticked or not) or in no space are refused (`C-11`).
 * - `"tick_shared"` (reverse direction of the personal-space switch: Home-wide Skills and connected services):
 *   Home-scoped plugins (`projectId === null`) and personal-space plugins may reach them; a plugin in another space `own`
 *   reaches them only while enabled in `own` (`C-09`) AND ticked by the personal space (`C-11`, queried through UPS `crossFloor`).
 */
export type PersonalSpaceAssetMode = "own_space_only" | "tick_shared";

/**
 * Decision 88 D4 (user 2026-12-08): person and AI callers (assistant, workflow, external MCP) are exempt from personal-space
 * asset gating; only plugin callers are gated.
 */
export function isPersonalSpaceAssetExempt(caller: Pick<ActionCallContext, "audience" | "principal">): boolean {
  return caller.audience !== "plugin" || caller.principal?.kind !== "plugin";
}

/**
 * Single authoritative UPS gate for a plugin subject reaching a personal-space asset (Decision 88 D4, `C-11`, `C-09`).
 * Consumed by both `actionPermission` (`"own_space_only"` for `action.space === "personal"`) and
 * `canReachPersonalSpaceAsset` / `pluginReachesPersonalSpace` (`"tick_shared"` for Home-wide Skills and connected services).
 */
export function personalSpacePluginAllowed(
  service: Pick<UnifiedPermissionService, "check"> | undefined,
  plugin: { readonly pluginUuid: string; readonly projectId: string | null; readonly callId?: string },
  capabilityId: string,
  mode: PersonalSpaceAssetMode,
): boolean {
  const own = plugin.projectId || null;
  if (mode === "own_space_only") {
    return own === PERSONAL_SPACE_PROJECT_ID;
  }
  if (!own || own === PERSONAL_SPACE_PROJECT_ID) return true;
  if (!service) return false;
  const principal = { kind: "plugin", plugin_uuid: plugin.pluginUuid } as const;
  const read = capabilities.action(capabilityId);
  const enabledHere = service.check({
    scope: { kind: "partition", partitionId: own },
    subject: permissionSubjectOf(principal),
    caller: { principal, project_id: own, call_id: plugin.callId },
    capability: read,
    effect: "read",
  }).verdict === "allow";
  const spaceAI = { kind: "assistant" } as const;
  return enabledHere && service.check({
    scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID },
    subject: permissionSubjectOf(spaceAI),
    caller: { principal: spaceAI, project_id: own, call_id: plugin.callId },
    capability: read,
    effect: "read",
  }).verdict === "allow";
}

/**
 * Single authoritative UPS check for whether `caller` can reach a personal-space asset (Decision 88 D4, `C-11`, `C-09`):
 * person, assistant, workflow, and external MCP callers always return `true`; plugin callers are gated by `personalSpacePluginAllowed`.
 */
export function canReachPersonalSpaceAsset(
  service: Pick<UnifiedPermissionService, "check"> | undefined,
  caller: ActionCallContext,
  capabilityId: string,
  mode: PersonalSpaceAssetMode = "tick_shared",
): boolean {
  if (isPersonalSpaceAssetExempt(caller)) return true;
  const principal = caller.principal;
  if (principal?.kind !== "plugin") return true;
  return personalSpacePluginAllowed(
    service,
    { pluginUuid: principal.plugin_uuid, projectId: caller.project_id, callId: caller.call_id },
    capabilityId,
    mode,
  );
}

/**
 * Reading an asset's bytes by its UUID (`asset:read:<asset_uuid>`, batch 111-1, C-11). The partition the bytes belong to is the platform's own
 * record (`assetPartition`); without it the read is refused. In that partition it is an ordinary read of the space. From another one it passes
 * on the allow the person's publishing recorded for the reading space as a whole, or where the personal space has ticked the other space;
 * anything else is refused, not asked: publishing is how an asset is given, and the reader has nothing to agree to.
 */
function assetRead(request: PermissionCheckRequest, grants: GrantLookup): PermissionDecision {
  const here = request.scope.kind === "partition" ? request.scope.partitionId : undefined, home = request.assetPartition;
  const refused = deny("C-11", "asset_not_published");
  if (here === undefined || home === undefined || request.effect !== "read" || !inScope(request)) return refused;
  if (home === here) return { verdict: "allow", via: "scope_default" };
  const published = grants.find(permissionScopeKey(request.scope), spaceSubjectKey(here), request.capability);
  if (published.deny) return deny("explicit_deny", "explicit");
  if (published.allow) return allowed(published.allow);
  const ticked = here === PERSONAL_SPACE_PROJECT_ID ? personalAllows(home, grants) : home === PERSONAL_SPACE_PROJECT_ID && personalAllows(here, grants);
  return ticked ? { verdict: "allow", via: "scope_default" } : refused;
}

/**
 * The one order a permission is decided in (contract `UnifiedPermissionService.check`). Everything it needs is in the request (with its
 * signed caller), the Host's port and the grant index.
 */
export function evaluatePermission(request: PermissionCheckRequest, host: PermissionHost, grants: GrantLookup): PermissionDecision {
  const scopeKey = permissionScopeKey(request.scope), subjectKey = subjectKeyOf(request.subject), { capability, effect, caller } = request;
  const person = isDirectHuman(caller);
  // 0. Safety floors: path and link escapes for everyone, the person included; the credential list (C-03, user 12-01 "只拦 AI 和插件") for
  //    everyone but the person acting directly.
  const floor = host.pathFloor(request) ?? (!person && request.resourcePath !== undefined && isCredentialPath(request.resourcePath) ? "C-03" : undefined);
  if (floor) return deny(floor, "floor");
  if (host.projectAllows && !host.projectAllows(request)) return deny("explicit_deny", "explicit");
  const crossing = crossFloor(request, person, grants);
  if (crossing) return crossing;
  // 1. An explicit deny, a disabled plugin, or a write into a folder set to read-only.
  const own = grants.find(scopeKey, subjectKey, capability);
  // A platform service that runs a command or sends out (batch 113 P3) is held by a lasting allow the person's install, enable or add recorded
  // under the plugin: in the space it was installed or enabled in (checked as `own`, below), or in the Home scope for one that reaches this
  // computer itself (`THIS_COMPUTER_SERVICES`), read here for every space; the Home scope is never read for any other. A deny in either, the
  // person turning it off, refuses.
  const homeGrant = scopeKey !== HOME_SCOPE_KEY && (
    THIS_COMPUTER_CAPABILITIES.has(capability)
    || capability.startsWith("plugin:dir:")
    || capability.startsWith(SERVICE_PREFIX)
  )
    ? grants.find(HOME_SCOPE_KEY, subjectKey, capability)
    : {};
  const held: { readonly allow?: GrantView; readonly deny?: GrantView } =
    THIS_COMPUTER_CAPABILITIES.has(capability) || capability.startsWith("plugin:dir:")
      ? homeGrant
      : { deny: homeGrant.deny };
  const contextOff = (capability.startsWith(CONTEXT_ITEM_PREFIX) || capability === WORK_RECORDS)
    && [subjectKey, ALL_PLUGINS_SUBJECT_KEY].some(key => grants.find(HOME_SCOPE_KEY, key, capabilities.pluginContext).deny);
  if (own.deny || held.deny || contextOff) return deny("explicit_deny", "explicit");
  // A Home-only outside MCP client (project_id: null) has no partition switch; an explicit lasting Home allow enables that action only (`C-09`).
  const homeClientExplicit = request.subject.kind === "mcp_client" && request.scope.kind === "home" && !request.caller.project_id && Boolean(own.allow && !own.deny);
  // A connector or Home-scoped service grant lives in Home. Its calling plugin must still be enabled in the project that started the round (`C-09`).
  const enabledScope = scopeKey === HOME_SCOPE_KEY && (capability.startsWith("mcp-tool:") || capability.startsWith(SERVICE_PREFIX)) && request.caller.project_id
    && request.subject.kind === "plugin" && request.caller.principal.kind === "plugin"
    && request.caller.principal.plugin_uuid === request.subject.pluginUuid
    ? { kind: "partition", partitionId: request.caller.project_id } as const : request.scope;
  if (!host.enabled(request.subject, enabledScope, capability) && !clientTurnedOn(request, subjectKey, grants) && !homeClientExplicit) {
    return personalClientAsk(request, subjectKey, grants) ?? deny("C-09", "disabled");
  }
  // Required plugin permissions are a precondition of any action grant (Decision 87 A2 / U-01). A service switch can withdraw a
  // permission the plugin still declares in its manifest.
  const subject = request.subject;
  if (subject.kind === "plugin" && request.requiredPermissions?.some(permission =>
    !host.holdsPermission(subject, request.scope, permission)
    || grants.find(scopeKey, subjectKey, capabilities.service(permission)).deny
    || grants.find(HOME_SCOPE_KEY, subjectKey, capabilities.service(permission)).deny)) {
    return deny("explicit_deny", "permission_required");
  }
  // Reading the project's work records is a read no default gives: the plugin still declares it and the person agreed to it in this scope.
  if (capability === WORK_RECORDS && !(own.allow && host.holdsPermission(subject, request.scope, WORK_RECORDS_READ_PERMISSION))) return deny("explicit_deny", "service_not_held");
  const folder = folderOf(capability), partition = request.scope.kind === "partition" ? request.scope.partitionId : undefined;
  const folderMode: { readonly allow?: GrantView; readonly deny?: GrantView } = folder !== undefined && partition !== undefined
    ? grants.find(scopeKey, spaceSubjectKey(partition), capabilities.dirWrite(folder)) : {};
  // A folder set to read-only is a deny on the space: no one writes into it, the person included, until the person sets it read-write.
  if (folderMode.deny) return deny("directory_read_only", "read_only");
  const assetEdit = capability.startsWith("asset:edit:"), localAccess = capability.startsWith("local:"), predecessorRead = capability.startsWith("plugin:read-predecessor:"),
    delegationGrant = capability.startsWith("delegation:"), pluginConsent = capability.startsWith("plugin:consent:"),
    pluginDir = capability.startsWith("plugin:dir:"), operateComputer = capability === capabilities.operateComputer;
  // D-22. Even the person reading settings cannot turn a hint on by reading it.
  if (capability === capabilities.mcpTrustAnnotations) {
    return request.subject.kind === "mcp" && own.allow?.mcpIdentity && own.allow.mcpIdentity === request.mcpIdentity
      ? allowed(own.allow) : deny("explicit_deny", "permission_required");
  }
  // The person's own act is itself the grant, past the floors and denies above; their external or destructive act needs the press on it that
  // the Host's protected entry signs into the call (`user_action`).
  if (person && !localAccess && !predecessorRead && !delegationGrant && !pluginConsent && !pluginDir && !operateComputer && (!ASKS.has(effect) || caller.user_action !== undefined)) return { verdict: "allow", via: "action_as_grant" };
  // An asset's bytes are answered by where they belong and whom they were published to, never by a default below (C-11).
  if (capability.startsWith("asset:read:")) return assetRead(request, grants);
  // Publishing into a project is the person's act; the Assistant does it only where the person turned it on, working in the personal space.
  if (capability.startsWith(capabilities.spacePush(""))) {
    return own.allow && request.subject.kind === "assistant" && partition === PERSONAL_SPACE_PROJECT_ID && caller.project_id === PERSONAL_SPACE_PROJECT_ID
      && caller.delegated_by === undefined && caller.judgment_use === undefined ? allowed(own.allow) : deny("explicit_deny", "space_push");
  }
  // A file write or delete is answered by its folder first (SUP-03, spec §5.9 item 38, user 12-01): the Host resolves the path to the folder
  // it lies in and asks for `dir:write:<dir_id>` (`local_write` to write, `destructive` to delete or overwrite-move); `resourcePath` is there
  // for the floors only. Read-write is the person's allow on the space; without it nobody but the person writes or deletes there, and no
  // grant, one-time grant, trust tier or prompt opens another road. A path the Host did not resolve to a folder of this space is not writable.
  const touchesFile = folder !== undefined
    || ((effect === "local_write" || effect === "destructive") && request.resourcePath !== undefined && !localAccess && !assetEdit);
  if (touchesFile) {
    if (!(folderMode.allow && inScope(request) && request.subject.kind !== "mcp")) return deny("directory_read_only", "read_only");
    // In a read-write folder a write passes; a delete is C-08 and goes on to step 2 or the prompt like any other destructive act.
    if (effect !== "destructive") return allowed(folderMode.allow);
  }
  // 2. A lasting grant, an action that was itself the grant, or this call's one-time grant.
  if (own.allow) return allowed(own.allow);
  if (request.once_grant_id !== undefined && caller.call_id !== undefined) {
    const once = grants.spendOnce(request.once_grant_id, { scopeKey, subjectKey, capability, callId: caller.call_id });
    if (once) return { verdict: "allow", grantId: once.grantId, via: "once" };
  }
  // Who may change a Skill, a Character or a judgment rule is the person alone unless a grant says otherwise, or an enabled plugin that holds
  // the kind's manage permission (user decision 103; step 1 already refused a disabled one, C-09) and has not had that service explicitly
  // denied in this scope or in the Home: anyone else is refused, not asked.
  if (assetEdit) {
    const kind = editableAssetKindOf(capability), manage = kind && ASSET_MANAGE_PERMISSIONS[kind];
    const manageCapability = manage ? capabilities.service(manage) : undefined;
    if (manage && manageCapability && request.subject.kind === "plugin"
      && host.holdsPermission(request.subject, request.scope, manage)
      && !grants.find(scopeKey, subjectKey, manageCapability).deny
      && !grants.find(HOME_SCOPE_KEY, subjectKey, manageCapability).deny) {
      return { verdict: "allow", via: "manage_permission" };
    }
    // What the person asks the Assistant to do to their own asset (`ASSISTANT_ON_REQUEST`): the asking is the consent, in the space the call
    // comes from only (C-11 refused any other above), and for no other subject.
    if (kind && request.subject.kind === "assistant" && ASSISTANT_ON_REQUEST[kind]?.includes(effect) && sameSpace(request)) return { verdict: "allow", via: "assistant_on_request" };
    return deny("explicit_deny", "asset_edit");
  }
  // Local files and network pass only on the stored allow the install asked for (never steps 3–4).
  if (localAccess) return deny("explicit_deny", "local_access");
  // Reading a predecessor plugin's library/files passes only on the stored allow the install preview recorded (C-10, never steps 3–4).
  if (predecessorRead) return deny("explicit_deny", "predecessor_not_held");
  // Work delegations, plugin declaration consents, plugin local directories, and desktop-control master switch pass only on their stored allow (never steps 3–4).
  if (delegationGrant) return deny("explicit_deny", "delegation_not_held");
  if (pluginConsent) return deny("explicit_deny", "consent_not_held");
  if (pluginDir) return held.allow ? allowed(held.allow) : deny("explicit_deny", "directory_not_held");
  if (operateComputer) return deny("explicit_deny", "computer_disabled");
  // Work with nobody there runs on what the person agreed to on the platform's card, and there is nobody to ask (decision 119).
  if (capability === capabilities.runsByItself) return deny("explicit_deny", "not_turned_on");
  // A better version of what the person is trying takes its place on what the install sheet recorded, never on the space's default (S-plugin-trial).
  if (capability === capabilities.renewTrial) return deny("explicit_deny", "not_turned_on");
  // A platform service that runs a command, sends out or deletes (batch 113 P3) passes only on the lasting allow the person's install, enable
  // or add recorded: one in this space passed at step 2; one in the Home scope, kept only for a service that reaches this computer itself,
  // passes here (step 1 already refused a disabled plugin, C-09, and a deny). It is never the scope's default and never asked. A service that
  // reaches this computer itself is held whatever effect it is asked with, its read-only look at the machine included (12-05 review). A service that reads or writes ordinarily goes on to step 3.
  if (capability.startsWith(SERVICE_PREFIX) && (THIS_COMPUTER_CAPABILITIES.has(capability) || (effect !== "read" && effect !== "local_write"))) {
    return held.allow ? allowed(held.allow) : deny("explicit_deny", "service_not_held");
  }
  const defaults = inScope(request);
  // 3. Between enabled parts of one scope, reading and ordinary writing pass; a command or a path follows the rules for folders instead.
  const touchesFolder = request.resourcePath !== undefined || capability.startsWith("dir:") || capability.startsWith("exec:");
  if ((effect === "read" || effect === "local_write") && !touchesFolder && defaults) return { verdict: "allow", via: "scope_default" };
  // 4. A command inside a project folder: the efficient workspace lets it through, the cautious tier asks (the tier governs commands only).
  // Efficient is the default (user 2026-12-21): only the person's stored `cautious` turns it off.
  if (partition !== undefined && touchesFolder && effect === "exec") {
    const tier = grants.find(scopeKey, spaceSubjectKey(partition), capabilities.workspaceAuto);
    // An outside MCP server reads and writes through its own tools, never this machine's project folders by the trust tier.
    // The tier's own grant is the answer's source, so an automatic answer records it and stops when the person turns the tier off (105-1a).
    if (!tier.deny && defaults && request.subject.kind !== "mcp") return { verdict: "allow", ...(tier.allow ? { grantId: tier.allow.grantId } : {}), via: "tier_default" };
  }
  if (effect === "read" && defaults) return { verdict: "allow", via: "scope_default" };
  // 5. External or destructive (C-08), and anything not let through above, asks: "allow, lasting" first.
  return prompt(effect);
}
