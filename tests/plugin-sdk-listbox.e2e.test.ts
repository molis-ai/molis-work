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

  const barResult = await page.evaluate(`(() => {
    document.body.replaceChildren();
    const list = document.createElement("div");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-multiselectable", "true");
    const bar = document.createElement("div");
    bar.hidden = true;
    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.textContent = "Act";
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.setAttribute("data-selection-clear", "");
    clearBtn.textContent = "Clear";
    bar.append(actionBtn, clearBtn);
    document.body.append(list, bar);

    const draw = keys => list.replaceChildren(...keys.map(id => {
      const row = document.createElement("button");
      row.type = "button";
      row.id = id;
      row.tabIndex = -1;
      row.setAttribute("role", "option");
      row.textContent = id;
      return row;
    }));
    draw(["a", "b", "c"]);

    const owner = new AbortController();
    const selected = new Set(["b", "c"]);
    const refresh = bindListboxSelection(list, {
      signal: owner.signal,
      selected,
      keyOf: row => row.id,
      bar,
      onChange(rows) { bar.hidden = rows.length === 0; },
    });
    refresh();

    // Escape on the bar while composing does not clear.
    actionBtn.focus();
    const composingEsc = actionBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing: true }));
    const stillPickedAfterIme = [...selected];

    // Escape on the bar clears picks, hides the bar, and returns focus to the first picked visible option ("b").
    const escDispatched = actionBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const afterEsc = {
      prevented: !escDispatched,
      barHidden: bar.hidden,
      selected: [...selected],
      focused: document.activeElement?.id ?? null,
    };

    // Escape when selection is empty is not prevented.
    const emptyEsc = actionBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

    // Clicking the default [data-selection-clear] button clears picks and returns focus to the first picked visible option ("c").
    selected.add("c");
    refresh();
    clearBtn.focus();
    clearBtn.click();
    const afterClearClick = {
      barHidden: bar.hidden,
      selected: [...selected],
      focused: document.activeElement?.id ?? null,
    };

    // If the picked row is hidden when clear runs, focus falls back to the first visible option ("a").
    selected.add("b");
    refresh();
    document.getElementById("b").hidden = true;
    clearBtn.click();
    const afterHiddenPicked = {
      barHidden: bar.hidden,
      selected: [...selected],
      focused: document.activeElement?.id ?? null,
    };
    document.getElementById("b").hidden = false;

    // Aborting signal unbinds bar handlers too.
    owner.abort();
    selected.add("a");
    refresh();
    clearBtn.click();
    actionBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const afterAbort = [...selected];

    // Custom clearSelector and disabled clear button guard.
    const owner2 = new AbortController();
    const customClear = document.createElement("button");
    customClear.type = "button";
    customClear.setAttribute("data-custom-clear", "");
    customClear.disabled = true;
    bar.append(customClear);
    const refresh2 = bindListboxSelection(list, {
      signal: owner2.signal,
      selected,
      keyOf: row => row.id,
      bar,
      clearSelector: "[data-custom-clear]",
      onChange(rows) { bar.hidden = rows.length === 0; },
    });
    refresh2();
    customClear.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    const afterDisabledClick = [...selected];
    customClear.disabled = false;
    customClear.click();
    const afterCustomClear = { selected: [...selected], focused: document.activeElement?.id ?? null };
    owner2.abort();

    return {
      composingEsc,
      stillPickedAfterIme,
      afterEsc,
      emptyEsc,
      afterClearClick,
      afterHiddenPicked,
      afterAbort,
      afterDisabledClick,
      afterCustomClear,
    };
  })()`);
  assert.deepEqual(barResult, {
    composingEsc: true,
    stillPickedAfterIme: ["b", "c"],
    afterEsc: { prevented: true, barHidden: true, selected: [], focused: "b" },
    emptyEsc: true,
    afterClearClick: { barHidden: true, selected: [], focused: "c" },
    afterHiddenPicked: { barHidden: true, selected: [], focused: "a" },
    afterAbort: ["a"],
    afterDisabledClick: ["a"],
    afterCustomClear: { selected: [], focused: "a" },
  });
});
