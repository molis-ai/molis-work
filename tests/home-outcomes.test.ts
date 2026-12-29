import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { HomeBlock, HomeCardItem, HomePieceContent } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { HomeArrangeAsk } from "@molis-ai/molis-work-design-system";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createAsking, type AskingPort } from "../apps/workbench/src/browser/home/asking.js";
import { strokeNear } from "../apps/workbench/src/browser/home/ink.js";
import { createKeptCards, type KeptCardPort } from "../apps/workbench/src/browser/home/kept-card.js";
import { placesOf } from "../apps/workbench/src/browser/home/proposal.js";
import type { WorkCardData, WorkCardPort, WorkCardThing } from "../apps/workbench/src/browser/home/work-card.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";

// What the person set going on the home, and how it ended, when the page they pressed on is no longer there (decision 132): said once they are
// back, and never offered again as if it had not been.

type Action = Extract<HomeCardItem, { kind: "action" }>;
type Card = Extract<HomePieceContent, { kind: "card" }>;
const turn = () => new Promise(resolve => setImmediate(resolve));
const unknown = () => Object.assign(new Error("不知道做成没有"), { recovery: "check_result", code: "actions.outcome_unknown" });
const action = (title: string): Action => ({ kind: "action", title, summary: "", reference: { provider_id: "p", capability_id: "c." + title }, input: { title } });

/** As much of an element as a kept card touches. */
class Fake {
  dataset: Record<string, string | undefined> = {}; isConnected = true; inert = false; childElementCount = 0; html = ""; piece = "one";
  on: Record<string, (event: unknown) => void> = {};
  ownerDocument = { createElement: () => new Fake() };
  addEventListener(name: string, listen: (event: unknown) => void) { this.on[name] = listen; }
  replaceChildren() {} setAttribute() {}
  set innerHTML(html: string) { this.html = html; this.childElementCount = 1; }
  closest(selector: string): unknown { return selector === "[data-home-card-piece]" ? { dataset: { homeCardPiece: this.piece } } : null; }
}
function inPage(t: TestContext) {
  const held = globalThis.Element;
  Object.assign(globalThis, { Element: Fake });
  t.after(() => { Object.assign(globalThis, { Element: held }); });
  t.after(installTextForTest({ locale: "zh", packs: [shippedPagePack("workbench", "zh")] }));
}
function keptPage(run: (signal: AbortSignal) => Promise<unknown>, first: Card) {
  const puts: Card[] = [], views: { port: WorkCardPort; body: Fake }[] = [];
  let content = first, slot = new Fake(), shown: readonly WorkCardThing[] = [];
  const idOf = (one: Action | number) => {
    const row = typeof one === "number" ? shown[one] : shown.find(item => item.kind === "action" && item.title === one.title);
    assert.ok(row?.kind === "action");
    return row.id;
  };
  const cards = createKeptCards({
    mount(body: unknown, port: WorkCardPort) { views.push({ port, body: body as Fake }); return { update(data: WorkCardData) { shown = data.things; }, refresh() {}, close() {}, redraw() {}, destroy() {} }; },
    objects: () => undefined, address: (path: string) => path, reason: (error: unknown) => (error as Error).message, failed() {},
    read: (body: { run?: { preview?: string } }, signal: AbortSignal) => {
      if (!body.run) return Promise.resolve({ html: "<p>卡</p>", reference: {}, input: {}, preview: "reviewed" });
      assert.equal(body.run.preview, "reviewed");
      return run(signal);
    },
    put(_block: string, next: HomePieceContent) { puts.push(next as Card); content = next as Card; slot.piece = `piece ${puts.length}`; },
  } as unknown as KeptCardPort);
  const sync = () => cards.sync({ querySelectorAll: () => [slot] } as unknown as HTMLElement, () => content);
  slot.dataset.homeCardSlot = "block"; sync();
  return { puts, sync, stands: (one: Action | number) => views.at(-1)!.port.stands({ id: idOf(one) } as never),
    async press(one: Action | number) {
      views.at(-1)!.port.draw({ id: idOf(one) } as never, new Fake() as unknown as HTMLElement); await turn();
      const button = new Fake(), place = new Fake(), target = new Fake();
      button.dataset.ixAction = "run"; place.dataset.action = idOf(one); button.closest = () => place; target.closest = () => button;
      views.at(-1)!.body.on.click!({ target, isTrusted: true }); await turn();
    },
    leave() { slot.isConnected = false; }, async back(piece = slot.piece) { content = structuredClone(content); slot = new Fake(); slot.piece = piece; slot.dataset.homeCardSlot = "block"; sync(); await turn(); },
    async arrange(order: number[]) { await views.at(-1)!.port.arrange(order.map(place => ({ place, off: false }))); sync(); },
  };
}

