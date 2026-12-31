import { resolveActionLibraryWords } from "./action-words.js";
import { createHash } from "node:crypto";
import {
  ActionError,
  LOCAL_PERSON_ACTOR_ID,
  PERSONAL_SPACE_PROJECT_ID,
  actionReachesAudience,
  requireSynchronous,
  type ActionCallContext,
  type ActionExecutionContext,
  type ExactActionReference, assertCallerCurrent
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { capability, mcpActionReference, type PermissionGrantRecord, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { UnattendedCoverage } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentRecord } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import {
  AGENT_AUTHORIZATIONS_PROVIDER_ID,
  AUTHORIZATION_OWNERS,
  agentAuthorizationActions,
  type AgentDelegationActionChoice,
  type AgentDelegationScope,
  type AgentDelegationState,
  type AuthorizationChange,
  type AuthorizationDetail,
  type AuthorizationEntry,
  type AuthorizationFilter,
  type AuthorizationKey,
  type AuthorizationList,
  type AuthorizationOwner,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { PLUGIN_CONSENT_CAPABILITY_PREFIX, pluginConsentsFromGrant } from "@molis-ai/molis-work-plugin-runtime";
import { redactSecrets, isExactAction } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner, resolveManifestText, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workDelegationKey, type AgentHost, type WorkDelegationStore } from "@molis-ai/molis-work-service-agent-host";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { assistantActionPolicyView, writeAssistantActionPolicy } from "./assistant/assistant-action-policy.js";
import { keptScopes, resolveAssistantDelegationChoices } from "./assistant/assistant-delegation-actions.js";
import { whenThere, type AssistantStore, type StoredWork, assistantWorkPermission } from "@molis-ai/molis-work-service-assistant";
import { consentsChanged } from "./entry-user-action.js";
import { installedProjectPlugins } from "./effective-plugin-manifests.js";
import { homeConsentLedger } from "./home-plugin-store.js";
import { homePermissionServiceNow } from "./home-side.js";
import { installedPluginEntries } from "./installed-stage-identity.js";
import { grantClientId, grantProjectId, listClientGrants } from "./mcp-action-client.js";
import { HOST_SURFACE_REGISTRATIONS } from "./platform-sync-catalog.js";
import { heldInstalls, type HeldInstall } from "./plugin-callers.js";
import type { HostActionDirectory, HostHomeParts, HostPersonEntry, HostPluginReach, HostProjects } from "./project-host-ports.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { runningPluginTextIn } from "./running-plugin-text.js";
import { declarationText, directoryWordResolver, installationText, manifestWordResolver, platformSurfaceText } from "./ui-text-provider.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";

const actor = LOCAL_PERSON_ACTOR_ID;
const defaultPersonSource = { kind: "person", actor_id: actor } as const;
const missing = () => new ActionError("actions.missing", "Grant not found", { text_key: "workbench.authorization.error.missing" });
const stale = (current: AuthorizationEntry) => new ActionError("actions.conflict", "Grant changed", { text_key: "workbench.authorization.error.changed", details: { current } });
const controlFor = (caller: ActionExecutionContext) => ({
  beforeEffect: caller.beforeEffect,
  assertCurrent: () => { assertCallerCurrent(caller); },
});

function parsedArray(id: string): unknown[] {
  try { const value: unknown = JSON.parse(id); return Array.isArray(value) ? value : []; } catch { return []; }
}

// ── MCP client grants, assistant action policies & owner display titles ──────────────────────────────────────────────

export function mcpAuthorization(grant: PermissionGrantRecord, title?: string, actorName?: string): AuthorizationEntry {
  const allow = grant.effect === "allow", client = actorName ?? grantClientId(grant);
  const clientSwitch = grant.capability === capability.clientUse;
  const reason = grant.lifespan === "conversation" ? t.text("workbench.authorization.client-conversation", { conversation: grant.conversationId })
    : clientSwitch ? t.text("workbench.authorization.ongoing") : undefined;
  return { owner: "mcp-client", id: grant.grantId, expected: grant.grantId, project_id: grantProjectId(grant), title: clientSwitch ? t.text("workbench.authorization.client-space-access", { client }) : title ?? grant.capability,
    actor: client, scope: [grant.capability], mode: allow ? "automatic" : "confirm", lifetime: grant.lifespan === "conversation" ? "conversation" : "ongoing", expires_at: null,
    ...(reason ? { reason } : {}),
    status: allow ? "active" : "revoked", source: defaultPersonSource, recent_use_at: null, changes: allow ? ["revoke"] : [] };
}

/** A client's grant by its id; revoking one ends the client's calls relying on it before their next write (C-09). */
export async function readMcpAuthorization(service: UnifiedPermissionService, id: string, clients: ReadonlyMap<string, string>,
  title: (grant: PermissionGrantRecord) => string | undefined, caller: ActionExecutionContext,
  change?: Extract<AuthorizationChange, { kind: "revoke" }>): Promise<AuthorizationDetail> {
  const grant = (await listClientGrants(service, caller)).find(row => row.grantId === id);
  if (!grant) throw missing();
  const current = mcpAuthorization(grant, title(grant), clients.get(grantClientId(grant)));
  if (!change) return current;
  if (change.expected !== grant.grantId || grant.effect !== "allow") throw stale(current);
  const control = controlFor(caller);
  await control.beforeEffect();
  control.assertCurrent();
  await service.revoke(caller, grant.grantId);
  return { ...current, status: "revoked", changes: [], availability: "unavailable" };
}

export async function authorizationOwnerTitles(host: HostActionDirectory & HostHomeParts & HostPluginReach & HostProjects, project?: LocalHostProjectReference,
  otherScopes?: { home: string; projects: ReadonlySet<string> }): Promise<ReadonlyMap<string, string>> {
  const home = otherScopes?.home ?? host.shelf?.homeDirectory;
  const names = new Map<string, string>();
  for (const { provider } of host.inspectActionMetadata({ actor_id: actor, project_id: project?.project_id ?? null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, project)) {
    for (const id of [provider.provider_id, provider.plugin_id, provider.plugin_install_id]) if (id && provider.title) names.set(id, provider.title);
  }
  for (const { manifest } of HOST_SURFACE_REGISTRATIONS) {
    names.set(manifest.plugin_uuid, pluginNameWords(manifest, directoryWordResolver(platformSurfaceText(manifest))).name);
  }
  for (const installed of installedProjectPlugins(home)) {
    if (!installed.manifest) continue;
    const title = pluginNameWords(installed.manifest, directoryWordResolver(declarationText(installed, home))).name;
    names.set(installed.plugin_id, title);
    if (installed.record) names.set(installed.record.install_id, title);
  }
  const shelf = host.shelf;
  for (const record of shelf?.records() ?? []) {
    const manifest = shelf?.manifestOf(record.plugin_id);
    const title = manifest ? pluginNameWords(manifest, directoryWordResolver(platformSurfaceText(manifest))).name : record.plugin_id;
    names.set(record.install_id, title); names.set(record.plugin_id, title);
  }
  const selected = project ? await host.withProject(project, async runtime => {
    const running = runningPluginTextIn({ store: runtime.store, localHost: host, projectId: project.project_id });
    return Promise.all(installedPluginEntries(runtime.store.db).map(async entry =>
      ({ ...entry, reader: (await running({ plugin_id: entry.record.plugin_id, install_id: entry.record.install_id }))?.reader })));
  }).catch(() => []) : [];
  const other = otherScopes && otherScopes.projects.size > 0 ? heldInstalls(otherScopes.home, undefined, { home: false, projects: otherScopes.projects }) : [];
  for (const entry of [...selected, ...other]) {
    const { record, manifest } = entry, reader = ("reader" in entry ? entry.reader : undefined) ?? installationText(record, home);
    const title = manifest ? pluginNameWords(manifest, directoryWordResolver(reader)).name : record.plugin_id;
    names.set(record.install_id, title); names.set(record.plugin_id, title);
  }
  names.set(ASSISTANT_PLUGIN_ID, t.text("workbench.settings-renderer.assistant"));
  return names;
}

type Policy = NonNullable<Awaited<ReturnType<typeof assistantActionPolicyView>>>;
export function assistantPolicyEntry(key: string, policy: Pick<Policy, "enabled" | "confirm_always" | "expected">, view?: Policy, meta?: { title: string; provider: string }): AuthorizationDetail {
  const enabled = policy.enabled, confirm = policy.confirm_always;
  return { owner: "assistant-policy", id: key, expected: policy.expected, project_id: null, title: view?.title ?? meta?.title ?? String(parsedArray(key)[0] ?? ""),
    actor: t.text("workbench.settings-renderer.assistant"), scope: [view?.provider ?? meta?.provider ?? String(parsedArray(key)[1] ?? "")], mode: "confirm", lifetime: "ongoing", expires_at: null,
    status: enabled ? "restricted" : "revoked", source: defaultPersonSource, recent_use_at: null, changes: enabled ? ["disable", ...view?.reversible && !confirm ? ["confirm" as const] : []] : [],
    ...(view ? { action: { capability_id: view.capability_id, provider_id: view.provider_id } } : {}) };
}

export async function readAssistantPolicy(host: HostActionDirectory & HostHomeParts & HostPluginReach & HostProjects, owner: AssistantStore, reference: LocalHostProjectReference, id: string,
  caller: ActionExecutionContext, change?: Extract<AuthorizationChange, { owner: "assistant-policy" }>): Promise<AuthorizationDetail> {
  const [capability_id, provider_id] = parsedArray(id);
  if (typeof capability_id !== "string" || typeof provider_id !== "string") throw missing();
  const actionRef: ExactActionReference = { capability_id, provider_id };
  const row = await assistantActionPolicyView(host, owner, reference, actionRef);
  if (!row) {
    const policy = owner.policies.read(actor).forAction(id);
    if (!change && (!policy.enabled || policy.confirm_always)) return { ...assistantPolicyEntry(id, policy), availability: "unavailable", changes: [] };
    throw missing();
  }
  const current = assistantPolicyEntry(id, row, row);
  if (!change) return { ...current, availability: row.enabled ? "available" : "unavailable" };
  if (change.expected !== row.expected || !current.changes.includes(change.kind)) throw stale(current);
  const saved = await writeAssistantActionPolicy(owner, row, { expected: change.expected,
    ...(change.kind === "disable" ? { enabled: false } : { confirm_always: true }) }, controlFor(caller));
  return assistantPolicyEntry(id, saved, row);
}

// ── Work delegations ─────────────────────────────────────────────────────────────────────────────────────────────────

const selectedDelegation = (state: AgentDelegationState) => state.selections.find(row => row.id === state.selection_id);
const delegationVersion = (state: AgentDelegationState) => JSON.stringify([state.storage_version, state.selection_id, selectedDelegation(state)?.revision]);
type ActionNames = ReadonlyMap<string, { title: string; provider: string }>;
const scopeName = (scope: AgentDelegationScope, actions?: ActionNames) => scope.kind === "command-exact" ? scope.workspace_path
  : actions?.get(JSON.stringify([scope.action.capability_id, scope.action.provider_id]))?.title ?? scope.action.capability_id;

function delegationEntry(store: WorkDelegationStore, state: AgentDelegationState, uses: ReadonlyMap<string, string>, work?: StoredWork,
  owners?: ReadonlyMap<string, string>, actions?: ActionNames): AuthorizationEntry | undefined {
  const row = selectedDelegation(state);
  if (!row) return undefined;
  const subject = state.subject, canChange = state.lifecycle === "open" && row.revoked_at === null;
  const status = store.cancellationPending(subject) || state.lifecycle === "ending" ? "settling" : state.lifecycle === "ended" ? "ended"
    : row.revoked_at ? "revoked" : row.mode === "automatic" ? "active" : "restricted";
  const executor = subject.executor.plugin_id;
  return { owner: "work-delegation", id: workDelegationKey(subject), expected: delegationVersion(state), project_id: subject.project_id,
    title: work?.title ?? (subject.kind === "ongoing" ? t.text("workbench.authorization.ongoing-delegation")
      : row.scopes[0] ? scopeName(row.scopes[0], actions) : t.text("workbench.authorization.work-delegation")),
    actor: executor === ASSISTANT_PLUGIN_ID ? t.text("workbench.settings-renderer.assistant") : owners?.get(executor) ?? executor,
    scope: row.scopes.map(scope => scopeName(scope, actions)), mode: row.mode, lifetime: subject.kind, expires_at: row.expires_at, status,
    source: { kind: "person", actor_id: row.granted_by }, recent_use_at: uses.get(row.id) ?? null, changes: store.cancellationPending(subject) && state.lifecycle === "open" ? ["settle"]
      : canChange ? [...row.scopes.length ? ["narrow" as const] : [], ...row.mode === "automatic" ? ["confirm" as const] : [],
        ...row.mode !== "read-only" ? ["read-only" as const] : [], "revoke"] : [] };
}

function delegationChoice(scope: AgentDelegationScope): AgentDelegationActionChoice | undefined {
  if (scope.kind === "action-objects") return { kind: "objects", action: scope.action, operations: scope.operations.map(row =>
    ({ key: row.key, targets: Object.entries(row.targets).map(([key, target]) => ({ key, ids: target.ids })) })) };
  if (scope.kind === "action-exact") return { kind: "exact", action: scope.action, input: JSON.parse(scope.input_json) as Record<string, unknown> };
  return undefined;
}

export async function listedWorkAuthorizations(store: WorkDelegationStore, assistant: AssistantStore, uses: ReadonlyMap<string, string>,
  owners?: ReadonlyMap<string, string>, actions?: ActionNames) {
  const works = new Map(assistant.list(actor, { archived: "any", limit: -1 }).map(work => [work.work_id, work]));
  return (await store.list()).flatMap(state => {
    if (state.subject.actor_id !== actor) return [];
    const view = delegationEntry(store, state, uses, state.subject.kind === "work" && state.subject.work.owner_id === ASSISTANT_PLUGIN_ID ? works.get(state.subject.work.id) : undefined, owners, actions);
    return view ? [view] : [];
  });
}

export async function readWorkAuthorization(store: WorkDelegationStore, host: HostPersonEntry, assistant: AssistantStore, id: string, caller: ActionExecutionContext,
  visible: (projectId: string | null) => boolean, recent: (projectId: string | null) => Promise<ReadonlyMap<string, string>>,
  change?: Extract<AuthorizationChange, { owner: "work-delegation" }>,
  resolveNames?: (projectId: string | null) => Promise<{ owners: ReadonlyMap<string, string>; actions: ActionNames }>): Promise<AuthorizationDetail> {
  let state = await store.readByKey(id), row = state && selectedDelegation(state);
  if (!state || !row || state.subject.actor_id !== actor || !visible(state.subject.project_id)) throw new ActionError("actions.missing", "Work delegation not found", { text_key: "workbench.authorization.error.work-missing" });
  const subject = state.subject;
  const [uses, resolvedNames] = await Promise.all([recent(subject.project_id), resolveNames ? resolveNames(subject.project_id) : Promise.resolve(undefined)]);
  const work = subject.kind === "work" && subject.work.owner_id === ASSISTANT_PLUGIN_ID ? whenThere(() => assistant.get(actor, subject.work.id)) : null;
  if (change) {
    const current = delegationEntry(store, state, uses, work ?? undefined, resolvedNames?.owners, resolvedNames?.actions)!;
    if (change.expected !== current.expected || !current.changes.includes(change.kind)) throw new ActionError("actions.conflict", "Work or permissions changed", { text_key: "workbench.authorization.error.work-changed", details: { current } });
    const token = { expected_version: state.storage_version, id: row.id, revision: row.revision };
    const control = { beforeEffect: caller.beforeEffect, assertCurrent: () => {
      assertCallerCurrent(caller);
      if (work) {
        assistant.permissionTransitions.assertWorkPermissionTransitionFree(work.work_id);
        const latest = assistantWorkPermission(assistant.get(actor, work.work_id))?.subject;
        if (!latest || workDelegationKey(latest) !== id) throw new ActionError("actions.conflict", "Work executor changed", { text_key: "workbench.authorization.error.worker-changed" });
      }
    } };
    state = change.kind === "revoke" ? await store.revoke(subject, token, control)
      : change.kind === "settle" ? (await store.settle(subject, { token, control }))!
      : await store.narrow(subject, token, { expires_at: row.expires_at, mode: change.kind === "narrow" ? row.mode : change.kind,
        scopes: change.kind === "narrow" ? keptScopes(row.scopes, change.keep) : row.scopes }, control);
    row = selectedDelegation(state)!;
  }
  const view = delegationEntry(store, state, uses, work ?? undefined, resolvedNames?.owners, resolvedNames?.actions)!;
  const choices = row.scopes.flatMap((scope, scope_index) => {
    const candidate = delegationChoice(scope); return candidate ? [{ candidate, scope_index }] : [];
  });
  const context = work ?? (subject.kind === "ongoing" ? assistant.list(actor, { limit: -1 }).find(item => {
    const original = assistantWorkPermission(item)?.subject;
    if (!original) return false;
    return workDelegationKey({ kind: "ongoing", actor_id: original.actor_id, project_id: original.project_id, executor: original.executor }) === id;
  }) : undefined);
  const summaries = (candidates: ReadonlyMap<number, Awaited<ReturnType<typeof resolveAssistantDelegationChoices>>["candidates"][number]> = new Map()) =>
    row!.scopes.map((scope, scope_index) => ({
      ...(candidates.get(scope_index) ?? { title: scopeName(scope, resolvedNames?.actions), state: "unavailable" as const,
        ...(scope.kind !== "action-objects" && redactSecrets(scope.input_json) === scope.input_json ? { exact_parameters: scope.input_json } : {}) }),
      scope_index,
    }));
  if (!context || !choices.length) return { ...view, candidates: summaries(), availability: "unknown" };
  try {
    const resolved = await resolveAssistantDelegationChoices(host, assistant, context, caller, choices.map(item => item.candidate));
    const candidates = await resolved.displayCandidates();
    return { ...view, availability: candidates.some(item => item.state !== "ready") ? "unavailable" : candidates.length === row.scopes.length ? "available" : "unknown",
      candidates: summaries(new Map(candidates.map((item, index) => [choices[index]!.scope_index, item]))) };
  } catch { return { ...view, candidates: summaries(), availability: "unknown" }; }
}

// ── Uninstalled plugin leftover agreements (S-authorization-settings, S-running-plugin-text) ─────────────────────────

const PLUGIN_PREFIX = "plugin:";
const CONSENT_KIND_TEXT: Readonly<Record<PluginConsentRecord["kind"], string>> = {
  default_wiring: "workbench.settings-plugins.default-wiring",
  default_group: "workbench.settings-plugins.default-input-group",
  local_directory: "workbench.settings-plugins.local-folders",
};

interface LeftAgreements {
  readonly uuid: string;
  readonly title: string;
  readonly consents: readonly PluginConsentRecord[];
  readonly grants: readonly PermissionGrantRecord[];
}

async function pluginGrants(service: UnifiedPermissionService | undefined, caller: ActionCallContext, uuid?: string): Promise<PermissionGrantRecord[]> {
  if (!service) return [];
  const found: PermissionGrantRecord[] = [];
  let cursor: string | null = null;
  do {
    const page = await service.listGrants(caller, { effect: "allow", ...(uuid ? { subjectKey: PLUGIN_PREFIX + uuid } : {}) }, { cursor, page_size: 200 });
    found.push(...page.items.filter(grant => grant.subjectKey.startsWith(PLUGIN_PREFIX) && !grant.capability.startsWith("delegation:")));
    cursor = page.next_cursor;
  } while (cursor);
  return found;
}

function pluginTitle(home: string, uuid: string, held: readonly HeldInstall[]): string {
  const last = held.filter(entry => entry.record.plugin_id === uuid && entry.manifest).at(-1);
  return last?.manifest ? pluginNameWords(last.manifest, directoryWordResolver(installationText(last.record, home))).name : uuid;
}

async function leftAgreements(home: string, caller: ActionCallContext, only?: string): Promise<LeftAgreements[]> {
  const held = heldInstalls(home);
  const installed = new Set(held.filter(entry => entry.record.state !== "uninstalled").map(entry => entry.record.plugin_id));
  const gone = (uuid: string) => !uuid.startsWith("system.") && !installed.has(uuid) && (only === undefined || uuid === only);
  const byPlugin = new Map<string, { consents: PluginConsentRecord[]; grants: PermissionGrantRecord[] }>();
  const of = (uuid: string) => byPlugin.get(uuid) ?? byPlugin.set(uuid, { consents: [], grants: [] }).get(uuid)!;
  for (const grant of await pluginGrants(homePermissionServiceNow(home), caller, only)) {
    const uuid = grant.subjectKey.slice(PLUGIN_PREFIX.length);
    if (!gone(uuid)) continue;
    if (grant.capability.startsWith(PLUGIN_CONSENT_CAPABILITY_PREFIX)) {
      for (const consent of pluginConsentsFromGrant(grant)) {
        if (consent.revoked_at === null) of(uuid).consents.push(consent);
      }
    } else {
      of(uuid).grants.push(grant);
    }
  }
  return [...byPlugin].map(([uuid, left]) => ({ uuid, title: pluginTitle(home, uuid, held), ...left }));
}

function uninstalledEntryOf(left: LeftAgreements, status: "active" | "revoked" = "active"): AuthorizationEntry {
  const ids = [...left.consents.map(row => "c:" + row.consent_id), ...left.grants.map(row => "g:" + row.grantId)].sort();
  const scope = [
    ...left.consents.map(row => `${t.text(CONSENT_KIND_TEXT[row.kind])} · ${row.subject}`),
    ...left.grants.map(row => `${t.text("workbench.authorization.plugin-permission")} · ${row.capability}`),
  ];
  return { owner: "uninstalled-plugin", id: left.uuid, expected: createHash("sha256").update(ids.join("\n")).digest("hex").slice(0, 32), project_id: null,
    title: left.title, actor: left.uuid, scope, mode: "automatic", lifetime: "ongoing", expires_at: null, status,
    source: defaultPersonSource, recent_use_at: null, changes: status === "active" ? ["revoke"] : [],
    reason: t.text(status === "active" ? "workbench.authorization.uninstalled-plugin-note" : "workbench.authorization.uninstalled-plugin-revoked") };
}

export async function uninstalledPluginAuthorizations(home: string, caller: ActionCallContext): Promise<AuthorizationEntry[]> {
  return (await leftAgreements(home, caller)).map(left => uninstalledEntryOf(left));
}

export async function uninstalledPluginAuthorization(home: string, uuid: string, caller: ActionExecutionContext,
  change?: Pick<AuthorizationChange, "expected">): Promise<AuthorizationDetail> {
  const [left] = await leftAgreements(home, caller, uuid);
  if (!left) throw missing();
  const current = uninstalledEntryOf(left);
  if (!change) return current;
  if (change.expected !== current.expected) throw stale(current);
  await caller.beforeEffect();
  requireSynchronous(caller.assert_authority_current?.());
  const service = homePermissionServiceNow(home);
  if (left.grants.length && !service) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "workbench.authorization.failed" });
  for (const grant of left.grants) await service!.revoke(caller, grant.grantId);
  if (left.consents.length) {
    const ledger = homeConsentLedger(home), at = new Date().toISOString();
    for (const consent of left.consents) ledger.revoke(consent.consent_id, at);
    consentsChanged();
  }
  return uninstalledEntryOf(left, "revoked");
}

