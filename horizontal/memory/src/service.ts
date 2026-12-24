import { randomUUID } from "node:crypto";
import type { AgentMemorySourceRef, AgentMemorySourceSnapshot, AgentMemoryUseReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import type {
  MemoryApplies, MemoryBasis, MemoryBatchRequest, MemoryCandidate, MemoryChange, MemoryChangeKind,
  MemoryChangeRecord, MemoryChangeRequest, MemoryChangeResult, MemoryEvidence, MemoryEvidenceInput,
  MemoryHistoryResponse, MemoryItem, MemoryKind, MemoryListRequest, MemoryListResponse,
  MemoryOperationsQuery, MemoryPageRequest, MemoryPageResponse, MemoryPair, MemoryPrefs,
  MemoryPrefsChange, MemoryPrefsView, MemoryPreset, MemoryRecallRequest, MemoryRecallResponse,
  MemoryScope, MemorySignalReport, MemorySignalResult, MemoryUndoPlan, MemoryUpkeepReport,
  MemoryWriteRequest, MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createMemoryCandidates, type MemoryCandidatesApi, type ProposalInput, type ProposalOptions } from "./candidates.js";
import { memoryActor, memoryUses } from "./facts.js";
import { createMemoryForgetting, createMemoryPromotion, type MemoryForgettingApi, type MemoryForgettingPhase, type MemoryPromotionApi } from "./forgetting.js";
import { createMemoryLearning } from "./formation.js";
import { createMemoryOperations, recordingBackend, type MemoryOperations } from "./operations.js";
import { createMemoryPreferences, type AssistantMemoryPrefs, type MemoryPreferencesApi } from "./preferences.js";
import { createMemoryResume, type MemoryResumeResult } from "./resume.js";
import { createMemoryScopeCommands, type MemoryRunRecipe, type MemoryScopeCommandsApi } from "./scope-commands.js";
import { createMemoryBatch, createMemorySessionClear, type MemorySessionClearApi } from "./session-clear.js";
import { formatMemoryDate, memoryErrors, personOnly, projectOf, type MemoryCaller, type MemoryServicePorts } from "./support.js";
import { createMemoryUpkeep, type MemoryUpkeepOptions } from "./upkeep.js";
import { createMemoryWrites } from "./writes.js";

export { applies } from "./facts.js";
export { characterOwner, type MemoryBackendCandidate, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemoryCandidatePort, type MemoryServicePorts } from "./support.js";
export { type MemoryLearned, type MemoryLearningResult, type MemoryProposal } from "./formation.js";
export { SIGNAL_THRESHOLD } from "./writes.js";

/** What a memory was last used for names a piece of work, which may be another project's: only the person is told. */
const shownTo = (caller: MemoryCaller, item: MemoryItem): MemoryItem => caller.person ? item : { ...item, last_used: null };

/** Platform memory service facade over the cohesive domain modules. */
export class MemoryService {
  private readonly preferences: MemoryPreferencesApi;
  private readonly operations: MemoryOperations;
  private readonly scopeCommands: MemoryScopeCommandsApi;
  private readonly learning: ReturnType<typeof createMemoryLearning>;
  private readonly promotions: MemoryPromotionApi;
  private readonly forgetting: MemoryForgettingApi;
  private readonly maintenance: ReturnType<typeof createMemoryUpkeep>;
  private readonly candidateFacts: MemoryCandidatesApi;
  private readonly writes: ReturnType<typeof createMemoryWrites>;
  private readonly batch: ReturnType<typeof createMemoryBatch>;
  readonly sessionClear: MemorySessionClearApi;
  /** Carries on with accepted deletions that a stop cut short (at start, and before each upkeep). */
  readonly resumeUnfinished: (caller: MemoryCaller, projects: readonly string[]) => Promise<MemoryResumeResult>;

  constructor(private readonly ports: MemoryServicePorts) {
    const now = ports.now ?? (() => new Date());
    const newId = ports.newId ?? (() => randomUUID());
    this.operations = createMemoryOperations(ports.ledger, newId, now);
    ports = { ...ports, backend: recordingBackend(ports.backend, this.operations.flush) };
    const date = (at?: string) => formatMemoryDate(ports.locale, ports.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, at ?? now());
    const recordChange = (caller: MemoryCaller, input: { kind: MemoryChangeKind; scope: MemoryScope; owner: string; project_id?: string | null; memory_id: string | null; text: string;
      by: MemoryChange["by"]; rule: string | null; policy?: MemoryChange["policy"]; trigger_evidence?: MemoryEvidence[]; reason: string | null; undo: MemoryUndoPlan | null; applied_version?: number;
      content?: MemoryChangeRecord["content"] }): MemoryChangeRecord => {
      const record: MemoryChangeRecord = {
        change_id: caller.operation_id ? `change-${caller.operation_id}:${input.kind}:${input.memory_id ?? input.scope}` : `change-${newId()}`,
        ...(caller.operation_id ? { operation_id: caller.operation_id } : {}), ...(input.applied_version !== undefined ? { applied_version: input.applied_version } : {}),
        actor_id: caller.actor_id, owner: input.owner, kind: input.kind, memory_id: input.memory_id,
        scope: input.scope, project_id: projectOf(input.scope, input.owner, input.project_id ?? caller.project_id),
        text: input.text, by: input.by, rule: input.rule,
        ...(input.policy ? { policy: input.policy } : {}), ...(input.trigger_evidence?.length ? { trigger_evidence: input.trigger_evidence } : {}),
        reason: input.reason, work: caller.work ?? null, at: now().toISOString(), undoable: !!input.undo, state: "active", undo: input.undo,
        ...(input.content ? { content: input.content } : {}),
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
        if (undone) ports.ledger.saveChange({ ...undone, state: "undone", undone_by: record.by, undoable: false });
      });
      return record;
    };
    const isForgotten = (scope: MemoryScope, owner: string, kind: "memory" | "memory-candidate", id: string) =>
      this.forgetting.hidden({ scope, owner }, kind, id);

    const recordClear = (caller: MemoryCaller, scope: MemoryScope, owner: string, removed: number, complete: boolean): void => {
      recordChange(caller, { kind: "cleared", scope, owner, project_id: scope === "character" ? caller.project_id : null, memory_id: null,
        text: "", by: "person", rule: null, undo: null,
        reason: complete
          ? tryUiText("workbench.memory.change.cleared", { count: removed }) ?? `Cleared ${removed} memories`
          : tryUiText("workbench.memory.change.partially-cleared", { count: removed }) ?? `Partially cleared ${removed} memories` });
    };

    this.preferences = createMemoryPreferences(ports.ledger);
    this.promotions = createMemoryPromotion({ ledger: ports.ledger, now, prefs: this.preferences.prefsFor });
    this.forgetting = createMemoryForgetting({ ...ports, operations: this.operations });
    this.scopeCommands = createMemoryScopeCommands({
      beforeEffect: ports.beforeEffect, assertCurrent: ports.assertCurrent, backend: ports.backend, ledger: ports.ledger,
      preferences: this.preferences, operations: this.operations, forgetting: this.forgetting, now, newId,
      timeZone: ports.timeZone, locale: ports.locale, limits: ports.managementPages, sourceSession: ports.sourceSession,
      importEntry: (caller, scope, item, origin) => this.writes.commit(caller, { scope, text: item.text, kind: item.kind, applies: item.applies,
        expires_at: item.expires_at, source: "imported", basis: item.basis, evidence: [], approved_by: null, origin,
        retainedMeta: { classification: item.classification, session_ref: item.session_ref, namespace: item.namespace } }),
      recordClear,
      countPending: async (caller, scope) => (await this.candidateFacts.list(caller, { scope })).length,
    });
    this.candidateFacts = createMemoryCandidates({
      ...ports, operations: this.operations, scopes: this.scopeCommands, preferences: this.preferences,
      promotions: this.promotions, now, date, isForgotten, recordChange,
    });
    this.writes = createMemoryWrites({
      ...ports, operations: this.operations, scopes: this.scopeCommands, preferences: this.preferences,
      promotions: this.promotions, forgetting: this.forgetting, candidates: this.candidateFacts,
      now, date, isForgotten, recordChange,
    });
    this.maintenance = createMemoryUpkeep({
      backend: ports.backend, ledger: ports.ledger, operations: this.operations, promotions: this.promotions,
      beforeEffect: ports.beforeEffect, assertCurrent: ports.assertCurrent,
      scopes: this.scopeCommands, preferences: this.preferences, candidates: this.candidateFacts,
      timeZone: ports.timeZone, startedAt: ports.startedAt, now, newId, recordChange, projectExists: ports.projectExists,
      disableMemory: (caller, memoryId) => this.writes.change(caller, { memory_id: memoryId, action: "disable" }),
    });
    const recordRemoved = (caller: MemoryCaller, target: { scope: MemoryScope; owner: string; id: string }): void => {
      recordChange(caller, { kind: "removed", scope: target.scope, owner: target.owner, project_id: target.scope === "character" ? caller.project_id : null,
        memory_id: target.id, text: "", by: "person", rule: null, reason: null, undo: null });
    };
    this.sessionClear = createMemorySessionClear({
      ...ports, scopes: this.scopeCommands, forgetting: this.forgetting, newId, now, recordRemoval: recordRemoved,
    });
    this.batch = createMemoryBatch({
      ...ports, operations: this.operations, scopes: this.scopeCommands, forgetting: this.forgetting, newId, now,
      record: (caller, item) => {
        const by = memoryActor(caller);
        if (item.action === "disable" && item.version !== undefined)
          ports.ledger.addRevision(item.memory_id, { version: item.version, change: "edited", by, at: now().toISOString() });
        const change = recordChange(caller, {
          kind: item.action === "remove" ? "removed" : "disabled", scope: item.scope, owner: item.owner,
          project_id: item.scope === "character" ? caller.project_id : null, memory_id: item.memory_id,
          text: item.text, ...(item.version === undefined ? {} : { applied_version: item.version }), by, rule: null, reason: null,
          undo: item.action === "disable" && item.undoable ? { action: "enable" } : null,
        });
        return change.undoable ? change.change_id : undefined;
      },
    });
    this.resumeUnfinished = createMemoryResume({
      ledger: ports.ledger, operations: this.operations, change: this.writes.change, replaceAgain: this.writes.replaceAgain, undo: this.writes.undo,
      recordMissed: this.maintenance.recordMissed, clearScope: this.scopeCommands.clearScope, recordPaused: this.batch.recordPaused,
      finishDecision: this.forgetting.finish, recordRemoved, recordClear, projectExists: ports.projectExists,
    });
    this.learning = createMemoryLearning({
      backend: ports.backend, ledger: ports.ledger, scopes: this.scopeCommands, operations: this.operations,
      now, beforeEffect: ports.beforeEffect, bindFormationSources: ports.bindFormationSources,
      isForgotten, offer: (caller, input) => this.writes.offer(caller, input),
    });
  }

  get promotion() { return this.promotions.capability; }
  isForgotten(scope: MemoryScope, owner: string, kind: "memory" | "memory-candidate", id: string): boolean { return this.forgetting.hidden({ scope, owner }, kind, id); }
  /** One synchronous read for one operation's decision. Never hold it across a wait. */
  forgettingPhase(): MemoryForgettingPhase {
    const phase = this.forgetting.readPhase();
    return { isForgotten: (scope, owner, kind, id) => phase.hidden({ scope, owner }, kind, id), cleanupPending: (scope, owner, id) => phase.pending({ scope, owner }, id) };
  }
  sourceAllowed(actor: string, scope: MemoryScope, owner: string, refs: readonly AgentMemorySourceRef[]): boolean { return this.promotions.sourceAllowed(actor, scope, owner, refs); }

  prefsFor(actorId: string, scope: MemoryScope, projectId: string | null): MemoryPrefs { return this.preferences.prefsFor(actorId, scope, projectId); }
  prefs(caller: MemoryCaller, scope?: MemoryScope): MemoryPrefsView { return this.preferences.prefs(caller, scope); }
  savePrefs(caller: MemoryCaller, scope: MemoryScope | undefined, input: MemoryPrefsChange | MemoryPreset): MemoryPrefsView { return this.preferences.savePrefs(caller, scope, input); }
  assistantPrefs(actorId: string): AssistantMemoryPrefs { return this.preferences.assistantPrefs(actorId); }
  saveAssistantPrefs(actorId: string, input: Partial<AssistantMemoryPrefs>): AssistantMemoryPrefs { return this.preferences.saveAssistantPrefs(actorId, input); }

  page(caller: MemoryCaller, request: MemoryPageRequest = {}): Promise<MemoryPageResponse> { return this.scopeCommands.page(caller, request); }
  async list(caller: MemoryCaller, request: MemoryListRequest = {}): Promise<MemoryListResponse> {
    const found = await this.scopeCommands.list(caller, request);
    return { ...found, items: found.items.map(item => shownTo(caller, item)) };
  }
  history(caller: MemoryCaller, memoryId: string): Promise<MemoryHistoryResponse> { return this.scopeCommands.history(caller, memoryId); }
  recall(caller: MemoryCaller, request: MemoryRecallRequest = {}, options: { beforeEffect?: () => void | Promise<void>; readMode?: "explicit" | "task" } = {}): Promise<MemoryRecallResponse> { return this.scopeCommands.recall(caller, request, options); }
  settleUses(receipt: AgentMemoryUseReceipt): void { this.ports.ledger.noteUses(memoryUses(receipt)); }
  async forRun(caller: MemoryCaller, request: MemoryRecallRequest, options: { skip?: boolean; budgetTokens?: number } = {}): Promise<MemoryRunRecipe | null> { return this.scopeCommands.forRun(caller, request, options); }

  async write(caller: MemoryCaller, request: MemoryWriteRequest, options: { originals?: readonly string[]; sources?: readonly AgentMemorySourceRef[] } = {}): Promise<MemoryWriteResult> {
    const result = await this.writes.write(caller, request, options);
    return result.memory ? { ...result, memory: shownTo(caller, result.memory) } : result;
  }
  offer(caller: MemoryCaller, input: { scope: MemoryScope; text: string; kind: MemoryKind; applies?: MemoryApplies; basis: MemoryBasis; why: string; evidence?: MemoryEvidenceInput[]; from: MemoryCandidate["from"]; supersedes?: string | null; candidate_id?: string; candidate_version?: number }): Promise<MemoryWriteResult> { return this.writes.offer(caller, input); }
  async change(caller: MemoryCaller, request: MemoryChangeRequest, undoing = false): Promise<MemoryChangeResult> {
    const result = await this.writes.change(caller, request, undoing);
    return result.memory ? { ...result, memory: shownTo(caller, result.memory) } : result;
  }

  candidates(caller: MemoryCaller, filter: { scope?: MemoryScope | "all"; work_id?: string; anywhere?: boolean } = {}): Promise<MemoryCandidate[]> { return this.candidateFacts.list(caller, filter); }
  propose(caller: MemoryCaller, input: ProposalInput, options: ProposalOptions = {}): Promise<MemoryCandidate> { return this.candidateFacts.propose(caller, input, options); }
  accept(caller: MemoryCaller, candidateId: string, input: { text?: string; expected_version?: number } = {}): Promise<{ candidate: MemoryCandidate; memory: MemoryItem | null }> { return this.candidateFacts.accept(caller, candidateId, input); }
  discard(caller: MemoryCaller, candidateId: string, expectedVersion?: number): Promise<{ candidate: MemoryCandidate }> { return this.candidateFacts.discard(caller, candidateId, expectedVersion); }

  changes(caller: MemoryCaller, filter: { scope?: MemoryScope | "all"; work_id?: string; limit?: number } = {}): Promise<MemoryChange[]> { return this.scopeCommands.changes(caller, filter); }
  undo(caller: MemoryCaller, changeId: string): Promise<{ change: MemoryChange }> { return this.writes.undo(caller, changeId); }

  worthLearning(caller: MemoryCaller, said: readonly string[]): boolean { return this.learning.worthLearning(caller, said); }
  learningContext(caller: MemoryCaller) { return this.learning.context(caller); }
  learnFromWork(caller: MemoryCaller, input: { said: readonly string[]; sources?: readonly AgentMemorySourceSnapshot[] }) { return this.learning.learn(caller, input); }

  signal(caller: MemoryCaller, report: MemorySignalReport): Promise<MemorySignalResult> { return this.writes.signal(caller, report); }
  async upkeep(caller: MemoryCaller, options: MemoryUpkeepOptions): Promise<MemoryUpkeepReport> {
    for (const error of (await this.resumeUnfinished(caller, options.projects)).failures) options.onUnfinished?.(error);
    return this.maintenance.upkeep(caller, options);
  }
  lastUpkeep(actorId: string): MemoryUpkeepReport | null { return this.maintenance.lastUpkeep(actorId); }
  pairs(caller: MemoryCaller, filter: { scope?: MemoryScope | "all" } = {}): Promise<MemoryPair[]> { return this.maintenance.pairs(caller, filter); }
  resolvePair(caller: MemoryCaller, pairId: string, keep: "a" | "b" | "both"): Promise<{ resolved: boolean }> { return this.maintenance.resolvePair(caller, pairId, keep); }

  changeBatch(caller: MemoryCaller, request: MemoryBatchRequest) { return this.batch.change(caller, request); }
  listOperations(caller: MemoryCaller, query: MemoryOperationsQuery) {
    personOnly(caller, "Only the person can list pending memory operations");
    caller.signal?.throwIfAborted();
    if (query.scope === undefined && !caller.memory_session) throw memoryErrors.invalid("Global operation listing requires a memory scope", { key: "common.error.invalid" });
    return this.operations.list(caller, query, this.scopeCommands.scopesFor(caller, query.scope === undefined ? undefined : query.scope === "project" ? ["project", "character"] : [query.scope]));
  }
  clearScope(caller: MemoryCaller, scope: MemoryScope) { return this.scopeCommands.clearScope(caller, scope); }
  exportScope(caller: MemoryCaller, scope: MemoryScope) { return this.scopeCommands.exportScope(caller, scope); }
  importScope(caller: MemoryCaller, scope: MemoryScope, pack: unknown) { return this.scopeCommands.importScope(caller, scope, pack); }
}
