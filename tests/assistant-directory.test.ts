import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { assistantWorkFixture } from "./fixtures/assistant-browser-contract.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { MiniElement } from "./fixtures/mini-element.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const noop = () => {};
class Element extends MiniElement {
  onclick?: () => void;
  oninput?: (event: { isComposing: boolean }) => void;
  click() { if (!this.disabled) this.onclick?.(); }
  get firstElementChild() { return this.children[0]!; }
  get lastElementChild() { return this.children.at(-1)!; }
  before(node: MiniElement) { this.parentElement!.insertBefore(node, this); }
  showPopover() {}
  hidePopover() {}
}

function directory(locale = "zh", archived = true) {
  const say = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  const document = Object.assign(new EventTarget(), { createElement: (tag: string) => new Element(tag), querySelector: () => null });
  let timer: (() => Promise<void>) | undefined;
  const { createWorks, conversationDirectory } = assistantModule("works", {
    window: { setTimeout(run: () => Promise<void>) { timer = run; return 1; } }, clearTimeout() { timer = undefined; },
    AbortController, document, HTMLElement: Element, location: { pathname: "/project" }, CustomEvent, innerHeight: 800,
    molisWorkPageConfirm: async () => true,
    molisWorkRequest: { show: (node: Element, _problem: unknown, hint: string) => { node.textContent = hint; } },
  });
  const work = { ...assistantWorkFixture, archived, title: "旅程预算" };
  const session = { curId: null as string | null, works: archived ? [] : [work], signal: new AbortController().signal, project: { id: work.scope.project_id } };
  const archivePage = { items: [{ ...work, archived: true }], next_cursor: null };
  const server = { history: Promise.resolve(archivePage), search: Promise.resolve<string[]>([]), gate: Promise.resolve(), archived, offline: false, reads: 0 };
  const writes: boolean[] = [], selected: (string | null)[] = [], restored: string[] = [], notices: unknown[] = [];
  const api = async (path: string, method: string, body: { archived: boolean }) => {
    if (path === "/works?archived=true") return server.history;
    if (path === "/works/search") return { items: await server.search, next_cursor: null };
    if (path === "/works" && method === "GET") {
      server.reads++;
      if (server.offline) throw new Error("temporarily offline");
      return { items: server.archived ? [] : [{ ...work, archived: false }], next_cursor: null };
    }
    if (path === "/works/" + work.work_id + "/archive" && method === "POST") {
      writes.push(body.archived);
      await server.gate;
      server.archived = body.archived;
      return { work: { ...work, archived: body.archived } };
    }
    assert.fail(path);
  };
  const host = { route: (s: string) => s, showToast: (note: unknown) => notices.push(note) };
  const island = new MiniElement("body");
  const listing = createWorks({
    api, host, session, island, paintList: () => instance.paint(), streaming: () => false,
    release: noop, paintAim: noop, heading: { drawHead: noop }, info: { paintSum: noop },
  });
  const instance = conversationDirectory({
    session, api, host, say, store: { get: noop }, scoped: (key: string) => key, glyph: () => new Element("span"),
    start: noop, select: (id: string | null) => { session.curId = id; selected.push(id); }, mark: noop, describe: noop, draft: noop,
    archive: noop, restored: (id: string) => restored.push(id), problem: listing.problem, refresh: () => listing.loadWorks(true),
  });
  const nav: Element = instance.nav;
  island.append(nav);
  instance.paint();
  const archive = nav.querySelector("[data-archives]")!;
  const rows = nav.querySelector(".conversation-list") as Element;
  const tools = nav.querySelector(".conversation-tools") as Element;
  const input = tools.querySelector("input") as Element;
  const search = (query: string) => {
    if (input.hidden) tools.lastElementChild.click();
    const pending = Promise.withResolvers<string[]>();
    server.search = pending.promise;
    input.value = query;
    input.oninput!({ isComposing: false });
    const done = timer!();
    return async (ids: string[]) => { pending.resolve(ids); await done; };
  };
  const feedback = nav.querySelector(".conversation-feedback") as Element;
  const undo = nav.querySelector("[data-archive-undo]")!;
  const archiveCurrent = async () => {
    rows.querySelector(`[data-conversation="${work.work_id}"]`)!.children.at(-1)!.click();
    nav.querySelector(".conversation-menu")!.children.at(-1)!.click();
    await setImmediate();
  };
  return { archive, rows, server, archivePage, say, search, id: work.work_id, feedback, undo, archiveCurrent, writes, restored, selected, notices };
}

