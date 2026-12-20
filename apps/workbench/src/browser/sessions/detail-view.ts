import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderTranscript, type MwTranscriptEntry } from "@molis-ai/molis-work-design-system/session-sources";
import type { ProjectSelection } from "@molis-ai/molis-work-contracts/modules/projects";
import { EXTERNAL_SESSION_FILE_MAX_BYTES, type ExternalSessionEntry, type ExternalSessionHistoryOutput, type ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { sessionMark } from "./list-view.js";
import { currentProjectId, formatActivityTime } from "./api.js";

const uiText = globalThis.t;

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
}

function toTranscriptEntry(entry: ExternalSessionEntry): MwTranscriptEntry {
  if (entry.role === "note") return { kind: "note", text: entry.text };
  if (entry.role === "tool_step") {
    const result = entry.step?.status === "failed"
      ? uiText.text("workbench.sessions.step-failed")
      : entry.step?.status === "ok"
        ? uiText.text("workbench.sessions.step-ok")
        : undefined;
    return { kind: "step", action: entry.step?.name || uiText.text("workbench.sessions.step-tool"), object: entry.text, result };
  }
  const suffix = entry.truncated ? `\n[${uiText.text("workbench.sessions.entry-truncated")}]` : "";
  return {
    kind: entry.role === "you" ? "you" : "tool",
    text: entry.text + suffix,
    time: formatActivityTime(entry.at),
  };
}

function renderReturnAction(row: ExternalSessionRow): { button: string; quietLine: string } {
  const target = row.return_target;
  if (target?.kind === "command") {
    return {
      button: `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-detail-copy-resume="${escapeHtml(target.label)}">${icon("copy")}<span>${uiText("workbench.sessions.copy-resume-command")}</span></button>`,
      quietLine: `<p class="sessions-resume-cmd"><code>${escapeHtml(target.label)}</code></p>`,
    };
  }
  if (target?.kind === "url" && /^https:\/\//iu.test(target.label)) {
    const label = uiText(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\//iu.test(target.label)
      ? "workbench.sessions.open-github-pr"
      : "common.control.open");
    return {
      button: `<a class="mw-btn mw-btn--secondary mw-btn--sm" href="${escapeHtml(target.label)}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>${label}</span></a>`,
      quietLine: "",
    };
  }
  if (row.tool.surface === "cli") {
    return { button: "", quietLine: `<p class="sessions-resume-cmd">${uiText("workbench.sessions.interactive-resume-only")}</p>` };
  }
  return { button: "", quietLine: "" };
}

