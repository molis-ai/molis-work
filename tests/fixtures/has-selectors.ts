// Reads `:has()` rules and says which make Chrome re-check a whole page (specs/visual-ui-experience VUX-36): used on the served
// stylesheets (`tests/style-has-scope.test.ts`) and on the source (`tests/style-source-rules.test.ts`).

/** Every style rule's selector list, with comments removed and at-rule preludes skipped. */
export function selectors(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: string[] = [];
  let start = 0, quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) { if (ch === quote && text[i - 1] !== "\\") quote = ""; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === "{") { const prelude = text.slice(start, i).trim(); if (prelude && !prelude.startsWith("@")) out.push(prelude); start = i + 1; }
    else if (ch === "}" || ch === ";") start = i + 1;
  }
  return out;
}
function topLevel(selector: string, separators: string): string[] {
  const parts: string[] = [];
  let depth = 0, current = "";
  for (const ch of selector) {
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (depth === 0 && separators.includes(ch)) { parts.push(current); current = ""; } else current += ch;
  }
  parts.push(current);
  return parts.map(part => part.trim()).filter(Boolean);
}
/** Each `:has(` in a complex selector: the compound that holds it and its argument. */
function hasUses(complex: string) {
  const uses: { compound: string; argument: string }[] = [];
  for (const compound of topLevel(complex, " >+~")) {
    for (let at = compound.indexOf(":has("); at >= 0; at = compound.indexOf(":has(", at + 1)) {
      let depth = 0, end = at + 4;
      for (; end < compound.length; end++) { if (compound[end] === "(") depth++; if (compound[end] === ")" && --depth === 0) break; }
      uses.push({ compound, argument: compound.slice(at + 5, end).trim() });
    }
  }
  return uses;
}

/** Index of the `)` that closes the `(` at `at`. */
function closing(text: string, at: number): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) { if (text[i] === "(") depth++; else if (text[i] === ")" && --depth === 0) return i; }
  return text.length;
}
/** Splits at a separator outside parentheses. */
function splitOutside(text: string, separator: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "(") depth++; else if (ch === ")") depth--; else if (!depth && separator.test(ch)) { parts.push(text.slice(from, i)); from = i + 1; }
  }
  parts.push(text.slice(from));
  return parts.map(part => part.trim()).filter(Boolean);
}
const lastCompound = (selector: string) => splitOutside(selector.replace(/([>+~])/g, " $1 "), /\s/).filter(part => !/^[>+~]$/.test(part)).at(-1) ?? "";
/** Whether a compound names a class, id or attribute, itself or in every branch of an :is()/:where(); a bare tag, `*` or only :not() and other pseudo-classes is broad. */
function named(compound: string): boolean {
  let core = "", i = 0, branches = false;
  while (i < compound.length) {
    const open = /^::?([a-z-]+)\(/.exec(compound.slice(i));
    if (open) {
      const end = closing(compound, i + open[0].length - 1);
      if (open[1] === "is" || open[1] === "where") branches ||= splitOutside(compound.slice(i + open[0].length, end), /,/).every(branch => named(lastCompound(branch)));
      i = end + 1; continue;
    }
    const pseudo = /^::?[a-z-]+/.exec(compound.slice(i));
    if (pseudo) { i += pseudo[0].length; continue; }
    core += compound[i++];
  }
  return branches || /[.#[]/.test(core);
}
/**
 * The second shape (the same one `tests/has-anchors.e2e.test.ts` reads from the live page, `expensiveHasSelectors` in
 * `tests/fixtures/style-invalidation.ts`): what follows the last `:has()` ends in a bare tag (`.row:has(input:checked) strong`) or
 * a broad part (`.a:has(.b) > :not(.c)`, `> *`). One such rule anywhere makes every `:has()` anchor on the page re-check its
 * whole subtree, and every bare tag in the page get checked, for each node put in it (VUX-36, slices 53 and 54).
 */
function broadAfterHas(item: string): boolean {
  const at = item.lastIndexOf(":has(");
  if (at < 0) return false;
  let end = closing(item, at + 4) + 1;
  while (end < item.length && !/[\s>+~]/.test(item[end]!)) end = item[end] === "(" ? closing(item, end) + 1 : end + 1;
  const after = lastCompound(item.slice(end));
  return !!after && !named(after.replace(/::?[a-z-]+$/, ""));
}

/** Rule preludes that hold a `:has(`, read from source text (a template string in a `.ts` file or a `.css` file): the text between the last `{`, `}`, `;` or backtick and the next `{`. `${…}` becomes a class name, as every one stands for a scope prefix. */
export function sourceSelectors(source: string): string[] {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\$\{[^{}]*\}/g, ".interpolated");
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "{") { const prelude = text.slice(start, i); if (prelude.includes(":has(")) out.push(prelude.replace(/\s+/g, " ").trim()); start = i + 1; }
    else if (ch === "}" || ch === ";" || ch === "`") start = i + 1;
  }
  return out;
}

// A `:has()` makes Chrome re-check its compound whenever something its argument names changes inside it; on the page root, or
// placed before a combinator, a match restyles everything under it. Measured on the plugin switch (VUX-35, VUX-36): the
// switcher's whole list and the work area were restyled on every press. Such state is marked on the element instead.
const LARGE = /^(?:html|body|:root)\b|\.immersive-workspace|\[data-workspace\]|\.tab-workspace(?:-panes)?\b|\.plugin-picker(?![\w-])|\[data-plugin-picker\]|\[data-(?:bar|plugin|project)-panel\b|\.bar-panel\b|\[data-dock\]|\.workbench-bar(?![\w-])/;
// Only in short windows (max-height: 560px): an editing record form belongs to a plugin surface, and the bar is the host's.
const KNOWN = new Set([".immersive-workspace:has(.is-editing-record)"]);

// Measured in Chrome on a 13,000-node page (VUX-36): a :has() in a rule for one of these pseudo-elements, on the subject, on an
// ancestor or inside :not(), made one node put anywhere cost 29–31 ms of style (0.3 ms without), where ::before, ::after, ::marker,
// ::selection, ::backdrop and the scroll-bar and slider parts cost nothing. `details:not([open]):has(> .menu)::details-content` did.
const SLOW_PSEUDO = /::?first-(?:line|letter)\s*$|::(?:details-content|placeholder|file-selector-button)\s*$/;

/** What is wrong with one complex selector (a selector list already split at its commas), if anything. */
export function problems(complex: string): string[] {
  const uses = hasUses(complex);
  const found: string[] = [];
  for (const use of uses) {
    const root = /^(?:html|body|:root)\b/.test(use.compound);
    if (KNOWN.has(use.compound)) continue;
    if (root && topLevel(use.argument, ",").some(branch => !branch.startsWith(">"))) found.push(`${complex} — the page root may only look at its own children`);
    else if (!root && LARGE.test(use.compound)) found.push(`${complex} — mark this state on the element instead`);
  }
  if (uses.length && SLOW_PSEUDO.test(complex)) found.push(`${complex} — a :has() anywhere in a rule for this pseudo-element makes every node put in the page cost 30 ms of style; set a custom property on the element and read it in the pseudo-element rule`);
  if (uses.length && broadAfterHas(complex)) found.push(`${complex} — end the part after a :has() in a class, an id or an attribute, not a bare tag, :not() or *`);
  return found;
}
export const audit = (label: string, list: string) => topLevel(list, ",").flatMap(complex => problems(complex).map(message => `${label}: ${message}`));
export const countHas = (list: string) => topLevel(list, ",").reduce((count, complex) => count + hasUses(complex).length, 0);
