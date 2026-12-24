import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  AgentMemoryCandidateCapability, AgentMemoryCandidateEntry, AgentMemoryCapability, AgentMemoryCaller,
  AgentMemoryChange, AgentMemoryClassPolicy, AgentMemoryEntry, AgentMemoryFormationInput, AgentMemoryFormationResult,
  AgentMemoryMeta, AgentMemoryMutation, AgentMemoryPage, AgentMemoryPageQuery, AgentMemoryScopePreview,
  AgentMemoryBatchPreview, AgentMemoryClearResult, AgentMemorySourceRef,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type {
  MemoryActor, MemoryApproval, MemoryChangeRecord, MemoryConsumer, MemoryLedgerPort, MemoryScope, MemorySessionBinding,
  MemorySessionPurgePage, MemorySessionPurgeTarget,
} from "@molis-ai/molis-work-contracts/services/memory";
import type { RankTextCandidates } from "@molis-ai/molis-work-contracts/services/search";
import { activeUiIntlLocale } from "@molis-ai/molis-work-plugin-sdk/ui";

export const memoryErrors = defineErrorCodes("memory", {
  invalid: "invalid", not_found: "not_found", forbidden: "forbidden", scope: "forbidden",
  limit: "conflict", conflict: "conflict", off: "invalid", unavailable: "unavailable",
  forgetting_invalid: "invalid",
  setting_invalid: "invalid", setting_conflict: "conflict",
});
export type MemoryErrorCode = `memory.${keyof typeof memoryErrors}`;

/** Resolve an Intl locale tag from an explicit port setting or the active Host UI text context. */
export function resolveMemoryIntlLocale(locale?: string | (() => string | undefined)): string | undefined {
  const direct = typeof locale === "function" ? locale() : locale;
  return direct || activeUiIntlLocale();
}

export function formatMemoryDate(locale: string | (() => string | undefined) | undefined, timeZone: string | undefined, value: string | Date): string {
  return new Intl.DateTimeFormat(resolveMemoryIntlLocale(locale), { timeZone, dateStyle: "medium" }).format(typeof value === "string" ? new Date(value) : value);
}

/** Check whether an unknown thrown value carries a specific string `code`. */
export const isErrorCode = (error: unknown, code: string): boolean =>
  !!error && typeof error === "object" && "code" in error && (error as { code?: unknown }).code === code;

/** One stored row that cannot be read, damaged or written in a newer shape. The rows next to it still can. */
export const isUnreadableRow = (error: unknown): boolean =>
  ["MEMORY_NOT_ACCEPTED", "MEMORY_META_INVALID", "REGISTRY_SHAPE_AHEAD"].some(code => isErrorCode(error, code));

/**
 * Words carrying a provider's key, found before anything is written. The store refuses them under this same code, as it does much
 * else (C-02): `details.outcome` is what tells this refusal, whose reason is known, from a write whose outcome is not.
 */
export const vendorKeyRefused = (message: string): ActionError =>
  new ActionError("MEMORY_NOT_ACCEPTED", message, { kind: "invalid", text_key: "workbench.memory.refused.vendor-key", details: { outcome: "refused" } });

export const sdkScope = (scope: MemoryScope): "user" | "project" | "character" =>
  scope === "personal" ? "user" : scope;

export const optSignal = (signal?: AbortSignal): { signal?: AbortSignal } =>
  signal ? { signal } : {};

/** Clone and freeze caller identity while preserving the live AbortSignal. */
export function freezeCaller(caller: MemoryCaller): MemoryCaller {
  const { signal, ...identity } = caller;
  return Object.freeze({ ...structuredClone(identity), ...optSignal(signal) });
}

export const projectOf = (scope: MemoryScope, owner: string, project?: string | null): string | null =>
  scope === "project" ? owner : scope === "character" ? (project ?? null) : null;

/** A change of a forgotten memory: what happened and when, with nothing to read back or take back. */
export function withoutContent({ content: _content, trigger_evidence: _evidence, ...change }: MemoryChangeRecord): MemoryChangeRecord {
  return { ...change, text: "", reason: null, undoable: false, undo: null };
}

