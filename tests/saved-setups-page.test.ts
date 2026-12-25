import assert from "node:assert/strict";
import test from "node:test";
import type { Blueprint } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { BlueprintLibraryPack } from "@molis-ai/molis-work-contracts/services/blueprints";
import { createSetups } from "../apps/workbench/src/browser/onboarding/setups.js";
import { Page } from "../apps/workbench/src/browser/onboarding/state.js";
import { keptOf, openingWith, rowLabel, setupGroups, setupWithout, SETUP_OPENING, toggledParts } from "../apps/workbench/src/setup-parts.js";
import { openingOf, workspaceFrom } from "../apps/workbench/src/tab-workspace-opening.js";

// 118-4 on the page: what a setup holds, what leaving something out does to the panes, and putting saved ones in order.

const PAGES = "11111111-1111-4111-8111-111111111111", DATA = "22222222-2222-4222-8222-222222222222", TODO = "33333333-3333-4333-8333-333333333333";
const words = (literal: string) => ({ literal });
const setup = (title = "放映活动"): Blueprint => ({ title: words(title), steps: [], opening: { direction: "row", ratio: .6, panes: [{ plugins: [PAGES, TODO], shown: TODO }, { plugins: [DATA], shown: DATA }] }, parts: [
  ...[PAGES, DATA, TODO].map((plugin_uuid, at) => ({ part_id: "p" + at, required: false, layer: "project" as const, proposal: { kind: "plugin" as const, plugin_uuid, name: words("插件 " + at) } })),
  { part_id: "r1", required: false, layer: "project", proposal: { kind: "role", template: { title: words("编辑"), instructions: "给我一版短的。" } } },
  { part_id: "c1", required: false, layer: "project", proposal: { kind: "content", type: "x.y.v1", body: {}, kind_name: words("工作流"), name: words("整理名单"), lines: ["1. 按场次分组"] } }] });
const say = (key: string, values: Record<string, unknown> = {}) => key.split(".").at(-1)! + (Object.keys(values).length ? JSON.stringify(values) : "");
const text = (ref: unknown) => (ref as { literal: string }).literal;

test("a setup is looked through by kind, roles and content in full, and a pane whose plugins are left out closes", () => {
  const groups = setupGroups(setup(), say, text);
  assert.deepEqual(groups.map(({ key, items, apart }) => [key, items.length, apart]), [["plugin", 3, false], ["role", 1, true], ["content:x.y.v1", 1, true], [SETUP_OPENING, 1, false]]);
  assert.deepEqual(groups.flatMap(group => group.items.flatMap(item => item.lines)), ["给我一版短的。", "1. 按场次分组"]);

  const { parts, opening } = setupWithout(setup(), new Set(["p1", "r1"]));
  assert.deepEqual([parts.map(part => part.part_id), opening], [["p0", "p2", "c1"], { plugins: [PAGES, TODO], shown: TODO }]);
  assert.equal(setupWithout(setup(), new Set([SETUP_OPENING])).opening, undefined);
  assert.equal(openingWith(setup().opening!, () => false), null);
  assert.deepEqual([...toggledParts(new Set(["a"]), ["a", "b"], false)], [], "a row that was partly out comes back whole");

  // Folded, a row still says how much of it is kept.
  const row = (...left: string[]) => [rowLabel(groups[0]!, new Set(left)), keptOf(["p0", "p1", "p2"], new Set(left))];
  assert.deepEqual([row(), row("p1"), row("p0", "p1", "p2")], [['plugins{"n":3}', "true"], ['plugins{"n":2}', "mixed"], ['plugins{"n":3}', "false"]]);
});

