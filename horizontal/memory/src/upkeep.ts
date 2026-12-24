import { isDeepStrictEqual } from "node:util";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import type {
  AgentMemoryMeta, AgentMemoryPreviewMutation, AgentScheduleCapability, AgentScheduledTask,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_MERGED_REASON,
  type MemoryActor, type MemoryApplies, type MemoryChangeKind, type MemoryChangeRecord, type MemoryDisabledReason, type MemoryEvidence,
  type MemoryFormalKind, type MemoryLedgerPort, type MemoryPair, type MemoryRevision, type MemorySource, type MemorySpaces, type MemoryUndoPlan, type MemoryUpkeepReport,
} from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MemoryCandidatesApi } from "./candidates.js";
import { mergedReason } from "./change-content.js";
import { disableEarlierContentUndo, fromEntryMeta, isExpired, isMergedAway, mergedInto, pairKey, toEntryMeta } from "./facts.js";
import type { MemoryPromotionApi } from "./forgetting.js";
import { editUndo, type MemoryOperations, type OperationRow } from "./operations.js";
import { MEMORY_UPKEEP_POLICY, MEMORY_UPKEEP_VERSION, memoryUpkeepRuleText } from "./policy.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import { viewedSpaces, type Located, type MemoryScopeCommandsApi } from "./scope-commands.js";
import { MEMORY_EVERYWHERE } from "@molis-ai/molis-work-contracts/services/memory";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { usedIn } from "./spaces.js";
import { isErrorCode, memoryErrors, optSignal, personOnly, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller } from "./support.js";
import { ONLY, pendingUpkeepSteps, readTask, saveTask, type UpkeepStep as Step } from "./tasks.js";

type Count = Step["count"];
type StateAction = "disable" | "resume";
const DISABLED_BY: Partial<Record<Count, MemoryDisabledReason>> = { expired: "expired", unused: "unused", basis_gone: "basis-gone" };
const disabledReason = (step: { count: Count }): MemoryDisabledReason => {
  const reason = DISABLED_BY[step.count];
  if (!reason) throw memoryErrors.invalid("Missing disable reason for memory upkeep", { key: "common.error.invalid" });
  return reason;
};
interface UpkeepSnapshot { version: number; text: string; kind: MemoryFormalKind; applies: MemoryApplies; snapshot: { origin: string; meta: AgentMemoryMeta } }
// Upkeep commits each step before starting another; an actor never needs a queued batch here.
const MAX_PENDING_STEPS = 1;
// A request is sent again within minutes; its steps are only of use until then.
const KEPT_DAYS = 30;
// Longer than a request takes to write its line: an open one older than this was given up without the process ending.
const UNDER_WAY_MS = 10 * 60_000;
const MISSED_VERSION: Partial<Record<string, MemoryRevision["change"]>> = { accept: "created", promote: "created", restore: "restored", replace: "replaced", "accept-target": "replaced", settleInto: "replaced" };
/** What an edit that stopped before its line was written is called there. */
const MISSED_CHANGE: Partial<Record<string, MemoryChangeKind>> = { update: "edited", reclassify: "edited", renew: "edited", restore: "restored", disable: "disabled", enable: "enabled", spaces: "spaces" };
// R8 product preset (memory-system §6.4, inventory A2 #42): only unused automatic memories are disabled.
const UNUSED_AFTER_DAYS = 90;

const authorityOf = (caller: MemoryCaller): Step["authority"] => ({ actor_id: caller.actor_id, project_id: caller.project_id, consumer: caller.consumer,
  plugin_id: caller.plugin_id ?? null, character_id: caller.character?.id ?? null, session_id: caller.session_id ?? null,
  current_scene: caller.current_scene ?? null, person: caller.person === true, purpose: caller.purpose ?? "management" });

export interface MemoryUpkeepOptions {
  /** `spaces`: where all of these are used. */
  tidy?: (entries: Array<{ memory_id: string; text: string; kind: MemoryFormalKind; source: MemorySource }>, spaces: MemorySpaces) => Promise<{ duplicates: Array<[string, string]>; conflicts: Array<{ a: string; b: string; why: string }> } | null>;
  /** Told why a deletion decided earlier still could not be finished. */
  onUnfinished?: (error: unknown) => void;
  /** Told of what could not be tidied beside the first failure, which the run itself ends with. */
  onFailed?: (error: unknown) => void;
  objectState?: (ref: { kind: string; id: string; project_id: string | null }) => Promise<"ok" | "missing" | "unknown">;
}

/** Memories are tidied together only with those used in the very same places: merging or comparing any others would tell one place what another holds. */
interface Place { spaces: string[]; character_id: string | null }
const placeKey = (place: Place): string => JSON.stringify({ spaces: [...place.spaces].sort(), character_id: place.character_id });

