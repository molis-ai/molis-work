import { renderCodingSettings } from "../plugins/native/coding/dist/browser/settings/document.js";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import nodeTest from "node:test";
import { createLocalWebAssets, htmlLang, readText, registeredBuiltinText, runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-app-local-host";
import {
  pluginFrameServedStylesheet,
  pluginOnDemandStylesheet,
  pluginSettingsStyleLinks,
  pluginSurfaceClients,
  renderCharacters,
  pluginWorkbenchPacks,
  renderPluginFrameSurface,
  type BuiltinPluginWorkbenchPack,
  type MolisWorkSettingsView,
} from "@molis-ai/molis-work-app-workbench";
import { parseConditionFrame, renderMolisWorkConditionsSpecimen } from "@molis-ai/molis-work-app-workbench/board";
import { renderMolisWorkPluginBaseStylesheet, renderMolisWorkSettings, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchStylesheet } from "./workbench-renderer-fixture.js";
import { sanitizePluginFrameStyleFeatures } from "@molis-ai/molis-work-contracts/platform/ui";
import { PRIMITIVE_PLUGIN_STYLES, PRIMITIVE_STYLES, RESTING_STATE_STYLES } from "@molis-ai/molis-work-design-system";
import {
  renderAgentDot,
  renderColumnChart,
  renderFigure,
  renderHeatGrid,
  renderListDetailStage,
  renderNotice,
  renderNoticeBell,
  renderNoticeList,
  renderPageHead,
  renderRails,
  renderSelectionBar,
  renderShareBar,
  renderSparkline,
  renderTrendChart,
  renderWell,
} from "@molis-ai/molis-work-plugin-sdk/ui";

// PG-070 / 113-B1: every framed plugin serves its full stylesheet solely inside its opaque srcdoc frame
// (`/assets/molis-work-plugins/<id>.css`), plus any declarative `manifest.ui.style_features`. Zero built-in
// plugin CSS is injected into `molis-work-workbench.css` or `molis-work-settings.css`.

const root = new URL("..", import.meta.url).pathname;
const test = (name: string, run: () => void | Promise<void>) => nodeTest(name, () => runWithLocale("zh", run));

const packs = pluginWorkbenchPacks();

test("RAC-757 / 113-B1 every framed plugin serves its full stylesheet on demand; zero built-in plugin CSS is injected into workbench or settings sheets", () => {
  const workbenchSheet = renderMolisWorkWorkbenchStylesheet();
  const settingsSheet = renderMolisWorkSettingsStylesheet();
  let servedTotal = 0;
  for (const pack of packs.filter((one) => one.stylesheet)) {
    const id = pack.plugin_uuid;
    assert.ok(pack.clientFactory || pack.platformClient, `${id}: every plugin with a stylesheet has a frame client`);
    const own = pluginOnDemandStylesheet(id, packs);
    assert.equal(own, pack.stylesheet, `${id}: on-demand sheet is the plugin's full stylesheet`);
    assert.equal(workbenchSheet.includes(pack.stylesheet!.trim()), false, `${id}: plugin stylesheet is not injected into molis-work-workbench.css`);
    assert.equal(settingsSheet.includes(pack.stylesheet!.trim()), false, `${id}: plugin stylesheet is not injected into molis-work-settings.css`);
    servedTotal += pack.stylesheet!.length;
  }
  assert.ok(servedTotal > 200_000, `plugins keep their styles in their own frame sheets (${servedTotal} bytes)`);
  assert.equal(pluginOnDemandStylesheet("jelly", packs), null, "a package short name cannot select a plugin stylesheet");
  const jelly = pluginOnDemandStylesheet(builtinPluginUuid("jelly"), packs);
  assert.ok(jelly, "Jelly must have its own sheet");
  // A single private selector leaking out is enough. Do not reject shared host stage decorations.
  const selectors = new Set(jelly.match(/\.jelly-[\w-]+|\[data-jelly[^\]]*\]/g));
  assert.ok(selectors.has(".jelly-page") && selectors.has(".jelly-head"), "Jelly's page and heading keep their rules");
  for (const selector of selectors) {
    assert.ok(!workbenchSheet.includes(selector), `workbench includes Jelly's ${selector}`);
    assert.ok(!settingsSheet.includes(selector), `settings includes Jelly's ${selector}`);
  }
});

