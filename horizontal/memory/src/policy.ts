import type { MemoryBasis, MemoryEvidenceInput, MemoryKind } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryErrors } from "./errors.js";
import type { MemoryBackendCandidate } from "./backend.js";

/** New automatic changes record this rule; an existing entry keeps the version that approved it. */
export const MEMORY_GATE_POLICY = "memory.write-gate";
export const MEMORY_GATE_VERSION = 1;
export const MEMORY_GATE_RULE = `自动记住 · 规则 v${MEMORY_GATE_VERSION}`;

/** Automatic maintenance (upkeep / Dreaming) changes record their structured policy version alongside triggering evidence. */
export const MEMORY_UPKEEP_POLICY = "memory.upkeep";
export const MEMORY_UPKEEP_VERSION = 1;
export const MEMORY_UPKEEP_RULE = `整理 · 规则 v${MEMORY_UPKEEP_VERSION}`;

/** Read-side unknown facts cannot enter formation as asserted evidence. */
export function assertFormationFacts(basis: MemoryBasis, evidence: readonly MemoryEvidenceInput[] = []): void {
  if (!["explicit", "repeated", "inferred"].includes(basis) || evidence.some(item => !item
    || !["said", "object", "work", "signal"].includes(item.kind) || typeof item.at !== "string" || !Number.isFinite(Date.parse(item.at))
    || item.ref !== undefined && (!item.ref || typeof item.ref !== "object" || typeof item.ref.kind !== "string" || typeof item.ref.id !== "string")))
    throw memoryErrors.invalid("新记忆依据与证据需要明确类别和发生时间，不能使用未知旧事实");
}

/** Product approval only. Source verification, permissions and candidate persistence stay with the Service. */
export function automaticMemoryHold(kind: MemoryKind, basis: MemoryBasis | null, enabled: boolean): string | null {
  if (basis !== "repeated") return "只是从工作里推断出来的，需要你认可才会生效";
  if (kind !== "preference" && kind !== "convention") return kind === "fact"
    ? "背景事实以原资料为准，自动记住容易过时，先请你看一下"
    : "经验是否适用于以后需要你判断，先请你认可";
  if (!enabled) return "你关掉了“自动记住”，所以先请你认可";
  return null;
}

/** A suggestion left alone this long has gone quietly; a learned candidate waits no longer than this (one value for all three). */
// R8 product preset (MEM-21): an unaccepted candidate expires after this interval.
export const CANDIDATE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** Formation already bounds this SDK deadline; reads never recreate it from the ledger's timestamp. */
export const candidateExpired = (candidate: MemoryBackendCandidate, now: number): boolean =>
  candidate.meta.expires_at_ms !== undefined && candidate.meta.expires_at_ms <= now;
