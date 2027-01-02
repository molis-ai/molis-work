import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "postcss";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// CSS custom properties injected at runtime by the plugin-frame host shell (composer-child.ts / workbench density / plugin tint).
const HOST_RUNTIME_CSS_VARS = new Set(["mw-bar-column", "mw-bar-left", "plugin-tint", "dir-row-h"]);

function collectDefinedVars(source) {
  source = source.replace(/\/\*[\s\S]*?\*\//gu, "");
  return new Set([
    ...[...source.matchAll(/--([a-z0-9-]+)\s*:/gi)].map(match => match[1]),
    ...[...source.matchAll(/setProperty\(\s*["'`]--([a-z0-9-]+)["'`]/gi)].map(match => match[1]),
  ]);
}

export function inspectPluginStylesheet(stylesheetSource, allowedVars) {
  const withoutComments = stylesheetSource.replace(/\/\*[\s\S]*?\*\//g, "");
  const localVars = collectDefinedVars(withoutComments);
  const undefinedVars = [...new Set(
    [...withoutComments.matchAll(/var\(\s*--([a-z0-9-]+)\s*\)/gi)]
      .map(match => match[1])
      .filter(name => !allowedVars.has(name) && !localVars.has(name)),
  )].sort();
  const hasCustomScrollbar = /\bscrollbar-width\b|::-webkit-scrollbar\b/.test(withoutComments);
  return { undefinedVars, hasCustomScrollbar };
}

test("inspectPluginStylesheet rejects hallucinated CSS tokens and custom scrollbars", () => {
  const base = new Set(["r-tag", "r-card", "paper", "ink"]);
  const bad = inspectPluginStylesheet(
    ".rk-close { border-radius: var(--r-item); background: var(--r-surface); } .rk-list::-webkit-scrollbar { width: 4px; }",
    base,
  );
  assert.deepEqual(bad.undefinedVars, ["r-item", "r-surface"]);
  assert.equal(bad.hasCustomScrollbar, true);

  const ok = inspectPluginStylesheet(
    ".rk-box { --local-pad: 8px; padding: var(--local-pad); border-radius: var(--r-tag); background: var(--paper); transition: opacity var(--dur-fast, 120ms); }",
    base,
  );
  assert.deepEqual(ok.undefinedVars, []);
  assert.equal(ok.hasCustomScrollbar, false);
});

test("all shipping plugin stylesheets reference only defined CSS tokens and define no custom scrollbars", async () => {
  const { renderMolisWorkPluginBaseStylesheet } = await import("../apps/workbench/dist/page-assets.js");
  const baseVars = new Set([
    ...collectDefinedVars(renderMolisWorkPluginBaseStylesheet()),
    ...HOST_RUNTIME_CSS_VARS,
  ]);
  // Every shipping source file of every plugin, whatever it is named: CSS lives in `styles.ts`, but also in
  // `canvas-styles.ts`, `fillpage.ts`, `browser/present.ts` and the like.
  const sourceFiles = execFileSync("git", ["ls-files", "plugins"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  }).trim().split("\n").filter(file => /^plugins\/[^/]+\/[^/]+\/src\/.+\.(?:[cm]?[jt]sx?|css)$/.test(file) && !/\.test\.|\.d\.ts$/.test(file));

  assert.ok(sourceFiles.length > 0, "expected at least one shipping plugin source file");
  const sourceOf = new Map(sourceFiles.map(file => [file, fs.readFileSync(path.join(REPO_ROOT, file), "utf8")]));
  const varsByPlugin = new Map();
  for (const [file, source] of sourceOf) {
    const pluginDir = file.split("/").slice(0, 3).join("/");
    if (!varsByPlugin.has(pluginDir)) varsByPlugin.set(pluginDir, new Set(baseVars));
    for (const name of collectDefinedVars(source)) varsByPlugin.get(pluginDir).add(name);
  }
  const failures = [];
  for (const [relPath, source] of sourceOf) {
    const pluginVars = varsByPlugin.get(relPath.split("/").slice(0, 3).join("/"));
    const result = inspectPluginStylesheet(source, pluginVars);
    if (result.undefinedVars.length > 0) {
      failures.push(`${relPath}: undefined CSS token(s) without fallback: ${result.undefinedVars.map(v => `--${v}`).join(", ")}`);
    }
    if (result.hasCustomScrollbar) {
      failures.push(`${relPath}: custom scrollbar rule is forbidden (inherit OS/workbench scrollbars)`);
    }
  }
  assert.deepEqual(failures, []);
});

const assets = await import("../apps/workbench/dist/page-assets.js");
const { pluginWorkbenchPacks, pluginFrameServedStylesheet } = await import("../apps/workbench/dist/plugin-workbench.js");
const { PLUGIN_FRAME_STYLE_FEATURES } = await import("@molis-ai/molis-work-contracts/platform/ui");
const { CHARACTERS_STYLES } = await import("../apps/workbench/dist/characters/ui.js");
const { SESSIONS_SURFACE_STYLES } = await import("../apps/workbench/dist/sessions/ui.js");
const { ARTIFACT_WORKBENCH_STYLES } = await import("../apps/workbench/dist/artifacts/index.js");
const { DETAIL_READING_STYLES } = await import("../apps/workbench/dist/styles/plugin-stage.js");
const { PREINSTALLED_LIST, preinstalledFile } = await import("../apps/local-host/dist/preinstalled-packages.js");
const { PLUGIN_PACKAGE_FILES } = await import("@molis-ai/molis-work-contracts/platform/plugin");
const { WORKSPACE_PACKAGES } = await import("../scripts/workspace-packages.mjs");
const packs = pluginWorkbenchPacks();
const panes = [
  ...PREINSTALLED_LIST.map(entry => [entry.plugin_uuid, preinstalledFile(entry, PLUGIN_PACKAGE_FILES.style)?.toString("utf8"),
    collectDefinedVars(preinstalledFile(entry, PLUGIN_PACKAGE_FILES.client)?.toString("utf8") ?? "")]),
  ...packs.map(pack => [pack.plugin_uuid, pack.stylesheet]),
  ["sessions", SESSIONS_SURFACE_STYLES], ["characters", CHARACTERS_STYLES], ["artifacts", ARTIFACT_WORKBENCH_STYLES],
];

// Component values supplied by their renderers, outside the shared sheet itself:
// progress markup, presentation-form, measured diff, assistant layout/reading,
// craft sparks, workspace-frame and the composer dock. round-heights.ts sets
// --run-h on measured turns (setProperty is renamed in the release bundle).
const runtimeVars = new Set(["run-h", "tree-progress", "presentation-soft", "presentation-hue", "diff-width",
  "reading-extent", "side-lift", "x", "y", "r", "group", "capsule-radius", ...HOST_RUNTIME_CSS_VARS]);

function missingTokens(sheet, inherited = runtimeVars) {
  const defined = new Set(inherited), needed = new Set();
  parse(sheet).walkDecls(({ prop, value }) => {
    if (prop.startsWith("--")) defined.add(prop.slice(2));
    for (const [, name] of value.matchAll(/var\(\s*--([\w-]+)\s*\)/gu)) needed.add(name);
  });
  return [...needed].filter(name => !defined.has(name)).sort();
}

test("UXP-12 each shipped page resolves its own CSS tokens, including the fallback of a nested var()", async () => {
  assert.deepEqual(missingTokens("/* --gone:1 */ .a{color:var(--local, var(--gone));height:var(--ok)}.b{--ok:2em}"), ["gone"]);
  const frame = assets.renderMolisWorkPluginBaseStylesheet();
  const sheets = { frame, workbench: assets.renderMolisWorkWorkbenchStylesheet(),
    arrival: assets.renderMolisWorkArrivalStylesheet(), settings: assets.renderMolisWorkSettingsStylesheet() };
  for (const [name, css] of Object.entries(sheets)) assert.deepEqual(missingTokens(css), [], name);
  const base = new Set([...runtimeVars, ...collectDefinedVars(frame)]);
  for (const [name, css, inline = []] of panes) if (css) assert.deepEqual(missingTokens(css, new Set([...base, ...inline])), [], name);
  for (const feature of PLUGIN_FRAME_STYLE_FEATURES) {
    const css = pluginFrameServedStylesheet("feature-" + feature);
    assert.ok(css, feature);
    assert.deepEqual(missingTokens(css, base), [], feature);
  }
});

// Only the pane's own width predicts how much room a page has. Ignore media
// queries limited to input, motion or paint and declarations on top-layer UI.
function viewportLayouts(css, include = () => true) {
  const problems = new Set(), fixed = new Set();
  const tree = parse(css);
  tree.walkDecls("position", decl => {
    const rule = decl.parent;
    if (decl.value === "fixed" && rule.type === "rule" && rule.parent?.type === "root") {
      for (const selector of rule.selectors) fixed.add(selector);
    }
  });
  tree.walkAtRules(/^media$/i, media => {
    if (!/\b(?:(?:min|max)-)?(?:device-)?width\b/i.test(media.params)) return;
    media.walkDecls(decl => {
      if (!/^(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|display|grid|flex|gap|(?:row|column)-gap|align|justify|place|inset|top|left|right|bottom|position|margin|padding|overflow|font|line-height|white-space|columns?|order|float|aspect-ratio)(?:-|$)/i.test(decl.prop)) return;
      const ancestors = [];
      for (let node = decl.parent; node; node = node.parent) {
        if (node.type !== "rule") continue;
        if (node.selectors.every(selector => /^(?:dialog\b|\[popover\])/.test(selector) || fixed.has(selector))) return;
        if (node.nodes.some(child => child.type === "decl" && child.prop === "position" && child.value === "fixed")) return;
        ancestors.unshift(node.selector);
      }
      const selector = ancestors.join(" ") || media.params;
      if (include(selector)) problems.add(selector);
    });
  });
  return [...problems];
}

test("UXP-12 pane layout follows its container in shipped views, including platform pages", () => {
  assert.deepEqual(viewportLayouts(".veil{position:fixed} @media(max-width:440px){dialog.x{width:90vw}.veil{width:95vw}.x{transition:none;color:red}}"
    + "dialog.x{@media(width < 450px){padding:4px}} @media (pointer:coarse){.x{padding:8px}} @media(prefers-reduced-motion:reduce){.x{animation:none}}"
    + "@container stage (width < 40em) { .x {display:grid} }"), []);
  assert.deepEqual(viewportLayouts("@media (max-width : 620px), (pointer:coarse) { .n {display:block} } .x{@media (500px <= width){gap:0}}"), [".n", ".x"]);
  for (const [name, css] of panes) if (css) assert.deepEqual(viewportLayouts(css), [], name);
  // Detail reading also serves viewport-bound documents. Its Artifacts stage belongs to the pane.
  assert.deepEqual(viewportLayouts(DETAIL_READING_STYLES, selector => selector.includes("artifact-")), []);
});

// Private names belong only to the owning frame. Shared form and diff primitives
// have neutral names that predate the plugins and are also used outside their pages.
const sharedNames = new Set(["form-disclosure", "form-actions", "form-error", "data-diff-sized", "data-diff-measure"]);
const owners = ["goal", "issue", "frame-goal", "is-editing-goal", "functions", "trash", "shelf", "studio", "rk", "wb", "wf",
  ...WORKSPACE_PACKAGES.filter(pkg => pkg.kind === "plugin").map(pkg => pkg.name.split("-plugin-").at(-1))];
const ownerIds = new Set([...PREINSTALLED_LIST.map(entry => entry.plugin_uuid), ...packs.map(pack => pack.plugin_uuid)]);
function privateSelectors(css) {
  const found = new Set();
  parse(css).walkRules(rule => {
    for (const match of rule.selector.matchAll(/[.#]([\w-]+)|\[\s*(data-[\w-]+)(?:\s*[~|^$*]?=\s*["']?([\w-]+))?/gu)) {
      const name = match[1] ?? match[2];
      const key = name.replace(/^data-/, "");
      if (sharedNames.has(name) || (name === "data-diff" && (match[3] === "insert" || match[3] === "delete"))) continue;
      if (key.startsWith("mw-catalog") || ownerIds.has(match[3] ?? "")
          || owners.some(owner => key === owner || key.startsWith(owner + "-"))) found.add(match[0]);
    }
  });
  return [...found].sort();
}

test("UXP-19 shared pages ship neither private plugin selectors nor the development catalog", async () => {
  const system = await import("@molis-ai/molis-work-design-system");
  assert.equal("CATALOG_PRIMITIVE_STYLES" in system, false);
  assert.deepEqual(privateSelectors(".form-error,.form-actions,.form-disclosure,[data-diff-measure]{color:red}"), []);
  assert.deepEqual(privateSelectors("@layer a{.pages-head:is([data-goal-row]){color:red}} .mw-catalog{}"), [".mw-catalog", ".pages-head", "[data-goal-row"]);
  assert.equal(privateSelectors(".frame-goal-heading,[data-frame-goal-status],.is-editing-goal,[data-issue-source]{}").length, 4);
  for (const [name, css] of Object.entries({
    workbench: assets.renderMolisWorkWorkbenchStylesheet(), settings: assets.renderMolisWorkSettingsStylesheet(),
    arrival: assets.renderMolisWorkArrivalStylesheet(), frame: assets.renderMolisWorkPluginBaseStylesheet(),
  })) assert.deepEqual(privateSelectors(css), [], name);
});

test("P2-12 standalone design-system style exports carry forced-colors Highlight focus fallbacks", async () => {
  const { PRIMITIVE_PLUGIN_STYLES, PRIMITIVE_STYLES, MICRO_INTERACTION_STYLES, CRAFT_FINISH_STYLES } = await import("@molis-ai/molis-work-design-system");
  const hasForcedColorsHighlight = (css, token) => {
    let matched = false;
    parse(css).walkRules(rule => {
      if (matched || !rule.selector.includes(token)) return;
      let forcedColors = false;
      for (let current = rule.parent; current; current = current.parent) {
        if (current.type === "atrule" && current.name.toLowerCase() === "media" && /^\(\s*forced-colors\s*:\s*active\s*\)$/i.test(current.params.replace(/\s+/g, " ").trim())) {
          forcedColors = true;
          break;
        }
      }
      if (!forcedColors) return;
      let outline = "";
      let offset = "";
      for (const child of rule.nodes ?? []) {
        if (child.type !== "decl") continue;
        const prop = child.prop.toLowerCase();
        const val = child.value.replace(/\s+/g, " ").trim();
        if (prop === "outline") outline = val;
        if (prop === "outline-offset") offset = val;
      }
      if (outline === "2px solid Highlight" && offset === "1px") matched = true;
    });
    return matched;
  };
  for (const [label, css, token] of [
    ["PRIMITIVE_PLUGIN_STYLES", PRIMITIVE_PLUGIN_STYLES, ".mw-input"],
    ["PRIMITIVE_STYLES", PRIMITIVE_STYLES, ".mw-otp__cell"],
    ["MICRO_INTERACTION_STYLES", MICRO_INTERACTION_STYLES, "[data-plain-field]"],
    ["CRAFT_FINISH_STYLES", CRAFT_FINISH_STYLES, ".mw-select-picker__trigger"],
  ]) {
    assert.ok(hasForcedColorsHighlight(css, token), `${label}: expected @media (forced-colors: active) Highlight focus rule containing ${token}`);
  }
});
