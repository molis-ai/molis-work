import { PLACEMENT_LINE_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PAGES_TONES } from "./schema-attrs.js";

/** Marks, swatches and callouts use the same nine pairs of theme colors. */
const TONE_RULES = PAGES_TONES.map(({ id }) => `
  [data-pages-ink="${id}"], [data-pages-wash="${id}"], [data-pages-tone="${id}"], [data-pages-callout="${id}"] {
    --pages-tone: var(--hue-${id}); --pages-soft: var(--hue-${id}-soft);
  }
`).join("");

const PAGES_BAR_STYLES = `
  .pages-create {
    display: inline-flex; align-items: stretch; position: relative;
    border-radius: 8px;
  }
  .pages-create > .mw-btn--primary:first-child { border-radius: 8px 0 0 8px; padding-right: 8px; }
  .pages-create-more {
    width: 26px; min-width: 26px; height: auto; padding: 0;
    border-radius: 0 8px 8px 0; border-inline-start: 1px solid color-mix(in srgb, var(--action-ink) 24%, transparent);
  }
  .pages-create-more svg { width: 14px; height: 14px; }
  .pages-create-menu {
    position: absolute; right: 0; top: calc(100% + 6px); z-index: 30;
    min-width: 196px; max-height: calc(100dvh - 80px); overflow-y: auto;
  }
  [data-pages="workbench"] {
    --pages-tool: 28px;
    --pages-gutter: 46px;
    @media (pointer: coarse) { --pages-tool: 44px; }
  }
  .pages-head .pages-create { height: var(--pages-tool); align-self: center; }
  .pages-head .pages-create > .mw-btn { height: 100%; min-height: var(--pages-tool); }
  @container mw-page-head (max-width: 380px) {
    .pages-head .mw-page-head__search { flex-basis: 80px; }
    @media (pointer: coarse) { .pages-head [data-pages-new] span { display: none; } }
  }
  @container mw-page-head (max-width: 320px) {
    .pages-head [data-pages-new] span { display: none; }
  }
  .pages-head, [data-pages-stage-workspace] .plugin-stage-detail-bar {
    --control-h: var(--pages-tool);
    @media (pointer: coarse) {
      :is(button, select, .mw-toggle) { min-width: 44px; min-height: 44px; }
    }
  }
  [data-pages-stage-workspace] {
    position: relative;
    --pages-edge: max(var(--pages-gutter), (100% - 700px) / 2);
    @container plugin-stage (max-width: 640px) { --pages-gutter: 22px; }
    @container plugin-stage (max-width: 544px) { --pages-gutter: 20px; }
  }
  [data-pages-stage-workspace] .plugin-stage-detail-bar {
    padding: 15px var(--pages-edge); background: transparent;
    gap: 6px; min-height: auto; flex-wrap: nowrap;
    :is([data-pages-back], .pages-pager, .pages-editor-tools) { flex: none; }
    :is(.mw-btn, .pages-pager label) {
      height: var(--pages-tool); min-height: var(--pages-tool); min-width: var(--pages-tool);
      gap: 5px; padding: 0 6px; font-size: 13px; white-space: nowrap;
      svg { width: 15px; height: 15px; }
    }
    .mw-btn:is(.mw-btn--icon-only, [data-pages-back]) { padding: 0; }
    .mw-btn--icon-only { width: var(--pages-tool); }
    [data-pages-artifact-bar] { padding-inline: 9px; border-radius: 7px; }
    .mw-btn.mw-btn--ghost { color: var(--ink-soft); border-color: transparent; font-weight: 500; }
    .mw-btn.mw-btn--ghost.is-on { color: var(--amber); }
    .mw-btn[data-pages-back], .pages-pager .mw-btn { color: var(--muted); }
    [data-pages-back] { margin-inline-start: -4px; }
    [data-pages-back] span { padding-inline-end: 5px; }
    .pages-pager, .pages-editor-tools, .pages-pager label { display: flex; align-items: center; }
    .pages-pager {
      color: var(--muted);
      &::before { content: ""; height: 14px; border-inline-start: 1px solid var(--line); margin-inline-end: 6px; }
      label { position: relative; justify-content: center; overflow: hidden; border-radius: 6px; }
      label:hover { background: var(--nav-hover); }
      label:focus-within { outline: var(--focus-stroke); }
      select { position: absolute; inset: 0; opacity: 0; width: 100%; height: 100%; cursor: pointer; }
    }
    .pages-editor-tools { gap: 6px; margin-inline: auto -6px; }
    [data-pages-more-menu] :is([data-pages-star-menu], [data-pages-promote], [data-pages-compare-menu]) { display: none; }
    @container plugin-stage (max-width: 640px) {
      padding-block: 11px; gap: 0;
      .pages-editor-tools { gap: 2px; }
      [data-pages-star-editor], [data-pages-compare-versions] { display: none; }
      [data-pages-more-menu] :is([data-pages-star-menu], [data-pages-compare-menu]) { display: flex; }
    }
    @container plugin-stage (max-width: 739px) {
      &:not(:lang(zh)) [data-pages-back] span { display: none; }
    }
    @container plugin-stage (max-width: 579px) {
      [data-pages-back] span, .pages-pager::before { display: none; }
      [data-pages-back] { margin-inline-start: -7px; }
      [data-pages-artifact-bar] { display: none; }
      [data-pages-more-menu] [data-pages-promote] { display: flex; }
    }
    @container plugin-stage (max-width: 424px) {
      &:not(:lang(zh)) [data-pages-comments-open] span { display: none; }
    }
    @container plugin-stage (max-width: 365px) {
      [data-pages-comments-open] span, .mw-reading-index__toggle::after { display: none; }
      .pages-editor-tools { gap: 0; }
    }
    @media (pointer: coarse) {
      @container plugin-stage (max-width: 750px) {
        [data-pages-artifact-bar], [data-pages-back] span, .pages-pager::before { display: none; }
        [data-pages-more-menu] [data-pages-promote] { display: flex; }
      }
      @container plugin-stage (max-width: 540px) {
        [data-pages-comments-open] span, .mw-reading-index__toggle::after { display: none; }
        .pages-editor-tools { gap: 0; }
      }
      @container plugin-stage (max-width: 350px) {
        .pages-pager button { display: none; }
      }
    }
  }
  .pages-editor-tools .mw-reading-index[data-compact]:not([hidden]) {
    padding: 0;
    .mw-reading-index__toggle {
      min-height: var(--pages-tool); min-width: var(--pages-tool); gap: 5px; padding: 0 6px;
      font-size: 13px; font-weight: 500;
      &::after { content: attr(aria-label); }
    }
    .mw-reading-index__chapter { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); }
    .mw-reading-index__list { left: auto; right: -28px; width: min(248px, 54cqi); }
  }
  .pages-more-menu {
    position: absolute; right: var(--pages-edge); top: calc(var(--pages-tool) + 20px); z-index: 30;
    display: flex; flex-direction: column; gap: 4px;
    width: min(248px, calc(100% - 24px)); padding: 8px;
    max-height: calc(100dvh - var(--pages-tool) - 32px); overflow-y: auto; overscroll-behavior: contain;
    > * { flex: none; }
  }
  .pages-more-field {
    display: flex; flex-direction: column; gap: 4px;
    padding: 8px 12px 12px; font-size: 11px; color: var(--muted);
  }
  .pages-more-menu .mw-select, .pages-more-menu .mw-select-picker, .pages-more-menu .pages-folder-select {
    width: 100%; max-width: none; min-width: 0; flex: none;
  }
`;

/** The outer block already supplies a title, close button and sheet. The plugin owns the inset and scroll area. */

