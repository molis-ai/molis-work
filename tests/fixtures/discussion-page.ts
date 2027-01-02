import assert from "node:assert/strict";
import { type TestContext } from "node:test";
import type { ChromeContext, ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { sharedGoalChrome } from "./goal-browser.js";
import { requiredHeadlessTestBrowser } from "./dedicated-headless-browser.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./home-runtime.js";

export type Page = Awaited<ReturnType<ChromeHarness["page"]>>;

// Keep the dedicated browser's 20-second command limit. Each case owns a context, including its second window.
const chrome = sharedGoalChrome({ commandTimeoutMs: 20_000 });
export const homes = new WeakMap<Page, Awaited<ReturnType<typeof serveHomeRuntime>>>(), browsers = new WeakMap<Page, Pick<ChromeHarness, "page" | "event">>();

/** In the page, `openDiscussion()` shows the discussion on the right when it is not there, and reads it again. */
export async function withOpener(page: Page) {
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.openDiscussion = () => {
    if (!document.querySelector("[data-discussion-pane]")?.checkVisibility()) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "discussion", focus: false } }));
    return molisWorkDiscussion.open();
  };
  // An answer that went missing is asked for again after a while (1.5, 6 and 20 seconds): here at once, so what is left to the person comes soon.
  // A line said here is as tall as a few: what is in view is a page of messages, whatever the discussion's own spacing.
  document.addEventListener("DOMContentLoaded", () => document.head.insertAdjacentHTML("beforeend", "<style>.mw-disc-msg{min-height:62px}</style>"));
  const later = globalThis.setTimeout;
  globalThis.setTimeout = (run, ms, ...rest) => later(run, [1500, 6000, 20000].includes(ms) ? 30 : ms, ...rest);` });
}

/** Opens a new project's discussion on the right as Lee. `named: false` stops where the name is asked for. */
export async function discussion(t: TestContext, goal?: string, plugins: readonly string[] = [], { named = true } = {}) {
  // Hooks run in the order they are registered, and one that fails stops the rest: the context closes before the Home it writes in.
  let context: ChromeContext | undefined;
  t.after(() => context?.close());
  const f = await serveHomeRuntime(t);
  const { project_id } = await f.project("Discussion", [...(goal ? ["goals"] : []), ...plugins].map(builtinPluginUuid));
  if (goal) {
    const response = await f.request("/projects/" + project_id + "/api/plugins/" + builtinPluginUuid("goals") + "/goals", {
      method: "POST", body: { title: goal, outcome: "Share the project goal", idempotency_key: randomUUID() },
    });
    assert.equal(response.status, 201);
  }
  requiredHeadlessTestBrowser();
  const browser = await chrome.harness();
  assert.ok(browser);
  context = await browser.context();
  const page = await context.page();
  homes.set(page, f);
  browsers.set(page, { page: context.page.bind(context), event: browser.event.bind(browser) });
  await withOpener(page);
  await page.command("Page.navigate", { url: f.origin + "/projects/" + project_id + "/" });
  await page.wait("globalThis.molisWorkDiscussion && document.querySelector('[data-side-tool=discussion]')");
  await page.evaluate("openDiscussion()");
  await page.wait("document.querySelector('[data-discussion-name-form]')?.checkVisibility()");
  if (!named) return page;
  await page.fill("[data-discussion-name-form] input", "Lee");
  await page.click("[data-discussion-name-form] button");
  await page.wait(ready);
  await connect(page);
  return page;
}

export async function connect(page: Awaited<ReturnType<ChromeHarness["page"]>>) {
  // Control refresh timing explicitly. Reads and writes still go to the project's local IM service.
  await page.evaluate(`(async () => {
    molisWorkDiscussion.closeEvents();
    const request = globalThis.molisWorkRequest;
    const {room} = await request('/im/api/projects/' + document.body.dataset.projectId + '/room', {body:{}});
    globalThis.roomPath = '/im/api/rooms/' + room.id;
    globalThis.readMessages = async () => (await request(roomPath + '/messages?limit=50')).messages.map(m => m.body);
    globalThis.imRequest = request;
    globalThis.discussionDraft = () => document.querySelector('[data-discussion-input]').value;
  })()`);
}

export const railInput = "[data-discussion-input]", assistantInput = "[data-assistant-composer] .mw-composer__input";

export const rail = "[data-discussion-pane]", stepTitle = "[data-discussion-topic-title]", stepFirst = "[data-discussion-topic-body]";

export const stepSend = "[data-discussion-step] button[type=submit]", noticeButton = " [data-discussion-notices] button";

export const topicTitles = "imRequest(roomPath).then(r => r.threads.map(t => t.title))";

export const railNotice = `document.querySelector('${rail} [data-discussion-notices]')`;

/** The room is open to this person: it has their name and takes words. */
export const ready = "document.querySelector('[data-discussion-form]')?.checkVisibility() && document.querySelector('[data-discussion-name-gate]').hidden";

/** What the menu beside a message offers, by its words in the dictionary. */
export const MORE = { revise: "workbench.discussion.conclusion-revise", topic: "workbench.discussion.start-topic", share: "workbench.discussion.share-main", edit: "workbench.discussion.edit", delete: "common.control.delete", copy: "common.control.copy", ask: "workbench.discussion.ask-assistant" };

/** Presses one of a message's buttons, or a line of its menu. `row` is an expression of the message. */
export const pressAct = (row: string, name: string) => name in MORE
  ? `(() => { const row = ${row}; row.querySelector('[data-discussion-act=more]').click(); const line = [...row.querySelectorAll('[data-choice]')].find(node => node.textContent.trim() === t.text('${MORE[name as keyof typeof MORE]}')); line.click(); })()`
  : `${row}.querySelector('[data-discussion-act=${name}]').click()`;

/** Loses the answer to what is written next after the service has taken it: a message, or the topic or shared reply that ends so. */
export const loseAnswer = (ending = "/messages") => `globalThis.sentIds = []; globalThis.answered = false; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
  const response = await imRequest(path, options);
  if (path.endsWith('${ending}') && options?.body) {
    sentIds.push(options.body.client_id);
    if (!globalThis.answered) throw Error('lost acknowledgement');
  }
  return response;
}, imRequest)`;

/** What was typed is saved a moment later; this saves it now. */
export const saveDrafts = (page: Page) => page.evaluate(`(() => {
  const writes = []; document.dispatchEvent(new CustomEvent('molis-work:draft-flush', {detail:{waitUntil: write => writes.push(write)}}));
  return Promise.all(writes).then(() => {});
})()`);

/** Looks for words, from the button that opens the finder when it is folded. */
export async function seek(page: Page, words: string) {
  if (!await page.evaluate("document.querySelector('[data-discussion-search]').checkVisibility()")) await page.click("[data-discussion-find]");
  await page.fill("[data-discussion-search]", words);
}

/** Opens a topic from the list, which makes way for its messages; `""` is the main discussion. */
export async function pickTopic(page: Page, id: string) {
  if (!await page.evaluate("document.querySelector('[data-discussion-topics]').checkVisibility()")) await page.click("[data-discussion-topics-toggle]");
  await page.click(`[data-discussion-topics] [data-discussion-topic="${id || "main"}"]`);
}

export async function reload(page: Page) {
  await page.command("Page.navigate", { url: await page.evaluate<string>("(window.beforeReload = true, location.href)") });
  await page.wait("!window.beforeReload && globalThis.molisWorkDiscussion && document.readyState === 'complete'");
  await page.evaluate("openDiscussion()");
  await page.wait(ready);
  await connect(page);
}

/** A second member. This machine's room admits one person, so their words go straight into its store. */
export async function colleague(t: TestContext, page: Page) {
  const db = openTestSqlite(join(homes.get(page)!.home, "server", "server.sqlite"));
  t.after(() => db.close());
  const room = (await page.evaluate<string>("roomPath")).split("/").at(-1)!;
  db.prepare("INSERT INTO mw_members(id,display_name) VALUES('kim','Kim')").run();
  const say = (bodies: string[], thread: string | null = null, at = new Date()) => bodies.map(body => {
    const id = randomUUID();
    db.prepare("INSERT INTO im_messages(id,room_id,thread_id,author_id,body,created_at) VALUES(?,?,?,'kim',?,?)").run(id, room, thread, body, at.toISOString());
    return id;
  });
  const sequence = (id: string) => (db.prepare("SELECT sequence FROM im_messages WHERE id=?").get(id) as { sequence: number }).sequence;
  const position = (target = "") => (db.prepare("SELECT sequence FROM im_read_positions WHERE room_id=? AND member_id<>'kim' AND target=?").get(room, target) as { sequence: number } | undefined)?.sequence ?? 0;
  return { say, sequence, position };
}

export async function wideDiscussionWithKim(t: TestContext) {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  return { page, kim };
}

export const numbered = (label: string, count: number) => Array.from({ length: count }, (_, index) => `${label} ${index + 1}`);

export const side = "[data-discussion-messages]";

/** Reads what a person sees: the first message in view, how far it sits from the top edge, and the last one fully in view. */
export const view = (page: Page, stream: string) => page.evaluate<{ first: string; offset: number; last: string; lastId: string }>(`(() => {
  const box = document.querySelector('${stream}').getBoundingClientRect();
  const rows = [...document.querySelectorAll('${stream} > [data-message]')].map(node => ({ node, at: node.getBoundingClientRect() }));
  const first = rows.find(row => row.at.bottom > box.top), last = rows.filter(row => row.at.bottom <= box.bottom + 1).at(-1);
  const words = row => row.node.querySelector('.mw-disc-msg-body').textContent;
  return { first: words(first), offset: Math.round(first.at.top - box.top), last: words(last), lastId: last.node.dataset.message };
})()`);

export async function wheel(page: Page, stream: string, deltaY: number) {
  const point = await page.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector('${stream}').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  const before = await page.evaluate(`document.querySelector('${stream}').scrollTop`);
  await page.command("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY });
  await page.wait(`document.querySelector('${stream}').scrollTop !== ${before}`);
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
}

/** A position is written after the person has seen the message: wait for it, then check it is exactly that. */
export async function readsTo(kim: Awaited<ReturnType<typeof colleague>>, id: string, message: string) {
  for (const until = Date.now() + 5_000; kim.position() !== kim.sequence(id) && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(kim.position(), kim.sequence(id), message);
}

export const near = (actual: number, expected: number, message: string) => assert.ok(Math.abs(actual - expected) <= 2, `${message}: ${actual} vs ${expected}`);

export const backTo = (place: string) => `document.querySelector('${place} [data-discussion-back]')`;

export const highlighted = (stream: string) => `document.querySelector('${stream} > [data-highlight=true]')?.dataset.message`;

/** To the end the way a trackpad goes there: close to it first, then a little at a time. */
export async function easeToEnd(page: Page) {
  const gap = () => page.evaluate<number>(`(() => { const s = document.querySelector('${side}'); return s.scrollHeight - s.scrollTop - s.clientHeight; })()`);
  await wheel(page, side, await gap() - 160);
  let near = await gap();
  assert.ok(near > 100 && near < 240, `close to the end: ${near}`);
  const point = await page.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector('${side}').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  for (let step = 0; step < 60 && near > 1; step += 1) {
    await page.command("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY: 8 });
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    const now = await gap();
    assert.ok(now <= near + 60, `never thrown back: ${near} px from the end, then ${now}`);
    near = now;
  }
  assert.deepEqual(await page.evaluate(`(() => { const s = document.querySelector('${side}'); return [s.scrollHeight - s.scrollTop - s.clientHeight <= 1, s.dataset.follow, document.querySelector('[data-discussion-latest]').hidden]; })()`), [true, "following", true]);
}

/** What is loaded is one unbroken run of the conversation. */
export async function unbroken(page: Page, all: string[], message: string) {
  const here = await page.evaluate<string[]>(`[...document.querySelectorAll('${side} > [data-message]')].map(n => n.dataset.message)`), from = all.indexOf(here[0]!);
  assert.deepEqual(here, all.slice(from, from + here.length), message);
  return { from, to: from + here.length };
}

export const pause = (page: Page, ms: number) => page.evaluate(`new Promise(resolve => setTimeout(resolve, ${ms}))`);

// What follows walks through topics, search and objects together: with the messages folded away, closed or redrawn meanwhile.
export const press = async (page: Page, key: "Enter" | "Escape" | "Tab", modifiers = 0) => {
  const named = { key, code: key, windowsVirtualKeyCode: { Enter: 13, Escape: 27, Tab: 9 }[key], modifiers };
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", ...named, ...(key === "Enter" ? { text: "\r" } : {}) });
  await page.command("Input.dispatchKeyEvent", { type: "keyUp", ...named });
};

/** Turns the discussion's own live updates back on, as they are for a person. */
export async function live(page: Page) {
  await page.command("Page.enable");
  await page.command("Page.navigate", { url: await page.evaluate<string>("location.href") });
  await page.wait("globalThis.molisWorkDiscussion && window.molisComposerProgram && document.readyState === 'complete'");
  await page.evaluate("openDiscussion()");
  await page.wait(`${ready} && document.querySelector('[data-discussion-pane]').checkVisibility()`);
  await page.evaluate(`(async () => {
    globalThis.imRequest = globalThis.molisWorkRequest;
    const {room} = await imRequest('/im/api/projects/' + document.body.dataset.projectId + '/room', {body:{}});
    globalThis.roomPath = '/im/api/rooms/' + room.id;
  })()`);
}

/** What is offered back, kept within reach however slow the machine is. */
export const holdOffers = (page: Page) => page.evaluate(`(() => {
  const show = molisToast;
  globalThis.offers = [];
  globalThis.molisToast = (said, options) => { offers.push({ said, undo: options?.undo }); show(said, { ...options, duration: 30_000 }); };
})()`);

export const noteText = "[data-discussion-note-text]", noteSave = "[data-discussion-note-save]", noteForm = "[data-discussion-note] form";

export const said = (stream: string, id: string) => `document.querySelector('${stream} > [data-message="${id}"]')`;

export const tick = (place: string, id: string) => `document.querySelector('${place} [data-discussion-tick="${id}"] input')`;

export const conclusions = "imRequest(roomPath + '/conclusions').then(r => r.items)";

/** A topic with a question it came from and two answers in it, one of them this person's. */
export async function decided(page: Page, kim: Awaited<ReturnType<typeof colleague>>) {
  const [asked] = kim.say(["Do we ship mobile too?"]);
  const topic = await page.evaluate<string>(`imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Mobile',source_message_id:'${asked}'}}).then(r => r.thread.id)`);
  const [tested, agreed] = kim.say(["Two of three runs lost the draft.", "Desktop first, then."], topic);
  await page.evaluate(`molisWorkDiscussion.openThread('${topic}')`);
  await page.wait(`${said(side, agreed!)}?.checkVisibility()`);
  return { asked: asked!, topic, tested: tested!, agreed: agreed! };
}

