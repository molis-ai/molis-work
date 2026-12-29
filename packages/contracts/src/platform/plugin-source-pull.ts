import type { ConnectionServiceCategory } from "./plugin-integrations.js";
import type { OwnedTextRef } from "./ui-surface-types.js";
import type { ConnectorPollResult, ConnectorRawEvent } from "../services/connector-host.js";

/** What a plugin holds to read a declared HTTPS source or an address a person chose. */
export const PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION = "sources:pull_public_feed";
/** What a plugin holds to run a fixed web query through the platform (`services.sourcePull.pull`). */
export const PLUGIN_SOURCE_PULL_QUERY_PERMISSION = "sources:pull_query";
/** What a plugin holds to read back an evidence body it pulled (`services.sourcePull.evidence`). */
export const PLUGIN_EVIDENCE_READ_PERMISSION = "evidence:read";
/** What a plugin holds to read a snapshot of a repository entered by the person. */
export const PLUGIN_SOURCE_PULL_REPOSITORY_PERMISSION = "sources:read_repository";

/**
 * The code `pull` refuses with, before it fetches anything, while the key that seals the Home's evidence bodies is lost and bodies
 * sealed with it remain (BL-1065): the bodies already kept stay as they are and nothing new is saved until the original key is back.
 */
export const SOURCE_PULL_EVIDENCE_KEY_MISSING = "host.source_pull.evidence_key_missing";

/** A saved body that could not be read. The caller may still show the item's metadata. */
export const SOURCE_PULL_EVIDENCE_UNAVAILABLE = "host.source_pull.evidence_unavailable";

/** What a plugin holds to keep its references in the platform's evidence ledger and have the bodies nobody holds deleted (`services.evidence`, S-98). */
export const PLUGIN_EVIDENCE_COLLECT_PERMISSION = "evidence:collect";

/** What one release or reclaim did: the holds this holder gave up, and among the candidates the bodies deleted and those still held elsewhere. */
export interface PluginEvidenceRelease {
  readonly holds_released: number;
  readonly bodies_deleted: number;
  readonly bodies_kept: number;
}

/**
 * The platform's evidence ledger (`packages/storage`) as one plugin instance reaches it, given with `evidence:collect` to a plugin the Host
 * runs itself. A hold is keyed by the plugin's own `holder_key` (its object, e.g. a source); the partition and the installation are the Host's
 * stamp from the trusted context, so an instance reaches only its own holds. A body is deleted only when no partition and no installation
 * holds it any more, whoever asks.
 */
export interface PluginEvidenceClient {
  /** Records that this holder holds these bodies. Done before the bodies are written; only after it returns may a write go ahead. */
  hold(holderKey: string, contentRefs: readonly string[]): Promise<{ readonly held: number }>;
  /**
   * Release just the holds left by an interrupted write and queue the bodies for collection in one transaction.
   * Collection rechecks holds before each deletion and retries failed deletions on a later pass.
   * Only in the plugin's own running action that declares `evidence:collect`.
   */
  reclaim(holderKey: string, contentRefs: readonly string[]): Promise<PluginEvidenceRelease>;
  /** Release every hold of this holder and queue the candidates for collection under the same conditions as `reclaim`. */
  release(holderKey: string, candidates: readonly string[]): Promise<PluginEvidenceRelease>;
}

/** What a plugin holds to pull an account source (GitHub, Gmail, a directory connector) through the person's bound account (`services.sourcePull.connector`). */
export const PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION = "sources:pull_connector";

/** Request fields override the caller's limits.source_pull. The provider's declared limits still apply. */
export interface SourcePullLimits {
  /** The most materials the pull keeps. */
  readonly max_items?: number;
  /** The most bytes of evidence bodies the pull keeps. */
  readonly max_bytes?: number;
  /** How long the pull may run, in milliseconds. */
  readonly deadline_ms?: number;
}

interface SourcePullBase {
  readonly operation_id: string;
  /** Shown in the pull's record, not used to choose where it goes. */
  readonly source_name: string;
}

export type SourcePullRequest = SourcePullBase & {
    readonly kind: "web_query";
    readonly query: string;
    /**
     * How many of the first search results the platform reads the page of, with its public link reader; each page read is one material.
     * The plugin's own choice: the platform fixes no number.
     */
    readonly read_pages: number;
};

export type SourcePullKind = SourcePullRequest["kind"];

