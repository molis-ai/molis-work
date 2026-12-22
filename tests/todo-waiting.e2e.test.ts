import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host";
import { completeApiOAuth, startApiOAuth } from "@molis-ai/molis-work-service-connectors";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { STEADY_MS } from "./fixtures/steady-press.js";
import { until } from "./fixtures/workbench-audit-browser.js";

const chrome = sharedGoalChrome(), TODO = builtinPluginUuid("todo"), CARD = "[data-letter-area]";
const access = { actor: "user" as const, actorId: "test" }, contact = { channel: "email" as const, address: "terrace@venue.example" };
const pad = (value: number) => String(value).padStart(2, "0");
const day = (offset: number) => { const at = new Date(); at.setDate(at.getDate() + offset); return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`; };

/** The person's own mailbox, connected as the connections page does it; what goes out is kept instead of sent. */
async function mailbox(t: TestContext, homeDirectory: string, origin: string) {
  await homeIntegrationRegistry(homeDirectory);
  const connect = async (connectionId?: string) => {
    const start = await startApiOAuth(homeDirectory, { serviceId: "gmail", displayName: "Work", origin, ...(connectionId ? { connectionId, clientId: "", additionalScopes: ["https://www.googleapis.com/auth/gmail.send"] } : { clientId: "app", clientSecret: "secret" }) });
    const params = new URL(start.authorization_url).searchParams, scope = params.get("scope") ?? "";
    await completeApiOAuth(homeDirectory, { origin, state: params.get("state")!, code: "code" }, async url => Response.json(String(url).endsWith("/token")
      ? { access_token: "access", refresh_token: "refresh", expires_in: 3600, scope } : { id: "work", sub: "work", email: "hello@riverside.example" }));
    return start.connection_id;
  };
  const sent: string[] = [];
  let held: Promise<void> | undefined;
  oauthNetwork(t, async (_url, init) => { await held; sent.push(Buffer.from((JSON.parse(init.body) as { raw: string }).raw, "base64url").toString()); return Response.json({ id: "m", threadId: "t" }); });
  return { authorize: async () => connect(await connect()), sent, hold: () => { let release!: () => void; held = new Promise(resolve => { release = resolve; }); return release; } };
}

/** S-plugin-letter-card, the shell's half: the letter is drawn, edited and sent outside the page's frame. */
test("125-2 waits by person: the drafted letter goes out only on the person's own steady press, then everything it asked about is nudged, and one undo takes that back", { timeout: 150_000 }, async t => {
  const drafts: string[] = [];
  const browser = await openGoalBrowser(t, "user", undefined, async (prompt: string) => { drafts.push(prompt); return JSON.stringify({ subject: "露台的两件事", letter: `您好，想再确认 ${drafts.length === 1 ? "两件事" : "一件事"}。` }); },
    undefined, undefined, { chrome, projectPlugins: ["todo"] });
  if (!browser) return;
  const { homeDirectory, projectId, origin, command, sessionId } = browser;
  const store = <T>(run: (value: ReturnType<typeof openTodoStore>) => T): T => { const opened = openTodoStore(homeDirectory, undefined, projectId!); try { return run(opened); } finally { opened.close(); } };
  const wait = (title: string, who: string, since: string, known = false) => store(value => value.create({ title, waiting: { who, what: title, follow_up_on: null, since, ...(known ? { contact } : {}) } }, access).item.id);
  const hours = wait("露台借用时间", "场地方", day(-3), true), power = wait("电源在哪一侧", "场地方", day(-2)), credits = wait("片尾名单", "陈默", day(-1));
  const item = (id: string) => store(value => value.find(id)!);

  const { authorize, sent, hold } = await mailbox(t, homeDirectory, origin);
  await browser.setViewport(1440, 960);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  browser.observePageClient(TODO, "window.pageHost=host;");
  const page = await pluginFrameBrowser(t, browser, TODO);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
  await page.waitFor("document.querySelectorAll('.todo-person').length === 2", 30_000);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.todo-person')].map(head => head.innerText.replace(/\\s+/gu, ' ').trim())"),
    ["场 等场地方 邮件 2 件 最久 3 天 几件一起催", "陈 等陈默 1 件 最久 1 天 催一下"]);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-todo-row]')].map(row => row.querySelector('.todo-title').textContent + ' ' + row.querySelector('.todo-days').textContent)"),
    ["露台借用时间 3 天", "电源在哪一侧 2 天", "片尾名单 1 天"]);

  // No mailbox yet: the card says so, names one to connect, and the drafted letter is on it all the same.
  const words = (name: string) => browser.evaluate<string>(`document.querySelector('${CARD} [data-letter="${name}"]').value`);
  await page.click(`[data-todo-nudge="mail:${contact.address}"]`);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]')?.value === '您好，想再确认 两件事。'`);
  assert.deepEqual([await words("to"), await words("subject")], [contact.address, "露台的两件事"]);
  await browser.waitFor(`document.querySelector('${CARD} [data-framed-control="connect:gmail"]') && !document.querySelector('${CARD} [data-framed-control="send"]')`);
  assert.equal(await page.evaluate(`document.querySelector('${CARD}')`), null, "the card is not in the page's own document");
  await page.click("[data-todo-side-close]");
  await browser.waitFor(`!document.querySelector('${CARD}')`);

  await authorize();
  await page.click(`[data-todo-nudge="mail:${contact.address}"]`);
  const SEND = `${CARD} [data-framed-control="send"]`;
  await browser.waitFor(`document.querySelector('${SEND}') && !document.querySelector('${SEND}').disabled`);
  assert.equal(await words("text"), "您好，想再确认 两件事。", "closing the panel kept the draft");
  assert.equal(drafts.length, 1);
  // Leaving one out of the letter drafts it again, and putting it back does too.
  await page.click(`[data-nudge-item="${power}"]`);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]').value === '您好，想再确认 一件事。'`);
  await page.click(`[data-nudge-item="${power}"]`);
  await until(() => drafts.length, count => count === 3, "drafted again");
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]').value !== ''`);

  const steady = () => new Promise(resolve => setTimeout(resolve, STEADY_MS + 150));
  // The person writes in the card: from then on the page's own words change nothing.
  await browser.evaluate(`(() => { const text = document.querySelector('${CARD} [data-letter="text"]'); text.focus(); text.value = '您好，露台周六几点能进？电源在哪一侧？'; text.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await page.click(`[data-nudge-item="${power}"]`);
  await page.click(`[data-nudge-item="${power}"]`);
  assert.equal(drafts.length, 3, "a letter the person wrote in is not drafted over");
  assert.equal(await words("text"), "您好，露台周六几点能进？电源在哪一侧？");
  assert.equal(sent.length, 0, "nothing has gone out before the person pressed Send");
  await browser.evaluate(`document.querySelector('${SEND}').click()`);
  await steady();
  assert.equal(sent.length, 0, "a script's click is not the person's");

  await browser.click(SEND);
  await until(() => sent.length, count => count === 1, "one letter goes out");
  assert.match(sent[0]!, /To: terrace@venue\.example/u);
  assert.equal(Buffer.from(sent[0]!.split("\r\n\r\n")[1]!, "base64").toString(), "您好，露台周六几点能进？电源在哪一侧？");
  await page.waitFor("document.querySelector('[data-todo-side]').hidden && document.querySelector('[data-todo-note-text]').textContent === '记下了，催过场地方'");
  for (const id of [hours, power]) assert.deepEqual([item(id).waiting!.follow_up_on, Boolean(item(id).waiting!.nudged_at), item(id).waiting!.contact, new Date(item(id).remind_at!).getHours()], [day(2), true, contact, 9]);
  assert.equal(item(credits).waiting!.nudged_at, null);
  assert.match(await page.evaluate<string>("document.querySelector('.todo-person-nudged').textContent"), /催过了；.*还没回再提醒你/u);
  assert.equal(await page.evaluate(`document.querySelector('[data-todo-nudge="mail:${contact.address}"]')`), null, "nudged, and the day to look again is still ahead");
  await page.click(".todo-dock [data-todo-undo]");
  await page.waitFor(`document.querySelector('[data-todo-nudge="mail:${contact.address}"]')`);
  assert.deepEqual([item(hours).waiting!.nudged_at, item(power).remind_at], [null, null]);
  assert.equal(sent.length, 1, "undo takes back the note, never the letter");

  // Closed while the letter is on its way: it still goes out, and the page still writes down that it did.
  const release = hold();
  await page.click('[data-todo-nudge="name:陈默"]');
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]')?.value && !document.querySelector('${SEND}')?.disabled`);
  await browser.evaluate(`(() => { const to = document.querySelector('${CARD} [data-letter="to"]'); to.value = "chen@riverside.example"; to.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await steady();
  await browser.click(SEND);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter-note]').textContent === '正在发…'`);
  await page.click("[data-todo-side-close]");
  await browser.waitFor(`!document.querySelector('${CARD}')`);
  release();
  await until(() => item(credits).waiting!.contact?.address, address => address === "chen@riverside.example", "the nudge is written down");
  assert.equal(sent.length, 2);
});

