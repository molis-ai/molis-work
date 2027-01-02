import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import type { AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { deliveryNote, deliveryNoteHtml, deliverySteps } from "@molis-ai/molis-work-app-local-host/testing";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { pageText } from "./fixtures/page-text.js";

// Exercise the Assistant’s shared supplement receipts in a small DOM.
class Node {
  dataset: Record<string, string> = {}; children: Node[] = []; parent: Node | null = null;
  constructor(public tag = "", public className = "") {}
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.parent = null; }
  querySelector(selector: string) { const name = /^:scope > \.([\w-]+)$/u.exec(selector)![1]!; return this.children.find(child => child.className.split(" ").includes(name)) ?? null; }
}

type Act = { withdraw(inputId: string): Promise<string>; correct(about: string, text: string, key: string): Promise<string> };
function page(reply: (path: string, body: Record<string, unknown>) => Promise<unknown> = async () => ({})) {
  const thread = new Node("div"), calls: Array<[string, string, Record<string, unknown>]> = [], acts: Array<Act | undefined> = [];
  let reloads = 0;
  // The receipt itself is the design system's shared one (tests/input-receipts-client.test.ts); here it is a stand-in that
  // keeps one element per turn, as the shared one does.
  const made = new Map<string, Node>(), trays: unknown[][] = [], owners: Node[] = [], tray = new Node("details", "mw-receipt mw-tray");
  const shared = { release: () => made.clear(), tray: (owner: Node, queued: unknown, round: object, act?: Act) => (trays.push([owner, queued, round, act]), Array.isArray(queued) && !queued.length ? null : tray), line: (owner: Node, turn: { turn_id: string; kind: string; steer?: { state: string } }, _round: object, act?: Act) =>
    (acts.push(act), owners.push(owner), turn.kind === "user" && turn.steer ? made.get(turn.turn_id) ?? made.set(turn.turn_id, new Node("details", "mw-receipt")).get(turn.turn_id)! : null) };
  const drew: string[] = []; Object.assign(shared, { redraw: () => drew.push("receipts") });
  const api = (path: string, method: string, body: Record<string, unknown>) => { calls.push([path, method, body]); return reply(path, body); };
  const ui = assistantModule("receipts", { Error, encodeURIComponent }).createReceipts({ readText: pageText("zh"), shared, tasks: () => undefined, openStep() {}, drawBoard: () => drew.push("board"), api, work: () => "work 1", check: (id: string, key: string) => api("/requests/" + key, "GET", { id }), reload: () => { reloads++; } }) as {
    release(thread: Node): void; line(thread: Node, node: Node, put: (node: Node) => void, turn: object, round: object): void;
    after(thread: Node, put: (node: Node) => void, view: object | null): void; settle(thread: Node, view: object | null): void;
  };
  const put = (node: Node) => { if (node.parent !== thread) { node.parent = thread; thread.children.push(node); } };
  return { ui, thread, put, calls, acts, owners, trays, tray, drew, reloads: () => reloads };
}
const steer = (state: string) => ({ turn_id: "t1", kind: "user", text: "顺便看一下截图", steer: { id: "steer-1", state } });
const asking = (revision = 1) => ({ run_id: "run-1", phase: "awaiting-input", awaiting_input: [{ pending_id: "q1", pending_revision: revision, allows_free_text: true }] });
const running = { phase: "running", awaiting_input: [] };

test("RC-14, RCPT-313: under a supplement the Assistant places the shared receipt, one per supplement, and removes it when the turn has none", () => {
  const { ui, thread, put, owners } = page();
  ui.line(thread, new Node("section", "assistant-round"), put, steer("applied"), running);
  ui.line(thread, thread, put, steer("read"), asking());
  assert.equal(owners[0], thread, "RCPT-348 the thread is the receipt's surface, not the round it sits in");
  assert.equal(thread.children.length, 1, "one receipt per supplement, never a second");
  assert.equal(thread.children[0]!.className, "mw-receipt"); assert.equal(thread.children[0]!.dataset.entry, "receipt:t1");
  ui.line(thread, thread, put, { turn_id: "t1", kind: "user", text: "顺便看一下截图" }, running);
  assert.equal(thread.children.length, 0, "a turn that is not a supplement has no receipt");
});