// ── Authorization management provider & actions ──────────────────────────────────────────────────────────────────────

export interface AuthorizationManagementPorts {
  readonly host: MolisWorkLocalHost;
  readonly home: string;
  readonly assistant: () => AssistantStore;
  readonly agents: () => Promise<AgentHost>;
  readonly projects: ReadonlyMap<string, LocalHostProjectReference>;
  readonly clientNames: readonly { id: string; title: string }[];
  readonly contextProject: string | null;
}

const door = webEntryDoor<AuthorizationManagementPorts>("agent:authorizations");
const action = agentAuthorizationActions;
const canManage = (ports: AuthorizationManagementPorts, id: string | null) => id === null || ports.projects.has(id);
/** Owners whose rows already name who holds them; the others' actor is a plugin or provider id the page shows by its title. */
const SELF_NAMED: ReadonlySet<AuthorizationOwner> = new Set(["desktop-app", "browser", "mcp-client", "assistant-policy", "uninstalled-plugin", "unsandboxed-commands", "voice-transcription"]);

const personSource = (grant: PermissionGrantRecord) => ({
  kind: "person" as const,
  actor_id: typeof grant.coverage?.set_by === "string" ? grant.coverage.set_by : LOCAL_PERSON_ACTOR_ID,
});

function desktopAppAuthorization(grant: PermissionGrantRecord, uses?: ReadonlyMap<string, string>): AuthorizationEntry {
  const bundleId = grant.subjectKey.slice("desktop_app:".length);
  const title = typeof grant.coverage?.label === "string" ? grant.coverage.label
    : typeof grant.coverage?.name === "string" ? grant.coverage.name
      : grant.subjectLabel && "literal" in grant.subjectLabel && typeof grant.subjectLabel.literal === "string" ? grant.subjectLabel.literal
        : bundleId;
  return {
    owner: "desktop-app", id: grant.grantId, expected: grant.grantId, project_id: null, title, actor: bundleId, scope: [bundleId],
    mode: grant.effect === "allow" ? "automatic" : "confirm", lifetime: "ongoing", expires_at: null,
    status: grant.effect === "allow" ? "active" : "restricted", source: personSource(grant),
    recent_use_at: uses?.get(grant.grantId) ?? null, changes: ["revoke"],
  };
}

