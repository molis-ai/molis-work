import { isDeepStrictEqual } from "node:util";
import type { AgentMemoryMeta, AgentMemoryPreviewMutation } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_MERGED_REASON,
  type MemoryActor, type MemoryApplies, type MemoryChangeKind, type MemoryChangeRecord, type MemoryDisabledReason, type MemoryEvidence,
  type MemoryFormalKind, type MemoryLedgerPort, type MemoryMetaRecord, type MemoryRevision, type MemorySpaces, type MemoryUndoPlan,
} from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MemoryCandidatesApi } from "./candidates.js";
import { mergedReason } from "./change-content.js";
import { disableEarlierContentUndo, fromEntryMeta, isMergedAway, toEntryMeta } from "./facts.js";
import type { MemoryPromotionApi } from "./forgetting.js";
import type { MemoryIntroductionsApi } from "./introduction.js";
import { editUndo, type MemoryOperations, type OperationRow } from "./operations.js";
import { MEMORY_UPKEEP_POLICY, MEMORY_UPKEEP_VERSION, memoryUpkeepRuleText } from "./policy.js";
import type { MemoryPatternsApi } from "./patterns.js";
import type { MemoryNightlyApi } from "./nightly.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import type { MemoryLayoutsApi } from "./layouts.js";
import type { MemoryRenamesApi } from "./renames.js";
import type { Located, MemoryScopeCommandsApi } from "./scope-commands.js";
import { isErrorCode, memoryErrors, optSignal, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller } from "./support.js";
import { pendingUpkeepSteps, readTask, saveTask, type UpkeepStep as Step } from "./tasks.js";

export type UpkeepStepCount = Step["count"];
export type UpkeepStateAction = "disable" | "resume";

const DISABLED_BY: Partial<Record<UpkeepStepCount, MemoryDisabledReason>> = {
  expired: "expired",
  basis_gone: "basis-gone",
  overturned: "overturned",
  sorted: "sorted",
};

const disabledReason = (step: { count: UpkeepStepCount }): MemoryDisabledReason => {
  const reason = DISABLED_BY[step.count];
  if (!reason) throw memoryErrors.invalid("Missing disable reason for memory upkeep", { key: "common.error.invalid" });
  return reason;
};

interface UpkeepSnapshot {
  version: number;
  text: string;
  kind: MemoryFormalKind;
  applies: MemoryApplies;
  snapshot: { origin: string; meta: AgentMemoryMeta };
}

// Upkeep commits each step before starting another; an actor never needs a queued batch here.
const MAX_PENDING_STEPS = 1;
// A request is sent again within minutes; its steps are only of use until then.
const KEPT_DAYS = 30;
// Longer than a request takes to write its line: an open one older than this was given up without the process ending.
const UNDER_WAY_MS = 10 * 60_000;
const MISSED_VERSION: Partial<Record<string, MemoryRevision["change"]>> = {
  accept: "created",
  promote: "created",
  restore: "restored",
  replace: "replaced",
  "accept-target": "replaced",
  settleInto: "replaced",
};
/** What an edit that stopped before its line was written is called there. */
const MISSED_CHANGE: Partial<Record<string, MemoryChangeKind>> = {
  update: "edited",
  reclassify: "edited",
  renew: "edited",
  restore: "restored",
  disable: "disabled",
  enable: "enabled",
  spaces: "spaces",
  always: "edited",
};

const authorityOf = (caller: MemoryCaller): Step["authority"] => ({
  actor_id: caller.actor_id,
  project_id: caller.project_id,
  consumer: caller.consumer,
  plugin_id: caller.plugin_id ?? null,
  character_id: caller.character?.id ?? null,
  session_id: caller.session_id ?? null,
  current_scene: caller.current_scene ?? null,
  person: caller.person === true,
  purpose: caller.purpose ?? "management",
});

