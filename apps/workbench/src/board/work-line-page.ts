import { readFileSync } from "node:fs";
import { COMPOSER_LOADER_CLIENT_SCRIPT, THEME_BOOTSTRAP_SCRIPT, VISUAL_FOUNDATION_CLIENT_SCRIPT, renderIconSprite } from "@molis-ai/molis-work-design-system";
import { escapeHtml, icon, renderButton, renderComposer, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  appearanceHead, assistantComposerLabels, renderCardOwn, renderEventCard, renderEventPage, renderInfoLists, renderInfoTabs, renderLaterGroup,
  renderInlinePageText, renderLanguageHead, renderLineEvent, renderLineUnreadable, renderListEarlier, renderListGroup,
  renderOwnerMark, renderPlaceCard, renderReplyCarried, renderReplyPlaced, renderReplyReturned, renderReplyWaiting,
  renderSpeakUp, renderStackAnswered, renderStackHeading, renderStackItem, renderStackLook, renderTaskCard, renderTaskDecision, renderTaskRow, renderSuggestion, renderTaskSteps, renderWorkLine, SUGGESTION_STYLES,
  workState, type LineEventState, type LineEventView, type LineOwnerView, type TaskRowView, type WebLocale, type WorkbenchAppearance,
} from "@molis-ai/molis-work-app-workbench/board-parts";
import { CATALOG_FRAME_SCROLL, catalogBoardSay, catalogInlinePageText, studio } from "./board-text.js";

/** The board draws a suggestion of nobody's. */
const SAMPLE_KIND = { skill: { source: { kind: "plugin", plugin_id: "sample" }, install_id: "sample", skill_id: "sample" }, name: "" } as const;

/**
 * Work-line concept in the development board only. Keep the workbench markup and
 * theme roles, including state text. In particular, a status is never the edge
 * of a button, and ordinary list items share the paper they're printed on.
 */
