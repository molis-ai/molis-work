import type { BoundActionClient, ActionAvailability, ActionError } from "./actions.js";
import type { UiPageContribution } from "./ui.js";
import type { InvalidateTarget } from "./refresh.js";
import type { PluginArtifactClient, PluginProcessItemClient, PluginExecutionControl } from "./plugin-capability-specs.js";
import type { PluginEventsClient } from "./plugin-events.js";
import type { PluginInputsClient, PluginOutputsClient } from "./plugin-wiring.js";
import type { ImageModelApiFormat, ModelProviderCheckReason } from "../services/models.js";
import type { InteractionOperationView, InteractionQuestionView, InteractionStepRow } from "./ui-surface-types.js";
import type { AgentPendingQuestion } from "../services/agent-interaction.js";
import type { AssistantCard } from "../services/assistant-parts.js";
import type { ConversationAttachment, ConversationAttachmentContent, ConversationAttachmentRequest, ConversationAttachmentUploadRequest, MaterialExtractorEntry, MaterialExtractorQuery, MaterialDocumentBatch, MaterialDocumentOptions, MaterialExtraction, MaterialExtractionOptions, MaterialSource, MaterialSourceContent, MaterialUpload } from "../services/materials.js";
import type { MaterialRef } from "./project-materials.js";
import type { BoundedInferenceReceipt } from "../services/agent-host.js";
import type { AgentOnDemandTextMaterial } from "../services/agent-host-start.js";
import type { PromptCall } from "./model-prompts.js";

export type { MaterialSourceContent } from "../services/materials.js";

// ── plugin-host-services.ts ──

/** Opaque, personal installation data. The author owns serialization, not storage paths or SQL. */
export interface PluginPrivateStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): boolean;
  /**
   * Optional atomic replacement within this installation. null expects an absent
   * key; a string expects that exact stored value. false means nothing changed.
   * Authors needing conflict detection must reject a Host without this method;
   * get followed by set is not an equivalent implementation.
   */
  compareAndSet?(key: string, expected: string | null, value: string): boolean;
}

/** What a plugin says changed: for the pages that show it, and for whatever waits for one of `subjects` (`services.due.watch`). */
export interface PluginInvalidateTarget extends InvalidateTarget {
  /** What became of `subjects`; left out, they changed. `made`: they are there only now, new or put back. `gone`: they were deleted. `same`: only something kept beside them moved on, such as when they were last fetched. */
  readonly objects?: "made" | "gone" | "same";
  /** Where all of `subjects` stand now, in the plugin's own word for it (`done`, `closed`), for whatever waits for one of them to (`ObjectChange`). One plain word (`OBJECT_STATE_WORD`); anything else is left out. */
  readonly state?: string;
}

export interface PluginUiClient {
  register(contribution: UiPageContribution): void;
  unregister(contributionId: string): void;
  /**
   * Ask receiving surfaces to reread under their own authority in this installation's partition. Omitting the target means
   * { topics: ["self"] }. With no receiving surface this is a silent no-op. Calls after deactivation are still refused (C-09).
   */
  invalidate(target?: PluginInvalidateTarget): void;
}

/**
 * The Host's action directory as the plugin's own running action's caller sees it, for a plugin whose Manifest declares `actions:delegate`.
 * Every call runs as the original caller under the workflow audience, never with the plugin's own grants; a target that audience or that
 * caller's permissions do not reach is refused (docs/system/SECURITY-INVARIANTS.md S-43).
 */
export interface PluginActionDirectory {
  /**
   * User entry points receive localized display titles and descriptions. The model directory uses the declared semantics. `of` reads one
   * plugin's actions only, and among `dependencies` starts it first when it is asleep in this project: what falls due may need a plugin
   * nobody has open. One that is not enabled here is refused, never started.
   * A plugin preparing a self-contained document through `directory` can request `title_locales` for display in the document.
   * This adds only the display names of plugins already in the result, never their dictionaries or any additional actions.
   */
  discover(of?: { readonly plugin_id: string }, display?: { readonly provider_titles: "all-locales" }): Promise<readonly import("./actions.js").ActionView[]>;
  /** The one view of `reference` that `discover` would show, read without the whole directory. */
  discoverOne(reference: import("./actions.js").ActionReference): Promise<import("./actions.js").ActionView | undefined>;
  invoke<Output = unknown>(reference: import("./actions.js").ActionReference, input: unknown, control?: PluginExecutionControl): Promise<Output>;
  /** Refuses as `invoke` would before the target runs (a target this caller cannot reach, an input its schema rejects); runs and logs nothing. */
  check(reference: import("./actions.js").ActionReference, input: unknown): Promise<void>;
}

