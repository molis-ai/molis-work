import { escapeHtml as esc, icon, renderStateRing, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bestTaker, checkNameOf, fixBlock, type FixBlock } from "../pull-fix-block.js";
import type { PullFix, PullFixes } from "../pull-fix-schemas.js";
import type { PullDetail, PullMessage } from "../pull-schemas.js";
import { baseName, type WritesState } from "./pull-writes-view.js";

const uiText = globalThis.t, format = globalThis.format;

/** What is being fixed from this page, and whether more can be. */
export interface FixState {
  /** `null` until it is read, and when it cannot be: then nothing is offered. */
  fixes: PullFixes | null;
  /** Being handed over, by its place, and to whom the person said, where several can. */
  starting: string | null;
  startingWith: string | null;
  /** It was refused, could not be stopped, or came to nothing once approved (`said`: in the words of its record): told at its place until the next try. */
  fixTrouble: { readonly place: string; readonly error?: unknown; readonly said?: string } | null;
  /** The commit messages written here, by the fix. */
  readonly messages: Map<string, string>;
  /** What waits for the person's approval in this folder: the fix it commits, or `other`. */
  waits: string | null;
  card: WritesState["card"];
  /** The pull request's branch is in the folder's repository, so it can be switched to. */
  switchable: boolean;
}
export const fixPlace = ({ kind, target }: Pick<PullFix, "kind" | "target">): string => `${kind}:${target}`;
/** Where the card that commits a fix stands. */
export const shipPlace = (fix: Pick<PullFix, "id">): string => `ship:${fix.id}`;
export const goes = (fix: Pick<PullFix, "state">): boolean => fix.state === "running" || fix.state === "waiting";

const button = (name: string, label: string, value: string, look: "ghost" | "secondary" | "primary" = "ghost", disabled = false) =>
  `<button type="button" class="mw-btn mw-btn--${look} mw-btn--sm" data-pull-do="${name}" data-value="${esc(value)}"${disabled ? " disabled" : ""}><span>${label}</span></button>`;

/** Only the person's own open pull request, and only where a plugin that changes files is on. */
const offered = (state: FixState, pull: PullDetail) => pull.mine && pull.state === "open" && state.fixes?.takers.length ? { ...state.fixes, taker: bestTaker(state.fixes.takers, one => one.here)! } : null;

const BLOCKS: Readonly<Record<FixBlock, string>> = { rules: "git.fix.block.rules", unread: "git.fix.block.unread", fork: "git.fix.block.fork", taker: "git.fix.block.taker", folder: "git.fix.block.folder", branch: "git.fix.block.branch", merging: "git.fix.block.merging", behind: "git.fix.block.behind" };
/** Said once over a list of things to fix, when none of them can be from here now; with the step that makes it possible, where there is one. */
export function fixNote(state: FixState, pull: PullDetail): string {
  const with_ = offered(state, pull), block = with_ && fixBlock(pull, with_);
  if (!with_ || !block) return "";
  return `<div class="pr-hid" data-fix-block="${block}">${icon("alert")}<span>${uiText(BLOCKS[block], { executor: with_.taker.title, problem: with_.taker.problem ?? "", branch: pull.head, count: pull.files_total })}</span>${
    block === "branch" && state.switchable ? `<button type="button" data-pull-do="fix-branch" data-value="${esc(pull.head)}">${uiText("git.fix.switch")}</button>` : ""}</div>`;
}

const RINGS: Readonly<Record<PullFix["state"], StateRingState>> = { running: "running", waiting: "answer", succeeded: "done", failed: "failed", gone: "cancelled" };
function told({ executor, state, doing, files, left, commit }: PullFix): string {
  if (state === "waiting") return uiText("git.fix.waiting", { executor });
  if (state === "failed") return uiText("git.fix.failed", { executor });
  if (state === "succeeded" && commit) return uiText(commit.pushed ? "git.fix.pushed" : "git.fix.committed", { executor, commit: commit.id.slice(0, 8) });
  if (state === "succeeded") return !files.length ? uiText("git.fix.nothing", { executor }) : uiText(left.length ? "git.fix.done" : "git.fix.undone", { executor, count: files.length });
  const file = doing?.file ? baseName(doing.file) : "";
  return doing?.kind === "change" && file ? uiText("git.fix.changing", { executor, file }) : doing?.kind === "read" && file ? uiText("git.fix.reading", { executor, file }) : doing?.kind === "command" ? uiText("git.fix.command", { executor }) : uiText("git.fix.running", { executor });
}

