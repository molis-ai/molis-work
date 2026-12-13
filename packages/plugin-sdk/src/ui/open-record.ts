import type { OpenRecordRequest } from "@molis-ai/molis-work-contracts/platform/ui";

type Handler = (request: OpenRecordRequest, signal: AbortSignal) => boolean | Promise<boolean>;

/**
 * The page side of the shell's `open-record` (specs/slimming-and-unified-permissions S02/S11). The page's port owns `signal`; one
 * handler at a time, a later registration replacing it and aborting the earlier one's signal. `receive` resolves `true` only when the
 * current handler showed the record; no handler, `false`, a throw or a replaced/aborted handler all resolve `false`, so the shell
 * can say so in one quiet line.
 */
export function createOpenRecordHandler(signal: AbortSignal) {
  let current: { handler: Handler; lifetime: AbortController } | undefined;
  signal.addEventListener("abort", () => { current?.lifetime.abort(); current = undefined; }, { once: true });
  return {
    onOpenRecord(handler: Handler): () => void {
      if (signal.aborted) return () => {};
      current?.lifetime.abort();
      const entry = { handler, lifetime: new AbortController() };
      current = entry;
      return () => { if (current === entry) { entry.lifetime.abort(); current = undefined; } };
    },
    async receive(request: OpenRecordRequest): Promise<boolean> {
      const entry = current;
      if (!entry || signal.aborted) return false;
      try {
        const shown = await entry.handler(request, entry.lifetime.signal);
        return shown === true && !entry.lifetime.signal.aborted;
      } catch {
        return false;
      }
    },
  };
}

const HIGHLIGHT = "molis-record-text";
/** The registry's map side, which the ES2022 + DOM libraries in this build do not type. */
interface HighlightMap { get(name: string): unknown; set(name: string, value: Highlight): unknown; delete(name: string): unknown }
const isHighlightMap = (value: unknown): value is HighlightMap =>
  typeof value === "object" && value !== null && typeof (value as Partial<HighlightMap>).get === "function" && typeof (value as Partial<HighlightMap>).set === "function" && typeof (value as Partial<HighlightMap>).delete === "function";

/**
 * Find `text` (case-insensitive, plain text) in the visible text under `root`, scroll the first match into view and mark it with a CSS
 * highlight, or select it where highlights are unsupported. Returns whether it was found. The page calls it from its `onOpenRecord`
 * handler once the record is drawn; the mark goes when `signal` aborts or after `ms`.
 */
export function markRecordText(root: Element, text: string, options: { signal?: AbortSignal; ms?: number } = {}): boolean {
  const needle = text.trim();
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  if (!needle || !view || options.signal?.aborted) return false;
  // Match literally in the original text so Unicode case folding cannot move the DOM offsets.
  const literal = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  const walker = doc.createTreeWalker(root, view.NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const match = literal.exec(node.nodeValue ?? "");
    const parent = node.parentElement;
    if (!match || !parent || !parent.getClientRects().length || parent.closest("script, style, [hidden]")) continue;
    const range = doc.createRange();
    range.setStart(node, match.index);
    range.setEnd(node, match.index + match[0].length);
    parent.scrollIntoView({ block: "center" });
    const registry = typeof view.Highlight === "function" ? view.CSS?.highlights : undefined;
    if (isHighlightMap(registry)) {
      if (!doc.querySelector(`style[data-${HIGHLIGHT}]`)) {
        const style = doc.createElement("style");
        style.setAttribute(`data-${HIGHLIGHT}`, "");
        style.textContent = `::highlight(${HIGHLIGHT}){background:var(--accent-soft);color:inherit}`;
        doc.head.append(style);
      }
      const highlight = new view.Highlight(range);
      registry.set(HIGHLIGHT, highlight);
      const clear = () => {
        view.clearTimeout(timer);
        options.signal?.removeEventListener("abort", clear);
        if (registry.get(HIGHLIGHT) === highlight) registry.delete(HIGHLIGHT);
      };
      const timer = view.setTimeout(clear, options.ms ?? 6000);
      options.signal?.addEventListener("abort", clear, { once: true });
    } else {
      const selection = view.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    return true;
  }
  return false;
}
