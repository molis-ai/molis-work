import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { renderSessionsStage } from "../apps/workbench/src/sessions/ui.js";
import { MiniElement, parseMiniHtml } from "./fixtures/mini-element.js";
import { browserBundle } from "./fixtures/workbench-browser-module.js";
import { readRefusedResponse } from "@molis-ai/molis-work-ui-host";
import { fakeFailureView } from "./fixtures/page-request.js";
import { EXTERNAL_SESSION_HISTORY_DEFAULT as pageSize, sessionsErrors } from "@molis-ai/molis-work-contracts/services/sessions";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

const packs = chinesePagePacks(), text = pageTextForPacks("zh", packs);
const page = browserBundle("browser/sessions/entry");
const organizeConfig = "/api/onboarding/context?project=alpha&sessions=1";

// Mount the page's template. Only the transport and native DOM operations are simulated.
class Slot extends MiniElement {
  onclick?: (event: { target: MiniElement }) => void;
  onchange?: (event: { target: MiniElement }) => void;
  get firstElementChild() { return this.children[0]; }
  get innerHTML() { return super.innerHTML; }
  set innerHTML(html: string) { this.replaceChildren(...parseMiniHtml(html, tag => new Slot(tag)).childNodes); }
  insertAdjacentHTML(where: string, html: string) {
    assert.equal(where, "afterbegin");
    this.replaceChildren(...parseMiniHtml(html, tag => new Slot(tag)).childNodes, ...this.childNodes);
  }
}

function doubleClick(parent: MiniElement, button: MiniElement) {
  button.click();
  // Deliver the click already queued before the first one hid or disabled this button.
  parent.dispatchEvent({ type: "click", target: button });
}

function reply(call: Pick<PromiseWithResolvers<unknown>, "resolve">, value: unknown) {
  call.resolve(value);
  return setImmediate();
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
  const language = locale === "zh" ? packs : [...packs, shippedPagePack("workbench", locale)];
  const body = new Slot("body"), holder = new Slot("div");
  body.dataset.projectId = projectId;
  body.innerHTML = "<dialog data-sessions-attribution-dialog></dialog><div data-toast></div>";
  holder.innerHTML = withPagePacks(locale, language, () => renderSessionsStage(projectId));
  const root = holder.querySelector("[data-work-surface=sessions]")!;
  root.replaceChildren(...root.querySelector("template")!.children);
  root.hidden = false;
  body.append(root);
  const detail = root.querySelector("[data-sessions-detail]")!, organize = root.querySelector(".sessions-head [data-session-organize]")!;
  const document = Object.assign(new EventTarget(), { documentElement: {}, body, createElement: (tag: string) => new Slot(tag), querySelector: (s: string) => body.querySelector(s) });
  const { shown: failures, view: failureView } = fakeFailureView(), visits: string[] = [];
  const calls: Array<PromiseWithResolvers<unknown> & { name: string; body: Record<string, unknown> }> = [];
  const request = (path: string, init: { body: Record<string, unknown> }) => {
    if (path === "/api/sessions/follow") return Promise.resolve({ following: false, since: null, checked_at: null, sessions: 0, skipped: 0, unfiled: 0, project_ai_read: true });
    if (path.endsWith("/api/assistant/names")) return Promise.resolve([{ id: "plugin:writer", title: "Writer", plugin: true }]);
    const pending = Promise.withResolvers<unknown>();
    calls.push({ ...pending, name: path.startsWith("/api/sessions/") ? path.slice("/api/sessions/".length) : path, body: structuredClone(init.body) });
    return pending.promise;
  };
  const words = pageTextScriptForPacks(locale, language);
  const molisShellStreams = new Map([[JSON.stringify(["molis-work-events", null, "/api/events"]), { readers: new Set(), start() {}, stop() {} }]]);
  const start = runInNewContext(words + "\n" + page + ";\nmolisWorkbenchPluginFactories.sessions", {
    document, window: Object.assign(new EventTarget(), { molisShellStreams, setTimeout: () => 0 }),
    crypto, URLSearchParams, CSS: { escape: (id: string) => id }, location: { assign: (address: string) => visits.push(address) },
    CustomEvent, Event, HTMLElement: MiniElement, HTMLButtonElement: MiniElement, HTMLInputElement: MiniElement, AbortController, AbortSignal, setTimeout, clearTimeout,
    molisWorkRequest: Object.assign(request, failureView),
  }) as (host: { root: MiniElement }) => void;
  const next = async (name: string) => {
    await setImmediate();
    const call = calls.shift();
    assert.equal(call?.name, name);
    return call!;
  };
  start({ root });
  if (projectId) (await next(`/api/onboarding/context?project=${projectId}&sessions=1`)).resolve(resume ? { resume: { id: "held" } } : {});
  (await next("scope?counts=0")).resolve(scope);
  await reply(await next("list"), {
    sessions: [row], total: 1, sources: [...sources, { state: "complete", entry_id: "claude-code", display_name: "Claude Code", session_count: 1 }],
  });
  return { root, detail, bar: () => detail.querySelector("[data-session-bar]")!.textContent, next, failures, calls, visits, organize, documentBody: body, words: pageTextForPacks(locale, language) };
}

