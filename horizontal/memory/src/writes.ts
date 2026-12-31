import { isDeepStrictEqual } from "node:util";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMemoryMeta, AgentMemorySourceRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_EVERYWHERE, MEMORY_FORMAL_KINDS, MEMORY_KINDS, memoryAppliesText,
  type MemoryApplies, type MemoryApproval, type MemoryBasis, type MemoryCandidate,
  type MemoryChangeKind, type MemoryEvidence, type MemoryEvidenceInput, type MemoryFormalKind,
  type MemoryKind, type MemoryMetaRecord, type MemorySignalReport, type MemorySignalResult,
  type MemorySource, type MemorySpaces, type MemoryWriteRequest, type MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { saidReason } from "./change-content.js";
import { carriesVendorKey, createMemoryChanges, type MemoryWritesPorts } from "./changes.js";
import { candidateView, disableEarlierContentUndo, EXPLICIT_SOURCES, formatOrigin, fromEntryMeta, memoryActor, saidInWork, toEntryMeta } from "./facts.js";
import { createMemoryDuplicates } from "./mutations.js";
import type { MemoryOperations } from "./operations.js";
import { assertFormationFacts, autoOffText, drawnMeta, isMatter, MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, memoryGateRuleText, newMemoryClassification, requestedMemoryClassification } from "./policy.js";
import { viewedSpaces, type Located } from "./scope-commands.js";
import { DO_NOT_REMEMBER, theirMessage, uncheckedReason, unsaidReason } from "./spoken.js";
import { newMemorySpaces, sameSpaces, spaceOf, switchesOf, usedIn } from "./spaces.js";
import { signalSpacePrefix } from "./storage/memory-ledger.js";
import { memoryErrors, optSignal, type MemoryBackendCandidate, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller } from "./support.js";
import { looksLikeInstruction } from "./text.js";

export type { MemoryWritesPorts } from "./changes.js";

/** Interface signals: at least this many, from at least this many different occasions, before a candidate is made. */
export const SIGNAL_THRESHOLD = { count: 3, distinct: 2 } as const;
const REDACTED_PATH = "[path]";
/** An automatic change rests on the evidence its own version keeps; the log only says so. */
const ownEvidence = ({ evidence }: MemoryMetaRecord) => evidence.length ? { trigger_evidence: evidence, content: { evidence: true as const } } : {};

interface MemoryCommitInput {
  spaces: MemorySpaces; character?: { id: string; title: string | null } | null; text: string; kind: MemoryFormalKind; applies: MemoryApplies; expires_at: string | null; source: MemorySource; basis: MemoryBasis | null;
  evidence: MemoryEvidence[]; approved_by: MemoryApproval | null; replaces?: string; said?: string; originals?: readonly string[]; why?: string; from?: MemoryCandidate["from"]; origin?: string;
  candidate_id?: string; candidate_version?: number; check_first?: boolean; sources?: readonly AgentMemorySourceRef[]; card_id?: string | null;
  classificationMeta?: Pick<AgentMemoryMeta, "classification" | "session_ref">; retainedMeta?: AgentMemoryMeta;
  /** Taken in from a package, it was noted by an AI there and still is: tidied and corrected like any other (MR-29). */
  noted?: true;
}

/**
 * The store as the service changes it for an AI: a change first reads the one entry it names, as the service's own read. Which entry that
 * may be was settled before, by the caller's own spaces (`find`). A Run itself (`purpose: "task"`) still changes nothing.
 */
const changing = (backend: MemoryBackendPort): MemoryBackendPort => ({ ...backend, withCaller: caller =>
  backend.withCaller(caller.person || caller.purpose === "task" ? caller : { ...caller, purpose: "management", screened: true }) });

async function policyCandidate(ports: MemoryWritesPorts, caller: MemoryCaller, candidateId: string | undefined, step: "promote" | "policy-settle"): Promise<MemoryBackendCandidate | undefined> {
  const existing = (await ports.backend.withCaller(caller).candidates.list()).find(item => item.candidate_id === candidateId);
  if (!existing && !(candidateId && ports.operations.find(caller, `${step}:${candidateId}`)))
    throw memoryErrors.not_found("Original suggestion is unavailable", { key: "workbench.memory.error.suggestion-missing" });
  return existing;
}

