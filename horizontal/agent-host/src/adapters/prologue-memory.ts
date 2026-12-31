import { untilAborted } from "@molis-ai/molis-work-plugin-sdk/execution";
import { formationInput, formationView, candidateView, fromSdkMemoryMeta, memoryView, memoryPageView, toSdkMemoryMeta } from "./prologue-memory-values.js";
import { randomUUID } from "node:crypto";
import type { PrologueEffects } from "./prologue-effects.js";
import { agentErrors } from "../errors.js";
import { HARD_SECRET_PATTERNS, redactText, screenInbound, createPrologueError, isPrologueError, type ExactRef, type Runtime, type MemoryCallerContext, type AgentMemoryControl, type MemoryRecallReference } from "@prologue/sdk";
import { type AgentMemoryCaller, type AgentMemoryDraftNote, type AgentMemoryFormationContext, type AgentMemoryMutation, type AgentMemoryChange, type AgentMemoryExecutionControl, type AgentMemoryCapability, type AgentMemoryEntry, type AgentMemoryMeta, isTerminalAgentPhase, type AgentActionClient, type AgentFrozenRole, type AgentMemoryTools, type AgentRecalledMemory, type AgentStartExecution } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isDeepStrictEqual } from "node:util";
import { ActionError, exactBoundActionView, requireSynchronous, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PROVIDER_ID, memoryActions, type MemoryListResponse, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { prologuePhaseOf } from "./prologue-stream.js";
import type { RunRecord } from "./prologue-run-store.js";
import { assertMemoryLookupCurrent, assertRoundMemories, inheritRoundMemories, registerStrictHandOver } from "../rounds/going-on.js";

/**
 * The platform memory port over the runtime's memory and candidate stores, and the exact references of the memories the
 * Host chose for a run. Molis names fields in snake case; Prologue keeps its own. Nothing else is translated.
 */
export interface PrologueMemoryBinding {
  context(caller: AgentMemoryCaller): MemoryCallerContext;
  run<T>(caller: AgentMemoryCaller, work: () => Promise<T>, call?: PrologueMemoryCallFrame): Promise<T>;
  /** Notes a memory or suggestion the call in progress is about to change, as it stands. */
  changing(meta: AgentMemoryMeta): void;
}

/**
 * What a write stores (`meta`, as the platform port handed it over) and the entries it changes, as they stand (`changing`). The SDK's
 * question names no body, so only this adapter knows them; the Host judges the switches of the spaces they are used in.
 */
export interface PrologueMemoryWriteTarget { meta?: AgentMemoryMeta; changing?: readonly AgentMemoryMeta[] }

/** What one platform call carries beside its caller: a formation's plan and recheck, or the class a write stores. */
export interface PrologueMemoryCallFrame {
  formation?: AgentMemoryFormationContext;
  validateContext?: (answered?: boolean) => Promise<void>;
  /** Told which card the model put a slot's draft on. */
  noted?: (slotId: string, note: AgentMemoryDraftNote) => void;
  target?: { meta: AgentMemoryMeta };
}

/** The public SDK Session inspection and fixed-purge bridge share the facade's same controlled call. */
function sessionPurgeCapability(call: <T>(work: (bound: ReturnType<Runtime["bindMemory"]>) => Promise<T>) => Promise<T>):
  Pick<AgentMemoryCapability, "previewSessionPurge" | "purgeSessionTarget"> {
  return {
      previewSessionPurge: input => call(async bound => {
        const page = await bound.previewPurge({ selection: { kind: "session", sessionRef: input.selection.session_ref,
          operationId: input.selection.operation_id }, ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.signal ? { signal: input.signal } : {}) });
        // One list holds candidates and formal memories alike; which one a row is comes from its own status.
        return { ...page, items: page.items.map(item => ({ kind: item.state === "candidate" ? "memory-candidate" as const : "memory" as const, id: item.ref.id, scope: item.identity.scope, owner: item.identity.owner,
          version: item.expectedVersion, state: item.state, ...(item.sessionRef ? { session_ref: { ...item.sessionRef, revision: 1 as const } } : {}) })) };
      }),
      purgeSessionTarget: input => call(async bound => {
        const options = { expectedVersion: input.version, operationId: input.operation_id, identity: { scope: input.scope, owner: input.owner },
          selection: { kind: "session" as const, sessionRef: input.selection.session_ref, operationId: input.selection.operation_id }, ...(input.signal ? { signal: input.signal } : {}) };
        await bound.memory.purge({ kind: "memory", id: input.id, revision: 1 }, options);
      }),
  };
}