/** Query delegation uses the active Runtime action's caller, never a caller supplied by the plugin. */
export interface PluginActionClient extends BoundActionClient {
  /**
   * Whether an action is registered and ready, without calling it; synchronous, so an action's own availability can depend
   * on it. A stopped instance or a Host with no check answers unavailable. A call still
   * checks its caller, input and authority.
   */
  availability(reference: import("./actions.js").ActionReference): import("./actions.js").ActionAvailability;
  invokeQuery<Input = unknown, Output = unknown>(reference: import("./actions.js").ActionReference, input: Input): Promise<Output>;
  /** Dynamic dependencies as this installation, with its own grants and plugin audience; requires actions:invoke. */
  readonly dependencies?: PluginActionDirectory;
  /** Present only when the Manifest declares `actions:delegate`; every call also needs the installation's grant. */
  readonly directory?: PluginActionDirectory;
}

/**
 * Read-only access to a superseded plugin's library and owner files in this same partition (S14, S-predecessor-read). Present only when
 * `manifest.supersedes` is declared and the person holds an active lasting `plugin:read-predecessor:<uuid>` grant in this scope; every
 * handle invalidates immediately on revocation or disablement (C-09).
 */
export interface PluginPredecessorClient {
  readonly plugin_uuid: string;
  /** Opens `<partition>/libraries/<predecessor_uuid>.db` read-only (`null` if absent); never creates a file or writes (C-10/C-12). */
  database(): import("./plugin-data-specs.js").PluginDatabaseReader | null;
  /** Read-only reader for `<partition>/plugin-files/<predecessor_uuid>/` (`null` if absent); refuses symlinks and escapes (C-03/C-10). */
  readonly files: import("./plugin-capability-specs.js").PluginOwnerFilesReader | null;
}

