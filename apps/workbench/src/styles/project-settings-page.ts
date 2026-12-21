import { SETTINGS_DOCUMENT_STYLES, SKILL_PACK_STYLES } from "@molis-ai/molis-work-design-system";

/**
 * Independent project preferences: one navigation rail and one content scroll. Every page is laid out alike (specs/screen-polish/p5-settings.md):
 * a 220px category column, a 760px text column whose left edge stays put, a 24px heading over one 13px sentence, and the three rows of
 * `SETTINGS_DOCUMENT_STYLES`. Pages not yet rewritten in those rows keep their grouped cards (`.settings-section`) until they are.
 */
const PROJECT_SETTINGS_PAGE_BODY = `
  body.settings-page:is(.project-preferences-page, .settings-stage) { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: 44px minmax(0, 1fr); background: var(--page); }
  .project-preferences-chrome { height: 44px; display: flex; align-items: center; justify-content: space-between; padding: 0 16px 0 24px; border-bottom: 1px solid var(--line); color: var(--muted); background: var(--paper); font-size: 12px; }
  .project-preferences-chrome > a { display: grid; place-items: center; width: 32px; height: 32px; color: var(--muted); border-radius: 8px; }
  .project-preferences-chrome > a:hover { color: var(--ink); background: var(--nav-hover); }
  .project-preferences-chrome svg { width: 16px; height: 16px; }
  html[data-native-desktop="true"] .project-preferences-chrome { padding-left: var(--desktop-window-safe-inline-start, 88px); }
  :is(body.project-preferences-page, .settings-stage) .settings-shell { grid-template-columns: 228px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
  :is(body.project-preferences-page, .settings-stage) .settings-navigation.settings-navigation--codex { padding: 16px 12px; background: var(--nav-bg); }
  .settings-project-identity { display: grid; gap: 4px; padding: 16px 12px 24px; min-width: 0; }
  .settings-project-identity strong { font-size: 15px; line-height: 1.5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .settings-project-identity > span { font-size: 12px; color: var(--muted); }
  :is(body.project-preferences-page, .settings-stage) .settings-content { display: block; overflow: auto; overflow-anchor: none; overscroll-behavior: contain; scrollbar-gutter: stable; padding: 36px clamp(24px, 4vw, 56px) 48px; margin: 0; border: 0; border-radius: 0; box-shadow: none; background: var(--page); }
  /* Dark parts the navigation from the page by lightness (decision 101 ⑥): the navigation keeps the darker ground, the content is the sheet. */
  html[data-resolved-theme="dark"] :is(body.project-preferences-page, .settings-stage) .settings-content { background: var(--paper); box-shadow: none; }
  html[data-resolved-theme="dark"] :is(body.project-preferences-page, .settings-stage) .settings-content > :is(.settings-document, .appearance-document) { background: transparent; }
  :is(body.project-preferences-page, .settings-stage) .settings-content > :is(.project-settings-page, .settings-document, .guidance-document, [data-settings-panel], [data-settings-loading]) { display: block; width: 100%; max-width: 760px; height: auto; min-height: 0; overflow: visible; margin-inline: 0; padding: 0; background: transparent; border: 0; box-shadow: none; }
  :is(.settings-page, .settings-stage) .settings-content:has(> [data-settings-surface], > [data-settings-panel]:not([hidden]) > [data-settings-surface]) { display: flex; flex-direction: column; min-height: 0; padding: 0; overflow: hidden; }
  :is(.settings-page, .settings-stage) .settings-content > [data-settings-panel]:not([hidden]):has(> [data-settings-surface]) { display: flex; flex-direction: column; flex: 1; width: 100%; max-width: none; height: 100%; min-height: 0; margin: 0; overflow: hidden; }
  :is(.settings-page, .settings-stage) :is(.settings-content, [data-settings-panel]) > [data-settings-surface] { max-width: none; flex: 1; width: 100%; height: auto; min-height: 0; margin: 0; padding: 0; overflow: hidden; position: relative; background: transparent; border: 0; box-shadow: none; }
  :is(.settings-page, .settings-stage) :is(.settings-content, [data-settings-panel]) > [data-settings-plugin-disabled] { flex: none; max-width: 760px; margin: 24px clamp(24px, 4vw, 56px) 0; }
  :is(body.project-preferences-page, .settings-stage) :is(.settings-content, .settings-content > [data-settings-panel]) > .settings-breadcrumb { flex: none; margin: 0 0 16px; }
  :is(body.project-preferences-page, .settings-stage) .settings-content > p.mw-loading[data-settings-loading] { opacity: 0; animation: mw-loading-in var(--dur-hover) var(--ease-quint) var(--dur-move) both; }
  :root:not([data-craft-still]) :is(body.project-preferences-page, .settings-stage) .settings-content > [data-settings-panel] { animation: craft-fade-in var(--dur-hover) var(--ease-quint); }
  html[data-resolved-theme="dark"] :is(.project-preferences-page, .settings-stage) :is(.settings-section:not(.mw-settings-section), .guidance-settings-list, .guidance-advanced-list, .diagnostics-summary, .launcher-section) { box-shadow: inset 0 1px 0 var(--edge-highlight); }
  :is(.project-preferences-page, .settings-stage) .settings-body { display: block; overflow: visible; min-height: 0; padding: 0; }
  :is(.project-preferences-page, .settings-stage) :is(.guidance-page-header) { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
  :is(.project-preferences-page, .settings-stage) .settings-page-heading, :is(.project-preferences-page, .settings-stage) .settings-heading { display: block; }
  :is(.project-preferences-page, .settings-stage) .settings-section { margin: 0 0 12px; padding: 0 16px; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  /* A titled section: the title sits outside and its rows are the card (settings-rows.ts). */
  :is(.project-preferences-page, .settings-stage) .settings-section.mw-settings-section { margin: 0 0 32px; padding: 0; border: 0; border-radius: 0; background: none; }
  :is(.project-preferences-page, .settings-stage) .settings-section + .settings-section { margin-top: 0; }
  :is(.project-preferences-page, .settings-stage) :is(.settings-section > h2) { margin: 12px 0 4px; font-size: 13px; font-weight: var(--weight-title, 600); letter-spacing: -.01em; }
  .assistant-capability-effect { color: var(--muted); font-size: 12px; white-space: nowrap; }
  /* 同步 draws its lines in its own program and cannot be opened without a signed-in space, so its row keeps the layout it had (specs/screen-polish/p5-settings.md). */
  .sync-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-width: 0; min-height: 60px; margin: 0; padding: 12px 0; border-bottom: 1px solid var(--line); }
  :is(.project-preferences-page, .settings-stage) .settings-section:not(.mw-settings-section) > :last-child { border-bottom: 0; }
  :is(.project-preferences-page, .settings-stage) :is(.settings-section, .mw-settings-section, .mcp-access) .settings-empty { display: grid; gap: 4px; padding: 12px 0 16px; }
  :is(.project-preferences-page, .settings-stage) :is(.settings-section, .mw-settings-section, .mcp-access) .settings-empty strong { font-size: 15px; color: var(--ink); }
  :is(.project-preferences-page, .settings-stage) :is(.settings-section, .mw-settings-section, .mcp-access) .settings-empty span { color: var(--muted); font-size: 13px; line-height: 1.5; }
  .setting-copy { display: grid; gap: 4px; min-width: 0; color: var(--ink); }
  .setting-copy > strong { font-size: 13px; font-weight: var(--weight-control, 500); line-height: 1.4; }
  .setting-copy > span { color: var(--muted); font-size: 12px; line-height: 1.5; }
  body.settings-page .settings-navigation--codex .settings-nav-body > a { gap: 10px; }
  body.settings-page .settings-navigation--codex .settings-nav-body > a svg { width: 16px; height: 16px; flex: none; color: var(--muted); }
  .setting-number { display: flex; gap: 8px; align-items: center; color: var(--muted); font-size: 12px; }
  .project-name-form input { width: 220px; min-width: 0; }
  .project-scene-link { display: block; color: inherit; text-decoration: none; border-radius: var(--r-row); }
  .project-scene-link:hover { background: var(--nav-hover); }
  .project-scene-link svg { width: 14px; height: 14px; color: var(--muted); }
  .project-missing-plugin .mw-setting-row__copy > strong { overflow-wrap: anywhere; }
  :is(.project-preferences-page, .settings-stage) :is(input:not([type=checkbox]):not([type=radio]):not(.mw-input):not([data-settings-nav-filter]), select:not(.mw-select), textarea:not(.mw-textarea)) { max-width: 100%; min-height: var(--control-h, 32px); padding: 6px 10px; border: 1px solid var(--control-input, var(--line-strong)); border-radius: var(--r-control, 8px); background: var(--paper); color: var(--ink); font: inherit; font-size: 13px; box-shadow: none; }
  :is(.project-preferences-page, .settings-stage) select:not(.mw-select) { padding-right: 32px; }
  :is(.project-preferences-page, .settings-stage) textarea { width: 100%; resize: vertical; line-height: 1.65; }
  :is(.project-preferences-page, .settings-stage) button:not(.mw-btn) { font-size: 12px; font-weight: 400; }
  :is(.project-preferences-page, .settings-stage) :is(button, a, input, select, textarea, summary) { transition: background-color var(--dur-hover, 130ms) var(--ease-quint), border-color var(--dur-hover, 130ms) var(--ease-quint), color var(--dur-hover, 130ms) var(--ease-quint); }
  :is(.project-preferences-page, .settings-stage) :is(button, a, input, select, textarea, summary):focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .settings-data-disclosure, .settings-advanced { border-bottom: 1px solid var(--line); }
  :is(.project-preferences-page, .settings-stage) :is(.settings-data-disclosure, .settings-advanced) > summary { list-style: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 0; padding: 12px 0; cursor: pointer; }
  :is(.project-preferences-page, .settings-stage) summary::-webkit-details-marker { display: none; }
  :is(.project-preferences-page, .settings-stage) :is(.settings-data-disclosure, .settings-advanced) > summary > svg { flex: none; width: 14px; height: 14px; color: var(--muted); transition: transform var(--dur-hover) var(--ease-quint); }
  :is(.project-preferences-page, .settings-stage) :is(.settings-data-disclosure, .settings-advanced)[open] > summary > svg { transform: rotate(180deg); }
  .settings-data-list { margin: 0; padding: 0 0 24px; display: grid; gap: 12px; }
  .settings-data-list > div { display: grid; grid-template-columns: 90px minmax(0, 1fr); gap: 16px; font-size: 12px; line-height: 1.6; }
  .settings-data-list dt { color: var(--muted); }
  .settings-data-list dd { margin: 0; overflow-wrap: anywhere; font-family: var(--font-mono, monospace); }
  :is(.project-preferences-page, .settings-stage) .project-manager-danger { margin: 0; padding: 16px 0; border: 0; background: none; }
  :is(.project-preferences-page, .settings-stage) .mw-settings-section__rows > .project-manager-danger:has(+ .settings-data-disclosure) { padding: 12px 0 4px; }
  :is(.project-preferences-page, .settings-stage) .project-manager-danger h3 { margin: 0 0 8px; font-size: 13px; font-weight: var(--weight-title, 600); }
  :is(.project-preferences-page, .settings-stage) .project-manager-danger p { max-width: 62ch; margin: 0 0 16px; font-size: 12px; line-height: 1.65; color: var(--muted); }
  :is(.project-preferences-page, .settings-stage) .project-manager-danger-actions { display: flex; gap: 8px; }
  :is(.project-preferences-page, .settings-stage) .settings-last-change { display: grid; gap: 4px; margin: 0; color: var(--muted); white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
  :is(.project-preferences-page, .settings-stage) .settings-last-change strong { color: var(--ink); font-size: 15px; font-weight: var(--weight-control, 500); }
  :is(.project-preferences-page, .settings-stage) .settings-section .settings-data-disclosure .sync-row:last-child { border: 0; }
  :is(.project-preferences-page, .settings-stage) .settings-section .settings-data-disclosure > :not(summary) { padding-bottom: 8px; }
  :is(.project-preferences-page, .settings-stage) .settings-change-reason { display: grid; gap: 12px; padding-top: 12px; padding-bottom: 12px; }
  :is(.project-preferences-page, .settings-stage) .settings-change-reason .settings-save-footer { margin: 4px 0 0; }
  :is(.project-preferences-page, .settings-stage) .settings-save-footer { display: flex; justify-content: space-between; align-items: center; gap: 24px; margin-top: 24px; padding: 0; border: 0; }
  :is(.project-preferences-page, .settings-stage) .settings-save-footer > p, .settings-footnote { color: var(--muted); font-size: 12px; line-height: 1.65; }
  :is(.project-preferences-page, .settings-stage) .settings-save-footer button { flex: none; }
  :is(.project-preferences-page, .settings-stage) .settings-state-note { margin: 0 0 12px; color: var(--muted); font-size: 12px; }
  :is(.project-preferences-page, .settings-stage) :is(.guidance-settings-list, .guidance-advanced-list) { margin: 0 0 12px; border: 1px solid var(--line); border-radius: 12px; background: var(--paper); overflow: hidden; }
  :is(.project-preferences-page, .settings-stage) .guidance-section { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 0 16px; margin: 0; padding: 12px 16px; border: 0; border-bottom: 1px solid var(--line); border-radius: 0; background: transparent; }
  :is(.project-preferences-page, .settings-stage) .guidance-section:last-child { border-bottom: 0; }
  :is(.project-preferences-page, .settings-stage) .guidance-section:has(.guidance-entry) { align-items: start; }
  :is(.project-preferences-page, .settings-stage) .guidance-section-heading { position: static; }
  :is(.project-preferences-page, .settings-stage) .guidance-section-heading h2 { margin: 0; font-size: 13px; font-weight: var(--weight-title, 600); }
  :is(.project-preferences-page, .settings-stage) .guidance-section-heading p { margin: 4px 0 0; color: var(--muted); font-size: 12px; }
  :is(.project-preferences-page, .settings-stage) .guidance-category-add { display: flex; align-items: center; gap: 4px; min-height: 28px; padding: 0 8px; border-radius: 6px; }
  :is(.project-preferences-page, .settings-stage) .guidance-category-add svg { width: 14px; height: 14px; }
  :is(.project-preferences-page, .settings-stage) .guidance-entry-list { grid-column: 1 / -1; }
  :is(.project-preferences-page, .settings-stage) .guidance-entry { margin-top: 8px; padding: 8px 0 0; background: transparent; border: 0; border-top: 1px solid var(--line); border-radius: 0; }
  :is(.project-preferences-page, .settings-stage) .guidance-entry > p { margin: 0; font-size: 13px; line-height: 1.55; }
  :is(.project-preferences-page, .settings-stage) .guidance-entry footer { margin-top: 8px; }
  :is(.project-preferences-page, .settings-stage) .guidance-entry-meta { font-size: 11px; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor { margin: 0 0 12px; padding: 16px 16px; background: var(--paper); border: 1px solid var(--line); border-radius: 12px; box-shadow: none; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor-fields { grid-template-columns: 1fr; gap: 12px; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor label { font-size: 12px; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor select { width: 180px; }
  :is(.project-preferences-page, .settings-stage) .guidance-advanced-list > :is(.guidance-history, .guidance-inactive),
  :is(.project-preferences-page, .settings-stage) .guidance-advanced-list > :is(.guidance-history, .guidance-inactive):first-of-type,
  :is(.project-preferences-page, .settings-stage) .guidance-advanced-list > :is(.guidance-history, .guidance-inactive):last-of-type {
    margin: 0; padding: 0 16px; border: 0; border-radius: 0; background: transparent;
  }
  :is(.project-preferences-page, .settings-stage) .guidance-advanced-list > .guidance-history { border-bottom: 1px solid var(--line); }
  :is(.project-preferences-page, .settings-stage) :is(.guidance-history, .guidance-inactive) > summary {
    min-height: 0; margin: 0; padding: 12px 0; gap: 12px;
    font-size: inherit; font-weight: inherit; color: var(--ink);
  }
  :is(.project-preferences-page, .settings-stage) :is(.guidance-history, .guidance-inactive) > summary .setting-copy {
    color: inherit; font-size: inherit; font-weight: inherit;
  }
  :is(.project-preferences-page, .settings-stage) :is(.guidance-history, .guidance-inactive) > summary .setting-copy > strong { font-size: 13px; font-weight: var(--weight-control, 500); }
  :is(.project-preferences-page, .settings-stage) :is(.guidance-history, .guidance-inactive) > summary .setting-copy > span { color: var(--muted); font-size: 12px; font-weight: 400; }
  :is(.project-preferences-page, .settings-stage) :is(.guidance-history, .guidance-inactive) > :not(summary) { margin: 0; padding: 0 0 12px; border: 0; }
  :is(.project-preferences-page, .settings-stage) :is(.guidance-history-list, .guidance-inactive-body, .guidance-inactive-list) { margin: 0; padding: 0; border: 0; }
  :is(.project-preferences-page, .settings-stage) .guidance-inactive-list li:first-child { padding-top: 0; border-top: 0; }
  :is(.project-preferences-page, .settings-stage) :is(.guidance-history, .guidance-inactive) > :not(summary) p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.5; }
  :is(.project-preferences-page, .settings-stage) .settings-footnote { margin: 12px 0 0; }
  :is(.project-preferences-page, .settings-stage) .mw-btn { min-height: 32px; }
  @media (max-width: 760px), (pointer: coarse) {
    :is(.project-preferences-page, .settings-stage) .mw-settings-help-btn { min-width: 44px; min-height: 44px; }
  }
  :is(.project-preferences-page, .settings-stage) [data-planning-search] { width: 100%; }
  @media (max-width: 760px) {
    :is(body.project-preferences-page, .settings-stage) { --control-h: 44px; }
    :is(.project-preferences-page, .settings-stage) .project-preferences-chrome > a { width: 44px; height: 44px; }
    :is(body.project-preferences-page, .settings-stage) .settings-shell { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
    :is(body.project-preferences-page, .settings-stage) .settings-navigation.settings-navigation--codex { display: flex; flex-direction: column; align-items: stretch; padding: 8px 16px; overflow: visible; }
    :is(body.project-preferences-page, .settings-stage) .settings-navigation--codex .settings-nav-back { align-self: flex-start; margin: 0 0 8px; min-height: 44px; }
    :is(.project-preferences-page, .settings-stage) .settings-project-identity { display: none; }
    :is(body.project-preferences-page, .settings-stage) .settings-navigation--codex .settings-nav-body { display: flex; flex-direction: row; gap: 4px; overflow-x: auto; padding: 4px; }
    :is(body.project-preferences-page, .settings-stage) .settings-navigation--codex .settings-nav-body > a { flex: none; min-height: 44px; padding: 0 8px; border: 1px solid var(--line-strong); font-size: 12px; white-space: nowrap; }
    :is(body.project-preferences-page, .settings-stage) .settings-navigation--codex .settings-nav-body > a svg { display: none; }
    :is(body.project-preferences-page, .settings-stage) .settings-content { padding: 24px 24px 48px; scrollbar-gutter: auto; }
    :is(.project-preferences-page, .settings-stage) :is(.guidance-page-header) { gap: 16px; flex-wrap: wrap; }
    :is(.project-preferences-page, .settings-stage) :is(.settings-page-heading, .settings-heading, .guidance-page-header) h1 { font-size: 20px; }
    .sync-row { align-items: stretch; flex-direction: column; }
    .project-name-form .mw-setting-row__control { flex: 1 1 100%; flex-wrap: nowrap; }
    .project-name-form .mw-setting-row__control input { flex: 1; width: auto; }
    :is(.project-preferences-page, .settings-stage) :is(input:not([type=checkbox]):not([type=radio]), select, textarea) { font-size: 16px; min-height: 44px; }
    :is(.project-preferences-page, .settings-stage) button { min-height: 44px; }
    :is(.project-preferences-page, .settings-stage) .settings-save-footer { flex-direction: column; align-items: stretch; }
    :is(.project-preferences-page, .settings-stage) .guidance-page-header { flex-direction: row; }
    :is(.project-preferences-page, .settings-stage) .guidance-entry footer { flex-wrap: wrap; }
    :is(.project-preferences-page, .settings-stage) .guidance-editor { padding: 16px; }
    .settings-data-list > div { grid-template-columns: 1fr; gap: 4px; }
  }
  @media (prefers-reduced-motion: reduce) {
    :is(.project-preferences-page, .settings-stage) *, :is(.project-preferences-page, .settings-stage) *::after { transition: none !important; animation: none !important; }
  }

  .settings-segmented { display: flex; flex: none; padding: 4px; gap: 4px; border: 1px solid var(--line); border-radius: 10px; background: var(--nav-bg); }
  .settings-segmented[data-ui-language-options] { flex-wrap: wrap; max-width: 100%; }
  .settings-segmented > :is(button, a) { display: flex; align-items: center; justify-content: center; min-height: 30px; padding: 0 12px; border: 1px solid transparent; border-radius: 6px; color: var(--muted); background: transparent; text-decoration: none; font-size: 12px; white-space: nowrap; box-shadow: none; }
  .settings-segmented > :is([aria-pressed="true"], [aria-current="true"]) { border-color: var(--line); color: var(--ink); background: var(--paper); box-shadow: var(--lift-1); }
  :is(.project-preferences-page, .settings-stage) .settings-record-title p { max-width: 48ch; margin: 0; color: var(--muted); font-size: 12px; line-height: 1.7; }
  :is(.project-preferences-page, .settings-stage) .diagnostics-summary { margin: 0 0 12px; padding: 12px 16px 16px; border: 1px solid var(--line); border-radius: 12px; background: var(--paper); }
  :is(.project-preferences-page, .settings-stage) .diagnostics-summary h2, :is(.project-preferences-page, .settings-stage) .launcher-section h2 { font-size: 15px; }
  :is(.project-preferences-page, .settings-stage) .diagnostics-summary dl { grid-template-columns: 1fr; }
  :is(.project-preferences-page, .settings-stage) .diagnostics-summary dl > div { display: grid; grid-template-columns: 100px minmax(0, 1fr); gap: 16px; }
  :is(.project-preferences-page, .settings-stage) .diagnostics-summary dd { overflow-wrap: anywhere; }
  :is(.project-preferences-page, .settings-stage) .launcher-section { margin: 0 0 12px; padding: 12px 16px 8px; border: 1px solid var(--line); border-radius: 12px; background: var(--paper); }
  :is(.project-preferences-page, .settings-stage) .launcher-section ul { padding: 0; border: 0; background: transparent; }
  :is(.project-preferences-page, .settings-stage) .launcher-section li { border-radius: 0; border-bottom: 1px solid var(--line); padding: 16px 0; }
  :is(.project-preferences-page, .settings-stage) .launcher-section li:last-child { border-bottom: 0; }
  :is(body.project-preferences-page, .settings-stage) .settings-shell--standalone { grid-template-columns: minmax(0, 1fr); }
  @media (max-width: 760px) {
    :is(.project-preferences-page, .settings-stage) .settings-nav-group-label { display: none; }
    .settings-segmented { width: 100%; }
    .settings-segmented > :is(button, a) { flex: 1; min-height: 44px; padding: 0 8px; }
    .settings-segmented[data-ui-language-options] > :is(button, a) { flex: 1 1 auto; }
    :is(.project-preferences-page, .settings-stage) .diagnostics-summary dl > div { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  }



  /* Adding a project note keeps the editor in the available panel, with actions outside the field scroll. */
  :is(body.project-preferences-page, .settings-stage) .settings-content:has(.guidance-editor:not([hidden])) { display: flex; justify-content: center; overflow: hidden; padding: 24px clamp(24px, 4vw, 56px) 0; }
  :is(body.project-preferences-page, .settings-stage) .settings-content > .guidance-document:has(.guidance-editor:not([hidden])) { display: flex; flex: 1; flex-direction: column; overflow: hidden; }
  :is(.project-preferences-page, .settings-stage) .guidance-document:has(.guidance-editor:not([hidden])) > .settings-body { display: flex; flex: 1; min-height: 0; overflow: hidden; flex-direction: column; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-gutter: stable; padding: 4px 8px 24px 4px; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor-actions { flex: none; padding: 12px 0; border-top: 1px solid var(--line); background: var(--paper); }
  :is(.project-preferences-page, .settings-stage) .guidance-editor footer { display: flex; flex-direction: row; justify-content: flex-end; gap: 8px; margin: 0; padding: 0; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor-actions > [role=alert]:not([hidden]) { margin: 0 0 12px; max-height: 64px; overflow: auto; }
  /* The open editor marks its document (data-editing): a :has() followed by a broad selector here made the browser
     restyle the whole subtree of every :has() on the page with each node put in it (a long Assistant reply, a coloured change). */
  :is(.project-preferences-page, .settings-stage) .guidance-document[data-editing]:not([hidden]) > .guidance-page-header,
  :is(.project-preferences-page, .settings-stage) .guidance-document[data-editing]:not([hidden]) > .settings-body > :not(.guidance-editor) { display: none; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor:not([hidden]) { display: flex; flex: 1; flex-direction: column; min-height: 0; margin: 0; padding: 0; border: 0; border-radius: 0; background: var(--paper); overflow: hidden; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor > header { flex: none; padding: 0 4px 16px; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor h2 { font-size: 20px; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor form { display: flex; flex: 1; flex-direction: column; min-height: 0; margin: 0; gap: 0; overflow: hidden; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor-body > label { margin-top: 16px; }
  :is(.project-preferences-page, .settings-stage) .guidance-editor textarea { max-height: 280px; }
  @media (max-width: 760px) {
    :is(body.project-preferences-page, .settings-stage) .settings-content:has(.guidance-editor:not([hidden])) { padding: 16px 16px 0; }
    :is(.project-preferences-page, .settings-stage) .guidance-editor h2 { font-size: 20px; }
    :is(.project-preferences-page, .settings-stage) .guidance-editor > header { padding-bottom: 12px; }
    :is(.project-preferences-page, .settings-stage) .guidance-editor-actions { padding: 12px 0; }
  }

  @media (max-height: 480px) {
    :is(body.project-preferences-page, .settings-stage) {
      & .settings-content:has(.guidance-editor:not([hidden])) { padding-top: 12px; }
      & .guidance-editor > header { padding-bottom: 8px; }
      & .guidance-editor header p { display: none; }
      & .guidance-editor-actions { padding: 8px 0; }
    }
  }
`;
export const PROJECT_SETTINGS_PAGE_STYLES = /* @__PURE__ */ (() => SETTINGS_DOCUMENT_STYLES + PROJECT_SETTINGS_PAGE_BODY)();

