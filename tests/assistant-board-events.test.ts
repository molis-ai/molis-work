import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { buildSync } from "esbuild";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";

test("Assistant board advances the live work through one shell event and one follow read", { timeout: 5000 }, async t => {
  const bundle = buildSync({
    stdin: { resolveDir: process.cwd(), contents: `
      import { installTextForTest, t } from "@molis-ai/molis-work-plugin-sdk/ui";
      import { createFollower } from "./apps/workbench/src/browser/assistant/follow";
      import { startBoard } from "./apps/workbench/src/board/browser/assistant-frame";
      installTextForTest({ locale: "zh", packs: [globalThis.words] });
      globalThis.t = t;
      startBoard({ receipts() {} });
      globalThis.createFollower = createFollower;
    ` },
    // Capture the host passed to the island. Leave the board transport, stream and follower intact.
    external: ["*/assistant/island.js", "*/shell/attention.js"],
    bundle: true, write: false, platform: "browser", format: "iife",
  }).outputFiles[0]!.text;
  const work = { work_id: "w", title: "一" };
  const samples = { project: { id: "p" }, works: [work], views: { w: { work } }, next: { w: [{ work: { ...work, title: "二" } }] } };
  const advance = new EventTarget();
  const nodes = new Map<string, object>([
    ["#mw-asst-data", { textContent: JSON.stringify({ samples, current: "w" }) }],
    ["[data-asst-advance]", advance], ["[data-asst-state]", {}], ["[data-asst-attach]", new EventTarget()],
  ]);
  const document = Object.assign(new EventTarget(), { body: { dataset: { projectId: "p" } }, querySelector: (key: string) => nodes.get(key) });
  const window = new EventTarget() as EventTarget & {
    molisWorkUiTransport(path: string, init: RequestInit): Promise<Response>;
  };
  type BoardHost = { route(path: string): string };
  let board: BoardHost | undefined;
  const reads: string[] = [];
  const context = createContext({
    require: () => ({ createAssistant(host: BoardHost) { board = host; }, mountAttention() {} }),
    window: Object.assign(window, { setTimeout }), document, HTMLElement: class {}, location: new URL("https://board.invalid/"), molisWorkAccountTransition: {},
    words: JSON.parse(readFileSync("apps/workbench/resources/locales/zh.json", "utf8")),
    crypto, atob, URL, TextEncoder, TextDecoder, Response, ReadableStream, AbortController, AbortSignal, CustomEvent, setTimeout, clearTimeout,
    async molisWorkRequest(path: string, init: RequestInit & { as?: string }) {
      const response = await window.molisWorkUiTransport(path, init);
      if (init.as === "response") return response;
      reads.push(path);
      return response.json();
    },
  });
  runInContext(bundle, context);
  assert.ok(board);
  const worksPath = board.route("/api/assistant/works");
  const list = () => window.molisWorkUiTransport(worksPath, {}).then(response => response.json());
  assert.deepEqual(await list(), { items: [work], next_cursor: null });
  const ready = Promise.withResolvers<void>(), shown = Promise.withResolvers<string>();
  const events: ShellEventFrame[] = [];
  const reader = context.molisWorkSubscribeShellEvents({ frame(frame: ShellEventFrame) { events.push(frame); ready.resolve(); } });
  t.after(() => reader.close());
  const watcher = context.createFollower({
    read: (id: string, signal: AbortSignal) => context.molisWorkRequest(board!.route("/api/assistant/works/" + encodeURIComponent(id)), { signal }), current: () => "w", followed: () => true,
    show: (next: { work: typeof work }) => { shown.resolve(next.work.title); return true; },
  });
  t.after(() => watcher.stop());
  watcher.follow("w");
  await ready.promise;
  assert.deepEqual(reads, []);
  advance.dispatchEvent(new Event("click"));
  assert.equal(await shown.promise, "二");
  advance.dispatchEvent(new Event("click")); // No step left. A click without a state change must stay silent.
  await setImmediate();
  assert.deepEqual(events.map(event => [event.seq, event.kind, event.kind === "platform" ? event.topic : ""]), [
    [1, "attention", ""], [2, "platform", "assistant"],
  ]);
  assert.deepEqual(reads, ["/projects/p/api/assistant/works/w"]);
  assert.deepEqual(await list(), { items: [{ ...work, title: "二" }], next_cursor: null });
});
