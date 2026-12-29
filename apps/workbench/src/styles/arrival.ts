import { FIELD_FOCUS } from "@molis-ai/molis-work-design-system";
import { MATTERS_STOP_STYLES } from "./matters.js";
import { columnStart } from "./page-column.js";
import { SETUP_PART_STYLES } from "./setup-parts.js";
/** The parts of the onboarding round, for its page and the component board (`onboarding-parts.ts`). */
export const ONBOARDING_PART_STYLES = String.raw`
  .ob-mini { width: min(340px, 100%); padding: 12px 12px 0; border-radius: 14px; background: var(--desk); box-shadow: var(--lift-1); }
  .ob-mini-surface { padding: 16px 16px 4px; border-radius: 10px; background: var(--paper); box-shadow: var(--sheet-shadow); }
  .ob-mini-title { display: block; width: 74px; height: 7px; margin-bottom: 12px; border-radius: 4px; background: var(--ink); opacity: .72; }
  .ob-mini-row { display: flex; align-items: center; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--line); }
  html[data-density="compact"] .ob-mini-row { padding: 8px 0; }
  .ob-mini-row:last-child { border-bottom: 0; }
  .ob-mini-row i { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 6px; background: var(--rail); color: var(--ink-soft); }
  .ob-mini-row i svg { width: 12px; height: 12px; }
  .ob-mini-row span { flex: 1; display: grid; gap: 4px; }
  .ob-mini-row b { display: block; height: 6px; border-radius: 3px; background: var(--ink); opacity: .5; }
  .ob-mini-row s { display: block; height: 4px; border-radius: 2px; background: var(--line-strong); }
  .ob-mini-bar { display: flex; align-items: center; gap: 8px; height: 44px; }
  .ob-mini-dock { display: flex; gap: 4px; }
  .ob-mini-dock i { width: 14px; height: 14px; border-radius: 4px; background: var(--line-strong); }
  .ob-mini-dock i.is-on { background: var(--paper); box-shadow: var(--lift-1); }
  .ob-mini-composer { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; height: 22px; padding: 0 8px; border-radius: 8px; background: var(--paper); box-shadow: var(--lift-1); }
  .ob-mini-composer i { width: 6px; height: 6px; border-radius: 50%; background: var(--line-strong); }
  .ob-mini-composer em { flex: 1; height: 4px; border-radius: 2px; background: var(--line); }
  .ob-mini-avatar { width: 16px; height: 16px; border-radius: 50%; background: var(--accent); }
  .ob-spoken { display: grid; gap: 14px; min-width: 0; }
  .ob-who { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 13px; }
  .ob-who svg { box-sizing: border-box; width: 26px; height: 26px; padding: 6px; border-radius: 50%; background: var(--rail); color: var(--ink); }
  .ob-spoken > h1 { font-size: 30px; font-weight: var(--weight-title, 600); letter-spacing: -.028em; line-height: 1.32; text-wrap: pretty; overflow-wrap: anywhere; outline: none; }
  .ob-spoken > .ob-sub { max-width: 40em; color: var(--muted); font-size: 15px; line-height: 1.6; }
  .ob-said { display: grid; justify-items: end; gap: 8px; }
  .ob-said p { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; max-width: 82%; padding: 8px 14px; border-radius: 14px; background: var(--rail); font-size: 13px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
  .ob-picks { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 4px; }
  .ob-pick { min-width: 150px; min-height: 52px; padding: 0 16px; border-radius: var(--r-card, 12px); justify-content: space-between; font-size: 15px; text-decoration: none; }
  .ob-pick:not([aria-pressed="true"], [aria-current="true"]) { background: var(--paper); box-shadow: 0 0 0 1px var(--line), var(--lift-1); }
  .ob-pick .mw-choice__label { white-space: normal; text-align: start; }
  .ob-pick.is-small { min-width: 0; min-height: 44px; font-size: 13px; }
  .ob-pick .mw-choice__label svg { width: 18px; height: 18px; }
  .ob-pick .mw-choice__check, .ob-pick .mw-choice__check svg { width: 16px; height: 16px; }
  .ob-pick.is-start .mw-choice__check { display: none; }
  .ob-grow { flex: 1; }
  .ob-compose { display: grid; gap: 8px; padding: 14px 14px 12px 18px; border-radius: 18px; background: var(--paper); box-shadow: 0 0 0 1px var(--line), var(--lift-1); }
  .ob-compose { transition: box-shadow var(--dur-move) var(--ease-quint); }
  .ob-compose:has(textarea:focus) { box-shadow: 0 0 0 1px var(--line-strong), var(--lift-2, var(--lift-1)); }
  .ob-compose[data-dropping] { outline: 2px dashed var(--accent); outline-offset: 2px; }
  .ob-compose textarea { width: 100%; min-height: 72px; max-height: 32vh; padding: 0; border: 0; background: none; color: var(--ink); font: inherit; font-size: 16px; line-height: 1.6; resize: none; }
  /* The keyboard's place is a thin neutral line a step away from the control. A writing field says it with its own card's edge. */
  body.immersive-workbench.arrival-page[data-onboarding-mode] .arrival :is(button, a, summary, input, .ob-token):focus-visible { outline: 1.5px solid color-mix(in srgb, var(--ink) 62%, transparent); outline-offset: 2px; box-shadow: none; }
  body.immersive-workbench.arrival-page[data-onboarding-mode] .arrival .ob-pick:not([aria-pressed="true"], [aria-current="true"]):focus-visible, body.immersive-workbench.arrival-page[data-onboarding-mode] .arrival .ob-pack:focus-visible { box-shadow: 0 0 0 1px var(--line), var(--lift-1); }
  body.immersive-workbench.arrival-page .ob-compose textarea:focus-visible { outline: none; box-shadow: none; }
  .ob-compose textarea::placeholder { color: var(--faint); }
  .ob-compose__foot { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .ob-compose__foot .ob-continue { flex: none; }
  .ob-brought { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
  .ob-chip { max-width: 100%; min-height: 26px; gap: 6px; white-space: nowrap; }
  .ob-chip > svg { width: 13px; height: 13px; flex: none; }
  .ob-chip > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .ob-chip > button { display: grid; place-items: center; width: 18px; height: 18px; margin-right: -4px; padding: 0; border: 0; border-radius: 6px; background: none; color: var(--muted); cursor: pointer; }
  .ob-chip > button:hover { background: var(--nav-press); color: var(--ink); }
  .ob-chip > button svg { width: 11px; height: 11px; }
  .ob-chip.is-gone { opacity: .5; text-decoration: line-through; }
  .ob-chip.is-new { background: var(--accent-soft); color: var(--accent-strong); }
  .ob-token { display: inline; min-width: 0; padding: 0 1px; border: 0; border-bottom: 1.5px solid color-mix(in srgb, var(--accent) 45%, transparent); border-radius: 2px; background: none; color: inherit; font: inherit; text-align: start; overflow-wrap: anywhere; cursor: pointer; }
  .ob-token:hover { border-color: var(--accent); background: var(--accent-soft); }
  .ob-token.is-editable { cursor: text; white-space: pre-wrap; } [inert] .ob-token { border-color: transparent; }
  .ob-page-text { display: grid; gap: 8px; padding: 14px 16px; border-radius: var(--r-card, 12px); background: var(--surface-soft); }
  .ob-page-text > .mw-btn { justify-self: start; }
  .ob-count { display: grid; gap: 8px; justify-items: start; max-width: 420px; }
  .ob-count .mw-progress { width: 100%; }
  .ob-side { display: grid; gap: 12px; min-width: 0; }
  .ob-side > h2 { color: var(--muted); font-size: 13px; font-weight: var(--weight-control, 500); }
  .ob-packs { display: grid; gap: 10px; }
  .ob-packs > .mw-btn { min-height: 44px; border-radius: var(--r-card, 12px); }
  .ob-pack { display: grid; grid-template-columns: 38px minmax(0, 1fr) 16px; align-items: center; gap: 14px; min-height: 68px; padding: 12px 16px; border: 0; border-radius: 14px; background: var(--paper); color: var(--ink); box-shadow: 0 0 0 1px var(--line), var(--lift-1); font: inherit; text-align: start; cursor: pointer; }
  .ob-pack:hover { background: var(--surface-soft); }
  .ob-pack > svg { width: 16px; height: 16px; color: var(--faint); }
  .ob-pack__mark { display: grid; place-items: center; width: 38px; height: 38px; border-radius: 11px; background: var(--accent-soft); color: var(--accent-strong); }
  .ob-pack__mark svg { width: 18px; height: 18px; }
  .ob-pack strong { display: block; font-size: 15px; font-weight: var(--weight-title, 600); line-height: 20px; }
  .ob-pack small { display: block; color: var(--muted); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
  .ob-folder { width: min(420px, 100%); padding: 18px 20px; border-radius: 16px; background: var(--paper); box-shadow: 0 0 0 1px var(--line), var(--lift-1); }
  .ob-folder h2 { display: flex; align-items: center; gap: 10px; padding-bottom: 10px; font-size: 15px; font-weight: var(--weight-title, 600); }
  .ob-folder h2 > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ob-folder small { color: var(--muted); font-size: 12px; font-weight: var(--weight-body, 400); }
  .ob-folder li { display: flex; align-items: center; gap: 12px; min-height: 40px; border-top: 1px solid var(--line); font-size: 13px; }
  .ob-folder li > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .ob-folder li.is-off { color: var(--faint); }
  .ob-folder :is(h2, li) svg { width: 16px; height: 16px; flex: none; color: var(--muted); }
  .ob-folder h2 svg { color: var(--accent); }
  .ob-folder > p { margin-top: 10px; }
  .ob-files .mw-file-list { max-height: 40vh; overflow: auto; }
  .ob-model-card { display: grid; justify-items: start; gap: 8px; width: min(380px, 100%); padding: 26px; border-radius: 16px; background: var(--paper); box-shadow: 0 0 0 1px var(--line), var(--lift-1); }
  .ob-model-card svg { width: 28px; height: 28px; color: var(--accent); }
  .ob-model-card strong { font-size: 20px; font-weight: var(--weight-title, 600); overflow-wrap: anywhere; }
  .ob-model-card p { color: var(--muted); font-size: 13px; line-height: 1.6; }
  .ob-questions { display: grid; gap: 22px; }
  .ob-questions h2 { margin-bottom: 10px; font-size: 15px; font-weight: var(--weight-title, 600); }
  .ob-own { max-width: 360px; min-height: 44px; margin-top: 10px; padding-inline: 14px; border-radius: var(--r-card, 12px); }
  body.immersive-workbench.arrival-page[data-onboarding-mode] .arrival .ob-own:is(:focus, :focus-visible) { border-color: var(--line-strong); outline: none; box-shadow: var(--lift-1); }
  .ob-reply { font-size: 15px; line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; }
  .ob-spoken > h1 > .mw-spinner { margin-left: 10px; vertical-align: middle; }
  .ob-plan { padding: 16px 20px; border-radius: 16px; background: var(--paper); box-shadow: 0 0 0 1px var(--line), var(--lift-1); font-size: 15px; line-height: 1.95; overflow-wrap: anywhere; }
  .ob-plan p + p { margin-top: 2px; }
  .ob-plan .ob-chip { vertical-align: middle; }
  .ob-plan b { font-weight: var(--weight-title, 600); }
  .ob-plan .ob-quiet { line-height: 1.7; }
  .ob-ticks { display: flex; flex-wrap: wrap; gap: 8px 18px; color: var(--muted); font-size: 13px; }
  .ob-ticks li { display: inline-flex; align-items: center; gap: 6px; }
  .ob-ticks i { display: grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; }
  .ob-ticks [data-state="waiting"] i { box-shadow: inset 0 0 0 1.5px var(--line-strong); }
  .ob-ticks svg { width: 16px; height: 16px; }
  .ob-ticks [data-state="done"] { color: var(--ink); } .ob-ticks [data-state="done"] svg { color: var(--green); } .ob-ticks [data-state="failed"] svg { color: var(--red); }
  .ob-compare { display: grid; gap: 18px; }
  .ob-compare h3 { margin-bottom: 8px; color: var(--muted); font-size: 12px; font-weight: var(--weight-control, 500); }
  .ob-layer[popover] { position: fixed; inset: auto; width: 320px; max-width: calc(100vw - 32px); max-height: min(60vh, 460px); margin: 0; padding: 6px; overflow-y: auto; } .ob-layer.is-wide[popover] { width: 400px; }
  .ob-layer__row { display: grid; grid-template-columns: 18px minmax(0, 1fr); align-items: start; gap: 10px; width: 100%; height: auto; min-height: 36px; padding: 8px 10px; text-align: start; white-space: normal; }
  .ob-layer__row > svg, .ob-layer__check svg { width: 15px; height: 15px; margin-top: 2px; }
  .ob-layer__check { display: grid; place-items: center; width: 16px; height: 16px; margin-top: 2px; border-radius: 5px; box-shadow: inset 0 0 0 1.5px var(--line-strong); }
  .ob-layer__row[aria-checked="true"] .ob-layer__check { background: var(--action); color: var(--action-ink); box-shadow: none; }
  .ob-layer__check svg { width: 11px; height: 11px; margin: 0; color: inherit; }
  .ob-layer small { display: block; white-space: pre-line; color: var(--muted); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
  .ob-layer__text { padding: 8px 10px; font-size: 13px; overflow-wrap: anywhere; } .ob-layer__text strong { font-weight: var(--weight-control, 500); }
  .mw-steps li.is-skipped > span { width: 7px; }
  /* The workbench in miniature fills in as things are set up. */
  .ob-mini { position: relative; } .onboard .ob-mini { width: min(420px, 100%); }
  .ob-mini :is(.ob-mini-tabs, .ob-mini-row, .ob-mini-roles, .ob-mini-composer) { transition: opacity var(--dur-arrive, 420ms) var(--ease-quint); } .ob-mini .is-dim { opacity: .28; }
  .ob-mini-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; } .ob-mini-tabs span { max-width: 100%; padding: 2px 8px; border-radius: 7px; background: var(--rail); font-size: 11px; line-height: 18px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ob-mini-tabs b { width: 32px; height: 6px; border-radius: 3px; background: var(--line-strong); } .ob-mini-tabs b:first-child { width: 62px; background: var(--ink); opacity: .55; }
  .ob-mini-name { display: block; margin-bottom: 6px; font-size: 17px; font-weight: var(--weight-title, 600); letter-spacing: -.015em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ob-mini-roles { display: flex; flex-wrap: wrap; gap: 6px 12px; padding: 12px 0; color: var(--muted); font-size: 12px; } .ob-mini-roles span { display: inline-flex; align-items: center; gap: 5px; } .ob-mini-roles svg { width: 13px; height: 13px; }
  .ob-mini-composer small { min-width: 0; overflow: hidden; color: var(--muted); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
  .ob-mini-done { position: absolute; right: -10px; top: -10px; display: grid; place-items: center; width: 34px; height: 34px; border-radius: 50%; background: var(--action); color: var(--action-ink); box-shadow: var(--lift-1); } .ob-mini-done svg { width: 18px; height: 18px; }
`;

