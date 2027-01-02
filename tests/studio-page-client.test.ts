import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { runInThisContext } from "node:vm";
import "./fixtures/studio-page-words.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { AGENT_STUDIO_CLIENT_FACTORY_SCRIPT, renderAgentStudio } from "@molis-ai/molis-work-plugin-studio";
import { MiniElement } from "./fixtures/mini-element.js";

// Batch 114-2, decided 2027-01-01: nobody but the person goes to what is really theirs. Here the whole page runs, as it is shipped: what it does as it is
// loaded, loaded again and left, and as they agree to use what they made. What stands beside the conversation by itself is in studio-space-page.test.ts.

installTextForTest({ locale: "en", packs: [] });
const join = (items: readonly string[]) => items.join();
Object.assign(globalThis, { format: { date: String, number: String, list: Object.assign(join, { text: join }) } });
Object.defineProperty(MiniElement.prototype, "ownerDocument", { get: () => document });
const settle = async () => { for (let turn = 0; turn < 12; turn += 1) await new Promise<void>(done => setImmediate(done)); };

/** A Host with one draft that is built, and the browser's own shelf: both outlast the page. */
function world(t: TestContext) {
  const held = ["document", "window", "matchMedia", "MutationObserver", "ResizeObserver", "molisWorkRequest"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  class Watches { observe() {} disconnect() {} }
  Object.assign(globalThis, { document: { createElement: (tag: string) => new MiniElement(tag), activeElement: null, addEventListener() {}, removeEventListener() {} }, window: globalThis, matchMedia: () => ({ matches: true }), MutationObserver: Watches, ResizeObserver: Watches, molisWorkRequest: { show: (_at: unknown, error: unknown) => { h.told.push(error); }, toast: (_at: unknown, error: unknown) => { h.told.push(error); } } });
  t.after(() => { for (const [name, was] of held) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); });
  const draft = { build_uuid: "b", plugin_uuid: "p", title: "Expenses", created_at: "2027-01-01T00:00:00Z", updated_at: "2027-01-01T00:00:00Z" }, shelf = new Map<string, string>(), asked: string[] = [], refused = new Set<string>();
  /** `told`: what the page said went wrong. */
  const h = { shelf, asked, refused, told: [] as unknown[], installed: null as { trial: boolean } | null, copy: null as string | null, drafts: [draft] };
  const answers: Record<string, (input: { space?: string }) => unknown> = {
    "drafts.list": () => ({ drafts: h.drafts }), "drafts.get": () => ({ draft, installed: h.installed && { ...h.installed, content: "c", current: true, version: "1", renewal: null, found: null, tables_waiting: 0, tables_replacing: [], tables_untaken: [] } }),
    "drafts.delete": () => { h.drafts = []; return {}; }, "session.get": () => ({ session: null, waits: null, resting: false, stopped: false }), "plan.get": () => ({ plan: null, chosen: {}, choose_again: false }),
    "requirements.get": () => ({ version: "1", look: null, drawn: [], requirements: [] }), "builds.list": () => ({ builds: [{ kept_id: 1, version: "1", created_at: "2027-01-01T00:00:00Z", words: null, own: true, views: [], actions: [] }] }),
    "earlier.get": () => ({ earlier: null, follow: [] }), "uses.read": () => ({ from: "installed", uses: [], offers: [] }), package: () => ({ bundle: {} }), "tables.move": () => ({ sheets: [] }),
    "sandbox.preview": () => ({ ok: true, problems: [], version: "1", has_client: true, preview_url: "/start", actions: [], views: [] }),
    "spaces.list": () => ({ spaces: ["trip", "personal"].map(space => ({ space, name: space, uses: [], ...(h.copy === space ? { stands: true } : {}) })) }),
    "spaces.try": ({ space }) => { h.copy = space!; return { ok: true, problems: [], version: "1", has_client: true, preview_url: `/${space}`, actions: [], views: [], beside: [] }; },
    "spaces.leave": ({ space }) => { if (h.copy === space) h.copy = null; return { ok: true }; },
  };
  const drafts = {
    read: async (key: string) => shelf.get(key) ?? null, write: async (key: string, value: string | null) => { if (value === null) shelf.delete(key); else shelf.set(key, value); },
    compareAndSwap: async (key: string, expected: string | null, value: string | null) => { const is = (shelf.get(key) ?? null) === expected; if (is) await drafts.write(key, value); return is; },
  };
  /** The page as it is loaded, with what was open on it. */
  const load = async () => {
    const root = new MiniElement("body"), life = new AbortController(), ends: (() => void)[] = [], shown = new Set<string>();
    root.innerHTML = renderAgentStudio();
    let heard: () => unknown = () => undefined;
    const host = {
      root, drafts, interaction: {}, openPlugin() {}, showToast() {}, confirm: async () => true, packageInstall: async () => { h.installed = { trial: true }; return { status: "installed" }; },
      scope: { signal: life.signal, alive: true, visible: true, own: (end: () => void) => { ends.push(end); }, whenVisible: (run: () => void) => { run(); }, frame: (run: () => void) => { setImmediate(run); }, listen() {} },
      onRefresh: (run: () => unknown) => { heard = run; return () => undefined; }, receipts: { line: () => null, release() {} }, runs: { follow: () => () => undefined }, boards: { follow: () => () => undefined },
      invokeAction: async ({ capability_id }: { capability_id: string }, input: { space?: string }) => {
        const action = capability_id.replace("plugin_builder.", "");
        asked.push(action);
        if (refused.has(action) || !answers[action]) throw Object.assign(new Error(`${action} is not answered`), { code: "host.closed", status: 503 });
        return answers[action](input);
      },
      view: { embed: (_place: MiniElement, { sandbox, surface }: { sandbox?: string; surface?: string }) => { const at = sandbox ?? `plugin ${surface}`; shown.add(at); return { ready: Promise.resolve(), dispose: () => { shown.delete(at); }, mark: async () => null }; } },
    };
    (runInThisContext(`(${AGENT_STUDIO_CLIENT_FACTORY_SCRIPT.replace(/;\s*$/u, "")})`) as (host: unknown) => void)(host);
    await settle();
    return {
      root, stands: () => [...shown], refresh: async () => { heard(); await settle(); },
      press: async (selector: string) => { const button = root.querySelector(selector); assert.ok(button, `${selector} is there`); button.click(); await settle(); },
      gone: () => { life.abort(); for (const end of ends) end(); },
    };
  };
  return Object.assign(h, { load });
}
const OPEN = "[data-act=open]", pick = (value: string) => ["[data-act=data]", `[data-act=use][data-value=${value}]`];

