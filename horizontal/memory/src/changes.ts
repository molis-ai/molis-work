import { isDeepStrictEqual } from "node:util";
import type {
  MemoryChange, MemoryChangeKind, MemoryChangeRecord, MemoryChangeRequest,
  MemoryChangeResult, MemoryEvidence, MemoryLedgerPort, MemoryMetaRecord,
  MemorySource, MemorySpaces, MemoryUndoPlan,
} from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MemoryCandidatesApi } from "./candidates.js";
import type { MemoryCardsApi } from "./cards.js";
import { readChangeContent } from "./change-content.js";
import type { MemoryConversationsApi } from "./conversations.js";
import { changeView, isMergedAway, memoryActor, mergedInto, toEntryMeta } from "./facts.js";
import type { MemoryForgettingApi, MemoryPromotionApi } from "./forgetting.js";
import { noteAccountUndone } from "./matters.js";
import { createMemoryEdits, createMemoryErase } from "./mutations.js";
import type { PatternBasisApi } from "./pattern-basis.js";
import { editUndo, type MemoryOperations, type MemoryPurgeTarget } from "./operations.js";
import { assertManagedMemorySession } from "./policy.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import { reachedFrom, viewedSpaces, type MemoryScopeCommandsApi } from "./scope-commands.js";
import { usedIn } from "./spaces.js";
import {
  freezeCaller, isErrorCode, memoryErrors, optSignal, vendorKeyRefused, withoutContent,
  type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller,
} from "./support.js";

const AUTOMATIC_SOURCES: readonly MemorySource[] = ["auto", "plugin"];

export interface MemoryWritesPorts {
  backend: MemoryBackendPort; ledger: MemoryLedgerPort; operations: MemoryOperations;
  scopes: MemoryScopeCommandsApi; cards: MemoryCardsApi; conversations: Pick<MemoryConversationsApi, "keeps" | "replaced">; patternBasis: Pick<PatternBasisApi, "replaced">; preferences: MemoryPreferencesApi; promotions: MemoryPromotionApi;
  forgetting: MemoryForgettingApi; candidates: MemoryCandidatesApi;
  now(): Date; date(at?: string): string;
  beforeEffect?(): void | Promise<void>; assertCurrent?(): void;
  bindChangeTarget?(target: { spaces: readonly string[] }): void;
  bindEditTargets?(ids: readonly string[], effect?: "local_write" | "destructive"): void;
  projectTitle?(projectId: string): Promise<string | null>;
  isForgotten(kind: "memory" | "memory-candidate", id: string): boolean;
  recordChange(caller: MemoryCaller, input: { spaces: MemorySpaces; memory_id: string | null; text: string;
    by: MemoryChange["by"]; rule: string | null; policy?: MemoryChange["policy"]; trigger_evidence?: MemoryEvidence[]; reason: string | null; undo: MemoryUndoPlan | null; applied_version?: number;
    content?: MemoryChangeRecord["content"]; memory_kind?: MemoryChangeRecord["memory_kind"]; expires_at?: string | null } & (
    | { kind: "removed"; character_id?: string | null }
    | { kind: Exclude<MemoryChangeKind, "removed">; character_id: string | null }
  )): MemoryChangeRecord;
}

export async function carriesVendorKey(ports: Pick<MemoryWritesPorts, "backend">, caller: MemoryCaller, texts: readonly unknown[]): Promise<boolean> {
  return (await Promise.all(texts.map(one => typeof one === "string" && one !== "" ? ports.backend.withCaller(caller).screen?.(one) : undefined))).some(one => one?.vendor_key);
}