function browserSiteAuthorization(grant: PermissionGrantRecord, uses?: ReadonlyMap<string, string>): AuthorizationEntry {
  const origin = grant.subjectKey.slice("browser:".length);
  return {
    owner: "browser", id: grant.grantId, expected: grant.grantId, project_id: null, title: origin, actor: origin, scope: [origin],
    mode: grant.effect === "allow" ? "automatic" : "confirm", lifetime: "ongoing", expires_at: null,
    status: grant.effect === "allow" ? "active" : "restricted", source: personSource(grant),
    recent_use_at: uses?.get(grant.grantId) ?? null, changes: ["revoke"],
  };
}

function commandAuthorization(grant: PermissionGrantRecord, uses?: ReadonlyMap<string, string>): AuthorizationEntry {
  const projectId = grant.scope.kind === "partition" ? grant.scope.partitionId : null;
  // A check belongs to a folder and to nobody who works there (115-3): it goes by the platform's word for them, and by its own name.
  const check = grant.subjectKey.startsWith("folder_checks:") && typeof grant.coverage?.check === "string" ? grant.coverage.check : undefined;
  const actorId = check !== undefined ? t.text("workbench.checks.title") : grant.subjectKey.startsWith("plugin:") ? grant.subjectKey.slice("plugin:".length) : grant.subjectKey;
  const cmd = typeof grant.coverage?.command === "string" ? grant.coverage.command : undefined;
  const args = Array.isArray(grant.coverage?.args) ? grant.coverage.args.map(String) : [];
  const cwd = typeof grant.coverage?.cwd === "string" ? grant.coverage.cwd : ".";
  // A rule that lets its file change is named by what it covers (`node --test tests/*.test.js`), not by the file it was made from.
  const title = check ?? (cmd && !grant.coverage?.file ? [cmd, ...args].join(" ")
    : grant.subjectLabel && "literal" in grant.subjectLabel && typeof grant.subjectLabel.literal === "string" ? grant.subjectLabel.literal
      : grant.capability);
  return {
    owner: "command", id: grant.grantId, expected: grant.grantId, project_id: projectId, title, actor: actorId,
    scope: [cmd ?? title, cwd], mode: "automatic", lifetime: "ongoing", expires_at: null,
    status: "active", source: personSource(grant), recent_use_at: uses?.get(grant.grantId) ?? null, changes: ["revoke"],
  };
}

