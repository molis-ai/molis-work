import type { ProjectSelection } from "@molis-ai/molis-work-contracts/modules/projects";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  EXTERNAL_SESSION_FILE_MAX_BYTES,
  EXTERNAL_SESSION_SUGGEST_MAX_GROUPS,
  EXTERNAL_SESSION_SUGGEST_MAX_SESSIONS,
  type ExternalSessionAttributionInput,
  type ExternalSessionAttributionSuggestInput,
  type ExternalSessionAttributionSuggestOutput,
  type ExternalSessionDiscoveryRunInput,
  type ExternalSessionDiscoveryRunOutput,
  type ExternalSessionEntry,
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
} from "@molis-ai/molis-work-contracts/services/sessions";
import { renderTranscript, type MwTranscriptEntry } from "@molis-ai/molis-work-design-system/session-sources";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml, icon, listArg, renderBadge, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";

/* ───────── API & formatting ───────── */

export interface SessionToolMeta {
  readonly id: string;
  readonly display_name: string;
  readonly vendor: string;
  readonly surface: "cli" | "ide" | "desktop" | "cloud";
  readonly region: "global" | "cn" | "unspecified";
  readonly group: "connected" | "export_only" | "unsupported";
  readonly unsupported_kind: "not_open" | "pending" | null;
  readonly gap: string | null;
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
const post = <T>(path: string, body: unknown, proj?: string, signal?: AbortSignal): Promise<T> =>
  req()(endpoint(path, proj), { method: "POST", body, signal }) as Promise<T>;

export const sessionsApi = {
  list: (input: ExternalSessionListInput, signal?: AbortSignal) => post<PersonSessionListOutput>("/api/sessions/list", input, undefined, signal),
  history: (input: ExternalSessionHistoryInput) => post<PersonSessionHistoryOutput>("/api/sessions/history", input),
  scopeRead: (includeCounts = true) =>
    req()(endpoint(`/api/sessions/scope${includeCounts ? "" : "?counts=0"}`), { method: "GET" }) as Promise<SessionScopeWithMeta>,
  scopeSet: (input: ExternalSessionScopeSetInput) => post<SessionScopeWithMeta>("/api/sessions/scope", input),
  projectAiReadSet: (projectId: string, input: ExternalSessionProjectAiReadSetInput) =>
    post<ExternalSessionProjectAiRead>("/api/sessions/project-ai-read", input, projectId && projectId !== currentProjectId() ? projectId : undefined),
  discoveryRun: (input: ExternalSessionDiscoveryRunInput = {}) => post<ExternalSessionDiscoveryRunOutput>("/api/sessions/discovery", input),
  attributionSet: (input: ExternalSessionAttributionInput) => post<ExternalSessionRow>("/api/sessions/attribution", input),
  attributionSuggest: (input: ExternalSessionAttributionSuggestInput) => post<ExternalSessionAttributionSuggestOutput>("/api/sessions/suggest", input),
  toolSearch: (input: ExternalSessionToolSearchInput, signal?: AbortSignal) => post<ExternalSessionToolSearchOutput>("/api/sessions/tool-search", input, undefined, signal),
};

export function formatActivityTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return globalThis.format.date(iso, "datetime");
}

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

