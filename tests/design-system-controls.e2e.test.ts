import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { MICRO_INTERACTION_CLIENT_SCRIPT, SELECT_MENU_CLIENT_SCRIPT, VISUAL_FOUNDATION_STYLES } from "@molis-ai/molis-work-design-system";
import { ChromeHarness, type ChromePage } from "@molis-ai/molis-work-test-kit/browser";

// What the shared control scripts do for a person, pressed in a real browser on a page of plain controls.
const directory = await mkdtemp(join(tmpdir(), "design-system-controls-"));
const harness = await ChromeHarness.start(directory);
after(async () => {
  await harness?.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});
const skip = harness ? false : "this machine has no Chrome";

async function open(name: string, script: string, body: string): Promise<ChromePage> {
  const file = join(directory, `${name}.html`);
  await writeFile(file, `<!doctype html><html lang="en" data-resolved-theme="light"><head><meta charset="utf-8">
    <style>${VISUAL_FOUNDATION_STYLES.replace(/@font-face\s*\{[^}]*\}/g, "")}</style></head><body>${body}<script>${script}</script></body></html>`);
  const page = await harness!.page();
  await page.viewport(800, 600);
  await page.command("Page.navigate", { url: pathToFileURL(file).href });
  await page.wait("document.readyState === 'complete'");
  return page;
}

test("a single-choice select opens the platform's menu, and choosing there changes the field; one that asks to be left alone stays native", { skip }, async () => {
  const page = await open("select", SELECT_MENU_CLIENT_SCRIPT, `
    <label>Pace <select id="pace" class="mw-select"><option value="slow">Slow</option><option value="fast">Fast</option></select></label>
    <select id="native" class="mw-select" data-mw-select-skip="true"><option>A</option></select>
    <select id="many" class="mw-select" multiple><option>A</option></select>
    <select id="sized" class="mw-select" size="3"><option>A</option><option>B</option></select>
    <select id="off" class="mw-select" hidden><option>A</option></select>
    <select id="quiet" class="mw-select" aria-hidden="true"><option>A</option></select>
    <script>window.changes = []; document.getElementById("pace").addEventListener("change", event => changes.push(event.target.value));</script>`);
  await page.wait("document.querySelectorAll('[data-mw-select-picker]').length === 1");
  await page.click("[data-mw-select-picker] [role=combobox]");
  await page.wait("document.querySelector('[role=listbox]').matches(':popover-open')");
  await page.click("[role=option][data-value=fast]");
  await page.wait("!document.querySelector('[role=listbox]').matches(':popover-open')");
  assert.deepEqual(await page.evaluate("[document.getElementById('pace').value, changes, document.querySelector('[data-mw-select-label]').textContent]"), ["fast", ["fast"], "Fast"]);
  await page.evaluate("document.getElementById('pace').value = 'slow'");
  assert.equal(await page.evaluate("document.querySelector('[data-mw-select-label]').textContent"), "Slow", "programmatic select.value updates the visible trigger label");
  assert.deepEqual(await page.evaluate("['native', 'many', 'sized', 'off', 'quiet'].map(id => document.getElementById(id).closest('[data-mw-select-picker]') === null)"), [true, true, true, true, true]);
});

test("⌘ or Ctrl with Enter submits an open dialog's form once, through the button that has the focus, and nothing outside a dialog", { skip }, async () => {
  const page = await open("submit", MICRO_INTERACTION_CLIENT_SCRIPT, `
    <form id="outside"><input id="loose"><button>Go</button></form>
    <dialog id="dialog"><form id="inside"><textarea id="words"></textarea><button id="save" type="submit" value="save">Save</button><button id="more" type="submit" value="more">Save and add</button></form></dialog>
    <script>window.sent = []; addEventListener("submit", event => { event.preventDefault(); sent.push([event.target.id, event.submitter?.value ?? null]); }); document.getElementById("dialog").showModal();</script>`);
  const press = async (modifiers: number) => {
    for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers });
  };
  const from = async (id: string, modifiers: number) => {
    await page.evaluate(`(sent.length = 0, document.getElementById(${JSON.stringify(id)}).focus())`);
    await press(modifiers);
    return page.evaluate("sent");
  };
  const CTRL = 2, META = 4;
  assert.deepEqual(await from("words", META), [["inside", null]]);
  assert.deepEqual(await from("words", CTRL), [["inside", null]]);
  assert.deepEqual(await from("more", META), [["inside", "more"]]);
  await page.evaluate("document.querySelectorAll('#inside button').forEach(button => { button.disabled = true; })");
  assert.deepEqual(await from("words", META), [], "with no button to press there is nothing to submit");
  await page.evaluate("document.getElementById('dialog').close()");
  assert.deepEqual(await from("loose", META), [], "outside a dialog the script leaves the keys alone");
});
