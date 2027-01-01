import {
  ActionError,
  type ActionSubjectContext,
  type SearchEntriesInput,
  type SearchEntriesPage,
  type SubjectContextRequest,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { DirectoryList, DirectoryListInput } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { ConnectorUsage, ConnectorUsagesInput } from "@molis-ai/molis-work-contracts/services/connector-host";
import {
  EXTERNAL_SESSION_LIST_MAX,
  sessionsErrors as errors,
  type ExternalSessionAttributionInput,
  ExternalSessionAttributionSuggestInput,
  ExternalSessionAttributionSuggestOutput,
  ExternalSessionDiscoveryRunInput,
  ExternalSessionDiscoveryRunOutput,
  ExternalSessionHistoryAuthorization,
  ExternalSessionHistoryAuthorizeInput,
  ExternalSessionHistoryInput,
  ExternalSessionHistoryOutput,
  ExternalSessionListInput,
  ExternalSessionListOutput,
  ExternalSessionProjectAiRead,
  ExternalSessionProjectAiReadSetInput,
  ExternalSessionRow,
  ExternalSessionScopeReadInput,
  ExternalSessionScopeSetInput,
  ExternalSessionScopeView,
  ExternalSessionToolSearchInput,
  ExternalSessionToolSearchOutput,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { SessionControl } from "./control.js";
import { SessionBoardPins } from "./board-pins.js";
import { SessionFollows } from "./follow.js";
import { SessionHands } from "./hands.js";
import { SessionHandoffs } from "./handoff.js";
import { SessionTexts } from "./session-texts.js";
import { DiscoveryCoordinator } from "./discovery.js";
import type { SessionsPorts } from "./ports.js";
import { assertPersonalCaller, coveredSessions, isPersonalCaller, type SessionsCaller } from "./runtime-view.js";
import {
  runAttributionSet,
  runConnectorUsages,
  runDiscovery,
  runProjectAiReadSet,
  runScopeRead,
  runScopeSet,
} from "./scope-commands.js";
import {
  ActiveSessionOperations,
  runHistoryAuthorize,
  runHistoryRead,
  runSearchEntries,
  runSessionList,
  runToolSearch,
} from "./session-queries.js";
import { parseSessionScopeCapability, SessionsStore } from "./store.js";
import { runAttributionSuggest } from "./suggest.js";

export {
  EXTERNAL_SESSIONS_HOME_TABLES,
  clearExternalSessionsProjectFile,
  clearExternalSessionsProjectRows,
  sessionsProjectData,
} from "./store.js";
export { identifySessionDirectory, identifySessionDirectoryAsync, type IdentifySessionDirectoryOptions, type SessionDirectoryIdentity } from "./attribution.js";
export {
  readSessionSourceFailure,
  sessionSourceFailure,
  sourceStatusFromFailure,
  type CodexThreadListResponse,
  type CodexThreadReadResponse,
  type ExternalSessionSourceAdapter,
  type SessionAttributionSuggester,
  type SessionAsk,
  type SessionAsksPort,
  type SessionBoardPort,
  type SessionCommandResult,
  type SessionControlEvent,
  type SessionControlPort,
  type SessionFileChange,
  type SessionControlRun,
  type SessionDirectoryEntry,
  type SessionHandoffDraft,
  type SessionHandoffPort,
  type SessionPermissionsPort,
  type SessionPermissionWriteOp,
  type SessionPortFailureKind,
  type SessionProjectSnapshot,
  type SessionServiceRequest,
  type SessionServiceResponse,
  type SessionSourceFailureInfo,
  type SessionSuggestDraft,
  type SessionSuggestDraftItem,
  type SessionSuggestGroupMaterial,
  type SessionSuggestInput,
  type SessionSuggestProjectMaterial,
  type SessionsPorts,
} from "./ports.js";
export { SESSIONS_TOLD_AFTER_MS, type SessionNewsRead, type SessionStanding } from "./follow.js";
export type { SessionHandEnd, SessionHands } from "./hands.js";
export type { SessionsCaller } from "./runtime-view.js";
export { createCodexProtocolsPort, createSessionFilesPort, sourceFailure } from "./tools/sessions-codex-rpc.js";
export { createSessionControlPort } from "./tools/sessions-control-port.js";

export interface SessionsListReadiness {
  readonly ready: boolean;
  readonly has_allowed_source: boolean;
  readonly project_ai_read_allowed: boolean;
  readonly next_step: "open_scope" | "open_project_ai_read" | null;
}

/**
 * Evaluates the two-step scene/list readiness contract (`contract-design` §6.5) from `sessions.scope.read@1` (`include_counts: false`).
 * Step 1: at least one available adapter source is allowed (`open_scope`).
 * Step 2: the current project's AI read permit is allowed (`open_project_ai_read`).
 */
export function evaluateSessionsListReadiness(scope: ExternalSessionScopeView): SessionsListReadiness {
  const hasAllowedSource = scope.sources.some((source) => source.allowed && source.adapter === "available");
  const projectAiReadAllowed = scope.project_ai_reads.find((row) => row.current)?.allowed === true;
  if (!hasAllowedSource) {
    return { ready: false, has_allowed_source: false, project_ai_read_allowed: projectAiReadAllowed, next_step: "open_scope" };
  }
  if (!projectAiReadAllowed) {
    return { ready: false, has_allowed_source: true, project_ai_read_allowed: false, next_step: "open_project_ai_read" };
  }
  return { ready: true, has_allowed_source: true, project_ai_read_allowed: true, next_step: null };
}

export class SessionsService {
  private readonly store: SessionsStore;
  private readonly discovery: DiscoveryCoordinator;
  private readonly activeOps = new ActiveSessionOperations();
  /** The person's control of a session, apart from reading it (SRB-11). */
  readonly control: SessionControl;
  readonly handoffs: SessionHandoffs;
  /** What the platform has a tool do for an Agent, with the person's yes. */
  readonly hands: SessionHands;
  readonly texts: SessionTexts;
  /** The sessions shown on a task board, apart from whether news of them is read. */
  readonly pins: SessionBoardPins;
  readonly follows: SessionFollows;
  private readonly stopRevocations: () => void;
  private inOwnScopeWrite = false;
  private closed = false;
  private ending: Promise<void> = Promise.resolve();

  constructor(
    homeDirectory: string,
    private readonly ports: SessionsPorts,
  ) {
    if (!ports?.permissions) throw new ActionError("actions.unavailable", "Sessions service requires the permissions service", { kind: "unavailable", text_key: "common.error.unavailable" });
    this.store = new SessionsStore(homeDirectory, ports.permissions);
    this.discovery = new DiscoveryCoordinator(this.store, ports);
    this.control = new SessionControl(this.store, ports, this.discovery);
    this.handoffs = new SessionHandoffs(this.store, ports, this.control, (input, caller) => this.readHistory(input, caller, true));
    this.hands = new SessionHands(this.store, ports, this.control, (session_key, project_id, caller) => this.attributionSet({ session_key, decision: { kind: "project", project_id } }, caller), (input, caller) => this.readHistory(input, caller, true));
    this.texts = new SessionTexts(this.store, ports, (input, caller) => this.list(input, caller), this.activeOps);
    this.pins = new SessionBoardPins(this.store, ports, this.control);
    this.follows = new SessionFollows(this.store, ports, this.discovery, this.activeOps, (session, project_id) => { this.pins.tellFollowed(session, project_id); });
    this.follows.onNews(({ session }) => { this.pins.news(session).catch(() => { /* Told again with the next news. */ }); });
    this.discovery.onRead((entryId, locationKey) => {
      this.control.sourceRead(entryId, locationKey);
      void this.pins.recheck();
    });
    this.stopRevocations = ports.permissions.onRevoked(event => {
      if (this.closed) return;
      if (event.capability === capability.sessionsRead) {
        this.store.decisions.noteRevocation(event.scopeKey, event.capability);
        this.activeOps.abortProjectAiRead(event.scopeKey, errors.scope_changed("Project AI read permission changed during the session read", { key: "workbench.sessions.error.ai-permission-changed" }));
        if (!this.inOwnScopeWrite) {
          // A project toggle advances that project's permit revision. A direct grant removal
          // can erase the revision, so still invalidate shared snapshots in that case.
          if (!this.store.decisions.isPermitWrite(event)) {
            this.store.inTransaction(() => { this.store.bumpScopeRevision(); });
          }
          this.ports.searchChanged();
        }
        return;
      }
      const parsed = parseSessionScopeCapability(event.capability);
      if (!parsed) return;
      this.store.decisions.noteRevocation(event.scopeKey, event.capability);
      this.control.endSource(parsed.entry_id, parsed.location_key);
      this.texts.forget(parsed.entry_id, parsed.location_key);
      this.activeOps.abortSource(parsed.entry_id, parsed.location_key, errors.scope_changed("Read scope changed during the session read", { key: "workbench.sessions.error.scope-changed" }));
      if (!this.inOwnScopeWrite) {
        this.discovery.cancelSource(parsed.entry_id, parsed.location_key);
        this.store.inTransaction(() => { this.store.bumpScopeRevision(); });
        this.ports.searchChanged();
      }
      this.enforceSoon();
    });
    this.discovery.resumeInterrupted();
  }

  /** Everything is let go of at once; what this returns settles when the tools that were still running are gone too. */
  close(): Promise<void> {
    if (this.closed) return this.ending;
    this.closed = true;
    this.stopRevocations();
    this.ending = this.control.close();
    this.pins.close();
    this.follows.close();
    this.activeOps.abortAll(new ActionError("actions.cancelled", "Sessions service closed", { text_key: "common.error.cancelled" }));
    this.discovery.cancelAll();
    this.texts.close();
    this.store.close();
    return this.ending;
  }

  waitForDiscoveryIdle(): Promise<void> {
    return this.discovery.waitForIdle();
  }

  /**
   * Notifies the service that workspace directory memberships, bindings, or projects changed (`contract-design` §7.3).
   */
  directoriesChanged(): void {
    if (this.closed) return;
    this.discovery.cancelLinkedProjectsJobs();
    this.enforceSoon();
    this.ports.searchChanged();
  }

  purgeProject(projectId: string): void {
    if (this.closed) return;
    this.follows.purgeProject(projectId);
    this.handoffs.discardProject(projectId);
    this.store.purgeProject(projectId);
    this.ports.searchChanged();
  }

  list(input: ExternalSessionListInput, caller: SessionsCaller): Promise<ExternalSessionListOutput> {
    return runSessionList(input, caller, this.store, this.discovery, this.ports);
  }

  /** The workbench directory: the newest sessions of the current project, or of the Home, as many as it has room for and the rest counted. */
  async directory(input: DirectoryListInput, caller: SessionsCaller): Promise<DirectoryList> {
    const list = await this.list({ view: caller.project_id ? "project" : "all", limit: Math.min(input.limit, EXTERNAL_SESSION_LIST_MAX) }, caller);
    const rows = list.sessions.map(row => ({ id: row.session_key, title: row.title?.trim() || row.tool.display_name,
      ...(row.activity === "running" ? { state: "running" as const } : {}) }));
    return { sections: rows.length ? [{ rows }] : [], more: list.total - rows.length };
  }

  private readHistory(input: ExternalSessionHistoryInput, caller: SessionsCaller, forceOther = false): Promise<ExternalSessionHistoryOutput> {
    return runHistoryRead(input, caller, this.store, this.ports, this.activeOps, {
      forceOther,
      ...(!isPersonalCaller(caller) ? { beforeRead: signal => this.follows.catchUp(input.session_key, caller.project_id, signal) } : {}),
    });
  }

  historyRead(input: ExternalSessionHistoryInput, caller: SessionsCaller): Promise<ExternalSessionHistoryOutput> {
    return this.readHistory(input, caller);
  }

  historyAuthorize(input: ExternalSessionHistoryAuthorizeInput, caller: SessionsCaller): Promise<ExternalSessionHistoryAuthorization> {
    return runHistoryAuthorize(input, caller, this.store, this.ports);
  }

  scopeRead(input: ExternalSessionScopeReadInput, caller: SessionsCaller): Promise<ExternalSessionScopeView> {
    return runScopeRead(input, caller, this.store, this.ports);
  }

  scopeSet(input: ExternalSessionScopeSetInput, caller: SessionsCaller): Promise<ExternalSessionScopeView> {
    return this.afterScope(runScopeSet(input, caller, this.store, this.discovery, this.ports, work => {
      this.inOwnScopeWrite = true;
      try { work(); } finally { this.inOwnScopeWrite = false; }
    }));
  }

  projectAiReadSet(input: ExternalSessionProjectAiReadSetInput, caller: SessionsCaller): Promise<ExternalSessionProjectAiRead> {
    return runProjectAiReadSet(input, caller, this.store, this.ports);
  }

  discoveryRun(input: ExternalSessionDiscoveryRunInput, caller: SessionsCaller): Promise<ExternalSessionDiscoveryRunOutput> {
    return runDiscovery(input, caller, this.store, this.discovery, this.ports);
  }

  async attributionSet(input: ExternalSessionAttributionInput, caller: SessionsCaller): Promise<ExternalSessionRow> {
    const row = await runAttributionSet(input, caller, this.store, this.ports);
    this.follows.abortSession(input.session_key, "Session attribution changed");
    // What a board shows has to fit the new filing before the person is told it holds.
    await this.pins.recheck();
    return row;
  }

  async attributionSuggest(
    input: ExternalSessionAttributionSuggestInput,
    caller: SessionsCaller,
  ): Promise<ExternalSessionAttributionSuggestOutput> {
    assertPersonalCaller(caller);
    return runAttributionSuggest(input, caller, this.store, this.ports, this.activeOps);
  }

  /** The person is told their new scope holds once what ran, was kept or was shown on a board on account of the old one is let go of. */
  private async afterScope<T>(change: Promise<T>): Promise<T> {
    const changed = await change;
    await this.enforceScope();
    return changed;
  }

  /** Narrowing a scope or unlinking a folder withdraws no grant, so what it no longer covers is looked for here (C-09). */
  private async enforceScope(): Promise<void> {
    if (this.control.running || this.control.hasPendingSends || this.texts.any || this.handoffs.anyFile || this.follows.anyInFlight) {
      const covers = await coveredSessions(this.store, this.ports);
      if (this.closed) return;
      this.control.endUncovered(covers);
      this.texts.forgetUncovered(covers);
      this.handoffs.discardUncovered(covers);
      await this.follows.abortInvalid(covers);
    }
    await this.pins.recheck();
  }

  private enforceSoon(): void {
    this.enforceScope().catch(() => { /* The projects could not be read; every read still asks for itself, and the next change looks again. */ });
  }

  toolSearch(input: ExternalSessionToolSearchInput, caller: SessionsCaller): Promise<ExternalSessionToolSearchOutput> {
    return runToolSearch(input, caller, this.store, this.ports, this.activeOps);
  }

  searchEntries(input: SearchEntriesInput, caller: SessionsCaller): Promise<SearchEntriesPage> {
    return runSearchEntries(input, caller, this.store, this.ports);
  }

  subjectRead(request: SubjectContextRequest, caller: SessionsCaller): Promise<ActionSubjectContext> {
    return this.texts.subject(request, caller);
  }

  connectorUsages(input: ConnectorUsagesInput, caller: SessionsCaller): Promise<{ usages: ConnectorUsage[] }> {
    return runConnectorUsages(input, caller, this.store);
  }
}

export { SUGGEST_INPUT_BUDGET_CHARS } from "./suggest.js";
