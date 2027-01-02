import { setImmediate as nextTurn } from "node:timers/promises";
import { createUiRequest } from "@molis-ai/molis-work-ui-host";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { showFailureWords } from "./fixtures/page-request.js";
import test from "node:test";
import { pageText, pageTextScript, withPageText } from "./fixtures/page-text.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { MiniElement as CardElement } from "./fixtures/mini-element.js";
import { browserBundle, browserModule } from "./fixtures/workbench-browser-module.js";
import { runInNewContext } from "node:vm";
import { isConnectionLoginUrl } from "../apps/workbench/dist/connection-need-card.js";
import { renderPathRail, renderPathStrip } from "../apps/workbench/dist/matters-parts.js";
import { NATIVE_DESKTOP_BOOTSTRAP_SCRIPT } from "@molis-ai/molis-work-app-desktop";
import { assistantWorkFixture } from "./fixtures/assistant-browser-contract.js";
import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { LOGIN_URLS_OPENED, LOGIN_URLS_REFUSED } from "./fixtures/connection-login-urls.js";

const noop = () => {};
const listener = { addEventListener: noop, removeEventListener: noop };
const t = { text: pageText("en") };

test("the Assistant module exports one factory and tolerates a page without a dock", () => {
  const realm = { document: { querySelector: () => null } };
  const entry = assistantModule("island", realm);
  assert.deepEqual(Object.keys(entry), ["createAssistant"]);
  assert.equal(entry.createAssistant({ translate: t.text }), null);
});

test("whom the person names is who still stands in their words: a longer name is not its shorter one, one taken out names nobody, and a draft that comes back names them again", async () => {
  const kept = new Map<string, string>(), store = { get: (key: string) => kept.get(key) ?? null, set: (key: string, value: string | null) => { if (value === null) kept.delete(key); else kept.set(key, value); } };
  let reads = 0, place = "p1";
  const offered = [{ id: "plugin:x", title: "Coding", plugin: true }, { id: "plugin:z", title: "Coding Lite", plugin: true }, { id: "personal:e", title: "编辑" }, { id: "plugin:y", title: "字幕台", plugin: true, problem: "还没有模型" }];
  const picker = () => assistantModule("question-editors", { t }).namePicker(store, pageText("zh"), () => place, async () => { reads++; return offered; });
  const names = picker(), rows = async (query = "", from = names) => await from.choices(query, new AbortController().signal) as Array<{ title: string; hint: string; label: string; disabled?: boolean; pick(): void }>;
  const all = [...await rows()];
  assert.deepEqual(all.map(one => [one.title, one.hint, one.label, one.disabled]), [["Coding", "插件", "@Coding", undefined], ["Coding Lite", "插件", "@Coding Lite", undefined], ["编辑", "角色", "@编辑", undefined], ["字幕台", "还没有模型", "@字幕台", undefined]]);
  assert.deepEqual([(await rows("lite")).length, reads], [1, 1], "typing narrows what was read as the menu opened");
  all[1]!.pick();
  const who = (words: string, from = names) => [...from.named(words) as Array<{ id: string }>].map(one => one.id);
  assert.deepEqual(who("@Coding 改一下"), [], "written by hand, it was never picked");
  all[0]!.pick(); all[2]!.pick();
  const both = "@编辑 写标题，@Coding Lite 看一眼";
  assert.deepEqual(who(both), ["personal:e", "plugin:z"]);
  assert.deepEqual(who(both + "，@Coding 再改"), ["personal:e", "plugin:z", "plugin:x"]);
  assert.deepEqual(who(both, picker()), ["personal:e", "plugin:z"]);
  place = "p2";
  assert.deepEqual(who(both), [], "another space's names are not this one's");
});

test("a re-ask and a skill redo are page sends, while the input preserves its author", async () => {
  const sent: Array<{ written_by?: string; text?: string; submission_id?: string; steer_run_id?: string; materials?: unknown[]; context?: unknown }> = [];
  const work = { ...assistantWorkFixture, session_id: "held" };
  const rounds: Array<{ run_id: string; phase: string }> = [];
  const session = { signal: new AbortController().signal, works: [work], curId: work.work_id, view: { work, rounds } };
  const api = async (path: string, method: string, body: typeof sent[number]) => {
    assert.deepEqual([path, method], ["/send", "POST"]);
    sent.push(body);
    return { work, submission_id: body.submission_id };
  };
  const globals = { t, crypto, document: new EventTarget(), window: listener };
  const shared = { api, session, reload: async () => {}, poll: noop, getWork: () => work, host: { route: (path: string) => path } };
  const sender = assistantModule("send", globals).createSend({ ...shared, entered: noop, said: noop, inPartition: (_: string, path: string) => path, readText: t.text, remember: noop, paintList: noop, setPanel: noop,
    drafts: { writing: new Map() }, heading: { drawHead: noop }, scoped: String, store: { get: () => null, set: noop },
    targeting: {}, choices: {}, materials: { pageContext: () => ({ selection: { text: "not for the page" } }), sendMaterials: () => [], takeMaterials: noop },
    tray: { files: [], joined: new Set(), removed: new Set() }, conversation: { scrollOwner: noop, pending: { settle: noop, draw: noop } },
  });
  await sender.reaskQuestion(work, { run_id: "r" }, { pending_id: "q" });
  await sender.redoWithSkills(work, { text: "redo" }, []);
  rounds.push({ run_id: "held", phase: "awaiting-input" });
  await sender.post("person", { delivery: "next-boundary" });
  await sender.post("page", { written_by: "page" });
  assert.deepEqual(sent.map(body => body.written_by), ["page", "page", undefined, "page"]);
  assert.equal(sent[2]!.text, "person");
  assert.equal(sent[2]!.steer_run_id, "held");
  assert.equal(sent[3]!.steer_run_id, undefined);
  for (const body of sent) assert.ok(!("target" in body || "answer_to" in body), "messages never answer a waiting question");
  assert.equal(sent[3]!.context, undefined);
});

test("CUI-18: a read-only check after refresh unlocks the draft only while this page owns the checked attempt", async () => {
  const work = assistantWorkFixture.work_id, id = crypto.randomUUID();
  const record = { id, submission_id: crypto.randomUUID(), work, target: work, partition: assistantWorkFixture.scope.project_id, route: "/api/assistant/send", page: "prior" };
  let stored = JSON.stringify(record);
  const reads: string[] = [];
  const sender = assistantModule("send", { crypto, encodeURIComponent }).createSend({
    scoped: String, host: { route: String }, readText: t.text, editorState: {}, session: { curId: work, signal: new AbortController().signal },
    store: { get: () => stored, set: (_key: string, value: string) => { stored = value; } },
    inPartition: (_: string, path: string) => path, api: (_: string, method: string, _body: unknown, route: string) => {
      reads.push(method + " " + route); return { state: "not-sent" };
    },
  });
  const previous = sender.previousReceipt(noop, noop);
  assert.equal(sender.checkingReceipt(), true);
  await previous().action.run();
  assert.deepEqual(reads, ["GET /api/assistant/requests/" + id]);
  assert.equal(JSON.parse(stored).id, id, "a delayed original still shares the same idempotency key");
  assert.equal(sender.checkingReceipt(), false);
  assert.equal(previous(), null);
  stored = JSON.stringify({ ...record, page: "a different window retrying with the same key" });
  assert.equal(sender.checkingReceipt(), true, "the other attempt has no receipt yet");
  assert.ok(previous().action);
});

test("a page handover sends directly with stable keys without touching the person's input", async () => {
  const sent: Array<[string, { named: string; written_by: string }]> = [];
  const tray = { files: [], materialRevision: 0 }, opened: string[] = [];
  const bind = async (id: string) => { opened.push(id); tray.materialRevision++; };
  const { delegate } = assistantModule("page-messages", { document: listener, window: listener, crypto, TextEncoder }).createPageMessages({
    session: { signal: new AbortController().signal, works: [{ work_id: "report" }] }, tray, editorState: { sending: 0 },
    heading: { aboutObject: () => bind("new") }, switchTo: bind,
    composer: { askAssistant: noop, checkingReceipt: () => false, say: (...args: typeof sent[number]) => sent.push(args) }, materials: { paintMats: noop }, targeting: {},
  });
  const text = "from the page", long = "page-message-".repeat(8);
  await delegate({ message_id: "handover", text, materials: [] });
  for (const message_id of [long + "a", long + "a", long + "b"]) {
    await delegate({ message_id, work_id: "report", text, materials: [] });
  }
  assert.deepEqual(opened, ["new", "report", "report", "report"]);
  assert.equal(sent.length, 4);
  for (const [words, options] of sent) {
    assert.equal(words, text);
    assert.equal(options.written_by, "page");
    assert.match(options.named, /^[A-Za-z0-9-]{8,80}$/u, "the Host accepts the request key");
  }
  const keys = sent.map(([, options]) => options.named);
  assert.equal(keys[0], "msg-handover");
  assert.equal(keys[1], keys[2], "retrying a long message keeps its request key");
  assert.notEqual(keys[1], keys[3], "the last character of a long message id still counts");
});

test("a late handover cannot send or attach to the next draft, even on returning to the same work", async () => {
  const opened = Promise.withResolvers<void>();
  const tray = { files: [], materialRevision: 0 };
  const sent: string[] = [];
  const { delegate } = assistantModule("page-messages", { document: listener, window: listener, crypto, TextEncoder }).createPageMessages({
    session: { signal: new AbortController().signal }, tray, editorState: { sending: 0 },
    heading: { aboutObject: () => { tray.materialRevision++; return opened.promise; } },
    composer: { checkingReceipt: () => false, say: (text: string) => sent.push(text) }, materials: { paintMats: noop }, targeting: {},
  });
  const first = delegate({ message_id:"handover", text:"from the page", materials:[{ title:"first", text:"original" }] });
  tray.materialRevision += 2; // Leave and reopen the original conversation.
  opened.resolve();
  await first;
  assert.deepEqual(sent, []);
  assert.deepEqual(tray.files, []);
});

test("a suggestion for another conversation waits for its draft when that could not be read, and then joins it", async () => {
  const notes: string[] = [], offers: Array<[{ message_id: string }, boolean]> = [], filled: string[] = [];
  let reads = 0;
  const { take } = assistantModule("page-messages", { document: listener, window: listener, crypto, TextEncoder }).createPageMessages({
    session: { signal: new AbortController().signal, works: [{ work_id: "work-2" }], curId: null }, tray: { files: [], materialRevision: 0 }, editorState: { sending: 0 }, readText: t.text,
    display: { stepRow: { offer: (...args: typeof offers[number]) => offers.push(args) } }, host: { showToast: (text: string) => notes.push(text) },
    listing: { loadWorks: async () => {} }, switchTo: async () => {}, heading: {},
    composer: { askAssistant: noop, checkingReceipt: () => false, unsent: async () => ++reads === 1 ? null : "my own words" },
    materials: { paintMats: noop }, setPanel: noop, input: { value: "", focus: noop },
  });
  const suggestion = { message_id: "suggested", work_id: "work-2", text: "from the page", materials: [] };
  await take(suggestion, (text: string) => filled.push(text), true);
  assert.deepEqual([filled, notes], [[], [t.text("workbench.assistant-send.draft-unread")]]);
  assert.deepEqual(offers, [[suggestion, true]], "it is offered again as it was");
  await take(offers[0]![0], (text: string) => filled.push(text), true);
  assert.deepEqual(filled, ["my own words\nfrom the page"]);
});

test("a page that hands something to somebody opens a new conversation that names them, for the person to look over: nothing is sent, and what they had written stays before it", async () => {
  const document = new EventTarget(), done: string[] = [], named: unknown[] = [], notes: string[] = [], tray = { files: [] as Array<{ title: string; text: string }>, materialRevision: 0, delegatedMaterials: new WeakSet() }, targeting: Record<string, unknown> = {}, editorState = { sending: 0 };
  const session = { signal: new AbortController().signal, works: [], curId: null as string | null, project: { id: "one" } }, draft = { sending: false };
  let unsent: string | null = "", words = "";
  assistantModule("page-messages", { document, window: listener, crypto, CustomEvent, TextEncoder }).createPageMessages({
    session, tray, targeting, editorState, readText: t.text, display: {}, host: { showToast: (text: string) => notes.push(text) }, readRole: noop, threadReply: { tidyThread: () => null },
    heading: { startNew: async (kept: boolean) => { done.push("new"); session.curId = null; if (!kept) { targeting.nextRemembering = undefined; targeting.nextChar = undefined; } } }, composer: { getDraft: () => session.curId ? {} : draft, askAssistant: noop, checkingReceipt: () => false, unsent: async () => unsent, name: (one: unknown) => named.push(one), say: async () => { done.push("sent"); } },
    materials: { paintMats: noop }, setPanel: (open: boolean) => { if (open) done.push("open"); }, setWords: (text: string) => { words = text; }, input: { value: "", focus: noop },
  });
  const coding = { id: "plugin:coding", title: "Coding" }, about = { source: { surface: "artifacts", title: "Result" }, materials: [{ title: "Brief", text: "Body" }] };
  const hand = async (detail: object) => { const event = new CustomEvent("molis:assistant-hand", { cancelable: true, detail }); document.dispatchEvent(event); await new Promise(resolve => setImmediate(resolve)); return event.defaultPrevented; };
  assert.equal(await hand({ name: coding, about }), true, "the page that asked knows it was taken up");
  assert.deepEqual([done, named, words, tray.files.map(({ title, text }) => [title, text]), targeting.nextScope], [["new", "open"], [coding], "@Coding ", [["Brief", "Body"]], "project"]);
  Object.assign(targeting, { nextRemembering: { incognito: true }, nextChar: null });
  await hand({ name: coding });
  assert.deepEqual([targeting.nextRemembering, targeting.nextChar], [{ incognito: true }, null], "what they set for the next conversation holds, also with only a file in it");
  const carry = () => document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { new: true, open: false, materials: [{ title: "Plan", text: "Second" }] } }));
  carry();
  assert.deepEqual([targeting.nextRemembering, targeting.nextChar, tray.files.map(file => file.text)], [{ incognito: true }, null, ["Body", "Second"]]);
  unsent = "half a thought";
  await hand({ name: coding, text: "Fix the button", personal: true });
  assert.deepEqual([words, targeting.nextScope], ["half a thought\n@Coding Fix the button", "personal"]);
  assert.deepEqual([targeting.nextRemembering, targeting.nextChar], [{ incognito: true }, undefined], "无痕 goes along anywhere, a role turned off is that space's alone");
  editorState.sending = 1;
  session.curId = "other"; draft.sending = true;
  carry();
  assert.deepEqual([notes.pop(), tray.files.map(file => file.text)], [t.text("workbench.assistant-send.one-at-a-time"), ["Body", "Second"]]);
  assert.equal(await hand({ name: coding, text: "Meanwhile" }), false, "the page that asked is told it was not taken up");
  draft.sending = false; // Only the other conversation is sending now.
  carry();
  assert.equal(tray.files.length, 3);
  editorState.sending = 0;
  assert.equal(words, "half a thought\n@Coding Fix the button", "a message on its way is not joined");
  unsent = null;
  await hand({ name: coding, text: "Again" });
  assert.deepEqual([words, notes, done.includes("sent")], ["half a thought\n@Coding Fix the button", [t.text("workbench.assistant-send.one-at-a-time"), t.text("workbench.assistant-send.draft-unread")], false]);
});

test("the viewing label is translated as one sentence for each language", () => {
  for (const [locale, title, expected] of [["zh", "需求说明", "当前查看：需求说明"], ["en", "Notes", "Viewing: Notes"]] as const) {
    const read = pageText(locale);
    assert.equal(read("workbench.assistant-materials.viewing-title", { title }), expected);
  }
});

test("surface names come from the plugin catalog", () => {
  const kit = assistantModule("side-kit", { t }).createSideKit({
    island: { querySelector: () => null }, host: { pluginTitle: (name: string) => "catalog-" + name }, store: { get: () => null },
  });
  assert.equal(kit.surfaceName("notes"), "catalog-notes");
  assert.equal(kit.surfaceName(null), "");
});

test("the bar shares its height with sheets and removes it while hidden", () => {
  const style = new Map<string, string>();
  const measure = assistantModule("stage", { document: { body: { style: {
    setProperty: (name: string, value: string) => style.set(name, value), removeProperty: (name: string) => style.delete(name),
  } } }, getComputedStyle: () => ({ paddingTop: "2px" }) }).measureDock;
  const bar = { offsetHeight: 94, getBoundingClientRect: () => ({ top: 12 }) };
  const island = { style: { setProperty: noop }, getBoundingClientRect: () => ({ top: 17 }) };
  measure(bar, island);
  assert.equal(style.get("--dock-h"), "94px");
  bar.offsetHeight = 0;
  measure(bar, island);
  assert.equal(style.has("--dock-h"), false);
});

test("S-plugin-connection-card B1 only supported login addresses pass the shared check", () => {
  for (const url of LOGIN_URLS_OPENED) assert.equal(isConnectionLoginUrl(url), true, url);
  for (const url of LOGIN_URLS_REFUSED) assert.equal(isConnectionLoginUrl(url), false, url);
});

test("S-plugin-connection-card B1 the mounted card checks every address before either browser handoff", async () => {
  for (const external of [true, false]) {
    const opened: string[] = [], denied: string[] = [];
    const open = (url: string) => { opened.push(url); };
    let url = "", click!: (event: unknown) => Promise<void>;
    const globals = { URL, t, clearTimeout, document: listener, window: { ...listener, open: () => ({ close: noop, location: { replace: open } }) },
      molisWorkRequest: Object.assign(async () => ({ authorization_url: url }), { show: showFailureWords }),
      molisWorkOpenExternalUrl: external ? open : undefined };
    const card = assistantModule("connection", globals).createConnection({ session: { signal: new AbortController().signal }, thread: listener, api: async () => ({ state: "ask", html: "login", setup: {} }) });
    const note = { set textContent(value: string) { denied.push(value); }, classList: { add: noop } };
    const root = { dataset: {}, isConnected: true, contains: () => false, setAttribute: noop, removeAttribute: noop,
      querySelector: (selector: string) => selector === ".connection-need-area__note" ? note : null,
      addEventListener: (_type: string, handler: typeof click) => { click = handler; } };
    card.connectionCard(root, { work_id: "w" }, { card_id: "c" });
    await new Promise<void>(resolve => setImmediate(resolve));
    for (url of [...LOGIN_URLS_OPENED, ...LOGIN_URLS_REFUSED]) {
      await click({ isTrusted: true, target: { closest: () => ({ dataset: { framedControl: "connect" } }) } });
    }
    assert.deepEqual(opened, LOGIN_URLS_OPENED);
    assert.deepEqual(denied, LOGIN_URLS_REFUSED.map(() => t.text("workbench.assistant-connection.service-returned-invalid-authorization-address-please-retry")));
  }
});

test("the Assistant keeps a one-time key read-only until the save and the following card read finish", async () => {
  const setup = { service_id: "example-files", display_name: "Work files", generation: "original", setup_id: "prepared" };
  const prepared = { state: "prepared", html: "key", setup };
  let click!: (event: unknown) => Promise<void>, writes = 0, reads = 0;
  const first = Promise.withResolvers<void>(), next = Promise.withResolvers<void>();
  const request = () => (++writes === 1 ? first.promise : next.promise);
  const globals = { t, clearTimeout, document: listener, window: listener, molisWorkRequest: Object.assign(request, { show: showFailureWords }) };
  const refreshed = Promise.withResolvers<{ state: string; html: string }>();
  const card = assistantModule("connection", globals).createConnection({ session: { signal: new AbortController().signal }, thread: listener,
    api: async () => ++reads === 1 ? prepared : refreshed.promise });
  const key = { value: "", readOnly: false };
  const root = { dataset: {} as Record<string, string>, isConnected: true, contains: () => false, setAttribute: noop, removeAttribute: noop,
    querySelector: (selector: string) => selector === "[data-connection-need-key]" ? key : null,
    addEventListener: (_type: string, handler: typeof click) => { click = handler; } };
  card.connectionCard(root, { work_id: "w" }, { card_id: "c" });
  await new Promise<void>(resolve => setImmediate(resolve));
  key.value = "fixture-connection-key";
  const save = () => click({ isTrusted: true, target: { closest: () => ({ dataset: { framedControl: "save" } }) } });
  const refused = save();
  assert.equal(key.readOnly, true);
  await save();
  assert.equal(writes, 1);
  first.reject(new Error("refused"));
  await refused;
  assert.deepEqual(key, { value: "fixture-connection-key", readOnly: false });
  key.value = "fixture-edited-key";
  const saved = save();
  next.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual([reads, writes, key.readOnly], [2, 2, true]);
  refreshed.resolve({ state: "connected", html: "done" });
  await saved;
  assert.equal(root.dataset.stage, "line");
});

