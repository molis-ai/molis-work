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

function pageModule<T>(contents: string, globals: Record<string, unknown> = {}): T {
  const script = buildSync({
    stdin: { resolveDir: join(process.cwd(), "plugins/native/cognia/src/browser"), contents },
    bundle: true, platform: "browser", format: "iife", globalName: "cogniaPart", write: false,
  }).outputFiles[0]!.text;
  const word = pageText("zh", "cognia");
  return runInNewContext(script + "\ncogniaPart", { t: Object.assign((key: string, values?: never) => word(key, values), { text: word }), ...globals }) as T;
}

test("a material's links lead only to http(s), mailto and the library; anything else is text that says why", () => {
  const { renderLink, renderMarkdown } = pageModule<typeof import("../plugins/native/cognia/src/browser/markdown.js")>('export { renderLink, renderMarkdown } from "./markdown.ts";');
  const word = pageText("zh", "cognia");
  const link = (target: string, status: "external" | "resolved" | "missing" | "ambiguous" | "unsafe" = "external", material_id?: string) => ({ label: target, target, status, ...(material_id ? { material_id } : {}) });
  assert.match(renderLink(link("https://example.com/docs"), "Docs"), /^<a class="cognia-link" href="https:\/\/example\.com\/docs" target="_blank" rel="noopener noreferrer">Docs<\/a>$/);
  assert.match(renderLink(link("mailto:hello@example.com"), "Mail"), /^<a class="cognia-link" href="mailto:hello@example\.com" target="_blank" rel="noopener noreferrer">/);
  for (const target of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", " JavaScript:alert(1)", "file:///etc/passwd"]) {
    const drawn = renderLink(link(target), "Bad");
    assert.doesNotMatch(drawn, /href|<button/i, target);
    assert.ok(drawn.includes(word("cognia.link.unsafe")), "an unsafe scheme says so");
    assert.equal(renderMarkdown(`[Bad](${target.trim().replace(/\s/gu, "")})`, [link(target.trim().replace(/\s/gu, ""))]).includes("href"), false, "the text draws it by the same rule");
  }
  assert.ok(renderLink(link("gone", "missing"), "Gone").includes(word("cognia.link.missing")));
  assert.ok(renderLink(link("twice", "ambiguous"), "Twice").includes(word("cognia.link.ambiguous")));
  assert.match(renderLink(link("note", "resolved", 'mat"1]'), "<b>Note</b>"), /data-id="mat&quot;1\]">&lt;b&gt;Note&lt;\/b&gt;<\/button>$/);
});