/**
 * A project's 「目录」 (src/project-directories-section.ts), on the settings page and in the workbench's settings. A folder is one
 * row of this page's own (a setting row's height, padding and line, and nothing else of it) that never wraps: glyph, name with its marks,
 * the whole path cut at the end (its title holds it all), and its read-write switch and buttons on the right; narrow, they go under the
 * words. What a folder stands in for is a quiet line under it.
 */
export const PROJECT_DIRECTORIES_STYLES = `
  .project-directory {
    display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; align-items: center; gap: 4px 12px;
    min-width: 0; min-height: 60px; margin: 0; padding: 12px 0; border-bottom: 1px solid var(--line); box-sizing: border-box;
  }
  .project-directory__glyph { display: grid; place-items: center; align-self: start; height: 22px; color: var(--ink-soft); }
  .project-directory__glyph svg { width: 16px; height: 16px; }
  .project-directory__copy { display: grid; gap: 4px; min-width: 0; color: var(--ink); }
  .project-directory__head { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; font-weight: var(--weight-control, 500); line-height: 1.4; }
  .project-directory__name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .project-directory__roles { display: inline-flex; flex: none; gap: 4px; }
  .project-directory__path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 12px/1.5 var(--font-mono); color: var(--muted); }
  .project-directory__note { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
  .project-directory__note > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .project-directory__note svg { flex: none; width: 14px; height: 14px; }
  .project-directory__note.is-warning { color: var(--amber); }
  .project-directory__acts { display: flex; align-items: center; justify-content: flex-end; gap: 8px; max-width: 100%; }
  .project-directory__acts .mw-check-row { flex: none; font-size: 13px; white-space: nowrap; }
  .project-directory-link { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; align-items: center; gap: 8px; margin: -4px 0 0 32px; padding: 0 0 12px; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 13px; }
  .project-directory:has(+ .project-directory-link) { border-bottom: 0; }
  .project-directory-link > svg { width: 14px; height: 14px; color: var(--ink-soft); }
  .project-directory-link__copy { display: grid; min-width: 0; }
  .project-directory-link__copy > * { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .project-directory-link__copy > span { color: var(--ink); }
  .project-directory-link__copy > small { font-size: 12px; }
  .project-directory-link__acts { display: inline-flex; gap: 4px; }
  .project-directories-add input { width: 240px; min-width: 0; }
  .project-directories :is(.project-directory__acts, .mw-setting-row__control) .mw-btn { white-space: nowrap; }
  .project-directories [data-directories-default] .project-directory__path { display: block; max-width: 100%; }
  /* POLISH-29: a status line with nothing to say takes no room, so the sections keep their 32px apart. */
  .project-directories__status { margin: 8px 0 0; color: var(--muted); font-size: 13px; line-height: 20px; }
  .project-directories__status:empty { display: none; }
  .project-directories__status[data-tone=error] { color: var(--red); }
  @media (max-width: 760px) {
    .project-directory { grid-template-columns: 20px minmax(0, 1fr); }
    .project-directory__acts { grid-column: 2; justify-content: flex-start; }
    .project-directory-link { grid-template-columns: 16px minmax(0, 1fr); margin-left: 0; }
    .project-directory-link__acts { grid-column: 2; }
    .project-directories-add input { width: auto; flex: 1; }
    .project-directories-add .mw-setting-row__control { flex: 1 1 100%; flex-wrap: nowrap; }
  }
`;

