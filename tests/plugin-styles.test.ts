import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import nodeTest from "node:test";
import { createLocalWebAssets, htmlLang, readText, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import {
  pluginFrameServedStylesheet,
  pluginOnDemandStylesheet,
  pluginSettingsStyleLinks,
  pluginSurfaceClients,
  renderCharacters,
  renderPluginSettingsContribution,
  pluginWorkbenchPacks,
  renderPluginFrameSurface,
  SETTINGS_DIRECTORY_FACTORY_SCRIPT,
  type BuiltinPluginWorkbenchPack,
  type MolisWorkSettingsView,
} from "@molis-ai/molis-work-app-workbench";
import { parseConditionFrame, renderMolisWorkConditionsSpecimen } from "@molis-ai/molis-work-app-workbench/board";
import { renderMolisWorkPluginBaseStylesheet, renderMolisWorkSettings, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchStylesheet } from "./workbench-renderer-fixture.js";

// PG-070 / 113-B1: every framed plugin serves its full stylesheet solely inside its opaque srcdoc frame
// (`/assets/molis-work-plugins/<id>.css`), plus any declarative `manifest.ui.style_features`. Zero built-in
// plugin CSS is injected into `molis-work-workbench.css` or `molis-work-settings.css`.

const root = new URL("..", import.meta.url).pathname;
const normal = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const test = (name: string, run: () => void | Promise<void>) => nodeTest(name, () => runWithLocale("zh", run));

const packs = pluginWorkbenchPacks();

test("RAC-757 / 113-B1 every framed plugin serves its full stylesheet on demand; zero built-in plugin CSS is injected into workbench or settings sheets", () => {
  const workbenchSheet = renderMolisWorkWorkbenchStylesheet();
  const settingsSheet = renderMolisWorkSettingsStylesheet();
  const pageAssetsSource = readFileSync(new URL("../apps/workbench/src/page-assets.ts", import.meta.url), "utf8");
  assert.doesNotMatch(pageAssetsSource, /pluginWorkbenchStyles|pluginSettingsStyles/u, "page-assets.ts never injects built-in plugin CSS into shared sheets");
  let servedTotal = 0;
  for (const pack of packs.filter((one) => one.stylesheet)) {
    const id = pack.project_plugin_id;
    assert.ok(pack.clientFactory, `${id}: every plugin with a stylesheet runs in a frame with a clientFactory`);
    const own = pluginOnDemandStylesheet(id, packs);
    assert.equal(own, pack.stylesheet, `${id}: on-demand sheet is the plugin's full stylesheet`);
    assert.equal(workbenchSheet.includes(pack.stylesheet!.trim()), false, `${id}: plugin stylesheet is not injected into molis-work-workbench.css`);
    assert.equal(settingsSheet.includes(pack.stylesheet!.trim()), false, `${id}: plugin stylesheet is not injected into molis-work-settings.css`);
    servedTotal += pack.stylesheet!.length;
  }
  assert.ok(servedTotal > 200_000, `plugins keep their styles in their own frame sheets (${servedTotal} bytes)`);
});

const link = (name: string) => `<link rel="stylesheet" href="/assets/molis-work-plugins/${name}.css">`;
/** The page a surface hands its frame: the JSON string in the surface's data script. */
const documentOf = (surface: string): string => JSON.parse(/<script type="application\/json" data-plugin-document>([\s\S]*?)<\/script>/.exec(surface)![1]!) as string;

test("RAC-759 a frame's page starts with its plugin's sheet and the sheets of the plugins whose classes it draws, and no plugin lists a sheet that does not exist", () => {
  const clients = pluginSurfaceClients(packs);
  for (const client of clients) {
    const pack = packs.find((one) => one.project_plugin_id === client.id)!;
    const wanted = [client.id, ...(pack.stylesheetUses ?? [])].filter((id) => pluginFrameServedStylesheet(id, packs) !== null);
    assert.deepEqual([...client.styles], [...new Set(wanted)], `${client.id}: its own sheet first, then the used ones, only where a sheet exists`);
  }
  const coding = clients.find((client) => client.id === "coding")!;
  assert.deepEqual([...coding.styles].sort(), ["coding", "git"], "Coding mounts the Git client, so its frame links its sheet");
  assert.ok(!clients.find((client) => client.id === "diff")!.styles.includes("diff"), "the Diff plugin's rules are all shared, so it has no sheet to link");
  assert.deepEqual([...clients.find((client) => client.id === "shelf")!.styles], ["shelf"], "Shelf's page loads Shelf's own sheet");
  assert.equal(documentOf(renderPluginFrameSurface("<p>x</p>", "coding", "Coding")), `${link("coding")}${link("git")}<p>x</p>`);
  assert.equal(documentOf(renderPluginFrameSurface("<p>x</p>", "diff", "Diff")), "<p>x</p>", "a plugin with no sheet of its own adds nothing");
  assert.equal(documentOf(renderPluginFrameSurface("<p>x</p>", "feed", "Feed")), `${link("feed")}<p>x</p>`, "the Feed owner loads its own sheet");
  assert.equal(documentOf(renderPluginFrameSurface("<p>x</p>", "a-copy", "t", false, false, "coding")), `${link("coding")}${link("git")}<p>x</p>`,
    "a standalone view of a plugin's bundle takes the bundle's sheets");
  assert.ok(!renderPluginFrameSurface("<p>x</p>", "coding", "Coding").includes("<link"), "the links travel inside the inert page data, never in the shell's own markup");
});

const serve = (assets: ReturnType<typeof createLocalWebAssets>, pathname: string): Promise<{ status: number; type: string; body: string }> => new Promise((resolve, reject) => {
  const server = createServer((request, response) => { if (!assets.serveWorkbenchAsset(request, response, pathname)) { response.statusCode = 404; response.end(); } });
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") { server.close(); reject(new Error("no port")); return; }
    fetch(`http://127.0.0.1:${address.port}${pathname}`).then(async (response) => {
      const body = await response.text();
      server.close(() => resolve({ status: response.status, type: response.headers.get("content-type") ?? "", body }));
    }).catch((error) => server.close(() => reject(error)));
  });
});