export const act = (page: Page, id: string, name: string, stream = side) => page.evaluate(pressAct(said(stream, id), name));

/** Holds the answer to a conclusion back until the page says so, after the service has taken it. */
export const holdAnswer = `globalThis.gate = Promise.withResolvers(); globalThis.saves = []; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
  if (!path.endsWith('/conclusions') || !options?.body) return imRequest(path, options);
  saves.push(options.body.client_id);
  if (globalThis.refusing) { await gate.promise; throw Object.assign(Error('refused'), {status:400,text_key:'common.error.invalid'}); }
  const answer = await imRequest(path, options);
  await gate.promise;
  return answer;
}, imRequest)`;

export const write = async (page: Page, id: string, words: string) => {
  await act(page, id, "note");
  await page.wait(`document.querySelector('${rail} ${noteText}')`);
  await page.fill(`${rail} ${noteText}`, words);
};

/** Once what ends so is written, the messages can no longer be read. */
export const unreadableAfter = (ending: string) => `globalThis.written = false; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
  if (written && path.includes('/messages?')) throw Error('offline');
  const answer = await imRequest(path, options);
  if (path.endsWith('${ending}') && options?.body) globalThis.written = true;
  return answer;
}, imRequest)`;

// What follows uses the discussion the way hands do: a mouse over a message, the keyboard alone, and a finger on a phone.
export const dockLists = "document.querySelector('[data-discussion-drawer]')", dockOpen = "document.querySelector('[data-discussion-pane]').checkVisibility()";

