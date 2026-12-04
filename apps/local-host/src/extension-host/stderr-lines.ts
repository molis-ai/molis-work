/**
 * How the ExtensionHost's stderr reaches the Host's log (`host-relay.ts`). Plugin code writes that stream, so every line it puts there
 * starts with `[extension-host] `, its C0, DEL and C1 control characters are shown as `\xNN` rather than obeyed, and a line keeps at most
 * `EXTENSION_HOST_LOG_LINE_CHARS` of its characters: a plugin cannot forge a Host log line, move the terminal's cursor or send it an
 * escape sequence (C1 `\x9b` is a CSI on its own), nor fill the Host's log with one endless line. The rest of a cut line is counted, not
 * kept. Nothing the plugin writes is refused: each line it starts is shown.
 */
export const EXTENSION_HOST_LOG_LINE_CHARS = 4096;

const PREFIX = "[extension-host] ";
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
const shown = (text: string) => text.replace(CONTROL, c => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);

/** A formatter for one stream: lines may arrive split across chunks, so it keeps where the current line is. */
export function extensionHostStderrLines(cap = EXTENSION_HOST_LOG_LINE_CHARS): (chunk: string) => string {
  let lineStart = true, kept = 0, cut = 0;
  return chunk => {
    let out = "";
    for (const part of chunk.split(/(?<=\n)/)) {
      if (part === "") continue;
      if (lineStart) out += PREFIX;
      const ends = part.endsWith("\n");
      const body = ends ? part.slice(0, -1) : part;
      const room = body.slice(0, Math.max(0, cap - kept));
      out += shown(room);
      kept += room.length;
      cut += body.length - room.length;
      if (ends) {
        out += `${cut > 0 ? ` [${cut} more characters not shown]` : ""}\n`;
        kept = 0;
        cut = 0;
      }
      lineStart = ends;
    }
    return out;
  };
}
