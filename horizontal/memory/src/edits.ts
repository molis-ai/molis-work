import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isDeepStrictEqual } from "node:util";
import { MEMORY_FORMAL_KINDS, type MemoryChangeRequest, type MemoryChangeResult, type MemoryChangeRecord, type MemoryLedgerPort, type MemoryMetaRecord } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryBackendPort } from "./backend.js";
import type { MemoryCaller } from "./service.js";
import { MemoryOperations } from "./operations.js";
import { MemoryScopeCommands, type Located } from "./scope-commands.js";
import { assertManagedMemorySession, completeRevisionSnapshot, correctedMemoryMeta } from "./classification.js";
import { changeView, memoryActor } from "./shapes.js";
import { fromEntryMeta, toEntryMeta } from "./facts.js";
import { disableEarlierContentUndo } from "./places.js";
import { memoryErrors } from "./errors.js";

interface EditPorts {
  backend: MemoryBackendPort; ledger: MemoryLedgerPort; operations: MemoryOperations; scopes: MemoryScopeCommands;
  now(): Date; beforeEffect?(): void | Promise<void>; assertCurrent?(): void;
  record(caller: MemoryCaller, input: Omit<MemoryChangeRecord, "actor_id" | "change_id" | "project_id" | "work" | "at" | "state" | "undoable"> & { project_id?: string | null }): MemoryChangeRecord;
}