async function promotedEarlier(ports: MemoryWritesPorts, caller: MemoryCaller, memoryId: string, expectedVersion: number): Promise<MemoryBackendEntry> {
  const entry = (await ports.backend.withCaller(caller).list()).find(item => item.memory_id === memoryId);
  if (!entry || entry.version !== expectedVersion + 1 || entry.meta.approved_by?.by !== "policy")
    throw memoryErrors.conflict("Automatic promotion result changed", { key: "workbench.memory.error.check-result" });
  return entry;
}

async function settleByPolicy(
  ports: MemoryWritesPorts,
  caller: MemoryCaller,
  input: { candidate_id?: string; candidate_version?: number; check_first?: boolean; policy: { policy: string; version: number } },
  entry: MemoryBackendEntry,
  text: string,
  meta: MemoryMetaRecord,
) {
  const candidate = await policyCandidate(ports, caller, input.candidate_id, "policy-settle"), candidate_id = input.candidate_id!;
  if (candidate?.replacement && candidate.replacement.memory_id !== entry.memory_id)
    throw memoryErrors.conflict("Suggestion replacement target changed", { key: "workbench.memory.error.operation-changed" });
  const mark = ports.operations.begin(caller, `policy-settle:${candidate_id}`, { kind: "settleInto", asks: true,
    candidate_id, memory_id: entry.memory_id, expected_version: candidate?.replacement?.expected_version ?? entry.version,
    candidate_expected_version: input.candidate_version ?? candidate?.version ?? 0 });
  const updated = await ports.backend.withCaller(caller).candidates.settleInto({ candidate_id,
    candidate_expected_version: mark.candidate_expected_version!, operation_id: mark.operation_id, ...optSignal(caller.signal),
    target: { memory_id: entry.memory_id, expected_version: mark.expected_version!, change: { text, meta: toEntryMeta(meta, drawnMeta(entry.meta, { expires_at: meta.expires_at, check_first: input.check_first, matter: !!candidate && isMatter(candidate.meta) })) } },
    by: { by: "policy", policy: input.policy.policy, version: input.policy.version } });
  return { entry: updated, operation_id: mark.operation_id, candidate_id, before_version: mark.expected_version! };
}

interface ApprovedCommitContext {
  readonly text: string;
  readonly at: string;
  readonly appliesText: string;
  readonly target: Located | null;
  readonly commitMark: ReturnType<MemoryOperations["begin"]>;
  readonly restatedVersion?: number;
}

async function replaceApproved(
  ports: MemoryWritesPorts,
  caller: MemoryCaller,
  input: MemoryCommitInput,
  prepared: ApprovedCommitContext & { readonly target: Located },
  flags: { automatic: boolean; requiresPromotion: boolean; by: "policy" | ReturnType<typeof memoryActor>; personalWrite: boolean; policy: { by: "policy"; policy: string; version: number }; rule: string },
): Promise<MemoryWriteResult> {
  const { text, at, appliesText, target, commitMark } = prepared;
  const { automatic, requiresPromotion, by, personalWrite, policy, rule } = flags;
  if (caller.person) ports.bindEditTargets?.([target.entry.memory_id]);
  const replacement = ports.operations.formal(caller, target, "replace", prepared.restatedVersion), before = replacement.expected_version;
  const meta: MemoryMetaRecord = { ...target.meta, kind: input.kind, applies: input.applies, source: input.source, basis: input.basis, approved_by: input.approved_by,
    evidence: [...new Map([...target.meta.evidence, ...input.evidence].map(item => [JSON.stringify(item), item])).values()].slice(-6), expires_at: input.expires_at ?? target.meta.expires_at, updated_at: at };
  const settled = requiresPromotion ? await settleByPolicy(ports, caller, { ...input, policy }, target.entry, text, meta) : undefined;
  const updated = settled?.entry ?? await ports.backend.withCaller(caller).update({ memory_id: target.entry.memory_id,
    ...replacement, change: { text, meta: toEntryMeta(meta, target.entry.meta) } });
  if (settled) {
    const recorded = ports.ledger.transaction(() => {
      const change = ports.promotions.recordPromoted(caller, { operation_id: settled.operation_id, candidate_id: settled.candidate_id, entry: updated, before_version: settled.before_version, policy, at });
      ports.operations.committed(caller, commitMark, { memory_id: updated.memory_id, version: updated.version });
      if (input.candidate_id) ports.candidates.markKept(caller.actor_id, input.candidate_id, updated.memory_id);
      return change;
    });
    return { outcome: "replaced", reason: tryUiText("workbench.memory.write.auto-replaced") ?? "Automatic replacement recorded; you can undo it", applies_text: appliesText, candidate: null, change_id: recorded.change_id,
      memory: ports.scopes.item(caller, { entry: updated, meta }) };
  }
  const change = ports.ledger.transaction(() => {
    ports.operations.committed(caller, commitMark, { memory_id: updated.memory_id, version: updated.version });
    ports.promotions.link(caller.actor_id, updated.memory_id, input.sources ?? []);
    ports.ledger.addRevision(updated.memory_id, { version: updated.version, change: "replaced", by, at });
    if (!automatic) disableEarlierContentUndo(ports.ledger, updated.memory_id, updated.version);
    return ports.recordChange(caller, { kind: automatic ? "auto_replaced" : "replaced", spaces: meta.spaces, character_id: meta.character_id, memory_kind: meta.kind, expires_at: meta.expires_at, memory_id: updated.memory_id, text,
      applied_version: updated.version, by, rule: automatic ? rule : null,
      ...(automatic ? { policy: { policy: policy.policy, version: policy.version }, ...ownEvidence(meta) } : {}),
      reason: null, undo: automatic || personalWrite ? { action: "restore", version: before } : null });
  });
  return { outcome: "replaced",
    reason: personalWrite
      ? tryUiText("workbench.memory.write.replaced-undo") ?? "Replaced the previous memory; the older version stays in history and you can undo it"
      : tryUiText("workbench.memory.write.replaced") ?? "Replaced the previous memory; the older version stays in history",
    applies_text: appliesText, memory: ports.scopes.item(caller, { entry: updated, meta }), candidate: null, change_id: change.change_id };
}

