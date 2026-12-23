import { objectSchema as closed } from "./shared-helpers.js";
import type { AgentRunRef, AgentRunView, AgentSessionRef } from "../services/agent-host.js";
import type { AgentPendingQuestion } from "../services/agent-interaction.js";
import type { ArtifactContentInput, ArtifactMetadata, ArtifactReference, ArtifactVersionRecord, ProcessItemRecord, ProcessItemResult } from "../modules/artifacts.js";
import type { BlobSource } from "./asset-ref.js";
import type { DueRepeat } from "./recurrence.js";
import type { Page, PageRequest } from "./refresh.js";
import type { PersonSettingRecord } from "../services/person-settings.js";
import { inputSchemaFor } from "./action-types-meta.js";
import type { TextRef } from "./ui-surface-types.js";
import type { PluginRouteMethod } from "./plugin-core-specs.js";

// ── plugin-agents.ts ──

/** One awaited run of a role declared by this plugin. Identity and workspace paths come from the Host. */
export interface PluginAgentRunInput {
  role_id: string;
  title: string;
  task: string;
  /** What the run is to reach, in the person's words: it goes on until its tasks and the plugin's own goal check say so (`agent.conversation_board`). */
  goal?: string;
  workspace_id?: string;
  /** One of this installation's project-local commands for a read-only role to report its result. Bound only for this run. */
  report_action?: string;
  /**
   * How long the plugin waits for the answer, used as given (D-30); absent, the run has no clock of its own. It ends only the wait: a run
   * that has answered is the plugin's. Cancelling the enclosing action, stopping the plugin or revoking `agent:run` cancels the run and
   * discards its answer.
   */
  timeout_ms?: number;
}

/** The same references address the owner's read, answer and review entries while a run is waiting. */
export type PluginAgentRunResult = {
  session: AgentSessionRef;
  run: AgentRunRef;
} & ({ phase: "completed"; text: string; report?: unknown; submitted_result?: AgentRunView["submitted_result"] }
  | { phase: "awaiting-input"; questions: readonly AgentPendingQuestion[] }
  | { phase: "awaiting-review" });

/** Requires agent:run, a declared role and an active concurrent command or retained background job. */
export interface PluginAgentClient {
  /** Resolves when the round has an answer or reaches a point where it needs input or review. */
  run(input: PluginAgentRunInput): Promise<PluginAgentRunResult>;
}

// ── plugin-artifacts.ts ──

/** One version of one of the plugin's own process item lines by its number: what a plugin that numbers its own process items reads one back by. */
export interface ArtifactLineReference { artifact_id: string; version: number }

/**
 * What a Plugin records for one process item version; identity, owner and producer come from the Host. A 成果 is never written here: its owner
 * keeps it (`services.fixedVersions`) and the 成果库 indexes it (batch 111).
 */
export interface PluginProcessItemInput {
  artifact_id: string;
  version: number;
  artifact_type_id: string;
  schema_version: number;
  content: ArtifactContentInput;
  metadata?: ArtifactMetadata;
  supersedes_version?: number | null;
}

/** A process line has fixed versions without a pinned work object's source revision. */
export interface PluginProcessItemHead { version_uuid: string; version: number }

/** A consumable fixed version's summary, without content, owner or storage details. */
export interface PluginConsumableVersion extends ArtifactReference {
  artifact_id: string;
  version: number;
  kind: "artifact" | "process_item";
  artifact_type_id: string;
  schema_version: number;
  title: string | null;
  /** The plugin the platform recorded as producing this version, from the identity it ran under when it wrote it (never from the content). */
  producer_plugin_id: string;
}

/**
 * Narrows `listConsumable` (BL-375): several plugins may produce one process item type, and a consumer may take all of it or one
 * producer's. A filter only narrows what the declarations, grants and personal ownership already allow; it never widens it.
 */
export interface PluginConsumableFilter {
  artifact_type_id?: string;
  producer_plugin_id?: string;
}

