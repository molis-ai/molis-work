import { memoryStorePlace, type AgentMemoryTools, type AgentMemoryExecutionControl, type AgentMemorySourceSnapshot, type AgentMemoryRecallFact, type AgentRuntimeAdapter, type AgentRunView, type AgentScheduledTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { findSubjectReader, ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { type AssistantMemory, type AssistantMemoryCandidate, type AssistantContextSnapshot, type AssistantMemoryChange, type AssistantRound, type AssistantRoundMemory, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { setTimeout } from "node:timers/promises";
import { assistantRoundsIn, type AssistantStore, type StoredWork, ASSISTANT_STORE_NAME, assistantWorkCarriedIn, assistantWorkForSession, assistantWorkIn, onAssistantWorkHoldChange } from "./assistant-store.js";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import { assistantActionContext } from "./assistant-round-actions.js";
import type { MemoryConversationState } from "@molis-ai/molis-work-service-memory";
import { MEMORY_EVERYWHERE, memoryLine, memoryUsedIn, type MemoryConversation, type MemoryItem, type MemoryCandidate } from "@molis-ai/molis-work-contracts/services/memory";
import { type AssistantConversationRef, type MatterRound, typedIn, type MemoryCaller, type MemoryService, formationAllowed, memoryDuplicateState, memoryErrors, spaceOf, switchesOf, theirMessage, usedIn, type MemoryServicePorts, lastSaid, memoryInputSnapshots, memoryInputSource, saidAt, type AssistantMemoryLearningRequest, type AssistantMemorySourcePort, type MemoryLearningRequest, type AssistantMemorySourceRef } from "@molis-ai/molis-work-service-memory";
import { hostLog, repeatingFailure } from "@molis-ai/molis-work-host-base";
import { hasExternalSessionContext } from "./assistant-external-sessions.js";
import type { AssistantContinuations } from "./assistant-continuations.js";
import type { AssistantDelegations } from "./assistant-delegation.js";
import { answersPlugin } from "./assistant-hosted.js";
import { carriedIn, rememberingOf } from "./assistant-remembering.js";
import { workPartition, type AssistantServicePorts } from "./assistant-service-shared.js";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { openReadOnlyHomeSqlite } from "@molis-ai/molis-work-storage";
import { sessionGone, PROLOGUE_APP_ID } from "@molis-ai/molis-work-service-agent-host";
import { typedMemorySources, memorySourceIdentity } from "./assistant-inputs.js";

export type AssistantMemoryBridgeLinks = Pick<AssistantWorkReads, "assistantPart"> & { continuations: Pick<AssistantContinuations, "currentInput">; delegations: Pick<AssistantDelegations, "parentOf"> };

/**
 * The Assistant's side of the platform memory: the person's memories and suggestions, the round's memory tools and
 * recall, and what each round was given (specs/archive/memory-system). Only its ports reach the Host; the other
 * collaborators come through `link`.
 */
export class AssistantMemoryBridge {
  constructor(private readonly store: Pick<AssistantStore, "get" | "rounds" | "update">, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly chosenMemory: Map<string, Awaited<ReturnType<MemoryService["forRun"]>>>, private readonly memorySourceWithdrawals: Set<(eventId: string) => void>, private readonly link: AssistantMemoryBridgeLinks) {}
  /** The works whose memory could not be read for the round being prepared: not the same as memory being off. */
  private readonly unread = new Set<string>();
  private readonly candidateReads = repeatingFailure("assistant", "memory_candidates_unavailable");

  /** The platform memory (specs/archive/memory-system): the Assistant reads and writes it like every other consumer. */
  private memory(): MemoryService {
    const memory = this.ports.memory?.();
    if (!memory) throw assistantErrors.unsupported("Memory service missing", { key: "common.error.invalid" });
    return memory;
  }

  /** The Assistant acting for the person in one work (or the person themselves, for the settings and the panel). */
  private memoryCaller(work: StoredWork | null, projectId: string | null, person = false): MemoryCaller {
    return { actor_id: this.actorId, project_id: work ? workPartition(work) : projectId, consumer: "assistant",
      ...(work ? { work: workNamed(work) } : {}), ...(person ? { person: true } : {}),
      // Its conversation, which the person may have kept out of their memory (无痕).
      ...(work?.session_id ? { session_id: work.session_id } : {}),
      // The Character carrying this work: its own memories come along, and only in its work.
      ...(work?.character ? { character: { id: work.character.character_id, title: work.character.title } } : {}) };
  }

  /** Where the memories this page shows are used: everywhere, in the personal space and, given a project, there. */
  private shownOn(projectId: string | null): string[] { return [MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID, ...projectId ? [projectId] : []]; }

  /** A change asked for on this page reaches only what the page shows: one used in other projects alone is not found from here. */
  async assertShown(memoryId: string, projectId: string | null): Promise<void> {
    const { items } = await this.memory().list(this.memoryCaller(null, null, true)), item = items.find(one => one.memory_id === memoryId);
    if (item && !usedIn(item.spaces, this.shownOn(projectId))) throw memoryErrors.not_found("Memory not found in the current scope", { key: "workbench.memory.error.not-found" });
  }

  /** The person's own memories and, given a project, that project's. Disabled ones are listed as such. */
  async memories(projectId: string | null = null): Promise<AssistantMemory[]> {
    const { items } = await this.memory().list(this.memoryCaller(null, projectId, true), { spaces: this.shownOn(projectId) });
    const own = (item: MemoryItem) => item.spaces.every(space => switchesOf(space).scope === "personal") ? 0 : 1;
    return items.sort((a, b) => own(a) - own(b) || (a.created_at === null ? b.created_at === null ? 0 : 1 : b.created_at === null ? -1 : a.created_at.localeCompare(b.created_at)))
      .map(item => ({ memory_id: item.memory_id, version: item.version, spaces: item.spaces, text: item.text, origin: item.origin, disabled: item.state !== "active" }));
  }

  /** What works suggest keeping, still waiting for the person (one work's, or all). Left alone for 14 days, a suggestion goes. */
  async memoryCandidates(workId?: string): Promise<AssistantMemoryCandidate[]> {
    const memory = this.ports.memory?.();
    if (!memory) return [];
    const key = workId ?? "all";
    try {
      const candidates = await memory.candidates({ actor_id: this.actorId, project_id: null, consumer: "assistant", person: true }, workId ? { work_id: workId } : {});
      this.candidateReads.worked(key);
      return candidates.filter(candidate => candidate.work).map(candidate => assistantCandidate(candidate));
    } catch (error) {
      this.candidateReads.failed(key, error, { work_id: workId ?? null });
      throw error;
    }
  }

  /** 无痕 of a work, as its conversation has it, and before there is one as it will. */
  remembering(work: StoredWork): MemoryConversation | undefined {
    const state = this.rememberingState(work);
    return state && { incognito: state.incognito, no_earlier: state.no_earlier };
  }

  /** As it goes along when another conversation carries the work on: with when 无痕 was last turned off, since what was said before goes along too. */
  rememberingState(work: StoredWork): MemoryConversationState | undefined {
    return rememberingOf(work, this.ports.memory?.(), this.actorId);
  }

  /** The person's choice, kept on the conversation that carries the work, and until there is one with the work. */
  setRemembering(workId: string, asked: unknown): void {
    const work = this.store.get(this.actorId, workId), choice = asked as Partial<MemoryConversation> | null;
    if (!choice || typeof choice.incognito !== "boolean" || choice.no_earlier !== undefined && typeof choice.no_earlier !== "boolean" || !this.remembering(work))
      throw assistantErrors.invalid("This work has no such choice", { key: "common.error.invalid" });
    const { incognito } = choice, before = work.remembering, ended_at = incognito ? undefined : before?.incognito ? new Date().toISOString() : before?.ended_at;
    this.keepRemembering(workId, { incognito, no_earlier: incognito && choice.no_earlier === true, ...(ended_at ? { ended_at } : {}), ...(before?.skipped?.length ? { skipped: [...before.skipped] } : {}) });
  }

  keepRemembering(workId: string, next: MemoryConversationState): void {
    const id = carriedIn(this.store.get(this.actorId, workId));
    if (id) this.memory().saveConversation({ actor_id: this.actorId, project_id: null, consumer: "ui", person: true }, id, next);
    this.store.update(this.actorId, workId, null, { remembering: id ? undefined : next }, false);
  }

  /** The round's memory tools: the look-up alone in a conversation that arranges a space, none without a memory service. `hostStarted`: a round the Host started itself, not on the person's words; its erase tool only refuses, since that rests on their asking. */
  memoryTools(work: StoredWork, hostStarted = false): AgentMemoryTools | undefined {
    const memory = this.ports.memory?.();
    if (!memory) return undefined;
    const projectId = workPartition(work), recipe = this.chosenMemory.get(work.work_id);
    if (!recipe) return undefined;
    const tools = assistantMemoryTools({ memory, controlled: (control, bindChangeTarget, checked) => checked
      ? this.ports.memory?.(control, bindChangeTarget, assistantActionContext(work)) : this.ports.memory?.(control, bindChangeTarget), sources: this.ports.memorySources, currentWork: () => this.store.get(this.actorId, work.work_id), currentInput: this.link.continuations.currentInput(work.work_id), actorId: this.actorId, work, projectId, hostStarted, caller: { ...this.memoryCaller(work, projectId),
      current_scene: recipe.current_scene, spaces: [...recipe.spaces], ...(recipe.skipped ? { skipped: [...recipe.skipped] } : {}), ...(recipe.for_plugin ? { for_plugin: recipe.for_plugin } : {}), ...(recipe.facts ? { facts: recipe.facts } : {}) },
      onSourceWithdrawal: listener => { this.memorySourceWithdrawals.add(listener); return () => { this.memorySourceWithdrawals.delete(listener); }; },
      spoken: async () => {
        // A work deleted meanwhile has spoken nothing more; a store that cannot be read is thrown, not taken for that.
        const current = whenThere(() => this.store.get(this.actorId, work.work_id));
        return memoryInputSnapshots(this.actorId, (current ? await Promise.resolve().then(() => this.link.assistantPart(current)).catch(() => null) : null)?.sourceViews ?? []);
      } });
    return tools;
  }

  /**
   * What this round may read of memory, the cards it may open and what its conversation opened before (specs/memory-redesign §7.2).
   * Settled once as the round is prepared, so its materials can say what is off; the Agent Host asks for the same while starting the round. `from`: the rounds it goes on from (`answersPlugin`).
   */
  async memoryForRound(work: StoredWork, context: AssistantContextSnapshot | null = null, from?: readonly string[]): Promise<import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory | null> {
    // What is written for other plugins as well is given none of the person's memories (decision 137), whoever speaks there later.
    if (work.opened_with?.plugins?.length) return null;
    const prepared = this.chosenMemory.get(work.work_id);
    if (prepared !== undefined) return prepared ? structuredClone(prepared) : null;
    const memory = this.ports.memory?.();
    if (!memory) return null;
    await this.ports.memoryProjects?.();
    // Where the person is (plugin, object kind, associated object) decides which limited memories apply; the page's claim only narrows.
    // The object's plugin is the one that reads its kind in the work's directory (batch 44 C3), else the page's own plugin.
    const external = !context || hasExternalSessionContext(context);
    const owner = !external && context.object ? await this.objectOwner(work, context.object.kind, context.source.plugin_id) ?? context.source.plugin_id : undefined;
    const situation = context && !external ? { ...(context.source.plugin_id ? { plugin_id: context.source.plugin_id } : {}), ...(context.object ? { object_kind: context.object.kind } : {}),
      ...(context.object && owner ? { objects: [{ plugin_id: owner, kind: context.object.kind, id: context.object.id }] } : {}) } : {};
    // A part that is called back is at what the work it belongs to is at now.
    const for_plugin = answersPlugin(this.store, work.delegated_by && !from && this.link.delegations.parentOf(work) || work, from);
    this.unread.delete(work.work_id);
    const unread = (error: unknown) => { hostLog.warn("assistant", "memory_unread", error, { work_id: work.work_id }); this.unread.add(work.work_id); };
    const chosen = await memory.forRun({ ...this.memoryCaller(work, null), ...(for_plugin ? { for_plugin } : {}) }, Object.keys(situation).length ? { situation } : {}, unread)
      .catch((error: unknown) => { unread(error); return null; });
    this.chosenMemory.set(work.work_id, chosen);
    return chosen && structuredClone(chosen);
  }

  /** Whether nothing of memory could be settled for the round being prepared. Where only the cards could not be read, the Agent Host says so (`AgentRecalledMemory.unread`). */
  memoryUnread(work: StoredWork): boolean { return this.chosenMemory.get(work.work_id) === null && this.unread.has(work.work_id); }

  /** The plugin whose reader reads `kind` in the work's scope, preferring the page's own plugin when multiple plugins declare `kind`. */
  private async objectOwner(work: StoredWork, kind: string, preferredPluginId?: string): Promise<string | null> {
    try {
      const actions = await this.ports.scopeActions?.(work);
      if (!actions) return null;
      const views = await actions.discover();
      if (preferredPluginId) {
        const own = findSubjectReader(views, kind, { plugin_id: preferredPluginId });
        if (own.found === "one") return own.view.provider.plugin_id ?? null;
      }
      const reader = findSubjectReader(views, kind);
      return reader.found === "one" ? reader.view.provider.plugin_id ?? null : null;
    } catch { return null; }
  }

  /** What each round was given from memory and what did not fit, and what this work changed in memory (for the panel). */
  async memoryTrail(work: StoredWork, rounds: AssistantRound[],
    facts: ReadonlyMap<string, import("@molis-ai/molis-work-contracts/services/agent-host").AgentMemoryRecallFact>): Promise<{ changes: AssistantMemoryChange[] }> {
    const memory = this.ports.memory?.();
    if (!memory) return { changes: [] };
    const caller = this.memoryCaller(null, null, true), own = await memory.changes(caller, { work_id: work.work_id, limit: 20 });
    // What a plugin that carries the work draws from the person's words there names its conversation, not this work.
    const carried = work.executor.kind === "plugin" ? carriedIn(work) : undefined, there = carried ? await memory.changes(caller, { session_id: carried, since: work.created_at, limit: 20 }) : [];
    const changes = [...new Map([...own, ...there].map(one => [one.change_id, one])).values()].sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : 0).slice(0, 20);
    if (!facts.size && !changes.length) return { changes: [] };
    const listed = await memory.list(caller).catch(() => null), items = new Map((listed?.items ?? []).map(item => [item.memory_id, item]));
    for (const round of rounds) {
      const fact = facts.get(round.run_id), trail = fact && assistantMemoryTrail(fact, items);
      if (trail) round.memories_used = trail;
    }
    return { changes: changes.map(change => ({ ...change, ...(listed ? { now: items.get(change.memory_id ?? "")?.spaces ?? null } : {}) })) };
  }
}

interface AssistantMemoryToolsInput {
  memory: MemoryService;
  /** `checked`: every edit is asked of the permission service for the Assistant's own call, as the directory's memory actions are. */
  controlled(control: AgentMemoryExecutionControl, bindChangeTarget: NonNullable<MemoryServicePorts["bindChangeTarget"]>, checked?: true): MemoryService | undefined;
  sources?: Pick<NonNullable<NonNullable<PrologueNodeAdapterOptions["memory"]>["sources"]>, "check">;
  currentWork(): StoredWork;
  currentInput(): boolean;
  onSourceWithdrawal(listener: (eventId: string) => void): () => void;
  actorId: string;
  work: StoredWork;
  /** The work's project, when it has one. */
  projectId: string;
  /** The round was started by the Host itself (a continuation, a follow-up, a report, a sub-task's next step), not by the person's input. */
  hostStarted?: boolean;
  caller: MemoryCaller;
  /** What the person typed in this work, one message each: the Runtime-owned originals and the supplements they sent them (`typedMemorySources`), including the accepted Run before its display round exists. Words the Host, the Assistant or a page wrote are not among them. */
  spoken(): Promise<readonly AgentMemorySourceSnapshot[]>;
}

type ToolControl = Parameters<NonNullable<AgentMemoryTools["remember"]>>[1];

/** One tool invocation retains its authority through every SDK commit and synchronous ledger operation. */
async function memoryInvocation(input: AssistantMemoryToolsInput, call: ToolControl, forming = false,
  selectSources?: (available: readonly AgentMemorySourceSnapshot[]) => readonly AgentMemorySourceSnapshot[], suggesting = false, checked = false) {
  if (!call?.signal || !call.operation_id) throw memoryErrors.forbidden("Missing execution control for memory tool", { key: "common.error.forbidden" });
  const invocation = new AbortController(), signal = invocation.signal;
  const stop = () => invocation.abort(call.signal.reason);
  if (call.signal.aborted) stop(); else call.signal.addEventListener("abort", stop, { once: true });
  const sourceIds = new Set<string>(), withdrawals = new Set<string>();
  let bound = false, sources: readonly AgentMemorySourceSnapshot[] = [], available: readonly AgentMemorySourceSnapshot[] = [];
  const cancelSource = () => invocation.abort(memoryErrors.forbidden("Original input withdrawn or inaccessible", { key: "workbench.assistant.error.memory-withdrawn" }));
  const unbindSource = selectSources ? input.onSourceWithdrawal(eventId => {
    if (!bound) withdrawals.add(eventId); else if (sourceIds.has(eventId)) cancelSource();
  }) : () => {};
  const dispose = () => { call.signal.removeEventListener("abort", stop); unbindSource(); };
  const work = input.work, projectId = input.projectId;
  let changing = false;
  // What a work forms is used where the work is, and nowhere else.
  const here = spaceOf({ project_id: projectId });
  const mayUse = () => input.memory.bindableSpaces(input.caller).includes(here);
  const assertCurrent = () => {
    signal.throwIfAborted();
    const current = input.currentWork();
    if (current.archived || ["paused", "stopped"].includes(current.continuation_hold ?? "") || current.session_id !== work.session_id
      || current.continuation_hold === "input" && !input.currentInput()
      || !isDeepStrictEqual(current.delegated_by, input.work.delegated_by) || workPartition(current) !== input.projectId
      || current.character?.character_id !== work.character?.character_id || JSON.stringify(current.character?.ref ?? null) !== JSON.stringify(work.character?.ref ?? null))
      throw memoryErrors.forbidden("Work or authority changed during memory write", { key: "workbench.assistant.error.memory-stopped" });
    if (forming) {
      if (work.session_id && input.memory.conversation(input.actorId, work.session_id).incognito)
        throw memoryErrors.off("Incognito mode prevents adding long-term memories", { key: "workbench.memory.error.incognito" }, { reason: "incognito" });
      const prefs = prefsIn(input, here);
      if (!prefs.enabled) throw memoryErrors.off("Memory disabled in this scope", { key: "workbench.assistant.error.memory-off" });
      if (!formationAllowed(prefsIn(input, MEMORY_EVERYWHERE), prefs)) {
        if (suggesting) throw memoryErrors.off("Memory suggestions disabled", { key: "workbench.assistant.error.memory-suggestions-off" });
        throw assistantErrors.invalid("Memory formation disabled", { key: "workbench.assistant.error.memory-formation-off" }, { reason: "formation-off" });
      }
      if (!mayUse()) throw memoryErrors.forbidden("Memory write not permitted", { key: "workbench.assistant.error.memory-write-denied" });
      if (suggesting && !prefs.learn_from_work)
        throw memoryErrors.forbidden("Learning from work disabled", { key: switchesOf(here).scope === "project" ? "workbench.assistant.error.project-learning-off" : "workbench.assistant.error.personal-learning-off" }, { reason: "suggestion-off" });
      if (!input.memory.sourceAllowed(input.actorId, sources))
        throw memoryErrors.forbidden("Memory source forgotten", { key: "workbench.assistant.error.memory-forgotten" });
    }
    if (changing && !input.memory.bindableSpaces(input.caller).length)
      throw memoryErrors.forbidden("Assistant cannot edit this memory", { key: "workbench.assistant.error.memory-edit-denied" });
  };
  const bindChangeTarget: NonNullable<MemoryServicePorts["bindChangeTarget"]> = target => {
    // The memory service found it among what this round reads; the round must still be bound to one of the places it is used in.
    const bound = input.caller.spaces ?? [];
    if (!target.spaces.some(space => bound.includes(space))) throw memoryErrors.forbidden("Memory target outside this work", { key: "common.error.forbidden" });
    changing = true;
    assertCurrent();
  };
  const beforeEffect = async () => {
    assertCurrent();
    if (sources.length && (!forming || !input.sources || !await input.sources.check({
      actor_id: input.actorId, project_id: projectId, consumer: "assistant", current_scene: "assistant", source_use: "explicit", purpose: "management",
      ...(work.session_id ? { session_id: work.session_id } : {}), ...(input.caller.character ? { character_id: input.caller.character.id } : {}),
    }, { app_id: PROLOGUE_APP_ID, target: memoryStorePlace(input.actorId), signal,
      identities: sources.map(({ text: _text, ...identity }) => identity) }))) throw memoryErrors.forbidden("Original input withdrawn or inaccessible", { key: "workbench.assistant.error.memory-withdrawn" });
    assertCurrent();
  };
  try {
    signal.throwIfAborted();
    if (selectSources) {
      available = await input.spoken();
      const chosen = selectSources(available);
      // Taking back a message stops this also where the message itself is left out for its key.
      for (const source of chosen) sourceIds.add(source.event_id);
      sources = await input.memory.withoutKeys(input.caller, chosen);
      bound = true;
      if ([...withdrawals].some(eventId => sourceIds.has(eventId))) cancelSource();
      withdrawals.clear();
    }
    await beforeEffect();
    const memory = checked ? input.controlled({ beforeEffect, assert_current: assertCurrent }, bindChangeTarget, true)
      : input.controlled({ beforeEffect, assert_current: assertCurrent }, bindChangeTarget);
    if (!memory) throw memoryErrors.unavailable("Controlled memory service missing", { key: "common.error.unavailable" });
    return { memory, dispose, sources, available, caller: { ...input.caller, operation_id: call.operation_id, signal,
      ...(work.session_id ? { session_id: work.session_id } : {}) } };
  } catch (error) { dispose(); throw error; }
}

const prefsIn = (input: Pick<AssistantMemoryToolsInput, "memory" | "actorId">, space: string) => {
  const { scope, project_id } = switchesOf(space);
  return input.memory.prefsFor(input.actorId, scope, project_id);
};

/**
 * The round's memory tools follow the current read and formation permissions. Keeping and forgetting rest on the person's
 * own words and wishes. A delegated sub-task can read what is kept and suggest under the same permissions.
 */
export function assistantMemoryTools(input: AssistantMemoryToolsInput): AgentMemoryTools | undefined {
  const { memory, work, projectId, caller } = input, here = spaceOf({ project_id: projectId });
  // In a part, and in a plugin's work until the person speaks there, nobody of theirs asked for anything to be kept or put away: it may suggest.
  const lent = !!work.delegated_by || !!caller.for_plugin && !!input.hostStarted;
  // 允许记住 is set on the personal page and holds everywhere: off there, no project of theirs forms anything either.
  const prefs = prefsIn(input, here), bound = memory.bindableSpaces(caller), mayRead = bound.length > 0;
  const quiet = !!work.session_id && memory.conversation(input.actorId, work.session_id).incognito;
  const forms = !quiet && bound.includes(here) && formationAllowed(prefsIn(input, MEMORY_EVERYWHERE), prefs) && prefs.enabled;
  if (!mayRead && !forms) return undefined;
  const cleared = (occurred_at_ms: number) => memory.clearedSince(caller, new Date(occurred_at_ms).toISOString());
  /** What the person took back is no ground for anything new, nor what they said before they had it all forgotten; what else they said here still is. */
  const standing = (sources: readonly AgentMemorySourceSnapshot[]) => sources.filter(source => memory.sourceAllowed(input.actorId, [source]) && !cleared(source.occurred_at_ms));
  /** Nothing was said here since then, or it is from before that they asked: whatever the model still knows of it is not kept. */
  const assertSaidSince = (available: readonly AgentMemorySourceSnapshot[], asked_at?: string) => {
    if (available.length && available.every(source => cleared(source.occurred_at_ms)) || asked_at && cleared(Date.parse(asked_at)))
      throw memoryErrors.off("What was learned here was cleared since this was said", { key: "workbench.memory.error.cleared" }, { reason: "cleared" });
  };
  const propose: AgentMemoryTools["propose"] = async (request, call) => {
    const invocation = await memoryInvocation(input, call, true, standing, true), { sources, available } = invocation;
    try {
      assertSaidSince(available);
      const candidate = await invocation.memory.propose({ ...invocation.caller, source_use: "explicit" }, { text: request.text, kind: "preference", applies: request.applies.trim() ? { task: cutHead(request.applies.trim(), 200) } : {},
        basis: "inferred", why: request.why, from: "work", ...(request.card_id ? { card_id: request.card_id } : {}), ...(request.new_card ? { new_card: request.new_card } : {}) }, sources.length ? { sources: sources.map(({ event_id, version }) => ({ event_id, version })) } : {});
      return { candidate_id: candidate.candidate_id, note: "memorySuggested" };
    } finally { invocation.dispose(); }
  };
  return {
    // Suggesting is its own switch in each space.
    ...(forms && prefs.learn_from_work && memory.keeps(caller) ? { propose } : {}),
    ...(lent || !forms ? {} : { remember: async (request: Parameters<NonNullable<AgentMemoryTools["remember"]>>[0], call: ToolControl) => {
      if (request.for_character && !caller.character) throw assistantErrors.scope("Character memory requires a character", { key: "workbench.assistant.error.no-character" }, { reason: "no-character" });
      // Calling remember is the model's judgment that the person asked to keep this. “You said” is the person's only when the text is found word for word in one message they typed
      // in this work: the gate judges it against these saved messages (not against the quote the model gives), and what is kept is that whole message as they wrote it.
      // A paraphrase or anything not in their messages is the Assistant's own suggestion, which waits for the person.
      const invocation = await memoryInvocation(input, call, true, sources => {
        const latest = [...sources].reverse(), said = theirMessage(request.text, latest.map(source => source.text));
        // A later explicit request is a new authorization: unrelated historical inputs do not become this memory's sources.
        if (said !== null) return latest.filter(source => theirMessage(request.text, [source.text]) !== null).slice(0, 1);
        // Reworded, it rests on the message it was asked for in.
        const asked = latest.filter(source => theirMessage(request.said, [source.text]) !== null).slice(0, 1);
        return asked.length ? asked : standing(sources);
      }), { sources: selected, available } = invocation, originals = [...available].reverse().map(source => source.text);
      const said_at = lastSaid(request.text, available);
      try {
        assertSaidSince(available, said_at ?? lastSaid(request.said, available));
        const result = await invocation.memory.write({ ...invocation.caller, ...(said_at ? { said_at } : {}), ...(request.replaces ? { context_selection: true } : {}) }, { ...(request.for_character ? { for_character: true } : {}), text: request.text, said: request.said, ...(request.card_id ? { card_id: request.card_id } : {}), ...(request.kind ? { kind: request.kind } : {}), ...(request.replaces ? { replaces: request.replaces } : {}),
          ...(request.expires_at ? { expires_at: request.expires_at } : {}) },
          { originals, ...(selected.length ? { sources: selected.map(({ event_id, version }) => ({ event_id, version })) } : {}) });
        // Said while 无痕 was on, or there is no saying when: turned off since, that still is not kept.
        if (result.incognito) return { memory_id: "", note: "memoryIncognito" as const };
        // Only what really went into memory counts as kept; the reply must say what happened instead.
        if (result.outcome === "refused") throw assistantErrors.invalid("Memory service refused the write", { key: "workbench.assistant.error.memory-refused" });
        // Only the outcome: why the gate held it is the person's to read on the card, not a rule for the model to repeat (specs/ai-input-receipts D32).
        // A suggestion means 允许记住 is on for this scope (the memory service refuses outright when it is off), so the model is told that too, rather than guessing a reason (D32-b).
        // BL-323: the card from this controlled write is the outcome; no second list read or unrelated card can replace it.
        if (result.outcome === "candidate") return { memory_id: "",
          candidate_id: result.candidate!.candidate_id, note: "memoryCandidate" as const, used_in: result.candidate!.everywhere ? "everywhere" as const : memoryUsedIn(result.candidate!.spaces, projectId) };
        const memory = result.memory!;
        const kept = { memory_id: memory.memory_id, used_in: memoryUsedIn(memory.spaces, projectId) };
        if (result.outcome !== "duplicate") return kept;
        const note = { expired: "memoryExpired", disabled: "memoryDisabled", active: "memoryDuplicate" } as const;
        return { ...kept, note: note[memoryDuplicateState(memory, new Date())] };
      } finally { invocation.dispose(); }
    } }),
    list: async (call, asked = {}) => {
      const invocation = await memoryInvocation(input, call);
      try {
        const { items, directory } = await invocation.memory.list({ ...invocation.caller, context_selection: true }, { states: ["active"], ...asked });
        call.signal.throwIfAborted();
        return { ...(directory ? { directory } : {}), items: items.map(item => memoryLine(item, projectId)) };
      } finally { invocation.dispose(); }
    },
    ...(lent || !mayRead ? {} : { forget: async (memoryId: string, call: ToolControl) => {
      // Forgetting is switching off, in the Assistant's name: it is no longer used, stays the person's to switch back on or delete in settings.
      const invocation = await memoryInvocation(input, call);
      try { await invocation.memory.change({ ...invocation.caller, context_selection: true }, { memory_id: memoryId, action: "disable" }); return { forgotten: true, note: "memoryForgotten" as const }; }
      catch (error) { if (error instanceof ActionError && error.code === "memory.not_found") return { forgotten: false }; throw error; }
      finally { invocation.dispose(); }
    } }),
    // The person asking is the consent (user decision 61, their answer of 2026-12-05 「助理直接抹」), so only a round their own input started
    // has it: a delegated work has none, and one the Host started itself, whose words may be anyone's, has the tool only refuse. The same erase as the directory's
    // memory.erase, and the same one permission check (`memoryEditCheck` for the Assistant's own call): only their own space, nothing else.
    ...(lent || !mayRead ? {} : input.hostStarted ? { erase_unasked: true as const } : { erase: async (request: { memory_id: string; passage: string }, call: ToolControl) => {
      const invocation = await memoryInvocation(input, call, false, undefined, false, true);
      try {
        const result = await invocation.memory.change({ ...invocation.caller, context_selection: true }, { memory_id: request.memory_id, action: "erase", passage: request.passage });
        return { erased: true, ...(result.memory ? { memory_id: result.memory.memory_id, text: result.memory.text } : {}),
          note: "memoryErased" as const };
      } catch (error) {
        if (error instanceof ActionError && error.code === "memory.not_found") return { erased: false };
        if (error instanceof ActionError && error.details?.erase === "done-unrecorded")
          return { erased: true, memory_id: String(error.details.memory_id), note: "memoryErasedUnrecorded" as const };
        throw error;
      } finally { invocation.dispose(); }
    } }),
  };
}

/** The work as memory hears of it. Until it is named, a work goes by the person's whole first message: that is no name to note anywhere. */
const workNamed = ({ work_id, title, title_is_words }: Pick<StoredWork, "work_id" | "title" | "title_is_words">): { work_id: string; title?: string } => ({ work_id, ...(title_is_words ? {} : { title }) });

/** A platform memory candidate as the Assistant's work view has always shown it. */
export function assistantCandidate(candidate: MemoryCandidate): AssistantMemoryCandidate {
  return { candidate_id: candidate.candidate_id, work_id: candidate.work?.work_id ?? "", spaces: candidate.everywhere ? [MEMORY_EVERYWHERE] : candidate.spaces,
    text: candidate.text, why: candidate.why, applies: candidate.applies.task ?? "",
    ...(candidate.supersedes ? { supersedes: candidate.supersedes } : {}),
    ...(candidate.fixed_target_version ? { fixed_target_version: candidate.fixed_target_version } : {}),
    state: candidate.state, version: candidate.version, created_at: candidate.created_at, ...(candidate.memory_id ? { memory_id: candidate.memory_id } : {}),
    ...(candidate.from === "gate" && candidate.hold_reason ? { held: candidate.hold_reason } : {}) };
}

/** Display only visible identities; current text must never impersonate an earlier injected version. */
export function assistantMemoryTrail(fact: AgentMemoryRecallFact, items: ReadonlyMap<string, MemoryItem>): AssistantRound["memories_used"] {
  const view = (ref: { memory_id: string; version: number }): AssistantRoundMemory | null => {
    const item = items.get(ref.memory_id);
    if (!item) return null;
    return { memory_id: item.memory_id, version: ref.version, spaces: item.spaces,
      text: item.version === ref.version ? item.text : "",
      ...(item.version === ref.version ? {} : { content_changed: true }) };
  };
  const used = new Map<string, AssistantRoundMemory>(), uncertain = new Map<string, AssistantRoundMemory>();
  for (const context of fact.contexts) {
    if (context.status !== "response-observed" && context.status !== "dispatched-or-unknown") continue;
    for (const ref of context.references) {
      const item = view(ref), key = JSON.stringify([ref.memory_id, ref.version]);
      if (item) (context.status === "response-observed" ? used : uncertain).set(key, item);
    }
  }
  for (const ref of fact.answered ?? []) { const item = view(ref); if (item) used.set(JSON.stringify([ref.memory_id, ref.version]), item); }
  for (const key of used.keys()) uncertain.delete(key);
  const omitted = fact.omitted.flatMap(ref => { const item = view(ref); return item ? [{ ...item, reason: "budget" as const }] : []; });
  // Memories were chosen but no model call was ever prepared with them: nothing says the model saw them.
  const unverified = !fact.contexts.length && (fact.injected.length > 0 || fact.selected.length > 0);
  if (!used.size && !uncertain.size && !omitted.length && !unverified && !fact.recording_error) return undefined;
  return { used: [...used.values()], omitted, ...(uncertain.size ? { uncertain: [...uncertain.values()] } : {}),
    ...(unverified ? { unverified: true } : {}), ...(fact.recording_error ? { recording_error: fact.recording_error } : {}) };
}

type LearningTask = Pick<AgentScheduledTask, "key" | "session_id" | "payload">;

const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

const nonempty = (value: unknown): value is string => typeof value === "string" && value.length > 0;

const identity = memorySourceIdentity;

/**
 * Current work owner of a canonical Session; no display round or recent-work scan can stand in for it. Stopped or paused, nothing more is kept on
 * request (`explicit`), but what an earlier round finished is learned from as ever: only the round that was stopped is not (decision 139).
 */
export function assistantMemorySourceWork(home: string, actorId: string, sessionId: string, explicit = false): { project_id: string } | undefined {
  const db = openReadOnlyHomeSqlite(home, ASSISTANT_STORE_NAME);
  try {
    const work = assistantWorkForSession(db, actorId, sessionId);
    return work && !work.archived && !work.delegated_by && (explicit ? !work.continuation_hold || work.continuation_hold === "input" : work.continuation_hold !== "input")
      ? { project_id: workPartition(work) } : undefined;
  } finally { db.close(); }
}

/** What the person chose for this work's memories: with the work until it has a conversation, and with that from then on. */
export function assistantChoiceOf(home: string, actorId: string, workId: string): { remembering?: NonNullable<StoredWork["remembering"]>; session_id?: string; title: string; renamed?: true } {
  const db = openReadOnlyHomeSqlite(home, ASSISTANT_STORE_NAME);
  try {
    const work = assistantWorkIn(db, actorId, workId);
    const session_id = work.executor.kind === "plugin" ? work.executor.runtime_session_id : work.session_id;
    return { title: work.title, ...(work.renamed ? { renamed: true as const } : {}), ...(work.remembering ? { remembering: work.remembering } : {}), ...(session_id ? { session_id } : {}) };
  } finally { db.close(); }
}

/**
 * What the person typed to the Assistant in the work a plugin's conversation carries, and when. That conversation's rounds only open with it, as
 * they do with a handover or another AI's words. `latest`: its latest round, whose model may be quicker than the note of its start here.
 */
export async function assistantWordsFor(home: string, actorId: string, conversationId: string, latest: string | undefined): Promise<{ text: string; occurred_at_ms: number }[]> {
  const db = openReadOnlyHomeSqlite(home, ASSISTANT_STORE_NAME);
  try {
    const work = assistantWorkCarriedIn(db, actorId, conversationId);
    if (!work) return [];
    for (let tries = 0; latest && tries < 40 && !assistantRoundsIn(db, work.work_id).some(round => round.run_id === latest); tries++) await setTimeout(50);
    return assistantRoundsIn(db, work.work_id).flatMap(({ written_by, opening, text, started_at }) => written_by || opening ? [] : [{ text, occurred_at_ms: Date.parse(started_at) }]);
  } finally { db.close(); }
}

/**
 * While the person's next message is on its way to a round, the work is held for it, so that nothing older goes on over their words. What they said
 * before is as good as it was: learning waits until the round has the message. A message no round took keeps the hold, and then nothing is learned.
 * Never waited for inside a memory write: the store takes one at a time, the person's own among them.
 */
async function messageTaken(home: string, actorId: string, sessionId: string, over: () => boolean, most_ms = 10_000): Promise<void> {
  const db = openReadOnlyHomeSqlite(home, ASSISTANT_STORE_NAME);
  try {
    const held = () => {
      const work = assistantWorkForSession(db, actorId, sessionId);
      return work?.continuation_hold === "input" && !work.archived;
    };
    if (over() || !held()) return;
    const file = (db as { location?: () => string | null }).location?.() ?? undefined;
    await new Promise<void>(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        unwatch?.();
        clearTimeout(deadline);
        clearInterval(checkOver);
        resolve();
      };
      const check = () => {
        if (over() || !held()) done();
      };
      const unwatch = file ? onAssistantWorkHoldChange(file, check) : undefined;
      const deadline = globalThis.setTimeout(done, most_ms);
      deadline.unref?.();
      // Poll only `over()` in memory (and re-check SQLite on the single handle at a coarse 500ms cadence for any out-of-process writer).
      let ticks = 0;
      const checkOver = globalThis.setInterval(() => {
        ticks += 1;
        if (over() || (ticks % 5 === 0 && !held())) done();
      }, 100);
      checkOver.unref?.();
      // Re-check once after subscribing so a change right before subscribing is never missed.
      check();
    });
  } finally {
    db.close();
  }
}

