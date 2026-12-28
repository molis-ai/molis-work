import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { asideReply } from "./fixtures/background-calls.js";
import { CODING_OPEN } from "./fixtures/coding-composer.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const TODO = builtinPluginUuid("todo");

test("what Coding changed without asking stands under its answer with one press that takes it back, in a wide and a narrow page", { timeout: 240_000 }, async t => {
  const make = (title: string) => ({ name: "change-reversible", input: { capability_id: "todo.items.create", provider_id: TODO, input: { title } } }), steps = [make("补上退款金额校验"), make("把退款说明发给客服看一遍")];
  const home = await codingProductHost(t, request => {
    const aside = asideReply(JSON.stringify(request)), step = aside ? undefined : steps.shift();
    return aside ? cogniaModelResponse(aside) : step ? cogniaScriptedResponse(step) : cogniaModelResponse("两条都记好了。");
  }, { plugins: [CODING_PLUGIN_ID, TODO], memoryExtractAside: true });
  const project = home.project.project_id, api = "/api/plugins/" + CODING_PLUGIN_ID;
  const { session } = await home.web.post<{ session: { session_id: string } }>("/projects/" + project + api + "/sessions", { title: "退款校验" });
  const started = await home.call<{ run: { ref: AgentRunRef } }>(project, api + "/sessions/" + session.session_id + "/runs", {
    task: "把退款要做的两件事记到待办", intent: "execute", workspace_id: home.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  await home.ended(started.body.run.ref);

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), lang = process.env.MOLIS_WORK_SHOT_LANG ?? "zh";
    assert.ok(lang === "zh" || lang === "en" || lang === "ja");
    const say = pageText(lang, "todo"), action = say("todo.directory.name") + " · " + say("todo.actions.items-create.title");
    const shot = async (name: string) => {
      if (!shouldSaveReviewScreenshots()) return;
      for (const theme of ["dark", "light"]) {
        await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] });
        await page.wait(`getComputedStyle(document.body).colorScheme.includes(${JSON.stringify(theme)})`);
        await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `coding-undo-${name}-${lang}-${theme}.png`));
      }
    };
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, CODING_PLUGIN_ID);
    await page.command("Page.navigate", { url: home.origin + `/locale?lang=${lang}&next=` + encodeURIComponent("/projects/" + project + "/?openPlugin=" + CODING_PLUGIN_ID) });
    const link = '[data-coding-session="' + session.session_id + '"]', rows = `[...document.querySelectorAll('[data-reading-key^="undo:"]')]`;
    await frame.waitFor(`document.querySelector(${JSON.stringify(link)})?.checkVisibility()`, 90_000);
    await frame.click(link);
    await page.wait(CODING_OPEN, { timeoutMs: 30_000 });
    await frame.waitFor(`${rows}.length === 2 && ${rows}.every(row => row.checkVisibility() && row.querySelector('[data-agent-undo]'))`, 30_000);
    await shot("wide");
    assert.deepEqual(await frame.evaluate(`${rows}.map(row => [row.querySelector('.mw-made__verb').textContent, row.querySelector('.mw-made__name').textContent, row.querySelector('[data-agent-undo]').textContent.trim()])`),
      ["补上退款金额校验", "把退款说明发给客服看一遍"].map(what => [say("common.reading.changed"), say("common.reading.change-of", { action, what }), say("common.reading.undo")]));
    await frame.click("[data-agent-undo]");
    await frame.waitFor(`!${rows}[0].querySelector('[data-agent-undo]') && ${rows}[1].querySelector('[data-agent-undo]')`, 15_000);
    assert.equal(await frame.evaluate(`${rows}[0].querySelector('.mw-made__verb').textContent`), say("common.reading.undone"));
    await shot("undone");
    await page.viewport(360, 780);
    await frame.waitFor(`${rows}.every(row => { const at = row.getBoundingClientRect(); return at.left >= 0 && at.right <= innerWidth; })`, 15_000);
    await shot("narrow");
  } finally { await browser.close(); }
});
