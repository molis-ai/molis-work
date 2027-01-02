import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { UI_ITEM_TITLE_LIMIT, type UiConfirmOptions } from "@molis-ai/molis-work-contracts/platform/ui";
import { t, installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { scheduleActions, SCHEDULE_PLUGIN_ID } from "@molis-ai/molis-work-plugin-schedule";
import { createUiFailureView } from "@molis-ai/molis-work-ui-host";
import { FEED_PLUGIN_ID } from "../plugins/native/feed/src/constants.js";
import { MiniElement } from "./fixtures/mini-element.js";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { itemTabs } from "./fixtures/plugin-item-tabs.js";
import { holdPageRequest } from "./fixtures/page-request.js";
import { scheduleBench } from "./fixtures/schedule-bench.js";

const atLimit = "🧭".repeat(UI_ITEM_TITLE_LIMIT / 2), over = atLimit + "末";
const sourceLimit = "📑".repeat(UI_ITEM_TITLE_LIMIT / 2);
const titles = ["Weekly", atLimit, over];

function pageGlobals(ctx: TestContext, plugin: string, globals: Record<string, unknown>) {
  const installed = { t, ...globals };
  const previous = Object.keys(installed).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  ctx.after(installTextForTest({ locale: "zh", packs: chinesePagePacks(plugin) }));
  ctx.after(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  Object.assign(globalThis, installed);
}

async function schedule(ctx: TestContext, host: object = {}) {
  class Box extends EventTarget {
    dataset = {};
    readonly content = new MiniElement("div");
    get innerHTML() { return this.content.innerHTML; }
    set innerHTML(html: string) {
      this.content.innerHTML = html;
      for (const field of this.content.querySelectorAll("textarea")) field.value = field.textContent.replace(/^\n/u, "");
    }
    field(name: string) { return this.content.querySelector(`[name="${name}"]`); }
    querySelector(selector: string): Box | MiniElement | null {
      if (selector === "form") {
        const form = this.content.querySelector("form");
        return form && Object.assign(form, { elements: { namedItem: (name: string) => this.field(name) } });
      }
      return selector === "[data-schedule-error]" ? error : parts.get(selector) ?? null;
    }
    querySelectorAll() { return []; }
    inert = false;
    open = false;
    showModal() { this.open = true; }
    close() { this.open = false; }
    fill(fields: Record<string, string>) {
      for (const [name, value] of Object.entries(fields)) this.field(name)!.value = value;
    }
    async submit(fields: Record<string, string>) {
      this.fill(fields);
      if (!("sentence" in fields)) return page.click({ scheduleAct: "save" });
      this.dispatchEvent(new Event("submit", { cancelable: true }));
      await setImmediate();
    }
    setAttribute() {}
    closest() { return null; }
    remove() {}
    append() {}
    async click(dataset: Record<string, string>) {
      this.dispatchEvent(Object.defineProperty(new Event("click"), "target", { value: { closest: () => ({ dataset, matches: () => false, closest: () => null }) } }));
      await setImmediate();
    }
  }
  const root = new Box(), panel = new Box();
  const parts = new Map(["page", "main", "head", "list", "slot"].map(name => ["[data-schedule-" + name + "]", new Box()]));
  for (const selector of ["dialog", "h2", ".sch-model"]) parts.set(selector, new Box());
  parts.set(".sch-panel", panel);
  const page = parts.get("[data-schedule-page]")!, list = parts.get("[data-schedule-list]")!;
  const packs = chinesePagePacks("schedule"), error = new MiniElement("p");
  const failures = createUiFailureView({
    createElement: tag => new MiniElement(tag), copy: async () => {}, readText: pageTextForPacks("zh", packs),
    setTimeout, clearTimeout: id => clearTimeout(id as ReturnType<typeof setTimeout>),
  });
  failures.install({ documentElement: error, addEventListener: (name, run) => error.addEventListener(name, event => run({ target: event.target })) });
  ctx.after(installTextForTest({ locale: "zh", packs }));
  // Use the bench clock for both time validation and the local day shown by the form.
  const clock = new Proxy(Date, { construct: (date, args) => Reflect.construct(date, args.length ? args : [Date.now()]) });
  const scheduleClient = runInNewContext(pageTextScriptForPacks("zh", packs) + "\n" + pageClientScript("schedule"), {
    HTMLElement: Box, HTMLInputElement: Box, CSS: { escape: (value: string) => value }, Date: clock, molisWorkRequest: failures, window: {}, document: Object.assign(new EventTarget(), { documentElement: {} }), crypto, AbortController, setTimeout, clearTimeout, queueMicrotask,
  }) as (host: object) => void;
  const bridge = itemTabs(SCHEDULE_PLUGIN_ID), now = new clock().toISOString();
  const sources = ["Announcements", sourceLimit, "来源" + sourceLimit].map((title, index) => ({
    id: "s" + index, title, source: { provider_id: FEED_PLUGIN_ID }, origin: { title: "Sources" }, when: { every_minutes: 30 }, next_at: null,
    state: "off", open: { kind: "item", surface: FEED_PLUGIN_ID, id: "feed" + index, title, label: "Sources" },
  }));
  const items = titles.map((title, index) => ({ id: "t" + index, title, instructions: "Write a brief", state: "paused", runs: [], run_at: now, updated_at: now }));
  scheduleClient({
    root, ...bridge, scope: { signal: new AbortController().signal, own() {} }, onRefresh() {},
    pluginId: SCHEDULE_PLUGIN_ID, view: { initial: { data: { items, model_ready: true } } },
    async invokeAction(ref: { capability_id: string }, input: { id: string }) {
      return ref.capability_id === "schedule.others.read" ? { items: sources, issues: [] } : { item: items.find(item => item.id === input.id) };
    },
    ...host,
  });
  await setImmediate();
  return { ...bridge, page, list, panel, detail: parts.get("[data-schedule-slot]")!, sources, items, error };
}

test("Schedule opens the exact source beside the list even when its tab label does not fit", async ctx => {
  const { sources, list, detail, page, opened } = await schedule(ctx);
  for (const source of sources) {
    assert.ok(list.innerHTML.includes(source.title));
    await page.click({ scheduleRow: FEED_PLUGIN_ID + ":" + source.id });
    assert.ok(detail.innerHTML.includes('data-schedule-act="there"'));
    await page.click({ scheduleAct: "there" });
  }
  assert.deepEqual(opened, [[FEED_PLUGIN_ID, "feed0", "Announcements"], [FEED_PLUGIN_ID, "feed1", sourceLimit], [FEED_PLUGIN_ID, "feed2", undefined]]);
});

test("Schedule reports the current task to its tab after switching to a long title and back", async ctx => {
  const { items, list, page, selected } = await schedule(ctx);
  for (const task of [...items, items[0]!]) {
    await page.click({ scheduleRow: task.id });
    assert.ok(list.innerHTML.includes(task.title));
    assert.deepEqual(selected.at(-1), [task.id, task.title === over ? t.text("schedule.search.task-kind") : task.title]);
  }
});

const once = { date: "2027-05-01", time: "09:00" }, instructions = "整理每周进展", sentence = "明年五月一日九点整理每周进展";

async function taskPage(ctx: TestContext, bench: Awaited<ReturnType<typeof scheduleBench>>,
  request: (ref: { capability_id: string }, input: { request_id: string; title: string }) => Promise<unknown>, host: object = {}) {
  const readData = async () => ({ data: await bench.list() });
  return schedule(ctx, {
    view: { initial: await readData(), readData },
    actionAvailability: async () => ({ available: false }), readRefusal: () => "", showToast() {},
    async invokeAction(ref: { capability_id: string }, input: { request_id: string; title: string }) {
      if (ref.capability_id === "schedule.others.read") return { items: [], issues: [] };
      if (ref.capability_id === "schedule.sentence.read") return { title: "周报", instructions, once, repeat: null, unclear: null };
      return request(ref, input);
    },
    ...host,
  });
}

for (const confirm of [false, true]) test(`Schedule manual edit waits for availability while the person ${confirm ? "confirms" : "keeps typing"}`, async ctx => {
  const bench = await scheduleBench(ctx), available = holdPageRequest(ctx), receipt = holdPageRequest(ctx);
  const { page, panel, selected } = await taskPage(ctx, bench, async (ref, input) => {
    const result = await bench.call(ref, input);
    if (ref.capability_id === "schedule.tasks.create") await receipt.wait();
    return result;
  }, { async actionAvailability() { await available.wait(); return { available: false }; } });
  await page.click({ scheduleAct: "new" });
  await panel.submit({ sentence });
  await page.click({ scheduleAct: "by-hand" });
  assert.ok(available.waiting());
  const more = sentence + "，保留原文和链接";
  if (confirm) await page.click({ scheduleAct: "yes" });
  else panel.fill({ sentence: more });
  available.release();
  await setImmediate();
  if (!confirm) {
    assert.ok(panel.innerHTML.includes("data-schedule-form") && panel.innerHTML.includes(more));
    assert.ok(!panel.innerHTML.includes("周报"));
    assert.equal((await bench.list()).items.length, 0);
    return;
  }
  assert.ok(receipt.waiting());
  assert.ok(panel.inert);
  assert.ok(!panel.innerHTML.includes("data-schedule-form"));
  receipt.release();
  await setImmediate();
  const { items } = await bench.list();
  assert.equal(items.length, 1);
  assert.deepEqual(selected.at(-1), [items[0]!.id, "周报"]);
});

for (const from of ["form", "sentence"]) test(`Schedule returns to the original task after a lost reply and a refused rename (${from})`, async ctx => {
  const bench = await scheduleBench(ctx), keys: string[] = [], notices: [string, boolean][] = [], updates: string[] = [];
  bench.world.modelReady = from === "sentence";
  const { page, panel, selected } = await taskPage(ctx, bench, async (ref, input) => {
    if (ref.capability_id === "schedule.tasks.created") {
      keys.push(input.request_id);
      return bench.call(ref, input);
    }
    if (ref.capability_id === "schedule.tasks.update") {
      updates.push(input.title);
      throw new Error("Rename refused");
    }
    if (ref.capability_id !== "schedule.tasks.create") return bench.call(ref, input);
    keys.push(input.request_id);
    const answer = await bench.call(ref, input);
    if (keys.length === 1) throw new Error("Reply lost");
    return answer;
  }, { showToast: (message: string, options?: { undo?: unknown }) => notices.push([message, !!options?.undo]) });
  const submit = (title: string) => panel.submit({ title, instructions, ...once });
  const create = async () => {
    await page.click({ scheduleAct: "new" });
    if (from === "sentence") {
      await panel.submit({ sentence });
      await page.click({ scheduleAct: "yes" });
    } else {
      await page.click({ scheduleMode: "once" });
      await submit("周报");
    }
  };
  await create();
  const [first] = (await bench.list()).items;
  assert.equal(first?.title, "周报");
  if (from === "sentence") await page.click({ scheduleAct: "by-hand" });
  await submit("月报");
  assert.deepEqual(keys, [keys[0], keys[0]], "check the first creation before applying a change");
  assert.ok(panel.innerHTML.includes("月报"));
  await submit("月报"); // explicitly confirm the change
  assert.ok(panel.innerHTML.includes("月报") && !panel.inert);
  assert.deepEqual(updates, ["月报"]);
  await submit("周报");
  assert.deepEqual((await bench.list()).items.map(item => item.id), [first.id]);
  assert.deepEqual(selected.at(-1), [first.id, "周报"]);
  assert.equal(keys.length, 2, "the rename and the change back must not create another task");
  assert.deepEqual(notices, [], "no new creation undo for the recovered task");
  await page.click({ scheduleAct: "close" });
  await create();
  assert.equal(keys.length, 3);
  assert.notEqual(keys[2], keys[0]);
  assert.deepEqual(notices, [[t.text("schedule.new.done"), true]]);
  assert.deepEqual([bench.entries().length, bench.works.size], [2, 0]);
});

async function interruptedEdit(ctx: TestContext, bench: Awaited<ReturnType<typeof scheduleBench>>, id: string, host: object = {}) {
  const updates: unknown[] = [];
  let offline = false;
  const view = await taskPage(ctx, bench, async (ref, input) => {
    if (offline) {
      offline = false;
      throw Object.assign(new Error("Offline"), { recovery: "retry" });
    }
    const result = await bench.call(ref, input);
    if (ref.capability_id === "schedule.tasks.update") {
      updates.push(structuredClone(input));
      if (updates.length === 1) {
        offline = true;
        throw Object.assign(new Error("Reply lost"), { recovery: "check_result" });
      }
    }
    return result;
  }, host);
  await view.page.click({ scheduleRow: id });
  await view.page.click({ scheduleAct: "edit" });
  return { ...view, updates };
}

for (const restore of [true, false]) test(`Schedule checks a lost edit before saving the ${restore ? "original title" : "same time"}`, async ctx => {
  const bench = await scheduleBench(ctx);
  const { id, title } = await bench.create({ at: "2027-05-01T02:00:00Z" });
  const { page, panel, selected, updates } = await interruptedEdit(ctx, bench, id);
  const changed = { title: "月报", ...(restore ? {} : { date: "2027-05-02", time: "09:15" }) };
  await panel.submit(changed);
  assert.equal((await bench.item(id)).title, changed.title);
  await bench.call(scheduleActions.update, { task_id: id, instructions });
  await bench.call(scheduleActions.setEnabled, { id, enabled: false });
  const final = restore ? { ...changed, title } : changed;
  await panel.submit(final);
  assert.ok(!panel.inert && panel.innerHTML.includes("data-schedule-form") && panel.field("title")?.value === final.title);
  await page.click({ scheduleAct: "save" });
  const item = await bench.item(id);
  assert.deepEqual([item.title, item.instructions, item.state], [final.title, instructions, "paused"]);
  assert.deepEqual(selected.at(-1), [id, final.title]);
  assert.deepEqual(updates.slice(1), restore ? [{ task_id: id, title, reviewed: { title: changed.title } }] : []);
  assert.equal(bench.entries().length, 0);
});

for (const retimed of [true, false]) test("Schedule checks before retrying over " + (retimed ? "a restored pause" : "newer instructions"), async ctx => {
  const bench = await scheduleBench(ctx), prompts: UiConfirmOptions[] = [];
  const at = new Date(2027, 4, 3, 9).toISOString();
  const { id } = await bench.create({ at });
  const pause = () => bench.call(scheduleActions.setEnabled, { id, enabled: false });
  await pause();
  const { page, panel, updates } = await interruptedEdit(ctx, bench, id, { async confirm(options: UiConfirmOptions) {
    prompts.push(options);
    if (prompts.length === 1) return false;
    await bench.call(scheduleActions.update, { task_id: id, instructions: "只列出尚未确认的事项" });
    return true;
  } });
  const mine: Record<string, string> = retimed ? { date: "2027-05-04", time: "09:15" } : { instructions };
  await panel.submit(mine);
  const current = "按项目列出负责人";
  await bench.call(scheduleActions.update, { task_id: id, at, instructions: current });
  await pause();
  await page.click({ scheduleAct: "save" }); // first read is offline
  await page.click({ scheduleAct: "save" });
  const saved = await bench.item(id);
  assert.deepEqual([saved.run_at, saved.state, saved.instructions, updates.length], [at, "paused", current, 1]);
  assert.equal(bench.entries().length, 0);
  assert.equal(panel.field(retimed ? "date" : "instructions")?.value, retimed ? "2027-05-04" : instructions);
  assert.equal(prompts.length, 1);
  if (!retimed) {
    assert.ok(prompts[0]!.body?.includes(current) && prompts[0]!.body.includes(instructions));
    await page.click({ scheduleAct: "save" });
    assert.equal(prompts.length, 2);
    assert.equal((await bench.item(id)).instructions, "只列出尚未确认的事项");
    assert.equal(panel.field("instructions")?.value, instructions);
  }
});

test("Schedule keeps a newer time and pause until the person reviews and confirms that exact schedule", async ctx => {
  const bench = await scheduleBench(ctx), prompts: UiConfirmOptions[] = [];
  const at = (day: number, hour: number, minute = 0) => new Date(2027, 4, day, hour, minute).toISOString();
  const { id } = await bench.create({ at: at(3, 9) });
  const tuesday = at(4, 9, 15), wednesday = at(5, 10, 45), thursday = at(6, 11, 30);
  const setEnabled = (enabled: boolean) => bench.call(scheduleActions.setEnabled, { id, enabled });
  const change = (fields: object) => bench.call(scheduleActions.update, { task_id: id, ...fields });
  const { page, panel, error, updates } = await interruptedEdit(ctx, bench, id, { async confirm(options: UiConfirmOptions) {
    prompts.push(options);
    if (prompts.length === 1) return false;
    if (prompts.length === 2) { await change({ at: thursday }); await setEnabled(false); }
    if (prompts.length === 3) await setEnabled(true);
    if (prompts.length === 4) await change({ instructions });
    return true;
  } });
  await panel.submit({ date: "2027-05-04", time: "09:15" });
  assert.equal((await bench.item(id)).run_at, tuesday);
  await change({ at: wednesday });
  await setEnabled(false);
  await page.click({ scheduleAct: "save" });
  const retry = async () => {
    assert.ok(!error.hidden);
    error.querySelector('[data-molis-failure-step="retry"]')!.click();
    await setImmediate();
  };
  await retry();
  for (const [when, state] of [[wednesday, "paused"], [thursday, "paused"], [thursday, "on"]]) {
    const item = await bench.item(id);
    assert.deepEqual([item.run_at, item.state], [when, state]);
    assert.equal(bench.entries().length, state === "paused" ? 0 : 1);
    assert.deepEqual([panel.inert, panel.field("date")?.value, panel.field("time")?.value], [false, "2027-05-04", "09:15"]);
    if (when === wednesday) {
      assert.ok(error.hidden);
      await page.click({ scheduleAct: "save" });
    } else await retry();
  }
  assert.equal(prompts.length, 4);
  assert.ok(prompts[0]!.body?.includes("10:45") && prompts[0]!.body.includes("9:15"));
  assert.ok(prompts[0]!.title.includes(t.text("schedule.state.paused")));
  assert.equal(prompts[0]!.cancelLabel, t.text("schedule.leave.stay"));
  assert.equal(prompts[0]!.confirmLabel, t.text("schedule.reschedule.enable"));
  assert.ok(prompts[2]!.body?.includes("11:30"));
  assert.equal(prompts[3]!.confirmLabel, t.text("schedule.reschedule.confirm"));
  assert.equal(updates.length, 2);
  const saved = await bench.item(id);
  assert.deepEqual([saved.run_at, saved.state, saved.instructions], [tuesday, "on", instructions]);
  assert.deepEqual([bench.entries().length, bench.works.size], [1, 0]);
});

test("Opening a workflow reports its id to the tab without shortening the displayed name", async ctx => {
  const parts = new Map<string, Box>(), rendered: string[] = [], failures: unknown[] = [];
  class Box extends EventTarget {
    childNodes = [];
    dataset = {};
    innerHTML = "";
    before() {}
    setAttribute() {}
    replaceChildren() {}
    matches() { return false; }
    querySelectorAll() { return []; }
    querySelector(selector: string): Box | null { return parts.get(selector) ?? null; }
  }
  const root = new Box();
  for (const name of ["list", "yes", "workspace", "view", "pop"]) parts.set("[data-wf-" + name + "]", new Box());
  const flows = [...titles, ""].map((title, index) => ({ workflow_id: "flow" + index, steps: [], title, revision: 1 }));
  const request = async (url: string) => {
    const workflow = flows.find(item => url === "/workflows/" + item.workflow_id);
    return workflow ? { workflow, gaps: {}, auto: null, ai_available: false }
      : { items: url.startsWith("/workflows?") ? flows : [], next_cursor: null, objects: [], roles: null };
  };
  pageGlobals(ctx, "workflows", {
    HTMLElement: Box, window: new EventTarget(), MutationObserver: class { observe() {} disconnect() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    document: Object.assign(new EventTarget(), { createElement: () => ({ set innerHTML(text: string) { rendered.push(text); }, content: new Box() }) }),
    molisWorkRequest: Object.assign(request, { toast: (_root: unknown, error: unknown) => failures.push(error) }),
  });
  const { workflowsClient } = await import("../plugins/native/workflows/src/browser/client.js");
  const { WORKFLOWS_PLUGIN_ID } = await import("../plugins/native/workflows/src/errors.js");
  const bridge = itemTabs(WORKFLOWS_PLUGIN_ID);
  workflowsClient({
    root, ...bridge, pluginId: WORKFLOWS_PLUGIN_ID, route: String, pluginRoute: String,
    scope: { signal: new AbortController().signal, own() {}, alive: true, visible: true },
    reviews: { async show() {} }, returns: { async arrived() { return null; } },
  } as unknown as Parameters<typeof workflowsClient>[0]);
  await setImmediate();
  for (const { workflow_id, title } of [...flows, flows[0]!]) {
    rendered.length = 0;
    root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: workflow_id } }));
    await setImmediate();
    assert.deepEqual(failures, []);
    if (title) assert.ok(rendered.some(html => html.includes("data-wf-title") && html.includes(title)));
    const label = title === over ? t.text("workflows.definition.artifact") : title || t.text("workflows.flow.untitled");
    assert.deepEqual(bridge.selected.at(-1), [workflow_id, label]);
  }
});

