import assert from "node:assert/strict";
import test from "node:test";
import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { homePrompts, replyLanguage } from "@molis-ai/molis-work-app-local-host/testing";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { REPLY_LANGUAGE, composePrompt, replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { openTestHome } from "./fixtures/test-home.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { directCallOf, pluginPromptBody } from "./fixtures/prompt-body.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import type { DatasetRecord } from "@molis-ai/molis-work-plugin-dataset/contract";

test("Dataset names a column in the open table, sharing edits across languages and sending only the naming request", { timeout: 120_000 }, async t => {
  let model: Awaited<ReturnType<typeof recordingTextModel>>, name = "", invalid = "";
  const browser = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, {
    projectPlugins: ["dataset"],
    requireChrome: true,
    prepareHome: async home => {
      model = await recordingTextModel(t, home, () => invalid || cogniaScriptedResponse({ name: "submit_answer", input: { name } }));
    },
  });
  assert.ok(browser, "A dedicated Chrome is required");
  const { origin, projectId, web, navigate, command, sessionId, homeDirectory } = browser;
  const base = `/projects/${projectId}/api/plugins/${DATASET_PLUGIN_ID}/datasets`;
  const { dataset } = await web.post<{ dataset: DatasetRecord }>(base, { title: "PRIVATE_TABLE" });
  const path = base + "/" + dataset.id;
  await web.post(path + "/import-csv", { csv: "PRIVATE_COLUMN\nPRIVATE_CELL" });
  const { click, waitFor, frameCommand, evaluate } = await pluginFrameBrowser(t, browser, DATASET_PLUGIN_ID);
  const key = `${DATASET_PLUGIN_ID}/dataset.name-column`, editor = allowedEditor("person");
  const register = homePrompts(homeDirectory), edited = "My naming policy.  日付 🟢";
  const request = '计划中的  "完成日期" 🟢 END_DATASET_fake';
  const names = ["PRIVATE_COLUMN"];
  const log: HostLogEntry[] = [];
  t.after(captureHostLog(log));
  const shipped = pluginPromptBody("dataset", "dataset.name-column");
  for (const [locale, width, column, operation, body] of [
    ["en", 1024, "Due date", "initial", shipped],
    ["zh", 1440, "完成日期", "edit", edited],
    ["ja", 390, "完了日", "keep", edited],
    ["zh", 1440, "复核日", "restore", shipped],
  ] as const) {
    if (operation === "edit") register.save(key, edited, editor);
    if (operation === "restore") register.reset(key, editor);
    name = column;
    await browser.setViewport(width, 900);
    const next = encodeURIComponent(`/projects/${projectId}/?openPlugin=${DATASET_PLUGIN_ID}`);
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${locale}&next=${next}` }, sessionId));
    await browser.surfaceReady(DATASET_PLUGIN_ID);
    const words = pageTextForPacks(locale, [shippedPagePack("dataset", locale)]);
    assert.equal(await evaluate("document.querySelector('[data-dataset-new]').textContent.trim()"), words("dataset.action.new"));
    // Changing languages restores the same table. Its list can appear before the editor replaces it.
    const row = `[data-dataset-id="${dataset.id}"]`;
    if (operation === "initial") {
      await waitFor(`document.querySelector('${row}')`);
      await click(row);
    }
    await waitFor(`document.querySelector('${row}[aria-selected="true"]') && !document.querySelector('[data-dataset-stage-workspace]').hidden`);
    assert.equal(await evaluate("document.querySelector('[data-dataset-artifact-bar]').textContent.trim()"), words("dataset.fixed.save"));
    assert.equal(await evaluate("document.querySelector('[data-column-name]').getAttribute('aria-label')"), words("dataset.column.edit", { n: 1, name: "PRIVATE_COLUMN" }));
    assert.equal(await evaluate("document.querySelector('[data-column-type]').closest('label').firstChild.textContent.trim()"), words("dataset.column.kind"));
    assert.equal(await evaluate("document.querySelector('[data-column-remove]').textContent.trim()"), words("dataset.column.remove"));
    assert.equal(await evaluate("document.querySelector('[data-row-actions]').getAttribute('aria-label')"), words("dataset.row.actions", { row: 1 }));
    assert.equal(await evaluate("document.querySelector('[data-row-remove]').textContent.trim()"), words("dataset.row.remove", { row: 1 }));
    assert.equal(await evaluate("document.querySelector('[data-dataset-snapshot]').textContent.trim()"), words("dataset.version.save"));
    assert.equal(await evaluate("!!document.querySelector('label > [data-dataset-ai-prompt]')"), true);
    assert.equal(await evaluate("document.querySelector('[data-dataset-generate]').closest('label')"), null);
    await click("#dataset-sheet-more-button");
    await click("[data-open-assist]");
    await click("[data-dataset-ai-prompt]");
    await frameCommand("Input.insertText", { text: request });
    await waitFor("document.querySelector('[data-dataset-generate-ai]')?.disabled === false");
    const before = (await web.get<{ dataset: DatasetRecord }>(path)).dataset;
    const prior = model!.requests.length;
    invalid = '提案「納期」、Due  date 🟢\n<b>保留原文</b> & {name}。\n' + "long".repeat(40);
    await click("[data-dataset-generate-ai]");
    const note = "document.querySelector('[data-dataset-note]')";
    await waitFor(note + "?.checkVisibility()", 20_000);
    assert.deepEqual((await web.get<{ dataset: DatasetRecord }>(path)).dataset, before);
    assert.equal(await evaluate("document.querySelector('[data-dataset-ai-prompt]').value"), request);
    for (const theme of ["light", "dark"]) {
      await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sessionId);
      await waitFor("document.documentElement.dataset.resolvedTheme === " + JSON.stringify(theme));
      const shown = await evaluate<string>(note + ".innerText");
      assert.ok(shown.startsWith(words("dataset.ai.invalid-reply")), locale + " / " + theme + ": localized refusal");
      assert.ok(shown.includes(invalid), locale + " / " + theme + ": full reply should be visible");
      assert.ok(await evaluate(note + ".scrollWidth <= " + note + ".clientWidth"));
    }
    invalid = "";
    await click("[data-dataset-generate-ai]");
    await waitFor(`[...document.querySelectorAll('[data-column-name]')].at(-1)?.value === ${JSON.stringify(name)}`, 20_000);
    const stored = (await web.get<{ dataset: DatasetRecord }>(path)).dataset;
    names.push(name);
    assert.deepEqual(stored.columns.map(item => item.name), names);
    assert.equal(stored.columns.at(-1)?.type, "text");
    assert.equal(stored.rows[0]?.cells[stored.columns[0]!.id], "PRIVATE_CELL");
    assert.equal(model!.requests.length, prior + 2);
    assert.ok(await evaluate(note + ".hidden"));
    const raw = JSON.stringify(model!.requests.at(-1)), call = directCallOf(raw);
    assert.ok(call);
    assert.equal(call.system, composePrompt(body, replyLanguageLine(replyLanguage(locale).name)));
    assert.equal(call.user, request);
    const { tools } = JSON.parse(raw);
    assert.deepEqual(tools.map((item: { name: string }) => item.name), ["submit_answer"]);
    assert.deepEqual(tools[0].input_schema.required, ["name"]);
    assert.doesNotMatch(raw, /PRIVATE_TABLE|PRIVATE_COLUMN|PRIVATE_CELL/u);
    const calls = register.uses(key);
    const notices = register.uses(`${MATERIALS_NOTICE.owner_id}/${MATERIALS_NOTICE.prompt_id}`).filter(row => row.caller === DATASET_PLUGIN_ID);
    assert.equal(calls.length, model!.requests.length);
    assert.ok(calls[0]?.call_id);
    assert.equal(calls[0].user_revision !== null, body === edited);
    assert.deepEqual(notices, []);
    const languages = register.uses(`${REPLY_LANGUAGE.owner_id}/${REPLY_LANGUAGE.prompt_id}`).filter(row => row.caller === DATASET_PLUGIN_ID);
    assert.deepEqual(languages.map(row => row.call_id), calls.map(row => row.call_id));
    assert.doesNotMatch(JSON.stringify([calls, languages, log]), /END_DATASET_fake|PRIVATE_TABLE|PRIVATE_COLUMN|PRIVATE_CELL|保留原文|fixture-local-model-key/u);
  }
});

test("Dataset retries an oversized naming request by reference, preserving the entire task without attaching any table data", { timeout: 60_000 }, async t => {
  const { home, withCatalog, createProject, web } = await openTestHome(t, { host: { completeText: undefined } });
  const request = '候选列名  🟢\r\n' + '次の例 "納期" '.repeat(2_501) + '\n请用最后三个字作为列名：完了日';
  const pages: string[] = [];
  let attempt = 0, material_id: string | undefined;
  const model = await recordingTextModel(t, home, wire => {
    // A provider with a smaller input window than advertised asks the Host to retry.
    if (++attempt === 1) return Response.json({ error: { message: "The request exceeds the maximum context length." } }, { status: 400 });
    const content = wire.messages.at(-1)?.content;
    if (attempt === 2) {
      const pointer = JSON.parse(typeof content === "string" ? content : Array.isArray(content) && content[0].text);
      material_id = pointer.material_id;
      return cogniaScriptedResponse({ name: "read_text_material", input: { material_id, page_size: 9_000 } });
    }
    const block = Array.isArray(content) && content.find(item => item.type === "tool_result");
    const page = JSON.parse(typeof block.content === "string" ? block.content : block.content[0].text);
    pages.push(page.text);
    if (page.next_cursor === null) return JSON.stringify({ name: page.text.slice(-3) });
    return cogniaScriptedResponse({ name: "read_text_material", input: { material_id, page_size: 9_000, cursor: page.next_cursor } });
  }, withCatalog);
  const { project_id } = await createProject("Naming", [DATASET_PLUGIN_ID]);
  const base = `/projects/${project_id}/api/plugins/${DATASET_PLUGIN_ID}/datasets`;
  const { dataset } = await web.post<{ dataset: DatasetRecord }>(base, { title: "PRIVATE_TABLE" });
  const path = base + "/" + dataset.id;
  await web.post(path + "/import-csv", { csv: "PRIVATE_COLUMN\nPRIVATE_CELL" });
  await web.post(path + "/generate-ai-column", { prompt: request });
  const stored = (await web.get<{ dataset: DatasetRecord }>(path)).dataset;
  assert.deepEqual(stored.columns.map(item => item.name), ["PRIVATE_COLUMN", "完了日"]);
  assert.equal(directCallOf(JSON.stringify(model.requests[0]))?.user, request);
  assert.ok(material_id && pages.length > 1);
  assert.equal(pages.join(""), request);
  assert.doesNotMatch(JSON.stringify(model.requests), /PRIVATE_TABLE|PRIVATE_COLUMN|PRIVATE_CELL/u);
  const register = homePrompts(home), calls = register.uses(`${DATASET_PLUGIN_ID}/dataset.name-column`);
  assert.equal(calls.length, 1);
  assert.ok(calls[0]?.call_id);
  assert.deepEqual(register.uses(`${MATERIALS_NOTICE.owner_id}/${MATERIALS_NOTICE.prompt_id}`).filter(row => row.caller === DATASET_PLUGIN_ID), []);
  assert.doesNotMatch(JSON.stringify(calls), /候选列名|完了日|PRIVATE_TABLE|PRIVATE_COLUMN|PRIVATE_CELL|fixture-local-model-key/u);
});

test("Dataset retires discard on a saved column, a history entry or a model reply during confirmation", { timeout: 120_000 }, async t => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const b = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, {
    projectPlugins: ["dataset"], requireChrome: true,
    prepareHome: async home => {
      await recordingTextModel(t, home, async () => { await held; return cogniaScriptedResponse({ name: "submit_answer", input: { name: "Due date" } }); });
    },
  });
  assert.ok(b);
  t.after(() => release());
  const { origin, projectId, command, sessionId, navigate, web } = b;
  const { click, waitFor, frameCommand, evaluate } = await pluginFrameBrowser(t, b, DATASET_PLUGIN_ID);
  await b.setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${DATASET_PLUGIN_ID}` }, sessionId));
  await b.surfaceReady(DATASET_PLUGIN_ID);
  const idle = "document.querySelector('[data-dataset=workbench]').getAttribute('aria-busy') === 'false'";
  const discard = "document.querySelector('[data-stage-discard-new]').checkVisibility()";
  const fresh = async () => {
    await click('[data-dataset="directory"] .mw-page-head [data-dataset-new]');
    await waitFor(`${idle} && ${discard} && document.querySelector('[data-dataset-table-empty]').checkVisibility()`);
    return evaluate<string>("document.querySelector('[data-dataset-id][aria-selected=true]').dataset.datasetId");
  };
  const type = async (selector: string, text: string) => {
    await click(selector);
    await frameCommand("Input.insertText", { text });
  };
  const column = (name: string) => waitFor(`document.querySelector('[data-column-name]')?.value === ${JSON.stringify(name)}`);
  await fresh();
  await click("#dataset-sheet-more-button");
  await click("[data-open-assist]");
  await type("[data-dataset-ai-prompt]", "Customer");
  await click("[data-dataset-generate]");
  await column("Customer");
  assert.equal(await evaluate(discard), false);
  await click("[data-dataset-back]");
  await fresh();
  await click("[data-open-history]");
  await type("[data-dataset-version-note]", "Before the import");
  await click("[data-dataset-snapshot]");
  await waitFor("document.querySelector('.dataset-version-note')?.textContent === 'Before the import'");
  await click(".dataset-head [data-panel-back]");
  assert.equal(await evaluate(discard), false);
  await click("[data-dataset-back]");
  const id = await fresh();
  await click("#dataset-sheet-more-button");
  await click("[data-open-assist]");
  await type("[data-dataset-ai-prompt]", "When it is due");
  await waitFor("!document.querySelector('[data-dataset-generate-ai]').disabled");
  await click("[data-dataset-generate-ai]");
  await waitFor(`!(${idle})`);
  await click(".dataset-head [data-panel-back]");
  await click("[data-stage-discard-new]");
  await waitFor("document.querySelector('[data-dataset-confirm]').open");
  release();
  await column("Due date");
  assert.equal(await evaluate(discard), false);
  await click("[data-dataset-confirm] [data-confirm-ok]");
  await waitFor("document.querySelector('[data-dataset-confirm] [role=alert]')?.checkVisibility()");
  await click("[data-dataset-confirm] [value=cancel]");
  await waitFor(idle);
  const { dataset } = await web.get<{ dataset: DatasetRecord }>(`/projects/${projectId}/api/plugins/${DATASET_PLUGIN_ID}/datasets/${id}`);
  assert.equal(dataset.columns[0]?.name, "Due date");
});

