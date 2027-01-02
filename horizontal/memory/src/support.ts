import type { Stats } from "node:fs";
import { ActionError, defineErrorCodes, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  AgentMemoryCandidateCapability, AgentMemoryCandidateEntry, AgentMemoryCapability, AgentMemoryCaller,
  AgentMemoryChange, AgentMemoryEntry, AgentMemoryFormationInput, AgentMemoryFormationResult,
  AgentMemoryMeta, AgentMemoryMutation, AgentMemoryPage, AgentMemoryPageQuery,
  AgentMemoryBatchPreview, AgentMemoryClearResult, AgentMemorySourceRef,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type {
  MemoryActor, MemoryApproval, MemoryChangeRecord, MemoryConsumer, MemoryLedgerPort, MemorySessionBinding,
  MemorySessionPurgePage, MemorySessionPurgeTarget,
} from "@molis-ai/molis-work-contracts/services/memory";
import { activeUiIntlLocale } from "@molis-ai/molis-work-plugin-sdk/ui";

export const memoryErrors = defineErrorCodes("memory", {
  invalid: "invalid", not_found: "not_found", forbidden: "forbidden", scope: "forbidden",
  limit: "conflict", conflict: "conflict", off: "invalid", unavailable: "unavailable",
  forgetting_invalid: "invalid",
  setting_invalid: "invalid", setting_conflict: "conflict",
});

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
  errorCode(error) === code;

/** One stored row that cannot be read, damaged or written in a newer shape. The rows next to it still can. */
export const isUnreadableRow = (error: unknown): boolean =>
  ["MEMORY_NOT_ACCEPTED", "MEMORY_META_INVALID", "REGISTRY_SHAPE_AHEAD"].some(code => isErrorCode(error, code));

/**
 * Words carrying a provider's key, found before anything is written. The store refuses them under this same code, as it does much
 * else (C-02): `details.outcome` is what tells this refusal, whose reason is known, from a write whose outcome is not.
 */
export const vendorKeyRefused = (message: string): ActionError =>
  new ActionError("MEMORY_NOT_ACCEPTED", message, { kind: "invalid", text_key: "workbench.memory.refused.vendor-key", details: { outcome: "refused" } });

export async function carriesVendorKey(backend: Pick<MemoryBackendPort, "withCaller">, caller: MemoryCaller, texts: readonly unknown[]): Promise<boolean> {
  const screened = await Promise.all(texts.map(one => typeof one === "string" && one !== "" ? backend.withCaller(caller).screen?.(one) : undefined));
  return screened.some(one => one?.vendor_key);
}
/** Without the messages that carry a provider's key. The runtime refuses a whole request over one of them (C-02): the others are still drawn on. */
export async function withoutKeys<Source extends { readonly text: string }>(backend: Pick<MemoryBackendPort, "withCaller">, caller: MemoryCaller, sources: readonly Source[]): Promise<Source[]> {
  const keyed = await Promise.all(sources.map(one => carriesVendorKey(backend, caller, [one.text])));
  return sources.filter((_, index) => !keyed[index]);
}
/** A new conversation goes by its whole first message until it is named. Where that carries a provider's key, a memory does not say which conversation it is from. */
export async function withoutKeyedTitle(backend: Pick<MemoryBackendPort, "withCaller">, caller: MemoryCaller): Promise<MemoryCaller> {
  if (!await carriesVendorKey(backend, caller, [caller.work?.title])) return caller;
  const { work: _work, ...rest } = caller;
  return rest;
}

export const optSignal = (signal?: AbortSignal): { signal?: AbortSignal } =>
  signal ? { signal } : {};

/** Clone and freeze caller identity while preserving the live AbortSignal. */
export function freezeCaller(caller: MemoryCaller): MemoryCaller {
  const { signal, ...identity } = caller;
  return Object.freeze({ ...structuredClone(identity), ...optSignal(signal) });
}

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
  /** Set only here, to remove for good one memory the person forgot a minute ago: nobody else finds it any more. */
  readonly leaving?: string;
  /** A trusted logical invocation; retries retain it and any persisted child operation identities. */
  operation_id?: string;
  signal?: AbortSignal;
  session_id?: string;
  /** When what it learns from was said: 无痕 asks whether that was during it. */
  said_at?: string;
  /** Serializable identity from the protected person's business entry; active controls stay with the Host. */
  memory_session?: MemorySessionBinding;
  current_scene?: string;
  /** The spaces this call reads: bound by the service for its own reads, or by the Host for a Run's. The person's own calls have none. */
  spaces?: readonly string[];
  /** What the person kept out of the conversation as this Run began (`AgentRecalledMemory.skipped`). Absent: as they have it now. */
  skipped?: readonly string[];
  /** What the work it reads for is about: a memory limited to a plugin or an object is read only where that holds. */
  facts?: AgentMemoryCaller["facts"];
  /** Set only here, for a read of the service's own; see `AgentMemoryCaller.screened`. */
  readonly screened?: true;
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
  /** The Assistant doing a piece of this plugin's work (`AgentRecalledMemory.for_plugin`). */
  for_plugin?: string;
  /** The work on whose behalf it asks (the Assistant's work, an Agent run), for provenance and 最近用于. */
  work?: { work_id: string; title?: string } | null;
  /** The person acting directly (settings, the panel's buttons) rather than a model on their behalf. */
  person?: boolean;
  /** The Character carrying this work, when one does: its own memories are used, and only by it. */
  character?: { id: string; title: string } | null;
}

