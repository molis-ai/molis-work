import { runInNewContext } from "node:vm";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import test from "node:test";

import {
  BASELINE_SKIN,
  COSS_CONTROL_STYLES,
  DEVICE_PREFERENCES_CLIENT_SCRIPT,
  PRIMITIVE_STYLES,
  INTERACTION_TEXTURE_STYLES,
  MICRO_INTERACTION_CLIENT_SCRIPT,
  MOLIS_WORK_DENSITY_STORAGE_KEY,
  MOLIS_WORK_TERMINAL_THEME_STORAGE_KEY,
  MOLIS_WORK_THEME_STORAGE_KEY,
  THEME_BOOTSTRAP_SCRIPT,
  TYPEFACE_STYLES,
  VISUAL_FOUNDATION_CLIENT_SCRIPT,
  VISUAL_FOUNDATION_STYLES,
  baselinePackageFile,
  renderSkinScope,
} from "@molis-ai/molis-work-design-system";
import { pluginWorkbenchClientAsset, pluginWorkbenchPacks } from "@molis-ai/molis-work-app-workbench";
import { STYLES } from "@molis-ai/molis-work-app-workbench/testing";
import { createLocalWebAssets } from "@molis-ai/molis-work-app-local-host/testing";
import {
  renderMolisWorkArrivalStylesheet,
  renderMolisWorkSettingsStylesheet,
  renderMolisWorkWorkbenchStylesheet,
  renderMolisWorkWorkbenchWithPluginStylesheets,
} from "./workbench-renderer-fixture.js";

// Soft Workbench (specs/archive/soft-workbench-rollout): every layer takes its base tokens from one helper.
test("PAS-14 page styles apply each shared control overlay once and standalone foundation retains both", () => {
  for (const render of [renderMolisWorkArrivalStylesheet, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchStylesheet]) {
    const sheet = render();
    for (const overlay of [COSS_CONTROL_STYLES, PRIMITIVE_STYLES]) {
      assert.equal(sheet.split(overlay).length - 1, 1, "only the final control overlay remains");
      assert.ok(VISUAL_FOUNDATION_STYLES.includes(overlay), "standalone consumers keep controls");
    }
    assert.ok(sheet.indexOf(COSS_CONTROL_STYLES) < sheet.indexOf(PRIMITIVE_STYLES), "overlay precedence stays unchanged");
  }
});

