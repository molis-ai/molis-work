import assert from "node:assert/strict";
import test from "node:test";
import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { captureHostLog, homePrompts, replyLanguage, type HostLogEntry } from "@molis-ai/molis-work-app-local-host";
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
    prepareHome: async home => {
      model = await recordingTextModel(t, home, () => invalid || cogniaScriptedResponse({ name: "submit_answer", input: { name } }));
    },
  });
  if (!browser) return;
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
    // On a narrow screen the restored editor takes the place of the directory.
    const row = `[data-dataset-id="${dataset.id}"]`;
    await waitFor(`document.querySelector('${row}')`);
    if (await evaluate("document.querySelector('[data-dataset-stage-workspace]').hidden")) await click(row);
    await waitFor(`document.querySelector('${row}[aria-selected="true"]') && !document.querySelector('[data-dataset-stage-workspace]').hidden`);
    assert.equal(await evaluate("document.querySelector('[data-dataset-artifact-bar]').textContent.trim()"), words("dataset.fixed.save"));
    assert.equal(await evaluate("document.querySelector('[data-dataset-snapshot]').textContent.trim()"), words("dataset.version.save"));
    assert.equal(await evaluate("!!document.querySelector('.dataset-prompt label [data-dataset-ai-prompt]')"), true);
    assert.equal(await evaluate("document.querySelector('[data-dataset-generate]').closest('label')"), null);
    await click("details:has([data-dataset-ai-prompt]) > summary");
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

test("Dataset builds its empty table in the frame, confirms a paste and filters the imported rows", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["dataset"] });
  assert.ok(browser);
  const { origin, projectId, command, sessionId, navigate } = browser;
  const { click, waitFor, frameCommand, evaluate } = await pluginFrameBrowser(t, browser, DATASET_PLUGIN_ID);
  const next = encodeURIComponent(`/projects/${projectId}/?openPlugin=${DATASET_PLUGIN_ID}`);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=zh&next=${next}` }, sessionId));
  await browser.surfaceReady(DATASET_PLUGIN_ID);
  await click('[data-dataset="directory"] .tree-create[data-dataset-new]');
  await waitFor("document.querySelector('[data-dataset-table-empty] .dataset-ghost')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelector('.dataset-identity [data-dataset-description]').placeholder"), "可选");
  for (const button of ["add-column", "import-file", "paste-open"]) {
    assert.ok(await evaluate(`document.querySelector('[data-dataset-table-empty] [data-dataset-${button}]').checkVisibility()`));
  }
  assert.equal(await evaluate("!!document.querySelector('[data-dataset-column-name],[data-dataset-column-type]')"), false);
  await click("[data-dataset-paste-open]");
  await waitFor("document.activeElement.matches('[data-dataset-csv]')");
  assert.equal(await evaluate("document.querySelector('.dataset-panel summary span').textContent"), "导入 CSV（会覆盖当前表）");
  await frameCommand("Input.insertText", { text: "列\nA\nB\nC\nD\nE\nF\nG\nH" });
  await click("[data-dataset-import]");
  await waitFor("document.querySelector('[data-dataset-confirm]').open");
  await click("[data-dataset-confirm] [data-confirm-ok]");
  await waitFor("document.querySelector('input[type=search][data-dataset-filter]').checkVisibility()");
  await click("[data-dataset-filter]");
  await frameCommand("Input.insertText", { text: "ZZ" });
  await waitFor("document.querySelector('[data-dataset-filter-empty]').checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-dataset-filter-empty]').textContent"), "没有匹配的格子");
});
