import assert from "node:assert/strict";
import test from "node:test";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { dragOutLeave, handoffPageFiles } from "../apps/workbench/src/browser/plugin-frame/native-files.js";
import type { FrameScope, FrameUp } from "../apps/workbench/src/browser/plugin-frame/types.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";

// S-14, PG-113, RAC-738: a page's files reach the desktop shell as relative paths plus the Host route and the page's id; the shell asks
// the Host which files those are and checks the answer (the Rust cases `rac_737_…` in page_files.rs). This runs the workbench's own
// handoff (source, not the build: this process loads no workbench build) against a stand-in for the shell's invoke.
test("S-14 PG-113 a page's files reach the shell only as relative paths with the Host route and the page id, and only on the person's own gesture", async t => {
  // The window sends the page's relative paths with the route and the page's id, and nothing else; the shell asks the Host for the files.
  t.after(installTextForTest({ locale: "zh", packs: [shippedPagePack("workbench", "zh")] }));
  const invoked: Array<[string, Record<string, unknown>]> = [];
  const before = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true,
    value: { frameElement: null, __TAURI__: { core: { invoke: async (name: string, input: Record<string, unknown>) => { invoked.push([name, input]); } } } } });
  t.after(() => { if (before) Object.defineProperty(globalThis, "window", before); else Reflect.deleteProperty(globalThis, "window"); });
  // The page registers the files with the Host first (`tests/desktop-entry-failures.test.ts` and `tests/plugin-frame-event-bridges.test.ts`).
  Object.assign(globalThis, { molisWorkRequest: async () => ({}) });
  t.after(() => { Reflect.deleteProperty(globalThis, "molisWorkRequest"); });
  const posted: Array<{ id: number; error?: string }> = [];
  const port = { postMessage: (message: { id: number; error?: string }) => { posted.push(message); } } as unknown as MessagePort;
  const scope = { alive: true, assertCurrent() {} } as unknown as FrameScope;
  let now = 0;
  const leave = dragOutLeave(() => now);
  const hand = (message: Record<string, unknown>, gesture = () => true) =>
    handoffPageFiles(port, scope, "page-1", path => `/projects/p1${path}`, { type: "native-files", ...message } as Extract<FrameUp, { type: "native-files" }>, gesture, leave);
  await hand({ id: 1, operation: "open", paths: ["notes/a.txt"] });
  await hand({ id: 2, operation: "copy", paths: ["a.txt", "b.txt"] });
  await hand({ id: 3, operation: "drag", paths: ["a.txt"], itemIds: ["item-1"] });
  const endpoint = "/projects/p1/api/host/plugin-page-files";
  assert.deepEqual(invoked, [
    ["files_open", { endpoint, pageId: "page-1", paths: ["notes/a.txt"] }],
    ["files_copy", { endpoint, pageId: "page-1", paths: ["a.txt", "b.txt"], itemIds: undefined }],
    ["files_drag_out", { endpoint, pageId: "page-1", paths: ["a.txt"], itemIds: ["item-1"] }],
  ]);
  // Without the person's own gesture, or for any other operation, nothing reaches the shell.
  await hand({ id: 4, operation: "open", paths: ["a.txt"] }, () => false);
  await hand({ id: 5, operation: "admit", paths: ["/etc/passwd"] });
  assert.equal(invoked.length, 3);
  assert.deepEqual(posted.map(message => [message.id, typeof message.error]), [[1, "undefined"], [2, "undefined"], [3, "undefined"], [4, "string"], [5, "string"]]);
  // A row dragged to the edge of the window goes on by the press that began it: one drag, soon, and nothing else.
  const refused = async (operation: string) => { const before = invoked.length; await hand({ id: 6, operation, paths: ["a.txt"] }, () => false); return invoked.length === before; };
  assert.equal(await refused("drag"), true, "none was given");
  assert.equal(leave.give(), true);
  assert.deepEqual([await refused("copy"), await refused("open"), await refused("drag"), await refused("drag")], [true, true, false, true]);
  leave.give();
  now = 5_000;
  assert.equal(await refused("drag"), true, "too late");
  delete (globalThis.window as unknown as Record<string, unknown>).__TAURI__;
  assert.equal(leave.give(), false, "a browser has nowhere to go with it");
});
