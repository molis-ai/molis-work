import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  ALL_PLUGINS_SUBJECT_KEY, ASSET_MANAGE_PERMISSIONS, ASSISTANT_ON_REQUEST, capability as capabilities, editableAssetKindOf, permissionScopeKey, subjectKeyOf, WORK_RECORDS_READ_PERMISSION,
  type EffectClass, type PermissionCheckRequest, type PermissionDecision, type PermissionDenyFloor, type PermissionScope, type PermissionScopeKey, type PermissionSubject,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { WORKSPACE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SESSIONS_HISTORY_PERMISSION } from "@molis-ai/molis-work-contracts/services/sessions";

/** A stored row as the evaluation needs it. */
export interface GrantView {
  readonly grantId: string;
  readonly mcpIdentity?: string;
  readonly origin: "action_as_grant" | "explicit_grant";
}

/** What is stored for one name (decision 143): always allow, ask every time or don't allow. Of several, the refusal wins, then the asking. */
export interface StoredAnswer { readonly allow?: GrantView; readonly ask?: GrantView; readonly deny?: GrantView }

/** The grants the evaluation may read; the service hands in its in-memory index. */
export interface GrantLookup {
  find(scopeKey: PermissionScopeKey, subjectKey: string, capability: string): StoredAnswer;
  /** Spends a one-time grant bound to exactly this key and call; undefined when there is none to spend. */
  spendOnce(grantId: string, key: { scopeKey: PermissionScopeKey; subjectKey: string; capability: string; callId: string }): GrantView | undefined;
  /** The allow the person gave for one conversation (Runtime session) of an outside client; undefined when there is none. */
  conversation(scopeKey: PermissionScopeKey, subjectKey: string, capability: string, conversationId: string): GrantView | undefined;
}

/** One question as a rule sees it: the request, the row stored under exactly its name, and where to look for anything else. */
interface Asked {
  readonly request: PermissionCheckRequest;
  readonly own: StoredAnswer;
  readonly grants: GrantLookup;
  readonly holds: (permission: string) => boolean;
}

/** `allow`; `tier`: as the project's command tier says; `ask`: the person's card; `refuse`: only a stored allow lets it through, and nobody is asked. */
type Unset = "allow" | "tier" | "ask" | "refuse";

/** How one kind of permission is decided. A name is decided by the row with the longest `name` it starts with. */
export interface PermissionRule {
  readonly name: string;
  /** The answer while the person said nothing. `allow` and `tier` are for the enabled parts of the scope only; to anyone else they are `ask`. */
  readonly unset: Readonly<Record<EffectClass, Unset>>;
  /** Why it is refused, for `unset: "refuse"`. */
  readonly refusal?: string;
  /** What the Home's row under the same name does to a question asked in a space: only a refusal and "ask every time" count, or its allow as well. */
  readonly home?: "refuses" | "answers";
  /** A switch of the Home above this one, for the caller or for every plugin at once: turned off, this is refused too. */
  readonly under?: string;
  /** The person's own act is no grant here: they answer by the stored allow like anyone else. */
  readonly personToo?: true;
  /** Turned off or taken back, it stays off: the refusal is kept, so the default never brings it back. */
  readonly staysOff?: true;
  /** Asked in the Home by a plugin working in a project, the plugin has to be enabled in that project. */
  readonly enabledWhereCalled?: true;
  /** A Manifest permission the subject has to hold beside the stored allow, the person's own act included. */
  readonly needs?: string;
  /** It has nothing to do with the project folder a path lies in. */
  readonly outsideFolders?: true;
  /** Decided by other records than a row of its own. */
  readonly decide?: (asked: Asked) => PermissionDecision;
  /** Who else it lets through while nothing is stored. */
  readonly passes?: (asked: Asked) => PermissionDecision | undefined;
}