async function running(first = 0, last = 0) {
  const app = await mount();
  app.root.querySelector('[data-session-key="one"]')!.click();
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
    await reply(await next("history"), history(0, 2));
    assert.ok(detail.textContent.includes("Reply 2."));
    if (outcome === "older page") earlier.resolve(history(0, 1));
    else earlier.reject(new Error("old transport"));
    await setImmediate();
    assert.ok(detail.textContent.includes("Reply 2."));
    assert.equal(detail.textContent.split("Reply 1.").length, 2);
    assert.deepEqual(failures, []);
  });
}

test("SRB-04: opening the handoff column cannot undo a later completion from the live read", async () => {
  const { detail, bar, poll, next, calls } = await running();
  detail.querySelector("[data-session-handoff]")!.click();
  const refresh = await next("control");
  (await next("handoff/prepare")).resolve({ task: "", items: [] });
  poll.resolve(view("idle", 3, "receipt"));
  await reply(await next("history"), history(0, 2));
  assert.ok(bar().includes(text("workbench.sessions.control.idle")));
  await reply(refresh, view("running", 2, "receipt"));
  assert.ok(bar().includes(text("workbench.sessions.control.idle")));
  assert.deepEqual(calls, []);
});

async function readEarlierDuringRefresh(start: number) {
  const { root, detail, poll, next } = await running(pageSize, pageSize * 2 - 1);
  root.querySelector("[data-detail-load-earlier]")!.click();
  const pending = await next("history");
  assert.deepEqual(pending.body.from, { before: "turn:" + pageSize });
  poll.resolve(view("idle", 2));
  await reply(await next("history"), history(start, start + pageSize - 1));
  await reply(pending, history(0, pageSize - 1));
  return { root, detail, next };
}

test("SRB-08: an earlier-page response cannot fill a gap after a whole new page arrives", async () => {
  const { root, detail, next } = await readEarlierDuringRefresh(2 * pageSize);
  assert.ok(!detail.textContent.includes("Reply 0."));
  root.querySelector("[data-detail-load-earlier]")!.click();
  const middle = await next("history");
  assert.deepEqual(middle.body.from, { before: "turn:" + pageSize * 2 });
  await reply(middle, history(pageSize, pageSize * 2 - 1));
  assert.ok(detail.textContent.includes("Reply " + pageSize + "."));
  assert.ok(detail.textContent.includes("Reply " + pageSize * 2 + "."));
});

test("SRB-04: a fresh read after a Host restart accepts the reset revision and keeps the transcript", async () => {
  const { detail, bar, next, poll } = await running();
  poll.resolve(view("running", 3));
  const waiting = await next("control");
  detail.querySelector("[data-session-handoff]")!.click();
  (await next("control")).resolve(view("idle", 0));
  (await next("handoff/prepare")).resolve({ task: "", items: [] });
  (await next("history")).resolve(history(0, 2));
  waiting.reject(new Error("former host"));
  await setImmediate();
  assert.ok(bar().includes(text("workbench.sessions.control.idle")));
  assert.ok(detail.textContent.includes("Reply 2."));
});

