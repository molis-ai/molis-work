// ── agent-host-memory-formation.ts ──

/** A finite App-owned destination. The model selects its ID, never its identity or replacement version. */
export interface AgentMemoryFormationSlot {
  id: string;
  scope: AgentMemoryEntry["scope"];
  owner: string;
  origin: string;
  meta: Pick<AgentMemoryMeta, "kind" | "classification" | "namespace" | "session_ref" | "expires_at_ms" | "applies_when" | "source">;
  replacement?: { memory_id: string; expected_version: number };
}
/** One currently authorized learning snapshot, carried only in this call; it is not a source or an authorization grant. */
export interface AgentMemoryFormationContext {
  /** Existing operation identity; only used by deterministic filtering, never sent to the model. */
  replaying?: boolean;
  /** What the person said before in this conversation, for what the sources mean. Not evidence: a draft cannot cite it. */
  earlier?: readonly { text: string; occurred_at_ms: number }[];
  /** The cards what is drawn out may go on, and what belongs on each. */
  cards?: readonly import("./memory-cards.js").MemoryCardPlace[];
  /**
   * One account for each matter that took several rounds (`app-scheduled`): the round each source was said in, by its `event_id`, and the memories
   * that are such an account already, each with the sources it alone rests on. Their own words are not shown to the model.
   */
  matters?: { readonly rounds: Readonly<Record<string, string>>; readonly accounts: readonly { readonly memory_id: string; readonly event_ids: readonly string[] }[] };
  existing: readonly { memory_id: string; version: number; used_in: import("./memory.js").MemoryUsedIn; kind: string; text: string }[];
}
/** What the model said of a draft beside its words. The runtime's suggestion has no place for it. */
export interface AgentMemoryDraftNote {
  /** One of the context's `cards`. */
  card_id?: string;
  /** It holds until then and no longer. */
  until?: string;
  /** It may have changed by the time it is used. */
  check_first?: true;
  /** It is the account of a matter: what each of its paragraphs rests on and where the person said how it ended, as places in the draft's `evidence`. */
  matter?: { readonly paragraphs: readonly (readonly number[])[]; readonly ended: number };
}
export interface AgentMemoryFormationInput {
  operation_id: string;
  trigger: "none" | "explicit" | "run-end" | "session-end" | "app-scheduled";
  sources?: readonly AgentMemorySourceRef[];
  slots?: readonly AgentMemoryFormationSlot[];
  context?: AgentMemoryFormationContext;
  /**
   * Revalidate this call's fixed authorized context immediately before dispatch, and again once the model has answered. In-process only:
   * never persist or send to the model. `none` never calls it. `answered` is true once the answer has arrived: a change found before that
   * refuses the dispatch at no cost, a change after it must not throw the paid answer away (decision 70); a withdrawal refuses either way (C-09).
   */
  validate_context?(answered?: boolean): Promise<void>;
  /** Told what the model said of a slot's draft beside its words. In-process only, like `validate_context`. */
  noted?(slot_id: string, note: AgentMemoryDraftNote): void;
  signal?: AbortSignal;
}
/** Missing directions are unknown, not zero. Calls count SDK extractor invocations, not Provider attempts. */
export interface AgentMemoryExtractionUsage { input_tokens?: number; output_tokens?: number; cached_input_tokens?: number }
export interface AgentMemoryFormationResult {
  operation_id: string;
  outcome: "skipped" | "completed" | "partial" | "failed" | "cancelled" | "timeout" | "unavailable";
  items: readonly { slot_id: string; outcome: "created" | "replayed" | "rejected" | "unknown";
    candidate?: { candidate_id: string; version: number }; code?: string }[];
  extraction: { calls: number; usage?: AgentMemoryExtractionUsage };
  code?: string;
}
/** Proposed text only. Suggested basis is never approved formal metadata. */
export interface AgentMemoryExtractionDraft extends AgentMemoryDraftNote {
  slot_id: string;
  text: string;
  applies_when?: { task: string };
  suggested_basis?: "explicit" | "inferred";
  evidence: readonly { source: AgentMemorySourceRef; quote: string }[];
}
export interface AgentMemoryExtractionRequest {
  operation_id: string;
  trigger: Exclude<AgentMemoryFormationInput["trigger"], "none">;
  sources: readonly AgentMemorySourceSnapshot[];
  slots: readonly AgentMemoryFormationSlot[];
  context?: AgentMemoryFormationContext;
  limits: { max_sources: number; max_slots: number; max_drafts: number; max_source_chars: number; max_draft_chars: number; timeout_ms: number };
  signal: AbortSignal;
  /** Recheck the original invocation immediately before the actual model dispatch; `answered` when called again after the answer arrived. */
  before_dispatch(answered?: boolean): Promise<void>;
}
export interface AgentMemoryExtractor {
  extract(caller: AgentMemoryCaller, input: AgentMemoryExtractionRequest): Promise<{
    drafts: readonly AgentMemoryExtractionDraft[]; usage?: AgentMemoryExtractionUsage;
  }>;
}

