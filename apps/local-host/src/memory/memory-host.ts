import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, bindActionHandler, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import type {
  AgentMemoryCapability, AgentMemoryExecutionControl, AgentMemorySourceRef,
  AgentMemoryUseReceipt, AgentRuntimeAdapter, AgentScheduledTask, AgentSessionView,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import {
  isMemorySessionScene, MEMORY_CONFIGURE_PERMISSION, MEMORY_EVERYWHERE, MEMORY_PROVIDER_ID, MEMORY_UNFILED, memoryActions, memoryLearningActions, type MemoryBoard, type MemoryCandidate, type MemoryCategory, type MemoryConversation, type MemoryListResponse, type MemoryOperationsPage, type MemoryPageResponse, type MemoryReaderCards, type MemoryReadersView, type MemoryRound, type MemoryTidied,
} from "@molis-ai/molis-work-contracts/services/memory";
import { hostLog, localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import type { AgentHost, PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import {
  decodePreferenceSetting, MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, MEMORY_SETTING_KEYS,
  MemoryService, memoryErrors, memorySettingActions, memorySettingHandlers, openMemoryLedger, switchesOf,
  type MemoryCaller, type MemoryServicePorts,
} from "@molis-ai/molis-work-service-memory";
import type { StorageOwner } from "@molis-ai/molis-work-storage";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "../local-web-actions.js";
import { dispatchNativePluginJsonHttp } from "../native-plugin-http.js";
import { existingPartitionPluginHost } from "../partition-plugin-hosts.js";
import { personRoles } from "../character-runs.js";
import { runBackgroundWorkIn } from "../product-home.js";
import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostPluginReach, HostProjects } from "../project-host-ports.js";
import {
  controlledMemoryService, memoryCallService, memoryCaller, memoryCommandBody,
  memoryEditBinding, memoryEditCheck, prologueMemoryBackend, registerMemoryProjectDeletion,
} from "./memory-effect.js";
import {
  learnFromQueuedWork, pluginMemoryLearning, sessionGone,
  type AssistantMemoryLearningRequest, type AssistantMemorySourcePort, type AssistantMemorySourceWork,
} from "./memory-learning.js";
import {
  lastSaid, memoryInputSnapshots, memoryWorkEvents, memoryWorkEventsAction, pluginMemoryScene, readMemoryInputSource,
} from "./memory-plugin-scene.js";
import { memoryCardsPort, readCardReaders, readReaderCards, saveCardReader } from "./memory-cards.js";
import { memoryReaderAccess, readersSpace, readMemoryReaders, saveMemoryReader } from "./memory-readers.js";
import { memoryRuntimePolicy, memorySources, type MemoryRuntimePolicyOwner } from "./memory-runtime-policy.js";
import { bindMemorySession, type AssistantMemoryBindingReader, type MemorySessionOwnerView } from "./memory-session-binding.js";
import { memoryExtractor, modelMemorySelection, objectTitles, queueMemoryUpkeep, runMemoryUpkeepTask, runUpkeep } from "./memory-upkeep.js";

export { prologueMemoryBackend } from "./memory-effect.js";

/**
 * Host wiring of the platform memory (specs/archive/memory-system §5.2): Prologue Memory of this Home's one runtime as the
 * store, the ledger in `<Home>/memory`, the `system.memory` actions in the shared directory, and `/api/memory/*` for
 * the settings pages and the work panel. The memory service itself is in horizontal/memory.
 */

/** This Home's person. Agents, plugins and external clients act on their behalf, so personal memories are theirs. */
const LOCAL_PERSON = LOCAL_PERSON_ACTOR_ID;
const RUNTIME = "prologue";

const memoryConversationInputSchema = {
  type: "object",
  properties: {
    incognito: { type: "boolean" },
    no_earlier: { type: "boolean" },
  },
  required: ["incognito"],
} as const;

export type MemoryConversationSetInput = InferActionInput<typeof memoryConversationInputSchema>;

/** Sets incognito mode for the currently bound conversation session (person-only, via `system.memory`). */
export const memoryConversationSetAction: ActionDefinition<InferActionInput<typeof memoryConversationInputSchema>, { readonly conversation: MemoryConversation }> = {
  capability_id: "memory.conversation.set",
  operation: "command",
  action: {
    title: "Set conversation incognito mode",
    description: "Turn incognito mode on or off for this conversation, and optionally withhold earlier memories from it.",
    kind: "operation",
    effect: "local_write",
    scope: "home",
    audiences: ["user"],
    permissions: [MEMORY_CONFIGURE_PERMISSION],
    subject_kinds: [],
    input_schema: memoryConversationInputSchema,
    output_schema: {
      type: "object",
      properties: {
        conversation: {
          type: "object",
          properties: {
            incognito: { type: "boolean" },
            no_earlier: { type: "boolean" },
          },
          required: ["incognito", "no_earlier"],
        },
      },
      required: ["conversation"],
    },
  },
};

interface MemoryHost {
  readonly service: MemoryService;
  bindSession(input: { caller: ActionCallContext; kind: string; id: string; pluginId?: string; providerId?: string;
    mode: "read" | "write" | "delete";
    projectRef?: LocalHostProjectReference; assistantBinding?: AssistantMemoryBindingReader; operation_id?: string }): ReturnType<typeof bindMemorySession>;
  readonly policy: MemoryRuntimePolicyOwner;
  /**
   * The memory service under one trusted execution. `editor`: the call these edits are checked for (the Assistant's own context), so every
   * edit it makes is asked of the permission service exactly as the directory's actions are (`memoryEditCheck`).
   */
  withExecution(control: AgentMemoryExecutionControl, bindChangeTarget: NonNullable<MemoryServicePorts["bindChangeTarget"]>, editor?: ActionCallContext): MemoryService;
  /** The same SourcePort, restricted to the Assistant's fixed Host installation. */
  readonly checkAssistantSources: ReturnType<typeof memorySources>["check"];
  /** Who the call is for, from its trusted context: the consumer from the audience, never from input. */
  caller(context: ActionCallContext, work?: { work_id: string; title: string } | null): MemoryCaller;
  /**
   * A work's round finished: draw out what may be worth keeping, once per round (`key`), through the runtime's durable
   * queue so a restart does not lose it. Nothing runs when the round said nothing worth learning. `noted`: told once something was, so that
   * whoever shows the work shows it.
   */
  learnLater(request: AssistantMemoryLearningRequest, noted?: () => void): Promise<void>;
  /** Reads again which projects there are, before a Run or a call in the personal space binds what it may read across to. */
  refreshProjects(): Promise<void>;
  /** What of these the Assistant and each plugin with an AI opens (谁能用, 谁会翻). */
  readerCards(categories: readonly MemoryCategory[]): MemoryReaderCards[];
  /** The projects a memory can be used in, by name. The personal space is a choice of its own. */
  projectNames(): Promise<MemoryBoard["projects"]>;
  /** The person's own Characters, for whom a memory can be kept; null when they cannot be read just now. */
  characters(): MemoryBoard["characters"];
  /** Reject new business while the original runtime drains its persisted usage. */
  stopBusiness(): void;
  close(): void;
}

const hosts = new WeakMap<object, { home: string; host: MemoryHost; settleUses(receipt: AgentMemoryUseReceipt): void; assistantSourceWork?: AssistantMemorySourceWork }>();

export function memoryHostFor(localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostPluginReach & HostProjects): MemoryHost | undefined {
  return hosts.get(localHost)?.host;
}

/** Whether what a round looked up is still this reader's to be given, asked before each of its model requests. */
export function assertMemories(localHost: Parameters<typeof memoryHostFor>[0], reader: Omit<MemoryCaller, "actor_id" | "work" | "person">, memoryIds: readonly string[]): void {
  memoryHostFor(localHost)?.service.assertStands({ actor_id: LOCAL_PERSON_ACTOR_ID, ...reader }, memoryIds);
}

/** Only the Runtime's persisted session owner may report usage; deleted projects stay forgotten. */
export async function recordMemoryUsage(localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostPluginReach & HostProjects, receipt: AgentMemoryUseReceipt): Promise<void> {
  const held = hosts.get(localHost);
  if (!held) throw memoryErrors.unavailable("Memory usage recording is unavailable", { key: "common.error.unavailable" });
  const { host } = held;
  if (receipt.owner.actor_id !== LOCAL_PERSON) throw memoryErrors.forbidden("Memory receipt belongs to another actor", { key: "common.error.forbidden" });
  const exists = await host.policy.projectExists(receipt.owner.project_id);
  if (exists === false) return;
  if (exists !== true) throw memoryErrors.unavailable("Cannot verify the project on the memory receipt", { key: "common.error.unavailable" });
  if (hosts.get(localHost) !== held) throw memoryErrors.unavailable("Memory usage recorder closed", { key: "common.error.unavailable" });
  held.settleUses(receipt);
}

interface MemoryHostPorts {
  localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostPluginReach & HostProjects;
  homeDirectory: string;
  storageOwner: StorageOwner;
  agentHost: AgentHost;
  /** Starts the runtime when needed; memory lives in it. */
  ready(): Promise<void>;
  /** Settles once the runtime started because something needed it (never starts it). */
  started?(): Promise<void>;
  /**
   * Whether this process runs the Home's Agent runtime: the Web server and the embedded MCP take the Agent service as their
   * own (they pass the catalog owner), a Host that only forwards actions to the resident Host (the stdio MCP's) does not.
   * Only an executor, or a Host whose runtime has already started, starts the runtime to clear a deleted project's memory;
   * elsewhere that step waits for the executor.
   */
  executes(): boolean;
  /** Project ids in this Home: what the personal space may read across to. */
  projects?(): Promise<string[]>;
  /** Whether the project is still in this Home's catalog; null when this process has no catalog to ask. */
  projectExists?(projectId: string): Promise<boolean | null>;
  projectTitle?(projectId: string): Promise<string | null>;
  projectReference?(projectId: string): Promise<LocalHostProjectReference>;
  /** Assistant work ownership and original inputs; absent fails closed for Assistant memory sources and learning. */
  assistantSources?: AssistantMemorySourcePort;
}

/** The original runtime queue owns learning and upkeep; both stop with ordinary Memory business. */
function memoryBackgroundWork(input: {
  ports: MemoryHostPorts; service: MemoryService; servicePorts: MemoryServicePorts;
  store(): Promise<AgentMemoryCapability>; businessAlive(): boolean; assertBusiness(): void; refreshProjects(): Promise<void>;
  shutdownSignal: AbortSignal;
}) {
  const { ports, service, servicePorts, store, businessAlive, assertBusiness, shutdownSignal, refreshProjects } = input;
  const { ledger } = servicePorts;
  // Drawing out memories, and daily upkeep: tasks of the runtime's own durable queue (one runner for each kind).
  const LEARN_KIND = "memory.learn", UPKEEP_KIND = "memory.upkeep";
  let queueAttached = false;
  const person: MemoryCaller = { actor_id: LOCAL_PERSON, project_id: null, consumer: "ui", person: true };
  const upkeepNow = async (current = service, callContext?: Pick<ActionExecutionContext, "signal" | "beforeEffect">) => {
    const signal = callContext?.signal ? AbortSignal.any([callContext.signal, shutdownSignal]) : shutdownSignal;
    const beforeDispatch = async () => {
      signal.throwIfAborted();
      assertBusiness();
      if (callContext) await callContext.beforeEffect();
      signal.throwIfAborted();
      assertBusiness();
    };
    signal.throwIfAborted();
    assertBusiness();
    return runUpkeep(current, {
      homeDirectory: ports.homeDirectory,
      localHost: ports.localHost,
      caller: { ...person, signal },
      signal,
      beforeDispatch,
    });
  };
  /** The runtime's queue hangs tasks on a session: upkeep has its own, made once and kept in the ledger. */
  const upkeepSession = async (): Promise<string> => {
    assertBusiness();
    const saved = ledger.task("upkeep-session", LOCAL_PERSON, "current")?.body as { session_id?: string } | undefined;
    if (saved?.session_id) return saved.session_id;
    const session = await ports.agentHost.adapter(RUNTIME).createSession({ project_id: MEMORY_PROVIDER_ID, plugin_id: MEMORY_PROVIDER_ID, install_id: MEMORY_PROVIDER_ID,
      actor_id: LOCAL_PERSON, role_id: "memory-upkeep", title: "记忆整理" });
    assertBusiness();
    ledger.saveTask("upkeep-session", LOCAL_PERSON, "current", { session_id: session.session_id }, new Date().toISOString());
    return session.session_id;
  };
  /** Next upkeep: at four in the morning local time, or soon after start when the last one is more than a day old. */
  const scheduleUpkeep = async (after: Date, current?: string) => {
    assertBusiness();
    const schedule = ports.agentHost.adapter(RUNTIME).schedule;
    if (!schedule) return;
    await queueMemoryUpkeep({ schedule, kind: UPKEEP_KIND, after, lastAt: service.lastUpkeep(LOCAL_PERSON)?.at,
      ...(current ? { current } : {}), session: upkeepSession, assertCurrent: assertBusiness });
  };
  const told = new Map<string, () => void>();
  const runLearning = async (task: AgentScheduledTask) => {
    try {
      assertBusiness();
      // What a round read across was bound when it began; which projects there are is asked again, the first time after a start above all.
      await refreshProjects();
      if (task.payload.source_kind === "plugin-run") { await pluginLearning.run(task); return; }
      const outcome = await learnFromQueuedWork(task, { adapter: ports.agentHost.adapter(RUNTIME), service,
        ports: servicePorts, backend: control => prologueMemoryBackend(store, control),
        alive: businessAlive, ...(ports.projectExists ? { projectExists: ports.projectExists } : {}),
        ...(ports.assistantSources ? { assistantSources: ports.assistantSources } : {}) });
      logMemoryLearning(outcome);
      const tell = told.get(task.key); told.delete(task.key);
      if (outcome.learned.length) tell?.();
    } catch (error) {
      // A failure can follow an earlier completed proposal; the same queue key remains the retry identity.
      hostLog.warn("memory", "learning_failed", error);
      throw error;
    }
  };
  const attachQueue = () => {
    if (queueAttached || !businessAlive()) return;
    const schedule = ports.agentHost.adapter(RUNTIME).schedule;
    if (!schedule) return;
    // No page started these: what they write for the person to read is in the language this Home was last used in.
    schedule.handle(LEARN_KIND, task => runBackgroundWorkIn(ports.homeDirectory, () => runLearning(task)));
    schedule.handle(UPKEEP_KIND, task => runMemoryUpkeepTask(() => runBackgroundWorkIn(ports.homeDirectory, () => upkeepNow()), () => scheduleUpkeep(new Date(), task.key),
      error => hostLog.warn("memory", "upkeep_not_queued", error)));
    queueAttached = true;
    void scheduleUpkeep(new Date()).catch(error => hostLog.warn("memory", "upkeep_not_queued", error));
  };
  const pluginLearning = pluginMemoryLearning({ localHost: ports.localHost, service, ports: servicePorts,
    adapter: () => ports.agentHost.adapter(RUNTIME), store, ready: ports.ready, alive: businessAlive, attachQueue,
    projectReference: ports.projectReference, projectExists: ports.projectExists,
    ...(ports.assistantSources ? { assistantSourceWork: ports.assistantSources.sourceWork } : {}) });
  /** What the person decided to forget and a stop cut short is finished as soon as the store is there: until then its space is closed to reads. */
  const resumeUnfinished = async () => {
    const { failures } = await service.resumeUnfinished({ ...person, signal: shutdownSignal });
    for (const error of failures) hostLog.warn("memory", "deletion_unfinished", error);
  };
  void ports.started?.().then(() => {
    attachQueue();
    void resumeUnfinished().catch(error => { if (businessAlive()) hostLog.warn("memory", "deletion_unfinished", error); });
  }).catch(() => undefined);
  /** Removes what the person forgot once they can no longer take it back. Closed before that, it goes on at the next start. */
  const removeAfter = (until: string) => {
    const timer = setTimeout(() => {
      shutdownSignal.removeEventListener("abort", stop);
      void resumeUnfinished().catch(error => { if (businessAlive()) hostLog.warn("memory", "deletion_unfinished", error); });
    }, Math.max(0, Date.parse(until) - Date.now()) + 50), stop = () => clearTimeout(timer);
    timer.unref();
    shutdownSignal.addEventListener("abort", stop, { once: true });
  };
  return { upkeepNow, pluginLearning, removeAfter,
    learnLater: async (request: AssistantMemoryLearningRequest, noted?: () => void) => {
      assertBusiness();
      const assistantSources = ports.assistantSources;
      if (!assistantSources) throw memoryErrors.unavailable("Assistant memory source port is unavailable", { key: "common.error.unavailable" });
      await ports.ready();
      assertBusiness();
      const key = `memory-learn:${request.work_id}:${request.run_id}`, payload = { ...request };
      const task = { key, session_id: request.session_id, payload }, sources = await assistantSources.queuedSources(ports.agentHost.adapter(RUNTIME), task);
      assertBusiness();
      if (!sources || !service.worthLearning(sources.request.caller, sources.request.said)) { hostLog.debug("memory", "learning_skipped", { key }); return; }
      attachQueue();
      if (noted) told.set(key, noted);
      const schedule = ports.agentHost.adapter(RUNTIME).schedule;
      if (!schedule) throw memoryErrors.unavailable("Memory learning queue is unavailable", { key: "common.error.unavailable" });
      const current = () => { assertBusiness();
        if (!service.worthLearning(sources.request.caller, sources.request.said) || !sources.request.caller.session_id
          || assistantSources.sourceWork(sources.request.caller.actor_id, sources.request.caller.session_id)?.project_id !== sources.request.caller.project_id)
          throw memoryErrors.forbidden("Work or learning authorization expired", { key: "workbench.memory.error.learning-changed" }); };
      const queued = await schedule.enqueue({ ...task, kind: LEARN_KIND, due_at: new Date().toISOString(), max_attempts: 2 },
        { beforeCommit: async () => {
          if (!await sources.current() || sources.request.caller.project_id && await ports.projectExists?.(sources.request.caller.project_id) !== true)
            throw memoryErrors.forbidden("Source work or project changed", { key: "workbench.memory.error.learning-changed" });
          current(); return current;
        } });
      hostLog.debug("memory", "learning_queued", { key: queued.key, state: queued.state, due_at: queued.due_at });
    },
  };
}

/**
 * The memories an Agent run is given, for Agent work (Coding, plugin Agents, scheduled runs): the platform recall with
 * this Home's person and the run's project, under the Agent consumer's switch. Null when there is no memory host yet.
 */
export async function memoryForAgentRun(localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostPluginReach & HostProjects, input: { project_id: string | null; session_id: string; task: string; used_for: string; plugin_id?: string;
  memory_scene?: string; character?: { character_id: string; title: string } }): ReturnType<MemoryService["forRun"]> {
  const held = hosts.get(localHost);
  if (!held) return null;
  await held.host.refreshProjects();
  return held.host.service.forRun({ actor_id: LOCAL_PERSON, project_id: input.project_id, session_id: input.session_id, consumer: "agent", current_scene: pluginMemoryScene(input.plugin_id, input.memory_scene, input.project_id, held.home), ...(input.plugin_id ? { plugin_id: input.plugin_id } : {}), ...(input.character ? { character: { id: input.character.character_id, title: input.character.title } } : {}) },
    { query: input.task, used_for: input.used_for, ...(input.plugin_id ? { situation: { plugin_id: input.plugin_id } } : {}) });
}

/** A learning pass, for `MOLIS_WORK_DEBUG=memory`: whether it ran and how many memories it kept, never what they say. */
export function logMemoryLearning(outcome: { ran: boolean; learned: readonly unknown[] }): void {
  hostLog.debug("memory", "learned", { ran: outcome.ran, learned: outcome.learned.length });
}

/** Registered once per Local Host, next to the Agent service that owns the runtime. */
export function registerMemoryHost(ports: MemoryHostPorts): MemoryHost {
  const existing = hosts.get(ports.localHost);
  if (existing && existing.home === ports.homeDirectory) return existing.host;
  const permissions = ports.localHost.ensureHomePermissions(ports.homeDirectory, ports.storageOwner).service;
  let stopped = false, closed = false;
  const shutdown = new AbortController();
  const businessAlive = () => !stopped && !closed && ports.localHost.lifecycle() === "running";
  const assertBusiness = () => { if (!businessAlive()) throw memoryErrors.unavailable("Memory service closed", { key: "common.error.unavailable" }); };
  const ledger = openMemoryLedger({ homeDirectory: ports.homeDirectory, storageOwner: ports.storageOwner });
  const store = async (): Promise<AgentMemoryCapability> => {
    assertBusiness();
    await ports.ready();
    assertBusiness();
    const memory = ports.agentHost.adapter(RUNTIME).memory;
    if (!memory) throw memoryErrors.off("Runtime does not support memory", { key: "common.error.invalid" });
    return memory;
  };
  const backend = prologueMemoryBackend(store);
  let known: readonly string[] = [];
  // What could not be read leaves the projects as they were known: the personal space then reads no more than it did.
  const refreshProjects = async () => { if (ports.projects) known = await ports.projects().catch(error => { hostLog.warn("memory", "projects_unread", error); return known; }); };
  const access = memoryReaderAccess(permissions, () => known);
  // A session's memory page and clear include what was learned from what the person said in it (the source names its Runtime session).
  const sourceSession = (ref: AgentMemorySourceRef) => readMemoryInputSource(ref)?.session_id;
  const cards = memoryCardsPort(ports.homeDirectory, permissions);
  const started = () => ports.agentHost.descriptors().some(runtime => runtime.runtime_id === RUNTIME);
  // Before the runtime is up no conversation goes on, and none is known to be of another.
  const answersTo = (id: string) => started() ? ports.agentHost.adapter(RUNTIME).collaboration?.boards?.handouts.answersTo(id) : undefined;
  const servicePorts = { backend, ledger, access, cards, startedAt: new Date().toISOString(), sourceSession, answersTo, ...(ports.projectTitle ? { projectTitle: ports.projectTitle } : {}),
    ...(ports.projectExists ? { projectExists: (id: string) => ports.projectExists!(id).catch(() => null) } : {}) };
  const projection = new MemoryService(servicePorts);
  const service = controlledMemoryService(servicePorts, control => prologueMemoryBackend(store, control),
    { beforeEffect: async () => assertBusiness(), assert_current: assertBusiness });
  const forCall = (context: ActionExecutionContext) => memoryCallService(context, servicePorts, control => prologueMemoryBackend(store, control), businessAlive,
    memoryEditCheck(permissions, context));
  /** A call in the personal space may read across to the projects there are now. */
  const reading = async (context: ActionExecutionContext) => { if ((context.project_id ?? PERSONAL_SPACE_PROJECT_ID) === PERSONAL_SPACE_PROJECT_ID) await refreshProjects(); return forCall(context); };
  const caller = memoryCaller;
  const { upkeepNow, learnLater, pluginLearning, removeAfter } = memoryBackgroundWork({ ports, service, servicePorts, store, businessAlive, assertBusiness, refreshProjects, shutdownSignal: shutdown.signal });
  /** Once 无痕 was on in a conversation, what its AI asks to keep says when the person said it, by their own messages there. */
  const dated = async (who: MemoryCaller, { text }: { text: string }): Promise<MemoryCaller> => {
    if (who.person || !who.session_id || service.keeps(who) || service.conversation(who.actor_id, who.session_id).incognito) return who;
    const adapter = ports.agentHost.adapter(RUNTIME);
    const heard: { text: string; occurred_at_ms: number }[] = [];
    // Here, and in what this conversation works for or was taken from. What a round merely opened with is nobody's message: a handover or another AI may repeat there what was said in 无痕.
    for (const session_id of new Set([who.session_id, ...(answersTo(who.session_id) ?? []).flat()])) {
      const runs = await adapter.readSession({ runtime_id: RUNTIME, session_id }).then(one => one.runs, error => { if (sessionGone(error)) return []; throw error; });
      const typed = memoryInputSnapshots(who.actor_id, await Promise.all(runs.map(run => adapter.read(run))));
      const carried = ports.assistantSources ? await ports.assistantSources.wordsFor(who.actor_id, session_id, runs.at(-1)?.run_id) : [];
      heard.push(...typed, ...carried);
    }
    const said_at = lastSaid(text, heard);
    return said_at ? { ...who, said_at } : who;
  };
  // Only words known to carry a provider's key: the store's code also stands for a changed retry and a damaged row, whose outcome is not known.
  const vendorKeyInWords = (error: unknown): never => {
    if (error instanceof ActionError && error.details?.outcome === "refused") throw memoryErrors.invalid(error.message, { key: "workbench.memory.refused.vendor-key" }, error.details);
    throw error;
  };
  const bindings: ActionHandlerBinding[] = [
    ...memorySettingHandlers(ledger, assertBusiness),
    bindActionHandler(memoryWorkEventsAction, async (input, context) => {
      const projectId = context.project_id!;
      assertBusiness();
      if (!started()) return memoryWorkEvents([], projectId, input);
      const result = await forCall(context).list(caller(context), { spaces: [projectId], states: ["active"] });
      return memoryWorkEvents(result.items, projectId, input);
    }),
    bindActionHandler(memoryLearningActions.enqueue, (input, context) => pluginLearning.enqueue(context, input)),
    bindActionHandler(memoryLearningActions.form, (input, context) => pluginLearning.form(context, input)),
    bindActionHandler(memoryActions.recall, async (input, context) => (await reading(context)).recall(caller(context), input, { beforeEffect: () => context.beforeEffect(), readMode: context.memory_read_mode ?? "task" })), // concurrent: it changes nothing
    bindActionHandler(memoryActions.page, (input, context) => forCall(context).page(caller(context), input)),
    bindActionHandler(memoryActions.list, async (input, context) => (await reading(context)).list(caller(context), input)),
    bindActionHandler(memoryActions.write, async (input, context) => { const call = forCall(context), who = await dated(caller(context), input); await context.beforeEffect(); return call.write(who, input); }),
    bindActionHandler(memoryActions.change, async (input, context) => { const call = forCall(context); await context.beforeEffect();
      return call.change(caller(context), input).catch(vendorKeyInWords); }),
    bindActionHandler(memoryActions.remove, async (input, context) => { const call = forCall(context); await context.beforeEffect();
      return call.change(caller(context), { ...input, action: "remove" }); }),
    bindActionHandler(memoryActions.erase, async (input, context) => { const call = forCall(context); await context.beforeEffect();
      return call.change(caller(context), { ...input, action: "erase" }); }),
    bindActionHandler(memoryActions.forget, async (input, context) => { const call = forCall(context); await context.beforeEffect();
      const forgetting = await call.forget(caller(context), input.memory_ids);
      removeAfter(forgetting.until);
      return forgetting; }),
    bindActionHandler(memoryActions.takeBack, async (input, context) => { const call = forCall(context); await context.beforeEffect(); return call.takeBack(caller(context), input.forget_id); }),
    bindActionHandler(memoryActions.history, (input, context) => forCall(context).history(caller(context), input.memory_id)),
    bindActionHandler(memoryActions.candidates, async (input, context) => ({ candidates: await forCall(context).candidates(caller(context), input) })),
    bindActionHandler(memoryActions.accept, async (input, context) => { const call = forCall(context); await context.beforeEffect();
      return call.accept(caller(context), input.candidate_id, input).catch(vendorKeyInWords); }),
    bindActionHandler(memoryActions.discard, async (input, context) => { const call = forCall(context); await context.beforeEffect();
      return call.discard(caller(context), input.candidate_id, input.expected_version); }),
    bindActionHandler(memoryActions.changes, async (input, context) => ({ changes: await forCall(context).changes(caller(context), input) })),
    bindActionHandler(memoryActions.undo, async (input, context) => { const call = forCall(context); await context.beforeEffect(); return call.undo(caller(context), input.change_id); }),
    bindActionHandler(memoryActions.prefs, (input, context) => forCall(context).prefs(caller(context), input.scope)),
    bindActionHandler(memoryActions.savePrefs, async (input, context) => { const call = forCall(context); await context.beforeEffect();
      return call.savePrefs(caller(context), input.scope, input.preset ?? input.prefs); }),
    bindActionHandler(memoryActions.readers, (input, context) => readMemoryReaders(permissions, readersSpace(input.scope, context.project_id), context)),
    bindActionHandler(memoryActions.saveReader, async (input, context) => {
      if (!isDirectPerson(context)) throw memoryErrors.forbidden("Only the person chooses who may use memories", { key: "workbench.memory.error.person-only" });
      const where = readersSpace(input.scope, context.project_id);
      await context.beforeEffect();
      return saveMemoryReader(permissions, context, where, input.reader, input.allowed);
    }),
    bindActionHandler(memoryActions.directory, (_input, context) => ({ sections: [{ rows: [...forCall(context).cards(caller(context)).map(({ category_id, name }) => ({ id: category_id, title: name, opens: "collection" as const })),
      { id: MEMORY_UNFILED, title: t.text("workbench.memory-page.unfiled"), opens: "collection" as const }] }], more: 0 })),
    bindActionHandler(memoryActions.cards, (_input, context) => ({ categories: forCall(context).cards(caller(context)) })),
    bindActionHandler(memoryActions.changeCards, async (input, context) => { const call = forCall(context); await context.beforeEffect(); return call.changeCards(caller(context), input).catch(vendorKeyInWords); }),
    bindActionHandler(memoryActions.cardReaders, (input, context) => ({ readers: readCardReaders(ports.homeDirectory, permissions, forCall(context).cards(caller(context)), input.card_id) })),
    bindActionHandler(memoryActions.saveCardReader, async (input, context) => {
      if (!isDirectPerson(context)) throw memoryErrors.forbidden("Only the person chooses who opens a card", { key: "workbench.memory.error.person-only" });
      const categories = forCall(context).cards(caller(context));
      await context.beforeEffect();
      await saveCardReader(permissions, context, categories, input);
      return { readers: readCardReaders(ports.homeDirectory, permissions, categories, input.card_id) };
    }),
    bindActionHandler(memoryActions.signal, async (input, context) => { const call = forCall(context); await context.beforeEffect(); return call.signal(caller(context), input); }),
    bindActionHandler(memoryActions.pairs, async (input, context) => ({ pairs: await forCall(context).pairs(caller(context), input) })),
    bindActionHandler(memoryActions.resolvePair, async (input, context) => { const call = forCall(context); await context.beforeEffect();
      return call.resolvePair(caller(context), input.pair_id, input.keep); }),
    bindActionHandler(memoryActions.upkeep, async (_input, context) => { if (!isDirectPerson(context)) throw memoryErrors.forbidden("Only the person can start memory upkeep", { key: "workbench.memory.error.person-only" }); const call = forCall(context); await context.beforeEffect(); return upkeepNow(call, context); }),
    bindActionHandler(memoryActions.batch, async (input, context) => { const call = forCall(context); await context.beforeEffect(); return call.changeBatch(caller(context), input); }),
    bindActionHandler(memoryActions.sessionClear, async (_input, context) => { const call = forCall(context); await context.beforeEffect(); return call.sessionClear.clear(caller(context)); }),
    bindActionHandler(memoryConversationSetAction, async (input, context) => {
      if (!isDirectPerson(context)) throw memoryErrors.forbidden("Only the person can change conversation incognito mode", { key: "workbench.memory.error.person-only" });
      const bound = context.memory_session;
      if (!bound) throw memoryErrors.forbidden("A bound conversation session is required", { key: "common.error.forbidden" });
      const call = forCall(context);
      await context.beforeEffect();
      bound.assertCurrent();
      return { conversation: call.saveConversation(caller(context), bound.session.session_id, { incognito: input.incognito, no_earlier: input.no_earlier === true }) };
    }),
    bindActionHandler(memoryActions.operations, (input, context) => forCall(context).listOperations(caller(context), input)),
    bindActionHandler(memoryActions.clear, async (input, context) => { const call = forCall(context); await context.beforeEffect(); return call.clear(caller(context), input.spaces); }),
    bindActionHandler(memoryActions.export, async (input, context) => ({ package: await forCall(context).exportPackage(caller(context), input.spaces) })),
    bindActionHandler(memoryActions.import, async (input, context) => { const call = forCall(context); await context.beforeEffect();
      return call.importPackage(caller(context), input.spaces, input.package).catch(vendorKeyInWords); }),
  ];
  const dispose = ports.localHost.actionRegistry().registerProvider({ provider: { provider_id: MEMORY_PROVIDER_ID, title: "记忆", title_text: { owner: "workbench", key: "workbench.provider.memory" }, kind: "system" },
    definitions: [memoryWorkEventsAction, memoryConversationSetAction, ...Object.values(memoryActions), ...Object.values(memorySettingActions), memoryLearningActions.enqueue, memoryLearningActions.form], handlers: bindings });
  const deletion = registerMemoryProjectDeletion({ ...ports, backend, ledger, alive: businessAlive });
  const host: MemoryHost = {
    service,
    bindSession: input => bindMemorySession({ ...input, localHost: ports.localHost, agentHost: ports.agentHost, assertBusiness,
      acceptedPlan: binding => !!input.operation_id && service.sessionClear.acceptedBinding(input.caller.actor_id, input.operation_id, binding) }),
    withExecution: (control, bindChangeTarget, editor) => {
      const edits = editor ? memoryEditBinding(memoryEditCheck(permissions, editor)) : undefined;
      return controlledMemoryService({ ...servicePorts, bindChangeTarget, ...(edits ? { bindEditTargets: edits.bindEditTargets } : {}) },
        current => prologueMemoryBackend(store, current), {
          beforeEffect: async () => { await control.beforeEffect(); edits?.check(); },
          assert_current: () => { assertBusiness(); control.assert_current(); edits?.check(); },
        });
    },
    checkAssistantSources: (caller, request) => assistantSources.check(caller, request),
    policy: {
      alive: businessAlive,
      authorizeSessionPurge: (caller, target) => service.sessionClear.authorizePurge(caller, target),
      forgettingPhase: () => service.forgettingPhase(),
      prefsIn: space => { const { scope, project_id } = switchesOf(space); return service.prefsFor(LOCAL_PERSON, scope, project_id); },
      bindableSpaces: (reader, automatic) => service.bindableSpaces(reader, automatic), lastKnown: id => service.lastKnown(id), cards: reader => service.cardsFor(reader),
      projectExists: projectId => ports.projectExists?.(projectId) ?? Promise.resolve(null),
      deletingProject: deletion.deletingProject,
    },
    caller,
    learnLater,
    refreshProjects,
    readerCards: categories => readReaderCards(ports.homeDirectory, permissions, categories),
    projectNames: async () => (await Promise.all((await ports.projects?.() ?? []).filter(id => id !== PERSONAL_SPACE_PROJECT_ID)
      .map(async project_id => ({ project_id, display_name: await ports.projectTitle?.(project_id) ?? "" })))).filter(one => one.display_name),
    characters: () => {
      try { return personRoles(ports.homeDirectory, LOCAL_PERSON); } catch (error) { hostLog.warn("memory", "characters_unread", error); return null; }
    },
    stopBusiness: () => {
      stopped = true;
      if (!shutdown.signal.aborted) {
        shutdown.abort(memoryErrors.unavailable("Memory service closed", { key: "common.error.unavailable" }));
      }
      dispose();
      deletion.dispose();
    },
    close: () => {
      host.stopBusiness();
      if (closed) return;
      ledger.close();
      closed = true;
      hosts.delete(ports.localHost);
    },
  };
  const assistantSources = memorySources(() => !businessAlive() ? undefined : {
    adapter: ports.agentHost.adapter(RUNTIME), policy: host.policy,
    sourceAllowed: (actor, refs) => service.sourceAllowed(actor, refs),
    sessionAllowed: async owner => owner.actor_id === LOCAL_PERSON && owner.plugin_id === ASSISTANT_PLUGIN_ID && owner.install_id === ASSISTANT_INSTALL_ID,
    ...(ports.assistantSources ? { assistantSourceWork: ports.assistantSources.sourceWork } : {}),
  });
  hosts.set(ports.localHost, { home: ports.homeDirectory, host, ...(ports.assistantSources ? { assistantSourceWork: ports.assistantSources.sourceWork } : {}), settleUses: receipt => {
    if (closed) throw memoryErrors.unavailable("Memory usage recorder closed", { key: "common.error.unavailable" });
    projection.settleUses(receipt);
  } });
  return host;
}

// --- Prologue runtime memory assembly ---

/**
 * Reads the installation owner without starting a stopped plugin or creating/upgrading a project database. Running is a partition instance's
 * state held in memory (batch 109-3): the Home install row never says so, so the owner counts only while the instance that runs it in that
 * project's partition reports it running.
 */
async function sourceSessionAllowed(owner: AgentSessionView["owner"], home: string, projectPath: (projectId: string) => Promise<string | undefined>): Promise<boolean> {
  if (owner.actor_id !== LOCAL_PERSON_ACTOR_ID) return false;
  if (owner.plugin_id === ASSISTANT_PLUGIN_ID) return owner.install_id === ASSISTANT_INSTALL_ID;
  if (!owner.plugin_id) return false;
  const path = await projectPath(owner.project_id);
  if (!path) return false;
  const platform = existingPartitionPluginHost(home)?.platform(owner.plugin_id, owner.project_id);
  const record = platform?.runtime.list().find(row => row.install_id === owner.install_id);
  return !!record && record.plugin_id === owner.plugin_id && record.state === "running";
}

/** One assembly of live permission, canonical sources and the existing Memory ledger's promotion owner. */
export function memoryRuntime(localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostPluginReach & HostProjects, home: string, adapter: () => AgentRuntimeAdapter,
  projectPath: (projectId: string) => Promise<string | undefined>): NonNullable<PrologueNodeAdapterOptions["memory"]> {
  const current = () => {
    const memory = memoryHostFor(localHost);
    if (!memory?.policy.alive()) throw memoryErrors.unavailable("Memory service is not running", { key: "workbench.settings-assistant.memory-not-ready-yet-look-again-shortly" });
    return memory;
  };
  return {
    ...memoryRuntimePolicy(() => memoryHostFor(localHost)?.policy, memoryExtractor(home), home, modelMemorySelection(home)),
    sources: memorySources(() => {
      const held = hosts.get(localHost);
      if (!held?.host.policy.alive()) return undefined;
      return { adapter: adapter(), policy: held.host.policy,
        sourceAllowed: (actor, refs) => held.host.service.sourceAllowed(actor, refs),
        sessionAllowed: owner => sourceSessionAllowed(owner, home, projectPath),
        ...(held.assistantSourceWork ? { assistantSourceWork: held.assistantSourceWork } : {}) };
    }),
    promotion: {
      policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION,
      decide: (caller, request) => current().service.promotion.decide(caller, request),
    },
  };
}

// --- HTTP routes (`/api/memory/*`) ---

function parseMemorySessionRoute(parts: string[], url: URL): { kind: string; id: string; pluginId?: string; providerId?: string; rest: string[] } {
  const providers = url.searchParams.getAll("memory_session_provider");
  if (providers.length > 1) throw memoryErrors.invalid("Duplicate session memory provider parameter", { key: "common.error.invalid" });
  const providerId = providers.length === 1 ? providers[0]! : undefined;
  if (parts[1] === "assistant") {
    if (parts.length < 3) throw memoryErrors.invalid("Missing session memory route", { key: "common.error.invalid" });
    if (providerId !== undefined) throw memoryErrors.invalid("Assistant session cannot specify a plugin provider", { key: "common.error.invalid" });
    return { kind: "assistant", id: parts[2]!, rest: parts.slice(3) };
  }
  if (parts.length < 4) throw memoryErrors.invalid("Plugin session requires scene, plugin and session IDs", { key: "common.error.invalid" });
  return { kind: parts[1]!, pluginId: parts[2]!, ...(providerId !== undefined ? { providerId } : {}), id: parts[3]!, rest: parts.slice(4) };
}

/**
 * `/api/memory/*` for the settings pages and the work panel: each call is the shared directory's `memory.*` action,
 * invoked with the local person's own context in this page's scope (the project page reaches that project's memories).
 */
export async function handleMemoryHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  ports: { localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostPluginReach & HostProjects; projectRef?: LocalHostProjectReference; assistantBinding?: AssistantMemoryBindingReader }): Promise<boolean> {
  const abort = new AbortController();
  let releaseSession: (() => void) | undefined;
  const disconnected = () => { if (!response.writableEnded) abort.abort(new ActionError("actions.cancelled", "Memory request cancelled", { text_key: "common.error.cancelled" })); };
  request.once("aborted", disconnected); response.once("close", disconnected);
  try { return await dispatchNativePluginJsonHttp(request, response, url, { prefix: "/api/memory", maxBodyBytes: 400_000,
    async handle({ method, pathname, body: rawBody }) { try {
      if (!memoryHostFor(ports.localHost)) throw memoryErrors.unavailable("Memory service is not ready", { key: "workbench.settings-assistant.memory-not-ready-yet-look-again-shortly" });
      let parts = pathname.slice("/api/memory/".length).split("/").map(decodeURIComponent);
      const { projectRef } = ports;
      const client = projectRef ? ports.localHost.actionClient(projectRef) : ports.localHost.homeActionClient();
      const { body, operation_id } = memoryCommandBody(rawBody);
      // N42: one person context serves this whole request, prepared when the route first really calls an action; a path this
      // door does not answer prepares none. The session entry below needs the base caller to bind, so it prepares it itself.
      // These two read the route as the door received it, before a session entry shortens `parts`.
      const explicitRecall = method === "POST" && parts.length === 1 && parts[0] === "recall";
      let pending: Promise<ActionCallContext> | undefined;
      const baseContext = () => pending ??= localWebActionContext(ports.localHost, projectRef, LOCAL_OWNER_PERMISSIONS, abort.signal).then(caller => ({ ...caller,
        ...(method === "POST" && operation_id ? { memory_operation_id: operation_id } : {}),
        ...(explicitRecall ? { memory_read_mode: "explicit" as const } : {}) }));
      let session: ActionCallContext["memory_session"];
      let sessionOwner: MemorySessionOwnerView | undefined;
      const context = async (): Promise<ActionCallContext> => {
        const caller = await baseContext();
        return session ? { ...caller, memory_session: session } : caller;
      };
      if (parts[0] === "sessions") {
        const named = parseMemorySessionRoute(parts, url), carrier = named.kind === "assistant" ? ports.assistantBinding?.(named.id).carried_by : undefined;
        const scene = carrier && projectRef ? pluginMemoryScene(carrier.plugin_id, undefined, projectRef.project_id) : undefined;
        const parsed: ReturnType<typeof parseMemorySessionRoute> = carrier && scene && isMemorySessionScene(scene) ? { kind: scene, pluginId: carrier.plugin_id, id: carrier.session_id, rest: named.rest } : named;
        parts = parsed.rest;
        if (!parts.length && method === "GET") parts = ["overview"];
        const reading = method === "GET" || parts[0] === "recall";
        const deleting = parts[0] === "clear" && parts.length === 1 || parts[0] === "change" && body.action === "remove";
        const held = await memoryHostFor(ports.localHost)!.bindSession({
          caller: await baseContext(), kind: parsed.kind, id: parsed.id,
          ...(parsed.pluginId !== undefined ? { pluginId: parsed.pluginId } : {}),
          ...(parsed.providerId !== undefined ? { providerId: parsed.providerId } : {}),
          projectRef,
          mode: reading ? "read" : deleting ? "delete" : "write",
          ...(deleting && parts[0] === "clear" && operation_id ? { operation_id } : {}),
          ...(ports.assistantBinding ? { assistantBinding: ports.assistantBinding } : {}),
        });
        session = held.context;
        sessionOwner = held.owner;
        releaseSession = held.dispose;
      }
      const call = async (definition: { capability_id: string }, input: unknown) =>
        client.invoke(await context(), { capability_id: definition.capability_id, provider_id: MEMORY_PROVIDER_ID }, input);
      const scope = (value: unknown) => value === "project" || value === "personal" ? value : undefined;
      /** What each settings page lists: the person's own (everywhere, or only in the personal space), or a project's. */
      const spacesOf = (page: "personal" | "project") => page === "project" && projectRef ? [projectRef.project_id] : [MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID];
      const preferenceView = (result: unknown) => {
        const setting = (result as SettingsValues).values[0];
        if (setting?.state !== "ok") throw memoryErrors.unavailable("Memory preference read returned no usable value", { key: "common.error.unavailable" });
        return { preference_setting: setting, prefs: decodePreferenceSetting(setting.value) };
      };
      const pageLabels = async (page: MemoryPageResponse) => ({ objects: await objectTitles(ports.localHost, projectRef,
        page.items.flatMap(item => item.applies.objects ?? []), await context()).catch(() => ({})) });
      if (method === "GET" && parts.length === 1 && parts[0] === "page") {
        const encoded = url.searchParams.get("input") ?? "{}";
        if (encoded.length > 70000) throw memoryErrors.invalid("Memory page query exceeds the input limit", { key: "workbench.memory.error.query-too-long" });
        let input: unknown;
        try { input = JSON.parse(encoded); } catch { throw memoryErrors.invalid("Memory page query is not JSON", { key: "common.error.invalid" }); }
        const page = await call(memoryActions.page, input) as MemoryPageResponse;
        return { status: 200, body: { ...page, labels: await pageLabels(page) } };
      }
      // Side sections retain their contracts; formal memories use the same bounded page as subsequent requests.
      if (method === "GET" && parts.length === 1 && parts[0] === "overview") {
        const wanted = scope(url.searchParams.get("scope")) ?? (projectRef ? "project" : "personal");
        // Counting reads every memory: only where the numbers themselves are asked for.
        const counting = url.searchParams.get("counts") === "1" ? call(memoryActions.list, { spaces: spacesOf(wanted) }).then(list => ({ counts: (list as MemoryListResponse).counts })) : undefined;
        const spaces = session ? undefined : spacesOf(wanted);
        const [page, prefs, readers, candidates, changes, counts] = await Promise.all([
          call(memoryActions.page, spaces ? { spaces } : {}), session ? call(memoryActions.prefs, { scope: wanted })
            : call(memorySettingActions.read, { keys: [MEMORY_SETTING_KEYS[wanted]] }).then(preferenceView),
          call(memoryActions.readers, { scope: wanted }),
          call(memoryActions.candidates, spaces ? { spaces } : {}).catch(error => {
            if (abort.signal.aborted) throw error;
            // The failed Action keeps its diagnostic; null means unread, never an empty candidate list.
            return { candidates: null };
          }), call(memoryActions.changes, { ...(spaces ? { spaces } : {}), limit: 30 }), counting,
        ]);
        return { status: 200, body: { scope: wanted, ...(page as object), project_id: wanted === "project" ? projectRef?.project_id : null, ...(prefs as object), readers, ...(candidates as object), ...(changes as object), ...counts, pairs: null,
          ...(sessionOwner ? { session_owner: sessionOwner } : {}),
          labels: await pageLabels(page as MemoryPageResponse), last_upkeep: memoryHostFor(ports.localHost)?.service.lastUpkeep(LOCAL_PERSON) ?? null } };
      }
      // The 「记忆」 page in one read, each part the person's own action.
      if (method === "GET" && parts.length === 1 && parts[0] === "board") {
        const host = memoryHostFor(ports.localHost)!, characters = host.characters(), [{ categories }, { items }, waiting, projects] = await Promise.all([
          call(memoryActions.cards, {}) as Promise<{ categories: MemoryBoard["categories"] }>, call(memoryActions.list, {}) as Promise<MemoryListResponse>,
          // The failed Action keeps its diagnostic; null means unread, never an empty list.
          (call(memoryActions.candidates, {}) as Promise<{ candidates: MemoryBoard["waiting"] }>).then(one => one.candidates, error => { if (abort.signal.aborted) throw error; return null; }),
          host.projectNames(),
        ]);
        return { status: 200, body: { categories, waiting, projects, characters, rows: items.map(item => ({ memory_id: item.memory_id, text: item.text, cards: item.cards, spaces: item.spaces, kind: item.kind,
          source: item.source, basis: item.basis, state: item.state, state_reason: item.state_reason, expires_at: item.expires_at, ...(item.check_first ? { check_first: true as const } : {}),
          character: item.character_id ? { id: item.character_id, title: item.character_title ?? "" } : null, said: item.evidence.find(one => one.kind === "said")?.text ?? null })) } satisfies MemoryBoard };
      }
      const readerCards = async () => memoryHostFor(ports.localHost)!.readerCards((await call(memoryActions.cards, {}) as { categories: MemoryCategory[] }).categories);
      if (method === "GET" && parts.length === 1 && parts[0] === "tidied") {
        const [{ changes }, { pairs }] = await Promise.all([call(memoryActions.changes, { limit: 30 }) as Promise<Pick<MemoryTidied, "changes">>, call(memoryActions.pairs, {}) as Promise<Pick<MemoryTidied, "pairs">>]);
        return { status: 200, body: { changes: changes.filter(one => one.by !== "person"), pairs, last_upkeep: memoryHostFor(ports.localHost)!.service.lastUpkeep(LOCAL_PERSON) } satisfies MemoryTidied };
      }
      // 「设置 › 记忆」: the switches of this scope, who may use memories and what of them each opens, and what a stop left half done. One
      // stopped before it was decided forgot nothing: those memories are all still there, and the person asks again if they want to.
      if (method === "GET" && parts.length === 1 && parts[0] === "choices") {
        const wanted = scope(url.searchParams.get("scope")) ?? (projectRef ? "project" : "personal");
        const [prefs, readers, who, unfinished] = await Promise.all([call(memorySettingActions.read, { keys: [MEMORY_SETTING_KEYS[wanted]] }).then(preferenceView),
          call(memoryActions.readers, { scope: wanted }) as Promise<MemoryReadersView>, readerCards(), call(memoryActions.operations, {}) as Promise<MemoryOperationsPage>]);
        return { status: 200, body: { ...prefs, readers, who, unfinished: unfinished.items.filter(one => one.forgetting !== "not-accepted").length } };
      }
      if (session && method === "GET" && parts.length === 1 && parts[0] === "round") {
        const host = memoryHostFor(ports.localHost)!, reader = sessionOwner!.plugin_id ?? "assistant", own: MemoryRound["own"] = [];
        for (let cursor: string | undefined, more = true; more;) {
          const page = await call(memoryActions.page, cursor ? { cursor } : {}) as MemoryPageResponse;
          own.push(...page.items.flatMap(({ memory_id, text, classification }) => classification?.lifecycle === "session" ? [{ memory_id, text }] : []));
          cursor = page.cursor; more = !page.exhausted && !!cursor;
        }
        const [who, noted] = await Promise.all([readerCards(), context().then(caller => host.service.sessionClear.noted(host.caller(caller)))]);
        return { status: 200, body: { used: host.service.usedInSession(session.session), noted, own, conversation: host.service.conversation(LOCAL_PERSON, session.session.session_id),
          reader: who.find(one => one.reader === reader) ?? { reader, name: sessionOwner!.title ?? reader, opens: [], closed: [] } } satisfies MemoryRound };
      }
      if (method === "GET" && parts.length === 2 && parts[0] === "items") {
        const item = (await call(memoryActions.list, {}) as MemoryListResponse).items.find(one => one.memory_id === parts[1]);
        if (!item) throw memoryErrors.not_found("Memory not found in the current scope", { key: "workbench.memory.error.not-found" });
        return { status: 200, body: { item } };
      }
      if (method === "GET" && parts.length === 1 && parts[0] === "card-readers") return { status: 200, body: await call(memoryActions.cardReaders, { card_id: url.searchParams.get("card") ?? "" }) };
      if (method === "GET" && parts.length === 3 && parts[0] === "items" && parts[2] === "history") return { status: 200, body: await call(memoryActions.history, { memory_id: parts[1] }) };
      if (method !== "POST") return null;
      // 无痕 for this conversation: the person's choice, beside what the conversation was given.
      if (session && parts.length === 1 && parts[0] === "conversation") {
        const { incognito, no_earlier } = body as Partial<MemoryConversation>;
        if (typeof incognito !== "boolean" || no_earlier !== undefined && typeof no_earlier !== "boolean") throw memoryErrors.invalid("Incognito is on or off", { key: "common.error.invalid" });
        return { status: 200, body: await call(memoryConversationSetAction, { incognito, ...(no_earlier !== undefined ? { no_earlier } : {}) }) };
      }
      if (session && parts.length === 1 && parts[0] === "clear") return { status: 200, body: await call(memoryActions.sessionClear, body) };
      if (parts.length === 1 && parts[0] === "recall") return { status: 200, body: await call(memoryActions.recall, body) };
      if (parts.length === 1 && parts[0] === "cards") return { status: 200, body: await call(memoryActions.changeCards, body) };
      if (parts.length === 1 && parts[0] === "card-readers") return { status: 200, body: await call(memoryActions.saveCardReader, body) };
      if (parts.length === 1 && parts[0] === "items") return { status: 200, body: await call(memoryActions.write, body) };
      // One page route for every change of a memory; deleting is its own action (`memory.remove`, destructive).
      if (parts.length === 1 && parts[0] === "change") return { status: 200, body: await call(body.action === "remove" ? memoryActions.remove : memoryActions.change, body) };
      if (parts.length === 1 && parts[0] === "prefs") {
        if (!("key" in body)) return { status: 200, body: await call(memoryActions.savePrefs, body) };
        if (session) throw memoryErrors.forbidden("Session routes cannot change memory preferences", { key: "workbench.memory.error.preferences-page" });
        return { status: 200, body: preferenceView(await call(memorySettingActions.write, body)) };
      }
      if (parts.length === 1 && parts[0] === "readers") {
        if (session) throw memoryErrors.forbidden("Session routes cannot change who may use memories", { key: "workbench.memory.error.preferences-page" });
        return { status: 200, body: { readers: await call(memoryActions.saveReader, body) } };
      }
      if (parts.length === 3 && parts[0] === "candidates" && parts[2] === "accept") return { status: 200, body: await call(memoryActions.accept, { candidate_id: parts[1], expected_version: body.expected_version, ...(typeof body.text === "string" && body.text.trim() ? { text: body.text } : {}) }) };
      if (parts.length === 3 && parts[0] === "candidates" && parts[2] === "discard") return { status: 200, body: await call(memoryActions.discard, { candidate_id: parts[1], expected_version: body.expected_version }) };
      if (parts.length === 3 && parts[0] === "changes" && parts[2] === "undo") return { status: 200, body: await call(memoryActions.undo, { change_id: parts[1] }) };
      if (parts.length === 1 && parts[0] === "erase") return { status: 200, body: await call(memoryActions.erase, { memory_id: body.memory_id, passage: body.passage }) };
      if (parts.length === 1 && parts[0] === "forget") return { status: 200, body: await call(memoryActions.forget, body) };
      if (parts.length === 3 && parts[0] === "forget" && parts[2] === "undo") return { status: 200, body: await call(memoryActions.takeBack, { forget_id: parts[1] }) };
      if (parts.length === 1 && parts[0] === "signals") return { status: 200, body: await call(memoryActions.signal, body) };
      if (parts.length === 3 && parts[0] === "pairs" && parts[2] === "resolve") return { status: 200, body: await call(memoryActions.resolvePair, { pair_id: parts[1], keep: body.keep }) };
      if (parts.length === 1 && parts[0] === "upkeep") return { status: 200, body: await call(memoryActions.upkeep, {}) };
      if (parts.length === 1 && parts[0] === "clear") {
        // Asked for without spaces it is everything in this page's scope (all spaces from Home, or this project and personal from a project page).
        const spaces = body.spaces ?? (projectRef
          ? [...new Set([projectRef.project_id, MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID])]
          : [...new Set([MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID, ...((await call(memoryActions.list, {})) as MemoryListResponse).items.flatMap(one => one.spaces),
            ...((await call(memoryActions.candidates, {})) as { candidates: MemoryCandidate[] }).candidates.flatMap(one => one.spaces)])]);
        return { status: 200, body: await call(memoryActions.clear, { ...body, spaces }) };
      }
      if (parts.length === 1 && parts[0] === "export") return { status: 200, body: await call(memoryActions.export, body) };
      if (parts.length === 1 && parts[0] === "import") return { status: 200, body: await call(memoryActions.import, body) };
      return null;
    } catch (error) {
      // Resolve Memory's workbench keys on the original refusal. The generic plugin route can only resolve shared keys.
      if (!(error instanceof ActionError)) throw error;
      return localizeActionErrorResponse(error);
    } },
  }); } finally { releaseSession?.(); request.off("aborted", disconnected); response.off("close", disconnected); }
}
