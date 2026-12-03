import type { ConversationAttachment, ConversationAttachmentContent } from '../services/conversation-attachments.js';
import type { TrustedReviewRow } from '../services/trusted-review-row.js';
import type { MaterialRef } from './material-ref.js';
import type { ActionSchema } from './action-schema.js';
import type { IntakeStart } from './intake-start.js';
import type { PlacementRelationRole, PlacementRelationTarget } from './placement-relation.js';
import type { PresentationDeclaration } from './presentation-declaration.js';
import type { SettingEntryDeclaration } from './setting-entry.js';
import type { PluginLocalesDeclaration, TextRef, UiFormatTool, UiSayTool, UiTextTool } from './ui-text.js';

/** JSON-only contract shared by generated plugins and the trusted host. */
export type SandboxJson = null | boolean | number | string | SandboxJson[] | { [key: string]: SandboxJson };

/** Deliberately bounded JSON Schema subset. Unknown keywords are rejected. */
export interface SandboxSchema {
  type: 'null' | 'boolean' | 'number' | 'integer' | 'string' | 'array' | 'object';
  description?: string;
  enum?: SandboxJson[];
  const?: SandboxJson;
  properties?: Record<string, SandboxSchema>;
  required?: string[];
  additionalProperties?: false;
  items?: SandboxSchema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  format?: 'date' | 'date-time' | 'uri';
  minimum?: number;
  maximum?: number;
}

/** All effects default to denied; installation grants must explicitly contain them. */
export interface SandboxEffects {
  storage?: Array<'read' | 'write'>;
  /** Local ids of this package's configurable judgment scenes this command may run. */
  scenes?: string[];
  artifacts?: Array<'read' | 'write'>;
  capabilities?: string[];
  events?: string[];
  networkDomains?: string[];
  secretRefs?: string[];
  resources?: string[];
  /** The plugin's own tables in the project's library, which its Manifest declares (`databases.project`). */
  projectDatabase?: Array<'read' | 'write'>;
  /**
   * The plugin's own library in each partition it is enabled in, which its Manifest declares (`databases.partition`, batch 109-3): the
   * personal space's or a project's, the one the call runs in (`sdk.database`, S-partition-isolation). A package declares this or
   * `projectDatabase`, not both.
   */
  database?: Array<'read' | 'write'>;
  /** Whether the project ids the plugin already holds still exist; also needs its optional Manifest projects:exist grant. */
  projects?: Array<'exist'>;
  /** Slots of the Manifest's `connections.slots` the operation sends requests through (`sdk.connections`); the plugin's package also declares `connections:use`. */
  connections?: string[];
  /**
   * `read`: the Host's document and file readers (`sdk.materials`); the plugin's package also declares `materials:read`.
   * `fetch`: `readSource`, a public https page the Host reads and answers as text (`materials:fetch`); the operation also names the page's host in
   * `networkDomains`, because the person approves a page's host the way they approve a network request's.
   * `fetch_local`: `readLocalPage`, a page on this machine that the Host fetches and answers as extracted text (`materials:fetch_local`).
   * `original`: `claimOriginal`, `readOriginal` and `releaseOriginal`, the file the person handed the Host's entry, by the plugin's own key
   * (`materials:original`). The last two are never in a query.
   */
  materials?: Array<'read' | 'fetch' | 'fetch_local' | 'original'>;
  /**
   * `read`: `stat`, `list` and `read` of the files the plugin's Manifest declares (`owner_files`, PG-017 P2c); `write`: `write`, never in a query.
   * The package also declares `storage:private` and the Manifest's read and write permissions.
   */
  ownerFiles?: Array<'read' | 'write'>;
  /**
   * `read`: `choices` and `availability` of the Host's text model (`sdk.model`, PG-017 P1); `invoke`: `complete`, which spends the person's model
   * and is never in a query. The package also declares `model:read` or `model:invoke`; `complete` runs only inside one of its own concurrent
   * actions that declares `model:invoke`.
   */
  model?: Array<'read' | 'invoke'>;
  /**
   * The Home's model settings of this package alone (`sdk.model.settings`, PG-017 BL-491): `read` the view of the models the person has enabled and
   * the package's own selection; `save` chooses one of them, a command only. The package also declares nothing else: the Host derives the
   * `model:read` / `model:invoke` rows of the Manifest from this key.
   */
  modelSettings?: Array<'read' | 'save'>;
  /**
   * The Home's image generation of this package alone (`sdk.imageGeneration`, PG-017 BL-491): `read` lists the person's image connections and
   * inspects a slot; `generate` spends the person's image account and `bind` / `unbind` change which connection a slot uses, commands only. The Host
   * derives the Manifest's rows from this key. A connection is used only at the address the person pinned it to, and `bind` / `generate`
   * name an address among the operation's approved `networkDomains`.
   */
  imageGeneration?: Array<'read' | 'generate' | 'bind'>;
  /**
   * The ids of this contract's command operations the operation may start in the background (`sdk.background.start`, PG-017 P3). Each is a
   * command of its own with no `background` effect, and the operation that starts it is a command too. The package also declares the Manifest's
   * `background_job` metadata on the action that runs the starting operation.
   */
  background?: string[];
}

