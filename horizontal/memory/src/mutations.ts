import { isDeepStrictEqual } from "node:util";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentMemoryMeta, AgentMemorySourceRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_FORMAL_KINDS,
  isMemorySpaces, type MemoryApproval, type MemoryBasis, type MemoryChangeRecord, type MemoryChangeRequest,
  type MemoryChangeResult, type MemoryEvidence, type MemoryLedgerPort, type MemoryMetaRecord,
  type MemorySource, type MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { ERASED_MARK, withoutPassages } from "@molis-ai/molis-work-contracts/services/memory-erase";
import { changeView, disableEarlierContentUndo, evidenceAfter, EXPLICIT_SOURCES, fromEntryMeta, isExpired, memoryActor, toEntryMeta, workOf } from "./facts.js";
import type { MemoryPromotionApi } from "./forgetting.js";
import type { MemoryOperations, MemoryPurgeTarget } from "./operations.js";
import { keptUntil, assertManagedMemorySession, completeRevisionSnapshot, correctedMemoryMeta, givenAlways, isAlways, isMatter } from "./policy.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import { reachedFrom, viewedSpaces, type Located, type MemoryScopeCommandsApi } from "./scope-commands.js";
import { covers, sameSpaces } from "./spaces.js";
import { isErrorCode, memoryErrors, optSignal, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller } from "./support.js";
import { sameRestatement } from "./text.js";


/** The duplicate's existing state is authoritative for the person and for the Agent's receipt. */
export function memoryDuplicateState(item: Pick<MemoryMetaRecord, "expires_at" | "state">, now: Date) {
  return isExpired(item, now) ? "expired" : item.state;
}

/* ---- Single-memory edits (update, restore, renew, reclassify, where it is used) ---- */

/** One version's facts with where it is used, for whom and whether every round is given it, of another. */
function placedAs(meta: AgentMemoryMeta, now: AgentMemoryMeta): AgentMemoryMeta {
  const { spaces: _spaces, characters: _characters, ...when } = meta.applies_when ?? {}, { spaces, characters } = now.applies_when ?? {};
  return givenAlways({ ...meta, applies_when: { ...(spaces ? { spaces } : {}), ...(characters ? { characters } : {}), ...when } }, isAlways(now));
}

