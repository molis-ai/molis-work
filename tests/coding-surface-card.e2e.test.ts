import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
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
    await page.wait(stands("hand-back"), { timeoutMs: 30_000 });
    assert.equal(await frame.evaluate("document.querySelector('[data-coding-surface]').childElementCount"), 0, "the page holds only the empty place");
    await shot("hand-back");
    // It counts once the card has stood there for a moment (`gateFramedAreaPress`).
    await new Promise(resolve => setTimeout(resolve, 700));
    await page.click(button("hand-back"));
    assert.equal((await home.ended(run)).phase, "completed");
    assert.equal(taken, false);
    await page.wait(`!document.querySelector('${card("hand-back")}')`, { timeoutMs: 15_000 });

    // Offline, the round reads how to check a page and finds no browser. Its reply says so; the way on stands under it.
    assert.equal((await home.call(project, "/api/agent/network?session=" + run.session_id, { conversation_open: false })).status, 200);
    script = [() => ({ name: "read-round-text", input: { id: "methods", offset: 0 } }), request => {
      const handle = /\\*"handle\\*":\\*"(s\d+)\\*",\\*"name\\*":\\*"(?:Check the changed page|检查改过的页面)/u.exec(heard(request))?.[1] ?? /\\*"(s\d+)\\*":\\*"(?:Check the changed page|检查改过的页面)/u.exec(heard(request))?.[1];
      assert.ok(handle, "the Skill for checking a page is offered");
      return { name: "read-capability", input: { capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID, input: { refs: [handle] } } };
    }];
    said = "改好了，但没打开看过。样子和手机宽度都没核对。";
    const offline = await start("把「报名」按钮改成蓝色"), view = await home.ended(offline);
    assert.deepEqual([view.phase, view.no_browser, view.skill_reads?.map(({ ref }) => ref.skill_id)], ["completed", "network", ["coding-check-page"]]);
    await page.wait(stands("not-checked"), { timeoutMs: 30_000 });
    await shot("offline");
    await page.viewport(390, 844);
    await page.wait(`(({ left, right }) => left >= 0 && right <= innerWidth)(document.querySelector('${card("not-checked")}').getBoundingClientRect())`, { timeoutMs: 15_000 });
    await shot("offline-narrow");
    await page.viewport(1440, 900);
    await page.wait(stands("not-checked"), { timeoutMs: 15_000 });
    await new Promise(resolve => setTimeout(resolve, 700));
    const before = home.requests.length;
    script = []; said = "看过了，两种宽度都对。";
    await page.click(button("not-checked"));
    await page.wait(`!document.querySelector('${card("not-checked")}')`, { timeoutMs: 15_000 });
    assert.equal((await adapter.conversation!.read({ runtime_id: "prologue", session_id: run.session_id })).network, "on");
    // The page asked its AI to look, as the person's own words, and that round has the browser.
    const asked = /打开改过的页面看一遍|Open the page you changed/u;
    for (const until = Date.now() + 30_000; !home.requests.slice(before).some(request => asked.test(heard(request))); await new Promise(resolve => setTimeout(resolve, 50))) assert.ok(Date.now() < until, "nobody was asked to look");
    assert.ok(home.requests.slice(before).find(request => asked.test(heard(request)))!.tools?.some(tool => tool.name === "surface-observe"));
  } finally { await browser.close(); }
});