/**
 * The person's consent to run commands while this computer has no working system sandbox (D-28): one allow for the whole computer.
 * Each command is still asked, so it reads as confirming; the page names it in its own words. Revoking it stops what it allowed.
 */
function unsandboxedCommandsAuthorization(grant: PermissionGrantRecord): AuthorizationEntry {
  return {
    owner: "unsandboxed-commands", id: grant.grantId, expected: grant.grantId, project_id: null, title: grant.capability, actor: grant.subjectKey,
    scope: [], mode: "confirm", lifetime: "ongoing", expires_at: null, status: "active", source: personSource(grant), recent_use_at: null, changes: ["revoke"],
  };
}

/** The transcription service the person's dictation goes to (S-voice-input): the service by its name, and the address as its scope. */
function voiceTranscriptionAuthorization(grant: PermissionGrantRecord): AuthorizationEntry {
  const { name, origin } = grant.coverage ?? {};
  return {
    owner: "voice-transcription", id: grant.grantId, expected: grant.grantId, project_id: null, title: typeof name === "string" ? name : grant.capability, actor: grant.subjectKey,
    scope: typeof origin === "string" ? [origin] : [], mode: "automatic", lifetime: "ongoing", expires_at: null, status: "active", source: personSource(grant),
    recent_use_at: null, changes: ["revoke"],
  };
}