const FILE_STAT_KEYS = ["dev", "ino", "mode", "size", "mtimeMs", "ctimeMs", "nlink"] as const;
export const sameFileStat = (left: Stats, right: Stats): boolean =>
  FILE_STAT_KEYS.every(key => Reflect.get(left, key) === Reflect.get(right, key));

/** Who is asking, from the trusted Host context. Never read from input. */
export interface MemoryCaller {
  actor_id: string;
  /** The actor signed by the Host for this call. The local owner ID identifies whose store it is. */
  by?: MemoryActor;
  /** Set only here, when a save switches a memory off or an erase replaces one; see `AgentMemoryCaller.change`. */
  readonly change?: "disable" | "erase";
  /** With `change: "erase"`: the one memory this call may delete; see `AgentMemoryCaller.erase_target`. */
  readonly erase_target?: string;
  /** A trusted logical invocation; retries retain it and any persisted child operation identities. */
  operation_id?: string;
  signal?: AbortSignal;
  session_id?: string;
  /** Serializable identity from the protected person's business entry; active controls stay with the Host. */
  memory_session?: MemorySessionBinding;
  current_scene?: string;
  class_restrictions?: AgentMemoryClassPolicy;
  /** Local write-owner reconciliation/check only; never propagated into task reads. */
  candidate_access?: AgentMemoryCaller["candidate_access"];
  /** Host-only current Run explicit selection or addressed mutation; selection uses await Context dispatch. */
  context_selection?: boolean;
  purpose?: "management" | "task";
  /** Trusted source-owner check mode; never Action input or an authority grant. */
  source_use?: "explicit" | "learning";
  project_id: string | null;
  consumer: MemoryConsumer;
  plugin_id?: string | null;
  /** The work on whose behalf it asks (the Assistant's work, an Agent run), for provenance and 最近用于. */
  work?: { work_id: string; title: string } | null;
  /** The person acting directly (settings, the panel's buttons) rather than a model on their behalf. */
  person?: boolean;
  /** The Character carrying this work, when one does: its own memories are used, and only by it. */
  character?: { id: string; title: string } | null;
}

/** Which Runtime session an original input belongs to; the Host owns the source identity format. */
export type MemorySourceSession = (ref: AgentMemorySourceRef) => string | undefined;

/** The SDK owns current contents and versions; Molis only translates its personal scope name. */
export type MemoryBackendEntry = Omit<AgentMemoryEntry, "scope" | "owner">;
export type MemoryBackendCandidate = Omit<AgentMemoryCandidateEntry, "scope" | "owner">;
type Scoped<T> = Omit<T, "scope"> & { scope: MemoryScope };
type Formal = { scope: MemoryScope; owner: string; memory_id: string } & AgentMemoryMutation;
type Candidate = { scope: MemoryScope; owner: string; candidate_id: string } & AgentMemoryMutation;
export type MemoryFormationInput = Omit<AgentMemoryFormationInput, "slots" | "context"> & {
  slots?: readonly Scoped<NonNullable<AgentMemoryFormationInput["slots"]>[number]>[];
  context?: {
    work_title?: string;
    replaying?: boolean;
    existing: readonly Scoped<NonNullable<AgentMemoryFormationInput["context"]>["existing"][number]>[];
    pending: readonly Scoped<NonNullable<AgentMemoryFormationInput["context"]>["pending"][number]>[];
  };
};

export interface MemoryBackendPort {
  rank: RankTextCandidates;
  previewSessionPurge?(input: Parameters<NonNullable<AgentMemoryCapability["previewSessionPurge"]>>[0]): Promise<MemorySessionPurgePage<string>>;
  purgeSessionTarget?(input: MemorySessionPurgeTarget & { signal?: AbortSignal }): Promise<void>;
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
  settleInto(input: {
    scope: MemoryScope; owner: string; candidate_id: string; candidate_expected_version: number;
    operation_id: string; signal?: AbortSignal; target: { memory_id: string; expected_version: number; change: AgentMemoryChange }; by: MemoryApproval;
  }): Promise<MemoryBackendEntry>;
  /** Gives up a pending suggestion (by a person or because it lapsed); retrying the same operation confirms it. */
  close(input: Candidate): Promise<void>;
}

