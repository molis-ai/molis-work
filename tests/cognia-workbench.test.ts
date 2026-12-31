import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { DraftStore } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { materialFileRules, materialFormats } from "@molis-ai/molis-work-contracts/services/materials";
import { COGNIA_LIMITS, fileType, ignoredPath } from "../plugins/native/cognia/src/types.js";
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

test("the folder picker reads only files the host accepts, at the same byte limits", () => {
  const root = join(process.cwd(), "plugins/native/cognia");
  const script = buildSync({
    stdin: { resolveDir: root, contents: 'export { skipReason } from "./src/browser/importing.ts";' },
    inject: [join(root, "dist/picker.mjs")], bundle: true, platform: "browser", format: "iife", globalName: "picker", write: false,
  }).outputFiles[0]!.text;
  const skip = runInNewContext(script + "\npicker.skipReason", { t: pageText("zh", "cognia") }) as (path: string, size: number, total: number) => string;
  for (const ext of [...materialFormats.flatMap(item => item.extensions), ".unknown", ""]) {
    const path = "notes/report.v1" + ext.toUpperCase();
    const type = fileType(path);
    assert.equal(skip(path, type?.limit ?? 1, 0), type ? "" : "unsupported", path);
    if (type) assert.equal(skip(path, type.limit + 1, 0), "too_large", path);
  }
  for (const name of [...materialFileRules.directories.flatMap(group => group.names), ".private", "public", "Cache"]) {
    const path = "notes/" + name + "/file.md";
    assert.equal(skip(path, 1, 0), ignoredPath(path) ? "hidden" : "", path);
  }
  assert.equal(skip("file.md", 1, COGNIA_LIMITS.batch_bytes), "too_large");
});

function pageModule<T>(contents: string, globals: Record<string, unknown> = {}): T {
  const script = buildSync({
    stdin: { resolveDir: join(process.cwd(), "plugins/native/cognia/src/browser"), contents },
    bundle: true, platform: "browser", format: "iife", globalName: "cogniaPart", write: false,
  }).outputFiles[0]!.text;
  const word = pageText("zh", "cognia");
  return runInNewContext(script + "\ncogniaPart", { t: Object.assign((key: string, values?: never) => word(key, values), { text: word }), ...globals }) as T;
}

/** The reader's text, drawn by the renderer the Host uses for the same words (`plugin-sdk-rich-text` holds the page's copy equal to it). */
async function reader() {
  const word = pageText("zh", "cognia");
  (globalThis as { t?: unknown }).t ??= Object.assign((key: string, values?: never) => word(key, values), { text: word });
  return import("../plugins/native/cognia/src/browser/markdown.js");
}

