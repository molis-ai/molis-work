/**
 * The ExtensionHost process: platform code only, a router between the Host (Node's IPC channel) and one worker per plugin. It loads no
 * plugin code itself and holds nothing a plugin could use: no secrets (its environment is empty), no database, no file it may write (on
 * macOS the whole process runs under Seatbelt; everywhere under Node's `--permission`, reading only the code roots), and no network but,
 * in a tier granted `local:network`, the Host's forwarder (`network-forwarder.ts`). A worker in that tier is given its own proxy URL,
 * carrying its own credential, as its only environment; every other worker's environment is empty. In a Linux network namespace,
 * the URL points at a local relay that copies traffic to the forwarder's Unix socket.
 *
 * A plugin's worker starts when the Host first loads it, and ends when the Host unloads it or when it crashes; either way the Host is
 * told. A worker never names itself: every message from it is passed on under the plugin the main thread started it for.
 *
 * Bundled alone into `dist/extension-host-process/extension-host.js`.
 */
import { MessageChannel, Worker } from "node:worker_threads";
import { deliver, sendError, type FromExtensionHost, type FromWorker, type ToExtensionHost, type WorkerStart } from "./marshal.js";
import { startForwarderRelay } from "./network-forwarder.js";

interface Running { readonly worker: Worker; readonly signal: SharedArrayBuffer; readonly mailslot: import("node:worker_threads").MessagePort }

const send = (message: FromExtensionHost) => { process.send?.(message); };
const workers = new Map<string, Running>();
const workerFile = new URL("./worker.js", import.meta.url);

// The Host went away: so does every plugin and the relay.
process.on("disconnect", () => process.exit(0));
const socketArgPrefix = "--forwarder-socket=";
const socketArg = process.argv[2];
const relay = socketArg?.startsWith(socketArgPrefix) ? await startForwarderRelay(socketArg.slice(socketArgPrefix.length)) : undefined;

function load({ plugin, entry, zone, textProvider, proxy, quiet }: Extract<ToExtensionHost, { t: "load" }>): void {
  if (workers.has(plugin)) return;
  // A worker keeps the zone its process was in as it started; the ones already running keep theirs until the Host has them started again.
  if (process.env.TZ !== zone) process.env.TZ = zone;
  if (relay && proxy !== undefined) {
    const url = new URL(proxy);
    url.port = String(relay.port);
    proxy = url.href;
  }
  const signal = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const { port1, port2 } = new MessageChannel();
  const start: WorkerStart = { entry, signal, mailslot: port1, ...(textProvider === undefined ? {} : { textProvider }) };
  const env = proxy === undefined ? {} : { HTTP_PROXY: proxy, HTTPS_PROXY: proxy };
  const worker = new Worker(workerFile, { workerData: start, transferList: [port1], env, ...(quiet ? { stdout: true, stderr: true } : {}) });
  if (quiet) { worker.stdout.resume(); worker.stderr.resume(); }
  workers.set(plugin, { worker, signal, mailslot: port2 });
  let failure: unknown;
  worker.on("message", (message: FromWorker) => send({ t: "from_worker", plugin, message }));
  worker.on("error", error => { failure = error; });
  worker.on("exit", code => {
    if (workers.get(plugin)?.worker === worker) workers.delete(plugin);
    port2.close();
    send({ t: "exited", plugin, code, ...(failure === undefined ? {} : { error: sendError(failure) }) });
  });
}

process.on("message", (message: ToExtensionHost) => {
  switch (message.t) {
    case "load":
      load(message);
      return;
    case "unload":
      void workers.get(message.plugin)?.worker.terminate();
      return;
    case "to_worker": {
      const running = workers.get(message.plugin);
      if (!running) return;
      // Through the worker's mailslot, so the worker can take it while it is blocked on a call of its own.
      deliver(running.signal, running.mailslot, message.message);
      return;
    }
  }
});
send({ t: "ready", platform: process.platform });
