import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  capability as capabilities, permissionScopeKey, subjectKeyOf,
  type EffectClass, type PermissionCheckRequest, type PermissionDecision, type PermissionDenyFloor, type PermissionScopeKey,
} from "@molis-ai/molis-work-contracts/platform/permissions";

/**
 * What the Host knows about the call that the request alone cannot say. Every field comes from the Host-signed call context (C-05), never
 * from the request or a caller's input: `metadata.isDirectHumanUi` and a `human` subject in the request are not read.
 * (Until the contract carries the caller on the request, the service takes these beside it.)
 */
export interface PermissionCallFacts {
  /** The person acting directly: a human principal, not delegated, not inside a scene run. */
  readonly directHuman?: boolean;
  /** The person confirmed this very call (the one press that lets a person's own external or destructive action through). */
  readonly userConfirmed?: boolean;
  /** The partition the caller works in; left out for a Home-wide caller. */
  readonly callerPartition?: string;
  /** False when the calling plugin is disabled in this scope (C-09); for an outside MCP client, true only once the person enabled it here. */
  readonly enabled?: boolean;
  /** False when the scope belongs to another account (C-11). */
  readonly sameAccount?: boolean;
  /** For a `system` caller: the one partition the Host lets it act in by default. */
  readonly systemPartition?: string;
  /** The project folder (`dir_id`) the resource lies in, when there is one. */
  readonly dirId?: string;
  /** The one-time grant this call presents, and the call it was granted for. */
  readonly onceGrantId?: string;
  readonly callId?: string;
}

/** A stored row as the evaluation needs it. */
export interface GrantView {
  readonly grantId: string;
  readonly origin: "action_as_grant" | "explicit_grant";
}

/** The grants the evaluation may read; the service hands in its in-memory index. */
export interface GrantLookup {
  find(scopeKey: PermissionScopeKey, subjectKey: string, capability: string): { readonly allow?: GrantView; readonly deny?: GrantView };
  /** Spends a one-time grant bound to exactly this key (and call, when it was bound to one); false when there is none to spend. */
  spendOnce(grantId: string, key: { scopeKey: PermissionScopeKey; subjectKey: string; capability: string; callId?: string }): GrantView | undefined;
}

/** Layer 0 floors that need the filesystem or a policy table (C-02..C-07); the one implementation lives elsewhere and is handed in. */
export interface PermissionFloors {
  /** Floors that hold for every subject, the person included: a path out of its root or through a link, and the other C-02..C-07 refusals. */
  readonly anyone: (request: PermissionCheckRequest) => PermissionDenyFloor | undefined;
  /** Whether the request names a credential file (the C-03 list, contract `isCredentialPath`); held only against subjects other than the person. */
  readonly credentialPath: (request: PermissionCheckRequest) => boolean;
}

/**
 * Who the credential list stops (user 12-01, "只拦 AI 和插件"): every subject but the person acting directly, so a `.env` or a certificate the
 * person picks is read and imported as usual, while an assistant, plugin or outside tool asking for the same path is refused. "The person" is
 * the trusted call context's, never the input's (C-05).
 */
export function credentialFloorApplies(facts: PermissionCallFacts): boolean {
  return facts.directHuman !== true;
}

/**
 * Who the in-scope defaults (steps 3–4) are for: the enabled parts of one scope (§2.4 table). A site and a desktop application pass only on
 * a lasting grant. An outside MCP server the person added here (§2.3 ⑤, its adding is the grant for its own tools, `mcp-tool:<id>:*`) and an outside client
 * calling in (`mcp_client`, BLIND-14) are in scope only while the Host's record says the person enabled them: `enabled` is the Host's, never
 * the caller's.
 */
function inScope(request: PermissionCheckRequest, facts: PermissionCallFacts): boolean {
  const kind = request.subject.kind;
  if (kind === "browser" || kind === "desktop_app") return false;
  if (kind === "mcp_client") return facts.enabled === true;
  // The whole-server grant covers this server's own tools and nothing else: not a Work action, a project folder or another server's tool.
  if (request.subject.kind === "mcp") return facts.enabled === true && request.capability.startsWith(capabilities.mcpTool(request.subject.serverId, ""));
  return !(kind === "system" && (request.scope.kind !== "partition" || request.scope.partitionId !== facts.systemPartition));
}

/** The subject key of a partition's own settings: its trust tier, its folders' modes and, for the personal space, its cross-space switch. */
export const spaceSubjectKey = (partitionId: string) => `space:${partitionId}`;

const ASKS: ReadonlySet<EffectClass> = new Set(["external_send", "destructive"]);
const deny = (floorId: PermissionDenyFloor, reason: string): PermissionDecision => ({ verdict: "deny", floorId, reasonKey: `permissions.deny.${reason}` });
const prompt = (effect: EffectClass): PermissionDecision => ({ verdict: "prompt", promptKey: `permissions.prompt.${effect}`, defaultLifespan: "permanent", allowedLifespans: ["permanent", "once"] });
const allowed = (grant: GrantView): PermissionDecision => ({ verdict: "allow", grantId: grant.grantId, via: grant.origin === "action_as_grant" ? "action_as_grant" : "persistent_grant" });

