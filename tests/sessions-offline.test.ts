import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { projectDeletedHooksFor, homeStores } from "@molis-ai/molis-work-app-local-host/testing";

// SC-4 (specs/archive/repository-anti-corruption/slices/sc-4-sessions-offline.md): the Sessions plugin is gone; what is left is the
// clean Home has no retired sessions directory, offline reader or registry exemption.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const text = (path: string) => readFileSync(join(root, path), "utf8");
const retiredStorage = /(?<![a-z-])sessions\.db|(?<![\w.-])content\.key(?![\w.-])|["']sessions["']\s*,\s*["'](?:sessions\.db|content)["']/u;

/** Every product source file (no tests, no builds, no dependencies) under the code roots. */
function productSources(): string[] {
  const out: string[] = [];
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      if (["node_modules", "dist", "tests", "archive", ".git", ".impeccable"].includes(name)) continue;
      const path = join(directory, name);
      const info = statSync(path);
      if (info.isDirectory()) walk(path);
      else if (/\.(?:ts|mts|mjs)$/u.test(name) && !name.endsWith(".d.ts")) out.push(path);
    }
  };
  for (const top of ["apps", "packages", "modules", "plugins", "horizontal", "server", "installer"]) {
    if (existsSync(join(root, top))) walk(join(root, top));
  }
  return out;
}