export const deny = (floorId: PermissionDenyFloor, reason: string): PermissionDecision => ({ verdict: "deny", floorId, reasonKey: `permissions.deny.${reason}` });
export const allowed = (grant: GrantView): PermissionDecision => ({ verdict: "allow", grantId: grant.grantId, via: grant.origin === "action_as_grant" ? "action_as_grant" : "persistent_grant" });
const byDefault: PermissionDecision = { verdict: "allow", via: "scope_default" };

export const HOME_SCOPE_KEY = permissionScopeKey({ kind: "home" });

/** The subject key of a partition's own settings: its trust tier, its folders' modes and, for the personal space, its cross-space switch. */
export const spaceSubjectKey = (partitionId: string) => `space:${partitionId}`;

/** The space a request is about; none for the Home. */
export const partitionOf = (scope: PermissionScope): string | undefined => scope.kind === "partition" ? scope.partitionId : undefined;

/** Whether the personal space has ticked `other` (or every space, unless `other` is explicitly denied) under its switch. */
export function personalAllows(other: string, grants: GrantLookup): boolean {
  const scope = permissionScopeKey({ kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }), subject = spaceSubjectKey(PERSONAL_SPACE_PROJECT_ID);
  const read = (capability: string) => grants.find(scope, subject, capability);
  const on = (capability: string) => { const found = read(capability); return Boolean(found.allow && !found.deny); };
  if (!on(capabilities.spaceCross)) return false;
  const project = read(capabilities.spaceUse(other));
  if (project.deny) return false;
  return Boolean(project.allow) || on(capabilities.spaceUse("all"));
}

/**
 * Who the in-scope defaults (steps 3–4) are for, once step 1 found the subject enabled: the enabled parts of one scope (§2.4 table). A site
 * and a desktop application pass only on a lasting grant. An outside MCP server the person added here (§2.3 ⑤, its adding is the grant for its
 * own tools, `mcp-tool:<id>:*`) is in scope for its own tools only: not a Work action, a project folder or another server's tool. The runtime's
 * own identity (`system`) stays inside the space its call came from.
 */
export function inScope({ subject, capability, scope, caller }: PermissionCheckRequest): boolean {
  if (subject.kind === "browser" || subject.kind === "desktop_app") return false;
  if (subject.kind === "mcp") return capability.startsWith(capabilities.mcpTool(subject.serverId, ""));
  if (subject.kind === "system") return partitionOf(scope) !== undefined && partitionOf(scope) === caller.project_id;
  return true;
}

/**
 * Reading an asset's bytes by its UUID (batch 111-1, C-11). The partition the bytes belong to is the platform's own record (`assetPartition`);
 * without it the read is refused. In that partition it is an ordinary read of the space. From another one it passes on the allow the person's
 * publishing recorded for the reading space as a whole, or where the personal space has ticked the other space; anything else is refused, not
 * asked: publishing is how an asset is given, and the reader has nothing to agree to.
 */
function assetRead({ request, grants }: Asked): PermissionDecision {
  const here = partitionOf(request.scope), home = request.assetPartition;
  const refused = deny("C-11", "asset_not_published");
  if (here === undefined || home === undefined || request.effect !== "read" || !inScope(request)) return refused;
  if (home === here) return byDefault;
  const published = grants.find(permissionScopeKey(request.scope), spaceSubjectKey(here), request.capability);
  if (published.deny) return deny("explicit_deny", "explicit");
  if (published.allow) return allowed(published.allow);
  const ticked = here === PERSONAL_SPACE_PROJECT_ID ? personalAllows(home, grants) : home === PERSONAL_SPACE_PROJECT_ID && personalAllows(here, grants);
  return ticked ? byDefault : refused;
}

/** Publishing into a project is the person's act; the Assistant does it only where the person turned it on, working in the personal space. */
function publish({ request: { subject, scope, caller }, own }: Asked): PermissionDecision {
  return own.allow && subject.kind === "assistant" && partitionOf(scope) === PERSONAL_SPACE_PROJECT_ID && caller.project_id === PERSONAL_SPACE_PROJECT_ID
    && caller.delegated_by === undefined && caller.judgment_use === undefined ? allowed(own.allow) : deny("explicit_deny", "space_push");
}