/** What a commit of a fix is called until the person says otherwise. */
function messageFor({ kind, target, files }: PullFix): string {
  const names = { files: format.list.text(files.map(baseName)) };
  return kind === "check" ? uiText.text("git.fix.message-check", { name: checkNameOf(target) }) : kind === "note" ? uiText.text("git.fix.message-note", names) : uiText.text("git.fix.message-talk", names);
}
export const messageOf = (state: FixState, fix: PullFix): string => state.messages.get(fix.id) ?? messageFor(fix);

/**
 * Committing what was changed and pushing it, once it is done: the message with its button, and then the platform's card in the same place. A fix
 * that wrote over the person's own changes is theirs to commit.
 */
function shipPart(state: FixState, pull: PullDetail, fix: PullFix, inFile: boolean): { readonly above: string; readonly act: string } {
  const { card } = state, nothing = { above: "", act: "" };
  if (fix.state !== "succeeded" || !fix.left.length || fix.mixed.length || !state.fixes?.local.remote) return nothing;
  if (card?.place === shipPlace(fix)) return card.stage === "sent" || (card.inFile ?? false) !== inFile ? nothing
    : { above: card.stage === "shown" ? `<div class="pr-card" data-pull-card data-pull-anchor="card"></div>` : `<p class="pr-hint" data-pull-anchor="card" role="status">${uiText("git.fix.preparing")}</p>`, act: "" };
  if (state.waits === fix.id) return { above: "", act: button("fix-card", uiText("git.fix.card"), fix.id, "primary", card !== null) };
  // What is not committed goes along to another branch, and would be pushed there.
  if (!pull.here) return { above: `<p class="pr-hint">${uiText("git.fix.ship-branch", { branch: pull.head })}</p>`, act: "" };
  return { above: `<textarea class="mw-textarea" rows="1" data-fit data-fix-message="${esc(fix.id)}" data-pull-anchor="message:${esc(fix.id)}" aria-label="${uiText("git.review.field.message")}">${esc(messageOf(state, fix))}</textarea>${
    state.waits === null ? "" : `<p class="pr-hint">${uiText("git.review.first")}</p>`}`, act: button("fix-ship", uiText("git.fix.ship"), fix.id, "primary", card !== null || state.waits !== null) };
}

