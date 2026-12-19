import { activeUiLocale, escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TimelineRun, TimelineTurnChanges } from "./timeline.js";

/** Runs in the browser only; the plugin build has no DOM library, so elements are typed by the fields this script touches. */
type TurnNode = {
  className: string;
  dataset: { codingTurnChanges?: string; key?: string };
  innerHTML: string;
  children: Iterable<TurnNode>;
  querySelector(selector: string): { open?: boolean } | null;
};
declare const document: { createElement(tag: string): TurnNode };

/** The row for what one turn wrote. */
export function createCodingTurnChanges(_L: (key: string, values?: Record<string, string | number>) => string) {
  const svg = (name: string) => `<svg aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
  /**
   * What one turn really wrote, as the runtime counted it from its write receipts (never the model's own account), with a
   * reviewed rewind to before each write. The page places it once the session is idle: before that there is nothing to take back,
   * and the steps above it already name the files. Rebuilt only when what it shows changes, so an open row stays open.
   */
  const render = (node: TurnNode, changes: TimelineTurnChanges, run: TimelineRun) => {
    const key = JSON.stringify([activeUiLocale(), changes.files.map(file => [file.path, file.digest, file.checkpoint_id])]);
    node.className = "coding-turn-changes";
    node.dataset.codingTurnChanges = `${run.ref.run_id}:${changes.turn}`;
    if (node.dataset.key === key) return;
    node.dataset.key = key;
    const files = changes.files;
    const names = files.slice(0, 3).map(file => file.path.split("/").at(-1)).join(" · ") + (files.length > 3 ? uiText.text("coding.turn-changes.and-more", { count: files.length }) : "");
    const open = node.querySelector("details")?.open ? " open" : "";
    node.innerHTML = `<details${open}><summary><span class="coding-tool-icon">${svg("history")}</span><span class="coding-tool-verb">${escapeHtml(uiText.text("coding.turn-changes.summary"))}</span><span class="coding-tool-preview">${escapeHtml(names)}</span></summary>`
      + `<ul class="coding-turn-changes-files">${files.map(file => `<li><code>${escapeHtml(file.path)}</code><small title="${escapeHtml(uiText.text("coding.turn-changes.digest", { digest: file.digest }))}">${escapeHtml(uiText.text("coding.turn-changes.bytes", { count: file.byte_length }))}</small>`
        + `<button type="button" class="mw-btn mw-btn--ghost" data-coding-rewind="${escapeHtml(file.checkpoint_id)}" aria-label="${escapeHtml(uiText.text("coding.turn-changes.rewind-label", { path: file.path }))}">${escapeHtml(uiText.text("coding.turn-changes.rewind"))}</button></li>`).join("")}</ul>`
      + `<p class="coding-turn-changes-note">${escapeHtml(uiText.text("coding.turn-changes.note"))}</p></details>`;
  };
  /** The row for this turn in the round's block (kept across renders), drawn. */
  const place = (block: TurnNode, changes: TimelineTurnChanges, run: TimelineRun) => {
    const key = `${run.ref.run_id}:${changes.turn}`;
    const node = [...block.children].find(child => child.dataset.codingTurnChanges === key) ?? document.createElement("div");
    render(node, changes, run);
    return node;
  };
  return { render, place };
}
