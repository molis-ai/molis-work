import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { parse } from "postcss";

import { COSS_CONTROL_STYLES, INTERACTION_QUESTION_STYLES, PRIMITIVE_STYLES, VISUAL_FOUNDATION_STYLES } from "@molis-ai/molis-work-design-system";
import { FEED_STYLES } from "@molis-ai/molis-work-plugin-feed";
import {
  renderMolisWorkArrivalStylesheet,
  renderMolisWorkSettingsStylesheet,
  renderMolisWorkWorkbenchStylesheet,
} from "./workbench-renderer-fixture.js";

test("disabled primary actions keep Action fill instead of rail gray", () => {
  const workbench = renderMolisWorkWorkbenchStylesheet();
  const settings = renderMolisWorkSettingsStylesheet();
  assert.doesNotMatch(workbench, /\.mw-btn--primary:disabled \{[^}]*background: var\(--rail\)/);
  assert.doesNotMatch(settings, /\.mw-btn--primary:disabled \{[^}]*background: var\(--rail\)/);
  assert.doesNotMatch(settings, /\.settings-record-action \.mw-btn:disabled \{[^}]*background: var\(--rail\)/);
});

test("generic focus rings do not cover mw-* primitive halos", () => {
  assert.match(COSS_CONTROL_STYLES, /body\.settings-page :focus-visible:not\(\[class\^="mw-"\]\)/);
  assert.match(COSS_CONTROL_STYLES, /button:focus-visible:not\(\[class\^="mw-"\]\)/);
});