export interface SandboxOperationExample {
  input: SandboxJson;
  /** Exactly one expectation: exact output, recursive object subset, or declared error code. */
  output?: SandboxJson;
  outputIncludes?: SandboxJson;
  error?: string;
}

/** The effect a package's command declares; a query is `read`. */
export type SandboxCommandEffect = 'local_write' | 'destructive';

interface SandboxOperationFields {
  id: string;
  description?: string;
  /** Localized display title for the operation's projected action (single-line, no arguments/plurals, max 80 chars). */
  title_text?: TextRef;
  /** Localized display description for the operation's projected action (single-line, no arguments/plurals, max 400 chars). */
  description_text?: TextRef;
  errors: Array<{ code: string; description: string }>;
  effects: SandboxEffects;
  /**
   * What a command does (113 W1-d): `local_write`, or `destructive` when it deletes what the product cannot bring back. Required on every
   * command of a contract that runs (a read-only proposal may leave it, like its examples) and absent on a query, which reads; nothing is
   * read from the id. A package runs no programs and sends nothing out by itself.
   */
  effect?: SandboxCommandEffect;
  /** Whether the operation sends content outside the Home. Separate from the effects it has permission to use. */
  external?: true;
  /** Offer an otherwise instance-neutral operation only from an instance that runs in a project, never from a Home-scoped one. */
  project_instance?: true;
  /** Local event name announced on this installation's Workbench stage after its component command succeeds. */
  ui_event?: string;
  /** Its input is the person's unsent draft: the work records keep that it was saved, not its words (`ActionMetadata.draft`). */
  draft?: true;
  examples: SandboxOperationExample[];
}

/**
 * A starting point for making one of the package's objects from nothing (contract-design §2.4, batch 44): the SDK projects it into a blank
 * intake (`accepts: []`) on this command's action, `intake_id` the operation's id and `item_kind` the kind it creates. `title` is also the
 * intake's name and button words (at most 40), `hint` its description. `open`, when given, opens that form on the package's stage instead
 * of calling the command at once; the overview's `start` names this operation's action.
 */
export interface SandboxOperationStart extends IntakeStart {
  readonly item_kind: string;
}

export interface SandboxDataOperation extends SandboxOperationFields {
  kind: 'query' | 'command';
  input: SandboxSchema;
  output: SandboxSchema;
  read_protocol?: never;
  action_protocol?: never;
  /** Only on a command. */
  start?: SandboxOperationStart;
  /** The package's own read-only review query and the kinds of objects it can review. */
  trusted_review?: { readonly reader: string; readonly subject_kinds: readonly string[];
    readonly row: TrustedReviewRow };
  /** A launcher's persistent business job, read by a query of this same package. Broker execution ids are separate, ephemeral handles. */
  background_job?: {
    status: string;
    id: string;
    input: string;
    state: string;
    done: readonly string[];
    failed: readonly string[];
  };
}

export type SandboxReadProtocol = { kind: 'subject_context'; subject_kind: string }
  | { kind: 'presentation_values'; subject_kinds: readonly string[] }
  | { kind: 'presentation_overview' }
  | { kind: 'artifact_preview' }
  | { kind: 'search_entries'; kinds: readonly { kind: string; title: string; glyph?: string }[] }
  | { kind: 'resume_summary'; subject_kinds: readonly string[] }
  | { kind: 'work_terminal_prompt'; subject_kind: string };

/** The fixed public action schemas are used verbatim, outside the ordinary sandbox schema subset. */
export interface SandboxReadOperation extends SandboxOperationFields {
  kind: 'query';
  read_protocol: SandboxReadProtocol;
  action_protocol?: never;
  input: ActionSchema;
  output: ActionSchema;
  background_job?: never;
  trusted_review?: never;
  start?: never;
}

/** Fixed platform action protocols whose operations may be queries or commands (`placement_relation` and `settings`). */
export type SandboxActionProtocol =
  | { kind: 'placement_relation'; relation: string; role: PlacementRelationRole; target?: PlacementRelationTarget; subject_kinds?: readonly string[] }
  | { kind: 'image_generation'; role: import('./plugin-role-protocols.js').ImageGenerationRole }
  | { kind: 'workflow_receive'; title: string; icon: string; subject_kind: string }
  | { kind: 'settings'; role: 'read' | 'write' };

export interface SandboxProtocolOperation extends SandboxOperationFields {
  kind: 'query' | 'command';
  action_protocol: SandboxActionProtocol;
  read_protocol?: never;
  input: ActionSchema;
  output: ActionSchema;
  background_job?: never;
  trusted_review?: never;
  start?: never;
}