export async function saveMemoryFacts(
  ports: Pick<MemoryWritesPorts, "backend" | "operations">,
  caller: MemoryCaller,
  located: { entry: MemoryBackendEntry },
  meta: MemoryMetaRecord,
  before?: MemoryMetaRecord,
): Promise<MemoryBackendEntry> {
  caller = ports.operations.caller(caller);
  if (meta.state === "disabled" && (before?.state ?? (located.entry.disabled ? "disabled" : "active")) !== "disabled") caller = { ...caller, change: "disable" };
  const where = { memory_id: located.entry.memory_id }, nextMeta = toEntryMeta(meta, located.entry.meta);
  if (!isDeepStrictEqual(nextMeta, located.entry.meta) || ports.operations.find(caller, `facts:${located.entry.memory_id}`))
    located.entry = await ports.backend.withCaller(caller).update({ ...where, ...ports.operations.formal(caller, located, "facts"), change: { text: located.entry.text, meta: nextMeta } });
  const was = before?.state ?? (located.entry.disabled ? "disabled" : "active");
  if (meta.state === "active" && (was !== "active" || ports.operations.find(caller, `resume:${located.entry.memory_id}`)))
    located.entry = await ports.backend.withCaller(caller).resume({ ...where, ...ports.operations.formal(caller, located, "resume") });
  else if (meta.state !== "active" && (was !== meta.state || before?.state_reason !== meta.state_reason || ports.operations.find(caller, `${meta.state}:${located.entry.memory_id}`)))
    located.entry = await ports.backend.withCaller(caller).disable({ ...where, ...ports.operations.formal(caller, located, meta.state), reason: meta.state_reason ?? "person" });
  return located.entry;
}

async function purgeMemory<T = void>(
  ports: MemoryWritesPorts,
  caller: MemoryCaller,
  located: MemoryPurgeTarget,
  expectedVersion: number,
  afterForget?: () => T,
): Promise<T | undefined> {
  caller = ports.operations.caller(caller);
  const { memory_id } = located.entry, condition = located.condition ?? ports.operations.formal(caller, located, "purge", expectedVersion);
  let accepted = false;
  try {
    await ports.forgetting.prepare(caller, [{ memory_id, version: expectedVersion }]);
    accepted = true;
    // Another clear may have removed it for good since this deletion stopped; what is left is only its record.
    if (!ports.ledger.removed(memory_id)) {
      const backend = ports.backend.withCaller(caller);
      const removal = await ports.operations.tombstoneFirst(caller, memory_id, condition, at => backend.tombstone({ memory_id, ...at }));
      await backend.remove({ memory_id, ...removal });
    }
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
    return ports.ledger.transaction(() => {
      ports.ledger.forget(memory_id, "related");
      return afterForget?.();
    });
  } catch (error) { return ports.forgetting.failed(caller, error, accepted); }
}

/** Where a memory was used when the log last spoke of it, for one that cannot be read any more. */
const lastSpaces = (ports: Pick<MemoryWritesPorts, "ledger">, memoryId: string): MemorySpaces => ports.ledger.changesOf(memoryId)[0]?.spaces ?? [];

/** Everything a deletion takes away and the one line saying it happened are committed together. */
function removeMemory(
  ports: MemoryWritesPorts,
  caller: MemoryCaller,
  target: MemoryPurgeTarget,
  version: number,
  by: MemoryChange["by"],
  spaces = lastSpaces(ports, target.entry.memory_id),
) {
  return purgeMemory(ports, caller, target, version, () => ports.recordChange(caller, { kind: "removed", spaces,
    memory_id: target.entry.memory_id, text: "", by, rule: null, reason: null, undo: null }));
}

/**
 * Switches the merged duplicate back on as it was. When an earlier attempt already did and only its record is missing, what
 * the person has done with it since stays, and the record is completed.
 */
async function unmergeDuplicate(ports: MemoryWritesPorts, caller: MemoryCaller, record: MemoryChangeRecord, finish: () => MemoryChangeRecord): Promise<void> {
  const { memory_id, version } = record.merged!, resumed = version + 1;
  const twin = (await ports.scopes.located(caller, { merged: true, anySession: true })).find(one => one.entry.memory_id === memory_id);
  if (!twin) throw memoryErrors.not_found("Merged duplicate is unavailable", { key: "workbench.memory.error.not-found" });
  const step = ports.operations.child({ ...caller, operation_id: record.change_id }, "unmerge"), at = ports.now().toISOString(), by = memoryActor(caller);
  // Attributed before it exists: stopped anywhere from here on, the version upkeep will meet is one the log knows.
  ports.ledger.addRevision(memory_id, { version: resumed, change: "edited", by, at });
  if (isMergedAway(twin.entry)) await ports.backend.withCaller(step).resume({ memory_id, ...ports.operations.formal(step, twin, "resume", version) });
  await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
  ports.ledger.transaction(() => {
    ports.recordChange(step, { kind: "enabled", spaces: twin.meta.spaces, character_id: twin.meta.character_id, memory_id, text: twin.entry.text, applied_version: resumed, by, rule: null, reason: null, undo: null });
    finish();
  });
}