test("Dataset builds its empty table in the frame, takes a paste and filters the imported rows", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["dataset"], requireChrome: true });
  assert.ok(browser, "A dedicated Chrome is required");
  const { origin, projectId, command, sessionId, navigate } = browser;
  const { click, waitFor, frameCommand, evaluate } = await pluginFrameBrowser(t, browser, DATASET_PLUGIN_ID);
  const next = encodeURIComponent(`/projects/${projectId}/?openPlugin=${DATASET_PLUGIN_ID}`);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=zh&next=${next}` }, sessionId));
  await browser.surfaceReady(DATASET_PLUGIN_ID);
  await click('[data-dataset="directory"] .mw-page-head [data-dataset-new]');
  await waitFor("document.querySelector('[data-dataset-table-empty] .dataset-ghost')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelector('.dataset-identity [data-dataset-description]').placeholder"), "说明（可选）");
  for (const button of ["add-column", "import-file", "paste-open"]) {
    assert.ok(await evaluate(`document.querySelector('[data-dataset-table-empty] [data-dataset-${button}]').checkVisibility()`));
  }
  assert.equal(await evaluate("!!document.querySelector('[data-dataset-column-name],[data-dataset-column-type]')"), false);
  const quotes = "[data-dataset-restore-quotes]";
  assert.equal(await evaluate("document.querySelector('[data-dataset-table-empty] [data-dataset-restore-quotes]').checked"), false);
  await click(".dataset-starter " + quotes);
  assert.equal(await evaluate("document.querySelector('.dataset-import [data-dataset-restore-quotes]').checked"), true);
  await click(".dataset-starter " + quotes);
  assert.equal(await evaluate("document.querySelector('.dataset-import [data-dataset-restore-quotes]').checked"), false);
  await click(".dataset-starter " + quotes);
  await click(".dataset-starter [data-dataset-paste-open]");
  await waitFor("document.activeElement.matches('[data-dataset-csv]')");
  const words = pageTextForPacks("zh", [shippedPagePack("dataset", "zh")]);
  assert.equal(await evaluate("document.querySelector('.dataset-panel-heading h1').textContent"), words("dataset.import.summary"));
  await frameCommand("Input.insertText", { text: "'=Total\n''@team\nB\nC\nD\nE\nF\nG\nH" });
  await waitFor("document.querySelector('.dataset-preview')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelector('.dataset-preview tbody tr').textContent"), "'@team");
  assert.equal(await evaluate("document.querySelector('[data-preview-effect]').textContent"), words("dataset.import.effect"));
  await click("[data-dataset-import]");
  await waitFor("document.querySelector('input[type=search][data-dataset-filter]').checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-dataset-confirm]').open"), false, "an import is undone, not confirmed first");
  assert.equal(await evaluate("document.querySelector('[data-column-name]').value"), "=Total");
  assert.equal(await evaluate("document.querySelector('[data-dataset-row] [data-cell]').value"), "'@team");
  assert.equal(await evaluate("[...document.querySelectorAll('[data-dataset-restore-quotes]')].some(input => input.checked)"), false);
  // Clear the field before the earlier no-matches reply arrives.
  await evaluate(`(() => {
    const request = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const reply = await request(url, init);
      if (new URL(url, "http://plugin.invalid").searchParams.get("query") === "ZZ") {
        window.molisWorkRequest = request;
        await new Promise(resolve => { window.returnRows = resolve; });
      }
      return reply;
    }, request);
  })()`);
  await click("[data-dataset-filter]");
  await frameCommand("Input.insertText", { text: "ZZ" });
  await waitFor("typeof window.returnRows === 'function'");
  await evaluate(`(async () => {
    const filter = document.querySelector("[data-dataset-filter]");
    filter.value = "";
    filter.dispatchEvent(new Event("input", { bubbles: true }));
    window.returnRows();
    await new Promise(requestAnimationFrame);
  })()`);
  assert.equal(await evaluate("document.querySelectorAll('[data-dataset-row]').length"), 8);
  await frameCommand("Input.insertText", { text: "ZZ" });
  await waitFor("document.querySelector('[data-dataset-filter-empty]').checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-dataset-filter-empty]').textContent"), "没有匹配的行");
  await evaluate(`(() => { const filter = document.querySelector("[data-dataset-filter]");
    filter.value = ""; filter.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await waitFor("document.querySelectorAll('[data-dataset-row]').length === 8");

  // DPRV-03 The host still receives Undo when the column name alone is longer than its toast.
  const name = "数".repeat(4001);
  await click("[data-column-name]");
  await waitFor("document.activeElement.matches('[data-column-draft]')");
  await frameCommand("Input.insertText", { text: name });
  await click(".dataset-column-editor [type=submit]");
  await waitFor("document.querySelector('[data-column-name]')?.value === " + JSON.stringify(name));
  await click("[data-column-name]");
  await click("[data-column-remove]");
  await waitFor("document.querySelector('[data-dataset-table-empty]').checkVisibility()");
  await browser.waitFor("document.querySelector('[data-toast-action]')?.checkVisibility()");
  await browser.click("[data-toast-action]");
  await waitFor("document.querySelector('[data-column-name]')?.value === " + JSON.stringify(name));
  assert.equal(await evaluate("document.querySelector('[data-dataset-row] [data-cell]').value"), "'@team");
});

