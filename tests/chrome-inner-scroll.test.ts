import assert from "node:assert/strict";
import test from "node:test";
import {
  renderMolisWorkArrivalStylesheet,
  renderMolisWorkSettingsStylesheet,
  renderMolisWorkWorkbenchStylesheet,
  renderMolisWorkWorkbenchWithPluginStylesheets,
} from "./workbench-renderer-fixture.js";

test("chooser, settings, and workbench keep titles pinned and scroll only the content lists", () => {
  const arrival = renderMolisWorkArrivalStylesheet();
  const settings = renderMolisWorkSettingsStylesheet();
  const workbench = renderMolisWorkWorkbenchStylesheet();
  // Shelf brings its own sheet (PG-070); its rules are read where the page with its frame has them.
  const withPlugins = renderMolisWorkWorkbenchWithPluginStylesheets();

  // The way in is one fixed frame: titlebar, stage, bar. The page never scrolls; the directory and the sheet do.
  assert.match(arrival, /html:has\(> body\.arrival-page\), body\.arrival-page \{[^}]*overflow: hidden;/);
  assert.match(arrival, /\.arrival-stage \{[^}]*min-height: 0;[^}]*overflow: hidden;/);
  assert.match(arrival, /\.stage-side \{[^}]*min-height: 0;[^}]*overflow: hidden;/);
  assert.match(arrival, /\.chooser-dir \{ flex: 1; min-height: 0; overflow: auto;/);
  assert.match(arrival, /\.stage-sheet \{[^}]*min-height: 0;[^}]*overflow: auto;/);
  // On a phone the directory is capped so the brief keeps the larger part of the stage. The two-row bar also covers narrow desktop windows.
  assert.match(arrival, /\.stage-split > \.stage-side \{ max-height: 36vh; overflow: auto; \}/);
  assert.match(arrival, /@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(arrival, /project-index-page|\.project-card\b|\.project-index-body/);

  assert.match(settings, /body\.settings-page \{[^}]*overflow: hidden;/);
  assert.match(settings, /\.settings-content \{[^}]*overflow: hidden;/);
  // Both settings bodies render data-desktop-shell="false", so no body.settings-page[data-desktop-shell="true"] rule ever applied:
  // personal-workbench-v3's two-column .settings-content went in W5-05 slice 5, the projects-section .settings-content in the
  // desktop-shell dead-selector slice.
  assert.match(settings, /\.settings-body \{[^}]*overflow: auto;[^}]*overscroll-behavior: contain;/);
  assert.doesNotMatch(settings, /\.settings-shell \{ height: calc\(100dvh - 58px\)/);

  assert.match(workbench, /body\.immersive-workbench \{[\s\S]*overflow: hidden;[\s\S]*overscroll-behavior: none;/);
  assert.ok(workbench.includes("immersive-plugin-stage > * { position: absolute; inset: 0; min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; }"));
  assert.ok(withPlugins.includes("immersive-plugin-stage > .goal-canvas-shell"));
  assert.ok(withPlugins.includes("tab-pane-body > .goal-canvas-shell"));
  assert.ok(workbench.includes("tab-workspace { position: absolute; inset: 0"));
  assert.ok(workbench.includes(":is(.immersive-plugin-stage > .immersive-market, .tab-workspace-exclusive > .immersive-market, .tab-pane-body > .immersive-market) { overflow: hidden; display: flex; flex-direction: column;"));
  assert.ok(workbench.includes("plugin-market-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain;"));
  assert.match(workbench, /\.plugin-market-search \{[\s\S]*min-height: 40px/);
  assert.doesNotMatch(workbench, /\.plugin-market-search input \{[^}]*border: 1px solid/);
  assert.doesNotMatch(workbench, /\.plugin-market-search svg \{[^}]*position: absolute/);
  assert.match(workbench, /\.global-search-field input \{[\s\S]*appearance: none; -webkit-appearance: none;/);
  assert.match(workbench, /:not\(\.global-search-query\)/);
  assert.match(workbench, /\.global-search-field input:is\(:focus, :focus-visible\) \{[\s\S]*background: transparent;/);
  assert.ok(workbench.includes("plugin-market-list { display: grid;"));
  assert.doesNotMatch(workbench, /plugin-market-grid article \{ padding: 24px;/);
  assert.match(withPlugins, /\.feed-workbench\.plugin-stage-shell\[data-feed-stage-shell\] \{[^}]*padding: 0;[^}]*overflow: hidden;/);
  assert.match(withPlugins, /> \.feed-column > \.mw-stage-list \{[^}]*overflow: auto; overscroll-behavior: contain;/);
  assert.match(withPlugins, /mw-stage-list \.mw-collection-fold > summary/);
  assert.match(withPlugins, /plugin-stage-list \.mw-collection-fold \.mw-stage-entry \{ padding-left: 24px; \}/);
  assert.match(workbench, /plugin-stage-list \.mw-collection-fold > :is\(\.mw-dir-row, a\.mw-dir-row\) \{ padding-left: 24px; \}/);
  assert.match(withPlugins, /\[data-shelf\] \.mw-collection-fold \.shelf-row \{ padding-left: 24px; \}/);
  assert.doesNotMatch(withPlugins, /plugin-stage-shell\[data-expanded="true"\] \.shelf-stage-chrome \{ display: none; \}/);
  // An open file takes the whole stage: the directory is not kept beside it at any width.
  assert.doesNotMatch(withPlugins, /\[data-shelf-stage-shell\]\[data-expanded="true"\] > \[data-shelf="directory"\] \{[^}]*width: 213px/);
  assert.match(workbench, /plugin-stage-list \.artifact-empty \{ max-width: 32ch;/);
  // Spacing snapped to the 4/8/12/16 scale in the visual refinement (spec → 第三轮 · 间距与形状); the indent stays 24px.
  assert.match(withPlugins, /mw-stage-list \.mw-collection-empty \{ margin: 0; padding: 8px 8px 12px 24px;/);
  // No region draws a scrollbar; one design-system rule hides them all (tests/scrollbars-hidden.test.ts).
  assert.ok(workbench.includes("@media not (forced-colors:active){*{scrollbar-width:none}*::-webkit-scrollbar{display:none;width:0;height:0}}"));
  // Project home (DESIGN.md → Home): the home column scrolls in its own box under fixed chrome; it has no shortcut margin any more.
  assert.match(workbench, /\.immersive-home \.home-scroll \{ flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain;/);
  assert.doesNotMatch(workbench, /\.home-shortcuts/);
  // 91B-2 (Goals): an open Goal takes the whole stage too; its list is no longer kept beside it as a 280px column.
  assert.doesNotMatch(withPlugins, /\[data-board-view="list"\]\[data-expanded="true"\] \{[\s\S]*grid-template-columns: var\(--tree-width\) minmax\(0, 1fr\)/);
  // An open record takes the whole stage (36A, 2026-11-21): its list is not kept beside it; the record's own bar has the way back.
  assert.match(workbench, /body\.immersive-workbench \.plugin-stage-shell\[data-expanded="true"\] \{\s*display: block;[^{}]*:is\(\.plugin-stage-chrome, \.plugin-stage-list\) \{ display: none !important; \}\s*\.plugin-stage-workspace \{\s*position: absolute; inset: 0;/);
  assert.doesNotMatch(workbench, /\.plugin-stage-shell\[data-expanded="true"\] \{[^}]*grid-template-columns: var\(--tree-width/);
  assert.match(workbench, /\.plugin-stage-list \.mw-dir-row-wrap:has\(\.is-selected\)::before,[\s\S]*content: none; display: none; width: 0;/);
  // Bar insets and the back button's optical pull snapped to the 4/8 scale in the visual refinement
  // (spec → 第三轮 · 间距与形状): 20px → 24px, -6px → -8px, 10px → 12px. The bars are still pinned the same way.
  assert.match(workbench, /\.plugin-stage-detail-bar \{[\s\S]*padding: 8px 16px 8px 24px;/);
  assert.match(workbench, /\.plugin-stage-detail-bar\[data-stage-back-only\] \{[\s\S]*position: absolute;/);
  assert.match(withPlugins, /\.plugin-stage-detail-bar > \.mw-detail-kicker \{[\s\S]*margin: 0;/);
  assert.match(workbench, /\.plugin-stage-detail-bar > h1 \{[\s\S]*font-size: 13px;/);
  assert.match(workbench, /\.plugin-stage-back \{[\s\S]*margin-left: -8px;/);
  assert.match(withPlugins, /body\.immersive-workbench \.goal-node-toolbar \{ min-height: 32px; padding: 4px 12px; gap: 8px; \}/);
  assert.match(workbench, /body\.immersive-workbench \.plugin-stage-detail-bar \{ min-height: 32px; padding: 4px 12px; gap: 8px; \}/);
  assert.match(workbench, /plugin-stage-workspace \.artifact-detail,[\s\S]*plugin-stage-workspace \.artifact-empty \{ max-width: none; margin: 0; \}/);
  assert.doesNotMatch(workbench, /plugin-stage-workspace \.artifact-empty \{ max-width: 800px; margin: 24px auto; \}/);
  assert.match(workbench, /immersive-plugin-stage > \.plugin-stage-shell[\s\S]*?padding: 0;/);
  // D6-01: the desktop window marks <html> only; nothing keys on a body copy of the mark.
  assert.doesNotMatch(workbench, /body[.\w-]*\[data-native-desktop/);
  assert.match(workbench, /body\.immersive-workbench \{[\s\S]*--control-h: 28px;/);
  assert.match(workbench, /:is\(body\.project-preferences-page, \.settings-stage\), body\.settings-page \{ --control-h: 32px; \}/);
  assert.doesNotMatch(workbench, /:is\(body\.project-preferences-page, \.settings-stage\) \{ --control-h: 28px; \}/);
});

test("feed stage search keeps a single frame", () => {
  const workbench = renderMolisWorkWorkbenchWithPluginStylesheets();
  assert.match(workbench, /:not\(\[data-mw-plain-input\]\)/);
  assert.match(workbench, /\.feed-search-row \{[^}]*box-shadow: inset 0 0 0 1px var\(--line\)/);
  assert.match(workbench, /\.feed-search-row \.feed-stage-search \{[^}]*border: 0;/);
  assert.match(workbench, /\.feed-search-row \.feed-stage-search input \{[^}]*border: 0; appearance: none; -webkit-appearance: none; background: transparent; box-shadow: none; outline: 0;/);
  assert.doesNotMatch(workbench, /\.feed-stage-search input \{[^}]*border: 1px solid/);
});

test("Capabilities keeps the editor pinned and scrolls its columns", () => {
  const settings = renderMolisWorkSettingsStylesheet();
  const editor = settings.match(/^\s*\.capabilities-editor\s*\{([^}]+)\}/m)?.[1] ?? "";
  const columns = settings.match(/^\s*\.capabilities-columns\s*\{([^}]+)\}/m)?.[1] ?? "";
  const workspace = settings.match(/\.plugin-stage-workspace\s*>\s*\.capabilities-editor\s*\{([^}]+)\}/)?.[1] ?? "";
  for (const rule of [editor, columns, workspace]) {
    assert.match(rule, /\bflex:\s*1\s*;/);
    assert.doesNotMatch(rule, /\bflex:\s*none\b/);
    assert.match(rule, /min-height:\s*0\s*;/);
  }
  assert.match(editor, /overflow:\s*hidden\s*;/);
  assert.doesNotMatch(editor, /overflow:\s*visible\b/);
  assert.match(columns, /overflow:\s*auto\s*;/);
  assert.match(columns, /overscroll-behavior:\s*contain\s*;/);
});

test("Form editors scroll inside their pinned workspace", () => {
  const workbench = renderMolisWorkWorkbenchWithPluginStylesheets();
  const formWorkspace = workbench.match(/\.form-workspace \{[^}]+\}/)?.[0] ?? "";
  assert.match(formWorkspace, /flex: 1;/);
  assert.match(formWorkspace, /overflow: auto;/);
  assert.match(formWorkspace, /overscroll-behavior: contain;/);
  assert.doesNotMatch(formWorkspace, /overflow: visible;/);
  assert.doesNotMatch(formWorkspace, /flex: none;/);
  assert.match(workbench, /plugin-stage-workspace > \.form-workspace \{ flex: 1; min-height: 0; \}/);
  assert.doesNotMatch(workbench, /plugin-stage-workspace > \.form-workspace \{ flex: none;/);
});

test("RAC-1823 no served stylesheet has a rule for the assistant island's classes, and the rail has none for a market entry", () => {
  // Nothing writes the classes `assistant-island` and `assistant-island-card` any more. The attribute data-assistant-island and
  // the variable --assistant-island-row are live and are not matched by a dotted class.
  const sheets = {
    arrival: renderMolisWorkArrivalStylesheet(),
    settings: renderMolisWorkSettingsStylesheet(),
    workbench: renderMolisWorkWorkbenchWithPluginStylesheets(),
  };
  for (const [name, sheet] of Object.entries(sheets)) assert.doesNotMatch(sheet, /\.assistant-island/, `the ${name} sheet has no rule for .assistant-island or .assistant-island-card`);
  assert.doesNotMatch(sheets.workbench, /\.plugin-rail \[data-plugin-id="market"\]/, "the rail draws no market entry, so it has no rule for one");
});
