import { objectLink } from "@molis-ai/molis-work-contracts/platform/object-link";
import { type ProjectLine, projectLineAt, type ProjectLineRow } from "@molis-ai/molis-work-contracts/services/project-line";
import { escapeHtml, format, icon, isCalendarDate, localDate, renderButton, renderSkeleton, t, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { stop } from "../matters-parts.js";
import { dayWords, leadOf, ownReason, whyWords } from "../matters-words.js";
import { MATTER_HASH, placeHash, workHash } from "../place-hash.js";

/**
 * A project's line of matters as the project list shows it (docs/design/whole-product, 项目入口): the last thing done, the one before the
 * person and why, and a few of what follows. The Host keeps it while the project is open and the list reads what was kept, so looking at a
 * name opens nothing. It is only looked at here; answering is in the project.
 */

/** What follows the one before the person, at most: the list is for telling projects apart, the whole line is in the project. */
export const PROJECT_LINE_ROWS = 4;

export interface ProjectLineView {
  project_id: string;
  personal: boolean;
  /** As it stands now (`projectLineNow`). */
  line: ProjectLine | null;
  /** The project is open here, so what is under way is under way now. In one that is not, nothing runs, whatever was going when it was kept. */
  live: boolean;
  description: string | null;
}

/** Open the original place first. A matter without one has its own details in the project's list. */
type Place = Pick<ProjectLineRow, "open" | "item_id">;
export function hrefFor(projectId: string, { open, item_id }: Place): string {
  const base = `/projects/${encodeURIComponent(projectId)}/`;
  if (!open) return item_id ? base + MATTER_HASH + encodeURIComponent(item_id) : base;
  if (open.surface === "assistant") return open.id ? base + workHash(open.id) : base;
  if (open.surface === "discussion") return base + placeHash(open.surface, open.id);
  return objectLink(projectId, { surface: open.surface, ...(open.id ? { id: open.id, title: open.title } : {}), ...(open.view ? { params: { openView: open.view } } : {}) });
}

/** How long ago, or the day once it is more than a week. The page's program keeps the same words true while it is open. */
export function agoWords(iso: string, now = new Date()): string {
  const at = new Date(iso), minutes = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));
  if (!Number.isFinite(at.getTime())) return "";
  if (minutes < 1) return t.text("workbench.chooser-client.just-now");
  if (minutes < 60) return t.text("workbench.chooser-client.n-min-ago", { n: minutes });
  if (minutes < 60 * 24 && localDate(at) === localDate(now)) return t.text("workbench.chooser-client.n-h-ago", { n: Math.round(minutes / 60) });
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (localDate(at) === localDate(yesterday)) return t.text("workbench.chooser-client.yesterday");
  return minutes < 60 * 24 * 7 ? t.text("workbench.chooser-client.n-n-ago", { n: Math.round(minutes / (60 * 24)) }) : format.date(iso, "date");
}

/** A line that was kept, as it stands today, whether or not the project was opened since. */
export const projectLineNow = (line: ProjectLine | null | undefined, now = new Date()): ProjectLine | null => line ? projectLineAt(line, now, at => isCalendarDate(at) ? at : localDate(new Date(at))) : null;

const say = (words: string, more = "") => `<p class="credits-say"><span>${escapeHtml(words)}</span>${more}</p>`;

/** When one that follows stands: the day it has, or since when it waits. One under way, or that nobody is on, has none. */
function whenOf({ way }: ProjectLineRow): string {
  if (way.code === "waiting") { const own = ownReason(way.reason); return own && "at" in own ? dayWords(own.at) : own && "since" in own ? agoWords(own.since) : ""; }
  return way.code === "paused" ? t.text("workbench.matters.when-you-say") : "at" in way && way.at ? dayWords(way.at) : "";
}

export const projectLineRunning = ({ line, live }: Pick<ProjectLineView, "line" | "live">): boolean => live && Boolean(line?.rows.some(row => row.way.code === "running"));

/** What stands at a name's right. `read`: this is what reading it again came to, not the page that is about to. */
export function renderProjectLine({ project_id, personal, line, live, description }: ProjectLineView, read = false): string {
  if (!line) return live ? read ? renderProjectLineFailed() : renderReading() : say(t.text(personal ? "workbench.project-line.begin-personal" : "workbench.project-line.not-kept"));
  const { past, now, rows } = line, href = (step: Place) => `href="${escapeHtml(hrefFor(project_id, step))}" data-act="enter-item"`;
  if (!past && !now && !rows.length) return line.partial ? renderProjectLineFailed() : say(description ?? line.about ?? t.text(personal ? "workbench.project-line.begin-personal" : "workbench.project-line.begin"));
  const before = past ? stop("done", "past", icon("check"), `<time>${escapeHtml(dayWords(past.at))}</time><span>${escapeHtml(past.title)}</span>`) : `<div class="mt-stop" data-stop="none" aria-hidden="true"></div>`;
  const front = now ? stop("now", "now", "", `<a class="credits-now" ${href(now)}><span class="mt-lead"><b>${escapeHtml(leadOf(now.reason))}</b></span><strong class="mt-title">${escapeHtml(now.title)}</strong>`
      + `<span class="credits-why">${escapeHtml(whyWords(now.reason, now.said, now.matter, now.other, now.matter ?? now.title))}</span>${now.source ? `<span class="mt-source">${icon(now.source.icon as PluginIconName)}<b>${escapeHtml(now.source.title)}</b>${icon("chevron-right")}</span>` : ""}</a>`)
    : stop("clear", "clear", icon("check"), `<strong class="mt-title">${escapeHtml(t.text(rows.length || line.partial ? "workbench.matters.clear" : "workbench.project-line.all-done"))}</strong>`);
  const after = rows.map((row, at) => {
    const when = whenOf(row), kind = row.way.code === "waiting" ? "next" : row.way.code === "running" && live ? "running" : "ahead";
    return stop(kind, String(at), "", `<a class="mt-row" ${href(row)}><span>${escapeHtml(row.title)}</span>${when ? `<small>${escapeHtml(when)}</small>` : ""}</a>`);
  }).join("");
  return `<div class="mt-line">${before}${front}${after}</div>${line.partial ? `<p class="credits-aside">${escapeHtml(t.text("workbench.project-line.part-not-read"))}</p>` : ""}`;
}

/** A project that is open and was never read here: the line is on its way. Not read out; the line is there to be looked at once it comes. */
const renderReading = (): string => `<p class="credits-say" aria-busy="true"><span class="credits-reading">${renderSkeleton()}</span></p>`;
export const renderProjectLineFailed = (): string => say(t.text("workbench.project-arrival-http.can-t-read-project-summary-right-now"),
  renderButton({ variant: "ghost", size: "sm", label: t.text("common.control.retry"), attrs: { "data-act": "retry-line" } }));
