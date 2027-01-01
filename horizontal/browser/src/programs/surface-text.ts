/** Words as they are told to an AI: one space for any run of them. */
export const clean = (value: unknown) => String(value || "").replace(/\s+/gu, " ").trim();

/** Where words stand, whatever the box they are in. */
export const textRect = (text: Text): DOMRect => { const range = document.createRange(); range.selectNodeContents(text); return range.getBoundingClientRect(); };

/** What can be used on a page. It is listed by its name, not among what the page says. */
export const CONTROLS = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[contenteditable=""],[contenteditable=true]';
const BLOCKS = "h1,h2,h3,h4,p,li,td,th,dt,dd,blockquote,figcaption,[role=heading],[role=alert],[role=status]";
// Much of what a page says stands in no such element: rows, cards and figures are made of plain ones. Those say what is written directly in them.
const PLAIN = "div,span,b,strong,em,i,small,time,output,label,legend,caption,header,footer,section,article,aside,main";

/** One line of what a page says, and the elements it stands in. `block`: it is the whole text of one that says all there is in it. */
export interface TextLine { words: string; readonly elements: HTMLElement[]; readonly block: boolean; readonly heading: boolean }

/** What the page says, line by line, of the elements `within` lets through. */
export function linesOf(within: (rect: DOMRect) => boolean): TextLine[] {
  const lines: TextLine[] = [];
  let last: { readonly line: TextLine; readonly right: number; readonly middle: number } | null = null;
  for (const el of document.querySelectorAll<HTMLElement>(`${BLOCKS},${PLAIN}`)) {
    const r = el.getBoundingClientRect();
    if (r.height < 1 || !within(r)) continue;
    if (el.matches(BLOCKS)) {
      const words = clean(el.innerText);
      if (!words) continue;
      last = null;
      lines.push({ words, elements: [el], block: true, heading: /^H[1-4]$/u.test(el.tagName) });
      continue;
    }
    const own = [...el.childNodes].filter((node): node is Text => node.nodeType === 3 && clean(node.nodeValue) !== ""), words = clean(own.map(({ data }) => data).join(" "));
    // A block above it has said it already, and what can be pressed is listed by its name.
    if (!words || el.closest(BLOCKS) || el.closest(CONTROLS) || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    // What stands beside the last words, as in a row, is on their line. It is where the words are that tells, for a box can be as wide as the page.
    const at = own.map(textRect), left = Math.min(...at.map(one => one.left)), right = Math.max(...at.map(one => one.right)), middle = (Math.min(...at.map(one => one.top)) + Math.max(...at.map(one => one.bottom))) / 2;
    const beside = last !== null && Math.abs(last.middle - middle) < 6 && left >= last.right - 1;
    const line: TextLine = beside ? last!.line : { words: "", elements: [], block: false, heading: false };
    if (beside) line.words += ` · ${words}`; else { line.words = words; lines.push(line); }
    line.elements.push(el);
    last = { line, right, middle };
  }
  return lines;
}