/** Work of a plugin the person let run with nobody there (S-unattended-work): what it may do by itself, each action by its title. */
function unattendedAuthorization(ports: AuthorizationManagementPorts, grant: PermissionGrantRecord): AuthorizationEntry {
  const coverage = grant.coverage as unknown as UnattendedCoverage, { subjectLabel } = grant, projectId = grant.scope.kind === "partition" ? grant.scope.partitionId : null;
  return {
    owner: "unattended-work", id: grant.grantId, expected: grant.grantId, project_id: projectId,
    title: subjectLabel && "literal" in subjectLabel && subjectLabel.literal ? subjectLabel.literal : grant.subjectKey, actor: coverage.plugin_uuid,
    scope: [...(coverage.reads ? [t.text("workbench.grant-card.project")] : []), ...new Set(coverage.uses.map(({ action }) => actionTitle(ports, action, projectId, "workflow"))),
      ...(coverage.hands ?? []).map(({ title }) => t.text("workbench.authorization.plugin-handover-to", { plugin: title }))],
    mode: "automatic", lifetime: "ongoing", expires_at: null, status: "active", source: personSource(grant), recent_use_at: null, changes: ["revoke"],
  };
}

/** The AI of one plugin may hand work to another without being asked (S-agent-handover): shown with the one that hands it out. */
function handoverAuthorization(grant: PermissionGrantRecord): AuthorizationEntry {
  const { subjectKey, subjectLabel, coverage } = grant, plugin = subjectLabel && "literal" in subjectLabel && subjectLabel.literal ? subjectLabel.literal : String(coverage?.to ?? grant.capability);
  return {
    owner: "plugin-handover", id: grant.grantId, expected: grant.grantId, project_id: grant.scope.kind === "partition" ? grant.scope.partitionId : null,
    title: t.text("workbench.authorization.plugin-handover-to", { plugin }), actor: subjectKey.startsWith(PLUGIN_PREFIX) ? subjectKey.slice(PLUGIN_PREFIX.length) : ASSISTANT_PLUGIN_ID, scope: [plugin],
    mode: "automatic", lifetime: "ongoing", expires_at: null, status: "active", source: personSource(grant), recent_use_at: null, changes: ["revoke"],
  };
}

