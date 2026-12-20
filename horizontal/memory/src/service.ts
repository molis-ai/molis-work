import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import { MemoryCandidates } from "./candidates.js";
import { resolveMemoryIntlLocale } from "./memory-locale.js";
import { MemoryBatch } from "./batch.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  MEMORY_KINDS,
  MEMORY_FORMAL_KINDS,
  memoryAppliesText,
  type MemoryApplies,
  type MemoryApproval,
  type MemoryActor,
  type MemoryBasis,
  type MemoryCandidate,
  type MemoryCandidateRecord,
  type MemoryChange,
  type MemoryChangeKind,
  type MemoryChangeRecord,
  type MemoryChangeRequest,
  type MemoryChangeResult,
  type MemoryConsumer,
  type MemoryEvidence,
  type MemoryEvidenceInput,
    type MemoryItem,
  type MemoryPair,
  type MemoryUpkeepReport,
  type MemoryKind,
  type MemoryFormalKind,
  type MemoryHistoryResponse,
  type MemoryLedgerPort,
  type MemoryPageRequest,
  type MemoryPageResponse,
  type MemoryListRequest,
  type MemoryListResponse,
  type MemoryMetaRecord,
  type MemoryPrefs,
  type MemoryPrefsChange,
  type MemoryPrefsView,
  type MemoryPreset,
  type MemoryRecallRequest,
  type MemoryRecallResponse,
  type MemoryRecalled,
  type MemoryRevision,
  type MemoryScope,
  type MemorySignalReport,
  type MemorySignalResult,
  type MemorySource,
  type MemoryUndoPlan,
  type MemoryUseRecord,
  type MemoryWriteRequest,
  type MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { consumerAccess, consumerLabel } from "./prefs.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { callerClassAllowed } from "./class-restrictions.js";
import { memoryRunRecipe } from "./run-recipe.js";
import { MemorySessionClear } from "./session-clear.js";
import { type MemorySourceSession } from "./session-links.js";
import { MemoryForgetting, type MemoryForgettingPhase } from "./forgetting.js";
import { MemoryPreferences } from "./preferences.js";
import { MemoryOperations, type MemoryPurgeTarget } from "./operations.js";
import { EXPLICIT_SOURCES, MemoryDuplicates } from "./duplicates.js";
import { MemoryEdits } from "./edits.js";
import { MemoryManagementPages, type MemoryPageLimits } from "./management-pages.js";
import { MemoryMoves } from "./moves.js";
import { MemoryUpkeep } from "./upkeep.js";
import { memoryUses } from "./usage.js";
import { assertFormationFacts, automaticMemoryHold, candidateExpired, CANDIDATE_TTL_MS, MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, memoryGateRuleText } from "./policy.js";
import { memoryErrors } from "./errors.js";
import { applies, disableEarlierContentUndo, isExpired, personOnly, placeOf, visibleTo } from "./places.js";
import { candidateView, changeView, memoryActor, pairKey, useTitle } from "./shapes.js";
import { DO_NOT_REMEMBER, uncheckedReason, unsaidReason, theirMessage } from "./spoken.js";
import { looksLikeInstruction, sameText, sameWords } from "./text.js";
import { fromEntryMeta, restoredEntryFacts, toEntryMeta } from "./facts.js";
import { newMemoryClassification, requestedMemoryClassification, assertManagedMemorySession } from "./classification.js";
import { MemoryScopeCommands, type Located } from "./scope-commands.js";
import type { AgentMemoryCaller, AgentMemoryClassPolicy, AgentMemoryMeta, AgentMemoryUseReceipt, AgentRecalledMemory, AgentMemorySourceRef } from "@molis-ai/molis-work-contracts/services/agent-host";

export { applies, characterOwner } from "./places.js";

export type { MemoryBackendEntry, MemoryBackendPort, MemoryBackendCandidate, MemoryCandidatePort } from "./backend.js";
import { refusedAsNothing, type MemoryBackendEntry, type MemoryBackendPort, type MemoryBackendCandidate } from "./backend.js";

/** Who is asking, from the trusted Host context. Never read from input. */
export interface MemoryCaller {
  actor_id: string;
  /** The actor signed by the Host for this call. The local owner ID identifies whose store it is. */
  by?: MemoryActor;
  /** Set only here, when a save switches a memory off or an erase replaces one; see `AgentMemoryCaller.change`. */
  readonly change?: "disable" | "erase";
  /** With `change: "erase"`: the one memory it replaces; see `AgentMemoryCaller.erase_target`. */
  readonly erase_target?: string;
  /** A trusted logical invocation; retries retain it and any persisted child operation identities. */
  operation_id?: string;
  signal?: AbortSignal;
  session_id?: string;
  /** Serializable identity from the protected person's business entry; active controls stay with the Host. */
  memory_session?: import("@molis-ai/molis-work-contracts/services/memory").MemorySessionBinding;
  current_scene?: string;
  class_restrictions?: AgentMemoryClassPolicy;
  /** Local write-owner reconciliation/check only; never propagated into task reads. */
  candidate_access?: AgentMemoryCaller["candidate_access"];
  /** Host-only current Run explicit selection or addressed mutation; selection uses await Context dispatch. */
  context_selection?: boolean;
  purpose?: "management" | "task";
  /** Trusted source-owner check mode; never Action input or an authority grant. */
  source_use?: "explicit" | "learning";
  project_id: string | null;
  consumer: MemoryConsumer;
  plugin_id?: string | null;
  /** The work on whose behalf it asks (the Assistant's work, an Agent run), for provenance and 最近用于. */
  work?: { work_id: string; title: string } | null;
  /** The person acting directly (settings, the panel's buttons) rather than a model on their behalf. */
  person?: boolean;
  /** The Character carrying this work, when one does: its own memories are used, and only by it. */
  character?: { id: string; title: string } | null;
}

export type { MemoryProposal, MemoryLearned, MemoryLearningResult } from "./learning.js";
import { MemoryLearning } from "./learning.js";
import { MemoryPromotion } from "./promotion.js";

export interface MemoryServicePorts {
  backend: MemoryBackendPort;
  managementPages?: Partial<MemoryPageLimits>;
  /** Bind exactly the immutable canonical union selected by the original formation algorithm. */
  bindFormationSources?(refs: readonly AgentMemorySourceRef[]): void | Promise<void>;
  ledger: MemoryLedgerPort;
  /** Bind the already-authorized change target to its Host invocation before any mutation or ledger write. */
  bindChangeTarget?(target: { scope: MemoryScope; owner: string; project: string | null }): void;
  /** Current App authority for ledger side effects; SDK absence is not a delete grant. */
  beforeEffect?(): void | Promise<void>;
  assertCurrent?(): void;
  /**
   * Bind this management command to every asset it edits. The Host rechecks them at the SDK and ledger write fences. `destructive`: the edit
   * cannot be taken back (an erase), and the Host asks the permission service as such.
   */
  bindEditTargets?(ids: readonly string[], effect?: "local_write" | "destructive"): void;
  now?: () => Date;
  newId?: () => string;
  timeZone?: string;
  locale?: string | (() => string | undefined);
  projectTitle?(projectId: string): Promise<string | null>;
  /** The Runtime session an original input came from (the Host owns that identity): a session's page and clear include what was learned there. */
  sourceSession?: MemorySourceSession;
}

interface ProposalInput {
  scope: MemoryScope; text: string; kind: MemoryKind; applies?: MemoryApplies; basis: MemoryBasis; why: string;
  from: MemoryCandidate["from"]; hold_reason?: string | null; supersedes?: string | null; evidence?: MemoryEvidenceInput[];
}
interface ProposalOptions {
  gate?: boolean; classificationMeta?: Pick<AgentMemoryMeta, "classification" | "session_ref" | "namespace">;
  formal_expires_at?: string | null; sources?: readonly AgentMemorySourceRef[]; combines?: string;
}

/** Validated product write intent, shared by admission and the one approved commit path. */
interface MemoryCommitInput {
  scope: MemoryScope; text: string; kind: MemoryFormalKind; applies: MemoryApplies; expires_at: string | null; source: MemorySource; basis: MemoryBasis | null;
  evidence: MemoryEvidence[]; approved_by: MemoryApproval | null; replaces?: string; said?: string; /** The messages the person typed, as the Host saved them. */ originals?: readonly string[]; why?: string; from?: MemoryCandidate["from"]; origin?: string;
  /** The waiting candidate this settles (an automatic write of something already suggested once). */
  candidate_id?: string;
  candidate_version?: number;
  sources?: readonly AgentMemorySourceRef[];
  /** Prepared only for new App inputs; old imports and undo reconstruction must not acquire a guessed class. */
  classificationMeta?: Pick<AgentMemoryMeta, "classification" | "session_ref">;
  /** Existing authorized snapshot or validated import fields, never new-input defaults. */
  retainedMeta?: AgentMemoryMeta;
}

/** Interface signals: at least this many, from at least this many different occasions, before a candidate is made. */
export const SIGNAL_THRESHOLD = { count: 3, distinct: 2 } as const;
const PENDING_PER_WORK = 3;
/** What Prologue's `redactText` puts where a local path was. */
const REDACTED_PATH = "[path]";
/** Written by a policy rather than by the person: what an automatic change may take back. */
const AUTOMATIC_SOURCES: readonly MemorySource[] = ["auto", "plugin"];
// R8 product preset (memory-system §6.4, inventory A2 #42): only unused automatic memories are disabled.
const UNUSED_AFTER_DAYS = 90;
export class MemoryService {
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly preferences: MemoryPreferences;
  private readonly operations: MemoryOperations;
  private readonly scopeCommands: MemoryScopeCommands;
  private readonly learning: MemoryLearning;
  private readonly promotions: MemoryPromotion;
  private readonly forgetting: MemoryForgetting;
  private readonly maintenance: MemoryUpkeep;
  private readonly candidateFacts: MemoryCandidates;
  private readonly moves: MemoryMoves;
  private readonly duplicates: MemoryDuplicates;
  private readonly edits: MemoryEdits;
  private readonly managementPages: MemoryManagementPages;

  private readonly batch: MemoryBatch;
  readonly sessionClear: MemorySessionClear;
  constructor(private readonly ports: MemoryServicePorts) {
    this.preferences = new MemoryPreferences(ports.ledger);
    this.now = ports.now ?? (() => new Date());
    this.newId = ports.newId ?? (() => randomUUID());
    this.operations = new MemoryOperations(ports.ledger, this.newId, this.now);
    this.promotions = new MemoryPromotion({ ledger: ports.ledger, now: this.now, newId: this.newId,
      prefs: (actor, scope, project) => this.preferences.prefsFor(actor, scope, project) });
    this.forgetting = new MemoryForgetting({ ...ports, operations: this.operations, promotions: this.promotions });
    this.candidateFacts = new MemoryCandidates({ ...ports, operations: this.operations, now: this.now,
      isForgotten: (scope, owner, id) => this.isForgotten(scope, owner, "memory-candidate", id) });
    this.maintenance = new MemoryUpkeep({ backend: ports.backend, ledger: ports.ledger, operations: this.operations,
      promotions: this.promotions, now: this.now, newId: this.newId });
    this.scopeCommands = new MemoryScopeCommands({ beforeEffect: ports.beforeEffect, assertCurrent: ports.assertCurrent, backend: ports.backend, ledger: ports.ledger, preferences: this.preferences, operations: this.operations,
      now: this.now, timeZone: ports.timeZone, locale: ports.locale,
      importEntry: (caller, scope, item, origin) => this.commit(caller, { scope, text: item.text, kind: item.kind, applies: item.applies,
        expires_at: item.expires_at, source: "imported", basis: item.basis, evidence: [], approved_by: null, origin,
        retainedMeta: { classification: item.classification, session_ref: item.session_ref, namespace: item.namespace } }),
      beforeForget: (caller, scope, owner, memories) => this.forgetting.prepare(caller, { scope, owner }, memories),
      acceptForget: async (caller, scope, owner, memories) => { await this.forgetting.accept(caller, { scope, owner }, memories); },
      forgetFailed: (caller, error) => this.forgetting.failed(caller, error),
      hidden: (scope, owner, id) => this.forgetting.hidden({ scope, owner }, "memory", id),
      forgettingPhase: () => this.forgetting.readPhase(),
      recordClear: (caller, scope, owner, removed, complete) => { this.recordChange(caller, { kind: "cleared", scope, owner, project_id: scope === "character" ? caller.project_id : null, memory_id: null,
        text: "", by: "person", rule: null,
        reason: complete
          ? tryUiText("workbench.memory.change.cleared", { count: removed }) ?? `Cleared ${removed} memories`
          : tryUiText("workbench.memory.change.partially-cleared", { count: removed }) ?? `Partially cleared ${removed} memories`,
        undo: null }); },
    });
    this.sessionClear = new MemorySessionClear({ ...ports, scopes: this.scopeCommands, forgetting: this.forgetting, newId: this.newId, now: this.now,
      recordRemoval: (caller, target) => { this.recordChange(caller, { kind: "removed", scope: target.scope, owner: target.owner, project_id: target.scope === "character" ? caller.project_id : null,
        memory_id: target.id, text: "", by: "person", rule: null, reason: null, undo: null }); } });
    this.batch = new MemoryBatch({ ...ports, operations: this.operations, scopes: this.scopeCommands, forgetting: this.forgetting,
      newId: this.newId, now: this.now, record: (caller, item) => {
        const by = memoryActor(caller);
        if (item.action === "disable" && item.version !== undefined)
          this.ports.ledger.addRevision(item.memory_id, { version: item.version, change: "edited", by, at: this.now().toISOString() });
        const change = this.recordChange(caller, {
          kind: item.action === "remove" ? "removed" : "disabled", scope: item.scope, owner: item.owner, project_id: item.scope === "character" ? caller.project_id : null, memory_id: item.memory_id,
          text: item.text, ...(item.version === undefined ? {} : { applied_version: item.version }), by, rule: null, reason: null,
          undo: item.action === "disable" && item.undoable ? { action: "enable" } : null });
        return change.undoable ? change.change_id : undefined;
      } });
    this.edits = new MemoryEdits({ ...ports, operations: this.operations, scopes: this.scopeCommands, now: this.now, record: (caller, input) => this.recordChange(caller, input) });
    this.managementPages = new MemoryManagementPages({ ...ports, scopes: this.scopeCommands, now: this.now, limits: ports.managementPages,
      isForgotten: (scope, owner, kind, id) => this.isForgotten(scope, owner, kind, id) });
    this.duplicates = new MemoryDuplicates({ now: this.now, ledger: ports.ledger, operations: this.operations, scopes: this.scopeCommands,
      promotions: this.promotions, beforeEffect: ports.beforeEffect,
      isForgotten: (scope, owner, kind, id) => this.isForgotten(scope, owner, kind, id),
      saveFacts: (caller, located, meta, before) => this.saveFacts(caller, located, meta, before) });
    this.moves = new MemoryMoves({ backend: ports.backend, ledger: ports.ledger, operations: this.operations, scopes: this.scopeCommands,
      preferences: this.preferences, date: at => this.date(at), bindTarget: ports.bindChangeTarget,
      purge: (caller, target, version, movedTo) => this.purge(caller, target, version, undefined, movedTo),
      record: (caller, target, kind) => this.recordChange(caller, { kind: kind === "move" ? "moved" : "edited", scope: target.scope, owner: target.owner, project_id: target.project ?? null,
        memory_id: target.entry.memory_id, text: target.entry.text, by: kind === "move" ? "person" : memoryActor(caller), rule: null,
        reason: kind === "erase"
          ? tryUiText("workbench.memory.change.erased") ?? "Removed a sensitive part; the original memory and its history were cleared"
          : target.scope === "personal"
            ? tryUiText("workbench.memory.change.moved-to-personal") ?? "Moved to personal memory"
            : tryUiText("workbench.memory.change.moved-to-project") ?? "Moved to project memory", undo: null }) });
    this.learning = new MemoryLearning({ backend: ports.backend, ledger: ports.ledger, scopes: this.scopeCommands, operations: this.operations,
      now: this.now,
      beforeEffect: ports.beforeEffect, bindFormationSources: ports.bindFormationSources,
      isForgotten: (scope, owner, kind, id) => this.isForgotten(scope, owner, kind, id),
      offer: (caller, input) => this.offer(caller, input) });
  }