export const WORK_LINE_FRAME_STYLES = `
body.immersive-workbench.mw-wls-page {
  background: var(--paper);
  color: var(--ink);
  font-family: var(--font-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  --wl-ground: var(--surface-soft);
  --wl-fill: var(--control-fill);
  --wl-line: var(--hairline);
  --wl-low: var(--ink-soft);
  --wl-shadow: var(--lift-2);
  --wl-run: var(--tone-progress);
  --wl-wait: var(--tone-attention);
  --wl-bad: var(--tone-blocked);
  --wl-ok: var(--tone-done);
  --wl-edge: clamp(12px, 3.6vw, 36px);
}
body.immersive-workbench.mw-wls-page .mw-wls {
  gap: clamp(34px, 5.4vw, 60px);
  max-width: 1060px;
  padding: 6px 2px 56px;
  grid-template-columns: minmax(0, 1fr);
  font-size: 14px;
  line-height: 1.5;
  & [hidden] { display: none; }
  & :focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  & .mw-wls__item { gap: 18px; align-content: start; grid-template-columns: minmax(0,1fr); scroll-margin-top: 12px; }
  & .mw-wls__stage { padding: 0; border-radius: 0; background: none; gap: 22px; grid-template-columns: minmax(0,1fr); }
  & .mw-wls__heading { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 16px; justify-content: space-between; min-height: 33px; }
  & .mw-wls__heading h2 { color: var(--ink); font-size: 17px; font-weight: 600; letter-spacing: -.025em; line-height: 1.4; }
  & .mw-wls__note { margin-top: -10px; color: var(--wl-low); max-width: 72ch; line-height: 1.7; }
  & .mw-wls__choices { display: flex; flex-wrap: wrap; gap: 2px; padding: 3px; background: var(--wl-fill); border-radius: 10px; }
  & :is(.mw-wls__choices button, [data-wl-restore], [data-wl-undo]) {
    background: none; border: 0; padding: 5px 11px; min-height: 27px; border-radius: 7px; font: inherit; font-size: 12px;
    color: var(--wl-low); cursor: pointer; line-height: 1.4; transition: background-color .14s, color .14s, box-shadow .14s;
  }
  & .mw-wls__choices button:hover { color: var(--ink); }
  & .mw-wls__choices button[aria-pressed=true] {
    color: var(--ink); font-weight: 550; background: var(--popover); box-shadow: var(--lift-1);
  }
  & [data-wl-example] { min-width: 0; scroll-margin-top: 16px; }
  & [data-wl-example] > h3 { font-size: 13px; color: var(--wl-low); font-weight: 500; margin: 0 0 10px; grid-column: 1/-1; }
  &:not([data-notes]) .mw-wls__note, &:not([data-all]) [data-wl-example] > h3, &[data-all] .mw-wls__choices { display: none; }
  /* Keep the mounted composer's own button insets and touch targets. */
  & .mw-btn:not(.mw-btn--icon-only, [data-wl-page] *) {
    min-height: 32px; height: auto; padding: 6px 13px; gap: 6px; font-size: 13px; line-height: 1.4; font-weight: 500;
    border-radius: 8px; border: 0; box-shadow: none; color: var(--ink); background: var(--wl-fill);
  }
  & :is(.mw-btn--ghost,.mw-btn[data-place-change],.work-decision .mw-btn[data-decision-answer=reject],.work-reply-actions button:last-child):not(.mw-btn--icon-only) {
    background: transparent; color: var(--wl-low); padding-inline: 7px;
  }
  & .mw-btn[data-place-change] { padding: 3px 7px; min-height: 24px; font-size: 12px; }
  & .mw-btn:not(:disabled, [data-wl-page] *):hover { background: color-mix(in srgb, var(--ink) 9%, var(--paper)); color: var(--ink); }
  & :is(.mw-btn--primary,.work-stack-body [data-decision-answer=approve],.work-reply-waiting .mw-btn):not(:disabled, [data-wl-page] *) {
    background: var(--ink); color: var(--paper); box-shadow: var(--lift-1);
  }
  & :is(.mw-btn--primary,.work-stack-body [data-decision-answer=approve],.work-reply-waiting .mw-btn):not(:disabled, [data-wl-page] *):hover {
    background: color-mix(in srgb, var(--ink) 85%, var(--paper));
  }
  & .mw-btn--icon-only:not(:where([data-wl-page] *)) { width: 30px; min-width: 30px; height: 30px; min-height: 30px; background: none; color: var(--wl-low); border: 0; box-shadow: none; }
  & .mw-btn--icon-only:not(:where([data-wl-page] *)) svg { width: 16px; height: 16px; }

  /* Event rhythm and status marks. */
  & [data-wl-specimen=wl-event] [data-wl-example] { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 6px 12px; }
  & [data-wl-specimen=wl-event] [data-wl-example]:not([data-wl-example="0"]) { grid-template-columns: repeat(2,minmax(0,1fr)); }
  & .work-event[data-state] {
    display: flex; align-items: center; justify-content: start; border: 0; border-radius: 12px; box-shadow: none;
    color: var(--ink); background: transparent; padding: 13px 15px; gap: 12px; width: 100%; min-width: 0; max-width: none;
    height: auto; min-height: 62px; text-align: start; white-space: normal;
  }
  & .work-event[data-state]:hover { background: var(--wl-ground); }
  & .work-event[data-state][aria-current] { background: var(--wl-fill); }
  & .work-event-n { gap: 3px; }
  & .work-event-name, & .work-event-note { min-width: 0; text-align: start; white-space: normal; overflow-wrap: anywhere; }
  & .work-event-name { font-size: 14px; font-weight: 520; color: var(--ink); line-height: 1.45; }
  & .work-event-note, & .work-event-state { display: block; color: var(--wl-low); font-size: 12px; font-weight: 400; line-height: 1.45; }
  & .work-event[data-state=failed] .work-event-note { color: var(--wl-bad); }
  & .work-event:is([data-state=wait],[data-state=verify]) .work-event-note { color: var(--wl-wait); }
  & .work-event:is([data-state=gone],[data-state=done],[data-state=denied]) .work-event-name { color: var(--wl-low); }
  & .work-event[data-state=denied] .work-event-name:empty { display: none; }
  & .work-event[data-state=unreadable] { gap: 8px; flex-wrap: wrap; }
  & .work-event[data-state=unreadable] > svg { color: var(--wl-low); }
  & .work-event[data-fresh] .work-event-name::after { content: ""; display: inline-block; margin-inline-start: 7px; margin-bottom: 3px; border-radius: 50%; width: 5px; height: 5px; background: var(--wl-run); }
  & .work-dg[data-g] { box-sizing: border-box; margin: 0; width: 14px; height: 14px; border-radius: 50%; }
  & .work-dg[data-g=run] { border: 2px solid color-mix(in srgb, var(--wl-run) 23%, transparent); border-block-start-color: var(--wl-run); border-inline-end-color: var(--wl-run); transform: none; }
  & .work-dg[data-g=wait] { border: 1.5px dashed var(--wl-low); }
  & .work-dg[data-g=next] { border: 1.5px solid color-mix(in srgb, var(--ink) 31%, var(--paper)); }
  & .work-dg:is([data-g=bad],[data-g=you]) { background: currentColor; border: 3px solid transparent; background-clip: padding-box; box-shadow: inset 0 0 0 1px currentColor; }
  & .work-dg[data-g=bad] { color: var(--wl-bad); }
  & .work-dg[data-g=you] { color: var(--wl-wait); }
  & .work-dg[data-g=done] { color: var(--wl-ok); background: color-mix(in srgb, var(--wl-ok) 12%, transparent); }

  & [data-wl-specimen=wl-event] .work-event:has(.work-event-mark) {
    display: grid; grid-template-columns: 31px max-content minmax(0,1fr); grid-template-rows: max-content max-content; align-content: center; align-items: center; gap: 3px 6px;
    & .work-event-mark { grid-area: 1 / 1 / 3 / 2; width: 28px; height: 28px; color: color-mix(in srgb,var(--event-hue) 72%,var(--ink)); background: color-mix(in srgb,var(--event-hue) 9%,transparent); border-radius: 8px; }
    & .work-event-mark svg { width: 16px; height: 16px; }
    & .work-event-n { display: contents; }
    & .work-event-name { grid-area: 1 / 2 / 2 / -1; }
    & .work-event-note { grid-area: 2 / 3; }
    & .work-dg { grid-area: 2 / 2; width: 11px; height: 11px; }
  }
  & [data-wl-specimen=wl-event] .work-event[aria-current] .work-event-mark { background: var(--popover); box-shadow: 0 1px 2px var(--wl-line); }

  /* The action stack is the raised object. Its two edges only appear for additional work. */
  & [data-wl-specimen=wl-stack] [data-wl-example] {
    background: var(--wl-ground); padding: clamp(20px,5vw,48px) var(--wl-edge); border-radius: 18px;
    display: grid; grid-template-columns: minmax(0,1fr); align-content: center; justify-items: center; min-height: 228px;
  }
  & .work-stack { height: auto; min-height: 0; width: min(100%, 434px); }
  & .work-stack-card, & .work-stack .mw-wls__answer {
    padding: 20px 22px; gap: 10px; border-radius: 16px; border: 0; background: var(--popover);
    height: auto; box-shadow: var(--wl-shadow); cursor: default;
  }
  & .work-stack-card[data-behind]::before, & .work-stack-card[data-behind="2"]::after {
    background: var(--popover); box-shadow: var(--wl-shadow); inset: auto 12px -6px; border-radius: 0 0 16px 16px; height: 22px;
  }
  & .work-stack-card[data-behind="2"]::after { inset: auto 24px -12px; }
  & .work-stack-head { gap: 9px; align-items: center; }
  & .work-stack-head strong { font-size: 16px; line-height: 1.45; white-space: normal; overflow-wrap: anywhere; font-weight: 600; }
  & .work-event-mark { width: 24px; height: 24px; border-radius: 7px; }
  & .work-event-mark svg { width: 15px; height: 15px; }
  & .work-stack-more { padding: 3px 8px; min-height: 0; min-width: 0; border-radius: 7px; background: color-mix(in srgb, var(--wl-wait) 9%, transparent); color: var(--wl-wait); font-size: 12px; line-height: 1.45; }
  & .work-stack-body { gap: 7px; flex-wrap: wrap; }
  & .work-stack-ask { flex: 1 0 100%; white-space: normal; color: var(--ink-soft); font-size: 14px; line-height: 1.65; margin: 0 0 10px; }
  & .work-stack-open { min-height: 30px; margin-left: auto; padding: 0; gap: 4px; color: var(--wl-low); }
  & .work-stack-open:hover { color: var(--ink); }
  & .mw-wls__answer { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 13px; color: var(--wl-ok); }
  & .mw-wls__answer [role=status] { min-width: 0; overflow-wrap: anywhere; }
  & .mw-wls__answer small { display: block; color: var(--ink); font-size: 13px; white-space: pre-wrap; }
  & .mw-wls__edit { display: grid; grid-template-columns: minmax(0,1fr); gap: 10px; margin-block-start: 8px; }
  & .mw-wls__edit textarea { background: var(--wl-ground); width: 100%; min-height: 66px; border: 1px solid var(--wl-line); border-radius: 10px; padding: 9px 12px; font: inherit; font-size: 14px; color: var(--ink); resize: vertical; }
  & [data-wl-undo] { flex: none; }
  & [data-wl-undo], & [data-wl-restore] { color: var(--wl-run); }

  /* List and task are read together, at the width of the information column. */
  & .mw-wls__pair { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1.04fr); gap: clamp(26px,4vw,52px); min-width: 0; align-items: start; }
  & .mw-wls__pair .mw-wls__item { min-width: 0; }
  & .work-lists { background: none; color: var(--ink); box-shadow: none; border: 0; border-radius: 0; min-width: 0; }
  & .work-lists-body { padding: 0; }
  & [data-wl-specimen=wl-lists] :is(.work-lists,.work-lists-body) { height: auto; max-height: none; overflow: visible; }
  & .work-list { display: grid; gap: 8px; grid-template-columns: minmax(0,1fr); min-width: 0; }
  & .work-list-item, & .work-list-item[data-suggested] { background: none; box-shadow: none; padding: 0; border: 0; }
  & .work-list-item .work-event { padding: 9px 10px; border-radius: 10px; gap: 10px; min-height: 48px; }
  & .work-list-item .work-event-n { gap: 2px; }
  & .work-list-group { font-weight: 500; padding: 0 8px; margin: 8px 0 0; border: 0; box-shadow: none; color: var(--wl-low); }
  & .work-lists-earlier { width: auto; justify-self: start; margin-left: 24px; color: var(--wl-low); }
  & .work-task-row {
    display: flex; min-width: 0; align-items: center; gap: 6px; height: auto; padding: 0; margin: 0;
    box-shadow: none; border-radius: 9px; border: 0; position: relative;
  }
  & .work-list-item .work-task-row { margin-inline-start: 28px; }
  & .work-task-row[data-level="2"] { margin-inline-start: 24px; }
  & .work-list-item .work-task-row[data-level="2"] { margin-inline-start: 50px; }
  & .work-list-item .work-task-row::before, & .work-card .work-task-row[data-level="2"]::before {
    content: ""; position: absolute; left: -12px; top: 0; width: 8px; height: 50%; border: solid var(--wl-line); border-width: 0 0 1px 1px; border-bottom-left-radius: 6px;
  }
  & .work-task-row-main {
    display: grid; grid-template-columns: 14px minmax(0,1fr); gap: 2px 9px; min-width: 0; height: auto; padding: 8px 5px;
    align-items: center; white-space: normal; text-align: start;
  }
  & .work-task-row-main > .work-dg { grid-row: 1/3; align-self: start; margin-top: 3px; width: 12px; height: 12px; }
  & .work-task-row-title, & .work-task-row-step { min-width: 0; text-align: start; white-space: normal; overflow-wrap: anywhere; line-height: 1.5; }
  & .work-task-row-title { color: var(--ink); font-size: 13px; font-weight: 500; }
  & .work-task-row-step { color: var(--wl-low); font-size: 12px; }
  & .work-task-row-key { color: var(--wl-low); min-height: 28px; height: auto; border-radius: 7px; }
  & .work-task-row-key[data-task-control=retry] { color: var(--wl-bad); }
  & .work-task-row-key:not(:disabled):hover { background: var(--wl-fill); color: var(--ink); }
  & [data-wl-specimen=wl-task-panel] .mw-wls__stage { padding-inline: 1px 6px; }
  & .work-task-panel { width: 100%; max-height: none; overflow: visible; border-radius: 16px; background: var(--popover); box-shadow: var(--wl-shadow); }
  & .work-task-panel-head { padding: 18px 18px 0 12px; gap: 5px; border: 0; min-height: auto; }
  & .work-task-panel-title { white-space: normal; overflow-wrap: anywhere; color: var(--ink); font-size: 17px; line-height: 1.4; font-weight: 600; }
  & .work-task-panel-n > small, & .work-task-panel-head > .work-dg { display: none; }
  & .work-task-panel-body[data-card] { overflow: visible; padding: 12px 21px 20px; gap: 20px; }
  & .work-task-facts { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 10px; font-size: 12px; }
  & .work-task-facts dt { color: var(--wl-low); }
  & .work-task-facts dt:nth-of-type(-n+2) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  & .work-task-facts dd { color: var(--ink-soft); line-height: 1.5; min-height: 22px; gap: 4px; }
  & .work-task-facts dd:first-of-type { color: var(--wl-run); font-weight: 500; }
  & .work-task-facts dd:nth-of-type(2) { flex: 1 1 45%; color: var(--wl-low); }
  & .work-task-facts dt:nth-of-type(n+3) { flex: 0 0 5em; white-space: normal; line-height: 1.45; }
  & .work-task-facts dd:nth-of-type(n+3) { flex: 1 0 calc(100% - 5em - 10px); }
  & .work-task-facts dd > span { white-space: normal; overflow-wrap: anywhere; }
  & .work-task-facts dd .mw-btn { margin-left: 0; }
  & .work-card-section h4, & .work-card-part-head h4, & .work-card-tasks > small {
    color: var(--wl-low); font-size: 12px; line-height: 1.6; font-weight: 500; margin: 0 0 6px;
  }
  & .work-task-panel-body .work-card-section { padding: 0; margin: 0; border: 0; }
  & .work-task-step {
    position: relative; display: flex; gap: 10px; padding: 6px 0; background: none; border: 0; line-height: 1.5;
    font-size: 13px; min-width: 0; white-space: normal;
  }
  & .work-task-step-name { white-space: normal; overflow-wrap: anywhere; }
  & .work-task-step > svg { flex: none; width: 16px; height: 16px; }
  & .work-task-step[data-step=done] { color: var(--wl-low); }
  & .work-task-step[data-step=current] { font-weight: 550; color: var(--ink); }
  & .work-task-step[data-step=todo], & .work-task-step-who { color: var(--wl-low); }
  & .work-task-panel .work-task-step:has(+.work-task-step)::after {
    content: ""; width: 1px; height: 13px; background: var(--wl-line); position: absolute; left: 7.5px; top: calc(50% + 10px);
  }
  & .work-card-actions, & .work-reply-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0; padding: 0; }
  & .work-task-panel .work-card-actions > :last-child { margin-inline-start: auto; }
  & .work-task-panel .work-card-actions button { padding: 6px 9px; font-size: 12px; }

  /* Messages sit on one continuous sheet. Routes are annotations to the message. */
  & .assistant-thread { gap: 20px; font-size: 14px; color: var(--ink); line-height: 1.75; min-width: 0; }
  & .mw-wls__thread { display: flex; flex-direction: column; padding: 6px 0; margin: 0 auto; width: min(100%,620px); overflow: visible; }
  & .assistant-round { display: flex; flex-direction: column; gap: 15px; min-width: 0; margin: 0; }
  & .assistant-msg--user { font-size: 14px; line-height: 1.65; padding: 9px 14px; background: var(--wl-fill); border-radius: 15px 15px 5px 15px; max-width: 88%; }
  & .work-reply-body { gap: 6px; min-width: 0; }
  & .work-reply-body > p { margin: 0; font-size: 14px; line-height: 1.75; }
  & .work-reply-placed {
    background: none; padding: 0; border: 0; border-radius: 0; gap: 7px; min-height: 23px; color: var(--wl-low); font-size: 13px;
  }
  & .work-reply-placed > svg { color: var(--wl-low); }
  & .work-reply-placed-where { flex: 0 1 auto; white-space: normal; overflow-wrap: anywhere; line-height: 1.5; font-weight: 400; }
  & .work-reply-placed .mw-btn { margin: 0; }
  & .work-reply-returned { white-space: normal; height: auto; line-height: 1.6; background: none; font-size: 12px; color: var(--wl-ok); gap: 6px; padding: 0; }
  & .work-reply-returned-name { white-space: normal; overflow-wrap: anywhere; }
  & .work-reply-returned[data-state=failed] { color: var(--wl-bad); }
  & .work-reply-carried { font-size: 12px; color: var(--wl-low); }
  & .work-reply-waiting {
    padding: 12px 14px; min-width: 0; height: auto; background: color-mix(in srgb, var(--wl-wait) 6%, var(--paper));
    border: 0; border-radius: 12px; box-shadow: none; gap: 10px; font-size: 13px;
  }
  & .work-reply-waiting-text { white-space: normal; overflow-wrap: anywhere; line-height: 1.6; }
  & .work-reply-waiting[data-waiting=settled] { background: none; padding: 0; color: var(--wl-low); font-size: 12px; }

  /* A single surface for an event, including the decision and task history. */
  & [data-wl-specimen=wl-event-card] [data-wl-example], & [data-wl-specimen=wl-line] [data-wl-example],
  & [data-wl-specimen=wl-hand] .mw-wls__stage { padding: var(--wl-edge); background: var(--wl-ground); border-radius: 18px; }
  & [data-wl-specimen=wl-event-card] .work-card {
    width: min(100%, 510px); margin-inline: auto; padding: clamp(14px, 3vw, 25px); background: var(--popover); box-shadow: var(--wl-shadow); border-radius: 16px;
  }
  & .work-card { gap: 22px; }
  & .work-card-part { box-shadow: none; background: transparent; padding: 0; border: 0; border-radius: 0; min-width: 0; }
  & .work-card-now { position: relative; }
  & [data-wl-specimen=wl-event-card] .work-card-now .work-card-part-head { position: absolute; top: -3px; right: 0; }
  & [data-wl-specimen=wl-event-card] .work-card-now .work-card-part-head h4 { display: none; }
  & [data-wl-specimen=wl-event-card] .work-card-name { display: flex; align-items: center; gap: 9px; padding-right: 34px; font-size: 16px; line-height: 1.5; color: var(--ink); }
  & .work-card-name > strong, & .work-card-source > span { white-space: normal; overflow-wrap: anywhere; }
  & .work-card-facts { color: var(--wl-low); margin: 6px 0 12px; font-size: 12px; white-space: normal; }
  & .work-card-quote { padding: 0; border: 0; background: none; font-size: 14px; color: var(--ink); line-height: 1.8; }
  & .work-card-source { margin-top: 10px; color: var(--wl-low); }
  & .work-card-section { margin-top: 18px; }
  & .work-card-section + .work-card-actions { margin-top: 18px; }
  & .work-card-actions .mw-btn--icon-only:first-of-type, & .work-card-actions .mw-btn:not(.mw-btn--icon-only) + .mw-btn--icon-only { margin-inline-start: auto; }
  & [data-card-ask-title] { color: var(--wl-wait); font-weight: 500; line-height: 1.5; }
  & .work-decision { gap: 8px; padding: 0; }
  & .work-decision-ask { font-size: 16px; line-height: 1.5; color: var(--ink); font-weight: 560; }
  & .work-decision-why { white-space: normal; line-height: 1.65; font-size: 13px; color: var(--wl-low); max-height: none; overflow-wrap: anywhere; }
  & .work-decision .work-card-actions { margin-block-start: 6px; }
  & .work-event-page-slot { overflow: visible; height: auto; }
  & .work-event-page-sheet { padding: 24px var(--wl-edge); border-radius: 16px; box-shadow: inset 0 0 0 1px var(--wl-line); }
  & .work-event-page-head h2 { font-size: 19px; }
  & .work-event-page-head .work-event-mark { display: inline-grid; }
  & .work-event-page-head strong, & .work-event-page-facts dd { white-space: normal; overflow-wrap: anywhere; }
  & .work-event-page-owner { background: transparent; padding: 0; border: 0; font-size: 14px; }
  & .work-event-page-main { gap: 20px; }
  & .work-event-page-side { gap: 8px; }
  & .work-event-page-facts { font-size: 13px; gap: 10px 16px; }
  & .work-event-page-facts dd { font-weight: 500; }
  & .work-event-page-facts dd[data-fact-state] { color: var(--wl-wait); }
  & .work-card-own-facts { display: flex; gap: 8px; font-size: 13px; margin-top: 12px; }

  /* The bar and the input are the product's; here they stand in the page, with room for what the circle opens above them. */
  & .mw-wls__hand { width: 100%; min-width: 0; max-width: 680px; margin: 0 auto; }
  & [data-wl-restore] { justify-self: center; }
  & .assistant-strip-chip[hidden], & .assistant-strip-row:not(:has(.assistant-strip-chip:not([hidden]))) { display: none; }
  & .workbench-bar[data-work-bar] { position: relative; }
  & .workbench-bar[data-work-bar] .work-line-row { grid-template-columns: minmax(0,1fr) minmax(0,680px) minmax(0,1fr); }
  & .workbench-bar[data-work-bar][data-open] { padding-top: 190px; }

  /* Within the preview a conversation is an inline spread, never a fixed overlay. */
  & .mw-wls__stage { margin: 2px 6px 16px; position: relative; min-width: 0; }
  & .mw-wls__stage .assistant-panel[data-layout][data-side] {
    position: relative; inset: auto; display: flex; flex-direction: column; width: 100%; height: auto; max-height: none; min-width: 0; min-height: 0; flex: none;
    border: 0; border-radius: 18px; background: var(--paper); box-shadow: var(--wl-shadow); overflow: hidden; animation: none;
  }
  & .assistant-body { display: grid; width: 100%; grid-template-columns: minmax(0,1fr) minmax(285px,43%); min-height: 0; }
  & .assistant-main { min-width: 0; height: auto; }
  & .assistant-head { border: 0; height: auto; min-height: 44px; background: none; padding: 12px 14px 8px 18px; }
  & .assistant-thread:not(.mw-wls__thread) { padding: 20px; height: auto; overflow: visible; }
  & .assistant-side { container-type: inline-size; display: flex; flex-direction: column; gap: 14px; padding: 14px; min-width: 0; height: auto; border: 0; background: var(--wl-ground); }
  & .assistant-side :is(.info-pane,.work-lists) { margin: 0; padding: 0; height: auto; max-height: none; overflow: visible; }
  & .assistant-side .work-card-tasks { margin: 0; }
  & .assistant-side .work-card-tasks > small { padding: 0; }
  & .assistant-side .work-lists-body { max-height: none; overflow: visible; }
  & .assistant-main .assistant-head { box-shadow: none; }
  & .info-tabs { background: transparent; padding: 0; gap: 2px; }
  & .info-tab { padding: 6px; min-height: 30px; gap: 5px; color: var(--wl-low); font-size: 12px; border: 0; box-shadow: none; }
  & .info-tab[aria-selected=true] { background: var(--popover); color: var(--ink); box-shadow: var(--lift-1); }
  & .info-tab .work-dg { width: 11px; height: 11px; }
  & .work-place-counts { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 6px; margin: 14px 0 24px; }
  & .work-place-n { gap: 7px; background: none; padding: 6px; justify-content: flex-start; min-height: 32px; }
  & .work-place-n em { font-size: 15px; }
  & .work-lists-head { padding: 0 0 6px 6px; border: 0; }
  & .work-lists-head small { color: var(--wl-low); font-size: 12px; }
  & .assistant-side .work-list { gap: 4px; }
  & .assistant-side .work-event[aria-current] { background: var(--paper); }
  & .work-lists-sources { padding: 0; }
  & .work-lists-sources .work-event { min-height: 0; padding: 6px; }
  & .assistant-side .work-card-part-head h4 { margin: 0; }
  & .assistant-page-takes { flex-wrap: wrap; gap: 6px; }
  @media (max-width: 680px) {
    & .mw-wls__pair, & .assistant-body, & .work-event-page-cols { grid-template-columns: minmax(0,1fr); }
    & .mw-wls__pair { gap: 34px; }
    & [data-wl-specimen=wl-task-panel] .mw-wls__stage { padding-inline: 6px; }
    & .work-event-page-cols { gap: 20px; }
    & .work-event-page-side { padding-top: 18px; border-top: 1px solid var(--wl-line); }
    & .assistant-thread:not(.mw-wls__thread) { padding: 14px; }
    & .assistant-side { padding: 16px; }
    & [data-wl-specimen=wl-event] [data-wl-example] { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 4px; }
    & .work-event[data-state] { padding: 10px; gap: 9px; }
    & .work-stack-card { padding: 16px; }
    & .work-task-panel-body[data-card] { padding-inline: 16px; }
    & .work-stack-head strong { font-size: 15px; }
    & .work-stack-head { flex-wrap: wrap; }
    & .mw-wls__choices button { padding-inline: 8px; }
  }
  @media (max-width: 445px) {
    & .mw-wls__heading h2 { font-size: 16px; }
    & .mw-wls__item { gap: 12px; }
    & [data-wl-specimen=wl-event] .mw-wls__stage [data-wl-example] { grid-template-columns: minmax(0,1fr); }
    & .work-event[data-state] { min-height: 45px; padding: 9px 8px; }
    & [data-wl-specimen=wl-event] .work-event:has(.work-event-mark) { padding: 9px 12px; }
    & [data-wl-specimen=wl-event] .work-event-name { flex: 0 1 auto; }
    & .mw-wls__choices { max-width: 100%; }
    & .mw-wls__choices button { font-size: 12px; min-height: 32px; }
    & .work-stack-more { white-space: normal; max-width: 48%; }
    & .work-task-panel .work-card-actions > :last-child { margin: 0; }
    & .work-card-actions, & .work-reply-actions { gap: 5px; }
    & .work-card-actions .mw-btn:not(.mw-btn--icon-only) { padding-inline: 9px; }
    & .work-stack-body > .mw-btn { padding-inline: 12px; }
    & .assistant-head-note { display: none; }
    & .assistant-head-title { line-height: 1.4; white-space: normal; overflow-wrap: anywhere; }
    & .assistant-head-actions .dock-window-action { width: 32px; min-width: 32px; height: 36px; min-height: 36px; }
    & .work-reply-waiting { flex-wrap: wrap; }
  }
}
`;