export interface PluginHostServices {
  /** Local full-text matches in relevance order, as positions in the texts the caller supplied. */
  readonly retrieval?: { rank: import("../services/search.js").RankTextCandidates };
  readonly sync?: import("./plugin-sync.js").PluginSyncClient;
  /** Pure archive projection; never imports or starts a runtime. */
  readonly savedHistory?: {
    view(json: string): import("../services/agent-host.js").AgentSavedHistoryView;
    validate(json: string): {sessionId:string};
    /** Only canonical saved sessions owned by this project and plugin; never executes or imports. */
    read(runtimeId:string,sessionId:string):Promise<string>;
  };
  /** What this plugin tells the person, under the kinds its Manifest declares. */
  readonly notifications?: import("./notifications.js").PluginNotificationClient;
  /** Public metadata of installations in this activation's scope. */
  readonly installations?: import("./plugin-core-specs.js").PluginInstallationClient;
  /** Whether project ids the plugin holds still exist (BL-680); present with `projects:exist`, answers yes or no per id passed and nothing else. */
  readonly projects?: import("./plugin-core-specs.js").PluginProjectsClient;
  /** The project's Attention entries (the Inbox's); present with `attention:read` or `attention:write` (PG-087, PG-094 S9-0b). */
  readonly attention?: import("./plugin-attention.js").PluginAttentionClient;
  /** The project's Context Ledger edges; present with `context-ledger:read` or `context-ledger:write`. Writes join the plugin's own library transaction (PG-087, PG-094 S9-0b). */
  readonly contextLedger?: import("./plugin-attention.js").PluginContextLedgerClient;
  /** The judgments of the uses this plugin's Manifest declares (`judgment_uses`); present with any `judgments:*` permission. Its ledger is not part of the plugin's project transaction (S-89, S-90). */
  readonly judgments?: import("./plugin-judgments.js").PluginJudgmentsClient;
  /** Pieces of work for an AI, started, read and stopped by their id. */
  readonly agents?: import("./plugin-capability-specs.js").PluginAgentClient;
  /** One finite continuation of an accepted action; business jobs and recovery remain plugin-owned. */
  readonly background?: import("./plugin-capability-specs.js").PluginBackgroundClient;
  /** Work of this plugin the person let run with nobody there; present when the Manifest declares a command with `trusted_grant`. */
  readonly unattended?: import("./plugin-capability-specs.js").PluginUnattendedClient;
  /** Host-bound entry to this Plugin's declared public actions; no arbitrary capability access. */
  readonly actions?: PluginActionClient;
  /** This installation's private key-value storage; every operation asks the permission service for `storage:private` (batch 113 P3). */
  readonly storage?: PluginPrivateStorage;
  /**
   * Plugin-owned SQLite, for a plugin the Host runs itself that declares a library: with `databases.partition`, the library of the partition
   * the (plugin, partition) instance runs in (S-partition-isolation). By Manifest declaration (PG-022).
   */
  readonly database?: import("./plugin-data-specs.js").PluginDatabase;
  /** The keys the Manifest declares in `person_settings`, for the person and this plugin's own background (S-person-settings-private). */
  readonly personSettings?: import("./plugin-capability-specs.js").PluginPersonSettingsClient;
  /** A per-partition instance's own due entries (`databases.partition`): handed back to `onDue` at their time, waking only this instance. */
  readonly due?: import("./plugin-capability-specs.js").PluginDueClient;
  readonly ownerFiles?: import("./plugin-capability-specs.js").PluginOwnerFilesClient;
  /** Read-only access to the superseded plugin's partition library and owner files, only when `supersedes` is declared and granted (S14). */
  readonly predecessor?: PluginPredecessorClient;
  /** Present when the Manifest declares terminal:run and the Host runs the plugin itself (S-103). */
  readonly terminal?: PluginTerminalClient;
  /** Present when the Manifest declares `vcs` and `vcs:run` and the Host runs the plugin itself (S-git-plugin-command-scope); reading only. */
  readonly vcs?: import("./plugin-vcs.js").PluginVcsClient;
  /** Present when the Manifest declares `reviews.kinds` and the Host runs the plugin itself: person-reviewed operations of its own kinds. */
  readonly reviews?: import("./plugin-reviews.js").PluginReviewsClient;
  /**
   * The Host's text model, for a plugin the Host runs itself; each call asks the permission service for `model:read` (the list and
   * availability) or `model:invoke` (batch 113 P3); requests only from its own concurrent actions that declare `model:invoke`.
   */
  readonly model?: PluginModelClient;
  /** Pictures made with the person's image models, by Manifest declaration (`image_generation`, PG-102). */
  readonly imageGeneration?: import("./plugin-host-specs.js").PluginImageGenerationClient;
  /** Which of the Manifest's `local_tools` this machine has (PG-112); only for a plugin the Host runs itself that declares them, with `local-tools:read`. */
  readonly localTools?: import("./plugin-capability-specs.js").PluginLocalToolsClient;
  /** Host material readers; each call asks the permission service for its service: materials:read on the space's default, materials:original only where the Manifest declares it, materials:fetch and materials:fetch_local only on a stored allow (batch 113 P3). */
  readonly materials?: PluginMaterialsClient;
  /** Requests through the accounts the person bound to the Manifest's connection slots, when it declares `connections:use` (S-57). */
  readonly connections?: import("./plugin-connections.js").PluginConnectionsClient;
  /** Pulling public sources and reading evidence bodies through the platform, when the Manifest declares `sources:pull_public_feed`, `sources:pull_query` or `evidence:read` (S-97, provisional). */
  readonly sourcePull?: import("./plugin-source-pull.js").PluginSourcePullClient;
  /** This instance's holds in the platform's evidence ledger, and deleting the bodies nobody holds; each call asks the permission service for `evidence:collect` (S-98, batch 113 P3). */
  readonly evidence?: import("./plugin-source-pull.js").PluginEvidenceClient;
  /** A person-authorized directory; each call asks the permission service for `directory:read` (batch 113 P3); the Host never lets the Plugin name an absolute path. */
  readonly directory?: import("./plugin-directory.js").PluginDirectoryService;
  /** A Home activation that consumes 成果 reads those of the project each of its actions is called for; it publishes none. */
  readonly artifacts?: PluginArtifactClient;
  /** Present when the Manifest declares `process_items.produces`. */
  readonly processItems?: PluginProcessItemClient;
  /**
   * Present for a partition instance whose Manifest declares `artifacts.produces` (batch 111): fixing one of its objects as a version it
   * keeps itself, its record in a platform table of its own library and its bytes in the Home's store, never written back onto the object.
   */
  readonly fixedVersions?: import("./plugin-fixed-versions.js").PluginFixedVersionsClient;
  readonly ui: PluginUiClient;
  /**
   * The platform's question card, action card and next-step row as data, in the call's language (PG-062): what a plugin that runs
   * an Agent's round on its own page shows the way the Assistant does. The Host gives it to every activation; no permission.
   */
  readonly interaction?: import("./plugin-host-specs.js").PluginInteractionClient;
  /** Present when the Manifest declares published events. */
  readonly events?: PluginEventsClient;
  /** Present when the Manifest declares input ports. */
  readonly inputs?: PluginInputsClient;
  /** Present when the Manifest declares output ports. */
  readonly outputs?: PluginOutputsClient;
}