export interface MemoryUpkeepPorts {
  backend: MemoryBackendPort;
  ledger: MemoryLedgerPort;
  operations: MemoryOperations;
  beforeEffect?(): void | Promise<void>;
  assertCurrent?(): void;
  promotions: MemoryPromotionApi;
  scopes: MemoryScopeCommandsApi;
  preferences: MemoryPreferencesApi;
  candidates: MemoryCandidatesApi;
  patterns: MemoryPatternsApi;
  nightly: MemoryNightlyApi;
  renames: MemoryRenamesApi;
  layouts: MemoryLayoutsApi;
  introductions: MemoryIntroductionsApi;
  timeZone?: string;
  startedAt?: string;
  now(): Date;
  newId(): string;
  /** Whether the platform's own model may be shown this one: at night it is the Assistant, and what the person closed to that stays out of its questions. */
  givenAtNight(actorId: string): (one: { readonly entry: MemoryBackendEntry; readonly meta: MemoryMetaRecord }) => boolean;
  /** `false` when nothing can be changed there now: it is deleted, or in the trash. */
  projectExists?(projectId: string): Promise<boolean | null>;
  disableMemory(caller: MemoryCaller, memoryId: string): Promise<unknown>;
  recordChange(caller: MemoryCaller, input: {
    kind: MemoryChangeKind;
    spaces: MemorySpaces;
    character_id: string | null;
    memory_id: string;
    text: string;
    by: MemoryActor;
    rule: null;
    reason: null;
    undo: MemoryUndoPlan | null;
    applied_version: number;
    memory_kind: MemoryChangeRecord["memory_kind"];
    expires_at?: string | null;
  }): MemoryChangeRecord;
}

export interface UpkeepStepContext {
  readonly ports: MemoryUpkeepPorts;
  readonly startedAt: string;
}

const pending = (ctx: UpkeepStepContext, caller: MemoryCaller) => pendingUpkeepSteps(ctx.ports.ledger, caller.actor_id);
const readStep = (ctx: UpkeepStepContext, caller: MemoryCaller, id: string) => readTask(ctx.ports.ledger, "upkeep-step", caller.actor_id, id);
const saveStep = (ctx: UpkeepStepContext, caller: MemoryCaller, step: Step) => saveTask(ctx.ports.ledger, "upkeep-step", caller.actor_id, step.operation_id, step, step.at);

/** Decided for good, by whichever operation: one that can still be taken back is not. */
export const isMemoryForgotten = (ledger: MemoryLedgerPort, id: string): boolean =>
  ledger.removed(id) || ledger.forgetting.read().decisions.some(one => one.memories.some(item => item.memory_id === id));

/** Memory is on in one of its places. */
export const isUpkeepEnabledIn = (preferences: MemoryPreferencesApi, caller: MemoryCaller, spaces: readonly string[]): boolean =>
  spaces.some(space => preferences.prefsIn(caller.actor_id, space).enabled);

/** `aside`: the open steps this run cannot carry on with. Each waits for a later run and holds up nothing else. */
function assertCapacity(ctx: UpkeepStepContext, caller: MemoryCaller, aside: ReadonlySet<string>): void {
  // So does one where the person has switched memory off since: it waits there until it is on again.
  const held = pending(ctx, caller).filter(step => !aside.has(step.operation_id) && isUpkeepEnabledIn(ctx.ports.preferences, caller, step.spaces));
  if (held.length >= MAX_PENDING_STEPS) throw memoryErrors.conflict("Another upkeep step is pending", { key: "workbench.memory.error.upkeep-pending" });
}

function assertOpen(ctx: UpkeepStepContext, caller: MemoryCaller, step: Step): void {
  caller.signal?.throwIfAborted();
  if (!isDeepStrictEqual(step.authority, authorityOf(caller))) throw memoryErrors.scope("Upkeep operation actor or scope mismatch", { key: "common.error.forbidden" });
  if (readStep(ctx, caller, step.operation_id)?.phase === "closed") throw memoryErrors.conflict("Memory operation closed by deletion", { key: "workbench.memory.error.operation-closed" });
  for (const id of [step.memory_id, ...(step.drop ? [step.drop.memory_id] : [])]) {
    if (ctx.ports.ledger.removed(id)) throw memoryErrors.conflict("Upkeep target was forgotten", { key: "workbench.memory.error.forgotten" });
  }
}