test("Following a child Goal and back keeps the tab on the visible document, including a failed read", async ctx => {
  const collection = JSON.parse(readFileSync(new URL("fixtures/goals-page-golden/view.json", import.meta.url), "utf8"));
  const parent = "V1", child = "ADOPTION";
  for (const goal of collection.snapshot.goals) if (goal.goal_id === child) goal.title = over;
  for (const item of collection.goals) if (item.goal.goal_id === child) item.goal.title = over;
  const initial = { request: { collection: "current" }, context: { demo: false, creatable_kinds: [] }, data: {
    selection: "current", collection, selected: null, presentation_states: [], artifact_subject_id: null,
    proposal_versions: collection.snapshot.goal_tree_proposals.map((p: { proposal_id: string; version: number }) => ({ proposal_id: p.proposal_id, review_version: String(p.version) })),
  } };
  const parts = new Map<string, Box>(), failures: unknown[] = [], reads: string[] = [];
  class Box extends EventTarget {
    dataset: Record<string, string> = {};
    classList = { add() {}, toggle() {}, remove() {} };
    innerHTML = "";
    outerHTML = "";
    textContent = "";
    setAttribute() {}
    removeAttribute() {}
    closest(selector: string): Box | null { return selector === "[data-goal-open]" && this.dataset.goalOpen ? this : null; }
    querySelector(selector: string): Box | null { return parts.get(selector) ?? null; }
    querySelectorAll() { return []; }
    prepend() {}
    append() {}
    replaceChildren(node: Box) { parts.set("[data-goal-view]", node); }
  }
  const root = new Box(), data = new Box();
  Object.defineProperty(data, "textContent", { get: () => root.innerHTML.split('<script id="molis-work-data" type="application/json">')[1]!.split("</script>")[0] });
  parts.set("#molis-work-data", data);
  parts.set("[data-document-pane]", new Box());
  const document = Object.assign(new Box(), {
    readyState: "complete", body: new Box(), documentElement: new Box(), getElementById: () => null,
    createElement(tag: string) {
      if (tag !== "template") return new Box();
      const view = new Box();
      return {
        content: { querySelector: (q: string) => q === "[data-goal-view]" && view.dataset.goalView ? view : null },
        set innerHTML(html: string) {
          view.outerHTML = html;
          view.dataset.goalView = html.split('data-goal-view="')[1]?.split('"')[0] ?? "";
        },
      };
    },
  });
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  pageGlobals(ctx, "goals", {
    document, window: new EventTarget(), HTMLElement: Box, Element: Box, HTMLInputElement: class {}, HTMLTextAreaElement: class {}, HTMLDetailsElement: class {},
    CSS: { escape: String }, MutationObserver: class { observe() {} }, sessionStorage: storage, localStorage: storage, requestAnimationFrame: queueMicrotask,
    molisWorkRequest: { toast: (_target: unknown, error: unknown) => failures.push(error) },
  });
  const { default: goalsClient } = await import("../plugins/native/goals/src/browser/factory.js");
  const { GOALS_PLUGIN_ID } = await import("../plugins/native/goals/src/identity.js");
  const bridge = itemTabs(GOALS_PLUGIN_ID), offline = new Error("Offline");
  let failed = true;
  goalsClient({
    root, ...bridge, projectId: () => "demo", projectTitle: () => "Sample", placeKey: "pane", route: String, onRefresh() {},
    scope: { signal: new AbortController().signal, own() {}, assertCurrent() {}, whenVisible() {}, alive: true, visible: true },
    drafts: { read: async () => null }, view: { initial, async readData({ input }: { input: { goal_id: string } }) {
      reads.push(input.goal_id);
      if (failed && input.goal_id === child) throw offline;
      return { ...initial, request: input };
    } },
  } as unknown as Parameters<typeof goalsClient>[0]);
  const shown = () => parts.get("[data-goal-view]")!;
  const follow = async (id: string) => {
    assert.ok(shown().outerHTML.includes('data-goal-open="' + id + '"'));
    const link = new Box();
    link.dataset.goalOpen = id;
    document.dispatchEvent(Object.defineProperty(new Event("click", { cancelable: true }), "target", { value: link }));
    await setImmediate();
  };
  root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: parent } }));
  await setImmediate();
  const first = bridge.selected.at(-1), originalWindow = bridge.document.title;
  assert.equal(first?.[0], parent);
  await follow(child);
  assert.deepEqual(failures, [offline]);
  assert.equal(shown().dataset.goalView, parent);
  assert.deepEqual(bridge.selected.at(-1), first);
  failed = false;
  await follow(child);
  assert.equal(shown().dataset.goalView, child);
  assert.ok(shown().outerHTML.includes(over));
  assert.deepEqual(bridge.selected.at(-1), [child, t.text("goals.goal.artifact")]);
  assert.notEqual(bridge.document.title, originalWindow);
  await follow(parent);
  assert.deepEqual(reads, [parent, child, child, parent]);
  assert.equal(shown().dataset.goalView, parent);
  assert.deepEqual(bridge.selected.at(-1), first);
  assert.equal(bridge.document.title, originalWindow);
});