/** The button that has it fixed, and under the thing itself how that goes. */
export function fixPart(state: FixState, pull: PullDetail, kind: PullFix["kind"], target: string, inFile = false): { readonly act: string; readonly below: string } {
  const with_ = offered(state, pull), place = fixPlace({ kind, target });
  if (!with_) return { act: "", below: "" };
  // A check is one of a commit: what was done about it on an earlier one is not told of this one, unless it is still to be committed.
  const fix = with_.fixes.find(one => fixPlace(one) === place && one.state !== "gone" && (kind !== "check" || one.head_sha === pull.head_sha || one.left.length > 0)), starting = state.starting === place;
  const look = !fix && kind === "check" ? "primary" : fix ? "ghost" : "secondary", able = with_.takers.filter(taker => taker.problem === null && taker.here), offer = (!fix || !goes(fix)) && fixBlock(pull, with_) === null && !starting && !(fix && state.card?.place === shipPlace(fix));
  // Where several can, each by its name: whom the work goes to is the person's to say.
  const act = !offer ? "" : able.length > 1 ? able.map(({ plugin_id, title }) => button("fix-with", uiText(fix ? "git.fix.again-with" : "git.fix.start-with", { executor: title }), `${plugin_id} ${place}`, look === "primary" ? "secondary" : look, state.starting !== null)).join("")
    : button("fix", uiText(fix ? "git.fix.again" : "git.fix.start"), place, look, state.starting !== null);
  const trouble = state.fixTrouble?.place === place ? `<p class="pr-hint" role="alert" data-fix-trouble></p>` : "";
  if (starting) return { act, below: `<p class="pr-hint" role="status" data-pull-anchor="fix:${esc(place)}">${uiText("git.fix.starting", { executor: with_.takers.find(one => one.plugin_id === state.startingWith)?.title ?? with_.taker.title })}</p>` };
  if (!fix) return { act, below: trouble };
  const files = fix.files.length && !goes(fix) ? `<ul class="pr-quiet">${fix.files.map(path => `<li>${icon("git-compare")}<button type="button" class="pr-at" data-pull-do="fix-file" data-value="${esc(path)}" title="${esc(path)}" translate="no">${esc(baseName(path))}</button></li>`).join("")}</ul>` : "";
  const mixed = fix.mixed.length && !goes(fix) ? `<p class="pr-hint">${uiText("git.fix.mixed", { files: format.list.text(fix.mixed.map(baseName)) })}</p>` : "";
  const beside = fix.beside.length && !goes(fix) ? `<p class="pr-hint">${uiText(fix.beside.length > 5 ? "git.fix.beside-more" : "git.fix.beside", { files: format.list.text(fix.beside.slice(0, 5).map(baseName)), count: fix.beside.length })}</p>` : "";
  const ship = shipPart(state, pull, fix, inFile), sent = state.card?.place === shipPlace(fix) && state.card.stage === "sent";
  return { act, below: `<div class="pr-work" data-pull-anchor="fix:${esc(place)}"><p role="status">${renderStateRing({ state: RINGS[fix.state], size: 16 })}<span>${sent ? uiText("git.fix.shipped") : told(fix)}</span></p>${files}${mixed}${beside}${ship.above}<div class="pr-acts">${ship.act}${
    goes(fix) ? button("fix-stop", uiText("git.fix.stop"), fix.id) : ""}${fix.session ? button("fix-open", uiText(fix.state === "waiting" ? "git.fix.answer" : "git.fix.open"), fix.id, fix.state === "waiting" ? "secondary" : "ghost") : ""}</div>${trouble}</div>` };
}

/** Why a comment that begins with `/molis` is not gone by, for the person whose comment it is or who reads what somebody else tried. */
const NOT_GONE_BY: Readonly<Record<Exclude<NonNullable<PullMessage["note"]>, "own">, string>> = { stranger: "git.notes.stranger", edited: "git.notes.edited", folded: "git.notes.folded", unseen: "git.notes.unseen", empty: "git.notes.empty" };
/**
 * What became of a comment that begins with `/molis`, under it. The person's own that is not begun by itself, or could not be, has the button any other
 * thing to fix has; while they are not gone by here, nothing is said of anybody's.
 */
export function notePart(state: FixState, pull: PullDetail, { id, note, at }: Pick<PullMessage, "id" | "note" | "at">, inFile = false): string {
  const notes = state.fixes?.notes, hint = (words: string) => `<p class="pr-hint" data-pull-note="${esc(id)}">${words}</p>`;
  if (!note || !pull.mine || !notes) return "";
  if (note !== "own") return notes.on ? hint(uiText(NOT_GONE_BY[note])) : "";
  const { act, below } = fixPart(state, pull, "note", id, inFile), taken = notes.taken.find(one => one.id === id);
  if (state.fixes!.fixes.some(fix => fix.kind === "note" && fix.target === id && fix.state !== "gone")) return (act ? `<div class="pr-acts">${act}</div>` : "") + below;
  const coming = !taken && notes.on && notes.since !== null && Date.parse(at) >= Date.parse(notes.since);
  const words = coming ? uiText("git.notes.coming") : taken?.refused ? uiText("git.notes.not-done", { why: taken.refused }) : taken ? uiText("git.notes.unbegun") : notes.on ? uiText("git.notes.before") : "";
  return (words ? hint(words) : "") + (act && !coming ? `<div class="pr-acts">${act}</div>` : "") + below;
}
