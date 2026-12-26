import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { openGoalBrowser } from "./goal-browser.js";
import type { pluginFrameBrowser } from "./plugin-frame-browser.js";

// Holding the mouse down on a plugin's page while the page reads again.

type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
type Frame = Awaited<ReturnType<typeof pluginFrameBrowser>>;

/**
 * Resolves once the plugin's page has read something and then asked for nothing for a while: what it read is drawn by then, or waits.
 * `some` false: it may also have read nothing, as when an earlier read already waits for the release and the next one for that.
 * `actions`: the page reads through its plugin's actions (`host.invokeAction`), whose address does not name the plugin.
 */
export function pageRead(t: TestContext, browser: Browser, plugin: string, { some = true, actions = false }: { some?: boolean; actions?: boolean | undefined } = {}): () => Promise<void> {
  let reads = 0, open = 0, last = Date.now();
  const watch: Parameters<typeof browser.server.on>[1] = (request: { method?: string; url?: string }, response: { on(event: "close", listener: () => void): void }) => {
    const { method, url } = request;
    if (!(method === "GET" && ["plugins", "stage"].some(kind => url?.includes(`/api/${kind}/${plugin}`)) || actions && method === "POST" && url?.includes("/api/host/plugin-page-actions"))) return;
    reads++; open++;
    response.on("close", () => { open--; last = Date.now(); });
  };
  browser.server.on("request", watch);
  t.after(() => { browser.server.off("request", watch); });
  return async () => {
    const end = Date.now() + 20_000;
    while (some && !reads || open || Date.now() - last < 500) {
      assert.ok(Date.now() < end, `the page reads its list again: ${reads} read, ${open} open`);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  };
}

/** Presses the mouse down on `row` and keeps it there; the answer lets it up in the same place. */
export async function hold(browser: Browser, frame: Frame, row: string): Promise<() => Promise<unknown>> {
  const at = { ...await frame.point(row), button: "left", clickCount: 1 };
  await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", ...at }, browser.sessionId);
  return () => browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }, browser.sessionId);
}