/** Re-read one work's originals, including current withdrawal receipts; absence never authorizes learning. */
async function readSources(home: string, adapter: AgentRuntimeAdapter, task: LearningTask): Promise<{ source: AssistantMemoryLearningRequest; request: MemoryLearningRequest } | null> {
  const body = object(task.payload);
  if (!body) return null;
  const actor = body.actor_id, workId = body.work_id;
  if (!nonempty(actor) || !nonempty(workId) || !nonempty(task.session_id)) return null;
  const db = openReadOnlyHomeSqlite(home, ASSISTANT_STORE_NAME);
  try {
    const work = assistantWorkIn(db, actor, workId), rounds = assistantRoundsIn(db, workId);
    if (work.archived || work.delegated_by || work.continuation_hold === "input" || work.session_id !== task.session_id) return null;
    const trigger = rounds.find(round => task.key === `memory-learn:${workId}:${round.run_id}`);
    if (!trigger || body.run_id !== trigger.run_id || body.session_id !== task.session_id) return null;
    const projectId = workPartition(work);
    // A conversation deleted since (by its owner, or with its project) has nothing left to learn from.
    const lifecycle = await adapter.sessionLifecycle?.read({ session_id: task.session_id, runtime_id: adapter.descriptor.runtime_id })
      .catch((error: unknown) => { if (sessionGone(error)) return undefined; throw error; });
    if (lifecycle?.view.state !== "active") return null;
    const session = await adapter.readSession({ session_id: task.session_id, runtime_id: adapter.descriptor.runtime_id });
    if (session.owner.actor_id !== actor || session.owner.plugin_id !== ASSISTANT_PLUGIN_ID
      || session.owner.project_id !== projectId || session.recovery?.required) return null;
    const views = new Map<string, AgentRunView>();
    const readRun = async (id: string): Promise<AgentRunView | null> => {
      if (views.has(id)) return views.get(id)!;
      const stored = rounds.find(round => round.run_id === id);
      // The executor plugin owns its own session. An Assistant session reference cannot stand in for it.
      if (!stored || stored.executor === "plugin") return null;
      const run = await adapter.read({ session_id: task.session_id, run_id: id });
      if (run.ref.session_id !== task.session_id || run.ref.run_id !== id || run.phase !== "completed") return null;
      views.set(id, run); return run;
    };
    const originalRun = await readRun(trigger.run_id), spaces = originalRun?.memory_spaces;
    if (!spaces || originalRun.memory_scene !== "assistant") return null;
    if (!Array.isArray(body.sources) || !body.sources.length) return null;
    const refs: AssistantMemorySourceRef[] = [];
    for (const raw of body.sources) {
      const ref = object(raw);
      if (!ref || Object.keys(ref).some(key => !["run_id", "input_id", "version", "original", "answer"].includes(key)) || !nonempty(ref.run_id)
        || (ref.input_id !== null && !nonempty(ref.input_id)) || ref.version !== "1" || ref.answer !== undefined && (ref.answer !== true || ref.input_id === null)) return null;
      const original = ref.original === undefined ? null : object(ref.original);
      if (ref.input_id === null ? !original || Object.keys(original).some(key => !["session_id", "input_id", "version"].includes(key))
        || original.session_id !== task.session_id || !nonempty(original.input_id) || original.version !== 1 : ref.original !== undefined) return null;
      refs.push({ run_id: ref.run_id, input_id: ref.input_id, version: "1", ...(ref.answer ? { answer: true as const } : {}), ...(original ? { original: { session_id: original.session_id as string, input_id: original.input_id as string, version: 1 as const } } : {}) });
    }
    if (new Set(refs.map(identity)).size !== refs.length) return null;
    // Each message is drawn on once, in the round that brought it; the ones before it only say what it is about.
    const said: string[] = [], snapshots: AgentMemorySourceSnapshot[] = [], earlier: AgentMemorySourceSnapshot[] = [];
    for (const ref of refs) {
      const run = await readRun(ref.run_id);
      if (!run) return null;
      const source = typedMemorySources([run]).find(one => identity(one) === identity(ref));
      if (!source || !source.text.trim()) return null;
      const event = memoryInputSource({ actor_id: actor, session_id: task.session_id, kind: ref.original ? "original" : ref.answer ? "answer" : "supplement", input_id: ref.original?.input_id ?? ref.input_id! });
      const snapshot = memoryInputSnapshots(actor, [run]).find(item => item.event_id === event.event_id);
      if (!snapshot) return null;
      if (ref.run_id !== trigger.run_id) { earlier.push(snapshot); continue; }
      said.push(source.text); snapshots.push(snapshot);
    }
    if (!snapshots.length) return null;
    if ((await adapter.sessionLifecycle?.read({ session_id: task.session_id, runtime_id: adapter.descriptor.runtime_id }))?.view.state !== "active") return null;
    const current = assistantWorkIn(db, actor, workId);
    if (current.archived || current.delegated_by || current.continuation_hold === "input" || current.session_id !== task.session_id
      || workPartition(current) !== projectId) return null;
    return { source: { actor_id: actor, work_id: workId, session_id: task.session_id, run_id: trigger.run_id, sources: refs },
      request: { caller: { current_scene: "assistant", spaces: [...spaces], actor_id: actor, project_id: projectId, consumer: "assistant", session_id: task.session_id, said_at: saidAt(snapshots), operation_id: task.key,
        work: workNamed(current),
        ...(current.character ? { character: { id: current.character.character_id, title: current.character.title } } : {}) }, said, sources: snapshots, ...(earlier.length ? { earlier } : {}) } };
  } finally { db.close(); }
}

