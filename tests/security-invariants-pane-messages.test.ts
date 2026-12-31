import { CONTEXT_TOOLBAR_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { SIDE_PANEL_SCRIPT } from "../apps/workbench/dist/side-panel.js";
import { browserExport, browserModule } from "./fixtures/workbench-browser-module.js";
import { SHELF_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// S-30. Only the tool document has a window channel. Moved objects and choices
// travel over their own page ports, including when the same plugin is open twice.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { createWorkbenchLocale, createWorkbenchRenderer } from "@molis-ai/molis-work-app-workbench";
import { installTextForTest, parseLocalePack, t as uiText, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageText } from "./fixtures/page-text.js";

const PANE_MESSAGES_SCRIPT = browserExport("shell/pane-messages", "paneMessages");
const SIDE_FORWARD_SCRIPT = browserExport("shell/pane-messages", "sideForward");
const CONTEXT_ACTIONS_FACTORY_SCRIPT = `(host) => ${browserExport("contextual/entry", "mount")}(host, (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}), ${browserExport("shell/pane-messages", "sideFrameFrom")})`;

const ORIGIN = "http://127.0.0.1:4173";
interface Panes {
  fromParent(event: unknown): boolean;
}

/** The page around the side pane frames: two tool frames, a stray main-area pane-owner frame, and a frame that is not a pane. */
function page() {
  const top: Record<string, unknown> = {};
  top.parent = top;
  const paneA = { contentWindow: { name: "tool a" }, dataset: { sideFrame: "" } };
  const paneB = { contentWindow: { name: "tool b" }, dataset: { sideFrame: "" } };
  const forgedMain = { contentWindow: { name: "forged main pane" }, dataset: { paneOwner: "a" } };
  const stray = { contentWindow: { name: "not a pane" }, dataset: {} };
  const document = {
    querySelectorAll: (selector: string) =>
      selector === "#side-panel iframe[data-side-frame]" ? [paneA, paneB] : [paneA, paneB, forgedMain, stray],
  };
  const panes = vm.runInNewContext(SIDE_FORWARD_SCRIPT, { window: top, document, location: { origin: ORIGIN }, CustomEvent }) as {
    from(event: unknown): unknown; event(name: unknown, detail: unknown): CustomEvent | null;
  };
  return { top, paneA, paneB, forgedMain, stray, panes };
}

/** Inside an embedded side pane: the page around it, and another window. */
function pane() {
  const around = { name: "page" };
  const self: Record<string, unknown> = { parent: around };
  const panes = vm.runInNewContext(PANE_MESSAGES_SCRIPT, { window: self, document: { querySelectorAll: () => [] }, location: { origin: ORIGIN } }) as Panes;
  return { around, self, panes };
}

test("S-30 the page binds each toolbar message to the same-origin tool window", () => {
  const { top, paneA, paneB, forgedMain, stray, panes } = page();
  const message = { type: "workbench-surface-focus", focus: null };
  assert.equal(panes.from({ origin: ORIGIN, source: paneA.contentWindow, data: message }), paneA, "a side pane's own message names its frame");
  assert.equal(panes.from({ origin: ORIGIN, source: paneB.contentWindow, data: message }), paneB);
  assert.equal(panes.from({ origin: ORIGIN, source: forgedMain.contentWindow, data: message }), null, "a non-side iframe[data-pane-owner] outside #side-panel is refused");
  assert.equal(panes.from({ origin: ORIGIN, source: stray.contentWindow, data: message }), null, "a frame that is not a pane");
  assert.equal(panes.from({ origin: ORIGIN, source: top, data: message }), null, "the page itself");
  assert.equal(panes.from({ origin: ORIGIN, source: { name: "another window" }, data: message }), null, "a window that is not a frame here (a popup, an opener)");
  for (const origin of ["http://127.0.0.1:4174", "http://localhost:4173", "https://example.com", "null", ""]) {
    assert.equal(panes.from({ origin, source: paneA.contentWindow, data: message }), null, `from ${JSON.stringify(origin)}`);
  }
  for (const data of [null, undefined, "workbench-surface-landing", { type: 7 }, {}]) {
    assert.equal(panes.from({ origin: ORIGIN, source: paneA.contentWindow, data }), null, `data ${JSON.stringify(data)}`);
  }
});

test("S-30 a side tool takes a message only from its same-origin parent", () => {
  const { around, self, panes } = pane();
  const message = { type: "workbench-context-action-chosen", context_id: "t" };
  assert.equal(panes.fromParent({ origin: ORIGIN, source: around, data: message }), true);
  assert.equal(panes.fromParent({ origin: ORIGIN, source: self, data: message }), false, "the pane's own window");
  assert.equal(panes.fromParent({ origin: ORIGIN, source: { name: "a sibling pane" }, data: message }), false, "another pane or window");
  assert.equal(panes.fromParent({ origin: "https://example.com", source: around, data: message }), false, "another origin");
  assert.equal(panes.fromParent({ origin: ORIGIN, source: around, data: { token: "t" } }), false, "no type");
  // A page that is not framed has no page around it: what it posts to itself is not from a parent.
  const alone: Record<string, unknown> = {};
  alone.parent = alone;
  const top = vm.runInNewContext(PANE_MESSAGES_SCRIPT, { window: alone, document: { querySelectorAll: () => [] }, location: { origin: ORIGIN } }) as Panes;
  assert.equal(top.fromParent({ origin: ORIGIN, source: alone, data: message }), false);
});

test("S-30 RAC-2687 generic view updates retain the exact pane-window and parent-origin refusals", () => {
  const { paneA, paneB, stray, panes } = page();
  for (const view of ["work", "source-a", "all", undefined]) {
    const data = { type: "workbench-pane-view", view, paneId: "b" };
    assert.equal(panes.from({ origin: ORIGIN, source: paneA.contentWindow, data }), paneA, "a supplied pane id cannot impersonate pane B");
    assert.notEqual(panes.from({ origin: ORIGIN, source: paneA.contentWindow, data }), paneB);
    assert.equal(panes.from({ origin: ORIGIN, source: stray.contentWindow, data }), null);
    assert.equal(panes.from({ origin: "https://example.com", source: paneA.contentWindow, data }), null);
    assert.equal(panes.event(data.type, data), null, "tool forwarding does not deliver pane views");
    const inside = pane(), reply = { type: "workbench-view", view };
    assert.equal(inside.panes.fromParent({ origin: ORIGIN, source: inside.around, data: reply }), true);
    assert.equal(inside.panes.fromParent({ origin: ORIGIN, source: paneB.contentWindow, data: reply }), false);
    assert.equal(inside.panes.fromParent({ origin: "null", source: inside.around, data: reply }), false);
  }
});

test("S-30 07-S2 the old side window cannot open, focus or show a pane alone", () => {
  const { top, paneA: sidePlugin, forgedMain, panes } = page();
  const side = { contentWindow: { name: "moved tab on the right" }, dataset: { paneOwner: "side" } };
  for (const data of [{ type: "workbench-pane-solo" }, { type: "workbench-pane-open", plugin: builtinPluginUuid("goals") }, { type: "workbench-pane-focus" }]) {
    assert.equal(panes.from({ origin: ORIGIN, source: side.contentWindow, data }), null, `${data.type} from a retired pane is refused`);
    assert.equal(panes.from({ origin: ORIGIN, source: forgedMain.contentWindow, data: { ...data, paneOwner: "side", paneId: "side" } }), null, `${data.type}: a non-side frame cannot speak as the side`);
    assert.equal(panes.event(data.type, { ...data, source: sidePlugin.contentWindow }), null, `${data.type}: a side panel plugin frame is not a pane page`);
    assert.equal(panes.from({ origin: ORIGIN, source: top, data }), null, `${data.type}: the page itself`);
    assert.equal(panes.from({ origin: ORIGIN, source: { name: "a popup" }, data }), null, `${data.type}: a window that is not a frame here`);
    for (const origin of ["http://127.0.0.1:4174", "https://example.com", "null", ""]) {
      assert.equal(panes.from({ origin, source: side.contentWindow, data }), null, `${data.type} from ${JSON.stringify(origin)}`);
    }
  }
});

// Exercise the shipped page and tool bridges like the asset bridge below.
function bridge(name: "messaging" | "navigation", globals: Record<string, unknown>) {
  const path = "browser/plugin-frame/" + name;
  const entry = fileURLToPath(new URL(`../apps/workbench/src/${path}.ts`, import.meta.url));
  const script = buildSync({ entryPoints: [entry], bundle: true, write: false, platform: "browser", format: "iife", globalName: "bridge" }).outputFiles[0]!.text;
  return vm.runInNewContext(script + "\nbridge", { ...globals, crypto, CustomEvent });
}

/** A main page's message side (`pageMessages`) as a framed page's port and the workbench document see it (CUI-11 readings). */
function readingParent(side: boolean) {
  const opened: Array<{ target?: { preview?: Record<string, unknown> & { origin?: { signal: AbortSignal; back: () => void } } } }> = [];
  const posted: string[] = [], forwarded: string[] = [], focused: string[] = [];
  const scope = { visible: true, alive: true, listen: () => () => {} };
  const { pageMessages } = bridge("messaging", { AbortController, location: { origin: ORIGIN }, window: {},
    parent: { postMessage: (message: unknown) => forwarded.push(JSON.stringify(message)) },
    document: { dispatchEvent: (event: { type: string; detail: (typeof opened)[number] }) => (event.type === "molis:side-open" && opened.push(event.detail), true) } });
  const page = pageMessages({ postMessage: (message: unknown) => posted.push(JSON.stringify(message)) }, scope, "pages", side, {}, { focus: () => focused.push("frame") }) as
    ((message: unknown) => void) & { endReading(reading: unknown): void; endAll(): void };
  const open = (reading: unknown) => page({ type: "molis:side-open", tab: "files", target: { preview: { title: "原件", text: "一\n二", reading } } });
  return { page, open, opened, posted, forwarded, focused, scope };
}

test("S-30 CUI-11 a framed page's reading comes back once and only to its own port; a page or a frame ends only its own readings", () => {
  const { page, open, opened, posted, focused, scope } = readingParent(false);
  open(1);
  const first = opened[0]!.target!.preview!;
  assert.equal("reading" in first, false, "the number never reaches the panel as a field");
  first.origin!.back();
  assert.deepEqual(posted, [JSON.stringify({ type: "side-reading-back", reading: 1 })]);
  assert.deepEqual(focused, ["frame"]);
  first.origin!.back();
  assert.equal(posted.length, 1, "a reading comes back once");
  open(2); open(2);
  assert.equal(opened[2]!.target!.preview!.origin, undefined, "a number already reading names nothing new");
  const second = opened[1]!.target!.preview!.origin!;
  page.endReading("2"); page.endReading(3);
  assert.equal(second.signal.aborted, false, "only the page's own whole number ends a reading");
  page.endReading(2);
  assert.equal(second.signal.aborted, true);
  second.back();
  assert.equal(posted.length, 1, "an ended reading sends nothing");
  open(4);
  const fourth = opened[3]!.target!.preview!.origin!;
  page.endAll();
  assert.equal(fourth.signal.aborted, true, "the frame went away: its readings end");
  open(5);
  (scope as { alive: boolean }).alive = false;
  opened[4]!.target!.preview!.origin!.back();
  assert.equal(posted.length, 1, "a frame no longer alive is not written to");
  // Another mount's parent keeps its own readings: this frame cannot end them.
  const other = readingParent(false);
  other.open(1);
  page.endReading(1);
  assert.equal(other.opened[0]!.target!.preview!.origin!.signal.aborted, false);
});

test("S-30 CUI-11 a reading number that is not a whole number, or from a side tool, gets no way back", () => {
  const main = readingParent(false);
  for (const reading of ["1", 1.5, -0.5, null, { back: 1 }]) main.open(reading);
  for (const shown of main.opened) {
    assert.equal(shown.target!.preview!.origin, undefined);
    assert.equal("reading" in shown.target!.preview!, false);
  }
  const side = readingParent(true);
  side.open(1);
  assert.equal(side.opened.length, 0, "a side tool's request goes to the page around it");
  assert.equal(side.forwarded[0]!.includes("reading"), false);
  assert.equal(side.forwarded[0]!.includes("origin"), false);
});

test("S-30 a side command returns once to the requesting tool, never across copies or a move before the next paint", () => {
  const entries = ["notes", "review"].map(sideTool => ({
    dataset: { sideTool, sideContextOwner: "pages", sideContextSurface: "pages" },
    hidden: true,
    toggleAttribute(name: string, value: boolean) { assert.equal(name, "hidden"); this.hidden = value; },
  }));
  const replies: string[] = [];
  const tools = entries.map(({ dataset }) => ({ postMessage(data: { type: string }) {
    if (data.type === "molis:side-context-result") replies.push(dataset.sideTool);
  } }));
  const panel = { querySelector: (selector: string) => ({ contentWindow: tools[selector.includes('"notes"') ? 0 : 1] }) };
  const strip = { querySelectorAll: () => entries };
  const commands: string[] = [];
  let moved = false;
  const root = Object.assign(new EventTarget(), {
    dataset: { workSurface: "pages", paneTab: "tab-1" }, getClientRects: () => [{}], matches: () => true,
    closest: () => moved ? null : pane,
    getAttribute: () => JSON.stringify({ plugin_id: "pages", object: { kind: "doc", id: "d" } }),
  });
  const pane = { dataset: { tabPane: "left" }, getClientRects: () => [{}], querySelector: () => null, querySelectorAll: () => [root] };
  type Result = { target: unknown; detail: { type: string; object_id: string; request_id: string } };
  type Command = { origin: string; source: unknown; data: { type: string; context_epoch: number; command: { request_id: string } } };
  let result!: (event: Result) => void, message!: (event: Command) => void;
  const document = {
    querySelector: (selector: string) => selector === "[data-tab-pane].is-focused" ? pane : null,
    addEventListener(type: string, fn: typeof result) { if (type === "molis:side-context-result") result = fn; },
  };
  const install = vm.runInNewContext(browserExport("shell/pane-messages", "bindSideContext"), {
    document, CSS: { escape: (key: string) => key }, location: { origin: ORIGIN }, CustomEvent, getComputedStyle: () => ({ visibility: "visible" }),
    requestAnimationFrame: (fn: () => void) => fn(), addEventListener(type: string, fn: typeof message) { if (type === "message") message = fn; },
  });
  const { pageMessages } = bridge("messaging", {});
  const receive = pageMessages({ postMessage: (data: { message: Command["data"] }) => commands.push(data.message.command.request_id) },
    { visible: true, listen: (node: EventTarget, name: string, fn: EventListener) => node.addEventListener(name, fn) }, "pages", false, root);
  root.addEventListener("molis:side-context-result", event => result({ target: event.target, detail: (event as CustomEvent).detail }));
  install({ panel, tools: strip });
  const ask = (request_id: string, source: unknown = tools[0], origin = ORIGIN) => message({
    origin, source, data: { type: "molis:side-context-command", context_epoch: 1, command: { request_id } },
  });
  const reply = { type: "molis:side-context-result", object_id: "d", request_id: "1" };
  ask("foreign", tools[0], "null");
  ask("stray", {});
  ask("1");
  ask("1", tools[1]);
  assert.deepEqual(commands, ["1"]);
  result({ target: new EventTarget(), detail: reply });
  receive({ ...reply, object_id: "other" });
  assert.deepEqual(replies, []);
  receive(reply);
  receive(reply);
  assert.deepEqual(replies, ["notes"]);
  ask("2");
  moved = true;
  receive({ ...reply, request_id: "2" });
  ask("3");
  assert.deepEqual(commands, ["1", "2"]);
  assert.deepEqual(replies, ["notes"]);
});

// A real context reaches the tool. Retired messages must reach neither that port nor the moved object's.
function windowDelivery(parent: unknown, self: unknown) {
  const listeners: Array<(event: unknown) => void> = [], delivered: unknown[] = [];
  const { pageMessages } = bridge("messaging", { parent, window: self, location: { origin: ORIGIN } });
  const scope = { listen(target: unknown, name: string, listener: (event: unknown) => void) {
    if (target === self && name === "message") listeners.push(listener);
  } };
  for (const side of [true, false]) pageMessages({ postMessage: (message: unknown) => delivered.push(message) }, scope, "test", side, {});
  const deliver = (event: unknown) => {
    listeners.forEach(fn => fn(event));
    return delivered.shift() ?? null;
  };
  const context = { type: "molis:side-context" };
  assert.equal(Boolean(deliver({ source: parent, origin: ORIGIN, data: context })), parent !== self);
  assert.equal(deliver({ source: {}, origin: ORIGIN, data: context }), null);
  assert.equal(deliver({ source: parent, origin: "null", data: context }), null);
  return deliver;
}

test("S-30 no window can ask for a record even with the former exact shape", () => {
  const { around, self } = pane(), deliver = windowDelivery(around, self);
  const ask = { type: "workbench-select-item", plugin: builtinPluginUuid("dataset"), itemId: "record-1", quiet: false };
  assert.equal(deliver({ origin: ORIGIN, source: around, data: ask }), null);
  assert.equal(deliver({ origin: ORIGIN, source: around, data: { ...ask, quiet: true } }), null);
  // Not from the page around it.
  assert.equal(deliver({ origin: ORIGIN, source: self, data: ask }), null, "the pane's own window");
  assert.equal(deliver({ origin: ORIGIN, source: { name: "a sibling pane" }, data: ask }), null, "another frame");
  assert.equal(deliver({ origin: ORIGIN, source: page().paneA.contentWindow, data: ask }), null, "a pane of the page");
  for (const origin of ["http://127.0.0.1:4174", "http://localhost:4173", "https://example.com", "null", ""]) {
    assert.equal(deliver({ origin, source: around, data: ask }), null, `from ${JSON.stringify(origin)}`);
  }
  // A page that is not framed has no page around it: not even what it posts to itself is an ask.
  const alone: Record<string, unknown> = {};
  alone.parent = alone;
  assert.equal(windowDelivery(alone, alone)({ origin: ORIGIN, source: alone, data: ask }), null, "a window that is not a frame");
  // From the page around it, but not in the ask's shape: nothing is passed on.
  const cases: Array<[string, unknown]> = [
    ["another message type", { ...ask, type: "workbench-view" }],
    ["plugin not a string", { ...ask, plugin: 7 }],
    ["plugin null", { ...ask, plugin: null }],
    ["plugin an object", { ...ask, plugin: { toString: () => "dataset" } }],
    ["plugin empty", { ...ask, plugin: "" }],
    ["plugin missing", { type: ask.type, itemId: ask.itemId, quiet: ask.quiet }],
    ["itemId not a string", { ...ask, itemId: 42 }],
    ["itemId an array", { ...ask, itemId: ["record-1"] }],
    ["itemId empty", { ...ask, itemId: "" }],
    ["itemId over 1000 characters", { ...ask, itemId: "r".repeat(1001) }],
    ["quiet a string", { ...ask, quiet: "true" }],
    ["quiet a number", { ...ask, quiet: 1 }],
    ["quiet null", { ...ask, quiet: null }],
    ["quiet missing", { type: ask.type, plugin: ask.plugin, itemId: ask.itemId }],
    ["an extra field", { ...ask, view: "work" }],
    ["an extra intent", { ...ask, intent: "open" }],
  ];
  for (const [why, data] of cases) assert.equal(deliver({ origin: ORIGIN, source: around, data }), null, why);
});

test("S-30 no window can mark a record gone even with the former exact shape", () => {
  const { paneA, paneB, stray, top } = page(), deliver = windowDelivery(top, top);
  const gone = { type: "workbench-pane-record-gone", paneId: "pane-a", plugin: builtinPluginUuid("goals"), itemId: "goal-1" };
  assert.equal(deliver({ origin: ORIGIN, source: paneA.contentWindow, data: gone }), null);
  assert.equal(deliver({ origin: ORIGIN, source: paneB.contentWindow, data: { type: gone.type, plugin: gone.plugin, itemId: gone.itemId } }), null);
  // Not from a pane frame or not from this origin: nothing is marked.
  assert.equal(deliver({ origin: ORIGIN, source: stray.contentWindow, data: gone }), null, "a frame that is not a pane");
  assert.equal(deliver({ origin: ORIGIN, source: { name: "a popup" }, data: gone }), null, "a window that is not a frame here");
  for (const origin of ["http://127.0.0.1:4174", "http://localhost:4173", "https://example.com", "null", ""]) {
    assert.equal(deliver({ origin, source: paneA.contentWindow, data: gone }), null, `from ${JSON.stringify(origin)}`);
  }
  // From a pane, but not in the report's shape: nothing is marked.
  const cases: Array<[string, unknown]> = [
    ["another message type", { ...gone, type: "workbench-pane-open" }],
    ["plugin not a string", { ...gone, plugin: 7 }],
    ["plugin empty", { ...gone, plugin: "" }],
    ["plugin over 1000 characters", { ...gone, plugin: "p".repeat(1001) }],
    ["plugin missing", { type: gone.type, itemId: gone.itemId }],
    ["itemId not a string", { ...gone, itemId: null }],
    ["itemId empty", { ...gone, itemId: "" }],
    ["itemId over 1000 characters", { ...gone, itemId: "r".repeat(1001) }],
    ["itemId missing", { type: gone.type, plugin: gone.plugin }],
    ["paneId not a string", { ...gone, paneId: 9 }],
    ["paneId empty", { ...gone, paneId: "" }],
    ["an extra field", { ...gone, title: "A Goal" }],
  ];
  for (const [why, data] of cases) assert.equal(deliver({ origin: ORIGIN, source: paneA.contentWindow, data }), null, why);
});

test("S-30 only the chosen port runs an attachment once, never after disposal", async () => {
  const window = new EventTarget(), document = new EventTarget();
  const { frameContext } = bridge("navigation", { window, document });
  const mount = () => {
    const root = new EventTarget(), out: Array<{ choice?: string; error?: string; value?: unknown }> = [];
    const cleanup: Array<() => void> = [];
    const scope = { visible: true, alive: true, assertCurrent() {}, own: (fn: () => void) => cleanup.push(fn),
      listen: (target: EventTarget, type: string, fn: EventListener) => target.addEventListener(type, fn) };
    const receive = frameContext({ postMessage: (message: typeof out[number]) => out.push(message) }, scope, root, {}, "owner", "page");
    return { root, out, receive, dispose() { scope.alive = false; cleanup.forEach(fn => fn()); } };
  };
  const a = mount(), b = mount();
  let writes = 0;
  const offer = () => window.dispatchEvent(new CustomEvent("molis:assistant-context-action-chosen", {
    detail: { _surface: a.root, plugin_id: "owner", prepare: async () => ({}), run: async () => ++writes },
  }));
  offer();
  const choice = a.out[0]?.choice;
  assert.ok(choice);
  assert.deepEqual([...b.out], []);
  const call = { type: "context-call", id: 1, choice, operation: "run" };
  await b.receive(call);
  await a.receive({ ...call, choice: "unknown" });
  assert.ok(b.out.at(-1)?.error && a.out.at(-1)?.error);
  assert.equal(writes, 0);
  await Promise.all([a.receive(call), a.receive({ ...call, id: 2 })]);
  assert.equal(writes, 1, "a repeated confirmation cannot run twice");
  assert.equal(a.out.at(-1)?.value, 1);
  offer();
  const next = a.out.at(-1)?.choice;
  assert.ok(next && next !== choice);
  await a.receive(call);
  assert.ok(a.out.at(-1)?.error, "the first choice expired");
  a.dispose();
  const count = a.out.length;
  await a.receive({ ...call, choice: next });
  assert.equal(a.out.length, count);
  assert.equal(writes, 1, "no execution after disposal");
});

test("S-30 a page cannot make up a drag: without a press of the person's in it nothing begins, and nothing that follows is heard", async () => {
  const { frameContext } = bridge("navigation", { window: new EventTarget(), document: new EventTarget() });
  // The parent's gate, with one press of the person's behind it: a credential is good once.
  const root = new EventTarget(), good = new Set(["pressed"]), steps: unknown[] = [], scope = { visible: true, alive: true, assertCurrent() {}, own() {}, listen() {} };
  root.addEventListener("molis:context-carry", event => { const { phase, x, y } = (event as CustomEvent).detail; steps.push(x === undefined ? [phase] : [phase, x, y]); });
  const receive = frameContext({ postMessage() {} }, scope, root, { getBoundingClientRect: () => ({ left: 100, top: 50 }) }, "owner", "page",
    { consumeGesture: (credential: string, options?: { requirePress?: boolean }) => options?.requirePress === true && good.delete(credential) });
  const say = (phase: string, x: number, credential?: string) => receive({ type: "context-carry", step: { phase, x, y: x }, ...(credential === undefined ? {} : { credential }) });
  for (const credential of [undefined, "forged", ""]) { await say("start", 1, credential); await say("move", 2); await say("drop", 3); }
  assert.deepEqual(steps, []);
  await say("start", 1, "pressed");
  await say("drop", 3);
  // One press is one drag: nothing after it, and not the same press again.
  await say("drop", 4);
  await say("start", 5, "pressed");
  await say("drop", 6);
  assert.deepEqual(steps, [["start", 101, 51], ["drop", 103, 53]]);
  // Put away while something is dragged from it: the drag ends instead of being left behind, and is not let go anywhere.
  good.add("pressed");
  await say("start", 1, "pressed");
  scope.visible = false;
  await say("drop", 7);
  await say("cancel", 0);
  assert.deepEqual(steps.slice(2), [["start", 101, 51], ["cancel"]]);
});

test("S-30 a drag at the edge of the window may be taken on by its page once, only while a row of its own is carried, and only in the desktop app", async () => {
  const { frameContext } = bridge("navigation", { window: new EventTarget(), document: new EventTarget() });
  const root = new EventTarget(), told: string[] = [], scope = { visible: true, alive: true, assertCurrent() {}, own() {}, listen: (target: EventTarget, name: string, run: (event: Event) => void) => target.addEventListener(name, run) };
  let given = 0, desktop = true;
  const receive = frameContext({ postMessage: ({ type }: { type: string }) => { told.push(type); } }, scope, root, { getBoundingClientRect: () => ({ left: 0, top: 0 }) }, "owner", "page",
    { consumeGesture: (credential: string) => credential === "pressed", mayLeave: () => { if (desktop) given++; return desktop; } });
  const edge = () => { root.dispatchEvent(new CustomEvent("molis:carry-edge")); return [given, told.filter(type => type === "context-edge").length]; };
  const start = (step: object, credential = "pressed") => receive({ type: "context-carry", step: { phase: "start", x: 1, y: 1, ...step }, credential });
  assert.deepEqual(edge(), [0, 0], "nothing is carried");
  await start({ row: { id: "a", title: "甲" } }, "forged");
  assert.deepEqual(edge(), [0, 0]);
  await start({});
  assert.deepEqual(edge(), [0, 0], "words are no file");
  await start({ row: { id: "a", title: "甲" } });
  assert.deepEqual([edge(), edge()], [[1, 1], [1, 1]], "once for a drag, however often it gets there");
  await receive({ type: "context-carry", step: { phase: "drop", x: 1, y: 1 } });
  assert.deepEqual(edge(), [1, 1], "it is over");
  desktop = false;
  await start({ row: { id: "a", title: "甲" } });
  assert.deepEqual(edge(), [1, 1]);
});

test("S-30 a page puts something somewhere by its own button only as the person presses it, and only what is its own plugin's", async () => {
  const { frameContext } = bridge("navigation", { window: new EventTarget(), document: new EventTarget() });
  const root = new EventTarget(), good = new Set(["pressed", "again"]), put: unknown[] = [], scope = { visible: true, alive: true, assertCurrent() {}, own() {}, listen() {} };
  root.addEventListener("molis:context-carry", event => { put.push(JSON.parse(JSON.stringify((event as CustomEvent).detail))); });
  const receive = frameContext({ postMessage() {} }, scope, root, { getBoundingClientRect: () => ({ left: 100, top: 50 }) }, "owner", "page",
    { consumeGesture: (credential: string, options?: { requirePress?: boolean }) => options?.requirePress === true && good.delete(credential) });
  const ask = { type: "context-put", items: [{ id: "a", title: "甲", plugin: "goals", kind: "goal" }], to: "assistant", x: 1, y: 2, item: { plugin: "goals", id: "g", title: "x" } };
  for (const credential of [undefined, "forged", ""]) await receive({ ...ask, ...(credential === undefined ? {} : { credential }) });
  await receive({ ...ask, items: [], credential: "pressed" });
  assert.deepEqual(put, []);
  await receive({ ...ask, credential: "pressed" });
  await receive({ ...ask, credential: "pressed" });
  // What it says it is goes along as a word only: the Host takes it for a kind whose files the page's own plugin answers for, and for nothing else (`tests/contextual-object.test.ts`).
  assert.deepEqual(put, [{ phase: "put", item: { plugin: "owner", id: "a", title: "甲", kind: "goal" }, to: "assistant", at: { x: 101, y: 52 } }], "one press, once");
  scope.visible = false;
  await receive({ ...ask, credential: "again" });
  assert.equal(put.length, 1, "nor while it is out of sight");
});

test("S-30 where a pointer is stays what the browser says, whatever a plugin's scripts put in its place afterwards", () => {
  const names = ["clientX", "clientY", "buttons"] as const, held = new WeakMap<object, Record<typeof names[number], number>>();
  class Mouse { constructor(at: Record<typeof names[number], number>) { held.set(this, at); } }
  for (const name of names) Object.defineProperty(Mouse.prototype, name, { configurable: true, get(this: object) { return held.get(this)![name]; } });
  const read = browserModule("contextual/carry-source", { MouseEvent: Mouse }).pointerReader(), event = new Mouse({ clientX: 10, clientY: 20, buttons: 1 });
  for (const name of names) Object.defineProperty(Mouse.prototype, name, { configurable: true, get: () => 900 });
  // The page's own `call`, in its realm and in the one the getters above come from.
  const called = [read.constructor.prototype, Function.prototype].map(owner => [owner, owner.call] as const);
  let seen: object;
  for (const [owner] of called) owner.call = () => 900;
  try { seen = read(event); } finally { for (const [owner, call] of called) owner.call = call; }
  assert.deepEqual([(event as unknown as MouseEvent).clientX, { ...seen }], [900, { x: 10, y: 20, pressed: true }]);
});

test("S-30 a sibling or a different origin cannot direct the tool to flash a landing", () => {
  const { around, self, panes } = pane();
  const flash = { type: "workbench-surface-landing-flash" };
  assert.equal(panes.fromParent({ origin: ORIGIN, source: around, data: flash }), true, "the page around it");
  assert.equal(panes.fromParent({ origin: ORIGIN, source: self, data: flash }), false, "the pane asking itself");
  assert.equal(panes.fromParent({ origin: ORIGIN, source: { name: "a sibling pane" }, data: flash }), false, "a sibling pane or a popup");
  for (const origin of ["http://127.0.0.1:4174", "https://example.com", "null"]) {
    assert.equal(panes.fromParent({ origin, source: around, data: flash }), false, `from ${JSON.stringify(origin)}`);
  }
  // The page does not take it back from a pane: a pane cannot make the page around it, or another pane, flash.
  const { paneA, top: selfTop } = page();
  const top = vm.runInNewContext(PANE_MESSAGES_SCRIPT, { window: selfTop, location: { origin: ORIGIN } }) as Panes;
  assert.equal(top.fromParent({ origin: ORIGIN, source: paneA.contentWindow, data: flash }), false);
});

test("S-30 the page takes a side view's message only from this origin and from the window of a side panel plugin frame", () => {
  const top: Record<string, unknown> = {};
  top.parent = top;
  const shelf = { contentWindow: { name: "shelf side view" } };
  const pane = { contentWindow: { name: "a split pane" } };
  const document = { querySelectorAll: (selector: string) => selector === "#side-panel iframe[data-side-frame]" ? [shelf] : selector === "iframe[data-pane-owner]" ? [pane] : [] };
  const panes = vm.runInNewContext(SIDE_FORWARD_SCRIPT, { window: top, document, location: { origin: ORIGIN }, CustomEvent: class {} }) as { from(event: unknown): unknown };
  const message = { type: "molis:side-forward", name: "molis:placement-result", detail: {} };
  assert.equal(panes.from({ origin: ORIGIN, source: shelf.contentWindow, data: message }), shelf);
  assert.equal(panes.from({ origin: ORIGIN, source: pane.contentWindow, data: message }), null, "a split pane is not a side view");
  assert.equal(panes.from({ origin: ORIGIN, source: top, data: message }), null, "the page itself");
  assert.equal(panes.from({ origin: ORIGIN, source: { name: "a popup" }, data: message }), null, "a window that is not a frame here");
  for (const origin of ["http://127.0.0.1:4174", "https://example.com", "null", ""]) {
    assert.equal(panes.from({ origin, source: shelf.contentWindow, data: message }), null, `from ${JSON.stringify(origin)}`);
  }
  assert.equal(panes.from({ origin: ORIGIN, source: shelf.contentWindow, data: { name: "molis:placement-result" } }), null, "no type");
});

test("S-30 a side view hands the page only the events on the one list; any other name is dropped", () => {
  class CustomEvent { constructor(readonly type: string, readonly init: { detail: unknown }) {} }
  const forwarded = vm.runInNewContext(SIDE_FORWARD_SCRIPT, { CustomEvent }) as { names: string[]; event(name: unknown, detail: unknown): CustomEvent | null };
  assert.deepEqual([...forwarded.names], ["molis:surface-interaction", "molis:placement-convert", "molis:placement-request", "molis:placement-result", "molis:assistant-message"]);
  const made = forwarded.event("molis:placement-result", { verb: "received" });
  assert.equal(made?.type, "molis:placement-result");
  assert.deepEqual(made?.init.detail, { verb: "received" });
  // Whose page asked is for a frame's own port to say: from a side view it is dropped, so the request keeps the dialog that asks where to.
  const asked = forwarded.event("molis:placement-request", { action: "move", object: { kind: "note", id: "1" }, to_project_id: "personal", plugin_id: "another-plugin" });
  assert.equal((asked?.init.detail as { plugin_id?: unknown }).plugin_id, undefined);
  for (const name of ["molis:side-open", "molis:shelf-admit", "molis-work:open-settings-path", "constructor", "toString", "__proto__", "hasOwnProperty", "", 7, null, undefined, ["molis:placement-result"]]) {
    assert.equal(forwarded.event(name, {}), null, `name ${JSON.stringify(name)}`);
  }
});

test("S-30 only a page's own object of the project on show goes to the personal space without the dialog, and the port says whose page it is", () => {
  const straight = vm.runInNewContext(browserExport("shell/placement", "goesStraightToPersonal"), {}) as (detail: object, view: object, here: string | null) => boolean;
  const detail = { action: "move", to_project_id: "personal", plugin_id: "pages" };
  const view = { object: { kind: "note", id: "1", project_id: "river" }, plugin: { plugin_id: "pages", title: "Pages" }, can: { move: true, copy: true, use_in_project: false } };
  assert.equal(straight(detail, view, "river"), true);
  for (const [why, asked, seen, here] of [
    ["another plugin's object", { ...detail, plugin_id: "form" }, view, "river"], ["nobody said whose page", { ...detail, plugin_id: undefined }, view, "river"],
    ["an empty name against an object without an owner", { ...detail, plugin_id: "" }, { ...view, plugin: null }, "river"],
    ["another project's object", detail, view, "boat"], ["no project on show", detail, view, null], ["another place to go", { ...detail, to_project_id: "boat" }, view, "river"],
    ["no place named", { ...detail, to_project_id: undefined }, view, "river"], ["a copy", { ...detail, action: "copy" }, view, "river"], ["an object that does not move", detail, { ...view, can: { ...view.can, move: false } }, "river"],
  ] as const) assert.equal(straight(asked, seen, here), false, why);

  const heard: { type: string; detail: Record<string, unknown> }[] = [], frame = {};
  class CustomEvent { readonly detail: Record<string, unknown>; constructor(readonly type: string, init: { detail: Record<string, unknown> }) { this.detail = init.detail; } }
  const realm = { window: { dispatchEvent: (event: { type: string; detail: Record<string, unknown> }) => heard.push(event) }, document: { activeElement: frame }, CustomEvent };
  const present = vm.runInNewContext(browserExport("plugin-frame/messaging", "pagePresentation"), realm) as (...input: unknown[]) => (message: object) => void;
  let pressed = false;
  const receive = present({ alive: true, visible: true, listen() {} }, frame, { dataset: {} }, { id: "pages", plugin_id: "pages" }, "page-1", () => pressed);
  const message = { type: "presentation", name: "placement-request", value: { ...detail, plugin_id: "form", object: { kind: "form", id: "1" } } };
  receive(message);
  assert.equal(heard.length, 0, "nothing without the person's press");
  pressed = true;
  receive(message);
  assert.equal(heard[0]!.detail.plugin_id, "pages", "what the page says of itself is replaced");
});

test("S-30 RAC-916-L5: a known side owner relays the complete Assistant offer; foreign origins, opaque children and other windows remain refused", () => {
  class CustomEvent { constructor(readonly type: string, readonly init: { detail: unknown }) {} }
  const top = {}, side = { contentWindow: {} }, pane = { contentWindow: {} }, opaqueChild = {};
  const document = { querySelectorAll: (selector: string) => selector === "#side-panel iframe[data-side-frame]" ? [side] : [pane] };
  const forwarded = vm.runInNewContext(SIDE_FORWARD_SCRIPT, { window: top, document, location: { origin: ORIGIN }, CustomEvent }) as {
    from(event: unknown): unknown; event(name: unknown, detail: unknown): CustomEvent | null;
  };
  const detail = { message_id: "offer-1", purpose: "suggest", source: { surface: builtinPluginUuid("pages"), title: "评论与备注", plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" },
    object: { kind: "pages_document", id: "doc-1", title: "周报" }, text: '评论"\n全文',
    thread: { thread_id: "t1", message_id: "m1", draft: { text: '草稿"\n全文', revision: "7" } } };
  const relay = (origin: string, source: unknown, name: unknown) => {
    const data = { type: "molis:side-forward", name, detail };
    return forwarded.from({ origin, source, data }) ? forwarded.event(name, detail) : null;
  };
  const made = relay(ORIGIN, side.contentWindow, "molis:assistant-message");
  assert.equal(made?.type, "molis:assistant-message");
  assert.equal(made?.init.detail, detail, "the complete id, verified source, object, comment, thread and draft are handed on without reinterpreting them");
  for (const origin of ["http://127.0.0.1:4174", "http://localhost:4173", "https://example.com", "null", ""]) {
    assert.equal(relay(origin, side.contentWindow, "molis:assistant-message"), null, `foreign or opaque origin ${JSON.stringify(origin)}`);
  }
  for (const source of [pane.contentWindow, opaqueChild, top, {}, null]) {
    assert.equal(relay(ORIGIN, source, "molis:assistant-message"), null, "a split pane, opaque plugin child, top or unknown window is not the registered side owner");
  }
  for (const name of ["molis:assistant-reply", "molis:threads-start", "constructor", "toString", "__proto__", "hasOwnProperty", "", 7, null, undefined]) {
    assert.equal(relay(ORIGIN, side.contentWindow, name), null, `unknown or prototype event name ${JSON.stringify(name)}`);
  }
});

/**
 * The page's context bus with what a side view has in hand (specs/context-program §21.4 W3-C, specs/context-program/side-shelf.md AC-S04): the
 * shipped factory runs on a small page port. A `workbench-surface-focus` counts only from the window of a side panel plugin
 * frame (the same `sideFrameFrom` check as `molis:side-forward`) or of a split pane; from anywhere else it is dropped:
 * nothing is asked of the Host and no toolbar is drawn, here or in any frame.
 */
function contextPage() {
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [], told: Array<{ to: string; message: Record<string, unknown> }> = [];
  const windowListeners: Array<(event: unknown) => void> = [];
  const timers: Array<() => void> = [];
  const made: Array<Record<string, unknown>> = [];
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
  const frameWindow = (to: string) => ({ postMessage: (message: Record<string, unknown>) => told.push({ to, message }) });
  // The Shelf tab's frame sits in the side panel's cell for that tab (context-landing's `place`).
  const cell = { dataset: { sideBody: `plugin:${SHELF_PLUGIN_ID}/side` } };
  const sidePaneCell = { dataset: { sideBody: "pane-1" } };
  const shelf = element({ contentWindow: frameWindow("shelf"), closest: (selector: string) => selector === "[data-side-panel] [data-side-body]" ? cell : null });
  const sibling = element({ contentWindow: frameWindow("sibling") });
  const pane = element({ contentWindow: frameWindow("pane"), dataset: { paneOwner: "side" }, closest: (selector: string) => selector === "[data-side-panel] [data-side-body]" ? sidePaneCell : null });
  // A same-origin frame that is neither: a plugin's own preview inside the work area, say.
  const stray = element({ contentWindow: frameWindow("stray") });
  const top: Record<string, unknown> = { addEventListener: (type: string, fn: (event: unknown) => void) => { if (type === "message") windowListeners.push(fn); }, dispatchEvent: () => true };
  top.parent = top;
  const document = {
    body: element({ append() {} }), documentElement: element(), activeElement: null,
    createElement: () => { const node = element(); made.push(node); return node; },
    querySelector: () => null, getElementById: () => null, dispatchEvent: () => true,
    addEventListener: (type: string, fn: (event: unknown) => void) => { (documentListeners[type] ||= []).push(fn); },
    querySelectorAll: (selector: string) => selector === "#side-panel iframe[data-side-frame]" ? [shelf, sibling] : selector === '#side-panel iframe[data-pane-owner="side"]' ? [pane] : [],
  };
  const documentListeners: Record<string, Array<(event: unknown) => void>> = {};
  class PageElement {}
  // A write, and 「插入到光标处」 for the landing on the left (W3-C2).
  const plan = { context_id: "ctx-1", primary: ["k"], more: [], candidates: [{ key: "k", title: "放进 Goal", available: true, source: { provider_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" } },
    { key: "attach.cursor", origin: "attach", title: "插入到光标处", available: true, source: { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" } }] };
  const context = vm.createContext({
    window: top, document, location: { origin: ORIGIN, href: ORIGIN + "/projects/p/" }, innerWidth: 1440, innerHeight: 900,
    matchMedia: () => ({ matches: false }), getSelection: () => null, addEventListener() {}, MutationObserver: class { observe() {} },
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    CustomEvent: class { constructor(readonly type: string, readonly init: unknown) {} }, crypto: { randomUUID: () => "id" }, AbortController,
    HTMLIFrameElement: class {}, Element: PageElement,
    t: { text: pageText("zh") },
    molisWorkRequest: (path: string, options: { body?: Record<string, unknown> } = {}) => {
      requests.push({ path, body: options.body ?? {} });
      return Promise.resolve(path.endsWith("/candidates") || path.endsWith("/judge") ? { plan, receipt: {} } : {});
    },
  });
  const factory = vm.runInContext(`(${CONTEXT_ACTIONS_FACTORY_SCRIPT})`, context) as (host: unknown) => unknown;
  factory({ translate: (text: string) => text, route: (path: string) => path, showToast() {}, paneMessages: vm.runInContext(PANE_MESSAGES_SCRIPT, context) });
  const settle = async () => { for (let round = 0; round < 6; round += 1) { await new Promise(resolve => setImmediate(resolve)); timers.splice(0).forEach(fn => fn()); } };
  const focus = { context_id: "ctx-1", plugin_id: "system.shelf", activity: "selecting", granularity: "range",
    object: { kind: "shelf_item", id: "item-1", title: "在手材料.md" }, targets: [{ kind: "text_range", role: "paragraph", text: "右栏里选中的一段" }] };
  const send = (source: unknown, origin = ORIGIN, claims: Record<string, unknown> = {}) =>
    windowListeners.forEach(fn => fn({ origin, source, data: { type: "workbench-surface-focus", focus: { ...focus, ...claims } } }));
  const toolbarShown = () => made.some(node => node.className === "mw-ctx" && node.hidden === false);
  // Pages on the left reports where a thing in hand would go: its editor is the landing's element, and hears the flash.
  const flashes: string[] = [];
  const editor = Object.setPrototypeOf(element({ dispatchEvent: (event: { type: string }) => { flashes.push(event.type); return true; } }), PageElement.prototype);
  const land = () => (documentListeners["molis:surface-landing"] ?? []).forEach(fn => fn({ target: editor, detail: { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", object: { kind: "pages_document", id: "doc-1" }, position: "cursor", version: 1 } }));
  const hold = (source: unknown, pointed: unknown, context_id = focus.context_id) =>
    windowListeners.forEach(fn => fn({ origin: ORIGIN, source, data: { type: "workbench-context-hold", context_id, interacting: true, pinned: [], pointed } }));
  const unhandled = (source: unknown, context_id = focus.context_id) =>
    windowListeners.forEach(fn => fn({ origin: ORIGIN, source, data: { type: "workbench-context-action-unhandled", context_id, key: "k", detail: {} } }));
  const moveEditor = () => { editor.closest = (selector: string) => selector === "[data-side-panel]" ? sidePaneCell : null; };
  // A card in the Assistant on this page.
  const inAssistant = Object.setPrototypeOf(element({ closest: (selector: string) => selector === "[data-assistant-island]" ? {} : null }), PageElement.prototype);
  // A surface in this document reports what it has in hand: by default one on the left (not in the right panel or the Assistant).
  const focusHere = (claims: Record<string, unknown>, target: unknown = editor) => (documentListeners["molis:surface-focus"] ?? []).forEach(fn => fn({ target, detail: { ...focus, ...claims } }));
  const moved = Object.setPrototypeOf(element({ closest: (selector: string) => selector === "[data-side-panel] [data-side-body]" ? sidePaneCell : null }), PageElement.prototype);
  return { top, shelf, sibling, pane, moved, stray, requests, told, send, settle, toolbarShown, land, hold, flashes, focusHere, inAssistant, unhandled, moveEditor };
}

test("S-30 AC-S04 a workbench-surface-focus outside a side tool is dropped before asking the host", async () => {
  type Page = ReturnType<typeof contextPage>;
  const refused: Array<[string, (page: Page) => unknown, string?]> = [
    ["the former pane window", page => page.pane.contentWindow],
    ["a same-origin frame that is not a side tab", page => page.stray.contentWindow],
    ["the page itself", page => page.top],
    ["a window that is not a frame here", () => ({ postMessage() {} })],
    ...["http://127.0.0.1:4174", "https://example.com", "null", ""].map((origin): [string, (page: Page) => unknown, string] => [`the Shelf frame, from ${JSON.stringify(origin)}`, page => page.shelf.contentWindow, origin]),
  ];
  for (const [why, source, origin] of refused) {
    const page = contextPage();
    page.send(source(page), origin);
    await page.settle();
    assert.deepEqual(page.requests.filter(request => request.path.startsWith("/api/contextual/")), [], `${why}: nothing asked of the Host`);
    assert.deepEqual(page.told, [], `${why}: no toolbar drawn in any frame`);
    assert.equal(page.toolbarShown(), false, `${why}: no toolbar on the page`);
  }

  // From the Shelf tab's frame it counts: marked as in the side panel and which tab, and that frame draws the toolbar.
  const page = contextPage();
  page.send(page.shelf.contentWindow);
  await page.settle();
  const asked = page.requests.find(request => request.path === "/api/contextual/candidates");
  assert.ok(asked, "the Host is asked for the candidates");
  assert.equal(asked.body.pane_id, "side");
  assert.deepEqual([(asked.body.focus as Record<string, unknown>).place, (asked.body.focus as Record<string, unknown>).side_tab], ["side", `plugin:${SHELF_PLUGIN_ID}/side`]);
  assert.ok(page.told.some(({ to, message }) => to === "shelf" && message.type === "workbench-context-view" && message.op === "render"), "the Shelf frame is told to draw it");
  assert.ok(page.told.every(({ to }) => to === "shelf"), "no other frame hears of it");
  assert.equal(page.toolbarShown(), false, "the page draws none of its own");
  const before = page.requests.length;
  page.unhandled(page.sibling.contentWindow);
  page.unhandled(page.shelf.contentWindow, "ctx-old");
  await page.settle();
  assert.equal(page.requests.length, before, "a sibling or a late reply cannot prepare the choice or create a card");
});

// Anti-corruption §10.28 on #712 and #720: where a surface is (left, right panel and which cell, Assistant) is read from its
// element on this page, never from what it says; before, a split pane or this page's own surface that said "side" kept it.
test("S-30 §10.28 a place or side tab a surface reports of itself is replaced by where its element is", async () => {
  const asked = async (page: ReturnType<typeof contextPage>) => {
    await page.settle();
    const request = page.requests.find(one => one.path === "/api/contextual/candidates");
    assert.ok(request, "the Host is asked for the candidates");
    const focus = request.body.focus as Record<string, unknown>;
    return [focus.place, focus.side_tab];
  };
  const forged = { place: "side", side_tab: "plugin:forged/side" };
  const sidePane = contextPage();
  sidePane.focusHere({ place: "main", side_tab: "plugin:forged/side" }, sidePane.moved);
  assert.deepEqual(await asked(sidePane), ["side", "pane-1"], "a side pane is in its side panel cell, whatever it says");
  const here = contextPage();
  here.focusHere(forged);
  assert.deepEqual(await asked(here), ["main", undefined], "this page's own surface (including CSS Grid split panes) is on the left, whatever it says");
  const island = contextPage();
  island.focusHere({ place: "main", side_tab: "plugin:forged/side" }, island.inAssistant);
  assert.deepEqual(await asked(island), ["assistant", undefined], "a surface in the Assistant is in the Assistant, whatever it says");
  const shelf = contextPage();
  shelf.send(shelf.shelf.contentWindow, ORIGIN, { place: "assistant", side_tab: "plugin:forged/side" });
  assert.deepEqual(await asked(shelf), ["side", `plugin:${SHELF_PLUGIN_ID}/side`], "the Shelf tab is in its own cell of the right panel, whatever it says");
});

test("S-30 W3-C2 a side tab's hold flashes the landing on the left only for an attach key of the page's own plan, and only from that tab", async () => {
  const page = contextPage();
  page.land();
  page.send(page.shelf.contentWindow);
  await page.settle();
  // Whatever the frame names is looked up in the plan this page holds; anything else flashes nothing.
  for (const pointed of [["k"], [7, null, {}], "attach.cursor", { 0: "attach.cursor", length: 1 }, ["attach.other"], [], undefined]) {
    page.hold(page.shelf.contentWindow, pointed);
    assert.deepEqual(page.flashes, [], `pointed ${JSON.stringify(pointed)}: nothing flashes`);
  }
  // Another source with a valid key, or the tab about a passage it no longer holds: dropped before the key is read.
  page.hold(page.stray.contentWindow, ["attach.cursor"]);
  page.hold(page.sibling.contentWindow, ["attach.cursor"]);
  page.hold(page.top, ["attach.cursor"]);
  page.hold(page.pane.contentWindow, ["attach.cursor"]);
  page.hold(page.shelf.contentWindow, ["attach.cursor"], "ctx-old");
  assert.deepEqual(page.flashes, [], "not from the frame that holds what is in hand: nothing flashes");
  // From the Shelf tab, hovering 「插入到光标处」 (on its bar or in its menu): the landing flashes once, not again while it stays under the pointer.
  page.hold(page.shelf.contentWindow, ["k", "attach.cursor"]);
  page.hold(page.shelf.contentWindow, ["attach.cursor"]);
  assert.deepEqual(page.flashes, ["molis:surface-landing-flash"]);
  page.hold(page.shelf.contentWindow, []);
  page.hold(page.shelf.contentWindow, ["attach.cursor"]);
  assert.deepEqual(page.flashes, ["molis:surface-landing-flash", "molis:surface-landing-flash"], "left and came back: it flashes again");
  page.hold(page.shelf.contentWindow, []);
  page.moveEditor();
  page.hold(page.shelf.contentWindow, ["attach.cursor"]);
  assert.equal(page.flashes.length, 2, "a live editor moved to the side is no longer the landing on the left");
});

// S-30 RAC-2801 / RAC-2802 (folded from tests/issue-global-navigation.e2e.test.ts):
// Side-panel shortcut relay (`molis:side-key` Mod+K / Mod+F) runs the real shipped SIDE_PANEL_SCRIPT
// and accepts only a connected, visible, non-inert, unfolded `#side-panel iframe[data-side-frame]` at this origin.
test("S-30 RAC-2801 RAC-2802: native search from the nested Issue composer rejects invisible, inactive, closed, or foreign senders", () => {
  const localeFile = new URL("../apps/workbench/resources/locales/zh.json", import.meta.url);
  const pack = parseLocalePack(readFileSync(localeFile, "utf8"), { file: localeFile.pathname, owner: WORKBENCH_TEXT_OWNER });
  assert.ok(pack.ok);
  const uninstall = installTextForTest({ locale: "zh", packs: [pack.value] });
  let sidePanelScript: string;
  try {
    const renderer = createWorkbenchRenderer({
      locale: { ...createWorkbenchLocale(() => "zh"), readText: uiText.text },
      desktop: { bootstrapScript: "" },
      catalogTextPacks: () => [],
    });
    const html = renderer.renderMolisWorkProjectIndex([], "tok");
    // The bundler can share a string prefix across several messages. Locate the actual bundle, then exercise its shortcuts below.
    assert.ok(SIDE_PANEL_SCRIPT.length > 0, "the built side panel is present");
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map(match => match[1]!).find(code => code.endsWith(SIDE_PANEL_SCRIPT));
    assert.ok(script, "the chooser's inline script ends with the built side panel");
    sidePanelScript = script.slice(-SIDE_PANEL_SCRIPT.length);
  } finally { uninstall(); }

  type MockEl = {
    attrs: Record<string, string>;
    dataset: Record<string, string>;
    style: Record<string, string> & { setProperty(k: string, v: string): void };
    classList: { add(...c: string[]): void; remove(...c: string[]): void; toggle(c: string, force?: boolean): void; contains(c: string): boolean };
    hidden: boolean;
    inert: boolean;
    isConnected: boolean;
    tabIndex: number;
    id: string;
    className: string;
    textContent: string;
    title: string;
    parentElement: MockEl | null;
    children: MockEl[];
    contentWindow?: Record<string, unknown>;
    listeners: Record<string, Array<(event: unknown) => void>>;
    setAttribute(k: string, v: unknown): void;
    getAttribute(k: string): string | null;
    hasAttribute(k: string): boolean;
    removeAttribute(k: string): void;
    toggleAttribute(k: string, force?: boolean): boolean;
    addEventListener(type: string, fn: (event: unknown) => void): void;
    append(...nodes: MockEl[]): void;
    after(...nodes: MockEl[]): void;
    replaceChildren(...nodes: MockEl[]): void;
    remove(): void;
    focus(): void;
    matches(sel: string): boolean;
    closest(sel: string): MockEl | null;
    querySelector(sel: string): MockEl | null;
    querySelectorAll(sel: string): MockEl[];
    contains(node: unknown): boolean;
    getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
    checkVisibility(opts?: { checkVisibilityCSS?: boolean }): boolean;
    hidePopover(): void;
    showPopover(): void;
  };
  const makeEl = (overrides: Partial<MockEl> = {}): MockEl => {
    const classes = new Set<string>();
    const el: MockEl = {
      attrs: {}, dataset: {},
      style: Object.assign({} as Record<string, string>, { setProperty(this: Record<string, string>, k: string, v: string) { this[k] = v; } }),
      classList: { add(...c) { c.forEach(x => classes.add(x)); }, remove(...c) { c.forEach(x => classes.delete(x)); }, toggle(c, force) { if (force ?? !classes.has(c)) classes.add(c); else classes.delete(c); }, contains(c) { return classes.has(c); } },
      hidden: false, inert: false, isConnected: true, tabIndex: 0, id: "", className: "", textContent: "", title: "",
      parentElement: null, children: [], listeners: {},
      setAttribute(k, v) { el.attrs[k] = String(v); },
      getAttribute(k) { return Object.hasOwn(el.attrs, k) ? el.attrs[k]! : null; },
      hasAttribute(k) { return Object.hasOwn(el.attrs, k); },
      removeAttribute(k) { delete el.attrs[k]; },
      toggleAttribute(k, force) { const on = force ?? !Object.hasOwn(el.attrs, k); if (on) el.attrs[k] = ""; else delete el.attrs[k]; return on; },
      addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); },
      append(...nodes) { for (const n of nodes) if (n && typeof n === "object") { n.parentElement = el; el.children.push(n); } },
      after() {},
      replaceChildren(...nodes) { el.children = []; el.append(...nodes); },
      remove() { el.isConnected = false; if (el.parentElement) el.parentElement.children = el.parentElement.children.filter(c => c !== el); },
      focus() {},
      matches() { return false; },
      closest(sel) {
        for (let cur: MockEl | null = el; cur; cur = cur.parentElement) {
          if (sel === "[data-side-block]" && "sideBlock" in cur.dataset) return cur;
          if (sel === "[data-side-switch]" && "sideFold" in cur.dataset) return cur;
          if (sel === "[inert]" && cur.inert) return cur;
          if (sel === "[data-side-body]" && "sideBody" in cur.dataset) return cur;
          if (sel === "[hidden]" && cur.hidden) return cur;
        }
        return null;
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      contains(node) { return node === el || el.children.some(c => c.contains(node)); },
      getBoundingClientRect() { return { left: 0, top: 0, right: 360, bottom: 800, width: 360, height: 800 }; },
      checkVisibility() { return el.isConnected && !el.hidden && el.style.visibility !== "hidden" && !el.closest("[hidden]") && !el.closest("[data-side-block]")?.hasAttribute("data-folded"); },
      hidePopover() {}, showPopover() {},
      ...overrides,
    };
    return el;
  };

  const key = `plugin:${builtinPluginUuid("issues")}/capture`;
  const tool = makeEl({ dataset: { sideTool: key, sidePlugin: key.slice(7) } });
  const block = makeEl({ dataset: { sideBlock: key }, hidden: true });
  const fold = makeEl({ dataset: { sideFold: "" } });
  const body = makeEl({ dataset: { sideBody: key } });
  block.append(fold, body);
  const issueFrame = makeEl({
    dataset: { sideFrame: "" },
    contentWindow: { name: "issue-capture-frame", postMessage() {} },
  });
  const foreignFrame = makeEl({ contentWindow: { name: "foreign-shortcut" } });
  body.append(issueFrame);
  block.querySelector = sel => sel === "[data-side-switch]" || sel === "[data-side-label]" ? fold : sel === "iframe[data-side-frame]" ? issueFrame : null;
  const panel = Object.assign(makeEl({ id: "side-panel" }), { firstElementChild: block });
  panel.append(block);
  panel.querySelectorAll = sel => sel === "[data-side-block]" ? [block] : [];
  const tools = makeEl();
  tools.querySelectorAll = sel => sel === "[data-side-tool]" ? [tool] : [];
  const docBody = makeEl();
  const windowListeners: Record<string, Array<(event: unknown) => void>> = {};
  const documentListeners: Record<string, Array<(event: unknown) => void>> = {};
  const dispatchedKeys: Array<{ type: string; key: string; metaKey: boolean; ctrlKey: boolean }> = [];
  class MockKeyboardEvent {
    readonly key: string; readonly metaKey: boolean; readonly ctrlKey: boolean;
    constructor(readonly type: string, init: { key: string; metaKey?: boolean; ctrlKey?: boolean } = { key: "" }) {
      this.key = init.key; this.metaKey = Boolean(init.metaKey); this.ctrlKey = Boolean(init.ctrlKey);
    }
  }
  const top: Record<string, unknown> = {
    addEventListener(type: string, fn: (event: unknown) => void) { (windowListeners[type] ||= []).push(fn); },
    dispatchEvent(event: unknown) {
      if (event instanceof MockKeyboardEvent && event.type === "keydown") dispatchedKeys.push(event);
      return true;
    },
    innerWidth: 1440, innerHeight: 900,
    location: { origin: ORIGIN, pathname: "/", search: "" },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
    setTimeout: () => 0, clearTimeout() {},
  };
  top.window = top;
  const storage = new Map<string, string>();
  const mockStorage = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); }, removeItem: (k: string) => { storage.delete(k); } };
  const document = {
    body: docBody,
    documentElement: makeEl(),
    activeElement: docBody,
    createElement: () => makeEl(),
    querySelector(sel: string) {
      if (sel === "[data-tab-workspace]") return null;
      if (sel === "[data-side-panel]") return panel;
      if (sel === "[data-side-tools]") return tools;
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel === "#side-panel iframe[data-side-frame]") return issueFrame.isConnected ? [issueFrame] : [];
      return [];
    },
    addEventListener(type: string, fn: (event: unknown) => void) { (documentListeners[type] ||= []).push(fn); },
    dispatchEvent(event: { type: string }) { (documentListeners[event.type] ?? []).forEach(fn => fn(event)); return true; },
  };
  const ctx = vm.createContext({
    ...top, window: top, document, crypto,
    ResizeObserver: class { observe() {} },
    navigator: { platform: "MacIntel", userAgentData: { platform: "macOS" } },
    localStorage: mockStorage, sessionStorage: mockStorage,
    MutationObserver: class { observe() {} disconnect() {} },
    CustomEvent: class { constructor(readonly type: string, readonly init?: { detail?: unknown }) {} get detail() { return this.init?.detail; } },
    KeyboardEvent: MockKeyboardEvent,
    t: { text: pageText("zh") },
  });
  vm.runInContext(sidePanelScript, ctx);

  const sendMessage = (data: unknown, source: unknown = issueFrame.contentWindow, origin = ORIGIN) => {
    for (const fn of windowListeners.message ?? []) fn({ origin, source, data });
  };
  const openSide = () => {
    for (const fn of documentListeners["molis:side-open"] ?? []) fn({ detail: { tab: "plugin", view: `${builtinPluginUuid("issues")}/capture` }, preventDefault() {} });
  };
  const closeSide = () => sendMessage({ type: "molis:side-close" }, issueFrame.contentWindow, ORIGIN);

  // Panel closed: even a valid frame cannot trigger Mod+K.
  sendMessage({ type: "molis:side-key", keys: "Mod+K" });
  assert.deepEqual(dispatchedKeys, [] as typeof dispatchedKeys, "closed side panel refuses Mod+K");

  // Open side panel: valid Mod+K and Mod+F from connected visible current frame relay to shell keydown.
  openSide();
  assert.equal(docBody.dataset.sideOpen, "true");
  sendMessage({ type: "molis:side-key", keys: "Mod+K" });
  sendMessage({ type: "molis:side-key", keys: "Mod+F" });
  assert.deepEqual(dispatchedKeys.map(e => ({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey })), [
    { key: "K", metaKey: true, ctrlKey: false },
    { key: "F", metaKey: true, ctrlKey: false },
  ], "valid connected, visible, current side frame relays Mod+K and Mod+F");
  dispatchedKeys.length = 0;

  // Refusals: invalid chord, wrong origin, foreign iframe, page itself, hidden body, visibility:hidden frame,
  // inert body, folded block, closed panel, and disconnected frame.
  sendMessage({ type: "molis:side-key", keys: "Mod+Shift+K" });
  sendMessage({ type: "molis:side-key", keys: "Mod+K" }, issueFrame.contentWindow, "https://wrong-origin.invalid");
  sendMessage({ type: "molis:side-key", keys: "Mod+K" }, foreignFrame.contentWindow, ORIGIN);
  sendMessage({ type: "molis:side-key", keys: "Mod+K" }, top, ORIGIN);

  body.hidden = true;
  sendMessage({ type: "molis:side-key", keys: "Mod+K" });
  body.hidden = false;

  issueFrame.style.visibility = "hidden";
  sendMessage({ type: "molis:side-key", keys: "Mod+K" });
  issueFrame.style.visibility = "";

  body.inert = true;
  sendMessage({ type: "molis:side-key", keys: "Mod+K" });
  body.inert = false;

  block.hidden = true;
  sendMessage({ type: "molis:side-key", keys: "Mod+K" });
  block.hidden = false;

  closeSide();
  assert.equal(docBody.dataset.sideOpen, "false");
  sendMessage({ type: "molis:side-key", keys: "Mod+K" });

  openSide();
  issueFrame.remove();
  sendMessage({ type: "molis:side-key", keys: "Mod+K" });

  assert.deepEqual(dispatchedKeys, [], "all invisible, inactive, closed, disconnected, wrong-origin, or foreign senders are refused");
});

test("S-30 molis:side-open strips close and molis:side-key Mod+Backslash/chord enforce visibility and non-inert", () => {
  const localeFile = new URL("../apps/workbench/resources/locales/zh.json", import.meta.url);
  const pack = parseLocalePack(readFileSync(localeFile, "utf8"), { file: localeFile.pathname, owner: WORKBENCH_TEXT_OWNER });
  assert.ok(pack.ok);
  const uninstall = installTextForTest({ locale: "zh", packs: [pack.value] });
  try {
    type MockEl = {
      attrs: Record<string, string>;
      dataset: Record<string, string>;
      style: Record<string, string> & { setProperty(k: string, v: string): void };
      classList: { add(...c: string[]): void; remove(...c: string[]): void; toggle(c: string, force?: boolean): void; contains(c: string): boolean };
      hidden: boolean;
      inert: boolean;
      isConnected: boolean;
      tabIndex: number;
      id: string;
      className: string;
      textContent: string;
      title: string;
      parentElement: MockEl | null;
      children: MockEl[];
      firstElementChild: MockEl | null;
      nextElementSibling: MockEl | null;
      contentWindow?: Record<string, unknown>;
      listeners: Record<string, Array<(event: unknown) => void>>;
      setAttribute(k: string, v: unknown): void;
      getAttribute(k: string): string | null;
      hasAttribute(k: string): boolean;
      removeAttribute(k: string): void;
      toggleAttribute(k: string, force?: boolean): boolean;
      addEventListener(type: string, fn: (event: unknown) => void): void;
      append(...nodes: MockEl[]): void;
      after(...nodes: MockEl[]): void;
      insertBefore(node: MockEl, before: MockEl | null): MockEl;
      replaceChildren(...nodes: MockEl[]): void;
      remove(): void;
      focus(): void;
      matches(sel: string): boolean;
      closest(sel: string): MockEl | null;
      querySelector(sel: string): MockEl | null;
      querySelectorAll(sel: string): MockEl[];
      contains(node: unknown): boolean;
      getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
      checkVisibility(opts?: { checkVisibilityCSS?: boolean }): boolean;
      hidePopover(): void;
      showPopover(): void;
    };
    const syncSiblings = (parent: MockEl) => {
      parent.firstElementChild = parent.children[0] ?? null;
      for (let i = 0; i < parent.children.length; i += 1) {
        parent.children[i]!.nextElementSibling = parent.children[i + 1] ?? null;
      }
    };
    const makeEl = (overrides: Partial<MockEl> = {}): MockEl => {
      const classes = new Set<string>();
      const el: MockEl = {
        attrs: {}, dataset: {},
        style: Object.assign({} as Record<string, string>, { setProperty(this: Record<string, string>, k: string, v: string) { this[k] = v; } }),
        classList: { add(...c) { c.forEach(x => classes.add(x)); }, remove(...c) { c.forEach(x => classes.delete(x)); }, toggle(c, force) { if (force ?? !classes.has(c)) classes.add(c); else classes.delete(c); }, contains(c) { return classes.has(c); } },
        hidden: false, inert: false, isConnected: true, tabIndex: 0, id: "", className: "", textContent: "", title: "",
        parentElement: null, children: [], firstElementChild: null, nextElementSibling: null, listeners: {},
        setAttribute(k, v) { el.attrs[k] = String(v); },
        getAttribute(k) { return Object.hasOwn(el.attrs, k) ? el.attrs[k]! : null; },
        hasAttribute(k) { return Object.hasOwn(el.attrs, k); },
        removeAttribute(k) { delete el.attrs[k]; },
        toggleAttribute(k, force) { const on = force ?? !Object.hasOwn(el.attrs, k); if (on) el.attrs[k] = ""; else delete el.attrs[k]; return on; },
        addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); },
        append(...nodes) {
          for (const n of nodes) if (n && typeof n === "object") { n.parentElement = el; el.children.push(n); }
          syncSiblings(el);
        },
        after() {},
        insertBefore(node, before) {
          el.children = el.children.filter(c => c !== node);
          const at = before ? el.children.indexOf(before) : -1;
          node.parentElement = el;
          if (at >= 0) el.children.splice(at, 0, node);
          else el.children.push(node);
          syncSiblings(el);
          return node;
        },
        replaceChildren(...nodes) { el.children = []; el.append(...nodes); },
        remove() { el.isConnected = false; if (el.parentElement) { el.parentElement.children = el.parentElement.children.filter(c => c !== el); syncSiblings(el.parentElement); } },
        focus() {},
        matches() { return false; },
        closest(sel) {
          for (let cur: MockEl | null = el; cur; cur = cur.parentElement) {
            if (sel === "[data-side-block]" && "sideBlock" in cur.dataset) return cur;
            if (sel === "[data-side-switch]" && "sideFold" in cur.dataset) return cur;
            if (sel === "[inert]" && cur.inert) return cur;
            if (sel === "[data-side-body]" && "sideBody" in cur.dataset) return cur;
            if (sel === "[hidden]" && cur.hidden) return cur;
          }
          return null;
        },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        contains(node) { return node === el || el.children.some(c => c.contains(node)); },
        getBoundingClientRect() { return { left: 0, top: 0, right: 360, bottom: 800, width: 360, height: 800 }; },
        checkVisibility() { return el.isConnected && !el.hidden && el.style.visibility !== "hidden" && !el.closest("[hidden]") && !el.closest("[data-side-block]")?.hasAttribute("data-folded"); },
        hidePopover() {}, showPopover() {},
        ...overrides,
      };
      return el;
    };

    const issuesView = `${builtinPluginUuid("issues")}/capture`;
    const keyA = `plugin:${issuesView}`;
    const keyB = "browser";
    const makeBlock = (key: string, sideKeys?: string) => {
      const tool = makeEl({ dataset: { sideTool: key, sidePlugin: key.startsWith("plugin:") ? key.slice(7) : "", ...(sideKeys ? { sideKeys } : {}) } });
      const block = makeEl({ dataset: { sideBlock: key }, hidden: true });
      const fold = makeEl({ dataset: { sideFold: "" } });
      const body = makeEl({ dataset: { sideBody: key } });
      const frame = makeEl({ dataset: { sideFrame: "" }, contentWindow: { name: key, postMessage() {} } });
      body.append(frame);
      block.append(fold, body);
      block.querySelector = sel => sel === "[data-side-switch]" || sel === "[data-side-label]" ? fold : sel === "iframe[data-side-frame]" ? frame : null;
      return { tool, block, fold, body, frame };
    };
    const a = makeBlock(keyA, "Mod+Shift+I");
    const b = makeBlock(keyB, "Mod+Shift+B");
    const foreignFrame = makeEl({ contentWindow: { name: "foreign-frame" } });
    const panel = makeEl({ id: "side-panel" });
    panel.append(a.block, b.block);
    panel.querySelectorAll = sel => sel === "[data-side-block]" ? [a.block, b.block] : [];
    const tools = makeEl();
    tools.querySelectorAll = sel => sel === "[data-side-tool]" ? [a.tool, b.tool] : [];
    const docBody = makeEl();
    const windowListeners: Record<string, Array<(event: unknown) => void>> = {};
    const documentListeners: Record<string, Array<(event: unknown) => void>> = {};
    const top: Record<string, unknown> = {
      addEventListener(type: string, fn: (event: unknown) => void) { (windowListeners[type] ||= []).push(fn); },
      dispatchEvent() { return true; },
      innerWidth: 1440, innerHeight: 900,
      location: { origin: ORIGIN, pathname: "/", search: "" },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
      setTimeout: () => 0, clearTimeout() {},
    };
    top.window = top;
    const storage = new Map<string, string>();
    const mockStorage = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); }, removeItem: (k: string) => { storage.delete(k); } };
    const document = {
      body: docBody,
      documentElement: makeEl(),
      activeElement: docBody,
      createElement: () => makeEl(),
      querySelector(sel: string) {
        if (sel === "[data-tab-workspace]") return null;
        if (sel === "[data-side-panel]") return panel;
        if (sel === "[data-side-tools]") return tools;
        return null;
      },
      querySelectorAll(sel: string) {
        if (sel === "#side-panel iframe[data-side-frame]") return [a.frame, b.frame].filter(f => f.isConnected);
        return [];
      },
      addEventListener(type: string, fn: (event: unknown) => void) { (documentListeners[type] ||= []).push(fn); },
      dispatchEvent(event: { type: string }) { (documentListeners[event.type] ?? []).forEach(fn => fn(event)); return true; },
    };
    const ctx = vm.createContext({
      ...top, window: top, document, crypto,
      ResizeObserver: class { observe() {} },
      navigator: { platform: "MacIntel", userAgentData: { platform: "macOS" } },
      localStorage: mockStorage, sessionStorage: mockStorage,
      MutationObserver: class { observe() {} disconnect() {} },
      CustomEvent: class { constructor(readonly type: string, readonly init?: { detail?: unknown }) {} get detail() { return this.init?.detail; } },
      KeyboardEvent: class { constructor(readonly type: string, readonly init?: unknown) {} },
      t: { text: pageText("zh") },
    });
    vm.runInContext(SIDE_PANEL_SCRIPT, ctx);

    const sendMessage = (data: unknown, source: unknown, origin = ORIGIN) => {
      for (const fn of windowListeners.message ?? []) fn({ origin, source, data });
    };
    const openFromDocument = (detail: Record<string, unknown>) => {
      for (const fn of documentListeners["molis:side-open"] ?? []) fn({ detail, preventDefault() {} });
    };

    // S-30: while side panel is closed/hidden, neither foreign frames nor hidden side frames may open blocks via postMessage.
    sendMessage({ type: "molis:side-open", tab: "plugin", view: issuesView, focus: true }, foreignFrame.contentWindow);
    sendMessage({ type: "molis:side-open", tab: "plugin", view: issuesView, focus: true }, a.frame.contentWindow);
    sendMessage({ type: "molis:side-open", tab: keyB, focus: true }, a.frame.contentWindow);
    assert.equal(a.block.hidden, true, "hidden/foreign postMessage molis:side-open cannot open plugin block");
    assert.equal(b.block.hidden, true, "hidden/foreign postMessage molis:side-open cannot open browser block");
    assert.notEqual(docBody.dataset.sideOpen, "true", "side panel stays closed on refused postMessage molis:side-open");

    // Main-stage CustomEvent path remains unaffected and opens block A.
    openFromDocument({ tab: "plugin", view: issuesView });
    assert.equal(a.block.hidden, false, "main-stage CustomEvent opens side block A");
    assert.equal(docBody.dataset.sideOpen, "true");

    // S-30: molis:side-open via postMessage refuses foreign, wrong-origin, hidden, visibility:hidden, inert, and folded frames.
    sendMessage({ type: "molis:side-open", tab: keyB, focus: true }, foreignFrame.contentWindow);
    sendMessage({ type: "molis:side-open", tab: keyB, focus: true }, a.frame.contentWindow, "https://wrong-origin.invalid");
    a.body.hidden = true;
    sendMessage({ type: "molis:side-open", tab: keyB, focus: true }, a.frame.contentWindow);
    a.body.hidden = false;
    a.frame.style.visibility = "hidden";
    sendMessage({ type: "molis:side-open", tab: keyB, focus: true }, a.frame.contentWindow);
    a.frame.style.visibility = "";
    a.body.inert = true;
    sendMessage({ type: "molis:side-open", tab: keyB, focus: true }, a.frame.contentWindow);
    a.body.inert = false;
    a.block.toggleAttribute("data-folded", true);
    sendMessage({ type: "molis:side-open", tab: keyB, focus: true }, a.frame.contentWindow);
    a.block.toggleAttribute("data-folded", false);
    assert.equal(b.block.hidden, true, "foreign, wrong-origin, hidden, visibility:hidden, inert, and folded frames cannot open side blocks");

    // Visible, active, non-inert side frame CAN open another block via molis:side-open.
    sendMessage({ type: "molis:side-open", tab: keyB, target: { url: "https://example.com" }, focus: false }, a.frame.contentWindow);
    assert.equal(a.block.hidden, true);
    assert.equal(b.block.hidden, false);
    assert.equal(docBody.dataset.sideOpen, "true");

    sendMessage({ type: "molis:side-key", keys: "Mod+Backslash" }, a.frame.contentWindow);
    assert.equal(docBody.dataset.sideOpen, "true", "the previous tool can no longer toggle the panel");

    // S-30: a side frame or any same-origin iframe cannot pass { close: true } on molis:side-open to close another block.
    sendMessage({ type: "molis:side-open", tab: keyB, close: true }, a.frame.contentWindow);
    sendMessage({ type: "molis:side-open", tab: keyB, close: true }, foreignFrame.contentWindow);
    sendMessage({ type: "molis:side-open", tab: "plugin", view: issuesView, close: true }, b.frame.contentWindow);
    assert.equal(b.block.hidden, true, "the allowed open selects the target even when it carries close: true");
    assert.equal(a.block.hidden, false, "plugin block stays open when molis:side-open carries close: true");

    // S-30: molis:side-key Mod+Backslash and side.chord refuse foreign, hidden, visibility:hidden, inert, and folded frames.
    sendMessage({ type: "molis:side-key", keys: "Mod+Backslash" }, foreignFrame.contentWindow);
    assert.equal(docBody.dataset.sideOpen, "true", "foreign frame cannot toggleAll via Mod+Backslash");
    sendMessage({ type: "molis:side-key", keys: "Mod+Shift+B" }, foreignFrame.contentWindow);
    assert.equal(b.block.hidden, true, "foreign frame cannot trigger side.chord");

    a.body.hidden = true;
    sendMessage({ type: "molis:side-key", keys: "Mod+Backslash" }, a.frame.contentWindow);
    sendMessage({ type: "molis:side-key", keys: "Mod+Shift+B" }, a.frame.contentWindow);
    assert.equal(docBody.dataset.sideOpen, "true", "hidden body cannot toggleAll");
    assert.equal(b.block.hidden, true, "hidden body cannot trigger chord");
    a.body.hidden = false;

    a.frame.style.visibility = "hidden";
    sendMessage({ type: "molis:side-key", keys: "Mod+Backslash" }, a.frame.contentWindow);
    assert.equal(docBody.dataset.sideOpen, "true", "visibility:hidden frame cannot toggleAll");
    a.frame.style.visibility = "";

    a.body.inert = true;
    sendMessage({ type: "molis:side-key", keys: "Mod+Backslash" }, a.frame.contentWindow);
    sendMessage({ type: "molis:side-key", keys: "Mod+Shift+B" }, a.frame.contentWindow);
    assert.equal(docBody.dataset.sideOpen, "true", "inert frame cannot toggleAll");
    assert.equal(b.block.hidden, true, "inert frame cannot trigger chord");
    a.body.inert = false;

    a.block.toggleAttribute("data-folded", true);
    sendMessage({ type: "molis:side-key", keys: "Mod+Backslash" }, a.frame.contentWindow);
    assert.equal(docBody.dataset.sideOpen, "true", "folded block frame cannot toggleAll");
    a.block.toggleAttribute("data-folded", false);

    // Visible, non-inert side frame CAN toggleAll with Mod+Backslash (closes column), and once closed, hidden frame cannot re-open it.
    sendMessage({ type: "molis:side-key", keys: "Mod+Backslash" }, a.frame.contentWindow);
    assert.equal(docBody.dataset.sideOpen, "false", "visible active side frame toggles column closed");
    sendMessage({ type: "molis:side-key", keys: "Mod+Backslash" }, a.frame.contentWindow);
    assert.equal(docBody.dataset.sideOpen, "false", "closed panel frame cannot toggle column back open");

    // Closed panel also refuses molis:side-open from foreign or hidden side frames.
    sendMessage({ type: "molis:side-open", tab: keyB }, foreignFrame.contentWindow);
    sendMessage({ type: "molis:side-open", tab: keyB }, a.frame.contentWindow);
    assert.equal(docBody.dataset.sideOpen, "false", "closed panel refuses postMessage molis:side-open");

    // Reopen via trusted document CustomEvent and verify molis:side-close still closes ONLY the sender's own block.
    openFromDocument({ tab: "plugin", view: issuesView });
    openFromDocument({ tab: keyB });
    assert.equal(a.block.hidden, true);
    assert.equal(b.block.hidden, false);
    sendMessage({ type: "molis:side-close" }, a.frame.contentWindow);
    assert.equal(b.block.hidden, false, "a hidden frame cannot close the selected tool");
    sendMessage({ type: "molis:side-close" }, b.frame.contentWindow);
    assert.equal(docBody.dataset.sideOpen, "false", "the visible frame can close its own block");
    openFromDocument({});
    assert.equal(docBody.dataset.sideOpen, "false", "both senders closed their own blocks, leaving nothing to reopen");
    openFromDocument({ tab: "plugin", view: issuesView });
    openFromDocument({ tab: keyB });
    sendMessage({ type: "molis:side-close" }, b.frame.contentWindow);
    openFromDocument({});
    assert.equal(a.block.hidden, false, "a close from B preserves A until A closes itself");
    assert.equal(b.block.hidden, true);

    // S-30: a main-stage sandboxed plugin sending molis:side-open over MessagePort (`plugin-frame/messages.ts`)
    // must also have `close` stripped before dispatching onto `document` -> `side-panel.ts`.
    const messagesEntry = fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/messaging.ts", import.meta.url));
    const messagesBundle = buildSync({
      entryPoints: [messagesEntry], bundle: true, write: false, platform: "browser", format: "iife", globalName: "pluginFrameMessages",
    }).outputFiles[0]!.text;
    const forwardedParentPosts: unknown[] = [];
    const messagesSandbox: Record<string, unknown> = {
      window: undefined,
      parent: { postMessage: (msg: unknown) => forwardedParentPosts.push(msg) },
      location: { origin: ORIGIN },
      CustomEvent: class {
        type: string;
        detail: unknown;
        defaultPrevented = false;
        constructor(type: string, init?: { detail?: unknown }) { this.type = type; this.detail = init?.detail; }
        preventDefault() { this.defaultPrevented = true; }
      },
      document: {
        dispatchEvent(ev: { type: string; detail?: unknown }) {
          for (const fn of documentListeners[ev.type] ?? []) fn(ev);
          return true;
        },
      },
    };
    messagesSandbox.window = messagesSandbox;
    vm.runInNewContext(messagesBundle, messagesSandbox);
    const { pageMessages } = messagesSandbox.pluginFrameMessages as {
      pageMessages(port: unknown, scope: unknown, pluginId: string, side: boolean, root: unknown): (msg: unknown) => void;
    };
    const fakeScope = { visible: true, listen() { return () => {}; } };
    const fakeRoot = { closest: () => null, dispatchEvent() { return true; } };
    const pluginOwnerId = issuesView.split("/")[0]!;
    const mainReceive = pageMessages({ postMessage() {} }, fakeScope, pluginOwnerId, false, fakeRoot);
    const sideReceive = pageMessages({ postMessage() {} }, fakeScope, pluginOwnerId, true, fakeRoot);

    // Main-stage plugin opens block A legitimately (without close), then tries to close both A and B via close: true.
    mainReceive({ type: "molis:side-open", tab: "plugin", view: issuesView, focus: false });
    assert.equal(a.block.hidden, false, "main-stage plugin can open side block via MessagePort");
    assert.equal(b.block.hidden, true);
    mainReceive({ type: "molis:side-open", tab: keyB, close: true });
    assert.equal(b.block.hidden, false, "the close flag was stripped and B was selected");
    mainReceive({ type: "molis:side-open", tab: "plugin", view: issuesView, close: true });
    assert.equal(b.block.hidden, true, "selecting A puts B in the background");
    assert.equal(a.block.hidden, false, "main-stage MessagePort molis:side-open with close: true cannot close a plugin block");

    // Side-hosted plugin forwarding to parent window also strips close before postMessage, and only forwards while visible (S-30).
    sideReceive({ type: "molis:side-open", tab: keyB, target: { id: "x" }, focus: true, close: true });
    assert.deepEqual(JSON.parse(JSON.stringify(forwardedParentPosts)), [{ type: "molis:side-open", tab: keyB, target: { id: "x" }, focus: true }]);
    sendMessage({ type: "molis:side-close" }, a.frame.contentWindow);
    assert.equal(a.block.hidden, true);
    fakeScope.visible = false;
    sideReceive({ type: "molis:side-open", tab: keyB, target: { id: "hidden" }, focus: true });
    mainReceive({ type: "molis:side-open", tab: "plugin", view: issuesView, focus: true });
    assert.equal(forwardedParentPosts.length, 1, "hidden side plugin frame does not forward molis:side-open to parent");
    assert.equal(a.block.hidden, true, "hidden main-stage plugin frame does not dispatch molis:side-open");
    fakeScope.visible = true;
  } finally { uninstall(); }
});

// S-30 FBR-05/FBR-06 (folded from tests/workbench-frame-container.e2e.test.ts):
// Cold content picker pagination drops ALL candidates of an owner when a later page is refused (403) while keeping
// other authorized owners available, and a drag handle refuses references outside its original projection.
test("S-30 FBR-05 FBR-06 cold frame-assets pagination drops all candidates on later-page 403 and drag handle rejects later-arriving references outside original projection", async () => {
  const entry = fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/frame-assets.ts", import.meta.url));
  const bundle = buildSync({
    entryPoints: [entry], bundle: true, write: false, platform: "browser", format: "iife", globalName: "frameAssetsMod",
  }).outputFiles[0]!.text;

  const makeOwnerRoot = (owner: string, client: string, producer: string, assets: Record<string, string>) => ({
    isConnected: true,
    dataset: { pluginOwner: owner, pluginClient: client, pluginProducer: producer, pluginContribution: owner + ".ui", pluginSurface: "workbench", pluginSlot: "workbench.main" },
    querySelector(sel: string) {
      return sel === ":scope > script[data-plugin-initial]" ? { textContent: JSON.stringify({ query: true, assets }) } : null;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 400 }),
  });

  const feedRoot = makeOwnerRoot("feed-owner", builtinPluginUuid("feed"), "feed-prod-1", { page: "1" });
  const notesRoot = makeOwnerRoot("notes-owner", "notes", "notes-prod-1", {});
  const note = (id: string) => ({ kind: "note", reference: { kind: "note_item", id }, id, title: "Authorized Note" });
  const notesInitial = { data: { frame_assets: { items: [note("n1")] } } };
  const notesReloadWithLate = { data: { frame_assets: { items: [note("n1"), note("n2")] } } };
  let notesPage = notesInitial;
  let dragId = 0;
  let seq = 0;
  const deletedPages: string[] = [];
  let page2Refused = false;
  const answer = (producer: string, page: unknown) => new Response(JSON.stringify({ producer, page }), {
    status: 200, headers: { "content-language": "zh", "content-type": "application/json" },
  });
  const molisWorkRequest = Object.assign(async (url: string, init: { as?: string; method?: string; headers?: Record<string, string>; body?: Record<string, unknown> } = {}) => {
    if (init.method === "DELETE" && url.includes("/api/host/plugin-pages/")) {
      deletedPages.push(url.split("/").at(-1)!);
      return {};
    }
    if (url.endsWith("/api/host/plugin-pages")) return { page_id: "tmp-page-" + (++seq) };
    if (url.endsWith("/api/host/plugin-page-check")) return { ok: true };
    if (init.as === "response" && url.includes("/api/stage/notes?")) return answer("notes-prod-1", notesPage);
    if (init.as === "response" && url.includes(`/api/stage/${builtinPluginUuid("feed")}`)) {
      if (url.includes("page=1")) return answer("feed-prod-1", { data: { frame_assets: {
        items: [{ kind: "feed", reference: { kind: "feed_item", id: "f1" }, id: "f1", title: "Feed Page 1" }], next_input: { page: "2" },
      } } });
      assert.ok(url.includes("page=2"));
      page2Refused = true;
      return new Response(JSON.stringify({ error: "Forbidden", code: "actions.forbidden" }), { status: 403, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected request: " + url);
  }, { text: () => "Request failed" });

  const doc = {
    documentElement: { lang: "zh" },
    body: { dataset: { routePrefix: "/projects/p1" } },
    createElement: () => ({ dataset: {}, style: {}, addEventListener() {}, remove() {} }),
    querySelectorAll: (sel: string) => sel.includes("[data-plugin-producer]") ? [feedRoot, notesRoot] : [],
  };
  const loc = { origin: ORIGIN, pathname: "/projects/p1/", search: "" };
  const win: Record<string, unknown> = { document: doc, location: loc };
  win.parent = win;
  const ctxGlobals: Record<string, unknown> = {
    window: win, parent: win, document: doc, location: loc,
    URLSearchParams, CSS: { escape: (v: string) => v },
    MutationObserver: class { observe() {} disconnect() {} },
    crypto: { randomUUID: () => "drag-handle-" + (++dragId) },
    molisWorkRequest,
  };
  const ctx = vm.createContext(ctxGlobals);
  vm.runInContext(bundle, ctx);
  const mod = ctxGlobals.frameAssetsMod as {
    frameAssets: {
      list(): Promise<Array<{ id: string; reference: { kind: string; id: string } }>>;
      localDrag(payload: { handle: string; reference: { kind: string; id: string } }): Promise<{ id: string } | undefined>;
    };
    pageFrameAssets: (port: { postMessage(msg: unknown): void }, scope: Record<string, unknown>, root: unknown, frame: unknown) => { project(page: typeof notesInitial): void };
  };

  // FBR-05/FBR-06: Feed page 2 returns 403 -> ALL Feed candidates (including page 1) disappear, while authorized Notes stays available.
  const listed = await mod.frameAssets.list();
  assert.equal(page2Refused, true, "cold pagination traversed into page 2 and hit the real 403 refusal");
  assert.deepEqual(Array.from(listed, a => ({ kind: a.reference.kind, id: a.reference.id })), [{ kind: "note_item", id: "n1" }],
    "later-page 403 discards first-page Feed candidates while keeping other authorized owners");
  assert.equal(deletedPages.length, 2, "temporary plugin pages are released on both success and 403 failure");

  // Drag handle created from notesInitial (`n1` only) refuses late-arriving `n2` even when reload returns `n2`.
  let publishedHandle = "";
  const fakeFrame = { hidden: false, ownerDocument: { defaultView: { frameElement: null } }, checkVisibility: () => true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 400 }) };
  const fakeScope = {
    alive: true, visible: true,
    observe() {}, own() {},
    whenVisible(fn: () => (() => void) | void) { fn(); },
  };
  const producer = mod.pageFrameAssets({ postMessage(msg) { const m = msg as { handle?: string }; if (m.handle) publishedHandle = m.handle; } }, fakeScope, notesRoot, fakeFrame);
  producer.project(notesInitial);
  assert.equal(publishedHandle, "drag-handle-1");
  notesPage = notesReloadWithLate;
  const okOriginal = await mod.frameAssets.localDrag({ handle: publishedHandle, reference: { kind: "note_item", id: "n1" } });
  assert.equal(okOriginal?.id, "n1", "original projected reference resolves through its live handle");
  const refusedLate = await mod.frameAssets.localDrag({ handle: publishedHandle, reference: { kind: "note_item", id: "n2" } });
  assert.equal(refusedLate, undefined, "old drag handle refuses later-arriving reference outside its original projection");
  const oldHandle = publishedHandle;
  producer.project(notesReloadWithLate);
  assert.notEqual(publishedHandle, oldHandle);
  assert.equal(await mod.frameAssets.localDrag({ handle: oldHandle, reference: { kind: "note_item", id: "n1" } }), undefined);
  assert.equal((await mod.frameAssets.localDrag({ handle: publishedHandle, reference: { kind: "note_item", id: "n2" } }))?.id, "n2");
});

test("pageModal restores and recomputes aside inert nodes on reparent without making new ancestors or cover inert", () => {
  const modalEntry = fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/over-frame.ts", import.meta.url));
  const modalBundle = buildSync({
    entryPoints: [modalEntry], bundle: true, write: false, platform: "browser", format: "iife", globalName: "pluginFrameModal",
  }).outputFiles[0]!.text;

  class MockElement {
    tagName: string;
    className = "";
    popover = "";
    inert = false;
    style: Record<string, string> = {};
    attrs = new Map<string, string>();
    parentElement: MockElement | null = null;
    children: MockElement[] = [];
    popoverShown = false;

    constructor(tagName: string, attrs: Record<string, string> = {}) {
      this.tagName = tagName.toUpperCase();
      for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
    }

    append(...nodes: MockElement[]) {
      for (const node of nodes) {
        if (node.parentElement) {
          node.parentElement.children = node.parentElement.children.filter(c => c !== node);
        }
        node.parentElement = this;
        this.children.push(node);
      }
    }

    remove() {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter(c => c !== this);
      this.parentElement = null;
    }

    setAttribute(k: string, v: string) { this.attrs.set(k, v); }
    removeAttribute(k: string) { this.attrs.delete(k); }
    hasAttribute(k: string) { return this.attrs.has(k); }
    get classList() { return { contains: (name: string) => this.className.split(" ").includes(name) }; }

    closest(sel: string): MockElement | null {
      for (let cur: MockElement | null = this; cur; cur = cur.parentElement) {
        if (sel === "[data-work-surface]" && cur.attrs.has("data-work-surface")) return cur;
      }
      return null;
    }

    showPopover() { this.popoverShown = true; }
    getBoundingClientRect() { return { left: 100, top: 80, right: 900, bottom: 700 }; }
  }

  const body = new MockElement("body");
  const chrome = new MockElement("header");
  const workspace = new MockElement("main");
  const pane1 = new MockElement("section");
  const pane2 = new MockElement("section");
  const surface = new MockElement("div", { "data-work-surface": "pages" });
  const frame = new MockElement("iframe");
  const siblingInPane1 = new MockElement("div");
  const otherSurfaceInPane2 = new MockElement("div");
  surface.append(frame);
  pane1.append(surface, siblingInPane1);
  pane2.append(otherSurfaceInPane2);
  workspace.append(pane1, pane2);
  body.append(chrome, workspace);

  const ownedCleanups: Array<() => void> = [];
  const noop = () => {};
  const doc = {
    body,
    documentElement: body,
    createElement: (tag: string) => new MockElement(tag),
    fonts: { addEventListener: noop },
    getAnimations: () => [],
  };
  const sandbox: Record<string, unknown> = {
    HTMLElement: MockElement,
    Element: MockElement,
    document: doc,
    window: { addEventListener: noop },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: noop,
  };
  vm.runInNewContext(modalBundle, sandbox);
  const { pageModal } = sandbox.pluginFrameModal as {
    pageModal(scope: {
      visible: boolean;
      own(fn: () => void): void;
      frame(fn: () => void): void;
      whenVisible(setup: (signal: AbortSignal) => () => void): () => void;
    }, frame: MockElement, visible: () => boolean): {
      sync(shown: boolean): void;
      report(value: unknown): void;
    };
  };

  const modal = pageModal({
    visible: true,
    own: fn => ownedCleanups.push(fn),
    frame: noop,
    whenVisible: setup => setup(new AbortController().signal),
  }, frame, () => true);
  modal.report(true);
  const cover = body.children.find(el => el.className === "mw-modal-cover")!;
  assert.ok(cover && cover.popoverShown, "modal cover popover is mounted");
  assert.equal(chrome.inert, true);
  assert.equal(pane2.inert, true, "other pane is inert while modal is in pane1");
  assert.equal(siblingInPane1.inert, true);
  assert.equal(pane1.inert, false);
  assert.equal(surface.hasAttribute("data-page-dialog"), true);
  assert.equal(cover.inert, false);

  // Reparent the surface containing the frame into pane2 (simulating moveBefore while modal stays open).
  pane2.append(surface);
  modal.sync(true);

  assert.equal(pane2.inert, false, "new ancestor pane2 must no longer be inert after reparent");
  assert.equal(pane1.inert, true, "old pane1 becomes inert after reparent");
  assert.equal(siblingInPane1.inert, false, "old pane1 sibling inert state was restored");
  assert.equal(otherSurfaceInPane2.inert, true, "new sibling in pane2 becomes inert");
  assert.equal(chrome.inert, true, "top-level chrome remains inert");
  assert.equal(cover.inert, false, "modal cover itself is never marked inert on recompute");
  assert.equal(body.children.filter(el => el.className === "mw-modal-cover").length, 1, "existing cover is reused");

  modal.report(false);
  for (const el of [chrome, workspace, pane1, pane2, surface, siblingInPane1, otherSurfaceInPane2]) {
    assert.equal(el.inert, false, "all inert flags restored on modal close");
  }
  assert.equal(body.children.some(el => el.className === "mw-modal-cover"), false, "cover removed on modal close");
});

test("S-30 pageTransfer refuses hidden, inert, or modal-occluded frames and cleans up transfer-pressed waiters", async () => {
  const transferBundle = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/transfer.ts", import.meta.url))],
    bundle: true,
    format: "iife",
    globalName: "pluginFrameTransfer",
    platform: "browser",
    write: false,
  }).outputFiles[0]!.text;

  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const frameListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const activeTimers = new Map<number, () => void>();
  let nextTimer = 0;
  let openDialogs: Array<{ contains(node: unknown): boolean }> = [];
  let visibleFlag = true;
  let checkVisResult = true;
  let inertFlag = false;
  const checkVisCalls: Array<unknown> = [];

  class FakeBitmap {
    closed = false;
    close() { this.closed = true; }
  }
  const frame = {
    isConnected: true,
    inert: false,
    getClientRects: () => [{ width: 300, height: 200 }],
    checkVisibility(opts?: unknown) { checkVisCalls.push(opts); return checkVisResult; },
    closest: (sel: string) => (sel === "[inert]" && inertFlag ? frame : null),
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => { (frameListeners.get(type) ?? frameListeners.set(type, new Set()).get(type)!).add(fn); },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => { frameListeners.get(type)?.delete(fn); },
  };
  const doc = {
    activeElement: null as unknown,
    querySelectorAll: (sel: string) => (sel === "dialog[open]" ? openDialogs : []),
  };
  const win = {
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => { (winListeners.get(type) ?? winListeners.set(type, new Set()).get(type)!).add(fn); },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => { winListeners.get(type)?.delete(fn); },
  };
  const received: Array<{ message: unknown; origin: unknown }> = [];
  const touched: Array<unknown> = [];
  let released = false;
  const sandbox: Record<string, unknown> = {
    document: doc,
    window: win,
    ImageBitmap: FakeBitmap,
    queueMicrotask,
    setTimeout: (fn: () => void) => { const id = ++nextTimer; activeTimers.set(id, fn); return id; },
    clearTimeout: (id: number) => { activeTimers.delete(id); },
    molisSpatialTransfer: {
      frame: () => () => { released = true; },
      touched: (f: unknown) => { touched.push(f); },
      received: (m: unknown, o: unknown) => { received.push({ message: m, origin: o }); },
    },
  };
  vm.runInNewContext(transferBundle, sandbox);
  const { pageTransfer } = sandbox.pluginFrameTransfer as {
    pageTransfer(
      port: { postMessage(msg: unknown): void },
      scope: { alive: boolean; visible: boolean; own(fn: () => void): void },
      frame: unknown,
      pluginId: string,
      isVisible?: () => boolean,
    ): (msg: unknown) => void;
  };
  const cleanups: Array<() => void> = [];
  const scope = { alive: true, visible: true, own: (fn: () => void) => { cleanups.push(fn); } };
  const handle = pageTransfer({ postMessage() {} }, scope, frame, "plugin.probe", () => visibleFlag);

  // 1. isVisible() === false refuses send/pull/pressed and closes leaked ImageBitmap.
  visibleFlag = false;
  const bmp1 = new FakeBitmap();
  handle({ type: "transfer-send", snapshot: { rect: { x: 0, y: 0, width: 10, height: 10 }, layout: "card", title: "x", thumbnail: bmp1 }, to: { kind: "shelf" } });
  handle({ type: "transfer-pressed" });
  assert.equal(received.length, 0);
  assert.equal(touched.length, 0);
  assert.equal(bmp1.closed, true, "refused hidden frame closes ImageBitmap");
  visibleFlag = true;

  // 2. checkVisibility({ visibilityProperty: true }) === false refuses and passes exact standard option.
  checkVisResult = false;
  const bmp2 = new FakeBitmap();
  handle({ type: "transfer-pull", id: 1, from: { kind: "shelf" }, to: { x: 0, y: 0, width: 10, height: 10 }, thumbnail: bmp2 });
  assert.equal(received.length, 0);
  assert.equal(bmp2.closed, true, "refused visibility:hidden frame closes ImageBitmap");
  assert.ok(checkVisCalls.length > 0 && checkVisCalls.every(c => (c as { visibilityProperty?: boolean })?.visibilityProperty === true), "checkVisibility uses visibilityProperty: true");
  checkVisResult = true;

  // 3. Ancestor [inert] refuses send and closes bitmap.
  inertFlag = true;
  const bmp3 = new FakeBitmap();
  handle({ type: "transfer-send", snapshot: { rect: { x: 0, y: 0, width: 10, height: 10 }, layout: "card", title: "x", thumbnail: bmp3 }, to: { kind: "shelf" } });
  assert.equal(received.length, 0);
  assert.equal(bmp3.closed, true, "refused inert frame closes ImageBitmap");
  inertFlag = false;

  // 4. Unrelated open <dialog> occluding the frame refuses send/pull/pressed and closes bitmap.
  openDialogs = [{ contains: () => false }];
  const bmp4 = new FakeBitmap();
  handle({ type: "transfer-send", snapshot: { rect: { x: 0, y: 0, width: 10, height: 10 }, layout: "card", title: "x", thumbnail: bmp4 }, to: { kind: "shelf" } });
  handle({ type: "transfer-pressed" });
  assert.equal(received.length, 0);
  assert.equal(touched.length, 0);
  assert.equal(bmp4.closed, true, "dialog-occluded frame closes ImageBitmap");
  openDialogs = [];

  // 5. Spamming transfer-pressed while unfocused coalesces to a single waiter, and window blur + activeElement resolves it.
  for (let i = 0; i < 15; i += 1) handle({ type: "transfer-pressed" });
  assert.equal(frameListeners.get("focus")?.size ?? 0, 1, "at most one focus listener while waiting");
  assert.equal(winListeners.get("blur")?.size ?? 0, 1, "at most one window blur listener while waiting");
  assert.equal(activeTimers.size, 1, "at most one timer while waiting");
  doc.activeElement = frame;
  for (const fn of [...(winListeners.get("blur") ?? [])]) fn();
  await Promise.resolve();
  assert.equal(touched.length, 1, "cross-process blur with activeElement === frame marks frame touched");
  assert.equal(frameListeners.get("focus")?.size ?? 0, 0, "focus listener removed after match");
  assert.equal(winListeners.get("blur")?.size ?? 0, 0, "blur listener removed after match");
  assert.equal(activeTimers.size, 0, "timer cleared after match");

  // 6. Valid transfer-send succeeds when visible, active, and unoccluded.
  handle({ type: "transfer-send", snapshot: { rect: { x: 0, y: 0, width: 10, height: 10 }, layout: "card", title: "ok" }, to: { kind: "shelf" } });
  assert.equal(received.length, 1);

  // 7. Disposing scope cleans up any armed transfer-pressed waiter and releases registration.
  doc.activeElement = null;
  handle({ type: "transfer-pressed" });
  assert.equal(activeTimers.size, 1);
  for (const fn of cleanups) fn();
  assert.equal(released, true);
  assert.equal(activeTimers.size, 0, "pending timer cleared on dispose");
  assert.equal(frameListeners.get("focus")?.size ?? 0, 0, "focus listener cleared on dispose");
  assert.equal(winListeners.get("blur")?.size ?? 0, 0, "blur listener cleared on dispose");
});

test("S-30 bindSideMessages checks visibilityProperty and gates side-view transfer messages", () => {
  const sideMessagesBundle = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/shell/side-messages.ts", import.meta.url))],
    bundle: true,
    format: "iife",
    globalName: "sideMessages",
    platform: "browser",
    write: false,
  }).outputFiles[0]!.text;

  class FakeBitmap {
    closed = false;
    close() { this.closed = true; }
  }
  const checkVisCalls: Array<unknown> = [];
  let visOk = true;
  let inert = false;
  let openDialogs: Array<{ contains(node: unknown): boolean }> = [];
  const shelfWin = { name: "shelf-side-win", postMessage() {} };
  const filesWin = { name: "files-side-win", postMessage() {} };
  const foreignWin = { name: "foreign-win", postMessage() {} };
  const makeSideFrame = (blockKey: string, contentWindow: unknown) => {
    const block = { dataset: { sideBlock: blockKey } };
    const frame = {
      isConnected: true,
      inert: false,
      contentWindow,
      getClientRects: () => [{ width: 320, height: 600 }],
      checkVisibility(opts?: unknown) { checkVisCalls.push(opts); return visOk; },
      closest: (sel: string) => (sel === "[data-side-block]" ? block : sel === "[inert]" && inert ? frame : null),
      addEventListener() {},
      removeEventListener() {},
    };
    return frame;
  };
  const shelfFrame = makeSideFrame("plugin:system.shelf/side", shelfWin);
  const platformFrame = makeSideFrame("files", filesWin);
  const homeWin = { name: "installed-home-view" };
  const homeFrame = {
    ...makeSideFrame("", homeWin),
    // A CSS-hidden frame still has its layout box. The visibility option makes that distinction.
    checkVisibility: (options?: { visibilityProperty?: boolean }) => !options?.visibilityProperty || visOk,
  };

  const listeners: Record<string, Array<(event: unknown) => void>> = {};
  const sideRequests: Array<unknown> = [];
  const keyEvents: Array<unknown> = [];
  const registered: Array<{ pluginId: string; frame: unknown; visible(): boolean }> = [];
  const touched: Array<unknown> = [];
  const received: Array<{ message: unknown; origin: { pluginId: string; frame: unknown } }> = [];
  let releasedCount = 0;

  const doc = {
    activeElement: null as unknown,
    querySelectorAll: (sel: string) =>
      sel === "#side-panel iframe[data-side-frame]" ? [shelfFrame, platformFrame]
        : sel === "[data-home-cell] iframe.home-view" ? [homeFrame] : sel === "dialog[open]" ? openDialogs : [],
  };
  const win: Record<string, unknown> = {
    location: { origin: ORIGIN },
    navigator: { platform: "MacIntel" },
    document: doc,
    ImageBitmap: FakeBitmap,
    KeyboardEvent: class { constructor(public type: string, public init: unknown) {} },
    addEventListener(type: string, fn: (event: unknown) => void) { (listeners[type] ||= []).push(fn); },
    removeEventListener() {},
    dispatchEvent(event: unknown) { keyEvents.push(event); return true; },
    setTimeout: () => 1,
    clearTimeout() {},
    queueMicrotask,
    molisSpatialTransfer: {
      frame: (f: { pluginId: string; frame: unknown; visible(): boolean }) => { registered.push(f); return () => { releasedCount += 1; }; },
      touched: (f: unknown) => { touched.push(f); },
      received: (m: unknown, o: { pluginId: string; frame: unknown }) => { received.push({ message: m, origin: o }); },
    },
  };
  win.window = win;
  vm.runInNewContext(sideMessagesBundle, win);
  const { bindSideMessages } = win.sideMessages as {
    bindSideMessages(side: {
      panel: unknown;
      request(detail: unknown): void;
      toggleAll(): void;
      chord(keys: string): void;
      status(key: string, status: unknown): void;
      place(): { url: string; title: string | null };
    }): void;
  };
  bindSideMessages({
    panel: {},
    request: d => sideRequests.push(d),
    toggleAll() {},
    chord() {},
    status() {},
    place: () => ({ url: "/", title: null }),
  });
  const sendMsg = (source: unknown, data: unknown, origin = ORIGIN) => {
    for (const fn of listeners.message ?? []) fn({ origin, source, data });
  };

  // 1. P2-3d②: side-open & side-key pass standard `{ visibilityProperty: true }` and reject when false.
  visOk = false;
  sendMsg(shelfWin, { type: "molis:side-open", tab: "files" });
  sendMsg(shelfWin, { type: "molis:side-key", keys: "Mod+K" });
  assert.equal(sideRequests.length, 0);
  assert.equal(keyEvents.length, 0);
  assert.ok(checkVisCalls.length >= 2 && checkVisCalls.every(c => (c as { visibilityProperty?: boolean; checkVisibilityCSS?: boolean })?.visibilityProperty === true && !("checkVisibilityCSS" in (c as object))), "side-messages uses visibilityProperty: true (not checkVisibilityCSS)");
  visOk = true;
  sendMsg(shelfWin, { type: "molis:side-open", tab: "files" });
  assert.equal(sideRequests.length, 1);

  // 2. Side transfer register derives pluginId strictly from outer [data-side-block], rejecting non-plugin blocks.
  sendMsg(filesWin, { type: "molis:side-transfer-register", frameId: 1 });
  assert.equal(registered.length, 0, "non-plugin side block cannot register transfer frame");
  sendMsg(shelfWin, { type: "molis:side-transfer-register", frameId: 1 });
  assert.equal(registered.length, 1);
  assert.equal(registered[0]!.pluginId, "system.shelf");
  assert.equal(registered[0]!.frame, shelfFrame);

  // 3. Cross-origin or foreign window send is dropped and closes bitmap.
  const foreignBmp = new FakeBitmap();
  sendMsg(foreignWin, { type: "molis:side-transfer-send", frameId: 1, snapshot: { thumbnail: foreignBmp }, to: { kind: "assistant-composer" } });
  assert.equal(received.length, 0);
  assert.equal(foreignBmp.closed, true, "foreign side-transfer-send closes bitmap");

  // 4. Hidden, inert, or modal-occluded side frame refuses send/pull and closes bitmaps.
  visOk = false;
  const hiddenBmp = new FakeBitmap();
  sendMsg(shelfWin, { type: "molis:side-transfer-send", frameId: 1, snapshot: { thumbnail: hiddenBmp }, to: { kind: "assistant-composer" } });
  assert.equal(received.length, 0);
  assert.equal(hiddenBmp.closed, true);
  visOk = true;

  inert = true;
  const inertBmp = new FakeBitmap();
  sendMsg(shelfWin, { type: "molis:side-transfer-pull", frameId: 1, id: 7, from: { kind: "assistant-composer" }, to: { x: 0, y: 0, width: 10, height: 10 }, thumbnail: inertBmp });
  assert.equal(received.length, 0);
  assert.equal(inertBmp.closed, true);
  inert = false;

  openDialogs = [{ contains: () => false }];
  const dialogBmp = new FakeBitmap();
  sendMsg(shelfWin, { type: "molis:side-transfer-send", frameId: 1, snapshot: { thumbnail: dialogBmp }, to: { kind: "assistant-composer" } });
  assert.equal(received.length, 0);
  assert.equal(dialogBmp.closed, true);
  openDialogs = [];

  // 5. Unfocused side frame cannot spoof touched; focused side frame succeeds.
  doc.activeElement = null;
  sendMsg(shelfWin, { type: "molis:side-transfer-touched", frameId: 1 });
  assert.equal(touched.length, 0, "unfocused side frame cannot claim touched");
  doc.activeElement = shelfFrame;
  sendMsg(shelfWin, { type: "molis:side-transfer-touched", frameId: 1 });
  assert.equal(touched.length, 1);

  // 5b. Two-hop touch arriving just after blur while this frame was active succeeds once, and is revoked by window focus or hidden/occluded state.
  doc.activeElement = shelfFrame;
  for (const fn of listeners.blur ?? []) fn({});
  doc.activeElement = null;
  sendMsg(shelfWin, { type: "molis:side-transfer-touched", frameId: 1 });
  assert.equal(touched.length, 2, "touch arriving just after blur on active side frame succeeds");
  sendMsg(shelfWin, { type: "molis:side-transfer-touched", frameId: 1 });
  assert.equal(touched.length, 2, "grace touch is single-use");
  doc.activeElement = shelfFrame;
  for (const fn of listeners.blur ?? []) fn({});
  for (const fn of listeners.focus ?? []) fn({});
  doc.activeElement = null;
  sendMsg(shelfWin, { type: "molis:side-transfer-touched", frameId: 1 });
  assert.equal(touched.length, 2, "window focus clears pending blur grace");
  doc.activeElement = shelfFrame;
  for (const fn of listeners.blur ?? []) fn({});
  doc.activeElement = null;
  visOk = false;
  sendMsg(shelfWin, { type: "molis:side-transfer-touched", frameId: 1 });
  assert.equal(touched.length, 2, "hidden side frame is still rejected during blur grace");
  visOk = true;
  sendMsg(shelfWin, { type: "molis:side-transfer-touched", frameId: 1 });
  assert.equal(touched.length, 3, "rejected hidden touch does not break valid visible touch");

  // 6. Valid side-transfer-send forwards to molisSpatialTransfer.received with host-pinned pluginId & outer frame.
  sendMsg(shelfWin, { type: "molis:side-transfer-send", frameId: 1, snapshot: { rect: { x: 10, y: 20, width: 80, height: 40 }, layout: "card", title: "Shelf card" }, to: { kind: "assistant-composer" } });
  assert.equal(received.length, 1);
  assert.equal(received[0]!.origin.pluginId, "system.shelf");
  assert.equal(received[0]!.origin.frame, shelfFrame);

  // 7. Unregister releases proxy registration.
  sendMsg(shelfWin, { type: "molis:side-transfer-unregister", frameId: 1 });
  assert.equal(releasedCount, 1);

  // 8. A frame taken off the page has no window by the time its goodbye arrives (as Chrome does it): it is released all the same, and only by its own.
  sendMsg(shelfWin, { type: "molis:side-transfer-register", frameId: 2 });
  shelfFrame.contentWindow = null;
  sendMsg(foreignWin, { type: "molis:side-transfer-unregister", frameId: 2 });
  assert.equal(releasedCount, 1, "another window cannot end it");
  sendMsg(shelfWin, { type: "molis:side-transfer-unregister", frameId: 2 });
  assert.equal(releasedCount, 2, "a removed side view keeps nothing here");

  // A home view stays mounted inside an inert cell while the person is arranging the page.
  const askFromHome = () => {
    sendMsg(homeWin, { type: "molis:side-open", tab: "browser" });
    sendMsg(homeWin, { type: "molis:side-key", keys: "Mod+K" });
  };
  const before = [sideRequests.length, keyEvents.length];
  inert = true;
  askFromHome();
  assert.deepEqual([sideRequests.length, keyEvents.length], before, "the cell is being edited");
  inert = false;
  visOk = false;
  askFromHome();
  assert.deepEqual([sideRequests.length, keyEvents.length], before, "the home view is hidden");
  visOk = true;
  askFromHome();
  assert.deepEqual([sideRequests.length, keyEvents.length], before.map(n => n + 1), "the home view is active again");
});