export type SandboxOperationContract = SandboxDataOperation | SandboxReadOperation | SandboxProtocolOperation;
/** A string is the author’s literal. Generated interface words carry a reference to the owner’s language pack. */
export type SandboxVisibleText = string | TextRef;

/** Sandbox contract settings declaration pointing to this contract's own `action_protocol: { kind: 'settings' }` operations. */
export interface SandboxSettingsDeclaration {
  readonly entries: SettingEntryDeclaration[];
  readonly read_operation: string;
  readonly write_operation: string;
}

/**
 * One state the plugin's records move through (SMP-11): the field every operation carries it in, and each value of that field
 * with its family of the public vocabulary (`STATE_RING_FAMILIES`). The Host writes the signed Manifest's `state_machines` from
 * these (`sandboxStateMachineDeclarations`); a generated plugin declares its states nowhere else.
 */
export interface SandboxStateMachine {
  /** The field's name in the operations' inputs and outputs; its enum lists exactly the keys of `states`. */
  field: string;
  /** Raised when the values, their families, the start or the ends change between releases. */
  version: number;
  /** Value → family key. */
  states: Record<string, string>;
  initial: string;
  terminal: string[];
}

/** On-demand help declared by a generated or sandboxed plugin, accepting either literal copy or owned TextRefs. */
export interface SandboxHelpSectionDeclaration {
  readonly id: string;
  readonly heading: SandboxVisibleText;
  readonly body?: SandboxVisibleText;
  readonly items?: readonly SandboxVisibleText[];
  readonly collapsible?: boolean;
  readonly summary?: SandboxVisibleText;
}

export interface SandboxHelpTopicDeclaration {
  readonly id: string;
  readonly title: SandboxVisibleText;
  readonly first_visit_tip?: SandboxVisibleText;
  readonly sections: readonly SandboxHelpSectionDeclaration[];
}

export interface SandboxHelpDeclaration {
  readonly default_topic?: string;
  readonly topics: readonly SandboxHelpTopicDeclaration[];
}

/** Optional task read group declared inside a sandbox contract over its own read-only query operations. */
export interface SandboxReadGroupDeclaration {
  readonly group_id: string;
  readonly title: string;
  readonly title_text?: TextRef;
  readonly description: string;
  readonly description_text?: TextRef;
  /** Operation ids of this contract's own read-only queries in the group. */
  readonly operations: readonly string[];
}

export interface SandboxPluginContract {
  version: 1;
  pluginId: string;
  revision: string;
  /** The signed Manifest projects this declaration; each language is a file in the package's locales/ directory. */
  ui?: { readonly locales: PluginLocalesDeclaration };
  /** Optional localized permission reasons keyed by permission name; projected onto derived permission rows. */
  permission_reasons?: Readonly<Record<string, TextRef>>;
  /** Optional task read groups over this contract's read-only operations; projected onto Manifest `read_groups`. */
  read_groups?: readonly SandboxReadGroupDeclaration[];
  /** Optional on-demand help topics shown via the platform's Scheme A help entry (VUX-55, VUX-59). */
  help?: SandboxHelpDeclaration;
  operations: SandboxOperationContract[];
  agent_scenario?: { id: string; title: string; instructions: string; tools: { operation: string;
    review?: { kind: string; title: string; fields: { field: string; label: string }[] } }[] };
  scenes?: { id: string; title: string; description: string; trigger: string; instructions: string; subject_kind: string; options: { key: string; description: string }[] }[];
  presentation?: PresentationDeclaration;
  settings_entries?: SandboxSettingsDeclaration;
  artifact_types?: readonly { artifact_type_id: string; schema_version: number; title: string; preview_operation: string; searchable_fields?: readonly string[] }[];
  entities: Array<{ id: string; schema: SandboxSchema; description?: string }>;
  /** Present, possibly empty, on every design made since SMP-11; absent on a contract frozen before it. */
  state_machines?: SandboxStateMachine[];
  pages: Array<{
    id: string;
    title: SandboxVisibleText;
    regions: Array<{ id: string; title: SandboxVisibleText; description?: string; operationIds: string[] }>;
  }>;
  acceptance: Array<{
    id: string;
    description: string;
    steps: Array<{ description: string; operationId?: string; input?: SandboxJson; expected: string }>;
  }>;
}

export interface SandboxIdentity {
  /** The project the instance runs in; `null` for an instance in the Home, which has no project (BL-628). Never a stand-in string. */
  projectId: string | null;
  installationId: string;
  pluginId: string;
  namespace: 'preview' | 'installed';
}

export interface SandboxNetworkRequest {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  headers?: Record<string, string>;
  body?: string;
  /** References only. The host determines the header and prefix for each secret. */
  secretRefs?: string[];
}
export interface SandboxNetworkResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** A request through the account the person bound to a slot (`sdk.connections`): only https addresses on the slot's service, never a credential header. */
export interface SandboxConnectionRequest {
  url: string;
  /** Which record's account, on a `per_record` slot (and only there). */
  record_key?: string;
  method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
}
export interface SandboxConnectionResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** Whether the Host added the bound account's credential; `false` means the request went out anonymously. */
  authenticated: boolean;
}
/** Whether a slot (a record's, on a `per_record` slot) has an account, its name and state; never which connection or a credential. */
export interface SandboxConnectionDescription {
  bound: boolean;
  display_name?: string;
  state?: 'connected' | 'reauth_required' | 'disconnected';
}