/**
 * Where a plugin's terminal starts (S-103): a folder of a workspace linked to the project of the call (`workspace_id` from that project's
 * list, or the project's output directory without it; this root also needs workspace:read), or of the plugin's own declared owner
 * files. `path` is relative to that root, `/`-separated.
 */
export type PluginTerminalDirectory =
  | { readonly root: "workspace"; readonly workspace_id?: string; readonly path?: string }
  | { readonly root: "owner_files"; readonly path?: string };

/**
 * What a plugin's terminal runs (S-103): one of the platform's runtime recipes by id (`codex`, `claude-code`, …), which also resumes the
 * runtime's own session when the terminal starts again, or from its first start when `session` names one (letters, digits and `._:-`, at
 * most 128, not starting with `-`; handed to the recipe's resume arguments as one argument, never to a shell); or a program the plugin's
 * backend chose, an absolute path or a bare name the platform finds on its PATH, with bounded arguments. Never a shell line.
 */
export type PluginTerminalProgram =
  | { readonly runtime: string; readonly session?: string }
  | { readonly command: string; readonly args?: readonly string[] };

/** One of this installation's terminals, for the person and project of the call. `running` is read when asked; nothing else is kept of the process. */
export interface PluginTerminalPanel {
  readonly key: string;
  readonly panelId: string;
  readonly title: string;
  /** The recipe id, or `command` for a program the plugin chose. */
  readonly runtime: string;
  /** The program it was opened with, as `open` takes it: what starts it again under the same key. */
  readonly program: PluginTerminalProgram;
  readonly subject: string | null;
  readonly running: boolean;
  readonly created_at: string;
}

/** A user-started interactive terminal, for a plugin the Host runs itself that declares terminal:run (S-103). */
export interface PluginTerminalClient {
  /**
   * Starts the plugin's interactive terminal for this key, or reattaches to it while it runs; a key keeps the `subject` it was opened for
   * (another one is refused, running or not); a terminal that ended starts again with the program it was opened with (the input must then
   * name the same one), resuming the runtime's session when one was reported. The Host takes
   * the installation, the project and the person from the running action; `subject` is the plugin's own id for what the terminal works
   * on (handed to the runtime as its focus, and a filter for `list`). Requires terminal:run, and workspace:read for a workspace root.
   * The page receives only the panel handle.
   */
  open(input: { key: string; title?: string; program: PluginTerminalProgram; subject?: string; directory: PluginTerminalDirectory }): Promise<{ panelId: string; started: boolean }>;
  /** This installation's terminals for the person and project of the call, optionally of one subject; also from a query. Requires terminal:run. */
  list(input?: { subject?: string }): Promise<readonly PluginTerminalPanel[]>;
  /** Ends the terminal for this key and forgets it. Requires terminal:run. */
  close(input: { key: string }): Promise<void>;
}

// ── plugin-image-generation.ts ──