const PAGES_BASE_STYLES = `${PLACEMENT_LINE_STYLES}
  .pages-peer-selection { background: var(--hue-cyan-soft); }
  .pages-peer-caret { position: relative; display: inline-block; width: 0; height: 1em; border-inline-start: 2px solid var(--hue-cyan); vertical-align: baseline; pointer-events: none; }
  .pages-peer-caret::before { content: attr(aria-label); position: absolute; inset-block-end: 100%; inset-inline-start: -2px; white-space: nowrap; background: var(--hue-cyan-soft); color: var(--ink); font-size: 11px; padding-inline: .3em; }
  ${PAGES_BAR_STYLES}
  [data-pages="workbench"] { --plugin-tint: var(--ink-soft); }
  [data-pages="workbench"] .pages-slash,
  [data-pages="workbench"] .pages-pop,
  [data-pages="workbench"] .pages-block-handle,
  [data-pages="workbench"] .pages-block-menu,
  [data-pages="workbench"] .pages-block-ghost { position: fixed; }
  .pages-workspace {
    display: flex; flex-direction: column; gap: 0;
    flex: 1; min-height: 0; overflow: auto;
    background: var(--content-paper, var(--paper));
    color: var(--content-ink, var(--ink));
  }
  [data-pages-stage-workspace] { background: var(--content-paper, var(--paper)); }
  /* Name, fixed version, date: the date keeps one column down the list whether or not a version is named. */
  body.immersive-workbench [data-pages="directory"] .mw-stage-entry { grid-template-columns: minmax(0, 1fr) max-content minmax(5rem, max-content); column-gap: 16px; }
  [data-pages="directory"] .mw-entry-status { grid-column: 2; }
  body.immersive-workbench [data-pages="directory"] .mw-stage-entry .plugin-stage-meta { display: block; grid-column: 3; text-align: end; font-variant-numeric: tabular-nums; color: var(--muted); }
  .pages-name, .pages-meta { flex: none; margin-inline: var(--pages-edge); }
  .pages-name {
    display: grid; margin-block: 14px 8px;
    font-size: 28px; font-weight: 650; line-height: 1.42; letter-spacing: -.025em;
    @container plugin-stage (max-width: 640px) { font-size: 25px; }
    @container plugin-stage (max-width: 544px) { margin-block-start: 8px; font-size: 23px; }
    /* Let the heading size the field, including remote edits and long titles. */
    > :is(h1, textarea) {
      grid-area: 1/1; margin: 0; min-width: 0; padding: 0; font: inherit; letter-spacing: inherit;
      white-space: pre-wrap; overflow-wrap: anywhere; color: inherit; text-align: start;
    }
    h1 { opacity: 0; pointer-events: none; }
    textarea {
      resize: none; width: 100%; min-height: 1lh; border: 0; border-radius: 0; background: transparent; overflow: hidden;
      &::placeholder { color: var(--faint); font-weight: 600; }
    }
  }
  .pages-meta {
    display: flex; align-items: center; gap: 6px 16px; flex-wrap: wrap; min-height: 22px;
    margin-bottom: 25px; font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums;
    [data-pages-folder-name] { display: inline-flex; align-items: center; min-width: 0; gap: 6px; }
    [data-pages-folder-name] span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    svg { width: 14px; height: 14px; flex: none; }
    [data-pages-editor-status] { margin-inline-start: auto; }
    [data-pages-editor-status]:empty, [data-placement-slot]:empty { display: none; }
    [data-placement-slot] { min-width: 0; display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
    .placement-read-error { flex: 1 1 14em; color: var(--red); overflow-wrap: anywhere; margin: 0; }
    .placement-bar-retry { color: var(--accent-strong); }
    @container plugin-stage (max-width: 544px) { font-size: 12px; column-gap: 12px; margin-bottom: 21px; }
    @media (pointer: coarse) {
      :is(button, .placement-bar, .placement-mark) { min-width: 44px; min-height: 44px; justify-content: center; }
    }
  }
  [data-pages="workbench"]:not([data-stage-new]) [data-stage-discard-new] { display: none; }
  /* The caret shows focus while writing. Keep the shared focus ring on controls. */
  [data-pages="workbench"] .pages-workspace :is(.pages-title, .ProseMirror):focus {
    outline: none;
  }
  .pages-title::selection,
  .pages-editor-host .ProseMirror::selection,
  .pages-editor-host .ProseMirror ::selection {
    background: var(--content-select); color: inherit;
  }
  .pages-editor-host {
    position: relative;
    flex: none; width: min(100%, 792px); margin: 0 auto 64px;
    min-height: 12rem;
  }
  .pages-editor-host .ProseMirror {
    min-height: 12rem; padding: 0 var(--pages-gutter) 120px;
    color: var(--content-ink, var(--ink)); font-size: 16.5px; line-height: 1.82;
    caret-color: var(--content-ink, var(--ink));
    white-space: pre-wrap; overflow-wrap: break-word;
    > :not(.pages-insert-line, p) {
      border-radius: 6px;
    }
    > * {
      transition: background var(--dur-hover, 130ms) var(--ease-quint),
        box-shadow var(--dur-hover, 130ms) var(--ease-quint);
    }
    .is-block-hover:where(:not(p)) {
      background: var(--content-hover, color-mix(in srgb, var(--ink) 5.5%, var(--paper)));
      box-shadow: var(--lift-1);
      border-radius: 6px;
    }
    .is-block-selected {
      background: var(--content-select);
      border-radius: 6px;
    }
    .ProseMirror-selectednode {
      outline: none;
      box-shadow: none;
      background: var(--content-select);
      border-radius: 6px;
    }
    /* What an action was asked about stays marked while it works and while its candidate waits, wherever the caret goes
       meanwhile; the part set aside for a comparison is marked apart from it. */
    .pages-focus-frozen {
      background: var(--content-select);
      border-radius: 2px;
      box-shadow: 0 1px 0 color-mix(in srgb, var(--accent) 55%, transparent);
      box-decoration-break: clone;
      -webkit-box-decoration-break: clone;
    }
    .pages-focus-compare {
      background: color-mix(in srgb, var(--accent) 12%, transparent);
      border-radius: 2px;
      box-shadow: 0 1px 0 color-mix(in srgb, var(--accent) 35%, transparent);
    }
  }
  body.immersive-workbench [data-pages="directory"] .mw-stage-entry:focus-visible {
    outline: none; background: var(--nav-hover);
  }
  .pages-editor-host .ProseMirror {
    p { margin: 0 0 .45em; }
    > p + .pages-insert-line + p { margin-top: 2px; }
    /* A block a save kept beside the person's because another writer changed it too (roadmap item 75): a quiet rule and its label. */
    .pages-block-copy {
      position: relative; border-radius: 2px;
      background: color-mix(in srgb, var(--accent) 6%, transparent);
      box-shadow: inset 2px 0 0 color-mix(in srgb, var(--accent) 55%, transparent);
    }
    .pages-block-copy:not(.is-empty)::before {
      content: attr(data-pages-copy-label); position: absolute; inset-inline-end: 0; inset-block-start: 0; transform: translateY(-100%);
      font-size: 11px; font-weight: 400; line-height: 1.4; letter-spacing: 0; color: var(--ink-soft); pointer-events: none; white-space: nowrap;
    }
    :is(p, h1, h2, h3, code, pre.pages-code).is-empty::before {
      content: attr(data-placeholder); color: var(--faint); pointer-events: none; float: left; height: 0;
      font-weight: inherit;
    }
    h1 { font-size: 24px; line-height: 1.3; font-weight: 600; letter-spacing: -0.02em; margin: 1.35em 0 0.4em; }
    /* A real 8px click target between blocks also contributes to the line spacing. */
    h2 { font-size: 1.16em; line-height: 1.5; font-weight: 650; margin: 12px 0 1px; }
    > :is(h1, h2, h3):first-child { margin-top: 0; }
    h3 { font-size: 17px; line-height: 1.4; font-weight: 600; margin: 1.05em 0 0.3em; }
    ul, ol { margin: 0 0 0.7em; padding-left: 1.5em; }
    li { margin: 0.15em 0; }
    li > p { margin: 0; }
    li > :is(ul, ol, .pages-task-list) { margin: 0.15em 0 0; }
    ul { list-style: disc; }
    ul ul { list-style: circle; }
    ul ul ul { list-style: square; }
    ol { list-style: decimal; }
    ol ol { list-style: lower-alpha; }
    ol ol ol { list-style: lower-roman; }
    li::marker { color: var(--muted); }
    /* A checkbox stands where the text starts; only a list inside another steps in. */
    .pages-task-list { padding-left: 0; list-style: none; }
    .pages-task-list .pages-task-list { padding-left: 1.5em; }
    :is(.pages-task-content, .pages-quote) > :last-child { margin-bottom: 0; }
  }
  .pages-editor-host .ProseMirror a, .pages-editor-host .ProseMirror .pages-link, .pages-landing-link {
    color: var(--ink-soft);
    text-decoration: underline;
    text-decoration-color: color-mix(in srgb, var(--ink-soft) 40%, transparent);
    text-underline-offset: 2px; cursor: pointer;
  }
  .pages-editor-host .ProseMirror {
    a:hover {
      text-decoration-color: var(--ink-soft);
      background: color-mix(in srgb, var(--ink-soft) 8%, transparent);
      border-radius: 3px;
    }
    .pages-bookmark {
      display: flex; flex-direction: column; gap: 4px; align-items: flex-start;
      margin: 0.45em 0; padding: 12px 12px; max-width: 100%;
      border-radius: 8px; text-decoration: none;
      background: var(--content-field, color-mix(in srgb, var(--ink) 3.5%, var(--paper)));
      color: var(--ink);
    }
    .pages-bookmark strong,
    .pages-bookmark-title {
      font-size: 15px; font-weight: 600; color: var(--ink); max-width: 100%; overflow-wrap: anywhere;
    }
    .pages-bookmark-title {
      display: block; width: 100%; box-sizing: border-box; margin: 0; padding: 0;
      border: 0; background: transparent; font: inherit; font-size: 15px; font-weight: 600;
    }
    .pages-bookmark-title:focus { outline: none; }
    .pages-bookmark-title[hidden] { display: none; }
    .pages-bookmark a,
    a.pages-bookmark span {
      max-width: 100%; font-size: 12px; color: var(--faint); text-decoration: none;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .pages-bookmark:hover,
    a.pages-bookmark:hover {
      text-decoration: none;
      background: var(--content-hover, color-mix(in srgb, var(--ink) 6%, var(--paper)));
    }
    .pages-bookmark a:hover {
      background: transparent;
      text-decoration: none;
    }
    .pages-image {
      display: block; max-width: 100%; height: auto; margin: 0.6em 0; border-radius: 8px;
    }
    .pages-image-frame {
      position: relative; display: block; max-width: 100%; margin: 0.6em 0;
    }
    .pages-image-frame .pages-image { margin: 0; width: 100%; }
    .pages-image-resize {
      position: absolute; right: -5px; top: 50%; width: 10px; height: 36px;
      transform: translateY(-50%); border: 0; border-radius: 4px; padding: 0;
      background: var(--ink-soft); cursor: ew-resize; opacity: 0;
    }
    .pages-image-frame:hover .pages-image-resize,
    .pages-image-frame.is-selected .pages-image-resize { opacity: 1; } @media (hover: none) { .pages-image-resize { opacity: 1; } }
    .pages-image-resize:focus-visible { opacity: 1; outline: var(--focus-stroke); outline-offset: 2px; }
    .pages-image-caption {
      display: block; width: 100%; box-sizing: border-box; margin: 4px 0 0; padding: 4px 0;
      border: 0; background: transparent; color: var(--muted); font: inherit; font-size: 0.92em; text-align: center;
    }
    .pages-image-caption::placeholder { color: var(--faint); }
    .pages-image-caption:focus { outline: none; color: var(--ink); }
    .pages-image-caption[hidden] { display: none; }
    .pages-image.is-broken {
      padding: 12px; color: var(--muted);
      background: var(--content-field, color-mix(in srgb, var(--ink) 3.5%, var(--paper)));
    }
    .pages-columns {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(0, 1fr));
      gap: 16px; margin: 0.35em 0;
    }
    .pages-column { position: relative; min-width: 0; padding-left: 48px; }
  }
  .pages-column-resize, .pages-col-resize {
    position: absolute; top: 0; width: 8px; height: 100%;
    border: 0; padding: 0; background: transparent; cursor: col-resize; opacity: 0;
  }
  .pages-column-resize { right: -12px; z-index: 2; }
  .pages-column-resize::after, .pages-col-resize::after {
    content: ""; position: absolute; left: 3px; width: 2px; border-radius: 1px;
    background: var(--ink-soft);
  }
  .pages-column-resize::after { top: 8px; bottom: 8px; }
  .pages-column:hover > .pages-column-resize, .pages-table :is(th, td):hover .pages-col-resize,
  :is(.pages-column-resize, .pages-col-resize):focus-visible { opacity: 1; }
  :is(.pages-column-resize, .pages-col-resize):focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  @media (hover: none) { .pages-column-resize, .pages-col-resize { opacity: 1; } }
  .pages-column:last-child > .pages-column-resize { display: none; }
  .pages-editor-host .ProseMirror mark[data-pages-wash] {
    color: inherit; border-radius: 3px;
    padding: 0.05em 0.16em; margin: 0 -0.04em;
    box-decoration-break: clone; -webkit-box-decoration-break: clone;
  }
  ${TONE_RULES}
  .pages-editor-host .ProseMirror [data-pages-ink] { color: var(--pages-tone); }
  .pages-editor-host .ProseMirror [data-pages-wash] { background: var(--pages-soft); }
  .pages-tone[data-pages-tone] { color: var(--pages-tone); background: var(--pages-soft); }
  .pages-tone-strip { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 4px 8px; }
  .pages-tone-strip + .pages-menu-label { padding-top: 4px; border-top: 1px solid var(--line); }
  .pages-tone {
    width: 22px; height: 22px; padding: 0; border-radius: 6px; cursor: pointer;
    border: 1px solid var(--line); background: var(--paper); color: var(--ink);
    font: inherit; font-size: 11px; font-weight: 600; line-height: 20px;
    display: grid; place-items: center;
    transition: border-color var(--dur-hover, 130ms) var(--ease-quint);
  }
  .pages-tone::before { content: "A"; }
  .pages-tone:hover { border-color: var(--line-strong); }
  .pages-tone:focus-visible { outline: none; box-shadow: var(--focus-stroke); }
  .pages-tone.is-on { border-color: var(--ink); }
  .pages-editor-host .ProseMirror code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.88em; background: var(--content-field, color-mix(in srgb, var(--rail) 80%, var(--paper)));
    padding: 0.12em 0.34em; border-radius: 4px;
  }
  .pages-link-preview {
    position: fixed; z-index: 46; display: flex; align-items: center; gap: 4px;
    max-width: min(320px, calc(100vw - 24px)); padding: 4px 8px 4px 12px; border-radius: 10px;
    background: var(--paper); box-shadow: var(--shadow-raised); color: var(--ink);
  }
  .pages-link-preview span {
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    font-size: 12px; color: var(--muted);
  }
  .pages-link-preview button {
    height: 26px; padding: 0 8px; border: 0; border-radius: 6px;
    background: transparent; color: var(--ink); font: inherit; font-size: 12px; cursor: pointer;
  }
  .pages-link-preview button:hover { background: var(--nav-hover); }
  .pages-slash[hidden], .pages-pop[hidden], .pages-more-menu[hidden],
  .pages-move-menu[hidden], .pages-block-handle[hidden], .pages-block-menu[hidden],
  .pages-block-ghost[hidden],
  .pages-create-menu[hidden] { display: none; }
  .pages-slash:not([hidden]), .pages-pop:not([hidden]), .pages-more-menu:not([hidden]), .pages-block-menu:not([hidden]), .pages-create-menu:not([hidden]) {
    animation: craft-drop var(--dur-move) var(--ease-quint);
  }
  /* What went wrong, or what to know, has its own line at the foot: it never lies over what is being written. */
  .pages-note { flex: none; margin: 0; padding: 8px 24px 12px; font-size: 12px; line-height: 1.6; text-align: center; color: var(--muted); overflow-wrap: anywhere; &.is-error { color: var(--red); } }
  [data-pages-list-note] { padding-inline: 12px; text-align: start; }
  /* A document asked for that cannot be read (gone, not allowed): its place says so, with only the way back to the list. */
  [data-pages-stage-workspace][data-missing] :is([data-pages-pane="editor"], .pages-editor-tools, .pages-pager) { display: none; }
  [data-pages-stage-workspace][data-missing] .pages-note { margin-block-start: 48px; font-size: 13px; }
  /* A star is a mark, not a warning: filled in the ink of the page. */
  :is([data-pages-star-editor], .pages-star).is-on { color: var(--amber); svg { fill: currentColor; } }
  .plugin-stage-list .mw-empty { max-width: min(100%, 30em); padding: 8px 8px 16px; }
  .pages-search-empty { margin: 0 0 12px; font-size: 12px; color: var(--muted); }
  .pages-doc-row {
    display: flex; align-items: center; border-radius: 8px;
    transition: background-color 130ms var(--ease-quint),
      box-shadow 130ms var(--ease-quint);
  }
  .pages-doc-cell { flex: 1 1 auto; min-width: 0; display: flex; }
  .pages-doc-cell > .mw-stage-entry { flex: 1; min-width: 0; width: 100%; background: transparent; }
  body.immersive-workbench [data-pages="directory"] .pages-doc-row:hover {
    background: var(--nav-hover);
    box-shadow: var(--lift-1);
  }
  body.immersive-workbench [data-pages="directory"] .pages-doc-row.is-selected,
  body.immersive-workbench [data-pages="directory"] .pages-doc-row:has(.mw-stage-entry.is-selected) {
    background: var(--nav-active);
    box-shadow: none;
  }
  /* Picked together with ⌘ / Ctrl, Shift or Space, for the bar at the foot and the context actions. */
  body.immersive-workbench [data-pages="directory"] .pages-doc-row.is-picked { background: var(--nav-active); box-shadow: none; }
  body.immersive-workbench [data-pages="directory"] .pages-doc-row:is(.is-selected, [aria-selected="true"]) .mw-stage-entry,
  body.immersive-workbench [data-pages="directory"] .pages-doc-row:hover .mw-stage-entry {
    background: transparent;
  }
  body.immersive-workbench [data-pages="directory"] .mw-stage-entry:focus-visible,
  [data-pages="directory"] .pages-folder-toggle:focus-visible,
  [data-pages="directory"] .pages-row-act:focus-visible,
  [data-pages="directory"] .pages-folder-actions button:focus-visible {
    outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, 1px);
  }
  [data-pages="directory"] .mw-stage-leading {
    display: flex; align-items: center; gap: 8px; min-width: 0;
  }
  .pages-doc-mark {
    display: grid; place-items: center; width: 18px; height: 18px; color: var(--mark-slate, var(--muted)); flex: none;
  }
  [data-pages="directory"] .pages-doc-mark svg { width: 16px; height: 16px; color: var(--muted); }
  body.immersive-workbench .plugin-stage-shell[data-pages][data-expanded="false"] > .plugin-stage-list[data-pages="directory"] {
    .pages-doc-row > .pages-doc-cell > .mw-stage-entry { padding-inline: 0 8px; }
    .pages-doc-row + .pages-doc-row { border-top: 1px solid var(--line); border-radius: 0; }
    .mw-stage-entry .mw-stage-leading strong { font-size: 14px; font-weight: 550; }
    .mw-stage-entry .plugin-stage-meta { font-size: 13px; }
    .pages-folder-row { padding-inline: 0; }
    .pages-row-actions { padding-inline-end: 0; }
    .pages-row-act svg { width: 16px; height: 16px; }
    @container plugin-stage (min-width: 641px) {
      padding: 32px max(46px, (100% - 700px) / 2) 56px;
      .pages-doc-row > .pages-doc-cell > .mw-stage-entry { min-height: 52px; }
    }
  }
  .pages-doc-row.is-dragging { opacity: .45; }
  /* The row's own buttons have their place after the date, so nothing gives way when they appear. */
  .pages-row-actions { display: flex; align-items: center; justify-content: flex-end; flex: none; min-width: 24px; padding-inline-end: 8px; }
  .pages-row-act-cell { display: inline-flex; align-items: center; }
  .pages-row-act {
    flex: none; width: 24px; height: 24px; margin: 0; padding: 0;
    border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer;
    opacity: 0; transition: opacity var(--dur-hover, 130ms) var(--ease-quint),
      color var(--dur-hover, 130ms) var(--ease-quint),
      background-color var(--dur-hover, 130ms) var(--ease-quint);
  }
  .pages-row-act svg { width: 14px; height: 14px; display: block; margin: 0 auto; }
  @media (pointer: coarse) { .pages-row-act { width: 44px; height: 44px; } }
  .pages-doc-row:hover .pages-row-act, .pages-doc-row:focus-within .pages-row-act,
  .pages-row-act.pages-star, .pages-row-act:focus-visible,
  .pages-row-act[aria-expanded="true"] { opacity: 1; } @media (hover: none) { .pages-row-act { opacity: 1; } }
  .pages-row-act:hover { color: var(--ink); background: var(--nav-hover); }
  .pages-move-menu:not([hidden]) {
    position: fixed; z-index: 40; inset: unset; margin: 0;
  }
  .pages-move-menu .mw-menu__item.is-current { font-weight: 600; }
  .pages-folder-group { margin-block-end: 12px; }
  /* A narrow pane: the version and the date go under the name they belong to. */
  @container plugin-stage (max-width: 560px) {
    body.immersive-workbench [data-pages="directory"] .mw-stage-entry { grid-template-columns: max-content minmax(0, 1fr); gap: 0 8px; }
    [data-pages="directory"] .mw-stage-leading { grid-column: 1 / -1; }
    body.immersive-workbench [data-pages="directory"] .mw-stage-entry .plugin-stage-meta { grid-column: 1; margin-inline-start: 26px; }
    [data-pages="directory"] .mw-entry-status { grid-column: 2; grid-row: 2; justify-self: start; }
    [data-pages-selection] .mw-btn [data-slot="button-label"] { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  }
  @container plugin-stage (max-width: 340px) {
    body.immersive-workbench [data-pages="directory"] .mw-stage-entry { grid-template-columns: minmax(0, 1fr); }
    [data-pages="directory"] .mw-entry-status {
      grid-column: 1; grid-row: auto; margin-inline-start: 26px; white-space: normal; overflow-wrap: anywhere; line-height: 1.4;
    }
  }
  @container plugin-stage (min-width: 761px) {
    .pages-folder-group { margin-block-end: 16px; }
  }
  .pages-folder-row {
    display: flex; align-items: center; gap: 4px;
    min-height: 34px; padding: 0 8px; border-radius: 8px; color: var(--muted);
    transition: background-color var(--dur-hover, 130ms) var(--ease-quint), color var(--dur-hover, 130ms) var(--ease-quint);
  }
  .pages-folder-row:hover { background: var(--nav-hover); color: var(--ink); }
  .pages-folder-cell { flex: 1 1 auto; min-width: 0; display: flex; }
  .pages-folder-toggle {
    flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 6px;
    height: 34px; padding: 0; border: 0; border-radius: 6px;
    background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer;
  }
  .pages-folder-toggle strong { font-size: 12px; font-weight: var(--weight-title, 600); color: var(--ink-soft); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pages-folder-toggle small { font-size: 11px; color: var(--faint); font-variant-numeric: tabular-nums; }
  .pages-folder-toggle .mw-collection-caret { display: inline-grid; place-items: center; flex: none; }
  .pages-folder-toggle .mw-collection-caret svg { width: 14px; height: 14px; transform: rotate(0deg); transition: transform var(--dur-move, 250ms) var(--ease-quint); }
  .pages-folder-group[data-folder-open="false"] .pages-folder-toggle .mw-collection-caret svg { transform: rotate(-90deg); }
  .pages-folder-group .pages-folder-empty-row[hidden],
  .pages-folder-group .pages-doc-row[hidden] { display: none; }
  .pages-folder-group.is-drop > .pages-folder-row {
    background: var(--nav-active); color: var(--ink);
  }
  .pages-folder-actions { display: flex; gap: 4px; margin-left: auto; opacity: 0;
    transition: opacity var(--dur-hover, 130ms) var(--ease-quint);
  }
  .pages-folder-row:hover .pages-folder-actions,
  .pages-folder-row:focus-within .pages-folder-actions { opacity: 1; } @media (hover: none) { .pages-folder-actions { opacity: 1; } }
  .pages-folder-actions button {
    width: 22px; height: 22px; padding: 0; border: 0; border-radius: 6px;
    background: transparent; color: var(--muted); cursor: pointer; display: grid; place-items: center;
  }
  .pages-folder-actions button svg { width: 12px; height: 12px; }
  .pages-folder-actions button:hover { background: var(--nav-hover); color: var(--ink); }
  .pages-version-pickers { display: flex; flex-wrap: wrap; gap: 12px; }
  .pages-version-diff p { margin: 0; }
  .pages-version-diff ul { padding: 0; margin: 0; list-style: none; }
  .pages-version-block { display: grid; gap: 6px; padding-block: 14px; border-top: 1px solid var(--line); }
  .pages-version-block > small { font-size: 12px; color: var(--muted); }
  .pages-version-block > :is(del, ins) { padding: 6px 10px; border-radius: 8px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
  .pages-version-block > del { background: var(--red-soft); color: var(--red); }
  .pages-version-block > ins { background: var(--green-soft); text-decoration: none; }
  .mw-dialog.pages-word { width: min(560px, calc(100vw - 32px)); }
  .pages-word [data-pages-word-status] { margin: 0; }
  .pages-word-preview {
    max-height: min(46vh, 420px); overflow: auto; padding: 24px 28px; border-radius: 10px;
    background: var(--content-field, var(--rail)); font-size: 13px; line-height: 1.7; overflow-wrap: anywhere;
  }
  .pages-word-preview :is(h1, h2, h3) { font-size: 15px; line-height: 1.4; margin: 1.2em 0 0.4em; }
  .pages-word-preview > h1 { font-size: 18px; margin-top: 0; }
  .pages-word-preview :is(p, ul, ol, table, pre) { margin: 0 0 0.7em; }
  .pages-word-preview img { max-width: 100%; height: auto; }
  .pages-word-preview :is(td, th) { padding: 4px 8px; border: 1px solid var(--line); text-align: left; }
  .mw-dialog.pages-template-dialog { width: min(600px, calc(100vw - 32px)); container: pages-templates / inline-size; }
  .mw-dialog.pages-template-save { width: min(420px, calc(100vw - 32px)); }
  .pages-template-name { display: grid; gap: 6px; }
  .pages-template-groups { display: grid; gap: 20px; }
  .pages-template-group { display: grid; gap: 8px; }
  .pages-template-group[data-source=builtin] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .pages-template-group > h3 { grid-column: 1 / -1; margin: 0; font-size: 12px; font-weight: 500; color: var(--muted); }
  :is(.pages-template-group > p, .pages-template-manage) { margin: 0; font-size: 13px; line-height: 1.6; color: var(--muted); }
  .pages-template-manage { margin-top: -8px; }
  .pages-template-row { display: flex; align-items: center; min-width: 0; border: 1px solid var(--line); border-radius: 10px; transition: background var(--dur-hover, 130ms) var(--ease-quint); }
  .pages-template-row:hover { background: var(--nav-hover); }
  .pages-template-row > .pages-template-item { flex: 1; min-width: 0; border-color: transparent; background: transparent; box-shadow: none; }
  .pages-template-tools { display: flex; flex: none; padding-right: 8px; color: var(--muted); }
  @container pages-templates (max-width: 460px) { .pages-template-group[data-source=builtin] { grid-template-columns: minmax(0, 1fr); } }
  .pages-template-item {
    display: flex; flex-direction: row; align-items: center; gap: 12px;
    width: 100%; height: auto; min-height: 48px; padding: 8px 12px; text-align: left;
  }
  .pages-template-mark {
    display: grid; place-items: center; width: 32px; height: 32px; flex: none;
    border-radius: 8px; background: var(--content-field, var(--rail)); color: var(--mark-slate, var(--muted));
  }
  .pages-template-item svg, .pages-template-mark svg { width: 16px; height: 16px; }
  .pages-template-item > span:nth-child(2) { display: flex; flex: 1; flex-direction: column; gap: 4px; min-width: 0; }
  .pages-template-item :is(strong, em) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pages-template-item > .mw-badge { flex: none; align-self: center; }
  .pages-template-item strong { font-weight: inherit; }
  .pages-template-item em { font-size: 12px; color: var(--muted); font-style: normal; font-weight: 400; }
  dialog.mw-dialog.creative-confirm { width: min(360px, calc(100vw - 32px)); }
  .creative-confirm .mw-form__body p { margin: 0; font-size: 13px; line-height: 1.5; color: var(--ink); overflow-wrap: anywhere; }
  body.immersive-workbench .plugin-stage-workspace > .pages-workspace { flex: 1; min-height: 0; }
  .pages-block-handle {
    position: fixed; z-index: 12; display: inline-flex; gap: 0; width: 44px; height: 24px;
    margin: 0; padding: 0; pointer-events: auto;
  }
  .pages-block-handle:not([hidden]) {
    animation: craft-fade-in var(--dur-hover) var(--ease-quint);
  }
  .pages-block-handle.is-caret { opacity: 0.85; }
  /* A resting selection is not an invitation to move the first paragraph. */
  [data-pages-stage-workspace]:not(:has(.ProseMirror:focus-within)) .pages-block-handle.is-caret:not(.has-note, :focus-within) {
    opacity: 0; pointer-events: none;
  }
  .pages-block-handle.is-caret:hover,
  .pages-block-handle.is-caret:focus-within { opacity: 1; }
  .pages-block-handle button {
    width: 22px; height: 24px; padding: 0; border: 0; border-radius: 4px;
    background: transparent; color: var(--ink-soft); cursor: grab; display: grid; place-items: center;
  }
  .pages-block-handle [data-pages-plus] { cursor: pointer; }
  .pages-block-handle [data-pages-grip] { touch-action: none; }
  html.is-pages-dragging { user-select: none; }
  html.is-pages-dragging, html.is-pages-dragging * { cursor: grabbing !important; }
  .pages-block-handle button svg { width: 16px; height: 16px; }
  .pages-block-handle button:hover { background: var(--nav-hover); color: var(--ink); }
  .pages-block-handle.has-note [data-pages-grip] { position: relative; }
  .pages-block-handle.has-note [data-pages-grip]::after {
    content: ""; position: absolute; top: 3px; right: 3px; width: 5px; height: 5px;
    border-radius: 50%; background: var(--ink-soft);
  }
  .pages-block-menu {
    position: fixed; z-index: 40; inset: unset; margin: 0; min-width: 176px;
    max-height: min(60vh, 420px); overflow: auto;
  }
  .pages-block-menu .mw-menu__item.is-on,
  .pages-block-menu .pages-tone.is-on { background: var(--nav-hover); }
  .pages-block-menu .mw-menu__item[data-pages-menu-open] > span { flex: 1; }
  .pages-block-menu .mw-menu__item[data-pages-menu-open]::after {
    content: ""; width: 6px; height: 6px; flex: none; opacity: 0.7;
    border-right: 1.5px solid currentColor; border-top: 1.5px solid currentColor;
    transform: rotate(45deg);
  }
  .pages-menu-label {
    margin: 8px 12px 4px; font-size: 11px; font-weight: 500; color: var(--faint); letter-spacing: 0.02em;
  }
  .pages-editor-host .ProseMirror-gapcursor { display: none; pointer-events: none; position: absolute; }
  .pages-editor-host .ProseMirror-gapcursor::after {
    content: ""; display: block; position: absolute; top: -2px; width: 22px;
    border-top: 1.5px solid var(--ink);
    animation: none;
  }
  .pages-editor-host .ProseMirror-focused .ProseMirror-gapcursor { display: block; }
  .pages-native-drop {
    border-color: var(--ink-soft) !important; border-radius: 2px;
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--ink-soft) 18%, transparent);
  }
  .pages-drag-count {
    position: absolute; top: -8px; right: -8px; min-width: 18px; height: 18px; padding: 0 4px;
    border-radius: 9px; background: var(--ink-soft); color: var(--paper);
    font-size: 11px; font-weight: 600; display: grid; place-items: center;
  }
  .pages-block-ghost.is-copy::after {
    content: "+"; position: absolute; top: -8px; left: -8px; width: 18px; height: 18px;
    border-radius: 9px; background: var(--ink-soft); color: var(--paper);
    font-size: 13px; font-weight: 600; display: grid; place-items: center;
  }
  .pages-block-ghost {
    position: fixed; left: 0; top: 0; z-index: 28; pointer-events: none;
    margin: 0; padding: 0; min-height: 0; border-radius: 6px;
    background: var(--content-paper, var(--paper)); color: var(--content-ink, var(--ink));
    box-shadow: var(--shadow-raised); opacity: 0.96; will-change: transform;
    transition: none;
  }
  .pages-block-ghost.pages-editor-host { position: fixed; }
  .pages-block-ghost .ProseMirror { min-height: 0; padding: 0; }
  .pages-block-ghost .ProseMirror > :first-child { margin-top: 0; }
  .pages-block-ghost .ProseMirror > :last-child { margin-bottom: 0; }
  .pages-editor-host > .pages-drag-source { position: absolute; top: 0; left: 0; width: 100%; visibility: hidden; pointer-events: none; }
  .pages-drag-preview { pointer-events: none; user-select: none; }
  .pages-editor-host .pages-drag-preview .pages-drag-slot {
    color: transparent !important; border-radius: 5px;
    background: color-mix(in srgb, var(--ink-soft) 8%, transparent);
    outline: 1px dashed color-mix(in srgb, var(--ink-soft) 30%, transparent);
    outline-offset: -1px;
  }
  .pages-drag-slot > *, .pages-drag-slot::before, .pages-drag-slot::marker { visibility: hidden; }
  .pages-insert-line {
    display: block; width: 100%; height: 8px; margin: 0; padding: 0; border: 0;
    background: transparent; cursor: text; position: relative;
  }
  .pages-insert-line::after {
    content: ""; position: absolute; left: 0; right: 8px; top: 3px; height: 2px; border-radius: 1px;
    background: color-mix(in srgb, var(--ink-soft) 45%, transparent); opacity: 0;
    transition: opacity 130ms var(--ease-quint);
  }
  .pages-insert-line:hover::after { opacity: 1; }
  .pages-provisional {
    display: block; min-height: 1.7em; margin: 0.15em 0; padding: 1px 0;
    outline: none; caret-color: var(--content-ink, var(--ink)); color: var(--ink);
  }
  .pages-provisional:empty::before {
    content: attr(data-placeholder); color: var(--faint); pointer-events: none;
  }
  .pages-find {
    position: fixed; z-index: 45; top: 72px; right: 16px;
    display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
    max-width: calc(100vw - 32px);
    padding: 8px 8px; border-radius: 10px;
    background: var(--paper); box-shadow: var(--shadow-raised); color: var(--ink);
  }
  .pages-find input { width: 140px; }
  .pages-find button {
    height: 28px; padding: 0 8px; border: 0; border-radius: 6px;
    background: transparent; color: var(--ink); font: inherit; font-size: 12px; cursor: pointer;
  }
  .pages-find button:hover { background: var(--nav-hover); }
  .pages-find-count { font-size: 12px; color: var(--faint); }
  .pages-find-hit { background: var(--hue-yellow-soft, var(--content-hover)); border-radius: 2px; }
  .pages-find-hit.is-current { background: color-mix(in srgb, var(--ink-soft) 28%, transparent); }
  .pages-slash, .pages-pop {
    position: fixed; z-index: 50; min-width: 280px; max-width: min(320px, calc(100vw - 24px)); max-height: min(380px, calc(100dvh - 16px)); overflow: auto;
    padding: 8px; border-radius: 10px;
    background: var(--paper); box-shadow: var(--shadow-raised);
    color: var(--ink);
  }
  .pages-slash-group {
    margin: 8px 12px 4px; font-size: 11px; font-weight: 500; color: var(--faint); letter-spacing: 0.02em;
  }
  .pages-slash-group:first-child { margin-top: 4px; }
  .pages-slash-item {
    display: grid; grid-template-columns: 36px minmax(0, 1fr); align-items: center; gap: 8px;
    width: 100%; padding: 4px 8px; border: 0; border-radius: 6px;
    background: transparent; color: var(--ink); text-align: left; cursor: pointer;
  }
  .pages-slash-icon {
    display: grid; place-items: center; width: 36px; height: 36px; border-radius: 8px;
    background: var(--content-field, var(--rail)); color: var(--ink);
  }
  .pages-slash-icon svg { width: 16px; height: 16px; }
  .pages-slash-copy { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .pages-slash-item strong { font-size: 15px; font-weight: 500; }
  .pages-slash-item .pages-slash-hint { color: var(--faint); font-size: 12px; font-style: normal; font-weight: 400; }
  .pages-slash-item.is-on, .pages-slash-item:hover { background: var(--nav-hover); }
  .pages-slash > p, .pages-pop > p { margin: 8px 12px; font-size: 12px; color: var(--muted); }
  .pages-pop { display: flex; flex-direction: column; gap: 8px; }
  .pages-pop label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }
  .pages-pop textarea, .pages-pop input, .pages-pop select { width: 100%; }
  .pages-pop-actions { display: flex; justify-content: flex-end; gap: 8px; }
  .pages-pop .pages-pop-error { color: var(--red); }
  /* Same waiting dot the platform puts beside a cut-short result: it qualifies the answer, it is not a failure. */
  .pages-pop > p[data-pages-truncated] { display: flex; align-items: baseline; gap: 8px; color: var(--ink-soft); }
  .pages-pop > p[data-pages-truncated]::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--amber); transform: translateY(-1px); }
  .pages-ai-items { display: grid; gap: 6px; margin: 0; padding: 0 0 0 20px; font-size: 12px; color: var(--muted); }
  .pages-ai-items > li { padding-left: 2px; }
  .pages-landing-preview p { margin: 0 12px; }
  .pages-landing-flash { position: fixed; z-index: 40; width: 2px; border-radius: 1px; background: var(--accent); opacity: 0; pointer-events: none; animation: pages-landing-flash 640ms var(--ease-quint); }
  .pages-landing-aim { position: fixed; z-index: 40; width: 2px; border-radius: 1px; background: var(--accent); pointer-events: none; }
  @keyframes pages-landing-flash { 25%, 60% { opacity: 1; } }
  ::highlight(pages-landing) { background: var(--accent-soft); }
  .pages-pop.is-docked { position: static; min-width: 0; max-width: none; max-height: none; padding: 0; overflow: visible; background: none; box-shadow: none; animation: none; }
  .pages-comment {
    color: inherit;
    background: linear-gradient(transparent 52%, color-mix(in srgb, var(--amber) 21%, transparent) 52%);
    box-shadow: inset 0 -1px var(--amber);
    border-radius: 2px;
  }
  .pages-comment-preview {
    position: fixed; z-index: 46; display: flex; align-items: flex-start; gap: 8px;
    max-width: min(320px, calc(100vw - 24px)); padding: 8px 8px 8px 12px; border-radius: 10px;
    background: var(--paper); box-shadow: var(--shadow-raised); color: var(--ink);
  }
  .pages-comment-preview p {
    margin: 0; min-width: 0; font-size: 13px; line-height: 1.45; color: var(--ink);
  }
  .pages-comment-preview button {
    flex: none; height: 26px; padding: 0 8px; border: 0; border-radius: 6px;
    background: transparent; color: var(--ink); font: inherit; font-size: 12px; cursor: pointer;
  }
  .pages-comment-preview button:hover { background: var(--nav-hover); }
  .pages-mention {
    color: var(--ink-soft); font-weight: 600; cursor: pointer;
    background: color-mix(in srgb, var(--ink-soft) 10%, transparent);
    border-radius: 4px; padding: 0 4px;
  }
  .pages-quote {
    position: relative; margin: 0.7em 0; padding: 4px 0 4px 16px;
  }
  .pages-quote::before {
    content: ""; position: absolute; left: 0; top: 0.2em; bottom: 0.2em; width: 3px; border-radius: 2px;
    background: var(--ink-soft);
  }
  .pages-callout {
    display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 12px; align-items: start;
    margin: 0.35em 0; padding: 12px 16px; border-radius: 8px;
    background: var(--hue-cyan-soft, color-mix(in srgb, var(--hue-cyan) 10%, var(--paper)));
    color: var(--ink);
  }
  .pages-callout-mark {
    display: grid; place-items: center; width: 22px; height: 22px; margin-top: 1px; color: var(--hue-cyan, var(--muted));
  }
  .pages-callout-mark svg { width: 16px; height: 16px; display: block; }
  .pages-callout-body > :first-child { margin-top: 0; }
  .pages-callout-body > :last-child { margin-bottom: 0; }
  .pages-callout[data-pages-callout] {
    background: var(--pages-soft, var(--hue-cyan-soft));
    .pages-callout-mark { color: var(--pages-tone, var(--hue-cyan)); }
  }
  .pages-callout-mark[data-pages-callout-pick] {
    border: 0; padding: 0; background: transparent; cursor: pointer; border-radius: 6px;
    transition: background var(--dur-hover, 130ms) var(--ease-quint);
  }
  .pages-callout-mark[data-pages-callout-pick]:hover { background: color-mix(in srgb, var(--ink) 9%, transparent); }
  .pages-callout-mark[data-pages-callout-pick]:focus-visible { outline: none; box-shadow: var(--focus-stroke); }
  .pages-icon-grid { display: grid; grid-template-columns: repeat(6, 1fr); gap: 4px; padding: 0 4px 8px; }
  .pages-icon-pick {
    width: 26px; height: 26px; padding: 0; border-radius: 6px; cursor: pointer;
    border: 1px solid transparent; background: transparent; color: var(--muted);
    display: grid; place-items: center;
    transition: background var(--dur-hover, 130ms) var(--ease-quint);
  }
  .pages-icon-pick svg { width: 16px; height: 16px; display: block; }
  .pages-icon-pick:hover { background: var(--nav-hover); color: var(--ink); }
  .pages-icon-pick:focus-visible { outline: none; box-shadow: var(--focus-stroke); }
  .pages-icon-pick.is-on { border-color: var(--ink); color: var(--ink); }
  .pages-task-list { margin: 0 0 0.7em; }
  .pages-task-item, li.pages-task-item { display: flex; gap: 8px; align-items: flex-start; }
  .pages-task-item input[type="checkbox"] { width: 16px; height: 16px; margin: .45em 0 0; accent-color: var(--green); }
  .pages-task-item.is-checked .pages-task-content { color: var(--muted); text-decoration: line-through; }
  .pages-editor-host .ProseMirror pre.pages-code {
    margin: 0; padding: 12px 16px 12px; border-radius: 0 0 8px 8px;
    background: var(--content-field, color-mix(in srgb, var(--ink) 4%, var(--paper)));
    overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 13px;
    line-height: 1.6; tab-size: 2;
  }
  .pages-editor-host .ProseMirror pre.pages-code code {
    background: none; padding: 0; border-radius: 0; font-size: inherit;
  }
  .pages-code-block { margin: 0.5em 0; }
  /* A real strip above the code, not an overlay: the language stays readable without hovering. */
  .pages-code-bar {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 4px 8px 4px 8px; border-radius: 8px 8px 0 0;
    background: color-mix(in srgb, var(--ink) 6%, var(--content-field, var(--paper)));
    border-bottom: 1px solid color-mix(in srgb, var(--ink) 6%, transparent);
    user-select: none;
  }
  .pages-code-language {
    width: auto; height: 22px; padding: 0 4px; border: 0; border-radius: 5px; cursor: pointer;
    background: transparent; color: var(--muted);
    font: inherit; font-size: 11px; letter-spacing: 0.01em;
  }
  .pages-code-language:hover { color: var(--ink); background: var(--nav-hover); }
  .pages-code-language:focus-visible { outline: none; box-shadow: var(--focus-stroke); }
  .pages-code-copy {
    width: 22px; height: 22px; padding: 0; border: 0; border-radius: 5px; cursor: pointer;
    background: transparent; color: var(--faint); display: grid; place-items: center;
    opacity: 0; transition: opacity var(--dur-hover, 130ms) var(--ease-quint);
  }
  .pages-code-block:hover .pages-code-copy,
  .pages-code-copy:focus-visible, .pages-code-copy[data-copy] { opacity: 1; } @media (hover: none) { .pages-code-copy { opacity: 1; } }
  .pages-code-copy svg { width: 14px; height: 14px; }
  .pages-code-copy:hover { color: var(--ink); background: var(--nav-hover); }
  .pages-code-copy:focus-visible { outline: none; box-shadow: var(--focus-stroke); }
  .pages-code-copy[data-copy=done] { color: var(--hue-green); }
  .pages-editor-host .ProseMirror {
    .hljs-comment, .hljs-quote {
      color: var(--faint); font-style: italic;
    }
    :is(.hljs-keyword, .hljs-literal, .hljs-type, .hljs-built_in, .hljs-selector-tag) {
      color: var(--hue-purple);
    }
    :is(.hljs-string, .hljs-regexp, .hljs-addition, .hljs-char.escape_) {
      color: var(--hue-green);
    }
    :is(.hljs-number, .hljs-symbol, .hljs-bullet) { color: var(--hue-orange); }
    :is(.hljs-title, .hljs-section, .hljs-selector-id, .hljs-class) { color: var(--hue-blue); }
    :is(.hljs-attr, .hljs-attribute, .hljs-property, .hljs-variable, .hljs-template-variable) {
      color: var(--hue-cyan);
    }
    :is(.hljs-name, .hljs-tag, .hljs-selector-class) { color: var(--hue-red); }
    :is(.hljs-meta, .hljs-doctag, .hljs-params) { color: var(--hue-brown); }
    .hljs-deletion { color: var(--hue-red); }
    :is(.hljs-emphasis) { font-style: italic; }
    :is(.hljs-strong) { font-weight: 600; }
  }
  .pages-table {
    width: 100%; border-collapse: collapse; margin: 0 0 7px; font-size: 15px;
    line-height: 1.65; font-variant-numeric: tabular-nums;
    &:has([data-pages-colwidth]) { table-layout: fixed; }
    :is(th, td) {
      position: relative; border-bottom: 1px solid var(--content-line, var(--line)); padding: 7px 8px;
      min-width: 4em; vertical-align: top; overflow-wrap: anywhere;
      &:first-child { padding-left: 0; }
      &:last-child:not(:first-child) { padding-right: 0; text-align: end; }
    }
    @container plugin-stage (max-width: 544px) { font-size: 13px; }
  }
  .pages-editor-host .pages-table :is(td, th) p:last-child { margin-bottom: 0; }
  .pages-col-resize { right: -4px; z-index: 1; }
  .pages-col-resize::after { top: 4px; bottom: 4px; }
  .pages-table th { font-size: 13px; font-weight: 500; text-align: left; color: var(--muted); }
  .pages-toggle { display: flex; gap: 8px; margin: 0.45em 0; align-items: flex-start; }
  .pages-toggle-caret {
    flex: none; width: 22px; height: 22px; margin-top: 1px; padding: 0; border: 0; border-radius: 6px;
    background: transparent; color: var(--muted); cursor: pointer; display: grid; place-items: center;
  }
  .pages-toggle-caret svg {
    width: 14px; height: 14px;
    transition: transform var(--dur-hover, 130ms) var(--ease-quint);
  }
  .pages-toggle.is-open .pages-toggle-caret svg { transform: rotate(90deg); }
  .pages-toggle-caret:hover { background: var(--nav-hover); color: var(--ink); }
  .pages-toggle:not(.is-open) .pages-toggle-body > :not(:first-child) { display: none; }
  .pages-toggle-body > p:first-child { font-weight: 600; margin-bottom: 0.35em; }
  .pages-hr { border: 0; border-top: 1px solid var(--content-line, var(--line)); margin: 1.4em 0; }
  .pages-toc { margin: 0.6em 0 1em; padding: 0; color: var(--ink); }
  .pages-toc-label { margin: 0 0 8px; font-size: 12px; font-weight: 600; color: var(--muted); }
  .pages-toc ol { margin: 0; padding-left: 1.1em; }
  .pages-toc li { margin: 0.2em 0; color: var(--ink-soft, var(--ink)); }
  .pages-toc li[data-level="2"] { margin-left: 1em; }
  .pages-toc li[data-level="3"] { margin-left: 2em; }
  .pages-toc-jump {
    appearance: none; border: 0; background: transparent; padding: 0;
    color: inherit; font: inherit; text-align: left; cursor: pointer;
  }
  .pages-toc-jump:hover { color: var(--ink-soft); }
  .pages-toc-jump.is-on { color: var(--ink-soft); font-weight: 500; }
  .pages-card {
    display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 12px; align-items: start;
    margin: 0.35em 0; padding: 8px 12px;
    border-radius: 8px; background: var(--content-field, color-mix(in srgb, var(--ink) 3.5%, var(--paper)));
    cursor: pointer;
    transition: background-color 130ms var(--ease-quint);
  }
  :is(.pages-card, .pages-mention):focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  .pages-card:hover { background: var(--content-hover, color-mix(in srgb, var(--ink) 6%, var(--paper))); }
  .pages-card-mark {
    display: grid; place-items: center; width: 22px; height: 22px; margin-top: 1px; color: var(--muted);
  }
  .pages-card-mark svg { width: 16px; height: 16px; }
  .pages-card-body { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .pages-card-body strong { font-size: 15px; font-weight: 600; }
  .pages-card-body strong.is-placeholder, .pages-card-body .is-placeholder { color: var(--faint); font-weight: 500; }
  .pages-card-body span { font-size: 12px; color: var(--muted); }
  .pages-card-body p { margin: 0; font-size: 13px; color: var(--ink-soft, var(--ink)); }
  .pages-card--task.is-done { color: var(--ink-soft); }
  .pages-calendar { margin: 0.9em 0; padding: 4px 0 8px; }
  .pages-calendar header { font-size: 13px; font-weight: 600; margin-bottom: 12px; letter-spacing: -0.01em; }
  .pages-calendar-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }
  .pages-calendar-grid span {
    display: grid; place-items: center; height: 30px; border-radius: 8px; font-size: 12px; color: var(--muted);
  }
  .pages-calendar-grid span.is-weekday { height: 22px; font-size: 11px; color: var(--faint); }
  .pages-calendar-grid span.is-today { color: var(--ink); background: var(--content-select); }
  .pages-calendar-grid span.is-on {
    background: color-mix(in srgb, var(--ink-soft) 16%, transparent); color: var(--ink); font-weight: 600;
  }
  @container plugin-stage (max-width: 760px) {
    .pages-editor-host .ProseMirror .pages-columns { grid-template-columns: 1fr !important; }
  }
  /* A phone: the text takes the pane, and the gutter holds the grip alone. "/" still inserts a block. */
  @container plugin-stage (max-width: 640px) {
    .pages-block-handle { width: 20px; [data-pages-plus] { display: none; } }
  }
  @container plugin-stage (max-width: 544px) {
    .pages-block-handle, .pages-block-handle button { width: 16px; }
  }
  @media (max-height: 280px) {
    .pages-name { margin-top: 8px; font-size: 23px; }
    [data-pages-stage-workspace] .plugin-stage-detail-bar { padding-block: 4px; }
  }
  @media (prefers-reduced-motion: reduce) {
    [data-pages="workbench"] *,
    [data-pages="directory"] * { animation: none !important; transition: none !important; }
    .pages-editor-host .ProseMirror-gapcursor::after { animation: none !important; }
  }
`;

