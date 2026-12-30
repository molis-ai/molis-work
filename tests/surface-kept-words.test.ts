import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { createKeptCards, readFigureBlocks, type KeptCardPort } from "../apps/workbench/src/browser/home/kept-card.js";
import type { WorkCardPort } from "../apps/workbench/src/browser/home/work-card.js";
import { surfaceTextState } from "../apps/workbench/src/browser/language-entry.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";

// The words a page holds beside its own (surface-composition §14.6): the home's until it is replaced, any other answer's for the page's life.
const RISK = "owner-risk", TODO = "owner-todo";

test("the page keeps the words of an answer beside the home's own, and never mixes two halves of a plugin that disagree", async () => {
  const packs: Record<string, { owner: string; locale: string; messages: Record<string, string> }[]> = {
    state: [{ owner: RISK, locale: "en", messages: { "risk.status.mitigating": "Mitigating" } }],
    home: [{ owner: RISK, locale: "en", messages: { "risk.presentation.empty": "No open risks" } }],
    other: [{ owner: TODO, locale: "en", messages: { "todo.status.doing": "Active" } }],
    newer: [{ owner: RISK, locale: "en", messages: { "risk.status.mitigating": "In hand" } }],
  };
  const request = (async (address: string) => ({ texts: new URL(address, "http://page").searchParams.getAll("surface_text").map(ref => ({ ref, owner: packs[ref]![0]!.owner, packs: packs[ref] })) })) as never;
  let selected = 0;
  const state = surfaceTextState(() => request, () => "en", () => { selected++; }), text = globalThis.molisWorkSurfaceText!;
  const shown = () => Object.assign({}, ...state.packs().map(pack => pack.messages)) as Record<string, string>;
  const grant = (ref: string, partition_id: string | null) => [{ ref, owner: packs[ref]![0]!.owner, positions: [], partition_id }], signal = new AbortController().signal;
  await text.keep("/words", grant("state", "project"), signal);
  await text.install("/words", grant("home", "project"), signal);
  text.release(["home"]);
  assert.deepEqual(shown(), { "risk.status.mitigating": "Mitigating" }, "the home gives back only its own words");
  await text.keep("/words", [...grant("newer", null), ...grant("other", null)], signal);
  assert.equal(shown()["risk.status.mitigating"], "Mitigating");
  assert.equal(shown()["todo.status.doing"], "Active", "a half that disagrees costs no other plugin of the same answer its words");
  await text.keep("/words", grant("newer", "project"), signal);
  assert.equal(shown()["risk.status.mitigating"], "In hand", "the same source read again runs a newer release");
  assert.equal(selected, 5);
  await text.install("/words", [...grant("state", "project"), ...grant("newer", null), ...grant("other", null)], signal);
  assert.deepEqual(state.packs().slice(-2).map(pack => pack.messages), [{ "risk.status.mitigating": "Mitigating" }, { "todo.status.doing": "Active" }],
    "the home too leaves out only the half that disagrees with the one before it");
});

