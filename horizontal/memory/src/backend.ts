import type {
  AgentMemoryEntry, AgentMemoryCandidateEntry, AgentMemoryCapability, AgentMemoryCandidateCapability,
  AgentMemoryMutation, AgentMemoryChange, AgentMemoryMeta, AgentMemoryPageQuery, AgentMemoryPage,
  AgentMemoryScopePreview, AgentMemoryBatchPreview, AgentMemoryClearResult, AgentMemoryFormationInput, AgentMemoryFormationResult,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryApproval, MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryCaller } from "./service.js";

/** The SDK owns current contents and versions; Molis only translates its personal scope name. */
export type MemoryBackendEntry = Omit<AgentMemoryEntry, "scope" | "owner">;
export type MemoryBackendCandidate = Omit<AgentMemoryCandidateEntry, "scope" | "owner">;
type Scoped<T> = Omit<T, "scope"> & { scope: MemoryScope };
type Formal = { scope: MemoryScope; owner: string; memory_id: string } & AgentMemoryMutation;
type Candidate = { scope: MemoryScope; owner: string; candidate_id: string } & AgentMemoryMutation;
export type MemoryFormationInput = Omit<AgentMemoryFormationInput, "slots" | "context"> & {
  slots?: readonly Scoped<NonNullable<AgentMemoryFormationInput["slots"]>[number]>[];
  context?: { work_title?: string; replaying?: boolean;
    existing: readonly Scoped<NonNullable<AgentMemoryFormationInput["context"]>["existing"][number]>[];
    pending: readonly Scoped<NonNullable<AgentMemoryFormationInput["context"]>["pending"][number]>[] };
};
export interface MemoryBackendPort {
  rank: import("@molis-ai/molis-work-contracts/services/search").RankTextCandidates;
  previewSessionPurge?(input: Parameters<NonNullable<AgentMemoryCapability["previewSessionPurge"]>>[0]): Promise<import("@molis-ai/molis-work-contracts/services/memory").MemorySessionPurgePage<string>>;
  purgeSessionTarget?(input: import("@molis-ai/molis-work-contracts/services/memory").MemorySessionPurgeTarget & { signal?: AbortSignal }): Promise<void>;
  withCaller(caller: MemoryCaller): MemoryBackendPort;
  observeWrites(): Promise<() => void>;
  list(scope: MemoryScope, owner: string): Promise<MemoryBackendEntry[]>;
  page(input: Scoped<AgentMemoryPageQuery>): Promise<Omit<AgentMemoryPage, "items"> & { items: MemoryBackendEntry[] }>;
  write(input: Scoped<Parameters<AgentMemoryCapability["write"]>[0]>): Promise<MemoryBackendEntry>;
  update(input: Formal & { change: AgentMemoryChange }): Promise<MemoryBackendEntry>;
  history(input: Scoped<Parameters<AgentMemoryCapability["history"]>[0]>): Promise<Omit<Awaited<ReturnType<AgentMemoryCapability["history"]>>, "scope"> & { scope: MemoryScope }>;
  restore(input: Formal & { version: number; note?: string }): Promise<MemoryBackendEntry>;
  renew(input: Formal & { expires_at_ms: number }): Promise<MemoryBackendEntry>;
  setMeta(input: Formal & { meta: AgentMemoryMeta }): Promise<MemoryBackendEntry>;
  disable(input: Formal & { reason: string }): Promise<MemoryBackendEntry>;
  resume(input: Formal): Promise<MemoryBackendEntry>;
  previewMutation(input: Scoped<Parameters<AgentMemoryCapability["previewMutation"]>[0]>): Promise<void>;
  tombstone(input: Formal): Promise<MemoryBackendEntry>;
  remove(input: Formal): Promise<void>;
  candidates: MemoryCandidatePort;
  screen?(text: string): Promise<{ hold: boolean; reasons: string[]; redacted: string; vendor_key: boolean }>;
  previewBatch(input: Scoped<Parameters<AgentMemoryCapability["previewBatch"]>[0]>): Promise<AgentMemoryBatchPreview>;
  applyBatch(input: Parameters<AgentMemoryCapability["applyBatch"]>[0]): Promise<AgentMemoryClearResult>;
  previewScope(scope: MemoryScope, owner: string): Promise<AgentMemoryScopePreview>;
  clearScope(input: Scoped<Parameters<AgentMemoryCapability["clearScope"]>[0]>): Promise<AgentMemoryClearResult>;
}
export interface MemoryCandidatePort {
  form(input: MemoryFormationInput): Promise<AgentMemoryFormationResult>;
  propose(input: Scoped<Parameters<AgentMemoryCandidateCapability["propose"]>[0]>): Promise<MemoryBackendCandidate>;
  list(scope: MemoryScope, owner: string): Promise<MemoryBackendCandidate[]>;
  get(input: Scoped<Parameters<AgentMemoryCandidateCapability["get"]>[0]>): Promise<MemoryBackendCandidate | undefined>;
  accept(input: Candidate & { text?: string; origin?: string; meta?: AgentMemoryMeta }): Promise<MemoryBackendEntry>;
  promote(input: Candidate & { policy: string; version: number; origin?: string; meta?: AgentMemoryMeta }): Promise<MemoryBackendEntry>;
  settleInto(input: { scope: MemoryScope; owner: string; candidate_id: string; candidate_expected_version: number;
    operation_id: string; signal?: AbortSignal; target: { memory_id: string; expected_version: number; change: AgentMemoryChange }; by: MemoryApproval }): Promise<MemoryBackendEntry>;
  /** Gives up a pending suggestion (by a person or because it lapsed); retrying the same operation confirms it. */
  close(input: Candidate): Promise<void>;
}

/**
 * A space whose read the App refuses as a whole (one question per operation: a caller that may not read it, or an accepted
 * forgetting there still being cleaned up) contributes nothing to a read across several spaces. The refusal stands.
 */
export async function refusedAsNothing<T>(read: Promise<readonly T[]>): Promise<readonly T[]> {
  try { return await read; }
  catch (error) {
    if ((error as { code?: string }).code === "MEMORY_SCOPE_DENIED") return [];
    throw error;
  }
}