/** Fixed maintenance steps, pairs and periodic upkeep across all of a person's memories. */
export function createMemoryUpkeep(ports: {
  backend: MemoryBackendPort; ledger: MemoryLedgerPort; operations: MemoryOperations; beforeEffect?(): void | Promise<void>; assertCurrent?(): void;
  promotions: MemoryPromotionApi; scopes: MemoryScopeCommandsApi; preferences: MemoryPreferencesApi;
  candidates: MemoryCandidatesApi; timeZone?: string; startedAt?: string; now(): Date; newId(): string;
  /** `false` when nothing can be changed there now: it is deleted, or in the trash. */
  projectExists?(projectId: string): Promise<boolean | null>;
  disableMemory(caller: MemoryCaller, memoryId: string): Promise<unknown>;
  recordChange(caller: MemoryCaller, input: { kind: MemoryChangeKind; spaces: MemorySpaces; memory_id: string; text: string;
    by: MemoryActor; rule: null; reason: null; undo: MemoryUndoPlan | null; applied_version: number; memory_kind: MemoryChangeRecord["memory_kind"] }): MemoryChangeRecord;
}) {
  const startedAt = ports.startedAt ?? ports.now().toISOString();
  const pending = (caller: MemoryCaller) => pendingUpkeepSteps(ports.ledger, caller.actor_id);
  const readStep = (caller: MemoryCaller, id: string) => readTask(ports.ledger, "upkeep-step", caller.actor_id, id);
  const saveStep = (caller: MemoryCaller, step: Step) => saveTask(ports.ledger, "upkeep-step", caller.actor_id, step.operation_id, step, step.at);
  const forgotten = (id: string) => ports.ledger.removed(id) || ports.ledger.forgetting.read().decisions.some(one => one.memories.some(item => item.memory_id === id));
  /** Memory is on in one of its places. */
  const enabledIn = (caller: MemoryCaller, spaces: readonly string[]) => spaces.some(space => ports.preferences.prefsIn(caller.actor_id, space).enabled);
  /** `aside`: the open steps this run cannot carry on with. Each waits for a later run and holds up nothing else. */
  const assertCapacity = (caller: MemoryCaller, aside: ReadonlySet<string>) => {
    // So does one where the person has switched memory off since: it waits there until it is on again.
    const held = pending(caller).filter(step => !aside.has(step.operation_id) && enabledIn(caller, step.spaces));
    if (held.length >= MAX_PENDING_STEPS) throw memoryErrors.conflict("Another upkeep step is pending", { key: "workbench.memory.error.upkeep-pending" });
  };
  const assertOpen = (caller: MemoryCaller, step: Step) => {
    caller.signal?.throwIfAborted();
    if (!isDeepStrictEqual(step.authority, authorityOf(caller))) throw memoryErrors.scope("Upkeep operation actor or scope mismatch", { key: "common.error.forbidden" });
    if (readStep(caller, step.operation_id)?.phase === "closed") throw memoryErrors.conflict("Memory operation closed by deletion", { key: "workbench.memory.error.operation-closed" });
    for (const id of [step.memory_id, ...(step.drop ? [step.drop.memory_id] : [])])
      if (ports.ledger.removed(id)) throw memoryErrors.conflict("Upkeep target was forgotten", { key: "workbench.memory.error.forgotten" });
  };
  const prepare = (caller: MemoryCaller, step: Step, aside: ReadonlySet<string>): Step => ports.ledger.transaction(() => {
    assertOpen(caller, step);
    const existing = readStep(caller, step.operation_id);
    if (existing) return existing;
    assertCapacity(caller, aside);
    if (ports.ledger.revisions(step.memory_id).some(item => item.version > step.expected_version)
      || (step.drop && ports.ledger.revisions(step.drop.memory_id).some(item => item.version > step.drop!.expected_version)))
      throw memoryErrors.conflict("Newer memory revision supersedes the upkeep plan", { key: "workbench.memory.error.memory-changed" });
    saveStep(caller, step);
    return step;
  });
  const factsOf = (entry: MemoryBackendEntry) => {
    const facts = fromEntryMeta(entry);
    if (!facts) throw memoryErrors.conflict("Incomplete memory facts for upkeep", { key: "common.error.conflict" });
    return facts;
  };
  const snapshotOf = (one: Located): UpkeepSnapshot => ({ version: one.entry.version, text: one.entry.text, kind: one.meta.kind, applies: one.meta.applies,
    snapshot: { origin: one.entry.origin, meta: one.entry.meta } });
  const loadSnapshot = async (caller: MemoryCaller, step: Step, id = step.memory_id, version = step.expected_version, exact?: UpkeepSnapshot): Promise<UpkeepSnapshot> => {
    assertOpen(caller, step);
    if (!ports.ledger.revisions(id).find(item => item.version === version)) throw memoryErrors.conflict("No verifiable snapshot for memory upkeep", { key: "workbench.memory.error.upkeep-snapshot" });
    const history = await ports.backend.withCaller(caller).history({ memory_id: id, ...optSignal(caller.signal) });
    const canonical = history.revisions.find(item => item.version === version);
    const facts = canonical ? fromEntryMeta({ memory_id: id, meta: canonical.meta, created_at_ms: 0, updated_at_ms: 0 }) : null;
    const loaded: UpkeepSnapshot | null = canonical && facts ? { version: canonical.version, text: canonical.text, kind: facts.kind, applies: facts.applies,
      snapshot: { origin: canonical.origin, meta: canonical.meta } } : null;
    if (!loaded || exact && !isDeepStrictEqual([loaded.text, loaded.kind, loaded.applies, loaded.snapshot], [exact.text, exact.kind, exact.applies, exact.snapshot]))
      throw memoryErrors.conflict("No verifiable snapshot for memory upkeep", { key: "workbench.memory.error.upkeep-snapshot" });
    return loaded;
  };
  const mergedChange = (step: Step, before: UpkeepSnapshot, removed: UpkeepSnapshot) => {
    const facts = factsOf({ memory_id: step.memory_id, version: before.version, text: before.text, origin: before.snapshot.origin, meta: before.snapshot.meta, tags: [], tombstoned: false, created_at_ms: 0, updated_at_ms: 0 });
    const other = factsOf({ memory_id: step.drop!.memory_id, version: removed.version, text: removed.text, origin: removed.snapshot.origin, meta: removed.snapshot.meta, tags: [], tombstoned: false, created_at_ms: 0, updated_at_ms: 0 });
    const evidence = [...facts.evidence, ...other.evidence.filter(item => !facts.evidence.some(existing => isDeepStrictEqual(existing, item)))].slice(-6);
    return { text: before.text, meta: toEntryMeta({ ...facts, evidence }, before.snapshot.meta) };
  };
  const conditionOf = (step: Step, caller: MemoryCaller) => ({ memory_id: step.memory_id, expected_version: step.expected_version, operation_id: step.operation_id, ...optSignal(caller.signal) });
  const recordStep = (caller: MemoryCaller, step: Step, entry: MemoryBackendEntry, twin?: MemoryBackendEntry) => ports.ledger.transaction(() => {
    assertOpen(caller, step);
    factsOf(entry);
    if (twin) {
      ports.ledger.addRevision(twin.memory_id, { version: twin.version, change: "edited", by: "maintenance", at: step.at });
      // The duplicate's own earlier changes stay on record but act on something out of view; only the merge itself is taken back.
      for (const earlier of ports.ledger.changesOf(twin.memory_id))
        if (earlier.undoable && !earlier.merged) ports.ledger.saveChange({ ...earlier, undoable: false, undo: null });
      // What was found on the duplicate's cards is found there still.
      for (const card of ports.ledger.filed(caller.actor_id).get(twin.memory_id) ?? []) ports.ledger.file(caller.actor_id, card, entry.memory_id, step.at);
    }
    const change: MemoryChangeRecord = { change_id: step.change_id, operation_id: step.operation_id, applied_version: entry.version,
      actor_id: caller.actor_id, spaces: step.spaces,
      kind: step.change, memory_id: entry.memory_id, text: entry.text, by: "maintenance", rule: memoryUpkeepRuleText(),
      policy: { policy: MEMORY_UPKEEP_POLICY, version: MEMORY_UPKEEP_VERSION },
      ...(step.trigger_evidence?.length ? { trigger_evidence: step.trigger_evidence } : {}),
      reason: step.reason, work: null, at: step.at, undoable: step.undo !== null, state: "active", undo: step.undo,
      ...(twin ? { merged: { memory_id: twin.memory_id, version: twin.version }, content: { reason: "merged" as const } } : {}) };
    ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: step.kind === "merge" ? "merged" : "restored", by: "maintenance", at: step.at });
    ports.ledger.saveChange(change);
    const { trigger_evidence: _evidence, ...committed } = step;
    saveStep(caller, { ...committed, phase: "committed" });
  });
  const applyStep = async (caller: MemoryCaller, step: Step): Promise<MemoryBackendEntry> => {
    assertOpen(caller, step);
    const backend = ports.backend.withCaller(caller), condition = conditionOf(step, caller);
    let entry: MemoryBackendEntry, twin: MemoryBackendEntry | undefined;
    if (step.kind === "merge") {
      const drop = step.drop!, before = await loadSnapshot(caller, step), taken = await loadSnapshot(caller, step, drop.memory_id, drop.expected_version);
      entry = await backend.update({ ...condition, change: mergedChange(step, before, taken) });
      ports.ledger.transaction(() => { assertOpen(caller, step); ports.promotions.link(caller.actor_id, entry.memory_id, ports.promotions.linked(caller.actor_id, drop.memory_id)); });
      twin = await backend.disable({ ...condition, ...drop, reason: MEMORY_MERGED_REASON });
      // The person chose to forget the kept memory while the duplicate was being switched off: that decision did not name the duplicate, so it stays in view.
      if (forgotten(step.memory_id) && !forgotten(drop.memory_id))
        ports.ledger.addRevision(drop.memory_id, { change: "edited", by: "maintenance", at: step.at,
          version: (await backend.resume({ ...condition, memory_id: drop.memory_id, expected_version: twin.version, operation_id: `${drop.operation_id}:back` })).version });
    } else {
      await loadSnapshot(caller, step);
      entry = step.kind === "resume" ? await backend.resume(condition) : await backend.disable({ ...condition, reason: disabledReason(step) });
    }
    recordStep(caller, step, entry, twin);
    return entry;
  };
  /** What may not be changed from here stays as it is: what has ended, a memory of one conversation only, or of a plugin that is gone. */
  const allowed = (preview: Promise<unknown>): Promise<boolean> => preview.then(() => true, error => { if (isErrorCode(error, "MEMORY_SCOPE_DENIED")) return false; throw error; });
  /**
   * The memory has changed since, or may not be changed any more: this step will never apply. A duplicate it had already
   * switched off comes back first, as nothing else would remember which memory took it in; while it may not, the step stays
   * open: `false`.
   */
  const giveUp = async (caller: MemoryCaller, step: Step): Promise<boolean> => {
    const drop = step.drop, backend = ports.backend.withCaller(caller);
    const twin = drop && (await backend.list()).find(entry => entry.memory_id === drop.memory_id);
    if (twin && isMergedAway(twin) && !forgotten(twin.memory_id)) {
      if (!await allowed(backend.previewMutation({ ...conditionOf(step, caller), memory_id: twin.memory_id, expected_version: twin.version, operation_id: `${drop!.operation_id}:back`, mutation: { kind: "resume" } }))) return false;
      // Attributed before it exists: stopped here, the next run still knows the version it meets.
      for (const version of [twin.version, twin.version + 1]) ports.ledger.addRevision(twin.memory_id, { version, change: "edited", by: "maintenance", at: step.at });
      await backend.resume({ ...conditionOf(step, caller), memory_id: twin.memory_id, expected_version: twin.version, operation_id: `${drop!.operation_id}:back` });
    }
    saveStep(caller, { ...step, phase: "closed" });
    return true;
  };
  /** One step from its beginning. Cut short, it is set aside for the rest of this run. */
  const applyNew = (caller: MemoryCaller, step: Step, aside: Set<string>) => applyStep(caller, step).catch(error => { aside.add(step.operation_id); throw error; });
  const setState = async (caller: MemoryCaller, aside: Set<string>, one: Located, count: Exclude<Count, "merged">, action: StateAction,
    reason: string, change: MemoryChangeKind, undo: Step["undo"], lastUsedAt?: string | null): Promise<boolean> => {
    assertCapacity(caller, aside);
    const operation = ports.operations.child(caller, `${count}:${one.entry.memory_id}`), existing = readStep(caller, operation.operation_id!);
    if (existing?.phase === "committed") return false;
    const at = ports.now().toISOString();
    const trigger_evidence: MemoryEvidence[] = count === "expired"
      ? [{ kind: "expiry", text: one.meta.expires_at ? tryUiText("workbench.memory.upkeep.expiry-evidence", { expiry: one.meta.expires_at }) ?? `Expires at ${one.meta.expires_at}` : tryUiText("workbench.memory.upkeep.expired-evidence") ?? "Expired", at }]
      : count === "unused" ? [{ kind: "unused", text: reason, at: lastUsedAt ?? at }]
        : one.meta.evidence.filter(item => item.kind === "object" && item.ref).map(({ text: _text, ...item }) => item);
    let step: Step = existing ?? { operation_id: operation.operation_id!, change_id: ports.newId(), spaces: one.meta.spaces,
      memory_id: one.entry.memory_id, expected_version: one.entry.version, kind: action, count, reason, change, undo,
      ...(trigger_evidence.length ? { trigger_evidence } : {}), at, authority: authorityOf(caller), phase: "pending" };
    if (!existing) {
      const mutation: AgentMemoryPreviewMutation = action === "resume" ? { kind: "resume" } : { kind: action, reason: disabledReason(step) };
      if (!await allowed(ports.backend.withCaller(caller).previewMutation({ ...conditionOf(step, caller), mutation }))) return false;
      step = prepare(caller, step, aside);
    }
    if (step.phase === "committed") return false;
    one.entry = await applyNew(caller, step, aside);
    one.meta = factsOf(one.entry);
    return true;
  };
  const mergeEntries = async (caller: MemoryCaller, aside: Set<string>, keep: Located, drop: Located, why: string, autoMerge: () => boolean): Promise<boolean> => {
    assertCapacity(caller, aside);
    const operation = ports.operations.child(caller, `merge:${keep.entry.memory_id}:${drop.entry.memory_id}`), existing = readStep(caller, operation.operation_id!);
    if (existing?.phase === "committed") return false;
    const at = ports.now().toISOString();
    const trigger_evidence: MemoryEvidence[] = [{ kind: "duplicate", text: why,
      ref: { kind: "memory", id: drop.entry.memory_id, revision: String(drop.entry.version) }, at }];
    let step: Step = existing ?? { operation_id: operation.operation_id!, change_id: ports.newId(), spaces: keep.meta.spaces,
      memory_id: keep.entry.memory_id, expected_version: keep.entry.version, kind: "merge", count: "merged",
      reason: mergedReason(undefined),
      change: "merged", undo: { action: "unmerge" }, trigger_evidence, at, authority: authorityOf(caller), phase: "pending",
      drop: { memory_id: drop.entry.memory_id, expected_version: drop.entry.version, operation_id: ports.newId() } };
    if (!existing) {
      const before = await loadSnapshot(caller, step, keep.entry.memory_id, keep.entry.version, snapshotOf(keep));
      const taken = await loadSnapshot(caller, step, drop.entry.memory_id, drop.entry.version, snapshotOf(drop));
      const backend = ports.backend.withCaller(caller);
      if (!await allowed(backend.previewMutation({ ...conditionOf(step, caller), mutation: { kind: "update", change: mergedChange(step, before, taken) } }))
        || !await allowed(backend.previewMutation({ ...conditionOf(step, caller), ...step.drop!, mutation: { kind: "disable", reason: MEMORY_MERGED_REASON } }))) return false;
      if (!autoMerge()) return false;
      step = prepare(caller, step, aside);
    }
    if (step.phase === "committed") return false;
    keep.entry = await applyNew(caller, step, aside);
    keep.meta = factsOf(keep.entry);
    return true;
  };

  /**
   * A version Prologue took just before its request stopped has no line in the log: it gets one, from the request that asked
   * for it when that is known. Upkeep needs to know every version it builds on.
   */
  const recordMissed = async (caller: MemoryCaller): Promise<void> => {
    const missing = (await ports.scopes.located(caller, { merged: true, anySession: true }))
      .filter(one => !ports.ledger.revisions(one.entry.memory_id).some(revision => revision.version === one.entry.version));
    if (!missing.length) return;
    const asked = ports.ledger.tasks("operation", caller.actor_id).map(row => ({ id: row.id, at: row.at, ...row.body as OperationRow }))
      .map(row => ({ ...row, open: Object.values(row.steps).filter(step => step.asks && step.phase === "pending") }))
      .sort((a, b) => a.at.localeCompare(b.at));
    const idle = new Date(ports.now().getTime() - UNDER_WAY_MS).toISOString();
    const found = missing.flatMap(one => {
      const { memory_id, version } = one.entry;
      const about = asked.flatMap(row => row.open.filter(step => step.kind === "append" ? version === 1
        : (/^(accept|promote)$/.test(step.kind) ? step.candidate_id : step.memory_id) === memory_id && step.expected_version === version - 1).map(step => ({ row, step })));
      // Its own request may still be about to write the line.
      if (about.some(({ row }) => row.at >= startedAt && row.at >= idle)) return [];
      // Which save made a new memory cannot be told from its steps: the save says so itself when it is sent again.
      return [{ ...one, asked: version === 1 ? undefined : about.at(-1) }];
    });
    if (!found.length) return;
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
    ports.ledger.transaction(() => {
      for (const { entry, meta, asked: one } of found) {
        const { memory_id, version } = entry, request = one?.row, decided = request?.steps[`change:${memory_id}`];
        const undoing = request && ports.operations.undoing({ ...caller, operation_id: request.id }), kind = decided ? MISSED_CHANGE[decided.kind] : one?.step.kind === "undo" ? "disabled" : undefined;
        const by = !request ? "unknown" : Object.values(request.steps).some(step => step.kind === "promote" || step.kind === "settleInto") ? "policy" : request.by;
        const change = version === 1 ? "created" : MISSED_VERSION[one?.step.kind.split(":")[0] ?? ""] ?? "edited";
        ports.ledger.addRevision(memory_id, { version, change, by, at: new Date(entry.updated_at_ms).toISOString() });
        if (request && kind) ports.recordChange({ ...caller, operation_id: request.id }, { kind, spaces: meta.spaces, memory_kind: meta.kind, memory_id,
          text: entry.text, by, rule: null, reason: null, applied_version: version, undo: undoing ? null : editUndo(decided!) });
        const undone = undoing ? ports.ledger.change(undoing) : null;
        if (undone) ports.ledger.saveChange({ ...undone, state: "undone", undone_by: by, undoable: false });
        else if (kind === "edited" || kind === "restored" || kind === "spaces" || change === "replaced" && by !== "policy") disableEarlierContentUndo(ports.ledger, memory_id, version);
      }
    });
  };
  /** Nobody can still be waiting for an answer to these: requests that recorded no change or were given up, upkeep's own finished steps, and finished batches and clears. */
  const clearFinished = (caller: MemoryCaller, now: Date): void => {
    const before = new Date(now.getTime() - KEPT_DAYS * 86_400_000).toISOString();
    const needed = new Set(ports.ledger.forgetting.read().decisions.filter(one => one.memories.some(item => !ports.ledger.removed(item.memory_id))).map(one => one.operation_id));
    for (const kind of ["operation", "upkeep-step"] as const) for (const row of ports.ledger.tasks(kind, caller.actor_id))
      if (row.at < before && !needed.has(row.id) && (row.body as { phase?: string }).phase !== "pending") ports.ledger.dropTask(kind, caller.actor_id, row.id);
    // A session's clear stays: its decisions name no request of their own, so only the plan says that they are finished.
    for (const kind of ["batch", "scope-clear"] as const) for (const row of ports.ledger.tasks(kind, caller.actor_id))
      if (row.at < before && (row.body as { complete?: boolean }).complete === true) ports.ledger.dropTask(kind, caller.actor_id, row.id);
  };

  return {
    recordMissed,
    upkeep: async (caller: MemoryCaller, options: MemoryUpkeepOptions): Promise<MemoryUpkeepReport> => {
      // The person's own, on whichever page it was started: it looks after every memory, and carries on what another run left open.
      caller = { ...ports.operations.caller(caller), project_id: null, person: true, purpose: "management" };
      caller.signal?.throwIfAborted();
      const now = ports.now(), at = now.toISOString(), day = 86_400_000;
      // What was used before this Home began its log is not known: nothing counts as unused from before then.
      const since = readTask(ports.ledger, "upkeep", caller.actor_id, ONLY)?.since ?? ports.ledger.changes(caller.actor_id, -1).reduce((first, change) => change.at < first ? change.at : first, at);
      const report: MemoryUpkeepReport = { at, expired: 0, unused: 0, merged: 0, basis_gone: 0, resumed: 0, pairs: 0, tidied: false };
      const failures: unknown[] = [];
      /** One memory or space that cannot be tidied never keeps the others waiting; the run still says that something failed. */
      const attempt = async (work: () => Promise<void>): Promise<void> => {
        caller.signal?.throwIfAborted();
        await work().catch(error => { caller.signal?.throwIfAborted(); failures.push(error); });
      };
      const aside = new Set<string>(), forGood = new Set<string>();
      const there = new Map<string, boolean>();
      /** Whether anything can be changed where it is used: not when every project it names is deleted or in the trash. */
      const alive = async (spaces: readonly string[]) => {
        for (const space of spaces) {
          if (!there.has(space)) there.set(space, space === MEMORY_EVERYWHERE || space === PERSONAL_SPACE_PROJECT_ID || await ports.projectExists?.(space) !== false);
          if (there.get(space)) return true;
        }
        return false;
      };
      // Put in the trash, or deleted, since it was cut short.
      for (const step of pending(caller)) if (!await alive(step.spaces)) aside.add(step.operation_id);
      /** Its own step is still open: another one about it would only wait beside that. A merge open for good is only there for the duplicate. */
      const waiting = (one: Located) => pending(caller).some(step => step.memory_id === one.entry.memory_id && !forGood.has(step.operation_id) || step.drop?.memory_id === one.entry.memory_id);
      for (const step of pending(caller)) if (!aside.has(step.operation_id) && enabledIn(caller, step.spaces)) await attempt(async () => {
        try { await applyStep(caller, step); report[step.count] += 1; }
        catch (error) {
          aside.add(step.operation_id);
          const denied = isErrorCode(error, "MEMORY_SCOPE_DENIED");
          // Switched off, or put in the trash, just now: it goes on once that is over.
          there.clear();
          if (denied && (!enabledIn(caller, step.spaces) || !await alive(step.spaces))) return;
          const closed = denied || isErrorCode(error, "STORAGE_CONFLICT") || isErrorCode(error, "memory.conflict") ? await giveUp(caller, step) : undefined;
          if (closed === false) forGood.add(step.operation_id);
          // Ended or out of reach since: there is nothing left to do about it.
          if (!denied && closed !== false) throw error;
        }
      });
      await attempt(() => ports.candidates.expire(caller));
      await attempt(() => recordMissed(caller));
      const places = new Map<string, Place & { located: Located[] }>();
      await attempt(async () => {
        for (const one of await ports.scopes.located(caller)) {
          const place = { spaces: one.meta.spaces, character_id: one.meta.character_id }, key = placeKey(place);
          places.set(key, { ...place, located: [...places.get(key)?.located ?? [], one] });
        }
      });
      for (const [tidyId, { spaces, located }] of places) if (await alive(spaces)) await attempt(async () => {
        /** The person may switch memory off here while the run waits for a reader or the model: nothing more is asked or written then (C-09). */
        const on = () => enabledIn(caller, spaces);
        if (!on()) return;
        for (const one of located) if (!waiting(one)) await attempt(async () => {
          if (one.meta.state === "active" && one.meta.expires_at && Date.parse(one.meta.expires_at) <= now.getTime()) {
            const expiredDate = formatLocalDate(new Date(one.meta.expires_at), ports.timeZone);
            if (await setState(caller, aside, one, "expired", "disable", tryUiText("workbench.memory.upkeep.expired-on", { date: expiredDate }) ?? `Expired on ${expiredDate}`,
              "auto_disabled", { action: "enable", clear_expiry: true })) report.expired += 1;
            return;
          }
          const object = one.meta.evidence.find(item => item.kind === "object" && item.ref)?.ref;
          if (object && typeof object !== "string" && options.objectState) {
            const state = await options.objectState({ kind: object.kind, id: object.id, project_id: object.project_id ?? null })
              .catch(error => { if (caller.signal?.aborted) throw error; return "unknown" as const; });
            if (state === "missing" && one.meta.state === "active") {
              if (await setState(caller, aside, one, "basis_gone", "disable",
                tryUiText("workbench.memory.upkeep.basis-gone", { kind: object.kind, id: object.id }) ?? `Source item no longer exists or cannot be read (${object.kind} ${object.id})`,
                "auto_disabled", { action: "enable" })) report.basis_gone += 1;
            } else if (state === "ok" && one.meta.state === "disabled" && one.meta.state_reason === "basis-gone" && !isExpired(one.meta, now)) {
              if (await setState(caller, aside, one, "resumed", "resume", tryUiText("workbench.memory.upkeep.basis-restored") ?? "Source item can be read again",
                "resumed", { action: "disable", reason: "basis-gone" })) report.resumed += 1;
            }
          }
        });
        const raised = (a: Located, b: Located, kind: MemoryPair["kind"]) => {
          const key = pairKey(a.entry.memory_id, b.entry.memory_id, kind);
          return ports.ledger.pairs(caller.actor_id).some(pair => pairKey(pair.a.memory_id, pair.b.memory_id, pair.kind) === key);
        };
        /** Forgotten while the model was being asked. */
        const left = (a: Located, b: Located) => !forgotten(a.entry.memory_id) && !forgotten(b.entry.memory_id);
        const raise = (a: Located, b: Located, kind: MemoryPair["kind"], why: string) => {
          if (!on() || !left(a, b) || raised(a, b, kind)) return;
          ports.ledger.savePair(caller.actor_id, { pair_id: `pair-${ports.newId()}`, kind, spaces,
            a: { memory_id: a.entry.memory_id, text: a.entry.text, source: a.meta.source }, b: { memory_id: b.entry.memory_id, text: b.entry.text, source: b.meta.source }, why, created_at: at, state: "pending" });
          report.pairs += 1;
        };
        const active = () => located.filter(one => one.meta.state === "active"), mergedAway = new Map<string, Located>();
        /** The memory that now says what this one said: itself, or the one it was just merged into. */
        const standing = (one: Located | undefined): Located | undefined => { while (one && mergedAway.has(one.entry.memory_id)) one = mergedAway.get(one.entry.memory_id); return one; };
        let mergedBefore: Set<string> | undefined;
        /** Merged once and here again: the person took it back, so it is not merged into anything else without asking. */
        const takenBack = (one: Located) => (mergedBefore ??= new Set(ports.ledger.changes(caller.actor_id, -1).flatMap(change => change.merged?.memory_id ?? []))).has(one.entry.memory_id);
        /** Merged before, and both in view again: the person undid it, or is undoing it. The pair is neither merged nor asked about again. */
        const keptApart = (a: Located, b: Located) => [[a, b], [b, a]].some(([keep, twin]) => ports.ledger.changesOf(keep!.entry.memory_id)
          .some(change => change.merged?.memory_id === twin!.entry.memory_id));
        const handleDuplicate = async (a: Located, b: Located, why: string) => {
          if (mergedAway.has(a.entry.memory_id) || mergedAway.has(b.entry.memory_id) || !left(a, b) || waiting(a) || waiting(b) || raised(a, b, "duplicate") || keptApart(a, b)) return;
          const autoMerge = () => spaces.every(space => { const prefs = ports.preferences.prefsIn(caller.actor_id, space); return prefs.enabled && prefs.auto_merge; });
          const boundaries = (one: Located) => [one.meta.kind, one.entry.meta.namespace, one.entry.meta.session_ref, one.entry.meta.classification, one.meta.applies, one.meta.expires_at];
          if (autoMerge() && a.meta.source === "auto" && b.meta.source === "auto" && !takenBack(a) && !takenBack(b) && isDeepStrictEqual(boundaries(a), boundaries(b)) && a.meta.created_at !== null && b.meta.created_at !== null) {
            const [keep, drop] = a.meta.created_at <= b.meta.created_at ? [a, b] : [b, a];
            if (await mergeEntries(caller, aside, keep, drop, why, autoMerge)) { report.merged += 1; mergedAway.set(drop.entry.memory_id, keep); }
            else if (!autoMerge()) raise(a, b, "duplicate", why);
          } else raise(a, b, "duplicate", why);
        };
        const fingerprint = located.map(one => `${one.entry.memory_id}:${one.entry.version}:${one.meta.state}`).sort().join("|");
        if (options.tidy && on() && active().length >= 2 && readTask(ports.ledger, "tidy", caller.actor_id, tidyId)?.fingerprint !== fingerprint) {
          const current = active(), byId = new Map(current.map(one => [one.entry.memory_id, one]));
          const found = await options.tidy(current.map(one => ({ memory_id: one.entry.memory_id, text: one.entry.text, kind: one.meta.kind, source: one.meta.source })), spaces)
            .catch(error => { if (caller.signal?.aborted) throw error; return null; });
          caller.signal?.throwIfAborted();
          if (found && on()) {
            report.tidied = true;
            const before = failures.length;
            for (const [x, y] of found.duplicates) await attempt(async () => { const a = byId.get(x), b = byId.get(y); if (a && b && a !== b) await handleDuplicate(a, b, tryUiText("workbench.memory.upkeep.duplicate-why") ?? "Same meaning"); });
            for (const conflict of found.conflicts) { const a = standing(byId.get(conflict.a)), b = standing(byId.get(conflict.b)); if (a && b && a !== b) raise(a, b, "conflict", conflict.why || (tryUiText("workbench.memory.upkeep.conflict-why") ?? "These two statements contradict each other")); }
            caller.signal?.throwIfAborted();
            // What could not be settled is asked about again next time.
            if (on() && failures.length === before) saveTask(ports.ledger, "tidy", caller.actor_id, tidyId, { fingerprint: located.filter(one => !mergedAway.has(one.entry.memory_id)).map(one => `${one.entry.memory_id}:${one.entry.version}:${one.meta.state}`).sort().join("|") }, at);
          }
        }
        for (const one of located.filter(item => !mergedAway.has(item.entry.memory_id) && item.meta.state === "active" && item.meta.source === "auto" && !waiting(item))) await attempt(async () => {
          // A use of a duplicate merged into it was a use of what it says, and switching it back on says it is wanted.
          const uses = [...[one.entry.memory_id, ...mergedInto(ports.ledger, caller.actor_id, [one.entry.memory_id])].flatMap(id => ports.ledger.lastUse(id)?.at ?? []),
            ...ports.ledger.changesOf(one.entry.memory_id).filter(change => change.kind === "enabled").map(change => change.at)];
          const used = uses.length ? uses.sort().at(-1)! : one.meta.created_at && one.meta.created_at < since ? since : one.meta.created_at;
          if (used !== null && now.getTime() - Date.parse(used) > UNUSED_AFTER_DAYS * day
            && await setState(caller, aside, one, "unused", "disable", tryUiText("workbench.memory.upkeep.unused", { days: UNUSED_AFTER_DAYS }) ?? `Unused for ${UNUSED_AFTER_DAYS} days`,
              "auto_disabled", { action: "enable" }, used)) report.unused += 1;
        });
      });
      caller.signal?.throwIfAborted();
      clearFinished(caller, now);
      for (const error of failures.slice(1)) options.onFailed?.(error);
      if (failures.length) throw failures[0];
      saveTask(ports.ledger, "upkeep", caller.actor_id, ONLY, { ...report, since }, at);
      return report;
    },
    lastUpkeep: (actorId: string): MemoryUpkeepReport | null => {
      const last = readTask(ports.ledger, "upkeep", actorId, ONLY);
      if (!last) return null;
      const { since: _since, ...report } = last;
      return report;
    },
    pairs: async (caller: MemoryCaller, filter: { spaces?: MemorySpaces } = {}): Promise<MemoryPair[]> => {
      const wanted = viewedSpaces(caller, filter.spaces), out: MemoryPair[] = [], now = ports.now();
      const open = ports.ledger.pairs(caller.actor_id).filter(pair => pair.state === "pending" && usedIn(pair.spaces, wanted));
      if (!open.length) return out;
      const live = new Map((await ports.scopes.located(caller)).map(one => [one.entry.memory_id, one]));
      for (const pair of open) {
        const a = live.get(pair.a.memory_id), b = live.get(pair.b.memory_id);
        if (!a || !b || a.meta.state !== "active" || b.meta.state !== "active" || isExpired(a.meta, now) || isExpired(b.meta, now)) continue;
        // One of them has since been given other places: they no longer meet anywhere, or not only here.
        if (placeKey(a.meta) !== placeKey(b.meta)) continue;
        const { state: _state, ...view } = pair;
        out.push({ ...view, spaces: a.meta.spaces, a: { ...pair.a, text: a.entry.text }, b: { ...pair.b, text: b.entry.text } });
      }
      return out;
    },
    resolvePair: async (caller: MemoryCaller, pairId: string, keep: "a" | "b" | "both"): Promise<{ resolved: boolean }> => {
      personOnly(caller, "Only the person can resolve a memory pair");
      const pair = ports.ledger.pairs(caller.actor_id).find(item => item.pair_id === pairId);
      if (!pair || !usedIn(pair.spaces, viewedSpaces(caller, undefined))) throw memoryErrors.not_found("Memory pair not found", { key: "workbench.memory.error.pair-missing" });
      if (pair.state !== "pending") return { resolved: true };
      ports.preferences.assertEnabled(caller.actor_id, pair.spaces);
      if (keep !== "both") {
        await ports.disableMemory(caller, (keep === "a" ? pair.b : pair.a).memory_id)
          .catch(error => { if (!(error instanceof ActionError && error.code === "memory.not_found")) throw error; });
      }
      ports.ledger.savePair(caller.actor_id, { ...pair, state: "resolved" });
      return { resolved: true };
    },
  };
}

