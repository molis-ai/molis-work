/**
 * Work-line concept in the development board only. Keep the workbench markup and
 * theme roles, including state text. In particular, a status is never the edge
 * of a button, and ordinary list items share the paper they're printed on.
 */
export const WORK_LINE_FRAME_STYLES = `
body.immersive-workbench.mw-navs-page[data-nav-sheet=work-line] {
  background: var(--paper);
  color: var(--ink);
  font-family: var(--font-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  --wl-ground: color-mix(in srgb, var(--ink) 3.3%, var(--paper));
  --wl-fill: color-mix(in srgb, var(--ink) 5%, var(--paper));
  --wl-line: color-mix(in srgb, var(--ink) 9%, transparent);
  --wl-low: color-mix(in srgb, var(--ink) 61%, var(--paper));
  --wl-shadow: 0 0 0 1px color-mix(in srgb, var(--ink) 6%, transparent), 0 2px 4px -2px rgb(0 0 0 / 8%), 0 12px 32px -14px rgb(0 0 0 / 16%);
  --wl-run: light-dark(#4369c5, #94afff);
  --wl-wait: light-dark(#97550b, #f2b76b);
  --wl-bad: light-dark(#bf4147, #fa9294);
  --wl-ok: light-dark(#308267, #7aceab);
  --wl-edge: clamp(12px, 3.6vw, 36px);
}
html[data-resolved-theme=dark] body.mw-navs-page[data-nav-sheet=work-line] {
  --wl-ground: color-mix(in srgb, var(--ink) 3.8%, var(--paper));
  --wl-fill: color-mix(in srgb, var(--ink) 8%, var(--paper));
  --wl-shadow: 0 0 0 1px var(--wl-line), 0 10px 26px -10px rgb(0 0 0 / 45%);
}
body.mw-navs-page[data-nav-sheet=work-line] .mw-navs {
  gap: clamp(34px, 5.4vw, 60px);
  max-width: 1060px;
  padding: 6px 2px 56px;
  grid-template-columns: minmax(0, 1fr);
  font-size: 14px;
  line-height: 1.5;
  & [hidden] { display: none; }
  & :focus-visible { outline: 2px solid var(--wl-run); outline-offset: 2px; }
  & .mw-navs__item { gap: 18px; align-content: start; grid-template-columns: minmax(0,1fr); scroll-margin-top: 12px; }
  & .mw-navs__stage { padding: 0; border-radius: 0; background: none; gap: 22px; grid-template-columns: minmax(0,1fr); }
  & .mw-wls__heading { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 16px; justify-content: space-between; min-height: 33px; }
  & .mw-wls__heading h2 { color: var(--ink); font-size: 17px; font-weight: 600; letter-spacing: -.025em; line-height: 1.4; }
  & .mw-navs__note { margin-top: -10px; color: var(--wl-low); max-width: 72ch; line-height: 1.7; }
  & .mw-wls__choices { display: flex; flex-wrap: wrap; gap: 2px; padding: 3px; background: var(--wl-fill); border-radius: 10px; }
  & :is(.mw-wls__choices button, [data-wl-restore], [data-wl-undo]) {
    background: none; border: 0; padding: 5px 11px; min-height: 27px; border-radius: 7px; font: inherit; font-size: 12px;
    color: var(--wl-low); cursor: pointer; line-height: 1.4; transition: background-color .14s, color .14s, box-shadow .14s;
  }
  & .mw-wls__choices button:hover { color: var(--ink); }
  & .mw-wls__choices button[aria-pressed=true] {
    color: var(--ink); font-weight: 550; background: var(--popover); box-shadow: 0 1px 3px rgb(0 0 0 / 9%), 0 0 0 1px rgb(0 0 0 / 3%);
  }
  & [data-wl-example] { min-width: 0; scroll-margin-top: 16px; }
  & [data-wl-example] > h3 { font-size: 13px; color: var(--wl-low); font-weight: 500; margin: 0 0 10px; grid-column: 1/-1; }
  &:not([data-notes]) .mw-navs__note, &:not([data-all]) [data-wl-example] > h3, &[data-all] .mw-wls__choices { display: none; }
  & .mw-btn:not(.mw-btn--icon-only) {
    min-height: 32px; height: auto; padding: 6px 13px; gap: 6px; font-size: 13px; line-height: 1.4; font-weight: 500;
    border-radius: 8px; border: 0; box-shadow: none; color: var(--ink); background: var(--wl-fill);
  }
  & :is(.mw-btn--ghost,.mw-btn[data-place-change],.work-decision .mw-btn[data-decision-answer=reject],.work-reply-actions button:last-child):not(.mw-btn--icon-only) {
    background: transparent; color: var(--wl-low); padding-inline: 7px;
  }
  & .mw-btn[data-place-change] { padding: 3px 7px; min-height: 24px; font-size: 12px; }
  & .mw-btn:not(:disabled):hover { background: color-mix(in srgb, var(--ink) 9%, var(--paper)); color: var(--ink); }
  & :is(.mw-btn--primary,.work-stack-body [data-decision-answer=approve],.work-reply-waiting .mw-btn):not(:disabled) {
    background: var(--ink); color: var(--paper); box-shadow: inset 0 1px 0 rgb(255 255 255 / 12%), 0 1px 2px rgb(0 0 0 / 12%);
  }
  & :is(.mw-btn--primary,.work-stack-body [data-decision-answer=approve],.work-reply-waiting .mw-btn):not(:disabled):hover {
    background: color-mix(in srgb, var(--ink) 85%, var(--paper));
  }
  & .mw-btn--icon-only { width: 30px; min-width: 30px; height: 30px; min-height: 30px; background: none; color: var(--wl-low); border: 0; box-shadow: none; }
  & .mw-btn--icon-only svg { width: 16px; height: 16px; }

  /* Event rhythm and status marks. */
  & [data-nav-specimen=wl-event] [data-wl-example] { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 6px 12px; }
  & [data-nav-specimen=wl-event] [data-wl-example]:not([data-wl-example="0"]) { grid-template-columns: repeat(2,minmax(0,1fr)); }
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

  & [data-nav-specimen=wl-event] .work-event:has(.work-event-mark) {
    display: grid; grid-template-columns: 31px max-content minmax(0,1fr); grid-template-rows: max-content max-content; align-content: center; align-items: center; gap: 3px 6px;
    & .work-event-mark { grid-area: 1 / 1 / 3 / 2; width: 28px; height: 28px; color: color-mix(in srgb,var(--event-hue) 72%,var(--ink)); background: color-mix(in srgb,var(--event-hue) 9%,transparent); border-radius: 8px; }
    & .work-event-mark svg { width: 16px; height: 16px; }
    & .work-event-n { display: contents; }
    & .work-event-name { grid-area: 1 / 2 / 2 / -1; }
    & .work-event-note { grid-area: 2 / 3; }
    & .work-dg { grid-area: 2 / 2; width: 11px; height: 11px; }
  }
  & [data-nav-specimen=wl-event] .work-event[aria-current] .work-event-mark { background: var(--popover); box-shadow: 0 1px 2px var(--wl-line); }

  /* The action stack is the raised object. Its two edges only appear for additional work. */
  & [data-nav-specimen=wl-stack] [data-wl-example] {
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
  & .work-stack-empty { min-height: 54px; justify-content: center; box-shadow: none; font-size: 13px; color: var(--wl-low); }
  & .mw-wls__answer { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 13px; color: var(--wl-ok); }
  & .mw-wls__answer [role=status] { min-width: 0; overflow-wrap: anywhere; }
  & .mw-wls__answer small { display: block; color: var(--ink); font-size: 13px; white-space: pre-wrap; }
  & .mw-wls__edit { display: grid; grid-template-columns: minmax(0,1fr); gap: 10px; margin-block-start: 8px; }
  & .mw-wls__edit textarea { background: var(--wl-ground); width: 100%; min-height: 66px; border: 1px solid var(--wl-line); border-radius: 10px; padding: 9px 12px; font: inherit; font-size: 14px; color: var(--ink); resize: vertical; }
  & [data-wl-undo] { flex: none; }
  & [data-wl-undo], & [data-wl-restore] { color: var(--wl-run); }

  /* List and task are read together, at the width of the information column. */
  & .mw-wls__pair { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1.04fr); gap: clamp(26px,4vw,52px); min-width: 0; align-items: start; }
  & .mw-wls__pair .mw-navs__item { min-width: 0; }
  & .work-lists { background: none; color: var(--ink); box-shadow: none; border: 0; border-radius: 0; min-width: 0; }
  & .work-lists-body { padding: 0; }
  & [data-nav-specimen=wl-lists] :is(.work-lists,.work-lists-body) { height: auto; max-height: none; overflow: visible; }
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
  & [data-nav-specimen=wl-task-panel] .mw-navs__stage { padding-inline: 1px 6px; }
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
  & [data-nav-specimen=wl-event-card] [data-wl-example], & [data-nav-specimen=wl-line] [data-wl-example],
  & [data-nav-specimen=wl-hand] .mw-navs__stage { padding: var(--wl-edge); background: var(--wl-ground); border-radius: 18px; }
  & [data-nav-specimen=wl-event-card] .work-card {
    width: min(100%, 510px); margin-inline: auto; padding: clamp(14px, 3vw, 25px); background: var(--popover); box-shadow: var(--wl-shadow); border-radius: 16px;
  }
  & .work-card { gap: 22px; }
  & .work-card-part { box-shadow: none; background: transparent; padding: 0; border: 0; border-radius: 0; min-width: 0; }
  & .work-card-now { position: relative; }
  & [data-nav-specimen=wl-event-card] .work-card-now .work-card-part-head { position: absolute; top: -3px; right: 0; }
  & [data-nav-specimen=wl-event-card] .work-card-now .work-card-part-head h4 { display: none; }
  & [data-nav-specimen=wl-event-card] .work-card-name { display: flex; align-items: center; gap: 9px; padding-right: 34px; font-size: 16px; line-height: 1.5; color: var(--ink); }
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

  /* The attachment strip and the editor are one input surface. */
  & .mw-wls__hand, & .work-line-slot {
    width: 100%; min-width: 0; max-width: 660px; margin: 0 auto; position: relative; height: auto;
    background: var(--popover); box-shadow: var(--wl-shadow); border-radius: 16px;
  }
  & :is(.mw-wls__hand,.work-line-slot):focus-within { box-shadow: 0 0 0 1px color-mix(in srgb,var(--ink) 25%, transparent), var(--wl-shadow); }
  & .assistant-context-strip { position: static; width: 100%; max-width: 100%; margin: 0; padding: 14px 14px 0; background: none; }
  & .assistant-strip-row { flex-wrap: wrap; gap: 6px; padding: 0; }
  & .assistant-strip-chip { min-width: 0; max-width: 100%; height: auto; min-height: 30px; border-radius: 7px; background: var(--wl-fill); border: 0; box-shadow: none; padding-inline: 9px 5px; color: var(--ink-soft); }
  & .assistant-strip-label { max-width: none; white-space: normal; overflow-wrap: anywhere; }
  & .assistant-strip-act { color: var(--wl-low); }
  & .assistant-strip-row:not(:has(.assistant-strip-chip:not([hidden]))) { display: none; }
  & [data-nav-specimen=wl-hand] .mw-navs__stage { gap: 6px; }
  & [data-wl-restore] { justify-self: center; }
  & :is(.assistant-composer, .mw-composer, .mw-composer__box) { min-width: 0; background: transparent; box-shadow: none; border: 0; margin: 0; }
  & .assistant-composer { padding: 0; }
  & .assistant-composer .mw-composer[data-slot=composer][data-rest] .mw-composer__box { display: flex; flex-direction: column; align-items: stretch; height: auto; gap: 8px; padding: 12px 12px 10px; }
  & .assistant-composer .mw-composer[data-slot=composer][data-rest] .mw-composer__text { position: static; margin: 0; width: auto; min-height: 28px; padding: 0 3px; }
  & .assistant-composer .mw-composer[data-slot=composer][data-rest] .mw-composer__input { font-size: 14px; line-height: 24px; padding: 0; height: 26px; min-height: 26px; }
  & .assistant-composer .mw-composer[data-slot=composer] :is(.mw-composer__start,.mw-composer__end) { display: flex; align-items: center; gap: 4px; }
  & .assistant-composer .mw-composer[data-slot=composer] .mw-btn--icon-only { width: 32px; height: 32px; min-height: 32px; min-width: 32px; border-radius: 9px; }
  & .assistant-composer .mw-composer[data-slot=composer] .mw-composer__end .mw-btn { border-radius: 50%; }
  & .assistant-composer .mw-composer[data-rest] .mw-composer__foot { padding: 0; min-width: 0; display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  & .mw-composer__to .mw-tag { background: none; font-weight: 500; }
  & [data-composer-send]:disabled { background: var(--wl-fill); color: var(--wl-low); opacity: .7; border-radius: 50%; }
  & .work-line { width: 100%; min-width: 0; height: auto; padding: 0; }
  & .work-line-row { padding: 0; display: flex; flex-direction: column-reverse; gap: 26px; align-items: center; min-height: 0; }
  & .work-line-slot { flex: 1; }
  & .work-side { display: block; position: relative; inset: auto; width: 100%; max-width: 660px; }
  & .work-side .work-stack { width: 100%; }
  & .work-side .work-stack-card { padding: 12px 16px; gap: 5px; }
  & .work-side .work-stack-head strong { font-size: 14px; }
  & .work-side .work-stack-ask { flex: 1; margin: 0; font-size: 13px; }
  & .work-side:has(.work-stack-empty) { display: none; }
  & .work-counts { position: absolute; top: 11px; right: 12px; height: 28px; padding: 0; justify-content: end; gap: 4px; }
  & .work-counts :is(.work-count,.work-expand) { border: 0; height: 28px; min-height: 28px; min-width: 31px; }
  & .work-count .work-dg { width: 11px; height: 11px; }
  & .work-line-slot .assistant-composer .mw-composer[data-slot=composer][data-rest] .mw-composer__text { padding-right: var(--counts-room, 184px); }
  @media (max-width: 480px) {
    & .work-line-slot .assistant-composer .mw-composer[data-slot=composer][data-rest] .mw-composer__text { padding: 30px 3px 0; }
    & .work-counts { top: 6px; right: 8px; }
  }
  @media (min-width: 810px) {
    & .work-line-row { flex-direction: row; align-items: center; gap: 16px; }
    & .work-side { width: 38%; }
  }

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
  & .info-tab[aria-selected=true] { background: var(--popover); color: var(--ink); box-shadow: 0 1px 3px rgb(0 0 0 / .08); }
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
    & [data-nav-specimen=wl-task-panel] .mw-navs__stage { padding-inline: 6px; }
    & .work-event-page-cols { gap: 20px; }
    & .work-event-page-side { padding-top: 18px; border-top: 1px solid var(--wl-line); }
    & .assistant-thread:not(.mw-wls__thread) { padding: 14px; }
    & .assistant-side { padding: 16px; }
    & [data-nav-specimen=wl-event] [data-wl-example] { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 4px; }
    & .work-event[data-state] { padding: 10px; gap: 9px; }
    & .work-stack-card { padding: 16px; }
    & .work-task-panel-body[data-card] { padding-inline: 16px; }
    & .work-stack-head strong { font-size: 15px; }
    & .work-stack-head { flex-wrap: wrap; }
    & .mw-wls__choices button { padding-inline: 8px; }
  }
  @media (max-width: 445px) {
    & .mw-wls__heading h2 { font-size: 16px; }
    & .mw-navs__item { gap: 12px; }
    & [data-nav-specimen=wl-event] .mw-navs__stage [data-wl-example] { grid-template-columns: minmax(0,1fr); }
    & .work-event[data-state] { min-height: 45px; padding: 9px 8px; }
    & [data-nav-specimen=wl-event] .work-event:has(.work-event-mark) { padding: 9px 12px; }
    & [data-nav-specimen=wl-event] .work-event-name { flex: 0 1 auto; }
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