const KIND_WORD = {
  change: "workbench.work-line-specimens.kind-change",
  digest: "workbench.work-line-specimens.kind-digest",
  document: "workbench.work-line-specimens.kind-document",
  goal: "workbench.work-line-specimens.kind-goal",
  meeting: "workbench.work-line-specimens.kind-meeting",
  todo: "workbench.work-line-specimens.kind-todo",
} as const;
const STATE_WORD = {
  denied: "workbench.work-line-specimens.state-denied",
  done: "workbench.work-line-specimens.state-done",
  failed: "workbench.work-line-specimens.state-failed",
  gone: "workbench.work-line-specimens.state-gone",
  "not-started": "workbench.work-line-specimens.state-not-started",
  queued: "workbench.work-line-specimens.state-queued",
  running: "workbench.work-line-specimens.state-running",
  stopped: "workbench.work-line-specimens.state-stopped",
  verify: "workbench.work-line-specimens.state-verify",
  wait: "workbench.work-line-specimens.state-wait",
} as const;
const LIST_WORD = { now: "workbench.work-line.list-now", done: "workbench.work-line.list-done", next: "workbench.work-line.list-next" } as const;

/**
 * The component board's 事项线 section (specs/work-line §16, specs/screen-polish §4「底栏第十三版」): the parts of the foot and of
 * the Assistant's conversation, each in its states, then the foot and the conversation composed from them, as they are and
 * when something is wrong. The frame (work-line-page.ts) is a workbench page
 * with the product sheet and the product renderers. The board's work-line-gallery-styles.ts previews a lighter treatment
 * of those parts, only in this frame. The data is a sample; nothing is read from a Home.
 */


