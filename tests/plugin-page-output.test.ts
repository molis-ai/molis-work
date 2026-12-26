// R-03: a plugin page's download or print that took longer than the press that asked for it lasts. The shell keeps what the page made and asks
// for one more press on its own card, outside the frame, and the page is told what became of it. The sources run bundled, on a small shell page.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";

test.after(installTextForTest({ locale: "zh", packs: [shippedPagePack("workbench", "zh")] }));

const OUTPUT = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/page-output.ts", import.meta.url))],
  bundle: true, write: false, format: "iife", globalName: "Output", platform: "browser", target: "es2022" }).outputFiles[0]!.text;

interface Answer { type: "output-done"; id: number; done: boolean; error?: string }
interface Card { title: string; detail: string; tone?: string; actions: Array<{ label: string; run(): void }>; dismiss?: () => void; removed: boolean }

function shell({ valid = false, press = true, card = true } = {}) {
  const saved: string[] = [], printed: string[] = [], cards: Card[] = [], answers: Answer[] = [];
  const context = vm.createContext({ Blob: globalThis.Blob, URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} }, ArrayBuffer, setTimeout: () => 0,
    DOMParser: class { parseFromString(html: string) { return { title: /<title>(.*?)<\/title>/u.exec(html)?.[1] ?? "" }; } },
    location: { origin: "http://localhost" },
    document: { createElement: (tag: string) => tag === "iframe"
      ? { style: {}, setAttribute() {}, remove() {}, addEventListener() {}, contentWindow: { focus() {}, print() { printed.push(this.srcdoc); }, srcdoc: "" } }
      : { download: "", href: "", click() { saved.push(this.download); }, remove() {} }, body: { append() {} } },
    ...(card ? { molisPlacement: { card(title: string, detail: string, actions: Card["actions"], tone?: string, dismiss?: () => void) {
      const shown: Card = { title, detail, tone, actions, dismiss, removed: false }; cards.push(shown); return { remove() { shown.removed = true; } }; } } } : {}) });
  const words = Symbol.for("molis.work.ui-text.v1");
  Reflect.set(context, words, Reflect.get(globalThis, words));
  vm.runInContext("globalThis.window = globalThis; globalThis.top = globalThis;", context);
  vm.runInContext(OUTPUT, context);
  const owned: Array<() => void> = [];
  let unused = press;
  const receive = (vm.runInContext("Output", context) as { pageOutput(port: object, scope: object, gate: object, plugin: () => string): (message: object) => void }).pageOutput(
    { postMessage: (message: Answer) => answers.push(message) }, { alive: true, signal: undefined, assertCurrent() {}, own: (release: () => void) => owned.push(release) },
    { consume: () => valid, takeUnusedPress: () => { const had = unused; unused = false; return had; } }, () => "Pages");
  const file = (filename: string) => ({ filename, mime: "text/csv", bytes: vm.runInContext("new ArrayBuffer(1)", context) as ArrayBuffer });
  return { saved, cards, answers, receive, file, close: () => { for (const release of owned) release(); } };
}

test("a press still good saves at once, several files with one press", () => {
  const page = shell({ valid: true });
  page.receive({ type: "download", id: 1, files: [page.file("a.csv"), page.file("b.csv")], credential: "c" });
  assert.deepEqual([page.saved, page.cards.length], [["a.csv", "b.csv"], 0]);
  assert.deepEqual(page.answers.map(({ id, done, error }) => ({ id, done, error })), [{ id: 1, done: true, error: undefined }]);
});

test("a press that ran out is asked for once more on the shell's card: nothing is saved before it, and the page hears of it after", () => {
  const page = shell();
  page.receive({ type: "download", id: 7, files: [page.file("季度回顾.pptx")], credential: "old" });
  assert.deepEqual([page.saved, page.answers, page.cards.map(({ tone }) => tone)], [[], [], ["stay"]]);
  assert.match(page.cards[0]!.detail, /Pages/, "the card says whose page asks");
  page.cards[0]!.actions[0]!.run();
  assert.deepEqual([page.saved, page.answers.map(({ id, done }) => ({ id, done }))], [["季度回顾.pptx"], [{ id: 7, done: true }]]);
  page.cards[0]!.dismiss?.();
  assert.equal(page.answers.length, 1, "it is answered once");
});

test("a card put away saves nothing and says so; a page nobody pressed in gets no card at all", () => {
  const left = shell();
  left.receive({ type: "download", id: 2, files: [left.file("a.csv")] });
  left.cards[0]!.dismiss?.();
  assert.deepEqual([left.saved, left.answers.map(({ done, error }) => ({ done, error }))], [[], [{ done: false, error: undefined }]]);
  for (const page of [shell({ press: false }), shell({ card: false })]) {
    page.receive({ type: "download", id: 3, files: [page.file("a.csv")] });
    assert.deepEqual([page.saved, page.cards.length, page.answers.length], [[], 0, 1]);
    assert.ok(page.answers[0]!.error, "refused with words, never silently");
  }
});

test("one press asks for one thing: the second output of the same press is refused, and a closed page takes its card along", () => {
  const page = shell();
  page.receive({ type: "download", id: 4, files: [page.file("a.csv")] });
  page.receive({ type: "download", id: 5, files: [page.file("b.csv")] });
  assert.deepEqual([page.cards.length, page.answers.map(({ id }) => id)], [1, [5]]);
  page.close();
  assert.equal(page.cards[0]!.removed, true);
});

test("a message no page of ours sends saves nothing", () => {
  for (const files of [undefined, [], [{ filename: "a.csv", mime: "text/csv", bytes: "x" }]]) {
    const page = shell({ valid: true });
    page.receive({ type: "download", id: 6, files, credential: "c" });
    assert.deepEqual([page.saved, page.answers.map(({ done }) => done)], [[], [false]]);
  }
});
