import { randomUUID } from "node:crypto";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { AgentMemorySourceRef, AgentMemorySourceSnapshot, AgentMemoryUseReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import type {
  MemoryApplies, MemoryBasis, MemoryBatchRequest, MemoryCandidate, MemoryCandidateDecision, MemoryCardAccess, MemoryCardChange, MemoryCardChangeResult, MemoryCategory, MemoryChange, MemoryChangeKind, MemoryChangesQuery,
  MemoryChangeRecord, MemoryChangeRequest, MemoryChangeResult, MemoryConversation, MemoryEvidence, MemoryEvidenceInput, MemoryForgetting, MemoryFormalKind,
  MemoryHistoryResponse, MemoryItem, MemoryKept, MemoryNameGiven, MemoryKind, MemoryListRequest, MemoryListResponse,
  MemoryOperationsQuery, MemoryPageRequest, MemoryPageResponse, MemoryPair, MemoryPrefs,
  MemoryRecallRequest, MemoryRecallResponse,
  MemoryScope, MemorySignalReport, MemorySignalResult, MemoryNightCalls, MemoryWaitingQuestion, MemorySpaces, MemoryUndoPlan, MemoryUpkeepReport,
  MemoryWriteRequest, MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type CardReader, createMemoryCards, type MemoryCardsApi } from "./cards.js";
import { createMemoryCandidates, type MemoryCandidatesApi, type ProposalInput, type ProposalOptions } from "./candidates.js";
import { createMemoryConversations, type MemoryConversationsApi, type MemoryConversationState } from "./conversations.js";
import { lastKnownOf, LOOKED_BY_PERSON, memoryActor, memoryUses, sessionWork, memoryNamesSince, workOf } from "./facts.js";
import { createMemoryForgetting, createMemoryPromotion, createSpaceClear, type MemoryForgettingApi, type MemoryForgettingPhase, type MemoryPromotionApi } from "./forgetting.js";
import { createMemoryLearning, type LocatedMemory } from "./formation.js";
import { accountsOf, type MatterRound } from "./matters.js";
import { createIntroductions, type MemoryIntroductionsApi } from "./introduction.js";
import { createNightlyCalls, type MemoryNightlyApi, tellOfNight } from "./nightly.js";
import { createPatternBasis, patternsOn, type PatternBasisApi } from "./pattern-basis.js";
import { createMemoryPatterns, keepGuess } from "./patterns.js";
import { withoutPattern } from "./policy.js";
import { createMemoryOperations, recordingBackend, type MemoryOperations } from "./operations.js";
import { createMemoryPreferences, type MemoryPreferencesApi } from "./preferences.js";
import { createMemoryForgetSoon, type MemoryForgetSoonApi } from "./forget-soon.js";
import { createHabitLearning, type HandledThing } from "./habits.js";
import { createMemoryLayouts, type MemoryLayoutsApi, type TextChange } from "./layouts.js";
import { createMemoryRenames, type MemoryRenamesApi, type NamedThing } from "./renames.js";
import { createMemoryResume, type MemoryResumeResult } from "./resume.js";
import { createMemoryScopeCommands, skippedHere, viewedSpaces, type Located, type MemoryHabitsRequest, type MemoryRunRecipe, type MemoryRunRequest, type MemoryScopeCommandsApi } from "./scope-commands.js";
import { createMemoryBatch, createMemorySessionClear, type MemorySessionClearApi } from "./session-clear.js";
import { memoryInputSource, readMemoryInputSource, type MemoryInputIdentity } from "./sources.js";
import { bindableSpaces, readableBy, usedIn, spaceOf } from "./spaces.js";
import { refusedAsNothing, formatMemoryDate, memoryErrors, personOnly, withoutKeys, type MemoryCaller, type MemoryServicePorts } from "./support.js";
import { createMemoryUpkeep, type MemoryUpkeepOptions } from "./upkeep.js";
import { isMemoryForgotten } from "./upkeep-steps.js";
import { createMemoryWrites } from "./writes.js";

export { applies } from "./facts.js";
export { type MemoryBackendCandidate, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemoryCandidatePort, type MemoryServicePorts } from "./support.js";
export { type MemoryLearned, type MemoryLearningResult, type MemoryProposal } from "./formation.js";
export { SIGNAL_THRESHOLD } from "./writes.js";

const INCOGNITO_REASON = "This was not added to long-term memory because of incognito mode.";

/** Platform memory service facade over the cohesive domain modules. */
export class MemoryService {
  private readonly preferences: MemoryPreferencesApi;
  private readonly conversations: MemoryConversationsApi;
  private readonly operations: MemoryOperations;
  private readonly filing: MemoryCardsApi;
  private readonly scopeCommands: MemoryScopeCommandsApi;
  private readonly learning: ReturnType<typeof createMemoryLearning>;
  private readonly patternBasis: PatternBasisApi;
  private readonly nightly: MemoryNightlyApi;
  private readonly introductions: MemoryIntroductionsApi;
  private readonly renames: MemoryRenamesApi;
  private readonly layouts: MemoryLayoutsApi;
  private readonly promotions: MemoryPromotionApi;
  private readonly forgetting: MemoryForgettingApi;
  private readonly maintenance: ReturnType<typeof createMemoryUpkeep>;
  private readonly candidateFacts: MemoryCandidatesApi;
  private readonly writes: ReturnType<typeof createMemoryWrites>;
  private readonly batch: ReturnType<typeof createMemoryBatch>;
  readonly sessionClear: MemorySessionClearApi;
  /** Forgetting that can be taken back for a minute; what is left of it is removed by `resumeUnfinished`. */
  private readonly soon: MemoryForgetSoonApi;
  /** Carries on with accepted deletions that a stop cut short, and with those whose minute is over (at start, then, and before each upkeep). */
  readonly resumeUnfinished: (caller: MemoryCaller) => Promise<MemoryResumeResult>;

  constructor(private readonly ports: MemoryServicePorts) {
    const now = ports.now ?? (() => new Date());
    const newId = ports.newId ?? (() => randomUUID());
    this.operations = createMemoryOperations(ports.ledger, newId, now);
    ports = { ...ports, backend: recordingBackend(ports.backend, this.operations.flush) };
    const date = (at?: string) => formatMemoryDate(ports.locale, ports.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, at ?? now());
    const recordChange = (caller: MemoryCaller, input: { kind: MemoryChangeKind; spaces: MemorySpaces; memory_id: string | null; text: string;
      by: MemoryChange["by"]; rule: string | null; policy?: MemoryChange["policy"]; trigger_evidence?: MemoryEvidence[]; reason: string | null; undo: MemoryUndoPlan | null; applied_version?: number;
      content?: MemoryChangeRecord["content"]; memory_kind?: MemoryChangeRecord["memory_kind"]; character_id?: string | null; expires_at?: string | null; pattern?: true; filed?: MemoryChange["filed"] }): MemoryChangeRecord => {
      // What a change does not touch is as it was last noted.
      const memory_kind = input.memory_kind ?? (input.memory_id ? this.lastKnown(input.memory_id).kind : undefined);
      const record: MemoryChangeRecord = {
        change_id: caller.operation_id ? `change-${caller.operation_id}:${input.kind}:${input.memory_id ?? "all"}` : `change-${newId()}`,
        ...(caller.operation_id ? { operation_id: caller.operation_id } : {}), ...(caller.session_id && !caller.person ? { session_id: caller.session_id } : {}), ...(input.applied_version !== undefined ? { applied_version: input.applied_version } : {}),
        actor_id: caller.actor_id, kind: input.kind, memory_id: input.memory_id, spaces: input.spaces, ...(memory_kind ? { memory_kind } : {}), ...(input.character_id !== undefined ? { character_id: input.character_id } : {}),
        text: input.text, by: input.by, rule: input.rule,
        ...(input.policy ? { policy: input.policy } : {}), ...(input.trigger_evidence?.length ? { trigger_evidence: input.trigger_evidence } : {}),
        reason: input.reason, work: workOf(caller), at: now().toISOString(), undoable: !!input.undo, state: "active", undo: input.undo,
        ...(input.content ? { content: input.content } : {}), ...(input.pattern ? { pattern: true as const } : {}), ...(input.filed ? { filed: input.filed } : {}),
      };
      const existing = ports.ledger.change(record.change_id);
      // A retry answers with the change first recorded; the words the log left out are the ones this same call applied.
      if (existing && input.kind !== "cleared") return existing.content
        ? { ...existing, text: record.text, reason: record.reason, ...(record.trigger_evidence ? { trigger_evidence: record.trigger_evidence } : {}) } : existing;
      ports.ledger.transaction(() => {
        // What an undo takes back is marked so with the undo's own line, not after it.
        const undoing = caller.operation_id ? this.operations.undoing(caller) : undefined, undone = undoing ? ports.ledger.change(undoing) : null;
        const steps = this.operations.take(caller);
        ports.ledger.saveChange({ ...record, ...(steps ? { steps } : {}) });
        if (input.memory_id && input.expires_at !== undefined) {
          ports.ledger.savePrefsNote(caller.actor_id, "memory-expiry", input.memory_id, { expires_at: input.expires_at });
        }
        if (undone) ports.ledger.saveChange({ ...undone, state: "undone", undone_by: record.by, undoable: false });
      });
      return record;
    };
    const isForgotten = (kind: "memory" | "memory-candidate", id: string) => this.forgetting.hidden(kind, id);
    const recordClear = (caller: MemoryCaller, spaces: MemorySpaces, removed: number): void => {
      recordChange(caller, { kind: "cleared", spaces, memory_id: null, text: "", by: "person", rule: null, undo: null,
        reason: tryUiText("workbench.memory.change.cleared", { count: removed }) ?? `Cleared ${removed} memories` });
    };
    const recordKept = (caller: MemoryCaller, { memory_id, spaces, version }: { memory_id: string; spaces: string[]; version: number }): void => {
      recordChange(caller, { kind: "spaces", spaces, memory_id, text: "", by: "person", rule: null, reason: null, undo: null, applied_version: version });
    };
    const lastSpaces = (memoryId: string): MemorySpaces => [...this.lastKnown(memoryId).spaces];
    const recordRemoved = (caller: MemoryCaller, memory_id: string): void => {
      recordChange(caller, { kind: "removed", spaces: lastSpaces(memory_id), memory_id, text: "", by: "person", rule: null, reason: null, undo: null });
    };

    this.preferences = createMemoryPreferences(ports.ledger);
    this.conversations = createMemoryConversations(ports.ledger, () => ports.now?.() ?? new Date(), ports.answersTo);
    this.nightly = createNightlyCalls(ports.ledger, now, ports.timeZone);
    this.patternBasis = createPatternBasis(ports.ledger, now);
    this.filing = createMemoryCards({ ledger: ports.ledger, backend: ports.backend, ...(ports.cards ? { cards: ports.cards } : {}), now, newId, rests: actorId => this.patternBasis.rests(actorId), keptOut: caller => skippedHere({ conversations: this.conversations }, caller), bindable: caller => this.bindableSpaces(caller) });
    const cards = this.filing;
    this.promotions = createMemoryPromotion({ ledger: ports.ledger, now, prefsIn: this.preferences.prefsIn,
      cardEverywhere: (actor_id, cardId) => cards.chosen({ actor_id, project_id: null, consumer: "ui", person: true }, cardId)?.everywhere === true });
    this.forgetting = createMemoryForgetting({ ...ports, operations: this.operations });
    this.scopeCommands = createMemoryScopeCommands({
      beforeEffect: ports.beforeEffect, assertCurrent: ports.assertCurrent, backend: ports.backend, ledger: ports.ledger,
      preferences: this.preferences, conversations: this.conversations, patternBasis: this.patternBasis, access: ports.access, cards, operations: this.operations, forgetting: this.forgetting, now, newId,
      timeZone: ports.timeZone, locale: ports.locale, limits: ports.managementPages, sourceSession: ports.sourceSession,
      importEntry: (caller, spaces, item, origin) => this.writes.commit(caller, { spaces, character: item.character ?? null, text: item.text, kind: item.kind, applies: item.applies,
        expires_at: item.expires_at, source: "imported", ...(item.source === "auto" ? { noted: true as const } : {}), basis: item.basis, evidence: [], approved_by: null, origin,
        retainedMeta: { classification: withoutPattern(item.classification), session_ref: item.session_ref, namespace: item.namespace } }),
      clear: createSpaceClear({ ledger: ports.ledger, backend: ports.backend, operations: this.operations, forgetting: this.forgetting, now, beforeEffect: ports.beforeEffect, assertCurrent: ports.assertCurrent, recordKept }),
      recordClear,
      countPending: async (caller, spaces) => (await this.candidateFacts.list(caller, spaces ? { spaces } : {})).length,
    });
    this.candidateFacts = createMemoryCandidates({
      ...ports, cards, operations: this.operations, scopes: this.scopeCommands, preferences: this.preferences,
      promotions: this.promotions, now, date, isForgotten, recordChange,
    });
    this.writes = createMemoryWrites({
      ...ports, cards, conversations: this.conversations, patternBasis: this.patternBasis, operations: this.operations, scopes: this.scopeCommands, preferences: this.preferences,
      promotions: this.promotions, forgetting: this.forgetting, candidates: this.candidateFacts,
      now, date, isForgotten, recordChange,
    });
    const clearedAt = (actorId: string, space: string) => this.conversations.spaceClearedAt(actorId, space), habits = createHabitLearning({ ledger: ports.ledger, preferences: this.preferences, scopes: this.scopeCommands,
      keep: (caller, habit) => keepGuess({ ledger: ports.ledger, backend: ports.backend, cards, recordChange, beforeEffect: ports.beforeEffect, now, newId }, caller, habit),
      stands: actorId => this.patternBasis.stands(actorId), clearedAt, givenAtNight: actorId => this.givenAtNight(actorId) });
    this.renames = createMemoryRenames({ ledger: ports.ledger, cards, habits, clearedAt, now });
    this.layouts = createMemoryLayouts({ ledger: ports.ledger, habits, clearedAt, now });
    this.introductions = createIntroductions({ ledger: ports.ledger, backend: ports.backend, cards, recordChange, beforeEffect: ports.beforeEffect, now, newId, preferences: this.preferences, scopes: this.scopeCommands,
      givenAtNight: actorId => this.givenAtNight(actorId), undo: (caller, changeId) => this.writes.undo(this.operations.child(caller, `introduction:${changeId}`), changeId) });
    this.maintenance = createMemoryUpkeep({
      givenAtNight: actorId => this.givenAtNight(actorId),
      backend: ports.backend, ledger: ports.ledger, operations: this.operations, promotions: this.promotions,
      beforeEffect: ports.beforeEffect, assertCurrent: ports.assertCurrent,
      scopes: this.scopeCommands, preferences: this.preferences, candidates: this.candidateFacts,
      timeZone: ports.timeZone, startedAt: ports.startedAt, now, newId, recordChange, projectExists: ports.projectExists,
      nightly: this.nightly, renames: this.renames, layouts: this.layouts, introductions: this.introductions, patterns: createMemoryPatterns({ ledger: ports.ledger, backend: ports.backend, operations: this.operations, cards, basis: this.patternBasis, recordChange, isForgotten: id => isForgotten("memory", id), beforeEffect: ports.beforeEffect, now, newId }),
      disableMemory: (caller, memoryId) => this.writes.change(caller, { memory_id: memoryId, action: "disable" }),
    });
    this.sessionClear = createMemorySessionClear({
      ...ports, scopes: this.scopeCommands, forgetting: this.forgetting, newId, now, recordRemoval: recordRemoved, conversations: this.conversations,
    });
    this.batch = createMemoryBatch({
      ...ports, operations: this.operations, scopes: this.scopeCommands, forgetting: this.forgetting, newId, now,
      record: (caller, item) => {
        const by = memoryActor(caller);
        if (item.action === "disable" && item.version !== undefined)
          ports.ledger.addRevision(item.memory_id, { version: item.version, change: "edited", by, at: now().toISOString() });
        const change = recordChange(caller, {
          kind: item.action === "remove" ? "removed" : "disabled", spaces: item.spaces ?? lastSpaces(item.memory_id), memory_id: item.memory_id,
          text: item.text, ...(item.version === undefined ? {} : { applied_version: item.version }), by, rule: null, reason: null,
          undo: item.action === "disable" && item.undoable ? { action: "enable" } : null,
        });
        return change.undoable ? change.change_id : undefined;
      },
    });
    this.soon = createMemoryForgetSoon({ basis: this.patternBasis, ledger: ports.ledger, operations: this.operations, scopes: this.scopeCommands, lastKnown: id => this.lastKnown(id), now, startedAt: ports.startedAt ?? now().toISOString(),
      bindEditTargets: ports.bindEditTargets, beforeEffect: ports.beforeEffect, assertCurrent: ports.assertCurrent,
      remove: (caller, memory_id) => this.writes.change(caller, { action: "remove", memory_id }), takenBack: (caller, id) => this.introductions.takenBack(caller, id, true) });
    this.resumeUnfinished = createMemoryResume({
      soon: this.soon,
      ledger: ports.ledger, operations: this.operations, change: this.writes.change, eraseAgain: this.writes.eraseAgain, eraseMessages: this.writes.eraseMessages,
      undo: async (caller, changeId) => { const undone = await this.writes.undo(caller, changeId); await this.introductions.takenBack(caller, ports.ledger.change(changeId)?.memory_id); return undone; },
      recordMissed: this.maintenance.recordMissed, clear: this.scopeCommands.clear, recordPaused: this.batch.recordPaused,
      finishDecision: this.forgetting.finish, recordRemoved, projectExists: ports.projectExists,
    });
    this.learning = createMemoryLearning({
      backend: ports.backend, ledger: ports.ledger, scopes: this.scopeCommands, cards, preferences: this.preferences, conversations: this.conversations, nightly: this.nightly, access: ports.access, operations: this.operations,
      now, beforeEffect: ports.beforeEffect, bindFormationSources: ports.bindFormationSources, sourceAllowed: this.promotions.sourceAllowed,
      isForgotten, offer: (caller, input) => this.writes.offer(caller, input), saidByThem: (caller, memoryId, said) => this.candidateFacts.saidByThem(caller, memoryId, said),
    });
  }

  get promotion() { return this.promotions.capability; }
  isForgotten(kind: "memory" | "memory-candidate", id: string): boolean { return this.forgetting.hidden(kind, id); }
  /** One synchronous read for one operation's decision. Never hold it across a wait. */
  forgettingPhase(): MemoryForgettingPhase {
    const phase = this.forgetting.readPhase();
    return { isForgotten: phase.hidden, cleanupPending: phase.pending };
  }
  sourceAllowed(actor: string, refs: readonly AgentMemorySourceRef[]): boolean { return this.promotions.sourceAllowed(actor, refs); }
  /** Of these messages, those a memory may rest on: one with a provider's key in it is none (`support.ts`). */
  withoutKeys<Source extends { readonly text: string }>(caller: MemoryCaller, sources: readonly Source[]): Promise<Source[]> { return withoutKeys(this.ports.backend, caller, sources); }
  /**
   * Whether an AI in another conversation may be shown these words of an earlier one: not what was said while that was in 无痕, or before it was
   * turned off, or before they had what was learned there forgotten, and not a message of theirs a memory they forgot rests on, or one they keep out of the conversation it is for (本次对话不用). `inputs`: which message it is, or for an AI's answer
   * each one it answers. `asking`: the conversation it is for.
   */
  mayBeShownLater(said: { actor_id: string; session_id: string; at: string; inputs: readonly Omit<MemoryInputIdentity, "actor_id">[]; asking?: string }): boolean {
    const { actor_id, session_id, at, inputs, asking } = said, out = this.keptOutOf(actor_id, asking);
    return !(out.size && inputs.some(input => out.has(memoryInputSource({ actor_id, ...input }).event_id))) && this.conversations.keeps({ actor_id, session_id, said_at: at }) && this.conversations.clearedAt(actor_id, session_id) < Date.parse(at) && (!inputs.length || this.promotions.sourceAllowed(actor_id, inputs.map(input => memoryInputSource({ actor_id, ...input }))));
  }
  /** The messages behind the memories the person keeps out of this conversation. */
  private keptOutOf(actorId: string, sessionId: string | undefined): ReadonlySet<string> {
    return new Set(sessionId === undefined ? [] : this.conversations.skipped(actorId, sessionId).flatMap(id => this.ports.ledger.sources(actorId, id).map(source => source.event_id)));
  }
  /**
   * Whether the person forgot what one of these sessions told, or a memory that rests on something said there, or keeps such a one out of the conversation
   * asking: what was drawn from the whole of it, as a title is, may tell it.
   */
  forgottenFrom(actorId: string, sessionIds: readonly string[], asking?: string): boolean {
    return sessionIds.some(id => this.conversations.clearedAt(actorId, id) > 0) || [...this.promotions.forgottenSources(actorId), ...this.keptOutOf(actorId, asking)].some(event_id => sessionIds.includes(readMemoryInputSource({ event_id, version: "1" })?.session_id ?? ""));
  }
  /** Which spaces this reader may bind now: the one rule every read is asked by, when it starts and again before it answers. */
  bindableSpaces(caller: Pick<MemoryCaller, "actor_id" | "project_id" | "consumer" | "plugin_id" | "for_plugin" | "session_id"> & { person?: boolean }, automatic = false): string[] {
    return bindableSpaces(caller, { prefsFor: this.preferences.prefsFor, access: this.ports.access, gives: this.conversations.gives }, automatic);
  }

  /**
   * At night the platform's own model is the Assistant (`MemoryReader`): what the person closed to that, all of it or a card, it is not shown. What a
   * plugin keeps for itself is no such thing: it is tidied like the rest, and stays that plugin's, also summed up. Nor is it shown what the person has
   * forgotten by then. A night asks several questions, so this is asked anew before each.
   */
  private givenAtNight(actorId: string): (one: Pick<Located, "entry" | "meta">) => boolean {
    const readers = new Map<string, ((one: Pick<Located, "entry" | "meta">) => boolean) | undefined>();
    const readerIn = (space: string) => {
      if (!readers.has(space)) {
        const reader = { actor_id: actorId, project_id: space === MEMORY_EVERYWHERE || space === PERSONAL_SPACE_PROJECT_ID ? null : space, consumer: "assistant" as const }, access = this.filing.access(reader);
        readers.set(space, this.bindableSpaces(reader).includes(space) ? ({ entry, meta }) => readableBy(reader, { ...meta, plugin_id: null }, access(entry.memory_id)) : undefined);
      }
      return readers.get(space);
    };
    const forgotten = this.forgetting.readPhase();
    return one => !forgotten.hidden("memory", one.entry.memory_id) && one.meta.spaces.some(space => readerIn(space)?.(one));
  }

  /** Where a memory is used, as the log last recorded it; none for one it does not know. */
  lastKnown(memoryId: string): { spaces: MemorySpaces; kind?: MemoryFormalKind } {
    const { spaces, kind } = lastKnownOf(this.ports.ledger, LOCAL_PERSON_ACTOR_ID, memoryId, this.ports.now?.() ?? new Date());
    return { spaces, ...(kind ? { kind } : {}) };
  }

  prefsFor(actorId: string, scope: MemoryScope, projectId: string | null): MemoryPrefs { return this.preferences.prefsFor(actorId, scope, projectId); }
  page(caller: MemoryCaller, request: MemoryPageRequest = {}): Promise<MemoryPageResponse> { return this.scopeCommands.page(caller, request); }
  list(caller: MemoryCaller, request: MemoryListRequest = {}): Promise<MemoryListResponse> { return this.scopeCommands.list(caller, request); }
  /**
   * Asked before each model request of a round that looked these up (`roundLookups`): refuses it once the person took one back from this
   * reader, by forgetting or stopping it, by where or for whom it is used, or by closing its card or the reader itself (C-09). Words they only
   * changed do not stop a round, nor does what an AI switched off itself.
   */
  assertStands(reader: MemoryCaller, memoryIds: readonly string[]): void {
    const phase = this.forgettingPhase(), access = this.filing.access(reader, "itself"), bindable = this.bindableSpaces(reader), spaces = reader.spaces ?? [];
    const now = (this.ports.now ?? (() => new Date()))();
    const stands = (id: string): boolean => {
      const { there, spaces: used, kind, character_id, switched } = lastKnownOf(this.ports.ledger, reader.actor_id, id, now);
      return there && !phase.isForgotten("memory", id) && usedIn(used, spaces) && readableBy(reader, { kind, spaces: used, plugin_id: null }, access(id))
        && !((switched?.kind === "disabled" && switched.by !== "assistant") || switched?.kind === "auto_disabled") && (!character_id || character_id === reader.character?.id);
    };
    if (!spaces.every(space => bindable.includes(space)) || !memoryIds.every(id => stands(id) && this.patternBasis.needs(reader.actor_id, id).every(stands)))
      throw memoryErrors.forbidden("A memory this round looked up was taken back", { key: "common.error.forbidden" });
  }
  history(caller: MemoryCaller, memoryId: string): Promise<MemoryHistoryResponse> { return this.scopeCommands.history(caller, memoryId); }
  recall(caller: MemoryCaller, request: MemoryRecallRequest = {}, options: { beforeEffect?: () => void | Promise<void>; readMode?: "explicit" | "task" } = {}): Promise<MemoryRecallResponse> { return this.scopeCommands.recall(caller, request, options); }
  /**
   * For a name found for them (`PromptDeclaration.memory_cards`). `asked_in`: the conversation it is asked for in, whose own choices hold as well as
   * those of the one being named (`session_id`). `stand` is asked right before the words are sent: false once the person took one of them back.
   */
  async habits(caller: MemoryCaller, { asked_in, ...request }: MemoryHabitsRequest & { asked_in?: string }): Promise<{ lines: string[]; memory_ids: string[]; stand(): boolean }> {
    const { actor_id } = caller, places = [...new Set([caller.session_id, asked_in].flatMap(id => id ? [id] : []))];
    const gives = () => places.every(session_id => this.conversations.gives({ actor_id, session_id }));
    const skipped = () => places.flatMap(id => this.skippedInSession(actor_id, id));
    if (!gives()) return { lines: [], memory_ids: [], stand: () => true };
    const { reader, habits } = await this.scopeCommands.habits({ ...caller, ...(places[0] ? { session_id: places[0], skipped: skipped() } : {}) }, request), ids = habits.map(one => one.memory_id);
    return { lines: habits.map(one => one.text), memory_ids: ids, stand: () => {
      if (!ids.length) return true;
      const out = skipped(), automatic = this.bindableSpaces(reader, true);
      if (!gives() || ids.some(id => out.includes(id)) || !reader.spaces!.every(space => automatic.includes(space))) return false;
      try { this.assertStands(reader, ids); return true; } catch { return false; }
    } };
  }
  /**
   * A name was given, with those at hand if there were any: it is shown beside each of them, and what the person makes of it is learned from (`cards`: where
   * that would go). Nothing is noted of a conversation that was ever in 无痕, the one that is named or the one it was asked for in, nor where nothing is to be learned from what they do.
   */
  noteName(caller: MemoryCaller, given: Omit<MemoryNameGiven, "at">, memoryIds: readonly string[], { asked_in, cards = [] }: { asked_in?: string; cards?: readonly string[] } = {}): void {
    const { actor_id } = caller, here = spaceOf(caller), { enabled, learn_from_ui } = this.preferences.prefsIn(actor_id, here);
    // One that was ever in 无痕 may be named after what was said then.
    if (!given.name.trim()) { this.dropName(given); return; }
    if (!enabled || !learn_from_ui || !this.preferences.formAllowed(actor_id, here) || [caller.session_id, asked_in].some(session_id => session_id && !this.conversations.keeps({ ...caller, session_id }))) return;
    this.ports.ledger.noteName(actor_id, { ...given, at: (this.ports.now?.() ?? new Date()).toISOString() }, memoryIds);
    this.renames.named(actor_id, given, cards);
  }
  private namesSince(): string { return memoryNamesSince(this.ports.now?.() ?? new Date()); }
  /** The names that went by a memory, the latest first, as they were given: in one place, or in all of them. */
  namesBy(actorId: string, memoryId: string, projectId?: string): MemoryNameGiven[] {
    if (this.forgetting.hidden("memory", memoryId)) return [];
    return this.ports.ledger.namesBy(actorId, memoryId, this.namesSince(), projectId);
  }
  /** What a thing's name went by, while it still has the name it was given and the person has not taken the habit back. */
  nameWentBy(actorId: string, thing: Pick<MemoryNameGiven, "by" | "project_id" | "kind" | "id">, name: string): string[] {
    const given = this.ports.ledger.nameOf(actorId, thing, this.namesSince());
    return given?.name === name ? given.memory_ids.filter(id => !this.forgetting.hidden("memory", id)) : [];
  }
  /** Whether an AI named it, and, if `title` says what it is called, that is still its name or the one the person gave it since. */
  nameGiven(actorId: string, thing: NamedThing, title?: string): boolean { return title === undefined ? this.renames.given(actorId, thing) !== undefined : this.renames.goesBy(actorId, thing, title); }
  /** What the person calls it now. */
  renamed(actorId: string, thing: NamedThing, now: string): void { this.renames.renamed(actorId, thing, now); }
  /** Whether a text of an AI's is held to compare the person's with (从改排版里学, `layouts.ts`). */
  textWritten(actorId: string, thing: HandledThing): boolean { return this.layouts.written(actorId, thing); }
  /** An AI wrote in it, and it reads like this now; `theirs`: which lines are the AI's. */
  wroteText(actorId: string, thing: HandledThing, text: string | undefined, did: "all" | readonly TextChange[], given?: readonly string[]): void { this.layouts.wrote(actorId, thing, text, did, given); }
  /** The person changed it since. */
  laidOut(actorId: string, thing: HandledThing, now: { title: string; text: string }): void { this.layouts.changed(actorId, thing, now); }
  dropText(thing: HandledThing): void { this.layouts.forget(LOCAL_PERSON_ACTOR_ID, thing); }
  dropName(thing: NamedThing): void { this.ports.ledger.dropName(thing); this.renames.forget(LOCAL_PERSON_ACTOR_ID, thing); }
  settleUses(receipt: AgentMemoryUseReceipt): void { this.ports.ledger.noteUses(memoryUses(receipt)); }
  /** What was kept or changed without the person in one conversation from `since` on, the latest first, each with where it is used by now. */
  async keptInSession(caller: MemoryCaller, session: { session_id: string }, since: string): Promise<MemoryKept[]> {
    const changes = await this.changes(caller, { session_id: session.session_id, since, limit: 20 });
    if (!changes.length) return [];
    return this.whereNow(caller, changes);
  }
  /**
   * What the night added, and what was drawn from a call of a plugin's, told once: under the first answer the person gets after it where it is used (`tellOfNight`), by whom that conversation is with
   * (`reader`), and where that page can take it back (`viewedSpaces`). Whoever asks draws it: what is asked for here is told nowhere else.
   */
  async addedAway(caller: MemoryCaller, reader: MemoryCaller, since: string): Promise<MemoryKept[]> {
    const here = viewedSpaces(reader, this.bindableSpaces(reader))!, told = tellOfNight(this.ports.ledger, caller.actor_id, spaces => usedIn(spaces, here), { conversation: reader.session_id!, since }, this.ports.now?.() ?? new Date());
    if (!told.changes.size) return [];
    const added = (await this.whereNow(caller, await this.changes(caller, { since: told.since, ids: new Set(told.changes.keys()), limit: 200 }))).map(one => ({ ...one, away: told.changes.get(one.change_id)! })), elsewhere = told.done();
    return added.filter(one => !elsewhere.has(one.change_id));
  }
  private async whereNow(caller: MemoryCaller, changes: readonly MemoryChange[]): Promise<MemoryKept[]> {
    const now = new Map((await this.list(caller)).items.map(item => [item.memory_id, item.spaces]));
    return changes.map(change => ({ ...change, now: now.get(change.memory_id ?? "") ?? null }));
  }
  /** What an answer in this conversation was given. Whoever asks has shown the conversation is theirs (`bindMemorySession`). */
  usedInSession(session: { session_id: string }): string[] { return this.ports.ledger.usedIn(sessionWork(session)); }
  async forRun(caller: MemoryCaller, request: MemoryRunRequest, unread?: (error: unknown) => void): Promise<MemoryRunRecipe | null> { return this.scopeCommands.forRun(caller, request, unread); }

  /** A round of this conversation was handed these when it looked them up. */
  noteOpened(actorId: string, sessionId: string, memoryIds: readonly string[]): void { this.conversations.noteOpened(actorId, sessionId, memoryIds); }

  /** What a conversation leaves in the person's memory and is given of it (无痕). */
  conversation(actorId: string, sessionId: string): MemoryConversation { return this.conversations.read(actorId, sessionId); }
  /** As it goes along when the work moves to another conversation. */
  conversationState(actorId: string, sessionId: string): MemoryConversationState { return this.conversations.state(actorId, sessionId); }
  saveConversation(caller: MemoryCaller, sessionId: string, choice: MemoryConversationState): MemoryConversation { return this.conversations.save(caller, sessionId, choice); }
  /** 本次对话不用: the memories the person keeps out of this conversation. */
  skippedInSession(actorId: string, sessionId: string): string[] { return this.conversations.skipped(actorId, sessionId); }
  skipInSession(caller: MemoryCaller, sessionId: string, memoryId: string, skip: boolean): string[] {
    this.conversations.skip(caller, sessionId, memoryId, skip);
    return this.skippedInSession(caller.actor_id, sessionId);
  }
  /** 移回列表: looked at now, by the person. */
  async look(caller: MemoryCaller, memoryIds: readonly string[]): Promise<{ memory_ids: string[] }> {
    personOnly(caller, "Only the person moves a memory back to the list");
    const wanted = new Set(memoryIds), found = (await this.list(caller)).items.filter(item => wanted.has(item.memory_id)), at = (this.ports.now?.() ?? new Date()).toISOString();
    this.ports.ledger.noteUses(found.map(item => ({ memory_id: item.memory_id, memory_version: item.version, work: LOOKED_BY_PERSON, work_id: null, at, consumer: "ui", title: "" })));
    return { memory_ids: found.map(item => item.memory_id) };
  }
  /** Whether what an AI heard here may be kept: `said_at` says when, and once 无痕 was on nothing is kept without it. */
  keeps(caller: MemoryCaller): boolean { return this.conversations.keeps(caller); }
  /** Whether the person had what was learned here, or in the whole space, forgotten since this was said. */
  clearedSince(caller: MemoryCaller, said_at: string): boolean { return this.conversations.clearedSince({ ...caller, said_at, space: spaceOf(caller) }); }
  /** Incognito prevents adding long-term memories, including on request. */
  private assertKept(caller: MemoryCaller): void {
    if (!this.conversations.keeps(caller)) throw memoryErrors.off(INCOGNITO_REASON, { key: "workbench.memory.error.incognito" }, { reason: "incognito" });
    // Heard before the person had what was learned here forgotten, and only now about to be kept.
    if (this.conversations.clearedSince({ ...caller, space: spaceOf(caller) })) throw memoryErrors.off("What was learned here was cleared since this was said", { key: "workbench.memory.error.cleared" }, { reason: "cleared" });
  }

  async write(caller: MemoryCaller, request: MemoryWriteRequest, options: { originals?: readonly string[]; sources?: readonly AgentMemorySourceRef[] } = {}): Promise<MemoryWriteResult> {
    if (!this.conversations.keeps(caller)) return { outcome: "refused", incognito: true, reason: tryUiText("workbench.memory.error.incognito") ?? INCOGNITO_REASON,
      applies_text: "", memory: null, candidate: null, change_id: null };
    this.assertKept(caller);
    const result = await this.writes.write(caller, request, options);
    this.patternWorded(caller, result.memory);
    return result.memory ? { ...result, memory: this.scopeCommands.shown(caller, result.memory) } : result;
  }
  async offer(caller: MemoryCaller, input: { text: string; kind: MemoryKind; applies?: MemoryApplies; basis: MemoryBasis; why: string; evidence?: MemoryEvidenceInput[]; from: MemoryCandidate["from"]; supersedes?: string | null; candidate_id?: string; candidate_version?: number }): Promise<MemoryWriteResult> { this.assertKept(caller); return this.writes.offer(caller, input); }
  async change(caller: MemoryCaller, request: MemoryChangeRequest, undoing = false): Promise<MemoryChangeResult> {
    if (request.action !== "disable" && request.action !== "remove" && request.action !== "erase")
      // Only words can be from before 无痕 was turned off.
      this.assertKept(request.text === undefined ? { ...caller, said_at: (this.ports.now?.() ?? new Date()).toISOString() } : caller);
    const beside = await this.tellingToo(caller, request), before = request.action === "restore" ? (await this.patternEntry(caller, request.memory_id))?.entry.text : undefined;
    // The person's own memories are theirs wherever they are used; an AI has its own reach.
    const of = (step: string): MemoryCaller => ({ ...caller, ...(caller.person ? { project_id: null } : {}), operation_id: `${caller.operation_id ?? randomUUID()}:${step}` });
    const each = async (step: string, action: "disable" | "enable") => { for (const memory_id of beside) await this.writes.change(of(`${step}:${memory_id}`), { action, memory_id }); };
    // What is erased is told by the account of its matter and by what was summed up from it too, which go out of use first: with the person's own erase they are forgotten, for a minute to
    // take it back; for an AI, that names one memory only, they are switched off, and their lines in the log put them back.
    const erases = request.action === "erase" && beside.length > 0;
    const also_forgotten = erases && caller.person ? await this.soon.forget(of("beside"), beside, { erased: request.memory_id }) : undefined;
    if (erases && !also_forgotten) await each("beside", "disable");
    const result = await this.writes.change(caller, request, undoing).catch(async error => {
      // Accepted, it is finished later whatever this call ended with, and they stay out of use with it. Stopped before that, what cannot be put back
      // here is dropped when its minute is over (`ForgetSoonPlan.erased`); why it stopped is what the caller is told.
      if (erases) try {
        const accepted = isMemoryForgotten(this.ports.ledger, request.memory_id);
        if (!accepted && also_forgotten) this.soon.takeBack(of("back"), also_forgotten.forget_id); else if (!accepted) await each("back", "enable");
      } catch { /* `error` says why it stopped. */ }
      throw error;
    });
    let { memory } = result;
    // Named itself, by the person or by an AI they asked to forget it, it is turned down; what only went along (`beside`) is not.
    if (request.action === "remove" || request.action === "disable" || request.action === "enable") this.patternBasis.declined(caller.actor_id, request.memory_id, request.action !== "enable");
    this.patternWorded(caller, memory);
    if (memory && before !== undefined && memory.text !== before) this.patternBasis.restored(caller.actor_id, memory.memory_id);
    // The person has it in use as it is, or where they say.
    if (memory?.pattern && caller.person && (request.action === "enable" || request.action === "spaces")) {
      this.patternBasis.accept(caller.actor_id, memory.memory_id, request.action === "enable" ? "use" : "places");
      if (request.action === "enable") memory = { ...memory, state: "active", state_reason: null };
    }
    // Put away, what tells it is too.
    if (!erases) await each("beside", "disable");
    return { ...result, ...(memory ? { memory: this.scopeCommands.shown(caller, memory) } : {}), ...(also_forgotten ? { also_forgotten } : {}) };
  }
  /**
   * What else tells what is erased or put away here, in the AI's words: the account of its matter, when it is erased or an AI puts it away for the person,
   * and what was summed up from it, when the person erases it. Otherwise that is out of use by itself (`PatternBasisApi.rests`).
   */
  private async tellingToo(caller: MemoryCaller, { action, memory_id, passage }: MemoryChangeRequest): Promise<string[]> {
    const { ledger } = this.ports, { actor_id } = caller, erases = action === "erase", sums = erases && !!caller.person && this.patternBasis.restingOn(actor_id, [memory_id]).length > 0;
    if (!erases && (action !== "disable" || caller.person) || !sums && !ledger.sources(actor_id, memory_id).length) return [];
    const located = await refusedAsNothing(this.scopeCommands.located(caller, { deciding: true, ...(caller.person ? { leaving: true } : {}) })), text = located.find(one => one.entry.memory_id === memory_id)?.entry.text;
    // An erase of what is not there is refused as it always is, and nothing goes out of use for it.
    if (text === undefined || passage !== undefined && [passage].flat().some(one => !text.includes(one.trim()))) return [];
    const entries = located.filter(one => caller.person || one.meta.state === "active").map(one => one.entry), { accounts } = accountsOf(ledger, actor_id, [memory_id], entries);
    return [...accounts, ...sums ? patternsOn(this.patternBasis, actor_id, [memory_id, ...accounts], entries).patterns : []];
  }
  /** A pattern as it is stored; undefined for any other memory. */
  private async patternEntry(caller: MemoryCaller, memoryId: string | null | undefined): Promise<LocatedMemory | undefined> {
    if (!memoryId || !this.patternBasis.of(caller.actor_id, memoryId)) return undefined;
    return (await this.scopeCommands.located({ ...caller, ...(caller.person ? { project_id: null } : {}) }, { deciding: true })).find(one => one.entry.memory_id === memoryId);
  }
  /** Whose words a pattern is in, told after every change to one: the person's stand by themselves. */
  private patternWorded({ actor_id }: MemoryCaller, memory: Pick<MemoryItem, "memory_id" | "source"> | null | undefined): void {
    if (memory && this.patternBasis.of(actor_id, memory.memory_id)) this.patternBasis.worded(actor_id, memory.memory_id, memory.source === "auto" || memory.source === "accepted");
  }

  /** `taken_back`: where it was told that these were kept, the person took that back. */
  async forget(caller: MemoryCaller, memoryIds: readonly string[], taken_back?: true): Promise<MemoryForgetting> {
    const forgetting = await this.soon.forget(caller, memoryIds, taken_back ? { taken_back } : {});
    for (const id of memoryIds) this.patternBasis.declined(caller.actor_id, id, true);
    return forgetting;
  }
  takeBack(caller: MemoryCaller, forgetId: string): { memory_ids: string[] } {
    const back = this.soon.takeBack(caller, forgetId);
    // One that another forgetting still holds, or that was put away before, stays turned down.
    const { leaving } = this.ports.ledger.forgetting.read();
    for (const id of back.memory_ids) if (!leaving.includes(id) && !this.isOff(caller.actor_id, id)) this.patternBasis.declined(caller.actor_id, id, false);
    return back;
  }

  /** Whether it was put away last, by the person or for them. */
  private isOff(actorId: string, memoryId: string): boolean { return lastKnownOf(this.ports.ledger, actorId, memoryId, this.ports.now?.() ?? new Date()).switched?.kind === "disabled"; }

  candidates(caller: MemoryCaller, filter: { spaces?: MemorySpaces; work_id?: string } = {}): Promise<MemoryCandidate[]> { return this.candidateFacts.list(caller, filter); }
  async propose(caller: MemoryCaller, input: ProposalInput, options: ProposalOptions = {}): Promise<MemoryCandidate> { this.assertKept(caller); return this.candidateFacts.propose(caller, input, options); }
  async accept(caller: MemoryCaller, candidateId: string, input: Omit<MemoryCandidateDecision, "candidate_id"> = {}): Promise<{ candidate: MemoryCandidate; memory: MemoryItem | null }> {
    const accepted = await this.candidateFacts.accept(caller, candidateId, input);
    this.patternWorded(caller, accepted.memory);
    return accepted;
  }
  discard(caller: MemoryCaller, candidateId: string, expectedVersion?: number): Promise<{ candidate: MemoryCandidate }> { return this.candidateFacts.discard(caller, candidateId, expectedVersion); }

  changes(caller: MemoryCaller, filter: MemoryChangesQuery & { session_id?: string; since?: string; ids?: ReadonlySet<string> } = {}): Promise<MemoryChange[]> { return this.scopeCommands.changes(caller, filter); }
  async undo(caller: MemoryCaller, changeId: string): Promise<{ change: MemoryChange }> {
    const id = this.ports.ledger.change(changeId)?.memory_id, before = await this.patternEntry(caller, id), off = before && this.isOff(caller.actor_id, id!), undone = await this.writes.undo(caller, changeId), after = before && await this.patternEntry(caller, id);
    // Taken back altogether, or in the AI's words again, or in the person's; and in earlier ones, which rest on what they did.
    if (before && !after && id) this.patternBasis.declined(caller.actor_id, id, true);
    // Put away or back by it, whoever had done that.
    if (after && this.isOff(caller.actor_id, id!) !== off) this.patternBasis.declined(caller.actor_id, id!, !off);
    if (after) this.patternWorded(caller, { memory_id: after.entry.memory_id, source: after.meta.source });
    if (after && after.entry.text !== before.entry.text) this.patternBasis.restored(caller.actor_id, after.entry.memory_id);
    await this.introductions.takenBack(caller, id);
    return undone;
  }

  worthLearning(caller: MemoryCaller, said: readonly string[]): boolean { return this.learning.worthLearning(caller, said); }
  /** What the person said in one conversation that may be drawn on once more, for what took several rounds. */
  matterMessages(caller: MemoryCaller, rounds: readonly MatterRound[]) { return this.learning.matterMessages(caller, rounds); }
  /** Home-level pre-check (wakes no project/plugin) for whether a nightly matter-accounting run is eligible. */
  accountEligibility(caller: MemoryCaller, rounds: readonly MatterRound[]) { return this.learning.accountEligibility(caller, rounds); }
  /** At night: one account of each matter that took several rounds of this conversation. */
  accountForMatters(caller: MemoryCaller, rounds: readonly MatterRound[]) { return this.learning.account(caller, rounds); }
  learningContext(caller: MemoryCaller) { return this.learning.context(caller); }
  learnFromWork(caller: MemoryCaller, input: { said: readonly string[]; sources?: readonly AgentMemorySourceSnapshot[]; earlier?: readonly AgentMemorySourceSnapshot[] }) { return this.learning.learn(caller, input); }

  signal(caller: MemoryCaller, report: MemorySignalReport): Promise<MemorySignalResult> { return this.writes.signal(caller, report); }
  async upkeep(caller: MemoryCaller, options: MemoryUpkeepOptions): Promise<MemoryUpkeepReport> {
    for (const error of (await this.resumeUnfinished(caller)).failures) options.onUnfinished?.(error);
    return this.maintenance.upkeep(caller, options);
  }
  /** What the person said of themselves, kept whole until the first night there is a model to sort it (117-6). */
  introductionWaits(caller: MemoryCaller, memoryId: string): Promise<void> { return this.introductions.waits(caller, memoryId); }
  lastUpkeep(actorId: string): MemoryUpkeepReport | null { return this.maintenance.lastUpkeep(actorId); }
  /** The one question most worth the person's word now: what was seen in what they did, which nobody else tells them of, then two memories at odds. */
  async firstWaiting(caller: MemoryCaller): Promise<{ question: MemoryWaitingQuestion | null }> {
    // The Assistant's alone, which writes the report. Other suggestions may repeat what a page said, and are only for the person.
    if (!caller.person && caller.consumer !== "assistant") return { question: null };
    // Of the place the report is for, and none where memories do not come up by themselves.
    const here = spaceOf(caller), { enabled, task_recall } = this.preferences.prefsIn(caller.actor_id, here), only = { spaces: [here] };
    if (!enabled || !task_recall) return { question: null };
    const habit = (await this.candidates(caller, only)).find(one => one.from === "signal");
    if (habit) return { question: { kind: "habit", text: habit.text, why: habit.why } };
    const pair = (await this.pairs(caller, only)).find(one => one.kind === "conflict");
    return { question: pair ? { kind: "pair", text: pair.a.text, other: pair.b.text, why: pair.why } : null };
  }
  /** How often the model was asked in the last night it was asked anything. */
  askedLast(actorId: string): MemoryNightCalls | null { return this.nightly.last(actorId); }
  pairs(caller: MemoryCaller, filter: { spaces?: MemorySpaces } = {}): Promise<MemoryPair[]> { return this.maintenance.pairs(caller, filter); }
  resolvePair(caller: MemoryCaller, pairId: string, keep: "a" | "b" | "both"): Promise<{ resolved: boolean }> { return this.maintenance.resolvePair(caller, pairId, keep); }

  cards(caller: MemoryCaller): MemoryCategory[] { personOnly(caller, "Only the person sees every category of memories"); return this.filing.view(caller); }
  /** 谁会翻: how far the cards of each memory let this reader at it, asked before an AI is handed one, and whether any card is open to it in full. */
  cardsFor(caller: CardReader): { access(memoryId: string): MemoryCardAccess; inFull: boolean } {
    return { access: this.filing.access(caller), inFull: this.filing.inFull(caller) };
  }
  /** Puts memories on a card or takes them off only where the person's page reaches them. */
  async changeCards(caller: MemoryCaller, request: MemoryCardChange): Promise<MemoryCardChangeResult> {
    const there = request.action === "file" || request.action === "unfile" ? new Set((await this.scopeCommands.list(caller)).items.map(one => one.memory_id)) : undefined;
    return this.filing.change(caller, request, ids => {
      if (ids.some(id => !there!.has(id))) throw memoryErrors.not_found("Memory not found in the current scope", { key: "workbench.memory.error.not-found" });
    });
  }

  async changeBatch(caller: MemoryCaller, request: MemoryBatchRequest) {
    const result = await this.batch.change(caller, request);
    if (caller.person && request.action === "remove") for (const { memory_id } of request.items) this.patternBasis.declined(caller.actor_id, memory_id, true);
    return result;
  }
  listOperations(caller: MemoryCaller, query: MemoryOperationsQuery) {
    personOnly(caller, "Only the person can list pending memory operations");
    caller.signal?.throwIfAborted();
    return this.operations.list(caller, query);
  }
  async clear(caller: MemoryCaller, spaces: MemorySpaces) {
    try { return await this.scopeCommands.clear(caller, spaces); }
    finally { this.layouts.clean(caller.actor_id, () => false); }
  }
  exportPackage(caller: MemoryCaller, spaces?: MemorySpaces) { return this.scopeCommands.exportPackage(caller, spaces); }
  importPackage(caller: MemoryCaller, spaces: MemorySpaces, pack: unknown) { return this.scopeCommands.importPackage(caller, spaces, pack); }
}