// ── agent-host-memory.ts ──

/** One remembered item in the runtime's memory store (Prologue Memory), in one scope and owner. */
export interface AgentMemoryEntry {
  memory_id: string;
  scope: "user" | "project" | "character";
  owner: string;
  text: string;
  /** Where it came from, as recorded when it was written. */
  origin: string;
  tags: string[];
  version: number;
  /** Bounded structured facts kept on the entry (Prologue validates the shape and size). */
  meta: AgentMemoryMeta;
  /** Kept but never recalled. Work writes one of `MEMORY_DISABLED_REASONS` (`services/memory`); the runtime may carry none. */
  disabled?: { reason?: string; at_ms: number };
  tombstoned: boolean;
  key?: { domain: string; key: string };
  /** 0 when the runtime has no time for it. */
  created_at_ms: number;
  updated_at_ms: number;
}

/**
 * The one place in the runtime's store all of a person's memories and suggestions are kept. It says nothing about who may read one: that is
 * the spaces on each (`applies_when.spaces`). What an earlier version kept under other names is never read.
 */
export const memoryStorePlace = (actorId: string) => ({ scope: "user" as const, owner: `memory:${actorId}` });

/** What the platform memory keeps on an entry. Text is not repeated here. */
export interface AgentMemoryMeta {
  classification?: { scenes: string[]; lifecycle: string; extra?: Record<string, string[]> };
  session_ref?: { kind: "session"; id: string; revision: number };
  kind?: string;
  source?: string;
  basis?: "explicit" | "repeated" | "inferred";
  /**
   * `spaces` says where it is used and is on every memory and suggestion Work writes; a write without it is refused, because the
   * runtime gives what names no space to every reader. `characters` is there only for a Character's own memory.
   */
  applies_when?: { spaces?: string[]; characters?: string[]; plugins?: string[]; object_kinds?: string[]; objects?: Array<{ plugin_id: string; kind: string; id: string }>; task?: string; from_ms?: number; until_ms?: number };
  evidence?: Array<{ kind: string; text?: string; ref?: string; at_ms?: number }>;
  expires_at_ms?: number;
  /** Who approved it: the person, or a Host policy at a version. Candidates settle this themselves. */
  approved_by?: { by: "person" } | { by: "policy"; policy: string; version: number };
  /** A plugin's own memory. */
  namespace?: string;
}

/** A candidate waiting for the person (Prologue's persistent candidate box). */
export interface AgentMemoryCandidateEntry {
  candidate_id: string;
  version: number;
  sources?: AgentMemorySourceIdentity[];
  replacement?: { memory_id: string; expected_version: number };
  suggested_basis?: "explicit" | "inferred";
  scope: AgentMemoryEntry["scope"];
  owner: string;
  text: string;
  origin: string;
  tags: string[];
  meta: AgentMemoryMeta;
  created_at_ms: number;
}

