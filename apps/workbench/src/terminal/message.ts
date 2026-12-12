import { PTY_MESSAGE_MAX_BYTES, type UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";

const encoder = new TextEncoder();

// The page installs its language tools before the client runs. Look up the current language at use time.
export const terminalText: UiTextTool["text"] = (key, args) => (globalThis as typeof globalThis & { t: UiTextTool }).t.text(key, args);

export const terminalMessageTooLarge = () => terminalText("workbench.connection.terminal-message-too-large", { max_bytes: PTY_MESSAGE_MAX_BYTES });

/** Queue a paste's messages together so a later keystroke on this socket follows the entire paste. */
export function sendTerminalMessage(socket: Pick<WebSocket, "send">, message: Record<string, unknown>): void {
  if (message.type === "write" && typeof message.data === "string" && message.data.length) {
    const { data } = message;
    const envelopeBytes = encoder.encode(JSON.stringify({ ...message, data: "" })).byteLength;
    // JSON uses at most six bytes per UTF-16 unit (a \uXXXX escape), plus the message envelope.
    const units = Math.floor((PTY_MESSAGE_MAX_BYTES - envelopeBytes) / 6);
    if (units >= 2 && data.length > units) {
      for (let start = 0; start < data.length;) {
        let end = Math.min(start + units, data.length);
        if (data.codePointAt(end - 1)! > 0xFFFF) end--;
        socket.send(JSON.stringify({ ...message, data: data.slice(start, end) }));
        start = end;
      }
      return;
    }
  }
  const payload = JSON.stringify(message);
  if (encoder.encode(payload).byteLength > PTY_MESSAGE_MAX_BYTES) throw new Error(terminalMessageTooLarge());
  socket.send(payload);
}
