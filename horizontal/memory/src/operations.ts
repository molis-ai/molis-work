import { isDeepStrictEqual } from "node:util";
import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import type {
  MemoryActor, MemoryCandidateRecord, MemoryChangeRequest, MemoryDisabledReason, MemoryForgettingDecision, MemoryForgettingSelection,
  MemoryLedgerPort, MemoryOperationsPage, MemoryOperationsQuery, MemoryPendingOperation, MemoryScope, MemorySource,
} from "@molis-ai/molis-work-contracts/services/memory";
import { isErrorCode, memoryErrors, optSignal, type MemoryCaller } from "./support.js";
import { isMemoryClearPlan, isMemorySessionClearPlan, readTask, saveTask, type BatchPlan, type MemorySessionClearPlan, type SessionClearGroup } from "./tasks.js";

/* ---- Operation identities and marks ---- */

export interface OperationIdentity {
  kind: string; scope: MemoryScope; owner: string; memory_id?: string; candidate_id?: string; expected_version?: number;
  original_state?: "active" | "disabled"; original_reason?: MemoryDisabledReason; candidate_expected_version?: number;
  /** Number of evidence additions in a fixed duplicate adoption; never their contents. */
  evidence_count?: number;
  /** An absolute retention decision, not content or a reconstructed command. */
  formal_expires_at?: string | null;
  /** Selected historical revision for a restore decision; never its text or metadata. */
  restore_version?: number;
  /** Identity of an entire normalized import, including items not yet dispatched. */
  input_digest?: string;
  /** Original fixed, body-free selection; pending here never means the independent decision was accepted. */
  session_binding?: NonNullable<MemoryCaller["memory_session"]>;
  forgetting?: Pick<MemoryForgettingSelection, "selection_mode" | "memories" | "candidates" | "source_event_ids">;
  /** Who asked for a move or an erase, and in which work: it may be finished later without them. */
  by?: MemoryActor; work?: MemoryCaller["work"];
  /** The memories the caller named, when `forgetting` also takes the duplicates merged into them. */
  asked?: MemoryForgettingSelection["memories"];
}
export interface OperationMark extends OperationIdentity {
  operation_id: string; at: string; phase: "pending" | "committed" | "closed";
  result?: { memory_id?: string; candidate_id?: string; version?: number; memory_version?: number; outcome?: "duplicate" | "candidate" };
}
export interface MemoryPurgeTarget {
  scope: MemoryScope; owner: string; entry: { memory_id: string; version: number };
  condition?: { expected_version: number; operation_id: string; signal?: AbortSignal };
}

function renewalDeadline(request: MemoryChangeRequest): string {
  if ([request.text, request.kind, request.classification, request.applies, request.to, request.version].some(value => value !== undefined))
    throw memoryErrors.invalid("Renewal can only change the expiry", { key: "workbench.memory.error.renew-only" });
  const value = request.expires_at, millis = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isSafeInteger(millis) || millis < 0 || new Date(millis).toISOString() !== value)
    throw memoryErrors.invalid("Renewal requires a valid UTC expiry", { key: "workbench.settings-memory.choose-valid-expiry-time" });
  return new Date(millis).toISOString();
}

/** A global person may continue only an already accepted original removal, never adopt its Session write binding. */
function globalRemovalContinuation(caller: MemoryCaller, request: MemoryChangeRequest, mark: OperationMark, decisions: readonly MemoryForgettingDecision[]): boolean {
  return caller.person === true && caller.consumer === "ui" && (caller.purpose === undefined || caller.purpose === "management")
    && caller.memory_session === undefined && mark.session_binding !== undefined && request.action === "remove" && mark.kind === "remove"
    && mark.operation_id === `${caller.operation_id}:change-request`
    && decisions.some(one => one.selection_mode === "related" && one.actor_id === caller.actor_id && one.operation_id === caller.operation_id
      && one.scope === mark.scope && one.owner === mark.owner
      && one.memories.some(item => item.memory_id === mark.memory_id && item.version === mark.expected_version));
}