test("S-104 the Assistant returns the prepared service version when saving a pasted key", async () => {
  const setup = { service_id: "example-files", display_name: "Work files", generation: "original", setup_id: "prepared" };
  const calls: unknown[] = [];
  let click!: (event: unknown) => Promise<void>;
  const request = async (path: string, init: { method: string; body: object }) => { calls.push([path, init.method, structuredClone(init.body)]); };
  const globals = { t, clearTimeout, document: listener, window: listener, molisWorkRequest: Object.assign(request, { show: showFailureWords }) };
  const card = assistantModule("connection", globals).createConnection({ session: { signal: new AbortController().signal }, thread: listener,
    api: async () => ({ state: "prepared", html: "key", setup }) });
  const key = { value: "" };
  const root = { dataset: {}, isConnected: true, contains: () => false, setAttribute: noop, removeAttribute: noop,
    querySelector: (selector: string) => selector === "[data-connection-need-key]" ? key : null,
    addEventListener: (_type: string, handler: typeof click) => { click = handler; } };
  card.connectionCard(root, { work_id: "w" }, { card_id: "c" });
  await new Promise<void>(resolve => setImmediate(resolve));
  key.value = "fixture-connection-key";
  const target = { closest: () => ({ dataset: { framedControl: "save" } }) };
  await click({ isTrusted: false, target });
  assert.deepEqual(calls, []);
  await click({ isTrusted: true, target });
  assert.deepEqual(calls, [["/api/settings/connectors/connections", "POST", { ...setup, token: key.value }]]);
});

test("D0007 D0337 actual list script rejects late A/B/A responses and preserves current drafts", async () => {
  const pending: Array<{ route: string; resolve(value: { items: Array<{ work_id: string; draft: string; draft_revision?: number }>; next_cursor?: string | null }): void }> = [];
  let route = "A";
  const session = { project: { id: "older-project" }, works: [] as typeof assistantWorkFixture[], curId: null as string | null };
  const removed: string[] = [], released: string[] = [];
  const { loadWorks, firstConversation } = assistantModule("works", { document: new EventTarget(), CustomEvent }).createWorks({
    host: { route: () => route }, api: (_path: string, _method: string, _body: unknown, at: string) => new Promise(resolve => pending.push({ route: at, resolve })),
    session, streaming: () => false, removed: (id: string) => removed.push(id), release: (id: string) => released.push(id), island: { isConnected: true }, paintList: noop, paintAim: noop, info: { paintSum: noop }, heading: { drawHead: noop },
  });
  const list = { loadWorks, read: () => structuredClone(session.works), edit: (id: string, draft: string, draft_revision: number) => {
    session.curId = id;
    session.works = session.works.map(work => work.work_id === id ? { ...work, draft, draft_revision } : work);
  } };
  const a = list.loadWorks(); route = "B"; const b = list.loadWorks(); route = "A"; const again = list.loadWorks();
  assert.deepEqual(pending.map(item => item.route), ["A", "B", "A"]);
  const work = assistantWorkFixture;
  const older = { ...work, work_id: "older-work", scope: { ...work.scope, project_id: session.project.id } };
  const first = firstConversation(session.project.id);
  pending[2]!.resolve({ items: [work], next_cursor: "older" });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(pending[3]?.route, "A?cursor=older");
  pending[3]!.resolve({ items: [older], next_cursor: null }); await again;
  assert.equal(await first, false, "the second page has this project's earlier conversation");
  pending[1]!.resolve({ items: [{ work_id: "foreign", draft: "" }] }); await b;
  pending[0]!.resolve({ items: [] }); await a;
  assert.deepEqual(list.read(), [work, older], "old replies cannot clear the latest work or unsent draft");
  list.edit(work.work_id, "new local text", 7);
  const refresh = list.loadWorks();
  pending[4]!.resolve({ items: [{ ...work, draft: "older server text", draft_revision: 2 }] }); await refresh;
  assert.equal(await firstConversation(session.project.id), true, "a conversation in a different project does not count");
  assert.equal(list.read()[0].draft, "new local text", "refresh preserves the person's current draft");
  assert.equal(list.read()[0].draft_revision, 7, "the draft and its revision remain one observation");
  const pendingList = list.loadWorks();
  list.edit(work.work_id, "saved while looking away", 8);
  session.curId = null;
  pending.at(-1)!.resolve({ items: [{ ...work, draft: "new local text", draft_revision: 7 }] }); await pendingList;
  assert.deepEqual([list.read()[0].draft, list.read()[0].draft_revision], ["saved while looking away", 8],
    "a list read before saving and switching cannot roll back a background draft");
  const foreignEdit = list.loadWorks();
  pending.at(-1)!.resolve({ items: [{ ...work, draft: "confirmed in another window", draft_revision: 9 }] }); await foreignEdit;
  assert.deepEqual([list.read()[0].draft, list.read()[0].draft_revision], ["confirmed in another window", 9]);
  const old = list.loadWorks();
  session.curId = "just-receipted";
  pending[7]!.resolve({ items: [] }); await old;
  assert.deepEqual(released, ["older-work"], "only a confirmed removal releases a background editor");
  assert.deepEqual(removed, [], "an older listing cannot revoke a just-opened work");
  await new Promise<void>(resolve => setImmediate(resolve));
  pending[8]!.resolve({ items: [{ ...work, work_id: "just-receipted" }] });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(list.read()[0].work_id, "just-receipted");
  const closed = list.loadWorks();
  pending[9]!.resolve({ items: [] }); await closed;
  assert.deepEqual(removed, ["just-receipted"], "confirmed removal uses the stream's own teardown");
});

test("a work in front takes the new conversation's starting points out of its details, so they never show its state as it was", () => {

  class Node {
    dataset = {}; children: Node[] = []; className = ""; textContent = "";
    append(...kids: Node[]) { this.children.push(...kids); }
    replaceChildren(...kids: Node[]) { this.children = kids; }
    addEventListener() {}
  }
  const list = new Node();
  const session = { works: [], curId: null, urgentWorks: new Set(), unreadWorks: new Set() };
  const { paintEmpty } = assistantModule("head", { location: { pathname: "/projects/demo/" }, document: { ...listener, createElement: () => new Node() } }).createHead({
    session, thread: listener, WAITING: new Set(), island: { querySelector: (selector: string) => selector === "[data-assistant-empty-list]" ? list : null },
    readText: String, workLabel: (work: AssistantWork) => "state:" + (work.pending_control ?? work.state), startersFor: () => [], display: {},
  });
  const island = { paintEmpty, set: (next: object) => Object.assign(session, next) };
  const states = () => list.children.flatMap(node => node.children).filter(node => node.className === "assistant-start-state").map(node => node.textContent);
  // A new conversation offers the recent works to go back to, each with its state.
  island.set({ works: [{ work_id: "w1", title: "Draft the plan", state: "running", updated_at: "2026-12-03T01:00:00Z" }] });
  island.paintEmpty();
  assert.deepEqual(states(), ["state:running"]);
  assert.equal((list.children.find(node => node.className.includes("assistant-start--work")) as Node & { href: string }).href, "/projects/demo/#assistant-work=w1");
  island.set({ works: [{ work_id: "w1", title: "Draft the plan", state: "running", pending_control: "stopping", updated_at: "2026-12-03T01:01:00Z" }] });
  island.paintEmpty();
  assert.deepEqual(states(), ["state:stopping"]);
  // That work is opened and finishes: its details no longer carry the list, nor a 「进行中」 for it.
  island.set({ curId: "w1", works: [{ work_id: "w1", title: "Draft the plan", state: "completed", updated_at: "2026-12-03T01:05:00Z" }] });
  island.paintEmpty();
  assert.deepEqual(list.children, [], "the starting points are gone while a work is in front");
  // Back to a new conversation, the list is painted afresh with the state as it is now.
  island.set({ curId: null });
  island.paintEmpty();
  assert.deepEqual(states(), ["state:completed"]);
});

test("D0007: served Assistant response fixtures compile against the owning public contract", async () => {
  const ts = (await import("typescript")).default;
  const fixture = new URL("./fixtures/assistant-browser-contract.ts", import.meta.url).pathname;
  const program = ts.createProgram([fixture], { noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext });
  const errors = ts.getPreEmitDiagnostics(program);
  assert.deepEqual(errors.map(item => ts.flattenDiagnosticMessageText(item.messageText, "\n")), [], "a renamed required field must fail this test, rather than be erased by tsx");
});

test("D0007 D0009: the served usage client reads empty, running and failed responses and never reuses an older round's model or tokens", async () => {
  const { assistantViewFixtures } = await import("./fixtures/assistant-browser-contract.js");
  class Node {
    children: Array<Node | string> = []; hidden = false; dataset: Record<string, string> = {};
    querySelector() { return null; }
    append(...values: Array<Node | string>) { this.children.push(...values); }
    replaceChildren(...values: Array<Node | string>) { this.children = values; }
    text(): string { return this.children.map(value => typeof value === "string" ? value : value.text()).join(" "); }
  }
  const create = assistantModule("usage", { t: { text: pageText("zh") } }).createUsagePane;
  for (const [name, view] of Object.entries(assistantViewFixtures)) {
    const box = new Node();
    const client = create({ el: (_tag: string, _class: string, text?: string) => { const node = new Node(); if (text) node.append(text); return node; },
      progress: () => new Node(), box: () => box, current: () => JSON.parse(JSON.stringify(view)) });
    client.paint(view.work);
    assert.equal(box.hidden, name === "empty");
    assert.doesNotMatch(box.text(), /old-model|777|888/, name);
    if (name === "running" || name === "latestWithoutUsage") assert.ok(box.text().includes(pageText("zh")("workbench.assistant-side-context.progress")));
    if (name === "failed") assert.ok(box.text().includes(pageText("zh")("workbench.assistant-side-context.unavailable")));
  }
});

test("the recipient uses a clone of the named page glyph from its own sprite", () => {
  const children: unknown[] = [];
  const holder = { setAttribute: noop, append: (child: unknown) => children.push(child), get childElementCount() { return children.length; } };
  const { pageGlyph } = assistantModule("recipients", { document: { createElement: () => holder } });
  const sprite = { content: { querySelector(selector: string) {
    assert.equal(selector, '[data-glyph="note"]');
    return { firstElementChild: { cloneNode: (deep: boolean) => ({ deep }) } };
  } } };
  assert.equal(pageGlyph(sprite, "invalid name"), null);
  assert.equal(pageGlyph(sprite, "note"), holder);
  assert.deepEqual(children, [{ deep: true }]);
});

test("UIC-14: clearing the input while its draft is being read leaves nothing to carry to another space", async () => {
  const input = Object.assign(new EventTarget(), { value: "", setAttribute: noop, getAttribute: () => null });
  let finish!: (text: string) => void;
  const draft = { read: () => new Promise<string>(resolve => { finish = resolve; }) };
  const composer = assistantModule("composer", { document: listener, navigator: { platform: "Mac" },
    window: { molisComposer: () => ({ setRunning: noop }) },
  }).createComposer({
    session: { signal: new AbortController().signal, curId: null }, editorState: {}, input,
    island: new MiniElement(), compose: new MiniElement(), readText: t.text, host: {}, getWork: () => null,
    newDraftKey: () => "project", drafts: { draftFor: () => draft }, closeSendTo: noop, paintAim: noop, paintItemPill: noop,
    heading: { drawHead: noop, eventOf: () => null }, targeting: {},
    choices: {}, permissions: { needsPermission: () => false },
    materials: { bindDraft: noop, pageToAdd: () => null }, sender: { previousReceipt: noop },
  });
  composer.syncComposer();
  const pending = composer.unsent();
  input.value = "A new draft"; input.dispatchEvent(new Event("input"));
  input.value = ""; input.dispatchEvent(new Event("input"));
  finish("An older project draft");
  assert.equal(await pending, "");
});

test("files from the side pane explain why a page receiver cannot accept them", () => {
  const notes: string[] = [];
  const composer = assistantModule("composer", { document: listener, navigator: { platform: "Mac" } }).createComposer({
    session: { signal: new AbortController().signal }, readText: t.text, island: { ...listener, dataset: {} }, input: listener, compose: listener, sender: { checkingReceipt: () => false }, display: {}, editorState: { boundPage: {} }, host: { showToast: (text: string) => notes.push(text) },
  });
  composer.addFiles([new File(["draft"], "draft.txt")]);
  assert.deepEqual(notes, [t.text("workbench.side-panel-browser.files-were-not-given-page")]);
});

test("101-1 problem actions follow the failure's recovery even when the developer message looks like a setting", () => {
  const nodes: { href?: string }[] = [];
  const { problemAction, problemOf } = assistantModule("render", { document: { createElement: () => ({ ...listener }) } });
  const box = { append: (node: object) => nodes.push(node) };
  problemAction(box, { action: "打开设置" });
  assert.equal(nodes.length, 1); assert.equal(nodes[0]?.href, undefined);
  // The failure's recovery stays on the problem for the shared failure view, which draws its one settings link; the island adds none.
  for (const recovery of ["open_model_settings", "reconnect"]) {
    const shown = problemOf({ body: { recovery } });
    assert.equal(shown.recovery, recovery);
    problemAction(box, shown);
  }
  assert.equal(nodes.length, 1, "no second link beside the failure view's own");
  assert.equal(assistantModule("side-context", { t }).materialKindLabel("image"), t.text("workbench.assistant-island.material-kind-image"));
  assert.equal(pageText("en")("common.recovery.open-model-settings"), "Open model settings");
  assert.equal(pageText("zh")("workbench.assistant-island.group-waiting"), "待处理");
  assert.equal(pageText("en")("workbench.assistant-island.group-waiting"), "Needs attention");
});

test("a page suggestion stays with the document the person saw", () => {
  const document = new EventTarget(), scope = new AbortController(), calls: string[] = [];
  let id = "first";
  document.addEventListener("molis:assistant-starters-request", event => document.dispatchEvent(new CustomEvent("molis:assistant-starters", {
    detail: { request_id: (event as CustomEvent).detail.request_id, object_key: id, items: [{ key: "sum", label: "总结" }] },
  })));
  document.addEventListener("molis:assistant-starter-choose", event => calls.push((event as CustomEvent).detail.object_key));
  const starters = assistantModule("catalog", { document, crypto, CustomEvent, window: { setTimeout }, clearTimeout, queueMicrotask }).createStarters({
    signal: scope.signal, heading: { paintEmpty: noop }, tray: {}, materials: { pageCtx: () => ({ object: { id } }) }, unavailable: () => calls.push("unavailable"),
  });
  const [first] = starters.startersFor();
  id = "second";
  starters.useStarter(first);
  starters.useStarter(starters.startersFor()[0]);
  assert.deepEqual(calls, ["unavailable", "second"]);
  scope.abort();
});

test("slash catalogs follow the new work selection or saved work and discard replies from the previous partition", async () => {

  const pending: Array<{ route: string; resolve(value: unknown): void }> = [];
  const session = { project: null as { id: string } | null };
  const targeting = { nextScope: "personal" };
  let work: { scope: { project_id: string } } | null = null;
  const document = { ...listener, querySelectorAll: () => [], documentElement: { dataset: {} } };
  const choices = assistantModule("choosers", { document }).createChoosers({ session, targeting, getWork: () => work, island: listener,
    api: (_path: string, _method: string, _body: unknown, route: string) => new Promise(resolve => pending.push({ route, resolve })) });
  const menu = assistantModule("catalog", { document }).createCatalog({
    choices, compose: listener, session, tray: {}, input: { value: "" }, readText: t.text, starters: { startersFor: () => [] },
  });
  const checkRequests = (partition: string) => {
    const asked = pending.splice(0);
    assert.deepEqual(asked.map(request => request.route), [`/projects/${partition}/api/assistant/methods`]);
    return () => asked[0]!.resolve({ methods: [{ name: partition }] });
  };
  const home = menu.readCatalog(); checkRequests("personal")(); await home;
  session.project = { id: "board" };
  assert.ok(menu.commands()[0].label.includes("personal"));

  targeting.nextScope = "project";
  assert.equal(menu.commands().length, 0);
  const board = menu.readCatalog(), finishBoard = checkRequests("board");
  work = { scope: { project_id: "saved" } };
  const saved = menu.readCatalog(); checkRequests("saved")(); await saved;
  finishBoard(); await board;
  const commands = menu.commands();
  assert.equal(commands.length, 1);
  assert.ok(commands.every((row: { label: string }) => row.label.includes("saved")));
});

test("SDIR-05 @ skills uses the slash attachment identity, preserves multiple picks, and rejects stale menus", async () => {
  let partition = "personal", painted = 0;
  const document = { ...listener, querySelectorAll: () => [], documentElement: { dataset: {} } };
  const files: { method: { ref: { install_id: string; skill_id: string } }; explicit: boolean }[] = [];
  const tray = { files, materialRevision: 0 };
  let firstState = "manual", install = "personal";
  const skill = (id: string, invocable = true, state = "manual") => ({ kind: "skill", skill: { user_invocable: invocable, state, name: "Review " + id,
    description: "Read a report", pack: { title: "Research" }, ref: { source: { kind: "plugin", plugin_id: "research" }, install_id: install, skill_id: id } } });
  const menu = assistantModule("catalog", { document, crypto }).createCatalog({
    compose: listener, input: { value: "", focus: noop }, session: {}, readText: t.text,
    choices: { selectedPartition: () => partition, partitionApi: async () => ({
      methods: [skill("first", true, firstState), skill("second", true, "auto"), skill("hidden", false), skill("off", true, "off")],
    }) },
    starters: { startersFor: () => [] }, materials: { paintMats: () => painted++ }, tray,
  });
  const signal = new AbortController().signal;
  const rows = await menu.mentions("review", signal);
  assert.equal(rows.length, 2);
  // Closing a clicked menu refocuses the field and starts a refresh before the chosen row runs.
  const refresh = menu.readCatalog();
  rows[0].pick(); rows[1].pick(); menu.commands()[0].run();
  assert.deepEqual(files.map(file => file.method.ref.skill_id), ["first", "second"]);
  assert.ok(files.every(file => file.explicit && file.method.ref.install_id === "personal"));
  await refresh;
  files.shift();
  // The same focus refresh can also finish after the choices appear but before the click.
  const pending = menu.readCatalog();
  const shown = await menu.mentions("first", signal);
  await pending;
  shown[0].pick();
  assert.deepEqual(files.map(file => file.method.ref.skill_id), ["second", "first"]);
  files.pop();
  const active = await menu.mentions("first", signal), slash = menu.commands()[0];
  firstState = "off";
  await menu.readCatalog();
  active[0].pick(); slash.run();
  assert.equal(files.length, 1, "a disabled skill cannot be attached from a stale menu");
  firstState = "manual";
  install = "replacement";
  await menu.readCatalog();
  active[0].pick(); slash.run();
  assert.equal(files.length, 1, "a different installation cannot stand in for the original");
  const reopened = await menu.mentions("review", signal);
  tray.materialRevision++;
  reopened[0].pick();
  assert.equal(files.length, 1);
  const previous = await menu.mentions("review", signal);
  partition = "other";
  previous[0].pick();
  assert.equal(files.length, 1);
  assert.equal(painted, 4);
  assert.equal((await menu.mentions("second", signal)).length, 1);
  assert.equal((await menu.mentions("", AbortSignal.abort())).length, 0);
});

test("the context pane keeps both previews for identically named files and lists a reused file only once", async () => {
  const create = assistantModule("side-context", { t: { text: pageText("zh") }, window: {} }).createSideContext;
  const previews: string[] = [], node = { dataset: {} };
  const file = (material_id: string) => ({ kind: "text", material_id, title: "budget.txt" });
  const rounds = [{ run_id: "r1", materials: [file("a")] }, { run_id: "r2", materials: [file("b"), file("a")] }];
  const el = () => ({ append() {}, addEventListener() {} });
  const client = create({ readText: pageText("zh"), el, group: el, tile: el, glyph: el, sideAct: el, kinds: {}, paintBlock() {},
    block: () => node, keepFocus: (_: unknown, paint: () => void) => paint(), sidePanelHere: () => true,
    current: () => ({ work: { work_id: "w1" }, rounds }), pending: () => [],
    readBack: (material: { material_id: string }) => { previews.push(material.material_id); } });
  client.paint();
  assert.deepEqual(previews, ["b", "a"]);
  rounds[1]!.materials[0] = file("c");
  client.paint();
  assert.deepEqual(previews.slice(2), ["c", "a"], "replacing one file by another with the same name refreshes the preview");
});

test("the sidebar starts reading a new work or revision immediately and ignores old surroundings", async () => {
  const factory = assistantModule("surroundings", { t: { text: pageText("zh") } }).createSurroundings;
  const env = { dataset: {} }, tools = {}, reads: Array<{ url: string; answer: (title: string) => void }> = [];
  const shown: string[] = [];
  const sidebar = factory({ environmentBlock: () => env, toolsBlock: () => tools,
    el: () => ({ children: [], append() {}, role: "", setAttribute(key: string, value: string) { if (key === "role") this.role = value; } }),
    keepFocus: (_node: unknown, fn: () => void) => fn(), card: (value: unknown) => value, stack: (values: unknown[]) => values, group: () => null,
    paintBlock(node: unknown, _label: string, _icon: string, rows: Array<{ title: string }> | { role: string } | null) {
      if (node !== env || !rows) return;
      if (Array.isArray(rows)) shown.push(rows[0]!.title);
      else assert.equal(rows.role, "status");
    },
    api: (url: string) => new Promise(resolve => reads.push({ url, answer: title => resolve({ environment: { scope: { project_id: "sample", title } },
      connections: [], tools: { callable: [], unavailable: { items: [], next_cursor: null } } }) })),
  });
  sidebar.paint({ work_id: "a", revision: 1 });
  sidebar.paint(null);
  sidebar.paint({ work_id: "b", revision: 1 });
  sidebar.paint({ work_id: "b", revision: 2 });
  assert.deepEqual(reads.map(read => read.url.split("/")[2]), ["a", "b", "b"]);
  reads[2]!.answer("latest");
  reads[1]!.answer("stale");
  reads[0]!.answer("older");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(shown, ["latest"]);
});