/** D-22. The switch counts for the very server it was turned on for. Even the person reading settings cannot turn a hint on by reading it. */
const trustedHint = ({ request, own }: Asked): PermissionDecision =>
  request.subject.kind === "mcp" && own.allow?.mcpIdentity && own.allow.mcpIdentity === request.mcpIdentity ? allowed(own.allow) : deny("explicit_deny", "permission_required");

/**
 * Who may change a personal asset beside the person: an enabled plugin that holds the kind's manage permission (user decision 103) and has not
 * had that service refused in this scope or in the Home; and the Assistant for what `ASSISTANT_ON_REQUEST` names, where the asking is the
 * consent, in the space the call comes from and for no other subject.
 */
function assetEditors({ request, grants, holds }: Asked): PermissionDecision | undefined {
  const { subject, scope, effect } = request, kind = editableAssetKindOf(request.capability), manage = kind && ASSET_MANAGE_PERMISSIONS[kind];
  if (manage && subject.kind === "plugin" && holds(manage)
    && ![permissionScopeKey(scope), HOME_SCOPE_KEY].some(at => grants.find(at, subjectKeyOf(subject), capabilities.service(manage)).deny)) return { verdict: "allow", via: "manage_permission" };
  const sameSpace = (partitionOf(scope) ?? null) === request.caller.project_id;
  return kind && subject.kind === "assistant" && ASSISTANT_ON_REQUEST[kind]?.includes(effect) && sameSpace ? { verdict: "allow", via: "assistant_on_request" } : undefined;
}

const ordinary = { read: "allow", local_write: "allow", exec: "ask", external_send: "ask", destructive: "ask" } as const;
/**
 * In a project folder: a command follows the project's tier, and a write is never a default (spec §5.9 item 38). It holds for whatever names a
 * path as well, except what is refused without a stored allow.
 */
export const inFolder = { read: "allow", local_write: "ask", exec: "tier", external_send: "ask", destructive: "ask" } as const;
const refused = { read: "refuse", local_write: "refuse", exec: "refuse", external_send: "refuse", destructive: "refuse" } as const;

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

/**
 * The reads that hand over what is the person's own rather than the plugins' in common: the files of a project's folders, the text of their conversations
 * in other AI tools, and the originals they brought in. Each space agrees to them for itself (S-closed-permissions); their AI's allowance, which shows
 * nobody what is in a space, is not among them.
 */
export const THEIR_OWN_SERVICES: readonly string[] = [WORKSPACE_READ_PERMISSION, SESSIONS_HISTORY_PERMISSION, "materials:original"];

const heldService = { refusal: "service_not_held", enabledWhereCalled: true, staysOff: true } as const;

