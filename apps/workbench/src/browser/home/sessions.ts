import type { ExternalSessionListOutput, ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { escapeHtml as e, format, renderFirstPageSection, renderStateRing, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sessionMark, sessionName } from "../sessions/mark.js";

// 「外部会话」 on the home: the sessions of other tools with something in them the person has not seen. The sessions page says the same of each.

/** The sessions with news, and how many the project has; nothing while it is not followed. */
export interface SessionNews { readonly rows: readonly ExternalSessionRow[]; readonly total: number }
export const sessionNews = ({ sessions, total }: ExternalSessionListOutput): SessionNews =>
  ({ rows: (sessions as ExternalSessionRow[]).filter(({ news }) => news && !news.skipped && news.new_count > 0), total });

const word = (key: string, count: number): string => say.text({ owner: "workbench", key, args: [{ name: "count", kind: "number", number: count }] });

export function sessionsHtml({ rows, total }: SessionNews, title: string, count: number, opened: boolean): string {
  if (!rows.length) return "";
  const shown = opened ? rows : rows.slice(0, count), more = rows.length - shown.length;
  const fold = more > 0 ? { key: "more:platform:sessions", label: word("workbench.home.since-more", more) } : rows.length > count ? { key: "less:platform:sessions", label: say.text({ owner: "workbench", key: "workbench.home.show-less" }) } : null;
  const link = (key: string, label: string, attrs = "") => `<button type="button" class="mw-first-page__link" data-home-control="${key}"${attrs}>${e(label)}</button>`;
  return renderFirstPageSection({ title, attrs: { "data-home-group": "sessions" }, body: `<div class="home-rows">${shown.map(row => {
    const at = new Date(row.last_activity_at), today = at.toDateString() === new Date().toDateString();
    return `<div class="home-going is-waiting" data-home-session="${e(row.session_key)}">${sessionMark(row.tool)}<div class="home-going__said"><button type="button" class="mw-first-page__link" data-home-control="session:${encodeURIComponent(row.session_key)}"><span class="mw-sr-only">${
      e(row.tool.display_name)} · </span><span class="home-going__name">${e(sessionName(row))}</span></button></div><div class="home-going__end"><b>${e(word("workbench.sessions.follow.new", row.news!.new_count))}</b>${row.activity === "running"
      ? `<small>${renderStateRing({ state: "running", size: 12 })}${e(say.text({ owner: "workbench", key: "workbench.sessions.follow.running" }))}</small>`
      : `<time datetime="${e(row.last_activity_at)}">${e(format.date(row.last_activity_at, today ? "time" : "month-day"))}</time>`}</div></div>`;
  }).join("")}</div><p class="mw-first-page__quiet">${fold ? `${link(fold.key, fold.label, ` aria-expanded="${opened}"`)} ` : ""}${link("sessions", word("workbench.home.sessions-all", total))}</p>` });
}
