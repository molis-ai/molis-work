import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";

// Jelly's and Todo's "another writer changed this" notes, and Workflows' list rows, are repainted on every keystroke or reread.
// The page writes markup back in its own form, so comparing the renderer's string with `innerHTML` never matched and every repaint
// replaced the nodes. A repaint with nothing new must keep the very nodes; a changed one must replace them.
test("setHtmlIfChanged keeps the nodes when a repaint brings nothing new", { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "set-html-if-changed-"));
  let browser: ChromeHarness | undefined;
  t.after(async () => { try { await browser?.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  const executable = locateTestChrome(); if (!executable) { t.skip("Chrome is unavailable"); return; }
  browser = await ChromeHarness.start(directory, { executable });
  const page = await browser.page();
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: 'import { setHtmlIfChanged } from "@molis-ai/molis-work-plugin-sdk/browser"; import { renderNote } from "@molis-ai/molis-work-plugin-sdk/ui";'
    + ' import { markRecordText } from "@molis-ai/molis-work-plugin-sdk/open-record"; globalThis.probe = { setHtmlIfChanged, renderNote, markRecordText };' }, bundle: true, write: false, format: "iife", platform: "browser", minify: true });
  await page.evaluate(bundle.outputFiles[0]!.text);
  const ranges = await page.evaluate(`(() => {
    const box = document.createElement("div"); document.body.append(box);
    box.textContent = "x[1] İZ";
    const old = new AbortController(), current = new AbortController();
    const selected = () => [...(CSS.highlights.get("molis-record-text") ?? [])].map(String);
    probe.markRecordText(box, "[1]", { signal: old.signal });
    const first = selected();
    probe.markRecordText(box, "z", { signal: current.signal });
    old.abort();
    const next = selected();
    current.abort();
    return [first, next, selected()];
  })()`);
  assert.deepEqual(ranges, [["[1]"], ["Z"], []]);
  const result = await page.evaluate<Record<string, unknown>>(`(() => {
    const box = document.createElement("div"); document.body.append(box);
    // What Jelly and Todo paint: notes whose words carry quotes (escaped by the renderer, written back plain by the page).
    const notes = [probe.renderNote({ text: 'Other title: "Q3 plan"', className: "jelly-other-edit" }), probe.renderNote({ text: "Line 2: Bob's notes & more" })].join("");
    // What Workflows paints: a row with a boolean attribute (written back as data-overflow-fade="").
    const row = '<button type="button" data-wf-open="a"><span data-overflow-fade>A &rarr; B</span></button>';
    const out = {};
    for (const [name, html] of [["notes", notes], ["row", row]]) {
      const first = probe.setHtmlIfChanged(box, html), kept = box.firstElementChild;
      out[name] = { differsAsText: box.innerHTML !== html, first, again: probe.setHtmlIfChanged(box, html), kept: kept.isConnected && box.firstElementChild === kept,
        changed: probe.setHtmlIfChanged(box, html + "<p>new</p>"), replaced: !kept.isConnected };
    }
    return out;
  })()`);
  const expected = { differsAsText: true, first: true, again: false, kept: true, changed: true, replaced: true };
  assert.deepEqual(result, { notes: expected, row: expected });
});
