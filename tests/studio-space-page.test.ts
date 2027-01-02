import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import "./fixtures/studio-page-words.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { MiniElement } from "./fixtures/mini-element.js";
import type { StudioFacts, StudioStage } from "../horizontal/plugin-studio/src/browser/facts.js";
import type { StudioHost } from "../horizontal/plugin-studio/src/browser/page.js";
import { keptData } from "../horizontal/plugin-studio/src/browser/picked.js";
import { toolPane } from "../horizontal/plugin-studio/src/browser/tool.js";
import type { OnData } from "../horizontal/plugin-studio/src/browser/views.js";

// Batch 114-2, decided 2027-01-01: what stands beside the conversation while the person tries a draft on a copy of one of their spaces. Answers come
// when they come, and builds as well: what the person asked for last is what they look at.

interface Asked { readonly action: string; readonly input: Record<string, unknown>; answer(value: unknown): Promise<void>; refuse(code: string): Promise<void> }
interface Embedded { readonly address: string; readonly place: MiniElement; disposed: boolean; marks: string[]; opens(): Promise<void>; fails(): Promise<void> }
installTextForTest({ locale: "en", packs: [] });
const settle = () => new Promise<void>(done => setImmediate(done));
const space = (space: string, name: string, used: boolean | null = true, more: object = {}) => ({ space, name, uses: used === null ? [] : [{ name: "To-dos", used }], ...more });
const SPACES = [space("trip", "Trip"), space("fair", "Fair", false), space(PERSONAL_SPACE_PROJECT_ID, "Mine", null)];
/** What is answered of them while a copy of this one stands. */
const standing = (at?: string) => ({ spaces: SPACES.map(one => one.space === at ? { ...one, stands: true } : one) });
const ready = (version: string, at: string, beside: object[] = []) => ({ ok: true, problems: [], version, has_client: true, preview_url: at, actions: [], views: [], beside });
const refused = (code: string, more: object = {}) => ({ ok: false, problems: [{ code, text: "Row 7 of Ann's list is no number", ...(code === "start-failed" ? { text_key: "expenses.error.amount" } : {}) }], has_client: false, actions: [], views: [], beside: [], ...more });

/** What the browser keeps for the page, for all windows. `broken`: nothing of it can be read. */
function shelf(was: OnData | null = null) {
  const at = new Map<string, string>(was ? [["studio-data:b", JSON.stringify(was)]] : []), one = {
    at, broken: false, /** Nothing more can be written, and what is there can go. */ full: false,
    drafts: {
      read: async (key: string) => { if (one.broken) throw new Error("unreadable"); return at.get(key) ?? null; },
      write: async (key: string, value: string | null) => { if (value === null) at.delete(key); else if (one.full) throw new Error("full"); else at.set(key, value); },
      compareAndSwap: async (key: string, expected: string | null, value: string | null) => { const is = (at.get(key) ?? null) === expected; if (is) await one.drafts.write(key, value); return is; },
    },
  };
  return one;
}
const TRIP = { kind: "space", space: "trip", name: "Trip" } as const;
let focused: MiniElement | null = null;
MiniElement.prototype.focus = function (this: MiniElement) { focused = this; };