export function createMemoryEdits(ports: {
  backend: MemoryBackendPort; ledger: MemoryLedgerPort; operations: MemoryOperations; scopes: MemoryScopeCommandsApi;
  now(): Date; date(at: string): string; beforeEffect?(): void | Promise<void>; assertCurrent?(): void;
  record(caller: MemoryCaller, input: Omit<MemoryChangeRecord, "actor_id" | "change_id" | "work" | "at" | "state" | "undoable"> & { character_id: string | null; expires_at?: string | null }): MemoryChangeRecord;
}) {
  const renew = async (caller: MemoryCaller, located: Located, at: string): Promise<MemoryChangeResult> => {
    if (!caller.memory_session && (located.entry.meta.session_ref || located.entry.meta.classification?.lifecycle === "session"))
      throw memoryErrors.invalid("Session renewal requires the original binding", { key: "workbench.memory.error.session-only" });
    const expiry = ports.operations.find(caller, "change-request")!.formal_expires_at!;
    if (Date.parse(expiry) <= ports.now().getTime()) throw memoryErrors.invalid("Memory expiry must be in the future", { key: "workbench.memory.error.future-expiry" });
    const baseVersion = ports.operations.find(caller, `renew:${located.entry.memory_id}`)?.expected_version ?? located.entry.version;
    const where = { memory_id: located.entry.memory_id,
      ...ports.operations.condition(caller, `renew:${located.entry.memory_id}`, { kind: "renew",
        memory_id: located.entry.memory_id, expected_version: baseVersion, formal_expires_at: expiry }) };
    const entry = await ports.backend.withCaller(caller).renew({ ...where, expires_at_ms: Date.parse(expiry) });
    const facts = fromEntryMeta(entry)!;
    const mark = ports.operations.find(caller, `renew:${entry.memory_id}`)!;
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
    const change = ports.ledger.transaction(() => {
      ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
      ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by: memoryActor(caller), at });
      disableEarlierContentUndo(ports.ledger, entry.memory_id, entry.version);
      return ports.record(caller, { kind: "edited", spaces: facts.spaces, character_id: facts.character_id, memory_kind: facts.kind, expires_at: facts.expires_at, memory_id: entry.memory_id,
        text: entry.text, by: memoryActor(caller), rule: null, applied_version: entry.version,
        reason: tryUiText("workbench.memory.change.renewed", { expiry }) ?? `Renewed until ${expiry}`, undo: null });
    });
    return { memory: ports.scopes.item(caller, { ...located, entry, meta: facts }), change: changeView(change) };
  };

  const reclassify = async (caller: MemoryCaller, located: Located, request: MemoryChangeRequest, at: string): Promise<MemoryChangeResult> => {
    if (request.spaces !== undefined || request.version !== undefined) throw memoryErrors.invalid("Reclassification cannot change scope or revision", { key: "workbench.memory.error.classification-only" });
    const existing = ports.operations.find(caller, `reclassify:${located.entry.memory_id}`);
    const baseVersion = existing?.expected_version ?? located.entry.version;
    let meta = correctedMemoryMeta(located.entry.meta, request, existing !== undefined && located.entry.version === baseVersion + 1 ? new Date(at) : ports.now(), caller);
    let text = located.entry.text;
    if (request.text !== undefined) {
      if (typeof request.text !== "string" || !request.text.trim()) throw memoryErrors.invalid("Memory text is empty", { key: "workbench.memory.error.text-required" });
      text = request.text.trim();
    }
    if (request.applies !== undefined) {
      const { applies_when: _oldWhen, ...retained } = meta;
      const applies_when = toEntryMeta({ ...located.meta, applies: request.applies }, located.entry.meta).applies_when;
      meta = { ...retained, ...(applies_when ? { applies_when } : {}) };
    }
    const where = { memory_id: located.entry.memory_id,
      ...ports.operations.condition(caller, `reclassify:${located.entry.memory_id}`, { kind: "reclassify",
        memory_id: located.entry.memory_id, expected_version: baseVersion }) };
    const backend = ports.backend.withCaller(caller);
    const entry = request.text === undefined && request.applies === undefined ? await backend.setMeta({ ...where, meta })
      : await backend.update({ ...where, change: { text, meta } });
    const facts = fromEntryMeta(entry)!;
    const mark = ports.operations.find(caller, `reclassify:${entry.memory_id}`)!;
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
    const change = ports.ledger.transaction(() => {
      ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
      ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by: memoryActor(caller), at });
      disableEarlierContentUndo(ports.ledger, entry.memory_id, entry.version);
      return ports.record(caller, { kind: "edited", spaces: facts.spaces, character_id: facts.character_id, memory_kind: facts.kind, expires_at: facts.expires_at, memory_id: entry.memory_id,
        text: entry.text, by: memoryActor(caller), rule: null, reason: null, applied_version: entry.version, undo: { action: "restore", version: where.expected_version } });
    });
    return { memory: ports.scopes.item(caller, { ...located, entry, meta: facts }), change: changeView(change) };
  };

  return {
    apply: async (caller: MemoryCaller, located: Located, request: MemoryChangeRequest, at: string, undoing: boolean | "classification"): Promise<MemoryChangeResult> => {
      const by = memoryActor(caller);
      const editing = request.action === "update" || request.action === "restore";
      const original = editing ? ports.operations.find(caller, `change:${located.entry.memory_id}`) : undefined;
      if (editing && (!original || !Number.isSafeInteger(original.expected_version) || original.expected_version! < 1))
        throw memoryErrors.conflict("Original edit lacks a confirmed version", { key: "common.error.conflict" });
      const baseVersion = original?.expected_version ?? located.entry.version;
      switch (request.action) {
        case "renew": return renew(caller, located, at);
        case "reclassify": return reclassify(caller, located, request, at);
        case "spaces": {
          const spaces = request.spaces;
          if (!isMemorySpaces(spaces)) throw memoryErrors.invalid("Changing where a memory is used needs its spaces", { key: "workbench.memory.error.scope-invalid" });
          if (request.text !== undefined || request.kind !== undefined || request.applies !== undefined || request.expires_at !== undefined || request.version !== undefined)
            throw memoryErrors.invalid("Changing where a memory is used changes nothing else", { key: "common.error.invalid" });
          const next = [...spaces].sort(), before = ports.operations.find(caller, `spaces:${located.entry.memory_id}`)?.expected_version ?? located.entry.version;
          const allowed = viewedSpaces(caller, undefined);
          if (allowed && next.some(space => !allowed.includes(space) && !located.meta.spaces.includes(space)))
            throw memoryErrors.scope("Requested memory space is outside the current project", { key: "workbench.memory.error.operation-scope" });
          const character_id = request.character === undefined ? located.meta.character_id : request.character?.id ?? null;
          if (sameSpaces(next, located.meta.spaces) && character_id === located.meta.character_id && located.entry.version === before) throw memoryErrors.invalid("Memory is already used there", { key: "workbench.memory.error.already-there" });
          // Where it is used from now on may be other work than it came from: its words of origin then name none of it.
          const origin = covers(located.meta.spaces, next) ? located.entry.origin
            : tryUiText("workbench.memory.origin.widened", { date: ports.date(at) }) ?? `${ports.date(at)} · You chose where this is used`;
          const entry = await ports.backend.withCaller(caller).update({ memory_id: located.entry.memory_id, ...ports.operations.formal(caller, located, "spaces", before),
            change: { text: located.entry.text, origin, meta: toEntryMeta({ ...located.meta, spaces: next, character_id }, located.entry.meta) } });
          const mark = ports.operations.find(caller, `spaces:${entry.memory_id}`)!;
          await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
          const change = ports.ledger.transaction(() => {
            ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
            if (request.character) ports.ledger.noteCharacter({ character_id: request.character.id, title: request.character.title });
            ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by, at });
            disableEarlierContentUndo(ports.ledger, entry.memory_id, entry.version);
            return ports.record(caller, { kind: "spaces", spaces: next, character_id, memory_id: entry.memory_id, text: entry.text, by, rule: null, reason: null, applied_version: entry.version,
              undo: { action: "restore", version: before, spaces: located.entry.version === before ? located.meta.spaces : [] } });
          });
          return { memory: ports.scopes.item(caller, { entry, meta: fromEntryMeta(entry)! }), change: changeView(change) };
        }
        case "always": {
          if (typeof request.always !== "boolean") throw memoryErrors.invalid("Whether every round is given a memory is on or off", { key: "common.error.invalid" });
          const before = ports.operations.find(caller, `always:${located.entry.memory_id}`)?.expected_version ?? located.entry.version, meta = givenAlways(located.entry.meta, request.always);
          if (meta === located.entry.meta && located.entry.version === before) throw memoryErrors.conflict("Memory changed since it was read", { key: "workbench.memory.error.memory-changed" });
          const entry = await ports.backend.withCaller(caller).update({ memory_id: located.entry.memory_id, ...ports.operations.formal(caller, located, "always", before), change: { text: located.entry.text, meta } });
          const mark = ports.operations.find(caller, `always:${entry.memory_id}`)!, facts = fromEntryMeta(entry)!;
          await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
          const change = ports.ledger.transaction(() => {
            ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
            ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by, at });
            disableEarlierContentUndo(ports.ledger, entry.memory_id, entry.version);
            return ports.record(caller, { kind: "edited", spaces: facts.spaces, character_id: facts.character_id, memory_kind: facts.kind, memory_id: entry.memory_id, text: entry.text, by, rule: null, reason: null,
              applied_version: entry.version, undo: { action: "restore", version: before } });
          });
          return { memory: ports.scopes.item(caller, { entry, meta: facts }), change: changeView(change) };
        }
        case "update": {
          const text = typeof request.text === "string" ? request.text.trim() : null;
          if (text !== null && !text) throw memoryErrors.invalid("Memory text is empty", { key: "workbench.memory.error.text-required" });
          if (request.kind && !MEMORY_FORMAL_KINDS.includes(request.kind)) throw memoryErrors.invalid("Unsupported memory kind for this write", { key: "workbench.memory.error.kind-invalid" });
          const meta: MemoryMetaRecord = { ...located.meta, ...(request.kind ? { kind: request.kind } : {}), ...(request.applies ? { applies: request.applies } : {}),
            ...(request.expires_at !== undefined ? { expires_at: request.expires_at } : {}), updated_at: at,
            // An account of what happened, told in other words, still rests on the messages it happened in.
            ...(text !== null && !isMatter(located.entry.meta) ? { evidence: evidenceAfter({ text: located.entry.text, evidence: located.meta.evidence }, text, []) } : {}),
            // What an AI noted and the person reworded is theirs from then on: tidying and what an AI learns later leave it alone.
            ...(caller.person && text !== null && text !== located.entry.text && (located.meta.source === "auto" || located.meta.source === "accepted" && isMatter(located.entry.meta)) ? { source: "manual" as const, basis: "explicit" as const, approved_by: { by: "person" as const } } : {}) };
          const entry = await ports.backend.withCaller(caller).update({ memory_id: located.entry.memory_id,
            ...ports.operations.formal(caller, located, "update", baseVersion), change: { text: text ?? located.entry.text, meta: toEntryMeta(meta, keptUntil(located.entry.meta, request.expires_at)) } });
          const mark = ports.operations.find(caller, `update:${entry.memory_id}`)!;
          await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
          const change = ports.ledger.transaction(() => {
            ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
            ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by, at });
            if (!undoing) disableEarlierContentUndo(ports.ledger, entry.memory_id, entry.version);
            return ports.record(caller, { kind: "edited", spaces: meta.spaces, character_id: meta.character_id, memory_kind: meta.kind, expires_at: meta.expires_at, memory_id: entry.memory_id, text: entry.text, by, rule: null, reason: null, applied_version: entry.version,
              undo: undoing ? null : { action: "restore", version: baseVersion } });
          });
          return { memory: ports.scopes.item(caller, { entry, meta: fromEntryMeta(entry)! }), change: changeView(change) };
        }
        case "restore": {
          const sdkHistory = await ports.backend.withCaller(caller).history({ memory_id: located.entry.memory_id, ...optSignal(caller.signal) });
          if (request.version !== undefined && sdkHistory.pruned_through_version !== undefined && request.version <= sdkHistory.pruned_through_version)
            throw memoryErrors.conflict("Memory revision is outside the retention window", { key: "workbench.memory.error.revision-expired" });
          const revision = sdkHistory.revisions.find(one => one.version === request.version);
          if (!revision) throw memoryErrors.not_found("Memory revision not found", { key: "workbench.memory.error.revision-missing" });
          if (!completeRevisionSnapshot(revision)) throw memoryErrors.invalid("Revision lacks a complete snapshot", { key: "workbench.settings-memory.incomplete-history-only-text-can-adopted" });
          // Going back to earlier words never changes who reads them: where it is used stays as it is now, unless that is what is being taken back.
          const retained = undoing ? revision.meta : placedAs(revision.meta, located.entry.meta);
          if (undoing === "classification") assertManagedMemorySession(caller, retained);
          const restored = caller.memory_session && undoing !== "classification" ? { ...retained, classification: located.entry.meta.classification,
            session_ref: located.entry.meta.session_ref, expires_at_ms: located.entry.meta.expires_at_ms } : retained;
          const condition = ports.operations.formal(caller, located, "restore", baseVersion);
          const entry = isDeepStrictEqual(restored, revision.meta)
            ? await ports.backend.withCaller(caller).restore({ memory_id: located.entry.memory_id, ...condition, version: revision.version })
            : await ports.backend.withCaller(caller).update({ memory_id: located.entry.memory_id, ...condition, change: { text: revision.text, origin: revision.origin, meta: restored } });
          const mark = ports.operations.find(caller, `restore:${entry.memory_id}`)!;
          await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
          const change = ports.ledger.transaction(() => {
            ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
            ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "restored", by, at });
            if (!undoing) disableEarlierContentUndo(ports.ledger, entry.memory_id, entry.version);
            const restoredFacts = fromEntryMeta(entry)!;
            return ports.record(caller, { kind: "restored", spaces: entry.meta.applies_when!.spaces!, character_id: restoredFacts.character_id, memory_kind: restoredFacts.kind, expires_at: restoredFacts.expires_at, memory_id: entry.memory_id, text: entry.text, by, rule: null,
              reason: tryUiText("workbench.memory.change.restored", { version: revision.version }) ?? `Restored to version ${revision.version}`,
              applied_version: entry.version, undo: undoing ? null : { action: "restore", version: baseVersion } });
          });
          return { memory: ports.scopes.item(caller, { entry, meta: fromEntryMeta(entry)! }), change: changeView(change) };
        }
        default: throw memoryErrors.invalid("Unsupported memory edit action", { key: "common.error.invalid" });
      }
    },
    /** Only the original Session's accepted classification CAS can recover its ledger projection after detaching. */
    recoverClassification: async (caller: MemoryCaller, request: MemoryChangeRequest): Promise<Located | undefined> => {
      const priorRequest = ports.operations.find(caller, "change-request"), classification = ports.operations.find(caller, `reclassify:${request.memory_id}`);
      const eligible = caller.person && caller.memory_session && request.action === "reclassify" && request.classification?.lifecycle !== "session"
        && priorRequest?.kind === "reclassify" && classification?.kind === "reclassify" && classification.phase !== "closed" && priorRequest.phase !== "closed"
        && priorRequest.memory_id === request.memory_id && classification.memory_id === request.memory_id && Number.isSafeInteger(classification.expected_version)
        && priorRequest.expected_version === classification.expected_version;
      if (eligible) {
        const recovered = (await ports.scopes.located(caller, { anySession: true })).find(one => one.entry.memory_id === request.memory_id
          && one.entry.version === classification!.expected_version! + 1 && !one.entry.meta.session_ref && one.entry.meta.classification?.lifecycle !== "session");
        if (recovered) {
          const sdkHistory = await ports.backend.withCaller(caller).history({ memory_id: request.memory_id, ...optSignal(caller.signal) }).catch(() => undefined);
          const priorMeta = sdkHistory?.revisions.find(one => one.version === classification!.expected_version)?.meta;
          if (priorMeta?.classification?.lifecycle === "session" && priorMeta.session_ref?.id === caller.memory_session!.session.session_id && priorMeta.session_ref.revision === 1)
            return recovered;
        }
      }
      return undefined;
    },
  };
}