/**
 * Host-bound reader of the 成果库 and process items: project, user and producer identity cannot be supplied by a Plugin. A plugin fixes its own
 * 成果 with `services.fixedVersions` (batch 111); this client only reads.
 */
export interface PluginArtifactClient {
  /** Read one fixed version by reference, whether it is a 成果 or a process item (only a 成果 has an `origin`). */
  read(reference: ArtifactReference): ArtifactVersionRecord | ProcessItemRecord | null;
  /**
   * The content of a version `read` answers, or of a 成果 this plugin produced in the project (archived, or of a type it does not consume),
   * wherever it is kept: JSON as its value, anything else as its bytes; null when there is no such version. A 成果's record holds no content
   * (its owner keeps it with `services.fixedVersions`, or the 成果库 keeps it itself), so a plugin that takes another's version as its input asks
   * here, and so does a plugin for its own version restored from a work-assets bundle. It is read as this plugin, for this one call, and stops
   * when the right to read is lost.
   */
  content(reference: ArtifactReference): Promise<unknown>;
  /** All consumable fixed versions, or those `filter` keeps: 成果 first, then process items, in each owner's listing order. */
  listConsumable(filter?: PluginConsumableFilter): PluginConsumableVersion[];
}

/**
 * Process items are the exchange data a Plugin hands to others (a file snapshot, a change set, a run's receipt). They
 * keep the same immutable versions as 成果 but live in the producing Plugin's own store and never appear in the 成果库;
 * a 成果 can trace back to them (specs/artifact-positioning A2). The type must be in `process_items.produces`.
 */
export interface PluginProcessItemClient {
  record(input: PluginProcessItemInput): ProcessItemResult;
  /** Latest own process version, including archived/unavailable versions, or null. Checks producer signature and personal owner. */
  head(artifactId: string): PluginProcessItemHead | null;
  /** Recover an own process version without consumes; producer upgrades with the same signature keep access. */
  readOwn(reference: ArtifactReference | ArtifactLineReference): ProcessItemRecord | null;
}

// ── plugin-background.ts ──

/** Ephemeral execution, and jobs kept while the activation runs. The owner persists its job, handles failure, and decides how restart recovery works. */
export interface PluginBackgroundClient {
  /** Called inside this installation's concurrent command with declared background_job metadata. */
  start<T>(work: (control: PluginExecutionControl) => Promise<T>, options?: { signal?: AbortSignal }): Promise<PluginBackgroundExecution<T>>;
  /**
   * A job declared in the Manifest's `background.jobs`, kept for as long as this activation runs (PG-038). It is kept only from three
   * places: this installation's command once its last authority check passed (`beforeEffect()` returned), the activation's `start()`
   * before it returns, and another job of this activation. It reaches actions only as this installation, never as the caller. It stops
   * when the call that registered it is cancelled or revoked (C-09), the plugin stops, the installation is revoked or replaced, its
   * project is closed or deleted, or the Home closes; from then on every write through the platform is refused. Record what is
   * unfinished before registering, so the next `start()` can pick it up.
   */
  keep(job: string, work: (control: PluginJobControl) => Promise<void>): PluginKeptJob;
}

export interface PluginBackgroundExecution<T> {
  /** Stops waiting when cancelled or authority is lost, even if the underlying operation ignores cancellation. */
  readonly result: Promise<T>;
  /** Cancels this execution; it does not write a job status or retry. */
  cancel(): void;
}

/** A job's control names no caller, audience or page: only the job, its lifetime and the installation's authority. */
export interface PluginJobControl {
  readonly job: string;
  readonly signal: AbortSignal;
  /** Await right before each write: the job still runs, the activation is live, and the installation's record still grants the job's permissions. */
  beforeEffect(): Promise<void>;
  assert_authority_current(): void;
  /** The call's project for a job kept in a command, its parent's for one kept in a job; none for a Home activation's `start()`. */
  readonly project_id?: string;
}

