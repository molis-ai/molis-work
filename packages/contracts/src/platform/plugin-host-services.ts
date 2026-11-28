import type { BoundActionClient } from "./actions.js";
import type { UiContribution } from "./ui.js";
import type { PluginArtifactClient, PluginProcessItemClient } from "./plugin-artifacts.js";
import type { PluginEventsClient } from "./plugin-events.js";
import type { PluginInputsClient, PluginOutputsClient } from "./plugin-wiring.js";
import type { PluginModelClient } from "./plugin-model.js";
import type { PluginMaterialsClient } from "./plugin-materials.js";
import type { PluginExecutionControl } from "./plugin-routes.js";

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

export interface PluginUiClient {
  register<TModel>(contribution: UiContribution<TModel>): void;
  unregister(contributionId: string): void;
  /**
   * This installation's open views may show something stale: the pages watching it (`scope.watchRevision`) read again, under
   * their reader's own authority. Only its own views, for a Manifest that declares `ui.views`; no permission. From any code of
   * this activation, inside an action or not. A hint, never a receipt: nothing is recorded, and before the activation runs it
   * does nothing. Refused (`ui_host.plugin_denied`) without declared views, and from the moment this activation stops (PG-061).
   */
  invalidate(): void;
}

/**
 * The Host's action directory as the plugin's own running action's caller sees it, for a plugin whose Manifest declares `actions:delegate`.
 * Every call runs as the original caller under the workflow audience, never with the plugin's own grants; a target that audience or that
 * caller's permissions do not reach is refused (docs/system/SECURITY-INVARIANTS.md S-43).
 */
export interface PluginActionDirectory {
  discover(): Promise<readonly import("./actions.js").ActionView[]>;
  /** The one view of `reference` that `discover` would show, read without the whole directory. */
  discoverOne(reference: import("./actions.js").ActionReference): Promise<import("./actions.js").ActionView | undefined>;
  invoke<Output = unknown>(reference: import("./actions.js").ActionReference, input: unknown, control?: PluginExecutionControl): Promise<Output>;
  /** Refuses as `invoke` would before the target runs (a target this caller cannot reach, an input its schema rejects); runs and logs nothing. */
  check(reference: import("./actions.js").ActionReference, input: unknown): Promise<void>;
}

/** Query delegation uses the active Runtime action's caller, never a caller supplied by the plugin. */
export interface PluginActionClient extends BoundActionClient {
  /**
   * Whether an action this Manifest consumes is registered and ready, without calling it; synchronous, so an action's own
   * availability can depend on it. Not consumed, a stopped instance, or a Host with no check answer unavailable. A call still
   * checks its caller, input and authority.
   */
  availability(reference: import("./actions.js").ActionReference): import("./actions.js").ActionAvailability;
  invokeQuery<Input = unknown, Output = unknown>(reference: import("./actions.js").ActionReference, input: Input): Promise<Output>;
  /** Dynamic dependencies as this installation, with its own grants and plugin audience; requires actions:invoke. */
  readonly dependencies?: PluginActionDirectory;
  /** Present only when the Manifest declares `actions:delegate`; every call also needs the installation's grant. */
  readonly directory?: PluginActionDirectory;
}

