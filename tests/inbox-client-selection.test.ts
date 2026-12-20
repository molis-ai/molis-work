import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { chinesePagePacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";

interface DetailStub {
  dataset: { inboxDetail: string };
  hidden: boolean;
}

interface ToastRecord {
  message: string;
  options: unknown;
}

interface MountedInboxClient {
  root: EventTarget & {
    dataset: Record<string, string>;
    innerHTML: string;
    isConnected: boolean;
    ownerDocument: EventTarget & { documentElement: { lang: string } };
    querySelector(selector: string): unknown;
    querySelectorAll(selector: string): unknown[];
  };
  workspace: { hidden: boolean };
  details: Map<string, DetailStub>;
  unreadable: Array<{ itemId: unknown; bubbles: boolean }>;
  toasts: ToastRecord[];
  setReadOutcome(next: () => Promise<unknown>): void;
  triggerRefresh(): Promise<void>;
}

function mountInboxClient(initialEntryKeys: readonly string[] = ["entry-1"]): MountedInboxClient {
  const document = Object.assign(new EventTarget(), { documentElement: { lang: "zh" } });
  const workspace = { hidden: true };
  const details = new Map<string, DetailStub>(
    initialEntryKeys.map(key => [key, { dataset: { inboxDetail: key }, hidden: true }]),
  );
  const root = Object.assign(new EventTarget(), {
    dataset: {} as Record<string, string>,
    innerHTML: "",
    isConnected: true,
    ownerDocument: document,
    querySelector(selector: string) {
      if (selector === "[data-inbox-stage-workspace]") return workspace;
      const match = /^\[data-inbox-detail="([^"]+)"\]$/u.exec(selector);
      return match ? details.get(match[1]!) ?? null : null;
    },
    querySelectorAll(selector: string) {
      if (selector === "[data-inbox-detail]") return [...details.values()];
      return [];
    },
  });

  const unreadable: Array<{ itemId: unknown; bubbles: boolean }> = [];
  root.addEventListener("molis-work:item-unreadable", event => {
    const custom = event as CustomEvent<{ itemId?: unknown }>;
    unreadable.push({ itemId: custom.detail?.itemId, bubbles: event.bubbles });
  });

  const toasts: ToastRecord[] = [];
  let onRefreshHandler: ((event: { signal: AbortSignal; target?: unknown }) => Promise<void>) | undefined;
  let readOutcome: () => Promise<unknown> = async () => ({ data: { entries: [], subjects: [], judgments: [] } });

  const script = `${pageTextScriptForPacks("zh", chinesePagePacks("inbox"))}\n(${pageClientScript("inbox")})`;
  const factory = runInNewContext(script, {
    AbortController,
    AbortSignal,
    CustomEvent,
    DOMException,
    URLSearchParams,
    document,
    CSS: { escape: (value: string) => value },
    sessionStorage: { getItem: () => null, setItem() {} },
    molisWorkRequest: Object.assign(async () => ({ items: [], next_cursor: null }), {
      text: (failure: unknown) => {
        if ((failure as { name?: string } | null)?.name === "AbortError") return "";
        return failure instanceof Error ? failure.message : String(failure);
      },
      show: () => {},
    }),
  }) as (host: Record<string, unknown>) => void;

  factory({
    view: {
      initial: { data: { entries: [], subjects: [], judgments: [] } },
      readData: () => readOutcome(),
      surfaceSlot: () => ({ ready: Promise.resolve(), dispose() {} }),
    },
    root,
    scope: {
      alive: true,
      visible: true,
      signal: new AbortController().signal,
      assertCurrent() {},
      own() {},
      frame() {},
      whenVisible(start: (signal: AbortSignal) => void) {
        start(new AbortController().signal);
      },
    },
    onRefresh(handler: (event: { signal: AbortSignal; target?: unknown }) => Promise<void>) {
      onRefreshHandler = handler;
      return () => {};
    },
    route: (path: string) => path,
    pluginRoute: (path: string) => path,
    openItem() {},
    openPlugin() {},
    surfaceFor: () => null,
    invokeAction: async () => ({ entries: [], subjects: [], judgments: [] }),
    showToast(message: string, options: unknown) {
      toasts.push({ message, options });
    },
  });

  assert.ok(onRefreshHandler, "inboxClient must register an onRefresh handler");

  return {
    root,
    workspace,
    details,
    unreadable,
    toasts,
    setReadOutcome(next) {
      readOutcome = next;
    },
    async triggerRefresh() {
      await onRefreshHandler!({ signal: new AbortController().signal });
    },
  };
}