export interface MemoryPageLimits { defaultLimit: number; scanLimit: number }

export interface MemoryServicePorts {
  backend: MemoryBackendPort;
  managementPages?: Partial<MemoryPageLimits>;
  /** Bind exactly the immutable canonical union selected by the original formation algorithm. */
  bindFormationSources?(refs: readonly AgentMemorySourceRef[]): void | Promise<void>;
  ledger: MemoryLedgerPort;
  /** Bind the already-authorized change target to its Host invocation before any mutation or ledger write. */
  bindChangeTarget?(target: { scope: MemoryScope; owner: string; project: string | null }): void;
  /** Current App authority for ledger side effects; SDK absence is not a delete grant. */
  beforeEffect?(): void | Promise<void>;
  assertCurrent?(): void;
  /**
   * Bind this management command to every asset it edits. The Host rechecks them at the SDK and ledger write fences. `destructive`: the edit
   * cannot be taken back (an erase), and the Host asks the permission service as such.
   */
  bindEditTargets?(ids: readonly string[], effect?: "local_write" | "destructive"): void;
  now?: () => Date;
  /** When this process began to use the ledger: what was under way before is cut short. The service's own start when absent. */
  startedAt?: string;
  newId?: () => string;
  timeZone?: string;
  locale?: string | (() => string | undefined);
  projectTitle?(projectId: string): Promise<string | null>;
  /** `false` when nothing can be asked from it now: it is deleted, or in the trash. `null` when that cannot be told. */
  projectExists?(projectId: string): Promise<boolean | null>;
  /** The Runtime session an original input came from (the Host owns that identity): a session's page and clear include what was learned there. */
  sourceSession?: MemorySourceSession;
}

/**
 * A space whose read the App refuses as a whole (one question per operation: a caller that may not read it, or an accepted
 * forgetting there still being cleaned up) contributes nothing to a read across several spaces. The refusal stands.
 */
export async function refusedAsNothing<T>(read: Promise<readonly T[]>): Promise<readonly T[]> {
  try { return await read; }
  catch (error) {
    if (isErrorCode(error, "MEMORY_SCOPE_DENIED")) return [];
    throw error;
  }
}

/**
 * A Character's memories are kept per project (Prologue scope `character`, owner = this project and this Character):
 * what it learned in one project's work never reaches the same Character's work in another project (spec §5 isolation).
 */
export function characterOwner(projectId: string, characterId: string): string {
  return `pc-${createHash("sha256").update(`${projectId}\n${characterId}`).digest("hex").slice(0, 40)}`;
}

/** The Prologue owner of a scope for this caller, and the project whose switches govern it. */
export function placeOf(caller: MemoryCaller, scope: MemoryScope): { scope: MemoryScope; owner: string; project: string | null } {
  if (scope === "personal") return { scope, owner: caller.actor_id, project: null };
  if (scope === "character") {
    if (!caller.character) throw memoryErrors.scope("Character memory requires a character in this run", { key: "workbench.memory.error.no-character" });
    if (!caller.project_id) throw memoryErrors.scope("Character memory requires a project", { key: "workbench.memory.error.character-needs-project" });
    return { scope, owner: characterOwner(caller.project_id, caller.character.id), project: caller.project_id };
  }
  if (scope !== "project") throw memoryErrors.invalid("Unsupported memory scope", { key: "workbench.memory.error.scope-invalid" });
  if (!caller.project_id) throw memoryErrors.scope("Project memory requires a project", { key: "workbench.memory.error.no-project" });
  return { scope, owner: caller.project_id, project: caller.project_id };
}

export function personOnly(caller: MemoryCaller, message: string): void {
  if (!caller.person) throw memoryErrors.forbidden(message, { key: "workbench.memory.error.person-only" });
}
