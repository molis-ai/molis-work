import assert from "node:assert/strict";
import test from "node:test";
import type { SurfaceLandingAt } from "@molis-ai/molis-work-contracts/services/contextual";
import { SURFACE_LANDING_AT_EVENT } from "@molis-ai/molis-work-contracts/services/contextual";
import { filesFromOutside, filesOf, FOLDER, isCarryStep, type CarryDetail, type CarryStep } from "../apps/workbench/src/browser/contextual/carry-source.js";
import { createCarrying, type CarryPorts } from "../apps/workbench/src/browser/contextual/carry-loader.js";
import { frameContext, pickedWith, rowWithFocus, type ContextDown, type ContextUp } from "../apps/workbench/src/browser/plugin-frame/navigation.js";
import type { FrameScope } from "../apps/workbench/src/browser/plugin-frame/types.js";

const PAGES = "94020ba8-1177-4976-a21a-f2ee58b702e2";

/** The parent's side of one plugin frame at (100, 50), with its messages to the frame kept in `sent`. */
function openFrame(t: { after(run: () => void): void }) {
  const kept = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, { window: new EventTarget(), document: Object.assign(new EventTarget(), { activeElement: null }) });
  t.after(() => { Object.assign(globalThis, kept); });
  const sent: ContextDown[] = [], life = new AbortController();
  const scope = { alive: true, visible: true, signal: life.signal, own: () => () => undefined, assertCurrent: () => undefined,
    listen: (target: EventTarget, name: string, run: (event: Event) => void) => target.addEventListener(name, run) } as unknown as FrameScope & { visible: boolean };
  const root = Object.assign(new EventTarget(), { closest: () => ({ dataset: { tabPane: "pane-2" } }), getAttribute: () => null }) as unknown as HTMLElement;
  const frame = { getBoundingClientRect: () => ({ left: 100, top: 50, width: 400, height: 300 }) } as unknown as HTMLIFrameElement;
  // The parent's gate, with one press of the person's behind it: a credential is good once.
  const good = new Set(["pressed"]);
  const receive = frameContext({ postMessage: (message: ContextDown) => { sent.push(message); } } as unknown as MessagePort, scope, root, frame, PAGES, "page-1",
    { consumeGesture: (credential, options) => options?.requirePress === true && good.delete(credential as string) });
  const ask = (point: SurfaceLandingAt["point"]) => {
    const heard: unknown[][] = [];
    const later = !root.dispatchEvent(new CustomEvent(SURFACE_LANDING_AT_EVENT, { cancelable: true, detail: { point, answer: (...said: unknown[]) => { heard.push(said); } } }));
    return { heard, later };
  };
  return { sent, scope, root, receive: (message: ContextUp) => receive(message), ask, press: () => { good.add("pressed"); } };
}

const landing = (over: Record<string, unknown> = {}) => ({ pane_id: "forged", plugin_id: "forged", object: { kind: "pages_document", id: "d1" }, position: "cursor", version: 3,
  targets: [{ kind: "text_range", text: "", anchor: 5, head: 5 }], ...over });

test("a drag over a plugin frame asks in the frame's own coordinates, and the shell says whose page and which pane answered", async t => {
  const { sent, receive, ask } = openFrame(t);
  const { heard, later } = ask({ x: 180, y: 90 });
  assert.equal(later, true, "an answer will come");
  assert.deepEqual(sent, [{ type: "context-landing-at", id: 1, point: { x: 80, y: 40 } }]);
  await receive({ type: "context-landing-answer", id: 1, value: landing({ screen: { rect: {} } }) });
  assert.equal(heard.length, 1);
  assert.deepEqual(heard[0]![0], landing({ pane_id: "pane-2", plugin_id: PAGES }));
  await receive({ type: "context-landing-answer", id: 1, value: landing() });
  assert.equal(heard.length, 1, "a page answers once");
});

test("a place inside a view that this page embeds is that view's to name: this page is not asked, and is told as well that it is over", async t => {
  const { sent, root } = openFrame(t);
  const ask = (point: SurfaceLandingAt["point"], taken: boolean) => {
    const event = new CustomEvent(SURFACE_LANDING_AT_EVENT, { cancelable: true, detail: { point, answer: () => assert.fail("nobody here answers") } });
    if (taken) event.preventDefault();
    root.dispatchEvent(event);
  };
  ask({ x: 180, y: 90 }, true);
  assert.deepEqual(sent, []);
  ask(null, false);
  assert.deepEqual(sent, [{ type: "context-landing-at", id: 1, point: null }]);
});