export interface SourcePullMaterial {
  readonly id: string;
  readonly candidate_id: string;
  readonly canonical_url: string;
  readonly title: string;
  readonly source_name: string;
  readonly published_at?: string;
  readonly preview: string;
  /** The evidence body's reference. The plugin was told it (`hold`) before the body was written. */
  readonly content_ref: string;
  readonly content_hash: string;
  readonly content_type: string;
  readonly character_count: number;
  readonly captured_at: string;
  readonly provenance: Readonly<Record<string, unknown>>;
  /** Whether the body can be read back now. */
  readonly content_available: boolean;
}

export interface SourcePullResult {
  readonly operation_id: string;
  readonly intent_fingerprint: string;
  readonly outcome: string;
  readonly requirement_met: boolean;
  readonly materials: readonly SourcePullMaterial[];
  /** The platform's receipts and budget ledger of the pull, as plain records for the plugin's run record. */
  readonly receipts: readonly unknown[];
  readonly budget: unknown;
  readonly warnings: readonly string[];
  /**
   * The web search a `web_query` pull went through: its source id and the service's name. Absent when no search answered. The person's
   * default and their other search sources are their connection settings and are not told to a plugin; neither is the account's name.
   */
  readonly search?: { readonly source_id: string; readonly title: string };
}

export interface PluginSourceVocabulary {
  presentation(id: string, input: import("./plugin-integrations.js").SourcePresentationInput): Promise<import("./plugin-integrations.js").SourcePresentation>;
}

export type SourceValues = Readonly<Record<string, string>>;
export interface SourceConfiguration {
  readonly integration_id: string;
  readonly values: SourceValues;
  readonly preset_id?: string;
}
export interface ConfiguredPull extends SourceConfiguration {
  readonly operation_id: string;
  readonly record_key: string;
  readonly cursor: unknown;
  readonly limits?: SourcePullLimits;
}
export type ConnectorPullRequest = AccountPull | ConfiguredPull;

/**
 * One pull of an account source. The account is the one the person bound to the plugin's `per_record` slot `slot_id` for the record
 * `record_key` (the source), never one the plugin names: there is no connection, credential or token field. Closed on purpose.
 */
export interface AccountPull {
  /** A `per_record` slot of the Manifest's `connections.slots`; its service must be the integration's. */
  readonly slot_id: string;
  /** An integration of the Home's registry, of kind `source`. */
  readonly integration_id: string;
  readonly record_key: string;
  /** The plugin's checkpoint of this source; plain data. */
  readonly cursor: unknown;
  readonly intent?: { readonly sync_mode?: string };
  /** Non-secret settings of the source (Gmail's `scope`): up to 8 short texts, none of them a name the platform reads from the account. */
  readonly settings?: Readonly<Record<string, string>>;
}

/** The scope saved with an unfinished local delivery. Never an account identifier or an authorization. */
export type SourceDeliveryCheck = Pick<AccountPull, "slot_id" | "integration_id" | "record_key" | "settings"> & {
  readonly delivery_scope: string;
};

export interface ConnectorPullOptions extends Partial<SourcePullOptions> {
  /** Successful account pulls only. Keep with pending local events, never publish or sync. */
  readonly onDeliveryScope?: (scope: string) => void;
}

/** One file of an account source's item, saved into the plugin's own declared files (`owner_files`). The account is the one bound to the record. */
export interface SourceAttachmentSave {
  readonly slot_id: string;
  readonly integration_id: string;
  readonly record_key: string;
  /** The item's `externalId` and the file's `attachment_id`, as the pull gave them. */
  readonly item_id: string;
  readonly attachment_id: string;
  /** Where it goes: a path under the Manifest's `owner_files`, chosen by the plugin and never taken from the file's name. */
  readonly file: string;
  readonly settings?: Readonly<Record<string, string>>;
}

/** What the platform's connector returned for one pull: the provider's raw events and next cursor, or its failure. No connection is named. */
export interface ConnectorPullReceipt {
  readonly receipt_id: string;
  readonly driver_id: string;
  readonly started_at: string;
  readonly completed_at: string;
  readonly result: ConnectorPollResult;
}

/** A signal draft the integration's adapter made of one raw event. The owner of the source adds the source, the dedupe and raw event ids and the adapter. */
export interface ConnectorSignalDraft {
  kind: string;
  /** Provider event time. A poll without source time still has an observation timestamp. */
  occurred_at: string | null;
  observed_at: string;
  payload: Record<string, unknown>;
  content_refs?: string[];
  provenance: Record<string, unknown>;
}

/** An integration's adapter (`PluginSource`): the provider's raw events made into signal drafts. */
export interface RawEventAdapter {
  readonly adapter: { plugin_id: string };
  toSignalDraft(event: ConnectorRawEvent, context: { project_id: string; source_id: string }): ConnectorSignalDraft;
}