/** A memory the Host chose for one run, by the Prologue scope and owner it lives in. `always`: the person has every round given this one, so it is told as this round's own. Without it, an earlier round opened it or its card brings it (`MemoryCard.always`): this round did not look at it. */
/**
 * `bytes`: what its words take. `cards`: those it is on that are always given; not given itself for want of room, they are not said to be given either.
 * `with_card`: it comes for its card alone, and stays out where there is no room.
 */
export interface AgentPinnedMemory { scope: "user" | "project" | "character"; owner: string; memory_id: string; version?: number; always?: true; bytes?: number; cards?: string[]; with_card?: true }
/** Those given again because an earlier round of the conversation opened them. */
export const carriedMemories = ({ pinned }: { readonly pinned: readonly AgentPinnedMemory[] }): string[] => pinned.flatMap(one => one.always ? [] : [one.memory_id]);

/**
 * The cards with something a Run may read here, for it to open the ones its work is about: what each is called and when to open it, never what is
 * on it. Said as the round opens, as data (S-13).
 */
export interface AgentMemoryDirectory {
  cards: Array<{ card_id: string; category: string; name: string; open_when: string; /** What is on it is given to the round already. */ given?: true }>;
  /** Some of what may be read here is on no card. */
  unfiled: boolean;
}

/** App-owned reading recipe. Selection, current authorization and final token accounting belong to the SDK. */
export interface AgentRecalledMemory {
  /**
   * The spaces this Run reads memories of, fixed when it starts: a memory used in none of them is never handed over. The App asks again at
   * every read whether each is still allowed; one that no longer is ends this Run's memory reads (C-09), and the next Run binds anew.
   */
  spaces: string[];
  /** The Character carrying this Run: what is kept for that Character alone is read by it and by no other. */
  character_id?: string;
  /** What every round is given by the person's choice, then what the conversation opened in an earlier round, then what is on cards that are always given: those that may still be read, in the words they have now. */
  pinned: AgentPinnedMemory[];
  /** What the person kept out of this conversation as the Run began (本次对话不用): never handed over in it. What they keep out later is for the next Run. */
  skipped?: string[];
  /** Absent where nothing may be read, or the person keeps memories from coming up by themselves: the AI still opens what they name. */
  directory?: AgentMemoryDirectory;
  /** What is kept could not be read as the Run began, so it is told of no card. It may still look. */
  unread?: true;
  consumer: string;
  /** The plugin whose piece of work this Run of the Assistant's does: its answer goes there, so it is given only what both of them may have. */
  for_plugin?: string;
  current_scene: string;
  scopes: Array<{ scope: "user" | "project" | "character"; owner: string }>;
  /** Trusted applicability facts, independently of model/search query input. */
  facts?: { plugins?: string[]; object_kinds?: string[]; objects?: Array<{ plugin_id: string; kind: string; id: string }> };
  /** The namespaces this Run reads (`null`: entries without one), at its opening and as it opens cards. */
  namespaces?: Array<string | null>;
  /** Host display provenance, persisted with the attempt and never sent as model input. */
  usage?: { title: string; work_id?: string };
}

