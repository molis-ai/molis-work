import { alignSplitRows, type DiffMode } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { codeLanguage, codeTokens, diffRowTokens } from "@molis-ai/molis-work-plugin-sdk/highlight";
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { DiffView } from "../comparison.js";

type Row = DiffView["rows"][number];
type Parts = Array<[string | null, string]>;

/** The SDK marks the unchanged ranges. Keep the same button in place so it can also close the range without losing focus. */
export function readerFolds(body: HTMLElement, signal: AbortSignal) {
  const opened = new Set<string>();
  const set = (button: HTMLElement, fold: string, show: boolean) => {
    const rows = body.querySelectorAll<HTMLElement>(`[data-diff-folded="${CSS.escape(fold)}"]`);
    rows.forEach(row => { row.hidden = !show; });
    button.removeAttribute(show ? "data-diff-unfold" : "data-diff-collapse");
    button.setAttribute(show ? "data-diff-collapse" : "data-diff-unfold", fold);
    button.setAttribute("aria-expanded", String(show));
    const label = globalThis.t(show ? "diff.fold.collapse" : "diff.fold.reveal", { count: rows.length });
    button.innerHTML = `${icon(show ? "chevron-up" : "chevron-down")}<span>${label}</span>`;
  };
  body.addEventListener("click", event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLElement>("[data-diff-unfold],[data-diff-collapse]");
    const fold = button?.dataset.diffUnfold ?? button?.dataset.diffCollapse;
    if (!button || fold === undefined) return;
    const show = !opened.has(fold);
    if (show) opened.add(fold); else opened.delete(fold);
    set(button, fold, show);
  }, { signal });
  return {
    clear() { opened.clear(); },
    restore() {
      for (const button of body.querySelectorAll<HTMLElement>("[data-diff-unfold]")) {
        const fold = button.dataset.diffUnfold!;
        if (opened.has(fold)) set(button, fold, true);
        else button.setAttribute("aria-expanded", "false");
      }
    },
  };
}

/** A changed phrase inside a pair of prose lines. Work in code points so a shared surrogate cannot split a character. */
function phrase(line: Row, other: Row): Parts {
  const a = Array.from(line.text), b = Array.from(other.text), end = Math.min(a.length, b.length);
  let start = 0, tail = 0;
  while (start < end && a[start] === b[start]) start++;
  while (tail < end - start && a[a.length - tail - 1] === b[b.length - tail - 1]) tail++;
  if (!start && !tail || start + tail === a.length) return [];
  return [[null, a.slice(0, start).join("")], [line.kind, a.slice(start, a.length - tail).join("")], [null, a.slice(a.length - tail).join("")]];
}

/** Decorate only text nodes in the SDK's rows. Signs, row numbers, fold controls and the source for Copy stay untouched. */
export function colourRows(body: HTMLElement, view: DiffView, mode: DiffMode): void {
  const path = view.after?.path;
  if (!path || !view.rows.length) return;
  const language = codeLanguage(path), prose = language === "markdown" || path.toLowerCase().endsWith(".txt");
  if (!language && !prose) return;
  const cells = body.querySelectorAll<HTMLElement>(".mw-diff-rows > li[data-kind] > code");
  if (!cells.length) return;
  // Match the code reader's paint budget. The original text, including a minified line, stays in the comparison and the patch.
  if (prose) body.querySelector(".mw-diff-rows")?.classList.add("diff-prose");
  if (view.rows.reduce((length, line) => length + line.text.length, 0) > 400_000) return;
  const pairs = prose || mode === "split" ? alignSplitRows(view.rows) : [];
  const painted = new Map<Row, Parts>();
  if (prose) {
    for (const { left, right } of pairs) {
      if (!left || !right || left === right || left.text.length > 40_000 || right.text.length > 40_000) continue;
      painted.set(left, phrase(left, right));
      painted.set(right, phrase(right, left));
    }
  } else {
    diffRowTokens(view.rows, language, (text, lang) => text.length > 40_000 ? [[null, text]] : codeTokens(text, lang))
      .forEach((pieces, i) => painted.set(view.rows[i]!, pieces));
  }
  cells.forEach((cell, index) => {
    const row = mode === "unified" ? view.rows[index] : pairs[Math.floor(index / 2)]?.[index % 2 ? "right" : "left"];
    const parts = row && painted.get(row);
    const source = cell.lastChild;
    if (!parts?.length || source?.nodeType !== Node.TEXT_NODE || !parts.some(([token]) => token)) return;
    const content = document.createDocumentFragment();
    for (const [token, text] of parts) {
      if (!token) { content.append(text); continue; }
      const span = document.createElement("span");
      span.dataset.token = token;
      span.textContent = text;
      content.append(span);
    }
    source.replaceWith(content);
  });
}
