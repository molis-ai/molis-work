import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { t, installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { SCHEDULE_PLUGIN_ID } from "../plugins/native/schedule/src/shared.js";
import { FEED_PLUGIN_ID } from "../plugins/native/feed/src/constants.js";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

const atLimit = "🧭".repeat(UI_ITEM_TITLE_LIMIT / 2), over = atLimit + "末";
const sourceLimit = "📑".repeat(UI_ITEM_TITLE_LIMIT / 2);
const titles = ["Weekly", atLimit, over];

/** Let the real shell decide which requests reach the tab. */
function tabs(id: string) {
  const selected: string[][] = [], opened: unknown[][] = [];
  const document = new EventTarget();
  document.addEventListener("molis-work:record-selected", event => {
    const { itemId, title } = (event as CustomEvent).detail;
    selected.push([itemId, title]);
  });
  const { frameUi } = browserModule("plugin-frame/parent-shell", { window: {}, document, CustomEvent });
  const host = { openBeside: (...args: unknown[]) => opened.push(args) };
  const deliver = (name: string) => (...args: unknown[]) => frameUi(host, { id }, { type: "ui", name, args }, "", undefined,
    { dataset: {}, closest: () => null }, () => false, {}, { alive: true, visible: true });
  return { selected, opened, recordSelected: deliver("recordSelected"), openBeside: deliver("openBeside") };
}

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
  const bridge = tabs(SCHEDULE_PLUGIN_ID), now = new Date().toISOString();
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
