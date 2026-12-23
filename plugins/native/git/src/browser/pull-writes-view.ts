import { escapeHtml as esc, icon, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PullDetail, PullThread } from "../pull-schemas.js";
import type { PullSend, SendAsk } from "../pull-send-schemas.js";

const uiText = globalThis.t;

export type Verdict = "comment" | "approve" | "changes";
export interface LinePlace { readonly path: string; readonly line: number; readonly side: "before" | "after" }
/** A review the person is writing: it stays with the platform's drafts until it is sent. */
export interface ReviewDraft { readonly verdict: Verdict; readonly summary: string; readonly notes: readonly (LinePlace & { readonly text: string })[]; readonly jot: (LinePlace & { readonly text: string }) | null }
export const NO_REVIEW: ReviewDraft = { verdict: "comment", summary: "", notes: [], jot: null };

/** What is on its way to GitHub from this page. */
export interface WritesState {
  /** Where the platform's card stands, or is being asked for. One at a time. */
  card: { readonly place: string; readonly ready: boolean; readonly inFile?: boolean } | null;
  /** What GitHub has not confirmed: refused, or cut off on its way. */
  sends: readonly PullSend[];
  checking: string | null;
  review: ReviewDraft;
  method: string | null;
}

const button = (name: string, label: string, { value = "", look = "ghost", glyph, disabled = false, pressed }: { value?: string; look?: "ghost" | "secondary" | "primary"; glyph?: PluginIconName; disabled?: boolean; pressed?: boolean } = {}) =>
  `<button type="button" class="mw-btn mw-btn--${look} mw-btn--sm" data-pull-do="${name}" data-value="${esc(value)}"${pressed === undefined ? "" : ` aria-pressed="${pressed}"`}${disabled ? " disabled" : ""}>${glyph ? icon(glyph) : ""}<span>${label}</span></button>`;

/** The place one thing goes out from, named by what it is and what it is about, as the send it makes is. */
export const placeOf = (kind: SendAsk["kind"], target = "") => target ? `${kind}:${target}` : kind;
export const lineTarget = ({ path, line, side }: LinePlace) => `${path}:${side}:${line}`;

/**
 * What stands at a place once something goes out from it: the platform's card, or what became of the last one. Empty while there is nothing.
 * Not knowing is said as it is, and nothing is sent again before it is known.
 */
export function outgoing(state: WritesState, kind: SendAsk["kind"], target = ""): string {
  const place = placeOf(kind, target), send = state.sends.find(one => one.kind === kind && one.target === target);
  if (state.card?.place === place) return state.card.ready ? `<div class="pr-card" data-pull-card data-pull-anchor="card"></div>` : `<p class="pr-hint" data-pull-anchor="card" role="status">${uiText("git.sends.preparing")}</p>`;
  if (!send) return "";
  if (send.state === "unknown" || send.state === "sending") return `<div class="git-note" role="status">${icon("alert")}<span>${uiText("git.sends.unknown")}</span>${button("check-send", uiText(state.checking === send.id ? "git.sends.checking" : "git.sends.check"), { value: send.id, look: "secondary", disabled: state.checking !== null })}</div>`;
  return send.problem ? `<div class="git-note" role="status">${icon("alert")}<span>${uiText(send.problem.text_key, send.problem.text_args as Record<string, string> | undefined)}</span></div>` : "";
}
/** Whether something more can be asked at a place: not over a card, and not while the last one is unknown. */
const free = (state: WritesState, kind: SendAsk["kind"], target = "") => state.card?.place !== placeOf(kind, target) && !state.sends.some(one => one.kind === kind && one.target === target && one.state !== "waiting");

/**
 * A thread is drawn in the discussion, and once more under its line while its file is open. The card can stand in one of them: where the person
 * pressed.
 */
export function threadActs(state: WritesState, thread: PullThread, inFile: boolean): string {
  const here = state.card === null || (state.card.inFile ?? false) === inFile;
  const reply = thread.can_reply && thread.comment_id !== null && free(state, "reply", thread.id) ? button("reply", uiText("git.pulls.reply"), { value: thread.id, disabled: state.card !== null }) : "";
  const settle = thread.can_resolve && free(state, "settle", thread.id) ? button("settle", uiText(thread.resolved ? "git.pulls.reopen-thread" : "git.pulls.settle"), { value: thread.id, disabled: state.card !== null }) : "";
  return `${reply || settle ? `<div class="pr-acts"${inFile ? " data-in-file" : ""}>${reply}${settle}</div>` : ""}${here ? outgoing(state, "reply", thread.id) + outgoing(state, "settle", thread.id) : ""}`;
}