const PAGES_COMMENT_STYLES = `
  .pages-comments {
    container: page-comments / size;
    box-sizing: border-box; width: 100%; height: 100dvh; min-width: 0;
    display: flex; flex-direction: column; overflow: auto;
    color: var(--ink); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere;
    [hidden] { display: none !important; }
    :is(p, h2, figure, blockquote) { margin: 0; }
    .pages-comment-context { display: contents; }
    .pages-comment-context > header { flex: none; display: grid; gap: 10px; padding: 4px 16px 12px; }
    .pages-comment-document {
      display: flex; align-items: center; gap: 7px; min-width: 0; color: var(--ink-soft);
      svg { width: 15px; height: 15px; flex: none; color: var(--muted); }
      h2 { font: inherit; font-weight: var(--weight-control); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
    }
    [data-view-switch] { display: flex; min-width: 0; gap: 0; }
    [data-comment-mode] { flex: 1 1 0; min-width: 0; min-height: 32px; font-family: inherit; font-size: 14px; cursor: pointer; }
    :is([data-comment-discussion], [data-comment-notes]) {
      flex: 1 1 0; min-height: 86px; overflow: auto; padding: 0 16px 12px;
    }
    [data-comment-start] { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; }
    [data-comment-start][data-empty=true], [data-comment-notes]:has(> .pages-comment-empty) {
      min-height: 100%; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 10px;
    }
    [data-comment-notes]:has(> .pages-comment-empty) { min-height: 86px; }
    [data-comment-start]:not([data-empty=true]) .pages-comment-empty { display: none; }
    .pages-comment-empty {
      display: grid; gap: 5px; justify-items: center; text-align: center;
      max-width: 18em; padding-top: 8px; color: var(--muted); font-size: 12px; line-height: 1.65;
      > svg { width: 25px; height: 25px; margin-bottom: 7px; stroke-width: 1.6; }
      strong { color: var(--ink); font-size: 14px; font-weight: var(--weight-title); }
    }
    .mw-btn--link { min-height: 28px; font-size: 12px; gap: 4px; white-space: normal; }
    [data-comment-new] { margin-inline-start: auto; }
    [data-empty=true] [data-comment-new] { margin: 0; }
    [data-comment-picker] {
      min-width: 0; max-width: 100%;
      summary {
        display: flex; align-items: center; gap: 6px; width: fit-content; min-height: 28px;
        color: var(--ink-soft); font-size: 12px; font-weight: var(--weight-control); cursor: pointer;
        svg { width: 13px; height: 13px; }
        &::-webkit-details-marker { display: none; }
      }
      &[open] { flex-basis: 100%; }
      &[open] summary svg { transform: rotate(180deg); }
      nav { display: grid; gap: 2px; padding-block: 4px; }
      nav .mw-btn {
        justify-content: flex-start; display: block; padding: 6px 10px; min-width: 0; text-align: start;
        text-overflow: ellipsis; overflow: hidden; white-space: nowrap; color: var(--ink-soft);
        &:hover { background: var(--nav-hover); text-decoration: none; }
        &[aria-current="true"] { color: var(--ink); background: var(--nav-active); }
      }
    }
    [data-comment-anchor], [data-comment-notes] label > span, article blockquote {
      display: block; padding-inline-start: 10px; border-inline-start: 2px solid var(--line-strong);
      color: var(--muted); font-size: 12px; line-height: 1.55;
    }
    [data-comment-quote], [data-comment-notes] label > span { white-space: pre-wrap; }
    [data-comment-anchor] {
      margin: 10px 0 6px; border-color: var(--accent);
      blockquote { max-height: 7.75em; overflow: auto; color: var(--ink-soft); }
      figcaption:has(> :not([hidden])) { margin-top: 4px; }
    }
    [data-comment-messages] { color: var(--muted); }
    [data-comment-messages] article {
      padding: 12px 0; color: var(--ink);
      header { display: flex; align-items: center; gap: 8px; font-size: 12px; }
      time { flex: 1; color: var(--muted); font-size: 11px; }
      blockquote { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin: 4px 0; }
      p { white-space: pre-wrap; line-height: 1.65; }
    }
    article + article { border-top: 1px solid var(--line); }
    [data-comment-run]:not(:empty), [data-comment-scope], [data-comment-unsaved], [data-comment-failure] {
      color: var(--muted); font-size: 12px; padding-bottom: 8px;
    }
    [data-comment-failure] { margin: 0 18px; color: var(--red); }
    [data-comment-form] { flex: none; padding: 6px 16px 16px; }
    :is([data-comment-scope], [data-comment-unsaved]) { flex: none; margin-inline: 16px; }
    [data-comment-discussion][hidden] ~ :is([data-comment-scope], [data-comment-unsaved]) { display: none; }
    [data-comment-unsaved] { display: flex; align-items: center; gap: 6px; }
    .pages-comment-composer {
      background: var(--control-fill); border-radius: 16px; border: 1px solid var(--line);
      padding: 9px 8px 7px;
      &:has([data-comment-draft]:focus) {
        border-color: var(--control-ring);
        @media (forced-colors: active) { outline: 2px solid Highlight; outline-offset: 1px; }
      }
      [data-comment-draft] {
        display: block; width: 100%; box-sizing: border-box; min-height: 3.2em; max-height: min(26cqh, 13em);
        padding: 0 4px; background: transparent;
        font: inherit; line-height: 1.6; color: inherit; border: 0;
        /* The composer already shows focus at its edge. */
        &:focus { outline: none; box-shadow: none; background: transparent; }
        &::placeholder { color: var(--muted); }
      }
      [data-comment-replying] {
        display: flex; align-items: center; gap: 6px; margin-bottom: 6px; padding-inline-start: 8px;
        background: var(--surface-soft); border-radius: var(--r-control); color: var(--ink-soft); font-size: 12px;
        strong { flex: none; font-weight: var(--weight-control); }
        span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        button { width: 28px; height: 28px; min-height: 28px; }
      }
      footer { display: flex; gap: 6px; align-items: center; margin-top: 6px; }
      [data-comment-ai] {
        flex: none; gap: 0; padding: 0 7px; color: var(--ink-soft); white-space: nowrap;
        &:hover { background: var(--nav-hover); text-decoration: none; }
        &[aria-pressed=true] { color: var(--accent-strong); background: var(--nav-active); }
      }
      [data-comment-shortcut] { flex: 1; color: var(--muted); text-align: end; font-size: 11px; }
      [data-comment-send] { margin-inline-start: auto; border-radius: 50%; width: 32px; height: 32px; min-height: 32px; min-width: 32px; padding: 0; }
    }
    [data-comment-notes] article {
      padding: 12px 0;
      label { display: grid; gap: 10px; }
      textarea { width: 100%; min-height: 4.6em; --fit-max: 16em; font-size: 13px; line-height: 1.6; }
      footer { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
      .mw-btn { font-size: 12px; min-height: 30px; }
    }
  }
  @container page-comments (width < 300px) {
    .pages-comments :is(.pages-comment-context > header, [data-comment-discussion], [data-comment-notes], [data-comment-form]) { padding-inline: 12px; }
    .pages-comments [data-comment-shortcut]:not([data-waiting=true]) { display: none; }
  }
  @container page-comments (height < 360px) {
    .pages-comments {
      .pages-comment-context > header { gap: 6px; padding-block: 0 5px; }
      .pages-comment-empty > svg { display: none; }
      [data-comment-discussion], [data-comment-notes] { min-height: 44px; padding-bottom: 4px; }
      [data-comment-form] { padding-block: 4px 10px; }
      .pages-comment-composer [data-comment-draft] { min-height: 1.6em; }
    }
  }
  /* On failure keep the draft and recovery visible together. Let the heading scroll
     with the thread instead of pushing the editor below a short stacked panel. */
  @container page-comments (height < 360px) {
    .pages-comments:has(:is([data-comment-failure], [data-comment-scope]):not([hidden])):has([data-comment-form]:not([hidden])) {
      .pages-comment-context { display: block; flex: 1 1 0; min-height: 44px; overflow: auto; }
      /* Leave the mode switch, reply and editor three touch rows plus the form's insets. */
      [data-comment-failure] { flex: none; margin-inline: 12px; padding: 0; max-height: clamp(44px, 28cqh, 100cqh - 138px); overflow: auto; }
      [data-comment-error] { display: flex; align-items: start; gap: 6px; }
      .mw-failure-actions { flex: none; max-width: 50%; margin-top: 0; }
    }
  }
  /* A stacked panel can leave only 184px below the workbench title. Keep sending within reach. */
  @container page-comments (height < 300px) {
    .pages-comments {
      .pages-comment-context > header { grid-template-columns: minmax(0, 1fr) auto; align-items: center; }
      .pages-comment-document svg, .pages-comment-empty p { display: none; }
      [data-comment-mode] { padding-inline: 7px; flex: auto; }
      [data-comment-anchor] { display: flex; align-items: start; gap: 6px; margin-block: 5px; }
      [data-comment-anchor] figcaption { flex: none; max-width: 40%; }
      [data-comment-scope] { padding-bottom: 4px; }
      .pages-comment-composer {
        display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; padding: 3px 4px 3px 7px;
        [data-comment-replying] { grid-column: 1 / -1; }
        [data-comment-draft] { max-height: 2lh; }
        footer { margin-top: 0; gap: 3px; }
        [data-comment-shortcut] { display: none; }
        /* The disabled button already names the reason. Show it in the same slot
           as the send icon rather than consuming a third row of the panel. */
        [data-comment-shortcut][data-waiting=true] + [data-comment-send]:disabled {
          width: 70px; height: 44px; border-radius: var(--r-control); white-space: normal;
          font-size: 11px; line-height: 1.2; color: var(--muted); background: var(--surface-soft);
          svg { display: none; }
          &::before { content: attr(aria-label); }
        }
      }
    }
  }
  /* A narrow tool column has room for two controls across. Put the actions beside
     the reply and draft instead of squeezing the field between both actions. */
  @container page-comments (width < 260px) {
    .pages-comments {
      form[data-comment-form] { padding-inline: 4px; }
      [data-molis-failure-step] { padding-inline: 2px; }
      .pages-comment-composer {
        padding-inline: 2px;
        [data-comment-replying] { min-width: 0; gap: 2px; padding-inline-start: 4px; }
        [data-comment-ai] { padding-inline: 2px; min-width: 44px; }
        [data-comment-ai] span { display: none; }
      }
    }
  }
  @container page-comments (width < 260px) and (height < 300px) {
    .pages-comments .pages-comment-composer {
      grid-template-columns: minmax(0, 1fr) 24px 44px; column-gap: 2px;
      [data-comment-replying] { grid-column: 1 / 3; }
      [data-comment-draft] { grid-area: 2 / 1 / 3 / 3; }
      [data-comment-replying][hidden] + [data-comment-draft] { grid-row: 1 / 3; }
      footer { display: contents; }
      [data-comment-ai] { grid-area: 1 / 3; }
      [data-comment-send] { grid-area: 2 / 3; margin-inline: 0; justify-self: center; }
      &:has([data-comment-shortcut][data-waiting=true]) {
        [data-comment-draft] { grid-column-end: 2; }
        [data-comment-send] { grid-column: 2 / 4; }
      }
    }
  }
  @container page-comments (width < 185px) and (height < 300px) {
    .pages-comments .pages-comment-composer [data-comment-replying] {
      strong { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
      span { white-space: pre-wrap; max-height: 2lh; overflow: auto; text-overflow: clip; }
    }
  }
  @media (pointer: coarse) {
    .pages-comments[data-pages-comments] :is(button, summary, [data-comment-unsaved], [data-comment-replying] button) { min-height: 44px; min-width: 44px; }
    .pages-comments .pages-comment-composer [data-comment-send] { min-height: 44px; height: 44px; width: 44px; }
    .pages-comments[data-pages-comments] textarea[data-fit] { font-size: 16px; min-height: 44px; }
    /* Four touch rows fit in the shortest stack: mode, recovery, reply and send.
       Spend the remaining height on the thread, keeping each target at 44px. */
    @container page-comments (height < 230px) {
      .pages-comments:has([data-comment-form]:not([hidden])) {
        .pages-comment-context { display: block; flex: 1 1 0; min-height: 44px; overflow: auto; }
        .pages-comment-composer { padding-block: 0; }
        [data-comment-form] { padding-block: 2px 4px; }
        [data-comment-replying] { margin-bottom: 0; }
        [data-comment-draft] { max-height: 44px; line-height: 1.35; }
      }
    }
  }
`;