/** A file as it crosses the channel: its name and its bytes in base64 (the Host decodes and checks it before it reads any of it). */
export interface SandboxMaterialFile { file_name: string; data_base64: string }
/** What a plugin chooses for one read; the Host's own limits are not the plugin's to set. */
export interface SandboxMaterialRequest {
  timeoutMs?: number;
  textFormat?: 'text' | 'markdown';
  pdfMode?: 'text' | 'ocr';
  ocrLanguages?: Array<'zh-Hans' | 'zh-Hant' | 'en-US' | 'ja-JP'>;
}
/**
 * What `extract` answers, as plain JSON. These are the sandbox's own types, not the Host's `MaterialExtraction`: the declarations a generated
 * plugin is compiled against must stand alone (the isolated compiler has no DOM or Node library, and the Host's service types name a
 * DOM global). The broker passes the Host's answer through `extractionJson`, so a Host type that drifts away from this one stops the build.
 */
export interface SandboxMaterialExtraction {
  text: string;
  title?: string;
  extractor: string;
  pages: Array<{ number: number; text: string; method: string; confidence: number | null; lines?: Array<{ text: string; confidence: number | null }> }>;
  segments?: Array<{ start_seconds: number; end_seconds: number; text: string }>;
  coverage: { status: 'sufficient' | 'partial' | 'insufficient'; truncated?: boolean; processed_pages: number; total_pages: number; issues: string[] };
}
/** What `readSource` answers, as plain JSON: the page's text with where it came from (see `SandboxMaterialExtraction`). */
export interface SandboxMaterialSourceContent {
  text: string;
  title?: string;
  source_url: string;
  provider: string;
  extractor: string;
  coverage: SandboxMaterialExtraction['coverage'];
  pages?: SandboxMaterialExtraction['pages'];
  segments?: SandboxMaterialExtraction['segments'];
}
/** What `readDocuments` answers, as plain JSON (see `SandboxMaterialExtraction`). */
export interface SandboxMaterialDocumentBatch {
  documents: Array<{ name: string; format: 'markdown' | 'html' | 'text' | 'csv'; content: string; coverage: { status: 'sufficient' | 'partial' | 'insufficient'; issues: string[]; truncated?: boolean } }>;
  warnings: string[];
}

/**
 * One file or folder of the plugin's own files (`owner_files`) as it crosses the channel. A path is relative to the files' root, `/`-separated,
 * and starts with one of the top-level entries the Manifest declares; the Host refuses anything else, links and special nodes included.
 */
export type SandboxOwnerFileInfo = { kind: 'file'; byte_length: number } | { kind: 'directory' };
export interface SandboxOwnerFileEntry { name: string; kind: 'file' | 'directory' }
/** A file's bytes as base64; one file is at most 256 KiB, so a read fits the channel. */
export interface SandboxOwnerFileContent { data_base64: string; byte_length: number }
/** One step of a write; the steps of one call run in order on the Host's side and stop at the first one it refuses. */
export type SandboxOwnerFileChange =
  | { op: 'mkdir'; path: string }
  | { op: 'write'; path: string; data_base64: string; mode: 'create' | 'replace' }
  | { op: 'replace_atomic'; path: string; data_base64: string }
  | { op: 'copy'; from: string; to: string }
  | { op: 'remove'; path: string }
  | { op: 'set_access'; path: string; access: 'readonly' | 'readwrite' };

/** One part of an original file as it crosses the channel: at most 256 KiB of bytes, the file's size and the opaque revision a later part passes back. */
export interface SandboxOriginalPart { data_base64: string; byte_length: number; size: number; revision: string }
/** One part of an attached picture: `byte_length` bytes from where the part was asked for, of `size` in all. */
export interface SandboxAttachmentPart { data_base64: string; byte_length: number; size: number; media_type: string }