function prepareStep(ctx: UpkeepStepContext, caller: MemoryCaller, step: Step, aside: ReadonlySet<string>): Step {
  return ctx.ports.ledger.transaction(() => {
    assertOpen(ctx, caller, step);
    const existing = readStep(ctx, caller, step.operation_id);
    if (existing) return existing;
    assertCapacity(ctx, caller, aside);
    if (ctx.ports.ledger.revisions(step.memory_id).some(item => item.version > step.expected_version)
      || (step.drop && ctx.ports.ledger.revisions(step.drop.memory_id).some(item => item.version > step.drop!.expected_version))) {
      throw memoryErrors.conflict("Newer memory revision supersedes the upkeep plan", { key: "workbench.memory.error.memory-changed" });
    }
    saveStep(ctx, caller, step);
    return step;
  });
}

function factsOf(entry: MemoryBackendEntry) {
  const facts = fromEntryMeta(entry);
  if (!facts) throw memoryErrors.conflict("Incomplete memory facts for upkeep", { key: "common.error.conflict" });
  return facts;
}

const snapshotOf = (one: Located): UpkeepSnapshot => ({
  version: one.entry.version,
  text: one.entry.text,
  kind: one.meta.kind,
  applies: one.meta.applies,
  snapshot: { origin: one.entry.origin, meta: one.entry.meta },
});

async function loadSnapshot(
  ctx: UpkeepStepContext,
  caller: MemoryCaller,
  step: Step,
  id = step.memory_id,
  version = step.expected_version,
  exact?: UpkeepSnapshot,
): Promise<UpkeepSnapshot> {
  assertOpen(ctx, caller, step);
  if (!ctx.ports.ledger.revisions(id).find(item => item.version === version)) {
    throw memoryErrors.conflict("No verifiable snapshot for memory upkeep", { key: "workbench.memory.error.upkeep-snapshot" });
  }
  const history = await ctx.ports.backend.withCaller(caller).history({ memory_id: id, ...optSignal(caller.signal) });
  const canonical = history.revisions.find(item => item.version === version);
  const facts = canonical ? fromEntryMeta({ memory_id: id, meta: canonical.meta, created_at_ms: 0, updated_at_ms: 0 }) : null;
  const loaded: UpkeepSnapshot | null = canonical && facts ? {
    version: canonical.version,
    text: canonical.text,
    kind: facts.kind,
    applies: facts.applies,
    snapshot: { origin: canonical.origin, meta: canonical.meta },
  } : null;
  if (!loaded || exact && !isDeepStrictEqual([loaded.text, loaded.kind, loaded.applies, loaded.snapshot], [exact.text, exact.kind, exact.applies, exact.snapshot])) {
    throw memoryErrors.conflict("No verifiable snapshot for memory upkeep", { key: "workbench.memory.error.upkeep-snapshot" });
  }
  return loaded;
}

function mergedChange(step: Step, before: UpkeepSnapshot, removed: UpkeepSnapshot) {
  const facts = factsOf({ memory_id: step.memory_id, version: before.version, text: before.text, origin: before.snapshot.origin, meta: before.snapshot.meta, tags: [], tombstoned: false, created_at_ms: 0, updated_at_ms: 0 });
  const other = factsOf({ memory_id: step.drop!.memory_id, version: removed.version, text: removed.text, origin: removed.snapshot.origin, meta: removed.snapshot.meta, tags: [], tombstoned: false, created_at_ms: 0, updated_at_ms: 0 });
  const evidence = [...facts.evidence, ...other.evidence.filter(item => !facts.evidence.some(existing => isDeepStrictEqual(existing, item)))].slice(-6);
  return { text: before.text, meta: toEntryMeta({ ...facts, evidence }, before.snapshot.meta) };
}