test("childTransfer bounds pending pull landings and clears timers on arrival and dispose", () => {
  const childBundle = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/transfer.ts", import.meta.url))],
    bundle: true,
    format: "iife",
    globalName: "pluginFrameTransferChild",
    platform: "browser",
    write: false,
  }).outputFiles[0]!.text;

  const activeTimers = new Map<number, () => void>();
  let nextTimer = 0;
  const landedTargets: Array<unknown> = [];
  const portListeners: Array<(event: { data: unknown }) => void> = [];
  const sandbox: Record<string, unknown> = {
    document: { addEventListener() {}, removeEventListener() {} },
    performance: { now: () => 1000 },
    setTimeout: (fn: () => void) => { const id = ++nextTimer; activeTimers.set(id, fn); return id; },
    clearTimeout: (id: number) => { activeTimers.delete(id); },
    molisCraft: { transfer: (_from: unknown, to: unknown) => { landedTargets.push(to); } },
  };
  vm.runInNewContext(childBundle, sandbox);
  const { childTransfer } = sandbox.pluginFrameTransferChild as {
    childTransfer(
      port: { postMessage(msg: unknown, transfer?: unknown[]): void },
      scope: { alive: boolean; signal: AbortSignal; listen(target: unknown, type: string, fn: (e: { data: unknown }) => void): void; own(fn: () => void): void },
    ): { pull(req: { from: unknown; to: unknown }): void };
  };
  const cleanups: Array<() => void> = [];
  const api = childTransfer(
    { postMessage() {} },
    {
      alive: true,
      signal: new AbortController().signal,
      listen: (_target, _type, fn) => { portListeners.push(fn); },
      own: (fn) => { cleanups.push(fn); },
    },
  );
  const targets = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, isConnected: true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 20, height: 20 }) }));
  for (const el of targets) api.pull({ from: { kind: "shelf" }, to: el });
  assert.equal(activeTimers.size, 32, "landing map evicts oldest entries above cap (32)");

  // Evicted id (1) no longer fires arrival; retained id (40) fires and clears its timer.
  for (const fn of portListeners) fn({ data: { type: "transfer-arrived", id: 1 } });
  assert.equal(landedTargets.length, 0, "evicted pull id is ignored");
  for (const fn of portListeners) fn({ data: { type: "transfer-arrived", id: 40 } });
  assert.equal(landedTargets.length, 1);
  assert.equal(landedTargets[0], targets[39]);
  assert.equal(activeTimers.size, 31, "arrived pull clears its expiry timer");

  for (const fn of cleanups) fn();
  assert.equal(activeTimers.size, 0, "disposing scope clears every remaining pull expiry timer");
});

