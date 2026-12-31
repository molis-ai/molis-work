import { columnStart } from "./page-column.js";

/** Original task float geometry shared by the workbench and Home Assistant. */
export const TASK_FLOAT_STYLES = `
/* Where the task float stands (work-line-layout.ts measures and says which): in the information column's place where the
   dialog has one; else beside its dialog with their top edges level, or over the dialog's right side where there is no room
   beside it. It never moves the work surface. */
.work-task-float{position:fixed;z-index:60;top:var(--dialog-top,auto);left:calc(var(--dialog-right,0px) + 12px);display:flex;max-width:calc(100% - 20px)}
.work-task-float[data-content="conversation"]{width:330px;height:min(570px,calc(100dvh - 100px));min-height:0}
.work-task-float[data-content="conversation"][data-place="over"]{height:min(570px,var(--dialog-room,570px),calc(100dvh - 160px))}
.work-task-float[data-place="over"]{top:calc(var(--dialog-top,0px) + 52px);left:auto;right:var(--dialog-inset,18px)}
.work-task-float[data-place="closed"]{top:auto;left:auto;right:calc(var(--dialog-inset,18px) - 8px);bottom:calc(var(--line-clear,0px) + 52px)}
.work-task-float[data-place="over"] .work-task-panel{max-height:min(56vh,480px,var(--dialog-room,480px))}
/* In the information column's place (decision 49): the column's own box while the conversation is open; right above the card stack, as wide, while it is closed. */
.work-task-float[data-place="column"]{left:var(--col-left,auto);width:var(--col-width,340px);max-width:none}
.work-task-float[data-place="column"]{top:var(--col-top,auto);height:var(--col-height,auto)}
.work-task-float[data-place="column"] .work-task-panel{width:100%;max-height:100%}
.work-task-float[data-place="column"] .work-task-panel{height:100%;border-radius:var(--r-card,12px)}
.work-task-float[data-place="column"][data-content="conversation"]{width:var(--col-width,330px);height:var(--col-height,570px)}
@media(max-width:760px){
.work-task-float[data-content="conversation"]{width:min(330px,calc(100% - 20px))}
.work-task-float[data-content="conversation"][data-place="over"]{height:min(570px,var(--dialog-room,570px),calc(100dvh - var(--line-clear,0px) - 20px))}
.work-task-float:not([data-place="column"]),.work-task-float[data-place="over"]{top:auto;right:10px;bottom:calc(var(--line-clear,0px) + 10px);left:10px;max-width:none}
}
@media(max-width:540px){
.work-task-float[data-place="column"],.work-task-float[data-place="column"][data-content="conversation"]{top:auto;right:10px;bottom:calc(var(--line-clear,0px) + 10px);left:10px;width:auto;height:auto;max-height:calc(100dvh - var(--line-clear,0px) - 20px)}
.work-task-float[data-place="column"][data-content="conversation"]{height:min(570px,calc(100dvh - var(--line-clear,0px) - 20px))}
}
`;

/**
 * The work line's parts (specs/screen-polish §4「底栏第十三版」, specs/work-line §16), drawn on the component board first
 * (`/__ui/catalog/navigation?sheet=work-line`) so the product and board share one sheet.
 *
 * What is here: the foot (the account bar, the input with the three counts and the expand key, the card stack), where the
 * Assistant's conversation stands against it (the conversation column on the input, the information column over the stack),
 * the lists and the event's information in that column, a task's card in the float that takes the column's place, the page
 * the platform draws for an event with no page of its own, and the marks around a reply. The dialog's own sheet, head and
 * messages are the design system's (craft-finish-bar.ts, craft-finish-assistant.ts); so are the composer's "send to" (its
 * receiver tag) and the strip of what goes with the next message (`.assistant-context-strip`), which the hand adds to.
 *
 * Every class starts with `work-`, so the rules are written bare and cannot meet a plugin's or the shell's own names; the
 * rules that have to win over an existing `body.immersive-workbench` rule (the dialog's place) carry that prefix. Where a
 * measured part sits (the information column's width, the float) is set by browser/work-line-layout.ts through the attributes
 * and properties named here. Written without spaces after `:` and `;`, since the host only strips comments and indentation.
 */
const WL_W = "body.immersive-workbench";
const WL_HOVER = "var(--dur-hover) var(--ease-quint)";
const WL_MOVE = "var(--dur-move) var(--ease-quint)";
const WL_ELLIPSIS = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
const WL_PRESSABLE = ".work-event";
const WL_BUTTON_GROUNDS = ":is(.work-reply-placed,.work-reply-waiting,.work-reply-actions,.work-task-row,.work-task-facts,.work-card-actions)";
const WL_ANIMATED = ":is(.work-event[data-fresh],.work-task-panel,.work-reply-placed,.work-reply-waiting[data-waiting=\"open\"],.work-expand>svg)";