test("RCPT-326: from a receipt, the Assistant takes a supplement back through the work's control and sends a correction as a Send naming it", async () => {
  const outcomes = [{}, { outcome: "steered" }, { outcome: "queued" }];
  const { ui, thread, put, calls, acts, reloads } = page(async (_path, body) => {
    if (_path === "/requests/lost") return "sent";
    if (body.request_id === "lost") throw Object.assign(new Error("ui_host"), { code: "ui_host.outcome_unknown", recovery: "check_result" });
    if (body.request_id === "refused") throw Object.assign(new Error("这一轮已经结束"), { code: "assistant.stale" });
    return outcomes.shift();
  });
  ui.line(thread, thread, put, steer("received"), { ...running, run_id: "run-1" });
  ui.line(thread, thread, put, steer("received"), running);
  const [act, none] = acts;
  assert.equal(none, undefined, "a round the page cannot name gets no actions");
  assert.equal(await act!.withdraw("steer-1"), "");
  assert.equal(await act!.correct("steer-1", "只看失败路径", "k1"), "", "the receipt of the correction says the rest");
  assert.equal(await act!.correct("steer-1", "只看失败路径", "k1"), pageText("zh")("common.conversation.input.queued"), "a correction to an ended round waits for the next");
  let check: (() => Promise<string>) | undefined;
  await assert.rejects(act!.correct("steer-1", "只看失败路径", "lost"), (error: Error & { checkSend?: () => Promise<string> }) => {
    check = error.checkSend;
    return error.message === pageText("zh")("workbench.assistant-send.pending-request") && typeof check === "function";
  });
  assert.equal(await check!(), "sent");
  assert.deepEqual(calls.at(-1), ["/requests/lost", "GET", { id: "work 1" }]);
  assert.equal(calls.filter(([, method, body]) => method === "POST" && body.request_id === "lost").length, 1);
  await assert.rejects(act!.correct("steer-1", "只看失败路径", "refused"), /这一轮已经结束/u, "a refusal keeps its own words");
  assert.deepEqual(JSON.parse(JSON.stringify(calls.slice(0, 2))), [["/works/work%201/control", "POST", { kind: "withdraw", run_id: "run-1", input_id: "steer-1" }],
    ["/send", "POST", { work_id: "work 1", text: "只看失败路径", about: "steer-1", request_id: "k1" }]], "RCPT-326 the receipt's key is the Send's request id");
  assert.equal(reloads(), 5, "the work is read again after each");
  ui.release(thread);
  const sent = calls.length;
  await assert.rejects(act!.correct("steer-1", "只看失败路径", "new"), { message: pageText("zh")("workbench.assistant-stream.closed") });
  await assert.rejects(act!.withdraw("steer-1"), { message: pageText("zh")("workbench.assistant-stream.closed") });
  assert.equal(calls.length, sent, "detached controls never redirect to a new editor");
});

test("a correction with another owner's check step reads that exact receipt once and never submits twice", async () => {
  const { ui, thread, put, calls, acts } = page(async (path) => {
    if (path === "/requests/check-original") return "unknown";
    throw Object.assign(new Error("owner"), { code: "actions.delivery_unknown", recovery: "check_result" });
  });
  ui.line(thread, thread, put, steer("received"), { ...running, run_id: "run-1" });
  const result = await acts[0]!.correct("steer-1", "更正", "check-original").catch(error => error);
  assert.equal(typeof result.checkSend, "function");
  assert.equal(await result.checkSend(), "unknown");
  assert.deepEqual(calls.map(([path, method]) => [path, method]), [["/send", "POST"], ["/requests/check-original", "GET"]]);
});

test("RCPT-335, 3b-2c: after the rounds the Assistant places the shared tray of its latest round, says when its queue was not read, and takes one back through the work's control", async () => {
  const { ui, thread, put, calls, trays, tray } = page();
  const rounds = [{ run_id: "run-1", phase: "completed", turns: [] }, { run_id: "run-2", phase: "running", turns: [] }];
  const work = { executor: { kind: "assistant" } };
  ui.after(thread, put, { work, rounds });
  assert.equal(thread.children.includes(tray), true, "RCPT-335 the tray follows the rounds");
  assert.equal(trays[0]![0], thread, "RCPT-335 the thread is the surface that draws it, so its tray is its own");
  assert.equal(trays[0]![1], undefined, "RCPT-335 a view without queued_inputs hands no queue on: not read, not empty");
  assert.equal((trays[0]![2] as { run_id: string }).run_id, "run-2", "the latest round's");
  ui.after(thread, put, { work, rounds, queued_inputs: [] });
  assert.deepEqual(trays[1]![1], [], "read and empty is handed on as such");
  assert.equal(thread.children.includes(tray), false, "nothing open: the tray goes");
  ui.after(thread, put, null);
  assert.equal(trays.length, 2, "no work, no tray");
  await (trays[0]![3] as Act).withdraw("q-1");
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [["/works/work%201/control", "POST", { kind: "withdraw", run_id: "run-2", input_id: "q-1" }]], "RCPT-335 the work's own control");
});

