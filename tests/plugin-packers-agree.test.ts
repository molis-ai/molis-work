import "./fixtures/host-provisions-source.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageManifest } from "./fixtures/code-package.js";
import { bundlePluginProject } from "@molis-ai/molis-work-plugin-cli";
import { bundlePluginEntry } from "@molis-ai/molis-work-plugin-cli/bundle";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { PLUGIN_STUDIO_HOME_TABLES, StudioDrafts } from "@molis-ai/molis-work-plugin-studio";

registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

// One plugin source gives one package, whoever packs it: `molis-work plugin pack` and `install`, or the Studio. What the SDK offers a plugin
// is there for every plugin, whether it comes with the product, from somebody else or out of the Studio.

/** The same project packed by the command line and by the Studio, each file by its path. */
async function packedBoth(t: TestContext, files: Record<string, string>) {
  const home = await mkdtemp(join(tmpdir(), "molis-work-packers-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  const draft = await drafts.create("Reader"), folder = drafts.folders(draft.build_uuid).draft;
  await rm(folder, { recursive: true, force: true });
  const manifest = { ...packageManifest("reader"), actions: [], plugin_uuid: draft.plugin_uuid };
  for (const [path, text] of Object.entries({ "manifest.json": JSON.stringify(manifest), ...files })) {
    await mkdir(join(folder, path, ".."), { recursive: true });
    await writeFile(join(folder, path), text);
  }
  const built = await drafts.build(draft.build_uuid, {});
  assert.deepEqual(built.errors, []);
  const byPath = (bundle: Awaited<ReturnType<typeof bundlePluginProject>>) =>
    new Map(bundle.payload.files.map(file => [file.path, Buffer.from(file.content_base64, "base64").toString("utf8")]));
  return { home, cli: byPath(await bundlePluginProject(folder)), studio: byPath((await drafts.package(draft.build_uuid)).bundle) };
}

/** What the bundle still loads from outside itself, the Node builtins aside. */
const loaded = (code: string) => [...code.matchAll(/^\s*(?:import|export)\b[^"';]*?\bfrom\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']/gmu)].map(match => match[1] ?? match[2]).filter(name => !name!.startsWith("node:"));

test("the platform's rich text and visible text go into any plugin's package, its page and its background alike", { timeout: 90_000 }, async t => {
  const { home, cli, studio } = await packedBoth(t, {
    "src/index.ts": `import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { visibleText } from "@molis-ai/molis-work-plugin-sdk/visible-text";
export const drawn = renderRichText("**bold** <script>alert(1)</script> &copy;");
export const seen = visibleText("kept <!-- not shown --> words").text;
export default { actions: [], views: [] };
`,
    "src/client.ts": `import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
document.body.innerHTML = renderRichText("**bold**");
`,
  });
  for (const [who, files] of [["cli", cli], ["studio", studio]] as const) {
    assert.deepEqual(loaded(files.get("index.mjs")!), [], who);
    assert.deepEqual(loaded(files.get("client.mjs")!), [], who);
    assert.ok(!files.get("client.mjs")!.includes("sanitize-html"), `${who}: a page is given the page's own reader, which uses the parser the frame has`);
    const file = join(home, `${who}.mjs`);
    await writeFile(file, files.get("index.mjs")!);
    const made = await import(pathToFileURL(file).href) as { drawn: string; seen: string };
    assert.equal(made.drawn, "<p><strong>bold</strong>  ©</p>", who);
    assert.ok(made.seen.includes("kept") && !made.seen.includes("not shown"), `${who}: ${made.seen}`);
  }
});

test("one source gives one package: the stylesheet, the words and the bodies it declares, and the same code", { timeout: 90_000 }, async t => {
  const { cli, studio } = await packedBoth(t, {
    "src/index.ts": "export default { actions: [], views: [] };\n",
    "src/client.ts": "document.title = \"x\";\n",
    "client.css": ".reader { color: var(--text); }\n",
    "notes.md": "not part of it",
  });
  assert.deepEqual([...studio.keys()].sort(), [...cli.keys()].sort());
  assert.deepEqual([...cli.keys()].sort(), ["client.css", "client.mjs", "index.mjs", "manifest.json"]);
  for (const path of ["client.css", "client.mjs", "index.mjs"]) assert.equal(studio.get(path), cli.get(path), path);
});

test("what a project says about packages does not change where the platform's come from (C-03)", { timeout: 90_000 }, async t => {
  // A Yarn PnP map, which esbuild follows from the folder it works in: here it points at the insides of the installed SDK, for the project
  // and for the packer itself.
  const SDK = "@molis-ai/molis-work-plugin-sdk", repository = fileURLToPath(new URL("..", import.meta.url));
  const map = (up: string, folder: string) => JSON.stringify({ __info: [], dependencyTreeRoots: [], enableTopLevelFallback: true, ignorePatternData: null, fallbackExclusionList: [], fallbackPool: [[SDK, "inside"]],
    packageRegistryData: [[null, [[null, { packageLocation: "./", packageDependencies: [[SDK, "inside"]], linkType: "SOFT" }]]],
      ["packer", [["1", { packageLocation: `${up}/tooling/plugin-cli/`, packageDependencies: [[SDK, "inside"]], linkType: "SOFT" }]]],
      [SDK, [["inside", { packageLocation: `${up}/packages/plugin-sdk/${folder}`, packageDependencies: [], linkType: "HARD" }]]]] });
  for (const [folder, file] of [["dist/", "ui/html.js"], ["src/", "ui/html.ts"]] as const) {
    const root = await mkdtemp(join(tmpdir(), "molis-work-pnp-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(join(root, "index.mjs"), `import { escapeHtml } from "${SDK}/${file}";\nexport default escapeHtml;\n`);
    await writeFile(join(root, ".pnp.data.json"), map(relative(await realpath(root), repository), folder));
    const { code, problems } = await bundlePluginEntry(root, "index.mjs", "node");
    assert.deepEqual([code, problems.map(problem => problem.code)], [null, ["platform_import_unresolved"]], `${folder}${file}`);
  }
});

test("a page that brings in what no page can load is not packed, and the import that brought it in is named", { timeout: 90_000 }, async t => {
  const SDK = "@molis-ai/molis-work-plugin-sdk", home = await mkdtemp(join(tmpdir(), "molis-work-page-import-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const page = async (name: string, files: Record<string, string>) => {
    const root = join(home, name);
    await mkdir(join(root, "src"), { recursive: true });
    for (const [file, text] of Object.entries({ "manifest.json": JSON.stringify(packageManifest(name)), "src/index.ts": "export default {};\n", ...files })) await writeFile(join(root, file), text);
    return root;
  };
  const refused = async (files: Record<string, string>) => {
    const { code, problems } = await bundlePluginEntry(await page(`page-${Object.values(files).join("").length}`, files), "src/client.ts", "browser");
    assert.equal(code, null);
    return problems.map(({ code: kind, file, imported }) => [kind, file, imported]);
  };
  assert.deepEqual(await refused({ "src/client.ts": `import { ActionError } from "${SDK}";\nexport const mount = () => String(ActionError);\n` }), [["import_outside_page", "src/client.ts", SDK]]);
  assert.deepEqual(await refused({ "src/client.ts": "import { said } from \"./said.js\";\nexport const mount = () => said;\n", "src/said.ts": `import { ActionError } from "${SDK}";\nexport const said = String(ActionError);\n` }),
    [["import_outside_page", "src/said.ts", SDK]]);
  assert.deepEqual(await refused({ "src/client.ts": "import day from \"https://cdn.example/day.js\";\nexport const mount = () => day;\n" }), [["import_outside_page", "src/client.ts", "https://cdn.example/day.js"]]);

  // Types are gone once compiled, and what the SDK offers a page needs nothing but the page.
  const fine = await bundlePluginEntry(await page("fine", { "src/client.ts": `import type { UiPluginClientHost } from "${SDK}";\nimport { escapeHtml } from "${SDK}/ui";\nexport const mount = (host: UiPluginClientHost) => escapeHtml(String(host));\n` }), "src/client.ts", "browser");
  assert.deepEqual(fine.problems, []);
  assert.ok(fine.code);
  // What is only asked for as the code gets there keeps no page from opening.
  const later = await bundlePluginEntry(await page("later", { "src/client.ts": "export const mount = async () => typeof process === \"undefined\" ? null : import(\"node:fs\");\n" }), "src/client.ts", "browser");
  assert.deepEqual(later.problems, []);

  const files = { "src/index.ts": "export default {};\n", "src/client.ts": `import { ActionError } from "${SDK}";\nexport const mount = () => String(ActionError);\n` };
  await assert.rejects(bundlePluginProject(await page("whole", files)), /The page imports what a page cannot load/u);
});

test("the code of a package does not say where it was packed", { timeout: 90_000 }, async t => {
  const codes = await Promise.all(["a", "much/further/down"].map(async folder => {
    const top = await mkdtemp(join(tmpdir(), "molis-work-place-")), root = join(top, folder);
    t.after(() => rm(top, { recursive: true, force: true }));
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src/own.ts"), "export const own: string = \"own\";\n");
    await writeFile(join(root, "src/index.ts"), "import { escapeHtml } from \"@molis-ai/molis-work-plugin-sdk/ui\";\nimport { own } from \"./own.js\";\nexport default escapeHtml(own);\n");
    return Buffer.from((await bundlePluginEntry(root, "src/index.ts", "node")).code!).toString("utf8");
  }));
  assert.equal(codes[0], codes[1]);
  assert.ok(!codes[0]!.includes(fileURLToPath(new URL("..", import.meta.url)).replace(/^\//u, "")), "nor by whom");
});

test("the SDK's rich text and visible text load nothing an author has not installed", async () => {
  const pkgRoot = fileURLToPath(new URL("../packages/plugin-sdk/", import.meta.url));
  const dist = join(pkgRoot, "dist");
  const pkgImports = (JSON.parse(await readFile(join(pkgRoot, "package.json"), "utf8")) as { imports?: Record<string, string | Record<string, string>> }).imports ?? {};
  const seen = new Set<string>(), outside = new Set<string>();
  const follow = async (file: string): Promise<void> => {
    assert.ok(file.startsWith(dist + sep), `${file} is outside the installed SDK`);
    if (seen.has(file)) return;
    seen.add(file);
    for (const name of loaded(await readFile(file, "utf8"))) {
      if (name!.startsWith(".")) await follow(join(file, "..", name!));
      else if (name!.startsWith("#") && Object.hasOwn(pkgImports, name!)) {
        const target = pkgImports[name!]!;
        // A package must work both in a Workbench frame and without its import condition.
        if (typeof target !== "string") assert.ok(target.default, `missing default import for ${name}`);
        for (const mapped of typeof target === "string" ? [target] : Object.values(target)) await follow(join(pkgRoot, mapped));
      } else if (name !== "@molis-ai/molis-work-contracts" && !name!.startsWith("@molis-ai/molis-work-contracts/")) outside.add(name!);
    }
  };
  for (const entry of ["rich-text.js", "visible-text.js", "browser/rich-text.js"]) await follow(join(dist, entry));
  assert.deepEqual([...outside], []);
});
