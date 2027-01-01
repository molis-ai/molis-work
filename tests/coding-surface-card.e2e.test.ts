import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { skillCatalogActions, SKILLS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/skills";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { registerBrowserSurfaces } from "../apps/local-host/dist/browser/browser-http.js";
import { asideReply } from "./fixtures/background-calls.js";
import { CODING_OPEN } from "./fixtures/coding-composer.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { heard, list, look, page as sidePage } from "./fixtures/coding-side-panel.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

// 115-4: where a round waits for the page the person took, or went without a look at the page it changed, the person's one press stands in the conversation.
// The platform draws the card and takes the press; the framed page keeps an empty place, says which round, and has its AI look once nothing keeps it out.
test("the person gives the page back, or turns the network on and has the page checked, right in the conversation", { timeout: 240_000 }, async t => {
  type Step = { name: string; input: unknown } | undefined;
  let script: Array<(request: CodingProviderRequest) => Step> = [], said = "";
  const home = await codingProductHost(t, request => {
    const aside = asideReply(JSON.stringify(request));
    return aside ? cogniaModelResponse(aside) : cogniaScriptedResponse(request.tools?.length ? script.shift()?.(request) : undefined, said);
  }, { memoryExtractAside: true });
  let taken = true, hear = () => {};
  registerBrowserSurfaces(home.host, { driverFor: async () => ({ ...sidePage().driver, waitsFor: () => taken ? "person" : null, onWaitChanged: listener => { hear = listener; return () => {}; } }),
    handBack: () => { taken = false; hear(); } });
  const project = home.project.project_id, api = "/api/plugins/" + CODING_PLUGIN_ID, lang = process.env.MOLIS_WORK_SHOT_LANG === "en" ? "en" : "zh";
  const { session } = await home.web.post<{ session: { session_id: string } }>("/projects/" + project + api + "/sessions", { title: "满员的场次别让人再选" });
  const start = async (task: string) => {
    const started = await home.call<{ run: { ref: AgentRunRef } }>(project, api + "/sessions/" + session.session_id + "/runs", { task, intent: "execute", workspace_id: home.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return started.body.run.ref;
  };
  const adapter = ensureSystemAgentService(home.host, home.home).agentHost.adapter("prologue");

  // The round looks at the page while the person has it.
  script = [() => list, look]; said = "看过了，满员的场次点不了。";
  const run = await start("满员的场次别让人再选，打开页面看看");
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const shot = async (name: string) => {
      if (!shouldSaveReviewScreenshots()) return;
      for (const theme of ["dark", "light"]) {
        await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] });
        await page.wait(`getComputedStyle(document.body).colorScheme.includes(${JSON.stringify(theme)})`);
        await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `115-4-surface-${name}-${theme}.png`));
      }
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

    const card = (kind: string) => `[data-surface-card="${kind}"]`, button = (kind: string) => `${card(kind)} [data-framed-control]`, stands = (kind: string) => `document.querySelector('${button(kind)}')?.checkVisibility({ visibilityProperty: true })`;
    // A press counts once what the card says has stood there for a moment (`gateFramedAreaPress`).
    const steady = (kind: string) => page.wait(`${stands(kind)} && !document.querySelector('.surface-card-area').hasAttribute('data-unready')`, { timeoutMs: 15_000 });
    await page.wait(stands("hand-back"), { timeoutMs: 30_000 });
    // They leave the conversation and come back to it: the card is there again.
    const tab = await page.evaluate<string>("document.querySelector('[data-tab-id][aria-current]').dataset.tabId");
    await page.click("[data-tab-home] .tab-item-trigger");
    await page.wait(`!document.querySelector('${card("hand-back")}')`, { timeoutMs: 15_000 });
    await page.click(`[data-tab-id="${tab}"] .tab-item-trigger`);
    await page.wait(stands("hand-back"), { timeoutMs: 30_000 });
    assert.deepEqual(await frame.evaluate("(place => [place.childElementCount, place.getAttribute('aria-label')])(document.querySelector('[data-coding-surface]'))"), [0, lang === "en" ? "Page and computer card" : "页面和电脑的卡片"], "the page holds only the empty place, by its name");
    await shot("hand-back");
    await steady("hand-back");
    await page.click(button("hand-back"));
    assert.equal((await home.ended(run)).phase, "completed");
    assert.equal(taken, false);
    await page.wait(`!document.querySelector('${card("hand-back")}')`, { timeoutMs: 15_000 });
    await page.wait("document.activeElement?.localName === 'iframe'", { timeoutMs: 15_000 });

    // Offline, the round reads how to check a page and finds no browser. Its reply says so; the way on stands under it.
    assert.equal((await home.call(project, "/api/agent/network?session=" + run.session_id, { conversation_open: false })).status, 200);
    script = [() => ({ name: "read-round-text", input: { id: "methods", offset: 0 } }), request => {
      const handle = /\\*"handle\\*":\\*"(s\d+)\\*",\\*"name\\*":\\*"(?:Check the changed page|检查修改后的页面)/u.exec(heard(request))?.[1] ?? /\\*"(s\d+)\\*":\\*"(?:Check the changed page|检查修改后的页面)/u.exec(heard(request))?.[1];
      assert.ok(handle, "the Skill for checking a page is offered");
      return { name: "read-capability", input: { capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID, input: { refs: [handle] } } };
    }];
    said = "改好了，但没打开看过。样子和手机宽度都没核对。";
    const offline = await start("把「报名」按钮改成蓝色"), view = await home.ended(offline);
    // Its permission is taken back as well since: that is another switch, and another press.
    await home.web.post("/api/settings/plugin-context", { plugin_uuid: CODING_PLUGIN_ID, side_panel: true, enabled: false });
    assert.deepEqual([view.phase, view.no_browser, view.skill_reads?.map(({ ref }) => ref.skill_id)], ["completed", "network", ["coding-check-page"]]);
    await page.wait(stands("not-checked"), { timeoutMs: 30_000 });
    await shot("offline");
    await page.viewport(390, 844);
    // The card is taken away while its place moves, and drawn again where it comes to stand.
    await page.wait(`(box => !!box && box.left >= 0 && box.right <= innerWidth)(document.querySelector('${card("not-checked")}')?.getBoundingClientRect())`, { timeoutMs: 15_000 });
    await shot("offline-narrow");
    await page.viewport(1440, 900);
    const before = home.requests.length, says = `document.querySelector('${card("not-checked")} > p')?.textContent`, named = /Coding.*(?:所有项目|every project)/u;
    script = []; said = "看过了，两种宽度都对。";
    await steady("not-checked");
    await page.evaluate(`void new MutationObserver((_, seen) => { if (${named}.test(${says} ?? "")) { window.saidAt = performance.timeOrigin + performance.now(); seen.disconnect(); } }).observe(document.body, { subtree: true, childList: true })`);
    await page.click(button("not-checked"));
    await page.wait("window.saidAt > 0", { timeoutMs: 15_000 });
    // A second press that comes with the first was not on these words, however late it is delivered.
    const { x, y, when } = await page.evaluate<{ x: number; y: number; when: number }>(`(() => { const { x, y, width, height } = document.querySelector('${button("not-checked")}').getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2, when: window.saidAt + 100 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await page.command("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, timestamp: when / 1000 });
    await page.wait(`!!document.querySelector('${card("not-checked")} > [role=alert]')`, { timeoutMs: 15_000 });
    const off = async () => (await home.call<{ blocked?: string[] }>(project, `/api/agent/surface?session=${offline.session_id}&run=${offline.run_id}`)).body.blocked;
    assert.deepEqual(await off(), ["plugin"], "the network is on, and nothing else yet");
    await shot("plugin");
    await steady("not-checked");
    await page.click(button("not-checked"));
    await page.wait(`!document.querySelector('${card("not-checked")}')`, { timeoutMs: 15_000 });
    assert.equal((await adapter.conversation!.read({ runtime_id: "prologue", session_id: run.session_id })).network, "on");
    // The page asked its AI to look, as the person's own words, and that round has the browser.
    const lookPrompt = pageText(lang, "coding")("coding.round.look-prompt");
    const asked = (request: CodingProviderRequest) => heard(request).includes(JSON.stringify(lookPrompt).slice(1, -1));
    for (const until = Date.now() + 30_000; !home.requests.slice(before).some(asked); await new Promise(resolve => setTimeout(resolve, 50))) assert.ok(Date.now() < until, "nobody was asked to look");
    assert.ok(home.requests.slice(before).find(asked)!.tools?.some(tool => tool.name === "surface-observe"));
  } finally { await browser.close(); }
});

test("the Assistant's conversation has the same press where it waits, also in the personal space", { timeout: 180_000 }, async t => {
  let turn = 0;
  const steps = [() => list, look];
  const home = await codingProductHost(t, request => {
    const aside = asideReply(JSON.stringify(request));
    return aside ? cogniaModelResponse(aside) : cogniaScriptedResponse(request.tools?.length ? steps[turn++]?.(request) : undefined, "看过了。");
  }, { memoryExtractAside: true });
  let taken = true, hear = () => {};
  registerBrowserSurfaces(home.host, { driverFor: async () => ({ ...sidePage().driver, waitsFor: () => taken ? "person" : null, onWaitChanged: listener => { hear = listener; return () => {}; } }),
    handBack: () => { taken = false; hear(); } });
  const { work: { work_id } } = await home.web.post<AssistantSendResult>("/api/assistant/send", { text: "看看这个页面", request_id: randomUUID(), scope: PERSONAL_SPACE_PROJECT_ID });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), back = "[data-assistant-hand-back]";
    await page.viewport(1280, 860);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${PERSONAL_SPACE_PROJECT_ID}/`) });
    await page.wait("document.readyState === 'complete' && !!document.querySelector('[data-assistant-island]')", { timeoutMs: 60_000 });
    await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(work_id)} } }))`);
    await page.wait(`document.querySelector('${back}')?.checkVisibility()`, { timeoutMs: 30_000 });
    if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", "115-4-surface-assistant.png"));
    await page.click(back);
    await page.wait(`!document.querySelector('${back}')`, { timeoutMs: 15_000 });
    for (const until = Date.now() + 30_000; (await home.web.get<AssistantWorkView>(`/api/assistant/works/${work_id}`)).work.state !== "completed"; await new Promise(resolve => setTimeout(resolve, 50))) assert.ok(Date.now() < until, "it did not go on");
    assert.equal(taken, false);
  } finally { await browser.close(); }
});