// Made-up owners (44C, D8=A: the board names no real plugin).
const OWNER = {
  roadmap: { name: "Roadmap", glyph: "target", hue: "blue" }, notebook: { name: "Notebook", glyph: "note", hue: "cyan" },
  workshop: { name: "Workshop", glyph: "code", hue: "purple" }, digest: { name: "Digest", glyph: "rss", hue: "brown" },
  agenda: { name: "Agenda", glyph: "calendar", hue: "mint" }, checklist: { name: "Checklist", glyph: "list", hue: "green" },
} as const satisfies Record<string, LineOwnerView>;

/** The sample line: what happened, what is being worked on or waits, what comes next. One set of events and tasks for every specimen, so the counts agree. */
function events() {
  const event = (id: string, title: string, owner: LineOwnerView, kind: keyof typeof KIND_WORD, state: LineEventState, more: Partial<LineEventView> = {}): LineEventView =>
    ({ id, title, owner, kind: uiText.text(KIND_WORD[kind]), state, stateLabel: uiText.text(STATE_WORD[state || "not-started"]), ...more });
  return {
    plan: event("plan", uiText.text("workbench.work-line-specimens.revamp-plan"), OWNER.notebook, "document", "done"),
    weekly: event("weekly", uiText.text("workbench.work-line-specimens.design-weekly-11-03"), OWNER.digest, "digest", "gone"),
    exported: event("export", uiText.text("workbench.work-line-specimens.export-revamp-plan"), OWNER.notebook, "document", "stopped"),
    merge: event("merge", uiText.text("workbench.work-line-specimens.merge-first-screen-branch"), OWNER.workshop, "change", "verify"),
    upgrade: event("upgrade", uiText.text("workbench.work-line-specimens.upgrade-dependencies"), OWNER.workshop, "change", "queued", { tasks: { count: 1, lead: "queued" } }),
    hidden: event("hidden", "", OWNER.roadmap, "goal", "denied"),
    goal: event("goal", uiText.text("workbench.work-line-specimens.homepage-revamp-new-first-screen"), OWNER.roadmap, "goal", "running", { tasks: { count: 2, lead: "running" } }),
    fix: event("fix", uiText.text("workbench.work-line-specimens.fix-first-screen-layout"), OWNER.workshop, "change", "running", { note: uiText.text("workbench.work-line-specimens.running-tests"), tasks: { count: 1, lead: "running" } }),
    quote: event("quote", uiText.text("workbench.work-line-specimens.reply-vendor-quote"), OWNER.checklist, "todo", "wait", { note: uiText.text("workbench.work-line-specimens.which-vendor"), tasks: { count: 1, lead: "answer" } }),
    talk: event("talk", uiText.text("workbench.work-line-specimens.draft-review-talk"), OWNER.notebook, "document", "failed", { note: uiText.text("workbench.work-line-specimens.model-unreachable"), tasks: { count: 1, lead: "failed" } }),
    review: event("review", uiText.text("workbench.work-line-specimens.friday-review"), OWNER.agenda, "meeting", "", { note: uiText.text("workbench.work-line-specimens.fri-15") }),
    brand: event("brand", uiText.text("workbench.work-line-specimens.roll-out-brand-guide"), OWNER.roadmap, "goal", ""),
  };
}

