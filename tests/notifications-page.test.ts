import assert from "node:assert/strict";
import test from "node:test";
import { discussionPlace, readDiscussionPlace } from "@molis-ai/molis-work-contracts/services/im";
import type { PersonNotification } from "@molis-ai/molis-work-contracts/services/notifications";
import { type Context, runInNewContext } from "node:vm";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";
import type {} from "../apps/workbench/src/browser/notifications/system.js";

const TODO = "e09bb1cc-e709-492a-a1f8-b27ed89514c8";
let made = 0;
const notice = (more: Partial<PersonNotification>): PersonNotification => ({
  notification_id: `n${++made}`, owner_id: "system.platform", channel_id: "done", partition_id: "p", level: "gentle", unseen: true,
  arrived_at: "2026-12-23T10:00:00.000Z", from: "平台", kind: "办完了", text: { literal: "一条" }, banner: false, ...more,
});
const reminder = (more: Partial<PersonNotification> = {}) => notice({ owner_id: TODO, channel_id: "reminder", level: "strong", open: { surface: TODO, id: "t1", project_id: "p" }, ...more });
/** A page's own program with the page's words, in a realm of its own. */
const pageProgram = (path: string, realm: Context = {}) => {
  const page: Context = { document: {}, ...realm };
  Object.assign(page.document, { documentElement: {} });
  runInNewContext(pageTextScript("zh"), page);
  return browserModule(path, page);
};
const settled = () => new Promise<void>(resolve => setImmediate(resolve));