/** `again`: the page is loaded again, with what is on the shelf of it. Else the person opened the draft. */
async function pane(t: TestContext, { on = shelf(), again = false, stage = "ready" }: { on?: ReturnType<typeof shelf>; again?: boolean; stage?: StudioStage } = {}) {
  const held = Object.getOwnPropertyDescriptors(globalThis), changes: { place: MiniElement; tell(): void }[] = [];
  Object.assign(globalThis, { document: { createElement: (tag: string) => new MiniElement(tag) }, MutationObserver: class {
    constructor(private readonly tell: () => void) {}
    observe(place: MiniElement) { changes.push({ place, tell: this.tell }); }
    disconnect() { const at = changes.findIndex(({ tell }) => tell === this.tell); if (at >= 0) changes.splice(at, 1); }
  } });
  t.after(() => { for (const name of ["document", "MutationObserver"]) { if (held[name]) Object.defineProperty(globalThis, name, held[name]); else Reflect.deleteProperty(globalThis, name); } });
  const asked: Asked[] = [], embeds: Embedded[] = [], tried: string[] = [], root = new MiniElement("div"), head = new MiniElement("div"), seen: Error[] = [];
  let part: object = { kind: "part", name: "Ann owes 40", path: "li#ann", words: "Ann owes 40", element: "li", nth: 3 };
  const call = (action: string, input: Record<string, unknown>) => new Promise((resolve, reject) => {
    asked.push({ action, input, answer: async value => { resolve(value); await settle(); }, refuse: async code => { reject(Object.assign(new Error(code), { code })); await settle(); } });
    if (action === "spaces.leave" && !h.slow) resolve({ ok: true });
  });
  const host = { view: { embed(place: MiniElement, target: { sandbox?: string; surface?: string }) {
    const { promise: ready, resolve, reject } = Promise.withResolvers<void>();
    const one: Embedded = { address: target.sandbox ?? `plugin ${target.surface}`, place, disposed: false, marks: [], opens: async () => { resolve(); await settle(); }, fails: async () => { reject(new Error("no such page")); await settle(); } };
    embeds.push(one);
    if (!h.opening) resolve();
    return { ready, dispose() { one.disposed = true; }, mark: async (way: string) => { one.marks.push(way); return part; } };
  } } } as unknown as StudioHost;
  const tool = toolPane(host, call as never, root as never, head as never, { build_uuid: "b", trialChanged() {}, tried: ({ name }) => { tried.push(name); }, kept: keptData(on.drafts, "b") });
  let builds = ["1"];
  const facts = (at: StudioStage) => ({ draft: { build_uuid: "b", plugin_uuid: "p", title: "Expenses" }, builds: builds.map(version => ({ version })), installed: at === "trial" || at === "kept" ? { trial: at === "trial", content: "c" } : null }) as unknown as StudioFacts;
  const ask = async (work: Promise<unknown>) => { void work.catch((error: Error) => { seen.push(error); }); await settle(); };
  const h = {
    tool, asked, embeds, tried, seen, head, root, on_shelf: on, /** That a copy is done with is not answered at once. */ slow: false, /** A page takes its time to open. */ opening: false,
    record: (): OnData | null => JSON.parse(on.at.get("studio-data:b") ?? "null") as OnData | null,
    look: async (at: StudioStage = stage, qa: string | null = null) => { stage = at; await ask(tool.show(facts(at), at, qa)); },
    /** Another build is there. Where they are on a copy, the page asks first whether it still is. */
    build: async (version: string, stands = true) => {
      builds = [version, ...builds];
      const was = h.record(), before = asked.length;
      await h.look();
      if (was?.kind === "space" && asked[before]?.action === "spaces.list") await asked[before]!.answer(standing(stands ? was.space : undefined));
    },
    of: (action: string) => asked.filter(one => one.action === action),
    last: (action: string) => h.of(action).at(-1)!,
    on: async (value: string, name = "") => { await ask(tool.use(value, name)); },
    agreed: async () => { await ask(tool.agreed()); },
    choose: async () => { await ask(tool.choose()); }, renew: async () => { await ask(tool.renew()); },
    mark: (way: "part" | "drawing") => tool.mark(way, new AbortController().signal), points: (at: object) => { part = { ...part, ...at }; },
    /** The workbench wrote in the place why the view went. */
    went: async () => { for (const { tell } of changes.splice(0)) tell(); await settle(); },
    cap: () => head.querySelector("[data-cap]")!.textContent, told: () => root.querySelector("[data-told]")!, stands: () => embeds.filter(one => !one.disposed).map(({ address }) => address),
    offers: () => head.querySelectorAll("[data-act]").filter(one => one.checkVisibilityIn()).map(one => one.dataset.act),
  };
  await ask(tool.open(again));
  return h;
}
declare module "./fixtures/mini-element.js" { interface MiniElement { checkVisibilityIn(): boolean } }
MiniElement.prototype.checkVisibilityIn = function (this: MiniElement) { return !this.closest("[hidden]"); };
const word = (key: string) => `[plugin-builder.page.data.${key}]`;