function tasks() {
  const e = events();
  return {
    fix: { id: "t-fix", title: e.fix.title, ring: "running", step: uiText.text("workbench.work-line-specimens.step-running-tests"), control: "stop" } satisfies TaskRowView,
    notes: { id: "t-notes", title: uiText.text("workbench.work-line-specimens.tidy-interview-notes"), ring: "queued", step: uiText.text("workbench.work-line-specimens.step-queued-one-ahead"), control: "stop" } satisfies TaskRowView,
    quote: { id: "t-quote", title: uiText.text("workbench.work-line-specimens.compare-three-quotes"), ring: "answer", step: uiText.text("workbench.work-line-specimens.step-waiting-pick-vendor") } satisfies TaskRowView,
    talk: { id: "t-talk", title: uiText.text("workbench.work-line-specimens.write-talk-outline"), ring: "failed", step: uiText.text("workbench.work-line-specimens.step-failed-model-unreachable"), control: "retry" } satisfies TaskRowView,
    plan: { id: "t-plan", title: uiText.text("workbench.work-line-specimens.revamp-plan-second-draft"), ring: "done", step: uiText.text("workbench.work-line-specimens.step-handed-back-5m"), done: true } satisfies TaskRowView,
  };
}

/** The product's one input (styles/capsule-composer.ts), with what stands over its words and who it goes to when that is not the Assistant's new conversation. */
function input(options: { readonly over?: string; readonly to?: string } = {}): string {
  return `<div class="bar-center mw-capsule" data-assistant-island>${options.over ?? ""}<div class="assistant-composer" data-composer-tools-in-add>${renderComposer({ kind: "ai", labels: assistantComposerLabels(uiText.text, true, "conversations"),
    placeholder: uiText.text("workbench.assistant-island.say"), ...(options.to ? { receiver: { label: options.to, icon: "sparkles", open: true } } : {}) })}</div></div>`;
}

/** Use the same first screen and mounted page composer as the workbench. Only the facts belong to the board. */
function pageSample(way: ReturnType<typeof catalogBoardSay>) {
  const mode = { kind: "toggle", id: "look", label: way("workbench.catalog-board.line.page-look"), icon: "eye", on: true } as const;
  return {
    labels: assistantComposerLabels(uiText.text, true), mode, destination: OWNER.workshop.name,
    placeholder: way("workbench.catalog-board.line.page-asks"),
    requirement: { text: way("workbench.catalog-board.line.page-model"), label: uiText.text("common.recovery.open-model-settings") },
  };
}
export type PageSample = ReturnType<typeof pageSample>;

function pageInput(way: ReturnType<typeof catalogBoardSay>): string {
  const sample = pageSample(way);
  const first = renderComposer({ kind: "ai", labels: sample.labels, placeholder: sample.placeholder,
    receiver: { label: sample.destination, icon: "code", open: true }, controls: [sample.mode], add: false });
  return `<div class="bar-center mw-capsule" data-assistant-island data-receiver="page"><div class="assistant-composer" data-wl-page="${escapeHtml(JSON.stringify(sample))}">${first}</div></div>`;
}

const assistant = () => ({ name: uiText.text("workbench.assistant-dock.assistant") });

/** The input with the circle that says how things stand (decision 101), as a read leaves it; while something waits, with what the circle opens. */
function line(kind: "ok" | "wait" | "empty", page?: string): string {
  const e = events(), now = workState(kind === "wait" ? 3 : 0, kind === "empty" ? 0 : 2);
  const pop = `wl-pop-${page ? "page" : kind}`;
  const foot = `<div class="workbench-bar" data-work-bar${kind === "wait" ? " data-open" : ""}>${renderWorkLine({ slot: page ?? input() })}</div>`.replace('aria-controls="assistant-panel"', 'aria-controls="wl-dialog-0"')
    .replace('id="work-pop"', `id="${pop}"`).replace('aria-controls="work-pop"', `aria-controls="${pop}"`)
    .replace('data-state="idle"', `data-state="${now.state}"`).replace(icon("clock"), icon(now.glyph))
    .replaceAll(`"${escapeHtml(workState(0, 0).label)}"`, `"${escapeHtml(now.label)}"`);
  if (kind !== "wait") return foot;
  return foot.replace(/(data-work-pop[^>]*) hidden>/, "$1>").replace('aria-live="polite"></div>',
    `aria-live="polite">${renderStackHeading()}${renderStackItem({ id: e.talk.id, title: e.talk.title, owner: e.talk.owner, from: e.talk.owner.name, open: true, said: e.talk.note || e.talk.stateLabel, later: true })}${
      renderStackItem({ id: e.quote.id, title: e.quote.title, owner: e.quote.owner, from: e.quote.owner.name, open: false, later: true })}</div>`);
}
const WORK_LIST_IDS = ["done", "now", "next"] as const;
const LIST_COUNTS = { done: 3, now: 2, next: 4 } as const;
const listName = (id: (typeof WORK_LIST_IDS)[number]) => uiText.text(LIST_WORD[id]);

/** One round in the dialog's thread, in the product's markup: what the person said, then the reply with what stands above and under it. */
function round(user: string, reply: string): string {
  return `<section class="assistant-round">${user ? `<div class="assistant-msg assistant-msg--user">${escapeHtml(user)}</div>` : ""}<div class="assistant-msg assistant-msg--assistant"><div class="work-reply-body">${reply}</div></div></section>`;
}

const p = (key: string) => `<p>${escapeHtml(uiText.text(key))}</p>`;
const button = (variant: "primary" | "secondary", key: string, attrs: Record<string, string> = {}) => renderButton({ variant, size: "sm", label: uiText.text(key), attrs });

/** The rounds of a conversation: work placed in each of the five ways, a task handing back, one that needs the person, one that failed. */
function replies(all = true): string {
  const e = events();
  const placed = round(uiText.text("workbench.work-line-specimens.user-ask"), p("workbench.work-line-specimens.assistant-ack")
    + renderReplyPlaced({ task: "t-fix", where: { kind: "new-event", name: e.fix.title } }) + renderReplyPlaced({ task: "t-notes", where: { kind: "none" } }));
  const more = round(uiText.text("workbench.work-line-specimens.user-ask-more"), p("workbench.work-line-specimens.assistant-ack-more")
    + renderReplyPlaced({ task: "t-quote", where: { kind: "supplement", name: e.quote.title } }) + renderReplyPlaced({ task: "t-links", where: { kind: "for-event", name: e.review.title } })
    + renderReplyPlaced({ task: "t-list", where: { kind: "other-item", name: uiText.text("workbench.work-line-specimens.roll-out-brand-guide") } }));
  const returned = round("", renderReplyReturned(e.fix.title) + p("workbench.work-line-specimens.returned-reply") + renderReplyCarried(1, 3));
  // A task that waits on the person: the platform's own row, no reply of the Assistant's (WLN-06); folded once it no longer waits.
  const waitingRow = (settled: boolean) => `<div class="assistant-waiting">${renderReplyWaiting({ key: "t-quote", task: uiText.text("workbench.work-line-specimens.compare-three-quotes"), event: e.quote.title, settled })}</div>`;
  const waiting = waitingRow(false);
  const failed = round("", renderReplyReturned(uiText.text("workbench.work-line-specimens.write-talk-outline"), true) + p("workbench.work-line-specimens.failed-reply")
    + `<div class="work-reply-actions">${button("secondary", "workbench.work-line-specimens.retry-this-step", { "data-task-control": "retry", "data-task": "t-talk" })}${button("secondary", "workbench.work-line-specimens.view-task", { "data-task-open": "t-talk" })}</div>`);
  return all ? placed + more + returned + waiting + failed + waitingRow(true) : placed + returned + waiting;
}

