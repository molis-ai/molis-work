import type { ProjectSelection } from "@molis-ai/molis-work-contracts/modules/projects";
import { externalTool, type ExternalToolEntry, type ExternalToolGap } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  EXTERNAL_SESSION_FILE_MAX_BYTES,
  EXTERNAL_SESSION_SUGGEST_MAX_GROUPS,
  EXTERNAL_SESSION_SUGGEST_MAX_SESSIONS,
  type ExternalSessionAttributionInput,
  type ExternalSessionAttributionSuggestInput,
  type ExternalSessionAttributionSuggestOutput,
  type ExternalSessionControlCheckInput,
  type ExternalSessionControlOpenInput,
  type ExternalSessionControlReadInput,
  type ExternalSessionControlSendInput,
  type ExternalSessionControlStopInput,
  type ExternalSessionControlView,
  type ExternalSessionDiscoveryRunInput,
  type ExternalSessionDiscoveryRunOutput,
  type ExternalSessionEntry,
  type ExternalSessionHistoryAuthorizeInput,
  type ExternalSessionHistoryInput,
  type ExternalSessionHistoryOutput,
  type ExternalSessionListInput,
  type ExternalSessionListOutput,
  type ExternalSessionProjectAiRead,
  type ExternalSessionProjectAiReadSetInput,
  type ExternalSessionRow,
  type ExternalSessionScopeSetInput,
  type ExternalSessionScopeView,
  type ExternalSessionSource,
  type ExternalSessionSuggestion,
  type ExternalSessionToolSearchInput,
  type ExternalSessionToolSearchOutput,
  type ExternalSessionHandoffBeginInput,
  type ExternalSessionHandoffDraft,
  type ExternalSessionHandoffPrepareInput,
  type ExternalSessionHandoffReadInput,
  type ExternalSessionHandoffReadOutput,
  type ExternalSessionHandoffRefInput,
  type ExternalSessionHandoffRetryInput,
  type ExternalSessionHandoffSettleInput,
  type ExternalSessionHandoffView,ExternalSessionBoardReadInput, ExternalSessionBoardSetInput, ExternalSessionBoardView,
  ExternalSessionFollowReadInput, ExternalSessionFollowSeenInput, ExternalSessionFollowSetInput, ExternalSessionFollowSkipInput, ExternalSessionFollowView,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { renderTranscript, type MwTranscriptEntry } from "@molis-ai/molis-work-design-system/session-sources";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml, icon, listArg, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AssistantNameable, AssistantSendInput, AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { announceSessionWrite, formatActivityTime, lookedAt } from "./changes.js";
import { sessionMark, sessionName } from "./mark.js";

export { formatActivityTime };

/* ───────── API & formatting ───────── */

export const SESSIONS_SURFACE = "sessions";

/** A tool can list and search sessions without exposing their transcripts. */
export const supportsHistory = (row: ExternalSessionRow) => externalTool(row.tool.entry_id)?.sessions.read.via !== "gap";

export function sessionSelection(
  session_keys: readonly string[],
  session_selection: NonNullable<ExternalSessionHistoryAuthorizeInput["expected"]>,
) {
  return { sources: [{ kind: "sessions", selected: true }], session_keys, session_selection };
}

export interface SessionToolMeta {
  readonly session_feature?: ExternalToolEntry["session_feature"];
  readonly id: string;
  readonly display_name: string;
  readonly vendor: string;
  readonly surface: "cli" | "ide" | "desktop" | "cloud";
  readonly region: "global" | "cn" | "unspecified";
  readonly group: "connected" | "export_only" | "unsupported";
  readonly gap: ExternalToolGap | null;
  readonly does: "work" | "read" | "list" | null;
  readonly tried: string | null;
  readonly here: boolean;
  readonly can_tool_search: boolean;
  readonly export_command: string | null;
}

export interface SessionScopeWithMeta extends ExternalSessionScopeView {
  readonly tool_meta: readonly SessionToolMeta[];
}

export interface PersonSessionListOutput extends Omit<ExternalSessionListOutput, "sessions" | "sources"> {
  readonly sessions: ExternalSessionRow[];
  readonly sources: ExternalSessionSource[];
}

export interface PersonSessionHistoryOutput extends Omit<ExternalSessionHistoryOutput, "session"> {
  readonly session: ExternalSessionRow;
}

const req = (): UiRequest => molisWorkRequest;
export const currentRoutePrefix = (): string => document.body?.dataset.routePrefix || "";
export const currentProjectId = (): string => document.body?.dataset.projectId || "";
const endpoint = (path: string, projectOverride?: string): string =>
  projectOverride ? `/projects/${encodeURIComponent(projectOverride)}${path}` : `${currentRoutePrefix()}${path}`;
/** An address in the project a handoff was started in, or in the Home for none: the page may be another project's. */
const within = (project: string | null, path: string): string => project ? endpoint(path, project) : path;
const query = <T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> =>
  req()(endpoint(path), { method: "POST", body, readOnly: true, signal }) as Promise<T>;
const post = <T>(path: string, body: unknown, proj?: string): Promise<T> =>
  req()(endpoint(path, proj), { method: "POST", body }) as Promise<T>;

