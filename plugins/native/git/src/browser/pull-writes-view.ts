import { escapeHtml as esc, icon, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PullDetail, PullSend, PullTalk, PullThread, SendAsk } from "../schemas.js";

const uiText = globalThis.t;
export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export type Verdict = "comment" | "approve" | "changes";
export interface LinePlace { readonly path: string; readonly line: number; readonly side: "before" | "after" }
/** A line is a line of one commit: the note keeps which. */
export interface Note extends LinePlace { readonly text: string; readonly commit: string }
/** A review the person is writing: it stays with the platform's drafts until it is sent. `jot` is the note being written, `was` the kept one it changes. */
export interface ReviewDraft { readonly verdict: Verdict; readonly summary: string; readonly notes: readonly Note[]; readonly jot: Note & { readonly was?: Note } | null;
  /** When the person last changed it, to tell a draft that has gone out since from one written after. */
  readonly at?: number;
  readonly fields?: Readonly<Record<string, string>>;
  readonly original?: Readonly<Record<string, string>>; }
export const NO_REVIEW: ReviewDraft = { verdict: "comment", summary: "", notes: [], jot: null };

/** What is on its way to GitHub from this page. */
export interface WritesState {
  /** Where the platform's card stands, is being asked for, or stood until what was sent is read back. One at a time. */
  card: { readonly place: string; readonly stage: "asked" | "shown" | "sent"; readonly inFile?: boolean } | null;
  /** What GitHub has not confirmed: refused, or cut off on its way. */
  sends: readonly PullSend[];
  checking: string | null;
  /** Local handled marks are saved separately from GitHub sends. */
  handling: Map<string, "pending" | "failed">;
  /** The card did not open, or GitHub could not be asked: said at its place until the next try. */
  trouble: { readonly place: string; readonly what: "card" | "check" } | null;
  /** A push came in while a card was open: the page goes on from it once the card is closed. */
  behind: boolean;
  /** The last review that went out from here. */
  posted: PullSend | null;
  /** How far the computer that sends is ahead of this page's clock, in milliseconds. */
  clock: number;
  review: ReviewDraft;
  method: string | null;
}

const button = (name: string, label: string, { value = "", look = "ghost", glyph, disabled = false, pressed }: { value?: string; look?: "ghost" | "secondary" | "primary"; glyph?: PluginIconName; disabled?: boolean; pressed?: boolean } = {}) =>
  `<button type="button" class="mw-btn mw-btn--${look} mw-btn--sm" data-pull-do="${name}" data-value="${esc(value)}"${pressed === undefined ? "" : ` aria-pressed="${pressed}"`}${disabled ? " disabled" : ""}>${glyph ? icon(glyph) : ""}<span>${label}</span></button>`;

/** What goes out with nothing written in it. */
const ACTS: ReadonlySet<PullSend["kind"]> = new Set(["settle", "rerun", "merge"]);
/** Why something is not on GitHub. What was written, where something was, is still there each time. */
export function whyNot({ kind, problem }: Pick<PullSend, "kind" | "problem">): string {
  const act = ACTS.has(kind);
  switch (problem) {
    case "refused": return uiText(act ? "git.sends.refused-act" : "git.sends.refused");
    case "signed-out": return uiText(act ? "git.sends.signed-out-act" : "git.sends.signed-out");
    case "busy": return uiText(act ? "git.sends.busy-act" : "git.sends.busy");
    case "not-sent": return uiText(act ? "git.sends.not-done" : "git.sends.not-sent");
    case "not-there": return uiText("git.sends.not-there");
    case "soon": return uiText("git.sends.soon");
    case "unsure": return uiText("git.sends.unsure");
    case null: return "";
  }
}

/** What is said of one that is not known to be there. */
export const notKnown = (send: Pick<PullSend, "kind" | "problem" | "state">): string => send.problem ? whyNot(send) : uiText(send.state === "sending" ? "git.sends.sending" : "git.sends.unknown");
const lookAt = (send: PullSend) => `<a class="mw-btn mw-btn--secondary mw-btn--sm" href="${esc(send.place_url)}" target="_blank" rel="noopener noreferrer"><span>${uiText("git.sends.look")}</span></a>`;

/** The place one thing goes out from, named by what it is and what it is about, as the send it makes is. */
export const placeOf = (kind: SendAsk["kind"], target = "") => target ? `${kind}:${target}` : kind;
export const lineTarget = ({ path, line, side }: LinePlace) => `${path}:${side}:${line}`;
export function lineOf(target: string): LinePlace | null {
  const [, path, side, line] = /^(.*):(before|after):(\d+)$/su.exec(target) ?? [];
  return path ? { path, side: side as LinePlace["side"], line: Number(line) } : null;
}