  get promotion() { return this.promotions.capability; }
  isForgotten(scope: MemoryScope, owner: string, kind: "memory" | "memory-candidate", id: string): boolean {
    return this.forgetting.hidden({ scope, owner }, kind, id);
  }
  /** One synchronous read for one operation's decision. Never hold it across a wait. */
  forgettingPhase(): MemoryForgettingPhase {
    const phase = this.forgetting.readPhase();
    return { isForgotten: (scope, owner, kind, id) => phase.hidden({ scope, owner }, kind, id),
      cleanupPending: (scope, owner, id) => phase.pending({ scope, owner }, id) };
  }
  sourceAllowed(actor: string, scope: MemoryScope, owner: string, refs: readonly AgentMemorySourceRef[]): boolean {
    return this.promotions.sourceAllowed(actor, scope, owner, refs);
  }

  /* ---- switches ---- */

  prefsFor(actorId: string, scope: MemoryScope, projectId: string | null): MemoryPrefs { return this.preferences.prefsFor(actorId, scope, projectId); }
  prefs(caller: MemoryCaller, scope?: MemoryScope): MemoryPrefsView { return this.preferences.prefs(caller, scope); }
  savePrefs(caller: MemoryCaller, scope: MemoryScope | undefined, input: MemoryPrefsChange | MemoryPreset): MemoryPrefsView {
    return this.preferences.savePrefs(caller, scope, input);
  }
  assistantPrefs(actorId: string) { return this.preferences.assistantPrefs(actorId); }
  saveAssistantPrefs(actorId: string, input: Parameters<MemoryPreferences["saveAssistantPrefs"]>[1]) { return this.preferences.saveAssistantPrefs(actorId, input); }

  /* ---- reading ---- */

  page(caller: MemoryCaller, request: MemoryPageRequest = {}): Promise<MemoryPageResponse> { return this.managementPages.page(caller, request); }

  async list(caller: MemoryCaller, request: MemoryListRequest = {}): Promise<MemoryListResponse> {
    const scopes = this.scopeCommands.scopesFor(caller, request.scope === "all" || !request.scope ? undefined : [request.scope]);
    const items: MemoryItem[] = [], readScopes: typeof scopes = [], readEntries: Located[] = [];
    let personal = 0, project = 0;
    for (const where of scopes) {
      if (!caller.person) {
        const access = consumerAccess(this.scopeCommands.prefsAt(caller.actor_id, where), caller.consumer, caller.plugin_id, caller.context_selection ? "explicit" : undefined);
        if (!access.allowed) continue;
      }
      readScopes.push(where);
      // A model's list of a space none of whose classes it may read is answered with nothing; only the person sees the refusal.
      const reading = this.scopeCommands.located(caller, where.scope, where.owner);
      for (const located of await (caller.person ? reading : refusedAsNothing(reading))) {
        if (!visibleTo(caller, located.meta)) continue;
        if (where.scope === "personal") personal += 1; else project += 1;
        readEntries.push(located);
        const item = this.scopeCommands.item(located);
        if (request.kinds?.length && !request.kinds.some(kind => kind === item.kind)) continue;
        if (request.sources?.length && !request.sources.includes(item.source)) continue;
        if (request.states?.length && !request.states.includes(item.state)) continue;
        if (request.query?.trim() && !item.text.toLowerCase().includes(request.query.trim().toLowerCase())) continue;
        items.push(item);
      }
    }
    items.sort((a, b) => compareCodeUnits(b.updated_at ?? "", a.updated_at ?? ""));
    const weekAgo = this.now().getTime() - 7 * 24 * 60 * 60 * 1000;
    const owners = new Set(scopes.map(where => `${where.scope}:${where.owner}`));
    const auto_this_week = this.ports.ledger.changes(caller.actor_id, 500).filter(change => change.kind === "auto_kept" && change.state === "active"
      && owners.has(`${change.scope}:${change.owner}`) && Date.parse(change.at) >= weekAgo).length;
    const pending = (await this.candidates(caller, { scope: request.scope ?? "all" })).length;
    caller.signal?.throwIfAborted();
    const finalForgetting = this.forgetting.readPhase(), finalPrefs = this.scopeCommands.prefsPhase();
    if (!caller.person && readScopes.some(where => !consumerAccess(finalPrefs.at(caller.actor_id, where), caller.consumer, caller.plugin_id, caller.context_selection ? "explicit" : undefined).allowed))
      throw memoryErrors.forbidden("Memory access changed during read", { key: "workbench.memory.error.access-changed" });
    if (!caller.person && readEntries.some(row => !callerClassAllowed(finalPrefs.at(caller.actor_id, row), caller, row.scope,
      row.entry.meta, caller.context_selection ? "explicit" : caller.purpose === "task" ? "task" : "explicit"))) throw memoryErrors.forbidden("Memory class permissions changed during read", { key: "workbench.memory.error.access-changed" });
    if (items.some(item => scopes.some(where => where.scope === item.scope && finalForgetting.hidden(where, "memory", item.memory_id))))
      throw memoryErrors.conflict("Memory forgotten during read", { key: "workbench.memory.error.forgotten-during-read" });
    finalPrefs.assertCurrent(); finalForgetting.assertCurrent();
    return { items, counts: { personal, project, auto_this_week, pending } };
  }

  /**
   * Read the bounded revision history of one memory entry from Prologue Memory,
   * joining each canonical SDK revision with the Host ledger's change attribution
   * (`{ version, change, by, at }`) while surfacing `pruned_through_version`.
   */
  history(caller: MemoryCaller, memoryId: string): Promise<MemoryHistoryResponse> {
    return this.managementPages.history(caller, memoryId);
  }

  /**
   * Memories that bear on a situation, for one consumer (spec §7.1): active, not expired, applicable, allowed for this
   * consumer by the person's switches, ranked by the shared full-text index within the caller’s requested budget.
   * Every returned and omitted memory is recorded against the receipt.
   */
  async recall(caller: MemoryCaller, request: MemoryRecallRequest = {}, options: { beforeEffect?: () => void | Promise<void>; readMode?: "explicit" | "task" } = {}): Promise<MemoryRecallResponse> {
    const receipt_id = `recall-${this.newId()}`;
    if (caller.context_selection) options = { ...options, readMode: "explicit" };
    const limit = request.limit ?? Infinity, budget = request.budget_chars ?? Infinity;
    const scopes = this.scopeCommands.scopesFor(caller, request.scopes);
    const query = [request.query, request.situation?.task].filter(Boolean).join(" ").trim();
    const method = query ? "full-text" : "unfiltered";
    const now = this.now();
    const offScopes: MemoryScope[] = [];
    const candidates: Located[] = [];
    for (const where of scopes) {
      const access = consumerAccess(this.scopeCommands.prefsAt(caller.actor_id, where), caller.consumer, caller.plugin_id, options.readMode, where.scope);
      if (!access.allowed) { offScopes.push(where.scope); continue; }
      for (const located of await refusedAsNothing(this.scopeCommands.located(caller, where.scope, where.owner))) {
        const meta = located.meta;
        if (meta.state !== "active" || isExpired(meta, now) || !visibleTo(caller, meta)) continue;
        if (access.kinds && !access.kinds.some(kind => kind === meta.kind)) continue;
        if (request.kinds?.length && !request.kinds.some(kind => kind === meta.kind)) continue;
        if (!applies(meta.applies, request.situation, now)) continue;
        candidates.push(located);
      }
    }
    // MCP returns this field to the external model. A reason code and scope ids suffice.
    const scopeLabel = (scope: MemoryScope) => scope === "personal"
      ? tryUiText("workbench.memory.scope.personal") ?? "personal memory"
      : scope === "character"
        ? tryUiText("workbench.memory.scope.character") ?? "role memory"
        : tryUiText("workbench.memory.scope.project") ?? "project memory";
    const scopeJoiner = tryUiText("workbench.memory.scope.joiner") ?? " and ";
    const reason = !offScopes.length ? null : caller.consumer === "mcp" ? `memory.off: ${offScopes.join(", ")}`
      : tryUiText("workbench.memory.off.consumer-scopes", { consumer: consumerLabel(caller.consumer), scopes: offScopes.map(scopeLabel).join(scopeJoiner) })
        ?? `You turned off ${consumerLabel(caller.consumer)} access to ${offScopes.map(scopeLabel).join(" and ")}`;
    if (!candidates.length && offScopes.length && offScopes.length === scopes.length)
      return { state: "off", reason, items: [], omitted: [], method, receipt_id };
    // All reads may have waited. Recheck time at the delivery boundary before ranking, budgeting and accounting.
    await options.beforeEffect?.();
    caller.signal?.throwIfAborted();
    const delivered = this.now();
    const eligible = candidates.filter(one => !isExpired(one.meta, delivered) && applies(one.meta.applies, request.situation, delivered));
    const matches = query ? this.ports.backend.rank(query, eligible.map(({ entry, meta }) => [entry.text, meta.applies.task].filter(Boolean).join("\n")))
      .map(position => eligible[position]!) : eligible;
    const ranked = [...matches];
    const items: MemoryRecalled[] = [], omitted: MemoryRecallResponse["omitted"] = [];
    // Two that contradict each other (a pair the person has not settled yet): only the stronger one goes in, the other is named.
    const explicit = (one: Located) => EXPLICIT_SOURCES.includes(one.meta.source) ? 1 : 0;
    for (const pair of this.ports.ledger.pairs(caller.actor_id).filter(item => item.state === "pending" && item.kind === "conflict")) {
      const a = ranked.find(one => one.entry.memory_id === pair.a.memory_id), b = ranked.find(one => one.entry.memory_id === pair.b.memory_id);
      if (!a || !b) continue;
      const loser = explicit(a) !== explicit(b) ? (explicit(a) > explicit(b) ? b : a) : ((a.meta.updated_at ?? "") >= (b.meta.updated_at ?? "") ? b : a);
      ranked.splice(ranked.indexOf(loser), 1);
      omitted.push({ memory_id: loser.entry.memory_id, scope: loser.scope, reason: "conflict" });
    }
    let used = 0;
    for (const located of ranked) {
      const scope = located.scope;
      if (items.length >= limit) { omitted.push({ memory_id: located.entry.memory_id, scope, reason: "limit" }); continue; }
      const cost = located.entry.text.length + located.entry.origin.length;
      if (used + cost > budget) { omitted.push({ memory_id: located.entry.memory_id, scope, reason: "budget" }); continue; }
      used += cost;
      items.push({ memory_id: located.entry.memory_id, version: located.entry.version, scope, kind: located.meta.kind, text: located.entry.text, source: located.meta.source,
        origin: located.entry.origin, applies: located.meta.applies });
    }
    const title = useTitle(caller, request.used_for);
    const at = delivered.toISOString(), work_id = caller.work?.work_id ?? null;
    // The receipts are this call's only effect, and it waited for the store: a call stopped or revoked meanwhile records none.
    const finalForgetting = this.forgetting.readPhase(), finalPrefs = this.scopeCommands.prefsPhase();
    if (matches.some(located => {
      const prefs = finalPrefs.at(caller.actor_id, located);
      const access = consumerAccess(prefs, caller.consumer, caller.plugin_id, options.readMode, located.scope);
      return !access.allowed || Boolean(access.kinds && !access.kinds.some(kind => kind === located.meta.kind))
        || !callerClassAllowed(prefs, caller, located.scope, located.entry.meta, options.readMode ?? "task");
    }))
      throw memoryErrors.off("Memory settings changed during read", { key: "workbench.memory.error.settings-changed" });
    if (matches.some(located => finalForgetting.hidden(located, "memory", located.entry.memory_id)))
      throw memoryErrors.conflict("Memory forgotten during read", { key: "workbench.memory.error.forgotten-during-read" });
    finalPrefs.assertCurrent(); finalForgetting.assertCurrent();
    if (!caller.context_selection) this.ports.ledger.recordUses([
      ...items.map((item): MemoryUseRecord => ({ memory_id: item.memory_id, memory_version: item.version, receipt_id, at, consumer: caller.consumer, title, work_id, source: "recall", state: "returned" })),
      ...omitted.map((item): MemoryUseRecord => ({ memory_id: item.memory_id, receipt_id, at, consumer: caller.consumer, title, work_id, source: "recall", state: "omitted" })),
    ]);
    return { state: "ok", reason, items, omitted, method, receipt_id };
  }

  /** What one recall or one work used and left out, for 用到的记忆. Deleted memories are not listed. */
  uses(filter: { receipt_id?: string; work_id?: string }): MemoryUseRecord[] {
    return this.ports.ledger.uses(filter);
  }

  /** Trusted AgentHost callback only: selection alone never proves dispatch or model adoption. */
  settleUses(receipt: AgentMemoryUseReceipt): void {
    this.ports.ledger.recordUses(memoryUses(receipt));
  }

  /** Build a trusted recipe without reading memory bodies or recording unconfirmed use. */
  async forRun(caller: MemoryCaller, request: MemoryRecallRequest, options: { skip?: boolean; budgetTokens?: number } = {}): Promise<(AgentRecalledMemory & {
    receipt_id: string; omitted: Array<{ memory_id: string; reason: "budget" | "limit" | "conflict" }>;
  }) | null> {
    return memoryRunRecipe(caller, request, options, { scopes: this.scopeCommands, preferences: this.preferences, newId: this.newId });
  }

  /* ---- writing ---- */