/** On the copy of the trip, as the person is once it came. */
async function onTrip(t: TestContext) {
  const h = await pane(t);
  await h.look();
  await h.last("sandbox.preview").answer(ready("1", "/start"));
  await h.on("trip", "Trip");
  await h.last("spaces.try").answer(ready("1", "/trip"));
  return h;
}

test("the spaces to try a draft on are listed in the tool's place, their own first, and the tool is as it was for whoever leaves the list", async t => {
  const h = await pane(t);
  await h.look();
  assert.deepEqual(h.offers(), ["data"]);
  await h.last("sandbox.preview").answer(ready("1", "/start"));
  await h.choose();
  const rows = () => h.root.querySelectorAll("[data-slot=object-row]").map(row => [row.querySelector("strong")!.textContent, row.querySelector("[data-act=use]")?.dataset.value ?? null]);
  assert.deepEqual([rows(), h.offers()], [[[word("start"), null]], ["data-back"]], "what is known without asking is there at once, and what is in use offers nothing");
  assert.equal(focused, h.root.querySelector(".as-data")!.parentElement, "what they pressed is gone, and they are on the list");
  await h.last("spaces.list").answer({ spaces: SPACES });
  assert.ok(h.root.contains(focused), "and stay there as it fills up");
  assert.deepEqual(rows(), [[word("start"), null], ["Mine", PERSONAL_SPACE_PROJECT_ID], ["Trip", "trip"], ["Fair", "fair"]]);
  const hints = h.root.querySelectorAll(".mw-object-row__copy").map(one => one.querySelector("span")?.textContent ?? "");
  assert.deepEqual(hints, [word("start-hint"), "", word("uses"), word("uses-none")]);
  h.tool.back();
  assert.deepEqual([h.stands(), h.embeds.length, h.root.querySelector(".as-data"), h.offers()], [["/start"], 1, null, ["data", "show-part", "show-drawing"]], "nothing was opened anew");
  // A list that could not be read leaves nothing in the way.
  await h.choose();
  await h.last("spaces.list").refuse("actions.unavailable");
  assert.deepEqual([h.root.querySelector(".as-data"), h.seen.length, h.offers()[0]], [null, 1, "data"]);
});

test("of several spaces picked one after the other, the last one is looked at, whenever the others answer", async t => {
  const h = await pane(t);
  await h.look();
  await h.on("trip", "Trip");
  const trip = h.last("spaces.try");
  await h.last("sandbox.preview").answer(ready("1", "/start"));
  assert.deepEqual(h.stands(), [], "nor is what was asked for before them");
  await h.on("fair", "Fair");
  await h.last("spaces.try").answer(ready("1", "/fair", [{ name: "To-dos", state: "empty" }]));
  await trip.answer(ready("1", "/trip"));
  assert.deepEqual([h.stands(), h.cap(), h.told().textContent, h.tried], [["/fair"], word("copy-cap"), word("empty"), ["Fair"]]);
  assert.equal(h.of("spaces.leave").length, 0, "the next one takes the place of the one they turned away from: a word of it could come late, and take the next away");
  // The same one pressed again is the same copy; made anew, it is asked for as such, and twice in a row the second counts.
  await h.look();
  assert.equal(h.of("spaces.try").length, 2);
  await h.renew();
  const first = h.last("spaces.try");
  assert.ok(!h.offers().includes("data-again"), "not while one is being made");
  await h.renew();
  await h.last("spaces.try").answer(ready("1", "/fair-2"));
  await first.answer(ready("1", "/fair-1"));
  assert.deepEqual([h.of("spaces.try").slice(2).map(({ input }) => input.again), h.stands()], [[true, true], ["/fair-2"]]);
  await h.on("start");
  await h.last("sandbox.preview").answer(ready("1", "/start"));
  assert.deepEqual([h.stands(), h.cap(), h.told().hidden, h.record()], [["/start"], word("start-cap"), true, { kind: "start" }]);
  assert.deepEqual(h.of("spaces.leave").map(({ input }) => input), [{ build_uuid: "b", space: "fair" }], "it is said which one they are done with");
  // Back on one they just left: the one they left is gone before it is asked for again.
  await h.on("fair", "Fair");
  await h.last("spaces.try").answer(ready("1", "/fair"));
  h.slow = true;
  await h.on("start");
  await h.on("fair", "Fair");
  const asked = h.of("spaces.try").length;
  await h.last("spaces.leave").answer({ ok: true });
  assert.equal(h.of("spaces.try").length, asked + 1);
});