/** The folder a request writes into: named by a `dir:write:<dir_id>` capability or by the Host's fact. */
function folderOf(request: PermissionCheckRequest, facts: PermissionCallFacts): string | undefined {
  const prefix = capabilities.dirWrite("");
  return request.capability.startsWith(prefix) ? request.capability.slice(prefix.length) : facts.dirId;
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

/** C-11: across accounts never; between spaces only where the personal space ticked the other one, or by the person's own hand. */
function crossFloor(request: PermissionCheckRequest, facts: PermissionCallFacts, grants: GrantLookup): PermissionDecision | undefined {
  if (facts.sameAccount === false) return deny("C-11", "cross_account");
  const target = request.scope.kind === "partition" ? request.scope.partitionId : undefined, from = facts.callerPartition;
  if (target === undefined || from === undefined || target === from) return undefined;
  // The person's own cross-project push, move, reference or ⌘K jump is an act of theirs, ticked or not (§2.3 4); the switch is for AI and plugins.
  if (facts.directHuman) return undefined;
  if (from === PERSONAL_SPACE_PROJECT_ID || target === PERSONAL_SPACE_PROJECT_ID) {
    return personalAllows(from === PERSONAL_SPACE_PROJECT_ID ? target : from, grants) ? undefined : deny("cross_space_not_allowed", "cross_space");
  }
  // Two ordinary spaces stay apart.
  return deny("cross_space_not_allowed", "cross_space");
}

/**
 * The one order a permission is decided in (contract `UnifiedPermissionService.check`). Pure: everything it needs is in the request, the
 * Host's facts and the grant index; the floors are handed in.
 */
export function evaluatePermission(request: PermissionCheckRequest, facts: PermissionCallFacts, grants: GrantLookup, floors: PermissionFloors): PermissionDecision {
  const scopeKey = permissionScopeKey(request.scope), subjectKey = subjectKeyOf(request.subject), { capability, effect } = request;
  // 0. Safety floors: path and link escapes for everyone, the person included; the credential list for everyone but the person.
  const floor = floors.anyone(request) ?? (credentialFloorApplies(facts) && floors.credentialPath(request) ? "C-03" : undefined);
  if (floor) return deny(floor, "floor");
  const crossing = crossFloor(request, facts, grants);
  if (crossing) return crossing;
  // 1. An explicit deny, a disabled plugin, or a write into a folder set to read-only.
  const own = grants.find(scopeKey, subjectKey, capability);
  if (own.deny) return deny("explicit_deny", "explicit");
  if (facts.enabled === false) return deny("C-09", "disabled");
  const folder = folderOf(request, facts), partition = request.scope.kind === "partition" ? request.scope.partitionId : undefined;
  const writesFolder = folder !== undefined && partition !== undefined && (effect === "local_write" || capability.startsWith(capabilities.dirWrite("")));
  const folderMode: { readonly allow?: GrantView; readonly deny?: GrantView } = writesFolder ?grants.find(scopeKey, spaceSubjectKey(partition), capabilities.dirWrite(folder)) : {};
  if (folderMode.deny) return deny("directory_read_only", "read_only");
  const assetEdit = capability.startsWith("asset:edit:"), localAccess = capability.startsWith("local:");
  // The person's own act is itself the grant, past the floors and denies above; their external or destructive act needs their press on it.
  if (facts.directHuman && !localAccess && (!ASKS.has(effect) || facts.userConfirmed)) return { verdict: "allow", via: "action_as_grant" };
  // 2. A lasting grant, an action that was itself the grant, or this call's one-time grant.
  if (own.allow) return allowed(own.allow);
  if (facts.onceGrantId) {
    const once = grants.spendOnce(facts.onceGrantId, { scopeKey, subjectKey, capability, ...(facts.callId === undefined ? {} : { callId: facts.callId }) });
    if (once) return { verdict: "allow", grantId: once.grantId, via: "persistent_grant" };
  }
  // Who may change a Skill, a Character or a judgment rule is the person alone unless a grant says otherwise: refused, not asked.
  if (assetEdit) return deny("explicit_deny", "asset_edit");
  // Local files and network pass only on the stored allow the install asked for (never steps 3–4).
  if (localAccess) return deny("explicit_deny", "local_access");
  const defaults = inScope(request, facts);
  // A file write into a folder is answered by that folder's setting alone (SUP-03, user 12-01): read-write is the person's stored allow on
  // the space, and without it the folder is read-only to every subject but the person. The trust tier is not asked for file writes.
  if (writesFolder && effect === "local_write") {
    if (folderMode.allow && defaults && request.subject.kind !== "mcp") return allowed(folderMode.allow);
    return deny("directory_read_only", "read_only");
  }
  // 3. Between enabled parts of one scope, reading and ordinary writing pass; a folder write or a command follows the rules for folders instead.
  const touchesFolder = folder !== undefined || request.resourcePath !== undefined || capability.startsWith("dir:") || capability.startsWith("exec:");
  if ((effect === "read" || effect === "local_write") && !touchesFolder && defaults) return { verdict: "allow", via: "scope_default" };
  // 4. A command inside a project folder: the efficient workspace lets it through, the cautious tier asks (the tier governs commands only).
  if (partition !== undefined && touchesFolder && effect === "exec") {
    const tier = grants.find(scopeKey, spaceSubjectKey(partition), capabilities.workspaceAuto);
    // An outside MCP server reads and writes through its own tools, never this machine's project folders by the trust tier.
    if (tier.allow && !tier.deny && defaults && request.subject.kind !== "mcp") return { verdict: "allow", via: "tier_default" };
  }
  if (effect === "read" && defaults) return { verdict: "allow", via: "scope_default" };
  // 5. External or destructive (C-08), and anything not let through above, asks: "allow, lasting" first.
  return prompt(effect);
}
