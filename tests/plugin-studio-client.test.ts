import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { AGENT_STUDIO_CLIENT_FACTORY_SCRIPT, type StudioDraft } from "@molis-ai/molis-work-plugin-studio";
import type { UiConfirmOptions } from "@molis-ai/molis-work-contracts/platform/ui";
import { pageTextScript } from "./fixtures/page-text.js";

// P1-22: Plugin Studio browser client behavioral regressions:
// 1. Initial load failure shows an error state with retry (never disguised as empty drafts), and retry recovers.
// 2. Action failures are caught and surfaced visibly in feedback/toast (no silent unhandled rejections).
// 3. Switching drafts while an async action (preview/build) is in flight never lets the stale draft overwrite the new draft's DOM.
// 4. Delete-draft confirmation passes `UiConfirmOptions` with `tone: "danger"` and an explicit verb `confirmLabel` (C-08).

class FakeElement {
  #text = "";
  get textContent() { return this.#text; }
  set textContent(value: string) { this.#text = value; this.children = []; }
  hidden = false;
  disabled = false;
  value = "";
  className = "";
  type = "";
  href = "";
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: FakeElement[] = [];
  readonly #parts = new Map<string, FakeElement>();
  readonly #listeners = new Map<string, Array<(event: { preventDefault(): void }) => unknown>>();
  part(selector: string): FakeElement {
    if (!this.#parts.has(selector)) this.#parts.set(selector, new FakeElement());
    return this.#parts.get(selector)!;
  }
  querySelector(selector: string): FakeElement | null {
    if (selector === "[data-agent-studio]") return this;
    return this.part(selector);
  }
  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) if (node instanceof FakeElement) this.children.push(node);
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.children = [...nodes];
  }
  setAttribute(name: string, value: string): void { this.attrs[name] = value; }
  removeAttribute(name: string): void { delete this.attrs[name]; }
  addEventListener(type: string, listener: (event: { preventDefault(): void }) => unknown): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }
  async fire(type: string): Promise<void> {
    for (const listener of this.#listeners.get(type) ?? []) await listener({ preventDefault() {} });
  }
  focus(): void {}
  findByData(key: string, value?: string): FakeElement | undefined {
    if (this.dataset[key] !== undefined && (value === undefined || this.dataset[key] === value)) return this;
    for (const child of this.children) {
      const hit = child.findByData(key, value);
      if (hit) return hit;
    }
    return undefined;
  }
}

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise<void>(resolve => setImmediate(resolve));
};

function mountStudio(
  invokeAction: (ref: { provider_id: string; capability_id: string }, input: Record<string, unknown>) => Promise<unknown>,
  confirmImpl: (arg: unknown) => Promise<boolean> = async () => true,
) {
  const root = new FakeElement();
  const document = {
    createElement: () => new FakeElement(),
    querySelector: () => null,
    documentElement: { lang: "zh" },
  };
  const toasts: Array<{ message: string; isError?: boolean }> = [];
  const confirmCalls: unknown[][] = [];
  const controller = new AbortController();
  const ctx: Record<string, unknown> = {
    document,
    location: { origin: "http://127.0.0.1:4207" },
    URL,
    DOMException,
    molisWorkRequest: { text: (error: unknown, fallback?: string) => (error instanceof Error && error.message ? error.message : fallback ?? "") },
  };
  ctx.globalThis = ctx;
  const mount = vm.runInNewContext(`${pageTextScript("zh", "plugin-builder")}\n(${AGENT_STUDIO_CLIENT_FACTORY_SCRIPT})`, ctx) as (host: unknown) => void;
  mount({
    root,
    scope: {
      signal: controller.signal,
      listen: (el: FakeElement, type: string, handler: (event: { preventDefault(): void }) => unknown) => el.addEventListener(type, handler),
      own: () => {},
    },
    invokeAction,
    confirm: (...args: unknown[]) => {
      confirmCalls.push(args);
      return confirmImpl(args[0]);
    },
    showToast: (message: string, isError?: boolean) => { toasts.push({ message, isError }); },
    packageInstall: async () => ({ status: "cancelled" }),
  });
  return {
    root,
    toasts,
    confirmCalls,
    draftsList: root.part("[data-studio-drafts]"),
    emptyView: root.part("[data-studio-empty]"),
    detailView: root.part("[data-studio-detail]"),
    titleEl: root.part("[data-studio-title]"),
    buildBtn: root.part("[data-studio-build]"),
    previewBtn: root.part("[data-studio-preview]"),
    deleteBtn: root.part("[data-studio-delete]"),
    feedbackEl: root.part("[data-studio-feedback]"),
    previewBody: root.part("[data-studio-preview-body]"),
    openPreviewLink: root.part("[data-studio-open-preview]"),
  };
}

const DRAFT_A: StudioDraft = {
  build_uuid: "draft-a",
  plugin_uuid: "11111111-1111-4111-8111-111111111111",
  title: "Draft Alpha",
  created_at: "2026-12-13T00:00:00Z",
  updated_at: "2026-12-13T00:00:00Z",
};
const DRAFT_B: StudioDraft = {
  build_uuid: "draft-b",
  plugin_uuid: "22222222-2222-4222-8222-222222222222",
  title: "Draft Beta",
  created_at: "2026-12-13T00:01:00Z",
  updated_at: "2026-12-13T00:01:00Z",
};