export const sessionsApi = {
  list: (input: ExternalSessionListInput, signal?: AbortSignal) => query<PersonSessionListOutput>("/api/sessions/list", input, signal),
  history: (input: ExternalSessionHistoryInput) => query<PersonSessionHistoryOutput>("/api/sessions/history", input),
  scopeRead: (includeCounts = true) =>
    req()(endpoint(`/api/sessions/scope${includeCounts ? "" : "?counts=0"}`), { method: "GET" }) as Promise<SessionScopeWithMeta>,
  scopeSet: (input: ExternalSessionScopeSetInput) => post<SessionScopeWithMeta>("/api/sessions/scope", input).then((scope) => announceSessionWrite("scope", scope)),
  projectAiReadSet: (projectId: string, input: ExternalSessionProjectAiReadSetInput) =>
    post<ExternalSessionProjectAiRead>("/api/sessions/project-ai-read", input, projectId && projectId !== currentProjectId() ? projectId : undefined)
      .then((permit) => announceSessionWrite({ kind: "permit", projectId: permit.project.project_id }, permit)),
  discoveryRun: (input: ExternalSessionDiscoveryRunInput = {}) => post<ExternalSessionDiscoveryRunOutput>("/api/sessions/discovery", input),
  attributionSet: (input: ExternalSessionAttributionInput) => post<ExternalSessionRow>("/api/sessions/attribution", input).then((row) => announceSessionWrite("scope", row)),
  attributionSuggest: (input: ExternalSessionAttributionSuggestInput) => post<ExternalSessionAttributionSuggestOutput>("/api/sessions/suggest", input),
  control: (input: ExternalSessionControlReadInput, signal?: AbortSignal) => query<ExternalSessionControlView>("/api/sessions/control", input, signal),
  controlOpen: (input: ExternalSessionControlOpenInput) => post<ExternalSessionControlView>("/api/sessions/control/open", input),
  controlSend: (input: ExternalSessionControlSendInput) => post<ExternalSessionControlView>("/api/sessions/control/send", input),
  controlCheck: (input: ExternalSessionControlCheckInput) => post<ExternalSessionControlView>("/api/sessions/control/check", input),
  controlStop: (input: ExternalSessionControlStopInput) => post<ExternalSessionControlView>("/api/sessions/control/stop", input),
  handoff: (input: ExternalSessionHandoffReadInput, signal?: AbortSignal) => query<ExternalSessionHandoffReadOutput>("/api/sessions/handoff", input, signal),
  handoffPrepare: (input: ExternalSessionHandoffPrepareInput, signal?: AbortSignal) => query<ExternalSessionHandoffDraft>("/api/sessions/handoff/prepare", input, signal),
  handoffBegin: (input: ExternalSessionHandoffBeginInput) => post<ExternalSessionHandoffView>("/api/sessions/handoff/begin", input),
  handoffSettle: (input: ExternalSessionHandoffSettleInput) => post<ExternalSessionHandoffView>("/api/sessions/handoff/settle", input),
  handoffRetry: (input: ExternalSessionHandoffRetryInput) => post<ExternalSessionHandoffView>("/api/sessions/handoff/retry", input),
  handoffCancel: (input: ExternalSessionHandoffRefInput) => post<Record<string, never>>("/api/sessions/handoff/cancel", input),
  follow: (input: ExternalSessionFollowReadInput, signal?: AbortSignal) => query<ExternalSessionFollowView>("/api/sessions/follow", input, signal),
  followSet: (input: ExternalSessionFollowSetInput) => post<ExternalSessionFollowView>("/api/sessions/follow/set", input),
  followSkip: (input: ExternalSessionFollowSkipInput) => post<Record<string, never>>("/api/sessions/follow/skip", input),
  followSeen: (input: ExternalSessionFollowSeenInput) => post<Record<string, never>>("/api/sessions/follow/seen", input),
  board: (input: ExternalSessionBoardReadInput, signal?: AbortSignal) => query<ExternalSessionBoardView>("/api/sessions/board", input, signal),
  boardSet: (input: ExternalSessionBoardSetInput) => post<ExternalSessionBoardView>("/api/sessions/board/set", input),
  /** The plugins the Assistant can hand a part to in this project, and its own way to start a conversation. */
  takers: async (project: string | null, signal?: AbortSignal) => (await req()(within(project, "/api/assistant/names"), { method: "GET", signal }) as AssistantNameable[]).filter(one => one.plugin),
  startWork: (input: AssistantSendInput, project: string | null) => req()(within(project, "/api/assistant/send"), { method: "POST", body: input }) as Promise<AssistantSendResult>,
  /** What became of a start, by its request id. Only `not-sent` says nothing was started. */
  startReceipt: (requestId: string, project: string | null) => req()(within(project, `/api/assistant/requests/${encodeURIComponent(requestId)}`), { method: "GET" }) as Promise<{ state: "unknown" | "not-sent" } | { state: "sent"; result: AssistantSendResult }>,
  toolSearch: (input: ExternalSessionToolSearchInput, signal?: AbortSignal) => query<ExternalSessionToolSearchOutput>("/api/sessions/tool-search", input, signal),
};

/* ───────── Progressive discovery poll & roving tabs ───────── */

const DELAYS_MS = [2000, 4000, 8000, 15000] as const;

export interface DiscoveryPollerOptions {
  readonly isActive: () => boolean;
  readonly onTick: () => Promise<boolean>;
}

export interface DiscoveryPoller {
  kick(resetStep?: boolean): void;
  stop(): void;
}

