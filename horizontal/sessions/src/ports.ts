import type { AgentFollowedSessionsCapability, AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError, type ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PermissionCaller,
  PermissionGrantInput,
  PermissionGrantQuery,
  PermissionGrantRecord,
  PermissionRevokedEvent,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import type { ProjectSelection, ProjectWorkspaceDirectoryRecord } from "@molis-ai/molis-work-contracts/modules/projects";
import type { RuntimeContextBindingRecord } from "@molis-ai/molis-work-contracts/modules/private-work-context";
import type { ExternalToolEntry, ExternalToolId, ExternalToolPath } from "@molis-ai/molis-work-contracts/platform/external-tools";
import {
  sessionsErrors as errors,
  type ExternalSessionActivity,
  type ExternalSessionConnectionChoice,
  type ExternalSessionControlFailure,
  type ExternalSessionEntry,
  type ExternalSessionHistoryInput,
  type ExternalSessionSourceStatus,
} from "@molis-ai/molis-work-contracts/services/sessions";
import type { SeenFiles } from "./adapters/shared.js";
import type { SessionDirectoryIdentity } from "./attribution.js";

export interface SessionProjectSnapshot {
  directories: readonly ProjectWorkspaceDirectoryRecord[];
  projects: readonly ProjectSelection[];
  bindings: readonly RuntimeContextBindingRecord[];
}

const SESSION_PORT_FAILURE_KINDS = [
  "tool_missing",
  "version_mismatch",
  "timed_out",
  "read_error",
  "parse_error",
  "login_expired",
  "connection_removed",
  "account_changed",
] as const;

export type SessionPortFailureKind = (typeof SESSION_PORT_FAILURE_KINDS)[number];

export interface SessionSourceFailureInfo {
  readonly kind: SessionPortFailureKind;
  readonly message: string;
  readonly retryable: boolean;
}

export const sourceFailureWords = {
  tool_missing: "workbench.sessions.reason-tool-missing",
  version_mismatch: "workbench.sessions.reason-version-mismatch",
  timed_out: "workbench.sessions.reason-timed-out",
  read_error: "workbench.sessions.read-failed",
  parse_error: "workbench.sessions.reason-parse-error",
  login_expired: "workbench.sessions.reason-login-expired",
  connection_removed: "workbench.sessions.reason-connection-removed",
  account_changed: "workbench.sessions.reason-account-changed",
} as const satisfies Record<SessionPortFailureKind, string>;

export function sessionSourceFailure(
  kind: SessionPortFailureKind,
  message: string,
  retryable = kind === "timed_out" || kind === "read_error",
  text: ActionErrorText = { key: sourceFailureWords[kind] },
): ActionError {
  const details = { failure_kind: kind, retryable };
  if (kind === "login_expired" || kind === "connection_removed" || kind === "account_changed") {
    return errors.needs_login(message, text, details);
  }
  if (kind === "version_mismatch" || kind === "parse_error") {
    return errors.version_unreadable(message, text, details);
  }
  return errors.read_failed(message, text, details);
}

export function readSessionSourceFailure(error: unknown): SessionSourceFailureInfo | null {
  if (!(error instanceof ActionError) || !error.details) return null;
  const kind = error.details.failure_kind;
  if (typeof kind !== "string" || !(SESSION_PORT_FAILURE_KINDS as readonly string[]).includes(kind)) {
    return null;
  }
  const typedKind = kind as SessionPortFailureKind;
  const retryable = typeof error.details.retryable === "boolean"
    ? error.details.retryable
    : (typedKind === "timed_out" || typedKind === "read_error");
  return { kind: typedKind, message: error.message, retryable };
}

export interface SessionCommandResult {
  stdout: string;
  stderr: string;
  exit_code: number;
}

export interface SessionServiceRequest {
  method: "GET" | "POST";
  path: string;
  query?: Readonly<Record<string, string>>;
  body?: unknown;
}

export interface SessionServiceResponse {
  status: number;
  body: unknown;
}

export interface SessionDirectoryEntry {
  name: string;
  kind: "file" | "directory";
  size: number;
  mtime_ms: number;
}

export interface SessionSuggestGroupMaterial {
  ref: number;
  tools: string[];
  directory: string | null;
  titles: string[];
  opening: string[];
}

export interface SessionSuggestProjectMaterial {
  ref: number;
  name: string;
  directories: string[];
}

export interface SessionSuggestInput {
  groups: SessionSuggestGroupMaterial[];
  projects: SessionSuggestProjectMaterial[];
  /** For a deferred catalog, projects is empty and count still bounds the model's project refs. */
  project_catalog?: { material_id: string; count: number };
  text_materials?: AgentOnDemandTextMaterial[];
}

export interface SessionSuggestDraftItem {
  group: number;
  project: number | null;
  alternatives: number[];
  reason: string;
  evidence: Array<{ kind: "directory" | "title" | "message"; text: string }>;
}

export interface SessionSuggestDraft {
  items: SessionSuggestDraftItem[];
}

export interface SessionAttributionSuggester {
  suggest(
    input: SessionSuggestInput,
    signal: AbortSignal,
    beforeDispatch?: () => void | Promise<void>,
  ): Promise<SessionSuggestDraft>;
}

export interface CodexThreadListResponse {
  threads: Array<{
    id: string;
    title: string | null;
    /** `title` is only the thread's first message: it has no name of its own. */
    unnamed?: true;
    cwd: string | null;
    updated_at: string;
    activity: ExternalSessionActivity;
    parent_thread_id: string | null;
  }>;
  next_cursor: string | null;
}

/** `message_id`: the id the client that sent it gave the person's message. */
export type CodexThreadEntry = ExternalSessionEntry & { message_id?: string };
export interface CodexThreadReadResponse {
  /** `idle` once the last turn has an end; `unknown` when it has none, which another process working on it and a cut-off one share. */
  activity: ExternalSessionActivity;
  /** Whole turns, oldest first. */
  entries: CodexThreadEntry[];
  /** How far back they go: to the thread's beginning, to where was asked, or as far as may be read at once. */
  reached: "start" | "from" | "limit";
}

/** Narrow write op into `UnifiedPermissionService` (`permission_grants`) for external session read scopes and project AI read permits. */
export type SessionPermissionWriteOp =
  | { readonly kind: "store"; readonly input: PermissionGrantInput; readonly effect: "allow" | "deny"; readonly liftsDeny?: boolean }
  | { readonly kind: "revoke"; readonly grantId: string };

/** Narrow port backed by `UnifiedPermissionService` (`permission_grants` + `onRevoked`, `P1-05`). */
export interface SessionPermissionsPort {
  listGrantsSync(query: PermissionGrantQuery): readonly PermissionGrantRecord[];
  applySync(caller: PermissionCaller, ops: readonly SessionPermissionWriteOp[]): void;
  onRevoked(listener: (event: PermissionRevokedEvent) => void): () => void;
}

/** A file as it is and as it would be; null where there is none. Only what the tool said of it: the parts it changes, or all of it. `before` left out: the tool did not say what is there now. */
export interface SessionFileChange { readonly path: string; readonly before?: string | null; readonly after: string | null; /** Where the file goes with it. */ readonly moved_to?: string }
/** What a tool asks before it goes on. Its words are the tool's, so untrusted; the answer holds for this one time. */
export interface SessionAsk {
  readonly ask_id: string;
  /** The tool it wants to use, by the tool's own name. */
  readonly tool: string;
  readonly directory: string | null;
  /** Why, as the tool says it. */
  readonly reason?: string;
  /** What else it was asked with, as it is. */
  readonly rest?: string;
  /** `everywhere`: each place in the file that reads like `before` is changed. `other`: all it was asked with, as it is. */
  readonly wants: { readonly kind: "command"; readonly command: string } | { readonly kind: "files"; readonly changes: readonly SessionFileChange[]; readonly everywhere?: true } | { readonly kind: "other"; readonly detail: string };
}

/** Where what a tool asks waits for the person, with everything else that waits for them. */
export interface SessionAsksPort {
  /** Whether they let it, this once. `asked` hears that the question is there to be seen. It is over when `signal` ends: then nobody answered. It fails when the person could not be asked. */
  put(input: { readonly ask: SessionAsk; readonly session: { readonly session_key: string; readonly entry_id: ExternalToolId; readonly directory_path: string | null; readonly title: string | null }; readonly space: string }, signal: AbortSignal, asked: () => void): Promise<boolean>;
}

/** What a run of a tool reports while it works (specs/sessions-rebuild/control-design.md). */
export type SessionControlEvent =
  /** The tool took the message with this id: it is in, or on its way into, its own record. */
  | { kind: "delivered"; message_id: string }
  | { kind: "working"; tool: string | null }
  | { kind: "asking"; ask: SessionAsk }
  | { kind: "answered"; ask_id: string }
  /** The run is over and its process is gone. `away`: the tool itself refused a second writer. */
  | { kind: "ended"; outcome: "done" | "stopped" | "away" | ExternalSessionControlFailure };

/** One run of a tool on one session: it ends by itself once everything sent to it is worked through. */
export interface SessionControlRun {
  /** Only a normally completed turn can give way to a new run while its process is leaving. */
  inputState(): "open" | "done" | "closed";
  send(messageId: string, text: string): void;
  /** `unasked`: a no because the person could not be asked, and the tool hears that rather than a refusal of theirs. */
  answer(askId: string, answer: "allow" | "deny" | "unasked"): void;
  /** Asks the tool to stop the turn. The run then ends as `stopped`, with the commands the turn started gone too. */
  interrupt(): void;
  /** Ends the tool and everything it started, now. */
  kill(): void;
  /** Settles once the run has ended and nothing it started is left. It never fails. */
  readonly over: Promise<void>;
}

/** Starts tools on the person's own sessions. Only the control actions reach it, and those are the person's alone. */
export interface SessionControlPort {
  supports(entry: ExternalToolId): boolean;
  /** Refuses with the failure a run would end with when the tool or the folder is not there; starts nothing. */
  ready(entry: ExternalToolId, directory: string | null, signal: AbortSignal): Promise<ExternalSessionControlFailure | null>;
  start(input: { entry: ExternalToolId; native_id: string; directory: string; on(event: SessionControlEvent): void }): SessionControlRun;
  /** Starts the tool on a session of its own that is not there yet, and names it once the tool has made it. */
  create(input: { entry: ExternalToolId; directory: string; on(event: SessionControlEvent): void }): Promise<{ native_id: string; run: SessionControlRun } | ExternalSessionControlFailure>;
}

/** What a model picks for a handoff; `entry` is an index into the entries it was given. */
export interface SessionHandoffDraft { task: string; items: Array<{ text: string; entry: number }> }
export interface SessionHandoffPort {
  /** Null when no text model is there. */
  prepare: ((entries: readonly { who: "person" | "tool"; text: string }[], signal: AbortSignal, beforeDispatch: () => void | Promise<void>) => Promise<SessionHandoffDraft>) | null;
  /** Writes the conversation where the person's own tools can read it, and nobody else, and returns the file's path. */
  writeConversation(handoffId: string, pages: AsyncIterable<string>): Promise<string>;
  /** Takes that file away again; one that is not there is fine. */
  discardConversation(handoffId: string): Promise<void>;
}

/** The task boards of the Agent's conversations. */
export interface SessionBoardPort {
  /** Starts the Agent runtime when it has not started yet. */
  ready(): Promise<AgentFollowedSessionsCapability>;
  /** The plugins in a project whose conversations carry work. */
  plugins(projectId: string): Promise<string[]>;
}

export interface SessionsPorts {
  control?: SessionControlPort;
  asks?: SessionAsksPort;
  board?: SessionBoardPort;
  handoff?(): SessionHandoffPort;
  commands: {
    run(entry: ExternalToolId, argv: readonly string[], signal: AbortSignal): Promise<SessionCommandResult>;
    /** The version of the tool that `run` would start, as numbers with dots. */
    version(entry: ExternalToolId, signal: AbortSignal): Promise<string>;
  };
  files: {
    resolveRoot(spec: ExternalToolPath): { root: string; exists: boolean };
    list(root: string, relative: string, signal: AbortSignal): Promise<readonly SessionDirectoryEntry[]>;
    stat(root: string, relative: string, signal: AbortSignal): Promise<{ size: number; mtime_ms: number } | null>;
    /** From the byte `start` on, when it is given. */
    open(root: string, relative: string, signal: AbortSignal, start?: number): Promise<ReadableStream<Uint8Array>>;
  };
  protocols?: {
    codexThreadList(root: string, cursor: string | null, signal: AbortSignal): Promise<CodexThreadListResponse>;
    /** With `from`, only the turn of that entry, or the turns since that time, and what came later. */
    codexThreadRead(root: string, nativeId: string, signal: AbortSignal, from?: { position: string } | { since: string }): Promise<CodexThreadReadResponse>;
  };
  connections: {
    current(connectionId: string): { enabled: boolean; account_label?: string | null } | null;
    choices(tool: ExternalToolEntry): {
      choices: ExternalSessionConnectionChoice[];
      connect_service_id: string | null;
    };
    request(connectionId: string, request: SessionServiceRequest, signal: AbortSignal): Promise<SessionServiceResponse>;
    command(connectionId: string, entry: ExternalToolId, argv: readonly string[], signal: AbortSignal): Promise<SessionCommandResult>;
  };
  projects: {
    read<T>(operation: (snapshot: SessionProjectSnapshot) => T): Promise<T>;
  };
  directories: {
    identify(path: string): SessionDirectoryIdentity | null;
    /** The same identification without blocking the event loop, for discovery, which runs outside a catalog read. */
    identifyAsync?(path: string): Promise<SessionDirectoryIdentity | null>;
  };
  suggester: (() => SessionAttributionSuggester | null) | SessionAttributionSuggester | null;
  searchChanged(): void;
  /** Required UnifiedPermissionService adapter owning session source read scopes (`sessions:scope:*`) and project AI read permits (`sessions:read`). */
  permissions: SessionPermissionsPort;
  clock?: () => Date;
}

export interface DiscoveredSessionCandidate {
  native_id: string;
  seen_via?: ExternalToolId;
  title: string | null;
  /** The tool gave the session no name, so `title` is only its first message: it takes no other title's place. */
  unnamed?: true;
  directory: string | null;
  last_activity_at: string;
  activity: ExternalSessionActivity;
  forked_from_native_id?: string | null;
  /** A subagent's trajectory beside its session (`forked_from_native_id`): recorded, left out of the list. */
  subagent?: true;
  return_target: { kind: "command" | "url"; label: string } | null;
  /** Whether its record is as the last pass left it, so only `activity` can be new. Left out where that is not known: then a new `last_activity_at` tells. */
  same?: boolean;
}

export interface AdapterDiscoveryBatch {
  sessions: DiscoveredSessionCandidate[];
  skipped_count: number;
  next_cursor: string | null;
  total?: number | null;
}

export interface AdapterSourceContext {
  tool: ExternalToolEntry;
  entry_id: ExternalToolId;
  location_key: string;
  root: string | null;
  connection_id: string | null;
  ports: SessionsPorts;
  /** What the last passes over this source found in its files; gone once the source is closed. */
  files?: SeenFiles;
}

/** What was added to a session: where it is and who said it, never its words. */
export interface AddedEntry { position: string; role: ExternalSessionEntry["role"]; at: string | null; /** The id Molis gave the message, for one sent from here. */ message_id: string | null }
export interface AdapterNews {
  /** Where this read ended. Only the adapter understands it, and gets it back for the next one; null when nothing was positioned yet. */
  cursor: string | null;
  added: AddedEntry[];
  /** What was read before is no longer in the record, so how much came since cannot be told. */
  lost: boolean;
  /** Whether the record says its last turn is over; null when it says nothing. */
  over: boolean | null;
}

export interface AdapterReadOutput {
  entries: ExternalSessionEntry[];
  older_cursor: string | null;
  newer_cursor: string | null;
  matches: Array<{ position: string; ranges: Array<[number, number]> }>;
  search: { scanned_all: boolean; next_cursor: string | null } | null;
  read_state: "complete" | "partial";
  stopped: { code: string; at: string | null; retryable: boolean } | null;
  activity: ExternalSessionActivity;
}

/** Attribution's opening sample is independent of the UI's newest history page. Never accepted by the public history action. */
export type AdapterHistoryInput = Omit<ExternalSessionHistoryInput, "session_key"> & {
  readonly opening?: true;
  /** All of it in one page, for a copy of the whole: a tool's record is one file, which every page would read again from its beginning. */
  readonly whole?: true;
  /**
   * Who the page is for. `other` (anyone but the person) gets secrets redacted and an entry over `EXTERNAL_SESSION_ENTRY_MAX_BYTES`
   * in parts; `person` gets the original, every entry whole. The opening sample sets neither: the suggester redacts what it sends.
   */
  readonly reader?: "person" | "other";
};

export interface ExternalSessionSourceAdapter {
  discoverPage(context: AdapterSourceContext, cursor: string | null, signal: AbortSignal, alreadyRead: number): Promise<AdapterDiscoveryBatch>;
  readHistory?(
    context: AdapterSourceContext,
    nativeId: string,
    input: AdapterHistoryInput,
    signal: AbortSignal,
  ): Promise<AdapterReadOutput>;
  /** What came after an earlier read, or after a time for a session not read before. It reads no more of the record than it has to. */
  readNews?(context: AdapterSourceContext, nativeId: string, from: { cursor: string } | { since: string }, signal: AbortSignal): Promise<AdapterNews>;
  /** Whether another process has the session open; `null` when the tool cannot say. Absent is the same as `null`. */
  openElsewhere?(context: AdapterSourceContext, nativeId: string, signal: AbortSignal): Promise<boolean | null>;
  /** The tool refuses a second writer by itself, so nobody has to be asked whether the session is closed. */
  readonly refusesSecondWriter?: true;
  /** Whether the tool's own record has the message with this id. */
  hasMessage?(context: AdapterSourceContext, nativeId: string, messageId: string, signal: AbortSignal): Promise<boolean>;
  searchTool?(
    context: AdapterSourceContext,
    query: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<{ native_ids: string[]; skipped_count: number }>;
}

export function sourceStatusFromFailure(failure: unknown): ExternalSessionSourceStatus {
  if (failure instanceof ActionError && failure.code === "sessions.file_too_large") return { state: "failed", reason: "file_too_large" };
  const info = readSessionSourceFailure(failure);
  if (info) {
    switch (info.kind) {
      case "login_expired":
      case "connection_removed":
      case "account_changed":
        return { state: "needs_login", reason: info.kind };
      case "version_mismatch":
      case "parse_error":
        return { state: "version_unreadable", reason: info.kind };
      case "tool_missing":
      case "timed_out":
      case "read_error":
        return { state: "failed", reason: info.kind };
    }
  }
  return { state: "failed", reason: "read_error" };
}