test("a citation is a number that opens the version it names and stays with its words; one without a source stays as written", () => {
  const { renderMarkdown } = pageModule<typeof import("../plugins/native/cognia/src/browser/markdown.js")>('export { renderMarkdown } from "./markdown.ts";');
  const references = [{ label: "S1", material_id: "m1", revision: 3, title: "消防 <规范>", path: "a.md", body: "" }];
  const drawn = renderMarkdown("至少 1.4 米 [S1]。\n\n没有来源 [S2]\n\n1. 一\n2. 二", [], references);
  assert.match(drawn, /1\.4 米\u2060<button [^>]*data-cognia-action="reference" data-cite="1" data-id="m1" data-revision="3" title="消防 &lt;规范&gt;"[^>]*>1<\/button>。/);
  assert.ok(drawn.includes("没有来源 [S2]"));
  assert.ok(drawn.includes('<ol start="1"><li>一</li><li>二</li></ol>'));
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

test("P2-7b: Cognia selection bar Escape and clear button clear picks and restore focus to the first picked row", () => {
  class FakeEl extends EventTarget {
    hidden = false;
    disabled = false;
    title = "";
    textContent = "";
    innerHTML = "";
    isConnected = true;
    focused = 0;
    dataset: Record<string, string> = {};
    private attrs = new Map<string, string>();
    private children: FakeEl[] = [];
    parent: FakeEl | null = null;
    constructor(readonly kind: string, readonly selectors: readonly string[] = []) { super(); }
    append(...kids: FakeEl[]) {
      for (const kid of kids) { kid.parent = this; this.children.push(kid); }
    }
    focus() { this.focused += 1; }
    matches(selector: string) {
      return selector.split(",").some(part => this.selectors.includes(part.trim()));
    }
    closest(selector: string): FakeEl | null {
      for (let cur: FakeEl | null = this; cur; cur = cur.parent) {
        if (cur.matches(selector)) return cur;
      }
      return null;
    }
    contains(node: FakeEl | null): boolean {
      for (let cur = node; cur; cur = cur.parent) if (cur === this) return true;
      return false;
    }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attrs.set(name, String(value)); }
    toggleAttribute(name: string, force?: boolean) {
      const next = force === undefined ? !this.attrs.has(name) : force;
      if (next) this.attrs.set(name, ""); else this.attrs.delete(name);
      return next;
    }
    querySelector(selector: string): FakeEl | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }
    querySelectorAll(selector: string): FakeEl[] {
      const found: FakeEl[] = [];
      const walk = (list: FakeEl[]) => {
        for (const kid of list) {
          if (kid.matches(selector)) found.push(kid);
          walk(kid.children);
        }
      };
      walk(this.children);
      return found;
    }
  }

  const list = pageModule<{
    bindRows: (page: Record<string, unknown>, open: (id: string) => void) => void;
  }>('export { bindRows } from "./list.ts";', { Element: FakeEl, navigator: { platform: "MacIntel" } });

  const root = new FakeEl("root");
  const directory = new FakeEl("directory", ["[data-cognia=directory]"]);
  const rowsEl = new FakeEl("rows", ["[data-cognia-rows]", '[role="listbox"]']);
  const bar = new FakeEl("bar", ["[data-selection-bar]"]);
  bar.hidden = true;
  const countEl = new FakeEl("count", ["[data-selection-count]"]);
  const synthBtn = new FakeEl("synth", ["[data-cognia-action=synthesize]"]);
  const clearBtn = new FakeEl("clear", ["[data-selection-clear]"]);
  bar.append(countEl, synthBtn, clearBtn);

  const row1 = new FakeEl("row1", ['[role="option"]']);
  row1.dataset.cogniaId = "m1";
  const row2 = new FakeEl("row2", ['[role="option"]']);
  row2.dataset.cogniaId = "m2";
  rowsEl.append(row1, row2);
  root.append(directory, rowsEl, bar);

  const scopeController = new AbortController();
  const page = {
    root,
    host: { scope: { signal: scopeController.signal } },
    picks: new Set<string>(),
    paintPicks: () => {},
    state: {
      materials: [
        { id: "m1", role: "document" },
        { id: "m2", role: "document" },
      ],
    },
  };

  list.bindRows(page, () => {});

  // 1. Escape inside [data-selection-bar] clears selection and returns focus to the first picked row.
  page.picks.add("m2");
  page.paintPicks();
  assert.equal(bar.hidden, false);
  const esc = Object.assign(new Event("keydown", { cancelable: true }), {
    key: "Escape", isComposing: false, keyCode: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
  });
  Object.defineProperty(esc, "target", { value: clearBtn });
  bar.dispatchEvent(esc);
  assert.equal(esc.defaultPrevented, true, "Escape in selection bar is handled by bindListboxSelection");
  assert.equal(page.picks.size, 0);
  assert.equal(bar.hidden, true);
  assert.equal(row2.focused, 1, "Escape returns focus to the first previously picked row");

  // 2. Clicking [data-selection-clear] inside [data-selection-bar] clears selection and restores focus to row1.
  page.picks.add("m1");
  page.paintPicks();
  assert.equal(bar.hidden, false);
  const click = Object.assign(new Event("click", { cancelable: true }), { button: 0 });
  Object.defineProperty(click, "target", { value: clearBtn });
  bar.dispatchEvent(click);
  assert.equal(click.defaultPrevented, true, "clear button click is handled by bindListboxSelection");
  assert.equal(page.picks.size, 0);
  assert.equal(bar.hidden, true);
  assert.equal(row1.focused, 1, "clear button returns focus to the first previously picked row");
  scopeController.abort();
});
