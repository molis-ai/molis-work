import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, bindActionHandler, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isDirectPerson, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AgentRunRef,
  AgentMemoryCapability, AgentMemoryExecutionControl, AgentMemorySourceRef,
  AgentMemoryUseReceipt, AgentRuntimeAdapter, AgentScheduledTask, AgentSessionView,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import {
  type MemoryNameGiven,
  MEMORY_PROVIDER_ID, MEMORY_UNFILED, memoryActions,
  type MemoryBoard, type MemoryCategory, type MemoryReaderCards,
} from "@molis-ai/molis-work-contracts/services/memory";
import { hostLog, outsideCaller } from "@molis-ai/molis-work-host-base";
import type { AgentHost, PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import {
  MEMORY_GATE_POLICY, MEMORY_GATE_VERSION,
  MemoryService, memoryErrors, memorySettingActions, memorySettingHandlers, openMemoryLedger, switchesOf,
  TAKE_BACK_MS, type MemoryCaller, type MemoryServicePorts, lastSaid, memoryInputSnapshots, readMemoryInputSource, type AssistantMemoryLearningRequest, type AssistantMemorySourcePort, tonight, type AssistantMemorySourceWork, createMemoryCalls, type MemoryCallsApi,
} from "@molis-ai/molis-work-service-memory";
import type { StorageOwner } from "@molis-ai/molis-work-storage";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { existingPartitionPluginHost } from "../partition-plugin-hosts.js";
import { personRoles } from "../character-runs.js";
import { runBackgroundWorkIn } from "../product-home.js";
import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostPluginReach, HostProjects } from "../project-host-ports.js";
import { memoryCardsPort, readCardReaders, readReaderCards, saveCardReader } from "./memory-cards.js";
import {
  controlledMemoryService, memoryCallService, memoryCaller,
  memoryEditBinding, memoryEditCheck, prologueMemoryBackend, registerMemoryProjectDeletion,
} from "./memory-effect.js";
import { bindHabits } from "./memory-habits.js";
import { dispatchMemoryHttp, memoryConversationSetAction, memoryConversationSkipAction, type MemoryHttpPorts } from "./memory-http.js";
import { conversationsChanged } from "../plugin-subagent-recovery.js";
import { accountFromQueuedWork, learnFromQueuedWork, pluginMemoryLearning, pluginOnIn } from "./memory-learning.js";
import { sessionGone } from "@molis-ai/molis-work-service-agent-host";
import { memoryWorkEvents, memoryWorkEventsAction, pluginMemoryScene } from "./memory-plugin-scene.js";
import { memoryReaderAccess, readersSpace, readMemoryReaders, saveMemoryReader } from "./memory-readers.js";
import { pluginCallLearning } from "./memory-calls.js";
import { memoryRuntimePolicy, memorySources, type MemoryRuntimePolicyOwner } from "./memory-runtime-policy.js";
import { bindMemorySession, type AssistantMemoryBindingReader } from "./memory-session-binding.js";
import { namesStanding } from "./names-given.js";
import { memoryExtractor, queueMemoryUpkeep, runMemoryUpkeepTask, runUpkeep } from "./memory-upkeep.js";

export { prologueMemoryBackend } from "./memory-effect.js";
export { memoryConversationSetAction, type MemoryConversationSetInput } from "./memory-http.js";

/**
 * Host wiring of the platform memory (specs/archive/memory-system §5.2): Prologue Memory of this Home's one runtime as the
 * store, the ledger in `<Home>/memory`, the `system.memory` actions in the shared directory, and `/api/memory/*` for
 * the settings pages and the work panel. The memory service itself is in horizontal/memory.
 */

