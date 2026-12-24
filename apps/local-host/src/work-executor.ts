import { refusalFromAvailability } from "@molis-ai/molis-work-plugin-runtime";
import { assistantFailureWords, assistantErrors } from "./assistant/assistant-errors.js";
import { fencedMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { DispatchTakers } from "@molis-ai/molis-work-service-agent-host";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { homeKey, onHeldHomeSqliteReleased } from "@molis-ai/molis-work-storage";
import { bindActionClient, requireSynchronous, workExecutorRoleOf, WORK_EXECUTOR_ROLES, type ActionCallContext, type ActionExecutionContext, type ActionView, type BoundActionClient, type WorkExecutorCalls, type WorkExecutorRole, type WorkExecutorRunControl, type WorkExecutorSession, type WorkExecutorSessionOpen, type WorkExecutorSessionOpened, type WorkExecutorState } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMcpServerView, AgentMcpToolRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { AssistantExecutorOffer } from "@molis-ai/molis-work-contracts/services/assistant";
import { PROJECT_WORKSPACE_PROVIDER_ID, projectPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { consentRevision } from "./entry-user-action.js";
import { homeAgentDefinitions } from "./agent-definitions/instructions.js";
import { onModelProvidersChanged } from "@molis-ai/molis-work-service-models";
import { onPlatformChange } from "./platform-sync-catalog.js";
import { pluginManifestRevision } from "./partition-plugin-scope.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "./local-web-actions.js";
import type { HostPersonEntry } from "./project-host-ports.js";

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
 * plugin's own; whoever handed the work over keeps a reference to it, so both entries show and control one conversation.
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

  /** `how`: the mode or role it works as, its folder or a worktree of it, and what counts as done; what is left out is the executor's own choice. */
  open(title: string, how: Omit<WorkExecutorSessionOpen, "title"> = {}): Promise<WorkExecutorSessionOpened> { return this.call("session.open", { title, ...how }); }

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
   */
  async start(sessionId: string, { text: task, material_notice_offsets }: MaterialText, skills: readonly SkillSelection[] = [], resumeAnswer?: WorkExecutorCalls["run.start"]["input"]["resume_answer"], material?: WorkExecutorCalls["run.start"]["input"]["material"]): Promise<string> {
    return (await this.call("run.start", { session_id: sessionId, task, ...(material_notice_offsets ? { material_notice_offsets } : {}),
      ...(material ? { material } : {}), ...(skills.length ? { skills: [...skills] } : {}), ...(resumeAnswer ? { resume_answer: resumeAnswer } : {}) })).run_id;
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
  /** What it said; null when it could not be read. */
  readonly state: WorkExecutorState | null;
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
    byProvider.set(entry.provider_id, { plugin_id: entry.plugin_id, install_id: entry.install_id, state: entry.state });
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

/**
 * Each provider that carries work, with what its own `state` says now, or why it cannot be used: `blocked` before it was asked. What was
 * read is kept for reads that must not start a plugin (`artifactHandoffExecutors`) or need not ask again (`workTakers`).
 */
async function readExecutors(actions: BoundActionClient, scope?: ExecutorOfferScope) {
  const pluginRevBefore = pluginManifestRevision;
  const consentRevBefore = consentRevision();
  const stateRevBefore = offerStateRevision;
  const rows = await Promise.all(executorProviders(await actions.discover()).map(async (provider): Promise<{ provider: ExecutorProvider; state?: WorkExecutorState; blocked?: true; problem?: unknown }> => {
    const blocked = blockedRole(provider);
    if (blocked) return { provider, blocked: true, problem: blocked.text_key ? refusalFromAvailability(blocked) : executorRefusal(blocked) };
    try { return { provider, state: await new WorkExecutor(actions, provider).state() }; } catch (problem) { return { provider, problem }; }
  }));
  if (scope && pluginManifestRevision === pluginRevBefore && consentRevision() === consentRevBefore && offerStateRevision === stateRevBefore) {
    // Only cache live `state()` outcomes; `blockedRole` is already evaluated live on every read that uses them.
    recordExecutorOffers(scope, pluginRevBefore, consentRevBefore, rows.filter(row => !row.blocked).map(({ provider, state }) => ({
      provider_id: provider.provider_id, plugin_id: provider.plugin_id, install_id: installIdOf(provider), state: state ?? null })));
  }
  return rows;
}

/** What the person can pick from here: each provider that carries a work, with the ways it offers, or why it cannot be used now. */
export async function offerExecutors(actions: BoundActionClient, scope?: ExecutorOfferScope): Promise<AssistantExecutorOffer[]> {
  return (await readExecutors(actions, scope)).map(({ provider, state, problem }) => ({ plugin_id: provider.plugin_id, title: provider.title, session_kind: provider.session_kind,
    capability_ids: { "session.update": provider.roles["session.update"].capability_id, "run.start": provider.roles["run.start"].capability_id },
    ...(state ? { modes: state.modes.map(({ id, title }) => ({ id, title })), default_mode: state.default_mode } : { modes: [], default_mode: "", problem: assistantFailureWords(problem) }) }));
}

/** The state recorded for this very installation while nothing it says could have changed: null for one that could not be read, undefined for none. */
const recordedState = (observed: ReadonlyMap<string, ExecutorObservation> | undefined, provider: ExecutorProvider): WorkExecutorState | null | undefined => {
  const row = observed?.get(provider.provider_id);
  return row && row.plugin_id === provider.plugin_id && row.install_id === installIdOf(provider) ? row.state : undefined;
};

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
    .filter(provider => !blockedRole(provider) && recordedState(observations, provider) !== null)
    .map(provider => ({ plugin_id: provider.plugin_id, title: provider.title }));
}

/** The Host as the takers of its projects are reached: the person's own entry, and which project a space is. */
export interface WorkTakerPorts {
  readonly localHost: HostPersonEntry;
  readonly homeDirectory: string;
  project(space: string): Promise<LocalHostProjectReference>;
}

/**
 * Who an Agent's hand-outs can go to (agent-host `dispatch/hand-over.ts`), over the six actions of the work-executor protocol: the second way,
 * beside the scene's own conversations, for a part to be opened, started, read and stopped. Every call is the person's, by a client bound
 * anew for it (S-51), and only the platform makes them, after the person's yes or under what they let for good (S-agent-handover).
 */
export function workTakers({ localHost, homeDirectory, project }: WorkTakerPorts): DispatchTakers {
  const person = async (space: string) => {
    const reference = await project(space), caller = await localWebActionContext(localHost, reference, LOCAL_OWNER_PERMISSIONS);
    return { caller, client: (as: ActionCallContext = caller) => bindActionClient(localHost.actionClient(reference), () => as) };
  };
  const executor = async (space: string, plugin_id: string, check: () => void) => WorkExecutor.bind((await person(space)).client(), plugin_id, { beforeEffect: async () => check(), assert_authority_current: check });
  return {
    async list(space) {
      const actions = (await person(space)).client(), scope = { homeDirectory, projectId: space }, observed = observedExecutorOffers(scope), providers = executorProviders(await actions.discover());
      // Each way in the plugin's own words for it, and what its role is for as the plugin's Manifest declares it.
      const purposes = new Map(homeAgentDefinitions(homeDirectory).roles().map(({ owner_id, role_id, purpose }) => [`${owner_id}/${role_id}`, { purpose }]));
      const known = providers.map(provider => ({ provider, state: blockedRole(provider) ? null : recordedState(observed, provider) }));
      return (known.some(row => row.state === undefined) ? await readExecutors(actions, scope) : known).map(({ provider: { plugin_id, title }, state }) => {
        const folders = state?.workspaces?.map(({ workspace_id, name }) => ({ workspace_id, name })) ?? [];
        // One that works in folders and has none now takes no work.
        return { plugin_id, title, roles: state && (folders.length || !state.workspaces) ? state.modes.map(({ role_id, title }) => ({ role_id, title, ...purposes.get(`${plugin_id}/${role_id}`) })) : [], folders, folder: state?.workspace_id ?? null };
      });
    },
    async standing(space, plugin_id) {
      const { caller, client } = await person(space), { provider: { roles, title, session_kind } } = await WorkExecutor.bind(client(), plugin_id), start = roles["run.start"];
      const reference = { capability_id: start.capability_id, provider_id: start.provider.provider_id };
      return { title, session_kind, version: JSON.stringify([plugin_id, start.provider.plugin_install_id ?? null]), stoppedByPerson: () => false,
        assertCurrent: () => { requireSynchronous(caller.assert_authority_current?.(reference, start.action.permissions), "The taker's check must be synchronous"); } };
    },
    open: async (space, { plugin_id, role_id, workspace_id }, { title, done_when }, check) => (await executor(space, plugin_id, check)).open(title, { role_id, done_when, ...(workspace_id ? { workspace_id } : {}) }),
    async start(space, { plugin_id, session_id }, { task, materials, resume_answer, original_input }, check) {
      const { caller, client } = await person(space), { provider: taker } = await WorkExecutor.bind(client(), plugin_id), { capability_id, provider } = taker.roles["run.start"];
      // Whose words the round opens with is the Host's to say, for this one call of this installation's.
      const as = original_input && provider.plugin_install_id ? { ...caller, original_input: { input_id: original_input.input_id, text: original_input.text, written_by: original_input.written_by, occurred_at: original_input.occurred_at,
        install_id: provider.plugin_install_id, action: { capability_id, provider_id: provider.provider_id } } } : caller;
      const [only] = materials ?? [], brought = materials && materials.length > 1 ? materials : only;
      return { run_id: await new WorkExecutor(client(as), taker, { beforeEffect: async () => check(), assert_authority_current: check }).start(session_id, { text: task }, [], resume_answer,
        brought && { material_id: "handed-over", title: only!.title, ...fencedMaterialText(brought) }) };
    },
    read: async (space, { plugin_id, session_id }) => (await executor(space, plugin_id, () => {})).read(session_id, 1),
    control: async (space, { plugin_id, session_id }, run_id, control, check) => { await (await executor(space, plugin_id, check)).control(session_id, run_id, control); },
  };
}