/** The work as one to learn from now, with its conversation still there and its own. Undefined where it is not. */
async function learnableWork(db: DatabaseSync, adapter: AgentRuntimeAdapter, { actor_id, work_id, session_id }: AssistantConversationRef): Promise<StoredWork | undefined> {
  const work = whenThere(() => assistantWorkIn(db, actor_id, work_id)), runtime_id = adapter.descriptor.runtime_id;
  if (!work || work.archived || work.delegated_by || work.session_id !== session_id) return undefined;
  const state = await adapter.sessionLifecycle?.read({ session_id, runtime_id }).then(one => one.view.state, (error: unknown) => { if (sessionGone(error)) return undefined; throw error; });
  return state === "active" ? work : undefined;
}
/**
 * The person's messages in every round of one work, oldest first, for what took several of them. What is said while this goes on changes nothing;
 * `current` asks its owners again, and the runtime reads each message a memory rests on once more before it is written.
 */
export async function assistantConversationSources(home: string, adapter: AgentRuntimeAdapter, conversation: AssistantConversationRef): Promise<{ caller: MemoryCaller; rounds: MatterRound[]; current(): Promise<boolean> } | null> {
  const { actor_id, work_id, session_id } = conversation, runtime_id = adapter.descriptor.runtime_id;
  const opened = async <T>(read: (db: DatabaseSync) => Promise<T>): Promise<T> => { const db = openReadOnlyHomeSqlite(home, ASSISTANT_STORE_NAME); try { return await read(db); } finally { db.close(); } };
  return opened(async db => {
    const work = await learnableWork(db, adapter, conversation);
    if (!work) return null;
    const projectId = workPartition(work), session = await adapter.readSession({ session_id, runtime_id });
    if (session.owner.actor_id !== actor_id || session.owner.plugin_id !== ASSISTANT_PLUGIN_ID || session.owner.project_id !== projectId || session.recovery?.required) return null;
    const rounds: MatterRound[] = [];
    let last: AgentRunView | undefined;
    // The executor plugin owns its own session. An Assistant session reference cannot stand in for it.
    for (const { run_id } of assistantRoundsIn(db, work_id).filter(round => round.executor !== "plugin")) {
      const run = await adapter.read({ session_id, run_id });
      if (run.phase !== "completed" || run.memory_scene !== "assistant" || !run.memory_spaces) { const sources = typedIn(actor_id, [run]); if (sources.length) rounds.push({ run_id, sources, unfinished: true }); continue; }
      // The words a round goes on from are the earlier round's.
      const { original_input: _earlier, ...later } = run, sources = memoryInputSnapshots(actor_id, [run.frozen.continued_from ? later : run]);
      if (sources.length) rounds.push({ run_id, sources });
      last = run;
    }
    if (!last || !rounds.length) return null;
    return { rounds, caller: { current_scene: "assistant", spaces: [...last.memory_spaces!], actor_id, project_id: projectId, consumer: "assistant" as const, session_id, work: workNamed(work),
      ...(work.character ? { character: { id: work.character.character_id, title: work.character.title } } : {}) },
      current: () => opened(async again => { const now = await learnableWork(again, adapter, conversation).catch(() => undefined); return !!now && workPartition(now) === projectId; }) };
  });
}