/** What a run really took from memory, from the Runtime's own event: references and versions only. */
export interface AgentMemoryRecallFact {
  method: "pinned" | "recall";
  injected: Array<{ memory_id: string; version: number }>;
  omitted: Array<{ memory_id: string; version: number }>;
  /** Named, but deleted, switched off or expired by the time the run started. */
  unavailable: string[];
  /** Retrieved/prepared references are not proof that a Provider received them. */
  selected: Array<{ memory_id: string; version: number }>;
  retrievals: Array<{ receipt_id: string; outcome: "ready" | "none" | "skip" | "unavailable" | "failed" | "timeout" | "cancelled"; error_code?: string;
    /** Ordered retrieval attempts, including an unavailable/failed primary before an explicitly allowed fallback. */
    attempts?: Array<{ algorithm: string; outcome: "ready" | "none" | "skip" | "unavailable" | "failed" | "timeout" | "cancelled";
      fallback_from?: string; error_code?: string }>;
    /** SDK-owned, body-free accounting. Absent and unknown values are not zero; ready is not dispatch evidence. */
    cost?: { recaller_calls: number; recaller_usage?: { input_tokens?: number; output_tokens?: number; cached_input_tokens?: number };
      directory_entries: number | "unknown"; directory_enumerations: number | "unknown"; directory_traversal: "full" | "bounded" | "unknown";
      metadata_reads: number | "unknown"; body_reads: number | "unknown"; records_scanned: number | "unknown";
      candidates_exposed: number; complete: boolean;
      /** Measured on this machine: only a Run read while its events are live has it; a saved Run does not keep it (Prologue `serializeEvents`). */
      elapsed_ms?: number } }>;
  /** Latest disposition of each prepared model call, measured with its complete memory wrapper; `[]` until a call is prepared. */
  contexts: Array<{ call_id: string; status: "prepared" | "not-dispatched" | "dispatched-or-unknown" | "response-observed";
    tokens: number; budget_tokens: number; basis: "conservative-estimate" | "provider-reported";
    references: Array<{ receipt_id: string; memory_id: string; version: number }>;
    parts: Array<{ index: number; tokens: number; form: "entry" | "excerpt" | "summary" }> }>;
  /** Looked up, with the words in the look-up's own answer: the runtime had no room for them, or does not bring them to this reader. */
  answered?: Array<{ memory_id: string; version: number }>;
  /** The Run facts remain available when the App's recent-reference projection could not be saved. */
  recording_error?: "memory.receipt_unrecorded";
}

/** A body-free projection from an owned Run, never a model/Action-supplied command. */
export interface AgentMemoryUseReceipt {
  run: { session_id: string; run_id: string };
  owner: { actor_id?: string; project_id: string; plugin_id: string; install_id: string };
  /** Persisted round time, not a claim about the exact network-dispatch time. */
  started_at: string;
  consumer: string;
  usage?: AgentRecalledMemory["usage"];
  contexts: NonNullable<AgentMemoryRecallFact["contexts"]>;
  answered?: AgentMemoryRecallFact["answered"];
}

/** Trusted per-call control, retained through each SDK storage commit. Never persisted or model input. */
export interface AgentMemoryExecutionControl {
  beforeEffect(): void | Promise<void>;
  assert_current(): void;
}

export interface AgentMemorySourceRef { event_id: string; version: string }
export interface AgentMemorySourceIdentity extends AgentMemorySourceRef {
  speaker: { kind: "person" | "app" | "model" | "tool"; id: string };
  derivation: "original" | "derived";
  occurred_at_ms: number;
  about?: AgentMemorySourceRef;
}

/** Ephemeral canonical source text supplied by its trusted owner, never a model claim. */
export interface AgentMemorySourceSnapshot extends AgentMemorySourceIdentity { text: string }
export interface AgentMemorySourceRequest {
  app_id: string;
  target: { scope: AgentMemoryEntry["scope"]; owner: string; namespace?: string };
  signal?: AbortSignal;
}

/** One original candidate decision. Policy version and candidate version are distinct. */
export interface AgentMemoryPromotionIdentity {
  operation_id: string;
  candidate: { candidate_id: string; version: number };
  policy: string;
  version: number;
}
export interface AgentMemoryPromotionRequest extends AgentMemoryPromotionIdentity {
  proposed: AgentMemoryCandidateEntry;
  sources: readonly AgentMemorySourceSnapshot[];
  desired: { kind: "create" | "replace"; change: AgentMemoryChange; target?: { memory_id: string; expected_version: number } };
  signal?: AbortSignal;
}
/**
 * The App's automatic-approval policy. The SDK commits a promotion in one step once `decide` says "promote"; the memory
 * owner that asked for it records its own history of the change when that call returns.
 */
export interface AgentMemoryPromotion {
  policy: string;
  version: number;
  decide(caller: AgentMemoryCaller, request: AgentMemoryPromotionRequest): "promote" | "hold" | Promise<"promote" | "hold">;
}

