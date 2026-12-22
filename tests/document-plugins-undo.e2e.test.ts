import assert from "node:assert/strict";
import test from "node:test";
import { COGNIA_PLUGIN_ID, type Material } from "@molis-ai/molis-work-plugin-cognia";
import { DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import type { DatasetRecord } from "@molis-ai/molis-work-plugin-dataset/contract";
import { FORM_PLUGIN_ID } from "@molis-ai/molis-work-plugin-form";
import type { FormRecord } from "@molis-ai/molis-work-plugin-form/contract";
import { PPT_PLUGIN_ID } from "@molis-ai/molis-work-plugin-ppt";
import type { PptRecord } from "@molis-ai/molis-work-plugin-ppt/contract";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

// What a person took out, or what another place put in, goes back in one press on the workbench's toast (item 5 and 7 of the 2026-12-21 audit).

test("a removed slide, a removed question, a removed column or row and a merged Cognia edit are undone from the workbench's toast", { timeout: 240_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["ppt", "form", "dataset", "cognia"], requireChrome: true });
  assert.ok(browser);
  const { origin, projectId, web, command, sessionId, navigate } = browser;
  const api = (plugin: string, path: string) => `/projects/${projectId}/api/plugins/${plugin}/${path}`;
  const toast = "document.querySelector('.toast.is-visible')";
  const undo = async (said: string) => {
    await browser.waitFor(`${toast}?.textContent.includes(${JSON.stringify(said)}) && ${toast}.querySelector('[data-toast-action]')`);
    await browser.click("[data-toast-action]");
  };
  const eventually = async <T>(read: () => Promise<T>, expected: T, message: string) => {
    for (let tries = 0; tries < 200; tries++) {
      if (JSON.stringify(await read()) === JSON.stringify(expected)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.deepEqual(await read(), expected, message);
  };
  const open = async (plugin: string) => {
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${plugin}`)}` }, sessionId));
    await browser.surfaceReady(plugin);
  };
  await browser.setViewport(1440, 900);

  await t.test("PPT", async t => {
    const decks = api(PPT_PLUGIN_ID, "ppt");
    const { presentation } = await web.post<{ presentation: PptRecord }>(decks, { title: "Review" });
    await web.post(`${decks}/${presentation.id}`, { slides: ["One", "Two", "Three"].map(title => ({ title, bullets: [title + " a", title + " b"], notes: title + " notes" })) });
    const { presentation: other } = await web.post<{ presentation: PptRecord }>(decks, { title: "Other" });
    const slides = async () => (await web.get<{ presentation: PptRecord }>(`${decks}/${presentation.id}`)).presentation.slides.map(({ id, title, bullets, notes, image }) => ({ id, title, bullets, notes, image }));
    // The picture goes with the slide and has to come back with it.
    await web.post(`${decks}/${presentation.id}/images`, { slide_id: (await slides())[1]!.id, alt: "Moon",
      data_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" });
    const all = await slides();
    assert.equal(all[1]!.image?.alt, "Moon");
    const { click, waitFor, evaluate } = await pluginFrameBrowser(t, browser, PPT_PLUGIN_ID);
    await open(PPT_PLUGIN_ID);
    await click(`[data-ppt-id="${presentation.id}"]`);
    const second = "[data-ppt-slide-list] > :nth-child(2)";
    const remove = async () => {
      await waitFor(`document.querySelectorAll('[data-slide-select]').length === 3`);
      await click(second + " [data-slide-select]");
      await click(second + " [data-slide-remove]");
      await eventually(slides, [all[0]!, all[2]!], "the removal is stored at once, without a question");
    };
    await remove();
    await undo("Deleted “Two”");
    await eventually(slides, all, "the same slide is back at its place");
    assert.equal(await evaluate("document.querySelector('[data-ppt-slide-title]').value"), "Two", "it is the one being written again");
    await remove();
    await click("[data-ppt-back]");
    await click(`[data-ppt-id="${other.id}"]`);
    await undo("Deleted “Two”");
    await eventually(slides, all, "also from another deck");
  });

  await t.test("Form", async t => {
    const forms = api(FORM_PLUGIN_ID, "forms");
    const { form } = await web.post<{ form: FormRecord }>(forms, { title: "Shop" });
    await web.post(`${forms}/${form.id}`, { questions: [
      { id: "when", type: "singleChoice", title: "When?", required: true, options: [{ id: "am", label: "Morning" }, { id: "pm", label: "Evening" }] },
      { id: "what", type: "text", title: "What?" }, { id: "who", type: "text", title: "Who?" }] });
    const { form: other } = await web.post<{ form: FormRecord }>(forms, { title: "Other" });
    const questions = async () => (await web.get<{ form: FormRecord }>(`${forms}/${form.id}`)).form.questions.map(({ id, type, title, required, options }) => ({ id, type, title, required, options }));
    const all = await questions();
    const { click, waitFor } = await pluginFrameBrowser(t, browser, FORM_PLUGIN_ID);
    await open(FORM_PLUGIN_ID);
    await click(`[data-form-id="${form.id}"]`);
    await click('[data-question-id="when"] [data-question-remove]');
    await eventually(questions, all.slice(1), "the removal is stored at once, without a question");
    await undo("Deleted “When?”");
    await eventually(questions, all, "the same question, its options included, is back at its place");
    await waitFor("document.querySelectorAll('[data-form-question]').length === 3");
    await click('[data-question-id="what"] [data-question-remove]');
    await eventually(questions, [all[0]!, all[2]!], "stored");
    await click("[data-form-back]");
    await click(`[data-form-id="${other.id}"]`);
    await undo("Deleted “What?”");
    await eventually(questions, all, "also from another form");
  });

  await t.test("Dataset", async t => {
    const tables = api(DATASET_PLUGIN_ID, "datasets");
    const make = async (title: string, csv: string) => {
      const { dataset } = await web.post<{ dataset: DatasetRecord }>(tables, { title });
      await web.post(`${tables}/${dataset.id}/import-csv`, { csv });
      return dataset.id;
    };
    const id = await make("Signups", "Name,Show,People\n" + Array.from({ length: 120 }, (_, i) => `Group ${i},${i % 2 ? "Late" : "Early"},${i}`).join("\n"));
    const other = await make("Other", "A\n1");
    const stored = async () => {
      const { columns, rows } = (await web.get<{ dataset: DatasetRecord }>(`${tables}/${id}`)).dataset;
      return { columns: columns.map(({ id: column, name, type, order }) => ({ column, name, type, order })), rows: rows.map(({ id: row, cells }) => ({ row, cells })) };
    };
    const { click, waitFor, evaluate, frameCommand } = await pluginFrameBrowser(t, browser, DATASET_PLUGIN_ID);
    await open(DATASET_PLUGIN_ID);
    await click(`[data-dataset-id="${id}"]`);
    const people = "[data-dataset-column]:nth-child(3)", number = "[data-dataset-row] input[type=number]";
    await waitFor(`document.querySelector('${people}')`);
    // Typed and removed before the pause that saves: what was typed is part of what comes back.
    await click(number);
    await evaluate("document.activeElement.select()");
    await frameCommand("Input.insertText", { text: "77" });
    // A column's and a row's tools show once it is pointed at or reached with the keyboard.
    await evaluate(`document.querySelector('${people} [data-column-name]').focus()`);
    await click(people + " [data-column-remove]");
    const names = async () => (await stored()).columns.map(({ name }) => name);
    await eventually(names, ["Name", "Show"], "the removal is stored at once, without a question");
    await undo("Deleted the “People” column");
    await eventually(names, ["Name", "Show", "People"], "the column is back at its place");
    const whole = await stored(), column = whole.columns[2]!;
    assert.equal(column.type, "number");
    assert.deepEqual(whole.rows.map(({ cells }) => cells[column.column]), ["77", ...Array.from({ length: 119 }, (_, i) => String(i + 1))], "with every row's value, on the page or not");
    await waitFor(`document.querySelector('${number}')?.value === '77'`);

    await click("[data-dataset-next]");
    await waitFor("document.querySelector('[data-dataset-row] [data-cell]').value === 'Group 50'");
    await evaluate("document.querySelector('[data-dataset-row]:nth-child(2) [data-cell]').focus()");
    await click("[data-dataset-row]:nth-child(2) [data-row-remove]");
    await eventually(async () => (await stored()).rows.length, 119, "stored");
    await click("[data-dataset-back]");
    await click(`[data-dataset-id="${other}"]`);
    await undo("Deleted row 52");
    await eventually(stored, whole, "the same row is back at its place, also from another table");
  });

  await t.test("Cognia", async t => {
    const library = api(COGNIA_PLUGIN_ID, "library");
    const { material } = await web.post<{ material: Material }>(library + "/materials", { title: "Rules", body: "one\ntwo\n" });
    const body = async () => (await web.get<{ material: Material }>(`${library}/materials/${material.id}`)).material.body;
    const { click, waitFor, evaluate, frameCommand } = await pluginFrameBrowser(t, browser, COGNIA_PLUGIN_ID);
    await open(COGNIA_PLUGIN_ID);
    await click(`[data-cognia-id="${material.id}"]`);
    await click("[data-cognia-action=edit-material]");
    await waitFor("document.activeElement?.matches('[data-cognia-editor] [name=body]')");
    await frameCommand("Input.insertText", { text: "mine " });
    await web.post(`${library}/materials/${material.id}/update`, { title: "Rules", body: "one\ntwo\nfrom the assistant\n", domain_id: null });
    await click("[data-cognia-save]");
    await eventually(body, "mine one\ntwo\nfrom the assistant\n", "both changes are kept");
    await waitFor("document.querySelector('[data-cognia-reading]').innerText.includes('from the assistant')");
    await undo("both changes are kept");
    await eventually(body, "mine one\ntwo\n", "only the person's own is left");
    await waitFor("!document.querySelector('[data-cognia-reading]').innerText.includes('from the assistant')");
    assert.ok((await evaluate<string>("document.querySelector('[data-cognia-reading]').innerText")).includes("mine one"));
  });
});
