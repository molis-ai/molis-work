import assert from "node:assert/strict";
import test from "node:test";
import { bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { molisWorkHostProjectReference, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { WORKFLOWS_PLUGIN_ID, type RunView, type Workflow } from "@molis-ai/molis-work-plugin-workflows";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { until } from "./fixtures/workbench-audit-browser.js";
import { deskAction, DESK_PROVIDER, deskStep } from "./fixtures/workflows-home.js";

// S-plugin-send-card, the shell's half: what goes out is drawn, changed and sent outside the page's frame. The Host route's own refusals are
// tests/security-invariants-send-card.test.ts.
const chrome = sharedGoalChrome(), CARD = "[data-send-area]", SEND = `${CARD} [data-framed-control="send"]`;

test("S-plugin-send-card the person reads and changes the send on the platform's card: only their own press sends it, as the card shows it, and the page hears no word of it", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["workflows"], requireChrome: true });
  assert.ok(browser, "Chrome is required for the send card's security test");
  const { projectId, origin, command, sessionId, web } = browser, host = (browser as unknown as { localHost: MolisWorkLocalHost }).localHost, sent: unknown[] = [];
  const letter = deskAction("letter", [], { effect: "external_send" }), reference = molisWorkHostProjectReference({ projectId: projectId!, databasePath: browser.databasePath });
  t.after(host.actionRegistry(reference).registerProvider({ provider: { provider_id: DESK_PROVIDER, title: "台面", kind: "system" }, definitions: [letter], handlers: [bindActionHandler(letter as never, async input => { sent.push(input); return { note: "发了" } as never; })] }));
  const path = `/projects/${projectId}/api/plugins/${WORKFLOWS_PLUGIN_ID}/workflows`, { workflow } = await web.post<{ workflow: Workflow }>(path, { title: "发一封", steps: [deskStep(letter, "<b>周六见</b>")] });
  await browser.setViewport(1440, 960);
  const page = await pluginFrameBrowser(t, browser, WORKFLOWS_PLUGIN_ID);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${WORKFLOWS_PLUGIN_ID}&openItem=${workflow.workflow_id}` }, sessionId));
  await browser.surfaceReady(WORKFLOWS_PLUGIN_ID);
  await page.waitFor("document.querySelector('[data-wf=start]')");
  await page.click("[data-wf=start]");
  const ready = () => browser.waitFor(`document.querySelector('${SEND}') && !document.querySelector('${SEND}').disabled && !document.querySelector('${CARD}').hasAttribute("data-unready")`, 30_000), words = `document.querySelector('${CARD} [data-send-field="title"]')`;
  await ready();
  assert.equal(await browser.evaluate(`${words}.value`), "<b>周六见</b>", "the words themselves, never read as markup");
  assert.equal(await page.evaluate("document.body.innerText.includes('发出前看一眼')"), false, "the page does not draw it");
  // A script's press is not the person's, whether it runs in the page or beside the card.
  await browser.evaluate(`document.querySelector('${SEND}').click()`);
  await browser.click(`${CARD} [data-send-field="title"]`);
  await browser.evaluate(`${words}.select()`);
  await command("Input.insertText", { text: "周日见" }, sessionId);
  await ready();
  assert.equal(sent.length, 0);
  await browser.click(SEND);
  await until(() => sent.length, count => count === 1, "one send goes out");
  assert.deepEqual(sent, [{ title: "周日见" }]);
  await page.waitFor("document.querySelector('[data-wf-step][data-done]')", 20_000);
  const { items: [run] } = await web.get<{ items: { run_id: string }[] }>(`${path}/${workflow.workflow_id}/runs`);
  assert.equal((await web.get<RunView>(`${path}/runs/${run!.run_id}`)).run.state, "done");
});