test("an action set going on a kept card goes on when the page is left, and the card says how it ended when it is there again", async t => {
  inPage(t);
  const one = action("订场地"), two = action("记一笔"), card: Card = { kind: "card", items: [one, two] };
  let end!: { resolve(value: unknown): void; reject(error: unknown): void }, sent!: AbortSignal;
  const run = (signal: AbortSignal) => { sent = signal; return new Promise((resolve, reject) => { end = { resolve, reject }; }); };

  const same: Card = { kind: "card", items: [one, one] };
  const left = keptPage(run, same);
  await left.press(1); left.leave(); await left.back();
  assert.deepEqual(left.stands(0), { shown: false });
  assert.deepEqual([sent.aborted, left.stands(1)], [false, { shown: true }], "still under way, in view, with nothing to press a second time");
  end.resolve({ output: null }); await turn();
  assert.deepEqual(left.puts.at(-1)!.items.map(item => Boolean((item as Action).done_at)), [false, true]);

  const replaced = keptPage(run, same);
  await replaced.press(1); replaced.leave(); await replaced.back("replacement");
  end.resolve({ output: null }); await turn();
  assert.equal(replaced.puts.length, 0, "a replacement card has no matching row");

  const away = keptPage(run, card);
  await away.press(one); away.leave(); end.resolve({ output: null }); await turn();
  assert.equal(away.puts.length, 0, "there is no page to change");
  await away.back();
  assert.deepEqual(away.puts.at(-1)!.items.map(item => Boolean((item as Action).done_at)), [true, false]);

  const lost = keptPage(run, card);
  await lost.press(one); lost.leave(); await lost.back(); end.reject(unknown()); await turn();
  assert.deepEqual((lost.puts.at(-1)!.items[0] as Action).unsure, true);
  lost.leave(); await lost.back();
  assert.match(lost.stands(one).note!, /未能确认/u);
  await lost.press(one); end.resolve({ output: null }); await turn();
  assert.deepEqual([Boolean((lost.puts.at(-1)!.items[0] as Action).done_at), (lost.puts.at(-1)!.items[0] as Action).unsure], [true, undefined], "done after all");

  const refused = keptPage(run, card);
  await refused.press(one); refused.leave(); await refused.back(); end.reject(new Error("被拒绝")); await turn();
  assert.deepEqual([refused.stands(one), refused.puts.length], [{ shown: true }, 0], "a refusal is in view too");

  const moved = keptPage(run, card);
  await moved.press(one); await moved.arrange([1, 0]); end.resolve({ output: null }); await turn();
  assert.deepEqual(moved.puts.at(-1)!.items.map(item => [(item as Action).title, Boolean((item as Action).done_at)]), [["记一笔", false], ["订场地", true]], "the place it had is another action's now");
});

function asking(read: (body: Record<string, unknown>) => Promise<unknown>, more: Partial<AskingPort> = {}) {
  return createAsking({ read: ((body: Record<string, unknown>) => read(body)) as AskingPort["read"], here: () => true, blocks: () => [], places: () => placesOf([], []), content: () => undefined, data: () => ({ items: [] }),
    put() {}, save() {}, reason: error => (error as Error).message, fault: () => "1", redraw() {}, pressed: () => true, proposed() {}, returned() {}, asks() {}, ...more });
}

test("what a drawn block's action came to is said also when the block closed while it ran, and one card never takes another's place", async () => {
  let fail!: (error: unknown) => void;
  const asks = asking(async body => body.prepare ? { html: "", reference: {}, input: {} } : new Promise((_resolve, reject) => { fail = reject; }));
  const open = async () => { const life = new AbortController(), told = asks.invoke("b", { provider_id: "p", capability_id: "c" }, {}, life.signal, true).catch((error: { code: string }) => error.code); while (!asks.card("b")) await turn(); return { life, told }; };
  await assert.rejects(asks.invoke("b", { provider_id: "p", capability_id: "c" }, {}, new AbortController().signal, false), { code: "actions.forbidden" }, "asked for with nobody pressing inside it");
  const waiting = await open();
  waiting.life.abort();
  assert.deepEqual([await waiting.told, asks.card("b")], ["actions.cancelled", undefined], "one nobody answered goes with its block");
  const first = await open();
  void asks.decide("b", true); first.life.abort();
  assert.equal(await first.told, "actions.cancelled");
  assert.equal(asks.card("b")?.running, true);
  fail(unknown()); await turn();
  assert.deepEqual([asks.unsure("b"), asks.card("b")], ["不知道做成没有", undefined]);
  const second = await open();
  void asks.decide("b", true); second.life.abort(); fail(new Error("被拒绝")); await turn();
  assert.equal(asks.card("b")?.failed, "被拒绝", "a refusal waits on the page, to be tried again or put away");
});

