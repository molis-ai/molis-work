import assert from "node:assert/strict";
import { createContext, runInContext } from "node:vm";
import { DIFF_PLUGIN_ID, type DiffView } from "@molis-ai/molis-work-plugin-diff";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { pageTextScript } from "./fixtures/page-text.js";

/** Exercise the built page's first read, with only the data that can actually cross the frame boundary. */
export async function shownDiff(locale: "zh" | "en" | "ja", view: DiffView): Promise<string> {
  const controller = new AbortController();
  const note = { textContent: "", append() {} }, spin = { hidden: true }, refresh = { querySelector: () => spin, disabled: false };
  const rendered = Promise.withResolvers<string>();
  const body = {
    set innerHTML(value: string) { rendered.resolve(value); },
    setAttribute() {}, replaceChildren() {}, querySelectorAll: () => [],
  };
  const root = { dataset: {}, setAttribute() {}, innerHTML: "", querySelector: (selector: string) =>
    selector === "[data-companion-refresh]" ? refresh : selector === "[data-companion-content]" ? body : selector === "[data-companion-status]" ? note : null };
  const request = Object.assign(async () => JSON.parse(JSON.stringify({ view })), { show: (_node: unknown, error: unknown) => rendered.reject(error) });
  const context = createContext({ window: {}, document: { documentElement: { lang: locale }, createTextNode: (text: string) => text }, molisWorkRequest: request });
  runInContext(pageTextScript(locale, "diff"), context);
  const factory = runInContext(pageClientScript("diff"), context);
  try {
    factory({ root, pluginId: DIFF_PLUGIN_ID, pluginRoute: (path: string) => path, mountPluginClient: () => ({
      alive: true, visible: true, listen() {}, assertCurrent() { controller.signal.throwIfAborted(); },
      whenVisible(read: (signal: AbortSignal) => void) { read(controller.signal); },
    }) });
    assert.ok(root.innerHTML.includes("data-companion-content"));
    return await rendered.promise;
  } finally { controller.abort(); }
}
