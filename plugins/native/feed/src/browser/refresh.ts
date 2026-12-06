import type { FeedPage } from "./factory.js";

/**
 * Read this surface's whole document with what the person has chosen (`input`). Each read stands for the page as a whole: the Host keeps
 * the latest as the page's trusted document, which its connection slots and Frame assets are checked against, so a part is never read alone.
 */
export async function readFeedDocument(page: FeedPage, input: Record<string, string>, signal: AbortSignal): Promise<HTMLElement> {
  const workbench = page.host.mount?.surface === "workbench";
  const html = await page.host.view.readDocument({ ...(workbench && { input }), signal });
  signal.throwIfAborted();
  const root = new DOMParser().parseFromString(html, "text/html").querySelector<HTMLElement>(workbench ? "[data-feed-workbench]" : "[data-source-workbench]");
  if (!root) throw new Error(globalThis.t.text("feed.factory.could-not-refresh-feed"));
  return root;
}
