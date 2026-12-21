import { STAGE_DETAIL_BAR_STYLES } from "@molis-ai/molis-work-design-system";

/** Shared plugin stage: the list fills it; an open record takes it whole. */
export const PLUGIN_STAGE_STYLES = /* @__PURE__ */ (() => `
  .immersive-plugin-stage > .plugin-stage-shell,
  .tab-pane-body > .plugin-stage-shell {
    position: absolute; inset: 0; min-width: 0; min-height: 0; overflow: hidden;
    padding: 0; background: var(--paper);
  }
  .plugin-stage-shell [hidden] { display: none !important; }
  .plugin-stage-list {
    position: absolute; inset: 0; z-index: 0; overflow: auto; overscroll-behavior: contain;
    padding: 60px 24px 32px; background: var(--paper);
    .mw-collection-fold {
      margin: 0 0 12px; border: 0;
      > summary {
        display: flex; align-items: center; gap: 8px; height: 32px; min-height: 32px;
        padding: 0 8px; border-radius: 8px; color: var(--ink-soft); list-style: none; cursor: pointer;
        @media (pointer: coarse) { min-height: 44px; }
        &::-webkit-details-marker, &::marker { display: none; }
        &:hover { color: var(--ink); background: var(--nav-hover); }
        strong { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: var(--weight-control, 500); }
        small { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--faint); }
      }
      &:not([open]) > summary .mw-collection-caret svg { transform: rotate(-90deg); }
    }
    .mw-collection-caret { display: grid; place-items: center; width: 16px; height: 16px; color: var(--muted); svg { width: 12px; height: 12px; transition: transform 250ms var(--ease-quint); } }
    .mw-collection-mark {
      display: grid; place-items: center; width: 16px; height: 16px; color: var(--tone-idle, var(--muted));
      svg { width: 14px; height: 14px; }
      &.is-ready { color: var(--tone-done, var(--green)); }
      &.is-attention { color: var(--tone-attention, var(--amber)); }
    }
    .mw-collection-empty { margin: 0; padding: 8px 8px 12px 24px; font-size: 12px; color: var(--muted); }
    a:is(.mw-stage-entry, .directory-list-row) { color: inherit; text-decoration: none; }
    .mw-empty {
      padding: 24px 8px 16px; max-width: min(100%, 38em);
      > strong { font-size: 17px; font-weight: 500; line-height: 1.4; letter-spacing: -.02em; }
      > p { font-size: 13px; line-height: 1.75; }
      > .mw-btn { margin-top: 12px; width: fit-content; }
    }
  }
  .plugin-stage-chrome {
    position: absolute; top: 18px; left: 24px; z-index: 20;
    display: flex; align-items: center; gap: 8px; flex-wrap: nowrap;
    width: max-content; max-width: calc(100% - 40px);
    background: transparent; isolation: isolate; pointer-events: auto;
    .tree-create svg { width: 14px; height: 14px; }
  }
  .plugin-stage-chrome .tree-create,
  body.immersive-workbench .plugin-stage-chrome .tree-create { flex: none; width: auto; }
  body.immersive-workbench .plugin-stage-list .mw-collection-fold .mw-stage-entry { padding-left: 24px; }
  body.immersive-workbench .plugin-stage-list .mw-collection-fold > :is(.mw-dir-row, a.mw-dir-row) { padding-left: 24px; }
  body.immersive-workbench .plugin-stage-list .mw-dir-row-wrap:has(.is-selected)::before,
  body.immersive-workbench .plugin-stage-list :is(.mw-dir-row.is-selected, .mw-dir-row[aria-current="page"], .directory-list-row.is-selected, .mw-dir-row-wrap:has([aria-current="page"]))::before {
    content: none; display: none; width: 0;
  }
  body.immersive-workbench .plugin-stage-list {
    :is(.mw-dir-row.is-selected, .mw-dir-row[aria-current="page"], .directory-list-row.is-selected, .mw-stage-entry:is(.is-selected, .is-open, [aria-selected="true"])) {
      background: var(--nav-active); color: var(--ink);
    }
    .mw-dir-row-wrap:has(:is(.is-selected, [aria-current="page"])) { background: var(--nav-active); }
    .mw-stage-entry:has(.plugin-stage-kind) { grid-template-columns: minmax(12rem, 1.2fr) 4.75rem 7.5rem minmax(10rem, 1fr) 4.5rem; }
    .mw-stage-entry:has(.plugin-stage-kind) .mw-entry-status { justify-self: start; max-width: 100%; min-height: 0; padding: 0; background: transparent; border-radius: 0; }
  }
  .plugin-stage-kind, .plugin-stage-fact, .plugin-stage-meta { justify-self: start; max-width: 100%; }
  /* A kind is not a state: kind chips stay neutral, the words tell them apart. */
  .plugin-stage-kind[data-kind] { --status-tone: var(--ink-soft); }
  .plugin-stage-fact, .plugin-stage-meta {
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    font-size: 11px; line-height: 18px;
  }
  .plugin-stage-fact { color: var(--ink-soft); }
  .plugin-stage-meta { color: var(--muted); }
  .plugin-stage-workspace {
    position: relative; min-width: 0; min-height: 0; height: 100%; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; background: var(--paper);
    > :is(.mw-detail, .mw-reference-detail) { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  }
  .plugin-stage-workspace > .artifact-detail,
  .plugin-stage-workspace > [data-artifact-detail] { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  .plugin-stage-workspace > [data-artifact-detail] .artifact-detail {
    flex: 1; min-width: 0; min-height: 0; height: auto; max-width: none; margin: 0;
    display: flex; flex-direction: column; overflow: hidden;
  }
${STAGE_DETAIL_BAR_STYLES}  .artifact-detail > .plugin-stage-detail-bar { border-bottom: 1px solid var(--line); }
  body.immersive-workbench .plugin-stage-detail-bar > .mw-detail-kicker { margin: 0; }
  .mw-reference-detail { position: relative; }
  @media (max-width: 760px) {
    .plugin-stage-list { padding-top: 72px; }
    .plugin-stage-shell {
      &[data-expanded="true"] {
        :is(.plugin-stage-chrome, .plugin-stage-list) { display: none !important; }
        .plugin-stage-workspace { position: absolute; inset: 0; display: flex; flex-direction: column; }
      }
    }
    body.immersive-workbench .plugin-stage-list {
      .mw-stage-entry:has(.plugin-stage-kind) { grid-template-columns: minmax(0, 1fr) max-content max-content; }
      :is(.plugin-stage-fact, .plugin-stage-meta) { display: none; }
    }
  }
  /* An open record is its own page (specs/screen-polish §4「底栏第十三版」: 一件事一页): it takes the whole stage at every
     width, and the plugin's list is the page behind it — the back key, or the list's own tab. Nothing stands at its left. */
  body.immersive-workbench .plugin-stage-shell[data-expanded="true"] {
    display: block; overflow: hidden; padding: 0;
    :is(.plugin-stage-chrome, .plugin-stage-list) { display: none !important; }
    .plugin-stage-workspace {
      position: absolute; inset: 0; z-index: 3; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden;
    }
  }
  .plugin-stage-more {
    position: relative; flex: none;
    > summary { list-style: none; cursor: pointer; gap: 4px; &::-webkit-details-marker { display: none; } }
    &[open] > summary { background: var(--nav-hover); }
  }
  .plugin-stage-more-actions {
    position: absolute; top: calc(100% + 6px); right: 0; z-index: 40; display: grid; min-width: 160px; max-height: min(300px, 60dvh); overflow: auto; padding: 4px; border: 1px solid var(--line); border-radius: 10px; background: var(--paper);
    > .mw-btn { width: 100%; justify-content: flex-start; margin: 0; min-height: 34px; }
    /* Choices in a menu: the menu has the edge, its items have none of their own. */
    > .mw-btn:is(.mw-btn--ghost, .mw-btn--secondary) { border-color: transparent; box-shadow: none; }
  }
  @media(max-width: 600px) {
    .plugin-stage-list .mw-empty { padding-top: 24px; }
    .plugin-stage-more-actions > .mw-btn { min-height: 44px; }
    .plugin-stage-more > summary { min-height: 40px; }
  }
  .mw-plugin-svg-icon {
    display: inline-block; flex: none; width: 16px; height: 16px; object-fit: contain; vertical-align: middle; pointer-events: none;
  }
  .mw-plugin-view-toolbar {
    position: absolute; inset: 0 0 auto; z-index: 6;
    display: flex; align-items: center; justify-content: flex-end; gap: 6px;
    height: var(--mw-plugin-toolbar-h, 40px); padding: 0 16px;
    border-bottom: 1px solid var(--line); background: var(--paper); color: var(--ink);
    overflow-x: auto; overscroll-behavior: contain;
  }
  .mw-plugin-view-toolbar__btn {
    flex: none; white-space: nowrap;
  }
`)();

