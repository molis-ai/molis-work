import assert from "node:assert/strict";
import test from "node:test";
import { browserModule } from "./fixtures/workbench-browser-module.js";

// S-embed-mark: what a view says of itself is data from somebody else's code. What does not read as a sketch in its fixed bounds is none.
// Pointing and drawing themselves are in security-invariants-embed-mark.e2e.test.ts.

const { askSketch } = browserModule("plugin-frame/sketch", { MessageChannel, AbortController, setInterval, clearInterval, setTimeout, clearTimeout }) as { askSketch(frame: unknown, signal: AbortSignal): Promise<unknown> };
const box = [0, 0, 10, 10], shape = { kind: "text", box, clip: box, text: "Total", font: "12px serif", color: "#333" }, part = { box, name: "Total", path: "h2#total", words: "Total" };
const sketch = { width: 100, height: 100, shapes: [shape], parts: [part] };
const answering = (value: unknown) => askSketch({ contentWindow: { postMessage: (_message: unknown, _origin: string, [port]: [MessagePort]) => { port.postMessage(value); port.close(); } } }, new AbortController().signal);

test("S-embed-mark what a view answers is read as a sketch in fixed bounds, or as none", async () => {
  assert.deepEqual(JSON.parse(JSON.stringify(await answering(sketch))), sketch);
  const none: unknown[] = [null, "a page", {}, { ...sketch, width: 0 }, { ...sketch, height: Infinity }, { ...sketch, shapes: "all" }, { ...sketch, shapes: [{ ...shape, kind: "script" }] }, { ...sketch, shapes: [{ ...shape, box: [0, 0, 10] }] },
    { ...sketch, shapes: [{ ...shape, color: "x".repeat(201) }] }, { ...sketch, shapes: [{ kind: "line", runs: [["1", "2"]], clip: box, fill: "", stroke: "", line: 1 }] }, { ...sketch, shapes: Array(6201).fill(shape) },
    { ...sketch, parts: [{ ...part, name: "x".repeat(41) }] }, { ...sketch, parts: [{ ...part, words: 7 }] }, { ...sketch, parts: Array(2001).fill(part) }];
  for (const answer of none) assert.equal(await answering(answer), null, JSON.stringify(answer)?.slice(0, 80));
});