test("RAC-760 the host serves a plugin's own sheet at its address, and nothing at the address of a plugin that has none", async () => {
  const assets = createLocalWebAssets({ ptyClientFilePath: () => "/missing-pty-client.js", renderer: {
    renderMolisWorkWorkbenchClientScript: () => "", renderMolisWorkWorkbenchStylesheet: () => "", renderMolisWorkArrivalStylesheet: () => "", renderMolisWorkSettingsStylesheet: () => "" } });
  const coding = await serve(assets, "/assets/molis-work-plugins/coding.css");
  assert.equal(coding.status, 200);
  assert.match(coding.type, /^text\/css/);
  assert.match(coding.body, /\.coding-/);
  const shelf = await serve(assets, "/assets/molis-work-plugins/shelf.css");
  assert.equal(shelf.status, 200);
  assert.match(shelf.body, /\.shelf-/, "Shelf's rules are served as its own sheet");
  const feed = await serve(assets, "/assets/molis-work-plugins/feed.css");
  assert.equal(feed.status, 200);
  assert.match(feed.type, /^text\/css/);
  assert.match(feed.body, /\.feed-workbench\b/, "the Feed owner's rules are served as its own sheet");
  for (const none of ["diff", "not-a-plugin", "feature-not-a-feature"]) assert.equal((await serve(assets, `/assets/molis-work-plugins/${none}.css`)).status, 404, `${none} has no sheet of its own`);
  const feature = await serve(assets, "/assets/molis-work-plugins/feature-detail-reading.css");
  assert.equal(feature.status, 200, "installed & studio plugins can load manifest.ui.style_features sheets");
  assert.match(feature.body, /\.mw-detail\b/);
  assert.equal((await serve(assets, "/assets/molis-work-plugins/coding.js")).status, 200, "the client bundle keeps its address");
});

