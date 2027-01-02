import { clean, CONTROLS, linesOf, textRect } from "./surface-text.js";

// How words and controls stand on a page: whether a person can read them and reach them, here or once what they stand in is scrolled. What is
// scrolled or shown in another theme for it is put back before it answers, and it answers no words, no picture and no place but that of a passage
// the mouse is to go over (`where`).

type Theme = "light" | "dark";
type Problem = "clipped" | "covered";
const TABBABLE = "button, a[href], input, select, textarea, [role=button], [tabindex]";

const rendered = (el: Element): boolean => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getBoundingClientRect().width > 0;
const within = (rect: DOMRect): boolean => rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight;
const scrolls = (overflow: string): boolean => overflow === "auto" || overflow === "scroll";

/** Words for who has the page read to them: taken out of the page's flow and cut down to a pixel or to nothing. */
function forReaders(el: Element): boolean {
  for (let at: Element | null = el; at; at = at.parentElement) {
    const { position, overflow, clip, clipPath } = getComputedStyle(at);
    if (position !== "absolute" && position !== "fixed") continue;
    const { width, height } = at.getBoundingClientRect();
    if (width <= 1 && height <= 1 && overflow !== "visible" || /^rect\(0(?:px)?,? 0(?:px)?,? 0(?:px)?,? 0(?:px)?\)$/u.test(clip) || /^inset\((?:50|100)%/u.test(clipPath)) return true;
  }
  return false;
}

/** Cut off for good: by something that hides what sticks out and is not itself what scrolls. */
function clipped(el: Element, rect: DOMRect): boolean {
  let x = true, y = true;
  for (let at: Element | null = el; at; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at), box = at.getBoundingClientRect();
    const hides = (overflow: string) => overflow === "clip" || overflow === "hidden";
    if (x && hides(overflowX) && (rect.left < box.left - 1 || rect.right > box.right + 1)) return true;
    if (y && hides(overflowY) && (rect.top < box.top - 1 || rect.bottom > box.bottom + 1)) return true;
    if (scrolls(overflowX)) x = false;
    if (scrolls(overflowY)) y = false;
  }
  return false;
}

/** Scrolls what `el` stands in, and nothing that only hides, until it is in the middle of each. Answers how all of it goes back. */
function bring(el: Element, box: () => DOMRect): () => void {
  const moved: { readonly at: Element; readonly left: number; readonly top: number }[] = [], instant = (at: Element, left: number, top: number) => at.scrollTo({ left, top, behavior: "instant" });
  for (let at = el.parentElement; at; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at), root = at === document.scrollingElement;
    const x = (scrolls(overflowX) || root && overflowX === "visible") && at.scrollWidth > at.clientWidth, y = (scrolls(overflowY) || root && overflowY === "visible") && at.scrollHeight > at.clientHeight;
    if (!x && !y) continue;
    const rect = box(), frame = root ? { left: 0, top: 0 } : at.getBoundingClientRect();
    moved.push({ at, left: at.scrollLeft, top: at.scrollTop });
    instant(at, at.scrollLeft + (x ? (rect.left + rect.right) / 2 - frame.left - at.clientWidth / 2 : 0), at.scrollTop + (y ? (rect.top + rect.bottom) / 2 - frame.top - at.clientHeight / 2 : 0));
  }
  return () => { for (const { at, left, top } of moved.reverse()) instant(at, left, top); };
}

/** What keeps a person from it where it is now, or `scrolled` to. `hit`: whether a place on the screen is its own. */
function keptNow(el: Element, rect: DOMRect, across: readonly number[], hit: (at: Element) => boolean, scrolled = false): Problem | undefined {
  if (clipped(el, rect) || scrolled && !within(rect)) return "clipped";
  if (!within(rect)) return "covered";
  const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right), y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
  return across.some(part => { const at = document.elementFromPoint(left + (right - left) * part, y); return at !== null && hit(at); }) ? undefined : "covered";
}
/** The same where it is and once it is scrolled to; undefined when they have it in either. */
function kept(el: Element, box: () => DOMRect, across: readonly number[], hit: (at: Element) => boolean): Problem | undefined {
  if (!keptNow(el, box(), across, hit)) return undefined;
  const back = bring(el, box);
  try { return keptNow(el, box(), across, hit, true); } finally { back(); }
}

