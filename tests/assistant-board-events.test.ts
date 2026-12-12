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
      import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
      import { subscribeShellEvents } from "./apps/workbench/src/browser/shell-event-stream";
      import { ASSISTANT_FOLLOW_FACTORY_SCRIPT } from "./apps/workbench/src/scripts/client/assistant-follow";
      require("./apps/workbench/src/board/browser/assistant-frame");
      installTextForTest({ locale: "zh", packs: [globalThis.words] });
      globalThis.molisWorkSubscribeShellEvents = subscribeShellEvents;
      globalThis.followScript = ASSISTANT_FOLLOW_FACTORY_SCRIPT;
    ` },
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
    molisBoardAssistant: { route(path: string): string };
  };
  const reads: string[] = [];
  const context = createContext({
    window, document, HTMLElement: class {}, location: new URL("https://board.invalid/"), molisWorkAccountTransition: {},
    words: JSON.parse(readFileSync("apps/workbench/resources/locales/zh.json", "utf8")),
    crypto, atob, URL, TextEncoder, TextDecoder, Response, ReadableStream, AbortController, AbortSignal, setTimeout, clearTimeout,
    async molisWorkRequest(path: string, init: RequestInit & { as?: string }) {
      const response = await window.molisWorkUiTransport(path, init);
      if (init.as === "response") return response;
      reads.push(path);
      return response.json();
    },
  });
  runInContext(bundle, context);
  const ready = Promise.withResolvers<void>(), shown = Promise.withResolvers<string>();
  const events: ShellEventFrame[] = [];
  const reader = context.molisWorkSubscribeShellEvents({ frame(frame: ShellEventFrame) { events.push(frame); ready.resolve(); } });
  t.after(() => reader.close());
  const watcher = runInContext("(" + context.followScript + ")", context)({
    route: window.molisBoardAssistant.route, current: () => "w", followed: () => true,
    show: (next: { work: typeof work }) => shown.resolve(next.work.title),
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
});