export function nextRovingTab(tabs: readonly HTMLButtonElement[], cur: HTMLButtonElement, key: string): HTMLButtonElement | undefined {
  if (key === "Home") return tabs[0];
  if (key === "End") return tabs.at(-1);
  if (key === "ArrowLeft" || key === "ArrowRight") return tabs[(tabs.indexOf(cur) + (key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
  return undefined;
}

/**
 * Progressive discovery poll (`contract-design.md` §10.2 D5):
 * runs `2s -> 4s -> 8s -> 15s` only while at least one source is `"reading"`, the document is visible,
 * and the surface is on screen. Stops immediately when hidden or when all sources settle.
 */
export function createDiscoveryPoller(options: DiscoveryPollerOptions): DiscoveryPoller {
  let timer = 0, step = 0, running = false, watching = false;
  const clear = () => { if (timer) { clearTimeout(timer); timer = 0; } };
  const canPoll = () => document.visibilityState === "visible" && options.isActive();
  const onVisibility = () => { if (canPoll()) schedule(); else clear(); };
  const watch = () => { if (!watching) { watching = true; document.addEventListener("visibilitychange", onVisibility); } };
  const unwatch = () => { if (watching) { watching = false; document.removeEventListener("visibilitychange", onVisibility); } };
  const schedule = () => {
    clear();
    if (!canPoll()) return;
    timer = window.setTimeout(async () => {
      timer = 0;
      if (!canPoll() || running) return;
      running = true;
      let again = true;
      try { again = await options.onTick(); } catch { /* retry on next backoff */ }
      running = false;
      step = Math.min(step + 1, 3);
      if (again) { if (canPoll()) schedule(); } else unwatch();
    }, DELAYS_MS[step]!);
  };
  return {
    kick(resetStep = false) { if (resetStep) step = 0; if (options.isActive()) watch(); if (canPoll()) schedule(); else clear(); },
    stop() { clear(); unwatch(); },
  };
}

/* ───────── Sources dialog ───────── */

const STATE_TONES = {
  complete: "quiet", reading: "progress", needs_login: "attention", version_unreadable: "blocked",
  failed: "blocked", unsupported: "quiet", not_allowed: "quiet",
} as const;

const STATE_LABELS = {
  complete: "workbench.sessions.source-complete", reading: "workbench.sessions.source-reading",
  needs_login: "workbench.sessions.source-needs-login", version_unreadable: "workbench.sessions.source-unreadable",
  failed: "workbench.sessions.source-failed", unsupported: "workbench.sessions.source-unsupported",
  not_allowed: "workbench.sessions.source-not-allowed",
} as const;

const REASON_NOTES = {
  login_expired: "workbench.sessions.reason-login-expired", connection_removed: "workbench.sessions.reason-connection-removed",
  account_changed: "workbench.sessions.reason-account-changed", version_mismatch: "workbench.sessions.reason-version-mismatch",
  parse_error: "workbench.sessions.reason-parse-error", tool_missing: "workbench.sessions.reason-tool-missing",
  timed_out: "workbench.sessions.reason-timed-out", read_error: "workbench.sessions.reason-read-error",
  file_too_large: "workbench.sessions.file-too-large", adapter_pending: "workbench.sessions.reason-adapter-pending",
  tool_gap: "workbench.sessions.reason-tool-gap",
} as const;

function renderSourceActions(source: ExternalSessionSource): string {
  const uiText = globalThis.t, id = escapeHtml(source.entry_id);
  if (source.state === "needs_login" && source.reason === "account_changed") {
    return `<div class="sessions-source-actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-source-retry="${id}">${icon("refresh")}<span>${uiText("workbench.sessions.account-switched-back")}</span></button><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-sessions-open-scope="tools">${uiText("workbench.sessions.switch-connection-in-scope")}</button></div>`;
  }
  if (source.state === "needs_login" && source.reason === "login_expired" && source.login_command) {
    return `<div class="sessions-source-code"><code>${escapeHtml(source.login_command)}</code><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-source-copy-cmd="${escapeHtml(source.login_command)}">${icon("copy")}<span>${uiText("workbench.sessions.copy-command")}</span></button></div><div class="sessions-source-actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-source-retry="${id}">${icon("refresh")}<span>${uiText("workbench.sessions.recheck-login")}</span></button></div>`;
  }
  if (source.state === "needs_login") {
    return `<div class="sessions-source-actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-sessions-open-scope="tools">${uiText("workbench.sessions.open-scope-connections")}</button></div>`;
  }
  if (source.state === "failed") {
    return `<div class="sessions-source-actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-source-retry="${id}">${icon("refresh")}<span>${uiText("common.control.retry")}</span></button></div>`;
  }
  return "";
}

export function renderSourceRow(source: ExternalSessionSource): string {
  const uiText = globalThis.t;
  const mark = renderStatusMark({
    label: uiText.text(STATE_LABELS[source.state]), tone: STATE_TONES[source.state],
    ...(source.state === "reading" ? { state: "running" as const } : source.state === "failed" ? { state: "failed" as const } : {}),
    plain: true,
  });
  const progress = source.state === "reading" && source.progress
    ? source.progress.total !== null
      ? uiText.text("workbench.sessions.reading-progress-total", { read: source.progress.read, total: source.progress.total })
      : uiText.text("workbench.sessions.reading-progress", { read: source.progress.read })
    // One that cannot be read says where it stopped, so what it had is not taken for how things stand.
    : source.state !== "complete" && source.completed_at ? uiText.text("workbench.sessions.follow.stopped-at", { time: lookedAt(source.completed_at) })
    : uiText.text("workbench.sessions.source-count", { count: source.session_count });
  const note = source.reason ? `<p class="sessions-source-note">${uiText(REASON_NOTES[source.reason], source.reason === "file_too_large"
    ? { limit: EXTERNAL_SESSION_FILE_MAX_BYTES / (1024 * 1024) } : undefined)}</p>` : "";
  return `<div class="sessions-source-item" data-source-entry="${escapeHtml(source.entry_id)}"><div class="sessions-source-top"><strong>${escapeHtml(source.display_name)}</strong>${mark}</div><p class="sessions-source-note">${escapeHtml(progress)}</p>${note}${renderSourceActions(source)}</div>`;
}

export function renderSourcesSection(container: HTMLDialogElement, sources: readonly ExternalSessionSource[], trigger: HTMLButtonElement): void {
  const active = sources.filter((item) => item.state !== "not_allowed" && item.state !== "unsupported");
  trigger.hidden = active.length === 0;
  const list = container.querySelector<HTMLElement>("[data-sources-list]")!;
  if (trigger.hidden) { container.close(); list.replaceChildren(); return; }
  const ready = active.filter((item) => item.state === "complete").length;
  const reading = active.filter((item) => item.state === "reading").length;
  const attention = active.filter((item) => item.state !== "complete" && item.state !== "reading").length;
  const summary = globalThis.t.text("workbench.sessions.sources-summary", { ready, reading, attention });
  trigger.title = summary;
  list.innerHTML = `<p class="sessions-source-note">${escapeHtml(summary)}</p>${active.map(renderSourceRow).join("")}`;
}

export function bindSourcesEvents(container: HTMLElement, handlers: { onRetry: (entryId: string) => void }): void {
  container.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest("[data-sources-close], [data-sessions-open-scope]")) target.closest<HTMLDialogElement>("[data-sessions-sources]")?.close();
    const copyBtn = target.closest<HTMLElement>("[data-source-copy-cmd]");
    if (copyBtn?.dataset.sourceCopyCmd) {
      void window.molisCopy!(copyBtn, copyBtn.dataset.sourceCopyCmd, { done: globalThis.t.text("workbench.sessions.copied-command") });
      return;
    }
    const retryBtn = target.closest<HTMLElement>("[data-source-retry]");
    if (retryBtn?.dataset.sourceRetry) handlers.onRetry(retryBtn.dataset.sourceRetry);
  });
}

