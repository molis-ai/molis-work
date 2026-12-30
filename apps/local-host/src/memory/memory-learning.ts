import { isDeepStrictEqual } from "node:util";
import { isNonEmptyString } from "@molis-ai/molis-work-contracts/platform/json";
import { requireSynchronous, type ActionDefinition, type ActionExecutionContext, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AgentMemoryCapability, AgentMemoryExecutionControl, AgentMemoryFormationResult, AgentMemorySourceRef, AgentRuntimeAdapter, AgentScheduledTask, AgentSessionWriteObservation } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import {
  memoryLearningActions, type MemoryLearningOwnedSource,
  type MemoryLearningRequest as PluginMemoryLearningRequest, type MemoryLearningTaskRequest,
} from "@molis-ai/molis-work-contracts/services/memory";
import { currentPluginAction, currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { memoryErrors, type MemoryBackendPort, type MemoryCaller, type MemoryLearned, type MemoryService, type MemoryServicePorts, memoryInputSnapshots, readMemoryInputSource, saidAt, type AssistantMemorySourceWork, type AssistantMemorySourcePort, type MemoryLearningRequest } from "@molis-ai/molis-work-service-memory";
import { verifiedCaller } from "../plugin-callers.js";
import type { PluginPlatform } from "../plugin-platform.js";
import type { HostActionDirectory, HostPluginReach, HostProjects } from "../project-host-ports.js";
import { runningPluginPlatform } from "../project-plugin-state.js";
import { controlledMemoryService, prologueMemoryBackend } from "./memory-effect.js";


export interface MemoryLearningResult {
  ran: boolean;
  reason: string;
  learned: MemoryLearned[];
  formation?: AgentMemoryFormationResult;
  recording_error?: { code: string };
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

/** One conversation at night: what took several rounds of it, each kept as one account. The task names the conversation alone; its words are read now. */
export async function accountFromQueuedWork(task: Pick<AgentScheduledTask, "key" | "session_id" | "payload">, input: Parameters<typeof learnFromQueuedWork>[1] & {
  assistantSources?: Pick<AssistantMemorySourcePort, "sourceWork" | "conversationSources">;
}): Promise<MemoryLearningResult> {
  const nothing: MemoryLearningResult = { ran: false, reason: "The conversation cannot be learned from now; nothing was kept.", learned: [] }, sources = input.assistantSources, { actor_id, work_id } = task.payload;
  if (!sources || !isNonEmptyString(actor_id, 200) || !isNonEmptyString(work_id, 200)) return nothing;
  const read = await sources.conversationSources(input.adapter, { actor_id, work_id, session_id: task.session_id });
  if (!read) return nothing;
  const { rounds } = read, usable = () => input.service.matterMessages(read.caller, rounds), first = usable();
  if (!first.length) return nothing;
  const caller: MemoryCaller = { ...read.caller, said_at: saidAt(first), operation_id: task.key }, said = first.map(one => one.text), binding = formationSourceBinding(input.adapter, caller, undefined, sources.sourceWork);
  // A message forgotten, or its conversation made incognito, since this began ends it.
  const permitted = () => input.alive() && input.service.worthLearning(caller, said) && usable().length === first.length;
  const refused = () => memoryErrors.forbidden("Source input or learning permission changed before write", { key: "workbench.memory.error.learning-changed" });
  const stillWanted = async () => permitted() && !(caller.project_id && await input.projectExists?.(caller.project_id).catch(() => null) !== true) && await read.current() && permitted();
  try {
    if (!await stillWanted()) return nothing;
    const controlled = controlledMemoryService({ ...input.ports, bindFormationSources: binding.bind }, input.backend, {
      assert_current: () => { binding.assert_current(); if (!permitted() || sources.sourceWork(caller.actor_id, task.session_id)?.project_id !== caller.project_id) throw refused(); },
      beforeEffect: async () => { if (!await stillWanted()) throw refused(); },
    });
    const { learned, formation, recording_error } = await controlled.accountForMatters(caller, rounds);
    if (recording_error || !["completed", "skipped"].includes(formation.outcome)) throw memoryErrors.conflict("Memory formation was not fully recorded", { key: "workbench.memory.error.learning-incomplete" }, { formation, recording_error });
    return { ran: formation.extraction.calls > 0, reason: formation.extraction.calls ? "The conversation was looked at for what took several rounds." : "Nothing new to look at in this conversation.", learned, formation };
  } finally { binding.dispose(); }
}

/** Bind only the union selected by Memory; this is identity preparation, never an authorization snapshot. */
export function formationSourceBinding(adapter: AgentRuntimeAdapter, caller: MemoryCaller,
  ownedCheck?: (sources: readonly MemoryLearningOwnedSource[]) => void, assistantSourceWork?: AssistantMemorySourceWork) {
  let owned: readonly MemoryLearningOwnedSource[] = [], assistant: readonly { session_id: string; project_id: string | null }[] = [];
  const observations: AgentSessionWriteObservation[] = [], observed = new Set<string>();
  let closed = false;
  const assert_current = () => {
    if (closed) throw memoryErrors.forbidden("Memory formation call ended", { key: "common.error.forbidden" });
    for (const observation of observations) observation.assert_current();
    if (owned.length) {
      if (!ownedCheck) throw memoryErrors.forbidden("Source call does not own the plugin check", { key: "common.error.forbidden" });
      ownedCheck(owned);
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
    const nextOwned: MemoryLearningOwnedSource[] = [], nextAssistant: Array<{ session_id: string; project_id: string | null }> = [];
    for (const session_id of new Set(identities.map(identity => identity!.session_id))) {
      const canonical = await lifecycle.read({ session_id, runtime_id: adapter.descriptor.runtime_id });
      assert_current();
      if (canonical.view.state !== "active") throw memoryErrors.forbidden("Memory source session is archived", { key: "workbench.memory.error.session-archived" });
      const session = await adapter.readSessionStatus?.({ session_id, runtime_id: adapter.descriptor.runtime_id });
      if (!session || !isDeepStrictEqual(session.owner, canonical.owner) || session.owner.actor_id !== caller.actor_id || session.status.recovery) throw memoryErrors.forbidden("Cannot verify the formation session owner", { key: "common.error.forbidden" });
      if (session.owner.plugin_id === ASSISTANT_PLUGIN_ID) nextAssistant.push({ session_id, project_id: session.owner.project_id });
      else if (session.owner.plugin_id && session.owner.plugin_id === caller.plugin_id && session.owner.project_id === caller.project_id)
        nextOwned.push(...refs.filter((_, position) => identities[position]!.session_id === session_id).map(ref => Object.freeze({ ...ref, session_id })));
      else throw memoryErrors.forbidden("Formation source does not belong to the current owner", { key: "common.error.forbidden" });
    }
    owned = Object.freeze([...owned, ...nextOwned.filter(next => !owned.some(old => old.event_id === next.event_id && old.version === next.version && old.session_id === next.session_id))]);
    assistant = Object.freeze([...assistant, ...nextAssistant.filter(next => !assistant.some(old => old.session_id === next.session_id && old.project_id === next.project_id))]);
    assert_current();
  };
  return { bind, assert_current, dispose() { closed = true; for (const observation of observations) observation.dispose(); observations.length = 0; observed.clear(); } };
}

// --- Plugin-owned memory learning ---

type PluginLearningOwner = { actor_id: string; project_id: string; plugin_id: string; install_id: string; installation_generation: string };
interface PluginLearningPayload {
  source_kind: "plugin-run"; owner: PluginLearningOwner; owner_action: ExactActionReference;
  session_id: string; run_id: string; sources: AgentMemorySourceRef[];
}
interface PluginLearningPorts {
  localHost: HostActionDirectory & HostPluginReach & HostProjects; service: MemoryService; ports: MemoryServicePorts;
  adapter(): AgentRuntimeAdapter; store(): Promise<AgentMemoryCapability>; ready(): Promise<void>;
  alive(): boolean; attachQueue(): void; projectReference?(projectId: string): Promise<LocalHostProjectReference>;
  projectExists?(projectId: string): Promise<boolean | null>;
  assistantSourceWork?: AssistantMemorySourceWork;
}

const asObject = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const onlyKeys = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
const OWNER_KEYS = ["actor_id", "project_id", "plugin_id", "install_id", "installation_generation"];
const keyForPluginLearning = (payload: Pick<PluginLearningPayload, "owner" | "session_id" | "run_id">) =>
  "memory-learn:plugin:" + JSON.stringify([payload.owner.install_id, payload.owner.installation_generation, payload.session_id, payload.run_id]);
const isLearningRunCapabilityId = (value: unknown): value is string =>
  isNonEmptyString(value, 200) && (value === memoryLearningActions.run.capability_id || value.endsWith("." + memoryLearningActions.run.capability_id));

function isMemoryLearningRunAction(action: ActionDefinition): boolean {
  const base = memoryLearningActions.run;
  return isLearningRunCapabilityId(action.capability_id)
    && action.operation === base.operation
    && action.action.scope === base.action.scope
    && action.action.kind === base.action.kind
    && action.action.effect === base.action.effect
    && action.action.scheduling === base.action.scheduling
    && isDeepStrictEqual(action.action.audiences, base.action.audiences)
    && isDeepStrictEqual(action.action.permissions, base.action.permissions)
    && isDeepStrictEqual(action.action.input_schema, base.action.input_schema)
    && isDeepStrictEqual(action.action.output_schema, base.action.output_schema);
}

/** Read the new durable boundary strictly; no callback, recipe, text or authorization snapshot is stored here. */
function parsePluginLearningPayload(task: Pick<AgentScheduledTask, "key" | "session_id" | "payload">): PluginLearningPayload {
  const body = asObject(task.payload), owner = asObject(body?.owner), action = asObject(body?.owner_action);
  if (!body || !onlyKeys(body, ["source_kind", "owner", "owner_action", "session_id", "run_id", "sources"]) || body.source_kind !== "plugin-run"
    || !owner || !onlyKeys(owner, OWNER_KEYS) || !OWNER_KEYS.every(key => isNonEmptyString(owner[key], 200))
    || !action || !onlyKeys(action, ["capability_id", "provider_id"]) || !isLearningRunCapabilityId(action.capability_id) || !isNonEmptyString(action.provider_id, 200) || !isNonEmptyString(body.session_id, 200) || !isNonEmptyString(body.run_id, 200) || body.session_id !== task.session_id
    || !Array.isArray(body.sources) || !body.sources.length || body.sources.some(raw => {
      const ref = asObject(raw); return !ref || !onlyKeys(ref, ["event_id", "version"]) || typeof ref.event_id !== "string" || !ref.event_id || ref.event_id.length > 1000 || ref.version !== "1";
    })) throw memoryErrors.invalid("Invalid learning task source or installation reference", { key: "common.error.invalid" });
  const result: PluginLearningPayload = { source_kind: "plugin-run", owner: { actor_id: owner.actor_id as string, project_id: owner.project_id as string,
    plugin_id: owner.plugin_id as string, install_id: owner.install_id as string, installation_generation: owner.installation_generation as string },
    owner_action: { capability_id: action.capability_id, provider_id: action.provider_id }, session_id: body.session_id, run_id: body.run_id,
    sources: body.sources.map(raw => { const ref = raw as { event_id: string; version: string }; return { event_id: ref.event_id, version: ref.version }; }) };
  if (keyForPluginLearning(result) !== task.key || new Set(result.sources.map(source => source.event_id)).size !== result.sources.length)
    throw memoryErrors.invalid("Learning task operation identity mismatch", { key: "common.error.invalid" });
  return structuredClone(result);
}

const assertLearningAlive = (input: PluginLearningPorts) => {
  if (!input.alive()) throw memoryErrors.unavailable("Memory learning service closed", { key: "common.error.unavailable" });
};

async function pluginLearningPlatform(input: PluginLearningPorts, owner: Pick<PluginLearningOwner, "project_id" | "plugin_id">, activatePlugins = false): Promise<{ reference: LocalHostProjectReference; platform: PluginPlatform }> {
  assertLearningAlive(input);
  const reference = await input.projectReference?.(owner.project_id);
  if (!reference) throw memoryErrors.unavailable("Project source owner is not registered", { key: "common.error.unavailable" });
  const reaches = await input.localHost.projectPluginReach(owner.project_id);
  // Built-in plugins disabled on this project answer `false`; installed/third-party plugins are not in that map (`undefined`) and are verified by runtime records below.
  if (reaches(owner.plugin_id) === false) throw memoryErrors.forbidden("Source plugin is disabled in this project", { key: "workbench.memory.error.source-disabled" });
  // A queued run can be the first call after Host restart. Start the same project runtime directly;
  // an enqueue already comes from its running installation.
  const platform = await input.localHost.withProject(reference, runtime => runningPluginPlatform(runtime.store, owner.project_id, owner.plugin_id), { activatePlugins });
  assertLearningAlive(input);
  if (!platform) throw memoryErrors.unavailable("Project source owner is not ready", { key: "common.error.unavailable" });
  return { reference, platform };
}

async function pluginLearningOwner(input: PluginLearningPorts, context: ActionExecutionContext): Promise<{ owner: PluginLearningOwner; reference: ExactActionReference }> {
  verifiedCaller(context);
  const plugin = context.host_plugin, scope = currentPluginInvocation();
  if (context.audience !== "plugin" || !plugin || !plugin.project_id || !scope || scope.install_id !== plugin.install_id)
    throw memoryErrors.forbidden("Only the current source installation may start learning", { key: "common.error.forbidden" });
  const matches = (plugin.declaration.manifest.actions ?? []).filter(isMemoryLearningRunAction);
  if (matches.length !== 1) throw memoryErrors.unavailable("No unique learning owner for the source plugin", { key: "common.error.unavailable" });
  const definition = matches[0]!;
  const { reference, platform } = await pluginLearningPlatform(input, { project_id: plugin.project_id, plugin_id: plugin.plugin_id });
  const record = platform.runtime.list().find(row => row.install_id === plugin.install_id);
  if (!record || record.state !== "running" || record.plugin_id !== plugin.plugin_id || record.installation_generation !== scope.installation_generation)
    throw memoryErrors.forbidden("Source installation is no longer active", { key: "common.error.forbidden" });
  const own = input.localHost.inspectActionMetadata(context, reference).find(view => view.capability_id === definition.capability_id && view.provider.plugin_install_id === plugin.install_id);
  if (!own) throw memoryErrors.unavailable("Original learning action is no longer registered", { key: "common.error.unavailable" });
  return { owner: { actor_id: plugin.actor_id, project_id: plugin.project_id, plugin_id: plugin.plugin_id,
    install_id: plugin.install_id, installation_generation: record.installation_generation },
    reference: { capability_id: definition.capability_id, provider_id: own.provider.provider_id } };
}

async function pluginLearningOriginals(adapter: AgentRuntimeAdapter, payload: Pick<PluginLearningPayload, "owner" | "session_id" | "run_id">) {
  const { owner } = payload;
  const session = await adapter.readSessionStatus?.({ runtime_id: adapter.descriptor.runtime_id, session_id: payload.session_id });
  if (!session || session.status.recovery || session.owner.actor_id !== owner.actor_id || session.owner.project_id !== owner.project_id
    || session.owner.plugin_id !== owner.plugin_id || session.owner.install_id !== owner.install_id) return null;
  const run = await adapter.read({ session_id: payload.session_id, run_id: payload.run_id });
  if (run.phase !== "completed" || run.ref.session_id !== payload.session_id || run.ref.run_id !== payload.run_id
    || !run.memory_spaces || !run.memory_scene || run.memory_scene === "assistant") return null;
  // The words a round goes on from are the earlier round's, and are learned with that one. What the person says while it goes on is this one's.
  const { original_input: _earlier, ...later } = run;
  const sources = memoryInputSnapshots(owner.actor_id, [run.frozen.continued_from ? later : run]);
  if (!sources.length) return null;
  const caller: MemoryCaller = { actor_id: owner.actor_id, project_id: owner.project_id, plugin_id: owner.plugin_id, consumer: "agent",
    person: false, session_id: payload.session_id, said_at: saidAt(sources), current_scene: run.memory_scene, spaces: [...run.memory_spaces], purpose: "task",
    ...(run.frozen.character ? { character: { id: run.frozen.character.character_id, title: run.frozen.character.title } } : {}) };
  return { caller, sources, said: sources.map(source => source.text) };
}

function pluginLearningAuthority(input: PluginLearningPorts, context: ActionExecutionContext, owner: PluginLearningOwner) {
  return () => {
    assertLearningAlive(input); context.signal?.throwIfAborted(); verifiedCaller(context);
    context.host_plugin?.assertActive(); requireSynchronous(context.assert_authority_current?.());
    if (context.host_plugin?.install_id !== owner.install_id || context.host_plugin.plugin_id !== owner.plugin_id
      || context.actor_id !== owner.actor_id || context.project_id !== owner.project_id)
      throw memoryErrors.forbidden("Source call identity expired", { key: "common.error.forbidden" });
  };
}

function pluginLearningSourceCheck(context: ActionExecutionContext) {
  const check = context.assert_memory_sources_current;
  if (!check) throw memoryErrors.unavailable("Source owner lacks a synchronous check", { key: "common.error.unavailable" });
  return (refs: readonly MemoryLearningOwnedSource[]) => requireSynchronous(check(refs), "Memory source check must be synchronous");
}

export function pluginMemoryLearning(input: PluginLearningPorts) {
  const runningSchedule = () => {
    try { return input.adapter().schedule; }
    catch (error) {
      if ((error as { code?: unknown } | null)?.code === "agent.runtime_unknown") return undefined;
      throw error;
    }
  };
  const enqueue = async (context: ActionExecutionContext, request: PluginMemoryLearningRequest) => {
    const { owner, reference } = await pluginLearningOwner(input, context), assertCurrent = pluginLearningAuthority(input, context, owner), check = pluginLearningSourceCheck(context);
    await input.ready(); assertCurrent();
    const original = await pluginLearningOriginals(input.adapter(), { owner, ...request });
    if (!original || !input.service.worthLearning(original.caller, original.said)) return { outcome: "skipped" as const, task_key: null };
    const payload: PluginLearningPayload = { source_kind: "plugin-run", owner, owner_action: reference, ...request,
      sources: original.sources.map(({ event_id, version }) => ({ event_id, version })) };
    const key = keyForPluginLearning(payload), refs = original.sources.map(({ event_id, version }) => ({ event_id, version, session_id: request.session_id }));
    const current = () => { assertCurrent(); check(refs);
      if (!input.service.worthLearning(original.caller, original.said)) throw memoryErrors.off("Run or policy no longer allows memory formation", { key: "workbench.memory.error.learning-changed" }); };
    const beforeEffect = async () => {
      await context.beforeEffect();
      const next = await pluginLearningOriginals(input.adapter(), payload);
      if (!next || !isDeepStrictEqual(next, original) || await input.projectExists?.(owner.project_id) !== true)
        throw memoryErrors.forbidden("Original input, run or project changed", { key: "workbench.memory.error.learning-changed" });
      current();
    };
    await beforeEffect(); input.attachQueue();
    const schedule = input.adapter().schedule;
    if (!schedule) throw memoryErrors.unavailable("Memory learning queue is unavailable", { key: "common.error.unavailable" });
    const task = await schedule.enqueue({ key, session_id: request.session_id, kind: "memory.learn", payload: { ...payload }, due_at: new Date().toISOString(), max_attempts: 2 },
      { signal: context.signal, beforeCommit: async () => { await beforeEffect(); return current; } });
    return { outcome: "queued" as const, task_key: task.key };
  };
  const form = async (context: ActionExecutionContext, request: MemoryLearningTaskRequest) => {
    // With no Agent runtime here no learning task is running, so the caller is refused as for any task not in this run.
    const task = runningSchedule()?.find(request.task_key);
    if (!task || task.kind !== "memory.learn" || task.state !== "running") throw memoryErrors.forbidden("Learning task is not running here", { key: "common.error.forbidden" });
    const payload = parsePluginLearningPayload(task), { owner } = payload, scope = currentPluginAction();
    if (request.session_id !== payload.session_id || request.run_id !== payload.run_id || !scope || scope.install_id !== owner.install_id
      || scope.installation_generation !== owner.installation_generation
      || scope.definition.capability_id !== payload.owner_action.capability_id
      || !isMemoryLearningRunAction(scope.definition)) throw memoryErrors.forbidden("Formation requires the active source owner call", { key: "common.error.forbidden" });
    const assertCurrent = pluginLearningAuthority(input, context, owner), check = pluginLearningSourceCheck(context), original = await pluginLearningOriginals(input.adapter(), payload);
    if (!original || !isDeepStrictEqual(payload.sources, original.sources.map(({ event_id, version }) => ({ event_id, version }))))
      throw memoryErrors.forbidden("Original input for the learning task cannot be verified", { key: "workbench.memory.error.source-unavailable" });
    const binding = formationSourceBinding(input.adapter(), original.caller, check, input.assistantSourceWork);
    try {
      const current = () => {
        assertCurrent(); requireSynchronous(scope.caller.assert_authority_current?.());
        check(payload.sources.map(ref => ({ ...ref, session_id: payload.session_id }))); binding.assert_current();
        if (!input.service.worthLearning(original.caller, original.said)) throw memoryErrors.off("Run or policy no longer allows memory formation", { key: "workbench.memory.error.learning-changed" });
      };
      const control: AgentMemoryExecutionControl = { assert_current: current, beforeEffect: async () => {
        await context.beforeEffect();
        const next = await pluginLearningOriginals(input.adapter(), payload);
        if (!next || !isDeepStrictEqual(next, original) || await input.projectExists?.(owner.project_id) !== true)
          throw memoryErrors.forbidden("Original input, run or project changed", { key: "workbench.memory.error.learning-changed" });
        current();
      } };
      await control.beforeEffect();
      const service = controlledMemoryService({ ...input.ports, bindFormationSources: binding.bind }, ctl => prologueMemoryBackend(input.store, ctl), control);
      const result = await learnFromWork(service, { ...original, caller: { ...original.caller, operation_id: task.key, ...(context.signal ? { signal: context.signal } : {}) } });
      if (result.recording_error || result.formation && !["completed", "skipped"].includes(result.formation.outcome))
        throw memoryErrors.conflict("Memory formation was not fully recorded", { key: "workbench.memory.error.learning-incomplete" }, { formation: result.formation, recording_error: result.recording_error });
      current(); return { outcome: result.formation?.outcome === "completed" ? "completed" as const : "skipped" as const };
    } finally { binding.dispose(); }
  };
  const run = async (task: AgentScheduledTask) => {
    const payload = parsePluginLearningPayload(task), { platform } = await pluginLearningPlatform(input, payload.owner, true);
    const current = () => assertLearningAlive(input);
    await platform.invokeOwnedAction(payload.owner, payload.owner_action,
      { task_key: task.key, session_id: payload.session_id, run_id: payload.run_id }, { beforeEffect: async () => current(), assert_authority_current: current });
  };
  return { enqueue, form, run };
}