export interface PluginKeptJob {
  /** Settles when the work ends, and as soon as the job is stopped, even if the work ignores its signal. */
  readonly done: Promise<void>;
  /** Stops this job; it writes no job status. */
  cancel(): void;
}

/**
 * One thing a piece of work does when nobody is there, as the plugin names it for the platform's card. With `action` the card says what that action
 * is and whose; without one it is `model` (the plugin's own text model) or `person` (it stops there for the person). `about` says what it is done
 * to, in the plugin's words; `later` that this is known only once an earlier step has run.
 */
export type UnattendedUse =
  | { readonly action: import("./actions.js").ExactActionReference; readonly account?: string; readonly about?: string; readonly later?: true }
  | { readonly kind: "model" | "person"; readonly about?: string };

/** What a person's grant for work with nobody there covers, as the card listed it (`capability.runsByItself`). */
export interface UnattendedCoverage {
  readonly plugin_uuid: string;
  /** The version of the work the person agreed to: a changed one is not covered. */
  readonly version: string;
  readonly uses: readonly { readonly action: import("./actions.js").ExactActionReference; readonly effect: import("./shared-helpers.js").EffectClass;
    /** What the action asked for then. */
    readonly permissions: readonly string[]; readonly account?: string }[];
  /** What it stops at for the person each time, such as a send: it may look these up to say what waits, and calls none of them. */
  readonly asks: readonly import("./actions.js").ExactActionReference[];
}

/** `services.unattended`: work of this plugin the person let run with nobody there, one grant for each id. Present with a `trusted_grant` command. */
export interface PluginUnattendedClient {
  /** What stands for this id in this project now; null when the person never let it run by itself, turned it off or took that back. */
  standing(id: string): { readonly version: string; readonly since: string } | null;
  /**
   * Calls this plugin's own command as that work: not as the person and not as the plugin. The command, and the background work it starts
   * (`services.background.start`), reach only the actions the grant lists, each with the effect it had then, and no deletion or send. It stops when
   * the grant is taken back (C-09). `version` is the one that is to run: refused when the grant is for another.
   */
  run<Input, Output>(id: string, version: string, command: import("./actions.js").ActionDefinition<Input, Output>, input: Input): Promise<Output>;
  /** Takes the grant away. It only narrows, so whatever makes the work no longer what the person agreed to may do it. */
  withdraw(id: string): Promise<void>;
}

/** One job a Manifest declares: why it exists and the permissions its writes need, each declared in the Manifest's `permissions`. */
export interface PluginJobDeclaration {
  readonly job_id: string;
  readonly reason: string;
  readonly permissions: readonly string[];
}

// ── plugin-due.ts ──

/** A plugin can reserve this due entry to rebuild its projection from current business rows after waking, even after a long shutdown. */
export const OVERVIEW_REFRESH_ENTRY_KEY = "overview:refresh";

/**
 * Work a per-partition instance has to do at some time (specs/unified-partition-plugins §4.1 到期的工作, batch 108): kept in the Home's due
 * registry, so the instance need not run until then; at the time the platform wakes only this plugin in this partition
 * (S-partition-wake-scope) and hands it the entry (`onDue`). Two kinds of entries reach a plugin: the ones it registers itself
 * (`services.due`), and the reminder times the platform read from its overview table (`source: "overview"`, keyed `<kind>:<row_id>`), which
 * it never registers itself. Missed user reminders are not backfilled (User 2026-12-06 §5.3). The plugin's reserved projection refresh instead reconciles current rows without issuing a notice.
 */
export interface PluginDueEntry {
  readonly entry_key: string;
  readonly due_at: string;
}

