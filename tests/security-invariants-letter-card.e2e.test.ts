import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { mailbox } from "./fixtures/letter-mailbox.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { STEADY_MS } from "./fixtures/steady-press.js";
import { until } from "./fixtures/workbench-audit-browser.js";

// S-plugin-letter-card, the shell's half: the letter is drawn, edited and sent outside the page's frame. The Host route's own refusals are
// tests/security-invariants-letter-card.test.ts.
const chrome = sharedGoalChrome(), TODO = builtinPluginUuid("todo"), CARD = "[data-letter-area]";

test("S-plugin-letter-card a page that keeps changing the letter gets no press, can press nothing itself, and hears only what the person wrote and that it was sent", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["todo"], requireChrome: true });
  assert.ok(browser, "Chrome is required for the letter card's security test");
  const { homeDirectory, projectId, origin, command, sessionId } = browser, { authorize, sent } = await mailbox(t, homeDirectory, origin);
  await authorize();
  await browser.setViewport(1440, 960);
  browser.observePageClient(TODO, "window.pageHost=host;");
  const page = await pluginFrameBrowser(t, browser, TODO);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
  await page.waitFor("window.pageHost && document.querySelector('[data-todo-loading]').hidden", 30_000);
  await page.evaluate(`(() => {
    const place = document.createElement("div"); place.style.cssText = "position:fixed;left:24px;top:24px;width:560px;z-index:9"; document.body.append(place);
    window.heard = []; window.card = pageHost.letter(place, { to: "a@b.example", subject: "s", text: "第 0 版" }, { onEdit: draft => heard.push(draft) });
    card.sent.then(outcome => heard.push(outcome), error => heard.push(error.name));
    let n = 0; window.changing = setInterval(() => card.update({ text: "第 " + ++n + " 版", from: "x", bcc: "someone@else.example" }), 120);
  })()`);
  const SEND = `${CARD} [data-framed-control="send"]`, text = () => browser.evaluate<string>(`document.querySelector('${CARD} [data-letter="text"]').value`);
  await browser.waitFor(`document.querySelector('${SEND}') && !document.querySelector('${SEND}').disabled`);
  assert.equal(await text(), "第 0 版", "an update that names anything but the letter's three words is no update");
  await page.evaluate(`(() => { clearInterval(changing); let n = 0; window.changing = setInterval(() => card.update({ text: "第 " + ++n + " 版" }), 120); })()`);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]').value !== '第 0 版'`);
  await new Promise(resolve => setTimeout(resolve, STEADY_MS + 150));
  await browser.click(SEND);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter-note]').textContent === '信刚刚变过，再看一眼再点。'`);
  assert.equal(sent.length, 0);
  await page.evaluate("clearInterval(changing)");
  await browser.evaluate(`(() => { const to = document.querySelector('${CARD} [data-letter="to"]'); to.value = "a@b.example, c@d.example"; to.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await new Promise(resolve => setTimeout(resolve, STEADY_MS + 150));
  const seen = await text();
  await browser.click(SEND);
  await until(() => sent.length, count => count === 1, "one letter goes out");
  assert.equal(Buffer.from(sent[0]!.split("\r\n\r\n")[1]!, "base64").toString(), seen, "what the person saw is what went out");
  await page.waitFor("heard.length === 2");
  assert.deepEqual(await page.evaluate("heard"), [{ to: "a@b.example,c@d.example", subject: "s", text: seen }, { status: "sent", letter: { to: "a@b.example,c@d.example", subject: "s", text: seen } }]);
});
