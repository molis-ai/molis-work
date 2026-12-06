/**
 * The ExtensionHost process: platform code only, a router between the Host (Node's IPC channel) and one worker per plugin (its instances,
 * one per partition, are channels inside that worker: `worker-main.ts`). It loads no
 * plugin code itself and holds nothing a plugin could use: no secrets (its environment is empty), no database, no network, no file it
 * may write (on macOS the whole process runs under Seatbelt; everywhere under Node's `--permission`, reading only the code roots).
 *
 * A plugin's worker starts when the Host first opens an instance of it, and ends when the Host unloads it or when it crashes; either way
 * the Host is told. A worker never names itself: every message from it is passed on under the worker name the Host started it as.
 *
 * Bundled alone into `dist/extension-host-process/extension-host.js`.
 */
import { MessageChannel, Worker } from "node:worker_threads";
import { sendError } from "./marshal.js";
import type { FromExtensionHost, FromWorker, ToExtensionHost, WorkerStart } from "./protocol.js";
import { deliver } from "./mailslot.js";

interface Running { readonly worker: Worker; readonly signal: SharedArrayBuffer; readonly mailslot: import("node:worker_threads").MessagePort }

const send = (message: FromExtensionHost) => { process.send?.(message); };
const workers = new Map<string, Running>();
const workerFile = new URL("./worker.js", import.meta.url);

function load(name: string, entry: string): void {
  if (workers.has(name)) return;
  const signal = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const { port1, port2 } = new MessageChannel();
  const start: WorkerStart = { entry, signal, mailslot: port1 };
  // `env: {}`: the worker sees no variables, the same as the process.
  const worker = new Worker(workerFile, { workerData: start, transferList: [port1], env: {} });
  workers.set(name, { worker, signal, mailslot: port2 });
  let failure: unknown;
  worker.on("message", (message: FromWorker) => send({ t: "from_worker", worker: name, message }));
  worker.on("error", error => { failure = error; });
  worker.on("exit", code => {
    if (workers.get(name)?.worker === worker) workers.delete(name);
    port2.close();
    send({ t: "exited", worker: name, code, ...(failure === undefined ? {} : { error: sendError(failure) }) });
  });
}

process.on("message", (message: ToExtensionHost) => {
  switch (message.t) {
    case "load":
      load(message.worker, message.entry);
      return;
    case "unload":
      void workers.get(message.worker)?.worker.terminate();
      return;
    case "to_worker": {
      const running = workers.get(message.worker);
      if (!running) return;
      // Through the worker's mailslot, so the worker can take it while it is blocked on a call of its own.
      deliver(running.signal, running.mailslot, message.message);
      return;
    }
  }
});
// The Host went away: so does every plugin.
process.on("disconnect", () => process.exit(0));
send({ t: "ready", platform: process.platform });
