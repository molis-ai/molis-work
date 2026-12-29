import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { t, installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { SCHEDULE_PLUGIN_ID } from "../plugins/native/schedule/src/shared.js";
import { FEED_PLUGIN_ID } from "../plugins/native/feed/src/constants.js";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";
import { itemTabs } from "./fixtures/plugin-item-tabs.js";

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

async function schedule(ctx: TestContext) {
  class Box extends EventTarget {
    dataset = {};
    innerHTML = "";
    querySelector(selector: string): Box | null { return parts.get(selector) ?? null; }
    setAttribute() {}
    closest() { return null; }
    remove() {}
    append() {}
    async click(dataset: Record<string, string>) {
      this.dispatchEvent(Object.defineProperty(new Event("click"), "target", { value: { closest: () => ({ dataset }) } }));
      await setImmediate();
    }
  }
  const root = new Box(), panel = new Box();
  const parts = new Map(["page", "main", "head", "new", "list", "slot"].map(name => ["[data-schedule-" + name + "]", new Box()]));
  const page = parts.get("[data-schedule-page]")!, list = parts.get("[data-schedule-list]")!;
  pageGlobals(ctx, "schedule", { HTMLElement: Box, window: {}, document: { createElement: () => panel } });
  const { scheduleClient } = await import("../plugins/native/schedule/src/browser/client.js");
  const bridge = itemTabs(SCHEDULE_PLUGIN_ID), now = new Date().toISOString();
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
  } as unknown as Parameters<typeof scheduleClient>[0]);
  await setImmediate();
  return { ...bridge, page, list, panel, sources, items };
}

test("Schedule opens the exact source beside the list even when its tab label does not fit", async ctx => {
  const { sources, list, panel, page, opened } = await schedule(ctx);
  for (const source of sources) {
    assert.ok(list.innerHTML.includes(source.title));
    await page.click({ scheduleRow: FEED_PLUGIN_ID + ":" + source.id });
    assert.ok(panel.innerHTML.includes('data-schedule-act="there"'));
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