test("120-3: the board can come before the words are known to be read; once they are, the receipts and the steps' own places are read again, once", () => {
  const { ui, thread, drew } = page(), view = (...read: Array<string | undefined>) => ({ rounds: [{ run_id: "run-1", turns: read.map((read_by, index) => ({ ...steer("read"), steer: { id: "steer-" + index, state: read_by ? "read" : "received", ...(read_by ? { read_by } : {}) } })) }] });
  ui.settle(thread, view(undefined));
  assert.deepEqual(drew, [], "nothing was read: nothing can have come of it");
  ui.settle(thread, view("call-3"));
  assert.deepEqual(drew.splice(0), ["receipts", "board"]);
  ui.settle(thread, view("call-3"));
  assert.deepEqual(drew, [], "a frame that says nothing new of them draws nothing");
  ui.settle(thread, view("call-3", "call-3"));
  assert.deepEqual(drew.splice(0), ["receipts", "board"], "a second one the same reply read changes what the first may claim");
});

/** Only what the delivery-note factory asks of a node. Setting `innerHTML` to one `<div …>` makes that div its `firstChild`, as a browser would. */
class El {
  className = ""; dataset: Record<string, string> = {}; attrs: Record<string, string> = {}; parent: El | null = null; html = ""; firstChild: El | null = null;
  listeners: Record<string, Array<(event: unknown) => void>> = {}; kids: El[] = [];
  onclick: ((event: unknown) => void) | null = null;
  constructor(public tag: string) {}
  get innerHTML() { return this.html; }
  set innerHTML(value: string) {
    this.html = value;
    const [, attrs, inner] = /^<div([^>]*)>([\s\S]*)<\/div>$/u.exec(value) ?? [];
    if (attrs === undefined) { this.firstChild = null; return; }
    const child = new El("div");
    child.className = /class="([^"]*)"/u.exec(attrs)?.[1] ?? ""; child.attrs["aria-live"] = /aria-live="([^"]*)"/u.exec(attrs)?.[1] ?? "";
    const record = /data-ix-record="([^"]*)"/u.exec(attrs)?.[1]; if (record !== undefined) child.dataset["ixRecord"] = record;
    child.html = inner ?? ""; this.firstChild = child;
  }
  addEventListener(type: string, listener: (event: unknown) => void) { (this.listeners[type] ??= []).push(listener); }
  remove() { if (this.parent) this.parent.kids = this.parent.kids.filter(kid => kid !== this); this.parent = null; }
  querySelectorAll(): El[] { return []; }
  querySelector(selector: string) { const name = /^:scope > \.([\w-]+)$/u.exec(selector)?.[1] ?? ""; return this.kids.find(kid => kid.className.split(" ").includes(name)) ?? null; }
}

const wrapDelivery = (work: string, inner: string) => `<div class="mw-receipt" data-ix-record="delivery:${work}" aria-live="off">${inner}</div>`;
const deliveryView = (id: string, inner: string) => ({ work: { work_id: id, executor: { kind: "assistant" } }, rounds: [{ run_id: "run-1", phase: "completed", turns: [] }], delivery_html: wrapDelivery(id, inner) });

function deliveryPage(tray?: El) {
  const thread = new El("div"), opened: string[] = [], known = new Set(["s1"]), boxes: El[] = [];
  const shared = { tray: () => tray ?? null, agreements: () => null, link: (owner: El, id: string) => (owner === thread && known.has(id) ? { click: () => { opened.push(id); } } : null) };
  const document = { createElement: (tag: string) => { const made = new El(tag); boxes.push(made); return made; } };
  const ui = assistantModule("receipts", { Error, encodeURIComponent, document }).createReceipts({ readText: (text: string) => text, shared, chip: new El("button"), api: () => Promise.resolve({}), work: () => "w1", reload: () => {}, pact: () => {} }) as {
    after(thread: El, put: (node: El) => void, view: object | null): void;
  };
  const put = (node: El) => { if (node.parent !== thread) { node.parent = thread; thread.kids.push(node); } };
  const notes = () => thread.kids.filter(kid => kid.dataset["ixRecord"] !== undefined);
  return { thread, opened, boxes, after: (view: object | null) => ui.after(thread, put, view), put, notes };
}

