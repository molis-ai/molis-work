import { compareTexts } from "@molis-ai/molis-work-plugin-sdk/diff-view";

const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, pre, tr";
/** Words, and each character of a script that puts no spaces between them. */
const PARTS = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|\s+/gu;
const words = (element: Element) => element.textContent!.replace(/\s+/gu, " ").trim();
const blocksOf = (root: Element) => [...root.querySelectorAll<HTMLElement>(BLOCKS)].filter((block) => !block.querySelector(BLOCKS) && words(block));

/** One line each, so the shared line comparison does the work for blocks and for words alike. */
const lines = (parts: readonly string[]) => parts.map((part) => part + "\n").join("");
const compare = (before: readonly string[], after: readonly string[]) => compareTexts(lines(before), lines(after)).ops;

function markWords(before: string, block: HTMLElement): void {
  const parts = compare(before.match(PARTS) ?? [], words(block).match(PARTS) ?? []),
    line = document.createDocumentFragment();
  for (const { kind, line: part } of parts) {
    const last = line.lastChild,
      tag = kind === "insert" ? "INS" : kind === "delete" ? "DEL" : "#text";
    if (last?.nodeName === tag) last.textContent += part.text;
    else line.append(kind === "equal" ? part.text : Object.assign(document.createElement(tag), { textContent: part.text }));
  }
  block.replaceChildren(line);
}

/** Marks in `after`, as it is drawn, what it says otherwise than `before`: whole blocks that came or went, and the words that changed in the rest. */
export function markChanges(before: Element, after: Element): void {
  const old = blocksOf(before),
    now = blocksOf(after);
  let gone: HTMLElement[] = [];
  const came: HTMLElement[] = [];
  const close = () => {
    while (gone.length && came.length) {
      const was = gone.shift()!,
        block = came.shift()!;
      if (block.matches("tr") && was.children.length === block.children.length)
        [...block.children].forEach((cell, at) => words(was.children[at]!) !== words(cell) && markWords(words(was.children[at]!), cell as HTMLElement));
      else markWords(words(was), block);
    }
    for (const block of came.splice(0)) block.classList.add("publish-came");
  };
  for (const op of compare(old.map(words), now.map(words))) {
    if (op.kind === "delete") gone.push(old[op.before - 1]!);
    else if (op.kind === "insert") came.push(now[op.after - 1]!);
    else {
      const left = (close(), gone);
      gone = [];
      for (const block of left) now[op.after - 1]!.before(went(block));
    }
  }
  close();
  for (const block of gone) (now.at(-1) ?? after.lastElementChild)?.after(went(block));
}
const went = (block: HTMLElement) => {
  const copy = block.cloneNode(true) as HTMLElement;
  copy.classList.add("publish-went");
  return copy;
};