/** A decision a task asks for, as 该你做的 shows it. */
const decision = (ask: string, onPage = false) => renderTaskDecision({ id: "d-quote", task: "t-quote", ask, from: onPage ? uiText.text("workbench.work-line-specimens.compare-three-quotes") : "", why: onPage ? "" : uiText.text("workbench.work-line-specimens.quote-three-vendors"), changes: [], answers: ["approve", "revise", "reject"], lead: true, revising: false, busy: false });
/** The card with 该你做的 standing first: the part is served hidden and shown by the page once something asks. */
const asking = (card: string, asks: string) => card.replace("data-card-ask hidden>", "data-card-ask>").replace("data-card-decisions hidden></div>", `data-card-decisions>${asks}</div>`);

/** What is known about an event that waits for a decision: 该你做的, then 这件事现在怎样 with the task behind it. */
function eventCard(proposal: string): string {
  const t = tasks();
  return asking(renderEventCard({
    id: "quote", facts: uiText.text("workbench.work-line-specimens.registered-by-waiting", { plugin: OWNER.checklist.name }),
    body: `<div class="work-card-section"><h4>${escapeHtml(uiText.text("workbench.work-line-specimens.in-progress"))}</h4>${renderTaskRow({ id: t.quote.id, title: t.quote.title, ring: t.quote.ring, step: t.quote.step })}</div>`,
  }), decision(proposal));
}

/** Work that was asked for and is being done: the person's own words, then the task behind it with a sub-agent's step under it. */
function liveCard(): string {
  const t = tasks();
  return renderEventCard({
    id: "fix", facts: uiText.text("workbench.work-line-specimens.registered-by-in-progress", { plugin: uiText.text("workbench.assistant-dock.assistant") }),
    body: `<div class="work-card-quote">${escapeHtml(uiText.text("workbench.work-line-specimens.user-ask-fix"))}</div>`
      + `<div class="work-card-section"><h4>${escapeHtml(uiText.text("workbench.work-line-specimens.in-progress"))}</h4>${renderTaskRow(t.fix)}${renderTaskRow({ id: "s-shots", title: uiText.text("workbench.work-line-specimens.update-plan-screenshots"), ring: "running", step: assistant().name, level: 2, sub: "s-shots" })}</div>`,
  });
}

/** A result handed back for acceptance: a preview, where it came from, each requirement with the version it was checked against, and what can be done with it. */
function acceptanceCard(): string {
  return renderEventCard({
    id: "plan", facts: uiText.text("workbench.work-line-specimens.registered-by-to-accept", { plugin: OWNER.notebook.name }),
    body: `<div class="work-card-quote">${escapeHtml(uiText.text("workbench.work-line-specimens.plan-preview"))}</div>`
      + `<div class="work-card-source">${icon("note")}<span>${escapeHtml(uiText.text("workbench.work-line-specimens.plan-source"))}</span></div>`
      + `<div class="work-card-section"><h4>${escapeHtml(uiText.text("workbench.work-line-specimens.requirements-n-of-n"))}</h4>${renderTaskSteps([{ name: uiText.text("workbench.work-line-specimens.requirement-three-tiers"), at: "done", who: uiText.text("workbench.work-line-specimens.checked-third-version") }, { name: uiText.text("workbench.work-line-specimens.requirement-comparison-table"), at: "done", who: uiText.text("workbench.work-line-specimens.checked-third-version") },
        { name: uiText.text("workbench.work-line-specimens.requirement-faq"), at: "current", ring: "answer", who: uiText.text("workbench.work-line-specimens.needs-your-look") }])}</div>`
      + `<div class="work-card-actions">${button("primary", "workbench.work-line-specimens.accept", { "data-wl-accept": "" })}${button("secondary", "workbench.work-line-specimens.revise", { "data-wl-revise": "" })}${button("secondary", "workbench.work-line-specimens.review-item-by-item")}`
      + `${renderButton({ variant: "ghost", size: "sm", icon: "external", iconOnly: true, label: uiText.text("workbench.work-line-specimens.open-as-tab") })}${renderButton({ variant: "ghost", size: "sm", icon: "bookmark", iconOnly: true, label: uiText.text("workbench.work-line-specimens.put-on-shelf") })}</div>`,
  });
}

/** The page the platform draws for an event whose owner has no page: the owner's words and what is asked on the left, the three facts and the tasks on the right. */
function eventPage(proposal: string): string {
  const e = events(), t = tasks();
  return asking(renderEventPage({ id: "quote", place: uiText.text("workbench.work-line-specimens.website-revamp") }), decision(proposal, true))
    .replace("data-card-name></h2>", `data-card-name>${renderOwnerMark(e.quote.owner)}<strong>${escapeHtml(e.quote.title)}</strong></h2>`)
    .replace("data-card-own hidden></div>", `data-card-own>${renderCardOwn({ words: uiText.text("workbench.work-line-specimens.quote-three-vendors"), facts: [[uiText.text("workbench.work-line-specimens.fact-due"), uiText.text("workbench.work-line-specimens.fact-due-friday")]] })}</div>`)
    .replace("data-fact-owner></dd>", `data-fact-owner>${escapeHtml(OWNER.checklist.name)}</dd>`).replace("data-fact-state></dd>", `data-fact-state data-wing="next">${escapeHtml(uiText.text("workbench.work-line-specimens.state-wait"))}</dd>`)
    .replace("<div data-card-tasks hidden></div>", `<div class="work-card-section" data-card-tasks><h4>${escapeHtml(uiText.text("workbench.work-line-specimens.in-progress"))}</h4>${renderTaskRow({ id: t.quote.id, title: t.quote.title, ring: t.quote.ring, step: t.quote.step })}</div>`);
}

/** The rows of one list, as the page draws them: an event, the tasks done for it under it, a sub-agent's step one level further in. */
function listRows(id: (typeof WORK_LIST_IDS)[number], checking = false): string {
  const e = events(), t = tasks(), item = (event: LineEventView, under = "", suggested = false) => `<div class="work-list-item"${suggested ? " data-suggested" : ""}>${renderLineEvent(event)}${under}</div>`;
  const check = (row: TaskRowView): TaskRowView => checking ? { ...row, checking: true } : row;
  if (id === "done") return [e.plan, e.weekly, e.exported].map(event => item(event)).join("") + renderListEarlier(5);
  if (id === "next") return item(e.quote) + item(e.review) + item(e.upgrade) + item({ ...e.brand, suggestion: true }, "", true);
  return item({ ...e.fix, current: true }, renderTaskRow(check({ ...t.fix, level: 1 })) + renderTaskRow(check({ id: "s-shots", title: uiText.text("workbench.work-line-specimens.update-plan-screenshots"), ring: "running", step: assistant().name, level: 2, sub: "s-shots" })))
    + item(e.goal, renderTaskRow(check({ ...t.talk, level: 1 })))
    + renderListGroup(uiText.text("workbench.work-line.no-event")) + renderTaskRow(check(t.notes));
}

/** What goes with the next message, in the product's own strip above the composer (browser/assistant/context-strip.ts): the hand adds to it, nothing new is drawn. */
function handStrip(): string {
  const chip = (key: string) => `<span class="assistant-strip-chip" title="${uiText("workbench.assistant-context-strip.added")}"><span class="assistant-strip-label">${escapeHtml(uiText.text(key))}</span>`
    + `<button type="button" class="assistant-strip-act" aria-label="${escapeHtml(uiText.text("workbench.assistant-context-strip.leave-out-title", { title: uiText.text(key) }))}">×</button></span>`;
  return `<div class="assistant-context-strip" role="group" aria-label="${uiText("workbench.assistant-context-strip.going-send")}"><div class="assistant-strip-row">${chip("workbench.work-line-specimens.hand-shelf-item")}${chip("workbench.work-line-specimens.hand-idea")}${chip("workbench.work-line-specimens.hand-file")}</div></div>`;
}

function taskCard(): string {
  const e = events();
  return renderTaskCard({
    id: "t-fix", title: e.fix.title, owner: OWNER.workshop, ring: "running", state: uiText.text("workbench.work-line-specimens.in-progress-step-3"), who: uiText.text("workbench.work-line-specimens.coding-in-sandbox"),
    serves: uiText.text("workbench.work-line.placed-new-event", { name: e.fix.title }), returnsTo: e.talk.title,
    steps: [{ name: uiText.text("workbench.work-line-specimens.read-code-reproduce"), at: "done" }, { name: uiText.text("workbench.work-line-specimens.change-styles"), at: "done" }, { name: uiText.text("workbench.work-line-specimens.run-tests"), at: "current" }, { name: uiText.text("workbench.work-line-specimens.hand-back-result"), at: "todo" }],
    actions: renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.work-line.stop") }) + button("secondary", "workbench.work-line-specimens.add-note") + renderButton({ variant: "ghost", size: "sm", icon: "external", label: uiText.text("workbench.work-line-specimens.open-in-plugin", { plugin: OWNER.workshop.name }) }),
  });
}

