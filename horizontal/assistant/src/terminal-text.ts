import { createRequire } from "node:module";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import type { IBuffer, IMarker, Terminal as ScreenTerminal } from "@xterm/xterm";

// The page's own terminal, run here without a page: it is the one reader that agrees with what the person sees (overwritten progress
// lines, wide characters, a full-screen program's screen). The package is a CommonJS bundle whose names an `import` cannot see.
const { Terminal } = createRequire(import.meta.url)("@xterm/xterm") as typeof import("@xterm/xterm");

/** How much of a terminal can still be read: what scrolled off before that is gone for a reader, and the reading says it is a part. */
const KEPT_LINES = 1000;
const WITHHELD = "[REDACTED]", KEY = "[REDACTED PRIVATE KEY]";
const REDACTED = /\[REDACTED(?: TOKEN| PRIVATE KEY)?\]/gu;
const KEY_EDGE = /-----(BEGIN|END)(?: [A-Z0-9]+){0,4} PRIVATE KEY(?: BLOCK)?-----/giu;
/** What stands in a private key between its first line and its last, as printed, numbered by a pager, or typed after a shell's own mark. */
const KEY_BODY = /^[\sA-Za-z0-9+/=:,._-]*$|[A-Za-z0-9+/=]{40,}\s*$/u;
/** A box a program drew ends there, and so do its rows. */
const BOX = /[\u2500-\u259f]/u;
/** The most rows of one line looked at together from each of its rows on. A longer secret is still found from its beginning. */
const WINDOW = 6;
const marks = (text: string) => text.match(REDACTED)?.length ?? 0;
const bare = (text: string) => text.replace(/\s+/gu, "");

interface Line {
  readonly row: number; end: number; text: string;
  /** The same line without the margin a pager puts before each row it goes on in. */
  close: string;
  /** One of its rows was filled to the last cell and the terminal did not mark it as wrapped: the next line may be the rest of this one. */
  goesOn: boolean;
}

/** Whether a row was filled to its last cell, by the whole of a character or the second half of a wide one. */
function filledRow(buffer: IBuffer, row: number, cols: number): boolean {
  const cell = buffer.getLine(row)?.getCell(cols - 1), text = cell?.getChars().trim() ?? "";
  return cell?.getWidth() === 0 || Boolean(text) && !BOX.test(text);
}

/** The lines a buffer shows, each with its rows; blank ones at the end dropped. A line the terminal itself wrapped is one line again. */
function linesOf(buffer: IBuffer, cols: number, filled: ReadonlySet<number> = new Set()): Line[] {
  const lines: Line[] = [];
  for (let row = 0; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line) continue;
    const wraps = buffer.getLine(row + 1)?.isWrapped === true, text = line.translateToString(!wraps, 0, cols), last = lines.at(-1);
    const goesOn = filled.has(row) || !wraps && filledRow(buffer, row, cols);
    if (last && line.isWrapped) { last.end = row; last.text += text; last.close += text.trimStart(); last.goesOn ||= goesOn; } else lines.push({ row, end: row, text, close: text, goesOn });
  }
  while (lines.length && !lines.at(-1)!.text.trim()) lines.pop();
  return lines;
}

/**
 * Whether lines that may be one can be given line by line: every way of putting their rows together finds the same secrets as each line does
 * alone. A shell draws its own long command line row by row (zsh), a pager adds a margin, and a key split that way is no key to a look at one
 * line; put together with a line that only happens to fill the width, a key may stop looking like one.
 */
function sameAlone(lines: readonly Line[], alone: readonly string[]): boolean {
  const same = (from: number, to: number) => {
    const rows = lines.slice(from, to), expected = bare(alone.slice(from, to).join(""));
    return [rows.map(row => row.text).join(""), rows.map(row => row.close.trimStart()).join("")].every(text => bare(redactSecrets(text)) === expected);
  };
  if (!same(0, lines.length)) return false;
  for (let from = 0; from < lines.length; from++) for (let to = from + 1; to <= Math.min(from + WINDOW, lines.length); to++) if (!same(from, to)) return false;
  return true;
}

/**
 * The lines from `cut` on, secrets out. They are looked for in all of `lines`, so one that began before the cut is still known for what it is.
 * Where it is not certain which part of a line is the secret, the whole line is withheld; a private key is withheld from its first line to its
 * last, and where one of the two is not there, as far as the lines can be the inside of one.
 */
