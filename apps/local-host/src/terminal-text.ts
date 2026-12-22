import { createRequire } from "node:module";
import type { PtyTranscript } from "@molis-ai/molis-work-service-runtime-host";
import type { IBuffer, Terminal as ScreenTerminal } from "@xterm/xterm";

// The page's own terminal, run here without a page: it is the one reader that agrees with what the person sees (overwritten progress
// lines, wide characters, a full-screen program's screen). The package is a CommonJS bundle whose names an `import` cannot see.
const { Terminal } = createRequire(import.meta.url)("@xterm/xterm") as typeof import("@xterm/xterm");

const write = (screen: ScreenTerminal, data: string) => new Promise<void>(resolve => { screen.write(data, resolve); });

/** The lines from `from` on, a line the terminal wrapped joined back into the one the program printed; blank ones at the end dropped. */
function linesOf(buffer: IBuffer, from: number): string[] {
  const lines: string[] = [];
  for (let row = from; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line) continue;
    const next = buffer.getLine(row + 1), text = line.translateToString(!next?.isWrapped);
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text; else lines.push(text);
  }
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  return lines;
}

export interface TerminalText {
  readonly lines: readonly string[];
  /** Part of what was printed since is no longer kept: these are only its last lines. */
  readonly clipped: boolean;
}

/**
 * What a terminal shows beyond its first `seen` printed characters, as text. A program that takes the whole screen (an editor, an AI tool)
 * has no lines of its own: its screen as it stands comes after the lines printed before it.
 */
export async function terminalText(transcript: PtyTranscript, seen: number): Promise<TerminalText> {
  const { output, written, cols, rows } = transcript;
  const dropped = written - output.length, at = Math.max(0, seen - dropped);
  const screen = new Terminal({ cols, rows, scrollback: output.length, allowProposedApi: true });
  try {
    await write(screen, output.slice(0, at));
    const { normal } = screen.buffer, from = at ? normal.baseY + normal.cursorY : 0;
    await write(screen, output.slice(at));
    const lines = linesOf(normal, from);
    if (screen.buffer.active.type === "alternate") lines.push(...linesOf(screen.buffer.alternate, 0));
    return { lines, clipped: seen < dropped };
  } finally { screen.dispose(); }
}