test("an older search cannot settle the next one or let it add rows to a third result", async () => {
  const { archive, rows, search, id } = directory();
  archive.click();
  await setImmediate();
  const first = search("火车"), second = search("飞机");
  await first([id]);
  assert.equal(rows.getAttribute("aria-busy"), "true");
  const third = search("轮船");
  await third([]);
  assert.notEqual(rows.getAttribute("aria-busy"), "true");
  await second([id]);
  assert.equal(rows.querySelector("button"), null);
});

test("a late archive list cannot finish a newer load or reopen a closed list", async () => {
  const { archive, rows, server, archivePage, say } = directory();
  const first = Promise.withResolvers<typeof archivePage>(), second = Promise.withResolvers<typeof archivePage>();
  server.history = first.promise;
  archive.click();
  archive.click();
  server.history = second.promise;
  archive.click();
  first.resolve(archivePage);
  await setImmediate();
  assert.equal(rows.lastElementChild.textContent, say("workbench.assistant-workspace.loading"));
  archive.click();
  second.resolve(archivePage);
  await setImmediate();
  assert.equal(archive.getAttribute("aria-pressed"), "false");
  assert.equal(rows.lastElementChild.textContent, say("workbench.assistant-island.no-work-yet-send-message-start-first-one"));
});

for (const locale of ["zh", "en", "ja"]) test(`restore followed by a list failure offers only a reread (${locale})`, async () => {
  const { archive, rows, server, say, feedback, writes, selected, restored, notices, id } = directory(locale);
  archive.click();
  await setImmediate();
  server.offline = true;
  rows.lastElementChild.click();
  await setImmediate();
  assert.deepEqual(writes, [false]);
  assert.deepEqual(restored, [id]);
  assert.equal(server.archived, false);
  assert.equal(rows.querySelector("button"), null);
  assert.equal(feedback.hidden, false);
  assert.deepEqual(notices, [say("workbench.assistant-workspace.restored-list-unread")]);
  const reread = feedback.lastElementChild;
  assert.equal(reread.getAttribute("aria-label"), say("common.conversation.read-again"));
  server.offline = false;
  reread.click();
  await setImmediate();
  assert.equal(feedback.hidden, true);
  assert.equal(server.reads, 2);
  assert.deepEqual(writes, [false]);
  assert.deepEqual(selected, []);
  assert.equal(rows.lastElementChild.dataset.conversation, id);
});

test("repeated undo and an archive row share one request, and a failed restore can be tried again", async () => {
  const { archiveCurrent, archive, undo, server, rows, writes, selected, restored, id } = directory("zh", false);
  await archiveCurrent();
  assert.equal(undo.hidden, false);
  const wait = Promise.withResolvers<void>();
  server.gate = wait.promise;
  undo.click();
  undo.click();
  archive.click();
  await setImmediate();
  rows.lastElementChild.click();
  assert.deepEqual(writes, [true, false]);
  wait.reject(new Error("could not restore"));
  await setImmediate();
  assert.deepEqual(restored, []);
  assert.equal(server.archived, true);
  assert.equal(undo.disabled, false);
  server.gate = Promise.resolve();
  rows.lastElementChild.click();
  await setImmediate();
  assert.deepEqual(writes, [true, false, false]);
  assert.deepEqual(restored, [id]);
  assert.equal(undo.hidden, true);
  assert.deepEqual(selected, [id]);
});

test("a restored row leaves the archive without interrupting a newer search", async () => {
  const { archive, rows, server, search, id, selected, restored } = directory();
  archive.click();
  await setImmediate();
  const wait = Promise.withResolvers<void>();
  server.gate = wait.promise;
  rows.lastElementChild.click();
  const done = search("预算");
  await done([id]);
  wait.resolve();
  await setImmediate();
  assert.deepEqual(restored, [id]);
  assert.deepEqual(selected, []);
  assert.equal(archive.getAttribute("aria-pressed"), "true");
  assert.equal(rows.querySelector("button"), null);
});

test("an archive snapshot taken during undo cannot offer to restore it again", async () => {
  const { archiveCurrent, archive, archivePage, undo, server, rows, writes, selected, restored, id } = directory("zh", false);
  await archiveCurrent();
  const saving = Promise.withResolvers<void>(), reading = Promise.withResolvers<typeof archivePage>();
  server.gate = saving.promise;
  server.history = reading.promise;
  undo.click();
  archive.click();
  saving.resolve();
  await setImmediate();
  assert.deepEqual(writes, [true, false]);
  assert.deepEqual(restored, [id]);
  assert.deepEqual(selected, []);
  reading.resolve(archivePage);
  await setImmediate();
  assert.equal(archive.getAttribute("aria-pressed"), "true");
  assert.equal(rows.querySelector("button"), null);
});
