import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import type { AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { SCHEDULE_PLUGIN_ID } from "@molis-ai/molis-work-plugin-schedule";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { markNativeWindow } from "./fixtures/native-window.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const act = (name: string) => `[data-schedule-act="${name}"]`;

// Decision 129 ⑨: the person chooses who makes a task's changes, is asked once whether work may go there, and a time then hands it on with nobody there.
test("a task's changes go to the plugin the person chose: they are asked once on the page, and a run hands the work to Coding and checks it", { timeout: 400_000 }, async t => {
  const CHECKED = "按钮已经是蓝色，我核对过。", handing = { name: "delegate-work", input: { title: "登录页按钮", brief: "按钮不是蓝色就改成蓝色", acceptance: "按钮是蓝色的", role: `plugin:${CODING_PLUGIN_ID}/builder` } };
  let handed = false, asked = false, changed = false;
  const home = await codingProductHost(t, request => {
    const tools = request.tools?.map(tool => tool.name) ?? [];
    if (!tools.length) return cogniaModelResponse("{}");
    if (!tools.includes("check-delegated-work")) {
      if (!asked) { asked = true; return cogniaScriptedResponse({ name: "ask-user", input: { purpose: "person", why: "悬停时要不要深一点？" } }); }
      changed = true; return cogniaModelResponse("改好了。");
    }
    if (!handed) { handed = true; return cogniaScriptedResponse(handing); }
    return cogniaModelResponse(changed ? CHECKED : "交给 Coding 了。");
  }, { plugins: [CODING_PLUGIN_ID, SCHEDULE_PLUGIN_ID], memoryExtractAside: true });
  const project = home.project.project_id;
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), lang = process.env.MOLIS_WORK_SHOT_LANG ?? "zh";
    assert.ok(lang === "zh" || lang === "en" || lang === "ja");
    const say = pageText(lang, "schedule");
    const shot = async (name: string) => {
      if (!shouldSaveReviewScreenshots()) return;
      for (const theme of ["dark", "light"]) {
        await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] });
        await page.wait(`getComputedStyle(document.body).colorScheme.includes(${JSON.stringify(theme)})`);
        await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `schedule-hands-${name}-${lang}-${theme}.png`));
      }
    };
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, SCHEDULE_PLUGIN_ID);
    await page.command("Page.enable");
    await markNativeWindow(browser.command.bind(browser), page.sessionId);
    await page.command("Page.navigate", { url: home.origin + `/locale?lang=${lang}&next=` + encodeURIComponent(`/projects/${project}/?openPlugin=${SCHEDULE_PLUGIN_ID}`) });
    await frame.waitFor(`document.querySelector('${act("new")}')?.checkVisibility()`, 90_000);
    assert.equal(await page.evaluate("globalThis.molisWorkNativeDesktop"), true, "opened in the desktop window");
    await frame.click(act("new"));
    await frame.waitFor(`document.querySelector('${act("by-hand")}, [data-schedule-form]')`, 20_000);
    if (await frame.evaluate(`!document.querySelector('[data-schedule-form]')`)) await frame.click(act("by-hand"));
    const field = (name: string) => `document.querySelector('[data-schedule-form]').elements.namedItem("${name}")`;
    await frame.waitFor(`document.querySelector('[data-schedule-form]') && ${field("hand")}`, 30_000);
    assert.deepEqual(await frame.evaluate(`[...${field("hand")}.options].map(option => [option.value, option.textContent])`), [["", say("schedule.form.hand-none")], [CODING_PLUGIN_ID, "Coding"]]);
    await frame.evaluate(`(() => { ${field("instructions")}.value = "检查登录页按钮，不是蓝色就改成蓝色"; ${field("title")}.value = "每晚检查按钮"; ${field("hand")}.value = ${JSON.stringify(CODING_PLUGIN_ID)}; ${field("hand")}.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    assert.equal(await frame.evaluate(`${field("instructions")}.value`), "检查登录页按钮，不是蓝色就改成蓝色", "choosing somebody keeps what was written");
    await shot("form");
    await frame.click(act("save"));

    // The task is there, and the card at the head of the page offers the lasting yes alone.
    const always = "[data-agent-review-approve][data-agent-review-remember]", hand = "document.querySelector('.sch-hand')?.textContent.trim()";
    await page.wait(`document.querySelector('${always}')?.checkVisibility()`, { timeoutMs: 30_000 });
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-agent-review-approve]:not([data-agent-review-remember])').length`), 0);
    await frame.waitFor(`${hand} === ${JSON.stringify(say("schedule.hand.asking"))}`, 15_000);
    await shot("card");
    await page.viewport(390, 844);
    await shot("card-narrow");
    // The outstanding save needs the person's answer. Cancel quitting and answer the original card.
    assert.equal(await page.evaluate('globalThis.molisWorkQuit("start", true)'), "waiting");
    await page.wait('globalThis.molisWorkQuit("status", true) === "ask"', { timeoutMs: 20_000 });
    const again = "[data-page-dialog=confirm][open]";
    const choices = await page.evaluate<string[]>(`[...document.querySelectorAll('${again} footer button')].filter(b => b.checkVisibility()).map(b => b.innerText)`);
    assert.deepEqual(choices, [say("workbench.native-tray.quit-confirm-cancel"), say("workbench.quit.wait"), say("workbench.quit.anyway")]);
    await shot("quit-narrow");
    await page.click(`${again} footer button[type=button]:first-child`);
    await page.wait('globalThis.molisWorkQuit("status", true) === "stay"');
    await page.evaluate('globalThis.molisWorkQuit("resume", true)');
    await frame.waitFor("!document.body.inert");
    assert.equal(await frame.evaluate(hand), say("schedule.hand.asking"));
    await page.viewport(1440, 900);
    await page.click(always);
    // A lasting yes reaches past the card it stands on, so the Host asks once more in its own box. Nothing is allowed before that.
    await page.wait(`document.querySelector('${again} [type=submit]')?.checkVisibility()`, { timeoutMs: 15_000 });
    assert.equal(await frame.evaluate(hand), say("schedule.hand.asking"));
    await shot("again");
    await page.click(`${again} [type=submit]`);
    await frame.waitFor(`${hand} === ${JSON.stringify(say("schedule.hand.to", { plugin: "Coding" }))}`, 30_000);
    await page.wait(`!document.querySelector('${always}')`, { timeoutMs: 15_000 });
    await shot("let");

    // Nobody presses anything on the page from here on: it stays open on the task and says by itself how the run goes.
    await frame.click(act("run"));
    await frame.click('dialog[data-page-dialog="confirm"] button[type="submit"]');
    await frame.waitFor("document.querySelector('[data-schedule-work]')", 30_000);
    const work_id = await frame.evaluate<string>("document.querySelector('[data-schedule-work]').dataset.scheduleWork");
    // What Coding asks stops the run as well, though the conversation the time opened is not the one that asks.
    await frame.waitFor(`document.querySelector('.sch-results')?.textContent.includes(${JSON.stringify(say("schedule.run.waiting"))})`, 60_000);
    await shot("waiting");
    const read = (id: string) => home.web.get<AssistantWorkView>(`/projects/${project}/api/assistant/works/${id}`), part = (await read(work_id)).delegated![0]!.work_id;
    const round = (await read(part)).rounds.at(-1)!, question = round.awaiting_input[0]!;
    await home.web.post(`/projects/${project}/api/assistant/works/${part}/answer`, { run_id: round.run_id, pending_id: question.pending_id, pending_revision: question.pending_revision, text: "深一点" });
    // The round waits for the part and goes on itself where that is quick, and the Host begins another where it is not: either way what is said last comes after the check.
    let view!: AssistantWorkView;
    const said = () => view.rounds.at(-1)?.turns.filter(turn => turn.kind === "assistant").at(-1)?.text;
    for (const end = Date.now() + 150_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 200))) {
      view = await read(work_id);
      if (view.work.state === "completed" && said() === CHECKED) break;
    }
    assert.deepEqual([view.work.state, said(), view.reviews.length, view.delegated?.map(part => [part.title, part.state])], ["completed", CHECKED, 0, [["登录页按钮", "completed"]]]);
    await frame.waitFor(`document.querySelector('.sch-results')?.textContent.includes(${JSON.stringify(CHECKED)}) && ${hand} === ${JSON.stringify(say("schedule.hand.to", { plugin: "Coding" }))}`, 30_000);
    assert.ok((await frame.evaluate<string>("document.querySelector('.sch-results').textContent")).includes(say("schedule.run.succeeded")));
    await shot("ran");
  } finally { await browser.close(); }
});
