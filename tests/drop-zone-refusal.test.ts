import assert from "node:assert/strict";
import test from "node:test";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

/** The program of every page's drop zones, with the least of a page that it needs. */
function page() {
  const listeners = new Map<string, ((event: object) => void)[]>();
  class Part {
    readonly marks = new Set<string>();
    isConnected = true;
    className = "";
    textContent = "";
    readonly style = {};
    contains(other: unknown) { return other === this; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 50 }; }
    setAttribute(name: string) { this.marks.add(name); }
    removeAttribute(name: string) { this.marks.delete(name); }
  }
  const code = buildSync({ entryPoints: [fileURLToPath(new URL("../packages/design-system/src/browser/drop-zone.ts", import.meta.url))], bundle: true, platform: "browser", format: "iife", write: false }).outputFiles[0]!.text;
  const window: { molisDropZone?: (zone: object, mark: (on: boolean) => void, accepts?: (types: readonly string[]) => boolean, reason?: string) => void } = {};
  runInNewContext(code, { window, Element: Part, Node: Part, innerWidth: 800, CSSStyleSheet: class { replaceSync() {} }, document: { adoptedStyleSheets: [], createElement: () => new Part(), body: { append() {} } },
    addEventListener: (type: string, run: (event: object) => void) => { listeners.set(type, [...listeners.get(type) ?? [], run]); } });
  const raise = (type: string, event: object = {}) => { for (const run of listeners.get(type) ?? []) run(event); };
  const zone = new Part();
  window.molisDropZone!(zone, () => undefined, types => types.includes("text/never"), "只收图片");
  return { zone, raise, over: () => raise("dragenter", { target: zone, dataTransfer: { types: ["Files"], items: [] } }) };
}

test("a zone says why it takes no such file, also after a drag that the workbench took over from the browser", () => {
  const { zone, raise, over } = page();
  over();
  assert.equal(zone.marks.has("data-drop-refused"), true);
  raise("drop");
  // One of the page's own is no file brought to the zone, for as long as it goes on.
  raise("dragstart", { defaultPrevented: false });
  over();
  assert.equal(zone.marks.has("data-drop-refused"), false);
  raise("dragend");
  // Refused at its start and followed by its pointer instead, it neither began nor says that it ended.
  raise("dragstart", { defaultPrevented: true });
  over();
  assert.equal(zone.marks.has("data-drop-refused"), true);
});