/** Better versions of a plugin the person is trying take its place by themselves (S-plugin-trial). */
function trialRenewalAuthorization(grant: PermissionGrantRecord): AuthorizationEntry {
  const { subjectKey, subjectLabel } = grant, id = subjectKey.startsWith(PLUGIN_PREFIX) ? subjectKey.slice(PLUGIN_PREFIX.length) : subjectKey;
  return {
    owner: "trial-renewal", id: grant.grantId, expected: grant.grantId, project_id: grant.scope.kind === "partition" ? grant.scope.partitionId : null,
    title: subjectLabel && "literal" in subjectLabel && subjectLabel.literal ? subjectLabel.literal : id, actor: id, scope: [t.text("workbench.authorization.trial-renewal-scope")],
    mode: "automatic", lifetime: "ongoing", expires_at: null, status: "active", source: personSource(grant), recent_use_at: null, changes: ["revoke"],
  };
}

const trialRenewalQuery = { capabilityPrefix: capability.renewTrial, effect: "allow" as const };
const handoverQuery = { capabilityPrefix: capability.handWork(""), effect: "allow" as const };
const unattendedQuery = { capabilityPrefix: capability.runsByItself, effect: "allow" as const };
const voiceQuery = { scopeKey: "home" as const, capabilityPrefix: capability.voiceTranscription, effect: "allow" as const };
const unsandboxedQuery = { scopeKey: "home" as const, capabilityPrefix: capability.commandsWithoutSandbox, effect: "allow" as const };

function clientNames(ports: AuthorizationManagementPorts, grants: readonly PermissionGrantRecord[]) {
  const clients = new Map(ports.clientNames.map(row => [row.id, row.title]));
  clients.set("agent:prologue", "Prologue");
  for (const grant of grants) { const id = grantClientId(grant); if (!clients.has(id)) clients.set(id, id); }
  return clients;
}

const clientGrants = (ports: AuthorizationManagementPorts, caller: ActionExecutionContext) => {
  const service = ports.host.permissions?.service;
  return service ? listClientGrants(service, caller) : Promise.resolve([]);
};

async function actionTitles(ports: AuthorizationManagementPorts, ref: LocalHostProjectReference | undefined) {
  const catalog = await ports.host.inspectPreparedActionMetadata({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: ref?.project_id ?? null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, ref)
    .catch(() => []);
  return new Map(catalog.map(view => [JSON.stringify([view.capability_id, view.provider.provider_id]),
    { title: view.action.title, provider: view.provider.title }]));
}

function grantTitle(ports: AuthorizationManagementPorts, grant: PermissionGrantRecord): string | undefined {
  const target = mcpActionReference(grant.capability);
  return target ? actionTitle(ports, target, grantProjectId(grant)) : undefined;
}

/**
 * What an action is called where the project has it running, else as its installed plugin declares it; no project is opened to say so. `workflow`: one that
 * work with nobody there comes to, which may be offered to nobody else, in the words its card had.
 */
function actionTitle(ports: AuthorizationManagementPorts, target: ExactActionReference, projectId: string | null, audience: "user" | "workflow" = "user"): string {
  const ref = projectId ? ports.projects.get(projectId) : undefined;
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] };
  const live = ports.host.inspectActionMetadata(caller, ref).find(view => isExactAction(view, target));
  if (live) return audience === "workflow" ? resolveActionLibraryWords([live], { host: ports.host, homeDirectory: ports.home }).titles.get(live) ?? live.action.title : live.action.title;
  const installed = installedProjectPlugins(ports.home).find(entry => entry.plugin_id === target.provider_id);
  const manifest = installed?.manifest;
  const declared = manifest?.actions?.find(row => row.capability_id === target.capability_id && actionReachesAudience(row.action, audience));
  if (!manifest || !declared) return target.capability_id;
  const reader = declarationText(installed, ports.home);
  return resolveManifestText(pluginTextOwner(manifest), declared.action.title, declared.action.title_text, manifestWordResolver(reader));
}