/** This Home's person. Agents, plugins and external clients act on their behalf, so personal memories are theirs. */
const LOCAL_PERSON = LOCAL_PERSON_ACTOR_ID;
const RUNTIME = "prologue";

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
  /** A round of a plugin's conversation is over: what the person said in it is learned from, whichever plugin it is. */
  learnFromPluginRound(run: AgentRunRef): Promise<void>;
  /** Reads again which projects there are, before a Run or a call in the personal space binds what it may read across to. */
  refreshProjects(): Promise<void>;
  /** What of these the Assistant and each plugin with an AI opens (谁能用, 谁会翻). */
  readerCards(categories: readonly MemoryCategory[]): MemoryReaderCards[];
  /** The latest names that went by a memory, of things that still have them: in one project, or everywhere for the person's own pages. */
  namesOf(memoryId: string, projectId?: string, signal?: AbortSignal): Promise<MemoryNameGiven[]>;
  /** The projects a memory can be used in, by name. The personal space is a choice of its own. */
  projectNames(): Promise<MemoryBoard["projects"]>;
  /** The person's own Characters, for whom a memory can be kept; null when they cannot be read just now. */
  characters(): MemoryBoard["characters"];
  /** Reject new business while the original runtime drains its persisted usage. */
  stopBusiness(): void;
  close(): void;
}

/** R8: how long learning waits for the person's next message to reach a round. Making it ready can take minutes (a large file, a service that is slow to connect); what they said before it is learned after that. */
const NEXT_MESSAGE_MS = 10 * 60_000;
const hosts = new WeakMap<object, { home: string; host: MemoryHost; calls: MemoryCallsApi; settleUses(receipt: AgentMemoryUseReceipt): void; assistantSourceWork?: AssistantMemorySourceWork; messageTaken?: AssistantMemorySourcePort["messageTaken"] }>();

export function memoryHostFor(localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostPluginReach & HostProjects): MemoryHost | undefined {
  return hosts.get(localHost)?.host;
}

/** Those told which runtime conversation a plugin's learning has just ended in: a work of the Assistant's that the plugin carries shows what was kept there. */
const learned = new WeakMap<object, Set<(sessionId: string) => void>>();
export function onPluginLearned(localHost: object, listener: (sessionId: string) => void): () => void {
  const listeners = learned.get(localHost) ?? new Set();
  learned.set(localHost, listeners.add(listener));
  return () => { listeners.delete(listener); };
}

/** Whether what a round looked up is still this reader's to be given, asked before each of its model requests. */
export function assertMemories(localHost: Parameters<typeof memoryHostFor>[0], reader: Omit<MemoryCaller, "actor_id" | "work" | "person">, memoryIds: readonly string[]): void {
  memoryHostFor(localHost)?.service.assertStands({ actor_id: LOCAL_PERSON_ACTOR_ID, ...reader }, memoryIds);
}

