import { isDeepStrictEqual } from "node:util";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMemoryMeta, AgentMemorySourceRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_FORMAL_KINDS, MEMORY_KINDS, memoryAppliesText,
  type MemoryApplies, type MemoryApproval, type MemoryBasis, type MemoryCandidate,
  type MemoryChange, type MemoryChangeKind, type MemoryChangeRecord, type MemoryChangeRequest,
  type MemoryChangeResult, type MemoryEvidence, type MemoryEvidenceInput, type MemoryFormalKind,
  type MemoryKind, type MemoryLedgerPort, type MemoryMetaRecord, type MemoryScope,
  type MemorySignalReport, type MemorySignalResult, type MemorySource, type MemoryUndoPlan,
  type MemoryWriteRequest, type MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MemoryCandidatesApi } from "./candidates.js";
import { readChangeContent, saidReason } from "./change-content.js";
import { candidateView, changeView, disableEarlierContentUndo, EXPLICIT_SOURCES, formatOrigin, fromEntryMeta, isMergedAway, memoryActor, mergedInto, toEntryMeta } from "./facts.js";
import type { MemoryForgettingApi, MemoryPromotionApi } from "./forgetting.js";
import { createMemoryDuplicates, createMemoryEdits, createMemoryMoves } from "./mutations.js";
import { editUndo, type MemoryOperations, type MemoryPurgeTarget } from "./operations.js";
import { assertFormationFacts, assertManagedMemorySession, automaticMemoryHold, MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, memoryGateRuleText, newMemoryClassification, requestedMemoryClassification } from "./policy.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import type { Located, MemoryScopeCommandsApi } from "./scope-commands.js";
import { DO_NOT_REMEMBER, theirMessage, uncheckedReason, unsaidReason } from "./spoken.js";
import { freezeCaller, isErrorCode, memoryErrors, optSignal, placeOf, projectOf, withoutContent, type MemoryBackendCandidate, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller } from "./support.js";
import { looksLikeInstruction } from "./text.js";

/** Interface signals: at least this many, from at least this many different occasions, before a candidate is made. */
export const SIGNAL_THRESHOLD = { count: 3, distinct: 2 } as const;
const REDACTED_PATH = "[path]";
const AUTOMATIC_SOURCES: readonly MemorySource[] = ["auto", "plugin"];
/** An automatic change rests on the evidence its own version keeps; the log only says so. */
const ownEvidence = ({ evidence }: MemoryMetaRecord) => evidence.length ? { trigger_evidence: evidence, content: { evidence: true as const } } : {};

interface MemoryCommitInput {
  scope: MemoryScope; text: string; kind: MemoryFormalKind; applies: MemoryApplies; expires_at: string | null; source: MemorySource; basis: MemoryBasis | null;
  evidence: MemoryEvidence[]; approved_by: MemoryApproval | null; replaces?: string; said?: string; originals?: readonly string[]; why?: string; from?: MemoryCandidate["from"]; origin?: string;
  candidate_id?: string; candidate_version?: number; sources?: readonly AgentMemorySourceRef[];
  classificationMeta?: Pick<AgentMemoryMeta, "classification" | "session_ref">; retainedMeta?: AgentMemoryMeta;
}

export interface MemoryWritesPorts {
  backend: MemoryBackendPort; ledger: MemoryLedgerPort; operations: MemoryOperations;
  scopes: MemoryScopeCommandsApi; preferences: MemoryPreferencesApi; promotions: MemoryPromotionApi;
  forgetting: MemoryForgettingApi; candidates: MemoryCandidatesApi;
  now(): Date; date(at?: string): string;
  beforeEffect?(): void | Promise<void>; assertCurrent?(): void;
  bindChangeTarget?(target: { scope: MemoryScope; owner: string; project: string | null }): void;
  bindEditTargets?(ids: readonly string[], effect?: "local_write" | "destructive"): void;
  projectTitle?(projectId: string): Promise<string | null>;
  isForgotten(scope: MemoryScope, owner: string, kind: "memory" | "memory-candidate", id: string): boolean;
  recordChange(caller: MemoryCaller, input: { kind: MemoryChangeKind; scope: MemoryScope; owner: string; project_id?: string | null; memory_id: string | null; text: string;
    by: MemoryChange["by"]; rule: string | null; policy?: MemoryChange["policy"]; trigger_evidence?: MemoryEvidence[]; reason: string | null; undo: MemoryUndoPlan | null; applied_version?: number;
    content?: MemoryChangeRecord["content"] }): MemoryChangeRecord;
}