async function resolveAuthorizationNames(ports: AuthorizationManagementPorts, projectId: string | null | undefined) {
  const selected = projectId === undefined ? ports.contextProject : projectId;
  const ref = selected ? ports.projects.get(selected) : undefined;
  const [owners, actions] = await Promise.all([authorizationOwnerTitles(ports.host, ref, { home: ports.home, projects: new Set() }).catch(() => new Map<string, string>()), actionTitles(ports, ref)]);
  return { ref, owners, actions };
}

async function listAuthorizations(ports: AuthorizationManagementPorts, filter: AuthorizationFilter, caller: ActionExecutionContext): Promise<AuthorizationList> {
  if (filter.project_id !== undefined && !canManage(ports, filter.project_id)) throw missing();
  const saved = clientGrants(ports, caller);
  const labels = saved.then(grants => clientNames(ports, grants));
  let agentHost: Promise<AgentHost> | undefined;
  const agents = () => agentHost ??= ports.agents();
  let recentUses: Promise<ReadonlyMap<string, string>> | undefined;
  const uses = () => recentUses ??= agents().then(async host => {
    if (filter.project_id) await host.reviews.refresh(filter.project_id).catch(() => undefined);
    return host.reviews.recentAuthorizationUses();
  });
  let resolvedNames: ReturnType<typeof resolveAuthorizationNames> | undefined;
  const names = () => resolvedNames ??= resolveAuthorizationNames(ports, filter.project_id);
  const service = ports.host.permissions?.service;
  const reads: Record<AuthorizationOwner, () => Promise<readonly AuthorizationEntry[]>> = {
    "work-delegation": async () => {
      const owner = (await agents()).workDelegations("prologue"), known = await names();
      if (!owner) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "workbench.authorization.failed" });
      return listedWorkAuthorizations(owner, ports.assistant(), await uses(), known.owners, known.actions);
    },
    "desktop-app": async () => {
      if (!service) return [];
      const rows = (await service.listGrants(caller, { scopeKey: "home", capabilityPrefix: capability.operateSurface })).items
        .filter(row => row.subjectKey.startsWith("desktop_app:") && row.capability === capability.operateSurface);
      const recent = rows.length ? await uses().catch(() => new Map<string, string>()) : undefined;
      return rows.map(row => desktopAppAuthorization(row, recent));
    },
    "browser": async () => {
      if (!service) return [];
      const rows = (await service.listGrants(caller, { scopeKey: "home", capabilityPrefix: capability.operateSurface })).items
        .filter(row => row.subjectKey.startsWith("browser:") && row.capability === capability.operateSurface);
      const recent = rows.length ? await uses().catch(() => new Map<string, string>()) : undefined;
      return rows.map(row => browserSiteAuthorization(row, recent));
    },
    "command": async () => {
      if (!service) return [];
      const rows = (await service.listGrants(caller, { capabilityPrefix: "exec:cmd:", effect: "allow" })).items;
      const recent = rows.length ? await uses().catch(() => new Map<string, string>()) : undefined;
      return rows.map(row => commandAuthorization(row, recent));
    },
    "mcp-client": async () => {
      const grants = await saved, clientMap = await labels;
      return grants.filter(row => (filter.project_id === undefined || grantProjectId(row) === filter.project_id) && (!filter.client_id || grantClientId(row) === filter.client_id)
        && (grantProjectId(row) === null || ports.projects.has(grantProjectId(row)!)))
        .map(row => mcpAuthorization(row, grantTitle(ports, row), clientMap.get(grantClientId(row))));
    },
    "assistant-policy": async () => {
      const policies = ports.assistant().policies.read(LOCAL_PERSON_ACTOR_ID), known = (await names()).actions;
      return [...new Set([...policies.disabled, ...policies.confirmation])].map(key => assistantPolicyEntry(key, policies.forAction(key), undefined, known.get(key)));
    },
    "uninstalled-plugin": () => uninstalledPluginAuthorizations(ports.home, caller),
    "unsandboxed-commands": async () => service
      ? (await service.listGrants(caller, unsandboxedQuery)).items.filter(row => row.capability === capability.commandsWithoutSandbox).map(unsandboxedCommandsAuthorization)
      : [],
    "voice-transcription": async () => service
      ? (await service.listGrants(caller, voiceQuery)).items.filter(row => row.capability === capability.voiceTranscription).map(voiceTranscriptionAuthorization)
      : [],
    "unattended-work": async () => service ? (await service.listGrants(caller, unattendedQuery)).items.map(row => unattendedAuthorization(ports, row)) : [],
    "plugin-handover": async () => service ? (await service.listGrants(caller, handoverQuery)).items.map(handoverAuthorization) : [],
    "trial-renewal": async () => service ? (await service.listGrants(caller, trialRenewalQuery)).items.map(trialRenewalAuthorization) : [],
  };
  const owners = AUTHORIZATION_OWNERS.filter(owner => !filter.owners?.length || filter.owners.includes(owner));
  const results = await Promise.allSettled(owners.map(owner => reads[owner]()));
  const raw = results.flatMap(item => item.status === "fulfilled" ? [...item.value] : [])
    .filter(row => (row.owner === "mcp-client" || canManage(ports, row.project_id))
      && (filter.project_id === undefined || row.project_id === filter.project_id || row.owner === "assistant-policy"));
  const named = raw.filter(row => !SELF_NAMED.has(row.owner));
  const { ref, owners: baseOwners } = named.length ? await names() : { ref: undefined, owners: new Map<string, string>() };
  const extra = new Set(named.flatMap(row => !baseOwners.has(row.actor) && row.project_id && row.project_id !== ref?.project_id ? [row.project_id] : []));
  const fullOwners = extra.size ? await authorizationOwnerTitles(ports.host, ref, { home: ports.home, projects: extra }).catch(() => baseOwners) : baseOwners;
  const entries = raw.map(row => SELF_NAMED.has(row.owner) ? row : { ...row, actor: fullOwners.get(row.actor) ?? row.actor });
  const clients = await labels.catch(() => new Map(ports.clientNames.map(row => [row.id, row.title])));
  requireSynchronous(caller.assert_authority_current?.());
  return { entries, owners: results.map((row, index) => ({ owner: owners[index]!, state: row.status === "fulfilled" ? "complete" : "failed" })),
    clients: [...clients].map(([id, title]) => ({ id, title })) };
}

