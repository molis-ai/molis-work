import { isDeepStrictEqual } from "node:util";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentMemoryMeta, AgentMemorySourceRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_FORMAL_KINDS,
  type MemoryApproval, type MemoryBasis, type MemoryChangeRecord, type MemoryChangeRequest,
  type MemoryChangeResult, type MemoryEvidence, type MemoryLedgerPort, type MemoryMetaRecord,
  type MemoryScope, type MemorySource, type MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { changeView, disableEarlierContentUndo, EXPLICIT_SOURCES, fromEntryMeta, isExpired, memoryActor, toEntryMeta, visibleTo } from "./facts.js";
import type { MemoryPromotionApi } from "./forgetting.js";
import type { MemoryOperations, MemoryPurgeTarget } from "./operations.js";
import { assertManagedMemorySession, completeRevisionSnapshot, correctedMemoryMeta } from "./policy.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import type { Located, MemoryScopeCommandsApi } from "./scope-commands.js";
import { isErrorCode, memoryErrors, optSignal, placeOf, projectOf, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller } from "./support.js";
import { sameRestatement } from "./text.js";

/** What replaces a passage the person had erased: the same everywhere, so it says nothing about what was there. */
export const ERASED_MARK = "••••";

/** The duplicate's existing state is authoritative for the person and for the Agent's receipt. */
export function memoryDuplicateState(item: Pick<MemoryMetaRecord, "expires_at" | "state">, now: Date) {
  return isExpired(item, now) ? "expired" : item.state;
}

/* ---- Single-memory edits (update, restore, renew, reclassify) ---- */