async function createApproved(
  ports: MemoryWritesPorts,
  caller: MemoryCaller,
  input: MemoryCommitInput,
  prepared: ApprovedCommitContext,
  flags: { automatic: boolean; requiresPromotion: boolean; by: "policy" | ReturnType<typeof memoryActor>; personalWrite: boolean; policy: { by: "policy"; policy: string; version: number }; rule: string },
): Promise<MemoryWriteResult> {
  const { text, at, appliesText, commitMark } = prepared;
  const { automatic, requiresPromotion, by, personalWrite, policy, rule } = flags;
  const origin = input.origin ?? formatOrigin(caller, input.spaces, input.source, ports.date(at), { said: input.said, why: input.why });
  const facts = { kind: input.kind, source: input.noted ? "auto" as const : input.source, basis: input.basis, evidence: input.evidence.slice(-6), applies: input.applies, expires_at: input.expires_at,
    approved_by: input.approved_by, spaces: input.spaces, character_id: input.character?.id ?? null, plugin_id: input.retainedMeta?.namespace ?? (caller.consumer === "plugin" ? caller.plugin_id ?? null : null) };
  const creation = ports.operations.begin(caller, "append", { kind: "append", asks: true, spaces: input.spaces });
  const candidate = requiresPromotion ? await policyCandidate(ports, caller, input.candidate_id, "promote") : undefined;
  const promoting = requiresPromotion ? input.candidate_id! : undefined;
  const condition = promoting ? ports.operations.condition(caller, `promote:${promoting}`, { kind: "promote",
    candidate_id: promoting, expected_version: input.candidate_version ?? candidate?.version ?? 0 }) : undefined;
  const entry = promoting && !candidate ? await promotedEarlier(ports, caller, promoting, condition!.expected_version)
    : promoting
      ? await ports.backend.withCaller(caller).candidates.promote({ candidate_id: promoting, ...condition!, policy: policy.policy, version: policy.version, origin, meta: toEntryMeta(facts, candidate && drawnMeta(candidate.meta, { expires_at: input.expires_at, check_first: input.check_first })) })
      : await ports.backend.withCaller(caller).write({ text, origin, tags: [input.source, input.kind], meta: toEntryMeta(facts, input.retainedMeta ?? input.classificationMeta),
        operation_id: creation.operation_id, ...optSignal(caller.signal) });
  if (entry.version !== (condition ? condition.expected_version + 1 : 1) && !creation.result)
    throw memoryErrors.conflict("A later version superseded the original create result", { key: "workbench.memory.error.check-result" });
  const meta = fromEntryMeta(entry);
  if (!meta) throw memoryErrors.conflict("Cannot verify committed memory facts", { key: "workbench.memory.error.check-result" });
  if (condition) {
    const change = ports.ledger.transaction(() => {
      const recorded = ports.promotions.recordPromoted(caller, { operation_id: condition.operation_id, candidate_id: promoting!, entry, policy, at });
      ports.operations.committed(caller, creation, { memory_id: entry.memory_id, version: entry.version });
      ports.operations.committed(caller, commitMark, { memory_id: entry.memory_id, version: entry.version });
      if (input.candidate_id) ports.candidates.markKept(caller.actor_id, input.candidate_id, entry.memory_id);
      return recorded;
    });
    return { outcome: "written", reason: tryUiText("workbench.memory.write.auto-kept", { rule: memoryGateRuleText() }) ?? `Automatically saved (${memoryGateRuleText()}); you can undo it`, applies_text: appliesText,
      memory: ports.scopes.item(caller, { entry, meta }), candidate: null, change_id: change.change_id };
  }
  const kind: MemoryChangeKind = automatic ? "auto_kept" : input.source === "accepted" ? "accepted" : input.source === "imported" ? "imported" : "kept";
  const change = ports.ledger.transaction(() => {
    ports.operations.committed(caller, creation, { memory_id: entry.memory_id, version: creation.result?.version ?? entry.version });
    ports.operations.committed(caller, commitMark, { memory_id: entry.memory_id, version: creation.result?.version ?? entry.version });
    ports.promotions.link(caller.actor_id, entry.memory_id, input.sources ?? []);
    if (entry.version === 1) ports.ledger.addRevision(entry.memory_id, { version: 1, change: "created", by, at });
    if (automatic && input.candidate_id) ports.candidates.markKept(caller.actor_id, input.candidate_id, entry.memory_id);
    return ports.recordChange(caller, { kind, spaces: meta.spaces, character_id: meta.character_id, memory_kind: meta.kind, expires_at: meta.expires_at, memory_id: entry.memory_id, text,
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
    applies_text: appliesText, memory: ports.scopes.item(caller, { entry, meta }), candidate: null, change_id: change.change_id };
}

async function commitApproved(ports: MemoryWritesPorts, caller: MemoryCaller, input: MemoryCommitInput, prepared: ApprovedCommitContext): Promise<MemoryWriteResult> {
  const automatic = input.source === "auto" || input.source === "plugin", requiresPromotion = input.source === "auto";
  const by = requiresPromotion ? "policy" : memoryActor(caller), personalWrite = input.source === "said" || input.source === "manual";
  const policy = input.approved_by?.by === "policy" ? input.approved_by : { by: "policy" as const, policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION };
  const rule = input.source === "plugin"
    ? tryUiText("workbench.memory.rule.plugin", { plugin: caller.plugin_id ?? "?" }) ?? `Saved by plugin "${caller.plugin_id ?? "?"}"`
    : memoryGateRuleText();
  if (input.character?.title) ports.ledger.noteCharacter({ character_id: input.character.id, title: input.character.title });
  const flags = { automatic, requiresPromotion, by, personalWrite, policy, rule };
  if (prepared.target) return replaceApproved(ports, caller, input, { ...prepared, target: prepared.target }, flags);
  return createApproved(ports, caller, input, prepared, flags);
}

async function holdAsCandidate(
  ports: MemoryWritesPorts,
  caller: MemoryCaller,
  input: MemoryCommitInput,
  context: { text: string; formationKind: MemoryKind | undefined; appliesText: string; target: Located | null },
  why: string,
  basis: MemoryBasis | null = input.basis,
): Promise<MemoryWriteResult> {
  const { text, formationKind, appliesText, target } = context;
  const refused = (reason: string): MemoryWriteResult => ({ outcome: "refused", reason, applies_text: appliesText, memory: null, candidate: null, change_id: null });
  if (!formationKind) return refused(tryUiText("workbench.memory.refused.extended-class-candidate") ?? "Extended categories cannot automatically form suggestions");
  if (basis === null) return refused(tryUiText("workbench.memory.refused.unknown-basis") ?? "The original basis is unknown, so a new suggestion basis cannot be generated");
  const live = new Map<string, MemoryBackendCandidate>();
  const waiting = input.candidate_id ? (await ports.candidates.records(caller, live)).find(item => item.candidate_id === input.candidate_id && live.has(item.candidate_id)) : undefined;
  await ports.beforeEffect?.();
  if (input.candidate_id || ports.operations.find(caller, "candidate-hold")) {
    const held = ports.operations.holdCandidate(caller, waiting, input, why);
    return { outcome: "candidate", reason: held.hold_reason ?? why, applies_text: appliesText, memory: null, candidate: candidateView(held), change_id: null };
  }
  const candidate = await ports.candidates.propose(caller, { character_id: input.character?.id ?? null, text, kind: formationKind, applies: input.applies, basis, why: input.why ?? why,
    from: input.from ?? "gate", card_id: input.card_id ?? null, hold_reason: why, supersedes: target?.entry.memory_id ?? null }, { gate: true, classificationMeta: target?.entry.meta ?? input.retainedMeta ?? input.classificationMeta ?? {},
    formal_expires_at: input.expires_at ?? target?.meta.expires_at ?? null, ...(input.sources ? { sources: input.sources } : {}) });
  return { outcome: "candidate", reason: why, applies_text: appliesText, memory: null, candidate, change_id: null };
}

async function saveMemory(
  ports: MemoryWritesPorts,
  duplicates: ReturnType<typeof createMemoryDuplicates>,
  caller: MemoryCaller,
  input: MemoryCommitInput,
): Promise<MemoryWriteResult> {
  caller = ports.operations.caller(caller);
  const here = spaceOf(caller), named = input.spaces.filter(space => space !== MEMORY_EVERYWHERE && space !== PERSONAL_SPACE_PROJECT_ID);
  if (input.sources && !ports.promotions.sourceAllowed(caller.actor_id, input.sources))
    throw memoryErrors.forbidden("Forgotten source cannot form a new memory", { key: "workbench.memory.error.source-forgotten" });
  const retrying = ports.operations.find(caller, "commit") !== undefined;
  const commitMark = ports.operations.begin(caller, "commit", { kind: "commit", spaces: input.spaces, ...(input.replaces ? { memory_id: input.replaces } : {}) });
  // Sent again after it stopped or was refused, this save never decides anew: what it would meet may have changed since.
  ports.operations.flush();
  ports.preferences.assertEnabled(caller.actor_id, input.spaces);
  const titles = await Promise.all(named.map(project => ports.projectTitle?.(project).catch(() => null) ?? null));
  const appliesText = memoryAppliesText({ spaces: input.spaces, character_title: input.character?.title ?? null }, input.applies, titles, tryUiText);
  const refused = (reason: string): MemoryWriteResult => ({ outcome: "refused", reason, applies_text: appliesText, memory: null, candidate: null, change_id: null });
  const claims = !!input.said && !caller.person, spoken = claims ? theirMessage(input.text, input.originals ?? []) : null, text = spoken ?? input.text.trim();
  const unsaid = claims && spoken === null ? (input.originals ? unsaidReason() : uncheckedReason()) : null;
  if (!text) throw memoryErrors.invalid("Memory text is empty", { key: "workbench.memory.error.text-required" });
  if (spoken !== null && DO_NOT_REMEMBER.test(spoken))
    return refused(tryUiText("workbench.memory.refused.do-not-remember") ?? "You asked not to remember this message, so nothing was saved or suggested");
  const formationKind = MEMORY_KINDS.find(kind => kind === input.kind);
  if (!MEMORY_FORMAL_KINDS.includes(input.kind) || (!formationKind && (!caller.person || !input.retainedMeta)))
    throw memoryErrors.invalid("Unsupported memory kind for this write", { key: "workbench.memory.error.kind-invalid" });
  if (!caller.person && !ports.preferences.formAllowed(caller.actor_id, here))
    return refused(tryUiText("workbench.memory.refused.form-off") ?? "Saving memories is turned off, so this was not saved or suggested");
  const screened = await ports.backend.withCaller(caller).screen?.(text) ?? null;
  const screenedSaid = input.said ? await ports.backend.withCaller(caller).screen?.(input.said) ?? null : null;
  const storedKey = await carriesVendorKey(ports, caller, [input.origin, input.applies.task, ...input.evidence.map(item => item.text)]);
  if (screened?.vendor_key || screenedSaid?.vendor_key || storedKey)
    return refused(tryUiText("workbench.memory.refused.vendor-key") ?? "This content matches a secret key or token format and was not saved to memory");
  if (caller.consumer === "plugin" && !caller.plugin_id) throw memoryErrors.forbidden("Plugin memory write lacks a verified plugin identity", { key: "common.error.forbidden" });
  const entries = await ports.scopes.located(caller, { deciding: true });
  ports.preferences.assertEnabled(caller.actor_id, input.spaces);
  const prefs = ports.preferences.prefsIn(caller.actor_id, here);
  if (!caller.person && !ports.preferences.formAllowed(caller.actor_id, here))
    return refused(tryUiText("workbench.memory.refused.form-off") ?? "Saving memories is turned off, so this was not saved or suggested");
  const shown = caller.person ? viewedSpaces(caller, undefined) : undefined;
  const namedTarget = input.replaces ? entries.find(located => located.entry.memory_id === input.replaces && usedIn(located.meta.spaces, shown)) ?? null : null;
  if (namedTarget && input.source === "plugin" && namedTarget.meta.plugin_id !== caller.plugin_id)
    throw memoryErrors.forbidden("Plugin cannot replace a memory it did not save", { key: "workbench.memory.error.plugin-replace" });
  if (spoken !== null) input = { ...input, said: spoken, evidence: input.evidence.map(item => item.kind === "said" ? { ...item, text: spoken } : item) };
  const hold = caller.person ? null : screened?.hold || screenedSaid?.hold || looksLikeInstruction(text) || (input.said ? looksLikeInstruction(input.said) : null)
    ? tryUiText("workbench.memory.hold.instruction-like") ?? "This text looks like instructions for AI (for example, ignoring rules or skipping confirmations), so it cannot be saved automatically and needs your review"
    : screened && screened.redacted.split(REDACTED_PATH).length > text.split(REDACTED_PATH).length
      ? tryUiText("workbench.memory.hold.local-path") ?? "This text contains a local file path or similar detail; please review before saving"
      : unsaid;
  const duplicate = await duplicates.settle(caller, { ...input, character_id: input.character?.id ?? null, text }, entries, retrying, unsaid, appliesText);
  if (duplicate) return duplicate;
  if (input.replaces && !namedTarget) throw memoryErrors.not_found("Replacement target not found in this scope", { key: "workbench.memory.error.not-found" });
  const canRestate = !input.replaces && !hold && (input.source === "manual" || input.source === "said" && spoken !== null);
  const restated = await duplicates.restatement(caller, text, entries.filter(one => sameSpaces(one.meta.spaces, input.spaces) && one.meta.character_id === (input.character?.id ?? null)
    && one.meta.kind === input.kind && one.meta.expires_at === input.expires_at && isDeepStrictEqual(one.meta.applies, input.applies)), canRestate, retrying);
  const target = restated?.target ?? namedTarget;
  const asCandidate = (why: string, basis?: MemoryBasis | null) =>
    holdAsCandidate(ports, caller, input, { text, formationKind, appliesText, target }, why, basis);
  if (ports.operations.find(caller, "candidate-hold")) return asCandidate(hold ?? tryUiText("workbench.memory.hold.pending") ?? "Waiting for your approval");
  if (hold) return asCandidate(hold, hold === unsaid ? "inferred" : input.basis);
  if (target && !restated && !caller.person && input.source === "said") return asCandidate(tryUiText("workbench.memory.hold.replace") ?? "Replacing an existing memory needs your approval");
  // What the person said, wrote or agreed to is changed by an AI only with their word (decision 122).
  if (target && input.source === "auto" && EXPLICIT_SOURCES.includes(target.meta.source)) return asCandidate(tryUiText("workbench.memory.hold.override-explicit") ?? "This would change one you wrote or approved, so it needs your approval");
  // A correction an AI makes by itself reaches only the space it works in; one used elsewhere too is the person's to change (decision 122 ③).
  if (target && !caller.person && !sameSpaces(target.meta.spaces, [here])) return asCandidate(tryUiText("workbench.memory.hold.used-elsewhere") ?? "This memory is also used elsewhere, so changing it needs your approval");
  if (input.source === "auto") {
    if (!formationKind) return refused(tryUiText("workbench.memory.refused.auto-class-unsupported") ?? "This category is not enabled for automatic saving");
    if (!prefs.auto) return asCandidate(autoOffText());
    if (!input.candidate_id) return asCandidate(tryUiText("workbench.memory.hold.missing-candidate") ?? "Missing a suggestion linked to the original source, so it cannot be saved automatically");
  }
  if (restated) input = { ...input, kind: restated.target.meta.kind, applies: restated.target.meta.applies, expires_at: restated.target.meta.expires_at };
  return commitApproved(ports, caller, input, { text, at: commitMark.at, appliesText, target, commitMark, restatedVersion: restated?.expectedVersion });
}

async function reportSignal(ports: MemoryWritesPorts, caller: MemoryCaller, report: MemorySignalReport): Promise<MemorySignalResult> {
  const here = spaceOf(caller), prefs = ports.preferences.prefsIn(caller.actor_id, here);
  const threshold = { ...SIGNAL_THRESHOLD };
  // `memory.signals.report` runs as the person (`audiences: person`), so ask the conversation without the person shortcut.
  if ((caller.session_id && !ports.conversations.keeps({ ...caller, person: false }))
    || !prefs.enabled || !ports.preferences.formAllowed(caller.actor_id, here) || !prefs.learn_from_ui)
    return { state: "off", count: 0, distinct: 0, candidate_id: null, threshold };
  const situation = report.situation ?? {};
  const key = signalSpacePrefix(here) + [report.signal, report.subject.capability_id, situation.plugin_id ?? "", situation.object_kind ?? ""].join("|");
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
    const candidate = await ports.candidates.propose({ ...caller, work: null }, { text, kind: "preference", basis: "inferred", from: "signal",
      why: tryUiText("workbench.memory.signal.why", { count: counted.count, distinct: counted.distinct }) ?? `Interface action: ${counted.count} times across ${counted.distinct} distinct situations`,
      applies: situation.plugin_id ? { plugin_ids: [situation.plugin_id] } : {},
      hold_reason: tryUiText("workbench.memory.signal.hold") ?? "Inferred from interface actions, so it needs your approval before taking effect" }).catch(() => null);
    candidate_id = candidate?.candidate_id ?? null;
  }
  return { state: counted.state, count: counted.count, distinct: counted.distinct, candidate_id, threshold };
}

/** Write gate, policy promotion, single-memory change/undo, purge, and interface signal intake. */
export function createMemoryWrites(given: MemoryWritesPorts) {
  const ports: MemoryWritesPorts = { ...given, backend: changing(given.backend) };
  const changes = createMemoryChanges(ports);
  const duplicates = createMemoryDuplicates({ now: ports.now, ledger: ports.ledger, operations: ports.operations, scopes: ports.scopes,
    promotions: ports.promotions, beforeEffect: ports.beforeEffect, isForgotten: ports.isForgotten, saveFacts: changes.saveFacts });

  /** Saved, then put on its card: stopped in between, it is unfiled, and the same request sent again puts it there. */
  const commit = async (caller: MemoryCaller, input: MemoryCommitInput): Promise<MemoryWriteResult> => {
    const card = ports.cards.chosen(caller, input.card_id);
    const result = await saveMemory(ports, duplicates, caller, { ...input, card_id: card?.card_id ?? null }), memory = result.memory;
    // What was there already stays on its cards; one that was on none takes the one named now.
    // An Agent whose words nobody checked only suggests, so it puts nothing the person has kept on a card.
    if (!card || !memory || result.outcome === "duplicate" && (memory.cards.length || input.said !== undefined && !caller.person && !input.originals)) return result;
    ports.cards.file(caller.actor_id, card.card_id, [memory.memory_id]);
    return { ...result, memory: { ...memory, cards: [...new Set([...memory.cards, card.card_id])] } };
  };

  return {
    commit,
    write: async (caller: MemoryCaller, request: MemoryWriteRequest, options: { originals?: readonly string[]; sources?: readonly AgentMemorySourceRef[] } = {}): Promise<MemoryWriteResult> => {
      caller = ports.operations.caller({ ...caller, ...(options.originals || options.sources ? { source_use: "explicit" as const } : {}) });
      const card = ports.cards.chosen(caller, request.card_id), here = spaceOf(caller);
      // The person had what is filed on this card used everywhere: their standing choice, unless they name the places for this one.
      const spaces = card?.everywhere && !request.for_character && request.spaces === undefined ? [MEMORY_EVERYWHERE] : newMemorySpaces(caller, request.spaces);
      if (request.for_character && !caller.character) throw memoryErrors.scope("Character memory requires a character in this run", { key: "workbench.memory.error.no-character" }, { reason: "no-character" });
      const place = { spaces, card_id: card?.card_id ?? null, character: request.for_character ? caller.character! : null };
      const stamp = ports.operations.begin(caller, "write", { kind: "write" });
      const said = typeof request.said === "string" ? request.said.trim() : "";
      if (caller.consumer === "plugin") {
        if (!caller.plugin_id) throw memoryErrors.forbidden("Plugin memory write lacks a verified plugin identity", { key: "common.error.forbidden" });
        if (!ports.scopes.boundSpaces(caller).includes(here)) throw memoryErrors.forbidden("Plugin lacks memory permission", { key: "workbench.memory.error.plugin-forbidden" });
        return commit(caller, { ...place, text: request.text, kind: request.kind ?? "preference", applies: request.applies ?? {}, expires_at: request.expires_at ?? null,
          classificationMeta: requestedMemoryClassification(caller, request.expires_at ?? null, request.classification), source: "plugin", basis: "explicit", evidence: [],
          approved_by: { by: "policy", policy: `plugin:${caller.plugin_id}`, version: 1 }, ...(request.replaces ? { replaces: request.replaces } : {}) });
      }
      if (!caller.person && !said) throw memoryErrors.invalid("Direct memory write requires the original user statement", { key: "workbench.memory.error.original-required" });
      const inProjects = !place.character && spaces.every(space => switchesOf(space).scope === "project");
      return commit(caller, { ...place, text: request.text, kind: request.kind ?? (inProjects ? "convention" : "preference"), applies: request.applies ?? {}, expires_at: request.expires_at ?? null,
        classificationMeta: requestedMemoryClassification(caller, request.expires_at ?? null, request.classification),
        source: caller.person ? "manual" : "said", basis: "explicit",
        evidence: [...(said ? [{ kind: "said" as const, text: said, ...saidInWork(caller), at: stamp.at }] : []),
          ...(request.rests_on ? [{ kind: "object" as const, ref: { kind: request.rests_on.kind, id: request.rests_on.id, project_id: here === PERSONAL_SPACE_PROJECT_ID ? null : here }, at: stamp.at }] : [])],
        approved_by: { by: "person" }, ...(request.replaces ? { replaces: request.replaces } : {}), said,
        ...(options.originals ? { originals: options.originals } : {}), ...(options.sources ? { sources: options.sources } : {}) });
    },
    offer: async (caller: MemoryCaller, input: { text: string; kind: MemoryKind; applies?: MemoryApplies; basis: MemoryBasis; why: string;
      evidence?: MemoryEvidenceInput[]; from: MemoryCandidate["from"]; supersedes?: string | null; candidate_id?: string; candidate_version?: number }): Promise<MemoryWriteResult> => {
      assertFormationFacts(input.basis, input.evidence);
      caller = ports.operations.caller({ ...caller, source_use: "learning" });
      const note = input.candidate_id ? ports.ledger.candidates(caller.actor_id).find(item => item.candidate_id === input.candidate_id) : undefined;
      const card = ports.cards.chosen(caller, note?.card_id);
      return commit(caller, { spaces: card?.everywhere && !input.supersedes ? [MEMORY_EVERYWHERE] : [spaceOf(caller)], card_id: card?.card_id ?? null, text: input.text, kind: input.kind, applies: input.applies ?? {}, expires_at: note?.formal_expires_at ?? null, source: "auto", basis: input.basis,
        classificationMeta: newMemoryClassification(caller, null), evidence: input.evidence ?? [],
        approved_by: { by: "policy", policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION }, why: input.why, from: input.from,
        ...(input.supersedes ? { replaces: input.supersedes } : {}), ...(input.candidate_id ? { candidate_id: input.candidate_id } : {}), ...(note?.check_first ? { check_first: true } : {}),
        ...(input.candidate_version === undefined ? {} : { candidate_version: input.candidate_version }) });
    },
    change: changes.change,
    eraseAgain: changes.eraseAgain,
    eraseMessages: changes.eraseMessages,
    undo: changes.undo,
    signal: (caller: MemoryCaller, report: MemorySignalReport) => reportSignal(ports, caller, report),
  };
}