const conditionOf = (step: Step, caller: MemoryCaller) => ({
  memory_id: step.memory_id,
  expected_version: step.expected_version,
  operation_id: step.operation_id,
  ...optSignal(caller.signal),
});

function recordStep(ctx: UpkeepStepContext, caller: MemoryCaller, step: Step, entry: MemoryBackendEntry, twin?: MemoryBackendEntry): void {
  ctx.ports.ledger.transaction(() => {
    assertOpen(ctx, caller, step);
    const facts = factsOf(entry);
    if (twin) {
      ctx.ports.ledger.addRevision(twin.memory_id, { version: twin.version, change: "edited", by: "maintenance", at: step.at });
      // The duplicate's own earlier changes stay on record but act on something out of view; only the merge itself is taken back.
      for (const earlier of ctx.ports.ledger.changesOf(twin.memory_id)) {
        if (earlier.undoable && !earlier.merged) ctx.ports.ledger.saveChange({ ...earlier, undoable: false, undo: null });
      }
      // What was found on the duplicate's cards is found there still.
      for (const card of ctx.ports.ledger.filed(caller.actor_id).get(twin.memory_id) ?? []) ctx.ports.ledger.file(caller.actor_id, card, entry.memory_id, step.at);
      ctx.ports.patterns.merged(caller.actor_id, twin.memory_id, entry.memory_id);
    }
    const change: MemoryChangeRecord = {
      change_id: step.change_id, operation_id: step.operation_id, applied_version: entry.version,
      actor_id: caller.actor_id, spaces: step.spaces,
      kind: step.change, memory_id: entry.memory_id, text: entry.text, by: "maintenance", rule: memoryUpkeepRuleText(),
      policy: { policy: MEMORY_UPKEEP_POLICY, version: MEMORY_UPKEEP_VERSION },
      ...(step.trigger_evidence?.length ? { trigger_evidence: step.trigger_evidence } : {}),
      reason: step.reason, work: null, at: step.at, undoable: step.undo !== null, state: "active", undo: step.undo, ...(step.overturned_by ? { overturned_by: step.overturned_by } : {}),
      ...(twin ? { merged: { memory_id: twin.memory_id, version: twin.version }, content: { reason: "merged" as const } } : {}),
    };
    ctx.ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: step.kind === "merge" ? "merged" : "restored", by: "maintenance", at: step.at });
    ctx.ports.ledger.saveChange(change);
    ctx.ports.ledger.savePrefsNote(caller.actor_id, "memory-expiry", entry.memory_id, { expires_at: facts.expires_at });
    const { trigger_evidence: _evidence, ...committed } = step;
    saveStep(ctx, caller, { ...committed, phase: "committed" });
  });
}

export async function applyUpkeepStep(ctx: UpkeepStepContext, caller: MemoryCaller, step: Step): Promise<MemoryBackendEntry> {
  assertOpen(ctx, caller, step);
  const backend = ctx.ports.backend.withCaller(caller), condition = conditionOf(step, caller);
  let entry: MemoryBackendEntry, twin: MemoryBackendEntry | undefined;
  if (step.kind === "merge") {
    const drop = step.drop!, before = await loadSnapshot(ctx, caller, step), taken = await loadSnapshot(ctx, caller, step, drop.memory_id, drop.expected_version);
    entry = await backend.update({ ...condition, change: mergedChange(step, before, taken) });
    ctx.ports.ledger.transaction(() => { assertOpen(ctx, caller, step); ctx.ports.promotions.link(caller.actor_id, entry.memory_id, ctx.ports.promotions.linked(caller.actor_id, drop.memory_id)); });
    twin = await backend.disable({ ...condition, ...drop, reason: MEMORY_MERGED_REASON });
    // The person chose to forget the kept memory while the duplicate was being switched off: that decision did not name the duplicate, so it stays in view.
    if (isMemoryForgotten(ctx.ports.ledger, step.memory_id) && !isMemoryForgotten(ctx.ports.ledger, drop.memory_id)) {
      ctx.ports.ledger.addRevision(drop.memory_id, {
        change: "edited", by: "maintenance", at: step.at,
        version: (await backend.resume({ ...condition, memory_id: drop.memory_id, expected_version: twin.version, operation_id: `${drop.operation_id}:back` })).version,
      });
    }
  } else {
    await loadSnapshot(ctx, caller, step);
    entry = step.kind === "resume" ? await backend.resume(condition) : await backend.disable({ ...condition, reason: disabledReason(step) });
  }
  recordStep(ctx, caller, step, entry, twin);
  return entry;
}

