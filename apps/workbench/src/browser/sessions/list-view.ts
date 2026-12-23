import type { ExternalToolEntry } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { escapeHtml as esc, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { formatActivityTime } from "./changes.js";

const uiText = globalThis.t;

// The host projects a glyph name from the tool register. All artwork stays local.
const marks = new Map<string, string>([
  ["burst", '<g fill="currentColor">'+Array.from({length:12},(_,i)=>'<path transform="rotate('+(i*30+7)+' 12 12)" d="M10.7 12 10.6 '+(.25+(i%3)*.88)+' 12.9 '+(.37+(i%3)*.8)+' 13.3 12Z"/>').join('')+'<circle cx="12" cy="12" r="3"/></g>'],
  ["terminal-cloud", '<g fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="m7 10 3 2.6L7 15m5.5 0H17"/><path d="M5.5 19.7A5 5 0 0 1 2.2 12 6 6 0 0 1 8 5.8a6 6 0 0 1 10 1.6c4 .9 5.7 6.5 2 9.8-.8 1.8-2.6 2.5-4.6 2.5Z"/></g>'],
  ["sparkle", '<path fill="currentColor" d="M12 .5C12 5.7 18.2 12 23.5 12 18 12 12 18 12 23.5 12 18 6 12 .5 12 6 12 12 6 12 .5Z"/>'],
  ["monogram-k", '<g fill="currentColor"><path d="M2 3h4v18H2zm5.4 8.8L14.6 3H20l-7.6 8.8L20 21h-5.4Z"/><circle cx="20.5" cy="5" r="2.1" fill="var(--accent)"/></g>'],
  ["magnifier", '<g stroke="currentColor" stroke-width="2.7" fill="none"><circle cx="11" cy="11" r="8.1"/><path d="m12.5 13 8.6 8"/></g>'],
]);
export function sessionMark(tool: { readonly display_name: string; readonly session_feature?: ExternalToolEntry["session_feature"] }): string {
  const glyph = tool.session_feature?.glyph;
  const mark = glyph && marks.get(glyph);
  return mark ? `<svg class="sessions-mark" aria-hidden="true" data-mark="${glyph}" viewBox="0 0 24 24">${mark}</svg>` : icon("book");
}

/** What the page calls a session: one line, though a tool that names one after its first message hands over the whole message. */
export const sessionName = (row: Pick<ExternalSessionRow, "title" | "tool">): string => row.title?.trim().split(/\r?\n/u, 1)[0]!.trim() || row.tool.display_name;

function day(iso: string): string {
  const date = new Date(iso), now = new Date();
  if (date.toDateString() === now.toDateString()) return uiText.text("workbench.sessions.today");
  now.setDate(now.getDate() - 1);
  return date.toDateString() === now.toDateString() ? uiText.text("workbench.sessions.yesterday") : globalThis.format.date(iso, "date");
}

export function renderSessionRows(rows: readonly ExternalSessionRow[], selected: string | null, all: boolean, query: string): string {
  const counts = new Map<string,number>();
  for (const row of rows) counts.set(sessionName(row), (counts.get(sessionName(row)) ?? 0) + 1);
  let group: string | undefined;
  return rows.map(row => {
    const title = sessionName(row), date = day(row.last_activity_at);
    const heading = group === date ? "" : `<h2 class="sessions-day">${esc(date)}</h2>`;
    group = date;
    const project = all && ("project" in row.attribution ? row.attribution.project.display_name : uiText.text("workbench.sessions.view-unfiled"));
    const path = row.directory && ((counts.get(title) ?? 0) > 1 || (query && row.directory.toLowerCase().includes(query.toLowerCase()))) ? row.directory : "";
    const note = [project, path].filter(Boolean).join(" · ");
    return `${heading}<button class="sessions-row${selected === row.session_key ? " is-selected" : ""}" type="button" data-session-key="${esc(row.session_key)}" data-frame-asset-title="${esc(title)}">
      <span class="sessions-row-head"><strong class="sessions-row-title">${esc(title)}</strong>${note ? `<small>${esc(note)}</small>` : ""}</span>
      <span class="sessions-tool">${sessionMark(row.tool)}<span>${esc(row.tool.display_name)}</span></span>
      <time title="${esc(formatActivityTime(row.last_activity_at))}" datetime="${esc(row.last_activity_at)}">${esc(globalThis.format.date(row.last_activity_at, "time"))}</time></button>`;
  }).join("");
}

export function emptyResults(filtered: boolean, project: boolean): string {
  const action = filtered ? `<button type="button" data-sessions-clear>${uiText("workbench.sessions.clear-filter")}</button>` : "";
  return `<div class="sessions-empty-card" role="status"><strong>${uiText(filtered ? "workbench.sessions.no-match" : project ? "workbench.sessions.project-empty" : "workbench.sessions.empty-list-title")}</strong>
    ${action || `<span>${uiText("workbench.sessions.empty-list-body")}</span><button type="button" data-sessions-open-scope="tools">${uiText("workbench.sessions.read-scope")}</button>`}</div>`;
}