test("SRB-08: reading back and receiving an overlapping page keeps every entry in order", async () => {
  const { detail } = await readEarlierDuringRefresh(pageSize + 1);
  const entries = detail.querySelectorAll(".mw-transcript__log .mw-turn__text");
  assert.deepEqual(entries.map(line => line.textContent), Array.from({ length: pageSize * 2 + 1 }, (_, i) => "Reply " + i + "."));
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
  const sent = async () => {
    const send = await app.next("/projects/alpha/api/assistant/send");
    assert.equal(send.body.request_id, saved.request_id);
    assert.equal(send.body.text, saved.task);
    assert.deepEqual(send.body.session_handoff, { handoff_id: saved.handoff_id, title: app.words("workbench.sessions.handoff.material", { tool: row.tool.display_name }) });
    assert.deepEqual(send.body.hand_to, [{ id: "plugin:writer", title: "Writer" }]);
    return send;
  };
  const body = () => panel.querySelector("[data-handoff-body]")!.textContent;
  const items = () => panel.querySelector('[data-handoff-slot="items"]')!;
  const actions = () => panel.querySelector('[data-handoff-slot="end"]')!;
  const press = (action: string, twice = false) => {
    const button = panel.querySelector(`[data-handoff="${action}"]`);
    assert.ok(button && !button.disabled, action);
    if (twice) doubleClick(panel, button); else button.click();
  };
  app.root.querySelector('[data-session-key="one"]')!.click();
  (await app.next("history")).resolve(history(0, 2));
  const existing = await app.next("handoff"), status = handoff ? view("stuck", 4) : view("idle", 0);
  if (handoff) existing.resolve({ tools: [], handoff });
  (await app.next("control")).resolve(status);
  if (handoff) assert.equal((await app.next("control")).body.after_revision, 4);
  else await setImmediate();
  app.detail.querySelector("[data-session-handoff]")!.click();
  await reply(await app.next("control"), status);
  return { ...app, press, actions, panel, body, items, existing, sent };
}

for (const original of [saved, { ...saved, whole: true, carried: [] }]) {
  test("SRB-18: a reopened request keeps exactly the selected material when switching to parallel, whole = " + original.whole, async () => {
    const { press, body, next, calls, sent } = await openHandoff({ handoff: original });
    assert.ok(body().includes(text("workbench.sessions.handoff.count", { count: original.whole ? 1 : 2 })));
    press("go-parallel", true);
    const retry = await next("handoff/retry");
    assert.deepEqual(retry.body, { handoff_id: original.handoff_id, parallel_in: original.project_id });
    retry.resolve({ ...original, original: "parallel", stage: "ready" });
    await sent();
    assert.deepEqual(calls, []);
  });
}

for (const locale of ["zh", "en", "ja"]) for (const stage of ["stopping", "failed"]) {
  test("SRB-18: returning from another project only navigates, without cancelling or submitting (" + locale + ", " + stage + ")", async () => {
    const { actions, press, calls, visits, words } = await openHandoff({ project: "beta", locale, handoff: { ...saved, stage } });
    for (const name of ["go-parallel", "retry", "again"]) assert.ok(!actions().querySelector(`[data-handoff="${name}"]`));
    assert.ok(actions().textContent.includes(words("workbench.sessions.handoff.return-project")));
    press("return-project");
    await setImmediate();
    assert.deepEqual(calls, []);
    assert.deepEqual(visits, ["/projects/alpha/?openPlugin=sessions&openItem=one&openAt=handoff%3Ahandoff1"]);
  });
}

for (const action of ["go-parallel", "retry"]) for (const again of [false, true]) {
  test("SRB-18: leaving the session retires a late " + action + ", reopened = " + again, async () => {
    const retry = action === "retry";
    const { root, press, next, calls } = await openHandoff({ handoff: retry ? { ...saved, stage: "failed" } : saved });
    press(action);
    const pending = await next("handoff/retry");
    assert.deepEqual(pending.body, retry ? { handoff_id: saved.handoff_id } : { handoff_id: saved.handoff_id, parallel_in: saved.project_id });
    root.querySelector("[data-sessions-back]")!.click();
    const key = again ? row.session_key : "different";
    root.dispatchEvent({ type: "molis-work:select-item", detail: { itemId: key } });
    (await next("history")).resolve({ ...history(0, 2), session: { ...row, session_key: key } });
    (await next("handoff")).resolve({ tools: [], handoff: null });
    (await next("control")).resolve({ ...view("idle", 1), session_key: key });
    await reply(pending, { ...saved, original: retry ? saved.original : "parallel", stage: "ready" });
    assert.deepEqual(calls, []);
  });
}

test("SRB-18: changing a reopened failed handoff preserves the original selection", async () => {
  const { press, items, next, actions } = await openHandoff({ handoff: { ...saved, stage: "failed" } });
  assert.ok(actions().querySelector('[data-handoff="again"]'));
  press("again");
  const cancel = await next("handoff/cancel");
  assert.deepEqual(cancel.body, { handoff_id: saved.handoff_id });
  await reply(cancel, {});
  for (const note of saved.carried) assert.ok(items().textContent.includes(note));
  assert.ok(!items().querySelectorAll("[data-handoff]").some(button => button.dataset.handoff!.startsWith("source:")));
  press("item:0");
  press("begin:parallel");
  const { body } = await next("handoff/begin");
  assert.ok(typeof body.handoff_id === "string" && body.handoff_id && body.handoff_id !== saved.handoff_id);
  assert.equal(body.original, "parallel");
  for (const field of ["project_id", "session_key", "task", "to", "whole"] as const) assert.deepEqual(body[field], saved[field], field);
  assert.deepEqual(body.carried, saved.carried.slice(1));
});

test("SRB-18: an unavailable receiver leaves the saved handoff intact", async () => {
  const { actions, panel, calls } = await openHandoff({ handoff: { ...saved, to: { kind: "plugin", plugin_id: "unavailable" } } });
  assert.ok(actions().textContent.includes(text("workbench.sessions.handoff.receiver-unavailable")));
  assert.ok(!actions().querySelector('[data-handoff="go-parallel"]'));
  const stale = new MiniElement("button");
  stale.dataset.handoff = "go-parallel";
  panel.dispatchEvent({ type: "click", target: stale });
  await setImmediate();
  assert.deepEqual(calls, []);
});

test("SRB-18: a refused parallel request leaves the original choices available for a manual retry", async () => {
  const { body, press, next, calls, sent } = await openHandoff({ handoff: saved });
  press("go-parallel");
  const first = await next("handoff/retry");
  first.reject(Object.assign(new Error("refused"), { status: 409 }));
  (await next("control")).resolve(view("stuck", 4));
  await reply(await next("handoff"), { tools: [], handoff: saved });
  assert.deepEqual(calls, []);
  assert.ok(body().includes(saved.task));
  press("go-parallel");
  const retry = await next("handoff/retry");
  assert.deepEqual(retry.body, first.body);
  retry.resolve({ ...saved, original: "parallel", stage: "ready" });
  await sent();
  assert.deepEqual(calls, []);
});

for (const outcome of ["existing", "closed", "left"]) {
  test("SRB-18: a quick press waits for the saved handoff before preparing notes — " + outcome, async () => {
    const { existing, calls, root, press, body } = await openHandoff();
    assert.deepEqual(calls, []);
    if (outcome === "closed") press("close");
    if (outcome === "left") root.querySelector("[data-sessions-back]")!.click();
    await reply(existing, { tools: [], handoff: outcome === "existing" ? { ...saved, stage: "failed" } : null });
    if (outcome === "existing") assert.ok(body().includes(saved.task));
    assert.deepEqual(calls, []);
  });
}

for (const locale of ["zh", "en", "ja"]) {
  for (const ready of [false, true]) {
    test("SRB-18: retrying the read only reads, " + locale + ", ready = " + ready, async () => {
      const { existing, calls, press, next, panel, actions, items, words, sent } = await openHandoff({ locale });
      existing.reject(new Error("offline"));
      await setImmediate();
      assert.ok(panel.textContent.includes(words("workbench.sessions.handoff.unread")));
      assert.equal(panel.querySelector('[data-handoff="load"]')?.textContent, words("workbench.sessions.handoff.read-again"));
      press("load", true);
      await reply(await next("handoff"), { tools: [], handoff: ready ? { ...saved, stage: "ready" } : null });
      assert.deepEqual(calls, []);
      if (ready) {
        assert.ok(actions().textContent.includes(words("workbench.sessions.handoff.continue")));
        press("send");
        await sent();
      } else {
        assert.ok(items().textContent.includes(words("workbench.sessions.handoff.prepare")));
        press("prepare", true);
        (await next("handoff/prepare")).resolve({ items: [], task: "Draft" });
      }
      assert.deepEqual(calls, []);
    });
  }
}

for (const lost of ["send", "settle"]) test("SRB-18: reopen under the approved request and recover a lost " + lost + " without sending twice", async () => {
  const { existing, actions, next, calls, press, words, sent } = await openHandoff();
  existing.resolve({ tools: [], handoff: { ...saved, stage: "ready" } });
  const send = await sent();
  const result = { work: { work_id: "started" } }, receipt = "/projects/alpha/api/assistant/requests/" + saved.request_id;
  if (lost === "send") {
    send.reject(new Error("offline"));
    await reply(await next(receipt), { state: "unknown" });
    assert.ok(actions().textContent.includes(words("workbench.sessions.control.check")));
    press("send");
    (await next(receipt)).resolve({ state: "sent", result });
  } else {
    send.resolve(result);
    (await next("handoff/settle")).reject(new Error("offline"));
    await setImmediate();
    assert.ok(actions().textContent.includes(words("workbench.sessions.handoff.step-taken", { to: "Writer" })));
    assert.ok(actions().textContent.includes(words("common.control.retry")));
    press("send");
  }
  const confirmed = await next("handoff/settle");
  assert.deepEqual(confirmed.body, { handoff_id: saved.handoff_id, request_id: saved.request_id, work_id: "started" });
  await reply(confirmed, { ...saved, stage: "taken", target: { kind: "work", id: "started" } });
  assert.ok(actions().querySelector('[data-handoff="open"]'));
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
  detail.querySelector("[data-session-handoff]")!.click();
  await reply(await next("control"), view("idle", 0));
  assert.ok(!items().textContent.includes("Unused"));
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
  root.querySelector(`[data-sessions-view="${view}"]`)!.click();
  (await next("list")).resolve(noTitles);
  tool.value = "droid";
  tool.dispatchEvent({ type: "change" });
  (await next("list")).resolve(noTitles);
  input.value = "a phrase in the body";
  input.dispatchEvent({ type: "input" });
  const titles = await next("list");
  assert.equal(titles.body.view, view);
  await reply(titles, noTitles);
  root.querySelector("[data-sessions-droid-run]")!.click();
  const result = await next("tool-search");
  assert.equal(result.body.query, input.value);
  const body = root.querySelector("[data-sessions-body]")!, hint = root.querySelector("[data-sessions-droid-hint]")!;
  const choose = (id: string, value: string) => {
    const select = root.querySelector(`[data-unfiled-select="${id}"]`)!;
    select.value = value;
    select.dispatchEvent({ type: "change" });
  };
  const refresh = async () => {
    (await next("scope?counts=0")).resolve(scope);
    (await next(organizeConfig)).resolve({});
    await reply(await next("list"), noTitles);
  };
  return { ...app, input, body, hint, result, choose, refresh };
}

const sessionKeys = (body: MiniElement) => body.querySelectorAll("[data-session-key]").map(hit => hit.dataset.sessionKey);
const matches = { unfiled: ["one", "two"], project: ["four", "five"], all: ["one", "two", "three", "four", "five"] };
async function bodyMatches(view: keyof typeof matches, skipped = 0, locale = "zh") {
  const app = await searchIn(view, locale), { body, hint, words } = app;
  await reply(app.result, { sessions: structuredClone(toolHits), skipped_count: skipped });
  assert.deepEqual(sessionKeys(body), matches[view]);
  assert.ok(hint.textContent.includes(words("workbench.sessions.droid-matched", { count: matches[view].length })));
  if (skipped) assert.ok(hint.textContent.includes(words("workbench.sessions.droid-skipped", { count: skipped })));
  return app;
}

for (const viewName of ["unfiled", "project", "all"] as const) {
  test("SRB-19: Droid search keeps the selected view, matching count and original skip count — " + viewName, async () => {
    const { hint, input, next } = await bodyMatches(viewName, 3);
    input.value = "different phrase";
    input.dispatchEvent({ type: "input" });
    await reply(await next("list"), noTitles);
    assert.equal(hint.textContent, text("workbench.sessions.droid-search-hint"));
  });
}

for (const order of ["single", "overlap", "reversed"]) {
  test("SRB-15: file body matches and undo only the last without losing search order or selections — " + order, async () => {
    const both = order !== "single";
    const { body, hint, choose, root, next, calls, refresh } = await bodyMatches("unfiled");
    assert.ok(body.querySelector('[data-unfiled-file="two"]'));
    for (const id of ["one", "two"]) choose(id, "beta");
    if (both) root.querySelector('[data-unfiled-file="one"]')!.click();
    doubleClick(root, root.querySelector('[data-unfiled-file="two"]')!);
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
    assert.deepEqual(sessionKeys(body), both ? [] : ["one"]);
    if (!both) {
      assert.ok(body.querySelector('[data-unfiled-select="one"] option[value="beta"][selected]'));
      assert.equal(hint.textContent, text("workbench.sessions.droid-matched", { count: 1 }));
    }
    const undoButton = root.querySelector("[data-sessions-undo] button") as Slot;
    undoButton.onclick!({ target: undoButton });
    const undo = await next("attribution");
    assert.deepEqual(undo.body, { session_key: "two", decision: { kind: "undo" } });
    undo.resolve(two);
    await refresh();
    assert.deepEqual(sessionKeys(body), both ? ["two"] : ["one", "two"]);
    assert.equal(hint.textContent, text("workbench.sessions.droid-matched", { count: both ? 1 : 2 }));
    assert.deepEqual(calls, []);
  });
}

test("SRB-15: a body-only match can be left unfiled from the result the person sees", async () => {
  const { body, next, calls, refresh } = await bodyMatches("unfiled");
  body.querySelector('[data-unfiled-keep="one"]')!.click();
  const keep = await next("attribution");
  assert.deepEqual(keep.body, { session_key: "one", decision: { kind: "leave_unfiled" } });
  keep.resolve({ ...one, attribution: { ...one.attribution, left: true } });
  await refresh();
  assert.ok(body.textContent.includes(text("workbench.sessions.unfiled-left-unfiled")));
  assert.deepEqual(calls, []);
});

test("SRB-19: a late tool result cannot undo a manual view change", async () => {
  const { body, hint, result, root, next, calls } = await searchIn("unfiled");
  root.querySelector('[data-sessions-view="project"]')!.click();
  (await next("list")).resolve(noTitles);
  await reply(result, { sessions: structuredClone(toolHits), skipped_count: 3 });
  assert.equal(root.dataset.sessionsActive, "project");
  assert.deepEqual(sessionKeys(body), []);
  assert.equal(hint.textContent, text("workbench.sessions.droid-search-hint"));
  assert.deepEqual(calls, []);
});

test("SRB-15: the previous assignment cannot interrupt a new body search", async () => {
  const { root, next, body, input, choose, calls } = await bodyMatches("unfiled");
  choose("one", "beta");
  root.querySelector('[data-unfiled-file="one"]')!.click();
  const assignment = await next("attribution");
  input.value = "new search";
  input.dispatchEvent({ type: "input" });
  (await next("list")).resolve(noTitles);
  root.querySelector("[data-sessions-droid-run]")!.click();
  const later = await next("tool-search");
  assignment.resolve({ ...one, attribution: { state: "manual", project: beta } });
  (await next("scope?counts=0")).resolve(scope);
  await reply(await next(organizeConfig), {});
  later.resolve({ sessions: [one, two], skipped_count: 0 });
  const refresh = await next("list");
  assert.equal(refresh.body.query, input.value);
  assert.equal(refresh.body.view, "unfiled");
  await reply(refresh, { ...noTitles, unfiled_count: 1 });
  assert.equal(root.querySelector("[data-sessions-unfiled-count]")!.textContent, "1");
  assert.deepEqual(sessionKeys(body), ["two"]);
  assert.equal(calls.some(call => call.name === "tool-search"), false);
});

for (const locale of ["en", "ja"]) {
  test("SRB-19: reader order and counts follow only this project's Droid results, " + locale, async () => {
    const { root, detail, next } = await bodyMatches("project", 1, locale);
    for (const [index, key] of matches.project.entries()) {
      root.querySelector(index ? "[data-detail-next]" : '[data-session-key="four"]')!.click();
      const read = await next("history");
      assert.equal(read.body.session_key, key);
      read.resolve({ ...history(0, 1), session: toolHits[3 + index] });
      if (!index) {
        (await next("handoff")).resolve({ tools: [], handoff: null });
        (await next("control")).resolve({ ...view("idle", 1), session_key: key });
      }
      await setImmediate();
      assert.ok(detail.textContent.includes((index + 1) + " / 2"));
    }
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
  app.root.querySelector('[data-sessions-view="project"]')!.click();
  await reply(await app.next("list"), { sessions, total: 3, sources });
  const organizer = async () => {
    (await app.next("scope?counts=0")).resolve(allowed);
    await reply(await app.next(organizeConfig), { ai_available: true });
    return app.documentBody.querySelector(".sessions-organizer .mw-dialog__shell") as Slot;
  };
  return { ...app, allowed, organizer };
}

for (const locale of ["zh", "en", "ja"]) {
  test("SRB-07: an unsupported history keeps navigation and original tool access, readable sources still retry — " + locale, async () => {
    const { root, detail, next, words, organize } = await mixedSources(locale);
    assert.equal(organize.disabled, false);
    const message = words("workbench.sessions.error.history-unsupported");
    const unsupported = sessionsErrors.source_unsupported(message, { key: "workbench.sessions.error.history-unsupported" });
    for (const [index, item] of [droid, qwen, supported].entries()) {
      if (!index) root.querySelector(`[data-session-key="${item.session_key}"]`)!.click();
      else root.querySelector("[data-detail-next]")!.click();
      const read = await next("history");
      assert.equal(read.body.session_key, item.session_key);
      read.reject(item === droid ? await readRefusedResponse(Response.json({ error: message, code: unsupported.code }, { status: 503 }), "") : new Error("interrupted"));
      await setImmediate();
      assert.ok(detail.textContent.includes((index + 1) + " / 3"));
      assert.ok(detail.querySelector("[data-detail-change-attr]") && detail.querySelector("[data-detail-origin]"));
      if (!index) assert.ok(detail.textContent.includes(droid.return_target.label));
      if (item === droid) assert.equal(detail.querySelector("[data-session-failure]")!.textContent, message);
      assert.equal(!!detail.querySelector("[data-detail-retry]:not([hidden])"), item !== droid);
      for (const key of ["data-detail-find", "data-session-organize"]) assert.equal(!!detail.querySelector("[" + key + "]"), item !== droid);
      (await next("handoff")).resolve({ tools: [], handoff: null });
      await reply(await next("control"), { ...view("idle", 1), session_key: item.session_key });
    }
    root.querySelector("[data-detail-retry]")!.click();
    const again = await next("history");
    assert.equal(again.body.session_key, supported.session_key);
    await reply(again, { ...history(0, 1), session: supported });
    assert.ok(detail.textContent.includes("Reply 1."));
  });
}

test("SRB-19: a mixed organizer lets the person select the readable session and leaves unavailable tools out", async () => {
  const { root, organizer, words, calls } = await mixedSources("zh");
  root.querySelector("[data-session-organize]")!.click();
  const shell = await organizer();
  const label = words("workbench.sessions.error.history-unsupported");
  for (const key of [droid.session_key, qwen.session_key, supported.session_key]) {
    const choice = shell.querySelector(`[data-org="${key}"]`)!;
    assert.equal(choice.closest("label")!.textContent.includes(label), key === droid.session_key);
    assert.equal(choice.disabled, key === droid.session_key);
  }
  assert.deepEqual(calls, []);
});

test("SRB-19: the person explicitly clears the unsupported session in a failed selection, keeping the other choice", async () => {
  const { root, organizer, allowed, next, calls } = await mixedSources("en", true);
  root.querySelector('[data-sessions-notes] [data-organize="resume"]')!.click();
  (await next(organizeConfig)).resolve({ ai_available: true });
  (await next("/api/onboarding/context/held?project=alpha")).resolve({
    id: "held", project_id: "alpha", phase: "failed", session_keys: [droid.session_key, supported.session_key],
  });
  const shell = await organizer();
  for (const key of [droid.session_key, supported.session_key]) {
    const choice = shell.querySelector(`[data-org="${key}"]`)!;
    assert.ok(choice.checked && !choice.disabled);
  }
  const run = shell.querySelector('[data-organize="run"]')!;
  assert.ok(run.disabled);
  const box = shell.querySelector(`[data-org="${droid.session_key}"]`)!;
  box.checked = false;
  shell.onchange!({ target: box });
  assert.ok(box.disabled && !run.disabled);
  assert.deepEqual(calls, []);
  void shell.onclick!({ target: run });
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
    root.querySelector('[data-sessions-view="project"]')!.click();
    await reply(await next("list"), { sessions: [droid, toolHits[4]!], total, sources, next_cursor: total > 2 ? "more" : null });
    assert.equal(organize.hidden, total === 2);
    if (total > 2) assert.equal(organize.disabled, false);
  }
});
