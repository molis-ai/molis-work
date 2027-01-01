import { countChangedLines } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { format, listArg, dateArg, say, t as uiText, renderButton, renderStateRing, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {
  AgentPluginOperation,
  AgentReviewDocument,
  AgentReviewRow,
  AgentReviewStatus,
  AgentReviewWords,
  AgentToolOperationReviewDocument,
  ReviewNotice,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { readReviewNotice, readReviewWords, refusedAsUnreadable } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { compareTexts, isOwnedTextRef, isReviewDocumentReadable, isReviewWords, reviewTextChange, type ReviewTextChange } from "@molis-ai/molis-work-plugin-sdk";
import { renderReviewFields, renderTextDiff, reviewChecks, renderOpens } from "./agent-review-diff.js";
import { checkMomentWords } from "./checks-view.js";

/**
 * The Host's review surface: where a user decides whether an Agent's side
 * effect may happen.
 *
 * The session and work-line cards share the proposal renderer here. Only the
 * Host's protected person entries can submit a decision to the review queue.
 */

const wordsHtml = (words: AgentReviewWords, escape: (text: string) => string) => words.map(word => typeof word === "string" ? escape(word) : say(word)).join("");
const wordsText = (words: AgentReviewWords) => readReviewWords(words, text => say.text(text));
/** A queue notice in the viewer's language; a person's own note stays as they wrote it. */
const noticeText = (notice: ReviewNotice | string) => typeof notice === "string" ? notice : readReviewNotice(notice, text => say.text(text));
/** Other conversations under way on the same file, each in the Host's words, in one sentence. */
const concurrentText = (sessions: readonly AgentReviewWords[]) => uiText.text("workbench.agent-review.concurrent", { sessions: listArg(sessions.map(wordsText)) });

/** The plugin operation a row is (batch 109-2), or null for a round's own review or a checkpoint rewind. */
function pluginOperation(row: Pick<AgentReviewRow, "request">): AgentPluginOperation | null {
  const operation = row.request.operation;
  return operation && operation.kind !== "checkpoint-rewind" && operation.session_id === undefined && typeof operation.workspace_id === "string" ? operation as AgentPluginOperation : null;
}

export interface AgentReviewPrimitives {
  escape(value: unknown): string;
  icon(name: string): string;
  formatDate(value: string): string;
  /**
   * Draws one row in the words of the plugin that asked it (batch 109-2 cards are worded by their plugin): the Host runs `draw` with that
   * installation's language files. Absent, a plugin's words show as the platform's "cannot be shown".
   */
  rowWords?(row: AgentReviewRow, draw: () => string): string;
  /** The rows' space still runs commands under the efficient workspace tier: a record the tier answered offers 「改回谨慎」. */
  commandTierOn?: boolean;
}

export type { AgentReviewRow } from "@molis-ai/molis-work-contracts/services/agent-host";

export interface AgentReviewSurfaceModel {
  readonly rows: readonly AgentReviewRow[];
  readonly primitives: AgentReviewPrimitives;
}

export const AGENT_REVIEW_STYLES = `
.agent-review { min-width:0; padding:12px; border-top:1px solid var(--line); }
.agent-review-row { min-width:0; margin-bottom:16px; font-size:12px; line-height:1.6; }
.agent-review-row[data-agent-review-phase=pending] { padding:12px 16px; border:1px solid var(--line); border-radius:10px; background:var(--paper); box-shadow:var(--lift-1),inset 0 1px 0 var(--edge-highlight,transparent); }
.agent-review-head { display:flex; flex-wrap:wrap; align-items:center; gap:4px 12px; color:var(--muted); }
.agent-review-head svg { width:14px; height:14px; }
.agent-review-row:has(> details) { margin-bottom:4px; }
.agent-review-row > details > summary { display:flex; align-items:center; gap:8px; min-height:30px; padding:4px 8px; border-radius:6px; list-style:none; cursor:pointer; }
.agent-review-row > details > summary::-webkit-details-marker { display:none; }
.agent-review-row > details > summary:hover { background:var(--nav-hover, var(--rail)); }
.agent-review-row > details > summary .agent-review-head { flex:1 1 auto; min-width:0; flex-wrap:wrap; }
.agent-review-row > details > summary .agent-review-head .mw-status,.agent-review-row > details > summary .agent-review-head time { flex:none; }
.agent-review-row > details[open] { padding-bottom:8px; }
.agent-review-plugin { flex:none; color:var(--muted); font-size:12px; white-space:nowrap; }
.agent-review-title { min-width:0; color:var(--ink); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:100%; }
.agent-review-title--code { font:12px/1.6 var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); }
.agent-review-head time { margin-left:auto; font-size:11px; }
.agent-review-doc { margin:12px 0; overflow-wrap:anywhere; }
.agent-review-doc pre,.agent-review-full pre { max-height:360px; overflow:auto; white-space:pre; padding:8px; background:var(--rail); border-radius:var(--radius-control); font-size:12px; }
.agent-review-doc details { margin-top:8px; }
.agent-review-doc details > summary { cursor:pointer; color:var(--muted); font-size:12px; }
.agent-review-doc dl { display:grid; grid-template-columns:max-content minmax(0,1fr); gap:4px 12px; margin:8px 0 0; }
.agent-review-doc > dl + .mw-btn,.agent-review-doc > .mw-btn + .mw-field { margin-top:12px; }
.agent-review-doc dt { color:var(--muted); }
.agent-review-doc dd { margin:0; }
.agent-review-fields dd { white-space:pre-wrap; max-height:220px; overflow:auto; }
.agent-review-doc .agent-review-text { margin-top:0; }
.agent-review-doc .agent-review-text > summary { color:inherit; font-size:inherit; }
.agent-review-text__body { margin-top:4px; max-height:320px; overflow:auto; white-space:pre-wrap; }
.agent-review-target { color:var(--ink); }
.agent-review-meta { color:var(--muted); margin:4px 0 0; }
.agent-review-concurrent { margin:8px 0 0; padding:8px 8px; border-radius:6px; color:var(--ink); background:color-mix(in srgb, var(--amber) 14%, transparent); }
.agent-review-grants { margin:8px 0 0; padding:8px 12px; border-radius:6px; color:var(--ink); background:color-mix(in srgb, var(--amber) 14%, transparent); }
.agent-review-grants p { margin:0; }
.agent-review-grants ul { margin:4px 0 0; padding:0; list-style:none; display:grid; gap:4px; }
.agent-review-grants code { font:12px/1.6 var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); word-break:break-all; }
.agent-review-background { margin:8px 0 0; padding:8px 8px; border-radius:6px; color:var(--ink); background:color-mix(in srgb, var(--accent) 10%, transparent); }
.agent-review-warning { margin:8px 0 0; padding:8px 12px; border-radius:6px; color:var(--ink); background:var(--amber-soft); font-size:13px; }
.agent-review-command { white-space:pre-wrap !important; word-break:break-word; font:12px/1.6 var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); color:var(--ink); }
.agent-review-prompt { color:var(--muted); user-select:none; }
.agent-review-file { display:flex; flex-wrap:wrap; align-items:baseline; gap:8px; margin:0; font:12px/1.6 var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); }
.agent-review-doc section > .agent-review-file { margin-top:12px; }
.agent-review-doc > .agent-review-changed { margin-top:0; padding-bottom:8px; border-top:1px solid var(--line); }
.agent-review-doc > :not(.agent-review-changed) + .agent-review-changed { margin-top:12px; }
.agent-review-changed > summary.agent-review-file { align-items:center; min-height:36px; color:var(--ink); list-style:none; }
.agent-review-changed > summary::-webkit-details-marker { display:none; }
.agent-review-row > details > summary::before,.agent-review-changed > summary::before { content:""; flex:none; width:5px; height:5px; margin:0 4px 0 1px; border-right:1.5px solid var(--faint, var(--muted)); border-bottom:1.5px solid var(--faint, var(--muted)); transform:rotate(-45deg); transition:transform 130ms var(--ease-quint); }
.agent-review-row > details[open] > summary::before,.agent-review-changed[open] > summary::before { transform:rotate(45deg); }
.agent-review-tag { font-family:inherit; font-size:11px; padding:0 8px; border-radius:999px; background:var(--rail); color:var(--muted); }
.agent-review-count[data-added] { color:var(--green); }
.agent-review-count[data-removed] { color:var(--red); }
.agent-review-diff-wrap { margin-top:8px; max-height:420px; overflow:auto; border:1px solid var(--line); border-radius:8px; }
.agent-review-diff { width:100%; border-collapse:collapse; font:12px/1.55 var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); }
.agent-review-diff td { padding:0 8px; vertical-align:top; white-space:pre; }
.agent-review-ln { width:1%; min-width:28px; text-align:right; color:var(--muted); user-select:none; opacity:.7; }
.agent-review-code { width:100%; }
.agent-review-sign { display:inline-block; width:1.2em; color:var(--muted); user-select:none; }
.agent-review-diff tr[data-diff=insert] { background:color-mix(in srgb, var(--green) 11%, transparent); }
.agent-review-diff tr[data-diff=delete] { background:color-mix(in srgb, var(--red) 10%, transparent); }
.agent-review-diff tr[data-diff=insert] .agent-review-sign { color:var(--green); }
.agent-review-diff tr[data-diff=delete] .agent-review-sign { color:var(--red); }
.agent-review-gap td { color:var(--muted); background:var(--rail); text-align:center; font-family:inherit; padding:4px 8px; }
.agent-review-actions { display:flex; justify-content:flex-end; align-items:center; flex-wrap:wrap; gap:8px; }
.agent-review-actions [data-agent-review-approve]:focus::after { content:"↵"; margin-left:8px; font-size:11px; opacity:.72; }
.agent-review-remember { display:inline-flex; align-items:center; gap:8px; margin-right:auto; color:var(--muted); font-size:12px; cursor:pointer; }
.agent-review-remember input { margin:0; }
.agent-review-rule { color:var(--muted); }
.agent-review-rule [data-agent-review-tier-off] { margin-inline-start:8px; }
.agent-review-feedback { margin-block:12px; }
.agent-review-feedback .mw-field__label { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
/* Optional feedback stays one line until someone starts writing, so approve stays within reach. */
.agent-review-feedback textarea { min-height:36px; height:36px; resize:none; transition:none; }
.agent-review-feedback textarea:focus,.agent-review-feedback textarea:not(:placeholder-shown) { height:84px; resize:vertical; }
.agent-review-feedback .mw-field__hint { display:none; }
.agent-review-feedback:focus-within .mw-field__hint,.agent-review-feedback:has(textarea:not(:placeholder-shown)) .mw-field__hint { display:block; }
.agent-review-error { color:var(--ink); border-left:2px solid var(--muted); padding-left:8px; }
/* 105-1b scheme D (docs/design/batch-review-105-1b, drawn after #3226): a round's line, then one raised sheet with one card at a time.
   Held apart by space and layered shadow, never by rules or tints; the default answer is filled, a chosen one ringed in ink. */
.agent-review-deck { container:agent-review-deck / inline-size; display:grid; grid-template-columns:minmax(0,1fr); gap:6px; min-width:0; margin-bottom:16px; font-size:13px; line-height:1.6; }
.agent-review-deck__head { display:flex; align-items:center; gap:2px 10px; min-width:0; min-height:30px; }
.agent-review-deck__mark { display:grid; place-items:center; flex:none; width:16px; }
.agent-review-deck__mark .mw-state-ring { width:14px; height:14px; }
.agent-review-deck__title { margin:0; min-width:0; font-size:13px; font-weight:var(--weight-title,600); line-height:1.5; }
.agent-review-deck__chosen { flex:none; color:var(--muted); font-size:13px; white-space:nowrap; }
.agent-review-deck__gap { flex:1; }
.agent-review-deck__head [data-deck-fold] { flex:none; margin:-6px -6px -6px 0; }
.agent-review-deck__head [data-deck-fold] svg { transition:transform var(--dur-move) var(--ease-quint); }
.agent-review-deck__head [data-deck-fold][aria-expanded=false] svg { transform:rotate(180deg); }
.agent-review-deck__status { margin:0 0 0 26px; color:var(--muted); font-size:13px; }
.agent-review-deck__status[data-follow-head] { color:var(--ink); }
.agent-review-deck__body { display:grid; grid-template-columns:minmax(0,1fr); min-width:0; }
.agent-review-deck__sheet { display:grid; grid-template-columns:minmax(0,1fr); gap:12px; min-width:0; margin:4px 0 6px; padding:20px 22px; border-radius:var(--r-dialog,16px); background:var(--paper); box-shadow:var(--lift-2),inset 0 1px 0 var(--edge-highlight,transparent); outline:none; }
.agent-review-deck__sheet:focus-visible,.agent-review-deck__sheet:has(> .agent-review-card:focus-visible) { box-shadow:0 0 0 2px var(--accent),var(--lift-2); }
.agent-review-deck__sheet:focus-visible,.agent-review-card:focus-visible { outline:none; }
.agent-review-deck [hidden] { display:none !important; }
.agent-review-card { display:grid; grid-template-columns:minmax(0,1fr); gap:12px; min-width:0; margin:0; padding:0; border:0; border-radius:10px; background:none; box-shadow:none; font-size:13px; line-height:1.6; outline:none; }
.agent-review-card.is-turning-next,.agent-review-sum.is-turning-next { animation:agent-review-turn-next var(--dur-move) var(--ease-quint) both; }
.agent-review-card.is-turning-back,.agent-review-sum.is-turning-back { animation:agent-review-turn-back var(--dur-move) var(--ease-quint) both; }
@keyframes agent-review-turn-next { from { opacity:0; transform:translateX(12px); } }
@keyframes agent-review-turn-back { from { opacity:0; transform:translateX(-12px); } }
.agent-review-card__org { display:flex; flex-wrap:wrap; align-items:center; gap:2px 6px; margin:0; color:var(--muted); font-size:13px; line-height:1.5; }
.agent-review-card__org svg { flex:none; width:14px; height:14px; }
.agent-review-card__org[data-tone=danger] { color:var(--red); }
.agent-review-card__org .agent-review-plugin { margin-left:auto; }
.agent-review-card__q { margin:-6px 0 0; min-width:0; font-size:15px; font-weight:var(--weight-title,600); line-height:1.5; overflow-wrap:anywhere; }
.agent-review-card__code { font:500 14.5px/1.5 var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); overflow-wrap:anywhere; }
.agent-review-card__count { margin-left:10px; color:var(--muted); font:400 13px var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); white-space:nowrap; }
.agent-review-card > .agent-review-error,.agent-review-card > .agent-review-warning,.agent-review-card > .agent-review-concurrent,.agent-review-card > .mw-checks { margin:0; font-size:13px; }
.agent-review-card__tools { display:flex; flex-wrap:wrap; gap:6px; margin:-8px 0 0 -8px; }
.agent-review-card__tools [data-deck-more] svg { transition:transform var(--dur-move) var(--ease-quint); }
.agent-review-card__tools [data-deck-more][aria-expanded=true] svg { transform:rotate(180deg); }
.agent-review-card__more { min-width:0; padding:12px 16px; border-radius:13px; background:var(--control-fill); font-size:13px; }
.agent-review-card > .agent-review-doc,.agent-review-card__more > .agent-review-doc { margin:0; }
.agent-review-card__more .agent-review-diff-wrap { border:0; background:var(--paper); }
.agent-review-card__current { display:flex; align-items:center; gap:6px; margin:-4px 0 0; color:var(--muted); font-size:13px; }
.agent-review-card__returned { display:grid; gap:4px; padding:12px 16px; border-radius:13px; background:var(--control-fill); font-size:13px; animation:agent-review-rise var(--dur-arrive) var(--ease-quint) both; }
@keyframes agent-review-rise { from { opacity:0; transform:translateY(6px); } }
.agent-review-card__returned p { margin:0; }
.agent-review-card__returned p::before { content:""; display:inline-block; width:6px; height:6px; margin:0 8px 1px 0; border-radius:50%; background:var(--amber); vertical-align:middle; }
.agent-review-card__returned dl { display:grid; grid-template-columns:max-content minmax(0,1fr); gap:2px 12px; margin:0; }
.agent-review-card__returned dt { color:var(--muted); }
.agent-review-card__returned dd { margin:0; font:12px/1.7 var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); overflow-wrap:anywhere; }
.agent-review-card__answers { display:grid; gap:8px; margin-top:2px; }
.agent-review-op { display:flex; align-items:center; gap:12px; width:100%; min-height:48px; padding:10px 14px; border:0; border-radius:11px; background:var(--paper); box-shadow:inset 0 0 0 1px var(--control-border); color:var(--ink); font:inherit; text-align:left; cursor:pointer; transition:background-color var(--dur-hover) var(--ease-quint),box-shadow var(--dur-hover) var(--ease-quint); }
.agent-review-op:hover:not(:disabled) { background:var(--nav-hover); }
.agent-review-op:focus-visible { outline:var(--focus-stroke); outline-offset:2px; }
.agent-review-op:disabled { cursor:default; opacity:.55; }
.agent-review-op.is-default { background:var(--action); box-shadow:none; color:var(--action-ink); }
.agent-review-op.is-default:hover:not(:disabled) { background:var(--action-hover,var(--action)); }
.agent-review-op[aria-pressed=true] { box-shadow:inset 0 0 0 1.5px var(--ink); }
.agent-review-op.is-danger .agent-review-op__title { color:var(--red); }
.agent-review-op__text { display:grid; flex:1; gap:1px; min-width:0; }
.agent-review-op__title { display:flex; flex-wrap:wrap; align-items:center; gap:2px 8px; font-size:13px; font-weight:var(--weight-control,500); line-height:1.45; }
.agent-review-op small { font-size:12px; line-height:1.5; opacity:.9; }
.agent-review-op__rec { padding:0 6px; border-radius:var(--r-tag,6px); background:color-mix(in srgb, currentColor 8%, transparent); font-size:11px; font-weight:400; line-height:18px; }
.agent-review-op__key { display:grid; place-items:center; flex:none; min-width:18px; height:18px; padding:0 4px; border-radius:5px; color:inherit; background:transparent; border:1px solid color-mix(in srgb, currentColor 36%, transparent); font:500 11px/18px var(--font-mono); }
.agent-review-op__on { display:none; place-items:center; flex:none; width:18px; }
.agent-review-op__on svg { width:15px; height:15px; }
.agent-review-op[aria-pressed=true] .agent-review-op__key { display:none; }
.agent-review-op[aria-pressed=true] .agent-review-op__on { display:grid; }
.agent-review-other { display:grid; min-height:46px; padding:4px 4px 8px 14px; border-radius:11px; box-shadow:inset 0 0 0 1px var(--control-border); color:var(--muted); transition:box-shadow var(--dur-hover) var(--ease-quint); }
.agent-review-other:focus-within { box-shadow:inset 0 0 0 1px var(--control-ring); }
.agent-review-other.is-on { box-shadow:inset 0 0 0 1.5px var(--ink); }
.agent-review-other__line { display:flex; align-items:flex-start; gap:10px; min-width:0; }
.agent-review-other__line > svg { flex:none; width:15px; height:15px; margin-top:10px; }
.agent-review-other__line > .mw-btn { flex:none; }
.agent-review-other textarea.agent-review-other__input { flex:1; min-width:0; min-height:34px; --fit-max:160px; padding:7px 0; border:0; border-radius:0; background:none; box-shadow:none; color:var(--ink); font:inherit; font-size:13px; line-height:1.45; }
.agent-review-other textarea.agent-review-other__input:focus-visible { outline:none; }
.agent-review-other__input::placeholder { color:var(--muted); }
.agent-review-other > small { padding-left:25px; font-size:12px; line-height:1.5; }
.agent-review-group { display:grid; gap:2px; max-height:min(44vh,360px); margin:0 -8px; padding:0; overflow:auto; list-style:none; }
.agent-review-group > li { min-width:0; padding:2px 8px 4px; border-radius:var(--r-row,10px); }
.agent-review-group > li:hover { background:var(--nav-hover); }
.agent-review-group__item { display:flex; align-items:flex-start; gap:10px; min-height:32px; padding:5px 0; cursor:pointer; }
.agent-review-group__item input { flex:none; margin-top:3px; }
.agent-review-group__name { min-width:0; overflow-wrap:anywhere; }
.agent-review-group__item:has(input:not(:checked)) .agent-review-group__name { color:var(--muted); text-decoration:line-through; }
.agent-review-group details { padding-left:24px; color:var(--muted); font-size:12px; }
.agent-review-group summary { cursor:pointer; }
.agent-review-group__count { margin:-4px 0 0; color:var(--muted); font-size:13px; }
.agent-review-deck__foot { display:flex; flex-wrap:wrap; align-items:center; gap:6px; min-width:0; margin:2px -8px -6px; }
.agent-review-deck__foot > .mw-btn--ghost:last-child { flex:none; margin-left:auto; }
.agent-review-deck__foot .mw-btn[aria-pressed=true] { background:var(--nav-active); color:var(--ink); }
.agent-review-pager { display:flex; align-items:center; gap:2px; min-width:0; }
.agent-review-pager__n { min-width:40px; color:var(--muted); font-size:13px; font-variant-numeric:tabular-nums; text-align:center; white-space:nowrap; }
.agent-review-pager__marks { display:inline-flex; flex-wrap:wrap; gap:2px; margin-left:6px; }
.agent-review-pager__mark { display:grid; place-items:center; width:24px; height:24px; padding:0; border:0; border-radius:7px; background:none; cursor:pointer; transition:background-color var(--dur-hover) var(--ease-quint); }
.agent-review-pager__mark:hover { background:var(--nav-hover); }
.agent-review-pager__mark:focus-visible { outline:var(--focus-stroke); outline-offset:1px; }
.agent-review-pager__mark[aria-current=step] { background:var(--paper); box-shadow:var(--lift-1); }
.agent-review-pager__mark .mw-state-ring,.agent-review-sum__lead .mw-state-ring { width:14px; height:14px; }
@media (pointer: coarse) { .agent-review-pager__mark { width:44px; height:44px; } }
.agent-review-sum .agent-review-card__q { margin:0; }
.agent-review-sum__hint { margin:-8px 0 0; color:var(--muted); font-size:13px; }
.agent-review-sum__list { display:grid; margin:0 -10px; }
.agent-review-sum__row { position:relative; display:grid; grid-template-columns:24px minmax(0,1fr) auto; align-items:center; gap:0 10px; width:100%; min-height:46px; padding:6px 10px; border:0; border-radius:var(--r-row,10px); background:none; color:var(--ink); font:inherit; text-align:left; cursor:pointer; transition:background-color var(--dur-hover) var(--ease-quint); }
.agent-review-sum__list > :not(:last-child) > .agent-review-sum__row::after { content:""; position:absolute; left:44px; right:10px; bottom:0; height:1px; background:color-mix(in srgb, var(--ink) 5%, transparent); }
.agent-review-sum__row:hover:not(:disabled) { background:var(--nav-hover); }
.agent-review-sum__row:focus-visible { outline:var(--focus-stroke); outline-offset:-2px; }
.agent-review-sum__row:disabled { cursor:default; }
.agent-review-sum__lead { display:grid; place-items:center; }
.agent-review-sum__name { min-width:0; font-size:13px; font-weight:var(--weight-control,500); line-height:1.5; overflow-wrap:anywhere; }
.agent-review-sum__name .agent-review-card__code { font-size:13px; }
.agent-review-sum__name .agent-review-card__count { font-size:12px; }
.agent-review-sum__name small { display:block; color:var(--muted); font-size:12px; font-weight:400; }
.agent-review-sum__choice { color:var(--muted); font-size:13px; white-space:nowrap; }
.agent-review-sum__choice[data-tone=danger],.agent-review-sum__line [data-tone=danger] { color:var(--red); }
.agent-review-sum__line { margin:0; font-size:13px; font-weight:var(--weight-control,500); font-variant-numeric:tabular-nums; }
@container agent-review-deck (max-width: 520px) {
  .agent-review-deck__sheet { padding:16px; border-radius:var(--r-sheet,14px); }
  .agent-review-sum__row { grid-template-columns:24px minmax(0,1fr); }
  .agent-review-sum__choice { grid-column:2; white-space:normal; }
}
@media (prefers-reduced-motion: reduce) {
  .agent-review-card[class*=is-turning],.agent-review-sum[class*=is-turning],.agent-review-card__returned { animation:none; }
  .agent-review-op,.agent-review-other,.agent-review-pager__mark,.agent-review-sum__row,.agent-review-deck__head [data-deck-fold] svg,.agent-review-card__tools [data-deck-more] svg { transition:none; }
}
`;

/**
 * What a row is really in, once the receipt is taken into account.
 *
 * `approved` and `done` are different states and the surface must not merge
 * them: an approval is permission for something to happen, not the thing
 * happening. A row stays `approved` until the Runtime returns a real receipt.
 */
export type AgentReviewPhase =
  | "reconcile"
  /** Never known to have happened or not; a person looked and went on (`AgentReviewReceipt.acknowledged`). */
  | "unconfirmed"
  | "pending"
  | "approved"
  | "done"
  | "failed"
  | "rejected"
  | "cancelled";

export function reviewPhase(row: Pick<AgentReviewRow, "receipt">): AgentReviewPhase {
  if (row.receipt?.effect_uncertain) return row.receipt.acknowledged ? "unconfirmed" : "reconcile";
  const status: AgentReviewStatus = row.receipt?.status ?? "pending";
  if (status !== "approved") return status;
  if (row.receipt?.effect_error !== null && row.receipt?.effect_error !== undefined) return "failed";
  return row.receipt?.effect_settled === true ? "done" : "approved";
}

/** Only a pending item can still be decided; one that cannot be read can only be rejected. Everything else is settled history. */
export function isDecidable(row: AgentReviewRow, readable = isReviewDocumentReadable(row.request.document)): boolean {
  return reviewPhase(row) === "pending" && (readable && row.decisions.approve.available || row.decisions.reject.available);
}

const SOURCE_WORD = {
  ai: "workbench.agent-review.source-ai",
  policy: "workbench.agent-review.source-policy",
  person: "workbench.agent-review.source-person",
} as const;
const RESTORE_WORD = {
  create: "workbench.agent-review.restore-create",
  delete: "workbench.agent-review.restore-delete",
  restore: "workbench.agent-review.restore-text",
} as const;
const PHASE_MARK: Record<AgentReviewPhase, { state: StateRingState; tone: string; label: string }> = {
  reconcile: { state: "verify", tone: "blocked", get label() { return uiText.text("workbench.agent-review.reconcile"); } },
  pending: { state: "approval", tone: "attention", get label() { return uiText.text("workbench.agent-review.pending"); } },
  approved: { state: "waiting", tone: "progress", get label() { return uiText.text("workbench.agent-review.approved-pending"); } },
  unconfirmed: { state: "interrupted", tone: "idle", get label() { return uiText.text("workbench.agent-review.unconfirmed"); } },
  done: { state: "done", tone: "done", get label() { return uiText.text("workbench.agent-review.completed"); } },
  failed: { state: "failed", tone: "blocked", get label() { return uiText.text("workbench.agent-review.approved-failed"); } },
  rejected: { state: "cancelled", tone: "blocked", get label() { return uiText.text("workbench.agent-review.rejected"); } },
  cancelled: { state: "cancelled", tone: "idle", get label() { return uiText.text("workbench.agent-review.withdrawn"); } },
};

export function renderAgentReviewSurface(model: AgentReviewSurfaceModel): string {
  const { primitives: p } = model;
  if (model.rows.length === 0) {
    return `<section class="agent-review" data-agent-review>
      <div class="mw-empty" data-agent-review-empty><span class="mw-empty__mark">${p.icon("check")}</span><p>${p.escape(uiText.text("workbench.agent-review.empty"))}</p></div>
    </section>`;
  }
  // Pending asks from one external session sit at the foot of its transcript and stay in arrival order: a second ask arrives below the first, never above it.
  const sessionOf = (row: AgentReviewRow) => reviewPriority(row) === 0 && row.request.operation?.kind === "external-session" ? row.request.operation.session_id ?? "" : "";
  const sessionLatest = new Map<string, string>();
  for (const row of model.rows) {
    const session = sessionOf(row);
    if (session && (!sessionLatest.has(session) || row.request.requested_at.localeCompare(sessionLatest.get(session)!) > 0)) sessionLatest.set(session, row.request.requested_at);
  }
  const groupAt = (row: AgentReviewRow) => { const session = sessionOf(row); return session ? sessionLatest.get(session)! : row.request.requested_at; };
  const sorted = [...model.rows].sort((a, b) =>
    reviewPriority(a) - reviewPriority(b)
    || groupAt(b).localeCompare(groupAt(a))
    || sessionOf(a).localeCompare(sessionOf(b))
    || (sessionOf(a) ? a.request.requested_at.localeCompare(b.request.requested_at) : b.request.requested_at.localeCompare(a.request.requested_at)),
  );
  // 105-1b scheme D: what a round still asks of the person is decided one card at a time, the round's cards kept together.
  const decks = new Map<string, AgentReviewRow[]>();
  for (const row of sorted) { const deck = deckOf(row); if (deck) decks.set(deck, [...decks.get(deck) ?? [], row]); }
  const drawn = new Set<string>();
  return `<section class="agent-review" data-agent-review>
    ${sorted.map((row) => {
      const deck = deckOf(row);
      if (!deck) return p.rowWords ? p.rowWords(row, () => renderRow(row, p)) : renderRow(row, p);
      if (drawn.has(deck)) return "";
      drawn.add(deck);
      return renderDeck(deck, decks.get(deck)!, p);
    }).join("")}
  </section>`;
}

/**
 * The deck a proposal the person can still decide is in: its round's. Work a plugin hands to another one outside a round has one of its own, with the
 * same answers as when a round hands it over, and so has what another tool asks in a session of the person's. Any other Host operation with no round keeps its own card: there is no round to answer.
 */
function deckOf(row: AgentReviewRow): string | undefined {
  if (reviewPhase(row) !== "pending" || !isDecidable(row)) return undefined;
  const { run, operation, review_id } = row.request;
  return run?.run_id ?? (operation?.kind === "hand-work" || operation?.kind === "external-session" ? review_id : undefined);
}

/** One choice a round's card offers (105-1b scheme D). Nothing is chosen in advance; `later` and the note line are the client's. */
type DeckChoice = "approve" | "always" | "sends" | "files" | "no-more" | "skip" | "fix";
interface DeckOption { readonly value: DeckChoice; readonly title: string; readonly description: string; readonly recommended?: boolean; readonly danger?: boolean; readonly attrs: string }

/** A round's comment goes back to the round: the kinds that already took a refusal's reason (W5-01-CODING-48). */
const takesNote = (row: AgentReviewRow) => Boolean(row.request.run) && ["text-edit", "command", "tool-operation", "mcp"].includes(row.request.document.kind);
/** Whether a part of a round's work may go to another plugin (S-agent-handover): the answers are worded for that. */
const handsOver = (document: AgentReviewDocument): document is AgentToolOperationReviewDocument => document.kind === "tool-operation" && document.tool === "delegate-work";
/** Files the approved operation removes, from the document's own structure (a deleted file has no text after), never from its words. */
function deletedFiles(document: AgentReviewDocument): number {
  if (!isReviewDocumentReadable(document)) return 0;
  return document.kind === "file-changes" ? document.files.filter(file => file.after_text === null).length
    : document.kind === "rewind" ? document.files.filter(file => file.change === "delete").length : 0;
}
const DECK_RINGS: readonly StateRingState[] = ["idle", "done", "cancelled", "paused", "approval", "saving"];

/**
 * A round's pending proposals as one deck: the round's line (「这一轮等你处理 N 项」, how many are chosen, fold), then one card at a time.
 * Every card is drawn here and the client shows the one being decided: the person's choices, the page, the fold and the note line live
 * in the page, so a refresh redraws the same deck and the client lays them back on (browser/agent-review/). With more than one
 * card there is a pager with one mark per card and a summary that submits the chosen cards together; with one, a choice submits it.
 */
function renderDeck(deck: string, rows: readonly AgentReviewRow[], p: AgentReviewPrimitives): string {
  const items = [...rows].sort((a, b) => a.request.requested_at.localeCompare(b.request.requested_at) || a.request.review_id.localeCompare(b.request.review_id));
  const groups = items.map(askedTogether), leads = groups.map(group => group[0]!);
  const many = groups.length > 1, id = (part: string) => p.escape(`agent-review-${part}-${deck}`);
  const word = (key: string, values?: Record<string, string | number>) => p.escape(uiText.text(key, values));
  const inWords = (row: AgentReviewRow, draw: () => string): string => p.rowWords ? p.rowWords(row, draw) : draw();
  const questions = new Map(groups.map(group => [group[0]!.request.review_id, inWords(group[0]!, () => deckQuestion(group[0]!, p, group.length))]));
  const cards = groups.map((group, index) => inWords(group[0]!, () => renderDeckCard(group[0]!, questions.get(group[0]!.request.review_id)!, index > 0, p, group.length > 1 ? group : undefined))).join("");
  const later = renderButton({ variant: "ghost", icon: "clock", label: uiText.text("workbench.agent-review.deck-later"),
    attrs: { "data-deck-choice": "later", "data-deck-key": "later", "aria-pressed": "false", title: uiText.text("workbench.agent-review.deck-later-title") } });
  const pager = many ? `<nav class="agent-review-pager" aria-label="${word("workbench.agent-review.deck-pager")}">
      ${renderButton({ variant: "ghost", iconOnly: true, icon: "chevron-left", label: uiText.text("workbench.agent-review.deck-prev"), disabled: true, attrs: { "data-deck-page": "prev", "data-deck-key": "prev", "aria-keyshortcuts": "ArrowLeft" } })}
      <span class="agent-review-pager__n" data-deck-n>${word("workbench.agent-review.deck-page", { i: 1, n: groups.length })}</span>
      ${renderButton({ variant: "ghost", iconOnly: true, icon: "chevron-right", label: uiText.text("workbench.agent-review.deck-next"), attrs: { "data-deck-page": "next", "data-deck-key": "next", "aria-keyshortcuts": "ArrowRight" } })}
      <span class="agent-review-pager__marks">${leads.map(row => `<button type="button" class="agent-review-pager__mark" data-deck-goto="${p.escape(row.request.review_id)}" data-deck-key="pip:${p.escape(row.request.review_id)}">${renderStateRing({ state: "idle" })}</button>`).join("")}</span>
    </nav>` : "";
  const summary = many ? `<section class="agent-review-deck__sheet agent-review-sum" data-follow-head data-deck-summary data-deck-key="summary" tabindex="-1" aria-labelledby="${id("sum")}" hidden>
      <h4 class="agent-review-card__q" id="${id("sum")}">${word("workbench.agent-review.deck-sum-title")}</h4>
      <p class="agent-review-sum__hint">${word("workbench.agent-review.deck-sum-hint")}</p>
      <div class="agent-review-sum__list" role="list">${leads.map(row => `<div role="listitem"><button type="button" class="agent-review-sum__row" data-deck-goto="${p.escape(row.request.review_id)}" data-deck-key="sum:${p.escape(row.request.review_id)}"><span class="agent-review-sum__lead" data-deck-sum-ring>${renderStateRing({ state: "idle" })}</span><span class="agent-review-sum__name">${questions.get(row.request.review_id)}<small data-deck-sum-note hidden></small></span><span class="agent-review-sum__choice" data-deck-sum-choice></span></button></div>`).join("")}</div>
      <p class="agent-review-sum__line" data-deck-line role="status" aria-live="polite"></p>
      <div class="agent-review-deck__foot">${renderButton({ variant: "ghost", icon: "chevron-left", label: uiText.text("workbench.agent-review.deck-back"), attrs: { "data-deck-page": "back", "data-deck-key": "back" } })}<span class="agent-review-deck__gap"></span>${renderButton({ variant: "primary", label: uiText.text("workbench.agent-review.deck-submit", { n: 0 }), key: "⌘↵", disabled: true, attrs: { "data-deck-submit": "", "data-deck-key": "submit", "aria-keyshortcuts": "Meta+Enter Control+Enter" } })}</div>
    </section>` : "";
  return `<section class="agent-review-deck" data-agent-review-deck="${p.escape(deck)}" aria-labelledby="${id("deck")}">
    <header class="agent-review-deck__head">
      <span class="agent-review-deck__mark">${renderStateRing({ state: "approval" })}</span>
      <h3 class="agent-review-deck__title" id="${id("deck")}">${rows[0]!.request.run ? word("workbench.agent-review.deck-title", { n: groups.length }) : word(rows[0]!.request.operation?.kind === "external-session" ? "workbench.sessions.control.asking" : "workbench.assistant-review.hand-over-kind")}</h3>
      <span class="agent-review-deck__chosen" data-deck-chosen hidden></span>
      <span class="agent-review-deck__gap"></span>
      ${renderButton({ variant: "ghost", iconOnly: true, icon: "chevron-up", label: uiText.text("workbench.agent-review.deck-collapse"), attrs: { "data-deck-fold": "", "data-deck-key": "fold", "aria-expanded": "true", "aria-controls": id("body"), "aria-keyshortcuts": "Escape" } })}
    </header>
    <p class="agent-review-deck__status" data-deck-status hidden></p>
    <div class="agent-review-deck__body" id="${id("body")}" data-deck-body>
      <div class="agent-review-deck__sheet" data-follow-head data-deck-sheet>${cards}<div class="agent-review-deck__foot">${pager}<span class="agent-review-deck__gap"></span>${later}</div></div>
      ${summary}
    </div>
    <template data-deck-rings>${DECK_RINGS.map(state => renderStateRing({ state })).join("")}</template>
  </section>`;
}

/** What one card asks about: its own thing, and the same done to others by later steps of that reply, each a row of the card under its step (decision 143 ③). */
function askedTogether(row: AgentReviewRow): AgentReviewRow[] {
  const { later = [], ...request } = row.request, { document, reference } = request;
  if (!later.length || document.kind !== "tool-operation" || !isReviewDocumentReadable(document) || !row.decisions.approve.available || !row.decisions.reject.available) return [row];
  return [row, ...later.map(step => ({ ...row, request: { ...request, review_id: step.step_id, reference: { ...reference, version: step.version }, document: step.document } }))];
}

/** What tells each of them from the others: the fields that differ, as they read; where none does, only its number. */
function togetherNames(rows: readonly AgentReviewRow[], p: AgentReviewPrimitives): string[] {
  const fields = rows.map(({ request: { document } }) => document.kind === "tool-operation" ? document.fields.filter(field => field.format === undefined)
    .map(field => ({ key: field.key + JSON.stringify(field.label_text), label: wordsHtml(field.label_text, p.escape), value: field.value_text ? wordsHtml(field.value_text, p.escape) : p.escape(field.value) })) : []);
  const same = (key: string, value: string) => fields.every(row => row.some(field => field.key === key && field.value === value));
  return fields.map((row, index) => row.filter(({ key, value }) => value && !same(key, value)).slice(0, 2).map(({ label, value }) => `${label} ${value}`).join(" · ")
    || p.escape(uiText.text("workbench.agent-review.group-nth", { n: index + 1 })));
}

/** The things one card asks about, each with a tick the person can take away and what exactly would be done to it. */
function renderTogether(rows: readonly AgentReviewRow[], p: AgentReviewPrimitives): string {
  const names = togetherNames(rows, p);
  return `<ul class="agent-review-group" aria-label="${p.escape(uiText.text("workbench.agent-review.group-label"))}">${rows.map((row, index) => {
    const id = p.escape(row.request.review_id);
    return `<li><label class="agent-review-group__item"><input type="checkbox" checked data-deck-member="${id}" data-deck-member-version="${p.escape(row.request.reference.version)}" data-deck-key="member:${id}"><span class="agent-review-group__name">${names[index]}</span></label>
      <details data-review-detail="member:${id}"><summary>${p.escape(uiText.text("workbench.agent-review.deck-more-detail"))}</summary>${renderAgentReviewDocument(row.request.document, p, undefined, { headed: true })}</details></li>`;
  }).join("")}</ul><p class="agent-review-group__count" data-deck-group-count role="status" hidden></p>`;
}

/** The card's question: the operation and its target, the target as data (a path, a command line) in its own words; for several, how many. */
function deckQuestion(row: AgentReviewRow, p: AgentReviewPrimitives, count = 1): string {
  const document = row.request.document;
  if (count > 1 && document.kind === "tool-operation") return `${wordsHtml(document.action_text ?? document.summary_text, p.escape)}<span class="agent-review-card__count">${p.escape(uiText.text("workbench.agent-review.group-count", { n: count }))}</span>`;
  const code = (text: string) => `<code class="agent-review-card__code" translate="no">${p.escape(text)}</code>`;
  const verb = (key: string) => p.escape(uiText.text(key));
  if (document.kind === "text-edit") {
    const change = reviewTextChange(document);
    const lines = change && countChangedLines(change.proposed.ops);
    const counts = lines ? `<span class="agent-review-card__count"><span data-added>+${lines.added}</span> <span data-removed>−${lines.removed}</span></span>` : "";
    return `${verb(document.exists ? "workbench.agent-review.deck-verb-edit" : "workbench.agent-review.deck-verb-create")} ${code(document.target_path)}${counts}`;
  }
  if (document.kind === "command" && isReviewDocumentReadable(document)) return `${verb("workbench.agent-review.deck-verb-run")} ${code(reviewLabel(row))}`;
  if (document.kind === "mcp" && isReviewDocumentReadable(document)) return `${verb("workbench.agent-review.deck-verb-call")} ${code(document.tool)}`;
  if (document.kind === "tool-operation" && isReviewDocumentReadable(document)) return document.plugin_review ? wordsHtml(document.plugin_review.title_text, p.escape)
    : document.summary_text.length ? wordsHtml(document.summary_text, p.escape) : p.escape(reviewLabel(row));
  return p.escape(reviewLabel(row));
}

/** Where the card acts, in one quiet line above the question; a deletion says so in red, a request beyond the round's scope says it is once. */
function deckScope(row: AgentReviewRow, p: AgentReviewPrimitives): string {
  const document = row.request.document, word = (key: string, values?: Record<string, string | number>) => uiText.text(key, values);
  const line = (icon: string, parts: readonly string[], tone = "") => `<p class="agent-review-card__org"${tone ? ` data-tone="${tone}"` : ""}>${p.icon(icon)}<span>${p.escape(parts.join(" · "))}</span>${renderOrigin(row, p)}</p>`;
  const deletes = deletedFiles(document);
  if (deletes) return line("trash", [word("workbench.agent-review.deck-deletes", { n: deletes })], "danger");
  switch (document.kind) {
    case "text-edit": return line("folder", [word("workbench.agent-review.deck-in-project")]);
    case "command": {
      if (!isReviewDocumentReadable(document)) break;
      const background = document.background ? [word("workbench.agent-review.deck-background")] : [];
      if (document.escalate === undefined) return line("risk", [word("workbench.agent-review.scope-missing"), ...background], "attention");
      if (document.escalate || document.grants) {
        const asks = [...document.escalate ? [word("workbench.agent-review.deck-outside")] : [],
          ...document.grants?.network ? [word("workbench.agent-review.deck-network")] : [],
          ...document.grants?.paths.length ? [word("workbench.agent-review.deck-paths", { n: document.grants.paths.length })] : []];
        return line(document.grants?.network ? "globe" : "risk", [...asks, word("workbench.agent-review.deck-once"), ...background], "attention");
      }
      return line("shield", [word("workbench.agent-review.deck-within"), ...background]);
    }
    case "mcp": if (isReviewDocumentReadable(document)) return line("network", [`MCP · ${document.server}`]); break;
    default: break;
  }
  // The question above is their title; whose it is stands here instead.
  if ((document.kind === "file-changes" || document.kind === "operation") && isReviewDocumentReadable(document)) return line("workflow", [say.text(document.action_text)]);
  return line("workflow", [document.kind === "tool-operation" && document.tool !== "dispatch-subagent" && document.tool !== "steer-subagent" ? word("workbench.agent-review.tool") : reviewLabel(row)]);
}

/** The answers a card offers, in the order the number keys follow. Which one ↵ picks is the default: none for a deletion. */
function deckOptions(row: AgentReviewRow, readable: boolean, p: AgentReviewPrimitives): { options: DeckOption[]; fallback: DeckChoice | null } {
  const document = row.request.document, word = (key: string, values?: Record<string, string | number>) => uiText.text(key, values);
  const id = p.escape(row.request.review_id), deletes = deletedFiles(document);
  const canApprove = readable && row.decisions.approve.available, { keep = [] } = row.decisions, handing = handsOver(document), of_plugin = !row.request.run;
  // Where a yes for this one time says nothing, only the lasting one is offered, and ↵ does not pick it.
  const lasting = document.kind === "tool-operation" && document.lasting_only === true, sends = document.kind === "tool-operation" ? document.sends : undefined;
  const fix = readable && document.kind === "text-edit" && row.request.run ? reviewChecks(document).note : undefined;
  const change = document.kind === "text-edit" ? reviewTextChange(document) : null, lines = change && countChangedLines(change.proposed.ops);
  const approved = document.kind === "text-edit" && lines
    ? document.exists ? word("workbench.agent-review.deck-approve-edit", { ...lines })
      : word("workbench.agent-review.deck-approve-create", { added: lines.added })
    : document.kind === "command" && (document.escalate || document.grants) ? word("workbench.agent-review.deck-approve-extra")
    : document.kind === "command" ? word("workbench.agent-review.deck-approve-command")
    : document.kind === "step-continuation" ? word("workbench.agent-review.step-continue-hint")
    : handing ? word(of_plugin ? "workbench.agent-review.hand-once-work-desc" : "workbench.agent-review.hand-once-desc")
    : word("workbench.agent-review.deck-approve-once");
  const errors = document.kind === "text-edit" && document.checks?.diagnostics.state === "errors" ? document.checks.diagnostics.errors.length + document.checks.diagnostics.more : 0;
  const options: DeckOption[] = [
    ...fix && row.decisions.reject.available ? [{ value: "fix" as const, title: word("workbench.agent-review.checks-fix-first"), description: word("workbench.agent-review.deck-fix-desc", { n: errors }),
      recommended: true, attrs: `data-agent-review-reject="${id}" data-agent-review-fix data-agent-review-note="${p.escape(fix)}"` }] : [],
    ...canApprove && !lasting ? [{ value: "approve" as const, title: word(handing ? "workbench.agent-review.hand-once" : deletes ? "workbench.agent-review.deck-approve-delete" : "workbench.agent-review.deck-approve"), description: approved,
      recommended: !fix && !deletes, danger: deletes > 0, attrs: `data-agent-review-approve="${id}"` }] : [],
    ...canApprove && keep.includes("sends") && sends ? [{ value: "sends" as const, title: uiText.text("workbench.agent-review.hand-always-sends", { what: listArg(sends.what.map(wordsText)) }),
      description: word("workbench.agent-review.hand-always-sends-desc", { place: sends.place }), attrs: `data-agent-review-approve="${id}" data-agent-review-remember="sends"` }] : [],
    ...canApprove && keep.includes("permanent") ? [{ value: "always" as const, title: word(sends ? "workbench.agent-review.hand-always-in" : handing ? "workbench.agent-review.hand-always" : document.kind === "command" ? "workbench.agent-review.deck-always" : "workbench.agent-review.deck-always-tool"),
      description: word(sends ? "workbench.agent-review.hand-always-in-desc" : lasting ? "workbench.agent-review.hand-always-later-desc" : handing ? of_plugin ? "workbench.agent-review.hand-always-work-desc" : "workbench.agent-review.hand-always-desc" : document.kind === "command" ? "workbench.agent-review.deck-always-desc" : "workbench.agent-review.deck-always-tool-desc"),
      attrs: `data-agent-review-approve="${id}" data-agent-review-remember` }] : [],
    ...canApprove && keep.includes("files") && document.kind === "command" && document.same_files ? [{ value: "files" as const, title: word("workbench.agent-review.deck-always-files"),
      description: word("workbench.agent-review.deck-always-files-desc", { directory: document.same_files.directory, suffix: document.same_files.suffix }),
      attrs: `data-agent-review-approve="${id}" data-agent-review-remember="files"` }] : [],
    ...row.decisions.reject.available ? [{ value: "skip" as const, title: word(handing ? "workbench.agent-review.hand-no" : "workbench.agent-review.deck-skip"),
      description: word(lasting ? "workbench.agent-review.hand-no-later-desc" : handing ? of_plugin ? "workbench.agent-review.hand-no-work-desc" : "workbench.agent-review.hand-no-desc" : takesNote(row) ? "workbench.agent-review.deck-skip-desc" : "workbench.agent-review.deck-skip-plain"), attrs: `data-agent-review-reject="${id}"` }] : [],
    ...canApprove && keep.includes("conversation") ? [{ value: "no-more" as const, title: word("workbench.agent-review.step-no-more"), description: word("workbench.agent-review.step-no-more-desc"),
      attrs: `data-agent-review-approve="${id}" data-agent-review-remember="conversation"` }] : [],
  ];
  return { options, fallback: options.find(option => option.recommended)?.value ?? null };
}

function renderDeckCard(row: AgentReviewRow, question: string, hidden: boolean, p: AgentReviewPrimitives, together?: readonly AgentReviewRow[]): string {
  const document = row.request.document, reviewId = p.escape(row.request.review_id), key = (part: string) => `${part}:${reviewId}`;
  const change = document.kind === "text-edit" ? reviewTextChange(document) : undefined;
  const readable = isReviewDocumentReadable(document, change);
  const { options, fallback } = deckOptions(row, readable, p);
  const word = (name: string, values?: Record<string, string | number>) => p.escape(uiText.text(name, values));
  // A4-2: the check before review stays under the file's name; the full change it was run on folds away with the rest.
  const checks = document.kind === "text-edit" && readable ? reviewChecks(document).html : "";
  const blocked = approvalBlocked(row, readable);
  const notes = [
    readable ? "" : document.kind === "text-edit" ? `<p class="agent-review-error" role="alert">${word("workbench.agent-review.change-unavailable")}</p>` : renderAgentReviewDocument(document, p),
    document.kind === "text-edit" && Array.isArray(document.concurrent_text) && document.concurrent_text.length && document.concurrent_text.every(isReviewWords) ? `<p class="agent-review-concurrent" role="note">${p.escape(concurrentText(document.concurrent_text))}</p>` : "",
    document.kind === "command" && readable && leakedMarkup([document.command, ...document.args].join(" ")) ? `<p class="agent-review-warning" role="note">${word("workbench.agent-review.leaked-markup", { example: "</arg…>, <item>" })}</p>` : "",
  ].join("");
  // What the round asked in full, folded away; a card that cannot be read already says so above and has nothing to open.
  const details = readable || document.kind === "text-edit" ? renderAgentReviewDocument(document, p, change, { checks: Boolean(checks), headed: true }) : "";
  // What goes to another plugin, as whom and into which folder is what the yes is about, and so is all that another tool asks: it stands on the card, not behind it.
  const open = readable && (handsOver(document) || row.request.operation?.kind === "external-session"), folders = open && handsOver(document) ? document.folders : undefined;
  const more = open || together ? "" : details ? renderButton({ variant: "ghost", icon: "chevron-down", label: uiText.text(document.kind === "text-edit" ? "workbench.agent-review.deck-more-diff" : "workbench.agent-review.deck-more-detail"),
    attrs: { "data-deck-more": "", "data-deck-key": key("more"), "aria-expanded": "false", "aria-controls": `agent-review-more-${reviewId}` } }) : "";
  const answers = options.map((option, index) => `<button type="button" class="agent-review-op${option.danger ? " is-danger" : ""}" data-deck-choice="${option.value}" data-deck-key="${key(`opt-${option.value}`)}" ${option.attrs} aria-pressed="false" aria-keyshortcuts="${index + 1}">
      <span class="agent-review-op__text"><span class="agent-review-op__title">${p.escape(option.title)}${option.recommended ? `<span class="agent-review-op__rec">${word("workbench.agent-review.deck-recommended")}</span>` : ""}</span><small>${p.escape(option.description)}</small></span>
      <kbd class="agent-review-op__key" aria-hidden="true">${index + 1}</kbd><span class="agent-review-op__on" aria-hidden="true">${p.icon("check")}</span></button>`).join("");
  // 「其他」: words for the round instead of an answer, the same draft the single card kept (decision 91: sent whole, never cut).
  const other = takesNote(row) && row.decisions.reject.available ? `<div class="agent-review-other">
      <span class="agent-review-other__line">${p.icon("edit")}<textarea class="agent-review-other__input" data-fit data-mw-plain-input data-agent-review-feedback data-deck-other data-deck-key="${key("other")}" rows="1" placeholder="${word("workbench.agent-review.deck-other-label")}" aria-label="${word("workbench.agent-review.deck-other-label")}" aria-describedby="agent-review-other-${reviewId}"></textarea>${renderButton({ variant: "ghost", iconOnly: true, icon: "send", label: uiText.text("workbench.agent-review.deck-other-send"), disabled: true, attrs: { "data-deck-choice": "note", "data-deck-key": key("send") } })}</span>
      <small id="agent-review-other-${reviewId}">${word("workbench.agent-review.deck-other-hint")}</small></div>` : "";
  return `<article class="agent-review-card" data-agent-review-item="${reviewId}" data-agent-review-version="${p.escape(row.request.reference.version)}"${together ? ` data-deck-together="${p.escape(JSON.stringify(together.map(({ request }) => [request.review_id, request.reference.version])))}"` : ""} data-agent-review-phase="pending" data-deck-card data-deck-key="${key("card")}"${fallback ? ` data-deck-default="${fallback}"` : ""}${deletedFiles(document) ? " data-deck-deletes" : ""} tabindex="-1" aria-labelledby="agent-review-q-${reviewId}"${hidden ? " hidden" : ""}>
    ${deckScope(row, p)}
    <h4 class="agent-review-card__q" id="agent-review-q-${reviewId}">${question}</h4>
    ${checks}${blocked}${notes}
    ${more ? `<div class="agent-review-card__tools">${more}</div>` : ""}
    ${together ? renderTogether(together, p) : open ? `${details}${folders ? `<label class="mw-field"><span class="mw-field__label">${word("workbench.assistant-review.field.hand-folder")}</span><select class="mw-select" data-deck-folder data-deck-key="${key("folder")}" translate="no">${folders.items.map(({ workspace_id, name }) => `<option value="${p.escape(workspace_id)}"${workspace_id === folders.chosen ? " selected" : ""}>${p.escape(name)}</option>`).join("")}</select></label>` : ""}`
      : `<div class="agent-review-card__more" id="agent-review-more-${reviewId}" data-deck-more-body hidden>${details}</div>`}
    <p class="agent-review-card__current" data-deck-current hidden></p>
    <div class="agent-review-card__returned" data-deck-returned role="note" hidden><p data-deck-returned-text></p><dl data-deck-returned-diff hidden><dt>${word("workbench.agent-review.deck-was")}</dt><dd translate="no" data-deck-was></dd><dt>${word("workbench.agent-review.deck-now")}</dt><dd translate="no" data-deck-now></dd></dl></div>
    <div class="agent-review-card__answers" role="group" aria-label="${p.escape(uiText.text("workbench.agent-review.deck-group", { target: reviewLabel(row) }))}">${answers}${other}</div>
  </article>`;
}

/** Why the approval owner refuses an approval, unless the card's body already says that the content cannot be read. */
function approvalBlocked(row: AgentReviewRow, readable: boolean): string {
  const { approve } = row.decisions;
  if (approve.available || !readable && (row.request.document.kind === "text-edit" || refusedAsUnreadable(approve))) return "";
  return `<p class="agent-review-error">${say(approve.reason)}</p>`;
}

function reviewPriority(row: AgentReviewRow): number {
  return ["pending", "approved", "reconcile"].includes(reviewPhase(row)) ? 0 : reviewPhase(row) === "failed" ? 1 : 2;
}

function reviewLabel(row: Pick<AgentReviewRow, "request">): string {
  const document = row.request.document;
  // The heading names the thing itself, so a history list reads without opening every row.
  return document.kind === "text-edit" ? document.target_path
    : document.kind === "command" && isReviewDocumentReadable(document) ? [document.command, ...document.args].map(shellWord).join(" ")
    // A plugin's operation is named by the title its kind declared, in that plugin's words.
    : (document.kind === "file-changes" || document.kind === "operation") && isReviewDocumentReadable(document) ? say.text(document.title_text)
    : document.kind === "mcp" && isReviewDocumentReadable(document) ? document.server + " · " + document.tool
    : document.kind === "rewind" ? uiText.text("workbench.agent-review.rewind")
    : document.kind === "step-continuation" && isReviewDocumentReadable(document) ? uiText.text("workbench.agent-review.step-next", { title: document.next.title })
    : row.request.kind === "command" ? uiText.text("workbench.agent-review.execute-command")
    : document.kind === "tool-operation" && document.tool === "dispatch-subagent" ? uiText.text("workbench.agent-review.dispatch")
    : document.kind === "tool-operation" && document.tool === "steer-subagent" ? uiText.text("workbench.agent-review.steer") : uiText.text("workbench.agent-review.tool");
}

function reviewMark(row: Pick<AgentReviewRow, "request" | "receipt">, phase: AgentReviewPhase) {
  // These questions settle when the person answers. They cannot attest to the work that follows.
  const { operation, document } = row.request;
  if (phase === "done" && (operation?.kind === "external-session" || operation?.kind === "hand-work" || document.kind === "step-continuation")) {
    return { ...PHASE_MARK.done, label: uiText.text("workbench.authorization.review-approved") };
  }
  const mark = phase === "done" && row.request.kind === "command"
    ? { ...PHASE_MARK.done, get label() { return uiText.text("workbench.agent-review.executed"); } }
    : phase === "failed" && row.receipt?.reconciliation ? { ...PHASE_MARK.failed, get label() { return uiText.text("workbench.agent-review.not-happened"); } } : PHASE_MARK[phase];
  return mark;
}

/** Read-only copy for the person inspecting where decisions came from. It uses the same phase and labels as the review itself. */
export function reviewSourceSummary(row: Pick<AgentReviewRow, "request" | "receipt">) {
  const phase = reviewPhase(row), receipt = row.receipt, source = receipt?.source;
  const decided = receipt && (receipt.status === "approved" || receipt.status === "rejected");
  const detail = receipt?.decision_save_error ?? receipt?.delivery_error ?? receipt?.effect_uncertain ?? receipt?.effect_error;
  return {
    id: row.request.review_id, project_id: row.request.project_id,
    title: row.request.document.kind === "tool-operation" && isReviewWords(row.request.document.summary_text) && row.request.document.summary_text.length
      ? wordsText(row.request.document.summary_text) : reviewLabel(row),
    phase: receipt?.decision_save_error ? noticeText(receipt.decision_save_error) : reviewMark(row, phase).label,
    decision: decided ? uiText.text(receipt.status === "approved" ? "workbench.authorization.review-approved" : "workbench.authorization.review-rejected") : null,
    source: decided ? uiText.text(source ? SOURCE_WORD[source.kind] : "workbench.agent-review.source-unrecorded") : null,
    person: decided && source?.kind === "person" ? source.actor_id : null,
    at: receipt?.decided_at ?? row.request.requested_at,
    detail: detail ? noticeText(detail) : null,
  };
}

function renderRow(row: AgentReviewRow, p: AgentReviewPrimitives): string {
  const phase = reviewPhase(row);
  const mark = reviewMark(row, phase);
  const history = ["done", "rejected", "cancelled"].includes(phase);
  const document = row.request.document;
  const change = document.kind === "text-edit" ? reviewTextChange(document) : undefined;
  const documentReadable = isReviewDocumentReadable(document, change);
  const decidable = isDecidable(row, documentReadable);
  const label = reviewLabel(row);
  const labelClass = document.kind === "command" || document.kind === "text-edit" ? "agent-review-title agent-review-title--code" : "agent-review-title";
  return `<article class="agent-review-row" data-agent-review-item="${p.escape(row.request.review_id)}" data-agent-review-version="${p.escape(row.request.reference.version)}" data-agent-review-phase="${phase}">
    ${history ? '<details data-review-detail="history"><summary>' : ""}<header class="agent-review-head">
      <span class="mw-status" data-tone="${mark.tone}">${renderStateRing({ state: mark.state })}${p.escape(mark.label)}</span>
      <span class="${labelClass}"${document.kind === "command" || document.kind === "text-edit" ? ' translate="no"' : ""}>${p.escape(label)}</span>${renderOrigin(row, p)}
      <time>${p.escape(p.formatDate(row.request.requested_at))}</time>
    </header>${history ? "</summary>" : ""}
    ${renderAgentReviewDocument(document, p, change)}
    ${renderFooter(row, decidable, documentReadable, p)}${history ? "</details>" : ""}
  </article>`;
}

/**
 * Text that looks like a model's own tool-call markup, leaked into a command (seen with MiniMax: "</argml:arbgt></item>").
 * Only a hint for the person deciding; the command is shown and decided exactly as proposed.
 */
export function leakedMarkup(text: string): boolean {
  return /<\/?(?:[a-z]+:)?(?:arg[a-z_]*|item|invoke|parameter|tool_call|tool_use|function_calls?|antml[a-z_:]*)\b[^>]*>/i.test(text);
}

/** A plugin card's labelled values: labels in the plugin's words, values as data or, for `value_text`, in the plugin's words too. */
const renderFields = (fields: readonly PluginReviewField[], p: Pick<AgentReviewPrimitives, "escape">): string => renderReviewFields(fields, p.escape);

/**
 * Who a plugin's operation is from (S-review-decision-provenance): the asking plugin's name as its Manifest words it, recorded by the
 * platform when the review was asked, never by the plugin's card. A round's own review shows none: the session already says whose it is.
 */
function renderOrigin(row: Pick<AgentReviewRow, "request">, p: Pick<AgentReviewPrimitives, "escape">): string {
  const operation = pluginOperation(row);
  if (!operation || !isOwnedTextRef(operation.plugin_text)) return "";
  return `<span class="agent-review-plugin" data-agent-review-origin="${p.escape(row.request.plugin_id)}">${p.escape(uiText.text("workbench.agent-review.origin", { plugin: say.text(operation.plugin_text) }))}</span>`;
}

/** What the project's efficient workspace answered: a command in the system sandbox, or a step on a page served from this computer. */
function tierWords(command: boolean, source: { readonly set_by: string; readonly set_at: string }): string {
  if (source.set_by === "molis-work") return uiText.text(command ? "workbench.agent-review.workspace-tier-default" : "workbench.agent-review.workspace-tier-page-default");
  const said = { actor: source.set_by, time: dateArg(source.set_at, "datetime") };
  return command ? uiText.text("workbench.agent-review.workspace-tier", said) : uiText.text("workbench.agent-review.workspace-tier-page", said);
}

function renderFooter(row: AgentReviewRow, decidable: boolean, readable: boolean, p: AgentReviewPrimitives): string {
  const blocked = reviewPhase(row) === "pending" ? approvalBlocked(row, readable) : "";
  if (decidable) {
    const reviewId = p.escape(row.request.review_id);
    const canApprove = row.decisions.approve.available && readable;
    // New errors make sending them back the first choice; the person can still write the file as it is.
    const fix = readable && row.request.document.kind === "text-edit" && row.request.run ? reviewChecks(row.request.document).note : undefined;
    // A round's own proposals (edits, commands, dispatches, MCP calls) of any plugin can be refused with a reason the round receives.
    return `${blocked}${row.request.run && ["text-edit", "command", "tool-operation", "mcp"].includes(row.request.document.kind) ? `<label class="mw-field agent-review-feedback"><span class="mw-field__label">${uiText("workbench.agent-review.feedback")}</span><textarea class="mw-textarea" data-slot="textarea" data-agent-review-feedback aria-label="${uiText("workbench.agent-review.feedback")}" rows="1" placeholder="${uiText("workbench.agent-review.feedback-placeholder")}"></textarea><span class="mw-field__hint">${uiText("workbench.agent-review.feedback-hint")}</span></label>` : ""}<footer class="agent-review-actions">
      ${canApprove && row.request.document.kind === "command" && row.decisions.keep?.includes("permanent") ? `<label class="agent-review-remember"><input type="checkbox" data-agent-review-remember>${p.escape(uiText.text("workbench.agent-review.remember-session"))}</label>` : ""}
      ${row.decisions.reject.available ? `<button class="mw-btn${fix ? " mw-btn--primary" : ""}" type="button" data-agent-review-reject="${reviewId}"${fix ? ` data-agent-review-note="${p.escape(fix)}" data-agent-review-fix` : ""}>${p.escape(uiText.text(fix ? "workbench.agent-review.checks-fix-first" : "workbench.agent-review.reject"))}</button>` : ""}
      ${canApprove ? `<button class="mw-btn${fix ? "" : " mw-btn--primary"}" type="button" data-agent-review-approve="${reviewId}">${p.escape(uiText.text("workbench.agent-review.approve-once"))}</button>` : ""}
    </footer>`;
  }
  // A settled item offers no action: a decision already consumed cannot be
  // re-granted from another entry point.
  const note = row.receipt?.note;
  const error = row.receipt?.effect_error;
  const source = row.receipt?.source;
  const sourceLabel = row.receipt && ["approved", "rejected"].includes(row.receipt.status)
    ? uiText.text(source ? SOURCE_WORD[source.kind] : "workbench.agent-review.source-unrecorded") : "";
  return `<footer class="agent-review-settled">
    ${blocked}
    ${sourceLabel ? `<span data-review-source="${source?.kind ?? "unrecorded"}">${p.escape(sourceLabel)}</span> · ` : ""}
    ${row.receipt?.decided_by === null || row.receipt?.decided_by === undefined
      ? ""
      : `<span>${p.escape(row.receipt.decided_by)}</span>`}
    ${row.receipt?.standing_rule ? `<p class="agent-review-rule">${p.escape(uiText.text("workbench.agent-review.standing-rule", { actor: row.receipt.standing_rule.set_by, time: dateArg(row.receipt.standing_rule.set_at, "datetime") }))}</p>`
      : source?.kind === "policy" && source.owner === "agent.folder-write" ? `<p class="agent-review-rule">${p.escape(uiText.text("workbench.agent-review.folder-write"))}</p>`
      : source?.kind === "policy" && source.owner === "agent.workspace-tier" ? `<p class="agent-review-rule">${p.escape(tierWords(row.request.document.kind === "command", source))}${p.commandTierOn ? ` ${renderButton({ variant: "ghost", label: uiText.text("workbench.agent-review.workspace-tier-off"), attrs: { "data-agent-review-tier-off": "" } })}` : ""}</p>` : note === null || note === undefined ? "" : `<p>${p.escape(noticeText(note))}</p>`}
    ${error === null || error === undefined ? "" : `<p class="agent-review-error">${p.escape(noticeText(error))}</p>`}
    ${row.receipt?.effect_uncertain ? `<p class="agent-review-error">${p.escape(noticeText(row.receipt.effect_uncertain))}</p>` : ""}
    ${row.receipt?.acknowledged ? `<p>${p.escape(uiText.text("workbench.agent-review.acknowledged", { actor: row.receipt.acknowledged.actor_id, time: dateArg(row.receipt.acknowledged.at, "datetime") }))}</p>` : ""}
    ${row.receipt?.effect_uncertain && row.receipt.holds_session ? `<div class="agent-review-actions"><button class="mw-btn mw-btn--secondary" type="button" data-review-said="happened">${uiText("workbench.agent-review.happened")}</button><button class="mw-btn mw-btn--secondary" type="button" data-review-said="not-happened">${uiText("workbench.agent-review.did-not-happen")}</button></div><div data-review-recovery></div>` : ""}
    ${row.receipt?.effect_settled && row.receipt.reconciliation ? `<p>${uiText("workbench.agent-review.said-happened")}</p>` : ""}
    ${row.receipt?.effect_uncertain && pluginOperation(row)?.reconcile_action ? `<button class="mw-btn" type="button" data-agent-review-inspect="${p.escape(row.request.review_id)}">${uiText("workbench.agent-review.reconcile")}</button><div data-review-recovery></div>` : ""}
    ${row.receipt?.reconciliation && !row.receipt.effect_uncertain ? `<p>${p.escape(row.receipt.reconciliation.actor_id)} · ${p.escape(p.formatDate(row.receipt.reconciliation.at))}</p>${row.receipt.reconciliation.reason ? `<p>${p.escape(uiText.text("workbench.agent-review.evidence") + row.receipt.reconciliation.reason)}</p>` : ""}${pluginOperation(row)?.reconcile_action ? `<button class="mw-btn mw-btn--ghost" type="button" data-review-undo-not="${p.escape(row.request.review_id)}">${uiText("workbench.agent-review.undo-not-happened")}</button><div data-review-recovery></div>` : ""}` : ""}
    ${row.receipt?.delivery_error ? `<p class="agent-review-error">${p.escape(uiText.text("workbench.agent-review.not-delivered") + noticeText(row.receipt.delivery_error))}</p>` : ""}
    ${row.receipt?.decision_save_error ? `<p class="agent-review-error">${p.escape(noticeText(row.receipt.decision_save_error))}</p>` : ""}
    ${row.receipt?.remember_error ? `<p class="agent-review-error">${p.escape(noticeText(row.receipt.remember_error))}</p>` : ""}
  </footer>`;
}

type FileChangesDocument = Extract<AgentReviewDocument, { kind: "file-changes" }>;
/**
 * One file of a plugin's card: what changes in it, with the whole text on both sides a click away (C-08: nothing that will be written is
 * out of reach). A card of several files folds each one under its name, the first open.
 */
function renderFileChange(document: FileChangesDocument, file: FileChangesDocument["files"][number], index: number, p: Pick<AgentReviewPrimitives, "escape">): string {
  const word = (key: string) => p.escape(uiText.text(key)), many = document.files.length > 1;
  const { before_text: before, after_text: after, before_mode: from, after_mode: to } = file;
  const diff = renderTextDiff(compareTexts(before ?? "", after ?? ""), "full-change:" + file.path, p.escape);
  const head = `<span class="agent-review-target" translate="no">${p.escape(file.path)}</span>${before === null ? `<span class="agent-review-tag">${word("workbench.agent-review.new-file")}</span>` : ""}${
    diff.added ? `<span class="agent-review-count" data-added>+${diff.added}</span>` : ""}${diff.removed ? `<span class="agent-review-count" data-removed>−${diff.removed}</span>` : ""}`;
  // An ordinary file made or removed needs no word about its mode; a changed mode, and one that runs, does.
  const mode = from === to || (from ?? "100644") === "100644" && (to ?? "100644") === "100644" ? "" : `<p class="agent-review-meta">${uiText("workbench.agent-review.file-mode")}${p.escape(from ?? uiText.text("workbench.agent-review.missing"))} → ${p.escape(to ?? uiText.text("workbench.agent-review.missing"))}</p>`;
  const beforeLabel = document.before_label_text ? say(document.before_label_text) : uiText("workbench.agent-review.before-full");
  const afterLabel = document.after_label_text ? say(document.after_label_text) : uiText("workbench.agent-review.after-full");
  const text = (value: string) => value ? p.escape(value) : word("workbench.agent-review.empty-file");
  const body = `${mode}${after === null ? `<p class="agent-review-meta">${document.after_label_text ? `${afterLabel}${uiText("common.punctuation.label-separator")}` : ""}${uiText("workbench.agent-review.delete-file")}</p>` : ""}${before === null && after === "" ? `<p class="agent-review-meta">${word("workbench.agent-review.empty-file")}</p>` : diff.html}
    ${before === null ? "" : `<details data-review-detail="${p.escape("before:" + file.path)}"><summary>${beforeLabel}</summary><pre translate="no">${text(before)}</pre></details>`}
    ${after === null ? "" : `<details data-review-detail="${p.escape("after:" + file.path)}"><summary>${afterLabel}</summary><pre translate="no">${text(after)}</pre></details>`}`;
  return many ? `<details class="agent-review-changed" data-review-detail="${p.escape("file:" + file.path)}"${index ? "" : " open"}><summary class="agent-review-file">${head}</summary>${body}</details>`
    : `<section><p class="agent-review-file">${head}</p>${body}</section>`;
}

export function renderAgentReviewDocument(document: AgentReviewDocument, p: Pick<AgentReviewPrimitives, "escape" | "icon">, prepared?: ReviewTextChange | null,
  /** `checks`: they stand apart. `headed`: what it is, and whose, stand above already, as the card's question. */
  shown: { readonly checks?: boolean; readonly headed?: boolean } = {}): string {
  if (document.kind !== "text-edit" && !isReviewDocumentReadable(document)) {
    return `<div class="agent-review-doc" data-agent-review-kind="${p.escape(document.kind)}"><p>${p.escape(uiText.text("workbench.agent-review.unreadable"))}</p></div>`;
  }
  switch (document.kind) {
    // A plugin's cards (batch 109-2): drawn by shape, every sentence and label in the plugin's own words, file names and contents as data.
    case "file-changes": return `<div class="agent-review-doc" data-agent-review-kind="file-changes">
      ${shown.headed ? "" : `<p>${say(document.action_text)}</p>`}${renderFields(document.fields ?? [], p)}${document.boundary_text ? `<p>${say(document.boundary_text)}</p>` : ""}
      ${document.files.map((file, index) => renderFileChange(document, file, index, p)).join("")}</div>`;
    case "operation": return `<div class="agent-review-doc" data-agent-review-kind="operation">${shown.headed ? "" : `<p>${say(document.action_text)}</p>`}${renderFields(document.fields, p)}${document.boundary_text ? `<p>${say(document.boundary_text)}</p>` : ""}</div>`;
    case "text-edit": {
      const change = prepared === undefined ? reviewTextChange(document) : prepared;
      if (!change || !isReviewDocumentReadable(document, change)) return `<p class="agent-review-error" role="alert">${uiText("workbench.agent-review.change-unavailable")}</p>`;
      const diff = renderTextDiff(change.proposed, "full-change", p.escape), checks = reviewChecks(document);
      const asWritten = change.asWritten ? renderTextDiff(change.asWritten, "full-as-written", p.escape).html : "";
      return `<div class="agent-review-doc" data-agent-review-kind="text-edit">
        <p class="agent-review-file"><span class="agent-review-target">${p.escape(document.target_path)}</span>${document.exists ? "" : `<span class="agent-review-tag">${p.escape(uiText.text("workbench.agent-review.new-file"))}</span>`}<span class="agent-review-count" data-added>+${diff.added}</span><span class="agent-review-count" data-removed>−${diff.removed}</span></p>
        ${document.workspace_path ? `<p class="agent-review-meta">${p.escape(document.workspace_path)}</p>` : ""}
        ${document.concurrent_text?.length ? `<p class="agent-review-concurrent" role="note">${p.escape(concurrentText(document.concurrent_text))}</p>` : ""}
        ${shown.checks ? "" : checks.html}${diff.html}
        ${asWritten ? `<details class="mw-disclosure agent-review-as-written" data-review-detail="as-written"><summary>${p.escape(uiText.text("workbench.agent-review.checks-as-written"))}</summary>${asWritten}</details>` : ""}
        <details class="agent-review-before" data-review-detail="before"><summary>${p.escape(uiText.text("workbench.agent-review.before-full"))}</summary><pre>${p.escape(document.before_text ?? uiText.text("workbench.agent-review.before-no-file"))}</pre></details>
        <details class="agent-review-after-full" data-review-detail="after"><summary>${p.escape(uiText.text("workbench.agent-review.after-full"))}</summary><pre class="agent-review-after" translate="no">${p.escape(document.after_text)}</pre></details>
      </div>`;
    }
    case "command":
      return `<div class="agent-review-doc" data-agent-review-kind="command">
        <pre class="agent-review-command" translate="no"><span class="agent-review-prompt" aria-hidden="true">$</span> ${p.escape(document.check?.command ?? [document.command, ...document.args].map(shellWord).join(" "))}</pre>
        ${document.check ? `<p class="agent-review-meta" data-agent-review-check>${p.escape(uiText.text("workbench.agent-review.check", { name: document.check.display_name, when: checkMomentWords(document.check.when) }))}</p>` : ""}
        ${leakedMarkup([document.command, ...document.args].join(" ")) ? `<p class="agent-review-warning" role="note">${p.escape(uiText.text("workbench.agent-review.leaked-markup", { example: "</arg…>, <item>" }))}</p>` : ""}
        <p class="agent-review-meta">${p.escape(uiText.text("workbench.agent-review.command-scope", { directory: document.cwd === "." ? uiText.text("workbench.agent-review.workspace-root") : document.cwd, scope: uiText.text(document.escalate === undefined ? "workbench.agent-review.scope-missing" : document.escalate ? "workbench.agent-review.outside-sandbox" : document.grants ? "workbench.agent-review.extra-scope" : "workbench.agent-review.within-scope") }))}</p>
        ${document.grants ? `<div class="agent-review-grants" role="note" data-agent-review-grants><p>${p.escape(uiText.text("workbench.agent-review.asks-access"))}</p><ul>${document.grants.paths.map(grant => `<li><span class="agent-review-tag">${p.escape(grant.access === "write" ? uiText.text("workbench.agent-review.write") : uiText.text("workbench.agent-review.read"))}</span> <code>${p.escape(grant.path)}</code></li>`).join("")}${document.grants.network ? `<li><span class="agent-review-tag">${p.escape(uiText.text("workbench.agent-review.network"))}</span> ${p.escape(uiText.text("workbench.agent-review.requests-network"))}</li>` : ""}</ul><p class="agent-review-meta">${p.escape(uiText.text("workbench.agent-review.no-isolation"))}</p></div>` : ""}
        ${document.background ? `<p class="agent-review-background" role="note">${p.escape(document.outlives_run ? uiText.text("workbench.agent-review.background-outlives") : uiText.text("workbench.agent-review.background-ends"))}</p>` : ""}
        <details class="agent-review-bounds" data-review-detail="bounds"><summary>${p.escape(uiText.text("workbench.agent-review.execution-bounds"))}</summary><dl>
          ${document.check ? `<dt>${p.escape(uiText.text("workbench.agent-review.check-run-as"))}</dt><dd translate="no">${p.escape([document.command, ...document.args].map(shellWord).join(" "))}</dd>` : ""}
          ${document.workspace_path ? `<dt>${p.escape(uiText.text("workbench.agent-review.workspace"))}</dt><dd>${p.escape(document.workspace_path)}</dd>` : ""}
          <dt>${p.escape(uiText.text("workbench.agent-review.working-dir"))}</dt><dd>${p.escape(document.cwd)}</dd>
          <dt>${p.escape(uiText.text("workbench.agent-review.timeout"))}</dt><dd>${p.escape(document.background ? uiText.text("workbench.agent-review.background-no-limit") : uiText.text("workbench.agent-review.timeout-ms", { milliseconds: document.timeout_ms }))}</dd>
          <dt>${p.escape(uiText.text("workbench.agent-review.inherited-env"))}</dt><dd>${p.escape(document.env_allowlist?.length ? format.list.text(document.env_allowlist) : uiText.text("workbench.agent-review.not-supplied"))}</dd>
          <dt>${p.escape(uiText.text("workbench.agent-review.execution-scope"))}</dt><dd>${p.escape(document.escalate === undefined ? uiText.text("workbench.agent-review.not-supplied") : document.escalate ? uiText.text("workbench.agent-review.outside-once") : document.grants ? uiText.text("workbench.agent-review.extra-scope-once") : uiText.text("workbench.agent-review.within-turn"))}</dd>
        </dl></details>
      </div>`;
    case "tool-operation": {
      // Exact arguments stay reviewable, folded under the readable fields rather than in front of them.
      const registered = document.plugin_review;
      const ownerCard = registered ? `<section data-plugin-review-kind="${p.escape(registered.kind)}">${shown.headed ? "" : `<h4>${wordsHtml(registered.title_text, p.escape)}</h4>`}<dl class="agent-review-fields">${registered.fields.map(field => `<dt>${wordsHtml(field.label_text, p.escape)}</dt><dd translate="no">${p.escape(field.value)}</dd>`).join("")}</dl></section>` : "";
      // Which field holds the exact arguments is its key, set by the Host; its label is only for reading.
      const isExact = (field: { key: string; format?: string }) => field.key === "exact-arguments" || (field.key === "capability" && field.format === "exact");
      const exact = document.fields.filter(isExact), readable = document.fields.filter(field => !isExact(field));
      const said = shown.headed === true && !registered;
      if (said && !ownerCard && !document.fields.length) return "";
      return `<div class="agent-review-doc" data-agent-review-kind="tool-operation">${ownerCard}${said ? "" : `<p class="agent-review-meta">${wordsHtml(document.summary_text, p.escape)}</p>`}${readable.length ? `<dl class="agent-review-fields">${readable.map(field => `<dt>${wordsHtml(field.label_text, p.escape)}</dt>${field.value_text
        ? `<dd>${wordsHtml(field.value_text, p.escape)}</dd>` : `<dd translate="no">${field.opens === undefined ? p.escape(field.value) : renderOpens(field.opens, field.value ?? "", p.escape)}</dd>`}`).join("")}</dl>` : ""}${exact.map(field => `<details class="agent-review-bounds" data-review-detail="${field.key === "capability" ? "capability" : "arguments"}"><summary>${field.key === "capability" ? wordsHtml(field.label_text, p.escape) : p.escape(uiText.text("workbench.agent-review.arguments"))}</summary><pre>${p.escape(field.value ?? "")}</pre></details>`).join("")}</div>`;
    }
    case "mcp": return `<div class="agent-review-doc" data-agent-review-kind="mcp"><p>${p.escape(document.server + " · " + document.tool)}</p><pre translate="no">${p.escape(document.arguments_json)}</pre></div>`;
    case "rewind": return `<div class="agent-review-doc" data-agent-review-kind="rewind">
      <p>${p.escape(uiText.text("workbench.agent-review.checkpoint", { id: document.checkpoint_id }))}</p>
      <p>${uiText("workbench.agent-review.rewind-boundary")}</p>
      ${document.files.map(file => `<section><p class="agent-review-target">${p.escape(file.path)} · ${uiText(RESTORE_WORD[file.change])}</p>
        <details data-review-detail="${p.escape("before:" + file.path)}"><summary>${uiText("workbench.agent-review.current-contents")}</summary><pre>${p.escape(file.before_text === null ? uiText.text("workbench.agent-review.file-missing") : file.before_text === "" ? uiText.text("workbench.agent-review.empty-file") : file.before_text)}</pre></details>
        <p>${uiText("workbench.agent-review.after-rewind")}</p><pre>${p.escape(file.after_text === null ? uiText.text("workbench.agent-review.file-will-be-missing") : file.after_text === "" ? uiText.text("workbench.agent-review.empty-file") : file.after_text)}</pre></section>`).join("")}</div>`;
    case "step-continuation": return `<div class="agent-review-doc" data-agent-review-kind="step-continuation">
      ${document.finished ? `<p>${p.escape(uiText.text("workbench.agent-review.step-finished", { title: document.finished.title }))}</p>` : ""}
      <p class="agent-review-target">${p.escape(uiText.text("workbench.agent-review.step-next", { title: document.next.title }))}</p>
      <p class="agent-review-meta">${p.escape(uiText.text("workbench.agent-review.step-continue-hint"))}</p></div>`;
    default:
      // An unknown document kind is shown as its kind, never silently dropped:
      // a user must not approve something the surface refused to describe.
      return "";
  }
}

/** Shell-style display of one argv word; the review still passes argv verbatim, this is only how it reads. */
function shellWord(word: string): string {
  return word !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
}