/** A round of this conversation was handed these when it looked them up. Not kept, its next rounds only look them up again. */
export function openedMemories(localHost: Parameters<typeof memoryHostFor>[0], sessionId: string, memoryIds: readonly string[]): void {
  try { memoryHostFor(localHost)?.service.noteOpened(LOCAL_PERSON_ACTOR_ID, sessionId, memoryIds); }
  catch (error) { hostLog.warn("memory", "opened_unrecorded", error); }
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
  ports: MemoryHostPorts; service: MemoryService; servicePorts: MemoryServicePorts; calls: MemoryCallsApi;
  store(): Promise<AgentMemoryCapability>; businessAlive(): boolean; assertBusiness(): void; refreshProjects(): Promise<void>;
  shutdownSignal: AbortSignal;
}) {
  const { ports, service, servicePorts, calls, store, businessAlive, assertBusiness, shutdownSignal, refreshProjects } = input;
  const { ledger } = servicePorts;
  // Drawing out memories, and daily upkeep: tasks of the runtime's own durable queue (one runner for each kind).
  const LEARN_KIND = "memory.learn", UPKEEP_KIND = "memory.upkeep";
  let queueAttached = false;
  const person: MemoryCaller = { actor_id: LOCAL_PERSON, project_id: null, consumer: "ui", person: true };
  const endsWith = (signal?: AbortSignal) => signal ? AbortSignal.any([signal, shutdownSignal]) : shutdownSignal;
  const tidy = async (current: MemoryService, callContext?: Pick<ActionExecutionContext, "signal" | "beforeEffect">) => {
    const signal = endsWith(callContext?.signal);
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
      ...(callContext ? { asked: true as const } : {}),
      ...(ports.assistantSources ? { assistantSources: ports.assistantSources } : {}),
    });
  };
  let before: Promise<unknown> = Promise.resolve();
  /** One after the other, the nightly one too: side by side, two would sum up and file the same memories twice. Nothing else waits for it. */
  const upkeepNow = (current = service, callContext?: Parameters<typeof tidy>[1]): ReturnType<typeof tidy> => {
    // First what was not learned from when it was said: what comes of it is among what is tidied.
    const mine = before.then(() => callLearning.again(endsWith(callContext?.signal))).then(() => tidy(current, callContext));
    before = mine.catch(() => undefined);
    return mine;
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
      if (task.payload.source_kind === "plugin-run" || task.payload.source_kind === "plugin-conversation") {
        await pluginLearning.run(task);
        return;
      }
      const outcome = await (task.payload.source_kind === "matter" ? accountFromQueuedWork : learnFromQueuedWork)(task, { adapter: ports.agentHost.adapter(RUNTIME), service,
        ports: servicePorts, backend: control => prologueMemoryBackend(store, control),
        alive: businessAlive, ...(ports.projectExists ? { projectExists: ports.projectExists } : {}),
        ...(ports.assistantSources ? { assistantSources: ports.assistantSources } : {}) });
      logMemoryLearning(outcome);
      const { schedule } = ports.agentHost.adapter(RUNTIME), next = tonight(task.session_id, new Date());
      if (outcome.put_off && !schedule?.find(next.key)) await schedule?.enqueue({ ...next, session_id: task.session_id, kind: LEARN_KIND, payload: task.payload, max_attempts: 2 });
      if (outcome.learned.length) told.get(task.key)?.();
      told.delete(task.key);
    } catch (error) {
      told.get(task.key)?.();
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
    // The queue wakes for all its tasks inside the action or the page's request that put the last one up, and would speak for that.
    schedule.handle(LEARN_KIND, task => outsideCaller(() => runBackgroundWorkIn(ports.homeDirectory, () => runLearning(task))));
    schedule.handle(UPKEEP_KIND, task => outsideCaller(() => runMemoryUpkeepTask(() => runBackgroundWorkIn(ports.homeDirectory, () => upkeepNow()), () => scheduleUpkeep(new Date(), task.key),
      error => hostLog.warn("memory", "upkeep_not_queued", error))));
    queueAttached = true;
    void scheduleUpkeep(new Date()).catch(error => hostLog.warn("memory", "upkeep_not_queued", error));
  };
  const pluginLearning = pluginMemoryLearning({ homeDirectory: ports.homeDirectory, service, ports: servicePorts,
    adapter: () => ports.agentHost.adapter(RUNTIME), store, ready: ports.ready, alive: businessAlive, attachQueue,
    projectExists: ports.projectExists,
    // It is learned by now, and a page that could not be told does not have it done again.
    learned: (owner, session_id) => { for (const tell of [() => conversationsChanged(ports.homeDirectory, owner), ...[...learned.get(ports.localHost) ?? []].map(one => () => one(session_id))]) try { tell(); } catch (error) { hostLog.warn("memory", "learned_not_told", error); } },
    ...(ports.assistantSources ? { assistantSourceWork: ports.assistantSources.sourceWork } : {}) });
  const callLearning = pluginCallLearning({ homeDirectory: ports.homeDirectory, service, ports: servicePorts, calls, store, ready: ports.ready, refreshProjects, alive: businessAlive,
    inBackground: work => outsideCaller(() => runBackgroundWorkIn(ports.homeDirectory, work)), signal: shutdownSignal, projectExists: ports.projectExists });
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
  return { upkeepNow, pluginLearning, callLearning, removeAfter,
    learnLater: async (request: AssistantMemoryLearningRequest, noted?: () => void) => {
      assertBusiness();
      const assistantSources = ports.assistantSources;
      if (!assistantSources) throw memoryErrors.unavailable("Assistant memory source port is unavailable", { key: "common.error.unavailable" });
      await ports.ready();
      assertBusiness();
      const key = `memory-learn:${request.work_id}:${request.run_id}`, payload = { ...request };
      const task = { key, session_id: request.session_id, payload }, sources = await assistantSources.queuedSources(ports.agentHost.adapter(RUNTIME), task, () => !businessAlive(), NEXT_MESSAGE_MS);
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
      const { actor_id, work_id, session_id } = request, night = tonight(session_id, new Date());
      if (!schedule.find(night.key)) await schedule.enqueue({ ...night, session_id, kind: LEARN_KIND, payload: { source_kind: "matter", actor_id, work_id }, max_attempts: 2 });
    },
  };
}

