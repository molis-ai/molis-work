import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import type { KnowledgeCardRecord } from "@molis-ai/molis-work-contracts/services/knowledge";
import { pageText } from "./fixtures/page-text.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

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
  const savedGlobals = {
    document: (globalThis as { document?: unknown }).document,
    HTMLTextAreaElement: (globalThis as { HTMLTextAreaElement?: unknown }).HTMLTextAreaElement,
    t: (globalThis as { t?: unknown }).t,
    format: (globalThis as { format?: unknown }).format,
  };
  try {
    Object.assign(globalThis, {
      document: { createElement: (tag: string) => new DetailElement(tag) },
      HTMLTextAreaElement: class {},
      t: { text: (key: string) => key },
      format: { number: (n: number) => String(n), list: { text: (items: string[]) => items.join(", ") } },
    });
    const { renderDetail } = await import("../apps/workbench/src/browser/knowledge/settings-page.ts");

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
  } finally {
    Object.assign(globalThis, savedGlobals);
  }
});

for (const outcome of ["ready", "offline", "another filter", "undo", "more"]) {
  test("a list started before a card save cannot replace the confirmed title or later draft: " + outcome, async () => {
    const nodes = new Map<string, DetailElement>();
    const at = (selector: string) => {
      if (!nodes.has(selector)) nodes.set(selector, new DetailElement("div"));
      return nodes.get(selector)!;
    };
    const root = { isConnected: true, dataset: { project: "one" }, querySelector: at, querySelectorAll: () => [] };
    const stream = { readers: new Set(), rendered: new Set(), start() {}, stop() {} };
    let undo: (() => Promise<void>) | undefined;
    const window = Object.assign(new EventTarget(), {
      molisShellStreams: { get: () => stream },
      molisToast(_message: string, options: { undo?: () => Promise<void> }) { undo = options.undo; },
    });
    const document = Object.assign(new EventTarget(), { createElement: (tag: string) => new DetailElement(tag), querySelector: () => null });
    const state = at("[data-knowledge-filter=state]"), list = at("[data-knowledge-list]"), delayed = Promise.withResolvers<void>();
    state.value = "ready";
    let stored = { project_id: "one", subject: { kind: "page", id: "a" }, title: "Before", brief: "", keywords: [], outline: [], state: "ready", edited: [] };
    const next = { ...stored, subject: { kind: "page", id: "b" }, title: "Next page" };
    const reads: string[] = [], edits: string[] = [];
    const recent = { receipts: [], total: 0 };
    const request = async (path: string, { body }: { body?: { title: string } }) => {
      if (path.includes("/receipts?")) return recent;
      if (body) {
        assert.ok(path.endsWith("/edit"));
        edits.push(body.title);
        stored = { ...stored, title: body.title };
        return stored;
      }
      const cards = path.endsWith("state=failed") ? [] : [path.includes("offset=1") ? next : stored];
      reads.push(path);
      if (reads.length === 2) await delayed.promise;
      else if (reads.length === 3 && outcome === "offline") throw new Error("offline");
      return { cards, total: outcome === "more" ? 2 : cards.length, recent, quota: { limit_pieces: null, limit_chars: null, used_pieces: 0, used_chars: 0 } };
    };
    const { bindKnowledgeSettings } = browserModule("knowledge/settings-page", {
      window, document, HTMLElement: DetailElement, t: { text: pageText("zh") }, format: { number: String },
      molisWorkRequest: Object.assign(request, { show(node: DetailElement, e: Error) { node.textContent = e.message; }, text: (e: Error) => e.message }),
    }) as typeof import("../apps/workbench/src/browser/knowledge/settings-page.js");
    bindKnowledgeSettings(root as unknown as HTMLElement);
    await settle();
    const title = () => list.find(n => n.className === "knowledge-title");
    const field = () => list.find(n => n.dataset.knowledgeField === "title")!;
    const type = (value: string) => { field().value = value; field().dispatch("input"); };
    const refresh = () => at("[data-knowledge-refresh]").dispatch("click");
    title()!.dispatch("click");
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
      assert.ok(undo);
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
