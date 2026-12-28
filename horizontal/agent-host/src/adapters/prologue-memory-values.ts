import type { MemoryPage, MemoryRecord, MemoryMeta, MemorySourceIdentity, MemorySourceSnapshot, MemoryExtractor, MemoryFormationInput, MemoryFormationResult, MemoryCallerContext, MemoryPromotionIdentity, MemoryPromotionPolicy, MemoryRecaller } from "@prologue/sdk";
import { createConservativeCounter } from "@prologue/sdk";
import type { AgentMemoryPage, AgentMemoryEntry as Entry, AgentMemoryMeta as Meta, AgentMemoryCandidateEntry as Candidate, AgentMemorySourceIdentity, AgentMemorySourceSnapshot, AgentMemoryCaller, AgentMemoryExtractor, AgentMemoryDraftNote, AgentMemoryFormationContext, AgentMemoryFormationInput, AgentMemoryFormationResult, AgentMemoryFormationSlot, AgentMemoryPromotion, AgentMemoryPromotionIdentity, AgentStartRequest, AgentMemoryUseReceipt, AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import type { PrologueEffects } from "./prologue-effects.js";
import type { RunRecord } from "./prologue-run-store.js";

type SdkMeta = MemoryMeta;

/** The SDK boundary owns the complete value translation, shared by public reads and promotion callbacks. */
export const sourceIdentityView = (source: MemorySourceIdentity): AgentMemorySourceIdentity => ({ event_id: source.eventId, version: source.version,
  speaker: { ...source.speaker }, derivation: source.derivation, occurred_at_ms: source.occurredAtMs,
  ...(source.about ? { about: { event_id: source.about.eventId, version: source.about.version } } : {}) });

const sourceSnapshotView = (source: MemorySourceSnapshot): AgentMemorySourceSnapshot => ({ ...sourceIdentityView(source), text: source.text });

export const sourceIdentityToSdk = (source: AgentMemorySourceIdentity): MemorySourceIdentity => ({ eventId: source.event_id, version: source.version,
  speaker: { ...source.speaker }, derivation: source.derivation, occurredAtMs: source.occurred_at_ms,
  ...(source.about ? { about: { eventId: source.about.event_id, version: source.about.version } } : {}) });

/**
 * Work's applicability dimensions as the SDK's generic tags: one fixed key each. The SDK intersects across keys and
 * unions within one, as the dimensions always did. An object is its exact (plugin, kind, id) triple, kept as JSON text.
 * A memory is read only where the reader binds one of its spaces, and a Character's own only in work that Character carries.
 */
const TAG_SPACE = "space", TAG_CHARACTER = "character", TAG_PLUGIN = "plugin", TAG_KIND = "object-kind", TAG_OBJECT = "object";

interface Dimensions { spaces?: string[]; characters?: string[]; plugins?: string[]; object_kinds?: string[]; objects?: { plugin_id: string; kind: string; id: string }[] }

const dimensionTags = (dimensions: { readonly spaces?: readonly string[]; readonly characters?: readonly string[];
  readonly plugins?: readonly string[]; readonly object_kinds?: readonly string[];
  readonly objects?: readonly { plugin_id: string; kind: string; id: string }[] }): Record<string, string[]> => ({
  ...(dimensions.spaces ? { [TAG_SPACE]: [...dimensions.spaces] } : {}),
  ...(dimensions.characters ? { [TAG_CHARACTER]: [...dimensions.characters] } : {}),
  ...(dimensions.plugins ? { [TAG_PLUGIN]: [...dimensions.plugins] } : {}),
  ...(dimensions.object_kinds ? { [TAG_KIND]: [...dimensions.object_kinds] } : {}),
  ...(dimensions.objects ? { [TAG_OBJECT]: dimensions.objects.map(obj => JSON.stringify([obj.plugin_id, obj.kind, obj.id])) } : {}),
});

/** What a caller reads by, as the SDK asks it: the facts it was given, the spaces it is bound to and the Character carrying it. */
export const readerFacts = (reader: { readonly facts?: AgentMemoryCaller["facts"]; readonly spaces?: readonly string[]; readonly character_id?: string }): { facts?: { tags: Record<string, string[]> } } => {
  const tags = dimensionTags({ ...reader.facts, ...(reader.spaces?.length ? { spaces: reader.spaces } : {}), ...(reader.character_id ? { characters: [reader.character_id] } : {}) });
  return Object.keys(tags).length ? { facts: { tags } } : {};
};

const objectOf = (text: string) => {
  const triple: unknown = JSON.parse(text);
  if (!Array.isArray(triple) || triple.length !== 3 || !triple.every(part => typeof part === "string")) throw new Error("Invalid stored memory audience tuple");
  return { plugin_id: triple[0] as string, kind: triple[1] as string, id: triple[2] as string };
};

const tagDimensions = (tags: Readonly<Record<string, readonly string[]>> | undefined): Dimensions => ({
  ...(tags?.[TAG_SPACE] ? { spaces: [...tags[TAG_SPACE]] } : {}),
  ...(tags?.[TAG_CHARACTER] ? { characters: [...tags[TAG_CHARACTER]] } : {}),
  ...(tags?.[TAG_PLUGIN] ? { plugins: [...tags[TAG_PLUGIN]] } : {}),
  ...(tags?.[TAG_KIND] ? { object_kinds: [...tags[TAG_KIND]] } : {}),
  ...(tags?.[TAG_OBJECT] ? { objects: tags[TAG_OBJECT].map(objectOf) } : {}),
});

/** What Work stores always says where it is used: the SDK hands what names no space to every reader, so such a write is refused here. */
const placed = (when: Meta["applies_when"]): NonNullable<Meta["applies_when"]> => {
  if (!when?.spaces?.length || when.spaces.some(space => !space.trim()) || when.characters?.length === 0)
    throw agentErrors.capability_unavailable("A memory names the spaces it is used in", { key: "common.error.invalid" });
  return when;
};

export const toSdkMemoryMeta = (meta: Meta): SdkMeta => {
  const when = placed(meta.applies_when);
  return {
    ...(meta.classification ? { classification: structuredClone(meta.classification) } : {}),
    ...(meta.session_ref ? { sessionRef: { ...meta.session_ref } } : {}),
    ...(meta.kind !== undefined ? { kind: meta.kind } : {}), ...(meta.source !== undefined ? { source: meta.source } : {}), ...(meta.basis !== undefined ? { basis: meta.basis } : {}),
    appliesWhen: { tags: dimensionTags(when), ...(when.task !== undefined ? { task: when.task } : {}),
      ...(when.from_ms !== undefined ? { fromMs: when.from_ms } : {}), ...(when.until_ms !== undefined ? { untilMs: when.until_ms } : {}) },
    ...(meta.evidence ? { evidence: meta.evidence.map(one => ({ kind: one.kind, ...(one.text !== undefined ? { text: one.text } : {}), ...(one.ref !== undefined ? { ref: one.ref } : {}), ...(one.at_ms !== undefined ? { atMs: one.at_ms } : {}) })) } : {}),
    ...(meta.expires_at_ms !== undefined ? { expiresAtMs: meta.expires_at_ms } : {}), ...(meta.approved_by ? { approvedBy: meta.approved_by } : {}),
    ...(meta.namespace !== undefined ? { namespace: meta.namespace } : {}),
  };
};

export const fromSdkMemoryMeta = (meta: SdkMeta): Meta => ({
  ...(meta.classification ? { classification: { scenes: [...meta.classification.scenes], lifecycle: meta.classification.lifecycle,
    ...(meta.classification.extra ? { extra: Object.fromEntries(Object.entries(meta.classification.extra).map(([key, values]) => [key, [...values]])) } : {}) } } : {}),
  ...(meta.sessionRef ? { session_ref: { ...meta.sessionRef } } : {}),
  ...(meta.kind !== undefined ? { kind: meta.kind } : {}), ...(meta.source !== undefined ? { source: meta.source } : {}), ...(meta.basis !== undefined ? { basis: meta.basis } : {}),
  ...(meta.appliesWhen ? { applies_when: { ...tagDimensions(meta.appliesWhen.tags), ...(meta.appliesWhen.task !== undefined ? { task: meta.appliesWhen.task } : {}),
    ...(meta.appliesWhen.fromMs !== undefined ? { from_ms: meta.appliesWhen.fromMs } : {}), ...(meta.appliesWhen.untilMs !== undefined ? { until_ms: meta.appliesWhen.untilMs } : {}) } } : {}),
  ...(meta.evidence ? { evidence: meta.evidence.map(one => ({ kind: one.kind, ...(one.text !== undefined ? { text: one.text } : {}), ...(one.ref !== undefined ? { ref: one.ref } : {}), ...(one.atMs !== undefined ? { at_ms: one.atMs } : {}) })) } : {}),
  ...(meta.expiresAtMs !== undefined ? { expires_at_ms: meta.expiresAtMs } : {}), ...(meta.approvedBy ? { approved_by: { ...meta.approvedBy } } : {}),
  ...(meta.namespace !== undefined ? { namespace: meta.namespace } : {}),
});

export const memoryView = (entry: MemoryRecord): Entry => ({ memory_id: entry.ref.id, scope: entry.scope as Entry["scope"], owner: entry.owner,
  text: entry.text, origin: entry.origin, tags: [...entry.tags], version: entry.version, meta: fromSdkMemoryMeta(entry.meta ?? {}),
  tombstoned: entry.tombstoned === true,
  ...(entry.disabled ? { disabled: { ...(entry.disabled.reason === undefined ? {} : { reason: entry.disabled.reason }), at_ms: entry.disabled.atMs } } : {}),
  ...(entry.key ? { key: { ...entry.key } } : {}),
  created_at_ms: entry.createdAtMs ?? 0, updated_at_ms: entry.updatedAtMs ?? 0 });

export const candidateView = (item: MemoryRecord): Candidate => ({ candidate_id: item.ref.id, version: item.version,
  ...(item.replacement ? { replacement: { memory_id: item.replacement.ref.id, expected_version: item.replacement.expectedVersion } } : {}),
  ...(item.suggestedBasis === undefined ? {} : { suggested_basis: item.suggestedBasis }),
  ...(item.sources ? { sources: item.sources.map(sourceIdentityView) } : {}), scope: item.scope as Candidate["scope"], owner: item.owner,
  text: item.text, origin: item.origin, tags: [...item.tags], meta: fromSdkMemoryMeta(item.meta), created_at_ms: item.createdAtMs });

/** Translate the whole management page without changing its cursor, counts or hidden costs. */
export function memoryPageView(page: MemoryPage): AgentMemoryPage {
  return { ...page, items: page.items.map(memoryView), cost: {
    directory_entries: page.cost.directoryEntries, directory_enumerations: page.cost.directoryEnumerations,
    directory_traversal: page.cost.directoryTraversal, metadata_reads: page.cost.metadataReads, body_reads: page.cost.bodyReads,
  } };
}

/** SDK formation remains the sole candidate writer. This boundary only translates the App's fixed command. */
export const formationInput = (input: AgentMemoryFormationInput): MemoryFormationInput => input.trigger === "none"
  ? { operationId: input.operation_id, trigger: "none", ...(input.signal ? { signal: input.signal } : {}) }
  : ({ operationId: input.operation_id, trigger: input.trigger,
  ...(input.signal ? { signal: input.signal } : {}),
  ...(input.sources ? { sources: input.sources.map(source => ({ eventId: source.event_id, version: source.version })) } : {}),
  ...(input.slots ? { slots: input.slots.map(slot => ({ id: slot.id, scope: slot.scope, owner: slot.owner, origin: slot.origin,
    meta: toSdkMemoryMeta(slot.meta), ...(slot.replacement ? { replacement: { ref: { kind: "memory" as const, id: slot.replacement.memory_id, revision: 1 },
      expectedVersion: slot.replacement.expected_version } } : {}) })) } : {}),
});

export const formationView = (result: MemoryFormationResult): AgentMemoryFormationResult => ({ operation_id: result.operationId, outcome: result.outcome,
  items: result.items.map(item => ({ slot_id: item.slotId, outcome: item.outcome,
    ...(item.candidate ? { candidate: { candidate_id: item.candidate.ref.id, version: item.candidate.version } } : {}),
    ...(item.code === undefined ? {} : { code: item.code }) })),
  extraction: { calls: result.extraction.calls, ...(result.extraction.usage ? { usage: {
    ...(result.extraction.usage.inputTokens === undefined ? {} : { input_tokens: result.extraction.usage.inputTokens }),
    ...(result.extraction.usage.outputTokens === undefined ? {} : { output_tokens: result.extraction.usage.outputTokens }),
    ...(result.extraction.usage.cachedInputTokens === undefined ? {} : { cached_input_tokens: result.extraction.usage.cachedInputTokens }),
  } } : {}) }, ...(result.code === undefined ? {} : { code: result.code }),
});

/** A per-call ALS snapshot accompanies the extractor without entering the SDK's sources or persistent storage. */
export function prologueMemoryExtractor(extractor: AgentMemoryExtractor,
  current: () => { caller: AgentMemoryCaller; formation?: AgentMemoryFormationContext; validateContext?: (answered?: boolean) => Promise<void>; noted?: (slotId: string, note: AgentMemoryDraftNote) => void; answered?: boolean } | undefined,
  effects: Pick<PrologueEffects, "beforeEffect" | "assertCurrent">): MemoryExtractor {
  const extract = extractor.extract.bind(extractor);
  return { async extract(input) {
    const bound = current();
    if (!bound) throw agentErrors.capability_unavailable("Memory formation lacks a trusted caller", { key: "common.error.invalid" });
    const beforeDispatch = async (answered = false) => {
      await effects.beforeEffect(); await bound.validateContext?.(answered);
      effects.assertCurrent(); input.signal.throwIfAborted();
    };
    await beforeDispatch();
    const result = await extract(structuredClone(bound.caller), { operation_id: input.operationId, trigger: input.trigger,
      sources: input.sources.map(sourceSnapshotView), slots: input.slots.map(slot => ({ id: slot.id, scope: slot.scope as AgentMemoryFormationSlot["scope"],
        owner: slot.owner, origin: slot.origin, meta: fromSdkMemoryMeta(slot.meta),
        ...(slot.replacement ? { replacement: { memory_id: slot.replacement.ref.id, expected_version: slot.replacement.expectedVersion } } : {}) })),
      ...(bound.formation ? { context: structuredClone(bound.formation) } : {}), signal: input.signal, before_dispatch: beforeDispatch,
      limits: { max_sources: input.limits.maxSources, max_slots: input.limits.maxSlots,
        max_drafts: input.limits.maxDrafts ?? Number.POSITIVE_INFINITY,
        max_source_chars: input.limits.maxSourceChars,
        max_draft_chars: input.limits.maxDraftChars ?? Number.POSITIVE_INFINITY,
        timeout_ms: input.limits.timeoutMs } });
    // From here on the SDK asks for proposals; each one rechecks the planned context at its own commit.
    bound.answered = true;
    for (const { slot_id, card_id, until, check_first } of result.drafts) bound.noted?.(slot_id, { ...(card_id === undefined ? {} : { card_id }), ...(until === undefined ? {} : { until }), ...(check_first ? { check_first } : {}) });
    // Return reported use before the SDK's source/grant and Host commit guards decide whether drafts may be saved.
    return { drafts: result.drafts.map(draft => ({ slotId: draft.slot_id, text: draft.text,
      ...(draft.applies_when ? { appliesWhen: { task: draft.applies_when.task } } : {}),
      ...(draft.suggested_basis === undefined ? {} : { suggestedBasis: draft.suggested_basis }),
      evidence: draft.evidence.map(item => ({ source: { eventId: item.source.event_id, version: item.source.version }, quote: item.quote })) })),
      ...(result.usage ? { usage: { ...(result.usage.input_tokens === undefined ? {} : { inputTokens: result.usage.input_tokens }),
        ...(result.usage.output_tokens === undefined ? {} : { outputTokens: result.usage.output_tokens }),
        ...(result.usage.cached_input_tokens === undefined ? {} : { cachedInputTokens: result.usage.cached_input_tokens }) } } : {}) };
  } };
}

const identity = (input: MemoryPromotionIdentity): AgentMemoryPromotionIdentity => ({ operation_id: input.operationId,
  candidate: { candidate_id: input.candidate.ref.id, version: input.candidate.version }, policy: input.policy, version: input.version });

/**
 * Only converts the App policy's decision. The SDK commits a promotion in one step after `decide`; the App's own history of
 * it is written by the memory owner that asked for the promotion, once the call returns (no hook, no SDK-side journal).
 */
export function prologueMemoryPromotion(promotion: AgentMemoryPromotion,
  callerFor: (context?: MemoryCallerContext) => Promise<AgentMemoryCaller | undefined>): MemoryPromotionPolicy {
  if (typeof promotion.decide !== "function") throw agentErrors.capability_unavailable("Memory promotion policy lacks a decision function", { key: "common.error.invalid" });
  const decide = promotion.decide.bind(promotion);
  return {
    policy: promotion.policy, version: promotion.version,
    async decide(input) {
      const bound = await callerFor(input.context);
      if (!bound) throw agentErrors.capability_unavailable("Memory promotion lacks a trusted caller", { key: "common.error.invalid" });
      // Callback code receives a separate projection, never the ALS binding itself.
      return decide(structuredClone(bound), { ...identity(input), proposed: candidateView(input.proposed),
        sources: input.sources.map(sourceSnapshotView), desired: { kind: input.desired.kind, change: { text: input.desired.change.text,
          ...(input.desired.change.origin === undefined ? {} : { origin: input.desired.change.origin }),
          ...(input.desired.change.meta === undefined ? {} : { meta: fromSdkMemoryMeta(input.desired.change.meta) }) },
          ...(input.desired.target ? { target: { memory_id: input.desired.target.ref.id, expected_version: input.desired.target.expectedVersion } } : {}) },
        ...(input.signal ? { signal: input.signal } : {}) });
    },
  };
}

export interface MemorySelection {
  algorithm: string;
  rank: import("@molis-ai/molis-work-contracts/services/search").RankTextCandidates;
  /** Whether this round's opening recall may offer this memory, beside what the store already allowed it to read. */
  readable?(caller: AgentMemoryCaller, entry: { memory_id: string; kind?: string; spaces: readonly string[] }): boolean;
  select(input: {
    caller: AgentMemoryCaller; query: string;
    candidates: readonly { position: number; text: string; task?: string; kind?: string; source?: string; updated_at_ms: number }[];
    model?: AgentStartRequest["model_selection"];
    signal: AbortSignal; beforeDispatch(): Promise<void>; assertCurrent(): void;
  }): Promise<{ positions: number[]; usage?: { inputTokens?: number; outputTokens?: number } }>;
}

interface RecallRound {
  caller: AgentMemoryCaller;
  model?: AgentStartRequest["model_selection"];
  beforeDispatch(): Promise<void>;
  assertCurrent(): void;
}

/** What one recall by words may bring. The policy sets no bound: a card the round opens is given whole, as far as the round has room (`memoryTokens`). */
const MOST_RECALLED = { items: 8, tokens: 2048 };
const counter = createConservativeCounter();
/** The places in `texts`, best first, of those one recall brings. */
export function mostRecalled(texts: readonly string[]): number[] {
  let left = MOST_RECALLED.tokens;
  return texts.flatMap((text, at) => {
    const { tokens } = counter.count(text);
    if (tokens > left) return [];
    left -= tokens; return [at];
  }).slice(0, MOST_RECALLED.items);
}

/** The SDK issues the eligible versions. Only references from this exact call can be returned to it. */
export function prologueMemoryRecaller(selection: MemorySelection, roundFor: () => RecallRound | undefined): MemoryRecaller {
  return { algorithm: selection.algorithm, async recall({ reader, signal, query }) {
    const round = query.readMode === "task" ? roundFor() : undefined;
    const records: MemoryRecord[] = [];
    for (;;) {
      // R8 SDK protocol: a numeric page limit is required. The reader enforces its own admission budget.
      const page = await reader.next({ limit: Number.MAX_SAFE_INTEGER });
      for (const entry of page.entries) if (!round || !selection.readable || selection.readable(round.caller, { memory_id: entry.ref.id,
        ...(entry.meta?.kind === undefined ? {} : { kind: entry.meta.kind }), spaces: entry.meta?.appliesWhen?.tags?.[TAG_SPACE] ?? [] })) records.push(entry);
      if (page.done) break;
    }
    if (!records.length) return { hits: [] };
    const task = [query.text, ...(query.keywords ?? [])].filter(Boolean).join(" ");
    const texts = records.map(entry => [entry.text, entry.meta?.appliesWhen?.task].filter(Boolean).join("\n"));
    const matches = selection.rank(task, texts);
    if (!matches.length) return { hits: [] };
    const assertCurrent = () => {
      round?.assertCurrent();
      if (matches.some(position => {
        const ends = records[position]!.meta?.expiresAtMs;
        return ends !== undefined && ends <= Date.now();
      }))
        throw agentErrors.memory_read_changed("Memory expired", { key: "workbench.agent-host.error.memory-expired" });
    };
    const selected = round ? await selection.select({ caller: round.caller, query: task, model: round.model,
      candidates: matches.map(position => {
        const entry = records[position]!;
        return { position, text: entry.text, task: entry.meta?.appliesWhen?.task, kind: entry.meta?.kind,
          source: entry.meta?.source, updated_at_ms: entry.updatedAtMs };
      }),
      signal, assertCurrent, beforeDispatch: async () => { await round.beforeDispatch(); assertCurrent(); } }) : { positions: matches };
    signal.throwIfAborted();
    assertCurrent();
    const brought = round ? mostRecalled(selected.positions.map(position => records[position]!.text)).map(at => selected.positions[at]!) : selected.positions;
    return { hits: brought.map((position, index) => {
      const entry = records[position]!;
      return { ref: entry.ref, version: entry.version, score: brought.length - index };
    }), usage: selected.usage };
  } };
}

/** Deliver body-free Run observations; a failed projection never replays model execution. */
export type PrologueMemoryUsage = {
  record(record: RunRecord, owner: AgentSessionView["owner"]): Promise<void>;
  flush(): Promise<void>;
};

export function createPrologueMemoryUsage(sink?: (receipt: AgentMemoryUseReceipt) => void | Promise<void>): PrologueMemoryUsage {
  const pending = new Map<string, Promise<boolean>>();
  return {
    async record(record, owner) {
      const fact = record.state.memory_recalled, context = record.memory_context, answered = record.state.memories_answered;
      if (!fact || !context || !sink || !answered?.length && !fact.contexts.some(item => item.status !== "prepared" && item.references.length)) return;
      // What the conversation opened earlier and this round was only given again keeps the day it was opened.
      const carried = new Set(context.carried), contexts = fact.contexts.map(one => ({ ...one, references: one.references.filter(({ memory_id }) => !carried.has(memory_id)) }));
      const receipt: AgentMemoryUseReceipt = { run: record.view.ref, owner, started_at: record.view.started_at,
        consumer: context.consumer, ...(context.usage ? { usage: context.usage } : {}), contexts, ...(answered?.length ? { answered: [...answered] } : {}) };
      const copy = structuredClone(receipt), previous = pending.get(copy.run.run_id);
      const task = Promise.resolve(previous).then(async () => {
        try { await sink(copy); return true; } catch { return false; }
      });
      pending.set(copy.run.run_id, task);
      void task.then(() => { if (pending.get(copy.run.run_id) === task) pending.delete(copy.run.run_id); });
      const recorded = await task;
      // The fact is shared with published views: a change is a new fact, and the view is built again on its next read.
      if (record.state.memory_recalled !== fact || recorded === (fact.recording_error === undefined)) return;
      const { recording_error: _error, ...rest } = fact;
      record.state.memory_recalled = recorded ? rest : { ...rest, recording_error: "memory.receipt_unrecorded" };
      record.stale = true;
    },
    async flush() { await Promise.all(pending.values()); },
  };
}