test("the subtask record submits decisions on a part and on a helper one way, each against exactly the round the person had in front of them", async () => {
  class Trigger {}
  const focus = new Trigger(), document = new EventTarget();
  const decisions: unknown[] = [];
  let opened: { reviews: unknown; focus: unknown; signal: AbortSignal; work_id: string; parent_run_id?: string; child_id?: string };
  let click: (event: unknown) => void;
  const actions = { ariaBusy: "", addEventListener(_type: string, fn: typeof click) { click = fn; }, querySelectorAll: () => [] };
  Object.assign(document, {
    documentElement: {}, activeElement: focus, querySelector: () => ({ dataset: { loaded: "true" } }),
    createElement: () => ({ dataset: {}, isConnected: true, addEventListener: noop, querySelectorAll: () => [], querySelector: () => actions,
      closest: (selector: string) => selector === "[data-follow=following]" ? document : null }),
  });
  document.addEventListener("molis:assistant-subtask-open", event => { opened = (event as CustomEvent).detail; });
  const globals = { document, HTMLElement: Trigger, t, AbortController, CustomEvent, molisWorkAccountTransition: { page: () => noop },
    window: {} };
  runInNewContext(pageTextScript("en"), globals);
  const reviews = assistantModule("review", globals).createReview({ kit: {}, bindReviewCode: noop });
  const entry = assistantModule("subtask-entry", globals).createSubtaskEntry({
    host: { route: (path: string) => "/projects/p" + path }, base: () => "/projects/p/api/assistant", island: { isConnected: true }, reviews, permissions: {},
    showError: (error: unknown) => { throw error; },
  });
  await entry.openSubtask("child-work");
  assert.equal(opened!.focus, focus);
  assert.equal(opened!.work_id, "child-work");
  const lifetime = { visible: true, alive: true, signal: opened!.signal, own: noop };
  let refreshes = 0;
  const { assistantSubtaskReviews, subtaskTarget } = assistantModule("../assistant-subtasks", globals);
  const panel = assistantSubtaskReviews({ mountPluginClient: () => lifetime, work: opened!.reviews, refresh: () => ++refreshes,
    api: async (path: string, body: unknown) => { decisions.push(structuredClone([path, body])); } });
  const root = { replaceChildren: noop }, press = { isTrusted: true, target: { closest: (selector: string) => selector === "[data-assistant-decision]" ? { dataset: { assistantDecision: "approve" } } : null } };
  const card = (review_id: string, run_id: string) => ({ review_id, run_id, version: "v1", decisions: ["approve"], html: "<div></div>" });
  await entry.openSubtask("parent", "parent-run", "agent");
  assert.deepEqual([opened!.work_id, opened!.parent_run_id, opened!.child_id], ["parent", "parent-run", "agent"]);
  // A part and a helper: the same card, decided the same way.
  const part = { work_id: "child-work", run: { session_id: "s", run_id: "work-run" } }, helper = { session_id: "original", run_id: "agent-run" };
  for (const [target, child_run, more] of [[subtaskTarget("child-work"), part.run, { part: { binding: part, work: { work_id: "child-work" } } }], [subtaskTarget("parent", "parent-run", "agent"), helper, {}]] as const) {
    const view = { target, binding: JSON.stringify(child_run) }, [detail] = panel.remember(target, view.binding, { project_id: "p", reviews: [card("review-" + child_run.run_id, child_run.run_id)], ...more });
    assert.equal(panel.mount(root, { ...view, binding: "changed" }, detail), undefined);
    actions.ariaBusy = "";
    panel.mount(root, view, detail).update();
    click!(press);
    click!(press);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.equal(refreshes, 2);
  assert.deepEqual(decisions, [
    ["/works/child-work/subtasks/part/reviews/review-work-run", { decision: "approve", version: "v1", child_run: part.run, part }],
    [`/works/parent/subtasks/${encodeURIComponent('["parent-run","agent"]')}/reviews/review-agent-run`, { decision: "approve", version: "v1", child_run: helper }],
  ]);
  entry.closeSubtask();
  assert.equal(opened!.signal.aborted, true);
});

test("信息 shows the role a conversation follows and turns it off for that one alone; one that is somebody else's part has none", async () => {
  const usual = { ref: { kind: "project", member_id: "narrow", project_id: "one" }, title: "Editor", character_id: "c-1" }, work = { ...assistantWorkFixture, work_id: "w", scope: { kind: "project", project_id: "one" } };
  const role = (member_id: string, title: string) => ({ title, host_tools: [], availability: { available: true }, role: { layer: "project", state: "active", current: { kind: "project", member_id, project_id: "one", original: { kind: "personal", character_id: "c-" + member_id } } } });
  const catalog = { in_project: true, originals: [], plugin_roles: [], members: [role("wide", "Reviewer"), role("narrow", "Editor")], effective: { kind: "role", role: usual.ref, source: "project" } };
  const targeting: Record<string, unknown> = { nextScope: "project" }, asked: string[] = [];
  let front: object | null = null;
  const choices = assistantModule("choosers", { document: new EventTarget() }).createChoosers({ session: { signal: new AbortController().signal, project: { id: "one" } }, targeting, getWork: () => front, adoptView: noop, paintAim: noop, paintSum: noop,
    api: async (_path: string, _method: string, _body: unknown, base: string) => { asked.push(base); return { catalog }; } });
  const shown = () => { const now = choices.role(); return now && [now.character.title, now.on]; };
  assert.equal(shown(), null, "not read yet");
  await choices.readUsual();
  assert.deepEqual([asked, shown()], [["/projects/one/api/assistant/characters"], ["Editor", true]]);
  choices.setRole(false);
  assert.deepEqual([shown(), targeting.nextChar], [["Editor", false], null], "the next conversation starts without it");
  choices.setRole(true);
  assert.deepEqual([shown(), targeting.nextChar], [["Editor", true], undefined], "and as the Host has it again");
  front = { ...work, character: usual };
  assert.deepEqual(shown(), ["Editor", true]);
  choices.setRole(false);
  assert.deepEqual([shown(), targeting.pendingChar, targeting.nextChar], [["Editor", false], null, undefined], "this conversation only, from its next message on");
  choices.setRole(true);
  assert.deepEqual([shown(), targeting.pendingChar], [["Editor", true], undefined]);
  const before = asked.length;
  await choices.readUsual(false);
  assert.equal(asked.length, before, "a frame of the same conversation reads nothing");
  front = null; targeting.nextScope = "personal";
  await choices.readUsual(false);
  assert.equal(asked.length, before + 1, "another space has a role of its own");
  for (const part of [{ executor: { kind: "plugin" } }, { delegated_by: { work_id: "above" } }]) { front = { ...work, ...part }; assert.equal(shown(), null); }
  choices.disposeChoosers();
});

test("CUI-19: the page cursor keeps the earlier rounds the person opened when the latest are read again", () => {
  const { replaceWindow } = assistantModule("work-stream");
  const work = assistantWorkFixture;
  const round = (run_id: string) => ({ run_id, started_at: "01", materials: [] });
  const pinned = round("opened-early"), boundary = round("boundary"), current = round("latest");
  const previous = { work, objects: [], rounds: [pinned, boundary], earlier_rounds: pinned.run_id };
  const refreshed = { work, objects: [], rounds: [boundary, current], earlier_rounds: boundary.run_id };
  const shown = replaceWindow(previous, refreshed), ids = (view: { rounds: Array<{ run_id: string }> }) => Array.from(view.rounds, row => row.run_id);
  assert.deepEqual([ids(shown), shown.earlier_rounds], [["opened-early", "boundary", "latest"], pinned.run_id]);
  assert.deepEqual(ids(replaceWindow(shown, { ...refreshed, rounds: [current], earlier_rounds: current.run_id })), ["opened-early", "boundary", "latest"]);
  assert.equal(replaceWindow(null, refreshed), refreshed);
  // The same thing made in an earlier round and only given now is two relations: the earlier round keeps its own.
  const subject = { kind: "pages_document", id: "d1" }, early = { ...pinned, made: [{ subject }] };
  const both = replaceWindow({ ...previous, rounds: [early, boundary], objects: [{ relation: "result", subject }], earlier_rounds: pinned.run_id }, { ...refreshed, rounds: [boundary], earlier_rounds: boundary.run_id, objects: [{ relation: "material", subject }] });
  assert.deepEqual(Array.from(both.objects, (object: { relation: string }) => object.relation), ["material", "result"]);
  assert.equal(replaceWindow(previous, { ...refreshed, rounds: [current], work: { ...work, work_id: "other" } }).rounds.length, 1);
});

class MiniElement {
  tagName: string;
  className = "";
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: MiniElement[] = [];
  parentElement: MiniElement | null = null;
  hidden = false;
  disabled = false;
  type = "";
  ariaDisabled: string | null = null;
  textContent = "";
  innerHTML = "";
  onclick: ((event?: unknown) => unknown) | null = null;
  listeners = new Map<string, Array<(event: unknown) => unknown>>();
  constructor(tag = "div") { this.tagName = tag.toUpperCase(); }
  get isConnected() { return this.parentElement !== null; }
  get firstElementChild() { return this.children[0] ?? null; }
  get lastElementChild(): MiniElement | null { return this.children.at(-1) ?? null; }
  get childElementCount() { return this.children.length; }
  get nextElementSibling(): MiniElement | null {
    if (!this.parentElement) return null;
    const index = this.parentElement.children.indexOf(this);
    return index >= 0 ? (this.parentElement.children[index + 1] ?? null) : null;
  }
  get previousElementSibling(): MiniElement | null {
    if (!this.parentElement) return null;
    const index = this.parentElement.children.indexOf(this);
    return index > 0 ? (this.parentElement.children[index - 1] ?? null) : null;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[key] = String(value);
    }
  }
  getAttribute(name: string) {
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      if (key in this.dataset) return this.dataset[key]!;
    }
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string) { return this.getAttribute(name) !== null; }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      delete this.dataset[key];
    }
  }
  toggleAttribute(name: string, force?: boolean) {
    const on = force ?? !this.hasAttribute(name);
    if (on) this.setAttribute(name, ""); else this.removeAttribute(name);
    return on;
  }
  append(...items: Array<MiniElement | string>) {
    for (const item of items) {
      if (typeof item === "string") { this.textContent += item; continue; }
      item.remove();
      item.parentElement = this;
      this.children.push(item);
    }
  }
  prepend(...items: Array<MiniElement | string>) {
    for (const item of [...items].reverse()) {
      if (typeof item === "string") { this.textContent = item + this.textContent; continue; }
      item.remove();
      item.parentElement = this;
      this.children.unshift(item);
    }
  }
  insertBefore(child: MiniElement, before: MiniElement | null) {
    child.remove();
    child.parentElement = this;
    const index = before ? this.children.indexOf(before) : -1;
    if (index >= 0) this.children.splice(index, 0, child);
    else this.children.push(child);
    return child;
  }
  after(sibling: MiniElement) {
    if (!this.parentElement) return;
    this.parentElement.insertBefore(sibling, this.nextElementSibling);
  }
  remove() {
    if (!this.parentElement) return;
    const index = this.parentElement.children.indexOf(this);
    if (index >= 0) this.parentElement.children.splice(index, 1);
    this.parentElement = null;
  }
  replaceChildren(...items: Array<MiniElement | string>) {
    for (const child of [...this.children]) child.parentElement = null;
    this.children = [];
    this.textContent = "";
    this.append(...items);
  }
  contains(node: unknown) {
    let cur = node as MiniElement | null;
    while (cur) { if (cur === this) return true; cur = cur.parentElement; }
    return false;
  }
  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector: string): MiniElement[] {
    const parts = selector.split(",").map(part => part.trim());
    const matchesPart = (node: MiniElement, part: string): boolean => {
      const direct = part.startsWith(":scope > ");
      const raw = direct ? part.slice(":scope > ".length).trim() : part;
      if (direct && node.parentElement !== this) return false;
      if (raw === ".assistant-problem") return node.className.split(/\s+/).includes("assistant-problem");
      if (raw.startsWith("[") && raw.endsWith("]")) {
        const inner = raw.slice(1, -1);
        const eq = inner.indexOf("=");
        if (eq < 0) return node.hasAttribute(inner);
        const attr = inner.slice(0, eq), value = inner.slice(eq + 1).replace(/^"|"$/g, "");
        return node.getAttribute(attr) === value;
      }
      return false;
    };
    const found: MiniElement[] = [];
    const walk = (root: MiniElement) => {
      for (const child of root.children) {
        if (parts.some(part => matchesPart(child, part))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  addEventListener(type: string, fn: (event: unknown) => unknown) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (event: unknown) => unknown) {
    const list = this.listeners.get(type);
    if (!list) return;
    const index = list.indexOf(fn);
    if (index >= 0) list.splice(index, 1);
  }
  focus() {}
  getClientRects() { return []; }
}

test("CUI-27 the same step ID on another board cannot inherit files or commands during a read or after failure", async () => {
  const panel = new MiniElement(), head = new MiniElement();
  head.setAttribute("data-assistant-head", "");
  const thread = Object.assign(new MiniElement(), { before: (...nodes: MiniElement[]) => panel.append(...nodes) });
  panel.append(head, thread);
  const document = { documentElement: { lang: "en" }, activeElement: null, createElement: (tag: string) => new MiniElement(tag) };
  const globals = { document, window: {}, AbortController };
  runInNewContext(pageTextScript("en"), globals);
  const { taskRecords } = assistantModule("task-records", globals);
  const sessionFor = (id: string) => ({
    curId: id, view: { work: { ...assistantWorkFixture, work_id: id, session_id: id }, rounds: [] },
    board: { kind: "board", view: { session_id: id, version: 1, tasks: [{ id: "step", generation: 1, title: "Check", state: "running" }] } },
  });
  const session = sessionFor("first");
  const reads: Array<{ path: string; resolve(value: unknown): void; reject(error: Error): void }> = [];
  const records = taskRecords({ session, host: {}, say: t.text, signal: new AbortController().signal, panel, thread, island: panel,
    api: (path: string) => new Promise((resolve, reject) => reads.push({ path, resolve, reject })),
    subtasks: { closeSubtask: noop }, show: noop, paint: noop, release: noop });
  const done = panel.children.find(item => item.className === "assistant-step-work")!;
  const result = (id: string) => ({ files: [{ path: id + ".txt", added_lines: 1, removed_lines: 0 }], commands: [{ command: "build-" + id, end: 0 }] });
  records.openTask("step");
  assert.equal(reads[0]!.path, "/works/first/steps/step");
  reads[0]!.resolve(result("first")); await nextTurn();
  assert.match(done.innerHTML, /first\.txt.*build-first/s);
  session.board.view.version++;
  records.render();
  assert.match(done.innerHTML, /first\.txt/, "the same step stays readable during its refresh");
  records.reset();
  Object.assign(session, sessionFor("second"));
  records.openTask("step");
  assert.equal(reads[2]!.path, "/works/second/steps/step");
  assert.doesNotMatch(done.innerHTML, /first\.txt|build-first/);
  reads[2]!.reject(new Error("Unavailable")); await nextTurn();
  assert.match(done.innerHTML, /data-step-work-again/);
  assert.doesNotMatch(done.innerHTML, /first\.txt|build-first/);
  session.board.view.version++;
  records.render();
  reads[3]!.resolve(result("second")); await nextTurn();
  reads[1]!.resolve(result("late")); await nextTurn();
  assert.match(done.innerHTML, /second\.txt.*build-second/s);
  assert.doesNotMatch(done.innerHTML, /late\.txt|build-late|data-step-work-again/);
  session.board.view.version++; records.render();
  const again = new MiniElement("button");
  again.setAttribute("data-step-work-again", ""); done.append(again);
  reads[4]!.reject(new Error("Offline")); await nextTurn();
  assert.match(done.innerHTML, /second\.txt.*data-step-work-again/s);
  again.listeners.get("click")![0]!({});
  assert.match(done.innerHTML, /second\.txt.*build-second/s);
  reads[5]!.resolve(result("updated")); await nextTurn();
  assert.match(done.innerHTML, /updated\.txt/);
  session.board.view.session_id = "another-board"; records.render();
  assert.doesNotMatch(done.innerHTML, /updated\.txt|build-updated/);
});

test("CUI-27 leaving a pending peek never opens the original or a different conversation’s same-ID item", async () => {
  const document = { location: { pathname: "/", search: "" }, createElement: (tag: string) => Object.assign(new MiniElement(tag), { matches: () => false }) };
  const globals = { t, document, AbortController, window: listener };
  const panel = new MiniElement(), thread = Object.assign(new MiniElement(), { ownerDocument: document });
  const trigger = new MiniElement("button");
  panel.append(thread); thread.append(trigger);
  const subject = { kind: "todo_item", id: "same" };
  const at = (id: string) => ({ curId: id, view: { work: { work_id: id, scope: { project_id: "p" } },
    objects: [{ subject, title: id, open: { surface: "todo", id: "same" } }] } });
  const session = { ...at("first"), project: { id: "p" }, signal: new AbortController().signal };
  const opened: string[] = [], notices: unknown[] = [], reads: AbortSignal[] = [];
  const positions = browserModule("project-position", globals).createPositionViews({ shown: () => true });
  const host = { positions, showToast: (value: unknown) => notices.push(value),
    positionRead: (_path: string, _body: object, signal: AbortSignal) => {
      reads.push(signal);
      if (reads.length >= 3) return Promise.resolve({ groups: [] });
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    } };
  const acts = assistantModule("turn-acts", globals).createTurnActs({ session, host, panel, thread, readText: t.text, release: noop,
    showObject: ({ title }: { title: string }) => opened.push(title) });
  acts.sync();
  const first = acts.peek(subject, trigger);
  acts.clear();
  await first;
  assert.equal(reads[0]?.aborted, true);
  assert.deepEqual(opened, []);
  const second = acts.peek(subject, trigger);
  Object.assign(session, at("second")); acts.sync();
  await second;
  assert.equal(reads[1]?.aborted, true);
  assert.deepEqual(opened, []);
  assert.deepEqual(notices, []);
  await acts.peek(subject, trigger);
  assert.deepEqual(opened, ["second"], "an active conversation can still open an object without a preview");
});

for (const phase of ["no preview", "listing", "loading preview"]) test(`CUI-27 opening a result replaces a pending material choice (${phase})`, async () => {
  const document = { documentElement: { lang: "en" }, location: { pathname: "/", search: "" }, createElement: (tag: string) => Object.assign(new MiniElement(tag), { matches: () => false }) };
  const globals = { t, document, AbortController, window: listener };
  const panel = new MiniElement(), thread = Object.assign(new MiniElement(), { ownerDocument: document });
  const trigger = new MiniElement("button");
  panel.append(thread); thread.append(trigger);
  const source = { kind: "doc", id: "source" }, result = { kind: "doc", id: "result" };
  const session = { curId: "one", project: { id: "p" }, signal: new AbortController().signal,
    view: { work: { work_id: "one", scope: { project_id: "p" } },
      objects: [source, result].map(subject => ({ subject, title: subject.id, open: { surface: "pages", id: subject.id } })) } };
  const list = Promise.withResolvers<void>(), opened: string[] = [], notices: unknown[] = [], previews: AbortSignal[] = [];
  runInNewContext(pageTextScript("en"), globals);
  const positions = browserModule("project-position", globals).createPositionViews({ shown: () => true });
  const host = { positions, showToast: (value: unknown) => notices.push(value),
    positionRead: async (_path: string, body: { click?: unknown }, signal: AbortSignal) => {
      if (body.click) {
        previews.push(signal);
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      }
      await list.promise;
      if (phase === "no preview") return { groups: [] };
      return { groups: [{ kind: "plugin", owner_plugin_id: "pages", items: [
        { owner_plugin_id: "pages", subject: source, form: "row", actions: [{ ref: "peek" }] },
      ] }], display: { owners: [{ plugin_id: "pages", name: "Pages" }], rows: [{ owner: "pages", subject: source,
        declaration: { version: 1, fields: [{ key: "title", role: "title", label: "Title" }], forms: { row: { fields: ["title"] } } },
        read: { state: "ok", values: { title: "Original" } } }] } };
    } };
  const acts = assistantModule("turn-acts", globals).createTurnActs({ session, host, panel, thread, readText: t.text, release: noop,
    showObject: ({ title }: { title: string }) => opened.push(title) });
  acts.sync();
  const waiting = acts.open(source, trigger, "given");
  if (phase === "loading preview") {
    list.resolve(); await waiting;
    assert.equal(previews.length, 1);
  }
  await acts.open(result, trigger, "made");
  list.resolve(); await waiting;
  assert.deepEqual(notices, []);
  assert.deepEqual(opened, ["result"]);
  assert.deepEqual(previews.map(signal => signal.aborted), phase === "loading preview" ? [true] : []);
});

test("an ordinary conversation result opens in its own space before a same-ID local preview can take it", () => {
  const thread = Object.assign(new MiniElement("div"), { closest: () => null });
  const work = { ...assistantWorkFixture, scope: { kind: "project", project_id: "personal" } };
  const subject = { kind: "todo_item", id: "same/id & number" };
  const item = { subject, open: { surface: "todo", id: subject.id }, title: "Personal note" };
  const session = { signal: new AbortController().signal, project: { id: "project-b" }, works: [work], curId: work.work_id,
    view: { work, rounds: [], objects: [item], cards: [], reviews: [] } };
  const doc = Object.assign(new EventTarget(), { activeElement: null, body: new MiniElement("body"), createElement: (tag: string) => new MiniElement(tag) });
  const visited: string[] = [], local: string[] = [], notices: string[] = [];
  const preview = (event: Event) => { local.push("preview"); event.preventDefault(); };
  doc.addEventListener("molis:side-open", preview);
  const conv = assistantModule("conversation", {
    t, document: doc, window: listener, location: { assign: (url: string) => visited.push(url) },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, HTMLElement: MiniElement, Element: MiniElement, AbortController, CustomEvent, crypto,
  }).createConversation({
    paintJump: noop, reaskQuestion: noop, showError: noop, reviews: {}, adoptView: () => true, poll: noop, render: noop, reload: noop,
    input: new MiniElement("textarea"), showWorkError: noop, connection: { connectionCard: noop }, api: noop, readText: t.text,
    redoWithSkills: noop, when: noop, getWork: () => work, receipts: {}, thread, kit: {}, session, reading: noop,
    host: { route: String, openItem: (_surface: string, id: string) => local.push(id), showToast: (text: string) => notices.push(text) },
  });
  conv.showObject(item);
  assert.deepEqual(local, []);
  assert.equal(visited.length, 1);
  const url = new URL(visited[0]!, "https://work.invalid");
  assert.equal(url.pathname, "/projects/personal/");
  assert.deepEqual(Object.fromEntries(url.searchParams), { openObject: subject.kind, openItem: subject.id });
  conv.showObject({ ...item, open: undefined });
  conv.showObject({ ...item, subject: { kind: "web_page", id: "https://example.invalid/" } });
  assert.equal(notices.length, 2);
  assert.equal(visited.length, 1);
  session.project.id = work.scope.project_id;
  conv.showObject(item);
  doc.removeEventListener("molis:side-open", preview);
  conv.showObject(item);
  session.curId = "new-work";
  conv.showObject(item);
  assert.deepEqual(local, ["preview", subject.id]);
  assert.equal(visited.length, 1);
});

for (const failed of [false, true]) test("a card with the same words uses the new revision on the next click without stealing focus on " + (failed ? "failure" : "success"), async () => {
  const thread = new CardElement("div"), input = new CardElement("textarea");
  const work = { ...assistantWorkFixture, work_id: "card-owner" };
  const card = (revision: number) => ({ card_id: "one", revision, html: '<button data-ix-action="run">Retry</button>', status: "failed" });
  const session = { signal: new AbortController().signal, works: [work], curId: work.work_id, view: { work, rounds: [], objects: [], cards: [card(2)], reviews: [] } };
  const doc = Object.assign(new EventTarget(), { activeElement: null as CardElement | null, body: new CardElement("body"), createElement: (tag: string) => new CardElement(tag) });
  doc.body.append(thread, input);
  const attempts: number[] = [], errors: unknown[] = [], offline = new Error("offline");
  let run!: (id: string, button: CardElement) => Promise<void>;
  const conv = assistantModule("conversation", {
    document: doc, window: new EventTarget(), HTMLElement: CardElement, Element: CardElement, AbortController, CustomEvent, crypto, t,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  }).createConversation({
    paintJump: noop, reaskQuestion: noop, showError: noop, reviews: {}, adoptView: () => true, poll: noop, render: () => draw(session.view.cards[0]!), reload: noop, input,
    showWorkError: (_work: string, error: unknown) => errors.push(error), connection: { connectionCard: noop },
    api: async (_url: string, _method: string, body: { revision: number }) => {
      attempts.push(body.revision);
      if (failed) throw offline;
      return { card_id: "one", status: "done", revision: body.revision + 1, html: '<article data-ix-operation tabindex="-1">Saved</article>' };
    },
    readText: t.text, redoWithSkills: noop, when: noop, getWork: () => work, receipts: {}, thread,
    host: { route: String, interaction: (_node: CardElement, options: { onAction: typeof run }) => {
      run = options.onAction;
      return { read: () => ({}), destroy: noop };
    } },
    kit: {}, session, reading: noop,
  });
  function draw(one: ReturnType<typeof card>) {
    conv.placeCard(thread, work, one, (node: CardElement) => thread.append(node));
    const control = thread.querySelector("[data-ix-action], [data-ix-operation]")!;
    control.focus = () => { doc.activeElement = control; };
    return control;
  }
  for (const revision of [2, 4]) {
    const button = draw(card(revision));
    button.focus();
    const pending = run("run", button);
    assert.ok(button.disabled);
    doc.activeElement = revision === 2 ? input : doc.body;
    await pending;
    if (failed) assert.ok(!button.disabled);
    if (revision === 2) assert.ok(doc.activeElement === input, "the person continued typing");
    else assert.ok(doc.activeElement === thread.querySelector(failed ? "button" : "article"), "restore keyboard focus if the card lost it");
  }
  assert.deepEqual(attempts, [2, 4]);
  assert.deepEqual(errors, failed ? [offline, offline] : []);
});

test("91-3: conversation re-render keeps the fold button right after its user supplement bubble, before the receipt", () => {
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    body: new MiniElement("body"),
    createElement: (tag: string) => new MiniElement(tag),
    createTextNode: (value: string) => value,
  });
  const thread = new MiniElement("div");
  const root = new MiniElement("div");
  root.append(thread);
  const receiptNode = new MiniElement("div");
  receiptNode.className = "mw-receipt";
  const observed: MiniElement[] = [];
  class FakeResizeObserver {
    observe(target: MiniElement) { observed.push(target); }
    unobserve() {}
    disconnect() {}
  }
  const work = { ...assistantWorkFixture, work_id: "w-fold" };
  const round = {
    run_id: "r-fold", text: "opening", materials: [], context: null, started_at: "2026-12-17T00:00:00Z", phase: "completed",
    turns: [
      { turn_id: "u1", kind: "user", text: "A".repeat(400), sequence: 1, steer: { key: "send.1", state: "read" } },
      { turn_id: "a1", kind: "assistant", text: "reply", html: "<p>reply</p>", sequence: 2 },
    ],
    activity: [], awaiting_input: [],
  };
  const session = { signal: new AbortController().signal, works: [work], curId: work.work_id, view: { work, rounds: [round], objects: [], cards: [], reviews: [] } };
  const globals = {
    document: doc, window: { addEventListener: noop, removeEventListener: noop }, HTMLElement: MiniElement, Element: MiniElement,
    ResizeObserver: FakeResizeObserver, AbortController, CustomEvent, crypto, location: new URL("http://localhost/"), t,
    get [Symbol.for("molis.work.ui-text.v1")]() { return Reflect.get(globalThis, Symbol.for("molis.work.ui-text.v1")); },
  };
  const conv = assistantModule("conversation", globals).createConversation({
    nightly: { under: () => [] },
    paintJump: noop, reaskQuestion: async () => {}, showError: noop, reviews: { mountWorkReview: noop },
    adoptView: () => true, poll: noop, render: noop, reload: async () => {}, input: new MiniElement("textarea"),
    showWorkError: noop, connection: { reset: noop, connectionCard: noop }, api: async () => ({}), readText: t.text,
    redoWithSkills: noop, when: () => "now", getWork: () => work, host: { route: String, interaction: () => ({ read: () => ({}), destroy: noop }) },
    receipts: {
      line(_thread: unknown, _node: MiniElement, put: (el: MiniElement) => void, turn: { turn_id: string; steer?: unknown }) {
        if (!turn.steer) return;
        receiptNode.dataset.entry = "receipt:" + turn.turn_id;
        put(receiptNode);
      },
      release: noop,
    },
    thread,
    kit: {
      glyph: () => new MiniElement("svg"),
      retries: { mark: noop, line: () => "" },
    },
    session, reading: () => ({ objects: [], asked: new Map(), reports: new Map(), dismissedAiRead: new Set(), surface: () => "", glyph: () => "", undone: () => 0 }),
  });

  const draw = () => withPageText("en", [], () => conv.renderRound(work, round) as MiniElement), section = draw();
  const bubble = section.children.find(child => child.dataset.entry === "t:u1")!;
  assert.ok(bubble, "user supplement bubble rendered");
  assert.ok(observed.includes(bubble), "historical user bubble registered for folding");

  // Simulate folds.ts:55 inserting the fold button directly after the user bubble.
  const more = new MiniElement("button");
  more.className = "assistant-msg-more";
  more.dataset.entry = "fold:t:u1";
  bubble.after(more);
  assert.equal(bubble.nextElementSibling, more);
  assert.equal(more.nextElementSibling, receiptNode);

  // Re-render the round (e.g. snapshot update): fold button must stay immediately after bubble, before receipt and assistant reply.
  draw();
  const order = section.children.filter(child => !child.hidden).map(child => child.dataset.entry);
  assert.deepEqual(order.slice(0, 4), ["t:u1", "fold:t:u1", "receipt:u1", "t:a1"]);
  assert.equal(bubble.nextElementSibling, more, "fold button must not be detached to the bottom of the round");
});