const STAGE_ENTRY_LAYER_STYLES = `
  .mw-stage-leading strong, .mw-entry-source, .mw-stage-entry > time, .plugin-stage-fact, .plugin-stage-meta, .plugin-stage-list .mw-collection-fold > summary strong {
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .mw-entry-source, .mw-stage-entry > time, .plugin-stage-fact, .plugin-stage-meta { font-size: 11px; line-height: 18px; }
  .mw-entry-source, .mw-stage-entry > time, .plugin-stage-meta { color: var(--muted); }
  .mw-stage-item { width: 100%; min-width: 0; }
  .mw-stage-entry {
    display: grid; grid: 28px / minmax(0, 1fr) minmax(7rem, 12rem) max-content max-content; column-gap: 12px; align-items: center;
    width: 100%; min-width: 0; height: 28px; padding: 0 8px;
    border: 0; border-radius: 6px; background: transparent; color: var(--ink); text-align: left; cursor: pointer;
    &:hover { background: var(--nav-hover); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
    &:is(.is-selected, .is-open, [aria-expanded="true"]) { background: var(--nav-active); }
    > time { font-variant-numeric: tabular-nums; }
    .mw-entry-status { flex: none; min-width: 0; justify-self: end; > span { overflow: visible; text-overflow: clip; } }
  }
  .mw-stage-leading { display: flex; align-items: center; gap: 8px; grid-column: 1; overflow: hidden; strong { flex: 1; font-size: 13px; line-height: 18px; font-weight: var(--weight-control); } }
`;

