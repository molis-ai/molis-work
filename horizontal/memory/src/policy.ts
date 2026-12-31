import type { AgentMemoryMeta } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  isMemoryScene, MEMORY_FORMAL_KINDS, memorySceneOfCaller,
  type MemoryBasis, type MemoryChangeRequest, type MemoryEvidenceInput,
} from "@molis-ai/molis-work-contracts/services/memory";
import { isIsoTimestamp } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { quotedFrom } from "./spoken.js";
import { memoryErrors, type MemoryBackendCandidate, type MemoryCaller } from "./support.js";
import { looksLikeInstruction } from "./text.js";

/** New automatic changes record this rule; an existing entry keeps the version that approved it. */
export const MEMORY_GATE_POLICY = "memory.write-gate";
export const MEMORY_GATE_VERSION = 1;
export const MEMORY_GATE_RULE = `Auto-remember · Rule v${MEMORY_GATE_VERSION}`;
export const memoryGateRuleText = (): string =>
  tryUiText("workbench.memory.rule.gate", { version: MEMORY_GATE_VERSION }) ?? MEMORY_GATE_RULE;

/** Automatic maintenance (upkeep / Dreaming) changes record their structured policy version alongside triggering evidence. */
export const MEMORY_UPKEEP_POLICY = "memory.upkeep";
export const MEMORY_UPKEEP_VERSION = 1;
export const MEMORY_UPKEEP_RULE = `Upkeep · Rule v${MEMORY_UPKEEP_VERSION}`;
export const memoryUpkeepRuleText = (): string =>
  tryUiText("workbench.memory.rule.upkeep", { version: MEMORY_UPKEEP_VERSION }) ?? MEMORY_UPKEEP_RULE;

/** Read-side unknown facts cannot enter formation as asserted evidence. */
export function assertFormationFacts(basis: MemoryBasis, evidence: readonly MemoryEvidenceInput[] = []): void {
  if (!["explicit", "repeated", "inferred"].includes(basis) || evidence.some(item => !item
    || !["said", "object", "work", "signal"].includes(item.kind) || !isIsoTimestamp(item.at)
    || item.ref !== undefined && (!item.ref || typeof item.ref !== "object" || typeof item.ref.kind !== "string" || typeof item.ref.id !== "string")))
    throw memoryErrors.invalid("Invalid basis or missing evidence type or timestamp", { key: "common.error.invalid" });
}

/** The person's words a suggestion drawn out of their work rests on, each found in one of their messages by the runtime before it took it. */
export const quotesOf = (meta: AgentMemoryMeta): string[] => (meta.evidence ?? []).flatMap(one => one.kind === "source-quote" && one.text ? [one.text] : []);
/** Why something is not kept by itself while the person has that off. */
export const autoOffText = (): string => tryUiText("workbench.memory.hold.auto-off") ?? "Auto-remember is turned off, so please review first";

/**
 * Why what was drawn out of the person's own words waits for them; null when it takes effect by itself (decision 122 ①, ⑤). It rests on
 * words they really sent, checked here and not taken from the model, and it reads like no instruction to an AI. `originals` are only
 * messages the person wrote: what a page, a mail, a tool or the AI said is never among them.
 */
export function automaticMemoryHold({ text, quotes, originals, enabled }: { text: string; quotes: readonly string[]; originals: readonly string[]; enabled: boolean }): string | null {
  for (const words of [text, ...quotes]) { const instruction = looksLikeInstruction(words); if (instruction) return instruction; }
  if (!quotes.length || !quotes.every(quote => quotedFrom(quote, originals)))
    return tryUiText("workbench.memory.hold.unquoted") ?? "It does not rest on words you sent, so it needs your approval before taking effect";
  return enabled ? null : autoOffText();
}

// R8 product preset MEM-21 (inventory A2 #42): an unaccepted candidate expires after 14 days.
export const CANDIDATE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** Formation already bounds this SDK deadline; reads never recreate it from the ledger's timestamp. */
export const candidateExpired = (candidate: MemoryBackendCandidate, now: number): boolean =>
  candidate.meta.expires_at_ms !== undefined && candidate.meta.expires_at_ms <= now;

/* ---- Classification & session binding ---- */

const isValidClassification = (value: { scenes?: unknown; lifecycle?: unknown } | undefined): value is { scenes: string[]; lifecycle: "long-term" | "short-term" | "session" } =>
  !!value && Array.isArray(value.scenes) && value.scenes.length > 0 && value.scenes.length <= 3
  && new Set(value.scenes).size === value.scenes.length && value.scenes.every(scene => isMemoryScene(scene))
  && typeof value.lifecycle === "string" && ["long-term", "short-term", "session"].includes(value.lifecycle);

