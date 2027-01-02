import { isDeepStrictEqual } from "node:util";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { isNonEmptyString, isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { agentRoundOver, type AgentMemoryCapability, type AgentMemoryExecutionControl, type AgentMemoryFormationResult, type AgentMemorySourceRef, type AgentMemorySourceSnapshot, type AgentRunRef, type AgentRunView, type AgentRuntimeAdapter, type AgentScheduledTask, type AgentSessionWriteObservation } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { answered, memoryErrors, type MemoryBackendPort, type MemoryCaller, type MemoryLearned, type MemoryService, type MemoryServicePorts, memoryInputSnapshots, readMemoryInputSource, saidAt, type AssistantMemorySourceWork, type AssistantMemorySourcePort, type MatterRound, type MemoryLearningRequest, tonight, typedIn } from "@molis-ai/molis-work-service-memory";
import { effectivePluginManifests } from "../effective-plugin-manifests.js";
import { controlledMemoryService, prologueMemoryBackend } from "./memory-effect.js";


export interface MemoryLearningResult {
  ran: boolean;
  reason: string;
  learned: MemoryLearned[];
  formation?: AgentMemoryFormationResult;
  recording_error?: { code: string };
  /** The person allows no more questions to the model tonight: it is asked the next night. */
  put_off?: true;
}

/** The queue keeps its current owner checks; all automatic extraction and candidate writes go through SDK form. */
export async function learnFromWork(service: MemoryService, request: MemoryLearningRequest,
  stillWanted: () => Promise<boolean> = async () => true): Promise<MemoryLearningResult> {
  // Every original the caller gave is read whole (D-18): a window here would quietly make the oldest one not "their words".
  const said = request.said.map(text => text.trim()).filter(Boolean);
  if (!await stillWanted()) return { ran: false, reason: "Original inputs or learning permissions changed; nothing was saved.", learned: [] };
  const result = await service.learnFromWork(request.caller, { said, ...(request.sources ? { sources: request.sources } : {}), ...(request.earlier ? { earlier: request.earlier } : {}) });
  return { ran: result.formation.extraction.calls > 0,
    reason: result.formation.outcome === "completed" ? "Memory extraction completed." : result.formation.outcome === "skipped" ? "No memory signals were formed in this round." : "Memory formation did not fully complete; reconcile each item.",
    learned: result.learned, formation: result.formation, ...(result.recording_error ? { recording_error: result.recording_error } : {}) };
}

/** The existing queue's one learning invocation, with fresh owner checks through each actual SDK write. */
export async function learnFromQueuedWork(task: Pick<AgentScheduledTask, "key" | "session_id" | "payload">, input: {
  adapter: AgentRuntimeAdapter;
  service: MemoryService;
  ports: ConstructorParameters<typeof MemoryService>[0];
  backend(control: AgentMemoryExecutionControl): MemoryBackendPort;
  alive(): boolean;
  projectExists?(id: string): Promise<boolean | null>;
  assistantSources?: Pick<AssistantMemorySourcePort, "sourceWork" | "queuedSources">;
}): Promise<MemoryLearningResult> {
  const assistantSources = input.assistantSources;
  if (!assistantSources) return { ran: false, reason: "Original inputs are invalid or could not be verified; nothing was extracted.", learned: [] };
  const originals = await assistantSources.queuedSources(input.adapter, task, () => !input.alive());
  if (!originals) return { ran: false, reason: "Original inputs are invalid or could not be verified; nothing was extracted.", learned: [] };
  const { caller, said } = originals.request;
  const binding = formationSourceBinding(input.adapter, caller, undefined, assistantSources.sourceWork);
  const assertCurrent = () => {
    binding.assert_current();
    if (!input.alive() || !input.service.worthLearning(caller, said) || !caller.session_id
      || assistantSources.sourceWork(caller.actor_id, caller.session_id)?.project_id !== caller.project_id)
      throw memoryErrors.forbidden("Work or learning authorization expired", { key: "workbench.memory.error.learning-changed" });
  };
  const stillWanted = async () => {
    if (!input.alive() || !input.service.worthLearning(caller, said)) return false;
    if (caller.project_id && await input.projectExists?.(caller.project_id).catch(() => null) !== true) return false;
    return await originals.current() && input.alive() && input.service.worthLearning(caller, said);
  };
  try {
    if (!await stillWanted()) return { ran: false, reason: "Original inputs or learning permissions changed; nothing was extracted.", learned: [] };
    const controlled = controlledMemoryService({ ...input.ports, bindFormationSources: binding.bind }, input.backend, {
      assert_current: assertCurrent,
      beforeEffect: async () => { if (!await stillWanted()) throw memoryErrors.forbidden("Source input or learning permission changed before write", { key: "workbench.memory.error.learning-changed" }); },
    });
    const result = await learnFromWork(controlled, { ...originals.request, caller: { ...originals.request.caller, operation_id: task.key } }, stillWanted);
    if (result.recording_error || result.formation && !["completed", "skipped"].includes(result.formation.outcome))
      throw memoryErrors.conflict("Memory formation was not fully recorded", { key: "workbench.memory.error.learning-incomplete" }, { formation: result.formation, recording_error: result.recording_error });
    return result;
  } finally { binding.dispose(); }
}

/** All the person said in one conversation, read again from its owner. `current`: the conversation is still there and its owner's; each message a memory rests on is read once more by the runtime before it is written. */
interface ConversationRead { caller: MemoryCaller; rounds: MatterRound[]; current(): Promise<boolean> }

/**
 * One conversation at night: what took several rounds of it, each kept as one account. `owner` is what its source still has to allow, asked with
 * every write; a message forgotten, or the conversation made incognito, since this began ends it too.
 */
async function accountForConversation(task_key: string, { caller: reader, rounds, current }: ConversationRead, input: {
  service: MemoryService; ports: ConstructorParameters<typeof MemoryService>[0]; backend(control: AgentMemoryExecutionControl): MemoryBackendPort; signal?: AbortSignal;
  owner: { assert_current(): void; beforeEffect?(): Promise<void>; bind(caller: MemoryCaller): ReturnType<typeof formationSourceBinding> };
}): Promise<MemoryLearningResult> {
  const usable = () => input.service.matterMessages(reader, rounds), first = usable();
  if (!first.length) return NOTHING_TO_ACCOUNT;
  const caller: MemoryCaller = { ...reader, said_at: saidAt(first), operation_id: task_key, ...(input.signal ? { signal: input.signal } : {}) }, said = first.map(one => one.text), binding = input.owner.bind(caller);
  const assert_current = () => {
    binding.assert_current(); input.owner.assert_current();
    if (!input.service.worthLearning(caller, said) || usable().length !== first.length) throw memoryErrors.off("Source input or learning permission changed before write", { key: "workbench.memory.error.learning-changed" });
  };
  const beforeEffect = async () => {
    await input.owner.beforeEffect?.();
    if (!await current()) throw memoryErrors.forbidden("Source input changed before write", { key: "workbench.memory.error.learning-changed" });
    assert_current();
  };
  try {
    if (!input.service.worthLearning(caller, said)) return NOTHING_TO_ACCOUNT;
    await beforeEffect();
    const { learned, formation, recording_error, put_off } = await controlledMemoryService({ ...input.ports, bindFormationSources: binding.bind }, input.backend, { assert_current, beforeEffect }).accountForMatters(caller, rounds);
    // Answered, the model is not asked again tonight: one account of several that was refused costs only itself.
    if (recording_error || formation.outcome !== "skipped" && !answered(formation)) throw memoryErrors.conflict("Memory formation was not fully recorded", { key: "workbench.memory.error.learning-incomplete" }, { formation, recording_error });
    return { ran: formation.extraction.calls > 0, reason: formation.extraction.calls ? "The conversation was looked at for what took several rounds." : "Nothing new to look at in this conversation.", learned, formation, ...(put_off ? { put_off } : {}) };
  } finally { binding.dispose(); }
}
const NOTHING_TO_ACCOUNT: MemoryLearningResult = { ran: false, reason: "The conversation has nothing to learn from now; nothing was kept.", learned: [] };

/** The Assistant's: the task names the conversation alone, and its words are read now. */
export async function accountFromQueuedWork(task: Pick<AgentScheduledTask, "key" | "session_id" | "payload">, input: Omit<Parameters<typeof learnFromQueuedWork>[1], "assistantSources"> & {
  assistantSources?: Pick<AssistantMemorySourcePort, "sourceWork" | "conversationSources">;
}): Promise<MemoryLearningResult> {
  const sources = input.assistantSources, { actor_id, work_id } = task.payload;
  const read = sources && isNonEmptyString(actor_id, 200) && isNonEmptyString(work_id, 200) ? await sources.conversationSources(input.adapter, { actor_id, work_id, session_id: task.session_id }) : null;
  if (!sources || !read) return NOTHING_TO_ACCOUNT;
  const { project_id } = read.caller, gone = () => memoryErrors.forbidden("Work or learning authorization expired", { key: "workbench.memory.error.learning-changed" });
  return accountForConversation(task.key, read, { service: input.service, ports: input.ports, backend: input.backend, owner: {
    assert_current: () => { if (!input.alive() || sources.sourceWork(read.caller.actor_id, task.session_id)?.project_id !== project_id) throw gone(); },
    beforeEffect: async () => { if (project_id && await input.projectExists?.(project_id).catch(() => null) !== true) throw gone(); },
    bind: caller => formationSourceBinding(input.adapter, caller, undefined, sources.sourceWork) } });
}

/** Bind only the union selected by Memory; this is identity preparation, never an authorization snapshot. */
export function formationSourceBinding(adapter: AgentRuntimeAdapter, caller: MemoryCaller,
  pluginStands?: () => void, assistantSourceWork?: AssistantMemorySourceWork) {
  let owned = false, assistant: readonly { session_id: string; project_id: string | null }[] = [];
  const observations: AgentSessionWriteObservation[] = [], observed = new Set<string>();
  let closed = false;
  const assert_current = () => {
    if (closed) throw memoryErrors.forbidden("Memory formation call ended", { key: "common.error.forbidden" });
    for (const observation of observations) observation.assert_current();
    if (owned) {
      if (!pluginStands) throw memoryErrors.forbidden("Source call does not own the plugin check", { key: "common.error.forbidden" });
      pluginStands();
    }
    for (const source of assistant) if (!assistantSourceWork || assistantSourceWork(caller.actor_id, source.session_id)?.project_id !== source.project_id)
      throw memoryErrors.forbidden("Assistant source for memory formation expired", { key: "workbench.memory.error.source-unavailable" });
  };
  const bind = async (refs: readonly AgentMemorySourceRef[]) => {
    assert_current();
    const identities = refs.map(ref => readMemoryInputSource(ref));
    if (identities.some(identity => !identity || identity.actor_id !== caller.actor_id)) throw memoryErrors.forbidden("Memory formation source actor mismatch", { key: "common.error.forbidden" });
    const lifecycle = adapter.sessionLifecycle;
    if (!lifecycle?.observeWrites || !adapter.withEffect) throw memoryErrors.unavailable("Source session write observation is unavailable", { key: "common.error.unavailable" });
    const added = [...new Set(identities.map(identity => identity!.session_id))].filter(id => !observed.has(id));
    if (added.length) {
      observations.push(lifecycle.observeWrites(added.map(session_id => ({ session_id, runtime_id: adapter.descriptor.runtime_id })), { goes_on: true }));
      for (const id of added) observed.add(id);
    }
    let nextOwned = false;
    const nextAssistant: Array<{ session_id: string; project_id: string | null }> = [];
    for (const session_id of new Set(identities.map(identity => identity!.session_id))) {
      const canonical = await lifecycle.read({ session_id, runtime_id: adapter.descriptor.runtime_id });
      assert_current();
      if (canonical.view.state !== "active") throw memoryErrors.forbidden("Memory source session is archived", { key: "workbench.memory.error.session-archived" });
      const session = await adapter.readSessionStatus?.({ session_id, runtime_id: adapter.descriptor.runtime_id });
      if (!session || !isDeepStrictEqual(session.owner, canonical.owner) || session.owner.actor_id !== caller.actor_id || session.status.recovery) throw memoryErrors.forbidden("Cannot verify the formation session owner", { key: "common.error.forbidden" });
      if (session.owner.plugin_id === ASSISTANT_PLUGIN_ID) nextAssistant.push({ session_id, project_id: session.owner.project_id });
      else if (session.owner.plugin_id && session.owner.plugin_id === caller.plugin_id && session.owner.project_id === caller.project_id) nextOwned = true;
      else throw memoryErrors.forbidden("Formation source does not belong to the current owner", { key: "common.error.forbidden" });
    }
    owned ||= nextOwned;
    assistant = Object.freeze([...assistant, ...nextAssistant.filter(next => !assistant.some(old => old.session_id === next.session_id && old.project_id === next.project_id))]);
    assert_current();
  };
  return { bind, assert_current, dispose() { closed = true; for (const observation of observations) observation.dispose(); observations.length = 0; observed.clear(); } };
}

// --- What the person says to a plugin's AI ---

/**
 * Put up by the platform once a round of any plugin's conversation is over, and again for the whole conversation at night (decision 164): the plugin
 * declares nothing and is not asked. Only references are kept; whose conversation it is, and the person's words, are read from it each time.
 */
type PluginLearningPayload = { source_kind: "plugin-run"; session_id: string; run_id: string; sources: AgentMemorySourceRef[] } | { source_kind: "plugin-conversation"; session_id: string };
interface PluginOwner { actor_id: string; project_id: string; plugin_id: string }
interface PluginLearningPorts {
  homeDirectory?: string;
  service: MemoryService; ports: MemoryServicePorts;
  adapter(): AgentRuntimeAdapter; store(): Promise<AgentMemoryCapability>; ready(): Promise<void>;
  alive(): boolean; attachQueue(): void;
  projectExists?(projectId: string): Promise<boolean | null>;
  assistantSourceWork?: AssistantMemorySourceWork;
  /** It is over, with something kept or not: the plugin's pages read again what is said under the answer. */
  learned(owner: PluginOwner, session_id: string): void;
}

const onlyKeys = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
const keyForPluginRound = ({ session_id, run_id }: AgentRunRef) => "memory-learn:plugin:" + JSON.stringify([session_id, run_id]);

/** Read the durable task strictly; no text, recipe or authorization snapshot is stored here. */
function parsePluginLearningPayload(task: Pick<AgentScheduledTask, "key" | "session_id" | "payload">): PluginLearningPayload {
  const body: Record<string, unknown> = isRecord(task.payload) ? task.payload : {}, { session_id, run_id, sources } = body, refused = () => memoryErrors.invalid("Invalid learning task source", { key: "common.error.invalid" });
  if (!isNonEmptyString(session_id, 200) || session_id !== task.session_id) throw refused();
  if (body.source_kind === "plugin-conversation") {
    if (!onlyKeys(body, ["source_kind", "session_id"]) || !task.key.startsWith(`memory-matter:${session_id}:`)) throw refused();
    return { source_kind: "plugin-conversation", session_id };
  }
  if (body.source_kind !== "plugin-run" || !onlyKeys(body, ["source_kind", "session_id", "run_id", "sources"]) || !isNonEmptyString(run_id, 200) || keyForPluginRound({ session_id, run_id }) !== task.key
    || !Array.isArray(sources) || !sources.length || !sources.every(ref => isRecord(ref) && onlyKeys(ref, ["event_id", "version"]) && isNonEmptyString(ref.event_id, 1000) && ref.version === "1")
    || new Set(sources.map(ref => ref.event_id)).size !== sources.length) throw refused();
  return { source_kind: "plugin-run", session_id, run_id, sources: sources.map(({ event_id, version }) => ({ event_id, version })) };
}

/** What the person said in one round of a plugin's that came to its end, and who learns from it. The words a round goes on from are the earlier round's, and are learned with that one. */
function pluginRound(owner: PluginOwner, session_id: string, run: AgentRunView): { caller: MemoryCaller; sources: AgentMemorySourceSnapshot[] } | undefined {
  if (run.phase !== "completed" || run.ref.session_id !== session_id || !run.memory_spaces || !run.memory_scene || run.memory_scene === "assistant") return undefined;
  const { original_input: _earlier, ...later } = run, sources = memoryInputSnapshots(owner.actor_id, [run.frozen.continued_from ? later : run]);
  return !sources.length ? undefined : { sources, caller: { ...owner, consumer: "agent",
    person: false, session_id, said_at: saidAt(sources), current_scene: run.memory_scene, spaces: [...run.memory_spaces], purpose: "task",
    ...(run.frozen.character ? { character: { id: run.frozen.character.character_id, title: run.frozen.character.title } } : {}) } };
}

/** Installed and not turned off in that project, or for null in the personal space, whether or not it runs now. */
export const pluginOnIn = (home: string | undefined, project_id: string | null, plugin_id: string): boolean =>
  (project_id === null ? [null, PERSONAL_SPACE_PROJECT_ID] : [project_id]).some(id => effectivePluginManifests(id, home).some(manifest => manifest.plugin_uuid === plugin_id));

export function pluginMemoryLearning(input: PluginLearningPorts) {
  const changed = () => memoryErrors.forbidden("Original input, run or project changed", { key: "workbench.memory.error.learning-changed" });
  const pluginOn = ({ project_id, plugin_id }: PluginOwner) => pluginOnIn(input.homeDirectory, project_id, plugin_id);
  /** Whose conversation it is, while it may be learned from: it is there and not put away, its project is, and its plugin is on in that project. */
  const ownerOf = async (session_id: string): Promise<PluginOwner | undefined> => {
    const adapter = input.adapter(), ref = { runtime_id: adapter.descriptor.runtime_id, session_id }, session = await adapter.readSessionStatus?.(ref);
    if (!session || session.status.recovery) return undefined;
    const { actor_id, project_id, plugin_id } = session.owner;
    if (!actor_id || !project_id || !plugin_id || plugin_id === ASSISTANT_PLUGIN_ID || !pluginOn({ actor_id, project_id, plugin_id })
      || input.projectExists && await input.projectExists(project_id) !== true
      || await adapter.sessionLifecycle?.read(ref).then(one => one.view.state, () => undefined) !== "active") return undefined;
    return { actor_id, project_id, plugin_id };
  };
  const roundOf = async (ref: AgentRunRef) => {
    const owner = await ownerOf(ref.session_id), round = owner && pluginRound(owner, ref.session_id, await input.adapter().read(ref));
    return round ? { owner: owner!, ...round, said: round.sources.map(source => source.text) } : undefined;
  };
  const conversationOf = async (session_id: string): Promise<(ConversationRead & { owner: PluginOwner }) | undefined> => {
    const adapter = input.adapter(), owner = await ownerOf(session_id);
    if (!owner) return undefined;
    const rounds: MatterRound[] = [];
    let caller: MemoryCaller | undefined;
    for (const ref of (await adapter.readSession({ runtime_id: adapter.descriptor.runtime_id, session_id })).runs) {
      const run = await adapter.read(ref), round = pluginRound(owner, session_id, run), said = round ? [] : typedIn(owner.actor_id, [run]);
      if (round) { rounds.push({ run_id: ref.run_id, sources: round.sources }); caller = round.caller; }
      else if (said.length) rounds.push({ run_id: ref.run_id, sources: said, unfinished: true });
    }
    return caller && { owner, caller, rounds, current: async () => isDeepStrictEqual(await ownerOf(session_id), owner) };
  };
  /** Asked with every write: the service runs, and the plugin is still on there. */
  const standing = (owner: PluginOwner) => () => {
    if (!input.alive()) throw memoryErrors.unavailable("Memory learning service closed", { key: "common.error.unavailable" });
    if (!pluginOn(owner)) throw memoryErrors.forbidden("Source plugin is disabled in this project", { key: "workbench.memory.error.source-disabled" });
  };
  const queue = () => {
    const { schedule } = input.adapter();
    if (!schedule) throw memoryErrors.unavailable("Memory learning queue is unavailable", { key: "common.error.unavailable" });
    return schedule;
  };
  const again = async (session_id: string) => {
    const next = tonight(session_id, new Date()), payload: PluginLearningPayload = { source_kind: "plugin-conversation", session_id };
    if (!queue().find(next.key)) await queue().enqueue({ ...next, session_id, kind: "memory.learn", payload: { ...payload }, max_attempts: 2 });
  };
  /** A round came to its end: what the person said in it is put up to be learned from, and the whole conversation for the night. */
  const roundOver = async (ref: AgentRunRef): Promise<void> => {
    await input.ready();
    // Told as the runtime lets the round go, a moment before its record says so.
    await new Promise<void>(resolve => { const stop = input.adapter().observe(ref, view => { if (agentRoundOver(view)) { queueMicrotask(() => stop()); resolve(); } }); });
    const round = await roundOf(ref);
    if (!round || !input.service.worthLearning(round.caller, round.said)) return;
    input.attachQueue();
    const current = () => { standing(round.owner)(); if (!input.service.worthLearning(round.caller, round.said)) throw changed(); };
    const payload: PluginLearningPayload = { source_kind: "plugin-run", ...ref, sources: round.sources.map(({ event_id, version }) => ({ event_id, version })) };
    const binding = formationSourceBinding(input.adapter(), round.caller, standing(round.owner), input.assistantSourceWork), asIs = () => { binding.assert_current(); current(); };
    try {
      await queue().enqueue({ key: keyForPluginRound(ref), session_id: ref.session_id, kind: "memory.learn", payload: { ...payload }, due_at: new Date().toISOString(), max_attempts: 2 },
        // Put away while this waits to be written, it is not written.
        { beforeCommit: async () => { await binding.bind(payload.sources); if (!isDeepStrictEqual(await roundOf(ref), round)) throw changed(); asIs(); return asIs; } });
    } finally { binding.dispose(); }
    await again(ref.session_id);
  };
  const learnRound = async (task: AgentScheduledTask, payload: Extract<PluginLearningPayload, { source_kind: "plugin-run" }>): Promise<PluginOwner | undefined> => {
    const ref = { session_id: payload.session_id, run_id: payload.run_id }, original = await roundOf(ref);
    if (!original) return undefined;
    if (!isDeepStrictEqual(payload.sources, original.sources.map(({ event_id, version }) => ({ event_id, version }))))
      throw memoryErrors.forbidden("Original input for the learning task cannot be verified", { key: "workbench.memory.error.source-unavailable" });
    const { owner, caller, sources, said } = original, binding = formationSourceBinding(input.adapter(), caller, standing(owner), input.assistantSourceWork);
    try {
      const assert_current = () => { standing(owner)(); binding.assert_current(); if (!input.service.worthLearning(caller, said)) throw memoryErrors.off("Run or policy no longer allows memory formation", { key: "workbench.memory.error.learning-changed" }); };
      if (!input.service.worthLearning(caller, said)) return undefined;
      const beforeEffect = async () => { if (!isDeepStrictEqual(await roundOf(ref), original)) throw changed(); assert_current(); };
      await beforeEffect();
      const service = controlledMemoryService({ ...input.ports, bindFormationSources: binding.bind }, control => prologueMemoryBackend(input.store, control), { assert_current, beforeEffect });
      const result = await learnFromWork(service, { caller: { ...caller, operation_id: task.key }, said, sources });
      if (result.recording_error || result.formation && !["completed", "skipped"].includes(result.formation.outcome))
        throw memoryErrors.conflict("Memory formation was not fully recorded", { key: "workbench.memory.error.learning-incomplete" }, { formation: result.formation, recording_error: result.recording_error });
    } finally { binding.dispose(); }
    return owner;
  };
  /** The same at night for the whole conversation. Asleep, its project stays so: what was said is in the conversation's own record. */
  const learnConversation = async (task: AgentScheduledTask, { session_id }: PluginLearningPayload): Promise<PluginOwner | undefined> => {
    const read = await conversationOf(session_id), eligible = read && input.service.accountEligibility(read.caller, read.rounds);
    if (!read || eligible === "skip") return undefined;
    if (eligible === "put_off") { await again(session_id); return undefined; }
    const { owner } = read, { put_off } = await accountForConversation(task.key, read, { service: input.service, ports: input.ports, backend: control => prologueMemoryBackend(input.store, control), owner: {
      assert_current: standing(owner), bind: caller => formationSourceBinding(input.adapter(), caller, standing(owner), input.assistantSourceWork) } });
    if (put_off) await again(session_id);
    return owner;
  };
  const run = async (task: AgentScheduledTask) => {
    const payload = parsePluginLearningPayload(task);
    let owner: PluginOwner | undefined;
    // Told however it ended, since one part of a long round can be kept where another failed: a page only reads again.
    try { owner = payload.source_kind === "plugin-run" ? await learnRound(task, payload) : await learnConversation(task, payload); }
    catch (error) { owner = await ownerOf(payload.session_id).catch(() => undefined); throw error; }
    finally { if (owner) input.learned(owner, payload.session_id); }
  };
  return { roundOver, run };
}