/** `services.due`: a per-partition instance's own entries. The owner (installation, plugin, partition) is the platform's stamp, never the plugin's word. */
export interface PluginDueClient {
  /** Registers or moves one entry; the same key again moves it. */
  register(entry: PluginDueEntry): PluginDueEntry;
  /**
   * Registers or changes one entry that repeats. The platform puts it on its next time by itself after each wake and past each missed one, so
   * a plugin neither re-registers it nor works out dates. Answers its next time, or `null` when the rule has none left (nothing is kept).
   * The same rule or interval again changes nothing.
   */
  repeat(entryKey: string, timing: DueRepeat): PluginDueEntry | null;
  cancel(entryKey: string): boolean;
  list(page?: PageRequest): Page<PluginDueEntry>;
  /** The times this instance's own entries missed in the last 30 days (the Host was off or asleep past the grace); none of them was run. Oldest first. */
  missed(page?: PageRequest & { readonly entry_key?: string }): Page<PluginDueEntry>;
}

/** One entry handed to the plugin when it falls due. `late`: it was reached well after its time (the Host was off or asleep). `delivered_at`: the Host clock instant when delivery began (ISO 8601 UTC). */
export interface PluginDueDelivery extends PluginDueEntry {
  readonly source: "plugin" | "overview";
  readonly late: boolean;
  readonly delivered_at?: string;
}

/** What `onDue` is given: the partition it runs in and the delivery's own authority, as an event handler is. */
export interface PluginDueContext {
  readonly project_id: string;
  readonly plugin_id: string;
  readonly install_id: string;
  readonly signal: AbortSignal;
  /** Throws once this instance stopped or was disabled here: check it right before writing. */
  readonly beforeEffect: () => void;
}

/**
 * What a reminder tells the person: the platform shows it under their notice rules, once per entry and time. A plugin that answers `null`
 * for an overview entry says the reminder no longer stands (done, acknowledged, moved): nothing is shown.
 */
export interface PluginDueReminder {
  /** Original subject text to keep and open, e.g. the prompt of a generation. */
  readonly title: string;
  /** The work stopped before completing. The Assistant describes this in the person's current language. */
  readonly interrupted?: true;
  /** The object to open, in this plugin's page in this partition. */
  readonly open?: { readonly surface: string; readonly id: string };
}

/**
 * `onDue`'s answer. For an overview entry: the reminder to show, or `null` for none. Leaving `reminder` out of an overview entry's answer, or
 * giving no `onDue` at all, shows the overview row's own title. For an entry the plugin registered itself, `reminder` is shown when given.
 */
export interface PluginDueOutcome {
  readonly reminder?: PluginDueReminder | null;
}

/**
 * `services.personSettings` (§4.2 第 4 条): the keys the Manifest declares in `person_settings`, kept in the Home per (installation, key) and
 * following the person, not the partition. The caller is the platform's: the person's own call (a page or a command of theirs), or this
 * plugin's own background work; an Agent, an MCP client, a workflow or another plugin is refused (S-person-settings-private).
 */
export interface PluginPersonSettingsClient {
  get(key: string): PersonSettingRecord | null;
  list(): PersonSettingRecord[];
  /** Register during the plugin's own start. A committed change signals active instances of this installation to reread their settings. */
  onChange(listener: () => void | Promise<void>): () => void;
  /** Captures this installation's settings under the current reader's authority. The later check discloses only whether that snapshot still holds. */
  snapshot(): { readonly records: readonly PersonSettingRecord[]; current(): boolean };
  /** Compare revisions and commit all declared keys in a single transaction, including portable and device-only parts of one edit. */
  setMany(changes: readonly { readonly key: string; readonly value: unknown; readonly expected_revision?: number | null }[]): PersonSettingRecord[];
  /** With `expected_revision`, refused (`actions.conflict`) when the stored one differs; `null` expects none. */
  set(key: string, value: unknown, options?: { readonly expected_revision?: number | null }): PersonSettingRecord;
  remove(key: string): boolean;
}

// ── plugin-local-tools.ts ──

/** The permission that lets a plugin ask which of its declared command-line tools this machine has (`local_tools`, PG-112). */
export const PLUGIN_LOCAL_TOOLS_PERMISSION = "local-tools:read";

