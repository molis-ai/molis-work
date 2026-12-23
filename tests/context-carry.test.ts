import assert from "node:assert/strict";
import test from "node:test";
import type { SurfaceLandingAt } from "@molis-ai/molis-work-contracts/services/contextual";
import { SURFACE_LANDING_AT_EVENT } from "@molis-ai/molis-work-contracts/services/contextual";
import { isCarryStep, type CarryStep } from "../apps/workbench/src/browser/contextual/carry-source.js";
import { createCarrying, type CarryPorts } from "../apps/workbench/src/browser/contextual/carry-loader.js";
import { frameContext, type ContextDown, type ContextUp } from "../apps/workbench/src/browser/plugin-frame/navigation.js";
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
  const { scope, root, receive, press } = openFrame(t), steps: CarryStep[] = [];
  root.addEventListener("molis:context-carry", event => { steps.push((event as CustomEvent<CarryStep>).detail); });
  await receive({ type: "context-carry", credential: "pressed", step: { phase: "start", x: 10, y: 20, focus: "forged", item: { plugin: "forged", id: "x", title: "x" } } as unknown as CarryStep });
  await receive({ type: "context-carry", step: { phase: "cancel" } });
  for (const bad of [{ phase: "start", x: "10", y: 20 }, { phase: "write", x: 1, y: 1 }, { phase: "move", x: Number.NaN, y: 1 }, null]) {
    assert.equal(isCarryStep(bad), false);
    await receive({ type: "context-carry", step: bad as unknown as CarryStep });
  }
  scope.visible = false;
  press();
  await receive({ type: "context-carry", credential: "pressed", step: { phase: "start", x: 10, y: 20 } });
  assert.deepEqual(steps, [{ phase: "start", x: 110, y: 70 }, { phase: "cancel" }]);
});

test("S-30 a page cannot make up a drag: without a press of the person's in it nothing begins, and nothing that follows is heard", async t => {
  const { scope, root, receive, press } = openFrame(t), steps: CarryStep[] = [];
  root.addEventListener("molis:context-carry", event => { steps.push((event as CustomEvent<CarryStep>).detail); });
  for (const credential of [undefined, "forged", ""]) {
    await receive({ type: "context-carry", step: { phase: "start", x: 1, y: 1 }, ...(credential === undefined ? {} : { credential }) });
    await receive({ type: "context-carry", step: { phase: "move", x: 2, y: 2 } });
    await receive({ type: "context-carry", step: { phase: "drop", x: 3, y: 3 } });
  }
  assert.deepEqual(steps, []);
  await receive({ type: "context-carry", credential: "pressed", step: { phase: "start", x: 1, y: 1 } });
  await receive({ type: "context-carry", step: { phase: "drop", x: 3, y: 3 } });
  // One press is one drag: nothing after it, and not the same press again.
  await receive({ type: "context-carry", step: { phase: "drop", x: 4, y: 4 } });
  await receive({ type: "context-carry", credential: "pressed", step: { phase: "start", x: 5, y: 5 } });
  await receive({ type: "context-carry", step: { phase: "drop", x: 6, y: 6 } });
  assert.deepEqual(steps, [{ phase: "start", x: 101, y: 51 }, { phase: "drop", x: 103, y: 53 }]);
  // Put away while something is dragged from it: the drag ends instead of being left behind, and is not let go anywhere.
  press();
  await receive({ type: "context-carry", credential: "pressed", step: { phase: "start", x: 1, y: 1 } });
  scope.visible = false;
  await receive({ type: "context-carry", step: { phase: "drop", x: 7, y: 7 } });
  await receive({ type: "context-carry", step: { phase: "cancel" } });
  assert.deepEqual(steps.slice(2), [{ phase: "start", x: 101, y: 51 }, { phase: "cancel" }]);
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
  const carrying = createCarrying({ refused: message => { refused.push(message); } } as CarryPorts);
  carrying.start(focus("cancelled"), null, { phase: "start", x: 1, y: 1 });
  carrying.step({ phase: "cancel" });
  carrying.start(focus("dropped"), null, { phase: "start", x: 1, y: 1 });
  carrying.step({ phase: "move", x: 2, y: 2 });
  carrying.step({ phase: "drop", x: 3, y: 3 });
  globalThis.molisWorkCarry = { places: async () => undefined, toAssistant: () => undefined, begin: given => ({ step: at => { seen.push(given.context_id + ":" + at.phase + ("x" in at ? at.x : "")); } }) };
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