interface ChangeHelpers {
  readonly edits: ReturnType<typeof createMemoryEdits>;
  readonly erases: ReturnType<typeof createMemoryErase>;
}

async function applyMemoryChange(
  ports: MemoryWritesPorts,
  helpers: ChangeHelpers,
  caller: MemoryCaller,
  request: MemoryChangeRequest,
  undoing: boolean | "classification",
): Promise<MemoryChangeResult> {
  caller = freezeCaller(ports.operations.caller(caller));
  request = structuredClone(request);
  if (ports.bindEditTargets) {
    if (!caller.person && !["update", "restore", "enable", "disable", "erase"].includes(request.action))
      throw memoryErrors.forbidden("Memory management requires a direct human caller", { key: "workbench.memory.error.person-only" });
    // An erase also deletes the duplicates merged into the memory it names, so whoever asks must be allowed to edit those too.
    const taken = request.action === "erase" ? mergedInto(ports.ledger, caller.actor_id, [request.memory_id]) : [];
    ports.bindEditTargets([request.memory_id, ...taken], request.action === "erase" && !caller.person ? "destructive" : "local_write");
  } else if (!caller.person && !(caller.consumer === "assistant" && request.action === "disable")) {
    throw memoryErrors.forbidden("Caller cannot edit this memory", { key: "workbench.memory.error.edit-forbidden" });
  }
  ports.assertCurrent?.();
  ports.operations.changeRequest(caller, request);
  if (request.action === "erase") return helpers.erases.erase(caller, request);
  const located = await ports.scopes.find(caller, String(request.memory_id ?? ""), { anySession: undoing === "classification" || request.action === "reclassify" && request.classification?.lifecycle === "session",
    // An undo was judged by where its change was made; a move sent again was judged the first time, before it took the memory off this page.
    anywhere: !!undoing || ports.operations.find(caller, `change:${request.memory_id}`)?.kind === "spaces" }).catch(async error => {
    if (isErrorCode(error, "memory.not_found")) {
      const recovered = await helpers.edits.recoverClassification(caller, request);
      if (recovered) return recovered;
    }
    const old = ports.operations.find(caller, `purge:${request.memory_id}`);
    if (request.action !== "remove" || !old || !isErrorCode(error, "memory.not_found")
      || !reachedFrom(caller, lastSpaces(ports, request.memory_id))) throw error;
    if (caller.memory_session && !isDeepStrictEqual(ports.operations.find(caller, "change-request")?.session_binding, caller.memory_session)) throw error;
    const target = ports.operations.purgeRecovery(caller, request.memory_id, `change:${request.memory_id}`, "remove");
    return (await removeMemory(ports, caller, target, target.entry.version, "person"))!;
  });
  if ("change_id" in located) return { memory: null, change: changeView(located) };
  if (request.action === "reclassify" && !caller.memory_session && located.entry.meta.session_ref)
    throw memoryErrors.invalid("Session memory edit requires the original binding", { key: "workbench.memory.error.session-only" });
  if (request.action !== "remove") assertManagedMemorySession(caller, located.entry.meta);
  if (request.classification !== undefined && request.action !== "reclassify")
    throw memoryErrors.invalid("Changing classification requires reclassification", { key: "workbench.memory.error.classification-only" });
  const { spaces } = located.meta;
  ports.bindChangeTarget?.({ spaces });
  if (request.action !== "remove") ports.preferences.assertEnabled(caller.actor_id, spaces);
  // Asked of everything of the edit the store would keep.
  if ((request.action === "update" || request.action === "reclassify") && await carriesVendorKey(ports, caller, [request.text, ...(request.classification?.scenes ?? []),
    request.applies?.task, ...(request.applies?.plugin_ids ?? []), ...(request.applies?.object_kinds ?? []), ...(request.applies?.objects ?? []).flatMap(one => [one.plugin_id, one.kind, one.id])]))
    throw vendorKeyRefused("Edit carries a provider key");
  caller.signal?.throwIfAborted();
  ports.operations.changeRequest(caller, request, { version: located.entry.version });
  if (!caller.person && request.expected_version !== undefined && request.expected_version !== located.entry.version && !ports.operations.find(caller, `change:${located.entry.memory_id}`))
    throw memoryErrors.conflict("Memory changed since it was read", { key: "workbench.memory.error.memory-changed" });
  const stamp = ports.operations.begin(caller, `change:${request.memory_id}`, { kind: request.action, memory_id: located.entry.memory_id, expected_version: located.entry.version, original_state: located.meta.state,
    ...(request.action === "enable" && located.meta.state_reason ? { original_reason: located.meta.state_reason } : {}) });
  // From here on this request is about this version: sent again after the memory changed, it is refused.
  ports.operations.flush();
  const at = stamp.at, by = memoryActor(caller);
  switch (request.action) {
    case "renew": case "reclassify": case "update": case "restore": case "spaces": case "always": return helpers.edits.apply(caller, located, request, at, undoing);
    case "disable": case "enable": {
      const assistant = by === "assistant";
      const meta: MemoryMetaRecord = { ...located.meta, state: request.action === "disable" ? "disabled" : "active",
        state_reason: request.action === "disable" ? (assistant ? "assistant" : "person") : null, updated_at: at };
      const entry = await saveMemoryFacts(ports, caller, located, meta, located.meta);
      const change = ports.ledger.transaction(() => {
        ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by, at });
        return ports.recordChange(caller, { kind: request.action === "disable" ? "disabled" : "enabled", spaces, character_id: located.meta.character_id, memory_id: located.entry.memory_id, text: located.entry.text,
          applied_version: entry.version, by, rule: null,
          reason: assistant ? tryUiText("workbench.memory.change.assistant-disabled") ?? "Paused by the Assistant at your request; you can undo it" : null,
          undo: undoing ? null : editUndo(stamp) });
      });
      return { memory: ports.scopes.item(caller, { ...located, entry, meta }), change: changeView(change) };
    }
    case "remove": return { memory: null, change: changeView((await removeMemory(ports, caller, located, stamp.expected_version!, by, spaces))!) };
    default: throw memoryErrors.invalid("Unsupported memory action", { key: "common.error.invalid" });
  }
}