export const commentPart = (state: WritesState) => outgoing(state, "comment") + (free(state, "comment") ? `<div class="pr-acts">${button("comment", uiText("git.pulls.comment"), { glyph: "message", disabled: state.card !== null })}</div>` : "");

export const rerunPart = (state: WritesState, job: number | null) => job === null ? { act: "", below: "" }
  : { act: free(state, "rerun", String(job)) ? button("rerun", uiText("git.pulls.rerun"), { value: String(job), disabled: state.card !== null }) : "", below: outgoing(state, "rerun", String(job)) };

/** The line that says it can be merged, with how and the button; the card takes its place. */
export function mergePart(state: WritesState, pull: PullDetail, said: string): string {
  const words = said ? `<p class="pr-ok">${said}</p>` : "", below = outgoing(state, "merge");
  if (!pull.can_merge || pull.draft || !pull.merge_methods.length || !free(state, "merge")) return words + below;
  const names = { merge: uiText("git.pulls.method.merge"), squash: uiText("git.pulls.method.squash"), rebase: uiText("git.pulls.method.rebase") }, chosen = pull.merge_methods.find(method => method === state.method) ?? pull.merge_methods[0]!;
  const how = pull.merge_methods.length > 1 ? `<select class="mw-select mw-select--sm" data-pull-method aria-label="${uiText("git.pulls.method")}">${pull.merge_methods.map(method => `<option value="${method}"${method === chosen ? " selected" : ""}>${names[method]}</option>`).join("")}</select>` : `<small>${names[chosen]}</small>`;
  return `<div class="pr-next">${words}${how}${button("merge", uiText("git.pulls.merge"), { value: chosen, look: "primary", disabled: state.card !== null })}</div>${below}`;
}

/** A note kept for the review, or the one being written, under the line it is about. */
export const noteHtml = (note: ReviewDraft["notes"][number]) => `<div class="pr-find"><span><b>${uiText("git.pulls.your-note")}</b>${esc(note.text)}</span>${button("note-edit", uiText("git.pulls.note-edit"), { value: lineTarget(note) })}${button("note-drop", uiText("git.pulls.note-drop"), { value: lineTarget(note) })}</div>`;
export const jotHtml = (jot: NonNullable<ReviewDraft["jot"]>) => `<div class="pr-jot" data-pull-anchor="jot"><textarea class="mw-textarea" rows="1" data-fit data-pull-jot aria-label="${uiText("git.pulls.note")}" placeholder="${uiText("git.pulls.note-hint")}">${esc(jot.text)}</textarea><div class="pr-acts">${button("jot-keep", uiText("git.pulls.note-keep"), { look: "secondary" })}${button("jot-close", uiText("git.pulls.note-close"))}</div></div>`;

/** GitHub takes an approval without a word; the other two need one, here or on a line. */
export const canPost = ({ verdict, summary, notes }: ReviewDraft): boolean => verdict === "approve" || Boolean(summary.trim()) || notes.length > 0;

/** The end of a review asked of the person: the verdict, a word on the whole, and everything goes out as one. */
export function reviewPart(state: WritesState): string {
  const { review } = state, below = outgoing(state, "review"), verdicts = [["comment", uiText("git.pulls.verdict.comment-only")], ["approve", uiText("git.pulls.verdict.approve")], ["changes", uiText("git.pulls.verdict.request")]] as const;
  if (!free(state, "review")) return below;
  return `${below}<div class="pr-post"><textarea class="mw-textarea" rows="1" data-fit data-pull-summary aria-label="${uiText("git.pulls.summary")}" placeholder="${uiText("git.pulls.summary-hint")}">${esc(review.summary)}</textarea>
    <div><span class="mw-toggle-group" role="group" aria-label="${uiText("git.pulls.verdict")}">${verdicts.map(([value, label]) => `<button type="button" class="mw-toggle" data-pull-do="verdict" data-value="${value}" aria-pressed="${review.verdict === value}">${label}</button>`).join("")}</span>
    ${button("review", review.notes.length ? uiText("git.pulls.post-notes", { count: review.notes.length }) : uiText("git.pulls.post"), { look: "primary", disabled: !canPost(review) || state.card !== null })}</div></div>`;
}
