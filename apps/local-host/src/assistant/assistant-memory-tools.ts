import { PROLOGUE_APP_ID } from "../product-version.js";
import type { MemoryCandidate, MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import type { AssistantMemoryCandidate } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentMemoryExecutionControl, AgentMemorySourceSnapshot, AgentMemoryTools } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDeepStrictEqual } from "node:util";
import { characterOwner, consumerAccess, formationAllowed, memoryDuplicateState, memoryErrors, theirMessage, type MemoryCaller, type MemoryService, type MemoryServicePorts } from "@molis-ai/molis-work-service-memory";
import type { memorySources } from "../memory/memory-sources.js";
import { assistantErrors } from "./assistant-errors.js";
import { workPartition } from "./assistant-service-shared.js";
import type { StoredWork } from "./assistant-store.js";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

interface AssistantMemoryToolsInput {
  memory: MemoryService;
  /** `checked`: every edit is asked of the permission service for the Assistant's own call, as the directory's memory actions are. */
  controlled(control: AgentMemoryExecutionControl, bindChangeTarget: NonNullable<MemoryServicePorts["bindChangeTarget"]>, checked?: true): MemoryService | undefined;
  sources?: Pick<ReturnType<typeof memorySources>, "check">;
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
  /** What the person typed in this work, one message each: the Runtime-owned originals and the supplements they sent them (`typedWords`), including the accepted Run before its display round exists. Words the Host, the Assistant or a page wrote are not among them. */
  spoken(): Promise<readonly AgentMemorySourceSnapshot[]>;
}

type ToolControl = Parameters<NonNullable<AgentMemoryTools["remember"]>>[1];