/* ───────── Unfiled view ───────── */

/** Why a session waits here, when that helps the person decide. */
function unfiledNote(attr: Extract<ExternalSessionRow["attribution"], { state: "unfiled" }>): string {
  const uiText = globalThis.t;
  if (attr.left) return uiText("workbench.sessions.unfiled-left-unfiled");
  if (attr.reported) return uiText("workbench.sessions.reported-banner", { project: attr.reported.project.display_name });
  return uiText(attr.candidates.length ? "workbench.sessions.unfiled-ambiguous" : "workbench.sessions.unfiled-no-relation");
}

const SUGGEST_FAILURE_REASONS = {
  material_too_large: "workbench.sessions.ai-suggest-material-too-large",
  material_capacity_full: "common.error.runtime-room-full",
} as const;

export interface UnfiledRenderInput {
  readonly rows: readonly ExternalSessionRow[];
  readonly projects: readonly ProjectSelection[];
  readonly dirtyChoices: ReadonlyMap<string, string>;
  readonly liveSuggestions: ReadonlyMap<string, ExternalSessionSuggestion>;
  readonly selectedKey: string | null;
}

function pendingChoice({ attribution }: ExternalSessionRow) {
  return attribution.state === "unfiled" && !attribution.left ? attribution : null;
}

function chosenProjectId(row: ExternalSessionRow, projects: readonly ProjectSelection[], dirty: ReadonlyMap<string, string>, suggestion: ExternalSessionSuggestion | null): string {
  const manual = dirty.get(row.session_key);
  if (manual !== undefined) return manual;
  if (suggestion?.status === "ready" && suggestion.project) return suggestion.project.project_id;
  if (row.attribution.state === "unfiled") {
    const named = row.attribution.candidates[0] ?? row.attribution.reported?.project;
    if (named) return named.project_id;
  }
  return projects[0]?.project_id ?? "";
}

