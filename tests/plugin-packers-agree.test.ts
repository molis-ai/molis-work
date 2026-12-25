import "./fixtures/host-provisions-source.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageManifest } from "./fixtures/code-package.js";
import { bundlePluginProject } from "@molis-ai/molis-work-plugin-cli";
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

test("the SDK's rich text and visible text load nothing an author has not installed", async () => {
  const dist = fileURLToPath(new URL("../packages/plugin-sdk/dist/", import.meta.url));
  const seen = new Set<string>(), outside = new Set<string>();
  const follow = async (file: string): Promise<void> => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const name of loaded(await readFile(file, "utf8"))) {
      if (name!.startsWith(".")) await follow(join(file, "..", name!));
      else if (!name!.startsWith("@molis-ai/molis-work-contracts")) outside.add(name!);
    }
  };
  for (const entry of ["rich-text.js", "visible-text.js", "browser/rich-text.js"]) await follow(join(dist, entry));
  assert.deepEqual([...outside], []);
});