export interface PluginHostServices {
  readonly sync?: import("./plugin-sync.js").PluginSyncClient;
  /** Pure archive projection; never imports or starts a runtime. */
  readonly savedHistory?: {
    view(json: string): import("../services/agent-host.js").AgentSavedHistoryView;
    validate(json: string): {sessionId:string};
    /** Only canonical saved sessions owned by this project and plugin; never executes or imports. */
    read(runtimeId:string,sessionId:string):Promise<string>;
  };
  /** Public metadata of installations in this activation's scope. */
  readonly notifications?: import("./plugin-notifications.js").PluginNotificationClient;
  readonly installations?: import("./plugin-installations.js").PluginInstallationClient;
  /** Whether project ids the plugin holds still exist (BL-680); present with `projects:exist`, answers yes or no per id passed and nothing else. */
  readonly projects?: import("./plugin-projects.js").PluginProjectsClient;
  /** The project's Attention entries (the Inbox's); present with `attention:read` or `attention:write`. Writes join the plugin's project transaction (PG-087, PG-094 S9-0b). */
  readonly attention?: import("./plugin-attention.js").PluginAttentionClient;
  /** The overview rows of a plugin that keeps its data in the partition's main database and declares `overview_projection` (V17, batch 108). */
  readonly overview?: import("./plugin-overview.js").PluginOverviewClient;
  /** The project's Context Ledger edges; present with `context-ledger:read` or `context-ledger:write`. Writes join the plugin's project transaction (PG-087, PG-094 S9-0b). */
  readonly contextLedger?: import("./plugin-attention.js").PluginContextLedgerClient;
  /** The consumption scenes this plugin's Manifest declares (`action_scenes`); present with `scenes:use`, only inside the plugin's own running action (S-89). */
  readonly scenes?: import("./plugin-scenes.js").PluginSceneClient;
  /** The judgment ledger of the scenes this plugin's Manifest declares; present with `judgments:read` or `judgments:write`. Not part of the plugin's project transaction (S-90). */
  readonly judgments?: import("./plugin-judgments.js").PluginJudgmentsClient;
  /** Awaited, owner-bound Agent work through the Home's shared runtime. */
  readonly agents?: import("./plugin-agents.js").PluginAgentClient;
  /** One finite continuation of an accepted action; business jobs and recovery remain plugin-owned. */
  readonly background?: import("./plugin-background.js").PluginBackgroundClient;
  /** Host-bound entry to this Plugin's declared public actions; no arbitrary capability access. */
  readonly actions?: PluginActionClient;
  /** Present only when the Manifest declares private storage. Actual grant is checked on each operation. */
  readonly storage?: PluginPrivateStorage;
  /**
   * Plugin-owned SQLite, for a plugin the Host runs itself that declares a library: with `databases.partition`, the library of the partition
   * the (plugin, partition) instance runs in (S-partition-isolation). By Manifest declaration (PG-022).
   */
  readonly database?: import("./plugin-database.js").PluginDatabase;
  /**
   * The plugin's own tables in this project's library, present when its Manifest declares `databases.project`. Every statement is
   * checked against the tables the platform made for it (and the project's root row, which it may read); a statement that reaches
   * any other table, a schema step or a pragma is refused (specs/archive/plugin-project-database). `journal` is the project's event log and
   * idempotency records, for a plugin granted `PROJECT_JOURNAL_PERMISSION` (PG-094 S9-0).
   */
  readonly project_database?: import("./plugin-database.js").PluginProjectDatabase;
  /**
   * The same tables for a plugin the Host runs outside its own process (`execution: "sandbox"`): the host entry that carries the
   * plugin's code gets this in place of `project_database`, so its statements run in a process the controller can kill.
   */
  readonly project_statements?: import("./plugin-database.js").PluginProjectStatements;
  /**
   * The plugin's own library in its partition for a plugin the Host runs outside its own process (`execution: "sandbox"`), present when its
   * Manifest declares `databases.partition` and the per-partition assembly runs it: `<partition root>/libraries/<store_name>.db` of the
   * partition the instance runs in, the same file a built-in gets as `database`, with the same statements and killable process as
   * `project_statements` (S-partition-isolation, batch 109-3). The host entry that carries the plugin's code gets this in place of `database`.
   */
  readonly database_statements?: import("./plugin-database.js").PluginProjectStatements;
  /** The keys the Manifest declares in `person_settings`, for the person and this plugin's own background (S-person-settings-private). */
  readonly personSettings?: import("./plugin-due.js").PluginPersonSettingsClient;
  /** A per-partition instance's own due entries (`databases.partition`): handed back to `onDue` at their time, waking only this instance. */
  readonly due?: import("./plugin-due.js").PluginDueClient;
  /** Project wakeups, scoped to this plugin. Writes join its current project database transaction. */
  readonly scheduler?: import("./plugin-scheduler.js").PluginScheduleClient;
  readonly ownerFiles?: import("./plugin-owner-files.js").PluginOwnerFilesClient;
  /** Present when the Manifest declares terminal:run and the Host runs the plugin itself (S-103). */
  readonly terminal?: PluginTerminalClient;
  /** Present when the Manifest declares `vcs` and `vcs:run` and the Host runs the plugin itself (S-git-plugin-command-scope); reading only. */
  readonly vcs?: import("./plugin-vcs.js").PluginVcsClient;
  /** Present when the Manifest declares `reviews.kinds` and the Host runs the plugin itself: person-reviewed operations of its own kinds. */
  readonly reviews?: import("./plugin-reviews.js").PluginReviewsClient;
  /**
   * The Host's text model, for a plugin the Host runs itself that declares `model:read` (the list and availability only) or
   * `model:invoke`; requests only from its own concurrent actions that declare `model:invoke`.
   */
  readonly model?: PluginModelClient;
  /** Image inference and connection binding, only for a trusted Home entry declaring this consumer. 2026-10-18 改: by Manifest declaration (PG-102). */
  readonly imageGeneration?: import("./plugin-image-generation.js").PluginImageGenerationClient;
  /** Which of the Manifest's `local_tools` this machine has (PG-112); only for a plugin the Host runs itself that declares them, with `local-tools:read`. */
  readonly localTools?: import("./plugin-local-tools.js").PluginLocalToolsClient;
  /** Host material readers, each declared on its own: materials:read, materials:fetch, materials:fetch_local, materials:original. */
  readonly materials?: PluginMaterialsClient;
  /** Requests through the accounts the person bound to the Manifest's connection slots, when it declares `connections:use` (S-57). */
  readonly connections?: import("./plugin-connections.js").PluginConnectionsClient;
  /** Pulling public sources and reading evidence bodies through the platform, when the Manifest declares `sources:pull_public_feed`, `sources:pull_query` or `evidence:read` (S-97, provisional). */
  readonly sourcePull?: import("./plugin-source-pull.js").PluginSourcePullClient;
  /** This instance's holds in the platform's evidence ledger, and deleting the bodies nobody holds, when the Manifest declares `evidence:collect` (S-98). */
  readonly evidence?: import("./plugin-source-pull.js").PluginEvidenceClient;
  /** A person-authorized directory, only when the Manifest declares directory:read; the Host never lets the Plugin name an absolute path. */
  readonly directory?: import("./plugin-directory.js").PluginDirectoryService;
  /** A Home activation that consumes 成果 reads those of the project each of its actions is called for; it publishes none. */
  readonly artifacts?: PluginArtifactClient;
  /** Present when the Manifest declares `process_items.produces`. */
  readonly processItems?: PluginProcessItemClient;
  readonly ui: PluginUiClient;
  /**
   * The platform's question card, action card and next-step row as html, in the call's language (PG-062): what a plugin that runs
   * an Agent's round on its own page shows the way the Assistant does. The Host gives it to every activation; no permission.
   */
  readonly interaction?: import("./plugin-interaction.js").PluginInteractionClient;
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