/* ---- Pure upkeep scheduling, eligibility & pair-parsing rules ---- */

const isTidyPair = (value: unknown): value is [string, string] =>
  Array.isArray(value) && value.length === 2 && value.every(id => typeof id === "string");

const tidyConflictOf = (value: unknown): { a: string; b: string; why: string } | undefined => {
  const { a, b, why } = (value ?? {}) as { a?: unknown; b?: unknown; why?: unknown };
  return typeof a === "string" && typeof b === "string" ? { a, b, why: typeof why === "string" ? why : "" } : undefined;
};

/** Parses structured model output for memory tidying, dropping malformed individual pairs without discarding the batch. */
export function parseMemoryTidyPairs(structured: unknown): {
  duplicates: Array<[string, string]>;
  conflicts: Array<{ a: string; b: string; why: string }>;
} | null {
  if (!structured || typeof structured !== "object") return null;
  const { duplicates, conflicts } = structured as { duplicates?: unknown; conflicts?: unknown };
  return {
    duplicates: Array.isArray(duplicates) ? duplicates.filter(isTidyPair) : [],
    conflicts: Array.isArray(conflicts) ? conflicts.flatMap(one => tidyConflictOf(one) ?? []) : [],
  };
}

/** The key of a memory's associated object in object-title answers: its plugin, kind and id. */
export const memoryObjectKey = (object: { plugin_id: string; kind: string; id: string }): string =>
  `${object.plugin_id}/${object.kind}:${object.id}`;

