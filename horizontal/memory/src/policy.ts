import type { MemoryBasis, MemoryEvidenceInput, MemoryKind } from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { memoryErrors } from "./errors.js";
import type { MemoryBackendCandidate } from "./backend.js";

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
    || !["said", "object", "work", "signal"].includes(item.kind) || typeof item.at !== "string" || !Number.isFinite(Date.parse(item.at))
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
