import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { AGENT_STUDIO_CLIENT_FACTORY_SCRIPT, type StudioDraft } from "@molis-ai/molis-work-plugin-studio";
import type { UiConfirmOptions } from "@molis-ai/molis-work-contracts/platform/ui";
import { createUiFailureView } from "@molis-ai/molis-work-ui-host";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

// P1-22: Plugin Studio browser client behavioral regressions:
// 1. Initial load failure shows an error state with retry (never disguised as empty drafts), and retry recovers.
// 2. Action failures are caught and surfaced visibly in feedback/toast (no silent unhandled rejections).
// 3. Switching drafts while an async action (preview/build) is in flight never lets the stale draft overwrite the new draft's DOM.
// 4. Delete-draft confirmation passes `UiConfirmOptions` with `tone: "danger"` and an explicit verb `confirmLabel` (C-08).

const words = pageText("zh", "plugin-builder");
class FakeElement {
  readonly classList = new class extends Set<string> {
    toggle(name: string, force: boolean) {
      if (force) this.add(name); else this.delete(name);
      return force;
    }
  }();
  readonly style = { pointerEvents: "" };
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  closest(selector: string) { return this.getAttribute(selector.slice(1, -1)) === null ? null : this; }
  remove(): void {}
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
  append(...nodes: unknown[]): void {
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
    const found = this.dataset[key] ?? this.attrs["data-" + key];
    if (found !== undefined && (value === undefined || found === value)) return this;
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
  const view = createUiFailureView({
    createElement: document.createElement, readText: words, copy: async () => {}, setTimeout: () => 0, clearTimeout: () => {},
  });
  let click!: (event: { target: unknown }) => void;
  view.install({ documentElement: { dataset: {} }, addEventListener: (_, listener) => { click = listener; } });
  const ctx: Record<string, unknown> = {
    document,
    location: { origin: "http://127.0.0.1:4207" },
    URL,
    DOMException,
    molisWorkRequest: view,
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
    click,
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
    if (attempts === 1) throw Object.assign(new Error(words("plugin-builder.studio.load-failed")), { callId: "studio-list-42", recovery: "retry" });
    return { drafts: [DRAFT_A] };
  });
  await flush();
  const errorBox = page.draftsList.findByData("studioLoadError", "true");
  assert.ok(errorBox, "initial load failure must render load error box");
  assert.equal(page.draftsList.findByData("studioEmptyDrafts"), undefined, "load failure must not be disguised as empty state");
  assert.equal(page.emptyView.dataset.tone, "warn");
  assert.equal(page.emptyView.textContent, words("plugin-builder.studio.load-failed"));
  assert.ok(errorBox.findByData("molis-call-id", "studio-list-42"));

  const retryBtn = errorBox.findByData("molis-failure-step", "retry");
  assert.ok(retryBtn, "load error must offer a retry button");
  assert.equal(retryBtn.textContent, words("common.recovery.retry"));
  page.click({ target: retryBtn });
  await flush();
  assert.equal(attempts, 2);
  assert.equal(page.draftsList.findByData("studioLoadError"), undefined);
  assert.equal(page.titleEl.textContent, "Draft Alpha");
  assert.equal(page.detailView.hidden, false);
});

test("build leads until the selected draft has working output, and leads again after a failed rebuild", async () => {
  let builds = 0;
  const page = mountStudio(async (ref, input) => {
    if (ref.capability_id === "plugin_builder.drafts.list") return { drafts: [DRAFT_A, DRAFT_B] };
    assert.equal(ref.capability_id, "plugin_builder.build");
    assert.equal(input.build_uuid, DRAFT_A.build_uuid);
    return ++builds === 1 ? { ok: true } : { ok: false, errors: ["missing entry"] };
  });
  const next = () => [page.buildBtn, page.previewBtn].filter(button => button.classList.has("mw-btn--primary"));
  await flush();
  assert.deepEqual(next(), [page.buildBtn]);
  await page.buildBtn.fire("click");
  await flush();
  assert.deepEqual(next(), [page.previewBtn]);
  await page.draftsList.findByData("studioDraftRow", DRAFT_B.build_uuid)!.fire("click");
  assert.deepEqual(next(), [page.buildBtn]);
  await page.draftsList.findByData("studioDraftRow", DRAFT_A.build_uuid)!.fire("click");
  assert.deepEqual(next(), [page.previewBtn]);
  await page.buildBtn.fire("click");
  await flush();
  assert.equal(builds, 2);
  assert.deepEqual(next(), [page.buildBtn]);
  assert.equal(page.previewBtn.disabled, false, "a manual preview is still available");
});