/** A model the person configured in this Home, as it crosses the channel: names and capabilities, never an endpoint or a credential. */
export interface SandboxModelSelection { provider_id: string; model_id: string }
export interface SandboxModelChoice extends SandboxModelSelection { label: string; vision?: boolean; reasoning_effort: boolean }
/** The package's model settings as the Host shows them to it: the enabled providers by name and model, never an endpoint, a connection or a credential. */
export interface SandboxModelSettingsView {
  configured: boolean;
  source: 'selection' | 'provider' | 'environment' | 'none';
  selection?: SandboxModelSelection;
  effective_selection?: SandboxModelSelection;
  providers: Array<{ provider_id: string; name: string; enabled: boolean; has_credential: boolean; models: Array<{ model_id: string; display_name: string; enabled: boolean }> }>;
}
/** A business slot of the package's own image connections and the address it uses. */
export interface SandboxImageTarget { slot_id: string; base_url: string }
export interface SandboxImageConnection { connection_id: string; display_name: string; state: string; target_origin?: string }
export interface SandboxImageState { connection_id: string | null; available: boolean; has_key: boolean; revision: string; reason?: string }
export interface SandboxImageRequest extends SandboxImageTarget {
  expected_revision: string;
  protocol: 'openai-images' | 'gemini';
  model: string;
  prompt: string;
  size?: string;
  aspect_ratio?: string;
}
/** What `generate` gives the package: at most `SANDBOX_IMAGE_LIMITS.max_images` pictures, each at most `max_image_bytes` and `max_bytes` in all, as base64. */
export interface SandboxImageResult { images: Array<{ base64: string; mime?: string }>; revision: string }
/**
 * How a result crosses the channel (BL-918). The Host holds the pictures for the operation call that asked, and `imageGeneration.generate` answers with
 * their sizes; the worker reads them in parts of at most `part_bytes` with `imageGeneration.readRange` and forgets them with `imageGeneration.releaseResult`.
 * The result id is the Host's own and good only inside that call; the worker assembles the base64 the package sees, so a package never handles parts.
 */
export interface SandboxImageDescriptor { result_id: string; revision: string; images: Array<{ byte_length: number; mime?: string }> }
export interface SandboxImageRange { result_id: string; image_index: number; offset: number; length: number }
/** One part of a held picture: at most `part_bytes` bytes, where it starts, and the picture's size. */
export interface SandboxImagePart { offset: number; byte_length: number; size: number; data_base64: string }
export const SANDBOX_IMAGE_LIMITS = Object.freeze({ max_images: 4, max_image_bytes: 4 * 1024 * 1024, max_bytes: 8 * 1024 * 1024, part_bytes: 256 * 1024 });
export type SandboxModelAvailability =
  | { available: true; runtime_label?: string; vision?: boolean }
  | { available: false; code: string; reason: string; runtime_label?: string; vision?: boolean };
/**
 * One request to the model. The text is never the package's own: `prompt_id` names one of the instructions the package registered with the Host
 * (`PluginDefinition.instructions`), whose body is the person's version of it, and `data` is this call's material, appended after it by the Host.
 * `system_id` names a second registered instruction, sent as the system prompt. No images, callbacks or signals cross the channel.
 */
export interface SandboxModelRequest {
  prompt_id: string;
  data: string;
  system_id?: string;
  selection?: SandboxModelSelection;
  /** `json`: the answer is decoded and handed over as `value` too; the plugin checks its shape. The default is `text`. */
  output?: 'text' | 'json';
  timeout_ms?: number;
  max_output_tokens?: number;
}
export interface SandboxModelResult { text: string; value?: SandboxJson; usage?: { input_tokens: number; output_tokens: number } }

/** What a statement in the project's library takes and gives back across the channel: no BLOBs, no integers past 2^53. */
export type SandboxSqlValue = null | number | string;
export type SandboxSqlRow = { [column: string]: SandboxSqlValue };
export interface SandboxSqlStatement { sql: string; parameters?: SandboxSqlValue[] }
export interface SandboxSqlWrite extends SandboxSqlStatement {
  /** Abort the transaction unless this statement updates exactly this many rows. */
  expected_changes?: number;
}

