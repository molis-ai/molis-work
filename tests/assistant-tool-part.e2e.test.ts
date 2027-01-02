import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { hand, toolPartsHome } from "./fixtures/tool-parts-home.js";

// 115-12: a part another AI tool on this computer does is seen, answered and stopped in the conversation that handed it out.
test("a part for Claude Code: the card says what goes there, what it asks stands in the conversation, and the person can look at it or stop it", { timeout: 300_000 }, async t => {
  const h = await toolPartsHome(t, [() => hand("ask"), () => "交给 Claude Code 了。做完我来核对。", () => "限流加好了。我看过改动，超过上限会提示「稍后再试」。",
    () => hand("slow", { title: "补上测试" }), () => "又交给它了。"]);
  const id = await h.say("@Claude Code 给报名接口加个限流"), browser = await ChromeHarness.start(h.f.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), thread = "[data-assistant-thread]", card = `${thread} .assistant-card--review[data-review]`, part = `${thread} [data-tool-part]`, once = `${card} [data-assistant-decision=approve]:not([data-assistant-remember])`;
    const shot = async (name: string) => { if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `tool-part-${name}.png`)); };
    const seen = (selector: string) => page.wait(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`, { timeoutMs: 60_000 });
    const text = (selector: string) => page.evaluate<string>(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`);
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.command("Page.navigate", { url: h.f.origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${h.project_id}/`) });
    await page.wait("document.readyState === 'complete' && !!document.querySelector('[data-assistant-island]')", { timeoutMs: 60_000 });
    await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(id)} } }))`);
    await seen(once);
    assert.match(await text(card), /将「限流」交给 Claude Code 处理[\s\S]*你自己的账号、额度与设置/u);
    await shot("hand-over");
    const first = await page.evaluate<string>(`document.querySelector(${JSON.stringify(card)}).dataset.review`);
    await page.click(once);

    await page.wait(`(id => id && id !== ${JSON.stringify(first)})(document.querySelector(${JSON.stringify(card)})?.dataset.review)`, { timeoutMs: 60_000 });
    await seen(part);
    assert.match(await text(part), /Claude Code 等待你批准/u);
    assert.match(await text(card), /npm test/u);
    await shot("asks");
    await page.viewport(390, 844);
    await shot("asks-narrow");
    await page.viewport(1440, 900);
    await page.click(once);
    await page.wait(`document.querySelector("${thread}").innerText.includes("限流加好了") && !document.querySelector("${part}")`, { timeoutMs: 60_000 });
    await shot("back");

    await h.say("再补上测试", id);
    await seen(once);
    await page.click(once);
    await page.wait(`document.querySelector("${part}")?.innerText.includes("正在处理")`, { timeoutMs: 60_000 });
    await shot("running");
    await page.click(`${part} [data-tool-open]`);
    await page.wait(`document.body.innerText.includes("补上测试") && !!document.querySelector("[data-surface='sessions'], [data-work-tab*='sessions']")`, { timeoutMs: 60_000 }).catch(() => undefined);
    await shot("its-session");
    await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(id)} } }))`);
    await seen(`${part} [data-tool-stop]`);
    await page.click(`${part} [data-tool-stop]`);
    await page.wait(`!document.querySelector("${part}")`, { timeoutMs: 60_000 });
    assert.deepEqual((await h.read(id)).delegated!.map(({ state }) => state), ["completed", "stopped"]);
    await shot("stopped");
  } finally { await browser.close(); }
});