/** 项目资料 in project settings (settings-knowledge.ts): flat rows on 1px rings like the memory page, state in a badge, dense meta line. */
export const KNOWLEDGE_SETTINGS_STYLES = `
  .knowledge-settings .knowledge-summary { margin: 8px 0 0; font-size: 13px; color: var(--ink-soft); }
  .knowledge-settings .knowledge-model-note { margin: 0 0 12px; padding: 10px 12px; border-radius: 8px; background: color-mix(in srgb, var(--tone-attention, var(--amber)) 10%, transparent); font-size: 13px; }
  .knowledge-settings .knowledge-select-all[hidden] { display: none; }
  .knowledge-settings .knowledge-quota-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; min-height: 60px; padding: 12px 0; }
  .knowledge-settings .knowledge-quota-copy { display: flex; flex-direction: column; gap: 8px; min-width: 0; flex: 1 1 240px; font-size: 13px; }
  .knowledge-settings .knowledge-quota-bar { max-width: 360px; }
  .knowledge-settings .knowledge-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 8px; }
  .knowledge-settings .knowledge-toolbar > .mw-select-picker { width: auto; flex: 0 0 auto; }
  .knowledge-settings .knowledge-toolbar > .mw-select-picker > .mw-select-picker__trigger { width: auto; min-width: 112px; }
  .knowledge-settings .knowledge-search { flex: 1 1 180px; min-width: 0; }
  .knowledge-settings .knowledge-batch { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 12px 0 0; padding: 6px 8px; border-radius: 8px; background: var(--nav-active); font-size: 13px; }
  .knowledge-settings .knowledge-batch > span { margin-right: 6px; }
  .knowledge-settings .knowledge-select-all { display: flex; align-items: center; gap: 12px; margin: 0; padding: 12px 0; border-bottom: 1px solid var(--line); font-size: 12px; color: var(--muted); }
  .knowledge-settings :is(.knowledge-list, .knowledge-receipt-list) { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .knowledge-settings :is(.knowledge-list, .knowledge-receipt-list) > li { border-bottom: 1px solid var(--line); }
  .knowledge-settings :is(.knowledge-list, .knowledge-receipt-list) > li.settings-muted { padding: 16px 0; font-size: 12px; }
  .knowledge-settings .knowledge-row { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: 4px 12px; padding: 12px 0; }
  .knowledge-settings .knowledge-row > input[type=checkbox] { margin-top: 3px; }
  .knowledge-settings .knowledge-row.is-excluded .knowledge-title { color: var(--muted); }
  .knowledge-settings .knowledge-row-copy { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .knowledge-settings .knowledge-title { all: unset; cursor: pointer; font-size: 13px; font-weight: 500; line-height: 1.5; overflow-wrap: anywhere; border-radius: 4px; }
  .knowledge-settings .knowledge-title:hover { text-decoration: underline; text-underline-offset: 3px; }
  .knowledge-settings .knowledge-title:focus-visible { outline: 2px solid var(--focus, var(--action)); outline-offset: 2px; }
  .knowledge-settings .knowledge-brief { margin: 0; font-size: 12px; line-height: 1.5; color: var(--ink-soft); overflow-wrap: anywhere; }
  .knowledge-settings .knowledge-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; font-size: 12px; color: var(--muted); }
  .knowledge-settings .knowledge-meta > span { overflow-wrap: anywhere; }
  .knowledge-settings .knowledge-tag { font-size: 11px; padding: 1px 8px; border-radius: 5px; box-shadow: 0 0 0 1px var(--line); color: var(--ink-soft); white-space: nowrap; }
  .knowledge-settings .knowledge-detail { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 10px; margin-top: 8px; padding-top: 10px; box-shadow: 0 -1px 0 var(--line); }
  .knowledge-settings .knowledge-failed { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; color: var(--tone-blocked, var(--red)); }
  .knowledge-settings .knowledge-fields { display: flex; flex-direction: column; gap: 10px; }
  .knowledge-settings .knowledge-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--ink-soft); }
  .knowledge-settings .knowledge-field-head { display: flex; align-items: center; gap: 8px; }
  .knowledge-settings .knowledge-mark { font-size: 11px; color: var(--tone-attention, var(--amber)); }
  .knowledge-settings .knowledge-field :is(.mw-input, .mw-textarea) { width: 100%; font-size: 13px; }
  .knowledge-settings .knowledge-suggestion { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px; border-radius: 6px; background: color-mix(in srgb, var(--tone-attention, var(--amber)) 9%, transparent); color: var(--ink); overflow-wrap: anywhere; }
  .knowledge-settings .knowledge-suggestion > span { flex: 1 1 200px; min-width: 0; }
  .knowledge-settings .knowledge-detail-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .knowledge-settings .knowledge-exclude { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; font-size: 12px; color: var(--ink-soft); }
  .knowledge-settings .knowledge-outline { font-size: 12px; }
  .knowledge-settings .knowledge-outline > summary { cursor: pointer; width: fit-content; color: var(--ink-soft); }
  .knowledge-settings .knowledge-outline ol { margin: 6px 0 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; }
  .knowledge-settings .knowledge-outline li { display: flex; flex-direction: column; gap: 2px; overflow-wrap: anywhere; }
  .knowledge-settings .knowledge-outline li > strong { font-weight: 500; }
  .knowledge-settings .knowledge-outline li > span { color: var(--ink-soft); }
  .knowledge-settings .knowledge-detail-receipts { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 12px; color: var(--muted); }
  .knowledge-settings .knowledge-receipt { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: baseline; gap: 10px; padding: 12px 0; font-size: 13px; }
  .knowledge-settings .knowledge-receipt > strong { font-weight: 500; white-space: nowrap; }
  .knowledge-settings .knowledge-receipt > span { overflow-wrap: anywhere; }
  .knowledge-settings .knowledge-receipt > .settings-muted { font-size: 12px; white-space: nowrap; }
  .knowledge-settings .knowledge-more { margin: 8px 0; }
  .knowledge-settings .knowledge-empty { padding: 12px 0; font-size: 13px; }
  @media (max-width: 600px) {
    .knowledge-settings .knowledge-receipt { grid-template-columns: minmax(0, 1fr); gap: 2px; }
    .knowledge-settings .knowledge-exclude { margin-left: 0; }
    .knowledge-settings .knowledge-select-all { margin-left: 0; }
  }
`;