/** An image model the person saved in Settings › Models, by the ids a generation names it with. */
export interface PluginImageModelSelection {
  readonly provider_id: string;
  readonly model_id: string;
}
/** One of those models as a plugin sees it: what to show and pick, never the service's address, key or connection. */
export interface PluginImageModel extends PluginImageModelSelection {
  /** The service's name as the person gave it. */
  readonly provider_name: string;
  readonly model_name: string;
  readonly api_format: ImageModelApiFormat;
  /** The sizes (`openai-images`) or aspect ratios (`gemini-images`) the model is known to take; absent when only its service knows. */
  readonly sizes?: readonly string[];
  /** False while its service has no usable key or no HTTPS address: still listed, and a generation with it is refused. */
  readonly available: boolean;
  /** What a generation is made with when the person names none: their pick in Settings › Models, else the first available one. */
  readonly is_default: boolean;
}
/** Where a generation with one model stands now. Both values are opaque and tell nothing of the key or the address. */
export interface PluginImageModelState {
  readonly available: boolean;
  /** Everything a request would be sent by. Read it before a generation and hand it over as `expected_revision`. */
  readonly revision: string;
  /**
   * The current use of the service's key, or null without one. Disabling, removing or replacing the key or the service changes it for good;
   * renaming the service or editing its models does not. Compare it before keeping pictures: another value means they may not be kept.
   */
  readonly authorization_id: string | null;
}
export interface PluginImageGenerationRequest {
  readonly model: PluginImageModelSelection;
  readonly expected_revision: string;
  readonly prompt: string;
  /** `openai-images` models only. */
  readonly size?: string;
  /** `gemini-images` models only. */
  readonly aspect_ratio?: string;
}
/**
 * Pictures made with the image models of Settings › Models, the only place an image service is set up. The platform keeps the address and
 * the key and sends the request; a plugin names a model. Listing and `inspect` need `model:read` or `model:invoke`, as the text model's list
 * does; `generate()` needs the declared permission and `model:invoke`, inside one of the plugin's own concurrent actions.
 */
export interface PluginImageGenerationClient {
  /** Every image model of the services that are on, the unavailable ones included. No request, no key read. */
  models(): readonly PluginImageModel[];
  inspect(model: PluginImageModelSelection): PluginImageModelState;
  generate(request: PluginImageGenerationRequest, options?: { readonly signal?: AbortSignal }): Promise<{
    readonly images: readonly { readonly bytes: Uint8Array; readonly mime?: string }[];
  }>;
}
/** What a plugin's Manifest declares (`image_generation`, PG-102), like any plugin's: the permission of its own that starts a generation. */
export interface PluginImageGenerationDeclaration {
  readonly generate_permission: string;
}

// ── plugin-interaction.ts ──

/** A step a plugin adds after what waits on the person: `id` is what its own page reads back, `label` and `source` in its own words. */
export interface PluginInteractionStep {
  readonly id: string;
  readonly label: string;
  readonly source: string;
}

/** What the next-step row is drawn from: a round's records, as the plugin keeps them, and the plugin's own steps after them. */
export interface PluginInteractionNextSteps {
  readonly questions: readonly AgentPendingQuestion[];
  readonly cards: readonly AssistantCard[];
  /**
   * The round is over: the row also offers the result of its card that ran last, as a step pressing that result's 「打开」 by the
   * selector `[data-card="<card_id>"] [data-ix-press="open"]` (the page keeps each card in an element carrying `data-card`).
   */
  readonly finished?: boolean;
  readonly follow_ups?: readonly PluginInteractionStep[];
}

/**
 * Prepare localized, serializable controls from the supplied values. No record reads or writes and no grant.
 * The browser draws them with the public SDK. One brokered client serves every activation (S-56).
 */
export interface PluginInteractionClient {
  /** `reask`: a question that can no longer be answered offers 「请 AI 重新问」. */
  question(question: AgentPendingQuestion, options?: { readonly reask?: boolean }): Promise<InteractionQuestionView>;
  /** `redo`: a stale card offers a fresh preparation; only a keeper that can make one passes it. */
  card(card: AssistantCard, options?: { readonly redo?: boolean }): Promise<InteractionOperationView>;
  /** The label and ordered steps, including an empty list when there are none. */
  nextSteps(input: PluginInteractionNextSteps): Promise<InteractionStepRow>;
}

// ── plugin-materials.ts ──

