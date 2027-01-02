import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openCogniaStore, openDatasetStore, openFormStore, openPptStore } from "./fixtures/plugin-home-stores.js";

const chrome = sharedGoalChrome();

// Use the same copy writers as the continue actions. Open the result in its actual editor and read the saved project record back.
async function editor(t: TestContext, plugin: string) {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: [plugin] });
  if (!browser) return;
  assert.ok(browser.projectId);
  const uuid = builtinPluginUuid(plugin);
  const frame = await pluginFrameBrowser(t, browser, uuid);
  const open = async (id: string) => {
    const url = `${browser.origin}/projects/${browser.projectId}/?openPlugin=${uuid}`;
    await browser.navigate(() => browser.command("Page.navigate", { url }, browser.sessionId));
    await frame.clientReady();
    const row = `[data-${plugin}-id="${id}"]`;
    await frame.waitFor("document.querySelector(" + JSON.stringify(row) + ")");
    await frame.click(row);
  };
  const edit = async (field: string, value: string) => {
    const target = `document.querySelector('${field}')`;
    // Opening a document can display its fields while the workspace is still inert.
    await frame.waitFor(`${target}?.getClientRects().length && !${target}.closest('[inert]')`);
    await frame.evaluate(`(() => {
      const input = ${target};
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await frame.waitFor(`document.querySelector('[data-${plugin}-editor-status]')?.dataset.mwState === "saved"`, 20_000);
  };
  // The first receipt brings in another writer’s order. A second save must not put the old order back.
  const renameTwice = async () => {
    await edit(`[data-${plugin}-title]`, "C");
    await edit(`[data-${plugin}-title]`, "D");
  };
  return { home: browser.homeDirectory, project: browser.projectId, open, edit, renameTwice, frame };
}

// Each source fits its editor's HTTP limit with short child ids. The independent ids make resending the entire copy too large.
test("an independent long questionnaire keeps the other questions on rename and editing one question", async t => {
  const page = await editor(t, "form"); if (!page) return;
  const store = openFormStore(page.home, page.project);
  t.after(() => store.close());
  const questions = Array.from({ length: 200 }, (_, i) => ({ title: String(i).padEnd(4910, "x"), type: "text" as const, required: false }));
  const copy = store.copyDraft({ title: "A", description: "", questions }, undefined, randomUUID());
  await page.open(copy.id);
  await page.edit("[data-form-title]", "B");
  assert.equal(store.get(copy.id).title, "B");
  const changed = "Q".repeat(4910);
  await page.edit("[data-question-title]", changed);
  const saved = store.get(copy.id).questions;
  assert.deepEqual(saved.map(q => q.title), [changed, ...questions.slice(1).map(q => q.title)]);
  store.update(copy.id, { questions: saved.toReversed() });
  // The last question becomes the first. A pending title save must leave the person typing in that same field.
  await page.frame.click("[data-form-question]:last-child [data-question-edit]");
  assert.equal(await page.frame.evaluate(`(() => {
    const field = document.querySelector('[data-form-question]:last-child [data-question-title]');
    field.setSelectionRange(3, 3);
    return document.activeElement === field && field.selectionStart === 3;
  })()`), true);
  await page.renameTwice();
  assert.equal(await page.frame.evaluate("document.activeElement === document.querySelector('[data-question-title]') && document.activeElement.selectionStart === 3"), true);
  const renamed = store.get(copy.id);
  assert.equal(renamed.title, "D");
  assert.deepEqual(renamed.questions.map(q => q.id), saved.toReversed().map(q => q.id));
});

test("an independent large presentation keeps the other slides when editing notes", async t => {
  const page = await editor(t, "ppt"); if (!page) return;
  const store = openPptStore(page.home, page.project);
  t.after(() => store.close());
  const slides = Array.from({ length: 200 }, (_, i) => ({ title: "S", bullets: [], notes: String(i).padEnd(4870, "x") }));
  const copy = store.copyDeck({ title: "A", description: "", color_primary: "#3366ff", color_background: "#ffffff", color_text: "#000000", slides });
  await page.open(copy.id);
  await page.edit("[data-ppt-title]", "B");
  assert.equal(store.get(copy.id).title, "B");
  const changed = "N".repeat(4870);
  await page.edit("[data-ppt-slide-notes]", changed);
  const saved = store.get(copy.id).slides;
  assert.deepEqual(saved.map(s => s.notes), [changed, ...slides.slice(1).map(s => s.notes)]);
  store.update(copy.id, { slides: saved.toReversed() });
  await page.renameTwice();
  const renamed = store.get(copy.id);
  assert.equal(renamed.title, "D");
  assert.deepEqual(renamed.slides.map(s => s.id), saved.toReversed().map(s => s.id));
});

test("a large independent table can be renamed and edited without losing other cells", async t => {
  const page = await editor(t, "dataset"); if (!page) return;
  const store = openDatasetStore(page.home, page.project);
  t.after(() => store.close());
  const rows = Array.from({ length: 100 }, (_, i) => [String(i).padEnd(79956, "x"), String(i)]);
  const copy = store.saveFixed({ title: "A", description: "", columns: [{ name: "C", type: "text" }, { name: "Index", type: "text" }], rows }, randomUUID());
  await page.open(copy.id);
  await page.edit("[data-dataset-title]", "B");
  assert.equal(store.get(copy.id).title, "B");
  const changed = "R".repeat(79956);
  await page.edit("[data-cell]", changed);
  const column = copy.columns[0]!.id;
  const saved = store.get(copy.id);
  assert.deepEqual(saved.rows.map(row => row.cells[column]), [changed, ...rows.slice(1).map(row => row[0])]);
  store.update(copy.id, { rows: saved.rows.toReversed(), columns: saved.columns.toReversed() });
  await page.renameTwice();
  const renamed = store.get(copy.id);
  assert.equal(renamed.title, "D");
  assert.deepEqual(renamed.rows.map(row => row.id), saved.rows.toReversed().map(row => row.id));
  assert.deepEqual(renamed.columns.map(col => col.name), ["Index", "C"]);
});

test("an independent attachment edits its project metadata without a text body or a new upload", async t => {
  const page = await editor(t, "cognia"); if (!page) return;
  const store = openCogniaStore(page.home, page.project);
  t.after(() => store.close());
  const domain = store.createDomain("Finance");
  const bytes = Buffer.from("%PDF-1.4\ninvoice");
  const copy = store.createMaterial({ title: "A", body: "" }, randomUUID(), { extension: ".pdf", data: bytes.toString("base64") });
  await page.open(copy.id);
  const { waitFor, click, evaluate } = page.frame;
  await waitFor("document.querySelector('[data-cognia-action=edit-material]')?.getClientRects().length");
  await click("[data-cognia-action=edit-material]");
  await waitFor("document.querySelector('[data-cognia-editor] [name=title]')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-cognia-editor] [name=body]')"), null);
  await evaluate(`{ const title = document.querySelector('[data-cognia-editor] [name=title]'), filed = document.querySelector('[data-cognia-editor] [name=domain_id]');
    title.value = 'Invoice'; filed.value = '${domain.id}';
    for (const field of [title, filed]) field.dispatchEvent(new Event('input', { bubbles: true })); }`);
  await click("[data-cognia-save]");
  await waitFor("document.querySelector('[data-cognia-heading]').textContent === 'Invoice'");
  assert.equal(store.read(copy.id).domain_id, domain.id);
  assert.deepEqual(store.download(copy.id).bytes, bytes);
});
