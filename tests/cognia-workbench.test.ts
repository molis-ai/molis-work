import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { pageText } from "./fixtures/page-text.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

test("RAC-43: the Cognia library follows project membership", async t => {
  // Cognia is a partition plugin (batch 108): it shows in a project that has it and goes when the project takes it out.
  const f = await serveHomeRuntime(t), project = await f.project("One knowledge stage", [builtinPluginUuid("cognia")]);
  const membership = async (method: "POST" | "DELETE") => {
    const { projects } = await (await f.request("/api/settings/project-plugins")).json() as { projects: Array<{ project_id: string; revision: string }> };
    const expected_revision = projects.find(row => row.project_id === project.project_id)!.revision;
    return f.request(`/api/settings/projects/${project.project_id}/plugins`, { method, body: { plugin_id: builtinPluginUuid("cognia"), expected_revision } });
  };
  const library = () => f.request(`/projects/${project.project_id}/api/plugins/${builtinPluginUuid("cognia")}/library`);
  const first = await library();
  assert.equal(first.status, 200);
  assert.deepEqual((await first.json()).items, []);
  assert.equal((await membership("DELETE")).status, 200);
  const removed = await library();
  assert.equal(removed.status, 403);
  assert.equal((await membership("POST")).status, 200);
  const again = await library();
  assert.equal(again.status, 200);
  assert.deepEqual((await again.json()).items, []);
});

test("Cognia reader restricts external outgoing links to http(s)/mailto and CSS.escapes fold focus selectors", async () => {
  const script = buildSync({
    stdin: {
      resolveDir: join(process.cwd(), "plugins/native/cognia/src/browser"),
      contents: 'export { openMaterial, fold } from "./reading.ts";',
    },
    bundle: true, platform: "browser", format: "iife", globalName: "reading", write: false,
  }).outputFiles[0]!.text;

  const word = pageText("zh", "cognia");
  const queried: string[] = [];
  const cssEscape = (v: string) => v.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
  class El {
    dataset: Record<string, string> = {};
    attrs: Record<string, string> = {};
    hidden = false; innerHTML = ""; textContent = ""; href = ""; scrollTop = 0; focused = false; isConnected = false;
    nodes = new Map<string, El>();
    setAttribute(k: string, v: string) { this.attrs[k] = v; }
    focus() { this.focused = true; }
    contains() { return false; }
    querySelector(sel: string): El {
      queried.push(sel);
      if (!this.nodes.has(sel)) this.nodes.set(sel, new El());
      return this.nodes.get(sel)!;
    }
  }
  const reading = runInNewContext(script + "\nreading", {
    t: Object.assign((key: string) => word(key), { text: word }),
    CSS: { escape: cssEscape },
    AbortController, AbortSignal,
    HTMLElement: El,
    document: { activeElement: null, hasFocus: () => true },
  }) as { openMaterial: (page: Record<string, unknown>, id: string) => Promise<void>; fold: (page: Record<string, unknown>) => void };

  const root = new El();
  const specialId = 'mat"1]';
  const page = {
    root,
    host: { pluginId: "cognia", pluginRoute: (p: string) => p, scope: { signal: new AbortController().signal } },
    opening: undefined as AbortController | undefined,
    cur: null as unknown,
    fixedRevision: undefined as unknown,
    listFocus: null,
    listScroll: 0,
    dialog: { open: false },
    state: { sources: [{ id: "src-1", name: "Notes" }] },
    api: async () => ({
      material: { id: specialId, source_id: "src-1", path: "a.md", title: "Note", role: "material", revision: 1, edited: false, tags: [], body: "Body", frontmatter: "" },
      json_invalid: false, truncated: false, references: [], incoming: [],
      outgoing: [
        { label: "Docs", status: "external", target: "https://example.com/docs" },
        { label: "Mail", status: "external", target: "mailto:hello@example.com" },
        { label: "BadJS", status: "external", target: "javascript:alert(1)" },
        { label: "BadData", status: "external", target: "data:text/html,<script>alert(1)</script>" },
      ],
    }),
  };

  await reading.openMaterial(page, specialId);
  const rendered = root.nodes.get("[data-cognia-reading]")!.innerHTML;
  assert.match(rendered, /<a href="https:\/\/example\.com\/docs" target="_blank" rel="noopener noreferrer">/);
  assert.match(rendered, /<a href="mailto:hello@example\.com" target="_blank" rel="noopener noreferrer">/);
  assert.doesNotMatch(rendered, /href="javascript:/i, "javascript: scheme must not be rendered as an anchor");
  assert.doesNotMatch(rendered, /href="data:/i, "data: scheme must not be rendered as an anchor");
  assert.ok(rendered.includes(word("cognia.link.unsafe")), "unsafe external scheme falls back to unsafe link note");

  queried.length = 0;
  reading.fold(page);
  const expectedSelector = `[data-cognia-id="${cssEscape(specialId)}"]`;
  assert.equal(queried.includes(expectedSelector), true, "fold must escape material id with CSS.escape");
  assert.equal(root.nodes.get("[data-cognia=directory]")?.nodes.get(expectedSelector)?.focused, true, "fold focuses the escaped row element");
});

test("Cognia reader URL-encodes revision query values and localizes assistant surface_title", async () => {
  const script = buildSync({
    stdin: {
      resolveDir: join(process.cwd(), "plugins/native/cognia/src/browser"),
      contents: 'export { readMaterial, publishContext } from "./reading.ts";',
    },
    bundle: true, platform: "browser", format: "iife", globalName: "reading", write: false,
  }).outputFiles[0]!.text;

  const baseWord = pageText("zh", "cognia");
  const word = (key: string) => key === "cognia.directory.name" ? "Localized Cognia Surface" : baseWord(key);
  const reading = runInNewContext(script + "\nreading", {
    t: Object.assign((key: string) => word(key), { text: word }),
  }) as {
    readMaterial: (page: Record<string, unknown>, id: string, revision?: string | number) => Promise<unknown>;
    publishContext: (page: Record<string, unknown>) => void;
  };

  const paths: string[] = [];
  const attrs: Record<string, string> = {};
  const page = {
    root: { setAttribute(k: string, v: string) { attrs[k] = v; } },
    host: { pluginId: "cognia-id" },
    cur: null,
    api: async (path: string) => { paths.push(path); return {}; },
  };

  await reading.readMaterial(page, "mat/1", "2&injected=1#frag");
  await reading.readMaterial(page, "mat-2", 7);
  await reading.readMaterial(page, "mat-3");
  assert.deepEqual(paths, [
    "/materials/mat%2F1?revision=2%26injected%3D1%23frag",
    "/materials/mat-2?revision=7",
    "/materials/mat-3",
  ]);

  reading.publishContext(page);
  const context = JSON.parse(attrs["data-assistant-context"] ?? "{}") as { plugin_id?: string; surface_title?: string };
  assert.deepEqual(context, { plugin_id: "cognia-id", surface_title: "Localized Cognia Surface" });
});