async function authorizationDetail(ports: AuthorizationManagementPorts, key: AuthorizationKey, caller: ActionExecutionContext,
  change?: AuthorizationChange): Promise<AuthorizationDetail> {
  switch (key.owner) {
    case "work-delegation": {
      const host = await ports.agents(), store = host.workDelegations("prologue");
      if (!store) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "workbench.authorization.failed" });
      return readWorkAuthorization(store, ports.host, ports.assistant(), key.id, caller, id => canManage(ports, id),
        async id => {
          if (id) await host.reviews.refresh(id).catch(() => undefined);
          return host.reviews.recentAuthorizationUses();
        }, change?.owner === key.owner ? change : undefined, id => resolveAuthorizationNames(ports, id));
    }
    case "mcp-client": {
      const service = ports.host.permissions?.service;
      if (!service) throw missing();
      const grants = await listClientGrants(service, caller);
      return readMcpAuthorization(service, key.id, clientNames(ports, grants), grant => grantTitle(ports, grant), caller, change?.owner === key.owner ? change : undefined);
    }
    case "assistant-policy": {
      const reference = ports.projects.get(ports.contextProject ?? PERSONAL_SPACE_PROJECT_ID);
      if (!reference) throw missing();
      return readAssistantPolicy(ports.host, ports.assistant(), reference, key.id, caller, change?.owner === key.owner ? change : undefined);
    }
    case "uninstalled-plugin":
      return uninstalledPluginAuthorization(ports.home, key.id, caller, change?.owner === "uninstalled-plugin" ? change : undefined);
    case "desktop-app":
    case "browser":
    case "command":
    case "unsandboxed-commands":
    case "voice-transcription":
    case "unattended-work":
    case "plugin-handover":
    case "trial-renewal": {
      const service = ports.host.permissions?.service;
      if (!service) throw missing();
      const query = key.owner === "command" ? { capabilityPrefix: "exec:cmd:", effect: "allow" as const }
        : key.owner === "unsandboxed-commands" ? unsandboxedQuery : key.owner === "voice-transcription" ? voiceQuery
          : key.owner === "unattended-work" ? unattendedQuery : key.owner === "plugin-handover" ? handoverQuery : key.owner === "trial-renewal" ? trialRenewalQuery : { scopeKey: "home" as const, capabilityPrefix: capability.operateSurface };
      const grant = (await service.listGrants(caller, query)).items.find(row =>
        row.grantId === key.id
        && (key.owner === "command" || key.owner === "unsandboxed-commands" && row.capability === capability.commandsWithoutSandbox
          || key.owner === "voice-transcription" && row.capability === capability.voiceTranscription || key.owner === "unattended-work" || key.owner === "plugin-handover" || key.owner === "trial-renewal"
          || row.capability === capability.operateSurface && row.subjectKey.startsWith(key.owner === "desktop-app" ? "desktop_app:" : "browser:")));
      if (!grant) throw missing();
      const recent = key.owner !== "command" && key.owner !== "desktop-app" ? undefined
        : await ports.agents().then(host => host.reviews.recentAuthorizationUses()).catch(() => undefined);
      const current = key.owner === "desktop-app" ? desktopAppAuthorization(grant, recent)
        : key.owner === "browser" ? browserSiteAuthorization(grant)
          : key.owner === "unsandboxed-commands" ? unsandboxedCommandsAuthorization(grant) : key.owner === "voice-transcription" ? voiceTranscriptionAuthorization(grant)
            : key.owner === "unattended-work" ? unattendedAuthorization(ports, grant) : key.owner === "plugin-handover" ? handoverAuthorization(grant) : key.owner === "trial-renewal" ? trialRenewalAuthorization(grant)
            : commandAuthorization(grant, recent);
      if (!canManage(ports, current.project_id)) throw missing();
      const actorTitle = SELF_NAMED.has(key.owner) ? current.actor
        : (await resolveAuthorizationNames(ports, current.project_id)).owners.get(current.actor) ?? current.actor;
      if (!change) return { ...current, actor: actorTitle };
      if (change.expected !== grant.grantId) throw stale(current);
      await caller.beforeEffect();
      requireSynchronous(caller.assert_authority_current?.());
      await service.revoke(caller, grant.grantId);
      return { ...current, actor: actorTitle, status: "revoked", changes: [], availability: "unavailable" };
    }
  }
}

const handlers = [
  door.bind(action.list, listAuthorizations),
  door.bind(action.read, (ports, key, caller) => authorizationDetail(ports, key, caller)),
  door.bind(action.change, (ports, change, caller) => authorizationDetail(ports, change, caller, change)),
];
export const authorizationManagementProvider = () => webEntryProvider(AGENT_AUTHORIZATIONS_PROVIDER_ID, "授权管理", handlers, { owner: "workbench", key: "workbench.provider.authorizations" });
export const invokeAuthorizationManagement = door.invoke;
