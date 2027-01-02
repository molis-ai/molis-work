import type { ProactiveDraft, ProactiveProjectOffer, ProactiveSuggestion } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { dateArg, escapeHtml, format, icon, listArg, type PluginIconName, renderButton, t } from "@molis-ai/molis-work-plugin-sdk/ui";

/** The days something was done on, each once: five times in one morning is one day. */
const daysOf = (occasions: ProactiveSuggestion["occasions"]): string[] => [...new Set([...occasions].sort((a, b) => a.at < b.at ? -1 : 1).map(({ at }) => format.date(at, "month-day")))];

const CODE = /(^(?:```|~~~)[^\n]*\n[\s\S]*?^(?:```|~~~)[^\S\n]*$|`[^`\n]+`)/mu, STRUCK = "~~(?=[^\\s~])(?:[^~]|~(?!~))*~~";
/** A line, or an item of a list, of old wording alone, with the blank lines under it; then what stands among other words. */
const STRUCK_LINE = new RegExp(`^[^\\S\\n]*(?:(?:[-*+]|\\d+[.)])[^\\S\\n]+)?${STRUCK}[^\\S\\n]*(?:\\n+|$(?![\\s\\S]))`, "gmu"), STRUCK_WORDS = new RegExp(`${STRUCK}[^\\S\\n]?`, "gu");
/** A correction shows the old wording struck through above the new. Who copies it wants the new one: the Markdown goes as it was written, without what is struck through outside code. */
export const draftToCopy = (text: string): string => text.split(CODE).map((part, at) => at % 2 ? part : part.replace(STRUCK_LINE, "").replace(STRUCK_WORDS, "")).join("").trim() || text;

/** What was written ahead (decision 163): its name and how much is missing on one line, and the whole of it in place once opened. The page sets the text itself, as the words of a document. */
function renderDraft(id: string, { title, missing, changed }: ProactiveDraft, open: boolean): string {
  const region = `suggestion-draft-${escapeHtml(id)}`;
  return `<div class="suggestion-draft" data-suggestion-draft${open ? " data-open" : ""}><button type="button" class="suggestion-draft-head" data-suggestion="draft" aria-expanded="${open}" aria-controls="${region}">${icon("edit")}<small>${
    t("workbench.suggestions.draft")}</small><b>${escapeHtml(title)}</b>${missing.length ? `<small>${t("workbench.suggestions.draft-missing-n", { n: missing.length })}</small>` : ""}${icon("chevron-down")}</button>${
    changed.length ? `<p class="suggestion-draft-changed">${icon("clock")}<span>${t("workbench.suggestions.draft-changed", { things: listArg(changed.map(name => t.text("workbench.suggestions.quote", { words: name }))) })}</span></p>` : ""}
    <div class="suggestion-draft-fold" id="${region}"${open ? "" : " inert"}><div><div class="suggestion-draft-body"><div data-suggestion-draft-text></div>${
      missing.length ? `<div class="suggestion-draft-missing"><b>${t("workbench.suggestions.draft-missing")}</b><ul>${missing.map(one => `<li>${escapeHtml(one)}</li>`).join("")}</ul></div>` : ""}${
      renderButton({ variant: "ghost", size: "sm", icon: "copy", label: t.text("common.control.copy"), attrs: { "data-suggestion": "copy" } })}</div></div></div></div>`;
}

/** What one rests on, what of it is the Assistant's own conclusion, what it wrote ahead, what Start does, and the three answers. `open`: the draft stands open. */
export function renderSuggestion({ suggestion_id, sources, occasions, inferred, first_step, resume, put_off, unfinished, draft }: ProactiveSuggestion, glyphs: Readonly<Record<string, string>>, open = false): string {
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
    + (draft ? renderDraft(suggestion_id, draft, open) : "")
    + `<p class="suggestion-note" role="status" data-checking="${t("workbench.suggestions.checking")}">${unfinished ? t("workbench.suggestions.unfinished") : draft ? t("workbench.suggestions.draft-next", { step: draft.next_step }) : t("workbench.suggestions.first", { step: first_step })}</p>`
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