/** What may not be changed from here stays as it is: what has ended, a memory of one conversation only, or of a plugin that is gone. */
const allowedPreview = (preview: Promise<unknown>): Promise<boolean> =>
  preview.then(() => true, error => { if (isErrorCode(error, "MEMORY_SCOPE_DENIED")) return false; throw error; });

/**
 * The memory has changed since, or may not be changed any more: this step will never apply. A duplicate it had already
 * switched off comes back first, as nothing else would remember which memory took it in; while it may not, the step stays
 * open: `false`.
 */
export async function giveUpUpkeepStep(ctx: UpkeepStepContext, caller: MemoryCaller, step: Step): Promise<boolean> {
  const drop = step.drop, backend = ctx.ports.backend.withCaller(caller);
  const twin = drop && (await backend.list()).find(entry => entry.memory_id === drop.memory_id);
  if (twin && isMergedAway(twin) && !isMemoryForgotten(ctx.ports.ledger, twin.memory_id)) {
    if (!await allowedPreview(backend.previewMutation({ ...conditionOf(step, caller), memory_id: twin.memory_id, expected_version: twin.version, operation_id: `${drop!.operation_id}:back`, mutation: { kind: "resume" } }))) return false;
    // Attributed before it exists: stopped here, the next run still knows the version it meets.
    for (const version of [twin.version, twin.version + 1]) ctx.ports.ledger.addRevision(twin.memory_id, { version, change: "edited", by: "maintenance", at: step.at });
    await backend.resume({ ...conditionOf(step, caller), memory_id: twin.memory_id, expected_version: twin.version, operation_id: `${drop!.operation_id}:back` });
  }
  saveStep(ctx, caller, { ...step, phase: "closed" });
  return true;
}

/** One step from its beginning. Cut short, it is set aside for the rest of this run. */
const applyNewStep = (ctx: UpkeepStepContext, caller: MemoryCaller, step: Step, aside: Set<string>) =>
  applyUpkeepStep(ctx, caller, step).catch(error => { aside.add(step.operation_id); throw error; });

export async function setUpkeepMemoryState(
  ctx: UpkeepStepContext,
  caller: MemoryCaller,
  aside: Set<string>,
  one: Located,
  count: Exclude<UpkeepStepCount, "merged">,
  action: UpkeepStateAction,
  reason: string,
  change: MemoryChangeKind,
  undo: Step["undo"],
  overturned_by?: string,
): Promise<boolean> {
  assertCapacity(ctx, caller, aside);
  const operation = ctx.ports.operations.child(caller, `${count}:${one.entry.memory_id}`), existing = readStep(ctx, caller, operation.operation_id!);
  if (existing?.phase === "committed") return false;
  const at = ctx.ports.now().toISOString();
  const trigger_evidence: MemoryEvidence[] = count === "expired"
    ? [{ kind: "expiry", text: one.meta.expires_at ? tryUiText("workbench.memory.upkeep.expiry-evidence", { expiry: one.meta.expires_at }) ?? `Expires at ${one.meta.expires_at}` : tryUiText("workbench.memory.upkeep.expired-evidence") ?? "Expired", at }]
    : one.meta.evidence.filter(item => item.kind === "object" && item.ref).map(({ text: _text, ...item }) => item);
  let step: Step = existing ?? {
    operation_id: operation.operation_id!, change_id: ctx.ports.newId(), spaces: one.meta.spaces,
    memory_id: one.entry.memory_id, expected_version: one.entry.version, kind: action, count, reason, change, undo, ...(overturned_by ? { overturned_by } : {}),
    ...(trigger_evidence.length ? { trigger_evidence } : {}), at, authority: authorityOf(caller), phase: "pending",
  };
  if (!existing) {
    const mutation: AgentMemoryPreviewMutation = action === "resume" ? { kind: "resume" } : { kind: action, reason: disabledReason(step) };
    if (!await allowedPreview(ctx.ports.backend.withCaller(caller).previewMutation({ ...conditionOf(step, caller), mutation }))) return false;
    step = prepareStep(ctx, caller, step, aside);
  }
  if (step.phase === "committed") return false;
  one.entry = await applyNewStep(ctx, caller, step, aside);
  one.meta = factsOf(one.entry);
  return true;
}