/* ---- Erase ---- */

/** Write a copy without the passage and purge the original, its history and every ledger copy of it. */
export function createMemoryErase(ports: {
  backend: MemoryBackendPort; ledger: MemoryLedgerPort; operations: MemoryOperations;
  scopes: MemoryScopeCommandsApi; preferences: MemoryPreferencesApi;
  bindTarget?(target: { spaces: readonly string[] }): void;
  purge(caller: MemoryCaller, target: MemoryPurgeTarget, version: number): Promise<void>;
  /** The copy goes by its own id: what named the original names it from here on (`MemoryConversationsApi.replaced`). */
  replaced(actorId: string, was: string, now: string): void;
  /** `target`: null when the copy is gone too, so that all there is to say is that the original was removed. */
  record(caller: MemoryCaller, target: Located | null, original: MemoryPurgeTarget, forgotten: boolean): MemoryChangeRecord;
}) {
  /** `without`: messages the person forgot elsewhere, whose words the copy no longer rests on. */
  const facts = (original: Located, rewrite: (text: string) => string, without: ReadonlySet<string>): MemoryMetaRecord =>
    ({ ...original.meta, applies: { ...original.meta.applies, ...(original.meta.applies.task === undefined ? {} : { task: rewrite(original.meta.applies.task) }) },
      evidence: original.meta.evidence.filter(({ ref }) => !(ref && typeof ref === "object" && ref.kind === "memory-source" && without.has(ref.id))).map(item => item.text === undefined ? item : { ...item, text: rewrite(item.text) }) });
  /** The copy an earlier erase of this memory saved before it stopped: asked for anew, it is taken instead of a second one. */
  const savedBefore = async (caller: MemoryCaller, original: Located, rewrite: (text: string) => string): Promise<Located | undefined> =>
    (await ports.scopes.located(caller, { deciding: true })).find(item => item.entry.memory_id !== original.entry.memory_id && item.entry.text === rewrite(original.entry.text)
      && item.entry.origin === rewrite(original.entry.origin) && sameSpaces(item.meta.spaces, original.meta.spaces) && item.meta.character_id === original.meta.character_id);
  const createSuccessor = async (caller: MemoryCaller, original: Located, operation_id: string, rewrite: (text: string) => string, without: ReadonlySet<string>): Promise<Located> => {
    const backend = ports.backend.withCaller(caller), kept = facts(original, rewrite, without);
    let entry = await backend.write({ text: rewrite(original.entry.text), origin: rewrite(original.entry.origin), tags: [kept.source, kept.kind],
      meta: toEntryMeta(kept, original.entry.meta), operation_id, ...optSignal(caller.signal) });
    if (entry.version !== 1 && !ports.operations.find(caller, `erase-${kept.state}:${entry.memory_id}`))
      throw memoryErrors.conflict("New memory has a later revision", { key: "workbench.memory.error.memory-changed" });
    if (kept.state !== "active") entry = await backend.disable({ memory_id: entry.memory_id,
      ...ports.operations.formal(caller, { entry }, `erase-${kept.state}`), reason: kept.state_reason ?? "person" });
    const meta = fromEntryMeta(entry);
    if (!meta || meta.state !== kept.state) throw memoryErrors.conflict("New memory state differs from the original decision", { key: "workbench.memory.error.check-result" });
    return { entry, meta };
  };

  const erase = async (caller: MemoryCaller, memory_id: string, check: (source: Located) => void,
    rewrite: (text: string) => string = text => text, finishing = false, without: ReadonlySet<string> = new Set()): Promise<MemoryChangeResult> => {
    const { operations, scopes, preferences, ledger } = ports;
    const unreadable = () => memoryErrors.not_found("Memory missing or unreadable", { key: "workbench.memory.error.not-readable" });
    const located = await scopes.find(caller, memory_id).catch(error => {
      if (isErrorCode(error, "MEMORY_SCOPE_DENIED")) throw unreadable();
      if (!isErrorCode(error, "memory.not_found")) throw error;
      return undefined;
    });
    caller = { ...caller, change: "erase", erase_target: memory_id, purpose: "management" };
    if (located) { assertManagedMemorySession(caller, located.entry.meta); check(located); }
    else if (!operations.find(caller, `change:${memory_id}`)
      || !finishing && !reachedFrom(caller, ledger.changesOf(memory_id)[0]?.spaces)) throw unreadable();
    const source: MemoryPurgeTarget = located ?? operations.purgeRecovery(caller, memory_id, `change:${memory_id}`, "erase");
    if (located) ports.bindTarget?.({ spaces: located.meta.spaces });
    const stamp = located ? operations.begin(caller, `change:${memory_id}`, { kind: "erase",
      memory_id, expected_version: located.entry.version, original_state: located.meta.state, by: memoryActor(caller), ...(caller.work ? { work: workOf(caller)! } : {}) })
      : operations.find(caller, `change:${memory_id}`)!;
    operations.flush();
    if (located && located.entry.version !== stamp.expected_version)
      throw memoryErrors.conflict("Retry does not match the confirmed memory version", { key: "workbench.memory.error.retry-version" });
    const previous = operations.find(caller, "erase-create");
    if (!located && !previous) throw memoryErrors.conflict("Missing creation identity for the destination memory", { key: "common.error.conflict" });
    const copying = previous ?? operations.begin(caller, "erase-create", { kind: "append", asks: true });
    if (copying.kind !== "append" || copying.phase === "closed" && !finishing)
      throw memoryErrors.conflict("Destination operation is closed or inconsistent", { key: "workbench.memory.error.check-result" });
    let destination: Located | undefined;
    const unfinished = (error: unknown): never => {
      if (!destination) throw error;
      if ((error as { details?: { forgetting?: unknown } } | null)?.details?.forgetting === "accepted")
        throw memoryErrors.unavailable("Erased copy saved, original out of use but cleanup pending",
          { key: "workbench.memory.error.erase-cleanup" }, { operation_id: caller.operation_id, erase: "cleanup-pending", original_memory_id: memory_id, memory_id: destination.entry.memory_id });
      throw memoryErrors.unavailable("Erased copy saved, original still present",
        { key: "workbench.memory.error.erase-incomplete" }, { operation_id: caller.operation_id, erase: "incomplete", original_memory_id: memory_id, memory_id: destination.entry.memory_id,
          cause: (error as { code?: unknown } | null)?.code ?? null });
    };
    if (copying.result?.memory_id) {
      const found = (await scopes.located(caller, { deciding: true })).find(item => item.entry.memory_id === copying.result!.memory_id);
      // Only the original is still to go: what the person has done with its copy since is theirs.
      if (!finishing && found?.entry.version !== copying.result.version) throw memoryErrors.conflict("Destination memory changed after the erase", { key: "workbench.memory.error.move-changed" });
      if (found) destination = { ...found, entry: { ...found.entry, version: copying.result.version! } };
    } else {
      if (!located) throw memoryErrors.conflict("Erase has no creation receipt and the source is unavailable", { key: "workbench.memory.error.move-unconfirmed" });
      preferences.assertEnabled(caller.actor_id, located.meta.spaces);
      destination = await savedBefore(caller, located, rewrite) ?? await createSuccessor(caller, located, copying.operation_id, rewrite, without);
      const created = destination;
      try {
        caller.signal?.throwIfAborted();
        ledger.transaction(() => {
          operations.committed(caller, copying, { memory_id: created.entry.memory_id, version: created.entry.version });
          if (!ledger.revisions(created.entry.memory_id).some(one => one.version === created.entry.version))
            ledger.addRevision(created.entry.memory_id, { version: created.entry.version, change: "created", by: memoryActor(caller), at: stamp.at });
          // It says what those messages said: forgetting it later has to keep them from being learned again.
          ledger.addSources(caller.actor_id, created.entry.memory_id, ledger.sources(caller.actor_id, memory_id).filter(one => !without.has(one.event_id)), stamp.at);
          // It takes the original's place on every card.
          for (const card of ledger.filed(caller.actor_id).get(memory_id) ?? []) ledger.file(caller.actor_id, card, created.entry.memory_id, stamp.at);
          ports.replaced(caller.actor_id, memory_id, created.entry.memory_id);
        });
      } catch (error) { unfinished(error); }
    }
    try { await ports.purge(caller, source, stamp.expected_version!); }
    catch (error) { unfinished(error); }
    if (!destination) return { memory: null, change: changeView(ports.record(caller, null, source, without.size > 0)) };
    let change: MemoryChangeRecord;
    try { caller.signal?.throwIfAborted(); change = ports.record(caller, destination, source, without.size > 0); }
    catch (error) {
      throw memoryErrors.unavailable("Erasure completed without a change record",
        { key: "workbench.memory.error.erase-unrecorded" }, { operation_id: caller.operation_id, erase: "done-unrecorded", memory_id: destination.entry.memory_id, cause: (error as { code?: unknown } | null)?.code ?? null });
    }
    return { memory: scopes.item(caller, destination), change: changeView(change) };
  };

  return {
    /** Completes an erase the person already gave the original up for: its copy is saved and stays as it is. */
    again: (caller: MemoryCaller, memory_id: string) => {
      const asked = ports.operations.find(caller, `change:${memory_id}`);
      if (asked?.kind !== "erase") throw memoryErrors.conflict("No matching deletion decision for cleanup", { key: "workbench.memory.error.forget-unknown" });
      return erase({ ...caller, ...(asked.by ? { by: asked.by } : {}), ...(asked.work ? { work: asked.work } : {}) }, memory_id, () => undefined, undefined, true);
    },
    /** Their text stays; what these messages said leaves it, with every earlier version (`careForEditedAccounts`). */
    without: (caller: MemoryCaller, memory_id: string, messages: ReadonlySet<string>) => erase(caller, memory_id, () => undefined, undefined, false, messages),
    erase: (caller: MemoryCaller, request: MemoryChangeRequest) => {
      const passages = [request.passage ?? []].flat().map(one => one.trim());
      if (!passages.length || passages.some(one => !one || one === ERASED_MARK)) throw memoryErrors.invalid("Missing original passage for erasure", { key: "workbench.memory.error.passage-required" });
      return erase(caller, request.memory_id, source => {
        if (passages.some(one => !source.entry.text.includes(one))) throw memoryErrors.invalid("Passage not found in memory", { key: "workbench.memory.error.passage-missing" });
      }, text => withoutPassages(text, passages));
    },
  };
}