/** Structured plugin-frame stage rules: drops outer-shell prefixes and shell-only artifact-detail rules with zero regex transforms (102-1). */
export const PLUGIN_STAGE_LAYER_STYLES = /* @__PURE__ */ (() => STAGE_ENTRY_LAYER_STYLES + `
  body > .plugin-stage-shell { position: absolute; inset: 0; overflow: hidden; padding: 0; background: var(--paper); }
  .plugin-stage-shell [hidden] { display: none !important; }
  .plugin-stage-list, .plugin-stage-workspace { overflow: auto; overscroll-behavior: contain; background: var(--paper); }
  .plugin-stage-list {
    position: absolute; inset: 0; z-index: 0; padding: 60px 24px 32px;
    .mw-collection-fold {
      margin: 0 0 12px; border: 0;
      > summary {
        display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 8px; border-radius: 8px; color: var(--ink-soft); list-style: none; cursor: pointer;
        @media (pointer: coarse) { min-height: 44px; }
        &::-webkit-details-marker { display: none; }
        &:hover { color: var(--ink); background: var(--nav-hover); }
        strong { flex: 1; font-size: 12px; font-weight: var(--weight-control); }
        small { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--faint); }
      }
      &:not([open]) > summary .mw-collection-caret svg { transform: rotate(-90deg); }
      .mw-stage-entry, > :is(.mw-dir-row, a.mw-dir-row) { padding-left: 24px; }
    }
    .mw-collection-caret, .mw-collection-mark { display: grid; place-items: center; width: 16px; height: 16px; }
    .mw-collection-caret { color: var(--muted); svg { width: 12px; height: 12px; transition: transform var(--dur-move) var(--ease-quint); } }
    .mw-collection-mark { color: var(--tone-idle); svg { width: 14px; height: 14px; } &.is-ready { color: var(--tone-done); } &.is-attention { color: var(--tone-attention); } }
    .mw-collection-empty { margin: 0; padding: 8px 8px 12px 24px; font-size: 12px; color: var(--muted); }
    a:is(.mw-stage-entry, .directory-list-row) { color: inherit; text-decoration: none; }
    :is(.mw-dir-row:is(.is-selected, [aria-current="page"]), .directory-list-row.is-selected, .mw-dir-row-wrap:has(:is(.is-selected, [aria-current="page"])))::before { content: none; }
    :is(.directory-list-row.is-selected, .mw-stage-entry:is(.is-selected, .is-open, [aria-selected="true"])) { background: var(--nav-active); color: var(--ink); }
  }
  .plugin-stage-chrome {
    position: absolute; top: 18px; left: 24px; z-index: 20; display: flex; align-items: center; gap: 8px;
    width: max-content; max-width: calc(100% - 40px); pointer-events: auto;
    .tree-create { flex: none; width: auto; svg { width: 14px; height: 14px; } }
  }
  .plugin-stage-fact, .plugin-stage-meta { justify-self: start; max-width: 100%; }
  .plugin-stage-fact { color: var(--ink-soft); }
  .plugin-stage-workspace {
    position: relative; height: 100%;
    &, > :is(.mw-detail, .mw-reference-detail) { min-width: 0; min-height: 0; display: flex; flex-direction: column; }
    > :is(.mw-detail, .mw-reference-detail) { flex: 1; overflow: hidden; }
  }
${STAGE_DETAIL_BAR_STYLES}  .mw-reference-detail { position: relative; }
  @media (max-width: 760px) {
    body.immersive-workbench { --control-h: 44px; .plugin-stage-back { width: 44px; height: 44px; } }
    .mw-stage-entry { height: auto; min-height: 44px; padding: 8px 12px; grid: auto / minmax(0, 1fr) max-content; }
    .mw-entry-source, .mw-stage-entry > time { display: none; }
    .plugin-stage-list {
      padding-top: 72px;
      :is(.plugin-stage-fact, .plugin-stage-meta) { display: none; }
    }
  }
  /* An open record is its own page (specs/screen-polish §4「底栏第十三版」: 一件事一页): it takes the whole stage at every
     width, and the plugin's list is the page behind it — the back key, or the list's own tab. Nothing stands at its left. */
  body.immersive-workbench .plugin-stage-shell[data-expanded="true"] {
    display: block; overflow: hidden; padding: 0;
    :is(.plugin-stage-chrome, .plugin-stage-list) { display: none !important; }
    .plugin-stage-workspace { position: absolute; inset: 0; z-index: 3; overflow: hidden; }
  }
  .plugin-stage-more {
    position: relative; flex: none;
    > summary { list-style: none; cursor: pointer; gap: 4px; &::-webkit-details-marker { display: none; } }
    &[open] > summary { background: var(--nav-hover); }
  }
  .plugin-stage-more-actions {
    position: absolute; top: calc(100% + 6px); right: 0; z-index: 40; display: grid; min-width: 160px; max-height: min(300px, 60dvh); overflow: auto; padding: 4px; border: 1px solid var(--line); border-radius: 10px; background: var(--paper);
    > .mw-btn { width: 100%; justify-content: flex-start; margin: 0; min-height: 34px; }
    /* Choices in a menu: the menu has the edge, its items have none of their own. */
    > .mw-btn:is(.mw-btn--ghost, .mw-btn--secondary) { border-color: transparent; box-shadow: none; }
  }
  @media (max-width: 600px) {
    .plugin-stage-list .mw-empty { padding-top: 24px; }
    .plugin-stage-more-actions > .mw-btn { min-height: 44px; }
    .plugin-stage-more > summary { min-height: 40px; }
  }
  .mw-plugin-svg-icon {
    display: inline-block; flex: none; width: 16px; height: 16px; object-fit: contain; vertical-align: middle; pointer-events: none;
  }
`)();

const FRAME_STAGE_SHELL = '.plugin-stage-shell:not([data-stage-custom-layout],.mw-layout-primitives)';

