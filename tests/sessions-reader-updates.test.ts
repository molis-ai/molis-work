import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { EXTERNAL_SESSION_HISTORY_DEFAULT as pageSize } from "@molis-ai/molis-work-contracts/services/sessions";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const packs = chinesePagePacks(), text = pageTextForPacks("zh", packs);
const page = buildSync({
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
  toggleAttribute() {}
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
const view = (state: "running" | "idle" | "stuck", revision: number, delivered: string | null = null) =>
  ({ state, revision, delivered, session_key: row.session_key, messages: [], controllable: true });

async function mount(projectId = "", locale = "zh") {
  const root = new Slot(), document = new Slot(), detail = root.add("[data-sessions-detail]");
  const bar = detail.add("[data-session-bar]");
  detail.add(".mw-transcript__log");
  for (const part of ["handoff", "body", "search", "intro-help", "attention", "undo", "tool-filter", "unfiled-count", "droid-bar", "droid-hint"]) root.add("[data-sessions-" + part + "]");
  root.add("[data-sessions-sources]").add("[data-sources-list]");
  root.add("[data-sources-toggle]");
  document.add("[data-sessions-attribution-dialog]");
  document.add("[data-toast], [data-settings-toast]");
  const failures: unknown[] = [], visits: string[] = [];
  const calls: Array<PromiseWithResolvers<unknown> & { name: string; body: Record<string, unknown> }> = [];
  const request = (path: string, init: { body: Record<string, unknown> }) => {
    if (path.endsWith("/api/assistant/names")) return Promise.resolve([{ id: "plugin:writer", title: "Writer", plugin: true }]);
    const pending = Promise.withResolvers<unknown>();
    calls.push({ ...pending, name: path.startsWith("/api/sessions/") ? path.slice("/api/sessions/".length) : path, body: structuredClone(init.body) });
    return pending.promise;
  };
  const language = locale === "zh" ? packs : [...packs, shippedPagePack("workbench", locale)];
  const words = pageTextScriptForPacks(locale, language);
  const start = runInNewContext(words + "\n" + page + "\nmolisWorkbenchPluginFactories.sessions", {
    document: Object.assign(document, { documentElement: {}, body: { dataset: { projectId } } }), window: Object.assign(new EventTarget(), { setTimeout: () => 0 }),
    crypto, URLSearchParams, CSS: { escape: (id: string) => id }, location: { assign: (address: string) => visits.push(address) },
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
  return { root, detail, bar, next, failures, calls, visits, words: pageTextForPacks(locale, language) };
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

const saved = {
  session_key: row.session_key, project_id: "alpha", original: "stop", stage: "stopping",
  handoff_id: "handoff1", request_id: "handoff1", to: { kind: "plugin", plugin_id: "writer" },
  task: "  核对月光\n计划  ", carried: ["要点乙", "要点甲"], whole: false,
};

async function stalled(project: string, locale = "zh", handoff = saved) {
  const app = await mount(project, locale);
  const panel = app.root.querySelector("[data-sessions-handoff]")!;
  panel.add("[data-handoff-body]");
  panel.add('[data-handoff-slot="items"]');
  const actions = panel.add('[data-handoff-slot="end"]');
  const press = (action: string) => panel.clickOn("[data-handoff]", { handoff: action });
  app.root.clickOn("[data-session-key]", { sessionKey: row.session_key });
  (await app.next("history")).resolve(history(0, 2));
  (await app.next("handoff")).resolve({ tools: [], handoff });
  (await app.next("control")).resolve(view("stuck", 4));
  const watching = await app.next("control");
  assert.equal(watching.body.after_revision, 4);
  app.detail.clickOn("[data-session-handoff]");
  (await app.next("control")).resolve(view("stuck", 4));
  await setImmediate();
  return { ...app, press, actions, panel };
}

for (const original of [saved, { ...saved, whole: true, carried: [] }]) {
  test("SRB-18: a reopened request keeps exactly the selected material when switching to parallel, whole = " + original.whole, async () => {
    const { press, actions, next, calls } = await stalled("alpha", "zh", original);
    assert.ok(actions.innerHTML.includes('data-handoff="go-parallel"'));
    press("go-parallel");
    press("go-parallel");
    const cancel = await next("handoff/cancel");
    assert.deepEqual(cancel.body, { handoff_id: original.handoff_id });
    cancel.resolve({});
    const begin = await next("handoff/begin");
    assert.equal(begin.body.original, "parallel");
    for (const field of ["project_id", "session_key", "task", "to", "whole", "carried"] as const) {
      assert.deepEqual(begin.body[field], original[field], field);
    }
    assert.equal(calls.length, 0);
  });
}

for (const locale of ["zh", "en", "ja"]) {
  test("SRB-18: returning from another project only navigates, without cancelling or submitting (" + locale + ")", async () => {
    const { actions, press, calls, visits, words } = await stalled("beta", locale);
    assert.ok(!actions.innerHTML.includes('data-handoff="go-parallel"'));
    assert.ok(actions.innerHTML.includes(words("workbench.sessions.handoff.return-project")));
    press("return-project");
    await setImmediate();
    assert.equal(calls.length, 0);
    assert.deepEqual(visits, ["/projects/alpha/?openPlugin=sessions&openItem=one"]);
  });
}

for (const again of [false, true]) {
  test("SRB-18: a late cancellation cannot restart the handoff after leaving the session, reopened = " + again, async () => {
    const { root, press, next, calls } = await stalled("alpha");
    press("go-parallel");
    const cancel = await next("handoff/cancel");
    root.clickOn("[data-sessions-back]");
    const key = again ? row.session_key : "different";
    root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: key } }));
    (await next("history")).resolve({ ...history(0, 2), session: { ...row, session_key: key } });
    (await next("handoff")).resolve({ tools: [], handoff: null });
    (await next("control")).resolve({ ...view("idle", 1), session_key: key });
    cancel.resolve({});
    await setImmediate();
    assert.equal(calls.length, 0);
  });
}

test("SRB-18: an unavailable receiver leaves the saved handoff intact", async () => {
  const { actions, press, calls } = await stalled("alpha", "zh", { ...saved, to: { kind: "plugin", plugin_id: "unavailable" } });
  assert.ok(actions.innerHTML.includes(text("workbench.sessions.handoff.receiver-unavailable")));
  assert.ok(!actions.innerHTML.includes('data-handoff="go-parallel"'));
  press("go-parallel");
  await setImmediate();
  assert.deepEqual(calls, []);
});

test("SRB-18: a refused parallel request leaves the original choices available for a manual retry", async () => {
  const { panel, actions, press, next, calls } = await stalled("alpha");
  press("go-parallel");
  (await next("handoff/cancel")).resolve({});
  (await next("handoff/begin")).reject(Object.assign(new Error("refused"), { status: 409 }));
  (await next("control")).resolve(view("stuck", 4));
  (await next("handoff")).resolve({ tools: [], handoff: null });
  await setImmediate();
  assert.equal(calls.length, 0);
  assert.ok(panel.innerHTML.includes(saved.task));
  const items = panel.querySelector('[data-handoff-slot="items"]')!.innerHTML;
  for (const note of saved.carried) assert.ok(items.includes(note));
  assert.ok(!items.includes('data-handoff="source:'));
  assert.ok(actions.innerHTML.includes('data-handoff="begin:parallel"'));
  press("begin:parallel");
  const retry = await next("handoff/begin");
  assert.deepEqual(retry.body.to, saved.to);
  assert.equal(retry.body.whole, false);
  assert.deepEqual(retry.body.carried, saved.carried);
});

async function quickOpen(locale = "zh") {
  const app = await mount("alpha", locale);
  const panel = app.root.querySelector("[data-sessions-handoff]")!;
  const actions = panel.add('[data-handoff-slot="end"]');
  const body = panel.add("[data-handoff-body]");
  const items = panel.add('[data-handoff-slot="items"]');
  const press = (action: string) => panel.clickOn("[data-handoff]", { handoff: action });
  app.root.clickOn("[data-session-key]", { sessionKey: row.session_key });
  (await app.next("history")).resolve(history(0, 2));
  const existing = await app.next("handoff");
  (await app.next("control")).resolve(view("idle", 0));
  await setImmediate();
  app.detail.clickOn("[data-session-handoff]");
  (await app.next("control")).resolve(view("idle", 0));
  await setImmediate();
  return { ...app, existing, press, actions, body, items };
}

for (const outcome of ["existing", "new", "closed", "left"]) {
  test("SRB-18: a quick press waits for the saved handoff before preparing notes — " + outcome, async () => {
    const { existing, calls, root, press, next, body } = await quickOpen();
    assert.equal(calls.length, 0);
    if (outcome === "closed") press("close");
    if (outcome === "left") root.clickOn("[data-sessions-back]");
    existing.resolve({ tools: [], handoff: outcome === "existing" ? { ...saved, stage: "failed" } : null });
    await setImmediate();
    if (outcome === "existing") assert.ok(body.innerHTML.includes(saved.task));
    if (outcome === "new") {
      const prepare = await next("handoff/prepare");
      assert.equal(prepare.body.session_key, saved.session_key);
    }
    assert.equal(calls.length, 0);
  });
}

for (const locale of ["zh", "en", "ja"]) {
  for (const ready of [false, true]) {
    test("SRB-18: retrying the read only reads, " + locale + ", ready = " + ready, async () => {
      const { existing, calls, press, next, actions, items, words } = await quickOpen(locale);
      existing.reject(new Error("offline"));
      await setImmediate();
      assert.ok(actions.innerHTML.includes(words("workbench.sessions.handoff.read-again")));
      press("read-again");
      press("read-again");
      (await next("handoff")).resolve({ tools: [], handoff: ready ? { ...saved, stage: "ready" } : null });
      await setImmediate();
      assert.equal(calls.length, 0);
      if (ready) {
        assert.ok(actions.innerHTML.includes(words("workbench.sessions.handoff.continue")));
        press("send");
        const send = await next("/projects/alpha/api/assistant/send");
        assert.equal(send.body.request_id, saved.request_id);
        assert.equal(send.body.text, saved.task);
      } else {
        assert.ok(items.innerHTML.includes(words("workbench.sessions.handoff.prepare")));
        press("prepare");
        press("prepare");
        (await next("handoff/prepare")).resolve({ items: [], task: "Draft" });
      }
      assert.equal(calls.length, 0);
    });
  }
}

test("SRB-18: a normal reopen still resumes the approved handoff under its existing request id", async () => {
  const { existing, next, calls } = await quickOpen();
  existing.resolve({ tools: [], handoff: { ...saved, stage: "ready" } });
  const send = await next("/projects/alpha/api/assistant/send");
  assert.equal(send.body.request_id, saved.request_id);
  assert.equal(send.body.text, saved.task);
  assert.deepEqual(send.body.hand_to, [{ id: "plugin:writer", title: "Writer" }]);
  assert.deepEqual(calls, []);
});

test("SRB-18: skipping preparation survives closing the column and a late model reply", async () => {
  const { existing, detail, next, calls, press, items } = await quickOpen();
  existing.resolve({ tools: [], handoff: null });
  const request = await next("handoff/prepare");
  press("own");
  press("close");
  request.resolve({ task: "Unused", items: [{ text: "Unused", position: "turn:1" }] });
  detail.clickOn("[data-session-handoff]");
  (await next("control")).resolve(view("idle", 0));
  await setImmediate();
  assert.ok(!items.innerHTML.includes("Unused"));
  assert.deepEqual(calls, []);
});
