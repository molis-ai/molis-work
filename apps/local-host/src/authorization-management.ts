import { createHash } from "node:crypto";
import {
  ActionError,
  LOCAL_PERSON_ACTOR_ID,
  actionReachesAudience,
  assertCallerCurrent,
  type ActionExecutionContext,
  type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import {
  ALL_AGENTS_SUBJECT_KEY,
  actionReferenceOfGrant,
  capability,
  type PermissionAnswer,
  type PermissionGrantRecord,
  type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import type { UnattendedCoverage } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentRecord } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import {
  AGENT_AUTHORIZATIONS_PROVIDER_ID,
  AUTHORIZATION_DEFAULTS,
  agentAuthorizationActions,
  type AuthorizationChange,
  type AuthorizationDefaultKind,
  type AuthorizationEntry,
  type AuthorizationFilter,
  type AuthorizationList,
  type AuthorizationOwner,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { PLUGIN_CONSENT_CAPABILITY_PREFIX, pluginConsentsFromGrant } from "@molis-ai/molis-work-plugin-runtime";
import { isExactAction } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner, resolveManifestText, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { repositoryOfAnswer, type AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { resolveActionLibraryWords } from "./action-words.js";
import { installedProjectPlugins } from "./effective-plugin-manifests.js";
import { consentsChanged } from "./entry-user-action.js";
import { homeConsentLedger } from "./home-plugin-store.js";
import { installedPluginEntries } from "./installed-stage-identity.js";
import { grantClientId, grantProjectId } from "./mcp-action-client.js";
import { HOST_SURFACE_REGISTRATIONS } from "./platform-sync-catalog.js";
import { heldInstalls, type HeldInstall } from "./plugin-callers.js";
import type { HostActionDirectory, HostHomeParts, HostPluginReach, HostProjects } from "./project-host-ports.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { runningPluginTextIn } from "./running-plugin-text.js";
import { isVettedFolderPushAction } from "./sends-ahead.js";
import { declarationText, directoryWordResolver, installationText, manifestWordResolver, platformSurfaceText } from "./ui-text-provider.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";

/**
 * The one list of what the person let others do, or not (decision 143): every answer they gave is a row of the permission service, read here by
 * what it is about. A kind of row is named once, in `KINDS`; what has a switch of its own elsewhere (a folder's access, the command tier, the
 * network, who reads a memory, which space sees which) is not listed twice.
 */

const actor = LOCAL_PERSON_ACTOR_ID;

export interface AuthorizationManagementPorts {
  readonly host: MolisWorkLocalHost;
  readonly home: string;
  readonly agents: () => Promise<AgentHost>;
  readonly projects: ReadonlyMap<string, LocalHostProjectReference>;
  readonly clientNames: readonly { id: string; title: string }[];
  readonly contextProject: string | null;
}

const missing = () => new ActionError("actions.missing", "Grant not found", { text_key: "workbench.authorization.error.missing" });
const stale = (current: AuthorizationEntry) => new ActionError("actions.conflict", "Grant changed", { text_key: "workbench.authorization.error.changed", details: { current } });
const unavailable = () => new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "workbench.authorization.failed" });

// ── Names ────────────────────────────────────────────────────────────────────────────────────────────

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
  names.set(ALL_AGENTS_SUBJECT_KEY, t.text("workbench.authorization.every-ai"));
  return names;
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

/** Whether an action grant may be titled "Push" (S-push-standing): known actions must satisfy the vetted folder-push contract so non-push plugins cannot spoof it. */
function isPushGrantAction(ports: AuthorizationManagementPorts, target: ExactActionReference, projectId: string | null): boolean {
  const installed = installedProjectPlugins(ports.home).find(entry => entry.plugin_id === target.provider_id);
  const manifest = installed?.manifest;
  const declared = manifest?.actions?.find(row => row.capability_id === target.capability_id);
  if (declared) return isVettedFolderPushAction(declared, manifest);
  const ref = projectId ? ports.projects.get(projectId) : undefined;
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "agent" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] };
  const live = ports.host.inspectActionMetadata(caller, ref).find(view => isExactAction(view, target));
  if (live) return isVettedFolderPushAction(live, manifest);
  return !manifest;
}