/** A historical fact only; current authority, expiry and Session access remain SDK decisions. */
export function completeRevisionSnapshot(revision: { origin?: string; meta?: AgentMemoryMeta; snapshot?: { origin: string; meta: AgentMemoryMeta } }): boolean {
  const origin = revision.snapshot ? revision.snapshot.origin : revision.origin;
  const meta = revision.snapshot ? revision.snapshot.meta : revision.meta;
  const classification = meta?.classification;
  if (!meta || typeof origin !== "string" || !MEMORY_FORMAL_KINDS.some(kind => kind === meta.kind) || !isValidClassification(classification)) return false;
  if (classification.lifecycle === "session" && (!meta.session_ref || meta.session_ref.kind !== "session" || !meta.session_ref.id
    || !Number.isSafeInteger(meta.session_ref.revision) || meta.session_ref.revision < 1)) return false;
  return meta.expires_at_ms === undefined ? classification.lifecycle !== "short-term" : Number.isFinite(new Date(meta.expires_at_ms).getTime());
}

export function belongsToMemorySession(caller: MemoryCaller, meta: AgentMemoryMeta): boolean {
  const binding = caller.memory_session;
  return !binding || meta.classification?.lifecycle === "session" && meta.session_ref?.kind === "session"
    && meta.session_ref.id === binding.session.session_id && meta.session_ref.revision === 1;
}

export function assertManagedMemorySession(caller: MemoryCaller, meta: AgentMemoryMeta): void {
  if (meta.session_ref || meta.classification?.lifecycle === "session") {
    if (caller.person && !caller.memory_session || !belongsToMemorySession(caller, meta))
      throw memoryErrors.forbidden("Session memory belongs to its original session", { key: "workbench.memory.error.session-only" });
  }
}

/** Classification for a new App input only. Existing records and imports never pass through these defaults. */
export function newMemoryClassification(caller: MemoryCaller, expiresAt: string | null): Pick<AgentMemoryMeta, "classification"> {
  // Match the Host's trusted caller binding; text, kind and scope do not establish a scene.
  const scene = memorySceneOfCaller(caller);
  if (!isMemoryScene(scene)) throw memoryErrors.invalid("Unknown scene for new memory", { key: "common.error.invalid" });
  if (expiresAt !== null && !Number.isFinite(Date.parse(expiresAt))) throw memoryErrors.invalid("Cannot infer retention from an invalid expiry", { key: "workbench.settings-memory.choose-valid-expiry-time" });
  return { classification: { scenes: [scene], lifecycle: expiresAt === null ? "long-term" : "short-term" } };
}

/** Explicit write classification, with a Session identity only from the person's protected binding. */
export function requestedMemoryClassification(caller: MemoryCaller, expiresAt: string | null,
  target?: { scenes: string[]; lifecycle: "long-term" | "short-term" | "session" }): Pick<AgentMemoryMeta, "classification" | "session_ref"> {
  if (!target) return newMemoryClassification(caller, expiresAt);
  if (!isValidClassification(target))
    throw memoryErrors.invalid("Invalid memory scene or retention", { key: "workbench.memory.error.classification-required" });
  if (target.lifecycle === "short-term" && expiresAt === null) throw memoryErrors.invalid("Short-term memory requires an expiry", { key: "workbench.settings-memory.short-term-memories-need-future-expiry-time" });
  if (target.lifecycle === "session" && (!caller.person || !caller.memory_session)) throw memoryErrors.forbidden("Session memory requires the original human binding", { key: "workbench.memory.error.session-only" });
  return { classification: { scenes: [...target.scenes], lifecycle: target.lifecycle },
    ...(target.lifecycle === "session" ? { session_ref: { kind: "session" as const, id: caller.memory_session!.session.session_id, revision: 1 } } : {}) };
}

/** Kept until a day is short-term and kept for good is long-term, however that was chosen; a session's own memory stays the session's. */
export function keptUntil(meta: AgentMemoryMeta, expiresAt: string | null | undefined): AgentMemoryMeta {
  const { classification } = meta;
  if (expiresAt === undefined || !classification || classification.lifecycle === "session") return meta;
  return { ...meta, classification: { ...classification, lifecycle: expiresAt === null ? "long-term" : "short-term" } };
}