test("91-3: render cleans up stale data-withdrawn cards when withdrawn_reviews clears or switching to an empty work", () => {
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    createElement: (tag: string) => new MiniElement(tag),
    createTextNode: (value: string) => value,
  });
  const thread = new MiniElement("div"), panel = new MiniElement("div"), island = new MiniElement("div");
  const root = new MiniElement("div");
  root.append(island, panel, thread);
  const workA = { ...assistantWorkFixture, work_id: "w-withdrawn" };
  const viewA = {
    work: workA, rounds: [], objects: [], cards: [], reviews: [],
    withdrawn_reviews: [{ review_id: "rev-old", version: "1", run_id: "r1", summary: "Write file.txt" }],
  };
  const session: Record<string, unknown> = {
    signal: new AbortController().signal, works: [workA], curId: workA.work_id, view: viewA, problem: null, curEvent: null,
  };
  const globals = {
    document: doc, window: listener, HTMLElement: MiniElement, Element: MiniElement, AbortController, t,
    molisWorkRequest: { show(node: MiniElement, shown: { message?: string }) { node.textContent = shown.message ?? ""; } },
  };
  const renderer = assistantModule("render", globals).createRender({
    panel, host: { route: String }, island,
    pathPanel: { renderAttention: noop, renderPath: noop },
    surroundings: { paint: noop }, sideContext: { paint: noop },
    results: { renderResults: noop }, usagePane: { paint: noop },
    announceEffects: noop, empty: null, showError: noop, eventHint: null,
    receipts: { paint: noop, after: noop },
    kit: { spinner: () => new MiniElement("span") },
    api: async () => ({}), adoptView: () => true, showWorkError: noop, readText: t.text,
    setPanel: noop, paintAim: noop, paintList: noop,
    info: { paintSum: noop, paintSideDot: noop },
    handoff: { before: noop, after: noop },
    conversation: {
      releaseQuestions: noop, pageCard: () => false, placeCard: noop, renderRound: () => new MiniElement("section"),
      refreshSources: noop, forgetQuestions: noop, removeReview: (card: MiniElement) => card.remove(), renderReview: noop,
      putReviews: noop, putBelow: noop, putUnsettled: noop, pending: { draw: noop }, nearBottom: () => false, scrollOwner: () => null,
    },
    thread, session,
    heading: { paintEmpty: noop, eventSurface: noop, eventOf: () => null, placedRows: noop, waitingRows: noop, drawHead: noop, paintJump: noop },
    reading: { show: () => true }, besideInput: () => false, acts: { sync: noop, clear: noop }, library: { paint: noop, close: noop },
  });

  renderer.render();
  assert.deepEqual(thread.querySelectorAll(":scope > [data-withdrawn]").map(node => node.dataset.withdrawn), ["rev-old"]);

  // Updating the same work without withdrawn_reviews must remove the old withdrawn card.
  session.view = { ...viewA, withdrawn_reviews: [] };
  renderer.render();
  assert.deepEqual(thread.querySelectorAll(":scope > [data-withdrawn]"), []);

  // Re-add withdrawn card, then switch to an empty conversation (curId = null): withdrawn card must also be removed.
  session.view = viewA;
  renderer.render();
  assert.equal(thread.querySelectorAll(":scope > [data-withdrawn]").length, 1);
  session.curId = null;
  session.view = null;
  renderer.render();
  assert.deepEqual(thread.querySelectorAll(":scope > [data-withdrawn]"), []);
});

test("91-3: question-editors passes surfaceProblem to adoptView so transient parked-answer problems surface while streaming", async () => {
  const work = { ...assistantWorkFixture, work_id: "w-parked", session_id: "s-parked" };
  const round = { run_id: "r-parked", started_at: "2026-12-17T00:00:00Z", phase: "stopped", turns: [], activity: [], awaiting_input: [] };
  const question = { pending_id: "q-parked", pending_revision: 1, parked: true, answerable: true, html: "<form></form>" };
  const transientView = {
    work, rounds: [round], objects: [], cards: [], reviews: [],
    queued_inputs: [{ input_id: "in-1", key: "answer.q-parked", text: "45" }],
    problem: { message: "Answered, but next turn could not start: no model", action: "Send continue" },
  };
  const adopted: Array<[string, unknown, boolean | undefined]> = [];
  let changed!: () => void;
  const saves: unknown[] = [];
  const request = createUiRequest({
    origin: "https://page.example", token: () => "test", newKey: () => "one", readText: t.text,
    fetch: async (_, init) => {
      saves.push(JSON.parse(String(init.body)).values);
      return Response.json({}, { status: saves.length === 1 ? 503 : 200 });
    },
  }, UI_HOST_CLIENT_CODES);
  let submitHandler!: () => Promise<void>;
  const submitButton = new MiniElement("button");
  const note = new MiniElement("p");
  const card = Object.assign(new MiniElement("div"), {
    ix: undefined as unknown, ixKey: undefined as unknown,
    querySelector(selector: string) {
      if (selector === "[type=submit]") return submitButton;
      if (selector === "[data-ix-note]") return note;
      return null;
    },
    querySelectorAll() { return []; },
  });
  const parent = new MiniElement("section");
  parent.append(card);
  const doc = Object.assign(new EventTarget(), { createElement: (tag: string) => new MiniElement(tag) });
  const editors = assistantModule("question-editors", {
    document: doc, window: Object.assign(new EventTarget(), { setTimeout }), HTMLElement: MiniElement, Element: MiniElement,
    setTimeout, clearTimeout,
  }).questionEditors({
    session: { signal: new AbortController().signal, curId: work.work_id, works: [work], project: null },
    api: async (_: string, _method: string, body: unknown, path: string) => path.endsWith("/question-draft")
      ? request(path, { body }) : transientView,
    host: { route: String },
    readText: t.text,
    drawn(_node: MiniElement, _html: string, handlers: { onChange: () => void; onSubmit: () => Promise<void> }, key: string) {
      changed = handlers.onChange;
      submitHandler = handlers.onSubmit;
      const client = { read: () => ({ minutes: 45 }), write: noop, destroy: noop, showErrors: noop, composing: false };
      card.ix = client;
      card.ixKey = key;
      return client;
    },
    reaskQuestion: async () => {},
    showError: noop,
    adoptView: (id: string, view: unknown, surfaceProblem?: boolean) => { adopted.push([id, view, surfaceProblem]); return true; },
    poll: noop,
  });

  editors.renderQuestion(card, work, round, question);
  // A button selection has no typed field. An immediate quit must notice if the delayed draft write fails.
  const { flushTypedDrafts } = browserModule("browser-utils", { CustomEvent, molisWorkRequest: request });
  changed();
  await assert.rejects(flushTypedDrafts(doc, () => true), /Write did not complete/);
  assert.deepEqual(saves, [{ minutes: 45 }]);
  assert.equal(note.dataset.tone, "error");
  changed();
  await flushTypedDrafts(doc, () => true);
  assert.deepEqual(saves, [{ minutes: 45 }, { minutes: 45 }]);
  await submitHandler();
  assert.equal(adopted.length, 1);
  assert.deepEqual(adopted[0], [work.work_id, transientView, true]);
});

test("91-3: handoff disconnects its layout MutationObserver on abort and follower treats HTTP 401 as missing", async () => {
  let observed = 0, disconnected = 0;
  class TrackingObserver {
    observe() { observed++; }
    disconnect() { disconnected++; }
  }
  const doc = Object.assign(new EventTarget(), {
    createElement: (tag: string) => new MiniElement(tag),
    createTextNode: (value: string) => value,
  });
  const lifetime = new AbortController();
  const panel = new MiniElement("div"), side = new MiniElement("div");
  assistantModule("handoff", {
    document: doc, MutationObserver: TrackingObserver, HTMLElement: MiniElement,
  }).createHandoff(async () => ({}), t.text, side, panel, async () => {}, async () => {}, noop, lifetime.signal);
  assert.equal(observed, 1);
  assert.equal(disconnected, 0);
  lifetime.abort();
  assert.equal(disconnected, 1, "MutationObserver disconnects when the lifetime signal aborts");

  // Follower must treat 401 the same as 403/404: invoke onMissing and stop following.
  let frameHandler: ((frame: { kind: string }) => void) | undefined;
  let streamClosed = 0;
  const missing: Array<[string, number]> = [];
  const docFollow = Object.assign(new EventTarget(), { hidden: false });
  const follower = assistantModule("follow", {
    document: docFollow,
    window: { setTimeout: (fn: () => void) => { queueMicrotask(fn); return 1; } },
    clearTimeout, AbortController,
    molisWorkSubscribeShellEvents: ({ frame }: { frame: (frame: { kind: string }) => void }) => {
      frameHandler = frame;
      return { close() { streamClosed++; } };
    },
  }).createFollower({
    read: async () => { throw Object.assign(new Error("Unauthorized"), { status: 401 }); },
    current: () => "w-401",
    show: () => true,
    followed: () => true,
    onMissing: (id: string, err: { status?: number }) => { missing.push([id, err.status ?? 0]); },
  });
  follower.follow("w-401");
  frameHandler!({ kind: "reset" });
  await new Promise<void>(resolve => setImmediate(resolve));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(missing, [["w-401", 401]]);
  assert.equal(streamClosed, 1, "follower stops its subscription on 401");
});

test("CUI-29: reconnecting a team edit preserves both its original words and the starting revision", async () => {
  const work = { ...assistantWorkFixture, work_id: "work-1", draft: "交接单", draft_revision: 4 };
  const writes: [string, string | undefined, number | undefined][] = [];
  const drafts = assistantModule("drafts", { crypto, navigator: { onLine: true }, t: { text: String } }).createDrafts({
    input: new EventTarget(), session: { works: [work], signal: new AbortController().signal },
    workAddress: String, host: { translate: String, teamComposerDrafts: true },
    api: async (_path: string, _method: string, body: { draft: string; base?: string; expected_draft_revision?: number }) => {
      writes.push([body.draft, body.base, body.expected_draft_revision]);
      if (writes.length === 1) throw Object.assign(new Error("lost"), { code: UI_HOST_CLIENT_CODES.outcomeUnknown, status: 0 });
      return { work: { ...work, draft: body.draft, draft_revision: 5 }, saved: true };
    },
  });
  const draft = drafts.draftFor(work.work_id);
  drafts.worksArrived();
  await assert.rejects(draft.capture("交接单和样书", "交接单"), /lost/);
  work.draft = "交接单";
  await draft.retryWrite();
  await draft.retryWrite();
  assert.deepEqual(writes, [["交接单和样书", "交接单", undefined], ["交接单和样书", "交接单", 4]]);
  assert.equal(await draft.read(), "交接单和样书");
  assert.equal(work.draft_revision, 5);
});

test("CUI-29: a fast team refusal reaches the delayed save without writing over the other window", async () => {
  const work = { ...assistantWorkFixture, work_id: "work-1", draft: "交接单", draft_revision: 4 };
  const remote = { ...work };
  const writes: string[] = [];
  const denied = Object.assign(new Error("denied"), { code: "actions.forbidden", status: 403 });
  const drafts = assistantModule("drafts", { crypto, navigator: { onLine: true }, t: { text: String } }).createDrafts({
    input: new EventTarget(), session: { works: [work], signal: new AbortController().signal },
    workAddress: String, host: { translate: String, teamComposerDrafts: true },
    api: async (_path: string, _method: string, body: { draft: string }) => {
      writes.push(body.draft);
      if (writes.length === 1) throw denied;
      remote.draft = body.draft;
      remote.draft_revision++;
      return { work: { ...remote }, saved: true };
    },
  });
  const draft = drafts.draftFor(work.work_id);
  drafts.worksArrived();
  const text = "交接单和样书";
  await assert.rejects(draft.capture(text, work.draft), /denied/);
  Object.assign(remote, { draft: "另一窗口的新版", draft_revision: 5 });
  Object.assign(work, remote);
  // The composer's pending write for the very same input fires after the immediate team write settled.
  await assert.rejects(draft.write(text), /denied/);
  await draft.retryWrite();
  assert.deepEqual([writes, remote.draft, remote.draft_revision, await draft.read()], [[text], "另一窗口的新版", 5, text]);
  await draft.capture(text + "。", text);
  await draft.write(text + "。");
  assert.deepEqual(writes, [text, text + "。"]);
  assert.equal(remote.draft, text + "。");
});

