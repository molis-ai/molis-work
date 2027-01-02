import { PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import {
  ALL_AGENTS_SUBJECT_KEY, capability as capabilities, isDirectHuman, isExternalRuntimeClient, PERSONAL_CLIENT_PROMPT_KEY, permissionScopeKey, permissionSubjectOf, subjectKeyOf,
  type EffectClass, type PermissionCheckRequest, type PermissionDecision, type PermissionDenyFloor, type PermissionScope, type PermissionScopeKey, type PermissionSubject, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { allowed, deny, HOME_SCOPE_KEY, inFolder, inScope, partitionOf, personalAllows, ruleOf, spaceSubjectKey, switchedOffAbove, THEIR_OWN_SERVICES, type GrantLookup, type PermissionRule, type StoredAnswer } from "./permission-rules.js";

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

const ASKS: ReadonlySet<EffectClass> = new Set(["external_send", "destructive"]);
const prompt = (effect: EffectClass): PermissionDecision => ({ verdict: "prompt", promptKey: `permissions.prompt.${effect}`, defaultLifespan: "permanent", allowedLifespans: ["permanent", "once"] });

/**
 * What the person stored for this under `at`: a refusal of the name, of the provider's action or of its one object holds whatever else is stored (C-09);
 * of the other answers the narrowest counts.
 */
function storedAt(at: PermissionScopeKey, subjectKey: string, { capability, provider_id, object }: PermissionCheckRequest, grants: GrantLookup): StoredAnswer {
  const action = provider_id !== undefined && capability.startsWith(capabilities.action("")) ? capability.slice(capabilities.action("").length) : undefined;
  if (action === undefined) return grants.find(at, subjectKey, capability);
  const found = [...(object === undefined ? [] : [capabilities.actionOf(provider_id!, action, object)]), capabilities.actionOf(provider_id!, action), capability]
    .map(name => grants.find(at, subjectKey, name));
  return found.find(({ deny }) => deny) ?? found.find(({ allow, ask }) => allow ?? ask) ?? {};
}

/** What the person chose for every AI at once, the space's before the Home's: for this action, or for the whole kind of act (`default:<effect>`). */
function everyAgent(request: PermissionCheckRequest, scopeKey: PermissionScopeKey, grants: GrantLookup): { readonly action: StoredAnswer; readonly kind: StoredAnswer } {
  const { effect, by_agent } = request, places = scopeKey === HOME_SCOPE_KEY ? [HOME_SCOPE_KEY] : [scopeKey, HOME_SCOPE_KEY];
  const first = (answers: StoredAnswer[]) => answers.find(({ allow, ask, deny: no }) => allow ?? ask ?? no) ?? {};
  if (!by_agent) return { action: {}, kind: {} };
  return { action: first(places.map(at => storedAt(at, ALL_AGENTS_SUBJECT_KEY, request, grants))),
    kind: effect === "read" || effect === "exec" ? {} : first(places.map(at => grants.find(at, ALL_AGENTS_SUBJECT_KEY, capabilities.byDefault(effect)))) };
}

/** What an ordinary act answers while nothing at all is said of it: the row's own word, but an AI's change that cannot be taken back is asked. */
const unsetAnswer = (rule: PermissionRule, { effect, resourcePath, by_agent }: PermissionCheckRequest) =>
  effect === "local_write" && by_agent?.undoable === false ? "ask" : (resourcePath === undefined ? rule.unset : inFolder)[effect];

/** The folder a request writes into, named by its `dir:write:<dir_id>` capability. */
function folderOf(capability: string): string | undefined {
  const prefix = capabilities.dirWrite("");
  return capability.startsWith(prefix) ? capability.slice(prefix.length) : undefined;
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
 * The one order a permission is decided in (contract `UnifiedPermissionService.check`); what differs between kinds of permission is their row in
 * `permission-rules.ts`. Everything it needs is in the request (with its signed caller), the Host's port and the grant index.
 */
export function evaluatePermission(request: PermissionCheckRequest, host: PermissionHost, grants: GrantLookup): PermissionDecision {
  const scopeKey = permissionScopeKey(request.scope), subjectKey = subjectKeyOf(request.subject), { capability, effect, caller, subject } = request;
  const person = isDirectHuman(caller), rule = ruleOf(capability), partition = partitionOf(request.scope);
  // 0. Safety floors: path and link escapes for everyone, the person included; the credential list (C-03, user 12-01 "只拦 AI 和插件") for
  //    everyone but the person acting directly.
  const floor = host.pathFloor(request) ?? (!person && request.resourcePath !== undefined && isCredentialPath(request.resourcePath) ? "C-03" : undefined);
  if (floor) return deny(floor, "floor");
  if (host.projectAllows && !host.projectAllows(request)) return deny("explicit_deny", "explicit");
  const crossing = crossFloor(request, person, grants);
  if (crossing) return crossing;
  // 1. An explicit deny (in this scope, in the Home for a permission that has one there, or on the switch above it), a disabled subject, or a
  //    write into a folder set to read-only.
  const own = storedAt(scopeKey, subjectKey, request, grants);
  const inHome: StoredAnswer = rule.home && scopeKey !== HOME_SCOPE_KEY ? storedAt(HOME_SCOPE_KEY, subjectKey, request, grants) : {};
  const agents = everyAgent(request, scopeKey, grants);
  if (own.deny || inHome.deny || agents.action.deny || switchedOffAbove(rule, subject, grants)) return deny("explicit_deny", "explicit");
  // A Home-only outside MCP client (project_id: null) has no partition switch; an explicit lasting Home allow enables that action only (`C-09`).
  const homeClientExplicit = subject.kind === "mcp_client" && request.scope.kind === "home" && !caller.project_id && own.allow !== undefined;
  // A connector or Home-scoped service grant lives in Home. Its calling plugin must still be enabled in the project that started the round (`C-09`).
  const enabledScope = rule.enabledWhereCalled && scopeKey === HOME_SCOPE_KEY && caller.project_id
    && subject.kind === "plugin" && caller.principal.kind === "plugin" && caller.principal.plugin_uuid === subject.pluginUuid
    ? { kind: "partition", partitionId: caller.project_id } as const : request.scope;
  if (!host.enabled(subject, enabledScope, capability) && !clientTurnedOn(request, subjectKey, grants) && !homeClientExplicit) {
    return personalClientAsk(request, subjectKey, grants) ?? deny("C-09", "disabled");
  }
  // Required plugin permissions are a precondition of any action grant (Decision 87 A2 / U-01). A service switch can withdraw a
  // permission the plugin still declares in its manifest.
  const holds = (permission: string) => host.holdsPermission(subject, request.scope, permission);
  if (subject.kind === "plugin" && request.requiredPermissions?.some(permission => {
    const stored = [scopeKey, HOME_SCOPE_KEY].map(at => grants.find(at, subjectKey, capabilities.service(permission)));
    return !holds(permission) || stored.some(({ deny }) => deny) || THEIR_OWN_SERVICES.includes(permission) && !stored.some(({ allow }) => allow);
  })) return deny("explicit_deny", "permission_required");
  if (rule.needs !== undefined && !(own.allow && holds(rule.needs))) return deny("explicit_deny", rule.refusal!);
  const folder = folderOf(capability);
  const folderMode: StoredAnswer = folder !== undefined && partition !== undefined ? grants.find(scopeKey, spaceSubjectKey(partition), capabilities.dirWrite(folder)) : {};
  // A folder set to read-only is a deny on the space: no one writes into it, the person included, until the person sets it read-write.
  if (folderMode.deny) return deny("directory_read_only", "read_only");
  // The person's own act is itself the grant, past the floors and denies above; their external or destructive act needs the press on it that
  // the Host's protected entry signs into the call (`user_action`).
  if (person && !rule.personToo && (!ASKS.has(effect) || caller.user_action !== undefined)) return { verdict: "allow", via: "action_as_grant" };
  const asked = { request, own, grants, holds };
  if (rule.decide) return rule.decide(asked);
  // A file write or delete is answered by its folder first (SUP-03, spec §5.9 item 38, user 12-01): the Host resolves the path to the folder
  // it lies in and asks for `dir:write:<dir_id>` (`local_write` to write, `destructive` to delete or overwrite-move); `resourcePath` is there
  // for the floors only. Read-write is the person's allow on the space; without it nobody but the person writes or deletes there, and no
  // grant, one-time grant, trust tier or prompt opens another road. A folder the person never switched is as the project's directory list has it
  // (`folder_default`). A path the Host did not resolve to a folder of this space is not writable.
  if (folder !== undefined || ((effect === "local_write" || effect === "destructive") && request.resourcePath !== undefined && !rule.outsideFolders)) {
    if (!((folderMode.allow || folder !== undefined && partition !== undefined && request.folder_default) && inScope(request) && subject.kind !== "mcp")) return deny("directory_read_only", "read_only");
    // In a read-write folder a write passes; a delete is C-08 and goes on to step 2 or the prompt like any other destructive act.
    if (effect !== "destructive") return folderMode.allow ? allowed(folderMode.allow) : { verdict: "allow", via: "scope_default" };
  }
  // 2. A lasting grant, an action that was itself the grant, or this call's one-time grant; then the person's "ask every time", here or for every space.
  if (own.allow && !own.ask) return allowed(own.allow);
  if (request.once_grant_id !== undefined && caller.call_id !== undefined) {
    const once = grants.spendOnce(request.once_grant_id, { scopeKey, subjectKey, capability, callId: caller.call_id });
    if (once) return { verdict: "allow", grantId: once.grantId, via: "once" };
  }
  if (own.ask || inHome.ask || agents.action.ask) return prompt(effect);
  // An AI's allow for one action given for every space counts here; anyone else's stays where it was given.
  const everywhere = request.by_agent && inHome.allow || agents.action.allow;
  if (everywhere) return allowed(everywhere);
  if (agents.kind.deny) return deny("explicit_deny", "explicit");
  if (agents.kind.ask) return prompt(effect);
  // 3–5. Nothing is stored in this scope: the row's own answer.
  const passed = rule.passes?.(asked);
  if (passed) return passed;
  if (rule.unset[effect] === "refuse") return rule.home === "answers" && inHome.allow ? allowed(inHome.allow) : deny("explicit_deny", rule.refusal!);
  // A kind-level allow (`default:local_write`) only covers ordinary non-account acts whose rule does not refuse when unset (C-08).
  if (agents.kind.allow && request.object === undefined && inScope(request)) return allowed(agents.kind.allow);
  const unset = unsetAnswer(rule, request);
  if (unset === "allow" && inScope(request)) return { verdict: "allow", via: "scope_default" };
  // A command inside a project folder: the efficient workspace lets it through, the cautious tier asks (the tier governs commands only).
  // Efficient is the default (user 2026-12-21): only the person's stored `cautious` turns it off. An outside MCP server reads and writes through
  // its own tools, never this machine's project folders by the trust tier. The tier's own grant is the answer's source, so an automatic answer
  // records it and stops when the person turns the tier off (105-1a).
  if (unset === "tier" && partition !== undefined && inScope(request) && subject.kind !== "mcp") {
    const tier = grants.find(scopeKey, spaceSubjectKey(partition), capabilities.workspaceAuto);
    if (!tier.deny) return { verdict: "allow", ...(tier.allow ? { grantId: tier.allow.grantId } : {}), via: "tier_default" };
  }
  // External or destructive (C-08), and anything not let through above, asks: "allow, lasting" first.
  return prompt(effect);
}