// ── Kinds of rows ────────────────────────────────────────────────────────────────────────────────────

const PLUGIN_PREFIX = "plugin:";
const ANSWERS: readonly PermissionAnswer[] = ["allow", "ask", "deny"];

type Told = Pick<AuthorizationEntry, "title" | "scope"> & Partial<Pick<AuthorizationEntry, "actor" | "reason">>;
interface Kind {
  readonly owner: AuthorizationOwner;
  readonly holds: (grant: PermissionGrantRecord) => boolean;
  /** The answers it can be given in the list; without them it stands or is taken back. */
  readonly answers?: (grant: PermissionGrantRecord) => readonly PermissionAnswer[];
  readonly tell: (grant: PermissionGrantRecord, ports: AuthorizationManagementPorts) => Told;
}

const said = (value: unknown) => typeof value === "string" ? value : undefined;
const labelOf = ({ subjectLabel }: PermissionGrantRecord) => subjectLabel && "literal" in subjectLabel ? said(subjectLabel.literal) || undefined : undefined;
const isClient = (grant: PermissionGrantRecord) => grant.subjectKey.startsWith("mcp_client:");
const surfaceOf = (grant: PermissionGrantRecord, prefix: string) => grant.capability === capability.operateSurface && grant.subjectKey.startsWith(prefix);

const COMMAND_PREFIX = "exec:cmd:";