test("RCPT-375: the Assistant places the Host's delivery note as one record after the tray, drawn from the Host's html, never a second one", () => {
  const tray = new El("details");
  const { thread, after, put, notes, boxes } = deliveryPage(tray);
  put(new El("section"));
  after(deliveryView("w1", "<p>一</p>")); after(deliveryView("w1", "<p>一</p>"));
  assert.equal(notes().length, 1, "one note, never a second");
  const block = notes()[0]!;
  assert.deepEqual([block.tag, block.className, block.dataset["ixRecord"], block.attrs["aria-live"], block.html], ["div", "mw-receipt", "delivery:w1", "off", "<p>一</p>"], "not folded, silent to a screen reader, keyed by the Host");
  assert.deepEqual(thread.kids.slice(-2), [tray, block], "after the tray, which is after the rounds");
  assert.equal(boxes.length, 1, "the same html is not drawn again");
  assert.equal(notes()[0], block, "…and the record keeps its element, so the row does not bind it again");
});

test("RCPT-375: a changed note is redrawn whole as a new element; a note of another work is another record; no note removes it", () => {
  const { after, notes, thread } = deliveryPage();
  after(deliveryView("w1", "<p>一</p>"));
  const first = notes()[0]!;
  after(deliveryView("w1", "<p>二</p>"));
  assert.equal(notes().length, 1);
  assert.notEqual(notes()[0], first, "a new element, so the row sees a new first child and binds its buttons again");
  assert.equal(first.parent, null, "the old one is gone");
  assert.equal(notes()[0]!.html, "<p>二</p>");
  after(deliveryView("w2", "<p>二</p>"));
  assert.equal(notes().length, 1);
  assert.equal(notes()[0]!.dataset["ixRecord"], "delivery:w2", "the same words in another work are that work's record");
  after({ ...deliveryView("w2", ""), delivery_html: "" });
  assert.equal(notes().length, 0, "the Host drew no note: none stays");
  after(deliveryView("w2", "<p>三</p>"));
  assert.equal(notes().length, 1);
  after(null);
  assert.equal(notes().length, 0, "no work open");
  assert.equal(thread.kids.length, 0);
  after({ work: { work_id: "w1", executor: { kind: "assistant" } }, rounds: [{ run_id: "run-1", phase: "completed", turns: [] }] });
  assert.equal(notes().length, 0, "a view with no note at all");
});

test("RCPT-375: a supplement's button in the note opens its receipt; nothing else in it does", () => {
  const { after, notes, opened } = deliveryPage();
  after(deliveryView("w1", '<button data-input="s1">「补一句」</button><button data-input="gone">「别的」</button><button data-assistant-object="0">周报</button>'));
  const click = notes()[0]!.onclick!;
  const target = (match: { dataset: { input: string } } | null) => ({ target: { closest: (selector: string) => selector === "[data-input]" ? match : null } });
  click(target({ dataset: { input: "s1" } }));
  assert.deepEqual(opened, ["s1"], "the shared receipt's own link, on this thread");
  click(target({ dataset: { input: "gone" } }));
  click(target(null));
  assert.deepEqual(opened, ["s1"], "a receipt that is not drawn, or a click elsewhere in the note, opens nothing");
});

interface Control { dataset: Record<string, string>; children: Control[]; disabled: boolean; pressed: number; firstChild: Control | null; click(): void; querySelector(selector: string): Control | null; querySelectorAll(selector: string): Control[] }
const unescapeHtml = (text: string) => text.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&#39;", "'").replaceAll("&amp;", "&");
const matchesSelector = (node: Control, selector: string): boolean => {
  const [, name, value] = selector.match(/^\[data-([a-z-]+)(?:="((?:\\.|[^"\\])*)")?\]$/) ?? [];
  assert.ok(name, `a selector the stand-in reads: ${selector}`);
  const key = name.replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
  return value === undefined ? node.dataset[key] !== undefined : node.dataset[key] === value.replace(/\\(.)/g, "$1");
};
const control = (dataset: Record<string, string>, children: Control[] = []): Control => {
  const all = (from: Control): Control[] => from.children.flatMap(child => [child, ...all(child)]);
  return { dataset, children, disabled: false, pressed: 0, get firstChild() { return this.children[0] ?? null; }, click() { this.pressed += 1; },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
    querySelectorAll(selector) {
      if (!selector.includes('"') && selector.includes(",")) return all(this).filter(one => selector.split(",").some(part => matchesSelector(one, part)));
      return all(this).filter(one => matchesSelector(one, selector));
    } };
};
const buttonsFromHtml = (html: string) => [...html.matchAll(/<button([^>]*)>/g)].map(([, attrs]) => control(Object.fromEntries([...attrs!.matchAll(/data-([a-z-]+)="([^"]*)"/g)]
  .map(([, name, value]) => [name!.replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase()), unescapeHtml(value!)]))));

