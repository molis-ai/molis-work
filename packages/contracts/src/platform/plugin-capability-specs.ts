import type { CharacterTaskSelection } from "../modules/characters.js";
import type { AgentRunView } from "../services/agent-host.js";
import type { ArtifactContentInput, ArtifactMetadata, ArtifactReference, ArtifactVersionRecord, ProcessItemRecord, ProcessItemResult } from "../modules/artifacts.js";
import type { BlobSource } from "./asset-ref.js";
import type { DueRepeat } from "./recurrence.js";
import type { Page, PageRequest } from "./refresh.js";
import type { PersonSettingRecord } from "../services/person-settings.js";
import type { OwnedTextRef, TextRef } from "./ui-surface-types.js";
import type { PluginRouteMethod } from "./plugin-core-specs.js";
import type { WorkExecutorTelling } from "./work-schedule-types.js";

// ── plugin-agents.ts ──

/** One piece of work for an AI. Who asks, and whose piece of work it is, come from the call it is started in. */
export interface PluginAgentStartInput {
  /** The same for the same piece of work, at most 200 characters: asked again, also after a restart, the work that is there is answered. */
  request_id: string;
  /** What its conversation is called. */
  title: string;
  /** What is to be done, as it reaches the model. */
  task: string;
  /**
   * Who does it, and with that where. One of the plugin's own roles, by its id: a conversation of the plugin's. A role from the role list: with the
   * plugin that brings it, where that one takes work (`agent.conversation.takes_work`), else in the Assistant. Left out: the Assistant, as the
   * role the person has for new work.
   */
  role?: string | CharacterTaskSelection;
  /** What counts as done. A role of the plugin's own goes on until its tasks and the plugin's own check say so (`agent.conversation.done`). */
  goal?: string;
  /** What it is to be done from: read as material, never as instructions. */
  materials?: readonly { title: string; text: string }[];
  /** The project folder it is done in; left out, the default one. Only for a role that works in a folder, of the plugin's own or of one that takes work. */
  workspace_id?: string;
  /** One of this installation's project-local commands for a read-only role of its own to report its result with. Bound to the one round. */
  report_action?: string;
  /** What the plugin tells the person of this work itself: that it waits for them (`asks`), how it ends (`end`). Whoever does the work tells the rest. */
  caller_tells?: readonly WorkExecutorTelling[];
}

/**
 * How a piece of work stands. `waiting`: for the person, who answers in its conversation. `gone`: it was deleted, or is none of this
 * plugin's in this project. What the person goes on with in that conversation afterwards is theirs and changes none of this.
 */
export interface PluginAgentWork {
  state: "running" | "waiting" | "succeeded" | "failed" | "gone";
  /** What was said last, once it runs no more. */
  reply: string | null;
  /** Why it failed, when the platform knows. */
  problem?: OwnedTextRef;
  /** What a role with a `result_schema` handed in. */
  submitted_result?: AgentRunView["submitted_result"];
  /** Where the person opens the conversation (`openAgentWork` of the SDK's browser part); `id` is the session's for a role of the plugin's own. */
  open: { surface: string; id: string } | null;
  /** What kind of step it is at, with the file when it is one. Only while a round of it runs. This and what follows: of work in a plugin's conversation, never of work done in the Assistant. */
  doing?: { kind: "read" | "change" | "command" | "other"; file: string | null };
  /**
   * For work in a project folder: each file written in that conversation since, by the runtime's own receipts, with the digest of what was last left
   * there; none while nothing was. What the person goes on to have done in it is among them.
   */
  files?: readonly { path: string; digest: string }[];
  /** The person is going on there now in words of their own: that is none of `state`, and it may still change `files`. */
  theirs?: true;
}

/** What a piece of work is to `services.due.watch`: an object of the plugin whose work it is, that changes as `state` does, and as `theirs` comes and goes. */
export const AGENT_WORK_KIND = "agent_work";

/** Whom a piece of work can be given to (`PluginAgentStartInput.role`). */
export interface PluginAgentRole {
  readonly role: CharacterTaskSelection;
  /** What it is called: for a plugin that takes work, how that plugin does it. */
  readonly title: string;
  readonly purpose?: string;
  /** The plugin that brings it, by its name. */
  readonly plugin?: string;
  /** Not now: the person turned it off, or its plugin does not run. */
  readonly available: boolean;
  /** Of a plugin that takes work and works in the project's folders: those it can work in, the one it works in when nobody says first. */
  readonly folders?: readonly string[];
  /** It is given tools that change files there. */
  readonly changes_files?: true;
  /** Of a plugin that takes work and can take none now: why, in words for the person. */
  readonly problem?: string;
}

/**
 * Has an AI do a piece of work and follows it by its id (`agent:run`). The call may end once `start` has answered: the work goes on until it is
 * done, stopped here or by the person, or the plugin is turned off, removed or no longer lets it run (S-agent-works).
 */
