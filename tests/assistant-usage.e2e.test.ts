import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { OPEN_DETAILS } from "./fixtures/assistant-current-work.js";
import { pageText } from "./fixtures/page-text.js";
import { openTestHome } from "./fixtures/test-home.js";

test("Assistant settings show today's reported tokens, while work details show the selected work's usage", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const project = await home.createProject("Usage statistics");
  const store = home.host.assistantStore!();
  const create = (title: string) => store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title, scope: project.project_id, project_ref: project.reference, origin: null });
  const full = create("Full receipt"), partial = create("Partial receipt");
  const ended_at = new Date().toISOString();
  const input = 1240, output = 81, partialOutput = 36;
  store.usage.record(LOCAL_PERSON_ACTOR_ID, { work_id: full.work_id, run_id: "full", ended_at, input, output, cached_input: 12, coverage: { input: "reported", output: "reported", cached_input: "reported" } });
  store.usage.record(LOCAL_PERSON_ACTOR_ID, { work_id: partial.work_id, run_id: "partial", ended_at, input: 0, output: partialOutput, cached_input: 0, coverage: { input: "unknown", output: "reported", cached_input: "unknown" } });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const go = async (path: string) => {
      await page.evaluate("window.leavingUsagePage = true");
      await page.command("Page.navigate", { url: home.origin + path });
      await page.wait("!window.leavingUsagePage && document.readyState === 'complete'");
    };
    for (const locale of ["zh", "en", "ja"] as const) {
      const text = pageText(locale);
      await go("/locale?lang=" + locale + "&next=%2Fsettings%2Fassistant");
      const today = "document.querySelector('[data-assistant-usage-today]')?.textContent";
      const total = text("workbench.assistant-usage.tokens", { count: input + output + partialOutput });
      await page.wait(`${today}?.includes(${JSON.stringify(total)})`);
      const line = await page.evaluate<string>(today);
      assert.ok(line.includes(text("workbench.assistant-usage.unreported-rounds", { count: 1 })), locale);
      const subtotal = text("workbench.assistant-side-context.coverage-mark", { mark: text("workbench.assistant-side-context.partial") });
      assert.ok(line.includes(text("workbench.settings-assistant.token-breakdown", { input: input.toLocaleString(locale) + subtotal, output: output + partialOutput })), locale);
      assert.ok(line.includes(text("workbench.settings-assistant.cached-count", { count: "12" + subtotal })), locale);
      assert.equal(await page.evaluate("document.querySelector('[data-assistant-usage]')?.querySelector('form, input, select, button') === null"), true);
    }

    const text = pageText("ja");
    await go("/projects/" + project.project_id + "/");
    await page.wait("document.querySelector('[data-assistant-composer]')");
    for (const [work, tokens, incomplete] of [[partial, partialOutput, true], [full, input + output, false]] as const) {
      await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { work_id: ${JSON.stringify(work.work_id)} } }))`);
      const box = "document.querySelector('[data-assistant-usage] details')";
      await page.wait(`${box}?.querySelector("summary")?.textContent.includes(${JSON.stringify(text("workbench.assistant-usage.tokens", { count: tokens }))})`);
      await page.evaluate(OPEN_DETAILS);
      if (!await page.evaluate(`${box}.open`)) await page.click("[data-assistant-usage] summary");
      const details = await page.evaluate<string>(`${box}.innerText`);
      assert.ok(details.includes(text("workbench.assistant-usage.rounds", { count: 1 })));
      assert.equal(details.includes(text("workbench.assistant-side-context.unavailable")), incomplete);
      assert.equal(details.includes(text("workbench.assistant-usage.unreported-rounds", { count: 1 })), incomplete);
      assert.equal(await page.evaluate(`${box}.querySelector('form, input, select, button') === null`), true);
    }
  } finally { await browser.close(); }
});
