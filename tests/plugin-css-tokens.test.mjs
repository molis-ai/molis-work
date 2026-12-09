import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// CSS custom properties injected at runtime by the plugin-frame host shell (composer-child.ts / workbench density / plugin tint).
const HOST_RUNTIME_CSS_VARS = new Set(["mw-bar-column", "mw-bar-left", "plugin-tint", "dir-row-h"]);

function collectDefinedVars(source) {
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
  const styleFiles = execFileSync("git", ["ls-files", "plugins/**/styles*.ts", "plugins/**/style.ts"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  }).trim().split("\n").filter(Boolean);

  assert.ok(styleFiles.length > 0, "expected at least one shipping plugin stylesheet");
  const failures = [];
  for (const relPath of styleFiles) {
    const pluginDir = relPath.split("/").slice(0, 3).join("/");
    const pluginSrcFiles = execFileSync("git", ["ls-files", `${pluginDir}/src`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim().split("\n").filter(Boolean);
    const pluginVars = new Set(baseVars);
    for (const srcRel of pluginSrcFiles) {
      for (const name of collectDefinedVars(fs.readFileSync(path.join(REPO_ROOT, srcRel), "utf8"))) {
        pluginVars.add(name);
      }
    }
    const result = inspectPluginStylesheet(fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8"), pluginVars);
    if (result.undefinedVars.length > 0) {
      failures.push(`${relPath}: undefined CSS token(s) without fallback: ${result.undefinedVars.map(v => `--${v}`).join(", ")}`);
    }
    if (result.hasCustomScrollbar) {
      failures.push(`${relPath}: custom scrollbar rule is forbidden (inherit OS/workbench scrollbars)`);
    }
  }
  assert.deepEqual(failures, []);
});