/** The project materials picker (browser/knowledge/picker.ts): a form dialog, one checkbox row per piece, a file read beside the list
 * on a wide screen and one step at a time on a narrow one (design A), what is chosen above the buttons. */
export const KNOWLEDGE_PICKER_STYLES = `
  dialog.mw-dialog.knowledge-picker { width: min(560px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); padding: 20px; display: none; }
  dialog.mw-dialog.knowledge-picker[open] { display: grid; grid-template-rows: auto auto minmax(0, 1fr) auto auto auto; gap: 12px; }
  dialog.mw-dialog.knowledge-picker.has-preview { width: min(1080px, calc(100vw - 32px)); }
  .knowledge-picker-stage { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; min-height: 0; }
  .knowledge-picker.has-preview .knowledge-picker-stage { grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); }
  .knowledge-picker-preview { display: flex; flex-direction: column; min-height: 0; height: min(50dvh, 420px); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
  .knowledge-picker-preview[hidden] { display: none; }
  .knowledge-picker-preview-head { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-bottom: 1px solid var(--line); }
  .knowledge-picker-preview-head strong { font-size: 13px; overflow-wrap: anywhere; }
  .knowledge-picker-preview .side-materials-tools { padding: 6px 8px; }
  .knowledge-picker-preview-body { flex: 1; overflow: auto; }
  .knowledge-picker-row { display: flex; align-items: start; gap: 4px; }
  .knowledge-picker-row label { flex: 1; min-width: 0; }
  .knowledge-picker-chosen { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; max-height: 96px; overflow: auto; }
  .knowledge-picker-chosen li { display: flex; align-items: center; gap: 2px; padding: 2px 4px 2px 8px; border: 1px solid var(--line); border-radius: 999px; font-size: 12px; max-width: 100%; }
  .knowledge-picker-chosen span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  @media (max-width: 760px) {
    .knowledge-picker.has-preview .knowledge-picker-stage { grid-template-columns: minmax(0, 1fr); }
    .knowledge-picker.has-preview .knowledge-picker-list, .knowledge-picker.has-preview .knowledge-picker-tools { display: none; }
  }
  @media (min-width: 761px) { .knowledge-picker .knowledge-picker-preview-head [data-knowledge-picker-back] { display: none; } }
  .knowledge-picker header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .knowledge-picker h2 { margin: 0; font-size: 15px; font-weight: var(--weight-title, 600); }
  .knowledge-picker-tools { display: flex; flex-wrap: wrap; gap: 8px; }
  .knowledge-picker-tools > .mw-input { flex: 1 1 200px; min-width: 0; }
  .knowledge-picker-tools > .mw-select-picker { flex: 0 0 auto; width: auto; }
  .knowledge-picker-tools > .mw-select-picker > .mw-select-picker__trigger { width: auto; min-width: 112px; max-width: 160px; }
  .knowledge-picker-list { list-style: none; margin: 0; padding: 0; overflow: auto; height: min(50dvh, 420px); display: flex; flex-direction: column; gap: 2px; }
  .knowledge-picker-row label { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px; align-items: start; padding: 8px; border-radius: 8px; cursor: pointer; }
  .knowledge-picker-row label:hover { background: var(--nav-hover); }
  .knowledge-picker-row .mw-check { margin-top: 2px; }
  .knowledge-picker-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .knowledge-picker-copy strong { font-size: 13px; font-weight: 500; overflow-wrap: anywhere; }
  .knowledge-picker-copy small { font-size: 12px; color: var(--muted); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .knowledge-picker-empty { padding: 16px 8px; font-size: 13px; color: var(--muted); }
  .knowledge-picker-status { margin: 0; min-height: 1em; font-size: 12px; color: var(--muted); }
  .knowledge-picker footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
  .knowledge-picker-count { margin-right: auto; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
`;

