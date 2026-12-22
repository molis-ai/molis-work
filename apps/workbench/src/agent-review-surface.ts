import { listArg, dateArg, say, t as uiText, renderButton, renderStateRing, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {
  AgentPluginOperation,
  AgentReviewDocument,
  AgentReviewRow,
  AgentReviewStatus,
  AgentReviewWords,
  AgentToolReviewField,
  ReviewNotice,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { readReviewNotice, readReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { compareTexts, reviewTextChange, type ReviewTextChange } from "@molis-ai/molis-work-plugin-sdk";
import { renderTextDiff, reviewChecks } from "./agent-review-diff.js";

/**
 * The Host's review surface: where a user decides whether an Agent's side
 * effect may happen.
 *
 * The session and work-line cards share the proposal renderer here. Only the
 * Host's protected person entries can submit a decision to the review queue.
 */

/** A plugin's own words on its card: a key it owns, or its literal text (`OwnedTextRef`). */
const ownedText = (value: unknown): value is OwnedTextRef => typeof value === "object" && value !== null
  && (typeof (value as { literal?: unknown }).literal === "string" || typeof (value as { owner?: unknown }).owner === "string" && typeof (value as { key?: unknown }).key === "string");
const fileMode = (value: unknown) => value === "100644" || value === "100755";
/** The Host's words on its own card: pieces of data shown as they are, or its words read in the viewer's language. */
const reviewWords = (value: unknown): value is AgentReviewWords => Array.isArray(value) && value.every(word => typeof word === "string" || ownedText(word));
const wordsHtml = (words: AgentReviewWords, escape: (text: string) => string) => words.map(word => typeof word === "string" ? escape(word) : say(word)).join("");
const wordsText = (words: AgentReviewWords) => readReviewWords(words, text => say.text(text));
const toolField = (field: unknown): field is AgentToolReviewField => typeof field === "object" && field !== null
  && typeof (field as { key?: unknown }).key === "string" && reviewWords((field as { label_text?: unknown }).label_text)
  && (typeof (field as { value?: unknown }).value === "string" ? (field as { value_text?: unknown }).value_text === undefined || reviewWords((field as { value_text?: unknown }).value_text)
    : (field as { value?: unknown }).value === undefined && reviewWords((field as { value_text?: unknown }).value_text));
/** A queue notice in the viewer's language; a person's own note stays as they wrote it. */
const noticeText = (notice: ReviewNotice | string) => typeof notice === "string" ? notice : readReviewNotice(notice, text => say.text(text));
/** Other conversations under way on the same file, each in the Host's words, in one sentence. */
const concurrentText = (sessions: readonly AgentReviewWords[]) => uiText.text("workbench.agent-review.concurrent", { sessions: listArg(sessions.map(wordsText)) });
/** A card field: the plugin's label with either data shown as it is (`value`) or the plugin's own words for it (`value_text`). */
const reviewField = (field: unknown): field is PluginReviewField => typeof field === "object" && field !== null && ownedText((field as { label_text?: unknown }).label_text)
  && (typeof (field as { value?: unknown }).value === "string" ? (field as { value_text?: unknown }).value_text === undefined
    : (field as { value?: unknown }).value === undefined && ownedText((field as { value_text?: unknown }).value_text));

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
.agent-review-doc dt { color:var(--muted); }
.agent-review-doc dd { margin:0; }
.agent-review-fields dd { white-space:pre-wrap; max-height:220px; overflow:auto; }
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
.agent-review-deck__status[role=alert] { color:var(--ink); }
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
.agent-review-card__more > .agent-review-doc { margin:0; }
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
.agent-review-op small { font-size:12px; line-height:1.5; opacity:.72; }
.agent-review-op__rec { padding:0 6px; border-radius:var(--r-tag,6px); background:color-mix(in srgb, currentColor 14%, transparent); font-size:11px; font-weight:400; line-height:18px; }
.agent-review-op__key { display:grid; place-items:center; flex:none; min-width:18px; height:18px; padding:0 4px; border-radius:5px; box-shadow:inset 0 0 0 1px currentColor; font:500 11px/18px inherit; opacity:.42; }
.agent-review-op__on { display:none; place-items:center; flex:none; width:18px; }
.agent-review-op__on svg { width:15px; height:15px; }
.agent-review-op[aria-pressed=true] .agent-review-op__key { display:none; }
.agent-review-op[aria-pressed=true] .agent-review-op__on { display:grid; }
.agent-review-other { display:grid; min-height:46px; padding:4px 4px 8px 14px; border-radius:11px; box-shadow:inset 0 0 0 1px var(--control-border); color:var(--muted); transition:box-shadow var(--dur-hover) var(--ease-quint); }
.agent-review-other:focus-within { box-shadow:inset 0 0 0 1.5px var(--accent); }
.agent-review-other.is-on { box-shadow:inset 0 0 0 1.5px var(--ink); }
.agent-review-other__line { display:flex; align-items:flex-start; gap:10px; min-width:0; }
.agent-review-other__line > svg { flex:none; width:15px; height:15px; margin-top:10px; }
.agent-review-other__line > .mw-btn { flex:none; }
.agent-review-other textarea.agent-review-other__input { flex:1; min-width:0; min-height:34px; --fit-max:160px; padding:7px 0; border:0; border-radius:0; background:none; box-shadow:none; color:var(--ink); font:inherit; font-size:13px; line-height:1.45; }
.agent-review-other textarea.agent-review-other__input:focus-visible { outline:none; }
.agent-review-other__input::placeholder { color:var(--muted); }
.agent-review-other > small { padding-left:25px; font-size:12px; line-height:1.5; }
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
  | "pending"
  | "approved"
  | "done"
  | "failed"
  | "rejected"
  | "cancelled";

export function reviewPhase(row: Pick<AgentReviewRow, "receipt">): AgentReviewPhase {
  if (row.receipt?.effect_uncertain) return "reconcile";
  const status: AgentReviewStatus = row.receipt?.status ?? "pending";
  if (status !== "approved") return status;
  if (row.receipt?.effect_error !== null && row.receipt?.effect_error !== undefined) return "failed";
  return row.receipt?.effect_settled === true ? "done" : "approved";
}

/** Only a pending item can still be decided. Everything else is settled history. */
export function isDecidable(row: AgentReviewRow, readable = isReviewDocumentReadable(row.request.document)): boolean {
  return reviewPhase(row) === "pending" && (readable && row.decisions.approve.available
    || (readable || row.request.document.kind === "text-edit") && row.decisions.reject.available);
}

export function isReviewDocumentReadable(document: AgentReviewDocument, change?: ReviewTextChange | null): boolean {
  switch (document.kind) {
    // A plugin's card, in one of the two shapes the platform draws (batch 109-2); its words are the plugin's own.
    case "file-changes": return ownedText(document.title_text) && ownedText(document.action_text)
      && [document.boundary_text, document.before_label_text, document.after_label_text].every(text => text === undefined || ownedText(text))
      && (document.fields === undefined || Array.isArray(document.fields) && document.fields.every(reviewField))
      && Array.isArray(document.files) && document.files.length > 0 && document.files.every(file => typeof file.path === "string"
        && (file.before_text === null ? file.before_mode === null : typeof file.before_text === "string" && fileMode(file.before_mode))
        && (file.after_text === null ? file.after_mode === null : typeof file.after_text === "string" && fileMode(file.after_mode)));
    case "operation": return ownedText(document.title_text) && ownedText(document.action_text) && (document.boundary_text === undefined || ownedText(document.boundary_text))
      && Array.isArray(document.fields) && document.fields.every(reviewField);
    case "text-edit": return (change === undefined ? reviewTextChange(document) : change) !== null
      && (document.concurrent_text === undefined || Array.isArray(document.concurrent_text) && document.concurrent_text.every(reviewWords));
    case "command": return typeof document.command === "string" && Array.isArray(document.args)
      && (document.workspace_path === undefined || typeof document.workspace_path === "string")
      && document.args.every(arg => typeof arg === "string") && typeof document.cwd === "string" && Number.isFinite(document.timeout_ms)
      && (document.env_allowlist === undefined || Array.isArray(document.env_allowlist) && document.env_allowlist.every(name => typeof name === "string"))
      && (document.escalate === undefined || typeof document.escalate === "boolean")
      && (document.same_files === undefined || Number.isSafeInteger(document.same_files?.argument) && typeof document.same_files.directory === "string" && typeof document.same_files.suffix === "string")
      && (document.after_write_check === undefined || typeof document.after_write_check?.display_name === "string" && Number.isSafeInteger(document.after_write_check.version))
      && (document.grants === undefined || typeof document.grants.network === "boolean" && Array.isArray(document.grants.paths)
        && document.grants.paths.every(grant => typeof grant.path === "string" && (grant.access === "read" || grant.access === "write")));
    case "tool-operation": return reviewWords(document.summary_text) && Array.isArray(document.fields) && document.fields.every(toolField)
      && (document.plugin_review === undefined || Boolean(document.plugin_review && typeof document.plugin_review.kind === "string"
        && typeof document.plugin_review.title === "string" && Array.isArray(document.plugin_review.fields)
        && document.plugin_review.fields.every(field => field && typeof field.label === "string" && typeof field.value === "string")));
    case "mcp": return typeof document.server === "string" && typeof document.tool === "string" && typeof document.arguments_json === "string";
    case "step-continuation": return typeof document.next?.title === "string" && typeof document.next.cell_id === "string"
      && (document.finished === undefined || typeof document.finished.title === "string");
    case "rewind": return typeof document.checkpoint_id === "string" && Array.isArray(document.files) && document.files.length > 0
      && document.files.every(file => typeof file.path === "string" && (file.before_text === null || typeof file.before_text === "string")
        && (file.after_text === null || typeof file.after_text === "string")
        && (file.change === "create" ? file.before_text === null && typeof file.after_text === "string"
          : file.change === "delete" ? typeof file.before_text === "string" && file.after_text === null
          : file.change === "restore" && typeof file.before_text === "string" && typeof file.after_text === "string"));
    default: return false;
  }
}

const SOURCE_WORD = {
  ai: "workbench.agent-review.source-ai",
  policy: "workbench.agent-review.source-policy",
  person: "workbench.agent-review.source-person",
  delegation: "workbench.agent-review.source-delegation",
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
  const sorted = [...model.rows].sort((a, b) => reviewPriority(a) - reviewPriority(b) || b.request.requested_at.localeCompare(a.request.requested_at));
  // 105-1b scheme D: what a round still asks of the person is decided one card at a time, the round's cards kept together.
  const rounds = new Map<string, AgentReviewRow[]>();
  for (const row of sorted) if (inDeck(row)) rounds.set(row.request.run!.run_id, [...rounds.get(row.request.run!.run_id) ?? [], row]);
  const drawn = new Set<string>();
  return `<section class="agent-review" data-agent-review>
    ${sorted.map((row) => {
      if (!inDeck(row)) return p.rowWords ? p.rowWords(row, () => renderRow(row, p)) : renderRow(row, p);
      const run = row.request.run!.run_id;
      if (drawn.has(run)) return "";
      drawn.add(run);
      return renderDeck(run, rounds.get(run)!, p);
    }).join("")}
  </section>`;
}

/** A round's own proposal the person can still decide. A Host operation with no round keeps its own card: there is no round to answer. */
function inDeck(row: AgentReviewRow): boolean {
  return row.request.run !== null && reviewPhase(row) === "pending" && isDecidable(row);
}

/** One choice a round's card offers (105-1b scheme D). Nothing is chosen in advance; `later` and the note line are the client's. */
type DeckChoice = "approve" | "always" | "files" | "skip" | "fix";
interface DeckOption { readonly value: DeckChoice; readonly title: string; readonly description: string; readonly recommended?: boolean; readonly danger?: boolean; readonly attrs: string }

/** A round's comment goes back to the round: the kinds that already took a refusal's reason (W5-01-CODING-48). */
const takesNote = (row: AgentReviewRow) => Boolean(row.request.run) && ["text-edit", "command", "tool-operation", "mcp"].includes(row.request.document.kind);
/**
 * What the card may keep for good: the same in-boundary command (`remember: "permanent"`), that command with another file of the folder
 * the Host names (`remember: "files"`), or an MCP tool its owner offers to remember (`remember_tool`, D-22). The Host decides what it covers.
 */
const rememberable = (row: AgentReviewRow) => row.request.remember_tool === true || row.request.document.kind === "command" && row.request.document.escalate === false
  && row.request.document.grants === undefined && !row.request.document.session_rule_blocked && Boolean(row.request.run);
/** Files the approved operation removes, from the document's own structure (a deleted file has no text after), never from its words. */
function deletedFiles(document: AgentReviewDocument): number {
  return document.kind === "file-changes" && Array.isArray(document.files) ? document.files.filter(file => file.after_text === null).length
    : document.kind === "rewind" && Array.isArray(document.files) ? document.files.filter(file => file.change === "delete").length : 0;
}
const DECK_RINGS: readonly StateRingState[] = ["idle", "done", "cancelled", "paused", "approval", "saving"];

/**
 * A round's pending proposals as one deck: the round's line (「这一轮等你处理 N 项」, how many are chosen, fold), then one card at a time.
 * Every card is drawn here and the client shows the one being decided: the person's choices, the page, the fold and the note line live
 * in the page, so a refresh redraws the same deck and the client lays them back on (scripts/client/agent-review.ts). With more than one
 * card there is a pager with one mark per card and a summary that submits the chosen cards together; with one, a choice submits it.
 */
function renderDeck(run: string, rows: readonly AgentReviewRow[], p: AgentReviewPrimitives): string {
  const items = [...rows].sort((a, b) => a.request.requested_at.localeCompare(b.request.requested_at) || a.request.review_id.localeCompare(b.request.review_id));
  const many = items.length > 1, id = (part: string) => p.escape(`agent-review-${part}-${run}`);
  const word = (key: string, values?: Record<string, string | number>) => p.escape(uiText.text(key, values));
  const questions = new Map(items.map(row => [row.request.review_id, p.rowWords ? p.rowWords(row, () => deckQuestion(row, p)) : deckQuestion(row, p)]));
  const cards = items.map((row, index) => p.rowWords ? p.rowWords(row, () => renderDeckCard(row, questions.get(row.request.review_id)!, index > 0, p)) : renderDeckCard(row, questions.get(row.request.review_id)!, index > 0, p)).join("");
  const later = renderButton({ variant: "ghost", icon: "clock", label: uiText.text("workbench.agent-review.deck-later"),
    attrs: { "data-deck-choice": "later", "data-deck-key": "later", "aria-pressed": "false", title: uiText.text("workbench.agent-review.deck-later-title") } });
  const pager = many ? `<nav class="agent-review-pager" aria-label="${word("workbench.agent-review.deck-pager")}">
      ${renderButton({ variant: "ghost", iconOnly: true, icon: "chevron-left", label: uiText.text("workbench.agent-review.deck-prev"), disabled: true, attrs: { "data-deck-page": "prev", "data-deck-key": "prev", "aria-keyshortcuts": "ArrowLeft" } })}
      <span class="agent-review-pager__n" data-deck-n>${word("workbench.agent-review.deck-page", { i: 1, n: items.length })}</span>
      ${renderButton({ variant: "ghost", iconOnly: true, icon: "chevron-right", label: uiText.text("workbench.agent-review.deck-next"), attrs: { "data-deck-page": "next", "data-deck-key": "next", "aria-keyshortcuts": "ArrowRight" } })}
      <span class="agent-review-pager__marks">${items.map(row => `<button type="button" class="agent-review-pager__mark" data-deck-goto="${p.escape(row.request.review_id)}" data-deck-key="pip:${p.escape(row.request.review_id)}">${renderStateRing({ state: "idle" })}</button>`).join("")}</span>
    </nav>` : "";
  const summary = many ? `<section class="agent-review-deck__sheet agent-review-sum" data-deck-summary data-deck-key="summary" tabindex="-1" aria-labelledby="${id("sum")}" hidden>
      <h4 class="agent-review-card__q" id="${id("sum")}">${word("workbench.agent-review.deck-sum-title")}</h4>
      <p class="agent-review-sum__hint">${word("workbench.agent-review.deck-sum-hint")}</p>
      <div class="agent-review-sum__list" role="list">${items.map(row => `<div role="listitem"><button type="button" class="agent-review-sum__row" data-deck-goto="${p.escape(row.request.review_id)}" data-deck-key="sum:${p.escape(row.request.review_id)}"><span class="agent-review-sum__lead" data-deck-sum-ring>${renderStateRing({ state: "idle" })}</span><span class="agent-review-sum__name">${questions.get(row.request.review_id)}<small data-deck-sum-note hidden></small></span><span class="agent-review-sum__choice" data-deck-sum-choice></span></button></div>`).join("")}</div>
      <p class="agent-review-sum__line" data-deck-line role="status" aria-live="polite"></p>
      <div class="agent-review-deck__foot">${renderButton({ variant: "ghost", icon: "chevron-left", label: uiText.text("workbench.agent-review.deck-back"), attrs: { "data-deck-page": "back", "data-deck-key": "back" } })}<span class="agent-review-deck__gap"></span>${renderButton({ variant: "primary", label: uiText.text("workbench.agent-review.deck-submit", { n: 0 }), key: "⌘↵", disabled: true, attrs: { "data-deck-submit": "", "data-deck-key": "submit", "aria-keyshortcuts": "Meta+Enter Control+Enter" } })}</div>
    </section>` : "";
  return `<section class="agent-review-deck" data-agent-review-deck="${p.escape(run)}" aria-labelledby="${id("deck")}">
    <header class="agent-review-deck__head">
      <span class="agent-review-deck__mark">${renderStateRing({ state: "approval" })}</span>
      <h3 class="agent-review-deck__title" id="${id("deck")}">${word("workbench.agent-review.deck-title", { n: items.length })}</h3>
      <span class="agent-review-deck__chosen" data-deck-chosen hidden></span>
      <span class="agent-review-deck__gap"></span>
      ${renderButton({ variant: "ghost", iconOnly: true, icon: "chevron-up", label: uiText.text("workbench.agent-review.deck-collapse"), attrs: { "data-deck-fold": "", "data-deck-key": "fold", "aria-expanded": "true", "aria-controls": id("body"), "aria-keyshortcuts": "Escape" } })}
    </header>
    <p class="agent-review-deck__status" data-deck-status role="status" hidden></p>
    <div class="agent-review-deck__body" id="${id("body")}" data-deck-body>
      <div class="agent-review-deck__sheet" data-deck-sheet>${cards}<div class="agent-review-deck__foot">${pager}<span class="agent-review-deck__gap"></span>${later}</div></div>
      ${summary}
    </div>
    <template data-deck-rings>${DECK_RINGS.map(state => renderStateRing({ state })).join("")}</template>
  </section>`;
}

/** The card's question: the operation and its target, the target as data (a path, a command line) in its own words. */
function deckQuestion(row: AgentReviewRow, p: AgentReviewPrimitives): string {
  const document = row.request.document;
  const code = (text: string) => `<code class="agent-review-card__code" translate="no">${p.escape(text)}</code>`;
  const verb = (key: string) => p.escape(uiText.text(key));
  if (document.kind === "text-edit") {
    const change = reviewTextChange(document);
    const counts = change ? `<span class="agent-review-card__count"><span data-added>+${change.proposed.ops.filter(op => op.kind === "insert").length}</span> <span data-removed>−${change.proposed.ops.filter(op => op.kind === "delete").length}</span></span>` : "";
    return `${verb(document.exists ? "workbench.agent-review.deck-verb-edit" : "workbench.agent-review.deck-verb-create")} ${code(document.target_path)}${counts}`;
  }
  if (document.kind === "command" && isReviewDocumentReadable(document)) return `${verb("workbench.agent-review.deck-verb-run")} ${code(reviewLabel(row))}`;
  if (document.kind === "mcp" && isReviewDocumentReadable(document)) return `${verb("workbench.agent-review.deck-verb-call")} ${code(document.tool)}`;
  if (document.kind === "tool-operation" && isReviewDocumentReadable(document)) return document.plugin_review?.title ? p.escape(document.plugin_review.title)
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
  return line(document.kind === "file-changes" || document.kind === "operation" ? "package" : "workflow", [document.kind === "tool-operation" && document.tool !== "dispatch-subagent" && document.tool !== "steer-subagent" ? word("workbench.agent-review.tool") : reviewLabel(row)]);
}

/** The answers a card offers, in the order the number keys follow. Which one ↵ picks is the default: none for a deletion. */
function deckOptions(row: AgentReviewRow, readable: boolean, p: AgentReviewPrimitives): { options: DeckOption[]; fallback: DeckChoice | null } {
  const document = row.request.document, word = (key: string, values?: Record<string, string | number>) => uiText.text(key, values);
  const id = p.escape(row.request.review_id), deletes = deletedFiles(document);
  const canApprove = readable && row.decisions.approve.available;
  const fix = readable && document.kind === "text-edit" && row.request.run ? reviewChecks(document).note : undefined;
  const change = document.kind === "text-edit" ? reviewTextChange(document) : null;
  const approved = document.kind === "text-edit" && change
    ? document.exists ? word("workbench.agent-review.deck-approve-edit", { added: change.proposed.ops.filter(op => op.kind === "insert").length, removed: change.proposed.ops.filter(op => op.kind === "delete").length })
      : word("workbench.agent-review.deck-approve-create", { added: change.proposed.ops.filter(op => op.kind === "insert").length })
    : document.kind === "command" && (document.escalate || document.grants) ? word("workbench.agent-review.deck-approve-extra")
    : document.kind === "command" ? word("workbench.agent-review.deck-approve-command")
    : document.kind === "step-continuation" ? word("workbench.agent-review.step-continue-hint")
    : word("workbench.agent-review.deck-approve-once");
  const errors = document.kind === "text-edit" && document.checks?.diagnostics.state === "errors" ? document.checks.diagnostics.errors.length + document.checks.diagnostics.more : 0;
  const options: DeckOption[] = [
    ...fix && row.decisions.reject.available ? [{ value: "fix" as const, title: word("workbench.agent-review.checks-fix-first"), description: word("workbench.agent-review.deck-fix-desc", { n: errors }),
      recommended: true, attrs: `data-agent-review-reject="${id}" data-agent-review-fix data-agent-review-note="${p.escape(fix)}"` }] : [],
    ...canApprove ? [{ value: "approve" as const, title: word(deletes ? "workbench.agent-review.deck-approve-delete" : "workbench.agent-review.deck-approve"), description: approved,
      recommended: !fix && !deletes, danger: deletes > 0, attrs: `data-agent-review-approve="${id}"` }] : [],
    ...canApprove && rememberable(row) ? [{ value: "always" as const, title: word(row.request.remember_tool ? "workbench.agent-review.deck-always-tool" : "workbench.agent-review.deck-always"),
      description: word(row.request.remember_tool ? "workbench.agent-review.deck-always-tool-desc" : "workbench.agent-review.deck-always-desc"),
      attrs: `data-agent-review-approve="${id}" data-agent-review-remember` }] : [],
    ...canApprove && rememberable(row) && document.kind === "command" && document.same_files ? [{ value: "files" as const, title: word("workbench.agent-review.deck-always-files"),
      description: word("workbench.agent-review.deck-always-files-desc", { directory: document.same_files.directory, suffix: document.same_files.suffix }),
      attrs: `data-agent-review-approve="${id}" data-agent-review-remember="files"` }] : [],
    ...row.decisions.reject.available ? [{ value: "skip" as const, title: word("workbench.agent-review.deck-skip"),
      description: word(takesNote(row) ? "workbench.agent-review.deck-skip-desc" : "workbench.agent-review.deck-skip-plain"), attrs: `data-agent-review-reject="${id}"` }] : [],
  ];
  return { options, fallback: options.find(option => option.recommended)?.value ?? null };
}

function renderDeckCard(row: AgentReviewRow, question: string, hidden: boolean, p: AgentReviewPrimitives): string {
  const document = row.request.document, reviewId = p.escape(row.request.review_id), key = (part: string) => `${part}:${reviewId}`;
  const change = document.kind === "text-edit" ? reviewTextChange(document) : undefined;
  const readable = isReviewDocumentReadable(document, change);
  const { options, fallback } = deckOptions(row, readable, p);
  const word = (name: string, values?: Record<string, string | number>) => p.escape(uiText.text(name, values));
  // A4-2: the check before review stays under the file's name; the full change it was run on folds away with the rest.
  const checks = document.kind === "text-edit" && readable ? reviewChecks(document).html : "";
  const blocked = !row.decisions.approve.available && (readable || document.kind !== "text-edit") ? `<p class="agent-review-error">${say(row.decisions.approve.reason)}</p>` : "";
  const notes = [
    !readable ? `<p class="agent-review-error" role="alert">${word(document.kind === "text-edit" ? "workbench.agent-review.change-unavailable" : "workbench.agent-review.unreadable")}</p>` : "",
    document.kind === "text-edit" && document.concurrent_text?.length ? `<p class="agent-review-concurrent" role="note">${p.escape(concurrentText(document.concurrent_text))}</p>` : "",
    document.kind === "command" && readable && leakedMarkup([document.command, ...document.args].join(" ")) ? `<p class="agent-review-warning" role="note">${word("workbench.agent-review.leaked-markup", { example: "</arg…>, <item>" })}</p>` : "",
  ].join("");
  const more = renderButton({ variant: "ghost", icon: "chevron-down", label: uiText.text(document.kind === "text-edit" ? "workbench.agent-review.deck-more-diff" : "workbench.agent-review.deck-more-detail"),
    attrs: { "data-deck-more": "", "data-deck-key": key("more"), "aria-expanded": "false", "aria-controls": `agent-review-more-${reviewId}` } });
  const permission = readable && row.decisions.approve.available && row.work_permission_available
    ? renderButton({ variant: "ghost", label: uiText.text("workbench.authorization.choose"), attrs: { "data-agent-review-permission": "" } }) : "";
  const answers = options.map((option, index) => `<button type="button" class="agent-review-op${option.danger ? " is-danger" : ""}" data-deck-choice="${option.value}" data-deck-key="${key(`opt-${option.value}`)}" ${option.attrs} aria-pressed="false" aria-keyshortcuts="${index + 1}">
      <span class="agent-review-op__text"><span class="agent-review-op__title">${p.escape(option.title)}${option.recommended ? `<span class="agent-review-op__rec">${word("workbench.agent-review.deck-recommended")}</span>` : ""}</span><small>${p.escape(option.description)}</small></span>
      <kbd class="agent-review-op__key" aria-hidden="true">${index + 1}</kbd><span class="agent-review-op__on" aria-hidden="true">${p.icon("check")}</span></button>`).join("");
  // 「其他」: words for the round instead of an answer, the same draft the single card kept (decision 91: sent whole, never cut).
  const other = takesNote(row) && row.decisions.reject.available ? `<div class="agent-review-other">
      <span class="agent-review-other__line">${p.icon("edit")}<textarea class="agent-review-other__input" data-fit data-mw-plain-input data-agent-review-feedback data-deck-other data-deck-key="${key("other")}" rows="1" placeholder="${word("workbench.agent-review.deck-other-label")}" aria-label="${word("workbench.agent-review.deck-other-label")}" aria-describedby="agent-review-other-${reviewId}"></textarea>${renderButton({ variant: "ghost", iconOnly: true, icon: "send", label: uiText.text("workbench.agent-review.deck-other-send"), disabled: true, attrs: { "data-deck-choice": "note", "data-deck-key": key("send") } })}</span>
      <small id="agent-review-other-${reviewId}">${word("workbench.agent-review.deck-other-hint")}</small></div>` : "";
  return `<article class="agent-review-card" data-agent-review-item="${reviewId}" data-agent-review-version="${p.escape(row.request.reference.version)}" data-agent-review-phase="pending" data-deck-card data-deck-key="${key("card")}"${fallback ? ` data-deck-default="${fallback}"` : ""}${deletedFiles(document) ? " data-deck-deletes" : ""} tabindex="-1" aria-labelledby="agent-review-q-${reviewId}"${hidden ? " hidden" : ""}>
    ${deckScope(row, p)}
    <h4 class="agent-review-card__q" id="agent-review-q-${reviewId}">${question}</h4>
    ${checks}${blocked}${notes}
    <div class="agent-review-card__tools">${more}${permission}</div>
    <div class="agent-review-card__more" id="agent-review-more-${reviewId}" data-deck-more-body hidden>${readable || document.kind === "text-edit" ? renderAgentReviewDocument(document, p, change, { checks: Boolean(checks) }) : ""}</div>
    <p class="agent-review-card__current" data-deck-current hidden></p>
    <div class="agent-review-card__returned" data-deck-returned role="note" hidden><p data-deck-returned-text></p><dl data-deck-returned-diff hidden><dt>${word("workbench.agent-review.deck-was")}</dt><dd translate="no" data-deck-was></dd><dt>${word("workbench.agent-review.deck-now")}</dt><dd translate="no" data-deck-now></dd></dl></div>
    <div class="agent-review-card__answers" role="group" aria-label="${p.escape(uiText.text("workbench.agent-review.deck-group", { target: reviewLabel(row) }))}">${answers}${other}</div>
  </article>`;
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
    : document.kind === "rewind" ? uiText.text("workbench.agent-review.rewind")
    : document.kind === "step-continuation" && isReviewDocumentReadable(document) ? uiText.text("workbench.agent-review.step-next", { title: document.next.title })
    : row.request.kind === "command" ? uiText.text("workbench.agent-review.execute-command")
    : document.kind === "tool-operation" && document.tool === "dispatch-subagent" ? uiText.text("workbench.agent-review.dispatch")
    : document.kind === "tool-operation" && document.tool === "steer-subagent" ? uiText.text("workbench.agent-review.steer") : uiText.text("workbench.agent-review.tool");
}

function reviewMark(row: Pick<AgentReviewRow, "request" | "receipt">, phase: AgentReviewPhase) {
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
    title: row.request.document.kind === "tool-operation" && reviewWords(row.request.document.summary_text) && row.request.document.summary_text.length
      ? wordsText(row.request.document.summary_text) : reviewLabel(row),
    phase: reviewMark(row, phase).label,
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
    ${documentReadable || document.kind === "text-edit" ? renderAgentReviewDocument(document, p, change) : `<div class="agent-review-doc" data-agent-review-kind="${p.escape(document.kind)}"><p>${p.escape(uiText.text("workbench.agent-review.unreadable"))}</p></div>`}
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
function renderFields(fields: readonly PluginReviewField[], p: Pick<AgentReviewPrimitives, "escape">): string {
  return fields.length ? `<dl class="agent-review-fields">${fields.map(field => `<dt>${say(field.label_text)}</dt>${field.value_text
    ? `<dd>${say(field.value_text)}</dd>` : `<dd translate="no">${p.escape(field.value)}</dd>`}`).join("")}</dl>` : "";
}

/**
 * Who a plugin's operation is from (S-review-decision-provenance): the asking plugin's name as its Manifest words it, recorded by the
 * platform when the review was asked, never by the plugin's card. A round's own review shows none: the session already says whose it is.
 */
function renderOrigin(row: Pick<AgentReviewRow, "request">, p: Pick<AgentReviewPrimitives, "escape">): string {
  const operation = pluginOperation(row);
  if (!operation || !ownedText(operation.plugin_text)) return "";
  return `<span class="agent-review-plugin" data-agent-review-origin="${p.escape(row.request.plugin_id)}">${p.escape(uiText.text("workbench.agent-review.origin", { plugin: say.text(operation.plugin_text) }))}</span>`;
}

function renderFooter(row: AgentReviewRow, decidable: boolean, readable: boolean, p: AgentReviewPrimitives): string {
  const blocked = reviewPhase(row) === "pending" && !row.decisions.approve.available
    && (readable || row.request.document.kind !== "text-edit")
    ? `<p class="agent-review-error">${say(row.decisions.approve.reason)}</p>` : "";
  if (decidable) {
    const reviewId = p.escape(row.request.review_id);
    const canApprove = row.decisions.approve.available && readable;
    // New errors make sending them back the first choice; the person can still write the file as it is.
    const fix = readable && row.request.document.kind === "text-edit" && row.request.run ? reviewChecks(row.request.document).note : undefined;
    // A round's own proposals (edits, commands, dispatches, MCP calls) of any plugin can be refused with a reason the round receives.
    return `${blocked}${row.request.run && ["text-edit", "command", "tool-operation", "mcp"].includes(row.request.document.kind) ? `<label class="mw-field agent-review-feedback"><span class="mw-field__label">${uiText("workbench.agent-review.feedback")}</span><textarea class="mw-textarea" data-slot="textarea" data-agent-review-feedback aria-label="${uiText("workbench.agent-review.feedback")}" rows="1" placeholder="${uiText("workbench.agent-review.feedback-placeholder")}"></textarea><span class="mw-field__hint">${uiText("workbench.agent-review.feedback-hint")}</span></label>` : ""}<footer class="agent-review-actions">
      ${canApprove && row.work_permission_available ? `<button class="mw-btn mw-btn--ghost" type="button" data-agent-review-permission>${p.escape(uiText.text("workbench.authorization.choose"))}</button>` : ""}
      ${canApprove && row.request.document.kind === "command" && row.request.document.escalate === false && row.request.document.grants === undefined && !row.request.document.session_rule_blocked && row.request.run ? `<label class="agent-review-remember"><input type="checkbox" data-agent-review-remember>${p.escape(uiText.text("workbench.agent-review.remember-session"))}</label>` : ""}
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
      : source?.kind === "policy" && source.owner === "agent.workspace-tier" ? `<p class="agent-review-rule">${p.escape(source.set_by === "molis-work" ? uiText.text("workbench.agent-review.workspace-tier-default") : uiText.text("workbench.agent-review.workspace-tier", { actor: source.set_by, time: dateArg(source.set_at, "datetime") }))}${p.commandTierOn ? ` ${renderButton({ variant: "ghost", label: uiText.text("workbench.agent-review.workspace-tier-off"), attrs: { "data-agent-review-tier-off": "" } })}` : ""}</p>` : note === null || note === undefined ? "" : `<p>${p.escape(noticeText(note))}</p>`}
    ${error === null || error === undefined ? "" : `<p class="agent-review-error">${p.escape(noticeText(error))}</p>`}
    ${row.receipt?.effect_uncertain ? `<p class="agent-review-error">${p.escape(noticeText(row.receipt.effect_uncertain))}</p>` : ""}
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
  shown: { readonly checks?: boolean } = {}): string {
  switch (document.kind) {
    // A plugin's cards (batch 109-2): drawn by shape, every sentence and label in the plugin's own words, file names and contents as data.
    case "file-changes": return `<div class="agent-review-doc" data-agent-review-kind="file-changes">
      <p>${say(document.action_text)}</p>${renderFields(document.fields ?? [], p)}${document.boundary_text ? `<p>${say(document.boundary_text)}</p>` : ""}
      ${document.files.map((file, index) => renderFileChange(document, file, index, p)).join("")}</div>`;
    case "operation": return `<div class="agent-review-doc" data-agent-review-kind="operation"><p>${say(document.action_text)}</p>${renderFields(document.fields, p)}${document.boundary_text ? `<p>${say(document.boundary_text)}</p>` : ""}</div>`;
    case "text-edit": {
      const change = prepared === undefined ? reviewTextChange(document) : prepared;
      if (!change) return `<p class="agent-review-error" role="alert">${uiText("workbench.agent-review.change-unavailable")}</p>`;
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
        <pre class="agent-review-command" translate="no"><span class="agent-review-prompt" aria-hidden="true">$</span> ${p.escape([document.command, ...document.args].map(shellWord).join(" "))}</pre>
        ${document.after_write_check ? `<p class="agent-review-meta" data-agent-review-check>${p.escape(uiText.text("workbench.agent-review.after-write-check", { name: document.after_write_check.display_name, version: document.after_write_check.version }))}</p>` : ""}
        ${leakedMarkup([document.command, ...document.args].join(" ")) ? `<p class="agent-review-warning" role="note">${p.escape(uiText.text("workbench.agent-review.leaked-markup", { example: "</arg…>, <item>" }))}</p>` : ""}
        <p class="agent-review-meta">${p.escape(uiText.text("workbench.agent-review.command-scope", { directory: document.cwd === "." ? uiText.text("workbench.agent-review.workspace-root") : document.cwd, scope: uiText.text(document.escalate === undefined ? "workbench.agent-review.scope-missing" : document.escalate ? "workbench.agent-review.outside-sandbox" : document.grants ? "workbench.agent-review.extra-scope" : "workbench.agent-review.within-scope") }))}</p>
        ${document.grants ? `<div class="agent-review-grants" role="note" data-agent-review-grants><p>${p.escape(uiText.text("workbench.agent-review.asks-access"))}</p><ul>${document.grants.paths.map(grant => `<li><span class="agent-review-tag">${p.escape(grant.access === "write" ? uiText.text("workbench.agent-review.write") : uiText.text("workbench.agent-review.read"))}</span> <code>${p.escape(grant.path)}</code></li>`).join("")}${document.grants.network ? `<li><span class="agent-review-tag">${p.escape(uiText.text("workbench.agent-review.network"))}</span> ${p.escape(uiText.text("workbench.agent-review.requests-network"))}</li>` : ""}</ul><p class="agent-review-meta">${p.escape(uiText.text("workbench.agent-review.no-isolation"))}</p></div>` : ""}
        ${document.background ? `<p class="agent-review-background" role="note">${p.escape(document.outlives_run ? uiText.text("workbench.agent-review.background-outlives") : uiText.text("workbench.agent-review.background-ends"))}</p>` : ""}
        <details class="agent-review-bounds" data-review-detail="bounds"><summary>${p.escape(uiText.text("workbench.agent-review.execution-bounds"))}</summary><dl>
          ${document.workspace_path ? `<dt>${p.escape(uiText.text("workbench.agent-review.workspace"))}</dt><dd>${p.escape(document.workspace_path)}</dd>` : ""}
          <dt>${p.escape(uiText.text("workbench.agent-review.working-dir"))}</dt><dd>${p.escape(document.cwd)}</dd>
          <dt>${p.escape(uiText.text("workbench.agent-review.timeout"))}</dt><dd>${p.escape(document.background ? uiText.text("workbench.agent-review.background-no-limit") : uiText.text("workbench.agent-review.timeout-ms", { milliseconds: document.timeout_ms }))}</dd>
          <dt>${p.escape(uiText.text("workbench.agent-review.inherited-env"))}</dt><dd>${p.escape(document.env_allowlist?.join(", ") ?? uiText.text("workbench.agent-review.not-supplied"))}</dd>
          <dt>${p.escape(uiText.text("workbench.agent-review.execution-scope"))}</dt><dd>${p.escape(document.escalate === undefined ? uiText.text("workbench.agent-review.not-supplied") : document.escalate ? uiText.text("workbench.agent-review.outside-once") : document.grants ? uiText.text("workbench.agent-review.extra-scope-once") : uiText.text("workbench.agent-review.within-turn"))}</dd>
        </dl></details>
      </div>`;
    case "tool-operation": {
      // Exact arguments stay reviewable, folded under the readable fields rather than in front of them.
      const registered = document.plugin_review;
      const ownerCard = registered ? `<section data-plugin-review-kind="${p.escape(registered.kind)}"><h4>${p.escape(registered.title)}</h4><dl class="agent-review-fields">${registered.fields.map(field => `<dt>${p.escape(field.label)}</dt><dd>${p.escape(field.value)}</dd>`).join("")}</dl></section>` : "";
      // Which field holds the exact arguments is its key, set by the Host; its label is only for reading.
      const isExact = (field: { key?: string }) => field.key === "exact-arguments";
      const exact = document.fields.filter(isExact), readable = document.fields.filter(field => !isExact(field));
      return `<div class="agent-review-doc" data-agent-review-kind="tool-operation">${ownerCard}<p class="agent-review-meta">${wordsHtml(document.summary_text, p.escape)}</p>${readable.length ? `<dl class="agent-review-fields">${readable.map(field => `<dt>${wordsHtml(field.label_text, p.escape)}</dt>${field.value_text
        ? `<dd>${wordsHtml(field.value_text, p.escape)}</dd>` : `<dd translate="no">${p.escape(field.value)}</dd>`}`).join("")}</dl>` : ""}${exact.map(field => `<details class="agent-review-bounds" data-review-detail="arguments"><summary>${p.escape(uiText.text("workbench.agent-review.arguments"))}</summary><pre>${p.escape(field.value ?? "")}</pre></details>`).join("")}</div>`;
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