export interface SandboxSdk {
  /** The same text tools as the public SDK, supplied by the sandbox's trusted bootstrap. */
  readonly t: UiTextTool;
  readonly say: UiSayTool;
  readonly format: UiFormatTool;
  storage: {
    get(key: string): Promise<SandboxJson>;
    set(key: string, value: SandboxJson): Promise<void>;
    delete(key: string): Promise<void>;
    list(prefix?: string): Promise<Array<{ key: string; value: SandboxJson }>>;
  };
  scenes: { run(localId: string, input: { content: string }): Promise<SandboxJson> };
  artifacts: {
    get(reference: { artifact_id: string; version: number }): Promise<SandboxJson>;
    put(value: { artifact_id: string; version: number; artifact_type_id: string; schema_version: number; title: string; media_type: string;
      subject: { kind: string; id: string }; revision: string; payload: SandboxJson }): Promise<SandboxJson>;
  };
  capability: { call(id: string, input: SandboxJson): Promise<SandboxJson> };
  events: { publish(id: string, payload: SandboxJson): Promise<void> };
  network: { request(request: SandboxNetworkRequest): Promise<SandboxNetworkResponse> };
  resource: { read(name: string): Promise<string> };
  /**
   * The plugin's own tables in the project's library. The Host checks every statement against the tables the plugin's Manifest
   * declares: a read is one `SELECT` or `WITH`, and `transaction` runs `INSERT`, `UPDATE` or `DELETE` statements in one write
   * transaction on the Host's side, all of them or none.
   */
  projectDatabase: {
    get(sql: string, parameters?: SandboxSqlValue[]): Promise<SandboxSqlRow | null>;
    all(sql: string, parameters?: SandboxSqlValue[]): Promise<SandboxSqlRow[]>;
    transaction(statements: SandboxSqlWrite[]): Promise<Array<{ changes: number }>>;
  };
  /**
   * The plugin's own library in the partition the call runs in (`databases.partition`): the same statements, limits and process as
   * `projectDatabase`, over a file that is wholly the plugin's, the same library a built-in plugin with `databases.partition` gets as
   * `services.database`. Another partition's library is never reached. Declare `effects.database: ['read']` or `['read', 'write']`; a query cannot write.
   */
  database: {
    get(sql: string, parameters?: SandboxSqlValue[]): Promise<SandboxSqlRow | null>;
    all(sql: string, parameters?: SandboxSqlValue[]): Promise<SandboxSqlRow[]>;
    transaction(statements: SandboxSqlStatement[]): Promise<Array<{ changes: number }>>;
  };
  /**
   * Requests through the account the person bound to one of the Manifest's connection slots. The credential never reaches the plugin and
   * only the slot's service can be reached; a query may only send `GET` and `HEAD`. Declare the slot in the operation's `effects.connections`.
   * `describe` tells whether there is an account; `release` unbinds a record's account on a `per_record` slot (not from a query).
   */
  connections: {
    request(slot_id: string, request: SandboxConnectionRequest): Promise<SandboxConnectionResponse>;
    describe(slot_id: string, record_key?: string): Promise<SandboxConnectionDescription>;
    release(slot_id: string, record_key: string): Promise<void>;
  };
  /**
   * The Host's readers of files the plugin already holds (`services.materials`): `readDocuments` reads Markdown, HTML, text, CSV, DOCX or
   * a ZIP of those, `extract` reads one file (PDF, image, office document) as text, `imageTextAvailable` says whether an image's text can
   * be read on this machine now. Declare `effects.materials: ['read']` on the operation. A file and a result cross as JSON, so a read
   * is bounded by the channel (half of 1 MiB for the result); pages and the Host's helpers are not the plugin's to choose.
   * `readSource` (`effects.materials: ['fetch']`) reads a public https page for its text: the page's host must be one of the operation's approved
   * `networkDomains`, and the read (its redirects, and the interfaces and media of sites the Host knows) goes to those hosts only.
   * `readLocalPage` (`effects.materials: ['fetch_local']`) is a page on this machine: the plugin names an address as data, the Host decides
   * whether it may be read (plain HTTP to a loopback name, never the Host's own ports) and fetches it, and only the extracted text comes back.
   * `claimOriginal`, `readOriginal` and `releaseOriginal` (`effects.materials: ['original']`) keep, read and forget the file the person handed
   * the Host's entry, by a key the plugin chooses; no path is ever shown, and `readOriginal` takes the file (at most 32 MiB, or `maxBytes`) in
   * parts over the channel, each part checked by the Host, the whole refused if the file changes meanwhile. Neither is allowed in a query.
   */
  materials: {
    imageTextAvailable(): Promise<boolean>;
    readDocuments(files: SandboxMaterialFile[], request?: Pick<SandboxMaterialRequest, 'timeoutMs'>): Promise<SandboxMaterialDocumentBatch>;
    extract(file: SandboxMaterialFile, request?: SandboxMaterialRequest): Promise<SandboxMaterialExtraction>;
    readSource(url: string): Promise<SandboxMaterialSourceContent>;
    readLocalPage(url: string): Promise<SandboxMaterialExtraction>;
    claimOriginal(record_key: string): Promise<void>;
    readOriginal(record_key: string, request?: { maxBytes?: number }): Promise<{ bytes: Uint8Array }>;
    releaseOriginal(record_key: string): Promise<void>;
    /** A file the person brought into this plugin's conversation, kept as this installation's attachment in this project (`materials:read`). */
    attach(file: SandboxMaterialFile, request?: { expected_kind?: 'image' }): Promise<ConversationAttachment>;
    /** One of this installation's attachments read back: its text, or a picture's bytes (read in parts of at most 256 KiB). */
    readAttachment(ref: MaterialRef, request: { as: 'text' | 'image' }): Promise<ConversationAttachmentContent>;
  };
  /** Existing project ids only, up to 200 per request; needs effects.projects: ['exist'] and the current optional Manifest projects:exist grant. */
  projects: { exist(ids: readonly string[]): Promise<Readonly<Record<string, boolean>>> };
  /**
   * The plugin's own files, the ones its Manifest declares (`owner_files`): by relative path only, never the folder's location. `read` is
   * one file of at most 256 KiB (`null` when there is none); `write` takes up to 16 steps and 512 KiB of bytes at once, each file at most
   * 256 KiB. Declare `effects.ownerFiles: ['read']` or `['read', 'write']` on the operation; a query cannot write.
   */
  ownerFiles: {
    stat(path: string): Promise<SandboxOwnerFileInfo | null>;
    list(path: string): Promise<SandboxOwnerFileEntry[]>;
    read(path: string): Promise<SandboxOwnerFileContent | null>;
    write(changes: SandboxOwnerFileChange[]): Promise<void>;
  };
  /**
   * The Host's text model (`services.model`, PG-017 P1). `choices` and `availability` need `effects.model: ['read']`; `complete` needs `['invoke']`, in a
   * command only, and the Host runs it inside the operation's own concurrent action that declares `model:invoke`. A request names a registered
   * instruction instead of carrying text (see `SandboxModelRequest`), so nothing the package writes reaches the model except as data after it.
   */
  model: {
    choices(): Promise<SandboxModelChoice[]>;
    availability(selection?: SandboxModelSelection): Promise<SandboxModelAvailability>;
    complete(request: SandboxModelRequest): Promise<SandboxModelResult>;
    /** This package's own selection among the models the person enabled (`effects.modelSettings`); `save` takes a command and chooses, it cannot add a provider or an address. */
    settings: {
      read(): Promise<SandboxModelSettingsView>;
      save(selection: SandboxModelSelection): Promise<SandboxModelSettingsView>;
    };
  };
  /**
   * The person's image generation (`effects.imageGeneration`). A connection is the person's: it reaches only the address they pinned it to, so
   * `bind` and `generate` fail for a connection that was never used at that address. `generate` runs inside one of the package's own concurrent actions
   * and the result is bounded by `SANDBOX_IMAGE_LIMITS`; it arrives whole or not at all.
   */
  imageGeneration: {
    connections(): Promise<SandboxImageConnection[]>;
    inspect(target: SandboxImageTarget): Promise<SandboxImageState>;
    bind(target: SandboxImageTarget, connection_id: string): Promise<void>;
    unbind(slot_id: string): Promise<void>;
    generate(request: SandboxImageRequest): Promise<SandboxImageResult>;
  };
  /**
   * Background work (`services.background`, PG-017 P3). `start` accepts one run of a command operation the calling operation declared in
   * `effects.background`, with a JSON input, and returns its execution id as soon as the Host has accepted it; the run happens in a second
   * sandbox process of the same package, one operation at a time, so it never holds up the operations of the first. Nothing carries its
   * result back: the operation writes what it means to keep through the SDK, and it is not replayed if its process dies. `cancel` stops an
   * execution this sandbox accepted (`false` for one that has already ended). The Host stops every execution when the installation stops,
   * is revoked, or its project is deleted, and an execution that is stopped writes nothing more.
   */
  background: {
    start(operation: string, input: SandboxJson): Promise<string>;
    cancel(id: string): Promise<boolean>;
  };
  /** The platform's question card, action card and next-step row as html, in the call's language (`services.interaction`); nothing to declare. */
  interaction: import('./plugin-interaction.js').PluginInteractionClient;
}

