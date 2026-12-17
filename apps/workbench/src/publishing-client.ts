import { readFileSync } from "node:fs";

/**
 * Publishing's own program (browser/publishing/entry.ts): the window the 「待发布」 circle opens, where each version went, and the page a
 * project reads one on. `/assets/molis-work-publishing.js`, fetched the first time any of them opens, so no page's first load carries it.
 */
let client: string | undefined;
export function renderMolisWorkPublishingClientScript(): string {
  return (client ??= readFileSync(new URL("../dist/publishing.js", import.meta.url), "utf8"));
}