/**
 * What a plugin's Manifest declares to find command-line tools on this machine (`local_tools`, PG-112): the tools by id, the
 * file names each may have, the directories to look in besides `PATH`, and whether the plugin may ask about one path the person
 * chose. The platform only asks the file system whether such a file exists and can be run; it never starts one. Needs
 * `PLUGIN_LOCAL_TOOLS_PERMISSION` in the Manifest's `permissions`.
 */
export interface PluginLocalToolsDeclaration {
  readonly tools: readonly {
    /** Lowercase letters, digits and hyphens; unique in the declaration. */
    readonly tool_id: string;
    /** Bare file names (no `/`), tried in order in every directory. */
    readonly binaries: readonly string[];
  }[];
  /** Searched after `PATH`: `~/…` (the person's home directory) or an absolute path. */
  readonly directories?: readonly string[];
  /** The plugin may ask whether one absolute path the person gave is a runnable file (a custom tool chosen in its settings). */
  readonly custom_executables?: true;
}

export interface PluginLocalToolsClient {
  /** Each declared tool's runnable file on this machine, null when there is none. A recent answer is reused; the file system is not asked on every call. */
  find(options?: { readonly signal?: AbortSignal }): Promise<readonly { readonly tool_id: string; readonly executable: string | null }[]>;
  /** Only with `custom_executables`: whether this absolute path is a runnable regular file. The answer is a yes or no, never why not. */
  isExecutable(path: string, options?: { readonly signal?: AbortSignal }): Promise<boolean>;
  /** Forget the recent answer, so the next `find` looks again (a settings page's “check again”). */
  refresh(): void;
}

// ── plugin-notifications.ts ──

export interface PluginNotificationInput {
  /** Stable within this installation. Repeating it refers to the same delivered item. */
  key: string;
  title: string;
  summary: string;
  body: string;
  /** Optional navigation to an installed plugin in this project; it never changes the notification's owner. */
  open_plugin_id?: string;
}

export interface PluginNotificationReceipt {
  /** The notification as the platform keeps it: stable for the same sender installation, generation and `key`. */
  readonly notification_id: string;
  readonly created: boolean;
}

/**
 * Notifications queued for the project's receivers: the plugins with an action whose `intake.accepts` names `{ kind: "notification" }` (D6-2).
 * Partition-DB plugins record pending notification intent in their own WAL DB first, commit, then call `send(input)` post-commit;
 * the platform re-checks authority (`C-09`), enqueues into the project notification queue, and flushes.
 */
export interface PluginNotificationClient {
  send(input: PluginNotificationInput): Promise<PluginNotificationReceipt>;
}

/**
 * What the platform sends a receiver's action (the one whose `intake.accepts` names `{ kind: "notification" }`): the notification and the installation that wrote it,
 * as the platform recorded them. The receiver reads who is calling from the call (`PLUGIN_NOTIFICATION_DELIVERY_ACTOR`, never from this input).
 */
export interface PluginNotificationDelivery {
  notification_id: string;
  sender_plugin_id: string;
  /** The sender's name as its Manifest gives it, for the source the receiver shows its notifications under. */
  sender_name: string;
  sender_install_id: string;
  sender_generation: string;
  key: string;
  title: string;
  summary: string;
  body: string;
  /** The plugin the notification opens, already checked to be the sender or one installed in the project. */
  open_plugin_id: string;
  /** When the sender wrote it, not when it was handed over. */
  created_at: string;
}

/** What the receiver answers: the item it kept for the notification and whether this delivery created it. */
export interface PluginNotificationDeliveryReceipt {
  item_id: string;
  created: boolean;
  /** The receiver kept the item, and judging it afterwards failed: the failure's code only, never its message or the notification's text. */
  judgment_error_code?: string;
}

/**
 * The only caller that may call a receiver action: the platform's notification service, as a workflow-audience call with this actor id. A
 * receiver refuses any other actor, so a workflow or an Agent that reaches the action cannot post a notification as another plugin.
 */
export const PLUGIN_NOTIFICATION_DELIVERY_ACTOR = "platform-notifications";