test("a material's links lead only to http(s), mailto and the library; anything else is text that says why", async () => {
  const { renderLink, renderMarkdown } = await reader();
  const word = pageText("zh", "cognia");
  const link = (target: string, status: "external" | "resolved" | "missing" | "ambiguous" | "unsafe" = "external", material_id?: string) => ({ label: target, target, status, ...(material_id ? { material_id } : {}) });
  assert.match(renderLink(link("https://example.com/docs"), "Docs"), /^<a class="cognia-link" href="https:\/\/example\.com\/docs" target="_blank" rel="noopener noreferrer">Docs<\/a>$/);
  assert.match(renderLink(link("http://example.com/path?a=1#b"), "Http"), /^<a class="cognia-link" href="http:\/\/example\.com\/path\?a=1#b" target="_blank" rel="noopener noreferrer">Http<\/a>$/);
  assert.match(renderLink(link("mailto:hello@example.com"), "Mail"), /^<a class="cognia-link" href="mailto:hello@example\.com" target="_blank" rel="noopener noreferrer">/);
  assert.match(renderLink(link("mailto:hello@example.com?subject=Hi%20there"), "Subject"), /^<a class="cognia-link" href="mailto:hello@example\.com\?subject=Hi%20there" target="_blank" rel="noopener noreferrer">Subject<\/a>$/);
  assert.match(renderMarkdown("[Docs](https://example.com/docs) and [Mail](mailto:hello@example.com)"), /<a class="cognia-link" href="https:\/\/example\.com\/docs"[^>]*>Docs<\/a> and <a class="cognia-link" href="mailto:hello@example\.com"[^>]*>Mail<\/a>/);
  for (const target of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    " JavaScript:alert(1)",
    "file:///etc/passwd",
    "http:foo",
    "http:/foo",
    "https://",
    "https://a.com\nbar",
    "https://a.com\tbar",
    "mailto:",
    "mailto:hello world@example.com",
    "mailto:hello@example.com\ncc=evil",
  ]) {
    const drawn = renderLink(link(target), "Bad");
    assert.match(drawn, /^<span class="cognia-lost"[^>]*>Bad<\/span>$/, target);
    assert.doesNotMatch(drawn, /href|<button/i, target);
    assert.ok(drawn.includes(word("cognia.link.unsafe")), "an unsafe scheme says so");
    const encoded = target.trim().replace(/\s/gu, (ch) => encodeURIComponent(ch));
    const mdWithOutgoing = renderMarkdown(`[Bad](${encoded})`, [link(target)]);
    assert.doesNotMatch(mdWithOutgoing, /href/i, `markdown with outgoing rejects ${JSON.stringify(target)}`);
    assert.match(mdWithOutgoing, /<span class="cognia-lost"[^>]*>Bad<\/span>/, `markdown with outgoing renders .cognia-lost for ${JSON.stringify(target)}`);
    const mdWithoutOutgoing = renderMarkdown(`[Bad](${encoded})`);
    assert.doesNotMatch(mdWithoutOutgoing, /href/i, `markdown without outgoing rejects ${JSON.stringify(target)}`);
  }
  assert.ok(renderLink(link("gone", "missing"), "Gone").includes(word("cognia.link.missing")));
  assert.ok(renderLink(link("twice", "ambiguous"), "Twice").includes(word("cognia.link.ambiguous")));
  assert.match(renderLink(link("note", "resolved", 'mat"1]'), "<b>Note</b>"), /data-id="mat&quot;1\]">&lt;b&gt;Note&lt;\/b&gt;<\/button>$/);
});

test("a citation is a number that opens the version it names and stays with its words; one without a source stays as written", async () => {
  const { renderMarkdown } = await reader();
  const references = [{ label: "S1", material_id: "m1", revision: 3, title: "消防 <规范>", path: "a.md", body: "" }];
  const drawn = renderMarkdown("至少 1.4 米 [S1]。\n\n没有来源 [S2]\n\n1. 一\n2. 二", [], references);
  assert.match(drawn, /1\.4 米\u2060<button [^>]*data-cognia-action="reference" data-cite="1" data-id="m1" data-revision="3" title="消防 &lt;规范&gt;"[^>]*>1<\/button>。/);
  assert.ok(drawn.includes("没有来源 [S2]"));
  assert.match(drawn, /<ol>\s*<li>一<\/li>\s*<li>二<\/li>\s*<\/ol>/);
  assert.ok(renderMarkdown("`[S1]` 写成代码", [], references).includes("<code>[S1]</code>"), "in code it is code");
  assert.match(renderMarkdown("宽 1.4 米 [S1]。\n\n[S1]: 数据来自规范", [], references), /data-cite="1"[\s\S]*data-cite="1"[^>]*>1<\/button>: 数据来自规范/, "a list of sources under the answer stays, and its marks still open them");
  assert.match(renderMarkdown("[见 [S1]](图.md)", [{ target: "图.md", label: "图", status: "resolved", material_id: "m2" }], references), /^<p><button [^>]*data-id="m2">见 \[S1\]<\/button><\/p>$/, "a link holds no second control");
});