/** Authority comes from the running action. */
export type PluginMaterialRequest = MaterialExtractionOptions;
export type PluginMaterialSourceRequest = Pick<MaterialExtractionOptions, "signal"> & {
  /**
   * Exact lowercase host names the read may contact, from the first request through every redirect and every page, API or media file the
   * source's reader follows to; a request to any other host is refused (`material.source.domain_not_allowed`) before it is looked up or sent.
   * Without it, every public host may be read. At most 20 names.
   */
  readonly allowedDomains?: readonly string[];
};
export type PluginMaterialDocumentsRequest = MaterialDocumentOptions;
/** A local page is read as text only: cancellation is the one thing a caller adds. */
export type PluginLocalPageRequest = Pick<MaterialExtractionOptions, "signal">;
/** `maxBytes` can only lower the Host's own cap (32 MiB); it never raises it. */
export interface PluginOriginalRequest {
  readonly signal?: AbortSignal;
  readonly maxBytes?: number;
}
/** The bytes of one original file exactly as they are on disk now. The path is the Host's and is never shown to the plugin. */
export interface PluginOriginalContent {
  readonly bytes: Uint8Array;
}
/**
 * One part of an original file: `length` bytes from `offset`. A later part passes the `revision` an earlier part answered, so that a file
 * changed in between is refused instead of read as a mixture of two files.
 */
export interface PluginOriginalRangeRequest {
  readonly offset: number;
  readonly length: number;
  readonly revision?: string;
  readonly signal?: AbortSignal;
}
/** A part of an original file with the file's whole size and an opaque revision of it (a digest of what identifies the file and its last change; never a path). */
export interface PluginOriginalRangeContent {
  readonly bytes: Uint8Array;
  readonly size: number;
  readonly revision: string;
}

/**
 * The Host's existing material readers. Available only to Host-executed plugins, inside their own concurrent actions.
 * Each call asks the permission service for its service (batch 113 P3) and rechecks the running action and that answer before effects and return.
 * Saving a result rechecks the call again; save it against the version it was read from.
 */
export interface PluginMaterialsClient {
  /** Passive P7 discovery in this activation's partition, under the same grant as the other reader queries. */
  extractors?(file?: MaterialExtractorQuery): readonly MaterialExtractorEntry[];
  /**
   * Present for materials:read. Reads the text of one file through a handle the caller may already read (`MaterialSource`): a fixed version's
   * `BlobHandle` or an own file's `ownerFiles.open` as they are, never a filesystem path.
   */
  extract?(source: MaterialSource, request?: PluginMaterialRequest): Promise<MaterialExtraction>;
  /**
   * Present for materials:read. Reads a batch of documents (Markdown, HTML, text, CSV, DOCX, or a ZIP of those) in their transport form;
   * the Host validates and decodes the base64 before it allocates, and owns ZIP and DOCX parsing and its limits.
   */
  readDocuments?(files: readonly MaterialUpload[], request?: PluginMaterialDocumentsRequest): Promise<MaterialDocumentBatch>;
  /**
   * Present for materials:read. Whether `extract` can read the text of an image on this machine now (a view or a route may ask it
   * before it offers image import). It reads nothing and runs no action: the answer is a fact about the machine, not about a material.
   */
  imageTextAvailable?(): boolean;
  /** Recognition language tags reported by the on-device OCR engine. */
  ocrLanguages?(): Promise<readonly string[]>;
  /** Present for materials:fetch. The Host checks each HTTP(S) hop. A direct workbench paste can read its exact local document; calls made by a plugin or an agent require public destinations. */
  readSource?(url: string, request?: PluginMaterialSourceRequest): Promise<MaterialSourceContent>;
  /**
   * Present for materials:fetch_local. Reads one page on this machine as text: plain HTTP to 127.0.0.1, [::1] or `localhost` only, never
   * the Host's own listening ports, every redirect held to the same rule. A public address is `readSource`'s, not this one's.
   */
  readLocalPage?(url: string, request?: PluginLocalPageRequest): Promise<MaterialExtraction>;
  /**
   * Present for materials:original. Keeps the path the person handed the Host in this request (an import through the Host's own entry)
   * under the plugin's own `record_key`, for this installation. The plugin never names the path; with no offered file, the call is refused.
   */
  claimOriginal?(record_key: string): Promise<void>;
  /**
   * Present for materials:original. Reads that file again, read-only: the path must still resolve to what was registered, be a regular
   * file and fit the cap. It lists no directory and writes nothing.
   */
  readOriginal?(record_key: string, request?: PluginOriginalRequest): Promise<PluginOriginalContent>;
  /**
   * Present for materials:original. Reads one part of that file, with every check `readOriginal` makes, for a caller that cannot take the
   * whole file at once (a sandboxed plugin reads it in parts over its channel). Each part is a read of its own: it rechecks the running
   * action and the grant, and the file's identity before and after.
   */
  readOriginalRange?(record_key: string, request: PluginOriginalRangeRequest): Promise<PluginOriginalRangeContent>;
  /** Present for materials:original. Forgets one registration (the plugin's record was deleted). */
  releaseOriginal?(record_key: string): Promise<void>;
  /**
   * Present for materials:read. Keeps a file the person brought into this plugin's conversation as a conversation attachment of this
   * installation in this project (`ConversationAttachment`): a picture the model can be shown, or a document whose text the platform
   * reads once (PDF, Office, text, a picture's words, a recording). The same bytes attached again are the same attachment.
   */
  attach?(upload: MaterialUpload, request?: ConversationAttachmentUploadRequest): Promise<ConversationAttachment>;
  /** Present for materials:read. Reads back one of this installation's attachments in this project; another's is `not_found`. */
  readAttachment?(ref: MaterialRef, request: ConversationAttachmentRequest): Promise<ConversationAttachmentContent>;
}

