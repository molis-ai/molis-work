import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { KNOWLEDGE_HOME_TABLES, KnowledgeCards, KnowledgeOrganizer, openKnowledgeCards } from "@molis-ai/molis-work-service-knowledge";
import type { KnowledgeCardRecord, KnowledgeEditRequest } from "@molis-ai/molis-work-contracts/services/knowledge";
import { person } from "./fixtures/reference-owners.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pageText } from "./fixtures/page-text.js";
import { browserModule, cachedPanel } from "./fixtures/workbench-browser-module.js";

class DetailElement {
  readonly tagName: string;
  type = "";
  name = "";
  value = "";
  checked = false;
  hidden = false;
  rows = 1;
  textContent = "";
  className = "";
  dataset: Record<string, string> = {};
  children: DetailElement[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(event: { preventDefault(): void }) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  setAttribute(name: string, value: string): void { this.attrs.set(name, value); }
  addEventListener(type: string, fn: (event: { preventDefault(): void }) => void): void {
    (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)!).push(fn);
  }
  dispatch(type: string): void {
    const event = { preventDefault() {} };
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
  }
  append(...nodes: DetailElement[]): void { this.children.push(...nodes); }
  replaceChildren(...nodes: DetailElement[]): void { this.children = nodes; }
  querySelector(selector: string) { return selector === "[data-knowledge-detail]" ? this.find(node => "knowledgeDetail" in node.dataset) : null; }
  contains(node: DetailElement) { return this === node || Boolean(this.find(child => child === node)); }
  hasAttribute(name: string) { return name === "data-knowledge-dirty" ? "knowledgeDirty" in this.dataset : this.attrs.has(name); }
  find(predicate: (node: DetailElement) => boolean): DetailElement | null {
    for (const child of this.children) {
      if (predicate(child)) return child;
      const nested = child.find(predicate);
      if (nested) return nested;
    }
    return null;
  }
}

test("R3-5 knowledge detail Undo clears matching stale draft while preserving newer mid-flight edits and unrelated drafts", async () => {
  const { renderDetail } = browserModule("knowledge/settings-page", {
    document: { createElement: (tag: string) => new DetailElement(tag) },
    HTMLTextAreaElement: class {},
    t: { text: pageText("zh") },
    format: { number: String, list: { text: (items: string[]) => items.join(", ") } },
  }) as typeof import("../apps/workbench/src/browser/knowledge/settings-page.js");

  const baseCard: KnowledgeCardRecord = {
    project_id: "proj-1",
    subject: { kind: "page", id: "undo-card-1" },
    source_key: "pages",
    provider_id: "pages",
    plugin_id: "pages",
    plugin_title: "Pages",
    title: "Original Title",
    brief: "Original Brief",
    keywords: ["alpha"],
    outline: [],
    edited: [],
    excluded: false,
    state: "ready",
    revision: "1",
    organized_revision: "1",
    content_policy: "context",
    unstructured_reply: false,
    error: null,
    suggestion: null,
    updated_at: "2026-10-01T00:00:00Z",
    organized_at: "2026-10-01T00:00:00Z",
    open: null,
  };

  let currentCard = { ...baseCard };
  let undoAction: (() => Promise<void> | void) | undefined;
  let holdEdit: PromiseWithResolvers<void> | null = null;

  const host = {
    api: async <T>(path: string, body?: Record<string, unknown>): Promise<T> => {
      if (path.startsWith("/receipts")) return { total: 0, receipts: [] } as T;
      if (holdEdit) await holdEdit.promise;
      currentCard = {
        ...currentCard,
        ...(typeof body?.title === "string" ? { title: body.title } : {}),
        ...(typeof body?.brief === "string" ? { brief: body.brief } : {}),
      };
      return currentCard as T;
    },
    replaced(card: KnowledgeCardRecord) { currentCard = card; },
    organize: async () => {},
    fail: (error: unknown) => { throw error; },
    toast: (_text: string, onUndo?: () => Promise<void> | void) => { undoAction = onUndo; },
  };

  const box1 = renderDetail(currentCard, host) as unknown as DetailElement;
  const title1 = box1.find(node => node.dataset.knowledgeField === "title")!;
  const brief1 = box1.find(node => node.dataset.knowledgeField === "brief")!;
  const form1 = box1.find(node => node.tagName === "FORM")!;

  title1.value = "Updated Title";
  title1.dispatch("input");
  form1.dispatch("submit");
  await settle();
  assert.equal(currentCard.title, "Updated Title");
  assert.ok(undoAction, "Save registered an Undo callback");

  // Stale draft on title AND unrelated draft on brief before clicking Undo.
  title1.value = "Stale Draft After Save";
  title1.dispatch("input");
  brief1.value = "Unrelated Brief Draft";
  brief1.dispatch("input");

  await undoAction!();
  assert.equal(currentCard.title, "Original Title");

  // Re-rendering after Undo shows undone title cleanly while keeping unrelated brief draft.
  const box2 = renderDetail(currentCard, host) as unknown as DetailElement;
  assert.equal(box2.find(node => node.dataset.knowledgeField === "title")!.value, "Original Title");
  assert.equal(box2.find(node => node.dataset.knowledgeField === "brief")!.value, "Unrelated Brief Draft");

  // Brand-new edit typed WHILE Undo is in flight is preserved.
  const title2 = box2.find(node => node.dataset.knowledgeField === "title")!;
  const form2 = box2.find(node => node.tagName === "FORM")!;
  title2.value = "Second Save";
  title2.dispatch("input");
  form2.dispatch("submit");
  await settle();
  assert.equal(currentCard.title, "Second Save");

  holdEdit = Promise.withResolvers<void>();
  const undoFlight = Promise.resolve(undoAction!());
  title2.value = "Typed During Undo Flight";
  title2.dispatch("input");
  holdEdit.resolve();
  holdEdit = null;
  await undoFlight;

  const box3 = renderDetail(currentCard, host) as unknown as DetailElement;
  assert.equal(box3.find(node => node.dataset.knowledgeField === "title")!.value, "Typed During Undo Flight");
});