test("the next build goes in on the same copy, and where it does not, what they were trying is still there with the step that failed and no word of theirs for the team", async t => {
  const h = await onTrip(t);
  await h.build("2");
  assert.deepEqual([h.stands(), h.last("spaces.try").input, h.cap()], [["/trip"], { build_uuid: "b", space: "trip" }, word("swapping")], "it is there until the next one is");
  await h.last("spaces.try").answer(refused("start-failed", { stands: true }));
  assert.deepEqual([h.stands(), h.cap()], [["/trip"], word("copy-cap")]);
  const mend = h.told().querySelector("[data-act=data-mend]")!;
  assert.equal(mend.dataset.value, "start start-failed");
  assert.doesNotMatch(JSON.stringify([...mend.attrs]), /Ann/u);
  await h.look();
  assert.equal(h.of("spaces.try").length, 2, "it is not tried over and over");
  await h.build("3");
  await h.last("spaces.try").answer(ready("3", "/trip-3"));
  assert.deepEqual([h.stands(), h.told().hidden], [["/trip-3"], true]);
  // The view of the build before goes as the next one comes: that is no copy that was lost.
  await h.build("4");
  await h.went();
  await h.last("spaces.try").answer(ready("4", "/trip-4"));
  assert.deepEqual([h.stands(), h.of("spaces.leave").length], [["/trip-4"], 0]);
  // While they are choosing, it goes in behind the list.
  await h.choose();
  await h.build("5");
  await h.last("spaces.try").answer(ready("5", "/trip-5"));
  assert.ok(h.root.querySelector(".as-data") && h.cap() === word("choose"));
  h.tool.back();
  assert.deepEqual([h.stands(), h.cap()], [["/trip-5"], word("copy-cap")]);
  // One that has no page leaves nothing to try, and the next that has one brings the choice back.
  await h.build("6");
  await h.last("spaces.try").answer({ ...ready("6", ""), has_client: false });
  assert.deepEqual([h.stands(), h.offers()], [[], ["data-again"]]);
  await h.build("7");
  await h.last("spaces.try").answer(ready("7", "/trip-7"));
  assert.deepEqual([h.stands(), h.offers()], [["/trip-7"], ["data-again", "data", "show-part", "show-drawing"]]);
  // Gone by the time the next one comes, it is not made anew as if what they tried were on it.
  const tries = h.of("spaces.try").length;
  await h.build("8", false);
  await h.last("sandbox.preview").answer(ready("8", "/start"));
  assert.deepEqual([h.of("spaces.try").length, h.stands(), h.told().textContent], [tries, ["/start"], word("lost")]);
  await h.build("9");
  assert.equal(h.told().hidden, true, "which has been read by the next one");
});