/** The middle of it, once it has stood still for a moment (a panel can yet begin to move) and nothing else covers it there. */
export const pointOf = (page: Page, selector: string) => page.evaluate<{ x: number; y: number }>(`(async () => {
  let seen = "";
  for (let was = "", still = 0, until = Date.now() + 14_000; Date.now() < until; await new Promise(resolve => setTimeout(resolve, 60))) {
    const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find(one => one.checkVisibility()), box = node?.getBoundingClientRect();
    const x = box && box.x + box.width / 2, y = box && box.y + box.height / 2, now = x + "," + y;
    const top = box && document.elementFromPoint(x, y);
    still = box && now === was && node.contains(top) ? still + 1 : 0;
    seen = !box ? "it is not shown" : "at " + now + " stands " + (top?.outerHTML.slice(0, 200) ?? "nothing") + ", the window is " + innerWidth + " by " + innerHeight;
    if (still >= 5) return { x, y };
    was = now;
  }
  throw Error("Nothing to press at " + ${JSON.stringify(selector)} + ": " + seen);
})()`);

/** Turns this page into a phone someone holds, with the conversation open. */
export async function onPhone(page: Page) {
  await page.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 780, mobile: true, deviceScaleFactor: 2 });
  await page.command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await reload(page);
  assert.ok(await page.evaluate("matchMedia('(pointer: coarse)').matches"));
  await page.evaluate("openDiscussion()");
  await page.wait(`document.querySelector('${side}').checkVisibility()`);
}

