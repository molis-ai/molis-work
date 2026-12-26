import assert from "node:assert/strict";
import test from "node:test";
import { discussionPlace } from "@molis-ai/molis-work-contracts/services/im";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { tellDiscussions } from "../apps/local-host/dist/notifications/platform-notices.js";
import { bottom, bottomInput, browsers, colleague, discussion, highlighted, homes, numbered, railInput, returnToBottom, said, saveDrafts, view } from "./fixtures/discussion-page.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openTestHome } from "./fixtures/test-home.js";

test("IM-10 discussion notices go to the original words in the bottom, including from another project", { timeout: 150_000 }, async t => {
  const page = await discussion(t), home = homes.get(page)!, kim = await colleague(t, page);
  await page.viewport(1440, 900);
  await page.command("Page.enable");
  const project_id = await page.evaluate<string>("document.body.dataset.projectId");
  const arrived = (project: string) => browsers.get(page)!.event("Page.frameNavigated", ({ frame }, session) => {
    const main = frame as { parentId?: string; url: string };
    return session === page.sessionId && !main.parentId && new URL(main.url).pathname === `/projects/${project}/`;
  });
  const topic = () => page.evaluate<string>("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Mobile',body:'Release?'}}).then(r => r.thread.id)");
  const a = await topic(), b = await topic();
  const owner_id = "system.discussions", body = "Tested";
  withPersonNotices(home.home, true, ({ all }) => all.choose({ owner_id, channel_id: "message" }, "gentle"));
  const incoming = (thread_id: string | null) => ({
    project_id, thread_id, message_id: kim.say([body], thread_id)[0]!, body, author: "Kim", title: thread_id ? "Mobile" : "Discussion",
  });
  const current = () => withPersonNotices(home.home, false, ({ all }) => all.current().filter(row => row.content.open?.surface === "discussion"))!;
  const open = async (thread_id: string | null, across = false, waiting?: ReturnType<typeof incoming>) => {
    const latest = incoming(thread_id), { message_id } = latest, unread = waiting ? [waiting, latest] : [latest];
    tellDiscussions(home.home, unread);
    tellDiscussions(home.home, unread);
    const rows = current();
    assert.equal(rows.length, unread.length, "one notice per conversation after two deliveries");
    const id = rows.find(row => row.content.open?.id === discussionPlace(thread_id, message_id))!.notification_id;
    // More words arrive before the click. Leave two full pages after the target even if the viewport immediately asks for one more.
    const latestId = kim.say([...numbered("more", 115), body], thread_id).at(-1)!;
    const button = `[data-notice="${id}"] [data-notice-open]`;
    await page.evaluate("document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))");
    await page.click("[data-bar-you]");
    await page.click("[data-bar-notices]");
    await page.wait(`document.querySelector('${button}')?.checkVisibility()`);
    if (waiting) assert.equal(current().filter(row => row.state === "new").length, 2);
    await Promise.all([across && arrived(project_id), page.click(button)]);
    await page.wait(`document.body?.dataset.projectId === '${project_id}' && ${highlighted(bottom)} === '${message_id}'`);
    await page.wait(`(() => {
      const row = ${said(bottom, message_id)}, stream = document.querySelector('${bottom}');
      if (!row?.checkVisibility()) return false;
      const box = row.getBoundingClientRect(), view = stream.getBoundingClientRect();
      return box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
    })()`);
    assert.equal(await page.evaluate("molisWorkDiscussion.target().threadId"), thread_id ?? "");
    assert.equal(await page.evaluate("location.hash"), "");
    assert.equal(await page.evaluate(`document.querySelector('${bottom} > [data-discussion-unread]') === null`), true,
      "a historical page reached by notification must not report a partial unread total");
    const showing = (id: string) => `molisWorkDiscussion.showingPlace(${JSON.stringify(discussionPlace(thread_id, id))})`;
    assert.deepEqual(await page.evaluate(`[${showing(message_id)}, ${showing(latestId)}]`), [true, false]);
    const position = () => kim.position(thread_id ?? ""), target = kim.sequence(message_id);
    for (const until = Date.now() + 5_000; position() < target && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 40));
    const last = kim.sequence((await view(page, bottom)).lastId);
    assert.ok(position() >= target && position() <= last && last < kim.sequence(latestId), "read the message in view without skipping to the end");
  };
  await page.fill(railInput, "Main draft");
  await saveDrafts(page);
  // A refresh reached the folded panel. Revealing its old rows on the way to a topic must not mark them as seen.
  await returnToBottom(page);
  await page.click("[data-assistant-panel-close]");
  const waiting = incoming(null);
  await page.evaluate("molisWorkDiscussion.openInBottom().then(() => molisWorkDiscussion.leaveBottom())");
  await page.wait(`${said(bottom, waiting.message_id)}?.checkVisibility() === false`);
  await open(a, false, waiting);
  assert.equal(current().find(row => row.content.open?.id === discussionPlace(null, waiting.message_id))?.state, "new");
  assert.ok(kim.position() < kim.sequence(waiting.message_id));
  await page.fill(bottomInput, "Topic draft");
  await saveDrafts(page);
  // The work bar hides the personal menu while the bottom conversation is expanded.
  await page.click("[data-assistant-panel-close]");
  assert.equal(await page.evaluate(`document.querySelector('${bottomInput}').value`), "Topic draft");
  await open(null);
  await page.wait(`document.querySelector('${bottomInput}').value === 'Main draft'`);
  const other = await home.project("Discussion");
  await Promise.all([arrived(other.project_id), page.command("Page.navigate", { url: `${home.origin}/projects/${other.project_id}/` })]);
  await page.wait(`document.body?.dataset.projectId === '${other.project_id}' && globalThis.molisWorkDiscussion && document.readyState === 'complete'`);
  await open(b, true);
  assert.equal(await page.evaluate(`document.querySelector('${bottomInput}').value`), "", "same title, different draft");
});