// DESIGN.md → Shared control defaults: controls take the shared accent stroke; a text field answers with one thin grey line on its edge.
test("keyboard focus uses the shared accent stroke, and a field one thin grey line", () => {
  const workbench = renderMolisWorkWorkbenchStylesheet();
  assert.match(PRIMITIVE_STYLES, /\.mw-input:focus-visible, \.mw-textarea:focus-visible, \.mw-select:focus-visible,\s*\.mw-input:focus, \.mw-textarea:focus \{ outline: none; border-color: var\(--control-ring\); box-shadow: none;/);
  assert.match(workbench, /body\.immersive-workbench :focus-visible \{[\s\S]*outline: var\(--focus-stroke\);[\s\S]*outline-offset: var\(--focus-stroke-inset\)/);
  // The Feed source setup is an inline panel now; its fields take the same inside stroke from the Feed stylesheet.
  // Feed's rewritten stylesheet (spec → 第二轮 · 信息流) keeps the shared stroke and adds its source-menu summary.
  // Controls take the stroke; `mw-input`/`mw-textarea` fields keep the shared field focus, so no field shows two rings.
  assert.match(FEED_STYLES, /\.feed-workbench :is\(button:not\(\.mw-select\), summary, select:not\(\.mw-select\), input:not\(\.mw-input\), textarea:not\(\.mw-textarea\)\):focus-visible \{ outline: var\(--focus-stroke\); outline-offset: var\(--focus-stroke-inset\); \}/);
  assert.equal(workbench.includes("inset 0 0 0 1.5px color-mix(in srgb, var(--blue)"), false);
  assert.equal(workbench.includes("outline: 2px solid var(--blue)"), false);
  assert.equal(workbench.includes("outline: 2px solid var(--focus)"), false);
});

test("production CSS does not paint indigo or blue focus strokes", () => {
  const banned = [
    /outline\s*:\s*2px\s+solid\s+var\(--(?:focus|blue)\)/,
    /outline\s*:\s*2px\s+solid\s+color-mix\(\s*in\s+srgb\s*,\s*var\(--blue/,
    /0\s+0\s+0\s+2px\s+var\(--(?:focus|blue)\)/,
    /0\s+0\s+0\s+2px\s+color-mix\(\s*in\s+srgb\s*,\s*var\(--(?:focus|blue)/,
    /0\s+0\s+0\s+3px\s+color-mix\(\s*in\s+srgb\s*,\s*var\(--blue/,
    /border-color:\s*var\(--focus\)/,
  ];
  const roots = [
    "apps/workbench/src",
    "apps/desktop/src",
    "packages/design-system/src",
    "plugins/native",
    // The plugin studio left plugins/native when it became a platform capability (47-1 C); its controls stay checked.
    "horizontal/plugin-studio/src",
  ];
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        walk(path);
        continue;
      }
      if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".css")) continue;
      const text = readFileSync(path, "utf8");
      if (banned.some((pattern) => pattern.test(text))) hits.push(path.replace(`${process.cwd()}/`, ""));
    }
  };
  for (const root of roots) walk(join(process.cwd(), root));
  assert.deepEqual(hits, []);
  const assembled = [
    renderMolisWorkWorkbenchStylesheet(),
    renderMolisWorkSettingsStylesheet(),
    renderMolisWorkArrivalStylesheet(),
  ].join("\n");
  assert.equal(banned.some((pattern) => pattern.test(assembled)), false);
});

test("legacy input cosmetics leave mw-* fields to the primitive layer", () => {
  const primitives = parse(PRIMITIVE_STYLES);
  for (const field of [".mw-input-group .mw-input", ".mw-number .mw-input"]) {
    const group = primitives.nodes.find(rule => rule.type === "rule" && rule.selectors.includes(field));
    assert.ok(group?.type === "rule", field);
    const active = group.nodes.find(rule => rule.type === "rule" && rule.selector.startsWith("&:is("));
    assert.ok(active?.type === "rule", field);
    for (const state of [":hover", ":focus", ":focus-visible", '[aria-invalid="true"]']) {
      assert.ok(active.selector.slice(5, -1).split(",").some(part => part.trim() === state), field + state);
    }
    for (const rule of [group, active]) {
      const style = new Map(rule.nodes.flatMap(node => node.type === "decl" ? [[node.prop, node.value] as const] : []));
      assert.equal(style.get("background"), "transparent");
      assert.equal(style.get("box-shadow"), "none");
      assert.equal(style.get("outline"), "0");
      assert.equal(style.get("border"), "0");
    }
  }
  const settings = renderMolisWorkSettingsStylesheet();
  assert.match(settings, /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):not\(\[type="range"\]\):not\(\.mw-slider\):not\(\.mw-input\)/);
  assert.match(settings, /:not\(\[type="range"\]\):not\(\.mw-slider\):not\(\.mw-input\):not\(\.mw-textarea\):not\(\.mw-select\)/);
});

// Soft Workbench (DESIGN.md → Shapes): 8px control corners, 10px item corners, 14px surfaces, 32px controls from the shared helpers.
test("shared tokens describe control radius, height, and translucent borders", () => {
  assert.match(VISUAL_FOUNDATION_STYLES, /--radius-control: 9px;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /--radius-item: 9px;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /--radius-surface: 16px;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /--control-h: 32px;/);
  assert.match(VISUAL_FOUNDATION_STYLES, /--control-border: color-mix\(in srgb, var\(--ink\) 10%, transparent\)/);
  assert.match(COSS_CONTROL_STYLES, /border-radius: var\(--radius-control\);/);
});

test("workbench, settings, and the way in keep the Coss control layer after later surface CSS", () => {
  const workbench = renderMolisWorkWorkbenchStylesheet();
  const settings = renderMolisWorkSettingsStylesheet();
  const arrival = renderMolisWorkArrivalStylesheet();
  const marker = COSS_CONTROL_STYLES.trim().slice(0, 80);
  assert.ok(workbench.includes(marker));
  assert.ok(settings.includes(marker));
  assert.ok(arrival.includes(marker));
  assert.ok(workbench.lastIndexOf(".mw-btn--primary") > workbench.lastIndexOf(marker));
  assert.doesNotMatch(workbench, /mw-detail-actions \.button-primary \{ color: var\(--paper\); background: var\(--blue-dark\);/);
  assert.doesNotMatch(workbench, /feed-stage-add-actions \.button-primary \{ color: var\(--paper\); background: var\(--blue-dark\);/);
});

test("settings secondary buttons leave the 4px blue-outline contract", () => {
  const settings = renderMolisWorkSettingsStylesheet();
  // The secondary button takes its corner and size from .mw-btn (and --sm/--lg); it adds only its colours.
  assert.match(PRIMITIVE_STYLES, /\.mw-btn \{[^}]*border: 1px solid transparent;[^}]*border-radius: var\(--radius-control, 8px\);/);
  assert.match(PRIMITIVE_STYLES, /\.mw-btn--secondary \{[^}]*border-color: var\(--control-border\);[^}]*background: var\(--paper\);[^}]*color: var\(--ink\);/);
  assert.ok(settings.includes(".mw-btn--secondary {"));
  assert.doesNotMatch(
    settings,
    /\.settings-record-action button, \.settings-button,[^{]*\{[^}]*border-radius: 4px;[^}]*color: var\(--blue-dark\)/,
  );
});

test("primary actions stay Action fill on mw-* without chasing business selectors", () => {
  const workbench = renderMolisWorkWorkbenchStylesheet();
  assert.match(PRIMITIVE_STYLES, /\.mw-btn--primary[\s\S]*background: var\(--action\)/);
  assert.match(workbench, /\.mw-btn--primary[\s\S]*background: var\(--action\)/);
  assert.doesNotMatch(
    COSS_CONTROL_STYLES,
    /\.button-primary,[\s\S]*min-height: var\(--control-h\) !important;[\s\S]*background: var\(--action\) !important;/,
  );
  const coss = workbench.slice(workbench.lastIndexOf(COSS_CONTROL_STYLES.trim().slice(0, 80)));
  assert.match(coss, /body\.immersive-workbench \[data-tree-filter-trigger\] \{[^}]*background: var\(--control-fill\);/);
  assert.match(coss, /body\.immersive-workbench \[data-tree-filter-trigger\] \{[^}]*padding: 0;/);
  assert.doesNotMatch(coss, /source-mobile-add/);
  assert.doesNotMatch(workbench, /feed-source-task/);
  assert.doesNotMatch(workbench, /tree-pane \.feed-list-item/);
});

test("product stylesheets stop painting mw-btn fills through descendant button rules", () => {
  const workbench = renderMolisWorkWorkbenchStylesheet();
  const arrival = renderMolisWorkArrivalStylesheet();
  assert.doesNotMatch(workbench, /\.feed-list-empty button \{[^}]*background: transparent;[^}]*color: var\(--blue-dark\)/);
  assert.doesNotMatch(workbench, /\.goal-canvas-empty button,[^{]*\{[^}]*background: var\(--paper\)/);
  assert.match(arrival, /\.mw-btn--primary/);
  assert.doesNotMatch(arrival, /\.onboarding-actions button \{[^}]*background: transparent;/);
});

// Soft Workbench (DESIGN.md → Onboarding, 项目选择页): the way in (the chooser, the opening, Welcome, the new-project
// journey, the update page) is drawn on the shell's own tokens in both themes and keeps no palette of its own: the desk
// is the shell's desk and the sheet its paper, so it follows every token change.
test("the way in shares the workbench tokens in both themes", () => {
  const arrival = renderMolisWorkArrivalStylesheet();
  const workbench = renderMolisWorkWorkbenchStylesheet();
  assert.match(workbench, /--page: #F7F1E7/);
  assert.match(workbench, /--page: #191A1D/);
  assert.match(arrival, /--page: #F7F1E7/);
  assert.match(arrival, /data-resolved-theme="dark"[\s\S]*--page: #191A1D/);
  assert.match(arrival, /\.arrival \{[^}]*background: var\(--desk\)/);
  assert.match(arrival, /\.stage-sheet \{[^}]*background: var\(--paper\)/);
  assert.doesNotMatch(arrival, /--ob-page|--ob-window|--onboarding-/);
});

test("product HTML no longer uses retired control class names", () => {
  // Only where a class name can appear: class attributes, classList calls and CSS selectors. A module named
  // "./document-action.js" is not a control class.
  const names = "document-action|text-button|button-primary|goal-primary-action|planning-primary-action|settings-button|guidance-primary-action";
  const banned = new RegExp(`(?:class(?:Name)?\\s*=\\s*["'\`][^"'\`]*?\\b|classList\\.\\w+\\(\\s*["'\`]|(?<![./\\w-])\\.)(?:${names})(?![\\w-])`);
  const roots = ["apps/workbench/src", "plugins/native", "packages/design-system/src", "horizontal/plugin-studio/src"];
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        walk(path);
        continue;
      }
      if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".js")) continue;
      const text = readFileSync(path, "utf8");
      if (banned.test(text)) hits.push(path);
    }
  };
  for (const root of roots) walk(join(process.cwd(), root));
  assert.deepEqual(hits, []);
});


// The browser fixture measures the shell at both pointer sizes.
test("question options and card actions have 44px touch targets", () => {
  assert.match(INTERACTION_QUESTION_STYLES, /@media \(max-width: 760px\), \(pointer: coarse\) \{\s*:is\(\.mw-ix-option, \.mw-ix-choices \.mw-choice\) \{ min-height: 44px; \}\s*\.mw-ix-card \.mw-btn \{ min-height: 44px; \}/, "a question's options and a card's buttons are 44px");
});
