import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";

test("listbox selection follows records across redraws, respects composition and stops on unmount", async t => {
  const executable = locateTestChrome();
  if (!executable) { t.skip("Chrome is unavailable"); return; }
  const directory = await mkdtemp(join(tmpdir(), "sdk-listbox-"));
  let browser: ChromeHarness | undefined;
  t.after(async () => { try { await browser?.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  browser = await ChromeHarness.start(directory, { executable });
  const page = await browser.page();
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents:
    'import { bindListboxSelection } from "@molis-ai/molis-work-plugin-sdk/ui"; globalThis.bindListboxSelection = bindListboxSelection;' },
    bundle: true, write: false, format: "iife", platform: "browser", minify: true });
  await page.evaluate(bundle.outputFiles[0]!.text);
  const result = await page.evaluate(`(() => {
    const list = document.createElement("div"), owner = new AbortController(), selected = new Set(), opened = [];
    document.body.append(list);
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-multiselectable", "true");
    const draw = keys => list.replaceChildren(...keys.map(id => {
      const row = document.createElement("div");
      row.id = id;
      row.tabIndex = -1;
      row.setAttribute("role", "option");
      const box = document.createElement("input");
      box.type = "checkbox";
      row.append(box);
      return row;
    }));
    const refresh = bindListboxSelection(list, {
      signal: owner.signal, selected, keyOf: row => row.id, checkbox: "input", open: id => opened.push(id), onChange() {},
    });
    const picked = () => [...list.querySelectorAll('[aria-selected=true]')].map(row => row.id);
    const press = (key, options = {}) => document.getElementById("b").dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
    draw(["a", "b", "c"]);
    press(" ");
    draw(["b", "a", "c", "d"]);
    document.getElementById("c").hidden = true;
    refresh();
    document.getElementById("d").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    const range = picked();
    document.getElementById("a").setAttribute("aria-disabled", "true");
    document.getElementById("d").remove();
    refresh();
    const remaining = [...selected];
    const box = document.querySelector("#a input");
    box.click();
    const disabled = { checked: box.checked, picked: picked() };
    document.getElementById("a").removeAttribute("aria-disabled");
    box.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, altKey: true }));
    const modified = { checked: box.checked, picked: picked() };
    box.click();
    const enabled = { checked: box.checked, picked: picked() };
    const ignored = [press(" ", { isComposing: true }), press("Enter", { keyCode: 229 }), press("Enter", { ctrlKey: true })];
    press("Enter");
    const cleared = [press("Escape"), press("Escape")];
    owner.abort();
    press(" ");
    document.getElementById("b").click();
    return { range, remaining, disabled, modified, enabled, ignored, opened, cleared, after: picked() };
  })()`);
  assert.deepEqual(result, { range: ["b", "a", "d"], remaining: ["b"],
    disabled: { checked: false, picked: ["b"] }, modified: { checked: false, picked: ["b"] },
    enabled: { checked: true, picked: ["b", "a"] }, ignored: [true, true, true],
    opened: ["b"], cleared: [false, true], after: [] });
});