type Bound = Pick<ReturnType<Runtime["bindMemory"]>, "memory" | "candidates" | "previewPurge"> & Pick<PrologueMemoryBinding, "changing">;

type Entry = AgentMemoryEntry;

const ref = (kind: "memory", id: string): ExactRef<"memory"> => ({ kind, id, revision: 1 });

const mutation = (input: AgentMemoryMutation) => ({ expectedVersion: input.expected_version, operationId: input.operation_id,
  ...(input.signal ? { signal: input.signal } : {}) });

const change = (input: AgentMemoryChange) => ({ text: input.text, ...(input.origin === undefined ? {} : { origin: input.origin }),
  ...(input.meta === undefined ? {} : { meta: toSdkMemoryMeta(input.meta) }) });

// Cold reads need the owner as well as the reference. A bare reference sees only records already loaded in this runtime.
const formal = async (bound: Bound, input: { scope: Entry["scope"]; owner: string; memory_id: string }, explicit = false) => {
  const reference = ref("memory", input.memory_id), found = await bound.memory.get(reference, { scope: input.scope, owner: input.owner, ...(explicit ? { readMode: "explicit" as const } : {}) });
  if (found && (found.scope !== input.scope || found.owner !== input.owner)) throw agentErrors.capability_unavailable("Memory does not belong to the requested scope", { key: "common.error.invalid" });
  if (found) bound.changing(fromSdkMemoryMeta(found.meta));
  return reference;
};

const candidate = async (bound: Bound, input: { scope: Entry["scope"]; owner: string; candidate_id: string }) => {
  const reference = ref("memory", input.candidate_id), found = await bound.candidates.get(reference, { scope: input.scope, owner: input.owner });
  if (found && (found.scope !== input.scope || found.owner !== input.owner)) throw agentErrors.capability_unavailable("Candidate does not belong to the requested scope", { key: "common.error.invalid" });
  if (found) bound.changing(fromSdkMemoryMeta(found.meta));
  return reference;
};

const mapPrunedError = (error: unknown): never => {
  if (isPrologueError(error) && error.code === "MEMORY_REVISION_PRUNED") throw agentErrors.memory_conflict("The memory revision was pruned", { key: "workbench.agent-host.error.memory-history-expired" });
  throw error;
};