test("CUI-29: a lost connection retains the original revision and a refusal is not replayed", async () => {
  const work = { ...assistantWorkFixture, work_id: "work-1", draft: "已存", draft_revision: 4 };
  const remote = { ...work, draft: "另一窗口", draft_revision: 5 };
  const lost = Object.assign(new Error("lost"), { code: UI_HOST_CLIENT_CODES.outcomeUnknown, status: 0 });
  const denied = Object.assign(new Error("denied"), { code: "actions.forbidden", status: 403 });
  const writes: (number | undefined)[] = [];
  const drafts = assistantModule("drafts", { crypto, navigator: { onLine: true }, t: { text: String } }).createDrafts({
    input: new EventTarget(), session: { works: [work], signal: new AbortController().signal },
    workAddress: String, host: { translate: String },
    api: async (_path: string, _method: string, body: { draft: string; expected_draft_revision?: number }) => {
      writes.push(body.expected_draft_revision);
      if (writes.length === 1) { Object.assign(work, remote); throw lost; }
      if (writes.length === 2) {
        const saved = body.expected_draft_revision === undefined || body.expected_draft_revision === remote.draft_revision;
        if (saved) remote.draft = body.draft;
        return { work: { ...remote }, saved };
      }
      throw denied;
    },
  });
  const draft = drafts.draftFor(work.work_id);
  drafts.worksArrived();
  await assert.rejects(draft.write("未存"), /lost/);
  await assert.rejects(draft.retryWrite(), /draft-unconfirmed/);
  await draft.retryWrite();
  assert.deepEqual(writes, [undefined, 4]);
  assert.equal(remote.draft, "另一窗口");
  await assert.rejects(draft.write("新的编辑"), /denied/);
  Object.assign(work, { draft: "别处保存的新版", draft_revision: 6 });
  assert.equal(await draft.read(), "新的编辑", "a later list refresh cannot displace this window's refused text");
  await draft.retryWrite();
  assert.equal(writes.length, 3);
});

for (const earlier of ["save", "clear", "interrupted"] as const) test(`CUI-29: a pending save keeps the correct base when an earlier ${earlier} settles`, async () => {
  const work = { ...assistantWorkFixture, work_id: "work-1", draft: "开始", draft_revision: 4 };
  const remote = { ...work }, release = Promise.withResolvers<void>();
  const lost = Object.assign(new Error("lost"), { code: UI_HOST_CLIENT_CODES.outcomeUnknown, status: 0 });
  const attempts: (number | undefined)[] = [];
  const drafts = assistantModule("drafts", { crypto, navigator: { onLine: true }, t: { text: String } }).createDrafts({
    input: new EventTarget(), session: { works: [work], signal: new AbortController().signal },
    workAddress: String, host: { translate: String },
    api: async (_path: string, _method: string, body: { draft: string; expected_draft_revision?: number }) => {
      if (body.draft === "前一稿") {
        await release.promise;
        if (earlier === "interrupted") throw lost;
      } else {
        attempts.push(body.expected_draft_revision);
        if (attempts.length === 1 && earlier !== "interrupted") { await release.promise; throw lost; }
      }
      const saved = body.expected_draft_revision === undefined || body.expected_draft_revision === remote.draft_revision;
      if (saved) { remote.draft = body.draft; remote.draft_revision++; }
      return { work: { ...remote }, saved };
    },
  });
  const draft = drafts.draftFor(work.work_id);
  drafts.worksArrived();
  const first = earlier === "clear" ? undefined : draft.write("前一稿");
  const next = draft.write("最后一稿");
  if (earlier === "clear") { remote.draft = ""; draft.cleared(++remote.draft_revision); }
  if (earlier === "interrupted") { remote.draft = "另一窗口"; remote.draft_revision++; }
  release.resolve();
  if (earlier === "interrupted") {
    await Promise.all([assert.rejects(first, /lost/), assert.rejects(next, /draft-unconfirmed/)]);
    await draft.retryWrite();
    assert.deepEqual(attempts, [4]);
    assert.deepEqual([remote.draft, remote.draft_revision], ["另一窗口", 5]);
  } else {
    await first;
    await assert.rejects(next, /lost/);
    await draft.retryWrite();
    assert.deepEqual(attempts, [undefined, 5]);
    assert.deepEqual([remote.draft, remote.draft_revision], ["最后一稿", 6]);
  }
});

test("CUI-29: only a confirmed clear unblocks a protected edit after an early reconnect", async () => {
  const work = { ...assistantWorkFixture, work_id: "work-1", draft: "刚发出", draft_revision: 4 };
  const remote = { ...work, draft: "", draft_revision: 5 };
  const navigator = { onLine: false }, attempts: number[] = [];
  const drafts = assistantModule("drafts", { crypto, navigator, t: { text: String } }).createDrafts({
    input: new EventTarget(), session: { works: [work], signal: new AbortController().signal },
    workAddress: String, host: { translate: String },
    api: async (_path: string, _method: string, body: { draft: string; expected_draft_revision: number }) => {
      attempts.push(body.expected_draft_revision);
      if (!navigator.onLine) throw new Error("offline");
      const saved = remote.draft_revision === body.expected_draft_revision;
      if (saved) { remote.draft = body.draft; remote.draft_revision++; }
      return { work: { ...remote }, saved };
    },
  });
  const draft = drafts.draftFor(work.work_id);
  drafts.worksArrived();
  await assert.rejects(draft.write("下一段"), /offline/);
  navigator.onLine = true;
  await assert.rejects(draft.retryWrite(), /draft-unconfirmed/);
  await draft.retryWrite();
  assert.deepEqual(attempts, [4, 4]);
  draft.cleared(5);
  await draft.retryWrite();
  assert.deepEqual(attempts, [4, 4, 5]);
  assert.deepEqual([remote.draft, remote.draft_revision], ["下一段", 6]);
});

test("CUI-29: a draft whose receipt was lost is acknowledged once, and a later edit retires the interrupted save", async () => {
  const navigator = { onLine: true }, work = { ...assistantWorkFixture, work_id: "work-1", draft: "", draft_revision: 4 };
  const input = Object.assign(new EventTarget(), { value: "" }), writes: string[] = [];
  const received = "先核对 **北门**\n  再点样书";
  const drafts = assistantModule("drafts", { crypto, navigator }).createDrafts({
    input, session: { works: [work], signal: new AbortController().signal }, getDraft: () => draft,
    workAddress: String, host: { translate: String },
    api: async (_path: string, _method: string, body: { draft: string; expected_draft_revision?: number }) => {
      writes.push(body.draft);
      if (writes.length === 1) { navigator.onLine = false; throw new Error("receipt lost"); }
      if (!navigator.onLine) throw new Error("offline");
      assert.equal(body.expected_draft_revision, 4);
      return { work: { ...work, draft_revision: 5, draft: received }, saved: false };
    },
  });
  const draft = drafts.draftFor(work.work_id);
  drafts.worksArrived();
  await assert.rejects(draft.write(received), /receipt lost/);
  navigator.onLine = true;
  await draft.retryWrite();
  assert.equal(work.draft_revision, 5);
  assert.equal(await draft.read(), received);
  assert.equal(await draft.prepare(received), 4, "an equal draft is safe to read but cannot be claimed by Send");
  await draft.retryWrite();
  navigator.onLine = false;
  await assert.rejects(draft.write("没写完"), /offline/);
  input.value = "新的文字，尚未到保存时间";
  input.dispatchEvent(new Event("input"));
  navigator.onLine = true;
  await draft.retryWrite();
  assert.deepEqual(writes, [received, received, "没写完"]);
});

test("CUI-29: reconnecting before the edit timer fires protects a change, a deletion and an explicit send", async () => {
  const navigator = { onLine: false }, work = { ...assistantWorkFixture, work_id: "work-1", draft: "原来的文字", draft_revision: 4 };
  const input = Object.assign(new EventTarget(), { value: "" });
  const remote = { ...work, draft: "另一窗口已保存", draft_revision: 5 };
  const drafts = assistantModule("drafts", { crypto, navigator, t: { text: String } }).createDrafts({
    input, session: { works: [work], signal: new AbortController().signal }, getDraft: () => draft,
    workAddress: String, host: { translate: String },
    api: async (_path: string, _method: string, body: { draft: string; expected_draft_revision?: number }) => {
      if (!navigator.onLine) throw new Error("offline");
      const saved = body.expected_draft_revision === undefined || remote.draft_revision === body.expected_draft_revision;
      if (saved) {
        remote.draft = body.draft; remote.draft_revision++;
      }
      return { work: { ...remote }, saved };
    },
  });
  const draft = drafts.draftFor(work.work_id);
  drafts.worksArrived();
  for (const text of ["原来的文字，加一个字", ""]) {
    navigator.onLine = false;
    input.value = text; input.dispatchEvent(new Event("input"));
    navigator.onLine = true;
    await draft.retryWrite();
    await assert.rejects(draft.write(text), /draft-unconfirmed/);
    if (text) assert.equal(await draft.prepare(text), 4);
    assert.equal(remote.draft, "另一窗口已保存");
    assert.equal(remote.draft_revision, 5);
  }
});

test("CUI-29: the last offline edit queued behind a slow acknowledgement uses that window's confirmed revision", async () => {
  const navigator = { onLine: true }, work = { ...assistantWorkFixture, work_id: "work-1", draft: "", draft_revision: 1 };
  const ack = Promise.withResolvers<void>(), remote = { ...work };
  const drafts = assistantModule("drafts", { crypto, navigator, t: { text: String } }).createDrafts({
    input: new EventTarget(), session: { works: [work], signal: new AbortController().signal },
    workAddress: String, host: { translate: String },
    api: async (_path: string, _method: string, body: { draft: string; expected_draft_revision?: number }) => {
      if (!navigator.onLine) throw new Error("offline");
      const saved = body.expected_draft_revision === undefined || remote.draft_revision === body.expected_draft_revision;
      if (saved) {
        remote.draft = body.draft; remote.draft_revision++;
      }
      await ack.promise;
      return { work: { ...remote }, saved };
    },
  });
  const draft = drafts.draftFor(work.work_id);
  drafts.worksArrived();
  const first = draft.write("慢回执");
  navigator.onLine = false;
  const mid = assert.rejects(draft.write("第二版"), /offline/), final = assert.rejects(draft.write("第三版"), /offline/);
  ack.resolve();
  await Promise.all([first, mid, final]);
  navigator.onLine = true;
  await draft.retryWrite();
  assert.deepEqual([remote.draft, remote.draft_revision], ["第三版", 3]);
});

for (const elsewhere of [false, true]) test(`CUI-29: project Send advances the next edit only for its own clear (cleared elsewhere: ${elsewhere})`, async () => {
  const navigator = { onLine: false }, work = { ...assistantWorkFixture, work_id: "work-1", draft: "发给项目", draft_revision: 7 };
  const remote = { ...work }, next = "留在事项里";
  const drafts = assistantModule("drafts", { crypto, navigator, t: { text: String } }).createDrafts({
    input: new EventTarget(), session: { works: [work], signal: new AbortController().signal },
    workAddress: String, host: { translate: String },
    api: async (_path: string, _method: string, body: { draft: string; expected_draft_revision: number }) => {
      if (!navigator.onLine) throw new Error("offline");
      const saved = body.expected_draft_revision === remote.draft_revision;
      if (saved) { remote.draft = body.draft; remote.draft_revision++; }
      return { work: { ...remote }, saved };
    },
  });
  const draft = drafts.draftFor(work.work_id);
  drafts.worksArrived();
  await assert.rejects(draft.write(next), /offline/);
  if (elsewhere) { remote.draft = ""; remote.draft_revision++; }
  navigator.onLine = true;
  await draft.settle(7);
  if (elsewhere) await assert.rejects(draft.retryWrite(), /draft-unconfirmed/);
  else await draft.retryWrite();
  assert.deepEqual([remote.draft, remote.draft_revision], elsewhere ? ["", 8] : [next, 9]);
});

test("messages displaced from a new conversation's draft stay whole beside it, and move with it to the work it becomes", async () => {
  const kept = new Map<string, string>(), input = Object.assign(new EventTarget(), { value: "" });
  const store = { get: (key: string) => kept.get(key) ?? null, set: (key: string, value: string | null) => { if (value === null) kept.delete(key); else kept.set(key, value); } };
  const works: AssistantWork[] = [];
  const posted: Array<{ keep?: { id: string; text: string }; drop?: string }> = [];
  const work = { ...assistantWorkFixture, work_id: "work-1", draft: "" };
  const open = () => {
    let here: unknown;
    const drafts = assistantModule("drafts", { crypto }).createDrafts({
      windows: { id: crypto.randomUUID(), tab: "this tab", others: async () => new Set() }, newDraftKey: () => "new-draft", store, session: { works, signal: new AbortController().signal }, input, getDraft: () => here,
      host: { translate: String }, workAddress: String,
      api: async (_path: string, _method: string, body: { draft?: string; held?: typeof posted[number] }) => {
        if (body.held) posted.push(body.held);
        return { work };
      },
    });
    drafts.worksArrived();
    return { drafts, mount: (id: string | null) => here = drafts.draftFor(id) };
  };
  const refused = { id: "send-1", text: "  第一段\n\n原样 " }, older = { id: "send-0", text: "更早的一条" };
  let { drafts, mount } = open(), draft = mount(null) as ReturnType<typeof drafts.draftFor>;
  await draft.write("接着写的");
  await draft.held.keep(older); await draft.held.keep(refused); await draft.held.keep(refused);
  await draft.write("接着写的，改过");
  ({ drafts, mount } = open()); draft = mount(null);
  assert.equal(await draft.read(), "接着写的，改过");
  assert.deepEqual(structuredClone(await draft.held.read()), [older, refused], "a new page finds both, exactly as written and once each");
  await draft.held.drop(older.id);
  await draft.sent();
  assert.equal(await draft.read(), "");
  assert.deepEqual(structuredClone(await draft.held.read()), [refused], "sending the draft keeps what was held beside it");

  works.push(work as AssistantWork); input.value = "";
  drafts.promote("work-1", undefined, assert.fail);
  await draft.held.drop(refused.id);
  assert.deepEqual(structuredClone(posted), [{ keep: refused }, { drop: refused.id }], "the work keeps it before the answer lets it go");
  assert.equal(kept.size, 0, "the next new conversation starts empty");
});

for (const unread of ["", "were still being read", "could not be read"]) test(`words written while a first message was under way follow it from a team space's draft${unread && `, though they ${unread} when it arrived`}`, async () => {
  const stored = new Map<string, string>(), input = Object.assign(new EventTarget(), { value: "" }), works: AssistantWork[] = [];
  const work = { ...assistantWorkFixture, work_id: "work-1", draft: "" }, saved: string[] = [], held: unknown[] = [];
  let here: unknown, slow: Promise<void> | undefined;
  const drafts = assistantModule("drafts", { crypto }).createDrafts({
    windows: { id: "this one", tab: "this tab", others: async () => new Set() }, newDraftKey: () => "new-draft", store: {}, session: { works, signal: new AbortController().signal }, input, getDraft: () => here,
    host: { translate: String, teamComposerDrafts: true, route: String }, workAddress: String,
    api: async (_path: string, _method: string, body: { key?: string; value?: string | null; expected?: string | null; draft?: string; held?: unknown }) => {
      if (!body.key) {
        if (body.held) held.push(body.held); else saved.push(body.draft!);
        return { work: { ...work, draft: body.draft ?? "" } };
      }
      const now = stored.get(body.key) ?? null;
      if (body.value === undefined) { const answer = slow; slow = undefined; await answer; return { value: now }; }
      const swapped = body.expected === undefined || body.expected === now;
      if (swapped) { if (body.value === null) stored.delete(body.key); else stored.set(body.key, body.value); }
      return { value: swapped ? body.value : now, swapped };
    },
  });
  drafts.worksArrived();
  const draft = here = drafts.draftFor(null);
  await draft.held.keep({ id: "send-1", text: "first words" });
  input.value = "later words"; await draft.write("later words");
  drafts.noteLeft(); here = drafts.draftFor("discussion"); input.value = "";
  if (unread) {
    // Back at the assistant: the box is empty until its words are in.
    here = draft; const arrives = Promise.withResolvers<void>(); slow = arrives.promise;
    const reading = draft.read();
    if (unread === "could not be read") { arrives.reject(new Error("offline")); await assert.rejects(reading, { message: "offline" }); }
    else queueMicrotask(() => arrives.resolve());
  }
  works.push(work as AssistantWork);
  drafts.promote("work-1", "send-1", assert.fail);
  assert.equal(await draft.read(), "later words");
  await draft.held.read();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(saved, ["later words"], "saved once, in the conversation they belong to");
  assert.deepEqual(held, [], "what was delivered does not wait there");
  assert.deepEqual([...stored], [], "the next new conversation starts empty");
});

