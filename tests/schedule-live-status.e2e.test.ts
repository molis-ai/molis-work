import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { SCHEDULE_PLUGIN_ID, scheduleActions } from "@molis-ai/molis-work-plugin-schedule";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { scheduleHome } from "./fixtures/schedule-home.js";

const act = (name: string) => `[data-schedule-act="${name}"]`, field = (name: string) => `document.querySelector('[data-schedule-form]').elements.namedItem("${name}")`;

test("117-2 a Schedule page left open says by itself that a run goes on, waits for the person, is done and failed, and leaves what is being written alone", { timeout: 240_000 }, async t => {
  // Each of the rounds' calls to the model is answered when the test says so: the page has to follow, nothing on it is pressed.
  const answers = Array.from({ length: 3 }, () => Promise.withResolvers<Response>());
  const f = await scheduleHome(t, { answer: turn => answers[turn - 1]!.promise }), project = f.project.project_id, say = pageText("zh", "schedule");
  const task = await f.create({ at: new Date(Date.now() + 3 * 86_400_000).toISOString() });
  const browser = await ChromeHarness.start(f.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, SCHEDULE_PLUGIN_ID);
    await page.command("Page.navigate", { url: `${f.origin}/locale?lang=zh&next=${encodeURIComponent(`/projects/${project}/?openPlugin=${SCHEDULE_PLUGIN_ID}`)}` });
    await frame.waitFor(`document.querySelector('[data-schedule-row="${task.id}"]')?.checkVisibility()`, 90_000);
    await frame.click(act("new"));
    await frame.waitFor(`document.querySelector('${act("by-hand")}, [data-schedule-form]')`, 20_000);
    if (await frame.evaluate(`!document.querySelector('[data-schedule-form]')`)) await frame.click(act("by-hand"));
    await frame.waitFor("document.querySelector('[data-schedule-form]')", 20_000);
    await frame.evaluate(`(() => { ${field("title")}.value = "月报"; const words = ${field("instructions")}; words.value = "整理当月进展"; words.focus(); words.setSelectionRange(2, 4); window.stayed = words; })()`);
    const says = async (key: "running" | "waiting" | "succeeded" | "failed") => {
      await frame.waitFor(`document.querySelector('[data-schedule-row="${task.id}"] .sch-last')?.textContent.includes(${JSON.stringify(say(`schedule.run.${key}`))})`, 30_000);
      assert.deepEqual(await frame.evaluate(`(() => { const words = ${field("instructions")}; return [${field("title")}.value, words.value, words === window.stayed, document.activeElement === words, words.selectionStart, words.selectionEnd]; })()`),
        ["月报", "整理当月进展", true, true, 2, 4], key);
    };

    await f.client.invoke(f.person, scheduleActions.run, { id: task.id });
    await says("running");
    answers[0]!.resolve(cogniaScriptedResponse({ name: "ask-user", input: { why: "约复盘会", questions: [{ id: "minutes", type: "number", prompt: "时长", min: 15, max: 120, integer: true, unit: "分钟" }] } }));
    await says("waiting");
    const work_id = (await f.item(task.id)).runs[0]!.work_id!, round = (await f.web.get<AssistantWorkView>(`/projects/${project}/api/assistant/works/${work_id}`)).rounds.at(-1)!, question = round.awaiting_input[0]!;
    await f.web.post(`/projects/${project}/api/assistant/works/${work_id}/answer`, { run_id: round.run_id, pending_id: question.pending_id, pending_revision: question.pending_revision, answers: [{ question: 0, value: 45 }] });
    await says("running");
    answers[1]!.resolve(cogniaModelResponse("约好了。"));
    await says("succeeded");

    await f.client.invoke(f.person, scheduleActions.run, { id: task.id });
    await says("running");
    answers[2]!.resolve(Response.json({ type: "error", error: { type: "invalid_request_error", message: "refused" } }, { status: 400 }));
    await says("failed");
  } finally {
    for (const left of answers) left.resolve(cogniaModelResponse("好了。"));
    await browser.close();
  }
});