/* ---- Duplicate selection & adoption ---- */

interface DuplicateInput {
  text: string; source: MemorySource; basis: MemoryBasis | null; approved_by: MemoryApproval | null;
  evidence: MemoryEvidence[]; retainedMeta?: AgentMemoryMeta; noted?: true; sources?: readonly AgentMemorySourceRef[];
  replaces?: string; spaces: string[]; character_id: string | null; kind: MemoryMetaRecord["kind"]; applies: MemoryMetaRecord["applies"]; expires_at: string | null;
}

/** Duplicate selection and adoption retain one target and decision across delivery and restart. */
export function createMemoryDuplicates(ports: {
  now(): Date; ledger: MemoryLedgerPort; operations: MemoryOperations; scopes: MemoryScopeCommandsApi;
  promotions: MemoryPromotionApi; beforeEffect?: () => void | Promise<void>;
  isForgotten(kind: "memory" | "memory-candidate", id: string): boolean;
  saveFacts(caller: MemoryCaller, located: Located, meta: MemoryMetaRecord, before?: MemoryMetaRecord): Promise<MemoryBackendEntry>;
}) {
  const assertAdoption = (input: DuplicateInput, same: Located, expectedVersion: number): void => {
    const additions = toEntryMeta({ ...same.meta, evidence: input.evidence }, same.entry.meta).evidence ?? [];
    if (same.entry.version === expectedVersion + 1
      && (same.meta.source !== input.source || !isDeepStrictEqual(same.meta.basis, input.basis) || !isDeepStrictEqual(same.meta.approved_by, input.approved_by)
        || additions.length > 0 && !isDeepStrictEqual(same.entry.meta.evidence?.slice(-additions.length), additions)))
      throw memoryErrors.conflict("Adoption facts or added evidence changed", { key: "workbench.memory.error.check-result" });
  };
  const duplicateResult = (caller: MemoryCaller, one: Located, appliesText: string): MemoryWriteResult => {
    if (ports.isForgotten("memory", one.entry.memory_id))
      throw memoryErrors.conflict("Duplicate target was forgotten", { key: "workbench.memory.error.forgotten" });
    const state = memoryDuplicateState(one.meta, ports.now());
    const reason = state === "expired"
      ? tryUiText("workbench.memory.duplicate.expired") ?? "This memory has expired; renew it on the existing entry"
      : state === "disabled"
        ? tryUiText("workbench.memory.duplicate.disabled") ?? "Already saved (currently paused)"
        : tryUiText("workbench.memory.duplicate.active") ?? "Already saved";
    return { outcome: "duplicate", reason, applies_text: appliesText, memory: ports.scopes.item(caller, one), candidate: null, change_id: null };
  };
  const selected = async (caller: MemoryCaller, input: DuplicateInput, same: Located, appliesText: string, key: string, unsaid: string | null): Promise<MemoryWriteResult> => {
    const { operations, ledger } = ports;
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
    const importing = key === "import-duplicate", previous = operations.find(caller, key);
    const adoptKind = importing ? "import-adopt" : `${input.source}-adopt`;
    const skipKind = importing ? "import-skip" : `${input.source}-${unsaid ? "unverified" : "skip"}`;
    const adopting = previous ? previous.kind === adoptKind : EXPLICIT_SOURCES.includes(input.source) && !input.noted && same.meta.source === "auto" && !unsaid && !isExpired(same.meta, ports.now());
    const mark = operations.begin(caller, key, { kind: previous?.kind ?? (adopting ? adoptKind : skipKind),
      memory_id: same.entry.memory_id, expected_version: previous?.expected_version ?? same.entry.version,
      ...(!importing ? { evidence_count: input.evidence.length } : {}) });
    operations.flush();
    if (![skipKind, ...(!unsaid ? [adoptKind] : [])].includes(mark.kind) || !Number.isSafeInteger(mark.expected_version) || mark.expected_version! < 1)
      throw memoryErrors.conflict("Duplicate decision is incomplete or its source changed", { key: "common.error.conflict" });
    if (adopting) assertAdoption(input, same, mark.expected_version!);
    if (mark.phase === "committed") {
      const current = await ports.scopes.find(caller, same.entry.memory_id, { anywhere: true });
      if (mark.result?.outcome !== "duplicate"
        || mark.result.memory_id !== current.entry.memory_id || mark.result.version !== current.entry.version)
        throw memoryErrors.conflict("Duplicate target has a newer version", { key: "workbench.memory.error.memory-changed" });
      if (adopting) assertAdoption(input, current, mark.expected_version!);
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
      return duplicateResult(caller, current, appliesText);
    }
    const facts = operations.find(caller, `facts:${same.entry.memory_id}`);
    if (same.entry.version !== mark.expected_version && !(adopting && facts && same.entry.version === mark.expected_version! + 1))
      throw memoryErrors.conflict("Duplicate target has a newer version", { key: "workbench.memory.error.memory-changed" });
    if (adopting) {
      const before = same.meta, applied = same.entry.version === mark.expected_version! + 1;
      operations.formal(caller, same, "facts", mark.expected_version);
      const entry = await ports.saveFacts(caller, same, { ...before, source: input.source, basis: input.basis,
        approved_by: input.approved_by, evidence: applied ? before.evidence : [...before.evidence, ...input.evidence].slice(-6), updated_at: mark.at }, before);
      if (entry.version !== mark.expected_version! + 1) throw memoryErrors.conflict("Cannot verify the original adoption result", { key: "workbench.memory.error.check-result" });
    }
    const current = await ports.scopes.find(caller, same.entry.memory_id, { anywhere: true });
    if (current.entry.version !== mark.expected_version! + (adopting ? 1 : 0))
      throw memoryErrors.conflict("Adoption target changed before completion", { key: "workbench.memory.error.memory-changed" });
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
    if (ports.isForgotten("memory", current.entry.memory_id))
      throw memoryErrors.conflict("Duplicate target was forgotten", { key: "workbench.memory.error.forgotten" });
    ledger.transaction(() => {
      const result = { outcome: "duplicate" as const, memory_id: current.entry.memory_id, version: current.entry.version };
      if (adopting) disableEarlierContentUndo(ledger, current.entry.memory_id, current.entry.version);
      if (!unsaid) ports.promotions.link(caller.actor_id, current.entry.memory_id, input.sources ?? []);
      operations.committed(caller, mark, result);
      operations.committed(caller, operations.find(caller, "commit")!, result);
      const entrypoint = operations.find(caller, importing ? "import" : "write");
      if (entrypoint) operations.committed(caller, entrypoint, result);
    });
    return duplicateResult(caller, current, appliesText);
  };
  return {
    settle: async (caller: MemoryCaller, input: DuplicateInput, entries: Located[], retrying: boolean, unsaid: string | null, appliesText: string): Promise<MemoryWriteResult | null> => {
      // Kept already only where it is wanted: the same words kept for another project alone are not here.
      const matches = (one: Located) => one.entry.text === input.text && covers(one.meta.spaces, input.spaces) && (!one.meta.character_id || one.meta.character_id === input.character_id)
        && one.meta.kind === input.kind && isDeepStrictEqual(one.meta.applies, input.applies)
        && (one.meta.expires_at === input.expires_at || !input.retainedMeta && isExpired(one.meta, ports.now()))
        && (!input.retainedMeta || isDeepStrictEqual(
          [one.entry.meta.classification, one.entry.meta.session_ref, one.entry.meta.namespace],
          [input.retainedMeta.classification, input.retainedMeta.session_ref, input.retainedMeta.namespace]));
      const importing = input.source === "imported" && ports.operations.find(caller, "import") !== undefined;
      const key = importing ? "import-duplicate" : "duplicate", mark = ports.operations.find(caller, key);
      const same = mark ? entries.find(one => one.entry.memory_id === mark.memory_id)
        : entries.find(one => matches(one) && !isExpired(one.meta, ports.now())) ?? entries.find(matches);
      if (mark && (!same || !matches(same))) throw memoryErrors.conflict("Duplicate target changed or is unavailable", { key: "workbench.settings.this-memory-has-changed-or-is-unavailable-return" });
      if (mark || same && !retrying) return selected(caller, input, same!, appliesText, key, unsaid);
      if (retrying && !ports.operations.find(caller, "append")
        && !(input.replaces && ports.operations.find(caller, `replace:${input.replaces}`))
        && !ports.operations.find(caller, "restatement")
        && !ports.operations.find(caller, "propose") && !ports.operations.find(caller, "candidate-hold"))
        throw memoryErrors.conflict("Original save has no verifiable decision", { key: "workbench.memory.error.check-result" });
      return null;
    },
    /** Pin a formatting-only save to the original memory, even when a retry sees the new text already applied. */
    restatement: async (caller: MemoryCaller, text: string, entries: Located[], allowed: boolean, retrying: boolean) => {
      const prior = ports.operations.find(caller, "restatement");
      const matches = (one: Located) => sameRestatement(one.entry.text, text);
      const target = prior ? entries.find(one => one.entry.memory_id === prior.memory_id)
        : allowed && !retrying ? entries.find(matches) : undefined;
      if (prior && (!allowed || !target || !matches(target))) throw memoryErrors.conflict("Original memory version changed or is unavailable", { key: "workbench.settings.this-memory-has-changed-or-is-unavailable-return" });
      if (!target) return null;
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
      const mark = ports.operations.begin(caller, "restatement", { kind: "restatement",
        memory_id: target.entry.memory_id, expected_version: target.entry.version });
      ports.operations.flush();
      return { target, expectedVersion: mark.expected_version! };
    },
  };
}