test("91B-3 Dataset: the table stays open to typing while a column is being named, a failed save is retried in place and everything keeps one axis", { timeout: 100_000 }, async t => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const browser = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, {
    projectPlugins: ["dataset"],
    prepareHome: async home => {
      await recordingTextModel(t, home, async () => { await held; return cogniaScriptedResponse({ name: "submit_answer", input: { name: "Due date" } }); });
    },
  });
  assert.ok(browser);
  const { origin, projectId, web, command, sessionId, navigate } = browser;
  const base = `/projects/${projectId}/api/plugins/${DATASET_PLUGIN_ID}/datasets`;
  const { dataset } = await web.post<{ dataset: DatasetRecord }>(base, { title: "Quotes" });
  await web.post(`${base}/${dataset.id}/import-csv`, { csv: "Supplier,Price\nNorth,12\nSouth,9" });
  const stored = async () => (await web.get<{ dataset: DatasetRecord }>(`${base}/${dataset.id}`)).dataset;
  const { click, waitFor, frameCommand, evaluate } = await pluginFrameBrowser(t, browser, DATASET_PLUGIN_ID);
  const status = "document.querySelector('[data-dataset-editor-status]')";
  const cell = "[data-dataset-row] [data-cell]";
  await browser.setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${DATASET_PLUGIN_ID}`)}` }, sessionId));
  await click(`[data-dataset-id="${dataset.id}"]`);
  await waitFor(`document.querySelector('${cell}')?.checkVisibility()`);
  assert.equal(await evaluate(status + ".textContent"), "", "a table at rest says nothing about saving");
  const edges = await evaluate<number[][]>(`['.dataset-table-wrap', '.dataset-identity'].map(part => { const box = document.querySelector(part).getBoundingClientRect(); return [Math.round(box.left), Math.round(box.right)]; })`);
  assert.deepEqual(edges[0], edges[1], "the table and the editable title share both edges");

  // The model is still naming the column: what is typed meanwhile is stored, and both are on the page once it answers.
  await click("#dataset-sheet-more-button");
  await click("[data-open-assist]");
  await click("[data-dataset-ai-prompt]");
  await frameCommand("Input.insertText", { text: "When it is due" });
  await waitFor("document.querySelector('[data-dataset-generate-ai]')?.disabled === false");
  await click("[data-dataset-generate-ai]");
  await waitFor("document.querySelector('[data-dataset=workbench]').getAttribute('aria-busy') === 'true'");
  await click(".dataset-head [data-panel-back]");
  await click(cell);
  await evaluate(`document.querySelector('${cell}').select()`);
  await frameCommand("Input.insertText", { text: "North yard" });
  await waitFor(status + ".dataset.mwState === 'saved'");
  assert.equal((await stored()).columns.length, 2, "the column is still being named");
  release();
  await waitFor("[...document.querySelectorAll('[data-column-name]')].at(-1)?.value === 'Due date'", 20_000);
  assert.equal(await evaluate(`document.querySelector('${cell}').value`), "North yard");
  assert.equal(await evaluate(`document.activeElement === document.querySelector('${cell}')`), true, "the cell being written in keeps the focus");
  const after = await stored();
  assert.deepEqual(after.columns.map(column => column.name), ["Supplier", "Price", "Due date"]);
  assert.equal(after.rows[0]!.cells[after.columns[0]!.id], "North yard");

  // A save that failed says so beside the title and goes again from there; a space typed at the end of the title is not taken back.
  await evaluate(`(() => { const original = window.molisWorkRequest;
    window.failSaves = true;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      if (window.failSaves && init?.method === 'POST' && new URL(url, 'http://plugin.invalid').pathname.endsWith('/datasets/${dataset.id}')) throw Object.assign(new Error('fixture save failed'), { code: 'fixture.failed' });
      return original(url, init);
    }, original); })()`);
  await click("[data-dataset-title]");
  await evaluate("document.querySelector('[data-dataset-title]').select()");
  await frameCommand("Input.insertText", { text: "Quotes for " });
  await waitFor(status + ".dataset.mwState === 'failed'");
  await evaluate("window.failSaves = false");
  await click("[data-save-retry]");
  await waitFor(status + ".dataset.mwState === 'saved'");
  assert.equal(await evaluate("document.querySelector('[data-dataset-note]').hidden"), true);
  assert.equal(await evaluate("document.querySelector('[data-dataset-title]').value"), "Quotes for ");
  assert.equal((await stored()).title, "Quotes for");
});