test("only the last question gets an answer, a refusal keeps its reason, and moving on asks for nothing", async t => {
  const { sent, receive, ask } = openFrame(t);
  const first = ask({ x: 180, y: 90 }), second = ask({ x: 190, y: 90 });
  await receive({ type: "context-landing-answer", id: 1, value: landing() });
  assert.deepEqual(first.heard, []);
  await receive({ type: "context-landing-answer", id: 2, value: null, refused: "still saving" });
  assert.deepEqual(second.heard, [[null, "still saving"]]);
  const own = ask({ x: 195, y: 90 });
  await receive({ type: "context-landing-answer", id: 3, value: null, refused: "" });
  assert.deepEqual(own.heard, [[null, ""]], "an editor that moves its own words gives no reason, which is not the same as no answer");
  const third = ask({ x: 200, y: 90 }), left = ask(null);
  assert.equal(left.later, false);
  assert.deepEqual(sent.at(-1), { type: "context-landing-at", id: 5, point: null });
  await receive({ type: "context-landing-answer", id: 4, value: landing() });
  await receive({ type: "context-landing-answer", id: 5, value: landing() });
  assert.deepEqual([third.heard, left.heard], [[], []]);
});

test("a frame reports only where the pointer is: hidden frames and anything that is not a step are dropped", async t => {
  const { scope, root, receive, press } = openFrame(t), steps: CarryDetail[] = [];
  root.addEventListener("molis:context-carry", event => { steps.push((event as CustomEvent<CarryDetail>).detail); });
  await receive({ type: "context-carry", credential: "pressed", step: { phase: "start", x: 10, y: 20, focus: "forged", item: { plugin: "forged", id: "x", title: "x" } } as unknown as CarryStep });
  await receive({ type: "context-carry", step: { phase: "cancel" } });
  for (const bad of [{ phase: "start", x: "10", y: 20 }, { phase: "write", x: 1, y: 1 }, { phase: "move", x: Number.NaN, y: 1 }, null]) {
    assert.equal(isCarryStep(bad), false);
    await receive({ type: "context-carry", step: bad as unknown as CarryStep });
  }
  // A row it lists is an object of its own plugin, whichever it names; only the first step says one.
  press();
  await receive({ type: "context-carry", credential: "pressed", step: { phase: "start", x: 1, y: 2, row: { id: "d1", title: "入场指引", plugin: "forged" } } as unknown as CarryStep });
  await receive({ type: "context-carry", step: { phase: "move", x: 1, y: 2, row: { id: "d2", title: "预算" } } });
  for (const row of [{ id: "", title: "x" }, { id: 3, title: "x" }, { id: "x" }, "d1", null]) {
    press();
    await receive({ type: "context-carry", credential: "pressed", step: { phase: "start", x: 1, y: 2, row } as unknown as CarryStep });
  }
  scope.visible = false;
  press();
  await receive({ type: "context-carry", credential: "pressed", step: { phase: "start", x: 10, y: 20 } });
  assert.deepEqual(steps, [{ phase: "start", x: 110, y: 70 }, { phase: "cancel" }, { phase: "start", x: 101, y: 52, item: { plugin: PAGES, id: "d1", title: "入场指引" } }, { phase: "move", x: 101, y: 52 },
    ...Array.from({ length: 5 }, () => ({ phase: "start", x: 101, y: 52 }))]);
});

test("a frame names a link by its address and its words, and asks where one goes only with a press of the person's", async t => {
  const { root, receive, press } = openFrame(t), steps: CarryDetail[] = [], link = { href: "https://example.com/a", title: "报名说明" };
  root.addEventListener("molis:context-carry", event => { steps.push((event as CustomEvent<CarryDetail>).detail); });
  press();
  await receive({ type: "context-carry", credential: "pressed", step: { phase: "start", x: 1, y: 2, link: { ...link, held: "forged" } } as unknown as CarryStep });
  await receive({ type: "context-carry", step: { phase: "cancel" } });
  // What is no address of the web or of the workbench is no link: what began is then what the page has in hand.
  for (const bad of [{ href: "javascript:alert(1)", title: "x" }, { href: "file:///etc/hosts", title: "x" }, { href: "https://example.com/a", title: "" }, { title: "x" }, "https://example.com/a", null]) {
    press();
    await receive({ type: "context-carry", credential: "pressed", step: { phase: "start", x: 1, y: 2, link: bad } as unknown as CarryStep });
    press();
    await receive({ type: "context-put", credential: "pressed", x: 1, y: 2, link: bad } as unknown as ContextUp);
  }
  await receive({ type: "context-carry", step: { phase: "cancel" } });
  await receive({ type: "context-put", x: 1, y: 2, link });
  await receive({ type: "context-put", credential: "forged", x: 1, y: 2, link });
  press();
  // Where a link goes is asked: a page cannot name a receiver for one.
  await receive({ type: "context-put", credential: "pressed", x: 1, y: 2, link, to: "assistant" } as ContextUp);
  assert.deepEqual(steps, [{ phase: "start", x: 101, y: 52, link }, { phase: "cancel" }, ...Array.from({ length: 6 }, () => ({ phase: "start", x: 101, y: 52 })), { phase: "cancel" }, { phase: "put", at: { x: 101, y: 52 }, link }]);
});