test("a material reads as every text on the platform does: tables, nested lists, emphasis, wiki links in place, and nothing it says is lost", async () => {
  const { renderMarkdown } = await reader();
  const outgoing = [{ target: "规划/秋季", label: "秋季", status: "resolved" as const, material_id: "m2" }, { target: "旧稿.md", label: "旧稿", status: "missing" as const }];
  const drawn = renderMarkdown("# 场地\n\n| 项 | 值 |\n|---|---|\n| 人数 | *120* |\n\n- 门\n  - 东门\n\n见 [[规划/秋季|秋季安排]]、[旧稿](旧稿.md) 和 https://example.com/a ，联系 <负责人>。", outgoing);
  assert.match(drawn, /^<h3>场地<\/h3>/, "a text's first level stands under the page's title");
  assert.match(drawn, /<td><em>120<\/em><\/td>/);
  assert.match(drawn, /<li>门\s*<ul>\s*<li>东门<\/li>/);
  assert.match(drawn, /<button [^>]*data-cognia-action="link" data-id="m2">秋季安排<\/button>/);
  assert.match(drawn, /<span class="cognia-lost"[^>]*>旧稿<\/span>/);
  assert.match(drawn, /<a class="cognia-link" href="https:\/\/example\.com\/a"/);
  assert.ok(drawn.includes("联系 &lt;负责人&gt;。"));
});

test("opening model settings without a question leaves the other window's question alone", async () => {
  const { goForModel } = pageModule<{ goForModel(page: object): Promise<void> }>(
    'export { goForModel } from "./asks.ts";', { navigator: { platform: "" }, URLSearchParams, window: {} });
  const search = { value: "" }, synthesis = { hidden: false };
  const saved = new Map<string, string>();
  const drafts = new DraftStore({
    async read(key) { return saved.get(key) ?? null; },
    async write(key, value) { if (value === null) saved.delete(key); else saved.set(key, value); },
    async compareAndSwap(key, expected, value) {
      if ((saved.get(key) ?? null) !== expected) return false;
      await this.write(key, value);
      return true;
    },
  });
  await drafts.read("question");
  saved.set("question", JSON.stringify("Which sources mention the launch?"));
  const page = {
    drafts, seq: 0, loaded: true, modelReady: false, picks: new Set(), state: { materials: [], rechecks: [] },
    root: { querySelector: (s: string) => s === "[data-cognia-search]" ? search : s === "[data-cognia-synthesis]" ? synthesis : { value: "" } },
    host: { returns: { go: async (_: unknown, carry: unknown) => ({ carry, status: "ready" }) }, scope: { alive: true } },
    api: async () => ({ items: [], domains: [], sources: [], drafts: [], next_cursor: null }), listSettled() {},
  };
  await goForModel(page);
  assert.equal(page.modelReady, true);
  assert.equal(synthesis.hidden, true);
  assert.equal(search.value, "");
  assert.equal(saved.get("question"), JSON.stringify("Which sources mention the launch?"));
});

test("Cognia reader URL-encodes revision query values and localizes assistant surface_title", async () => {
  const baseWord = pageText("zh", "cognia");
  const word = (key: string) => key === "cognia.directory.name" ? "Localized Cognia Surface" : baseWord(key);
  const reading = pageModule<{
    readMaterial: (page: Record<string, unknown>, id: string, revision?: string | number) => Promise<unknown>;
    publishContext: (page: Record<string, unknown>) => void;
  }>('export { readMaterial, publishContext } from "./reading.ts";', { t: Object.assign((key: string) => word(key), { text: word }) });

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

test("124-6 what changed in a source shows only the changed lines, with the changed words set apart, and nothing it says is run as markup", () => {
  const word = pageText("zh", "cognia");
  const { renderChange } = pageModule<{ renderChange: (before: string, after: string) => string }>('export { renderChange } from "./recheck.ts";', { t: Object.assign((key: string) => word(key), { text: word }) });
  const html = renderChange("# 场地\n\n露台能坐 120 人。\n南门进。\n旧的一行", "# 场地\n\n露台能坐 100 人。\n南门进。\n<b>新</b>\n再一行");
  assert.match(html, /<b>原内容<\/b><del>露台能坐 <mark>120<\/mark> 人。<\/del>/u);
  assert.match(html, /<b>现内容<\/b><ins>露台能坐 <mark>100<\/mark> 人。<\/ins>/u);
  assert.doesNotMatch(html, /南门进|# 场地/u);
  assert.match(html, /<b>新增<\/b><ins>再一行<\/ins>/u);
  assert.match(html, /&lt;b&gt;新&lt;\/b&gt;/u);
  assert.match(renderChange("一\n二", "一\r\n二"), /仅空格或换行有变化，文字内容未改变。/u);
});