/** One tool invocation retains its authority through every SDK commit and synchronous ledger operation. */
async function memoryInvocation(input: AssistantMemoryToolsInput, call: ToolControl, scope?: MemoryScope,
  selectSources?: (available: readonly AgentMemorySourceSnapshot[]) => readonly AgentMemorySourceSnapshot[], suggesting = false, checked = false) {
  if (!call?.signal || !call.operation_id) throw memoryErrors.forbidden("Missing execution control for memory tool", { key: "common.error.forbidden" });
  const invocation = new AbortController(), signal = invocation.signal;
  const stop = () => invocation.abort(call.signal.reason);
  if (call.signal.aborted) stop(); else call.signal.addEventListener("abort", stop, { once: true });
  const sourceIds = new Set<string>(), withdrawals = new Set<string>();
  let bound = false, sources: readonly AgentMemorySourceSnapshot[] = [], originals: string[] = [];
  const cancelSource = () => invocation.abort(memoryErrors.forbidden("Original input withdrawn or inaccessible", { key: "workbench.assistant.error.memory-withdrawn" }));
  const unbindSource = selectSources ? input.onSourceWithdrawal(eventId => {
    if (!bound) withdrawals.add(eventId); else if (sourceIds.has(eventId)) cancelSource();
  }) : () => {};
  const dispose = () => { call.signal.removeEventListener("abort", stop); unbindSource(); };
  const work = input.work, projectId = input.projectId;
  let changeTarget: Parameters<NonNullable<MemoryServicePorts["bindChangeTarget"]>>[0] | undefined;
  const owner = scope === "personal" ? input.actorId : scope === "character" && input.caller.character && projectId
    ? characterOwner(projectId, input.caller.character.id) : projectId;
  const assertCurrent = () => {
    signal.throwIfAborted();
    const current = input.currentWork();
    if (current.archived || ["paused", "stopped"].includes(current.continuation_hold ?? "") || current.session_id !== work.session_id
      || current.continuation_hold === "input" && !input.currentInput()
      || !isDeepStrictEqual(current.delegated_by, input.work.delegated_by) || workPartition(current) !== input.projectId
      || current.character?.character_id !== work.character?.character_id || JSON.stringify(current.character?.ref ?? null) !== JSON.stringify(work.character?.ref ?? null))
      throw memoryErrors.forbidden("Work or authority changed during memory write", { key: "workbench.assistant.error.memory-stopped" });
    if (scope) {
      const permitted = (target: "personal" | "project") => {
        const prefs = input.memory.prefsFor(input.actorId, target, target === "personal" ? null : projectId);
        if (!prefs.enabled) throw memoryErrors.off("Memory disabled in this scope", { key: "workbench.assistant.error.memory-off" });
        if (!formationAllowed(input.memory.prefsFor(input.actorId, "personal", null), prefs)) {
          if (suggesting) throw memoryErrors.off("Memory suggestions disabled", { key: "workbench.assistant.error.memory-suggestions-off" });
          throw assistantErrors.invalid("Memory formation disabled", { key: "workbench.assistant.error.memory-formation-off" }, { reason: "formation-off" });
        }
        return consumerAccess(prefs, "assistant", undefined, "explicit").allowed;
      };
      if (!permitted(scope === "personal" ? "personal" : "project") || projectId && !permitted("project"))
        throw memoryErrors.forbidden("Memory write not permitted", { key: "workbench.assistant.error.memory-write-denied" });
      if (suggesting && !input.memory.prefsFor(input.actorId, scope === "personal" ? "personal" : "project", scope === "personal" ? null : projectId).learn_from_work)
        throw memoryErrors.forbidden("Learning from work disabled", { key: scope === "project" ? "workbench.assistant.error.project-learning-off" : "workbench.assistant.error.personal-learning-off" }, { reason: "suggestion-off", scope });
    }
    if (scope && owner && !input.memory.sourceAllowed(input.actorId, scope, owner, sources))
      throw memoryErrors.forbidden("Memory source forgotten", { key: "workbench.assistant.error.memory-forgotten" });
    if (changeTarget && !consumerAccess(input.memory.prefsFor(input.actorId, changeTarget.scope, changeTarget.project), "assistant", undefined, "explicit").allowed)
      throw memoryErrors.forbidden("Assistant cannot edit this memory", { key: "workbench.assistant.error.memory-edit-denied" });
  };
  const bindChangeTarget: NonNullable<MemoryServicePorts["bindChangeTarget"]> = target => {
    const expectedOwner = target.scope === "personal" ? input.actorId : target.scope === "character" && input.caller.character && projectId
      ? characterOwner(projectId, input.caller.character.id) : target.scope === "project" ? projectId : null;
    if (!expectedOwner || target.owner !== expectedOwner || target.project !== (target.scope === "personal" ? null : projectId)
      || changeTarget && !isDeepStrictEqual(changeTarget, target)) throw memoryErrors.forbidden("Memory target outside this work", { key: "common.error.forbidden" });
    changeTarget = { ...target };
    assertCurrent();
  };
  const beforeEffect = async () => {
    assertCurrent();
    if (sources.length && (!scope || !owner || !input.sources || !await input.sources.check({
      actor_id: input.actorId, project_id: projectId, consumer: "assistant", current_scene: "assistant", source_use: "explicit", purpose: "management",
      ...(work.session_id ? { session_id: work.session_id } : {}), ...(input.caller.character ? { character_id: input.caller.character.id } : {}),
    }, { app_id: PROLOGUE_APP_ID, target: { scope: scope === "personal" ? "user" : scope, owner }, signal,
      identities: sources.map(({ text: _text, ...identity }) => identity) }))) throw memoryErrors.forbidden("Original input withdrawn or inaccessible", { key: "workbench.assistant.error.memory-withdrawn" });
    assertCurrent();
  };
  try {
    signal.throwIfAborted();
    if (selectSources) {
      const available = await input.spoken();
      originals = [...available].reverse().map(source => source.text);
      sources = selectSources(available);
      for (const source of sources) sourceIds.add(source.event_id);
      bound = true;
      if ([...withdrawals].some(eventId => sourceIds.has(eventId))) cancelSource();
      withdrawals.clear();
    }
    await beforeEffect();
    const memory = checked ? input.controlled({ beforeEffect, assert_current: assertCurrent }, bindChangeTarget, true)
      : input.controlled({ beforeEffect, assert_current: assertCurrent }, bindChangeTarget);
    if (!memory) throw memoryErrors.unavailable("Controlled memory service missing", { key: "common.error.unavailable" });
    return { memory, dispose, sources, originals, caller: { ...input.caller, operation_id: call.operation_id, signal,
      ...(work.session_id ? { session_id: work.session_id } : {}) } };
  } catch (error) { dispose(); throw error; }
}