/**
 * What an Agent run may read of memory, for Agent work (Coding, plugin Agents, scheduled runs), and the cards it may open: with
 * this Home's person and the run's project, under the Agent consumer's switch. Null when there is no memory host yet.
 */
export async function memoryForAgentRun(localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostPluginReach & HostProjects, input: { project_id: string | null; session_id: string; used_for: string; plugin_id?: string;
  memory_scene?: string; character?: { character_id: string; title: string } }): ReturnType<MemoryService["forRun"]> {
  const held = hosts.get(localHost);
  if (!held) return null;
  await held.host.refreshProjects();
  return held.host.service.forRun({ actor_id: LOCAL_PERSON, project_id: input.project_id, session_id: input.session_id, consumer: "agent", current_scene: pluginMemoryScene(input.plugin_id, input.memory_scene, input.project_id, held.home), ...(input.plugin_id ? { plugin_id: input.plugin_id } : {}), ...(input.character ? { character: { id: input.character.character_id, title: input.character.title } } : {}) },
    { used_for: input.used_for, ...(input.plugin_id ? { situation: { plugin_id: input.plugin_id } } : {}) }, error => hostLog.warn("memory", "cards_unread", error));
}

/** A learning pass, for `MOLIS_WORK_DEBUG=memory`: whether it ran and how many memories it kept, never what they say. */
export function logMemoryLearning(outcome: { ran: boolean; learned: readonly unknown[] }): void {
  hostLog.debug("memory", "learned", { ran: outcome.ran, learned: outcome.learned.length });
}

/** Once 无痕 was on in a conversation, or what was learned there was cleared, what its AI asks to keep says when the person said it, by their own messages there. */
async function datedCaller(
  ports: MemoryHostPorts,
  service: MemoryService,
  answersTo: (id: string) => readonly (readonly string[])[] | undefined,
  who: MemoryCaller,
  { text, said }: { readonly text: string; readonly said?: string },
): Promise<MemoryCaller> {
  const keeps = service.keeps(who);
  if (who.person || !who.session_id || keeps && !service.clearedSince(who, new Date(0).toISOString()) || service.conversation(who.actor_id, who.session_id).incognito) return who;
  const adapter = ports.agentHost.adapter(RUNTIME);
  const heard: { text: string; occurred_at_ms: number }[] = [];
  // Here, and in what this conversation works for or was taken from. What a round merely opened with is nobody's message: another AI may repeat there what was said in 无痕.
  for (const session_id of new Set([who.session_id, ...(answersTo(who.session_id) ?? []).flat()])) {
    const runs = await adapter.readSession({ runtime_id: RUNTIME, session_id }).then(one => one.runs, error => { if (sessionGone(error)) return []; throw error; });
    const typed = memoryInputSnapshots(who.actor_id, await Promise.all(runs.map(run => adapter.read(run))));
    const carried = ports.assistantSources ? await ports.assistantSources.wordsFor(who.actor_id, session_id, runs.at(-1)?.run_id) : [];
    heard.push(...typed, ...carried);
  }
  // After a clearing, what it keeps in other words goes by the message it was asked for in; where none is named, by the latest.
  const said_at = lastSaid(text, heard) ?? (keeps && heard.length ? (said === undefined ? undefined : lastSaid(said, heard)) ?? new Date(Math.max(...heard.map(one => one.occurred_at_ms))).toISOString() : undefined);
  return said_at ? { ...who, said_at } : who;
}