const text = { type: "string" } as const;
/**
 * The receiver's input and output, exactly (contract-design §2.1): a plugin takes the platform's notifications by an intake that accepts
 * `[{ kind: "notification" }]` on a project command whose only audience is `workflow`, and the SDK refuses any other shape.
 */
export const PLUGIN_NOTIFICATION_DELIVERY_INPUT_SCHEMA = closed({
  notification_id: text, sender_plugin_id: text, sender_name: text, sender_install_id: text, sender_generation: text,
  key: text, title: text, summary: text, body: text, open_plugin_id: text, created_at: text,
});
inputSchemaFor<PluginNotificationDelivery>()(PLUGIN_NOTIFICATION_DELIVERY_INPUT_SCHEMA);
export const PLUGIN_NOTIFICATION_DELIVERY_RECEIPT_SCHEMA = closed({ item_id: { type: "string" }, created: { type: "boolean" }, judgment_error_code: text }, ["item_id", "created"]);

// ── plugin-owner-files.ts ──

/**
 * A plugin's own files in the Home: the root and top-level entries are what its Manifest declares (`owner_files`, PG-102), like any
 * plugin's; the Host gives the service to a definition on its start list, whose root its store registry holds as this plugin's
 * (the root may also be the directory of the plugin's own library; the library's files are not among the entries), and to an installed
 * code package, whose root is that installation's own folder: in a project, `<Home>/projects/<project>/plugin-files/<owner>/`; on the Home
 * Runtime, `<Home>/plugin-files/<owner>/` (S-64). The owner key is the plugin's UUID; the plugin names no folder.
 * A code package in the ExtensionHost gets the same client with no location: its `rootPath()` is refused (RAC-354).
 *
 * Inside the plugin's own action (or a background job that action started) the call needs the action to declare the file permission
 * and the caller to hold it. Outside every action and job (`start`, a route, a timer set up there) there is no caller to ask, and the
 * installation's current grants alone decide: `storage:private` and the file permission, so a plugin that is disabled, uninstalled or
 * revoked can neither read nor write.
 */
export type PluginOwnerFileInfo = { readonly kind: "file"; readonly byte_length: number } | { readonly kind: "directory" };
export interface PluginOwnerFileEntry { readonly name: string; readonly kind: "file" | "directory" }
export interface PluginOwnerFilesReader {
  stat(relative: string): PluginOwnerFileInfo | null;
  read(relative: string): Uint8Array | null;
  /**
   * The file to be read part by part instead of whole; `null` when there is none. The handle is for the call that opened it, every part
   * checks authority again, and it names the content the file had then: a file changed since is refused (`host.owner_file_changed`).
   */
  open(relative: string): BlobSource | null;
  list(relative: string): readonly PluginOwnerFileEntry[];
}
export interface PluginOwnerFilesWriter extends PluginOwnerFilesReader {
  mkdir(relative: string): void;
  writeFile(relative: string, bytes: Uint8Array, mode: "create" | "replace"): void;
  replaceFileAtomic(relative: string, bytes: Uint8Array): void;
  copyFile(source: string, target: string): void;
  removeTree(relative: string): void;
  setAccess(relative: string, access: "readonly" | "readwrite"): void;
}
export interface PluginOwnerFilesClient extends PluginOwnerFilesReader {
  /** Location of this owner's declared root; grants no additional file access. */
  rootPath(): string;
  /** The callback may be async. Its writer expires when the callback returns, throws or settles; every writer call checks authority again. */
  write<Result>(run: (writer: PluginOwnerFilesWriter) => Result | PromiseLike<Result>): Promise<Result>;
}
export interface PluginOwnerFilesDeclaration {
  readonly entries: readonly PluginOwnerFileEntry[];
  readonly read_permission: string;
  readonly write_permission: string;
}

// ── plugin-read-groups.ts ──

