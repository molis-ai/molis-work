import { readFileSync } from "node:fs";

/**
 * The project list's search of the person's own content (BL-041): the workbench's search dialog in its Home variant. Its program is
 * served once as `/assets/molis-work-chooser-search.js` and fetched on the first press of 「搜索个人内容」, so the project list's
 * own document, read on every visit, does not carry it (user 2026-11-12). The dialog's markup and the plugin directory stay in the page.
 */
let client: string | undefined;
export function renderMolisWorkChooserSearchClientScript(): string {
  return client ??= readFileSync(new URL("../../dist/chooser-search.js", import.meta.url), "utf8");
}