/** Shared Soft Workbench plugin-stage finish rules (from craft-finish-pages.ts) for opaque plugin frames (102-1). */
export const PLUGIN_STAGE_FINISH_STYLES = /* @__PURE__ */ (() => `
  body.immersive-workbench {
    .plugin-stage-list {
      > .mw-empty, > div > .mw-empty:only-child {
        display: grid; justify-items: center; align-content: center; gap: 0;
        width: 100%; max-width: 440px; margin: 0 auto; text-align: center;
        > :is(strong, h1, h2) { margin: 0 0 8px; letter-spacing: -.02em; }
        > p { margin: 0; max-width: min(34em, 100%); color: var(--muted); line-height: 1.75; }
        > :is(.mw-btn, .mw-empty__actions) { margin: 24px 0 0; justify-content: center; }
      }
      > .mw-empty, > div:only-child > .mw-empty:only-child { min-height: calc(100% - 24px); padding: 48px 24px 64px; }
    }
    ${FRAME_STAGE_SHELL}[data-expanded="false"] > .plugin-stage-list {
      > .plugin-stage-chrome {
        position: relative; inset: auto; align-items: center; width: auto; max-width: none; height: auto; flex: none; padding: 0;
        &::before { content: var(--stage-title, "") / ""; font-weight: var(--weight-title); letter-spacing: -.02em; line-height: 1.3; color: var(--ink); }
        &::after { content: var(--stage-desc, "") / ""; font-size: 13px; line-height: 1.5; color: var(--muted); }
      }
      .mw-stage-entry { height: auto; grid-template-rows: auto; }
      @media (min-width: 761px) {
        padding-block: 32px 56px;
        padding-inline: var(--mw-page-insets, max(32px, 50% - 480px));
        /* Two columns of code do not fit the reading column: a page like that keeps its own, centred. */
        &[data-stage-measure="wide"] { padding-inline: max(32px, 50% - 576px); }
        > .plugin-stage-chrome {
          z-index: 5; display: grid; grid: auto auto / minmax(0, 1fr); grid-auto-flow: column;
          gap: 4px 8px; min-height: 40px; margin: 0 0 24px;
          > * { grid-row: 1; }
          &::before, &::after { grid-column: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          &::before { grid-row: 1; font-size: 24px; }
          &::after { grid-row: 2; }
          .tree-create {
            min-height: var(--control-h); padding: 0 12px; border-radius: 8px; font-size: 13px;
            &:first-of-type { background: var(--action); color: var(--action-ink); svg { color: currentColor; } &:hover { background: var(--action-hover); } }
          }
        }
        &:has(> .plugin-stage-chrome .tree-create) .mw-empty .mw-btn--primary { border-color: transparent; background: var(--control-fill); color: var(--ink); &:hover:not(:disabled) { background: var(--nav-hover); } }
        .mw-stage-entry { min-height: 44px; padding: 8px 12px; border-radius: 8px; .mw-stage-leading strong { line-height: 20px; } }
        .mw-stage-item { min-height: 0; }
        :is(.mw-entry-source, .plugin-stage-fact, .plugin-stage-meta, .mw-stage-entry > time) { font-size: 12px; }
        .mw-collection-fold {
          margin: 0 0 16px;
          > summary { height: 34px; color: var(--muted); strong { color: var(--ink-soft); } }
          .mw-stage-entry { padding-left: 32px; }
        }
        > .mw-empty, > div:only-child > .mw-empty:only-child { min-height: calc(100% - 84px); }
        > div:not(:only-child) > .mw-empty:only-child { width: auto; padding: 12vh 24px 64px; }
      }
      @media (max-width: 760px) {
        padding-top: 16px;
        padding-inline: var(--mw-page-insets, 24px);
        > .plugin-stage-chrome {
          display: flex; flex-wrap: wrap; gap: 8px; min-height: 0; margin: 0 0 16px;
          &::before { order: -2; flex: 1 0 100%; font-size: 20px; }
          &::after { order: -1; flex: 1 0 100%; margin: -4px 0 4px; }
          @container plugin-stage (max-width: 480px) {
            > [data-mw-help-auto] {
              flex: none; min-width: 44px; padding-inline: 0;
              > [data-slot="button-label"] { display: none; }
            }
          }
        }
        .mw-stage-entry { min-height: 48px; }
      }
    }
  }
  .mw-empty__mark {
    position: relative; isolation: isolate; display: grid; place-items: center; flex: none;
    width: 56px; height: 56px; margin: 0 0 16px; padding: 0; border: 0; border-radius: 0; background: transparent; box-shadow: none; color: var(--ink-soft);
    &::before, &::after { content: ""; position: absolute; left: 9px; top: 4px; width: 36px; height: 46px; border-radius: 6px; }
    &::after { z-index: 0; background: var(--surface-soft); box-shadow: 0 0 0 1px var(--line); transform: translate(8px, 2px) rotate(9deg); }
    &::before { z-index: 1; transform: rotate(-4deg); box-shadow: 0 0 0 1px var(--line), var(--lift-1); background: linear-gradient(var(--line) 0 0) 8px 30px/18px 2px no-repeat, linear-gradient(var(--line) 0 0) 8px 36px/12px 2px no-repeat, var(--popover); }
    > svg { position: relative; z-index: 2; width: 20px; height: 20px; stroke-width: 1.6; transform: translate(-1px, -8px) rotate(-4deg); }
  }
  .mw-empty--error {
    padding: 32px 16px; gap: 0; justify-items: center; text-align: center;
    .mw-empty__mark > svg { color: var(--red); }
    > strong { margin: 0 0 4px; font-size: 15px; color: var(--ink); }
    > p { margin: 0 0 16px; max-width: 34em; color: var(--muted); overflow-wrap: anywhere; }
  }
`)();

/** Linear × coss: continuous pages, quiet transient surfaces.
 * Page navigation stays in the workspace; dialog semantics keep draft focus protected.
 *
 * Two geometries share one set of form internals. Creating or picking an item is a centred modal
 * sized to its content; editing an existing Session's relations stays an edge-attached sheet.
 */