/** Write gate, policy promotion, single-memory change/undo, purge, and interface signal intake. */
export function createMemoryWrites(ports: MemoryWritesPorts) {
  const saveFacts = async (caller: MemoryCaller, located: { scope: MemoryScope; owner: string; entry: MemoryBackendEntry }, meta: MemoryMetaRecord, before?: MemoryMetaRecord): Promise<MemoryBackendEntry> => {
    caller = ports.operations.caller(caller);
    if (meta.state === "disabled" && (before?.state ?? (located.entry.disabled ? "disabled" : "active")) !== "disabled") caller = { ...caller, change: "disable" };
    const where = { scope: located.scope, owner: located.owner, memory_id: located.entry.memory_id }, nextMeta = toEntryMeta(meta, located.entry.meta);
    if (!isDeepStrictEqual(nextMeta, located.entry.meta) || ports.operations.find(caller, `facts:${located.entry.memory_id}`))
      located.entry = await ports.backend.withCaller(caller).update({ ...where, ...ports.operations.formal(caller, located, "facts"), change: { text: located.entry.text, meta: nextMeta } });
    const was = before?.state ?? (located.entry.disabled ? "disabled" : "active");
    if (meta.state === "active" && (was !== "active" || ports.operations.find(caller, `resume:${located.entry.memory_id}`)))
      located.entry = await ports.backend.withCaller(caller).resume({ ...where, ...ports.operations.formal(caller, located, "resume") });
    else if (meta.state !== "active" && (was !== meta.state || before?.state_reason !== meta.state_reason || ports.operations.find(caller, `${meta.state}:${located.entry.memory_id}`)))
      located.entry = await ports.backend.withCaller(caller).disable({ ...where, ...ports.operations.formal(caller, located, meta.state), reason: meta.state_reason ?? "person" });
    return located.entry;
  };

  const purge = async <T = void>(caller: MemoryCaller, located: MemoryPurgeTarget, expectedVersion: number, afterForget?: () => T, movedTo?: "personal" | "project"): Promise<T | undefined> => {
    caller = ports.operations.caller(caller);
    const where = { scope: located.scope, owner: located.owner };
    const condition = located.condition ?? ports.operations.formal(caller, located, "purge", expectedVersion);
    ports.bindChangeTarget?.({ ...where, project: projectOf(where.scope, where.owner, caller.project_id) });
    let accepted = false;
    try {
      await ports.forgetting.prepare(caller, where, [{ memory_id: located.entry.memory_id, version: expectedVersion }]);
      accepted = true;
      // Another clear may have removed it for good since this deletion stopped; what is left is only its record.
      if (!ports.ledger.removed(located.entry.memory_id)) {
        const backend = ports.backend.withCaller(caller);
        const removal = await ports.operations.tombstoneFirst(caller, where, located.entry.memory_id, condition,
          at => backend.tombstone({ ...where, memory_id: located.entry.memory_id, ...at }));
        await backend.remove({ ...where, memory_id: located.entry.memory_id, ...removal });
      }
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
      return ports.ledger.transaction(() => {
        ports.ledger.forget(located.entry.memory_id, "related", movedTo ? { moved_to: movedTo } : undefined);
        return afterForget?.();
      });
    } catch (error) { return ports.forgetting.failed(caller, error, accepted); }
  };
  /** Everything a deletion takes away and the one line saying it happened are committed together. */
  const removed = (caller: MemoryCaller, target: MemoryPurgeTarget, version: number, by: MemoryChange["by"], project_id: string | null) =>
    purge(caller, target, version, () => ports.recordChange(caller, { kind: "removed", scope: target.scope, owner: target.owner, project_id,
      memory_id: target.entry.memory_id, text: "", by, rule: null, reason: null, undo: null }));

  const edits = createMemoryEdits({ backend: ports.backend, ledger: ports.ledger, operations: ports.operations, scopes: ports.scopes,
    now: ports.now, beforeEffect: ports.beforeEffect, assertCurrent: ports.assertCurrent, record: ports.recordChange });
  const duplicates = createMemoryDuplicates({ now: ports.now, ledger: ports.ledger, operations: ports.operations, scopes: ports.scopes,
    promotions: ports.promotions, beforeEffect: ports.beforeEffect, isForgotten: ports.isForgotten, saveFacts });
  const moves = createMemoryMoves({ backend: ports.backend, ledger: ports.ledger, operations: ports.operations, scopes: ports.scopes,
    preferences: ports.preferences, date: ports.date, bindTarget: ports.bindChangeTarget,
    purge: (caller, target, version, movedTo) => purge(caller, target, version, undefined, movedTo),
    record: (caller, target, kind, original) => !target ? ports.recordChange(caller, { kind: "removed", scope: original.scope, owner: original.owner,
      project_id: original.scope === "character" ? caller.project_id : null, memory_id: original.entry.memory_id, text: "", by: memoryActor(caller), rule: null, reason: null, undo: null })
      : ports.recordChange(caller, { kind: kind === "move" ? "moved" : "edited", scope: target.scope, owner: target.owner,
      project_id: target.project ?? null, memory_id: target.entry.memory_id, text: target.entry.text, applied_version: target.entry.version,
      by: kind === "move" ? "person" : memoryActor(caller), rule: null,
      reason: kind === "erase"
        ? tryUiText("workbench.memory.change.erased") ?? "Removed a sensitive part; the original memory and its history were cleared"
        : target.scope === "personal"
          ? tryUiText("workbench.memory.change.moved-to-personal") ?? "Moved to personal memory"
          : tryUiText("workbench.memory.change.moved-to-project") ?? "Moved to project memory", undo: null }) });

  const carriesVendorKey = async (caller: MemoryCaller, texts: readonly unknown[]): Promise<boolean> =>
    (await Promise.all(texts.map(one => typeof one === "string" && one !== "" ? ports.backend.withCaller(caller).screen?.(one) : undefined))).some(one => one?.vendor_key);

  const policyCandidate = async (caller: MemoryCaller, candidateId: string | undefined, where: { scope: MemoryScope; owner: string },
    step: "promote" | "policy-settle"): Promise<MemoryBackendCandidate | undefined> => {
    const existing = (await ports.backend.withCaller(caller).candidates.list(where.scope, where.owner)).find(item => item.candidate_id === candidateId);
    if (!existing && !(candidateId && ports.operations.find(caller, `${step}:${candidateId}`)))
      throw memoryErrors.not_found("Original suggestion is unavailable", { key: "workbench.memory.error.suggestion-missing" });
    return existing;
  };

  const promotedEarlier = async (caller: MemoryCaller, scope: MemoryScope, owner: string, memoryId: string, expectedVersion: number): Promise<MemoryBackendEntry> => {
    const entry = (await ports.backend.withCaller(caller).list(scope, owner)).find(item => item.memory_id === memoryId);
    if (!entry || entry.version !== expectedVersion + 1 || entry.meta.approved_by?.by !== "policy")
      throw memoryErrors.conflict("Automatic promotion result changed", { key: "workbench.memory.error.check-result" });
    return entry;
  };

  const settleByPolicy = async (caller: MemoryCaller, input: { candidate_id?: string; candidate_version?: number; policy: { policy: string; version: number } },
    where: { scope: MemoryScope; owner: string }, entry: MemoryBackendEntry, text: string, meta: MemoryMetaRecord) => {
    const candidate = await policyCandidate(caller, input.candidate_id, where, "policy-settle"), candidate_id = input.candidate_id!;
    if (candidate?.replacement && candidate.replacement.memory_id !== entry.memory_id)
      throw memoryErrors.conflict("Suggestion replacement target changed", { key: "workbench.memory.error.operation-changed" });
    const mark = ports.operations.begin(caller, `policy-settle:${candidate_id}`, { kind: "settleInto", asks: true, ...where,
      candidate_id, memory_id: entry.memory_id, expected_version: candidate?.replacement?.expected_version ?? entry.version,
      candidate_expected_version: input.candidate_version ?? candidate?.version ?? 0 });
    const updated = await ports.backend.withCaller(caller).candidates.settleInto({ ...where, candidate_id,
      candidate_expected_version: mark.candidate_expected_version!, operation_id: mark.operation_id, ...optSignal(caller.signal),
      target: { memory_id: entry.memory_id, expected_version: mark.expected_version!, change: { text, meta: toEntryMeta(meta, entry.meta) } },
      by: { by: "policy", policy: input.policy.policy, version: input.policy.version } });
    return { entry: updated, operation_id: mark.operation_id, candidate_id, before_version: mark.expected_version! };
  };

  const commitApproved = async (caller: MemoryCaller, input: MemoryCommitInput, prepared: {
    where: ReturnType<typeof placeOf>; text: string; at: string; appliesText: string; target: Located | null;
    commitMark: ReturnType<MemoryOperations["begin"]>; restatedVersion?: number;
  }): Promise<MemoryWriteResult> => {
    const { where, text, at, appliesText, target, commitMark } = prepared;
    const automatic = input.source === "auto" || input.source === "plugin", requiresPromotion = input.source === "auto";
    const by = requiresPromotion ? "policy" : memoryActor(caller), personalWrite = input.source === "said" || input.source === "manual";
    const policy = input.approved_by?.by === "policy" ? input.approved_by : { by: "policy" as const, policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION };
    const rule = input.source === "plugin"
      ? tryUiText("workbench.memory.rule.plugin", { plugin: caller.plugin_id ?? "?" }) ?? `Saved by plugin "${caller.plugin_id ?? "?"}"`
      : memoryGateRuleText();
    if (where.scope === "character" && caller.character) ports.ledger.noteOwner({ scope: "character", owner: where.owner, project_id: where.project, title: caller.character.title, subject: caller.character.id });
    if (target) {
      if (caller.person) ports.bindEditTargets?.([target.entry.memory_id]);
      const replacement = ports.operations.formal(caller, target, "replace", prepared.restatedVersion), before = replacement.expected_version;
      const meta: MemoryMetaRecord = { ...target.meta, kind: input.kind, applies: input.applies, source: input.source, basis: input.basis, approved_by: input.approved_by,
        evidence: [...new Map([...target.meta.evidence, ...input.evidence].map(item => [JSON.stringify(item), item])).values()].slice(-6), expires_at: input.expires_at ?? target.meta.expires_at, updated_at: at };
      const settled = requiresPromotion ? await settleByPolicy(caller, { ...input, policy }, where, target.entry, text, meta) : undefined;
      const updated = settled?.entry ?? await ports.backend.withCaller(caller).update({ scope: input.scope, owner: where.owner, memory_id: target.entry.memory_id,
        ...replacement, change: { text, meta: toEntryMeta(meta, target.entry.meta) } });
      if (settled) {
        const recorded = ports.ledger.transaction(() => {
          const change = ports.promotions.recordPromoted(caller, { operation_id: settled.operation_id, candidate_id: settled.candidate_id, scope: input.scope, owner: where.owner, entry: updated, before_version: settled.before_version, policy, at });
          ports.operations.committed(caller, commitMark, { memory_id: updated.memory_id, version: updated.version });
          if (input.candidate_id) ports.candidates.markKept(caller.actor_id, input.candidate_id, updated.memory_id);
          return change;
        });
        return { outcome: "replaced", reason: tryUiText("workbench.memory.write.auto-replaced") ?? "Automatic replacement recorded; you can undo it", applies_text: appliesText, candidate: null, change_id: recorded.change_id,
          memory: ports.scopes.item({ scope: input.scope, owner: where.owner, project: where.project, entry: updated, meta }) };
      }
      const change = ports.ledger.transaction(() => {
        ports.operations.committed(caller, commitMark, { memory_id: updated.memory_id, version: updated.version });
        ports.promotions.link(caller.actor_id, updated.memory_id, input.sources ?? []);
        ports.ledger.addRevision(updated.memory_id, { version: updated.version, change: "replaced", by, at });
        if (!automatic) disableEarlierContentUndo(ports.ledger, updated.memory_id, updated.version);
        return ports.recordChange(caller, { kind: automatic ? "auto_replaced" : "replaced", scope: input.scope, owner: where.owner, project_id: where.project, memory_id: updated.memory_id, text,
          applied_version: updated.version, by, rule: automatic ? rule : null,
          ...(automatic ? { policy: { policy: policy.policy, version: policy.version }, ...ownEvidence(meta) } : {}),
          reason: null, undo: automatic || personalWrite ? { action: "restore", version: before } : null });
      });
      return { outcome: "replaced",
        reason: personalWrite
          ? tryUiText("workbench.memory.write.replaced-undo") ?? "Replaced the previous memory; the older version stays in history and you can undo it"
          : tryUiText("workbench.memory.write.replaced") ?? "Replaced the previous memory; the older version stays in history",
        applies_text: appliesText, memory: ports.scopes.item({ scope: input.scope, owner: where.owner, project: where.project, entry: updated, meta }), candidate: null, change_id: change.change_id };
    }
    const origin = input.origin ?? formatOrigin(caller, input.scope, input.source, ports.date(at), { said: input.said, why: input.why });
    const facts = { kind: input.kind, source: input.source, basis: input.basis, evidence: input.evidence.slice(-6), applies: input.applies, expires_at: input.expires_at,
      approved_by: input.approved_by, plugin_id: input.retainedMeta?.namespace ?? (caller.consumer === "plugin" ? caller.plugin_id ?? null : null) };
    const creation = ports.operations.begin(caller, "append", { kind: "append", asks: true, scope: input.scope, owner: where.owner });
    const candidate = requiresPromotion ? await policyCandidate(caller, input.candidate_id, where, "promote") : undefined;
    const promoting = requiresPromotion ? input.candidate_id! : undefined;
    const condition = promoting ? ports.operations.condition(caller, `promote:${promoting}`, { kind: "promote", scope: input.scope, owner: where.owner,
      candidate_id: promoting, expected_version: input.candidate_version ?? candidate?.version ?? 0 }) : undefined;
    const entry = promoting && !candidate ? await promotedEarlier(caller, input.scope, where.owner, promoting, condition!.expected_version)
      : promoting
        ? await ports.backend.withCaller(caller).candidates.promote({ scope: input.scope, owner: where.owner, candidate_id: promoting, ...condition!, policy: policy.policy, version: policy.version, origin, meta: toEntryMeta(facts, candidate?.meta) })
        : await ports.backend.withCaller(caller).write({ scope: input.scope, owner: where.owner, text, origin, tags: [input.source, input.kind], meta: toEntryMeta(facts, input.retainedMeta ?? input.classificationMeta),
          operation_id: creation.operation_id, ...optSignal(caller.signal) });
    if (entry.version !== (condition ? condition.expected_version + 1 : 1) && !creation.result)
      throw memoryErrors.conflict("A later version superseded the original create result", { key: "workbench.memory.error.check-result" });
    const meta = fromEntryMeta({ ...entry, scope: input.scope, owner: where.owner });
    if (!meta) throw memoryErrors.conflict("Cannot verify committed memory facts", { key: "workbench.memory.error.check-result" });
    if (condition) {
      const change = ports.ledger.transaction(() => {
        const recorded = ports.promotions.recordPromoted(caller, { operation_id: condition.operation_id, candidate_id: promoting!, scope: input.scope, owner: where.owner, entry, policy, at });
        ports.operations.committed(caller, creation, { memory_id: entry.memory_id, version: entry.version });
        ports.operations.committed(caller, commitMark, { memory_id: entry.memory_id, version: entry.version });
        if (input.candidate_id) ports.candidates.markKept(caller.actor_id, input.candidate_id, entry.memory_id);
        return recorded;
      });
      return { outcome: "written", reason: tryUiText("workbench.memory.write.auto-kept", { rule: memoryGateRuleText() }) ?? `Automatically saved (${memoryGateRuleText()}); you can undo it`, applies_text: appliesText,
        memory: ports.scopes.item({ scope: input.scope, owner: where.owner, project: where.project, entry, meta }), candidate: null, change_id: change.change_id };
    }
    const kind: MemoryChangeKind = automatic ? "auto_kept" : input.source === "accepted" ? "accepted" : input.source === "imported" ? "imported" : "kept";
    const change = ports.ledger.transaction(() => {
      ports.operations.committed(caller, creation, { memory_id: entry.memory_id, version: creation.result?.version ?? entry.version });
      ports.operations.committed(caller, commitMark, { memory_id: entry.memory_id, version: creation.result?.version ?? entry.version });
      ports.promotions.link(caller.actor_id, entry.memory_id, input.sources ?? []);
      if (entry.version === 1) ports.ledger.addRevision(entry.memory_id, { version: 1, change: "created", by, at });
      if (automatic && input.candidate_id) ports.candidates.markKept(caller.actor_id, input.candidate_id, entry.memory_id);
      return ports.recordChange(caller, { kind, scope: input.scope, owner: where.owner, project_id: where.project, memory_id: entry.memory_id, text,
        applied_version: creation.result?.version ?? entry.version, by, rule: automatic ? rule : null,
        ...(automatic ? { policy: { policy: policy.policy, version: policy.version }, ...ownEvidence(meta) } : {}),
        ...(input.said ? { reason: saidReason(input.said), content: { reason: "said" as const } } : { reason: null }),
        undo: automatic || personalWrite ? { action: "remove" } : null });
    });
    return { outcome: "written",
      reason: automatic
        ? input.source === "plugin"
          ? tryUiText("workbench.memory.write.rule-undo", { rule }) ?? `${rule}; you can undo it`
          : tryUiText("workbench.memory.write.auto-kept", { rule }) ?? `Automatically saved (${rule}); you can undo it`
        : personalWrite ? tryUiText("workbench.memory.write.kept-undo") ?? "Saved; you can undo it"
          : tryUiText("workbench.memory.write.kept") ?? "Saved",
      applies_text: appliesText, memory: ports.scopes.item({ scope: input.scope, owner: where.owner, project: where.project, entry, meta }), candidate: null, change_id: change.change_id };
  };

  const commit = async (caller: MemoryCaller, input: MemoryCommitInput): Promise<MemoryWriteResult> => {
    caller = ports.operations.caller(caller);
    const where = placeOf(caller, input.scope), projectId = where.project;
    if (input.sources && !ports.promotions.sourceAllowed(caller.actor_id, input.scope, where.owner, input.sources))
      throw memoryErrors.forbidden("Forgotten source cannot form a new memory", { key: "workbench.memory.error.source-forgotten" });
    const retrying = ports.operations.find(caller, "commit") !== undefined;
    const commitMark = ports.operations.begin(caller, "commit", { kind: "commit", scope: input.scope, owner: where.owner, ...(input.replaces ? { memory_id: input.replaces } : {}) });
    // Sent again after it stopped or was refused, this save never decides anew: what it would meet may have changed since.
    ports.operations.flush();
    ports.preferences.assertEnabled(caller.actor_id, where);
    const projectName = projectId ? await ports.projectTitle?.(projectId).catch(() => null) ?? null : null;
    const appliesText = memoryAppliesText(input.scope, input.applies, projectName, null, tryUiText);
    const refused = (reason: string): MemoryWriteResult => ({ outcome: "refused", reason, applies_text: appliesText, memory: null, candidate: null, change_id: null });
    const claims = !!input.said && !caller.person, spoken = claims ? theirMessage(input.text, input.originals ?? []) : null, text = spoken ?? input.text.trim();
    const unsaid = claims && spoken === null ? (input.originals ? unsaidReason() : uncheckedReason()) : null;
    if (!text) throw memoryErrors.invalid("Memory text is empty", { key: "workbench.memory.error.text-required" });
    if (spoken !== null && DO_NOT_REMEMBER.test(spoken))
      return refused(tryUiText("workbench.memory.refused.do-not-remember") ?? "You asked not to remember this message, so nothing was saved or suggested");
    const formationKind = MEMORY_KINDS.find(kind => kind === input.kind);
    if (!MEMORY_FORMAL_KINDS.includes(input.kind) || (!formationKind && (!caller.person || !input.retainedMeta)))
      throw memoryErrors.invalid("Unsupported memory kind for this write", { key: "workbench.memory.error.kind-invalid" });
    if (!caller.person && !ports.preferences.formAllowed(caller.actor_id, where))
      return refused(tryUiText("workbench.memory.refused.form-off") ?? "Saving memories is turned off, so this was not saved or suggested");
    const screened = await ports.backend.withCaller(caller).screen?.(text) ?? null;
    const screenedSaid = input.said ? await ports.backend.withCaller(caller).screen?.(input.said) ?? null : null;
    const storedKey = await carriesVendorKey(caller, [input.origin, input.applies.task, ...input.evidence.map(item => item.text)]);
    if (screened?.vendor_key || screenedSaid?.vendor_key || storedKey)
      return refused(tryUiText("workbench.memory.refused.vendor-key") ?? "This content matches a secret key or token format and was not saved to memory");
    if (caller.consumer === "plugin" && !caller.plugin_id) throw memoryErrors.forbidden("Plugin memory write lacks a verified plugin identity", { key: "common.error.forbidden" });
    const entries = await ports.scopes.located(caller, input.scope, where.owner);
    ports.preferences.assertEnabled(caller.actor_id, where);
    const prefs = ports.scopes.prefsAt(caller.actor_id, where);
    if (!caller.person && !ports.preferences.formAllowed(caller.actor_id, where))
      return refused(tryUiText("workbench.memory.refused.form-off") ?? "Saving memories is turned off, so this was not saved or suggested");
    const namedTarget = input.replaces ? entries.find(located => located.entry.memory_id === input.replaces) ?? null : null;
    if (namedTarget && input.source === "plugin" && namedTarget.meta.plugin_id !== caller.plugin_id)
      throw memoryErrors.forbidden("Plugin cannot replace a memory it did not save", { key: "workbench.memory.error.plugin-replace" });
    if (spoken !== null) input = { ...input, said: spoken, evidence: input.evidence.map(item => item.kind === "said" ? { ...item, text: spoken } : item) };
    const hold = caller.person ? null : screened?.hold || screenedSaid?.hold || looksLikeInstruction(text) || (input.said ? looksLikeInstruction(input.said) : null)
      ? tryUiText("workbench.memory.hold.instruction-like") ?? "This text looks like instructions for AI (for example, ignoring rules or skipping confirmations), so it cannot be saved automatically and needs your review"
      : screened && screened.redacted.split(REDACTED_PATH).length > text.split(REDACTED_PATH).length
        ? tryUiText("workbench.memory.hold.local-path") ?? "This text contains a local file path or similar detail; please review before saving"
        : unsaid;
    const duplicate = await duplicates.settle(caller, { ...input, text }, entries, retrying, unsaid, appliesText);
    if (duplicate) return duplicate;
    if (input.replaces && !namedTarget) throw memoryErrors.not_found("Replacement target not found in this scope", { key: "workbench.memory.error.not-found" });
    const canRestate = !input.replaces && !hold && (input.source === "manual" || input.source === "said" && spoken !== null);
    const restated = await duplicates.restatement(caller, text, entries.filter(one =>
      one.meta.kind === input.kind && one.meta.expires_at === input.expires_at && isDeepStrictEqual(one.meta.applies, input.applies)), canRestate, retrying);
    const target = restated?.target ?? namedTarget;
    const asCandidate = async (why: string, basis: MemoryBasis | null = input.basis): Promise<MemoryWriteResult> => {
      if (!formationKind) return refused(tryUiText("workbench.memory.refused.extended-class-candidate") ?? "Extended categories cannot automatically form suggestions");
      if (basis === null) return refused(tryUiText("workbench.memory.refused.unknown-basis") ?? "The original basis is unknown, so a new suggestion basis cannot be generated");
      const live = new Map<string, MemoryBackendCandidate>();
      const waiting = input.candidate_id ? (await ports.candidates.records(caller, input.scope, where.owner, live)).find(item => item.candidate_id === input.candidate_id && live.has(item.candidate_id)) : undefined;
      await ports.beforeEffect?.();
      if (input.candidate_id || ports.operations.find(caller, "candidate-hold")) {
        const held = ports.operations.holdCandidate(caller, waiting, input, why);
        return { outcome: "candidate", reason: held.hold_reason ?? why, applies_text: appliesText, memory: null, candidate: candidateView(held), change_id: null };
      }
      const candidate = await ports.candidates.propose(caller, { scope: input.scope, text, kind: formationKind, applies: input.applies, basis, why: input.why ?? why,
        from: input.from ?? "gate", hold_reason: why, supersedes: target?.entry.memory_id ?? null }, { gate: true, classificationMeta: target?.entry.meta ?? input.retainedMeta ?? input.classificationMeta ?? {},
        formal_expires_at: input.expires_at ?? target?.meta.expires_at ?? null, ...(input.sources ? { sources: input.sources } : {}) });
      return { outcome: "candidate", reason: why, applies_text: appliesText, memory: null, candidate, change_id: null };
    };
    if (ports.operations.find(caller, "candidate-hold")) return asCandidate(hold ?? tryUiText("workbench.memory.hold.pending") ?? "Waiting for your approval");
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
    return commitApproved(caller, input, { where, text, at: commitMark.at, appliesText, target, commitMark, restatedVersion: restated?.expectedVersion });
  };

  const applyChange = async (caller: MemoryCaller, request: MemoryChangeRequest, undoing: boolean | "classification"): Promise<MemoryChangeResult> => {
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
    if (request.action === "move") return moves.change(caller, request);
    if (request.action === "erase") return moves.erase(caller, request);
    const located = await ports.scopes.find(caller, String(request.memory_id ?? ""), undoing === "classification" || request.action === "reclassify" && request.classification?.lifecycle === "session").catch(async error => {
      if (isErrorCode(error, "memory.not_found")) {
        const recovered = await edits.recoverClassification(caller, request);
        if (recovered) return recovered;
      }
      const old = ports.operations.find(caller, `purge:${request.memory_id}`);
      if (request.action !== "remove" || !old || !isErrorCode(error, "memory.not_found")) throw error;
      if (caller.memory_session && !isDeepStrictEqual(ports.operations.find(caller, "change-request")?.session_binding, caller.memory_session)) throw error;
      const target = ports.operations.purgeRecovery(caller, request.memory_id, `change:${request.memory_id}`, "remove", ports.scopes.scopesFor(caller, undefined, true));
      return (await removed(caller, target, target.entry.version, "person", target.scope === "character" ? caller.project_id : null))!;
    });
    if ("change_id" in located) return { memory: null, change: changeView(located) };
    if (request.action === "reclassify" && !caller.memory_session && located.entry.meta.session_ref)
      throw memoryErrors.invalid("Session memory edit requires the original binding", { key: "workbench.memory.error.session-only" });
    if (request.action !== "remove") assertManagedMemorySession(caller, located.entry.meta);
    if (request.classification !== undefined && request.action !== "reclassify")
      throw memoryErrors.invalid("Changing classification requires reclassification", { key: "workbench.memory.error.classification-only" });
    const { scope, owner, project } = located;
    ports.bindChangeTarget?.({ scope, owner, project: project ?? null });
    if (request.action !== "remove") ports.preferences.assertEnabled(caller.actor_id, located);
    // The store refuses such an edit under this code, as it does much else (C-02): asked first, everything of the edit it would keep, so that the reason is known.
    if ((request.action === "update" || request.action === "reclassify") && await carriesVendorKey(caller, [request.text, ...(request.classification?.scenes ?? []),
      request.applies?.task, ...(request.applies?.plugin_ids ?? []), ...(request.applies?.object_kinds ?? []), ...(request.applies?.objects ?? []).flatMap(one => [one.plugin_id, one.kind, one.id])]))
      throw new ActionError("MEMORY_NOT_ACCEPTED", "Edit carries a provider key", { kind: "invalid", text_key: "workbench.memory.refused.vendor-key", details: { outcome: "refused" } });
    caller.signal?.throwIfAborted();
    ports.operations.changeRequest(caller, request, { scope, owner, version: located.entry.version });
    if (!caller.person && request.expected_version !== undefined && request.expected_version !== located.entry.version && !ports.operations.find(caller, `change:${located.entry.memory_id}`))
      throw memoryErrors.conflict("Memory changed since it was read", { key: "workbench.memory.error.memory-changed" });
    const stamp = ports.operations.begin(caller, `change:${request.memory_id}`, { kind: request.action, scope, owner, memory_id: located.entry.memory_id, expected_version: located.entry.version, original_state: located.meta.state,
      ...(request.action === "enable" && located.meta.state_reason ? { original_reason: located.meta.state_reason } : {}) });
    // From here on this request is about this version: sent again after the memory changed, it is refused.
    ports.operations.flush();
    const at = stamp.at, by = memoryActor(caller);
    switch (request.action) {
      case "renew": case "reclassify": case "update": case "restore": return edits.apply(caller, located, request, at, undoing);
      case "disable": case "enable": {
        const assistant = by === "assistant";
        const meta: MemoryMetaRecord = { ...located.meta, state: request.action === "disable" ? "disabled" : "active",
          state_reason: request.action === "disable" ? (assistant ? "assistant" : "person") : null, updated_at: at };
        const entry = await saveFacts(caller, located, meta, located.meta);
        const change = ports.ledger.transaction(() => {
          ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "edited", by, at });
          return ports.recordChange(caller, { kind: request.action === "disable" ? "disabled" : "enabled", scope, owner, project_id: project ?? null, memory_id: located.entry.memory_id, text: located.entry.text,
            applied_version: entry.version, by, rule: null,
            reason: assistant ? tryUiText("workbench.memory.change.assistant-disabled") ?? "Paused by the Assistant at your request; you can undo it" : null,
            undo: undoing ? null : editUndo(stamp) });
        });
        return { memory: ports.scopes.item({ ...located, entry, meta }), change: changeView(change) };
      }
      case "remove": return { memory: null, change: changeView((await removed(caller, located, stamp.expected_version!, by, project ?? null))!) };
      default: throw memoryErrors.invalid("Unsupported memory action", { key: "common.error.invalid" });
    }
  };

  /**
   * Switches the merged duplicate back on as it was. When an earlier attempt already did and only its record is missing, what
   * the person has done with it since stays, and the record is completed.
   */
  const unmerge = async (caller: MemoryCaller, record: MemoryChangeRecord, finish: () => MemoryChangeRecord): Promise<void> => {
    const { scope, owner } = record, { memory_id, version } = record.merged!, resumed = version + 1;
    const twin = (await ports.scopes.located(caller, scope, owner, { merged: true, anySession: true })).find(one => one.entry.memory_id === memory_id);
    if (!twin) throw memoryErrors.not_found("Merged duplicate is unavailable", { key: "workbench.memory.error.not-found" });
    const step = ports.operations.child({ ...caller, operation_id: record.change_id }, "unmerge"), at = ports.now().toISOString(), by = memoryActor(caller);
    // Attributed before it exists: stopped anywhere from here on, the version upkeep will meet is one the log knows.
    ports.ledger.addRevision(memory_id, { version: resumed, change: "edited", by, at });
    if (isMergedAway(twin.entry)) await ports.backend.withCaller(step).resume({ scope, owner, memory_id, ...ports.operations.formal(step, twin, "resume", version) });
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
    ports.ledger.transaction(() => {
      ports.recordChange(step, { kind: "enabled", scope, owner, project_id: record.project_id, memory_id, text: twin.entry.text, applied_version: resumed, by, rule: null, reason: null, undo: null });
      finish();
    });
  };

  return {
    commit,
    write: async (caller: MemoryCaller, request: MemoryWriteRequest, options: { originals?: readonly string[]; sources?: readonly AgentMemorySourceRef[] } = {}): Promise<MemoryWriteResult> => {
      caller = ports.operations.caller({ ...caller, ...(options.originals || options.sources ? { source_use: "explicit" as const } : {}) });
      const place = placeOf(caller, request.scope);
      const stamp = ports.operations.begin(caller, "write", { kind: "write", scope: request.scope, owner: place.owner });
      const said = typeof request.said === "string" ? request.said.trim() : "";
      if (caller.consumer === "plugin") {
        if (!caller.plugin_id) throw memoryErrors.forbidden("Plugin memory write lacks a verified plugin identity", { key: "common.error.forbidden" });
        const prefs = ports.scopes.prefsAt(caller.actor_id, place), rule = prefs.plugins[caller.plugin_id];
        if (!prefs.consumers.plugin || rule?.allowed === false) throw memoryErrors.forbidden("Plugin lacks memory permission", { key: "workbench.memory.error.plugin-forbidden" });
        return commit(caller, { scope: request.scope, text: request.text, kind: request.kind ?? "preference", applies: request.applies ?? {}, expires_at: request.expires_at ?? null,
          classificationMeta: requestedMemoryClassification(caller, request.expires_at ?? null, request.classification), source: "plugin", basis: "explicit", evidence: [],
          approved_by: { by: "policy", policy: `plugin:${caller.plugin_id}`, version: 1 }, ...(request.replaces ? { replaces: request.replaces } : {}) });
      }
      if (!caller.person && !said) throw memoryErrors.invalid("Direct memory write requires the original user statement", { key: "workbench.memory.error.original-required" });
      return commit(caller, { scope: request.scope, text: request.text, kind: request.kind ?? (request.scope === "project" ? "convention" : "preference"), applies: request.applies ?? {}, expires_at: request.expires_at ?? null,
        classificationMeta: requestedMemoryClassification(caller, request.expires_at ?? null, request.classification),
        source: caller.person ? "manual" : "said", basis: "explicit",
        evidence: [...(said ? [{ kind: "said" as const, text: said, at: stamp.at }] : []),
          ...(request.rests_on ? [{ kind: "object" as const, ref: { kind: request.rests_on.kind, id: request.rests_on.id, project_id: request.scope === "project" ? caller.project_id : null }, at: stamp.at }] : [])],
        approved_by: { by: "person" }, ...(request.replaces ? { replaces: request.replaces } : {}), said,
        ...(options.originals ? { originals: options.originals } : {}), ...(options.sources ? { sources: options.sources } : {}) });
    },
    offer: async (caller: MemoryCaller, input: { scope: MemoryScope; text: string; kind: MemoryKind; applies?: MemoryApplies; basis: MemoryBasis; why: string;
      evidence?: MemoryEvidenceInput[]; from: MemoryCandidate["from"]; supersedes?: string | null; candidate_id?: string; candidate_version?: number }): Promise<MemoryWriteResult> => {
      assertFormationFacts(input.basis, input.evidence);
      caller = ports.operations.caller({ ...caller, source_use: "learning" });
      const note = input.candidate_id ? ports.ledger.candidates(caller.actor_id).find(item => item.candidate_id === input.candidate_id) : undefined;
      return commit(caller, { scope: input.scope, text: input.text, kind: input.kind, applies: input.applies ?? {}, expires_at: note?.formal_expires_at ?? null, source: "auto", basis: input.basis,
        classificationMeta: newMemoryClassification(caller, null), evidence: input.evidence ?? [],
        approved_by: { by: "policy", policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION }, why: input.why, from: input.from,
        ...(input.supersedes ? { replaces: input.supersedes } : {}), ...(input.candidate_id ? { candidate_id: input.candidate_id } : {}),
        ...(input.candidate_version === undefined ? {} : { candidate_version: input.candidate_version }) });
    },
    change: (caller: MemoryCaller, request: MemoryChangeRequest, undoing = false) => applyChange(caller, request, undoing),
    replaceAgain: moves.again,
    undo: async (caller: MemoryCaller, changeId: string): Promise<{ change: MemoryChange }> => {
      caller = ports.operations.caller(caller);
      if (!caller.person && !ports.bindEditTargets) throw memoryErrors.forbidden("Caller cannot undo this memory edit", { key: "workbench.memory.error.undo-forbidden" });
      const record = ports.ledger.change(changeId);
      if (!record || record.actor_id !== caller.actor_id) throw memoryErrors.not_found("Memory change not found", { key: "workbench.memory.error.change-missing" });
      if (!ports.scopes.scopesFor(caller, undefined, true).some(scope => scope.scope === record.scope && scope.owner === record.owner))
        throw memoryErrors.scope("Original change is outside the current scope", { key: "workbench.memory.error.operation-scope" });
      if (record.memory_id) ports.bindEditTargets?.([record.memory_id, ...(record.undo?.action === "unmerge" ? [record.merged!.memory_id] : [])]);
      if (!caller.person && (!record.memory_id || !(record.undo?.action === "enable" || record.undo?.action === "restore" || record.kind === "enabled" && record.undo?.action === "disable")))
        throw memoryErrors.forbidden("Caller cannot undo this memory edit", { key: "workbench.memory.error.undo-forbidden" });
      const holder: MemoryCaller = { ...caller, project_id: projectOf(record.scope, record.owner, record.project_id ?? caller.project_id) };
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
        ports.ledger.saveChange(undone);
        return undone;
      };
      if (!record.undoable && !record.undo && (record.kind === "auto_kept" || record.kind === "kept") && record.memory_id
        && Number.isSafeInteger(record.applied_version) && record.applied_version! > 0) {
        const accepted = ports.ledger.forgetting.read().decisions.find(one => one.actor_id === holder.actor_id && one.operation_id === holder.operation_id
          && one.scope === record.scope && one.owner === record.owner && one.selection_mode === "related"
          && one.memories.some(item => item.memory_id === record.memory_id && item.version === record.applied_version));
        if (accepted) {
          const target = ports.operations.purgeRecovery(holder, record.memory_id, `undo:${changeId}`, "undo", ports.scopes.scopesFor(caller, undefined, true), record.applied_version);
          if (target.scope !== record.scope || target.owner !== record.owner || target.scope !== accepted.scope || target.owner !== accepted.owner)
            throw memoryErrors.conflict("Undo cleanup scope differs from the accepted decision", { key: "common.error.conflict" });
          return shown((await purge(holder, target, record.applied_version!, () => finish(true)))!);
        }
      }
      if (!record.undoable || !record.undo || !record.memory_id)
        throw memoryErrors.invalid("Memory change is not undoable", { key: "workbench.memory.error.undo-unavailable" });
      const plan: MemoryUndoPlan = record.undo;
      if (plan.action === "unmerge") {
        ports.preferences.assertEnabled(caller.actor_id, { ...record, project: holder.project_id });
        await unmerge(holder, record, finish);
        return shown(ports.ledger.change(changeId)!);
      }
      const located = await ports.scopes.find(holder, record.memory_id, classificationUndo).catch(error => {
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
      const undoMark = located ? ports.operations.begin(holder, `undo:${changeId}`, { kind: "undo", ...(pausing ? { asks: true as const } : {}), scope: located.scope, owner: located.owner,
        memory_id: located.entry.memory_id, expected_version: record.applied_version ?? located.entry.version }) : undefined;
      if (plan.action !== "remove") ports.preferences.assertEnabled(caller.actor_id, { ...record, project: holder.project_id });
      const ownWrite = (record.kind === "kept" || record.kind === "replaced") && (located?.meta.source === "said" || located?.meta.source === "manual");
      if (located && (plan.action === "remove" || plan.action === "restore") && !AUTOMATIC_SOURCES.includes(located.meta.source) && !ownWrite
        && !(plan.action === "restore" && (record.kind === "edited" || record.kind === "restored"))) {
        ports.ledger.saveChange({ ...record, undoable: false, undo: null });
        throw memoryErrors.invalid("Personal adoption blocks undo of an automatic save", { key: "workbench.memory.error.undo-adopted" });
      }
      if (plan.action === "remove") {
        const target = located ?? ports.operations.purgeRecovery(holder, record.memory_id, `undo:${changeId}`, "undo", ports.scopes.scopesFor(caller, undefined, true), record.applied_version);
        return shown((await purge(holder, target, undoMark?.expected_version ?? target.entry.version, () => finish(true)))!);
      } else if (located) {
        const memoryId = located.entry.memory_id;
        if (plan.action === "restore") await applyChange(holder, { memory_id: memoryId, action: "restore", version: plan.version, expected_version: undoMark!.expected_version }, classificationUndo ? "classification" : true);
        else if (pausing) {
          const entry = await ports.backend.withCaller(holder).disable({ scope: located.scope, owner: located.owner, memory_id: memoryId, expected_version: undoMark!.expected_version!,
            operation_id: undoMark!.operation_id, reason: plan.reason!, ...optSignal(caller.signal) });
          await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
          ports.ledger.transaction(() => {
            ports.ledger.addRevision(memoryId, { version: entry.version, change: "edited", by: memoryActor(holder), at: ports.now().toISOString() });
            ports.recordChange(holder, { kind: "disabled", scope: located.scope, owner: located.owner, project_id: located.project ?? record.project_id ?? null, memory_id: memoryId, text: entry.text,
              applied_version: entry.version, by: memoryActor(holder), rule: null, reason: null, undo: null });
          });
        } else await applyChange(holder, { memory_id: memoryId, action: plan.action, expected_version: undoMark!.expected_version }, true);
      }
      return shown(finish());
    },
    signal: async (caller: MemoryCaller, report: MemorySignalReport): Promise<MemorySignalResult> => {
      const scope = report.scope ?? "personal", where = placeOf(caller, scope), prefs = ports.scopes.prefsAt(caller.actor_id, where);
      const threshold = { ...SIGNAL_THRESHOLD };
      if (!prefs.enabled || !ports.preferences.formAllowed(caller.actor_id, where) || !prefs.learn_from_ui)
        return { state: "off", count: 0, distinct: 0, candidate_id: null, threshold };
      const situation = report.situation ?? {};
      const key = [scope, where.owner, report.signal, report.subject.capability_id, situation.plugin_id ?? "", situation.object_kind ?? ""].join("|");
      const counted = ports.ledger.countSignal({ actor_id: caller.actor_id, key, event_id: report.event_id, occurrence: report.occurrence ?? report.event_id, at: ports.now().toISOString() });
      let candidate_id: string | null = null;
      if (counted.state === "counted" && counted.count >= threshold.count && counted.distinct >= threshold.distinct) {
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
        const candidate = await ports.candidates.propose({ ...caller, work: null }, { scope, text, kind: "preference", basis: "inferred", from: "signal",
          why: tryUiText("workbench.memory.signal.why", { count: counted.count, distinct: counted.distinct }) ?? `Interface action: ${counted.count} times across ${counted.distinct} distinct situations`,
          applies: situation.plugin_id ? { plugin_ids: [situation.plugin_id] } : {},
          hold_reason: tryUiText("workbench.memory.signal.hold") ?? "Inferred from interface actions, so it needs your approval before taking effect" }).catch(() => null);
        candidate_id = candidate?.candidate_id ?? null;
      }
      return { state: counted.state, count: counted.count, distinct: counted.distinct, candidate_id, threshold };
    },
  };
}