const KINDS: readonly Kind[] = [
  // An outside client's switch for a space; its single actions are the next row's.
  { owner: "mcp-client", holds: grant => isClient(grant) && grant.capability === capability.clientUse,
    tell: grant => ({ title: "", scope: [], reason: grant.lifespan === "conversation" ? t.text("workbench.authorization.client-conversation", { conversation: grant.conversationId })
      : t.text("workbench.authorization.ongoing") }) },
  { owner: "action", holds: grant => actionReferenceOfGrant(grant.capability) !== undefined,
    // For every space it can only be refused or asked: an allow is given where the work is.
    answers: grant => grant.scope.kind === "home" && !isClient(grant) && grant.effect !== "allow" ? ["ask", "deny"] : ANSWERS,
    tell: (grant, ports) => {
      const target = actionReferenceOfGrant(grant.capability)!, sends = target.object === undefined ? undefined : repositoryOfAnswer(target.object);
      const projectId = grantProjectId(grant);
      return { title: sends?.pushes && isPushGrantAction(ports, target, projectId) ? t.text("workbench.agent-review.send-push") : actionTitle(ports, target, projectId), scope: [target.provider_id],
        ...(sends ? { reason: t.text("workbench.authorization.one-place", { place: sends.repository }) } : target.object === undefined ? {} : { reason: t.text("workbench.authorization.one-account") }) };
    } },
  { owner: "mcp-tool", holds: grant => grant.capability.startsWith("mcp-tool:") && said(grant.coverage?.tool) !== undefined, answers: () => ANSWERS,
    tell: ({ coverage }) => ({ title: String(coverage!.tool), scope: [String(coverage!.server)] }) },
  { owner: "command", holds: grant => grant.capability.startsWith(COMMAND_PREFIX), answers: () => ANSWERS,
    tell: grant => {
      // A check belongs to a folder and to nobody who works there (115-3): it goes by the platform's word for them, and by its own name.
      const { coverage } = grant, check = grant.subjectKey.startsWith("folder_checks:") ? said(coverage?.check) : undefined;
      const command = said(coverage?.command), args = Array.isArray(coverage?.args) ? coverage.args.map(String) : [];
      // A rule that lets its file change is named by what it covers (`node --test tests/*.test.js`), not by the file it was made from.
      const title = check ?? (command && !coverage?.file ? [command, ...args].join(" ") : labelOf(grant) ?? grant.capability);
      return { title, scope: [command ?? title, said(coverage?.cwd) ?? "."], ...(check === undefined ? {} : { actor: t.text("workbench.checks.title") }) };
    } },
  // Work a plugin may do with nobody there (S-unattended-work): what it may do by itself, each action by its title.
  { owner: "unattended-work", holds: grant => grant.capability === capability.runsByItself,
    tell: (grant, ports) => {
      const coverage = grant.coverage as unknown as UnattendedCoverage;
      return { title: labelOf(grant) ?? grant.subjectKey, actor: coverage.plugin_uuid,
        scope: [...(coverage.reads ? [t.text("workbench.grant-card.project")] : []), ...new Set(coverage.uses.map(({ action }) => actionTitle(ports, action, grantProjectId(grant), "workflow"))),
          ...(coverage.hands ?? []).map(({ title }) => t.text("workbench.authorization.plugin-handover-to", { plugin: title }))] };
    } },
  // Better versions of a plugin the person is trying take its place by themselves (S-plugin-trial).
  { owner: "trial-renewal", holds: grant => grant.capability === capability.renewTrial && grant.effect === "allow",
    tell: grant => ({ title: labelOf(grant) ?? grant.subjectKey, scope: [t.text("workbench.authorization.trial-renewal-scope")] }) },
  // The AI of one plugin hands work to another without being asked (S-agent-handover): shown with the one that hands it out.
  { owner: "plugin-handover", holds: grant => grant.capability.startsWith(capability.handWork("")),
    tell: grant => {
      const plugin = labelOf(grant) ?? String(grant.coverage?.to ?? grant.capability);
      return { title: t.text("workbench.authorization.plugin-handover-to", { plugin }), scope: [plugin] };
    } },
  { owner: "desktop-app", holds: grant => surfaceOf(grant, "desktop_app:"), answers: () => ANSWERS,
    tell: grant => {
      const bundle = grant.subjectKey.slice("desktop_app:".length);
      return { title: said(grant.coverage?.label) ?? said(grant.coverage?.name) ?? labelOf(grant) ?? bundle, actor: bundle, scope: [bundle] };
    } },
  { owner: "browser", holds: grant => surfaceOf(grant, "browser:"), answers: () => ANSWERS,
    tell: grant => { const origin = grant.subjectKey.slice("browser:".length); return { title: origin, actor: origin, scope: [origin] }; } },
  // Commands without a sandbox (D-28): each one is still asked. The page names it in its own words.
  { owner: "unsandboxed-commands", holds: grant => grant.capability === capability.commandsWithoutSandbox && grant.effect === "allow",
    tell: () => ({ title: t.text("workbench.authorization.unsandboxed-commands-title"), scope: [], reason: t.text("workbench.authorization.unsandboxed-commands-hint") }) },
  // The service the person's dictation goes to (S-voice-input), by its name, and the address as its scope.
  { owner: "voice-transcription", holds: grant => grant.capability === capability.voiceTranscription && grant.effect === "allow",
    tell: ({ coverage, capability: name }) => ({ title: said(coverage?.name) ?? name, scope: said(coverage?.origin) ? [String(coverage!.origin)] : [] }) },
];

/** Who a row is about: the plugin, the client or the AI, by the id the page's names are looked up with. */
const actorOf = ({ subjectKey }: PermissionGrantRecord) => subjectKey === "assistant" ? ASSISTANT_PLUGIN_ID
  : subjectKey.startsWith(PLUGIN_PREFIX) ? subjectKey.slice(PLUGIN_PREFIX.length) : subjectKey;

const versionOf = (grant: PermissionGrantRecord) => `${grant.grantId}:${grant.effect}`;