const WL_SHEET_0 = /* @__PURE__ */ (() => `
/* Where the input, the circles and the tools stand is the frame's (workbench-frame.ts); the input itself is the design system's
   capsule (capsule-composer.ts). A reply that came while the conversation was closed is a dot on its key; amber when the
   Assistant waits for the person's confirmation (POLISH-65). */
:is(.work-expand, .work-stack-open):focus-visible{outline:var(--focus-stroke);outline-offset:2px}
:is(.work-stack-head, .work-later, .work-pop-all):focus-visible{outline:var(--focus-stroke);outline-offset:-2px}
.work-expand-dot{position:absolute;top:5px;right:4px;width:6px;height:6px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 1.5px var(--paper)}
.work-expand-dot[hidden]{display:none}
.work-expand[data-dot][aria-expanded=false]::after{content:"";position:absolute;top:5px;right:4px;width:6px;height:6px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 1.5px var(--paper)}
.work-stack-head{display:flex;align-items:center;gap:10px;box-sizing:border-box;width:100%;min-height:38px;padding:5px 10px;border:0;border-radius:10px;background:none;color:var(--ink);font:inherit;font-size:13px;text-align:start;cursor:pointer;transition:background-color ${WL_HOVER}}
.work-stack-head:hover{background:var(--nav-hover)}
.work-stack-head>strong{flex:1 1 auto;min-width:0;${WL_ELLIPSIS};font-weight:500}
.work-stack-head>small{flex:none;max-width:45%;${WL_ELLIPSIS};color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
.work-stack-head>svg{flex:none;width:12px;height:12px;color:var(--muted)}
.work-stack-card[data-open] .work-stack-head>strong{font-weight:600;white-space:normal}
.work-stack-dot{flex:none;width:8px;height:8px;margin:0 6px;border-radius:50%;background:var(--amber)}
.work-stack-body{display:flex;flex-wrap:wrap;align-items:center;gap:10px;box-sizing:border-box;min-width:0;padding:2px 10px 12px 40px;overflow:hidden}
.work-stack-ask{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden;margin:0;color:var(--ink-soft);font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.work-stack-body>*,.work-stack-body>.work-decision:last-of-type>*{flex:1 0 100%;min-width:0;margin:0}
/* The last question's answers and the ways on share a line where there is room for both. */
.work-stack-body>.work-decision:last-of-type{display:contents}
.work-stack-body>.work-decision:last-of-type>.work-card-actions{flex:0 1 auto}
.work-stack-body>.work-stack-foot{flex:1 0 auto}
/* What agreeing would change reads as facts: what it is, then the value. */
.work-stack-body .work-decision-changes>li>svg{display:none}
.work-stack-body .work-decision-changes>li>span{display:grid;grid-template-columns:minmax(4em,max-content) minmax(0,1fr);gap:14px;white-space:normal}
.work-stack-body .work-decision-changes b{color:var(--muted);font-weight:400}
.work-stack-body .mw-btn .mw-btn__key{min-width:0;margin-inline-start:2px;padding:0;border:0;background:transparent;box-shadow:none;font-size:11px;color:inherit}
/* The owner's card without its frame: its name, its state and the way to it are this row's own. Nothing where it says no more than that. */
.work-stack-object :is(.surface-correction-reason,.mw-presentation__band,.mw-presentation__more,.mw-preview-card>strong,[data-presentation-action$=":open"]){display:none}
.work-stack-object :is(.home-row,.mw-presentation.mw-presentation--card,.mw-presentation.mw-presentation--card>*){margin:0;padding:0;border:0;background:none;box-shadow:none}
.work-stack-object .mw-preview-card:has(>p:empty){display:none}
.work-stack-object .mw-presentation{display:grid;gap:8px;border-radius:0;background:none;box-shadow:none;overflow:visible}
.work-stack-body:has(>.work-stack-object .mw-presentation--card)>.work-stack-ask:not([data-asks]){display:none}
.work-stack-object:not(.mt-card-slot,.suggestion-slot,:has(.mw-presentation:not(.mw-presentation--chip),[data-home-position-error])),[data-work-stack-when]:empty{display:none}
.work-stack-foot{display:flex;align-items:center;justify-content:flex-end;gap:12px}
.work-stack-acts{display:flex;gap:6px;margin-inline-end:auto}
.work-stack-open{flex:none;display:inline-flex;align-items:center;gap:1px;min-height:26px;padding:0 2px;border:0;border-radius:6px;background:none;color:var(--muted);font:inherit;font-size:12px;white-space:nowrap;cursor:pointer;transition:color ${WL_HOVER}}
.work-stack-open:hover,.work-stack-open[aria-expanded=true]{color:var(--accent-strong)}
.work-stack-open>svg{width:12px;height:12px}
.work-stack-done{display:flex;align-items:center;gap:10px;min-height:38px;margin:0;padding:5px 10px;color:var(--ink-soft);font-size:13px}
.work-stack-done>svg{flex:none;width:14px;height:14px;margin:0 3px;color:var(--green)}
.work-stack-done>span{flex:1;min-width:0;${WL_ELLIPSIS}}
.work-stack-done>small{flex:none;color:var(--muted);font-size:12px}
.work-later{display:flex;align-items:baseline;gap:12px;width:100%;min-height:34px;padding:7px 10px;border:0;border-radius:8px;background:none;color:var(--ink-soft);font:inherit;font-size:13px;text-align:start;cursor:pointer}
.work-later:hover{background:var(--nav-hover);color:var(--ink)}
.work-later>span{flex:1;min-width:0;${WL_ELLIPSIS}}
.work-later>small,.work-later-note{flex:none;color:var(--muted);font-size:12px}
.work-later-note{margin:2px 10px 6px}
/* The state marks (helm.html .dg): one 11px shape per state, the same in a row, a card and the conversation's line — a turning
   ring while it is being done, a hollow ring while it waits its turn, an amber dot when it is yours, a red one when it failed,
   a grey ring for what comes next, a dashed one for a suggestion, a faint tick when it is done. */
.work-dg{flex:none;display:inline-block;box-sizing:border-box;width:11px;height:11px;border-radius:50%}
.work-dg[data-g="run"]{border:2px solid color-mix(in srgb,var(--accent) 24%,transparent);border-top-color:var(--accent);transform:rotate(45deg)}
.work-dg[data-g="you"]{width:8px;height:8px;margin:0 1.5px;background:var(--amber)}
.work-dg[data-g="bad"]{width:8px;height:8px;margin:0 1.5px;background:var(--red)}
.work-dg[data-g="next"]{width:9px;height:9px;margin:0 1px;border:1.5px solid var(--faint)}
.work-dg[data-g="wait"]{width:9px;height:9px;margin:0 1px;border:1.5px solid color-mix(in srgb,var(--accent) 58%,transparent)}
.work-dg[data-g="sug"]{width:9px;height:9px;margin:0 1px;border:1.5px dashed var(--faint)}
.work-dg[data-g="done"]{display:inline-grid;place-items:center;border-radius:0;color:var(--faint)}
.work-dg[data-g="done"]>svg{width:12px;height:12px}
/* A list in the information column's place (helm.html .zq; the same list parked in the side panel): one card — how many, the
   rows, a line that says what the list is. A row is an event: its mark, its name, and under it what it says and what it is;
   facts are cut before the name, which keeps six characters (POLISH-09). The tasks done for it stand under it behind a rule,
   a sub-agent's step under its task; the tasks of no event close 在办 as a group. */
.work-lists{flex:0 1 auto;min-height:0;display:flex;flex-direction:column;border-radius:12px;background:var(--popover);box-shadow:0 0 0 1px var(--line);font-size:13px}
.work-lists[hidden]{display:none}
.work-lists-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:7px;height:40px;padding:0 8px 0 12px;box-shadow:inset 0 -1px 0 var(--line)}
.work-lists-head>small{min-width:0;${WL_ELLIPSIS};color:var(--muted);font-size:12px}
.work-lists-sources{flex:none;display:flex;flex-wrap:wrap;gap:6px;padding:6px 8px 0}
.work-lists-sources:empty{display:none}
.work-lists-body{flex:0 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:6px}
.work-lists-foot{flex:none;margin:0;padding:8px 12px 10px;box-shadow:inset 0 1px 0 var(--line);color:var(--faint);font-size:12px;line-height:1.5}
.work-lists-foot:empty{display:none}
.work-list{display:flex;flex-direction:column;gap:1px}
.work-list[hidden]{display:none}
.work-list-item{display:flex;flex-direction:column;gap:1px;min-width:0}
.work-list .work-event,.work-list .work-event[data-state]{display:flex;align-items:center;justify-content:flex-start;gap:10px;width:100%;max-width:none;height:auto;min-height:42px;padding:3px 8px;border:0;border-radius:10px;background:none;box-shadow:none;color:var(--ink);text-align:start}
.work-list .work-event[data-state]:hover,.work-list .work-event[data-state][aria-current]{background:var(--control-fill,var(--surface-soft))}
.work-list .work-event>svg{width:12px;height:12px;color:var(--faint)}
.work-event-n{flex:1 1 auto;min-width:0;display:flex;flex-direction:column}
.work-list .work-event-name{flex:none;min-width:0;${WL_ELLIPSIS};color:var(--ink);font-size:13px;font-weight:500;line-height:19px;text-align:start}
.work-list .work-event-note{flex:none;min-width:0;${WL_ELLIPSIS};color:var(--muted);font-size:12px;font-weight:400;line-height:16px;text-align:start}
.work-list .work-event[data-state="done"] .work-event-name{color:var(--ink-soft)}
.work-list .work-event:is([data-state="gone"],[data-state="denied"],[data-state="unreadable"]) .work-event-name{color:var(--muted)}
.work-list-group{margin:6px 0 2px;padding:6px 8px 0;box-shadow:inset 0 1px 0 var(--line);color:var(--faint);font-size:12px}
.work-lists-empty{margin:0;padding:14px 8px;color:var(--muted);font-size:13px}
.work-lists-earlier{width:100%;height:30px;margin-top:2px;padding:0 8px;border:0;border-radius:9px;background:none;color:var(--accent-strong);font:inherit;font-size:13px;text-align:start;cursor:pointer}
.work-lists-earlier:hover{background:var(--control-fill,var(--surface-soft))}
@media (max-width:760px),(pointer:coarse){
  .work-later{min-height:44px;align-items:center}
  .work-stack-head{min-height:48px}
  .work-stack-body{padding-inline-start:10px}
  :is(.work-stack-open, button.work-place-n){min-height:44px;min-width:44px;justify-content:center}
  .work-list .work-event,.work-lists-earlier,.work-task-row-main,.work-task-row-key{min-height:44px}
}
${WL_PRESSABLE}{position:relative;flex:none;display:inline-flex;align-items:center;font:inherit;white-space:nowrap;cursor:pointer;transition:background-color ${WL_HOVER},box-shadow ${WL_HOVER},border-color ${WL_HOVER}}
${WL_PRESSABLE}:hover{background:var(--surface-soft)}
:is(.work-event,.work-task-row-main):focus-visible{outline:var(--focus-stroke);outline-offset:2px}
${WL_PRESSABLE}>svg{flex:none;width:14px;height:14px}
/* An event: one thing on the line, registered by a plugin or the Assistant. Its state is a word as well as a look; the tasks behind it show as a ring and a count. */
.work-event{gap:7px;height:32px;max-width:300px;padding:0 10px 0 6px;border:0;border-radius:999px;background:var(--paper);box-shadow:inset 0 0 0 1px var(--line-strong);color:var(--ink);font-size:12px;font-weight:500}
.work-event[aria-current]{box-shadow:inset 0 0 0 1.5px var(--ink)}
.work-event[data-fresh]{animation:craft-rise-from-bar ${WL_MOVE}}
.work-event-mark{flex:none;display:inline-grid;place-items:center;width:18px;height:18px;border-radius:6px;background:color-mix(in srgb,var(--event-hue,var(--muted)) 16%,transparent);color:var(--event-hue,var(--muted))}
.work-event-mark svg{width:12px;height:12px}
.work-event-name{flex:0 1 auto;min-width:2em;overflow:hidden;text-overflow:ellipsis}
.work-event-state{flex:none;font-size:11px}
.work-event-note{flex:0 4 auto;min-width:2.5em;overflow:hidden;text-overflow:ellipsis;color:var(--muted);font-size:11px;font-weight:400}
.work-event[data-state="wait"]{background:var(--amber-soft);box-shadow:inset 0 0 0 1px var(--amber)}
.work-event[data-state="wait"] .work-event-note{color:inherit}
.work-event[data-state="failed"]{box-shadow:inset 0 0 0 1px var(--red)}
.work-event[data-state="failed"] .work-event-state{color:var(--red)}
.work-event[data-state="verify"]{box-shadow:inset 0 0 0 1px var(--amber)}
.work-event[data-state="verify"] .work-event-state{color:var(--amber)}
.work-event[data-state="stopped"] .work-event-state{color:var(--ink-soft)}
.work-event[data-state="done"]{background:var(--desk);color:var(--ink-soft)}
.work-event:is([data-state="gone"],[data-state="denied"],[data-state="unreadable"]){background:var(--desk);box-shadow:none;border:1px dashed var(--line-strong);color:var(--muted)}
.work-event[data-tight] .work-event-note{display:none}
/* The left wing gives what it holds by its own width (a split view or an open side panel narrows it, not only the window): a capsule that cannot hold its name drops its note (the script marks it tight); the head's name shortens; an unreadable source drops its words under 640px and its name under 560px; under 400px (a 1024px window) a line with events keeps only the head's glyph and count. A state word never goes. */
${TASK_FLOAT_STYLES}
/* One task's card, in the float that takes the information column's place, with the way back. */
.work-task-panel{display:flex;flex-direction:column;width:340px;max-width:100%;max-height:min(56vh,480px);overflow:hidden;border-radius:12px;background:var(--popover);box-shadow:var(--lift-3);color:var(--ink-soft);font-size:13px;animation:craft-rise ${WL_MOVE}}
.work-task-panel-head{flex:none;display:flex;align-items:center;gap:6px;min-height:44px;min-width:0;padding:0 8px 0 6px;border-bottom:1px solid var(--line)}
.work-task-panel-head>svg{width:16px;height:16px;flex:none}
.work-task-panel-head>.work-dg{margin:0 2px}
.work-task-panel-n{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;line-height:1.25}
.work-task-panel-title{min-width:0;${WL_ELLIPSIS};color:var(--ink);font-size:13px;font-weight:600}
.work-task-panel-n>small{min-width:0;${WL_ELLIPSIS};color:var(--muted);font-size:12px}
.work-task-panel-body{display:flex;flex-direction:column;min-height:0;padding:6px;overflow:auto}
.work-task-panel-body[data-card]{gap:10px;padding:10px 12px 12px}
/* A task under its event (helm.html .rp-r.sub): behind a rule, its mark, its name, the step it is on at the right, and stop or
   retry in place. A step of a sub-agent stands one level further in. */
.work-task-row{display:flex;align-items:center;gap:4px;min-width:0;min-height:30px;margin-left:15px;padding:0 4px 0 0;border-radius:0 8px 8px 0;box-shadow:inset 1.5px 0 0 var(--line-strong)}
.work-task-row:hover,.work-task-row[data-on]{background:var(--control-fill,var(--nav-hover))}
.work-task-row[data-level="2"]{margin-left:31px}
.work-task-row-main{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:10px;height:30px;padding:0 4px 0 12px;border:0;border-radius:inherit;background:transparent;color:inherit;font:inherit;font-size:13px;text-align:left;white-space:nowrap;cursor:pointer}
.work-task-row-main:disabled{cursor:default}
.work-task-row-main:focus-visible{outline-offset:-2px}
.work-task-row-title{flex:0 1 auto;min-width:min(6em,100%);${WL_ELLIPSIS};color:var(--ink-soft);font-weight:500}
.work-task-row-step{flex:1 1000 auto;min-width:0;${WL_ELLIPSIS};color:var(--muted);font-size:12px;text-align:end}
.work-task-row[data-state="done"] .work-task-row-title{color:var(--muted)}
.work-task-row-key{flex:none;height:22px;padding:0 6px;border:0;border-radius:6px;background:none;color:var(--accent-strong);font:inherit;font-size:12px;white-space:nowrap;cursor:pointer}
.work-task-row-key:hover:not(:disabled){background:var(--accent-soft)}
.work-task-row-key:disabled{color:var(--muted);cursor:default}
.work-task-row-key:focus-visible{outline:var(--focus-stroke);outline-offset:-1px}
`)();
const WL_SHEET_1 = /* @__PURE__ */ (() => `/* In a card (这件事现在怎样, 从这里交办出去的) the rows have no rule: they are the card's own list (.zs). */
.work-card-tasks{display:flex;flex-direction:column;margin:8px -8px -4px}
.work-card-tasks[hidden]{display:none}
.work-card-tasks>small{padding:0 8px 2px;color:var(--faint);font-size:12px}
.work-card-tasks .work-task-row{margin-left:0;border-radius:9px;box-shadow:none}
.work-card-tasks .work-task-row[data-level="2"]{margin-left:16px}
.work-card-tasks .work-task-row-main{gap:9px;padding:0 4px 0 8px}
.work-card-tasks .work-task-row-title{color:var(--ink)}
.work-task-facts{display:grid;grid-template-columns:max-content minmax(0,1fr);align-items:center;gap:5px 10px;margin:0;font-size:12px}
.work-task-facts dt{color:var(--muted);white-space:nowrap}
.work-task-facts dd{display:flex;align-items:center;gap:6px;min-width:0;min-height:24px;margin:0}
.work-task-facts dd>span{min-width:0;${WL_ELLIPSIS}}
.work-task-facts dd>.mw-btn{margin-left:auto}
.work-task-step{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:var(--r-row,8px);font-size:12px;white-space:nowrap}
.work-task-step-name{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.work-task-step-who{flex:none;margin-left:auto;color:var(--muted);font-size:11px}
.work-task-step[data-step="current"]{background:var(--accent-soft)}
.work-task-step[data-step="todo"]{color:var(--muted)}
/* A quiet button on a quiet ground still shows where it ends (the workbench draws its secondary buttons without an edge). */
${WL_W} ${WL_BUTTON_GROUNDS} .mw-btn--secondary:not(:disabled){border-color:var(--line-strong)}
/* Around a reply in the dialog: where the work was placed (with a way to change it), which task handed a reply back, and a note when the Assistant carried on by itself. */
.work-reply-body{display:flex;flex-direction:column;gap:6px;min-width:0}
.work-reply-body p{margin:0}
.work-reply-placed{display:flex;align-items:center;gap:8px;min-height:32px;min-width:0;padding:3px 4px 3px 9px;border:1px solid var(--line);border-radius:var(--r-control,8px);color:var(--ink);font-size:12px;white-space:nowrap;animation:craft-rise-from-bar ${WL_MOVE}}
.work-reply-placed>svg{flex:none;width:14px;height:14px;color:var(--ink-soft)}
.assistant-placed{margin:6px 0 2px;min-width:0}
.work-reply-waiting{display:flex;align-items:center;gap:8px;min-height:36px;min-width:0;padding:4px 6px 4px 12px;border:0;border-radius:12px;background:var(--popover);box-shadow:0 0 0 1px var(--line);color:var(--ink);font-size:12px;white-space:nowrap}
.work-reply-waiting[data-waiting="open"]{animation:craft-rise-from-bar ${WL_MOVE}}
.work-reply-waiting[data-waiting="settled"]{min-height:24px;padding:2px 12px;color:var(--ink-soft)}
.work-reply-waiting-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:500}
.work-reply-waiting[data-waiting="settled"] .work-reply-waiting-text{font-weight:400}
.assistant-waiting{margin:6px 0 2px;min-width:0}
.assistant-send-to{max-height:min(60vh,440px);overflow:auto}
.work-card-body:empty{display:none}
.side-parked{display:flex;flex-direction:column;gap:12px;min-height:100%;padding:0}
.side-parked:not([data-empty="true"])>.side-parked-empty{display:none}
.work-reply-placed-where{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:500}
.work-reply-returned{align-self:flex-start;display:inline-flex;align-items:center;gap:4px;height:20px;max-width:100%;min-width:0;padding:0 7px;border-radius:var(--r-tag,6px);background:var(--accent-soft);color:var(--accent-strong);font-size:11px;font-weight:500;white-space:nowrap}
.work-reply-returned[data-state="failed"]{background:color-mix(in srgb,var(--red) 12%,transparent);color:var(--red)}
.work-reply-returned>svg,.work-reply-carried>svg{flex:none;width:12px;height:12px}
.work-reply-returned-name{min-width:0;overflow:hidden;text-overflow:ellipsis}
.work-reply-carried{display:flex;align-items:center;gap:5px;color:var(--muted);font-size:11px}
.work-reply-actions{align-self:flex-start;display:flex;align-items:center;gap:6px}
/* What is known about an event, in the information column under 信息 or parked in the side panel (helm.html .zc): 该你做的 —
   amber when you are asked to decide or approve, red when it failed — then 这件事现在怎样, each a card of its own; a task's
   card uses their sections and actions too. */
.work-card{display:flex;flex-direction:column;gap:8px;min-width:0;margin:0}
.work-card-part{flex:none;min-width:0;padding:10px 12px 11px;border-radius:12px;background:var(--popover);box-shadow:0 0 0 1px var(--line);color:var(--ink-soft);font-size:13px}
.work-card-part[hidden]{display:none}
.work-card-part>h4,.work-card-part-head>h4{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:6px;margin:0 0 5px;color:var(--muted);font-size:12px;font-weight:600;line-height:16px}
.work-card-part-head{display:flex;align-items:center;gap:6px;min-width:0;margin-bottom:5px}
.work-card-part-head>h4{margin:0}
.work-card-ask{background:var(--amber-soft);box-shadow:none}
.work-card-ask>h4{color:var(--amber)}
.work-card-ask[data-tone="failed"]{background:var(--red-soft);box-shadow:none}
.work-card-ask[data-tone="failed"]>h4{color:var(--red)}
.work-card-ask[data-tone="done"]{background:var(--popover);box-shadow:0 0 0 1px var(--line)}
.work-card-ask[data-tone="done"]>h4{color:var(--muted)}
.work-card-ask>.work-card-result>.work-card-quote{margin-top:0}
.work-card-ask p{margin:0;color:var(--ink);font-size:13px;line-height:1.6}
.work-card-ask .work-card-actions .mw-btn:not(.mw-btn--primary){background:var(--popover)}
.work-card-name{display:flex;align-items:center;gap:8px;min-width:0;color:var(--ink);font-size:13px}
.work-card-name:empty{display:none}
.work-card-name>strong{min-width:0;${WL_ELLIPSIS};font-weight:600}
.work-card-facts{display:flex;align-items:center;gap:10px;min-width:0;margin:3px 0 0;${WL_ELLIPSIS};color:var(--muted);font-size:12px}
.work-card-facts[hidden]{display:none}
.work-card-facts>span{flex:0 1 auto;min-width:0;${WL_ELLIPSIS}}
.work-card-facts>span[data-g="you"]{color:var(--amber);font-weight:600}
.work-card-facts>span[data-g="bad"]{color:var(--red);font-weight:600}
.work-card-head{display:flex;align-items:center;gap:8px;min-width:0;padding:0 0 0 2px}
.work-card-head>.work-card-name{flex:1 1 auto}
.work-card--list{padding:8px;border-radius:12px;background:var(--popover);box-shadow:0 0 0 1px var(--line)}
.side-parked-card>.work-card[data-parked]{padding:0}
.side-parked-card+.side-parked-card{border-top:1px solid var(--line);padding-top:12px}
.side-parked-card .work-card-now{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px;padding:6px 0;box-shadow:none;background:none}
.side-parked-card .work-card-now>*{grid-column:1/-1}
.side-parked-card .work-card-now>.work-card-part-head{grid-area:1/2;align-self:start;gap:2px;margin:0}
.side-parked-card .work-card-part-head>h4{display:none}
.side-parked-card .work-card-now>.work-card-name{grid-area:1/1;align-items:baseline;font-size:15px;line-height:1.6}
.side-parked-card .work-card-name>strong,.side-parked-card .work-card-facts,.side-parked-card .work-card-own-facts>dd{white-space:normal;overflow-wrap:anywhere}
.side-parked-card .work-card-facts{flex-wrap:wrap;gap:4px 8px;margin:0}
.side-parked-card .work-card-tasks{margin:10px 0 2px}
.side-parked-card .work-card-tasks>small{color:var(--muted);font-size:12px}
.side-parked-card .work-accept{border:0;border-radius:0;border-top:1px solid var(--line);padding:12px 0 0;flex-wrap:wrap}
.side-parked-card .work-reqs-sum{flex:1 0 100%;flex-wrap:wrap;gap:4px 8px;white-space:normal}
.side-parked-card .work-task-row{align-items:start;padding:6px 0}
.side-parked-card .work-task-row-main{display:grid;grid-template-columns:18px minmax(0,1fr);gap:4px 8px;height:auto;min-height:var(--compact-h);padding:4px 0;text-align:start}
.side-parked-card .work-task-row-main>:is(b,small,.work-task-row-item){grid-column:2;text-align:start;white-space:normal;overflow-wrap:anywhere;line-height:1.55;min-width:0;max-width:none}
.side-parked-card .work-task-row>.mw-btn{display:inline-flex;min-height:var(--compact-h);padding-inline:4px}
.side-parked-card .work-task-row-key{min-height:var(--compact-h)}

.work-card-source{display:flex;align-items:center;gap:6px;min-width:0;color:var(--muted);font-size:12px;white-space:nowrap}
.work-card-source>svg{flex:none;width:14px;height:14px}
.work-card-source>span{min-width:0;overflow:hidden;text-overflow:ellipsis}
.work-card-quote{margin-top:8px;padding:8px 10px;border-radius:var(--r-row,8px);background:var(--surface-soft);color:var(--ink-soft);line-height:1.6}
.work-card-section{display:flex;flex-direction:column;gap:4px;margin-top:8px}
.work-card-section>h4{margin:0 0 2px;color:var(--faint);font-size:12px;font-weight:400}
.work-card-body:not(:empty){margin-top:8px}
/* 信息 with no event in front: how the place stands. The three counts that name a list open it; 该你 is the stack beside it. */
.work-place-card:empty,.assistant-event-card:not([hidden])~.work-place-card{display:none}
.work-place-counts{display:flex;flex-wrap:wrap;gap:2px 2px;margin:0 -6px}
.work-place-n{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 6px;border:0;border-radius:8px;background:none;color:var(--ink-soft);font:inherit;font-size:12px;white-space:nowrap}
button.work-place-n{cursor:pointer;transition:background-color ${WL_HOVER},color ${WL_HOVER}}
button.work-place-n:hover{background:var(--control-fill,var(--surface-soft));color:var(--ink)}
button.work-place-n:focus-visible{outline:var(--focus-stroke);outline-offset:-1px}
.work-place-n>em{color:var(--ink);font-style:normal;font-weight:600;font-variant-numeric:tabular-nums}
.work-place-n[data-zero]>em{color:var(--muted);font-weight:400}
.work-place-n[data-zero]>.work-dg[data-g="you"]{background:none;border:1.5px solid var(--faint);width:9px;height:9px;margin:0 1px}
.work-card-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0;margin-top:9px}
.work-card-actions>.mw-btn{height:28px;padding:0 12px;font-size:13px}
.work-card-result{display:flex;flex-direction:column;gap:8px}
.work-card-preview{max-height:9.9em;overflow:hidden;white-space:pre-line;overflow-wrap:anywhere}
.work-card-process>summary{padding:0 2px;color:var(--muted);font-size:11px;font-weight:500;cursor:pointer}
.work-card-process[open]>summary{margin-bottom:2px}
.work-card-decisions{display:flex;flex-direction:column;gap:8px}
.work-accept{display:flex;align-items:center;gap:8px;min-width:0;padding:8px 10px;border:1px solid var(--line);border-radius:var(--r-row,8px)}
.work-accept>.work-reqs-sum{flex:1}
/* A task's card is narrow: the three readings take a row of their own and the way in stands under them, so none is cut. */
[data-task-acceptance]>.work-accept{flex-wrap:wrap}
[data-task-acceptance]>.work-accept>.work-reqs-sum{flex:1 0 100%}
.work-reqs{display:flex;flex-direction:column;gap:10px;min-width:0;line-height:1.55}
.work-reqs-version,.work-req-meta>span:last-child{min-width:0;${WL_ELLIPSIS};color:var(--muted);font-size:12px}
.work-reqs-version{margin:0}
.work-reqs-sum{display:flex;gap:12px;margin:0;min-width:0;overflow-x:auto;white-space:nowrap;color:var(--ink-soft);font-size:12px}
.work-reqs-sum>[data-tone=open]{color:var(--amber)}
/* In the column the three readings take a second line where a language needs it: none is cut. */
.work-reqs>.work-reqs-sum{flex-wrap:wrap;gap:8px 14px;overflow:visible;white-space:normal;overflow-wrap:anywhere;padding-top:6px}
.work-reqs>.work-reqs-sum>span:first-child{flex-basis:100%;font-size:15px;color:var(--ink);font-weight:var(--weight-title)}
.work-reqs>.work-reqs-sum>[data-tone]{font-size:13px;color:var(--ink-soft)}
.work-reqs>.work-reqs-sum>[data-tone=ok]{color:var(--ink)}
.work-reqs .work-req:first-child{border-top:0}
.work-req>.work-req-head{gap:10px}
.work-req-head>strong{padding-block:4px}
.work-req-head>[data-mw-state]{margin-top:7px;flex:none}
.work-req>:not(.work-req-head,.work-req-form,.work-req-attached,.work-card-actions){margin-inline-start:24px}
.work-req .work-req-meta{flex-wrap:wrap}
.work-req-meta>.mw-badge{background:none;padding:0;white-space:normal;overflow-wrap:anywhere}
.work-req .work-req-meta>span:last-child{white-space:normal;overflow-wrap:anywhere}
.work-reqs :is(.mw-btn,.work-req-chip){height:auto;min-height:var(--compact-h)}
.work-reqs .mw-btn--icon-only{width:var(--compact-h);height:var(--compact-h);padding:0}
.work-reqs .work-card-actions{margin-top:2px}
.work-reqs .work-card-actions>.mw-btn{height:auto;min-height:var(--compact-h);white-space:normal}
.work-reqs .work-req-history>summary{min-height:var(--compact-h);white-space:normal}
.work-req-history[open] summary{color:var(--ink)}
.work-reqs-list{display:flex;flex-direction:column;gap:8px;min-width:0}
.work-req{display:flex;flex-direction:column;gap:6px;min-width:0;padding:10px 0;border-top:1px solid var(--line)}
.work-req[data-lead]{padding:12px;border:0;border-radius:10px;background:var(--control-fill)}
.work-req-head,.work-req-meta,.work-req-why{display:flex;align-items:center;gap:6px;min-width:0;margin:0}
`)();
const WL_SHEET_2 = /* @__PURE__ */ (() => `.work-req-head,.work-req-why{align-items:flex-start}
.work-req-head>strong,.work-req-why>span{min-width:0;white-space:normal;overflow-wrap:anywhere}
.work-req-head>strong{flex:1;font-size:13px}
.work-req-note,.work-reqs-round{margin:0;color:var(--ink-soft);font-size:12px}
.work-req-note{white-space:normal;overflow-wrap:anywhere}
.work-req-observed{display:block}
.work-req-why{padding:4px 8px;border-radius:var(--r-tag,6px);background:var(--amber-soft);color:var(--ink);font-size:12px}
.work-req-evidence{display:flex;gap:6px;overflow-x:auto}
.work-req-chip{flex:none;display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:1px solid var(--line-strong);border-radius:var(--r-tag,6px);background:var(--surface-soft);font-size:12px;white-space:nowrap}
.work-req-attached{display:flex;flex-direction:column;gap:4px;min-width:0}
.work-req-attached small{color:var(--muted);font-size:12px}
.work-req-attachment{display:flex;align-items:center;gap:6px;min-width:0}
.work-req-attachment>.work-req-chip{flex:0 1 auto;min-width:0;color:inherit;cursor:pointer}
.work-req-attachment>.work-req-chip>span{min-width:0;overflow:hidden;text-overflow:ellipsis}
.work-req-attaching{display:flex;flex-direction:column;gap:6px}
.work-req-history{color:var(--muted);font-size:12px}
.work-req-history>summary{display:inline-flex;align-items:center;gap:5px;min-height:24px;cursor:pointer;list-style:none;white-space:nowrap}
.work-req-history>summary::-webkit-details-marker{display:none}
.work-req-history>ol{margin:4px 0 0;padding:6px 8px;list-style:none;border:1px solid var(--line);border-radius:var(--r-control,8px)}
.work-req-history li{white-space:normal;overflow-wrap:anywhere;line-height:1.6}
@media (max-width:600px){
  .work-req-history>summary{min-height:44px}
  .work-reqs .mw-btn{min-width:var(--compact-h);min-height:var(--compact-h)}
  .work-accept{flex-wrap:wrap}
  .work-accept>.work-reqs-sum{flex:1 0 100%}
}
.work-decision{display:flex;flex-direction:column;min-width:0}
.work-decision+.work-decision{margin-top:10px;padding-top:10px;box-shadow:inset 0 1px 0 color-mix(in srgb,var(--amber) 28%,transparent)}
.work-task-panel-body>.work-decision{margin:0;padding:10px 12px 11px;border-radius:12px;background:var(--amber-soft)}
.work-decision-ask{margin:0;color:var(--ink);font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.work-decision-changes{display:flex;flex-direction:column;gap:3px;margin:7px 0 0;padding:0;list-style:none;color:var(--ink);font-size:13px}
.work-decision-changes>li{display:flex;align-items:flex-start;gap:7px;min-width:0}
.work-decision-changes>li>svg{flex:none;width:12px;height:12px;margin-top:3px;color:var(--amber)}
.work-decision-changes>li>span{min-width:0;overflow-wrap:anywhere}
.work-decision-changes>li b{font-weight:500}
.work-decision-exact{margin:6px 0 0;color:var(--muted);font-size:12px}.work-decision-exact>summary{width:fit-content;min-height:24px;cursor:pointer}.work-decision-exact>p{margin:6px 0 2px}.work-decision-exact>pre{max-height:220px;margin:0;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.6 var(--font-mono)}
.work-decision-why{display:block;margin-top:7px;${WL_ELLIPSIS};color:var(--muted);font-size:12px}
.work-decision-note{width:100%;min-height:44px;margin-top:8px;box-sizing:border-box;padding:6px 8px;border:1px solid var(--line-strong);border-radius:var(--r-control,6px);background:var(--paper);color:var(--ink);font:inherit;font-size:13px;resize:vertical}
.work-decision-note[aria-invalid="true"]{border-color:var(--red)}
.work-place-menu{position:static;display:flex;flex-direction:column;max-height:220px;overflow:auto;border:1px solid var(--line);border-radius:var(--r-row,8px);box-shadow:none}
.work-receive-menu{width:max-content;max-width:100%;min-width:180px;margin-top:6px}
/* The page the platform draws for an event whose owner has none (POLISH-68; scheme B, user 2026-11-21): its name, then two
   columns — what the owner gave and what is asked, then who registered it, how it stands, where it is kept and the tasks done
   for it. One column where its pane is narrow, the owner's part first. */
.work-event-page-slot{height:100%;overflow:auto;container-type:inline-size;background:var(--paper)}
.work-event-page-sheet{display:flex;flex-direction:column;gap:20px;max-width:1120px;margin:0 auto 0 ${columnStart("1120px")};padding:24px 32px 40px;box-sizing:border-box}
.work-event-page-head>h2{display:flex;align-items:center;gap:10px;min-width:0;min-height:28px;margin:0;color:var(--ink);font-size:20px;font-weight:600;line-height:28px}
.work-event-page-head strong{min-width:0;${WL_ELLIPSIS};font-weight:inherit}
.work-event-page-head .work-event-mark{width:24px;height:24px;border-radius:8px}
.work-event-page-head .work-event-mark svg{width:15px;height:15px}
.work-event-page-cols{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(240px,1fr);align-items:start;gap:32px}
.work-event-page-main,.work-event-page-side{display:flex;flex-direction:column;gap:12px;min-width:0}
.work-event-page-owner{display:flex;flex-direction:column;gap:10px;min-width:0;padding:16px;border:1px solid var(--line);border-radius:var(--r-card,12px);background:color-mix(in srgb,var(--popover) 62%,var(--desk));font-size:13px;line-height:1.7}
.work-event-page-owner>[hidden]{display:none}
/* Nothing from the owner beside what it asks: no empty card under the question. */
.work-event-page-owner:not(:has(>:is([data-card-own],[data-card-result],[data-card-nothing]):not([hidden]),>[data-card-body]:not(:empty,[hidden]))){display:none}
.work-card-body[hidden]{display:none}
.work-card-own{display:flex;flex-direction:column;gap:10px;min-width:0}
.work-card-own[hidden]{display:none}
.work-card-own-words{margin:0;color:var(--ink);font-size:13px;line-height:1.6;white-space:pre-line;overflow-wrap:anywhere}
.work-card-own-facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 12px;margin:0;font-size:12px}
.work-card-own-facts>dt{color:var(--muted);white-space:nowrap}
.work-card-own-facts>dd{min-width:0;margin:0;${WL_ELLIPSIS};color:var(--ink-soft)}
.work-event-page-none{margin:0;color:var(--muted)}
.work-event-page-facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:8px 12px;margin:0;font-size:13px}
.work-event-page-facts>dt{color:var(--muted);white-space:nowrap}
.work-event-page-facts>dd{min-width:0;margin:0;${WL_ELLIPSIS};color:var(--ink);font-weight:600}
.work-event-page-facts>dd[data-g="you"]{color:var(--amber)}
.work-event-page-facts>dd[data-g="bad"]{color:var(--red)}
@container (max-width:720px){
  .work-event-page-sheet{padding:16px}
  .work-event-page-cols{grid-template-columns:minmax(0,1fr);gap:20px}
}
@media (prefers-reduced-motion:reduce){${WL_ANIMATED}{animation:none}}
html[data-craft-still] ${WL_ANIMATED}{animation:none}
@media (max-width:760px){
  .work-task-panel{flex:1 1 auto;width:auto;max-height:62vh}
  .work-task-row>.mw-btn{display:none}
}
/* Pressed by a finger: a phone's width, or any window whose pointer is coarse (a phone held sideways, a tablet). Everything on
   the strip and the line is a 44px target there, whatever the width. */
@media (max-width:760px),(pointer:coarse){
  /* The side path's own switch row (「每步先问我」) is a target like any row of the island. */
  label.assistant-item{min-height:44px}
  :is(.work-task-panel-head,.work-card-head,.work-card-part-head,.work-lists-head) .mw-btn.mw-btn--icon-only{width:var(--compact-h);height:var(--compact-h);min-width:var(--compact-h)}
  ${WL_BUTTON_GROUNDS} .mw-btn{min-width:var(--compact-h);min-height:var(--compact-h)}
  .work-card-process>summary{min-height:44px;align-content:center}
}
@media (pointer:coarse){
  .work-event{height:44px;min-width:44px}
}`)();
const WL_SHEET = /* @__PURE__ */ (() => WL_SHEET_0 + WL_SHEET_1 + WL_SHEET_2 + "\n")();
/** The sheet as the page gets it: the notes above are for whoever reads this file. */
export const WORK_LINE_STYLES = /* @__PURE__ */ (() => WL_SHEET.replace(/\/\*[\s\S]*?\*\/\s*/g, "").replace(/\n\s*/g, ""))();