test("RAC-761 the plugin sheets come after the lightweight plugin base sheet in the frame's head, inside the sheet sources its policy already allows (102-1)", () => {
  const bundle = readFileSync(`${root}apps/workbench/dist/plugin-frame-client.js`, "utf8");
  const head = bundle.indexOf("<link rel=\"stylesheet\""), body = bundle.indexOf("<body", head);
  assert.ok(head > 0 && body > head && /molis-work-plugin-base\.css/.test(bundle.slice(head, body)), "the frame's head links the lightweight plugin base sheet, followed by hoisted plugin stylesheet links before <body>");
  assert.doesNotMatch(bundle.slice(head, body), /molis-work-workbench\.css/, "plugin frames no longer load the full 940 KB workbench stylesheet");
  assert.match(bundle, /style-src 'unsafe-inline' "?\s*\+\s*\w+\s*\+\s*"?\/assets\//, "the frame's policy allows sheets from /assets/ only");
});

test("RAC-762 the component board's plugin rows link the sheets of the plugins whose rows they draw", () => {
  const options = parseConditionFrame(new URLSearchParams("part=rows"));
  const page = renderMolisWorkConditionsSpecimen(options, { readText, htmlLang });
  assert.match(page, /<link rel="stylesheet" href="\/assets\/molis-work-plugins\/coding\.css">/, "Coding's rows are drawn with Coding's sheet");
  assert.ok(page.indexOf("molis-work-workbench.css") < page.indexOf("molis-work-plugins/coding.css"), "after the workbench sheet");
  assert.doesNotMatch(renderMolisWorkConditionsSpecimen(parseConditionFrame(new URLSearchParams("part=reply")), { readText, htmlLang }),
    /molis-work-plugins\//, "the reply part draws no plugin row");
});

const SHELF_SETTINGS_CONTRIBUTION = "io.molis.work.native.shelf.settings.v1";

test("RAC-763 Shelf's whole sheet is its own page asset, linked by its frame and by the settings page the shell draws", () => {
  const own = pluginOnDemandStylesheet("shelf", packs);
  assert.ok(own?.includes(".shelf-"), "Shelf's rules leave the shared sheet for a sheet of its own");
  assert.equal(pluginSettingsStyleLinks(SHELF_SETTINGS_CONTRIBUTION, packs), link("shelf"), "the settings page the shell draws links the same sheet");
  assert.equal(pluginSettingsStyleLinks("io.molis.work.native.diff.ui.v1", packs), "", "a page with no sheet of its own adds nothing");
  assert.equal(pluginSettingsStyleLinks("no.such.contribution", packs), "", "so does an unknown page");
  assert.equal(documentOf(renderPluginFrameSurface("<p>x</p>", "shelf", "Shelf")), `${link("shelf")}<p>x</p>`, "the frame links it first");
  // The host's own rules may name a Shelf class (the stage chrome craft draws); the Shelf sheet's rules must not be in either sheet.
  const shelfSheet = own!;
  for (const rule of ["[data-shelf-material-dialog]", "[data-shelf-back]", ".shelf-doc"]) {
    assert.ok(shelfSheet.includes(rule), `Shelf's sheet holds ${rule}`);
    assert.ok(!renderMolisWorkWorkbenchStylesheet().includes(rule), `the workbench sheet no longer carries ${rule}`);
    assert.ok(!renderMolisWorkSettingsStylesheet().includes(rule), `nor does the settings sheet: ${rule}`);
  }
  // The shell-drawn settings page: the plugin sheet follows the settings sheet.
  const view: MolisWorkSettingsView = {
    section: "shelf", plugin_settings_html: "<p>s</p>", runtimes: [], projects: [],
    web_service: { provider: "unsupported", state: "unsupported", supported: false, owned: false, running: false, label: "", plist_path: "", command: [], stdout_log: "", stderr_log: "", message: "" },
    diagnostics: { home_directory: "/", installation_state: "ready", version: null, release_directory: null, project_count: 0, launchers: [] },
  };
  const page = renderMolisWorkSettings(view);
  assert.ok(page.indexOf('href="/assets/molis-work-settings.css"') < page.indexOf('href="/assets/molis-work-plugins/shelf.css"'), "linked after the settings sheet");
});

test("RAC-765 the diff view's classes belong to the host page, so the Diff plugin brings no sheet", () => {
  const diff = packs.find((pack) => pack.project_plugin_id === "diff")!;
  assert.equal(diff.stylesheet, undefined, "no stylesheet is registered");
  assert.equal(pluginOnDemandStylesheet("diff", packs), null);
  const sheet = renderMolisWorkWorkbenchStylesheet();
  for (const token of ["mw-diff", "mw-diff-sides", "mw-diff-source", "mw-diff-rows", "mw-diff-split", "mw-diff-before", "mw-diff-after", "mw-diff-sign", "mw-diff-fold", "mw-diff-notices"]) {
    assert.match(sheet, new RegExp(`\\.${token}(?![\\w-])`, "u"), token);
  }
  assert.doesNotMatch(sheet, /\.diff \.diff-/u, "the old class names are gone");
  assert.ok(!pluginSurfaceClients(packs).some((client) => client.id === "diff" && client.styles.length), "no frame links a Diff sheet");
});

test("RAC-768 the workbench's settings panel loads a fetched page's plugin sheets before it shows it", () => {
  const script = SETTINGS_DIRECTORY_FACTORY_SCRIPT;
  assert.match(script, /molis-work-plugins\//u);
  assert.ok(script.includes("ensureStyleSheets(html)"), "the panel reads the sheets a fetched page links");
  assert.ok(script.indexOf("ensureStyleSheets(html)") < script.indexOf("loadFromHtml(section, html, fetchPath)"), "and waits for them before it inserts the page");
  // The script is a template string: a regex written `\b` there is a backspace, no link tag is ever found and the sheet never loads (found by tests/shelf-plugin.e2e.test.ts).
  const statement = /const sources = [^\n]*;/u.exec(script)?.[0];
  assert.ok(statement, "the panel reads the links of a fetched page");
  const sheets = new Function("html", `${statement} return sources;`) as (html: string) => string[];
  assert.deepEqual(sheets('<head><link rel="stylesheet" href="/assets/molis-work-settings.css"><link rel="stylesheet" href="/assets/molis-work-plugins/shelf.css"></head><p>x</p>'),
    ["/assets/molis-work-plugins/shelf.css"], "only a plugin's own sheet is brought");
});

const CODING_SETTINGS_CONTRIBUTION = "io.molis.work.native.coding.settings.v1";
// One marker from each place Coding's rules live. [data-coding-method-list] and [data-coding-change-reader] [data-line]
// belong inside Coding's own scoped sheet (coding.css); .tok-keyword names no plugin so it stays in the shared sheet.
const CODING_OWN_MARKER = "[data-coding-method-list]";
const CODING_SHARED_MARKERS = [".tok-keyword"] as const;
const codingSettingsView = (): MolisWorkSettingsView => ({
  section: "coding-settings", plugin_settings_html: "<p>s</p>", runtimes: [], projects: [],
  web_service: { provider: "unsupported", state: "unsupported", supported: false, owned: false, running: false, label: "", plist_path: "", command: [], stdout_log: "", stderr_log: "", message: "" },
  diagnostics: { home_directory: "/", installation_state: "ready", version: null, release_directory: null, project_count: 0, launchers: [] },
});

const codingSettingsHtml = () => renderPluginSettingsContribution(CODING_SETTINGS_CONTRIBUTION, {
  context: { project: null, projects: [], runtimes: [] }, primitives: { escape: String, text: String, icon: () => "" },
});

test("RAC-2590 the settings sheet carries none of Coding's styles: its settings page uses the registered .coding-settings rules", () => {
  const coding = packs.find((pack) => pack.project_plugin_id === "coding")!;
  const settings = renderMolisWorkSettingsStylesheet();
  assert.ok(coding.stylesheet!.length > 50_000, "Coding's sheet is served inside coding.css");
  assert.ok(!settings.includes(coding.stylesheet!.trim()), "none of Coding's sheet is in the settings sheet");
  for (const rule of [CODING_OWN_MARKER, ...CODING_SHARED_MARKERS]) assert.ok(!settings.includes(rule), `the settings sheet does not hold ${rule}`);
  assert.doesNotMatch(settings, /\.coding-settings/u, "RAC-2848: the settings sheet no longer owns its rules");
  assert.match(codingSettingsHtml(), /<section[^>]+coding-settings[^>]*>\s*<style>[\s\S]*?\.coding-settings details/u, "the real registered settings section carries the positive control");
});

test("RAC-2591 Coding's rules reach the pages that use them: its own from coding.css, .tok-* from design-system, and its settings page links coding.css", () => {
  const own = pluginOnDemandStylesheet("coding", packs)!;
  const workbench = renderMolisWorkWorkbenchStylesheet();
  const pluginBase = renderMolisWorkPluginBaseStylesheet();
  assert.ok(own.includes(CODING_OWN_MARKER) && !workbench.includes(CODING_OWN_MARKER), "Coding's own rules live in coding.css and not in the workbench sheet");
  for (const rule of CODING_SHARED_MARKERS) {
    assert.ok(workbench.includes(rule) && pluginBase.includes(rule) && !own.includes(rule), `${rule} lives in design-system (shared by workbench and plugin-base)`);
  }
  assert.equal(pluginSettingsStyleLinks(CODING_SETTINGS_CONTRIBUTION, packs), `${link("coding")}${link("git")}`, "the settings page links the sheets its frame links");
  const page = renderMolisWorkSettings(codingSettingsView());
  assert.ok(page.indexOf('href="/assets/molis-work-settings.css"') < page.indexOf('href="/assets/molis-work-plugins/coding.css"'), "linked after the settings sheet");
});

test("RAC-2592 the workbench's page assets no longer name Coding's package or its sheet", () => {
  const source = readFileSync(new URL("../apps/workbench/src/page-assets.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /molis-work-plugin-coding|CODING_STYLES/u);
});


test("RAC-2848 Coding owns its settings rules inside its registered settings section (three since its method library went, 09; one more for the fields of its own MCP form, POLISH-30)", () => {
  const rules = [
    ".coding-settings details { margin-block: 12px; }",
    ".coding-settings summary { cursor: pointer; overflow-wrap: anywhere; }",
    ".coding-settings .mw-select { max-width: 100%; }",
    // POLISH-30: the form's fields stack; where the form and the server list sit in their cards is the platform's mw-settings-section__block.
    ".coding-settings .coding-mcp-fields:not([hidden]) { display: grid; gap: 12px; }",
  ];
  const html = codingSettingsHtml();
  const style = /<section[^>]+coding-settings[^>]*>\s*<style>([\s\S]*?)<\/style>/u.exec(html)?.[1];
  assert.deepEqual(style?.trim().split("\n").map(line => line.trim()), rules);
  for (const sheet of [renderMolisWorkWorkbenchStylesheet(), renderMolisWorkSettingsStylesheet()]) {
    for (const rule of rules) assert.equal(sheet.includes(rule), false, rule);
  }
  assert.doesNotMatch(readFileSync(new URL("../apps/workbench/src/styles/settings.ts", import.meta.url), "utf8"), /\.coding-settings/u);
});

test("RAC-2850 the quiet note (mw-note) the role drawer draws is in each product sheet, not only the visual foundation", () => {
  for (const sheet of [renderMolisWorkWorkbenchStylesheet(), renderMolisWorkSettingsStylesheet()]) assert.match(sheet, /\.mw-note \{ display: flex;/u);
});

test("RAC-2850 RAC-2851 Characters carries styles inside each extracted section rather than either shared sheet", () => {
  // Settings › 角色 and 项目设置 › 角色 are the same section drawn for the person or for one project (docs/design/role-scope).
  const personal = renderCharacters({ route_prefix: "/projects/personal", scope: "personal", primitives: { escape: String } });
  const project = renderCharacters({ route_prefix: "/projects/example", scope: "project", primitives: { escape: String } });
  for (const page of [personal, project]) {
    assert.match(page, /<section[^>]+roles-page[^>]*>\s*<style>/u);
    assert.match(page, /\.roles-drawer/u);
    assert.match(page, /\.characters-terminal \{ height: 420px/u);
    assert.match(page, /\.characters-terminal \{ height: 350px/u);
  }
  for (const sheet of [renderMolisWorkWorkbenchStylesheet(), renderMolisWorkSettingsStylesheet()]) {
    assert.doesNotMatch(sheet, /\.characters-(?:terminal|project-link|page|dialog|steps)|\.roles-(?:page|drawer|row)/u);
  }
});

test("PEQ-08 Goals styles live in plugins/native/goals as an on-demand frame sheet linked only inside Goals' opaque srcdoc document", async () => {
  const { existsSync } = await import("node:fs");
  const { createLocalHostWorkbenchRenderer } = await import("@molis-ai/molis-work-app-local-host");
  const { desktopWorkbenchRendererPorts } = await import("@molis-ai/molis-work-app-desktop");
  const { renderMolisWorkArrivalStylesheet } = await import("./workbench-renderer-fixture.js");
  assert.equal(existsSync(new URL("../apps/workbench/src/styles/goal-canvas.ts", import.meta.url)), false, "PEQ-08: goal-canvas.ts stays deleted");
  assert.equal(existsSync(new URL("../packages/design-system/src/styles/momentum.ts", import.meta.url)), false, "PEQ-08: momentum.ts stays deleted");
  const goalsSheet = pluginOnDemandStylesheet("goals", packs);
  assert.ok(goalsSheet && goalsSheet.includes(".goal-canvas-shell") && goalsSheet.includes(".goal-node-workspace"), "PEQ-08: goals.css holds Goals rules");
  for (const shared of [renderMolisWorkWorkbenchStylesheet(), renderMolisWorkSettingsStylesheet(), renderMolisWorkArrivalStylesheet()]) {
    assert.equal(shared.includes(".goal-canvas-shell"), false, "PEQ-08: shared sheets exclude Goals canvas rules");
    assert.equal(shared.includes(".goal-node-workspace"), false, "PEQ-08: shared sheets exclude Goals workspace rules");
  }
  const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
  const baseView = { project: { project_id: "p1", display_name: "Demo" }, projects: [], route_prefix: "/projects/p1", demo: false };
  const withoutGoals = renderer.renderMolisWorkWeb({ ...baseView, shown_plugins: ["schedule"] }, "tok");
  const withGoals = renderer.renderMolisWorkWeb({ ...baseView, shown_plugins: ["goals", "schedule"] }, "tok");
  assert.doesNotMatch(withoutGoals, /data-plugin-shell-style="goals"|molis-work-plugins\/goals\.css/, "PEQ-08: projects without Goals do not link goals.css");
  assert.doesNotMatch(withGoals, /data-plugin-shell-style="goals"/, "PEQ-08: shell never links Goals styles directly once Goals runs in srcdoc");
  assert.equal(documentOf(renderPluginFrameSurface("<p>x</p>", "goals", "Goals")), `${link("goals")}<p>x</p>`, "PEQ-08: Goals frame document links goals.css on demand");
});

// BL-b44-feed-home-dir-and-styles: the platform's shared style modules name no Feed class; what lists share is `mw-`, and Feed's own
// rules are in Feed's sheet. (The plugin style gate measures registered sheets, not these modules; BL-b44-shared-styles-plugin-names.)
test("BL-b44-feed-home-dir-and-styles the platform's shared style modules name no Feed class", () => {
  for (const folder of ["packages/design-system/src/styles", "apps/workbench/src/styles"]) {
    for (const file of readdirSync(root + folder).filter(name => name.endsWith(".ts"))) {
      const named = normal(readFileSync(`${root}${folder}/${file}`, "utf8")).match(/\.(?:feed|source)-[a-z0-9]/g) ?? [];
      assert.deepEqual(named, [], `${folder}/${file}`);
    }
  }
});

test("102-1 PEQ plugin-base stylesheet ships all core SDK primitives and plugin-workbench serves feature sheets declaratively with zero hardcoded plugin IDs", () => {
  const base = renderMolisWorkPluginBaseStylesheet();
  for (const marker of [
    "svg { width: 1em; height: 1em; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }",
    ".mw-label", ".mw-check-group", ".mw-number",
    ".mw-severity-grid", ".mw-calendar", ".mw-date-picker",
    ".mw-sidebar", ".mw-frame", ".mw-diff",
    'html[data-resolved-terminal-theme="dark"]',
    ':focus-visible:not([class^="mw-"])',
    "animation-duration: .01ms !important",
  ]) {
    assert.ok(base.includes(marker), `102-1: molis-work-plugin-base.css must include core SDK primitive/invariant ${marker}`);
  }
  const wbSource = readFileSync(new URL("../apps/workbench/src/plugin-workbench.ts", import.meta.url), "utf8");
  assert.doesNotMatch(wbSource, /FRAMED_PLUGIN_EXTRA_STYLES|FRAMED_LAYOUT_SHELL/, "102-1 PEQ: hardcoded per-plugin style tables must not exist");
  for (const id of ["coding", "feed", "git", "inbox", "jelly", "pages", "risk", "schedule", "shelf", "work-brief"]) {
    assert.doesNotMatch(wbSource, new RegExp(`["']${id}["']\\s*:`), `102-1 PEQ: plugin-workbench.ts must not branch on plugin id ${id}`);
  }
  // Declarative feature opt-in works equally for any third-party or custom pack (via manifest.ui.style_features).
  const customPack: BuiltinPluginWorkbenchPack = {
    project_plugin_id: "acme-custom",
    contributions: [],
    clientFactory: "() => {}",
    stylesheet: ".acme-custom-root { display: grid; }",
    styleFeatures: ["composer"],
  };
  const served = pluginFrameServedStylesheet("acme-custom", [customPack]);
  assert.ok(served && served.includes(".acme-custom-root") && served.includes(".mw-composer"), "102-1 PEQ: declarative styleFeatures appends opted-in shared feature styles for any plugin");
  const featureOnlyPack: BuiltinPluginWorkbenchPack = {
    project_plugin_id: "acme-feature-only",
    contributions: [],
    clientFactory: "() => {}",
    styleFeatures: ["detail-reading", "coding-basics"],
  };
  const featureOnlyServed = pluginFrameServedStylesheet("acme-feature-only", [featureOnlyPack]);
  assert.ok(featureOnlyServed && featureOnlyServed.includes(".mw-detail") && featureOnlyServed.includes(".mw-file-group") && featureOnlyServed.includes(".mw-file-kind"), "102-1 PEQ: stylesheet-less framed plugin with styleFeatures gets detail-reading and file-list rules");
  assert.ok(pluginFrameServedStylesheet("feature-composer")?.includes(".mw-composer"), "113-B1: installed & studio plugins fetch individual feature-<name>.css sheets");
  const sharedOnlyPack: BuiltinPluginWorkbenchPack = {
    project_plugin_id: "acme-shared-only",
    contributions: [],
    clientFactory: "() => {}",
    stylesheet: "@keyframes acme-spin { from { opacity: 0; } to { opacity: 1; } } .pc-acme-note { color: var(--ink); }",
  };
  const sharedOnlyServed = pluginFrameServedStylesheet("acme-shared-only", [sharedOnlyPack]);
  assert.ok(sharedOnlyServed && sharedOnlyServed.includes("@keyframes acme-spin") && sharedOnlyServed.includes(".pc-acme-note"), "102-1: framed plugin whose stylesheet splits entirely into shared rules still receives its own rules inside its opaque frame");
  // Regression guards from independent review + visual-compare + #2218 parity: expanded plugin stage matches full-stage single-record rule with no undefined --immersive-sidebar-width, dark .mw-select preserves chevron sizing/position against generic dark select shorthand, and picker trigger starts with mw- so [class^="mw-"] focus-ring rules match.
  assert.ok(base.includes('.plugin-stage-shell[data-expanded="true"]') && !base.includes("--immersive-sidebar-width"), "102-1: plugin-base expanded stage matches #2218 single-record rule without undefined --immersive-sidebar-width");
  for (const sheet of [base, renderMolisWorkWorkbenchStylesheet()]) {
    assert.match(sheet, /html\[data-resolved-theme="dark"\] \.mw-select \{\s*background-repeat: no-repeat;\s*background-position: right 8px center;\s*background-size: 14px 14px;/, "102-1: dark .mw-select must explicitly restore chevron repeat/position/size");
  }
  assert.match(base, /body\.immersive-workbench \.mw-select-picker__trigger:focus-visible \{[^}]*border-color: var\(--accent\)/, "102-1: select-picker focus ring must keep (0,3,1) specificity over plugin field borders");
  assert.match(base, /\.plugin-stage-detail-bar \{[\s\S]*?> span \{ flex: none;/, "102-1: detail-bar > span must stay (0,1,1) so span[data-placement-slot] (0,2,1) can shrink at 390px");
  const selectMenuSrc = readFileSync(new URL("../packages/design-system/src/select-menu-client.ts", import.meta.url), "utf8");
  assert.match(selectMenuSrc, /"mw-select-picker__trigger " \+ select\.className/, "102-1: select-picker trigger must start with mw- class for [class^='mw-'] focus-visible parity");
});