function historyAndPortabilityCapability(call: <T>(work: (bound: Bound) => Promise<T>) => Promise<T>, explicit?: boolean):
  Pick<AgentMemoryCapability, "history" | "restore" | "previewBatch" | "applyBatch" | "previewScope" | "clearScope"> {
  return {
    history: input => call(async bound => {
      const { limit, before_version: beforeVersion } = input;
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) throw agentErrors.history_invalid("History limit must be a nonnegative integer", { key: "common.error.invalid" });
      if (beforeVersion !== undefined && (!Number.isSafeInteger(beforeVersion) || beforeVersion < 1)) throw agentErrors.history_invalid("History version must be a positive integer", { key: "common.error.invalid" });
      const page = await bound.memory.history(await formal(bound, input), { scope: input.scope, owner: input.owner, ...(input.signal ? { signal: input.signal } : {}) });
      if (!page) throw agentErrors.memory_missing("Memory not found", { key: "workbench.agent-host.error.memory-missing" });
      const all = page.revisions.map(rev => ({ version: rev.version, text: rev.text, origin: rev.origin, tags: [...rev.tags], meta: fromSdkMemoryMeta(rev.meta ?? {}),
        ...(page.key ? { key: { ...page.key } } : {}), created_at_ms: rev.updatedAtMs, updated_at_ms: rev.updatedAtMs, ...(rev.note === undefined ? {} : { note: rev.note }) }));
      // The SDK keeps the bounded window; the public page contract still offers an exact version window and a tail limit.
      const bounded = beforeVersion === undefined ? all : all.filter(rev => rev.version < beforeVersion);
      return { memory_id: page.ref.id, scope: page.scope as Entry["scope"], owner: page.owner, current_version: page.currentVersion,
        ...(page.prunedThroughVersion === undefined ? {} : { pruned_through_version: page.prunedThroughVersion }),
        revisions: limit === undefined ? bounded : limit === 0 ? [] : bounded.slice(-limit) };
    }),
    restore: input => call(async bound => memoryView(await bound.memory.restore(await formal(bound, input, explicit), {
      ...mutation(input), version: input.version, ...(input.note === undefined ? {} : { note: input.note }) }))).catch(mapPrunedError),
    previewBatch: input => call(async bound => {
      const items = [];
      for (const item of input.items) items.push({ ref: await formal(bound, { ...input, memory_id: item.memory_id }),
        expectedVersion: item.version, operationId: `${input.operation_id}:${item.memory_id}`,
        mutation: input.action === "remove" ? { kind: "purge" as const } : { kind: "disable" as const, reason: "person" } });
      const decision = await bound.memory.preview({ scope: input.scope, owner: input.owner, items, ...(input.signal ? { signal: input.signal } : {}) });
      return { operation_id: input.operation_id, items: input.items.map(item => ({ ...item })),
        decision: { ...decision, scope: input.scope, items: items.map(item => ({ ...item, ref: { ...item.ref, revision: 1 as const } })) } };
    }),
    applyBatch: input => call(async bound => {
      const result = await bound.memory.mutateBatch({ preview: input.preview.decision, ...(input.signal ? { signal: input.signal } : {}) });
      return { items: result.results.map(item => ({ memory_id: item.ref.id, outcome: item.status, ...(item.status === "completed" ? { version: item.version } : {}) })) };
    }),
    previewScope: (scope, owner) => call(async bound => {
      const preview = await bound.memory.previewScope({ scope, owner }), operation_id = randomUUID();
      const decision = await bound.memory.preview({ scope, owner, items: preview.entries.map(entry => ({ ref: entry.ref,
        expectedVersion: entry.version, operationId: `${operation_id}:${entry.ref.id}`, mutation: { kind: "purge" as const } })) });
      return { count: preview.count, fingerprint: preview.fingerprint, operation_id,
        items: preview.entries.map(entry => ({ memory_id: entry.ref.id, version: entry.version })),
        decision: { ...decision, scope, items: decision.items.map(item => {
          if (item.ref.revision !== 1 || item.mutation.kind !== "purge") throw agentErrors.capability_unavailable("Unexpected mutation in memory purge preview", { key: "common.error.invalid" });
          return { ...item, ref: { ...item.ref, revision: 1 as const }, mutation: { kind: "purge" as const } };
        }) } };
    }),
    clearScope: input => call(async bound => {
      if (input.operation_id !== input.preview.operation_id || input.scope !== input.preview.decision.scope || input.owner !== input.preview.decision.owner) {
        throw agentErrors.capability_unavailable("Purge approval does not match the original scope and operation", { key: "workbench.agent-host.error.memory-clear-changed" });
      }
      const result = await bound.memory.mutateBatch({ preview: input.preview.decision, ...(input.signal ? { signal: input.signal } : {}) });
      return { items: result.results.map(item => ({ memory_id: item.ref.id, outcome: item.status, ...(item.status === "completed" ? { version: item.version } : {}) })) };
    }),
  };
}

/**
 * The namespaces a caller other than the person reads: its own plugin's and shared (no namespace) entries. The SDK's
 * authorization sees no namespaces, so every unnamed read here filters by it; a Run's own reads use its recipe filter.
 */