export function createMemoryEdits(ports: {
  backend: MemoryBackendPort; ledger: MemoryLedgerPort; operations: MemoryOperations; scopes: MemoryScopeCommandsApi;
  now(): Date; beforeEffect?(): void | Promise<void>; assertCurrent?(): void;
  record(caller: MemoryCaller, input: Omit<MemoryChangeRecord, "actor_id" | "change_id" | "project_id" | "work" | "at" | "state" | "undoable"> & { project_id?: string | null }): MemoryChangeRecord;
}) {
  const renew = async (caller: MemoryCaller, located: Located, at: string): Promise<MemoryChangeResult> => {
    if (!caller.memory_session && (located.entry.meta.session_ref || located.entry.meta.classification?.lifecycle === "session"))
      throw memoryErrors.invalid("Session renewal requires the original binding", { key: "workbench.memory.error.session-only" });
    const expiry = ports.operations.find(caller, "change-request")!.formal_expires_at!;
    if (Date.parse(expiry) <= ports.now().getTime()) throw memoryErrors.invalid("Memory expiry must be in the future", { key: "workbench.memory.error.future-expiry" });
    const baseVersion = ports.operations.find(caller, `renew:${located.entry.memory_id}`)?.expected_version ?? located.entry.version;
    const where = { scope: located.scope, owner: located.owner, memory_id: located.entry.memory_id,
      ...ports.operations.condition(caller, `renew:${located.entry.memory_id}`, { kind: "renew", scope: located.scope, owner: located.owner,
        memory_id: located.entry.memory_id, expected_version: baseVersion, formal_expires_at: expiry }) };
    const entry = await ports.backend.withCaller(caller).renew({ ...where, expires_at_ms: Date.parse(expiry) });
    const facts = fromEntryMeta({ ...entry, scope: located.scope, owner: located.owner })!;
    const mark = ports.operations.find(caller, `renew:${entry.memory_id}`)!;
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
    const change = ports.ledger.transaction(() => {
      ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
      ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by: memoryActor(caller), at });
      disableEarlierContentUndo(ports.ledger, entry.memory_id, entry.version);
      return ports.record(caller, { kind: "edited", scope: located.scope, owner: located.owner, project_id: located.project ?? null, memory_id: entry.memory_id,
        text: entry.text, by: memoryActor(caller), rule: null, applied_version: entry.version,
        reason: tryUiText("workbench.memory.change.renewed", { expiry }) ?? `Renewed until ${expiry}`, undo: null });
    });
    return { memory: ports.scopes.item({ ...located, entry, meta: facts }), change: changeView(change) };
  };

  const reclassify = async (caller: MemoryCaller, located: Located, request: MemoryChangeRequest, at: string): Promise<MemoryChangeResult> => {
    if (request.to !== undefined || request.version !== undefined) throw memoryErrors.invalid("Reclassification cannot change scope or revision", { key: "workbench.memory.error.classification-only" });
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
    const where = { scope: located.scope, owner: located.owner, memory_id: located.entry.memory_id,
      ...ports.operations.condition(caller, `reclassify:${located.entry.memory_id}`, { kind: "reclassify", scope: located.scope, owner: located.owner,
        memory_id: located.entry.memory_id, expected_version: baseVersion }) };
    const backend = ports.backend.withCaller(caller);
    const entry = request.text === undefined && request.applies === undefined ? await backend.setMeta({ ...where, meta })
      : await backend.update({ ...where, change: { text, meta } });
    const facts = fromEntryMeta({ ...entry, scope: located.scope, owner: located.owner })!;
    const mark = ports.operations.find(caller, `reclassify:${entry.memory_id}`)!;
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
    const change = ports.ledger.transaction(() => {
      ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
      ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by: memoryActor(caller), at });
      disableEarlierContentUndo(ports.ledger, entry.memory_id, entry.version);
      return ports.record(caller, { kind: "edited", scope: located.scope, owner: located.owner, project_id: located.project ?? null, memory_id: entry.memory_id,
        text: entry.text, by: memoryActor(caller), rule: null, reason: null, applied_version: entry.version, undo: { action: "restore", version: where.expected_version } });
    });
    return { memory: ports.scopes.item({ ...located, entry, meta: facts }), change: changeView(change) };
  };

  return {
    apply: async (caller: MemoryCaller, located: Located, request: MemoryChangeRequest, at: string, undoing: boolean | "classification"): Promise<MemoryChangeResult> => {
      const { scope, owner, project } = located, by = memoryActor(caller);
      const editing = request.action === "update" || request.action === "restore";
      const original = editing ? ports.operations.find(caller, `change:${located.entry.memory_id}`) : undefined;
      if (editing && (!original || !Number.isSafeInteger(original.expected_version) || original.expected_version! < 1))
        throw memoryErrors.conflict("Original edit lacks a confirmed version", { key: "common.error.conflict" });
      const baseVersion = original?.expected_version ?? located.entry.version;
      switch (request.action) {
        case "renew": return renew(caller, located, at);
        case "reclassify": return reclassify(caller, located, request, at);
        case "update": {
          const text = typeof request.text === "string" ? request.text.trim() : null;
          if (text !== null && !text) throw memoryErrors.invalid("Memory text is empty", { key: "workbench.memory.error.text-required" });
          if (request.kind && !MEMORY_FORMAL_KINDS.includes(request.kind)) throw memoryErrors.invalid("Unsupported memory kind for this write", { key: "workbench.memory.error.kind-invalid" });
          const meta: MemoryMetaRecord = { ...located.meta, ...(request.kind ? { kind: request.kind } : {}), ...(request.applies ? { applies: request.applies } : {}),
            ...(request.expires_at !== undefined ? { expires_at: request.expires_at } : {}), updated_at: at };
          const entry = await ports.backend.withCaller(caller).update({ scope, owner, memory_id: located.entry.memory_id,
            ...ports.operations.formal(caller, located, "update", baseVersion), change: { text: text ?? located.entry.text, meta: toEntryMeta(meta, located.entry.meta) } });
          const mark = ports.operations.find(caller, `update:${entry.memory_id}`)!;
          await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
          const change = ports.ledger.transaction(() => {
            ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
            ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by, at });
            if (!undoing) disableEarlierContentUndo(ports.ledger, entry.memory_id, entry.version);
            return ports.record(caller, { kind: "edited", scope, owner, project_id: project ?? null, memory_id: entry.memory_id, text: entry.text, by, rule: null, reason: null, applied_version: entry.version,
              undo: undoing ? null : { action: "restore", version: baseVersion } });
          });
          return { memory: ports.scopes.item({ scope, owner, project, entry, meta: fromEntryMeta({ ...entry, scope, owner })! }), change: changeView(change) };
        }
        case "restore": {
          const sdkHistory = await ports.backend.withCaller(caller).history({ scope, owner, memory_id: located.entry.memory_id, ...optSignal(caller.signal) });
          if (request.version !== undefined && sdkHistory.pruned_through_version !== undefined && request.version <= sdkHistory.pruned_through_version)
            throw memoryErrors.conflict("Memory revision is outside the retention window", { key: "workbench.memory.error.revision-expired" });
          const revision = sdkHistory.revisions.find(one => one.version === request.version);
          if (!revision) throw memoryErrors.not_found("Memory revision not found", { key: "workbench.memory.error.revision-missing" });
          if (!completeRevisionSnapshot(revision)) throw memoryErrors.invalid("Revision lacks a complete snapshot", { key: "workbench.settings-memory.incomplete-history-only-text-can-adopted" });
          const retained = revision.meta;
          if (undoing === "classification") assertManagedMemorySession(caller, retained);
          const restored = caller.memory_session && undoing !== "classification" ? { ...retained, classification: located.entry.meta.classification,
            session_ref: located.entry.meta.session_ref, expires_at_ms: located.entry.meta.expires_at_ms } : retained;
          const condition = ports.operations.formal(caller, located, "restore", baseVersion);
          const entry = isDeepStrictEqual(restored, retained)
            ? await ports.backend.withCaller(caller).restore({ scope, owner, memory_id: located.entry.memory_id, ...condition, version: revision.version })
            : await ports.backend.withCaller(caller).update({ scope, owner, memory_id: located.entry.memory_id, ...condition, change: { text: revision.text, origin: revision.origin, meta: restored } });
          const mark = ports.operations.find(caller, `restore:${entry.memory_id}`)!;
          await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
          const change = ports.ledger.transaction(() => {
            ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
            ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "restored", by, at });
            if (!undoing) disableEarlierContentUndo(ports.ledger, entry.memory_id, entry.version);
            return ports.record(caller, { kind: "restored", scope, owner, project_id: project ?? null, memory_id: entry.memory_id, text: entry.text, by, rule: null,
              reason: tryUiText("workbench.memory.change.restored", { version: revision.version }) ?? `Restored to version ${revision.version}`,
              applied_version: entry.version, undo: undoing ? null : { action: "restore", version: baseVersion } });
          });
          return { memory: ports.scopes.item({ scope, owner, project, entry, meta: fromEntryMeta({ ...entry, scope, owner })! }), change: changeView(change) };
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
        && priorRequest.expected_version === classification.expected_version && priorRequest.scope === classification.scope && priorRequest.owner === classification.owner;
      if (eligible && ports.scopes.scopesFor(caller, undefined, true).some(one => one.scope === classification!.scope && one.owner === classification!.owner)) {
        const recovered = (await ports.scopes.located(caller, classification!.scope, classification!.owner, { anySession: true })).find(one => one.entry.memory_id === request.memory_id
          && one.entry.version === classification!.expected_version! + 1 && !one.entry.meta.session_ref && one.entry.meta.classification?.lifecycle !== "session");
        if (recovered) {
          const sdkHistory = await ports.backend.withCaller(caller).history({ scope: classification!.scope, owner: classification!.owner, memory_id: request.memory_id, ...optSignal(caller.signal) }).catch(() => undefined);
          const priorMeta = sdkHistory?.revisions.find(one => one.version === classification!.expected_version)?.meta;
          if (priorMeta?.classification?.lifecycle === "session" && priorMeta.session_ref?.id === caller.memory_session!.session.session_id && priorMeta.session_ref.revision === 1)
            return recovered;
        }
      }
      return undefined;
    },
  };
}

