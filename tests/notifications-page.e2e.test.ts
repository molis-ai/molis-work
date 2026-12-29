import assert from "node:assert/strict";
import test from "node:test";
import { discussionPlace } from "@molis-ai/molis-work-contracts/services/im";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { tellDiscussions } from "../apps/local-host/dist/notifications/platform-notices.js";
import { browsers, colleague, discussion, highlighted, homes, numbered, railInput, said, saveDrafts, side, view } from "./fixtures/discussion-page.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openTestHome } from "./fixtures/test-home.js";

test("IM-10 discussion notices go to the original words on the right, including from another project", { timeout: 150_000 }, async t => {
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
    await page.wait(`document.body?.dataset.projectId === '${project_id}' && ${highlighted(side)} === '${message_id}'`);
    await page.wait(`(() => {
      const row = ${said(side, message_id)}, stream = document.querySelector('${side}');
      if (!row?.checkVisibility()) return false;
      const box = row.getBoundingClientRect(), view = stream.getBoundingClientRect();
      return box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
    })()`);
    assert.equal(await page.evaluate("molisWorkDiscussion.target().threadId"), thread_id ?? "");
    assert.equal(await page.evaluate("location.hash"), "");
    assert.equal(await page.evaluate(`document.querySelector('${side} > [data-discussion-unread]') === null`), true,
      "a historical page reached by notification must not report a partial unread total");
    const showing = (id: string) => `molisWorkDiscussion.showingPlace(${JSON.stringify(discussionPlace(thread_id, id))})`;
    assert.deepEqual(await page.evaluate(`[${showing(message_id)}, ${showing(latestId)}]`), [true, false]);
    const position = () => kim.position(thread_id ?? ""), target = kim.sequence(message_id);
    for (const until = Date.now() + 5_000; position() < target && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 40));
    const last = kim.sequence((await view(page, side)).lastId);
    assert.ok(position() >= target && position() <= last && last < kim.sequence(latestId), "read the message in view without skipping to the end");
  };
  await page.fill(railInput, "Main draft");
  await saveDrafts(page);
  // A refresh reached the closed discussion. Revealing its old rows on the way to a topic must not mark them as seen.
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'discussion', close: true } }))");
  await page.wait(`!document.querySelector('${side}').checkVisibility()`);
  const waiting = incoming(null);
  await page.evaluate("molisWorkDiscussion.open()");
  await page.wait(`${said(side, waiting.message_id)}?.checkVisibility() === false`);
  await open(a, false, waiting);
  assert.equal(current().find(row => row.content.open?.id === discussionPlace(null, waiting.message_id))?.state, "new");
  assert.ok(kim.position() < kim.sequence(waiting.message_id));
  await page.fill(railInput, "Topic draft");
  await saveDrafts(page);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "Topic draft");
  await open(null);
  await page.wait(`document.querySelector('${railInput}').value === 'Main draft'`);
  const other = await home.project("Discussion");
  await Promise.all([arrived(other.project_id), page.command("Page.navigate", { url: `${home.origin}/projects/${other.project_id}/` })]);
  await page.wait(`document.body?.dataset.projectId === '${other.project_id}' && globalThis.molisWorkDiscussion && document.readyState === 'complete'`);
  await open(b, true);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "", "same title, different draft");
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
    const real = window.fetch; globalThis.tasks = []; globalThis.refusing = false; globalThis.levelChanges = [];
    window.fetch = (input, init) => { const url = String(input?.url ?? input);
      if (url.endsWith("/api/notifications") && init?.method === "POST") {
        const { levels } = JSON.parse(init.body);
        if (levels) levelChanges.push(levels);
      }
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
    const tryIt = "document.querySelector('[data-kind][data-channel=confirm]').click(), document.querySelector('.notice-menu:popover-open [data-choice=\"4\"]').click()";
    const shows = (part: string) => `document.querySelector('[data-system-${part}]')?.checkVisibility() === true`, bound = "document.querySelector('[data-notification-settings]')?.dataset.bound === ''";
    await page.evaluate(`globalThis.asked = [], globalThis.delivery = "off", globalThis.molisWorkSystemNotices = { state: async () => delivery, sample: async () => { asked.push("sample"); return delivery; }, openSettings: async () => { asked.push("settings"); } }, ${open}`);
    await page.wait(`${bound} && ${shows("off")} && !(${shows("quiet")})`);
    await page.click("[data-system-settings]");
    // Switch away while the system setting changes, then use the same notification form again.
    await page.evaluate("document.querySelector('[data-directory-panel=settings] [data-settings-section=appearance]').click()");
    await page.wait("document.querySelector('[data-settings-panel=appearance]')?.checkVisibility()");
    await page.evaluate("globalThis.delivery = 'on', document.documentElement.dataset.windowActive = 'false', undefined");
    await page.evaluate("document.querySelector('[data-directory-panel=settings] [data-settings-section=notifications]').click()");
    await page.wait(`${bound} && !(${shows("off")}) && ${shows("quiet")}`);
    await page.evaluate("globalThis.delivery = 'off', document.documentElement.dataset.windowActive = 'true', undefined");
    await page.wait(`${shows("off")} && !(${shows("quiet")})`);
    // A slow reply for the previous activation must not hide a more recent change.
    await page.evaluate(`(() => {
      const current = molisWorkSystemNotices.state;
      globalThis.oldState = Promise.withResolvers();
      molisWorkSystemNotices.state = () => {
        molisWorkSystemNotices.state = current;
        globalThis.stateHeld = true;
        return oldState.promise;
      };
      document.documentElement.dataset.windowActive = 'false';
    })()`);
    await page.evaluate("document.documentElement.dataset.windowActive = 'true', undefined");
    await page.wait("globalThis.stateHeld");
    // They turned it on there and came back.
    await page.evaluate("globalThis.delivery = 'on', document.documentElement.dataset.windowActive = 'false', undefined");
    await page.evaluate("document.documentElement.dataset.windowActive = 'true', undefined");
    await page.wait(`!(${shows("off")}) && ${shows("quiet")}`);
    await page.evaluate("oldState.resolve('off'), new Promise(requestAnimationFrame)");
    assert.equal(await page.evaluate(`!(${shows("off")}) && ${shows("quiet")}`), true, "a late off reply cannot replace on");
    await page.evaluate(tryIt);
    await page.wait("asked.join() === 'settings,sample'");
    assert.equal(await page.evaluate("document.querySelectorAll('.notice-menu').length"), 0, "one sample closes the only menu");
    assert.equal(await page.evaluate("document.querySelectorAll('.notice-banner').length"), 0, "the system shows the sample");
    await page.evaluate(`globalThis.delivery = 'off'; ${tryIt}`);
    await page.wait("document.querySelector('.notice-banner')");
    await page.click("[data-banner-close]");
    await page.click("[data-cover-close]");
    await page.evaluate("delete globalThis.molisWorkSystemNotices");
  });

  await t.test("设置 › 通知", async () => {
    await page.evaluate("document.dispatchEvent(new CustomEvent('molis-work:open-settings-path', { detail: { href: location.origin + '/settings/notifications' } }))");
    const kind = (channel: string) => `[data-kind][data-owner="system.platform"][data-channel="${channel}"]`, level = (channel: string) => `document.querySelector('${kind(channel)}')?.closest('[data-tier]').dataset.tier`;
    await page.wait(`${level("confirm")} === 'strong' && document.querySelector('[data-notification-settings]').dataset.bound === ''`);
    // Each group is one outcome; a kind is pressed to go to another, by hand or with the digit before it.
    await page.evaluate(`levelChanges.length = 0; document.querySelector('${kind("confirm")}').click()`);
    await page.wait("document.querySelector('.notice-menu:popover-open [aria-checked=true]')");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.notice-menu [role=menuitemradio]')].map(node => node.ariaChecked)"), ["true", "false", "false", "false"]);
    await press("2");
    await page.wait(`${level("confirm")} === 'gentle' && document.querySelector('[data-toast-action]')?.checkVisibility()`);
    assert.equal(await page.evaluate("document.activeElement.dataset.channel"), "confirm", "the focus goes along with it");
    await press("ArrowDown");
    assert.notEqual(await page.evaluate("document.activeElement.dataset.channel"), "confirm");
    await page.evaluate("document.querySelector('[data-toast-action]').click()");
    await page.wait(`${level("confirm")} === 'strong'`);

    await page.evaluate(`globalThis.refusing = true, document.querySelector('${kind("done")}').click()`);
    await page.evaluate("document.querySelector('.notice-menu:popover-open [data-choice=\"3\"]').click()");
    await page.wait(`document.querySelector('${kind("done")} + .settings-form-error')?.textContent`);
    assert.equal(await page.evaluate(level("done")), "gentle", "back to what it was, with the reason beside it");
    const change = (channel_id: string, level: string | null) => [{ owner_id: "system.platform", channel_id, level }];
    assert.deepEqual(await page.evaluate("levelChanges"), [change("confirm", "gentle"), change("confirm", null), change("done", "off")],
      "pick, undo and refusal each sent one change");
    await page.evaluate("globalThis.refusing = false");
    // Leave an unfinished schedule in the cached form, then change settings from the list.
    await page.click("[data-quiet-form=hours] summary");
    await page.evaluate("document.querySelector('[data-quiet-form=hours] [name=from]').value = '19:37'");
    await page.click("[data-quiet-form=hours] [data-quiet-except]");
    await page.evaluate(`globalThis.draftException = document.querySelector('[data-quiet-form=hours] [data-quiet-except][aria-pressed=true]').dataset.quietExcept`);
    await page.evaluate("document.querySelector('[data-directory-panel=settings] [data-settings-section=appearance]').click()");
    await page.wait("document.querySelector('[data-settings-panel=appearance]')?.checkVisibility()");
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
    await press("Escape");
    assert.equal(await page.evaluate("document.querySelector('[data-notifications]').hidden && document.activeElement.matches('[data-bar-you]')"), true);
    await page.click("[data-bar-you]"); await page.click("[data-bar-notices]");
    await page.click("[data-notice-mute]");
    await page.wait("!document.querySelector('[data-notice-undo]').hidden");
    await page.click("[data-notice-settings]");
    const done = '[data-kind][data-owner="system.platform"][data-channel="done"]';
    await page.wait(`document.querySelector('${done}')?.closest('[data-tier]').dataset.tier === 'silent'`);
    const draft = `document.querySelector('[data-quiet-form=hours] details')?.open &&
      document.querySelector('[data-quiet-form=hours] [name=from]')?.value === '19:37' &&
      document.querySelector('[data-quiet-form=hours] [data-quiet-except][aria-pressed=true]')?.dataset.quietExcept === draftException`;
    await page.wait("document.querySelector('[data-quiet-end]')?.checkVisibility()");
    assert.equal(await page.evaluate(draft), true, "the list updates the level and pause without replacing the unfinished form");
    await page.click("[data-quiet-end]");
    await page.wait("document.querySelector('[data-quiet-mute]')?.checkVisibility()");
    await page.evaluate("document.querySelector('[data-directory-panel=settings] [data-settings-section=appearance]').click()");
    await page.wait("document.querySelector('[data-settings-panel=appearance]')?.checkVisibility()");
    await page.evaluate("document.querySelector('[data-directory-panel=settings] [data-settings-section=notifications]').click()");
    await page.wait(`document.querySelector('${done}')?.closest('[data-tier]').dataset.tier === 'silent'`);
    assert.equal(await page.evaluate(draft), true, "the directory returns to the same schedule");
    await page.click(done);
    await page.wait("document.querySelector('.notice-menu:popover-open [aria-checked=true]')");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.notice-menu [role=menuitemradio]')].map(node => node.ariaChecked)"), ["false", "false", "true", "false"]);
    await press("Escape");
    await page.click("[data-cover-close]");
    await post({ levels: [{ owner_id: "system.platform", channel_id: "done", level: null }] });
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

test("the system notification lookup uses the person's earlier list even past its first page", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Reports");
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.command("Page.navigate", { url: `${home.origin}/projects/${project.project_id}/` });
  await page.wait("document.readyState === 'complete' && typeof molisWorkRequest === 'function'");
  withPersonNotices(home.home, true, notices => {
    for (let i = 0; i < 32; i++) notices.raise("done", null, { text: { literal: "Review " + i } }, "report:" + i);
    for (const row of notices.all.current()) notices.settle({ notice_id: row.notification_id }, "seen");
  });
  type Page = { items: { notification_id: string; text: { literal: string } }[]; next_cursor: string | null };
  const read = (query = "") => page.evaluate<Page>(`molisWorkRequest(${JSON.stringify("/api/notifications" + query)})`);
  const first = await read();
  assert.ok(first.next_cursor);
  const second = await read("?cursor=" + encodeURIComponent(first.next_cursor));
  const older = second.items[0]!;
  const lookup = () => read("?notification_id=" + encodeURIComponent(older.notification_id));
  assert.deepEqual(await lookup(), { items: [older], next_cursor: null });
  await page.evaluate(`molisWorkRequest("/api/notifications", { body: { state: "removed", notification_id: ${JSON.stringify(older.notification_id)} } })`);
  assert.deepEqual((await lookup()).items, []);
  assert.deepEqual((await read()).items, first.items);

  // Two presses while the list module still has to load must reach the same dialog.
  await page.click("[data-bar-you]");
  await page.wait("document.querySelector('[data-bar-notices]')?.checkVisibility()");
  await page.evaluate("(() => { const show = document.querySelector('[data-bar-notices]'); show.click(); show.click(); })()");
  const listing = "document.querySelector('[data-notifications]')";
  await page.wait(`${listing}?.checkVisibility() && ${listing}.querySelector('[data-notice-group=earlier] .notice-row__text')`);
  assert.equal(await page.evaluate("document.querySelectorAll('[data-notifications]').length"), 1);
  await page.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
  await page.wait(`${listing}.hidden`);
  await page.click("[data-bar-you]"); await page.click("[data-bar-notices]");
  await page.wait(`${listing}.checkVisibility()`);
  assert.equal(await page.evaluate("document.querySelectorAll('[data-notifications]').length"), 1);
});
