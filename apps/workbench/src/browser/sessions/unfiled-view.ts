import { listArg, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ProjectSelection } from "@molis-ai/molis-work-contracts/modules/projects";
import { EXTERNAL_SESSION_SUGGEST_MAX_GROUPS, EXTERNAL_SESSION_SUGGEST_MAX_SESSIONS, type ExternalSessionRow, type ExternalSessionSuggestion } from "@molis-ai/molis-work-contracts/services/sessions";
import { sessionMark } from "./list-view.js";
import { formatActivityTime } from "./api.js";

const uiText = globalThis.t;

const UNFILED_REASONS = {
  no_relation: "workbench.sessions.unfiled-no-relation",
  tool_linked: "workbench.sessions.unfiled-tool-linked",
  ambiguous: "workbench.sessions.unfiled-ambiguous",
  relation_gone: "workbench.sessions.unfiled-relation-gone",
  project_gone: "workbench.sessions.unfiled-project-gone",
  left_unfiled: "workbench.sessions.unfiled-left-unfiled",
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
  const fromLive = live.get(row.session_key);
  if (fromLive) return fromLive;
  return row.attribution.state === "unfiled" ? row.attribution.suggestion : null;
}

function chosenProjectId(
  row: ExternalSessionRow,
  projects: readonly ProjectSelection[],
  dirty: ReadonlyMap<string, string>,
  suggestion: ExternalSessionSuggestion | null,
): string {
  const manual = dirty.get(row.session_key);
  if (manual !== undefined) return manual;
  if (suggestion?.status === "ready" && suggestion.project) return suggestion.project.project_id;
  if (row.attribution.state === "unfiled" && row.attribution.candidates[0]) return row.attribution.candidates[0].project_id;
  return projects[0]?.project_id ?? "";
}

function renderUnfiledCard(row: ExternalSessionRow, input: UnfiledRenderInput): string {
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
  const options = input.projects.map((proj) =>
    `<option value="${escapeHtml(proj.project_id)}"${proj.project_id === selectedProject ? " selected" : ""}>${escapeHtml(proj.display_name)}</option>`).join("");
  const active = input.selectedKey === row.session_key ? " is-selected" : "";
  return `<article class="sessions-unfiled-card" data-unfiled-card="${escapeHtml(row.session_key)}" data-suggested-project="${escapeHtml(suggestedId)}"><button class="sessions-row${active}" type="button" data-session-key="${escapeHtml(row.session_key)}" data-frame-asset-title="${escapeHtml(title)}"><span class="sessions-row-head"><strong class="sessions-row-title">${escapeHtml(title)}</strong>${row.directory ? `<small>${escapeHtml(row.directory)}</small>` : ""}</span>
    <span class="sessions-tool">${sessionMark(row.tool.entry_id)}<span>${escapeHtml(row.tool.display_name)}</span></span><time title="${escapeHtml(formatActivityTime(row.last_activity_at))}">${escapeHtml(globalThis.format.date(row.last_activity_at, "date"))}</time></button>
    <details><summary>${uiText("workbench.sessions.why")}</summary>${suggestLine}</details>
    <div class="sessions-unfiled-controls"><select class="mw-select" data-unfiled-select="${escapeHtml(row.session_key)}" aria-label="${uiText("workbench.sessions.target-project")}"${input.projects.length === 0 ? " disabled" : ""}>${options}</select><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-unfiled-keep="${escapeHtml(row.session_key)}">${uiText("workbench.sessions.keep-unfiled")}</button><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-unfiled-file="${escapeHtml(row.session_key)}"${!selectedProject ? " disabled" : ""}>${uiText("workbench.sessions.file-to-project")}</button></div></article>`;
}

export function renderUnfiledList(input: UnfiledRenderInput): string {
  const note = `<div class="sessions-unfiled-note"><span>${uiText("workbench.sessions.unfiled-payload-note")}</span><span>${uiText("workbench.sessions.unfiled-permit-note")}</span></div>`;
  if (input.rows.length === 0) {
    return `${note}<div class="sessions-empty-card"><strong>${uiText("workbench.sessions.unfiled-empty-title")}</strong><span>${uiText("workbench.sessions.unfiled-empty-body")}</span></div>`;
  }
  return `${note}${input.rows.map((row) => renderUnfiledCard(row, input)).join("")}`;
}

export function pickSuggestBatchKeys(rows: readonly ExternalSessionRow[], live: ReadonlyMap<string, ExternalSessionSuggestion>): string[] {
  const groups = new Set<string>();
  const keys: string[] = [];
  for (const row of rows) {
    if (row.attribution.state !== "unfiled") continue;
    if (row.attribution.suggestion || live.has(row.session_key)) continue;
    const groupKey = row.directory || `single:${row.session_key}`;
    if (!groups.has(groupKey) && groups.size >= EXTERNAL_SESSION_SUGGEST_MAX_GROUPS) continue;
    groups.add(groupKey);
    keys.push(row.session_key);
    if (keys.length >= EXTERNAL_SESSION_SUGGEST_MAX_SESSIONS) break;
  }
  return keys;
}