/**
 * What stands at a place once something goes out from it: the platform's card, or what became of the last one. Empty while there is nothing.
 * Not knowing is said as it is, and nothing is sent again before it is known.
 */
export function outgoing(state: WritesState, kind: SendAsk["kind"], target = ""): string {
  const place = placeOf(kind, target), send = state.sends.find(one => one.kind === kind && one.target === target);
  if (state.card?.place === place) return state.card.stage === "shown" ? `<div class="pr-card" data-pull-card data-pull-anchor="card"></div>` : `<p class="pr-hint" data-pull-anchor="card" role="status">${uiText(state.card.stage === "sent" ? "git.sends.sent" : "git.sends.preparing")}</p>`;
  const note = (said: string, act = "") => `<div class="git-note" role="status">${icon("alert")}<span>${said}</span>${act}</div>`, trouble = state.trouble?.place === place ? state.trouble.what : null;
  if (!send) return trouble === "card" ? note(uiText("git.sends.card-failed")) : "";
  if (send.state !== "waiting") {
    const unsure = send.problem === "unsure" && trouble !== "check", again = button("check-send", state.checking === send.id ? uiText("git.sends.checking") : unsure ? uiText("git.sends.recheck") : uiText("git.sends.check"), { value: send.id, look: unsure ? "ghost" : "secondary", disabled: state.checking !== null });
    return unsure ? note(whyNot(send), `${lookAt(send)}${again}${button("absent-send", uiText("git.sends.absent"), { value: send.id, disabled: state.checking !== null })}`) : note(trouble === "check" ? uiText("git.sends.check-failed") : notKnown(send), again);
  }
  return trouble === "card" ? note(uiText("git.sends.card-failed")) : send.problem ? note(whyNot(send)) : "";
}
/** Whether something more can be asked at a place: not over a card, and not while the last one is unknown. */
const free = (state: WritesState, kind: SendAsk["kind"], target = "") => state.card?.place !== placeOf(kind, target) && !state.sends.some(one => one.kind === kind && one.target === target && one.state !== "waiting");

/**
 * A thread is drawn in the discussion, and once more under its line while its file is open. The card can stand in one of them: where the person
 * pressed.
 */
export function threadActs(state: WritesState, thread: PullThread, inFile: boolean, fix = ""): string {
  const here = state.card === null || (state.card.inFile ?? false) === inFile;
  const reply = thread.can_reply && thread.comment_id !== null && free(state, "reply", thread.id) ? button("reply", uiText("git.pulls.reply"), { value: thread.id, disabled: state.card !== null }) : "";
  const settle = thread.can_resolve && free(state, "settle", thread.id) ? button("settle", uiText(thread.resolved ? "git.pulls.reopen-thread" : "git.pulls.settle"), { value: thread.id, disabled: state.card !== null }) : "";
  return `${fix || reply || settle ? `<div class="pr-acts"${inFile ? " data-in-file" : ""}>${fix}${reply}${settle}</div>` : ""}${here ? outgoing(state, "reply", thread.id) + outgoing(state, "settle", thread.id) : ""}`;
}

/** A plain comment cannot be settled on GitHub; the person can note here that they are done with it. */
export function commentActs(state: WritesState, comment: PullTalk["comments"][number], fix = ""): string {
  if (comment.mine) return "";
  const saving = state.handling.get(comment.id);
  const mark = button("handle", uiText(comment.handled ? "git.pulls.reopen-thread" : "git.pulls.settle"), { value: comment.id, disabled: state.card !== null || saving === "pending" });
  return `<div class="pr-acts">${fix}${mark}</div>${saving === "failed" ? `<p class="pr-hint" role="status">${uiText("git.pulls.handle-failed")}</p>` : ""}`;
}

/** Comments on lines that GitHub has not confirmed, told here as well: their file may be closed, or their line gone from the change. Not one whose card is open: that stands under its line. */
export const lineSends = (state: WritesState) => state.sends.filter(send => send.kind === "line" && placeOf("line", send.target) !== state.card?.place && (send.problem !== null || send.state !== "waiting")).map(send => { const { path, line } = lineOf(send.target)!; return `<div class="pr-stray"><p class="pr-hint" title="${esc(path)}" translate="no">${esc(baseName(path))}:${line}</p>${outgoing(state, "line", send.target)}</div>`; }).join("");

export const commentPart = (state: WritesState, name: string) => outgoing(state, "comment") + (free(state, "comment") ? `<div class="pr-acts pr-compose" role="group" aria-label="${uiText("git.pulls.comment")}">${button("comment", uiText("git.pulls.comment-at", { name }), { glyph: "message", disabled: state.card !== null })}</div>` : "");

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