test("skill-picks fires T-21 transfer alongside molis:skill-redo only when skills are chosen", async () => {
  const skillPicksBundle = buildSync({
    stdin: {
      contents: `
        export { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
        export { mountSkillPicks } from "./apps/workbench/src/browser/skill-picks.ts";
      `,
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
      loader: "ts",
    },
    bundle: true,
    format: "iife",
    globalName: "workbenchSkillPicks",
    platform: "browser",
    write: false,
  }).outputFiles[0]!.text;

  const docListeners: Record<string, Array<(event: unknown) => void>> = {};
  const dispatched: Array<{ type: string; detail: unknown }> = [];
  const makeNode = (tag: string) => {
    const node: Record<string, unknown> = {
      tag, className: "", textContent: "", dataset: {}, style: {}, hidden: false, isConnected: true, offsetWidth: 200, offsetHeight: 160,
      listeners: {} as Record<string, Array<(e: unknown) => void>>,
      children: [] as Array<unknown>,
      setAttribute() {},
      addEventListener(type: string, fn: (e: unknown) => void) { ((node.listeners as Record<string, Array<(e: unknown) => void>>)[type] ||= []).push(fn); },
      append(...kids: unknown[]) { (node.children as Array<unknown>).push(...kids); },
      replaceChildren() { (node.children as Array<unknown>).length = 0; },
      remove() { node.isConnected = false; },
      querySelector: () => null,
      showPopover() {},
      hidePopover() {},
    };
    return node;
  };
  let lastPop: Record<string, unknown> | null = null;
  const doc = {
    body: makeNode("body"),
    createElement: (tag: string) => { const n = makeNode(tag); if (tag === "div" && !lastPop) lastPop = n; return n; },
    querySelector: () => null,
    addEventListener(type: string, fn: (event: unknown) => void) { (docListeners[type] ||= []).push(fn); },
    dispatchEvent(event: { type: string; detail?: unknown }) { dispatched.push({ type: event.type, detail: event.detail }); return true; },
  };
  const skills = [{ ref: { install_id: "inst-1", skill_id: "sk-1" }, name: "Review Skill", description: "Checks", when_to_use: "", state: "auto", applies_to: "both", availability: { available: true }, pack: { title: "Core" } }];
  const sandbox: Record<string, unknown> = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    CustomEvent: class { constructor(public type: string, init?: { detail?: unknown }) { this.detail = init?.detail; } detail: unknown; preventDefault() {} },
    molisWorkRequest: Object.assign(async () => ({ skills }), { show() {} }),
    t: { text: (k: string) => k },
  };
  vm.runInNewContext(skillPicksBundle, sandbox);
  const localeFile = new URL("../apps/workbench/resources/locales/en.json", import.meta.url);
  const pack = parseLocalePack(readFileSync(localeFile, "utf8"), { file: localeFile.pathname, owner: WORKBENCH_TEXT_OWNER });
  assert.ok(pack.ok);
  const { installTextForTest: installVmText, mountSkillPicks } = sandbox.workbenchSkillPicks as {
    installTextForTest(input: { locale: string; packs: ReadonlyArray<unknown> }): () => void;
    mountSkillPicks(ports: { project: string | null; card(): void }): void;
  };
  installVmText({ locale: "en", packs: [pack.value] });
  mountSkillPicks({ project: "proj-1", card() {} });

  const box = { x: 120, y: 240, width: 88, height: 28 };
  for (const fn of docListeners["molis:skill-pick-open"] ?? []) {
    fn({ preventDefault() {}, detail: { reply: "assistant:r1", consumer: "assistant", picks: [], index: null, box } });
  }
  await new Promise(resolve => setTimeout(resolve, 10));
  const bodyEl = (lastPop!.children as Array<Record<string, unknown>>)[0]!;
  const clickFn = (bodyEl.listeners as Record<string, Array<(e: unknown) => void>>).click![0]!;
  // Click action id "0" (selecting "Review Skill")
  clickFn({ target: { closest: () => ({ dataset: { skillWhyAction: "0" } }) } });

  const transfers = dispatched.filter(e => e.type === "molis-work:transfer-animate");
  const redos = dispatched.filter(e => e.type === "molis:skill-redo");
  assert.equal(transfers.length, 1, "picking a skill dispatches T-21 transfer");
  assert.deepEqual(JSON.parse(JSON.stringify(transfers[0]!.detail)), {
    from: { rect: box, layout: "chip", title: "Review Skill" },
    to: { kind: "assistant-composer" },
  });
  assert.equal(redos.length, 1);

  // Redo with empty skills (「这次不用技能」) does not emit a T-21 flight.
  dispatched.length = 0;
  lastPop = null;
  for (const fn of docListeners["molis:skill-pick-open"] ?? []) {
    fn({ preventDefault() {}, detail: { reply: "assistant:r2", consumer: "assistant", picks: [{ ref: { install_id: "inst-1", skill_id: "sk-1" }, name: "Review Skill", picked: "auto" }], index: 0, box } });
  }
  await new Promise(resolve => setTimeout(resolve, 10));
  const bodyEl2 = (lastPop!.children as Array<Record<string, unknown>>)[0]!;
  // Action "1" in draw() is 「这次不用技能」 (redo with [])
  (bodyEl2.listeners as Record<string, Array<(e: unknown) => void>>).click![0]!({ target: { closest: () => ({ dataset: { skillWhyAction: "1" } }) } });
  assert.equal(dispatched.filter(e => e.type === "molis-work:transfer-animate").length, 0, "redo without skills flies nothing");
  assert.equal(dispatched.filter(e => e.type === "molis:skill-redo").length, 1);
});