async function openCard(request: (path: string, init: { body?: KnowledgeEditRequest }) => Promise<unknown>, locale: "zh" | "en" | "ja" = "zh") {
  const nodes = new Map<string, DetailElement>();
  const at = (selector: string) => {
    if (!nodes.has(selector)) nodes.set(selector, new DetailElement("div"));
    return nodes.get(selector)!;
  };
  const root = { isConnected: true, dataset: { project: "one" }, querySelector: at, querySelectorAll: () => [] };
  const stream = { readers: new Set<{ frame(event: { kind: "reset" }): void }>(), rendered: new Set(), start() {}, stop() {} };
  let undo: (() => Promise<void>) | undefined;
  const window = Object.assign(new EventTarget(), {
    molisShellStreams: { get: () => stream },
    molisToast(_message: string, options: { undo?: () => Promise<void> }) { undo = options.undo; },
  });
  const document = Object.assign(new EventTarget(), { createElement: (tag: string) => new DetailElement(tag), querySelector: () => null });
  const state = at("[data-knowledge-filter=state]"), list = at("[data-knowledge-list]");
  state.value = "ready";
  const text = pageText(locale);
  const message = (error: Error & { text_key?: string }) => error.text_key ? text(error.text_key) : error.message;
  const { bindKnowledgeSettings } = browserModule("knowledge/settings-page", {
    window, document, HTMLElement: DetailElement, t: { text }, format: { number: String, date: String },
    molisWorkRequest: Object.assign(request, { show(node: DetailElement, e: Error) { node.textContent = message(e); }, text: message }),
  }) as typeof import("../apps/workbench/src/browser/knowledge/settings-page.js");
  const panel = cachedPanel(root);
  const invalidate = () => stream.readers.forEach(reader => reader.frame({ kind: "reset" }));
  bindKnowledgeSettings(root as unknown as HTMLElement, panel.retain);
  await settle();
  const title = () => list.find(n => n.className === "knowledge-title");
  const field = () => list.find(n => n.dataset.knowledgeField === "title")!;
  const type = (value: string) => { field().value = value; field().dispatch("input"); };
  const refresh = () => at("[data-knowledge-refresh]").dispatch("click");
  title()!.dispatch("click");
  return { at, state, list, title, field, type, refresh, invalidate, panel, undo: async () => { assert.ok(undo); await undo(); } };
}