function withoutSecrets(lines: readonly Line[], cut: number): string[] {
  const given: (string | undefined)[] = lines.map(() => undefined);
  const withhold = (from: number, to: number, mark: string) => { given.fill(undefined, from, to); if (to > cut) given[Math.max(from, cut)] = mark; };
  const inside = (at: number) => KEY_BODY.test(lines[at]!.close);
  let opened = -1;
  for (let from = 0, to = 0; from < lines.length; from = to) {
    do to++; while (to < lines.length && lines[to - 1]!.goesOn);
    const rows = lines.slice(from, to), alone = rows.map(row => redactSecrets(row.text));
    if (rows.length === 1 && rows[0]!.close === rows[0]!.text || sameAlone(rows, alone)) alone.forEach((text, at) => { given[from + at] = text; }); else withhold(from, to, WITHHELD);
    const edges = new Set([rows.map(row => row.text).join("\n"), rows.map(row => row.text).join(""), rows.map(row => row.close.trimStart()).join("")]
      .flatMap(text => [...text.matchAll(KEY_EDGE)].map(edge => edge[1]!.toUpperCase())));
    if (edges.has("BEGIN") && opened < 0) opened = from;
    if (edges.has("END")) {
      let first = opened; if (first < 0) for (first = from; first > 0 && inside(first - 1);) first--;
      withhold(first, to, KEY); opened = -1;
    }
  }
  if (opened >= 0) { let to = opened + 1; while (to < lines.length && inside(to)) to++; withhold(opened, to, KEY); }
  // A header whose value stands on the next line is only seen with both.
  const text = redactSecrets(given.slice(cut).filter(line => line !== undefined).join("\n")).replace(/\n+$/u, "");
  return text ? text.split("\n") : [];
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
  #disposed = false;

  constructor(cols: number, rows: number) {
    this.#terminal = new Terminal({ cols, rows, scrollback: KEPT_LINES, allowProposedApi: true });
    const { parser } = this.#terminal;
    // A cleared screen starts again from its top, where the row last read may still be further down. Both hooks run before the terminal acts.
    parser.registerCsiHandler({ final: "J" }, params => {
      const { cursorX, cursorY, type } = this.#terminal.buffer.active, how = params[0] ?? 0;
      if (type === "normal" && (how === 2 || how === 3 || how === 0 && cursorX === 0 && cursorY === 0)) this.#cleared(this.#mark(-cursorY - 1));
      return false;
    });
    parser.registerEscHandler({ final: "c" }, () => { this.#cleared(undefined); return false; });
    parser.registerCsiHandler({ prefix: "?", final: "h" }, params => {
      if (params.some(param => param === 1049 || param === 1047 || param === 47)) { this.#keepFilled(); this.#before = this.#mark(-1); }
      return false;
    });
  }

  print(data: string): void {
    this.#printed++;
    this.#terminal.write(data, () => { if (!this.#disposed) this.#dropped ||= this.#terminal.buffer.normal.length >= this.#terminal.rows + KEPT_LINES; });
  }

  /** Applied after what was printed before it, as the program saw it. */
  resize(cols: number, rows: number): void { this.#terminal.write("", () => { if (this.#disposed) return; if (cols !== this.#terminal.cols) this.#keepFilled(); this.#terminal.resize(cols, rows); }); }

  dispose(): void { this.#disposed = true; this.#terminal.dispose(); }

  /** What is new since the reading last taken; null while nothing was printed since. */
  async read(): Promise<TerminalText | null> {
    // Counted before waiting: what is printed meanwhile is not in this reading, and is new for the next one.
    const printed = this.#printed;
    if (printed === this.#taken) return null;
    await new Promise<void>(resolve => { this.#terminal.write("", resolve); });
    if (this.#disposed) return null;
    const { cols } = this.#terminal, { normal, alternate, active } = this.#terminal.buffer, screenful = active.type === "alternate";
    const lost = this.#read?.isDisposed === true, from = this.#read && !lost ? this.#read.line + 1 : 0, clipped = this.#dropped && (lost || !this.#read);
    const all = linesOf(normal, cols, new Set([...this.#filled].map(mark => mark.line)));
    // Once lines are dropped, the first ones left may be the end of a longer one, and nothing tells what it was the end of.
    if (this.#dropped) for (let rows = 0; rows < WINDOW && all.shift()?.goesOn;) rows++;
    const first = all.findIndex(line => line.end >= from), cut = first < 0 ? all.length : first, front = screenful ? linesOf(alternate, cols) : [];
    const lines = [...withoutSecrets(all, cut), ...withoutSecrets(front, 0)], raw = [...all.slice(cut), ...front].map(line => line.text).join("\n");
    const mark = screenful ? this.#before : this.#mark(-1), clears = this.#clears;
    return { lines, secrets: Math.max(0, marks(lines.join("\n")) - marks(raw)), clipped,
      taken: () => {
        this.#taken = printed;
        // Cleared meanwhile: the next reading starts at the top of the new screen, not after a row that is gone.
        if (clears === this.#clears) { this.#read = mark; this.#dropped = false; }
      } };
  }

  /** The screen starts again: what comes is read from below `above`, or from the top. */
  #cleared(above: IMarker | undefined): void { this.#clears++; this.#dropped = false; this.#read = above; }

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
      if (known.has(row) || normal.getLine(row + 1)?.isWrapped || !filledRow(normal, row, cols)) continue;
      const mark = this.#terminal.registerMarker(row - normal.baseY - normal.cursorY); if (mark) this.#filled.add(mark);
    }
  }
}