test("where there is no copy it is said why, never that one stands there, and only what lies with the draft is offered to the team", async t => {
  const h = await pane(t), card = () => h.root.querySelector("[data-place]")!;
  await h.look();
  for (const [answer, mends] of [[refused("no-room", { short: 9_000_000 }), false], [refused("copy-failed"), false], [refused("start-failed"), true], [refused("stage-failed"), true]] as const) {
    await h.on("trip", "Trip");
    await h.last("spaces.try").answer(answer);
    assert.deepEqual([h.cap(), h.stands(), card().querySelector("[data-act=data-mend]") !== null, h.offers()], ["", [], mends, ["data-again", "data"]], answer.problems[0]!.code);
    await h.on("own");
  }
  await h.on("trip", "Trip");
  await h.last("spaces.try").answer(ready("1", "/trip", [{ name: "To-dos", state: "stopped" }, { name: "Bills", state: "empty" }]));
  assert.equal(h.told().textContent, word("stopped"), "one thing at a time, and first what went wrong");
  await h.on("own");
  // It is not theirs to open by the time they press.
  await h.on("trip", "Trip");
  await h.last("spaces.try").refuse("actions.missing");
  await h.last("sandbox.preview").answer(ready("1", "/start"));
  assert.deepEqual([h.stands(), h.told().textContent, h.record()], [["/start"], word("lost"), { kind: "start" }]);
});

test("a copy that is gone is told of at once, and the person is on the start data then", async t => {
  const h = await onTrip(t), back = async () => { await h.last("sandbox.preview").answer(ready("1", "/start")); return [h.stands(), h.told().textContent]; };
  const check = async (answer: (one: Asked) => Promise<void>) => { void h.tool.check(); await answer(h.last("spaces.list")); };
  await check(one => one.answer({ spaces: [space("trip", "Trip", true, { stands: true })] }));
  await check(one => one.refuse("actions.unavailable"));
  assert.deepEqual(h.stands(), ["/trip"], "that nobody could say is no loss");
  await check(one => one.answer({ spaces: SPACES }));
  assert.deepEqual(await back(), [["/start"], word("lost")]);

  // The page that shows it found its stream cut off, and the workbench took the view away.
  await h.on("trip", "Trip");
  await h.last("spaces.try").answer(ready("1", "/trip"));
  await h.went();
  await h.last("spaces.list").answer({ spaces: SPACES.slice(1) });
  assert.deepEqual(await back(), [["/start"], word("lost")]);
  // Cut off for a moment only, it is shown again.
  await h.on("trip", "Trip");
  await h.last("spaces.try").answer(ready("1", "/trip"));
  await h.went();
  await h.last("spaces.list").answer({ spaces: [space("trip", "Trip", true, { stands: true })] });
  await h.last("spaces.try").answer(ready("1", "/trip"));
  assert.deepEqual([h.stands(), h.told().hidden], [["/trip"], true]);
});