/* ---- Move & erase ---- */

/** Write a successor copy and purge the original, its history and every ledger copy of it. */
export function createMemoryMoves(ports: {
  backend: MemoryBackendPort; ledger: MemoryLedgerPort; operations: MemoryOperations;
  scopes: MemoryScopeCommandsApi; preferences: MemoryPreferencesApi; date(at: string): string;
  bindTarget?(target: { scope: MemoryScope; owner: string; project: string | null }): void;
  purge(caller: MemoryCaller, target: MemoryPurgeTarget, version: number, movedTo: "personal" | "project" | undefined): Promise<void>;
  /** `target`: null when the copy is gone too, so that all there is to say is that the original was removed. */
  record(caller: MemoryCaller, target: Located | null, kind: "move" | "erase", original: MemoryPurgeTarget): MemoryChangeRecord;
}) {
  /** What the copy is to say of itself: where it comes from, and its facts. */
  const successorOf = (original: Located, scope: MemoryScope, at: string, kind: "move" | "erase", rewrite: (text: string) => string) => {
    const date = ports.date(at);
    const origin = kind === "erase" ? rewrite(original.entry.origin)
      : scope === "personal"
        ? tryUiText("workbench.memory.origin.moved-to-personal", { date }) ?? `${date} · Moved from project to personal memory`
        : tryUiText("workbench.memory.origin.moved-to-project", { date }) ?? `${date} · Moved from personal to project memory`;
    const evidence = kind === "move" && scope === "personal" ? original.meta.evidence.filter(item => item.kind === "said") : original.meta.evidence;
    return { origin, moved: { ...original.meta, evidence: evidence.map(item => item.text === undefined ? item : { ...item, text: rewrite(item.text) }) } };
  };
  /** A copy of something switched off is switched off too. */
  const switchOff = (caller: MemoryCaller, original: Located, copy: { scope: MemoryScope; owner: string; entry: MemoryBackendEntry }, kind: "move" | "erase") =>
    ports.backend.withCaller(caller).disable({ scope: copy.scope, owner: copy.owner, memory_id: copy.entry.memory_id,
      ...ports.operations.formal(caller, copy, `${kind}-${original.meta.state}`), reason: original.meta.state_reason ?? "person" });
  /** The copy an earlier move or erase of this memory saved before it stopped: asked for anew, it is taken instead of a second one. */
  const savedBefore = async (caller: MemoryCaller, original: Located, target: { scope: MemoryScope; owner: string }, kind: "move" | "erase", rewrite: (text: string) => string): Promise<Located | undefined> => {
    const copy = (await ports.scopes.located(caller, target.scope, target.owner)).find(item => {
      if (item.entry.memory_id === original.entry.memory_id || item.entry.text !== rewrite(original.entry.text)) return false;
      const { origin, moved } = successorOf(original, target.scope, new Date(item.entry.created_at_ms).toISOString(), kind, rewrite);
      return item.entry.origin === origin && (kind === "erase" || [moved.state, "active"].includes(item.meta.state) && isDeepStrictEqual(item.entry.meta, toEntryMeta(moved, original.entry.meta)));
    });
    if (!copy || original.meta.state === "active" || copy.meta.state !== "active") return copy;
    // It had stopped before the copy was switched off as the original is.
    const entry = await switchOff(caller, original, copy, kind);
    return { ...copy, entry, meta: { ...copy.meta, state: original.meta.state, state_reason: original.meta.state_reason } };
  };
  const createSuccessor = async (caller: MemoryCaller, original: Located, target: { scope: MemoryScope; owner: string; project: string | null },
    at: string, operation_id: string, kind: "move" | "erase", rewrite: (text: string) => string): Promise<Located> => {
    const { scope, owner } = target, backend = ports.backend.withCaller(caller), { origin, moved } = successorOf(original, scope, at, kind, rewrite);
    let entry = await backend.write({ scope, owner, text: rewrite(original.entry.text), origin, tags: [moved.source, moved.kind],
      meta: toEntryMeta(moved, original.entry.meta), operation_id, ...optSignal(caller.signal) });
    if (entry.version !== 1 && !ports.operations.find(caller, `${kind}-${moved.state}:${entry.memory_id}`))
      throw memoryErrors.conflict("New memory has a later revision", { key: "workbench.memory.error.memory-changed" });
    if (moved.state !== "active") entry = await switchOff(caller, original, { scope, owner, entry }, kind);
    const meta = fromEntryMeta({ ...entry, scope, owner });
    if (!meta || meta.state !== moved.state) throw memoryErrors.conflict("New memory state differs from the original decision", { key: "workbench.memory.error.check-result" });
    return { scope, owner, entry, meta, project: target.project };
  };

  const replace = async (caller: MemoryCaller, request: MemoryChangeRequest, kind: "move" | "erase",
    destinationOf: (source: Located | MemoryPurgeTarget) => { scope: MemoryScope; owner: string; project: string | null; moved: boolean },
    rewrite: (text: string) => string = text => text, finishing = false): Promise<MemoryChangeResult> => {
    const { operations, scopes, preferences, ledger } = ports;
    const located = await scopes.find(caller, request.memory_id).catch(error => {
      if (kind === "erase" && isErrorCode(error, "MEMORY_SCOPE_DENIED")) throw memoryErrors.not_found("Memory missing or unreadable", { key: "workbench.memory.error.not-readable" });
      if (!isErrorCode(error, "memory.not_found")) throw error;
      return undefined;
    });
    if (kind === "erase") caller = { ...caller, change: "erase", erase_target: request.memory_id, purpose: "management" };
    if (located) assertManagedMemorySession(caller, located.entry.meta);
    let source: MemoryPurgeTarget;
    if (located) source = located;
    else if (kind === "erase" && !operations.find(caller, `change:${request.memory_id}`))
      throw memoryErrors.not_found("Memory missing or unreadable", { key: "workbench.memory.error.not-readable" });
    else source = operations.purgeRecovery(caller, request.memory_id, `change:${request.memory_id}`, kind, scopes.scopesFor(caller, undefined, true));
    const target = destinationOf(located ?? source), to = target.scope;
    ports.bindTarget?.({ scope: source.scope, owner: source.owner, project: projectOf(source.scope, source.owner, located?.project) });
    const stamp = located ? operations.begin(caller, `change:${request.memory_id}`, { kind, scope: source.scope, owner: source.owner,
      memory_id: request.memory_id, expected_version: located.entry.version, original_state: located.meta.state, by: memoryActor(caller), ...(caller.work ? { work: caller.work } : {}) })
      : operations.find(caller, `change:${request.memory_id}`)!;
    operations.flush();
    if (located && located.entry.version !== stamp.expected_version)
      throw memoryErrors.conflict("Retry does not match the confirmed memory version", { key: "workbench.memory.error.retry-version" });
    const previous = operations.find(caller, `${kind}-create`);
    if (!located && !previous) throw memoryErrors.conflict("Missing creation identity for the destination memory", { key: "common.error.conflict" });
    const move = previous ?? operations.begin(caller, `${kind}-create`, { kind: "append", scope: to, owner: target.owner });
    if (move.kind !== "append" || move.scope !== to || move.owner !== target.owner || move.phase === "closed" && !finishing)
      throw memoryErrors.conflict("Destination operation is closed or inconsistent", { key: "workbench.memory.error.check-result" });
    let destination: Located | undefined;
    const unfinished = (error: unknown): never => {
      if (kind !== "erase" || !destination) throw error;
      if ((error as { details?: { forgetting?: unknown } } | null)?.details?.forgetting === "accepted")
        throw memoryErrors.unavailable("Erased copy saved, original out of use but cleanup pending",
          { key: "workbench.memory.error.erase-cleanup" }, { operation_id: caller.operation_id, erase: "cleanup-pending", original_memory_id: request.memory_id, memory_id: destination.entry.memory_id });
      throw memoryErrors.unavailable("Erased copy saved, original still present",
        { key: "workbench.memory.error.erase-incomplete" }, { operation_id: caller.operation_id, erase: "incomplete", original_memory_id: request.memory_id, memory_id: destination.entry.memory_id,
          cause: (error as { code?: unknown } | null)?.code ?? null });
    };
    if (move.result?.memory_id) {
      const found = (await scopes.located(caller, to, target.owner)).find(item => item.entry.memory_id === move.result!.memory_id);
      // Only the original is still to go: what the person has done with its copy since is theirs.
      if (!finishing && found?.entry.version !== move.result.version) throw memoryErrors.conflict("Destination memory changed after the move", { key: "workbench.memory.error.move-changed" });
      if (found) destination = { ...found, entry: { ...found.entry, version: move.result.version! } };
    } else {
      if (!located) throw memoryErrors.conflict("Move has no creation receipt and the source is unavailable", { key: "workbench.memory.error.move-unconfirmed" });
      preferences.assertEnabled(caller.actor_id, { ...source, project: located.project ?? caller.project_id });
      preferences.assertEnabled(caller.actor_id, target);
      // The same move sent again asks Prologue for its own copy again.
      const saved = kind === "erase" || !previous ? await savedBefore(caller, located, target, kind, rewrite) : undefined;
      destination = saved ?? await createSuccessor(caller, located, target, stamp.at, move.operation_id, kind, rewrite);
      const created = destination;
      try {
        caller.signal?.throwIfAborted();
        ledger.transaction(() => {
          operations.committed(caller, move, { memory_id: created.entry.memory_id, version: created.entry.version });
          if (!ledger.revisions(created.entry.memory_id).some(one => one.version === created.entry.version))
            ledger.addRevision(created.entry.memory_id, { version: created.entry.version, change: "created", by: memoryActor(caller), at: stamp.at });
        });
      } catch (error) { unfinished(error); }
    }
    try { await ports.purge(caller, source, stamp.expected_version!, target.moved ? to as "personal" | "project" : undefined); }
    catch (error) { unfinished(error); }
    if (!destination) return { memory: null, change: changeView(ports.record(caller, null, kind, source)) };
    let change: MemoryChangeRecord;
    try { caller.signal?.throwIfAborted(); change = ports.record(caller, destination, kind, source); }
    catch (error) {
      if (kind !== "erase") throw error;
      throw memoryErrors.unavailable("Erasure completed without a change record",
        { key: "workbench.memory.error.erase-unrecorded" }, { operation_id: caller.operation_id, erase: "done-unrecorded", memory_id: destination.entry.memory_id, cause: (error as { code?: unknown } | null)?.code ?? null });
    }
    return { memory: scopes.item(destination), change: changeView(change) };
  };

  return {
    /** Completes a move or an erase the person already gave the original up for: its copy is saved and stays as it is. */
    again: (caller: MemoryCaller, memory_id: string) => {
      const asked = ports.operations.find(caller, `change:${memory_id}`), kind = asked?.kind;
      if (kind !== "move" && kind !== "erase") throw memoryErrors.conflict("No matching deletion decision for cleanup", { key: "workbench.memory.error.forget-unknown" });
      return replace({ ...caller, ...(asked!.by ? { by: asked!.by } : {}), ...(asked!.work ? { work: asked!.work } : {}) }, { action: kind, memory_id }, kind, () => {
        const copy = ports.operations.find(caller, `${kind}-create`);
        if (!copy) throw memoryErrors.conflict("Missing creation identity for the destination memory", { key: "common.error.conflict" });
        return { scope: copy.scope, owner: copy.owner, project: projectOf(copy.scope, copy.owner, caller.project_id), moved: kind === "move" };
      }, undefined, true);
    },
    change: (caller: MemoryCaller, request: MemoryChangeRequest) => {
      const to = request.to;
      if (to !== "personal" && to !== "project") throw memoryErrors.invalid("Invalid destination for memory move", { key: "workbench.memory.error.move-scope" });
      return replace(caller, request, "move", source => {
        if (source.scope === to) throw memoryErrors.invalid("Memory is already in the target scope",
          { key: to === "project" ? "workbench.memory.error.already-project" : "workbench.memory.error.already-personal" });
        return { ...placeOf(caller, to), moved: true };
      });
    },
    erase: (caller: MemoryCaller, request: MemoryChangeRequest) => {
      const passage = request.passage?.trim() ?? "";
      if (!passage || passage === ERASED_MARK) throw memoryErrors.invalid("Missing original passage for erasure", { key: "workbench.memory.error.passage-required" });
      return replace(caller, request, "erase", source => {
        if ("meta" in source && !source.entry.text.includes(passage)) throw memoryErrors.invalid("Passage not found in memory", { key: "workbench.memory.error.passage-missing" });
        return { scope: source.scope, owner: source.owner, project: projectOf(source.scope, source.owner, "meta" in source ? source.project : null), moved: false };
      }, text => text.split(passage).join(ERASED_MARK));
    },
  };
}