test("Inbox client emits molis-work:item-unreadable for missing/deleted select-item and opens existing entries cleanly", () => {
  const mounted = mountInboxClient(["entry-1"]);

  // Selecting a missing item emits molis-work:item-unreadable and does not open an empty workspace.
  const missingEvent = new CustomEvent("molis-work:select-item", { cancelable: true, detail: { itemId: "missing-entry" } });
  mounted.root.dispatchEvent(missingEvent);
  assert.equal(missingEvent.defaultPrevented, true);
  assert.deepEqual(mounted.unreadable, [{ itemId: "missing-entry", bubbles: true }]);
  assert.equal(mounted.root.dataset.expanded, "false");
  assert.equal(mounted.workspace.hidden, true);

  // Selecting an existing item opens its detail without emitting molis-work:item-unreadable.
  const validEvent = new CustomEvent("molis-work:select-item", { cancelable: true, detail: { itemId: "entry-1" } });
  mounted.root.dispatchEvent(validEvent);
  assert.equal(validEvent.defaultPrevented, true);
  assert.equal(mounted.unreadable.length, 1);
  assert.equal(mounted.root.dataset.expanded, "true");
  assert.equal(mounted.workspace.hidden, false);
  assert.equal(mounted.details.get("entry-1")!.hidden, false);

  // Collapsing hides the detail pane without emitting molis-work:item-unreadable.
  const collapseEvent = new CustomEvent("molis-work:select-item", { cancelable: true, detail: { itemId: null } });
  mounted.root.dispatchEvent(collapseEvent);
  assert.equal(mounted.root.dataset.expanded, "false");
  assert.equal(mounted.workspace.hidden, true);
  assert.equal(mounted.details.get("entry-1")!.hidden, true);
  assert.equal(mounted.unreadable.length, 1);

  // Once the entry is deleted, selecting its stale id emits molis-work:item-unreadable.
  mounted.details.delete("entry-1");
  const deletedEvent = new CustomEvent("molis-work:select-item", { cancelable: true, detail: { itemId: "entry-1" } });
  mounted.root.dispatchEvent(deletedEvent);
  assert.equal(deletedEvent.defaultPrevented, true);
  assert.deepEqual(mounted.unreadable, [
    { itemId: "missing-entry", bubbles: true },
    { itemId: "entry-1", bubbles: true },
  ]);
  assert.equal(mounted.root.dataset.expanded, "false");
  assert.equal(mounted.workspace.hidden, true);
});

test("Inbox client suppresses AbortError (DOMException and plain Error) and actions.cancelled via SDK isAbort/codeOf without popping an error toast", async () => {
  const mounted = mountInboxClient(["entry-1"]);

  // 1. Standard DOMException AbortError.
  mounted.setReadOutcome(async () => {
    throw new DOMException("View changed", "AbortError");
  });
  await mounted.triggerRefresh();
  assert.equal(mounted.toasts.length, 0, "DOMException AbortError must not pop an error toast");

  // 2. Plain/cross-realm Error with name === "AbortError" (not instanceof DOMException).
  mounted.setReadOutcome(async () => {
    const cancelled = new Error("cancelled");
    cancelled.name = "AbortError";
    throw cancelled;
  });
  await mounted.triggerRefresh();
  assert.equal(mounted.toasts.length, 0, "plain AbortError must be suppressed via SDK isAbort");

  // 3. Error carrying both AbortError name and actions.cancelled code.
  mounted.setReadOutcome(async () => {
    const cancelled = Object.assign(new Error("cancelled"), { name: "AbortError", code: "actions.cancelled" });
    throw cancelled;
  });
  await mounted.triggerRefresh();
  assert.equal(mounted.toasts.length, 0, "AbortError with actions.cancelled must not pop an error toast");

  // 4. Server/action error carrying code === "actions.cancelled" with ordinary Error name.
  mounted.setReadOutcome(async () => {
    const cancelled = Object.assign(new Error("Action cancelled"), { code: "actions.cancelled" });
    throw cancelled;
  });
  await mounted.triggerRefresh();
  assert.equal(mounted.toasts.length, 0, "actions.cancelled error must not pop an error toast");

  // 5. Genuine failure still surfaces an error toast.
  mounted.setReadOutcome(async () => {
    throw new Error("server failed");
  });
  await mounted.triggerRefresh();
  assert.equal(mounted.toasts.length, 1, "genuine failures must still report an error toast");
  const toast = mounted.toasts[0];
  assert.ok(toast);
  assert.match(toast.message, /server failed/u);
  assert.deepEqual({ ...(toast.options as Record<string, unknown>) }, { tone: "error" });
});