export interface ConnectorSourceCatalogEntry {
  readonly plugin_id: string;
  readonly label_ref: OwnedTextRef;
  readonly service_id: string;
  readonly integration_id: string;
  readonly category?: ConnectionServiceCategory;
  readonly setup?: import("./plugin-integrations.js").SourceSetup<string>;
  readonly title?: string;
  readonly presentation?: string;
}

/**
 * Pulling a source through the integration registry. A configured source uses its declared target. For an account
 * source the platform keeps the credential, returning events and drafts without naming the account.
 * Needs `connections:use` as well as `sources:pull_connector`, in the action and in the caller.
 */
export interface PluginConnectorSourceClient {
  /** Active source declarations. Reading the catalog reads no account or binding. */
  catalog(): Promise<readonly ConnectorSourceCatalogEntry[]>;
  /** Validate and canonicalize typed values offline. Presets are resolved from the declaration. */
  configure(request: SourceConfiguration): Promise<SourceConfiguration>;
  /** Whether the integration is registered as a source of this slot's service, and its adapter's identity. Pure. */
  open(slot_id: string, integration_id: string): Promise<{ readonly adapter: RawEventAdapter["adapter"] }>;
  /** Concurrent actions and jobs only, never read-only. The binding is read when the pull starts and again when it ends; a change refuses it. */
  pull(request: ConnectorPullRequest, options?: ConnectorPullOptions): Promise<ConnectorPullReceipt>;
  /** Recheck a local delivery against the original binding, grant and read settings through commit. Does not poll. */
  verifyDelivery(request: SourceDeliveryCheck): Promise<void>;
  /**
   * Downloads one file of an item into the plugin's own files, for a plugin that declares `owner_files`; the call needs their write permission
   * as well. The Host streams it to disk, so its size costs disk and not memory and has no limit of its own; the plugin never holds the bytes.
   * The file appears whole or not at all: a download that ends early leaves the earlier file, or none. Refused `not_found` when it is gone.
   */
  saveAttachment?(request: SourceAttachmentSave, options?: { readonly signal?: AbortSignal }): Promise<{ readonly byte_length: number }>;
  /** The integration's adapter on one raw event. Pure: it reads no account. */
  adapt(request: { readonly slot_id: string; readonly integration_id: string; readonly record_key: string; readonly event: ConnectorRawEvent }): Promise<ConnectorSignalDraft>;
  /**
   * For the requested services covered by the Manifest (all when omitted, including current sources for a catalog slot): whether the Home has a connected account of each, whether it can be pulled, and its name;
   * never a credential or token. A pure read: any call of this installation may ask, asked of the permission service as a read.
   */
  accounts(service_ids?: readonly string[]): Promise<Readonly<Record<string, PluginConnectorAccountState>>>;
}

/**
 * What a plugin may know about a service it declares a slot for (BL-917): nothing about any account but whether one is connected; whether
 * the Home has a source integration of the service, so it can be pulled at all; and the service's name as the person reads it.
 */
export interface PluginConnectorAccountState {
  readonly bound: boolean;
  readonly pullable: boolean;
  readonly title: string;
}

export interface SourcePullOptions {
  /**
   * Told the references of the bodies the platform is about to write, and the write waits for it. A body is never on disk before the
   * plugin has said it holds it, so what the plugin keeps (the Feed's content ledger) always includes every body that exists. A
   * failure here fails the pull and nothing is written.
   */
  hold(content_refs: readonly string[]): Promise<void>;
  readonly signal?: AbortSignal;
}

/**
 * Pulling sources and reading evidence bodies, through the platform. Authority comes from the call
 * the plugin's code is running in, as with `services.connections`: this installation's own concurrent action (or kept job) that
 * declares the permission. Each method is present only when the Manifest declares its permission.
 */
export interface PluginSourcePullClient {
  /** The request's fingerprint. Fetches nothing and writes nothing: the plugin compares it with a stored pull to see whether the source changed under the same key. */
  plan?(request: SourcePullRequest): Promise<{ readonly intent_fingerprint: string }>;
  /** Refused with `SOURCE_PULL_EVIDENCE_KEY_MISSING`, before anything is fetched, while the Home's evidence key is lost. */
  pull?(request: SourcePullRequest, options: SourcePullOptions): Promise<SourcePullResult>;
  /** The decrypted body of an evidence reference of the Home's evidence store, or `null` when absent. An unreadable body raises `SOURCE_PULL_EVIDENCE_UNAVAILABLE`. */
  readonly evidence?: { read(content_ref: string): Promise<string | null> };
  readonly vocabulary?: PluginSourceVocabulary;
  /** Present with `sources:pull_connector`. */
  readonly connector?: PluginConnectorSourceClient;
}
