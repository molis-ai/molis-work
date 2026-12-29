import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { EXTERNAL_SESSION_HISTORY_DEFAULT as pageSize } from "@molis-ai/molis-work-contracts/services/sessions";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";

const packs = chinesePagePacks(), text = pageTextForPacks("zh", packs);
const page = pageTextScriptForPacks("zh", packs) + "\n" + buildSync({
  entryPoints: ["apps/workbench/src/browser/sessions/entry.ts"], bundle: true, platform: "browser", format: "iife", write: false,
}).outputFiles[0]!.text;

// Run the mounted surface with its own event handlers. Only the slots used by these actions and the Host are stand-ins.
class Slot extends EventTarget {
  dataset: Record<string, string> = {};
  innerHTML = "";
  hidden = true;
  scrollTop = 0;
  scrollHeight = 500;
  clientHeight = 500;
  readonly parentElement = { dataset: {} };
  readonly children: Slot[] = [];
  readonly slots = new Map<string, Slot>();
  querySelector(selector: string) { return this.slots.get(selector) ?? null; }
  querySelectorAll() { return []; }
  add(selector: string) { const child = new Slot(); this.slots.set(selector, child); return child; }
  contains() { return false; }
  closest() { return null; }
  setAttribute() {}
  removeAttribute() {}
  focus() {}
  fire(type: string, target: object) { this.dispatchEvent(Object.defineProperty(new Event(type), "target", { value: target })); }
  clickOn(selector: string, dataset = {}) {
    const button = { dataset, closest: (key: string): object | null => key === selector ? button : null };
    this.fire("click", button);
  }
}

const row = {
  session_key: "one", title: "Fiction", tool: { display_name: "Claude Code", surface: "cli" }, last_activity_at: "2026-01-01T00:00:00Z",
  attribution: { state: "unfiled", candidates: [], reported: null, suggestion: null },
};
const history = (first: number, last: number) => ({
  session: row, matches: [], read_state: "complete", older_cursor: first > 0 ? "turn:" + first : null,
  entries: Array.from({ length: last - first + 1 }, (_, i) => ({
    position: "turn:" + (first + i), role: first + i === 1 ? "you" : "tool", text: "Reply " + (first + i) + ".", at: null,
  })),
});
const view = (state: "running" | "idle", revision: number, delivered: string | null = null) =>
  ({ state, revision, delivered, session_key: row.session_key, messages: [], controllable: true });

async function mount() {
  const root = new Slot(), document = new Slot(), detail = root.add("[data-sessions-detail]");
  const bar = detail.add("[data-session-bar]");
  detail.add(".mw-transcript__log");
  for (const part of ["handoff", "body", "search", "intro-help", "attention", "undo", "tool-filter", "unfiled-count", "droid-bar", "droid-hint"]) root.add("[data-sessions-" + part + "]");
  root.add("[data-sessions-sources]").add("[data-sources-list]");
  root.add("[data-sources-toggle]");
  document.add("[data-sessions-attribution-dialog]");
  document.add("[data-toast], [data-settings-toast]");
  const failures: unknown[] = [];
  const calls: Array<PromiseWithResolvers<unknown> & { name: string; body: Record<string, unknown> }> = [];
  const request = (path: string, init: { body: Record<string, unknown> }) => {
    const pending = Promise.withResolvers<unknown>();
    calls.push({ ...pending, name: path.slice("/api/sessions/".length), body: structuredClone(init.body) });
    return pending.promise;
  };
  const start = runInNewContext(page + "\nmolisWorkbenchPluginFactories.sessions", {
    document: Object.assign(document, { documentElement: {}, body: new Slot() }), window: new EventTarget(),
    CustomEvent, Event, AbortController, AbortSignal, setTimeout, clearTimeout,
    molisWorkRequest: Object.assign(request, { toast: (_: unknown, error: unknown) => failures.push(error) }),
  }) as (host: { root: Slot }) => void;
  const next = async (name: string) => {
    await setImmediate();
    const call = calls.shift();
    assert.equal(call?.name, name);
    return call!;
  };
  start({ root });
  (await next("scope?counts=0")).resolve({ tool_meta: [], project_ai_reads: [] });
  (await next("list")).resolve({
    sessions: [row], total: 1, sources: [{ state: "complete", entry_id: "claude-code", display_name: "Claude Code", session_count: 1 }],
  });
  await setImmediate();
  return { root, detail, bar, next, failures, calls };
}

