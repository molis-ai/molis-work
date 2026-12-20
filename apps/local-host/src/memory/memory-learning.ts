import { isDeepStrictEqual } from "node:util";
import { memoryErrors, type MemoryBackendPort, type MemoryCaller, type MemoryLearned, type MemoryService } from "@molis-ai/molis-work-service-memory";
import type { AgentSessionWriteObservation, AgentMemoryExecutionControl, AgentMemorySourceRef, AgentMemoryFormationResult, AgentMemorySourceSnapshot, AgentRuntimeAdapter, AgentScheduledTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assistantMemorySources, assistantMemorySourceWork } from "../assistant/assistant-memory-sources.js";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryLearningOwnedSource } from "@molis-ai/molis-work-contracts/services/memory";
import { readMemoryInputSource } from "./memory-source-identity.js";
import { controlledMemoryService } from "./memory-effect.js";

export interface MemoryLearningRequest {
  caller: MemoryCaller;
  said: string[];
  sources?: readonly AgentMemorySourceSnapshot[];
}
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
  const result = await service.learnFromWork(request.caller, { said, ...(request.sources ? { sources: request.sources } : {}) });
  return { ran: result.formation.extraction.calls > 0,
    reason: result.formation.outcome === "completed" ? "Memory extraction completed." : result.formation.outcome === "skipped" ? "No memory signals were formed in this round." : "Memory formation did not fully complete; reconcile each item.",
    learned: result.learned, formation: result.formation, ...(result.recording_error ? { recording_error: result.recording_error } : {}) };
}

/** The existing queue's one learning invocation, with fresh owner checks through each actual SDK write. */
export async function learnFromQueuedWork(home: string, task: Pick<AgentScheduledTask, "key" | "session_id" | "payload">, input: {
  adapter: AgentRuntimeAdapter;
  service: MemoryService;
  ports: ConstructorParameters<typeof MemoryService>[0];
  backend(control: AgentMemoryExecutionControl): MemoryBackendPort;
  alive(): boolean;
  projectExists?(id: string): Promise<boolean | null>;
}): Promise<MemoryLearningResult> {
  const originals = await assistantMemorySources(home, input.adapter, task);
  if (!originals) return { ran: false, reason: "Original inputs are invalid or could not be verified; nothing was extracted.", learned: [] };
  const { caller, said } = originals.request;
  const binding = formationSourceBinding(home, input.adapter, caller);
  const assertCurrent = () => {
    binding.assert_current();
    if (!input.alive() || !input.service.worthLearning(caller, said) || !caller.session_id
      || assistantMemorySourceWork(home, caller.actor_id, caller.session_id)?.project_id !== caller.project_id)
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

/** Bind only the union selected by Memory; this is identity preparation, never an authorization snapshot. */
export function formationSourceBinding(home: string, adapter: AgentRuntimeAdapter, caller: MemoryCaller,
  ownedCheck?: (sources: readonly MemoryLearningOwnedSource[]) => void) {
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
    for (const source of assistant) if (assistantMemorySourceWork(home, caller.actor_id, source.session_id)?.project_id !== source.project_id)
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
      observations.push(lifecycle.observeWrites(added.map(session_id => ({ session_id, runtime_id: adapter.descriptor.runtime_id }))));
      for (const id of added) observed.add(id);
    }
    const nextOwned: MemoryLearningOwnedSource[] = [], nextAssistant: Array<{ session_id: string; project_id: string | null }> = [];
    for (const [position, ref] of refs.entries()) {
      const identity = identities[position]!;
      const canonical = await lifecycle.read({ session_id: identity.session_id, runtime_id: adapter.descriptor.runtime_id });
      assert_current();
      if (canonical.view.state !== "active") throw memoryErrors.forbidden("Memory source session is archived", { key: "workbench.memory.error.session-archived" });
      const session = await adapter.readSessionStatus?.({ session_id: identity.session_id, runtime_id: adapter.descriptor.runtime_id });
      if (!session || !isDeepStrictEqual(session.owner, canonical.owner) || session.owner.actor_id !== caller.actor_id || session.status.recovery) throw memoryErrors.forbidden("Cannot verify the formation session owner", { key: "common.error.forbidden" });
      if (session.owner.plugin_id === ASSISTANT_PLUGIN_ID) nextAssistant.push({ session_id: identity.session_id,
        project_id: session.owner.project_id });
      else if (session.owner.plugin_id && session.owner.plugin_id === caller.plugin_id && session.owner.project_id === caller.project_id)
        nextOwned.push(Object.freeze({ ...ref, session_id: identity.session_id }));
      else throw memoryErrors.forbidden("Formation source does not belong to the current owner", { key: "common.error.forbidden" });
    }
    owned = Object.freeze([...owned, ...nextOwned.filter(next => !owned.some(old => old.event_id === next.event_id && old.version === next.version && old.session_id === next.session_id))]);
    assistant = Object.freeze([...assistant, ...nextAssistant.filter(next => !assistant.some(old => old.session_id === next.session_id && old.project_id === next.project_id))]);
    assert_current();
  };
  return { bind, assert_current, dispose() { closed = true; for (const observation of observations) observation.dispose(); observations.length = 0; observed.clear(); } };
}