/**
 * The conversation in the product's markup (assistant-dock.ts): the conversation column — one line that names what is talked
 * about and its three keys, then what was said — and the information column: its tabs, then what is known about the thing in
 * front or one of the three lists. `takes`: a page takes the words itself, so the column says so instead of repeating them.
 */
function dialog(kind: "new" | "list" | "event" | "takes" | "offline", proposal: string): string {
  const e = events(), onEvent = kind === "event", list = kind === "list" || kind === "offline" ? "now" : "";
  const key = (glyph: Parameters<typeof icon>[0], label: string) => `<button class="dock-window-action" type="button" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${icon(glyph)}</button>`;
  const head = `<header class="assistant-head"><span class="assistant-head-mark" aria-hidden="true">${onEvent ? renderOwnerMark(e.quote.owner) : icon("sparkles")}</span><h2 class="assistant-head-title">${escapeHtml(onEvent ? e.quote.title : uiText.text("workbench.assistant-tabs.new-work"))}</h2>`
    + `<span class="assistant-head-note">${escapeHtml(onEvent ? OWNER.checklist.name : uiText.text("workbench.work-line-specimens.website-revamp"))}</span>`
    + `<span class="assistant-head-actions">${key("maximize", uiText.text("workbench.assistant-dock.maximize"))}${key("more", uiText.text("workbench.assistant-dock.more"))}${key("chevron-down", uiText.text("workbench.assistant-dock.minimize"))}</span></header>`;
  const takes = `<p class="assistant-page-takes"><span>${escapeHtml(uiText.text("workbench.assistant-dock.page-takes-words"))}</span>${renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.assistant-dock.ask-assistant-instead") })}</p>`;
  const thread = `<div class="assistant-thread" role="log">${onEvent ? round(uiText.text("workbench.work-line-specimens.user-on-event"), p("workbench.work-line-specimens.assistant-on-event")) : replies(false)}</div>`;
  const tabs = WORK_LIST_IDS.reduce((html, id) => html.replace(new RegExp(`(data-info-tab="${id}"[^>]*>.*?<em data-n>)0`),
    (_, start: string) => start + LIST_COUNTS[id]), renderInfoTabs())
    .replaceAll('id="info-tab-', `id="${kind}-info-tab-`)
    .replaceAll('aria-controls="', `aria-controls="${kind}-`)
    .replace(/aria-selected="(true|false)" tabindex="-?\d" aria-controls="([a-z-]+)"/g, (_all, _was, controls: string) => `aria-selected="false" tabindex="-1" aria-controls="${controls}"`)
    .replace(`data-info-tab="${list || "info"}" aria-selected="false" tabindex="-1"`, `data-info-tab="${list || "info"}" aria-selected="true" tabindex="0"`);
  // Each conversation owns its tab targets even when all five examples are shown.
  const lists = renderInfoLists().replaceAll('id="work-lists', `id="${kind}-work-lists`)
    .replace('role="tabpanel" hidden>', `role="tabpanel"${list ? "" : " hidden"}>`)
    .replace("data-work-lists-title></small>", `data-work-lists-title>${list ? escapeHtml(listName(list)) : ""}</small>`)
    .replace("data-work-lists-sources></div>", `data-work-lists-sources>${kind === "offline" ? renderLineUnreadable("Feed") : ""}</div>`)
    .replace("data-work-lists-body></div>", `data-work-lists-body>${list ? `<div class="work-list" data-work-list-rows="${list}">${listRows(list, kind === "offline")}</div>` : ""}</div>`);
  // With no event in front (a new conversation) 信息 says how the place stands; with one, what is known about it.
  const place = `<div class="work-card work-place-card">${renderPlaceCard({ waiting: 2, counts: LIST_COUNTS, tasks: renderTaskRow(tasks().notes) })}</div>`;
  const info = `<div class="info-pane" id="${kind}-info-pane" role="tabpanel"${list ? " hidden" : ""}>${kind === "new" ? place : `<div class="assistant-event-card">${onEvent ? eventCard(proposal) : liveCard()}</div>`}</div>`;
  return `<div class="mw-wls__stage"><section class="assistant-panel" data-layout="split" data-side="open" aria-label="${uiText("workbench.assistant-dock.assistant")}"><div class="assistant-body">`
    + `<div class="assistant-main"${kind === "takes" ? " data-page-takes" : ""}>${head}${kind === "takes" ? takes : ""}${thread}</div>`
    + `<aside class="assistant-side" data-info="${list || "info"}" aria-label="${escapeHtml(uiText.text("workbench.assistant-dock.information"))}">${tabs}${info}${lists}</aside></div></section></div>`;
}

type Example = readonly [name: string, body: string];

/** Keep every original state available in the continuous view. The compact view changes the example in place. */
function specimen(id: string, title: string, note: string, samples: string | readonly Example[], initial = 0): string {
  const choices = typeof samples === "string" ? "" : `<div class="mw-wls__choices" role="group" aria-labelledby="nav-${id}">`
    + samples.map(([label], i) => `<button type="button" data-wl-choice="${i}" aria-pressed="${i === initial}" aria-controls="${id}-${i}">${escapeHtml(label)}</button>`).join("") + "</div>";
  const content = typeof samples === "string" ? samples : samples.map(([label, example], i) =>
    `<div id="${id}-${i}" data-wl-example="${i}"${i === initial ? "" : " hidden"}><h3>${escapeHtml(label)}</h3>${example}</div>`).join("");
  return `<section class="mw-wls__item" data-wl-specimen="${id}" aria-labelledby="nav-${id}">`
    + `<header class="mw-wls__heading"><h2 id="nav-${id}">${escapeHtml(title)}</h2>${choices}</header>`
    + `<p class="mw-wls__note">${escapeHtml(note)}</p><div class="mw-wls__stage">${content}</div></section>`;
}