// Only words known to carry a provider's key: the store's code also stands for a changed retry and a damaged row, whose outcome is not known.
const vendorKeyInWords = (error: unknown): never => {
  if (error instanceof ActionError && error.details?.outcome === "refused") throw memoryErrors.invalid(error.message, { key: "workbench.memory.refused.vendor-key" }, error.details);
  throw error;
};

function memoryActionBindings(input: {
  ports: MemoryHostPorts;
  permissions: UnifiedPermissionService;
  ledger: ReturnType<typeof openMemoryLedger>;
  service: MemoryService;
  assertBusiness(): void;
  started(): boolean;
  forCall(context: ActionExecutionContext): MemoryService;
  reading(context: ActionExecutionContext): Promise<MemoryService>;
  answersTo(id: string): readonly (readonly string[])[] | undefined;
  upkeepNow: ReturnType<typeof memoryBackgroundWork>["upkeepNow"];
  removeAfter(until: string): void;
}): ActionHandlerBinding[] {
  const { ports, permissions, ledger, service, assertBusiness, started, forCall, reading, answersTo, upkeepNow, removeAfter } = input;
  const caller = memoryCaller;
  return [
    ...memorySettingHandlers(ledger, assertBusiness),
    bindActionHandler(memoryWorkEventsAction, async (params, context) => {
      const projectId = context.project_id!;
      assertBusiness();
      if (!started()) return memoryWorkEvents([], projectId, params);
      const result = await forCall(context).list(caller(context), { spaces: [projectId], states: ["active"] });
      return memoryWorkEvents(result.items, projectId, params);
    }),
    bindActionHandler(memoryActions.recall, async (params, context) => (await reading(context)).recall(caller(context), params, { beforeEffect: () => context.beforeEffect(), readMode: context.memory_read_mode ?? "task" })), // concurrent: it changes nothing
    bindActionHandler(memoryActions.page, (params, context) => forCall(context).page(caller(context), params)),
    bindActionHandler(memoryActions.list, async (params, context) => (await reading(context)).list(caller(context), params)),
    bindActionHandler(memoryActions.write, async (params, context) => { const call = forCall(context), who = await datedCaller(ports, service, answersTo, caller(context), params); await context.beforeEffect(); return call.write(who, params); }),
    bindActionHandler(memoryActions.change, async (params, context) => { const call = forCall(context); await context.beforeEffect();
      return call.change(caller(context), params).catch(vendorKeyInWords); }),
    bindActionHandler(memoryActions.remove, async (params, context) => { const call = forCall(context); await context.beforeEffect();
      return call.change(caller(context), { ...params, action: "remove" }); }),
    bindActionHandler(memoryActions.erase, async (params, context) => { const call = forCall(context); await context.beforeEffect();
      // However it ended, what it left to be done (the account beside it, one the person reworded) is seen to once its minute is over.
      try { return await call.change(caller(context), { ...params, action: "erase" }); } finally { removeAfter(new Date(Date.now() + TAKE_BACK_MS).toISOString()); } }),
    bindActionHandler(memoryActions.forget, async (params, context) => { const call = forCall(context); await context.beforeEffect();
      const forgetting = await call.forget(caller(context), params.memory_ids, params.taken_back);
      removeAfter(forgetting.until);
      return forgetting; }),
    bindActionHandler(memoryActions.takeBack, async (params, context) => { const call = forCall(context); await context.beforeEffect(); return call.takeBack(caller(context), params.forget_id); }),
    bindActionHandler(memoryActions.history, (params, context) => forCall(context).history(caller(context), params.memory_id)),
    bindActionHandler(memoryActions.candidates, async (params, context) => ({ candidates: await forCall(context).candidates(caller(context), params) })),
    bindActionHandler(memoryActions.accept, async (params, context) => { const call = forCall(context); await context.beforeEffect();
      return call.accept(caller(context), params.candidate_id, params).catch(vendorKeyInWords); }),
    bindActionHandler(memoryActions.discard, async (params, context) => { const call = forCall(context); await context.beforeEffect();
      return call.discard(caller(context), params.candidate_id, params.expected_version); }),
    bindActionHandler(memoryActions.firstWaiting, async (_params, context) => forCall(context).firstWaiting(caller(context))),
    bindActionHandler(memoryActions.changes, async (params, context) => ({ changes: await forCall(context).changes(caller(context), params) })),
    bindActionHandler(memoryActions.undo, async (params, context) => { const call = forCall(context); await context.beforeEffect(); return call.undo(caller(context), params.change_id); }),
    bindActionHandler(memoryActions.readers, (params, context) => readMemoryReaders(permissions, readersSpace(params.scope, context.project_id), context)),
    bindActionHandler(memoryActions.saveReader, async (params, context) => {
      if (!isDirectPerson(context)) throw memoryErrors.forbidden("Only the person chooses who may use memories", { key: "workbench.memory.error.person-only" });
      const where = readersSpace(params.scope, context.project_id);
      await context.beforeEffect();
      return saveMemoryReader(permissions, context, where, params.reader, params.allowed);
    }),
    bindActionHandler(memoryActions.directory, (_params, context) => ({ sections: [{ rows: [...forCall(context).cards(caller(context)).map(({ category_id, name }) => ({ id: category_id, title: name, opens: "collection" as const })),
      { id: MEMORY_UNFILED, title: t.text("workbench.memory-page.unfiled"), opens: "collection" as const }] }], more: 0 })),
    bindActionHandler(memoryActions.cards, (_params, context) => ({ categories: forCall(context).cards(caller(context)) })),
    bindActionHandler(memoryActions.changeCards, async (params, context) => { const call = forCall(context); await context.beforeEffect(); return call.changeCards(caller(context), params).catch(vendorKeyInWords); }),
    bindActionHandler(memoryActions.cardReaders, (params, context) => ({ readers: readCardReaders(ports.homeDirectory, permissions, forCall(context).cards(caller(context)), params.card_id) })),
    bindActionHandler(memoryActions.saveCardReader, async (params, context) => {
      if (!isDirectPerson(context)) throw memoryErrors.forbidden("Only the person chooses who opens a card", { key: "workbench.memory.error.person-only" });
      const categories = forCall(context).cards(caller(context));
      await context.beforeEffect();
      await saveCardReader(permissions, context, categories, params);
      return { readers: readCardReaders(ports.homeDirectory, permissions, categories, params.card_id) };
    }),
    bindActionHandler(memoryActions.signal, async (params, context) => { const call = forCall(context); await context.beforeEffect(); return call.signal(caller(context), params); }),
    bindActionHandler(memoryActions.pairs, async (params, context) => ({ pairs: await forCall(context).pairs(caller(context), params) })),
    bindActionHandler(memoryActions.resolvePair, async (params, context) => { const call = forCall(context); await context.beforeEffect();
      return call.resolvePair(caller(context), params.pair_id, params.keep); }),
    bindActionHandler(memoryActions.upkeep, async (_params, context) => { if (!isDirectPerson(context)) throw memoryErrors.forbidden("Only the person can start memory upkeep", { key: "workbench.memory.error.person-only" }); const call = forCall(context); await context.beforeEffect(); return upkeepNow(call, context); }),
    bindActionHandler(memoryActions.batch, async (params, context) => { const call = forCall(context); await context.beforeEffect(); return call.changeBatch(caller(context), params); }),
    bindActionHandler(memoryActions.sessionClear, async (_params, context) => { const call = forCall(context); await context.beforeEffect(); return call.sessionClear.clear(caller(context)); }),
    bindActionHandler(memoryConversationSetAction, async (params, context) => {
      if (!isDirectPerson(context)) throw memoryErrors.forbidden("Only the person can change conversation incognito mode", { key: "workbench.memory.error.person-only" });
      const bound = context.memory_session;
      if (!bound) throw memoryErrors.forbidden("A bound conversation session is required", { key: "common.error.forbidden" });
      const call = forCall(context);
      await context.beforeEffect();
      bound.assertCurrent();
      return { conversation: call.saveConversation(caller(context), bound.session.session_id, { incognito: params.incognito, no_earlier: params.no_earlier === true }) };
    }),
    bindActionHandler(memoryConversationSkipAction, async (params, context) => {
      if (!isDirectPerson(context)) throw memoryErrors.forbidden("Only the person chooses what is kept out of a conversation", { key: "workbench.memory.error.person-only" });
      const bound = context.memory_session;
      if (!bound) throw memoryErrors.forbidden("A bound conversation session is required", { key: "common.error.forbidden" });
      const call = forCall(context);
      await context.beforeEffect();
      bound.assertCurrent();
      return { skipped: call.skipInSession(caller(context), bound.session.session_id, params.memory_id, params.skip) };
    }),
    bindActionHandler(memoryActions.look, async (params, context) => { const call = forCall(context); await context.beforeEffect(); return call.look(caller(context), params.memory_ids); }),
    bindActionHandler(memoryActions.operations, (params, context) => forCall(context).listOperations(caller(context), params)),
    bindActionHandler(memoryActions.clear, async (params, context) => { const call = forCall(context); await context.beforeEffect(); return call.clear(caller(context), params.spaces); }),
    bindActionHandler(memoryActions.export, async (params, context) => ({ package: await forCall(context).exportPackage(caller(context), params.spaces) })),
    bindActionHandler(memoryActions.import, async (params, context) => { const call = forCall(context); await context.beforeEffect();
      return call.importPackage(caller(context), params.spaces, params.package).catch(vendorKeyInWords); }),
  ];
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
  const calls = createMemoryCalls(ledger);
  const { upkeepNow, learnLater, pluginLearning, callLearning, removeAfter } = memoryBackgroundWork({ ports, service, servicePorts, calls, store, businessAlive, assertBusiness, refreshProjects, shutdownSignal: shutdown.signal });
  const bindings = memoryActionBindings({ ports, permissions, ledger, service, assertBusiness, started, forCall, reading, answersTo, upkeepNow, removeAfter });
  const dispose = ports.localHost.actionRegistry().registerProvider({ provider: { provider_id: MEMORY_PROVIDER_ID, title: "记忆", title_text: { owner: "workbench", key: "workbench.provider.memory" }, kind: "system" },
    definitions: [memoryWorkEventsAction, memoryConversationSetAction, memoryConversationSkipAction, ...Object.values(memoryActions), ...Object.values(memorySettingActions)], handlers: bindings });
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
      forgettingPhase: () => service.forgettingPhase(), skipped: (actorId, sessionId) => service.skippedInSession(actorId, sessionId),
      prefsIn: space => { const { scope, project_id } = switchesOf(space); return service.prefsFor(LOCAL_PERSON, scope, project_id); },
      bindableSpaces: (reader, automatic) => service.bindableSpaces(reader, automatic), lastKnown: id => service.lastKnown(id), cards: reader => service.cardsFor(reader),
      projectExists: projectId => ports.projectExists?.(projectId) ?? Promise.resolve(null),
      deletingProject: deletion.deletingProject,
    },
    caller: memoryCaller,
    learnLater,
    learnFromPluginRound: pluginLearning.roundOver,
    refreshProjects,
    readerCards: categories => readReaderCards(ports.homeDirectory, permissions, categories),
    namesOf: (memoryId, projectId, signal) => namesStanding({ home: ports.homeDirectory, localHost: ports.localHost, ...(ports.assistantSources ? { assistantSources: ports.assistantSources } : {}) }, service.namesBy(LOCAL_PERSON, memoryId, projectId), signal),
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
      unbindHabits();
      callLearning.unbind();
      hosts.delete(ports.localHost);
    },
  };
  const assistantSources = memorySources(() => !businessAlive() ? undefined : {
    adapter: ports.agentHost.adapter(RUNTIME), policy: host.policy,
    sourceAllowed: (actor, refs) => service.sourceAllowed(actor, refs),
    sessionAllowed: async owner => owner.actor_id === LOCAL_PERSON && owner.plugin_id === ASSISTANT_PLUGIN_ID && owner.install_id === ASSISTANT_INSTALL_ID,
    ...(ports.assistantSources ? { assistantSourceWork: ports.assistantSources.sourceWork } : {}),
  });
  const unbindHabits = bindHabits({ home: ports.homeDirectory, localHost: ports.localHost, service, refreshProjects, ...(ports.assistantSources ? { assistantSources: ports.assistantSources } : {}) });
  hosts.set(ports.localHost, { home: ports.homeDirectory, host, calls, ...(ports.assistantSources ? { assistantSourceWork: ports.assistantSources.sourceWork, messageTaken: ports.assistantSources.messageTaken } : {}), settleUses: receipt => {
    if (closed) throw memoryErrors.unavailable("Memory usage recorder closed", { key: "common.error.unavailable" });
    projection.settleUses(receipt);
  } });
  return host;
}

