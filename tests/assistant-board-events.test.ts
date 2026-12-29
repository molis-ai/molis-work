import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { buildSync } from "esbuild";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";

test("Assistant board reads a plugin reply then late memory at the same revision, once per shell event", { timeout: 5000 }, async t => {
  const bundle = buildSync({
    stdin: { resolveDir: process.cwd(), contents: `
      import { installTextForTest, t } from "@molis-ai/molis-work-plugin-sdk/ui";
      import { followWork } from "./apps/workbench/src/browser/assistant/follow";
      import { startBoard } from "./apps/workbench/src/board/browser/assistant-frame";
      installTextForTest({ locale: "zh", packs: [globalThis.words] });
      globalThis.t = t;
      startBoard({ receipts() {} });
      globalThis.followWork = followWork;
    ` },
    // Capture the host passed to the island. Leave the board transport, stream and follower intact.
    external: ["*/assistant/island.js", "*/shell/attention.js"],
    bundle: true, write: false, platform: "browser", format: "iife",
  }).outputFiles[0]!.text;
  const work = { work_id: "w", title: "一", revision: 1, state: "running", executor: { kind: "plugin", runtime_session_id: "runtime" } };
  const done = { work: { ...work, title: "二", state: "completed", revision: 2 }, rounds: [{ phase: "completed" }] };
  const learned = { ...done, memory_changes: [{ kind: "auto_kept", text: "通知先写时间" }] };
  const samples = { project: { id: "p" }, works: [work], views: { w: { work, rounds: [{ phase: "running" }] } }, next: { w: [done, learned] } };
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
  const reads: string[] = [], streams: string[] = [], scheduled: (() => void)[] = [];
  const context = createContext({
    require: () => ({ createAssistant(host: BoardHost) { board = host; }, mountAttention() {} }),
    window: Object.assign(window, { setTimeout: (fn: () => void) => scheduled.push(fn) }), document, HTMLElement: class {}, location: new URL("https://board.invalid/"), molisWorkAccountTransition: {},
    words: JSON.parse(readFileSync("apps/workbench/resources/locales/zh.json", "utf8")),
    crypto, atob, URL, TextEncoder, TextDecoder, Response, ReadableStream, AbortController, AbortSignal, CustomEvent, setTimeout, clearTimeout,
    async molisWorkRequest(path: string, init: RequestInit & { as?: string }) {
      const response = await window.molisWorkUiTransport(path, init);
      if (init.as === "response") { streams.push(path); return response; }
      reads.push(path);
      return response.json();
    },
  });
  runInContext(bundle, context);
  assert.ok(board);
  const worksPath = board.route("/api/assistant/works");
  const list = () => window.molisWorkUiTransport(worksPath, {}).then(response => response.json());
  assert.deepEqual(await list(), { items: [work], next_cursor: null });
  const ready = Promise.withResolvers<void>(), session = { curId: "w", view: samples.views.w };
  const events: ShellEventFrame[] = [];
  const reader = context.molisWorkSubscribeShellEvents({ frame(frame: ShellEventFrame) { events.push(frame); ready.resolve(); } });
  t.after(() => reader.close());
  const watcher = context.followWork({
    session, get: () => session.view.work, live: (state: string) => state === "running",
    api: (path: string, method: string, _body: unknown, _route: unknown, signal: AbortSignal) => context.molisWorkRequest(board!.route("/api/assistant" + path), { method, signal }),
    adoptView: (_id: string, next: typeof done) => { session.view = next; watcher.sync(); return true; },
  });
  t.after(() => watcher.dispose());
  watcher.sync();
  await ready.promise;
  assert.deepEqual(reads, []);
  for (const expected of [done, learned]) {
    advance.dispatchEvent(new Event("click"));
    await setImmediate();
    for (const update of scheduled.splice(0)) update();
    await setImmediate();
    assert.deepEqual(session.view, expected);
  }
  advance.dispatchEvent(new Event("click")); // No step left. A click without a state change must stay silent.
  await setImmediate();
  assert.deepEqual(events.map(event => [event.seq, event.kind, event.kind === "platform" ? event.topic : ""]), [
    [1, "attention", ""], [2, "platform", "assistant"], [3, "platform", "assistant"],
  ]);
  assert.deepEqual(streams, ["/api/events"]);
  assert.equal(scheduled.length, 0);
  assert.deepEqual(reads, ["/projects/p/api/assistant/works/w", "/projects/p/api/assistant/works/w"]);
  assert.deepEqual(await list(), { items: [done.work], next_cursor: null });
});
