import { CONTEXT_TOOLBAR_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { browserExport, browserModule } from "./fixtures/workbench-browser-module.js";

// RAC-1869–1871 (决定 91): what a "put it in" control (data-context-intake) carries goes on whole, however long: the frame bridge
// (browser/plugin-frame/pickers.ts, bundled here from its source), and the context bus's intake handler and starters (the shipped
// CONTEXT_ACTIONS_FACTORY_SCRIPT on a small page port). Only the entry's id, an ASCII identifier, is bounded.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { LINGGUANG_PLUGIN_ID } from "@molis-ai/molis-work-plugin-lingguang";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

const PANE_MESSAGES_SCRIPT = browserExport("shell/pane-messages", "paneMessages");
const CONTEXT_ACTIONS_FACTORY_SCRIPT = `(host) => ${browserExport("contextual/entry", "mount")}(host, (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}), ${browserExport("shell/pane-messages", "sideFrameFrom")})`;

const ORIGIN = "http://127.0.0.1:4173";
const GREEN = "\u{1F7E2}"; // two UTF-16 units
/** Words a page hands over: around the old cuts (200 and 4000 units), with two-unit characters, and an over-long paste. */
const WORDS: Array<[string, string]> = [
  ["a two-unit character across unit 200", "字".repeat(199) + GREEN + "尾"],
  ["a two-unit character across unit 4000", "字".repeat(3999) + GREEN + "尾"],
  ["only two-unit characters", GREEN.repeat(4000)],
  ["an over-long paste of 50000 characters", "长".repeat(50000)],
  ["half a character as a page could hand it over", "字".repeat(10) + "\ud83d"],
];
const FIELDS = ["title", "text"] as const;

// The frame bridge, bundled from its source: the shell's side of one frame. What the page posts goes through `pageIntake`; what it
// dispatches on the surface is kept.
const FRAME = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/pickers.ts", import.meta.url))],
  bundle: true, write: false, format: "iife", globalName: "Intake", platform: "browser", target: "es2022" }).outputFiles[0]!.text;
interface Detail { intake_id: string; id: string; title: string; text: string; receipt?: unknown }
function frameBridge(receipts?: unknown) {
  const asked: Detail[] = [], frame = {};
  class FakeEvent { constructor(readonly type: string, readonly init: { detail: Detail }) {} }
  const context = vm.createContext({ CustomEvent: FakeEvent, document: { activeElement: frame }, navigator: { userActivation: { isActive: true } } });
  vm.runInContext(FRAME, context);
  const pageIntake = vm.runInContext("Intake.pageIntake", context) as (scope: unknown, frame: unknown, root: unknown, consumeGesture?: () => boolean, receipts?: unknown) => (message: unknown) => void;
  const root = { dispatchEvent: (event: FakeEvent) => { asked.push(event.init.detail); return true; } };
  return { asked, post: pageIntake({ visible: true }, frame, root, () => true, receipts) };
}