/**
 * What a reader's refusal says about the object: gone, archived or no longer ours to read (the platform's
 * `actions.subject_unavailable` among them) pauses what rests on it — reversibly, it resumes once readable again;
 * anything else (a busy or failing service) tells nothing, and nothing changes.
 */
const MISSING_EXACT_CODES = new Set([
  "actions.subject_unavailable",
  "actions.forbidden",
  "actions.not_found",
  "actions.permission_denied",
]);
const MISSING_CODE_SUFFIXES = new Set(["not_found", "missing", "deleted", "forbidden", "permission", "permission_denied"]);

export function readerOutcome(code: string): "missing" | "unknown" {
  if (MISSING_EXACT_CODES.has(code)) return "missing";
  const suffix = code.slice(code.lastIndexOf(".") + 1);
  return MISSING_CODE_SUFFIXES.has(suffix) ? "missing" : "unknown";
}

const UPKEEP_STALE_MS = 26 * 3_600_000;

export interface MemoryUpkeepSlot {
  key: string;
  due_at: string;
}

/**
 * Where the next daily upkeep goes, in order of preference: one key per local calendar day, so the key always names the
 * day the upkeep is for. The regular slot is four in the morning local time. When the last upkeep is more than a day old
 * (Molis Work was not running), a catch-up comes first, soon after `now`, under its own key for that local day.
 */