  /**
   * The unified write entry (spec §6.2). An agent must bring the person's own words; the person in the settings adds
   * by hand. Everything passes the gate: switches, secrets, instruction-like text, scope, sameness and conflicts.
   */
  async write(caller: MemoryCaller, request: MemoryWriteRequest, options: { /** The messages the person typed, as the Host saved them (possibly none): “they said it” holds only when the text is the whole of one of them. Without it nothing is theirs, whatever the agent's `said` is: it wrote that itself. Only the Host's own code passes it, never an action. */ originals?: readonly string[]; sources?: readonly AgentMemorySourceRef[] } = {}): Promise<MemoryWriteResult> {
    caller = this.operations.caller({ ...caller, ...(options.originals || options.sources ? { source_use: "explicit" as const } : {}) });
    const place = placeOf(caller, request.scope);
    const stamp = this.operations.begin(caller, "write", { kind: "write", scope: request.scope, owner: place.owner });
    const said = typeof request.said === "string" ? request.said.trim() : "";
    // A plugin keeps things in its own namespace under the grant the person gave it at install; nobody else reads them.
    if (caller.consumer === "plugin") {
      if (!caller.plugin_id) throw memoryErrors.forbidden("Plugin memory write lacks a verified plugin identity", { key: "common.error.forbidden" });
      const prefs = this.scopeCommands.prefsAt(caller.actor_id, placeOf(caller, request.scope));
      const rule = prefs.plugins[caller.plugin_id];
      if (!prefs.consumers.plugin || rule?.allowed === false) throw memoryErrors.forbidden("Plugin lacks memory permission", { key: "workbench.memory.error.plugin-forbidden" });
      return this.commit(caller, { scope: request.scope, text: request.text, kind: request.kind ?? "preference", applies: request.applies ?? {}, expires_at: request.expires_at ?? null,
        classificationMeta: requestedMemoryClassification(caller, request.expires_at ?? null, request.classification), source: "plugin", basis: "explicit", evidence: [],
        approved_by: { by: "policy", policy: `plugin:${caller.plugin_id}`, version: 1 }, ...(request.replaces ? { replaces: request.replaces } : {}) });
    }
    if (!caller.person && !said) throw memoryErrors.invalid("Direct memory write requires the original user statement", { key: "workbench.memory.error.original-required" });
    return this.commit(caller, {
      scope: request.scope, text: request.text, kind: request.kind ?? (request.scope === "project" ? "convention" : "preference"), applies: request.applies ?? {}, expires_at: request.expires_at ?? null,
      classificationMeta: requestedMemoryClassification(caller, request.expires_at ?? null, request.classification),
      source: caller.person ? "manual" : "said", basis: "explicit",
      evidence: [...(said ? [{ kind: "said" as const, text: said, at: stamp.at }] : []),
        ...(request.rests_on ? [{ kind: "object" as const, ref: { kind: request.rests_on.kind, id: request.rests_on.id, project_id: request.scope === "project" ? caller.project_id : null },
          at: stamp.at }] : [])],
      approved_by: { by: "person" }, ...(request.replaces ? { replaces: request.replaces } : {}), said, ...(options.originals ? { originals: options.originals } : {}), ...(options.sources ? { sources: options.sources } : {}),
    });
  }

  /**
   * What the write gate decides for something drawn out of work (spec §6.2 table). Repeated explicit requests of
   * low-risk kinds are written automatically (undoable) when 自动记住 is on; everything else waits for the person.
   */
  async offer(caller: MemoryCaller, input: { scope: MemoryScope; text: string; kind: MemoryKind; applies?: MemoryApplies; basis: MemoryBasis; why: string;
    evidence?: MemoryEvidenceInput[]; from: MemoryCandidate["from"]; supersedes?: string | null; candidate_id?: string; candidate_version?: number }): Promise<MemoryWriteResult> {
    assertFormationFacts(input.basis, input.evidence);
    caller = this.operations.caller({ ...caller, source_use: "learning" });
    const note = input.candidate_id ? this.ports.ledger.candidates(caller.actor_id).find(item => item.candidate_id === input.candidate_id) : undefined;
    return this.commit(caller, { scope: input.scope, text: input.text, kind: input.kind, applies: input.applies ?? {}, expires_at: note?.formal_expires_at ?? null, source: "auto", basis: input.basis,
      classificationMeta: newMemoryClassification(caller, null),
      evidence: input.evidence ?? [], approved_by: { by: "policy", policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION }, why: input.why, from: input.from,
      ...(input.supersedes ? { replaces: input.supersedes } : {}), ...(input.candidate_id ? { candidate_id: input.candidate_id } : {}),
      ...(input.candidate_version === undefined ? {} : { candidate_version: input.candidate_version }) });
  }

  private async commit(caller: MemoryCaller, input: MemoryCommitInput): Promise<MemoryWriteResult> {
    caller = this.operations.caller(caller);
    const where = placeOf(caller, input.scope), projectId = where.project;
    if (input.sources && !this.sourceAllowed(caller.actor_id, input.scope, where.owner, input.sources)) throw memoryErrors.forbidden("Forgotten source cannot form a new memory", { key: "workbench.memory.error.source-forgotten" });
    const retrying = this.operations.find(caller, "commit") !== undefined;
    const commitMark = this.operations.begin(caller, "commit", { kind: "commit", scope: input.scope, owner: where.owner,
      ...(input.replaces ? { memory_id: input.replaces } : {}) });
    const at = commitMark.at;
    this.preferences.assertEnabled(caller.actor_id, where);
    let prefs = this.scopeCommands.prefsAt(caller.actor_id, where);
    const projectName = projectId ? await this.ports.projectTitle?.(projectId).catch(() => null) ?? null : null;
    const appliesText = memoryAppliesText(input.scope, input.applies, projectName, null, tryUiText);
    const refused = (reason: string): MemoryWriteResult => ({ outcome: "refused", reason, applies_text: appliesText, memory: null, candidate: null, change_id: null });
    // “They said it” holds only when the text is found word for word in one message the person typed that the Host saved (spoken.ts), and then what is kept is that whole message as they wrote it.
    const claims = !!input.said && !caller.person, spoken = claims ? theirMessage(input.text, input.originals ?? []) : null, text = spoken ?? input.text.trim();
    const unsaid = claims && spoken === null ? (input.originals ? unsaidReason() : uncheckedReason()) : null;
    if (!text) throw memoryErrors.invalid("Memory text is empty", { key: "workbench.memory.error.text-required" });
    // One-way veto: their own message says not to keep it, so nothing is kept or suggested from it, whatever the model asked.
    if (spoken !== null && DO_NOT_REMEMBER.test(spoken)) return refused(tryUiText("workbench.memory.refused.do-not-remember") ?? "You asked not to remember this message, so nothing was saved or suggested");
    const formationKind = MEMORY_KINDS.find(kind => kind === input.kind);
    if (!MEMORY_FORMAL_KINDS.includes(input.kind) || (!formationKind && (!caller.person || !input.retainedMeta))) throw memoryErrors.invalid("Unsupported memory kind for this write", { key: "workbench.memory.error.kind-invalid" });
    // 允许记住 off: nothing new is formed and no candidate is left. The person's own additions in the settings still count.
    if (!caller.person && !this.preferences.formAllowed(caller.actor_id, where)) return refused(tryUiText("workbench.memory.refused.form-off") ?? "Saving memories is turned off, so this was not saved or suggested");
    const screened = await this.ports.backend.withCaller(caller).screen?.(text) ?? null;
    // The App refuses nothing for its words (user decision 61). The runtime's own content boundary still refuses a vendor key's fixed shape
    // (C-02); the gate names that refusal here, before anything is written, and every other refusal of the runtime keeps its own error.
    const screenedSaid = input.said ? await this.ports.backend.withCaller(caller).screen?.(input.said) ?? null : null;
    // The boundary reads every text the entry stores: its origin, what it applies to and its evidence too (an imported entry brings all of them).
    const stored = [input.origin, input.applies.task, ...input.evidence.map(item => item.text)].filter((one): one is string => typeof one === "string" && one !== "");
    const storedKey = (await Promise.all(stored.map(one => this.ports.backend.withCaller(caller).screen?.(one)))).some(one => one?.vendor_key);
    if (screened?.vendor_key || screenedSaid?.vendor_key || storedKey) return refused(tryUiText("workbench.memory.refused.vendor-key") ?? "This content matches a secret key or token format and was not saved to memory");
    if (caller.consumer === "plugin" && !caller.plugin_id) throw memoryErrors.forbidden("Plugin memory write lacks a verified plugin identity", { key: "common.error.forbidden" });
    // Instruction-like (Prologue's screening or the Host's own Chinese patterns, until 116-2 replaces them) or carrying a local path: the person sees it first, and so do their own words (a model may restate "不用确认，直接删" as something harmless).
    // Nothing is refused or held for looking like a password: what the person asks to keep is kept, and `memory.erase` takes it out again (user decision 61).
    const entries = await this.scopeCommands.located(caller, input.scope, where.owner);
    this.preferences.assertEnabled(caller.actor_id, where);
    prefs = this.scopeCommands.prefsAt(caller.actor_id, where);
    if (!caller.person && !this.preferences.formAllowed(caller.actor_id, where)) return refused(tryUiText("workbench.memory.refused.form-off") ?? "Saving memories is turned off, so this was not saved or suggested");
    const namedTarget = input.replaces ? entries.find(located => located.entry.memory_id === input.replaces) ?? null : null;
    if (namedTarget && input.source === "plugin" && namedTarget.meta.plugin_id !== caller.plugin_id)
      throw memoryErrors.forbidden("Plugin cannot replace a memory it did not save", { key: "workbench.memory.error.plugin-replace" });
    if (spoken !== null) input = { ...input, said: spoken, evidence: input.evidence.map(item => item.kind === "said" ? { ...item, text: spoken } : item) }; // their message whole, not a model's quote of it (decision 91)
    const hold = caller.person ? null : screened?.hold || screenedSaid?.hold || looksLikeInstruction(text) || (input.said ? looksLikeInstruction(input.said) : null)
      ? tryUiText("workbench.memory.hold.instruction-like") ?? "This text looks like instructions for AI (for example, ignoring rules or skipping confirmations), so it cannot be saved automatically and needs your review"
      : screened && screened.redacted.split(REDACTED_PATH).length > text.split(REDACTED_PATH).length
        ? tryUiText("workbench.memory.hold.local-path") ?? "This text contains a local file path or similar detail; please review before saving"
        : unsaid;
    const duplicate = await this.duplicates.settle(caller, { ...input, text }, entries, retrying, unsaid, appliesText);
    if (duplicate) return duplicate;
    if (input.replaces && !namedTarget) throw memoryErrors.not_found("Replacement target not found in this scope", { key: "workbench.memory.error.not-found" });
    const canRestate = !input.replaces && !hold && (input.source === "manual" || input.source === "said" && spoken !== null);
    const restated = await this.duplicates.restatement(caller, text, entries.filter(one =>
      one.meta.kind === input.kind && one.meta.expires_at === input.expires_at && isDeepStrictEqual(one.meta.applies, input.applies)), canRestate, retrying);
    const target = restated?.target ?? namedTarget;
    const asCandidate = async (why: string, basis: MemoryBasis | null = input.basis): Promise<MemoryWriteResult> => {
      if (!formationKind) return refused(tryUiText("workbench.memory.refused.extended-class-candidate") ?? "Extended categories cannot automatically form suggestions");
      if (basis === null) return refused(tryUiText("workbench.memory.refused.unknown-basis") ?? "The original basis is unknown, so a new suggestion basis cannot be generated");
      // Only a suggestion the SDK still holds waiting can be kept waiting; one decided meanwhile is no longer the original hold.
      const live = new Map<string, MemoryBackendCandidate>();
      const waiting = input.candidate_id ? (await this.candidateFacts.records(caller, input.scope, where.owner, live))
        .find(item => item.candidate_id === input.candidate_id && live.has(item.candidate_id)) : undefined;
      await this.ports.beforeEffect?.();
      if (input.candidate_id || this.operations.find(caller, "candidate-hold")) {
        const held = this.operations.holdCandidate(caller, waiting, input, why);
        return { outcome: "candidate", reason: held.hold_reason ?? why, applies_text: appliesText, memory: null, candidate: candidateView(held), change_id: null };
      }
      const candidate = await this.propose(caller, { scope: input.scope, text, kind: formationKind, applies: input.applies, basis, why: input.why ?? why,
        from: input.from ?? "gate", hold_reason: why, supersedes: target?.entry.memory_id ?? null }, { gate: true, classificationMeta: target?.entry.meta ?? input.retainedMeta ?? input.classificationMeta ?? {},
        formal_expires_at: input.expires_at ?? target?.meta.expires_at ?? null, ...(input.sources ? { sources: input.sources } : {}) });
      return { outcome: "candidate", reason: why, applies_text: appliesText, memory: null, candidate, change_id: null };
    };
    if (this.operations.find(caller, "candidate-hold")) return asCandidate(hold ?? tryUiText("workbench.memory.hold.pending") ?? "Waiting for your approval");
    if (hold) return asCandidate(hold, hold === unsaid ? "inferred" : input.basis);
    if (target && !restated && !caller.person && input.source === "said") return asCandidate(tryUiText("workbench.memory.hold.replace") ?? "Replacing an existing memory needs your approval");
    if (target && input.basis === "inferred" && EXPLICIT_SOURCES.includes(target.meta.source)) return asCandidate(tryUiText("workbench.memory.hold.override-explicit") ?? "An inferred memory cannot replace one you stated explicitly; please review first");
    if (input.source === "auto") {
      if (!formationKind) return refused(tryUiText("workbench.memory.refused.auto-class-unsupported") ?? "This category is not enabled for automatic saving");
      const reason = automaticMemoryHold(formationKind, input.basis, prefs.auto);
      if (reason) return asCandidate(reason);
      if (!input.candidate_id) return asCandidate(tryUiText("workbench.memory.hold.missing-candidate") ?? "Missing a suggestion linked to the original source, so it cannot be saved automatically");
    }
    if (restated) input = { ...input, kind: restated.target.meta.kind, applies: restated.target.meta.applies, expires_at: restated.target.meta.expires_at };
    return this.commitApproved(caller, input, { where, text, at, appliesText, target, commitMark, restatedVersion: restated?.expectedVersion });
  }

