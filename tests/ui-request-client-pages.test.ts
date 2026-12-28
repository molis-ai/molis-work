import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { runInNewContext } from "node:vm";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import nodeTest from "node:test";
import ts from "typescript";
import { transformSync } from "esbuild";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import { renderHomePluginPage, renderPluginDocumentShell, renderPluginFrameClientScript, type MolisWorkWebView } from "@molis-ai/molis-work-app-workbench";
import { createLocalHostWorkbenchRenderer, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { htmlLang } from "@molis-ai/molis-work-app-local-host/testing";
import { readText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { MICRO_INTERACTION_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT, COPY_FEEDBACK_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT, FIELD_FIT_CLIENT_SCRIPT, FIELD_FIT_STYLES, VISUAL_FOUNDATION_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";

// The platform's stable keys use the same text provider as the running Host.
installHostUiText();

// W3-10: the pages that are written inline (their programs are not part of /assets/, so the helper costs the page-asset
// budget nothing) carry the one request helper instead of their own copy of the headers function. Each page is rendered
// by its own renderer, the way the Host serves it.

const test = (name: string, run: () => void | Promise<void>) => nodeTest(name, () => runWithLocale("zh", run));
const TOKEN = "page-control-token-0123456789abcdef";
const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);

const webService = {
  provider: "macos-launchagent" as const, state: "absent" as const, supported: true, owned: false, running: false,
  label: "Web", plist_path: "", command: [] as string[], stdout_log: "", stderr_log: "", message: "",
};
const diagnostics = { home_directory: "/tmp", installation_state: "ready" as const, version: "0.2.0", release_directory: "/tmp", project_count: 1, launchers: [] };
const projectView = {
  snapshot: {
    board: { project_id: "board-1", title: "工作台", active_goal_id: null, created_at: "2026-09-17T00:00:00.000Z", updated_at: "2026-09-17T00:00:00.000Z" },
    cursor: 0, goals: [], relations: [], goal_tree_proposals: [], 
  },
  project: { project_id: "project-1", display_name: "工作台" },
  projects: [{ project_id: "project-1", display_name: "工作台" }],
  route_prefix: "/projects/project-1", demo: false, active_goal_id: null, goals: [], archived_goals: [], trashed_goals: [], counts: {},
  input_bindings: [], policy_bindings: [], events: [], feed: { sources: [], feed_items: [], attention_entries: [], runs: [], out_rules: [] },
} as MolisWorkWebView;
const guidance = { entries: [], inactive_entries: [], proposals: [], revisions: [] };

const count = (html: string, part: string) => html.split(part).length - 1;
/** The headers function every page used to carry a copy of: it is the helper's `headers`, and nothing else defines it any more. */
const OWN_HEADERS_FUNCTION = /molisWorkControlHeaders = \(\) =>/;

/** The page carries the helper once, after the translator it speaks through, and no copy of the old headers function. */
function assertCarriesHelper(name: string, html: string) {
  assert.equal(count(html, UI_REQUEST_CLIENT_SCRIPT), 1, `${name}: the request helper, once`);
  assert.doesNotMatch(html, OWN_HEADERS_FUNCTION, `${name}: no second copy of the headers function`);
  assert.ok(html.indexOf("data-ui-language-resource") >= 0 && html.indexOf("data-ui-language-resource") < html.indexOf(UI_REQUEST_CLIENT_SCRIPT), `${name}: the translator is defined first`);
  assert.match(html, new RegExp(`<meta name="molis-work-page-session" content="${TOKEN}">`), `${name}: the token the helper reads is in the page`);
}

test("the global settings pages carry the request helper", () => {
  for (const section of ["appearance", "projects"] as const) {
    assertCarriesHelper(`settings/${section}`, renderer.renderMolisWorkSettings({ section, runtimes: [], projects: [], web_service: webService, diagnostics }, TOKEN));
  }
});

test("the project settings pages carry the request helper", () => {
  assertCarriesHelper("project guidance", renderer.renderMolisWorkProjectGuidanceSettings(projectView, guidance, TOKEN));
  assertCarriesHelper("project settings hub", renderer.renderMolisWorkProjectSettingsHub(projectView, guidance, TOKEN));
});

test("the update page and the first-run and new-project journey carry the request helper", () => {
  for (const mode of ["update", "first_run", "new_project"] as const) {
    assertCarriesHelper(`onboarding/${mode}`, renderer.renderMolisWorkOnboarding({ mode, currentVersion: "0.2.0", controlToken: TOKEN }));
  }
});

test("the project chooser carries the request helper, and its assistant bar reaches the headers through it", () => {
  const html = renderer.renderMolisWorkProjectIndex([{ project_id: "local-1", display_name: "工作台" }], TOKEN, { now: "2026-10-01T10:00:00", last_project_id: null, opened: {} });
  assertCarriesHelper("chooser", html);
  const headers = { marker: "from the request helper" };
  const { chooserAssistantHost } = browserModule("arrival/chooser", {
    t: { text: readText }, molisWorkControlHeaders: () => headers,
  });
  const host = chooserAssistantHost({ receipts() {} }, (path: string) => path);
  assert.equal(host.headers(), headers);
});

test("a plugin's side panel document carries the request helper", () => {
  const html = renderer.renderSideViewDocument({ projectPluginId: builtinPluginUuid("lingguang"), viewId: "side", projectId: "p1", routePrefix: "/projects/p1", enabled: [builtinPluginUuid("lingguang")], directory: pagePluginDirectory(),
      resolve: view => ({ projection: "/projects/p1/plugins/" + view.plugin_id + "?side=side",
        mount: { contribution_id: view.contribution_id, surface: "side", target_slot_id: "workbench.side" } }), controlToken: TOKEN });
  assert.ok(html, "the side view is served");
  assertCarriesHelper("side view", html!);
});

// R14 (batch 108): ⌘⇧I in the personal space opens Issues' side tab; while the personal space has not enabled Issues (it starts with
// Schedule only, decision 66), the tab asks the person first and enables it there in one step through the membership route. Anywhere
// else a side view of a plugin that is not enabled is not served.
test("R14 batch 108 a chord-summoned plugin the personal space has not enabled offers to enable it there in one step, and is served nowhere else", async () => {
  const offer = renderer.renderSideViewDocument({ projectPluginId: builtinPluginUuid("issues"), viewId: "capture", projectId: "personal", routePrefix: "/projects/personal", enabled: [builtinPluginUuid("schedule")], directory: pagePluginDirectory(), controlToken: TOKEN });
  assert.ok(offer, "the personal space serves the offer");
  for (const program of [MICRO_INTERACTION_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT])
    assert.ok(offer.includes(program), "the enable action also gets feedback before the plugin mounts");
  assert.match(offer!, new RegExp(String.raw`data-side-enable="${builtinPluginUuid("issues")}"`));
  assert.match(offer!, /data-side-enable-confirm/, "the person confirms before anything is enabled");
  const entry = [...offer.matchAll(/<script>([\s\S]*?)<\/script>/gu)]
    .map(match => match[1]!).find(source => source.includes("[data-side-enable-confirm]"));
  assert.ok(entry);
  const calls: unknown[] = [];
  let confirm!: () => Promise<void>;
  let returned = "";
  let running = false;
  // What lies over the page is read from a real layout (tests/security-invariants-cards-covered.e2e.test.ts); there is none here, only the time.
  let now = 0, look = () => {}, down = (_event: { timeStamp: number }) => {};
  const press = () => { down({ timeStamp: now }); return confirm(); };
  const button = { addEventListener(type: string, fn: typeof confirm) { if (type === "click") confirm = fn; } };
  runInNewContext(entry, {
    window: {}, addEventListener() {}, performance: { now: () => now }, t: { text: readText },
    async molisBusy(target: unknown, work: () => Promise<void>) {
      assert.equal(target, button);
      running = true;
      try { await work(); } finally { running = false; }
    },
    document: { querySelector: (selector: string) => selector === "[data-side-enable-confirm]" ? button : { hidden: true },
      querySelectorAll: () => [], addEventListener(type: string, fn: typeof down) { if (type === "pointerdown") down = fn; },
      defaultView: { setInterval(fn: typeof look) { look = fn; } } },
    location: { pathname: "/side", search: "?capture", replace(path: string) { returned = path; } },
    async molisWorkRequest(path: string, options?: { method: string; body: unknown }) {
      assert.equal(running, true, "the action stays busy through both calls");
      calls.push([path, options?.method, options?.body]);
      return { projects: [{ project_id: "personal", revision: "r1", plugins: [builtinPluginUuid("schedule")] }] };
    },
  });
  assert.deepEqual(calls, [], "no write before confirmation");
  await press();
  assert.deepEqual(calls, [], "a press just as the page comes up is not one on what it says");
  for (; now < 600; now += 100) look();
  await press();
  assert.deepEqual(structuredClone(calls), [
    ["/api/settings/project-plugins", undefined, undefined],
    ["/api/settings/projects/personal/plugins", "POST", { plugin_id: builtinPluginUuid("issues"), expected_revision: "r1" }],
  ]);
  assert.equal(returned, "/side?capture");
  assertCarriesHelper("side enable", offer!);
  assert.equal(renderer.renderSideViewDocument({ projectPluginId: builtinPluginUuid("issues"), viewId: "capture", projectId: "p1", routePrefix: "/projects/p1", enabled: [builtinPluginUuid("schedule")], directory: pagePluginDirectory(), controlToken: TOKEN }), null,
    "a project that has not enabled it is not offered it here");
  assert.equal(renderer.renderSideViewDocument({ projectPluginId: builtinPluginUuid("lingguang"), viewId: "side", projectId: "personal", routePrefix: "/projects/personal", enabled: [builtinPluginUuid("schedule")], directory: pagePluginDirectory(), controlToken: TOKEN }), null,
    "a plugin without a chord is not offered");
});

test("the personal space offers the plugin by its name, even when the side tab has a different title", () => {
  const plugin = builtinPluginUuid("issues");
  for (const tag of ["en", "ja", "zh"] as const) runWithLocale(tag, () => {
    const name = "Calendar <Team>", title = "Next week";
    const html = renderer.renderSideViewDocument({ projectPluginId: plugin, viewId: "week", projectId: "personal",
      routePrefix: "/projects/personal", enabled: [], controlToken: TOKEN,
      directory: [{ plugin_id: plugin, name, ui: { views: [{ view_id: "week", slot: "side", title, keys: "Mod+Shift+I" }] } }] });
    assert.ok(html);
    assert.ok(html.includes(`<title>${title} · Molis Work</title>`));
    const question = readText("workbench.side-view.enable-personal", { plugin: name });
    assert.ok(question.includes(name));
    assert.ok(html.includes(`<p>${escapeHtml(question)}</p>`));
    assert.ok(!html.includes("<Team>"));
  });
});

// The compiled frame is exercised through a real button and the shell announcer in plugin-theme-controls.e2e.test.ts.
test("every shell that carries the copy buttons' program also carries the feedback program that installs the page's announcer", () => {
  // The copy program reads its result out through `window.molisAnnounce`, which only the feedback program installs; a page with
  // copy buttons and no feedback program would copy silently for a screen reader, with no error to notice.
  const entry = PAGE_REGISTRATIONS.find(candidate => candidate.manifest.plugin_uuid === builtinPluginUuid("todo"));
  assert.ok(entry, "the Todo plugin is a Home plugin with a page of its own");
  const side = renderer.renderSideViewDocument({ projectPluginId: builtinPluginUuid("lingguang"), viewId: "side", projectId: "p1", routePrefix: "/projects/p1", enabled: [builtinPluginUuid("lingguang")], directory: pagePluginDirectory(),
      resolve: view => ({ projection: "/projects/p1/plugins/" + view.plugin_id + "?side=side",
        mount: { contribution_id: view.contribution_id, surface: "side", target_slot_id: "workbench.side" } }), controlToken: TOKEN });
  assert.ok(side, "the side view is served");
  const home = renderHomePluginPage(entry, "<section data-work-surface></section>", null, TOKEN, { readText, htmlLang });
  const frameScript = renderPluginFrameClientScript();
  assert.ok(home.includes('<script src="/assets/molis-work-plugin-frame.js"></script>'), "home loads the cached frame runtime");
  assert.ok(home.includes("globalThis.molisFrameUi()"), "home installs controls through molisFrameUi()");
  assert.ok(frameScript.includes("molisCopy"), "the cached frame runtime carries the copy program");
  assert.ok(frameScript.includes("molisAnnounce"), "the cached frame runtime carries the feedback program with it");
  const pages = {
    side,
    pluginDocument: renderPluginDocumentShell({ plugin_id: "p", title: "P", lang: "zh", project_id: "p1", route_prefix: "/projects/p1", page: {}, control_token: TOKEN, authorization: { page_id: "page", storage_scope: "scope" } }),
    visualFoundation: VISUAL_FOUNDATION_CLIENT_SCRIPT,
  };
  for (const [name, page] of Object.entries(pages)) {
    assert.ok(page.includes(COPY_FEEDBACK_CLIENT_SCRIPT), `${name} carries the copy program`);
    assert.ok(page.includes(FEEDBACK_CLIENT_SCRIPT), `${name} carries the feedback program with it`);
  }
});

/** Compare the shipped IIFE with its owner, preserving bindings and syntax while allowing minification to rename locals. */
function fieldFitProgram(script: string): unknown {
  script = transformSync(script, { minify: true, charset: "utf8", target: "es2022", legalComments: "none" }).code;
  const file = "served-field-fit.js", options = { allowJs: true, noLib: true, noResolve: true };
  const host = ts.createCompilerHost(options), parsed = ts.createSourceFile(file, script, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  host.getSourceFile = name => name === file ? parsed : undefined;
  const program = ts.createProgram([file], options, host), checker = program.getTypeChecker();
  let owner: ts.CallExpression | undefined;
  const find = (node: ts.Node) => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && node.left.getText(parsed) === "window.molisFit") {
      for (let parent = node.parent; parent; parent = parent.parent) if (ts.isCallExpression(parent)) { owner = parent; break; }
    }
    ts.forEachChild(node, find);
  };
  find(parsed);
  assert.ok(owner, "the served script exports the actual field-fit program");
  const bindings = new Map<ts.Symbol, number>();
  const shape = (node: ts.Node): unknown => {
    const children: unknown[] = [];
    ts.forEachChild(node, child => { children.push(shape(child)); });
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (symbol && (symbol.flags & (ts.SymbolFlags.FunctionScopedVariable | ts.SymbolFlags.BlockScopedVariable | ts.SymbolFlags.Function))
        && symbol.declarations?.some(declaration => declaration.pos >= owner!.pos && declaration.end <= owner!.end)) {
        if (!bindings.has(symbol)) bindings.set(symbol, bindings.size);
        return [node.kind, bindings.get(symbol)];
      }
      return [node.kind, node.text];
    }
    return [node.kind, ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) ? node.text : null, children];
  };
  return shape(owner);
}