export function memoryUpkeepSlots(after: Date, lastAt: string | undefined, now: Date): MemoryUpkeepSlot[] {
  const due = new Date(after);
  due.setHours(4, 0, 0, 0);
  if (due.getTime() <= after.getTime()) due.setDate(due.getDate() + 1);
  const regular: MemoryUpkeepSlot = { key: `memory-upkeep:${formatLocalDate(due)}`, due_at: due.toISOString() };
  if (lastAt !== undefined && !(now.getTime() - Date.parse(lastAt) > UPKEEP_STALE_MS)) return [regular];
  return [{ key: `memory-upkeep:catch-up:${formatLocalDate(now)}`, due_at: new Date(now.getTime() + 60_000).toISOString() }, regular];
}

const PENDING_UPKEEP_STATES: ReadonlySet<AgentScheduledTask["state"]> = new Set(["queued", "running", "reconcile-required"]);

export interface QueueMemoryUpkeepInput {
  schedule: Pick<AgentScheduleCapability, "find" | "enqueue">;
  kind: string;
  after: Date;
  lastAt: string | undefined;
  now?: Date;
  current?: string;
  session(): Promise<string>;
  assertCurrent(): void;
}

/**
 * Queues the next upkeep unless one is already waiting. A slot whose task has finished (done, failed or cancelled), or is
 * the task now running and asking for its successor (`current`), is passed over for the next one: a failed catch-up falls
 * back to four o'clock rather than leaving nothing queued.
 */
export async function queueMemoryUpkeep(input: QueueMemoryUpkeepInput): Promise<void> {
  for (const slot of memoryUpkeepSlots(input.after, input.lastAt, input.now ?? new Date())) {
    const found = input.schedule.find(slot.key);
    if (found && found.key !== input.current && PENDING_UPKEEP_STATES.has(found.state)) return;
    if (found) continue;
    const session_id = await input.session();
    input.assertCurrent();
    await input.schedule.enqueue({ key: slot.key, session_id, kind: input.kind, payload: {}, due_at: slot.due_at, max_attempts: 2 });
    return;
  }
}

/** One upkeep task: whether it succeeds or fails, the next one is queued before the task returns or rethrows. */
export async function runMemoryUpkeepTask(run: () => Promise<unknown>, queueNext: () => Promise<void>, warn: (error: unknown) => void): Promise<void> {
  try { await run(); }
  finally { await queueNext().catch(warn); }
}