async function undoMemoryChange(
  ports: MemoryWritesPorts,
  helpers: ChangeHelpers,
  caller: MemoryCaller,
  changeId: string,
): Promise<{ change: MemoryChange }> {
  caller = ports.operations.caller(caller);
  if (!caller.person && !ports.bindEditTargets) throw memoryErrors.forbidden("Caller cannot undo this memory edit", { key: "workbench.memory.error.undo-forbidden" });
  const record = ports.ledger.change(changeId);
  if (!record || record.actor_id !== caller.actor_id) throw memoryErrors.not_found("Memory change not found", { key: "workbench.memory.error.change-missing" });
  // Judged by where the change was made: a memory moved off the page's project is brought back from that page.
  if (caller.person && !usedIn([...record.spaces, ...record.undo?.action === "restore" && record.undo.spaces || []], viewedSpaces(caller, undefined)))
    throw memoryErrors.scope("Original change is outside the current scope", { key: "workbench.memory.error.operation-scope" });
  if (!caller.person && !usedIn(record.spaces, ports.scopes.boundSpaces(caller)))
    throw memoryErrors.scope("Original change is outside the current scope", { key: "workbench.memory.error.operation-scope" });
  if (record.memory_id) ports.bindEditTargets?.([record.memory_id, ...(record.undo?.action === "unmerge" ? [record.merged!.memory_id] : [])]);
  if (!caller.person && (!record.memory_id || !(record.undo?.action === "enable" || record.undo?.action === "restore" || record.kind === "enabled" && record.undo?.action === "disable")))
    throw memoryErrors.forbidden("Caller cannot undo this memory edit", { key: "workbench.memory.error.undo-forbidden" });
  const holder = caller;
  const originalEdit = record.undo?.action === "restore" && record.operation_id ? ports.operations.find({ ...holder, operation_id: record.operation_id }, "change-request") : undefined;
  const classificationUndo = originalEdit?.kind === "reclassify";
  if (classificationUndo && !isDeepStrictEqual(originalEdit.session_binding, holder.memory_session))
    throw memoryErrors.forbidden("Reclassification undo requires the original management context", { key: "workbench.memory.error.undo-classification" });
  const shown = async (change: MemoryChangeRecord) => {
    const [read] = await readChangeContent({ backend: ports.backend.withCaller(holder), forgetting: ports.forgetting }, [change], caller.signal);
    return { change: changeView(read!) };
  };
  if (record.state === "undone") return shown(record);
  const finish = (removing = false): MemoryChangeRecord => {
    const current = ports.ledger.change(changeId) ?? record;
    const undone: MemoryChangeRecord = { ...(removing ? withoutContent(current) : current), state: "undone", undone_by: memoryActor(holder), undoable: false };
    if (record.account && record.memory_id) noteAccountUndone(ports.ledger, record.actor_id, record.memory_id);
    ports.ledger.saveChange(undone);
    return undone;
  };
  if (!record.undoable && !record.undo && (record.kind === "auto_kept" || record.kind === "kept") && record.memory_id
    && Number.isSafeInteger(record.applied_version) && record.applied_version! > 0) {
    const accepted = ports.ledger.forgetting.read().decisions.find(one => one.actor_id === holder.actor_id && one.operation_id === holder.operation_id
      && one.selection_mode === "related"
      && one.memories.some(item => item.memory_id === record.memory_id && item.version === record.applied_version));
    if (accepted) {
      const target = ports.operations.purgeRecovery(holder, record.memory_id, `undo:${changeId}`, "undo", record.applied_version);
      return shown((await purgeMemory(ports, holder, target, record.applied_version!, () => finish(true)))!);
    }
  }
  const plan = record.undo;
  if (record.undoable && plan?.action === "unfile") {
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
    ports.cards.unmove(record.actor_id, plan);
    return shown(finish());
  }
  if (!record.undoable || !plan || plan.action === "unfile" || !record.memory_id)
    throw memoryErrors.invalid("Memory change is not undoable", { key: "workbench.memory.error.undo-unavailable" });
  if (plan.action === "unmerge") {
    ports.preferences.assertEnabled(caller.actor_id, record.spaces);
    await unmergeDuplicate(ports, holder, record, finish);
    return shown(ports.ledger.change(changeId)!);
  }
  const located = await ports.scopes.find(holder, record.memory_id, { anySession: classificationUndo, anywhere: true }).catch(error => {
    if (!isErrorCode(error, "memory.not_found") || plan.action === "restore") throw error;
    return null;
  });
  if (plan.action === "enable" && (plan.clear_expiry || located?.meta.expires_at && Date.parse(located.meta.expires_at) <= ports.now().getTime()))
    throw memoryErrors.invalid("Undo cannot extend an expired memory", { key: "workbench.memory.error.undo-expired" });
  const priorUndo = ports.operations.find(holder, `undo:${changeId}`);
  if (located && record.applied_version !== undefined && located.entry.version !== record.applied_version && !priorUndo)
    throw memoryErrors.conflict("Newer memory version blocks undo", { key: "workbench.memory.error.undo-newer" });
  // Switching it off again for the reason it was off before is asked for here; every other undo goes as an edit of its own.
  const pausing = plan.action === "disable" && !!plan.reason;
  const undoMark = located ? ports.operations.begin(holder, `undo:${changeId}`, { kind: "undo", ...(pausing ? { asks: true as const } : {}),
    memory_id: located.entry.memory_id, expected_version: record.applied_version ?? located.entry.version }) : undefined;
  if (plan.action !== "remove") ports.preferences.assertEnabled(caller.actor_id, record.spaces);
  const ownWrite = (record.kind === "kept" || record.kind === "replaced") && (located?.meta.source === "said" || located?.meta.source === "manual");
  if (located && (plan.action === "remove" || plan.action === "restore") && !AUTOMATIC_SOURCES.includes(located.meta.source) && !ownWrite
    && !(plan.action === "restore" && (record.kind === "edited" || record.kind === "restored" || record.kind === "spaces"))) {
    ports.ledger.saveChange({ ...record, undoable: false, undo: null });
    throw memoryErrors.invalid("Personal adoption blocks undo of an automatic save", { key: "workbench.memory.error.undo-adopted" });
  }
  if (plan.action === "remove") {
    const target = located ?? ports.operations.purgeRecovery(holder, record.memory_id, `undo:${changeId}`, "undo", record.applied_version);
    return shown((await purgeMemory(ports, holder, target, undoMark?.expected_version ?? target.entry.version, () => finish(true)))!);
  } else if (located) {
    const memoryId = located.entry.memory_id;
    if (plan.action === "restore") await applyMemoryChange(ports, helpers, holder, { memory_id: memoryId, action: "restore", version: plan.version, expected_version: undoMark!.expected_version }, classificationUndo ? "classification" : true);
    else if (pausing) {
      const entry = await ports.backend.withCaller(holder).disable({ memory_id: memoryId, expected_version: undoMark!.expected_version!,
        operation_id: undoMark!.operation_id, reason: plan.reason!, ...optSignal(caller.signal) });
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
      ports.ledger.transaction(() => {
        ports.ledger.addRevision(memoryId, { version: entry.version, change: "edited", by: memoryActor(holder), at: ports.now().toISOString() });
        ports.recordChange(holder, { kind: "disabled", spaces: located.meta.spaces, character_id: located.meta.character_id, memory_id: memoryId, text: entry.text,
          applied_version: entry.version, by: memoryActor(holder), rule: null, reason: null, undo: null });
      });
    } else await applyMemoryChange(ports, helpers, holder, { memory_id: memoryId, action: plan.action, expected_version: undoMark!.expected_version }, true);
  }
  return shown(finish());
}