test("of what the person points at on a copy the team is told the kind and the number of it, and nothing is drawn on it", async t => {
  const h = await onTrip(t), said = async () => { const file = (await h.mark("part"))!; return file.name + await file.text(); };
  const pointed = await said();
  assert.match(pointed, /<li>, number 3 /u);
  assert.doesNotMatch(pointed, /Ann|40|#ann/u);
  h.points({ element: "ann-owes-40" });
  assert.doesNotMatch(await said(), /ann/iu, "an element may go by any name");
  assert.equal(await h.mark("drawing"), null);
  assert.deepEqual([h.embeds.at(-1)!.marks, h.told().querySelector("[data-act=use]")!.dataset.value], [["part", "part"], "start"]);
  await h.on("start");
  await h.last("sandbox.preview").answer(ready("1", "/start"));
  h.points({ element: "li" });
  assert.match(await said(), /Ann owes 40[\s\S]*li#ann/u, "on the start data it is told as it is");
});

test("a page that is loaded again finds the copy while it stands, and the start data once it does not", async t => {
  const h = await pane(t, { on: shelf(TRIP), again: true });
  await h.last("spaces.list").answer(standing("trip"));
  await h.look();
  assert.deepEqual([h.of("spaces.try").length, h.of("sandbox.preview").length], [1, 0]);
  const gone = await pane(t, { on: shelf(TRIP), again: true });
  await gone.last("spaces.list").answer(standing());
  await gone.look();
  assert.deepEqual([gone.of("spaces.try").length, gone.of("sandbox.preview").length, gone.record(), gone.told().textContent], [0, 1, { kind: "start" }, word("lost")]);
});

test("a stream that is cut off while nobody can say whether the copy is there is told as what it is, and opened again by their press", async t => {
  const h = await onTrip(t), card = () => h.root.querySelector("[data-place]")!;
  await h.went();
  assert.doesNotMatch(card().textContent, /changing/u, "no other version is on its way");
  await h.last("spaces.list").refuse("host.closed");
  assert.deepEqual([h.cap(), card().querySelector(".as-note")!.textContent, card().querySelector("[data-act=tool-again]") !== null, h.record()], ["", "[plugin-builder.page.tool.cannot-show]", true, TRIP]);
  const asked = h.asked.length;
  await h.look();
  assert.equal(h.asked.length, asked);
  h.tool.again();
  await h.look();
  await h.last("spaces.try").answer(ready("1", "/trip"));
  assert.deepEqual([h.stands(), h.cap()], [["/trip"], word("copy-cap")]);
});

test("a copy goes with the draft the person leaves, and stays for a page that may be back", async t => {
  const h = await onTrip(t);
  await h.build("2");
  h.tool.close(false);
  assert.deepEqual([h.of("spaces.leave").length, h.record()], [0, TRIP]);
  const left = await onTrip(t);
  await left.build("2");
  const late = left.last("spaces.try");
  left.tool.close(true);
  await late.answer(ready("2", "/trip-2"));
  assert.deepEqual([left.of("spaces.leave").length, left.record(), left.stands(), left.root.childNodes.length], [1, null, [], 0]);
});

test("once it is installed, what they use is the plugin with their real data, and a copy is one more thing to look at", async t => {
  const h = await onTrip(t);
  await h.choose();
  await h.last("spaces.list").answer({ spaces: SPACES });
  await h.look("trial");
  assert.deepEqual([h.stands(), h.root.querySelector(".as-data"), h.of("spaces.leave").length, h.tool.onTrial()], [["/trip"], null, 0, null], "the list is another one now, and the copy is what they are on");
  await h.on("own");
  assert.deepEqual([h.stands(), h.of("spaces.leave").length, h.tool.onTrial()], [["plugin p"], 1, "c"]);
  await h.choose();
  await h.last("spaces.list").answer({ spaces: SPACES });
  const values = h.root.querySelectorAll("[data-slot=object-row]").map(row => row.querySelector("[data-act=use]")?.dataset.value ?? null);
  assert.deepEqual(values, ["start", null, "trip", "fair"], "their own space is what it runs in, and no copy of it");
  assert.equal(h.root.querySelector(".as-data .as-note")!.textContent, word("note-installed"), "not all of these are copies");
  await h.on("trip", "Trip");
  await h.last("spaces.try").answer(ready("1", "/trip"));
  await h.choose();
  await h.last("spaces.list").answer(standing("trip"));
  assert.deepEqual(h.root.querySelectorAll("[data-act=use]").map(one => [one.dataset.value, one.textContent]), [["start", word("use")], ["own", word("to-real")], ["fair", word("use")]]);
  h.tool.back();
  assert.deepEqual([h.stands(), h.tool.onTrial()], [["/trip"], null], "what they see there says nothing of the one they try");
  await h.on("own");
  assert.deepEqual([h.stands(), h.cap()], [["plugin p"], "[plugin-builder.page.tool.on-trial]"]);
  await h.look("kept");
  assert.equal(h.cap(), word("real-cap"));
});

test("the plugin in use is said to be with their real data from the moment it opens, and not where it does not open", async t => {
  const h = await pane(t, { stage: "kept" });
  h.opening = true;
  await h.look();
  assert.equal(h.cap(), word("real-cap"));
  await h.embeds.at(-1)!.fails();
  await h.last("spaces.list").answer({ spaces: [space(PERSONAL_SPACE_PROJECT_ID, "Mine", null, { has: true })] });
  assert.deepEqual([h.cap(), h.root.querySelector("[data-act=open-plugin]") !== null], ["", true]);
});

test("a plugin that is installed elsewhere while the page is open leaves it on what it was on, and one they agree to use here is what they look at", async t => {
  const h = await pane(t);
  await h.look();
  await h.last("sandbox.preview").answer(ready("1", "/start"));
  await h.look("trial");
  assert.deepEqual([h.stands(), h.embeds.length, h.cap(), h.record()], [["/start"], 1, word("start-cap"), { kind: "start" }]);

  for (const from of ["start", "trip"] as const) for (const known of [false, true]) {
    const on = from === "trip" ? await onTrip(t) : await pane(t);
    await on.look();
    // It may be known to be installed before or after the sheet says that they agreed.
    if (known) await on.look("trial");
    await on.agreed();
    if (known) assert.deepEqual(on.stands(), ["plugin p"], "at once");
    await on.look("trial");
    assert.deepEqual([on.stands(), on.cap(), on.record()], [["plugin p"], "[plugin-builder.page.tool.on-trial]", { kind: "own" }], `${from} ${known}`);
    await on.on("start");
    await on.look("kept");
    assert.deepEqual(on.record(), { kind: "start" }, "that was said once");
  }

  // Their tables are still being put in when they go on to a copy: what they pressed last counts.
  for (const then of ["picked", "made anew"] as const) {
    const on = then === "picked" ? await pane(t) : await onTrip(t);
    await on.look();
    await on.agreed();
    if (then === "picked") await on.on("trip", "Trip"); else await on.renew();
    await on.last("spaces.try").answer(ready("1", "/trip2"));
    await on.look("trial");
    assert.deepEqual([on.stands(), on.record()], [["/trip2"], TRIP], then);
  }
});

test("each draft keeps what it was tried with by itself, and a window takes back only its own word", async t => {
  const on = shelf(TRIP), other = keptData(on.drafts, "c"), same = keptData(on.drafts, "b"), record = () => JSON.parse(on.at.get("studio-data:b") ?? "null") as OnData | null;
  const again = async () => { const h = await pane(t, { on, again: true, stage: "kept" }); for (const one of h.of("spaces.list")) await one.answer(standing()); await h.look(); await h.last("sandbox.preview")?.answer(ready("1", "/start")); return h.stands(); };
  other.write({ kind: "start" }); other.left(); other.forget();
  await settle();
  assert.deepEqual(record(), TRIP, "another draft is another one");
  // The same draft in another window: opened there, it is in use there and here it is not.
  same.write({ kind: "own" }); same.left();
  await settle();
  assert.deepEqual([record(), await again()], [TRIP, ["/start"]]);
  same.write({ kind: "start" }); same.left();
  await settle();
  assert.deepEqual([record(), await again()], [null, ["/start"]], "where nothing is kept any more, nothing says that they were on what is theirs");
  for (const text of ["{", "null", "{}", JSON.stringify({ kind: "space" })]) {
    on.at.set("studio-data:b", text);
    assert.deepEqual(await again(), ["/start"], text);
  }
  on.at.set("studio-data:b", JSON.stringify({ kind: "own" }));
  const third = keptData(on.drafts, "b");
  third.write({ kind: "own" }); third.left();
  await settle();
  assert.deepEqual(await again(), ["plugin p"]);
  on.broken = true;
  assert.deepEqual(await again(), ["/start"]);
  on.broken = false;
  // There is no room to write what they picked: what was written before it does not stand either.
  on.at.set("studio-data:b", JSON.stringify({ kind: "own" }));
  on.full = true;
  const fourth = keptData(on.drafts, "b");
  await fourth.read();
  fourth.write(TRIP);
  await settle();
  assert.deepEqual([record(), await again()], [null, ["/start"]]);
  on.full = false;
  // What is said right after another word is the last one.
  fourth.write(TRIP); fourth.write({ kind: "own" });
  await settle();
  assert.deepEqual(record(), { kind: "own" });
  keptData(on.drafts, "b").forget();
  await settle();
  assert.equal(on.at.size, 0);
});

test("from a copy nobody but the person goes to what is really theirs: whatever else happens, in any order, leaves them on it or on the start data", async t => {
  for (const stage of ["trial", "kept"] as const) {
    const h = await onTrip(t), back = async () => { await h.last("sandbox.preview").answer(ready("1", "/start")); return [h.stands(), h.cap(), h.told().textContent]; };
    await h.look(stage);
    await h.went();
    await h.last("spaces.list").answer(standing());
    assert.deepEqual(await back(), [["/start"], word("start-cap"), word("lost")], stage);
    // Loaded again, whether the Host says that it is gone or does not answer; and once more, where the draft could not be read either.
    for (const answer of [(one: Asked) => one.answer(standing()), (one: Asked) => one.refuse("host.closed")]) {
      const on = shelf(TRIP), again = await pane(t, { on, again: true, stage });
      await answer(again.last("spaces.list"));
      assert.equal(again.told().textContent, word("lost"));
      again.tool.close(false);
      const once = await pane(t, { on, again: true, stage });
      await once.look();
      await once.last("sandbox.preview").answer(ready("1", "/start"));
      assert.deepEqual([once.stands(), once.record()], [["/start"], { kind: "start" }], stage);
    }
  }

  for (let run = 1; run <= 120; run += 1) {
    let seed = run * 7919, h = await pane(t), stage: StudioStage = "ready", version = 1, theirs = false;
    const pick = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >> 12) % n, log: string[] = [], open = new Set<Asked>();
    let taken = 0;
    const answer = async (one: Asked) => {
      open.delete(one);
      const { space } = one.input as { space?: string }, kept = h.record();
      if (one.action === "sandbox.preview") return one.answer(ready(String(version), "/start"));
      if (one.action === "spaces.list") return pick(6) ? one.answer(standing(kept?.kind === "space" && pick(3) ? kept.space : undefined)) : one.refuse("actions.unavailable");
      return [() => one.refuse("actions.missing"), () => one.refuse("plugin.state_invalid"), () => one.answer(refused("start-failed", { stands: true })), () => one.answer(ready(String(version), `/${space}`)), () => one.answer(ready(String(version), `/${space}`))][pick(5)]!();
    };
    const steps: Record<string, () => unknown> = {
      use: async () => { const to = ["trip", "fair", "trip", "start", "own"][pick(5)]!; theirs = to === "own"; await h.on(to, to); },
      agree: async () => { if (stage !== "ready") return; theirs = true; await h.agreed(); stage = "trial"; await h.look(stage); },
      // The same draft in another window, opened there and left again, whatever was picked there.
      window: async () => { const other = keptData(h.on_shelf.drafts, "b"); other.write({ kind: "own" }); if (pick(2)) other.write(pick(2) ? { kind: "start" } : TRIP); other.left(); await settle(); },
      build: async () => { version += 1; await h.build(String(version), pick(3) > 0); },
      stage: async () => { stage = (["ready", "make", "trial", "kept"] as const)[pick(4)]!; await h.look(stage); },
      went: () => h.went(), check: async () => { void h.tool.check(); await settle(); }, list: () => h.choose(), back: () => h.tool.back(), look: () => h.look(stage), renew: () => h.offers().includes("data-again") ? h.renew() : undefined,
      reload: async () => { h.tool.close(false); open.clear(); taken = 0; const on = h.on_shelf; on.broken = pick(4) === 0; h = await pane(t, { on, again: true, stage }); on.broken = false; for (const one of h.asked) await answer(one); taken = h.asked.length; await h.look(); },
      answer: async () => { const all = [...open]; if (all.length) await answer(all[pick(all.length)]!); },
    };
    await h.look();
    for (let step = 0; step < 24; step += 1) {
      const name = pick(2) ? "answer" : Object.keys(steps)[pick(Object.keys(steps).length)]!;
      await steps[name]!();
      log.push(name === "stage" ? stage : name);
      for (const one of h.asked.slice(taken)) if (one.action !== "spaces.leave") open.add(one);
      taken = h.asked.length;
      if (!theirs) assert.ok(!h.stands().some(at => at.startsWith("plugin")), `${h.stands()} after ${log.join(", ")}`);
    }
  }
});