for (const kept of ["on this machine", "in a team space"] as const) {
  /** One browser window: its own memory over the draft every window shares, and the conversation its first message founds. */
  const windows = () => {
    const stored = new Map<string, string>(), opened = new Set<string>();
    const place = { offline: false, slow: undefined as Promise<void> | undefined, reading: undefined as Promise<void> | undefined, close(name: string) { opened.delete(name); }, open(name: string, listed = true) {
      opened.add(name);
      const input = Object.assign(new EventTarget(), { value: "" }), works: AssistantWork[] = [], saved: string[] = [], held: Array<{ keep?: { id: string }; drop?: string }> = [];
      const work = { ...assistantWorkFixture, work_id: "work-" + name, draft: "" };
      let here: unknown;
      const drafts = assistantModule("drafts", { crypto }).createDrafts({
        windows: { id: name, tab: name.split(",")[0], others: async () => { await place.reading; return new Set([...opened].filter(one => one !== name)); } },
        newDraftKey: () => "new-draft", session: { works, signal: new AbortController().signal }, input, getDraft: () => here, workAddress: String,
        store: { get: (key: string) => stored.get(key) ?? null, set: (key: string, value: string | null) => { if (place.offline) return; if (value === null) stored.delete(key); else stored.set(key, value); } },
        host: { translate: String, teamComposerDrafts: kept === "in a team space", route: String },
        api: async (_path: string, _method: string, body: { key?: string; value?: string | null; expected?: string | null; draft?: string; held?: typeof held[number] }) => {
          if (!body.key) {
            await place.slow;
            if (body.held) held.push(body.held); else saved.push(body.draft!);
            return { work: { ...work, draft: body.draft ?? "" } };
          }
          if (place.offline) throw new Error("offline");
          const now = stored.get(body.key) ?? null;
          if (body.value === undefined) return { value: now };
          const swapped = body.expected === undefined || body.expected === now;
          if (swapped) { if (body.value === null) stored.delete(body.key); else stored.set(body.key, body.value); }
          return { value: swapped ? body.value : now, swapped };
        },
      });
      if (listed) drafts.worksArrived();
      const draft = here = drafts.draftFor(null);
      return { drafts, draft, input, saved, held,
        async type(text: string) { input.value = text; input.dispatchEvent(new Event("input")); await draft.write(text); },
        async submit(text: string) { await this.type(text); input.value = ""; return drafts.sending(draft) as () => void; },
        leave() { drafts.noteLeft(); here = drafts.draftFor("elsewhere"); input.value = ""; },
        async back() { here = draft; return input.value = await draft.read(); },
        async founded(submission: string, failed: (error: unknown) => void = error => { throw error; }) { works.push(work as AssistantWork); drafts.promote(work.work_id, submission, failed); await draft.held.read(); await new Promise<void>(resolve => setImmediate(resolve)); },
      };
    } };
    return place;
  };

  for (const later of ["", "later words"]) test(`another window's new draft ${kept} stays its own while a first message is under way${later && ", and so do the words written after it"}`, async () => {
    const place = windows();
    const a = place.open("a"), b = place.open("b");
    await a.submit("first words");
    assert.equal(await a.draft.read(), "", "what was sent is not waiting to be written");
    await a.type("a word taken back");
    a.leave(); await a.back(); await a.type("");
    assert.equal(await a.draft.read(), "", "nor is a word taken back");
    if (later) await a.type(later);
    await b.type("B words");
    a.leave();
    // Coming back asks nothing of the shared draft, so one that cannot be read leaves no empty box over words that are there.
    place.offline = true;
    assert.equal(await a.back(), later);
    place.offline = false;
    await a.founded("send-a");
    assert.equal(await a.draft.read(), later);
    assert.deepEqual(a.saved, later ? [later] : []);
    place.close("b");
    assert.equal(await place.open("b, loaded again").draft.read(), "B words");
  });

  test(`a first message that founded no conversation takes only itself out of the draft ${kept}`, async () => {
    const place = windows();
    const a = place.open("a"), b = place.open("b"), answered = await a.submit("first words");
    await b.type("B words");
    a.leave(); await a.back();
    answered();
    await a.draft.sent();
    assert.equal(await a.draft.read(), "", "the other window is still writing those");
    place.close("b");
    assert.equal(await a.draft.read(), "B words", "it has closed: they wait here now");
  });

  test(`words written while a refused first message was under way stay in the box, whatever another window writes ${kept}`, async () => {
    const place = windows(), a = place.open("a"), b = place.open("b"), answered = await a.submit("first words");
    await a.type("later words");
    a.leave();
    await b.type("B words");
    answered();
    for (const _ of ["the first return", "the next"]) { assert.equal(await a.back(), "later words"); a.leave(); }
  });

  test(`windows that write a new conversation at the same time keep a draft each ${kept}`, async () => {
    const place = windows(), a = place.open("a"), b = place.open("b");
    await a.type("A words"); await b.type("B words"); await a.type("A words, more");
    a.leave(); b.leave();
    assert.deepEqual([await a.back(), await b.back()], ["A words, more", "B words"]);
    await b.type("");
    place.close("a");
    const again = place.open("a, loaded again");
    assert.equal(await again.back(), "A words, more", "emptying one box leaves the other draft");
    // A window opened beside it shows that draft, and writes its own.
    const c = place.open("c");
    assert.equal(await c.back(), "A words, more");
    await c.type("C words");
    assert.deepEqual([await again.draft.read(), await c.draft.read()], ["A words, more", "C words"]);
    // Loaded again after the other one closed too, it comes back to its own.
    place.close("a, loaded again"); place.close("c");
    assert.equal(await place.open("a, loaded once more").draft.read(), "A words, more"); place.close("a, loaded once more");
    // Both closed: the last draft is in the box, the other one is offered beside it. Neither is lost.
    const last = place.open("last"), [held, text] = await Promise.all([last.draft.held.read(), last.back()]);
    assert.deepEqual(structuredClone(await last.draft.held.read()), structuredClone(held), "what went into the box is not offered beside it");
    assert.deepEqual([structuredClone(held).map((one: { text: string }) => one.text), text], [["A words, more"], "C words"]);
  });

  test(`what closed windows left ${kept} is in the box or offered, never both, and stays for the next new conversation`, async () => {
    const place = windows();
    for (const name of ["one", "two"]) { await place.open(name).type(name + " left this"); place.close(name); }
    const a = place.open("a"), offered = structuredClone(await a.draft.held.read()) as Array<{ id: string; text: string }>;
    assert.deepEqual([offered.map(one => one.text), await a.back()], [["one left this"], "two left this"]);
    const b = place.open("b");
    await b.type("one left this, and b went on");
    // Emptied, the box does not fill up with what is offered beside it already.
    await a.type(""); a.leave();
    assert.equal(await a.back(), "");
    await a.submit("first words"); await a.founded("send-a");
    assert.deepEqual(a.held, [], "nor does it go along into a conversation it was not written for");
    // Taken back there, it is no longer left here.
    await a.draft.held.drop(offered[0]!.id);
    assert.deepEqual(structuredClone(await place.open("c").draft.held.read()), []);
    b.leave();
    assert.equal(await b.back(), "one left this, and b went on");
  });

  test(`words written while the draft ${kept} is still being read take nothing out of it`, async () => {
    const place = windows();
    await place.open("closed").type("left behind"); place.close("closed");
    const a = place.open("a"), arrives = Promise.withResolvers<void>(); place.reading = arrives.promise;
    const reading = a.draft.read(), typed = a.type("new words");
    arrives.resolve(); await reading; await typed;
    assert.equal(await a.draft.read(), "new words");
    place.close("a");
    const next = place.open("next"), [held, text] = await Promise.all([next.draft.held.read(), next.draft.read()]);
    assert.deepEqual([structuredClone(held).map((one: { text: string }) => one.text), text], [["left behind"], "new words"]);
  });

  test(`coming back twice while the draft ${kept} is still being read ends with the words written in between`, async () => {
    const place = windows();
    await place.open("closed").type("left behind"); place.close("closed");
    const a = place.open("a"), arrives = Promise.withResolvers<void>(); place.reading = arrives.promise;
    const first = a.draft.read(), typed = a.type("my words");
    a.leave(); const second = a.back();
    arrives.resolve(); await first; await typed;
    assert.equal(await second, "my words");
    await a.type("my words, more"); place.close("a");
    assert.equal(await place.open("a, loaded again").draft.read(), "my words, more");
  });

  test(`two windows that open together on one draft ${kept} end with a draft each`, async () => {
    const place = windows();
    await place.open("closed").type("left behind"); place.close("closed");
    const a = place.open("a"), b = place.open("b");
    // In a, the first-task suggestion asks for the same draft as the input that is opening.
    assert.deepEqual(await Promise.all([a.back(), a.draft.read(), b.back()]), ["left behind", "left behind", "left behind"]);
    await b.type("b went on");
    place.close("a"); place.close("b");
    assert.deepEqual([await place.open("a, loaded again").draft.read(), await place.open("b, loaded again").draft.read()], ["left behind", "b went on"]);
  });

  test(`words that could not be saved ${kept} are said to be so, stay in the box and are saved by the next try`, async () => {
    const place = windows(), a = place.open("a"), unsaved = kept === "in a team space" ? { message: "offline" } : { text_key: "workbench.assistant.draft-save-failed" };
    await a.type("first words"); a.input.value = ""; const answered = a.drafts.sending(a.draft);
    place.offline = true;
    await assert.rejects(a.type("later words"), unsaved);
    await assert.rejects(a.draft.write("later words"), unsaved, "the same words are still not saved");
    a.leave(); answered();
    assert.equal(await a.back(), "later words");
    place.offline = false;
    await a.draft.write("later words");
    place.close("a");
    const again = place.open("again");
    assert.equal(await again.draft.read(), "later words");
    // Sent as it is in the box: the older version that was saved goes with it.
    place.offline = true;
    await assert.rejects(again.type("later words, more"), unsaved);
    place.offline = false;
    await again.draft.sent();
    assert.equal(await place.open("last").draft.read(), "");
  });

  test(`a new conversation opened right after a delivery does not show the words that just left ${kept}`, async () => {
    // The list of conversations has not come in: what just left does not wait for it.
    const place = windows(), a = place.open("a", false);
    await a.submit("first words"); await a.type("later words");
    await a.draft.held.keep({ id: "send-0", text: "未送达的一条" });
    const saving = Promise.withResolvers<void>(); place.slow = saving.promise;
    void a.founded("send-a"); const next = a.drafts.draftFor(null);
    const read = Promise.all([next.read(), next.held.read()]);
    saving.resolve();
    assert.deepEqual(structuredClone(await read), ["", []]);
    assert.deepEqual(a.saved, ["later words"]);
  });

  test(`words written in the next new conversation stay while the one before is still leaving the draft ${kept}`, async () => {
    const place = windows(), a = place.open("a");
    await a.submit("first words"); await a.type("later words");
    const saving = Promise.withResolvers<void>(); place.slow = saving.promise;
    const founded = a.founded("send-a"), next = a.drafts.draftFor(null);
    await next.write("next words");
    saving.resolve(); await founded;
    assert.equal(await next.read(), "next words");
    place.close("a");
    const again = place.open("a, loaded again"), [held, text] = await Promise.all([again.draft.held.read(), again.draft.read()]);
    assert.deepEqual([structuredClone(held), text], [[], "next words"], "and only they are left");
  });

  test(`words that could not follow into their conversation stay ${kept} behind those written since`, async () => {
    const place = windows(), a = place.open("a");
    await a.submit("first words"); await a.type("later words");
    const saving = Promise.withResolvers<void>(); place.slow = saving.promise;
    const failures: unknown[] = [], founded = a.founded("send-a", error => failures.push(error)), next = a.drafts.draftFor(null);
    await next.write("next words");
    saving.reject(new Error("offline")); await founded.catch(() => undefined);
    assert.equal(await next.read(), "next words");
    assert.equal(failures.length, 1);
    await next.write("next words, more");
    assert.equal(await next.read(), "next words, more");
    await next.sent();
    assert.equal(await next.read(), "later words", "once those are sent, the others are in the box");
  });

  test(`a new conversation takes along the held messages its window has, not one another window is still sending, ${kept}`, async () => {
    const place = windows();
    const older = { id: "send-0", text: "未送达的一条" };
    await place.open("earlier").draft.held.keep(older); place.close("earlier");
    const a = place.open("a"), b = place.open("b");
    await a.draft.held.read();
    await b.draft.held.keep({ id: "send-b", text: "B first" });
    await a.draft.held.keep({ id: "send-a", text: "A first" });
    await a.founded("send-a");
    assert.deepEqual(structuredClone(a.held), [{ keep: older }]);
    assert.deepEqual(structuredClone(await b.draft.held.read()), [{ id: "send-b", text: "B first" }], "it still waits where its window looks for it");
    assert.deepEqual(structuredClone(await a.drafts.draftFor(null).held.read()), [], "nor is it offered in the next new conversation here");
    await b.founded("send-b");
    assert.deepEqual(b.held, [], "delivered, it waits nowhere");
    assert.deepEqual(structuredClone(await place.open("later").draft.held.read()), []);
  });
}

test("in a team space a draft keeps what the person typed over, also when a closed window left it and it is put back from beside the box", async () => {
  let stored: string | null = null;
  const open = (id: string, others: string[] = []) => {
    const input = Object.assign(new EventTarget(), { value: "" });
    return assistantModule("drafts", { crypto }).createDrafts({
      windows: { id, tab: id, others: async () => new Set(others) }, newDraftKey: () => "new-drafts", store: {}, session: { works: [], signal: new AbortController().signal }, input, getDraft: () => null,
      host: { translate: String, teamComposerDrafts: true, route: String }, workAddress: String,
      api: async (_path: string, _method: string, body: { value?: string | null; expected?: string | null }) => {
        if (body.value === undefined) return { value: stored };
        const swapped = body.expected === stored;
        if (swapped) stored = body.value;
        return { swapped };
      },
    }).draftFor(null);
  };
  const entries = () => (JSON.parse(stored ?? "[]") as Array<{ text: string; base?: string }>).map(({ text, base }) => [text, base]);
  const one = open("one");
  await one.write("Team text: "); assert.deepEqual(entries(), [["Team text: ", undefined]], "nobody typed this");
  await one.capture("Team text: mine", "Team text: "); await one.capture("Team text: mine too", "Team text: mine");
  const again = open("one again"); await again.read(); await again.capture("Team text: mine too!", "Team text: mine too");
  assert.deepEqual(entries(), [["Team text: mine too!", "Team text: "]]);
  await open("two", ["one again"]).capture("all mine", "");
  const last = open("last"), [held] = await Promise.all([last.held.read(), last.read()]);
  await last.write(held[0].text); await last.held.drop(held[0].id);
  assert.deepEqual(entries(), [["Team text: mine too!", "Team text: "]]);
  await last.capture("Team text: mine too!!", "Team text: mine too!");
  assert.deepEqual(entries(), [["Team text: mine too!!", "Team text: "]], "also once the person goes on writing");
  // Sent, displaced by newer words, refused and put back: still typed over the same text.
  await last.capture("next", "");
  await last.held.keep({ id: "send-1", text: "Team text: mine too!!" });
  await last.capture("next words", "next");
  await last.write("Team text: mine too!!"); await last.held.drop("send-1");
  assert.deepEqual(entries(), [["Team text: mine too!!", "Team text: "]]);
});

test("P1-14: Edge Wheel handoff and molis:assistant-open with files or materials detach a bound page receiver cleanly", async () => {
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    body: new MiniElement("body"),
    documentElement: { dataset: {}, style: { setProperty: noop } },
    querySelector: () => null,
  });
  const win = Object.assign(new EventTarget(), {
    molisComposer: () => ({
      attach: (chosen: File[]) => attachedFiles.push(...chosen),
      files: () => [],
      materials: () => [],
      refresh: noop,
      setRunning: noop,
      destroy: noop,
    }),
    dispatchEvent: (event: Event) => doc.dispatchEvent(event),
  });
  const boundPage = { key: "coding:tab1", placeholder: "Ask Coding", options: { kind: "ai", labels: { input: "Coding" } }, itemTabId: () => "tab1", bind: noop };
  let activeReceiver: typeof boundPage | null = boundPage;
  const attachedFiles: File[] = [];
  const toasts: string[] = [];
  const requests: string[] = [];
  let panelOpen = false;
  const session = { signal: new AbortController().signal, works: [], curId: null, project: null };
  const editorState: { boundPage: typeof boundPage | null; declined: typeof boundPage | null; sending: number; mountedEditor: string | null; draftRestoredMount: string | null } = {
    boundPage: null, declined: null, sending: 0, mountedEditor: null, draftRestoredMount: null,
  };
  const tray = { files: [] as Array<{ title?: string; text?: string }>, materialRevision: 0, sel: null };
  const globals: Record<string, unknown> = {
    URL, Response, File, CustomEvent, document: doc, window: win, navigator: { platform: "Mac" },
    crypto, TextEncoder, innerWidth: 1000, innerHeight: 700, console: { warn: noop },
    location: { href: "http://127.0.0.1:4173/", origin: "http://127.0.0.1:4173" },
    t,
    molisBarReceivers: { front: () => activeReceiver },
    molisWorkNativeDesktop: true,
    molisWorkRequest: Object.assign(async (path: string, init?: { body?: { text?: string } }) => {
      const route = path.replace("/api/platform/shelf/", "");
      requests.push(route + (init?.body?.text ? "=" + init.body.text : ""));
      if (!route) return { materials: [{ item_id: "f1", name: "spec.txt", words: true }], results: [] };
      if (route === "items/f1/file") return new Response("file-bytes", { headers: { "content-type": "text/plain", "content-disposition": "inline; filename*=UTF-8''spec.txt" } });
      return {};
    }, { text: (error: Error) => error.message, toast: (_target: unknown, _error: unknown, said: string) => toasts.push(said) }),
    __TAURI__: { core: { invoke: async () => ({}) }, window: { getCurrentWindow: () => ({ isFullscreen: async () => false, onResized: async () => noop }) } },
  };
  const composer = assistantModule("composer", globals).createComposer({
    api: async () => ({}), permissions: { needsPermission: () => false, requirement: () => "" },
    switchTo: async () => {}, scopeLabel: () => "", info: { paintSum: noop }, targeting: { nextScope: "personal", },
    choices: { selectedPartition: () => "personal" },
    newDraftKey: () => "new-draft", heading: { drawHead: noop, eventOf: () => null, startNew: async () => {} },
    paintAim: noop, drafts: { draftFor: () => ({ read: async () => "", write: async () => {} }), draftAdapters: new Map(), noteLeft: noop, going: new Map(), later: new Map(), sending: () => noop },
    catalog: { commands: () => [] }, control: async () => {}, closeSendTo: noop, isLive: () => false, paintItemPill: noop,
    sender: { checkingReceipt: () => false, previousReceipt: () => undefined, sendContext: () => "", post: async () => ({ consumed: true }) },
    starters: { setWords: noop }, showError: noop, host: { showToast: (text: string) => toasts.push(text) },
    readText: t.text, getWork: () => null, reload: async () => {}, poll: noop, session, editorState,
    compose: new MiniElement("div"), workNav: null, setWorks: noop, worksToggle: null,
    materials: { paintMats: noop, bindDraft: noop, pageToAdd: () => null, pageObject: () => null, includedSelection: () => null, sendMaterials: () => [], hasPicks: () => false, visible: () => false },
    attention: { pop: null, close: noop, trigger: null }, layout: { spacious: () => true, setSide: noop }, sideToggle: null,
    panel: null, display: {}, island: new MiniElement("div"), setPanel: (open: boolean) => { panelOpen = open; },
    input: Object.assign(new MiniElement("textarea"), { value: "", readOnly: false, placeholder: "" }),
  });
  assistantModule("page-messages", globals).createPageMessages({
    threadReply: { tidyThread: () => null }, display: {}, editorState, getWork: () => null,
    readText: t.text, host: { showToast: (text: string) => toasts.push(text) }, targeting: {}, paintAim: noop, composer,
    listing: { loadWorks: async () => {}, problem: () => null }, switchTo: async () => {}, heading: { startNew: async () => {} },
    setPanel: (open: boolean) => { panelOpen = open; }, info: { detailsPane: null, paintSum: noop },
    input: Object.assign(new MiniElement("textarea"), { value: "", focus: noop }),
    tray, materials: { paintMats: noop }, reload: async () => {}, refresh: async () => {}, poll: noop, api: async () => ({}),
    session, adoptView: () => true, showWorkError: noop,
  });

  // 1. Direct molis:assistant-open with files (even without ask: true) detaches the bound page and attaches the file.
  const rebindPage = () => {
    editorState.declined = null;
    panelOpen = false;
    composer.syncComposer();
    assert.equal(editorState.boundPage, boundPage, "page receiver must be bound before handoff");
  };
  rebindPage();
  const directFileEvent = new CustomEvent("molis:assistant-open", { cancelable: true, detail: { files: [new File(["a"], "direct.txt")] } });
  doc.dispatchEvent(directFileEvent);
  assert.equal(directFileEvent.defaultPrevented, true);
  assert.equal(editorState.boundPage, null, "boundPage must detach when files arrive for Assistant");
  assert.equal(attachedFiles.at(-1)?.name, "direct.txt");
  assert.deepEqual(toasts, []);

  // 2. Direct molis:assistant-open with materials (even without ask: true) detaches the bound page.
  rebindPage();
  const directMatEvent = new CustomEvent("molis:assistant-open", { cancelable: true, detail: { materials: [{ title: "Snippet", text: "from selection" }] } });
  doc.dispatchEvent(directMatEvent);
  assert.equal(directMatEvent.defaultPrevented, true);
  assert.equal(editorState.boundPage, null, "boundPage must detach when materials arrive for Assistant");
  assert.equal(tray.files.at(-1)?.text, "from selection");
  assert.deepEqual(toasts, []);

  // 3. Real Edge Wheel molisWorkTellAssistant (text & file) detaches the bound page without contradiction toasts or Shelf fallback.
  runInNewContext(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, globals);
  const tell = globals.molisWorkTellAssistant as (drop: unknown) => Promise<void>;

  rebindPage();
  await tell({ text: "drop from edge wheel" });
  assert.equal(editorState.boundPage, null, "text handoff detaches bound page receiver");
  assert.equal(panelOpen, true);
  assert.equal(tray.files.at(-1)?.text, "drop from edge wheel");
  assert.deepEqual(requests, [], "text taken by Assistant must not fall back onto Shelf");
  assert.deepEqual(toasts, []);

  rebindPage();
  await tell({ item_ids: ["f1"], transit: true });
  assert.equal(editorState.boundPage, null, "file handoff detaches bound page receiver");
  assert.equal(panelOpen, true);
  assert.equal(attachedFiles.at(-1)?.name, "spec.txt");
  assert.equal(requests.length, 3);
  assert.deepEqual(requests, ["", "items/f1/file", "items/f1/delete"], "transit file leaves Shelf once attached");
  assert.deepEqual(toasts, [], "no contradictory error toast on bound page handoff");
  activeReceiver = null;
});

