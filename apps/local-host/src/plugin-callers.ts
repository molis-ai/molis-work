import { type ActionCallContext, type ActionMetadata, actionReachesAudience, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { capability, type EffectClass, type PermissionRevokedEvent, type PermissionScope, permissionScopeKey, type PermissionScopeKey, type UnifiedPermissionService, WORK_RECORDS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/permissions";
import { AGENT_SIDE_PANEL_PERMISSION, pluginErrors, type PluginInstanceRecord, type PluginManifest, type PluginModelResult, type PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { PLUGIN_REVIEW_PERMISSION_PREFIX } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { PLUGIN_CONTEXT_ITEM_IDS, pluginContextPermission } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import type { AgentQuestion, AgentQuestionProblem, InteractionRequestResult } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { SESSIONS_HISTORY_PERMISSION } from "@molis-ai/molis-work-contracts/services/sessions";
import { PROMPT_COMMANDS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/prompt-commands";
import { hostErrors, hostLog, readText } from "@molis-ai/molis-work-host-base";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { readInstalledManifest, readPluginRuntimeRecords } from "@molis-ai/molis-work-plugin-runtime";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PrologueStructuredRequest } from "@molis-ai/molis-work-service-agent-host";
import { agentQuestionView, questionErrors } from "./agent-question-card.js";
import { openReadOnlyHomePluginStore } from "./home-plugin-store.js";

/**
 * The plugin callers the Host has issued and not yet withdrawn (S-15): a started session's (project or Home), the copy a Home
 * session gets for a project its call is routed into, and the sandbox broker's for one call. Membership is process-local and
 * comes only from the Host building the caller, never from a plugin id or a serialized caller, so a copied, forged or
 * withdrawn object (a stopped, disabled, uninstalled or revoked installation, a closed project, a Host restart) is not one.
 */
const issued = new WeakMap<HostPluginCaller, { readonly held: ReadonlySet<string>; readonly current?: (permission: string) => boolean; readonly routes: Map<string, HostPluginCaller> }>();
const activeIssued = new Set<WeakRef<HostPluginCaller>>();

/** Registers a caller the Host built, with the permissions it holds; the returned release withdraws it and its routed copies. */
export function issuePluginCaller(caller: HostPluginCaller, held: Iterable<string>, current?: (permission: string) => boolean): () => void {
  const entry = { held: new Set(held), current, routes: new Map<string, HostPluginCaller>() };
  issued.set(caller, entry);
  const ref = new WeakRef(caller);
  activeIssued.add(ref);
  return () => {
    activeIssued.delete(ref);
    for (const route of entry.routes.values()) issued.delete(route);
    issued.delete(caller);
  };
}

/**
 * Active callers currently issued by the Host for `projectId`, among the plugins `include` keeps: each one kept is asked whether it is still
 * active (its installation's state), so a caller asks only about the plugins it needs.
 */
export function activeIssuedPluginCallers(projectId: string | null, include: (pluginId: string) => boolean):
  readonly { readonly plugin_id: string; readonly manifest: PluginManifest; readonly grants: readonly string[] }[] {
  const live: Array<{ readonly plugin_id: string; readonly manifest: PluginManifest; readonly grants: readonly string[] }> = [];
  for (const ref of activeIssued) {
    const caller = ref.deref();
    const entry = caller ? issued.get(caller) : undefined;
    if (!caller || !entry) { activeIssued.delete(ref); continue; }
    if (caller.project_id !== projectId || !include(caller.plugin_id)) continue;
    try { caller.assertActive(); } catch { continue; }
    live.push({ plugin_id: caller.plugin_id, manifest: caller.declaration.manifest, grants: [...entry.held] });
  }
  return live;
}

/** What a started plugin holds: the permissions its Manifest declares that its installation was also granted. */
export function heldPermissions(manifest: Pick<PluginManifest, "permissions">, grants: readonly string[]): string[] {
  return manifest.permissions.map(item => item.permission).filter(permission => grants.includes(permission));
}

/**
 * A Home session's caller for the project its call was routed into: the same plugin, installation, person and permissions,
 * withdrawn together with the session. Any other caller is returned as it is, and the gateway checks it as it is.
 */
export function routedPluginCaller(caller: HostPluginCaller, projectId: string | null): HostPluginCaller {
  const entry = issued.get(caller);
  if (!entry || caller.project_id !== null || projectId === null) return caller;
  const known = entry.routes.get(projectId);
  if (known) return known;
  const route: HostPluginCaller = Object.freeze({ ...caller, project_id: projectId });
  entry.routes.set(projectId, route); issued.set(route, { held: entry.held, current: entry.current, routes: new Map() });
  return route;
}

/**
 * The installation starting a person-reviewed operation (PG-009, S-50): the plugin whose issued caller made this call. It holds the
 * operation while its caller is still issued and active, its own Manifest declares the kind (`reviews.kinds`) and it holds
 * `review:<kind>`, asked when the review is created, before it is published, when a person approves and right before the operation
 * runs. Revoking, disabling, stopping or upgrading the installation withdraws the caller, so an operation it asked for is refused
 * from then on, never run. A call no plugin made cannot start one.
 */
export function reviewAuthority(caller: HostPluginCaller | undefined, kind: string, signal?: AbortSignal) {
  if (!caller) throw hostErrors.plugin_caller_invalid("Only plugins can request host operations for human review", { key: "common.error.forbidden" });
  const permission = PLUGIN_REVIEW_PERMISSION_PREFIX + kind;
  const declared = caller.declaration.manifest.reviews?.kinds.some(entry => entry.kind === kind) === true;
  // Unknown effects may still need a later settlement notification. Keeping that origin must not retain its old caller.
  const original = new WeakRef(caller);
  return { plugin_id: caller.plugin_id, install_id: caller.install_id, kind, signal, holds(): boolean {
    const active = original.deref();
    const entry = active && issued.get(active);
    if (!declared || signal?.aborted || !active || !entry?.held.has(permission)) return false;
    try { active.assertActive(); return entry.current?.(permission) ?? true; } catch { return false; }
  } };
}

/**
 * Who a dependency check asks as (PG-035). A plugin asks whether a Host action it calls is registered and ready, not whether it
 * may call it: who calls and what it holds are checked on the call (S-15). So an action offered to plugins is asked as the plugin
 * audience holding what the action needs; an action not offered to plugins is asked as the person.
 */
export function dependencyCaller(projectId: string, definition: { readonly capability_id: string; readonly action?: ActionMetadata }, consumer: "plugin" | undefined): ActionCallContext {
  const action = consumer === "plugin" && definition.action && actionReachesAudience(definition.action, "plugin") ? definition.action : undefined;
  // A project's plugins act for its person (batch 109: every plugin runs in a partition, as `LOCAL_PERSON_ACTOR_ID`), so a plugin's action
  // that serves only its own person (`bindOwnerPluginAction`, the writer actions among them) is asked as that person, not as the Host.
  // Asking whether an action is ready is the Host's own question, whoever it is asked for (113 W1-e): no call runs on it.
  return { actor_id: action ? LOCAL_PERSON_ACTOR_ID : "local-host", project_id: projectId, audience: action ? "plugin" : "user", principal: { kind: "system" }, permissions: action ? [...action.permissions] : [] };
}

/**
 * The action gateway's check of who is calling (S-15). A plugin-audience call, or any call that names a plugin, must carry a
 * caller the Host issued and has not withdrawn, still active, issued to this call's person, project and installation, and only
 * a plugin-audience call carries one. A plugin's permissions are narrowed to what it holds, whatever the call claims.
 */
export function verifiedCaller(caller: ActionCallContext): ActionCallContext {
  if (caller.audience !== "plugin" && !caller.host_plugin) return caller;
  const held = issuedTo(caller);
  return { ...caller, permissions: caller.permissions.filter(permission => held.has(permission)) };
}

/**
 * Before admission and again before each effect: the caller is still issued and active (S-15). Whether a plugin calling as itself may use
 * the action is the Host's permission service, asked by the ActionService (`pluginPermits`, batch 113 P 0a), never the permission strings it
 * holds.
 */
export function admitPluginCall(caller: ActionCallContext): void {
  if (caller.audience !== "plugin" && !caller.host_plugin) return;
  issuedTo(caller);
}

function issuedTo(caller: ActionCallContext): ReadonlySet<string> {
  const plugin = caller.host_plugin, entry = plugin ? issued.get(plugin) : undefined;
  if (!plugin || !entry) throw hostErrors.plugin_caller_invalid("Plugin caller lacks a valid host identity", { key: "common.error.forbidden" });
  plugin.assertActive();
  if (plugin.actor_id !== caller.actor_id || plugin.project_id !== caller.project_id || plugin.install_id !== caller.plugin_install_id) {
    throw hostErrors.plugin_caller_mismatch("Plugin caller does not match the issued user, project or installation", { key: "common.error.forbidden" });
  }
  // The principal of a call that carries a plugin's issued caller is that plugin (113 W1-e, C-05): an issued caller riding on a call that
  // names another principal (the person, the assistant, another plugin) would let that call speak as the plugin, or the plugin as it.
  if (caller.principal?.kind !== "plugin" || caller.principal.plugin_uuid !== plugin.plugin_id) {
    throw hostErrors.plugin_caller_mismatch("Caller principal does not match the issued plugin identity", { key: "common.error.forbidden" });
  }
  // A plugin's issued caller speaks only for a plugin-audience call: carried by a person's, an Agent's or a workflow's call,
  // it would let that call answer as the plugin, or the plugin's identity ride on an audience it was never checked for.
  if (caller.audience !== "plugin") throw hostErrors.plugin_caller_mismatch("Plugin identity used outside a plugin call", { key: "common.error.forbidden" });
  return entry.current ? new Set([...entry.held].filter(entry.current)) : entry.held;
}


/** Preserve exact installations across routing/delegation: neither a UUID nor a different Host's live instance can lend its Manifest. */
export function artifactReadCallers(caller: ActionCallContext | undefined, current: HostPluginCaller): Pick<ActionCallContext, "artifact_read_callers"> {
  return { artifact_read_callers: Object.freeze([...new Set([...(caller?.artifact_read_callers ?? []), ...(caller?.host_plugin ? [caller.host_plugin] : []), current])]) };
}

/** The original installation must still be issued, even if another activation with the same UUID is running. */
export function assertIssuedArtifactReader(caller: HostPluginCaller, projectId: string): void {
  if (!issued.has(caller) || caller.project_id !== null && caller.project_id !== projectId) throw hostErrors.plugin_caller_invalid("Artifact reader installation is no longer valid", { key: "common.error.forbidden" });
  caller.signal?.throwIfAborted();
  caller.assertActive();
}

// What the Home's shared data (a plugin's default rules) asks before it goes: does another installation of the plugin still depend on it?
// Read-only and synchronous (cleanup runs inside the install boundary), over the Home's install records as they are on disk.

/** An installation still has a claim on what its plugin declared while it is installed, or uninstalled with its data kept for a reinstall. */
const holdsInstall = (record: PluginInstanceRecord): boolean => record.state !== "uninstalled" || record.retain_private_data;

/** Where an installation lives: the Home's own plugin store, or one project's library. */
export type InstallScope = { readonly kind: "home" } | { readonly kind: "project"; readonly project_id: string };

/** The installation that is asking: its scope and its `install_id`, so it alone is left out of what others hold. */
export interface InstallRef { readonly scope: InstallScope; readonly install_id: string }

/** An installation that still holds its plugin's names, with the Manifest it was started with (null: no release row kept it) and where it lives. */
export interface HeldInstall { readonly record: PluginInstanceRecord; readonly manifest: PluginManifest | null; readonly scope: InstallScope }

type RuntimeDatabase = Parameters<typeof readPluginRuntimeRecords>[0];
type IncludeInstall = (record: PluginInstanceRecord, scope: InstallScope) => boolean;
interface InstallScopeSelection {
  readonly home: boolean;
  readonly projects: "all" | ReadonlySet<string>;
}

const heldIn = (db: RuntimeDatabase, scope: InstallScope, include: IncludeInstall): HeldInstall[] =>
  readPluginRuntimeRecords(db).filter(record => holdsInstall(record) && include(record, scope))
    .map(record => ({ record, manifest: readInstalledManifest(db, record), scope }));

/**
 * Whether the plugin is held anywhere in `holders` other than the installation being cleaned (`installId` in `excludeScopes` or the
 * Home's single install table). A Home that could not be read (`holders === null`) counts as holding: a rule kept is harmless, and
 * one deleted under another installation is not.
 */
export function pluginHeldElsewhereExcluding(holders: InstallHolders, pluginId: string, installId: string | null, excludeScopes: readonly InstallScope[]): boolean {
  // Every row is the Home's one install table's since batch 109 (scope `home`), so the installation being cleaned is its own row whichever
  // partition cleans it: it never holds the rules against itself. Another installation of the plugin still holds.
  return holders === null || holders.some(held => held.record.plugin_id === pluginId
    && !(installId !== null && held.record.install_id === installId && (held.scope.kind === "home" || excludeScopes.some(scope => sameInstallScope(held.scope, scope)))));
}

/**
 * One read of what every installation in the Home holds, for a step that decides several things on it (an uninstall, a reinstall's clean-up):
 * every decision gets the same answer, so one that kept something because the Home could not be read is not taken back by a later read in the
 * same step (B27-UN-02). null: the Home could not be read all the way through, logged once (`installation_holders_unreadable`); every
 * decision on it keeps.
 */
export type InstallHolders = readonly HeldInstall[] | null;

export function readHolders(home: string, installId: string | null): InstallHolders {
  try {
    return heldInstalls(home);
  } catch (error) {
    hostLog.warn("connections", "installation_holders_unreadable", error, { install_id: installId });
    return null;
  }
}

export const sameInstallScope = (a: InstallScope, b: InstallScope): boolean => a.kind === b.kind && (a.kind === "home" || (b.kind === "project" && a.project_id === b.project_id));

/**
 * Every installation that holds a claim anywhere in the Home, with the scope it lives in: the Home's one install table (every partition's
 * installations, batch 109-3), or the standalone table of a homeless library a caller passes as `current`, read as they are on disk. This is where
 * the last holder of a plugin's rules and bindings is told, so what cannot be read is not guessed at: it throws, and the caller
 * refuses (or counts the plugin as held). `current` is the database of the installation scope asking, read as it is open.
 * The selection limits which libraries are opened. The optional filter runs before any release Manifest is read.
 */
export function heldInstalls(home: string | null, current?: { readonly db: RuntimeDatabase; readonly scope: InstallScope },
  selection: InstallScopeSelection = { home: true, projects: "all" }, include: IncludeInstall = () => true): HeldInstall[] {
  const { projects } = selection;
  const wantsProject = (id: string) => projects === "all" || projects.has(id);
  const readsCurrent = current && (current.scope.kind === "home" ? selection.home : wantsProject(current.scope.project_id));
  const found = readsCurrent ? heldIn(current.db, current.scope, include) : [];
  if (home === null) return found;
  if (selection.home && current?.scope.kind !== "home") {
    const store = openReadOnlyHomePluginStore(home);
    if (store) try { found.push(...heldIn(store, { kind: "home" }, include)); } finally { store.close(); }
  }
  // A partition's library holds no installation since batch 109-3 (every one is in the Home's one install table above), so none is opened:
  // a partition library that cannot be read must not stop every install that declares a setting, artifact or rule across the Home.
  return found;
}

const isQuestion = (value: unknown): value is AgentQuestion => isRecord(value) && Number.isInteger(value.index) && typeof value.prompt === "string" && Array.isArray(value.options);
const isProblem = (value: unknown): value is AgentQuestionProblem => isRecord(value) && Number.isInteger(value.question) && typeof value.reason === "string";

/** A plugin answer that asks the person first (contracts `InteractionRequestResult`), whichever plugin gave it. */
function isInteractionRequest(body: Record<string, unknown>): body is Record<string, unknown> & InteractionRequestResult {
  const interaction = body.interaction;
  return body.status === "needs_input" && isRecord(interaction) && typeof interaction.interaction_id === "string" && typeof interaction.why === "string"
    && Array.isArray(interaction.questions) && interaction.questions.length > 0 && interaction.questions.every(isQuestion);
}

/**
 * What the Host adds to a plugin route's answer on its way to the page, for every plugin alike (specs/ai-interaction-experience
 * S1): a plugin action that asks the person first gets the shared question data the Assistant and Coding show, with the
 * plugin's own footer line; a refusal whose `details.problems` are question problems gets each field's line in the reader's
 * language, worded as the Assistant's card words them. Anything else passes through unchanged. The plugin decides what to ask
 * and checks the answer; the Host supplies localized labels.
 */
export function withPluginInteraction(body: unknown): unknown {
  if (!isRecord(body)) return body;
  if (isInteractionRequest(body)) {
    const { interaction } = body;
    const view = agentQuestionView({ pending_id: interaction.interaction_id, kind: "plugin-interaction", prompt: interaction.why, options: [], allows_free_text: false,
      questions: interaction.questions }, readText, {}, interaction.note ? interaction.note : uiText.text("workbench.plugin-interaction-answer.once-answer-goes"));
    return { ...body, interaction: { ...interaction, view } };
  }
  const details = body.details;
  if (!isRecord(details) || details.errors !== undefined || !Array.isArray(details.problems) || !details.problems.length || !details.problems.every(isProblem)) return body;
  // The questions refused, when the plugin sends them back, let each line name the limit it crossed.
  const asked = Array.isArray(details.questions) && details.questions.every(isQuestion) ? details.questions : [];
  return { ...body, details: { ...details, errors: questionErrors(details.problems, readText, asked) } };
}

// The SDK supports primitive enum members. JSON Schema also permits arrays and objects, compared by value.
function includesCompositeChoice(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(includesCompositeChoice);
  if (!isRecord(node)) return false;
  return (Array.isArray(node.enum) && node.enum.some(item => typeof item === "object" && item !== null))
    || Object.values(node).some(includesCompositeChoice);
}

/** Both plugin model entry points ask the same way (decision Q7, routed by the Agent Host) under the same default provider-facing name. */
export function pluginModelStructure(output: PluginModelSchemaOutput): PrologueStructuredRequest {
  const request = { name: output.name ?? "plugin_output", schema: output.schema };
  if (!includesCompositeChoice(output.schema)) return request;
  const validate = compileActionSchema(output.schema);
  return { ...request, accepts: value => validate(value) === true };
}

/** Only an absent checked value signals a mismatch. JSON null is a valid answer (decision 70). */
export function pluginModelValue(structured: PrologueStructuredRequest | undefined, value: unknown): Pick<PluginModelResult, "value" | "json_invalid"> {
  if (!structured) return {};
  return value === undefined ? { json_invalid: true } : { value };
}

/**
 * The plugin whose own open page sent the request a call acts for, by the act the route's entry made (`user_action.message_ref`, one per
 * request, made by the Host's entry and carried into every call the route makes), while that route runs. Host-only, never read from input
 * or written anywhere.
 */
const pageCommands = new Map<string, { readonly plugin_id: string; readonly pressed: boolean }>();

/** Notes that the request with this act came from this plugin's own page, and whether for a press the shell saw there, until `end` is called. */
export function notePageCommand(messageRef: string, pluginId: string, pressed = false): () => void {
  const noted = { plugin_id: pluginId, pressed };
  pageCommands.set(messageRef, noted);
  return () => { if (pageCommands.get(messageRef) === noted) pageCommands.delete(messageRef); };
}

/**
 * The plugin whose own page set off this call's request, if one did, however deep the call is made under that request (it is read by the
 * act the request's entry made, which every call of the request carries). The permission service reads it: the Host cannot prove the
 * person clicked in a plugin's page, so a call such a page set off is no trusted act of the person's (统筹 12-05 security review, option 1
 * only for the person's own act in the Host's trusted UI). The page echo of a refresh is another question, answered only for the direct
 * call (`commandFromPluginPage` in plugin-actions-client.ts, X1).
 */
export function setOffByPluginPage(caller: Pick<ActionCallContext, "user_action">): string | undefined {
  return caller.user_action ? pageCommands.get(caller.user_action.message_ref)?.plugin_id : undefined;
}

/**
 * The plugin on whose own page the person pressed for this call's request, as the shell proved it (the frame's interaction credential). It
 * is their word for what a press alone may approve (`local_press`), and makes the call no more trusted anywhere else.
 */
export function pressedOnPluginPage(caller: Pick<ActionCallContext, "user_action">): string | undefined {
  const noted = caller.user_action && pageCommands.get(caller.user_action.message_ref);
  return noted?.pressed ? noted.plugin_id : undefined;
}

/**
 * The platform services a plugin uses only on the person's stored allow (`service:<permission>`, recorded by the install sheet's agreement,
 * turned off on the plugin's settings), on one Home's permission service: `createHostPermissions` makes it with that service and hands it to
 * the Host's plugin services through the Home a platform is given (`PluginPlatformHome.storedServiceAllows`).
 */
export interface StoredServiceAllows {
  /**
   * Something a call is about to start that keeps running on the plugin's stored allow of `permission` in the space its Runtime asks in
   * (a partition, or the Home for a Home instance; C-09): asks for
   * the allow and, in the same synchronous step, registers `end`, so a revocation either comes first (and this throws `plugin.grant_denied`)
   * or comes after and calls `end`; none falls in between. Call it right before the side effect (the spawn), with nothing awaited between,
   * and call the returned function if the effect then fails. `end` is called when the person turns that allow off or revokes it, so the
   * thing stops then, not only at the next call. The returned function forgets it (closed, exited, disposed, failed); calling it more than
   * once is harmless.
   */
  whileAllowed(pluginUuid: string, projectId: string | null | undefined, permission: string, effect: EffectClass, end: () => void): () => void;
  /** The permission service heard a revocation: everything running on that very allow ends now (`createHostPermissions` calls it). */
  end(event: PermissionRevokedEvent): void;
  /** The Host is closing its permission service: every later ask is refused. */
  close(): void;
}

interface RunningAllow {
  readonly scopeKey: PermissionScopeKey;
  readonly pluginUuid: string;
  readonly space: string | null;
  readonly permission: string;
  readonly effect: EffectClass;
  readonly end: () => void;
}

const HOME_SCOPE_KEY = permissionScopeKey({ kind: "home" });
// The space the call works in, as the Host's service answers ask it (`servicePermission`): the personal owner is the personal space.
const callScope = (projectId: string | null | undefined): PermissionScope => projectId ? { kind: "partition", partitionId: projectId } : { kind: "home" };
const subjectCapKey = (subjectKey: string, capabilityName: string) => JSON.stringify([subjectKey, capabilityName]);

export function createStoredServiceAllows(service: UnifiedPermissionService): StoredServiceAllows {
  let closed = false;
  /** What keeps running on a stored allow once a call is done (a terminal's program), indexed by plugin and capability so Home revocations reach partition entries. */
  const running = new Map<string, Set<RunningAllow>>();
  const stillAllowed = (pluginUuid: string, space: string | null, permission: string, effect: EffectClass): boolean => {
    if (closed) return false;
    // The permission service's one answer for a platform service (`holdsService`), the same every other Host path asks.
    try {
      return service.holdsService({ plugin_uuid: pluginUuid, space, permission, effect });
    } catch {
      return false;
    }
  };
  const assert = (pluginUuid: string, projectId: string | null | undefined, permission: string, effect: EffectClass) => {
    if (!stillAllowed(pluginUuid, projectId || null, permission, effect)) {
      throw pluginErrors.grant_denied(`Plugin lacks the stored grant for ${permission}`, { key: "workbench.plugin-runtime.error.permission-required" });
    }
  };
  return {
    whileAllowed(pluginUuid, projectId, permission, effect, end) {
      assert(pluginUuid, projectId, permission, effect);
      const space = projectId || null;
      const entry: RunningAllow = {
        scopeKey: permissionScopeKey(callScope(projectId)),
        pluginUuid,
        space,
        permission,
        effect,
        end,
      };
      const key = subjectCapKey(pluginSubjectKey(pluginUuid), capability.service(permission));
      const entries = running.get(key) ?? new Set<RunningAllow>();
      entries.add(entry);
      running.set(key, entries);
      return () => {
        entries.delete(entry);
        if (entries.size === 0 && running.get(key) === entries) running.delete(key);
      };
    },
    end(event) {
      const key = subjectCapKey(event.subjectKey, event.capability), entries = running.get(key);
      if (!entries) return;
      const matched: RunningAllow[] = [];
      for (const entry of [...entries]) {
        const affected = event.scopeKey === HOME_SCOPE_KEY
          ? entry.scopeKey === HOME_SCOPE_KEY || !stillAllowed(entry.pluginUuid, entry.space, entry.permission, entry.effect)
          : entry.scopeKey === event.scopeKey;
        if (!affected) continue;
        entries.delete(entry);
        matched.push(entry);
      }
      if (entries.size === 0 && running.get(key) === entries) running.delete(key);
      const endErrors: unknown[] = [];
      for (const entry of matched) {
        try { entry.end(); } catch (error) { endErrors.push(error); }
      }
      if (endErrors.length) throw endErrors[0];
    },
    close() {
      closed = true;
      running.clear();
    },
  };
}

/** The stored allows of the Home a service runs in, read on each call; none (no Home, no Host permission service yet) refuses every ask. */
export type StoredServiceAllowsOf = () => StoredServiceAllows | undefined;

/** `whileAllowed` on the Home's stored allows, or `plugin.grant_denied` when there are none. */
export function whileStoredServiceAllowed(allows: StoredServiceAllowsOf, pluginUuid: string, projectId: string | null | undefined, permission: string,
  effect: EffectClass, end: () => void): () => void {
  return storedAllowsOrRefuse(allows, permission).whileAllowed(pluginUuid, projectId, permission, effect, end);
}

function storedAllowsOrRefuse(allows: StoredServiceAllowsOf, permission: string): StoredServiceAllows {
  const current = allows();
  if (!current) throw pluginErrors.grant_denied(`Stored service grants unavailable for ${permission}`, { key: "common.error.invalid" });
  return current;
}

export const AGENT_RUN_PERMISSION = "agent:run";
export const NOTIFICATIONS_WRITE_PERMISSION = "notifications:write";
export const PLUGINS_READ_PERMISSION = "plugins:read";
export const TERMINAL_RUN_PERMISSION = "terminal:run";
export const DIRECTORY_READ_PERMISSION = "directory:read";
/** The Manifest permission that gives a plugin `services.actions.directory`. Declared and granted like any other; never implied by who published the plugin. */
export const ACTIONS_DELEGATE_PERMISSION = "actions:delegate";

/**
 * What a platform service does with the work it is asked to do (batch 113 P3): whether the Host's permission service lets a plugin through on its scope's default, or only on what the plugin holds.
 * `local_read` only looks at this computer (which of its declared command-line tools are installed) and runs nothing: it is asked as a read,
 * yet held like running a command, since what it sees is the machine rather than the space's work (12-05 review). So is reading a project's
 * whole work records, which hold what the person did there.
 */
export type HostServiceEffect = "read" | "local_write" | "local_read" | "exec" | "external_send";

/**
 * One table of the Host's plugin services, by Manifest permission string (batch 113 P3; the capability is `service:<string>`, no new names).
 * Reading and ordinary local writes follow the scope's default like any action. Looking at this computer, running a command, or sending out, passes only
 * on what the plugin holds: declared in its Manifest and granted at install. A string the table does not list is no platform service.
 */
export const HOST_SERVICE_EFFECTS: Readonly<Record<string, HostServiceEffect>> = {
  "artifact:read": "read", "artifacts:read": "read", "projects:exist": "read", [PLUGINS_READ_PERMISSION]: "read", [DIRECTORY_READ_PERMISSION]: "read",
  "attention:read": "read", "context-ledger:read": "read", "model:read": "read",
  "materials:read": "read", "materials:original": "read",
  // What the person is working on (62-4B-2c): an ordinary read, so every enabled plugin has it until the person turns it off. No Manifest names it.
  ...Object.fromEntries(PLUGIN_CONTEXT_ITEM_IDS.map(id => [pluginContextPermission(id), "read" as const])),
  "artifact:write": "local_write", [NOTIFICATIONS_WRITE_PERMISSION]: "local_write",
  "attention:write": "local_write", "context-ledger:write": "local_write", "storage:private": "local_write",
  "model:invoke": "local_write", [AGENT_RUN_PERMISSION]: "local_write", "evidence:collect": "local_write",
  "materials:fetch_local": "exec", [TERMINAL_RUN_PERMISSION]: "exec", "vcs:run": "exec", "local-tools:read": "local_read",
  [AGENT_SIDE_PANEL_PERMISSION]: "exec",
  // The person's own command files in their home folder (~/.molis/commands, ~/.claude/commands): reading this computer itself, so only the
  // person's agreement lets a plugin read them (统筹 12-05 security review, 口径二十四「读这台电脑本身的不放开」).
  [PROMPT_COMMANDS_READ_PERMISSION]: "local_read",
  // The whole project's work records (S-observation-records ⑭): kept in and read from the project it was agreed in, or the Home for a Home-wide package.
  [WORK_RECORDS_READ_PERMISSION]: "local_read",
  "materials:fetch": "external_send", "connections:use": "external_send", "sources:read_repository": "external_send",
  "sources:pull_public_feed": "external_send", "sources:pull_query": "external_send", "sources:pull_connector": "external_send",
};

/**
 * The effect a platform service string is asked with; none for a string the table does not list (one a plugin names itself for its own
 * actions or slots, such as `notes:read` of a plugin named notes), which is no platform service and is answered from the installation's grants as before.
 */
export function hostServiceEffect(permission: string): HostServiceEffect | undefined {
  return Object.hasOwn(HOST_SERVICE_EFFECTS, permission) ? HOST_SERVICE_EFFECTS[permission] : undefined;
}

/**
 * The permissions a call carries for a plugin's installation (perm-11b): what it declares (`declared`, its installation's list), less each
 * permission of its own (no platform service) the permission service refuses it now (`holds`), so a target needing one is not reached at all.
 * A platform service of the Host's table stays on the call: the permission service answers it where it is used, the service's own check or
 * the action's door (`actions.plugin_permission`, 统筹 12-05 ruling A; S-103), never by leaving it off the call.
 */
export function carriedPermissions(declared: readonly string[], holds: (permission: string) => boolean): string[] {
  return declared.filter(permission => carries(permission, holds));
}

/** Whether one declared permission stays on the call (`carriedPermissions`). */
export function carries(permission: string, holds: (permission: string) => boolean): boolean {
  return hostServiceEffect(permission) !== undefined || holds(permission);
}

/** Whether a service's effect passes only on what the plugin holds (looking at this computer, running a command, sending out), never on the scope's default. */
export const isHeldEffect = (effect: HostServiceEffect | undefined): effect is "local_read" | "exec" | "external_send" => effect === "local_read" || effect === "exec" || effect === "external_send";

/** The effect class the permission service is asked with: looking at this computer is a read (its hold comes from `THIS_COMPUTER_SERVICES`). */
export const serviceEffectClass = (effect: HostServiceEffect): "read" | "local_write" | "exec" | "external_send" => effect === "local_read" ? "read" : effect;

/**
 * What is the person's own rather than the plugins' in common: the files of the project's folders, the text of their conversations in other AI
 * tools, originals they brought in, and their AI's allowance. A plugin has these only while its Manifest declares them, which the install sheet
 * shows (user decisions, 2026-12-05 Q1 and 2026-12-27); what the plugins of a space keep stays open to each other by default (decision 70), an
 * action of another plugin that works with a model included.
 */
export const WORKSPACE_READ_PERMISSION = "workspace:read";
export const DECLARED_SERVICES: ReadonlySet<string> = new Set([WORKSPACE_READ_PERMISSION, SESSIONS_HISTORY_PERMISSION, "materials:original", "model:invoke", AGENT_RUN_PERMISSION]);
/** What an action that names it hands to whoever calls it: the text of the person's own files and conversations. */
const HANDED_OVER: ReadonlySet<string> = new Set([WORKSPACE_READ_PERMISSION, SESSIONS_HISTORY_PERMISSION]);
export const handedOver = (permissions: readonly string[]): readonly string[] => permissions.filter(permission => HANDED_OVER.has(permission));
/**
 * What a plugin declares to call this action: what it hands over and, of the Host's own actions, their AI's work. Another plugin's action that
 * has that plugin's AI work is that plugin's to declare (decision 127 ④).
 */
export const declaredByCaller = (permissions: readonly string[], provider: { readonly plugin_id?: string }): readonly string[] =>
  [...handedOver(permissions), ...(provider.plugin_id === undefined && permissions.includes(AGENT_RUN_PERMISSION) ? [AGENT_RUN_PERMISSION] : [])];

/** Every service of the table a plugin uses only on a stored allow: the strings the install sheet's agreement is recorded for. */
export const HELD_SERVICES: readonly string[] = Object.keys(HOST_SERVICE_EFFECTS).filter(permission => isHeldEffect(HOST_SERVICE_EFFECTS[permission]));