export const SURFACE_LANGUAGE_STYLES = /* @__PURE__ */ (() => {
  const EDITOR_DIALOG = 'body.immersive-workbench dialog:is([data-create-dialog], [data-frame-picker])';
  return `
  .plugin-stage-detail-bar .plugin-stage-back { flex: none; margin-left: -8px; }

  /* Shared form internals for centred creation/picking dialogs. */
  ${EDITOR_DIALOG} { position: fixed; inset: var(--tab-strip-h, 32px) 0 0 auto; margin: 0; width: min(560px, 100vw); max-width: 100vw; height: calc(100dvh - var(--tab-strip-h, 32px)); max-height: calc(100dvh - var(--tab-strip-h, 32px)); padding: 0; border: 0; border-left: 1px solid var(--line); border-radius: 0; background: var(--paper); color: var(--ink); box-shadow: none; overflow: hidden; transform: none; animation: none; transition: opacity 130ms var(--ease-quint), overlay 130ms allow-discrete, display 130ms allow-discrete; }
  ${EDITOR_DIALOG}::backdrop { background: var(--scrim); backdrop-filter: none; }
  ${EDITOR_DIALOG} > form { height: 100%; max-height: 100%; min-height: 0; }
  ${EDITOR_DIALOG} > .dialog-shell { border: 0; border-radius: 0; box-shadow: none; }
  ${EDITOR_DIALOG} .dialog-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; align-content: start; gap: 12px; padding: 16px 24px; }
  ${EDITOR_DIALOG} > form > section { flex: 1; min-height: 0; overflow: auto; align-content: start; gap: 12px; padding: 16px 24px; }
  ${EDITOR_DIALOG} > form > header { border-bottom: 1px solid var(--line); }
  ${EDITOR_DIALOG} header p { color: var(--muted); font-size: 13px; line-height: 1.6; }
  ${EDITOR_DIALOG} label { font-size: 13px; color: var(--ink-soft); align-content: start; gap: 4px; }
  ${EDITOR_DIALOG} :is(input:not([type=checkbox]), select, textarea) { font-size: 13px; }
  ${EDITOR_DIALOG} header button[data-dialog-close] { flex: none; width: 40px; height: 40px; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--muted); }
  ${EDITOR_DIALOG} header button[data-dialog-close]:hover { background: var(--nav-hover); color: var(--ink); }
  ${EDITOR_DIALOG} header button[data-dialog-close] svg { width: 16px; height: 16px; }
  ${EDITOR_DIALOG} .dialog-icon { display: none; }
  ${EDITOR_DIALOG} h2 { font-size: 17px; font-weight: var(--weight-title, 600); line-height: 1.4; letter-spacing: -.015em; }
  ${EDITOR_DIALOG} :is(header, footer) { box-shadow: none; }
  ${EDITOR_DIALOG} > form > header { padding: 16px 24px 12px; }
  ${EDITOR_DIALOG} > form > footer { padding: 12px 24px; }
  ${EDITOR_DIALOG} .frame-picker-list { flex: 1; }
  ${EDITOR_DIALOG} .form-disclosure { margin-top: 4px; padding-top: 0; }
  ${EDITOR_DIALOG} .form-disclosure > summary { min-height: 44px; display: flex; align-items: center; padding-block: 8px; }
  /* Creation reads as writing, not as filling a form: two borderless lines and one quiet
   * disclosure. Labels become placeholders; the example disappears the moment you start. */
  ${EDITOR_DIALOG} .mw-form__header { padding-bottom: 0; align-items: center; }
  ${EDITOR_DIALOG} .create-compose { display: grid; gap: 4px; }
  ${EDITOR_DIALOG} .create-compose :is(.create-compose-title, .create-compose-outcome) {
    width: 100%;
    padding: 8px 8px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink);
    font: inherit;
    resize: none;
    outline: none;
  }
  ${EDITOR_DIALOG} .create-compose .create-compose-title { font-size: 20px; line-height: 1.4; letter-spacing: -.02em; }
  ${EDITOR_DIALOG} .create-compose .create-compose-outcome { --fit-max: 260px; min-height: 62px; font-size: 13px; line-height: 1.65; color: var(--ink-soft); }
  ${EDITOR_DIALOG} .create-compose :is(.create-compose-title, .create-compose-outcome)::placeholder { color: var(--faint); }
  ${EDITOR_DIALOG} .create-compose :is(.create-compose-title, .create-compose-outcome):focus,
  ${EDITOR_DIALOG} .create-compose :is(.create-compose-title, .create-compose-outcome):focus-visible {
    outline: none;
    background: var(--nav-hover);
    box-shadow: inset 0 0 0 1px var(--ink);
  }
  ${EDITOR_DIALOG} .create-compose-example {
    margin: 0 0 4px;
    padding: 0 8px;
    color: var(--faint);
    font-size: 11px;
    line-height: 1.6;
    transition: opacity var(--dur-hover) var(--ease-quint);
  }
  ${EDITOR_DIALOG} .create-compose-example[hidden] { display: block; opacity: 0; height: 0; margin: 0; overflow: hidden; }

  /* Everything beyond the two lines is one opt-in step, never three stacked walls. */
  ${EDITOR_DIALOG} .create-more { margin-top: 12px; padding: 0; border-top: 1px solid var(--line); }
  ${EDITOR_DIALOG} .create-more > summary {
    min-height: 34px;
    padding: 0 8px;
    color: var(--muted);
    font-size: 12px;
    cursor: pointer;
  }
  ${EDITOR_DIALOG} .create-more > summary:hover { color: var(--ink); }
  ${EDITOR_DIALOG} .create-more[open] > summary { color: var(--ink); }
  ${EDITOR_DIALOG} .create-more > .mw-collapsible__body { gap: 0; padding: 0; }
  ${EDITOR_DIALOG} .create-more-group { display: grid; gap: 12px; padding: 12px 8px; margin: 0; border: 0; }
  ${EDITOR_DIALOG} .create-more-group + .create-more-group { border-top: 1px solid var(--line); }
  ${EDITOR_DIALOG} .create-more-group h3, ${EDITOR_DIALOG} .create-more-group legend {
    margin: 0; padding: 0; float: none; font-size: 13px; font-weight: var(--weight-control, 500); color: var(--ink);
  }
  ${EDITOR_DIALOG} .create-more-group > p { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
  ${EDITOR_DIALOG} .create-more-group .relation-preview { color: var(--faint); }

  /* The keyboard route to the primary action sits with it, quiet and left of Cancel. */
  ${EDITOR_DIALOG} .dialog-submit-hint {
    margin-right: auto;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--faint);
    font: inherit;
    font-size: 11px;
    letter-spacing: .04em;
    display: inline-flex;
    gap: 4px;
    align-items: center;
  }

  /* Creation and picking float in the middle: content height, rounded, scrim behind. */
  ${EDITOR_DIALOG} {
    /* inset:0 + margin:auto only centres a definite box; auto height needs the translate form. */
    position: fixed;
    inset: auto;
    top: 50%;
    left: 50%;
    translate: -50% -50%;
    margin: 0;
    width: min(560px, calc(100vw - 48px));
    max-width: calc(100vw - 48px);
    height: auto;
    max-height: min(calc(100dvh - 96px), 720px);
    border: 0;
    border-radius: var(--radius-surface, 12px);
    box-shadow: var(--lift-3, var(--control-shadow)), inset 0 1px 0 var(--edge-highlight, transparent);
    transition: opacity 130ms var(--ease-quint), overlay 130ms allow-discrete, display 130ms allow-discrete;
  }
  ${EDITOR_DIALOG}::backdrop { background: var(--scrim); }
  ${EDITOR_DIALOG} > form { height: auto; max-height: min(calc(100dvh - 96px), 720px); }
  ${EDITOR_DIALOG} > .dialog-shell { border: 0; border-radius: 0; box-shadow: none; }
  @starting-style { ${EDITOR_DIALOG}[open] { opacity: 0; transform: translateY(6px) scale(.985); } }
  @media (max-width: 760px) {
    ${EDITOR_DIALOG} { width: calc(100vw - 24px); max-width: calc(100vw - 24px); max-height: calc(100dvh - 32px); border-left: 0; }
    ${EDITOR_DIALOG} > form { max-height: calc(100dvh - 32px); }
    ${EDITOR_DIALOG} > form > header { padding: 16px; }
    ${EDITOR_DIALOG} > form > section, ${EDITOR_DIALOG} .dialog-body { padding: 16px; }
    ${EDITOR_DIALOG} :is(input:not([type=checkbox]), select, textarea) { font-size: 16px; }
    ${EDITOR_DIALOG} header button[data-dialog-close] { min-height: 44px; min-width: 44px; }
    ${EDITOR_DIALOG} > form > footer { padding: 12px 16px; }
    .plugin-stage-back { width: 44px; min-height: 44px; }
  }
  /* Search and irreversible confirmations stay floating on the standard lift-3 overlay layer. */
  body :is(.global-search-dialog, .runtime-plan-dialog) { border-radius: var(--radius-surface, 12px); box-shadow: var(--lift-3); }
  body :is(.global-search-dialog, .runtime-plan-dialog)::backdrop { background: var(--scrim); backdrop-filter: none; }
  @media (prefers-reduced-motion: reduce) { ${EDITOR_DIALOG}, ${EDITOR_DIALOG}::backdrop { animation: none; transition: none; } }
`;
})();

