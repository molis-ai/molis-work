import type { ProactiveProjectOffer, ProactiveSuggestion } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { dateArg, escapeHtml, format, icon, listArg, type PluginIconName, renderButton, t } from "@molis-ai/molis-work-plugin-sdk/ui";

/** The days something was done on, each once: five times in one morning is one day. */
const daysOf = (occasions: ProactiveSuggestion["occasions"]): string[] => [...new Set([...occasions].sort((a, b) => a.at < b.at ? -1 : 1).map(({ at }) => format.date(at, "month-day")))];

/** What one rests on, what of it is the Assistant's own conclusion, what Start does first, and the three answers. */
export function renderSuggestion({ sources, occasions, inferred, first_step, resume, put_off, unfinished }: ProactiveSuggestion, glyphs: Readonly<Record<string, string>>): string {
  if (resume) return `${resume === "unconfirmed" ? `<p class="suggestion-note">${t("workbench.assistant.error.pending-request")}</p>` : ""}
    <footer>${renderButton({ variant: "primary", size: "sm", label: t.text("workbench.suggestions.resume"), attrs: { "data-suggestion": "start" } })}</footer>`;
  const row = (glyph: PluginIconName, name: string, said: string) => `${icon(glyph)}<b>${escapeHtml(name)}</b><span>${escapeHtml(said)}</span>`;
  const from = sources.map(({ subject, title, quote, elsewhere }, at) => `<button type="button" class="suggestion-source" data-suggestion="open:${at}" title="${escapeHtml(quote ?? title)}">${
    row((elsewhere ? "folder" : Object.hasOwn(glyphs, subject.kind) ? glyphs[subject.kind] : "note") as PluginIconName, title, elsewhere ? elsewhere.at ? t.text("workbench.suggestions.elsewhere", { project: elsewhere.title, time: dateArg(elsewhere.at, elsewhere.all_day ? "month-day" : "month-day-time") }) : elsewhere.title : quote === undefined ? t.text("workbench.suggestions.source-unread") : t.text("workbench.suggestions.quote", { words: quote }))}</button>`).join("");
  // What was started and is not finished comes first: that conversation, and the button leads back to it.
  const begun = unfinished ? `<p class="suggestion-source">${row("message", unfinished.title, t.text(unfinished.state === "waiting" ? "workbench.suggestions.unfinished-waiting" : "workbench.suggestions.unfinished-open", { day: dateArg(unfinished.started_at, "month-day") }))}</p>` : "";
  const done = occasions.length ? `<p class="suggestion-source">${row("clock", t.text("workbench.suggestions.records"), t.text("workbench.suggestions.did", { n: occasions.length, days: listArg(daysOf(occasions)) }))}</p>` : "";
  return `<div class="suggestion-sources">${begun}${from}${done}</div>`
    + (put_off ? `<p class="suggestion-note">${t("workbench.suggestions.came-back")}</p>` : "")
    + (inferred ? `<p class="suggestion-note"><i>${t("workbench.suggestions.inferred")}</i>${escapeHtml(inferred)}</p>` : "")
    + `<p class="suggestion-note" role="status" data-checking="${t("workbench.suggestions.checking")}">${unfinished ? t("workbench.suggestions.unfinished") : t("workbench.suggestions.first", { step: first_step })}</p>`
    + `<footer>${renderButton({ variant: "primary", size: "sm", label: t.text(unfinished ? "workbench.suggestions.resume" : "workbench.suggestions.start"), attrs: { "data-suggestion": "start" } })}${
      renderButton({ variant: "ghost", size: "sm", label: t.text("workbench.suggestions.skip"), attrs: { "data-suggestion": "skip" } })}${
      renderButton({ variant: "ghost", size: "sm", label: t.text("workbench.suggestions.mute"), attrs: { "data-suggestion": "mute" } })}</footer>`;
}

/** The project's own suggestions: what they are, and the way to the card they are ticked on. */
export const renderProjectOffer = ({ things }: ProactiveProjectOffer): string => `<ul class="suggestion-things">${things.map(thing => `<li>${escapeHtml(thing)}</li>`).join("")}</ul>`
  + `<p class="suggestion-note">${t("workbench.suggestions.project-about")}</p><footer>${renderButton({ variant: "primary", size: "sm", label: t.text("workbench.suggestions.project-open"), attrs: { "data-suggestion": "choose" } })}${
    renderButton({ variant: "ghost", size: "sm", label: t.text("workbench.suggestions.skip"), attrs: { "data-suggestion": "skip" } })}</footer>`;

/** The line that comes out of the circle and says a new one above the input; `more`: how many came with it. */
export const renderSpeakUp = (words: string, more: number): string => `<button type="button" class="suggestion-up-line" data-suggestion-see>${icon("sparkles")}<span data-suggestion-words><small>${t("workbench.suggestions.noticed")}</small>${escapeHtml(words)}</span>${
  more ? `<small data-suggestion-words>${t("workbench.suggestions.more", { n: more })}</small>` : ""}</button><button type="button" class="suggestion-up-away" data-suggestion-words data-suggestion-away aria-label="${t("workbench.suggestions.away")}" title="${t("workbench.suggestions.away")}">${icon("x")}</button>`;