test("125-3a: a level is picked by keyboard and goes back when it was not kept; the list and the stack put things off and bring them back", { timeout: 180_000 }, async t => {
  const TODO = builtinPluginUuid("todo"), home = await openTestHome(t), project = await home.createProject("River screening", [TODO]);
  const tell = (key: string, literal: string) => withPersonNotices(home.home, true, notices => notices.raise("done", project.project_id, { text: { literal }, open: { surface: TODO, id: key, project_id: project.project_id } }, key));
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1280, 860);
  await page.command("Page.navigate", { url: `${home.origin}/projects/${project.project_id}/` });
  await page.wait("document.readyState === 'complete' && typeof molisWorkRequest === 'function'");
  const press = (key: string) => page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true })), undefined`);
  const post = (body: object) => page.evaluate(`molisWorkRequest("/api/notifications", { body: ${JSON.stringify(body)} }).then(() => true)`);
  // The Host's answer to what waits, with the tasks this test says wait; a change of the person's is refused while \`refusing\`.
  await page.evaluate(`(() => {
    const real = window.fetch; globalThis.tasks = []; globalThis.refusing = false;
    window.fetch = (input, init) => { const url = String(input?.url ?? input);
      if (refusing && url.endsWith("/api/notifications") && init?.method === "POST") return Promise.resolve(Response.json({ error: { code: "actions.execution_failed", message: "refused" } }, { status: 500 }));
      return /\\/api\\/attention\\?/.test(url) ? real(input, init).then(answer => answer.json()).then(body => Response.json({ ...body, tasks: { tasks, issues: [] } })) : real(input, init); };
  })()`);

  await t.test("a banner whose claim did not get through is offered again", async () => {
    await page.evaluate("globalThis.refusing = true, undefined");
    withPersonNotices(home.home, true, notices => { notices.all.choose({ owner_id: "system.platform", channel_id: "stuck" }, "strong"); notices.raise("stuck", null, { text: { literal: "Not sent" } }, "refused"); });
    await page.evaluate("globalThis.refused = 0, addEventListener('unhandledrejection', () => refused++), document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))");
    await page.wait("document.querySelector('[data-bar-notices-count]').textContent === '1'");
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(await page.evaluate("document.querySelectorAll('.notice-banner').length + refused"), 0);
    await page.evaluate("globalThis.refusing = false, document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))");
    await page.wait("document.querySelector('.notice-banner')?.textContent.includes('Not sent')");
    await page.click("[data-banner-close]");
    withPersonNotices(home.home, false, notices => { notices.over("stuck", "refused"); notices.all.choose({ owner_id: "system.platform", channel_id: "stuck" }, null); });
    await page.evaluate("document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))");
  });

  await t.test("设置 › 通知 in the desktop app: what is missing while the system has it off, and the quiet it brings while it is on", async () => {
    const open = "document.dispatchEvent(new CustomEvent('molis-work:open-settings-path', { detail: { href: location.origin + '/settings/notifications' } }))";
    const shows = (part: string) => `document.querySelector('[data-system-${part}]')?.checkVisibility() === true`, bound = "document.querySelector('[data-notification-settings]')?.dataset.bound === ''";
    await page.evaluate(`globalThis.asked = [], globalThis.delivery = "off", globalThis.molisWorkSystemNotices = { state: async () => delivery, sample: async () => { asked.push("sample"); return delivery; }, openSettings: async () => { asked.push("settings"); } }, ${open}`);
    await page.wait(`${bound} && ${shows("off")} && !(${shows("quiet")})`);
    await page.click("[data-system-settings]");
    // They turned it on there and came back.
    await page.evaluate("globalThis.delivery = 'on', document.documentElement.dataset.windowActive = 'false', undefined");
    await page.evaluate("document.documentElement.dataset.windowActive = 'true', undefined");
    await page.wait(`!(${shows("off")}) && ${shows("quiet")}`);
    await page.evaluate("document.querySelector('[data-kind][data-channel=confirm] [data-notice-try]').click()");
    await page.wait("asked.join() === 'settings,sample'");
    assert.equal(await page.evaluate("document.querySelectorAll('.notice-banner').length"), 0, "the system shows the sample");
    await page.evaluate("globalThis.delivery = 'off', document.querySelector('[data-kind][data-channel=confirm] [data-notice-try]').click()");
    await page.wait("document.querySelector('.notice-banner')");
    await page.click("[data-banner-close]");
    await page.click("[data-cover-close]");
    await page.evaluate("delete globalThis.molisWorkSystemNotices");
  });

  await t.test("设置 › 通知", async () => {
    await page.evaluate("document.dispatchEvent(new CustomEvent('molis-work:open-settings-path', { detail: { href: location.origin + '/settings/notifications' } }))");
    const level = (channel: string) => `document.querySelector('[data-kind][data-owner="system.platform"][data-channel="${channel}"] [aria-checked=true]')?.dataset.level`;
    await page.wait(`${level("confirm")} === 'strong' && document.querySelector('[data-notification-settings]').dataset.bound === ''`);
    await page.evaluate("document.querySelector('[data-kind][data-channel=confirm] [aria-checked=true]').focus()");
    await press("ArrowRight");
    await page.wait(`${level("confirm")} === 'gentle' && document.querySelector('[data-toast-action]')?.checkVisibility()`);
    assert.equal(await page.evaluate("document.activeElement.dataset.level"), "gentle", "the focus moves with the level");
    await press("ArrowDown");
    assert.equal(await page.evaluate("document.activeElement.closest('[data-kind]').dataset.channel"), "done");
    await page.evaluate("document.querySelector('[data-toast-action]').click()");
    await page.wait(`${level("confirm")} === 'strong'`);

    await page.evaluate("globalThis.refusing = true, document.querySelector('[data-kind][data-channel=done] [data-level=off]').click()");
    await page.wait("document.querySelector('[data-kind][data-channel=done] + .settings-form-error')?.textContent");
    assert.equal(await page.evaluate(level("done")), "gentle", "back to what it was, with the reason beside it");
    await page.evaluate("globalThis.refusing = false");
    await page.click("[data-cover-close]");
  });

  await t.test("the list", async () => {
    tell("one", "First"); tell("two", "Second");
    const texts = "[...document.querySelectorAll('[data-notice-group=fresh] .notice-row__text')].map(node => node.textContent)", said = "document.querySelector('[data-notice-said]').textContent";
    await page.wait("document.querySelector('[data-bar-you]').dataset.dot === 'news'");
    await page.click("[data-bar-you]"); await page.click("[data-bar-notices]");
    await page.wait(`${texts}?.length === 2 && document.activeElement.matches('[data-notice-open]')`);
    assert.equal(await page.evaluate("document.querySelector('[data-bar-you]').dataset.dot ?? ''"), "", "the open list puts the dot out");
    await press("ArrowDown");
    const place = "({ text: document.activeElement.querySelector('.notice-row__text').textContent, top: document.activeElement.getBoundingClientRect().top })", before = await page.evaluate<{ text: string; top: number }>(place);
    tell("three", "Third");
    await page.wait(`${texts}.length === 3`);
    const now = await page.evaluate<typeof before>(place);
    assert.equal(now.text, before.text, "what is being read keeps the focus");
    assert.ok(Math.abs(now.top - before.top) <= 1, `and its place: ${before.top} → ${now.top}`);

    await press("Backspace");
    await page.wait(`${said} !== '' && ${texts}.length === 2`);
    await page.evaluate("document.querySelector('[data-notice-undo]').click()");
    await page.wait("[...document.querySelectorAll('[data-notice-group=earlier] .notice-row__text')].some(node => node.textContent === 'First')");

    await press("l");
    await page.wait("document.querySelector('.notice-menu:popover-open')");
    assert.equal(await page.evaluate("document.querySelectorAll('.notice-menu [data-choice]').length"), 4, "an hour, tomorrow, fewer like this, remove");
    await page.evaluate("document.querySelector('.notice-menu [data-choice=\"2\"]').click()");
    await page.wait(`${texts}.length === 0 && ${said} !== ''`);
    const level = "molisWorkRequest('/api/notifications', { body: { levels: [{ owner_id: 'system.platform', channel_id: 'stuck', level: null }] } }).then(({ choices }) => choices.find(one => one.channel_id === 'done')?.level)";
    assert.equal(await page.evaluate(level), "silent", "one level down, not off");
    await post({ levels: [{ owner_id: "system.platform", channel_id: "done", level: null }] });
    await press("Escape");
    assert.equal(await page.evaluate("document.querySelector('[data-notifications]').hidden && document.activeElement.matches('[data-bar-you]')"), true);
  });

  await t.test("稍后 on the card stack", async () => {
    const task = (id: string, updated_at: string) => ({ id, title: id, subject: { kind: "sample", id }, source: { provider_id: "sample", capability_id: "sample.tasks" }, origin: { surface: "sample", title: "Sample", icon: "check" }, state: "approval", waiting: true, updated_at,
      executor: { kind: "plugin", label: "Sample" }, serves: [], scope: "project", commands: [], details: [], decisions: [], open: null });
    const show = (...tasks: object[]) => page.evaluate(`globalThis.tasks = ${JSON.stringify(tasks)}, document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"))`);
    const front = "document.querySelector('.work-stack-card')?.getAttribute('aria-label')", later = "[...document.querySelectorAll('[data-work-later-back]')].map(node => node.dataset.workLaterBack).join()";
    await show(task("first", "2026-12-23T10:00:00.000Z"), task("second", "2026-12-23T09:00:00.000Z"));
    await page.wait("document.querySelector('[data-work-state]').dataset.state === 'wait'");
    await page.click("[data-work-state]");
    await page.wait(`${front} === 'first'`);
    await press("l"); await page.wait("document.activeElement.matches('[data-choice=\"0\"]')"); await press("1");
    await page.wait(`${front} === 'second' && ${later} === 'first'`);
    // Something new about it brings it back before its time.
    await show(task("first", "2026-12-23T11:00:00.000Z"), task("second", "2026-12-23T09:00:00.000Z"));
    await page.wait(`${later} === ''`);
    await press("l"); await page.wait("document.activeElement.matches('[data-choice=\"0\"]')"); await press("1");
    await page.wait(`${later} === 'second'`);
    await page.click("[data-work-later-back]");
    await page.wait(`${later} === ''`);
    assert.equal(await page.evaluate("molisWorkRequest(document.body.dataset.routePrefix + '/api/attention?surface=').then(({ notifications }) => notifications.put_off.length)"), 0, "the Host let go of both: the one that changed, and the one taken back");
  });
});
