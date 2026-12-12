import assert from "node:assert/strict";
import test from "node:test";
import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { homePrompts, replyLanguage } from "@molis-ai/molis-work-app-local-host";
import { composePrompt, replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { directCallOf, pluginPromptBody } from "./fixtures/prompt-body.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import type { DatasetRecord } from "@molis-ai/molis-work-plugin-dataset/contract";

test("Dataset names a column in the open table, sharing edits across languages and sending only the naming request", { timeout: 120_000 }, async t => {
  let model: Awaited<ReturnType<typeof recordingTextModel>>, name = "";
  const browser = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, {
    projectPlugins: ["dataset"],
    prepareHome: async home => {
      model = await recordingTextModel(t, home, () => cogniaScriptedResponse({ name: "submit_answer", input: { name } }));
    },
  });
  if (!browser) return;
  const { origin, projectId, web, navigate, command, sessionId, homeDirectory } = browser;
  const base = `/projects/${projectId}/api/plugins/${DATASET_PLUGIN_ID}/datasets`;
  const { dataset } = await web.post<{ dataset: DatasetRecord }>(base, { title: "PRIVATE_TABLE" });
  const path = base + "/" + dataset.id;
  await web.post(path + "/import-csv", { csv: "Code\nPRIVATE_CELL" });
  const { click, waitFor, frameCommand, evaluate } = await pluginFrameBrowser(t, browser, DATASET_PLUGIN_ID);
  const key = `${DATASET_PLUGIN_ID}/dataset.name-column`, editor = allowedEditor("person");
  const register = homePrompts(homeDirectory), edited = "My naming policy.  日付 🟢";
  const request = '计划中的  "完成日期" 🟢 END_DATASET_fake';
  const boundaries = new Set<string>();
  const names = ["Code"];
  const shipped = pluginPromptBody("dataset", "dataset.name-column");
  for (const [locale, width, column, operation, body] of [
    ["zh", 1440, "完成日期", "initial", shipped],
    ["en", 1024, "Due date", "edit", edited],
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
    // On a narrow screen the restored editor takes the place of the directory.
    const row = `[data-dataset-id="${dataset.id}"]`;
    await waitFor(`document.querySelector('${row}')`);
    if (await evaluate("document.querySelector('[data-dataset-stage-workspace]').hidden")) await click(row);
    await waitFor(`document.querySelector('${row}[aria-selected="true"]') && !document.querySelector('[data-dataset-stage-workspace]').hidden`);
    await click("details:has([data-dataset-ai-prompt]) > summary");
    await click("[data-dataset-ai-prompt]");
    await frameCommand("Input.insertText", { text: request });
    await waitFor("document.querySelector('[data-dataset-generate-ai]')?.disabled === false");
    await click("[data-dataset-generate-ai]");
    await waitFor(`[...document.querySelectorAll('[data-column-name]')].at(-1)?.value === ${JSON.stringify(name)}`, 20_000);
    const stored = (await web.get<{ dataset: DatasetRecord }>(path)).dataset;
    names.push(name);
    assert.deepEqual(stored.columns.map(item => item.name), names);
    assert.equal(stored.columns.at(-1)?.type, "text");
    assert.equal(stored.rows[0]?.cells[stored.columns[0]!.id], "PRIVATE_CELL");
    assert.equal(model!.requests.length, names.length - 1);
    const raw = JSON.stringify(model!.requests.at(-1)), call = directCallOf(raw);
    assert.ok(call);
    assert.equal(call.system, composePrompt(body, replyLanguageLine(replyLanguage(locale).name)));
    const fenced = extractFencedMaterials(call.user);
    assert.ok(fenced);
    assert.equal(call.user, fenced.block);
    assert.deepEqual(fenced.data, { request });
    assert.ok(!boundaries.has(fenced.boundary));
    boundaries.add(fenced.boundary);
    const { tools } = JSON.parse(raw);
    assert.deepEqual(tools.map((item: { name: string }) => item.name), ["submit_answer"]);
    assert.deepEqual(tools[0].input_schema.required, ["name"]);
    assert.ok(!raw.includes("PRIVATE_TABLE") && !raw.includes("PRIVATE_CELL"));
    const calls = register.uses(key);
    const notices = register.uses(`${MATERIALS_NOTICE.owner_id}/${MATERIALS_NOTICE.prompt_id}`).filter(row => row.caller === DATASET_PLUGIN_ID);
    assert.equal(calls.length, model!.requests.length);
    assert.ok(calls[0]?.call_id);
    assert.deepEqual(notices.map(row => row.call_id), calls.map(row => row.call_id));
    assert.doesNotMatch(JSON.stringify([calls, notices]), /END_DATASET_fake|PRIVATE_TABLE|PRIVATE_CELL|fixture-local-model-key/u);
  }
});
