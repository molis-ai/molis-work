import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

// 115-8: asked in the Assistant's conversation, what Coding found stands under the answer there, says which version it is of, and goes on to be put right.
test("what Coding found as it reviewed stands under the Assistant's answer, opens to what shows it, and is handed back to be put right", { timeout: 300_000 }, async t => {
  const own = { file: "cancel.js", line: 2, problem: "知道编号的人，能退掉别人的名额。", effect: "别人不知情就丢了位子。", evidence: "退订前没有核对是谁。" }, long = { ...own, line: 3, problem: "字太长时会断开。" };
  const steps = {
    assistant: [{ name: "delegate-work", input: { title: "能不能提交", brief: "看看现在的改动能不能提交", acceptance: "说清能不能提交", role: `plugin:${CODING_PLUGIN_ID}/reviewer` } }],
    coding: [{ name: "submit-result", input: { files: ["cancel.js"], findings: [own, long], covered: "看了退订。", unverified: [] } }, "有两处要先改。"],
  }, told: string[] = [];
  const home = await codingProductHost(t, request => {
    const names = request.tools?.map(tool => tool.name) ?? [];
    if (!names.length) return cogniaModelResponse("{}");
    const who = names.includes("check-delegated-work") ? "assistant" : "coding", said = JSON.stringify(request.messages);
    // How often the Assistant is asked while its part is out is not this test's: it answers by what it has been told.
    const next = steps[who].shift() ?? (who === "coding" ? "好的。" : said.includes("请 Coding 改好") ? "交给 Coding 修了。" : "还差两处，提交前先改掉。");
    if (who === "assistant") told.push(said);
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true, looks: "scripted" });
  await writeFile(join(home.directory, "cancel.js"), "export function cancel(number) {\n  seats.delete(number);\n  print(number);\n}\n");
  const project = home.project.project_id, read = (id: string) => home.web.get<AssistantWorkView>(`/projects/${project}/api/assistant/works/${id}`);
  const { work: { work_id } } = await home.web.post<AssistantSendResult>(`/projects/${project}/api/assistant/send`, { text: "现在的改动能提交了吗？", request_id: randomUUID(), scope: project });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), at = "[data-assistant-thread] [data-entry=looks]", always = "[data-assistant-thread] .assistant-card--review[data-review] [data-assistant-remember=permanent]";
    const shot = async (name: string) => { if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `part-look-${name}.png`)); };
    const words = (selector: string) => page.evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(`${at} ${selector}`)})].filter(one => one.checkVisibility()).map(one => one.innerText.replace(/\\s+/g, " ").trim())`);
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${project}/`) });
    await page.wait("document.readyState === 'complete' && !!document.querySelector('[data-assistant-island]')", { timeoutMs: 60_000 });
    await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(work_id)} } }))`);
    await page.wait(`document.querySelector(${JSON.stringify(always)})?.checkVisibility()`, { timeoutMs: 60_000 });
    await page.click(always);

    // Under the answer: both, which version they are of, and one way to have them put right.
    await page.wait(`document.querySelector(${JSON.stringify(`${at} [data-look-fix]`)})?.checkVisibility()`, { timeoutMs: 120_000 });
    assert.deepEqual(await words(".mw-turn-end__item"), ["知道编号的人，能退掉别人的名额。 cancel.js 2 行 · 读代码看出来的", "字太长时会断开。 cancel.js 3 行 · 读代码看出来的"]);
    assert.match((await words(".mw-turn-end__act"))[0]!, /^交给 Coding 修 看的是 \d{1,2}:\d{2}[^，]* 的代码，1 个文件$/);
    await shot("wide");
    await page.click(`${at} .mw-turn-end__name`);
    await page.wait(`/别人不知情就丢了位子。[^]*读代码看出来的：退订前没有核对是谁。[^]*seats\\.delete/.test(document.querySelector(${JSON.stringify(`${at} .mw-look__proof`)})?.innerText)`, { timeoutMs: 10_000 });
    await shot("proof");
    await page.viewport(390, 844);
    await shot("narrow");
    await page.viewport(1440, 900);

    // One is left as it is, which is kept where it was found.
    await page.click(`${at} li:nth-child(2) .mw-turn-end__name`);
    await page.click(`${at} li:nth-child(2) [data-look-leave]`);
    await page.wait(`document.querySelectorAll(${JSON.stringify(`${at} .mw-turn-end__item`)}).length === 1`, { timeoutMs: 20_000 });
    assert.deepEqual((await read(work_id)).looks![0]!.look.findings.map(one => one.stands), ["left", "waived"]);

    // The other is handed on, with what was found as something another AI wrote, and no longer offered under an answer that is not the newest.
    await page.click(`${at} [data-look-fix]`);
    await page.wait(`document.querySelector("[data-assistant-thread]").innerText.includes("交给 Coding 修了。")`, { timeoutMs: 60_000 });
    const last = told.at(-1)!;
    assert.match(last, /请 Coding 改好：评审说「知道编号的人，能退掉别人的名额」。/);
    assert.match(last, /cancel\.js:2[^]*退订前没有核对是谁/);
    assert.doesNotMatch(last.slice(last.indexOf("请 Coding 改好")), /字太长/);
    assert.deepEqual([await words("[data-look-fix]"), (await words(".mw-turn-end__item")).length], [[], 1]);
    await shot("handed");
  } finally { await browser.close(); }
});
