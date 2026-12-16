export interface TextWindow {
  text: string;
  start: number;
  cursor: string | null;
}
export interface Passage {
  start: number;
  end: number;
  cursor: string | null;
}

// The selection's exact place in the file: inside one window it is counted from that window's start; on a rendered page it is
// the selected words found once in the file. Anything else is chosen from the passages instead.
export function selected(body: HTMLElement, name: string, state: { windows: TextWindow[]; text: string }): Passage | "split" | null {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !body.contains(selection.anchorNode)) return null;
  const block = (node: Node | null) =>
    (node?.nodeType === 1 ? (node as Element) : node?.parentElement)?.closest("[data-" + name + "-window]");
  const first = block(selection.anchorNode),
    last = block(selection.focusNode);
  if (first && first === last) {
    const part = state.windows[Number(first.getAttribute("data-" + name + "-window"))],
      range = selection.getRangeAt(0),
      count = (container: Node, offset: number) => {
        const r = document.createRange();
        r.setStart(first, 0);
        r.setEnd(container, offset);
        return r.toString().length;
      };
    const a = count(range.startContainer, range.startOffset),
      b = count(range.endContainer, range.endOffset);
    return b > a ? { start: part.start + a, end: part.start + b, cursor: part.cursor } : null;
  }
  if (first || last) return "split";
  const words = selection.toString();
  if (!words.trim()) return null;
  const at = state.text.indexOf(words);
  return at >= 0 && state.text.indexOf(words, at + 1) < 0 ? { start: at, end: at + words.length, cursor: null } : null;
}
export function passages(windows: TextWindow[]) {
  const list = [];
  for (const part of windows) {
    const re = /[^\n]+(?:\n[^\n]+)*/g;
    let match;
    while ((match = re.exec(part.text)))
      if (match[0].trim())
        list.push({
          start: part.start + match.index,
          end: part.start + match.index + match[0].length,
          cursor: part.cursor,
          text: match[0],
        });
  }
  return list;
}