/**
 * The round's memory tools follow the current read and formation permissions. Keeping and forgetting rest on the person's
 * own words and wishes. A delegated sub-task can read what is kept and suggest under the same permissions.
 */
export function assistantMemoryTools(input: AssistantMemoryToolsInput): AgentMemoryTools | undefined {
  const { memory, work, projectId, caller } = input;
  const personal = memory.prefsFor(input.actorId, "personal", null), project = projectId ? memory.prefsFor(input.actorId, "project", projectId) : null;
  // 允许记住 is set on the personal page and holds everywhere: off there, no project of theirs forms anything either.
  const formsPersonal = formationAllowed(personal, personal), formsProject = !!project?.enabled && formationAllowed(personal, project);
  const mayRead = consumerAccess(personal, "assistant", undefined, "explicit").allowed
    || !!project && consumerAccess(project, "assistant", undefined, "explicit").allowed;
  if (!mayRead && !formsPersonal && !formsProject) return undefined;
  // Suggesting is its own switch per scope: a project's work suggests for that project only where the person allows it.
  const mayPropose = (formsPersonal && personal.learn_from_work) || (formsProject && project!.learn_from_work);
  const propose: AgentMemoryTools["propose"] = async (request, call) => {
    const invocation = await memoryInvocation(input, call, request.scope, sources => sources, true), { sources } = invocation;
    try {
      const candidate = await invocation.memory.propose({ ...invocation.caller, source_use: "explicit" }, { scope: request.scope, text: request.text, kind: request.scope === "project" ? "convention" : "preference", applies: request.applies.trim() ? { task: cutHead(request.applies.trim(), 200) } : {},
        basis: "inferred", why: request.why, from: "work" }, sources.length ? { sources: sources.map(({ event_id, version }) => ({ event_id, version })) } : {});
      return { candidate_id: candidate.candidate_id, note: "memorySuggested" };
    } finally { invocation.dispose(); }
  };
  return {
    ...(mayPropose ? { propose } : {}),
    ...(work.delegated_by || !formsPersonal && !formsProject ? {} : { remember: async (request: Parameters<NonNullable<AgentMemoryTools["remember"]>>[0], call: ToolControl) => {
      if (request.scope === "character" && !caller.character) throw assistantErrors.scope("Character memory requires a character", { key: "workbench.assistant.error.no-character" }, { reason: "no-character" });
      // Calling remember is the model's judgment that the person asked to keep this. “You said” is the person's only when the text is found word for word in one message they typed
      // in this work: the gate judges it against these saved messages (not against the quote the model gives), and what is kept is that whole message as they wrote it.
      // A paraphrase or anything not in their messages is the Assistant's own suggestion, which waits for the person.
      const invocation = await memoryInvocation(input, call, request.scope, sources => {
        const latest = [...sources].reverse(), said = theirMessage(request.text, latest.map(source => source.text));
        // A later explicit request is a new authorization: unrelated historical inputs do not become this memory's sources.
        return said === null ? sources : latest.filter(source => theirMessage(request.text, [source.text]) !== null).slice(0, 1);
      }), { sources: selected, originals } = invocation;
      try {
        const result = await invocation.memory.write({ ...invocation.caller, ...(request.replaces ? { context_selection: true } : {}) }, { scope: request.scope, text: request.text, said: request.said, ...(request.kind ? { kind: request.kind } : {}), ...(request.replaces ? { replaces: request.replaces } : {}),
          ...(request.expires_at ? { expires_at: request.expires_at } : {}) },
          { originals, ...(selected.length ? { sources: selected.map(({ event_id, version }) => ({ event_id, version })) } : {}) });
        // Only what really went into memory counts as kept; the reply must say what happened instead.
        if (result.outcome === "refused") throw assistantErrors.invalid("Memory service refused the write", { key: "workbench.assistant.error.memory-refused" });
        // Only the outcome: why the gate held it is the person's to read on the card, not a rule for the model to repeat (specs/ai-input-receipts D32).
        // A suggestion means 允许记住 is on for this scope (the memory service refuses outright when it is off), so the model is told that too, rather than guessing a reason (D32-b).
        // BL-323: the card from this controlled write is the outcome; no second list read or unrelated card can replace it.
        if (result.outcome === "candidate") return { memory_id: "", scope: request.scope,
          candidate_id: result.candidate!.candidate_id, note: "memoryCandidate" as const };
        const memory = result.memory!;
        const kept = { memory_id: memory.memory_id, scope: request.scope };
        if (result.outcome !== "duplicate") return kept;
        const note = { expired: "memoryExpired", disabled: "memoryDisabled", active: "memoryDuplicate" } as const;
        return { ...kept, note: note[memoryDuplicateState(memory, new Date())] };
      } finally { invocation.dispose(); }
    } }),
    list: async call => {
      const invocation = await memoryInvocation(input, call);
      try {
        const items = (await invocation.memory.list({ ...invocation.caller, context_selection: true }, { scope: "all" })).items;
        call.signal.throwIfAborted();
        return items.filter(item => item.state === "active").map(item => ({ memory_id: item.memory_id, scope: item.scope, text: item.text }));
      } finally { invocation.dispose(); }
    },
    ...(work.delegated_by || !mayRead ? {} : { forget: async (memoryId: string, call: ToolControl) => {
      // Forgetting is switching off, in the Assistant's name: it is no longer used, stays the person's to switch back on or delete in settings.
      const invocation = await memoryInvocation(input, call);
      try { await invocation.memory.change({ ...invocation.caller, context_selection: true }, { memory_id: memoryId, action: "disable" }); return { forgotten: true, note: "memoryForgotten" as const }; }
      catch (error) { if (error instanceof ActionError && error.code === "memory.not_found") return { forgotten: false }; throw error; }
      finally { invocation.dispose(); }
    } }),
    // The person asking is the consent (user decision 61, their answer of 2026-12-05 「助理直接抹」), so only a round their own input started
    // has it: not a delegated work, and not one the Host started itself, whose words may be anyone's. The same erase as the directory's
    // memory.erase, and the same one permission check (`memoryEditCheck` for the Assistant's own call): only their own space, nothing else.
    ...(work.delegated_by || !mayRead || input.hostStarted ? {} : { erase: async (request: { memory_id: string; passage: string }, call: ToolControl) => {
      const invocation = await memoryInvocation(input, call, undefined, undefined, false, true);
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

/** A platform memory candidate as the Assistant's work view has always shown it. */
export function assistantCandidate(candidate: MemoryCandidate): AssistantMemoryCandidate {
  return { candidate_id: candidate.candidate_id, work_id: candidate.work?.work_id ?? "", work_title: candidate.work?.title ?? "", scope: candidate.scope,
    ...(candidate.project_id ? { project_id: candidate.project_id } : {}), text: candidate.text, why: candidate.why, applies: candidate.applies.task ?? "",
    state: candidate.state, version: candidate.version, created_at: candidate.created_at, ...(candidate.memory_id ? { memory_id: candidate.memory_id } : {}),
    ...(candidate.from === "gate" && candidate.hold_reason ? { held: candidate.hold_reason } : {}) };
}
