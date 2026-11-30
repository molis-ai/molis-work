/**
 * The public shape of the one unified permission service (batch 113, specs/slimming-and-unified-permissions §2.4, with the corrections of
 * contract-identity-design §2.2–§2.4). Every grant, trust tier, switch and revocation in the repository goes through it; no package keeps a
 * parallel approval, policy or delegation table. Grants are lasting by default and keyed by (scope, subject key, capability) only: no expiry,
 * install number, digest, inode or version is part of a key. The service is implemented by `horizontal/project-approvals`; this file is only
 * its contract and a few pure spelling helpers.
 */
import type { TextRef } from "./ui-text.js";
import { pluginSubjectKey, type PluginUuid } from "./plugin-identity.js";
import type { Page, PageRequest } from "./refresh.js";

/** A stable logical scope. Never a session or round id. */
export type PermissionScope =
  | { readonly kind: "home" }
  | { readonly kind: "partition"; readonly partitionId: string };

/** The stable string key of a scope: what is stored, what `onRevoked` carries, and the opaque scope the Prologue permission port is given. */
export type PermissionScopeKey = "home" | `partition:${string}`;

export function permissionScopeKey(scope: PermissionScope): PermissionScopeKey {
  return scope.kind === "home" ? "home" : `partition:${scope.partitionId}`;
}

/**
 * Who acts, as the permission service keys it. A plugin is its UUID (a reinstall keeps its grants), and so is the AI work a plugin starts:
 * no plugin is named here, so a coding plugin's runs check as that plugin. `scheduled_task` is the platform scheduler's timed work; an outside MCP server Molis calls is `mcp`,
 * a client that calls into Molis (such as an external coding tool) is `mcp_client`; `browser` and `desktop_app` name the site or application
 * being operated, not the AI operating it, so any AI in the same scope uses the grant. `system` is the runtime's own identity and holds no grant:
 * a check that falls back to it can only end in a prompt (C-11). A person's direct action comes only from the trusted call context (C-05).
 */
export type PermissionSubject =
  | { readonly kind: "human" }
  | { readonly kind: "plugin"; readonly pluginUuid: PluginUuid }
  | { readonly kind: "assistant" }
  | { readonly kind: "subagent"; readonly parentRunId?: string }
  | { readonly kind: "scheduled_task"; readonly taskId?: string }
  | { readonly kind: "workflow"; readonly workflowId?: string }
  | { readonly kind: "mcp"; readonly serverId: string }
  | { readonly kind: "mcp_client"; readonly clientId: string }
  | { readonly kind: "browser"; readonly origin: string }
  | { readonly kind: "desktop_app"; readonly bundleId: string }
  | { readonly kind: "system" };

type SubjectOf<K extends PermissionSubject["kind"]> = Extract<PermissionSubject, { readonly kind: K }>;

/** A run id is temporary, so a subagent's key never carries it: a subagent uses its parent's lasting grants. */
const SUBJECT_KEYS: { readonly [K in PermissionSubject["kind"]]: (subject: SubjectOf<K>) => string } = {
  human: () => "human",
  plugin: (subject) => pluginSubjectKey(subject.pluginUuid),
  assistant: () => "assistant",
  subagent: () => "subagent",
  scheduled_task: (subject) => (subject.taskId === undefined ? "scheduled_task" : `scheduled_task:${subject.taskId}`),
  workflow: (subject) => (subject.workflowId === undefined ? "workflow" : `workflow:${subject.workflowId}`),
  mcp: (subject) => `mcp:${subject.serverId}`,
  mcp_client: (subject) => `mcp_client:${subject.clientId}`,
  browser: (subject) => `browser:${subject.origin}`,
  desktop_app: (subject) => `desktop_app:${subject.bundleId}`,
  system: () => "system:unbound",
};

/** The subject's stored key: `plugin:<uuid>`, `assistant`, `scheduled_task:<task_id>`, `mcp:<server_id>`, `browser:<origin>` and so on. */
export function subjectKeyOf(subject: PermissionSubject): string {
  return (SUBJECT_KEYS[subject.kind] as (value: PermissionSubject) => string)(subject);
}

/** The five effect classes. Only `external_send` and `destructive` (C-08) ask by default. */
export type EffectClass = "read" | "local_write" | "exec" | "external_send" | "destructive";

/** Two lifespans only: lasting, or this one time. There is no session, project or timed lifespan. */
export type GrantLifespan = "permanent" | "once";

/** A natural action of the person (picking a folder, installing, turning a switch on) or an approval card; both are equally lasting. */
export type GrantOrigin = "action_as_grant" | "explicit_grant";

/** Where a grant came from, for the "source" column of the permissions page. */
export type GrantSource = "os_picker" | "ui_toggle" | "install_consent" | "approval_card" | "task_created";

