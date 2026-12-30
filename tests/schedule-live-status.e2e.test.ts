import assert from "node:assert/strict";
import test from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { SCHEDULE_PLUGIN_ID, scheduleActions, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { personOf } from "./fixtures/schedule-home.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

const act = (name: string) => `[data-schedule-act="${name}"]`, field = (name: string) => `document.querySelector('[data-schedule-form]').elements.namedItem("${name}")`;

test("117-2 a Schedule page left open says by itself that a run goes on, is done and failed, and leaves what is being written alone", { timeout: 240_000 }, async t => {
  // Each of the rounds' calls to the model is answered when the test says so: the page has to follow, nothing on it is pressed.
  const answers = Array.from({ length: 2 }, () => Promise.withResolvers<Response>());
  let asked = 0;
  const home = await codingProductHost(t, request => request.tools?.length ? answers[asked++]!.promise : cogniaModelResponse("{}"), { plugins: [SCHEDULE_PLUGIN_ID], memoryExtractAside: true });
  const project = home.project.project_id, say = pageText("zh", "schedule"), person = personOf(project);
  const client = typedActionClient(home.host.actionClient(molisWorkHostProjectReference({ databasePath: home.project.database_path, projectId: project })));
  const { item: task } = await client.invoke(person, scheduleActions.create, { title: "周一简报", instructions: "把这周的进展写成三句话的简报。", at: new Date(Date.now() + 3 * 86_400_000).toISOString() }) as { item: ScheduleItem };
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, SCHEDULE_PLUGIN_ID);
    await page.command("Page.navigate", { url: `${home.origin}/locale?lang=zh&next=${encodeURIComponent(`/projects/${project}/?openPlugin=${SCHEDULE_PLUGIN_ID}`)}` });
    await frame.waitFor(`document.querySelector('[data-schedule-row="${task.id}"]')?.checkVisibility()`, 90_000);
    await frame.click(act("new"));
    await frame.waitFor(`document.querySelector('${act("by-hand")}, [data-schedule-form]')`, 20_000);
    if (await frame.evaluate(`!document.querySelector('[data-schedule-form]')`)) await frame.click(act("by-hand"));
    await frame.waitFor("document.querySelector('[data-schedule-form]')", 20_000);
    await frame.evaluate(`(() => { ${field("title")}.value = "月报"; const words = ${field("instructions")}; words.value = "整理当月进展"; words.focus(); words.setSelectionRange(2, 4); window.stayed = words; })()`);
    const says = async (key: "running" | "succeeded" | "failed") => {
      await frame.waitFor(`document.querySelector('[data-schedule-row="${task.id}"] .sch-last')?.textContent.includes(${JSON.stringify(say(`schedule.run.${key}`))})`, 30_000);
      assert.deepEqual(await frame.evaluate(`(() => { const words = ${field("instructions")}; return [${field("title")}.value, words.value, words === window.stayed, document.activeElement === words, words.selectionStart, words.selectionEnd]; })()`),
        ["月报", "整理当月进展", true, true, 2, 4], key);
    };

    await client.invoke(person, scheduleActions.run, { id: task.id });
    await says("running");
    answers[0]!.resolve(cogniaModelResponse("约好了。"));
    await says("succeeded");

    await client.invoke(person, scheduleActions.run, { id: task.id });
    await says("running");
    answers[1]!.resolve(Response.json({ type: "error", error: { type: "invalid_request_error", message: "refused" } }, { status: 400 }));
    await says("failed");
  } finally {
    for (const left of answers) left.resolve(cogniaModelResponse("好了。"));
    await browser.close();
  }
});
