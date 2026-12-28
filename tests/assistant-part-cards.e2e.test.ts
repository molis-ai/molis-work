import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

// 117-2: whoever the Assistant hands a part to, what it needs from the person is answered in the conversation they are in.
test("Coding's approval and its question stand in the Assistant's conversation, say whose they are, and are answered there", { timeout: 240_000 }, async t => {
  const names = (request: { tools?: { name: string }[] }) => request.tools?.map(tool => tool.name) ?? [];
  const paint = { name: "run-command", input: { executable: "node", argv: ["-e", 'require("node:fs").writeFileSync("button.css", "blue")'] } };
  const steps = {
    assistant: [{ name: "delegate-work", input: { title: "登录页按钮", brief: "把登录页按钮改成蓝色", acceptance: "按钮是蓝色的", role: `plugin:${CODING_PLUGIN_ID}/builder` } }, "交给 Coding 了。", "它在等你回答颜色。", "按钮改好了，我核对过。"],
    coding: [paint, { ...paint, input: { executable: "node", argv: ["-e", 'require("node:fs").appendFileSync("button.css", "!")'] } }, { name: "ask-user", input: { purpose: "person", why: "悬停时要不要深一点？" } }, "按钮改成蓝色了。"],
  };
  const home = await codingProductHost(t, request => {
    if (!names(request).length) return cogniaModelResponse("{}");
    const next = steps[names(request).includes("check-delegated-work") ? "assistant" : "coding"].shift() ?? "好的。";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true });
  const project = home.project.project_id, css = join(home.directory, "button.css");
  const read = (id: string) => home.web.get<AssistantWorkView>(`/projects/${project}/api/assistant/works/${id}`);
  const { work: { work_id } } = await home.web.post<AssistantSendResult>(`/projects/${project}/api/assistant/send`, { text: "@Coding 把登录页按钮改成蓝色", request_id: randomUUID(), scope: project });

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), card = "[data-assistant-thread] .assistant-card--review[data-review]", approve = `${card} [data-assistant-decision=approve]`;
    const shot = async (name: string) => { if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `part-card-${name}.png`)); };
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${project}/`) });
    await page.wait("document.readyState === 'complete' && !!document.querySelector('[data-assistant-island]')", { timeoutMs: 60_000 });
    await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(work_id)} } }))`);
    // The hand-over itself, once.
    await page.wait(`document.querySelector(${JSON.stringify(approve)})?.checkVisibility()`, { timeoutMs: 60_000 });
    await page.click(`${approve}:not([data-assistant-remember])`);

    // Its command: the card is here, under whose it is, and nothing sends the person to another page for it.
    const from = `${card} [data-assistant-asked-from]`;
    await page.wait(`document.querySelector(${JSON.stringify(from)})?.checkVisibility()`, { timeoutMs: 60_000 });
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(from)}).textContent`), "Coding 处理「登录页按钮」时需要你确认");
    assert.deepEqual(await page.evaluate(`[document.querySelectorAll(${JSON.stringify(card)}).length, document.querySelectorAll("[data-ix-step-id^='work:']").length]`), [1, 0]);
    assert.equal(existsSync(css), false);
    await shot("approval-wide");
    await page.viewport(390, 844);
    await shot("approval-narrow");
    await page.viewport(1440, 900);
    const first = await page.evaluate<string>(`document.querySelector(${JSON.stringify(card)}).dataset.review`);
    await page.click(`${approve}:not([data-assistant-remember])`);

    // The next one is decided somewhere else, as on Coding's own page: the card here goes too, without a press on it.
    await page.wait(`(id => id && id !== ${JSON.stringify(first)})(document.querySelector(${JSON.stringify(card)})?.dataset.review)`, { timeoutMs: 60_000 });
    const [{ review_id, version } = assert.fail("no second card")] = (await read(work_id)).delegated_reviews ?? [];
    await home.web.post(`/projects/${project}/api/agent/reviews/decide`, { review_id, version, decision: "approve" });
    await page.wait(`!document.querySelector(${JSON.stringify(card)})`, { timeoutMs: 60_000 });

    // Then its question, in the same place.
    const ask = "[data-assistant-thread] [data-question]";
    await page.wait(`document.querySelector("${ask} textarea")?.checkVisibility()`, { timeoutMs: 60_000 });
    assert.equal(readFileSync(css, "utf8"), "blue!");
    assert.deepEqual(await page.evaluate(`[document.querySelector("${ask} [data-assistant-asked-from]").textContent, document.querySelectorAll(${JSON.stringify(card)}).length]`), ["Coding 处理「登录页按钮」时需要你确认", 0]);
    // What is in front of the person is not told them a second time: it counts as seen, and no banner says it again.
    const part = (await read(work_id)).delegated![0]!.work_id;
    await page.evaluate(`document.addEventListener("molis-work:attention", ({ detail }) => { globalThis.__told = detail.notifications?.items; }); document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"))`);
    await page.wait(`globalThis.__told?.some(one => one.work_id === ${JSON.stringify(part)} && one.waits && !one.unseen)`, { timeoutMs: 30_000 });
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.notice-banner')].map(one => one.textContent).filter(text => text.includes('登录页按钮'))"), []);
    await shot("question-wide");
    // The person is half way through the answer as the conversation goes on with something else: the card and what they typed stay as they are.
    await page.fill(`${ask} textarea`, "深");
    await page.evaluate(`(() => { globalThis.__typing = document.querySelector("${ask} textarea"); __typing.focus(); })()`);
    await home.web.post(`/projects/${project}/api/assistant/send`, { work_id, text: "现在到哪了？", request_id: randomUUID() });
    await page.wait(`document.querySelector("[data-assistant-thread]").innerText.includes("它在等你回答颜色。")`, { timeoutMs: 60_000 });
    assert.deepEqual(await page.evaluate(`[__typing.isConnected, __typing.value, document.activeElement === __typing, document.querySelectorAll("${ask}").length]`), [true, "深", true, 1]);
    await page.fill(`${ask} textarea`, "深一点");
    await page.click(`${ask} [data-ix-action=answer]`);
    await page.wait(`document.querySelector("[data-assistant-thread]").innerText.includes("按钮改好了，我核对过。") && !document.querySelector("${ask} textarea")`, { timeoutMs: 60_000 });
    const over = await read(work_id);
    assert.deepEqual([over.delegated!.map(part => part.state), over.delegated_reviews, over.work.state], [["completed"], undefined, "completed"]);
  } finally { await browser.close(); }
});