/** Shared detail-reading surface styles (used by Inbox and Schedule detail panels). */
export const DETAIL_READING_STYLES = `
  body[data-desktop-shell="true"] .mw-detail { width: min(100%, 920px); margin: 0 auto; padding: 32px; border-radius: 14px; background: var(--paper); box-shadow: var(--lift-1); }
  body[data-desktop-shell="true"] .mw-detail-header { max-width: 76ch; }
  body[data-desktop-shell="true"] .mw-detail-header h1 { max-width: 26ch; margin: 0; color: var(--ink); font-size: 24px; font-weight: var(--weight-title, 600); line-height: 1.16; letter-spacing: -.028em; }
  body[data-desktop-shell="true"] .mw-detail-header > p { margin: 12px 0 0; color: var(--muted); font-size: 13px; line-height: 1.68; }
  body[data-desktop-shell="true"] .mw-detail-kicker { margin-bottom: 12px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  body[data-desktop-shell="true"] .mw-detail-kicker span { padding: 4px 8px; border-radius: 6px; color: var(--faint); background: color-mix(in srgb, var(--ink) 5%, transparent); font-size: 11px; font-weight: 400; }
  body[data-desktop-shell="true"] .mw-detail-kicker span:first-child { color: var(--blue-dark); background: color-mix(in srgb, var(--blue) 9%, transparent); }
  body[data-desktop-shell="true"] .mw-detail-actions { margin-top: 24px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  body[data-desktop-shell="true"] .mw-detail-actions button:not(.mw-btn),
  body[data-desktop-shell="true"] .mw-detail-link { min-height: 32px; padding: 0 12px; border: 0; border-radius: 8px; color: var(--ink-soft); background: color-mix(in srgb, var(--rail) 62%, var(--paper)); display: inline-flex; align-items: center; justify-content: center; gap: 4px; font-size: 11px; font-weight: 400; text-decoration: none; cursor: pointer; }
  body[data-desktop-shell="true"] .mw-detail-actions button:not(.mw-btn):hover:not(:disabled),
  body[data-desktop-shell="true"] .mw-detail-link:hover { box-shadow: var(--lift-1); }
  body[data-desktop-shell="true"] .mw-detail-actions button:focus-visible,
  body[data-desktop-shell="true"] .mw-detail-link:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  body[data-desktop-shell="true"] .mw-detail-actions button:disabled { opacity: .52; cursor: default; }
  body[data-desktop-shell="true"] .mw-detail-actions .mw-action-subtle { color: var(--faint); background: transparent; }
  body[data-desktop-shell="true"] .mw-detail-actions svg { width: 12px; height: 12px; }
  body[data-desktop-shell="true"] .mw-action-status { margin: 8px 0 0; color: var(--danger); font-size: 11px; }
  body[data-desktop-shell="true"] .mw-detail-empty { width: min(100%, 920px); min-height: 440px; margin: 0 auto; padding: 48px; border-radius: 14px; color: var(--faint); background: var(--paper); box-shadow: var(--lift-1); display: grid; place-items: center; align-content: center; gap: 8px; text-align: center; }
  body[data-desktop-shell="true"] .mw-detail-empty[hidden] { display: none; }
  body[data-desktop-shell="true"] .mw-detail-empty svg { width: 20px; height: 20px; stroke-width: 1.6; }
  body[data-desktop-shell="true"] .mw-detail-empty h1 { margin: 0; color: var(--ink-soft); font-size: 17px; }
  body[data-desktop-shell="true"] .mw-detail-empty p { max-width: 46ch; margin: 0; font-size: 11px; line-height: 1.55; }
  body[data-desktop-shell="true"] .mw-detail--attention .mw-detail-kicker span:first-child { color: var(--amber); background: color-mix(in srgb, var(--amber) 9%, transparent); }
  body[data-desktop-shell="true"] .mw-detail--attention .mw-detail-actions { padding-bottom: 24px; border-bottom: 1px solid color-mix(in srgb, var(--line) 68%, transparent); }
  body[data-desktop-shell="true"] .mw-detail-context { max-width: 76ch; margin-top: 24px; }
  body[data-desktop-shell="true"] .mw-detail-context dl { margin: 0; display: flex; flex-direction: column; }
  body[data-desktop-shell="true"] .mw-detail-context dl > div { padding: 12px 0; border-bottom: 1px solid color-mix(in srgb, var(--line) 70%, transparent); display: grid; grid-template-columns: 140px minmax(0, 1fr); gap: 16px; }
  body[data-desktop-shell="true"] .mw-detail-context dt { color: var(--muted); font-size: 12px; font-weight: var(--weight-control, 500); line-height: 1.55; }
  body[data-desktop-shell="true"] .mw-detail-context dd { margin: 0; color: var(--ink-soft); font-size: 13px; line-height: 1.55; }
  body.immersive-workbench .tab-pane-body > .immersive-artifact-surface { overflow: hidden; padding: 0; }
  body.immersive-workbench .mw-reference-detail { height: 100%; min-height: 0; max-width: 920px; padding: 0; display: flex; flex-direction: column; border-radius: 0; box-shadow: none; }
  body.immersive-workbench .mw-reference-detail > .mw-detail-header { flex: none; padding: 8px 24px 8px; }
  body.immersive-workbench .mw-reference-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 16px 24px; }
  body.immersive-workbench .mw-reference-detail h1 { margin: 0; font-size: 20px; line-height: 1.4; letter-spacing: -.02em; overflow-wrap: anywhere; }
  body.immersive-workbench .mw-reference-footer { flex: none; padding: 4px 24px 12px; border: 0; border-bottom: 1px solid var(--line); background: var(--paper); }
  body.immersive-workbench .mw-reference-footer .mw-detail-actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; padding: 0; border: 0; }
  body.immersive-workbench .mw-reference-footer .mw-action-status { margin: 8px 0 0; }
  body.immersive-workbench .mw-reference-detail .mw-detail-context { margin-top: 0; }
  .mw-reference-body dd { font-family: var(--type-reading-font); font-size: var(--type-reading-size); line-height: var(--type-reading-line-height); }

  body.immersive-workbench .immersive-artifact-surface > [data-artifact-detail],
  body.immersive-workbench .plugin-stage-workspace > [data-artifact-detail] { height: 100%; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  body.immersive-workbench .immersive-artifact-surface .artifact-detail { display: flex; flex-direction: column; height: 100%; min-height: 0; max-width: 960px; margin: 0 auto; }
  body.immersive-workbench .plugin-stage-workspace .artifact-detail { max-width: none; margin: 0; }
  body.immersive-workbench .immersive-artifact-surface .artifact-detail > header:not(.plugin-stage-detail-bar) { flex: none; gap: 12px; margin: 0; padding: 12px 24px; border-bottom: 1px solid var(--line); max-height: 35%; overflow: auto; }
  body.immersive-workbench .immersive-artifact-surface .artifact-detail > header:not(.plugin-stage-detail-bar) h1 { font-size: 20px; line-height: 1.35; }
  body.immersive-workbench .immersive-artifact-surface .artifact-detail header > span { flex: none; color: var(--muted); }
  body.immersive-workbench .immersive-artifact-surface .artifact-detail-content { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 16px 24px 24px; }
  body.immersive-workbench .immersive-artifact-surface .artifact-actions { flex: none; margin: 0; padding: 12px 24px; gap: 12px; border-top: 1px solid var(--line); }
  body.immersive-workbench .artifact-raw { margin-top: 16px; }
  body.immersive-workbench .artifact-facts { margin-block: 16px; }

  @media (max-width: 760px) {
    body[data-desktop-shell="true"] .mw-detail,
    body[data-desktop-shell="true"] .mw-detail-empty { width: 100%; margin: 0; border-radius: 12px; }
    body[data-desktop-shell="true"] .mw-detail { padding: 24px 16px 32px; }
    body[data-desktop-shell="true"] .mw-detail-empty { min-height: 58vh; padding: 32px 16px; }
    body[data-desktop-shell="true"] .mw-detail-header h1 { font-size: 20px; }
    body[data-desktop-shell="true"] .mw-detail-actions button,
    body[data-desktop-shell="true"] .mw-detail-link { min-height: 44px; }
    body[data-desktop-shell="true"] .mw-detail-context dl > div { grid-template-columns: minmax(0, 1fr); gap: 4px; }
    body.immersive-workbench .mw-reference-detail { padding: 0; border-radius: 0; }
    body.immersive-workbench .mw-reference-detail > .mw-detail-header { padding: 8px 16px 8px; }
    body.immersive-workbench .mw-reference-body { padding: 12px 16px; }
    body.immersive-workbench .mw-reference-footer { margin-inline: 16px; padding: 4px 0 12px; }
    body.immersive-workbench .mw-reference-footer .mw-detail-actions { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr) auto; }
    body.immersive-workbench .mw-reference-footer .mw-detail-actions > :is(button,a) { min-height: 44px; padding-inline: 8px; }
  }
  @container plugin-stage (max-width: 760px) {
    body.immersive-workbench .immersive-artifact-surface .artifact-detail > header:not(.plugin-stage-detail-bar) { padding: 12px 16px; }
    body.immersive-workbench .immersive-artifact-surface .artifact-detail > header:not(.plugin-stage-detail-bar) h1 { font-size: 20px; }
    body.immersive-workbench .immersive-artifact-surface .artifact-detail-content { padding: 16px; }
    body.immersive-workbench .immersive-artifact-surface .artifact-actions { padding: 12px 16px; }
    body.immersive-workbench .immersive-artifact-surface .artifact-actions span { flex: 1; min-width: 120px; font-size: 11px; }
    body.immersive-workbench .artifact-export { display: inline-flex; align-items: center; min-height: 44px; }
  }

  .frame-reading { display: grid; gap: 12px; }
  .frame-reading h2 { margin: 0; font-size: 15px; font-weight: var(--weight-title, 600); letter-spacing: -.015em; line-height: 1.35; overflow-wrap: anywhere; }
  .frame-reading-meta { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.5; }
  .frame-reading-link { margin: 0; font-size: 12px; }
  .frame-reading-link a { color: var(--blue-dark); text-underline-offset: 3px; }
  .frame-reading dl { display: grid; gap: 12px; margin: 0; }
  .frame-reading dl > div { display: grid; gap: 4px; }
  .frame-reading dt { color: var(--muted); font-size: 11px; font-weight: var(--weight-control, 500); }
  .frame-reading dd { margin: 0; font-size: 13px; overflow-wrap: anywhere; }
  .frame-reading .artifact-facts { display: grid; gap: 8px; margin: 0; font-size: 13px; line-height: 1.6; }
  .frame-reading .artifact-facts p { margin: 0; }
`;