interface Box { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
/** What is on the screen of it with everything scrolled as it is: what a part that scrolls or cuts off leaves out is not. Null when nothing is. */
function inView(el: Element, rect: DOMRect): Box | null {
  let [left, top, right, bottom] = [Math.max(0, rect.left), Math.max(0, rect.top), Math.min(innerWidth, rect.right), Math.min(innerHeight, rect.bottom)];
  // What the page itself does with what sticks out is the window's.
  for (let at: Element | null = el; at && at !== document.body && at !== document.documentElement; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at), box = at.getBoundingClientRect();
    if (overflowX !== "visible") { left = Math.max(left, box.left); right = Math.min(right, box.right); }
    if (overflowY !== "visible") { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
  }
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

const ofText = (el: Element) => (at: Element): boolean => el.contains(at) || at.contains(el);
const keptText = (text: Text): Problem | undefined => { const el = text.parentElement!; return kept(el, () => textRect(text), [.5], ofText(el)); };

/** The words themselves, as a person sees them. */
function textsIn(el: Element, own: boolean): Text[] {
  const texts: Text[] = [], all = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = all.nextNode() as Text | null; node; node = all.nextNode() as Text | null) {
    const at = node.parentElement;
    if (!clean(node.data) || !at || own && at !== el || !rendered(at) || forReaders(at)) continue;
    const { width, height } = textRect(node);
    if (width && height) texts.push(node);
  }
  return texts;
}

/** The sign a look sets before a heading is none of its words. */
const bare = (words: string): string => clean(words).replace(/^# /u, "");
const squeezed = (words: string): string => words.replace(/\s+/gu, "").toLowerCase();

/**
 * Where the page says exactly these words: all an element says, or a whole line as a look gives it. A part of what stands there is not it, so
 * "Save" is never found in "Save failed".
 */
function saying(label: string, scope: Element): Text[][] {
  const wanted = bare(label), loose = squeezed(wanted);
  const whole = [...scope.querySelectorAll<HTMLElement>("*")].filter(el => squeezed(el.textContent ?? "").includes(loose) && rendered(el) && bare(el.innerText) === wanted);
  const found = whole.filter(el => !whole.some(other => other !== el && el.contains(other))).map(el => textsIn(el, false));
  const lines = found.length ? [] : linesOf(() => true).filter(({ words, elements }) => bare(words) === wanted && elements.every(el => scope.contains(el))).flatMap(({ elements, block }) => {
    const texts = elements.flatMap(el => textsIn(el, !block));
    // A line has all that its elements say, but for what can be pressed beside it: otherwise it is a part as well.
    return elements.some(el => textsIn(el, false).some(text => !texts.includes(text) && !text.parentElement!.closest(CONTROLS))) ? [] : [texts];
  });
  return [...found, ...lines].filter(texts => texts.length);
}

/** What a person can use now: all of the page, or the dialog that keeps them from the rest of it. */
const inUse = (): Element => [...document.querySelectorAll("dialog:modal, [aria-modal=true]")].filter(rendered).at(-1) ?? document.body;

/** Compare only opaque, known color pairs. A gradient, image or translucent layer needs a person's judgment. */
function light(color: string): number | null {
  if (!color.startsWith("rgb(")) return null;
  const [red, green, blue] = color.slice(4, -1).split(",").map(part => Number(part) / 255).map(part => part <= 0.04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4);
  return .2126 * red! + .7152 * green! + .0722 * blue!;
}
function faint(el: Element): boolean {
  const style = getComputedStyle(el), ink = light(style.color);
  for (let at: Element | null = ink === null ? null : el; at; at = at.parentElement) {
    const under = getComputedStyle(at);
    if (under.backgroundImage !== "none" || under.opacity !== "1") return false;
    if (under.backgroundColor === "rgba(0, 0, 0, 0)") continue;
    const paper = light(under.backgroundColor);
    if (paper === null) return false;
    const size = parseFloat(style.fontSize), large = size >= 24 || (size >= 18.67 && Number(style.fontWeight) >= 700);
    return (Math.max(ink!, paper) + .05) / (Math.min(ink!, paper) + .05) < (large ? 3 : 4.5);
  }
  return false;
}

/** What is on its way to another color, size or place is there. One that ends can begin another, of what takes its color from it. */
function settle(): void {
  for (let times = 0; times < 20; times++) {
    const moving = document.getAnimations().filter(one => one instanceof CSSTransition && one.playState !== "finished");
    if (!moving.length) return;
    for (const one of moving) one.finish();
  }
}

const drawn = (): Promise<void> => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** Keeps how far everything here is scrolled. What it answers puts it back, once the page is laid out as it was. */
export function hold(): () => Promise<void> {
  const scrolled = [...document.querySelectorAll("*")].filter(at => at.scrollLeft || at.scrollTop).map(at => ({ at, left: at.scrollLeft, top: at.scrollTop }));
  return async () => {
    await drawn();
    for (const { at, left, top } of scrolled) at.scrollTo({ left, top, behavior: "instant" });
  };
}

/** Whether the page says it anywhere, in sight or not. */
export const says = (label: string): boolean => saying(label, document.body).length > 0;
/** Whether a person can read it there, scrolling to it if need be. */
export const shows = (label: string): boolean => saying(label, inUse()).some(texts => texts.every(text => !keptText(text)));
/** Whether a person has it before them now, with nothing scrolled. */
export const seen = (label: string): boolean => saying(label, inUse()).some(texts => texts.every(text => {
  const el = text.parentElement!, rect = textRect(text), box = inView(el, rect), at = box && document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
  return at !== null && !clipped(el, rect) && ofText(el)(at);
}));

interface Point { readonly x: number; readonly y: number }
const lower = (letter: string): string => { const low = letter.toLowerCase(); return low.length === letter.length ? low : letter; };
/** Where a passage begins and ends on the screen, which may be a part of what stands there, for a mouse that goes over it. Null while either end is out of sight. */
export function where(passage: string): { from: Point; to: Point } | null {
  const letters: { readonly text: Text; readonly at: number; readonly size: number }[] = [], tight = (words: string) => [...words.replace(/\s+/gu, "")].map(lower).join(""), wanted = tight(passage);
  let said = "";
  for (const text of textsIn(inUse(), false)) {
    let at = 0;
    for (const letter of text.data) {
      // Once for each unit, as the words are counted.
      if (/\S/u.test(letter)) { said += lower(letter); for (let unit = 0; unit < letter.length; unit++) letters.push({ text, at, size: letter.length }); }
      at += letter.length;
    }
  }
  const edge = ({ text, at, size }: typeof letters[number], side: "left" | "right"): Point | null => {
    const range = document.createRange(), el = text.parentElement!;
    range.setStart(text, at); range.setEnd(text, at + size);
    const rect = range.getBoundingClientRect(), inset = Math.min(1, rect.width / 4);
    const point = { x: side === "left" ? rect.left + inset : rect.right - inset, y: (rect.top + rect.bottom) / 2 }, box = inView(el, rect);
    const hit = box && point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom ? document.elementFromPoint(point.x, point.y) : null;
    return hit && ofText(el)(hit) ? point : null;
  };
  for (let start = wanted ? said.indexOf(wanted) : -1; start >= 0; start = said.indexOf(wanted, start + 1)) {
    const from = edge(letters[start]!, "left"), to = from && edge(letters[start + wanted.length - 1]!, "right");
    if (from && to) return { from, to };
  }
  return null;
}

/** The page in one theme, at the width it has. */
export async function measure(label: string, theme: Theme): Promise<{ width: number; theme: string | undefined; controls: number; issues: string[] }> {
  const root = document.documentElement, { resolvedTheme: old, theme: choice } = root.dataset, focused = document.activeElement;
  try {
    root.dataset.theme = root.dataset.resolvedTheme = theme;
    await document.fonts.ready;
    await drawn();
    settle();
    const issues = new Set<string>(), scope = inUse();
    let found = false, controls = 0;
    for (const texts of saying(label, scope)) {
      const problem = texts.map(keptText).find(Boolean);
      if (problem) { issues.add(problem); continue; }
      found = true;
      if (texts.some(text => faint(text.parentElement!))) issues.add("contrast");
    }
    if (!found) issues.add("missing");
    if (root.scrollWidth > root.clientWidth + 1) issues.add("overflow");
    for (const el of scope.querySelectorAll<HTMLElement & { labels?: NodeListOf<HTMLLabelElement> | null }>(TABBABLE)) {
      if (!rendered(el) || el.matches(":disabled, [aria-disabled=true]") || el.closest("[inert],[aria-hidden=true]")) continue;
      const { width, height } = el.getBoundingClientRect();
      if (width <= 1 || height <= 1) continue;
      controls++;
      const problem = kept(el, () => el.getBoundingClientRect(), [.5, .2, .8], at => el.contains(at));
      if (problem === "clipped") issues.add("clipped");
      else if (problem && getComputedStyle(el).pointerEvents !== "none" && !el.labels?.length) issues.add("blocked");
    }
    if (focused && focused !== document.body && (focused !== document.activeElement || !rendered(focused))) issues.add("focus");
    return { width: innerWidth, theme: root.dataset.resolvedTheme, controls, issues: [...issues] };
  } finally {
    if (old === undefined) delete root.dataset.resolvedTheme; else root.dataset.resolvedTheme = old;
    if (choice === undefined) delete root.dataset.theme; else root.dataset.theme = choice;
    settle();
  }
}