test("RAC-210 the Work package and every `sessions` plugin entry are gone", () => {
  assert.equal(existsSync(join(root, "plugins/native/work")), false);
  const shipped = PAGE_REGISTRATIONS.map(entry => entry.package_name);
  assert.ok(shipped.includes("@molis-ai/molis-work-plugin-coding"));
  assert.equal(shipped.some(name => name.includes("sessions")), false);
  const frozen = text("tests/builtin-plugin-assembly-gate.test.ts");
  assert.doesNotMatch(frozen, /["']sessions["']/u, "the frozen assembly list no longer names sessions");
  assert.doesNotMatch(text("apps/local-host/src/project-plugins.ts"), /molis-work-plugin-work["']/u);
  assert.doesNotMatch(text("apps/workbench/src/plugin-catalog.ts"), /plugin-work["']|workRegistration/u);
});

test("RAC-211 the runtime context bindings folded into projects keep only Runtime context bindings", () => {
  assert.equal(existsSync(join(root, "modules/private-work-context")), false);
  const files = readdirSync(join(root, "modules/projects/src/runtime-bindings")).sort();
  assert.deepEqual(files, [
    "context-bindings.ts", "project-binding-commands.ts", "project-binding-validation.ts", "project-resolution.ts", "runtime-context-module.ts",
  ]);
  const contract = text("packages/contracts/src/modules/private-work-context.ts");
  assert.doesNotMatch(contract, /WorkSession|sessionErrors|PrivateWorkContextApplicationApi/u);
  assert.equal(existsSync(join(root, "packages/contracts/src/modules/session-messages.ts")), false);
});

test("RAC-212 RAC-2378 product code never opens or registers the retired store", () => {
  const offenders = productSources().map(path => relative(root, path)).filter(path => retiredStorage.test(text(path)));
  assert.deepEqual(offenders, []);
  const metaOffenders = productSources().map(path => relative(root, path))
    .filter(path => /session_meta/u.test(text(path)) && !path.startsWith("horizontal/sessions/src/"));
  assert.deepEqual(metaOffenders, [], "only external-sessions/external-sessions.db (BL-177 §9.2) defines session_meta");
  const mentions = productSources().map(path => relative(root, path))
    .filter(path => /join\([^)]*["']sessions["']/u.test(text(path)) && !path.startsWith("plugins/native/coding/"));
  assert.deepEqual(mentions, [], "the only place that names the directory is the store registry");
});

test("RAC-213 RAC-2378 a clean Home has no retired Sessions store or project deletion owner", () => {
  assert.equal(homeStores().get("sessions"), undefined);
  assert.equal(homeStores().paths("/home").includes(join("/home", "sessions")), false);
  assert.ok(!projectDeletedHooksFor(join(root, ".nonexistent-home")).owners().some(owner => owner.id === "sessions"));
});

test("RAC-212 RAC-2378 the source refusal has no literal offline-registration exemption", () => {
  const opener = /sessions\.db|session_meta|content\.key/u;
  assert.doesNotMatch(text("apps/local-host/src/home-stores.ts"), opener);
  for (const candidate of [
    'new Database(join(home, "sessions", "sessions.db"));',
    '{ file: "sessions.db", metadata: { table: "session_meta" } }',
    'readFileSync(join(home, "sessions", "content.key"));',
    'readFileSync(join(home, "sessions/content.key"));',
  ]) {
    assert.match(candidate, retiredStorage, "runtime openers and static registrations are both forbidden");
  }
  assert.doesNotMatch('error.code === "storage.evidence_content.key_unavailable"', retiredStorage);
});

test("RAC-214 the home has no 说一句 (home talk)", () => {
  const talk = /home\.talk|home-talk|HOME_TALK|data-home-open-talk|data-home-talk/u;
  const offenders = productSources().map(path => relative(root, path)).filter(path => talk.test(text(path)));
  assert.deepEqual(offenders, []);
});

test("RAC-215 the Sessions routes are gone while workspace settings and Goal terminals keep their routes", () => {
  const routes = JSON.parse(text("tests/fixtures/web-route-table.snapshot.json")) as Record<string, { status: number }>;
  assert.equal(routes["GET <project>/api/sessions"]?.status, 404);
  assert.equal(routes["GET <project>/sessions (page)"]?.status, 302, "the old page address redirects to 'missing'");
  assert.deepEqual(Object.keys(routes).filter(key => /\/api\/session-|workspaces\/[^ ]+\/sessions/u.test(key)), []);
  assert.equal(routes["GET <project>/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/no-such-goal/terminals"]?.status, 404);
  assert.equal(routes["GET <project>/workspaces (page)"]?.status, 302);
});

const EXTERNAL_SESSIONS_WORKBENCH_FILES = new Set([
  // A past conversation held in an outside AI tool opens on the BL-177 surface (116-4).
  "apps/workbench/src/browser/memory/open-said.ts",
  // Onboarding's source of the person's AI tool sessions reads them through the BL-177 surface (batch 35, SRB-09).
  "apps/workbench/src/browser/onboarding/actions.ts",
  "apps/workbench/src/browser/onboarding/ask.ts",
  "apps/workbench/src/browser/onboarding/flow.ts",
  "apps/workbench/src/browser/onboarding/materials.ts",
  "apps/workbench/src/browser/onboarding/selection.ts",
  "apps/workbench/src/browser/onboarding/state.ts",
  "apps/workbench/src/browser/sessions/detail-view.ts",
  // The project's home lists the followed sessions with something new in them (115-12).
  "apps/workbench/src/browser/home/sessions.ts",
  "apps/workbench/src/browser/project-home-render.ts",
  "apps/workbench/src/browser/project-home.ts",
  "apps/workbench/src/browser/assistant/materials.ts",
  "apps/workbench/src/browser/shell/initialization.ts",
  "apps/workbench/src/sessions/ui.ts",
  // The Sessions surface's on-demand help words, rendered only by sessions/ui.ts above (batch 40, VUX-55).
  "apps/workbench/src/settings-help-topics.ts",
]);

test("RAC-217 SRB-08 design-system and builtin plugin lists carry no retired sessions entry while workbench hosts only the BL-177 surface", () => {
  const listed = /["']sessions["']/u;
  const designOffenders = productSources().map(path => relative(root, path))
    .filter(path => path.startsWith("packages/design-system/src/") && listed.test(text(path)));
  assert.deepEqual(designOffenders, []);
  const workbenchOffenders = productSources().map(path => relative(root, path))
    .filter(path => path.startsWith("apps/workbench/src/") && !EXTERNAL_SESSIONS_WORKBENCH_FILES.has(path) && listed.test(text(path)));
  assert.deepEqual(workbenchOffenders, []);
  assert.doesNotMatch(text("apps/workbench/src/plugin-catalog.ts"), listed);
  assert.doesNotMatch(text("plugins/native/goals/src/canvas-styles.ts"), listed);
});

test("RAC-219 the product documents say Sessions is offline and the redo is BL-177", () => {
  for (const path of ["PRODUCT.md", "docs/SSOT-MATRIX.md", "docs/system/HOME-DATA.md", "docs/system/GLOSSARY.md", "docs/product-operations/产品介绍.md"]) {
    const document = text(path);
    assert.match(document, /BL-177/u, `${path} points at the redo`);
    const offline = path === "docs/system/HOME-DATA.md" || path === "docs/system/GLOSSARY.md"
      ? /\bSessions\b[^\n.]*\btaken offline\b/u
      : /下线|作废/u;
    assert.match(document, offline, `${path} says Sessions is offline`);
  }
});