/** The memory settings page (settings-memory.ts): flat rows on 1px rings, state only in colour, dense meta line. */
export const MEMORY_SETTINGS_STYLES = `
  .memory-settings .memory-summary { margin: 8px 0 0; font-size: 13px; color: var(--ink-soft); }
  .memory-settings :is(nav, div).memory-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 12px 0; }
  .memory-settings :is(.memory-toolbar, .memory-editor-fields) > .mw-select-picker { width: auto; flex: 0 0 auto; }
  .memory-settings :is(.memory-toolbar, .memory-editor-fields) > .mw-select-picker > .mw-select-picker__trigger { width: auto; min-width: 112px; }
  .memory-settings [data-memory-batch][hidden] { display: none; }
  .memory-settings :is([data-memory-previous], [data-memory-next])[hidden] { display: none; }
  .memory-settings .memory-list, .memory-settings .memory-change-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .memory-settings .memory-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--line); }
  .memory-settings .memory-row.is-off .memory-text { color: var(--muted); }
  .memory-settings .memory-row-copy { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .memory-settings .memory-text { font-size: 13px; font-weight: 500; line-height: 1.5; overflow-wrap: anywhere; }
  .memory-settings .memory-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; font-size: 12px; color: var(--muted); }
  .memory-settings .memory-meta > span { overflow-wrap: anywhere; }
  .memory-settings .memory-tag { font-size: 11px; padding: 1px 8px; border-radius: 5px; box-shadow: 0 0 0 1px var(--line); color: var(--ink-soft); white-space: nowrap; }
  .memory-settings .memory-tag--auto { color: var(--ink); background: var(--nav-active); }
  .memory-settings .memory-tag--state { color: var(--tone-attention, var(--amber)); }
  .memory-settings .memory-hold { font-size: 12px; color: var(--tone-attention, var(--amber)); }
  .memory-settings .memory-origin { font-size: 12px; color: var(--muted); }
  .memory-settings .memory-origin > summary { cursor: pointer; width: fit-content; list-style: none; }
  .memory-settings .memory-origin > summary::-webkit-details-marker { display: none; }
  .memory-settings .memory-origin > summary::after { content: " ›"; }
  .memory-settings .memory-origin[open] > summary::after { content: " ‹"; }
  .memory-settings .memory-origin > p { margin: 4px 0 0; overflow-wrap: anywhere; }
  .memory-settings .memory-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 4px; }
  .memory-settings .memory-more { position: relative; }
  .memory-settings .memory-more > summary { list-style: none; }
  .memory-settings .memory-more > summary::-webkit-details-marker { display: none; }
  .memory-settings .memory-menu { position: absolute; right: 0; top: calc(100% + 4px); z-index: 20; }
  .memory-settings .memory-change { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px; padding: 8px 0; border-bottom: 1px solid var(--line); }
  .memory-settings .memory-change-copy { display: flex; flex-direction: column; gap: 4px; min-width: 0; font-size: 13px; }
  .memory-settings .memory-change-copy > strong { font-weight: 500; overflow-wrap: anywhere; }
  .memory-settings .memory-change-copy > span { font-size: 12px; overflow-wrap: anywhere; }
  .memory-settings .memory-change.is-undone .memory-change-copy > strong { color: var(--muted); text-decoration: line-through; }
  .memory-settings .memory-editor { display: flex; flex-direction: column; gap: 8px; width: 100%; grid-column: 1 / -1; }
  .memory-settings .memory-editor-slot { margin-bottom: 8px; padding: 10px 12px; border-radius: 8px; box-shadow: 0 0 0 1px var(--line); }
  .memory-settings .memory-editor-text { width: 100%; font-size: 13px; line-height: 1.5; resize: vertical; }
  .memory-settings .memory-editor-fields { display: flex; flex-wrap: wrap; gap: 8px; }
  .memory-settings .memory-editor-fields .mw-input { flex: 1 1 200px; min-width: 0; }
  .memory-settings .memory-editor-actions { display: flex; gap: 8px; }
  .memory-settings .memory-history { margin-top: 4px; font-size: 12px; }
  .memory-settings .memory-history-list { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; }
  .memory-settings .memory-history-list li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
  .memory-settings .memory-history-version { color: var(--muted); white-space: nowrap; }
  .memory-settings .memory-pref-static .mw-setting-row__control { color: var(--muted); }
  .memory-settings .memory-pref-static.is-off strong { color: var(--muted); }
  .memory-settings .memory-project-choices { display: grid; gap: 8px; max-height: min(50vh, 360px); overflow: auto; }
  .memory-settings .memory-project-choices .mw-btn { justify-content: flex-start; overflow-wrap: anywhere; }
  .memory-settings .memory-rules-note { margin-top: 16px; font-size: 12px; }
  .memory-settings .memory-empty { padding: 12px 0; font-size: 13px; }
  .memory-settings .memory-pair-line { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 8px; padding: 6px 0; box-shadow: 0 -1px 0 var(--line); }
  .memory-settings .memory-pair-line:first-of-type { box-shadow: none; }
  .memory-settings .memory-pair-line .settings-muted { font-size: 12px; white-space: nowrap; }
  .memory-settings .memory-import { cursor: pointer; }
  @media (max-width: 600px) {
    .memory-settings .memory-row, .memory-settings .memory-change { grid-template-columns: minmax(0, 1fr); }
    .memory-settings .memory-actions { justify-content: flex-start; }
    .memory-settings .memory-menu { left: 0; right: auto; }
    .memory-settings .memory-pair-line { grid-template-columns: minmax(0, 1fr) auto; }
    .memory-settings .memory-pair-line .settings-muted { display: none; }
  }
`;