function renderAttributionBanner(row: ExternalSessionRow): string {
  const attr = row.attribution;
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
  return uiText.text("workbench.sessions.view-unfiled");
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
    node.querySelector('[data-kind="ai"]')?.remove();
    if (entry.role !== "you") node.querySelector(".mw-turn__head")?.insertAdjacentHTML("afterbegin", sessionMark(state.row.tool.entry_id));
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

export function renderDetailPane(container: HTMLElement, state: DetailViewState | null, rows: readonly ExternalSessionRow[] = [], loading = false): void {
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
  const title = row.title?.trim() || row.tool.display_name;
  container.setAttribute("data-assistant-context", JSON.stringify({
    surface: "sessions",
    object: { kind: "external_session", id: row.session_key, title },
  }));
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
      earlier: state.olderCursor
        ? { label: uiText.text("workbench.sessions.load-earlier"), loading: state.loadingEarlier, attrs: { "data-detail-load-earlier": true } }
        : undefined,
    });
  const attr = row.attribution;
  const canOrganize = (attr.state === "confirmed" || attr.state === "automatic") && attr.project.project_id === currentProjectId();
  const index = rows.findIndex(s => s.session_key === row.session_key);
  const iconButton = (action: string, glyph: Parameters<typeof icon>[0], name: string, disabled = false) =>
    `<button type="button" data-detail-${action} aria-label="${name}" title="${name}"${disabled ? " disabled" : ""}>${icon(glyph)}</button>`;
  const previous = uiText("workbench.sessions.prev-session"), next = uiText("workbench.sessions.next-session");
  const total = state.history?.matches.reduce((n, m) => n + m.ranges.length, 0) ?? 0;
  const incomplete = state.history?.search?.scanned_all === false;
  container.innerHTML = `<div class="sessions-axis"><header class="sessions-detail-head">
    <div class="sessions-detail-top"><button type="button" data-sessions-back aria-label="${uiText("workbench.sessions.back-to-list")}">${icon("chevron-left")}<span>${uiText("workbench.sessions.navigation-name")}</span></button>
      ${index < 0 ? "" : `${iconButton("prev", "chevron-left", previous, !index)}<span>${index + 1} / ${rows.length}</span>${iconButton("next", "chevron-right", next, index === rows.length - 1)}`}
      ${iconButton("find", "search", uiText("workbench.sessions.search-in-session"))}
      <details class="sessions-menu"><summary aria-label="${uiText("workbench.sessions.more")}">${icon("more")}</summary><div>
        ${canOrganize ? `<button type="button" data-session-organize>${icon("note")}${uiText("workbench.sessions.organize-one")}</button>` : ""}
        <button type="button" data-detail-origin>${uiText("workbench.sessions.origin")}</button>
        <button type="button" data-detail-change-attr>${uiText("workbench.sessions.change-attribution")}</button>
        <button type="button" data-sessions-open-scope="tools">${uiText("workbench.sessions.read-scope")}</button>
      </div></details>
    </div>
    <div class="sessions-detail-search"${state.query ? "" : " hidden"}>
      <input class="mw-input" type="search" data-detail-query value="${escapeHtml(state.query)}" placeholder="${uiText("workbench.sessions.search-in-session")}" aria-label="${uiText("workbench.sessions.search-in-session")}" autocomplete="off">
      <output>${state.query ? `${total ? (state.hit ?? 0) + 1 : 0}/${total}${incomplete ? "+" : ""}` : ""}</output>
      ${iconButton("search-run", "search", uiText("workbench.sessions.search-btn"))}
      ${iconButton("hit-prev", "chevron-up", uiText("workbench.sessions.prev-hit"), !total)}
      ${iconButton("hit-next", "chevron-down", uiText("workbench.sessions.next-hit"), !total)}
      ${iconButton("dismiss", "x", uiText("common.control.close"))}
    </div>
    <h2 class="sessions-detail-title">${escapeHtml(title)}</h2>
    <div class="sessions-detail-meta"><button type="button" data-detail-origin>${sessionMark(row.tool.entry_id)}${escapeHtml(row.tool.display_name)}</button> ·
      <button type="button" data-detail-change-attr>${escapeHtml(attributionLabel(row))}${icon("chevron-down")}</button> ·
      <time>${escapeHtml(formatActivityTime(row.last_activity_at))}</time> · <span title="${uiText("workbench.sessions.readonly-notice")}">${icon("lock")}${uiText("workbench.sessions.read-only")}</span>
    </div>
    <div class="sessions-origin" hidden tabindex="-1">${row.directory ? `<code>${escapeHtml(row.directory)}</code>` : ""}
      ${ret.quietLine}${ret.button || (ret.quietLine ? "" : uiText("workbench.sessions.no-return"))}</div>
    ${renderAttributionBanner(row)}</header>
    <div class="sessions-detail-scroll">${stoppedBanner}${body}</div>
    <footer class="sessions-reader-footer"><button type="button" data-detail-origin>${icon("external")}${uiText("workbench.sessions.origin")}</button>
      ${state.error ? "" : `<button type="button" data-detail-cite>${icon("note")}${uiText("workbench.sessions.cite")}</button>`}</footer>
  </div>`;
  if (!state.error) prepareTranscript(container, state);
  if (state.error) {
    const note = container.querySelector<HTMLElement>("[data-session-failure]")!;
    note.parentElement!.querySelector<HTMLButtonElement>("[data-detail-retry]")!.hidden = Boolean(stepOf(state.error));
    molisWorkRequest.show(note, state.error, uiText.text("workbench.sessions.read-failed"), { retry: state.retry });
  }
}

export function ensureAttributionDialog(): HTMLDialogElement {
  const existing = document.querySelector<HTMLDialogElement>("[data-sessions-attribution-dialog]");
  if (existing) return existing;
  document.body.insertAdjacentHTML("beforeend", `<dialog class="mw-dialog mw-dialog--form sessions-attribution-dialog" data-sessions-attribution-dialog aria-labelledby="sessions-attr-title"><form class="mw-form mw-dialog__shell" method="dialog" data-sessions-attr-form><header class="mw-form__header"><h2 id="sessions-attr-title">${uiText("workbench.sessions.change-attribution")}</h2></header><section class="mw-form__body"><p class="sessions-scope-hint" data-sessions-attr-session></p><label>${uiText("workbench.sessions.target-project")}<select class="mw-select" data-sessions-attr-select></select></label><p class="sessions-scope-hint">${uiText("workbench.sessions.change-attribution-tool-note")}</p><p class="sessions-scope-hint" data-sessions-attr-error role="alert" hidden></p></section><footer class="mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-sessions-attr-cancel>${uiText("common.control.cancel")}</button><button class="mw-btn mw-btn--primary" type="submit" data-sessions-attr-submit>${uiText("workbench.sessions.save-attribution")}</button></footer></form></dialog>`);
  return document.querySelector<HTMLDialogElement>("[data-sessions-attribution-dialog]")!;
}

export function populateAttributionDialog(
  dialog: HTMLDialogElement,
  row: ExternalSessionRow,
  projects: readonly ProjectSelection[],
): void {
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