test("P1-22: action errors are caught visibly and stale async responses cannot overwrite a newly selected draft", async () => {
  const previewA = Promise.withResolvers<unknown>();
  const buildA = Promise.withResolvers<unknown>();
  const page = mountStudio(async (ref, input) => {
    if (ref.capability_id === "plugin_builder.drafts.list") return { drafts: [DRAFT_A, DRAFT_B] };
    if (ref.capability_id === "plugin_builder.sandbox.preview" && input.build_uuid === "draft-a") return previewA.promise;
    if (ref.capability_id === "plugin_builder.build" && input.build_uuid === "draft-a") return buildA.promise;
    if (ref.capability_id === "plugin_builder.build" && input.build_uuid === "draft-b") throw Object.assign(new Error(words("plugin-builder.studio.action-failed")), { callId: "studio-build-12", recovery: "open_model_settings" });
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
  assert.equal(page.feedbackEl.textContent.trim(), words("plugin-builder.studio.action-failed"));
  assert.ok(page.feedbackEl.findByData("molis-call-id", "studio-build-12"));
  assert.equal(page.feedbackEl.findByData("molis-failure-step", "open_model_settings")?.attrs.href, "/settings/models");

  // Switch back to Draft A, trigger build, switch to Draft B, and reject Draft A's build:
  // the late error goes to toast rather than clobbering Draft B's feedback bar.
  const rowA = page.draftsList.findByData("studioDraftRow", "draft-a")!;
  await rowA.fire("click");
  await page.buildBtn.fire("click");
  await page.draftsList.findByData("studioDraftRow", "draft-b")!.fire("click");
  buildA.reject(Object.assign(new Error(words("plugin-builder.studio.action-failed")), { callId: "studio-late-13", recovery: "reconnect" }));
  await flush();
  assert.equal(page.feedbackEl.hidden, true, "stale Draft A error must not overwrite Draft B feedback");
  const toast = page.root.findByData("failureToast");
  assert.ok(toast);
  assert.ok(toast.classList.has("is-visible"));
  assert.equal(toast.textContent.trim(), words("plugin-builder.studio.action-failed"));
  assert.ok(toast.findByData("molis-call-id", "studio-late-13"));
  assert.equal(toast.findByData("molis-failure-step", "reconnect")?.attrs.href, "/settings/connections");
  assert.equal(page.toasts.length, 0);
});

test("Two drafts sharing both title and short ID stay distinct in a cancelled confirmation", async () => {
  const other = { ...DRAFT_B, title: DRAFT_A.title, plugin_uuid: "11111111-2222-4222-8222-222222222222" };
  const calls: string[] = [];
  const page = mountStudio(async ref => {
    calls.push(ref.capability_id);
    return { drafts: [DRAFT_A, other] };
  }, async () => false);
  await flush();
  await page.draftsList.findByData("studioDraftRow", other.build_uuid)!.fire("click");
  assert.ok(page.titleEl.textContent.includes(other.plugin_uuid));
  await page.deleteBtn.fire("click");
  await flush();
  const options = page.confirmCalls[0]![0] as UiConfirmOptions;
  assert.ok(options.body?.includes(other.plugin_uuid));
  assert.ok(!options.body?.includes(DRAFT_A.plugin_uuid));
  assert.ok(!calls.includes("plugin_builder.drafts.delete"));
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