for (const refresh of ["notice", "exclude"]) test("project materials keep the editor during a refresh after " + refresh, async () => {
  let reads = 0, saves = 0;
  const pending = Promise.withResolvers<void>(), late = Promise.withResolvers<void>();
  const ui = await openCard(async (path, { body }) => {
    const recent = { receipts: [], total: 0 };
    if (path.includes("/receipts?")) return recent;
    const card = { project_id: "one", subject: { kind: "page", id: "a" }, title: "a", brief: "", keywords: [], outline: [], state: "ready", edited: [] };
    if (path.endsWith("/exclude")) return { ...card, excluded: true };
    if (body) { saves++; await pending.promise; return { ...card, title: body.title }; }
    reads++;
    if (reads === 4) await late.promise;
    const other = { ...card, subject: { ...card.subject, id: "b" }, title: "b" + reads };
    return { cards: [{ ...card, title: saves ? "Edited" : String(reads) }, other], total: 2, recent, quota: { limit_pieces: null, limit_chars: null, used_pieces: 0, used_chars: 0 } };
  });
  ui.panel.hide(); ui.invalidate(); ui.invalidate();
  assert.equal(reads, 1);
  ui.panel.show(); await settle();
  assert.equal(ui.title()!.textContent, "2");
  ui.invalidate(); await settle();
  assert.equal(ui.title()!.textContent, "3");
  if (refresh === "notice") ui.invalidate();
  else {
    const toggle = ui.list.find(n => "knowledgeExcluded" in n.dataset)!;
    toggle.checked = true;
    toggle.dispatch("change");
    await settle();
    assert.equal(reads, 4);
  }
  const editing = ui.field();
  ui.type("Edited");
  late.resolve(); await settle();
  const sameField = editing === ui.field();
  ui.list.find(n => n.tagName === "FORM")!.dispatch("submit");
  ui.panel.hide(); ui.invalidate(); ui.panel.show();
  pending.resolve(); await settle();
  assert.deepEqual([sameField, saves, reads, ui.title()!.textContent], [true, 1, 5, "Edited"]);
  assert.ok(ui.list.find(n => n.className === "knowledge-title" && n.textContent === "b5"));
  ui.panel.close(); ui.invalidate();
  assert.equal(reads, 5);
});

for (const outcome of ["ready", "offline", "another filter", "undo", "more"]) {
  test("a list started before a card save cannot replace the confirmed title or later draft: " + outcome, async () => {
    const delayed = Promise.withResolvers<void>();
    let stored = { project_id: "one", subject: { kind: "page", id: "a" }, title: "Before", brief: "", keywords: [], outline: [], state: "ready", edited: [] };
    const next = { ...stored, subject: { kind: "page", id: "b" }, title: "Next page" };
    const reads: string[] = [], edits: string[] = [];
    const recent = { receipts: [], total: 0 };
    const { at, state, list, title, field, type, refresh, undo } = await openCard(async (path, { body }) => {
      if (path.includes("/receipts?")) return recent;
      if (body) {
        assert.ok(path.endsWith("/edit"));
        assert.ok(body.title);
        edits.push(body.title);
        stored = { ...stored, title: body.title };
        return stored;
      }
      const cards = path.endsWith("state=failed") ? [] : [path.includes("offset=1") ? next : stored];
      reads.push(path);
      if (reads.length === 2) await delayed.promise;
      else if (reads.length === 3 && outcome === "offline") throw new Error("offline");
      return { cards, total: outcome === "more" ? 2 : cards.length, recent, quota: { limit_pieces: null, limit_chars: null, used_pieces: 0, used_chars: 0 } };
    });
    if (outcome === "more") at("[data-knowledge-more]").dispatch("click");
    else if (outcome !== "undo") refresh();
    const saved = "Today\n新  しい 🍵", draft = "继续写  draft";
    type(saved);
    list.find(n => n.tagName === "FORM")!.dispatch("submit");
    await settle();
    assert.equal(title()!.textContent, saved);
    assert.equal(field().value, saved);
    if (outcome === "another filter") { state.value = "failed"; state.dispatch("change"); }
    else if (outcome === "offline") type(draft);
    else if (outcome === "undo") {
      refresh();
      type(draft);
      await undo();
      assert.equal(title()!.textContent, "Before");
    }
    delayed.resolve();
    await settle();
    if (outcome === "another filter") {
      assert.equal(title(), null);
      assert.ok(reads[2]?.endsWith("state=failed"));
    } else {
      assert.equal(title()!.textContent, outcome === "undo" ? "Before" : saved);
      assert.equal(field().value, outcome === "offline" || outcome === "undo" ? draft : saved);
      if (outcome === "more") {
        assert.ok(reads[1]?.endsWith("offset=1&state=ready"));
        assert.ok(list.find(n => n.className === "knowledge-title" && n.textContent === next.title));
      }
      assert.equal(reads[2], reads[1]);
      if (outcome === "offline") {
        const error = at("[data-knowledge-error]");
        assert.equal(error.hidden, false);
        assert.equal(error.textContent, "offline");
        refresh();
        await settle();
        assert.equal(error.hidden, true);
        assert.equal(title()!.textContent, saved);
        assert.equal(field().value, draft);
      }
    }
    assert.equal(reads.length, outcome === "offline" ? 4 : 3);
    assert.deepEqual(edits, outcome === "undo" ? [saved, "Before"] : [saved]);
  });
}