const readableNamespaces = (caller: AgentMemoryCaller | undefined): readonly (string | null)[] | undefined =>
  !caller || caller.person === true ? undefined : caller.plugin_id ? [caller.plugin_id, null] : [null];

const visibleTo = (namespaces: readonly (string | null)[] | undefined) => (entry: { meta: { namespace?: string } }) =>
  !namespaces || namespaces.includes(entry.meta.namespace ?? null);

function candidatesCapability(
  call: <T>(work: (bound: Bound) => Promise<T>, frame?: PrologueMemoryCallFrame) => Promise<T>,
  caller: AgentMemoryCaller | undefined,
  rebind: (next: AgentMemoryCaller) => AgentMemoryCapability,
): AgentMemoryCapability["candidates"] {
  return {
    form: input => call(async bound => formationView(await bound.candidates.form(formationInput(input))),
      input.trigger === "none" ? undefined : { formation: input.context, ...(input.validate_context ? { validateContext: input.validate_context } : {}), ...(input.noted ? { noted: input.noted } : {}) }),
    propose: input => call(async bound => candidateView(await bound.candidates.propose({ scope: input.scope, owner: input.owner,
      text: input.text, origin: input.origin, ...(input.tags ? { tags: input.tags } : {}), meta: toSdkMemoryMeta(input.meta),
      ...(input.sources ? { sources: input.sources.map(source => ({ eventId: source.event_id, version: source.version })) } : {}) }, mutation(input)))),
    list: (scope, owner) => caller?.candidate_access?.purpose === "formation-receipt"
      ? rebind({ ...caller, candidate_access: undefined }).candidates.list(scope, owner)
      : call(async bound => (await bound.candidates.list({ scope, owner })).filter(visibleTo(readableNamespaces(caller))).map(candidateView)),
    get: input => call(async bound => {
      input.signal?.throwIfAborted();
      const found = await bound.candidates.get(ref("memory", input.candidate_id), { scope: input.scope, owner: input.owner });
      input.signal?.throwIfAborted();
      if (found && (found.scope !== input.scope || found.owner !== input.owner)) throw agentErrors.capability_unavailable("Candidate does not belong to the requested scope", { key: "common.error.invalid" });
      // The Authority's question names the suggestion, not its version: the receipt's version is held to here.
      const receipt = caller?.candidate_access?.purpose === "formation-receipt" ? caller.candidate_access : undefined;
      if (found && receipt && found.version !== receipt.version) throw createPrologueError("MEMORY_SCOPE_DENIED", "A formation receipt reads only the version it names.");
      return found && visibleTo(readableNamespaces(caller))(found) ? candidateView(found) : undefined;
    }),
    accept: input => call(async bound => memoryView(await bound.candidates.accept(await candidate(bound, input), mutation(input), {
      ...(input.text !== undefined ? { text: input.text } : {}), ...(input.origin !== undefined ? { origin: input.origin } : {}),
      ...(input.meta ? { meta: toSdkMemoryMeta(input.meta) } : {}) }))),
    promote: input => call(async bound => memoryView(await bound.candidates.promote(await candidate(bound, input), { policy: input.policy, version: input.version }, mutation(input), {
      ...(input.origin !== undefined ? { origin: input.origin } : {}), ...(input.meta ? { meta: toSdkMemoryMeta(input.meta) } : {}) })),
      input.meta ? { target: { meta: input.meta } } : undefined),
    settleInto: input => call(async bound => memoryView(await bound.candidates.merge({ scope: input.scope, owner: input.owner, ref: await candidate(bound, input) }, {
      ref: await formal(bound, { ...input, memory_id: input.target.memory_id }), expectedVersion: input.target.expected_version, change: change(input.target.change),
    }, input.by, mutation({ ...input, expected_version: input.candidate_expected_version }))),
      input.target.change.meta ? { target: { meta: input.target.change.meta } } : undefined),
    // Giving a suggestion up, or letting it lapse, leaves a tombstone with no body; the App's own ledger says which it was.
    close: input => call(async bound => { await bound.memory.remove(await candidate(bound, input), mutation(input)); }),
  };
}