/** The review stands on its card as it was given, or what went out with it is not known yet: until then nothing of it is changed. */
export const reviewOut = (state: WritesState): boolean => state.card?.place === placeOf("review") || state.sends.some(send => send.kind === "review" && send.state !== "waiting");
/** A note kept for the review, or the one being written, under the line it is about. */
export const noteHtml = (note: Note, out = false) => `<div class="pr-find"><span><b>${uiText("git.pulls.your-note")}</b>${esc(note.text)}</span>${out ? "" : button("note-edit", uiText("git.pulls.note-edit"), { value: lineTarget(note) }) + button("note-drop", uiText("git.pulls.note-drop"), { value: lineTarget(note) })}</div>`;
export const jotHtml = (jot: NonNullable<ReviewDraft["jot"]>) => `<div class="pr-jot" data-pull-anchor="jot"><textarea class="mw-textarea" rows="1" name="note" id="git-pull-note:${esc(lineTarget(jot))}" data-fit data-pull-jot data-pull-anchor="jot-text" aria-label="${uiText("git.pulls.note")}" placeholder="${uiText("git.pulls.note-hint")}">${esc(jot.text)}</textarea><div class="pr-acts">${button("jot-keep", uiText("git.pulls.note-keep"), { look: "secondary" })}${button("jot-close", uiText("git.pulls.note-close"))}</div></div>`;

/** The review with the note being written kept with the rest, unless nothing is written in it. */
export function folded(review: ReviewDraft): ReviewDraft {
  if (!review.jot) return review;
  const { was, ...jot } = review.jot, text = jot.text.trim(), kept = text ? { ...jot, text } : was;
  return { ...review, notes: kept ? [...review.notes, kept] : review.notes, jot: null };
}
/** Notes about a commit that is no longer the last: the line they name may be another one now. */
const moved = (review: ReviewDraft, head: string) => folded(review).notes.filter(note => note.commit !== head);
/** GitHub takes an approval without a word; the other two need one, here or on a line. Every note is about the commit the review is of. */
export const canPost = (review: ReviewDraft, head: string): boolean => (review.verdict === "approve" || Boolean(review.summary.trim()) || folded(review).notes.length > 0) && !moved(review, head).length;
/**
 * Told where the review ends, and under its line as the change is now: there the person sees whether it still fits, and only there can they say
 * that it does. One whose line has left the change can go into the summary instead.
 */
export const movedHtml = (note: Note, inFile = false) => { const act = (name: string, label: string) => button(name, label, { value: lineTarget(note) }); return `<div class="pr-find" data-moved><span>${inFile ? `<b>${uiText("git.pulls.your-note")}</b>` : `<b title="${esc(note.path)}" translate="no">${esc(baseName(note.path))}:${note.line}</b>`}${esc(note.text)}</span>${
  inFile ? act("moved-still", uiText("git.pulls.note-still")) : act("moved-open", uiText("git.pulls.note-open")) + act("moved-sum", uiText("git.pulls.note-sum"))}${act("moved-drop", uiText("git.pulls.note-drop"))}</div>`; };

/** The end of a review asked of the person: the verdict, a word on the whole, and everything goes out as one. */
export function reviewPart(state: WritesState, head: string): string {
  const { review } = state, count = folded(review).notes.length, stale = moved(review, head), below = outgoing(state, "review"), verdicts = [["comment", uiText("git.pulls.verdict.comment-only")], ["approve", uiText("git.pulls.verdict.approve")], ["changes", uiText("git.pulls.verdict.request")]] as const;
  if (!free(state, "review")) return below;
  return `${below}<div class="pr-post">${stale.length ? `<p class="pr-hint">${uiText("git.pulls.note-moved")}</p>${stale.map(note => movedHtml(note)).join("")}` : ""}<textarea class="mw-textarea" rows="1" name="summary" data-fit data-pull-summary data-pull-anchor="summary" aria-label="${uiText("git.pulls.summary")}" placeholder="${uiText("git.pulls.summary-hint")}">${esc(review.summary)}</textarea>
    <div><span class="mw-toggle-group" role="group" aria-label="${uiText("git.pulls.verdict")}">${verdicts.map(([value, label]) => `<button type="button" class="mw-toggle" data-pull-do="verdict" data-value="${value}" aria-pressed="${review.verdict === value}">${label}</button>`).join("")}</span>
    ${button("review", count ? uiText("git.pulls.post-notes", { count }) : uiText("git.pulls.post"), { look: "primary", disabled: !canPost(review, head) || state.card !== null })}</div></div>`;
}
