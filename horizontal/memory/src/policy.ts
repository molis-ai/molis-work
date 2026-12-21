import type { AgentMemoryClassPolicy, AgentMemoryMeta } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  isMemoryScene, MEMORY_FORMAL_KINDS, MEMORY_LIFECYCLES, memorySceneOfCaller,
  type MemoryBasis, type MemoryChangeRequest, type MemoryClassRestriction, type MemoryEvidenceInput,
  type MemoryKind, type MemoryPrefs, type MemoryScope,
} from "@molis-ai/molis-work-contracts/services/memory";
import { isIsoTimestamp } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { memoryErrors, type MemoryBackendCandidate, type MemoryCaller } from "./support.js";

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

/** Product approval only. Source verification, permissions and candidate persistence stay with the Service. */
export function automaticMemoryHold(kind: MemoryKind, basis: MemoryBasis | null, enabled: boolean): string | null {
  if (basis !== "repeated") return tryUiText("workbench.memory.hold.inferred") ?? "Inferred from work, so it needs your approval before taking effect";
  if (kind !== "preference" && kind !== "convention") return kind === "fact"
    ? tryUiText("workbench.memory.hold.fact") ?? "Background facts follow their original source and go stale easily, so please review first"
    : tryUiText("workbench.memory.hold.experience") ?? "Please review whether this experience applies to future work";
  if (!enabled) return tryUiText("workbench.memory.hold.auto-off") ?? "Auto-remember is turned off, so please review first";
  return null;
}

// R8 product preset MEM-21 (inventory A2 #42): an unaccepted candidate expires after 14 days.
export const CANDIDATE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** Formation already bounds this SDK deadline; reads never recreate it from the ledger's timestamp. */
export const candidateExpired = (candidate: MemoryBackendCandidate, now: number): boolean =>
  candidate.meta.expires_at_ms !== undefined && candidate.meta.expires_at_ms <= now;

/* ---- Class restrictions ---- */

/** Trusted caller and canonical classification only; no permission or default classification is inferred. */
export interface MemoryClassContext { consumer: string; current_scene: string }
export interface MemoryClassTarget {
  kind?: string;
  classification?: { scenes: readonly string[]; lifecycle: string } | null;
}

function matchesRestriction(row: MemoryClassRestriction, context: MemoryClassContext, target: MemoryClassTarget): boolean {
  const selector = row.selector;
  return selector.consumer === context.consumer && selector.current_scene === context.current_scene
    && (selector.kind === undefined || selector.kind === target.kind)
    && (selector.lifecycle === undefined || selector.lifecycle === target.classification?.lifecycle)
    && (selector.scene === undefined || (selector.scene === context.current_scene || selector.scene === "common")
      && target.classification?.scenes.includes(selector.scene) === true);
}

/** Only the new read restriction; callers still intersect old authorization and any frozen Run restrictions. */
export function memoryClassReadAllowed(restrictions: readonly MemoryClassRestriction[], context: MemoryClassContext,
  target: MemoryClassTarget, mode: "explicit" | "task" | "resident"): boolean {
  return restrictions.every(row => !matchesRestriction(row, context, target)
    || row.read === "inherit" || row.read === "explicit-only" && mode === "explicit");
}

/** Automatic formation is independent of read. This does not authorize human or plugin explicit saves. */
export function memoryClassFormationAllowed(restrictions: readonly MemoryClassRestriction[], context: MemoryClassContext,
  target: MemoryClassTarget): boolean {
  return restrictions.every(row => !matchesRestriction(row, context, target) || row.form === "inherit");
}

/** Conservative existence check before an automatic read; unknown classification never becomes common. */
export function memoryClassReadPossible(restrictions: readonly MemoryClassRestriction[], context: MemoryClassContext,
  mode: "explicit" | "task" | "resident", filter: { kinds?: readonly string[]; scenes?: readonly string[]; lifecycles?: readonly string[] } = {}): boolean {
  const kinds = filter.kinds ?? MEMORY_FORMAL_KINDS;
  const scenes = [context.current_scene, "common"].filter(scene => !filter.scenes || filter.scenes.includes(scene));
  const lifecycles = filter.lifecycles ?? MEMORY_LIFECYCLES;
  const readable = (target: MemoryClassTarget) => memoryClassReadAllowed(restrictions, context, target, mode);
  if (!filter.scenes && !filter.lifecycles && (filter.kinds ? kinds.some(kind => readable({ kind })) : readable({}))) return true;
  return kinds.some(kind => scenes.some(scene => lifecycles.some(lifecycle => readable({ kind, classification: { scenes: [scene], lifecycle } }))));
}

type ClassCaller = {
  consumer: string; current_scene?: string; plugin_id?: string | null; session_id?: string;
  purpose?: "management" | "task"; person?: boolean; class_restrictions?: AgentMemoryClassPolicy;
};

/** Intersect current settings with this invocation's original Run recipe; neither side grants authority. */
export function callerClassAllowed(prefs: MemoryPrefs, caller: ClassCaller, scope: MemoryScope,
  target: MemoryClassTarget, mode: "explicit" | "task" | "resident" | "formation"): boolean {
  if (caller.person && caller.purpose !== "task") return true;
  if (caller.session_id && !caller.class_restrictions) return false;
  const context = { consumer: caller.consumer, current_scene: memorySceneOfCaller(caller) }, policy = caller.class_restrictions;
  const allowed = (rows: readonly MemoryClassRestriction[]) => mode === "formation"
    ? memoryClassFormationAllowed(rows, context, target) : memoryClassReadAllowed(rows, context, target, mode);
  return allowed(prefs.class_restrictions) && (!policy || policy.policy_version === 1 && policy.taxonomy_version === 1
    && allowed(policy[scope === "personal" ? "personal" : "project"]));
}

/** Avoid a body scan when neither the original Run nor current rules allow any visible class. */
export function callerClassReadPossible(prefs: MemoryPrefs, caller: ClassCaller, scope: MemoryScope,
  mode: "explicit" | "task" | "resident"): boolean {
  if (caller.person && caller.purpose !== "task") return true;
  if (caller.session_id && !caller.class_restrictions) return false;
  const context = { consumer: caller.consumer, current_scene: memorySceneOfCaller(caller) };
  const frozen = caller.class_restrictions?.[scope === "personal" ? "personal" : "project"] ?? [];
  return memoryClassReadPossible([...prefs.class_restrictions, ...frozen], context, mode);
}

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