test("PMAT-07 review a changed suggestion after refreshing the list without losing drafts or retrying adoption", async t => {
  registerHomeTables(KNOWLEDGE_HOME_TABLES);
  const homeDirectory = await mkdtemp(join(tmpdir(), "knowledge-proposal-"));
  const store = openKnowledgeCards({ homeDirectory });
  const owner = person("one"), subject = { kind: "page", id: "sample" };
  const piece = {
    subject, source_key: "pages", provider_id: "pages", plugin_id: builtinPluginUuid("pages"), plugin_title: "Pages",
    revision: "1", title: "Source", summary: "", content: "Material", content_policy: "context" as const, updated_at: null, open: null,
  };
  let title = "First pass";
  const organizer = new KnowledgeOrganizer({ store, catalog: async () => ({ pieces: [piece], unsettled: new Set() }),
    writer: () => async () => ({ title, brief: "Summary" }) });
  const cards = new KnowledgeCards(store, organizer);
  t.after(async () => { await organizer.close(); store.close(); await rm(homeDirectory, { recursive: true, force: true }); });
  await organizer.kick("one");
  const organize = async (suggestion: string) => {
    title = suggestion;
    cards.organize(owner, { subjects: [subject] });
    await organizer.idle("one");
  };
  const stored = () => store.get("one", subject)!;

  for (const locale of ["zh", "en", "ja"] as const) {
    cards.edit(owner, { subject, title: "My title" });
    await organize("Suggestion A");
    let writes = 0;
    const ui = await openCard(async (path, { body }) => {
      const recent = { receipts: [], total: 0 };
      if (path.includes("/receipts?")) return recent;
      if (!body) return { ...cards.list(owner, {}), recent };
      assert.ok(path.endsWith("/edit"));
      writes++;
      return cards.edit(owner, body);
    }, locale);
    const brief = () => ui.list.find(n => n.dataset.knowledgeField === "brief")!;
    const adopt = () => ui.list.find(n => n.dataset.knowledgeAdopt === "title")!.dispatch("click");
    const shows = (proposal: string) => ui.list.find(n => n.textContent.includes(proposal));
    assert.ok(shows("Suggestion A"));
    const draft = "My  note\n   🍵";
    brief().value = draft;
    brief().dispatch("input");
    cards.edit(owner, { subject, title: "Second  title" });
    await organize("Suggestion B");
    adopt();
    await settle();
    assert.equal(stored().title, "Second  title");
    assert.deepEqual(stored().edited, ["title"]);
    const error = ui.at("[data-knowledge-error]");
    assert.equal(error.hidden, false);
    assert.equal(error.textContent, pageText(locale)("workbench.knowledge.error.suggestion-changed"));
    assert.equal(brief().value, draft);

    ui.refresh();
    await settle();
    assert.equal(writes, 1);
    assert.equal(ui.field().value, "Second  title");
    assert.ok(shows("Suggestion B"));
    assert.equal(brief().value, draft);
    assert.equal(error.hidden, true);
    adopt();
    await settle();
    assert.equal(writes, 2);
    assert.equal(stored().title, "Suggestion B");
    assert.deepEqual(stored().edited, []);
    assert.equal(brief().value, draft);
  }
});