export async function mergeUpkeepEntries(
  ctx: UpkeepStepContext,
  caller: MemoryCaller,
  aside: Set<string>,
  keep: Located,
  drop: Located,
  why: string,
  autoMerge: () => boolean,
): Promise<boolean> {
  assertCapacity(ctx, caller, aside);
  const operation = ctx.ports.operations.child(caller, `merge:${keep.entry.memory_id}:${drop.entry.memory_id}`), existing = readStep(ctx, caller, operation.operation_id!);
  if (existing?.phase === "committed") return false;
  const at = ctx.ports.now().toISOString();
  const trigger_evidence: MemoryEvidence[] = [{
    kind: "duplicate",
    text: why,
    ref: { kind: "memory", id: drop.entry.memory_id, revision: String(drop.entry.version) },
    at,
  }];
  let step: Step = existing ?? {
    operation_id: operation.operation_id!, change_id: ctx.ports.newId(), spaces: keep.meta.spaces,
    memory_id: keep.entry.memory_id, expected_version: keep.entry.version, kind: "merge", count: "merged",
    reason: mergedReason(undefined),
    change: "merged", undo: { action: "unmerge" }, trigger_evidence, at, authority: authorityOf(caller), phase: "pending",
    drop: { memory_id: drop.entry.memory_id, expected_version: drop.entry.version, operation_id: ctx.ports.newId() },
  };
  if (!existing) {
    const before = await loadSnapshot(ctx, caller, step, keep.entry.memory_id, keep.entry.version, snapshotOf(keep));
    const taken = await loadSnapshot(ctx, caller, step, drop.entry.memory_id, drop.entry.version, snapshotOf(drop));
    const backend = ctx.ports.backend.withCaller(caller);
    if (!await allowedPreview(backend.previewMutation({ ...conditionOf(step, caller), mutation: { kind: "update", change: mergedChange(step, before, taken) } }))
      || !await allowedPreview(backend.previewMutation({ ...conditionOf(step, caller), ...step.drop!, mutation: { kind: "disable", reason: MEMORY_MERGED_REASON } }))) return false;
    if (!autoMerge()) return false;
    step = prepareStep(ctx, caller, step, aside);
  }
  if (step.phase === "committed") return false;
  keep.entry = await applyNewStep(ctx, caller, step, aside);
  keep.meta = factsOf(keep.entry);
  return true;
}

/**
 * A version Prologue took just before its request stopped has no line in the log: it gets one, from the request that asked
 * for it when that is known. Upkeep needs to know every version it builds on.
 */