function entryOf(grant: PermissionGrantRecord, ports: AuthorizationManagementPorts, uses?: ReadonlyMap<string, string>): AuthorizationEntry | undefined {
  const kind = KINDS.find(row => row.holds(grant));
  if (!kind) return undefined;
  const conversation = grant.lifespan === "conversation";
  return { owner: isClient(grant) ? "mcp-client" : kind.owner, id: grant.grantId, expected: versionOf(grant), project_id: grantProjectId(grant), actor: isClient(grant) ? grantClientId(grant) : actorOf(grant),
    answer: grant.effect, answers: conversation ? [] : kind.answers?.(grant) ?? [], removable: true, lifetime: conversation ? "conversation" : "ongoing",
    source: { kind: "person", actor_id: said(grant.coverage?.set_by) ?? actor }, recent_use_at: uses?.get(grant.grantId) ?? null, ...kind.tell(grant, ports) };
}

// ── What plugins agreed to with their install ─────────────────────────────────────────────────────────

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

function pluginTitle(home: string, uuid: string, held: readonly HeldInstall[]): string {
  const last = held.filter(entry => entry.record.plugin_id === uuid && entry.manifest).at(-1);
  return last?.manifest ? pluginNameWords(last.manifest, directoryWordResolver(installationText(last.record, home))).name : uuid;
}