// ── plugin-model.ts ──

/** A model already configured by the person in this Home; never an endpoint or a credential. */
export interface PluginModelSelection {
  readonly provider_id: string;
  readonly model_id: string;
}

export interface PluginModelChoice extends PluginModelSelection {
  readonly label: string;
  /** What the person marked in model settings: true can see pictures, false cannot; absent when they marked neither. */
  readonly vision?: boolean;
  readonly reasoning_effort: boolean;
}

/** Original image bytes; no caller-supplied path, URL or credential. */
export interface PluginModelImage {
  readonly bytes: Uint8Array;
  readonly label?: string;
}

/** Structured output for one call: copied before the first wait. `name` is what the provider is told the structure is called. */
export interface PluginModelSchemaOutput {
  readonly schema: { readonly [keyword: string]: unknown };
  readonly name?: string;
}

export interface PluginModelRequest {
  /** Copied before the first wait. How many and how large is the plugin's call; the selected model and its provider answer for what they accept. */
  readonly images?: readonly PluginModelImage[];
  /** Request a temporary check for retrying the save of this answer in a later invocation of this action.
   * No call, permission or answer is retained by the check. Release it when the retry is no longer offered. */
  readonly retain_for_retry?: true;
  /** Full text available to this call through read_text_material; identify the material in the prompt data. */
  readonly text_materials?: readonly AgentOnDemandTextMaterial[];
  /** Exact selection for this call; absent uses the Host default. An unavailable selection is refused, never replaced. */
  readonly selection?: PluginModelSelection;
  /** Joined with the running action's own signal: either one ends the call. */
  readonly signal?: AbortSignal;
  /** Text in provider order. Team delivery waits for the final member check. No delivery after cancellation, loss of authority or completion. */
  readonly onText?: (delta: string) => void;
  /** One ID or an ordered, nonempty list of distinct instruction IDs from this same Manifest.
   * The Host resolves each in force before the main instruction. Only the main instruction controls reply language. */
  readonly system?: string | readonly string[];
  /**
   * `{ schema }`: the model is asked for an answer in that structure (a standard JSON Schema object). Where its protocol can require a tool,
   * it is given one, `submit_answer`, that it must call and whose arguments are the answer; otherwise the structure goes into the instructions
   * and its text is checked against the schema afterwards (decision 99). A protocol's own structured-output field is not asked for.
   * The Host hands the answer that fits over as `value`; one that does not is still handed over, as `text` with `json_invalid`. An answer
   * is never dug out of prose around it. The default is "text".
   */
  readonly output?: "text" | PluginModelSchemaOutput;
  /**
   * A positive integer, used as given; above the longest a JavaScript timer can wait (2^31-1 ms) it is that. Absent: no clock of the
   * call's own, so the reply, the action's signal or `signal` ends the wait.
   */
  readonly timeout_ms?: number;
  /** A positive integer, used as given. Absent: sized from the selected model's context window. */
  readonly max_output_tokens?: number;
}