function renderUnfiledCard(row: ExternalSessionRow, input: UnfiledRenderInput): string {
  const uiText = globalThis.t;
  const pending = pendingChoice(row);
  const suggestion = pending && (input.liveSuggestions.get(row.session_key) ?? pending.suggestion);
  const selectedProject = chosenProjectId(row, input.projects, input.dirtyChoices, suggestion);
  const title = sessionName(row);
  const evidence = suggestion?.status === "ready" && suggestion.evidence.length > 0
    ? `<div class="sessions-unfiled-evidence"><span>${uiText("workbench.sessions.ai-suggestion-evidence")}</span><ul>${suggestion.evidence.map(item => `<li>${escapeHtml(item.text)}</li>`).join("")}</ul></div>`
    : "";
  const alternatives = suggestion?.status === "ready" && suggestion.alternatives.length > 0
    ? `<p class="sessions-unfiled-alternatives">${uiText("workbench.sessions.ai-suggestion-alternatives", { projects: listArg(suggestion.alternatives.map(project => project.display_name)) })}</p>`
    : "";
  const suggestLine = suggestion?.status === "ready" && suggestion.project
    ? `<p class="sessions-unfiled-suggest">${uiText("workbench.sessions.ai-suggested-project", { project: suggestion.project.display_name })} · ${escapeHtml(suggestion.reason)}</p>${evidence}${alternatives}`
    : suggestion?.status === "failed"
      ? `<p class="sessions-unfiled-suggest">${uiText(suggestion.reason_code ? SUGGEST_FAILURE_REASONS[suggestion.reason_code] : "workbench.sessions.ai-suggest-unavailable")}</p>`
      : `<p class="sessions-unfiled-suggest">${row.attribution.state === "unfiled" ? unfiledNote(row.attribution) : ""}</p>`;
  const options = input.projects.map((proj) => `<option value="${escapeHtml(proj.project_id)}"${proj.project_id === selectedProject ? " selected" : ""}>${escapeHtml(proj.display_name)}</option>`).join("");
  const active = input.selectedKey === row.session_key ? " is-selected" : "";
  return `<article class="sessions-unfiled-card" data-unfiled-card="${escapeHtml(row.session_key)}"><button class="sessions-row${active}" type="button" data-session-key="${escapeHtml(row.session_key)}" data-frame-asset-title="${escapeHtml(title)}"><span class="sessions-row-head"><strong class="sessions-row-title">${escapeHtml(title)}</strong>${row.directory ? `<small>${escapeHtml(row.directory)}</small>` : ""}</span>
    <span class="sessions-tool">${sessionMark(row.tool)}<span>${escapeHtml(row.tool.display_name)}</span></span><time title="${escapeHtml(formatActivityTime(row.last_activity_at))}">${escapeHtml(globalThis.format.date(row.last_activity_at, "date"))}</time></button>
    ${pending ? `<details><summary>${uiText("workbench.sessions.why")}</summary>${suggestLine}</details>` : suggestLine}
    <div class="sessions-unfiled-controls"><select class="mw-select" data-unfiled-select="${escapeHtml(row.session_key)}" aria-label="${uiText("workbench.sessions.target-project")}"${input.projects.length === 0 ? " disabled" : ""}>${options}</select>
      ${pending ? `<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-unfiled-keep="${escapeHtml(row.session_key)}">${uiText("workbench.sessions.keep-unfiled")}</button>` : ""}
      <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-unfiled-file="${escapeHtml(row.session_key)}"${!selectedProject ? " disabled" : ""}>${uiText("workbench.sessions.file-to-project")}</button></div></article>`;
}

export function renderUnfiledList(input: UnfiledRenderInput): string {
  const uiText = globalThis.t;
  const note = `<div class="sessions-unfiled-note"><span>${uiText("workbench.sessions.unfiled-payload-note")}</span><span>${uiText("workbench.sessions.unfiled-permit-note")}</span></div>`;
  if (input.rows.length === 0) {
    return `${note}<div class="sessions-empty-card"><strong>${uiText("workbench.sessions.unfiled-empty-title")}</strong><span>${uiText("workbench.sessions.unfiled-empty-body")}</span></div>`;
  }
  return `${note}${input.rows.map((row) => renderUnfiledCard(row, input)).join("")}`;
}

export function pickSuggestBatchKeys(rows: readonly ExternalSessionRow[], live: ReadonlyMap<string, ExternalSessionSuggestion>): string[] {
  const groups = new Set<string>(), keys: string[] = [];
  for (const row of rows) {
    const pending = pendingChoice(row);
    if (!pending || pending.suggestion || live.has(row.session_key)) continue;
    const groupKey = row.directory || `single:${row.session_key}`;
    if (!groups.has(groupKey) && groups.size >= EXTERNAL_SESSION_SUGGEST_MAX_GROUPS) continue;
    groups.add(groupKey);
    keys.push(row.session_key);
    if (keys.length >= EXTERNAL_SESSION_SUGGEST_MAX_SESSIONS) break;
  }
  return keys;
}

/* ───────── Detail pane & attribution dialog ───────── */

export interface DetailViewState {
  readonly row: ExternalSessionRow;
  readonly entries: readonly ExternalSessionEntry[];
  readonly olderCursor: string | null;
  readonly loadingEarlier: boolean;
  readonly query: string;
  readonly hit?: number;
  readonly history: ExternalSessionHistoryOutput | null;
  readonly error: unknown;
  readonly retry?: () => void;
  /** The first entry the person had not seen when they opened it. */
  readonly leftOff?: string | null;
}

function toTranscriptEntry(entry: ExternalSessionEntry): MwTranscriptEntry {
  const uiText = globalThis.t;
  if (entry.role === "note") return { kind: "note", text: entry.text };
  if (entry.role === "tool_step") {
    const result = entry.step?.status === "failed" ? uiText.text("workbench.sessions.step-failed")
      : entry.step?.status === "ok" ? uiText.text("workbench.sessions.step-ok") : undefined;
    return { kind: "step", action: entry.step?.name || uiText.text("workbench.sessions.step-tool"), object: entry.text, result };
  }
  const suffix = entry.truncated ? `\n[${uiText.text("workbench.sessions.entry-truncated")}]` : "";
  return { kind: entry.role === "you" ? "you" : "tool", text: entry.text + suffix, time: formatActivityTime(entry.at) };
}