export function createPrologueMemory(runtime: Runtime, effects: Pick<PrologueEffects, "memory" | "observeMemoryWrites">, binding: PrologueMemoryBinding): {
  capability: AgentMemoryCapability;
} {
  const withoutReceipt = ({ candidate_access: _receipt, ...caller }: AgentMemoryCaller): AgentMemoryCaller => caller;
  const facade = (caller?: AgentMemoryCaller, control?: AgentMemoryExecutionControl): AgentMemoryCapability => {
    const call = <T>(work: (bound: Bound) => Promise<T>, frame?: PrologueMemoryCallFrame, who = caller): Promise<T> => {
      if (!who) return Promise.reject(agentErrors.capability_unavailable("Memory call lacks a trusted caller binding", { key: "common.error.invalid" }));
      return binding.run(who, () => {
        const operation = () => {
          const sdk = runtime.bindMemory(binding.context(who));
          return work({ memory: sdk.memory, candidates: sdk.candidates, previewPurge: input => sdk.previewPurge(input), changing: meta => binding.changing(meta) });
        };
        return effects.memory(control, operation);
      }, frame);
    };
    // What a direct write stores (PrologueMemoryWriteTarget).
    const storing = (meta: AgentMemoryMeta | undefined): PrologueMemoryCallFrame | undefined => meta ? { target: { meta } } : undefined;
    const namespaces = readableNamespaces(caller), visible = visibleTo(namespaces);
    return {
      withCaller: next => facade(Object.freeze(structuredClone(next)), control),
      withExecution: next => facade(caller, next),
      observeWrites: () => call(async () => {
        control?.assert_current();
        const unchanged = effects.observeMemoryWrites();
        return () => { control?.assert_current(); unchanged(); };
      }),
      ...sessionPurgeCapability(call),
      ...historyAndPortabilityCapability(call, caller?.run_explicit),
      // A formation receipt is for reading its one suggestion; a listing goes as the caller itself, under its own read switches.
      list: (scope, owner) => caller?.candidate_access
        ? facade(Object.freeze(withoutReceipt(caller)), control).list(scope, owner)
        : call(async bound => (await bound.memory.list({ scope, owner, ...(caller?.run_explicit ? { readMode: "explicit" as const } : {}) })).filter(visible).map(memoryView)),
      page: input => call(async bound => {
        const { scan_limit, ...query } = input;
        const page = await bound.memory.page({ ...query, ...(scan_limit === undefined ? {} : { scanLimit: scan_limit }) });
        return memoryPageView(namespaces ? { ...page, items: page.items.filter(visible) } : page);
      }),
      write: input => call(async bound => memoryView(await bound.memory.write({ scope: input.scope, owner: input.owner, text: input.text,
        origin: input.origin, idempotencyKey: input.operation_id, ...(input.signal ? { signal: input.signal } : {}),
        ...(input.tags ? { tags: input.tags } : {}), meta: toSdkMemoryMeta(input.meta) })), storing(input.meta)),
      update: input => call(async bound => memoryView(await bound.memory.update(await formal(bound, input, caller?.run_explicit), change(input.change), mutation(input))),
        storing(input.change.meta)),
      renew: input => call(async bound => memoryView(await bound.memory.renew(await formal(bound, input), input.expires_at_ms, mutation(input)))).catch(error => {
        if (isPrologueError(error) && error.code === "STORAGE_CONFLICT") throw agentErrors.memory_conflict("Memory changed before the update", { key: "workbench.agent-host.error.memory-changed" });
        throw error;
      }),
      setMeta: input => call(async bound => memoryView(await bound.memory.setMeta(await formal(bound, input), toSdkMemoryMeta(input.meta), mutation(input))), storing(input.meta)),
      // Only this owner code knows the save switches the memory off; the Authority's question names no body (AgentMemoryCaller.change).
      disable: input => call(async bound => memoryView(await bound.memory.disable(await formal(bound, input, caller?.run_explicit), input.reason, mutation(input))),
        undefined, caller && Object.freeze({ ...caller, change: "disable" as const })),
      resume: input => call(async bound => memoryView(await bound.memory.resume(await formal(bound, input), mutation(input)))),
      previewMutation: input => call(async bound => {
        const proposed = input.mutation;
        await bound.memory.preview({ scope: input.scope, owner: input.owner, ...(input.signal ? { signal: input.signal } : {}),
          items: [{ ref: await formal(bound, input), expectedVersion: input.expected_version, operationId: input.operation_id,
            mutation: proposed.kind === "update" ? { kind: "update", change: change(proposed.change) } : proposed }] });
      }).catch(mapPrunedError),
      tombstone: input => call(async bound => memoryView(await bound.memory.remove(await formal(bound, input), mutation(input)))),
      remove: input => call(async bound => bound.memory.purge(await formal(bound, input), mutation(input))),
      recall: input => call(async bound => {
        const result = await bound.memory.recall({ receiptId: randomUUID(), scopes: [{ scope: input.scope, owner: input.owner }],
          readMode: caller?.run_explicit ? "explicit" : "task", ...(input.keywords ? { keywords: input.keywords } : {}), ...(input.text !== undefined ? { text: input.text } : {}),
          ...(input.kinds || namespaces ? { filter: { ...(input.kinds ? { kinds: input.kinds } : {}), ...(namespaces ? { namespace: namespaces } : {}) } } : {}), ...(input.limit !== undefined ? { limits: { maxItems: input.limit } } : {}) });
        if (!["ready", "none"].includes(result.outcome)) throw agentErrors.capability_unavailable("Memory recall did not finish", { key: "workbench.agent-host.error.memory-pending" });
        return result.hits.map(hit => ({ entry: memoryView(hit.entry), score: hit.score }));
      }),
      screen: async text => {
        const screened = screenInbound(text);
        // The same list the runtime's memory content boundary refuses with (C-02), asked before a write so that refusal is named as such.
        return { hold: screened.verdict === "hold", reasons: screened.reasons.map(reason => reason.rule), redacted: redactText(text),
          vendor_key: HARD_SECRET_PATTERNS.some(({ pattern }) => pattern.test(text)) };
      },
      candidates: candidatesCapability(call, caller, next => facade(next, control)),
    };
  };
  return { capability: facade() };
}

