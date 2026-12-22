import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";

/**
 * C-08 on the risk page: closing a risk permanently deletes its review task and that task's conversation, so the page asks first, also
 * when it could not read whether there is a review. Driven through the page's own entry and its buttons.
 */

type Answer = { state: "ok" | "unavailable"; review: { task_id: string; at: string; state: "scheduled"; focus: string; last_run_at: null; result: null; failure: null } | null };
type RiskClient = (host: unknown) => void;
let client: Promise<RiskClient> | undefined;
let bundleDirectory: string | undefined;
function loadClient(): Promise<RiskClient> {
  return client ??= (async () => {
    bundleDirectory = mkdtempSync(join(tmpdir(), "risk-close-confirm-"));
    process.once("exit", () => { if (bundleDirectory) rmSync(bundleDirectory, { recursive: true, force: true }); });
    const path = join(bundleDirectory, "client.mjs");
    const bundled = buildSync({ entryPoints: [fileURLToPath(new URL("../plugins/native/risk/src/browser/factory.ts", import.meta.url))],
      bundle: true, format: "esm", platform: "browser", write: false, define: { RISK_CSS: '""' } });
    writeFileSync(path, bundled.outputFiles[0]!.text);
    return (await import(pathToFileURL(path).href) as { default: RiskClient }).default;
  })();
}

const settle = async () => { for (let turn = 0; turn < 4; turn++) await new Promise(resolve => setImmediate(resolve)); };
/** The page's words stay their keys, so an assertion names which sentence was asked and not how it reads. */
const words = Object.assign((key: string) => key, { text: (key: string) => key });

/** Opens one risk's record. `reviews` answers each read of its review in turn (the last one from then on); an Error is a read that failed. */
async function openRisk(t: TestContext, reviews: ReadonlyArray<Answer | Error>) {
  const calls: string[] = [], asked: Array<{ title: string; body: string; confirmLabel: string }> = [];
  let answerConfirm = false, reads = 0;
  class Element {
    innerHTML = "";
    readonly dataset: Record<string, string> = {};
    querySelector(): Element | null { return null; }
    querySelectorAll(): Element[] { return []; }
    contains() { return true; }
    appendChild() {}
    append() {}
    remove() {}
    addEventListener() {}
    dispatchEvent() { return true; }
    setAttribute() {}
  }
  const body = new Element(), root = Object.assign(new Element(), { querySelector: () => body });
  const globals: Record<string, unknown> = {
    t: words, format: { date: (at: string) => at }, HTMLElement: Element, HTMLInputElement: class {}, HTMLTextAreaElement: class {},
    CSS: { escape: (value: string) => value }, window: {}, molisWorkRequest: { show: () => {}, toast: () => {}, text: () => "failed" },
    document: { activeElement: null, createElement: () => new Element() },
  };
  const before = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const restoreText = installTextForTest({ locale: "zh", packs: chinesePagePacks("risk") });
  t.after(() => {
    restoreText();
    for (const [key, previous] of before) if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key);
  });

  const listeners = new Map<unknown, Map<string, (event: unknown) => void>>();
  const risk = { risk_id: "risk-1", title: "Supplier may slip", statement: "What may happen.", impact: "high", likelihood: "medium", treatment: "",
    owner_name: "", status: "open", revision: 1, created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z", closed_at: null };
  const scope = {
    alive: true, signal: new AbortController().signal, own: () => () => {},
    listen: (target: unknown, type: string, handler: (event: unknown) => void) => {
      listeners.set(target, (listeners.get(target) ?? new Map()).set(type, handler));
      return () => {};
    },
  };
  (await loadClient())({
    root, side: true, mountPluginClient: () => scope, showToast: () => {}, readRefusal: () => "", openItem: () => {},
    drafts: { read: async () => null, compareAndSwap: async () => true, write: async () => {} },
    view: { surfaceSlot: () => ({ dispose: () => {} }) },
    confirm: async (question: { title: string; body: string; confirmLabel: string }) => { asked.push(question); return answerConfirm; },
    invokeAction: async ({ capability_id }: { capability_id: string }) => {
      calls.push(capability_id);
      if (capability_id === "risk.get") return { risk, links: [], events: [] };
      if (capability_id === "risk.status.set") return { risk: { ...risk, status: "closed" } };
      assert.equal(capability_id, "risk.review.get");
      const answer = reviews[Math.min(reads++, reviews.length - 1)]!;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  listeners.get(root)!.get("molis-work:select-item")!({ detail: { itemId: risk.risk_id }, preventDefault: () => {} });
  await settle();
  const button = { dataset: { rkAct: "set-status", rkValue: "closed" }, matches: () => false, getAttribute: () => null };
  return {
    asked, calls,
    agree(yes: boolean) { answerConfirm = yes; },
    async close() {
      calls.length = 0;
      listeners.get(body)!.get("click")!({ target: { closest: (selector: string) => selector === "[data-rk-act]" ? button : null }, preventDefault: () => {} });
      await settle();
    },
  };
}

const failed = new Error("the review could not be read");
const scheduled: Answer = { state: "ok", review: { task_id: "task-1", at: "2026-12-24T09:00:00.000Z", state: "scheduled", focus: "", last_run_at: null, result: null, failure: null } };
const none: Answer = { state: "ok", review: null };

test("a review that could not be read twice is asked about before closing, and declining closes nothing", async t => {
  const page = await openRisk(t, [failed]);
  await page.close();
  assert.deepEqual(page.calls, ["risk.review.get"], "read once more, and nothing is closed without a yes");
  assert.deepEqual(page.asked, [{ title: "risk.close.unread-confirm-title", body: "risk.close.unread-confirm-body",
    confirmLabel: "risk.close.unread-confirm-action", cancelLabel: "risk.action.cancel", tone: "danger" }]);
  page.agree(true);
  await page.close();
  assert.ok(page.calls.includes("risk.status.set"));
});

test("a review found on the second read is asked about as a review", async t => {
  const page = await openRisk(t, [failed, scheduled]);
  await page.close();
  assert.deepEqual(page.asked.map(question => question.title), ["risk.close.review-confirm-title"]);
  assert.deepEqual(page.calls, ["risk.review.get"]);
});

for (const [name, reviews] of [["the first read said so", [none]], ["only the second read said so", [failed, none]]] as const) {
  test(`a risk with no review closes without a question when ${name}`, async t => {
    const page = await openRisk(t, reviews);
    await page.close();
    assert.deepEqual(page.asked, []);
    assert.ok(page.calls.includes("risk.status.set"));
  });
}