const link = (name: string) => `<link rel="stylesheet" href="/assets/molis-work-plugins/${name}.css">`;
function assertSheetOrder(page: string, host: "workbench" | "settings", plugin: string) {
  const main = page.indexOf(`href="/assets/molis-work-${host}.css"`);
  const own = page.indexOf(`href="/assets/molis-work-plugins/${plugin}.css"`);
  assert.ok(main >= 0, `missing ${host} stylesheet`);
  assert.ok(own >= 0, `missing ${plugin} stylesheet`);
  assert.ok(main < own, `${plugin} must follow ${host}`);
}
/** The page a surface hands its frame: the JSON string in the surface's data script. */
const documentOf = (surface: string): string => JSON.parse(/<script type="application\/json" data-plugin-document>([\s\S]*?)<\/script>/.exec(surface)![1]!) as string;

test("RAC-759 C-10 a frame's page links strictly its own plugin stylesheet (never another plugin's), and no plugin lists a sheet that does not exist", () => {
  const clients = pluginSurfaceClients(packs);
  for (const client of clients) {
    const wanted = pluginFrameServedStylesheet(client.id, packs) !== null ? [client.id] : [];
    assert.deepEqual([...client.styles], wanted, `${client.id}: links strictly its own sheet when present`);
  }
  const coding = clients.find((client) => client.id === builtinPluginUuid("coding"))!;
  assert.deepEqual([...coding.styles], [builtinPluginUuid("coding")], "Coding links strictly its own sheet and never Git's (C-10 isolation)");
  assert.ok(!clients.find((client) => client.id === builtinPluginUuid("diff"))!.styles.includes(builtinPluginUuid("diff")), "the Diff plugin's rules are all shared, so it has no sheet to link");
  assert.deepEqual([...clients.find((client) => client.id === SHELF_PLUGIN_ID)!.styles], [SHELF_PLUGIN_ID], "Shelf's page loads Shelf's own sheet");
  assert.equal(documentOf(renderPluginFrameSurface("<p>x</p>", builtinPluginUuid("coding"), "Coding")), `${link(builtinPluginUuid("coding"))}<p>x</p>`);
  assert.equal(documentOf(renderPluginFrameSurface("<p>x</p>", builtinPluginUuid("diff"), "Diff")), "<p>x</p>", "a plugin with no sheet of its own adds nothing");
  assert.equal(documentOf(renderPluginFrameSurface("<p>x</p>", builtinPluginUuid("feed"), "Feed")), `${link(builtinPluginUuid("feed"))}<p>x</p>`, "the Feed owner loads its own sheet");
  assert.equal(documentOf(renderPluginFrameSurface("<p>x</p>", "a-copy", "t", false, false, builtinPluginUuid("coding"))), `${link(builtinPluginUuid("coding"))}<p>x</p>`,
    "a standalone view of a plugin's bundle takes strictly its own sheet");
  assert.ok(!renderPluginFrameSurface("<p>x</p>", builtinPluginUuid("coding"), "Coding").includes("<link"), "the links travel inside the inert page data, never in the shell's own markup");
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
  const coding = await serve(assets, `/assets/molis-work-plugins/${builtinPluginUuid("coding")}.css`);
  assert.equal(coding.status, 200);
  assert.match(coding.type, /^text\/css/);
  assert.match(coding.body, /\.coding-/);
  const shelf = await serve(assets, `/assets/molis-work-plugins/${SHELF_PLUGIN_ID}.css`);
  assert.equal(shelf.status, 200);
  assert.match(shelf.body, /\.shelf-/, "Shelf's rules are served as its own sheet");
  const feed = await serve(assets, `/assets/molis-work-plugins/${builtinPluginUuid("feed")}.css`);
  assert.equal(feed.status, 200);
  assert.match(feed.type, /^text\/css/);
  assert.match(feed.body, /\.feed-workbench\b/, "the Feed owner's rules are served as its own sheet");
  for (const none of ["diff", "not-a-plugin", "feature-not-a-feature"]) assert.equal((await serve(assets, `/assets/molis-work-plugins/${none}.css`)).status, 404, `${none} has no sheet of its own`);
  const feature = await serve(assets, "/assets/molis-work-plugins/feature-detail-reading.css");
  assert.equal(feature.status, 200, "installed & studio plugins can load manifest.ui.style_features sheets");
  assert.match(feature.body, /\.mw-detail\b/);
  assert.equal((await serve(assets, `/assets/molis-work-plugins/${builtinPluginUuid("coding")}.js`)).status, 200, "the client bundle keeps its address");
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
  assert.match(page, new RegExp(String.raw`<link rel="stylesheet" href="\/assets\/molis-work-plugins\/${builtinPluginUuid("coding")}\.css">`), "Coding's rows are drawn with Coding's sheet");
  assertSheetOrder(page, "workbench", builtinPluginUuid("coding"));
  assert.doesNotMatch(renderMolisWorkConditionsSpecimen(parseConditionFrame(new URLSearchParams("part=reply")), { readText, htmlLang }),
    /molis-work-plugins\//, "the reply part draws no plugin row");
});

const SHELF_SETTINGS_CONTRIBUTION = "io.molis.work.native.shelf.settings.v1";

test("RAC-763 Shelf's whole sheet is its own page asset, linked by its frame and by the settings page the shell draws", () => {
  const own = pluginOnDemandStylesheet(SHELF_PLUGIN_ID, packs);
  assert.ok(own?.includes(".shelf-"), "Shelf's rules leave the shared sheet for a sheet of its own");
  assert.equal(pluginSettingsStyleLinks(SHELF_SETTINGS_CONTRIBUTION, packs), link(SHELF_PLUGIN_ID), "the settings page the shell draws links the same sheet");
  assert.equal(pluginSettingsStyleLinks("io.molis.work.native.diff.ui.v1", packs), "", "a page with no sheet of its own adds nothing");
  assert.equal(pluginSettingsStyleLinks("no.such.contribution", packs), "", "so does an unknown page");
  assert.equal(documentOf(renderPluginFrameSurface("<p>x</p>", SHELF_PLUGIN_ID, "Shelf")), `${link(SHELF_PLUGIN_ID)}<p>x</p>`, "the frame links it first");
  // The host's own rules may name a Shelf class (the stage chrome craft draws); the Shelf sheet's rules must not be in either sheet.
  const shelfSheet = own!;
  for (const rule of ["[data-shelf-material-dialog]", "[data-shelf-back]", ".shelf-doc"]) {
    assert.ok(shelfSheet.includes(rule), `Shelf's sheet holds ${rule}`);
    assert.ok(!renderMolisWorkWorkbenchStylesheet().includes(rule), `the workbench sheet no longer carries ${rule}`);
    assert.ok(!renderMolisWorkSettingsStylesheet().includes(rule), `nor does the settings sheet: ${rule}`);
  }
  // The shell-drawn settings page: the plugin sheet follows the settings sheet.
  const view: MolisWorkSettingsView = {
    section: SHELF_PLUGIN_ID, plugin_settings_html: "<p>s</p>", runtimes: [], projects: [],
    web_service: { provider: "unsupported", state: "unsupported", supported: false, owned: false, running: false, label: "", plist_path: "", command: [], stdout_log: "", stderr_log: "", message: "" },
    diagnostics: { home_directory: "/", installation_state: "ready", version: null, release_directory: null, project_count: 0, launchers: [] },
  };
  const page = renderMolisWorkSettings(view);
  assertSheetOrder(page, "settings", SHELF_PLUGIN_ID);
});

test("RAC-765 the diff view's classes belong to the host page, so the Diff plugin brings no sheet", () => {
  const diff = packs.find((pack) => pack.plugin_uuid === builtinPluginUuid("diff"))!;
  assert.equal(diff.stylesheet, undefined, "no stylesheet is registered");
  assert.equal(pluginOnDemandStylesheet(builtinPluginUuid("diff"), packs), null);
  const sheet = renderMolisWorkWorkbenchStylesheet();
  for (const token of ["mw-diff", "mw-diff-sides", "mw-diff-source", "mw-diff-rows", "mw-diff-split", "mw-diff-before", "mw-diff-after", "mw-diff-sign", "mw-diff-fold", "mw-diff-notices"]) {
    assert.match(sheet, new RegExp(`\\.${token}(?![\\w-])`, "u"), token);
  }
  assert.doesNotMatch(sheet, /\.diff \.diff-/u, "the old class names are gone");
  assert.ok(!pluginSurfaceClients(packs).some((client) => client.id === builtinPluginUuid("diff") && client.styles.length), "no frame links a Diff sheet");
});

test("RAC-768 the workbench's settings panel loads a fetched page's plugin sheets before it shows it", async () => {
  const href = `/assets/molis-work-plugins/${SHELF_PLUGIN_ID}.css`;
  const html = `<head><link rel="stylesheet" href="/assets/molis-work-settings.css"><link rel="stylesheet" href="${href}"></head><p>x</p>`;
  const links: { href: string; onload(): void }[] = [];
  const content = { dataset: {} };
  const inserted: unknown[] = [];
  const panel = {
    querySelector: () => null, children: [], addEventListener() {},
    append(node: unknown) { inserted.push(node); },
  };
  const document = {
    documentElement: { dataset: {} }, head: { append(link: typeof links[number]) { links.push(link); } },
    querySelector: (selector: string) => ["[data-directory-panel=settings]", "[data-work-surface=settings]"].includes(selector) ? panel : null,
    createElement: () => ({ dataset: {}, setAttribute() {} }), addEventListener() {}, adoptNode() {},
  };
  const { settingsSheets, createSettingsDirectory } = browserModule("shell/settings-directory", {
    document, CSS: { escape: String }, navigator: { platform: "MacIntel" }, location: { search: "" }, URLSearchParams,
    t: { text: String }, requestAnimationFrame() {}, molisWorkBindSettingsPage() {}, molisWorkRequest: async () => html,
    DOMParser: class {
      parseFromString(source: string) {
        assert.equal(source, html);
        return { querySelector: () => null, body: { classList: { contains: () => false }, children: [content] } };
      }
    },
  });
  assert.deepEqual(Array.from(settingsSheets(html)), [href], "only a plugin's own sheet is brought");
  const directory = createSettingsDirectory({ projectId: "project" });
  const loading = directory.loadSection(SHELF_PLUGIN_ID);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(links.map(link => link.href), [href]);
  assert.equal(inserted.includes(content), false, "the fetched page waits while its stylesheet is loading");
  links[0]!.onload();
  await loading;
  assert.equal(inserted.at(-1), content, "the loaded page is now in the settings panel");
});

const CODING_SETTINGS_CONTRIBUTION = "io.molis.work.native.coding.settings.v1";
// One marker from each place Coding's rules live. [data-coding-method-list] and [data-coding-change-reader] [data-line]
// belong inside Coding's own scoped sheet (coding.css); .tok-keyword names no plugin so it stays in the shared sheet.
const CODING_OWN_MARKER = "[data-coding-method-list]";
const CODING_SHARED_MARKERS = [".tok-keyword"] as const;
const codingSettingsView = (): MolisWorkSettingsView => ({
  section: builtinPluginUuid("coding"), plugin_settings_html: "<p>s</p>", runtimes: [], projects: [],
  web_service: { provider: "unsupported", state: "unsupported", supported: false, owned: false, running: false, label: "", plist_path: "", command: [], stdout_log: "", stderr_log: "", message: "" },
  diagnostics: { home_directory: "/", installation_state: "ready", version: null, release_directory: null, project_count: 0, launchers: [] },
});

const codingSettingsHtml = () => runWithRegisteredText(registeredBuiltinText(codingManifest)!, () => renderCodingSettings({
  settings: { project: { project_id: "sample", name: "Sample", href: "/projects/sample/" }, projects: [], runtimes: [] },
}));

test("RAC-2590 the settings sheet carries none of Coding's styles: its settings page uses the registered .coding-settings rules", () => {
  const coding = packs.find((pack) => pack.plugin_uuid === builtinPluginUuid("coding"))!;
  const settings = renderMolisWorkSettingsStylesheet();
  assert.ok(coding.stylesheet!.length > 50_000, "Coding's sheet is served inside coding.css");
  assert.ok(!settings.includes(coding.stylesheet!.trim()), "none of Coding's sheet is in the settings sheet");
  for (const rule of [CODING_OWN_MARKER, ...CODING_SHARED_MARKERS]) assert.ok(!settings.includes(rule), `the settings sheet does not hold ${rule}`);
  assert.doesNotMatch(settings, /\.coding-settings/u, "RAC-2848: the settings sheet no longer owns its rules");
  assert.match(codingSettingsHtml(), /<section[^>]+coding-settings[^>]*>\s*<style>[\s\S]*?\.coding-settings details/u, "the real registered settings section carries the positive control");
});

test("RAC-2591 Coding's rules reach the pages that use them: its own from coding.css, .tok-* from design-system, and its settings page links coding.css", () => {
  const own = pluginOnDemandStylesheet(builtinPluginUuid("coding"), packs)!;
  const workbench = renderMolisWorkWorkbenchStylesheet();
  const pluginBase = renderMolisWorkPluginBaseStylesheet();
  assert.ok(own.includes(CODING_OWN_MARKER) && !workbench.includes(CODING_OWN_MARKER), "Coding's own rules live in coding.css and not in the workbench sheet");
  for (const rule of CODING_SHARED_MARKERS) {
    assert.ok(workbench.includes(rule) && pluginBase.includes(rule) && !own.includes(rule), `${rule} lives in design-system (shared by workbench and plugin-base)`);
  }
  assert.equal(pluginSettingsStyleLinks(CODING_SETTINGS_CONTRIBUTION, packs), link(builtinPluginUuid("coding")), "the settings page links strictly its own sheet (C-10 isolation)");
  const page = renderMolisWorkSettings(codingSettingsView());
  assertSheetOrder(page, "settings", builtinPluginUuid("coding"));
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
  const goalsSheet = pluginOnDemandStylesheet(builtinPluginUuid("goals"), packs);
  assert.ok(goalsSheet && goalsSheet.includes(".goal-canvas-shell") && goalsSheet.includes(".goal-node-workspace"), "PEQ-08: goals.css holds Goals rules");
  for (const shared of [renderMolisWorkWorkbenchStylesheet(), renderMolisWorkSettingsStylesheet(), renderMolisWorkArrivalStylesheet()]) {
    assert.equal(shared.includes(".goal-canvas-shell"), false, "PEQ-08: shared sheets exclude Goals canvas rules");
    assert.equal(shared.includes(".goal-node-workspace"), false, "PEQ-08: shared sheets exclude Goals workspace rules");
  }
  const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
  const baseView = { project: { project_id: "p1", display_name: "Demo" }, projects: [], route_prefix: "/projects/p1", demo: false };
  const withoutGoals = renderer.renderMolisWorkWeb({ ...baseView, shown_plugins: [builtinPluginUuid("schedule")] }, "tok");
  const withGoals = renderer.renderMolisWorkWeb({ ...baseView, shown_plugins: ["goals", "schedule"].map(builtinPluginUuid) }, "tok");
  assert.doesNotMatch(withoutGoals, new RegExp(String.raw`data-plugin-shell-style="${builtinPluginUuid("goals")}"|molis-work-plugins\/${builtinPluginUuid("goals")}\.css`), "PEQ-08: projects without Goals do not link goals.css");
  assert.doesNotMatch(withGoals, new RegExp(`data-plugin-shell-style="${builtinPluginUuid("goals")}"`), "PEQ-08: shell never links Goals styles directly once Goals runs in srcdoc");
  assert.equal(documentOf(renderPluginFrameSurface("<p>x</p>", builtinPluginUuid("goals"), "Goals")), `${link(builtinPluginUuid("goals"))}<p>x</p>`, "PEQ-08: Goals frame document links goals.css on demand");
});

test("91-0c a plugin that declares the list-stage feature gets rules for every part the SDK list stage and selection bar draw", () => {
  assert.deepEqual(sanitizePluginFrameStyleFeatures(["list-stage"]), ["list-stage"]);
  const sheet = pluginFrameServedStylesheet("feature-list-stage");
  assert.ok(sheet);
  const markup = renderListDetailStage({ label: "list", list: "", detail: "" }) + renderSelectionBar({ count: "1", actions: "", clearLabel: "clear", label: "selection" });
  const parts = new Set([...markup.matchAll(/class="([^"]+)"/gu)].flatMap(match => match[1].split(/\s+/u))
    .filter(name => /^mw-(?:stage-list-detail|selection-bar)/u.test(name)));
  assert.ok(parts.size > 4);
  for (const name of parts) assert.ok(sheet.includes(`.${name} `) || sheet.includes(`.${name}[`), name);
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
  assert.ok(pluginFrameServedStylesheet("feature-composer")?.includes(".mw-composer"), "113-B1: installed & studio plugins fetch individual feature-<name>.css sheets");
  const sharedOnlyPack: BuiltinPluginWorkbenchPack = {
    plugin_uuid: "acme-shared-only",
    contributions: [],
    clientFactory: new URL("./fixtures/future-client.mjs", import.meta.url),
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
});

test("91B-0a plugin frames, the workbench and the catalog each get one pair of dimmed row and action rules by default", async () => {
  const renderer = await import("./workbench-renderer-fixture.js");
  const assets = createLocalWebAssets({ ptyClientFilePath: () => "", renderer });
  // The catalog links the settings sheet and adds the inactive-window feature for its separate window specimen.
  for (const name of ["plugin-base", "workbench", "settings"]) {
    const { status, body } = await serve(assets, `/assets/molis-work-${name}.css`);
    assert.equal(status, 200, name);
    const rules = [...body.matchAll(/(?:^|[{}])([^{}]*\[data-dimmed\][^{}]*)\{([^{}]*)/gu)];
    assert.equal(rules.length, 2, `${name} needs one row rule and one control rule`);
    const row = rules.find(([, selector]) => selector.trim() === "[data-dimmed]");
    const controls = rules.find(([, selector]) => selector.includes(":where([data-dimmed])"));
    assert.ok(row?.[2].includes("var(--muted)") && row[2].includes("var(--faint)"), name);
    assert.ok(controls?.[2].includes("var(--text)"), name);
    const targets = controls[1].split(/[(),\s]+/u);
    for (const tag of ["button", "a", "input", "select"]) assert.ok(targets.includes(tag), `${name} keeps ${tag} readable`);
    for (const [, , declarations] of rules) assert.doesNotMatch(declarations, /opacity|pointer-events/u, name);
    // Decision 63 ①: both the workbench shell and every plugin frame (via plugin-base) step back when the window is not in front,
    // while preserving --amber for "your turn" signals.
    assert.equal(body.includes("[data-window-active="), name === "workbench" || name === "plugin-base", name);
    if (name === "plugin-base") {
      assert.ok(body.includes("--rest-accent") && body.includes("--rest-action"), "plugin-base carries two-stage resting-state desaturation");
    }
  }
  assert.ok(!RESTING_STATE_STYLES.includes("[data-dimmed]"));
  assert.ok(!RESTING_STATE_STYLES.includes("--amber"), "resting-state rules must preserve --amber strength");
});

test("Ruling A4 P1-12 opt-in notices, charts, composition, and resting-state style_features serve identical CSS to external & builtin frames while plugin-base stays <82 KB and free of .mw-catalog*", async () => {
  const optIn = ["notices", "charts", "composition", "resting-state"] as const;
  assert.deepEqual(sanitizePluginFrameStyleFeatures([...optIn, "notices"]), [...optIn]);

  // 1. Base plugin iframe CSS stays free of dev .mw-catalog* rules (as do PRIMITIVE_STYLES / PRIMITIVE_PLUGIN_STYLES) and <82 KB minified when served.
  const baseRaw = renderMolisWorkPluginBaseStylesheet();
  assert.doesNotMatch(baseRaw, /\.mw-catalog/u, "plugin-base must never ship dev .mw-catalog* CSS");
  assert.doesNotMatch(PRIMITIVE_STYLES, /\.mw-catalog/u, "PRIMITIVE_STYLES must not ship dev .mw-catalog* CSS");
  assert.doesNotMatch(PRIMITIVE_PLUGIN_STYLES, /\.mw-catalog/u, "PRIMITIVE_PLUGIN_STYLES must not ship dev .mw-catalog* CSS");

  const assets = createLocalWebAssets({
    ptyClientFilePath: () => "",
    renderer: {
      renderMolisWorkWorkbenchStylesheet,
      renderMolisWorkPluginBaseStylesheet,
      renderMolisWorkSettingsStylesheet,
      renderMolisWorkArrivalStylesheet: () => "",
      renderMolisWorkWorkbenchClientScript: () => "",
    },
  });
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    void Promise.resolve(assets.serveWorkbenchAsset(req, res, pathname)).then(handled => {
      if (!handled) { res.writeHead(404); res.end(); }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  try {
    const servedBaseRes = await fetch(`${origin}/assets/molis-work-plugin-base.css`);
    assert.equal(servedBaseRes.status, 200);
    const servedBase = await servedBaseRes.text();
    // 82 KB since 91B-1: decision 63's scroll seam under a list page's bar is served to every plugin page (about 0.8 KB).
    assert.ok(Buffer.byteLength(servedBase, "utf8") < 82_000, `served minified plugin-base must stay <82 KB (got ${Buffer.byteLength(servedBase, "utf8")} bytes)`);
    assert.doesNotMatch(servedBase, /\.mw-catalog/u, "served plugin-base has zero .mw-catalog* rules");

    // 2. Every new opt-in feature sheet is served at /assets/molis-work-plugins/feature-<name>.css with zero undefined CSS custom properties.
    const baseVars = new Set([...baseRaw.matchAll(/--([a-z0-9-]+)\s*:/gi)].map(match => match[1]!));
    const servedSheets = new Map<string, string>();
    for (const feature of optIn) {
      const res = await fetch(`${origin}/assets/molis-work-plugins/feature-${feature}.css`);
      assert.equal(res.status, 200, `feature-${feature}.css must be served`);
      const css = await res.text();
      assert.ok(css.length > 100, `feature-${feature}.css must be non-empty`);
      servedSheets.set(feature, css);
      const rawSheet = pluginFrameServedStylesheet(`feature-${feature}`)!;
      const stripped = rawSheet.replace(/\/\*[\s\S]*?\*\//g, "");
      const localVars = new Set([...stripped.matchAll(/--([a-z0-9-]+)\s*:/gi)].map(match => match[1]!));
      const missing = [...new Set([...stripped.matchAll(/var\(\s*--([a-z0-9-]+)\s*\)/gi)].map(match => match[1]!).filter(v => !baseVars.has(v) && !localVars.has(v)))];
      assert.deepEqual(missing, [], `feature-${feature}.css references only tokens defined in plugin-base or locally`);
    }

    // 3. Each opt-in feature covers every class/attribute drawn by the corresponding public SDK renderers.
    const noticeMarkup = renderNoticeBell({ label: "Notices", count: 3 })
      + renderNoticeBell({ label: "Quiet", count: 1, level: "gentle" })
      + renderNoticeList({ title: "Inbox", items: renderNotice({ title: "Ping", body: "Ready", meta: "now", unread: true, dimmed: true, actions: "<button>Open</button>" }) });
    for (const cls of new Set([...noticeMarkup.matchAll(/class="([^"]+)"/gu)].flatMap(m => m[1]!.split(/\s+/u)).filter(c => /^mw-notice/u.test(c)))) {
      assert.ok(servedSheets.get("notices")!.includes(`.${cls}`), `feature-notices.css styles .${cls}`);
    }

    const chartMarkup = renderTrendChart({ caption: "Trend", series: [{ name: "A", values: [1, 4], summary: "4" }, { name: "B", values: [2, 3], summary: "3" }], start: "Mon", end: "Tue", reference: { value: 3, label: "Cap" } })
      + renderShareBar({ caption: "Share", total: "10", parts: [{ name: "Docs", value: "6", share: 0.6, shareLabel: "60%" }] })
      + renderFigure({ value: "42", unit: "runs", change: { direction: "up", good: true, label: "+12%" } })
      + renderColumnChart({ caption: "Cols", series: "Now", compare: "Prev", columns: [{ label: "Mon", value: 5, valueLabel: "5", compare: 3, compareLabel: "3", current: true }] })
      + renderSparkline({ values: [1, 3, 2], label: "Spark" })
      + renderHeatGrid({ caption: "Heat", rows: [{ label: "Mon", cells: ([0, 1, 2, 3, 4] as const).map(level => ({ level, label: `Day ${level}` })) }] });
    for (const cls of new Set([...chartMarkup.matchAll(/class="([^"]+)"/gu)].flatMap(m => m[1]!.split(/\s+/u)).filter(c => /^mw-(?:chart|figure|columns|spark|heat|share)/u.test(c)))) {
      assert.ok(servedSheets.get("charts")!.includes(`.${cls}`), `feature-charts.css styles .${cls}`);
    }

    const compositionMarkup = renderPageHead({ title: "Work", count: "3", actions: "<button>New</button>" })
      + renderAgentDot({ working: true })
      + renderRails({ label: "Items", groups: [{ label: "Waiting", tone: "waiting", count: 1, rows: [{ state: "running", name: "Task", fact: "step 1", agent: "working", progress: 0.5, end: "10:00", soon: true }, { state: "answer", name: "Review", lead: { note: "Approve", action: "<button>OK</button>" } }] }] })
      + renderWell({ label: "Prefs", rows: [{ name: "Theme", value: "Auto" }] });
    for (const cls of new Set([...compositionMarkup.matchAll(/class="([^"]+)"/gu)].flatMap(m => m[1]!.split(/\s+/u)).filter(c => /^mw-(?:page-head|agent-dot|rails|lead-row|well)/u.test(c)))) {
      assert.ok(servedSheets.get("composition")!.includes(`.${cls}`), `feature-composition.css styles .${cls}`);
    }

    const restingCss = servedSheets.get("resting-state")!;
    assert.ok(!restingCss.includes("[data-dimmed]"), "the inactive-window feature must not duplicate the base row styles");
    assert.ok(restingCss.includes('[data-window-active="false"]') || restingCss.includes("[data-window-active=false]"),
      "feature-resting-state.css styles inactive windows");

    // 4. External packaged and builtin settings/stage frames receive identical feature stylesheet links.
    const externalUuid = "7a11b22c-3d4e-4f5a-8b6c-7d8e9f0a1b2c";
    const externalDoc = documentOf(renderPluginFrameSurface(
      "<div class=\"mw-notices\"></div>",
      "settings",
      "External",
      false,
      true,
      externalUuid,
      { contribution_id: `${externalUuid}.settings`, surface: "settings", target_slot_id: "workbench.settings" },
      externalUuid,
      undefined,
      false,
      { owner: externalUuid, page: `/plugins/${externalUuid}` },
      undefined,
      { styleFeatures: optIn },
    ));
    const builtinDoc = documentOf(renderPluginFrameSurface(
      "<div class=\"mw-notices\"></div>",
      "settings",
      "Builtin",
      false,
      true,
      builtinPluginUuid("goals"),
      { contribution_id: `${builtinPluginUuid("goals")}.settings`, surface: "settings", target_slot_id: "workbench.settings" },
      builtinPluginUuid("goals"),
      undefined,
      false,
      undefined,
      undefined,
      { styleFeatures: optIn },
    ));
    for (const feature of optIn) {
      const expected = link(`feature-${feature}`);
      assert.ok(externalDoc.includes(expected), `external frame links ${expected}`);
      assert.ok(builtinDoc.includes(expected), `builtin frame links ${expected}`);
    }

    // 5. Production stage srcdoc frame assembly (`frameDocument`) injects the exact same feature CSS links for both external and builtin plugins.
    const { buildSync } = await import("esbuild");
    const { runInNewContext } = await import("node:vm");
    const { fileURLToPath } = await import("node:url");
    const docBundle = buildSync({
      entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/document.ts", import.meta.url))],
      bundle: true, write: false, platform: "browser", format: "iife", globalName: "FrameDoc",
    }).outputFiles[0]!.text;
    const vmCtx: Record<string, unknown> = {
      location: { origin: "http://127.0.0.1:4173" },
      URL,
      document: {
        documentElement: { lang: "zh", dataset: { theme: "light" }, hasAttribute: () => false },
        querySelector: () => null,
      },
    };
    vmCtx.globalThis = vmCtx;
    runInNewContext(docBundle, vmCtx);
    const { frameDocument } = vmCtx.FrameDoc as {
      frameDocument(root: unknown, pack: { id: string; bundle: string; assets: readonly string[]; styleFeatures?: readonly string[] }, challenge: string): string;
    };
    const stageRoot = (html: string) => ({
      dataset: { pluginSlot: "workbench.main" },
      querySelector: (selector: string) => selector.includes("data-plugin-document") ? { textContent: JSON.stringify(html) } : null,
    });
    const noticeDoc = frameDocument(stageRoot(noticeMarkup), { id: externalUuid, bundle: externalUuid, assets: [], styleFeatures: ["notices"] }, "notice");
    assert.ok(noticeDoc.includes(" data-dimmed") && noticeDoc.includes("/assets/molis-work-plugin-base.css"));
    assert.ok(!noticeDoc.includes("/feature-resting-state.css"));
    const extStageDoc = frameDocument(stageRoot('<div class="mw-chart"></div>'), { id: externalUuid, bundle: externalUuid, assets: [], styleFeatures: optIn }, "c1");
    const builtinStageDoc = frameDocument(stageRoot('<div class="mw-chart"></div>'), { id: builtinPluginUuid("goals"), bundle: builtinPluginUuid("goals"), assets: [], styleFeatures: optIn }, "c2");
    for (const feature of optIn) {
      const href = `http://127.0.0.1:4173/assets/molis-work-plugins/feature-${feature}.css`;
      assert.ok(extStageDoc.includes(href), `external stage srcdoc iframe injects ${href}`);
      assert.ok(builtinStageDoc.includes(href), `builtin stage srcdoc iframe injects ${href}`);
    }
    assert.ok(extStageDoc.indexOf("/assets/molis-work-plugin-base.css") < extStageDoc.indexOf("/assets/molis-work-plugins/feature-notices.css"),
      "feature stylesheets load after molis-work-plugin-base.css");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