/** One stored grant. Its key is (scope, subjectKey, capability); nothing else. */
export interface PermissionGrantRecord {
  readonly grantId: string;
  readonly scope: PermissionScope;
  readonly subjectKey: string;
  /** A name from {@link capability}, or a permission the plugin declared in its Manifest. */
  readonly capability: string;
  readonly effect: "allow" | "deny";
  readonly origin: GrantOrigin;
  readonly createdAt: string;
  readonly source?: GrantSource;
  /** The subject's display name when the grant was recorded, so the row still reads once the subject is gone. */
  readonly subjectLabel?: TextRef;
  /** The Prologue SDK's coverage (match, kinds, escalation, sandbox grants, upload), stored and returned as is; Work never reads it. */
  readonly coverage?: Readonly<Record<string, unknown>>;
}

export interface PermissionCheckRequest {
  readonly scope: PermissionScope;
  readonly subject: PermissionSubject;
  readonly capability: string;
  /** For the path floor (C-03) and the directory model. */
  readonly resourcePath?: string;
  readonly effect: EffectClass;
  readonly metadata?: {
    readonly commandPrefix?: string;
    readonly targetOrigin?: string;
    /** Set only by a trusted local HTTP entry: the person's own click, which is itself the grant. */
    readonly isDirectHumanUi?: boolean;
  };
}

/** Why a check is refused: a safety floor, the person's explicit deny or revocation, an unticked space, or a read-only folder. */
export type PermissionDenyFloor = `C-${string}` | "explicit_deny" | "cross_space_not_allowed" | "directory_read_only";

/**
 * A check's answer. A prompt offers "allow, lasting" first and "only this time" second; one card per request, there is no "allow all".
 * A refusal carries a text key for the page, never free text.
 */
export type PermissionDecision =
  | { readonly verdict: "allow"; readonly grantId?: string; readonly via: "action_as_grant" | "persistent_grant" | "scope_default" | "tier_default" }
  | {
      readonly verdict: "prompt";
      readonly promptKey: string;
      readonly defaultLifespan: "permanent";
      readonly allowedLifespans: readonly ["permanent", "once"];
    }
  | { readonly verdict: "deny"; readonly floorId: PermissionDenyFloor; readonly reasonKey: string };

/** What `onRevoked` hears when the person revokes a grant by hand (C-09): everything relying on it stops before its next write. */
export interface PermissionRevokedEvent {
  readonly scopeKey: PermissionScopeKey;
  readonly subjectKey: string;
  readonly capability: string;
  readonly grantId: string;
}

export interface PermissionGrantInput {
  readonly scope: PermissionScope;
  readonly subjectKey: string;
  readonly capability: string;
  /** Left out, the grant is lasting and stored; `once` lets this one call through and stores nothing. */
  readonly lifespan?: GrantLifespan;
  readonly origin: GrantOrigin;
  readonly effect?: "allow" | "deny";
  readonly source?: GrantSource;
  readonly subjectLabel?: TextRef;
  readonly coverage?: Readonly<Record<string, unknown>>;
}

export interface PermissionGrantQuery {
  readonly scopeKey?: PermissionScopeKey;
  readonly subjectKey?: string;
  readonly capabilityPrefix?: string;
  readonly effect?: "allow" | "deny";
}

export interface UnifiedPermissionService {
  /**
   * The one place a permission is decided, in this order (the only authoritative order in the repository):
   * 0. a safety floor (C-02..C-07, C-11 across accounts or into an unticked space) → deny;
   * 1. the person's revocation or explicit deny, a disabled plugin (C-09), or a write into a folder set to read-only → deny;
   * 2. a lasting grant or an action that was itself the grant for (scope, subjectKey, capability) → allow;
   * 3. a call between enabled plugins, tools, skills or connected MCP servers of the same scope, for `read` / `local_write` → allow (`scope_default`);
   * 4. a file write or command inside a project folder follows the project's trust tier: `trust:workspace-auto` → allow, cautious → prompt (`tier_default`);
   * 5. `external_send` / `destructive` (C-08) without a step-2 grant → prompt, "allow, lasting" first.
   * `local:files` / `local:network` are kept in the `home` scope and pass only on a stored allow (never steps 3–4); revoking one stores an
   * explicit deny on the same key, so installing or reseeding never turns it back on by itself.
   * Who may change a Skill, a Character or a judgment rule (`asset:edit:*`) is the person alone unless a grant says otherwise; any other subject
   * without one is refused without a prompt, and a model's change is a suggestion the person adopts.
   */
  check(request: PermissionCheckRequest): PermissionDecision;
  /** Records a grant; lasting unless `once`. Uninstalling, reinstalling, restarting or upgrading never removes one. */
  recordGrant(input: PermissionGrantInput): Promise<{ readonly grantId: string; readonly lifespan: GrantLifespan }>;
  /** Copies a predecessor plugin's lasting grants to its successor, only when the person chooses to (`supersedes`). */
  copyGrantsFrom?(fromPluginUuid: PluginUuid, toPluginUuid: PluginUuid): Promise<number>;
  setDirectoryAccess(partitionId: string, dirId: string, mode: "read-only" | "read-write"): Promise<void>;
  setProjectTrustTier(partitionId: string, tier: "cautious" | "workspace-auto"): Promise<void>;
  patchToggle(input: { readonly scope: PermissionScope; readonly subjectKey: string; readonly capability: string; readonly enabled: boolean }): Promise<void>;
  /** Only the person's own revocation removes a lasting grant; it notifies `onRevoked` at once (C-09). */
  revoke(grantId: string): Promise<void>;
  /** The one subscription for long or later work: it stops on revocation instead of keeping its own grant snapshot. */
  onRevoked(listener: (event: PermissionRevokedEvent) => void): () => void;
  /** The grants for the permissions page, a page at a time. */
  listGrants(query: PermissionGrantQuery, page?: PageRequest): Promise<Page<PermissionGrantRecord>>;
}

