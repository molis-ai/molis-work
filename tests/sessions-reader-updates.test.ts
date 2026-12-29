import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { browserBundle } from "./fixtures/workbench-browser-module.js";
import { readRefusedResponse } from "@molis-ai/molis-work-ui-host";
import { fakeFailureView } from "./fixtures/page-request.js";
import { EXTERNAL_SESSION_HISTORY_DEFAULT as pageSize, sessionsErrors } from "@molis-ai/molis-work-contracts/services/sessions";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const packs = chinesePagePacks(), text = pageTextForPacks("zh", packs);
const page = browserBundle("browser/sessions/entry");
const organizeConfig = "/api/onboarding/context?project=alpha&sessions=1";

// Run the mounted surface with its own event handlers. Only the slots used by these actions and the Host are stand-ins.
class Slot extends EventTarget {
  dataset: Record<string, string> = {};
  innerHTML = "";
  value = "";
  textContent = "";
  onclick?: () => void;
  onchange?: (event: { target: Slot }) => void;
  hidden = true;
  open = false;
  disabled = false;
  checked = false;
  isConnected = false;
  showModal() { this.open = true; }
  get firstElementChild() { return this.children[0]; }
  scrollTop = 0;
  scrollHeight = 500;
  clientHeight = 500;
  readonly parentElement = { dataset: {} };
  readonly children: Slot[] = [];
  readonly slots = new Map<string, Slot>();
  querySelector(selector: string) { return this.slots.get(selector) ?? null; }
  querySelectorAll() { return []; }
  add(selector: string) { const child = new Slot(); this.slots.set(selector, child); return child; }
  replaceChildren(...items: Slot[]) { this.children.length = 0; this.append(...items); }
  append(...items: Array<string | Slot>) { for (const item of items) if (item instanceof Slot) this.children.push(item); }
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

const alpha = { project_id: "alpha", display_name: "Project A" }, beta = { project_id: "beta", display_name: "Project B" };
const scope = {
  tool_meta: [{ id: "droid", group: "connected", display_name: "Droid", can_tool_search: true }],
  project_ai_reads: [alpha, beta].map(project => ({ project })),
};
const sources = [{ state: "complete", entry_id: "droid", location_key: "here", display_name: "Droid", session_count: 5 }];

async function mount(projectId = "", locale = "zh", resume = false) {
  const root = new Slot(), document = new Slot(), detail = root.add("[data-sessions-detail]");
  const bar = detail.add("[data-session-bar]");
  const organize = root.add(".sessions-head [data-session-organize]");
  const body = Object.assign(new Slot(), { dataset: { projectId } });
  const createElement = () => {
    const slot = new Slot();
    slot.isConnected = true;
    slot.add("h2");
    return slot;
  };
  detail.add(".mw-transcript__log");
  for (const part of ["handoff", "body", "search", "intro-help", "attention", "undo", "tool-filter", "unfiled-count", "droid-bar", "droid-hint"]) root.add("[data-sessions-" + part + "]");
  root.add("[data-sessions-sources]").add("[data-sources-list]");
  root.add("[data-sources-toggle]");
  document.add("[data-sessions-attribution-dialog]");
  document.add("[data-toast], [data-settings-toast]");
  const { shown: failures, view: failureView } = fakeFailureView(), visits: string[] = [];
  const calls: Array<PromiseWithResolvers<unknown> & { name: string; body: Record<string, unknown> }> = [];
  const request = (path: string, init: { body: Record<string, unknown> }) => {
    if (path.endsWith("/api/assistant/names")) return Promise.resolve([{ id: "plugin:writer", title: "Writer", plugin: true }]);
    const pending = Promise.withResolvers<unknown>();
    calls.push({ ...pending, name: path.startsWith("/api/sessions/") ? path.slice("/api/sessions/".length) : path, body: structuredClone(init.body) });
    return pending.promise;
  };
  const language = locale === "zh" ? packs : [...packs, shippedPagePack("workbench", locale)];
  const words = pageTextScriptForPacks(locale, language);
  const start = runInNewContext(words + "\n" + page + ";\nmolisWorkbenchPluginFactories.sessions", {
    document: Object.assign(document, { documentElement: {}, createElement, body }), window: Object.assign(new EventTarget(), { setTimeout: () => 0 }),
    crypto, URLSearchParams, CSS: { escape: (id: string) => id }, location: { assign: (address: string) => visits.push(address) },
    CustomEvent, Event, HTMLButtonElement: Slot, HTMLInputElement: Slot, AbortController, AbortSignal, setTimeout, clearTimeout,
    molisWorkRequest: Object.assign(request, failureView),
  }) as (host: { root: Slot }) => void;
  const next = async (name: string) => {
    await setImmediate();
    const call = calls.shift();
    assert.equal(call?.name, name);
    return call!;
  };
  root.isConnected = resume;
  start({ root });
  if (resume) (await next(organizeConfig)).resolve({ resume: { id: "held" } });
  (await next("scope?counts=0")).resolve(scope);
  (await next("list")).resolve({
    sessions: [row], total: 1, sources: [...sources, { state: "complete", entry_id: "claude-code", display_name: "Claude Code", session_count: 1 }],
  });
  await setImmediate();
  return { root, detail, bar, next, failures, calls, visits, organize, documentBody: body, words: pageTextForPacks(locale, language) };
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

async function readEarlierDuringRefresh(start: number) {
  const { root, detail, poll, next } = await running(pageSize, pageSize * 2 - 1);
  root.clickOn("[data-detail-load-earlier]");
  const pending = await next("history");
  assert.deepEqual(pending.body.from, { before: "turn:" + pageSize });
  poll.resolve(view("idle", 2));
  (await next("history")).resolve(history(start, start + pageSize - 1));
  await setImmediate();
  pending.resolve(history(0, pageSize - 1));
  await setImmediate();
  return { root, detail, next };
}

test("SRB-08: an earlier-page response cannot fill a gap after a whole new page arrives", async () => {
  const { root, detail, next } = await readEarlierDuringRefresh(2 * pageSize);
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
  const { detail } = await readEarlierDuringRefresh(pageSize + 1);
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

// With no saved request supplied, leave the first read pending so the test can finish it after opening.
async function openHandoff({ project = "alpha", locale = "zh", handoff }: { project?: string; locale?: string; handoff?: typeof saved } = {}) {
  const app = await mount(project, locale);
  const panel = app.root.querySelector("[data-sessions-handoff]")!;
  const body = panel.add("[data-handoff-body]"), items = panel.add('[data-handoff-slot="items"]');
  const actions = panel.add('[data-handoff-slot="end"]');
  const press = (action: string) => panel.clickOn("[data-handoff]", { handoff: action });
  app.root.clickOn("[data-session-key]", { sessionKey: row.session_key });
  (await app.next("history")).resolve(history(0, 2));
  const existing = await app.next("handoff"), status = handoff ? view("stuck", 4) : view("idle", 0);
  if (handoff) existing.resolve({ tools: [], handoff });
  (await app.next("control")).resolve(status);
  if (handoff) assert.equal((await app.next("control")).body.after_revision, 4);
  else await setImmediate();
  app.detail.clickOn("[data-session-handoff]");
  (await app.next("control")).resolve(status);
  await setImmediate();
  return { ...app, press, actions, panel, body, items, existing };
}

for (const original of [saved, { ...saved, whole: true, carried: [] }]) {
  test("SRB-18: a reopened request keeps exactly the selected material when switching to parallel, whole = " + original.whole, async () => {
    const { press, actions, next, calls } = await openHandoff({ handoff: original });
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

for (const locale of ["zh", "en", "ja"]) for (const stage of ["stopping", "failed"]) {
  test("SRB-18: returning from another project only navigates, without cancelling or submitting (" + locale + ", " + stage + ")", async () => {
    const { actions, press, calls, visits, words } = await openHandoff({ project: "beta", locale, handoff: { ...saved, stage } });
    for (const name of ["go-parallel", "retry", "again"]) assert.ok(!actions.innerHTML.includes('data-handoff="' + name + '"'));
    assert.ok(actions.innerHTML.includes(words("workbench.sessions.handoff.return-project")));
    press("return-project");
    await setImmediate();
    assert.equal(calls.length, 0);
    assert.deepEqual(visits, ["/projects/alpha/?openPlugin=sessions&openItem=one"]);
  });
}

for (const action of ["go-parallel", "retry"]) for (const again of [false, true]) {
  test("SRB-18: leaving the session retires a late " + action + ", reopened = " + again, async () => {
    const retry = action === "retry";
    const { root, press, next, calls } = await openHandoff({ handoff: retry ? { ...saved, stage: "failed" } : saved });
    press(action);
    const pending = await next(retry ? "handoff/retry" : "handoff/cancel");
    root.clickOn("[data-sessions-back]");
    const key = again ? row.session_key : "different";
    root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: key } }));
    (await next("history")).resolve({ ...history(0, 2), session: { ...row, session_key: key } });
    (await next("handoff")).resolve({ tools: [], handoff: null });
    (await next("control")).resolve({ ...view("idle", 1), session_key: key });
    pending.resolve(retry ? { ...saved, stage: "ready" } : {});
    await setImmediate();
    assert.equal(calls.length, 0);
  });
}

test("SRB-18: changing a reopened failed handoff preserves the original selection", async () => {
  const { press, items, next, actions } = await openHandoff({ handoff: { ...saved, stage: "failed" } });
  assert.ok(actions.innerHTML.includes('data-handoff="again"'));
  press("again");
  (await next("handoff/cancel")).resolve({});
  await setImmediate();
  assert.ok(items.innerHTML.includes(saved.carried[1]!));
  press("item:0");
  press("begin:parallel");
  const { body } = await next("handoff/begin");
  assert.deepEqual([body.whole, body.carried, body.task, body.to], [false, saved.carried.slice(1), saved.task, saved.to]);
});

test("SRB-18: an unavailable receiver leaves the saved handoff intact", async () => {
  const { actions, press, calls } = await openHandoff({ handoff: { ...saved, to: { kind: "plugin", plugin_id: "unavailable" } } });
  assert.ok(actions.innerHTML.includes(text("workbench.sessions.handoff.receiver-unavailable")));
  assert.ok(!actions.innerHTML.includes('data-handoff="go-parallel"'));
  press("go-parallel");
  await setImmediate();
  assert.deepEqual(calls, []);
});

test("SRB-18: a refused parallel request leaves the original choices available for a manual retry", async () => {
  const { panel, items, actions, press, next, calls } = await openHandoff({ handoff: saved });
  press("go-parallel");
  (await next("handoff/cancel")).resolve({});
  (await next("handoff/begin")).reject(Object.assign(new Error("refused"), { status: 409 }));
  (await next("control")).resolve(view("stuck", 4));
  (await next("handoff")).resolve({ tools: [], handoff: null });
  await setImmediate();
  assert.equal(calls.length, 0);
  assert.ok(panel.innerHTML.includes(saved.task));
  for (const note of saved.carried) assert.ok(items.innerHTML.includes(note));
  assert.ok(!items.innerHTML.includes('data-handoff="source:'));
  assert.ok(actions.innerHTML.includes('data-handoff="begin:parallel"'));
  press("begin:parallel");
  const retry = await next("handoff/begin");
  assert.deepEqual(retry.body.to, saved.to);
  assert.equal(retry.body.whole, false);
  assert.deepEqual(retry.body.carried, saved.carried);
});

for (const outcome of ["existing", "closed", "left"]) {
  test("SRB-18: a quick press waits for the saved handoff before preparing notes — " + outcome, async () => {
    const { existing, calls, root, press, body } = await openHandoff();
    assert.equal(calls.length, 0);
    if (outcome === "closed") press("close");
    if (outcome === "left") root.clickOn("[data-sessions-back]");
    existing.resolve({ tools: [], handoff: outcome === "existing" ? { ...saved, stage: "failed" } : null });
    await setImmediate();
    if (outcome === "existing") assert.ok(body.innerHTML.includes(saved.task));
    assert.equal(calls.length, 0);
  });
}

for (const locale of ["zh", "en", "ja"]) {
  for (const ready of [false, true]) {
    test("SRB-18: retrying the read only reads, " + locale + ", ready = " + ready, async () => {
      const { existing, calls, press, next, actions, items, words } = await openHandoff({ locale });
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

for (const lost of ["send", "settle"]) test("SRB-18: reopen under the approved request and recover a lost " + lost + " without sending twice", async () => {
  const { existing, actions, next, calls, press, words } = await openHandoff();
  existing.resolve({ tools: [], handoff: { ...saved, stage: "ready" } });
  const send = await next("/projects/alpha/api/assistant/send");
  assert.equal(send.body.request_id, saved.request_id);
  assert.equal(send.body.text, saved.task);
  assert.deepEqual(send.body.hand_to, [{ id: "plugin:writer", title: "Writer" }]);
  const result = { work: { work_id: "started" } }, receipt = "/projects/alpha/api/assistant/requests/" + saved.request_id;
  if (lost === "send") {
    send.reject(new Error("offline"));
    (await next(receipt)).resolve({ state: "unknown" });
    await setImmediate();
    assert.ok(actions.innerHTML.includes(words("workbench.sessions.control.check")));
    press("send");
    (await next(receipt)).resolve({ state: "sent", result });
  } else {
    send.resolve(result);
    (await next("handoff/settle")).reject(new Error("offline"));
    await setImmediate();
    assert.ok(actions.innerHTML.includes(words("workbench.sessions.handoff.step-taken", { to: "Writer" })));
    assert.ok(actions.innerHTML.includes(words("common.control.retry")));
    press("send");
  }
  const confirmed = await next("handoff/settle");
  assert.deepEqual(confirmed.body, { handoff_id: saved.handoff_id, request_id: saved.request_id, work_id: "started" });
  confirmed.resolve({ ...saved, stage: "taken", target: { kind: "work", id: "started" } });
  await setImmediate();
  assert.ok(actions.innerHTML.includes('data-handoff="open"'));
  assert.deepEqual(calls, []);
});

test("SRB-18: skipping preparation survives closing the column and a late model reply", async () => {
  const { existing, detail, next, calls, press, items } = await openHandoff();
  existing.resolve({ tools: [], handoff: null });
  const request = await next("handoff/prepare");
  assert.equal(request.body.session_key, saved.session_key);
  assert.deepEqual(calls, []);
  press("own");
  press("close");
  request.resolve({ task: "Unused", items: [{ text: "Unused", position: "turn:1" }] });
  detail.clickOn("[data-session-handoff]");
  (await next("control")).resolve(view("idle", 0));
  await setImmediate();
  assert.ok(!items.innerHTML.includes("Unused"));
  assert.deepEqual(calls, []);
});

const one = { ...row, tool: { entry_id: "droid", display_name: "Droid", surface: "cli" } }, two = { ...one, session_key: "two" };
const toolHits = [
  one, two,
  { ...one, session_key: "three", attribution: { state: "manual", project: beta } },
  { ...one, session_key: "four", attribution: { state: "auto", project: alpha } },
  { ...one, session_key: "five", attribution: { state: "manual", project: alpha } },
];
const noTitles = { sessions: [], total: 0, sources };
async function searchIn(view: string, locale = "zh") {
  const app = await mount("alpha", locale);
  const { root, next } = app;
  const input = root.querySelector("[data-sessions-search]")!, tool = root.querySelector("[data-sessions-tool-filter]")!;
  root.clickOn("[data-sessions-view]", { sessionsView: view });
  (await next("list")).resolve(noTitles);
  tool.value = "droid";
  root.fire("change", tool);
  (await next("list")).resolve(noTitles);
  input.value = "a phrase in the body";
  input.dispatchEvent(new Event("input"));
  const titles = await next("list");
  assert.equal(titles.body.view, view);
  titles.resolve(noTitles);
  await setImmediate();
  root.clickOn("[data-sessions-droid-run]");
  const result = await next("tool-search");
  assert.equal(result.body.query, input.value);
  const body = root.querySelector("[data-sessions-body]")!, hint = root.querySelector("[data-sessions-droid-hint]")!;
  const choose = (id: string, value: string) => {
    const select = root.add('[data-unfiled-select="' + id + '"]');
    select.value = value;
    select.dataset.unfiledSelect = id;
    root.fire("change", Object.assign(select, { closest: () => select }));
  };
  const refresh = async () => {
    (await next("scope?counts=0")).resolve(scope);
    (await next("list")).resolve(noTitles);
    await setImmediate();
  };
  return { ...app, input, body, hint, result, choose, refresh };
}

for (const [viewName, expected] of [["unfiled", ["one", "two"]], ["project", ["four", "five"]], ["all", ["one", "two", "three", "four", "five"]]] as const) {
  test("SRB-19: Droid search keeps the selected view, matching count and original skip count — " + viewName, async () => {
    const { body, hint, result, input, next } = await searchIn(viewName);
    result.resolve({ sessions: structuredClone(toolHits), skipped_count: 3 });
    await setImmediate();
    for (const hit of toolHits) {
      assert.equal(body.innerHTML.includes('data-session-key="' + hit.session_key + '"'), expected.some(key => key === hit.session_key));
    }
    assert.ok(hint.textContent.includes(text("workbench.sessions.droid-matched", { count: expected.length })));
    assert.ok(hint.textContent.includes(text("workbench.sessions.droid-skipped", { count: 3 })));
    input.value = "different phrase";
    input.dispatchEvent(new Event("input"));
    (await next("list")).resolve(noTitles);
    await setImmediate();
    assert.equal(hint.textContent, text("workbench.sessions.droid-search-hint"));
  });
}

for (const order of ["single", "overlap", "reversed"]) {
  test("SRB-15: file body matches and undo only the last without losing search order or selections — " + order, async () => {
    const both = order !== "single";
    const { body, hint, result, choose, root, next, calls, refresh } = await searchIn("unfiled");
    result.resolve({ sessions: structuredClone(toolHits), skipped_count: 0 });
    await setImmediate();
    assert.ok(body.innerHTML.includes('data-unfiled-file="two"'));
    for (const id of ["one", "two"]) choose(id, "beta");
    if (both) root.clickOn("[data-unfiled-file]", { unfiledFile: "one" });
    for (let i = 0; i < 2; i++) root.clickOn("[data-unfiled-file]", { unfiledFile: "two" });
    const first = both && await next("attribution");
    const last = await next("attribution"), manual = { state: "manual", project: beta };
    assert.deepEqual(last.body, { session_key: "two", decision: { kind: "project", project_id: "beta" } });
    if (first) {
      assert.equal(first.body.session_key, "one");
      const replyOne = () => first.resolve({ ...one, attribution: manual });
      const replyTwo = () => last.resolve({ ...two, attribution: manual });
      (order === "reversed" ? replyTwo : replyOne)();
      const earlier = await next("scope?counts=0");
      (order === "reversed" ? replyOne : replyTwo)();
      await setImmediate();
      earlier.resolve(scope);
    } else last.resolve({ ...two, attribution: manual });
    await refresh();
    const at = (key: string) => body.innerHTML.indexOf('data-session-key="' + key + '"');
    assert.equal(at("two"), -1);
    assert.equal(at("one") >= 0, !both);
    if (!both) {
      assert.ok(body.innerHTML.includes('value="beta" selected'));
      assert.equal(hint.textContent, text("workbench.sessions.droid-matched", { count: 1 }));
    }
    root.querySelector("[data-sessions-undo]")!.children[0]!.onclick!();
    const undo = await next("attribution");
    assert.deepEqual(undo.body, { session_key: "two", decision: { kind: "undo" } });
    undo.resolve(two);
    await refresh();
    assert.equal(at("one") >= 0, !both);
    assert.ok(at("two") > at("one"));
    assert.equal(hint.textContent, text("workbench.sessions.droid-matched", { count: both ? 1 : 2 }));
    assert.deepEqual(calls, []);
  });
}

test("SRB-15: a body-only match can be left unfiled from the result the person sees", async () => {
  const { body, result, root, next, calls, refresh } = await searchIn("unfiled");
  result.resolve({ sessions: structuredClone(toolHits), skipped_count: 0 });
  await setImmediate();
  assert.ok(body.innerHTML.includes('data-unfiled-keep="one"'));
  root.clickOn("[data-unfiled-keep]", { unfiledKeep: "one" });
  const keep = await next("attribution");
  assert.deepEqual(keep.body, { session_key: "one", decision: { kind: "leave_unfiled" } });
  keep.resolve({ ...one, attribution: { ...one.attribution, left: true } });
  await refresh();
  assert.ok(body.innerHTML.includes(text("workbench.sessions.unfiled-left-unfiled")));
  assert.deepEqual(calls, []);
});

test("SRB-19: a late tool result cannot undo a manual view change", async () => {
  const { body, hint, result, root, next, calls } = await searchIn("unfiled");
  root.clickOn("[data-sessions-view]", { sessionsView: "project" });
  (await next("list")).resolve(noTitles);
  result.resolve({ sessions: structuredClone(toolHits), skipped_count: 3 });
  await setImmediate();
  assert.equal(root.dataset.sessionsActive, "project");
  assert.ok(!body.innerHTML.includes("data-session-key"));
  assert.equal(hint.textContent, text("workbench.sessions.droid-search-hint"));
  assert.deepEqual(calls, []);
});

test("SRB-15: the previous assignment cannot interrupt a new body search", async () => {
  const { root, next, body, input, result, choose, calls } = await searchIn("unfiled");
  result.resolve({ sessions: structuredClone(toolHits), skipped_count: 0 });
  await setImmediate();
  choose("one", "beta");
  root.clickOn("[data-unfiled-file]", { unfiledFile: "one" });
  const assignment = await next("attribution");
  input.value = "new search";
  input.dispatchEvent(new Event("input"));
  (await next("list")).resolve(noTitles);
  root.clickOn("[data-sessions-droid-run]");
  const later = await next("tool-search");
  assignment.resolve({ ...one, attribution: { state: "manual", project: beta } });
  (await next("scope?counts=0")).resolve(scope);
  await setImmediate();
  later.resolve({ sessions: [one, two], skipped_count: 0 });
  const refresh = await next("list");
  assert.equal(refresh.body.query, input.value);
  assert.equal(refresh.body.view, "unfiled");
  refresh.resolve({ ...noTitles, unfiled_count: 1 });
  await setImmediate();
  assert.equal(root.querySelector("[data-sessions-unfiled-count]")!.textContent, "1");
  assert.ok(body.innerHTML.includes('data-session-key="two"'));
  assert.ok(!body.innerHTML.includes('data-session-key="one"'));
  assert.equal(calls.some(call => call.name === "tool-search"), false);
});

for (const locale of ["en", "ja"]) {
  test("SRB-19: reader order and counts follow only this project's Droid results, " + locale, async () => {
    const { root, detail, result, hint, next, words } = await searchIn("project", locale);
    result.resolve({ sessions: structuredClone(toolHits), skipped_count: 1 });
    await setImmediate();
    assert.ok(hint.textContent.includes(words("workbench.sessions.droid-matched", { count: 2 })));
    assert.ok(hint.textContent.includes(words("workbench.sessions.droid-skipped", { count: 1 })));
    root.clickOn("[data-session-key]", { sessionKey: "four" });
    const first = await next("history");
    assert.equal(first.body.session_key, "four");
    first.resolve({ ...history(0, 1), session: toolHits[3] });
    (await next("handoff")).resolve({ tools: [], handoff: null });
    (await next("control")).resolve({ ...view("idle", 1), session_key: "four" });
    await setImmediate();
    assert.ok(detail.innerHTML.includes("1 / 2"));
    root.clickOn("[data-detail-prev], [data-detail-next]");
    const following = await next("history");
    assert.equal(following.body.session_key, "five");
    following.resolve({ ...history(0, 1), session: toolHits[4] });
    await setImmediate();
    assert.ok(detail.innerHTML.includes("2 / 2"));
  });
}

const supported = { ...toolHits[3]!, session_key: "local", tool: { ...row.tool, entry_id: "claude-code" } };
const droid = { ...toolHits[3]!, return_target: { kind: "command", label: "droid resume source-id" } };
const qwen = { ...toolHits[4]!, tool: { entry_id: "qwen-code", display_name: "Qwen Code", surface: "cli" } };

async function mixedSources(locale: string, resume = false) {
  const app = await mount("alpha", locale, resume);
  const sessions = [droid, qwen, supported].map(item => ({ ...item, identity: { entry_id: item.tool.entry_id, location_key: "here" } }));
  const allowed = { project_ai_reads: [{ current: true, project: alpha, allowed: true, revision: 1 }],
    sources: sessions.map(item => ({ ...item.identity, allowed: true })) };
  app.root.clickOn("[data-sessions-view]", { sessionsView: "project" });
  (await app.next("list")).resolve({ sessions, total: 3, sources });
  await setImmediate();
  const organizer = async () => {
    (await app.next("scope?counts=0")).resolve(allowed);
    (await app.next(organizeConfig)).resolve({ ai_available: true });
    await setImmediate();
    return app.documentBody.firstElementChild!.firstElementChild!;
  };
  return { ...app, allowed, organizer };
}

for (const locale of ["zh", "en", "ja"]) {
  test("SRB-07: an unsupported history keeps navigation and original tool access, readable sources still retry — " + locale, async () => {
    const { root, detail, next, words, organize } = await mixedSources(locale);
    assert.equal(organize.disabled, false);
    const note = detail.add("[data-session-failure]");
    const retry = detail.add("[data-detail-retry]");
    retry.hidden = false;
    Object.assign(note.parentElement, { querySelector: detail.querySelector.bind(detail) });
    const message = words("workbench.sessions.error.history-unsupported");
    const unsupported = sessionsErrors.source_unsupported(message, { key: "workbench.sessions.error.history-unsupported" });
    for (const [index, item] of [droid, qwen, supported].entries()) {
      if (!index) root.clickOn("[data-session-key]", { sessionKey: item.session_key });
      else root.clickOn("[data-detail-prev], [data-detail-next]");
      const read = await next("history");
      assert.equal(read.body.session_key, item.session_key);
      read.reject(index < 2 ? await readRefusedResponse(Response.json({ error: message, code: unsupported.code }, { status: 503 }), "") : new Error("interrupted"));
      await setImmediate();
      assert.ok(detail.innerHTML.includes((index + 1) + " / 3"));
      assert.ok(detail.innerHTML.includes("data-detail-change-attr") && detail.innerHTML.includes("data-detail-origin"));
      if (!index) assert.ok(detail.innerHTML.includes(droid.return_target.label));
      if (index < 2) assert.equal(note.textContent, message);
      assert.equal(detail.innerHTML.includes("data-detail-retry") && !retry.hidden, index === 2);
      assert.equal(detail.innerHTML.includes("data-detail-find"), index === 2);
      assert.equal(detail.innerHTML.includes("data-session-organize"), index === 2);
      (await next("handoff")).resolve({ tools: [], handoff: null });
      (await next("control")).resolve({ ...view("idle", 1), session_key: item.session_key });
      await setImmediate();
    }
    root.clickOn("[data-detail-retry]");
    const again = await next("history");
    assert.equal(again.body.session_key, supported.session_key);
    again.resolve({ ...history(0, 1), session: supported });
    await setImmediate();
    assert.ok(detail.innerHTML.includes("Reply 1."));
  });
}

test("SRB-19: a mixed organizer lets the person select the readable session and leaves unavailable tools out", async () => {
  const { root, organizer, words, calls } = await mixedSources("zh");
  root.isConnected = true;
  root.clickOn("[data-session-organize]");
  const shell = await organizer();
  const label = words("workbench.sessions.error.history-unsupported");
  for (const key of [droid.session_key, qwen.session_key, supported.session_key]) {
    const choice = shell.innerHTML.split('data-org="' + key + '"')[1]!.split("</label>")[0]!;
    assert.equal(choice.includes(label), key !== supported.session_key);
    assert.equal(choice.split(">")[0]!.includes("disabled"), key !== supported.session_key);
  }
  assert.deepEqual(calls, []);
});

test("SRB-19: the person explicitly clears the unsupported session in a failed selection, keeping the other choice", async () => {
  const { root, organizer, allowed, next, calls } = await mixedSources("en", true);
  root.clickOn("[data-sessions-notes] [data-organize]", { organize: "resume" });
  (await next(organizeConfig)).resolve({ ai_available: true });
  (await next("/api/onboarding/context/held?project=alpha")).resolve({
    id: "held", project_id: "alpha", phase: "failed", session_keys: [droid.session_key, supported.session_key],
  });
  const shell = await organizer();
  for (const key of [droid.session_key, supported.session_key]) {
    const choice = shell.innerHTML.split('data-org="' + key + '"')[1]!.split(">")[0]!;
    assert.ok(choice.includes("checked") && !choice.includes("disabled"));
  }
  assert.ok(shell.innerHTML.split("<button").some(tag => tag.includes('data-organize="run"') && tag.includes("disabled")));
  const run = shell.add('[data-organize="run"]');
  run.dataset.organize = "run";
  run.add('[data-slot="button-label"]');
  const box = new Slot();
  box.dataset.org = droid.session_key;
  box.checked = false;
  shell.onchange!({ target: box });
  assert.ok(box.disabled && !run.disabled);
  assert.deepEqual(calls, []);
  void Reflect.apply(shell.onclick!, shell, [{ target: { closest: () => run } }]);
  (await next("scope?counts=0")).resolve(allowed);
  const open = await next("/api/onboarding/context");
  open.resolve({});
  const submit = await next("/api/onboarding/context/" + open.body.id + "/selection");
  assert.deepEqual(submit.body.session_keys, [supported.session_key]);
  assert.deepEqual(calls, []);
});

test("SRB-19: a page with no readable sessions still lets the person load later ones", async () => {
  const { root, next, organize } = await mixedSources("ja");
  for (const total of [2, 4]) {
    root.clickOn("[data-sessions-view]", { sessionsView: "project" });
    (await next("list")).resolve({ sessions: [droid, qwen], total, sources, next_cursor: total > 2 ? "more" : null });
    await setImmediate();
    assert.equal(organize.hidden, total === 2);
    if (total > 2) assert.equal(organize.disabled, false);
  }
});
