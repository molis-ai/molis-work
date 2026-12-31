import { escapeHtml as esc, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ExternalSessionNews, ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { formatActivityTime } from "./changes.js";
import { sessionMark, sessionName } from "./mark.js";

const uiText = globalThis.t;

function day(iso: string): string {
  const date = new Date(iso), now = new Date();
  if (date.toDateString() === now.toDateString()) return uiText.text("workbench.sessions.today");
  now.setDate(now.getDate() - 1);
  return date.toDateString() === now.toDateString() ? uiText.text("workbench.sessions.yesterday") : globalThis.format.date(iso, "date");
}

/** What a row says of its news: how much there is, and what stands in place of its time. */
function newsCells(news: ExternalSessionNews | undefined, row: ExternalSessionRow): { fresh: boolean; count: string; end: string } {
  const fresh = !!news && !news.skipped && news.new_count > 0;
  return {
    fresh, count: fresh ? `<span class="sessions-new">${uiText("workbench.sessions.follow.new", { count: news.new_count })}</span>` : "",
    end: news?.skipped ? `<span class="sessions-stand">${uiText("workbench.sessions.follow.skipped")}</span>`
      : news && row.activity === "running" ? `<span class="sessions-stand">${renderStateRing({ state: "running", size: 12 })}${uiText("workbench.sessions.follow.running")}</span>` : "",
  };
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
    // While the project is followed, what is new stands out and the rest steps back.
    const news = newsCells(row.news, row);
    return `${heading}<button class="sessions-row${selected === row.session_key ? " is-selected" : ""}" type="button" data-session-key="${esc(row.session_key)}" data-frame-asset-title="${esc(title)}"${row.news ? ` data-news="${news.fresh ? "fresh" : "none"}"` : ""}>
      <span class="sessions-tool" title="${esc(row.tool.display_name)}">${sessionMark(row.tool)}<span class="mw-sr-only">${esc(row.tool.display_name)}</span></span>
      <span class="sessions-row-head"><strong class="sessions-row-title">${esc(title)}</strong>${note ? `<small>${esc(note)}</small>` : ""}</span>${news.count}
      ${news.end || `<time title="${esc(formatActivityTime(row.last_activity_at))}" datetime="${esc(row.last_activity_at)}">${esc(globalThis.format.date(row.last_activity_at, "time"))}</time>`}</button>`;
  }).join("");
}

export function emptyResults(filtered: boolean, project: boolean): string {
  const action = filtered ? `<button type="button" data-sessions-clear>${uiText("workbench.sessions.clear-filter")}</button>` : "";
  return `<div class="sessions-empty-card" role="status"><strong>${uiText(filtered ? "workbench.sessions.no-match" : project ? "workbench.sessions.project-empty" : "workbench.sessions.empty-list-title")}</strong>
    ${action || `<span>${uiText("workbench.sessions.empty-list-body")}</span><button type="button" data-sessions-open-scope="tools">${uiText("workbench.sessions.read-scope")}</button>`}</div>`;
}