test("a frame says that files are over it, and hands on only files: anything else, and a hidden frame, are dropped", async t => {
  const { scope, root, receive } = openFrame(t), heard: unknown[] = [], file = new File(["PK"], "压缩.zip");
  root.addEventListener("molis:files", event => { heard.push((event as CustomEvent).detail); });
  await receive({ type: "context-files", x: 10, y: 20 });
  await receive({ type: "context-files", files: [file], x: 10, y: 20 });
  for (const bad of [{ files: [], x: 1, y: 1 }, { files: [{ name: "x" }], x: 1, y: 1 }, { files: "x", x: 1, y: 1 }, { files: null, x: 1, y: 1 }, { files: [file], x: "1", y: 1 }]) {
    await receive({ type: "context-files", ...bad } as unknown as ContextUp);
  }
  scope.visible = false;
  await receive({ type: "context-files", files: [file], x: 10, y: 20 });
  assert.deepEqual(heard, [null, { files: [file], x: 110, y: 70 }]);
});

test("a picture dragged within a page is the page's own, though the browser offers it as a file", t => {
  const kept = globalThis.window, page = new EventTarget();
  Object.assign(globalThis, { window: page });
  t.after(() => { Object.assign(globalThis, { window: kept }); });
  const outside = filesFromOutside(), over = { dataTransfer: { types: ["text/html", "Files"] } } as unknown as DragEvent;
  assert.equal(outside(over), true);
  page.dispatchEvent(new Event("dragstart"));
  assert.equal(outside(over), false);
  page.dispatchEvent(new Event("dragend"));
  assert.deepEqual([outside(over), outside({ dataTransfer: { types: ["text/plain"] } } as unknown as DragEvent)], [true, false]);
  page.dispatchEvent(new Event("dragstart"));
  page.dispatchEvent(new Event("pointerdown"));
  assert.equal(outside(over), true, "an end that never came does not keep files out");
  page.addEventListener("dragstart", event => event.preventDefault());
  page.dispatchEvent(new Event("dragstart", { cancelable: true }));
  assert.equal(outside(over), true, "nor does a drag the page refused to begin");
});

test("a folder is handed on as one: an empty file of its own kind, in its place among the others", () => {
  const file = new File(["东门"], "路线.txt"), item = (folder: string | null, held: File) => ({ kind: "file", webkitGetAsEntry: () => ({ isDirectory: folder !== null, name: folder ?? held.name }), getAsFile: () => held });
  const given = filesOf({ items: [item("资料", new File([""], "资料")), item(null, file), { kind: "string", getAsFile: () => null }] } as unknown as DataTransfer);
  assert.deepEqual(given.map(one => [one.name, one.type, one.size]), [["资料", FOLDER, 0], ["路线.txt", "", file.size]]);
  assert.deepEqual(filesOf(null), []);
});

test("a drag that ends while its program is being fetched is let go where it ended, and one that was cancelled never shows", async t => {
  const kept = globalThis.document, scripts: { onload?: () => void }[] = [];
  Object.assign(globalThis, { document: { createElement: () => ({}), head: { append: (node: { onload?: () => void }) => { scripts.push(node); } } } });
  t.after(() => { Object.assign(globalThis, { document: kept, molisWorkCarry: undefined }); });
  const seen: string[] = [], refused: string[] = [], tick = () => new Promise(resolve => setImmediate(resolve));
  const focus = (id: string) => ({ context_id: id }) as never;
  const words = globalThis.t;
  Object.assign(globalThis, { t: { text: (key: string) => key } });
  t.after(() => { Object.assign(globalThis, { t: words }); });
  const carrying = createCarrying({ refused: (message: string) => { refused.push(message); } } as unknown as CarryPorts);
  carrying.start(focus("cancelled"), null, { phase: "start", x: 1, y: 1 });
  carrying.step({ phase: "cancel" });
  carrying.start(focus("dropped"), null, { phase: "start", x: 1, y: 1 });
  carrying.step({ phase: "move", x: 2, y: 2 });
  carrying.step({ phase: "drop", x: 3, y: 3 });
  globalThis.molisWorkCarry = { linked: async () => null, places: async () => undefined, send: async () => undefined, files: () => undefined, begin: given => ({ step: at => { seen.push(given.context_id + ":" + at.phase + ("x" in at ? at.x : "")); } }) };
  assert.equal(scripts.length, 1, "the program is fetched once");
  scripts[0]!.onload!();
  await tick();
  assert.deepEqual(seen, ["dropped:drop3"]);
  carrying.step({ phase: "move", x: 4, y: 4 });
  assert.equal(seen.length, 1, "nothing follows a drag that has ended");
  carrying.start(focus("next"), null, { phase: "start", x: 5, y: 5 });
  await tick();
  carrying.step({ phase: "cancel" });
  carrying.step({ phase: "move", x: 6, y: 6 });
  assert.deepEqual(seen.slice(1), ["next:start5", "next:cancel"]);
  // What a tab holds is looked up as it is dragged; one that turns out to hold nothing to carry never shows.
  let answer!: (held: never) => void;
  carrying.start(new Promise<never>(resolve => { answer = resolve; }), null, { phase: "start", x: 7, y: 7 });
  carrying.step({ phase: "move", x: 8, y: 8 });
  await tick();
  assert.equal(seen.length, 3, "nothing shows before it is known");
  answer(focus("tab"));
  await tick();
  carrying.step({ phase: "drop", x: 9, y: 9 });
  assert.deepEqual(seen.slice(3), ["tab:move8", "tab:drop9"]);
  carrying.start(Promise.resolve(null), null, { phase: "start", x: 9, y: 9 });
  await tick();
  carrying.step({ phase: "move", x: 10, y: 10 });
  assert.deepEqual([seen.length, refused], [5, []]);
  carrying.step({ phase: "drop", x: 11, y: 11 });
  assert.deepEqual([seen.length, refused], [5, ["workbench.carry.no-object"]], "it says so when it is let go, and not when it is given up");
  carrying.start(Promise.resolve(null), null, { phase: "start", x: 9, y: 9 });
  await tick();
  carrying.step({ phase: "cancel" });
  assert.equal(refused.length, 1);
});