test("FSS-58 the baseline skin defines the shell colors once before the component styles", () => {
  const baseline = renderSkinScope(BASELINE_SKIN, true);
  for (const sheet of [VISUAL_FOUNDATION_STYLES, renderMolisWorkArrivalStylesheet(), renderMolisWorkSettingsStylesheet(), renderMolisWorkWorkbenchStylesheet()]) {
    assert.equal(sheet.split(baseline).length - 1, 1);
  }
  for (const sheet of [STYLES, COSS_CONTROL_STYLES, INTERACTION_TEXTURE_STYLES]) {
    assert.doesNotMatch(sheet, /--(?:page|paper|ink):\s*#/u);
  }
});

test("visual foundation enhances visible selects onto mw-menu", () => {
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /data-mw-select-picker/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /className = "mw-menu mw-select-picker__menu"/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /dataset\.mwSelectSkip === "true"/);
  assert.match(VISUAL_FOUNDATION_STYLES, /\.mw-select-picker__menu/);
  const workbench = renderMolisWorkWorkbenchWithPluginStylesheets();
  assert.match(workbench, /\.mw-select-picker \{/);
  assert.match(workbench, /\.dataset-col-tools :is\(\.mw-select, \.mw-select-picker\)/);
  // RAC-705 (PG-075): every work surface gets the one neutral tint; no selector is written for a plugin.
  assert.match(workbench, /\[data-work-surface\][^{}]*\{ --plugin-tint: var\(--ink-soft\); \}/);
  assert.match(workbench, /@keyframes craft-rise \{/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /--seg-tint/);
});

test("visual foundation keeps Light, Dark, and System as local presentation choices", () => {
  assert.equal(MOLIS_WORK_THEME_STORAGE_KEY, "molis-work:theme");
  assert.match(THEME_BOOTSTRAP_SCRIPT, /localStorage\.getItem/);
  assert.match(THEME_BOOTSTRAP_SCRIPT, /prefers-color-scheme: dark/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /data-theme-option/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /localStorage\.setItem/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /addEventListener\?\.\("change"/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /dataset\.navigationPending = "true"/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /a\[aria-busy="true"\]/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /event\.defaultPrevented/);
  assert.doesNotMatch(
    VISUAL_FOUNDATION_CLIENT_SCRIPT,
    /dataset\.navigationPending = "true";\s*anchor\.setAttribute\("aria-busy", "true"\);\s*\}, true\)/,
  );
  assert.match(VISUAL_FOUNDATION_STYLES, /data-navigation-pending="true"/);
});

// Soft Workbench (DESIGN.md → Primary): graphite action in both themes, and no `!important` skin that
// would stop a disabled or hovered primary from showing its own state.
test("primary and danger buttons keep semantic foregrounds across Light and Dark", () => {
  const arrivalStyles = renderMolisWorkArrivalStylesheet();
  const settingsStyles = renderMolisWorkSettingsStylesheet();
  const workbenchStyles = renderMolisWorkWorkbenchStylesheet();
  assert.match(VISUAL_FOUNDATION_STYLES, /--action: #2A2420;[\s\S]*--action-ink: #FFF9F0;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /data-resolved-theme="dark"[\s\S]*--action: #F4EDE4;[\s\S]*--action-ink: #242529;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /--danger-action: var\(--red\);[\s\S]*--danger-action-ink: var\(--page\);/);
  assert.match(VISUAL_FOUNDATION_STYLES, /\.mw-btn--primary[\s\S]*background: var\(--action\);[\s\S]*color: var\(--action-ink\);/);
  assert.doesNotMatch(VISUAL_FOUNDATION_STYLES, /\.mw-btn--primary[^{}]*\{[^}]*background: var\(--action\) !important/);
  assert.match(arrivalStyles, /\.mw-btn--primary[\s\S]*background: var\(--action\)/);
  assert.match(settingsStyles, /\.mw-btn--primary[\s\S]*background: var\(--action\)/);
  // The danger button is a red wash with red words; --danger-action stays the solid fill for confirming states.
  assert.match(workbenchStyles, /\.mw-btn--danger \{[^}]*background: color-mix\(in srgb, var\(--red\) 10%, transparent\); color: var\(--red\);/);
  assert.doesNotMatch(workbenchStyles, /\.mw-btn--danger \{[^}]*!important/);
  assert.doesNotMatch(VISUAL_FOUNDATION_STYLES, /\.source-now button \{[^}]*color: #fff;[^}]*background: var\(--ink\)/);
});

test("visual foundation shares Garden & Pottery across workbench and settings", () => {
  assert.match(VISUAL_FOUNDATION_STYLES, /--page: #F7F1E7;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /--shadow-soft: 0 0 0 .5px/);
  assert.match(VISUAL_FOUNDATION_STYLES, /--paper: #F7F1E7;/);
  // spec → 第三轮 · 视觉精修 + 决定 60: muted and faint keep >= 4.5:1 on sunlit paper.
  assert.match(VISUAL_FOUNDATION_STYLES, /--muted: #6D625B;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /--faint: #6D625B;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /--action: #2A2420;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /--radius-surface: 16px;/);
  assert.match(renderMolisWorkWorkbenchStylesheet(), /body\[data-board-view\] \.document-pane,[\s\S]*border-radius: 0;[\s\S]*box-shadow: none;/);
  assert.match(renderMolisWorkWorkbenchStylesheet(), /\.tree-node\.is-selected \{[^}]*background: var\(--nav-active\);[^}]*box-shadow: none;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /\.settings-navigation a\[aria-current="page"\][\s\S]*background: var\(--nav-active\);/);
});

test("workbench chrome no longer ships Ant Design selected blues", () => {
  const workbenchStyles = renderMolisWorkWorkbenchStylesheet();
  assert.doesNotMatch(workbenchStyles, /#1677ff|#1677ed|#328bff/);
  assert.doesNotMatch(workbenchStyles, /linear-gradient\(180deg,\s*#328bff/);
  assert.doesNotMatch(workbenchStyles, /rgba\(22,\s*119,\s*255/);
  assert.match(workbenchStyles, /\.tree-node\.is-selected \{ color: var\(--ink\); background: var\(--nav-active\)/);
});

test("desktop Diagnostics cards keep content inset and actions grouped", () => {
  const stylesheet = renderMolisWorkSettingsStylesheet();
  assert.match(stylesheet, /\.diagnostics-summary > div:first-child \{[^}]*align-items: flex-start;[^}]*justify-content: space-between;/);
  assert.doesNotMatch(stylesheet, /\.diagnostics-summary > div \{/);
});

test("visual foundation keeps Standard and Compact as local presentation choices", () => {
  assert.equal(MOLIS_WORK_DENSITY_STORAGE_KEY, "molis-work:density");
  assert.match(THEME_BOOTSTRAP_SCRIPT, /molis-work:density/);
  assert.match(THEME_BOOTSTRAP_SCRIPT, /dataset\.density = density/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /data-density-option/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /applyDensity/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /localStorage\.setItem\(densityKey/);
  assert.match(VISUAL_FOUNDATION_STYLES, /@media \(min-width: 761px\)/);
  assert.match(VISUAL_FOUNDATION_STYLES, /data-density="compact"/);
  // The compact rules are scoped to the Goals page body (PEQ-08: delivered in Goals' on-demand sheet).
  const withPlugins = renderMolisWorkWorkbenchWithPluginStylesheets();
  assert.match(withPlugins, /html\[data-density="compact"\] body\[data-board-view\] \.tree-row \{/);
  assert.doesNotMatch(withPlugins, /data-board-view="decisions"/);
  assert.match(withPlugins, /\.tree-row \{\s*min-height: 27px;/);
  // BL-121 3 (T-337): the compact child indent stays, as an intentional behaviour. `:not(:empty)` is the explicit
  // specificity that still beats goal-canvas.ts's flat stage list (0,4,2 against 0,4,1); if the indent is dropped on purpose, change both.
  assert.match(withPlugins, /html\[data-density="compact"\] body\[data-board-view\] \.tree-children:not\(:empty\) \{\s*margin-left: 8px;\s*padding-left: 4px;/);
  assert.match(withPlugins, /\.tree-node \{\s*min-height: 25px;/);
  assert.match(withPlugins, /\.goal-document \{\s*width: min\(100%, 1120px\);/);
  assert.match(withPlugins, /data-desktop-shell="true"[^}]+\.goal-document \{\s*padding: 12px 16px 32px;/); // spec → 第三轮 · 视觉精修: spacing scale
  const compactSelectorHeaders = [...withPlugins.matchAll(/([^{}]+)\{/g)]
    .map((match) => match[1] ?? "")
    .filter((selector) => selector.includes('data-density="compact"'))
    .join("\n");
  assert.ok(compactSelectorHeaders.length > 0);
  assert.doesNotMatch(compactSelectorHeaders, /\.tui-/);
});

test("visual foundation leaves Home appearance to the document", () => {
  assert.doesNotMatch(THEME_BOOTSTRAP_SCRIPT, /molis-work:skin|dataset\.skin/);
  assert.doesNotMatch(VISUAL_FOUNDATION_CLIENT_SCRIPT, /data-skin-option|applySkin/);
  for (const render of [renderMolisWorkArrivalStylesheet, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchStylesheet]) {
    assert.doesNotMatch(render(), /data-skin="(?:tray|pill)"/u);
  }
});

test("visual foundation keeps terminal appearance separate and local", () => {
  assert.equal(MOLIS_WORK_TERMINAL_THEME_STORAGE_KEY, "molis-work:terminal-theme");
  assert.match(THEME_BOOTSTRAP_SCRIPT, /dataset\.resolvedTerminalTheme/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /data-terminal-theme-option/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /applyTerminalTheme/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /molis-work:terminal-theme-change/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /localStorage\.setItem\(terminalThemeKey/);
});

test("narrow settings keep one compact readable navigation layer", () => {
  const stylesheet = renderMolisWorkSettingsStylesheet();
  assert.match(
    VISUAL_FOUNDATION_STYLES,
    /@media \(max-width: 760px\)[\s\S]*\.settings-navigation \{[^}]*padding: 8px 8px;[^}]*\}[\s\S]*\.settings-navigation a \{ min-height: 44px; \}/,
  );
  assert.doesNotMatch(
    stylesheet,
    /\.preference-section|\.preference-options--density|\.settings-action-section|\.settings-import-row/,
  );
});

test("visual foundation keeps the Goal navigator dense and relationships progressive", () => {
  const withPlugins = renderMolisWorkWorkbenchWithPluginStylesheets();
  assert.match(VISUAL_FOUNDATION_STYLES, /\.tree-progress/);
  assert.match(VISUAL_FOUNDATION_STYLES, /\.tree-relations > summary/);
  assert.match(VISUAL_FOUNDATION_STYLES, /\.tree-relations\[open\]/);
  assert.match(withPlugins, /\.mw-object-status \{[^}]*--mw-object-status-tone: var\(--tone-idle\)/);
  assert.match(withPlugins, /border: 1px solid color-mix\(in srgb, var\(--mw-object-status-tone\) 28%, var\(--line\)\)/);
  assert.match(withPlugins, /\.goal-status--execution_blocked,[^{]*\{[^}]*--mw-object-status-tone: var\(--tone-blocked\)/);
});

test("Goal Tree keeps each stable Goal id visible beside its title", () => {
  const goalIdRule = VISUAL_FOUNDATION_STYLES.match(/\.tree-copy > small \{([^}]*)\}/)?.[1] ?? "";
  assert.match(goalIdRule, /display:\s*block/);
  assert.doesNotMatch(goalIdRule, /display:\s*none/);
  assert.match(goalIdRule, /min-width:\s*max-content/);
  assert.match(goalIdRule, /max-width:\s*none/);
  assert.match(goalIdRule, /overflow:\s*visible/);
  assert.match(goalIdRule, /text-overflow:\s*clip/);
});

test("runtime keeps a configurable terminal canvas", () => {
  assert.match(VISUAL_FOUNDATION_STYLES, /--terminal-muted: #b5b5bd;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /--terminal-faint: #92929b;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /data-resolved-terminal-theme="light"[\s\S]*--terminal: #fbfbfc;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /data-resolved-terminal-theme="dark"[\s\S]*--terminal: #101012;/);
});

test("visual foundation makes the default Goal view an action-led Focus", () => {
  const withPlugins = renderMolisWorkWorkbenchWithPluginStylesheets();
  assert.match(withPlugins, /\.goal-focus-outcome/);
  assert.match(withPlugins, /\.goal-focus-criteria/);
  assert.match(withPlugins, /\.goal-now-blockers--clear/);
  // calm-desktop's .goal-focus-layout, .goal-focus-aside and compact .goal-now padding went with it in W5-05 slice 5: no template draws those elements.
  assert.doesNotMatch(withPlugins, /\.goal-now-mark/);
});

test("visual foundation gives every Focus detail one responsive section deck", () => {
  // calm-desktop's --focus-canvas-inset clamp went in W5-05 slice 5: later layers set the inset (0px, 8px), so it decided no value; so did its 700px two-column row and the relations comment.
  const withPlugins = renderMolisWorkWorkbenchWithPluginStylesheets();
  assert.match(withPlugins, /\.goal-document \{[\s\S]*background: transparent;[\s\S]*display: grid;[\s\S]*gap: 16px;/); // spacing scale
  // 91B-2: a Goal in the trash reads like any open Goal, one column without panels, so no template draws .goal-hero or .goal-workspace-panels.
  assert.doesNotMatch(withPlugins, /\.goal-hero\b|\.goal-workspace-panels\b/);
  assert.match(withPlugins, /\.focus-section-card-row \{[\s\S]*display: grid;[\s\S]*repeat\(auto-fit, minmax\(136px, 1fr\)\)/);
  assert.match(withPlugins, /\.focus-section-card-copy > small \{[\s\S]*max-height: none;[\s\S]*overflow: visible;/);
  assert.match(withPlugins, /\.focus-section-card-trigger,[\s\S]*height: 100%;[\s\S]*align-items: start;/);
  assert.doesNotMatch(withPlugins.slice(withPlugins.lastIndexOf("/* Focus is an inset reading surface")), /\.focus-section-card\.is-active \{[^}]*flex:/);
  assert.match(withPlugins, /\.focus-section-stage \{[\s\S]*margin-top: 12px;[\s\S]*display: grid;/);
  assert.match(withPlugins, /\.focus-section-card-reveal \{[\s\S]*clip-path: inset\(0 0 10% 0 round 12px\);/);
  assert.match(withPlugins, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.focus-section-card[\s\S]*transition: none;/);
  assert.match(withPlugins, /\.focus-section-card-reveal \.relation-row \{[\s\S]*grid-template-columns: 54px minmax\(0, 1fr\) auto 16px;[\s\S]*justify-content: stretch;/);
  assert.match(withPlugins, /\.relation-goal-id, \.relation-path, \.relation-reason[\s\S]*background: transparent !important;/);
});

test("final interaction texture keeps Light and Dark type readable on distinct surfaces", () => {
  const baseline = renderSkinScope(BASELINE_SKIN, true);
  const light = baseline.match(/color-scheme: light;([^}]+)/u)?.[1] ?? "";
  const dark = baseline.match(/color-scheme: dark;([^}]+)/u)?.[1] ?? "";
  for (const word of ["--page: #F7F1E7;", "--paper: #F7F1E7;", "--ink: #2A2420;", "--muted: #6D625B;", "--faint: #6D625B;"]) {
    assert.ok(light.includes(word), word);
  }
  for (const word of ["--page: #191A1D;", "--paper: #191A1D;", "--ink: #F4EDE4;", "--muted: #C5B9AD;", "--faint: #C5B9AD;"]) {
    assert.ok(dark.includes(word), word);
  }
  assert.match(light, /--hue-indigo: #4B4F87;/);
  assert.match(light, /--blue: var\(--accent\)/);
  assert.match(light, /--focus-stroke: 2px solid var\(--focus-ring\);/);
  assert.match(light, /--focus-stroke-inset: 1px;/);
  assert.doesNotMatch(baseline, /--focus-stroke: 1px solid var\(--ink\)/);
  assert.match(light, /--content-accent: var\(--action\)/);
  assert.match(light, /--mark-slate: #3354A3;/);
  const withPlugins = renderMolisWorkWorkbenchWithPluginStylesheets();
  assert.match(withPlugins, /\n  \.mw-object-status \{ --mw-object-status-tone: var\(--tone-idle\); \}\n  \.mw-object-status,\n  body\[data-desktop-shell="true"\] \.mw-object-status \{/);
  const workbench = renderMolisWorkWorkbenchStylesheet();
  const arrival = renderMolisWorkArrivalStylesheet();
  assert.match(TYPEFACE_STYLES, /font-family: "Inter Variable"/);
  assert.match(TYPEFACE_STYLES, /font-family: "Noto Sans SC"/);
  // Soft Workbench (DESIGN.md → Typography): weights are roles (400/500/600), never forced globally.
  assert.doesNotMatch(TYPEFACE_STYLES, /font-weight: 400 !important/);
  assert.match(TYPEFACE_STYLES, /--weight-body: 400;[^}]*--weight-control: 500;[^}]*--weight-title: 600;/);
  assert.match(TYPEFACE_STYLES, /font-synthesis-weight: none/);
  assert.doesNotMatch(TYPEFACE_STYLES, /--font-quote|QUOTE_FONT|immersive-home blockquote/);
  assert.equal(existsSync(baselinePackageFile("font.inter-latin-variable")), true);
  assert.equal(existsSync(baselinePackageFile("font.noto-sans-sc-400")), true);
  assert.match(workbench, /font: 13px\/1\.5 /);
  assert.match(workbench, /font-family: "Inter Variable"/);
  assert.match(workbench, /font-family: "Noto Sans SC"/);
  assert.doesNotMatch(workbench, /font-weight: 400 !important/);
  assert.doesNotMatch(workbench, /\.immersive-home blockquote/);
  assert.doesNotMatch(workbench, /--font-quote/);
  assert.doesNotMatch(workbench, /\.home-calendar td\.home-calendar-outside \{[^}]*opacity:/);
  assert.doesNotMatch(workbench, /\.home-composer input \{[^}]*opacity: \.7/);
  assert.match(workbench, /\.frame-empty\.mw-empty \{[\s\S]*justify-content: center;[\s\S]*gap: 12px/);
  // The project list's names scroll in their own place, and the line under them stays one step above the captions.
  assert.match(arrival, /\.credits, \.credits-line \{ min-width: 0; overflow: auto;/);
  assert.match(arrival, /\.credits \{ min-height: 0;/);
  assert.match(arrival, /\.chooser \.credits-say \{[^}]*color: var\(--ink-soft\)/);
});

test("plugin list titles yield at the squeeze edge", () => {
  const workbench = renderMolisWorkWorkbenchStylesheet();
  const withPlugins = renderMolisWorkWorkbenchWithPluginStylesheets();
  assert.match(workbench, /\.mw-dir-row \{[\s\S]*background-color 130ms var\(--ease-quint/); // four durations, two curves
  // Within the title rule itself; an unrelated later rule must not decide these.
  assert.match(workbench, /\.mw-dir-row__copy strong \{[^}]*text-overflow: ellipsis/);
  assert.doesNotMatch(workbench, /\.mw-dir-row__copy strong \{[^}]*mask-image:/);
  assert.doesNotMatch(withPlugins, /\.mw-stage-leading strong[^{}]*\{[^}]*mask-image:/);
  assert.match(workbench, /\.mw-dir-row-wrap\.is-yield:is\(:hover, :focus-within, :has\(\.is-selected\), :has\(\[aria-current="page"\]\)\) \.mw-dir-row \{[\s\S]*padding-right: var\(--dir-yield, 72px\)/);
  assert.match(withPlugins, /\.mw-stage-entry \{[\s\S]*grid-template-columns: minmax\(0, 1fr\) minmax\(7rem, 12rem\) max-content max-content/);
  assert.match(withPlugins, /grid-template-columns: minmax\(12rem, 1\.2fr\) 4.75rem 7.5rem minmax\(10rem, 1fr\) 4.5rem/);
  assert.doesNotMatch(workbench, /\.plugin-stage-meta \{ max-width: 18rem/);
  assert.match(withPlugins, /\.mw-stage-entry:has\(\.plugin-stage-kind\) \.mw-entry-status \{[\s\S]*background: transparent/);
  assert.match(withPlugins, /\.plugin-stage-list[\s\S]*\.mw-stage-entry:is\(\.is-selected[\s\S]*--plugin-tint/);
  // Project home (DESIGN.md → Home; POLISH-76): it scrolls in its own box, and is one reading column of at most 640px with its
  // sources in one line under it. No grid of plugin cards.
  assert.match(workbench, /\.immersive-home \.home-scroll \{[^}]*overflow: auto;/);
  assert.match(workbench, /\.mw-first-page__grid\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(0,640px\) minmax\(0,1fr\)/);
  assert.doesNotMatch(workbench, /\.home-plugin-cards?\b/);
  // A kind is not a state, so kind labels are neutral (spec → 第三轮 · 颜色: status colours only for status).
  assert.match(workbench, /\.plugin-stage-kind\[data-kind\] \{ --status-tone: var\(--ink-soft\); \}/);
  assert.doesNotMatch(workbench, /\.plugin-stage-kind\[data-kind="(?:choice|score|noul)"\] \{ --status-tone: var\(--hue-/);
  // RAC-700: the stage's kind chip has no row per plugin (they all resolved to --ink-soft); one neutral rule covers every kind.
  assert.deepEqual(workbench.match(/\.plugin-stage-kind\[data-kind[^\]]*\]/gu), [".plugin-stage-kind[data-kind]"]);
  assert.match(withPlugins, /\.mw-stage-entry \.mw-entry-status \{[\s\S]*overflow: visible/);
  assert.match(withPlugins, /\.mw-stage-leading strong \{ flex: 1;/);
  assert.match(withPlugins, /\.settings-segmented, \.locale-switch, \.mw-toggle-group/);
  assert.match(
    workbench,
    /body\.immersive-workbench :is\(\.tree-entry, \.mw-stage-entry, \.mw-collection-fold > summary, \.mw-dir-row, \.mw-dir-row-wrap\) \{ transition: none; \}/,
  );
});

test("global search glide is a single pill aligned to the selected hit", () => {
  const workbench = renderMolisWorkWorkbenchStylesheet();
  assert.match(workbench, /\[data-search-glide\] \.global-search-hit \{ position: relative; z-index: 1; \}/);
  assert.doesNotMatch(workbench, /\[data-search-glide\] > \* \{ position: relative/);
  assert.match(
    workbench,
    /\[data-search-glide\] \.global-search-hit\[aria-selected="true"\]:hover \{ background: transparent; \}/,
  );
  assert.match(workbench, /\[data-search-glide\]::before \{[\s\S]*border-radius: 8px;/);
  assert.match(
    VISUAL_FOUNDATION_CLIENT_SCRIPT,
    /"--hit-x": slot\.left - box\.left - parseFloat\(style\.borderLeftWidth\) \+ list\.scrollLeft/,
  );
  assert.doesNotMatch(VISUAL_FOUNDATION_CLIENT_SCRIPT, /"--hit-y": current\.offsetTop/);
});

test("visual foundation gives Goal momentum a left-to-right topology and action workbench", () => {
  const withPlugins = renderMolisWorkWorkbenchWithPluginStylesheets();
  // The momentum-* rules of the retired skin went with A1+H2: no markup draws those classes (the view is goal-canvas-*).
  assert.doesNotMatch(withPlugins, /\.momentum-[a-z]/);
  assert.match(withPlugins, /\.goal-momentum/);
  assert.match(withPlugins, /\.graph-zoom/);
  assert.match(withPlugins, /#momentum-arrow-selected path \{ fill: var\(--blue\); \}/);
});

const serveStatus = (pathname: string): Promise<number> => new Promise((resolve, reject) => {
  const assets = createLocalWebAssets({ ptyClientFilePath: () => "/missing-pty-client.js", renderer: {
    renderMolisWorkWorkbenchClientScript: () => "", renderMolisWorkWorkbenchStylesheet: () => "", renderMolisWorkArrivalStylesheet: () => "", renderMolisWorkSettingsStylesheet: () => "" } });
  const server = createServer((request, response) => { if (!assets.serveWorkbenchAsset(request, response, pathname)) { response.statusCode = 404; response.end(); } });
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") { server.close(); reject(new Error("no port")); return; }
    fetch(`http://127.0.0.1:${address.port}/`).then(async (response) => { await response.arrayBuffer(); server.close(() => resolve(response.status)); })
      .catch((error) => server.close(() => reject(error)));
  });
});

test("RAC-412: the same-origin plugin client route sends only bundles in the host build, never a directory entry", async () => {
  const built = new Set(pluginWorkbenchPacks().map((pack) => pack.plugin_uuid));
  for (const id of ["not-built-in", "installed-elsewhere", "..", "__proto__", "constructor", "toString"]) {
    assert.ok(!built.has(id));
    assert.equal(pluginWorkbenchClientAsset(id), null, `${id} is not served`);
  }
  const served = pluginWorkbenchPacks().filter((pack) => pack.platformClient).map((pack) => pack.plugin_uuid);
  assert.ok(served.length > 0 && served.every((id) => pluginWorkbenchClientAsset(id) !== null));
  assert.equal(await serveStatus(`/assets/molis-work-plugins/${served[0]}.js`), 200, "a bundle in the host build is served");
  for (const pathname of ["/assets/molis-work-plugins/not-built-in.js", "/assets/molis-work-plugins/../../package.js", "/assets/molis-work-plugins/%2E%2E%2Fpackage.js", "/assets/molis-work-plugins/__proto__.js"]) {
    assert.equal(await serveStatus(pathname), 404, `${pathname} is not served`);
  }
});

test("inbox detail title uses full detail width and its rules load on demand", () => {
  const shared = renderMolisWorkWorkbenchStylesheet();
  assert.doesNotMatch(shared, /\[data-inbox-workbench\]/, `Inbox-only rules load on demand in /assets/molis-work-plugins/${builtinPluginUuid("inbox")}.css`);
  const withPlugins = renderMolisWorkWorkbenchWithPluginStylesheets();
  // inbox.e2e measures the rendered width. Only the on-demand sheet removes the shared heading cap.
  assert.match(withPlugins, /\[data-inbox-workbench\] \.inbox-col > h1\s*\{[^}]*\bmax-width:\s*none\b/);
});

test("modifier enter submits the focused enabled button and leaves other dialogs on the plain request", () => {
  assert.match(MICRO_INTERACTION_CLIENT_SCRIPT, /form\.requestSubmit\(focused\)/);
  assert.match(MICRO_INTERACTION_CLIENT_SCRIPT, /else form\.requestSubmit\(\)/);
  assert.match(MICRO_INTERACTION_CLIENT_SCRIPT, /!button\.disabled && button\.form === form/);
});

test("a denied appearance write is retained for this document and announced until a successful save", () => {
  const data: Record<string, string> = {}, note = { hidden: true }, values = new Map<string, string>();
  let denied = true, click!: (event: { target: Choice }) => void;
  class Choice {
    constructor(readonly kind: string, readonly option: string) {}
    closest(selector: string) { return selector === "[data-" + this.kind + "-option]" ? this : null; }
    getAttribute() { return this.option; }
  }
  const context = {
    document: {
      documentElement: { dataset: data },
      querySelectorAll: (selector: string) => selector === "[data-appearance-session-only]" ? [note] : [],
      addEventListener: (type: string, handler: typeof click) => { if (type === "click") click = handler; },
    },
    window: { matchMedia: () => ({ matches: false }), addEventListener() {}, dispatchEvent() {} },
    localStorage: { getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => { if (denied) throw new Error("denied"); values.set(key, value); } },
    Element: Choice, CustomEvent: class {},
    molisWorkPreferences: undefined as { sync(): void; theme(): string; density(): string } | undefined,
  };
  runInNewContext(DEVICE_PREFERENCES_CLIENT_SCRIPT, context);
  assert.ok(context.molisWorkPreferences);
  const selections = [new Choice("theme", "dark"), new Choice("density", "compact"), new Choice("terminal-theme", "light")];
  for (const target of selections) click({ target });
  assert.equal(values.size, 0);
  context.molisWorkPreferences.sync();
  assert.equal(context.molisWorkPreferences.theme(), "dark");
  assert.equal(context.molisWorkPreferences.density(), "compact");
  assert.equal(data.terminalTheme, "light");
  assert.equal(note.hidden, false);
  denied = false;
  for (const target of selections) {
    assert.equal(note.hidden, false, "the notice stays while any preference is unsaved");
    click({ target });
  }
  assert.equal(note.hidden, true);
  assert.equal(values.get(MOLIS_WORK_THEME_STORAGE_KEY), "dark");
  assert.equal(values.get(MOLIS_WORK_DENSITY_STORAGE_KEY), "compact");
  assert.equal(values.get(MOLIS_WORK_TERMINAL_THEME_STORAGE_KEY), "light");
});

test("search selection follows the same hit across resizing and a late font load", () => {
  const window = new EventTarget(), fonts = new EventTarget();
  const frames: (() => void)[] = [], painted = new Map<string, string>();
  const draw = () => { while (frames.length) frames.shift()!(); };
  const rect = { left: 120, top: 310, width: 460, height: 36 };
  const list = {
    scrollLeft: 0, scrollTop: 12, style: { setProperty: (key: string, value: string) => painted.set(key, value) },
    getBoundingClientRect: () => ({ top: 100, left: 110, height: 360 }),
    querySelector: () => ({ getBoundingClientRect: () => rect }),
    setAttribute() {}, removeAttribute() {},
  };
  const dialog = { open: true, querySelector: () => list };
  const document = {
    fonts, addEventListener() {},
    querySelectorAll: (selector: string) => selector.includes(".global-search-dialog") ? [dialog] : [],
  };
  runInNewContext(MICRO_INTERACTION_CLIENT_SCRIPT, {
    addEventListener: window.addEventListener.bind(window), document, MutationObserver: class { observe() {} },
    requestAnimationFrame: (frame: () => void) => frames.push(frame),
    getComputedStyle: () => ({ borderLeftWidth: "1px", borderTopWidth: "1px" }),
  });
  const highlight = () => { draw(); return ["--hit-x", "--hit-y", "--hit-w", "--hit-h"].map(key => painted.get(key)); };
  assert.deepEqual(highlight(), ["9px", "221px", "460px", "36px"]);
  Object.assign(rect, { left: 117, top: 352, width: 294, height: 44 });
  window.dispatchEvent(new Event("resize"));
  assert.deepEqual(highlight(), ["6px", "263px", "294px", "44px"]);
  rect.top = 376;
  fonts.dispatchEvent(new Event("loadingdone"));
  assert.equal(highlight()[1], "287px");
});