test("P1-16: pageConnectionNeed calls area.unread() on watch fallback and c.act finally, not when settled to line", async () => {
  const tr = pageText("en");
  const flush = async () => {
    for (let i = 0; i < 6; i++) await new Promise<void>(resolve => setImmediate(resolve));
  };

  class StubNode {
    className = "";
    innerHTML = "";
    value = "";
    textContent = "";
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    listeners = new Map<string, Array<(event: unknown) => void>>();
    children: StubNode[] = [];
    parent: StubNode | null = null;
    constructor(readonly tag: string) {}
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    append(...nodes: StubNode[]) { for (const n of nodes) { n.parent = this; this.children.push(n); } }
    contains(other: unknown): boolean {
      for (let cur = other as StubNode | null; cur; cur = cur.parent) if (cur === this) return true;
      return false;
    }
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    dispatch(type: string, event: Record<string, unknown>) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    }
    closest(selector: string): StubNode | null {
      for (let cur: StubNode | null = this; cur; cur = cur.parent) {
        if (selector === "[data-framed-control]" && cur.dataset.framedControl) return cur;
      }
      return null;
    }
    querySelector(selector: string): StubNode | null {
      if (selector === ".connection-need-area__note") return noteNode;
      if (selector === "[data-connection-need-key]") return keyNode;
      return null;
    }
    focus() {}
  }

  const noteNode = new StubNode("p");
  const keyNode = new StubNode("input");
  const readers = new Set<{ frame(frame: { kind: string; topic?: string; seq: number }): void }>();
  const streams = new Map<string, unknown>();
  streams.set(JSON.stringify(["molis-work-events", undefined, "/api/events"]), {
    readers,
    rendered: new Set(),
    start: noop,
    stop: noop,
    catchUp: noop,
    reconnect: noop,
  });

  let hostHandler!: (body: Record<string, unknown>) => Promise<unknown>;
  let settingsHandler!: (path: string, init?: { body?: unknown; method?: string }) => Promise<unknown>;

  const molisWorkRequest = Object.assign(
    async (url: string, init?: { body?: Record<string, unknown>; method?: string }) => {
      if (url.startsWith("/api/settings/connectors/")) {
        return settingsHandler(url.slice("/api/settings/connectors/".length), init);
      }
      return hostHandler(init?.body ?? {});
    },
    { show: (node: StubNode, _err: unknown, fallback?: string) => { node.textContent = fallback ?? ""; } },
  );

  const checks = new Map<number, () => void>();
  let nextCheck = 0;
  const win = Object.assign(new EventTarget(), {
    molisShellStreams: streams,
    setTimeout(check: () => void) { checks.set(++nextCheck, check); return nextCheck; },
    open: () => ({ opener: null, closed: false, close: noop, location: { replace: noop } }),
  });

  const { pageConnectionNeed } = browserModule("plugin-frame/connection-need", {
    URL,
    DOMException,
    encodeURIComponent,
    document: { activeElement: null, querySelector: () => null },
    window: win,
    clearTimeout: (id: number) => checks.delete(id),
    molisWorkRequest,
    molisWorkOpenExternalUrl: async () => {},
    t: { text: tr },
  });

  const mountCard = () => {
    const surface = new StubNode("section");
    let mountFn: ((s: StubNode) => void) | null = null;
    let unreadCount = 0;
    let settled = true;
    const area = {
      surface: null as StubNode | null,
      shown: true,
      height: 200,
      layout() {
        if (!area.surface && mountFn) {
          area.surface = surface;
          mountFn(surface);
        }
      },
      redraw(html: string) { surface.innerHTML = html; },
      unread() { unreadCount++; settled = false; },
      gate() { return settled ? null : { reason: "moved" as const }; },
      close() { area.surface = null; },
    };
    const posted: unknown[] = [];
    const receive = pageConnectionNeed(
      { postMessage: (msg: unknown) => posted.push(msg) },
      { alive: true, visible: true, own: noop, listen: () => noop },
      { open(opts: { mount(s: StubNode): void }) { mountFn = opts.mount; return area; } },
      "page-1",
      (p: string) => p,
      tr,
      "Plugin",
      noop,
    );
    const press = (controlName: string) => {
      settled = true;
      const btn = new StubNode("button");
      btn.dataset.framedControl = controlName;
      surface.append(btn);
      surface.dispatch("click", { isTrusted: true, target: btn, preventDefault: noop });
    };
    return { surface, area, receive, press, unread: () => unreadCount, isSettled: () => settled };
  };

  // 1. OAuth watch fallback for cancelled / failed / expired each calls area.unread().
  for (const terminal of ["cancelled", "failed", "expired"] as const) {
    let authStatus: string = "pending";
    hostHandler = async body => {
      if (body.operation === "read") return { service_id: "slack", service_title: "Slack", connection: null };
      if (body.operation === "prepare") {
        return { service_id: "slack", service_title: "Slack", authorization: { authorization_id: "a-" + terminal, status: "pending", url: "", method: "oauth" } };
      }
      throw new Error("unexpected host op: " + String(body.operation));
    };
    settingsHandler = async path => {
      if (path.startsWith("connections?service_id=")) return { connections: [] };
      if (path === "methods/oauth/start") return { authorization_url: "https://slack.example/oauth" };
      if (path.startsWith("authorizations/")) return { status: authStatus };
      throw new Error("unexpected settings path: " + path);
    };
    const card = mountCard();
    card.receive({ type: "connection-need-open", id: 1, target: { kind: "slot", slot_id: "slack" } });
    await flush();
    card.receive({ type: "connection-need-layout", id: 1, box: { x: 0, y: 0, width: 400, height: 200 } });
    card.press("connect");
    await flush();
    assert.equal(card.surface.dataset.stage, "running");
    assert.equal(checks.size, 1, "a pending login has one scheduled check");
    const beforeFallback = card.unread();
    authStatus = terminal;
    for (const reader of [...readers]) reader.frame({ kind: "platform", topic: "connections", seq: 2 });
    await flush();
    assert.equal(card.surface.dataset.stage, "ask", `${terminal} returns stage to ask`);
    assert.equal(card.unread(), beforeFallback + 1, `${terminal} watch fallback calls area.unread()`);
    assert.equal(checks.size, 0, `${terminal} stops the scheduled check`);
    assert.equal(card.isSettled(), false, `${terminal} marks area unready`);
  }

  // 2. c.act finally calls area.unread() for stage="unsupported".
  {
    hostHandler = async body => {
      if (body.operation === "read") return { service_id: "slack", service_title: "Slack", connection: null };
      if (body.operation === "prepare") throw Object.assign(new Error("unsupported"), { code: "connector.setup.unsupported" });
      throw new Error("unexpected op");
    };
    settingsHandler = async () => ({ connections: [] });
    const card = mountCard();
    card.receive({ type: "connection-need-open", id: 2, target: { kind: "slot", slot_id: "slack" } });
    await flush();
    card.receive({ type: "connection-need-layout", id: 2, box: { x: 0, y: 0, width: 400, height: 200 } });
    const beforeUnsupported = card.unread();
    card.press("connect");
    await flush();
    assert.equal(card.surface.dataset.stage, "unsupported");
    assert.equal(card.unread(), beforeUnsupported + 1, "unsupported transition calls area.unread() in c.act finally");
  }

  // 3. c.act finally calls area.unread() for stage="other" (relogin connected a different account).
  {
    let authStatus = "pending";
    hostHandler = async body => {
      if (body.operation === "read") {
        return {
          service_id: "slack",
          service_title: "Slack",
          connection: { connection_id: "c1", label: "Old", auth_method: "oauth", state: "reauth_required" },
        };
      }
      if (body.operation === "prepare") {
        return {
          service_id: "slack",
          service_title: "Slack",
          authorization: { authorization_id: "a-relogin", status: "pending", url: "", method: "oauth" },
        };
      }
      throw new Error("unexpected op");
    };
    settingsHandler = async path => {
      if (path.startsWith("connections?service_id=")) {
        return { connections: [{ connection_id: "c2", account_label: "New", display_name: "New", state: "connected" }] };
      }
      if (path === "methods/oauth/start") return { authorization_url: "https://slack.example/relogin" };
      if (path.startsWith("authorizations/")) return { status: authStatus, connection_id: "c2" };
      throw new Error("unexpected settings path: " + path);
    };
    const card = mountCard();
    card.receive({ type: "connection-need-open", id: 3, target: { kind: "slot", slot_id: "slack" } });
    await flush();
    card.receive({ type: "connection-need-layout", id: 3, box: { x: 0, y: 0, width: 400, height: 200 } });
    card.press("relogin");
    await flush();
    const beforeOther = card.unread();
    authStatus = "connected";
    for (const reader of [...readers]) reader.frame({ kind: "platform", topic: "connections", seq: 3 });
    await flush();
    assert.equal(card.surface.dataset.stage, "other");
    assert.equal(card.unread(), beforeOther + 1, "stage=other transition calls area.unread() in c.act finally");
  }

  // 4. Settling into stage="line" does NOT call area.unread() in c.act finally.
  {
    hostHandler = async body => {
      if (body.operation === "read") {
        return {
          service_id: "slack",
          service_title: "Slack",
          disabled: true,
          connection: { connection_id: "c1", label: "Work", auth_method: "oauth", state: "disconnected" },
        };
      }
      if (body.operation === "enable") {
        return {
          service_id: "slack",
          service_title: "Slack",
          connection: { connection_id: "c1", label: "Work", auth_method: "oauth", state: "connected" },
        };
      }
      throw new Error("unexpected op");
    };
    settingsHandler = async () => ({ connections: [] });
    const card = mountCard();
    card.receive({ type: "connection-need-open", id: 4, target: { kind: "slot", slot_id: "slack" } });
    await flush();
    card.receive({ type: "connection-need-layout", id: 4, box: { x: 0, y: 0, width: 400, height: 200 } });
    const beforeEnable = card.unread();
    card.press("enable");
    await flush();
    assert.equal(card.surface.dataset.stage, "line");
    assert.equal(card.unread(), beforeEnable, "settled line stage does not re-arm area.unread()");
  }

  // S-104: only the outer document submits the version prepared for the card.
  {
    const account = { service_id: "files", service_title: "Files", connection: null };
    const sent: unknown[] = [];
    hostHandler = async body => {
      if (body.operation === "read") return account;
      if (body.operation === "prepare") return { ...account, authorization: { authorization_id: "a-key", method: "token", generation: "original" } };
      if (body.operation === "bind") return { ...account, connection: { connection_id: "c3", label: "Work", auth_method: "token", state: "connected" } };
      throw new Error("unexpected host operation");
    };
    settingsHandler = async (path, init) => {
      if (path.startsWith("connections?service_id=")) return { connections: [] };
      sent.push([path, init?.method ?? (init?.body ? "POST" : "GET"), structuredClone(init?.body)]);
      return { connection: { connection_id: "c3" } };
    };
    const card = mountCard();
    card.receive({ type: "connection-need-open", id: 5, target: { kind: "slot", slot_id: "files" } });
    await flush();
    card.receive({ type: "connection-need-layout", id: 5, box: { x: 0, y: 0, width: 400, height: 200 } });
    card.press("connect");
    await flush();
    assert.equal(card.surface.dataset.stage, "key");
    const token = "fixture-connection-key";
    keyNode.value = token;
    card.press("save");
    await flush();
    assert.deepEqual(sent, [["connections", "POST", { token, setup_id: "a-key", service_id: "files", generation: "original", display_name: "Files" }]]);
    assert.equal(card.surface.dataset.stage, "line");
  }
});

test("P1-17: afterPress and pressOver ignore non-primary buttons and <select>, release on contextmenu/dragstart/visibilitychange, and serialize standalone", async () => {
  const sdkCode = buildSync({
    entryPoints: [fileURLToPath(new URL("../packages/plugin-sdk/src/browser.ts", import.meta.url))],
    bundle: true, platform: "browser", format: "iife", globalName: "sdkBrowser", write: false,
  }).outputFiles[0]!.text;

  const makeHarness = (mode: "bundle" | "toString") => {
    class FakeNode {
      parentElement: FakeElement | null = null;
    }
    class FakeElement extends FakeNode {
      constructor(readonly tagName: string) { super(); }
      closest(selector: string): FakeElement | null {
        for (let cur: FakeElement | null = this; cur; cur = cur.parentElement) {
          if (cur.tagName.toLowerCase() === selector.toLowerCase()) return cur;
        }
        return null;
      }
    }
    const win = Object.assign(new EventTarget(), {
      setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    });
    const doc = new EventTarget();
    const globals: Record<string, unknown> = {
      window: win,
      document: doc,
      Node: FakeNode,
      Element: FakeElement,
      setTimeout,
      clearTimeout,
    };
    runInNewContext(sdkCode, globals);
    const exported = globals.sdkBrowser as {
      afterPress: (inside: (target: unknown) => boolean, signal?: AbortSignal, tapMs?: number) => (draw: () => void) => void;
      pressOver: (inside: (target: unknown) => boolean, signal?: AbortSignal) => () => Promise<void>;
    };
    let afterPressFn = exported.afterPress;
    if (mode === "toString") {
      // Verify standalone `.toString()` serialization used by INPUT_RECEIPTS_CLIENT_SCRIPT has zero outer references.
      const bareGlobals: Record<string, unknown> = {
        window: win, document: doc, Node: FakeNode, Element: FakeElement, setTimeout, clearTimeout,
      };
      afterPressFn = runInNewContext(`(${exported.afterPress.toString()})`, bareGlobals) as typeof exported.afterPress;
    }
    const button = new FakeElement("button");
    const select = new FakeElement("select");
    const option = new FakeElement("option");
    option.parentElement = select;
    const optionText = new FakeNode();
    optionText.parentElement = option;
    const pointerDown = (target: FakeNode, buttonCode?: number) => {
      const ev = new Event("pointerdown");
      Object.defineProperty(ev, "target", { value: target });
      Object.assign(ev, { pointerType: "mouse", ...(buttonCode !== undefined ? { button: buttonCode } : {}) });
      win.dispatchEvent(ev);
    };
    return { win, doc, button, select, option, optionText, pointerDown, afterPress: afterPressFn, pressOver: exported.pressOver };
  };

  for (const mode of ["bundle", "toString"] as const) {
    const h = makeHarness(mode);
    const ac = new AbortController();
    const settled = h.afterPress(() => true, ac.signal, 20);
    let draws = 0;

    // Non-primary buttons (right-click button: 2, middle-click button: 1) must not hold redraws.
    for (const code of [1, 2]) {
      h.pointerDown(h.button, code);
      settled(() => { draws++; });
      assert.equal(draws, code, `${mode}: pointerdown with button=${code} must not defer draws`);
    }

    // Native <select>, <option>, and text node inside <option> must not hold redraws.
    for (const target of [h.select, h.option, h.optionText]) {
      const before = draws;
      h.pointerDown(target, 0);
      settled(() => { draws++; });
      assert.equal(draws, before + 1, `${mode}: pointerdown on select/option must not defer draws`);
    }

    // Primary press on a regular button holds draws; contextmenu, dragstart, and document.visibilitychange each release it.
    for (const [label, release] of [
      ["contextmenu", () => h.win.dispatchEvent(new Event("contextmenu"))],
      ["dragstart", () => h.win.dispatchEvent(new Event("dragstart"))],
      ["visibilitychange", () => h.doc.dispatchEvent(new Event("visibilitychange"))],
    ] as const) {
      const before = draws;
      h.pointerDown(h.button, 0);
      settled(() => { draws++; });
      assert.equal(draws, before, `${mode}: primary button press holds draw before ${label}`);
      release();
      await new Promise<void>(resolve => setTimeout(resolve, 15));
      assert.equal(draws, before + 1, `${mode}: ${label} releases held draw`);
    }

    ac.abort();
  }

  // pressOver shares afterPress: resolves immediately on right-click / <select>, and releases on contextmenu.
  const h = makeHarness("bundle");
  const ac = new AbortController();
  const wait = h.pressOver(() => true, ac.signal);
  h.pointerDown(h.button, 2);
  await wait();
  h.pointerDown(h.select, 0);
  await wait();
  let resolved = false;
  h.pointerDown(h.button, 0);
  const pending = wait().then(() => { resolved = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(resolved, false, "pressOver waits while primary button is held");
  h.win.dispatchEvent(new Event("contextmenu"));
  await pending;
  assert.equal(resolved, true, "pressOver resolves on contextmenu");
  ac.abort();
});

test("P2-12: Matters rail and strip distinguish data-mt-back from data-mt-go, keeping focus across redraws and opening place on click", async () => {
  const nowView = {
    key: "k1",
    lead: "Now",
    why: "Waiting on review",
    title: "Draft launch brief",
    state: "now" as const,
    actions: "",
    canPutOff: true,
  };

  // 1. Rendered HTML uses data-mt-go on .mt-title and distinct data-mt-back on "back to this" when here=false.
  const [railHtml, stripHtml] = withPageText("en", [], () => [
    renderPathRail({ settled: [], now: nowView, next: [] }, false, "line"),
    renderPathStrip(nowView, false),
  ]);
  for (const [label, html] of [["rail", railHtml], ["strip", stripHtml]] as const) {
    assert.equal((html.match(/data-mt-go="k1"/g) ?? []).length, 1, `${label}: exactly one data-mt-go="k1" (title button)`);
    assert.equal((html.match(/data-mt-back="k1"/g) ?? []).length, 1, `${label}: distinct data-mt-back="k1" (back-to-this button)`);
  }

  // 2. Real createMatters preserves focus on [data-mt-back] across drawBeside() redraws and routes clicks to host.openPlace.
  const toCamel = (name: string) => name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
  const escapeCss = (value: string) => value.replace(/["\\]/g, "\\$&");

  class MattersNode {
    className = "";
    textContent = "";
    dataset: Record<string, string> = {};
    attrMap = new Map<string, string>();
    children: MattersNode[] = [];
    parentElement: MattersNode | null = null;
    listeners = new Map<string, Array<(event: unknown) => void>>();
    private _html = "";
    constructor(readonly tagName: string) {}
    get attributes() { return [...this.attrMap.entries()].map(([name, value]) => ({ name, value })); }
    get isConnected() { return this.parentElement !== null; }
    setAttribute(name: string, value: string) {
      this.attrMap.set(name, String(value));
      if (name.startsWith("data-")) this.dataset[toCamel(name)] = String(value);
    }
    getAttribute(name: string) {
      if (name.startsWith("data-")) {
        const key = toCamel(name);
        if (key in this.dataset) return this.dataset[key]!;
      }
      return this.attrMap.get(name) ?? null;
    }
    hasAttribute(name: string) { return this.getAttribute(name) !== null; }
    removeAttribute(name: string) {
      this.attrMap.delete(name);
      if (name.startsWith("data-")) delete this.dataset[toCamel(name)];
    }
    toggleAttribute(name: string, force?: boolean) {
      const on = force ?? !this.hasAttribute(name);
      if (on) this.setAttribute(name, ""); else this.removeAttribute(name);
      return on;
    }
    append(...nodes: MattersNode[]) {
      for (const n of nodes) { n.parentElement = this; this.children.push(n); }
    }
    before(node: MattersNode) {
      node.parentElement = this.parentElement;
      if (this.parentElement) this.parentElement.children.unshift(node);
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    contains(other: unknown): boolean {
      for (let cur = other as MattersNode | null; cur; cur = cur.parentElement) if (cur === this) return true;
      return false;
    }
    matches(selector: string): boolean {
      if (selector === "button,a,input") return ["BUTTON", "A", "INPUT"].includes(this.tagName);
      const attrMatch = /^\[([a-z0-9-]+)(?:="((?:\\.|[^"\\])*)")?\]$/i.exec(selector.trim());
      if (attrMatch) {
        const val = this.getAttribute(attrMatch[1]!);
        return attrMatch[2] === undefined ? val !== null : val === attrMatch[2].replace(/\\(.)/g, "$1");
      }
      return false;
    }
    closest(selector: string): MattersNode | null {
      for (let cur: MattersNode | null = this; cur; cur = cur.parentElement) {
        if (cur.matches(selector)) return cur;
      }
      return null;
    }
    querySelectorAll(selector: string): MattersNode[] {
      const found: MattersNode[] = [];
      const walk = (root: MattersNode) => {
        for (const child of root.children) {
          if (child.matches(selector)) found.push(child);
          walk(child);
        }
      };
      walk(this);
      return found;
    }
    querySelector(selector: string): MattersNode | null { return this.querySelectorAll(selector)[0] ?? null; }
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    dispatch(type: string, event: Record<string, unknown>) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    }
    getClientRects() { return [{ width: 320, height: 600 }]; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 320, bottom: 600, width: 320, height: 600 }; }
    focus() { doc.activeElement = this; }
    get innerHTML() { return this._html; }
    set innerHTML(html: string) {
      this._html = html;
      this.children = [];
      const unesc = (s: string) => s.replace(/&quot;/g, "\"").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
      for (const match of html.matchAll(/<button\b([^>]*)>/g)) {
        const btn = new MattersNode("BUTTON");
        for (const attr of match[1]!.matchAll(/\b(data-mt-[a-z-]+)(?:="([^"]*)")?/g)) {
          btn.setAttribute(attr[1]!, unesc(attr[2] ?? ""));
        }
        this.append(btn);
      }
    }
  }

  const head = new MattersNode("HEAD");
  const body = new MattersNode("BODY");
  const dir = new MattersNode("DIV");
  const col = new MattersNode("DIV");
  dir.append(col);
  body.append(dir);

  const doc = Object.assign(new EventTarget(), {
    head,
    body,
    documentElement: { lang: "en" },
    activeElement: null as MattersNode | null,
    createElement: (tag: string) => new MattersNode(tag.toUpperCase()),
    querySelector: () => null,
  });
  const win = Object.assign(new EventTarget(), {
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout,
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame: (fn: () => void) => { fn(); return 1; },
  });
  const storage = new Map<string, string>([[`molis.matters.beside:p1`, JSON.stringify({ side: "line" })]]);
  const sessionStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v); },
    removeItem: (k: string) => { storage.delete(k); },
  };

  const { createMatters } = runInNewContext(
    pageTextScript("en") + "\n" + browserBundle("browser/matters/entry"),
    {
      document: doc,
      window: win,
      HTMLElement: MattersNode,
      Element: MattersNode,
      Node: MattersNode,
      CSS: { escape: escapeCss },
      sessionStorage,
      setTimeout,
      clearTimeout,
      addEventListener: (type: string, fn: EventListener) => win.addEventListener(type, fn),
      requestAnimationFrame: win.requestAnimationFrame,
      matchMedia: win.matchMedia,
      ResizeObserver: class { observe() {} disconnect() {} },
    },
  );

  let itemTitle = "Draft launch brief";
  let lineChanged: (() => void) | null = null;
  const openedPlaces: unknown[] = [];
  const stepKey = JSON.stringify(["pages_document", "doc-1"]);
  const makeView = () => ({
    mainline: {
      revision: "r1",
      items: [{ item_id: "i1", name: itemTitle, source: { kind: "pages_document", id: "doc-1" } }],
      groups: [],
      completed: [],
      completed_total: 0,
      first: null,
      orders: [],
    },
    resolved: {
      i1: {
        title: itemTitle,
        state: "ok",
        light: false,
        plugin_title: "Pages",
        source: { kind: "pages_document", id: "doc-1" },
        open: { surface: "pages", id: "doc-1", title: itemTitle },
      },
    },
    subject_items: { "pages_document:doc-1": "i1" },
    task_items: {},
    counts: { items: {}, groups: {} },
    sources: [],
    makes: [],
  });
  const makeLine = () => ({
    ready: true,
    events: [{
      id: "ev-1",
      subject: { kind: "pages_document", id: "doc-1" },
      title: itemTitle,
      summary: "Waiting on review",
      wing: "now",
      placement: "active",
      rank: 0,
      occurred_at: "2026-12-25T10:00:00.000Z",
      needs_attention: true,
      waiting: true,
      origin: { icon: "file-text", title: "Pages" },
      open: { kind: "item", surface: "pages", id: "doc-1", title: itemTitle },
      tasks: { running: 0, waiting: 0, refs: [] },
    }],
    tasks: [],
    putOffs: [],
  });

  const matters = createMatters({
    projectId: "p1",
    view: { read: makeView, state: () => "ready", refresh: async () => {}, changed: noop },
    line: {
      read: makeLine,
      whole: noop,
      changed: (fn: () => void) => { lineChanged = fn; },
      questions: () => "",
      putOff: noop,
      passOver: noop,
      takeBack: noop,
    },
    column: { list: col, isOpen: () => true, lend: noop, changed: noop },
    front: () => ({ surface: "notes", id: "other-page" }),
    pluginTitle: (s: string) => s,
    call: async () => ({}),
    openPlace: (place: unknown) => { openedPlaces.push(place); },
    openObject: async () => {},
    openPage: noop,
    putIn: noop,
    heard: noop,
    ask: noop,
    toast: noop,
    undoable: noop,
  });

  matters.beside();
  const rail = dir.children.find(n => "mattersRail" in n.dataset);
  assert.ok(rail, "rail element must be mounted beside directory column");
  const backSel = `[data-mt-back="${escapeCss(stepKey)}"]`;
  const goSel = `[data-mt-go="${escapeCss(stepKey)}"]`;
  const backBtn = rail.querySelector(backSel);
  const titleBtn = rail.querySelector(goSel);
  assert.ok(backBtn && titleBtn && backBtn !== titleBtn, "rail has distinct title (data-mt-go) and back (data-mt-back) buttons");

  // Focus the back button and trigger a live redraw with an updated title.
  backBtn.focus();
  assert.equal(doc.activeElement, backBtn);
  itemTitle = "Draft launch brief (updated)";
  lineChanged!();
  const backBtnAfter = rail.querySelector(backSel);
  const titleBtnAfter = rail.querySelector(goSel);
  assert.ok(backBtnAfter && titleBtnAfter);
  assert.equal(doc.activeElement, backBtnAfter, "focus must remain on [data-mt-back] rather than jumping to [data-mt-go]");

  // Clicking [data-mt-back] opens the step's place.
  rail.dispatch("click", { target: backBtnAfter, preventDefault: noop, stopImmediatePropagation: noop });
  assert.deepEqual(structuredClone(openedPlaces), [{ kind: "item", surface: "pages", id: "doc-1", title: "Draft launch brief (updated)" }]);
});