test("an arrangement that arrives while the page is away waits for it; words given up on the way go back", async () => {
  const blocks: HomeBlock[] = [{ id: "a", kind: "text", body: "" }, { id: "b", kind: "text", body: "" }], back: string[] = [];
  let here = true, answer: unknown = { blocks: [{ ref: "b2", width: 3 }], in_order: false, away: [], why: "改窄了。" };
  const asks = asking(async () => { here = false; return answer; }, { here: () => here, blocks: () => here ? blocks : [], returned: request => { back.push(request); },
    places: () => placesOf(blocks.map(block => ({ block, title: block.id, holds: "", empty: false })), []) });
  await asks.arrange("第二块窄一点");
  assert.deepEqual([asks.proposal(), asks.trouble(), back, asks.take()], [null, null, [], false], "nothing is concluded from a page with no blocks on it");
  here = true;
  assert.deepEqual([asks.take(), asks.proposal()?.why, asks.take()], [true, "改窄了。", false]);
  asks.drop();
  answer = { blocks: [], in_order: false, away: [], why: "已经是这样了。" };
  await asks.arrange("第一块在前"); here = true;
  assert.deepEqual([asks.take(), asks.trouble()?.reason, back], [false, "已经是这样了。", ["第一块在前"]]);
  const slow = asking(() => new Promise(() => {}), { returned: request => { back.push(request); } });
  void slow.arrange("还在排的"); slow.drop();
  assert.equal(back.at(-1), "还在排的");
});

test("interrupting a layout passes the earlier request and the queue continues from the preview without saving it", async () => {
  const blocks: HomeBlock[] = [{ id: "a", kind: "text", body: "" }, { id: "b", kind: "text", body: "" }];
  const pending = Promise.withResolvers<unknown>(), seen: HomeArrangeAsk[] = [], saves: HomeBlock[][] = [];
  let shown = blocks;
  const asks = asking(async ({ arrange }) => {
    seen.push(arrange as HomeArrangeAsk);
    if (seen.length === 1) return pending.promise;
    return { blocks: [{ ref: seen.length === 2 ? "b2" : "b1", width: 3 }], in_order: false, away: [], why: "两列" };
  }, { blocks: () => blocks, save: next => { saves.push(next); }, redraw: () => { shown = asks.proposal()?.blocks ?? blocks; },
    places: () => placesOf(shown.map(block => ({ block, title: block.id, holds: "", empty: false })), []) });
  const first = asks.arrange("第二块窄一些");
  await asks.arrange("第一块也一样", "after-run");
  assert.equal(seen.length, 1);
  await asks.arrange("用一半宽", "interrupt");
  pending.resolve({ blocks: [], in_order: false, away: ["b1"], why: "旧结果" });
  await first; await turn();
  assert.deepEqual(seen.map(item => [item.request, item.previous_requests, item.places[1]!.width]),
    [["第二块窄一些", undefined, 6], ["用一半宽", ["第二块窄一些"], 6], ["第一块也一样", undefined, 3]]);
  assert.equal(saves.length, 0);
  asks.agree();
  assert.deepEqual(saves.map(next => next.map(block => [block.width, !!block.hidden])), [[[3, false], [3, false]]]);
});

test("the looks the assistant is told for a figure on the page are those its own controls offer", () => {
  const offer = { plugin_id: "p", block_id: "days", title: { literal: "x" }, gives: "series" } as never, block: HomeBlock = { id: "f", kind: "figure", plugin_id: "p", block_id: "days" };
  const looks = (read?: ("trend" | "columns")[]) => placesOf([{ block, title: "每天", holds: "", empty: false }], [{ offer, name: "每天", looks: ["columns", "list"] }], () => read).places.map(place => place.looks);
  assert.deepEqual([looks(["trend", "columns"]), looks()], [[["trend", "columns"], ["columns", "list"]], [["columns", "list"], ["columns", "list"]]]);
});

test("a press near a thin line rubs out that line, the upper of two, and one far from all rubs out none", () => {
  const line = (y: number, size = 3) => ({ tone: "ink" as const, size, points: [0, y, 100, y] }), strokes = [line(10), line(50), line(50), { ...line(0), points: [200, 200] }];
  assert.deepEqual([strokeNear(strokes, 50, 20, 12), strokeNear(strokes, 50, 52, 12), strokeNear(strokes, 50, 30, 12), strokeNear(strokes, 205, 205, 12), strokeNear(strokes, 130, 10, 12)], [0, 2, -1, 3, -1]);
});