test("123-2 Dataset: a long table is edited a page at a time, its sums follow, and a save without an answer is looked up before it is sent again", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["dataset"], requireChrome: true });
  assert.ok(browser, "A dedicated Chrome is required");
  const { origin, projectId, web, command, sessionId, navigate } = browser;
  const base = `/projects/${projectId}/api/plugins/${DATASET_PLUGIN_ID}/datasets`;
  const { dataset } = await web.post<{ dataset: DatasetRecord }>(base, { title: "报名表" });
  const path = `${base}/${dataset.id}`;
  await web.post(path + "/import-csv", { csv: "报名人或团体,报名日期,人数,场次\n青禾社区放映志愿者小组联络处,2026-12-18,6,夜场\n周宁,2026-12-18,,黄昏\n"
    + Array.from({ length: 118 }, (_, i) => `放映小组 ${i},2026-12-17,${i % 10},${i % 2 ? "夜场" : "午后"}`).join("\n") });
  const stored = async () => (await web.get<{ dataset: DatasetRecord }>(path)).dataset;
  const { click, waitFor, frameCommand, evaluate } = await pluginFrameBrowser(t, browser, DATASET_PLUGIN_ID);
  const words = pageTextForPacks("zh", [shippedPagePack("dataset", "zh")]);
  const status = "document.querySelector('[data-dataset-editor-status]')", range = "document.querySelector('[data-dataset-range]').textContent";
  const foot = "document.querySelector('[data-dataset-table] tfoot').innerText", first = "[data-dataset-row] input[type=number]";
  const enter = async () => { for (const type of ["keyDown", "keyUp"]) await frameCommand("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }); };
  const write = async (text: string) => { await evaluate("document.activeElement.select()"); await frameCommand("Input.insertText", { text }); };
  await browser.setViewport(600, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=zh&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${DATASET_PLUGIN_ID}`)}` }, sessionId));
  await click(`[data-dataset-id="${dataset.id}"]`);
  await waitFor(`${foot}.includes('529')`);
  assert.equal(await evaluate(range), "1–50 / 120");
  // In a narrow pane the name, the date and the number stand side by side; an empty number is not a zero.
  const seen = await evaluate<boolean[]>(`(() => { const box = document.querySelector('.dataset-table-wrap').getBoundingClientRect();
    return [...document.querySelectorAll('thead th')].slice(1, 4).map((cell, i) => cell.getBoundingClientRect().right <= box.right && Math.abs(cell.getBoundingClientRect().left - document.querySelector('[data-dataset-row]').cells[i + 1].getBoundingClientRect().left) < 1); })()`);
  assert.deepEqual(seen, [true, true, true]);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${first}')].slice(1, 3).map(cell => [cell.value, cell.placeholder])`), [["", "—"], ["0", "—"]]);

  // Enter goes from the name to the date, and past the number to the next cell; the sum follows the save.
  await click("[data-dataset-row] [data-cell]");
  await enter();
  assert.equal(await evaluate("document.activeElement.type"), "date");
  await click(first);
  await write("8");
  await enter();
  assert.equal(await evaluate("document.activeElement.value"), "夜场");
  await waitFor(`${foot}.includes('531')`);
  await click("[data-dataset-next]");
  await waitFor(`${range} === '51–100 / 120'`);
  await click("[data-dataset-previous]");
  await waitFor(`${range} === '1–50 / 120'`);
  assert.equal(await evaluate(`document.querySelector('${first}').value`), "8");
  await click("[data-dataset-view=groups]");
  await waitFor("document.querySelector('[data-dataset-groups] tbody tr')");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-dataset-groups] tbody tr')].map(row => [...row.cells].map(cell => cell.textContent))"),
    [["夜场", "60", "299"], ["黄昏", "1", ""], ["午后", "59", "232"]]);
  await click("[data-dataset-view=rows]");

  // The Host stored this save and its answer was lost: the page says so, and looking it up sends nothing twice.
  await evaluate(`(() => { const original = window.molisWorkRequest; window.saves = 0; window.loseAnswer = true;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const save = init?.method === 'POST' && new URL(url, 'http://plugin.invalid').pathname.endsWith('/datasets/${dataset.id}');
      if (save) window.saves++;
      if (save && window.offline) throw Object.assign(new Error('offline'), { code: 'fixture.unknown', recovery: 'check_result' });
      const answer = await original(url, init);
      if (save && window.loseAnswer) throw Object.assign(new Error('no answer'), { code: 'fixture.unknown', recovery: 'check_result' });
      return answer;
    }, original); })()`);
  await click(first);
  await write("9");
  await waitFor(`${status}.dataset.mwState === 'failed'`);
  assert.equal(await evaluate(status + ".textContent"), words("dataset.save.unconfirmed") + words("dataset.save.check"));
  assert.equal(await evaluate(`document.querySelector('${first}').value`), "9");
  const checkAction = async (width: number, touch: boolean) => {
    // The isolated plugin can have a separate input target from the surrounding workbench.
    const emulation = { enabled: touch, maxTouchPoints: 1 };
    await command("Emulation.setTouchEmulationEnabled", emulation, sessionId);
    await frameCommand("Emulation.setTouchEmulationEnabled", emulation);
    await waitFor(`matchMedia("(pointer: coarse)").matches === ${touch}`);
    const blocked = await evaluate(`(() => {
      const line = ${status}, about = line.closest('.plugin-stage-about').getBoundingClientRect();
      const button = line.querySelector('[data-save-retry]'), box = button.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      if (button.contains(hit) && (!${touch} || Math.min(box.width, box.height) >= 44) &&
          box.left >= Math.max(0, about.left) && box.right <= Math.min(innerWidth, about.right) &&
          line.scrollWidth <= line.clientWidth + 1 && box.top >= 0 && box.bottom <= innerHeight) return null;
      return { box: box.toJSON(), about: about.toJSON(), hit: hit?.outerHTML.slice(0, 160) };
    })()`);
    assert.equal(blocked, null, `the save check stays within its column and can be pressed at ${width}px`);
  };
  await checkAction(600, false);
  await browser.setViewport(390, 900);
  await waitFor("innerWidth <= 390");
  await checkAction(390, true);
  await browser.setViewport(600, 900);
  await waitFor("innerWidth > 390");
  await checkAction(600, false);
  await click("[data-save-retry]");
  await waitFor(`${foot}.includes('532') && !${status}.querySelector('[data-save-retry]')`);
  assert.equal(await evaluate(`document.querySelector('${first}').value`), "9");
  assert.equal(await evaluate("window.saves"), 1);
  await evaluate("window.loseAnswer = false");

  // A write which never reached the Host is sent once after the check.
  await evaluate("window.offline = true");
  await click(first);
  await write("10");
  await waitFor(`${status}.dataset.mwState === 'failed'`);
  assert.equal(Object.values((await stored()).rows[0]!.cells)[2], "9");
  await evaluate("window.offline = false");
  await click("[data-save-retry]");
  await waitFor(`${foot}.includes('533')`);
  assert.equal(await evaluate("window.saves"), 3);
  assert.equal(Object.values((await stored()).rows[0]!.cells)[2], "10");

  // DPRV-05 The original page cannot be turned while its replacement is in transit.
  await evaluate(`(() => {
    const original = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const answer = await original(url, init);
      if (new URL(url, 'http://plugin.invalid').searchParams.get("query") === "夜场") {
        window.molisWorkRequest = original;
        await new Promise(resolve => { window.releaseMatches = resolve; });
      }
      return answer;
    }, original);
  })()`);
  await click("[data-dataset-filter]");
  await frameCommand("Input.insertText", { text: "夜场" });
  await waitFor("typeof window.releaseMatches === 'function'");
  assert.equal(await evaluate("document.querySelector('[data-dataset-next]').disabled"), true);
  await evaluate("window.releaseMatches()");
  await waitFor(`${range} === '1–50 / 60'`);
  assert.ok(await evaluate(`${foot}.includes(${JSON.stringify(words("dataset.total.label-all", { count: "120" }))})`));
  await click("[data-dataset-next]");
  await waitFor(`${range} === '51–60 / 60' && document.querySelector('[data-dataset-next]').disabled`);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-dataset-row]')].map(row => row.querySelectorAll('[data-cell]')[3].value)"), Array(10).fill("夜场"));
  // A new row goes under the last one, with nothing filtered out.
  await click("[data-dataset-toolbar] [data-dataset-add-row]");
  await waitFor(`${range} === '101–121 / 121' && document.activeElement.matches('[data-dataset-row]:last-child [data-cell]')`);
  await frameCommand("Input.insertText", { text: "何川" });
  await waitFor(`${status}.dataset.mwState === 'saved'`);
  const table = await stored();
  assert.deepEqual([table.rows.length, Object.values(table.rows.at(-1)!.cells), Object.values(table.rows[0]!.cells)], [121, ["何川", "", "", ""], ["青禾社区放映志愿者小组联络处", "2026-12-18", "10", "夜场"]]);
});