/** The queue and its final write guard share this same owner lookup, including after a restart. */
export async function assistantMemorySources(home: string, adapter: AgentRuntimeAdapter, task: LearningTask, over: () => boolean, most_ms?: number): Promise<{
  source: AssistantMemoryLearningRequest; request: MemoryLearningRequest; current(): Promise<boolean>;
} | null> {
  const actor = object(task.payload)?.actor_id;
  const first = await (nonempty(actor) && nonempty(task.session_id) ? messageTaken(home, actor, task.session_id, over, most_ms) : Promise.resolve())
    .then(() => readSources(home, adapter, task)).catch(() => null);
  if (!first) return null;
  const fixed = { ...task, payload: { ...first.source } };
  return { ...first, current: async () => {
    const now = await readSources(home, adapter, fixed).catch(() => null);
    return now !== null && now.request.caller.project_id === first.request.caller.project_id
      && now.request.said.length === first.request.said.length && now.request.said.every((text, index) => text === first.request.said[index])
      && JSON.stringify(now.request.caller.spaces) === JSON.stringify(first.request.caller.spaces)
      && JSON.stringify([now.request.sources, now.request.earlier]) === JSON.stringify([first.request.sources, first.request.earlier]);
  } };
}

/** Narrow port passed by the Host composition root into Memory so memory/ never imports assistant/. */
export function assistantMemorySourcePort(home: string): AssistantMemorySourcePort {
  return {
    sourceWork: (actorId, sessionId, explicit) => assistantMemorySourceWork(home, actorId, sessionId, explicit),
    choiceOf: (actorId, workId) => assistantChoiceOf(home, actorId, workId),
    wordsFor: (actorId, conversationId, latest) => assistantWordsFor(home, actorId, conversationId, latest),
    queuedSources: (adapter, task, over, most_ms) => assistantMemorySources(home, adapter, task, over, most_ms),
    conversationSources: (adapter, conversation) => assistantConversationSources(home, adapter, conversation),
    messageTaken: (actorId, sessionId, over) => messageTaken(home, actorId, sessionId, over),
  };
}
