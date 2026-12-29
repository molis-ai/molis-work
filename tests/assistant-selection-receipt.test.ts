import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const noop = () => {};
class Element extends EventTarget {
  readonly dataset: Record<string, string> = {};
  readonly nodeType = 1;
  readonly children: Element[] = [];
  readonly attributes = [];
  className = "";
  constructor(readonly tagName = "div") { super(); }
  closest() { return null; }
  contains(child: Element): boolean { return this === child || this.children.some(node => node.contains(child)); }
  setAttribute() {}
  get childNodes() { return this.children; }
  get childElementCount() { return this.children.length; }
  append(...nodes: Element[]) { this.children.push(...nodes); }
  insertBefore(node: Element) { this.children.push(node); }
  replaceChildren(...nodes: Element[]) { this.children.splice(0, this.children.length, ...nodes); }
}
class Button extends Element {
  constructor() { super("button"); }
  click() { this.dispatchEvent(new Event("click")); }
}

function conversation(locale: string, receipt = "immediate") {
  const readText = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  const document = Object.assign(new EventTarget(), { documentElement: { lang: locale },
    createElement: (tag: string) => tag === "button" ? new Button() : new Element(tag),
    querySelector: () => null, querySelectorAll: () => [],
  });
  let text = "";
  let optional = false;
  const sample = Object.assign(new Element(), { closest: (selector: string) =>
    optional && selector === "[data-work-surface='sessions']" ? new Element() : null });
  const globals = {
    document, HTMLElement: Element, HTMLButtonElement: Button, Element, Node: Element, window: new EventTarget(), AbortController, crypto, clearTimeout, setTimeout,
    getSelection: () => ({ anchorNode: sample, isCollapsed: false, toString: () => text }),
  };
  const input = new Element("textarea"), strip = new Element();
  const island = Object.assign(new Element(), { querySelector: (s: string) => s === "[data-assistant-context-strip]" ? strip : null });
  const work = { work_id: "one", scope: { project_id: "p" }, draft_revision: 1 };
  const session = { signal: new AbortController().signal, works: [work], curId: "one", view: { work, rounds: [] }, project: { id: "p" } };
  const tray = { files: [], joined: new Set(), removed: new Set(), delegatedMaterials: new WeakSet(), materialRevision: 0 };
  const pending = { start: noop, settle: noop, draw: noop, clear: noop };
  const thread = { scrollOwner: noop, pending, nearBottom: () => false, sidePanelHere: () => false };
  const gate = Promise.withResolvers<void>(), sent: AssistantSendInput[] = [], checks: string[] = [];
  const result = (body: AssistantSendInput) => ({ work, outcome: "accepted", submission_id: body.submission_id });
  const api = async (path: string, method: string, body: AssistantSendInput, route: string) => {
    if (path === "/surface-kinds") return { kinds: {}, glyphs: {} };
    if (method === "GET") {
      checks.push(route);
      return receipt === "sent" ? { state: "sent", result: result(sent[0]!) } : { state: "not-sent" };
    }
    assert.equal(path, "/send");
    sent.push(body);
    if (sent.length === 1) {
      await gate.promise;
      if (receipt !== "immediate") throw Object.assign(new Error("Offline"), { recovery: "check_result" });
    }
    return result(body);
  };
  const shared = { session, api, tray, conversation: thread, readText, getWork: () => work, heading: { paintEmpty: noop, drawHead: noop } };
  const materials = assistantModule("materials", globals).createMaterials({
    ...shared, externalMentions: () => [], stripPending: () => [], blocks: {}, kit: { kindGlyphs: {} },
    panel: { hidden: false }, input, island, settled: (cb: () => void) => cb(),
  });
  const draft = {}, store = new Map();
  materials.bindDraft(draft);
  const sender = assistantModule("send", globals).createSend({
    ...shared, materials, leaveCard: noop, entered: noop, said: noop, inPartition: (_: string, path: string) => path,
    remember: noop, paintList: noop, setPanel: noop, drafts: { writing: new Map(), draftAdapters: new Map([["one", draft]]) },
    scoped: String, store, targeting: {}, choices: {}, host: { route: String }, streaming: () => false, reload: async () => {}, poll: noop, editorState: {},
  });
  const chip = () => strip.children[0]!.children.find(el => el.dataset.stripKey === "selection");
  const press = () => {
    const button = chip()?.children.find(c => c.className === "assistant-strip-act");
    assert.ok(button instanceof Button);
    button.click();
  };
  return {
    chip, sent, checks, gate,
    post: (id: string) => sender.post("Message " + id, { request_id: id }),
    select(s: string, explicit = false) { text = s; optional = explicit; document.dispatchEvent(new Event("selectionchange")); assert.ok(chip()); },
    press,
    remove() { press(); assert.equal(chip(), undefined); },
  };
}

const a = "First  line\n原文", b = "Second  line\n新内容";
for (const locale of ["zh", "en", "ja"]) for (const next of [a, b]) {
  test("a removed " + (next === a ? "identical" : "different") + " selection stays out after a late receipt in " + locale, async () => {
    const r = conversation(locale);
    r.select(a); r.remove();
    const prior = r.post("first"); await setImmediate();
    assert.equal(r.sent[0]!.context?.selection, undefined);
    r.select(next); r.remove();
    r.gate.resolve(); await prior;
    assert.equal(r.chip(), undefined);
    await r.post("second");
    assert.deepEqual(r.sent.map(body => body.context?.selection?.text), [undefined, undefined]);
    r.select(next);
    await r.post("third");
    assert.equal(r.sent[2]!.context?.selection?.text, next);
    assert.equal(r.chip(), undefined);
  });
}

for (const state of ["sent", "not-sent"]) {
  test("checking a lost reply and retrying only after a negative answer keeps the newer exclusion (" + state + ")", async () => {
    const r = conversation("en", state);
    r.select(a); r.remove();
    const prior = r.post("first");
    r.select(b); r.remove();
    r.gate.resolve();
    const error = await prior.catch((e: unknown) => e);
    assert.equal(await error.checkSend(), state);
    assert.deepEqual(r.checks, ["/api/assistant/requests/first"]);
    assert.equal(r.sent.length, 1);
    if (state === "not-sent") await r.post("first");
    assert.equal(r.chip(), undefined);
    await r.post("second");
    assert.deepEqual(r.sent.map(body => body.request_id), state === "sent" ? ["first", "second"] : ["first", "first", "second"]);
    assert.ok(r.sent.every(body => !body.context?.selection));
  });
}

test("a fresh selection of the same text belongs to the next message, and only that message", async () => {
  const r = conversation("en");
  r.select(a);
  const prior = r.post("first"); await setImmediate();
  r.select(a);
  r.gate.resolve(); await prior;
  assert.ok(r.chip());
  await r.post("second");
  assert.equal(r.chip(), undefined);
  await r.post("third");
  assert.deepEqual(r.sent.map(body => body.context?.selection?.text), [a, a, undefined]);
});

for (const include of [true, false]) {
  test("a new optional selection follows only its own explicit choice (" + include + ")", async () => {
    const r = conversation("en");
    r.select(a, true); r.press();
    const prior = r.post("first"); await setImmediate();
    r.select(b, true);
    if (include) r.press();
    r.gate.resolve(); await prior;
    await r.post("second");
    await r.post("third");
    assert.deepEqual(r.sent.map(body => body.context?.selection?.text), [a, include ? b : undefined, undefined]);
  });
}