class Node_ extends EventTarget {
  dataset: Record<string, string> = {}; hidden = false; textContent = ""; ariaDescription: string | null = null;
  readonly attributes = new Set<string>();
  toggleAttribute(name: string, on: boolean) { if (on) this.attributes.add(name); else this.attributes.delete(name); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  checkVisibility() { return !this.hidden; }
}

/** The page's part of the notifications on a project page `p`, with the conversation, the plugin page in front and the Host given by the test. */
type System = NonNullable<typeof globalThis.molisWorkSystemNotices>;
function openPage(t: { after(run: () => void): void }, options: { front?: string; projectId?: string; location?: URL; openDiscussion?: (place: string) => void; showingPlace?: (place: string) => boolean; answer?: (body: Record<string, unknown>) => unknown; system?: Partial<System> } = {}) {
  const you = new Node_(), count = new Node_(), tile = new Node_(), panel = new Node_(), plugins = new Node_(), discussion = new Node_(), settings = new Node_(), card = new Node_(), asked = new Node_(), review = new Node_(), key = new Node_(), lifetime = new AbortController();
  discussion.dataset = { sideTool: "discussion" }; card.hidden = true; card.dataset = { agentReviewItem: "r1" }; asked.hidden = true; asked.dataset = { assistantAskedFrom: "part" }; review.hidden = true; review.dataset = { review: "yes-1" };
  tile.dataset = { pluginId: TODO, workSurfaceOpen: TODO }; panel.hidden = true; count.hidden = true;
  const place = { front: options.front ?? "home", settings: "", object: undefined as string | undefined }, sent: Record<string, unknown>[] = [];
  const root = { dataset: {} as Record<string, string> }, opened: unknown[][] = [];
  let rootChanged = () => {};
  const document = Object.assign(new EventTarget(), {
    hidden: false, documentElement: root,
    querySelector: (selector: string) => selector === "[data-bar-you]" ? you : selector === "[data-bar-notices-count]" ? count : selector === "[data-work-keys] [data-dialog-open]" ? key : selector === "[data-bar-menu=plugins]" ? plugins : selector.startsWith(".mw-menu__item") ? settings
      : selector.startsWith("[data-settings-panel") ? { checkVisibility: () => selector.includes(`"${place.settings}"`) } : selector.startsWith(".plugin-rail-items") ? { dataset: { workSurfaceOpen: place.front } } : null,
    querySelectorAll: (selector: string) => selector.startsWith(".plugin-rail-item[") ? [tile] : selector === "[data-side-tool]" ? [discussion] : selector.startsWith("[data-agent-review-item]") ? [card, review] : selector === "[data-question] [data-assistant-asked-from]" ? [asked] : [],
  });
  const location = options.location ?? new URL("http://localhost/projects/p/");
  const session = { signal: lifetime.signal, project: { id: options.projectId ?? "p" }, curId: null as string | null, urgentWorks: new Set<string>(), unreadWorks: new Set<string>() };
  const lookups: string[] = [], messages: unknown[] = [];
  let refreshes = 0;
  document.addEventListener("molis-work:attention-refresh", () => refreshes++);
  const { createNotifications, settingsPathOf } = browserModule("notifications/state", {
    document, CustomEvent, performance, URL, setTimeout, queueMicrotask, Element: Node_, t: { text: pageText("zh") },
    location: Object.assign(location, { assign(to: string) { location.href = new URL(to, location).href; } }),
    history: { replaceState(_state: unknown, _title: string, to: string) { location.href = new URL(to, location).href; } },
    molisWorkDiscussion: { showingPlace: options.showingPlace ?? (() => false) },
    MutationObserver: class { constructor(changed: () => void) { rootChanged = changed; } observe() {} disconnect() {} },
    ...(options.system ? { molisWorkSystemNotices: { state: async () => "on", pressed: async () => null, onPressed: async () => () => {}, ...options.system } } : {}),
    molisWorkRequest: async (path: string, { body }: { body: Record<string, unknown> }) => {
      if (body) sent.push(structuredClone(body)); else lookups.push(path);
      return options.answer?.(body) ?? {};
    },
  });
  const page = createNotifications({ host: { openItem: (...to: unknown[]) => { opened.push(to); }, showToast(message: unknown) { messages.push(message); } }, session, panel, openWork() {}, openDiscussion: options.openDiscussion ?? (() => {}), standsOpen: (id: string) => id === place.object, openOnItsPage() {}, changed() {}, putAway: () => undefined });
  t.after(() => lifetime.abort());
  const read = (items: PersonNotification[] | null, started = performance.now()) => document.dispatchEvent(new CustomEvent("molis-work:attention", { detail: { started, notifications: items && { items, put_off: [] } } }));
  return { page, read, lookups, messages, you, count, tile, plugins, discussion, settings, card, askedCard: asked, reviewCard: review, key, panel, session, sent, opened, place, document, lifetime, settingsPathOf,
    /** Another app comes in front of the desktop's window, or it is in front again. */
    windowActive(active: boolean) { root.dataset.windowActive = String(active); rootChanged(); }, asked: 0, get refreshes() { return refreshes; } };
}

test("the number counts what interrupts until it is seen, and what waits until it is done; what is in front of the person is left out", t => {
  const home = openPage(t);
  home.read([reminder(), reminder({ unseen: false }), notice({ channel_id: "confirm", level: "strong", waits: true, unseen: false, work_id: "w1" }), notice({ level: "gentle" })]);
  assert.deepEqual([home.count.textContent, home.count.hidden], ["2", false], "a seen reminder no longer counts, a seen approval still does");
  assert.equal(home.you.dataset.dot, "news");

  home.session.curId = "w1"; home.panel.hidden = false; home.page.look();
  assert.equal(home.count.textContent, "1", "the conversation it waits in is open");
  home.place.front = TODO; home.page.look();
  assert.equal(home.count.textContent, "1", "the list it stands in is in front, and does not say that its time came");
  home.place.object = reminder().open!.id; home.page.look();
  assert.deepEqual([home.count.textContent, home.count.hidden], ["", true], "the object itself is open");
  home.place.front = "home"; home.place.object = undefined; home.panel.hidden = true; home.page.look();
  assert.equal(home.count.textContent, "1", "it was seen there; the approval counts again once the person has moved on");
  home.read([notice({ channel_id: "confirm", level: "strong", waits: true, unseen: false, asks: ["r0", "r1"], open: { surface: "coding", project_id: "p" } })]);
  assert.equal(home.count.textContent, "1");
  home.card.hidden = false; home.page.look();
  assert.equal(home.count.textContent, "", "the approval's own card is on the page, wherever that is");
});

test("IM-10 a system notice keeps the message across projects and the destination consumes the link once", async t => {
  const location = new URL("http://localhost/projects/p/"), tapped = notice({
    channel_id: "message", partition_id: "another", open: { surface: "discussion", id: discussionPlace(null, "m1"), project_id: "another" },
  });
  const origin = openPage(t, { location, system: { pressed: async () => tapped.notification_id } });
  await settled();
  origin.read([tapped]);
  await settled();
  assert.equal(location.pathname, "/projects/another/");
  assert.deepEqual(origin.sent, [{ state: "seen", notification_id: tapped.notification_id }]);
  const opened = Promise.withResolvers<string>();
  openPage(t, { location, projectId: "another", openDiscussion: opened.resolve });
  assert.deepEqual(readDiscussionPlace(await opened.promise), { thread_id: "", message_id: "m1" });
  assert.equal(location.hash, "");
});

test("IM-10 the message in front is seen, another one in the same topic still opens at its own words", async t => {
  const to = (id: string) => notice({ channel_id: "message", level: "strong", open: { surface: "discussion", project_id: "p", id: discussionPlace("a", id) } });
  const here = to("m1"), next = to("m2"), calls: string[] = [];
  let press = () => {}, tapped: string | null = null;
  const home = openPage(t, {
    showingPlace: id => id === here.open!.id, openDiscussion: id => calls.push(id),
    system: { pressed: async () => tapped, onPressed: async listener => { press = listener; return () => {}; } },
  });
  home.read([here]);
  await settled();
  assert.deepEqual(home.sent, [{ state: "seen", notification_id: here.notification_id }]);
  home.read([next]);
  assert.equal(home.count.textContent, "1");
  tapped = next.notification_id;
  press();
  await settled();
  home.read([next]);
  assert.deepEqual(calls.map(readDiscussionPlace), [{ thread_id: "a", message_id: "m2" }]);
});

test("a kind turned down to its mark lights the plugin's icon only, and only in the space it is about", t => {
  const home = openPage(t);
  home.read([reminder({ level: "silent" })]);
  assert.deepEqual([home.tile.attributes.has("data-news"), home.you.dataset.dot, home.count.hidden], [true, undefined, true]);
  assert.equal(home.plugins.dataset.dot, "news", "its icon stands in a closed panel: the circle that opens it says so");
  home.read([reminder({ level: "silent", partition_id: "other", open: { surface: TODO, id: "t9", project_id: "other" } })]);
  assert.equal(home.tile.attributes.has("data-news"), false);
});

test("what only marks its place lights the discussion's tool, or the settings behind 你, until the person is there", async t => {
  const home = openPage(t), upkeep = notice({ level: "silent", channel_id: "upkeep", settings_path: "/settings/connections?connection=a" });
  home.read([notice({ level: "silent", channel_id: "message", open: { surface: "discussion", project_id: "p" } }), upkeep]);
  assert.deepEqual([home.discussion.dataset.dot, home.settings.dataset.dot, home.you.dataset.dot, home.plugins.dataset.dot], ["news", "news", "news", undefined]);
  home.place.settings = "connections"; home.page.look();
  assert.deepEqual([home.settings.dataset.dot, home.you.dataset.dot], [undefined, undefined]);
  assert.deepEqual(home.sent, [{ state: "seen", notification_id: upkeep.notification_id }]);
  await settled();
});

test("the conversations' own marks tell what waits from what is only new", t => {
  const home = openPage(t);
  home.read([notice({ channel_id: "confirm", level: "gentle", waits: true, unseen: false, work_id: "asks" }), notice({ work_id: "new" }), notice({ level: "gentle", unseen: false, work_id: "old" })]);
  assert.deepEqual([[...home.session.urgentWorks], [...home.session.unreadWorks]], [["asks"], ["new"]]);
});

test("what happens in front of the person is seen there: the open conversation, and on a plugin's page what only marks it", async t => {
  const home = openPage(t);
  home.session.curId = "w1";
  home.read([notice({ work_id: "w1" })]);
  assert.deepEqual(home.sent, [], "a conversation that is not open is not seen");
  home.panel.hidden = false; home.page.look(); home.page.look();
  assert.deepEqual(home.sent, [{ state: "seen", work_id: "w1" }], "asked once while it is under way");
  await settled();
  assert.equal(home.refreshes, 1);

  home.panel.hidden = true; home.place.front = TODO;
  const mark = reminder({ level: "silent" }), narrow = reminder();
  home.read([narrow, mark]);
  assert.deepEqual(home.sent.slice(1), [{ state: "seen", notification_id: mark.notification_id }], "an object not opened yet stays unseen");
  await settled();
  home.place.object = "another"; home.page.look();
  assert.equal(home.sent.length, 2);
  home.place.object = narrow.open!.id; home.page.look();
  assert.deepEqual(home.sent.slice(2), [{ state: "seen", notification_id: narrow.notification_id }], "opened on its own page, not from the notification");
});

test("what a part asks is in front of the person while its card stands in the conversation that handed the part over", async t => {
  const home = openPage(t);
  home.session.curId = "w1"; home.panel.hidden = false;
  const question = notice({ level: "strong", work_id: "part", waits: true, banner: true });
  home.read([question]);
  assert.deepEqual([home.sent, home.count.textContent], [[], "1"], "no card of the part on the page yet");
  home.askedCard.hidden = false; home.page.look();
  assert.deepEqual(home.sent, [{ state: "seen", notification_id: question.notification_id }], "this one alone: what else the part tells is not up");
  await settled();
  const approval = notice({ level: "strong", work_id: "part", waits: true, asks: ["yes-1"] }), below = notice({ level: "strong", work_id: "part", waits: true, asks: ["yes-2"] });
  home.read([notice({ level: "strong", work_id: "another", waits: true }), notice({ work_id: "part" }), below, approval]);
  assert.equal(home.sent.length, 1, "another part's asking, what the part only tells, and approvals whose cards are not up");
  home.reviewCard.hidden = false; home.page.look();
  assert.deepEqual(home.sent.slice(1), [{ state: "seen", notification_id: approval.notification_id }]);
});

test("what stands in a desktop window behind another app is not seen, and is once the person is back at it", async t => {
  const home = openPage(t, { system: {} });
  home.session.curId = "w1"; home.panel.hidden = false; home.windowActive(false);
  home.read([notice({ level: "strong", work_id: "w1", banner: true })]); await settled();
  assert.deepEqual([home.sent, home.count.textContent], [[], "1"], "the system tells them, and nothing here says they know");
  home.windowActive(true); await settled();
  assert.deepEqual(home.sent, [{ state: "seen", work_id: "w1" }]);
});

test("where the system shows the banners, the window takes only those the person has in front of them", async t => {
  const home = openPage(t, { system: {}, front: TODO });
  home.windowActive(true); home.place.object = reminder().open!.id;
  const here = reminder({ banner: true }), listed = reminder({ banner: true, open: { surface: TODO, id: "t9", project_id: "p" } }), away = notice({ level: "strong", work_id: "w2", banner: true }), quiet = notice({ level: "strong", work_id: "w3", held: true });
  home.read([here, listed, away, quiet]); await settled(); await settled();
  assert.deepEqual(home.sent, [{ state: "seen", notification_id: here.notification_id }, { banners: [quiet.notification_id] }],
    "what is open here is seen and what is quiet on this page is taken, so that they pop up nowhere; the others are left to the system, one that only stands in the list in front too");

  const never = openPage(t, { system: { state: async () => { never.asked++; return "unasked"; } } });
  never.windowActive(false);
  never.read([notice({ level: "strong", banner: true })]); await settled(); await settled();
  assert.deepEqual(never.sent, [], "behind another app nobody would see it here: the shell asks them now");
  assert.equal(never.asked, 1);
  never.windowActive(true); await settled();
  assert.equal(never.asked, 2, "back at the window it is offered again, whatever they answered");

  const off = openPage(t, { system: { state: async () => { off.asked++; return "off"; } } });
  off.windowActive(true); off.read([{ ...quiet, held: true }]); await settled();
  off.read([{ ...quiet, held: undefined, banner: true }]); await settled();
  assert.deepEqual([off.asked, off.sent], [2, []], "held back on that page only: it is offered on the next one");
});

test("a banner quiet on the page in front is offered as soon as the person moves to another page, with nothing read again", async t => {
  const quiet = notice({ level: "strong", work_id: "w3", banner: true, quiet_on: [TODO] });
  // Behind another app nothing is taken for the page in front, so the shell is asked only once there is a banner to offer.
  const home = openPage(t, { front: TODO, system: { state: async () => { home.asked++; return "off"; } } });
  const move = async (front: string) => { home.place.front = front; home.document.dispatchEvent(new CustomEvent("molis-work:place-changed")); await settled(); await settled(); };
  home.windowActive(false); home.read([quiet]); await settled();
  await move(TODO);
  assert.equal(home.asked, 0, "it is quiet on this page");
  await move("home");
  assert.deepEqual([home.asked, home.refreshes], [1, 0]);

  const system = openPage(t, { front: TODO, system: {} });
  system.windowActive(true); system.read([quiet]); await settled(); await settled();
  assert.deepEqual(system.sent, [{ banners: [quiet.notification_id] }], "taken here, so that the system shows none either");
  const other = openPage(t, { system: {} });
  other.windowActive(true); other.read([quiet]); await settled(); await settled();
  assert.deepEqual(other.sent, [], "on another page it is the system's to show");
});

test("a notification pressed outside the app opens once it is known here, or from the earlier ones, and only once", async t => {
  const one = reminder(), old = reminder({ unseen: false, open: { surface: TODO, id: "t2", title: "Tickets", project_id: "p" } });
  let pressed: string | null = one.notification_id, press = () => {};
  const system = { pressed: async () => { const id = pressed; pressed = null; return id; }, onPressed: async (listener: () => void) => { press = listener; return () => {}; } };
  const home = openPage(t, { system, answer: body => body ? {} : { items: [old] } });
  await settled(); await settled();
  assert.equal(home.refreshes, 1, "one pressed before this page was up is asked for");
  home.read([one]); await settled();
  assert.deepEqual(home.opened, [[TODO, "t1", ""]]);
  home.read([one]); await settled();
  assert.equal(home.opened.length, 1);

  pressed = old.notification_id; press(); await settled(); await settled();
  home.read([one]); await settled(); await settled();
  assert.deepEqual(home.opened.at(-1), [TODO, "t2", "Tickets"], "seen meanwhile, somewhere else");
});

test("an older notification is looked up by its own id, with different feedback for absence and a failed read", async t => {
  const old = reminder({ unseen: false }), other = reminder(), offline = new Error("Offline");
  for (const result of ["gone", "offline", "found"]) {
    const home = openPage(t, {
      system: { pressed: async () => old.notification_id },
      answer: () => {
        if (result === "offline") throw offline;
        return { items: result === "found" ? [old] : [] };
      },
    });
    await settled();
    home.read([other]);
    await settled();
    assert.deepEqual(home.lookups, ["/api/notifications?notification_id=" + old.notification_id]);
    assert.deepEqual(home.opened, result === "found" ? [[TODO, "t1", ""]] : []);
    assert.deepEqual(home.messages, result === "gone" ? [pageText("zh")("workbench.notification.no-longer-listed")] : result === "offline" ? [offline] : []);
    assert.deepEqual(home.sent, []);
  }
});

test("an empty check for a second system click does not cancel the one being opened", async t => {
  const one = reminder(), pending = Promise.withResolvers<string>();
  let first = true, press = () => {};
  const home = openPage(t, {
    system: { pressed: async () => { if (!first) return null; first = false; return pending.promise; }, onPressed: async listener => { press = listener; return () => {}; } },
  });
  await settled();
  press();
  await settled();
  pending.resolve(one.notification_id);
  await settled();
  home.read([one]);
  assert.deepEqual(home.opened, [[TODO, "t1", ""]]);
});

test("a delayed read of an earlier notification cannot reopen it over the next selection", async t => {
  const older = reminder({ unseen: false, open: { surface: TODO, id: "older", project_id: "p" } });
  const current = reminder();
  let id: string | null = older.notification_id, press = () => {};
  const read = Promise.withResolvers<{ items: PersonNotification[] }>();
  const home = openPage(t, {
    system: { pressed: async () => { const value = id; id = null; return value; }, onPressed: async listener => { press = listener; return () => {}; } },
    answer: body => body ? {} : read.promise,
  });
  await settled();
  home.read([current]);
  id = current.notification_id;
  press();
  await settled();
  home.read([current]);
  assert.deepEqual(home.opened, [[TODO, "t1", ""]]);
  read.resolve({ items: [older] });
  await settled();
  assert.deepEqual(home.opened, [[TODO, "t1", ""]]);
  assert.deepEqual(home.sent, [{ state: "seen", notification_id: current.notification_id }]);
});

test("a late seen receipt cannot leave for a different project after the next click or after disposal", async t => {
  const first = reminder({ open: { surface: "discussion", id: "thread", project_id: "another" } });
  const next = reminder();
  for (const dispose of [false, true]) {
    const location = new URL("http://localhost/projects/p/"), pending = Promise.withResolvers<void>();
    let id: string | null = first.notification_id, press = () => {};
    const home = openPage(t, {
      location,
      system: { pressed: async () => { const value = id; id = null; return value; }, onPressed: async listener => { press = listener; return () => {}; } },
      answer: body => body?.notification_id === first.notification_id ? pending.promise : {},
    });
    await settled();
    home.read([first, next]);
    assert.deepEqual(home.sent, [{ state: "seen", notification_id: first.notification_id }]);
    if (dispose) home.lifetime.abort();
    else {
      id = next.notification_id;
      press();
      await settled();
      home.read([{ ...first, unseen: false }, next]);
      assert.deepEqual(home.opened, [[TODO, "t1", ""]]);
    }
    pending.resolve();
    await settled();
    assert.equal(location.pathname, "/projects/p/");
  }
});

test("a seen mark that cannot be kept is not asked again at once", async t => {
  const home = openPage(t, { answer: () => { throw new Error("lost"); } });
  home.session.curId = "w1"; home.panel.hidden = false;
  home.read([notice({ work_id: "w1" })]); await settled();
  home.read([notice({ work_id: "w1" })]); await settled();
  assert.equal(home.sent.length, 1);
});

test("a read that failed, was asked for before the person's change, or is handed on again leaves what is shown as it is", async t => {
  const home = openPage(t), before = performance.now();
  home.session.curId = "w1"; home.panel.hidden = false;
  const one = notice({ level: "strong", channel_id: "stuck", work_id: "w1" });
  home.read([one]); await settled();
  home.panel.hidden = true; home.page.look();
  assert.equal(home.count.hidden, true, "seen here at once");
  home.read([one], before);
  assert.equal(home.count.hidden, true, "an older answer does not bring it back");
  home.read([reminder()]); home.read(null);
  assert.equal(home.count.textContent, "1", "a part that could not be read keeps its last answer");
});

test("an account that ends leaves no number, dot or listener behind", t => {
  const home = openPage(t);
  home.read([reminder()]); home.lifetime.abort();
  assert.deepEqual([home.count.hidden, home.count.textContent, home.you.dataset.dot, home.tile.attributes.size], [true, "", undefined, 0]);
  home.read([reminder()]);
  assert.equal(home.count.hidden, true);
});

test("P1-40: a notification opens settings addresses only, and a withdrawn plugin's in the project the person is in", t => {
  const { settingsPathOf } = openPage(t);
  assert.equal(settingsPathOf("/projects/personal/settings/plugins", "p"), "/projects/p/settings/plugins");
  assert.equal(settingsPathOf("/projects/personal/settings/plugins", undefined), "/projects/personal/settings/plugins");
  assert.equal(settingsPathOf("/settings/connections?connection=a", "p"), "/settings/connections?connection=a");
  for (const path of ["/projects/../settings/plugins", "//elsewhere/settings/a", "https://elsewhere/settings/a", "/api/settings/a", undefined]) assert.equal(settingsPathOf(path, "p"), "", String(path));
});

test("以后再说 offers this evening only while there is one, and says when each comes back", () => {
  const { noticeLater, waitingLater } = pageProgram("notifications/later");
  const at = (time: string) => new Date(`2026-12-23T${time}`), put: string[] = [];
  const times = (choices: readonly { pick(): void }[]) => { put.length = 0; for (const one of choices) one.pick(); return put.map(until => until === "changed" || until === "own" ? until : new Date(until).toTimeString().slice(0, 5)); };
  const keep = (until: string) => { put.push(until); }, own = () => { put.push("own"); };
  assert.deepEqual(times(waitingLater(keep, own, at("10:20"))), ["11:20", "18:00", "09:00", "changed", "own"]);
  assert.deepEqual(times(waitingLater(keep, own, at("18:30"))), ["19:30", "09:00", "changed", "own"]);
  assert.deepEqual(times(noticeLater(keep, at("23:30"))), ["00:30", "09:00"]);
  assert.equal(new Date(put[1]!).getDate(), 24, "the next morning, not the one after");
});

test("how something stands is what its tasks ask, whether the page shows it as an event or as a task", () => {
  const { waitingOf } = pageProgram("notifications/put-offs");
  const subject = { kind: "assistant_work", id: "w1" }, task = (id: string, updated_at: string, ...decisions: string[]) => ({ subject: { kind: "assistant_work", id }, updated_at, decisions: decisions.map(one => ({ id: one })) });
  const mark = (behind: object[], said?: string[]) => waitingOf(subject, "", behind, said).mark;
  assert.equal(mark([task("w1", "10:00", "r1"), task("w2", "10:00")], ["answer", ""]), mark([task("w2", "10:00"), task("w1", "10:05", "r1")]), "in either order, and with the task moved on behind the same approval");
  assert.notEqual(mark([task("w1", "10:00", "r1")]), mark([task("w1", "10:00", "r1", "r2")]));
  assert.notEqual(mark([task("w1", "10:00")]), mark([task("w1", "10:05")]), "one that names no answer has only its time to tell another question by");
  assert.notEqual(mark([], ["answer", ""]), mark([], ["blocked", ""]));
  assert.deepEqual({ ...waitingOf(subject, "Trip", [task("w2", "10:00", "r1")]) }, { subject, title: "Trip", asks: ["r1"], also: ["w2"], mark: 'asked:[["w2","r1"]]' });
});

test("what is put off stays away while it stands the same, comes back when it does not, and when that could not be kept", async () => {
  const { createPutOffs } = pageProgram("notifications/put-offs", { performance, document: { body: { dataset: { projectId: "p" } }, querySelector: () => null } });
  const one = { subject: { kind: "task", id: "a" }, title: "改样式", mark: "asked:1", asks: ["r1"], also: ["w1"] }, sent: unknown[] = [];
  let fail = false;
  const request = async (_path: string, { body }: { body: unknown }) => { sent.push(structuredClone(body)); if (fail) throw new Error("lost"); return {}; };
  let now: typeof one | undefined = one;
  const offs = createPutOffs(request, () => now ? [now] : [], () => {}, () => {});
  const read = (started = performance.now()) => offs.take({ items: [], put_off: [{ partition_id: "p", object_id: "a", mark: "asked:1", until: "changed" }, { partition_id: "other", object_id: "b", mark: "", until: "changed" }] }, started);
  assert.equal(read(), true);
  assert.equal(offs.has(one), true);
  assert.equal(offs.has({ ...one, mark: "asked:2" }), false, "there is something new about it");
  assert.match(offs.rows(), /改样式[\s\S]*有变化时/u);

  fail = true; offs.back("a");
  assert.equal(offs.has(one), false, "back at once");
  await settled();
  assert.equal(offs.has(one), true, "away again: the Host did not take it back");
  fail = false; offs.back("a"); await settled();
  assert.deepEqual(sent.at(-1), { until: null, object_id: "a", partition_id: "p" });
  assert.equal(read(0), false, "an answer asked for before that says nothing new");
  assert.equal(offs.has(one), false);

  assert.equal(read(), true);
  sent.length = 0; offs.release(true, []);
  assert.deepEqual(sent, [], "it stands as it did");
  now = { ...one, mark: "asked:2" }; offs.release(false, []); offs.release(false, []); await settled();
  assert.deepEqual(sent, [{ until: null, object_id: "a", partition_id: "p" }], "what was told about it comes back with it, asked once");
  now = undefined; sent.length = 0; offs.release(false, []);
  assert.deepEqual(sent, [], "not to be seen from here is not dealt with");
  offs.release(true, []); await settled();
  assert.deepEqual(sent, [{ until: null, object_id: "a", partition_id: "p" }], "it waits no more: the next time it does is something new");
  offs.take({ items: [], put_off: [{ partition_id: "p", object_id: "a", mark: 'asked:[["w1","r1"]]', until: "changed" }] }, performance.now());
  sent.length = 0; offs.release(true, ["w1"]);
  assert.deepEqual(sent, [], "a task that could not be read this time has not been dealt with");
  offs.take({ items: [], put_off: [{ partition_id: "p", object_id: "a", mark: '["blocked",""]', until: "changed" }] }, performance.now());
  sent.length = 0; offs.release(true, []);
  assert.deepEqual(sent, [], "one no task stands behind may only be shown on its work item");
});

test("a banner shows only what this window was given, one at a time, and passes over what the person has seen meanwhile", async t => {
  class Part extends EventTarget {
    children: Part[] = []; className = ""; innerHTML = "";
    setAttribute() {} remove() {} contains() { return false; } matches() { return false; }
    append(node: Part) { this.children.push(node); }
    replaceChildren() { this.children = []; }
    get childElementCount() { return this.children.length; }
  }
  const parts: Part[] = [], body = new Part(), page = { hidden: true, body, createElement: () => { const node = new Part(); parts.push(node); return node; }, querySelectorAll: () => [] };
  const timers: (() => void)[] = [];
  let look = () => {};
  const { createBanners } = pageProgram("notifications/banner", { clearTimeout, clearInterval() { look = () => {}; }, document: page, window: { setTimeout: (run: () => void) => { timers.push(run); return 0; }, setInterval: (run: () => void) => { look = run; return 1; } } });
  const [first, taken, seen, last] = ["第一条", "别的窗口领走了", "已经看过", "最后一条"].map(literal => reminder({ text: { literal }, banner: true })) as [PersonNotification, PersonNotification, PersonNotification, PersonNotification];
  let items: PersonNotification[] = [first, taken, seen, last];
  const asked: unknown[] = [], lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const show = createBanners({ here: () => "p", signal: lifetime.signal, items: () => items, inFront: () => false, go() {}, change: async (body: object) => { asked.push(structuredClone(body)); return { banners: [first, seen, last].map(one => one.notification_id) }; } });
  const place = parts[0]!, shown = () => place.children.map(node => node.innerHTML.match(/第一条|领走|看过|最后一条/u)?.[0]);
  await show(items);
  assert.deepEqual([asked.length, shown()], [0, []], "a page nobody sees asks for none");
  page.hidden = false; await show(items);
  assert.deepEqual([asked, shown()], [[{ banners: items.map(one => one.notification_id) }], ["第一条"]]);
  items = items.map(one => one === seen ? { ...one, unseen: false } : one);
  timers.at(-1)!();
  assert.deepEqual(shown(), ["最后一条"]);
  timers.at(-1)!();
  assert.deepEqual(shown(), []);

  await show([last]); look();
  assert.deepEqual(shown(), ["最后一条"]);
  items = items.filter(one => one !== last); look();
  assert.deepEqual(shown(), [], "what it was about is over: it does not stay in the way");
});