test("how the panes stand goes to another project by plugin, never by record, and only for the plugins that are there", () => {
  const tab = (id: string, plugin: string) => ({ id, plugin, itemId: "record-" + id });
  const state = { panes: [{ id: "a", tabs: [tab("1", PAGES), tab("2", PAGES), tab("3", "settings")], activeTabId: "2", viewPlugin: null }, { id: "b", tabs: [tab("4", DATA)], activeTabId: null, viewPlugin: DATA }],
    layout: { tree: { id: "s", direction: "column", ratio: .3, children: [{ paneId: "a" }, { paneId: "b" }] } } };
  const opening = openingOf(state as never)!;
  assert.deepEqual(opening, { direction: "column", ratio: .3, panes: [{ plugins: [PAGES], shown: PAGES }, { plugins: [DATA], shown: DATA }] });
  const again = workspaceFrom(opening, () => true, id => id)!;
  assert.deepEqual(openingOf(again as never), opening);
  assert.ok(!JSON.stringify(again).includes("record-"));
  assert.deepEqual(workspaceFrom(opening, id => id === DATA, id => id)!.panes.map(pane => pane.tabs.length), [0, 1]);
  assert.equal(workspaceFrom(opening, () => false, id => id), null);
  assert.equal(openingOf({ panes: [{ id: "a", tabs: [], activeTabId: null, viewPlugin: null }], layout: {} } as never), null, "every space opens at its home anyway");
});

test("saved setups are changed one after another, each change kept, and each can be taken back", async t => {
  const kept = new Map<string, Blueprint>([["one", setup()], ["two", setup("读书会")]]), page = new Page(), toasts: { text: string; undo(): Promise<void> }[] = [];
  const globals = {
    window: { molisToast: (said: string, { undo }: { undo(): Promise<void> }) => { toasts.push({ text: said, undo }); } }, document: { querySelector: () => null }, CSS: { escape: (value: string) => value }, t: { text: say },
    molisWorkRequest: async (path: string, { body }: { body?: { setup_id?: string; blueprint?: Blueprint } } = {}) => {
      await new Promise(resolve => setImmediate(resolve));
      const id = body?.setup_id ?? new URL(path, "http://local").searchParams.get("id") ?? "new", before = kept.get(id);
      if (path.endsWith("/delete")) kept.delete(id); else if (path.endsWith("/save")) kept.set(id, structuredClone(body!.blueprint!));
      const row = (blueprint: Blueprint) => ({ source: { kind: "saved", setup_id: id }, blueprint: structuredClone(blueprint), locale: "zh" });
      return path.endsWith("/save") ? { setup: row(kept.get(id)!), previous: before ? row(before) : null } : row(before!);
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const had = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => { if (had) Object.defineProperty(globalThis, name, had); else Reflect.deleteProperty(globalThis, name); });
  }
  const setups = createSetups({ page, render: () => {}, words: text as never, readPacks: async () => {},
    packs: () => [...kept].map(([setup_id, { title }]) => ({ source: { kind: "saved", setup_id }, title, part_ids: [], plugins: [] }) as BlueprintLibraryPack) });
  setups.sort();
  assert.equal(page.sorting?.at, "one");
  await setups.trim("one");

  // A tick and a new name, pressed without waiting for each other: neither undoes the other.
  setups.tick(["r1"], true); setups.tick(["c1"], true);
  await setups.rename("one", " 放映活动 二 ");
  setups.tick(["c1"], false);
  await setups.trim("one");
  assert.deepEqual([kept.get("one")!.title, kept.get("one")!.parts.map(part => part.part_id)], [words("放映活动 二"), ["p0", "p1", "p2", "c1"]]);
  setups.tick(["p0", "p1", "p2", "c1", "r1"], true); await setups.trim("one");
  assert.equal(kept.get("one")!.parts.length, 4, "the last thing stays: a setup with nothing in it is none");

  // Taking the new name back takes only the name back.
  setups.tick(["c1"], true); await setups.kept();
  await toasts.at(-1)!.undo();
  assert.deepEqual([kept.get("one")!.title, kept.get("one")!.parts.length], [words("放映活动"), 3]);
  setups.tick(["c1"], false); await setups.rename("one", "放映活动 二");

  await setups.remove("one");
  assert.deepEqual([[...kept.keys()], page.sorting?.at], [["two"], "two"]);
  await toasts.at(-1)!.undo();
  assert.deepEqual([kept.get("one")!.title, page.sorting?.at], [words("放映活动 二"), "one"]);
  await setups.rename("two", "  ");
  assert.deepEqual(kept.get("two")!.title, words("读书会"), "an empty name is no name");
});
