import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import type { KnowledgeCardRecord } from "@molis-ai/molis-work-contracts/services/knowledge";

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