/** Which Runtime session an original input belongs to; the Host owns the source identity format. */
export type MemorySourceSession = (ref: AgentMemorySourceRef) => string | undefined;

/** The SDK owns current contents and versions. Every memory of the person is kept in one place, which only the Host's adapter names. */
export type MemoryBackendEntry = Omit<AgentMemoryEntry, "scope" | "owner">;
export type MemoryBackendCandidate = Omit<AgentMemoryCandidateEntry, "scope" | "owner">;
type Placed<T> = Omit<T, "scope" | "owner">;
type Formal = { memory_id: string } & AgentMemoryMutation;
type Candidate = { candidate_id: string } & AgentMemoryMutation;
export type MemoryFormationInput = Omit<AgentMemoryFormationInput, "slots"> & { slots?: readonly Placed<NonNullable<AgentMemoryFormationInput["slots"]>[number]>[] };

export interface MemoryBackendPort {
  previewSessionPurge?(input: Parameters<NonNullable<AgentMemoryCapability["previewSessionPurge"]>>[0]): Promise<MemorySessionPurgePage>;
  purgeSessionTarget?(input: MemorySessionPurgeTarget & { signal?: AbortSignal }): Promise<void>;
  withCaller(caller: MemoryCaller): MemoryBackendPort;
  observeWrites(): Promise<() => void>;
  list(): Promise<MemoryBackendEntry[]>;
  page(input: Placed<AgentMemoryPageQuery>): Promise<Omit<AgentMemoryPage, "items"> & { items: MemoryBackendEntry[] }>;
  write(input: Placed<Parameters<AgentMemoryCapability["write"]>[0]>): Promise<MemoryBackendEntry>;
  update(input: Formal & { change: AgentMemoryChange }): Promise<MemoryBackendEntry>;
  history(input: Placed<Parameters<AgentMemoryCapability["history"]>[0]>): Promise<Placed<Awaited<ReturnType<AgentMemoryCapability["history"]>>>>;
  restore(input: Formal & { version: number; note?: string }): Promise<MemoryBackendEntry>;
  renew(input: Formal & { expires_at_ms: number }): Promise<MemoryBackendEntry>;
  setMeta(input: Formal & { meta: AgentMemoryMeta }): Promise<MemoryBackendEntry>;
  disable(input: Formal & { reason: string }): Promise<MemoryBackendEntry>;
  resume(input: Formal): Promise<MemoryBackendEntry>;
  previewMutation(input: Placed<Parameters<AgentMemoryCapability["previewMutation"]>[0]>): Promise<void>;
  tombstone(input: Formal): Promise<MemoryBackendEntry>;
  remove(input: Formal): Promise<void>;
  candidates: MemoryCandidatePort;
  screen?(text: string): Promise<{ hold: boolean; reasons: string[]; redacted: string; vendor_key: boolean }>;
  previewBatch(input: Placed<Parameters<AgentMemoryCapability["previewBatch"]>[0]>): Promise<AgentMemoryBatchPreview>;
  applyBatch(input: Parameters<AgentMemoryCapability["applyBatch"]>[0]): Promise<AgentMemoryClearResult>;
}

export interface MemoryCandidatePort {
  form(input: MemoryFormationInput): Promise<AgentMemoryFormationResult>;
  propose(input: Placed<Parameters<AgentMemoryCandidateCapability["propose"]>[0]>): Promise<MemoryBackendCandidate>;
  list(): Promise<MemoryBackendCandidate[]>;
  get(input: Placed<Parameters<AgentMemoryCandidateCapability["get"]>[0]>): Promise<MemoryBackendCandidate | undefined>;
  accept(input: Candidate & { text?: string; origin?: string; meta?: AgentMemoryMeta }): Promise<MemoryBackendEntry>;
  promote(input: Candidate & { policy: string; version: number; origin?: string; meta?: AgentMemoryMeta }): Promise<MemoryBackendEntry>;
  settleInto(input: {
    candidate_id: string; candidate_expected_version: number;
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
  /** Bind the spaces an already-authorized change touches to its Host invocation before any mutation or ledger write. */
  bindChangeTarget?(target: { spaces: readonly string[] }): void;
  /** Who may use the memories of which space, from the permission service. */
  access: import("./spaces.js").MemoryReaderAccess;
  /** The categories plugins and platform parts bring, and who opens each card. None are brought and any AI opens all when absent. */
  cards?: import("./cards.js").MemoryCardsPort;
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
  /** The conversations of the person's a session answers to, each by the ids its choice may be kept under (`AgentHandoutsPort.answersTo`). */
  answersTo?(sessionId: string): readonly (readonly string[])[] | undefined;
}

/**
 * A read the App refuses as a whole (a reader whose spaces are no longer all allowed) finds nothing. The refusal stands.
 */
export async function refusedAsNothing<T>(read: Promise<readonly T[]>): Promise<readonly T[]> {
  try { return await read; }
  catch (error) {
    if (isErrorCode(error, "MEMORY_SCOPE_DENIED")) return [];
    throw error;
  }
}

export function personOnly(caller: MemoryCaller, message: string): void {
  if (!caller.person) throw memoryErrors.forbidden(message, { key: "workbench.memory.error.person-only" });
}