/** Single-memory change, purge, erase, unmerge, and undo operations over the wrapped memory ports. */
export function createMemoryChanges(ports: MemoryWritesPorts) {
  const edits = createMemoryEdits({ backend: ports.backend, ledger: ports.ledger, operations: ports.operations, scopes: ports.scopes,
    now: ports.now, date: ports.date, beforeEffect: ports.beforeEffect, assertCurrent: ports.assertCurrent, record: ports.recordChange });
  const erases = createMemoryErase({ backend: ports.backend, ledger: ports.ledger, operations: ports.operations, scopes: ports.scopes,
    preferences: ports.preferences, bindTarget: ports.bindChangeTarget,
    purge: (caller, target, version) => purgeMemory(ports, caller, target, version), replaced: (actorId, was, now) => { ports.patternBasis.replaced(actorId, was, now, "erase"); ports.conversations.replaced(actorId, was, now); ports.ledger.replaceInNames(actorId, was, now); },
    record: (caller, target, original, forgotten) => ports.recordChange(caller, { spaces: target?.meta.spaces ?? lastSpaces(ports, original.entry.memory_id), by: memoryActor(caller), rule: null, undo: null,
      ...(target ? { kind: "edited" as const, memory_kind: target.meta.kind, character_id: target.meta.character_id, expires_at: target.meta.expires_at, memory_id: target.entry.memory_id, text: target.entry.text, applied_version: target.entry.version,
        reason: forgotten ? tryUiText("workbench.memory.change.quote-forgotten") ?? "You forgot a message it quoted. The text is as you changed it and may still mention it" : tryUiText("workbench.memory.change.erased") ?? "Removed a sensitive part; the original memory and its history were cleared" }
        : { kind: "removed" as const, memory_id: original.entry.memory_id, text: "", reason: null }) }) });
  const helpers: ChangeHelpers = { edits, erases };
  return {
    saveFacts: (caller: MemoryCaller, located: { entry: MemoryBackendEntry }, meta: MemoryMetaRecord, before?: MemoryMetaRecord) =>
      saveMemoryFacts(ports, caller, located, meta, before),
    change: (caller: MemoryCaller, request: MemoryChangeRequest, undoing: boolean | "classification" = false) =>
      applyMemoryChange(ports, helpers, caller, request, undoing),
    eraseAgain: erases.again,
    eraseMessages: erases.without,
    undo: (caller: MemoryCaller, changeId: string) => undoMemoryChange(ports, helpers, caller, changeId),
  };
}