/** The least of an element that a list of rows needs: what it is called, what it says of itself, and what is in it. */
class Part {
  parent: Part | null = null;
  readonly dataset: Record<string, string>;
  readonly children: Part[];
  constructor(readonly attributes: Record<string, string>, ...children: Part[]) {
    this.children = children;
    for (const child of children) child.parent = this;
    this.dataset = Object.fromEntries(Object.entries(attributes).flatMap(([name, value]) => name.startsWith("data-") ? [[name.slice(5).replace(/-(.)/g, (_, letter: string) => letter.toUpperCase()), value]] : []));
  }
  getAttribute(name: string) { return this.attributes[name] ?? null; }
  /** `[name]` and `[name="value"]`, several of them for any one. */
  matches(selector: string) { return selector.split(",").some(one => { const [, name, value] = /\[([\w-]+)(?:="(\w+)")?\]/u.exec(one) ?? []; return !!name && name in this.attributes && (value === undefined || this.attributes[name] === value); }); }
  closest(selector: string): Part | null { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
  contains(other: Part | null): boolean { return !!other && (other === this || this.contains(other.parent)); }
  querySelectorAll(selector: string): Part[] { return this.children.flatMap(child => [...child.matches(selector) ? [child] : [], ...child.querySelectorAll(selector)]); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}
const spec = { selector: "[data-doc]", idDataset: "doc" };
const option = (picked: boolean, ...children: Part[]) => new Part({ role: "option", "aria-selected": String(picked) }, ...children);
const row = (id: string) => new Part({ "data-doc": id, "aria-label": "第 " + id });

test("a row brings the others that are picked in its list, each once, also where a list draws one thing twice", t => {
  const kept = globalThis.Element;
  t.after(() => { globalThis.Element = kept; });
  Object.assign(globalThis, { Element: Part });
  const pick = (row: Part) => pickedWith(row as unknown as HTMLElement, spec).map(({ id, title }) => [id, title]);
  // A starred document stands in its group and in its place: open, both say they are chosen.
  const starred = row("a"), place = row("a");
  new Part({ "aria-multiselectable": "true" }, option(true, starred), option(true, place), option(false, row("b")));
  assert.deepEqual([pick(starred), pick(place)], [[], []]);
  const [a, c] = [row("a"), row("c")];
  new Part({ "aria-multiselectable": "true" }, option(true, a), option(true, row("b")), option(true, row("b")), option(false, c));
  assert.deepEqual([pick(a), pick(c)], [[["b", "第 b"]], []], "one that is not picked goes alone");
  const alone = row("a");
  new Part({}, option(true, alone), option(true, row("b")));
  assert.deepEqual(pick(alone), [], "a list where only one can be picked");
  // The keyboard is on the option, whose row is inside it, or on the row itself.
  const focus = (target: Part) => rowWithFocus(target as unknown as EventTarget, spec)?.id ?? null, inside = row("d"), button = new Part({ type: "button" });
  assert.deepEqual([focus(option(false, inside)), focus(inside), focus(option(false, row("e"), row("f"))), focus(button)], ["d", "d", null, null]);
});