export function renderWorkLineSpecimens(htmlLang: string): string {
  const text = catalogBoardSay(htmlLang);
  const e = events();
  const proposal = text("workbench.catalog-board.line.propose");
  const group = (...items: LineEventView[]) => items.map(event => {
    const button = renderLineEvent(event);
    // Keep unavailable items anonymous. The compact list below uses status only.
    return event.state === "denied" || event.state === "gone" ? button : button.replace('<span class="work-event-n">', renderOwnerMark(event.owner) + '<span class="work-event-n">');
  }).join("");
  const eventsOnLine = specimen("wl-event", text("workbench.catalog-board.line.events"), text("workbench.catalog-board.line.recent-note"), [
    [text("workbench.catalog-board.line.recent"), group(e.review, { ...e.fix, current: true }, { ...e.brand, fresh: true }, e.goal,
      { ...e.fix, id: "shots", title: text("workbench.catalog-board.line.screenshots"), owner: OWNER.notebook, kind: e.plan.kind, note: assistant().name }, e.upgrade)],
    [text("workbench.catalog-board.line.attention"), group(e.quote, e.talk, e.exported, e.merge)],
    [text("workbench.catalog-board.line.other"), group(e.plan, e.weekly, e.hidden) + renderLineUnreadable("Feed")],
  ]);
  const pile = (card: string) => `<div class="work-stack">${card}</div>`;
  const decisionCard = renderStackItem({ id: e.quote.id, title: e.quote.title, owner: e.quote.owner, from: e.quote.owner.name, open: true, later: true,
    decisions: renderTaskDecision({ id: "d-quote", task: "t-quote", ask: text("workbench.catalog-board.line.question"), changes: [], answers: ["approve", "reject"], lead: true, revising: false, busy: false, keysFrom: 1 }) });
  const closed = (event: LineEventView) => renderStackItem({ id: event.id, title: event.title, owner: event.owner, from: event.owner.name, open: false, later: true });
  // Put one copy of the temporary editor and receipt outside the examples.
  const revision = renderTaskDecision({ id: "preview", task: "preview", ask: proposal, changes: [], answers: [], lead: true, revising: true, busy: false });
  const controls = `<template data-wl-editor>${revision}</template>`
    + `<template data-wl-receipt><div class="mw-wls__answer"><span role="status" data-approve="${escapeHtml(text("workbench.catalog-board.line.approved"))}" data-reject="${escapeHtml(text("workbench.catalog-board.line.declined"))}"`
    + ` data-revise="${escapeHtml(text("workbench.catalog-board.line.revised"))}" data-accept="${escapeHtml(text("workbench.catalog-board.line.accepted"))}"></span>`
    + `<button type="button" data-wl-undo>${escapeHtml(text("workbench.catalog-board.line.undo"))}</button></div></template>`;
  const stack = specimen("wl-stack", text("workbench.catalog-board.line.stack"), uiText.text("workbench.work-line-specimens.stack-note"), [
    [text("workbench.catalog-board.line.single"), pile(decisionCard)],
    [text("workbench.catalog-board.line.multiple"), pile(renderStackAnswered({ title: e.quote.title, role: "approve" })
      + renderStackItem({ id: e.talk.id, title: e.talk.title, owner: e.talk.owner, from: e.talk.owner.name, open: true, said: e.talk.note || e.talk.stateLabel, later: true }) + closed(e.exported) + closed(e.merge))],
    [text("workbench.catalog.notifications.later"), pile(renderLaterGroup([{ id: "put-off-quote", title: e.quote.title, when: "18:00" }, { id: "put-off-talk", title: e.talk.title, when: uiText.text("workbench.notification.later-changed") }]))],
    [text("workbench.catalog-board.line.review"), pile(renderStackLook({ n: 3 }))],
    [text("workbench.suggestions.title"), `<style>${SUGGESTION_STYLES}</style><div class="work-line-input" style="position:relative;height:42px;margin-bottom:14px"><div class="suggestion-up" style="bottom:0">${renderSpeakUp(text("workbench.proactive.example"), 1)}</div></div>${
      pile(renderStackItem({ id: "suggestion", title: text("workbench.proactive.example"), owner: { name: "", glyph: "sparkles", hue: "" }, from: text("workbench.proactive.example-kind"), open: true, stays: true })
        .replace('<div class="work-stack-object" data-work-stack-object></div>', `<div class="work-stack-object suggestion-slot">${renderSuggestion({ suggestion_id: "s", project_id: "p", said_at: "2026-12-30T09:00:00.000Z", unspoken: false, kind: SAMPLE_KIND, words: "", first_step: text("workbench.catalog-board.line.suggestion-step"),
          sources: [{ subject: { kind: "sample", id: "1" }, title: e.quote.title, quote: e.quote.note ?? e.quote.stateLabel }, { subject: { kind: "sample", id: "2" }, title: e.talk.title }], occasions: [] }, {})}</div>`))}`],
  ]);
  const lists = specimen("wl-lists", text("workbench.catalog-board.line.lists"), text("workbench.catalog-board.line.list-note"), WORK_LIST_IDS.map(id => [
    listName(id), `<section class="work-lists"><div class="work-lists-body"><div class="work-list" data-wl-list="${id}">${listRows(id)}</div></div></section>`,
  ]), 1);
  const task = specimen("wl-task-panel", text("workbench.catalog-board.line.task"), uiText.text("workbench.work-line-specimens.task-panel-note"), taskCard());
  const reply = specimen("wl-reply", text("workbench.catalog-board.line.reply"), uiText.text("workbench.work-line-specimens.under-reply-note"), `<div class="mw-wls__thread assistant-thread">${replies()}</div>`);
  const named = (event: LineEventView, card: string) => card.replace("data-card-name></div>",
    `data-card-name>${renderOwnerMark(event.owner)}<strong>${escapeHtml(event.title)}</strong></div>`);
  const card = specimen("wl-event-card", text("workbench.catalog-board.line.card"), uiText.text("workbench.work-line-specimens.event-card-note"), [
    [text("workbench.catalog-board.line.active"), named(e.fix, liveCard())], [text("workbench.catalog-board.line.decision"), named(e.quote, eventCard(proposal))], [text("workbench.catalog-board.line.accept"), named(e.plan, acceptanceCard())],
  ], 2);
  const page = specimen("wl-event-page", text("workbench.catalog-board.line.page"), uiText.text("workbench.work-line-specimens.event-page-note"), `<div class="work-event-page-slot">${eventPage(proposal)}</div>`);
  const hand = specimen("wl-hand", text("workbench.catalog-board.line.hand"), uiText.text("workbench.work-line-specimens.hand-note"),
    `<div class="mw-wls__hand">${input({ over: handStrip(), to: assistant().name })}</div><button type="button" data-wl-restore hidden>${escapeHtml(text("workbench.catalog-board.line.restore"))}</button>`);
  const whole = specimen("wl-line", text("workbench.catalog-board.line.bar"), text("workbench.catalog-board.line.bar-note"), [
    [uiText.text("workbench.work-line-specimens.ok"), line("ok")], [text("workbench.catalog-board.line.inbox"), line("wait")], [text("workbench.catalog-board.line.quiet"), line("empty")],
    [text("workbench.catalog-board.line.takes"), line("empty", pageInput(text))],
  ], 1);
  const dialogs = specimen("wl-dialog", uiText.text("workbench.work-line-specimens.dialog-composed"), uiText.text("workbench.work-line-specimens.dialog-composed-note"), [
    [uiText.text("workbench.work-line-specimens.conversation-new"), dialog("new", proposal)], [text("workbench.catalog-board.line.list"), dialog("list", proposal)], [text("workbench.catalog-board.line.event"), dialog("event", proposal)],
    [text("workbench.catalog-board.line.takes"), dialog("takes", proposal)], [text("workbench.catalog-board.line.offline"), dialog("offline", proposal)],
  ]);
  return controls + eventsOnLine + stack + `<div class="mw-wls__pair">${lists}${task}</div>` + reply + card + page + hand + whole + dialogs;
}

/**
 * The page the component board's 事项线 section loads, in the board's language: a workbench page (`body.immersive-workbench` with the
 * workbench sheet), so the work line and the conversation are drawn by the rules the product loads, on the product's own markup.
 * The bar around them is the board's own section (`/__ui/catalog/bar`).
 */
export function renderMolisWorkLineSpecimen(htmlLang: string, appearance?: WorkbenchAppearance): string {
  return `<!doctype html>
<html lang="${htmlLang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(uiText.text("workbench.work-line-specimens.work-line"))} · Molis Work</title>
  ${renderInlinePageText([catalogInlinePageText(htmlLang)])}${renderLanguageHead(htmlLang)}
  <script>${THEME_BOOTSTRAP_SCRIPT}</script>
  <link rel="stylesheet" href="/assets/molis-work-workbench.css">
  ${appearanceHead(appearance)}
  <style>${FRAME_STYLES}${studio.css}${WORK_LINE_FRAME_STYLES}${CATALOG_FRAME_SCROLL}</style>
</head>
<body class="immersive-workbench mw-wls-page" data-ui-skin="${studio.scope}">
  <script>${studio.script}</script>
  ${renderIconSprite()}
  <main class="mw-wls" data-wl-board>${renderWorkLineSpecimens(htmlLang)}</main>
  <script>${VISUAL_FOUNDATION_CLIENT_SCRIPT}${COMPOSER_LOADER_CLIENT_SCRIPT}${FRAME_SCRIPT}</script>
</body>
</html>`;
}

/** Only the board's scaffolding: the column of specimens on the desk and their captions. The parts are drawn by the workbench sheet. */
const FRAME_STYLES = `html:has(> body.mw-wls-page),html body.mw-wls-page{height:auto;max-height:none;overflow-x:hidden;overflow-y:visible}
body.mw-wls-page{margin:0;background:var(--paper);color:var(--ink)}
.mw-wls{display:grid;gap:42px;margin:0 auto;padding:4px 0 48px}
.mw-wls__item{display:grid;gap:10px;min-width:0}
.mw-wls__item h2{margin:0;font-size:15px;font-weight:560;letter-spacing:-.01em}
.mw-wls__note{margin:0;color:var(--muted);font-size:12px;line-height:1.5;max-width:72ch}
.mw-wls__stage{display:grid;gap:14px;min-width:0;padding:clamp(12px,3vw,28px);border-radius:16px;background:color-mix(in srgb,var(--ink) 3.5%,var(--paper))}`;

/** The board's section: the frame above, in the board's language, at a fixed height that scrolls inside. */
export function renderWorkLineSection(lang: WebLocale): string {
  return `<section class="mw-catalog__section" id="work-line" data-primitive="work-line"><h2>${escapeHtml(uiText.text("workbench.work-line-specimens.work-line"))}</h2>`
    + `<p class="mw-wls-section__note">${escapeHtml(uiText.text("workbench.work-line-specimens.section-note"))}</p>`
    + `<iframe class="mw-wls-frame" src="/__ui/catalog/work-line?lang=${lang}" title="${escapeHtml(uiText.text("workbench.work-line-specimens.work-line-specimen"))}" loading="lazy"></iframe></section>`;
}

export const WORK_LINE_SECTION_STYLES = ".mw-wls-section__note{margin:0 0 12px;color:var(--muted);font-size:12px}.mw-wls-frame{display:block;width:100%;height:min(1400px,85vh);border:0;border-radius:var(--r-card,12px);background:var(--desk)}";

/** The frame's program, written in `browser/work-line-frame.ts` and bundled into `dist-board/` when the package builds. */
const FRAME_SCRIPT = readFileSync(new URL("./board-work-line-frame.js", import.meta.url), "utf8").trim();