/** Version and operation identity are conditions, never authority. Retry keeps the complete original command. */
export interface AgentMemoryMutation {
  expected_version: number;
  operation_id: string;
  signal?: AbortSignal;
}
export interface AgentMemoryChange { text: string; origin?: string; meta?: AgentMemoryMeta }
/** The actual maintenance command, checked before preparing App history; execution still rechecks authority. */
export type AgentMemoryPreviewMutation = { kind: "update"; change: AgentMemoryChange }
  | { kind: "restore"; version: number; note?: string }
  | { kind: "disable"; reason: string } | { kind: "resume" | "remove" };
/** Supplied only by trusted App/Host code, independently of business/model input. */
export interface AgentMemoryCaller {
  /** Protected person's business binding only. Never a model or plugin input. */
  readonly memory_session?: import("./memory-parts.js").MemorySessionBinding;
  /** Host write-owner use only; never Action/model/plugin input or a task/context read grant. */
  readonly candidate_access?: { purpose: "formation-receipt"; candidate_id: string; version: number } | { purpose: "proposal-check"; operation_id: string };
  /** The spaces this call reads, bound by the App alone and asked again at every read. The person's own management has none. */
  readonly spaces?: readonly string[];
  /**
   * Set only by the memory owner's own code: a management read, which no space narrows, for a decision of its own (whether something is
   * kept already, a waiting suggestion). It hands on only what this caller's spaces allow.
   */
  readonly screened?: true;
  /** Original Run binding permits SDK explicit tools, without changing automatic task reads. */
  readonly run_explicit?: boolean;
  /**
   * Set only by the memory owner's own code, never a model or plugin input. `disable`: this save switches a memory off, which narrows
   * its use and is allowed while forming memories is off (user 2026-11-12). `erase`: this save and delete replace one memory with its
   * copy without a passage the person wanted gone (user decision 61), after the owner's own checks on who may erase it.
   */
  readonly change?: "disable" | "erase";
  /**
   * With `change: "erase"`: the one memory this call may delete, the one the erase replaces or a duplicate merged into it. Each is
   * named in a call of its own, after the owner checked the edit of every one of them; the marker deletes nothing else.
   */
  readonly erase_target?: string;
  actor_id: string;
  character_id?: string;
  project_id: string | null;
  consumer: string;
  plugin_id?: string | null;
  /** `AgentRecalledMemory.for_plugin`. */
  for_plugin?: string;
  /** `AgentRecalledMemory.skipped`: present on a Run's own calls, also when it is none. */
  skipped?: readonly string[];
  person?: boolean;
  session_id?: string;
  current_scene?: string;
  /** Host-owned source use, never model input or an authorization grant. Absent requires completed inputs. */
  source_use?: "explicit" | "learning";
  /** Host-frozen applicability identifiers; never taken from a recall query. */
  facts?: AgentRecalledMemory["facts"];
  purpose: "management" | "task";
}
export interface AgentMemoryScopePreview {
  count: number;
  fingerprint: string;
  operation_id: string;
  items: Array<{ memory_id: string; version: number }>;
  /** Fixed SDK purge decision, not permission; it carries no memory content. */
  decision: { /** @upstream-version Prologue SDK purge decision. */ version: 1; binding: string; scope: AgentMemoryEntry["scope"]; owner: string;
    items: readonly { ref: { kind: "memory"; id: string; revision: 1 }; expectedVersion: number;
      operationId: string; mutation: { kind: "purge" } }[] };
}
export interface AgentMemoryBatchPreview {
  operation_id: string;
  items: Array<{ memory_id: string; version: number }>;
  decision: { version: 1; binding: string; scope: AgentMemoryEntry["scope"]; owner: string;
    items: readonly { ref: { kind: "memory"; id: string; revision: 1 }; expectedVersion: number;
      operationId: string; mutation: { kind: "purge" } | { kind: "disable"; reason: string } }[] };
}
export interface AgentMemoryClearResult {
  items: Array<{ memory_id: string; outcome: "completed" | "already-absent" | "conflict" | "not-executed" | "unknown"; version?: number }>;
}
type AgentMemoryLocation = { scope: AgentMemoryEntry["scope"]; owner: string; memory_id: string };
type AgentCandidateLocation = { scope: AgentMemoryEntry["scope"]; owner: string; candidate_id: string };