const matchesExactSessionDecision = (group: SessionClearGroup, decision: MemoryForgettingDecision) =>
  decision.selection_mode === "exact-identities" && decision.scope === group.scope && decision.owner === group.owner
  && isDeepStrictEqual(decision.memories, group.memories) && isDeepStrictEqual(decision.candidates, group.candidates) && !decision.source_event_ids.length;

function collectCoveredDecisions(ledger: MemoryLedgerPort, caller: MemoryCaller, wanted: ReadonlyMap<string, MemoryForgettingDecision>,
  visibleSessionPlan: (value: unknown) => value is MemorySessionClearPlan) {
  const exactCovered = new Set<string>(), relatedCovered = new Set<string>();
  for (const kind of wanted.size ? ["scope-clear", "batch", "session-clear"] as const : []) for (const row of ledger.tasks(kind, caller.actor_id)) {
    if (visibleSessionPlan(row.body)) for (const group of row.body.groups) {
      const decision = wanted.get(group.operation_id);
      if (decision && group.scope === decision.scope && group.owner === decision.owner) exactCovered.add(group.operation_id);
    }
    const plan = row.body as { started?: boolean; complete?: boolean; parts?: Array<{ operation_id?: string }>; groups?: Array<{ preview?: { operation_id?: string } }> };
    if (plan?.started && !plan.complete) for (const operation of [
      ...(Array.isArray(plan.parts) ? plan.parts.map(one => one?.operation_id) : []),
      ...(Array.isArray(plan.groups) ? plan.groups.map(one => one?.preview?.operation_id) : []),
    ]) if (operation && wanted.has(operation)) relatedCovered.add(operation);
  }
  return { exactCovered, relatedCovered };
}

export interface MemoryOperations {
  caller(caller: MemoryCaller): MemoryCaller;
  child(caller: MemoryCaller, step: string): MemoryCaller;
  find(caller: MemoryCaller, key: string): OperationMark | undefined;
  /** The change this operation takes back, when it is an undo. */
  undoing(caller: MemoryCaller): string | undefined;
  list(caller: MemoryCaller, query: MemoryOperationsQuery, scopes: readonly { scope: MemoryScope; owner: string }[]): MemoryOperationsPage;
  changeRequest(caller: MemoryCaller, request: MemoryChangeRequest, located?: { scope: MemoryScope; owner: string; version: number }): void;
  begin(caller: MemoryCaller, key: string, identity: OperationIdentity): OperationMark;
  importPackage(caller: MemoryCaller, scope: MemoryScope, owner: string, input_digest: string): void;
  condition(caller: MemoryCaller, key: string, identity: OperationIdentity & { expected_version: number }): { expected_version: number; operation_id: string; signal?: AbortSignal };
  formal(caller: MemoryCaller, located: { scope: MemoryScope; owner: string; entry: { memory_id: string; version: number } }, kind: string, expectedVersion?: number): { expected_version: number; operation_id: string; signal?: AbortSignal };
  purgeRecovery(caller: MemoryCaller, memoryId: string, decisionKey: string, kind: string, scopes: readonly { scope: MemoryScope; owner: string }[], expectedVersion?: number): MemoryPurgeTarget;
  candidate(caller: MemoryCaller, record: { scope: MemoryScope; owner: string; candidate_id: string; version: number }, kind: string): { expected_version: number; operation_id: string; signal?: AbortSignal };
  candidatePurges(caller: MemoryCaller, where: { scope: MemoryScope; owner: string }, current: readonly { candidate_id: string; version: number }[], projected: readonly { candidate_id: string }[]): Array<{ candidate_id: string; expected_version: number; operation_id: string; signal?: AbortSignal }>;
  holdCandidate(caller: MemoryCaller, record: MemoryCandidateRecord | undefined, input: { candidate_id?: string; candidate_version?: number; source: MemorySource; why?: string }, reason: string): MemoryCandidateRecord;
  tombstoneFirst<C extends { expected_version: number; operation_id: string; signal?: AbortSignal }>(caller: MemoryCaller, where: { scope: MemoryScope; owner: string }, id: string, condition: C, tombstone: (at: { expected_version: number; operation_id: string; signal?: AbortSignal }) => Promise<{ version: number }>): Promise<C>;
  tombstoned(actorId: string, operationId: string, id: string): boolean;
  committed(caller: MemoryCaller, mark: OperationMark, result: OperationMark["result"]): void;
}

