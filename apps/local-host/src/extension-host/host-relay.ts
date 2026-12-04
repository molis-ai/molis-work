/**
 * The Host's relay thread: it owns the ExtensionHost process and passes messages between it and the Host's main thread. It exists so
 * the main thread can block on a plugin call (`peer.ts`) and still receive the plugin's answer: while the main thread sleeps, this
 * thread takes the ExtensionHost's messages off the IPC channel and drops them in the main thread's mailslot (`mailslot.ts`).
 *
 * It lives as long as the ExtensionHost process: when the process ends, it says so and ends too.
 */
import { spawn } from "node:child_process";
import { writeSync } from "node:fs";
import { workerData, type MessagePort } from "node:worker_threads";
import { deliver } from "./mailslot.js";
import type { FromExtensionHost, ToExtensionHost } from "./protocol.js";

export interface RelayStart {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly signal: SharedArrayBuffer;
  readonly mailslot: MessagePort;
}
/** What the relay says on its own account, besides passing the ExtensionHost's messages on. */
export type FromRelay = FromExtensionHost | { readonly t: "process_exited"; readonly code: number | null; readonly signal: string | null; readonly error?: string };

const start = workerData as RelayStart;
const tell = (message: FromRelay) => deliver(start.signal, start.mailslot, message);
// No environment: the ExtensionHost process holds no secret and needs no variable. Its stdout is not read; its stderr goes to the Host's.
const child = spawn(start.command, [...start.args], { cwd: start.cwd, stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "advanced", env: {} });
// Plugin code writes this stream, so every line it puts in the Host's log is marked as the ExtensionHost's and its control characters
// are shown, not obeyed: a plugin cannot forge a Host log line or move the terminal's cursor. Written straight to the Host's descriptor,
// so it does not wait on the main thread while that thread blocks on a call.
let lineStart = true;
child.stderr!.setEncoding("utf8").on("data", (text: string) => {
  let out = "";
  for (const part of text.split(/(?<=\n)/)) {
    out += (lineStart ? "[extension-host] " : "") + part.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, c => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
    lineStart = part.endsWith("\n");
  }
  try { writeSync(2, out); } catch { /* the Host's stderr is gone; nothing else to tell */ }
});
child.on("message", message => tell(message as FromExtensionHost));
child.on("error", error => tell({ t: "process_exited", code: null, signal: null, error: error.message }));
child.on("exit", (code, signal) => {
  tell({ t: "process_exited", code, signal });
  start.mailslot.close();
});
start.mailslot.on("message", (message: ToExtensionHost | { t: "stop" }) => {
  if (message.t === "stop") {
    child.kill("SIGKILL");
    return;
  }
  if (child.connected) child.send(message);
});