test("work-cards loads cross-project figure surface_text from the work partition and strips it from the returned figures answer", async () => {
  const keptCalls: Array<{ address: string; grants: unknown }> = [];
  let mountedPort: { figures(figures: unknown, signal: AbortSignal): Promise<Record<string, unknown>> } | undefined;
  const fakeNode = {
    dataset: { workCard: "wc-1" },
    isConnected: true,
    getAttribute: (name: string) => name === "data-work-card" ? "wc-1" : null,
    setAttribute() {},
    remove() {},
  };
  const fakeParent = { children: [fakeNode] };
  const context = vm.createContext({
    document: { createElement: () => fakeNode },
    molisWorkSurfaceText: {
      keep: async (address: string, grants: unknown) => { keptCalls.push({ address, grants }); },
    },
    AbortController,
    AbortSignal,
    URL,
    URLSearchParams,
    encodeURIComponent,
  });
  const { createWorkCards } = assistantModule("work-cards", context) as { createWorkCards(opts: Record<string, unknown>): { render(...args: unknown[]): void } };
  const work = { work_id: "w-1", scope: { project_id: "project-other" } };
  const grants = [{ ref: "g-1", owner: "plugin-ext", positions: [], partition_id: "project-other" }];
  const cards = createWorkCards({
    session: { curId: "w-1", project: { id: "project-current" }, view: { work, cards: [], objects: [], work_cards: [{ card_id: "wc-1", run_id: "r-1", revision: 1, title: "Card", summary: "", items: [] }] } },
    api: async () => ({ figures: { f1: { state: "ok" } }, surface_text: grants }),
    host: { positions: { workCard: (_node: unknown, port: typeof mountedPort) => { mountedPort = port; return { update() {}, refresh() {}, destroy() {} }; } } },
    readText: (k: string) => k,
    renderCard() {},
    render() {},
    fold() {},
    showWorkError() {},
    inPartition: (project: string, path: string) => `/projects/${project}${path}`,
    objects: { row: async () => null, peek() {}, here: () => false },
  });
  cards.render(fakeParent, work, "r-1", () => {});
  assert.ok(mountedPort);
  const answer = await mountedPort.figures([{ id: "f1", block: { plugin_id: "plugin-ext", block_id: "b1" } }], new AbortController().signal);
  assert.deepEqual(keptCalls, [{ address: "/projects/project-other/api/ui/locales", grants }]);
  assert.deepEqual(structuredClone(answer), { figures: { f1: { state: "ok" } } }, "surface_text is stripped so callers do not double-consume the once-grant");
});

test("P1-16 kept Home work cards consume figure surface_text through keepWords via the shared readFigureBlocks helper", async () => {
  const grants = [{ ref: "g-kept-1", owner: "plugin-ext", positions: [], partition_id: "project-1" }];
  const keptWords: unknown[] = [];
  let mountedPort: WorkCardPort | undefined;
  const fakeSlot = {
    dataset: { homeCardSlot: "blk-1" } as Record<string, string | undefined>,
    isConnected: true,
    ownerDocument: {
      createElement: () => ({ addEventListener() {} }),
    },
    replaceChildren() {},
    closest: (selector: string) => selector === "[data-home-card-piece]" ? { dataset: { homeCardPiece: "piece-1" } } : null,
  };
  const cards = createKeptCards({
    mount: (_body, port) => {
      mountedPort = port;
      return { update() {}, refresh() {}, close() {}, redraw() {}, destroy() {} };
    },
    objects: () => undefined,
    read: async <Output>() => ({ figures: { f1: { state: "ok" } }, surface_text: grants }) as unknown as Output,
    keepWords: async text => { keptWords.push(text); },
    address: path => path,
    put() {},
    reason: String,
    failed() {},
  } satisfies KeptCardPort);
  cards.sync(
    { querySelectorAll: () => [fakeSlot] } as unknown as HTMLElement,
    () => ({ kind: "card", items: [{ kind: "figure", plugin_id: "plugin-ext", block_id: "b1" }] }),
  );
  assert.ok(mountedPort);
  const answer = await mountedPort.figures([{ id: "f1", block: { plugin_id: "plugin-ext", block_id: "b1" } }], new AbortController().signal);
  assert.deepEqual(keptWords, [grants], "kept card figures must consume one-shot surface_text grants through keepWords");
  assert.deepEqual(answer, { figures: { f1: { state: "ok" } } }, "surface_text must be stripped after consumption");

  // Direct shared helper check used by both kept cards and regular Home figure blocks.
  const directKept: unknown[] = [];
  const direct = await readFigureBlocks(
    async () => ({ figures: { f2: { state: "ok" } }, surface_text: grants }) as never,
    async text => { directKept.push(text); },
    [{ id: "f2", block: { plugin_id: "plugin-ext", block_id: "b2" } }],
    new AbortController().signal,
  );
  assert.deepEqual(directKept, [grants]);
  assert.deepEqual(direct, { figures: { f2: { state: "ok" } } });
  cards.dispose();
});
