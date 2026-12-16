import type { AgentMemoryMeta } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isMemoryScene, MEMORY_FORMAL_KINDS, memorySceneOfCaller, type MemoryChangeRequest } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryErrors } from "./errors.js";
import type { MemoryCaller } from "./service.js";

/** A historical fact only; current authority, expiry and Session access remain SDK decisions. */
export function completeRevisionSnapshot(revision: { origin?: string; meta?: AgentMemoryMeta; snapshot?: { origin: string; meta: AgentMemoryMeta } }): boolean {
  const origin = revision.snapshot ? revision.snapshot.origin : revision.origin;
  const meta = revision.snapshot ? revision.snapshot.meta : revision.meta;
  const classification = meta?.classification;
  if (!meta || typeof origin !== "string" || !classification || !MEMORY_FORMAL_KINDS.some(kind => kind === meta.kind)
    || !Array.isArray(classification.scenes) || !classification.scenes.length || classification.scenes.length > 3
    || new Set(classification.scenes).size !== classification.scenes.length || classification.scenes.some(scene => !isMemoryScene(scene))
    || !["long-term", "short-term", "session"].includes(classification.lifecycle)) return false;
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

/** Explicit write classification, with a Session identity only from the person's protected binding. */
export function requestedMemoryClassification(caller: MemoryCaller, expiresAt: string | null,
  target?: { scenes: string[]; lifecycle: "long-term" | "short-term" | "session" }): Pick<AgentMemoryMeta, "classification" | "session_ref"> {
  if (!target) return newMemoryClassification(caller, expiresAt);
  if (!Array.isArray(target.scenes) || !target.scenes.length || target.scenes.length > 3 || new Set(target.scenes).size !== target.scenes.length
    || target.scenes.some(scene => !isMemoryScene(scene)) || !["long-term", "short-term", "session"].includes(target.lifecycle))
    throw memoryErrors.invalid("Invalid memory scene or retention", { key: "workbench.memory.error.classification-required" });
  if (target.lifecycle === "short-term" && expiresAt === null) throw memoryErrors.invalid("Short-term memory requires an expiry", { key: "workbench.settings-memory.short-term-memories-need-future-expiry-time" });
  if (target.lifecycle === "session" && (!caller.person || !caller.memory_session)) throw memoryErrors.forbidden("Session memory requires the original human binding", { key: "workbench.memory.error.session-only" });
  return { classification: { scenes: [...target.scenes], lifecycle: target.lifecycle },
    ...(target.lifecycle === "session" ? { session_ref: { kind: "session" as const, id: caller.memory_session!.session.session_id, revision: 1 } } : {}) };
}

/** Classification for a new App input only. Existing records and imports never pass through these defaults. */
export function newMemoryClassification(caller: MemoryCaller, expiresAt: string | null): Pick<AgentMemoryMeta, "classification"> {
  // Match the Host's trusted caller binding; text, kind and scope do not establish a scene.
  const scene = memorySceneOfCaller(caller);
  if (!isMemoryScene(scene)) throw memoryErrors.invalid("Unknown scene for new memory", { key: "common.error.invalid" });
  if (expiresAt !== null && !Number.isFinite(Date.parse(expiresAt))) throw memoryErrors.invalid("Cannot infer retention from an invalid expiry", { key: "workbench.settings-memory.choose-valid-expiry-time" });
  return { classification: { scenes: [scene], lifecycle: expiresAt === null ? "long-term" : "short-term" } };
}

/** An explicit correction never supplies new-input defaults or changes hidden canonical constraints. */
export function correctedMemoryMeta(previous: AgentMemoryMeta, request: MemoryChangeRequest, now: Date, caller?: MemoryCaller): AgentMemoryMeta {
  const target = request.classification;
  if (!request.kind || !MEMORY_FORMAL_KINDS.includes(request.kind))
    throw memoryErrors.invalid("Missing memory kind", { key: "workbench.memory.error.kind-required" });
  if (!target || Object.keys(target).some(key => !["scenes", "lifecycle"].includes(key)) || !Array.isArray(target.scenes)
    || !target.scenes.length || target.scenes.length > 3 || new Set(target.scenes).size !== target.scenes.length
    || target.scenes.some(scene => !isMemoryScene(scene)) || !["long-term", "short-term", "session"].includes(target.lifecycle))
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