/** Query permission is distinct from task reads. Owner is supplied by the trusted App scope resolver. */
export interface AgentMemoryPageQuery {
  scope: AgentMemoryEntry["scope"];
  owner: string;
  filter?: { namespace?: string | null; scenes?: readonly string[]; kinds?: readonly string[]; lifecycles?: readonly string[];
    extra?: Readonly<Record<string, readonly string[]>>; sources?: readonly string[]; states?: readonly ("active" | "disabled")[];
    expired?: boolean; tombstone?: boolean };
  limit?: number;
  scan_limit?: number;
  cursor?: string;
  signal?: AbortSignal;
}
export interface AgentMemoryPage {
  items: AgentMemoryEntry[];
  cursor?: string;
  exhausted: boolean;
  stopped: "end" | "limit" | "scan-limit" | "unknown";
  total: { kind: "exact"; value: number } | { kind: "unknown" };
  /** Records looked at; always counted. Only the storage's physical directory costs may be hidden. */
  scanned: number;
  cost: { directory_entries: number | "unknown"; directory_enumerations: number | "unknown";
    directory_traversal: "full" | "bounded" | "unknown"; metadata_reads: number | "unknown"; body_reads: number };
}

/** One SDK owner, with an immutable caller binding and current Host authority before effects. */
export interface AgentMemoryCapability {
  previewSessionPurge?(input: { selection: import("./memory-parts.js").MemorySessionPurgeSelection;
    cursor?: string; limit?: number; signal?: AbortSignal }): Promise<Omit<import("./memory-parts.js").MemorySessionPurgePage, "items"> & { items: readonly (import("./memory-parts.js").MemorySessionPurgePage["items"][number] & { scope: string; owner: string })[] }>;
  purgeSessionTarget?(input: import("./memory-parts.js").MemorySessionPurgeTarget & Pick<AgentMemoryEntry, "scope" | "owner"> & { signal?: AbortSignal }): Promise<void>;
  withCaller(caller: AgentMemoryCaller): AgentMemoryCapability;
  withExecution?(control: AgentMemoryExecutionControl): AgentMemoryCapability;
  /** Same Runtime write observation only, never an authorization grant or cross-Runtime transaction. */
  observeWrites(): Promise<() => void>;
  list(scope: AgentMemoryEntry["scope"], owner: string): Promise<AgentMemoryEntry[]>;
  page(input: AgentMemoryPageQuery): Promise<AgentMemoryPage>;
  /** Append maps operation_id to SDK idempotencyKey; it has no synthetic expected version. */
  write(input: { scope: AgentMemoryEntry["scope"]; owner: string; text: string; origin: string; tags?: string[]; meta: AgentMemoryMeta; operation_id: string; signal?: AbortSignal }): Promise<AgentMemoryEntry>;
  update(input: AgentMemoryLocation & AgentMemoryMutation & { change: AgentMemoryChange }): Promise<AgentMemoryEntry>;
  /** Oldest first, strictly before the positive version, with the last limit entries (zero gives an empty page). */
  history(input: AgentMemoryLocation & { limit?: number; before_version?: number; signal?: AbortSignal }): Promise<{
    memory_id: string;
    scope: AgentMemoryEntry["scope"];
    owner: string;
    current_version: number;
    pruned_through_version?: number;
    revisions: Array<{
      version: number;
      text: string;
      origin: string;
      tags: string[];
      meta: AgentMemoryMeta;
      key?: { domain: string; key: string };
      created_at_ms: number;
      updated_at_ms: number;
      note?: string;
    }>;
  }>;
  restore(input: AgentMemoryLocation & AgentMemoryMutation & { version: number; note?: string }): Promise<AgentMemoryEntry>;
  renew(input: AgentMemoryLocation & AgentMemoryMutation & { expires_at_ms: number }): Promise<AgentMemoryEntry>;
  setMeta(input: AgentMemoryLocation & AgentMemoryMutation & { meta: AgentMemoryMeta }): Promise<AgentMemoryEntry>;
  disable(input: AgentMemoryLocation & AgentMemoryMutation & { reason: string }): Promise<AgentMemoryEntry>;
  resume(input: AgentMemoryLocation & AgentMemoryMutation): Promise<AgentMemoryEntry>;
  previewMutation(input: AgentMemoryLocation & AgentMemoryMutation & { mutation: AgentMemoryPreviewMutation }): Promise<void>;
  /** Logical removal preserves the original SDK operation receipt for maintenance reconciliation. */
  tombstone(input: AgentMemoryLocation & AgentMemoryMutation): Promise<AgentMemoryEntry>;
  remove(input: AgentMemoryLocation & AgentMemoryMutation): Promise<void>;
  recall(input: { scope: AgentMemoryEntry["scope"]; owner: string; keywords?: string[]; text?: string; kinds?: string[]; limit?: number }): Promise<Array<{ entry: AgentMemoryEntry; score: number }>>;
  candidates: AgentMemoryCandidateCapability;
  /** `vendor_key`: the text carries a vendor key's fixed shape, which the runtime's own content boundary refuses to store (C-02). */
  screen?(text: string): Promise<{ hold: boolean; reasons: string[]; redacted: string; vendor_key: boolean }>;
  previewBatch(input: { scope: AgentMemoryEntry["scope"]; owner: string; action: "disable" | "remove"; operation_id: string;
    items: readonly { memory_id: string; version: number }[]; signal?: AbortSignal }): Promise<AgentMemoryBatchPreview>;
  applyBatch(input: { preview: AgentMemoryBatchPreview; signal?: AbortSignal }): Promise<AgentMemoryClearResult>;
  previewScope(scope: AgentMemoryEntry["scope"], owner: string): Promise<AgentMemoryScopePreview>;
  clearScope(input: { scope: AgentMemoryEntry["scope"]; owner: string; preview: AgentMemoryScopePreview; operation_id: string; signal?: AbortSignal }): Promise<AgentMemoryClearResult>;
}