const workedDelivery = { work: { work_id: "w1", executor: { kind: "assistant" }, state: "completed" }, reviews: [], cards: [],
  objects: [{ relation: "result", open: { surface: builtinPluginUuid("pages"), id: "a" }, state: "current", subject: { kind: "page", id: "a" }, title: "周报", recorded_revision: null, current_revision: null, recorded_at: "" }],
  rounds: [{ run_id: "run-1", text: "整理周报", phase: "completed", awaiting_input: [], activity: [], materials: [], context: null, started_at: "", ended_at: null,
    turns: [{ turn_id: "t1", kind: "user", text: "再加上第三季度的数字", at: null, steer: { id: "s1", state: "read" } }] }] } as unknown as AssistantWorkView;
const sayDelivery = pageText("zh");

function deliveryRow(records: Control[]) {
  const jumped: Control[] = [], other: string[] = [], bound: Control[] = [];
  let onStep: ((index: number, button: { dataset: { ixStepId: string } }) => void) | null = null;
  const context = vm.createContext({ CSS: { escape: (value: string) => value.replace(/["\\]/g, "\\$&") } });
  const factory = assistantModule("step-row", context).createStepRow as (input: unknown) => { paint(): void };
  factory({ row: { hidden: false, querySelector: () => null, addEventListener: () => {} }, thread: control({}, records), readText: sayDelivery, el: () => ({}),
    drawn: (_row: unknown, _html: string, handlers: { onStep: typeof onStep }) => { onStep = handlers.onStep; },
    jumpTo: (record: Control) => { jumped.push(record); }, bindText: (record: Control) => { bound.push(record); },
    view: () => ({ work: { work_id: "w1" }, next_html: "<steps>", next_all_html: "<steps>" }), open: () => true, settled: (draw: () => void) => draw(), take: () => {}, hints: () => [], other: (id: string) => { other.push(id); } }).paint();
  return { go: (id: string) => { assert.ok(onStep); onStep(0, { dataset: { ixStepId: id } }); }, jumped, other, bound };
}

test("RCPT-375: the outcome slot's step presses the note's own button for the result, as the person would; a disabled button or no note only brings it into view", () => {
  const html = deliveryNoteHtml(deliveryNote(workedDelivery)!, sayDelivery), steps = deliverySteps(workedDelivery, sayDelivery).map(step => step.id);
  assert.deepEqual(steps, ["delivery:w1", "delivery:w1:open:page:a"]);
  assert.ok(html.startsWith(wrapDelivery("w1", "").slice(0, -"</div>".length)), "the record the Host writes is keyed as the first step names it");
  const buttons = buttonsFromHtml(html), supplement = buttons.find(one => one.dataset["input"] !== undefined)!, result = buttons.find(one => one.dataset["assistantObject"] !== undefined)!;
  assert.deepEqual([supplement.dataset["input"], result.dataset["assistantObject"], result.dataset["ixPress"]], ["s1", "0", "open:page:a"], "the buttons the Host wrote");
  const record = control({ ixRecord: "delivery:w1" }, [supplement, result]);
  const shown = deliveryRow([record]);
  assert.deepEqual(shown.bound, [record], "the row binds the note once, so the result button opens as a reply's does");
  shown.go(steps[0]!);
  assert.deepEqual([result.pressed, supplement.pressed, shown.jumped.length], [0, 0, 1], "the note itself: brought into view, nothing pressed");
  shown.go(steps[1]!);
  assert.deepEqual([result.pressed, supplement.pressed, shown.jumped.length], [1, 0, 2], "the result's button, and the note is brought into view with it");
  result.disabled = true;
  shown.go(steps[1]!);
  assert.deepEqual([result.pressed, shown.jumped.length], [1, 3], "a disabled button is not pressed");
  const gone = deliveryRow([control({ card: "c1" })]);
  gone.go(steps[1]!);
  assert.deepEqual([gone.jumped.length, gone.other], [0, [steps[1]]], "no note in the conversation: the step goes to the island, nothing is pressed");
});