const MAY_CHANGE = "check", FIRST = "first";
/** The classification key saying a memory may have changed since: whoever uses it looks first at how things are now (用前先查). */
export const MEMORY_MAY_CHANGE = { id: MAY_CHANGE, label: "May have changed", cardinality: "many" as const, values: [{ id: FIRST, label: "Check first" }] };
export const checkFirst = (meta: AgentMemoryMeta): boolean => !!meta.classification?.extra?.[MAY_CHANGE]?.includes(FIRST);
const ALWAYS = "always", ON = "on";
/** The classification key saying every round is given a memory from the start (每次都参考). Only the person sets it. */
export const MEMORY_ALWAYS = { id: ALWAYS, label: "Given every round", cardinality: "many" as const, values: [{ id: ON, label: "On" }] };
export const isAlways = (meta: AgentMemoryMeta): boolean => !!meta.classification?.extra?.[ALWAYS]?.includes(ON);
export function givenAlways(meta: AgentMemoryMeta, on: boolean): AgentMemoryMeta {
  const { classification } = meta;
  if (!classification || isAlways(meta) === on) return meta;
  const { [ALWAYS]: _always, ...others } = classification.extra ?? {}, extra = on ? { ...others, [ALWAYS]: [ON] } : others, { extra: _extra, ...rest } = classification;
  return { ...meta, classification: { ...rest, ...(Object.keys(extra).length ? { extra } : {}) } };
}
const LAYER = "layer", MATTER = "matter";
export const PATTERN = "pattern";
/** The classification key saying a memory was not noted from one round: `matter` is the account of what took several (`matters.ts`), `pattern` sums up several memories (`patterns.ts`). */
export const MEMORY_LAYER = { id: LAYER, label: "How it came about", cardinality: "many" as const, values: [{ id: MATTER, label: "Account of a matter" }, { id: PATTERN, label: "Summed up from several" }] };
export const isMatter = (meta: AgentMemoryMeta): boolean => !!meta.classification?.extra?.[LAYER]?.includes(MATTER);
/** The same without that mark: what it rests on does not come along to another Home. */
export const withoutPattern = (classification: AgentMemoryMeta["classification"]): AgentMemoryMeta["classification"] => {
  if (!classification?.extra?.[LAYER]?.includes(PATTERN)) return classification;
  const { [LAYER]: layers, ...extra } = classification.extra, rest = layers!.filter(one => one !== PATTERN);
  return { ...classification, extra: { ...extra, ...(rest.length ? { [LAYER]: rest } : {}) } };
};
export const isPattern = (meta: AgentMemoryMeta): boolean => !!meta.classification?.extra?.[LAYER]?.includes(PATTERN);
/** How long something drawn out of work holds, whether it may have changed by the time it is used, and whether it is the account of a matter. */
export function drawnMeta(meta: AgentMemoryMeta, drawn: { expires_at: string | null; check_first?: boolean; matter?: boolean }): AgentMemoryMeta {
  const kept = keptUntil(meta, drawn.expires_at), { classification } = kept;
  return !drawn.check_first && !drawn.matter || !classification ? kept : { ...kept, classification: { ...classification,
    extra: { ...classification.extra, ...(drawn.check_first ? { [MAY_CHANGE]: [FIRST] } : {}), ...(drawn.matter ? { [LAYER]: [MATTER] } : {}) } } };
}

/** An explicit correction never supplies new-input defaults or changes hidden canonical constraints. */
export function correctedMemoryMeta(previous: AgentMemoryMeta, request: MemoryChangeRequest, now: Date, caller?: MemoryCaller): AgentMemoryMeta {
  const target = request.classification;
  if (!request.kind || !MEMORY_FORMAL_KINDS.includes(request.kind))
    throw memoryErrors.invalid("Missing memory kind", { key: "workbench.memory.error.kind-required" });
  if (!target || Object.keys(target).some(key => !["scenes", "lifecycle"].includes(key)) || !isValidClassification(target))
    throw memoryErrors.invalid("Invalid scene or retention for reclassification", { key: "workbench.memory.error.classification-required" });
  if (previous.session_ref || previous.classification?.lifecycle === "session") {
    if (!caller?.person || !caller.memory_session) throw memoryErrors.invalid("Session memory edit requires the original binding", { key: "workbench.memory.error.session-only" });
    assertManagedMemorySession(caller, previous);
  }
  if (target.lifecycle === "session" && (!caller?.person || !caller.memory_session)) throw memoryErrors.forbidden("Session memory requires the original human binding", { key: "workbench.memory.error.session-only" });
  if (previous.expires_at_ms !== undefined && previous.expires_at_ms <= now.getTime()) throw memoryErrors.invalid("Expired memory must be renewed before editing", { key: "workbench.memory.error.renew-first" });
  if (request.expires_at !== undefined && request.expires_at !== null && typeof request.expires_at !== "string") throw memoryErrors.invalid("Invalid memory expiry", { key: "workbench.settings-memory.choose-valid-expiry-time" });
  const expires = request.expires_at === undefined ? previous.expires_at_ms : request.expires_at === null ? undefined : Date.parse(request.expires_at);
  if (expires !== undefined && (!Number.isFinite(expires) || expires <= now.getTime())) throw memoryErrors.invalid("Memory expiry must be in the future", { key: "workbench.memory.error.future-expiry" });
  if (target.lifecycle === "short-term" && expires === undefined) throw memoryErrors.invalid("Short-term memory requires an expiry", { key: "workbench.settings-memory.short-term-memories-need-future-expiry-time" });
  const { expires_at_ms: _oldExpiry, session_ref: _oldSession, ...retained } = previous;
  return { ...retained, kind: request.kind, classification: { scenes: [...target.scenes], lifecycle: target.lifecycle,
    ...(previous.classification?.extra ? { extra: structuredClone(previous.classification.extra) } : {}) },
    ...(expires === undefined ? {} : { expires_at_ms: expires }),
    ...(target.lifecycle === "session" ? { session_ref: { kind: "session" as const, id: caller!.memory_session!.session.session_id, revision: 1 } } : {}) };
}