export interface AgentMemoryCandidateCapability {
  form(input: AgentMemoryFormationInput): Promise<AgentMemoryFormationResult>;
  propose(input: { scope: AgentMemoryEntry["scope"]; owner: string; text: string; origin: string; tags?: string[]; meta: AgentMemoryMeta; sources?: AgentMemorySourceRef[]; expected_version: 0; operation_id: string; signal?: AbortSignal }): Promise<AgentMemoryCandidateEntry>;
  list(scope: AgentMemoryEntry["scope"], owner: string): Promise<AgentMemoryCandidateEntry[]>;
  /** Exact current candidate: missing returns undefined; authorization, corruption and version failures remain errors. */
  get(input: AgentCandidateLocation & { signal?: AbortSignal }): Promise<AgentMemoryCandidateEntry | undefined>;
  accept(input: AgentCandidateLocation & AgentMemoryMutation & { text?: string; origin?: string; meta?: AgentMemoryMeta }): Promise<AgentMemoryEntry>;
  promote(input: AgentCandidateLocation & AgentMemoryMutation & { policy: string; version: number; origin?: string; meta?: AgentMemoryMeta }): Promise<AgentMemoryEntry>;
  /** The SDK changes the formal text/meta and then reconciles the candidate; the App never pre-updates it. */
  settleInto(input: AgentCandidateLocation & { candidate_expected_version: number; operation_id: string; signal?: AbortSignal;
    target: { memory_id: string; expected_version: number; change: AgentMemoryChange };
    by: { by: "person" } | { by: "policy"; policy: string; version: number } }): Promise<AgentMemoryEntry>;
  /** Gives the suggestion up (or lets it lapse): a tombstone with no body. Permanent removal is the formal `remove` on the same id. */
  close(input: AgentCandidateLocation & AgentMemoryMutation): Promise<void>;
}
