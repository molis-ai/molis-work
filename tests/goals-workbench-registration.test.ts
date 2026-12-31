import { expandedStylesheet, releasePage } from "./fixtures/release-pages.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { compactClientScript } from "../scripts/client-literals.mjs";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import assert from "node:assert/strict";
import test from "node:test";
import { HOST_ASSISTANT_WORK_CHANGED_EVENT } from "@molis-ai/molis-work-contracts/platform/plugin";
import { readFileSync } from "node:fs";
import { registration, workbench } from "@molis-ai/molis-work-plugin-goals/registration";
import { renderMolisWorkCapabilitiesClientScript } from "@molis-ai/molis-work-app-workbench";
import { workbenchClientSource } from "@molis-ai/molis-work-app-workbench/testing";
import { renderMolisWorkArrivalStylesheet, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchClientScript, renderMolisWorkWorkbenchStylesheet } from "./workbench-renderer-fixture.js";

// PG-060 (T-115) & PEQ-08: the workbench takes Goals' styles and browser scripts from the plugin's own workbench entry, through the channels
// every plugin has, and never from the Goals package; Goals' stylesheet is served on demand rather than bundled into shared workbench.css.
const goals = workbench;
const count = (text: string, part: string) => text.split(part).length - 1;

test("RAC-2090 PEQ-08 Goals' page rules are served on demand from its registration, not embedded into shared shell sheets", () => {
  const sheet = renderMolisWorkWorkbenchStylesheet(), rules = goals.stylesheet!;
  const own = releasePage(builtinPluginUuid("goals")).style;
  assert.ok(own, "the Goals package ships client.css");
  // Resolve package nesting. Keep descendant combinators and both :is() branches significant.
  const filters = /\.goal-event-document\s+\.filters\s*\{/u;
  const workspace = /\.goal-node-workspace\s+:is\(\.goal-event-document,\s*\.trash-goal-document\)\s*\{/u;
  assert.equal(Object.hasOwn(goals, "stylesheetLayer"), false, "PEQ-08: Goals has no beneath-shell special layer");
  assert.equal(Object.hasOwn(goals, "stylesheetPrefixes"), false, "113-B1: Goals has no compile-time stylesheetPrefixes hook");
  assert.deepEqual(registration.manifest.ui.record_row, { selector: "[data-tree-item][data-goal-id]", id_dataset: "goalId" });
  assert.deepEqual(registration.manifest.ui.style_features, ["artifact-embed", "document-dialogs", "focus-sections", "tree-document"]);
  assert.doesNotMatch(sheet, workspace, "Goals' own rules are not bundled into shared workbench.css");
  // The open Goal restyles the Goal document (91B-2). Its overrides must follow the document rules in both versions.
  for (const css of [rules, expandedStylesheet(own)]) {
    assert.match(css, filters);
    assert.match(css, workspace);
    assert.ok(css.search(filters) < css.search(workspace), "the document's rules precede the workspace overrides");
  }
  for (const other of [renderMolisWorkSettingsStylesheet(), renderMolisWorkArrivalStylesheet()]) {
    assert.doesNotMatch(other, /\.goal-event-document \.filters\b/u, "the settings and arrival pages draw no Goal document");
  }
});

test("RAC-2091 and APR-19 project rule settings use the shared authorization styles on both settings surfaces", () => {
  assert.equal(Object.hasOwn(goals, "settingsStylesheet"), false);
  for (const sheet of [renderMolisWorkWorkbenchStylesheet(), renderMolisWorkSettingsStylesheet()]) {
    assert.equal([...sheet.matchAll(/\.authorization-settings-body\s*\{[^}]*overflow:\s*auto/gu)].length, 1);
    assert.doesNotMatch(sheet, /\.project-rules-page|\[data-project-rules-form\]/u);
  }
});

test("RAC-2092 PCL-01 SLIM-06 Goals runs in an opaque srcdoc frame via clientFactory with zero shell pageClient", () => {
  // SLIM-20: both mounted views refresh on return and receive changes through the shell's push subscription. The open Goal also says how the
  // conversations that worked on it stand (120-3), so its view hears when one of them moves on.
  const refreshOf = (id: string) => registration.manifest.ui?.views?.find(view => view.view_id === id)?.refresh;
  assert.deepEqual([refreshOf("stage"), refreshOf("tree")], [{ revalidate_on_visible: true, triggers: [HOST_ASSISTANT_WORK_CHANGED_EVENT] }, { revalidate_on_visible: true }]);
  const script = workbenchClientSource(), client = goals.clientFactory!;
  assert.ok(client instanceof URL);
  const [entry] = goals.contributions!;
  assert.deepEqual(goals.contributions?.map(row => row.descriptor.contribution_id), registration.manifest.ui.contributions);
  assert.deepEqual(registration.manifest.ui.views?.map(view => view.contribution_id), [entry!.descriptor.contribution_id, entry!.descriptor.contribution_id]);
  assert.deepEqual(entry!.descriptor.surfaces?.map(surface => [surface.surface_id, surface.target_slot_id]), [
    ["workbench", "workbench.main"], ["create-dialog", "workbench.overlay"],
  ]);
  assert.equal(Object.hasOwn(entry!, "render"), false);
  const source = readFileSync(client, "utf8");
  assert.ok(source.length > 0);
  assert.equal(Object.hasOwn(goals, "pageClient"), false, "SLIM-06: Goals no longer registers a shell pageClient");
  assert.equal(Object.hasOwn(goals, "pageClients"), false, "the factories-by-name field is gone (no old field kept)");
  assert.equal(count(script, source), 0, "the framed Goals client is served on demand, never embedded into the shell script");
  // The shell no longer holds the Goals page's `state`; the project comes from `project` (bootstrap). Code merged in from
  // elsewhere that still reads `state.project` or `state.snapshot` throws when it runs (a split pane, the work line's place name).
  assert.doesNotMatch(script, /(?<![\w.$])state\.(?:project|snapshot)\b/u);
});

// PCL-02: the shell's page scripts do not name Goals. The four files below are the follow-ups the spec leaves out (placement's
// attach-to-a-Goal flow, the Artifacts goal-input client, the Assistant's tab kinds and glyphs); their counts only go down.
test("PCL-02 the shell's page scripts do not name Goals outside the listed follow-ups", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  const dir = new URL("../apps/workbench/src/browser/", import.meta.url);
  const allowed: Record<string, number> = { "shell/placement.ts": 93, "shell/plugin-workbench.ts": 3, "assistant/materials.ts": 2, "assistant/side-kit.ts": 1 };
  const found: Record<string, number> = {};
  for (const section of ["shell", "assistant"]) for (const file of await readdir(new URL(section + "/", dir))) {
    if (!file.endsWith(".ts")) continue;
    const name = section + "/" + file;
    const words = ((await readFile(new URL(name, dir), "utf8")).match(/goal/giu) ?? []).length;
    if (words > (allowed[name] ?? 0)) found[name] = words;
  }
  assert.deepEqual(found, {});
});

test("RAC-2093 and APR-19 project rule updates use the same client as authorization settings", () => {
  assert.equal(Object.hasOwn(goals, "settingsClient"), false);
  const script = renderMolisWorkCapabilitiesClientScript();
  for (const code of [workbenchClientSource(), script]) {
    assert.doesNotMatch(code, /molisWorkBindProjectRules|molisWorkBindPlanning/u);
  }
  assert.equal([...script.matchAll(/globalThis\.molisWorkBindAuthorizationSettings\s*=/gu)].length, 1);
  assert.match(script, /\/api\/settings\/authorizations/u);
  assert.match(script, /\/project-rules/u);
});


test("the shipped page preserves the assembled registration program after literal pooling and compaction", () => {
  const source = workbenchClientSource();
  assert.ok(source.startsWith(UI_REQUEST_CLIENT_SCRIPT));
  const program = compactClientScript(source.slice(UI_REQUEST_CLIENT_SCRIPT.length));
  const shipped = renderMolisWorkWorkbenchClientScript();
  assert.equal(shipped.slice(0, UI_REQUEST_CLIENT_SCRIPT.length), UI_REQUEST_CLIENT_SCRIPT);
  // The project home view is its own bundle between the request bootstrap and the shell that calls it (tooling/build-client.mjs).
  const rest = shipped.slice(UI_REQUEST_CLIENT_SCRIPT.length), at = rest.indexOf(program);
  assert.match(rest, /^"use strict";var molisWorkHomeView=/u);
  assert.ok(at > 0 && rest.indexOf(program, at + 1) < 0, "the assembled program is shipped once, whole, after the home view");
  // The foot's account menu (inside `program`, account-menu.ts) renders and closes on `[data-unified-account-link]`;
  // the Molis account IIFE itself is appended once after `program` (tooling/build-client.mjs).
  const account = rest.slice(at + program.length);
  assert.equal(count(account, "data-unified-account-link"), 1);
  assert.equal(count(shipped, "data-unified-account-link") - count(program, "data-unified-account-link"), 1);
});