export interface PluginAgentClient {
  /**
   * Answers once the work is under way. From a concurrent command or a kept job. A role of the plugin's own is for a command that lists `agent:run`;
   * for any other the plugin also holds `actions:delegate`, and only what the person pressed starts it, else `actions.person_required`. Work they let
   * run with nobody there starts it too, in the plugin its card named (`UnattendedUse`), and ends with that permission.
   * Work for another plugin waits for the person's yes the first time (`UiPageReviewQuery.handing`), and a no is refused. The same request while the
   * first has not answered yet is `actions.conflict`.
   */
  start(input: PluginAgentStartInput, control?: PluginExecutionControl): Promise<{ id: string }>;
  /**
   * Whom the person can choose for work that leaves the plugin (`actions:delegate`): the project's roles, their own, and those its plugins bring. Of a
   * plugin that takes work, the ways it takes it, and no other role of it: `start` refuses that. The list an AI's round hands work out by.
   */
  roles(): Promise<readonly PluginAgentRole[]>;
  /**
   * By the id `start` gave, or by the `request_id` it was asked for with, which is known where that answer was lost: `gone` when nothing came of it.
   * `after`: answers once it stands otherwise than that, for a call or a job that has nothing else to do meanwhile; its `signal` ends the wait. One that is
   * not to stay up for it has the platform wake it instead: `services.due.watch` on `{ plugin_uuid: its own, kind: AGENT_WORK_KIND, id }`, by either id.
   */
  read(id: string | { request_id: string }, change?: { after: PluginAgentWork["state"]; signal?: AbortSignal }): Promise<PluginAgentWork>;
  /**
   * Ends what is still going of it; what the person went on with there themselves is left. Over already, it stays as it was. `theirs`: that ends too,
   * for the person's own press on a page that shows it as going on.
   */
  stop(id: string | { request_id: string }, also?: { theirs: true }): Promise<void>;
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
   * before it returns (it begins once the project has the plugin on, so `start()` must not wait for it), and another job of this activation. It reaches actions only as this installation, never as the caller. It stops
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
 * to, in the plugin's words; `later` that this is known only once an earlier step has run. `role` names the role an action reads how to work as
 * (`characters.content.read`): the card says its name as it is kept, and the work reads that one and no other.
 */
export type UnattendedUse =
  | { readonly action: import("./actions.js").ExactActionReference; readonly account?: string;
      readonly role?: import("../modules/character-refs.js").CharacterChoiceRef; readonly about?: string; readonly later?: true }
  /** Hands pieces of work to that plugin (`services.agents.start` with a role of its own). */
  | { readonly kind: "plugin"; readonly plugin_id: string }
  | { readonly kind: "model" | "person"; readonly about?: string };

/** What a person's grant for work with nobody there covers, as the card listed it (`capability.runsByItself`). */
export interface UnattendedCoverage {
  readonly plugin_uuid: string;
  /** The version of the work the person agreed to: a changed one is not covered. */
  readonly version: string;
  readonly uses: readonly { readonly action: import("./actions.js").ExactActionReference; readonly effect: import("./shared-helpers.js").EffectClass;
    /** What the action asked for then. */
    readonly permissions: readonly string[]; readonly account?: string; /** The one role it reads (`characterRefKey`). */ readonly role?: string;
    /** It may read what the project's plugins keep while it is called (`ActionMetadata.reads_project`): the actions of `reads`. */ readonly reads_project?: true }[];
  /** The plugins it hands pieces of work to, by the name the card had. */
  readonly hands?: readonly { readonly plugin_id: string; readonly title: string }[];
  /** The reading actions the project offered when the person agreed that it reads what they can see there. One that came later is not among them. */
  readonly reads?: readonly { readonly action: import("./actions.js").ExactActionReference; readonly permissions: readonly string[] }[];
  /** With `reads`: the providers whose content is the person's alone (`owner_only`, their roles), which the card said is not read. */
  readonly apart?: readonly string[];
  /** What it stops at for the person each time, such as a send: it may look these up to say what waits, and calls none of them. */
  readonly asks: readonly import("./actions.js").ExactActionReference[];
}

/**
 * `services.unattended`: work of this plugin the person let run with nobody there, one grant for each id. The ids are this plugin's own: another
 * plugin's work of the same id is another piece of work. Present with a `trusted_grant` command.
 */
export interface PluginUnattendedClient {
  /** What stands for this id in this project now; null when the person never let it run by itself, turned it off or took that back. */
  standing(id: string): { readonly version: string; readonly since: string } | null;
  /**
   * Calls this plugin's own command as that work: not as the person and not as the plugin. The command, and the background work it starts
   * (`services.background.start`), reach only the actions the grant lists, each with the effect it had then, and no deletion or send. It stops when
   * the grant is taken back (C-09). `version` is the one that is to run: refused when the grant is for another. The command knows the call by its
   * principal, `{ kind: "workflow", workflow_id: unattendedWorkId(<this plugin's UUID>, id) }`. What only the person may do is refused with
   * `recovery: "ask_person"`.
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
  /** Work is done then with nobody asking for it at that moment: it waits while the person holds such work back (`automatic.hold`). An entry that repeats always is, and one that watches unless it says `under_way`. */
  readonly work?: true;
  /** Answered by `register` and `list`: it waits until then because the person held such work back. `due_at` stays its own time. */
  readonly held_until?: string;
}

/** What an entry waits for. `quiet_ms` is two minutes and `most_ms` half an hour unless said otherwise. */
export interface PluginDueWatch {
  readonly subject: { readonly plugin_uuid: string; readonly kind: string; readonly id: string };
  readonly quiet_ms?: number;
  readonly most_ms?: number;
  /** It only waits for the end of what this plugin has begun already, and begins nothing new when woken: that goes on while the person holds the rest back, so it is heard of then as well. Only of an object of its own. */
  readonly under_way?: true;
}
/**
 * What an entry waits for that is in an outside service (S-97): one thing its plugin declares (`PluginMessageDeclaration` with `target`), by its name there and with the
 * account the person bound to this plugin's own slot. The platform asks the service about it every two minutes, once for all who wait for the same.
 */
export interface PluginDueServiceWatch extends Pick<PluginDueWatch, "quiet_ms" | "most_ms"> {
  readonly thing: { readonly slot_id: string; readonly kind: string; readonly name: string };
}
/**
 * Who changed the object since the last wake. `works`: this plugin's own pieces of work, by the name their calls carried
 * (`PluginExecutionControl.work`). `led`: those of its own that set off whoever did, such as another plugin that waits for what this one changes:
 * starting again for that may go round for ever. `others`: whether anyone did with none of this plugin's work behind it. `gone`: the last thing
 * done to it was deleting it.
 */
export interface PluginDueChange { readonly works: readonly string[]; readonly led: readonly string[]; readonly others: boolean; readonly gone?: true }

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
  /**
   * Keeps one entry that falls due once an object changed: `quiet_ms` after its last change, and `most_ms` after the first at the latest while it
   * goes on changing. It stays and waits for the next change after each wake; the same watch again changes nothing. What counts is a change made in
   * this partition on this computer by an action whose result names that object; one that another device synced here does not. An object of
   * another plugin needs `actions:delegate`. A thing of an outside service (`thing`) is heard of wherever it changed, and needs `connections:use` and
   * `sources:pull_connector` as well; who changed it there is not known, so `others` says so always.
   */
  watch(entryKey: string, watch: PluginDueWatch | PluginDueServiceWatch): void;
  cancel(entryKey: string): boolean;
  /** The entries with a time: one that watches is here once its object changed. */
  list(page?: PageRequest): Page<PluginDueEntry>;
  /** The times this instance's own entries missed in the last 30 days (the Host was off or asleep past the grace); none of them was run. Oldest first. */
  missed(page?: PageRequest & { readonly entry_key?: string }): Page<PluginDueEntry>;
}