function renderReturnAction(row: ExternalSessionRow): { button: string; quietLine: string } {
  const uiText = globalThis.t, target = row.return_target;
  if (target?.kind === "command") {
    return {
      button: `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-detail-copy-resume="${escapeHtml(target.label)}">${icon("copy")}<span>${uiText("workbench.sessions.copy-resume-command")}</span></button>`,
      quietLine: `<p class="sessions-resume-cmd"><code>${escapeHtml(target.label)}</code></p>`,
    };
  }
  if (target?.kind === "url" && /^https:\/\//iu.test(target.label)) {
    const label = uiText(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\//iu.test(target.label) ? "workbench.sessions.open-github-pr" : "common.control.open");
    return { button: `<a class="mw-btn mw-btn--secondary mw-btn--sm" href="${escapeHtml(target.label)}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>${label}</span></a>`, quietLine: "" };
  }
  if (row.tool.surface === "cli") return { button: "", quietLine: `<p class="sessions-resume-cmd">${uiText("workbench.sessions.interactive-resume-only")}</p>` };
  return { button: "", quietLine: "" };
}

function renderAttributionBanner(row: ExternalSessionRow): string {
  const uiText = globalThis.t, attr = row.attribution;
  if (attr.state === "unfiled" && attr.reported) {
    return `<div class="sessions-attr-banner"><span>${uiText("workbench.sessions.reported-banner", { project: attr.reported.project.display_name })}</span><div class="sessions-detail-actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-detail-confirm-project="${escapeHtml(attr.reported.project.project_id)}">${uiText("workbench.sessions.confirm-attribution")}</button><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-detail-change-attr>${uiText("workbench.sessions.change-attribution")}</button></div></div>`;
  }
  if (attr.state === "auto" && attr.tool_reported_other) {
    return `<div class="sessions-attr-banner"><span>${uiText("workbench.sessions.tool-reported-other", { current: attr.project.display_name, other: attr.tool_reported_other.project.display_name })}</span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-detail-change-attr>${uiText("workbench.sessions.change-attribution")}</button></div>`;
  }
  if (attr.state === "manual" && attr.later_suggestion?.project) {
    return `<div class="sessions-attr-banner is-later"><span>${uiText("workbench.sessions.later-suggestion", { project: attr.later_suggestion.project.display_name })}</span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-detail-change-attr>${uiText("workbench.sessions.change-attribution")}</button></div>`;
  }
  return "";
}

function attributionLabel(row: ExternalSessionRow): string {
  const attr = row.attribution;
  if (attr.state !== "unfiled") return attr.project.display_name;
  return globalThis.t.text("workbench.sessions.view-unfiled");
}

// Use the reader's exact UTF-16 offsets, including matches that straddle two physical parts.
function prepareTranscript(container: HTMLElement, state: DetailViewState) {
  const matches = new Map<string, { ranges: [number, number][]; offset: number }>();
  let count = 0;
  for (const match of state.history?.matches ?? []) {
    matches.set(match.position, { ranges: match.ranges, offset: count });
    count += match.ranges.length;
  }
  const log = container.querySelector<HTMLOListElement>(".mw-transcript__log")!;
  [...log.children].forEach((node, i) => {
    const entry = state.entries[i]!;
    const step = node.querySelector<HTMLElement>(".mw-step__what");
    const content = node.querySelector<HTMLElement>(".mw-turn__text, code") ?? node;
    const match = matches.get(entry.position);
    if (match) {
      const text = content.textContent ?? "";
      content.replaceChildren();
      let last = 0;
      match.ranges.forEach(([start, end], index) => {
        const mark = document.createElement("mark");
        mark.className = "mw-transcript__hit";
        mark.textContent = text.slice(start, end);
        if (match.offset + index === (state.hit ?? 0)) mark.setAttribute("aria-current", "true");
        content.append(text.slice(last, start), mark);
        last = end;
      });
      content.append(text.slice(last));
    }
    if (step) {
      const fold = document.createElement("details");
      const summary = document.createElement("summary");
      summary.append(step.querySelector("b")!);
      const result = node.querySelector(".mw-step__result");
      if (result) summary.append(" ", result);
      fold.append(summary, content);
      fold.open = !!content.querySelector("mark[aria-current]");
      node.replaceChildren(fold);
    }
    if (entry.position === state.leftOff && (i > 0 || state.olderCursor)) {
      (node as HTMLElement).dataset.leftOff = "";
      node.insertAdjacentHTML("afterbegin", `<p class="sessions-left-off">${globalThis.t("workbench.sessions.follow.left-off")}</p>`);
    }
    node.querySelector('[data-kind="ai"]')?.remove();
    if (entry.role !== "you") node.querySelector(".mw-turn__head")?.insertAdjacentHTML("afterbegin", sessionMark(state.row.tool));
  });
  if (state.query) {
    container.querySelector<HTMLInputElement>("[data-detail-query]")?.focus({ preventScroll: true });
    const mark = log.querySelector("mark[aria-current]");
    if (mark) {
      const offset = mark.getBoundingClientRect().top - container.getBoundingClientRect().top;
      container.scrollTop += offset - container.clientHeight / 2;
    }
  }
}

export function renderDetailPane(container: HTMLElement, state: DetailViewState | null, index: number, count: number, loading = false): void {
  const uiText = globalThis.t;
  if (!state) {
    container.hidden = !loading;
    container.removeAttribute("data-assistant-context");
    container.innerHTML = loading
      ? `<header class="sessions-detail-head"><button class="mw-btn mw-btn--ghost mw-btn--sm sessions-mobile-back" type="button" data-sessions-back>${icon("chevron-left")}<span>${uiText("workbench.sessions.back-to-list")}</span></button></header><div class="sessions-detail-empty" role="status">${uiText("workbench.sessions.source-reading")}</div>`
      : "";
    return;
  }
  container.hidden = false;
  const { row } = state;
  const title = sessionName(row);
  container.setAttribute("data-assistant-context", JSON.stringify({
    surface: SESSIONS_SURFACE,
    object: { kind: "external_session", id: row.session_key, title },
  }));
  const ret = renderReturnAction(row), readable = supportsHistory(row);
  const stoppedBanner = state.history?.read_state === "partial" && state.history.stopped
    ? `<div class="mw-alert" data-tone="warning"><span>${state.history.stopped.code === "sessions.file_too_large"
      ? uiText("workbench.sessions.partial-file-too-large", { limit: EXTERNAL_SESSION_FILE_MAX_BYTES / (1024 * 1024) }) : uiText("workbench.sessions.partial-read")}</span>${
      state.history.stopped.retryable ? `<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-detail-retry>${uiText("common.control.retry")}</button>` : ""
    }</div>`
    : "";
  const retry = readable && !stepOf(state.error)
    ? `<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-detail-retry>${uiText("common.control.retry")}</button>` : "";
  const body = state.error
    ? `<div class="mw-alert" data-tone="danger"><span data-session-failure></span>${retry}</div>`
    : renderTranscript({
      label: title,
      you: { name: uiText.text("workbench.sessions.who-you"), mark: uiText.text("workbench.sessions.who-you-mark"), label: uiText.text("workbench.sessions.who-you") },
      tool: { name: row.tool.display_name, mark: row.tool.display_name.slice(0, 1).toUpperCase(), label: row.tool.display_name },
      entries: state.entries.map(toTranscriptEntry),
      earlier: state.olderCursor
        ? { label: uiText.text("workbench.sessions.load-earlier"), loading: state.loadingEarlier, attrs: { "data-detail-load-earlier": true } }
        : undefined,
    });
  const attr = row.attribution;
  const canOrganize = readable && attr.state !== "unfiled" && attr.project.project_id === currentProjectId();
  const iconButton = (action: string, glyph: Parameters<typeof icon>[0], name: string, disabled = false) =>
    `<button type="button" data-detail-${action} aria-label="${name}" title="${name}"${disabled ? " disabled" : ""}>${icon(glyph)}</button>`;
  const previous = uiText("workbench.sessions.prev-session"), next = uiText("workbench.sessions.next-session");
  const total = state.history?.matches.reduce((n, m) => n + m.ranges.length, 0) ?? 0;
  const incomplete = state.history?.search?.scanned_all === false;
  container.innerHTML = `<div class="sessions-axis"><header class="sessions-detail-head">
    <div class="sessions-detail-bar"><div class="sessions-detail-top"><button type="button" data-sessions-back aria-label="${uiText("workbench.sessions.back-to-list")}">${icon("chevron-left")}<span>${uiText("workbench.sessions.navigation-name")}</span></button>
      ${index < 0 ? "" : `${iconButton("prev", "chevron-left", previous, !index)}<span>${index + 1} / ${count}</span>${iconButton("next", "chevron-right", next, index + 1 >= count)}`}
      <div class="sessions-control" data-session-bar></div>
      ${readable ? iconButton("find", "search", uiText("workbench.sessions.search-in-session")) : ""}
      <details class="sessions-menu"><summary aria-label="${uiText("workbench.sessions.more")}">${icon("more")}</summary><div>
        <button type="button" data-session-board disabled>${icon("board")}<span><span data-board-label>${uiText("workbench.sessions.board.start")}</span><small></small></span></button>
        ${row.news ? `<button type="button" data-session-skip>${icon(row.news.skipped ? "eye" : "eye-off")}${uiText(row.news.skipped ? "workbench.sessions.follow.unskip" : "workbench.sessions.follow.skip")}</button>` : ""}
        ${canOrganize ? `<button type="button" data-session-organize>${icon("note")}${uiText("workbench.sessions.organize-one")}</button>` : ""}
        <button type="button" data-detail-origin>${icon("external")}${uiText("workbench.sessions.origin")}</button>
        <button type="button" data-detail-change-attr>${icon("folder")}${uiText("workbench.sessions.change-attribution")}</button>
        <button type="button" data-sessions-open-scope="tools">${icon("settings")}${uiText("workbench.sessions.read-scope")}</button>
      </div></details>
    </div>
    ${!readable ? "" : `<div class="sessions-detail-search"${state.query ? "" : " hidden"}>
      <input class="mw-input" type="search" data-detail-query value="${escapeHtml(state.query)}" placeholder="${uiText("workbench.sessions.search-in-session")}" aria-label="${uiText("workbench.sessions.search-in-session")}" autocomplete="off">
      <output>${state.query ? `${total ? (state.hit ?? 0) + 1 : 0}/${total}${incomplete ? "+" : ""}` : ""}</output>
      ${iconButton("search-run", "search", uiText("workbench.sessions.search-btn"))}
      ${iconButton("hit-prev", "chevron-up", uiText("workbench.sessions.prev-hit"), !total)}
      ${iconButton("hit-next", "chevron-down", uiText("workbench.sessions.next-hit"), !total)}
      ${iconButton("dismiss", "x", uiText("common.control.close"))}
    </div>`}</div>
    <h2 class="sessions-detail-title">${escapeHtml(title)}</h2>
    <div class="sessions-detail-meta"><button type="button" data-detail-origin>${sessionMark(row.tool)}${escapeHtml(row.tool.display_name)}</button> ·
      <button type="button" data-detail-change-attr>${escapeHtml(attributionLabel(row))}${icon("chevron-down")}</button>
      <span>· <time>${escapeHtml(formatActivityTime(row.last_activity_at))}</time></span> <span data-session-read-only hidden title="${uiText("workbench.sessions.readonly-notice")}">· ${icon("lock")}${uiText("workbench.sessions.read-only")}</span>${row.news ? `<span>· ${row.news.skipped ? uiText("workbench.sessions.follow.skipped") : row.news.checked_at ? uiText("workbench.sessions.follow.checked", { time: lookedAt(row.news.checked_at) }) : uiText("workbench.sessions.follow.checking")}</span>` : ""}
    </div>
    <div class="sessions-origin" hidden tabindex="-1">${row.directory ? `<code>${escapeHtml(row.directory)}</code>` : ""}
      ${ret.quietLine}${ret.button || (ret.quietLine ? "" : uiText("workbench.sessions.no-return"))}</div>
    ${renderAttributionBanner(row)}</header>
    <div class="sessions-detail-scroll">${stoppedBanner}${row.news?.lost_at ? `<p class="sessions-tail-note">${uiText("workbench.sessions.follow.lost", { time: lookedAt(row.news.lost_at) })}</p>` : ""}${body}<div class="sessions-tail" data-session-tail aria-live="polite"></div><div class="sessions-asks" data-session-asks></div></div>
    <footer class="sessions-reader-footer"><button type="button" data-detail-origin>${icon("external")}${uiText("workbench.sessions.origin")}</button>
      ${state.error ? "" : `<button type="button" data-detail-cite>${icon("note")}${uiText("workbench.sessions.cite")}</button>`}</footer>
  </div>`;
  if (!state.error) prepareTranscript(container, state);
  if (state.error) {
    const note = container.querySelector<HTMLElement>("[data-session-failure]")!;
    molisWorkRequest.show(note, state.error, uiText.text("workbench.sessions.read-failed"), readable ? { retry: state.retry } : undefined);
  }
}

export function ensureAttributionDialog(): HTMLDialogElement {
  const existing = document.querySelector<HTMLDialogElement>("[data-sessions-attribution-dialog]");
  if (existing) return existing;
  const uiText = globalThis.t;
  document.body.insertAdjacentHTML("beforeend", `<dialog class="mw-dialog mw-dialog--form sessions-attribution-dialog" data-sessions-attribution-dialog aria-labelledby="sessions-attr-title"><form class="mw-form mw-dialog__shell" method="dialog" data-sessions-attr-form><header class="mw-form__header"><h2 id="sessions-attr-title">${uiText("workbench.sessions.change-attribution")}</h2></header><section class="mw-form__body"><p class="sessions-scope-hint" data-sessions-attr-session></p><label>${uiText("workbench.sessions.target-project")}<select class="mw-select" data-sessions-attr-select></select></label><p class="sessions-scope-hint">${uiText("workbench.sessions.change-attribution-tool-note")}</p><p class="sessions-scope-hint" data-sessions-attr-error role="alert" hidden></p></section><footer class="mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-sessions-attr-cancel>${uiText("common.control.cancel")}</button><button class="mw-btn mw-btn--primary" type="submit" data-sessions-attr-submit>${uiText("workbench.sessions.save-attribution")}</button></footer></form></dialog>`);
  return document.querySelector<HTMLDialogElement>("[data-sessions-attribution-dialog]")!;
}

export function populateAttributionDialog(dialog: HTMLDialogElement, row: ExternalSessionRow, projects: readonly ProjectSelection[]): void {
  const uiText = globalThis.t;
  const info = dialog.querySelector<HTMLElement>("[data-sessions-attr-session]");
  const select = dialog.querySelector<HTMLSelectElement>("[data-sessions-attr-select]");
  const err = dialog.querySelector<HTMLElement>("[data-sessions-attr-error]");
  if (info) info.textContent = sessionName(row);
  if (err) { err.hidden = true; err.textContent = ""; }
  if (!select) return;
  const currentId = row.attribution.state === "unfiled" ? "__unfiled__" : row.attribution.project.project_id;
  select.innerHTML = [
    ...projects.map((proj) => `<option value="${escapeHtml(proj.project_id)}"${proj.project_id === currentId ? " selected" : ""}>${escapeHtml(proj.display_name)}</option>`),
    `<option value="__unfiled__"${currentId === "__unfiled__" ? " selected" : ""}>${uiText("workbench.sessions.leave-unfiled-option")}</option>`,
    row.attribution_revision > 0 ? `<option value="__undo__">${uiText("workbench.sessions.undo-attribution")}</option>` : "",
    `<option value="__clear__">${uiText("workbench.sessions.reset-auto-option")}</option>`,
  ].join("");
}