export type SandboxOperations = Record<string, (input: SandboxJson, sdk: SandboxSdk) => Promise<SandboxJson>>;
export type SandboxSdkMethod = 'storage.get' | 'storage.set' | 'storage.delete' | 'storage.list'
  | 'projects.exist'
  | 'scenes.run' | 'artifacts.get' | 'artifacts.put' | 'capability.call' | 'events.publish' | 'network.request' | 'resource.read'
  | 'projectDatabase.get' | 'projectDatabase.all' | 'projectDatabase.transaction' | 'connections.request' | 'connections.describe' | 'connections.release'
  | 'database.get' | 'database.all' | 'database.transaction'
  | 'materials.imageTextAvailable' | 'materials.readDocuments' | 'materials.extract' | 'materials.readSource' | 'materials.readLocalPage'
  | 'materials.claimOriginal' | 'materials.readOriginalRange' | 'materials.releaseOriginal' | 'materials.attach' | 'materials.readAttachment' | 'materials.readAttachmentPart'
  | 'ownerFiles.stat' | 'ownerFiles.list' | 'ownerFiles.read' | 'ownerFiles.write'
  | 'model.choices' | 'model.availability' | 'model.complete'
  | 'model.settings.read' | 'model.settings.save'
  | 'imageGeneration.connections' | 'imageGeneration.inspect' | 'imageGeneration.bind' | 'imageGeneration.unbind' | 'imageGeneration.generate'
  | 'imageGeneration.readRange' | 'imageGeneration.releaseResult'
  | 'background.start' | 'background.cancel'
  | 'interaction.questionHtml' | 'interaction.cardHtml' | 'interaction.nextStepsHtml';

/** Only one active operation per channel. Every host request belongs to that invocation. */
export type SandboxWorkerMessage =
  | { type: 'ready'; operations: string[] }
  | { type: 'result'; id: string; value: SandboxJson }
  | { type: 'error'; id: string; code: string; message: string }
  | { type: 'sdk'; id: string; callId: string; method: SandboxSdkMethod; args: SandboxJson[] };
