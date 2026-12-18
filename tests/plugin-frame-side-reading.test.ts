import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";

// 91-4 CUI-11: a page in a plugin frame hands the side panel a reading it can come back from. The page keeps its `back`; the parent gets a
// number, turns it into a reading whose way back goes to this frame's own port, and ends it when the page or the frame does.
const entry = fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/messages.ts", import.meta.url));
const script = buildSync({ entryPoints: [entry], bundle: true, write: false, platform: "browser", format: "iife", globalName: "bridge" }).outputFiles[0]!.text;

type Opened = { tab?: string; target?: { preview?: { title?: string; reading?: unknown; origin?: { signal: AbortSignal; back: () => void } } } };
function parentOf(side: boolean) {
  const opened: Opened[] = [], posted: unknown[] = [], focused: string[] = [];
  const document = { dispatchEvent(event: { type: string; detail: Opened }) { if (event.type === "molis:side-open") opened.push(event.detail); return true; } };
  const forwarded: unknown[] = [], parent = { postMessage: (message: unknown) => forwarded.push(message) };
  const bridge = vm.runInNewContext(script + "\nbridge", { document, window: {}, parent, location: { origin: "http://127.0.0.1:4173" }, CustomEvent, AbortController });
  const scope = { visible: true, alive: true, listen: () => () => {} };
  const frame = { focus: () => focused.push("frame") };
  const page = bridge.pageMessages({ postMessage: (message: unknown) => posted.push(message) }, scope, "plugin", side, {}, frame) as
    ((message: unknown) => void) & { endReading(number: unknown): void; endAll(): void };
  const open = (reading: unknown, title = "原件") => page({ type: "molis:side-open", tab: "files", target: { preview: { title, text: "一\n二", reading } } });
  return { page, open, opened, posted, focused, forwarded, scope };
}

test("a framed page's reading comes back to its own port once, and ends when the page or the frame ends it", () => {
  const { page, open, opened, posted, focused, scope } = parentOf(false);
  open(1);
  const origin = opened[0]!.target!.preview!.origin!;
  assert.equal("reading" in opened[0]!.target!.preview!, false, "the number does not reach the panel as a field");
  assert.ok(origin.signal instanceof AbortSignal && !origin.signal.aborted);
  origin.back();
  assert.equal(JSON.stringify(posted), JSON.stringify([{ type: "side-reading-back", reading: 1 }]));
  assert.equal(focused.join(), "frame", "focus goes back into the page before it is told");
  assert.equal(origin.signal.aborted, true, "a reading comes back once");
  origin.back();
  assert.equal(posted.length, 1);

  open(2);
  const second = opened[1]!.target!.preview!.origin!;
  // A number already reading names nothing new: it is shown as a plain preview, without a way back.
  open(2, "again");
  assert.equal(opened[2]!.target!.preview!.origin, undefined);
  page.endReading(2);
  assert.equal(second.signal.aborted, true, "the page ended it: the panel drops it");
  second.back();
  assert.equal(posted.length, 1, "an ended reading sends nothing back");
  page.endReading(99);
  page.endReading("1");

  open(3);
  const third = opened[3]!.target!.preview!.origin!;
  page.endAll();
  assert.equal(third.signal.aborted, true, "the frame went away: its readings end");

  open(4);
  (scope as { alive: boolean }).alive = false;
  opened[4]!.target!.preview!.origin!.back();
  assert.equal(posted.length, 1, "a frame no longer alive is not written to");
});

test("a reading number that is not a whole number, or from a page in the side panel, is shown without a way back", () => {
  const main = parentOf(false);
  for (const reading of ["1", 1.5, -0.5, null, { back: 1 }]) main.open(reading);
  for (const shown of main.opened) {
    assert.equal(shown.target!.preview!.origin, undefined);
    assert.equal("reading" in shown.target!.preview!, false);
  }
  const side = parentOf(true);
  side.open(1);
  assert.equal(side.opened.length, 0, "a side page's request goes to the page around it");
  const forwarded = side.forwarded[0] as Opened;
  assert.equal(forwarded.target!.preview!.origin, undefined);
  assert.equal("reading" in forwarded.target!.preview!, false);
});