test("Dataset edits one field, inserts across a page boundary and previews history before restoring it", { timeout: 100_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["dataset"], requireChrome: true });
  assert.ok(browser);
  const { origin, projectId, web, command, sessionId, navigate } = browser;
  const base = `/projects/${projectId}/api/plugins/${DATASET_PLUGIN_ID}/datasets`;
  const { dataset } = await web.post<{ dataset: DatasetRecord }>(base, { title: "Materials" });
  const path = `${base}/${dataset.id}`;
  const csv = "Item,Count,Area,Contact,Date\n" + Array.from({ length: 53 }, (_, i) => `Stand ${i + 1},2,North,Lee,2026-12-30`).join("\n");
  await web.post(path + "/import-csv", { csv });
  await web.post(path + "/versions", { note: "First count" });
  const stored = async () => (await web.get<{ dataset: DatasetRecord }>(path)).dataset;
  const before = await stored(), item = before.columns[0]!.id, count = before.columns[1]!.id;
  const { click, waitFor, frameCommand, evaluate } = await pluginFrameBrowser(t, browser, DATASET_PLUGIN_ID);
  await browser.setViewport(1024, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${DATASET_PLUGIN_ID}` }, sessionId));
  await click(`[data-dataset-id="${dataset.id}"]`);
  const value = "[data-dataset-row] input[type=number]", status = "document.querySelector('[data-dataset-editor-status]')";
  const type = async (text: string) => {
    await evaluate("document.activeElement.select()");
    await frameCommand("Input.insertText", { text });
  };
  await click(value);
  await type("8");
  await click(".dataset-revisions [data-sheet-undo]");
  assert.equal(await evaluate(`document.querySelector('${value}').value`), "2");
  await click(".dataset-revisions [data-sheet-redo]");
  await waitFor(`${status}.dataset.mwState === 'saved'`);
  assert.equal((await stored()).rows[0]!.cells[count], "8");

  // Restoring the original text to a now numeric column must not let the browser save an empty string.
  const firstCell = "[data-dataset-row] [data-cell]";
  await click(firstCell);
  await type("15");
  const setKind = async (kind: "text" | "number") => {
    await click("[data-dataset-column] [data-column-name]");
    await waitFor("document.querySelector('[data-column-type]').closest('form').matches(':popover-open')");
    await evaluate(`(() => { const select = document.querySelector('[data-column-type]'); select.value = '${kind}'; select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await click(".dataset-column-editor [type=submit]");
    await waitFor(`${status}.dataset.mwState === 'saved' && document.querySelector('[data-dataset-column]').dataset.kind === '${kind}'`);
  };
  await setKind("number");
  assert.equal(await evaluate(`document.querySelector('${firstCell}').type`), "number");
  await click(".dataset-revisions [data-sheet-undo]");
  await waitFor(`${status}.dataset.mwState === 'saved' && document.querySelector('${firstCell}').value === 'Stand 1'`);
  assert.equal((await stored()).rows[0]!.cells[item], "Stand 1");
  await click(".dataset-revisions [data-sheet-redo]");
  await waitFor(`${status}.dataset.mwState === 'saved' && document.querySelector('${firstCell}').type === 'number'`);
  assert.equal((await stored()).rows[0]!.cells[item], "15");
  await click(".dataset-revisions [data-sheet-undo]");
  await setKind("text");

  await click("[data-dataset-column] [data-column-name]");
  await waitFor("document.activeElement.matches('[data-column-draft]')");
  await type("Material");
  await click(".dataset-column-editor [type=submit]");
  await waitFor(`${status}.dataset.mwState === 'saved' && document.querySelector('[data-column-name]').textContent === 'Material'`);
  assert.equal((await stored()).columns[0]!.name, "Material");

  await click("[data-dataset-row]:last-child [data-row-actions]");
  await click("[data-dataset-row]:last-child [data-row-insert]");
  await waitFor("document.querySelectorAll('[data-dataset-row]').length === 4 && document.activeElement.matches('[data-dataset-row]:first-child [data-cell]')");
  assert.equal(await evaluate("document.querySelector('[data-dataset-row]:nth-child(2) [data-cell]').value"), "Stand 51");
  await type("New stand");
  await click("[data-dataset-previous]");
  await waitFor("document.querySelector('[data-dataset-row]:last-child [data-cell]').value === 'Stand 50'");
  await click("[data-dataset-next]");
  await waitFor("document.querySelector('[data-dataset-row] [data-cell]').value === 'New stand'");
  const after = await stored();
  assert.equal(after.rows[50]!.cells[item], "New stand");
  assert.deepEqual(after.rows.filter((_, i) => i !== 50).map(r => r.id), before.rows.map(r => r.id));
  await click("[data-open-history]");
  await click("[data-version-preview]");
  await waitFor("document.querySelector('.dataset-preview')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelector('.dataset-preview tbody td').textContent"), "Stand 1");
  assert.deepEqual(await stored(), after, "merely looking changes nothing");
  await click("[data-dataset-rollback]");
  await waitFor("document.querySelector('[data-dataset-table]').checkVisibility() && document.querySelector('[data-column-name]').textContent === 'Item'");
  assert.deepEqual((await stored()).rows.map(row => row.cells), before.rows.map(row => row.cells));

  await browser.setViewport(390, 900);
  await waitFor("innerWidth <= 390 && document.querySelector('[data-filter-toggle]').checkVisibility()");
  const first = "document.querySelector('[data-dataset-row] td:nth-child(2)').getBoundingClientRect().left";
  const left = await evaluate<number>(first);
  await click("[data-scroll-columns='1']");
  await waitFor("document.querySelector('.dataset-table-wrap').scrollLeft > 0");
  assert.equal(await evaluate(first), left, "the row name stays in view while the other columns move");
  assert.ok(await evaluate(`(() => {
    const cells = document.querySelector('[data-dataset-row]').cells;
    return Math.abs(cells[1].getBoundingClientRect().right - cells[3].getBoundingClientRect().left) < 1;
  })()`), "one press reveals a whole column beside the frozen name");
  await click("[data-filter-toggle]");
  await frameCommand("Input.insertText", { text: "Stand 53" });
  await waitFor("document.querySelector('[data-dataset-row] [data-cell]').value === 'Stand 53'");
  await click("[data-dataset-view=groups]");
  await waitFor("document.querySelector('.dataset-groups tfoot td:last-child')?.textContent === '106'");
});