test("125-2 a to-do repeats by the shared editor; done, it says when the next one is, and what is done unfolds under the page", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["todo"] });
  if (!browser) return;
  const { homeDirectory, projectId, origin, command, sessionId } = browser;
  const store = <T>(run: (value: ReturnType<typeof openTodoStore>) => T): T => { const opened = openTodoStore(homeDirectory, undefined, projectId!); try { return run(opened); } finally { opened.close(); } };
  const id = store(value => value.create({ title: "周报", due_date: day(0) }, access).item.id);
  await browser.setViewport(1440, 960);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  const page = await pluginFrameBrowser(t, browser, TODO);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
  await page.waitFor(`document.querySelector('[data-todo-row="${id}"]')`, 30_000);
  assert.equal(await page.evaluate("document.querySelector('[data-todo-closed-fold]')"), null);
  await page.click(`[data-todo-row="${id}"] .todo-title`);
  await page.waitFor("!document.querySelector('[data-todo-stage-workspace]').hidden");
  await page.click("[data-todo-repeat-here]");
  await page.waitFor("document.querySelector('[data-todo-side=\"repeat\"] [data-rec=\"unit\"]')");
  await page.click('[data-rec="unit"][data-value="day"]');
  await page.click("[data-repeat-done]");
  await page.waitFor("document.querySelector('[data-todo-side]').hidden && document.querySelector('[data-todo-repeat-value]').textContent === '每天'");
  await page.click("[data-todo-back]");
  await page.click(`[data-todo-row="${id}"] [data-todo-done]`);
  await page.waitFor("/^已完成「周报」，下一次/u.test(document.querySelector('[data-todo-note-text]').textContent) && document.querySelectorAll('[data-todo-row]').length === 1");
  const next = store(value => value.list(access).find(entry => entry.status === "open")!);
  assert.deepEqual([next.due_date, next.repeat?.rule.unit, next.id === id], [day(1), "day", false]);
  await page.click("[data-todo-closed-fold]");
  await page.waitFor(`document.querySelector('[data-todo-closed] [data-todo-row="${id}"]')`);
  await page.click(".todo-dock [data-todo-undo]");
  await page.waitFor(`document.querySelectorAll('[data-todo-row]').length === 1 && document.querySelector('[data-todo-row="${id}"]') && !document.querySelector('[data-todo-closed-fold]')`);
  assert.equal(store(value => value.find(next.id)), null);
  assert.equal(store(value => value.find(id)!.repeat?.on), day(0));
});

test("S-plugin-letter-card a page that keeps changing the letter gets no press, can press nothing itself, and hears only what the person wrote and that it was sent", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["todo"] });
  if (!browser) return;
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