export async function tap(page: Page, selector: string) {
  const at = await pointOf(page, selector);
  await page.command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
  await page.command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** The same discussion in a second window of the same browser. */
export async function secondWindow(page: Page) {
  const other = await browsers.get(page)!.page();
  await withOpener(other);
  await other.command("Page.navigate", { url: await page.evaluate<string>("location.href") });
  await other.wait("globalThis.molisWorkDiscussion && document.readyState === 'complete'");
  await other.evaluate("openDiscussion()");
  await other.wait(ready);
  await connect(other);
  // Both are in view side by side: neither is put to sleep behind the other.
  for (const each of [page, other]) await each.command("Emulation.setFocusEmulationEnabled", { enabled: true });
  return other;
}

/** What is sent from here waits for `gate`, and then the service has it, has refused it, or has it without its answer coming back. */
export const hold = (then: "taken" | "refused" | "lost") => `globalThis.gate = Promise.withResolvers(); globalThis.molisWorkRequest = Object.assign(async (path, options) => {
  if (!path.endsWith('/messages') || !options?.body) return imRequest(path, options);
  await gate.promise;
  ${then === "refused" ? "throw Object.assign(Error('not taken'), { status: 422, code: 'im.invalid' });" : "const answer = await imRequest(path, options);"}
  ${then === "lost" ? "throw Error('no answer');" : then === "taken" ? "return answer;" : ""}
}, imRequest)`;