test("P1-22: load failure shows an explicit error and retry button instead of empty drafts, and retry recovers", async () => {
  let attempts = 0;
  const page = mountStudio(async ref => {
    assert.equal(ref.capability_id, "plugin_builder.drafts.list");
    attempts += 1;
    if (attempts === 1) throw new Error("后端暂不可用");
    return { drafts: [DRAFT_A] };
  });
  await flush();
  const errorBox = page.draftsList.findByData("studioLoadError", "true");
  assert.ok(errorBox, "initial load failure must render load error box");
  assert.equal(page.draftsList.findByData("studioEmptyDrafts"), undefined, "load failure must not be disguised as empty state");
  assert.equal(page.emptyView.dataset.tone, "warn");
  assert.match(page.emptyView.textContent, /后端暂不可用/u);

  const retryBtn = page.draftsList.findByData("studioRetry", "true");
  assert.ok(retryBtn, "load error must offer a retry button");
  await retryBtn.fire("click");
  await flush();
  assert.equal(attempts, 2);
  assert.equal(page.draftsList.findByData("studioLoadError"), undefined);
  assert.equal(page.titleEl.textContent, "Draft Alpha");
  assert.equal(page.detailView.hidden, false);
});

test("P1-22: action errors are caught visibly and stale async responses cannot overwrite a newly selected draft", async () => {
  const previewA = Promise.withResolvers<unknown>();
  const buildA = Promise.withResolvers<unknown>();
  const page = mountStudio(async (ref, input) => {
    if (ref.capability_id === "plugin_builder.drafts.list") return { drafts: [DRAFT_A, DRAFT_B] };
    if (ref.capability_id === "plugin_builder.sandbox.preview" && input.build_uuid === "draft-a") return previewA.promise;
    if (ref.capability_id === "plugin_builder.build" && input.build_uuid === "draft-a") return buildA.promise;
    if (ref.capability_id === "plugin_builder.build" && input.build_uuid === "draft-b") throw new Error("沙盒构建异常");
    throw new Error(`unexpected call ${ref.capability_id}`);
  });
  await flush();
  assert.equal(page.titleEl.textContent, "Draft Alpha");

  // Start preview on Draft A, then switch to Draft B before Draft A's preview resolves.
  await page.previewBtn.fire("click");
  const rowB = page.draftsList.findByData("studioDraftRow", "draft-b");
  assert.ok(rowB);
  await rowB.fire("click");
  assert.equal(page.titleEl.textContent, "Draft Beta");

  previewA.resolve({
    ok: true,
    has_client: true,
    preview_url: "/sandbox/draft-a/preview",
    client_url: "/sandbox/draft-a/client.js",
    actions: [{ capability_id: "alpha.action" }],
    problems: [],
  });
  await flush();
  assert.equal(page.titleEl.textContent, "Draft Beta");
  assert.equal(page.openPreviewLink.hidden, true, "stale Draft A preview must not attach preview link to Draft B");
  assert.equal(page.openPreviewLink.dataset.previewUrl, undefined);
  assert.equal(page.feedbackEl.hidden, true, "stale Draft A preview must not overwrite Draft B feedback");

  // Failed action on current draft shows visible warn feedback instead of silently rejecting.
  await page.buildBtn.fire("click");
  await flush();
  assert.equal(page.feedbackEl.hidden, false);
  assert.equal(page.feedbackEl.dataset.tone, "warn");
  assert.match(page.feedbackEl.textContent, /沙盒构建异常/u);

  // Switch back to Draft A, trigger build, switch to Draft B, and reject Draft A's build:
  // the late error goes to toast rather than clobbering Draft B's feedback bar.
  const rowA = page.draftsList.findByData("studioDraftRow", "draft-a")!;
  await rowA.fire("click");
  await page.buildBtn.fire("click");
  await page.draftsList.findByData("studioDraftRow", "draft-b")!.fire("click");
  buildA.reject(new Error("Draft A 延迟失败"));
  await flush();
  assert.equal(page.feedbackEl.hidden, true, "stale Draft A error must not overwrite Draft B feedback");
  assert.ok(page.toasts.some(toast => toast.isError === true && toast.message.includes("Draft A 延迟失败")));
});

test("P1-22 C-08: delete draft calls host.confirm with UiConfirmOptions (tone='danger' and explicit verb confirmLabel)", async () => {
  const deleted: string[] = [];
  const page = mountStudio(async (ref, input) => {
    if (ref.capability_id === "plugin_builder.drafts.list") {
      return { drafts: deleted.includes("draft-a") ? [] : [DRAFT_A] };
    }
    if (ref.capability_id === "plugin_builder.drafts.delete") {
      deleted.push(String(input.build_uuid));
      return { removed: true };
    }
    throw new Error(`unexpected ${ref.capability_id}`);
  });
  await flush();
  await page.deleteBtn.fire("click");
  await flush();

  assert.equal(page.confirmCalls.length, 1);
  assert.equal(page.confirmCalls[0]!.length, 1, "host.confirm takes a single UiConfirmOptions argument, not positional strings");
  const options = page.confirmCalls[0]![0] as UiConfirmOptions;
  assert.equal(typeof options, "object");
  assert.equal(options.tone, "danger");
  assert.ok(options.title && options.title.length > 0);
  assert.ok(options.body?.includes("Draft Alpha"));
  assert.ok(options.confirmLabel && options.confirmLabel.length > 0, "explicit danger verb label must be passed");
  assert.deepEqual(deleted, ["draft-a"]);
});