async function running(first = 0, last = 0) {
  const app = await mount();
  app.root.clickOn("[data-session-key]", { sessionKey: row.session_key });
  (await app.next("history")).resolve(history(first, last));
  (await app.next("handoff")).resolve({ tools: [], handoff: null });
  (await app.next("control")).resolve(view("running", 1));
  const poll = await app.next("control");
  assert.equal(poll.body.after_revision, 1);
  return { ...app, poll };
}

for (const outcome of ["older page", "older failure"]) {
  test("SRB-04: the completed reply survives a late delivery refresh — " + outcome, async () => {
    const { detail, poll, next, failures } = await running();
    poll.resolve(view("running", 2, "receipt"));
    const earlier = await next("history"), done = await next("control");
    assert.equal(done.body.after_revision, 2);
    done.resolve(view("idle", 3, "receipt"));
    (await next("history")).resolve(history(0, 2));
    await setImmediate();
    assert.ok(detail.innerHTML.includes("Reply 2."));
    if (outcome === "older page") earlier.resolve(history(0, 1));
    else earlier.reject(new Error("old transport"));
    await setImmediate();
    assert.ok(detail.innerHTML.includes("Reply 2."));
    assert.equal(detail.innerHTML.split("Reply 1.").length, 2);
    assert.deepEqual(failures, []);
  });
}

test("SRB-04: opening the handoff column cannot undo a later completion from the live read", async () => {
  const { detail, bar, poll, next, calls } = await running();
  detail.clickOn("[data-session-handoff]");
  const refresh = await next("control");
  (await next("handoff/prepare")).resolve({ task: "", items: [] });
  poll.resolve(view("idle", 3, "receipt"));
  (await next("history")).resolve(history(0, 2));
  await setImmediate();
  assert.ok(bar.innerHTML.includes(text("workbench.sessions.control.idle")));
  refresh.resolve(view("running", 2, "receipt"));
  await setImmediate();
  assert.ok(bar.innerHTML.includes(text("workbench.sessions.control.idle")));
  assert.equal(calls.length, 0);
});

test("SRB-08: an earlier-page response cannot fill a gap after a whole new page arrives", async () => {
  const { root, detail, poll, next } = await running(pageSize, pageSize * 2 - 1);
  root.clickOn("[data-detail-load-earlier]");
  const pending = await next("history");
  assert.deepEqual(pending.body.from, { before: "turn:" + pageSize });
  poll.resolve(view("idle", 2));
  (await next("history")).resolve(history(pageSize * 2, pageSize * 3 - 1));
  await setImmediate();
  pending.resolve(history(0, pageSize - 1));
  await setImmediate();
  assert.ok(!detail.innerHTML.includes("Reply 0."));
  root.clickOn("[data-detail-load-earlier]");
  const middle = await next("history");
  assert.deepEqual(middle.body.from, { before: "turn:" + pageSize * 2 });
  middle.resolve(history(pageSize, pageSize * 2 - 1));
  await setImmediate();
  assert.ok(detail.innerHTML.includes("Reply " + pageSize + "."));
  assert.ok(detail.innerHTML.includes("Reply " + pageSize * 2 + "."));
});

test("SRB-04: a fresh read after a Host restart accepts the reset revision and keeps the transcript", async () => {
  const { detail, bar, next, poll } = await running();
  poll.resolve(view("running", 3));
  const waiting = await next("control");
  detail.clickOn("[data-session-handoff]");
  (await next("control")).resolve(view("idle", 0));
  (await next("handoff/prepare")).resolve({ task: "", items: [] });
  (await next("history")).resolve(history(0, 2));
  waiting.reject(new Error("former host"));
  await setImmediate();
  assert.ok(bar.innerHTML.includes(text("workbench.sessions.control.idle")));
  assert.ok(detail.innerHTML.includes("Reply 2."));
});

test("SRB-08: reading back and receiving an overlapping page keeps every entry in order", async () => {
  const { root, detail, poll, next } = await running(pageSize, pageSize * 2 - 1);
  root.clickOn("[data-detail-load-earlier]");
  const pending = await next("history");
  poll.resolve(view("idle", 2));
  (await next("history")).resolve(history(pageSize + 1, pageSize * 2));
  await setImmediate();
  pending.resolve(history(0, pageSize - 1));
  await setImmediate();
  let previous = -1;
  for (let index = 0; index <= pageSize * 2; index++) {
    const message = "Reply " + index + ".", position = detail.innerHTML.indexOf(message);
    assert.ok(position > previous);
    assert.equal(detail.innerHTML.lastIndexOf(message), position);
    previous = position;
  }
});