/** `version` left out: as it is now, so one the person has just reworded does not close the rest of its card. */
type Identity = { memory_id: string; version?: number };

/** A single live Run's selection bridge. It owns no memory contents, permissions, budget or model loop. */
export type RunMemoryBinding = {
  bind(record: RunRecord, memory: AgentMemoryControl | undefined): void;
  close(): void;
  assertCurrent(): void;
  client(client: AgentActionClient, frozen?: readonly ActionView[]): AgentActionClient;
  role(role: AgentFrozenRole): AgentFrozenRole;
};

async function waitWithAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  return signal ? untilAborted(work, signal) : work;
}

export function createRunMemoryBinding(
  recipe: AgentRecalledMemory | undefined,
  beforeDispatch?: AgentStartExecution["beforeDispatch"],
  assertBeforeDispatch?: () => void,
): RunMemoryBinding {
  let resolveReady!: (held: { record: RunRecord; memory: AgentMemoryControl } | undefined) => void;
  const ready = new Promise<{ record: RunRecord; memory: AgentMemoryControl } | undefined>(resolve => { resolveReady = resolve; });
  let held: { record: RunRecord; memory: AgentMemoryControl } | undefined;
  let closed = false;
  /** Handed over since the last request was made. */
  let since: { call: string | undefined; ids: Set<string> } = { call: undefined, ids: new Set() };
  /** All that was handed over in this round, by whichever look-up. */
  const handed = new Set<string>();
  const close = () => { closed = true; held = undefined; resolveReady(undefined); };
  const assertCurrent = () => {
    const record = held?.record;
    if (closed || !record || isTerminalAgentPhase(record.view.phase) || isTerminalAgentPhase(prologuePhaseOf(record.control.state)))
      throw new ActionError("actions.unavailable", "Memory expansion unavailable or run ended", { text_key: "common.error.unavailable" });
  };
  const current = async (signal?: AbortSignal) => {
    const active = await waitWithAbort(ready, signal);
    if (!active) throw new ActionError("actions.unavailable", "No memory expansion for this run", { text_key: "common.error.unavailable" });
    const fence = await waitWithAbort(Promise.resolve().then(() => beforeDispatch?.()), signal);
    requireSynchronous(fence?.(), "Final dispatch check must be synchronous");
    signal?.throwIfAborted(); assertCurrent(); return active;
  };
  const expand = async (items: readonly Identity[], signal?: AbortSignal) => {
    const { memory } = await current(signal);
    // Every memory of the person is kept in one place; which of them this Run reads is the SDK's own question (its spaces).
    const place = recipe?.scopes.length === 1 ? recipe.scopes[0]! : undefined;
    if (!place) throw new ActionError("actions.unavailable", "Memory outside the authorized scope", { text_key: "common.error.unavailable" });
    const references: MemoryRecallReference[] = items.map(item => ({ ...place, ref: { kind: "memory", id: item.memory_id, revision: 1 }, ...(item.version === undefined ? {} : { version: item.version }) }));
    assertCurrent();
    const receipt = await memory.expand({ references, ...(signal ? { signal } : {}) });
    signal?.throwIfAborted(); assertCurrent();
    return receipt;
  };
  /** The round's own look-ups: the runtime brings the words, and what it brought is the conversation's from then on. */
  const handingOver = (tools: AgentMemoryTools): AgentMemoryTools => {
    const handOver = async (memoryIds: readonly string[], signal: AbortSignal, verifyLive?: (ids: readonly string[]) => Promise<boolean>) => {
      const receipt = await expand(memoryIds.map(memory_id => ({ memory_id })), signal);
      // What it left out it has already, or has no room for: the last request says which, and what was handed over since.
      const last = held?.record.state.memory_recalled?.contexts.at(-1), given = receipt.queued.map(one => one.ref.id);
      if (since.call !== last?.call_id) since = { call: last?.call_id, ids: new Set() };
      const has = new Set([...last?.references.map(one => one.memory_id) ?? [], ...since.ids]);
      const prior = new Set([...has, ...handed]);
      const storageConflictWithPrior = receipt.outcome === "failed" && receipt.errorCode === "STORAGE_CONFLICT" && prior.size > 0 && Boolean(verifyLive);
      const allowed = receipt.outcome === "queued" || receipt.outcome === "none"
        || (receipt.outcome === "failed" && (receipt.errorCode === "CONTEXT_BUDGET_EXCEEDED" || storageConflictWithPrior));
      if (!allowed)
        throw new ActionError("actions.unavailable", `Memory expansion ${receipt.outcome}`, { text_key: "common.error.unavailable" });
      const omittedIds = receipt.omitted.map(one => one.ref.id);
      const accounted = new Set([...given, ...omittedIds]);
      if (receipt.outcome !== "failed" && memoryIds.some(id => !accounted.has(id))) {
        // Fail closed when memory.recall drops/withholds a requested ID (in neither queued nor omitted) (S-memory-spaces / C-09).
        await current(signal);
        assertBeforeDispatch?.();
        assertRoundMemories(tools, memoryIds);
        throw new ActionError("actions.unavailable", "Memory expansion omitted requested memories", { text_key: "common.error.unavailable" });
      }
      const above = omittedIds.filter(id => has.has(id));
      const restIds = memoryIds.filter(id => !given.includes(id) && !above.includes(id));
      if (restIds.length || receipt.outcome !== "queued") {
        // Fail closed before any memory text can be returned inline in a persistent tool-result (S-memory-spaces / C-09).
        await current(signal);
        assertBeforeDispatch?.();
        assertRoundMemories(tools, storageConflictWithPrior ? [...prior, ...memoryIds] : memoryIds);
      }
      if (storageConflictWithPrior) {
        // A previously admitted memory changed mid-round: prove none of the requested memories disappeared or changed concurrently (e.g. memory.erase).
        assertMemoryLookupCurrent(await verifyLive!(memoryIds));
      }
      for (const id of given) { since.ids.add(id); handed.add(id); }
      // The conversation's from now on, also what this round had no room for. The next one takes the latest first, so what the runtime brought is said last,
      // that of an earlier look-up too: its words are this round's only, while the others' stay in the look-up's own answer until that is cleared or compacted.
      const brought = new Set([...above, ...handed]);
      tools.opened?.([...memoryIds.filter(id => !brought.has(id)), ...brought]);
      return { given, above };
    };
    const wrapped = inheritRoundMemories({ ...tools, hand_over: (memoryIds, signal) => handOver(memoryIds, signal) }, tools);
    registerStrictHandOver(wrapped, handOver);
    return wrapped;
  };
  const wrapClient = (base: AgentActionClient, frozen?: readonly ActionView[]): AgentActionClient => ({
    ...base, ...(base.memory ? { memory: handingOver(base.memory) } : {}),
    invoke: async (reference, input, signal, memorySelection, review, holdRead, step) => {
      if (reference.provider_id === MEMORY_PROVIDER_ID && reference.capability_id === memoryActions.write.capability_id) {
        // The service validates the full receipt. The model needs the decision and identity, never UI explanations or a second copy of the text.
        const { outcome, memory, candidate, change_id, incognito } = await base.invoke(reference, input, signal, memorySelection, review, holdRead, step) as MemoryWriteResult;
        return { outcome, change_id, ...(incognito ? { incognito } : {}),
          memory: memory && { memory_id: memory.memory_id, spaces: memory.spaces, version: memory.version },
          candidate: candidate && { candidate_id: candidate.candidate_id, spaces: candidate.spaces, version: candidate.version, basis: candidate.basis } };
      }
      const definition = reference.provider_id === MEMORY_PROVIDER_ID
        ? [memoryActions.list, memoryActions.recall].find(one => one.capability_id === reference.capability_id) : undefined;
      if (!definition) return base.invoke(reference, input, signal, memorySelection, review, holdRead, step);
      await current(signal);
      const live = await exactBoundActionView(base, reference);
      const original = frozen?.find(view => sameIdentity(view, reference)) ?? live;
      if (!live || !original || !live.availability.available || live.operation !== "query"
        || !isDeepStrictEqual(live.action, definition.action) || !isDeepStrictEqual(live.action, original.action))
        throw new ActionError("actions.unavailable", "Memory capability unavailable or changed", { text_key: "common.error.unavailable" });
      assertCurrent();
      // The ActionService still validates its original body-bearing output before this tool-only projection.
      const result = await base.invoke(reference, input, signal, { assert_current: assertCurrent }) as { items: (Identity & { text: string })[]; directory?: MemoryListResponse["directory"] };
      // Asked for nothing in particular, the answer is the directory: what the cards are called and when to look, no memory's text.
      const { items, directory } = result;
      if (directory && !items.length) return { directory };
      const receipt = await expand(items, signal);
      return { ...(directory ? { directory } : {}), receiptId: receipt.receiptId, outcome: receipt.outcome, tokens: receipt.tokens, basis: receipt.basis, remainingTokens: receipt.remainingTokens,
        ...(receipt.errorCode ? { errorCode: receipt.errorCode } : {}) };
    },
  });
  return {
    bind(record, memory) { if (closed || !memory) { close(); return; } held = { record, memory }; resolveReady(held); },
    close,
    assertCurrent,
    client: wrapClient,
    role: role => ({ ...role, ...(role.actions ? { actions: { ...role.actions, client: wrapClient(role.actions.client, role.actions.tools) } } : {}),
      ...(role.action_gateway ? { action_gateway: { ...role.action_gateway, client: wrapClient(role.action_gateway.client) } } : {}), ...(role.memory_lookup ? { memory_lookup: handingOver(role.memory_lookup) } : {}) }),
  };
}

function sameIdentity(view: ActionView, reference: ExactActionReference): boolean {
  return view.provider.provider_id === reference.provider_id && view.capability_id === reference.capability_id;
}
