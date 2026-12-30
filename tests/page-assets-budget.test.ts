import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// SLIM-02: page-asset budget gate enforces explicit caps without historical merge-base ratchets.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { PLUGIN_FRAME_STYLE_FEATURES } from "@molis-ai/molis-work-contracts/platform/ui";
import { PLATFORM_SURFACE_CLIENT_PATHS } from "@molis-ai/molis-work-ui-host/platform-client-paths";
import { HOST_FRAMED_SURFACES, pluginFrameServedStylesheet, pluginWorkbenchPacks } from "@molis-ai/molis-work-app-workbench";
import { assetBudgetProblems, parsePageAssetBudgets, routeTotals } from "../scripts/gates/page-assets-policy.mjs";
import { buildBaseline, command, cachedMeasurement, readBudgets, reportMatches, trustedRun } from "../scripts/gates/page-assets-baseline.mjs";
const script = fileURLToPath(new URL("../scripts/gates/page-assets.mjs", import.meta.url));
const measurer = fileURLToPath(new URL("../scripts/gates/page-assets-measure.mjs", import.meta.url));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const work = mkdtempSync(path.join(tmpdir(), "molis-page-assets-"));
after(() => rmSync(work, { recursive: true, force: true }));
const put = (file: string, text: string, dir: string) => { mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); writeFileSync(path.join(dir, file), text); };
const read = (file: string, dir: string) => readFileSync(path.join(dir, file), "utf8");
const gitAt = (dir: string, ...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=gates", "-c", "user.email=gates@example.invalid", ...args], { cwd: dir, encoding: "utf8", stdio: "pipe" });
const run = (dir: string, ...args: string[]) => {
  const result = spawnSync(process.execPath, [script, "--root", dir, ...args], { encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
};
const BASE = {
  "/assets/a.css": 1000,
  "/assets/b.js": 2000,
  "/desktop/pty-client.js": 500,
  "/assets/molis-work-plugins/alpha.js": 800,
  "/assets/font.woff2": 3000,
};
const sampleBudgets = (overrides: Record<string, unknown> = {}) => ({
  routes: {
    shell: { maxBytes: 4000, assets: ["/assets/a.css", "/assets/b.js"] },
    pluginFrame: { maxBytes: 1000, assets: ["/desktop/pty-client.js"] },
    pluginPacks: { maxBytes: 1200, prefixes: ["/assets/molis-work-plugins/"] },
    fonts: { maxBytes: 4000, suffixes: [".woff2"] },
  },
  maxSingleAssetBytes: 2500,
  maxPluginAssetBytes: 1000,
  firstScreen: {
    "arrival-empty": { cold: 10_000, warm: 5_000 },
    chooser: { cold: 10_000, warm: 5_000 },
    "workbench-default": { cold: 10_000, warm: 5_000 },
    "workbench-all-plugins": { cold: 10_000, warm: 5_000 },
  },
  ...overrides,
});
const installed = "5e20f0a3-18e4-472d-bdea-d804c0e6c437";
// A preinstalled package the fixture build lists, with its page files (129-6 ④a): measured from its folder, not asked of the host.
const PACKAGE = "7a1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b", DIGEST = "d".repeat(64);
type FakePackage = { uuid: string; files: Record<string, string | undefined> };
const SOURCE_ROUTES = (routes: string[]) => `${routes.map(route => `if (pathname === "${route}") { /* */ }`).join("\n")}\nconst packs = /^\\/assets\\/molis-work-plugins\\/([a-z0-9.-]+)\\.(js|css)$/;\n`;
const fakeHost = (root: string, { routes, packs, packages = [] as FakePackage[], unserved = [] as string[], withPty = false }: { routes: string[]; packs: Array<{ plugin_uuid: string; platformClient?: string }>; packages?: FakePackage[]; unserved?: string[]; withPty?: boolean }) => {
  put("package.json", '{ "type": "module" }\n', root);
  put("apps/local-host/src/web-assets.ts", SOURCE_ROUTES(routes), root);
  put("apps/local-host/dist/web-assets.js", `import { readFileSync } from "node:fs";
const unserved = ${JSON.stringify(unserved)};
export function createLocalWebAssets(ports) {
  const bodies = {
    "/assets/molis-work-workbench.css": () => ports.renderer.renderMolisWorkWorkbenchStylesheet(),
    "/assets/molis-work-workbench.js": () => ports.renderer.renderMolisWorkWorkbenchClientScript(),
    "/assets/molis-work-arrival.css": () => ports.renderer.renderMolisWorkArrivalStylesheet(),
    "/assets/molis-work-settings.css": () => ports.renderer.renderMolisWorkSettingsStylesheet(),
    "/assets/font.woff2": () => readFileSync(new URL("../../../font.woff2", import.meta.url)),
  };
  return {
    ${withPty ? `servePtyClient(request, response) {
      if (request.method !== "GET") return false;
      response.writeHead(200, {});
      response.end(readFileSync(ports.ptyClientFilePath()));
      return true;
    },` : ""}
    serveWorkbenchAsset(request, response, pathname) {
      if (request.method !== "GET" || unserved.includes(pathname)) return false;
      const pack = pathname.match(/^\\/assets\\/molis-work-plugins\\/([a-z0-9.-]+)\\.js$/);
      const body = pack ? "pack:" + pack[1] + ":" + readFileSync(new URL("../../../pack-" + pack[1] + ".txt", import.meta.url), "utf8") : bodies[pathname]?.();
      if (body === undefined) return false;
      response.writeHead(200, {});
      response.end(body);
      return true;
    },
  };
}
`, root);
  put("apps/workbench/dist/page-assets.js", `import { readFileSync } from "node:fs";
const text = name => readFileSync(new URL("../../../" + name, import.meta.url), "utf8");
export const renderMolisWorkWorkbenchStylesheet = () => text("workbench.css");
export const renderMolisWorkPluginBaseStylesheet = () => text("workbench.css");
export const renderMolisWorkWorkbenchClientScript = () => text("workbench.js");
export const renderMolisWorkArrivalStylesheet = () => text("arrival.css");
export const renderMolisWorkSettingsStylesheet = () => text("settings.css");
`, root);
  put("packages/contracts/dist/platform/ui.js", "export const PLUGIN_FRAME_STYLE_FEATURES = [];", root);
  put("apps/workbench/dist/host-surfaces.js", `export const HOST_FRAMED_SURFACES = ${JSON.stringify(packs)};\n`, root);
  put("apps/workbench/dist/plugin-workbench.js", "export const pluginWorkbenchPacks = surfaces => surfaces;\nexport const pluginFrameServedStylesheet = () => null;\n", root);
  put("apps/local-host/dist/preinstalled-plugins/preinstalled.json", JSON.stringify({ plugins: packages.map(({ uuid }) => ({ plugin_uuid: uuid, package_digest: DIGEST })) }), root);
  for (const { uuid, files } of packages) for (const [file, text] of Object.entries(files)) if (text !== undefined) put(`apps/local-host/dist/preinstalled-plugins/${uuid}/${DIGEST}/${file}`, text, root);
  for (const [name, text] of Object.entries({ "workbench.css": "a".repeat(100), "workbench.js": "b".repeat(200), "arrival.css": "c".repeat(300), "settings.css": "d".repeat(400) })) put(name, text, root);
  writeFileSync(path.join(root, "font.woff2"), Buffer.alloc(77, 1));
  if (withPty) put("dist/web/pty-client.js", "p".repeat(55), root);
};
const FAKE_ROUTES = ["/assets/molis-work-workbench.css", "/assets/molis-work-workbench.js", "/assets/molis-work-arrival.css", "/assets/molis-work-settings.css", "/assets/font.woff2"];
const FAKE_PACKS = [{ plugin_uuid: "desk", platformClient: "() => {}" }, { plugin_uuid: "plain" }];
// A package with a page script and a sheet (UTF-8: 3 characters, 9 bytes), and one with neither.
const FAKE_PACKAGES = [{ uuid: PACKAGE, files: { "client.mjs": "中中中", "client.css": "a{b:c}", "index.mjs": "x" } }, { uuid: installed, files: { "index.mjs": "x" } }];
const freshHost = (name: string, host: Parameters<typeof fakeHost>[1]) => {
  const root = path.join(work, name);
  mkdirSync(root);
  fakeHost(root, host);
  put("pack-desk.txt", "host", root);
  return root;
};

test("Batch 100-2 route budgets permit normal growth inside ceilings and reject route overruns, single-asset caps and unclassified routes", () => {
  const budgets = sampleBudgets();
  assert.deepEqual(assetBudgetProblems(BASE, budgets), []);
  // Small growth inside the route ceiling passes with zero allowance files.
  assert.deepEqual(assetBudgetProblems({ ...BASE, "/assets/b.js": 2400 }, budgets), []);
  // Route total overrun fails.
  assert.match(assetBudgetProblems({ ...BASE, "/assets/a.css": 2100, "/assets/b.js": 2100 }, budgets).join("\n"), /route "shell" total 4200 B exceeds budget 4000 B/);
  // /desktop/pty-client.js overrun fails pluginFrame route budget.
  assert.match(assetBudgetProblems({ ...BASE, "/desktop/pty-client.js": 1001 }, budgets).join("\n"), /route "pluginFrame" total 1001 B exceeds budget 1000 B/);
  // Single non-font asset cap fails (fonts are excluded from single-asset JS/CSS cap).
  assert.match(assetBudgetProblems({ ...BASE, "/assets/b.js": 2600 }, budgets).join("\n"), /\/assets\/b\.js \(2600 B\) exceeds maxSingleAssetBytes \(2500 B\)/);
  // Single plugin pack cap fails.
  assert.match(assetBudgetProblems({ ...BASE, "/assets/molis-work-plugins/alpha.js": 1100 }, budgets).join("\n"), /alpha\.js \(1100 B\) exceeds maxPluginAssetBytes \(1000 B\)/);
  // Unclassified route cannot escape budgeting.
  assert.match(assetBudgetProblems({ ...BASE, "/assets/unlisted.js": 50 }, budgets).join("\n"), /\/assets\/unlisted\.js: unbudgeted asset route/);
});

test("Batch 100-2 a deferred character page and packaged clients share one cap even with space left in the frame", () => {
  const budgets = sampleBudgets();
  const character = PLATFORM_SURFACE_CLIENT_PATHS.characters;
  const routes = { ...budgets.routes, pluginPacks: { ...budgets.routes.pluginPacks, assets: [character] } };
  const atLimit = { ...BASE, [character]: 400 };
  // 800 B of packaged script and 400 B of deferred script fit together. Moving a single byte
  // from the frame keeps the overall payload unchanged but crosses the plugin route's cap.
  assert.deepEqual(assetBudgetProblems(atLimit, { ...budgets, routes }), []);
  const shifted = { ...atLimit, [character]: 401, "/desktop/pty-client.js": 499 };
  const errors = assetBudgetProblems(shifted, { ...budgets, routes });
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /route "pluginPacks" total 1201 B exceeds budget 1200 B/);
});

test("Batch 100-2 fonts share a route ceiling even when the plugin payload shrinks", () => {
  const budgets = sampleBudgets();
  // The first font alone is larger than the script cap. Both fonts count towards the font route.
  const atLimit = { ...BASE, "/assets/italic.woff2": 1000 };
  assert.deepEqual(assetBudgetProblems(atLimit, budgets), []);
  const shifted = { ...atLimit, "/assets/italic.woff2": 1001, "/assets/molis-work-plugins/alpha.js": 799 };
  const errors = assetBudgetProblems(shifted, budgets);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /route "fonts" total 4001 B exceeds budget 4000 B/);
});

test("Batch 100-2 budget schema validation rejects malformed page-asset-budgets.json and checks budgets on the working tree without ratchet locking", () => {
  for (const invalid of ["{", "[]", JSON.stringify({ ...sampleBudgets(), extra: 1 }), JSON.stringify(sampleBudgets({ maxSingleAssetBytes: 0 })), JSON.stringify(sampleBudgets({ routes: { bad: { maxBytes: 100 } } }))]) {
    assert.throws(() => parsePageAssetBudgets(invalid), /invalid|unknown|positive|must declare|expected/);
  }
  const base = sampleBudgets();
  const tightened = sampleBudgets({ maxSingleAssetBytes: 2400 });
  assert.deepEqual(assetBudgetProblems(BASE, tightened), []);

  const root = path.join(work, "ratchet"); mkdirSync(root);
  gitAt(root, "init", "-q", "-b", "main");
  put("tooling/gates/page-asset-budgets.json", JSON.stringify(base, null, 2) + "\n", root);
  gitAt(root, "add", "."); gitAt(root, "commit", "-qm", "base");
  gitAt(root, "checkout", "-qb", "adjust");
  // Decision 70: no merge-base ratchet lock — adjusting ceilings in page-asset-budgets.json passes when measured bytes fit.
  put("tooling/gates/page-asset-budgets.json", JSON.stringify({ ...base, maxPluginAssetBytes: 1200 }, null, 2) + "\n", root);
  gitAt(root, "add", "."); gitAt(root, "commit", "-qm", "adjust");
  const sizesFile = path.join(work, "ratchet-sizes.json");
  writeFileSync(sizesFile, JSON.stringify(BASE));
  const adjusted = run(root, "--base", "main", "--sizes", sizesFile);
  assert.equal(adjusted.code, 0, adjusted.out);

  // Tightening also passes cleanly; fixture sizes cannot produce a CI artifact.
  put("tooling/gates/page-asset-budgets.json", JSON.stringify(tightened, null, 2) + "\n", root);
  gitAt(root, "add", "."); gitAt(root, "commit", "-qm", "tighten");
  const ok = run(root, "--base", "main", "--sizes", sizesFile);
  assert.equal(ok.code, 0, ok.out);
  assert.equal(run(root, "--base", "main", "--sizes", sizesFile, "--output", path.join(work, "not-an-artifact.json")).code, 2);
});

test("CCR-05 artifact requires exact commit, collector and successful trusted workflow", async () => {
  const sha = "a".repeat(40), key = "collector", report = { sha, key, measured: BASE, misses: [] };
  assert.equal(reportMatches(report, sha, key), true);
  for (const changed of [{ ...report, sha: "b" }, { ...report, key: "old" }, { ...report, measured: {} }, { ...report, misses: ["/assets/x"] }]) assert.equal(reportMatches(changed, sha, key), false);
  const valid = { head_sha: sha, path: ".github/workflows/ci.yml", conclusion: "success", event: "merge_group" };
  assert.equal(trustedRun(valid, sha), true);
  for (const invalid of [{ ...valid, event: "pull_request" }, { ...valid, conclusion: "failure" }, { ...valid, head_sha: "b" }, { ...valid, event: "push", head_branch: "feature" }]) assert.equal(trustedRun(invalid, sha), false);
  let requests = 0;
  assert.equal(await cachedMeasurement({ sha, key, repo: "example/repo", token: "fixture", signal: undefined, fetch: (async () => { requests++; return { ok: true, json: async () => ({ workflow_runs: [{ ...valid, event: "pull_request" }] }) }; }) as unknown as typeof fetch }), null);
  assert.equal(requests, 1, "PR artifacts never fetched");
  assert.equal(await cachedMeasurement({ sha, key, repo: "example/repo", token: "fixture", signal: undefined, fetch: async () => { throw new Error("offline"); } }), null);
});

test("CCR-07 base checkout is removed after build failure and cancellation", async () => {
  const root = path.join(work, "cleanup"); mkdirSync(root); gitAt(root, "init", "-q", "-b", "main");
  put("README.md", "fixture", root); gitAt(root, "add", "."); gitAt(root, "commit", "-qm", "base");
  let checkout = "";
  await assert.rejects(buildBaseline(root, "HEAD", undefined, (async (_name: string, _args: string[], options?: { cwd?: string }) => { checkout = options!.cwd!; throw new Error("install failed"); }) as Parameters<typeof buildBaseline>[3]), /install failed/);
  assert.equal(existsSync(checkout), false);
  const abort = new AbortController();
  await assert.rejects(buildBaseline(root, "HEAD", abort.signal, (async (_name: string, _args: string[], options?: { cwd?: string; signal?: AbortSignal }) => {
    checkout = options!.cwd!;
    const timer = setTimeout(() => abort.abort(), 100);
    try { await command(process.execPath, ["-e", "setInterval(() => {}, 1000)"], options as Parameters<typeof command>[2]); } finally { clearTimeout(timer); }
  }) as Parameters<typeof buildBaseline>[3]), /cancelled/);
  assert.equal(existsSync(checkout), false);
  assert.equal(gitAt(root, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);
});

test("CCR-06 measurement uses the actual Host bytes including UTF-8 plugin packs and /desktop/pty-client.js", () => {
  const root = freshHost("host", { routes: FAKE_ROUTES, packs: FAKE_PACKS, packages: FAKE_PACKAGES, withPty: true });
  const result = run(root, "--report", "--json"); assert.equal(result.code, 0, result.out);
  assert.deepEqual(JSON.parse(result.out).measured, {
    "/assets/font.woff2": 77,
    "/assets/molis-work-arrival.css": 300,
    [`/assets/molis-work-plugins/${PACKAGE}.js`]: 9,
    [`/assets/molis-work-plugins/${PACKAGE}.css`]: 6,
    "/assets/molis-work-plugins/desk.js": 14,
    "/assets/molis-work-settings.css": 400,
    "/assets/molis-work-workbench.css": 100,
    "/assets/molis-work-workbench.js": 200,
    "/desktop/pty-client.js": 55,
  });
  put("apps/local-host/src/web-assets.ts", SOURCE_ROUTES(FAKE_ROUTES).replace('"/assets/font.woff2"', '"/ass" + "ets/font.woff2"'), root);
  const probe = path.join(work, "probe.json"); writeFileSync(probe, JSON.stringify(["/assets/font.woff2"]));
  const measured = JSON.parse(execFileSync(process.execPath, [measurer, root, probe], { encoding: "utf8" }));
  assert.deepEqual(measured.misses, ["/assets/font.woff2"]);
  assert.equal(measured.measured["/assets/font.woff2"], 77);
});

test("CCR-06 route discovery refuses unreadable spellings, missing routes and broken builds", () => {
  const root = freshHost("refusals", { routes: FAKE_ROUTES, packs: FAKE_PACKS, packages: FAKE_PACKAGES });
  const source = read("apps/local-host/src/web-assets.ts", root);
  for (const extra of ['const a = "/assets/" + name;', 'if (pathname === FONT) {}', 'if (FONT === pathname) {}', String.raw`const route = /\/assets\/other/;`, 'const a = `/assets/${id}.js`;']) {
    put("apps/local-host/src/web-assets.ts", source + "\n" + extra, root);
    assert.equal(run(root, "--report").code, 2, extra);
  }
  put("apps/local-host/src/web-assets.ts", source.replace('"/assets/font.woff2"', "'/assets/font.woff2'"), root);
  assert.equal(run(root, "--report").code, 0);
  put("apps/local-host/src/web-assets.ts", SOURCE_ROUTES([...FAKE_ROUTES, "/assets/missing.js"]), root);
  assert.match(run(root, "--report").out, /does not serve/);
  put("apps/local-host/src/web-assets.ts", source, root); rmSync(path.join(root, "apps/workbench/dist"), { recursive: true });
  assert.match(run(root, "--report").out, /is missing.*build the workspace/);
});

test("CCR-06 actual repository build measures all served workbench, plugin and /desktop paths (RAC-44/55/60, PG-070)", () => {
  const result = run(repoRoot, "--report", "--json"); assert.equal(result.code, 0, result.out);
  const report = JSON.parse(result.out); assert.deepEqual(report.discoveryMisses, []);
  for (const asset of ["/assets/molis-work-workbench.css", "/assets/molis-work-plugin-base.css", "/assets/molis-work-workbench.js", "/assets/molis-work-arrival.css", "/assets/molis-work-settings.css", `/assets/molis-work-plugins/${builtinPluginUuid("pages")}.js`, "/desktop/pty-client.js"]) assert.ok(report.measured[asset] > 0, asset);
  // 82 KB since 91B-1: decision 63's scroll seam under a list page's bar is served to every plugin page (about 0.8 KB). 84 KB since 134-5: so are the styles of the tooltip whose client every frame runs (about 0.9 KB). 86 KB since #4380 and #4291: every stage's bar can offer to give up what was just made (about 0.2 KB), and every page keeps its column on the window's axis (about 1.1 KB). 94 KB since 114-2: the list row, the list's bar, the board of columns and the title over a set of rows of the component board are on every plugin page, for pages are made of it unless the person asks otherwise (about 6.3 KB).
  assert.ok(report.measured["/assets/molis-work-plugin-base.css"] < 94_000, `102-1: plugin base stylesheet must stay <94 KB minified (got ${report.measured["/assets/molis-work-plugin-base.css"]} B)`);
  assert.ok(report.measured["/assets/molis-work-plugin-frame.js"] > 0);
  // These are loaded after the page opens. Account for them on the same surfaces as their peers.
  const budgets = readBudgets(repoRoot);
  for (const [route, paths] of [["workbench", ["/assets/molis-work-setup-save.js"]], ["pluginPacks", Object.values(PLATFORM_SURFACE_CLIENT_PATHS)]] as const) {
    for (const asset of paths) {
      const bytes = report.measured[asset];
      assert.ok(bytes > 0, asset);
      const { totals } = routeTotals({ [asset]: bytes }, budgets);
      assert.deepEqual(Object.entries(totals).filter(([, size]) => size !== 0), [[route, bytes]], asset);
    }
  }
  const probe = path.join(work, "installed.json");
  // An installation's page script and sheet are its package's, at their keyed addresses (`/plugins/<id>/client.mjs`, `client.css`): neither is a shared asset.
  writeFileSync(probe, JSON.stringify([`/assets/molis-work-plugins/${installed}.js`, `/assets/molis-work-plugins/${installed}.css`]));
  const actual = JSON.parse(execFileSync(process.execPath, [measurer, repoRoot, probe], { encoding: "utf8" }));
  assert.deepEqual(actual.misses, [], "a shared script or sheet must not be served for an installation");
  assert.deepEqual(actual.measured, report.measured);
  const features = PLUGIN_FRAME_STYLE_FEATURES.map(feature => `/assets/molis-work-plugins/feature-${feature}.css`);
  for (const asset of features) assert.ok(report.measured[asset] > 0, asset);
  // Each preinstalled package's page files, as the build unpacked them (129-6 ④a), beside the platform's framed surfaces.
  const list = path.join(repoRoot, "apps/local-host/dist/preinstalled-plugins");
  const packageFiles = (JSON.parse(readFileSync(path.join(list, "preinstalled.json"), "utf8")) as { plugins: Array<{ plugin_uuid: string; package_digest: string }> }).plugins
    .flatMap(({ plugin_uuid, package_digest }) => [["client.mjs", ".js"], ["client.css", ".css"]]
      .filter(([file]) => existsSync(path.join(list, plugin_uuid, package_digest, file!))).map(([, suffix]) => `/assets/molis-work-plugins/${plugin_uuid}${suffix}`));
  assert.ok(packageFiles.some(asset => asset.endsWith(".css")), "a preinstalled package ships its page's stylesheet");
  const platform = pluginWorkbenchPacks(HOST_FRAMED_SURFACES);
  const bundles = [...new Set([
    ...Object.values(PLATFORM_SURFACE_CLIENT_PATHS), ...features, ...packageFiles,
    ...platform.filter(pack => pack.platformClient).map(pack => `/assets/molis-work-plugins/${pack.plugin_uuid}.js`),
    ...platform.filter(pack => pluginFrameServedStylesheet(pack.plugin_uuid)).map(pack => `/assets/molis-work-plugins/${pack.plugin_uuid}.css`),
  ])].sort();
  assert.ok(bundles.length > 0); assert.deepEqual(Object.keys(report.measured).filter(asset => asset.startsWith("/assets/molis-work-plugins/") || asset.startsWith("/assets/platform/")).sort(), bundles);
});

test("CCR-05 valid CI artifact reuses bytes; expired and corrupt artifacts fall back", async () => {
  const sha = "a".repeat(40), key = "collector", directory = path.join(work, "artifact"); mkdirSync(directory);
  const report = { sha, key, measured: BASE, misses: [] }, file = path.join(directory, "measurement.json"), archive = path.join(directory, "valid.zip");
  writeFileSync(file, JSON.stringify(report)); execFileSync("zip", ["-q", "-j", archive, file]);
  const data = readFileSync(archive);
  const valid = { id: 1, head_sha: sha, path: ".github/workflows/ci.yml", conclusion: "success", event: "merge_group" };
  const fetcher = (expired = false, corrupt = false): typeof fetch => (async (url: string | URL | Request) => {
    const href = String(url);
    if (href.includes("/workflows/")) return { ok: true, json: async () => ({ workflow_runs: [valid] }) };
    if (href.endsWith("/zip")) return { ok: true, arrayBuffer: async () => corrupt ? Buffer.from("not a zip") : data };
    return { ok: true, json: async () => ({ artifacts: [{ id: 2, name: `page-assets-${sha}-${key}`, expired, size_in_bytes: data.length }] }) };
  }) as unknown as typeof fetch;
  const args = { sha, key, repo: "example/repo", token: "fixture", signal: undefined };
  assert.deepEqual(await cachedMeasurement({ ...args, fetch: fetcher() }), report);
  assert.equal(await cachedMeasurement({ ...args, fetch: fetcher(true) }), null);
  assert.equal(await cachedMeasurement({ ...args, fetch: fetcher(false, true) }), null);
});

test("CCR-05/07 successful cold baseline measures the built checkout and removes it", async () => {
  const root = freshHost("base-success", { routes: FAKE_ROUTES, packs: FAKE_PACKS, packages: FAKE_PACKAGES });
  gitAt(root, "init", "-q", "-b", "main"); gitAt(root, "add", "."); gitAt(root, "commit", "-qm", "base");
  const calls: string[][] = []; let checkout = "";
  const base = await buildBaseline(root, "HEAD", undefined, (async (name: string, args: string[], options?: { cwd?: string }) => {
    checkout = options!.cwd!; calls.push([name, ...args]);
    if (args[0] === "workspace:build") writeFileSync(path.join(checkout, "workbench.css"), "x".repeat(91));
  }) as Parameters<typeof buildBaseline>[3]);
  assert.equal(base.measured["/assets/molis-work-workbench.css"], 91, "measured the cold checkout's produced bytes, not the candidate");
  assert.equal(read("workbench.css", root).length, 100);
  assert.deepEqual(calls.map(call => call.slice(0, 2)), [["pnpm", "install"], ["pnpm", "workspace:build"]]);
  assert.equal(existsSync(checkout), false);
});