/**
 * Styles for Batch 37-2 mainline switcher (Option A inline create + Decision 66 Personal Space top),
 * organize dialog, Option A reading-flow lightweight item first page, right-sidebar 「这件事的东西」,
 * 「放进事项」 dialog, bottom-helm scope toggle, neutral task item tag, and composer 「在：事项名 ×」 pill.
 * Uses only semantic design tokens (zero literal colours, fonts, or curves).
 */
const ML_HOVER = "var(--dur-hover) var(--ease-quint)";
const ML_ELLIPSIS = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap";

const ML_SHEET_0 = /* @__PURE__ */ (() => `
/* The matters under the current project's row, in the 项目 circle's panel (styles/workbench-frame.ts). */
.ml-dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--accent)}
.ml-dot[data-waiting="true"]{background:var(--amber)}
.ml-dot:is([data-state="missing"],[data-state="denied"]){background:var(--muted)}
.ml-search-wrap{flex:none;position:relative;display:flex;align-items:center}
.ml-search-wrap>svg{position:absolute;left:9px;width:13px;height:13px;color:var(--muted);pointer-events:none;z-index:1}
.ml-search-input{width:100%;height:32px;min-height:32px;padding:0 10px 0 28px;font-size:12px;box-sizing:border-box}
.ml-scroll{flex:1 1 auto;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:4px;padding-right:2px}
/* The line yields room to the editor so its controls stay in sight when the menu opens upward. */
.ml-path,.ml-index{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;overflow-anchor:none}
.ml-load-state{padding:10px 14px;max-height:50%;overflow:auto;font-size:13px;color:var(--muted)}
.ml-index{padding:6px 5px 8px}.ml-index .ml-search-wrap{margin:4px 0 8px}
.ml-foot{flex:none;display:flex;align-items:center;gap:5px;margin:0 8px;padding:8px 0 10px;border-top:1px solid var(--line)}
.ml-foot [data-ml-create-box]{min-width:0;margin-inline-start:auto}
.ml-foot .mw-menu__item{width:auto;min-height:34px;gap:6px;padding-inline:8px;border-radius:8px;font-size:13px;color:var(--muted);white-space:nowrap}
.ml-foot .mw-menu__item:is(:hover,:focus-visible,[aria-expanded=true]){color:var(--ink);background:var(--nav-hover)}
.ml-foot [data-ml-index-open]{min-width:0;color:var(--ink)}
.ml-foot .mw-menu__item>svg{width:15px;height:15px}
.ml-foot [data-project-more]{position:relative;justify-content:center;min-width:32px;margin-inline-start:4px;padding-inline:5px}
.ml-foot [data-project-more]::before{content:"";position:absolute;left:-5px;width:1px;height:14px;background:var(--line)}
.ml-foot [data-project-more]>svg{width:18px;height:18px}
.ml-foot:has(form:not([hidden])){max-height:80%;overflow:auto;align-items:start}
.ml-foot:has(form:not([hidden])) [data-ml-create-box]{flex:1}
.ml-foot:has(form:not([hidden]))>.mw-menu__item,.project-panel-matters:has([data-ml-index]:not([hidden])) [data-ml-index-open]{display:none}
@container project (max-width:455px){
  .ml-foot{margin-inline:3px;gap:1px}
  .ml-foot .mw-menu__item{padding-inline:6px;gap:4px}
  .ml-foot [data-ml-create-open] span{display:none}
  .ml-foot [data-ml-create-open]{justify-content:center;min-width:34px}
  .ml-foot [data-ml-create-open]>svg{width:17px;height:17px}
}
@media(max-width:760px),(pointer:coarse){
  .ml-foot .mw-menu__item,.ml-index :is(.mw-menu__item,.ml-group-head,.ml-item-pick){min-width:44px;min-height:44px}
}
.ml-group{display:flex;flex-direction:column;gap:1px}
.ml-group-head{display:flex;align-items:center;gap:6px;width:100%;min-height:32px;padding:0 6px;border:0;border-radius:7px;background:transparent;color:var(--muted);font:inherit;font-size:12px;cursor:pointer;text-align:left;transition:background-color ${ML_HOVER},color ${ML_HOVER}}
.ml-group-head:hover{background:var(--nav-hover);color:var(--ink)}
.ml-group-head>svg{flex:none;width:12px;height:12px;transition:transform ${ML_HOVER}}
.ml-group-head[aria-expanded="true"]>svg{transform:rotate(90deg)}
.ml-group-name{flex:1 1 auto;min-width:0;${ML_ELLIPSIS};font-weight:500;color:var(--ink-soft)}
.ml-group-count{flex:none;font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
.ml-badge-wait{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:var(--r-tag,6px);background:var(--amber-soft);color:var(--amber);font-size:11px;font-weight:600;font-variant-numeric:tabular-nums}
.ml-group-items{display:flex;flex-direction:column;gap:1px;padding-left:6px}
.ml-group-items[hidden]{display:none}
.ml-item-row{display:flex;align-items:center;gap:4px;border-radius:8px;transition:background-color ${ML_HOVER}}
.ml-item-row:hover,.ml-item-row:focus-within{background:var(--nav-hover)}
.ml-item-row[data-current="true"]{background:var(--nav-active)}
.ml-item-pick{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:9px;min-height:38px;padding:4px 8px;border:0;background:transparent;color:var(--ink);font:inherit;font-size:13px;text-align:left;cursor:pointer}
.ml-item-pick[data-state="missing"],.ml-item-pick[data-state="denied"]{color:var(--muted)}
.ml-item-title{flex:1 1 auto;min-width:0;${ML_ELLIPSIS}}
.ml-item-sub{flex:0 1 auto;max-width:30%;${ML_ELLIPSIS};font-size:12px;color:var(--muted)}
.ml-item-pin{flex:none;width:12px;height:12px;color:var(--accent-strong)}
.ml-item-acts{flex:none;display:inline-flex;align-items:center;gap:2px;padding-right:4px;opacity:0;transition:opacity ${ML_HOVER}}
.ml-item-row:hover .ml-item-acts,.ml-item-row:focus-within .ml-item-acts,.ml-item-row[data-state="missing"] .ml-item-acts,.ml-item-row[data-state="denied"] .ml-item-acts{opacity:1}
@media (hover:none),(pointer:coarse){
  .ml-item-row{flex-wrap:wrap;gap:0}
  .ml-item-pick{flex-basis:160px}
  .ml-item-acts{opacity:1;margin-left:auto}
}
.ml-icon-btn{display:inline-grid;place-items:center;width:var(--compact-h);height:var(--compact-h);padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);cursor:pointer;transition:background-color ${ML_HOVER},color ${ML_HOVER}}
.ml-icon-btn:hover{background:var(--control-fill);color:var(--ink)}
.ml-icon-btn>svg{width:13px;height:13px}
/* The entry becomes a single writing surface. Name and close above, type and submit below. */
.ml-create-form.mw-input-group{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:5px 6px;margin:4px 6px;padding:4px 7px 7px;border-radius:var(--r-card)}
.ml-create-form .mw-input{grid-column:1/3;padding-inline:4px;min-height:32px;font-size:15px;box-sizing:border-box}
.ml-create-form .ml-icon-btn{justify-self:end;margin-inline-end:-3px}
.ml-create-form .mw-toggle-group{justify-self:start;min-width:0;max-width:100%;box-sizing:border-box;flex-wrap:wrap;padding:3px;gap:2px;border-radius:var(--r-control)}
.ml-create-form .mw-toggle{min-width:40px;max-width:100%;padding:3px 5px;white-space:normal;overflow-wrap:anywhere;line-height:1.35}
.ml-create-form .mw-btn{grid-column:2/4;justify-self:end;gap:0;padding-inline:9px}
.ml-create-form [data-ml-create-notice]{grid-column:1/-1;min-width:0;overflow-wrap:anywhere;color:var(--ink);font-size:13px;line-height:1.5}
.ml-create-form .mw-btn.mw-btn--primary .mw-btn__key{margin-inline-start:4px;min-height:0;padding:0;border:0;background:none;color:inherit;font-size:13px}
.ml-create-form:has([data-ml-create-types][hidden]){padding-block:5px}
.ml-create-form:has([data-ml-create-types][hidden]) .mw-input{grid-column:1}
.ml-create-form:has([data-ml-create-types][hidden]) .mw-btn{grid-column:3}
@media (max-width:760px),(pointer:coarse){
  .ml-create-form .mw-input{min-height:44px;font-size:16px}
  .ml-create-form :is(.ml-icon-btn,.mw-toggle,.mw-btn){min-width:44px;min-height:44px}
  .ml-create-form .mw-btn__key{display:none}
}
.ml-create-input{flex:1 1 auto;min-width:0;height:32px;min-height:32px;padding:0 10px;font-size:12px;box-sizing:border-box}
body.immersive-workbench .ml-hold-dialog .mw-btn--secondary:not(:disabled){background:var(--control-fill);border-color:var(--line)}
body.immersive-workbench .ml-hold-dialog .mw-btn--secondary:hover:not(:disabled){background:var(--nav-hover);border-color:var(--line-strong)}
.ml-no-match{margin:8px;font-size:12px;color:var(--muted)}

/* The block already supplies the right column's horizontal insets. */
.side-item-contents{display:flex;flex-direction:column;height:100%}
.side-ic-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-block:8px 12px;border-bottom:1px solid var(--line)}
.side-ic-head strong{min-width:0;font-size:15px;font-weight:600;line-height:1.6;color:var(--ink);overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.side-ic-body{flex:1 1 auto;min-height:0;overflow:auto;padding-block:10px;display:flex;flex-direction:column;gap:12px}
.side-ic-group{display:flex;flex-direction:column;gap:4px}
.side-ic-group-title{margin:0 0 2px;font-size:12px;font-weight:500;color:var(--muted)}
.side-ic-body>[data-ic-add]{align-self:flex-start;white-space:normal;max-width:100%}
.side-ic-row{display:flex;align-items:flex-start;gap:6px;padding:8px 0;border-radius:9px;transition:background-color ${ML_HOVER}}
.side-ic-row:hover{background:var(--desk)}
.side-ic-row[data-state="missing"],.side-ic-row[data-state="denied"]{background:var(--desk);border:1px dashed var(--line);color:var(--muted)}
.side-ic-open{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.side-ic-open strong{font-size:13px;font-weight:500;line-height:1.6;overflow-wrap:anywhere}
.side-ic-open small{font-size:11px;color:var(--muted);${ML_ELLIPSIS}}
`)();
const ML_SHEET_1 = /* @__PURE__ */ (() => `.side-ic-acts{flex:none;display:inline-flex;align-items:center;gap:2px}
.side-ic-acts .ml-icon-btn{width:var(--compact-h);height:var(--compact-h)}
.side-ic-empty{margin:8px 0 0;font-size:13px;line-height:1.55;color:var(--muted)}

/* 「放进事项」 picker dialog */
dialog.mw-dialog.ml-hold-dialog{width:min(440px,calc(100vw - 32px));padding:0;border:0;border-radius:16px;background:var(--paper);color:var(--ink);box-shadow:var(--lift-3)}
dialog.mw-dialog.ml-hold-dialog::backdrop{background:var(--scrim)}
.ml-hold-shell{display:flex;flex-direction:column;gap:12px;padding:18px 20px}
.ml-hold-shell h2{margin:0;font-size:15px;font-weight:600}
.ml-hold-shell p{margin:0;font-size:12px;color:var(--muted)}
.ml-hold-list{display:flex;flex-direction:column;gap:6px;max-height:260px;overflow:auto}
.ml-hold-choice{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:9px;border:1px solid var(--line);cursor:pointer;font-size:13px}
.ml-hold-choice:hover{background:var(--desk)}
.ml-hold-create{display:flex;gap:6px;padding-top:8px;border-top:1px solid var(--line)}
.ml-branch{margin:0 0 5px 9px;padding-left:9px;border-left:1px solid var(--line);min-width:0}
.ml-branch p{color:var(--muted);font-size:13px;line-height:1.6;margin:6px 0}
.ml-branch-row,.ml-pick-folder,.ml-branch-row>button:first-child{display:flex;align-items:center;gap:7px;min-width:0}
.ml-branch-row>button:first-child,.ml-pick-folder{min-height:40px;padding:0 5px;border:0;border-radius:8px;background:none;color:var(--ink);font:inherit;font-size:13px;cursor:pointer}
.ml-branch-row>button:first-child{flex:1}.ml-pick-folder{flex:none;font-weight:500}
.ml-pick-folder:hover,.ml-branch-row:hover{background:var(--nav-hover)}
.ml-branch-row svg,.ml-pick-folder svg{width:15px;height:15px;color:var(--muted);flex:none}
.ml-branch-row span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ml-pick-folder svg:last-child{margin-left:auto}
.ml-pick-folder[aria-expanded=true] svg:last-child,.ml-branch-row>[aria-expanded=true] svg:first-child{transform:rotate(90deg)}
@media (pointer:coarse){.ml-pick-folder,.ml-branch-row button{min-height:44px}}
.ml-hold-foot{display:flex;justify-content:flex-end;gap:8px}

/* Bottom helm 13th edition additions: list header scope toggle, neutral task item tag, composer 「在：事项名 ×」 pill */
.work-lists-head-right{display:inline-flex;align-items:center;gap:6px}
.work-lists-scope{display:inline-flex;gap:2px}
.work-lists-scope[hidden]{display:none}
.work-lists-scope>button{min-height:26px;padding:0 8px;font:inherit;font-size:11px;cursor:pointer;transition:color ${ML_HOVER}}
.work-task-row-item{flex:none;max-width:110px;${ML_ELLIPSIS};padding:1px 6px;border-radius:var(--r-tag,6px);background:var(--control-fill);color:var(--muted);font-size:11px;font-weight:400}
.work-item-pill{display:inline-flex;align-items:center;gap:4px;box-sizing:border-box;min-width:0;max-width:min(280px,60%);height:var(--context-h);padding:0 4px 0 12px;outline:1px dashed var(--line-strong);outline-offset:-1px;border-radius:99px;background:var(--paper);color:var(--muted);font-size:12px;font-weight:500;white-space:nowrap;flex:0 1 auto}
.work-item-pill[hidden]{display:none}
.work-item-pill-label{min-width:0;${ML_ELLIPSIS}}
.work-item-pill>button{flex:none;display:inline-grid;place-items:center;width:24px;height:24px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--muted);cursor:pointer;transition:background-color ${ML_HOVER},color ${ML_HOVER}}
@media (max-width:600px),(pointer:coarse){.work-item-pill{padding-right:0}.work-item-pill>button{width:44px;height:44px}}
.work-item-pill>button:hover{background:var(--nav-hover);color:var(--ink)}
.work-item-pill>button>svg{width:11px;height:11px}

/* Mobile 390px bottom sheet & >=44px touch targets (MLN-19, touch-targets) */
@media (max-width:760px),(pointer:coarse){
  .ml-icon-btn{width:var(--compact-h);height:var(--compact-h)}
  .ml-item-acts{opacity:1}
}
@media (max-width:760px){
}
@media (max-width:540px){
}
@media (prefers-reduced-motion:reduce){
  .ml-group-head>svg,.ml-item-row,.ml-icon-btn{transition:none!important}
}`)();
const ML_SHEET = /* @__PURE__ */ (() => ML_SHEET_0 + ML_SHEET_1 + "\n")();
export const MAINLINE_WORKBENCH_STYLES = /* @__PURE__ */ (() => ML_SHEET.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\n\s*/g, ""))();