/** What plugins that are gone still hold (S-authorization-settings): installed again, they would have it again. */
function leftAgreements(home: string, stored: readonly PermissionGrantRecord[], held: readonly HeldInstall[]): LeftAgreements[] {
  const installed = new Set(held.filter(entry => entry.record.state !== "uninstalled").map(entry => entry.record.plugin_id));
  const gone = (uuid: string) => !uuid.startsWith("system.") && !installed.has(uuid);
  const byPlugin = new Map<string, { consents: PluginConsentRecord[]; grants: PermissionGrantRecord[] }>();
  const of = (uuid: string) => byPlugin.get(uuid) ?? byPlugin.set(uuid, { consents: [], grants: [] }).get(uuid)!;
  for (const grant of stored) {
    if (grant.effect !== "allow" || !grant.subjectKey.startsWith(PLUGIN_PREFIX)) continue;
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

function leftEntry(left: LeftAgreements): AuthorizationEntry {
  const ids = [...left.consents.map(row => "c:" + row.consent_id), ...left.grants.map(row => "g:" + row.grantId)].sort();
  const scope = [
    ...left.consents.map(row => `${t.text(CONSENT_KIND_TEXT[row.kind])} · ${row.subject}`),
    ...left.grants.map(row => `${t.text("workbench.authorization.plugin-permission")} · ${row.capability}`),
  ];
  return { owner: "uninstalled-plugin", id: left.uuid, expected: createHash("sha256").update(ids.join("\n")).digest("hex").slice(0, 32), project_id: null,
    title: left.title, actor: left.uuid, scope, answer: "allow", answers: [], removable: true, lifetime: "ongoing",
    source: { kind: "person", actor_id: actor }, recent_use_at: null, reason: t.text("workbench.authorization.uninstalled-plugin-note") };
}

const isInstalledComputerGrant = (name: string): boolean =>
  name !== capability.pluginContext && !name.startsWith(`${capability.pluginContext}:`)
  && (name.startsWith("local:") || name.startsWith(capability.service("")) || name.startsWith(capability.pluginDir(""))
    || name.startsWith(capability.readPredecessor("" as never)) || name.startsWith(PLUGIN_CONSENT_CAPABILITY_PREFIX));

/** One row for each installed plugin that holds something of this computer: it is agreed to with the install, and goes by turning the plugin off. */
function installedEntries(home: string, stored: readonly PermissionGrantRecord[], held: readonly HeldInstall[]): AuthorizationEntry[] {
  const installed = new Set(held.filter(entry => entry.record.state !== "uninstalled").map(entry => entry.record.plugin_id));
  const holding = new Map<string, string[]>();
  for (const { subjectKey, capability: name, effect } of stored) {
    const uuid = subjectKey.startsWith(PLUGIN_PREFIX) ? subjectKey.slice(PLUGIN_PREFIX.length) : undefined;
    if (effect !== "allow" || !uuid || !installed.has(uuid) || !isInstalledComputerGrant(name)) continue;
    holding.set(uuid, [...holding.get(uuid) ?? [], name]);
  }
  return [...holding].map(([uuid, names]) => ({ owner: "plugin", id: uuid, expected: uuid, project_id: null, title: pluginTitle(home, uuid, held), actor: uuid, scope: [],
    answer: "allow", answers: [], removable: false, lifetime: "ongoing", source: { kind: "person", actor_id: actor }, recent_use_at: null,
    reason: t.text("workbench.authorization.plugin-installed-note", { count: new Set(names).size }) }));
}

async function forgetLeft(ports: AuthorizationManagementPorts, service: UnifiedPermissionService, caller: ActionExecutionContext, id: string, expected: string): Promise<void> {
  const left = leftAgreements(ports.home, (await service.listGrants(caller, { subjectKey: PLUGIN_PREFIX + id })).items, heldInstalls(ports.home)).find(row => row.uuid === id);
  if (!left) throw missing();
  const current = leftEntry(left);
  if (current.expected !== expected) throw stale(current);
  await caller.beforeEffect();
  assertCallerCurrent(caller);
  for (const grant of left.grants) await service.revoke(caller, grant.grantId);
  if (!left.consents.length) return;
  const ledger = homeConsentLedger(ports.home), at = new Date().toISOString();
  for (const consent of left.consents) ledger.revoke(consent.consent_id, at);
  consentsChanged();
}

// ── Reading and changing ─────────────────────────────────────────────────────────────────────────────

const serviceOf = (ports: AuthorizationManagementPorts): UnifiedPermissionService => {
  const service = ports.host.permissions?.service;
  if (!service) throw unavailable();
  return service;
};
const canManage = (ports: AuthorizationManagementPorts, id: string | null) => id === null || ports.projects.has(id);

const homeScope = { kind: "home" } as const;
/** Sending out or deleting is never let through as a whole: "always allow" is given to the one action it is about. */
const DEFAULT_ANSWERS: Readonly<Record<AuthorizationDefaultKind, readonly PermissionAnswer[]>> = { local_write: ANSWERS, external_send: ["ask", "deny"], destructive: ["ask", "deny"] };

function clientNames(ports: AuthorizationManagementPorts, grants: readonly PermissionGrantRecord[]): Map<string, string> {
  const clients = new Map(ports.clientNames.map(row => [row.id, row.title]));
  clients.set("agent:prologue", "Prologue");
  for (const id of grants.filter(isClient).map(grantClientId)) if (!clients.has(id)) clients.set(id, id);
  return clients;
}

/** Whoever a row names by an id is told by name; an action's provider and an outside client's switch as well. */
async function named(ports: AuthorizationManagementPorts, rows: readonly AuthorizationEntry[], clients: ReadonlyMap<string, string>): Promise<AuthorizationEntry[]> {
  const ref = ports.contextProject ? ports.projects.get(ports.contextProject) : undefined;
  const others = new Set(rows.flatMap(row => row.project_id && row.project_id !== ref?.project_id ? [row.project_id] : []));
  const names = rows.length ? await authorizationOwnerTitles(ports.host, ref, { home: ports.home, projects: others }).catch(() => new Map<string, string>()) : new Map<string, string>();
  return rows.map(row => {
    const who = clients.get(row.actor) ?? names.get(row.actor) ?? row.actor;
    return { ...row, actor: who, title: row.title || t.text("workbench.authorization.client-space-access", { client: who }), scope: row.scope.map(item => names.get(item) ?? item) };
  });
}

async function listAuthorizations(ports: AuthorizationManagementPorts, filter: AuthorizationFilter, caller: ActionExecutionContext): Promise<AuthorizationList> {
  if (filter.project_id !== undefined && !canManage(ports, filter.project_id)) throw missing();
  const service = serviceOf(ports), stored = (await service.listGrants(caller, {})).items, held = heldInstalls(ports.home), clients = clientNames(ports, stored);
  const uses = stored.some(grant => KINDS.some(kind => kind.holds(grant))) ? await ports.agents().then(async host => {
    if (filter.project_id) await host.reviews.refresh(filter.project_id).catch(() => undefined);
    return host.reviews.recentAuthorizationUses();
  }).catch(() => undefined) : undefined;
  const rows = [...stored.flatMap(grant => entryOf(grant, ports, uses) ?? []), ...installedEntries(ports.home, stored, held), ...leftAgreements(ports.home, stored, held).map(leftEntry)]
    .filter(row => canManage(ports, row.project_id) && (!filter.owners?.length || filter.owners.includes(row.owner))
      // What is said for every space goes for this one as well.
      && (filter.project_id === undefined || row.project_id === filter.project_id || row.owner === "action" && row.project_id === null)
      && (!filter.client_id || row.owner === "mcp-client" && row.actor === filter.client_id));
  const entries = await named(ports, rows, clients);
  const chosen = new Map(stored.filter(grant => grant.scope.kind === "home" && grant.subjectKey === ALL_AGENTS_SUBJECT_KEY).map(grant => [grant.capability, grant.effect]));
  assertCallerCurrent(caller);
  return { entries, defaults: AUTHORIZATION_DEFAULTS.map(kind => ({ kind, answer: chosen.get(capability.byDefault(kind)) ?? null, answers: DEFAULT_ANSWERS[kind] })),
    clients: [...clients].map(([id, title]) => ({ id, title })) };
}

const refusedAnswer = () => new ActionError("actions.input_invalid", "This answer cannot be given here", { text_key: "common.error.invalid" });

async function changeAuthorization(ports: AuthorizationManagementPorts, change: AuthorizationChange, caller: ActionExecutionContext): Promise<{ entry: AuthorizationEntry | null }> {
  const service = serviceOf(ports), { answer } = change;
  if ("default" in change) {
    if (answer !== null && !DEFAULT_ANSWERS[change.default].includes(answer)) throw refusedAnswer();
    await caller.beforeEffect();
    assertCallerCurrent(caller);
    await service.setAnswer(caller, { scope: homeScope, subjectKey: ALL_AGENTS_SUBJECT_KEY, capability: capability.byDefault(change.default), answer });
    return { entry: null };
  }
  if (change.owner === "uninstalled-plugin") {
    if (answer !== null) throw refusedAnswer();
    await forgetLeft(ports, service, caller, change.id, change.expected);
    return { entry: null };
  }
  const grant = (await service.listGrants(caller, {})).items.find(row => row.grantId === change.id), current = grant && entryOf(grant, ports);
  if (!grant || !current || current.owner !== change.owner || !canManage(ports, current.project_id)) throw missing();
  if (change.expected !== current.expected) throw stale(current);
  if (answer !== null && !current.answers.includes(answer)) throw refusedAnswer();
  await caller.beforeEffect();
  assertCallerCurrent(caller);
  const key = { scope: grant.scope, subjectKey: grant.subjectKey, capability: grant.capability };
  // One that is only taken back goes by the permission's own rule: what is off stays off. One with a choice of answers goes back to its default.
  if (answer === null && !current.answers.length) await service.revoke(caller, grant.grantId);
  else await service.setAnswer(caller, { ...key, answer });
  if (answer === null) return { entry: null };
  const { capability: capabilityPrefix, scope: _scope, ...of } = key;
  const now = (await service.listGrants(caller, { ...of, capabilityPrefix, effect: answer })).items.find(row => row.capability === grant.capability && grantProjectId(row) === grantProjectId(grant));
  const entry = now && entryOf(now, ports);
  return { entry: entry ? (await named(ports, [entry], clientNames(ports, [now])))[0]! : null };
}

const door = webEntryDoor<AuthorizationManagementPorts>("agent:authorizations");
const handlers = [door.bind(agentAuthorizationActions.list, listAuthorizations), door.bind(agentAuthorizationActions.change, changeAuthorization)];
export const authorizationManagementProvider = () => webEntryProvider(AGENT_AUTHORIZATIONS_PROVIDER_ID, "授权管理", handlers, { owner: "workbench", key: "workbench.provider.authorizations" });
export const invokeAuthorizationManagement = door.invoke;