/** Every kind of permission, one row each. */
const RULES: readonly PermissionRule[] = ([
  // Held whatever effect it is asked with, its read-only look at the machine included (12-05 review).
  ...THIS_COMPUTER_SERVICES.map(permission => ({ name: capabilities.service(permission), unset: refused, home: "answers" as const, ...heldService })),
  // The project's work records hold what the person was working on (decision 109): a read no default gives, declared by the plugin and agreed to by the person.
  { name: capabilities.service(WORK_RECORDS_READ_PERMISSION), unset: refused, home: "refuses", under: capabilities.pluginContext, needs: WORK_RECORDS_READ_PERMISSION, ...heldService },
  // What is the person's own in a space (`THEIR_OWN_SERVICES`): agreed to there, whatever any other space agreed to.
  ...THEIR_OWN_SERVICES.map(permission => ({ name: capabilities.service(permission), unset: refused, home: "refuses" as const, ...heldService })),
  // One item of what the person is working on: an ordinary read, with two switches above its own.
  { name: `${capabilities.pluginContext}:`, unset: { ...refused, read: "allow", local_write: "allow" }, home: "refuses", under: capabilities.pluginContext, ...heldService },
  // One that runs a command, sends out or deletes (batch 113 P3) passes only on the lasting allow of the person's install, enable or add: never a default, never asked.
  { name: capabilities.service(""), unset: { ...refused, read: "allow", local_write: "allow" }, home: "refuses", ...heldService },
  { name: capabilities.mcpTrustAnnotations, unset: refused, personToo: true, decide: trustedHint },
  { name: "mcp-tool:", unset: ordinary, enabledWhereCalled: true },
  { name: capabilities.assetRead(""), unset: refused, decide: assetRead },
  // Who may change a Skill, a Character or a judgment rule is the person alone unless a grant says otherwise: anyone else is refused, not asked.
  { name: "asset:edit:", unset: refused, refusal: "asset_edit", outsideFolders: true, passes: assetEditors },
  { name: capabilities.spacePush(""), unset: refused, decide: publish },
  // Local files and network pass only on the stored allow the install asked for.
  { name: "local:", unset: refused, refusal: "local_access", personToo: true, outsideFolders: true, staysOff: true },
  // On the stored allow the install preview recorded (C-10).
  { name: "plugin:read-predecessor:", unset: refused, refusal: "predecessor_not_held", personToo: true },
  { name: "plugin:consent:", unset: refused, refusal: "consent_not_held", personToo: true },
  { name: capabilities.pluginDir(""), unset: refused, refusal: "directory_not_held", home: "answers", personToo: true },
  { name: capabilities.operateComputer, unset: refused, refusal: "computer_disabled", personToo: true, staysOff: true },
  { name: capabilities.operateBrowser, unset: ordinary, staysOff: true },
  // Acting on a page this computer serves goes without asking until the person has every step asked again (decision 138).
  { name: capabilities.operateLocalPage, unset: ordinary, staysOff: true },
  // Commands without a sandbox (D-28) and dictation sent to a service (120-2) are the person's informed consent, given in settings and never on a card.
  ...[capabilities.commandsWithoutSandbox, capabilities.voiceTranscription].map(name => ({ name, unset: refused, refusal: "not_agreed", personToo: true as const })),
  // Conversations in other AI tools are read by an AI only where the person opened them for the project.
  { name: capabilities.sessionsRead, unset: refused, refusal: "sessions_off" },
  ...[capabilities.workspaceAuto, capabilities.agentNetwork, capabilities.memoryUse, capabilities.memoryCard("")].map(name => ({ name, unset: ordinary, staysOff: true as const })),
  // Work with nobody there runs on what the person agreed to on the platform's card, and there is nobody to ask (decision 119).
  { name: capabilities.runsByItself, unset: refused, refusal: "not_turned_on" },
  // A better version of what the person is trying takes its place on what the install sheet recorded, never on the space's default (S-plugin-trial).
  { name: capabilities.renewTrial, unset: refused, refusal: "not_turned_on" },
  { name: "dir:", unset: inFolder },
  { name: capabilities.exec(""), unset: inFolder },
  { name: capabilities.action(""), unset: ordinary, home: "refuses", staysOff: true },
  // Tools, the other switches of a space or the Home, and whatever a plugin named itself.
  { name: "", unset: ordinary },
] satisfies PermissionRule[]).sort((left, right) => right.name.length - left.name.length);

/** The row named by nothing takes what no other row does. */
export const ruleOf = (capability: string): PermissionRule => RULES.find(({ name }) => capability.startsWith(name))!;

/** Whether the Home switch above this permission is off, for this subject or for every plugin. */
export const switchedOffAbove = (rule: PermissionRule, subject: PermissionSubject, grants: GrantLookup): boolean =>
  rule.under !== undefined && [subjectKeyOf(subject), ALL_PLUGINS_SUBJECT_KEY].some(key => grants.find(HOME_SCOPE_KEY, key, rule.under!).deny);