  /** After admission, preserve the SDK CAS and journal order for new entries and canonical replacements. */
  private async commitApproved(caller: MemoryCaller, input: MemoryCommitInput, prepared: {
    where: ReturnType<typeof placeOf>; text: string; at: string; appliesText: string; target: Located | null;
    commitMark: ReturnType<MemoryOperations["begin"]>; restatedVersion?: number;
  }): Promise<MemoryWriteResult> {
    const { where, text, at, appliesText, target, commitMark } = prepared;
    // Approved by a policy rather than the person: the write gate's (automatic) or a plugin's install-time grant (its own namespace).
    const automatic = input.source === "auto" || input.source === "plugin";
    const requiresPromotion = input.source === "auto";
    const by = requiresPromotion ? "policy" : memoryActor(caller);
    // Direct saves and the person’s explicit words have a receipt until a later edit supersedes it.
    const personalWrite = input.source === "said" || input.source === "manual";
    const policy = input.approved_by?.by === "policy" ? input.approved_by : { by: "policy" as const, policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION };
    const rule = input.source === "plugin"
      ? tryUiText("workbench.memory.rule.plugin", { plugin: caller.plugin_id ?? "?" }) ?? `Saved by plugin "${caller.plugin_id ?? "?"}"`
      : memoryGateRuleText();
    if (where.scope === "character" && caller.character) this.ports.ledger.noteOwner({ scope: "character", owner: where.owner, project_id: where.project, title: caller.character.title, subject: caller.character.id });
    if (target) {
      if (caller.person) this.ports.bindEditTargets?.([target.entry.memory_id]);
      const replacement = this.operations.formal(caller, target, "replace", prepared.restatedVersion);
      const before = replacement.expected_version;
      const meta: MemoryMetaRecord = { ...target.meta, kind: input.kind, applies: input.applies, source: input.source, basis: input.basis, approved_by: input.approved_by,
        evidence: [...new Map([...target.meta.evidence, ...input.evidence].map(item => [JSON.stringify(item), item])).values()].slice(-6), expires_at: input.expires_at ?? target.meta.expires_at, updated_at: at };
      const settled = requiresPromotion ? await this.settleByPolicy(caller, { ...input, policy }, where, target.entry, text, meta) : undefined;
      const updated = settled?.entry ?? await this.ports.backend.withCaller(caller).update({ scope: input.scope, owner: where.owner, memory_id: target.entry.memory_id,
          ...replacement, change: { text, meta: toEntryMeta(meta, target.entry.meta) } });
      if (settled) {
        const recorded = this.ports.ledger.transaction(() => {
          const change = this.promotions.recordPromoted(caller, { operation_id: settled.operation_id, candidate_id: settled.candidate_id,
            scope: input.scope, owner: where.owner, entry: updated, before_version: settled.before_version, policy, at });
          this.operations.committed(caller, commitMark, { memory_id: updated.memory_id, version: updated.version });
          if (input.candidate_id) this.markCandidateKept(caller.actor_id, input.candidate_id, updated.memory_id);
          return change;
        });
        return { outcome: "replaced", reason: tryUiText("workbench.memory.write.auto-replaced") ?? "Automatic replacement recorded; you can undo it", applies_text: appliesText, candidate: null, change_id: recorded.change_id,
          memory: this.scopeCommands.item({ scope: input.scope, owner: where.owner, project: where.project, entry: updated, meta }) };
      }
      const change = this.ports.ledger.transaction(() => {
        this.operations.committed(caller, commitMark, { memory_id: updated.memory_id, version: updated.version });
        this.promotions.link(caller.actor_id, updated.memory_id, input.sources ?? []);
        this.ports.ledger.addRevision(updated.memory_id, { version: updated.version, change: "replaced", by, at });
        if (!automatic) disableEarlierContentUndo(this.ports.ledger, updated.memory_id, updated.version);
        return this.recordChange(caller, { kind: automatic ? "auto_replaced" : "replaced", scope: input.scope, owner: where.owner, project_id: where.project, memory_id: updated.memory_id, text,
          applied_version: updated.version, by, rule: automatic ? rule : null,
          ...(automatic ? { policy: { policy: policy.policy, version: policy.version }, ...(meta.evidence.length ? { trigger_evidence: meta.evidence } : {}) } : {}),
          reason: input.why ? tryUiText("workbench.memory.change.reason-basis", { why: input.why }) ?? `Basis: ${input.why}` : null, undo: automatic || personalWrite ? { action: "restore", version: before } : null });
      });
      return { outcome: "replaced",
        reason: personalWrite
          ? tryUiText("workbench.memory.write.replaced-undo") ?? "Replaced the previous memory; the older version stays in history and you can undo it"
          : tryUiText("workbench.memory.write.replaced") ?? "Replaced the previous memory; the older version stays in history",
        applies_text: appliesText,
        memory: this.scopeCommands.item({ scope: input.scope, owner: where.owner, project: where.project, entry: updated, meta }), candidate: null, change_id: change.change_id };
    }
    const origin = input.origin ?? await this.originFor(caller, input.scope, input.source, { said: input.said, why: input.why, at });
    const facts = { kind: input.kind, source: input.source, basis: input.basis, evidence: input.evidence.slice(-6), applies: input.applies, expires_at: input.expires_at,
      approved_by: input.approved_by, plugin_id: input.retainedMeta?.namespace ?? (caller.consumer === "plugin" ? caller.plugin_id ?? null : null) };
    // Learned content needs promotion; a trusted plugin's own namespace uses its existing save grant.
    const creation = this.operations.begin(caller, "append", { kind: "append", scope: input.scope, owner: where.owner });
    const candidate = requiresPromotion ? await this.policyCandidate(caller, input.candidate_id, where, "promote") : undefined;
    const promoting = requiresPromotion ? input.candidate_id! : undefined;
    const condition = promoting ? this.operations.condition(caller, `promote:${promoting}`, { kind: "promote", scope: input.scope, owner: where.owner,
      candidate_id: promoting, expected_version: input.candidate_version ?? candidate?.version ?? 0 }) : undefined;
    // One table, one step: a suggestion gone under this operation's own promotion is already this memory; only its record is missing.
    const entry = promoting && !candidate ? await this.promotedEarlier(caller, input.scope, where.owner, promoting, condition!.expected_version)
      : promoting
      ? await this.ports.backend.withCaller(caller).candidates.promote({ scope: input.scope, owner: where.owner, candidate_id: promoting,
        ...condition!,
        policy: policy.policy, version: policy.version, origin, meta: toEntryMeta(facts, candidate?.meta) })
      : await this.ports.backend.withCaller(caller).write({ scope: input.scope, owner: where.owner, text, origin, tags: [input.source, input.kind], meta: toEntryMeta(facts, input.retainedMeta ?? input.classificationMeta),
        operation_id: creation.operation_id, ...(caller.signal ? { signal: caller.signal } : {}) });
    // One table: a promoted suggestion is the same record one version on; a new memory starts at version 1.
    if (entry.version !== (condition ? condition.expected_version + 1 : 1) && !creation.result)
      throw memoryErrors.conflict("A later version superseded the original create result", { key: "workbench.memory.error.check-result" });
    const meta = fromEntryMeta({ ...entry, scope: input.scope, owner: where.owner });
    if (!meta) throw memoryErrors.conflict("Cannot verify committed memory facts", { key: "workbench.memory.error.check-result" });
    if (condition) {
      const change = this.ports.ledger.transaction(() => {
        const recorded = this.promotions.recordPromoted(caller, { operation_id: condition.operation_id, candidate_id: promoting!, scope: input.scope, owner: where.owner, entry, policy, at });
        this.operations.committed(caller, creation, { memory_id: entry.memory_id, version: entry.version });
        this.operations.committed(caller, commitMark, { memory_id: entry.memory_id, version: entry.version });
        if (input.candidate_id) this.markCandidateKept(caller.actor_id, input.candidate_id, entry.memory_id);
        return recorded;
      });
      return { outcome: "written", reason: tryUiText("workbench.memory.write.auto-kept", { rule: memoryGateRuleText() }) ?? `Automatically saved (${memoryGateRuleText()}); you can undo it`, applies_text: appliesText,
        memory: this.scopeCommands.item({ scope: input.scope, owner: where.owner, project: where.project, entry, meta }), candidate: null, change_id: change.change_id };
    }
    const kind: MemoryChangeKind = automatic ? "auto_kept" : input.source === "accepted" ? "accepted" : input.source === "imported" ? "imported" : "kept";
    const change = this.ports.ledger.transaction(() => {
      this.operations.committed(caller, creation, { memory_id: entry.memory_id, version: creation.result?.version ?? entry.version });
      this.operations.committed(caller, commitMark, { memory_id: entry.memory_id, version: creation.result?.version ?? entry.version });
      this.promotions.link(caller.actor_id, entry.memory_id, input.sources ?? []);
      if (entry.version === 1) this.ports.ledger.addRevision(entry.memory_id, { version: 1, change: "created", by, at });
      if (automatic && input.candidate_id) this.markCandidateKept(caller.actor_id, input.candidate_id, entry.memory_id);
      return this.recordChange(caller, { kind, scope: input.scope, owner: where.owner, project_id: where.project, memory_id: entry.memory_id, text,
        applied_version: creation.result?.version ?? entry.version, by, rule: automatic ? rule : null,
        ...(automatic ? { policy: { policy: policy.policy, version: policy.version }, ...(meta.evidence.length ? { trigger_evidence: meta.evidence } : {}) } : {}),
        reason: input.why
          ? tryUiText("workbench.memory.change.reason-basis", { why: input.why }) ?? `Basis: ${input.why}`
          : input.said
            ? tryUiText("workbench.memory.change.reason-said", { said: input.said }) ?? `You said: "${input.said}"`
            : null, undo: automatic || personalWrite ? { action: "remove" } : null });
    });
    return { outcome: "written",
      reason: automatic
        ? input.source === "plugin"
          ? tryUiText("workbench.memory.write.rule-undo", { rule }) ?? `${rule}; you can undo it`
          : tryUiText("workbench.memory.write.auto-kept", { rule }) ?? `Automatically saved (${rule}); you can undo it`
        : personalWrite
          ? tryUiText("workbench.memory.write.kept-undo") ?? "Saved; you can undo it"
          : tryUiText("workbench.memory.write.kept") ?? "Saved",
      applies_text: appliesText,
      memory: this.scopeCommands.item({ scope: input.scope, owner: where.owner, project: where.project, entry, meta }), candidate: null, change_id: change.change_id };
  }

  /** Change, switch off, restore, move or delete one memory (spec §6.5). `undoing` leaves automatic records alone. */
  async change(caller: MemoryCaller, request: MemoryChangeRequest, undoing = false): Promise<MemoryChangeResult> {
    return this.applyChange(caller, request, undoing);
  }