test("D0077 D0333: the workbench client carries the complete shared intrinsic field sizing program and styles", () => {
  const wbScript = renderer.renderMolisWorkWorkbenchClientScript();
  const wbCss = renderer.renderMolisWorkWorkbenchStylesheet();
  assert.deepEqual(fieldFitProgram(wbScript), fieldFitProgram(FIELD_FIT_CLIENT_SCRIPT), "the complete field-fit program survives bundle minification");
  assert.throws(() => fieldFitProgram(wbScript.replace("window.molisFit=", "window.missingFit=")), /exports the actual field-fit program/, "an omitted export is still rejected");
  assert.notDeepEqual(fieldFitProgram(wbScript.replaceAll("textarea[data-fit]", "textarea[data-wrong-fit]")), fieldFitProgram(FIELD_FIT_CLIENT_SCRIPT), "changing the field selector is still detected");
  assert.ok(wbCss.includes(FIELD_FIT_STYLES), "the workbench stylesheet has data-fit's styles");
});

test("a Home plugin page carries the request helper before the plugin's client runs", () => {
  const entry = PAGE_REGISTRATIONS.find(candidate => candidate.manifest.plugin_uuid === builtinPluginUuid("todo"));
  assert.ok(entry, "the Todo plugin is a Home plugin with a page of its own");
  const html = renderHomePluginPage(entry, "<section data-work-surface></section>", null, TOKEN, { readText, htmlLang });
  assert.equal(count(html, UI_REQUEST_CLIENT_SCRIPT), 1);
  assert.doesNotMatch(html, OWN_HEADERS_FUNCTION);
  assert.ok(html.indexOf(UI_REQUEST_CLIENT_SCRIPT) < html.indexOf("molisPluginFrames.mount"), "the helper is there before the isolated client mounts");
});

// The Workbench's shared program (/assets/molis-work-workbench.js) is the one place the page budget is measured, and it is where the
// pages that are mounted in the Workbench (the settings among them) get their requests from: the helper comes first, once.
test("the Workbench's shared browser program starts with the request helper and carries no copy of the old headers function", () => {
  const program = renderer.renderMolisWorkWorkbenchClientScript();
  assert.equal(program.indexOf(UI_REQUEST_CLIENT_SCRIPT), 0, "before any program of the Workbench can send a request");
  assert.equal(count(program, UI_REQUEST_CLIENT_SCRIPT), 1, "and only once, though a page that was opened on its own also carries it");
  assert.doesNotMatch(program, OWN_HEADERS_FUNCTION);
});
