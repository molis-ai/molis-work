import assert from "node:assert/strict";
import test from "node:test";
import type { AutosaveState } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { createPageWork, fieldAfterSave, followSave } from "@molis-ai/molis-work-plugin-sdk/page-work";

const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const rootOf = () => { const attrs = new Map<string, string>(); return { busy: () => attrs.get("aria-busy"), root: { setAttribute: (name: string, value: string) => { attrs.set(name, value); } } as unknown as HTMLElement }; };

test("page work: writes keep the order they were asked for, a failure lets the next one go, a long answer holds nothing up", async () => {
  const { root, busy } = rootOf(), work = createPageWork(root), seen: string[] = [];
  const first = Promise.withResolvers<void>(), answer = Promise.withResolvers<string>();
  const one = work.inTurn(async () => { seen.push("one"); await first.promise; throw new Error("refused"); });
  assert.deepEqual(seen, ["one"], "with nothing out, it starts at once");
  const model = work.track(() => answer.promise);
  const two = work.inTurn(async () => { seen.push("two"); return 2; });
  await settle();
  assert.deepEqual(seen, ["one"], "the second waits for the first");
  first.resolve();
  await assert.rejects(one, /refused/u);
  assert.equal(await two, 2);
  assert.equal(busy(), "true", "the model is still answering");
  answer.resolve("done");
  assert.equal(await model, "done");
  assert.equal(busy(), "false");
});

test("page work: a later choice supersedes one still being read at once, and waits for a write", async () => {
  const work = createPageWork(rootOf().root), shown: string[] = [];
  const reads = new Map<string, () => void>();
  const open = (name: string) => work.choose(async signal => {
    await new Promise<void>(resolve => reads.set(name, resolve));
    if (!signal.aborted) shown.push(name);
  });
  const write = Promise.withResolvers<void>();
  const writing = work.inTurn(() => write.promise);
  const first = open("first");
  await settle();
  assert.equal(reads.has("first"), false, "the write goes first");
  write.resolve();
  await writing;
  await settle();
  const second = open("second");
  await first;
  await settle();
  assert.ok(reads.has("second"), "the second is read while the first reply is still out");
  reads.get("second")!();
  await second;
  reads.get("first")!();
  await settle();
  assert.deepEqual(shown, ["second"]);
  const third = open("third");
  work.unchoose();
  await third;
  reads.get("third")!();
  await settle();
  assert.deepEqual(shown, ["second"], "a choice given up shows nothing");
});

test("the save line is silent at rest and offers the retry only where a save failed", t => {
  type Line = { className: string; textContent: string; dataset: Record<string, string>; children: { textContent: string; click(): void }[] };
  const line: Line & Record<string, unknown> = { className: "", textContent: "", dataset: {}, children: [],
    removeAttribute: () => { delete line.dataset.mwState; }, replaceChildren: () => { line.textContent = ""; line.children = []; }, append: (node: Line["children"][number]) => { line.children.push(node); } };
  let report!: (state: AutosaveState) => void, retried = 0;
  const before = { window: Reflect.get(globalThis, "window"), document: Reflect.get(globalThis, "document") };
  t.after(() => { Object.assign(globalThis, before); });
  Object.assign(globalThis, {
    document: { createElement: () => { const button = { dataset: {}, textContent: "", click() {}, addEventListener(_: string, run: () => void) { button.click = run; } }; return button; } },
    window: { molisAutosave: (_line: unknown, _save: unknown, options: { onStateChange(state: AutosaveState): void }) => { report = options.onStateChange; return { dispose() {} }; } },
  });
  followSave(line as unknown as HTMLElement, { words: { unsaved: "Unsaved", saving: "Saving", saved: "Saved", failed: "Save failed", retry: "Try again" }, save: async () => {}, retry: () => { retried += 1; } });
  const shown = () => [line.textContent, line.dataset.mwState, line.children.map(node => node.textContent)];
  report("idle");
  assert.deepEqual(shown(), ["", undefined, []]);
  report("dirty");
  assert.deepEqual(shown(), ["Unsaved", "unsaved", []]);
  report("error");
  assert.deepEqual(shown(), ["Save failed", "failed", ["Try again"]]);
  line.children[0]!.click();
  assert.equal(retried, 1);
});

test("a field after a save keeps the space typed before the next word and anything typed since, and takes what another writer stored", () => {
  assert.equal(fieldAfterSave("Weekly ", "Weekly ", "Weekly"), "Weekly ");
  assert.equal(fieldAfterSave("Weekly re", "Weekly ", "Weekly"), "Weekly re");
  assert.equal(fieldAfterSave("Weekly", "Weekly", "Renamed elsewhere"), "Renamed elsewhere");
  assert.equal(fieldAfterSave("Weekly re", "Weekly", "Renamed elsewhere"), "Weekly re");
});