// The page's context bus on a small port: what the shipped factory asks the Host (copied out of the vm as JSON), and the listeners it set
// on the document. A copy of `contextPage()` in security-invariants-pane-messages.test.ts without the side panel and the panes.
interface Focus { object: { title?: string }; targets: Array<{ text: string }> }
interface Request { path: string; body: { intake_id?: string; focus: Focus } }
function contextPage() {
  const requests: Request[] = [], timers: Array<() => void> = [], documentListeners: Record<string, Array<(event: unknown) => void>> = {};
  const element = (extra: Record<string, unknown> = {}): Record<string, unknown> => {
    const self: Record<string, unknown> = {
      hidden: true, textContent: "", className: "", dataset: {}, style: { setProperty() {} }, children: [], isConnected: true,
      classList: { toggle() {}, add() {}, remove() {}, contains: () => false }, setAttribute() {}, getAttribute: () => null, removeAttribute() {},
      toggleAttribute() {}, hasAttribute: () => false, matches: () => false, closest: () => null, contains: () => false, remove() {}, focus() {},
      append(...nodes: unknown[]) { (self.children as unknown[]).push(...nodes); }, replaceChildren(...nodes: unknown[]) { self.children = nodes; },
      querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
      getBoundingClientRect: () => ({ left: 0, right: 10, top: 0, bottom: 10, width: 10, height: 10 }), getClientRects: () => [{}], ...extra,
    };
    return self;
  };
  const top: Record<string, unknown> = { addEventListener() {}, dispatchEvent: () => true };
  top.parent = top;
  const document = {
    // The page has a project open (the shell writes data-project-id): a page choosing one reads no declared surfaces (#1811, N53).
    body: element({ append() {}, dataset: { projectId: "project-a" } }), documentElement: element(), activeElement: null, createElement: () => element(),
    querySelector: () => null, getElementById: () => null, dispatchEvent: () => true, querySelectorAll: () => [],
    addEventListener: (type: string, fn: (event: unknown) => void) => { (documentListeners[type] ||= []).push(fn); },
  };
  class PageElement {}
  const plan = { context_id: "ctx-1", primary: ["k"], more: [], candidates: [{ key: "k", title: "放进 Goal", available: true, source: { provider_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" } }] };
  const context = vm.createContext({
    window: top, document, location: { origin: ORIGIN, href: ORIGIN + "/projects/p/" }, innerWidth: 1440, innerHeight: 900,
    matchMedia: () => ({ matches: false }), getSelection: () => null, addEventListener() {}, MutationObserver: class { observe() {} },
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    CustomEvent: class { constructor(readonly type: string, readonly init: unknown) {} }, crypto: { randomUUID: () => "id" }, AbortController,
    HTMLIFrameElement: class {}, Element: PageElement, molisPlacement: { card() {} },
    molisWorkRequest: (path: string, options: { body?: unknown } = {}) => {
      requests.push({ path, body: JSON.parse(JSON.stringify(options.body ?? {})) as Request["body"] });
      if (path.endsWith("/surfaces")) return Promise.resolve({ surfaces: { [LINGGUANG_PLUGIN_ID]: { plugin_id: LINGGUANG_PLUGIN_ID, kind: "lingguang_spark" } } });
      if (path.endsWith("/create")) return Promise.resolve({ created: true, draft: { summary: "", title: "" } });
      return Promise.resolve(path.endsWith("/candidates") || path.endsWith("/judge") ? { plan, receipt: {} } : {});
    },
  });
  const factory = vm.runInContext(`${pageTextScript("zh")}\n(${CONTEXT_ACTIONS_FACTORY_SCRIPT})`, context) as (host: unknown) => unknown;
  factory({ translate: pageText("zh"), route: (path: string) => path, showToast() {}, paneMessages: vm.runInContext(PANE_MESSAGES_SCRIPT, context) });
  const settle = async () => { for (let round = 0; round < 6; round += 1) { await new Promise(resolve => setImmediate(resolve)); timers.splice(0).forEach(fn => fn()); } };
  const surface = { getAttribute: (name: string) => name === "data-work-surface" ? LINGGUANG_PLUGIN_ID : null };
  const control = Object.setPrototypeOf(element({ closest: (selector: string) => selector === "[data-work-surface]" ? surface : null }), PageElement.prototype);
  return {
    settle, asked: (path: string) => requests.filter(request => request.path === path),
    /** A "put it in" control on the lingguang surface asks the workbench (what the frame bridge, or a click on a control in the page, dispatches). */
    intake: (detail: Record<string, unknown>) => (documentListeners["molis:context-intake"] ?? []).forEach(fn => fn({ target: control, detail })),
    /** The Assistant asks for the starters of the object open now. */
    starters: (object: Record<string, unknown>) => (documentListeners["molis:assistant-starters-request"] ?? []).forEach(fn => fn({ detail: { context: object, request_id: "r1" } })),
  };
}

test("RAC-1869 the frame bridge hands a control's title and text on whole, however long", async t => {
  for (const field of FIELDS) for (const [name, given] of WORDS) await t.test(`${field}: ${name}`, () => {
    const { asked, post } = frameBridge();
    post({ type: "context-intake", intake_id: "todo", id: "spark-1", title: field === "title" ? given : "标题", text: field === "text" ? given : "正文" });
    assert.equal(asked.length, 1, "one request reaches the surface");
    assert.equal(asked[0]![field], given, `${field}: nothing is lost`);
    assert.equal(asked[0]![field === "title" ? "text" : "title"], field === "title" ? "正文" : "标题", "the other field is untouched");
  });
});

test("RAC-1869 the frame bridge still cuts intake_id at 40 units (an identifier, ASCII only) and sends nothing for an empty title or text", () => {
  const { asked, post } = frameBridge();
  post({ type: "context-intake", intake_id: "a".repeat(45), id: "spark-1" });
  assert.deepEqual([asked[0]!.intake_id, asked[0]!.id, asked[0]!.title, asked[0]!.text], ["a".repeat(40), "spark-1", "", ""]);
});

test("RAC-1870 the intake handler asks the Host to make it with the title and text whole", async t => {
  for (const field of FIELDS) for (const [name, given] of WORDS) await t.test(`${field}: ${name}`, async () => {
    const page = contextPage();
    page.intake({ intake_id: "todo", id: "spark-1", title: field === "title" ? given : "标题", text: field === "text" ? given : "正文" });
    await page.settle();
    const made = page.asked("/api/contextual/create");
    assert.equal(made.length, 1, "one request to make it");
    assert.equal(made[0]!.body.intake_id, "todo");
    assert.equal(field === "title" ? made[0]!.body.focus.object.title : made[0]!.body.focus.targets[0]!.text, given, `${field}: nothing is lost`);
  });
});


test("a confirmed intake opens the same target across a reload, without sharing the target or undo with the page", async () => {
  const values = new Map<string, string>(), frames: unknown[] = [], closed: (() => void)[] = [];
  const sessionStorage = { getItem: (k: string) => values.get(k), setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) };
  const registry = browserModule("plugin-frame/intake-receipts", { sessionStorage });
  const groups = new Map<string, Set<unknown>>();
  const attach = (scope: string) => {
    const peers = groups.get(scope) ?? new Set();
    groups.set(scope, peers);
    const peer = { port: { postMessage: (message: unknown) => frames.push(JSON.parse(JSON.stringify(message))) } };
    peers.add(peer);
    closed.push(() => { peers.delete(peer); if (!peers.size) groups.delete(scope); });
    return registry.intakeReceipts(scope, peer, () => groups.get(scope));
  };
  const target = { kind: "task", id: "target-1" }, opens: string[] = [], errors: unknown[] = [];
  let made = 0, undo: (() => Promise<void>) | undefined, refused = false, state: "ok" | "unavailable" | "missing" = "ok";
  const place = {
    card(_title: string, _detail: unknown, actions: { run: () => Promise<void> }[]) {
      if (actions[1]) undo = actions[1].run;
      return {};
    },
    async describe(subject: { kind: string; id: string; project_id: string }, fresh: boolean) {
      assert.equal(subject.project_id, "p");
      assert.equal(fresh, true);
      if (state !== "ok") return { state, open: null };
      return { state, open: subject.id, title: "New task" };
    },
    openObject(id: string) { opens.push(id); },
  };
  const { createCards } = browserModule("contextual/choices", {
    t: { text: pageText("zh") }, document: { body: { dataset: { projectId: "p" } } }, molisPlacement: place,
  });
  const cards = createCards({
    async create() { made++; return { created: true, subject: target, draft: { title: "New task" }, undo_token: "once" }; },
    async undo(token: string) { assert.equal(token, "once"); if (refused) throw new Error("already edited"); },
  }, { forFocus: () => ({}) }, (error: unknown) => errors.push(error));
  let current = attach("p");
  const press = (id: string) => cards.create({ context_id: id }, { key: "task", intake_id: "task", title: "Create" }, id, current("task", id));
  await press("a");
  assert.deepEqual(errors, []);
  assert.equal(made, 1);
  const sent = { type: "context-receipts", rows: [{ intake: "task", source: "a" }] };
  assert.deepEqual(frames.at(-1), sent);
  closed.pop()!();
  assert.equal(attach("other")("task", "a").previous, undefined);
  current = attach("p");
  assert.deepEqual(frames.at(-1), sent);
  await press("a");
  assert.deepEqual(opens, ["target-1"]);
  state = "unavailable";
  await press("a");
  assert.equal(errors.length, 1);
  assert.equal(made, 1, "an unavailable object cannot turn a read into a create");
  assert.deepEqual(opens, ["target-1"]);
  state = "ok";
  assert.equal(current("task", "a").previous.id, target.id);
  assert.ok(undo);
  const bridge = frameBridge(current), message = { type: "context-intake", id: "a", intake_id: "task", receipt: "open" };
  bridge.post(message);
  await undo();
  assert.equal(current("task", "a").previous, undefined);
  bridge.post(message);
  assert.equal(bridge.asked.length, 2);
  for (const detail of bridge.asked) {
    await cards.create({ context_id: "a" }, { key: "task", intake_id: "task", title: "Create" }, "a", detail.receipt);
    assert.equal(made, 1, "a view click remains read-only whether the bridge handles it before or after undo");
  }
  await press("a");
  assert.equal(made, 2);
  refused = true;
  await undo();
  await press("a");
  assert.equal(made, 2);
  assert.deepEqual(opens, ["target-1", "target-1"]);

  state = "missing";
  await press("a");
  assert.equal(made, 2, "a missing target resets the next action, it does not create");
  assert.equal(current("task", "a").previous, undefined);
  state = "ok";
  await press("a");
  assert.equal(made, 3, "a fresh create click works after the owner confirms deletion");

  const sibling = attach("p");
  const remove = sibling("task", "b").remember({ kind: "task", id: "old" });
  assert.equal(current("task", "b").previous.id, "old");
  closed.pop()!();
  current("task", "b").remember({ kind: "task", id: "new" });
  remove();
  assert.equal(current("task", "b").previous.id, "new", "a late undo belongs only to the object it undid");
});

test("RAC-1871 the starters ask the Host for the candidates with the whole text of the object in hand", async t => {
  for (const [name, given] of WORDS) await t.test(name, async () => {
    const page = contextPage();
    page.starters({ plugin_id: LINGGUANG_PLUGIN_ID, object: { kind: "lingguang_spark", id: "spark-1", title: "标题" }, draft_text: given });
    await page.settle();
    const asked = page.asked("/api/contextual/candidates");
    assert.equal(asked.length, 1, "one request for the candidates");
    assert.equal(asked[0]!.body.focus.targets[0]!.text, given, "nothing is lost");
  });
});
