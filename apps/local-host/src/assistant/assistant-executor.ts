import { refusalFromAvailability } from "@molis-ai/molis-work-plugin-runtime";
import { assistantFailureWords, assistantErrors, originalDecisionRequired, whenThere } from "./assistant-errors.js";
import type { MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { homeKey, onHeldHomeSqliteReleased } from "@molis-ai/molis-work-storage";
import { workExecutorRoleOf, WORK_EXECUTOR_ROLES, type ActionExecutionContext, type ActionReference, type ActionUserAction, type ActionView, type BoundActionClient, type ExactActionReference, type WorkExecutorCalls, type WorkExecutorRole, type WorkExecutorRunControl, type WorkExecutorSession, type WorkExecutorState, type WorkExecutorTelling } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMcpServerView, AgentMcpToolRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { AssistantExecutorOffer } from "@molis-ai/molis-work-contracts/services/assistant";
import { PROJECT_WORKSPACE_PROVIDER_ID, projectPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { consentRevision } from "../entry-user-action.js";
import { onModelProvidersChanged } from "@molis-ai/molis-work-service-models";
import { onPlatformChange } from "../platform-sync-catalog.js";
import { pluginManifestRevision } from "../partition-plugin-scope.js";
import { identity } from "./assistant-relations.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

/** The person's own action client in a project, as far as the Assistant's reads of other plugins need it. */
export interface PersonActions {
  discover(): Promise<readonly ActionView[]>;
  discoverOne?(reference: ActionReference): Promise<ActionView | undefined>;
  invoke(reference: ExactActionReference, input: unknown): Promise<unknown>;
}

/** An authenticated click in the workbench, held only while that request still counts. */
export interface AssistantPersonDecision {
  readonly project_id: string;
  readonly entry: ActionUserAction | undefined;
  readonly signal: AbortSignal | undefined;
  readonly receipt?: { record(adoptionId: string): void; clear(adoptionId: string): void };
  beforeEffect(): Promise<void>;
  assertCurrent(): void;
}

export function assertPersonDecisionProject(projectId: string | null, decision?: AssistantPersonDecision): void {
  if (!projectId || projectId !== decision?.project_id || !decision.entry) {
    throw originalDecisionRequired();
  }
  decision.assertCurrent();
}

/**
 * What says whether the call still counts (a follow-up not removed since it fired), joined to the person's own checks at each call's final
 * boundary; and, for a dispatch, the delegating round's language, which picks the executor's reply language and nothing else (§2.4).
 */
export type ExecutorControl = Pick<ActionExecutionContext, "beforeEffect" | "assert_authority_current" | "locale">;

/** A plugin that publishes the whole work-executor protocol, found in the project's action directory by the roles' types. */
export interface ExecutorProvider {
  plugin_id: string;
  provider_id: string;
  title: string;
  /** The subject kind of the sessions it opens (the first its `session.open` declares): the kind of the relation a work keeps to its session. */
  session_kind: string;
  roles: Record<WorkExecutorRole, ActionView>;
}

/**
 * The providers in a directory that carry a work: every one of the six roles from one provider, each open to the local person. A role is
 * found by its two types, never by an action id or a plugin's name. A provider short of a role, without a `plugin_id` to keep a work by,
 * or whose `session.open` declares no subject kind for its sessions (nothing to relate a work to its session by) is not in the list.
 */
export function executorProviders(views: readonly ActionView[]): ExecutorProvider[] {
  const found = new Map<string, { plugin_id: string; title: string; roles: Partial<Record<WorkExecutorRole, ActionView>> }>();
  for (const view of views) {
    const role = workExecutorRoleOf(view.action);
    if (!role || !view.action.audiences.includes("user") || !view.provider.plugin_id) continue;
    const row = found.get(view.provider.provider_id) ?? { plugin_id: view.provider.plugin_id, title: view.provider.title, roles: {} };
    row.roles[role] ??= view;
    found.set(view.provider.provider_id, row);
  }
  return [...found].flatMap(([provider_id, row]) => {
    const session_kind = row.roles["session.open"]?.action.subject_kinds[0];
    return session_kind && WORK_EXECUTOR_ROLES.every(role => row.roles[role])
      ? [{ plugin_id: row.plugin_id, provider_id, title: row.title, session_kind, roles: row.roles as Record<WorkExecutorRole, ActionView> }] : [];
  });
}

/** Keep the full availability until the call or view needs the reason. */
function blockedRole(provider: ExecutorProvider) {
  for (const view of Object.values(provider.roles)) if (!view.availability.available) return view.availability;
  return null;
}

const executorHelp = () => ({ action: readWorkbenchText("workbench.assistant-executor.check-plugin-management") });

/** A directory missing a role, a plugin absent from this project, or a plugin that has not started (CHO-04). */
async function missingExecutor(actions: BoundActionClient, views: readonly ActionView[], pluginId: string) {
  if (views.some(view => view.provider.plugin_id === pluginId))
    return assistantErrors.executor_unavailable("Incomplete executor protocol", { key: "workbench.assistant-executor.executor-incomplete" }, executorHelp());
  const membership = await actions.invoke({ ...projectPluginActions.get, provider_id: PROJECT_WORKSPACE_PROVIDER_ID }, {}).catch(() => null);
  return membership && !membership.plugins.includes(pluginId)
    ? assistantErrors.executor_unavailable("Executor not installed in project", { key: "workbench.assistant-executor.executor-not-in-project" }, executorHelp())
    : assistantErrors.executor_unavailable("Executor not running", { key: "workbench.assistant-executor.executor-not-running" }, executorHelp());
}

function executorRefusal(blocked: NonNullable<ReturnType<typeof blockedRole>>) {
  if (blocked.code === "actions.model_required") return refusalFromAvailability(blocked);
  if (blocked.code === "actions.not_granted") return assistantErrors.executor_unavailable("Executor grant revoked", { key: "workbench.assistant.error.executor-revoked" }, executorHelp());
  return assistantErrors.executor_unavailable("Executor role unavailable", { key: "workbench.assistant-executor.executor-cannot-be-used-right-now" }, executorHelp());
}

/**
 * A plugin as the executor of a work, driven only through the six actions of the work-executor protocol it publishes. The session is the
 * plugin's own; the Assistant keeps a reference to it, so both entries show and control one conversation.
 */
export class WorkExecutor {
  constructor(private readonly actions: BoundActionClient, readonly provider: ExecutorProvider, private readonly dispatch?: ExecutorControl) {}

  /** The provider a work is kept with, found again in the current directory: stopped, uninstalled, without a grant or short of a role, it is refused and no other one is used. */
  static async bind(actions: BoundActionClient, pluginId: string, dispatch?: ExecutorControl): Promise<WorkExecutor> {
    const views = await actions.discover(), provider = executorProviders(views).find(row => row.plugin_id === pluginId);
    if (!provider) throw await missingExecutor(actions, views, pluginId);
    const blocked = blockedRole(provider);
    if (blocked) throw executorRefusal(blocked);
    return new WorkExecutor(actions, provider, dispatch);
  }

  private async call<R extends WorkExecutorRole>(role: R, input: WorkExecutorCalls[R]["input"]): Promise<WorkExecutorCalls[R]["output"]> {
    const view = this.provider.roles[role];
    const definition = { capability_id: view.capability_id,
      operation: view.operation, action: view.action, provider_id: view.provider.provider_id };
    // The dispatch's control is asked before anything is sent, then again by the person's client at validation, its last synchronous check and each effect.
    this.dispatch?.assert_authority_current?.();
    return await this.actions.invoke<WorkExecutorCalls[R]["input"], WorkExecutorCalls[R]["output"]>(definition, input, this.dispatch);
  }

  state(): Promise<WorkExecutorState> { return this.call("state", {}); }

  async createSession(title: string, mode?: string): Promise<string> {
    return (await this.call("session.open", { title, ...(mode ? { mode } : {}) })).session_id;
  }

  read(sessionId: string, window = 6): Promise<WorkExecutorSession> { return this.call("session.read", { session_id: sessionId, window }); }

  /**
   * Where the session's next round runs and which external tools it brings, as the executor has them: the directory is its own setting,
   * else the executor's current one; the tools are the MCP tools chosen for the session, beside the servers as they are now.
   */
  async setup(sessionId: string): Promise<{ workspace: { workspace_id: string; name: string; path: string } | null; mcp: { chosen: AgentMcpToolRef[]; servers: AgentMcpServerView[] } }> {
    const [read, state] = [await this.read(sessionId, 1), await this.state()];
    const id = read.workspace_id ?? state.workspace_id, found = state.workspaces?.find(row => row.workspace_id === id);
    return { workspace: found ?? null, mcp: { chosen: read.mcp_tools ?? [], servers: state.mcp ?? [] } };
  }

  /** Change the session's next-round mode where the executor keeps it, so its page shows the same choice. */
  async setMode(sessionId: string, mode: string): Promise<void> { await this.call("session.update", { session_id: sessionId, mode }); }

  /**
   * A new round with the session's own settings, or the executor's defaults: it refuses in its own words when it cannot. The Skills go
   * by their exact references; whether a `manual` one was named is what the Host bound to this call, not this input (§2.3).
   * `callerTells`: what the person hears of it from whoever starts it, and not from the executor.
   */
  async start(sessionId: string, { text: task, material_notice_offsets }: MaterialText, skills: readonly SkillSelection[] = [], resumeAnswer?: WorkExecutorCalls["run.start"]["input"]["resume_answer"], material?: WorkExecutorCalls["run.start"]["input"]["material"], callerTells: readonly WorkExecutorTelling[] = []): Promise<string> {
    return (await this.call("run.start", { session_id: sessionId, task, ...(material_notice_offsets ? { material_notice_offsets } : {}),
      ...(material ? { material } : {}), ...(skills.length ? { skills: [...skills] } : {}), ...(resumeAnswer ? { resume_answer: resumeAnswer } : {}), ...(callerTells.length ? { caller_tells: [...callerTells] } : {}) })).run_id;
  }

  async control(sessionId: string, runId: string, control: ExecutorRunControl): Promise<WorkExecutorCalls["run.control"]["output"]> {
    const result = await this.call("run.control", { session_id: sessionId, run_id: runId, ...control } as WorkExecutorRunControl);
    if (!result.accepted) throw assistantErrors.state("The executor declined the requested control.",
      { key: control.kind === "answer" ? "workbench.assistant.error.answer-declined" : control.kind === "steer"
        ? "workbench.assistant.error.supplement-declined" : "workbench.assistant-executor.control-refused" },
      control.kind === "answer" ? { answer_accepted: false } : { control_accepted: false });
    return result;
  }

  /** Takes back a supplement through the executor's own control, before its model saw it. */
  async withdraw(sessionId: string, runId: string, inputId: string): Promise<void> {
    await this.control(sessionId, runId, { kind: "withdraw", input_id: inputId });
  }
}

/** What the round-level controls of the protocol take besides the session and the round. */
export type ExecutorRunControl = DistributiveOmit<WorkExecutorRunControl, "session_id" | "run_id">;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Partition scope for sharing `offerExecutors` availability conclusions without eagerly starting deferred plugins (BL-1034). */
export interface ExecutorOfferScope {
  readonly homeDirectory: string;
  readonly projectId: string;
}

interface ExecutorObservation {
  readonly plugin_id: string;
  readonly install_id: string | null;
  readonly failed: boolean;
}

interface PartitionObservation {
  readonly pluginRevision: number;
  readonly consentRev: number;
  readonly providers: ReadonlyMap<string, ExecutorObservation>;
}

interface ObservedHome {
  readonly projects: Map<string, PartitionObservation>;
  readonly unsubscribe: () => void;
}

const MAX_OBSERVED_HOMES = 64;

const observedOffers = new Map<string, ObservedHome>();

let offerStateRevision = 0;

/** A scope without a Home has the empty key. */
const homeScopeKey = (homeDirectory: string): string => homeDirectory ? homeKey(homeDirectory) : "";

const installIdOf = (provider: ExecutorProvider): string | null => provider.roles.state.provider.plugin_install_id ?? null;

function dropObservedHome(home: string): void {
  const held = observedOffers.get(home);
  if (!held) return;
  observedOffers.delete(home);
  held.unsubscribe();
}

/**
 * Invalidate cached `offerExecutors` state observations for a Home (or one project in it) whenever
 * state-affecting host settings change (model providers, workspace directories, permissions, consents,
 * or connections/sync) so previously failed executors recover without waiting for a plugin reload (BL-1034).
 */
export function invalidateExecutorOffers(homeDirectory?: string, projectId?: string): void {
  offerStateRevision += 1;
  if (homeDirectory === undefined) {
    for (const home of [...observedOffers.keys()]) dropObservedHome(home);
    return;
  }
  const home = homeScopeKey(homeDirectory);
  if (projectId === undefined) {
    dropObservedHome(home);
    return;
  }
  const held = observedOffers.get(home);
  if (!held) return;
  held.projects.delete(projectId);
  if (held.projects.size === 0) dropObservedHome(home);
}

onModelProvidersChanged(invalidateExecutorOffers);

onHeldHomeSqliteReleased(covers => {
  for (const home of [...observedOffers.keys()]) {
    if (!home || !covers(home)) continue;
    offerStateRevision += 1;
    dropObservedHome(home);
  }
});

function recordExecutorOffers(
  scope: ExecutorOfferScope,
  pluginRevision: number,
  consentRev: number,
  entries: ReadonlyArray<ExecutorObservation & { readonly provider_id: string }>,
): void {
  const home = homeScopeKey(scope.homeDirectory);
  let held = observedOffers.get(home);
  if (!held) {
    if (observedOffers.size >= MAX_OBSERVED_HOMES) {
      const oldest = observedOffers.keys().next().value;
      if (oldest !== undefined) dropObservedHome(oldest);
    }
    const unsubscribe = home
      ? onPlatformChange(home, topic => {
        if (topic === "connections" || topic === "sync") invalidateExecutorOffers(home);
      })
      : () => {};
    held = { projects: new Map(), unsubscribe };
    observedOffers.set(home, held);
  }
  const byProvider = new Map<string, ExecutorObservation>();
  for (const entry of entries) {
    byProvider.set(entry.provider_id, { plugin_id: entry.plugin_id, install_id: entry.install_id, failed: entry.failed });
  }
  held.projects.set(scope.projectId, { pluginRevision, consentRev, providers: byProvider });
}

function observedExecutorOffers(scope: ExecutorOfferScope): ReadonlyMap<string, ExecutorObservation> | undefined {
  const home = homeScopeKey(scope.homeDirectory);
  const held = observedOffers.get(home);
  if (!held) return undefined;
  const entry = held.projects.get(scope.projectId);
  if (!entry) return undefined;
  if (entry.pluginRevision !== pluginManifestRevision || entry.consentRev !== consentRevision()) {
    held.projects.delete(scope.projectId);
    if (held.projects.size === 0) dropObservedHome(home);
    return undefined;
  }
  return entry.providers;
}

/** What the person can pick from here: each provider that carries a work, with the ways it offers read from its own `state`, or why it cannot be used now. */
export async function offerExecutors(actions: BoundActionClient, scope?: ExecutorOfferScope): Promise<AssistantExecutorOffer[]> {
  const pluginRevBefore = pluginManifestRevision;
  const consentRevBefore = consentRevision();
  const stateRevBefore = offerStateRevision;
  const providers = executorProviders(await actions.discover());
  const rows = await Promise.all(providers.map(async (provider): Promise<{ provider: ExecutorProvider; offer: AssistantExecutorOffer; stateChecked: boolean }> => {
    const base = { plugin_id: provider.plugin_id, title: provider.title, session_kind: provider.session_kind,
      capability_ids: { "session.update": provider.roles["session.update"].capability_id, "run.start": provider.roles["run.start"].capability_id } };
    const blocked = blockedRole(provider);
    if (blocked) {
      const problem = blocked.text_key ? assistantFailureWords(refusalFromAvailability(blocked)) : assistantFailureWords(executorRefusal(blocked));
      return { provider, offer: { ...base, modes: [], default_mode: "", problem }, stateChecked: false };
    }
    try {
      const state = await new WorkExecutor(actions, provider).state();
      return { provider, offer: { ...base, modes: state.modes.map(mode => ({ id: mode.id, title: mode.title })), default_mode: state.default_mode }, stateChecked: true };
    } catch (error) {
      return { provider, offer: { ...base, modes: [], default_mode: "", problem: assistantFailureWords(error) }, stateChecked: true };
    }
  }));
  if (scope && pluginManifestRevision === pluginRevBefore && consentRevision() === consentRevBefore && offerStateRevision === stateRevBefore) {
    // Only cache live `state()` outcomes; `blockedRole` is already evaluated live on every `artifactHandoffExecutors` read.
    recordExecutorOffers(scope, pluginRevBefore, consentRevBefore, rows.filter(row => row.stateChecked).map(({ provider, offer }) => ({
      provider_id: provider.provider_id,
      plugin_id: provider.plugin_id,
      install_id: installIdOf(provider),
      failed: offer.problem !== undefined,
    })));
  }
  return rows.map(row => row.offer);
}

/**
 * Project executors the Artifact detail page may offer without eagerly starting deferred plugins (129-1, BL-1034):
 * discovers protocol providers, drops any unavailable role, and reuses any live `offerExecutors` status-read
 * conclusion recorded for the same partition and installation.
 */
export async function artifactHandoffExecutors(
  actions: BoundActionClient,
  scope?: ExecutorOfferScope,
): Promise<Array<{ plugin_id: string; title: string }>> {
  const observations = scope ? observedExecutorOffers(scope) : undefined;
  return executorProviders(await actions.discover().catch(() => []))
    .filter(provider => {
      if (blockedRole(provider)) return false;
      const observed = observations?.get(provider.provider_id);
      if (observed && observed.plugin_id === provider.plugin_id && observed.install_id === installIdOf(provider) && observed.failed) {
        return false;
      }
      return true;
    })
    .map(provider => ({ plugin_id: provider.plugin_id, title: provider.title }));
}

/** The store as these steps use it: a work, its relations, and its executor once the session is known. */
type SessionStore = Pick<AssistantStore, "get" | "update" | "relations">;

/** A work carried by a plugin whose session is known: the executor's own session the work is related to. */
type SessionWork = StoredWork & { executor: { kind: "plugin"; session_id: string } };

/** The work (not archived) that already carries an executor's session, if any. */
function sessionHolder(store: SessionStore, actorId: string, projectId: string, session: { kind: string; id: string }, except?: string): StoredWork | null {
  for (const row of store.relations.forObject(projectId, session)) {
    if (row.relation !== "session" || row.work_id === except) continue;
    const work = whenThere(() => store.get(actorId, row.work_id)); // Gone holds nothing; a store that cannot be read is not a free session.
    if (work && !work.archived) return work;
  }
  return null;
}

/**
 * A new work that continues a session the person started on the executor's own page: the same session, so both entries show
 * one conversation. The session must exist in this project; a session another work already carries stays with it.
 */
export async function adoptSession(store: SessionStore, actorId: string, work: StoredWork, executor: WorkExecutor, sessionId: string, assertCurrent?: () => void): Promise<StoredWork> {
  if (work.executor.kind !== "plugin") throw assistantErrors.invalid("Existing session requires new plugin work", { key: "workbench.assistant.error.new-session-only" });
  const { provider } = executor;
  await executor.read(sessionId, 1);
  assertCurrent?.();
  const holder = sessionHolder(store, actorId, identity(work).project_id, { kind: provider.session_kind, id: sessionId }, work.work_id);
  if (holder) throw assistantErrors.conflict("Session already assigned to another work", { key: "workbench.assistant.error.session-taken", args: { title: holder.title } });
  const adopted = store.update(actorId, work.work_id, null, { executor: { ...work.executor, session_id: sessionId } });
  store.relations.link(identity(adopted), "session", { kind: provider.session_kind, id: sessionId, revision: null }, `接着用户在「${provider.title}」里开始的会话`);
  return adopted;
}

/** The executor's new session for a plugin-carried work that has none yet, linked to the work; opened in `mode` when one is given. */
async function openSession(store: SessionStore, actorId: string, work: StoredWork, executor: WorkExecutor, mode?: string, assertCurrent?: () => void): Promise<SessionWork> {
  if (work.executor.kind !== "plugin") throw assistantErrors.invalid("Work is not assigned to a plugin", { key: "workbench.assistant.error.not-plugin" });
  const sessionId = await executor.createSession(work.title, mode);
  assertCurrent?.();
  const opened = store.update(actorId, work.work_id, null, { executor: { ...work.executor, session_id: sessionId } });
  store.relations.link(identity(opened), "session", { kind: executor.provider.session_kind, id: sessionId, revision: null }, `「${executor.provider.title}」的会话承接这项工作`);
  return opened as SessionWork;
}

/** Choosing a mode and sending for the first time share the opening, even across windows. */
export class ExecutorSessions {
  private readonly opening = new Map<string, Promise<SessionWork>>();

  async ensure(store: SessionStore, actorId: string, workId: string, executor: WorkExecutor, mode?: string, assertCurrent?: () => void): Promise<SessionWork> {
    const pending = this.opening.get(workId);
    if (pending) await pending;
    assertCurrent?.();
    const work = store.get(actorId, workId);
    if (work.executor.kind !== "plugin" || work.executor.plugin_id !== executor.provider.plugin_id) throw assistantErrors.stale("Work executor changed", { key: "workbench.assistant.error.executor-changed" });
    if (work.executor.session_id) {
      if (mode !== undefined) await executor.setMode(work.executor.session_id, mode);
      return work as SessionWork;
    }
    const opening = openSession(store, actorId, work, executor, mode, assertCurrent);
    this.opening.set(workId, opening);
    try { return await opening; }
    finally { this.opening.delete(workId); }
  }
}