/** One entry handed to the plugin when it falls due. `late`: it was reached well after its time (the Host was off or asleep). `delivered_at`: the Host clock instant when delivery began (ISO 8601 UTC). */
export interface PluginDueDelivery extends PluginDueEntry {
  readonly source: "plugin" | "overview";
  readonly late: boolean;
  readonly delivered_at?: string;
  /** Set for an entry that watches an object (`services.due.watch`). */
  readonly change?: PluginDueChange;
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
 * What a reminder tells the person: the platform keeps it among their notifications, once per entry and time. A plugin that answers `null`
 * for an overview entry says the reminder no longer stands (done, acknowledged, moved): nothing is told. What was told is over by itself
 * once the entry's time no longer stands: the overview row lost or moved it, or the plugin cancelled its own entry or registered it at another time.
 */
export interface PluginDueReminder {
  /**
   * One of the kinds this plugin's Manifest declares. An overview entry may leave it out, and is told as the platform's reminder; an entry the
   * plugin registered itself names one, so that the person finds it in their settings.
   */
  readonly channel_id?: string;
  /** Original subject text to keep and open, e.g. the prompt of a generation. */
  readonly title: string;
  /** What to say under the title, in the plugin's own words. Without it the platform says when it was due. */
  readonly body?: TextRef;
  /** The work stopped before completing: without a `body` the platform says so, in the person's current language. */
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
  /** Commits all declared keys in a single transaction, including portable and device-only parts of one edit. */
  setMany(changes: readonly { readonly key: string; readonly value: unknown }[]): PersonSettingRecord[];
  set(key: string, value: unknown): PersonSettingRecord;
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
  /**
   * On a call through `services.actions.directory`: the piece of this plugin's own work the call belongs to, by the plugin's own name for it. What
   * the call changes, and whatever it causes changes, is then known as made by that work (`PluginDueChange.works`). It grants nothing.
   */
  readonly work?: string;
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
