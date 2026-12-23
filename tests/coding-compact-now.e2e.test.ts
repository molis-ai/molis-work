import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { asideReply } from "./fixtures/background-calls.js";
import { CODING_OPEN } from "./fixtures/coding-composer.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { compactionAnswer } from "./fixtures/compaction.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

// Decision 118: tidying the context happens when the person asks, in place. The page says what is going on and what came of it.
test("115-2A: the context panel tidies an idle conversation at once and says so; the next turn's own figure takes over", { timeout: 240_000 }, async t => {
  const summary = Promise.withResolvers<void>();
  let read = false;
  const home = await codingProductHost(t, async request => {
    const aside = asideReply(JSON.stringify(request));
    if (aside) return cogniaModelResponse(aside);
    if (compactionAnswer(request as never) !== undefined) { await summary.promise; return cogniaModelResponse("The notes list every seat."); }
    if (read) return cogniaModelResponse("Every seat is listed.");
    read = true;
    return cogniaScriptedResponse({ name: "read", input: { path: "seats.txt" } });
  }, { memoryExtractAside: true });
  t.after(() => summary.resolve());
  await writeFile(join(home.directory, "seats.txt"), "row A, seat 1, free\n".repeat(600));
  const project = home.project.project_id, api = "/api/plugins/" + CODING_PLUGIN_ID, lang = "zh" as const, words = pageText(lang, "coding");
  const { session } = await home.web.post<{ session: { session_id: string } }>("/projects/" + project + api + "/sessions", { title: "Seats" });
  const round = async (task: string) => {
    const started = await home.call<{ run: { ref: AgentRunRef } }>(project, api + "/sessions/" + session.session_id + "/runs", {
      task, intent: "discuss", workspace_id: home.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal((await home.ended(started.body.run.ref)).phase, "completed");
  };
  await round("Read the seats.");

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const shot = async (name: string) => {
      if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `115-2a-${name}.png`));
    };
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const host = { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const frame = await pluginFrameBrowser(t, host, CODING_PLUGIN_ID);
    await page.command("Page.navigate", { url: home.origin + `/locale?lang=${lang}&next=` + encodeURIComponent("/projects/" + project + "/?openPlugin=" + CODING_PLUGIN_ID) });
    const link = '[data-coding-session="' + session.session_id + '"]';
    await frame.waitFor(`document.querySelector(${JSON.stringify(link)})?.checkVisibility()`, 90_000);
    await frame.click(link);
    await page.wait(CODING_OPEN, { timeoutMs: 30_000 });

    const panel = `document.querySelector("[data-coding-meter-panel]")`, button = `[...${panel}.querySelectorAll("button")].find(one => one.className.includes("mw-btn--ghost"))`;
    await frame.waitFor(`document.querySelector("[data-coding-meter]")?.dataset.available === "true"`, 30_000);
    await frame.evaluate(`document.querySelector("[data-coding-meter-toggle]").click()`);
    await frame.waitFor(`${panel}.checkVisibility() && ${button}?.textContent === ${JSON.stringify(words("coding.meter.compact"))}`, 10_000);
    await shot("panel");
    const budget = `${panel}.querySelector(".coding-meter-budget input")`;
    await frame.evaluate(`(() => { const input = ${budget}; input.value = "12"; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await frame.evaluate(`${button}.click()`);
    // It waits for the model: the button says so and cannot be pressed twice.
    await frame.waitFor(`${button}?.disabled && ${button}.textContent === ${JSON.stringify(words("coding.meter.compact-doing"))}`, 10_000);
    await shot("doing");
    summary.resolve();
    await frame.waitFor(`${panel}.textContent.includes(${JSON.stringify(words("coding.meter.compacted"))}) && !${button}.disabled`, 30_000);
    assert.equal(await frame.evaluate(`document.querySelector("[data-coding-meter-label]").textContent`), words("coding.meter.compacted-label"));
    assert.ok(await frame.evaluate(`document.body.textContent.includes(${JSON.stringify(words("coding.meter.compact-done"))})`), "the page says what came of it");
    assert.equal(await frame.evaluate(`document.querySelectorAll("[data-coding-turns] [data-kind=user]").length`), 1, "nothing was added to the conversation");
    assert.equal(await frame.evaluate(`${budget}.value`), "12", "a budget being typed is still there");
    await shot("done");

    await round("Is seat 1 free?");
    await frame.waitFor(`!${panel}.textContent.includes(${JSON.stringify(words("coding.meter.compacted"))})`, 30_000);
  } finally { await browser.close(); }
});