// --- Prologue runtime memory assembly ---

/**
 * Reads the installation owner without starting a stopped plugin or creating/upgrading a project database. Running is a partition instance's
 * state held in memory (batch 109-3): the Home install row never says so, so the owner counts only while the instance that runs it in that
 * project's partition reports it running. Asleep, it counts while it is on in that project: the conversation is the runtime's, and the platform
 * learns from it without waking anything (decision 164).
 */
async function sourceSessionAllowed(owner: AgentSessionView["owner"], home: string, projectPath: (projectId: string) => Promise<string | undefined>): Promise<boolean> {
  if (owner.actor_id !== LOCAL_PERSON_ACTOR_ID) return false;
  if (owner.plugin_id === ASSISTANT_PLUGIN_ID) return owner.install_id === ASSISTANT_INSTALL_ID;
  if (!owner.plugin_id) return false;
  const path = await projectPath(owner.project_id);
  if (!path) return false;
  const platform = existingPartitionPluginHost(home)?.platform(owner.plugin_id, owner.project_id);
  if (!platform) return pluginOnIn(home, owner.project_id, owner.plugin_id);
  const record = platform.runtime.list().find(row => row.install_id === owner.install_id);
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
    ...memoryRuntimePolicy(() => memoryHostFor(localHost)?.policy, memoryExtractor(home, undefined, async (caller, signal) => {
      const held = hosts.get(localHost);
      if (caller.session_id) await held?.messageTaken?.(caller.actor_id, caller.session_id, () => signal.aborted || !held.host.policy.alive());
    }), home),
    sources: memorySources(() => {
      const held = hosts.get(localHost);
      if (!held?.host.policy.alive()) return undefined;
      return { adapter: adapter(), policy: held.host.policy,
        sourceAllowed: (actor, refs) => held.host.service.sourceAllowed(actor, refs),
        sessionAllowed: owner => sourceSessionAllowed(owner, home, projectPath), saidInCall: held.calls.read,
        ...(held.assistantSourceWork ? { assistantSourceWork: held.assistantSourceWork } : {}) };
    }),
    promotion: {
      policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION,
      decide: (caller, request) => current().service.promotion.decide(caller, request),
    },
  };
}

/**
 * `/api/memory/*` for the settings pages and the work panel: each call is the shared directory's `memory.*` action,
 * invoked with the local person's own context in this page's scope (the project page reaches that project's memories).
 */
export function handleMemoryHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: MemoryHttpPorts): Promise<boolean> {
  return dispatchMemoryHttp(request, response, url, ports, () => memoryHostFor(ports.localHost));
}
