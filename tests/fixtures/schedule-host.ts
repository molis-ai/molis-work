import assert from "node:assert/strict";
import { createContext, runInContext } from "node:vm";
import { SCHEDULE_PLUGIN_ID, SCHEDULE_UI_CONTRIBUTION_ID, type ScheduleListPage } from "@molis-ai/molis-work-plugin-schedule";
import { pageClientScript } from "./page-client-script.js";
import { pageTextScript } from "./page-text.js";
import { chinesePagePacks, pageTextForPacks } from "./page-text-packs.js";
import { pageRequest } from "./page-request.js";

export const zh = pageTextForPacks("zh", chinesePagePacks("schedule"));

/**
 * The host a Schedule client is given: the page's real request helper (`molisWorkRequest`) sends through the `fetch` the test
 * installs on `globalThis` (looked up when a request is made), and `pluginRoute` is the Manifest identity's path.
 */
export function mountScheduleClient(root: unknown, overrides: Record<string, unknown> = {}) {
  const request = pageRequest({ fetch: (input, init) => globalThis.fetch(input, init as RequestInit), origin: "http://schedule.test", token: () => "t", newKey: () => "k-0000001", readText: zh });
  const context = createContext({ document: Object.assign(document, { documentElement: {} }), FormData: globalThis.FormData, sessionStorage, window: {}, molisWorkRequest: request });
  runInContext(pageTextScript("zh", "schedule"), context);
  const mount = runInContext(pageClientScript("schedule"), context);
  mount({
    ...frame(root),
    pluginRoute: (path: string) => `/api/plugins/${SCHEDULE_PLUGIN_ID}${path}`,
    confirm: async () => true, showToast() {}, onRefresh: () => () => {}, ...overrides,
  });
}

function frame(root: unknown, input: Partial<ScheduleListPage> | null = {}) {
  const data: ScheduleListPage | undefined = input === null ? undefined : { jobs: [], tasks: [], operations: [], next_cursor: null,
    alarm_total: (input.jobs?.length ?? 0) + (input.operations?.length ?? 0), ...input };
  const initial = { data, request: {} };
  return {
    root, pluginId: SCHEDULE_PLUGIN_ID, mount: { contribution_id: SCHEDULE_UI_CONTRIBUTION_ID, surface: "workbench", target_slot_id: "workbench.main" },
    route: (path: string) => "/projects/p1" + path,
    mountPluginClient(node: unknown) {
      assert.equal(node, root);
      const controller = new AbortController();
      return {
        signal: controller.signal,
        alive: true,
        own() {},
        fetch: (input: string, init: RequestInit) => globalThis.fetch(input, { ...init, signal: init.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal }),
        assertCurrent(signal?: AbortSignal) {
          if (controller.signal.aborted || signal?.aborted) throw new DOMException("View closed", "AbortError");
        },
      };
    },
    view: { initial, readData: async () => initial },
  };
}

/** Capture the registered module's first paint, before it binds controls. Each locale has its own document. */
export function scheduleFirstPaint(input: Partial<ScheduleListPage> | null, locale: "zh" | "en" = "zh") {
  const painted = Symbol(), attributes = new Map<string, string>();
  const root = {
    dataset: { workSurface: SCHEDULE_PLUGIN_ID } as Record<string, string>, innerHTML: "",
    setAttribute(name: string, value: string) { attributes.set(name, value); },
    querySelector() { throw painted; },
  };
  const context = createContext({ document: { documentElement: { lang: locale } }, window: {} });
  runInContext(pageTextScript(locale, "schedule"), context);
  const mount = runInContext(pageClientScript("schedule"), context);
  try { mount(frame(root, input)); }
  catch (error) { if (error !== painted) throw error; }
  assert.equal(root.dataset.workSurface, SCHEDULE_PLUGIN_ID);
  assert.equal(root.dataset.scheduleWorkbench, "");
  assert.equal(attributes.get("data-schedule-stage-shell"), "");
  assert.equal(root.dataset.expanded, "false");
  assert.ok(root.innerHTML);
  return root.innerHTML;
}