/**
 * Capability prefixes only the platform writes. A Manifest permission under one of them will be refused at install from wave 3 on; until then
 * nothing checks them. `review:`, `surface:browser`, `vcs:run`, `workspace:read` and the like stay permissions a plugin may declare.
 */
export const RESERVED_CAPABILITY_PREFIXES = [
  "dir:", "local:", "asset:edit:", "space:", "tool:", "action:", "mcp-tool:", "exec:", "trust:", "sessions:", "operate:",
] as const;

export function isReservedCapability(name: string): boolean {
  return RESERVED_CAPABILITY_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** The kinds of asset whose "who may change it" is a grant. */
export type EditableAssetKind = "skill" | "character" | "judgment-rule";

/** How each platform capability is spelled (contract-identity-design §2.3). Folders are keyed by their stable `dir_id`, never an inode. */
export const capability = {
  dirRead: (dirId: string) => `dir:read:${dirId}` as const,
  dirWrite: (dirId: string) => `dir:write:${dirId}` as const,
  workspaceAuto: "trust:workspace-auto",
  exec: (commandPrefix: string) => `exec:${commandPrefix}` as const,
  tool: (toolName: string) => `tool:${toolName}` as const,
  action: (capabilityId: string) => `action:${capabilityId}` as const,
  mcpTool: (serverId: string, toolName: string) => `mcp-tool:${serverId}:${toolName}` as const,
  operateSurface: "operate:surface",
  sessionsRead: "sessions:read",
  localFiles: "local:files",
  localNetwork: "local:network",
  spaceCross: "space:cross",
  spaceUse: (partitionId: string | "all") => `space:use:${partitionId}` as const,
  assetEdit: (kind: EditableAssetKind, assetId: string) => `asset:edit:${kind}:${assetId}` as const,
} as const;

/** Who is calling, as the Host signs it into the call context (C-05). Never read from input. */
export type CallPrincipal =
  | { readonly kind: "human"; readonly entry: "workbench" | "desktop" | "cli" }
  | { readonly kind: "assistant" }
  | { readonly kind: "subagent"; readonly parent_run_id: string }
  | { readonly kind: "scheduled_task"; readonly task_id: string }
  | { readonly kind: "workflow"; readonly workflow_id: string }
  | { readonly kind: "plugin"; readonly plugin_uuid: PluginUuid }
  | { readonly kind: "mcp_client"; readonly client_id: string }
  | { readonly kind: "system" };

/** The one answer to "is this the person acting directly?", replacing the separate `isPerson` checks. */
export function isDirectHuman(principal: CallPrincipal): boolean {
  return principal.kind === "human";
}

type PrincipalOf<K extends CallPrincipal["kind"]> = Extract<CallPrincipal, { readonly kind: K }>;

const PRINCIPAL_SUBJECTS: { readonly [K in CallPrincipal["kind"]]: (principal: PrincipalOf<K>) => PermissionSubject } = {
  human: () => ({ kind: "human" }),
  assistant: () => ({ kind: "assistant" }),
  subagent: (principal) => ({ kind: "subagent", parentRunId: principal.parent_run_id }),
  scheduled_task: (principal) => ({ kind: "scheduled_task", taskId: principal.task_id }),
  workflow: (principal) => ({ kind: "workflow", workflowId: principal.workflow_id }),
  plugin: (principal) => ({ kind: "plugin", pluginUuid: principal.plugin_uuid }),
  mcp_client: (principal) => ({ kind: "mcp_client", clientId: principal.client_id }),
  system: () => ({ kind: "system" }),
};

/** The permission subject a call principal checks as. */
export function permissionSubjectOf(principal: CallPrincipal): PermissionSubject {
  return (PRINCIPAL_SUBJECTS[principal.kind] as (value: CallPrincipal) => PermissionSubject)(principal);
}