const CHOOSER_WIDTH = "960px";

/**
 * Arrival: the three screens a person passes through on the way in — the project chooser, the opening and Welcome
 * questions, and the new-project journey — drawn in one frame (specs/archive/project-arrival-flow). The titlebar, the stage and
 * the bottom bar never move; a screen changes what is inside them. Controls and parts are the `mw-*` components; this
 * sheet only lays them out. Tokens only: gradients are the new person's opening and the Welcome questions (the
 * onboarding's ambient light) and the goal card's warm light.
 */
export const ARRIVAL_STYLES = String.raw`
  :root { --arrival-titlebar-h: 44px; }
  body.arrival-page { --dock-min: 76px; --dock-h: var(--dock-min); --frame-gap: 10px; --side-top: var(--arrival-titlebar-h); --side-bottom: var(--dock-h); }
  html:has(> body.arrival-page), body.arrival-page { height: 100dvh; max-height: 100dvh; overflow: hidden; overscroll-behavior: none; background: var(--desk); }
  body.arrival-page { margin: 0; caret-color: var(--ink); color: var(--ink); }
  body.arrival-page ::selection { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--ink); }
  .icon-sprite { position: absolute; width: 0; height: 0; overflow: hidden; pointer-events: none; }
  .arrival { position: relative; height: 100dvh; display: grid; grid-template-rows: var(--arrival-titlebar-h) minmax(0, 1fr) minmax(var(--dock-min, 76px), auto); background: var(--desk); color: var(--ink); }
  :where(.arrival) :is(h1, h2, p) { margin: 0; }
  :where(.arrival) :is(ol, ul) { margin: 0; padding: 0; list-style: none; }
  .arrival :focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, 1px); }
  /* A heading focused by the program (a new screen) is not a control; it shows no ring. */
  body.immersive-workbench.arrival-page .arrival [tabindex="-1"]:focus-visible { outline: none; }
  .arrival-titlebar { grid-row: 1; position: relative; display: flex; align-items: center; gap: 14px; min-width: 0; padding: 0 12px 0 20px; }
  html[data-native-desktop="true"] body.arrival-page { --arrival-titlebar-h: var(--window-titlebar-height); }
  html[data-native-desktop="true"] body.arrival-page .arrival-titlebar { padding-left: var(--desktop-window-safe-inline-start, 88px); }
  .arrival-stage { grid-row: 2; position: relative; min-width: 0; min-height: 0; overflow: hidden; }
  .arrival .arrival-bar { grid-row: 3; }
  /* The right column stands between the titlebar and the bar, and the stage gives way to it; a phone has it over the stage's foot. */
  body.arrival-page[data-side-open="true"] .arrival-stage { margin-right: calc(var(--side-panel-width, 320px) + var(--frame-gap)); }
  @media (max-width: 760px) { body.arrival-page { --side-sheet-h: min(52dvh, 420px); --side-top: auto; } body.arrival-page[data-side-open="true"] .arrival-stage { margin-right: 0; } }
  .stage-single { height: 100%; padding: 0 var(--sheet-inset, 14px); }
  .stage-single > .stage-sheet { height: 100%; }
  @media (max-width: 760px), (pointer: coarse) {
    .arrival[data-screen="unavailable"] .mw-btn { min-width: 44px; min-height: 44px; }
  }
  .stage-sheet { position: relative; min-width: 0; min-height: 0; overflow: auto; border-radius: var(--r-sheet, 14px); background: var(--paper); box-shadow: var(--sheet-shadow); }
  /* A sheet or pane that scrolls takes the keyboard's focus when it has nothing to focus inside; its ring sits inside, where the stage's edge cannot cut it. */
  body.arrival-page .stage-sheet[tabindex="0"]:focus-visible { outline-offset: -2px; }

  /* Titlebar */
  .arrival-brand { display: inline-flex; align-items: center; gap: 8px; color: var(--ink); }
  .arrival-space { display: flex; align-items: center; gap: 13px; min-width: 0; max-width: min(42vw, 26em); color: var(--ink-soft); font-size: 14px; font-weight: 450; }
  .arrival-space > [aria-hidden] { font-size: 16px; font-weight: 350; opacity: .45; }
  .arrival-space > [data-current-space] { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  @media (max-width: 760px) {
    .arrival-space > [aria-hidden] { display: none; }
    .arrival-titlebar:has(.arrival-space) { gap: 10px; }
  }
  .arrival-brand > svg { width: 20px; height: 20px; stroke-width: 1.6; }
  .arrival-spacer { flex: 1; min-width: 0; }
  .arrival-tools { display: flex; align-items: center; gap: 2px; min-width: 0; }
  /* One row with the right side's tabs at its end (07-S1): the strip is a flex row of its own. The tools have words, so they
     keep a compact group's 4px (DESIGN「Peers are one height, one line, one gap」); 2px is only for icon buttons. */
  .arrival-global { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
  .arrival-tools .mw-btn { color: var(--ink-soft); }
  .arrival-tools .mw-btn:hover:not(:disabled) { color: var(--ink); }
  .arrival[data-screen="opening"] .arrival-tools { visibility: hidden; }
  /* The way on arrives a moment after the name has been typed (any key or click ends the typing at once, and a still page has it already). */
  .arrival[data-screen="opening"] .arrival-bar .bar-end { opacity: 0; visibility: hidden; transform: translateY(8px); }
  .arrival[data-screen="opening"]:has(.opening.is-ready) .arrival-bar .bar-end { opacity: 1; visibility: visible; transform: none; transition: opacity var(--dur-arrive, 420ms) var(--ease-quint), transform var(--dur-arrive, 420ms) var(--ease-quint); }
  .arrival[data-screen="welcome"] .arrival-global { display: none; }

  /* ───────── The bar: three blocks whose contents change, level with the input's foot ───────── */
  .arrival-bar { position: relative; z-index: 30; display: grid; grid-template-columns: minmax(150px, 1fr) minmax(200px, 680px) minmax(max-content, 1fr); align-items: end; gap: 24px; min-width: 0; padding: 10px var(--sheet-inset, 14px); }
  .arrival-bar :is(.bar-start, .bar-end) { display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 56px; }
  /* Match the project dock. Empty gutters pass through to the names behind it. */
  .arrival-bar[data-bar="chooser"] { pointer-events: none; }
  .arrival-bar[data-bar="chooser"] :is(.mw-bar-circles, .bar-center, .mw-bar-tools) { pointer-events: auto; }
  .arrival-bar .bar-start { grid-column: 1; }
  .arrival-bar .bar-center { grid-column: 2; position: relative; min-width: 0; }
  .arrival-bar .bar-end { grid-column: 3; justify-content: flex-end; }
  .arrival-bar :is(.bar-start, .bar-center, .bar-end):empty { visibility: hidden; }
  /* Only the project list's bar has the Assistant to keep room for. The journey's centre is a status: it gives way to the way back and the buttons (a longer language, a narrower window), and the steps go first. */
  @media (min-width: 601px) {
    html body.immersive-workbench.arrival-page .arrival-bar:not([data-bar="chooser"]) { grid-template-columns: auto minmax(0, 1fr) auto; }
  }
  .arrival-bar .mw-btn--lg { min-height: 38px; padding-inline: 16px; border-radius: var(--r-control, 8px); }
  .arrival-bar .mw-btn--ghost.arrival-back { padding-inline: 12px 14px; color: var(--ink-soft); }
  .arrival-bar .mw-btn--ghost.arrival-back:hover:not(:disabled) { color: var(--ink); }
  .arrival-bar .bar-end .mw-btn--lg[hidden] { display: none; }

  /* ───────── The project list: one plain ground, the names set like a film's credits (docs/design/whole-product, 项目入口) ─────────
     Its frame is the workbench's: the same strip, the same ground, the bar over the foot of the stage, so going in moves none of them. */
  html:has(> body.arrival-page[data-arrival="chooser"]), body.arrival-page[data-arrival="chooser"], .arrival[data-screen="chooser"] { background: var(--paper); }
  body.arrival-page[data-arrival="chooser"] { --arrival-titlebar-h: 52px; --page: var(--paper); --credits-foot: 88px; }
  .arrival[data-screen="chooser"] > .arrival-stage { grid-row: 2 / -1; }
  .arrival[data-screen="chooser"] .arrival-tools { gap: 8px; }
  /* The names at the left, the line of matters of the one shown at the right, nothing drawn between them. */
  .chooser { height: 100%; display: grid; grid-template: minmax(0, 1fr) auto / minmax(0, 1.15fr) minmax(0, 1fr); column-gap: 64px; width: min(${CHOOSER_WIDTH}, 100% - 44px); margin: 0 auto; padding-bottom: max(var(--credits-foot), var(--dock-h, 0px)); }
  @media (min-width: 761px) {
    .chooser { margin-inline-start: ${columnStart(CHOOSER_WIDTH, "22px", "50vw")}; }
  }
  .credits, .credits-line { min-width: 0; overflow: auto; overscroll-behavior: contain; }
  @media not (forced-colors: active) { .credits, .credits-line { scrollbar-width: none; } }
  .credits { min-height: 0; display: flex; flex-direction: column; }
  .credits > :first-child { margin-top: auto; }
  .credits > :last-child { margin-bottom: auto; }
  .credits[data-overflow-fade][data-more] { --mw-fd: to bottom; }
  /* When, small, at the left of the gutter; the name at its right. The one shown is in full ink, the rest fall back the further they stand from it. */
  .credit {
    flex: none; display: grid; grid-template-columns: 118px minmax(0, 1fr); column-gap: 28px; align-items: baseline; padding: 9px 0; border-radius: var(--r-row, 10px);
    color: color-mix(in srgb, var(--ink) calc(66% - var(--d, 0) * 6%), var(--paper)); text-decoration: none; transition: color var(--dur-arrive) var(--ease-quint);
    &[aria-current] { color: var(--ink); .credit-when { color: var(--ink-soft); } .credit-tail > .mw-kbd { opacity: .45; } :is(.credit-letter, .credit-tail) { transform: translateX(calc(var(--i, 0) * .07em)); } }
  }
  .credit-when { justify-self: end; text-align: end; font-size: 13px; letter-spacing: .03em; color: var(--muted); transition: color var(--dur-arrive) var(--ease-quint); }
  .credit-name { min-width: 0; font-size: 24px; font-weight: 460; line-height: 1.35; overflow-wrap: anywhere; }
  .credit-word { display: inline-block; }
  .credit-letter, .credit-tail { display: inline-block; font-style: normal; transition: transform 640ms var(--ease-quint); }
  .credit-tail { white-space: nowrap; }
  .credit-count { margin-left: 10px; vertical-align: .7em; font-size: 12px; font-weight: var(--weight-title, 600); line-height: 1; font-variant-numeric: tabular-nums; color: var(--amber); }
  .credit-count[hidden], .credit-running[hidden] { display: none; }
  .credit-running { margin-inline-start: 11px; }
  .credit-tail > .mw-kbd { min-height: 0; margin-left: 12px; padding: 2px 5px; border-radius: 5px; background: none; color: inherit; font-size: 12px; font-weight: 400; line-height: 1.2; vertical-align: .28em; opacity: 0; transition: opacity var(--dur-arrive) var(--ease-quint); }
  /* The same line as the matters page, looked at from here. Its place is fixed: what was done last stands first and the one before the person
     right under it, whichever name is shown. In a low window it moves within its own place. */
  .credits-line { align-self: center; max-width: 428px; height: 326px; max-height: 100%; margin: 0 -14px; padding: 0 14px; transition: opacity var(--dur-move) var(--ease-quint), visibility var(--dur-move); }
  .credits-line:has(> .credits-say) { height: auto; }
  .chooser .credits-say { max-width: 24em; margin: 0; font-size: 15px; line-height: 1.7; color: var(--ink-soft); overflow-wrap: anywhere; text-wrap: pretty; .mw-btn { margin-left: 6px; vertical-align: baseline; } }
  .credits-aside { margin: 8px 0 0 26px; font-size: 12px; line-height: 1.6; color: var(--muted); }
  .credits-reading .mw-skeleton { display: block; width: 190px; height: 10px; }
  ${MATTERS_STOP_STYLES}
  .credits-line .mt-stop { grid-template-columns: 26px minmax(0, 1fr);
    &[data-stop="none"] { height: 38px; &::before, &::after, & + .mt-stop::before { content: none; } }
    &[data-stop="done"] { --at: 19px; font-size: 13px; > div { min-height: 38px; gap: 12px; } > div > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } time { flex: none; font-size: 12px; font-variant-numeric: tabular-nums; } > i { width: 14px; height: 14px; margin: -7px 0 0 -7px; } }
    &:is([data-stop="now"], [data-stop="clear"]) { --at: 26px; padding: 16px 0 20px; }
    &[data-stop="now"] > i { width: 11px; height: 11px; margin: -5.5px 0 0 -5.5px; box-shadow: 0 0 0 4px color-mix(in srgb, var(--amber) 18%, var(--paper)); }
    &[data-stop="clear"] { --at: 29px; > i { width: 16px; height: 16px; margin: -8px 0 0 -8px; box-shadow: 0 0 0 3px var(--paper); } }
    &:is([data-stop="next"], [data-stop="running"], [data-stop="ahead"]) { --at: 19px; }
  }
  .credits-line .mt-title { display: block; margin: 0; font-size: 20px; font-weight: var(--weight-title, 600); line-height: 1.4; letter-spacing: -.01em; overflow-wrap: anywhere; text-wrap: pretty; }
  .credits-now { display: block; margin: -10px -12px; padding: 10px 12px; border-radius: 12px; color: var(--ink); text-decoration: none;
    > .mt-lead { display: block; min-height: 0; margin: 0 0 3px; font-size: 12px; line-height: 1.5; > b { font-weight: var(--weight-control, 500); color: var(--ink-soft); } }
    > .credits-why { display: block; margin: 4px 0 0; font-size: 13px; line-height: 1.6; color: var(--ink-soft); overflow-wrap: anywhere; }
    > .mt-source { display: inline-flex; align-items: center; gap: 7px; max-width: 100%; margin-top: 10px; font-size: 13px; color: var(--muted); > b { min-width: 0; font-weight: var(--weight-control, 500); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } > svg { flex: none; width: 14px; height: 14px; &:last-child { width: 11px; height: 11px; } } }
  }
  .credits-line .mt-row { display: flex; align-items: baseline; gap: 10px; min-height: 38px; margin: 0 -12px; padding: 7px 12px; border-radius: 10px; font-size: 13px; line-height: 24px; color: var(--ink-soft); text-decoration: none;
    > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > small { flex: none; font-size: 12px; color: var(--muted); }
  }
  .credits-line :is([data-stop="running"], [data-stop="ahead"]) .mt-row { color: var(--muted); }
  .credits-line :is(.credits-now, .mt-row):is(:hover, :focus-visible) { background: var(--nav-hover); color: var(--ink); }
  .chooser > .ob-error { grid-column: 1 / -1; justify-content: center; padding-bottom: 12px; }
  .assistant-send-to__note { margin: 0; padding: 4px 12px 6px; }
  /* The search opens under its key at the top and grows down, so the field stays where the person is writing. */
  html body.immersive-workbench.arrival-page[data-arrival="chooser"] dialog.global-search-dialog[open] { position: fixed; inset: min(15dvh, 132px) 0 auto 0; margin: 0 auto; width: min(600px, calc(100vw - 32px)); max-height: min(70dvh, 560px); }
  .global-search-dialog [data-global-search-create] { display: inline-flex; max-width: calc(100% - 24px); margin: 0 12px 12px; [data-slot="button-label"] { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } }
  /* The opening waits for the page's program; if it never comes, the names come up on their own. */
  html[data-arriving] .chooser > :is(.credits, .credits-line) { opacity: 0; }
  @media (prefers-reduced-motion: no-preference) {
    .chooser[data-leaving] :is(.credit:not([data-opening]), .credit[data-opening] > .credit-when, .credit[data-opening] .credit-tail), .chooser[data-leaving] > .credits-line { opacity: 0; transition: opacity var(--dur-move) var(--ease-quint); }
  }
  /* The bar, as the workbench has it: the circle at the input's left, the tools at the window's right, all level with the input's foot. */
  html body.immersive-workbench.arrival-page .arrival-bar[data-bar="chooser"] {
    --capsule-pad: 9px; --bar-circle-size: 38px;
    position: absolute; inset: auto 0 0; grid-template-columns: minmax(0, 1fr) min(680px, 100vw - 432px) minmax(0, 1fr); gap: 0; padding: 12px 0 20px;
    :is(.bar-start, .bar-end) { min-height: 0; }
    .bar-start { justify-content: flex-end; margin: 0 13px var(--capsule-pad) 10px; }
    .bar-end { padding: 0 10px 11px 8px; }
  }

  /* ───────── Opening: the first screen a new person sees ───────── */
  .opening,.welcome{--ob-warm:var(--accent-soft);--ob-cool:var(--wash);--ob-glow:radial-gradient(ellipse 65% 74% at 0% 4%,var(--ob-warm),transparent 100%),radial-gradient(ellipse 65% 78% at 100% 100%,var(--ob-cool),transparent 100%)}
  .opening{isolation:isolate;overflow:hidden;display:grid;align-items:end;padding:clamp(32px,5vw,72px)}
  .opening-glow,.welcome::before{position:absolute;inset:0;z-index:-1;pointer-events:none;background:var(--ob-glow)}
  .welcome::before{content:""}
  .opening-copy { display: grid; gap: clamp(20px, 3vh, 36px); }
  .opening-caption .mw-caption { font-size: 30px; letter-spacing: -.03em; margin: 0; padding: 0; }
  .ob-greeting-wordmark { font-size: 0; line-height: 0; }
  .ob-greeting-wordmark .mw-wordmark { font-size: 200px; font-weight: var(--weight-control, 500); letter-spacing: -.05em; line-height: .86; }
  @media (max-width: 1280px) { .ob-greeting-wordmark .mw-wordmark { font-size: 160px; } }
  @media (max-width: 1024px) { .ob-greeting-wordmark .mw-wordmark { font-size: 128px; } }
  @media (max-width: 760px) { .ob-greeting-wordmark .mw-wordmark { font-size: 96px; } .opening-caption .mw-caption { display: inline-grid; font-size: 20px; } }
  @media (max-width: 480px) { .ob-greeting-wordmark .mw-wordmark { font-size: 68px; } }
  /* The name is about 4.8 times as wide as its size; these steps keep it inside the opening's side room down to the narrowest phone. */
  @media (max-width: 400px) { .ob-greeting-wordmark .mw-wordmark { font-size: 56px; } }
  @media (max-width: 340px) { .ob-greeting-wordmark .mw-wordmark { font-size: 48px; } }
  .ob-greeting-wordmark .mw-wordmark__caret { height: .035em; width: .2em; bottom: .06em; left: calc(100% + .04em); background: currentColor; }

  /* ───────── Welcome: one question at a time ───────── */
  .welcome{isolation:isolate;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:stretch}
  .welcome-q { align-self: center; padding: 0 clamp(32px, 7vw, 120px); }
  .welcome-q h1 { font-size: 30px; font-weight: var(--weight-title, 600); letter-spacing: -.035em; line-height: 1.25; outline: none; }
    .welcome-q > p { margin-top: 12px; max-width: 40ch; color: var(--muted); font-size: 13px; line-height: 1.8; }
  .welcome-scene { display: grid; place-items: center; min-width: 0; }
  .ob-greeting { text-align: center; }
  .ob-greeting strong { display: block; font-size: 72px; font-weight: var(--weight-control, 500); letter-spacing: -.035em; line-height: 1.3; }
  .ob-greeting strong:lang(zh) { font-size: 66px; }
  .ob-greeting span { display: block; margin-top: 16px; color: var(--muted); font-size: 12px; letter-spacing: .03em; }

  /* ───────── New project: every step is a Welcome step ───────── */
  .welcome.onboard { grid-template-columns: minmax(0, 1.08fr) minmax(0, .92fr); column-gap: clamp(32px, 4.6vw, 72px); }
  .ob-left { align-self: stretch; min-height: 0; overflow: auto; display: flex; flex-direction: column; justify-content: safe center; gap: 22px; margin-inline: -6px; padding: 40px 6px; }
  .onboard .welcome-scene { min-height: 0; padding: 40px 2px; }
  .ob-right { display: grid; grid-template-columns: minmax(0, 1fr); justify-items: stretch; width: calc(100% + 12px); max-height: 100%; overflow: auto; margin: 0 -6px; padding: 6px; }
  .scene-sheet { display: grid; padding: clamp(28px, 6vh, 80px) clamp(22px, 5vw, 80px); }
  .scene-columns { width: min(100%, 1080px); margin: auto; display: grid; grid-template-columns: minmax(0, .75fr) minmax(0, 1.35fr); gap: clamp(28px, 5vw, 80px); align-items: start; }
  .scene-columns h1 { font-size: 30px; font-weight: var(--weight-title); line-height: 1.18; letter-spacing: -.03em; }
  .scene-columns header p { color: var(--muted); line-height: 1.6; margin-block: 10px; overflow-wrap: anywhere; }
  .scene-review { min-width: 0; overflow-wrap: anywhere; }
  .scene-review h2 { font-size: 20px; margin: 0 0 12px; }
  .scene-review dl { margin: 12px 0; display: grid; grid-template-columns: minmax(85px, .6fr) minmax(0, 1.4fr); gap: 8px 18px; padding-block: 14px; border-block: 1px solid var(--line); }
  .scene-review dt { color: var(--muted); }
  .scene-review dd { margin: 0; white-space: pre-wrap; }
  .scene-review :is(summary, label) { cursor: pointer; padding-block: 7px; }
  .scene-review label { display: flex; align-items: center; gap: 8px; font-size: inherit; }
  .scene-review :is(textarea, select, input.mw-input) { width: 100%; max-width: 100%; }
  .scene-review [data-scene-aside] { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 16px; }
  .scene-review [data-scene-aside] :is(p, h2, details) { flex-basis: 100%; margin: 0; }
  .scene-review ul { list-style: none; padding: 0; }
  @media (max-width: 720px) {
    .scene-columns { grid-template-columns: minmax(0, 1fr); gap: 22px; }
    .scene-sheet { display: block; }
  }
  .ob-label { color: var(--muted); font-size: 12px; font-weight: var(--weight-control, 500); }
  .ob-error { display: flex; align-items: center; gap: 8px; color: var(--red); font-size: 12px; }
  .ob-error[hidden] { display: none; }
  .ob-error svg { width: 14px; height: 14px; flex: none; }
  .ob-quiet { color: var(--muted); font-size: 13px; }
  /* A source is a choice with its explanation, like an option card: its words stay under its name. */
  @media (pointer: coarse) {
    .arrival .mw-choice, .arrival .arrival-tools .mw-btn, .credits-line .mt-row, .credits-say .mw-btn { min-height: 44px; }
    .credits-line .mt-row { padding-block: 10px; }
    .credits-line .mt-stop:is([data-stop="next"], [data-stop="running"], [data-stop="ahead"]) { --at: 22px; }
    .arrival .arrival-bar .mw-btn { min-height: 44px; min-width: 44px; }
  }
  .ob-picks{display:grid;grid-template-columns:1fr;gap:8px}
  .ob-left .mw-collapsible { font-size: 13px; }
  .ob-left .mw-collapsible p { color: var(--muted); font-size: 12px; line-height: 1.7; }
  .ob-resume { display: flex; align-items: center; gap: 8px; margin: -4px 0 0; padding: 8px 12px; border-radius: var(--r-row, 10px); background: var(--accent-soft); color: var(--ink-soft); font-size: 12px; }
  .ob-resume svg { width: 14px; height: 14px; color: var(--accent); flex: none; }
  .ob-resume span { flex: 1; }
  .ob-notice { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: var(--r-row, 10px); background: var(--surface-soft); color: var(--ink-soft); font-size: 12px; }
  .ob-notice svg { width: 14px; height: 14px; flex: none; }
  .ob-notice span { flex: 1; }
  .ob-update-list { display: grid; gap: 12px; margin-top: 8px; }
  .ob-update-list li { display: grid; gap: 2px; }
  .ob-update-list strong { font-size: 13px; font-weight: var(--weight-control, 500); }
  .ob-update-list span { color: var(--muted); font-size: 12px; line-height: 1.7; }
  .cx-error { margin: 0; color: var(--red); font-size: 12px; line-height: 1.6; }
  .cx-error:empty { display: none; }

  /* ───────── The round (118-2): the Assistant speaks on the left, what it makes of the answers is on the right ───────── */
  .arrival-skip__short { display: none; }
  .arrival .arrival-skip { min-height: 36px; padding-inline: 14px; }
  /* The guide is one whole window (118-1): nothing frames a step, and the name, the way past it, the words and the buttons keep to the same two edges. */
  body[data-onboarding-mode] { --guide-edge: max(clamp(28px, 5.4vw, 84px), (100vw - 1180px) / 2); --arrival-titlebar-h: 76px; --dock-min: 104px; }
  body[data-onboarding-mode] .arrival { isolation: isolate; background: var(--paper); }
  body[data-onboarding-mode] .arrival::before { content: ""; position: absolute; inset: 0; z-index: -1; pointer-events: none; background: radial-gradient(ellipse 65% 74% at 0% 4%, var(--accent-soft), transparent 100%), radial-gradient(ellipse 65% 78% at 100% 100%, var(--wash), transparent 100%); }
  body[data-onboarding-mode] .opening-glow, body[data-onboarding-mode] .welcome::before { display: none; }
  body[data-onboarding-mode] .stage-single { padding: 0; }
  body[data-onboarding-mode] .stage-sheet { border-radius: 0; background: none; box-shadow: none; }
  body[data-onboarding-mode] :is(.arrival-titlebar, .arrival-bar, .opening, .welcome) { padding-inline: var(--guide-edge); }
  html[data-native-fullscreen="true"] body[data-onboarding-mode] .arrival-titlebar { padding-left: var(--guide-edge); }
  body[data-onboarding-mode] .welcome:not(.onboard) .welcome-q { padding-inline: 0; }
  @media (min-width: 901px) {
    body[data-onboarding-mode] .arrival-bar { align-items: center; padding-block: 0 14px; }
    body[data-onboarding-mode] .arrival-bar .mw-btn--lg { min-height: 50px; padding-inline: 20px; border-radius: var(--r-card, 12px); font-size: 15px; }
    body[data-onboarding-mode] .arrival-bar .bar-start:not(:empty) { gap: 12px; min-height: 54px; padding-inline: 14px; border-radius: 16px; background: color-mix(in srgb, var(--ink) 5%, var(--paper)); box-shadow: inset 0 0 0 1px var(--line); }
    body[data-onboarding-mode] .arrival-bar .arrival-back { min-height: 38px; padding-inline: 10px; border-color: transparent; background: none; box-shadow: none; }
    body[data-onboarding-mode] .arrival-bar .arrival-back svg { display: none; }
  }
  .is-deco .ob-right { justify-items: center; overflow: visible; }
  ${ONBOARDING_PART_STYLES}${SETUP_PART_STYLES}

  /* ───────── The hand-off between screens: a quiet stage while the next one is made ───────── */
  @media (max-width: 1180px) { .ob-spoken > h1 { font-size: 24px; } }
  @media (max-width: 980px) {
    .welcome { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto; align-content: center; }
    .welcome-scene { display: none; }
    /* The step's card goes under the question; the sheet scrolls as one. */
    body[data-onboarding-mode] { --guide-edge: clamp(24px, 6vw, 72px); }
    .welcome.onboard { display: block; overflow: auto; }
    .welcome.onboard .ob-left { overflow: visible; min-height: 0; padding-block: 28px 20px; }
    .onboard .welcome-scene { display: block; padding: 0 2px 32px; }
    .onboard .welcome-scene.is-deco { display: none; }
    .ob-right { width: auto; max-height: none; }
    .arrival:not([data-screen="chooser"]) .arrival-tools .mw-btn:not(.arrival-skip) [data-slot="button-label"] { display: none; }
    /* Without their words the tools are icon buttons, which pack at 2px (and a 320 phone needs the room). */
    .arrival-global { gap: 2px; }
  }
  @media (max-width: 760px) {
    .stage-sheet { border-radius: var(--r-sheet, 14px) var(--r-sheet, 14px) 0 0; }
    .stage-single { padding: 0; }
    .mw-caption { display: none; }
  }
  @media (max-width: 900px) {
    /* Narrow windows, including landscape phones: keep the assistant above the actions instead of squeezing three columns. */
    html body.immersive-workbench.arrival-page .arrival { grid-template-rows: var(--arrival-titlebar-h) minmax(0, 1fr) auto; }
    html body.immersive-workbench.arrival-page .arrival > .arrival-bar { grid-row: 3; }
    .mw-btn__key { display: none; }
    /* The three blocks never share a cell: the status on its own row, the way back and the actions below it (the actions wrap rather than run under it). */
    html body.immersive-workbench.arrival-page .arrival-bar:not([data-bar="chooser"]) { grid-template-columns: auto minmax(0, 1fr); grid-template-rows: auto auto; gap: 4px 8px; padding-block: 8px max(8px, env(safe-area-inset-bottom)); }
    .arrival-bar :is(.bar-start, .bar-end) { min-height: 44px; }
    html body.immersive-workbench.arrival-page .arrival-bar:not([data-bar="chooser"]) .bar-center { grid-column: 1 / -1; grid-row: 1; }
    html body.immersive-workbench.arrival-page .arrival-bar:not([data-bar="chooser"]) .bar-start { grid-column: 1; grid-row: 2; }
    html body.immersive-workbench.arrival-page .arrival-bar:not([data-bar="chooser"]) .bar-end { grid-column: 2; grid-row: 2; justify-self: stretch; flex-wrap: wrap; justify-content: flex-end; }
    .arrival-bar .mw-steps { display: none; }
    .arrival-bar .bar-end .mw-btn--secondary:has(svg) [data-slot="button-label"] { display: none; }
    .arrival-bar .bar-end .mw-btn--secondary:has(svg) { min-width: 44px; padding-inline: 0; }
    .arrival-bar .arrival-back [data-slot="button-label"] { display: none; }
    .arrival-bar .arrival-back:not(:has(svg)) [data-slot="button-label"] { display: inline; }
    .mw-bar-status__text small { display: none; }
  }
  @media (max-width: 760px) {
    body.arrival-page[data-arrival="chooser"] { --credits-foot: 126px; }
    /* No pointer rests on a name here: the names, and under them the first one's matter in front and the one after it. */
    .chooser { display: flex; flex-direction: column; width: calc(100% - 36px); }
    .credits { flex: 1 1 auto; }
    .credits-line { flex: none; align-self: stretch; max-width: none; height: auto; max-height: 55%; padding-block: 10px 16px; }
    .credits-line .mt-stop { &:is([data-stop="none"], [data-stop="done"]), &[data-stop="now"] ~ :is([data-stop="running"], [data-stop="ahead"]), &[data-stop="next"] ~ [data-stop="next"], &[data-stop="clear"] ~ .mt-stop ~ .mt-stop { display: none; } &[data-stop="now"]::before, &[data-stop="next"]::after { content: none; } }
    /* What the person writes, and what the Assistant puts over the words, grow over the line: it gives way. */
    .arrival:has(.mw-capsule > .assistant-composer > .mw-composer:not([data-rest]), .mw-capsule > .assistant-composer > .mw-composer > .mw-composer__context, .mw-capsule > :is(.assistant-context-strip, .assistant-next-row):not([hidden])) .credits-line { opacity: 0; visibility: hidden; }
    .arrival[data-screen="chooser"] .arrival-tools .mw-btn :is([data-slot="button-label"], .mw-kbd) { display: none; }
    .credit { grid-template-columns: 78px minmax(0, 1fr); column-gap: 18px; min-height: 46px; &[aria-current] :is(.credit-letter, .credit-tail) { transform: none; } }
    .credit-when { font-size: 12px; letter-spacing: 0; line-height: 1.35; }
    .credit-name { font-size: 20px; }
    .credit-tail > .mw-kbd { display: none; }
    .chooser .credits-say { max-width: none; }
    /* A phone upright: the circle and the tools over the input, which has the whole width. */
    html body.immersive-workbench.arrival-page .arrival-bar[data-bar="chooser"] {
      --capsule-pad: 6px; --bar-circle-size: 44px;
      grid-template-columns: auto minmax(0, 1fr); padding: 6px 11px max(12px, env(safe-area-inset-bottom));
      .bar-start { grid-column: 1; grid-row: 1; margin: 0 0 8px 4px; }
      .bar-end { grid-column: 2; grid-row: 1; padding: 0 4px 8px; }
      .bar-center { grid-column: 1 / -1; grid-row: 2; }
    }
  }
  /* A window short of height and not wide (a phone on its side): one row for the bar, and the names keep the rest. */
  @media (max-width: 900px) and (max-height: 560px) {
    body.arrival-page[data-arrival="chooser"] { --credits-foot: 76px; }
    html body.immersive-workbench.arrival-page .arrival-bar[data-bar="chooser"] {
      grid-template-columns: auto minmax(0, 1fr) auto; padding-bottom: 10px;
      .bar-start { grid-column: 1; grid-row: 1; margin: 0 10px var(--capsule-pad) 10px; }
      .bar-center { grid-column: 2; grid-row: 1; }
      .bar-end { grid-column: 3; grid-row: 1; padding: 0 10px 11px 8px; }
    }
  }
  @media (max-width: 600px) {
    .arrival-titlebar { padding-left: 14px; }
    /* The right side's 44px glyphs share the row with the brand (07-S1): the brand keeps its mark, the name gives way. */
    .arrival:not([data-screen="welcome"]) .arrival-brand > .mw-wordmark { display: none; }
    body[data-onboarding-mode] { --guide-edge: 20px; --arrival-titlebar-h: 56px; } .onboard .ob-left { padding-inline: 2px; }
    .welcome-q h1 { font-size: 24px; }
    .arrival-skip [data-slot="button-label"], .ob-hint { display: none; } .arrival-skip .arrival-skip__short { display: inline; }
    .ob-pick { flex: 1 1 140px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .arrival *, .arrival *::before, .arrival *::after { animation-duration: .01ms; animation-iteration-count: 1; transition-duration: .01ms; }
  }
  /* Keep the brand glyph and fit the six targets in one row even on a 320px phone. */
  @media (max-width: 420px) {
    .arrival-titlebar { gap: 2px; padding-inline: 8px; }
    .arrival-brand .mw-wordmark { display: none; }
    .arrival-tools .mw-btn:not(.arrival-skip) { width: 44px; height: 44px; padding-inline: 0; }
  }
`;