/* ---- Duplicate selection & adoption ---- */

interface DuplicateInput {
  text: string; source: MemorySource; basis: MemoryBasis | null; approved_by: MemoryApproval | null;
  evidence: MemoryEvidence[]; retainedMeta?: AgentMemoryMeta; sources?: readonly AgentMemorySourceRef[];
  replaces?: string; kind: MemoryMetaRecord["kind"]; applies: MemoryMetaRecord["applies"]; expires_at: string | null;
}

/** Duplicate selection and adoption retain one target and decision across delivery and restart. */
export function createMemoryDuplicates(ports: {
  now(): Date; ledger: MemoryLedgerPort; operations: MemoryOperations; scopes: MemoryScopeCommandsApi;
  promotions: MemoryPromotionApi; beforeEffect?: () => void | Promise<void>;
  isForgotten(scope: MemoryScope, owner: string, kind: "memory" | "memory-candidate", id: string): boolean;
  saveFacts(caller: MemoryCaller, located: Located, meta: MemoryMetaRecord, before?: MemoryMetaRecord): Promise<MemoryBackendEntry>;
}) {
  const assertAdoption = (input: DuplicateInput, same: Located, expectedVersion: number): void => {
    const additions = toEntryMeta({ ...same.meta, evidence: input.evidence }, same.entry.meta).evidence ?? [];
    if (same.entry.version === expectedVersion + 1
      && (same.meta.source !== input.source || !isDeepStrictEqual(same.meta.basis, input.basis) || !isDeepStrictEqual(same.meta.approved_by, input.approved_by)
        || additions.length > 0 && !isDeepStrictEqual(same.entry.meta.evidence?.slice(-additions.length), additions)))
      throw memoryErrors.conflict("Adoption facts or added evidence changed", { key: "workbench.memory.error.check-result" });
  };
  const duplicateResult = (one: Located, appliesText: string): MemoryWriteResult => {
    if (ports.isForgotten(one.scope, one.owner, "memory", one.entry.memory_id))
      throw memoryErrors.conflict("Duplicate target was forgotten", { key: "workbench.memory.error.forgotten" });
    const state = memoryDuplicateState(one.meta, ports.now());
    const reason = state === "expired"
      ? tryUiText("workbench.memory.duplicate.expired") ?? "This memory has expired; renew it on the existing entry"
      : state === "disabled"
        ? tryUiText("workbench.memory.duplicate.disabled") ?? "Already saved (currently paused)"
        : tryUiText("workbench.memory.duplicate.active") ?? "Already saved";
    return { outcome: "duplicate", reason, applies_text: appliesText, memory: ports.scopes.item(one), candidate: null, change_id: null };
  };
  const selected = async (caller: MemoryCaller, input: DuplicateInput, same: Located, appliesText: string, key: string, unsaid: string | null): Promise<MemoryWriteResult> => {
    const { operations, ledger } = ports;
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
    const importing = key === "import-duplicate", previous = operations.find(caller, key);
    const adoptKind = importing ? "import-adopt" : `${input.source}-adopt`;
    const skipKind = importing ? "import-skip" : `${input.source}-${unsaid ? "unverified" : "skip"}`;
    const adopting = previous ? previous.kind === adoptKind : EXPLICIT_SOURCES.includes(input.source) && same.meta.source === "auto" && !unsaid && !isExpired(same.meta, ports.now());
    const mark = operations.begin(caller, key, { kind: previous?.kind ?? (adopting ? adoptKind : skipKind),
      scope: same.scope, owner: same.owner, memory_id: same.entry.memory_id, expected_version: previous?.expected_version ?? same.entry.version,
      ...(!importing ? { evidence_count: input.evidence.length } : {}) });
    operations.flush();
    if (![skipKind, ...(!unsaid ? [adoptKind] : [])].includes(mark.kind) || !Number.isSafeInteger(mark.expected_version) || mark.expected_version! < 1)
      throw memoryErrors.conflict("Duplicate decision is incomplete or its source changed", { key: "common.error.conflict" });
    if (adopting) assertAdoption(input, same, mark.expected_version!);
    if (mark.phase === "committed") {
      const current = await ports.scopes.find(caller, same.entry.memory_id);
      if (current.scope !== mark.scope || current.owner !== mark.owner || mark.result?.outcome !== "duplicate"
        || mark.result.memory_id !== current.entry.memory_id || mark.result.version !== current.entry.version)
        throw memoryErrors.conflict("Duplicate target has a newer version", { key: "workbench.memory.error.memory-changed" });
      if (adopting) assertAdoption(input, current, mark.expected_version!);
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
      return duplicateResult(current, appliesText);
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
    const current = await ports.scopes.find(caller, same.entry.memory_id);
    if (current.scope !== mark.scope || current.owner !== mark.owner || current.entry.version !== mark.expected_version! + (adopting ? 1 : 0))
      throw memoryErrors.conflict("Adoption target changed before completion", { key: "workbench.memory.error.memory-changed" });
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
    if (ports.isForgotten(current.scope, current.owner, "memory", current.entry.memory_id))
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
    return duplicateResult(current, appliesText);
  };
  return {
    settle: async (caller: MemoryCaller, input: DuplicateInput, entries: Located[], retrying: boolean, unsaid: string | null, appliesText: string): Promise<MemoryWriteResult | null> => {
      const matches = (one: Located) => one.entry.text === input.text && visibleTo(caller, one.meta)
        && one.meta.kind === input.kind && isDeepStrictEqual(one.meta.applies, input.applies)
        && (one.meta.expires_at === input.expires_at || !input.retainedMeta && isExpired(one.meta, ports.now()))
        && (!input.retainedMeta || isDeepStrictEqual(
          [one.entry.meta.classification, one.entry.meta.session_ref, one.entry.meta.namespace],
          [input.retainedMeta.classification, input.retainedMeta.session_ref, input.retainedMeta.namespace]));
      const importing = input.source === "imported" && ports.operations.find(caller, "import") !== undefined;
      const key = importing ? "import-duplicate" : "duplicate", mark = ports.operations.find(caller, key);
      const same = mark ? entries.find(one => one.entry.memory_id === mark.memory_id && one.scope === mark.scope && one.owner === mark.owner)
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
      const matches = (one: Located) => visibleTo(caller, one.meta) && sameRestatement(one.entry.text, text);
      const target = prior ? entries.find(one => one.entry.memory_id === prior.memory_id && one.scope === prior.scope && one.owner === prior.owner)
        : allowed && !retrying ? entries.find(matches) : undefined;
      if (prior && (!allowed || !target || !matches(target))) throw memoryErrors.conflict("Original memory version changed or is unavailable", { key: "workbench.settings.this-memory-has-changed-or-is-unavailable-return" });
      if (!target) return null;
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
      const mark = ports.operations.begin(caller, "restatement", { kind: "restatement", scope: target.scope, owner: target.owner,
        memory_id: target.entry.memory_id, expected_version: target.entry.version });
      ports.operations.flush();
      return { target, expectedVersion: mark.expected_version! };
    },
  };
}
