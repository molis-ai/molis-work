import { createRequire } from "node:module";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import type { IBuffer, IMarker, Terminal as ScreenTerminal } from "@xterm/xterm";

// The page's own terminal, run here without a page: it is the one reader that agrees with what the person sees (overwritten progress
// lines, wide characters, a full-screen program's screen). The package is a CommonJS bundle whose names an `import` cannot see.
const { Terminal } = createRequire(import.meta.url)("@xterm/xterm") as typeof import("@xterm/xterm");

/** How much of a terminal can still be read: what scrolled off before that is gone for a reader, and the reading says it is a part. */
const KEPT_LINES = 1000;
const OPEN_KEY = "[REDACTED PRIVATE KEY]";
const REDACTED = /\[REDACTED(?: TOKEN| PRIVATE KEY)?\]/gu;
const marks = (text: string) => text.match(REDACTED)?.length ?? 0;

interface Line {
  readonly row: number; end: number; text: string;
  /** The row was filled to its last cell and the terminal did not mark it as wrapped: the next line may be the rest of this one. */
  goesOn: boolean;
}

/** The lines a buffer shows, each with its rows; blank ones at the end dropped. A line the terminal itself wrapped is one line again. */
function linesOf(buffer: IBuffer, cols: number, filled: ReadonlySet<number> = new Set()): Line[] {
  const lines: Line[] = [];
  for (let row = 0; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line) continue;
    const text = line.translateToString(!buffer.getLine(row + 1)?.isWrapped), goesOn = filled.has(row) || Boolean(line.getCell(cols - 1)?.getChars().trim());
    const last = lines.at(-1);
    if (last && line.isWrapped) Object.assign(last, { end: row, text: last.text + text, goesOn: last.goesOn && filled.has(last.end) || goesOn });
    else lines.push({ row, end: row, text, goesOn });
  }
  while (lines.length && !lines.at(-1)!.text.trim()) lines.pop();
  return lines;
}

/**
 * The text of `lines` after the first `cut`, secrets out. Secrets are looked for in all of them, so one that began before the cut is still
 * known for what it is, and twice: line by line, and with every line that may go on joined to the next. A shell draws its own long command
 * line that way (zsh), and a key split over two rows is no key to a line-by-line look. Where the two disagree, the joined one is given.
 */
function withoutSecrets(lines: readonly Line[], cut: number): string {
  const [split, joined] = [false, true].map(join => {
    const textOf = (some: readonly Line[]) => some.map(line => line.text + (join && line.goesOn ? "" : "\n")).join("");
    const before = redactSecrets(textOf(lines.slice(0, cut))), whole = redactSecrets(textOf(lines));
    return { whole, news: !whole.startsWith(before) ? whole : (before.endsWith(OPEN_KEY) ? OPEN_KEY : "") + whole.slice(before.length) };
  }) as [{ whole: string; news: string }, { whole: string; news: string }];
  const plain = (text: string) => text.replaceAll("\n", "");
  return (plain(split.whole) === plain(joined.whole) ? split : joined).news.replace(/\n+$/u, "");
}

export interface TerminalText {
  /** What is new, with every secret the platform recognizes taken out. */
  readonly lines: readonly string[];
  readonly secrets: number;
  /** Part of what was printed since is no longer kept: these are only its last lines. */
  readonly clipped: boolean;
  /** The next reading starts after this one. */
  taken(): void;
}

/**
 * What one running terminal shows, followed as it prints and at the sizes it had then, for a reader that wants only what is new. It holds
 * text in memory and nothing else; `dispose` lets go of it.
 */
export class TerminalScreen {
  readonly #terminal: ScreenTerminal;
  /** The row above the first unread one. None: everything still kept is unread. */
  #read: IMarker | undefined;
  /** Where the lines stood when a full-screen program took over: nothing can be marked while it is in front. */
  #before: IMarker | undefined;
  /** Rows filled to the edge at a width the terminal no longer has. */
  readonly #filled = new Set<IMarker>();
  #printed = 0;
  #taken = 0;
  #clears = 0;
  #dropped = false;

