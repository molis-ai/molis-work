// Style rules read from the source text. They run in the full suite and not before a merge (tooling/gates/README.md: no CI step runs a
// test that scans source text); what the host serves is checked before a merge by `style-has-scope` and `soft-workbench-refinement`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { audit, countHas, sourceSelectors } from "./fixtures/has-selectors.js";

// Every rule written anywhere in the source (a plugin's own full page or exported file, the design system's specimens, a client
// script's injected sheet), so that a new sheet cannot leave the VUX-36 guard behind.
const SOURCE_PATHS = ["apps", "packages", "plugins", "horizontal", "modules", "server", "scripts"];
function sourcesWithHas(): string[] {
  return execFileSync("git", ["grep", "-l", "-F", ":has(", "--", ...SOURCE_PATHS, ":!*test*", ":!*/dist/*", ":!*.md"], { encoding: "utf8" })
    .split("\n").filter(file => /\.(?:ts|mts|css|js|mjs)$/.test(file));
}

test("VUX-36 no :has() rule anywhere in the source (plugin pages, exported files, specimens, client scripts) is page-wide", () => {
  const files = sourcesWithHas();
  assert.ok(files.some(file => file.endsWith("plugins/native/pages/src/styles.ts")), "the plugins' own sheets are among the files");
  const found: string[] = [];
  let checked = 0;
  for (const file of files) for (const list of sourceSelectors(readFileSync(file, "utf8"))) { checked += countHas(list); found.push(...audit(file, list)); }
  assert.ok(checked > 150, `the rules were read (${checked})`);
  assert.deepEqual(found, []);
});

// specs/visual-ui-experience §composer-mentions (VUX-16): one intrinsic sizing.
test("no source file sizes a field of its own", () => {
  const roots = ["apps", "packages", "plugins/native"].flatMap(top => readdirSync(top, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(top, entry.name, "src"))).concat(join("horizontal", "plugin-studio", "src"));
  const own = new Set([join("packages", "design-system", "src", "micro-rules.ts"), join("packages", "design-system", "src", "browser", "field-fit.ts")]);
  for (const root of roots) {
    let files: string[];
    try { files = readdirSync(root, { recursive: true, encoding: "utf8" }); } catch { continue; }
    for (const file of files.filter(file => file.endsWith(".ts")).map(file => join(root, file))) {
      if (own.has(file)) continue;
      const source = readFileSync(file, "utf8");
      assert.doesNotMatch(source, /field-sizing\s*:\s*content/, `${file} sizes a field of its own; mark it data-fit`);
      assert.doesNotMatch(source, /\.style\.height\s*=[^;\n]*scrollHeight/, `${file} grows a field by hand; mark it data-fit`);
    }
  }
});