test("P2-13: roomForCard lends --assistant-card-room for [data-unsettled], tracks unsettled ids in asks(), and releases on removal", () => {
  class CardNode {
    className = "";
    dataset: Record<string, string> = {};
    attrMap = new Map<string, string>();
    children: CardNode[] = [];
    parentElement: CardNode | null = null;
    listeners = new Map<string, Array<(event: unknown) => void>>();
    offsetHeight = 320;
    clientHeight = 200;
    scrollHeight = 220;
    scrollTop = 0;
    rect = { top: 40, bottom: 240, height: 200, left: 0, right: 320, width: 320 };
    props = new Map<string, string>();
    style = {
      setProperty: (name: string, value: string) => { this.props.set(name, value); },
      removeProperty: (name: string) => { this.props.delete(name); },
      getPropertyValue: (name: string) => this.props.get(name) ?? "",
    };
    constructor(readonly tagName = "DIV") {}
    setAttribute(name: string, value: string) {
      this.attrMap.set(name, String(value));
      if (name.startsWith("data-")) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        this.dataset[key] = String(value);
      }
    }
    getAttribute(name: string) {
      if (name.startsWith("data-")) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        if (key in this.dataset) return this.dataset[key]!;
      }
      return this.attrMap.get(name) ?? null;
    }
    hasAttribute(name: string) { return this.getAttribute(name) !== null; }
    append(...nodes: CardNode[]) {
      for (const n of nodes) { n.parentElement = this; this.children.push(n); }
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    matches(selector: string): boolean {
      return selector.split(",").map(s => s.trim()).some(part => {
        if (part === ".assistant-card--review[data-review]") {
          return this.className.split(/\s+/).includes("assistant-card--review") && this.hasAttribute("data-review");
        }
        const m = /^\[([a-z0-9-]+)\]$/i.exec(part);
        return m ? this.hasAttribute(m[1]!) : false;
      });
    }
    closest(selector: string): CardNode | null {
      for (let cur: CardNode | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
      return null;
    }
    querySelectorAll(selector: string): CardNode[] {
      const found: CardNode[] = [];
      const walk = (root: CardNode) => {
        for (const child of root.children) {
          if (child.matches(selector)) found.push(child);
          walk(child);
        }
      };
      walk(this);
      return found;
    }
    querySelector(selector: string): CardNode | null { return this.querySelectorAll(selector)[0] ?? null; }
    getClientRects() { return [this.rect]; }
    getBoundingClientRect() { return this.rect; }
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    dispatch(type: string, event: Record<string, unknown>) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    }
  }

  let onMutation!: (records: Array<{ target: unknown; attributeName: string | null; oldValue: string | null }>) => void;
  class FakeMutationObserver {
    constructor(cb: typeof onMutation) { onMutation = cb; }
    observe() {}
    disconnect() {}
  }
  class FakeResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const panel = new CardNode("DIV");
  const conversation = new CardNode("DIV");
  conversation.setAttribute("data-follow", "following");
  conversation.rect = { top: 40, bottom: 240, height: 200, left: 0, right: 320, width: 320 };
  panel.append(conversation);

  const followCalls: string[] = [];
  const ac = new AbortController();
  const { roomForCard } = assistantModule("card-room", {
    MutationObserver: FakeMutationObserver,
    ResizeObserver: FakeResizeObserver,
    KeyboardEvent: class {},
    performance: { now: () => 10_000 },
    getComputedStyle: () => ({ bottom: "16px" }),
    window: {
      molisFollow: () => ({
        release: () => followCalls.push("release"),
        toLatest: () => followCalls.push("toLatest"),
        resume: () => followCalls.push("resume"),
      }),
    },
  });

  const controller = roomForCard(panel, ac.signal);

  // 1. Inserting an unsettled recovery card lends --assistant-card-room on the panel.
  const unsettled1 = new CardNode("DIV");
  unsettled1.setAttribute("data-unsettled", "rev-1");
  unsettled1.rect = { top: 60, bottom: 240, height: 180, left: 0, right: 320, width: 320 };
  conversation.append(unsettled1);
  onMutation([{ target: conversation, attributeName: null, oldValue: null }]);
  assert.ok(panel.style.getPropertyValue("--assistant-card-room").endsWith("px"), "unsettled card lends panel room");

  // 2. Detached conversation ignores card until arrive(unsettledCard) brings the person to it.
  unsettled1.remove();
  onMutation([{ target: conversation, attributeName: null, oldValue: null }]);
  assert.equal(panel.style.getPropertyValue("--assistant-card-room"), "", "removing unsettled card releases room");

  conversation.setAttribute("data-follow", "detached");
  conversation.append(unsettled1);
  onMutation([{ target: conversation, attributeName: null, oldValue: null }]);
  assert.equal(panel.style.getPropertyValue("--assistant-card-room"), "", "detached reader is left alone before arrive()");

  controller.arrive(unsettled1);
  assert.ok(panel.style.getPropertyValue("--assistant-card-room").endsWith("px"), "arrive() on [data-unsettled] lends room");

  // 3. Replacing unsettled rev-1 with unsettled rev-2 while stayed scrolls to bring rev-2 into view (distinct asks() ids).
  conversation.setAttribute("data-follow", "following");
  conversation.scrollHeight = 900;
  conversation.scrollTop = 0;
  // Mark person stayed on rev-1 via click, then redraw same rev-1 (same asks() id -> no scroll).
  panel.dispatch("click", { target: unsettled1 });
  unsettled1.rect = { top: 440, bottom: 620, height: 180, left: 0, right: 320, width: 320 };
  onMutation([{ target: conversation, attributeName: null, oldValue: null }]);
  assert.equal(conversation.scrollTop, 0, "redraw of same data-unsettled id is not treated as a new card");

  // Now replace rev-1 with rev-2: asks() sees "unsettled:rev-2" != "unsettled:rev-1", so it brings rev-2 into view.
  unsettled1.remove();
  const unsettled2 = new CardNode("DIV");
  unsettled2.setAttribute("data-unsettled", "rev-2");
  unsettled2.rect = { top: 440, bottom: 620, height: 180, left: 0, right: 320, width: 320 };
  conversation.append(unsettled2);
  onMutation([{ target: conversation, attributeName: null, oldValue: null }]);
  assert.equal(conversation.scrollTop, 384, "new data-unsettled id scrolls into view (440 - 40 - GAP 16 = 384)");
  assert.deepEqual(followCalls, ["release"]);

  // 4. Removing the final unsettled card releases --assistant-card-room and returns follow to latest.
  unsettled2.remove();
  onMutation([{ target: conversation, attributeName: null, oldValue: null }]);
  assert.equal(panel.style.getPropertyValue("--assistant-card-room"), "", "room cleared after unsettled card resolves");
  assert.deepEqual(followCalls, ["release", "toLatest"]);
  ac.abort();
});

class GroupElement extends MiniElement {
  checked = false;
  tabIndex = 0;
  ariaBusy = "";
  classList = {
    contains: (name: string) => this.className.split(/\s+/).includes(name),
  };
  content?: GroupElement;
  constructor(tag = "div") {
    super(tag);
    if (tag.toLowerCase() === "template") this.content = new GroupElement("fragment");
  }
  closest(selector: string): GroupElement | null {
    let cur: GroupElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement as GroupElement | null;
    }
    return null;
  }
  matches(selector: string): boolean {
    return selector.split(",").map(part => part.trim()).some(part => {
      if (part.startsWith(".")) return this.className.split(/\s+/).includes(part.slice(1));
      if (part.startsWith("[") && part.endsWith("]")) {
        const inner = part.slice(1, -1), eq = inner.indexOf("=");
        if (eq < 0) return this.hasAttribute(inner);
        return this.getAttribute(inner.slice(0, eq)) === inner.slice(eq + 1).replace(/^"|"$/g, "");
      }
      return this.tagName.toLowerCase() === part.toLowerCase();
    });
  }
  override querySelectorAll(selector: string): GroupElement[] {
    const found: GroupElement[] = [];
    const walk = (root: GroupElement) => {
      for (const child of root.children as GroupElement[]) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
}

test("P1-21 assistantSubtaskReviews mounts mountReviewGroup for grouped reviews, submits later answers, and switches cleanly between grouped and single", async () => {
  const doc = Object.assign(new EventTarget(), {
    documentElement: {},
    body: new GroupElement("body"),
    createElement: (tag: string) => new GroupElement(tag),
  });
  const globals = {
    document: doc, HTMLElement: GroupElement, Element: GroupElement, t, AbortController, CustomEvent,
    molisWorkAccountTransition: { page: () => noop },
    molisWorkRequest: { show: noop },
    window: {},
  };
  runInNewContext(pageTextScript("en"), globals);
  const { assistantSubtaskReviews, subtaskTarget } = assistantModule("../assistant-subtasks", globals);
  const decisions: unknown[] = [];
  let singleMounts = 0, singleDestroys = 0, bindDrawnCalls = 0, refreshes = 0;
  const lifetime = { visible: true, alive: true, signal: new AbortController().signal, own: noop, dispose: noop };
  const panel = assistantSubtaskReviews({
    mountPluginClient: () => lifetime,
    refresh: () => { refreshes++; },
    api: async (path: string, body: unknown) => { decisions.push(structuredClone([path, body])); },
    work: {
      mount: () => { singleMounts++; return { update: noop, destroy: () => { singleDestroys++; } }; },
      bindDrawn: () => { bindDrawnCalls++; },
    },
  });

  const target = subtaskTarget("child-work"), run = { session_id: "s-sub", run_id: "r-sub" }, binding = JSON.stringify(run);
  const part = { work_id: "child-work", run };
  const allowBoth = { approve: { available: true }, reject: { available: true }, keep: [] };
  const groupedReview = {
    review_id: "rev-group", run_id: "r-sub", version: "v1", summary: "Run two tools", html: "<div></div>",
    decisions: allowBoth,
    later: [{ review_id: "rev-later", step_id: "step-2", version: "v2", summary: "Second tool", html: "<div></div>", decisions: allowBoth }],
  };
  const root = new GroupElement("div");
  const [detail] = panel.remember(target, binding, { project_id: "p", reviews: [groupedReview], part: { binding: part, work: { work_id: "child-work" } } });
  const handle = panel.mount(root, { target, binding }, detail);
  assert.ok(handle);
  assert.equal(singleMounts, 0, "grouped subtask review mounts mountReviewGroup instead of single review");
  assert.ok(root.querySelector(".assistant-review-group"), "review group list rendered inside subtask card");
  assert.ok(bindDrawnCalls >= 2, "bindDrawn runs on each grouped subtask detail");

  // Click the primary Approve button on the review group and assert later answers are forwarded.
  const approveButton = root.querySelector(".assistant-card-actions")?.children[0] as GroupElement;
  assert.ok(approveButton);
  for (const fn of approveButton.listeners.get("click") ?? []) fn({ isTrusted: true });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(refreshes, 1);
  assert.deepEqual(decisions, [[
    "/works/child-work/subtasks/part/reviews/rev-group",
    {
      decision: "approve", version: "v1",
      later: [{ step_id: "step-2", version: "v2", decision: "approve" }],
      child_run: run, part,
    },
  ]]);

  // Updating to a single review (later cleared) switches cleanly to single mount without stale group DOM.
  panel.remember(target, binding, { project_id: "p", reviews: [{ ...groupedReview, later: [] }], part: { binding: part, work: { work_id: "child-work" } } });
  handle.update();
  assert.equal(singleMounts, 1);
  assert.equal(root.querySelector(".assistant-review-group"), null);
  // Updating back to grouped destroys the single mount and re-mounts the group.
  panel.remember(target, binding, { project_id: "p", reviews: [groupedReview], part: { binding: part, work: { work_id: "child-work" } } });
  handle.update();
  assert.equal(singleDestroys, 1);
  assert.ok(root.querySelector(".assistant-review-group"));
});

test("P2-8② conversation renderReviewGroup routes inTool delegated reviews to the parent work and normal delegated reviews to the child work", async () => {
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    body: new GroupElement("body"),
    createElement: (tag: string) => new GroupElement(tag),
    createTextNode: (value: string) => value,
  });
  const thread = new GroupElement("div"), root = new GroupElement("div");
  root.append(thread);
  const work = { ...assistantWorkFixture, work_id: "parent-work" };
  const allowBoth = { approve: { available: true }, reject: { available: true }, keep: [] };
  const makeGrouped = (review_id: string, fromWorkId: string) => ({
    review_id, run_id: "run-child", version: "v1", summary: "Tool batch", html: "<div></div>",
    delegated_from: { work_id: fromWorkId, title: "Part" },
    decisions: allowBoth,
    later: [{ review_id: `${review_id}-2`, step_id: "step-2", version: "v2", summary: "Next", html: "<div></div>", delegated_from: { work_id: fromWorkId, title: "Part" }, decisions: allowBoth }],
  });
  const session = {
    signal: new AbortController().signal, works: [work], curId: work.work_id,
    view: {
      work, rounds: [], objects: [], cards: [], reviews: [],
      delegated: [
        { work_id: "tool-part", title: "Tool", state: "running", by: { tool: "browser" } },
        { work_id: "plain-part", title: "Subtask", state: "running" },
      ],
      delegated_reviews: [makeGrouped("rev-tool", "tool-part"), makeGrouped("rev-plain", "plain-part")],
    },
  };
  const posted: string[] = [];
  class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }
  const globals = {
    document: doc, window: { addEventListener: noop, removeEventListener: noop }, HTMLElement: GroupElement, Element: GroupElement,
    ResizeObserver: FakeResizeObserver, AbortController, CustomEvent, crypto, location: new URL("http://localhost/"), t,
    get [Symbol.for("molis.work.ui-text.v1")]() { return Reflect.get(globalThis, Symbol.for("molis.work.ui-text.v1")); },
  };
  const conv = assistantModule("conversation", globals).createConversation({
    nightly: { under: () => [] },
    paintJump: noop, reaskQuestion: async () => {}, showError: noop,
    reviews: { mountWorkReview: noop, bindDrawn: noop },
    adoptView: () => true, poll: noop, render: noop, refresh: async () => {}, reload: async () => {}, input: new GroupElement("textarea"),
    showWorkError: noop, connection: { reset: noop, connectionCard: noop },
    api: async (path: string, method?: string) => { if (method === "POST") posted.push(path); return {}; },
    readText: t.text, redoWithSkills: noop, when: () => "now", getWork: () => work,
    host: { route: String, interaction: () => ({ read: () => ({}), destroy: noop }) },
    receipts: { line: noop, release: noop }, thread,
    kit: { glyph: () => new GroupElement("svg"), retries: { mark: noop, line: () => "" } },
    session, reading: () => ({ objects: [], asked: new Map(), reports: new Map(), dismissedAiRead: new Set(), surface: () => "", glyph: () => "", undone: () => 0 }),
  });

  withPageText("en", [], () => conv.putReviews(thread, work, null, (node: GroupElement) => thread.append(node)));
  for (const card of thread.children as GroupElement[]) {
    const approve = card.querySelector(".assistant-card-actions")?.children[0] as GroupElement;
    assert.ok(approve);
    for (const fn of approve.listeners.get("click") ?? []) fn({ isTrusted: true });
  }
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(posted, [
    "/works/parent-work/reviews/rev-tool",
    "/works/plain-part/reviews/rev-plain",
  ]);
});

test("P2-8⑦ team viewer read-only project hides empty-project write rows and suppresses centered home-start", async () => {
  const body = new GroupElement("body");
  body.dataset.desktopSurface = "home";
  body.dataset.projectId = "proj-viewer";
  body.dataset.projectTitle = "Viewer Space";
  body.dataset.projectReadOnly = "true";
  const workspace = new GroupElement("div");
  workspace.setAttribute("data-workspace", "");
  const homeSurface = new GroupElement("div");
  homeSurface.setAttribute("data-work-surface", "home");
  const startGroup = new GroupElement("section");
  startGroup.setAttribute("data-home-group", "start");
  startGroup.setAttribute("data-empty-project", "");
  homeSurface.append(startGroup);
  const slot = new GroupElement("div");
  slot.setAttribute("data-work-line-slot", "");
  const island = new GroupElement("div");
  slot.append(island);
  workspace.append(homeSurface, slot);
  body.append(workspace);

  const doc = Object.assign(new EventTarget(), {
    body,
    createElement: (tag: string) => new GroupElement(tag),
  });
  const fakeMatchMedia = () => ({ matches: true, addEventListener: noop, removeEventListener: noop });
  class FakeMutationObserver { observe() {} disconnect() {} }
  const globals = {
    document: doc, window: { addEventListener: noop, removeEventListener: noop, matchMedia: fakeMatchMedia },
    matchMedia: fakeMatchMedia, MutationObserver: FakeMutationObserver, queueMicrotask,
    sessionStorage: { getItem: () => null, removeItem: noop },
    requestAnimationFrame: (fn: () => void) => { fn(); return 1; },
    HTMLElement: GroupElement, Element: GroupElement, AbortController, t,
    get [Symbol.for("molis.work.ui-text.v1")]() { return Reflect.get(globalThis, Symbol.for("molis.work.ui-text.v1")); },
  };
  const panel = new GroupElement("div");
  panel.hidden = true;
  const session = { curId: null, curEvent: null, works: [] };
  const needsSetup = assistantModule("home-start", globals).createHomeStart({
    island, panel, session, signal: new AbortController().signal, say: t.text, maximized: () => false,
  });
  assert.equal(await needsSetup(), false);
  assert.equal(body.hasAttribute("data-home-start"), false, "read-only team viewer never enters centered home-start");

  // Also verify renderHome omits .home-start__rows write entries when data-project-read-only="true", and includes them otherwise.
  const { renderHome } = browserModule("project-home-render", globals);
  const emptyData = {
    project: { project_id: "proj-viewer", title: "Viewer Space", personal: false },
    groups: [], display: { rows: [], owners: {} }, layout: null, pieces: {}, views: [],
  };
  const view = {
    personal: false, starting: false, title: "Viewer Space", settingsHref: (tab: string) => `/settings/${tab}`,
    arrangeHref: "/onboarding", cells: { editing: false, open: null, drawings: new Map() },
  };
  const readOnlyRendered = withPageText("en", [], () => renderHome(emptyData, new Map(), view));
  assert.doesNotMatch(readOnlyRendered.column, /data-empty-project|home-start__rows|data-home-start=|data-home-control="picker"/u);

  delete body.dataset.projectReadOnly;
  const writableRendered = withPageText("en", [], () => renderHome(emptyData, new Map(), view));
  assert.match(writableRendered.column, /home-start__rows/u);
  assert.match(writableRendered.column, /data-empty-project/u);
});