/** The existing ledger keeps operation identity and receipts, never a proposed body or encoded command. */
export function createMemoryOperations(ledger: MemoryLedgerPort, newId: () => string, now: () => Date): MemoryOperations {
  const ensureCaller = (caller: MemoryCaller): MemoryCaller => {
    caller.signal?.throwIfAborted();
    return caller.operation_id ? caller : { ...caller, operation_id: newId() };
  };
  const find = (caller: MemoryCaller, key: string): OperationMark | undefined =>
    caller.operation_id ? readTask(ledger, "operation", caller.actor_id, `${caller.operation_id}:${key}`) as OperationMark | undefined : undefined;
  const begin = (caller: MemoryCaller, key: string, identity: OperationIdentity): OperationMark => {
    if (!caller.operation_id) throw memoryErrors.invalid("Missing memory operation ID", { key: "common.error.invalid" });
    const operation_id = `${caller.operation_id}:${key}`;
    return ledger.transaction(() => {
      const existing = find(caller, key);
      if (existing) {
        if (existing.phase === "closed") throw memoryErrors.conflict("Memory operation closed by deletion", { key: "workbench.memory.error.operation-closed" });
        for (const name of ["kind", "scope", "owner", "memory_id", "candidate_id", "formal_expires_at", "restore_version", "evidence_count", "input_digest"] as const)
          if (existing[name] !== identity[name]) throw memoryErrors.conflict("Memory operation ID reused for another target or action", { key: "workbench.memory.error.operation-changed" });
        if (!isDeepStrictEqual(existing.session_binding, identity.session_binding)) throw memoryErrors.conflict("Memory operation cannot change its session binding", { key: "workbench.memory.error.session-changed" });
        if (!isDeepStrictEqual(existing.forgetting, identity.forgetting)) throw memoryErrors.conflict("Forgetting operation cannot change its selection", { key: "workbench.memory.error.selection-changed" });
        return existing;
      }
      const mark: OperationMark = { ...identity, operation_id, at: now().toISOString(), phase: "pending" };
      saveTask(ledger, "operation", caller.actor_id, operation_id, mark, mark.at);
      return mark;
    });
  };
  const child = (caller: MemoryCaller, step: string): MemoryCaller => {
    const parent = ensureCaller(caller);
    const key = `${parent.operation_id}:step:${step}`;
    const operation_id = ledger.transaction(() => {
      const saved = readTask(ledger, "operation", parent.actor_id, key);
      if (saved) return saved.operation_id;
      const id = newId();
      saveTask(ledger, "operation", parent.actor_id, key, { parent_operation_id: parent.operation_id!, step, operation_id: id }, now().toISOString());
      return id;
    });
    return { ...parent, operation_id };
  };
  const condition = (caller: MemoryCaller, key: string, identity: OperationIdentity & { expected_version: number }) => {
    const mark = begin(caller, key, identity);
    if (!Number.isSafeInteger(mark.expected_version) || mark.expected_version! < 1) throw memoryErrors.invalid("Missing observed memory version", { key: "common.error.invalid" });
    return { expected_version: mark.expected_version!, operation_id: mark.operation_id, ...optSignal(caller.signal) };
  };
  const committed = (caller: MemoryCaller, mark: OperationMark, result: OperationMark["result"]): void => {
    const current = readTask(ledger, "operation", caller.actor_id, mark.operation_id);
    if (current && "phase" in current && current.phase === "closed") throw memoryErrors.conflict("Memory operation closed by deletion", { key: "workbench.memory.error.operation-closed" });
    saveTask(ledger, "operation", caller.actor_id, mark.operation_id, { ...mark, phase: "committed", result }, mark.at);
  };
  const purgeRecovery = (caller: MemoryCaller, memoryId: string, decisionKey: string, kind: string,
    scopes: readonly { scope: MemoryScope; owner: string }[], expectedVersion?: number): MemoryPurgeTarget => {
    caller.signal?.throwIfAborted();
    const decision = find(caller, decisionKey), purge = find(caller, `purge:${memoryId}`);
    if (!decision || !purge || decision.kind !== kind || purge.kind !== "purge"
      || decision.memory_id !== memoryId || purge.memory_id !== memoryId
      || decision.scope !== purge.scope || decision.owner !== purge.owner
      || !["pending", "committed", "closed"].includes(purge.phase) || !["pending", "committed", "closed"].includes(decision.phase)
      || !Number.isSafeInteger(decision.expected_version) || decision.expected_version! < 1
      || purge.expected_version !== decision.expected_version
      || expectedVersion !== undefined && expectedVersion !== decision.expected_version)
      throw memoryErrors.conflict("No matching deletion decision for cleanup", { key: "workbench.memory.error.forget-unknown" });
    if (!scopes.some(scope => scope.scope === purge.scope && scope.owner === purge.owner))
      throw memoryErrors.scope("Original deletion target is outside the current scope", { key: "workbench.memory.error.operation-scope" });
    return { scope: purge.scope, owner: purge.owner, entry: { memory_id: memoryId, version: purge.expected_version! },
      condition: { expected_version: purge.expected_version!, operation_id: purge.operation_id, ...optSignal(caller.signal) } };
  };

  return {
    caller: ensureCaller,
    child,
    find,
    undoing: caller => {
      const prefix = `${caller.operation_id}:undo:`, [row] = ledger.tasks("operation", caller.actor_id, { after: prefix, limit: 1 });
      return row?.id.startsWith(prefix) ? row.id.slice(prefix.length) : undefined;
    },
    list: (caller, query, scopes) => {
      const limit = query.limit ?? 40;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw memoryErrors.invalid("Invalid memory operation page size", { key: "common.error.invalid" });
      const view = JSON.stringify([query.scope, scopes, caller.memory_session]);
      const cursor = pageCursor(["text", "text", "text"], caller.actor_id, ["memory.operations", caller.project_id, caller.consumer,
        caller.session_id, caller.plugin_id, caller.character?.id, caller.current_scene, caller.purpose]);
      const saved = cursor.decode(query.cursor, () => memoryErrors.invalid("Invalid memory operation cursor", { key: "common.error.invalid" }));
      if (saved && saved[0] !== view) throw memoryErrors.conflict("Memory operation list scope changed", { key: "workbench.memory.error.page-changed" });
      let position = { source: saved?.[1] ?? "batch", after: saved?.[2] ?? "" };
      const decisions = ledger.forgetting.read().decisions;
      const allowed = (scope: MemoryScope, owner: string) => scopes.some(one => one.scope === scope && one.owner === owner);
      const visibleSessionPlan = (value: unknown): value is MemorySessionClearPlan => isMemorySessionClearPlan(value)
        && value.actor_id === caller.actor_id && value.started && value.groups.some(group => allowed(group.scope, group.owner))
        && (!caller.memory_session || isDeepStrictEqual(caller.memory_session, value.binding));
      const items: MemoryPendingOperation[] = [];
      const next = (source: typeof position.source, after: string): MemoryOperationsPage => ({ items, exhausted: false, cursor: cursor.encode(view, source, after) });
      const sources = ["batch", "clear", "session", "facts"] as const;
      for (const source of ["batch", "clear", "session"] as const) {
        if (sources.indexOf(source) < sources.indexOf(position.source as (typeof sources)[number])) continue;
        if (caller.memory_session && source !== "session") { position = { source: "session", after: "" }; continue; }
        const kind = source === "batch" ? "batch" : source === "clear" ? "scope-clear" : "session-clear", remaining = limit - items.length;
        if (!remaining) return next(source, position.after);
        const rows = ledger.tasks(kind, caller.actor_id, { after: position.after, limit: remaining + 1 });
        for (const row of rows.slice(0, remaining)) {
          if (source === "session") {
            const plan = row.body;
            if (!visibleSessionPlan(plan)) continue;
            const claims = plan.groups.map(group => ({ group, decision: decisions.find(one => one.actor_id === caller.actor_id && one.operation_id === group.operation_id) }));
            if (claims.some(({ group, decision }) => decision && !matchesExactSessionDecision(group, decision))) {
              items.push({ kind: "session-clear", operation_id: plan.operation_id, at: row.at, forgetting: "unknown", cleanup: "needs-reconcile" });
              continue;
            }
            if (plan.complete) continue;
            const accepted = claims.filter(({ decision }) => decision !== undefined).length;
            items.push({ kind: "session-clear", operation_id: plan.operation_id, at: row.at, target: plan.binding.target,
              forgetting: accepted === plan.groups.length ? "accepted" : accepted ? "unknown" : "not-accepted", cleanup: "pending" });
            continue;
          }
          const plan = row.body as Partial<Omit<BatchPlan, "scope" | "owner">> & { scope: MemoryScope; owner: string; parts?: Array<{ operation_id?: string }> };
          if (!plan || !allowed(plan.scope, plan.owner) || !plan.started || plan.complete) continue;
          const groups = source === "batch" ? Array.isArray(plan.groups) ? plan.groups.map(group => group?.preview) : undefined : plan.parts;
          const valid = source === "clear" ? isMemoryClearPlan(plan, scopes)
            : typeof plan.complete === "boolean" && Array.isArray(groups) && groups.length > 0 && groups.every(group => typeof group?.operation_id === "string");
          const accepted = valid && Array.isArray(groups) ? groups.filter(group => decisions.some(one => one.actor_id === caller.actor_id && one.operation_id === group?.operation_id)).length : 0;
          items.push({ kind: source === "batch" ? "batch" : "scope-clear", operation_id: row.id, scope: plan.scope, at: row.at,
            ...(source === "batch" && plan.action && plan.selection && plan.groups?.every(group => allowed(group.scope, group.owner))
              ? { action: plan.action, batch: { scope: plan.scope, action: plan.action, items: plan.selection } } : {}),
            forgetting: !valid ? "unknown" : accepted === groups?.length ? "accepted" : accepted ? "unknown" : "not-accepted", cleanup: valid ? "pending" : "needs-reconcile" });
        }
        if (rows.length > remaining) return next(source, rows[remaining - 1]!.id);
        position = { source: source === "batch" ? "clear" : source === "clear" ? "session" : "facts", after: "" };
      }
      const remaining = limit - items.length;
      if (!remaining) return next("facts", "");
      const facts = decisions.filter(one => one.actor_id === caller.actor_id && allowed(one.scope, one.owner)
        && JSON.stringify([one.actor_id, one.operation_id]) > position.after).slice(0, remaining + 1);
      const wanted = new Map(facts.slice(0, remaining).map(one => [one.operation_id, one]));
      const { exactCovered, relatedCovered } = collectCoveredDecisions(ledger, caller, wanted, visibleSessionPlan);
      for (const decision of facts.slice(0, remaining)) {
        if (decision.selection_mode === "exact-identities") {
          if (!exactCovered.has(decision.operation_id) && !caller.memory_session)
            items.push({ kind: "session-clear", operation_id: decision.operation_id, at: decision.accepted_at, forgetting: "accepted", cleanup: "needs-reconcile" });
          continue;
        }
        if (caller.memory_session && !isDeepStrictEqual(find({ ...caller, operation_id: decision.operation_id }, "change-request")?.session_binding, caller.memory_session)) continue;
        if (decision.memories.every(one => ledger.removed(one.memory_id))) continue;
        if (relatedCovered.has(decision.operation_id)) continue;
        const holder = { ...caller, operation_id: decision.operation_id }, request = find(holder, "change-request"), one = decision.memories.find(item => item.memory_id === request?.memory_id);
        let original: Extract<MemoryPendingOperation, { kind: "remove" | "scope-clear" | "batch" }>["request"];
        if (one && request?.kind === "remove" && request.expected_version === one.version && request.scope === decision.scope && request.owner === decision.owner) {
          try {
            purgeRecovery(holder, one.memory_id, `change:${one.memory_id}`, "remove", scopes, one.version);
            original = { action: "remove", memory_id: one.memory_id, expected_version: one.version };
          } catch (error) { if (!isErrorCode(error, "memory.conflict")) throw error; }
        }
        items.push({ kind: "remove", operation_id: decision.operation_id, scope: decision.scope, at: decision.accepted_at,
          forgetting: "accepted", cleanup: original ? "pending" : "needs-reconcile", ...(original ? { request: original } : {}) });
      }
      return facts.length > remaining ? next("facts", JSON.stringify([facts[remaining - 1]!.actor_id, facts[remaining - 1]!.operation_id])) : { items, exhausted: true };
    },
    changeRequest: (caller, request, located) => {
      const expiry = request.action === "renew" ? renewalDeadline(request) : undefined;
      const restore_version = request.action === "restore" ? request.version : undefined;
      if (request.action === "restore" && (!Number.isSafeInteger(restore_version) || restore_version! < 1))
        throw memoryErrors.invalid("Restore requires a revision", { key: "workbench.memory.error.revision-required" });
      const session_binding = request.action === "remove" || request.action === "reclassify" ? caller.memory_session : undefined;
      const existing = find(caller, "change-request");
      if (existing) {
        const sameBinding = isDeepStrictEqual(existing.session_binding, session_binding);
        const globalRemoval = !sameBinding && globalRemovalContinuation(caller, request, existing, ledger.forgetting.read().decisions);
        if (existing.kind !== request.action || existing.memory_id !== request.memory_id || existing.formal_expires_at !== expiry || existing.restore_version !== restore_version || !sameBinding && !globalRemoval
          || located && (existing.scope !== located.scope || existing.owner !== located.owner))
          throw memoryErrors.conflict("Memory operation ID reused for another target or action", { key: "workbench.memory.error.operation-changed" });
        return;
      }
      if (!located) return;
      const original = find(caller, `change:${request.memory_id}`);
      if (request.action === "restore" && original) throw memoryErrors.conflict("Original restore lacks a selected revision", { key: "workbench.memory.error.check-result" });
      begin(caller, "change-request", { kind: request.action, scope: located.scope, owner: located.owner,
        memory_id: request.memory_id, expected_version: original?.expected_version ?? located.version,
        ...(session_binding ? { session_binding: structuredClone(session_binding) } : {}),
        ...(expiry === undefined ? {} : { formal_expires_at: expiry }),
        ...(restore_version === undefined ? {} : { restore_version }) });
    },
    begin,
    importPackage: (caller, scope, owner, input_digest) => {
      ledger.transaction(() => {
        if (!find(caller, "import-package") && find({ ...caller, operation_id: `${caller.operation_id}:import:0` }, "import"))
          throw memoryErrors.conflict("Original import lacks a package fingerprint", { key: "workbench.memory.error.import-unconfirmed" });
        begin(caller, "import-package", { kind: "import-package", scope, owner, input_digest });
      });
    },
    condition,
    formal: (caller, located, kind, expectedVersion) => {
      const result = condition(caller, `${kind}:${located.entry.memory_id}`, { kind, scope: located.scope, owner: located.owner,
        memory_id: located.entry.memory_id, expected_version: expectedVersion ?? located.entry.version });
      if (expectedVersion !== undefined && result.expected_version !== expectedVersion)
        throw memoryErrors.conflict("Retry does not match the confirmed memory version", { key: "workbench.memory.error.retry-version" });
      return result;
    },
    purgeRecovery,
    candidate: (caller, record, kind) => condition(caller, `${kind}:${record.candidate_id}`, { kind, scope: record.scope, owner: record.owner,
      candidate_id: record.candidate_id, expected_version: record.version }),
    candidatePurges: (caller, where, current, projected) => {
      const selected = new Map(current.map(item => [item.candidate_id, item.version]));
      for (const note of projected) {
        const old = find(caller, `candidate-purge:${note.candidate_id}`);
        if (old?.scope === where.scope && old.owner === where.owner && old.candidate_id === note.candidate_id && !selected.has(note.candidate_id))
          selected.set(note.candidate_id, old.expected_version!);
      }
      return [...selected].map(([candidate_id, version]) => ({ candidate_id,
        ...condition(caller, `candidate-purge:${candidate_id}`, { kind: "purge", ...where, candidate_id, expected_version: version }) }));
    },
    holdCandidate: (caller, record, input, reason) => {
      caller.signal?.throwIfAborted();
      const commit = find(caller, "commit");
      if (!record || !commit || record.candidate_id !== input.candidate_id || record.scope !== commit.scope || record.owner !== commit.owner
        || record.state !== "pending" || input.candidate_version !== undefined && record.version !== input.candidate_version)
        throw memoryErrors.conflict("Pending suggestion changed or is out of scope", { key: "workbench.memory.error.suggestion-changed" });
      const mark = begin(caller, "candidate-hold", { kind: `candidate-hold:${input.source}`, scope: record.scope, owner: record.owner,
        candidate_id: record.candidate_id, expected_version: record.version });
      if (mark.expected_version !== record.version) throw memoryErrors.conflict("Pending suggestion has a newer version", { key: "workbench.memory.error.suggestion-changed" });
      if (mark.phase === "committed") {
        if (mark.result?.outcome !== "candidate" || mark.result.candidate_id !== record.candidate_id || mark.result.version !== record.version)
          throw memoryErrors.conflict("Cannot verify the pending suggestion receipt", { key: "workbench.memory.error.check-result" });
        return record;
      }
      const held = { ...record, hold_reason: reason, ...(input.why ? { why: input.why.slice(0, 300) } : {}) };
      ledger.transaction(() => {
        ledger.saveCandidate(held);
        const result = { outcome: "candidate" as const, candidate_id: record.candidate_id, version: record.version };
        committed(caller, mark, result);
        committed(caller, commit, result);
      });
      return held;
    },
    tombstoneFirst: async (caller, where, id, cond, tombstone) => {
      const closed = find(caller, `tombstone:${id}`);
      if (closed?.phase === "closed" && closed.kind === "tombstone" && closed.memory_id === id && closed.scope === where.scope && closed.owner === where.owner)
        return { ...cond, expected_version: closed.result?.version ?? cond.expected_version };
      const mark = begin(caller, `tombstone:${id}`, { kind: "tombstone", ...where, memory_id: id, expected_version: cond.expected_version });
      if (mark.phase === "committed" && mark.result?.version !== undefined) return { ...cond, expected_version: mark.result.version };
      const done = await tombstone({ expected_version: mark.expected_version!, operation_id: mark.operation_id, ...optSignal(cond.signal) });
      committed(caller, mark, { memory_id: id, version: done.version });
      return { ...cond, expected_version: done.version };
    },
    tombstoned: (actorId, operationId, id) =>
      (readTask(ledger, "operation", actorId, `${operationId}:tombstone:${id}`) as OperationMark | undefined)?.phase === "committed",
    committed,
  };
}