function renderSourceRow(source: ExternalSessionSource): string {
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

export function bindSourcesEvents(container: HTMLDialogElement, handlers: { onRetry: (entryId: string) => void }): void {
  container.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest("[data-sources-close], [data-sessions-open-scope]")) container.close();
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

const UNFILED_REASONS = {
  no_relation: "workbench.sessions.unfiled-no-relation", tool_linked: "workbench.sessions.unfiled-tool-linked",
  ambiguous: "workbench.sessions.unfiled-ambiguous", relation_gone: "workbench.sessions.unfiled-relation-gone",
  project_gone: "workbench.sessions.unfiled-project-gone", left_unfiled: "workbench.sessions.unfiled-left-unfiled",
} as const;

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

function suggestionFor(row: ExternalSessionRow, live: ReadonlyMap<string, ExternalSessionSuggestion>): ExternalSessionSuggestion | null {
  return live.get(row.session_key) ?? (row.attribution.state === "unfiled" ? row.attribution.suggestion : null);
}

function chosenProjectId(row: ExternalSessionRow, projects: readonly ProjectSelection[], dirty: ReadonlyMap<string, string>, suggestion: ExternalSessionSuggestion | null): string {
  const manual = dirty.get(row.session_key);
  if (manual !== undefined) return manual;
  if (suggestion?.status === "ready" && suggestion.project) return suggestion.project.project_id;
  if (row.attribution.state === "unfiled" && row.attribution.candidates[0]) return row.attribution.candidates[0].project_id;
  return projects[0]?.project_id ?? "";
}

function renderUnfiledCard(row: ExternalSessionRow, input: UnfiledRenderInput): string {
  const uiText = globalThis.t;
  const suggestion = suggestionFor(row, input.liveSuggestions);
  const selectedProject = chosenProjectId(row, input.projects, input.dirtyChoices, suggestion);
  const suggestedId = suggestion?.status === "ready" ? suggestion.project?.project_id ?? "" : "";
  const title = row.title?.trim() || row.tool.display_name;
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
      : `<p class="sessions-unfiled-suggest">${row.attribution.state === "unfiled" ? uiText(UNFILED_REASONS[row.attribution.reason]) : uiText("workbench.sessions.unfiled-no-relation")}</p>`;
  const options = input.projects.map((proj) => `<option value="${escapeHtml(proj.project_id)}"${proj.project_id === selectedProject ? " selected" : ""}>${escapeHtml(proj.display_name)}</option>`).join("");
  const active = input.selectedKey === row.session_key ? " is-selected" : "";
  return `<article class="sessions-unfiled-card" data-unfiled-card="${escapeHtml(row.session_key)}" data-suggested-project="${escapeHtml(suggestedId)}"><button class="sessions-row${active}" type="button" data-session-key="${escapeHtml(row.session_key)}" data-frame-asset-title="${escapeHtml(title)}"><span class="sessions-row-head"><span class="sessions-row-title">${escapeHtml(title)}</span><time class="sessions-row-time">${escapeHtml(formatActivityTime(row.last_activity_at))}</time></span><span class="sessions-row-meta"><span>${escapeHtml(row.tool.display_name)}</span>${row.directory ? `<span class="sessions-row-dir">${escapeHtml(row.directory)}</span>` : ""}</span></button>${suggestLine}<div class="sessions-unfiled-controls"><select class="mw-select" data-unfiled-select="${escapeHtml(row.session_key)}" aria-label="${uiText("workbench.sessions.target-project")}"${input.projects.length === 0 ? " disabled" : ""}>${options}</select><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-unfiled-file="${escapeHtml(row.session_key)}"${!selectedProject ? " disabled" : ""}>${uiText("workbench.sessions.file-to-project")}</button><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-unfiled-keep="${escapeHtml(row.session_key)}">${uiText("workbench.sessions.keep-unfiled")}</button></div></article>`;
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
    if (row.attribution.state !== "unfiled" || row.attribution.suggestion || live.has(row.session_key)) continue;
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
  readonly history: ExternalSessionHistoryOutput | null;
  readonly error: unknown;
  readonly retry?: () => void;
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
  if (attr.state === "reported") {
    return `<div class="sessions-attr-banner"><span>${uiText("workbench.sessions.reported-banner", { project: attr.project.display_name })}</span><div class="sessions-detail-actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-detail-confirm-project="${escapeHtml(attr.project.project_id)}">${uiText("workbench.sessions.confirm-attribution")}</button><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-detail-change-attr>${uiText("workbench.sessions.change-attribution")}</button></div></div>`;
  }
  if (attr.state === "automatic" && attr.tool_reported_other) {
    return `<div class="sessions-attr-banner"><span>${uiText("workbench.sessions.tool-reported-other", { current: attr.project.display_name, other: attr.tool_reported_other.project.display_name })}</span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-detail-change-attr>${uiText("workbench.sessions.change-attribution")}</button></div>`;
  }
  if (attr.state === "confirmed" && attr.later_suggestion?.project) {
    return `<div class="sessions-attr-banner is-later"><span>${uiText("workbench.sessions.later-suggestion", { project: attr.later_suggestion.project.display_name })}</span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-detail-change-attr>${uiText("workbench.sessions.change-attribution")}</button></div>`;
  }
  return "";
}

function attributionLabel(row: ExternalSessionRow): string {
  const attr = row.attribution;
  if (attr.state === "confirmed" || attr.state === "automatic" || attr.state === "reported") return attr.project.display_name;
  return globalThis.t.text("workbench.sessions.view-unfiled");
}

export function renderDetailPane(container: HTMLElement, emptyEl: HTMLElement, state: DetailViewState | null, loading = false): void {
  const uiText = globalThis.t;
  if (!state) {
    container.hidden = !loading;
    container.removeAttribute("data-assistant-context");
    container.innerHTML = loading
      ? `<header class="sessions-detail-head"><button class="mw-btn mw-btn--ghost mw-btn--sm sessions-mobile-back" type="button" data-sessions-back>${icon("chevron-left")}<span>${uiText("workbench.sessions.back-to-list")}</span></button></header><div class="sessions-detail-empty" role="status">${uiText("workbench.sessions.source-reading")}</div>`
      : "";
    emptyEl.hidden = loading;
    return;
  }
  emptyEl.hidden = true;
  container.hidden = false;
  const { row } = state, title = row.title?.trim() || row.tool.display_name;
  container.setAttribute("data-assistant-context", JSON.stringify({ surface: "sessions", object: { kind: "external_session", id: row.session_key, title } }));
  const ret = renderReturnAction(row);
  const stoppedBanner = state.history?.read_state === "partial" && state.history.stopped
    ? `<div class="mw-alert" data-tone="warning"><span>${state.history.stopped.code === "sessions.file_too_large"
      ? uiText("workbench.sessions.partial-file-too-large", { limit: EXTERNAL_SESSION_FILE_MAX_BYTES / (1024 * 1024) }) : uiText("workbench.sessions.partial-read")}</span>${
      state.history.stopped.retryable ? `<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-detail-retry>${uiText("common.control.retry")}</button>` : ""
    }</div>`
    : "";
  const body = state.error
    ? `<div class="mw-alert" data-tone="danger"><span data-session-failure></span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-detail-retry>${uiText("common.control.retry")}</button></div>`
    : renderTranscript({
      label: title,
      you: { name: uiText.text("workbench.sessions.who-you"), mark: uiText.text("workbench.sessions.who-you-mark"), label: uiText.text("workbench.sessions.who-you") },
      tool: { name: row.tool.display_name, mark: row.tool.display_name.slice(0, 1).toUpperCase(), label: row.tool.display_name },
      entries: state.entries.map(toTranscriptEntry),
      highlight: state.query || undefined,
      earlier: state.olderCursor ? { label: uiText.text("workbench.sessions.load-earlier"), loading: state.loadingEarlier, attrs: { "data-detail-load-earlier": true } } : undefined,
    });
  container.innerHTML = `<header class="sessions-detail-head"><div class="sessions-detail-top"><div class="sessions-detail-actions"><button class="mw-btn mw-btn--ghost mw-btn--sm sessions-mobile-back" type="button" data-sessions-back>${icon("chevron-left")}<span>${uiText("workbench.sessions.back-to-list")}</span></button><h2 class="sessions-detail-title">${escapeHtml(title)}</h2></div><div class="sessions-detail-actions">${ret.button}<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-detail-change-attr>${uiText("workbench.sessions.change-attribution")}</button></div></div><div class="sessions-detail-meta">${renderBadge({ label: row.tool.display_name })}${renderBadge({ label: attributionLabel(row) })}${row.directory ? `<code>${escapeHtml(row.directory)}</code>` : ""}<time>${escapeHtml(formatActivityTime(row.last_activity_at))}</time></div><div class="sessions-readonly-bar"><span>${icon("eye-off")} ${uiText("workbench.sessions.readonly-notice")}</span>${ret.quietLine}</div>${renderAttributionBanner(row)}<div class="sessions-detail-search"><label class="mw-input-group">${icon("search")}<input class="mw-input" type="search" data-detail-query value="${escapeHtml(state.query)}" placeholder="${uiText("workbench.sessions.search-in-session")}" aria-label="${uiText("workbench.sessions.search-in-session")}" autocomplete="off"></label><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-detail-search-run>${uiText("workbench.sessions.search-btn")}</button></div></header><div class="sessions-detail-scroll">${stoppedBanner}${body}</div>`;
  if (state.error) {
    const note = container.querySelector<HTMLElement>("[data-session-failure]")!;
    note.parentElement!.querySelector<HTMLButtonElement>("[data-detail-retry]")!.hidden = Boolean(stepOf(state.error));
    molisWorkRequest.show(note, state.error, uiText.text("workbench.sessions.read-failed"), { retry: state.retry });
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
  if (info) info.textContent = row.title?.trim() || row.tool.display_name;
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