/** The Goal's detail decks (focus sections). The document pane they sit in is styled in the design system's desktop-titlebar layer,
 * ahead of the desktop shell's own rule for it. */
export const FOCUS_SECTION_STYLES = `
  .focus-section-card-row { width: 100%; display: grid; grid-template-columns: repeat(auto-fit, minmax(136px, 1fr)); align-items: stretch; gap: 12px; }
  .focus-section-card { min-width: 0; border: 1px solid var(--line); border-radius: 10px; background: color-mix(in srgb, var(--rail) 72%, var(--paper)); overflow: clip; }
  /* Under reduced motion the design system's desktop-titlebar layer sets transition: none on the card. */
  @media (prefers-reduced-motion: no-preference) {
    .focus-section-card { transition: border-color 250ms var(--ease-quint), background-color 250ms var(--ease-quint), box-shadow 250ms var(--ease-quint); }
  }
  .focus-section-card.is-active { border-color: var(--ink); background: var(--paper); box-shadow: inset 0 -1px 0 var(--ink); }
  .focus-section-card-icon { width: 18px; height: 18px; color: var(--muted); display: grid; place-items: center; }
  .focus-section-card.is-active .focus-section-card-icon { color: var(--ink); }
  .focus-section-card-copy { display: grid; gap: 4px; }
  .focus-section-card-copy strong { color: var(--ink); font-size: 12px; line-height: 1.35; overflow-wrap: anywhere; text-wrap: pretty; }
  .focus-section-card-copy > small { overflow: visible; overflow-wrap: anywhere; text-wrap: pretty; }
  .focus-section-card-caret { width: 16px; height: 16px; display: grid; place-items: center; color: var(--muted); }
  .focus-section-card.is-active .focus-section-card-caret { color: var(--ink); }
  .focus-section-stage { width: 100%; margin-top: 12px; display: grid; align-items: start; }
  .focus-section-card-reveal { display: grid; grid-template-rows: 0fr; opacity: 0; visibility: hidden; clip-path: inset(0 0 10% 0 round 12px); border-radius: 12px; box-shadow: inset 0 0 0 1px transparent; }
  .focus-section-card-reveal.is-active { grid-template-rows: 1fr; opacity: 1; visibility: visible; clip-path: inset(0 0 0 0); background: color-mix(in srgb, var(--rail) 46%, var(--paper)); box-shadow: inset 0 0 0 1px var(--line); }
  .focus-section-card-content { overflow: hidden; padding: 0 24px; color: var(--ink-soft); }
  .focus-section-card-reveal.is-active .focus-section-card-content { padding: 24px 24px 24px; }
  @container (max-width: 700px) {
    .focus-section-card-row { gap: 8px; }
    .focus-section-card-reveal.is-active .focus-section-card-content { padding: 16px 16px 24px; }
  }
  @container (max-width: 430px) {
    .focus-section-card-row { grid-template-columns: minmax(0, 1fr); }
  }
`;