/** Only the activation that produced the answer may hold this in memory. Never persist or return it. */
export interface PluginModelRetry {
  /** Recheck the original actor, project and binding under the current model action. No new generation.
   * A successful check also protects this invocation's following beforeEffect and platform writes. */
  recheck(): Promise<void>;
  /** Forget the check after saving, superseding the answer or closing its interaction. */
  release(): void;
}

export interface PluginModelResult {
  /** Present only when explicitly requested by retain_for_retry. Does not extend validateResult. */
  readonly retry?: PluginModelRetry;
  /** Original inference facts, absent only when the Host injected a text-only implementation. */
  readonly execution?: BoundedInferenceReceipt;
  /**
   * After beforeEffect, immediately before synchronous commit: rechecks this original call and model binding. The platform also
   * runs this check itself (PG-047): at every write the call makes through a platform service, at each nested call, and at the end
   * of the call's every `beforeEffect`, the one its background work is given included; an answer that no longer stands is refused
   * there with the same code, called or not, and so is every later write of the call, whatever it rests on.
   */
  validateResult(): void;
  readonly text: string;
  /** Only with `output: { schema }`: the answer, checked to fit the schema. */
  readonly value?: unknown;
  /**
   * Only with `output: { schema }`: the answer does not fit, so there is no `value`. It is the plugin's all the same (decision 70: a paid answer
   * is not thrown away): `text` is what the model gave (its submitted arguments as JSON text, or its text), for the plugin to keep, show or ask again about.
   */
  readonly json_invalid?: true;
  /** Why the model stopped generating, when reported by the Host inference adapter (`data-15`). */
  readonly stop_reason?: "end_turn" | "max_tokens" | "cancelled";
  /** True when the reply hit the output token / length cap and was cut short (`stop_reason === "max_tokens"`). */
  readonly truncated?: true;
  /** Only when the provider reported it; a model the Host was given for a test reports nothing. */
  readonly usage?: { readonly input_tokens: number; readonly output_tokens: number };
}

/** What `details.reason` says of a `plugin.model_failed` where the platform knows: a blank reply, or why the provider failed the call. */
export type PluginModelFailureReason = "agent.inference.empty" | `model_provider.${ModelProviderCheckReason}`;

/** Execution failures keep their original receipt and commit guard when inference actually ran. */
export type PluginModelFailure = ActionError & {
  readonly details?: Readonly<Record<string, unknown>> & { readonly reason?: PluginModelFailureReason };
  readonly execution?: BoundedInferenceReceipt;
  readonly validateResult?: () => void;
};

/**
 * Model display metadata only; never a credential reference or endpoint. `vision` is what the model settings say about the model
 * this call would use: true reads images, false does not, absent when the person has not marked it. `complete()` refuses images
 * only for false; an unmarked model is sent them with a line telling it to say so rather than guess (decision 51 ③), so a plugin
 * attaches them unless this is false.
 */
export type PluginModelAvailability = ActionAvailability & { readonly runtime_label?: string; readonly vision?: boolean };

/**
 * The Host's text model, for a plugin the Host runs itself. The list and availability need `model:read` or `model:invoke`, as the
 * permission service answers on each call (batch 113 P3; on the space's default unless the person refused it). `complete()`
 * needs `model:invoke`, and works only inside one of the plugin's own actions that declares `model:invoke` and is scheduled
 * "concurrent": the Host knows which action is running, the plugin passes no call context. The call's `beforeEffect()` is asked before the model is and again before the answer is handed over,
 * so a call that was cancelled, revoked, stopped, or whose action has already returned (`actions.expired`) gets no answer.
 * Saving the answer rechecks the call again; commit it against the version it was read from.
 */
export interface PluginModelClient {
  /** Available model names and capabilities only; no request or credential decryption. Needs `model:read` or `model:invoke`. */
  choices(): readonly PluginModelChoice[];
  /** Whether this selection (or the Host default) is available now, while the plugin is running with `model:read` or `model:invoke`. */
  availability(selection?: PluginModelSelection): PluginModelAvailability;
  /**
   * `prompt` names one of the plugin's own `instruction` prompts (the Manifest's `prompts`) and gives this call's data; an id the plugin
   * does not declare is refused, and so is a plain string. The person's version is sent as the system prompt.
   * The user message contains `data` verbatim, followed by `materials` as fenced evidence when supplied.
   */
  complete(prompt: PromptCall, request?: PluginModelRequest): Promise<PluginModelResult>;
}