/** The login view lives on the same sheet as the first-run opening. */
export const LOGIN_ENTRY_STYLES = `
.arrival.login-page { grid-template-rows: var(--arrival-titlebar-h) minmax(0, 1fr); padding-bottom: var(--sheet-inset, 14px); }
/* Keep the language button on the same viewport inset as its wider menu. */
.login-page .arrival-titlebar { padding-inline-end: 8px; }
.login-page .arrival-tools .mw-select-picker { flex: none; width: auto; }
.login-page .login-layout {
  grid-template-columns: minmax(0, 1fr) max(370px, 50%);
  align-items: stretch; padding: 0; overflow: auto;
}
.login-layout .opening-glow { display: none; }
.login-layout .opening-copy {
  position: relative; display: flex; flex-direction: column; align-items: flex-start; justify-content: center;
  container-type: inline-size; min-width: 0; padding: 0 10% 0 21%; gap: clamp(18px, 3.4vh, 36px);
}
.login-rule { display: none; }
.login-layout .login-rule {
  display: block; position: absolute; right: 0; top: 50%; translate: 0 -50%;
  width: 1px; height: min(56%, 376px); background: var(--line);
}
.login-layout .opening-caption .mw-caption {
  color: var(--muted); font-size: clamp(16px, 5.1cqi, 26px); letter-spacing: -.024em;
}
.login-layout .opening-caption .mw-caption__ini { color: var(--ink); font-weight: var(--weight-title); }
.login-layout .ob-greeting-wordmark .mw-wordmark {
  font-size: min(32cqi, 17.8vh, 205px); line-height: .92; letter-spacing: -.058em;
  font-weight: var(--weight-control); color: var(--ink);
}
.login-word { position: relative; display: inline-block; transform-origin: 0 0; }
.login-layout .login-word { display: block; }
.login-layout .login-space { display: none; }
.login-layout .ob-greeting-wordmark .mw-wordmark__caret { width: .29em; height: .055em; bottom: .063em; }
@media (prefers-reduced-motion: no-preference) {
  .login-moving .login-word { animation: login-rise 820ms var(--ease-quint) backwards; }
  .login-moving .login-word ~ .login-word { animation-delay: 95ms; }
  .login-moving .login-rule { animation: login-divide 760ms var(--ease-quint) backwards; }
  @keyframes login-rise {
    from { opacity: 0; transform: translateY(.38em); }
  }
  @keyframes login-divide { from { transform: scaleY(0); } }
  .login-moving .login-field > span, .login-moving .account-form > button[type=submit] svg { transition: transform var(--dur-move) var(--ease-quint); }
  .login-moving .account-form > button[type=submit]:hover svg { transform: translateX(3px); }
}

.login-layout .login-body:not([hidden]) {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  min-width: 0; padding: 36px clamp(26px, 3.8vw, 72px); background: var(--paper);
}
.opening:not(.login-layout) .login-body { position: absolute; top: 12%; inset-inline: 24px; }
.opening:not(.login-layout) .login-body:has([data-account-entry-retry][hidden]) { display: none; }
.login-body [data-account-entry-status] { text-align: center; color: var(--muted); overflow-wrap: anywhere; }
.login-body [data-account-entry-status]:empty { display: none; }
.login-body > button:not([hidden]) { display: flex; margin: 16px auto 0; }
.login-body .login-sheet {
  position: relative; inset: auto; width: min(100%, 310px); max-width: none; max-height: none; margin: 0; padding: 0;
  background: transparent; color: var(--ink); overflow: visible; border: 0; box-shadow: none;
}
.login-sheet > button { position: fixed; inset: 50px 24px auto auto; }
.login-sheet > h2 { margin: 0 0 32px; padding: 0; text-align: center; font-size: 25px; font-weight: var(--weight-title); line-height: 1.35; letter-spacing: -.025em; }
.login-sheet .account-form { gap: 14px; margin: 0; }
.login-sheet .account-form:has(> button[type=submit]) { min-height: 0; }
.login-sheet .mw-field > span { color: var(--ink-soft); font-size: 13px; }
.login-sheet .mw-field .mw-input { height: 44px; width: 100%; font-size: 14px; padding-inline: 14px; }
.login-sheet .account-form > button[type=submit] {
  min-height: 44px; margin-top: 6px; gap: 8px; border-radius: 9px;
  font-size: 14px; font-weight: var(--weight-control); background: var(--action); color: var(--action-ink);
  border-color: transparent; box-shadow: var(--lift-1);
}
.login-sheet .account-form > button[type=submit]:hover:not(:disabled) { background: var(--action-hover); }
.login-sheet .account-form > button[type=submit] svg { width: 15px; height: 15px; }
.login-sheet .account-form[aria-busy] { cursor: progress; }
.login-sheet button:not([data-loading]) > .mw-spinner { display: none; }
.login-sheet .account-form [data-resend]:disabled { color: var(--muted); opacity: 1; }
.login-sheet .account-form .account-back { align-self: center; font-size: 12px; color: var(--muted); font-weight: 400; }
.login-sheet .account-form .account-back:hover { color: var(--ink); text-decoration: underline; }
.login-sheet .login-field { position: relative; min-width: 0; display: flex; align-items: center; }
.login-password .login-field { flex: 1 1 auto; }
.login-sheet .mw-input-group {
  padding: 0; min-height: 0; background: transparent; border-color: var(--control-border); border-radius: 9px; box-shadow: none;
}
.login-sheet .mw-input-group:not(:has([aria-invalid="true"])):focus-within { ${FIELD_FOCUS}; }
.login-sheet .login-field > span {
  position: absolute; left: 15px; color: var(--muted); font-size: 14px; font-weight: inherit;
  line-height: 18px; transform-origin: left center; transform: var(--login-label-transform, none); pointer-events: none;
}
.login-sheet .login-field:has(> .mw-input:not(:placeholder-shown)) {
  --login-label-transform: translateY(-9px) scale(.79);
}
.login-sheet .login-field .mw-input { min-width: 0; padding-inline: 15px 10px; background: transparent; }
.login-sheet .login-field .mw-input:not(:placeholder-shown) { padding-top: 14px; }
.login-sheet .login-password { padding-right: 14px; }
.login-password .account-back { flex: none; }
.login-methods { margin-top: 30px; display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 14px 18px; }
.login-methods:not(:has(> :not([hidden]) button:not([hidden], [aria-pressed="true"]))) { display: none; }
.login-methods[data-social-only="true"] > span { display: none; }
.login-methods .account-modes:not([hidden]), .login-methods .account-social:not([hidden]) { display: contents; }
.login-methods .account-modes [aria-pressed="true"], .login-methods .account-separator { display: none; }
.login-methods > span { display: flex; flex: 1 0 100%; margin-bottom: 4px; gap: 14px; align-items: center; color: var(--muted); font-size: 12px; }
.login-methods > span::before, .login-methods > span::after { content: ""; height: 1px; background: var(--control-border); opacity: .8; flex: 1; }
.login-methods .mw-btn:not([hidden], [aria-pressed="true"]) { display: flex; }
.login-methods .mw-btn, .login-methods .mw-btn--secondary:hover:not(:disabled) {
  align-items: center; justify-content: center; width: 46px; height: 46px; min-width: 0; padding: 0; gap: 0;
  font-size: 0; line-height: 0; color: var(--ink); border-radius: 50%; background: transparent; border: 1px solid var(--control-border); box-shadow: none;
}
.login-methods .mw-btn:is(:hover, :focus-visible):not(:disabled) { background: var(--surface-soft); border-color: var(--muted); }
.login-methods .mw-btn > span, .login-methods svg { display: block; width: 18px; height: 18px; }
.login-methods [data-method] svg { stroke: none; fill: currentColor; }
.login-sheet > .mw-disclosure { margin-top: 18px; }
.login-sheet .account-message { margin: 8px 0 0; line-height: 20px; overflow-wrap: anywhere; color: var(--ink-soft); }
.login-sheet .account-form:empty + .account-message { text-align: center; }
.login-sheet .account-form p { overflow-wrap: anywhere; }
.login-sheet .account-form input[name="code"] { font-variant-numeric: tabular-nums; letter-spacing: .34em; }
.login-sheet .account-form input[type="checkbox"] { accent-color: var(--action); margin: 0 8px 0 0; vertical-align: middle; }
.login-sheet .account-form a { color: var(--accent-strong); white-space: nowrap; }
@media (max-width: 760px) {
  .arrival.login-page { padding-bottom: 0; }
  .login-page .login-layout { grid-template-columns: minmax(0, 1fr); grid-template-rows: clamp(112px, 23dvh, 185px) minmax(max-content, 1fr); }
  .login-layout .opening-copy { padding: 12px max(24px, (100% - 310px) / 2); gap: 8px; }
  .login-layout .login-rule { display: none; }
  .login-layout .opening-caption .mw-caption { font-size: 15px; }
  .login-layout .ob-greeting-wordmark .mw-wordmark { font-size: min(17cqi, 52px); }
  .login-layout .login-word, .login-layout .login-space { display: inline-block; }
  .login-layout .login-body:not([hidden]) { padding: 25px 24px; }
  .login-sheet > h2 { font-size: 22px; margin-bottom: 22px; }
  .login-methods { margin-top: 21px; gap: 14px; }
}
@media (pointer: coarse) {
  .login-sheet .account-back, .login-layout .opening-caption .mw-caption { min-height: 44px; }
}
@media (max-height: 610px) {
  .login-sheet > h2 { font-size: 22px; margin-bottom: 16px; }
  .login-methods { margin-top: 17px; gap: 10px; }
  .login-layout .login-body:not([hidden]) { padding-block: 18px; }
}
`;