/** Layout shared by workspace companion panels; controls inherit the component board. */
export const COMPANION_PANEL_STYLES = `
[data-companion] { container: companion-panel / inline-size; }
.companion-surface { height:100%; min-height:0; }
.companion-layout { display:grid; grid-template-columns:240px minmax(0,1fr); height:100%; min-height:0; }
.companion-directory { min-height:0; min-width:0; overflow:hidden; padding:0; }
.companion-directory > .mw-field { display:grid; gap:8px; padding:8px; }
.companion-manage { display:flex; width:100%; justify-content:flex-start; margin-bottom:8px; }
.companion-manage > span { flex:1; text-align:left; }
.companion-manage > svg:last-child { color:var(--faint); }
.companion-result { min-width:0; min-height:0; overflow:auto; }
.companion-empty { height:100%; max-width:400px; margin:auto; padding:32px; align-content:center; justify-items:center; text-align:center; }
.companion-empty p { font-size:13px; line-height:1.7; }
.companion-result > .companion-empty:has(~ section:not([hidden])) { display:none; }
@container companion-panel (max-width:600px) {
  .companion-surface { height:100%; min-height:0; }
.companion-layout { grid-template-columns:minmax(0,1fr); }
  [data-companion]:not([data-companion-detail=true]) .companion-result { display:none; }
  [data-companion][data-companion-detail=true] .companion-directory { display:none; }
  .mw-layout-primitives .companion-directory { width:100%; }
  [data-companion] :is(.mw-btn,.mw-dir-row,.mw-select-picker__trigger) { min-height:44px; }
  [data-companion] .mw-dir-row--compact { height:44px; }
  [data-companion] :is(input,select,textarea) { font-size:16px; }
}
`;