export type SandboxHostMessage =
  | { type: 'call'; id: string; operationId: string; input: SandboxJson; locale: string | null }
  | { type: 'locale-pack'; part: string }
  | { type: 'sdk-result'; id: string; value: SandboxJson }
  | { type: 'sdk-error'; id: string; code: string; message: string };

/**
 * A sandboxed integration (BL-530): a signed package whose Manifest is an Integration Plugin's and whose contract has exactly these
 * operations, with these schemas and effects. The platform names them, not the plugin; the Host's proxy calls them for each source and
 * reads what comes back as the source's pull. `account` is the one the plugin may leave out.
 */
export const SANDBOX_INTEGRATION_OPERATIONS = { health: 'integration.health', poll: 'integration.poll', account: 'integration.account', presentation: 'integration.presentation' } as const;
/**
 * The slot an integration's requests use the source's own account through (S-95): the Host's proxy gives a pull the connection the person
 * chose for the source, for that one call. It is no slot of the Manifest's and nothing binds it.
 */
export const SANDBOX_INTEGRATION_SOURCE_SLOT = 'source';
/** Most items one pull returns; a cursor is the plugin's own text, kept by the Feed and handed back on the next pull. */
export const SANDBOX_INTEGRATION_LIMITS = { items: 200, cursorLength: 16_384, configLength: 16_384 } as const;

const text = (maxLength: number, minLength = 0): SandboxSchema => ({ type: 'string', minLength, maxLength });
/** What every operation of a sandboxed integration receives about the source: its id, its settings as JSON text, whether it has an account. */
const SOURCE: Record<string, SandboxSchema> = {
  source_id: text(128, 1), config_json: text(SANDBOX_INTEGRATION_LIMITS.configLength), has_connection: { type: 'boolean' },
};
const object = (properties: Record<string, SandboxSchema>, required: string[]): SandboxSchema => ({ type: 'object', properties, required });

const ITEM = object({
  externalId: text(256, 1), title: text(512), summary: text(4096), body: text(65_536), url: { type: 'string', format: 'uri', maxLength: 4096 },
  occurredAt: { type: 'string', format: 'date-time' }, kind: { type: 'string', enum: ['message', 'notification', 'issue', 'pr', 'mention', 'update'] },
  priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] }, tags: { type: 'array', maxItems: 32, items: text(64) }, author: text(256),
}, ['externalId', 'title', 'summary']);

/** The schemas and effects of each operation (`account` is optional); a package's contract must carry them exactly. */
export const SANDBOX_INTEGRATION_CONTRACT: Readonly<Record<keyof typeof SANDBOX_INTEGRATION_OPERATIONS, Pick<SandboxDataOperation, 'kind' | 'input' | 'output' | 'effects'>>> = {
  health: {
    kind: 'query', input: object(SOURCE, ['source_id', 'config_json', 'has_connection']),
    output: object({ ok: { type: 'boolean' }, status: { type: 'string', enum: ['connected', 'disconnected', 'error', 'needs_auth'] }, message: text(2048), action: text(512) }, ['ok', 'status', 'message']),
    effects: { connections: [SANDBOX_INTEGRATION_SOURCE_SLOT] },
  },
  poll: {
    kind: 'query',
    input: object({ ...SOURCE, cursor: text(SANDBOX_INTEGRATION_LIMITS.cursorLength), rebuild: { type: 'boolean' } }, ['source_id', 'config_json', 'has_connection', 'rebuild']),
    // `ok: true` carries `items` and `cursor`; `ok: false` carries `failure` and `message`. The Host checks which before anything reaches the Feed.
    output: object({
      ok: { type: 'boolean' }, items: { type: 'array', maxItems: SANDBOX_INTEGRATION_LIMITS.items, items: ITEM }, cursor: text(SANDBOX_INTEGRATION_LIMITS.cursorLength),
      failure: { type: 'string', enum: ['needs_auth', 'configuration', 'network', 'provider', 'rate_limited', 'stale_history'] }, message: text(2048), action: text(512),
      http_status: { type: 'integer' }, retry_after_at: { type: 'string', format: 'date-time' },
    }, ['ok']),
    effects: { connections: [SANDBOX_INTEGRATION_SOURCE_SLOT] },
  },
  account: {
    kind: 'query', input: object({ ...SOURCE, cursor: text(SANDBOX_INTEGRATION_LIMITS.cursorLength) }, ['source_id', 'config_json', 'has_connection', 'cursor']),
    // Without `account_label` the source's label stays as it is.
    output: object({ account_label: text(256, 1) }, []), effects: {},
  },
  presentation: {
    kind: 'query', input: object({ presentation_id: text(64, 1), cursor_json: text(SANDBOX_INTEGRATION_LIMITS.cursorLength) }, ['presentation_id']),
    // The bounded sandbox schema has no nullable union. The same finite SourcePresentation travels as JSON and the shared SDK
    // validator checks every field after decoding, including home_url:null, exactly as for an in-process presenter.
    output: object({ presentation_json: text(32_768, 2) }, ['presentation_json']),
    effects: {},
  },
};
