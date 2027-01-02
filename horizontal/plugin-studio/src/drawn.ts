/**
 * What a plugin's pages draw themselves though the workbench's component board has a part for it. Nobody asked for a look of its own unless the
 * person did, so without that these are mistakes of the team's, each said with the part to take (Skill `plugin-parts`). It reads the code as it
 * was written: a control in the page's own markup, and any style that gives something a look instead of a place.
 */
export interface StudioDrawn { readonly file: string; readonly line: number; readonly what: string; readonly take: string }

const CONTROLS: Readonly<Record<string, string>> = {
  button: "renderButton", input: "renderInput, renderCheckbox, renderSwitch, renderRadioGroup or renderNumberField", select: "renderSelect", textarea: "renderTextarea", table: "renderTable",
  dialog: "host.confirm", details: "renderCollapsible", progress: "renderProgress", meter: "renderMeter", fieldset: "renderRadioGroup or renderField",
};
const NAMES = Object.keys(CONTROLS).join("|");
/** An HTML tag in markup (followed by whitespace, `/` or `>`, never `.` as in `<input.length`), quoted attributes whole; and one made in code. */
const TAG = new RegExp(`<(${NAMES})(?=[\\s/>])((?:[^>"'\`]|"[^"]*"|'[^']*')*)`, "gu"), MADE = new RegExp(`createElement\\(\\s*["'\`](${NAMES})["'\`]`, "gu");
/** A field nobody sees, such as the one that opens the file picker. */
const UNSEEN = /\btype\s*=\s*["']?\s*(?:file|hidden)\b/u;
const LOOK = /^(?:color|background(?:-.+)?|border(?!-(?:collapse|spacing)).*|box-shadow|text-shadow|font(?:-.+)?|letter-spacing|line-height|outline(?:-.+)?|text-decoration(?:-.+)?|text-transform|accent-color|fill|stroke)$/u;
/** Taking a look away, or what stands around it, is no look. */
const PLAIN = /^(?:0|none|inherit|initial|unset|revert|normal|transparent|currentcolor)(?:\s*!important)?$/iu;
const OWN_LOOK = "the parts bring their own look: keep only what places them";
/** Keywords that can immediately precede a JavaScript regular-expression literal. */
const REGEX_KEYWORDS = new Set(["return", "case", "throw", "in", "instanceof", "typeof", "void", "delete", "new", "of", "await", "yield", "else", "do"]);
const REGEX_BEFORE = new Set(["(", "[", "{", ",", ";", ":", "=", "!", "&", "|", "?", "+", "-", "*", "/", "%", "^", "~", "<", ">"]);

const lineOf = (text: string, at: number): number => text.slice(0, at).split("\n").length;
const maskNewlines = (slice: string): string => slice.replace(/[^\n]/gu, " ");

/** The properties in a style sheet, or in one element's own style, that give a look. */
function looks(css: string): { readonly at: number; readonly names: string } | null {
  const bare = css.replace(/\/\*[\s\S]*?\*\//gu, comment => maskNewlines(comment)), found = [...bare.matchAll(/([a-z-]+)\s*:\s*([^;{}]+?)\s*(?=[;}]|$)/giu)]
    .filter(([, name, value]) => LOOK.test(name!.toLowerCase()) && !PLAIN.test(value!));
  return found.length ? { at: found[0]!.index, names: [...new Set(found.map(([, name]) => name!.toLowerCase()))].join(", ") } : null;
}

interface TextSpan { readonly start: number; readonly content: string }

const unescapePair = (next: string): string => (next === "\n" ? " \n" : next === "n" || next === "r" || next === "t" ? "  " : ` ${next}`);

/**
 * Splits JS/TS source into markup-carrying string/template spans and comment/regex-free code text (preserving newlines and UTF-16 indices).
 * Comparisons like `a <input.length`, regexes like `/<table>/`, and comments never become markup or `createElement` matches.
 */
function scanJs(text: string): { readonly strings: readonly TextSpan[]; readonly code: string; readonly inString: Uint8Array } {
  const strings: TextSpan[] = [];
  const code = text.split("");
  const inString = new Uint8Array(text.length);
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (code[i] !== "\n") code[i] = " ";
  };
  let i = 0;
  const n = text.length;

  function scanBlock(stopOnCloseBrace: boolean): void {
    let braceDepth = 0;
    let canRegex = true;
    while (i < n) {
      const ch = text[i]!;
      if (stopOnCloseBrace && ch === "}") {
        if (braceDepth === 0) return;
        braceDepth--;
        i++;
        canRegex = false;
        continue;
      }
      if (ch === "{") {
        if (stopOnCloseBrace) braceDepth++;
        i++;
        canRegex = true;
        continue;
      }
      // Whitespace
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") { i++; continue; }
      // Line comment
      if (ch === "/" && text[i + 1] === "/") {
        const start = i;
        i += 2;
        while (i < n && text[i] !== "\n") i++;
        blank(start, i);
        continue;
      }
      // Block comment
      if (ch === "/" && text[i + 1] === "*") {
        const start = i;
        i += 2;
        while (i < n && !(text[i] === "*" && text[i + 1] === "/")) i++;
        if (i < n) i += 2;
        blank(start, i);
        continue;
      }
      // Regex literal (never `</...>` closing tags in JSX)
      if (ch === "/" && canRegex && text[i - 1] !== "<") {
        const start = i++;
        let inClass = false;
        while (i < n && text[i] !== "\n") {
          const c = text[i]!;
          if (c === "\\") { i += 2; continue; }
          if (c === "[") inClass = true;
          else if (c === "]") inClass = false;
          else if (c === "/" && !inClass) { i++; break; }
          i++;
        }
        while (i < n && /[a-z]/iu.test(text[i]!)) i++;
        blank(start, i);
        canRegex = false;
        continue;
      }
      // Single or double quoted string
      if (ch === "'" || ch === '"') {
        const quote = ch, start = i++;
        let content = "";
        while (i < n && text[i] !== quote && text[i] !== "\n") {
          if (text[i] === "\\" && i + 1 < n) {
            content += unescapePair(text[i + 1]!);
            i += 2;
          } else {
            content += text[i]!;
            i++;
          }
        }
        if (i < n && text[i] === quote) i++;
        inString.fill(1, start, i);
        strings.push({ start: start + 1, content });
        canRegex = false;
        continue;
      }
      // Template literal (replaces `${...}` spans with matching-newline spaces while recursively scanning expressions inside)
      if (ch === "`") {
        const start = i++;
        inString[start] = 1;
        let content = "";
        while (i < n && text[i] !== "`") {
          if (text[i] === "\\" && i + 1 < n) {
            inString[i] = 1;
            inString[i + 1] = 1;
            content += unescapePair(text[i + 1]!);
            i += 2;
          } else if (text[i] === "$" && text[i + 1] === "{") {
            const exprStart = i;
            i += 2;
            scanBlock(true);
            if (i < n && text[i] === "}") i++;
            content += maskNewlines(text.slice(exprStart, i));
          } else {
            inString[i] = 1;
            content += text[i]!;
            i++;
          }
        }
        if (i < n && text[i] === "`") { inString[i] = 1; i++; }
        strings.push({ start: start + 1, content });
        canRegex = false;
        continue;
      }
      // Identifier or keyword
      if (/[A-Za-z_$]/u.test(ch)) {
        const start = i++;
        while (i < n && /[A-Za-z0-9_$]/u.test(text[i]!)) i++;
        canRegex = REGEX_KEYWORDS.has(text.slice(start, i));
        continue;
      }
      // Number
      if (/[0-9]/u.test(ch)) {
        i++;
        while (i < n && /[0-9a-zA-Z_$.]/u.test(text[i]!)) i++;
        canRegex = false;
        continue;
      }
      // Punctuation / operators
      if (ch === "=" && text[i + 1] === ">") { i += 2; canRegex = true; continue; }
      if ((ch === "+" && text[i + 1] === "+") || (ch === "-" && text[i + 1] === "-")) { i += 2; canRegex = false; continue; }
      canRegex = REGEX_BEFORE.has(ch);
      i++;
    }
  }

  scanBlock(false);
  return { strings, code: code.join(""), inString };
}

export function drawnIn(file: string, text: string): StudioDrawn[] {
  const styled = (css: string, from: number): StudioDrawn[] => { const found = looks(css); return found ? [{ file, line: lineOf(text, from + found.at), what: found.names, take: OWN_LOOK }] : []; };
  if (file.endsWith(".css")) return styled(text, 0);
  const isHtml = file.endsWith(".html"), isJsx = /\.[jt]sx$/iu.test(file);
  const { strings, code, inString } = isHtml ? { strings: [{ start: 0, content: text }], code: "", inString: new Uint8Array(0) } : scanJs(text);
  const found: StudioDrawn[] = [];
  const scanMarkup = (content: string, start: number, skip?: Uint8Array): void => {
    for (const match of content.matchAll(TAG)) {
      if (skip?.[start + match.index]) continue;
      const attrs = match[2]!;
      if (/\bmw-/u.test(attrs) || UNSEEN.test(attrs)) continue;
      const name = match[1]!;
      found.push({ file, line: lineOf(text, start + match.index), what: `<${name}>`, take: CONTROLS[name]! });
    }
    for (const match of content.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gu)) {
      if (skip?.[start + match.index]) continue;
      found.push(...styled(match[1]!, start + match.index + match[0].indexOf(">") + 1));
    }
    for (const match of content.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
      if (skip?.[start + match.index]) continue;
      const css = match[1] ?? match[2] ?? "";
      const valueAt = match[0].indexOf(css, match[0].indexOf("=") + 1);
      found.push(...styled(css, start + match.index + valueAt));
    }
  };
  for (const { start, content } of strings) scanMarkup(content, start);
  if (isJsx) scanMarkup(code, 0, inString);
  for (const match of code.matchAll(MADE)) {
    const name = match[1]!;
    found.push({ file, line: lineOf(text, match.index), what: `createElement("${name}")`, take: CONTROLS[name]! });
  }
  return found.sort((a, b) => a.line - b.line);
}
