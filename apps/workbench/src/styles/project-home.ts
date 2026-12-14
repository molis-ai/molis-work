import { PRESENTATION_FORM_STYLES } from "@molis-ai/molis-work-design-system";
import { FIRST_PAGE_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";

export const PROJECT_HOME_STYLES = PRESENTATION_FORM_STYLES + FIRST_PAGE_STYLES + `
.surface-slot-body{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr) auto;background:var(--paper);color:var(--ink)}
.surface-slot-body>[data-framed-scroll]{overflow:auto;display:grid;align-content:start;gap:6px;padding-inline:4px}
.surface-slot-edge{display:flex;align-items:center;gap:6px;min-height:8px;padding-inline:4px}
.surface-slot-edge:not(:empty){padding-block:4px}
.assistant-attention-objects,.assistant-conversation-objects{display:grid;gap:6px;min-width:0}
.assistant-attention-objects:empty,.assistant-conversation-objects:empty{display:none}
.tree-presentation-name{display:grid;align-items:center;flex:1;min-inline-size:0}
.tree-presentation-name>*{grid-area:1/1;min-inline-size:0}
.tree-presentation-name .mw-presentation{pointer-events:none}
.tree-presentation-name .mw-presentation__tag{background:none;border-color:transparent}
  .immersive-plugin-stage > .immersive-home, .tab-pane-body > .immersive-home { padding: 0; min-block-size: 0; block-size: 100%; overflow: hidden; display: flex; flex-direction: column; position: relative; }
  /* The first page: one column to read and a margin of sources (the parts and their styles are the SDK's, FIRST_PAGE_STYLES). */
  .immersive-home .home-scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 34px clamp(16px, 4vw, 40px) 48px; }
  .immersive-home .mw-first-page__grid { grid-template-columns: minmax(0, 1fr) minmax(0, 620px) 44px 256px minmax(0, 1fr); }
  .immersive-home.is-home-adjusting .mw-first-page__grid { grid-template-columns: minmax(0, 1fr) minmax(0, 620px) 44px 292px minmax(0, 1fr); }
  /* The margin's holder is not a box of its own: what the view writes into it stands on the page's grid. */
  .immersive-home .home-margin { display: contents; }
  .immersive-home .mw-first-page__meta { gap: 6px; margin-block-end: 4px; }
  .immersive-home .home-scope-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px; background: var(--surface-soft); border: 1px solid var(--line); font-size: 11px; line-height: 1.4; color: var(--muted); white-space: nowrap; }
  .immersive-home .home-scope-chip[hidden] { display: none; }
  .immersive-home .home-scope-chip svg { inline-size: 12px; block-size: 12px; color: var(--accent); flex-shrink: 0; }
  .immersive-home .mw-first-page__meta [data-home-control="adjust"].is-active { background: var(--accent-soft); border-color: color-mix(in srgb, var(--accent) 42%, transparent); color: var(--accent); font-weight: 600; }
  /* Personal tasks collapsible: restrained soft card matching surface tokens. */
  .immersive-home details[data-personal-tasks] { margin-block: 16px 0; background: var(--surface-soft); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
  .immersive-home details[data-personal-tasks] > summary { padding: 9px 13px; font-size: 13px; font-weight: 600; color: var(--ink); transition: background .14s ease; }
  .immersive-home details[data-personal-tasks] > summary:hover { background: color-mix(in srgb, var(--rail) 55%, transparent); }
  .immersive-home details[data-personal-tasks] > .mw-collapsible__body { background: var(--paper); border-block-start: 1px solid var(--line); padding: 10px 13px; font-size: 12.5px; color: var(--muted); }
  .immersive-home [data-personal-tasks-body] ul { margin: 4px 0 0; padding: 0; list-style: none; }
  .immersive-home [data-personal-tasks-body] li { padding-block: 5px; font-size: 13px; }
  .immersive-home [data-personal-tasks-body] li + li { border-block-start: 1px solid var(--line); }
  .immersive-home [data-personal-tasks-body] li a { color: var(--ink); text-decoration: none; }
  .immersive-home [data-personal-tasks-body] li a:hover { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
  .home-read-state { margin: 0; color: var(--muted); font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); min-block-size: 0; }
  .home-read-state:not(:empty) { margin-block-start: 10px; display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; }
  .home-read-state p { margin: 0; }
  .home-groups { min-inline-size: 0; }
  .home-rows { display: grid; min-inline-size: 0; }
  .home-rows.is-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-block-start: 8px; }
  .immersive-home [data-home-group="since"] .home-rows:has(.home-recent-row) { border: 1px solid var(--line); border-radius: 10px; background: var(--paper); overflow: hidden; margin-block-start: 8px; }
  .home-recent-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px; padding: 10px 13px; transition: background .13s ease; }
  .home-recent-row:hover { background: var(--surface-soft); }
  .home-recent-row + .home-recent-row { border-block-start: 1px solid var(--line); }
  .home-recent-row time { order: 2; color: var(--faint); font-size: 11.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .home-recent-row > div { order: 1; min-inline-size: 0; }
  .home-recent-row small { color: var(--muted); font-size: var(--type-note-size, 12px); display: block; margin-block-start: 2px; }
  .home-recent-row button { max-inline-size: 100%; text-align: start; overflow-wrap: anywhere; font-weight: 500; color: var(--ink); text-decoration: none; }
  .home-recent-row button:hover { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
  @media (max-width: 480px) { .home-recent-row { grid-template-columns: minmax(0, 1fr); gap: 4px; } .home-recent-row time { order: 2; } }
  .home-row { min-inline-size: 0; }
  .home-row.mw-first-page__row > .mw-badge { margin-inline-start: 88px; }
  /* Why the page is arranged this way is one small line, its scope beside it, not a paragraph of its own. */
  .home-groups > .surface-correction-reason { margin-block-start: 10px; font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); }
  .home-groups > .surface-correction-reason > div { display: flex; flex-wrap: wrap; align-items: baseline; gap: .1rem .7rem; min-inline-size: 0; }
  .home-rows:empty { display: none; }
  /* Right margin (normal browsing mode: refined existing Sources only, zero extra cards). */
  .immersive-home .mw-first-page__margin:not(.home-layout-panel) { padding-block-start: 0; margin-block-start: 68px; border-inline-start: 1px solid var(--line); padding-inline-start: 20px; align-self: start; }
  .immersive-home .mw-first-page__margin:not(.home-layout-panel) .mw-first-page__margin-head { justify-content: space-between; margin-block-end: 8px; }
  .immersive-home .mw-first-page__margin:not(.home-layout-panel) .mw-first-page__source { padding: 6px 8px; margin-inline: -8px; border-radius: 8px; transition: background .13s ease; }
  .immersive-home .mw-first-page__margin:not(.home-layout-panel) .mw-first-page__source:hover { background: var(--surface-soft); }
  .immersive-home .mw-first-page__margin:not(.home-layout-panel) .mw-first-page__rest { padding-inline-start: 0; color: var(--muted); }
  .immersive-home .mw-first-page__margin:not(.home-layout-panel) .mw-first-page__add { padding: 8px 10px; border-block-start: 0; border-radius: 8px; background: var(--surface-soft); font-size: 11.5px; }
  .immersive-home .home-margin-all-btn { width: 100%; height: 31px; padding: 0 11px; border-radius: 8px; border: 1px solid var(--line); background: var(--paper); color: var(--ink); font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; transition: background .14s ease, border-color .14s ease; }
  .immersive-home .home-margin-all-btn:hover { background: var(--surface-soft); border-color: var(--line-strong); }
  .immersive-home .home-margin-all-btn svg { inline-size: 13px; block-size: 13px; color: var(--muted); }
  /* Live WYSIWYG spotlight while hovering or editing a block in Plan A panel. */
  .immersive-home .is-home-spot { border-radius: 12px; background: color-mix(in srgb, var(--accent-soft) 50%, transparent); box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--accent) 42%, transparent); padding: 6px 10px 10px; margin-inline: -10px; transition: background .16s ease, box-shadow .16s ease; }
  /* Plan A right-sidebar layout panel + polished gear drawer. */
  .immersive-home .home-layout-panel { padding-block-start: 0; margin-block-start: 4px; position: sticky; top: 0; align-self: start; color: var(--ink); }
  .home-pa-card { border: 1px solid color-mix(in srgb, var(--accent) 34%, var(--line)); background: var(--surface-soft); border-radius: 13px; overflow: hidden; box-shadow: 0 1px 2px rgba(23, 35, 48, 0.05); }
  .home-pa-head { padding: 11px 13px; background: var(--paper); border-block-end: 1px solid var(--line); display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .home-pa-head h3 { margin: 0; font-size: 13px; font-weight: 700; color: var(--ink); }
  .home-pa-list { padding: 10px; display: flex; flex-direction: column; gap: 6px; }
  .home-pa-item { background: var(--paper); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; transition: border-color .14s ease, box-shadow .14s ease, opacity .14s ease; }
  .home-pa-item:hover { border-color: var(--line-strong); }
  .home-pa-item.is-editing { border-color: color-mix(in srgb, var(--accent) 46%, var(--line)); box-shadow: 0 2px 10px color-mix(in srgb, var(--accent) 10%, transparent); }
  .home-pa-item.is-hidden { opacity: 0.56; }
  .home-pa-item__row { display: flex; align-items: center; gap: 8px; padding: 8px 10px; }
  .home-pa-order { display: flex; flex-direction: column; gap: 1px; flex-shrink: 0; }
  .home-pa-order button { inline-size: 18px; block-size: 14px; border: 0; border-radius: 4px; background: transparent; color: var(--faint); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; padding: 0; }
  .home-pa-order button:hover:not(:disabled) { background: var(--rail); color: var(--ink); }
  .home-pa-order button:disabled { opacity: 0.25; cursor: not-allowed; }
  .home-pa-order svg { inline-size: 11px; block-size: 11px; }
  .home-pa-name { flex: 1; min-inline-size: 0; }
  .home-pa-name strong { display: block; font-size: 12.5px; font-weight: 600; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .home-pa-name small { display: block; font-size: 11px; color: var(--faint); margin-block-start: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .home-pa-gear { inline-size: 26px; block-size: 26px; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--muted); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; transition: all .14s ease; }
  .home-pa-gear:hover { background: var(--surface-soft); color: var(--ink); }
  .home-pa-gear.is-on { background: var(--accent-soft); color: var(--accent); border-color: color-mix(in srgb, var(--accent) 28%, transparent); }
  .home-pa-gear svg { inline-size: 13.5px; block-size: 13.5px; }
  .home-pa-sw { inline-size: 30px; block-size: 17px; border-radius: 999px; border: 0; padding: 2px; background: var(--line-strong); cursor: pointer; position: relative; flex-shrink: 0; transition: background .16s ease; }
  .home-pa-sw::after { content: ""; inline-size: 13px; block-size: 13px; border-radius: 50%; background: #fff; display: block; transition: transform .16s ease; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2); }
  .home-pa-sw[aria-checked="true"] { background: var(--accent); }
  .home-pa-sw[aria-checked="true"]::after { transform: translateX(13px); }
  .home-pa-cfg { background: var(--surface-soft); border-block-start: 1px solid var(--line); padding: 11px 11px 12px; display: flex; flex-direction: column; gap: 12px; }
  .home-cfg-group { display: flex; flex-direction: column; gap: 6px; }
  .home-cfg-group__head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .home-cfg-label { font-size: 11px; font-weight: 600; color: var(--muted); }
  .home-cfg-reset { border: 0; background: transparent; padding: 0; font: inherit; font-size: 11px; font-weight: 500; color: var(--accent); cursor: pointer; }
  .home-cfg-reset:hover { text-decoration: underline; }
  .home-style-seg { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3px; padding: 3px; border-radius: 8px; background: var(--rail); border: 1px solid var(--line); }
  .home-style-seg button { border: 0; border-radius: 6px; padding: 5px 4px; background: transparent; color: var(--muted); font: inherit; font-size: 11.5px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 4px; transition: all .14s ease; }
  .home-style-seg button svg { inline-size: 12px; block-size: 12px; opacity: .8; }
  .home-style-seg button:hover:not(.is-on) { color: var(--ink); }
  .home-style-seg button.is-on { background: var(--nav-raised, var(--paper)); color: var(--ink); font-weight: 600; box-shadow: 0 1px 2px rgba(23, 35, 48, 0.08); }
  .home-style-seg button.is-on svg { color: var(--accent); opacity: 1; }
  .home-stepper-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .home-stepper { display: inline-flex; align-items: center; block-size: 30px; background: var(--paper); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
  .home-stepper button { inline-size: 28px; block-size: 100%; border: 0; background: transparent; color: var(--muted); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; transition: background .12s ease, color .12s ease; }
  .home-stepper button:hover:not(:disabled) { background: var(--rail); color: var(--ink); }
  .home-stepper button:disabled { opacity: .3; cursor: not-allowed; }
  .home-stepper button svg { inline-size: 12px; block-size: 12px; }
  .home-stepper__val { min-inline-size: 30px; text-align: center; font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--ink); border-inline: 1px solid var(--line); line-height: 28px; }
  .home-count-quick { display: flex; align-items: center; gap: 4px; }
  .home-count-quick button { block-size: 26px; padding: 0 7px; border-radius: 6px; border: 1px solid var(--line); background: var(--paper); color: var(--muted); font: inherit; font-size: 11px; font-weight: 500; cursor: pointer; transition: all .12s ease; }
  .home-count-quick button:hover { border-color: var(--line-strong); color: var(--ink); }
  .home-count-quick button.is-on { background: var(--accent-soft); color: var(--accent); font-weight: 600; border-color: color-mix(in srgb, var(--accent) 36%, transparent); }
  .home-cfg-field { inline-size: 100%; border: 1px solid var(--line); border-radius: 7px; background: var(--paper); color: var(--ink); font: inherit; font-size: 12px; padding: 7px 9px; outline: none; transition: border-color .14s ease; }
  .home-cfg-field:focus { border-color: var(--accent); }
  textarea.home-cfg-field { resize: vertical; min-block-size: 58px; line-height: 1.5; }
  .home-cfg-danger { align-self: flex-start; block-size: 26px; padding: 0 9px; border-radius: 6px; border: 1px solid color-mix(in srgb, var(--red) 28%, transparent); background: color-mix(in srgb, var(--red) 10%, transparent); color: var(--red); font: inherit; font-size: 11.5px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; }
  .home-cfg-danger:hover { background: color-mix(in srgb, var(--red) 16%, transparent); }
  .home-cfg-danger svg { inline-size: 12px; block-size: 12px; }
  .home-pa-foot { padding: 10px 12px 12px; border-block-start: 1px solid var(--line); background: var(--paper); display: flex; flex-direction: column; gap: 9px; }
  .home-pa-restore { block-size: 28px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--surface-soft); color: var(--ink); font: inherit; font-size: 11.5px; font-weight: 500; cursor: pointer; text-align: center; }
  .home-pa-restore:hover { border-color: var(--line-strong); }
  .home-pa-add-row { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
  .home-pa-action { block-size: 30px; padding: 0 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--paper); color: var(--ink); font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 5px; transition: background .14s ease, border-color .14s ease; }
  .home-pa-action:hover { background: var(--surface-soft); border-color: var(--line-strong); }
  .home-pa-action svg { inline-size: 13px; block-size: 13px; color: var(--muted); }
  .home-pa-meta-row { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; padding-inline: 2px; }
  .home-pa-link { border: 0; background: transparent; padding: 0; font: inherit; font-size: 11.5px; color: var(--muted); cursor: pointer; }
  .home-pa-link:hover:not(:disabled) { color: var(--ink); text-decoration: underline; text-underline-offset: 3px; }
  .home-pa-link:disabled { opacity: .35; cursor: not-allowed; }
  @container (max-width: 980px) {
    .immersive-home .mw-first-page__grid,
    .immersive-home.is-home-adjusting .mw-first-page__grid { grid-template-columns: minmax(0, 1fr) minmax(0, 640px) minmax(0, 1fr); }
    .immersive-home .mw-first-page__margin:not(.home-layout-panel) { margin-block-start: 28px; border-inline-start: 0; padding-inline-start: 0; border-block-start: 1px solid var(--line); padding-block-start: 14px; }
    .immersive-home .home-layout-panel { position: static; margin-block-start: 20px; }
  }
  @container (max-width: 560px) {
    .home-rows.is-cards { grid-template-columns: minmax(0, 1fr); }
  }
  .home-text-block p { margin: 0 0 .5em; white-space: normal; overflow-wrap: anywhere; }
  .home-custom-block__slot { min-inline-size: 0; }
  .home-custom-block__frame { display: block; inline-size: 100%; min-block-size: 120px; border: 0; background: transparent; }
  [data-personal-tasks-body] > section > h3 { margin: .6rem 0 .2rem; color: var(--muted); font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); font-weight: 600; }
  .home-row .mw-presentation__row-title:is([aria-haspopup], [role="button"]) { cursor: pointer; }
  @media (max-width: 760px), (pointer: coarse) {
    [data-personal-tasks] > summary { min-block-size: 44px; align-content: center; }
    .home-row .mw-presentation__row-title:is([aria-haspopup], [role="button"]) { display: inline-flex; align-items: center; min-block-size: 28px; }
  }
  .home-row .mw-presentation__more { z-index: 1; }
  .home-row .mw-presentation__more[open] { z-index: 2; }
  .home-row:has(>.surface-correction-menu) { position: relative; }
  .surface-correction-menu { position: absolute; inset-block-start: .3rem; inset-inline-end: .35rem; }
  .home-row:has(>.surface-correction-menu) .mw-presentation__band,
  .home-row:has(>.surface-correction-menu) .mw-presentation--chip { padding-inline-end: 2.75rem; }
  .surface-correction-reason { display: flex; flex-wrap: wrap; gap: .35rem .65rem; align-items: center; justify-content: space-between; color: var(--muted); min-inline-size: 0; }
  /* The reason's words take the line's free space and wrap inside it, so the scope's menu stays on the line at the end:
     with its max-content width the reason pushed the menu to a second line at the left edge, where a right-aligned menu
     opened 120px off screen at 390px (overlay-placement VUX-29). */
  .surface-correction-reason > div:not(.surface-correction-recovery) { flex: 1 1 0; min-inline-size: 0; }
  .surface-correction-reason p { margin: 0; overflow-wrap: anywhere; }
  /* The scope is a note in the type scale, not the browser's small step (which lands on 10px). */
  .surface-correction-reason small { font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); }
  .surface-correction-recovery { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem; }
  .discussion-display-defaults { display: flex; justify-content: flex-end; padding-inline: .5rem; }
  .home-peek { inline-size: min(100% - 2rem, 30rem); max-block-size: min(85dvh, 32rem); padding: 1rem; }
  .home-offers-controls { display: flex; flex-wrap: wrap; gap: .45em; }
  .home-offers-note { color: var(--muted); }
  .home-offers-result pre { overflow-wrap: anywhere; white-space: pre-wrap; }
  .home-peek__bar { display: flex; justify-content: end; margin-block-end: .4rem; }
  @media (max-width: 600px), (pointer: coarse) {
    .home-peek { inset: auto 0 0; margin: 0; inline-size: 100%; max-inline-size: none; max-block-size: 90dvh; border-radius: var(--r-sheet) var(--r-sheet) 0 0; }
  }
`;
