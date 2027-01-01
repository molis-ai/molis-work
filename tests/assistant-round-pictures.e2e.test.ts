import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const ONE_PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("the screenshots an Assistant's round took stand under its reply as in Coding: three, the rest behind one press, each larger when pressed", { timeout: 240_000 }, async t => {
  const home = await codingProductHost(t, request => cogniaModelResponse(JSON.stringify(request.tools ?? []).includes('"name":"read-round-text"') ? "页面都打开了。" : "{}"), { memoryExtractAside: true });
  const project = home.project.project_id, base = `/projects/${project}/api/assistant`;
  const { work: { work_id } } = await home.web.post<AssistantSendResult>(base + "/send", { text: "打开这几个页面给我看", request_id: randomUUID(), scope: project });
  let view!: AssistantWorkView;
  await until(async () => (view = await home.web.get<AssistantWorkView>(`${base}/works/${work_id}`)).work.state === "completed");
  const run_id = view.rounds[0]!.run_id;
  // The round is real, and so is the way to its pictures; only the browser that would have taken them is not there.
  const adapter = ensureSystemAgentService(home.host, home.home).agentHost.adapter("prologue"), read = adapter.read.bind(adapter), asked: string[] = [];
  const pictures = [1, 2, 3, 4, 5].map(n => ({ picture_id: `p${n}`, call_id: `c${n}`, media_type: "image/png", ...(n === 2 ? {} : { site: "https://shop.example" }), at: "2026-12-24T00:00:00.000Z" }));
  t.mock.method(adapter, "read", async (ref: AgentRunRef) => ({ ...await read(ref), ...(ref.run_id === run_id ? { pictures } : {}) }));
  adapter.readPicture = async (_ref, id) => {
    asked.push(id);
    if (id === "p5") throw new Error("gone");
    return { media_type: "image/png", bytes: new Uint8Array(Buffer.from(ONE_PIXEL, "base64")) };
  };
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), shot = async (name: string) => { if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `assistant-pictures-${name}.png`)); };
    await page.viewport(360, 780);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${project}/`) });
    await page.wait("document.readyState === 'complete' && !!document.querySelector('[data-assistant-island]')", { timeoutMs: 60_000 });
    await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(work_id)} } }))`);
    const row = `document.querySelector('[data-round="${run_id}"] > [data-taken-pictures]')`, thumbs = `[...${row}.querySelectorAll('img')]`, buttons = `[...${row}.querySelectorAll('li:not([hidden]) > button')]`;
    await page.wait(`${row} && ${thumbs}.length === 3 && ${thumbs}.every(img => img.naturalWidth > 0)`, { timeoutMs: 30_000 });
    assert.deepEqual(asked.toSorted(), ["p1", "p2", "p3"], "what is folded away is not read");
    assert.equal(await page.evaluate(`(() => { const all = [...${row}.parentElement.children]; return all.indexOf(${row}) > all.findLastIndex(one => one.classList.contains('assistant-msg--assistant')); })()`), true, "under the reply");
    assert.deepEqual(await page.evaluate(`${buttons}.map(button => button.title || button.textContent)`), ["第 1 张截图 · shop.example", "第 2 张截图", "第 3 张截图 · shop.example", "查看其余 2 张"]);
    assert.equal(await page.evaluate(`(() => { const box = ${row}.getBoundingClientRect(); return ${buttons}.every(button => { const at = button.getBoundingClientRect(); return at.left >= box.left - 1 && at.right <= box.right + 1; }); })()`), true, "inside the conversation at 360 px");
    await shot("360");
    await page.evaluate(`${buttons}.at(-1).click()`);
    await page.wait(`${thumbs}.length === 4 && ${row}.textContent.includes('无法读取 第 5 张截图 · shop.example')`, { timeoutMs: 15_000 });
    assert.deepEqual([await page.evaluate(`${buttons}.length`), await page.evaluate(`document.activeElement === ${buttons}[3]`)], [5, true], "nothing is left to unfold, and the keyboard goes on at the first one that came");
    await page.evaluate(`${buttons}[0].click()`);
    await page.wait(`document.querySelector('dialog.mw-picture[open] img')?.src === ${thumbs}[0].src`, { timeoutMs: 15_000 });
    await shot("larger");
    assert.deepEqual(asked.toSorted(), ["p1", "p2", "p3", "p4", "p5"], "each is read once");
  } finally { await browser.close(); }
});