  constructor(cols: number, rows: number) {
    this.#terminal = new Terminal({ cols, rows, scrollback: KEPT_LINES, allowProposedApi: true });
    const { parser } = this.#terminal;
    // A cleared screen starts again from its top, where the row last read may still be further down. Both hooks run before the terminal acts.
    parser.registerCsiHandler({ final: "J" }, params => {
      const { cursorX, cursorY, type } = this.#terminal.buffer.active, how = params[0] ?? 0;
      if (type === "normal" && (how === 2 || how === 3 || how === 0 && cursorX === 0 && cursorY === 0)) { this.#clears++; this.#dropped = false; this.#read = this.#mark(-cursorY - 1); }
      return false;
    });
    parser.registerCsiHandler({ prefix: "?", final: "h" }, params => {
      if (params.some(param => param === 1049 || param === 1047 || param === 47)) { this.#keepFilled(); this.#before = this.#mark(-1); }
      return false;
    });
  }

  print(data: string): void {
    this.#printed++;
    this.#terminal.write(data, () => { this.#dropped ||= this.#terminal.buffer.normal.length >= this.#terminal.rows + KEPT_LINES; });
  }

  /** Applied after what was printed before it, as the program saw it. */
  resize(cols: number, rows: number): void { this.#terminal.write("", () => { if (cols !== this.#terminal.cols) this.#keepFilled(); this.#terminal.resize(cols, rows); }); }

  dispose(): void { this.#terminal.dispose(); }

  /** What is new since the reading last taken; null while nothing was printed since. */
  async read(): Promise<TerminalText | null> {
    if (this.#printed === this.#taken) return null;
    await new Promise<void>(resolve => { this.#terminal.write("", resolve); });
    const { cols } = this.#terminal, { normal, alternate, active } = this.#terminal.buffer, screenful = active.type === "alternate";
    const lost = this.#read?.isDisposed === true, from = this.#read && !lost ? this.#read.line + 1 : 0;
    const all = linesOf(normal, cols, new Set([...this.#filled].map(mark => mark.line))), first = all.findIndex(line => line.end >= from), cut = first < 0 ? all.length : first;
    const front = screenful ? linesOf(alternate, cols) : [];
    const news = withoutSecrets(all, cut), shown = withoutSecrets(front, 0), raw = [...all.slice(cut), ...front].map(line => line.text).join("\n");
    const mark = screenful ? this.#before : this.#mark(-1), clears = this.#clears, printed = this.#printed;
    return { lines: [news, shown].flatMap(text => text ? text.split("\n") : []), secrets: Math.max(0, marks(news) + marks(shown) - marks(raw)), clipped: this.#dropped && (lost || !this.#read),
      taken: () => {
        this.#taken = printed;
        // Cleared meanwhile: the next reading starts at the top of the new screen, not after a row that is gone.
        if (clears === this.#clears) { this.#read = mark; this.#dropped = false; }
      } };
  }

  /** A mark that keeps to its row while the lines move, `offset` rows from the cursor; none above the first row. */
  #mark(offset: number): IMarker | undefined {
    const { baseY, cursorY } = this.#terminal.buffer.normal;
    return baseY + cursorY + offset < 0 ? undefined : this.#terminal.registerMarker(offset);
  }

  /** The next width tells no more which rows were filled to the edge: remember those the terminal did not mark as wrapped. */
  #keepFilled(): void {
    for (const mark of this.#filled) if (mark.isDisposed) this.#filled.delete(mark);
    const { normal, active } = this.#terminal.buffer, known = new Set([...this.#filled].map(mark => mark.line)), { cols } = this.#terminal;
    if (active.type !== "normal") return;
    for (let row = 0; row < normal.length; row++) {
      if (known.has(row) || normal.getLine(row + 1)?.isWrapped || !normal.getLine(row)?.getCell(cols - 1)?.getChars().trim()) continue;
      const mark = this.#terminal.registerMarker(row - normal.baseY - normal.cursorY); if (mark) this.#filled.add(mark);
    }
  }
}