/**
 * What a person can let one background task of another plugin read, in this plugin's own words (`read_groups` in the Manifest;
 * specs/proactive-assistant/schedule-task-reads.md §3.2, decided 2026-11-05). Each group is one switch on a task's "能读的数据":
 * turning it on grants the task the group's actions as they are at that moment, and nothing added to the group later.
 *
 * Every action listed must be one this Manifest declares, offered to agents, and read-only (a query whose effect is `read`); a
 * Manifest that lists anything else is refused when it is read. An action belongs to at most one group. A plugin that declares no
 * groups is one switch covering all of its such actions; one that declares groups gives a task none of the actions left out of them.
 */
export interface PluginReadGroupDeclaration {
  /** Stable within the plugin: lower-case letters, digits and `-`, starting with a letter. A grant keeps it. */
  readonly group_id: string;
  /** The declaring plugin's original name for the switch. */
  readonly title: string;
  /** Localized display name for the switch (single-line, no arguments/plurals, max 80 chars). Falls back to `title` when omitted. */
  readonly title_text?: TextRef;
  /** One line saying what the group contains, shown under the switch so the person knows what they allow. */
  readonly description: string;
  /** Localized display description for the switch (single-line, no arguments/plurals, max 200 chars). Falls back to `description` when omitted. */
  readonly description_text?: TextRef;
  /** The `capability_id`s of this plugin's own actions in the group; every declared version of each is in it. */
  readonly actions: readonly string[];
}

// ── plugin-routes.ts ──

export interface PluginRouteRequest {
  method: PluginRouteMethod;
  pathname: string;
  params: Readonly<Record<string, string>>;
  query: Readonly<Record<string, string>>;
  body: unknown;
  actor_id: string;
  /** Trusted Host invocation control, never decoded from route parameters or JSON body. */
  execution?: PluginExecutionControl;
  /** Present only on a route that declares `stream`: one progress event, written by the Host as a `progress` line. */
  emit?(event: import("./actions.js").ActionProgressEvent): void;
}

/**
 * One line of a streamed route's answer, the only shape the Host writes and a page reads. Any number of `progress` lines, then
 * exactly one `result` (the route's answer body) or `error` (the same fields a JSON route's refusal has). Progress lines are
 * bounded (64 KiB each, 10 000 in all, 1 MiB together); the `result` line is bounded only by the action's own output limit.
 */
export type PluginRouteStreamLine =
  | ({ type: "progress" } & import("./actions.js").ActionProgressEvent)
  | { type: "result"; result: unknown }
  | { type: "error"; status: number; code: string; error: string; call_id?: string; details?: Readonly<Record<string, unknown>>; recovery?: import("./action-errors-and-client.js").ActionRecovery };

export type PluginExecutionControl = import("./action-errors-and-client.js").ActionClientControl & {
  /**
   * The project a Home instance's route was called in: the Host reads it from the page's path (`/projects/<id>/api/plugins/…`) after
   * checking that the project exists and shows this plugin, never from the route's parameters, query or body. The plugin's own action
   * called with this control sees it as `caller.project_id`. The Host reads it only on a control it issued itself: on any other object
   * (a plugin's own, or a caller context passed on) it is ignored, as every field the control does not name is, and the call runs in
   * the instance's project (none for a Home instance).
   */
  readonly project_id?: string;
  /** Display name read from the Host catalog; grants no authority. */
  readonly project_title?: string;
};

export interface PluginRouteResponse {
  status: number;
  body?: unknown;
  headers?: Readonly<Record<string, string>>;
  /** Non-stream HTTP bytes default to attachment; the Host allows inline only for PNG, JPEG and WebP MIME. */
  bytes?: Uint8Array;
  filename?: string;
  mime?: string;
  disposition?: "inline" | "attachment";
}

export interface PluginRouteBinding {
  route_id: string;
  /** The Host may reassemble an ordered chunked JSON request before calling this handler. */
  readonly chunked_json?: true;
  handle(request: PluginRouteRequest): PluginRouteResponse | Promise<PluginRouteResponse>;
}