/** The import dialog's styles; composed into the Pages stylesheet by the package entry. */
const PAGES_IMPORT_STYLES = `
  .mw-dialog.pages-import-dialog { container: pages-import / inline-size; width: min(660px, calc(100vw - 32px)); max-width: calc(100vw - 32px); max-height: calc(100dvh - 48px); }
  .mw-dialog.pages-import-dialog > .mw-form { max-height: inherit; }
  .pages-import-fields { gap: 16px; }
  .pages-import-content h2 { margin: 0 0 8px; font-size: 24px; letter-spacing: -.02em; }
  .pages-import-content p { margin: 0; line-height: 1.6; }
  .pages-import-content header p, .pages-import-help, .pages-import-limit { color: var(--muted); font-size: 13px; }
  .mw-form.pages-import-content label.pages-import-field { display: flex; align-items: center; gap: 12px; font-size: 13px; white-space: nowrap; }
  .pages-import-field select { flex: 1; min-width: 0; }
  .mw-form.pages-import-content label.pages-import-drop { position: relative; display: flex; align-items: center; flex-direction: column; gap: 8px; padding: 24px 16px; border: 1px dashed var(--line-strong, var(--line)); border-radius: 10px; background: var(--rail); text-align: center; cursor: pointer; }
  .pages-import-drop svg { width: 20px; height: 20px; color: var(--muted); stroke-width: 1.6; }
  .pages-import-drop span, .pages-import-drop small { color: var(--muted); font-size: 12px; }
  .pages-import-drop input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
  .pages-import-drop:focus-within, .pages-import-drop.is-dragover { outline: 2px solid var(--ink); outline-offset: 2px; }
  .pages-import-drop:has(input:disabled) { opacity: .6; cursor: default; }
  .pages-import-status { font-size: 13px; color: var(--muted); }
  .pages-import-status:empty { display: none; }
  .pages-import-status.is-error { color: var(--red); }
  .pages-import-options { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 12px; font-size: 13px; }
  .pages-import-options .pages-import-field { max-width: 70%; }
  .pages-import-documents { border-top: 1px solid var(--line); }
  .pages-import-document { padding: 12px 0; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
  .mw-form.pages-import-content .pages-import-document > label { display: flex; align-items: baseline; gap: 12px; cursor: pointer; }
  .pages-import-document strong { font-size: 15px; }
  .pages-import-document > small { display: block; margin: 4px 0 8px 24px; color: var(--muted); font-size: 11px; }
  .pages-import-document details { margin-left: 24px; font-size: 12px; color: var(--muted); }
  .pages-import-document summary { cursor: pointer; }
  .pages-import-body { margin-top: 8px; max-height: 180px; overflow: auto; white-space: pre-wrap; color: var(--ink); line-height: 1.7; }
  .pages-import-warnings { margin: 8px 0; padding-left: 24px; color: var(--muted); font-size: 12px; line-height: 1.6; }
  .pages-import-content footer { flex-wrap: wrap; }
  .pages-import-content [hidden] { display: none !important; }
  @container pages-import (max-width: 488px) {
    .pages-import-content > :is(header, .mw-form__body, footer) { padding: 16px; }
    .pages-import-options { align-items: stretch; flex-direction: column; }
    .pages-import-options .pages-import-field { max-width: none; }
  }
`;

/** Pages' stylesheet: the workbench, import dialog, and comments. */
export const PAGES_STYLES = PAGES_BASE_STYLES + PAGES_IMPORT_STYLES + PAGES_COMMENT_STYLES;