/** Explicit formal classification correction uses one canonical CAS and the existing history owner. */
export class MemoryEdits {
  constructor(private readonly ports: EditPorts) {}
  async apply(caller: MemoryCaller, located: Located, request: MemoryChangeRequest, at: string, undoing: boolean | "classification"): Promise<MemoryChangeResult> {
    const { scope, owner, project } = located, by = memoryActor(caller);
    const editing = request.action === "update" || request.action === "restore";
    const original = editing ? this.ports.operations.find(caller, `change:${located.entry.memory_id}`) : undefined;
    if (editing && (!original || !Number.isSafeInteger(original.expected_version) || original.expected_version! < 1))
      throw memoryErrors.conflict("Original edit lacks a confirmed version", { key: "common.error.conflict" });
    const baseVersion = original?.expected_version ?? located.entry.version;
    switch (request.action) {
      case "renew": return this.renew(caller, located, request, at);
      case "reclassify": return this.reclassify(caller, located, request, at);
      case "update": {
        let entry = located.entry;
        const text = typeof request.text === "string" ? request.text.trim() : null;
        if (text !== null && !text) throw memoryErrors.invalid("Memory text is empty", { key: "workbench.memory.error.text-required" });
        if (request.kind && !MEMORY_FORMAL_KINDS.includes(request.kind)) throw memoryErrors.invalid("Unsupported memory kind for this write", { key: "workbench.memory.error.kind-invalid" });
        const meta: MemoryMetaRecord = { ...located.meta, ...(request.kind ? { kind: request.kind } : {}), ...(request.applies ? { applies: request.applies } : {}),
          ...(request.expires_at !== undefined ? { expires_at: request.expires_at } : {}), updated_at: at };
        entry = await this.ports.backend.withCaller(caller).update({ scope, owner, memory_id: entry.memory_id,
          ...this.ports.operations.formal(caller, located, "update", baseVersion), change: { text: text ?? entry.text, meta: toEntryMeta(meta, entry.meta) } });
        const mark = this.ports.operations.find(caller, `update:${entry.memory_id}`)!;
        await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); this.ports.assertCurrent?.();
        const change = this.ports.ledger.transaction(() => {
          this.ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
          this.ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by, at });
          if (!undoing) disableEarlierContentUndo(this.ports.ledger, entry.memory_id, entry.version);
          return this.ports.record(caller, { kind: "edited", scope, owner, project_id: project ?? null, memory_id: entry.memory_id, text: entry.text, by, rule: null, reason: null, applied_version: entry.version,
            undo: undoing ? null : { action: "restore", version: baseVersion } });
        });
        return { memory: this.ports.scopes.item({ scope, owner, project, entry, meta: fromEntryMeta({ ...entry, scope, owner })! }), change: changeView(change) };
      }
      case "restore": {
        const sdkHistory = await this.ports.backend.withCaller(caller).history({
          scope,
          owner,
          memory_id: located.entry.memory_id,
          ...(caller.signal ? { signal: caller.signal } : {}),
        });
        if (request.version !== undefined && sdkHistory.pruned_through_version !== undefined && request.version <= sdkHistory.pruned_through_version) {
          throw memoryErrors.conflict("Memory revision is outside the retention window", { key: "workbench.memory.error.revision-expired" });
        }
        const revision = sdkHistory.revisions.find(one => one.version === request.version);
        if (!revision) throw memoryErrors.not_found("Memory revision not found", { key: "workbench.memory.error.revision-missing" });
        if (!completeRevisionSnapshot(revision)) throw memoryErrors.invalid("Revision lacks a complete snapshot", { key: "workbench.settings-memory.incomplete-history-only-text-can-adopted" });
        const retained = revision.meta;
        if (undoing === "classification") assertManagedMemorySession(caller, retained);
        const restored = caller.memory_session && undoing !== "classification" ? { ...retained, classification: located.entry.meta.classification,
          session_ref: located.entry.meta.session_ref, expires_at_ms: located.entry.meta.expires_at_ms } : retained;
        const condition = this.ports.operations.formal(caller, located, "restore", baseVersion);
        const entry = isDeepStrictEqual(restored, retained)
          ? await this.ports.backend.withCaller(caller).restore({ scope, owner, memory_id: located.entry.memory_id,
            ...condition, version: revision.version })
          : await this.ports.backend.withCaller(caller).update({ scope, owner, memory_id: located.entry.memory_id,
            ...condition, change: { text: revision.text, origin: revision.origin, meta: restored } });
        const mark = this.ports.operations.find(caller, `restore:${entry.memory_id}`)!;
        await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); this.ports.assertCurrent?.();
        const change = this.ports.ledger.transaction(() => {
          this.ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
          this.ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "restored", by, at });
          if (!undoing) disableEarlierContentUndo(this.ports.ledger, entry.memory_id, entry.version);
          return this.ports.record(caller, { kind: "restored", scope, owner, project_id: project ?? null, memory_id: entry.memory_id, text: entry.text, by, rule: null,
            reason: tryUiText("workbench.memory.change.restored", { version: revision.version }) ?? `Restored to version ${revision.version}`,
            applied_version: entry.version,
            undo: undoing ? null : { action: "restore", version: baseVersion } });
        });
        return { memory: this.ports.scopes.item({ scope, owner, project, entry, meta: fromEntryMeta({ ...entry, scope, owner })! }), change: changeView(change) };
      }
      default: throw memoryErrors.invalid("Unsupported memory edit action", { key: "common.error.invalid" });
    }
  }

  private async renew(caller: MemoryCaller, located: Located, _request: MemoryChangeRequest, at: string): Promise<MemoryChangeResult> {
    if (!caller.memory_session && (located.entry.meta.session_ref || located.entry.meta.classification?.lifecycle === "session"))
      throw memoryErrors.invalid("Session renewal requires the original binding", { key: "workbench.memory.error.session-only" });
    const expiry = this.ports.operations.find(caller, "change-request")!.formal_expires_at!;
    if (Date.parse(expiry) <= this.ports.now().getTime()) throw memoryErrors.invalid("Memory expiry must be in the future", { key: "workbench.memory.error.future-expiry" });
    const existingRenew = this.ports.operations.find(caller, `renew:${located.entry.memory_id}`);
    const baseVersion = existingRenew?.expected_version ?? located.entry.version;
    const where = { scope: located.scope, owner: located.owner, memory_id: located.entry.memory_id,
      ...this.ports.operations.condition(caller, `renew:${located.entry.memory_id}`, { kind: "renew", scope: located.scope, owner: located.owner,
        memory_id: located.entry.memory_id, expected_version: baseVersion, formal_expires_at: expiry }) };
    const entry = await this.ports.backend.withCaller(caller).renew({ ...where, expires_at_ms: Date.parse(expiry) });
    const facts = fromEntryMeta({ ...entry, scope: located.scope, owner: located.owner })!;
    const mark = this.ports.operations.find(caller, `renew:${entry.memory_id}`)!;
    await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); this.ports.assertCurrent?.();
    const change = this.ports.ledger.transaction(() => {
      this.ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
      this.ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by: memoryActor(caller), at });
      disableEarlierContentUndo(this.ports.ledger, entry.memory_id, entry.version);
      return this.ports.record(caller, { kind: "edited", scope: located.scope, owner: located.owner, project_id: located.project ?? null, memory_id: entry.memory_id,
        text: entry.text, by: memoryActor(caller), rule: null,
        reason: tryUiText("workbench.memory.change.renewed", { expiry }) ?? `Renewed until ${expiry}`, undo: null });
    });
    return { memory: this.ports.scopes.item({ ...located, entry, meta: facts }), change: changeView(change) };
  }

  /** Only the original Session's accepted classification CAS can recover its ledger projection after detaching. */
  async recoverClassification(caller: MemoryCaller, request: MemoryChangeRequest): Promise<Located | undefined> {
    const priorRequest = this.ports.operations.find(caller, "change-request"), classification = this.ports.operations.find(caller, `reclassify:${request.memory_id}`);
    const recoverClassification = caller.person && caller.memory_session && request.action === "reclassify" && request.classification?.lifecycle !== "session"
      && priorRequest?.kind === "reclassify" && classification?.kind === "reclassify" && classification.phase !== "closed" && priorRequest.phase !== "closed"
      && priorRequest.memory_id === request.memory_id && classification.memory_id === request.memory_id && Number.isSafeInteger(classification.expected_version)
      && priorRequest.expected_version === classification.expected_version && priorRequest.scope === classification.scope && priorRequest.owner === classification.owner;
    if (recoverClassification
      && this.ports.scopes.scopesFor(caller, undefined, true).some(one => one.scope === classification!.scope && one.owner === classification!.owner)) {
      const recovered = (await this.ports.scopes.located(caller, classification!.scope, classification!.owner, true)).find(one => one.entry.memory_id === request.memory_id
        && one.entry.version === classification!.expected_version! + 1 && !one.entry.meta.session_ref && one.entry.meta.classification?.lifecycle !== "session");
      if (recovered) {
        const sdkHistory = await this.ports.backend.withCaller(caller).history({
          scope: classification!.scope,
          owner: classification!.owner,
          memory_id: request.memory_id,
          ...(caller.signal ? { signal: caller.signal } : {}),
        }).catch(() => undefined);
        const priorMeta = sdkHistory?.revisions.find(one => one.version === classification!.expected_version)?.meta;
        if (priorMeta?.classification?.lifecycle === "session" && priorMeta.session_ref?.id === caller.memory_session!.session.session_id
          && priorMeta.session_ref.revision === 1) return recovered; // The original SDK operation still verifies the complete command.
      }
    }
    return undefined;
  }

  private async reclassify(caller: MemoryCaller, located: Located, request: MemoryChangeRequest, at: string): Promise<MemoryChangeResult> {
    if (request.to !== undefined || request.version !== undefined) throw memoryErrors.invalid("Reclassification cannot change scope or revision", { key: "workbench.memory.error.classification-only" });
    const existingReclassify = this.ports.operations.find(caller, `reclassify:${located.entry.memory_id}`);
    const baseVersion = existingReclassify?.expected_version ?? located.entry.version;
    const replay = existingReclassify !== undefined && located.entry.version === baseVersion + 1;
    let meta = correctedMemoryMeta(located.entry.meta, request, replay ? new Date(at) : this.ports.now(), caller);
    let text = located.entry.text;
    if (request.text !== undefined) {
      if (typeof request.text !== "string" || !request.text.trim())
        throw memoryErrors.invalid("Memory text is empty", { key: "workbench.memory.error.text-required" });
      text = request.text.trim();
    }
    if (request.applies !== undefined) {
      const { applies_when: _oldWhen, ...retained } = meta;
      const applies_when = toEntryMeta({ ...located.meta, applies: request.applies }, located.entry.meta).applies_when;
      meta = { ...retained, ...(applies_when ? { applies_when } : {}) };
    }
    const where = { scope: located.scope, owner: located.owner, memory_id: located.entry.memory_id,
      ...this.ports.operations.condition(caller, `reclassify:${located.entry.memory_id}`, { kind: "reclassify", scope: located.scope, owner: located.owner,
        memory_id: located.entry.memory_id, expected_version: baseVersion }) };
    const backend = this.ports.backend.withCaller(caller);
    const entry = request.text === undefined && request.applies === undefined ? await backend.setMeta({ ...where, meta })
      : await backend.update({ ...where, change: { text, meta } });
    const facts = fromEntryMeta({ ...entry, scope: located.scope, owner: located.owner })!;
    const mark = this.ports.operations.find(caller, `reclassify:${entry.memory_id}`)!;
    await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); this.ports.assertCurrent?.();
    const change = this.ports.ledger.transaction(() => {
      this.ports.operations.committed(caller, mark, { memory_id: entry.memory_id, version: entry.version });
      this.ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by: memoryActor(caller), at });
      disableEarlierContentUndo(this.ports.ledger, entry.memory_id, entry.version);
      return this.ports.record(caller, { kind: "edited", scope: located.scope, owner: located.owner, project_id: located.project ?? null, memory_id: entry.memory_id,
        text: entry.text, by: memoryActor(caller), rule: null, reason: null, applied_version: entry.version, undo: { action: "restore", version: where.expected_version } });
    });
    return { memory: this.ports.scopes.item({ ...located, entry, meta: facts }), change: changeView(change) };
  }
}
