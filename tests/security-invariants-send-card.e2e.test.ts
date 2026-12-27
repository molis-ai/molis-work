import assert from "node:assert/strict";
import test from "node:test";
import { bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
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
  const note = () => browser.evaluate<string>(`document.querySelector('${CARD} [data-send-note]').textContent`);
  // The words come long after the card, which then does not move: a press the moment Send can be pressed is not one of somebody who has read them.
  await browser.evaluate(`(() => { const ask = window.fetch; window.fetch = async (...given) => {
    if (!String(given[0]?.url ?? given[0]).includes("plugin-page-send")) return ask(...given);
    window.fetch = ask;
    await new Promise(resolve => { window.__releaseRead = resolve; });
    delete window.__releaseRead;
    return ask(...given);
  }; })()`);
  await page.click("[data-wf=start]");
  await browser.waitFor(`document.querySelector('${CARD}') && !document.querySelector('${CARD}').hasAttribute("data-unready") && typeof window.__releaseRead === "function"`, 30_000);
  const early = await browser.evaluate<{ x: number; y: number; at: number; waits: boolean }>(`new Promise(resolve => { const look = () => { const send = document.querySelector('${SEND}:not([disabled])'); if (!send) return requestAnimationFrame(look);
    const waits = document.querySelector('${CARD}').hasAttribute("data-unready");
    // Two frames on the card has drawn its last, and the press reaches the button that stays.
    requestAnimationFrame(() => requestAnimationFrame(() => { const box = document.querySelector('${SEND}').getBoundingClientRect(); resolve({ x: box.x + box.width / 2, y: box.y + box.height / 2, at: performance.timeOrigin + performance.now(), waits }); })); };
    look(); window.__releaseRead(); })`);
  await command("Input.dispatchMouseEvent", { type: "mousePressed", x: early.x, y: early.y, button: "left", clickCount: 1, timestamp: early.at / 1000 }, sessionId);
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: early.x, y: early.y, button: "left", clickCount: 1 }, sessionId);
  await until(note, text => text === "位置刚发生变化，请重新点击。", "the early press is refused");
  assert.equal(early.waits, true, "the card says that it waits in the same frame in which Send comes up");
  const ready = () => browser.waitFor(`document.querySelector('${SEND}') && !document.querySelector('${SEND}').disabled && !document.querySelector('${CARD}').hasAttribute("data-unready")`, 30_000), words = `document.querySelector('${CARD} [data-send-field]')`;
  await ready();
  assert.equal(await browser.evaluate(`${words}.value`), "<b>周六见</b>", "the words themselves, never read as markup");
  assert.equal(await page.evaluate("document.body.innerText.includes('发送前确认')"), false, "the page does not draw it");
  // A script's press is not the person's, whether it runs in the page or beside the card.
  await browser.evaluate(`document.querySelector('${SEND}').click()`);
  await browser.click(`${CARD} [data-send-field]`);
  await browser.evaluate(`${words}.select()`);
  await command("Input.insertText", { text: "周日见" }, sessionId);
  await ready();
  assert.equal(sent.length, 0);
  // Something of the workbench lies over the card's head: what is sent does not show whole, and Send does nothing.
  const at = await browser.evaluate<{ x: number; y: number }>(`(() => { const head = document.querySelector('${CARD} [data-framed-area-head]').getBoundingClientRect(), over = document.body.appendChild(document.createElement("div")), send = document.querySelector('${SEND}').getBoundingClientRect();
    over.id = "over-the-card"; over.style.cssText = \`position:fixed;z-index:2147483647;left:\${head.left}px;top:\${head.top}px;width:\${head.width}px;height:\${head.height}px\`; return { x: send.x + send.width / 2, y: send.y + send.height / 2 }; })()`);
  for (const type of ["mousePressed", "mouseReleased"]) await command("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }, sessionId);
  await until(note, text => text === "请先完整显示此区域。", "the covered card is refused");
  await browser.evaluate("document.getElementById('over-the-card').remove()");
  await ready();
  assert.equal(sent.length, 0);
  await browser.click(SEND);
  await until(() => sent.length, count => count === 1, "one send goes out");
  assert.deepEqual(sent, [{ title: "周日见" }]);
  await page.waitFor("document.querySelector('[data-wf-step][data-done]')", 20_000);
  const { items: [run] } = await web.get<{ items: { run_id: string }[] }>(`${path}/${workflow.workflow_id}/runs`);
  assert.equal((await web.get<RunView>(`${path}/runs/${run!.run_id}`)).run.state, "done");
});
