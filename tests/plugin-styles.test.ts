import { expandedStylesheet, releasePage } from "./fixtures/release-pages.js";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { renderCodingSettings } from "../plugins/native/coding/dist/browser/settings/document.js";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { frameDocumentFor } from "./fixtures/frame-documents.js";
import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import nodeTest from "node:test";
import { createLocalWebAssets, htmlLang, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { readText, runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { tightenServedCss } from "@molis-ai/molis-work-app-local-host";
import { pluginFrameServedStylesheet, pluginWorkbenchPacks, renderPluginFrameSurface } from "@molis-ai/molis-work-app-workbench";
import { pluginOnDemandStylesheet, pluginSurfaceClients, renderCharacters, renderPlatformFrameSurface, type PlatformFramePack } from "@molis-ai/molis-work-app-workbench/testing";
import { parseConditionFrame, renderMolisWorkConditionsSpecimen } from "@molis-ai/molis-work-app-workbench/board";
import { renderMolisWorkPluginBaseStylesheet, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchStylesheet } from "./workbench-renderer-fixture.js";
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

test("RAC-757 / 113-B1 every framed plugin serves its full stylesheet on demand; zero built-in plugin CSS is injected into workbench or settings sheets", async () => {
  const workbenchSheet = renderMolisWorkWorkbenchStylesheet();
  const settingsSheet = renderMolisWorkSettingsStylesheet();
  let servedTotal = 0;
  for (const { manifest, workbench } of PAGE_REGISTRATIONS) {
    const id = manifest.plugin_uuid;
    const { style, client } = releasePage(id);
    assert.equal(pluginOnDemandStylesheet(id, packs), null);
    assert.equal(Boolean(style), Boolean(workbench.stylesheet), id);
    if (!style) continue;
    assert.ok(client, id);
    assert.equal(expandedStylesheet(style), expandedStylesheet(await tightenServedCss(workbench.stylesheet!)), id);
    for (const sheet of [workbenchSheet, settingsSheet]) {
      assert.equal(sheet.includes(style.trim()), false, id);
      assert.equal(sheet.includes(workbench.stylesheet!.trim()), false, id);
    }
    servedTotal += style.length;
  }
  for (const pack of packs.filter((one) => one.stylesheet)) {
    const id = pack.plugin_uuid;
    assert.ok(pack.platformClient, `${id}: every plugin with a stylesheet has a frame client`);
    const own = pluginOnDemandStylesheet(id, packs);
    assert.equal(own, pack.stylesheet, `${id}: on-demand sheet is the plugin's full stylesheet`);
    assert.equal(workbenchSheet.includes(pack.stylesheet!.trim()), false, `${id}: plugin stylesheet is not injected into molis-work-workbench.css`);
    assert.equal(settingsSheet.includes(pack.stylesheet!.trim()), false, `${id}: plugin stylesheet is not injected into molis-work-settings.css`);
    servedTotal += pack.stylesheet!.length;
  }
  assert.ok(servedTotal > 200_000, `plugins keep their styles in their own frame sheets (${servedTotal} bytes)`);
  assert.equal(pluginOnDemandStylesheet("jelly", packs), null, "a package short name cannot select a plugin stylesheet");
  const jelly = releasePage(builtinPluginUuid("jelly")).style;
  assert.ok(jelly, "Jelly must have its own sheet");
  // A single private selector leaking out is enough. Do not reject shared host stage decorations.
  const selectors = new Set(jelly.match(/\.jelly-[\w-]+|\[data-jelly[^\]]*\]/g));
  assert.ok(selectors.has(".jelly-page") && selectors.has(".jelly-head"), "Jelly's page and heading keep their rules");
  for (const selector of selectors) {
    assert.ok(!workbenchSheet.includes(selector), `workbench includes Jelly's ${selector}`);
    assert.ok(!settingsSheet.includes(selector), `settings includes Jelly's ${selector}`);
  }
});

const frameSheets = (doc: string) => [...doc.matchAll(/<link rel="stylesheet" href="http:\/\/127\.0\.0\.1:4173\/assets\/molis-work-plugins\/([^"]+)\.css">/gu)].map(match => match[1]);
const packagedDocument = (id: string, surface = id) => {
  const page = "/projects/p/plugins/" + id;
  const style = releasePage(id).style ? "http://127.0.0.1:4173" + page + "/client.css?v=digest&k=key" : undefined;
  return frameDocumentFor(renderPluginFrameSurface({ id: surface, title: surface, pluginId: id, installed: { owner: id, page } }), id, [], style);
};
const pluginDocument = (bundle: string, id = bundle, features: readonly string[] = []) =>
  frameDocumentFor(renderPluginFrameSurface({ id, title: id, pluginId: bundle }), bundle, features);

test("RAC-759 C-10 a frame's page links strictly its own plugin stylesheet (never another plugin's), and no plugin lists a sheet that does not exist", () => {
  const clients = pluginSurfaceClients(packs);
  for (const client of clients) {
    const wanted = pluginFrameServedStylesheet(client.id, packs) !== null ? [client.id] : [];
    assert.deepEqual([...client.styles], wanted, `${client.id}: links strictly its own sheet when present`);
  }
  for (const { manifest } of PAGE_REGISTRATIONS) assert.equal(clients.some(client => client.id === manifest.plugin_uuid), false);
  assert.deepEqual([...clients.find((client) => client.id === SHELF_PLUGIN_ID)!.styles], [SHELF_PLUGIN_ID], "Shelf's page loads Shelf's own sheet");
  for (const plugin of ["coding", "feed", "diff"] as const) {
    const id = builtinPluginUuid(plugin);
    const frame = packagedDocument(id);
    assert.deepEqual(frameSheets(frame), []);
    assert.ok(frame.includes("/plugins/" + id + "/client.css?"));
    assert.equal(frame.includes("/plugins/" + builtinPluginUuid("git") + "/client.css"), false);
    assert.ok(!renderPluginFrameSurface({ id, title: plugin }).includes("<link"), "styles are loaded only by the frame");
  }
  assert.equal(packagedDocument(builtinPluginUuid("risk")).includes("/client.css"), false);
  assert.ok(packagedDocument(builtinPluginUuid("coding"), "a-copy").includes("/plugins/" + builtinPluginUuid("coding") + "/client.css?"));
});

test("129-6 ④a C-10 a package's page links its own client.css from the address its page names, after the platform's sheets, and no workbench sheet of its id", () => {
  const id = builtinPluginUuid("coding"), page = `/projects/p1/plugins/${id}`;
  const style = `http://127.0.0.1:4173${page}/client.css?v=abc&k=def`;
  for (const surface of [
    renderPluginFrameSurface({ id, title: id, pluginId: id, installed: { owner: id, page: page + "?frame=workbench" } }),
    renderPluginFrameSurface({ id, title: id, pluginId: id, packaged: true }),
  ]) {
    assert.ok(!surface.includes('"module":true'), "its page code is its package's, not a workbench bundle");
    const doc = frameDocumentFor(surface, id, [], style);
    assert.deepEqual(frameSheets(doc), [], "no sheet of the same id from the workbench's assets");
    const own = doc.indexOf(`<link rel="stylesheet" crossorigin="anonymous" href="${style.replaceAll("&", "&amp;")}">`);
    assert.ok(own > doc.indexOf("/assets/molis-work-plugin-base.css"), "its own sheet, linked as CORS after the platform's");
  }
  const bare = frameDocumentFor(renderPluginFrameSurface({ id, title: id, pluginId: id, packaged: true }), id);
  assert.ok(!bare.includes('crossorigin="anonymous"'), "a package without a stylesheet links none");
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
  assert.equal(coding.status, 404);
  assert.match(releasePage(builtinPluginUuid("coding")).style!, /\.coding-/);
  const shelf = await serve(assets, `/assets/molis-work-plugins/${SHELF_PLUGIN_ID}.css`);
  assert.equal(shelf.status, 200);
  assert.match(shelf.body, /\.shelf-/, "Shelf's rules are served as its own sheet");
  const feed = await serve(assets, `/assets/molis-work-plugins/${builtinPluginUuid("feed")}.css`);
  assert.equal(feed.status, 404);
  assert.match(releasePage(builtinPluginUuid("feed")).style!, /\.feed-workbench\b/);
  for (const none of ["diff", "not-a-plugin", "feature-not-a-feature"]) assert.equal((await serve(assets, `/assets/molis-work-plugins/${none}.css`)).status, 404, `${none} has no sheet of its own`);
  const feature = await serve(assets, "/assets/molis-work-plugins/feature-detail-reading.css");
  assert.equal(feature.status, 200, "installed & studio plugins can load manifest.ui.style_features sheets");
  assert.match(feature.body, /\.mw-detail\b/);
  assert.equal((await serve(assets, `/assets/molis-work-plugins/${builtinPluginUuid("coding")}.js`)).status, 404, "a plugin has no public shell bundle");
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
  const ports = { readText, htmlLang, catalogTextPacks: () => [] };
  const page = renderMolisWorkConditionsSpecimen(options, ports);
  assert.ok(page.includes(CODING_OWN_MARKER));
  assert.ok(page.indexOf(CODING_OWN_MARKER) > page.indexOf("/assets/molis-work-workbench.css"));
  assert.equal(page.includes("/assets/molis-work-plugins/" + builtinPluginUuid("coding") + ".css"), false);
  assert.doesNotMatch(renderMolisWorkConditionsSpecimen(parseConditionFrame(new URLSearchParams("part=reply")), ports),
    /molis-work-plugins\//, "the reply part draws no plugin row");
});


test("RAC-763 Shelf's whole sheet is its own page asset, linked only by its frame", () => {
  const own = pluginOnDemandStylesheet(SHELF_PLUGIN_ID, packs);
  assert.ok(own?.includes(".shelf-"), "Shelf's rules leave the shared sheet for a sheet of its own");
  const shelfFrame = renderPlatformFrameSurface({ id: SHELF_PLUGIN_ID, title: "Shelf" }, "<p>x</p>");
  const shelfDoc = frameDocumentFor(shelfFrame, SHELF_PLUGIN_ID);
  assert.deepEqual(frameSheets(shelfDoc), [SHELF_PLUGIN_ID]);
  assert.ok(shelfDoc.includes("<p>x</p>") && shelfDoc.indexOf(SHELF_PLUGIN_ID + ".css") < shelfDoc.indexOf("<p>x</p>"));
  // The host's own rules may name a Shelf class (the stage chrome craft draws); the Shelf sheet's rules must not be in either sheet.
  const shelfSheet = own!;
  for (const rule of ["[data-shelf-material-dialog]", "[data-shelf-back]", ".shelf-doc"]) {
    assert.ok(shelfSheet.includes(rule), `Shelf's sheet holds ${rule}`);
    assert.ok(!renderMolisWorkWorkbenchStylesheet().includes(rule), `the workbench sheet no longer carries ${rule}`);
    assert.ok(!renderMolisWorkSettingsStylesheet().includes(rule), `nor does the settings sheet: ${rule}`);
  }
});

test("RAC-765 shared comparison rows stay in the host and only Diff's own frame loads its reader controls", () => {
  const own = releasePage(builtinPluginUuid("diff")).style;
  assert.ok(own && own.includes(".diff-picker") && own.includes(".diff-reader"));
  assert.equal(releasePage(builtinPluginUuid("risk")).style, null);
  assert.equal(pluginOnDemandStylesheet(builtinPluginUuid("diff"), packs), null);
  const sheet = renderMolisWorkWorkbenchStylesheet();
  for (const token of ["mw-diff", "mw-diff-sides", "mw-diff-source", "mw-diff-rows", "mw-diff-split", "mw-diff-before", "mw-diff-after", "mw-diff-sign", "mw-diff-fold", "mw-diff-notices"]) {
    assert.match(sheet, new RegExp(`\\.${token}(?![\\w-])`, "u"), token);
  }
  assert.doesNotMatch(sheet, /\.diff \.diff-/u, "the old class names are gone");
  assert.ok(!sheet.includes(".diff-picker") && !sheet.includes(".diff-reader"), "the host does not style Diff's private reader");
  assert.ok(!pluginSurfaceClients(packs).some((client) => client.id === builtinPluginUuid("diff") && client.styles.length), "the workbench never links a Diff asset");
});

// RAC-768 goes through the real settings panel in settings-modules.e2e.test.ts.
// One marker from each place Coding's rules live. [data-coding-method-list] and [data-coding-change-reader] [data-line]
// belong inside Coding's own scoped sheet (coding.css); .tok-keyword names no plugin so it stays in the shared sheet.
const CODING_OWN_MARKER = "[data-coding-method-list]";
const CODING_SHARED_MARKERS = [".tok-keyword"] as const;
const codingSettingsHtml = () => runWithRegisteredText(pluginPackageText(codingManifest)!, () => renderCodingSettings({
  settings: { project: { project_id: "sample", name: "Sample", href: "/projects/sample/" }, projects: [], runtimes: [] },
}));

test("RAC-2590 the settings sheet carries none of Coding's styles: its settings page uses the registered .coding-settings rules", () => {
  const coding = releasePage(builtinPluginUuid("coding"));
  const settings = renderMolisWorkSettingsStylesheet();
  assert.ok(coding.style!.length > 50_000, "Coding's sheet is served inside coding.css");
  assert.ok(!settings.includes(coding.style!.trim()), "none of Coding's sheet is in the settings sheet");
  for (const rule of [CODING_OWN_MARKER, ...CODING_SHARED_MARKERS]) assert.ok(!settings.includes(rule), `the settings sheet does not hold ${rule}`);
  assert.doesNotMatch(settings, /\.coding-settings/u, "RAC-2848: the settings sheet no longer owns its rules");
  assert.match(codingSettingsHtml(), /<section[^>]+coding-settings[^>]*>\s*<style>[\s\S]*?\.coding-settings details/u, "the real registered settings section carries the positive control");
});

test("RAC-2591 Coding's rules reach the pages that use them: its own from coding.css, .tok-* from design-system, and its settings page links coding.css", () => {
  const own = releasePage(builtinPluginUuid("coding")).style!;
  const workbench = renderMolisWorkWorkbenchStylesheet();
  const pluginBase = renderMolisWorkPluginBaseStylesheet();
  assert.ok(own.includes(CODING_OWN_MARKER) && !workbench.includes(CODING_OWN_MARKER), "Coding's own rules live in coding.css and not in the workbench sheet");
  for (const rule of CODING_SHARED_MARKERS) {
    assert.ok(workbench.includes(rule) && pluginBase.includes(rule) && !own.includes(rule), `${rule} lives in design-system (shared by workbench and plugin-base)`);
  }
  const id = builtinPluginUuid("coding");
  const style = "http://127.0.0.1:4173/projects/p/plugins/" + id + "/client.css";
  const frame = frameDocumentFor(renderPluginFrameSurface({
    id, packaged: true, title: "Coding", pluginId: builtinPluginUuid("coding"), settings: { routePrefix: "" },
    mount: { contribution_id: "io.molis.work.native.coding.settings.v1", surface: "settings", target_slot_id: "workbench.settings" },
  }), id, [], style);
  assert.ok(frame.includes(style));
  assert.deepEqual(frameSheets(frame), []);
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
  const goalsSheet = releasePage(builtinPluginUuid("goals")).style;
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
  assert.ok(packagedDocument(builtinPluginUuid("goals")).includes("/plugins/" + builtinPluginUuid("goals") + "/client.css?"),
    "PEQ-08: Goals frame links goals.css on demand");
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
  const sharedOnlyPack: PlatformFramePack = {
    plugin_uuid: "acme-shared-only",
    contributions: [],
    platformClient: "() => {}",
    stylesheet: "@keyframes acme-spin { from { opacity: 0; } to { opacity: 1; } } .pc-acme-note { color: var(--ink); }",
  };
  const sharedOnlyServed = pluginFrameServedStylesheet("acme-shared-only", [sharedOnlyPack]);
  assert.ok(sharedOnlyServed && sharedOnlyServed.includes("@keyframes acme-spin") && sharedOnlyServed.includes(".pc-acme-note"), "102-1: framed plugin whose stylesheet splits entirely into shared rules still receives its own rules inside its opaque frame");
  // Regression guards from independent review + visual-compare + #2218 parity: expanded plugin stage matches full-stage single-record rule with no undefined --immersive-sidebar-width, dark .mw-select preserves chevron sizing/position against generic dark select shorthand, and picker trigger starts with mw- so [class^="mw-"] focus-ring rules match.
  assert.ok(base.includes('.plugin-stage-shell[data-expanded="true"]') && !base.includes("--immersive-sidebar-width"), "102-1: plugin-base expanded stage matches #2218 single-record rule without undefined --immersive-sidebar-width");
  for (const sheet of [base, renderMolisWorkWorkbenchStylesheet()]) {
    assert.match(sheet, /html\[data-resolved-theme="dark"\] \.mw-select \{\s*background-repeat: no-repeat;\s*background-position: right 8px center;\s*background-size: 14px 14px;/, "102-1: dark .mw-select must explicitly restore chevron repeat/position/size");
  }
  assert.match(base, /body\.immersive-workbench \.mw-select-picker__trigger:focus-visible \{[^}]*border-color: var\(--control-ring\)/, "102-1: select-picker focus ring must keep (0,3,1) specificity over plugin field borders");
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
    assert.ok(controls && controls[2].includes("var(--text)"), name);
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

test("Ruling A4 P1-12 opt-in notices, charts, composition, and resting-state style_features serve identical CSS to external & builtin frames while plugin-base stays <94 KB and free of .mw-catalog*", async () => {
  const optIn = ["notices", "charts", "composition", "heading-index", "recurrence-editor", "resting-state"] as const;
  assert.deepEqual(sanitizePluginFrameStyleFeatures([...optIn, "notices"]), [...optIn]);

  // 1. Base plugin iframe CSS stays free of dev .mw-catalog* rules (as do PRIMITIVE_STYLES / PRIMITIVE_PLUGIN_STYLES) and <94 KB minified when served.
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
    // 82 KB since 91B-1: decision 63's scroll seam under a list page's bar is served to every plugin page (about 0.8 KB). 84 KB since 134-5: so are the styles of the tooltip whose client every frame runs (about 0.9 KB). 86 KB since #4380 and #4291: every stage's bar can offer to give up what was just made (about 0.2 KB), and every page keeps its column on the window's axis (about 1.1 KB). 94 KB since 114-2: the list row, the list's bar, the board of columns and the title over a set of rows of the component board are on every plugin page, for pages are made of it unless the person asks otherwise (about 6.3 KB).
    assert.match(servedBase, /\.craft-tip\{position:fixed/, "the tooltip every frame's client draws is styled in it: unstyled, its words make the page longer");
    assert.ok(Buffer.byteLength(servedBase, "utf8") < 94_000, `served minified plugin-base must stay <94 KB (got ${Buffer.byteLength(servedBase, "utf8")} bytes)`);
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

    // A front page's head is every plugin's, so it is in the sheet each frame gets.
    const headMarkup = renderPageHead({ title: "Work", count: "3", search: { label: "Find", attrs: {} }, actions: "<button>New</button>", more: { id: "more", help: true }, views: "<nav></nav>" });
    for (const cls of new Set([...headMarkup.matchAll(/class="([^"]+)"/gu)].flatMap(m => m[1]!.split(/\s+/u)).filter(c => c.startsWith("mw-page-head")))) assert.ok(baseRaw.includes(`.${cls}`), `plugin-base.css styles .${cls}`);

    const compositionMarkup = renderAgentDot({ working: true })
      + renderRails({ label: "Items", groups: [{ label: "Waiting", tone: "waiting", count: 1, rows: [{ state: "running", name: "Task", fact: "step 1", agent: "working", progress: 0.5, end: "10:00", soon: true }, { state: "answer", name: "Review", lead: { note: "Approve", action: "<button>OK</button>" } }] }] })
      + renderWell({ label: "Prefs", rows: [{ name: "Theme", value: "Auto" }] });
    for (const cls of new Set([...compositionMarkup.matchAll(/class="([^"]+)"/gu)].flatMap(m => m[1]!.split(/\s+/u)).filter(c => /^mw-(?:agent-dot|rails|lead-row|well)/u.test(c)))) {
      assert.ok(servedSheets.get("composition")!.includes(`.${cls}`), `feature-composition.css styles .${cls}`);
    }

    const restingCss = servedSheets.get("resting-state")!;
    assert.ok(!restingCss.includes("[data-dimmed]"), "the inactive-window feature must not duplicate the base row styles");
    assert.ok(restingCss.includes('[data-window-active="false"]') || restingCss.includes("[data-window-active=false]"),
      "feature-resting-state.css styles inactive windows");

    // 4. External packaged and builtin settings/stage frames receive identical feature stylesheet links.
    const externalUuid = "7a11b22c-3d4e-4f5a-8b6c-7d8e9f0a1b2c";
    const builtin = builtinPluginUuid("goals");
    for (const pluginId of [externalUuid, builtin]) {
      const frame = renderPluginFrameSurface({
        id: "settings", title: "Settings", pluginId, hidden: false,
        mount: { contribution_id: `${pluginId}.settings`, surface: "settings", target_slot_id: "workbench.settings" },
        installed: { owner: pluginId, page: `/plugins/${pluginId}` },
        settings: { routePrefix: "", styleFeatures: optIn },
      });
      const style = `http://127.0.0.1:4173/plugins/${pluginId}/client.css?v=abc&k=def`;
      const doc = frameDocumentFor(frame, pluginId, [], style);
      assert.deepEqual(frameSheets(doc), optIn.map(name => "feature-" + name));
      const own = doc.indexOf(`href="${style.replaceAll("&", "&amp;")}"`);
      assert.ok(own > doc.indexOf("/feature-resting-state.css"), "the package's own sheet follows all requested platform features");
    }

    // 5. Stage features follow the base and precede the page's own sheet.
    const noticeDoc = pluginDocument(externalUuid, externalUuid, ["notices"]);
    assert.ok(noticeMarkup.includes(" data-dimmed") && noticeDoc.includes("/assets/molis-work-plugin-base.css"));
    assert.ok(!noticeDoc.includes("/feature-resting-state.css"));
    const extStageDoc = pluginDocument(externalUuid, externalUuid, optIn);
    const builtinStageDoc = pluginDocument(builtin, builtin, optIn);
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

test("plugin settings srcdoc iframe overrides --page to var(--paper) only when hosted over the immersive workbench", async () => {
  const { browserModule } = await import("./fixtures/workbench-browser-module.js");
  const makeDoc = (immersive: boolean, slot: string) => {
    const frame = browserModule("plugin-frame/frame-io", {
      location: { origin: "http://127.0.0.1:4173" },
      URL,
      document: {
        documentElement: { lang: "en", dataset: { theme: "dark", resolvedTheme: "dark" }, hasAttribute: () => false },
        body: { classList: { contains: (name: string) => immersive && name === "immersive-workbench" } },
        querySelector: () => null,
      },
    }) as {
      frameDocument: (root: unknown, pack: unknown, challenge: string, appearance: undefined, module: undefined, page: unknown) => string;
    };
    const root = {
      dataset: { pluginSlot: slot },
      querySelector: () => null,
    };
    return frame.frameDocument(root, { id: "settings", bundle: "settings", styleFeatures: [] }, "challenge", undefined, undefined, { styles: [] });
  };

  const workbenchSettings = makeDoc(true, "workbench.settings");
  assert.match(workbenchSettings, /body\{[^}]*--page:var\(--paper\);[^}]*background:transparent/,
    "dark-mode plugin settings iframe over immersive-workbench aligns --page with the workbench --paper ground so .mw-settings-section__rows::after leaves no 1px dark bar");
  assert.match(workbenchSettings, /padding:36px 0 48px;/);

  const standaloneSettings = makeDoc(false, "workbench.settings");
  assert.doesNotMatch(standaloneSettings, /--page:var\(--paper\)/,
    "standalone /settings window keeps its own --page ground");
  assert.match(standaloneSettings, /padding:36px clamp\(24px,4vw,56px\) 48px;/);

  const mainStage = makeDoc(true, "workbench.main");
  assert.doesNotMatch(mainStage, /--page:var\(--paper\)/,
    "non-settings plugin stages keep --page distinct from --paper for dark list-detail surfaces");
});