test("a page that is loaded again while the Host does not answer finds the copy the next time, and is never on what is really theirs instead", async t => {
  const h = world(t);
  h.installed = { trial: false };
  let page = await h.load();
  await page.press(OPEN);
  assert.deepEqual(page.stands(), ["plugin p"], "they opened it themselves, and it is in use");
  for (const button of pick("trip")) await page.press(button);
  assert.deepEqual(page.stands(), ["/trip"]);
  for (const silent of [["drafts.get"], ["spaces.list", "drafts.get"]]) {
    page.gone();
    for (const action of silent) h.refused.add(action);
    page = await h.load();
    assert.deepEqual([page.stands(), page.root.querySelector("[data-studio-start]")!.hidden], [[], false], "the draft could not be read");
    page.gone();
    h.refused.clear();
    page = await h.load();
    // What could not be said to stand is not gone back to; what was only not read is.
    assert.deepEqual([page.stands(), h.asked.includes("spaces.leave")], [[silent.length === 1 ? "/trip" : "/start"], false], silent.join());
  }
  assert.equal(h.told.length, 2, "nothing else went wrong");
  // Left and opened again, it is what they use.
  await page.press("[data-act=home]");
  await page.press(OPEN);
  assert.deepEqual(page.stands(), ["plugin p"]);
  page.gone();
  page = await h.load();
  assert.deepEqual(page.stands(), ["plugin p"], "which is what it is on as it is loaded again");
  await page.press("#as-more [data-act=delete]");
  assert.deepEqual([...h.shelf.keys()].filter(key => key.startsWith("studio-data")), []);
  page.gone();
});

test("what is installed elsewhere does not take the page along, and what they agree to on the page does", async t => {
  for (const from of ["start", "trip"]) {
    const h = world(t), page = await h.load(), at = `/${from}`;
    await page.press(OPEN);
    assert.deepEqual(page.stands(), ["/start"]);
    if (from === "trip") for (const button of pick("trip")) await page.press(button);
    h.installed = { trial: true };
    await page.refresh();
    assert.deepEqual(page.stands(), [at]);
    h.installed = null;
    await page.refresh();
    await page.press("[data-act=try]");
    assert.deepEqual([page.stands(), h.asked.includes("tables.move")], [["plugin p"], true], from);
    page.gone();
  }
});
