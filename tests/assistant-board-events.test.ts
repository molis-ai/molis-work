import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { buildSync } from "esbuild";
import { MiniElement } from "./fixtures/mini-element.js";
import { assistantViewFixtures } from "./fixtures/assistant-browser-contract.js";
import type { AssistantMemoryChange, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";

test("Assistant board reads a plugin reply then late memory at the same revision, once per shell event", { timeout: 5000 }, async t => {
  const bundle = buildSync({
    stdin: { resolveDir: process.cwd(), contents: `
      import { installTextForTest, t } from "@molis-ai/molis-work-plugin-sdk/ui";
      import { createSummary } from "./apps/workbench/src/browser/assistant/render";
      import { createSideKit } from "./apps/workbench/src/browser/assistant/side-kit";
      import { notedAnswers } from "./apps/workbench/src/browser/memory/noted";
      import { followWork } from "./apps/workbench/src/browser/assistant/follow";
      import { startBoard } from "./apps/workbench/src/board/browser/assistant-frame";
      installTextForTest({ locale: "zh", packs: [globalThis.words] });
      globalThis.t = t;
      startBoard({ receipts() {} });
      Object.assign(globalThis, { followWork, createSummary, createSideKit, notedAnswers });
    ` },
    // Capture the host passed to the island. Leave the board transport, stream and follower intact.
    external: ["*/assistant/island.js", "*/shell/attention.js"],
    bundle: true, write: false, platform: "browser", format: "iife",
  }).outputFiles[0]!.text;
  const { running } = assistantViewFixtures;
  const work = { ...running.work, work_id: "w", title: "一", scope: { kind: "project", project_id: "p" }, session_id: null,
    executor: { kind: "plugin", plugin_id: "coding", title: "Coding", session_id: "local", runtime_session_id: "runtime" } } satisfies AssistantWorkView["work"];
  const done: AssistantWorkView = { ...running, work: { ...work, title: "二", state: "completed", revision: 2 },
    rounds: [{ ...running.rounds[0]!, phase: "completed", ended_at: "2026-11-08T00:00:03Z" }] };
  const change: AssistantMemoryChange = { change_id: "notice", kind: "auto_kept", text: "通知先写时间", spaces: ["p"], memory_id: "m",
    state: "active", undoable: true, at: "2026-11-08T00:00:04Z", by: "policy", work: { work_id: "w", title: "二" }, reason: null, rule: null };
  const learned = { ...done, memory_changes: [change] };
  const samples = { project: { id: "p" }, works: [work], views: { w: { ...running, work } }, next: { w: [done, learned] } };
  const advance = new EventTarget();
  const nodes = new Map<string, object>([
    ["#mw-asst-data", { textContent: JSON.stringify({ samples, current: "w" }) }],
    ["[data-asst-advance]", advance], ["[data-asst-state]", {}], ["[data-asst-attach]", new EventTarget()],
  ]);
  const document = Object.assign(new EventTarget(), { createElement: (tag: string) => new MiniElement(tag), createTextNode: String, getElementById: () => null,
    body: { dataset: { projectId: "p" } }, querySelector: (key: string) => nodes.get(key) });
  const window = new EventTarget() as EventTarget & {
    molisWorkUiTransport(path: string, init: RequestInit): Promise<Response>;
  };
  type BoardHost = { route(path: string): string };
  let board: BoardHost | undefined;
  const reads: string[] = [], streams: string[] = [], scheduled: (() => void)[] = [];
  const context = createContext({
    require: () => ({ createAssistant(host: BoardHost) { board = host; }, mountAttention() {} }),
    window: Object.assign(window, { setTimeout: (fn: () => void) => scheduled.push(fn) }), document, HTMLElement: MiniElement, location: new URL("https://board.invalid/"), molisWorkAccountTransition: {},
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
  const ready = Promise.withResolvers<void>(), session: { curId: string; view: AssistantWorkView } = { curId: "w", view: samples.views.w };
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

  await t.test("the change stays in the summary after deletion, with only a minute to take it back", async () => {
    const island = new MiniElement("body"), blocks = { results: new MiniElement("div"), changes: new MiniElement("div"), background: new MiniElement("div") };
    island.append(...Object.values(blocks));
    const kit = context.createSideKit({ island, host: {}, store: { get: () => null } }), words = context.t.text;
    const draw = (entry: AssistantMemoryChange) => {
      session.view = { ...done, memory_changes: [entry] };
      summary.renderResults(done.work);
    };
    const buttons = () => {
      const card = blocks.changes.querySelector(".assistant-item");
      assert.ok(card);
      return card.querySelectorAll("button").map(button => button.textContent);
    };
    const erased = { ...change, text: "", now: null }, writes: unknown[] = [];
    const notedAnswers: typeof import("../apps/workbench/src/browser/memory/noted.js").notedAnswers = context.notedAnswers;
    let reloads = 0;
    const actions = notedAnswers({ conversation: () => session.curId, kept: () => session.view.memory_changes, reload: async () => { reloads++; draw(erased); },
      post: async (path: string, body: { memory_ids: string[] }) => {
        writes.push([path, ...body.memory_ids]);
        return { forget_id: "forgot", memory_ids: ["m"], until: new Date(Date.now() + 60_000).toISOString() };
      } });
    const summary = context.createSummary({ session, kit, blocks, readText: words, takeBackMemory: actions.takeBack, keepMemoryAfterAll: actions.keepAfterAll });
    const available = [words("workbench.assistant-island.undo"), words("workbench.assistant-island.see-memory")];
    summary.renderResults(session.view.work);
    assert.deepEqual(buttons(), available);
    assert.ok(blocks.changes.textContent.includes(change.text));
    draw({ ...change, text: "" }); // Current location unread.
    assert.deepEqual(buttons(), available);
    draw(erased); // Only the lookup result changed.
    assert.deepEqual(buttons(), []);
    draw({ ...change, now: ["p"] });
    assert.deepEqual(buttons(), available);
    const undo = blocks.changes.querySelector("button")!;
    const click = { type: "click", stopPropagation() {} };
    undo.dispatchEvent(click);
    await setImmediate();
    assert.deepEqual(writes, [["/forget", "m"]]);
    assert.deepEqual(buttons(), [words("workbench.memory-page.ack-again")]);
    scheduled.shift()!();
    await setImmediate();
    assert.equal(reloads, 2, "reread after forgetting and again when the grace period expires");
    assert.deepEqual(buttons(), []);
  });
});