export async function recordMissedRevisions(ctx: UpkeepStepContext, caller: MemoryCaller): Promise<void> {
  const missing = (await ctx.ports.scopes.located(caller, { merged: true, anySession: true }))
    .filter(one => !ctx.ports.ledger.revisions(one.entry.memory_id).some(revision => revision.version === one.entry.version));
  if (!missing.length) return;
  const asked = ctx.ports.ledger.tasks("operation", caller.actor_id).map(row => ({ id: row.id, at: row.at, ...row.body as OperationRow }))
    .map(row => ({ ...row, open: Object.values(row.steps).filter(step => step.asks && step.phase === "pending") }))
    .sort((a, b) => a.at.localeCompare(b.at));
  const idle = new Date(ctx.ports.now().getTime() - UNDER_WAY_MS).toISOString();
  const found = missing.flatMap(one => {
    const { memory_id, version } = one.entry;
    const about = asked.flatMap(row => row.open.filter(step => step.kind === "append" ? version === 1
      : (/^(accept|promote)$/.test(step.kind) ? step.candidate_id : step.memory_id) === memory_id && step.expected_version === version - 1).map(step => ({ row, step })));
    // Its own request may still be about to write the line.
    if (about.some(({ row }) => row.at >= ctx.startedAt && row.at >= idle)) return [];
    // Which save made a new memory cannot be told from its steps: the save says so itself when it is sent again.
    return [{ ...one, asked: version === 1 ? undefined : about.at(-1) }];
  });
  if (!found.length) return;
  await ctx.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ctx.ports.assertCurrent?.();
  ctx.ports.ledger.transaction(() => {
    for (const { entry, meta, asked: one } of found) {
      const { memory_id, version } = entry, request = one?.row, decided = request?.steps[`change:${memory_id}`];
      const undoing = request && ctx.ports.operations.undoing({ ...caller, operation_id: request.id }), kind = decided ? MISSED_CHANGE[decided.kind] : one?.step.kind === "undo" ? "disabled" : undefined;
      const by = !request ? "unknown" : Object.values(request.steps).some(step => step.kind === "promote" || step.kind === "settleInto") ? "policy" : request.by;
      const change = version === 1 ? "created" : MISSED_VERSION[one?.step.kind.split(":")[0] ?? ""] ?? "edited";
      ctx.ports.ledger.addRevision(memory_id, { version, change, by, at: new Date(entry.updated_at_ms).toISOString() });
      if (request && kind) ctx.ports.recordChange({ ...caller, operation_id: request.id }, {
        kind, spaces: meta.spaces, character_id: meta.character_id, memory_kind: meta.kind, expires_at: meta.expires_at, memory_id,
        text: entry.text, by, rule: null, reason: null, applied_version: version, undo: undoing ? null : editUndo(decided!),
      });
      const undone = undoing ? ctx.ports.ledger.change(undoing) : null;
      if (undone) ctx.ports.ledger.saveChange({ ...undone, state: "undone", undone_by: by, undoable: false });
      else if (kind === "edited" || kind === "restored" || kind === "spaces" || change === "replaced" && by !== "policy") disableEarlierContentUndo(ctx.ports.ledger, memory_id, version);
    }
  });
}

/** Nobody can still be waiting for an answer to these: requests that recorded no change or were given up, upkeep's own finished steps, and finished batches and clears. */
export function clearFinishedUpkeepTasks(ledger: MemoryLedgerPort, caller: MemoryCaller, now: Date): void {
  const before = new Date(now.getTime() - KEPT_DAYS * 86_400_000).toISOString();
  const needed = new Set(ledger.forgetting.read().decisions.filter(one => one.memories.some(item => !ledger.removed(item.memory_id))).map(one => one.operation_id));
  for (const kind of ["operation", "upkeep-step"] as const) {
    for (const row of ledger.tasks(kind, caller.actor_id)) {
      if (row.at < before && !needed.has(row.id) && (row.body as { phase?: string }).phase !== "pending") ledger.dropTask(kind, caller.actor_id, row.id);
    }
  }
  // A session's clear stays: its decisions name no request of their own, so only the plan says that they are finished.
  for (const kind of ["batch", "scope-clear"] as const) {
    for (const row of ledger.tasks(kind, caller.actor_id)) {
      if (row.at < before && (row.body as { complete?: boolean }).complete === true) ledger.dropTask(kind, caller.actor_id, row.id);
    }
  }
}
