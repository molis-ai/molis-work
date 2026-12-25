import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { openDetails, putInput, readWork, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";

// 无痕 as a person turns it on (116-3): in the conversation's details, before the first word as well as later.
const chrome = sharedGoalChrome(), zh = pageText("zh"), say = (key: string) => zh(`workbench.memory-page.${key}`);
const named = (key: string) => `document.querySelector('input[aria-label=${JSON.stringify(say(key))}]')`;
const bar = "[document.querySelector('[data-assistant-island]').hasAttribute('data-incognito'), document.querySelector('[data-assistant-composer] textarea').placeholder]";

test("无痕 is turned on in the details before the first word, the bar shows it, and it goes with the message; turned off there later, the bar is as it was", { timeout: 120_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const posts: AssistantSendInput[] = [];
  await browser.command("Network.enable", {}, browser.sessionId);
  const close = browser.on("Network.requestWillBeSent", event => { const one = event.request as { method: string; url: string; postData: string }; if (one.method === "POST" && one.url.endsWith("/api/assistant/send")) posts.push(JSON.parse(one.postData)); });
  try {
    await browser.evaluate("document.querySelector('[data-assistant-expand]')?.click()");
    await openDetails(browser); await browser.waitFor(named("incognito"));
    const usual = await browser.evaluate<[boolean, string]>(bar);
    assert.deepEqual([usual[0], await browser.evaluate(`!!${named("no-earlier")}`)], [false, false], "the second choice is only offered inside it");
    await browser.evaluate(`${named("incognito")}.click()`); await browser.waitFor(named("no-earlier"));
    assert.deepEqual(await browser.evaluate(bar), [true, say("incognito-say")]);
    await browser.evaluate(`${named("no-earlier")}.click()`); await browser.waitFor(`${named("no-earlier")}?.checked`);
    await putInput(browser, "先看一下"); await browser.evaluate("document.querySelector('[data-assistant-composer] [data-composer-send]').click()");
    await browser.waitFor(CURRENT_WORK);
    const id = await browser.evaluate<string>(CURRENT_WORK);
    await waitWork(browser, id, view => view.work.state === "completed");
    assert.deepEqual([posts.length, posts[0]!.remembering, (await readWork(browser, id)).remembering], [1, { incognito: true, no_earlier: true }, { incognito: true, no_earlier: true }]);
    await openDetails(browser); await browser.waitFor(`${named("no-earlier")}?.checked`);
    assert.equal((await browser.evaluate<[boolean, string]>(bar))[0], true, "the conversation itself says so now");
    await browser.evaluate(`${named("incognito")}.click()`); await browser.waitFor(`!${named("no-earlier")} && !document.querySelector('[data-assistant-island]').hasAttribute('data-incognito')`);
    assert.deepEqual((await readWork(browser, id)).remembering, { incognito: false, no_earlier: false });
  } finally { close(); }
});