/** 插件 in project settings (settings-plugins.ts): flat rows under folds, the install preview on one hairline ring. */
export const PLUGIN_TRUST_SETTINGS_STYLES = `
  .plugin-trust-settings :is(.plugin-trust-list, .plugin-trust-rows) { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .plugin-trust-settings .plugin-trust-choice { display: flex; gap: 12px; align-items: center; justify-content: space-between; padding: 12px 0; }
  .plugin-trust-settings .plugin-trust-choice + .plugin-trust-choice { border-top: 1px solid var(--line); }
  .plugin-trust-settings .plugin-trust-choice > div { display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
  .plugin-trust-settings .plugin-trust-choice > button { flex: none; }
  .plugin-trust-settings .plugin-trust-service { display: flex; align-items: center; gap: 8px; }
  .plugin-trust-settings .plugin-trust-service .settings-connector-mark { width: 26px; height: 26px; padding: 4px; border-radius: 6px; }
  .plugin-trust-settings .plugin-trust-service :is(img, svg) { width: 18px; height: 18px; }
  .plugin-trust-settings .plugin-trust-count { color: var(--muted); font-size: 12px; font-weight: 400; }
  .plugin-trust-settings .plugin-trust-service > strong { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .plugin-trust-settings .plugin-trust-service > span { white-space: nowrap; }
  .plugin-trust-settings .plugin-trust-body { display: flex; flex-direction: column; gap: 16px; padding: 4px 0 16px; font-size: 13px; }
  .plugin-trust-settings .plugin-trust-group { display: flex; flex-direction: column; gap: 6px; }
  .plugin-trust-settings .plugin-trust-group > strong { font-size: 12px; font-weight: 500; color: var(--ink-soft); }
  .plugin-trust-settings .plugin-trust-rows > li { display: flex; flex-direction: column; gap: 2px; padding: 6px 0; overflow-wrap: anywhere; }
  .plugin-trust-settings .plugin-trust-rows > li > :first-child { font-weight: 500; }
  .plugin-trust-settings .plugin-trust-rows > li > :is(.mw-btn, .mw-switch) { align-self: flex-start; margin-top: 4px; }
  .plugin-trust-settings :is(.plugin-trust-services, .plugin-trust-origins) { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .plugin-trust-settings .plugin-trust-services { gap: 8px; }
  .plugin-trust-settings .plugin-trust-services > li { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 10px 12px; border-radius: 8px; box-shadow: 0 0 0 1px var(--line); }
  .plugin-trust-settings .plugin-trust-service-name { font-weight: 500; color: var(--ink); overflow-wrap: anywhere; }
  .plugin-trust-settings .plugin-trust-origins { gap: 4px; }
  .plugin-trust-settings .plugin-trust-origins > li { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 8px; min-width: 0; }
  .plugin-trust-settings .plugin-trust-origins code { min-width: 0; font: 12px/18px var(--font-mono, monospace); color: var(--ink); overflow-wrap: anywhere; word-break: break-all; }
  .plugin-trust-settings .plugin-trust-origin-new { font-size: 12px; line-height: 18px; color: var(--muted); }
  .plugin-trust-settings .plugin-trust-bundled { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .plugin-trust-settings .plugin-trust-bundled > :is(h3, p) { flex: 0 0 100%; margin: 0; }
  .plugin-trust-settings .plugin-trust-bundled > h3 { color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); }
  .plugin-trust-settings .plugin-trust-preview { margin-top: 16px; padding: 16px; border-radius: 12px; box-shadow: 0 0 0 1px var(--line); }
  .plugin-trust-settings .plugin-trust-review { display: flex; flex-direction: column; gap: 16px; font-size: 13px; }
  .plugin-trust-settings .plugin-trust-review h3 { margin: 0; font-size: 15px; font-weight: 600; }
  .plugin-trust-settings .plugin-trust-actions { display: flex; justify-content: flex-end; gap: 8px; }
  .plugin-trust-settings .plugin-trust-list > li.plugin-trust-result { padding: 8px 0 12px; }
  .plugin-trust-settings .plugin-trust-list > li.plugin-trust-result:is(:focus, :focus-visible) { outline: none; box-shadow: none; }
  .plugin-trust-settings .plugin-trust-kept { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; }
  .plugin-trust-settings .plugin-trust-kept > li { display: grid; grid-template-columns: 16px minmax(0, 1fr); column-gap: 8px; row-gap: 2px; padding: 6px 0; overflow-wrap: anywhere; }
  .plugin-trust-settings .plugin-trust-kept > li + li { border-top: 1px solid var(--line); }
  .plugin-trust-settings .plugin-trust-kept > li > svg { grid-row: span 2; width: 16px; height: 16px; margin-top: 2px; color: var(--muted); }
  .plugin-trust-settings .plugin-trust-kept > li > strong { font-size: 13px; font-weight: 500; color: var(--ink); }
  .plugin-trust-settings .plugin-trust-kept > li > span { font-size: 12px; line-height: 18px; color: var(--muted); }
`;

/** Product use of the reviewed list/detail and stacked-item specimens: 08's Skill parts in the plugin install review. The 「能力包」 page's own rules come with its program (browser/kit/styles.ts). */
export const SKILL_SETTINGS_STYLES = /* @__PURE__ */ (() => {
  return SKILL_PACK_STYLES + `
.skill-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-block: 16px; }
.skill-segments { display: flex; flex-wrap: wrap; gap: 4px; border: 0; padding: 0; margin: 8px 0; }
.skill-segments label { display: flex; align-items: center; justify-content: center; gap: 6px; flex: 1; padding: 8px; background: var(--nav-hover); border-radius: 8px; }
.skill-segments label:has(:checked) { background: var(--nav-active); }
.skill-enable-row { padding-block: 12px; border-bottom: 1px solid var(--line); }
.skill-sr { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
`;
})();