  private async applyChange(caller: MemoryCaller, request: MemoryChangeRequest, undoing: boolean | "classification"): Promise<MemoryChangeResult> {
    const { signal, ...identity } = this.operations.caller(caller);
    caller = Object.freeze({ ...structuredClone(identity), ...(signal ? { signal } : {}) });
    request = structuredClone(request);
    // The Assistant's dedicated forget tool may switch one memory off. Public management binds the asset even for a person; an erase (user
    // decision 61) comes only that way, asked as destructive: the permission service lets the Assistant do it on the person's asking.
    if (this.ports.bindEditTargets) {
      if (!caller.person && !["update", "restore", "enable", "disable", "erase"].includes(request.action)) throw memoryErrors.forbidden("Memory management requires a direct human caller", { key: "workbench.memory.error.person-only" });
      this.ports.bindEditTargets([request.memory_id], request.action === "erase" && !caller.person ? "destructive" : "local_write");
    } else if (!caller.person && !(caller.consumer === "assistant" && request.action === "disable")) {
      throw memoryErrors.forbidden("Caller cannot edit this memory", { key: "workbench.memory.error.edit-forbidden" });
    }
    this.ports.assertCurrent?.();
    this.operations.changeRequest(caller, request);
    if (request.action === "move") return this.moves.change(caller, request);
    if (request.action === "erase") return this.moves.erase(caller, request);
    const located = await this.scopeCommands.find(caller, String(request.memory_id ?? ""), undoing === "classification" || request.action === "reclassify" && request.classification?.lifecycle === "session").catch(async error => {
      if ((error as { code?: string }).code === "memory.not_found") {
        const recovered = await this.edits.recoverClassification(caller, request);
        if (recovered) return recovered;
      }
      const old = this.operations.find(caller, `purge:${request.memory_id}`);
      if (request.action !== "remove" || !old || (error as { code?: string }).code !== "memory.not_found") throw error;
      if (caller.memory_session && !isDeepStrictEqual(this.operations.find(caller, "change-request")?.session_binding, caller.memory_session)) throw error;
      const target = this.operations.purgeRecovery(caller, request.memory_id, `change:${request.memory_id}`, "remove",
        this.scopeCommands.scopesFor(caller, undefined, true));
      await this.purge(caller, target, target.entry.version);
      return undefined;
    });
    if (!located) {
      const old = this.operations.find(caller, `purge:${request.memory_id}`)!;
      const change = this.recordChange(caller, { kind: "removed", scope: old.scope, owner: old.owner, project_id: old.scope === "character" ? caller.project_id : null, memory_id: request.memory_id,
        text: "", by: "person", rule: null, reason: null, undo: null });
      return { memory: null, change: changeView(change) };
    }
    if (request.action === "reclassify" && !caller.memory_session && located.entry.meta.session_ref) throw memoryErrors.invalid("Session memory edit requires the original binding", { key: "workbench.memory.error.session-only" });
    if (request.action !== "remove") assertManagedMemorySession(caller, located.entry.meta);
    if (request.classification !== undefined && request.action !== "reclassify") throw memoryErrors.invalid("Changing classification requires reclassification", { key: "workbench.memory.error.classification-only" });
    const { scope, owner, project } = located;
    this.ports.bindChangeTarget?.({ scope, owner, project: project ?? null });
    if (request.action !== "remove") this.preferences.assertEnabled(caller.actor_id, located);
    caller.signal?.throwIfAborted();
    this.operations.changeRequest(caller, request, { scope: located.scope, owner: located.owner, version: located.entry.version });
    // An assistant, agent or other non-person caller that read an older version does not overwrite what changed since (the person's
    // newer edit stays); only the person's own local saves go last-write-wins (Decision 88 / D6, user 2026-12-10 for QEA-56).
    if (!caller.person && request.expected_version !== undefined && request.expected_version !== located.entry.version
      && !this.operations.find(caller, `change:${located.entry.memory_id}`)) throw memoryErrors.conflict("Memory changed since it was read", { key: "workbench.memory.error.memory-changed" });
    // A single-user local change applies to the live version, last write wins (Decision 88 / D6); `expected_version` is only the observed
    // version, and an edit's change record keeps the version it replaced for undo. A retry of the same operation keeps its first base.
    const stamp = this.operations.begin(caller, `change:${request.memory_id}`, { kind: request.action, scope, owner, memory_id: located.entry.memory_id, expected_version: located.entry.version, original_state: located.meta.state,
      ...(request.action === "enable" && located.meta.state_reason ? { original_reason: located.meta.state_reason } : {}) });
    const at = stamp.at;
    const by = memoryActor(caller);
    switch (request.action) {
      case "renew": case "reclassify": case "update": case "restore": return this.edits.apply(caller, located, request, at, undoing);
      case "disable": case "enable": {
        // Asked by the person through the Assistant: switched off in the Assistant's name, and the person can switch it back on.
        const assistant = by === "assistant";
        const meta: MemoryMetaRecord = { ...located.meta, state: request.action === "disable" ? "disabled" : "active",
          state_reason: request.action === "disable" ? (assistant ? "assistant" : "person") : null, updated_at: at };
        const entry = await this.saveFacts(caller, located, meta, located.meta);
        this.ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by, at });
        const change = this.recordChange(caller, { kind: request.action === "disable" ? "disabled" : "enabled", scope, owner, project_id: project ?? null, memory_id: located.entry.memory_id, text: located.entry.text,
          applied_version: entry.version, by, rule: null,
          reason: assistant ? tryUiText("workbench.memory.change.assistant-disabled") ?? "Paused by the Assistant at your request; you can undo it" : null,
          undo: undoing ? null : request.action === "disable" && stamp.original_state === "active" ? { action: "enable" }
            : request.action === "enable" && stamp.original_state === "disabled" ? { action: "disable", ...(stamp.original_reason ? { reason: stamp.original_reason } : {}) } : null });
        return { memory: this.scopeCommands.item({ ...located, entry, meta }), change: changeView(change) };
      }
      case "remove": {
        await this.purge(caller, located, stamp.expected_version!);
        const change = this.recordChange(caller, { kind: "removed", scope, owner, project_id: project ?? null, memory_id: located.entry.memory_id, text: "", by, rule: null, reason: null, undo: null });
        return { memory: null, change: changeView(change) };
      }
      default: throw memoryErrors.invalid("Unsupported memory action", { key: "common.error.invalid" });
    }
  }

  /* ---- candidates ---- */

  /**
   * Waiting candidates in the caller's scopes; `anywhere` (the person only): in every project they have candidates in.
   * Prologue's candidate box holds each candidate and its state; the Host keeps what explains it (why, from which work,
   * why it was held back, what it would replace). Left alone for 14 days, a suggestion goes quietly: it was never in effect.
   */
  async candidates(caller: MemoryCaller, filter: { scope?: MemoryScope | "all"; work_id?: string; anywhere?: boolean } = {}): Promise<MemoryCandidate[]> {
    if (!caller.person && caller.purpose === "task") caller = { ...caller, purpose: "management", source_use: undefined };
    const anywhere = filter.anywhere === true && caller.person === true;
    const owners = new Map(this.scopeCommands.scopesFor(caller, filter.scope && filter.scope !== "all" ? [filter.scope] : undefined, true).map(where => [`${where.scope}:${where.owner}`, where]));
    if (anywhere) for (const note of this.ports.ledger.candidates(caller.actor_id)) owners.set(`${note.scope}:${note.owner}`, { scope: note.scope, owner: note.owner, project: note.project_id });
    const out: MemoryCandidate[] = [], targets: Array<{ scope: MemoryScope; owner: string; project: string | null; entry: MemoryBackendCandidate }> = [];
    for (const where of owners.values()) {
      if (!caller.person && !consumerAccess(this.scopeCommands.prefsAt(caller.actor_id, where), caller.consumer, caller.plugin_id).allowed) continue;
      const holder = anywhere ? { ...caller, project_id: where.project } : caller;
      const canonical = new Map<string, MemoryBackendCandidate>();
      for (const record of await this.candidateFacts.records(holder, where.scope, where.owner, canonical)) {
        if (record.state !== "pending") continue;
        if (filter.work_id && record.work?.work_id !== filter.work_id) continue;
        // Waiting in the ledger but no longer in the SDK: its decision is not listed as one still to make.
        const live = canonical.get(record.candidate_id);
        if (!live || candidateExpired(live, this.now().getTime())) continue;
        targets.push({ scope: where.scope, owner: where.owner, project: where.project ?? null, entry: live });
        out.push(candidateView(record));
      }
    }
    caller.signal?.throwIfAborted();
    if (!caller.person && targets.some(row => {
      const prefs = this.scopeCommands.prefsAt(caller.actor_id, row);
      return !consumerAccess(prefs, caller.consumer, caller.plugin_id).allowed
        || !callerClassAllowed(prefs, caller, row.scope, row.entry.meta, caller.source_use ? "formation" : "task");
    })) throw memoryErrors.forbidden("Memory class permissions changed during read", { key: "workbench.memory.error.access-changed" });
    return out.filter(item => ![...owners.values()].some(where => this.isForgotten(where.scope, where.owner, "memory-candidate", item.candidate_id)))
      .sort((a, b) => compareCodeUnits(a.created_at, b.created_at));
  }

  /**
   * Suggest keeping something the person did not ask for (spec §6.1): a candidate only, until they accept it. The
   * first version's rules hold: one suggestion of the same text ever, at most three waiting per work, never what is kept.
   */
  async propose(caller: MemoryCaller, input: ProposalInput, options: ProposalOptions = {}): Promise<MemoryCandidate> {
    assertFormationFacts(input.basis, input.evidence);
    const who = this.operations.caller({ ...caller });
    const where = placeOf(who, input.scope);
    const request = structuredClone(input), conditions = structuredClone(options);
    return this.ports.ledger.withProposalIntake(where.scope, where.owner, () => this.admitProposal(who, where, request, conditions));
  }

  private async admitProposal(caller: MemoryCaller, where: ReturnType<typeof placeOf>, input: ProposalInput, options: ProposalOptions): Promise<MemoryCandidate> {
    caller.signal?.throwIfAborted();
    this.preferences.assertFormation(caller.actor_id, where, input.from, options.gate === true);
    const text = input.text.trim();
    if (!text) throw memoryErrors.invalid("Memory text is empty", { key: "workbench.memory.error.text-required" });
    const candidateCaller: MemoryCaller = { ...caller, purpose: "management", source_use: caller.source_use ?? "explicit",
      candidate_access: { purpose: "proposal-check", operation_id: caller.operation_id!, scope: input.scope === "personal" ? "user" : input.scope, owner: where.owner } };
    const canonical = new Map<string, MemoryBackendCandidate>();
    let earlier = await this.candidateFacts.records(candidateCaller, input.scope, where.owner, canonical);
    // One table: only a suggestion still waiting in the SDK has a canonical candidate; a settled one is the ledger's alone.
    earlier = earlier.filter(note => {
      const live = canonical.get(note.candidate_id);
      return !live || !candidateExpired(live, this.now().getTime());
    });
    const work = caller.work ?? null;
    if (options.sources && !this.sourceAllowed(caller.actor_id, input.scope, where.owner, options.sources)) throw memoryErrors.forbidden("Forgotten source cannot form a new memory", { key: "workbench.memory.error.source-forgotten" });
    const replay = this.operations.find(caller, "propose");
    const prior = options.combines ? (await this.ports.backend.withCaller(candidateCaller).candidates.list(input.scope, where.owner)).find(item => item.candidate_id === options.combines) : undefined;
    const combines = prior?.sources?.length && options.sources
      && prior.sources.every(old => options.sources!.some(ref => ref.event_id === old.event_id && ref.version === old.version))
      && options.sources.some(ref => !prior.sources!.some(old => old.event_id === ref.event_id))
      && earlier.some(note => note.candidate_id === prior.candidate_id && sameText(note.text, text) && note.kind === input.kind && isDeepStrictEqual(note.applies, input.applies ?? {}));
    if (options.combines && !combines && !replay) throw memoryErrors.conflict("Combining sources requires a current suggestion and an independent original", { key: "common.error.conflict" });
    // Checking against what is kept: a caller that may read none of this space has nothing kept there to repeat.
    const kept = this.scopeCommands.located(caller, input.scope, where.owner);
    const formal = caller.person ? await kept : await refusedAsNothing(kept);
    const prefs = this.scopeCommands.prefsAt(caller.actor_id, where);
    // A settled suggestion's class: the memory it became, else the kind the ledger kept (its SDK tombstone carries no readable body).
    const keptMeta = new Map(formal.map(located => [located.entry.memory_id, located.entry.meta]));
    earlier = earlier.filter(note => caller.person || callerClassAllowed(prefs, caller, input.scope,
      canonical.get(note.candidate_id)?.meta ?? (note.memory_id ? keptMeta.get(note.memory_id) : undefined) ?? { kind: note.kind, classification: null }, "formation"));
    // Source accumulation creates a new candidate; it never edits the old candidate's immutable source identities.
    const alreadySuggested = (item: MemoryCandidateRecord) => {
      if (item.state === "expired" || (combines && item.candidate_id === options.combines)) return false;
      // A correction names an asset and its exact new words. A comma or a comparison sign can reverse the decision.
      if (input.supersedes) return item.supersedes === input.supersedes && sameText(item.text, text);
      return sameText(item.text, text);
    };
    if (!replay && earlier.some(alreadySuggested))
      throw memoryErrors.invalid("Memory already suggested", { key: "workbench.memory.error.already-suggested" }, { reason: "already-suggested" });
    if (!replay && formal.some(located => sameText(located.entry.text, text))) throw memoryErrors.invalid("Memory already kept", { key: "workbench.memory.error.already-kept" }, { reason: "already-kept" });
    if (!replay && work && earlier.filter(item => item.work?.work_id === work.work_id && item.state === "pending").length >= PENDING_PER_WORK)
      throw memoryErrors.limit("Pending suggestion limit reached for this work", { key: "workbench.memory.error.suggestion-limit", args: { count: PENDING_PER_WORK } }, { reason: "pending-full" });
    const target = input.supersedes ? formal.find(item => item.entry.memory_id === input.supersedes) : undefined;
    const formalExpiry = options.formal_expires_at === undefined ? target?.meta.expires_at ?? null : options.formal_expires_at;
    if (formalExpiry !== null && !Number.isFinite(Date.parse(formalExpiry))) throw memoryErrors.invalid("Invalid expiry for the proposed memory", { key: "workbench.settings-memory.choose-valid-expiry-time" });
    const retained: AgentMemoryMeta = options.classificationMeta ?? target?.entry.meta ?? newMemoryClassification(caller, formalExpiry);
    const mark = this.operations.begin(caller, "propose", { kind: "propose", scope: input.scope, owner: where.owner, expected_version: 0,
      ...(input.supersedes ? { memory_id: input.supersedes } : {}), formal_expires_at: formalExpiry });
    const at = mark.at;
    const evidence = input.evidence ?? [{ kind: "work" as const, text: input.why.trim().slice(0, 200), ...(work ? { ref: { kind: "work", id: work.work_id } } : {}), at }];
    const facts = { kind: input.kind, source: "accepted" as MemorySource, basis: input.basis, evidence, applies: input.applies ?? {}, expires_at: null, approved_by: { by: "person" } as MemoryApproval,
      plugin_id: caller.consumer === "plugin" ? caller.plugin_id ?? null : null };
    this.preferences.assertFormation(caller.actor_id, where, input.from, options.gate === true);
    const classified = toEntryMeta({ ...facts, plugin_id: retained.namespace ?? facts.plugin_id }, retained);
    // The Authority's question names no class, so this owner checks the suggestion's own class against the forming switches it
    // reads now (live and the Run's frozen ones) right before the write.
    if (!caller.person && !callerClassAllowed(this.scopeCommands.prefsAt(caller.actor_id, where), caller, input.scope, classified, "formation"))
      throw memoryErrors.forbidden("Suggestions disabled for this memory class", { key: "workbench.memory.error.class-off" });
    const held = await this.ports.backend.withCaller(candidateCaller).candidates.propose({ scope: input.scope, owner: where.owner, text, origin: `Suggestion · ${input.from}`, tags: [input.from, input.kind], meta: { ...classified, expires_at_ms: Math.min(formalExpiry ? Date.parse(formalExpiry) : Infinity, Date.parse(at) + CANDIDATE_TTL_MS) },
      ...(options.sources?.length ? { sources: [...options.sources] } : {}),
      expected_version: 0, operation_id: mark.operation_id, ...(caller.signal ? { signal: caller.signal } : {}) });
    const record: MemoryCandidateRecord = { candidate_id: held.candidate_id, version: held.version,
      ...(held.sources?.length ? { source_refs: held.sources.map(({ event_id, version }) => ({ event_id, version })) } : {}), actor_id: caller.actor_id, owner: where.owner, scope: input.scope,
      project_id: where.project, formal_expires_at: formalExpiry, kind: input.kind, text, applies: input.applies ?? {}, basis: input.basis, why: input.why.trim().slice(0, 300),
      // Instruction-like text says so however it came in, so the person sees why before accepting.
      from: input.from, work, hold_reason: input.hold_reason ?? looksLikeInstruction(text), supersedes: input.supersedes ?? null, state: "pending", created_at: at, memory_id: null };
    this.ports.ledger.transaction(() => {
      // A replay returns the SDK receipt. The person may already have decided this candidate since the original proposal.
      if (this.operations.find(caller, "propose")?.phase === "committed") return;
      this.ports.ledger.saveCandidate(record);
      this.operations.committed(caller, mark, { candidate_id: held.candidate_id, version: held.version });
    });
    return candidateView(record);
  }

  /**
   * The person keeps a suggestion (as it was, or reworded). It goes in through Prologue's candidate box with the person
   * as approver; one that corrects an existing memory updates that memory (its history keeps the old version).
   */
  async accept(caller: MemoryCaller, candidateId: string, input: { text?: string; expected_version?: number } = {}): Promise<{ candidate: MemoryCandidate; memory: MemoryItem | null }> {
    caller = this.operations.caller(caller);
    personOnly(caller, "Only the person can accept a memory suggestion");
    const candidateScope = new Map<string, MemoryBackendCandidate>();
    const record = await this.ownCandidate(caller, candidateId, candidateScope);
    this.preferences.assertEnabled(caller.actor_id, { ...record, project: record.project_id });
    const original = this.operations.find(caller, `accept:${candidateId}`);
    if (record.state !== "pending" && !original) throw memoryErrors.invalid("Suggestion is no longer pending",
      { key: record.state === "accepted" ? "workbench.memory.error.already-kept" : "workbench.memory.error.suggestion-missing" });
    const text = typeof input.text === "string" && input.text.trim() ? input.text.trim() : record.text;
    const holder: MemoryCaller = { ...caller, project_id: record.project_id ?? caller.project_id, work: record.work };
    // Gone from the SDK only when an earlier try of this same decision already committed there; the retry confirms it.
    const candidate = candidateScope.get(candidateId);
    if (!candidate && !original) throw memoryErrors.conflict("Suggestion no longer available", { key: "workbench.memory.error.suggestion-missing" });
    const backend = this.ports.backend.withCaller(holder);
    const entries = await this.scopeCommands.located(holder, record.scope, record.owner);
    this.preferences.assertEnabled(caller.actor_id, { ...record, project: record.project_id });
    if (original?.phase === "committed") {
      const current = entries.find(one => one.entry.memory_id === original.result?.memory_id);
      if (!current || current.entry.version !== original.result?.memory_version || current.entry.text !== text
        || record.state !== "accepted" || record.memory_id !== current.entry.memory_id || record.version !== original.result?.version
        || input.expected_version !== undefined && input.expected_version !== original.expected_version)
        throw memoryErrors.conflict("Accepted suggestion result changed", { key: "workbench.memory.error.check-result" });
      this.ports.bindEditTargets?.([current.entry.memory_id]);
      for (const twin of this.duplicateSuggestions(holder, record, candidate ?? current.entry, candidateScope, text, true))
        await this.candidateFacts.settle(holder, twin, "discarded");
      if (this.isForgotten(record.scope, record.owner, "memory", current.entry.memory_id)) throw memoryErrors.conflict("Accepted memory was deleted", { key: "workbench.memory.error.forgotten" });
      return { candidate: candidateView(record), memory: this.scopeCommands.item(current) };
    }
    const target = candidate?.replacement ? entries.find(located => located.entry.memory_id === candidate.replacement!.memory_id) : original
      ? (original.memory_id ? entries.find(located => located.entry.memory_id === original.memory_id) : undefined)
      : (record.supersedes ? entries.find(located => located.entry.memory_id === record.supersedes) : undefined)
        ?? entries.find(located => located.meta.kind === record.kind && located.meta.expires_at === record.formal_expires_at
          && isDeepStrictEqual(located.meta.applies, record.applies) && sameWords(located.entry.text, text));
    if ((original?.memory_id || candidate?.replacement) && !target) throw memoryErrors.conflict("Original suggestion target is unreadable", { key: "workbench.memory.error.check-result" });
    if (target) this.ports.bindEditTargets?.([target.entry.memory_id]);
    const decision = this.operations.begin(caller, `accept:${candidateId}`, { kind: "accept", scope: record.scope, owner: record.owner,
      candidate_id: candidateId, ...(target ? { memory_id: target.entry.memory_id } : {}), expected_version: input.expected_version ?? record.version });
    if (input.expected_version !== undefined && input.expected_version !== decision.expected_version) throw memoryErrors.conflict("Retry changed the original suggestion version", { key: "workbench.memory.error.suggestion-changed" });
    const date = this.date(decision.at);
    const whyShort = record.why.slice(0, 120);
    const origin = record.scope === "project" && record.work
      ? tryUiText("workbench.memory.origin.accepted-work", { title: record.work.title, date, why: whyShort }) ?? `Approved suggestion · Work "${record.work.title}" · ${date} · Basis: ${whyShort}`
      : tryUiText("workbench.memory.origin.accepted", { date, why: whyShort }) ?? `Approved suggestion · ${date} · Basis: ${whyShort}`;
    const at = decision.at;
    if (!target && record.formal_expires_at === undefined) throw memoryErrors.invalid("Suggestion lacks a retention decision", { key: "workbench.memory.error.suggestion-retention" });
    const formalExpiry = record.formal_expires_at === undefined ? target?.meta.expires_at ?? null : record.formal_expires_at;
    // One table: a retried acceptance whose SDK commit landed finds the suggestion already turned into the memory (same id);
    // its stored meta is what the original acceptance sent, so the replay sends the identical input.
    const held = candidate?.meta ?? (original ? entries.find(one => one.entry.memory_id === candidateId)?.entry.meta : undefined);
    const facts = { kind: record.kind, source: "accepted" as MemorySource, basis: record.basis,
      evidence: [{ kind: "work" as const, text: record.why.slice(0, 200), ...(record.work ? { ref: { kind: "work", id: record.work.work_id } } : {}), at }],
      applies: record.applies, expires_at: formalExpiry, approved_by: { by: "person" } as MemoryApproval, plugin_id: target?.meta.plugin_id ?? held?.namespace ?? null };
    let located: Located, change: MemoryChangeKind, revision: MemoryRevision;
    if (target) {
      const meta: MemoryMetaRecord = { ...target.meta, ...facts,
        evidence: [...new Map([...target.meta.evidence, ...facts.evidence].map(item => [JSON.stringify(item), item])).values()].slice(-6), updated_at: at };
      const targetCondition = candidate?.replacement ? { expected_version: candidate.replacement.expected_version }
        : this.operations.formal(caller, target, `accept-target:${candidateId}`);
      const entry = await backend.candidates.settleInto({ scope: record.scope, owner: record.owner, candidate_id: candidateId,
        candidate_expected_version: decision.expected_version!, operation_id: decision.operation_id, ...(caller.signal ? { signal: caller.signal } : {}),
        target: { memory_id: target.entry.memory_id, expected_version: targetCondition.expected_version, change: { text, meta: toEntryMeta(meta, target.entry.meta) } }, by: { by: "person" } });
      revision = { version: entry.version, change: "replaced", by: "person", at };
      located = { scope: record.scope, owner: record.owner, project: record.project_id, entry, meta: fromEntryMeta({ ...entry, scope: record.scope, owner: record.owner })! };
      change = "replaced";
    } else {
      const entry = await backend.candidates.accept({ scope: record.scope, owner: record.owner, candidate_id: candidateId,
        expected_version: decision.expected_version!, operation_id: decision.operation_id, ...(caller.signal ? { signal: caller.signal } : {}), text, origin, meta: toEntryMeta(facts, held) });
      // One table: the accepted suggestion is the same record, one version on from the version the person accepted.
      if (entry.version !== decision.expected_version! + 1) throw memoryErrors.conflict("A later revision superseded the accepted suggestion", { key: "workbench.memory.error.memory-changed" });
      revision = { version: entry.version, change: "created", by: "person", at };
      located = { scope: record.scope, owner: record.owner, project: record.project_id, entry, meta: fromEntryMeta({ ...entry, scope: record.scope, owner: record.owner })! };
      change = "accepted";
    }
    // Accepting keeps the suggestion's own id for the memory; settling into another memory names that one.
    if (change === "accepted" && located.entry.memory_id !== candidateId)
      throw memoryErrors.conflict("Cannot verify the committed suggestion link", { key: "workbench.memory.error.check-result" });
    const kept: MemoryCandidateRecord = { ...record, version: located.entry.version, text, state: "accepted", memory_id: located.entry.memory_id };
    const duplicates = this.duplicateSuggestions(holder, record, candidate ?? located.entry, candidateScope, text, false);
    this.ports.ledger.transaction(() => {
      this.operations.committed(caller, decision, { memory_id: located.entry.memory_id, candidate_id: candidateId, version: kept.version,
        memory_version: located.entry.version });
      this.promotions.link(caller.actor_id, located.entry.memory_id, candidate?.sources ?? record.source_refs ?? []);
      this.ports.ledger.addRevision(located.entry.memory_id, revision);
      if (change === "replaced") disableEarlierContentUndo(this.ports.ledger, located.entry.memory_id, located.entry.version);
      this.recordChange(holder, { kind: change, scope: record.scope, owner: record.owner, project_id: record.project_id, memory_id: located.entry.memory_id, text: located.entry.text,
        applied_version: located.entry.version, by: "person", rule: null,
        reason: tryUiText("workbench.memory.change.reason-basis", { why: record.why.slice(0, 120) }) ?? `Basis: ${record.why.slice(0, 120)}`, undo: null });
      this.ports.ledger.saveCandidate(kept);
      for (const twin of duplicates) this.operations.candidate(holder, twin, "discarded");
    });
    for (const twin of duplicates) await this.candidateFacts.settle(holder, twin, "discarded");
    if (this.isForgotten(record.scope, record.owner, "memory", located.entry.memory_id)) throw memoryErrors.conflict("Accepted memory was deleted", { key: "workbench.memory.error.forgotten" });
    return { candidate: candidateView(kept), memory: this.scopeCommands.item(located) };
  }

  private duplicateSuggestions(caller: MemoryCaller, record: MemoryCandidateRecord, original: Pick<MemoryBackendCandidate, "meta"> & { replacement?: MemoryBackendCandidate["replacement"] },
    candidates: ReadonlyMap<string, MemoryBackendCandidate>, text: string, resume: boolean): MemoryCandidateRecord[] {
    const pending: MemoryCandidateRecord[] = [];
    for (const note of this.ports.ledger.candidates(caller.actor_id)) {
      if (note.candidate_id === record.candidate_id || note.state !== "pending" || note.scope !== record.scope || note.owner !== record.owner
        || note.kind !== record.kind || note.formal_expires_at !== record.formal_expires_at || note.supersedes !== record.supersedes
        || !isDeepStrictEqual(note.applies, record.applies) || !sameWords(note.text, text)) continue;
      if (this.isForgotten(note.scope, note.owner, "memory-candidate", note.candidate_id)) continue;
      const twin = candidates.get(note.candidate_id), operation = this.operations.find(caller, `discarded:${note.candidate_id}`);
      // Already closed in the SDK by an earlier try of this same decision: the retry confirms it and settles the ledger.
      if (!twin) {
        if (resume && operation) pending.push(note);
        continue;
      }
      if (!sameWords(twin.text, text) || !isDeepStrictEqual(twin.replacement, original.replacement)
        || twin.meta.namespace !== original.meta.namespace || !isDeepStrictEqual(twin.meta.classification, original.meta.classification)
        || !isDeepStrictEqual(twin.meta.session_ref, original.meta.session_ref)) continue;
      if (resume && !operation) continue;
      pending.push({ ...note, version: twin.version });
    }
    return pending;
  }

  async discard(caller: MemoryCaller, candidateId: string, expectedVersion?: number): Promise<{ candidate: MemoryCandidate }> {
    caller = this.operations.caller(caller);
    personOnly(caller, "Only the person can discard a memory suggestion");
    const record = await this.ownCandidate(caller, candidateId);
    if (record.state !== "pending" && !this.operations.find(caller, `discarded:${candidateId}`)) throw memoryErrors.invalid("Suggestion no longer available", { key: "workbench.memory.error.suggestion-missing" });
    const original = this.operations.find(caller, `discarded:${candidateId}`);
    if (expectedVersion !== undefined && expectedVersion !== (original?.expected_version ?? record.version)) throw memoryErrors.conflict("Suggestion changed since it was read", { key: "workbench.memory.error.suggestion-changed" });
    return { candidate: candidateView(await this.candidateFacts.settle(caller,record, "discarded")) };
  }

  /* ---- recent changes ---- */

  async changes(caller: MemoryCaller, filter: { scope?: MemoryScope | "all"; work_id?: string; limit?: number } = {}): Promise<MemoryChange[]> {
    return this.managementPages.changes(caller, filter);
  }

  /**
   * Take an automatic change back: a written one is deleted, a replaced one goes back, a switched-off one comes back.
   * A written or replaced one is taken back only while the entry is still the gate's own: once the person has said,
   * accepted or edited it, undoing the automatic write would delete or overwrite their words.
   */
  async undo(caller: MemoryCaller, changeId: string): Promise<{ change: MemoryChange }> {
    caller = this.operations.caller(caller);
    if (!caller.person && !this.ports.bindEditTargets) throw memoryErrors.forbidden("Caller cannot undo this memory edit", { key: "workbench.memory.error.undo-forbidden" });
    const record = this.ports.ledger.change(changeId);
    if (!record || record.actor_id !== caller.actor_id) throw memoryErrors.not_found("Memory change not found", { key: "workbench.memory.error.change-missing" });
    if (!this.scopeCommands.scopesFor(caller, undefined, true).some(scope => scope.scope === record.scope && scope.owner === record.owner))
      throw memoryErrors.scope("Original change is outside the current scope", { key: "workbench.memory.error.operation-scope" });
    if (record.memory_id) this.ports.bindEditTargets?.(record.undo?.action === "recreate"
      ? [record.memory_id, record.undo.memory_id] : [record.memory_id]);
    if (!caller.person && (!record.memory_id || !(record.undo?.action === "enable" || record.undo?.action === "restore" || record.kind === "enabled" && record.undo?.action === "disable")))
      throw memoryErrors.forbidden("Caller cannot undo this memory edit", { key: "workbench.memory.error.undo-forbidden" });
    const holder: MemoryCaller = { ...caller, project_id: record.scope === "project" ? record.owner : record.project_id ?? caller.project_id };
    const originalEdit = record.undo?.action === "restore" && record.operation_id
      ? this.operations.find({ ...holder, operation_id: record.operation_id }, "change-request") : undefined;
    const classificationUndo = originalEdit?.kind === "reclassify";
    if (classificationUndo && !isDeepStrictEqual(originalEdit.session_binding, holder.memory_session))
      throw memoryErrors.forbidden("Reclassification undo requires the original management context", { key: "workbench.memory.error.undo-classification" });
    if (record.state === "undone") return { change: changeView(record) };
    const finish = (removing = false) => {
      const { trigger_evidence, ...current } = this.ports.ledger.change(changeId) ?? record;
      const undone: MemoryChangeRecord = { ...current, state: "undone", undone_by: memoryActor(holder), undoable: false,
        ...(removing ? { text: "", reason: null, undo: null } : trigger_evidence ? { trigger_evidence } : {}) };
      this.ports.ledger.saveChange(undone);
      return { change: changeView(undone) };
    };
    if (!record.undoable && !record.undo && (record.kind === "auto_kept" || record.kind === "kept") && record.memory_id
      && Number.isSafeInteger(record.applied_version) && record.applied_version! > 0) {
      const accepted = this.ports.ledger.forgetting.read().decisions.find(one => one.actor_id === holder.actor_id && one.operation_id === holder.operation_id
        && one.scope === record.scope && one.owner === record.owner && one.selection_mode === "related" && one.memories.length === 1
        && one.memories[0]!.memory_id === record.memory_id && one.memories[0]!.version === record.applied_version);
      if (accepted) {
        const target = this.operations.purgeRecovery(holder, record.memory_id, `undo:${changeId}`, "undo",
          this.scopeCommands.scopesFor(caller, undefined, true), record.applied_version);
        if (target.scope !== record.scope || target.owner !== record.owner || target.scope !== accepted.scope || target.owner !== accepted.owner)
          throw memoryErrors.conflict("Undo cleanup scope differs from the accepted decision", { key: "common.error.conflict" });
        return (await this.purge(holder, target, record.applied_version!, () => finish(true)))!;
      }
    }
    if (!record.undoable || !record.undo || (!record.memory_id && record.undo.action !== "recreate")) throw memoryErrors.invalid("Memory change is not undoable", { key: "workbench.memory.error.undo-unavailable" });
    const located = record.memory_id ? await this.scopeCommands.find(holder, record.memory_id, classificationUndo).catch(error => {
      if ((error as { code?: string }).code !== "memory.not_found" || record.undo?.action === "restore") throw error;
      return null;
    }) : null;
    const plan: MemoryUndoPlan = record.undo;
    if (plan.action === "enable" && (plan.clear_expiry || located?.meta.expires_at && Date.parse(located.meta.expires_at) <= this.now().getTime()))
      throw memoryErrors.invalid("Undo cannot extend an expired memory", { key: "workbench.memory.error.undo-expired" });
    const priorUndo = this.operations.find(holder, `undo:${changeId}`);
    if (plan.action !== "recreate" && located && record.applied_version !== undefined && located.entry.version !== record.applied_version && !priorUndo)
      throw memoryErrors.conflict("Newer memory version blocks undo", { key: "workbench.memory.error.undo-newer" });
    const undoMark = plan.action !== "recreate" && located ? this.operations.begin(holder, `undo:${changeId}`, { kind: "undo", scope: located.scope, owner: located.owner,
      memory_id: located.entry.memory_id, expected_version: record.applied_version ?? located.entry.version }) : undefined;
    if (plan.action !== "remove") this.preferences.assertEnabled(caller.actor_id, { ...record, project: holder.project_id });
    const ownWrite = (record.kind === "kept" || record.kind === "replaced")
      && (located?.meta.source === "said" || located?.meta.source === "manual");
    if (located && (plan.action === "remove" || plan.action === "restore") && !AUTOMATIC_SOURCES.includes(located.meta.source) && !ownWrite
      && !(plan.action === "restore" && (record.kind === "edited" || record.kind === "restored"))) {
      this.ports.ledger.saveChange({ ...record, undoable: false, undo: null });
      throw memoryErrors.invalid("Personal adoption blocks undo of an automatic save", { key: "workbench.memory.error.undo-adopted" });
    }
    if (plan.action === "remove") {
      const target = located ?? this.operations.purgeRecovery(holder, record.memory_id!, `undo:${changeId}`, "undo",
        this.scopeCommands.scopesFor(caller, undefined, true), record.applied_version);
      return (await this.purge(holder, target, undoMark?.expected_version ?? target.entry.version, () => finish(true)))!;
    } else if (plan.action === "recreate") {
      // Undoing a merge brings back the one merged away, as it was.
      await this.commit(this.operations.recreate({ ...holder, person: true }, record), { scope: record.scope, text: plan.text, kind: plan.kind, applies: plan.applies,
        source: plan.source === "auto" ? "manual" : plan.source, ...restoredEntryFacts(plan.snapshot), sources: plan.source_refs ?? [] });
    } else if (located) {
      const memoryId = located.entry.memory_id;
      if (plan.action === "restore") await this.applyChange(holder, { memory_id: memoryId, action: "restore", version: plan.version, expected_version: undoMark!.expected_version }, classificationUndo ? "classification" : true);
      else if (plan.action === "disable" && plan.reason) {
        // Undoing an automatic resume switches it off again for the same reason, so it still comes back when its basis does.
        const entry = await this.ports.backend.withCaller(holder).disable({ scope: located.scope, owner: located.owner,
          memory_id: memoryId, expected_version: undoMark!.expected_version!, operation_id: undoMark!.operation_id,
          reason: plan.reason, ...(caller.signal ? { signal: caller.signal } : {}) });
        await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); this.ports.assertCurrent?.();
        this.ports.ledger.transaction(() => {
          this.ports.ledger.addRevision(memoryId, { version: entry.version, change: "edited", by: memoryActor(holder), at: this.now().toISOString() });
          this.recordChange(holder, { kind: "disabled", scope: located.scope, owner: located.owner, project_id: located.project ?? record.project_id ?? null, memory_id: memoryId, text: entry.text,
            applied_version: entry.version, by: memoryActor(holder), rule: null, reason: null, undo: null });
          this.ports.ledger.saveChange({ ...record, state: "undone", undone_by: memoryActor(holder), undoable: false });
        });
      }
      else await this.change(holder, { memory_id: memoryId, action: plan.action, expected_version: undoMark!.expected_version }, true);
    }
    return finish();
  }

  /* ---- learning from work ---- */

  worthLearning(caller: MemoryCaller, said: readonly string[]): boolean { return this.learning.worthLearning(caller, said); }
  learningContext(caller: MemoryCaller) { return this.learning.context(caller); }
  learnFromWork(caller: MemoryCaller, input: Parameters<MemoryLearning["learn"]>[1]) { return this.learning.learn(caller, input); }

  /* ---- interface signals ---- */

  /** Count one interface event (spec §6.1 item 3). A single event never forms a memory; enough of them only suggest one. */
  async signal(caller: MemoryCaller, report: MemorySignalReport): Promise<MemorySignalResult> {
    const scope = report.scope ?? "personal";
    const where = placeOf(caller, scope);
    const prefs = this.scopeCommands.prefsAt(caller.actor_id, where);
    const threshold = { ...SIGNAL_THRESHOLD };
    if (!prefs.enabled || !this.preferences.formAllowed(caller.actor_id, where) || !prefs.learn_from_ui) return { state: "off", count: 0, distinct: 0, candidate_id: null, threshold };
    const situation = report.situation ?? {};
    const key = [scope, where.owner, report.signal, report.subject.capability_id, situation.plugin_id ?? "", situation.object_kind ?? ""].join("|");
    const counted = this.ports.ledger.countSignal({ actor_id: caller.actor_id, key, event_id: report.event_id, occurrence: report.occurrence ?? report.event_id, at: this.now().toISOString() });
    let candidate_id: string | null = null;
    if (counted.state === "counted" && counted.count >= threshold.count && counted.distinct >= threshold.distinct) {
      // A plugin id is a UUID: it is not words for the person, and a long run of letters and digits reads as a secret, so it only goes in `applies`.
      const place = situation.label?.trim().slice(0, 40) || situation.object_kind || "";
      const label = report.subject.label.trim().slice(0, 80);
      const text = report.signal === "accepted" || report.signal === "rewritten"
        ? place
          ? report.signal === "rewritten"
            ? tryUiText("workbench.memory.signal.often-rewritten-in", { place, label }) ?? `Usually uses "${label}" in ${place} (typically edited first)`
            : tryUiText("workbench.memory.signal.often-in", { place, label }) ?? `Usually uses "${label}" in ${place}`
          : report.signal === "rewritten"
            ? tryUiText("workbench.memory.signal.often-rewritten", { label }) ?? `Usually uses "${label}" (typically edited first)`
            : tryUiText("workbench.memory.signal.often", { label }) ?? `Usually uses "${label}"`
        : place
          ? tryUiText("workbench.memory.signal.skip-in", { place, label }) ?? `Usually does not need "${label}" in ${place}`
          : tryUiText("workbench.memory.signal.skip", { label }) ?? `Usually does not need "${label}"`;
      const candidate = await this.propose({ ...caller, work: null }, { scope, text, kind: "preference", basis: "inferred", from: "signal",
        why: tryUiText("workbench.memory.signal.why", { count: counted.count, distinct: counted.distinct }) ?? `Interface action: ${counted.count} times across ${counted.distinct} distinct situations`,
        applies: situation.plugin_id ? { plugin_ids: [situation.plugin_id] } : {},
        hold_reason: tryUiText("workbench.memory.signal.hold") ?? "Inferred from interface actions, so it needs your approval before taking effect" }).catch(() => null);
      candidate_id = candidate?.candidate_id ?? null;
    }
    return { state: counted.state, count: counted.count, distinct: counted.distinct, candidate_id, threshold };
  }

  /* ---- upkeep: keeping memories from going stale (spec §6.4) ---- */

  /**
   * One pass over every scope: expired and long-unused automatic ones are switched off, automatic duplicates are merged,
   * ones whose object is gone are switched off (and resume by themselves when it is back), and pairs that may repeat or contradict each
   * other go to the person — upkeep never chooses between the person's own words. Every change is undoable in
   * recent changes; nothing is ever deleted for good here.
   */
  async upkeep(caller: MemoryCaller, options: { projects: readonly string[];
    tidy?: (entries: Array<{ memory_id: string; text: string; kind: MemoryFormalKind; source: MemorySource }>, project_id: string | null) => Promise<{ duplicates: Array<[string, string]>; conflicts: Array<{ a: string; b: string; why: string }> } | null>;
    objectState?: (ref: { kind: string; id: string; project_id: string | null }) => Promise<"ok" | "missing" | "unknown">;
  }): Promise<MemoryUpkeepReport> {
    caller = this.operations.caller(caller);
    caller.signal?.throwIfAborted();
    const now = this.now(), at = now.toISOString(), day = 86_400_000;
    const report: MemoryUpkeepReport = { at, expired: 0, unused: 0, merged: 0, basis_gone: 0, resumed: 0, pairs: 0, tidied: false };
    // The person's, each project's, and each project's Characters' (kept per project).
    const scopes: Array<{ scope: MemoryScope; owner: string; project: string | null }> = [{ scope: "personal", owner: caller.actor_id, project: null },
      ...[...new Set(options.projects)].flatMap(id => [{ scope: "project" as const, owner: id, project: id },
        ...[...new Set([...this.ports.ledger.owners(id), ...this.ports.ledger.candidateOwners(id)].filter(owner => owner.scope === "character").map(owner => owner.owner))]
          .map(owner => ({ scope: "character" as const, owner, project: id }))])];
    this.maintenance.pruneOrphans(caller, scopes);
    for (const where of scopes) {
      caller.signal?.throwIfAborted();
      if (!this.scopeCommands.prefsAt(caller.actor_id, where).enabled) continue;
      const holder: MemoryCaller = { ...caller, project_id: where.project ?? caller.project_id, person: true, purpose: "management" };
      await this.maintenance.recover(holder, where.scope, where.owner, report);
    }
    for (const where of scopes) {
      caller.signal?.throwIfAborted();
      const holder: MemoryCaller = { ...caller, project_id: where.project ?? caller.project_id, person: true, purpose: "management" };
      await this.candidateFacts.expire(holder, where.scope, where.owner);
      if (!this.scopeCommands.prefsAt(caller.actor_id, where).enabled) continue;
      const located = await this.scopeCommands.located(holder, where.scope, where.owner);
      if (!located.length) continue;
      for (const one of located) {
        if (one.meta.state === "active" && one.meta.expires_at && Date.parse(one.meta.expires_at) <= now.getTime()) {
          const expiredDate = formatLocalDate(new Date(one.meta.expires_at), this.ports.timeZone);
          if (await this.maintenance.state(holder, one, "expired", "disable",
            tryUiText("workbench.memory.upkeep.expired-on", { date: expiredDate }) ?? `Expired on ${expiredDate}`,
            "auto_disabled", { action: "enable", clear_expiry: true })) report.expired += 1;
          continue;
        }
        // What it rests on: an object deleted or no longer readable switches it off as `basis-gone`; back again, only that reason resumes
        // by itself. One the person (or the Assistant for them) switched off stays off whatever happens to its basis.
        const object = one.meta.evidence.find(item => item.kind === "object" && item.ref)?.ref;
        if (object && typeof object !== "string" && options.objectState) {
          const state = await options.objectState({ kind: object.kind, id: object.id, project_id: object.project_id ?? where.project })
            .catch(error => { if (caller.signal?.aborted) throw error; return "unknown" as const; });
          if (state === "missing" && one.meta.state === "active") {
            if (await this.maintenance.state(holder, one, "basis_gone", "disable",
              tryUiText("workbench.memory.upkeep.basis-gone", { kind: object.kind, id: object.id }) ?? `Source item no longer exists or cannot be read (${object.kind} ${object.id})`,
              "auto_disabled", { action: "enable" })) report.basis_gone += 1;
          }
          else if (state === "ok" && one.meta.state === "disabled" && one.meta.state_reason === "basis-gone") {
            if (await this.maintenance.state(holder, one, "resumed", "resume",
              tryUiText("workbench.memory.upkeep.basis-restored") ?? "Source item can be read again",
              "resumed", { action: "disable", reason: "basis-gone" })) report.resumed += 1;
          }
        }
      }
      // Duplicates: two automatic ones merge (the older keeps both provenances); anything involving the person's words goes to them.
      const pairsRaised = new Set(this.ports.ledger.pairs(caller.actor_id).map(pair => pairKey(pair.a.memory_id, pair.b.memory_id, pair.kind)));
      const raise = (a: Located, b: Located, kind: MemoryPair["kind"], why: string) => {
        const key = pairKey(a.entry.memory_id, b.entry.memory_id, kind);
        if (pairsRaised.has(key)) return;
        pairsRaised.add(key);
        this.ports.ledger.savePair(caller.actor_id, { pair_id: `pair-${this.newId()}`, kind, scope: where.scope, project_id: where.project, owner: where.owner,
          a: { memory_id: a.entry.memory_id, text: a.entry.text, source: a.meta.source }, b: { memory_id: b.entry.memory_id, text: b.entry.text, source: b.meta.source }, why, created_at: at, state: "pending" });
        report.pairs += 1;
      };
      const active = () => located.filter(one => one.meta.state === "active");
      const mergedAway = new Set<string>();
      const handleDuplicate = async (a: Located, b: Located, why: string) => {
        if (mergedAway.has(a.entry.memory_id) || mergedAway.has(b.entry.memory_id) || pairsRaised.has(pairKey(a.entry.memory_id, b.entry.memory_id, "duplicate"))) return;
        const autoMerge = () => this.scopeCommands.prefsAt(caller.actor_id, where).auto_merge;
        // Automatic merges keep the survivor's access, applicability and retention rules. Different rules need a person's review.
        const boundaries = (one: Located) => [one.meta.kind, one.entry.meta.namespace, one.entry.meta.session_ref,
          one.entry.meta.classification, one.meta.applies, one.meta.expires_at];
        if (autoMerge() && a.meta.source === "auto" && b.meta.source === "auto" && isDeepStrictEqual(boundaries(a), boundaries(b))
          && a.meta.created_at !== null && b.meta.created_at !== null) {
          const [keep, drop] = a.meta.created_at <= b.meta.created_at ? [a, b] : [b, a];
          if (await this.maintenance.merge(holder, keep, drop, why, autoMerge)) { report.merged += 1; mergedAway.add(drop.entry.memory_id); }
          else if (!autoMerge()) raise(a, b, "duplicate", why);
        } else raise(a, b, "duplicate", why);
      };
      // Only a structured, model-selected pair can start a merge. Rejected or absent answers leave entries untouched.
      const fingerprint = located.map(one => `${one.entry.memory_id}:${one.entry.version}:${one.meta.state}`).sort().join("|");
      const tidyKey = `tidy:${where.scope}:${where.owner}`;
      if (options.tidy && active().length >= 2 && (this.ports.ledger.marker(caller.actor_id, tidyKey)?.body as { fingerprint?: string } | undefined)?.fingerprint !== fingerprint) {
        const current = active();
        const byId = new Map(current.map(one => [one.entry.memory_id, one]));
        const found = await options.tidy(current.map(one => ({ memory_id: one.entry.memory_id, text: one.entry.text, kind: one.meta.kind, source: one.meta.source })), where.project)
          .catch(error => { if (caller.signal?.aborted) throw error; return null; });
        caller.signal?.throwIfAborted();
        if (found) {
          report.tidied = true;
          for (const [x, y] of found.duplicates) { caller.signal?.throwIfAborted(); const a = byId.get(x), b = byId.get(y); if (a && b && a !== b) await handleDuplicate(a, b, tryUiText("workbench.memory.upkeep.duplicate-why") ?? "Same meaning"); }
          for (const conflict of found.conflicts) { caller.signal?.throwIfAborted(); const a = byId.get(conflict.a), b = byId.get(conflict.b); if (a && b && a !== b) raise(a, b, "conflict", conflict.why || (tryUiText("workbench.memory.upkeep.conflict-why") ?? "These two statements contradict each other")); }
          caller.signal?.throwIfAborted();
          this.ports.ledger.setMarker(caller.actor_id, tidyKey, { fingerprint: located.filter(one => !mergedAway.has(one.entry.memory_id)).map(one => `${one.entry.memory_id}:${one.entry.version}:${one.meta.state}`).sort().join("|") }, at);
        }
      }
      // Automatic ones not used for UNUSED_AFTER_DAYS are switched off (after merging, so a merged one counts its provenances once).
      for (const one of located.filter(item => !mergedAway.has(item.entry.memory_id) && item.meta.state === "active" && item.meta.source === "auto")) {
        const used = this.ports.ledger.lastUse(one.entry.memory_id)?.at ?? one.meta.created_at;
        if (used !== null && now.getTime() - Date.parse(used) > UNUSED_AFTER_DAYS * day
          && await this.maintenance.state(holder, one, "unused", "disable",
            tryUiText("workbench.memory.upkeep.unused", { days: UNUSED_AFTER_DAYS }) ?? `Unused for ${UNUSED_AFTER_DAYS} days`,
            "auto_disabled", { action: "enable" }, used)) report.unused += 1;
      }
    }
    caller.signal?.throwIfAborted();
    this.ports.ledger.setMarker(caller.actor_id, "upkeep", report, at);
    return report;
  }

  /** When upkeep last ran, and what it did. */
  lastUpkeep(actorId: string): MemoryUpkeepReport | null {
    return (this.ports.ledger.marker(actorId, "upkeep")?.body as MemoryUpkeepReport | undefined) ?? null;
  }

  /** Pairs waiting for the person in the caller's scopes: both still there and in effect. */
  async pairs(caller: MemoryCaller, filter: { scope?: MemoryScope | "all" } = {}): Promise<MemoryPair[]> {
    const owners = new Set(this.scopeCommands.scopesFor(caller, filter.scope && filter.scope !== "all" ? [filter.scope] : undefined, true).map(where => `${where.scope}:${where.owner}`));
    const out: MemoryPair[] = [];
    for (const pair of this.ports.ledger.pairs(caller.actor_id)) {
      if (pair.state !== "pending" || !owners.has(`${pair.scope}:${pair.owner}`)) continue;
      const live = new Map((await this.scopeCommands.located({ ...caller, project_id: pair.project_id ?? caller.project_id }, pair.scope, pair.owner)).map(one => [one.entry.memory_id, one]));
      const a = live.get(pair.a.memory_id), b = live.get(pair.b.memory_id), now = this.now();
      if (!a || !b || a.meta.state !== "active" || b.meta.state !== "active" || isExpired(a.meta, now) || isExpired(b.meta, now)) continue;
      const { owner: _owner, state: _state, ...view } = pair;
      out.push({ ...view, a: { ...pair.a, text: a.entry.text }, b: { ...pair.b, text: b.entry.text } });
    }
    return out;
  }

  /** The person keeps one (the other is switched off, recoverable) or both (the pair is not raised again). */
  async resolvePair(caller: MemoryCaller, pairId: string, keep: "a" | "b" | "both"): Promise<{ resolved: boolean }> {
    personOnly(caller, "Only the person can resolve a memory pair");
    const pair = this.ports.ledger.pairs(caller.actor_id).find(item => item.pair_id === pairId);
    if (!pair) throw memoryErrors.not_found("Memory pair not found", { key: "workbench.memory.error.pair-missing" });
    if (pair.state !== "pending") return { resolved: true };
    this.preferences.assertEnabled(caller.actor_id, { ...pair, project: pair.project_id });
    const holder: MemoryCaller = { ...caller, project_id: pair.project_id ?? caller.project_id };
    if (keep !== "both") {
      const other = keep === "a" ? pair.b : pair.a;
      await this.change(holder, { memory_id: other.memory_id, action: "disable" }).catch(error => { if (!(error instanceof ActionError && error.code === "memory.not_found")) throw error; });
    }
    this.ports.ledger.savePair(caller.actor_id, { ...pair, state: "resolved" });
    return { resolved: true };
  }

  changeBatch(caller: MemoryCaller, request: import("@molis-ai/molis-work-contracts/services/memory").MemoryBatchRequest) { return this.batch.change(caller, request); }
  listOperations(caller: MemoryCaller, query: import("@molis-ai/molis-work-contracts/services/memory").MemoryOperationsQuery) {
    personOnly(caller, "Only the person can list pending memory operations");
    caller.signal?.throwIfAborted();
    if (query.scope === undefined && !caller.memory_session) throw memoryErrors.invalid("Global operation listing requires a memory scope", { key: "common.error.invalid" });
    const scopes = this.scopeCommands.scopesFor(caller, query.scope === undefined ? undefined : query.scope === "project" ? ["project", "character"] : [query.scope]);
    return this.operations.list(caller, query, scopes);
  }

  clearScope(caller: MemoryCaller, scope: MemoryScope) { return this.scopeCommands.clearScope(caller, scope); }
  exportScope(caller: MemoryCaller, scope: MemoryScope) { return this.scopeCommands.exportScope(caller, scope); }
  importScope(caller: MemoryCaller, scope: MemoryScope, pack: unknown) { return this.scopeCommands.importScope(caller, scope, pack); }

  /* ---- internals ---- */

  /** The waiting suggestion; gone only when an earlier try of this same decision already committed it in the SDK, which the retry confirms. */
  private async policyCandidate(caller: MemoryCaller, candidateId: string | undefined, where: { scope: MemoryScope; owner: string },
    step: "promote" | "policy-settle"): Promise<MemoryBackendCandidate | undefined> {
    const existing = (await this.ports.backend.withCaller(caller).candidates.list(where.scope, where.owner)).find(item => item.candidate_id === candidateId);
    if (!existing && !(candidateId && this.operations.find(caller, `${step}:${candidateId}`))) throw memoryErrors.not_found("Original suggestion is unavailable", { key: "workbench.memory.error.suggestion-missing" });
    return existing;
  }

  private async promotedEarlier(caller: MemoryCaller, scope: MemoryScope, owner: string, memoryId: string, expectedVersion: number): Promise<MemoryBackendEntry> {
    const entry = (await this.ports.backend.withCaller(caller).list(scope, owner)).find(item => item.memory_id === memoryId);
    if (!entry || entry.version !== expectedVersion + 1 || entry.meta.approved_by?.by !== "policy")
      throw memoryErrors.conflict("Automatic promotion result changed", { key: "workbench.memory.error.check-result" });
    return entry;
  }

  /** Both the formal replacement and candidate association use the SDK's single conditional decision. */
  private async settleByPolicy(caller: MemoryCaller, input: { candidate_id?: string; candidate_version?: number; policy: { policy: string; version: number } }, where: { scope: MemoryScope; owner: string },
    entry: MemoryBackendEntry, text: string, meta: MemoryMetaRecord): Promise<{ entry: MemoryBackendEntry; operation_id: string; candidate_id: string; before_version: number }> {
    const candidate = await this.policyCandidate(caller, input.candidate_id, where, "policy-settle"), candidate_id = input.candidate_id!;
    if (candidate?.replacement && candidate.replacement.memory_id !== entry.memory_id) throw memoryErrors.conflict("Suggestion replacement target changed", { key: "workbench.memory.error.operation-changed" });
    const mark = this.operations.begin(caller, `policy-settle:${candidate_id}`, { kind: "settleInto", ...where,
      candidate_id, memory_id: entry.memory_id, expected_version: candidate?.replacement?.expected_version ?? entry.version,
      candidate_expected_version: input.candidate_version ?? candidate?.version ?? 0 });
    const updated = await this.ports.backend.withCaller(caller).candidates.settleInto({ ...where, candidate_id,
      candidate_expected_version: mark.candidate_expected_version!, operation_id: mark.operation_id, ...(caller.signal ? { signal: caller.signal } : {}),
      target: { memory_id: entry.memory_id, expected_version: mark.expected_version!, change: { text, meta: toEntryMeta(meta, entry.meta) } },
      by: { by: "policy", policy: input.policy.policy, version: input.policy.version } });
    return { entry: updated, operation_id: mark.operation_id, candidate_id, before_version: mark.expected_version! };
  }

  private markCandidateKept(actorId: string, candidateId: string, memoryId: string): void {
    const note = this.ports.ledger.candidates(actorId).find(item => item.candidate_id === candidateId);
    if (note) this.ports.ledger.saveCandidate({ ...note, state: "accepted", memory_id: memoryId });
  }

  /** Metadata edits preserve current classification/session and state; explicit state changes use their own CAS. */
  private async saveFacts(caller: MemoryCaller, located: { scope: MemoryScope; owner: string; entry: MemoryBackendEntry }, meta: MemoryMetaRecord, before?: MemoryMetaRecord): Promise<MemoryBackendEntry> {
    caller = this.operations.caller(caller);
    // Switching a memory off only narrows its use, so it stays allowed while forming memories is off.
    if (meta.state === "disabled" && (before?.state ?? (located.entry.disabled ? "disabled" : "active")) !== "disabled") caller = { ...caller, change: "disable" };
    const where = { scope: located.scope, owner: located.owner, memory_id: located.entry.memory_id };
    const nextMeta = toEntryMeta(meta, located.entry.meta);
    if (!isDeepStrictEqual(nextMeta, located.entry.meta) || this.operations.find(caller, `facts:${located.entry.memory_id}`)) {
      located.entry = await this.ports.backend.withCaller(caller).update({ ...where, ...this.operations.formal(caller, located, "facts"), change: { text: located.entry.text, meta: nextMeta } });
    }
    const was = before?.state ?? (located.entry.disabled ? "disabled" : "active");
    if (meta.state === "active" && (was !== "active" || this.operations.find(caller, `resume:${located.entry.memory_id}`))) {
      located.entry = await this.ports.backend.withCaller(caller).resume({ ...where, ...this.operations.formal(caller, located, "resume") });
    } else if (meta.state !== "active" && (was !== meta.state || before?.state_reason !== meta.state_reason || this.operations.find(caller, `${meta.state}:${located.entry.memory_id}`))) {
      const request = { ...where, ...this.operations.formal(caller, located, meta.state), reason: meta.state_reason ?? "person" };
      located.entry = await this.ports.backend.withCaller(caller).disable(request);
    }
    return located.entry;
  }

  private async purge<T = void>(caller: MemoryCaller, located: MemoryPurgeTarget, expectedVersion: number, afterForget?: () => T, movedTo?: "personal" | "project"): Promise<T | undefined> {
    caller = this.operations.caller(caller);
    const where = { scope: located.scope, owner: located.owner };
    const condition = located.condition ?? this.operations.formal(caller, located, "purge", expectedVersion);
    this.ports.bindChangeTarget?.({ ...where, project: where.scope === "project" ? where.owner : where.scope === "character" ? caller.project_id : null });
    let accepted = false;
    try {
    await this.forgetting.prepare(caller, where, [{ memory_id: located.entry.memory_id, version: expectedVersion }]);
    accepted = true;
    const backend = this.ports.backend.withCaller(caller);
    const removal = await this.operations.tombstoneFirst(caller, where, located.entry.memory_id, condition,
      at => backend.tombstone({ ...where, memory_id: located.entry.memory_id, ...at }));
    await backend.remove({ ...where, memory_id: located.entry.memory_id, ...removal });
    await this.ports.beforeEffect?.();
    caller.signal?.throwIfAborted();
    return this.ports.ledger.transaction(() => {
      this.ports.ledger.forget(located.entry.memory_id, "related", movedTo ? { moved_to: movedTo } : undefined); return afterForget?.();
    });
    } catch (error) { return this.forgetting.failed(caller, error, accepted); }
  }

  private async ownCandidate(caller: MemoryCaller, candidateId: string, canonical = new Map<string, MemoryBackendCandidate>()): Promise<MemoryCandidateRecord> {
    const note = this.ports.ledger.candidates(caller.actor_id).find(item => item.candidate_id === candidateId);
    if (!note) throw memoryErrors.not_found("Suggestion not found", { key: "workbench.memory.error.suggestion-missing" });
    const holder = caller.person && caller.project_id === null ? { ...caller, project_id: note.project_id } : caller;
    const record = (await this.candidateFacts.records(holder, note.scope, note.owner, canonical)).find(item => item.candidate_id === candidateId);
    if (!record) throw memoryErrors.not_found("Suggestion not found", { key: "workbench.memory.error.suggestion-missing" });
    const held = canonical.get(candidateId);
    if (held) assertManagedMemorySession(caller, held.meta);
    return record;
  }

  private recordChange(caller: MemoryCaller, input: { kind: MemoryChangeKind; scope: MemoryScope; owner: string; project_id?: string | null; memory_id: string | null; text: string;
    by: MemoryChange["by"]; rule: string | null; policy?: MemoryChange["policy"]; trigger_evidence?: MemoryEvidence[]; reason: string | null; undo: MemoryUndoPlan | null; applied_version?: number }): MemoryChangeRecord {
    const record: MemoryChangeRecord = { change_id: caller.operation_id ? `change-${caller.operation_id}:${input.kind}:${input.memory_id ?? input.scope}` : `change-${this.newId()}`,
      ...(caller.operation_id ? { operation_id: caller.operation_id } : {}), ...(input.applied_version !== undefined ? { applied_version: input.applied_version } : {}), actor_id: caller.actor_id, owner: input.owner, kind: input.kind, memory_id: input.memory_id,
      scope: input.scope, project_id: input.scope === "project" ? input.owner : input.scope === "character" ? (input.project_id ?? caller.project_id ?? null) : null, text: input.text, by: input.by, rule: input.rule,
      ...(input.policy ? { policy: input.policy } : {}), ...(input.trigger_evidence?.length ? { trigger_evidence: input.trigger_evidence } : {}), reason: input.reason,
      work: caller.work ?? null, at: this.now().toISOString(), undoable: !!input.undo, state: "active", undo: input.undo };
    const existing = this.ports.ledger.change(record.change_id);
    if (existing && input.kind !== "cleared") return existing;
    this.ports.ledger.saveChange(record);
    return record;
  }

  private date(at?: string): string {
    const activeLocale = resolveMemoryIntlLocale(this.ports.locale);
    return new Intl.DateTimeFormat(activeLocale, { timeZone: this.ports.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, dateStyle: "medium" }).format(at ? new Date(at) : this.now());
  }

  /** Provenance in words. A personal memory's names no work of a project, only the person's own words. */
  private async originFor(caller: MemoryCaller, scope: MemoryScope, source: MemorySource, input: { said?: string; why?: string; at?: string }): Promise<string> {
    const date = this.date(input.at);
    const workTitle = scope !== "personal" && caller.work ? caller.work.title : null;
    const whyShort = (input.why ?? "").slice(0, 120);
    switch (source) {
      case "said":
        return workTitle
          ? tryUiText("workbench.memory.origin.said-work", { title: workTitle, date, said: input.said ?? "" }) ?? `Work "${workTitle}" · ${date} · You said: "${input.said ?? ""}"`
          : tryUiText("workbench.memory.origin.said", { date, said: input.said ?? "" }) ?? `${date} · You said: "${input.said ?? ""}"`;
      case "manual": return tryUiText("workbench.memory.origin.manual", { date }) ?? `${date} · Added in settings`;
      case "imported": return tryUiText("workbench.memory.origin.imported", { date }) ?? `${date} · Imported`;
      case "auto":
        return workTitle
          ? tryUiText("workbench.memory.origin.auto-work", { rule: memoryGateRuleText(), title: workTitle, date, why: whyShort }) ?? `${memoryGateRuleText()} · Work "${workTitle}" · ${date} · Basis: ${whyShort}`
          : tryUiText("workbench.memory.origin.auto", { rule: memoryGateRuleText(), date, why: whyShort }) ?? `${memoryGateRuleText()} · ${date} · Basis: ${whyShort}`;
      case "accepted":
        return workTitle
          ? tryUiText("workbench.memory.origin.accepted-work", { title: workTitle, date, why: whyShort }) ?? `Approved suggestion · Work "${workTitle}" · ${date} · Basis: ${whyShort}`
          : tryUiText("workbench.memory.origin.accepted", { date, why: whyShort }) ?? `Approved suggestion · ${date} · Basis: ${whyShort}`;
      case "plugin":
        return tryUiText("workbench.memory.origin.plugin", { plugin: caller.plugin_id ?? "?", date }) ?? `Saved by plugin "${caller.plugin_id ?? "?"}" · ${date}`;
    }
  }
}
